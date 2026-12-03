import { describe, expect, it } from "vitest";
import { calendarOccasions, circleOf, giftStep, isMilestone, phaseOf, profileOf, stepLine } from "../worker/core/occasions";
import { briefNotice, morningLine } from "../worker/core/notify";
import { parseCivil } from "../worker/core/time";

describe("phases and circles", () => {
  it("splits the run-up into plan, prep, eve and day", () => {
    expect([22, 21, 8, 7, 3, 2, 1, 0, -1].map((d) => phaseOf(d))).toEqual([null, "plan", "plan", "prep", "prep", "eve", "eve", "day", null]);
    expect(phaseOf(25, 28)).toBe("plan");
  });
  it("knows who lives with you and who is far", () => {
    expect(["daughter", "wife", "mother", "friend", "boss", "other"].map(circleOf)).toEqual(["household", "household", "family", "friend", "work", "other"]);
  });
  it("milestones", () => {
    expect([1, 2, 16, 18, 29, 30, 40, 45, 75].map(isMilestone)).toEqual([true, false, true, true, false, true, true, false, true]);
    expect(isMilestone(null)).toBe(false);
  });
});

describe("profileOf", () => {
  it("sorts facts into likes, favourites and things to avoid", () => {
    const p = profileOf([
      { id: "1", key: "likes", value: "horses" },
      { id: "2", key: "favorite_cake", value: "lemon" },
      { id: "3", key: "allergies", value: "nuts" },
      { id: "4", key: "favourite_restaurant", value: "Luigi's" },
      { id: "5", key: "shoe_size", value: "30" },
      { id: "6", key: "dislikes", value: "clowns" },
      { id: "7", key: "loves", value: "drawing" },
    ]);
    expect(p.likes.map((f) => f.value)).toEqual(["horses", "drawing"]);
    expect(p.cake?.value).toBe("lemon");
    expect(p.restaurant?.value).toBe("Luigi's");
    expect(p.avoid.map((f) => f.value)).toEqual(["nuts"]);
    expect(p.dislikes.map((f) => f.value)).toEqual(["clowns"]);
  });
});

describe("giftStep", () => {
  const today = parseCivil("2026-12-01")!;
  const profile = profileOf([]);
  it("asks for an order date far enough ahead, nothing for colleagues", () => {
    expect(giftStep({ name: "Sam", ideas: ["Kindle"], profile, daysAway: 10, today, wanted: true })).toEqual({ when: "By Sun 6 Dec", text: "Get Kindle (order online by then so it arrives in time)" });
    expect(giftStep({ name: "Sam", ideas: [], profile, daysAway: 0, today, wanted: true })?.text).toContain("same day");
    expect(giftStep({ name: "Sam", ideas: ["Kindle"], profile, daysAway: 3, today, wanted: false })).toBeNull();
  });
});

describe("calendarOccasions", () => {
  const people = [
    { id: "e", name: "Emma Smith", relation: "daughter" },
    { id: "me", name: "Alex", relation: "self" },
    { id: "al", name: "Al", relation: "friend" },
  ];
  it("matches birthdays to known people by first name, as whole words, and returns no event text", () => {
    const out = calendarOccasions(
      [
        { date: "2026-12-06", title: "Emma's Birthday 🎂" },
        { date: "2026-12-07", title: "Alex birthday" }, // the user: skipped
        { date: "2026-12-08", title: "Alice's birthday" }, // "Al" must not match "Alice"
        { date: "2026-12-09", title: "Dentist (Emma)" }, // not an occasion
        { date: "2026-12-06", title: "emma bday party" }, // same day and person: once
      ],
      people,
    );
    expect(out).toEqual([{ date: "2026-12-06", person_id: "e", key: "birthday" }]);
    expect(JSON.stringify(out)).not.toContain("🎂");
  });
});

describe("step text", () => {
  it("lower-cases a leading verb but never a name", () => {
    expect(stepLine({ when: "This morning", text: "Wake Emma with candles" })).toBe("This morning: wake Emma with candles");
    expect(stepLine({ when: "Tonight", text: "Emma's favourite: pizza" })).toBe("Tonight: Emma's favourite: pizza");
  });
  it("the morning brief leads with today's suggestion", () => {
    const line = morningLine("Emma's birthday is today (turns 8)", { when: "This morning", text: "Wake Emma with candles on the cake and sing" });
    const n = briefNotice({ today: 2, overdue: 0, titles: ["Buy milk", "Call mom"], suggestion: line });
    expect(n.body.split("\n")).toEqual(["Emma's birthday is today (turns 8). This morning: wake Emma with candles on the cake and sing", "2 for today: Buy milk and Call mom"]);
    expect(briefNotice({ today: 1, overdue: 0, titles: null, suggestion: "x".repeat(300) }).body.split("\n")[0]).toHaveLength(140);
  });
});
