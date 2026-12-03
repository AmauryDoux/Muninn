// Everything follows the data: suggestions, the planner and the summary are recomputed when anything changes.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { currentTips, planDue, PLANS_PER_DAY } from "../worker/advice";
import { briefText, codeBrief, type BriefExtras } from "../worker/brief";
import { changesData } from "../app/src/api";
import { Cipher } from "../worker/lib/crypto";
import { dataFingerprint } from "../worker/lib/datarev";
import { getSetting, setSetting } from "../worker/lib/settings";
import { Repo } from "../worker/repo";
import { makeD1 } from "./d1-shim";

const TZ = "America/Chicago";
const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let env: Env;
let repo: Repo;

beforeEach(async () => {
  env = { DB: makeD1(), ANTHROPIC_API_KEY: "" } as unknown as Env;
  repo = new Repo(env, await Cipher.fromSecret(KEY), TZ);
});

const addItem = async (id: string, status = "open") =>
  env.DB.prepare("INSERT INTO items (id, kind, title_enc, status, created_at, updated_at) VALUES (?, 'task', ?, ?, ?, ?)")
    .bind(id, await repo.cipher.encrypt(`Item ${id}`, `items:${id}:title`), status, new Date().toISOString(), new Date().toISOString())
    .run();

describe("the data fingerprint", () => {
  it("moves with items, facts, people and things", async () => {
    const a = await dataFingerprint(env.DB);
    await addItem("I1");
    const b = await dataFingerprint(env.DB);
    expect(b).not.toBe(a);
    await env.DB.prepare("UPDATE items SET status = 'done', updated_at = '2099-01-01T00:00:00Z' WHERE id = 'I1'").run();
    const c = await dataFingerprint(env.DB);
    expect(c).not.toBe(b);
    const p = await repo.createPerson("Lauren", "wife", ["wife"]);
    const d = await dataFingerprint(env.DB);
    expect(d).not.toBe(c);
    await repo.addFact({ subjectType: "person", subjectId: p.id, key: "likes", value: "lemon cake", source: "told" });
    expect(await dataFingerprint(env.DB)).not.toBe(d);
    expect(await dataFingerprint(env.DB)).toBe(await dataFingerprint(env.DB));
  });
});

describe("suggestions follow the data", () => {
  it("a birthday added a minute ago shows up now, not in 6 hours", async () => {
    const now = new Date();
    expect((await currentTips(repo, now, TZ)).some((t) => t.rule === "date_prep")).toBe(false);
    const p = await repo.createPerson("Lauren", "wife", ["wife"]);
    const soon = new Date(now.getTime() + 3 * 86400_000);
    const md = `--${String(soon.getUTCMonth() + 1).padStart(2, "0")}-${String(soon.getUTCDate()).padStart(2, "0")}`;
    const fid = await repo.addFact({ subjectType: "person", subjectId: p.id, key: "birthday", value: md, source: "told" });
    await env.DB.prepare("UPDATE facts SET value_type = 'date' WHERE id = ?").bind(fid).run();
    const tips = await currentTips(repo, new Date(now.getTime() + 60_000), TZ, 5);
    expect(tips.some((t) => t.rule === "date_prep" && t.title.includes("Lauren"))).toBe(true);
  });
});

describe("the planner runs again when the data changed", () => {
  const at = (h: number) => new Date(`2026-12-05T${String(h + 6).padStart(2, "0")}:00:00Z`); // h o'clock in Chicago
  it("first run from 6, again after a change, not too often, not too many times", async () => {
    expect(await planDue(repo, at(5), TZ)).toBe(false);
    expect(await planDue(repo, at(6), TZ)).toBe("first");
    // As if it just ran at 7:00 with today's data.
    await setSetting(env.DB, "plan_tried", "2026-12-05");
    await setSetting(env.DB, "plan_at", at(7).toISOString());
    await setSetting(env.DB, "plan_fp", await dataFingerprint(env.DB));
    await setSetting(env.DB, "plan_runs:2026-12-05", "1");
    expect(await planDue(repo, at(10), TZ)).toBe(false); // nothing changed
    await addItem("I2");
    expect(await planDue(repo, at(8), TZ)).toBe(false); // changed, but within 90 minutes
    expect(await planDue(repo, at(10), TZ)).toBe("again");
    await setSetting(env.DB, "plan_runs:2026-12-05", String(PLANS_PER_DAY));
    expect(await planDue(repo, at(10), TZ)).toBe(false);
    await setSetting(env.DB, "plan_runs:2026-12-05", "1");
    await setSetting(env.DB, "planner_ai", "0");
    expect(await planDue(repo, at(10), TZ)).toBe(false);
  });
});

describe("the summary reads the whole day", () => {
  const x = (over: Partial<BriefExtras> = {}): BriefExtras => ({ dates: [], holidays: [], events: { count: 0, first: null }, done: 0, suggestion: null, ...over });
  it("code summary: dates, what's left and done, events by count, the suggestion", () => {
    expect(codeBrief([], [], null)).toBe("Nothing due today.");
    expect(codeBrief([], [], x({ done: 3 }))).toBe("All done for today: 3 finished.");
    const two = [{ id: "a" }, { id: "b" }] as never[];
    expect(codeBrief(two, [{ id: "c" }] as never[], x({ dates: ["Lauren's birthday"], done: 1, events: { count: 2, first: "09:00" }, suggestion: "Pick up the lemon cake" }))).toBe(
      "Lauren's birthday today. 2 things for today and 1 overdue, 1 done already. 2 calendar events, the first at 09:00. Pick up the lemon cake.",
    );
  });
  it("a birthday alone is worth a summary; without AI the code summary is used", async () => {
    expect(await briefText(repo, "2026-12-05", [], [], TZ, x({ dates: ["Lauren's birthday"] }))).toBe("Lauren's birthday today.");
    expect(await briefText(repo, "2026-12-05", [], [], TZ, x())).toBe("Nothing due today.");
    expect(await getSetting(env.DB, "brief:2026-12-05:x")).toBeNull();
  });
});

describe("the app hears about changes", () => {
  it("writes that change data refresh Today; sign-in, push setup and seen marks don't", () => {
    for (const p of ["/api/items/01J0/act", "/api/chat", "/api/facts", "/api/tips/01J0", "/api/life/items", "/api/people/01J0", "/api/capture"]) expect(changesData(p)).toBe(true);
    for (const p of ["/api/auth/login", "/api/push/subscribe", "/api/inbox/seen", "/api/transcribe", "/api/google/connect?write=1"]) expect(changesData(p)).toBe(false);
  });
});
