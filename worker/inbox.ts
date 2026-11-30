// What Muninn told you: every notification that reached a device is kept (encrypted) for 30 days, so the app can
// show what's new behind the Home Screen badge. "Seen" is one watermark: opening the list marks everything before it.
import { getSetting, setSetting } from "./lib/settings";
import { json } from "./lib/http";
import type { Repo } from "./repo";

const KEEP_DAYS = 30;
const LIST_MAX = 40;

export interface Notice {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export interface InboxEntry extends Notice {
  id: string;
  at: string;
  unread: boolean;
}

/** Tags that are not news: a test the user asked for. */
const NOT_KEPT = new Set(["test"]);

export function keepsNotice(tag: string): boolean {
  return !NOT_KEPT.has(tag);
}

/** Unread notices: what the Home Screen badge counts. */
export async function unreadCount(repo: Repo): Promise<number> {
  const seen = (await getSetting(repo.db, "inbox_seen_at")) ?? "";
  const r = await repo.db
    .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'notice' AND at > ?")
    .bind(seen)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export async function recordNotice(repo: Repo, n: Notice, at: Date): Promise<void> {
  const id = crypto.randomUUID();
  const enc = await repo.cipher.encrypt(JSON.stringify({ title: n.title, body: n.body, url: n.url }), `events:${id}:notice`);
  await repo.db
    .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'notice', ?, ?)")
    .bind(id, at.toISOString(), n.tag, JSON.stringify({ enc }))
    .run();
}

/** Only same-origin paths: a stored URL is never allowed to send the app elsewhere. */
export function safeUrl(u: unknown): string {
  return typeof u === "string" && u.startsWith("/") && !u.startsWith("//") ? u : "/";
}

export async function listInbox(repo: Repo, now = new Date()): Promise<{ items: InboxEntry[]; unread: number }> {
  const seen = (await getSetting(repo.db, "inbox_seen_at")) ?? "";
  const since = new Date(now.getTime() - KEEP_DAYS * 86400_000).toISOString();
  const { results } = await repo.db
    .prepare("SELECT id, at, nudge_type, payload_json FROM events WHERE type = 'notice' AND at >= ? ORDER BY at DESC LIMIT ?")
    .bind(since, LIST_MAX)
    .all<{ id: string; at: string; nudge_type: string | null; payload_json: string | null }>();
  const items: InboxEntry[] = [];
  for (const r of results) {
    try {
      const { enc } = JSON.parse(r.payload_json ?? "{}") as { enc?: string };
      if (!enc) continue;
      const n = JSON.parse(await repo.cipher.decrypt(enc, `events:${r.id}:notice`)) as Partial<Notice>;
      items.push({ id: r.id, at: r.at, tag: r.nudge_type ?? "", title: String(n.title ?? ""), body: String(n.body ?? ""), url: safeUrl(n.url), unread: r.at > seen });
    } catch {
      /* skip one that won't decrypt */
    }
  }
  return { items, unread: await unreadCount(repo) };
}

export async function getInbox(repo: Repo): Promise<Response> {
  return json(await listInbox(repo));
}

export async function markInboxSeen(repo: Repo, now = new Date()): Promise<Response> {
  await setSetting(repo.db, "inbox_seen_at", now.toISOString());
  return json({ unread: 0 });
}

export const INBOX_KEEP_DAYS = KEEP_DAYS;
