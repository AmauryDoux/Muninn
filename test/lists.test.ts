// Lists and steps: the API, and the chat adding to a list with undo.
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

const { chatAction, chatTurn } = await import("../worker/chat");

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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const act = async (id: string, op: string): Promise<any> => {
  const r = await chatAction(repo, post(`/api/chat/actions/${id}`, { op }), id, rs()).catch((e) => e);
  return r instanceof Response ? r.json() : { error: (r as { code: string }).code };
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

const { createList, getList, postListEntries, patchEntry, clearDone, deleteList, getSteps, postSteps, allLists } = await import("../worker/routes/lists");
const { deleteItem } = await import("../worker/routes/items");
const { buildSnapshot } = await import("../worker/core/snapshot");
const { splitEntries, guessKind, matchList } = await import("../worker/core/lists");
const j = async (r: Response) => r.json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("list helpers", () => {
  it("splits typed entries on lines and commas, not on 'and', without duplicates", () => {
    expect(splitEntries("eggs, milk\n- bread\nMilk; mac and cheese")).toEqual(["eggs", "milk", "bread", "mac and cheese"]);
    expect(splitEntries(" , \n")).toEqual([]);
  });
  it("guesses a kind from the name", () => {
    expect(guessKind("Groceries")).toBe("shopping");
    expect(guessKind("Beach trip")).toBe("packing");
    expect(guessKind("Movies to watch")).toBe("other");
  });
  it("finds the list a spoken name means, and none when two fit", () => {
    const lists = [{ name: "Groceries" }, { name: "Beach trip" }, { name: "Costco" }, { name: "Costco run" }];
    expect(matchList(lists, "grocery list")?.name).toBe("Groceries");
    expect(matchList(lists, "the beach trip")?.name).toBe("Beach trip");
    expect(matchList(lists, "Costco")?.name).toBe("Costco"); // exact wins
    expect(matchList(lists, "hardware")).toBeNull();
  });
});

describe("lists API", () => {
  it("creates a list, adds entries without duplicates, ticks, clears and deletes", async () => {
    const { list } = await j(await createList(repo, post("/api/lists", { name: "Groceries" })));
    expect(list.kind).toBe("shopping");
    const a = await j(await postListEntries(repo, post("/x", { text: "eggs, milk" }), list.id));
    expect(a.added.map((e: { text: string }) => e.text)).toEqual(["eggs", "milk"]);
    const b = await j(await postListEntries(repo, post("/x", { text: "Milk, bread" }), list.id));
    expect(b.added.map((e: { text: string }) => e.text)).toEqual(["bread"]);
    expect(b.skipped).toEqual(["Milk"]);
    await patchEntry(repo, new Request("https://m.test/x", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ done: true }) }), a.added[0].id);
    const got = await j(await getList(repo, list.id));
    expect(got.entries.map((e: { text: string; done: boolean }) => `${e.text}:${e.done}`)).toEqual(["milk:false", "bread:false", "eggs:true"]);
    const overview = await allLists(repo);
    expect(overview[0]).toMatchObject({ name: "Groceries", open: 2, total: 3, preview: ["milk", "bread"] });
    expect((await j(await clearDone(repo, list.id))).removed).toBe(1);
    // Stored encrypted.
    const raw = await repo.db.prepare("SELECT text_enc FROM list_entries").all<{ text_enc: string }>();
    expect(raw.results.every((r) => !/milk|bread/.test(r.text_enc))).toBe(true);
    // In the backup.
    const snap = await buildSnapshot(repo.db);
    expect(snap.tables.lists).toHaveLength(1);
    expect(snap.tables.list_entries).toHaveLength(2);
    await deleteList(repo, list.id);
    expect((await repo.db.prepare("SELECT COUNT(*) AS n FROM list_entries").first<{ n: number }>())!.n).toBe(0);
  });

  it("keeps steps on an item, which go when the item is deleted", async () => {
    const id = "01J00000000000000000000009";
    await repo.db
      .prepare("INSERT INTO items (id, kind, title_enc, status, created_at, updated_at) VALUES (?, 'task', ?, 'open', 'x', 'x')")
      .bind(id, await repo.cipher.encrypt("Renew passport", `items:${id}:title`))
      .run();
    await postSteps(repo, post("/x", { text: "photo\nform\npay" }), id);
    expect((await j(await getSteps(repo, id))).steps.map((s: { text: string }) => s.text)).toEqual(["photo", "form", "pay"]);
    await deleteItem(repo, id);
    expect((await repo.db.prepare("SELECT COUNT(*) AS n FROM list_entries").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("the chat adds to lists", () => {
  it("adds to an existing list, sees lists in context, and undoes", async () => {
    const { list } = await j(await createList(repo, post("/api/lists", { name: "Groceries" })));
    await postListEntries(repo, post("/x", { text: "eggs" }), list.id);
    let seen = "";
    script = (r, s) => {
      if (s === 0) {
        seen = textOf(lastUser(r));
        return [use("add_to_list", { list: "grocery list", entries: ["milk", "Eggs", "bread"] })];
      }
      return [reply("Added milk and bread; eggs were already there.")];
    };
    const b = await say("add milk, eggs and bread to the grocery list");
    expect(seen).toContain("Groceries");
    expect(seen).toContain("eggs");
    const card = b.reply.meta.actions[0];
    expect(card.status).toBe("done");
    expect(card.label).toBe("Added to Groceries: milk, bread (already there: Eggs)");
    expect(card.list_id).toBe(list.id);
    expect((await j(await getList(repo, list.id))).entries.map((e: { text: string }) => e.text)).toEqual(["eggs", "milk", "bread"]);
    expect((await act(card.id, "undo")).action.status).toBe("undone");
    expect((await j(await getList(repo, list.id))).entries.map((e: { text: string }) => e.text)).toEqual(["eggs"]);
  });

  it("makes a new list when none fits, and undo takes it away", async () => {
    script = (_r, s) => (s === 0 ? [use("add_to_list", { list: "beach trip list", entries: ["sunscreen", "towels"] })] : [reply("Started a Beach trip list.")]);
    const b = await say("start a beach trip list with sunscreen and towels");
    const lists = await allLists(repo);
    expect(lists.map((l) => `${l.name}:${l.kind}:${l.open}`)).toEqual(["Beach trip:packing:2"]);
    await act(b.reply.meta.actions[0].id, "undo");
    expect(await allLists(repo)).toEqual([]);
  });
});
