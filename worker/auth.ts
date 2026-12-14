// Auth: the owner (passkeys first, username + password as fallback) and household members (username + password, from
// an invite link). Opaque session cookies stored hashed; a member's session carries its member id.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Env } from "./env";
import { fromB64url, toB64url, utf8 } from "./lib/b64";
import { Cipher, randomToken, sha256b64url } from "./lib/crypto";
import { HttpError, clientIp, json, readJson, str } from "./lib/http";
import { getSetting, setSetting } from "./lib/settings";
import { ulid } from "./lib/ulid";
import { isValidTimeZone } from "./core/time";
import { normalizeUsername, passwordProblem } from "./core/password";
import { MAX_MEMBERS, memberAuthAllowed, validInviteToken } from "./core/household";

export const COOKIE = "__Host-muninn";
const CHALLENGE_COOKIE = "__Host-muninn-ch";
const SESSION_DAYS = 30;
const REAUTH_MINUTES = 5;
const ATTEMPT_WINDOW_MIN = 15;
const ATTEMPTS_PER_IP = 5;
const ATTEMPTS_GLOBAL = 20; // stops a slow brute force from many IPs

export interface Session {
  idHash: string;
  reauthAt: Date;
  /** null for the owner; a household member's id otherwise. */
  memberId: string | null;
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

async function passwordLoginOff(db: D1Database): Promise<boolean> {
  return (await getSetting(db, "password_login")) === "0";
}

/** "iPhone, Safari": enough to recognise a device, from the stored User-Agent. */
export function deviceName(ua: string | null): string {
  if (!ua) return "Unknown device";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Device";
  const app = /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : /Mobile\//.test(ua) ? "Home Screen app" : "browser";
  return `${os}, ${app}`;
}

/** Push to existing devices when a new session starts, so a sign-in you didn't make doesn't go unnoticed. */
async function notifySignIn(env: Env, cipher: Cipher, req: Request, how: string, memberName?: string): Promise<void> {
  try {
    const { pushAll } = await import("./routes/misc");
    const { Repo } = await import("./repo");
    const repo = new Repo(env, cipher, "UTC");
    const device = deviceName(req.headers.get("User-Agent"));
    const body = memberName
      ? `${memberName} signed in on ${device}. They see only shared lists. Settings, Household to remove them.`
      : `${device} signed in with ${how}. Not you? Settings, Sign-in, sign it out.`;
    await pushAll(repo, { title: "New sign-in", body, url: "/?view=settings", tag: "signin" });
  } catch (e) {
    console.warn("sign-in notice failed", e instanceof Error ? e.message : e);
  }
}

async function sessionVersion(db: D1Database): Promise<number> {
  return Number((await getSetting(db, "session_version")) ?? "1");
}

export async function createSession(env: Env, req: Request, memberId: string | null = null): Promise<string> {
  const token = randomToken(32);
  const now = new Date();
  await env.DB.prepare(
    "INSERT INTO sessions (id_hash, created_at, expires_at, last_seen_at, reauth_at, version, user_agent, member_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      await sha256b64url(token),
      now.toISOString(),
      new Date(now.getTime() + SESSION_DAYS * 86400_000).toISOString(),
      now.toISOString(),
      now.toISOString(),
      await sessionVersion(env.DB),
      (req.headers.get("User-Agent") ?? "").slice(0, 200),
      memberId,
    )
    .run();
  return cookie(COOKIE, token, SESSION_DAYS * 86400);
}

export async function getSession(env: Env, req: Request): Promise<Session | null> {
  const token = readCookie(req, COOKIE);
  if (!token || token.length > 100) return null;
  const idHash = await sha256b64url(token);
  const row = await env.DB.prepare("SELECT * FROM sessions WHERE id_hash = ?")
    .bind(idHash)
    .first<{ expires_at: string; last_seen_at: string; reauth_at: string; version: number; member_id: string | null }>();
  if (!row) return null;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() < now || row.version !== (await sessionVersion(env.DB))) {
    await env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(idHash).run();
    return null;
  }
  if (now - new Date(row.last_seen_at).getTime() > 3600_000) {
    await env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?").bind(new Date().toISOString(), idHash).run();
  }
  return { idHash, reauthAt: new Date(row.reauth_at), memberId: row.member_id ?? null };
}

