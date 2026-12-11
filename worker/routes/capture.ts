import { answerQuestion, embed, giveAdvice, parseNote, type AnswerItem } from "../ai";
import { category } from "../core/categories";
import { classifyDomain, stricterDomain } from "../core/domain";
import { cleanRelation, isSelfMention, matchPerson, normalizeMention, type Person, type PersonMention } from "../core/people";
import { buildRecallQuery } from "../core/recall";
import { firstWindow } from "../core/recurring";
import { pinMonthDay, recurrenceToRule } from "../core/rrule";
import { DISCLAIMERS, PARSER_VERSION, type CaptureOut, type ParseOutput, type RecallOut } from "../core/schema";
import { fallbackRecall, looksLikeQuestion } from "../core/question";
import { matchThing, thingTokens } from "../core/things";
import { civilOf, civilToIso, resolveTimeRef, type ResolvedWindow } from "../core/time";
import { logModelError } from "../lib/usage";
import { addFactSmart, applyCategory, linkThing, resolveThing, syncItemTriggers, things, updateThingAttrs } from "../engine";
import { getSetting } from "../lib/settings";
import { HttpError, json, readJson, str } from "../lib/http";
import { ulid } from "../lib/ulid";
import type { ItemRow, Repo } from "../repo";
import { searchVectors, storeVector } from "../vectors";
import { moveItem } from "./items";
import { whenText } from "../brief";

const MAX_NOTE = 2000;
const MAX_QUEUE_AGE_MS = 14 * 86400_000;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * When the note was written. A note queued offline is sent later with the time it was typed, so "tomorrow" means the
 * day after it was written, not the day after it reached the server. Bounded: never in the future (beyond clock skew)
 * and never older than 14 days, so a wrong phone clock cannot place notes anywhere.
 */
export function captureTime(raw: unknown, serverNow: Date): Date {
  if (typeof raw !== "string" || raw.length > 40) return serverNow;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return serverNow;
  if (t > serverNow.getTime() + MAX_CLOCK_SKEW_MS) return serverNow;
  return new Date(Math.max(t, serverNow.getTime() - MAX_QUEUE_AGE_MS));
}

export interface GapQuestion {
  subject_type: "person" | "me";
  subject_id: string | null;
  subject_name: string;
  key: string;
  question: string;
}

/**
 * A person typed into a form ("Emma", "wife", "Aunt Lisa"): the existing match, or a new person.
 * Returns null for "me" or an empty name. Typed names keep their casing; relation words become the relation.
 */
export async function personFromTypedName(repo: Repo, typed: string): Promise<Person | null> {
  const raw = typed.trim().slice(0, 80);
  if (!raw) return null;
  const m = { mention: raw, relation: null };
  if (isSelfMention(m)) return null;
  const people = await repo.people();
  const found = matchPerson(people, m);
  if (found) return found;
  const relation = cleanRelation(raw);
  const name = relation !== "other" ? raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase() : raw;
  return repo.createPerson(name, relation, relation !== "other" ? [normalizeMention(raw)] : []);
}

async function resolveMention(
  repo: Repo,
  people: Person[],
  m: PersonMention | null,
  create: boolean,
): Promise<Person | null> {
  if (!m || !m.mention.trim()) return null;
  if (isSelfMention(m)) return null; // the user is implied when no person is set
  const found = matchPerson(people, m);
  if (found || !create) return found;
  // Unknown person: create them so the next mention links. The user can rename or merge later.
  const mention = normalizeMention(m.mention);
  const relation = cleanRelation(m.relation ?? mention);
  const name = mention.charAt(0).toUpperCase() + mention.slice(1);
  const p = await repo.createPerson(name.slice(0, 80), relation, [mention]);
  people.push(p);
  return p;
}

export interface CaptureOptions {
  /** From a capture-only token (iOS Shortcut): questions are saved as notes, never answered. */
  captureOnly?: boolean;
  /**
   * From the conversation: the assistant already decided this is something to save, so it is never answered as a
   * question. Unlike captureOnly, it may still add to a matching open item.
   */
  saveOnly?: boolean;
  /**
   * Only add: never change an existing open item. For saves the user confirmed after the assistant read text written
   * by other people (calendar events): the card says "Save: ...", so that is all the tap may do.
   */
  addOnly?: boolean;
}

export async function handleCapture(repo: Repo, req: Request, tz: string, opts: CaptureOptions = {}): Promise<Response> {
  const body = await readJson<{ text?: unknown; source?: unknown; client_id?: unknown; captured_at?: unknown }>(req);
  const text = str(body.text, "text", MAX_NOTE).trim();
  if (!text) throw new HttpError(400, "empty");
  const source = body.source === "voice" ? "voice" : "text";
  const clientId = body.client_id == null ? null : str(body.client_id, "client_id", 64);
  return json(await captureNote(repo, { text, source, clientId, capturedAt: body.captured_at }, tz, opts));
}

