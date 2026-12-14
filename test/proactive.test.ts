// Proactive notifications: the daily suggestion, calendar heads-ups, the richer morning brief, and push diagnostics.
import { createECDH, randomBytes } from "node:crypto";
import ece from "http_ece";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { briefHasContent, briefNotice, eventNotice, tipNotice } from "../worker/core/notify";
import { DEFAULT_NUDGE_SETTINGS, eventsDue, nudgeSettings, pushErrorText, tipPushDue, type EventRow } from "../worker/core/nudges";
import { DEFAULT_REMINDER_SETTINGS } from "../worker/core/reminders";
import { Cipher } from "../worker/lib/crypto";
import { setSetting } from "../worker/lib/settings";
import { vapidKeysMatch } from "../worker/lib/webpush";
import { Repo } from "../worker/repo";
import { addFactSmart } from "../worker/engine";
import { checkPush, getHealth, getSettings, putSettings, subscribePush, testPush, trustedPushDevice } from "../worker/routes/misc";
import { createSession, handleAuth } from "../worker/auth";
import { sha256b64url } from "../worker/lib/crypto";
import { runScheduled } from "../worker/scheduled";
import { makeD1 } from "./d1-shim";

const TZ = "America/Chicago";
const S = { ...DEFAULT_REMINDER_SETTINGS, tz: TZ };
const N = DEFAULT_NUDGE_SETTINGS;
const toB64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");

describe("nudge settings", () => {
  it("defaults, and ignores values the cron could not honour", () => {
    expect(nudgeSettings(new Map())).toEqual({ tipsPush: true, nudgeTime: "12:30", eventLeadMin: 15 });
    expect(nudgeSettings(new Map([["event_lead_min", "7"], ["nudge_time", "25:00"]]))).toMatchObject({ eventLeadMin: 15, nudgeTime: "12:30" });
    expect(nudgeSettings(new Map([["event_lead_min", "0"], ["tips_push", "0"]]))).toMatchObject({ eventLeadMin: 0, tipsPush: false });
    // Suggestions switched off altogether means none are pushed either.
    expect(nudgeSettings(new Map([["tips_enabled", "0"]])).tipsPush).toBe(false);
  });
});

describe("daily suggestion timing", () => {
  // 2026-11-24 in Chicago (UTC-6).
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 24, h + 6, m));
  const due = (now: Date, o: Partial<{ sentToday: boolean; pushesSentToday: number }> = {}, n = N) =>
    tipPushDue({ now, s: S, n, sentToday: false, pushesSentToday: 0, ...o });

  it("goes out from the nudge time, once", () => {
    expect(due(at(12, 25))).toBe(false);
    expect(due(at(12, 30))).toBe(true);
    expect(due(at(18))).toBe(true); // catch-up after a missed run
    expect(due(at(18), { sentToday: true })).toBe(false);
  });
  it("respects quiet hours, the daily cap and the switch", () => {
    expect(due(at(22, 30))).toBe(false);
    expect(due(at(13), { pushesSentToday: S.dailyCap })).toBe(false);
    expect(due(at(13), {}, { ...N, tipsPush: false })).toBe(false);
  });
});

