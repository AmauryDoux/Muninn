// Muninn talks first: the cron writes a morning message, an evening check-in and follow-ups after appointments into
// the chat, and pushes the last two. The words are built by code (core/talk.ts); this file decides when, once each.
import { currentTips, forecastFor } from "./advice";
import { insertMessage, type ChatMeta } from "./chat";
import { itemDay } from "./core/day";
import type { ReminderSettings } from "./core/reminders";
import { eveningMessage, followUpMessage, morningMessage, talkPush } from "./core/talk";
import { addDays, civilOf, civilToIso, inQuietHours, localParts, parseTime } from "./core/time";
import type { EventSource } from "./calendar";
import { getSetting, setSetting } from "./lib/settings";
import { buildPlan } from "./plan";
import type { ItemRow, Repo } from "./repo";

export type TalkKind = "morning" | "evening" | "follow_up";
/** Sends a push if the day's cap and quiet hours allow; true when a device got it. Provided by the cron. */
export type TalkPush = (kind: TalkKind, payload: { title: string; body: string; url: string; tag: string }) => Promise<boolean>;

/** Follow up this long after an appointment's start, and not later than the second number. */
export const FOLLOW_UP_AFTER_MIN = 90;
export const FOLLOW_UP_UNTIL_MIN = 6 * 60;
export const FOLLOW_UPS_PER_DAY = 2;

const minutesOf = (hhmm: string, fallback: number) => {
  const t = parseTime(hhmm);
  return t ? t.h * 60 + t.m : fallback;
};

export async function talkEnabled(repo: Repo): Promise<boolean> {
  return (await getSetting(repo.db, "talk_first")) !== "0";
}

async function say(repo: Repo, text: string, o: { untrusted?: boolean; ids?: string[]; now: Date }): Promise<string> {
  const ids = [...new Set(o.ids ?? [])].slice(0, 8);
  const rows = ids.length
    ? (await repo.db.prepare(`SELECT * FROM items WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<ItemRow>()).results
    : [];
  const meta: ChatMeta = { actions: [], because: [], disclaimer: null, items: await repo.itemViews(rows) };
  return insertMessage(repo, { role: "assistant", text, meta, untrusted: !!o.untrusted, at: o.now.toISOString() });
}

/** Once a day, from the brief time: the day's plan in a few lines. No push of its own: the morning brief is the push. */
export async function morningTalk(repo: Repo, rs: ReminderSettings, now: Date, events?: EventSource): Promise<boolean> {
  const today = civilOf(now, rs.tz);
  const iso = civilToIso(today);
  const p = localParts(now, rs.tz);
  if (p.hour * 60 + p.minute < minutesOf(rs.briefTime, 7 * 60)) return false;
  if ((await getSetting(repo.db, "talk_morning")) === iso) return false;
  await setSetting(repo.db, "talk_morning", iso);
  const plan = await buildPlan(repo, today, now, rs, events);
  const self = (await repo.people()).find((x) => x.relation === "self");
  const tip = (await currentTips(repo, now, rs.tz, 1).catch(() => []))[0] ?? null;
  const f = await forecastFor(repo, iso).catch(() => null);
  const fahrenheit = ((await getSetting(repo.db, "currency")) ?? "USD") === "USD";
  const deg = (c: number) => Math.round(fahrenheit ? (c * 9) / 5 + 32 : c);
  const weather = f ? `${deg(f.tmin)} to ${deg(f.tmax)}°${fahrenheit ? "F" : "C"}${f.rain != null && f.rain >= 40 ? `, ${f.rain}% chance of rain` : ""}` : null;
  const m = morningMessage({
    plan,
    name: self?.name ?? null,
    suggestion: tip ? { title: tip.wording ?? tip.title, steps: tip.steps } : null,
    weather,
    moments: plan.moments.map((x) => x.title),
  });
  if (!m) return false;
  await say(repo, m.text, { untrusted: m.quotesCalendar, ids: m.ids, now });
  return true;
}

/** Once a day at the evening hour: what was due today and is still open. Pushed, within the day's cap. */
export async function eveningTalk(repo: Repo, rs: ReminderSettings, now: Date, push: TalkPush, events?: EventSource): Promise<boolean> {
  const today = civilOf(now, rs.tz);
  const iso = civilToIso(today);
  const p = localParts(now, rs.tz);
  if (p.hour * 60 + p.minute < minutesOf(rs.eveningHour, 19 * 60)) return false;
  if ((await getSetting(repo.db, "talk_evening")) === iso) return false;
  await setSetting(repo.db, "talk_evening", iso);
  const { results } = await repo.db.prepare("SELECT * FROM items WHERE status = 'open' AND kind != 'note' AND (due_at IS NOT NULL OR window_start IS NOT NULL) LIMIT 500").all<ItemRow>();
  const end = new Date(now.getTime() + 60_000).toISOString();
  const open = (await repo.itemViews(results)).filter((v) => {
    if (v.snoozed_until && v.snoozed_until > end) return false;
    const d = itemDay(v, rs.tz);
    return !!d && d.date === iso;
  });
  let first = null;
  try {
    first = (await buildPlan(repo, addDays(today, 1), now, rs, events)).blocks[0] ?? null;
  } catch {
    /* tomorrow's first block is a nicety */
  }
  const text = eveningMessage({ open: open.map((v) => ({ id: v.id, title: v.title })), tomorrowFirst: first });
  if (!text) return false;
  await say(repo, text, { ids: open.map((v) => v.id), now });
  const showTitles = (await getSetting(repo.db, "push_titles")) !== "0";
  await push("evening", { ...talkPush("evening", text, showTitles), url: "/?view=chat", tag: "talk-evening" });
  return true;
}

/** After an appointment or event the user saved: how did it go? At most one per run and two a day. */
export async function followUpTalk(repo: Repo, rs: ReminderSettings, now: Date, push: TalkPush): Promise<boolean> {
  if (inQuietHours(now, rs.tz, rs.quietStart, rs.quietEnd)) return false;
  const from = new Date(now.getTime() - FOLLOW_UP_UNTIL_MIN * 60_000).toISOString();
  const to = new Date(now.getTime() - FOLLOW_UP_AFTER_MIN * 60_000).toISOString();
  const dayStart = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const asked = await repo.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'follow_up_asked' AND at >= ?").bind(dayStart).first<{ n: number }>();
  if ((asked?.n ?? 0) >= FOLLOW_UPS_PER_DAY) return false;
  const row = await repo.db
    .prepare(
      `SELECT * FROM items WHERE due_at >= ? AND due_at <= ? AND status IN ('open', 'done') AND (kind = 'event' OR subtype IN ('appointment', 'occasion'))
       AND id NOT IN (SELECT item_id FROM events WHERE type = 'follow_up_asked' AND item_id IS NOT NULL) ORDER BY due_at LIMIT 1`,
    )
    .bind(from, to)
    .first<ItemRow>();
  if (!row) return false;
  await repo.db.prepare("INSERT INTO events (id, at, type, item_id) VALUES (?, ?, 'follow_up_asked', ?)").bind(crypto.randomUUID(), now.toISOString(), row.id).run();
  const [v] = await repo.itemViews([row]);
  const text = followUpMessage(v.title);
  await say(repo, text, { ids: [v.id], now });
  const showTitles = (await getSetting(repo.db, "push_titles")) !== "0";
  await push("follow_up", { ...talkPush("follow_up", text, showTitles), url: "/?view=chat", tag: `talk-follow-${v.id}` });
  return true;
}
