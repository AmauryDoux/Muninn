// Household members: what a member session may reach. Pure, so the rule is easy to read and test.
//
// The owner's own space (notes, people, facts, calendar, chat, settings, exports, devices) is never reachable from a
// member session. Members get an allow-list, not a block-list, so a route added later stays owner-only until it is
// deliberately shared here.

export const INVITE_DAYS = 2;
export const MAX_MEMBERS = 8;
export const MAX_OPEN_INVITES = 5;

const ID = "[0-9A-Z]{26}";

/** Routes a member may call (outside /api/auth/*, which checks roles itself). */
const MEMBER_ROUTES: [RegExp, string[]][] = [
  [/^\/api\/lists$/, ["GET", "POST"]],
  [new RegExp(`^/api/lists/${ID}$`), ["GET", "PATCH"]],
  [new RegExp(`^/api/lists/${ID}/entries$`), ["POST"]],
  [new RegExp(`^/api/lists/${ID}/clear-done$`), ["POST"]],
  [new RegExp(`^/api/entries/${ID}$`), ["PATCH", "DELETE"]],
];

export function memberAllowed(path: string, method: string): boolean {
  return MEMBER_ROUTES.some(([re, methods]) => re.test(path) && methods.includes(method));
}

/** Auth routes a member may use: sign in/out, the status, re-checking their own password. */
const MEMBER_AUTH = new Set(["/api/auth/status", "/api/auth/logout", "/api/auth/reauth", "/api/auth/username"]);

export function memberAuthAllowed(path: string): boolean {
  return MEMBER_AUTH.has(path);
}

/** An invite token as it appears in the link: `mnh_` + 43 base64url characters. */
export function validInviteToken(t: unknown): t is string {
  return typeof t === "string" && /^mnh_[A-Za-z0-9_-]{40,60}$/.test(t);
}

export type InviteState = "open" | "used" | "canceled" | "expired";

export function inviteState(row: { used_at: string | null; canceled_at: string | null; expires_at: string }, now = new Date()): InviteState {
  if (row.used_at) return "used";
  if (row.canceled_at) return "canceled";
  if (new Date(row.expires_at).getTime() <= now.getTime()) return "expired";
  return "open";
}
