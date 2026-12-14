// The one cron (every 5 minutes): reminders, morning brief, housekeeping, weekly backup.
import { pruneChat } from "./chat";
import type { Env } from "./env";
import { holidayLine } from "./core/day";
import { purgeGoogleStates, syncGoogle } from "./google";
import { holidayMode, notableDays } from "./core/holidays";
import type { CivilDate } from "./core/time";
import { groupItems } from "./core/group";
import { dueReminders, planPush, type ReminderItem } from "./core/reminders";
import { addDays, civilOf, localParts, startOfLocalDay } from "./core/time";
import { Cipher } from "./lib/crypto";
import { getSettingsMap, reminderSettings } from "./lib/settings";
import { utf8 } from "./lib/b64";
import { Repo } from "./repo";
import { pushAll } from "./routes/misc";
import { buildSnapshot } from "./core/snapshot";
import { embedNoteLessItems, maintainVectors } from "./vectors";
import { buildReview, codeSummary } from "./routes/review";
import { embed } from "./ai";
import { planDue, refreshPatterns, refreshTips, refreshWeather } from "./advice";
import { fireTriggers } from "./engine";
import { inQuietHours } from "./core/time";
import { briefHasContent, briefNotice, eventNotice, morningLine, reminderNotice, tipNotice, type BriefParts } from "./core/notify";
import { eventsDue, nudgeSettings, pushRetryAt, tipPushDue, TIP_PUSH_MIN_SCORE, type EventRow, type NudgeSettings } from "./core/nudges";
import { daySummary } from "./calendar";
import { googleEvents } from "./google";
import { currentTips } from "./advice";
import { civilToIso } from "./core/time";
import { getSetting, setSetting } from "./lib/settings";
import { clockText, styleFor } from "./core/units";
import { eveningTalk, followUpTalk, morningTalk, talkEnabled, type TalkPush } from "./talk";

export async function runScheduled(env: Env, now = new Date()): Promise<void> {
  const settings = await getSettingsMap(env.DB);
  if (settings.get("setup_done") !== "1") return;
  const rs = reminderSettings(settings);
  const repo = new Repo(env, await Cipher.fromSecret(env.DATA_KEY), rs.tz);
  const p = localParts(now, rs.tz);
  // Each job is isolated: one failing must not stop reminders.
  const job = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.error(`${name} failed`, e instanceof Error ? e.stack : e);
    }
  };

  // Triggers first, so a task they create is reminded in this same run.
  await job("triggers", () => fireTriggers(repo, now, rs.tz));
  await job("reminders", () => reminders(repo, rs, now));
  const ns = nudgeSettings(settings);
  if ((await pushReady(repo)) && !(await backingOff(repo, now))) {
    await job("event-heads-up", () => eventHeadsUps(repo, rs, ns, now));
    await job("tip-push", () => tipPush(repo, rs, ns, now));
  }

  const at = (h: number) => p.hour === h && p.minute < 5;
  if (at(3)) await job("patterns", () => refreshPatterns(repo, now, rs.tz));
  if (at(5)) await job("weather", () => refreshWeather(repo));
  // The planner: from 6 AM (caught up on the next run if the 6 AM one was missed, before the brief), then again when
  // the data changed (10 minutes after its last run, up to 12 times a day; slower past half the AI budget) and when
  // the plan is 5 hours old. See planDue in advice.ts.
  // Each planner run also rewords new tips and tips whose facts changed (one small call, only when there are any).
  const due = await planDue(repo, now, rs.tz).catch(() => false as const);
  if (due) await job("tips", () => refreshTips(repo, now, rs.tz, true, due === "first" ? true : "again"));
  // Each kind of message has its own switch (Settings, Notifications); all default to on.
  const on = async (k: string) => (await getSetting(env.DB, k).catch(() => null)) !== "0";
  if (p.weekday === 0 && at(18) && (await on("review_push"))) await job("review", () => weeklyReviewPush(repo, rs, now));
  // Muninn talks first: a morning message, an evening check-in, a question after appointments.
  if (await talkEnabled(repo).catch(() => false)) {
    const talkPush = talkPusher(repo, rs, now);
    if (await on("talk_morning_on")) await job("talk-morning", () => morningTalk(repo, rs, now, googleEvents(repo)));
    if (await on("talk_evening_on")) await job("talk-evening", () => eveningTalk(repo, rs, now, talkPush, googleEvents(repo)));
    if (await on("talk_followup_on")) await job("talk-follow-up", () => followUpTalk(repo, rs, now, talkPush));
  }
  if (p.minute < 5) await job("housekeeping", () => housekeeping(env, now));
  if (p.minute < 5) await job("google-states", () => purgeGoogleStates(env.DB, repo.cipher, now));
  await job("google", () => syncGoogle(env, repo.cipher, now));
  if (env.BACKUPS && p.weekday === 0 && p.hour === 3 && p.minute < 5) await job("backup", () => backup(repo, now));
  await job("vectors", () => maintainVectors(env, repo.cipher, (t) => embed(env, t)));
  await job("item-vectors", () => embedNoteLessItems(repo, (t) => embed(env, t)));
  // Heartbeat for the health view: a cron that stopped is otherwise invisible until a reminder is missed.
  await job("heartbeat", () => setSetting(env.DB, "cron_last_run", now.toISOString()));
}

