// Getting new versions onto the phone. An installed iPhone app stays alive in the app switcher, so it rarely
// navigates and the browser rarely checks for a new service worker. Check on every return to the app and every
// 30 minutes; when a new version takes over, reload once, unless the user is in the middle of typing.

const CHECK_MS = 30 * 60_000;

function typing(): boolean {
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value.trim().length > 0;
  return false;
}

export function keepUpdated(): void {
  if (!("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  // A first install also fires controllerchange: only reload when a version was already running.
  const hadController = !!sw.controller;
  let pending = false;
  let reloading = false;
  const reload = () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  };
  sw.addEventListener("controllerchange", () => {
    if (!hadController) return;
    if (typing()) pending = true;
    else reload();
  });
  const check = () => {
    sw.getRegistration()
      .then((r) => r?.update())
      .catch(() => {});
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
    else if (pending) reload();
  });
  setInterval(() => document.visibilityState === "visible" && check(), CHECK_MS);
  check();
}

/** Shown in Settings, so it is easy to tell which version the phone runs. */
export const BUILD = typeof __BUILD__ === "string" ? __BUILD__ : "dev";
declare const __BUILD__: string;
