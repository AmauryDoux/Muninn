// Lists (groceries, packing, anything) and steps on an item. Entry text is encrypted; ticks and order are not.
import { guessKind, MAX_ENTRIES_PER_LIST, MAX_ENTRY, newEntries, splitEntries, type ListKind } from "../core/lists";
import { HttpError, json, readJson, str } from "../lib/http";
import { ulid } from "../lib/ulid";
import type { Repo } from "../repo";

const KINDS = new Set<ListKind>(["shopping", "packing", "todo", "other"]);

export interface ListView {
  id: string;
  name: string;
  kind: ListKind;
  open: number;
  total: number;
  /** The first few open entries, for the overview. */
  preview: string[];
  /** Everyone in the household sees it. */
  shared: boolean;
  updated_at: string;
}

export interface EntryView {
  id: string;
  text: string;
  done: boolean;
  position: number;
}

interface ListRow {
  id: string;
  name_enc: string;
  kind: ListKind;
  position: number;
  shared: number;
  created_at: string;
  updated_at: string;
}
interface EntryRow {
  id: string;
  list_id: string | null;
  item_id: string | null;
  text_enc: string;
  done: number;
  position: number;
}

const entryAad = (id: string) => `list_entries:${id}:text`;

async function entryViews(repo: Repo, rows: EntryRow[]): Promise<EntryView[]> {
  return Promise.all(rows.map(async (r) => ({ id: r.id, text: await repo.cipher.decrypt(r.text_enc, entryAad(r.id)), done: r.done === 1, position: r.position })));
}

/** A list the caller may see: any list for the owner, a shared one for a household member (else 404, not 403). */
async function listRow(repo: Repo, id: string): Promise<ListRow> {
  const row = await repo.db.prepare("SELECT * FROM lists WHERE id = ?").bind(id).first<ListRow>();
  if (!row || (repo.memberId && !row.shared)) throw new HttpError(404, "not_found");
  return row;
}

/** An entry the caller may change: members only reach entries of shared lists, never an item's steps. */
async function entryRow(repo: Repo, id: string): Promise<EntryRow> {
  const row = await repo.db.prepare("SELECT * FROM list_entries WHERE id = ?").bind(id).first<EntryRow>();
  if (!row) throw new HttpError(404, "not_found");
  if (repo.memberId) {
    if (!row.list_id) throw new HttpError(404, "not_found");
    await listRow(repo, row.list_id);
  }
  return row;
}

/** Every list with counts and a short preview of what is still to get or do. */
export async function allLists(repo: Repo): Promise<ListView[]> {
  const { results: lists } = await repo.db
    .prepare(`SELECT * FROM lists ${repo.memberId ? "WHERE shared = 1" : ""} ORDER BY position, created_at`)
    .all<ListRow>();
  if (!lists.length) return [];
  const { results: entries } = await repo.db
    .prepare("SELECT * FROM list_entries WHERE list_id IS NOT NULL ORDER BY done, position")
    .all<EntryRow>();
  return Promise.all(
    lists.map(async (l) => {
      const mine = entries.filter((e) => e.list_id === l.id);
      const open = mine.filter((e) => !e.done);
      return {
        id: l.id,
        name: await repo.cipher.decrypt(l.name_enc, `lists:${l.id}:name`),
        kind: l.kind,
        open: open.length,
        total: mine.length,
        preview: (await entryViews(repo, open.slice(0, 4))).map((e) => e.text),
        shared: l.shared === 1,
        updated_at: l.updated_at,
      };
    }),
  );
}

export async function listLists(repo: Repo): Promise<Response> {
  return json({ lists: await allLists(repo) });
}

export async function createList(repo: Repo, req: Request): Promise<Response> {
  const b = await readJson<{ name?: unknown; kind?: unknown; shared?: unknown }>(req);
  const name = str(b.name, "name", 80).trim();
  if (!name) throw new HttpError(400, "empty_name");
  const kind = typeof b.kind === "string" && KINDS.has(b.kind as ListKind) ? (b.kind as ListKind) : guessKind(name);
  // A list a member makes is the household's; the owner chooses per list.
  const shared = !!repo.memberId || b.shared === true;
  return json({ list: await makeList(repo, name, kind, shared) });
}

