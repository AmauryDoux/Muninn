// Text that has to fit never ends mid-sentence or mid-word.
import { describe, expect, it } from "vitest";
import { fit } from "../worker/core/text";

describe("fit", () => {
  it("leaves short text alone", () => {
    expect(fit("  Pick up the cake.  ", 40)).toBe("Pick up the cake.");
  });
  it("keeps whole sentences when they fit", () => {
    expect(fit("Pick up the lemon cake tonight. Then wrap the gift and hide it in the closet.", 50)).toBe("Pick up the lemon cake tonight.");
  });
  it("otherwise cuts at a word, with an ellipsis", () => {
    const out = fit("Call the garage on Main Street and ask for a Friday morning slot before the trip", 40);
    expect(out).toBe("Call the garage on Main Street and ask…");
    expect(out.length).toBeLessThanOrEqual(40);
  });
  it("drops a dangling comma before the ellipsis", () => {
    expect(fit("Lemon cake, candles, wrapping paper, a card and balloons for the party", 30)).toBe("Lemon cake, candles…");
  });
});
