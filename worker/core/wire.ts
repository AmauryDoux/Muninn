// The JSON shape actually sent to the model for parsing, and its conversion to the internal ParseOutput.
//
// Why a separate wire shape: structured outputs reject a request whose schemas use more than 16
// union-typed parameters (every `.nullable()` becomes an anyOf) or more than 24 optional ones
// ("Schema is too complex", HTTP 400). The internal schema has ~40 nullable fields, so every parse
// failed and every note fell back to a plain item. The wire shape uses sentinels instead of null
// ("" for no text, "none" in enums, -1 for no number, [] for no list) and keeps only two unions:
// the top-level capture and recall objects. `toParseOutput` restores nulls for the rest of the code.
import { z } from "zod";
import { ALL_SUBTYPES, SUBTYPES } from "./categories";
import type { CaptureOut, ParseOutput, RecallOut } from "./schema";

const Mention = z.object({
  mention: z.string().describe('How the person was referred to, as written: "wife", "Emma". Empty string when nobody (or the user).'),
  relation: z
    .string()
    .describe("Relation to the user if known: self, wife, husband, partner, daughter, son, child, mother, father, sister, brother, friend, colleague, boss, neighbor, other. Empty if unknown."),
});

const TimeRef = z.object({
  type: z.enum(["none", "date", "range", "relative", "weekday"]),
  date: z.string().describe('YYYY-MM-DD for type=date (the day) or range (first day); "" otherwise.'),
  end_date: z.string().describe('YYYY-MM-DD, last day of a range (inclusive); "" otherwise.'),
  unit: z.enum(["none", "minute", "hour", "day", "week", "weekend", "month"]).describe("For type=relative; none otherwise."),
  offset: z.number().int().describe("type=relative: 0 this, 1 next, -1 last (days for unit=day, minutes or hours for those units). type=weekday: 0 the coming one, 1 the one after. 0 otherwise."),
  weekday: z.number().int().describe("type=weekday: 0=Sunday ... 6=Saturday. -1 otherwise."),
  time: z.string().describe('HH:MM 24h local time if one was given, else "".'),
});

