// Where a notification's link leads inside the app. No DOM: tested in Node.

export type InboxTab = "home" | "upcoming" | "life" | "know" | "settings";

const VIEW_TAB: Record<string, InboxTab> = { upcoming: "upcoming", life: "life", settings: "settings", brief: "home", today: "home" };

/** "/#/item/X" → that item; "/?view=upcoming" → the Calendar tab; anything else (or foreign) → Today. */
export function routeFor(url: string): { tab: InboxTab; hash: string } {
  if (!url.startsWith("/") || url.startsWith("//")) return { tab: "home", hash: "" };
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const query = url.slice(0, hashAt >= 0 ? hashAt : undefined).split("?")[1] ?? "";
  const view = new URLSearchParams(query).get("view") ?? "";
  if (/^#\/[a-z]+(\/[0-9A-Za-z_]{2,40})?$/.test(hash)) return { tab: VIEW_TAB[view] ?? "home", hash };
  return { tab: VIEW_TAB[view] ?? "home", hash: "" };
}

/** Bell label: "9+" past nine, nothing at zero. */
export function unreadLabel(n: number): string {
  return n <= 0 ? "" : n > 9 ? "9+" : String(n);
}

/**
 * Why Muninn sent this, in a few words, and where to turn it down. Shown under each entry in What's new, so people
 * learn what each kind of message is and that they control it.
 */
export function whyFor(tag: string): { why: string; setting: string | null } {
  if (tag === "reminder") return { why: "It was due, or about to end.", setting: "Quiet hours and the daily limit are in Settings." };
  if (tag === "brief") return { why: "Your morning brief.", setting: "Change its time in Settings." };
  if (tag === "talk-evening") return { why: "Evening check-in on what's still open from today.", setting: "Turn off in Settings, Muninn writes first." };
  if (tag.startsWith("talk-follow")) return { why: "You had an appointment or event, so I asked how it went.", setting: "Turn off in Settings, Muninn writes first." };
  if (tag === "tip") return { why: "A suggestion from what you told me.", setting: "Turn off in Settings, Daily suggestion." };
  if (tag.startsWith("event-")) return { why: "Heads-up before an event on your calendar.", setting: "Change how early in Settings." };
  if (tag === "review") return { why: "Your Sunday weekly review.", setting: "Turn off in Settings, Sunday weekly review." };
  if (tag === "arrival") return { why: "You arrived somewhere your Arrive shortcut watches.", setting: null };
  if (tag === "signin") return { why: "A new sign-in to your Muninn, for your safety.", setting: null };
  return { why: "A message from Muninn.", setting: null };
}
