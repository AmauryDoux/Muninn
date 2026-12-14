// Pure habit and subscription arithmetic: weekly progress and the monthly cost of what renews.
import type { Money } from "./money";
import { addDays, civilToIso, weekdayOf, type CivilDate } from "./time";

export interface HabitWeek {
  /** Distinct days done this week (Monday start), today included. */
  thisWeek: number;
  goal: number;
  /** Finished weeks in a row, before this one, that met the goal; this week counts once it is met. */
  weeks: number;
}

function monday(d: CivilDate): CivilDate {
  return addDays(d, -((weekdayOf(d) + 6) % 7));
}

/** doneDays: local YYYY-MM-DD of each time the habit was done (repeats on one day count once). */
export function habitWeek(doneDays: string[], perWeek: number, today: CivilDate): HabitWeek {
  const goal = Math.min(7, Math.max(1, Math.round(perWeek) || 1));
  const days = new Set(doneDays);
  const countWeek = (start: CivilDate) => {
    let n = 0;
    for (let i = 0; i < 7; i++) if (days.has(civilToIso(addDays(start, i)))) n++;
    return n;
  };
  const start = monday(today);
  const thisWeek = countWeek(start);
  let weeks = 0;
  for (let w = 1; w <= 104; w++) {
    if (countWeek(addDays(start, -7 * w)) >= goal) weeks++;
    else break;
  }
  if (thisWeek >= goal) weeks++;
  return { thisWeek, goal, weeks };
}

export type Every = "month" | "year" | "week";

/** What a price every month/year/week comes to a month, in minor units (rounded to the nearest). */
export function monthlyMinor(price: Money, every: Every): number {
  if (every === "year") return Math.round(price.minor / 12);
  if (every === "week") return Math.round((price.minor * 52) / 12);
  return price.minor;
}

/** Monthly totals of open subscriptions, one per currency, largest first. */
export function monthlyTotals(subs: { price: Money; every: Every }[]): Money[] {
  const by = new Map<string, number>();
  for (const s of subs) by.set(s.price.cur, (by.get(s.price.cur) ?? 0) + monthlyMinor(s.price, s.every));
  return [...by].map(([cur, minor]) => ({ cur, minor })).sort((a, b) => b.minor - a.minor);
}
