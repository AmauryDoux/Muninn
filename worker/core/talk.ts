// Muninn talks first: the messages it writes into the chat on its own, built by code from the day plan, open items
// and suggestions. Pure, so every line is tested and costs nothing. The cron decides when (worker/talk.ts).
import { hhmm, type Block, type DayPlan } from "./dayplan";

export interface TalkItem {
  id: string;
  title: string;
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** "9:00 Soccer practice", "12:00 Target run (3 things)": one line per block, as the morning message lists them. */
export function blockLine(b: Block): string {
  const at = hhmm(b.start);
  switch (b.kind) {
    case "errands":
      return `${at} ${b.place} run (${b.stops.length === 1 ? clip(b.stops[0].title, 40) : `${b.stops.length} things`})`;
    case "review":
      return `${at} weekly review`;
    default:
      return `${at} ${clip(b.title)}`;
  }
}

export interface Morning {
  text: string;
  /** True when the text quotes calendar event titles (written by other people): the chat treats it as untrusted. */
  quotesCalendar: boolean;
  /** Item ids the message mentions, so the user can say "done with the first one" and the model knows the id. */
  ids: string[];
}

/**
 * The morning message: what is on today in order, what did not fit, today's best suggestion with its first step,
 * then an invitation to change it. Null on an empty day with nothing to suggest.
 */
export function morningMessage(o: {
  plan: DayPlan;
  name: string | null;
  suggestion: { title: string; steps: { when: string; text: string }[] } | null;
  weather: string | null;
  moments: string[];
}): Morning | null {
  const blocks = o.plan.blocks.filter((b) => !(b.kind === "item" && b.done));
  if (!blocks.length && !o.suggestion && !o.moments.length && !o.plan.later.length) return null;
  const lines: string[] = [];
  lines.push(`Good morning${o.name ? `, ${o.name}` : ""}.${o.weather ? ` ${o.weather}.` : ""}`);
  if (o.moments.length) lines.push(`Today: ${list(o.moments)}.`);
  if (blocks.length) {
    lines.push(`Here's your day: ${blocks.slice(0, 6).map(blockLine).join("; ")}${blocks.length > 6 ? `; and ${blocks.length - 6} more` : ""}.`);
  }
  if (o.plan.later.length) lines.push(`${o.plan.later.length === 1 ? `"${clip(o.plan.later[0].title, 50)}" doesn't` : `${o.plan.later.length} things don't`} fit today; I can move ${o.plan.later.length === 1 ? "it" : "them"} to tomorrow.`);
  if (o.suggestion) {
    const step = o.suggestion.steps[0];
    lines.push(step ? `${o.suggestion.title}. ${step.when}: ${step.text}.` : `${o.suggestion.title}.`);
  }
  lines.push("Want me to change anything?");
  const ids: string[] = [];
  for (const b of blocks) {
    if (b.kind === "task" || b.kind === "item") ids.push(b.ref);
    if (b.kind === "errands") ids.push(...b.stops.map((s) => s.id));
  }
  for (const l of o.plan.later) ids.push(l.id);
  return { text: lines.join("\n"), quotesCalendar: blocks.some((b) => b.kind === "event"), ids };
}

/** The evening check-in: what was due today and is still open. Null when everything is done. */
export function eveningMessage(o: { open: TalkItem[]; tomorrowFirst: Block | null }): string | null {
  if (!o.open.length) return null;
  const names = o.open.slice(0, 4).map((i) => `"${clip(i.title, 50)}"`);
  const more = o.open.length > 4 ? ` and ${o.open.length - 4} more` : "";
  const tomorrow = o.tomorrowFirst && o.tomorrowFirst.kind !== "event" ? ` Tomorrow starts with ${blockLine(o.tomorrowFirst)}.` : "";
  return `How did today go? Still open: ${list(names)}${more}. Tell me what's done, or say "move the rest to tomorrow".${tomorrow}`;
}

/** After an appointment: how it went, and whether anything follows from it. */
export function followUpMessage(title: string): string {
  return `How did "${clip(title, 60)}" go? Anything to follow up, like a next appointment, a bill, or something to remember?`;
}

/** Push text. Without titles in notifications, it says only that Muninn wrote. */
export function talkPush(kind: "morning" | "evening" | "follow_up", text: string, showTitles: boolean): { title: string; body: string } {
  const title = kind === "morning" ? "Your day" : kind === "evening" ? "Evening check-in" : "Quick question";
  if (!showTitles) return { title: "Muninn", body: kind === "follow_up" ? "I have a quick question for you." : "I wrote you a message." };
  const first = text.split("\n").find((l) => l && !l.startsWith("Good morning")) ?? text;
  return { title, body: clip(first, 160) };
}
