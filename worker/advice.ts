// Proactive tips: build the rule input from the database, store candidates, apply the user's feedback.
// Rules live in worker/core/tips.ts (pure, tested) and build concrete steps for each suggestion. From the morning on,
// and again whenever the data changes, the planner (core/planner.ts) adds personal ideas and suggestions the rules
// can't see; every one of them is checked against the user's own data by code, and one whose sources changed since
// (a task done, a fact edited) is dropped at once. The optional rewording is discarded unless it keeps every number and name.
import { budgetUsed, planDay, PLANNER_BUDGET_SHARE, wordTips } from "./ai";
import { calendarEntries } from "./calendar";
import type { Attrs, Domain } from "./core/categories";
import { holidayMode, notableDays } from "./core/holidays";
import { calendarOccasions } from "./core/occasions";
import { collectTrips } from "./core/trips";
import { applyEnrich, planTips, plannerPrompt, validatePlan, type PlannerData, type StoredPlan } from "./core/planner";
import { googleEvents } from "./google";
import { computePatterns } from "./core/patterns";
import { parseOpenMeteo, weatherSignals, type DayForecast } from "./core/seasonal";
import { generateTips, rewordIsFaithful, selectTips, type Because, type RuleFeedback, type Step, type Tip, type TipInput, type TipItem } from "./core/tips";
import { addDays, civilOf, civilToIso, localParts, startOfLocalDay } from "./core/time";
import { getSetting, getSettingsMap, setSetting } from "./lib/settings";
import { styleOf } from "./core/units";
import { dataFingerprint } from "./lib/datarev";
import { ulid } from "./lib/ulid";
import type { ItemRow, Repo } from "./repo";

const DAY = 86_400_000;

