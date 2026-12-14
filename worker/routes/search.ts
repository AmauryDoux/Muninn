// The search bar: items, people and things that match what you type. Word matching by code, plus meaning
// (the same embeddings the chat's search uses) once the query is long enough to carry one.
import { embed } from "../ai";
import { things } from "../engine";
import { matchScore, queryWords } from "../core/search";
import { HttpError, json } from "../lib/http";
import type { ItemRow, ItemView, Repo } from "../repo";
import { searchVectors } from "../vectors";

const MAX_ITEMS = 25;
/** Items read for word matching: every open one and the most recent done ones. */
const SCAN_LIMIT = 600;
const MIN_MEANING = 0.62;

export interface SearchResult {
  items: ItemView[];
  people: { id: string; name: string; relation: string }[];
  things: { id: string; name: string; location: string | null }[];
}

export async function search(repo: Repo, url: URL, semantic = true): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  if (!q) throw new HttpError(400, "empty_query");
  return json(await runSearch(repo, q, semantic));
}

export async function runSearch(repo: Repo, q: string, semantic = true): Promise<SearchResult> {
  const words = queryWords(q);
  const people = await repo.people();
  const { results: rows } = await repo.db
    .prepare("SELECT * FROM items ORDER BY (status = 'open') DESC, updated_at DESC LIMIT ?")
    .bind(SCAN_LIMIT)
    .all<ItemRow>();
  const views = await repo.itemViews(rows);

  const scored = new Map<string, { v: ItemView; score: number }>();
  for (const v of views) {
    const attrs = v.attrs ? Object.values(v.attrs).filter((x) => typeof x === "string" || typeof x === "number").join(" ") : "";
    const s = matchScore(words, [v.title, v.details, v.for_person?.name, v.requested_by?.name, v.place_hint, v.thing?.name, attrs]);
    if (s) scored.set(v.id, { v, score: s + (v.status === "open" ? 1 : 0) });
  }

  // Meaning: "car" finds "oil change". Only for 4+ characters, and never fatal: words alone still answer.
  if (semantic && q.length >= 4) {
    try {
      // bge scores unrelated short texts around 0.5, so only close meanings count.
      const hits = (await searchVectors(repo.env, await embed(repo.env, q), 12)).filter((h) => h.score >= MIN_MEANING);
      const byId = new Map(views.map((v) => [v.id, v]));
      const missing = hits.map((h) => h.itemId).filter((id) => !byId.has(id));
      if (missing.length) {
        const { results } = await repo.db.prepare(`SELECT * FROM items WHERE id IN (${missing.map(() => "?").join(",")})`).bind(...missing).all<ItemRow>();
        for (const v of await repo.itemViews(results)) byId.set(v.id, v);
      }
      hits.forEach((h, i) => {
        const v = byId.get(h.itemId);
        if (!v || v.status === "dropped") return;
        const bonus = 1 - i / hits.length; // under a word match on the title, above nothing
        const cur = scored.get(v.id);
        scored.set(v.id, { v, score: (cur?.score ?? 0) + bonus });
      });
    } catch (e) {
      console.warn("search: meaning skipped", e instanceof Error ? e.message : e);
    }
  }

  const items = [...scored.values()]
    .sort((a, b) => b.score - a.score || b.v.updated_at.localeCompare(a.v.updated_at))
    .slice(0, MAX_ITEMS)
    .map((x) => x.v);

  const matchedPeople = people
    .filter((p) => p.relation !== "self" && matchScore(words, [p.name, p.aliases.join(" "), p.relation]))
    .slice(0, 8)
    .map((p) => ({ id: p.id, name: p.name, relation: p.relation }));

  const matchedThings = (await things(repo))
    .filter((t) => matchScore(words, [t.name, Object.values(t.attrs).join(" ")]))
    .slice(0, 8)
    .map((t) => ({ id: t.id, name: t.name, location: t.attrs.location ?? null }));

  return { items, people: matchedPeople, things: matchedThings };
}