export async function requireSession(env: Env, req: Request): Promise<Session> {
  const s = await getSession(env, req);
  if (!s) throw new HttpError(401, "unauthenticated");
  return s;
}

/** Sensitive actions (export, What I know, delete, new credentials) need a strong check in the last few minutes. */
export function requireFresh(s: Session): void {
  if (Date.now() - s.reauthAt.getTime() > REAUTH_MINUTES * 60_000) throw new HttpError(403, "reauth_required");
}

async function markFresh(env: Env, s: Session): Promise<void> {
  await env.DB.prepare("UPDATE sessions SET reauth_at = ? WHERE id_hash = ?").bind(new Date().toISOString(), s.idHash).run();
}

/**
 * Password guessing limits: per IP and in total, so rotating IPs does not help. Counts every attempt up front (so
 * parallel guesses can't race past the limit); a success clears that IP's count. Only password checks and setup use
 * the global cap. Passkey sign-in cannot be guessed, so it never touches it: otherwise anyone could keep the owner
 * locked out just by asking for passkey challenges.
 */
async function rateLimit(env: Env, cipher: Cipher, req: Request): Promise<void> {
  const ipHash = await cipher.mac(`ip:${clientIp(req)}`);
  const since = new Date(Date.now() - ATTEMPT_WINDOW_MIN * 60_000).toISOString();
  const [perIp, global] = await env.DB.batch<{ n: number }>([
    env.DB.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE ip_hash = ? AND at >= ?").bind(ipHash, since),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM auth_attempts WHERE at >= ? AND ip_hash NOT LIKE '${PASSKEY_PREFIX}%'`).bind(since),
  ]);
  if ((perIp.results[0]?.n ?? 0) >= ATTEMPTS_PER_IP || (global.results[0]?.n ?? 0) >= ATTEMPTS_GLOBAL) {
    throw new HttpError(429, "too_many_attempts", `Try again in ${ATTEMPT_WINDOW_MIN} minutes.`);
  }
  await env.DB.prepare("INSERT INTO auth_attempts (ip_hash, at) VALUES (?, ?)").bind(ipHash, new Date().toISOString()).run();
}

const PASSKEY_PREFIX = "pk:";
const PASSKEY_FAILURES_PER_IP = 30;

/** Passkey failures, per IP only. Stops one client from making the Worker verify junk all day; never blocks others. */
async function passkeyIpKey(cipher: Cipher, req: Request): Promise<string> {
  return PASSKEY_PREFIX + (await cipher.mac(`pk-ip:${clientIp(req)}`));
}
async function passkeyLimit(env: Env, cipher: Cipher, req: Request): Promise<void> {
  const since = new Date(Date.now() - ATTEMPT_WINDOW_MIN * 60_000).toISOString();
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_attempts WHERE ip_hash = ? AND at >= ?")
    .bind(await passkeyIpKey(cipher, req), since)
    .first<{ n: number }>();
  if ((row?.n ?? 0) >= PASSKEY_FAILURES_PER_IP) throw new HttpError(429, "too_many_attempts", `Try again in ${ATTEMPT_WINDOW_MIN} minutes.`);
}
async function passkeyFailed(env: Env, cipher: Cipher, req: Request): Promise<void> {
  await env.DB.prepare("INSERT INTO auth_attempts (ip_hash, at) VALUES (?, ?)").bind(await passkeyIpKey(cipher, req), new Date().toISOString()).run();
}

async function clearAttempts(env: Env, cipher: Cipher, req: Request): Promise<void> {
  const ipHash = await cipher.mac(`ip:${clientIp(req)}`);
  await env.DB.prepare("DELETE FROM auth_attempts WHERE ip_hash = ?").bind(ipHash).run();
}

/**
 * Password verifier: HMAC-SHA-256 over username + password, keyed by a key derived from DATA_KEY (a pepper held only
 * in Worker secrets). Workers cannot run PBKDF2 above 100,000 iterations, and the free plan allows ~10 ms CPU per
 * request, so a slow hash is not available here. Instead: the verifier is useless without the Worker secret, the
 * password must pass the rules in core/password.ts (8+ characters, mixed, not a common one), and attempts are rate limited per IP and globally.
 */
async function passwordVerifier(cipher: Cipher, username: string, password: string): Promise<string> {
  return cipher.mac(`password:v2:${username}:${password.normalize("NFKC")}`);
}