const WireCapture = z.object({
  kind: z.enum(["task", "note", "fact", "event"]),
  title: z.string().describe("Short imperative or noun phrase, 2-8 words, e.g. 'Buy new sheets'."),
  details: z.string().describe('Anything worth keeping that is not in the title, else "".'),
  for_person: Mention.describe("Who the item is for or about, if not the user."),
  requested_by: Mention.describe("Who asked the user to do it, if someone did."),
  when: TimeRef.describe("When it should happen. type=none if no time was said."),
  place_hint: z.string().describe('Kind of place where it gets done, e.g. "pharmacy", else "".'),
  confidence: z.number().describe("0 to 1: how sure you are this reading is what the user meant."),
  // Subtypes are plain strings checked in toParseOutput: two copies of a 20-value enum were a large share of the
  // compiled grammar, and an unknown value simply means "none".
  subtype: z.string().describe("The category when one fits, exactly as named in the subtype list, else none."),
  attrs: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .describe("Attributes for the subtype, keys from the subtype list only. Dates as YYYY-MM-DD, money as '40 USD'. Often empty."),
  thing_name: z.string().describe('The owned object the note is about ("TV", "car", "spare car key"), else "".'),
  thing_kind: z.string().describe('vehicle, appliance, key, document, device, furniture, other; "" when no thing.'),
  repeat: z.enum(["none", "daily", "weekly", "monthly", "yearly"]).describe("Only when the user says it repeats."),
  repeat_interval: z.number().int().describe("Every N units, 1 by default."),
  repeat_months: z.array(z.number().int()).describe("Months 1-12 for yearly chores, e.g. [10] for every October. Often empty."),
  repeat_weekdays: z.array(z.number().int()).describe("0=Sunday..6=Saturday, weekly only. Often empty."),
  facts: z
    .array(
      z.object({
        subject: Mention.describe('Who the fact is about; mention "" when it is about the user or the thing.'),
        about_thing: z.boolean().describe("True when the fact is about the thing above (its location, size, model)."),
        key: z.string().describe("snake_case, e.g. bed_size, shoe_size, allergies, teacher, likes, birthday, location, filter_size."),
        value: z.string().describe("For date keys (birthday, anniversary, passport_expiry, last_tetanus, ...): YYYY-MM-DD, or --MM-DD when the year is unknown."),
      }),
    )
    .describe("Durable facts stated in the text. Often empty."),
  missing: z
    .array(
      z.object({
        who: z.string().describe('Who the fact is about, as written ("wife", "Emma"); "" for the user.'),
        key: z.string().describe("snake_case fact key that would be needed to do the task well."),
        question: z.string().describe("One short question to ask the user."),
      }),
    )
    .describe("At most 2 facts that the task needs and the text does not give."),
  // Plain string and boolean, no enum or object: keeps the compiled grammar small.
  update: z.string().describe('Ref of the open item this note is about, from the open items list, when the note reports progress on it or finishes it; else "".'),
  update_done: z.boolean().describe("True only when the note says that open item is finished."),
  update_moves: z.boolean().describe("True only when the note says that open item now happens on another day or time (moved, rescheduled, pushed to a named day); when then holds the new time."),
  // Kept deliberately small: the full per-item shape (people, TimeRef, place) pushed the request past the
  // API's compiled-grammar size limit and every parse failed. Extra items carry a title, a name and a resolved date.
  also: z
    .array(
      z.object({
        title: z.string().describe("Short imperative, 2-8 words; keep a person's name in it ('Call mom')."),
        who: z.string().describe('Who it is for or about, as written ("mom", "Emma"), else "".'),
        date: z.string().describe('YYYY-MM-DD when a day was said (resolve "tomorrow", "Friday" from today), else "".'),
        time: z.string().describe('HH:MM 24h if a time was said, else "".'),
      }),
    )
    .describe("Other separate to-dos in the same note, beyond the main one above: 'buy milk, call mom tomorrow and book the dentist' = main 'Buy milk', also ['Call mom' tomorrow, 'Book the dentist']. At most 5. Empty for a single item."),
});

const WireRecall = z.object({
  mode: z.enum(["filter", "semantic"]).describe("filter: who/when/status questions. semantic: topic questions."),
  // Names only (no relation object): a lookup matches "wife" against relations anyway, and each Mention object
  // adds to the compiled grammar.
  requested_by: z.string().describe('Who asked the user, as written ("wife", "Emma"), else "".'),
  for_person: z.string().describe('Who the items are for, as written, else "".'),
  created: TimeRef.describe("When the item was captured ('2 weeks ago' is relative week -2). type=none if not asked."),
  scheduled: TimeRef.describe("When the item is due/scheduled. type=none if not asked."),
  status: z.enum(["open", "done", "dropped", "any"]),
  kind: z.enum(["task", "note", "fact", "event", "any"]),
  // A plain string, not a second copy of the subtype enum: enums grow the compiled grammar. Checked in toParseOutput.
  subtype: z.string().describe("Category asked about, from the subtype list ('who owes me money' = debt), else any."),
  topic: z.string().describe('The subject being asked about, for semantic search, e.g. "my car", else "".'),
});

// Two strict schemas, two calls only for questions. One schema holding both capture and recall hit the API's
// compiled-grammar limit twice ("The compiled grammar is too large"), and the limit is not published, so the
// capture schema no longer carries the recall object at all. Recall questions pay one extra small call.
const Intent = z
  .enum(["capture", "recall", "advice"])
  .describe("capture: the user tells something to remember or do. recall: the user asks what they captured. advice: the user asks for a suggestion, recommendation or how-to.");