describe("calendar heads-ups", () => {
  const now = new Date("2026-11-24T15:45:00Z"); // 09:45 in Chicago
  const ev = (id: string, start: string, o: Partial<EventRow> = {}): EventRow => ({ id, all_day: 0, start_at: start, notified_start: null, ...o });

  it("picks timed events starting within the lead time", () => {
    const rows = [
      ev("a", "2026-11-24T16:00:00.000Z"), // in 15 min
      ev("b", "2026-11-24T16:05:00.000Z"), // in 20 min: next run
      ev("c", "2026-11-24T15:40:00.000Z"), // already started
      ev("d", "2026-11-24", { all_day: 1 }),
    ];
    expect(eventsDue(rows, now, S, 15).map((r) => r.id)).toEqual(["a"]);
    expect(eventsDue(rows, now, S, 30).map((r) => r.id)).toEqual(["a", "b"]);
    expect(eventsDue(rows, now, S, 0)).toEqual([]);
  });
  it("sends once per start time, again if the event moves", () => {
    expect(eventsDue([ev("a", "2026-11-24T16:00:00.000Z", { notified_start: "2026-11-24T16:00:00.000Z" })], now, S, 15)).toEqual([]);
    expect(eventsDue([ev("a", "2026-11-24T15:55:00.000Z", { notified_start: "2026-11-24T16:00:00.000Z" })], now, S, 15)).toHaveLength(1);
  });
  it("skips quiet hours instead of sending late", () => {
    const night = new Date("2026-11-25T05:00:00Z"); // 23:00
    expect(eventsDue([ev("a", "2026-11-25T05:10:00.000Z")], night, S, 15)).toEqual([]);
  });
});

describe("notification text", () => {
  it("the brief lists items, events and dates, one line each", () => {
    const b = { today: 2, overdue: 0, titles: ["Pay rent", "Call mom"], events: { count: 3, first: "09:30" }, dates: { count: 1, titles: ["Emma's birthday Tue"] } };
    expect(briefNotice(b).body).toBe("2 for today: Pay rent and Call mom\n3 events, first at 09:30\nComing up: Emma's birthday Tue");
    expect(briefNotice({ ...b, titles: null, dates: { count: 2, titles: null } }).body).toBe("2 for today\n3 events, first at 09:30\n2 dates coming up");
  });
  it("a day with only a birthday coming still gets a brief; an empty day does not", () => {
    expect(briefHasContent({ today: 0, overdue: 0, titles: null, dates: { count: 1, titles: null } })).toBe(true);
    expect(briefHasContent({ today: 0, overdue: 0, titles: null, events: { count: 0, first: null }, dates: { count: 0, titles: null } })).toBe(false);
    expect(briefNotice({ today: 0, overdue: 0, titles: null, events: { count: 1, first: "14:00" } }).body).toBe("1 event at 14:00");
  });
  it("tips and events hide their text when titles are off", () => {
    expect(tipNotice({ title: null, body: null })).toMatchObject({ title: "Muninn", body: "A suggestion is waiting for you" });
    expect(tipNotice({ title: "Emma's birthday in 9 days", body: "Gift idea saved: Blue Lego set" })).toMatchObject({ title: "Emma's birthday in 9 days", url: "/" });
    expect(eventNotice({ id: "e1", title: null, at: "10:00", minutes: 15, location: null })).toMatchObject({ title: "Event soon", body: "Starts 10:00, in 15 minutes", tag: "event-e1" });
    expect(eventNotice({ id: "e1", title: "Dentist", at: "10:00", minutes: 1, location: "Main St" }).body).toBe("10:00, in 1 minute\nMain St");
  });
  it("explains push service errors in actionable words", () => {
    expect(pushErrorText(403)).toMatch(/turn notifications on again/);
    expect(pushErrorText(410)).toMatch(/turn them on again/);
    expect(pushErrorText(503)).toMatch(/try again/);
    expect(pushErrorText(400)).toMatch(/HTTP 400/);
  });
});

describe("VAPID key pair check", () => {
  it("accepts a matching pair and rejects a mixed one", async () => {
    const gen = async () => {
      const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
      return { publicKey: toB64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer), privateKey: ((await crypto.subtle.exportKey("jwk", kp.privateKey)) as JsonWebKey).d! };
    };
    const a = await gen();
    const b = await gen();
    expect(await vapidKeysMatch(a)).toBe(true);
    expect(await vapidKeysMatch({ publicKey: a.publicKey, privateKey: b.privateKey })).toBe(false);
    expect(await vapidKeysMatch({ publicKey: a.publicKey, privateKey: "not-a-key" })).toBe(false);
  });
});

// ---- against the real schema ----

