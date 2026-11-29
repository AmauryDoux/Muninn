// This device's notification state, and turning notifications on. Shared by the Today banner and Settings.
import { api } from "./api";

export type { PushState, ServerIssue } from "./pushtext";
export { bannerFor } from "./pushtext";
import type { PushState } from "./pushtext";

export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

export function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The subscription was made with this server key. False when the key changed since (every push would be refused). */
export function sameKey(sub: PushSubscription, vapid: string): boolean {
  const k = sub.options?.applicationServerKey;
  if (!k) return true; // not exposed by this browser: can't tell, assume fine
  const a = new Uint8Array(k);
  const b = b64urlToBytes(vapid);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function supported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** Where this device stands. Asks the server only with this browser's own subscription (see /api/push/check). */
export async function devicePushState(vapid: string | null): Promise<PushState> {
  if (!supported()) return isIos() && !isStandalone() ? { kind: "needs-install" } : { kind: "unsupported" };
  if (!vapid) return { kind: "server-off" };
  if (Notification.permission === "denied") return { kind: "blocked" };
  if (Notification.permission !== "granted") return { kind: "off" };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return { kind: "off" };
  if (!sameKey(sub, vapid)) return { kind: "lost" };
  const keys = sub.toJSON().keys ?? {};
  const r = await api<{ known: boolean; error: string | null }>("/api/push/check", { body: { endpoint: sub.endpoint, auth: keys.auth ?? "" } });
  if (!r.known) return { kind: "lost" };
  return r.error ? { kind: "failing", error: r.error } : { kind: "on" };
}

export function deviceLabel(): string {
  return isIos() ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : "Computer";
}

/**
 * Ask for permission, (re)subscribe and send a test. A subscription made with an old server key is replaced: push
 * services refuse every message signed with the new key. Returns a sentence for the user.
 */
export async function enablePush(vapid: string | null): Promise<{ ok: boolean; message: string }> {
  if (!supported()) {
    return {
      ok: false,
      message: isIos() && !isStandalone() ? "On iPhone, add Muninn to the Home Screen first (Share, Add to Home Screen), then open it from there." : "This browser does not support notifications.",
    };
  }
  if (!vapid) return { ok: false, message: "Notifications are not set up on the server yet (the push key is missing)." };
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return { ok: false, message: "Notifications are blocked. On iPhone: Settings, Notifications, Muninn, Allow Notifications." };
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, vapid)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(vapid) });
  await api("/api/push/subscribe", { body: { ...sub.toJSON(), device_label: deviceLabel() } });
  const r = await api<{ sent: number; errors?: string[] }>("/api/push/test", { method: "POST", body: {} });
  if (r.sent) return { ok: true, message: "Notifications are on. A test notification is on its way." };
  return { ok: false, message: `Subscribed, but the test did not arrive. ${r.errors?.[0] ?? "The server could not send it."}` };
}
