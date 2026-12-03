// Trips: found by code in your own items ("Flight to Denver Friday") and in linked calendars (an event whose title
// looks like travel), then turned into a prep plan with a packing list. Calendar titles are written by other people:
// they are only matched against keywords here, and never copied into the suggestion.
import { addDays, diffDays, parseCivil, type CivilDate } from "./civil";
import type { Step } from "./occasions";

const TRIP = /\b(trip|flight|fly(ing)? to|flights?|vacation|holiday (to|in)|travel(l?ing)? to|getaway|cruise|road ?trip|honeymoon|elopement|camping|hotel|airbnb|check[- ]in)\b/i;
const FLY = /\b(flight|fly(ing)?|airport|plane|boarding)\b/i;

export interface Trip {
  /** First day, YYYY-MM-DD. */
  date: string;
  /** Last day, when known. */
  end: string | null;
  /** The item it came from, or null for a calendar event. */
  item_id: string | null;
  /** Title from the user's own item; null for a calendar event (third-party text is not reused). */
  title: string | null;
  flying: boolean;
}

export function looksLikeTrip(title: string): boolean {
  return TRIP.test(title);
}

export function isFlight(title: string): boolean {
  return FLY.test(title);
}

/** Trips from the user's items and calendar matches, earliest first, one per start day. */
export function collectTrips(
  items: { id: string; title: string; date: string | null; status: string }[],
  events: { id: string; date: string; title: string }[],
  today: CivilDate,
  horizon = 14,
): Trip[] {
  const first = iso(today);
  const last = iso(addDays(today, horizon));
  const out = new Map<string, Trip>();
  for (const i of items) {
    if (i.status !== "open" || !i.date || i.date < first || i.date > last || !looksLikeTrip(i.title)) continue;
    if (!out.has(i.date)) out.set(i.date, { date: i.date, end: null, item_id: i.id, title: i.title, flying: isFlight(i.title) });
  }
  // A multi-day event shows on each of its days: keep its first day and remember the last.
  const byEvent = new Map<string, { start: string; end: string; flying: boolean }>();
  for (const e of events) {
    if (!looksLikeTrip(e.title)) continue;
    const cur = byEvent.get(e.id);
    if (!cur) byEvent.set(e.id, { start: e.date, end: e.date, flying: isFlight(e.title) });
    else {
      if (e.date < cur.start) cur.start = e.date;
      if (e.date > cur.end) cur.end = e.date;
    }
  }
  for (const e of byEvent.values()) {
    if (e.start < first || e.start > last) continue;
    const have = out.get(e.start);
    if (have) {
      have.flying ||= e.flying;
      if (e.end > e.start) have.end = e.end;
      continue;
    }
    out.set(e.start, { date: e.start, end: e.end > e.start ? e.end : null, item_id: null, title: null, flying: e.flying });
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** What to pack, by code: the basics, plus what the length of the trip, flying and the cold call for. */
export function packingList(t: Trip, coldAtHome: boolean): string[] {
  const nights = t.end ? Math.max(1, diffDays(parseCivil(t.date)!, parseCivil(t.end)!)) : null;
  const list = [
    nights ? `Clothes for ${nights + 1} days` : "Clothes for each day",
    "Toiletries and any medications",
    "Phone and chargers",
    t.flying ? "ID or passport and boarding pass" : "ID and wallet",
  ];
  if (coldAtHome) list.push("A warm layer");
  if (nights != null && nights >= 4) list.push("Laundry bag");
  return list;
}

/** The prep steps, counted back from the first day. Only the steps still ahead are kept. */
export function tripSteps(t: Trip, today: CivilDate, coldAtHome: boolean): Step[] {
  const start = parseCivil(t.date)!;
  const d = diffDays(today, start);
  const steps: Step[] = [];
  // n days before the trip is d - n days from today.
  const when = (n: number) => {
    const ahead = d - n;
    return ahead <= 0 ? "Today" : ahead === 1 ? "Tomorrow" : `In ${ahead} days`;
  };
  if (d >= 1) steps.push({ when: when(Math.min(d, 3)), text: `Make a packing list: ${packingList(t, coldAtHome).join(", ").toLowerCase()}` });
  if (d >= 2) steps.push({ when: when(2), text: "Do laundry, refill prescriptions, and arrange pets, plants and mail" });
  if (d >= 1) steps.push({ when: when(1), text: t.flying ? "Check in online, save the boarding pass, charge everything and pack" : "Charge everything, pack, and plan the route and fuel" });
  steps.push({ when: d === 0 ? "Today" : "Trip day", text: t.flying ? "Leave early for the airport with ID, wallet, phone and chargers" : "Leave with ID, wallet, phone and chargers; lock up and set the thermostat" });
  return steps.slice(0, 4);
}

const iso = (d: CivilDate) => `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
