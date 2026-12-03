// Notification text. Pure: the cron passes decrypted titles only when the user allows titles in pushes.
import { stepLine, type Step } from "./occasions";

const MAX_TITLE = 60;
const MAX_LISTED = 3;

export interface Notice {
  title: string;
  body: string;
  url: string;
  tag: string;
  /** Open items for today plus overdue, for the Home Screen badge. Left out: the badge stays as it is. */
  badge?: number;
}

const clip = (t: string) => (t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE - 1)}…` : t);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "Buy sheets, Call mom and 2 more". */
export function listTitles(titles: string[]): string {
  const shown = titles.slice(0, MAX_LISTED).map(clip);
  const rest = titles.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} and ${rest} more`;
  if (shown.length <= 1) return shown[0] ?? "";
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** One push for every reminder due in this run. One item opens that item; several open Today. */
export function reminderNotice(o: { ids: string[]; titles: string[] | null; ending: boolean; badge: number }): Notice {
  const n = o.ids.length;
  const url = n === 1 ? `/#/item/${o.ids[0]}` : "/?view=today";
  if (o.titles?.length) {
    return { title: o.ending ? "Ending soon" : n === 1 ? "Reminder" : `${n} reminders`, body: listTitles(o.titles), url, tag: "reminder", badge: o.badge };
  }
  return {
    title: "Muninn",
    body: o.ending ? `${plural(n, "item")} ending soon` : `Reminder: ${plural(n, "item")} due`,
    url,
    tag: "reminder",
    badge: o.badge,
  };
}

export interface BriefParts {
  today: number;
  overdue: number;
  /** Titles of overdue then today's items, or null when titles are off. */
  titles: string[] | null;
  /** A greeting for today ("Happy Thanksgiving!"), used as the title. Holiday names are not private. */
  holiday?: string | null;
  /** Timed calendar events today; `first` is the local start of the first one ("09:30"). */
  events?: { count: number; first: string | null } | null;
  /** Important dates in the next few days: titles with their day ("Emma's birthday Tue"), or null when titles are off. */
  dates?: { count: number; titles: string[] | null } | null;
  /** Today's most timely suggestion, one line ("Emma's birthday is today: wake her with candles..."). */
  suggestion?: string | null;
}

/** True when the brief has something worth a push. A day with nothing at all sends nothing. */
export function briefHasContent(b: BriefParts): boolean {
  return b.today + b.overdue > 0 || !!b.events?.count || !!b.dates?.count;
}

/** The morning brief: what is due, today's events and dates coming up, one line each. */
export function briefNotice(o: BriefParts): Notice {
  const lines: string[] = [];
  if (o.today + o.overdue > 0) {
    const counts = [`${o.today} for today`];
    if (o.overdue) counts.push(`${o.overdue} overdue`);
    lines.push(o.titles?.length ? `${counts.join(", ")}: ${listTitles(o.titles)}` : counts.join(", "));
  }
  if (o.events?.count) {
    const n = o.events.count;
    lines.push(n === 1 ? `1 event${o.events.first ? ` at ${o.events.first}` : ""}` : `${n} events${o.events.first ? `, first at ${o.events.first}` : ""}`);
  }
  if (o.dates?.count) lines.push(o.dates.titles?.length ? `Coming up: ${listTitles(o.dates.titles)}` : `${plural(o.dates.count, "date")} coming up`);
  // The suggestion leads: it is the one thing in the brief that asks for action this morning.
  if (o.suggestion) lines.unshift(o.suggestion.length > 140 ? `${o.suggestion.slice(0, 139)}…` : o.suggestion);
  return { title: o.holiday || "Morning brief", body: lines.join("\n"), url: "/?view=brief", tag: "brief", badge: o.today + o.overdue };
}

/** "Emma's birthday is today. This morning: wake Emma with candles on the cake and sing". */
export function morningLine(title: string, step: Step): string {
  return `${title}. ${stepLine(step)}`;
}

/** The daily suggestion: one tip, pushed once. Opens Today, where the tip can be acted on or dismissed. */
export function tipNotice(o: { title: string | null; body: string | null }): Notice {
  if (!o.title) return { title: "Muninn", body: "A suggestion is waiting for you", url: "/", tag: "tip" };
  return { title: clip(o.title), body: (o.body ?? "").slice(0, 240), url: "/", tag: "tip" };
}

/** A heads-up before a calendar event. `at` is the local start ("09:30"), `minutes` how far away it is. */
export function eventNotice(o: { id: string; title: string | null; at: string; minutes: number; location: string | null }): Notice {
  const when = `${o.at}, in ${o.minutes <= 1 ? "1 minute" : `${o.minutes} minutes`}`;
  if (!o.title) return { title: "Event soon", body: `Starts ${when}`, url: "/?view=upcoming", tag: `event-${o.id}` };
  const body = o.location ? `${when}\n${clip(o.location)}` : when;
  return { title: clip(o.title), body, url: "/?view=upcoming", tag: `event-${o.id}` };
}
