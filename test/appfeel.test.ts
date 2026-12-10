import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lockZoom, scrollLock } from "../app/src/appfeel";

const read = (p: string) => readFileSync(p, "utf8");

function touchmove(fingers: number) {
  const e = new Event("touchmove", { cancelable: true });
  Object.defineProperty(e, "touches", { value: { length: fingers } });
  return e;
}

describe("no zooming", () => {
  it("cancels pinch gestures and two-finger moves, not one-finger scrolling", () => {
    const t = new EventTarget();
    const off = lockZoom(t);
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
      const e = new Event(type, { cancelable: true });
      t.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    }
    const pinch = touchmove(2);
    t.dispatchEvent(pinch);
    expect(pinch.defaultPrevented).toBe(true);
    const scroll = touchmove(1);
    t.dispatchEvent(scroll);
    expect(scroll.defaultPrevented).toBe(false);
    off();
    const after = new Event("gesturestart", { cancelable: true });
    t.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("the viewport forbids zoom and the page itself never scrolls", () => {
    const meta = read("app/index.html").match(/name="viewport" content="([^"]+)"/)?.[1] ?? "";
    expect(meta).toContain("maximum-scale=1");
    expect(meta).toContain("user-scalable=no");
    expect(meta).toContain("viewport-fit=cover");
    const css = read("app/src/styles.css");
    const shell = css.match(/html, body \{([^}]+)\}/)?.[1] ?? "";
    expect(shell).toMatch(/overflow: hidden/);
    expect(shell).toMatch(/overscroll-behavior: none/);
    expect(shell).toMatch(/touch-action: pan-x pan-y/);
    expect(css).toMatch(/\.scroller \{[^}]*overflow-y: auto/);
  });

  it("every text field is at least 16px, so iOS never zooms in on focus", () => {
    const css = read("app/src/styles.css");
    for (const m of css.matchAll(/(?:^|\n)([^{}\n]*(?:input|textarea|select)[^{}\n]*)\{([^}]*)\}/g)) {
      const size = m[2].match(/font-size:\s*(\d+(?:\.\d+)?)px/);
      if (size) expect(Number(size[1]), m[1].trim()).toBeGreaterThanOrEqual(16);
    }
  });
});

describe("sheets hold the page still", () => {
  it("locks while any sheet is open and releases once, after the last", () => {
    const classes = new Set<string>();
    const lockScroll = scrollLock({ add: (c) => classes.add(c), remove: (c) => classes.delete(c) });
    const a = lockScroll();
    const b = lockScroll();
    expect(classes.has("scroll-locked")).toBe(true);
    a();
    a();
    expect(classes.has("scroll-locked")).toBe(true);
    b();
    expect(classes.has("scroll-locked")).toBe(false);
  });
});