/** First call, every note: the intent, and the capture when it is one. */
export const WireCaptureParseSchema = z.object({ intent: Intent, capture: WireCapture.nullable() });
/** Second call, only when the first said recall. */
export const WireRecallSchema = z.object({ recall: WireRecall });
/**
 * Last resort when the API refuses the capture schema itself (400 "compiled grammar is too large" or "too complex"):
 * a tiny schema that cannot come near those limits, so a note still gets a title, a kind and a date instead of
 * being saved raw. Questions still go on to the recall call.
 */
export const WireLiteSchema = z.object({
  intent: Intent,
  kind: z.enum(["task", "note", "event"]),
  title: z.string().describe("Short imperative or noun phrase, 2-8 words."),
  date: z.string().describe('YYYY-MM-DD when a day was said (resolve "tomorrow", "Friday" from today), else "".'),
  time: z.string().describe('HH:MM 24h if a time was said, else "".'),
});
/** Every schema sent for parsing, for the size test and `npm run check:ai`. */
export const PARSE_SCHEMAS = { parse_capture: WireCaptureParseSchema, parse_recall: WireRecallSchema, parse_lite: WireLiteSchema } as const;

export function liteCapture(w: z.infer<typeof WireLiteSchema>): CaptureOut {
  return {
    kind: w.kind, title: w.title.trim(), details: null, for_person: null, requested_by: null, when: alsoWhen(w.date, w.time), place_hint: null,
    confidence: 0.5, subtype: "none", attrs: [], thing: null, recurrence: null, facts: [], missing: [], update: null, update_done: false, update_moves: false, also: [],
  };
}

export type WireParse = {
  intent: z.infer<typeof Intent>;
  capture: z.infer<typeof WireCapture> | null;
  recall: z.infer<typeof WireRecall> | null;
};

type WMention = z.infer<typeof Mention>;
type WTime = z.infer<typeof TimeRef>;

const str = (s: string | undefined | null) => {
  const t = (s ?? "").trim();
  return t && t.toLowerCase() !== "null" && t.toLowerCase() !== "none" ? t : null;
};
const mention = (m: WMention | undefined | null) => (m && str(m.mention) ? { mention: str(m.mention)!, relation: str(m.relation) } : null);
const name = (s: string) => (str(s) ? { mention: str(s)!, relation: null } : null);
const time = (t: WTime): CaptureOut["when"] => ({
  type: t.type,
  date: str(t.date),
  end_date: str(t.end_date),
  unit: t.unit === "none" ? null : t.unit,
  offset: t.type === "relative" || t.type === "weekday" ? t.offset : null,
  weekday: t.type === "weekday" && t.weekday >= 0 && t.weekday <= 6 ? t.weekday : null,
  time: str(t.time),
});

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^\d{2}:\d{2}$/;
const alsoWhen = (date: string, at: string): CaptureOut["when"] => {
  const d = ISO_DAY.test(date.trim()) ? date.trim() : null;
  const t = HHMM.test(at.trim()) ? at.trim() : null;
  if (d) return { type: "date", date: d, end_date: null, unit: null, offset: null, weekday: null, time: t };
  if (t) return { type: "relative", date: null, end_date: null, unit: "day", offset: 0, weekday: null, time: t };
  return { type: "none", date: null, end_date: null, unit: null, offset: null, weekday: null, time: null };
};

