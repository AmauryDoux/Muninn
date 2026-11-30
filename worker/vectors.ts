// Vector search: Vectorize when bound, otherwise brute-force cosine over vectors stored in D1.
import type { Env } from "./env";
import { category } from "./core/categories";
import type { ItemRow, ItemView, Repo } from "./repo";
import { cosine, topK } from "./core/recall";

const D1_SCAN_LIMIT = 3000; // keeps CPU per request low; raise only on Workers Paid

export async function storeVector(env: Env, captureId: string, itemId: string, createdAt: string, vec: Float32Array) {
  if (env.VECTORIZE) {
    await env.VECTORIZE.upsert([{ id: captureId, values: Array.from(vec), metadata: { item_id: itemId, created_at: createdAt } }]);
  }
  // Always keep a copy in D1, so the index can be rebuilt or the store switched without re-embedding.
  await env.DB.prepare("INSERT OR REPLACE INTO capture_vectors (capture_id, item_id, created_at, vec) VALUES (?, ?, ?, ?)")
    .bind(captureId, itemId, createdAt, new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength))
    .run();
}

export async function searchVectors(
  env: Env,
  q: Float32Array,
  k: number,
  createdRange?: { start: string; end: string } | null,
): Promise<{ itemId: string; score: number }[]> {
  if (env.VECTORIZE) {
    const res = await env.VECTORIZE.query(Array.from(q), { topK: createdRange ? 50 : k, returnMetadata: "all" });
    return res.matches
      .map((m) => ({ itemId: String(m.metadata?.item_id ?? ""), createdAt: String(m.metadata?.created_at ?? ""), score: m.score }))
      .filter((m) => m.itemId && (!createdRange || (m.createdAt >= createdRange.start && m.createdAt < createdRange.end)))
      .slice(0, k);
  }
  // Notes' vectors and those of items with no note (Life forms, triggers), newest first.
  const both = "SELECT item_id, vec, created_at FROM capture_vectors UNION ALL SELECT item_id, vec, created_at FROM item_vectors";
  const sql = createdRange
    ? `SELECT item_id, vec FROM (${both}) WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT ?`
    : `SELECT item_id, vec FROM (${both}) ORDER BY created_at DESC LIMIT ?`;
  const stmt = createdRange
    ? env.DB.prepare(sql).bind(createdRange.start, createdRange.end, D1_SCAN_LIMIT)
    : env.DB.prepare(sql).bind(D1_SCAN_LIMIT);
  const { results } = await stmt.all<{ item_id: string; vec: ArrayBuffer | number[] }>();
  const rows = results.map((r) => {
    const buf = r.vec instanceof ArrayBuffer ? r.vec : new Uint8Array(r.vec).buffer;
    return { itemId: r.item_id, vec: new Float32Array(buf) };
  });
  return topK(rows, (r) => cosine(q, r.vec), k)
    .filter((x) => x.score > 0.3)
    .map((x) => ({ itemId: x.row.itemId, score: x.score }));
}

/** Vectorize id of an item with no note; notes use their capture id. */
export const itemVectorId = (itemId: string) => `item:${itemId}`;

export async function storeItemVector(env: Env, itemId: string, createdAt: string, vec: Float32Array) {
  if (env.VECTORIZE) {
    await env.VECTORIZE.upsert([{ id: itemVectorId(itemId), values: Array.from(vec), metadata: { item_id: itemId, created_at: createdAt } }]);
  }
  await env.DB.prepare("INSERT OR REPLACE INTO item_vectors (item_id, created_at, vec) VALUES (?, ?, ?)")
    .bind(itemId, createdAt, new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength))
    .run();
}

/** The item's text changed: drop its vector so the cron embeds the new wording. */
export async function dropItemVector(env: Env, itemId: string) {
  await env.DB.prepare("DELETE FROM item_vectors WHERE item_id = ?").bind(itemId).run();
  if (env.VECTORIZE) await env.VECTORIZE.deleteByIds([itemVectorId(itemId)]);
}

/**
 * What an item with no note is about, for search: its title, notes, category, what it is for or about, and its text
 * fields ("Warranty · Dishwasher · Best Buy"). Pure.
 */
export function itemEmbedText(v: Pick<ItemView, "title" | "details" | "subtype" | "attrs" | "for_person" | "thing">): string {
  const cat = category(v.subtype);
  const attrs = cat
    ? cat.fields.filter((f) => f.type === "text" || f.type === "enum").flatMap((f) => {
        const x = v.attrs?.[f.key];
        return typeof x === "string" && x ? [`${f.label}: ${f.optionLabels?.[x] ?? x}`] : [];
      })
    : [];
  return [v.title, v.details, cat ? `${cat.label} (${cat.plural})` : null, v.thing?.name, v.for_person ? `for ${v.for_person.name}` : null, ...attrs]
    .filter((x): x is string => !!x)
    .join("\n")
    .slice(0, 4000);
}

/**
 * Cron: embeds items that have no note (made from a Life form or by a trigger) and no vector yet, a few per run, so
 * asking in your own words finds them like any note. Dropped items are left out.
 */