async function reminders(repo: Repo, rs: ReturnType<typeof reminderSettings>, now: Date) {
  const db = repo.db;
  // No push set up yet (no VAPID keys or no device): nothing can be delivered, so mark nothing as reminded.
  // Otherwise every reminder would count as sent and be lost once push is turned on.
  if (!repo.env.VAPID_PUBLIC_KEY || !repo.env.VAPID_PRIVATE_KEY) return;
  if (!(await db.prepare("SELECT 1 FROM push_subscriptions LIMIT 1").first())) return;
  if (await backingOff(repo, now)) return;
  // No decryption needed: the cron only looks at times and ids.
  const { results } = await db
    .prepare(
      `SELECT id, status, window_start, window_end, due_at, snoozed_until, reminded_start_at, reminded_end_at
       FROM items WHERE status = 'open' AND (window_start IS NOT NULL OR snoozed_until IS NOT NULL) LIMIT 1000`,
    )
    .all<ReminderItem>();
  const today = civilOf(now, rs.tz);
  const dayStart = startOfLocalDay(today, rs.tz);
  const dayEnd = startOfLocalDay(addDays(today, 1), rs.tz);
  const sent = await sentToday(db, dayStart);
  const g = groupItems(results, now, dayStart, dayEnd);
  const due = dueReminders(results, now, rs);
  const briefSentToday = sent.includes("brief");
  // Calendar events and dates are only looked at when the brief could go out in this run, and only once a day: on a
  // day with nothing to say, the cron would otherwise decrypt the calendar every 5 minutes until quiet hours. Only
  // counts are cached (in plain settings); titles are read again when the brief is actually sent.
  let parts: Omit<BriefParts, "titles" | "holiday"> = { today: g.today.length, overdue: g.overdue.length };
  let extras: BriefExtras | null = null;
  if (!briefSentToday && briefTimeReached(now, rs)) {
    const day = civilToIso(today);
    let counts: BriefCounts | null = null;
    try {
      const c = JSON.parse((await getSetting(db, "brief_extras")) ?? "null") as BriefCounts | null;
      if (c?.day === day) counts = c;
    } catch {
      /* recompute */
    }
    if (!counts) {
      extras = await briefExtras(repo, now, rs.tz);
      counts = { day, events: extras.events, dates: extras.dates.length };
      await setSetting(db, "brief_extras", JSON.stringify(counts));
    }
    parts = { ...parts, events: counts.events, dates: { count: counts.dates, titles: null } };
  }
  const plan = planPush({
    due,
    now,
    s: rs,
    pushesSentToday: sent.length,
    briefSentToday,
    briefHasContent: briefHasContent({ ...parts, titles: null }),
  });
  if (!plan.pushes) {
    if (plan.held) console.log("push held", plan.held, due.length);
    return;
  }

  // Titles are decrypted only for the push itself, and only when the user allows them.
  const showTitles = (await getSetting(db, "push_titles")) !== "0";
  const titlesOf = async (ids: string[]): Promise<string[] | null> => {
    if (!showTitles || !ids.length) return null;
    try {
      const rows = (await Promise.all(ids.slice(0, 10).map((id) => repo.getItemRow(id)))).filter((r) => r !== null);
      return (await repo.itemViews(rows)).map((v) => v.title);
    } catch (e) {
      // A title that won't decrypt must not stop the reminder: fall back to counts.
      console.warn("push titles unavailable", e instanceof Error ? e.message : e);
      return null;
    }
  };
  const badge = g.today.length + g.overdue.length;
  // The morning brief carries today's most timely suggestion ("This morning: candles on Emma's cake"), so what
  // matters in the morning is said in the morning, not at the midday nudge.
  const lead = plan.brief ? await morningSuggestion(repo, now, rs.tz) : null;
  const payload = plan.brief
    ? briefNotice({
        suggestion: lead && showTitles ? lead.line : lead ? "A suggestion for today is waiting" : null,
        ...parts,
        titles: await titlesOf([...g.overdue, ...g.today].map((i) => i.id)),
        dates: parts.dates?.count ? { count: parts.dates.count, titles: showTitles ? (extras ?? (await briefExtras(repo, now, rs.tz))).dates : null } : null,
        holiday: await holidayGreeting(repo, today, rs.tz),
      })
    : reminderNotice({
        ids: [...new Set(plan.reminders.map((r) => r.itemId))],
        titles: await titlesOf([...new Set(plan.reminders.map((r) => r.itemId))]),
        ending: plan.reminders.every((r) => r.kind === "end"),
        badge,
      });
  const delivered = await pushAll(repo, payload, now);
  const iso = now.toISOString();
  if (delivered === 0) {
    // Nothing reached a device: leave the reminders unmarked so the next run tries again, and record the failure
    // (it does not count toward the daily cap).
    console.warn("push not delivered; will retry", plan.reminders.length);
    await recordPushFailure(db, iso, plan.brief ? "brief" : "reminder");
    return;
  }
  const stmts = plan.reminders.map((r) =>
    db.prepare(`UPDATE items SET ${r.kind === "start" ? "reminded_start_at" : "reminded_end_at"} = ? WHERE id = ?`).bind(iso, r.itemId),
  );
  await db.batch([
    ...stmts,
    ...(lead ? [db.prepare("UPDATE tips SET pushed_at = ? WHERE id = ? AND pushed_at IS NULL").bind(iso, lead.id)] : []),
    db
      .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_sent', ?, ?)")
      .bind(crypto.randomUUID(), iso, plan.brief ? "brief" : "reminder", JSON.stringify({ items: plan.reminders.length, devices: delivered })),
  ]);
}

