// The search bar and the quick add form: find by words without a model call; add a plain task without the chat.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { Cipher } from "../worker/lib/crypto";
import { Repo } from "../worker/repo";
import { fold, matchScore, queryWords } from "../worker/core/search";
import { runSearch } from "../worker/routes/search";
import { createLifeItem } from "../worker/routes/life";
import { createThing } from "../worker/engine";
import { makeD1 } from "./d1-shim";

const TZ = "America/Chicago";
const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let repo: Repo;

const post = (body: unknown) =>
  new Request("https://m.test/api/life/items", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://m.test" }, body: JSON.stringify(body) });
const add = async (body: Record<string, unknown>) => (await (await createLifeItem(repo, post(body), TZ)).json()) as { item: { id: string; title: string; kind: string; subtype: string | null; recurrence: string | null; due_at: string | null; for_person: { name: string } | null } };

beforeEach(async () => {
  // No AI binding: meaning search fails and words alone must answer.
  const env = { DB: makeD1(), AI: { run: async () => Promise.reject(new Error("offline")) }, EMBED_MODEL: "x" } as unknown as Env;
  repo = new Repo(env, await Cipher.fromSecret(KEY), TZ);
});

describe("word matching", () => {
  it("folds accents, case and punctuation", () => {
    expect(fold("Crème Brûlée, Emma's!")).toBe("creme brulee emma s");
  });
  it("needs every word, as the start of a word", () => {
    const w = queryWords("den tue");
    expect(matchScore(w, ["Dentist Tuesday at 3"])).toBeGreaterThan(0);
    expect(matchScore(w, ["Dentist"])).toBe(0);
    expect(matchScore(queryWords("tist"), ["Dentist"])).toBe(0);
  });
  it("ranks a title match above a details match, and a whole word above a prefix", () => {
    const w = queryWords("lego");
    expect(matchScore(w, ["Blue Lego set", null])).toBeGreaterThan(matchScore(w, ["Birthday", "the lego one"]));
    expect(matchScore(w, ["Lego"])).toBeGreaterThan(matchScore(w, ["Legos"]));
  });
  it("drops one-letter words unless that is all there is", () => {
    expect(queryWords("a dentist")).toEqual(["dentist"]);
    expect(queryWords("a")).toEqual(["a"]);
  });
});

describe("search", () => {
  it("finds items, people and things by words, open items first", async () => {
    await add({ title: "Buy the blue Lego set", for_person_name: "Emma" });
    const done = await add({ title: "Lego storage box" });
    await repo.db.prepare("UPDATE items SET status = 'done', updated_at = '2099-01-01T00:00:00Z' WHERE id = ?").bind(done.item.id).run();
    await add({ title: "Call the plumber" });
    await createThing(repo, "Spare Lego bin", "other", { location: "garage" });

    const r = await runSearch(repo, "lego");
    expect(r.items.map((i) => i.title)).toEqual(["Buy the blue Lego set", "Lego storage box"]);
    expect(r.things.map((t) => t.name)).toEqual(["Spare Lego bin"]);
    expect(r.things[0].location).toBe("garage");

    const p = await runSearch(repo, "emm");
    expect(p.people.map((x) => x.name)).toEqual(["Emma"]);
    expect(p.items.map((i) => i.title)).toEqual(["Buy the blue Lego set"]); // matched through the person's name
  });

  it("returns nothing rather than everything for words that match nothing", async () => {
    await add({ title: "Call the plumber" });
    const r = await runSearch(repo, "zebra");
    expect(r).toEqual({ items: [], people: [], things: [] });
  });
});

describe("quick add", () => {
  it("adds a plain task with a date, time, person and repeat", async () => {
    const r = await add({ title: "Water the plants", date: "2030-05-04", time: "09:30", recurrence: "FREQ=WEEKLY", for_person_name: "Mom" });
    expect(r.item.kind).toBe("task");
    expect(r.item.subtype).toBeNull();
    expect(r.item.recurrence).toBe("FREQ=WEEKLY");
    expect(r.item.due_at).toBe("2030-05-04T14:30:00.000Z");
    expect(r.item.for_person?.name).toBe("Mom");
  });
  it("still refuses an unknown category", async () => {
    await expect(createLifeItem(repo, post({ subtype: "nope", title: "x" }), TZ)).rejects.toThrow();
  });
});
