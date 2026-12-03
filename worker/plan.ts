// Day plans: reads the day's calendar, open items and suggestions, and hands them to the pure planner
// (core/dayplan.ts). Used by GET /api/plan and the chat's plan_day tool.
import { currentTips, forecastFor } from "./advice";
import { calendarEntries, type EventSource } from "./calendar";
import { itemDay } from "./core/day";
import { estimateMinutes, planDay, type DayPlan, type PlanInput, type PlanTask } from "./core/dayplan";
import type { ReminderSettings } from "./core/reminders";
import { addDays, civilOf, civilToIso, localParts, parseCivil, parseTime, startOfLocalDay, weekdayOf, type CivilDate } from "./core/time";
import { HttpError, json } from "./lib/http";
import type { ItemRow, ItemView, Repo } from "./repo";

/** Plans reach this many days ahead: "plan my Saturday", "what does next week's Tuesday look like". */
export const PLAN_DAYS_AHEAD = 14;

const minutesOf = (hhmm: string, fallback: number) => {
  const t = parseTime(hhmm);
  return t ? t.h * 60 + t.m : fallback;
};

/** The day a plan may be made for: today up to PLAN_DAYS_AHEAD days ahead. Null when out of range or malformed. */
export function planDate(raw: string | null, now: Date, tz: string): CivilDate | null {
  const today = civilOf(now, tz);
  if (!raw || raw === "today") return today;
  const d = parseCivil(raw);
  if (!d) return null;
  const iso = civilToIso(d);
  if (iso < civilToIso(today) || iso > civilToIso(addDays(today, PLAN_DAYS_AHEAD))) return null;
  return d;
}

const task = (v: ItemView): PlanTask => ({ id: v.id, title: v.title, place: v.place_hint, for: v.for_person?.name ?? null, minutes: estimateMinutes(v.title, v.subtype) });

export async function buildPlan(repo: Repo, date: CivilDate, now: Date, rs: ReminderSettings, events?: EventSource): Promise<DayPlan> {
  const tz = rs.tz;
  const iso = civilToIso(date);
  const todayIso = civilToIso(civilOf(now, tz));
  const isToday = iso === todayIso;
  const dayStartAt = startOfLocalDay(date, tz);
  const dayEndAt = startOfLocalDay(addDays(date, 1), tz);
  const local = (at: string) => {
    const t = new Date(at);
    if (t <= dayStartAt) return 0;
    if (t >= dayEndAt) return 24 * 60;
    const p = localParts(t, tz);
    return p.hour * 60 + p.minute;
  };

  const entries = await calendarEntries(repo, date, date, tz, events);
  const x: PlanInput = {
    date: iso,
    now: isToday ? localParts(now, tz).hour * 60 + localParts(now, tz).minute : null,
    dayStart: minutesOf(rs.startHour, 9 * 60),
    // The planned day ends where quiet hours begin.
    dayEnd: Math.max(minutesOf(rs.startHour, 9 * 60) + 60, minutesOf(rs.quietStart, 22 * 60)),
    events: [],
    allDay: [],
    timed: [],
    moments: [],
    overdue: [],
    due: [],
    anytime: [],
    errands: [],
    suggestions: [],
  };
  for (const e of entries) {
    if (e.kind === "holiday") x.moments.push({ kind: "holiday", title: e.title, ref: null });
    else if (e.kind === "date") x.moments.push({ kind: "date", title: e.title, ref: e.fact_id });
    else if (e.kind === "event") {
      if (e.all_day || !e.at) x.allDay.push({ id: e.id, title: e.title });
      else x.events.push({ id: e.id, title: e.title, start: local(e.at), end: e.end ? local(e.end) : local(e.at) + 60, location: e.location });
    }
  }

  // Open items, plus the ones done today with a time (they stay on the plan, ticked).
  const { results } = await repo.db
    .prepare("SELECT * FROM items WHERE status = 'open' OR (status = 'done' AND due_at >= ? AND due_at < ?) ORDER BY created_at DESC LIMIT 1000")
    .bind(dayStartAt.toISOString(), dayEndAt.toISOString())
    .all<ItemRow>();
  const end = dayEndAt.toISOString();
  for (const v of await repo.itemViews(results)) {
    if (v.kind === "note") continue;
    if (v.status === "open" && v.snoozed_until && v.snoozed_until >= end) continue;
    const d = itemDay(v, tz);
    if (d?.date === iso && v.due_at) {
      x.timed.push({ id: v.id, title: v.title, at: local(v.due_at), done: v.status === "done", minutes: estimateMinutes(v.title, v.subtype) });
      continue;
    }
    if (v.status !== "open") continue;
    if (!d) {
      if (v.kind !== "task") continue;
      if (v.place_hint) x.errands.push(task(v));
      else x.anytime.push(task(v));
      continue;
    }
    if (d.date < todayIso) {
      x.overdue.push(task(v));
      continue;
    }
    if (d.date === iso) {
      x.due.push(task(v));
      continue;
    }
    // A window that is open on this day ("this week") but ends later: a candidate, done early if there is time.
    const first = v.window_start ? civilToIso(civilOf(new Date(v.window_start), tz)) : d.date;
    if (first <= iso && d.date > iso && v.kind === "task") {
      if (v.place_hint) x.errands.push(task(v));
      else x.anytime.unshift(task(v));
    }
  }

  x.review = weekdayOf(date) === 0;
  try {
    const f = await forecastFor(repo, iso);
    if (f) x.weather = { tmin: f.tmin, tmax: f.tmax, rain: f.rain ?? null };
  } catch {
    /* weather is optional */
  }
  if (isToday) {
    try {
      x.suggestions = (await currentTips(repo, now, tz, 3)).map((t) => ({ id: t.id, title: t.wording ?? t.title, steps: t.steps }));
    } catch {
      /* suggestions are optional */
    }
  }
  return planDay(x);
}

/** GET /api/plan?date=YYYY-MM-DD (or "today"), today up to two weeks ahead. */
export async function getPlan(repo: Repo, url: URL, rs: ReminderSettings, events?: EventSource, now = new Date()): Promise<Response> {
  const date = planDate(url.searchParams.get("date"), now, rs.tz);
  if (!date) throw new HttpError(400, "bad_date");
  const plan = await buildPlan(repo, date, now, rs, events);
  return json({ plan, today: civilToIso(civilOf(now, rs.tz)) });
}
