// Everything follows the data: suggestions, the planner and the summary are recomputed when anything changes.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { currentTips, refreshTips, PLAN_MAX_AGE_MS, planDue, planPending, PLANS_PER_DAY, REPLAN_AFTER_MS, SLOW_PLANS_PER_DAY, SLOW_REPLAN_AFTER_MS } from "../worker/advice";
import { citesStand, planTips, type StoredPlan } from "../worker/core/planner";
import type { TipFact, TipItem, TipPerson } from "../worker/core/tips";
import { soonDates } from "../worker/routes/misc";
import { ulid } from "../worker/lib/ulid";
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

  it("moves on edits that keep no timestamp: a fact's value, a person's relation", async () => {
    const p = await repo.createPerson("Lauren", "wife", ["wife"]);
    const fid = await repo.addFact({ subjectType: "person", subjectId: p.id, key: "likes", value: "lemon cake", source: "told" });
    const a = await dataFingerprint(env.DB);
    await env.DB.prepare("UPDATE facts SET value_enc = ? WHERE id = ?").bind(await repo.cipher.encrypt("chocolate cake", `facts:${fid}:value`), fid).run();
    const b = await dataFingerprint(env.DB);
    expect(b).not.toBe(a);
    await env.DB.prepare("UPDATE people SET relation = 'partner' WHERE id = ?").bind(p.id).run();
    expect(await dataFingerprint(env.DB)).not.toBe(b);
  });

  it("does not move on bookkeeping: a reminder marked as sent", async () => {
    await addItem("I9");
    const a = await dataFingerprint(env.DB);
    await env.DB.prepare("UPDATE items SET reminded_start_at = ? WHERE id = 'I9'").bind(new Date().toISOString()).run();
    expect(await dataFingerprint(env.DB)).toBe(a);
  });

  it("moves with the day and with settings that change suggestions", async () => {
    const a = await dataFingerprint(env.DB, "2026-12-07");
    expect(await dataFingerprint(env.DB, "2026-12-08")).not.toBe(a);
    await setSetting(env.DB, "holidays", "federal");
    expect(await dataFingerprint(env.DB, "2026-12-07")).not.toBe(a);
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

describe("AI wording never keeps an old number", () => {
  it("a card whose wording says 22 days while it now says 18 drops the wording; a faithful one stays", async () => {
    const now = new Date(Date.UTC(2026, 11, 5, 18)); // noon on Dec 5 in Chicago
    const p = await repo.createPerson("Lauren", "wife", ["wife"]);
    const fid = await repo.addFact({ subjectType: "person", subjectId: p.id, key: "birthday", value: "--12-15", source: "told" });
    await env.DB.prepare("UPDATE facts SET value_type = 'date' WHERE id = ?").bind(fid).run();
    const tip = (await currentTips(repo, now, TZ, 10)).find((t) => t.rule === "date_prep" && /\d/.test(`${t.title}. ${t.body}`));
    expect(tip).toBeDefined();
    const draft = `${tip!.title}. ${tip!.body}`;
    const n = draft.match(/\d+/)![0];
    const plant = async (text: string) =>
      env.DB.prepare("UPDATE tips SET wording_enc = ? WHERE id = ?").bind(await repo.cipher.encrypt(text, `tips:${tip!.id}:wording`), tip!.id).run();
    const wording = async () => (await env.DB.prepare("SELECT wording_enc FROM tips WHERE id = ?").bind(tip!.id).first<{ wording_enc: string | null }>())?.wording_enc ?? null;

    await plant(draft); // faithful: same numbers and names
    await refreshTips(repo, now, TZ, false);
    expect(await wording()).not.toBeNull();

    await plant(draft.replace(n, String(Number(n) + 4))); // written days ago, the count has moved on
    await refreshTips(repo, now, TZ, false);
    expect(await wording()).toBeNull();
    expect((await currentTips(repo, now, TZ, 10)).find((t) => t.id === tip!.id)?.wording).toBeNull();
  });
});

describe("suggestions follow the clock", () => {
  it("are recomputed when the day turns, not up to 6 hours later", async () => {
    const lateNight = new Date(Date.UTC(2026, 11, 6, 5, 50)); // 11:50 PM on Dec 5 in Chicago
    await currentTips(repo, lateNight, TZ);
    const first = await getSetting(env.DB, "tips_refreshed_at");
    const afterMidnight = new Date(lateNight.getTime() + 20 * 60_000); // 12:10 AM on Dec 6, nothing else changed
    await currentTips(repo, afterMidnight, TZ);
    expect(await getSetting(env.DB, "tips_refreshed_at")).not.toBe(first);
    expect(await getSetting(env.DB, "tips_refreshed_at")).toBe(afterMidnight.toISOString());
  });
});

describe("planner suggestions go away when what they were built on changes", () => {
  const fact = (id: string): TipFact => ({ id, subject_type: "person", subject_id: "P1", key: "likes", value: "lemon cake", created_at: "", review_after: null });
  const item = (id: string, status = "open"): TipItem => ({ id, kind: "task", subtype: null, title: "Order the cake", status, person_id: null, requested_by_id: null, place_hint: null, attrs: null, date: null, overdue: false, created_at: "", updated_at: "" });
  const people = new Map<string, TipPerson>([["P1", { id: "P1", name: "Lauren", relation: "wife" }]]);
  const plan: StoredPlan = {
    date: "2026-12-07",
    enrich: [],
    suggestions: [
      { title: "Order Lauren's lemon cake", why: "Her birthday is Saturday", steps: [], cites: ["F1", "I1"], person: "Lauren", date: "", domain: "none", urgency: 80 },
      { title: "Plan a dinner for Lauren", why: "She likes lemon cake", steps: [], cites: ["F1"], person: "Lauren", date: "", domain: "none", urgency: 60 },
    ],
  };
  it("a cited task done or a cited fact changed drops the suggestion at once", () => {
    const facts = new Map([["F1", fact("F1")]]);
    expect(planTips(plan, facts, new Map([["I1", item("I1")]]), people)).toHaveLength(2);
    // The cake got ordered: the task is no longer open (or no longer loaded at all).
    expect(planTips(plan, facts, new Map([["I1", item("I1", "done")]]), people).map((t) => t.title)).toEqual(["Plan a dinner for Lauren"]);
    expect(planTips(plan, facts, new Map(), people).map((t) => t.title)).toEqual(["Plan a dinner for Lauren"]);
    // The fact changed (an edit stores a new one and retires the old): both go until the next plan.
    expect(planTips(plan, new Map(), new Map([["I1", item("I1")]]), people)).toHaveLength(0);
    expect(citesStand([], new Map(), new Map())).toBe(true);
  });
});

describe("the planner runs again when the data changed", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 5, 6) + (h * 60 + m) * 60_000); // h:m on Dec 5 in Chicago (UTC-6)
  const ranAt = async (t: Date, runs = 1) => {
    await setSetting(env.DB, "plan_tried", "2026-12-05");
    await setSetting(env.DB, "plan_at", t.toISOString());
    await setSetting(env.DB, "plan_fp", await dataFingerprint(env.DB, "2026-12-05"));
    await setSetting(env.DB, "plan_runs:2026-12-05", String(runs));
  };
  const spend = (usd: number) =>
    env.DB.prepare("INSERT INTO events (id, at, type, payload_json) VALUES (?, ?, 'model_usage', ?)").bind(ulid(), new Date().toISOString(), JSON.stringify({ usd })).run();

  it("first run from 6, again 10 minutes after a change, up to 12 times a day, until 11 PM", async () => {
    expect(await planDue(repo, at(5), TZ)).toBe(false);
    expect(await planDue(repo, at(6), TZ)).toBe("first");
    await ranAt(at(7));
    expect(await planDue(repo, at(7, 30), TZ)).toBe(false); // nothing changed
    await addItem("I2");
    expect(await planDue(repo, at(7, 5), TZ)).toBe(false); // changed, but the last run was 5 minutes ago
    expect(REPLAN_AFTER_MS).toBe(10 * 60_000);
    expect(await planDue(repo, at(7, 10), TZ)).toBe("again");
    expect(await planDue(repo, at(22, 30), TZ)).toBe("again");
    expect(await planDue(repo, at(23, 0), TZ)).toBe(false);
    await setSetting(env.DB, "plan_runs:2026-12-05", String(PLANS_PER_DAY));
    expect(await planDue(repo, at(10), TZ)).toBe(false);
    await setSetting(env.DB, "plan_runs:2026-12-05", "1");
    await setSetting(env.DB, "planner_ai", "0");
    expect(await planDue(repo, at(10), TZ)).toBe(false);
  });

  it("a plan 5 hours old is redone even with no change", async () => {
    await ranAt(at(7));
    expect(await planDue(repo, new Date(at(7).getTime() + PLAN_MAX_AGE_MS - 60_000), TZ)).toBe(false);
    expect(await planDue(repo, new Date(at(7).getTime() + PLAN_MAX_AGE_MS), TZ)).toBe("again");
  });

  it("slows down past half the month's budget and stops at the planner's share", async () => {
    await setSetting(env.DB, "ai_budget_usd", "2");
    await spend(1.1); // 55%
    await ranAt(at(7));
    await addItem("I3");
    expect(await planDue(repo, at(7, 30), TZ)).toBe(false);
    expect(await planDue(repo, new Date(at(7).getTime() + SLOW_REPLAN_AFTER_MS), TZ)).toBe("again");
    await setSetting(env.DB, "plan_runs:2026-12-05", String(SLOW_PLANS_PER_DAY));
    expect(await planDue(repo, at(12), TZ)).toBe(false);
    await setSetting(env.DB, "plan_runs:2026-12-05", "1");
    await spend(0.4); // 75%: past the planner's share
    expect(await planDue(repo, at(12), TZ)).toBe(false);
  });

  it("tells the app a new plan is coming while the plan is behind the data", async () => {
    env.ANTHROPIC_API_KEY = "test-key";
    await ranAt(at(7));
    expect(await planPending(repo, at(7, 2), TZ)).toBe(false);
    await addItem("I4");
    // Pending even inside the 10 minutes: the first cron run after them makes it.
    expect(await planPending(repo, at(7, 2), TZ)).toBe(true);
    await setSetting(env.DB, "plan_fp", await dataFingerprint(env.DB, "2026-12-05"));
    expect(await planPending(repo, at(7, 20), TZ)).toBe(false);
    await addItem("I5");
    expect(await planPending(repo, at(7, 20), TZ)).toBe(true);
    env.ANTHROPIC_API_KEY = "";
    expect(await planPending(repo, at(7, 20), TZ)).toBe(false);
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

describe("the summary looks ahead", () => {
  it("names people's dates in the next 3 days with their day", () => {
    const today = { year: 2026, month: 12, day: 7 }; // a Monday
    const day = {
      date: "2026-12-07",
      headline: "",
      today: [],
      soon: [
        { kind: "date", date: "2026-12-08", title: "Lauren's birthday", fact_id: "F1" },
        { kind: "holiday", date: "2026-12-09", title: "Some holiday" },
        { kind: "date", date: "2026-12-10", title: "Mom's birthday", fact_id: "F2" },
        { kind: "date", date: "2026-12-12", title: "Anniversary", fact_id: "F3" },
      ],
    } as unknown as Parameters<typeof soonDates>[0];
    expect(soonDates(day, today)).toEqual(["Lauren's birthday tomorrow", "Mom's birthday on Thursday"]);
    const x: BriefExtras = { dates: [], holidays: [], events: { count: 0, first: null }, done: 0, suggestion: null, soon: ["Lauren's birthday tomorrow"] };
    expect(codeBrief([], [], x)).toBe("Coming up: Lauren's birthday tomorrow.");
  });
});

describe("the app hears about changes", () => {
  it("writes that change data refresh Today; sign-in, push setup and seen marks don't", () => {
    for (const p of ["/api/items/01J0/act", "/api/chat", "/api/facts", "/api/tips/01J0", "/api/life/items", "/api/people/01J0", "/api/capture"]) expect(changesData(p)).toBe(true);
    for (const p of ["/api/auth/login", "/api/push/subscribe", "/api/inbox/seen", "/api/transcribe", "/api/google/connect?write=1"]) expect(changesData(p)).toBe(false);
  });
});