/**
 * Checks username + password. Installs from before usernames existed only have a passphrase verifier: the first
 * successful login with the old passphrase sets the username and upgrades the verifier.
 */
async function checkPassword(env: Env, cipher: Cipher, usernameRaw: string, password: string): Promise<boolean> {
  const username = normalizeUsername(usernameRaw) ?? "";
  const stored = await getSetting(env.DB, "password_verifier");
  if (stored) {
    const storedUser = (await getSetting(env.DB, "username")) ?? "";
    // Always compute the MAC, so a wrong username takes as long as a wrong password.
    const ok = await cipher.macVerify(`password:v2:${username}:${password.normalize("NFKC")}`, stored);
    return ok && username === storedUser;
  }
  const legacy = await getSetting(env.DB, "passphrase_verifier");
  if (!legacy || !username) return false;
  if (!(await cipher.macVerify(`passphrase:v1:${password.normalize("NFKC")}`, legacy))) return false;
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('username', ?)").bind(username),
    env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('password_verifier', ?)").bind(await passwordVerifier(cipher, username, password)),
    env.DB.prepare("DELETE FROM settings WHERE key = 'passphrase_verifier'"),
  ]);
  return true;
}

/** For re-checks inside a session: the stored username is used. */
async function checkCurrentPassword(env: Env, cipher: Cipher, password: string): Promise<boolean> {
  const username = (await getSetting(env.DB, "username")) ?? "";
  if (!username) return false;
  return checkPassword(env, cipher, username, password);
}

/** A member's verifier is bound to the member id, so renaming the username keeps it valid and ids can't be swapped. */
async function memberVerifier(cipher: Cipher, memberId: string, password: string): Promise<string> {
  return cipher.mac(`member-password:v1:${memberId}:${password.normalize("NFKC")}`);
}

const NO_MEMBER = "member-password:v1:none";

/** Checks a member's username + password. Always computes one MAC, so an unknown username takes as long. */
async function checkMemberPassword(env: Env, cipher: Cipher, usernameRaw: string, password: string): Promise<{ id: string; name: string } | null> {
  const username = normalizeUsername(usernameRaw) ?? "";
  const row = username
    ? await env.DB.prepare("SELECT id, name_enc, verifier FROM members WHERE username = ?").bind(username).first<{ id: string; name_enc: string; verifier: string }>()
    : null;
  const ok = await cipher.macVerify(`member-password:v1:${row?.id ?? "none"}:${password.normalize("NFKC")}`, row?.verifier ?? (await cipher.mac(NO_MEMBER)));
  if (!row || !ok) return null;
  return { id: row.id, name: await cipher.decrypt(row.name_enc, `members:${row.id}:name`) };
}

async function memberUsername(env: Env, memberId: string): Promise<string | null> {
  return (await env.DB.prepare("SELECT username FROM members WHERE id = ?").bind(memberId).first<{ username: string }>())?.username ?? null;
}

async function constantTimeEqual(cipher: Cipher, a: string, b: string): Promise<boolean> {
  // Compare MACs of both values, so timing reveals nothing about the secret.
  return cipher.macVerify(`cmp:${a}`, await cipher.mac(`cmp:${b}`));
}

function validateCredentials(usernameRaw: unknown, password: unknown): { username: string; password: string } {
  const username = normalizeUsername(str(usernameRaw, "username", 64));
  if (!username) throw new HttpError(400, "bad_username", "Use 3 to 64 letters, digits, or . _ - @ +");
  const p = str(password, "password", 500);
  const problem = passwordProblem(username, p);
  if (problem) throw new HttpError(400, "weak_password", problem);
  return { username, password: p };
}

/**
 * WebAuthn challenges travel in a signed cookie, so asking for one writes nothing to D1 (no storage to fill, no
 * limit to trip). The cookie is HttpOnly, bound to its purpose, expires in 5 minutes, and is single use: a
 * successful verify records it as used.
 */
async function saveChallenge(cipher: Cipher, challenge: string, purpose: string): Promise<string> {
  const body = toB64url(utf8(JSON.stringify({ c: challenge, p: purpose, e: Date.now() + 5 * 60_000 })));
  return cookie(CHALLENGE_COOKIE, `${body}.${await cipher.mac(`challenge:${body}`)}`, 300);
}

