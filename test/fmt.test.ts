// The app's date helpers work in the zone Muninn is set to, which is not always the phone's.
import { expect, it } from "vitest";
import { setTz, zonedInstant, localTime, todayBounds } from "../app/src/fmt";
it("builds instants and day bounds in the configured zone, across clock changes", () => {
  setTz("America/Chicago");
  expect(zonedInstant("2026-12-18", "15:00").toISOString()).toBe("2026-12-18T21:00:00.000Z");
  expect(zonedInstant("2026-07-01", "09:30").toISOString()).toBe("2026-07-01T14:30:00.000Z");
  expect(zonedInstant("2026-03-08", "00:00").toISOString()).toBe("2026-03-08T06:00:00.000Z");
  expect(zonedInstant("2026-03-08", "12:00").toISOString()).toBe("2026-03-08T17:00:00.000Z");
  expect(zonedInstant("2026-11-01", "12:00").toISOString()).toBe("2026-11-01T18:00:00.000Z");
  expect(localTime("2026-12-18T21:00:00.000Z")).toBe("15:00");
  const b = todayBounds(new Date("2026-12-11T21:00:00Z"));
  expect(b.start.toISOString()).toBe("2026-12-11T06:00:00.000Z");
  expect(b.end.toISOString()).toBe("2026-12-12T06:00:00.000Z");
});