/**
 * The suggestion worth leading the day with: something for today (a birthday, an appointment tomorrow, the planner's
 * pick) that has not been pushed yet. Its first step is the line. Never throws: the brief goes out regardless.
 */
async function morningSuggestion(repo: Repo, now: Date, tz: string): Promise<{ id: string; line: string } | null> {
  try {
    const today = civilToIso(civilOf(now, tz));
    const tips = await currentTips(repo, now, tz, 5);
    if (!tips.length) return null;
    const { results } = await repo.db
      .prepare(`SELECT id, expires_on, pushed_at FROM tips WHERE id IN (${tips.map(() => "?").join(",")})`)
      .bind(...tips.map((t) => t.id))
      .all<{ id: string; expires_on: string | null; pushed_at: string | null }>();
    const meta = new Map(results.map((r) => [r.id, r]));
    const t = tips.find((x) => x.steps.length && !meta.get(x.id)?.pushed_at && (meta.get(x.id)?.expires_on ?? "9999") <= today && x.score >= TIP_PUSH_MIN_SCORE);
    return t ? { id: t.id, line: morningLine(t.title, t.steps[0]) } : null;
  } catch (e) {
    console.warn("morning suggestion unavailable", e instanceof Error ? e.message : e);
    return null;
  }
}

/** "Happy Thanksgiving!" on a holiday, else null. Never throws: the brief must go out regardless. */
async function holidayGreeting(repo: Repo, today: CivilDate, tz: string): Promise<string | null> {
  try {
    const h = notableDays(today, today, tz, holidayMode(await getSetting(repo.db, "holidays"))).filter((x) => !x.name.endsWith("(observed)"));
    const lead = h.find((x) => x.kind === "federal") ?? h[0];
    return lead ? holidayLine(lead) : null;
  } catch {
    return null;
  }
}