async function takeChallenge(env: Env, cipher: Cipher, req: Request, purpose: string): Promise<{ challenge: string; used: () => Promise<void> }> {
  const raw = readCookie(req, CHALLENGE_COOKIE);
  if (!raw || raw.length > 600) throw new HttpError(400, "no_challenge");
  const [body, mac] = raw.split(".");
  if (!body || !mac || !(await cipher.macVerify(`challenge:${body}`, mac))) throw new HttpError(400, "no_challenge");
  let c: { c: string; p: string; e: number };
  try {
    c = JSON.parse(new TextDecoder().decode(fromB64url(body)));
  } catch {
    throw new HttpError(400, "no_challenge");
  }
  if (c.e < Date.now() || c.p !== purpose) throw new HttpError(400, "challenge_expired");
  const usedKey = `challenge:used:${await sha256b64url(body)}`;
  if (await getSetting(env.DB, usedKey)) throw new HttpError(400, "challenge_expired");
  return {
    challenge: c.c,
    // Housekeeping deletes it once `exp` has passed, like any `challenge:%` key.
    used: () => setSetting(env.DB, usedKey, JSON.stringify({ exp: c.e })),
  };
}

const clearChallenge = cookie(CHALLENGE_COOKIE, "", 0);

/**
 * The session cookie and the notification device cookie (PUSH_DEVICE_COOKIE in routes/misc.ts), both cleared. The
 * device cookie is scoped to /api/push, but a Set-Cookie with the same name and Path clears it from any response.
 */