export async function makeList(repo: Repo, name: string, kind: ListKind, shared = false): Promise<{ id: string; name: string; kind: ListKind }> {
  const id = ulid();
  const iso = new Date().toISOString();
  const last = await repo.db.prepare("SELECT MAX(position) AS p FROM lists").first<{ p: number | null }>();
  await repo.db
    .prepare("INSERT INTO lists (id, name_enc, kind, position, shared, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, await repo.cipher.encrypt(name, `lists:${id}:name`), kind, (last?.p ?? 0) + 1, shared ? 1 : 0, iso, iso)
    .run();
  return { id, name, kind };
}

export async function getList(repo: Repo, id: string): Promise<Response> {
  const l = await listRow(repo, id);
  const { results } = await repo.db.prepare("SELECT * FROM list_entries WHERE list_id = ? ORDER BY done, position").bind(id).all<EntryRow>();
  return json({
    list: { id: l.id, name: await repo.cipher.decrypt(l.name_enc, `lists:${l.id}:name`), kind: l.kind, shared: l.shared === 1 },
    entries: await entryViews(repo, results),
  });
}

export async function patchList(repo: Repo, req: Request, id: string): Promise<Response> {
  await listRow(repo, id);
  const b = await readJson<{ name?: unknown; kind?: unknown; shared?: unknown }>(req);
  const iso = new Date().toISOString();
  if (b.shared !== undefined) {
    // Only the owner decides what the household sees: a member un-sharing would hide it from themselves and others.
    if (repo.memberId) throw new HttpError(403, "owner_only");
    if (typeof b.shared !== "boolean") throw new HttpError(400, "bad_shared");
    await repo.db.prepare("UPDATE lists SET shared = ?, updated_at = ? WHERE id = ?").bind(b.shared ? 1 : 0, iso, id).run();
  }
  if (b.name !== undefined) {
    const name = str(b.name, "name", 80).trim();
    if (!name) throw new HttpError(400, "empty_name");
    await repo.db.prepare("UPDATE lists SET name_enc = ?, updated_at = ? WHERE id = ?").bind(await repo.cipher.encrypt(name, `lists:${id}:name`), iso, id).run();
  }
  if (b.kind !== undefined) {
    if (typeof b.kind !== "string" || !KINDS.has(b.kind as ListKind)) throw new HttpError(400, "bad_kind");
    await repo.db.prepare("UPDATE lists SET kind = ?, updated_at = ? WHERE id = ?").bind(b.kind, iso, id).run();
  }
  return getList(repo, id);
}

export async function deleteList(repo: Repo, id: string): Promise<Response> {
  await listRow(repo, id);
  await repo.db.prepare("DELETE FROM lists WHERE id = ?").bind(id).run(); // entries go with it (ON DELETE CASCADE)
  return json({ ok: true });
}

/** Adds entries to a list or an item. Returns the new entries' ids (for undo) and what was skipped as already there. */
export async function addEntries(repo: Repo, owner: { list_id: string } | { item_id: string }, texts: string[]): Promise<{ added: EntryView[]; skipped: string[] }> {
  const col = "list_id" in owner ? "list_id" : "item_id";
  const ownerId = "list_id" in owner ? owner.list_id : owner.item_id;
  const { results } = await repo.db.prepare(`SELECT * FROM list_entries WHERE ${col} = ?`).bind(ownerId).all<EntryRow>();
  const open = (await entryViews(repo, results.filter((r) => !r.done))).map((e) => e.text);
  const fresh = newEntries(open, texts);
  if (results.length + fresh.length > MAX_ENTRIES_PER_LIST) throw new HttpError(400, "list_full", `A list holds up to ${MAX_ENTRIES_PER_LIST} entries. Clear the ticked ones first.`);
  const iso = new Date().toISOString();
  let pos = results.reduce((m, r) => Math.max(m, r.position), 0);
  const added: EntryView[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const t of fresh) {
    const id = ulid();
    pos += 1;
    stmts.push(
      repo.db
        .prepare(`INSERT INTO list_entries (id, ${col}, text_enc, done, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)`)
        .bind(id, ownerId, await repo.cipher.encrypt(t, entryAad(id)), pos, iso, iso),
    );
    added.push({ id, text: t, done: false, position: pos });
  }
  if (stmts.length) {
    if ("list_id" in owner) stmts.push(repo.db.prepare("UPDATE lists SET updated_at = ? WHERE id = ?").bind(iso, ownerId));
    await repo.db.batch(stmts);
  }
  return { added, skipped: texts.filter((t) => !fresh.includes(t)) };
}

export async function postListEntries(repo: Repo, req: Request, listId: string): Promise<Response> {
  await listRow(repo, listId);
  const texts = splitEntries(str((await readJson<{ text?: unknown }>(req)).text, "text", 4000));
  if (!texts.length) throw new HttpError(400, "empty_text");
  return json(await addEntries(repo, { list_id: listId }, texts));
}

export async function getSteps(repo: Repo, itemId: string): Promise<Response> {
  if (!(await repo.getItemRow(itemId))) throw new HttpError(404, "not_found");
  const { results } = await repo.db.prepare("SELECT * FROM list_entries WHERE item_id = ? ORDER BY position").bind(itemId).all<EntryRow>();
  return json({ steps: await entryViews(repo, results) });
}

export async function postSteps(repo: Repo, req: Request, itemId: string): Promise<Response> {
  if (!(await repo.getItemRow(itemId))) throw new HttpError(404, "not_found");
  const texts = splitEntries(str((await readJson<{ text?: unknown }>(req)).text, "text", 4000));
  if (!texts.length) throw new HttpError(400, "empty_text");
  return json(await addEntries(repo, { item_id: itemId }, texts));
}

/** Tick, untick or reword one entry (list or step). */
export async function patchEntry(repo: Repo, req: Request, id: string): Promise<Response> {
  const row = await entryRow(repo, id);
  const b = await readJson<{ done?: unknown; text?: unknown }>(req);
  const iso = new Date().toISOString();
  if (b.done !== undefined) {
    if (typeof b.done !== "boolean") throw new HttpError(400, "bad_done");
    await repo.db.prepare("UPDATE list_entries SET done = ?, updated_at = ? WHERE id = ?").bind(b.done ? 1 : 0, iso, id).run();
  }
  if (b.text !== undefined) {
    const t = str(b.text, "text", MAX_ENTRY).trim();
    if (!t) throw new HttpError(400, "empty_text");
    await repo.db.prepare("UPDATE list_entries SET text_enc = ?, updated_at = ? WHERE id = ?").bind(await repo.cipher.encrypt(t, entryAad(id)), iso, id).run();
  }
  if (row.list_id) await repo.db.prepare("UPDATE lists SET updated_at = ? WHERE id = ?").bind(iso, row.list_id).run();
  const fresh = (await repo.db.prepare("SELECT * FROM list_entries WHERE id = ?").bind(id).first<EntryRow>())!;
  return json({ entry: (await entryViews(repo, [fresh]))[0] });
}

export async function deleteEntry(repo: Repo, id: string): Promise<Response> {
  await entryRow(repo, id);
  const r = await repo.db.prepare("DELETE FROM list_entries WHERE id = ?").bind(id).run();
  if (!r.meta.changes) throw new HttpError(404, "not_found");
  return json({ ok: true });
}

/** "Clear ticked": after the shop, the list starts over with what is still needed. */
export async function clearDone(repo: Repo, listId: string): Promise<Response> {
  await listRow(repo, listId);
  const r = await repo.db.prepare("DELETE FROM list_entries WHERE list_id = ? AND done = 1").bind(listId).run();
  return json({ removed: r.meta.changes ?? 0 });
}

/** Lists with their open entries, short, for the chat's context ("what's on my grocery list?"). */
export async function listsForContext(repo: Repo, maxEntries = 40): Promise<{ name: string; to_get_or_do: string[]; more: number }[]> {
  const lists = await allLists(repo);
  if (!lists.length) return [];
  const { results } = await repo.db.prepare("SELECT * FROM list_entries WHERE list_id IS NOT NULL AND done = 0 ORDER BY position LIMIT 400").all<EntryRow>();
  let budget = maxEntries;
  return Promise.all(
    lists.map(async (l) => {
      const mine = results.filter((e) => e.list_id === l.id);
      const take = Math.max(0, Math.min(mine.length, budget));
      budget -= take;
      return { name: l.name, to_get_or_do: (await entryViews(repo, mine.slice(0, take))).map((e) => e.text), more: mine.length - take };
    }),
  );
}
