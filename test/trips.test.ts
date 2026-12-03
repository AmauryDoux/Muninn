// Trips: found in your items and travel-looking calendar events, then a prep plan with a packing list.
import { describe, expect, it } from "vitest";
import { collectTrips, isFlight, looksLikeTrip, packingList, tripSteps } from "../worker/core/trips";
import { generateTips, type TipInput } from "../worker/core/tips";
import { parseCivil } from "../worker/core/civil";

const today = parseCivil("2026-12-03")!;

describe("trip detection", () => {
  it("matches travel words, not ordinary tasks", () => {
    for (const t of ["Flight to Denver", "Trip to Austin", "Vacation in Huatulco", "Road trip with Lauren", "Fly to NYC", "Hotel check-in"]) expect(looksLikeTrip(t)).toBe(true);
    for (const t of ["Buy sheets", "Call mom", "Tripod for camera", "Tripadvisor review"]) expect(looksLikeTrip(t)).toBe(false);
    expect(isFlight("Flight to Denver")).toBe(true);
    expect(isFlight("Road trip")).toBe(false);
  });

  it("collects items and calendar events, one per start day, a multi-day event keeps its span", () => {
    const trips = collectTrips(
      [
        { id: "i1", title: "Flight to Denver", date: "2026-12-08", status: "open" },
        { id: "i2", title: "Trip to Austin", date: "2026-12-30", status: "open" }, // too far
        { id: "i3", title: "Vacation", date: "2026-12-05", status: "done" },
      ],
      [
        { id: "e1", date: "2026-12-10", title: "Ski vacation" },
        { id: "e1", date: "2026-12-12", title: "Ski vacation" },
        { id: "e1", date: "2026-12-11", title: "Ski vacation" },
        { id: "e2", date: "2026-12-08", title: "Hotel" },
        { id: "e3", date: "2026-12-09", title: "Dentist" },
      ],
      today,
    );
    expect(trips).toEqual([
      { date: "2026-12-08", end: null, item_id: "i1", title: "Flight to Denver", flying: true },
      { date: "2026-12-10", end: "2026-12-12", item_id: null, title: null, flying: false },
    ]);
  });
});

describe("trip prep", () => {
  const trip = { date: "2026-12-08", end: "2026-12-12", item_id: "i1", title: "Flight to Denver", flying: true };
  it("packing list by length, flying and cold", () => {
    expect(packingList(trip, true)).toEqual(["Clothes for 5 days", "Toiletries and any medications", "Phone and chargers", "ID or passport and boarding pass", "A warm layer", "Laundry bag"]);
    expect(packingList({ ...trip, end: null, flying: false }, false)).toEqual(["Clothes for each day", "Toiletries and any medications", "Phone and chargers", "ID and wallet"]);
  });
  it("steps counted back from the first day, labelled from today", () => {
    const s = tripSteps(trip, today, false);
    expect(s.map((x) => x.when)).toEqual(["In 2 days", "In 3 days", "In 4 days", "Trip day"]);
    expect(s[0].text).toMatch(/^Make a packing list: clothes for 5 days/);
    expect(s[2].text).toMatch(/Check in online/);
    const eve = tripSteps(trip, parseCivil("2026-12-07")!, false);
    expect(eve.map((x) => x.when)).toEqual(["Today", "Today", "Trip day"]);
    expect(tripSteps(trip, parseCivil("2026-12-08")!, false).map((x) => x.when)).toEqual(["Today"]);
  });
  it("becomes a suggestion within a week, never quoting calendar text", () => {
    const x: TipInput = {
      today,
      localHour: 9,
      people: [],
      facts: [],
      items: [],
      snoozeCounts: new Map(),
      patterns: {},
      weather: null,
      trips: [trip, { date: "2026-12-06", end: null, item_id: null, title: null, flying: false }, { date: "2026-12-14", end: null, item_id: null, title: null, flying: false }],
    };
    const tips = generateTips(x).filter((t) => t.rule === "trip_prep");
    expect(tips.map((t) => t.title)).toEqual(["Flight to Denver on 8 Dec", "Your trip on 6 Dec"]);
    expect(tips[0]).toMatchObject({ item_id: "i1", expires: "2026-12-08", key: "trip_prep:2026-12-08:i1" });
    expect(tips[1].because[0].text).toBe("your calendar has a trip starting 6 Dec");
  });
});
