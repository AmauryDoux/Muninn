// The app shell's one scroller and the iPhone behaviour around it (see appfeel.ts and the html, body rules in styles.css).
import { lockZoom, scrollLock } from "./appfeel";

const typing = (el: Element | null) => !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);

/** Call once at start: no zoom, and after the keyboard closes the window goes back where it belongs (iOS can leave it
 *  shifted up, which would lift the tab bar off the bottom). */
export function appFeel() {
  lockZoom(document);
  addEventListener("focusout", () =>
    setTimeout(() => {
      if (!typing(document.activeElement) && (scrollY || scrollX)) scrollTo(0, 0);
    }, 50),
  );
}

/** Everything between the top bar and the tab bar. */
export function scroller(): HTMLElement | null {
  return document.querySelector(".scroller");
}

export function scrollToTop() {
  scroller()?.scrollTo({ top: 0, behavior: "smooth" });
}

export const lockScroll = scrollLock(document.documentElement.classList);
