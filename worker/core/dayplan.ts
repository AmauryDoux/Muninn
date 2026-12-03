// A plan for one day: fixed things (calendar events, items at a set time) first, then the flexible ones (overdue,
// due that day, an errand run per kind of store, a few anytime tasks) placed into the free time between them.
// Pure: times are minutes after local midnight, the caller turns dates into minutes. No model call, so the plan is
// the same every time it is asked for and costs nothing.
import { normPlace } from "./patterns";

export interface PlanTask {
  id: string;
  title: string;
  place: string | null;
  /** Expected minutes; 30 when not known. */
  minutes?: number;
  for?: string | null;
}

export interface PlanInput {
  date: string;
  /** Minutes after midnight when the plan is for today (nothing is placed before now), else null. */
  now: number | null;
  /** The planned part of the day, from the user's start hour to the evening. */
  dayStart: number;
  dayEnd: number;
  /** Timed events from linked calendars, clipped to this day. Titles are written by other people. */
  events: { id: string; title: string; start: number; end: number; location: string | null }[];
  allDay: { id: string; title: string }[];
  /** The user's own items with a clock time on this day. */
  timed: { id: string; title: string; at: number; minutes?: number; done?: boolean }[];
  moments: { kind: "holiday" | "date"; title: string; ref: string | null }[];
  overdue: PlanTask[];
  due: PlanTask[];
  anytime: PlanTask[];
  /** Open tasks with a place that can be done on this day (no date, or due by it). */
  errands: PlanTask[];
  suggestions: { id: string; title: string; steps: { when: string; text: string }[] }[];
  /** The forecast for the day (°C), when the user turned on weather and the forecast covers it. */
  weather?: { tmin: number; tmax: number; rain: number | null } | null;
  /** Sundays: 20 minutes for the weekly review in the evening. */
  review?: boolean;
}

export type Block =
  | { kind: "event"; start: number; end: number; title: string; ref: string; location: string | null }
  | { kind: "item"; start: number; end: number; title: string; ref: string; done: boolean }
  | { kind: "task"; start: number; end: number; title: string; ref: string; why: "overdue" | "due" | "anytime"; for: string | null }
  | { kind: "errands"; start: number; end: number; place: string; title: string; stops: { id: string; title: string }[] }
  | { kind: "review"; start: number; end: number; title: string };

export interface DayPlan {
  date: string;
  start: number;
  end: number;
  blocks: Block[];
  allDay: { id: string; title: string }[];
  moments: PlanInput["moments"];
  suggestions: PlanInput["suggestions"];
  weather: { tmin: number; tmax: number; rain: number | null } | null;
  /** Flexible things that did not fit, most important first. */
  later: { id: string; title: string; why: "overdue" | "due" | "anytime" | "errand" }[];
  /** Free minutes left between blocks inside the planned window. */
  free: number;
  /** The longest free stretch left, or null. */
  longestFree: { start: number; end: number } | null;
}

export const TASK_MINUTES = 30;
export const STOP_MINUTES = 15;
export const TRAVEL_MINUTES = 15;
export const MAX_ERRAND_MINUTES = 90;
export const MAX_ANYTIME = 3;
export const REVIEW_MINUTES = 20;
export const REVIEW_FROM = 17 * 60;

const QUICK = /\b(call|phone|text|email|e-mail|message|reply|pay|book|schedule|order|renew|sign|send|cancel|confirm|rsvp)\b/;
const LONG = /\b(clean|wash|mow|rake|organi[sz]e|declutter|fix|repair|assemble|install|paint|cook|bake|meal prep|workout|gym|study|practice|laundry)\b/;

/** How long a task usually takes, by kind and wording: calls and bookings are quick, chores and workouts long. */
export function estimateMinutes(title: string, subtype: string | null): number {
  if (subtype === "appointment" || subtype === "occasion") return 60;
  if (subtype === "study_session") return 60;
  const t = title.toLowerCase();
  if (QUICK.test(t)) return 15;
  if (LONG.test(t)) return 60;
  return TASK_MINUTES;
}
/** Errand runs only when shops are usually open. */
export const SHOPS_OPEN = 9 * 60;
export const SHOPS_CLOSE = 20 * 60;
const GRID = 15;
const DAY = 24 * 60;

const up = (m: number) => Math.ceil(m / GRID) * GRID;
const clamp = (m: number) => Math.max(0, Math.min(DAY, m));

interface Gap {
  start: number;
  end: number;
}

/** Free stretches of [from, to) once the busy intervals are taken out, starts rounded up to the 15 minute grid. */
export function freeGaps(from: number, to: number, busy: { start: number; end: number }[]): Gap[] {
  const sorted = busy.map((b) => ({ start: clamp(b.start), end: clamp(b.end) })).filter((b) => b.end > b.start).sort((a, b) => a.start - b.start);
  const gaps: Gap[] = [];
  let cur = up(from);
  for (const b of sorted) {
    if (b.end <= cur) continue;
    if (b.start > cur) gaps.push({ start: cur, end: Math.min(b.start, to) });
    cur = Math.max(cur, up(b.end));
    if (cur >= to) break;
  }
  if (cur < to) gaps.push({ start: cur, end: to });
  return gaps.filter((g) => g.end - g.start >= GRID);
}