export interface NoteInput {
  text: string;
  source: "text" | "voice";
  clientId: string | null;
  capturedAt?: unknown;
}

// The capture pipeline without HTTP: the capture box, the Shortcut and the conversation's save_note all come here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function captureNote(repo: Repo, { text, source, clientId, capturedAt }: NoteInput, tz: string, opts: CaptureOptions = {}): Promise<Record<string, any>> {
  if (clientId) {
    const dup = await duplicateOf(repo, clientId);
    if (dup) return dup;
  }

  const now = captureTime(capturedAt, new Date());
  const people = await repo.people();
  const factKeys = await repo.activeFactKeys();
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name ?? "me";
  let out: ParseOutput | null = null;
  let model: string | null = repo.env.PARSE_MODEL;
  let aiError: string | null = null;
  // One embedding, used twice: to find open items this note may be about, and to store the note for search.
  let vec: Float32Array | null = null;
  try {
    vec = await embed(repo.env, text);
  } catch (e) {
    console.warn("embed failed", e instanceof Error ? e.message : e);
  }
  // A capture-only key (Shortcuts) may only add, never change an existing item.
  const related = opts.captureOnly || opts.addOnly ? [] : await relatedOpenItems(repo, text, vec);
  const refs = new Map(related.map((r, i) => [String(i + 1), r]));
  try {
    ({ out, model } = await parseNote(repo.env, text, {
      now,
      tz,
      people: people.map((p) => ({ name: p.name, aliases: p.aliases, relation: p.relation })),
      knownFacts: factKeys.map((f) => ({ subject: f.subject_type === "me" ? "me" : nameOf(f.subject_id), key: f.key })),
      openItems: related.map((r, i) => ({ ref: String(i + 1), title: r.title, when: whenText(r.row, tz), for: nameOf(r.row.for_person_id) === "me" ? null : nameOf(r.row.for_person_id) })),
    }));
  } catch (e) {
    // Never lose a capture because the model is down: keep the raw note and let the user fix it.
    console.error("parse failed", e instanceof Error ? e.message : e);
    aiError = await logModelError(repo.db, "parse", e);
    model = null;
  }

  if (!aiError && out && out.intent === "capture" && !out.capture && !opts.captureOnly && !opts.saveOnly) aiError = "The model returned no capture.";
  if (!aiError && !out && model) aiError = "The model declined to read this note.";

  if ((opts.captureOnly || opts.saveOnly) && out && out.intent !== "capture") {
    // A token may only add. A question ("what did my wife ask me?") is kept as a note instead of being answered,
    // so a leaked token can never read anything back. From the conversation, the assistant already chose to save.
    out = { ...out, intent: "capture", recall: null, capture: null };
  }
  if (out?.intent === "recall" && out.recall) {
    return { type: "answer", ...(await recall(repo, text, out.recall, people, now, tz)) };
  }
  if (out?.intent === "advice") {
    return { type: "answer", ...(await advise(repo, text, people, now, tz)) };
  }
  // The parser failed or gave nothing usable, and the note reads like a question: answer it from the open list
  // rather than saving "What have I got to do today" as a to-do. Nothing is saved.
  if (!opts.captureOnly && !opts.saveOnly && !out?.capture && looksLikeQuestion(text)) {
    const ans = await recall(repo, text, fallbackRecall(text), people, now, tz);
    return { type: "answer", ...ans, ai_error: ("ai_error" in ans && ans.ai_error) || aiError };
  }

  const cap: CaptureOut = out?.capture ?? {
    // Model refused or returned nothing usable: keep the note as-is, flagged for a fix.
    kind: "note",
    title: text.slice(0, 80),
    details: text.length > 80 ? text : null,
    for_person: null,
    requested_by: null,
    when: { type: "none", date: null, end_date: null, unit: null, offset: null, weekday: null, time: null },
    place_hint: null,
    confidence: 0,
    subtype: "none",
    attrs: [],
    thing: null,
    recurrence: null,
    facts: [],
    missing: [],
    update: null,
    update_done: false,
    update_moves: false,
    also: [],
  };

  const captureId = ulid();
  const iso = now.toISOString();
  const confidence = Math.max(0, Math.min(1, Number(cap.confidence) || 0));
  try {
    await repo.db
      .prepare(
        "INSERT INTO captures (id, created_at, source, raw_text_enc, transcript_enc, client_id, parse_enc, parser_version, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        captureId,
        iso,
        source,
        await repo.cipher.encrypt(text, `captures:${captureId}:raw_text`),
        null,
        clientId,
        out ? await repo.cipher.encrypt(JSON.stringify(out), `captures:${captureId}:parse`) : null,
        PARSER_VERSION,
        model,
      )
      .run();
  } catch (e) {
    // The same note sent twice at once (a retry racing the first try): the other request won the unique client_id.
    const dup = clientId ? await duplicateOf(repo, clientId) : null;
    if (dup) return dup;
    throw e;
  }

  // The note is about an open item that was offered to the model: add it to that item instead of making a new one.
  // The client shows "Updated" with "Make it a new item instead" and "Undo" (revertUpdate).
  const target = cap.update ? refs.get(cap.update) : undefined;
  const updated = target ? await applyUpdate(repo, target.row, captureId, text, cap.update_done, now, tz) : null;
  // "The dentist moved to Friday at 3": the item takes the new time too, not just the note. Undo (revertUpdate) puts
  // the old time back with the rest.
  let moved: string | null = null;
  if (updated && !updated.done && cap.update_moves) {
    const win = resolveTimeRef(cap.when, now, tz);
    if (win && win.end.getTime() > now.getTime()) {
      const row = await repo.getItemRow(target!.row.id);
      if (row) {
        await moveItem(repo, row, win, tz, now);
        moved = movedText(win, tz);
      }
    }
  }
  const thing = cap.thing?.name ? await resolveThing(repo, await things(repo), cap.thing.name, cap.thing.kind) : null;
  const itemId = updated ? target!.row.id : await insertItem(repo, { captureId, cap, text, now, tz, people, thing });

  // Told facts: about a person, the user, or the thing ("spare key is in the blue drawer"). Each new fact and the ones
  // it replaced are returned (ids only), so an undo from the conversation can put the old values back.
  const factChanges: { id: string; prev: string[] }[] = [];
  const addFact = async (f: Parameters<typeof addFactSmart>[1]) => {
    const { results: prev } = await repo.db
      .prepare("SELECT id FROM facts WHERE subject_type = ? AND subject_id IS ? AND key = ? AND active = 1")
      .bind(f.subjectType, f.subjectId, f.key)
      .all<{ id: string }>();
    factChanges.push({ id: await addFactSmart(repo, f, tz), prev: prev.map((p) => p.id) });
  };
  for (const f of cap.facts.slice(0, 6)) {
    const key = f.key.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 60);
    if (!key || !f.value) continue;
    const value = f.value.slice(0, 500);
    if (f.about_thing && thing) {
      await addFact({ subjectType: "thing", subjectId: thing.id, key, value, source: "told" });
      if (["location", "size", "model", "filter_size"].includes(key)) await updateThingAttrs(repo, thing.id, { [key]: value });
      continue;
    }
    const subj = f.subject ? await resolveMention(repo, people, f.subject, true) : null;
    await addFact({ subjectType: subj ? "person" : "me", subjectId: subj?.id ?? null, key, value, source: "told" });
  }

  // Ask once: the first missing fact the profile really lacks.
  const knownKeys = new Set((await repo.activeFactKeys()).map((f) => `${f.subject_type}:${f.subject_id ?? ""}:${f.key}`));
  let question: GapQuestion | null = null;
  for (const m of cap.missing) {
    const subj = m.subject ? await resolveMention(repo, people, m.subject, false) : null;
    const key = m.key.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 60);
    const type = subj ? "person" : "me";
    if (!key || knownKeys.has(`${type}:${subj?.id ?? ""}:${key}`)) continue;
    question = { subject_type: type, subject_id: subj?.id ?? null, subject_name: subj?.name ?? "you", key, question: m.question.slice(0, 200) };
    break;
  }

  // More to-dos in the same note: each becomes its own item, with its own capture row (same text) so search finds it;
  // the cron embeds those within minutes.
  const alsoItems: string[] = [];
  for (const a of (cap.also ?? []).slice(0, 5)) {
    const extraCapture = ulid();
    const extraItem = ulid();
    const w = resolveTimeRef(a.when, now, tz);
    const f = await resolveMention(repo, people, a.for_person, true);
    const r = await resolveMention(repo, people, a.requested_by, true);
    await repo.db.batch([
      repo.db
        .prepare("INSERT INTO captures (id, created_at, source, raw_text_enc, transcript_enc, client_id, parse_enc, parser_version, model) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)")
        .bind(extraCapture, iso, source, await repo.cipher.encrypt(text, `captures:${extraCapture}:raw_text`), PARSER_VERSION, model),
      repo.db
        .prepare(
          `INSERT INTO items (id, capture_id, kind, title_enc, for_person_id, requested_by_person_id, window_start, window_end, due_at, status, place_hint, confidence, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        )
        .bind(
          extraItem,
          extraCapture,
          a.kind,
          await repo.cipher.encrypt(a.title.slice(0, 200), `items:${extraItem}:title`),
          f?.id ?? null,
          r?.id ?? null,
          w ? w.start.toISOString() : null,
          w ? w.end.toISOString() : null,
          w?.dueAt ? w.dueAt.toISOString() : null,
          a.place_hint?.slice(0, 100) ?? null,
          confidence,
          iso,
          iso,
        ),
    ]);
    alsoItems.push(extraItem);
  }

  // Embedding failures must not lose the capture (the cron embeds notes that have no vector).
  try {
    if (vec) await storeVector(repo.env, captureId, itemId, iso, vec);
  } catch (e) {
    console.warn("vector store failed", e instanceof Error ? e.message : e);
  }

  const row = (await repo.getItemRow(itemId))!;
  const extraRows = (await Promise.all(alsoItems.map((id) => repo.getItemRow(id)))).filter((x) => x !== null);
  return {
    type: "capture",
    item: (await repo.itemViews([row]))[0],
    also: await repo.itemViews(extraRows),
    question,
    ai_error: aiError,
    capture_id: captureId,
    updated: updated ? { ...updated, moved } : null,
    fact_changes: factChanges,
  };
}

/** While a chat turn this young has no reply yet, it is taken to be still running. */
export const CHAT_TURN_GRACE_MS = 2 * 60_000;

/**
 * A note the server already has under this client id, so a resend after a lost response changes nothing and costs
 * no model call. Three cases: it made an item; it was added to an existing item (no item carries its capture id, so
 * the update event names the item); or it was sent to the conversation first and the phone, not hearing back, now
 * sends it as a note. In that last case the conversation has it (or is still answering), so nothing is saved twice.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function duplicateOf(repo: Repo, clientId: string): Promise<Record<string, any> | null> {
  const cap = await repo.db.prepare("SELECT id FROM captures WHERE client_id = ?").bind(clientId).first<{ id: string }>();
  if (cap) {
    let row = await repo.db.prepare("SELECT * FROM items WHERE capture_id = ? ORDER BY id LIMIT 1").bind(cap.id).first<ItemRow>();
    if (!row) {
      const ev = await repo.db
        .prepare("SELECT item_id FROM events WHERE type IN ('update', 'update_undone') AND json_extract(payload_json, '$.capture_id') = ? LIMIT 1")
        .bind(cap.id)
        .first<{ item_id: string | null }>();
      if (ev?.item_id) row = await repo.getItemRow(ev.item_id);
    }
    return { type: "capture", item: row ? (await repo.itemViews([row]))[0] : null, question: null, duplicate: true, capture_id: cap.id };
  }
  const msg = await repo.db.prepare("SELECT id, created_at FROM chat_messages WHERE client_id = ?").bind(clientId).first<{ id: string; created_at: string }>();
  if (!msg) return null;
  const replied = await repo.db.prepare("SELECT 1 FROM chat_messages WHERE role = 'assistant' AND id > ? LIMIT 1").bind(msg.id).first();
  if (!replied && Date.now() - Date.parse(msg.created_at) >= CHAT_TURN_GRACE_MS) return null; // that turn died: save the note
  return { type: "capture", item: null, question: null, duplicate: true, in_chat: true };
}

const RELATED_MAX = 5;
const STOP = new Set("about after again also been before could from have just like made make need only over some than that them then they this told want were what when where which will with would your".split(" "));
const words = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9\u00c0-\u024f]+/).filter((w) => w.length >= 4 && !STOP.has(w)));

/**
 * Open items the note may be about, for the model to choose from (it may choose none): the nearest by meaning,
 * then titles sharing a word, so it still works when there is no embedding. At most RELATED_MAX.
 */
export async function relatedOpenItems(repo: Repo, text: string, vec: Float32Array | null): Promise<{ row: ItemRow; title: string }[]> {
  const ids: string[] = [];
  if (vec) {
    try {
      for (const h of await searchVectors(repo.env, vec, 12)) if (!ids.includes(h.itemId)) ids.push(h.itemId);
    } catch (e) {
      console.warn("related search failed", e instanceof Error ? e.message : e);
    }
  }
  const { results } = await repo.db.prepare("SELECT * FROM items WHERE status = 'open' ORDER BY updated_at DESC LIMIT 300").all<ItemRow>();
  const open = new Map(results.map((r) => [r.id, r]));
  const titled = await Promise.all(results.map(async (r) => ({ row: r, title: await repo.cipher.decrypt(r.title_enc, `items:${r.id}:title`) })));
  const byId = new Map(titled.map((t) => [t.row.id, t]));
  const w = words(text);
  const lexical = titled
    .map((t) => ({ t, n: [...words(t.title)].filter((x) => w.has(x)).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((x) => x.t.row.id);
  const picked: string[] = [];
  for (const id of [...ids, ...lexical]) {
    if (open.has(id) && !picked.includes(id)) picked.push(id);
    if (picked.length >= RELATED_MAX) break;
  }
  return picked.map((id) => byId.get(id)!);
}

const UPDATE_COLUMNS = ["status", "details_enc", "window_start", "window_end", "due_at", "snoozed_until", "reminded_start_at", "reminded_end_at"] as const;

/** "Fri, Dec 4, 3:00 PM", or "Fri, Dec 4" with no time: where a moved item now is, for the confirmation. */
export function movedText(win: ResolvedWindow, tz: string): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(win.dueAt ?? win.start);
  return win.dueAt ? `${day}, ${new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(win.dueAt)}` : day;
}

/** Adds the note to an existing item as a dated line, and closes it when the note says it is finished. */
async function applyUpdate(repo: Repo, row: ItemRow, captureId: string, text: string, done: boolean, now: Date, tz: string): Promise<{ item_id: string; done: boolean }> {
  const prev = Object.fromEntries(UPDATE_COLUMNS.map((c) => [c, (row as unknown as Record<string, string | null>)[c] ?? null]));
  const old = await repo.cipher.decryptNullable(row.details_enc, `items:${row.id}:details`);
  const line = `${civilToIso(civilOf(now, tz))}: ${text.trim().slice(0, 500)}`;
  // Keep the newest lines when the details get long.
  const details = (old ? `${old}\n${line}` : line).slice(-2000);
  // A recurring item is not closed by a progress note: "done" on it means this occurrence, which the list handles.
  const close = done && !row.recurrence;
  await repo.db
    .prepare("UPDATE items SET details_enc = ?, status = ?, updated_at = ? WHERE id = ?")
    .bind(await repo.cipher.encrypt(details, `items:${row.id}:details`), close ? "done" : row.status, now.toISOString(), row.id)
    .run();
  await repo.event("update", { itemId: row.id, payload: { capture_id: captureId, done: close, prev } });
  return { item_id: row.id, done: close };
}

interface NewItem {
  captureId: string;
  cap: CaptureOut;
  text: string;
  now: Date;
  tz: string;
  people: Person[];
  thing: Awaited<ReturnType<typeof resolveThing>> | null;
}

/** A new item from a parsed note, with its category, thing and triggers. */
async function insertItem(repo: Repo, { captureId, cap, text, now, tz, people, thing }: NewItem): Promise<string> {
  const forP = await resolveMention(repo, people, cap.for_person, true);
  const byP = await resolveMention(repo, people, cap.requested_by, true);
  let win = resolveTimeRef(cap.when, now, tz);
  const rrule = recurrenceToRule(cap.recurrence);
  // A repeating item with no date starts at its next occurrence ("change the AC filter every 3 months").
  const first = rrule && !win ? firstWindow(rrule, now, tz) : null;
  if (first) win = { startDate: "", endDate: "", start: new Date(first.window_start!), end: new Date(first.window_end!), dueAt: null };
  if (rrule && win && !win.dueAt && cap.when.time) {
    // "every morning at 8": keep the time on the first occurrence.
    const r = resolveTimeRef({ type: "date", date: civilToIso(civilOf(win.start, tz)), time: cap.when.time }, now, tz);
    if (r) win = r;
  }
  // "Rent on the 31st every month" stays on the 31st (see pinMonthDay). Only when the user gave the day.
  const rule = rrule && win && !first ? pinMonthDay(rrule, civilOf(win.start, tz)) : rrule;
  const itemId = ulid();
  const iso = now.toISOString();
  const confidence = Math.max(0, Math.min(1, Number(cap.confidence) || 0));
  const title = (cap.title || text).slice(0, 200);
  await repo.db
    .prepare(
      `INSERT INTO items (id, capture_id, kind, title_enc, details_enc, for_person_id, requested_by_person_id,
        window_start, window_end, due_at, status, place_hint, confidence, recurrence, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
    )
    .bind(
      itemId,
      captureId,
      cap.kind,
      await repo.cipher.encrypt(title, `items:${itemId}:title`),
      await repo.cipher.encryptNullable(cap.details?.slice(0, 2000) || null, `items:${itemId}:details`),
      forP?.id ?? null,
      byP?.id ?? null,
      win ? win.start.toISOString() : null,
      win ? win.end.toISOString() : null,
      win?.dueAt ? win.dueAt.toISOString() : null,
      cap.place_hint?.slice(0, 100) ?? null,
      confidence,
      rule,
      iso,
      iso,
    )
    .run();

  // Category: typed attributes, the thing it is about, triggers ("30 days before the warranty ends").
  const cat = category(cap.subtype === "none" ? null : cap.subtype);
  if (cat) {
    const currency = (await getSetting(repo.db, "currency")) ?? "USD";
    await applyCategory(repo, itemId, { subtype: cat.subtype, attrs: cap.attrs, thing: thing ? { name: thing.name, kind: thing.kind } : null, recurrence: rule }, tz, currency);
  }
  // A plain task or note about an owned object ("change the AC filter") is still linked to it.
  if (thing && !cat?.thing) await linkThing(repo, itemId, thing.id);
  return itemId;
}

const REVERT_WINDOW_MS = 30 * 60_000;

/**
 * Undo a note that was added to an existing item: the item goes back as it was. With asNew, the note then becomes
 * its own item from the same parse (no second model call).
 */
export async function revertUpdate(repo: Repo, req: Request, captureId: string, tz: string): Promise<Response> {
  const body = await readJson<{ as_new?: unknown }>(req);
  const now = new Date();
  const ev = await repo.db
    .prepare("SELECT id, item_id, payload_json FROM events WHERE type = 'update' AND json_extract(payload_json, '$.capture_id') = ? AND at >= ? LIMIT 1")
    .bind(captureId, new Date(now.getTime() - REVERT_WINDOW_MS).toISOString())
    .first<{ id: string; item_id: string; payload_json: string }>();
  if (!ev) throw new HttpError(409, "nothing_to_undo", "Too late to undo.");
  const prev = (JSON.parse(ev.payload_json) as { prev: Record<string, string | null> }).prev;
  await repo.db
    .prepare(`UPDATE items SET ${UPDATE_COLUMNS.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
    .bind(...UPDATE_COLUMNS.map((c) => prev[c] ?? null), now.toISOString(), ev.item_id)
    .run();
  await repo.db.prepare("UPDATE events SET type = 'update_undone' WHERE id = ?").bind(ev.id).run();
  // If the note had moved the item, its date is back: "prepare 7 days before" reminders follow it back too.
  const restored = await repo.getItemRow(ev.item_id);
  if (restored?.subtype) await syncItemTriggers(repo, restored, tz);
  let itemId = ev.item_id;
  if (body.as_new === true) {
    const c = await repo.db.prepare("SELECT raw_text_enc, parse_enc FROM captures WHERE id = ?").bind(captureId).first<{ raw_text_enc: string; parse_enc: string | null }>();
    if (!c) throw new HttpError(404, "not_found");
    const text = await repo.cipher.decrypt(c.raw_text_enc, `captures:${captureId}:raw_text`);
    const parsed = c.parse_enc ? (JSON.parse(await repo.cipher.decrypt(c.parse_enc, `captures:${captureId}:parse`)) as ParseOutput) : null;
    const cap: CaptureOut = parsed?.capture ?? {
      kind: "note", title: text.slice(0, 80), details: text.length > 80 ? text : null, for_person: null, requested_by: null,
      when: { type: "none", date: null, end_date: null, unit: null, offset: null, weekday: null, time: null }, place_hint: null, confidence: 0,
      subtype: "none", attrs: [], thing: null, recurrence: null, facts: [], missing: [], update: null, update_done: false, update_moves: false, also: [],
    };
    const thing = cap.thing?.name ? await resolveThing(repo, await things(repo), cap.thing.name, cap.thing.kind) : null;
    itemId = await insertItem(repo, { captureId, cap, text, now, tz, people: await repo.people(), thing });
    // Search now points the note at its own item.
    await repo.db.prepare("UPDATE capture_vectors SET item_id = ? WHERE capture_id = ?").bind(itemId, captureId).run();
    if (repo.env.VECTORIZE) {
      try {
        await storeVector(repo.env, captureId, itemId, now.toISOString(), await embed(repo.env, text));
      } catch (e) {
        console.warn("re-embed failed", e instanceof Error ? e.message : e);
      }
    }
  }
  const row = (await repo.getItemRow(itemId))!;
  return json({ item: (await repo.itemViews([row]))[0] });
}

export function toAnswerItems(views: Awaited<ReturnType<Repo["itemViews"]>>, tz: string): AnswerItem[] {
  const fmt = (iso: string | null) => (iso ? civilToIso(civilOf(new Date(iso), tz)) : null);
  return views.map((v) => ({
    id: v.id,
    title: v.title,
    details: v.details,
    kind: v.kind,
    status: v.status,
    subtype: v.subtype,
    attrs: v.attrs,
    status_line: v.status_line?.text ?? null,
    thing: v.thing?.name ?? null,
    captured: fmt(v.created_at)!,
    scheduled: v.due_at ? fmt(v.due_at) : v.window_start ? `${fmt(v.window_start)}..${fmt(new Date(new Date(v.window_end!).getTime() - 1).toISOString())}` : null,
    for_person: v.for_person?.name ?? null,
    requested_by: v.requested_by?.name ?? null,
  }));
}

/** People named in a question, by name, alias or a unique relation ("my wife", "Emma"). */
function peopleIn(question: string, people: Person[]): Person[] {
  const q = ` ${normalizeMention(question)} `;
  return people.filter((p) => {
    if (p.relation === "self") return false;
    const names = [p.name, ...p.aliases].map(normalizeMention).filter(Boolean);
    if (names.some((n) => q.includes(` ${n} `))) return true;
    return q.includes(` ${p.relation} `) && people.filter((x) => x.relation === p.relation).length === 1;
  });
}

export interface Because {
  ref: string;
  text: string;
}

/** On-demand advice, grounded in the profile (facts, people), the people asked about, and the closest notes. */
export async function advise(repo: Repo, question: string, people: Person[], now: Date, tz: string) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const { results } = await repo.db
    .prepare("SELECT id, subject_type, subject_id, key, value_enc, created_at FROM facts WHERE active = 1 AND subject_type != 'thing' ORDER BY created_at DESC LIMIT 150")
    .all<{ id: string; subject_type: string; subject_id: string | null; key: string; value_enc: string; created_at: string }>();
  const facts = await Promise.all(
    results.map(async (f) => ({
      id: f.id,
      about: f.subject_type === "me" ? "me" : (byId.get(f.subject_id ?? "")?.name ?? f.subject_type),
      key: f.key,
      value: await repo.cipher.decrypt(f.value_enc, `facts:${f.id}:value`),
      created_at: f.created_at,
    })),
  );
  // Focus: what Muninn holds about the people in the question (gift ideas, debts, events), newest first.
  const named = peopleIn(question, people);
  let focusRows: ItemRow[] = [];
  if (named.length) {
    const ids = named.map((p) => p.id);
    const ph = ids.map(() => "?").join(",");
    focusRows = (
      await repo.db
        .prepare(
          `SELECT * FROM items WHERE status = 'open' AND subtype IN ('gift_idea', 'debt', 'occasion', 'follow_up')
           AND (for_person_id IN (${ph}) OR requested_by_person_id IN (${ph})) ORDER BY created_at DESC LIMIT 15`,
        )
        .bind(...ids, ...ids)
        .all<ItemRow>()
    ).results;
  }
  let related: ItemRow[] = [];
  try {
    const hits = await searchVectors(repo.env, await embed(repo.env, question), 8);
    const ids = hits.map((h) => h.itemId).filter((id) => !focusRows.some((r) => r.id === id));
    if (ids.length) {
      related = (await repo.db.prepare(`SELECT * FROM items WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<ItemRow>()).results;
    }
  } catch (e) {
    console.warn("advice search failed", e instanceof Error ? e.message : e);
  }
  const views = await repo.itemViews([...focusRows, ...related]);
  const focusViews = views.slice(0, focusRows.length);
  const relatedViews = views.slice(focusRows.length);
  const self = people.find((p) => p.relation === "self");
  let adv: Awaited<ReturnType<typeof giveAdvice>> = null;
  let aiError: string | null = null;
  try {
    adv = await giveAdvice(repo.env, question, {
    today: civilToIso(civilOf(now, tz)),
    me: self?.name ?? "me",
    people: people.filter((p) => p.relation !== "self").map((p) => ({ name: p.name, relation: p.relation })),
    facts: facts.map(({ created_at: _c, ...f }) => f),
    related: toAnswerItems(relatedViews, tz),
    focus: toAnswerItems(focusViews, tz),
    });
  } catch (e) {
    aiError = await logModelError(repo.db, "advice", e);
  }
  if (!adv) return { answer: "I couldn't give advice on that one.", items: [], advice: true, because: [], disclaimer: null, ai_error: aiError };
  const cited = new Set(adv.cited_ids);
  const day = (iso: string) => civilToIso(civilOf(new Date(iso), tz));
  // "Because you told me X": built by code from the cited ids, so the user can spot a wrong memory.
  const because: Because[] = [
    ...facts.filter((f) => cited.has(f.id)).map((f) => ({ ref: f.id, text: `${f.about === "me" ? "Your" : `${f.about}'s`} ${f.key.replace(/_/g, " ")}: ${f.value} (told ${day(f.created_at)})` })),
    ...views.filter((v) => cited.has(v.id)).map((v) => ({ ref: v.id, text: `You noted "${v.title}" (${day(v.created_at)})` })),
  ];
  // The stricter of the model's label and a keyword check, added by code so it is always there.
  const domain = stricterDomain(adv.sensitive_domain, classifyDomain(question));
  return {
    answer: adv.answer,
    disclaimer: domain !== "none" ? DISCLAIMERS[domain] : null,
    because,
    items: views.filter((v) => cited.has(v.id)),
    advice: true,
  };
}

async function recall(repo: Repo, question: string, r: RecallOut, people: Person[], now: Date, tz: string) {
  const today = civilToIso(civilOf(now, tz));
  const unknown: string[] = [];
  const pick = async (m: PersonMention | null) => {
    if (!m || isSelfMention(m)) return null;
    const p = matchPerson(people, m);
    if (!p) unknown.push(m.mention);
    return p;
  };
  const byP = await pick(r.requested_by);
  const forP = await pick(r.for_person);
  if (unknown.length) {
    return { answer: `I don't know who "${unknown[0]}" is yet.`, items: [] };
  }

  let rows: ItemRow[] = [];
  if (r.mode === "filter") {
    const q = buildRecallQuery(
      { requestedById: byP?.id ?? null, forPersonId: forP?.id ?? null, created: r.created, scheduled: r.scheduled, status: r.status, kind: r.kind, subtype: r.subtype === "any" ? null : r.subtype },
      now,
      tz,
      20,
    );
    rows = (await repo.db.prepare(q.sql).bind(...q.params).all<ItemRow>()).results;
  } else {
    const created = resolveTimeRef(r.created, now, tz);
    let hits: Awaited<ReturnType<typeof searchVectors>> = [];
    try {
      hits = await searchVectors(
        repo.env,
        await embed(repo.env, r.topic || question),
        10,
        created ? { start: created.start.toISOString(), end: created.end.toISOString() } : null,
      );
    } catch (e) {
      // Search (embeddings) is down: say so, rather than failing the whole request.
      console.warn("recall search failed", e instanceof Error ? e.message : e);
      return { answer: "I couldn't search your notes just now. Try again in a moment.", items: [] };
    }
    if (hits.length) {
      const ids = hits.map((h) => h.itemId);
      const { results } = await repo.db
        .prepare(`SELECT * FROM items WHERE id IN (${ids.map(() => "?").join(",")})`)
        .bind(...ids)
        .all<ItemRow>();
      const order = new Map(ids.map((id, i) => [id, i]));
      rows = results.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    }
  }

  // Things: "where is the spare key", "what size is the furnace filter" answer from the thing's details and facts.
  const thingItems: AnswerItem[] = [];
  const topic = r.topic || question;
  if (thingTokens(topic).length) {
    const all = await things(repo);
    const t = matchThing(all, topic) ?? all.find((x) => thingTokens(topic).some((tok) => thingTokens(x.name).includes(tok) && tok.length > 3)) ?? null;
    if (t) {
      const { results: tf } = await repo.db
        .prepare("SELECT id, key, value_enc FROM facts WHERE subject_type = 'thing' AND subject_id = ? AND active = 1")
        .bind(t.id)
        .all<{ id: string; key: string; value_enc: string }>();
      const details = { ...t.attrs, ...Object.fromEntries(await Promise.all(tf.map(async (f) => [f.key, await repo.cipher.decrypt(f.value_enc, `facts:${f.id}:value`)]))) };
      thingItems.push({ id: t.id, title: t.name, details: JSON.stringify(details), kind: "thing", status: "open", captured: today, scheduled: null, for_person: null, requested_by: null });
    }
  }

  if (!rows.length && !thingItems.length) return { answer: "I have nothing on that.", items: [] };
  const views = await repo.itemViews(rows);
  const forModel = [...thingItems, ...toAnswerItems(views, tz)];
  let ans: Awaited<ReturnType<typeof answerQuestion>> = null;
  let aiError: string | null = null;
  try {
    ans = await answerQuestion(repo.env, question, forModel, today);
  } catch (e) {
    aiError = await logModelError(repo.db, "answer", e);
  }
  if (!ans) return { answer: "I couldn't answer that one. Here is what matched.", items: views, ai_error: aiError };
  const cited = new Set(ans.cited_ids);
  return { answer: ans.answer, items: views.filter((v) => cited.has(v.id)) };
}
