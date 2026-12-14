// Habits, subscriptions and drafted texts and emails.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import type { CalEntry } from "../worker/calendar";
import { Cipher } from "../worker/lib/crypto";
import { reminderSettings, setSetting } from "../worker/lib/settings";
import { Repo } from "../worker/repo";
import { makeD1 } from "./d1-shim";

type Block = { type: string; [k: string]: unknown };
type Req = {
  model: string;
  system?: unknown;
  tools?: { name: string; strict?: boolean; input_schema: { additionalProperties?: boolean } }[];
  thinking?: { type: string };
  cache_control?: unknown;
  output_config?: { format?: unknown };
  messages: { role: string; content: string | Block[] }[];
};
const chatCalls: Req[] = [];
const otherCalls: Req[] = [];
let script: (r: Req, step: number) => Block[] = () => [{ type: "text", text: "Hi." }];
let parseReply: (r: Req) => unknown = () => null;
let step = 0;

vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  }
  class FakeAnthropic {
    static APIError = APIError;
    messages = {
      parse: async (r: Req) => {
        otherCalls.push(r);
        if (r.model.startsWith("claude-haiku") && r.thinking?.type !== "disabled") throw new Error("test: Haiku calls should disable thinking");
        return { stop_reason: "end_turn", parsed_output: parseReply(r), usage: { input_tokens: 100, output_tokens: 50 } };
      },
      create: async (r: Req) => {
        if (!r.tools) {
          otherCalls.push(r);
          return { stop_reason: "end_turn", content: [{ type: "text", text: "The user is planning a trip to Lyon." }], usage: { input_tokens: 10, output_tokens: 5 } };
        }
        chatCalls.push(JSON.parse(JSON.stringify(r)));
        if (r.thinking?.type !== "disabled") throw new Error("test: chat on Haiku should disable thinking");
        const content = script(r, step++);
        return {
          stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
          content,
          usage: { input_tokens: 300, output_tokens: 40, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 },
        };
      },
    };
  }
  return { default: FakeAnthropic, Anthropic: FakeAnthropic, APIError };
});

const { chatTurn } = await import("../worker/chat");

const TZ = "America/Chicago";
const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let repo: Repo;
let events: CalEntry[] = [];
const rs = () => reminderSettings(new Map([["tz", TZ]]));
const source = async () => events;

