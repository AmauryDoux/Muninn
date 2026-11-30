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

const OFF_KEY = "muninn:push-off";

/** The user switched notifications off on this device: don't turn them back on by ourselves. */
export function userTurnedOff(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberOff(off: boolean) {
  try {
    if (off) localStorage.setItem(OFF_KEY, "1");
    else localStorage.removeItem(OFF_KEY);
  } catch {
    /* private mode */
  }
}

/** Forget a subscription on the server and in the browser. */
async function dropSubscription(sub: PushSubscription): Promise<void> {
  await api("/api/push/unsubscribe", { body: { endpoint: sub.endpoint } }, true).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** Subscribe (replacing one made with an old server key, or any when `renew`) and save it on the server. */
async function subscribe(vapid: string, quiet: boolean, renew = false): Promise<void> {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && (renew || !sameKey(sub, vapid))) {
    await dropSubscription(sub);
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(vapid) });
  // Quiet: never pop the Face ID prompt on launch. A browser that turned notifications on before has a device cookie
  // and needs none; one that hasn't is left for the switch.
  await api("/api/push/subscribe", { body: { ...sub.toJSON(), device_label: deviceLabel() } }, quiet);
}

/** The switch, turned on: ask permission once, subscribe, send a test. Returns a sentence for the user. */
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
  await subscribe(vapid, false);
  rememberOff(false);
  const r = await api<{ sent: number; errors?: string[] }>("/api/push/test", { method: "POST", body: {} });
  if (r.sent) return { ok: true, message: "Notifications are on. A test notification is on its way." };
  return { ok: false, message: `Notifications are on, but the test did not arrive. ${r.errors?.[0] ?? "The server could not send it."}` };
}

/** The switch, turned off: stop this device getting pushes, and remember it so launch doesn't turn them back on. */
export async function disablePush(): Promise<void> {
  rememberOff(true);
  if (!supported()) return;
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (sub) await dropSubscription(sub);
}

/**
 * On launch: if notifications were allowed here and not switched off, but the subscription is gone (Apple dropped
 * it, the push key changed, the server removed it), make a new one without asking anything. Returns the state after.
 */
export async function healPush(vapid: string | null): Promise<PushState> {
  const state = await devicePushState(vapid);
  const broken = state.kind === "lost" || state.kind === "failing" || (state.kind === "off" && Notification.permission === "granted");
  if (!broken || !vapid || userTurnedOff()) return state;
  // A failing subscription is only replaced when the error says the key or the subscription is the problem.
  if (state.kind === "failing" && !/turn (notifications|them) on again/.test(state.error)) return state;
  try {
    // Failing: the push service rejects this subscription, so make a new one. Lost or off: save it (again).
    await subscribe(vapid, true, state.kind === "failing");
    return await devicePushState(vapid);
  } catch {
    return state;
  }
}

/**
 * Signing out: this browser stops getting pushes. Returns its endpoint so the server can forget it too (older
 * subscriptions aren't linked to a sign-in), then drops the browser's own subscription. Never throws: sign-out must
 * go ahead even if the service worker is unavailable.
 */
export async function signOutPush(): Promise<string | null> {
  try {
    if (!supported()) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return null;
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    return endpoint;
  } catch {
    return null;
  }
}