export function toParseOutput(w: WireParse): ParseOutput {
  const c = w.capture;
  const capture: CaptureOut | null = c
    ? {
        kind: c.kind,
        title: c.title,
        details: str(c.details),
        for_person: mention(c.for_person),
        requested_by: mention(c.requested_by),
        when: time(c.when),
        place_hint: str(c.place_hint),
        confidence: c.confidence,
        subtype: (SUBTYPES as readonly string[]).includes(c.subtype.trim()) ? (c.subtype.trim() as CaptureOut["subtype"]) : "none",
        attrs: c.attrs,
        thing: str(c.thing_name) ? { name: str(c.thing_name)!, kind: str(c.thing_kind) ?? "other" } : null,
        recurrence:
          c.repeat === "none"
            ? null
            : {
                freq: c.repeat,
                interval: c.repeat_interval > 1 ? c.repeat_interval : null,
                by_month: c.repeat_months.length ? c.repeat_months : null,
                by_weekday: c.repeat_weekdays.length ? c.repeat_weekdays : null,
              },
        facts: c.facts.map((f) => ({ subject: f.about_thing ? null : mention(f.subject), about_thing: f.about_thing, key: f.key, value: f.value })),
        missing: c.missing.map((m) => ({ subject: name(m.who), key: m.key, question: m.question })),
        update: str(c.update),
        update_done: !!c.update_done && !!str(c.update),
        update_moves: !!c.update_moves && !!str(c.update) && !c.update_done,
        also: (c.also ?? [])
          .filter((a) => str(a.title))
          .slice(0, 5)
          .map((a) => ({ kind: "task" as const, title: a.title.trim(), for_person: name(a.who), requested_by: null, when: alsoWhen(a.date, a.time), place_hint: null })),
      }
    : null;
  const r = w.recall;
  const recall: RecallOut | null = r
    ? {
        mode: r.mode,
        requested_by: name(r.requested_by),
        for_person: name(r.for_person),
        created: time(r.created),
        scheduled: time(r.scheduled),
        status: r.status,
        kind: r.kind,
        subtype: (ALL_SUBTYPES as readonly string[]).includes(r.subtype) ? r.subtype : "any",
        topic: str(r.topic),
      }
    : null;
  return { intent: w.intent, capture, recall };
}

/** Structured-output limits per request (Anthropic docs): unions and optional params across all strict schemas. */
export const SCHEMA_LIMITS = { unions: 16, optional: 24 } as const;

/** Counts union-typed and optional parameters in a JSON schema, the way the API's limits count them. */
export function schemaComplexity(schema: unknown): { unions: number; optional: number } {
  let unions = 0;
  let optional = 0;
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object") return;
    const o = n as Record<string, unknown>;
    if (Array.isArray(o.anyOf) || Array.isArray(o.oneOf) || Array.isArray(o.type)) unions++;
    if (o.properties && typeof o.properties === "object") {
      const req = new Set(Array.isArray(o.required) ? (o.required as string[]) : []);
      optional += Object.keys(o.properties).filter((k) => !req.has(k)).length;
    }
    Object.values(o).forEach(walk);
  };
  walk(schema);
  return { unions, optional };
}

/**
 * Rough size of the grammar the API compiles from a schema: $refs expanded (the compiler inlines them),
 * descriptions left out. Only a proxy: the API's own limit is not published and this measure did not predict it
 * (a smaller schema by this measure failed). `npm run check:ai` sends the real schemas to the API before a deploy.
 */
export const GRAMMAR_BUDGET = { chars: 3000, enumValues: 40, objects: 11 } as const;

export function grammarSize(schema: unknown): { chars: number; enumValues: number; objects: number } {
  const root = schema as Record<string, unknown>;
  const defs = (root.$defs ?? root.definitions ?? {}) as Record<string, unknown>;
  let enumValues = 0;
  let objects = 0;
  const expand = (n: unknown, depth: number): unknown => {
    if (depth > 20) throw new Error("schema nesting too deep");
    if (Array.isArray(n)) return n.map((x) => expand(x, depth + 1));
    if (!n || typeof n !== "object") return n;
    const o = n as Record<string, unknown>;
    if (typeof o.$ref === "string") return expand(defs[o.$ref.split("/").pop()!], depth + 1);
    if (Array.isArray(o.enum)) enumValues += o.enum.length;
    if (o.properties && typeof o.properties === "object") objects++;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) if (k !== "description" && k !== "$defs" && k !== "definitions") out[k] = expand(v, depth + 1);
    return out;
  };
  return { chars: JSON.stringify(expand(root, 0)).length, enumValues, objects };
}