async function tipInput(repo: Repo, now: Date, tz: string): Promise<TipInput> {
  const db = repo.db;
  const today = civilOf(now, tz);
  const people = await repo.people();
  const { results: factRows } = await db
    .prepare("SELECT id, subject_type, subject_id, key, value_enc, created_at, review_after FROM facts WHERE active = 1 AND subject_type != 'thing' LIMIT 1000")
    .all<{ id: string; subject_type: string; subject_id: string | null; key: string; value_enc: string; created_at: string; review_after: string | null }>();
  const facts = await Promise.all(factRows.map(async ({ value_enc, ...f }) => ({ ...f, value: await repo.cipher.decrypt(value_enc, `facts:${f.id}:value`) })));
  const since = new Date(now.getTime() - 90 * DAY).toISOString();
  const { results: rows } = await db
    .prepare("SELECT * FROM items WHERE status = 'open' OR (status = 'done' AND updated_at >= ? AND subtype IN ('study_session', 'cert')) ORDER BY created_at DESC LIMIT 1500")
    .bind(since)
    .all<ItemRow>();
  const dayStart = startOfLocalDay(today, tz);
  const items: TipItem[] = await Promise.all(
    rows.map(async (r) => {
      const when = r.due_at ?? r.window_start;
      const overdue = r.due_at ? new Date(r.due_at) < now : r.window_end ? new Date(r.window_end) <= dayStart : false;
      return {
        id: r.id,
        kind: r.kind,
        subtype: r.subtype,
        title: await repo.cipher.decrypt(r.title_enc, `items:${r.id}:title`),
        status: r.status,
        person_id: r.for_person_id,
        requested_by_id: r.requested_by_person_id,
        place_hint: r.place_hint,
        attrs: r.attrs_enc ? (JSON.parse(await repo.cipher.decrypt(r.attrs_enc, `items:${r.id}:attrs`)) as Attrs) : null,
        date: when ? civilToIso(civilOf(new Date(when), tz)) : r.subtype === "study_session" ? civilToIso(civilOf(new Date(r.created_at), tz)) : null,
        overdue: r.status === "open" && overdue,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    }),
  );
  const { results: snoozes } = await db
    .prepare("SELECT item_id, COUNT(*) AS n FROM events WHERE type = 'snooze' AND at >= ? AND item_id IS NOT NULL GROUP BY item_id")
    .bind(new Date(now.getTime() - 60 * DAY).toISOString())
    .all<{ item_id: string; n: number }>();
  const { results: pats } = await db.prepare("SELECT key, value_json FROM patterns WHERE active = 1").all<{ key: string; value_json: string }>();
  const patterns: Record<string, Record<string, unknown>> = {};
  for (const p of pats) {
    try {
      patterns[p.key] = JSON.parse(p.value_json);
    } catch {
      /* skip */
    }
  }
  const mode = holidayMode(await getSetting(db, "holidays"));
  const holidays = mode === "off" ? [] : notableDays(today, addDays(today, 28), tz, mode).filter((h) => !h.name.endsWith("(observed)")).map((h) => ({ date: h.date, name: h.name }));
  // Birthdays on a linked calendar, matched to people Muninn knows. Only ids and dates leave this step.
  let calOccasions: TipInput["calendarOccasions"] = [];
  // Trips: the user's own items, and calendar events whose title looks like travel (matched, never copied).
  let calTrips: { id: string; date: string; title: string }[] = [];
  try {
    const evs = await googleEvents(repo)(today, addDays(today, 21), tz);
    calOccasions = calendarOccasions(
      evs.flatMap((e) => (e.kind === "event" ? [{ date: e.date, title: e.title }] : [])),
      people,
    );
    calTrips = evs.flatMap((e) => (e.kind === "event" ? [{ id: e.id, date: e.date, title: e.title }] : []));
  } catch {
    /* the calendar is optional */
  }
  const trips = collectTrips(items, calTrips, today);
  return {
    today,
    localHour: localParts(now, tz).hour,
    people,
    facts,
    items,
    snoozeCounts: new Map(snoozes.map((s) => [s.item_id, s.n])),
    patterns,
    weather: await cachedWeather(repo),
    fahrenheit: styleOf(await getSettingsMap(repo.db)).fahrenheit,
    holidays,
    calendarOccasions: calOccasions,
    trips,
  };
}

// ---- the daily planner ----

const planKey = (date: string) => `plan:${date}`;

async function loadPlan(repo: Repo, date: string): Promise<StoredPlan | null> {
  const v = await getSetting(repo.db, planKey(date));
  if (!v) return null;
  try {
    return JSON.parse(await repo.cipher.decrypt(v, planKey(date))) as StoredPlan;
  } catch {
    return null;
  }
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** What the planner sees: the user's own data only. Calendar event titles (written by others) are left out. */
async function plannerData(repo: Repo, x: TipInput, tips: Tip[], now: Date, tz: string): Promise<{ data: PlannerData; ids: Set<string> }> {
  const ids = new Set<string>();
  const factOut = (f: TipInput["facts"][number]) => {
    ids.add(f.id);
    return { id: f.id, key: f.key, value: short(f.value, 120) };
  };
  const people = x.people
    .filter((p) => p.relation !== "self")
    .slice(0, 30)
    .map((p) => ({ ...p, facts: x.facts.filter((f) => f.subject_type === "person" && f.subject_id === p.id).slice(0, 12).map(factOut) }));
  const me = x.facts.filter((f) => f.subject_type === "me").slice(0, 25).map(factOut);
  const names = new Map(x.people.map((p) => [p.id, p.name]));
  const coming: PlannerData["coming"] = [];
  for (const e of await calendarEntries(repo, x.today, addDays(x.today, 14), tz)) {
    if (e.kind === "holiday") coming.push({ date: e.date, what: e.title, id: null });
    else if (e.kind === "date") {
      ids.add(e.fact_id);
      coming.push({ date: e.date, what: e.title, id: e.fact_id });
    } else if (e.kind === "item" && !e.done) {
      ids.add(e.id);
      coming.push({ date: e.date, what: short(e.title, 100), id: e.id });
    }
  }
  const open = x.items
    .filter((i) => i.status === "open")
    .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || b.updated_at.localeCompare(a.updated_at))
    .slice(0, 40)
    .map((i) => {
      ids.add(i.id);
      return { id: i.id, title: short(i.title, 100), category: i.subtype, when: i.date, for: i.person_id ? (names.get(i.person_id) ?? null) : null };
    });
  const { results: gone } = await repo.db
    .prepare("SELECT id, content_enc FROM tips WHERE status = 'dismissed' AND updated_at >= ? ORDER BY updated_at DESC LIMIT 10")
    .bind(new Date(now.getTime() - 30 * DAY).toISOString())
    .all<{ id: string; content_enc: string }>();
  const dismissed: string[] = [];
  for (const g of gone) {
    try {
      dismissed.push((JSON.parse(await repo.cipher.decrypt(g.content_enc, `tips:${g.id}:content`)) as { title: string }).title);
    } catch {
      /* skip */
    }
  }
  const w = x.weather;
  return {
    data: {
      today: x.today,
      weekday: WEEKDAY_NAMES[localParts(now, tz).weekday],
      people,
      me,
      coming,
      open,
      tips: tips.slice(0, 15),
      dismissed,
      weather: w ? JSON.stringify(w) : null,
    },
    ids,
  };
}

/** One planner call for the day. Marked as tried first, so a failure is not retried every 5 minutes. */
async function makePlan(repo: Repo, x: TipInput, tips: Tip[], now: Date, tz: string): Promise<StoredPlan | null> {
  const date = civilToIso(x.today);
  await setSetting(repo.db, "plan_tried", date);
  await setSetting(repo.db, "plan_at", now.toISOString());
  await setSetting(repo.db, "plan_fp", await dataFingerprint(repo.db, date));
  const runsKey = `plan_runs:${date}`;
  await setSetting(repo.db, runsKey, String(Number((await getSetting(repo.db, runsKey)) ?? "0") + 1));
  try {
    const { data, ids } = await plannerData(repo, x, tips, now, tz);
    const raw = await planDay(repo.env, plannerPrompt(data));
    if (!raw) return null;
    const plan = validatePlan(raw, { today: x.today, ids, people: data.people.map((p) => p.name), tipKeys: new Set(tips.map((t) => t.key)) });
    await setSetting(repo.db, planKey(date), await repo.cipher.encrypt(JSON.stringify(plan), planKey(date)));
    return plan;
  } catch (e) {
    console.warn("planner failed", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * How often the planner may run again after the data changed. While less than half the month's AI budget is spent,
 * a change reaches the plan within a cron run or two; past half, it slows to the old pace so the rest of the month
 * stays covered. Each run is about a cent (Sonnet, low effort).
 */
export const REPLAN_AFTER_MS = 10 * 60_000;
export const PLANS_PER_DAY = 12;
export const SLOW_REPLAN_AFTER_MS = 90 * 60_000;
export const SLOW_PLANS_PER_DAY = 4;
export const SLOW_BUDGET_SHARE = 0.5;
/** With no change at all, a plan older than this is still redone in the daytime: "this morning" is stale by 2 PM. */
export const PLAN_MAX_AGE_MS = 5 * 3600_000;
/** The planner's hours, local time. */
export const PLAN_FROM_HOUR = 6;
export const PLAN_UNTIL_HOUR = 23;

interface PlanState {
  today: string;
  /** False when the planner is off, out of hours, or past its share of the month's budget. */
  allowed: boolean;
  tried: boolean;
  /** The data moved since the last plan. */
  behind: boolean;
  runs: number;
  at: number;
  cap: number;
  gap: number;
}

async function planState(repo: Repo, now: Date, tz: string): Promise<PlanState> {
  const today = civilToIso(civilOf(now, tz));
  const p = localParts(now, tz);
  const off = (await getSetting(repo.db, "tips_enabled")) === "0" || (await getSetting(repo.db, "planner_ai")) === "0";
  const share = await budgetUsed(repo.env).catch(() => 0);
  const slow = share >= SLOW_BUDGET_SHARE;
  return {
    today,
    allowed: !off && p.hour >= PLAN_FROM_HOUR && p.hour < PLAN_UNTIL_HOUR && share < PLANNER_BUDGET_SHARE,
    tried: (await getSetting(repo.db, "plan_tried")) === today,
    behind: (await getSetting(repo.db, "plan_fp")) !== (await dataFingerprint(repo.db, today)),
    runs: Number((await getSetting(repo.db, `plan_runs:${today}`)) ?? "1"),
    at: Date.parse((await getSetting(repo.db, "plan_at")) ?? ""),
    cap: slow ? SLOW_PLANS_PER_DAY : PLANS_PER_DAY,
    gap: slow ? SLOW_REPLAN_AFTER_MS : REPLAN_AFTER_MS,
  };
}

/**
 * Whether the planner should run now: the first run from 6 AM, then again whenever what it reads changed since its
 * last run (a new birthday, a gift idea, something done or moved), and again when the plan is 5 hours old, paced by
 * the budget (see above).
 */
export async function planDue(repo: Repo, now: Date, tz: string): Promise<"first" | "again" | false> {
  const s = await planState(repo, now, tz);
  if (!s.allowed) return false;
  if (!s.tried) return "first";
  if (s.runs >= s.cap || (Number.isFinite(s.at) && now.getTime() - s.at < s.gap)) return false;
  if (s.behind) return "again";
  return Number.isFinite(s.at) && now.getTime() - s.at >= PLAN_MAX_AGE_MS ? "again" : false;
}

/**
 * Whether the plan is behind the data and a new one is on its way (the next cron runs make it): the app shows
 * "Updating" and checks back until it lands.
 */
export async function planPending(repo: Repo, now: Date, tz: string): Promise<boolean> {
  if (!repo.env.ANTHROPIC_API_KEY) return false;
  const s = await planState(repo, now, tz);
  return s.allowed && (!s.tried || (s.behind && s.runs < s.cap));
}

/**
 * Whether a tip's AI wording no longer fits it: the tip's text changed since the wording was written, or the wording
 * doesn't carry exactly today's numbers and names (it says 22 days, the tip now says 18). Unreadable counts as stale.
 */
async function wordingStale(repo: Repo, id: string, contentEnc: string, wordingEnc: string, t: Tip): Promise<boolean> {
  try {
    const old = JSON.parse(await repo.cipher.decrypt(contentEnc, `tips:${id}:content`)) as { title?: string; body?: string };
    if (old.title !== t.title || old.body !== t.body) return true;
    return !rewordIsFaithful(`${t.title}. ${t.body}`, t.keep, await repo.cipher.decrypt(wordingEnc, `tips:${id}:wording`));
  } catch {
    return true;
  }
}

/** Recompute candidate tips and store them. Cheap (no model) unless `reword` or `plan` is set. */
export async function refreshTips(repo: Repo, now: Date, tz: string, reword: boolean, plan: boolean | "again" = false): Promise<void> {
  const db = repo.db;
  const input = await tipInput(repo, now, tz);
  let candidates = generateTips(input);
  const date = civilToIso(input.today);
  let stored = await loadPlan(repo, date);
  if (plan === "again" || (plan && !stored)) stored = (await makePlan(repo, input, candidates, now, tz)) ?? stored;
  if (stored) {
    const facts = new Map(input.facts.map((f) => [f.id, f]));
    const items = new Map(input.items.map((i) => [i.id, i]));
    const people = new Map(input.people.map((p) => [p.id, p]));
    candidates = [...applyEnrich(candidates, stored, facts, items, people), ...planTips(stored, facts, items, people)];
  }
  const { results: existing } = await db
    .prepare("SELECT id, key, status, snoozed_until, content_enc, wording_enc FROM tips")
    .all<{ id: string; key: string; status: string; snoozed_until: string | null; content_enc: string; wording_enc: string | null }>();
  const byKey = new Map(existing.map((e) => [e.key, e]));
  const iso = now.toISOString();
  const seen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  const fresh: { id: string; draft: string; keep: string[] }[] = [];
  for (const t of candidates) {
    seen.add(t.key);
    const e = byKey.get(t.key);
    if (e && (e.status === "dismissed" || e.status === "acted")) continue; // the user's answer stands
    if (e && e.status === "snoozed" && e.snoozed_until && e.snoozed_until > iso) continue;
    const id = e?.id ?? ulid();
    const content = await repo.cipher.encrypt(JSON.stringify({ title: t.title, body: t.body, steps: t.steps, because: t.because, keep: t.keep }), `tips:${id}:content`);
    if (e) {
      // The AI wording was written for the text as it was. When the facts moved since ("Christmas in 18 days", not
      // 22), it is dropped and written again; until then the card shows the code's own, current text.
      const stale = e.wording_enc ? await wordingStale(repo, e.id, e.content_enc, e.wording_enc, t) : false;
      stmts.push(
        db
          .prepare(`UPDATE tips SET status = 'active', score = ?, domain = ?, item_id = ?, content_enc = ?, expires_on = ?, snoozed_until = NULL, updated_at = ?${stale ? ", wording_enc = NULL" : ""} WHERE id = ?`)
          .bind(t.score, t.domain, t.item_id, content, t.expires, iso, id),
      );
      if (stale) fresh.push({ id, draft: `${t.title}. ${t.body}`, keep: t.keep });
    } else {
      stmts.push(
        db
          .prepare("INSERT INTO tips (id, rule, key, status, score, domain, item_id, content_enc, wording_enc, expires_on, snoozed_until, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, NULL, ?, NULL, ?, ?)")
          .bind(id, t.rule, t.key, t.score, t.domain, t.item_id, content, t.expires, iso, iso),
      );
      fresh.push({ id, draft: `${t.title}. ${t.body}`, keep: t.keep });
    }
  }
  // Tips whose condition no longer holds (the gift got bought, the debt settled) go away.
  for (const e of existing) if (e.status === "active" && !seen.has(e.key)) stmts.push(db.prepare("UPDATE tips SET status = 'expired', updated_at = ? WHERE id = ?").bind(iso, e.id));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));

  if (reword && fresh.length && (await getSetting(db, "tips_ai")) === "1") {
    try {
      const words = await wordTips(repo.env, fresh.slice(0, 8).map(({ id, draft }) => ({ id, draft })));
      for (const f of fresh) {
        const text = words.get(f.id);
        if (text && rewordIsFaithful(f.draft, f.keep, text)) {
          await db.prepare("UPDATE tips SET wording_enc = ? WHERE id = ?").bind(await repo.cipher.encrypt(text, `tips:${f.id}:wording`), f.id).run();
        }
      }
    } catch (e) {
      console.warn("tip wording failed", e instanceof Error ? e.message : e);
    }
  }
  await setSetting(db, "tips_refreshed_at", iso);
  await setSetting(db, "tips_fp", await dataFingerprint(db, date));
}

export interface TipView {
  id: string;
  rule: string;
  title: string;
  body: string;
  wording: string | null;
  /** Concrete things to do, with when. Older stored tips have none. */
  steps: Step[];
  because: Because[];
  domain: string;
  item_id: string | null;
  /** Score after the user's feedback weighting: decides whether a tip is worth a push. */
  score: number;
}

async function feedback(repo: Repo, now: Date): Promise<Record<string, RuleFeedback>> {
  const { results } = await repo.db
    .prepare("SELECT rule, status, COUNT(*) AS n FROM tips WHERE status IN ('acted', 'dismissed') AND updated_at >= ? GROUP BY rule, status")
    .bind(new Date(now.getTime() - 90 * DAY).toISOString())
    .all<{ rule: string; status: string; n: number }>();
  const out: Record<string, RuleFeedback> = {};
  for (const r of results) {
    const f = (out[r.rule] ??= { acted: 0, dismissed: 0 });
    if (r.status === "acted") f.acted = r.n;
    else f.dismissed = r.n;
  }
  return out;
}

/** The tips to show now (at most `max`), refreshed when the data changed or the stored set is older than 6 hours. */
export async function currentTips(repo: Repo, now: Date, tz: string, max = 3): Promise<TipView[]> {
  if ((await getSetting(repo.db, "tips_enabled")) === "0") return [];
  const last = await getSetting(repo.db, "tips_refreshed_at");
  const today = civilToIso(civilOf(now, tz));
  // Recomputed (by code, no model) when anything they are built from changed or the day turned, and at least every
  // 6 hours (snoozes ending, the hour of the day).
  if (!last || now.getTime() - Date.parse(last) > 6 * 3600_000 || (await getSetting(repo.db, "tips_fp")) !== (await dataFingerprint(repo.db, today))) {
    await refreshTips(repo, now, tz, false);
  }
  const { results } = await repo.db
    .prepare("SELECT * FROM tips WHERE status = 'active' AND (expires_on IS NULL OR expires_on >= ?) ORDER BY score DESC LIMIT 50")
    .bind(today)
    .all<{ id: string; rule: string; key: string; score: number; domain: string; item_id: string | null; content_enc: string; wording_enc: string | null; expires_on: string }>();
  const picked = selectTips(
    results.map((r) => ({ rule: r.rule, key: r.key, score: r.score, title: "", body: "", steps: [], because: [], domain: "none" as Domain, item_id: r.item_id, expires: r.expires_on, keep: [] })),
    { hidden: new Set(), feedback: await feedback(repo, now), max },
  );
  const byKey = new Map(results.map((r) => [r.key, r]));
  return Promise.all(
    picked.map(async (p) => {
      const r = byKey.get(p.key)!;
      const c = JSON.parse(await repo.cipher.decrypt(r.content_enc, `tips:${r.id}:content`)) as { title: string; body: string; steps?: Step[]; because: Because[] };
      return {
        id: r.id,
        rule: r.rule,
        title: c.title,
        body: c.body,
        wording: r.wording_enc ? await repo.cipher.decrypt(r.wording_enc, `tips:${r.id}:wording`) : null,
        steps: c.steps ?? [],
        because: c.because,
        domain: r.domain,
        item_id: r.item_id,
        score: p.weighted,
      };
    }),
  );
}

export async function actOnTip(repo: Repo, id: string, action: "act" | "snooze" | "dismiss", now: Date): Promise<boolean> {
  const iso = now.toISOString();
  const res =
    action === "snooze"
      ? await repo.db.prepare("UPDATE tips SET status = 'snoozed', snoozed_until = ?, updated_at = ? WHERE id = ?").bind(new Date(now.getTime() + 7 * DAY).toISOString(), iso, id).run()
      : await repo.db.prepare("UPDATE tips SET status = ?, updated_at = ? WHERE id = ?").bind(action === "act" ? "acted" : "dismissed", iso, id).run();
  if (res.meta.changes) await repo.event(`tip_${action}`, { payload: { tip: id } });
  return res.meta.changes > 0;
}

// ---- patterns (nightly) ----

export async function refreshPatterns(repo: Repo, now: Date, tz: string): Promise<void> {
  const db = repo.db;
  const { results: events } = await db
    .prepare("SELECT at, type, item_id, payload_json FROM events WHERE type IN ('done', 'snooze') AND at >= ? LIMIT 5000")
    .bind(new Date(now.getTime() - 90 * DAY).toISOString())
    .all<{ at: string; type: string; item_id: string | null; payload_json: string | null }>();
  const ids = [...new Set(events.map((e) => e.item_id).filter((x): x is string => !!x))];
  const places = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id, place_hint FROM items WHERE id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<{ id: string; place_hint: string | null }>();
    for (const r of results) places.set(r.id, r.place_hint);
  }
  const out = computePatterns(events, (id) => places.get(id) ?? null, now, tz);
  const iso = now.toISOString();
  const stmts = out.map((p) =>
    db
      .prepare(
        `INSERT INTO patterns (id, key, value_json, sample_size, computed_at, active, user_locked) VALUES (?, ?, ?, ?, ?, 1, 0)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, sample_size = excluded.sample_size, computed_at = excluded.computed_at
         WHERE patterns.user_locked = 0`,
      )
      .bind(ulid(), p.key, JSON.stringify(p.value), p.sample, iso),
  );
  if (stmts.length) await db.batch(stmts);
}

// ---- weather (daily, opt-in) ----

/** Fetch a 7-day forecast for the saved home location from Open-Meteo (free, no key). */
export async function refreshWeather(repo: Repo): Promise<void> {
  const lat = Number(await getSetting(repo.db, "home_lat"));
  const lon = Number(await getSetting(repo.db, "home_lon"));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&daily=temperature_2m_min,temperature_2m_max,precipitation_probability_max&forecast_days=7&timezone=auto`;
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`weather ${res.status}`);
  const days = parseOpenMeteo(await res.json());
  if (days.length) await setSetting(repo.db, "weather", JSON.stringify({ at: new Date().toISOString(), days }));
}

/** The cached forecast for one day (YYYY-MM-DD), if the forecast is fresh and covers it. */
export async function forecastFor(repo: Repo, date: string): Promise<DayForecast | null> {
  const raw = await getSetting(repo.db, "weather");
  if (!raw) return null;
  try {
    const w = JSON.parse(raw) as { at: string; days: DayForecast[] };
    if (Date.now() - Date.parse(w.at) > 2 * DAY) return null;
    return w.days.find((d) => d.date === date) ?? null;
  } catch {
    return null;
  }
}

export async function cachedWeather(repo: Repo) {
  const raw = await getSetting(repo.db, "weather");
  if (!raw) return null;
  try {
    const w = JSON.parse(raw) as { at: string; days: DayForecast[] };
    if (Date.now() - Date.parse(w.at) > 2 * DAY) return null;
    return weatherSignals(w.days);
  } catch {
    return null;
  }
}

