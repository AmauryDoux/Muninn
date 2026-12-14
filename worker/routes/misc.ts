import { DEFAULT_REMINDER_SETTINGS } from "../core/reminders";
import { DEFAULT_AI_BUDGET_USD, monthSpend, transcribe } from "../ai";
import { summarize, type UsageRow } from "../core/costs";
import { groupItems } from "../core/group";
import type { ReminderSettings } from "../core/reminders";
import { addDays, civilOf, civilToIso, inQuietHours, isValidTimeZone, startOfLocalDay, type CivilDate } from "../core/time";
import { HttpError, json, readJson, str } from "../lib/http";
import { USER_SETTING_KEYS, getSettingsMap, setSetting } from "../lib/settings";
import { ulid } from "../lib/ulid";
import { clockText, styleOf } from "../core/units";
import { toB64url } from "../lib/b64";
import { readCookie, requireFresh, type Session } from "../auth";
import { keepsNotice, recordNotice, unreadCount } from "../inbox";
import { isAllowedPushEndpoint, sendPush, vapidKeysMatch } from "../lib/webpush";
import { DEFAULT_NUDGE_SETTINGS, EVENT_LEADS, pushErrorText } from "../core/nudges";
import type { ItemRow, Repo } from "../repo";
import { briefText, type BriefExtras } from "../brief";
import { daySummary, type DaySummary, type EventSource } from "../calendar";
import { currentTips, planPending } from "../advice";

// ---- push ----

/**
 * HttpOnly cookie set when a browser turns notifications on after a fresh sign-in check. It lets that same browser
 * turn them back on later (Apple dropped the subscription, the push key changed, the user flipped the switch) without
 * another Face ID prompt. A stolen session cookie alone can't add a new browser: it would need this cookie too, which
 * only that browser holds. Value: random id + HMAC under DATA_KEY.
 */
export const PUSH_DEVICE_COOKIE = "muninn_push";
const PUSH_DEVICE_MAX_AGE = 400 * 86400; // the longest browsers keep a cookie

/**
 * What the device cookie's MAC covers. "Sign out all devices" bumps `push_device_version`, which voids every device
 * cookie handed out before. Version 1 (never bumped) keeps the original format, so existing cookies stay valid.
 */
async function pushDeviceMessage(db: D1Database, id: string): Promise<string> {
  const v = Number((await getSettingsMap(db)).get("push_device_version") ?? "1");
  return v > 1 ? `push-device:v${v}:${id}` : `push-device:${id}`;
}

export async function trustedPushDevice(repo: Repo, req: Request): Promise<boolean> {
  const v = readCookie(req, PUSH_DEVICE_COOKIE);
  const m = v ? /^([A-Za-z0-9_-]{16,64})\.([A-Za-z0-9_-]{16,128})$/.exec(v) : null;
  return !!m && (await repo.cipher.macVerify(await pushDeviceMessage(repo.db, m[1]), m[2]));
}

async function pushDeviceCookie(repo: Repo): Promise<string> {
  const id = toB64url(crypto.getRandomValues(new Uint8Array(18)));
  const mac = await repo.cipher.mac(await pushDeviceMessage(repo.db, id));
  return `${PUSH_DEVICE_COOKIE}=${id}.${mac}; Path=/api/push; HttpOnly; Secure; SameSite=Strict; Max-Age=${PUSH_DEVICE_MAX_AGE}`;
}

export async function subscribePush(repo: Repo, req: Request, sessionHash: string | null = null): Promise<Response> {
  const trusted = await trustedPushDevice(repo, req);
  const b = await readJson<{ endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; device_label?: unknown }>(req);
  const endpoint = str(b.endpoint, "endpoint", 1000);
  if (!isAllowedPushEndpoint(endpoint)) throw new HttpError(400, "unsupported_push_service");
  const p256dh = str(b.keys?.p256dh, "p256dh", 200);
  const auth = str(b.keys?.auth, "auth", 100);
  const label = str(b.device_label, "device_label", 60, { optional: true }) || null;
  await repo.db
    .prepare(
      `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, device_label, created_at, session_hash) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, device_label = excluded.device_label,
         last_error = NULL, last_error_at = NULL, fail_count = 0, session_hash = excluded.session_hash`,
    )
    .bind(ulid(), endpoint, p256dh, auth, label, new Date().toISOString(), sessionHash)
    .run();
  // Hand out the device cookie once (the caller passed the fresh check); keep an existing one.
  return json({ ok: true }, 200, trusted ? {} : { "Set-Cookie": await pushDeviceCookie(repo) });
}

