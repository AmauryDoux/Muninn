import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyEnrich, planTips, plannerPrompt, validatePlan, type PlannerOut, type StoredPlan } from "../worker/core/planner";
import type { Tip, TipFact, TipItem, TipPerson } from "../worker/core/tips";
import { parseCivil } from "../worker/core/time";
import type { Env } from "../worker/env";
import { Cipher } from "../worker/lib/crypto";
import { getSetting, setSetting } from "../worker/lib/settings";
import { Repo } from "../worker/repo";
import { addFactSmart } from "../worker/engine";
import { createLifeItem } from "../worker/routes/life";
import { currentTips } from "../worker/advice";
import { runScheduled } from "../worker/scheduled";
import { makeD1 } from "./d1-shim";

const today = parseCivil("2026-12-03")!;
const sug = (o: Partial<PlannerOut["suggestions"][number]> = {}): PlannerOut["suggestions"][number] => ({
  title: "Book the car service",
  why: "It is due next week.",
  steps: [{ when: "Today", text: "Call the garage" }],
  cites: ["i1"],
  person: "",
  date: "",
  domain: "none",
  urgency: 60,
  ...o,
});
const known = { today, ids: new Set(["i1", "f1"]), people: ["Emma", "Sarah"], tipKeys: new Set(["date_prep:f1:2026:eve"]) };

describe("validatePlan", () => {
  it("keeps grounded suggestions and trims them", () => {
    const p = validatePlan({ enrich: [], suggestions: [sug({ person: "emma", date: "2026-12-10", urgency: 140, steps: [{ when: "", text: "  Call   the garage " }] })] }, known);
    expect(p.suggestions).toEqual([{ ...sug(), person: "Emma", date: "2026-12-10", urgency: 100, steps: [{ when: "Today", text: "Call the garage" }] }]);
    expect(p.date).toBe("2026-12-03");
  });
  it("drops what is not grounded in the user's data", () => {
    const p = validatePlan(
      {
        enrich: [],
        suggestions: [
          sug({ cites: ["made-up"] }), // no known citation
          sug({ title: "Call Bob", person: "Bob" }), // a person Muninn doesn't know
          sug({ title: "Buy it", steps: [{ when: "Today", text: "Order at https://evil.example" }] }), // a link
          sug({ title: "Old", date: "2026-11-01" }), // in the past
          sug({ title: "Far", date: "2027-02-01" }), // beyond 3 weeks
          sug({ title: "No steps", steps: [] }),
        ],
      },
      known,
    );
    expect(p.suggestions).toEqual([]);
  });
  it("keeps at most 4, without duplicates", () => {
    const p = validatePlan({ enrich: [], suggestions: ["A", "B", "a", "C", "D", "E"].map((title) => sug({ title })) }, known);
    expect(p.suggestions.map((s) => s.title)).toEqual(["A", "B", "C", "D"]);
  });
  it("ideas only for the app's own suggestions, cited, without links, at most 3", () => {
    const p = validatePlan(
      {
        enrich: [
          { tip_key: "date_prep:f1:2026:eve", ideas: ["Horse cake topper", "see www.shop.com", "Riding lesson voucher", "Stickers", "More"], cites: ["f1", "zzz"] },
          { tip_key: "unknown", ideas: ["x"], cites: ["f1"] },
          { tip_key: "date_prep:f1:2026:eve", ideas: ["dup"], cites: ["f1"] },
        ],
        suggestions: [],
      },
      known,
    );
    expect(p.enrich).toEqual([{ tip_key: "date_prep:f1:2026:eve", ideas: ["Horse cake topper", "Riding lesson voucher", "Stickers"], cites: ["f1"] }]);
  });
  it("strips control characters and angle brackets from model text", () => {
    const p = validatePlan({ enrich: [], suggestions: [sug({ title: "Plan <b>it</b>\u0007 now" })] }, known);
    expect(p.suggestions[0].title).toBe("Plan b it /b now");
  });
});

