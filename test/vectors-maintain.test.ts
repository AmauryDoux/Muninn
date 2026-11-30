// Search stays complete: an edited item is re-embedded from its new wording; Vectorize is filled from D1 once bound.
import { describe, expect, it, vi } from "vitest";
import type { Env } from "../worker/env";
import { Cipher } from "../worker/lib/crypto";
import { embedNoteLessItems, maintainVectors, searchVectors, storeVector } from "../worker/vectors";
import { makeD1 } from "./d1-shim";

const KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

async function setup() {
  const env = { DB: makeD1() } as unknown as Env;
  const cipher = await Cipher.fromSecret(KEY);
  await env.DB.prepare("INSERT INTO captures (id, created_at, source, raw_text_enc, parser_version) VALUES ('C1', '2026-11-01T00:00:00Z', 'text', ?, 1)")
    .bind(await cipher.encrypt("get the blue lego set for emma", "captures:C1:raw_text"))
    .run();
  await env.DB.prepare("INSERT INTO items (id, capture_id, kind, title_enc, status, created_at, updated_at) VALUES ('I1', 'C1', 'note', ?, 'open', '2026-11-01T00:00:00Z', 'x')")
    .bind(await cipher.encrypt("Blue Lego set", "items:I1:title"))
    .run();
  return { env, cipher };
}

describe("vector maintenance", () => {
  it("embeds an item with no vector from its title and note, then leaves it alone", async () => {
    const { env, cipher } = await setup();
    const seen: string[] = [];
    const embed = async (t: string) => (seen.push(t), new Float32Array(768).fill(0.1));
    expect((await maintainVectors(env, cipher, embed)).embedded).toBe(1);
    expect(seen[0]).toBe("Blue Lego set\nget the blue lego set for emma");
    expect((await maintainVectors(env, cipher, embed)).embedded).toBe(0);
  });

  it("copies D1 vectors into Vectorize once, in batches", async () => {
    const { env, cipher } = await setup();
    await storeVector(env, "C1", "I1", "2026-11-01T00:00:00Z", new Float32Array(768).fill(0.2));
    const upsert = vi.fn(async () => ({}));
    (env as { VECTORIZE?: unknown }).VECTORIZE = { upsert, query: vi.fn(), deleteByIds: vi.fn() };
    const embed = async () => new Float32Array(768);
    expect((await maintainVectors(env, cipher, embed)).synced).toBe(1);
    expect((await maintainVectors(env, cipher, embed)).synced).toBe(0);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe("health: items waiting for search", () => {
  it("counts notes and note-less items alike, and reaches zero once both jobs ran", async () => {
    const { env, cipher } = await setup();
    await env.DB.prepare("INSERT INTO items (id, capture_id, kind, title_enc, status, created_at, updated_at) VALUES ('I2', NULL, 'note', ?, 'open', 'x', 'x')")
      .bind(await cipher.encrypt("Dishwasher warranty", "items:I2:title"))
      .run();
    // A dropped item is never embedded, so it isn't waiting either.
    await env.DB.prepare("INSERT INTO items (id, capture_id, kind, title_enc, status, created_at, updated_at) VALUES ('I3', NULL, 'note', ?, 'dropped', 'x', 'x')")
      .bind(await cipher.encrypt("Old idea", "items:I3:title"))
      .run();
    const { Repo } = await import("../worker/repo");
    const { getHealth } = await import("../worker/routes/misc");
    const repo = new Repo(env, cipher, "UTC");
    const waiting = async () => ((await (await getHealth(repo)).json()) as { search: { items_without_vector: number } }).search.items_without_vector;
    expect(await waiting()).toBe(2);
    const vec = async () => new Float32Array(768).fill(0.1);
    await maintainVectors(env, cipher, vec);
    expect(await waiting()).toBe(1);
    expect(await embedNoteLessItems(repo, vec)).toBe(1);
    expect(await waiting()).toBe(0);
    expect(await embedNoteLessItems(repo, vec)).toBe(0);
  });
});

describe("items with no note (Life forms, triggers)", () => {
  // One direction per word, so cosine similarity tells the texts apart.
  const words = ["dishwasher", "warranty", "lego", "gift", "boiler"];
  const fakeEmbed = async (t: string) => {
    const v = new Float32Array(768);
    words.forEach((w, i) => {
      if (t.toLowerCase().includes(w)) v[i] = 1;
    });
    v[767] = 0.01;
    return v;
  };

  it("are embedded from their title, category and text fields, and found by meaning", async () => {
    const { env, cipher } = await setup();
    const { Repo } = await import("../worker/repo");
    const { createLifeItem } = await import("../worker/routes/life");
    const repo = new Repo(env, cipher, "UTC");
    const req = (b: unknown) => new Request("https://m.test/api/life/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    const made = (await (await createLifeItem(repo, req({ subtype: "warranty", title: "Bosch", thing_name: "Dishwasher", attrs: { store: "Best Buy" } }), "UTC")).json()) as { item: { id: string } };
    const seen: string[] = [];
    await embedNoteLessItems(repo, async (t) => (seen.push(t), fakeEmbed(t)));
    expect(seen[0]).toContain("Bosch");
    expect(seen[0]).toContain("Warranties");
    expect(seen[0]).toContain("Dishwasher");
    expect(seen[0]).toContain("Best Buy");
    const hits = await searchVectors(env, await fakeEmbed("what about the dishwasher"), 5);
    expect(hits.map((h) => h.itemId)).toContain(made.item.id);
  });

  it("are re-embedded after an edit, and their vector goes with the item", async () => {
    const { env, cipher } = await setup();
    const { Repo } = await import("../worker/repo");
    const { patchItem, deleteItem } = await import("../worker/routes/items");
    const repo = new Repo(env, cipher, "UTC");
    await env.DB.prepare("INSERT INTO items (id, capture_id, kind, title_enc, status, created_at, updated_at) VALUES ('01J0000000000000000000000F', NULL, 'note', ?, 'open', 'x', 'x')")
      .bind(await cipher.encrypt("Lego set", "items:01J0000000000000000000000F:title"))
      .run();
    const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM item_vectors").first<{ n: number }>())!.n;
    await embedNoteLessItems(repo, fakeEmbed);
    expect(await count()).toBe(1);
    await patchItem(repo, new Request("https://m.test/", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Boiler service" }) }), "01J0000000000000000000000F", "UTC");
    expect(await count()).toBe(0);
    const seen: string[] = [];
    await embedNoteLessItems(repo, async (t) => (seen.push(t), fakeEmbed(t)));
    expect(seen).toEqual(["Boiler service"]);
    await deleteItem(repo, "01J0000000000000000000000F");
    expect(await count()).toBe(0);
  });
});
