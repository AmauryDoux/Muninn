// Day plans: fixed blocks stay put, flexible things fill the free time, errands become one run per store.
import { describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { estimateMinutes, freeGaps, hhmm, planDay, type PlanInput } from "../worker/core/dayplan";
import { parseOpenMeteo } from "../worker/core/seasonal";
import { Cipher } from "../worker/lib/crypto";
import { reminderSettings, setSetting } from "../worker/lib/settings";
import { buildPlan, getPlan, planDate } from "../worker/plan";
import { Repo } from "../worker/repo";
import { parseCivil } from "../worker/core/time";
import { makeD1 } from "./d1-shim";

const h = (hh: number, mm = 0) => hh * 60 + mm;
const base = (over: Partial<PlanInput> = {}): PlanInput => ({
  date: "2026-12-05",
  now: null,
  dayStart: h(9),
  dayEnd: h(22),
  events: [],
  allDay: [],
  timed: [],
  moments: [],
  overdue: [],
  due: [],
  anytime: [],
  errands: [],
  suggestions: [],
  ...over,
});
const t = (id: string, place: string | null = null) => ({ id, title: `Task ${id}`, place });
const lines = (p: ReturnType<typeof planDay>) => p.blocks.map((b) => `${hhmm(b.start)}-${hhmm(b.end)} ${b.kind} ${b.kind === "errands" ? b.stops.map((s) => s.id).join("+") : "ref" in b ? b.ref : b.kind}`);

describe("freeGaps", () => {
  it("takes busy time out and rounds starts up to the quarter hour", () => {
    expect(freeGaps(h(9), h(12), [{ start: h(10), end: h(10, 50) }])).toEqual([
      { start: h(9), end: h(10) },
      { start: h(11), end: h(12) },
    ]);
  });
  it("overlapping and out-of-window blocks", () => {
    expect(freeGaps(h(9), h(12), [{ start: h(8), end: h(9, 30) }, { start: h(9, 15), end: h(10) }, { start: h(13), end: h(14) }])).toEqual([{ start: h(10), end: h(12) }]);
  });
  it("drops slivers shorter than 15 minutes", () => {
    expect(freeGaps(h(9), h(10), [{ start: h(9, 5), end: h(10) }])).toEqual([]);
  });
});

describe("planDay", () => {
  it("events and timed items stay where they are; due tasks fill the gaps in order", () => {
    const p = planDay(
      base({
        events: [{ id: "e1", title: "Standup", start: h(9), end: h(9, 30), location: null }],
        timed: [{ id: "i1", title: "Call the bank", at: h(10) }],
        overdue: [t("o1")],
        due: [t("d1"), t("d2")],
      }),
    );
    expect(lines(p)).toEqual([
      "9:00-9:30 event e1",
      "9:30-10:00 task o1",
      "10:00-10:30 item i1",
      "10:30-11:00 task d1",
      "11:00-11:30 task d2",
    ]);
    expect(p.later).toEqual([]);
  });

  it("tasks with a place become one errand run per store, while shops are open", () => {
    const p = planDay(base({ dayStart: h(7), due: [t("d1", "pharmacy")], errands: [t("e1", "Target"), t("e2", "target"), t("e3", "Pharmacy")] }));
    const runs = p.blocks.filter((b) => b.kind === "errands");
    expect(runs.map((r) => (r.kind === "errands" ? `${hhmm(r.start)} ${r.place} ${r.stops.map((s) => s.id).join("+")}` : ""))).toEqual(["9:00 pharmacy d1+e3", "9:45 Target e1+e2"]);
    // 15 minutes of travel plus 15 per stop.
    expect(runs[0].end - runs[0].start).toBe(45);
  });

  it("today: nothing is planned before now", () => {
    const p = planDay(base({ now: h(14, 7), due: [t("d1")] }));
    expect(lines(p)).toEqual(["14:15-14:45 task d1"]);
  });

  it("what does not fit goes to later, anytime tasks only fill what is left", () => {
    const p = planDay(
      base({
        dayStart: h(9),
        dayEnd: h(10),
        due: [t("d1"), t("d2"), t("d3")],
        anytime: [t("a1")],
        errands: [t("e1", "hardware store")],
      }),
    );
    expect(lines(p)).toEqual(["9:00-9:30 task d1", "9:30-10:00 task d2"]);
    expect(p.later.map((l) => `${l.id} ${l.why}`)).toEqual(["d3 due", "e1 errand"]);
    expect(p.free).toBe(0);
  });

  it("at most 3 anytime tasks, each item planned once", () => {
    const p = planDay(base({ due: [t("x")], anytime: [t("x"), t("a1"), t("a2"), t("a3"), t("a4"), t("a5", "bank")] }));
    expect(p.blocks.map((b) => (b.kind === "task" ? `${b.ref} ${b.why}` : b.kind))).toEqual(["x due", "a1 anytime", "a2 anytime", "a3 anytime"]);
  });

  it("an event that runs past midnight is clipped, free time is reported", () => {
    const p = planDay(base({ events: [{ id: "e1", title: "Late show", start: h(20), end: h(26), location: null }] }));
    expect(p.blocks[0]).toMatchObject({ start: h(20), end: h(24) });
    expect(p.free).toBe(h(11));
    expect(p.longestFree).toEqual({ start: h(9), end: h(20) });
  });

  it("past the end of the planned day everything waits", () => {
    const p = planDay(base({ now: h(23), due: [t("d1")] }));
    expect(p.blocks).toEqual([]);
    expect(p.later.map((l) => l.id)).toEqual(["d1"]);
  });
});

describe("part 2: durations, review, weather", () => {
  it("estimates how long things take", () => {
    expect(estimateMinutes("Call the plumber", null)).toBe(15);
    expect(estimateMinutes("Book the dentist", null)).toBe(15);
    expect(estimateMinutes("Clean the gutters", null)).toBe(60);
    expect(estimateMinutes("Dentist", "appointment")).toBe(60);
    expect(estimateMinutes("Buy sheets", null)).toBe(30);
  });
  it("Sundays get a weekly review in the evening, after anything due", () => {
    const p = planDay(base({ review: true, due: [t("d1")] }));
    expect(lines(p)).toEqual(["9:00-9:30 task d1", "17:00-17:20 review review"]);
  });
  it("weather passes through", () => {
    expect(planDay(base({ weather: { tmin: 3, tmax: 12, rain: 70 } })).weather).toEqual({ tmin: 3, tmax: 12, rain: 70 });
    expect(planDay(base()).weather).toBeNull();
  });
  it("the forecast keeps the chance of rain when there is one", () => {
    expect(parseOpenMeteo({ daily: { time: ["2026-12-05", "2026-12-06"], temperature_2m_min: [1, 2], temperature_2m_max: [9, 10], precipitation_probability_max: [70.4, null] } })).toEqual([
      { date: "2026-12-05", tmin: 1, tmax: 9, rain: 70 },
      { date: "2026-12-06", tmin: 2, tmax: 10 },
    ]);
  });
});

describe("planDate", () => {
  const now = new Date("2026-12-03T18:00:00Z");
  it("today up to two weeks ahead", () => {
    expect(planDate(null, now, "America/Chicago")).toEqual(parseCivil("2026-12-03"));
    expect(planDate("today", now, "America/Chicago")).toEqual(parseCivil("2026-12-03"));
    expect(planDate("2026-12-05", now, "America/Chicago")).toEqual(parseCivil("2026-12-05"));
    expect(planDate("2026-12-17", now, "America/Chicago")).toEqual(parseCivil("2026-12-17"));
    expect(planDate("2026-12-18", now, "America/Chicago")).toBeNull();
    expect(planDate("2026-12-02", now, "America/Chicago")).toBeNull();
    expect(planDate("Saturday", now, "America/Chicago")).toBeNull();
  });
});

describe("buildPlan (D1)", () => {
  const TZ = "America/Chicago";
  const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  async function setup() {
    const env = { DB: makeD1(), PARSE_MODEL: "claude-haiku-5-5", ANTHROPIC_API_KEY: "" } as unknown as Env;
    const cipher = await Cipher.fromSecret(KEY);
    const repo = new Repo(env, cipher, TZ);
    await setSetting(env.DB, "tips_enabled", "0");
    const item = async (o: { id: string; kind?: string; status?: string; due?: string | null; start?: string | null; end?: string | null; place?: string | null; snoozed?: string | null }) =>
      env.DB.prepare(
        "INSERT INTO items (id, kind, title_enc, status, due_at, window_start, window_end, place_hint, snoozed_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'x')",
      )
        .bind(o.id, o.kind ?? "task", await cipher.encrypt(`Item ${o.id}`, `items:${o.id}:title`), o.status ?? "open", o.due ?? null, o.start ?? null, o.end ?? null, o.place ?? null, o.snoozed ?? null, `2026-11-${o.id.slice(-2)}T00:00:00Z`)
        .run();
    // Saturday 5 December 2026, Chicago (UTC-6).
    await item({ id: "TIME01", due: "2026-12-05T17:00:00Z", start: "2026-12-05T17:00:00Z" }); // 11:00
    await item({ id: "DAY002", start: "2026-12-05T06:00:00Z", end: "2026-12-06T06:00:00Z" }); // that day, no time
    await item({ id: "OVER03", start: "2026-12-01T06:00:00Z", end: "2026-12-02T06:00:00Z" }); // overdue since Tuesday
    await item({ id: "WEEK04", start: "2026-11-30T06:00:00Z", end: "2026-12-07T06:00:00Z" }); // this week, by Sunday
    await item({ id: "SHOP05", place: "Target" });
    await item({ id: "SHOP06", place: "target" });
    await item({ id: "ANY007" });
    await item({ id: "NOTE08", kind: "note" });
    await item({ id: "SNZE09", snoozed: "2026-12-10T00:00:00Z" });
    await item({ id: "NEXT10", start: "2026-12-08T06:00:00Z", end: "2026-12-09T06:00:00Z" }); // next Tuesday: not Saturday's
    await item({ id: "DONE11", status: "done", due: "2026-12-05T20:00:00Z", start: "2026-12-05T20:00:00Z" }); // 14:00, done
    return { env, repo };
  }

  it("plans Saturday from the user's items and calendar", async () => {
    const { repo } = await setup();
    const now = new Date("2026-12-03T18:00:00Z"); // Thursday noon
    const events = async () => [
      { kind: "event" as const, date: "2026-12-05", title: "Soccer practice", id: "g1", at: "2026-12-05T15:00:00Z", end: "2026-12-05T16:30:00Z", all_day: false, calendar: "Kids", color: null, location: "Field 3" },
      { kind: "event" as const, date: "2026-12-05", title: "Holiday market", id: "g2", at: null, end: null, all_day: true, calendar: "Family", color: null, location: null },
    ];
    const plan = await buildPlan(repo, parseCivil("2026-12-05")!, now, reminderSettings(new Map([["tz", TZ]])), events);
    const got = plan.blocks.map((b) => `${hhmm(b.start)} ${b.kind} ${b.kind === "errands" ? b.stops.map((s) => s.id).join("+") : "ref" in b ? b.ref : b.kind}`);
    expect(got).toEqual([
      "9:00 event g1",
      "10:30 task OVER03",
      "11:00 item TIME01",
      "11:30 task DAY002",
      "12:00 errands SHOP06+SHOP05",
      "12:45 task WEEK04",
      "13:15 task ANY007",
      "14:00 item DONE11",
    ]);
    expect(plan.allDay.map((a) => a.title)).toEqual(["Holiday market"]);
    const all = JSON.stringify(plan);
    for (const id of ["NOTE08", "SNZE09", "NEXT10"]) expect(all).not.toContain(id);
    expect(plan.blocks.find((b) => b.kind === "item" && b.ref === "DONE11")).toMatchObject({ done: true });
  });

  it("GET /api/plan rejects days out of range", async () => {
    const { repo } = await setup();
    const rs = reminderSettings(new Map([["tz", TZ]]));
    const now = new Date("2026-12-03T18:00:00Z");
    await expect(getPlan(repo, new URL("https://x/api/plan?date=2027-01-30"), rs, undefined, now)).rejects.toMatchObject({ status: 400 });
    const r = await getPlan(repo, new URL("https://x/api/plan?date=today"), rs, undefined, now);
    const body = (await r.json()) as { plan: { date: string; blocks: unknown[] }; today: string };
    expect(body.today).toBe("2026-12-03");
    expect(body.plan.date).toBe("2026-12-03");
  });
});