function signedOutCookies(): Headers {
  const h = new Headers();
  h.append("Set-Cookie", cookie(COOKIE, "", 0));
  h.append("Set-Cookie", "muninn_push=; Path=/api/push; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
  return h;
}

function rp(req: Request) {
  const url = new URL(req.url);
  return { rpID: url.hostname, origin: url.origin };
}

/** Routes under /api/auth/*. Returns null when the path is not an auth route. */
export async function handleAuth(env: Env, req: Request, path: string, cipher: Cipher): Promise<Response | null> {
  const db = env.DB;
  const setupDone = (await getSetting(db, "setup_done")) === "1";

  if (path === "/api/auth/status" && req.method === "GET") {
    const s = await getSession(env, req);
    const pk = await db.prepare("SELECT COUNT(*) AS n FROM passkeys").first<{ n: number }>();
    const needsUsername = setupDone && !(await getSetting(db, "username"));
    let member: { name: string } | null = null;
    if (s?.memberId) {
      const m = await db.prepare("SELECT name_enc FROM members WHERE id = ?").bind(s.memberId).first<{ name_enc: string }>();
      member = { name: m ? await cipher.decrypt(m.name_enc, `members:${s.memberId}:name`) : "" };
    }
    return json({
      setup_done: setupDone,
      signed_in: !!s,
      role: s ? (s.memberId ? "member" : "owner") : null,
      member,
      has_passkey: (pk?.n ?? 0) > 0,
      needs_username: needsUsername,
      password_login: !(await passwordLoginOff(db)),
    });
  }

  if (path === "/api/auth/setup" && req.method === "POST") {
    if (setupDone) throw new HttpError(409, "already_set_up");
    await rateLimit(env, cipher, req);
    const body = await readJson<{ code?: unknown; username?: unknown; password?: unknown; tz?: unknown; name?: unknown }>(req);
    const code = str(body.code, "code", 200);
    if (!env.SETUP_CODE || env.SETUP_CODE.length < 16) throw new HttpError(500, "setup_code_missing");
    if (!(await constantTimeEqual(cipher, code, env.SETUP_CODE))) throw new HttpError(401, "bad_code");
    const cred = validateCredentials(body.username, body.password);
    const tz = str(body.tz, "tz", 64);
    if (!isValidTimeZone(tz)) throw new HttpError(400, "bad_tz");
    const name = str(body.name, "name", 80, { optional: true }) || "Me";
    const selfId = ulid();
    // Setup must also work on a database where the login was reset by hand (setup_done deleted) but other settings
    // and the "self" person are still there. Plain INSERTs on those keys hit the settings primary key and fail.
    const upsert = "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
    await db.batch([
      db.prepare(upsert).bind("username", cred.username),
      db.prepare(upsert).bind("password_verifier", await passwordVerifier(cipher, cred.username, cred.password)),
      db.prepare("DELETE FROM settings WHERE key = 'passphrase_verifier'"),
      db.prepare(upsert).bind("tz", tz),
      // Keep an existing version; old sessions are dropped below.
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_version', '1')"),
      db.prepare("DELETE FROM sessions"),
      // One "self" person only: keep the existing one (and the facts linked to it) on a re-setup.
      db
        .prepare(
          "INSERT INTO people (id, name_enc, aliases_enc, relation, created_at) SELECT ?, ?, ?, 'self', ? WHERE NOT EXISTS (SELECT 1 FROM people WHERE relation = 'self')",
        )
        .bind(
          selfId,
          await cipher.encrypt(name, `people:${selfId}:name`),
          await cipher.encrypt(JSON.stringify(["me"]), `people:${selfId}:aliases`),
          new Date().toISOString(),
        ),
      // Last, and a plain INSERT on purpose: if two setup calls race, the second hits the primary key here and its
      // whole batch (one transaction) rolls back.
      db.prepare("INSERT INTO settings (key, value) VALUES ('setup_done', '1')"),
    ]);
    await clearAttempts(env, cipher, req);
    const setCookie = await createSession(env, req);
    await notifySignIn(env, cipher, req, "password");
    return json({ ok: true }, 200, { "Set-Cookie": setCookie });
  }

  if (!setupDone) throw new HttpError(409, "setup_required");

  if (path === "/api/auth/login" && req.method === "POST") {
    // "Password sign-in off" is the owner's switch for the owner's account. Household members only have passwords, so
    // they can still sign in; with no members the route is closed as before.
    const ownerOff = await passwordLoginOff(db);
    if (ownerOff && !(await db.prepare("SELECT 1 FROM members LIMIT 1").first())) {
      throw new HttpError(403, "password_login_off", "Password sign-in is off. Use your passkey.");
    }
    await rateLimit(env, cipher, req);
    const body = await readJson<{ username?: unknown; password?: unknown }>(req);
    const username = str(body.username, "username", 64);
    const password = str(body.password, "password", 500);
    // With the owner's password sign-in off, the owner's password is never checked (a wrong-credentials answer, so the
    // reply doesn't tell anyone which username is the owner's).
    const ok = !ownerOff && (await checkPassword(env, cipher, username, password));
    if (!ok) {
      // A household member?
      const member = await checkMemberPassword(env, cipher, username, password);
      if (!member) throw new HttpError(401, "bad_credentials");
      await clearAttempts(env, cipher, req);
      const setCookie = await createSession(env, req, member.id);
      await notifySignIn(env, cipher, req, "password", member.name);
      return json({ ok: true }, 200, { "Set-Cookie": setCookie });
    }
    await clearAttempts(env, cipher, req);
    const setCookie = await createSession(env, req);
    // Passwords are the method that can be guessed or phished, so this sign-in must be announced like the others.
    await notifySignIn(env, cipher, req, "password");
    return json({ ok: true }, 200, { "Set-Cookie": setCookie });
  }

  // Invite links. The token is 256 random bits, so failures are limited per IP only (like passkeys): junk tokens must
  // not use up the global password cap and lock the owner out.
  if ((path === "/api/auth/join/check" || path === "/api/auth/join") && req.method === "POST") {
    await passkeyLimit(env, cipher, req);
    const body = await readJson<{ token?: unknown; name?: unknown; username?: unknown; password?: unknown }>(req);
    const invite = validInviteToken(body.token)
      ? await db
          .prepare("SELECT id FROM invites WHERE token_hash = ? AND used_at IS NULL AND canceled_at IS NULL AND expires_at > ?")
          .bind(await sha256b64url(body.token), new Date().toISOString())
          .first<{ id: string }>()
      : null;
    if (!invite) {
      await passkeyFailed(env, cipher, req);
      throw new HttpError(404, "invite_invalid", "This invite link has expired or was already used. Ask for a new one.");
    }
    if (path === "/api/auth/join/check") return json({ ok: true });
    const cred = validateCredentials(body.username, body.password);
    const name = str(body.name, "name", 80).trim();
    if (!name) throw new HttpError(400, "empty_name", "Add your name.");
    const taken =
      cred.username === (await getSetting(db, "username")) ||
      !!(await db.prepare("SELECT 1 FROM members WHERE username = ?").bind(cred.username).first());
    if (taken) throw new HttpError(409, "username_taken", "That username is taken. Pick another.");
    const count = await db.prepare("SELECT COUNT(*) AS n FROM members").first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_MEMBERS) throw new HttpError(409, "household_full");
    const id = ulid();
    const now = new Date().toISOString();
    // The invite is claimed by a conditional UPDATE in the same transaction: two joins racing on one link can't both
    // create a member (the loser's batch fails on the CHECK-like guard below and rolls back).
    const results = await db.batch([
      db.prepare("UPDATE invites SET used_at = ?, member_id = ? WHERE id = ? AND used_at IS NULL AND canceled_at IS NULL").bind(now, id, invite.id),
      db
        .prepare(
          "INSERT INTO members (id, username, name_enc, verifier, created_at) SELECT ?, ?, ?, ?, ? WHERE (SELECT member_id FROM invites WHERE id = ?) = ?",
        )
        .bind(id, cred.username, await cipher.encrypt(name, `members:${id}:name`), await memberVerifier(cipher, id, cred.password), now, invite.id, id),
    ]);
    if (!results[1].meta.changes) throw new HttpError(404, "invite_invalid", "This invite link was just used. Ask for a new one.");
    const setCookie = await createSession(env, req, id);
    await notifySignIn(env, cipher, req, "password", name);
    return json({ ok: true }, 200, { "Set-Cookie": setCookie });
  }

  if (path === "/api/auth/passkey/login/options" && req.method === "POST") {
    const { rpID } = rp(req);
    const opts = await generateAuthenticationOptions({ rpID, userVerification: "required" });
    return json(opts, 200, { "Set-Cookie": await saveChallenge(cipher, opts.challenge, "login") });
  }

  if ((path === "/api/auth/passkey/login/verify" || path === "/api/auth/passkey/reauth/verify") && req.method === "POST") {
    const purpose = path.includes("reauth") ? "reauth" : "login";
    const session = purpose === "reauth" ? await requireSession(env, req) : null;
    // Passkeys belong to the owner: a member session can't be made fresh with one.
    if (session?.memberId) throw new HttpError(403, "owner_only");
    await passkeyLimit(env, cipher, req);
    const ch = await takeChallenge(env, cipher, req, purpose);
    const expectedChallenge = ch.challenge;
    const response = await readJson<AuthenticationResponseJSON>(req, 16 * 1024);
    if (typeof response?.id !== "string") throw new HttpError(400, "bad_request");
    const row = await db
      .prepare("SELECT * FROM passkeys WHERE id = ?")
      .bind(response.id)
      .first<{ id: string; public_key: string; counter: number; transports: string | null }>();
    if (!row) {
      await passkeyFailed(env, cipher, req);
      throw new HttpError(401, "bad_credentials");
    }
    const { rpID, origin } = rp(req);
    let verified = false;
    let newCounter = row.counter;
    try {
      const r = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: row.id,
          publicKey: fromB64url(row.public_key),
          counter: row.counter,
          transports: row.transports ? JSON.parse(row.transports) : undefined,
        },
      });
      verified = r.verified;
      newCounter = r.authenticationInfo.newCounter;
    } catch (e) {
      console.warn("passkey verify failed", e instanceof Error ? e.message : e);
    }
    if (!verified) {
      await passkeyFailed(env, cipher, req);
      throw new HttpError(401, "bad_credentials");
    }
    await ch.used();
    await db
      .prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?")
      .bind(newCounter, new Date().toISOString(), row.id)
      .run();
    if (session) {
      await markFresh(env, session);
      return json({ ok: true }, 200, { "Set-Cookie": clearChallenge });
    }
    await clearAttempts(env, cipher, req);
    const headers = new Headers();
    headers.append("Set-Cookie", await createSession(env, req));
    await notifySignIn(env, cipher, req, "passkey");
    headers.append("Set-Cookie", clearChallenge);
    return json({ ok: true }, 200, headers);
  }

  // Everything below needs a session. Members reach only their own sign-in basics.
  const session = await requireSession(env, req);
  if (session.memberId && !memberAuthAllowed(path)) throw new HttpError(403, "owner_only");

  if (path === "/api/auth/passkey/reauth/options" && req.method === "POST") {
    const { rpID } = rp(req);
    const opts = await generateAuthenticationOptions({ rpID, userVerification: "required" });
    return json(opts, 200, { "Set-Cookie": await saveChallenge(cipher, opts.challenge, "reauth") });
  }

  if (path === "/api/auth/reauth" && req.method === "POST") {
    if (!session.memberId && (await passwordLoginOff(db))) throw new HttpError(403, "password_login_off", "Password sign-in is off. Use your passkey.");
    await rateLimit(env, cipher, req);
    const body = await readJson<{ password?: unknown }>(req);
    const password = str(body.password, "password", 500);
    const ok = session.memberId
      ? (await checkMemberPassword(env, cipher, (await memberUsername(env, session.memberId)) ?? "", password))?.id === session.memberId
      : await checkCurrentPassword(env, cipher, password);
    if (!ok) throw new HttpError(401, "bad_credentials");
    await clearAttempts(env, cipher, req);
    await markFresh(env, session);
    return json({ ok: true });
  }

  if (path === "/api/auth/passkey/register/options" && req.method === "POST") {
    requireFresh(session);
    const { rpID } = rp(req);
    const existing = await db.prepare("SELECT id, transports FROM passkeys").all<{ id: string; transports: string | null }>();
    const opts = await generateRegistrationOptions({
      rpName: "Muninn",
      rpID,
      userName: "muninn",
      userDisplayName: "Muninn",
      userID: utf8("muninn-owner"),
      attestationType: "none",
      excludeCredentials: existing.results.map((c) => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    return json(opts, 200, { "Set-Cookie": await saveChallenge(cipher, opts.challenge, "register") });
  }

  if (path === "/api/auth/passkey/register/verify" && req.method === "POST") {
    requireFresh(session);
    const ch = await takeChallenge(env, cipher, req, "register");
    const expectedChallenge = ch.challenge;
    const body = await readJson<{ response: RegistrationResponseJSON; label?: unknown }>(req, 32 * 1024);
    const { rpID, origin } = rp(req);
    let info;
    try {
      const r = await verifyRegistrationResponse({
        response: body.response,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
      if (!r.verified) throw new Error("not verified");
      info = r.registrationInfo;
    } catch (e) {
      console.warn("passkey registration failed", e instanceof Error ? e.message : e);
      throw new HttpError(400, "registration_failed");
    }
    await ch.used();
    await db
      .prepare("INSERT INTO passkeys (id, public_key, counter, transports, label, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(
        info.credential.id,
        toB64url(info.credential.publicKey),
        info.credential.counter,
        info.credential.transports ? JSON.stringify(info.credential.transports) : null,
        str(body.label, "label", 60, { optional: true }) || "Passkey",
        new Date().toISOString(),
      )
      .run();
    return json({ ok: true }, 200, { "Set-Cookie": clearChallenge });
  }

  if (path === "/api/auth/passkeys" && req.method === "GET") {
    const { results } = await db.prepare("SELECT id, label, created_at, last_used_at FROM passkeys ORDER BY created_at").all();
    return json({ passkeys: results });
  }

  if (path.startsWith("/api/auth/passkeys/") && req.method === "DELETE") {
    requireFresh(session);
    let id: string;
    try {
      id = decodeURIComponent(path.slice("/api/auth/passkeys/".length));
    } catch {
      throw new HttpError(400, "bad_request");
    }
    // With password sign-in off, the last passkey is the only way in: removing it would lock the owner out for good
    // (only a manual database reset gets back in). Same rule as turning password sign-in off without a passkey.
    if (await passwordLoginOff(db)) {
      const others = await db.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE id != ?").bind(id).first<{ n: number }>();
      if (!others?.n) throw new HttpError(409, "last_passkey", "This is your only way to sign in. Turn password sign-in back on, or add another passkey, first.");
    }
    await db.prepare("DELETE FROM passkeys WHERE id = ?").bind(id).run();
    return json({ ok: true });
  }

  if (path === "/api/auth/password" && req.method === "POST") {
    requireFresh(session);
    const body = await readJson<{ username?: unknown; password?: unknown }>(req);
    const cred = validateCredentials(body.username ?? (await getSetting(db, "username")) ?? "", body.password);
    if (await db.prepare("SELECT 1 FROM members WHERE username = ?").bind(cred.username).first()) {
      throw new HttpError(409, "username_taken", "A household member uses that username. Pick another.");
    }
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('username', ?)").bind(cred.username),
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('password_verifier', ?)").bind(await passwordVerifier(cipher, cred.username, cred.password)),
      db.prepare("DELETE FROM settings WHERE key = 'passphrase_verifier'"),
      // A new password usually means the old one may be known: every other sign-in ends, with its notifications.
      db.prepare("DELETE FROM push_subscriptions WHERE session_hash IS NOT NULL AND session_hash != ?").bind(session.idHash),
      // Only the owner's: household members keep their own sign-ins.
      db.prepare("DELETE FROM sessions WHERE id_hash != ? AND member_id IS NULL").bind(session.idHash),
    ]);
    return json({ ok: true, username: cred.username });
  }

  if (path === "/api/auth/username" && req.method === "GET") {
    return json({ username: session.memberId ? await memberUsername(env, session.memberId) : await getSetting(db, "username") });
  }

  if (path === "/api/auth/sessions" && req.method === "GET") {
    const { results } = await db
      .prepare("SELECT id_hash, created_at, last_seen_at, user_agent, member_id FROM sessions WHERE expires_at > ? AND version = ? ORDER BY last_seen_at DESC")
      .bind(new Date().toISOString(), await sessionVersion(db))
      .all<{ id_hash: string; created_at: string; last_seen_at: string; user_agent: string | null; member_id: string | null }>();
    const names = new Map<string, string>();
    for (const r of results) {
      if (!r.member_id || names.has(r.member_id)) continue;
      const m = await db.prepare("SELECT name_enc FROM members WHERE id = ?").bind(r.member_id).first<{ name_enc: string }>();
      if (m) names.set(r.member_id, await cipher.decrypt(m.name_enc, `members:${r.member_id}:name`));
    }
    return json({
      sessions: results.map((r) => ({
        // The id is a hash of the cookie, never the cookie: showing it to the signed-in owner gives nothing away.
        id: r.id_hash,
        device: deviceName(r.user_agent),
        created_at: r.created_at,
        last_seen_at: r.last_seen_at,
        current: r.id_hash === session.idHash,
        member: r.member_id ? (names.get(r.member_id) ?? "Household member") : null,
      })),
    });
  }

  if (path.startsWith("/api/auth/sessions/") && req.method === "DELETE") {
    requireFresh(session);
    const id = path.slice("/api/auth/sessions/".length);
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(id)) throw new HttpError(400, "bad_request");
    // That sign-in's notifications stop too: a device you sign out must not keep getting your reminders.
    await db.batch([db.prepare("DELETE FROM push_subscriptions WHERE session_hash = ?").bind(id), db.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(id)]);
    return json({ ok: true });
  }

  if (path === "/api/auth/password-login" && req.method === "POST") {
    requireFresh(session);
    const body = await readJson<{ enabled?: unknown }>(req);
    if (body.enabled === false) {
      const pk = await db.prepare("SELECT COUNT(*) AS n FROM passkeys").first<{ n: number }>();
      if (!pk?.n) throw new HttpError(409, "no_passkey", "Add a passkey first, or you'd lock yourself out.");
      await setSetting(db, "password_login", "0");
    } else {
      await db.prepare("DELETE FROM settings WHERE key = 'password_login'").run();
    }
    return json({ ok: true, password_login: body.enabled !== false });
  }

  if (path === "/api/auth/logout" && req.method === "POST") {
    // Signing out turns this browser's notifications off as well: by the sign-in that made them and, for devices
    // subscribed before that was recorded, by the endpoint the app sends.
    const body = await readJson<{ endpoint?: unknown }>(req).catch(() => ({}) as { endpoint?: unknown });
    const endpoint = typeof body.endpoint === "string" && body.endpoint.length <= 1000 ? body.endpoint : null;
    await db.batch([
      db.prepare("DELETE FROM push_subscriptions WHERE session_hash = ? OR endpoint = ?").bind(session.idHash, endpoint),
      db.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(session.idHash),
    ]);
    return json({ ok: true }, 200, signedOutCookies());
  }

  if (path === "/api/auth/logout-all" && req.method === "POST") {
    const v = (await sessionVersion(db)) + 1;
    const pv = Number((await getSetting(db, "push_device_version")) ?? "1") + 1;
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('session_version', ?)").bind(String(v)),
      // Every device stops getting pushes, and no browser can turn them back on without a new sign-in and Face ID.
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('push_device_version', ?)").bind(String(pv)),
      db.prepare("DELETE FROM push_subscriptions"),
      db.prepare("DELETE FROM sessions"),
    ]);
    return json({ ok: true }, 200, signedOutCookies());
  }

  return null;
}
