// Pure planning for the proactive pushes that are not item reminders: the daily suggestion and calendar heads-ups.
// No I/O: the cron feeds rows in (see worker/scheduled.ts).
import { inQuietHours, localParts, parseTime } from "./time";
import type { ReminderSettings } from "./reminders";

export interface NudgeSettings {
  /** Push the best new suggestion once a day. */
  tipsPush: boolean;
  /** Local time for the daily suggestion, "12:30". */
  nudgeTime: string;
  /** Minutes before a timed calendar event to send a heads-up; 0 turns them off. */
  eventLeadMin: number;
}

export const DEFAULT_NUDGE_SETTINGS: NudgeSettings = { tipsPush: true, nudgeTime: "12:30", eventLeadMin: 15 };

/** Allowed heads-up leads, in minutes. The cron runs every 5 minutes, so finer steps would not be kept. */
export const EVENT_LEADS = [0, 5, 10, 15, 30, 60] as const;

/** A suggestion is pushed only when it scores at least this (after the user's feedback weighting). */
export const TIP_PUSH_MIN_SCORE = 50;

export function nudgeSettings(m: Map<string, string>): NudgeSettings {
  const d = DEFAULT_NUDGE_SETTINGS;
  const lead = Number(m.get("event_lead_min") ?? d.eventLeadMin);
  return {
    tipsPush: m.get("tips_push") !== "0" && m.get("tips_enabled") !== "0",
    nudgeTime: parseTime(m.get("nudge_time") ?? "") ? m.get("nudge_time")! : d.nudgeTime,
    eventLeadMin: (EVENT_LEADS as readonly number[]).includes(lead) ? lead : d.eventLeadMin,
  };
}

/** Whether the daily suggestion should go out in this run. */
export function tipPushDue(a: { now: Date; s: ReminderSettings; n: NudgeSettings; sentToday: boolean; pushesSentToday: number }): boolean {
  const { now, s, n } = a;
  if (!n.tipsPush || a.sentToday || a.pushesSentToday >= s.dailyCap) return false;
  if (inQuietHours(now, s.tz, s.quietStart, s.quietEnd)) return false;
  const t = parseTime(n.nudgeTime)!;
  const p = localParts(now, s.tz);
  return p.hour * 60 + p.minute >= t.h * 60 + t.m;
}

export interface EventRow {
  id: string;
  all_day: number;
  start_at: string;
  notified_start: string | null;
}

/**
 * Timed events starting within the lead time that have not had a heads-up for this start time. Not held back by the
 * daily cap (a meeting reminder that never comes is worse than one push too many), but quiet hours still apply: a
 * heads-up held until morning would be too late to matter, so it is skipped, not delayed.
 */
export function eventsDue(rows: EventRow[], now: Date, s: ReminderSettings, leadMin: number): EventRow[] {
  if (leadMin <= 0 || inQuietHours(now, s.tz, s.quietStart, s.quietEnd)) return [];
  const t = now.getTime();
  return rows.filter((r) => {
    if (r.all_day || r.notified_start === r.start_at) return false;
    const start = Date.parse(r.start_at);
    return Number.isFinite(start) && start > t && start - t <= leadMin * 60_000;
  });
}

/**
 * Why a push service refused a message, in words the user can act on from their phone. Status 0: it never got
 * an answer. Statuses from RFC 8030, Apple's and Google's push documentation.
 */
export function pushErrorText(status: number): string {
  if (status === 0) return "Could not reach the push service; Muninn will try again.";
  if (status === 403 || status === 401)
    return "The push key changed since this device turned notifications on. Open Muninn on it and turn notifications on again.";
  if (status === 404 || status === 410) return "This device turned notifications off. Open Muninn on it and turn them on again.";
  if (status === 413) return "The message was too large.";
  if (status === 429) return "The push service is limiting messages; Muninn will try again.";
  if (status >= 500) return "The push service is having trouble; Muninn will try again.";
  return `The push service refused the message (HTTP ${status}).`;
}

/** First retry after a failed push waits one cron run; each further failure doubles the wait, up to an hour. */
const BACKOFF_BASE_MIN = 5;
const BACKOFF_MAX_MIN = 60;

/**
 * When the cron may try pushing again after every device failed. Null: push now. While any device is healthy
 * (fail_count 0, which a fresh subscribe also sets) there is no wait, so a fixed phone gets pushes at once.
 * Otherwise the wait grows with the healthiest device's failure count, from its last failure.
 */
export function pushRetryAt(devices: { fail_count: number; last_error_at: string | null }[]): Date | null {
  if (!devices.length || devices.some((d) => !d.fail_count)) return null;
  const fails = Math.min(...devices.map((d) => d.fail_count));
  const last = Math.max(...devices.map((d) => (d.last_error_at ? Date.parse(d.last_error_at) : 0)));
  if (!last) return null;
  const waitMin = Math.min(BACKOFF_MAX_MIN, BACKOFF_BASE_MIN * 2 ** (fails - 1));
  return new Date(last + waitMin * 60_000);
}