export async function unsubscribePush(repo: Repo, req: Request): Promise<Response> {
  const b = await readJson<{ endpoint?: unknown }>(req);
  await repo.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(str(b.endpoint, "endpoint", 1000)).run();
  return json({ ok: true });
}

export async function listDevices(repo: Repo): Promise<Response> {
  const { results } = await repo.db.prepare("SELECT id, device_label, created_at, last_ok_at, last_error, last_error_at FROM push_subscriptions ORDER BY created_at").all();
  return json({ devices: results });
}

export async function deleteDevice(repo: Repo, id: string): Promise<Response> {
  await repo.db.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  /** Open items for today plus overdue, for the Home Screen icon badge. */
  badge?: number;
}

/**
 * Push to every device now. Payloads are end-to-end encrypted to the device (RFC 8291): Apple and Google relay them
 * but cannot read them. Item titles are included only when the user allows it (`push_titles`).
 */
export interface PushOutcome {
  /** Devices that accepted the message. */
  delivered: number;
  /** One line per device that did not, in words the user can act on. */
  failures: { device: string | null; status: number; error: string }[];
}

export async function pushToDevices(repo: Repo, payload: PushPayload, now = new Date()): Promise<PushOutcome> {
  const env = repo.env;
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    console.warn("VAPID keys not configured; push skipped");
    return { delivered: 0, failures: [] };
  }
  const { results } = await repo.db
    .prepare("SELECT id, endpoint, p256dh, auth, device_label FROM push_subscriptions")
    .all<{ id: string; endpoint: string; p256dh: string; auth: string; device_label: string | null }>();
  const iso = now.toISOString();
  const out: PushOutcome = { delivered: 0, failures: [] };
  if (!results.length) return out;
  // The Home Screen badge counts unread notifications, this one included, and the app clears it once they're seen.
  const kept = keepsNotice(payload.tag);
  if (kept) payload = { ...payload, badge: (await unreadCount(repo)) + 1 };
  for (const s of results) {
    let status = 0;
    try {
      const r = await sendPush(s, payload, { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT });
      if (r.ok) {
        out.delivered++;
        await repo.db.prepare("UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL, fail_count = 0 WHERE id = ?").bind(iso, s.id).run();
        continue;
      }
      status = r.status;
      if (r.gone) {
        // The endpoint is dead for good. Keep a trace so the app can say why the device disappeared.
        await repo.db.batch([
          repo.db.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(s.id),
          repo.db
            .prepare("INSERT INTO events (id, at, type, nudge_type, payload_json) VALUES (?, ?, 'push_gone', NULL, ?)")
            .bind(crypto.randomUUID(), iso, JSON.stringify({ device: s.device_label, status })),
        ]);
        out.failures.push({ device: s.device_label, status, error: pushErrorText(status) });
        continue;
      }
      console.warn("push failed", status);
    } catch (e) {
      console.warn("push error", e instanceof Error ? e.message : e);
    }
    const error = pushErrorText(status);
    out.failures.push({ device: s.device_label, status, error });
    await repo.db
      .prepare("UPDATE push_subscriptions SET last_error = ?, last_error_at = ?, fail_count = fail_count + 1 WHERE id = ?")
      .bind(error, iso, s.id)
      .run();
  }
  if (kept && out.delivered > 0) {
    try {
      await recordNotice(repo, payload, now);
    } catch (e) {
      console.warn("inbox record failed", e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/** Push to every device now; returns how many accepted it. */
export async function pushAll(repo: Repo, payload: PushPayload, now = new Date()): Promise<number> {
  return (await pushToDevices(repo, payload, now)).delivered;
}

export async function testPush(repo: Repo): Promise<Response> {
  const r = await pushToDevices(repo, { title: "Muninn", body: "Notifications are on. This is what a reminder looks like.", url: "/", tag: "test" });
  return json({ sent: r.delivered, errors: r.failures.map((f) => `${f.device ?? "Device"}: ${f.error}`) });
}

/**
 * Is this browser's subscription one the server knows? Lets the app notice, on every launch and without a fresh
 * sign-in, that a device stopped getting pushes. Needs the subscription's auth secret, which only that browser
 * holds, so a session cannot probe for other devices. Read-only.
 */
export async function checkPush(repo: Repo, req: Request): Promise<Response> {
  const b = await readJson<{ endpoint?: unknown; auth?: unknown }>(req);
  const endpoint = str(b.endpoint, "endpoint", 1000);
  const auth = str(b.auth, "auth", 100);
  const row = await repo.db
    .prepare("SELECT auth, last_error FROM push_subscriptions WHERE endpoint = ?")
    .bind(endpoint)
    .first<{ auth: string; last_error: string | null }>();
  const known = !!row && timingSafeEqualStr(row.auth, auth);
  return json({ known, error: known ? row!.last_error : null });
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ---- settings ----

export async function getSettings(repo: Repo): Promise<Response> {
  const m = await getSettingsMap(repo.db);
  const out: Record<string, string | null> = {};
  // Show the values in effect, defaults included, so the form never looks empty.
  const d = DEFAULT_REMINDER_SETTINGS;
  const defaults: Record<string, string> = {
    quiet_start: d.quietStart,
    quiet_end: d.quietEnd,
    daily_cap: String(d.dailyCap),
    brief_time: d.briefTime,
    start_hour: d.startHour,
    evening_hour: d.eveningHour,
    currency: "USD",
    tips_enabled: "1",
    tips_ai: "0",
    push_titles: "1",
    ai_budget_usd: String(DEFAULT_AI_BUDGET_USD),
    tz_follow: "0",
    holidays: "all",
    tips_push: DEFAULT_NUDGE_SETTINGS.tipsPush ? "1" : "0",
    nudge_time: DEFAULT_NUDGE_SETTINGS.nudgeTime,
    event_lead_min: String(DEFAULT_NUDGE_SETTINGS.eventLeadMin),
    talk_first: "1",
    temp_unit: "auto",
    clock: "auto",
    talk_morning_on: "1",
    talk_evening_on: "1",
    talk_followup_on: "1",
    review_push: "1",
  };
  for (const k of USER_SETTING_KEYS) out[k] = m.get(k) ?? defaults[k] ?? null;
  return json({ settings: out, vapid_public_key: repo.env.VAPID_PUBLIC_KEY || null, vectorize: !!repo.env.VECTORIZE });
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** On/off switches for each kind of message Muninn sends on its own. */
const ON_OFF = new Set<string>(["talk_morning_on", "talk_evening_on", "talk_followup_on", "review_push"]);

export async function putSettings(repo: Repo, req: Request, session?: Session): Promise<Response> {
  const b = await readJson<Record<string, unknown>>(req);
  // Raising the AI budget needs a fresh Face ID or password check: otherwise a stolen session could lift the cap and
  // spend up to the maximum. Lowering it, or saving the same value, needs nothing.
  if (b.ai_budget_usd !== undefined && session) {
    const current = Number((await getSettingsMap(repo.db)).get("ai_budget_usd") ?? DEFAULT_AI_BUDGET_USD);
    if (Number(b.ai_budget_usd) > current) requireFresh(session);
  }
  for (const k of USER_SETTING_KEYS) {
    const v = b[k];
    if (v === undefined) continue;
    const s = str(v, k, 64);
    let val = s;
    if (k === "tz") {
      if (!isValidTimeZone(s)) throw new HttpError(400, "bad_tz");
    } else if (k === "daily_cap") {
      if (!/^(?:[0-9]|10)$/.test(s)) throw new HttpError(400, "bad_daily_cap");
    } else if (k === "currency") {
      val = s.toUpperCase();
      if (!/^[A-Z]{3}$/.test(val)) throw new HttpError(400, "bad_currency");
    } else if (k === "home_lat" || k === "home_lon") {
      // Rounded to 2 decimals (about 1 km): enough for a forecast, less precise than a home address.
      const n = Number(s);
      const lim = k === "home_lat" ? 90 : 180;
      if (s === "" || !Number.isFinite(n) || Math.abs(n) > lim) throw new HttpError(400, `bad_${k}`);
      val = n.toFixed(2);
    } else if (k === "ai_budget_usd") {
      const n = Number(s);
      if (!/^\d+(\.\d{1,2})?$/.test(s) || n < 0.1 || n > 100) throw new HttpError(400, "bad_ai_budget_usd", "Use an amount from 0.10 to 100.");
    } else if (k === "holidays") {
      if (s !== "all" && s !== "federal" && s !== "off") throw new HttpError(400, "bad_holidays");
    } else if (k === "temp_unit" || k === "clock") {
      if (!(k === "temp_unit" ? ["auto", "F", "C"] : ["auto", "12", "24"]).includes(s)) throw new HttpError(400, `bad_${k}`);
    } else if (k === "event_lead_min") {
      if (!(EVENT_LEADS as readonly number[]).includes(Number(s)) || !/^\d+$/.test(s)) throw new HttpError(400, "bad_event_lead_min");
    } else if (k === "tips_enabled" || k === "tips_ai" || k === "push_titles" || k === "tz_follow" || k === "tips_push" || k === "talk_first" || ON_OFF.has(k)) {
      if (s !== "0" && s !== "1") throw new HttpError(400, `bad_${k}`);
    } else if (!HHMM.test(s)) throw new HttpError(400, `bad_${k}`);
    await setSetting(repo.db, k, val);
  }
  return getSettings(repo);
}

// ---- voice ----

const MAX_AUDIO = 4 * 1024 * 1024;

export async function transcribeAudio(repo: Repo, req: Request): Promise<Response> {
  const ct = req.headers.get("Content-Type") ?? "";
  if (!/^audio\/(webm|mp4|mpeg|ogg|wav|x-m4a|aac)/.test(ct)) throw new HttpError(415, "audio_required");
  const len = Number(req.headers.get("Content-Length") ?? "0");
  if (len > MAX_AUDIO) throw new HttpError(413, "too_large");
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_AUDIO) throw new HttpError(413, "too_large");
  if (!buf.byteLength) throw new HttpError(400, "empty");
  const text = await transcribe(repo.env, buf);
  return json({ text: text.slice(0, 2000) });
}

// ---- brief ----

export async function getBrief(repo: Repo, rs: ReminderSettings, events?: EventSource): Promise<Response> {
  const now = new Date();
  const today = civilOf(now, rs.tz);
  const dayStart = startOfLocalDay(today, rs.tz);
  const dayEnd = startOfLocalDay(addDays(today, 1), rs.tz);
  const { results } = await repo.db.prepare("SELECT * FROM items WHERE status = 'open' LIMIT 500").all<ItemRow>();
  const views = await repo.itemViews(results);
  const g = groupItems(views, now, dayStart, dayEnd);
  const stale = await repo.db
    .prepare("SELECT id, subject_type, subject_id, key FROM facts WHERE active = 1 AND review_after IS NOT NULL AND review_after < ? LIMIT 1")
    .bind(now.toISOString())
    .first<{ id: string; subject_type: string; subject_id: string | null; key: string }>();
  let day: DaySummary | null = null;
  try {
    day = await daySummary(repo, now, rs.tz, events);
  } catch (e) {
    console.warn("day summary failed", e instanceof Error ? e.message : e);
  }
  let tips: Awaited<ReturnType<typeof currentTips>> = [];
  try {
    tips = await currentTips(repo, now, rs.tz);
  } catch (e) {
    console.warn("tips failed", e instanceof Error ? e.message : e);
  }
  // The summary reads the whole day, so it is rewritten when any of it changes.
  const done = await repo.db
    .prepare("SELECT COUNT(*) AS n FROM items WHERE status = 'done' AND updated_at >= ? AND updated_at < ?")
    .bind(dayStart.toISOString(), dayEnd.toISOString())
    .first<{ n: number }>();
  const evs = (day?.today ?? []).flatMap((e) => (e.kind === "event" ? [e] : []));
  const timed = evs.filter((e) => !e.all_day && e.at).map((e) => e.at!).sort();
  const { h12 } = styleOf(await getSettingsMap(repo.db));
  const hm = (iso: string) => clockText(new Date(iso), rs.tz, h12);
  const extras: BriefExtras = {
    dates: (day?.today ?? []).flatMap((e) => (e.kind === "date" ? [e.title] : [])),
    holidays: (day?.today ?? []).flatMap((e) => (e.kind === "holiday" ? [e.title] : [])),
    events: { count: evs.length, first: timed.length ? hm(timed[0]) : null },
    done: done?.n ?? 0,
    suggestion: tips[0] ? (tips[0].wording ?? tips[0].title) : null,
    soon: soonDates(day, today),
  };
  const text = await briefText(repo, civilToIso(today), g.today, g.overdue, rs.tz, extras);
  return json({
    date: civilToIso(today),
    summary: text,
    day,
    tips,
    today: g.today,
    overdue: g.overdue,
    stale_fact: stale,
    quiet_now: inQuietHours(now, rs.tz, rs.quietStart, rs.quietEnd),
    // A new day plan is on its way (the data changed since the last one): the app checks back until it lands.
    updating: await planPending(repo, now, rs.tz).catch(() => false),
  });
}

const weekday = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(new Date(`${iso}T12:00:00Z`));

/** People's dates in the next 3 days, named with their day ("Lauren's birthday on Saturday"), at most 3. */
export function soonDates(day: DaySummary | null, today: CivilDate): string[] {
  const until = civilToIso(addDays(today, 3));
  const tomorrow = civilToIso(addDays(today, 1));
  return (day?.soon ?? [])
    .filter((e) => e.kind === "date" && e.date <= until)
    .slice(0, 3)
    .map((e) => `${e.title} ${e.date === tomorrow ? "tomorrow" : `on ${weekday(e.date)}`}`);
}

// ---- AI usage and cost ----

/** Usage for one calendar month (UTC), with an estimated dollar cost per feature. */
export async function getUsage(repo: Repo, url: URL): Promise<Response> {
  const month = url.searchParams.get("month") ?? new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "bad_month");
  const [y, m] = month.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1)).toISOString();
  const end = new Date(Date.UTC(y, m, 1)).toISOString();
  const { results } = await repo.db
    .prepare("SELECT payload_json FROM events WHERE type = 'model_usage' AND at >= ? AND at < ?")
    .bind(start, end)
    .all<{ payload_json: string }>();
  const rows = results.map((r) => JSON.parse(r.payload_json) as UsageRow);
  // Latest AI failure and the latest success, so the phone can show whether the AI works right now.
  const lastErr = await repo.db
    .prepare("SELECT at, payload_json FROM events WHERE type = 'model_error' ORDER BY at DESC LIMIT 1")
    .first<{ at: string; payload_json: string }>();
  const lastOk = await repo.db.prepare("SELECT at FROM events WHERE type = 'model_usage' ORDER BY at DESC LIMIT 1").first<{ at: string }>();
  const err = lastErr ? (JSON.parse(lastErr.payload_json) as { job: string; status: number | null; message: string }) : null;
  return json({
    month,
    ...summarize(rows),
    last_error: err ? { at: lastErr!.at, job: err.job, status: err.status, message: err.message } : null,
    last_success_at: lastOk?.at ?? null,
  });
}

// ---- health ----

/**
 * What the phone needs to tell whether Muninn is working without `wrangler tail`: the cron's last run, push delivery,
 * AI spend against the budget, search coverage and the last backup.
 */
export async function getHealth(repo: Repo): Promise<Response> {
  const db = repo.db;
  const m = await getSettingsMap(db);
  const week = new Date(Date.now() - 7 * 86400_000).toISOString();
  const [lastPush, pushFailed, aiErrors, devices, missingVectors, failing, gone] = await Promise.all([
    db.prepare("SELECT MAX(last_ok_at) AS at FROM push_subscriptions").first<{ at: string | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'push_failed' AND at >= ?").bind(week).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'model_error' AND at >= ?").bind(week).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first<{ n: number }>(),
    // Same scope as the cron jobs that fill them (worker/vectors.ts): items from a note, and items with no note
    // (Life forms, triggers) that aren't dropped.
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM items i JOIN captures c ON c.id = i.capture_id WHERE NOT EXISTS (SELECT 1 FROM capture_vectors v WHERE v.capture_id = i.capture_id))
              + (SELECT COUNT(*) FROM items i WHERE i.capture_id IS NULL AND i.status != 'dropped' AND NOT EXISTS (SELECT 1 FROM item_vectors v WHERE v.item_id = i.id)) AS n`,
      )
      .first<{ n: number }>(),
    // Devices whose last attempt failed (a success resets fail_count).
    db.prepare("SELECT device_label, last_error FROM push_subscriptions WHERE fail_count > 0 ORDER BY last_error_at DESC LIMIT 1").first<{ device_label: string | null; last_error: string | null }>(),
    db.prepare("SELECT at, payload_json FROM events WHERE type = 'push_gone' AND at >= ? ORDER BY at DESC LIMIT 1").bind(week).first<{ at: string; payload_json: string | null }>(),
  ]);
  const configured = !!(repo.env.VAPID_PUBLIC_KEY && repo.env.VAPID_PRIVATE_KEY);
  let goneDevice: string | null = null;
  try {
    goneDevice = gone?.payload_json ? ((JSON.parse(gone.payload_json) as { device?: string | null }).device ?? null) : null;
  } catch {
    /* keep null */
  }
  return json({
    cron_last_run: m.get("cron_last_run") ?? null,
    push: {
      configured,
      // Only checked when both halves are set: a wrong pair is the one failure no device can fix.
      keys_match: configured ? await vapidKeysMatch({ publicKey: repo.env.VAPID_PUBLIC_KEY, privateKey: repo.env.VAPID_PRIVATE_KEY! }) : null,
      devices: devices?.n ?? 0,
      failing: failing ? { device: failing.device_label, error: failing.last_error } : null,
      removed: gone ? { device: goneDevice, at: gone.at } : null,
      tz: m.get("tz") ?? null,
      last_delivered_at: lastPush?.at ?? null,
      failed_7d: pushFailed?.n ?? 0,
    },
    ai: {
      spent_month_usd: await monthSpend(db),
      budget_usd: Number(m.get("ai_budget_usd") ?? DEFAULT_AI_BUDGET_USD),
      errors_7d: aiErrors?.n ?? 0,
    },
    search: { vectorize: !!repo.env.VECTORIZE, items_without_vector: missingVectors?.n ?? 0 },
    backup: { configured: !!repo.env.BACKUPS, last_at: m.get("backup_last") ?? null },
  });
}

// ---- export ----

export async function exportAll(repo: Repo): Promise<Response> {
  const data = await buildExport(repo);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="muninn-export-${data.exported_at.slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function buildExport(repo: Repo) {
  const c = repo.cipher;
  const db = repo.db;
  const { results: captures } = await db.prepare("SELECT * FROM captures ORDER BY created_at").all<Record<string, string | null>>();
  const { results: items } = await db.prepare("SELECT * FROM items ORDER BY created_at").all<ItemRow>();
  const { results: facts } = await db.prepare("SELECT * FROM facts ORDER BY created_at").all<Record<string, string | number | null>>();
  const { results: patterns } = await db.prepare("SELECT * FROM patterns").all();
  const { results: links } = await db.prepare("SELECT * FROM links").all();
  const { results: triggerRows } = await db.prepare("SELECT * FROM triggers").all<Record<string, string | number | null>>();
  const triggers = await Promise.all(
    triggerRows.map(async ({ payload_enc, ...t }) => ({ ...t, payload: payload_enc ? JSON.parse(await c.decrypt(String(payload_enc), `triggers:${t.id}:payload`)) : null })),
  );
  const { results: tipRows } = await db.prepare("SELECT * FROM tips").all<Record<string, string | number | null>>();
  const tips = await Promise.all(
    tipRows.map(async ({ content_enc, wording_enc, ...t }) => ({
      ...t,
      content: JSON.parse(await c.decrypt(String(content_enc), `tips:${t.id}:content`)),
      wording: wording_enc ? await c.decrypt(String(wording_enc), `tips:${t.id}:wording`) : null,
    })),
  );
  const decNamed = async (table: string, rows: Record<string, string | null>[]) =>
    Promise.all(
      rows.map(async ({ name_enc, attrs_enc, ...rest }) => ({
        ...rest,
        name: await c.decrypt(name_enc!, `${table}:${rest.id}:name`),
        attrs: attrs_enc ? JSON.parse(await c.decrypt(attrs_enc, `${table}:${rest.id}:attrs`)) : null,
      })),
    );
  const things = await decNamed("things", (await db.prepare("SELECT * FROM things").all<Record<string, string | null>>()).results);
  const places = await decNamed("places", (await db.prepare("SELECT * FROM places").all<Record<string, string | null>>()).results);
  const { results: events } = await db.prepare("SELECT id, at, type, item_id, nudge_type, payload_json FROM events ORDER BY at").all();
  const settings = await getSettingsMap(db);
  const { results: chatRows } = await db.prepare("SELECT id, role, text_enc, created_at FROM chat_messages ORDER BY id").all<{ id: string; role: string; text_enc: string; created_at: string }>();
  const chatSummary = settings.get("chat_summary");
  const { results: listRows } = await db.prepare("SELECT * FROM lists ORDER BY position").all<Record<string, string | number | null>>();
  const { results: entryRows } = await db.prepare("SELECT * FROM list_entries ORDER BY position").all<Record<string, string | number | null>>();
  const lists = await Promise.all(listRows.map(async ({ name_enc, ...l }) => ({ ...l, name: await c.decrypt(String(name_enc), `lists:${l.id}:name`) })));
  const listEntries = await Promise.all(entryRows.map(async ({ text_enc, ...e }) => ({ ...e, text: await c.decrypt(String(text_enc), `list_entries:${e.id}:text`) })));
  return {
    format: "muninn-export",
    version: 2,
    lists,
    list_entries: listEntries,
    exported_at: new Date().toISOString(),
    settings: Object.fromEntries(USER_SETTING_KEYS.map((k) => [k, settings.get(k) ?? null])),
    people: await repo.people(),
    captures: await Promise.all(
      captures.map(async (r) => ({
        id: r.id,
        created_at: r.created_at,
        source: r.source,
        raw_text: await c.decrypt(r.raw_text_enc!, `captures:${r.id}:raw_text`),
        parse: r.parse_enc ? JSON.parse(await c.decrypt(r.parse_enc, `captures:${r.id}:parse`)) : null,
        parser_version: r.parser_version,
        model: r.model,
      })),
    ),
    items: await Promise.all(
      items.map(async (r) => {
        const { title_enc, details_enc, attrs_enc, ...rest } = r;
        return {
          ...rest,
          title: await c.decrypt(title_enc, `items:${r.id}:title`),
          details: await c.decryptNullable(details_enc, `items:${r.id}:details`),
          attrs: attrs_enc ? JSON.parse(await c.decrypt(attrs_enc, `items:${r.id}:attrs`)) : null,
        };
      }),
    ),
    facts: await Promise.all(
      facts.map(async (f) => {
        const { value_enc, ...rest } = f;
        return { ...rest, value: await c.decrypt(String(value_enc), `facts:${f.id}:value`) };
      }),
    ),
    things,
    places,
    links,
    triggers,
    tips,
    patterns,
    events,
    chat: {
      summary: chatSummary ? await c.decrypt(chatSummary, "chat_summary").catch(() => null) : null,
      messages: await Promise.all(chatRows.map(async (m) => ({ id: m.id, role: m.role, created_at: m.created_at, text: await c.decrypt(m.text_enc, `chat_messages:${m.id}:text`) }))),
    },
  };
}