const post = (path: string, body: unknown) =>
  new Request(`https://m.test${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://m.test" }, body: JSON.stringify(body) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const say = async (text: string, client_id?: string): Promise<any> => {
  step = 0;
  return (await chatTurn(repo, post("/api/chat", { text, client_id }), rs(), source)).json();
};

let n = 0;
const use = (name: string, input: Record<string, unknown>): Block => ({ type: "tool_use", id: `tu_${++n}`, name, input });
const reply = (text: string, cited_ids: string[] = [], sensitive_domain = "none") => use("reply", { text, cited_ids, sensitive_domain });
const lastUser = (r: Req) => r.messages[r.messages.length - 1];
const textOf = (m: { content: string | Block[] }) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));

beforeEach(async () => {
  chatCalls.length = 0;
  otherCalls.length = 0;
  events = [];
  script = () => [{ type: "text", text: "Hi." }];
  parseReply = () => null;
  const vec = Array.from({ length: 768 }, (_, i) => Math.sin(i));
  const env = {
    DB: makeD1(),
    PARSE_MODEL: "claude-haiku-5-5",
    ADVICE_MODEL: "claude-sonnet-5-5",
    EMBED_MODEL: "@cf/baai/bge-base-en-v1.5",
    ANTHROPIC_API_KEY: "test",
    AI: { run: async () => ({ data: [vec] }) },
  } as unknown as Env;
  repo = new Repo(env, await Cipher.fromSecret(KEY), TZ);
  await setSetting(env.DB, "tz", TZ);
});

const { createLifeItem, lifeSummary } = await import("../worker/routes/life");
const { actOnItem } = await import("../worker/routes/items");
const { addFact, createPerson } = await import("../worker/routes/profile");
const { habitWeek, monthlyMinor, monthlyTotals } = await import("../worker/core/habits");
const { addressFrom, draftHref } = await import("../worker/core/drafts");
const { statusLine, triggersFor, SUBTYPES, ALL_SUBTYPES } = await import("../worker/core/categories");
const j = async (r: Response) => r.json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const d = (iso: string) => {
  const [year, month, day] = iso.split("-").map(Number);
  return { year, month, day };
};

describe("habit weeks", () => {
  // 2026-12-16 is a Wednesday; its week starts Monday 2026-12-14.
  const today = d("2026-12-16");
  it("counts distinct days this week and the run of weeks that met the goal", () => {
    const days = ["2026-12-14", "2026-12-14", "2026-12-15", "2026-12-08", "2026-12-10", "2026-12-12", "2026-12-01", "2026-12-03", "2026-11-25"];
    // This week 2, last week 3, the week before 2, before that 1.
    expect(habitWeek(days, 2, today)).toEqual({ thisWeek: 2, goal: 2, weeks: 3 });
    expect(habitWeek(days, 3, today)).toEqual({ thisWeek: 2, goal: 3, weeks: 1 });
    expect(habitWeek([], 9, today)).toEqual({ thisWeek: 0, goal: 7, weeks: 0 });
    expect(habitWeek(["2026-12-20"], 1, d("2026-12-20"))).toEqual({ thisWeek: 1, goal: 1, weeks: 1 }); // Sunday ends the week
  });
});

describe("subscription money", () => {
  it("brings yearly and weekly prices to a month and totals per currency", () => {
    expect(monthlyMinor({ minor: 12000, cur: "USD" }, "year")).toBe(1000);
    expect(monthlyMinor({ minor: 1000, cur: "USD" }, "week")).toBe(4333);
    expect(
      monthlyTotals([
        { price: { minor: 1549, cur: "USD" }, every: "month" },
        { price: { minor: 12000, cur: "USD" }, every: "year" },
        { price: { minor: 999, cur: "EUR" }, every: "month" },
      ]),
    ).toEqual([
      { cur: "USD", minor: 2549 },
      { cur: "EUR", minor: 999 },
    ]);
  });
  it("reminds a few days before each renewal and says the price", () => {
    const t = triggersFor("subscription", { price: { minor: 1549, cur: "USD" }, every: "month", renews_on: "2027-01-05" }, { title: "Netflix" } as never, d("2026-12-16"));
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ kind: "subscription_renews", anchor: { year: 2027, month: 1, day: 5 }, repeat: "FREQ=MONTHLY", offsetDays: -3, requireOpen: true });
    expect(t[0].title).toContain("$15.49");
    expect(statusLine("subscription", { price: { minor: 1549, cur: "USD" }, every: "year" }, "open", d("2026-12-16"))?.text).toBe("$15.49 a year");
    expect(statusLine("habit", { per_week: 3 }, "open", d("2026-12-16"))?.text).toBe("Goal: 3 times a week");
  });
  it("keeps new categories out of the note parser but lets recall ask for them", () => {
    expect(SUBTYPES).not.toContain("habit");
    expect(SUBTYPES).not.toContain("subscription");
    expect(ALL_SUBTYPES).toContain("subscription");
  });
});

describe("habits and subscriptions on Life", () => {
  it("a habit repeats daily, its ticks count this week, and subscriptions total per month", async () => {
    const { item } = await j(await createLifeItem(repo, post("/api/life/items", { subtype: "habit", title: "Walk 30 minutes", attrs: { per_week: 3 } }), TZ));
    expect(item.recurrence).toBe("FREQ=DAILY");
    const tick = () => actOnItem(repo, post(`/api/items/${item.id}`, { action: "done" }), item.id, rs());
    await tick();
    await tick(); // twice on one day counts once
    const undone = await j(await createLifeItem(repo, post("/api/life/items", { subtype: "habit", title: "Stretch", attrs: { per_week: 1 } }), TZ));
    await actOnItem(repo, post("/x", { action: "done" }), undone.item.id, rs());
    await actOnItem(repo, post("/x", { action: "undo" }), undone.item.id, rs());
    await createLifeItem(repo, post("/api/life/items", { subtype: "subscription", title: "Netflix", attrs: { price: "15.49", every: "month" } }), TZ);
    await createLifeItem(repo, post("/api/life/items", { subtype: "subscription", title: "Cloud storage", attrs: { price: "$120", every: "year" } }), TZ);
    const s = await j(await lifeSummary(repo, TZ));
    const walk = s.habits.find((h: { title: string }) => h.title === "Walk 30 minutes");
    expect(walk).toMatchObject({ thisWeek: 1, goal: 3, weeks: 0 });
    expect(s.habits.find((h: { title: string }) => h.title === "Stretch")).toMatchObject({ thisWeek: 0, goal: 1 });
    expect(s.subscriptions).toEqual({ count: 2, monthly: [{ cur: "USD", minor: 2549 }] });
  });
});

describe("drafted texts and emails", () => {
  it("finds a saved number or address, and builds links for Messages and Mail", () => {
    const facts = [
      { key: "favorite_color", value: "blue" },
      { key: "email", value: "not an email" },
      { key: "work_email", value: "emma@example.com" },
      { key: "mobile", value: "(555) 013-4567" },
    ];
    expect(addressFrom(facts, "email")).toBe("emma@example.com");
    expect(addressFrom(facts, "text")).toBe("5550134567");
    expect(addressFrom([], "text")).toBe("");
    expect(draftHref({ channel: "text", address: "5550134567", subject: "", body: "Happy birthday & love" }, true)).toBe("sms:5550134567&body=Happy%20birthday%20%26%20love");
    expect(draftHref({ channel: "text", address: "", subject: "", body: "Hi" }, false)).toBe("sms:?body=Hi");
    expect(draftHref({ channel: "email", address: "emma@example.com", subject: "The leak", body: "Hi,\nIt drips." }, false)).toBe(
      "mailto:emma@example.com?subject=The%20leak&body=Hi%2C%0AIt%20drips.",
    );
  });

  it("the chat drafts a text to a person with their saved number, and saves nothing", async () => {
    const emma = (await j(await createPerson(repo, post("/api/people", { name: "Emma", relation: "daughter" })))).person;
    await addFact(repo, post("/api/facts", { subject_type: "person", subject_id: emma.id, key: "phone", value: "+1 555 013 4567", source: "told" }), TZ);
    let result = "";
    script = (r, s) => {
      if (s === 0) return [use("draft_message", { channel: "text", to: "Emma", subject: "", body: "Happy birthday, sweetheart!" })];
      result = textOf(lastUser(r));
      return [reply("Here's a draft below, ready to send.")];
    };
    const before = await repo.db.prepare("SELECT COUNT(*) AS n FROM items").first<{ n: number }>();
    const b = await say("text Emma happy birthday");
    expect(result).toContain("Not sent");
    expect(b.reply.meta.drafts).toEqual([{ channel: "text", to: "Emma", address: "+15550134567", subject: "", body: "Happy birthday, sweetheart!" }]);
    expect(b.reply.meta.actions).toEqual([]);
    expect((await repo.db.prepare("SELECT COUNT(*) AS n FROM items").first<{ n: number }>())!.n).toBe(before!.n);
  });

  it("drafts an email to someone unknown without an address", async () => {
    script = (_r, s) => (s === 0 ? [use("draft_message", { channel: "email", to: "the landlord", subject: "Kitchen leak", body: "Hi, the kitchen tap leaks." })] : [reply("Draft below.")]);
    const b = await say("write an email to the landlord about the leak");
    expect(b.reply.meta.drafts[0]).toMatchObject({ channel: "email", to: "the landlord", address: "", subject: "Kitchen leak" });
  });
});
