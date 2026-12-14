// Household members: invite links, what a member can reach (shared lists only), and removing them. Runs the real
// Worker router on the real migrations, so the allow-list and the list scoping are tested together.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { inviteState, memberAllowed, memberAuthAllowed, validInviteToken } from "../worker/core/household";
import { makeD1 } from "./d1-shim";

const worker = (await import("../worker/index")).default;

const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const SETUP_CODE = "SETUP-CODE-1234567890";
const OWNER = { username: "lauren", password: "Owner-pass-123!" };
const MEMBER = { username: "sam", password: "Member-pass-456!" };
const ID0 = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
let env: Env;
let ip = 0;

type Res = { status: number; body: any; cookie: string | null }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string | null } = {}): Promise<Res> {
  const headers: Record<string, string> = { Origin: "https://m.test", "CF-Connecting-IP": `198.51.100.${(ip++ % 250) + 1}` };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.cookie) headers.Cookie = opts.cookie;
  const r = await worker.fetch(new Request(`https://m.test${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }), env);
  const set = r.headers.get("Set-Cookie");
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, cookie: set ? set.split(";")[0] : null };
}

let owner: string;

async function invite(): Promise<string> {
  const r = await call("POST", "/api/household/invites", { body: {}, cookie: owner });
  expect(r.status).toBe(200);
  return r.body.link.split("#/join/")[1];
}

async function join(token: string, cred = MEMBER, name = "Sam"): Promise<Res> {
  return call("POST", "/api/auth/join", { body: { token, name, ...cred } });
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  env = { DB: makeD1(), DATA_KEY: KEY, SETUP_CODE } as unknown as Env;
  const r = await call("POST", "/api/auth/setup", { body: { code: SETUP_CODE, tz: "America/Chicago", name: "Lauren", ...OWNER } });
  expect(r.status).toBe(200);
  owner = r.cookie!;
});

describe("rules", () => {
  it("members get an allow-list, not a block-list", () => {
    expect(memberAllowed("/api/lists", "GET")).toBe(true);
    expect(memberAllowed(`/api/lists/${ID0}`, "PATCH")).toBe(true);
    expect(memberAllowed(`/api/lists/${ID0}`, "DELETE")).toBe(false);
    expect(memberAllowed(`/api/entries/${ID0}`, "DELETE")).toBe(true);
    for (const p of ["/api/items", "/api/people", "/api/chat", "/api/settings", "/api/export", "/api/household", "/api/know", "/api/something-new"]) {
      expect(memberAllowed(p, "GET")).toBe(false);
    }
    expect(memberAuthAllowed("/api/auth/status")).toBe(true);
    expect(memberAuthAllowed("/api/auth/passkey/register/options")).toBe(false);
    expect(memberAuthAllowed("/api/auth/sessions")).toBe(false);
  });

  it("invite tokens and states", () => {
    expect(validInviteToken("mnh_" + "a".repeat(43))).toBe(true);
    expect(validInviteToken("mnn_" + "a".repeat(43))).toBe(false);
    expect(validInviteToken("mnh_short")).toBe(false);
    const now = new Date("2026-12-14T12:00:00Z");
    expect(inviteState({ used_at: null, canceled_at: null, expires_at: "2026-12-15T00:00:00Z" }, now)).toBe("open");
    expect(inviteState({ used_at: null, canceled_at: null, expires_at: "2026-12-14T11:00:00Z" }, now)).toBe("expired");
    expect(inviteState({ used_at: "x", canceled_at: null, expires_at: "2026-12-15T00:00:00Z" }, now)).toBe("used");
  });
});

describe("invites", () => {
  it("a link works once and makes a member session", async () => {
    const token = await invite();
    expect((await call("POST", "/api/auth/join/check", { body: { token } })).status).toBe(200);
    const j = await join(token);
    expect(j.status).toBe(200);
    const st = await call("GET", "/api/auth/status", { cookie: j.cookie });
    expect(st.body).toMatchObject({ signed_in: true, role: "member", member: { name: "Sam" } });
    expect((await join(token, { username: "other", password: MEMBER.password })).status).toBe(404);
    expect((await call("GET", "/api/auth/status", { cookie: owner })).body.role).toBe("owner");
  });

  it("only a hash of the token is stored", async () => {
    const token = await invite();
    const row = await env.DB.prepare("SELECT token_hash FROM invites").first<{ token_hash: string }>();
    expect(row!.token_hash).not.toContain(token.slice(4, 20));
  });

  it("a canceled link stops working, and junk tokens are refused", async () => {
    const token = await invite();
    const h = await call("GET", "/api/household", { cookie: owner });
    expect(h.body.invites).toHaveLength(1);
    expect((await call("DELETE", `/api/household/invites/${h.body.invites[0].id}`, { cookie: owner })).status).toBe(200);
    expect((await join(token)).status).toBe(404);
    expect((await join("mnh_" + "x".repeat(43))).status).toBe(404);
    expect((await join("nope")).status).toBe(404);
  });

  it("an expired link stops working", async () => {
    const token = await invite();
    await env.DB.prepare("UPDATE invites SET expires_at = ?").bind(new Date(Date.now() - 1000).toISOString()).run();
    expect((await join(token)).status).toBe(404);
  });

  it("the owner's username can't be taken, and the owner can't take a member's", async () => {
    expect((await join(await invite(), { username: OWNER.username, password: MEMBER.password })).status).toBe(409);
    const token = await invite();
    expect((await join(token)).status).toBe(200);
    const pw = await call("POST", "/api/auth/password", { body: { username: MEMBER.username, password: OWNER.password }, cookie: owner });
    expect(pw.status).toBe(409);
  });

  it("weak passwords are refused like the owner's", async () => {
    expect((await join(await invite(), { username: "sam", password: "short" })).status).toBe(400);
  });

  it("making a link needs a fresh check", async () => {
    await env.DB.prepare("UPDATE sessions SET reauth_at = ?").bind(new Date(Date.now() - 3600_000).toISOString()).run();
    expect((await call("POST", "/api/household/invites", { body: {}, cookie: owner })).status).toBe(403);
  });
});

describe("what a member can reach", () => {
  let member: string;
  let privateList: string;
  let sharedList: string;

  beforeEach(async () => {
    member = (await join(await invite())).cookie!;
    privateList = (await call("POST", "/api/lists", { body: { name: "Birthday surprise" }, cookie: owner })).body.list.id;
    sharedList = (await call("POST", "/api/lists", { body: { name: "Groceries", shared: true }, cookie: owner })).body.list.id;
    await call("POST", `/api/lists/${privateList}/entries`, { body: { text: "Lego set" }, cookie: owner });
    await call("POST", `/api/lists/${sharedList}/entries`, { body: { text: "eggs, milk" }, cookie: owner });
  });

  it("nothing personal of the owner's", async () => {
    for (const p of ["/api/items?view=open", "/api/people", "/api/chat", "/api/brief", "/api/settings", "/api/household", "/api/calendar", "/api/search?q=lego"]) {
      expect((await call("GET", p, { cookie: member })).status, p).toBe(403);
    }
    expect((await call("POST", "/api/capture", { body: { text: "hi" }, cookie: member })).status).toBe(403);
    expect((await call("GET", "/api/auth/sessions", { cookie: member })).status).toBe(403);
    expect((await call("POST", "/api/auth/passkey/register/options", { body: {}, cookie: member })).status).toBe(403);
    expect((await call("POST", "/api/auth/logout-all", { body: {}, cookie: member })).status).toBe(403);
  });

  it("only shared lists", async () => {
    const lists = await call("GET", "/api/lists", { cookie: member });
    expect(lists.body.lists.map((l: { name: string }) => l.name)).toEqual(["Groceries"]);
    expect((await call("GET", `/api/lists/${privateList}`, { cookie: member })).status).toBe(404);
    expect((await call("POST", `/api/lists/${privateList}/entries`, { body: { text: "x" }, cookie: member })).status).toBe(404);
    expect((await call("POST", `/api/lists/${privateList}/clear-done`, { body: {}, cookie: member })).status).toBe(404);
    const priv = await call("GET", `/api/lists/${privateList}`, { cookie: owner });
    const entry = priv.body.entries[0].id;
    expect((await call("PATCH", `/api/entries/${entry}`, { body: { done: true }, cookie: member })).status).toBe(404);
    expect((await call("DELETE", `/api/entries/${entry}`, { cookie: member })).status).toBe(404);
    // The owner still sees everything.
    expect((await call("GET", "/api/lists", { cookie: owner })).body.lists).toHaveLength(2);
  });

  it("works on shared lists, but can't unshare or delete them", async () => {
    const add = await call("POST", `/api/lists/${sharedList}/entries`, { body: { text: "bread" }, cookie: member });
    expect(add.status).toBe(200);
    const id = add.body.added[0].id;
    expect((await call("PATCH", `/api/entries/${id}`, { body: { done: true }, cookie: member })).status).toBe(200);
    expect((await call("DELETE", `/api/entries/${id}`, { cookie: member })).status).toBe(200);
    expect((await call("PATCH", `/api/lists/${sharedList}`, { body: { name: "Food" }, cookie: member })).status).toBe(200);
    expect((await call("PATCH", `/api/lists/${sharedList}`, { body: { shared: false }, cookie: member })).status).toBe(403);
    expect((await call("DELETE", `/api/lists/${sharedList}`, { cookie: member })).status).toBe(403);
  });

  it("a list a member makes is shared; the owner can share and unshare", async () => {
    const made = await call("POST", "/api/lists", { body: { name: "Hardware store" }, cookie: member });
    const mine = await call("GET", "/api/lists", { cookie: owner });
    expect(mine.body.lists.find((l: { id: string }) => l.id === made.body.list.id).shared).toBe(true);
    expect((await call("PATCH", `/api/lists/${privateList}`, { body: { shared: true }, cookie: owner })).body.list.shared).toBe(true);
    expect((await call("GET", "/api/lists", { cookie: member })).body.lists).toHaveLength(3);
  });

  it("an item's steps stay private", async () => {
    await env.DB.prepare(
      "INSERT INTO items (id, kind, title_enc, status, created_at, updated_at) VALUES (?, 'task', 'x', 'open', ?, ?)",
    )
      .bind(ID0, new Date().toISOString(), new Date().toISOString())
      .run();
    await env.DB.prepare("INSERT INTO list_entries (id, item_id, text_enc, done, position, created_at, updated_at) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAW', ?, 'x', 0, 1, 'x', 'x')")
      .bind(ID0)
      .run();
    expect((await call("PATCH", "/api/entries/01ARZ3NDEKTSV4RRFFQ69G5FAW", { body: { done: true }, cookie: member })).status).toBe(404);
    expect((await call("GET", `/api/items/${ID0}/steps`, { cookie: member })).status).toBe(403);
  });

  it("signs back in with their password, even with the owner's password sign-in off", async () => {
    expect((await call("POST", "/api/auth/login", { body: MEMBER })).status).toBe(200);
    await env.DB.prepare("INSERT INTO passkeys (id, public_key, counter, created_at) VALUES ('pk', 'x', 0, 'x')").run();
    expect((await call("POST", "/api/auth/password-login", { body: { enabled: false }, cookie: owner })).status).toBe(200);
    expect((await call("POST", "/api/auth/login", { body: MEMBER })).status).toBe(200);
    // The owner's password is no longer accepted.
    expect((await call("POST", "/api/auth/login", { body: OWNER })).status).toBe(401);
    // A member re-checks with their own password.
    expect((await call("POST", "/api/auth/reauth", { body: { password: MEMBER.password }, cookie: member })).status).toBe(200);
    expect((await call("POST", "/api/auth/reauth", { body: { password: OWNER.password }, cookie: member })).status).toBe(401);
  });

  it("the owner sees members and their sign-ins; removing one ends them at once", async () => {
    const h = await call("GET", "/api/household", { cookie: owner });
    expect(h.body.members).toMatchObject([{ name: "Sam", username: "sam" }]);
    const sessions = await call("GET", "/api/auth/sessions", { cookie: owner });
    expect(sessions.body.sessions.some((s: { member: string | null }) => s.member === "Sam")).toBe(true);
    // The owner changing their password leaves members signed in.
    await call("POST", "/api/auth/password", { body: { password: "Owner-pass-789!" }, cookie: owner });
    expect((await call("GET", "/api/lists", { cookie: member })).status).toBe(200);
    expect((await call("DELETE", `/api/household/members/${h.body.members[0].id}`, { cookie: owner })).status).toBe(200);
    expect((await call("GET", "/api/lists", { cookie: member })).status).toBe(401);
    expect((await call("POST", "/api/auth/login", { body: MEMBER })).status).toBe(401);
  });
});