async function housekeeping(env: Env, now: Date) {
  const db = env.DB;
  const iso = now.toISOString();
  const { results } = await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'challenge:%'").all<{ key: string; value: string }>();
  const expired = results.filter((r) => {
    try {
      return (JSON.parse(r.value) as { exp: number }).exp < now.getTime();
    } catch {
      return true;
    }
  });
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(iso),
    db.prepare("DELETE FROM auth_attempts WHERE at < ?").bind(new Date(now.getTime() - 86400_000).toISOString()),
    db.prepare("DELETE FROM events WHERE type IN ('push_failed', 'push_gone', 'notice') AND at < ?").bind(new Date(now.getTime() - 30 * 86400_000).toISOString()),
    db.prepare("DELETE FROM settings WHERE key LIKE 'review:%' AND key < ?").bind(`review:${new Date(now.getTime() - 60 * 86400_000).toISOString().slice(0, 10)}`),
    db.prepare("DELETE FROM settings WHERE key LIKE 'brief:%' AND key < ?").bind(`brief:${new Date(now.getTime() - 3 * 86400_000).toISOString().slice(0, 10)}`),
    db.prepare("DELETE FROM settings WHERE key LIKE 'plan:%' AND key < ?").bind(`plan:${new Date(now.getTime() - 3 * 86400_000).toISOString().slice(0, 10)}`),
    db.prepare("DELETE FROM settings WHERE key LIKE 'plan\\_runs:%' ESCAPE '\\' AND key < ?").bind(`plan_runs:${new Date(now.getTime() - 3 * 86400_000).toISOString().slice(0, 10)}`),
    ...expired.map((r) => db.prepare("DELETE FROM settings WHERE key = ?").bind(r.key)),
  ]);
  await pruneChat(db, now);
}

/**
 * Weekly backup to R2, kept 8 weeks: a raw snapshot of the tables (see core/snapshot.ts), sealed with DATA_KEY and
 * the object name. Restore with scripts/restore.mjs. Raw rows need no decryption here, so it stays cheap on CPU.
 */
async function backup(repo: Repo, now: Date) {
  const bucket = repo.env.BACKUPS!;
  const name = `backup-${now.toISOString().slice(0, 10)}.json.enc`;
  if (await bucket.head(name)) return;
  const data = utf8(JSON.stringify(await buildSnapshot(repo.db, now)));
  await bucket.put(name, await repo.cipher.sealBytes(data, name));
  await setSetting(repo.db, "backup_last", now.toISOString());
  const list = await bucket.list({ prefix: "backup-" });
  const old = list.objects.map((o) => o.key).sort().slice(0, -8);
  if (old.length) await bucket.delete(old);
}

/** Sunday evening: the weekly review, as one push (ideas are part of it). Counts toward the daily cap like any push. */
async function weeklyReviewPush(repo: Repo, rs: ReturnType<typeof reminderSettings>, now: Date) {
  const db = repo.db;
  if (inQuietHours(now, rs.tz, rs.quietStart, rs.quietEnd)) return;
  const dayStart = startOfLocalDay(civilOf(now, rs.tz), rs.tz).toISOString();
  const sent = await sentToday(db, new Date(dayStart));
  if (sent.includes("review") || sent.length >= rs.dailyCap) return;
  if (await backingOff(repo, now)) return;
  const review = await buildReview(repo, now, rs.tz);
  const c = review.counts;
  if (!c.done && !c.slipped && !c.coming && !c.ideas) return;
  const delivered = await pushAll(repo, { title: "Your week", body: codeSummary(c), url: "/#/review", tag: "review" }, now);
  if (delivered === 0) return recordPushFailure(db, now.toISOString(), "review");
  await db
    .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_sent', 'review', ?)")
    .bind(crypto.randomUUID(), now.toISOString(), JSON.stringify({ devices: delivered }))
    .run();
}

/** A push that reached no device. Kept as an event (not `push_sent`) so the health view can show it. */
/** Pushes for the chat's own messages: same gates as reminders (devices, back-off, quiet hours, the daily cap). */
function talkPusher(repo: Repo, rs: ReturnType<typeof reminderSettings>, now: Date): TalkPush {
  return async (kind, payload) => {
    const db = repo.db;
    if (!(await pushReady(repo)) || (await backingOff(repo, now))) return false;
    if (inQuietHours(now, rs.tz, rs.quietStart, rs.quietEnd)) return false;
    const sent = await sentToday(db, startOfLocalDay(civilOf(now, rs.tz), rs.tz));
    if (sent.length >= rs.dailyCap) return false;
    const iso = now.toISOString();
    const delivered = await pushAll(repo, payload, now);
    if (delivered === 0) {
      await recordPushFailure(db, iso, `talk_${kind}`);
      return false;
    }
    await db
      .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_sent', ?, ?)")
      .bind(crypto.randomUUID(), iso, `talk_${kind}`, JSON.stringify({ devices: delivered }))
      .run();
    return true;
  };
}