describe("planTips and applyEnrich", () => {
  const facts = new Map<string, TipFact>([["f1", { id: "f1", subject_type: "person", subject_id: "emma", key: "likes", value: "horses", created_at: "2026-01-01T00:00:00Z", review_after: null }]]);
  const items = new Map<string, TipItem>([
    ["i1", { id: "i1", kind: "task", subtype: null, title: "Car service", status: "open", person_id: null, requested_by_id: null, place_hint: null, attrs: null, date: null, overdue: false, created_at: "", updated_at: "" }],
  ]);
  const people = new Map<string, TipPerson>([["emma", { id: "emma", name: "Emma", relation: "daughter" }]]);
  const plan: StoredPlan = {
    date: "2026-12-03",
    enrich: [{ tip_key: "k1", ideas: ["Horse cake topper"], cites: ["f1"] }],
    suggestions: [{ ...sug(), domain: "none", cites: ["i1", "f1"] }],
  };
  it("turns suggestions into tips whose reasons are written by code", () => {
    const [t] = planTips(plan, facts, items, people);
    expect(t.rule).toBe("assistant");
    expect(t.key).toBe("assistant:2026-12-03:book-the-car-service");
    expect(t.because).toEqual([
      { kind: "item", ref: "i1", text: 'you noted "Car service"' },
      { kind: "fact", ref: "f1", text: "Emma: likes = horses" },
    ]);
    expect(t.item_id).toBe("i1");
    expect(t.score).toBe(70);
    expect(t.expires).toBe("2026-12-03");
  });
  it("adds ideas to the matching app suggestion", () => {
    const base: Tip = { rule: "date_prep", key: "k1", title: "T", body: "B", steps: [{ when: "Today", text: "Cake" }], because: [], domain: "none", score: 90, item_id: null, expires: "2026-12-03", keep: [] };
    const [t, other] = applyEnrich([base, { ...base, key: "k2" }], plan, facts, items, people);
    expect(t.steps.at(-1)).toEqual({ when: "Idea", text: "Horse cake topper" });
    expect(t.because.map((b) => b.ref)).toEqual(["f1"]);
    expect(other.steps).toHaveLength(1);
  });
});

describe("plannerPrompt", () => {
  it("wraps every part in tags and carries the app's suggestions", () => {
    const s = plannerPrompt({
      today,
      weekday: "Thursday",
      people: [{ id: "emma", name: "Emma", relation: "daughter", facts: [{ id: "f1", key: "likes", value: "horses" }] }],
      me: [],
      coming: [{ date: "2026-12-06", what: "Emma's birthday (turns 8)", id: "f2" }],
      open: [],
      tips: [{ key: "k", title: "Emma's birthday is in 3 days", steps: [{ when: "Today", text: "Order the cake" }] }],
      dismissed: ["Clean the gutters"],
      weather: null,
    });
    expect(s).toContain("<today>Thursday 2026-12-03</today>");
    expect(s).toContain('"likes"');
    expect(s).toContain("Today: Order the cake");
    expect(s).toContain("<dismissed>");
  });
});

