// Native app feel on the iPhone: no pinch or double-tap zoom, no page that bounces or slides sideways as a whole.
// The viewport meta and CSS (touch-action, overscroll-behavior) do most of it; iOS ignores user-scalable=no in some
// versions, so pinch gestures are also cancelled here. No DOM types in this file, so tests run it in node; the DOM
// wiring is in shell.ts.

type Target = { addEventListener(t: string, f: (e: Event) => void, o?: object): void; removeEventListener(t: string, f: (e: Event) => void, o?: object): void };
const GESTURES = ["gesturestart", "gesturechange", "gestureend"];

const stop = (e: Event) => e.preventDefault();
const twoFingers = (e: Event) => {
  const touches = (e as Event & { touches?: { length: number } }).touches;
  if (touches && touches.length > 1) e.preventDefault();
};

/** Cancels pinch zoom (WebKit gesture events and two-finger moves). Returns a function that removes the listeners. */
export function lockZoom(target: Target): () => void {
  const opts = { passive: false };
  for (const t of GESTURES) target.addEventListener(t, stop, opts);
  target.addEventListener("touchmove", twoFingers, opts);
  return () => {
    for (const t of GESTURES) target.removeEventListener(t, stop, opts);
    target.removeEventListener("touchmove", twoFingers, opts);
  };
}

/** While a sheet is open the page under it stays still. Counted, so nested sheets release in order; each release
 *  counts once. */
export function scrollLock(classes: { add(c: string): void; remove(c: string): void }): () => () => void {
  let locks = 0;
  return () => {
    locks++;
    classes.add("scroll-locked");
    let done = false;
    return () => {
      if (done) return;
      done = true;
      locks = Math.max(0, locks - 1);
      if (!locks) classes.remove("scroll-locked");
    };
  };
}