/** Takes `minutes` from the first gap that fits inside [lo, hi), or null. Mutates the gaps. */
function take(gaps: Gap[], minutes: number, lo = 0, hi = DAY): { start: number; end: number } | null {
  for (let i = 0; i < gaps.length; i++) {
    const g = gaps[i];
    const s = Math.max(g.start, up(lo));
    const e = Math.min(g.end, hi);
    if (e - s < minutes) continue;
    const slot = { start: s, end: s + minutes };
    const rest: Gap[] = [];
    if (s - g.start >= GRID) rest.push({ start: g.start, end: s });
    if (g.end - slot.end >= GRID) rest.push({ start: slot.end, end: g.end });
    gaps.splice(i, 1, ...rest);
    return slot;
  }
  return null;
}

export function planDay(x: PlanInput): DayPlan {
  const blocks: Block[] = [];
  for (const e of x.events) blocks.push({ kind: "event", start: clamp(e.start), end: clamp(Math.max(e.end, e.start + GRID)), title: e.title, ref: e.id, location: e.location });
  for (const t of x.timed) blocks.push({ kind: "item", start: clamp(t.at), end: clamp(t.at + (t.minutes ?? TASK_MINUTES)), title: t.title, ref: t.id, done: !!t.done });

  const from = Math.max(x.dayStart, x.now ?? 0);
  const to = x.dayEnd;
  const gaps = from < to ? freeGaps(from, to, blocks) : [];

  // Each item is planned once: a task with a place goes into its store's errand run, not on its own.
  const seen = new Set<string>(x.timed.map((t) => t.id));
  const later: DayPlan["later"] = [];
  const runs = new Map<string, { place: string; stops: PlanTask[] }>();
  const addStop = (t: PlanTask) => {
    const p = normPlace(t.place);
    if (!p) return false;
    const r = runs.get(p) ?? { place: t.place!.trim(), stops: [] };
    r.stops.push(t);
    runs.set(p, r);
    return true;
  };

  type Want = { task: PlanTask; why: "overdue" | "due" | "anytime" };
  const wants: Want[] = [];
  // Errand runs are placed before anytime tasks, so an anytime task with a place is left to the errands list.
  const queue = (list: PlanTask[], why: Want["why"], max = Infinity, stops = true) => {
    let n = 0;
    for (const t of list) {
      if (seen.has(t.id)) continue;
      if (!stops && normPlace(t.place)) continue;
      seen.add(t.id);
      if (stops && addStop(t)) continue;
      if (n >= max) continue;
      wants.push({ task: t, why });
      n++;
    }
  };
  queue(x.overdue, "overdue");
  queue(x.due, "due");
  for (const t of x.errands) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    addStop(t);
  }

  const place = (w: Want) => {
    const slot = take(gaps, w.task.minutes ?? TASK_MINUTES);
    if (slot) blocks.push({ kind: "task", ...slot, title: w.task.title, ref: w.task.id, why: w.why, for: w.task.for ?? null });
    else later.push({ id: w.task.id, title: w.task.title, why: w.why });
  };
  for (const w of wants.filter((v) => v.why === "overdue")) place(w);
  for (const w of wants.filter((v) => v.why === "due")) place(w);

  // Errand runs: the biggest first, while shops are open.
  for (const r of [...runs.values()].sort((a, b) => b.stops.length - a.stops.length || a.place.localeCompare(b.place))) {
    const minutes = Math.min(MAX_ERRAND_MINUTES, TRAVEL_MINUTES + STOP_MINUTES * r.stops.length);
    const slot = take(gaps, minutes, SHOPS_OPEN, SHOPS_CLOSE);
    const stops = r.stops.map((s) => ({ id: s.id, title: s.title }));
    if (slot) blocks.push({ kind: "errands", ...slot, place: r.place, title: `${r.place}: ${stops.length === 1 ? stops[0].title : `${stops.length} things`}`, stops });
    else for (const s of stops) later.push({ id: s.id, title: s.title, why: "errand" });
  }

  if (x.review) {
    const slot = take(gaps, REVIEW_MINUTES, REVIEW_FROM);
    if (slot) blocks.push({ kind: "review", ...slot, title: "Weekly review" });
  }

  // A few anytime tasks, only into time that is still free; the rest stay off the plan (not "later": they have no day).
  const anytime: Want[] = [];
  const before = wants.length;
  queue(x.anytime, "anytime", MAX_ANYTIME, false);
  anytime.push(...wants.slice(before));
  for (const w of anytime) {
    const slot = take(gaps, w.task.minutes ?? TASK_MINUTES);
    if (slot) blocks.push({ kind: "task", ...slot, title: w.task.title, ref: w.task.id, why: "anytime", for: w.task.for ?? null });
  }

  blocks.sort((a, b) => a.start - b.start || a.end - b.end);
  const free = gaps.reduce((s, g) => s + (g.end - g.start), 0);
  const longest = gaps.reduce<Gap | null>((best, g) => (!best || g.end - g.start > best.end - best.start ? g : best), null);
  return {
    date: x.date,
    start: x.dayStart,
    end: x.dayEnd,
    blocks,
    allDay: x.allDay,
    moments: x.moments,
    suggestions: x.suggestions,
    weather: x.weather ?? null,
    later,
    free,
    longestFree: longest ? { start: longest.start, end: longest.end } : null,
  };
}

/** "9:30", "14:05": local clock text for minutes after midnight. */
export function hhmm(m: number): string {
  const h = Math.floor(m / 60);
  return `${h}:${String(m % 60).padStart(2, "0")}`;
}
