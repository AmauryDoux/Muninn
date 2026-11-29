// What to tell the user about notifications on this device. No DOM: tested in Node.

export type PushState =
  | { kind: "on" }
  /** iPhone/iPad in Safari: web push only works once Muninn is on the Home Screen. */
  | { kind: "needs-install" }
  | { kind: "unsupported" }
  | { kind: "server-off" }
  | { kind: "blocked" }
  | { kind: "off" }
  /** Subscribed in the browser, but the server no longer has it (removed, or the push key changed). */
  | { kind: "lost" }
  | { kind: "failing"; error: string };

/** Server-side problems no device can fix, from /api/health. */
export type ServerIssue = "no-private-key" | "keys-mismatch" | null;

/** Today's banner: its text, and the button label when a tap can fix it. Null: nothing to say. */
export function bannerFor(state: PushState, server: ServerIssue, userOff = false): { text: string; action: string | null } | null {
  if (server === "no-private-key")
    return { text: "Muninn can't send notifications: the VAPID_PRIVATE_KEY secret is missing in Cloudflare (Workers & Pages, muninn, Settings, Variables and Secrets).", action: null };
  if (server === "keys-mismatch")
    return { text: "Muninn can't send notifications: the server's VAPID_PRIVATE_KEY doesn't belong to its VAPID_PUBLIC_KEY. Put back the private key from the same pair.", action: null };
  // Switched off on purpose in Settings: not a problem to report.
  if (userOff && state.kind !== "needs-install") return null;
  switch (state.kind) {
    case "on":
    case "unsupported":
      return null;
    case "needs-install":
      return { text: "To get reminders on iPhone, Muninn has to be on your Home Screen: in Safari tap Share, then Add to Home Screen, and open Muninn from the new icon.", action: null };
    case "server-off":
      return { text: "Notifications aren't set up on the server yet (the push key is missing).", action: null };
    case "blocked":
      return { text: "Notifications are blocked for Muninn, so it can't remind you. On iPhone: Settings, Notifications, Muninn, Allow Notifications.", action: null };
    case "off":
      return { text: "Notifications are off on this device, so Muninn can't remind you or send your morning brief.", action: "Turn on" };
    case "lost":
      return { text: "This device stopped getting Muninn's notifications and couldn't reconnect by itself.", action: "Reconnect" };
    case "failing":
      return { text: `The last notification to this device failed. ${state.error}`, action: "Reconnect" };
  }
}