const KEY = toB64(crypto.getRandomValues(new Uint8Array(32)));
let env: Env;
let repo: Repo;
let device: { ua: ReturnType<typeof createECDH>; auth: Buffer };
let status = 201;
const sent: { title: string; body: string; tag: string; url: string }[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  sent.length = 0;
  status = 201;
  env = { DB: makeD1(), DATA_KEY: KEY, PARSE_MODEL: "claude-haiku-5-5", ANTHROPIC_API_KEY: "" } as unknown as Env;
  repo = new Repo(env, await Cipher.fromSecret(KEY), TZ);
  for (const [k, v] of [["setup_done", "1"], ["tz", TZ], ["holidays", "off"]]) await setSetting(env.DB, k, v);
  const vapid = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  Object.assign(env, {
    VAPID_PUBLIC_KEY: toB64((await crypto.subtle.exportKey("raw", vapid.publicKey)) as ArrayBuffer),
    VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey("jwk", vapid.privateKey)) as JsonWebKey).d,
    VAPID_SUBJECT: "mailto:t@example.invalid",
  });
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  device = { ua, auth: randomBytes(16) };
  await env.DB.prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, device_label, created_at) VALUES ('s1', 'https://web.push.apple.com/x', ?, ?, 'iPhone', ?)")
    .bind(toB64(ua.getPublicKey()), toB64(device.auth), new Date().toISOString())
    .run();
  // The push service: decrypt what the Worker sent, the way the phone would.
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://web.push.apple.com/")) throw new Error("unexpected fetch " + url);
    if (status < 300) {
      const plain = ece.decrypt(Buffer.from(init.body as Uint8Array), { version: "aes128gcm", privateKey: device.ua, authSecret: device.auth });
      sent.push(JSON.parse(plain.toString()));
    }
    return new Response("", { status });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function addEvent(id: string, startIso: string, title: string) {
  const db = env.DB;
  const now = new Date().toISOString();
  await db.prepare("INSERT OR IGNORE INTO google_accounts (id, sub_mac, email_enc, refresh_token_enc, created_at) VALUES ('g1', 'm', 'x', 'x', ?)").bind(now).run();
  await db.prepare("INSERT OR IGNORE INTO google_calendars (id, account_id, cal_mac, cal_id_enc, name_enc) VALUES ('c1', 'g1', 'cm', 'x', ?)").bind(await repo.cipher.encrypt("Work", "google_calendars:c1:name")).run();
  const end = new Date(Date.parse(startIso) + 3600_000).toISOString();
  await db
    .prepare("INSERT INTO calendar_events (id, calendar_id, etag, all_day, start_at, end_at, title_enc, location_enc) VALUES (?, 'c1', 'e', 0, ?, ?, ?, NULL)")
    .bind(id, startIso, end, await repo.cipher.encrypt(title, `calendar_events:${id}:title`))
    .run();
}

