// "What's new": every delivered notification is kept (encrypted), the badge counts unread ones, opening clears it.
import { createECDH, randomBytes } from "node:crypto";
import ece from "http_ece";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { listInbox, markInboxSeen, safeUrl, unreadCount } from "../worker/inbox";
import { Cipher } from "../worker/lib/crypto";
import { setSetting } from "../worker/lib/settings";
import { Repo } from "../worker/repo";
import { pushToDevices } from "../worker/routes/misc";
import { routeFor, unreadLabel, whyFor } from "../app/src/inboxroute";
import { makeD1 } from "./d1-shim";

const toB64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");
let env: Env;
let repo: Repo;
let status = 201;
const received: { title: string; badge?: number }[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  received.length = 0;
  status = 201;
  const key = toB64(crypto.getRandomValues(new Uint8Array(32)));
  env = { DB: makeD1(), DATA_KEY: key } as unknown as Env;
  repo = new Repo(env, await Cipher.fromSecret(key), "UTC");
  await setSetting(env.DB, "setup_done", "1");
  const vapid = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  Object.assign(env, {
    VAPID_PUBLIC_KEY: toB64((await crypto.subtle.exportKey("raw", vapid.publicKey)) as ArrayBuffer),
    VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey("jwk", vapid.privateKey)) as JsonWebKey).d,
    VAPID_SUBJECT: "mailto:t@example.invalid",
  });
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = randomBytes(16);
  await env.DB.prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at) VALUES ('s1', 'https://web.push.apple.com/x', ?, ?, ?)")
    .bind(toB64(ua.getPublicKey()), toB64(auth), new Date().toISOString())
    .run();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (status < 300) received.push(JSON.parse(ece.decrypt(Buffer.from(init.body as Uint8Array), { version: "aes128gcm", privateKey: ua, authSecret: auth }).toString()));
    return new Response("", { status });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const push = (title: string, tag = "reminder", url = "/#/item/01ABC", at = new Date()) => pushToDevices(repo, { title, body: "b", url, tag, badge: 42 }, at);

describe("what's new", () => {
  it("keeps each delivered notification, newest first, and the badge counts the unread ones", async () => {
    await push("Call mom", "reminder", "/#/item/01ABC", new Date(Date.now() - 60_000));
    await push("Morning brief", "brief", "/?view=brief");
    expect(received.map((r) => r.badge)).toEqual([1, 2]); // the caller's 42 is replaced
    const box = await listInbox(repo);
    expect(box.unread).toBe(2);
    expect(box.items.map((i) => [i.title, i.url, i.unread])).toEqual([
      ["Morning brief", "/?view=brief", true],
      ["Call mom", "/#/item/01ABC", true],
    ]);
  });

  it("stores the text encrypted", async () => {
    await push("Dentist at 10");
    const raw = await env.DB.prepare("SELECT payload_json FROM events WHERE type = 'notice'").first<{ payload_json: string }>();
    expect(raw!.payload_json).not.toMatch(/Dentist/);
  });

  it("opening the list marks everything seen; a later one is new again", async () => {
    await push("A", "reminder", "/", new Date(Date.now() - 60_000));
    await markInboxSeen(repo, new Date(Date.now() - 1000));
    expect(await unreadCount(repo)).toBe(0);
    await push("B");
    expect(received.at(-1)!.badge).toBe(1);
    const box = await listInbox(repo);
    expect(box.items.map((i) => [i.title, i.unread])).toEqual([
      ["B", true],
      ["A", false],
    ]);
  });

  it("skips tests and undelivered pushes", async () => {
    await push("Test", "test");
    status = 500;
    await push("Lost");
    expect((await listInbox(repo)).items).toEqual([]);
  });

  it("never hands the app a link to another site", () => {
    expect(safeUrl("/#/item/1")).toBe("/#/item/1");
    expect(safeUrl("//evil.example/x")).toBe("/");
    expect(safeUrl("https://evil.example")).toBe("/");
    expect(safeUrl(null)).toBe("/");
  });
});

describe("opening a notification in the app", () => {
  it("goes to the item, tab or Today", () => {
    expect(routeFor("/#/item/01ABCDEF")).toEqual({ tab: "home", hash: "#/item/01ABCDEF" });
    expect(routeFor("/#/review")).toEqual({ tab: "home", hash: "#/review" });
    expect(routeFor("/?view=upcoming")).toEqual({ tab: "upcoming", hash: "" });
    expect(routeFor("/?view=settings")).toEqual({ tab: "settings", hash: "" });
    expect(routeFor("/?view=brief")).toEqual({ tab: "home", hash: "" });
    expect(routeFor("/")).toEqual({ tab: "home", hash: "" });
    expect(routeFor("//evil.example/#/item/x1")).toEqual({ tab: "home", hash: "" });
    expect(routeFor("/#/item/<script>")).toEqual({ tab: "home", hash: "" });
  });
  it("labels the bell", () => {
    expect([0, 1, 9, 10, 99].map(unreadLabel)).toEqual(["", "1", "9", "9+", "9+"]);
  });
});

describe("why a notification was sent", () => {
  it("names the reason and where to change it for each kind", () => {
    expect(whyFor("reminder").why).toBe("It was due, or about to end.");
    expect(whyFor("talk-evening").setting).toMatch(/Muninn writes first/);
    expect(whyFor("talk-follow-01ABC").why).toMatch(/appointment/);
    expect(whyFor("event-01ABC").why).toMatch(/calendar/);
    expect(whyFor("review").setting).toMatch(/Sunday weekly review/);
    expect(whyFor("something-new")).toEqual({ why: "A message from Muninn.", setting: null });
  });
});