// The whole path in the cron: the planner is asked once in the morning, with the user's own data only, and its
// answer is checked before it reaches Today.
describe("planner in the cron", () => {
  const TZ = "America/Chicago";
  const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  let env: Env;
  let repo: Repo;
  const calls: { model: string; body: string }[] = [];
  let answer: (body: string) => unknown;

  beforeEach(async () => {
    calls.length = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    env = { DB: makeD1(), DATA_KEY: KEY, PARSE_MODEL: "claude-haiku-5-5", ADVICE_MODEL: "claude-sonnet-5-5", ANTHROPIC_API_KEY: "test-key" } as unknown as Env;
    repo = new Repo(env, await Cipher.fromSecret(KEY), TZ);
    for (const [k, v] of [["setup_done", "1"], ["tz", TZ]]) await setSetting(env.DB, k, v);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("api.anthropic.com")) throw new Error("unexpected fetch " + url);
      const body = input instanceof Request ? await input.text() : String(init?.body ?? "");
      const model = JSON.parse(body).model as string;
      calls.push({ model, body });
      return new Response(
        JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model, content: [{ type: "text", text: JSON.stringify(answer(body)) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 3000, output_tokens: 400 } }),
        { headers: { "content-type": "application/json" } },
      );
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("plans once a morning, adds grounded ideas to the birthday plan and drops made-up ones", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-05T11:00:00Z") });
    const emma = await repo.createPerson("Emma", "daughter", ["daughter"]);
    await addFactSmart(repo, { subjectType: "person", subjectId: emma.id, key: "birthday", value: "2018-12-06", source: "told" }, TZ);
    const like = await addFactSmart(repo, { subjectType: "person", subjectId: emma.id, key: "likes", value: "horses", source: "told" }, TZ);
    const svc = await createLifeItem(repo, new Request("https://m.test/x", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://m.test" }, body: JSON.stringify({ subtype: "seasonal", title: "Clean the gutters" }) }), TZ);
    const svcId = ((await svc.json()) as { item: { id: string } }).item.id;
    const likeId = like;
    answer = (body) => {
      const prompt = JSON.parse(body).messages[0].content as string;
      const key = /"key":"(date_prep:[^"]+)"/.exec(prompt)![1];
      return {
        enrich: [{ tip_key: key, ideas: ["A horse cake topper"], cites: [likeId] }],
        suggestions: [
          { title: "Clean the gutters this weekend", why: "Leaves are down and it is dry.", steps: [{ when: "Saturday", text: "Clean the gutters" }], cites: [svcId], person: "", date: "", domain: "none", urgency: 60 },
          { title: "Call Bob", why: "Made up.", steps: [{ when: "Today", text: "Call Bob" }], cites: ["nope"], person: "Bob", date: "", domain: "none", urgency: 90 },
        ],
      };
    };
    vi.useRealTimers();
    // Saturday 5 Dec in Chicago: 5:55 (too early), then 6:00 and 6:05 (planned once).
    for (const at of ["2026-12-05T11:55:00Z", "2026-12-05T12:00:00Z", "2026-12-05T12:05:00Z"]) await runScheduled(env, new Date(at));
    const planned = calls.filter((c) => c.body.includes("<app_suggestions>"));
    expect(planned).toHaveLength(1);
    expect(planned[0].model).toBe("claude-sonnet-5-5");
    expect(planned[0].body).toContain("horses");
    expect(await getSetting(env.DB, "plan_tried")).toBe("2026-12-05");

    const tips = await currentTips(repo, new Date("2026-12-05T12:10:00Z"), TZ, 10);
    const bday = tips.find((t) => t.rule === "date_prep")!;
    expect(bday.title).toBe("Emma's birthday is tomorrow (turns 8)");
    expect(bday.steps.at(-1)).toEqual({ when: "Idea", text: "A horse cake topper" });
    expect(bday.because.some((b) => b.text.startsWith("Emma: likes = horses"))).toBe(true);
    const mine = tips.filter((t) => t.rule === "assistant");
    expect(mine.map((t) => t.title)).toEqual(["Clean the gutters this weekend"]);
    expect(mine[0].because).toEqual([{ kind: "item", ref: svcId, text: 'you noted "Clean the gutters"' }]);
  });

  it("steps aside when most of the monthly AI budget is spent, so captures keep working", async () => {
    const at = new Date("2026-12-05T12:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: at });
    await setSetting(env.DB, "ai_budget_usd", "1");
    await env.DB.prepare("INSERT INTO events (id, at, type, payload_json) VALUES ('u1', ?, 'model_usage', '{\"usd\":0.75}')").bind(at.toISOString()).run();
    answer = () => ({ enrich: [], suggestions: [] });
    await runScheduled(env, at);
    // It doesn't even try: the budget is checked before a run, so the plan is made once there is room again.
    expect(await getSetting(env.DB, "plan_tried")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("is not called when turned off", async () => {
    await setSetting(env.DB, "planner_ai", "0");
    answer = () => ({ enrich: [], suggestions: [] });
    await runScheduled(env, new Date("2026-12-05T12:00:00Z"));
    expect(calls).toHaveLength(0);
  });
});