async function recordPushFailure(db: D1Database, iso: string, nudge: string): Promise<void> {
  await db
    .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_failed', ?, '{}')")
    .bind(crypto.randomUUID(), iso, nudge)
    .run();
}

/**
 * Every device is failing: wait before the next cron push instead of retrying (and logging a failure) every 5
 * minutes. Pushes you trigger (test, sign-in notice, arrival) are never held.
 */
async function backingOff(repo: Repo, now: Date): Promise<boolean> {
  const { results } = await repo.db.prepare("SELECT fail_count, last_error_at FROM push_subscriptions").all<{ fail_count: number; last_error_at: string | null }>();
  const at = pushRetryAt(results);
  if (at && at > now) {
    console.log("push backing off until", at.toISOString());
    return true;
  }
  return false;
}

/** Push is possible at all: keys set and at least one device. Without it nothing is marked as sent. */
async function pushReady(repo: Repo): Promise<boolean> {
  if (!repo.env.VAPID_PUBLIC_KEY || !repo.env.VAPID_PRIVATE_KEY) return false;
  return !!(await repo.db.prepare("SELECT 1 FROM push_subscriptions LIMIT 1").first());
}

/** Kinds of pushes sent since the local day started. Calendar heads-ups are left out: they don't count toward the cap. */
async function sentToday(db: D1Database, dayStart: Date): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT nudge_type FROM events WHERE type = 'push_sent' AND at >= ? AND COALESCE(nudge_type, '') != 'event'")
    .bind(dayStart.toISOString())
    .all<{ nudge_type: string }>();
  return results.map((r) => r.nudge_type);
}

function briefTimeReached(now: Date, rs: ReturnType<typeof reminderSettings>): boolean {
  if (inQuietHours(now, rs.tz, rs.quietStart, rs.quietEnd)) return false;
  const p = localParts(now, rs.tz);
  const [h, m] = rs.briefTime.split(":").map(Number);
  return p.hour * 60 + p.minute >= h * 60 + m;
}

interface BriefCounts {
  day: string;
  events: { count: number; first: string | null };
  dates: number;
}

interface BriefExtras {
  events: { count: number; first: string | null };
  /** "Emma's birthday today", "Wedding anniversary Tue": important dates today and in the next 3 days. */
  dates: string[];
}

/** A start time as the user reads clocks: "3:00 PM" or "15:00" (see core/units.ts). */
const clockOf = async (repo: Repo, iso: string, tz: string) => clockText(new Date(iso), tz, styleFor(await getSetting(repo.db, "currency")).h12);

/** Today's calendar events and the important dates coming up, for the brief. Never throws: the brief goes out regardless. */
async function briefExtras(repo: Repo, now: Date, tz: string): Promise<BriefExtras> {
  try {
    const day = await daySummary(repo, now, tz, googleEvents(repo));
    const evs = day.today.filter((e) => e.kind === "event");
    const timed = evs.flatMap((e) => (e.kind === "event" && e.at ? [e.at] : [])).sort();
    const soonLimit = civilToIso(addDays(civilOf(now, tz), 3));
    const wd = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" }).format(new Date(`${d}T12:00:00Z`));
    const dates = [
      ...day.today.flatMap((e) => (e.kind === "date" ? [`${e.title} today`] : [])),
      ...day.soon.flatMap((e) => (e.kind === "date" && e.date <= soonLimit ? [`${e.title} ${wd(e.date)}`] : [])),
    ];
    return { events: { count: evs.length, first: timed[0] ? await clockOf(repo, timed[0], tz) : null }, dates };
  } catch (e) {
    console.warn("brief extras unavailable", e instanceof Error ? e.message : e);
    return { events: { count: 0, first: null }, dates: [] };
  }
}

/**
 * A heads-up before each timed calendar event (Google calendars Muninn reads). Marked per start time, so a moved
 * event gets a new one and a retry after a failed push does not send it twice.
 */
