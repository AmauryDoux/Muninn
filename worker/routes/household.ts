// The owner's household screen: members, invite links, removing someone. Owner-only (index.ts never routes a member
// session here). Members join through /api/auth/join with a link made here.
import { INVITE_DAYS, MAX_MEMBERS, MAX_OPEN_INVITES } from "../core/household";
import { randomToken, sha256b64url } from "../lib/crypto";
import { HttpError, json } from "../lib/http";
import { ulid } from "../lib/ulid";
import type { Repo } from "../repo";

export async function getHousehold(repo: Repo): Promise<Response> {
  const db = repo.db;
  const now = new Date().toISOString();
  const { results: members } = await db
    .prepare(
      "SELECT m.id, m.username, m.name_enc, m.created_at, (SELECT MAX(last_seen_at) FROM sessions s WHERE s.member_id = m.id) AS last_seen_at FROM members m ORDER BY m.created_at",
    )
    .all<{ id: string; username: string; name_enc: string; created_at: string; last_seen_at: string | null }>();
  const { results: invites } = await db
    .prepare("SELECT id, created_at, expires_at FROM invites WHERE used_at IS NULL AND canceled_at IS NULL AND expires_at > ? ORDER BY created_at")
    .bind(now)
    .all<{ id: string; created_at: string; expires_at: string }>();
  return json({
    members: await Promise.all(
      members.map(async (m) => ({
        id: m.id,
        name: await repo.cipher.decrypt(m.name_enc, `members:${m.id}:name`),
        username: m.username,
        created_at: m.created_at,
        last_seen_at: m.last_seen_at,
      })),
    ),
    invites,
    max_members: MAX_MEMBERS,
  });
}

/** A new invite link. The token is returned once and only its hash is kept. */
export async function createInvite(repo: Repo, origin: string): Promise<Response> {
  const db = repo.db;
  const now = new Date();
  const [members, open] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n FROM members").first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND canceled_at IS NULL AND expires_at > ?").bind(now.toISOString()).first<{ n: number }>(),
  ]);
  if ((members?.n ?? 0) >= MAX_MEMBERS) throw new HttpError(409, "household_full", `A household has up to ${MAX_MEMBERS} members.`);
  if ((open?.n ?? 0) >= MAX_OPEN_INVITES) throw new HttpError(409, "too_many_invites", "Cancel an unused invite link first.");
  const token = `mnh_${randomToken(32)}`;
  const id = ulid();
  const expires = new Date(now.getTime() + INVITE_DAYS * 86400_000).toISOString();
  await db
    .prepare("INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(id, await sha256b64url(token), now.toISOString(), expires)
    .run();
  // The token goes in the URL fragment, which browsers never send to the server or put in its logs.
  return json({ id, expires_at: expires, link: `${origin}/#/join/${token}` });
}

export async function cancelInvite(repo: Repo, id: string): Promise<Response> {
  const r = await repo.db.prepare("UPDATE invites SET canceled_at = ? WHERE id = ? AND used_at IS NULL AND canceled_at IS NULL").bind(new Date().toISOString(), id).run();
  if (!r.meta.changes) throw new HttpError(404, "not_found");
  return json({ ok: true });
}

/** Removes a member: their sign-ins end at once. Lists they added to stay (they belong to the household). */
export async function removeMember(repo: Repo, id: string): Promise<Response> {
  const db = repo.db;
  if (!(await db.prepare("SELECT 1 FROM members WHERE id = ?").bind(id).first())) throw new HttpError(404, "not_found");
  await db.batch([db.prepare("DELETE FROM sessions WHERE member_id = ?").bind(id), db.prepare("DELETE FROM members WHERE id = ?").bind(id)]);
  return json({ ok: true });
}
