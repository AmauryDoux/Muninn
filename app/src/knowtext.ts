// Memory in plain words: labels, sources and habits as sentences, never raw keys or JSON.

/** "shoe_size" → "Shoe size". */
export function factLabel(key: string): string {
  const t = key.replace(/_/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const SOURCES: Record<string, string> = { told: "You told me", asked: "You answered", chat: "From a chat", inferred: "I worked it out" };
export function sourceLabel(source: string): string {
  return SOURCES[source] ?? "Saved";
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SNOOZE_NAMES: Record<string, string> = { "1h": "for an hour", evening: "to the evening", tomorrow: "to tomorrow", weekend: "to the weekend", next_week: "to next week" };
const pct = (x: unknown) => (typeof x === "number" ? `${Math.round(x * 100)}%` : "");

/** A pattern as a sentence. Unknown ones get a neutral line rather than their raw data. */
export function patternText(key: string, valueJson: string): string {
  let v: Record<string, unknown> = {};
  try {
    v = JSON.parse(valueJson) as Record<string, unknown>;
  } catch {
    /* shown neutrally below */
  }
  switch (key) {
    case "done_hour": {
      const h = Number(v.hour);
      if (!Number.isFinite(h)) break;
      const at = new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });
      return `You usually get things done around ${at} (${pct(v.share)} of the time).`;
    }
    case "errand_day": {
      const name = typeof v.name === "string" ? v.name : WEEKDAY_NAMES[Number(v.weekday)];
      if (!name) break;
      return `You usually run errands on ${name} (${pct(v.share)} of the time).`;
    }
    case "errand_trips":
      if (typeof v.per_week !== "number") break;
      return `You make about ${v.per_week} errand trip${v.per_week === 1 ? "" : "s"} a week.`;
    case "snooze_preset": {
      const what = SNOOZE_NAMES[String(v.preset)];
      if (!what) break;
      return `When you snooze, it's usually ${what} (${pct(v.share)} of the time).`;
    }
  }
  return "A habit I noticed in how you use Muninn.";
}