async function eventHeadsUps(repo: Repo, rs: ReturnType<typeof reminderSettings>, ns: NudgeSettings, now: Date) {
  if (ns.eventLeadMin <= 0) return;
  const db = repo.db;
  const { results } = await db
    .prepare(
      `SELECT e.id, e.all_day, e.start_at, e.notified_start, e.title_enc, e.location_enc FROM calendar_events e
       JOIN google_calendars c ON c.id = e.calendar_id
       WHERE c.enabled = 1 AND e.all_day = 0 AND e.start_at > ? AND e.start_at <= ? ORDER BY e.start_at LIMIT 10`,
    )
    .bind(now.toISOString(), new Date(now.getTime() + ns.eventLeadMin * 60_000).toISOString())
    .all<EventRow & { title_enc: string; location_enc: string | null }>();
  const due = eventsDue(results, now, rs, ns.eventLeadMin) as (EventRow & { title_enc: string; location_enc: string | null })[];
  if (!due.length) return;
  const showTitles = (await getSetting(db, "push_titles")) !== "0";
  for (const ev of due.slice(0, 3)) {
    let title: string | null = null;
    let location: string | null = null;
    if (showTitles) {
      try {
        title = await repo.cipher.decrypt(ev.title_enc, `calendar_events:${ev.id}:title`);
        location = await repo.cipher.decryptNullable(ev.location_enc, `calendar_events:${ev.id}:location`);
      } catch {
        /* counts only */
      }
    }
    const minutes = Math.max(1, Math.round((Date.parse(ev.start_at) - now.getTime()) / 60_000));
    const delivered = await pushAll(repo, eventNotice({ id: ev.id, title, at: await clockOf(repo, ev.start_at, rs.tz), minutes, location }), now);
    if (delivered === 0) {
      await recordPushFailure(db, now.toISOString(), "event");
      continue;
    }
    await db.batch([
      db.prepare("UPDATE calendar_events SET notified_start = ? WHERE id = ? AND start_at = ?").bind(ev.start_at, ev.id, ev.start_at),
      db
        .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_sent', 'event', ?)")
        .bind(crypto.randomUUID(), now.toISOString(), JSON.stringify({ devices: delivered })),
    ]);
  }
}

/**
 * Once a day at the nudge time, the best suggestion not pushed before (birthday prep, a warranty ending, a debt
 * getting old...). Each tip is pushed at most once; acting on it or dismissing it stays in the app.
 */
async function tipPush(repo: Repo, rs: ReturnType<typeof reminderSettings>, ns: NudgeSettings, now: Date) {
  const db = repo.db;
  const todayIso = civilToIso(civilOf(now, rs.tz));
  const dayStart = startOfLocalDay(civilOf(now, rs.tz), rs.tz);
  const sent = await sentToday(db, dayStart);
  const handled = (await getSetting(db, "nudge_day")) === todayIso || sent.includes("tip");
  if (!tipPushDue({ now, s: rs, n: ns, sentToday: handled, pushesSentToday: sent.length })) return;
  // Whatever happens next, today's suggestion is handled: an empty or failed day is not retried every 5 minutes.
  await setSetting(db, "nudge_day", todayIso);
  const tips = (await currentTips(repo, now, rs.tz, 10)).filter((t) => t.score >= TIP_PUSH_MIN_SCORE);
  if (!tips.length) return;
  const ph = tips.map(() => "?").join(",");
  const { results: pushed } = await db
    .prepare(`SELECT id FROM tips WHERE pushed_at IS NOT NULL AND id IN (${ph})`)
    .bind(...tips.map((t) => t.id))
    .all<{ id: string }>();
  const done = new Set(pushed.map((r) => r.id));
  const tip = tips.find((t) => !done.has(t.id));
  if (!tip) return;
  const showTitles = (await getSetting(db, "push_titles")) !== "0";
  const delivered = await pushAll(repo, tipNotice(showTitles ? { title: tip.title, body: tip.wording ?? tip.body } : { title: null, body: null }), now);
  const iso = now.toISOString();
  if (delivered === 0) return recordPushFailure(db, iso, "tip");
  await db.batch([
    db.prepare("UPDATE tips SET pushed_at = ? WHERE id = ?").bind(iso, tip.id),
    db
      .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_sent', 'tip', ?)")
      .bind(crypto.randomUUID(), iso, JSON.stringify({ rule: tip.rule, devices: delivered })),
  ]);
}