export async function embedNoteLessItems(repo: Repo, embedText: (text: string) => Promise<Float32Array>, limit = REEMBED_PER_RUN): Promise<number> {
  const { results } = await repo.db
    .prepare(
      `SELECT * FROM items i WHERE i.capture_id IS NULL AND i.status != 'dropped'
       AND NOT EXISTS (SELECT 1 FROM item_vectors v WHERE v.item_id = i.id) ORDER BY i.created_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<ItemRow>();
  let n = 0;
  for (const r of results) {
    try {
      const [v] = await repo.itemViews([r]);
      await storeItemVector(repo.env, r.id, r.created_at, await embedText(itemEmbedText(v)));
      n++;
    } catch (e) {
      console.warn("item embed failed", r.id, e instanceof Error ? e.message : e);
    }
  }
  return n;
}

export async function deleteVectors(env: Env, captureIds: string[]) {
  if (!captureIds.length) return;
  if (env.VECTORIZE) await env.VECTORIZE.deleteByIds(captureIds);
}

const REEMBED_PER_RUN = 10;
const VECTORIZE_SYNC_PER_RUN = 100;

/**
 * Cron: keeps search complete. Re-embeds items whose vector is missing (edited, or restored from a backup, which
 * leaves vectors out) from their current title, details and original note. When Vectorize is newly bound, copies
 * the D1 vectors into it in batches. Small batches keep each run cheap.
 */
export async function maintainVectors(
  env: Env,
  cipher: { decrypt(enc: string, aad: string): Promise<string>; decryptNullable(enc: string | null, aad: string): Promise<string | null> },
  embedText: (text: string) => Promise<Float32Array>,
): Promise<{ embedded: number; synced: number }> {
  const { results } = await env.DB.prepare(
    `SELECT i.id, i.capture_id, i.created_at, i.title_enc, i.details_enc, c.raw_text_enc FROM items i JOIN captures c ON c.id = i.capture_id
     WHERE NOT EXISTS (SELECT 1 FROM capture_vectors v WHERE v.capture_id = i.capture_id) ORDER BY i.created_at DESC LIMIT ?`,
  )
    .bind(REEMBED_PER_RUN)
    .all<{ id: string; capture_id: string; created_at: string; title_enc: string; details_enc: string | null; raw_text_enc: string }>();
  let embedded = 0;
  for (const r of results) {
    try {
      await embedOne(r);
      embedded++;
    } catch (e) {
      console.warn("re-embed failed", r.id, e instanceof Error ? e.message : e);
    }
  }
  async function embedOne(r: (typeof results)[number]) {
    const parts = [
      await cipher.decrypt(r.title_enc, `items:${r.id}:title`),
      await cipher.decryptNullable(r.details_enc, `items:${r.id}:details`),
      await cipher.decrypt(r.raw_text_enc, `captures:${r.capture_id}:raw_text`),
    ];
    const text = [...new Set(parts.filter((x): x is string => !!x))].join("\n").slice(0, 4000);
    await storeVector(env, r.capture_id, r.id, r.created_at, await embedText(text));
  }

  let synced = 0;
  if (env.VECTORIZE) {
    const cursor = (await env.DB.prepare("SELECT value FROM settings WHERE key = 'vectorize_cursor'").first<{ value: string }>())?.value ?? "";
    if (cursor !== "done") {
      const { results: rows } = await env.DB.prepare("SELECT capture_id, item_id, created_at, vec FROM capture_vectors WHERE capture_id > ? ORDER BY capture_id LIMIT ?")
        .bind(cursor, VECTORIZE_SYNC_PER_RUN)
        .all<{ capture_id: string; item_id: string; created_at: string; vec: ArrayBuffer | number[] }>();
      if (rows.length) {
        await env.VECTORIZE.upsert(
          rows.map((r) => ({
            id: r.capture_id,
            values: Array.from(new Float32Array(r.vec instanceof ArrayBuffer ? r.vec : new Uint8Array(r.vec).buffer)),
            metadata: { item_id: r.item_id, created_at: r.created_at },
          })),
        );
        synced = rows.length;
      }
      const next = rows.length < VECTORIZE_SYNC_PER_RUN ? "done" : rows[rows.length - 1].capture_id;
      await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('vectorize_cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(next).run();
    }
  }
  if (env.VECTORIZE) {
    const cursor = (await env.DB.prepare("SELECT value FROM settings WHERE key = 'vectorize_item_cursor'").first<{ value: string }>())?.value ?? "";
    if (cursor !== "done") {
      const { results: rows } = await env.DB.prepare("SELECT item_id, created_at, vec FROM item_vectors WHERE item_id > ? ORDER BY item_id LIMIT ?")
        .bind(cursor, VECTORIZE_SYNC_PER_RUN)
        .all<{ item_id: string; created_at: string; vec: ArrayBuffer | number[] }>();
      if (rows.length) {
        await env.VECTORIZE.upsert(
          rows.map((r) => ({
            id: itemVectorId(r.item_id),
            values: Array.from(new Float32Array(r.vec instanceof ArrayBuffer ? r.vec : new Uint8Array(r.vec).buffer)),
            metadata: { item_id: r.item_id, created_at: r.created_at },
          })),
        );
        synced += rows.length;
      }
      const next = rows.length < VECTORIZE_SYNC_PER_RUN ? "done" : rows[rows.length - 1].item_id;
      await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('vectorize_item_cursor', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(next).run();
    }
  }
  return { embedded, synced };
}