describe("cron: proactive pushes", () => {
  it("sends a heads-up before a calendar event once, and again when it moves", async () => {
    await addEvent("ev1", "2026-11-24T16:00:00.000Z", "Dentist"); // 10:00 Chicago
    await runScheduled(env, new Date("2026-11-24T15:40:00Z")); // 20 min before: not yet
    expect(sent.filter((p) => p.tag.startsWith("event"))).toEqual([]);
    await runScheduled(env, new Date("2026-11-24T15:45:00Z"));
    await runScheduled(env, new Date("2026-11-24T15:50:00Z"));
    const heads = sent.filter((p) => p.tag === "event-ev1");
    expect(heads).toHaveLength(1);
    expect(heads[0]).toMatchObject({ title: "Dentist", body: "10:00 AM, in 15 minutes" });

    await env.DB.prepare("UPDATE calendar_events SET start_at = '2026-11-24T16:30:00.000Z' WHERE id = 'ev1'").run();
    await runScheduled(env, new Date("2026-11-24T16:15:00Z"));
    expect(sent.filter((p) => p.tag === "event-ev1")).toHaveLength(2);
  });

  it("puts today's events and a coming birthday in the brief, even with no task due", async () => {
    await addEvent("ev1", "2026-11-24T19:00:00.000Z", "Standup"); // 13:00 Chicago
    const emma = await repo.createPerson("Emma", "daughter", ["daughter"]);
    await addFactSmart(repo, { subjectType: "person", subjectId: emma.id, key: "birthday", value: "--11-26", source: "told" }, TZ);
    // Leave triggers out of it: their tasks would make the brief due anyway.
    await env.DB.prepare("UPDATE triggers SET active = 0").run();
    await env.DB.prepare("DELETE FROM items").run();
    await runScheduled(env, new Date("2026-11-24T13:00:00Z")); // 07:00 Chicago
    const brief = sent.find((p) => p.tag === "brief");
    expect(brief?.body).toBe("1 event at 1:00 PM\nComing up: Emma's birthday Thu");
    await runScheduled(env, new Date("2026-11-24T13:05:00Z"));
    expect(sent.filter((p) => p.tag === "brief")).toHaveLength(1);
  });

  it("sends nothing on an empty morning", async () => {
    await runScheduled(env, new Date("2026-11-24T13:00:00Z"));
    expect(sent.filter((p) => p.tag === "brief")).toEqual([]);
  });

  it("pushes the best suggestion once a day, and never the same one twice", async () => {
    const emma = await repo.createPerson("Emma", "daughter", ["daughter"]);
    await addFactSmart(repo, { subjectType: "person", subjectId: emma.id, key: "birthday", value: "--12-02", source: "told" }, TZ);
    for (const t of ["2026-11-24T18:00:00Z", "2026-11-24T18:30:00Z", "2026-11-24T19:00:00Z"]) await runScheduled(env, new Date(t));
    const tips = sent.filter((p) => p.tag === "tip");
    expect(tips).toHaveLength(1);
    expect(tips[0].title).toMatch(/Emma/);
    const pushed = await env.DB.prepare("SELECT COUNT(*) AS n FROM tips WHERE pushed_at IS NOT NULL").first<{ n: number }>();
    expect(pushed!.n).toBe(1);
    // Next day: the same tip is still the best, but it was already pushed.
    const before = sent.length;
    await runScheduled(env, new Date("2026-11-25T18:35:00Z"));
    expect(sent.slice(before).filter((p) => p.tag === "tip" && /Emma/.test(p.title) && p.title === tips[0].title)).toEqual([]);
  });

  it("hides titles from every push when the user asks", async () => {
    await setSetting(env.DB, "push_titles", "0");
    await addEvent("ev1", "2026-11-24T16:00:00.000Z", "Dentist");
    await runScheduled(env, new Date("2026-11-24T15:45:00Z")); // the brief (catching up) and the heads-up
    expect(sent.map((p) => p.tag)).toEqual(expect.arrayContaining(["brief", "event-ev1"]));
    expect(JSON.stringify(sent)).not.toMatch(/Dentist/);
  });

  it("hides titles from arrival nudges too", async () => {
    const { createToken, shortcutArrive } = await import("../worker/routes/tokens");
    const mk = await createToken(repo, new Request("https://m.test/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope: "nudge" }) }));
    const nudge = ((await mk.json()) as { token: string }).token;
    await env.DB.prepare("INSERT INTO items (id, kind, title_enc, status, place_hint, created_at, updated_at) VALUES ('01J0000000000000000000000P', 'task', ?, 'open', 'pharmacy', 'x', 'x')")
      .bind(await repo.cipher.encrypt("Pick up prescription", "items:01J0000000000000000000000P:title"))
      .run();
    const arrive = () => shortcutArrive(env, new Request("https://m.test/api/shortcut/arrive", { method: "POST", headers: { Authorization: `Bearer ${nudge}`, "Content-Type": "text/plain" }, body: "pharmacy" }), repo.cipher);
    await setSetting(env.DB, "push_titles", "0");
    await arrive();
    const hidden = sent.filter((p) => p.tag === "arrival");
    expect(hidden).toHaveLength(1);
    expect(hidden[0].body).toBe("1 thing to do here");
    expect(JSON.stringify(sent)).not.toMatch(/prescription/);
    // With titles allowed (and the 2-hour cooldown cleared), the title is shown.
    await setSetting(env.DB, "push_titles", "1");
    await env.DB.prepare("DELETE FROM events WHERE nudge_type = 'arrival'").run();
    await arrive();
    expect(sent.filter((p) => p.tag === "arrival")[1].body).toBe("Pick up prescription");
  });
});

describe("push diagnostics", () => {
  const req = (body: unknown, method = "POST") => new Request("https://m.test/api/x", { method, headers: { "Content-Type": "application/json", Origin: "https://m.test" }, body: JSON.stringify(body) });

  it("records why a device fails, explains it, and clears it on success", async () => {
    status = 403;
    const r = (await (await testPush(repo)).json()) as { sent: number; errors: string[] };
    expect(r.sent).toBe(0);
    expect(r.errors[0]).toMatch(/^iPhone: The push key changed/);
    const row = await env.DB.prepare("SELECT fail_count, last_error FROM push_subscriptions").first<{ fail_count: number; last_error: string }>();
    expect(row).toMatchObject({ fail_count: 1, last_error: expect.stringMatching(/push key changed/) });
    const h = (await (await getHealth(repo)).json()) as { push: { failing: unknown; keys_match: boolean } };
    expect(h.push.keys_match).toBe(true);
    expect(h.push.failing).toMatchObject({ device: "iPhone" });

    status = 201;
    expect(((await (await testPush(repo)).json()) as { sent: number }).sent).toBe(1);
    expect(await env.DB.prepare("SELECT fail_count, last_error FROM push_subscriptions").first()).toEqual({ fail_count: 0, last_error: null });
  });

  it("removes a device the push service says is gone, and the health view says so", async () => {
    status = 410;
    await testPush(repo);
    expect(await env.DB.prepare("SELECT 1 FROM push_subscriptions").first()).toBeNull();
    const h = (await (await getHealth(repo)).json()) as { push: { removed: { device: string } | null; devices: number } };
    expect(h.push).toMatchObject({ devices: 0, removed: { device: "iPhone" } });
  });

  it("tells a browser whether its own subscription is known, only with its auth secret", async () => {
    const known = (body: unknown) => checkPush(repo, req(body)).then((r) => r.json() as Promise<{ known: boolean }>);
    expect((await known({ endpoint: "https://web.push.apple.com/x", auth: toB64(device.auth) })).known).toBe(true);
    expect((await known({ endpoint: "https://web.push.apple.com/x", auth: toB64(randomBytes(16)) })).known).toBe(false);
    expect((await known({ endpoint: "https://web.push.apple.com/other", auth: toB64(device.auth) })).known).toBe(false);
  });

  it("flags a private key that is not the public key's pair", async () => {
    const other = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    env.VAPID_PRIVATE_KEY = ((await crypto.subtle.exportKey("jwk", other.privateKey)) as JsonWebKey).d!;
    const h = (await (await getHealth(repo)).json()) as { push: { keys_match: boolean } };
    expect(h.push.keys_match).toBe(false);
  });

  it("validates the new settings", async () => {
    const put = (body: unknown) => putSettings(repo, req(body, "PUT"));
    await expect(put({ event_lead_min: "7" })).rejects.toThrow();
    await expect(put({ nudge_time: "noon" })).rejects.toThrow();
    await expect(put({ tips_push: "yes" })).rejects.toThrow();
    await put({ event_lead_min: "30", nudge_time: "17:45", tips_push: "0" });
    const s = (await (await getSettings(repo)).json()) as { settings: Record<string, string> };
    expect(s.settings).toMatchObject({ event_lead_min: "30", nudge_time: "17:45", tips_push: "0", daily_cap: "5" });
  });

  it("keeps a chosen temperature unit and clock, which win over the currency", async () => {
    const put = (body: unknown) => putSettings(repo, req(body, "PUT"));
    let s = (await (await getSettings(repo)).json()) as { settings: Record<string, string> };
    expect(s.settings).toMatchObject({ temp_unit: "auto", clock: "auto" });
    await expect(put({ temp_unit: "K" })).rejects.toThrow();
    await expect(put({ clock: "13" })).rejects.toThrow();
    await put({ temp_unit: "C", clock: "24" });
    s = (await (await getSettings(repo)).json()) as { settings: Record<string, string> };
    expect(s.settings).toMatchObject({ temp_unit: "C", clock: "24" });
    const { styleOf } = await import("../worker/core/units");
    const { getSettingsMap } = await import("../worker/lib/settings");
    expect(styleOf(await getSettingsMap(env.DB))).toEqual({ fahrenheit: false, h12: false });
  });
});

describe("notification switch: device cookie", () => {
  const sub = (cookie?: string) =>
    new Request("https://m.test/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://m.test", ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({ endpoint: "https://web.push.apple.com/new", keys: { p256dh: toB64(device.ua.getPublicKey()), auth: toB64(device.auth) } }),
    });

  it("is handed out on the first subscribe and lets the same browser reconnect later", async () => {
    const { subscribePush, trustedPushDevice } = await import("../worker/routes/misc");
    const res = await subscribePush(repo, sub());
    const set = res.headers.get("Set-Cookie")!;
    expect(set).toMatch(/^muninn_push=[\w-]+\.[\w-]+; Path=\/api\/push; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
    const cookie = set.split(";")[0];
    expect(await trustedPushDevice(repo, sub(cookie))).toBe(true);
    // Already trusted: no new cookie.
    expect((await subscribePush(repo, sub(cookie))).headers.get("Set-Cookie")).toBeNull();
  });

  it("can't be forged or carried to another installation", async () => {
    const { subscribePush, trustedPushDevice } = await import("../worker/routes/misc");
    const cookie = (await subscribePush(repo, sub())).headers.get("Set-Cookie")!.split(";")[0];
    const [id, mac] = cookie.slice("muninn_push=".length).split(".");
    expect(await trustedPushDevice(repo, sub(`muninn_push=${id}x.${mac}`))).toBe(false);
    expect(await trustedPushDevice(repo, sub("muninn_push=garbage"))).toBe(false);
    expect(await trustedPushDevice(repo, sub())).toBe(false);
    const other = new Repo(env, await Cipher.fromSecret(toB64(crypto.getRandomValues(new Uint8Array(32)))), TZ);
    expect(await trustedPushDevice(other, sub(cookie))).toBe(false);
  });
});

describe("signing out stops notifications", () => {
  const authCall = async (path: string, cookie: string, body: unknown = {}, method = "POST") => {
    const r = new Request(`https://m.test${path}`, { method, headers: { "Content-Type": "application/json", Origin: "https://m.test", Cookie: cookie }, body: method === "DELETE" ? undefined : JSON.stringify(body) });
    return (await handleAuth(env, r, path, repo.cipher))!;
  };
  const newSession = async () => (await createSession(env, new Request("https://m.test/"))).split(";")[0];
  const hashOf = (cookie: string) => sha256b64url(cookie.split("=")[1]);
  const subscribeAs = async (cookie: string, endpoint: string) =>
    subscribePush(
      repo,
      new Request("https://m.test/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint, keys: { p256dh: toB64(device.ua.getPublicKey()), auth: toB64(device.auth) } }),
      }),
      await hashOf(cookie),
    );
  const endpoints = async () => (await env.DB.prepare("SELECT endpoint FROM push_subscriptions ORDER BY endpoint").all<{ endpoint: string }>()).results.map((r) => r.endpoint);

  it("sign out removes this sign-in's device, and an older one named by endpoint, and clears the device cookie", async () => {
    const a = await newSession();
    const b = await newSession();
    await subscribeAs(a, "https://web.push.apple.com/a");
    await subscribeAs(b, "https://web.push.apple.com/b");
    const r = await authCall("/api/auth/logout", a, { endpoint: "https://web.push.apple.com/x" }); // x: subscribed before sign-ins were recorded
    expect(r.status).toBe(200);
    expect(await endpoints()).toEqual(["https://web.push.apple.com/b"]);
    expect(r.headers.getSetCookie()).toEqual(expect.arrayContaining([expect.stringMatching(/^muninn_push=; Path=\/api\/push;.*Max-Age=0$/)]));
  });

  it("signing out one session from the list stops that device's notifications", async () => {
    const a = await newSession();
    const b = await newSession();
    await subscribeAs(b, "https://web.push.apple.com/b");
    await env.DB.prepare("UPDATE sessions SET reauth_at = ?").bind(new Date().toISOString()).run();
    expect((await authCall(`/api/auth/sessions/${await hashOf(b)}`, a, undefined, "DELETE")).status).toBe(200);
    expect(await endpoints()).toEqual(["https://web.push.apple.com/x"]);
  });

  it("sign out everywhere removes every device and voids every device cookie", async () => {
    const a = await newSession();
    const cookie = (await subscribeAs(a, "https://web.push.apple.com/a")).headers.get("Set-Cookie")!.split(";")[0];
    const probe = new Request("https://m.test/api/push/subscribe", { headers: { Cookie: cookie } });
    expect(await trustedPushDevice(repo, probe)).toBe(true);
    expect((await authCall("/api/auth/logout-all", a)).status).toBe(200);
    expect(await endpoints()).toEqual([]);
    expect(await trustedPushDevice(repo, probe)).toBe(false);
    // A cookie handed out after that works again.
    const c = await newSession();
    const fresh = (await subscribeAs(c, "https://web.push.apple.com/c")).headers.get("Set-Cookie")!.split(";")[0];
    expect(await trustedPushDevice(repo, new Request("https://m.test/", { headers: { Cookie: fresh } }))).toBe(true);
  });

  it("a password change signs out the other sessions and their devices, and keeps this one", async () => {
    const a = await newSession();
    const b = await newSession();
    await subscribeAs(a, "https://web.push.apple.com/a");
    await subscribeAs(b, "https://web.push.apple.com/b");
    await env.DB.prepare("UPDATE sessions SET reauth_at = ?").bind(new Date().toISOString()).run();
    const r = await authCall("/api/auth/password", a, { username: "owner", password: "Correct-Horse-Battery-9" });
    expect(r.status).toBe(200);
    expect((await env.DB.prepare("SELECT id_hash FROM sessions").all<{ id_hash: string }>()).results.map((x) => x.id_hash)).toEqual([await hashOf(a)]);
    // b's device goes; a's stays, and so does the older one nobody can attribute.
    expect(await endpoints()).toEqual(["https://web.push.apple.com/a", "https://web.push.apple.com/x"]);
  });

  it("raising the AI budget needs a fresh check; lowering it does not", async () => {
    const put = (v: string, reauthAt: Date) =>
      putSettings(repo, new Request("https://m.test/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ai_budget_usd: v }) }), { idHash: "h", reauthAt, memberId: null });
    const stale = new Date(Date.now() - 3600_000);
    await expect(put("50", stale)).rejects.toMatchObject({ status: 403, code: "reauth_required" });
    expect((await put("1", stale)).status).toBe(200);
    expect((await put("2", new Date())).status).toBe(200);
    await expect(put("2.5", stale)).rejects.toMatchObject({ code: "reauth_required" });
  });
});
