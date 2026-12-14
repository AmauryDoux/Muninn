// Memory speaks plainly: labels, sources and habits as sentences, never raw keys or JSON.
import { describe, expect, it } from "vitest";
import { factLabel, patternText, sourceLabel } from "../app/src/knowtext";

describe("plain wording on the Memory screen", () => {
  it("turns keys into labels", () => {
    expect(factLabel("shoe_size")).toBe("Shoe size");
    expect(factLabel("birthday")).toBe("Birthday");
  });
  it("names where a fact came from", () => {
    expect(sourceLabel("told")).toBe("You told me");
    expect(sourceLabel("asked")).toBe("You answered");
    expect(sourceLabel("something_new")).toBe("Saved");
  });
  it("writes each habit as a sentence", () => {
    expect(patternText("errand_day", JSON.stringify({ weekday: 6, name: "Saturday", share: 0.62 }))).toBe("You usually run errands on Saturday (62% of the time).");
    expect(patternText("errand_trips", JSON.stringify({ per_week: 2, days_per_week: 1.5 }))).toBe("You make about 2 errand trips a week.");
    expect(patternText("snooze_preset", JSON.stringify({ preset: "tomorrow", share: 0.5 }))).toBe("When you snooze, it's usually to tomorrow (50% of the time).");
    expect(patternText("done_hour", JSON.stringify({ hour: 9, share: 0.4 }))).toMatch(/^You usually get things done around .*9.* \(40% of the time\)\.$/);
  });
  it("never shows raw data, even for a habit it doesn't know or a broken value", () => {
    expect(patternText("new_kind", '{"x":1}')).toBe("A habit I noticed in how you use Muninn.");
    expect(patternText("errand_day", "not json")).toBe("A habit I noticed in how you use Muninn.");
  });
});
