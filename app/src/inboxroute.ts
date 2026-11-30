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
