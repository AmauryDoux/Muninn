// Regression tests for the 2026-12-11 audit: units and clock style, recurrence on the 31st, an edited date ending a
// snooze, and reminders following a renamed person.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../worker/env";
import { rollRecurring } from "../worker/core/recurring";
import { describeRule, parseRule, pinMonthDay } from "../worker/core/rrule";
import { describeWeather, type WeatherSignals } from "../worker/core/seasonal";
import { dueReminders, DEFAULT_REMINDER_SETTINGS } from "../worker/core/reminders";
import { civilOf, civilToIso, zonedToUtc } from "../worker/core/time";
import { clockText, degreeRange, degrees, styleFor } from "../worker/core/units";
import { addFactSmart } from "../worker/engine";
import { Cipher } from "../worker/lib/crypto";
import { Repo } from "../worker/repo";
import { patchItem } from "../worker/routes/items";
import { patchPerson } from "../worker/routes/profile";
import { makeD1 } from "./d1-shim";

const TZ = "America/Chicago";

describe("units and clock style", () => {
  it("US style with USD (the default), metric and 24h otherwise", () => {
    expect(styleFor(null)).toEqual({ fahrenheit: true, h12: true });
    expect(styleFor("usd")).toEqual({ fahrenheit: true, h12: true });
    expect(styleFor("EUR")).toEqual({ fahrenheit: false, h12: false });
  });
  it("lets the user's choice win, each on its own", () => {
    expect(styleFor("USD", "C", "auto")).toEqual({ fahrenheit: false, h12: true });
    expect(styleFor("EUR", null, "12")).toEqual({ fahrenheit: false, h12: true });
    expect(styleFor("EUR", "F", "24")).toEqual({ fahrenheit: true, h12: false });
  });
  it("writes temperatures in the user's unit", () => {
    expect(degrees(3, true)).toBe("37°F");
    expect(degrees(3, false)).toBe("3°C");
    expect(degreeRange(9, 16, true)).toBe("48 to 61°F");
    expect(degreeRange(9, 16, false)).toBe("9 to 16°C");
  });
  it("writes clock times the way the user reads them", () => {
    const at = new Date("2026-12-11T21:00:00Z"); // 3 PM in Chicago
    expect(clockText(at, TZ, true)).toBe("3:00 PM");
    expect(clockText(at, TZ, false)).toBe("15:00");
  });
  it("the weather suggestion says Fahrenheit to a US user", () => {
    const s: WeatherSignals = { cold: true, frost: true, warm: false, heat: false, meanMin: 3, minMin: -2, maxMax: 12, days: 7 };
    expect(describeWeather("cold", s, true)).toBe("lows average 37°F this week");
    expect(describeWeather("frost", s, true)).toBe("a low of 28°F is forecast");
    expect(describeWeather("cold", s)).toBe("lows average 3°C this week");
  });
});

describe("a monthly item on the 31st", () => {
  const day = (y: number, m: number, d: number) => zonedToUtc(y, m, d, 0, 0, TZ).toISOString();
  const roll = (rule: string, months: number) => {
    let w = { window_start: day(2026, 1, 31), window_end: day(2026, 2, 1), due_at: null as string | null };
    const seen: string[] = [];
    for (let i = 0; i < months; i++) {
      // Done on the day it is due.
      w = rollRecurring(w, rule, new Date(Date.parse(w.window_start!) + 12 * 3600_000), TZ) as typeof w;
      seen.push(civilToIso(civilOf(new Date(w.window_start!), TZ)));
    }
    return seen;
  };
  it("pins the day into the rule when it starts on the 29th to 31st", () => {
    expect(pinMonthDay("FREQ=MONTHLY", { year: 2026, month: 1, day: 31 })).toBe("FREQ=MONTHLY;BYMONTHDAY=31");
    expect(pinMonthDay("FREQ=YEARLY", { year: 2028, month: 2, day: 29 })).toBe("FREQ=YEARLY;BYMONTHDAY=29");
    expect(pinMonthDay("FREQ=MONTHLY", { year: 2026, month: 1, day: 15 })).toBe("FREQ=MONTHLY");
    expect(pinMonthDay("FREQ=WEEKLY", { year: 2026, month: 1, day: 31 })).toBe("FREQ=WEEKLY");
    expect(pinMonthDay("FREQ=MONTHLY;BYMONTHDAY=-1", { year: 2026, month: 1, day: 31 })).toBe("FREQ=MONTHLY;BYMONTHDAY=-1");
    expect(describeRule(parseRule("FREQ=MONTHLY;BYMONTHDAY=31")!)).toBe("every month on day 31");
  });
  it("stays on the 31st after February instead of drifting to the 28th for good", () => {
    expect(roll("FREQ=MONTHLY", 3)).toEqual(["2026-02-28", "2026-03-28", "2026-04-28"]); // the drift, without the pin
    expect(roll(pinMonthDay("FREQ=MONTHLY", { year: 2026, month: 1, day: 31 }), 4)).toEqual(["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
  });
});

describe("with the database", () => {
  let repo: Repo;
  const json = (method: string, body: unknown) => new Request("https://m.test/x", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  beforeEach(async () => {
    const env = { DB: makeD1() } as unknown as Env;
    repo = new Repo(env, await Cipher.fromSecret(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")), TZ);
  });

  it("editing an item's date ends an earlier snooze, so the reminder fires at the new time", async () => {
    const id = "01J00000000000000000000009";
    const now = new Date();
    const iso = now.toISOString();
    const nextWeek = new Date(now.getTime() + 7 * 86400_000).toISOString();
    await repo.db
      .prepare("INSERT INTO items (id, kind, title_enc, status, window_start, window_end, snoozed_until, created_at, updated_at) VALUES (?, 'task', ?, 'open', ?, ?, ?, ?, ?)")
      .bind(id, await repo.cipher.encrypt("Call the bank", `items:${id}:title`), iso, nextWeek, nextWeek, iso, iso)
      .run();
    const due = new Date(now.getTime() + 3600_000);
    await patchItem(repo, json("PATCH", { due_at: due.toISOString() }), id, TZ);
    const row = (await repo.getItemRow(id))!;
    expect(row.snoozed_until).toBeNull();
    expect(dueReminders([row], new Date(due.getTime() + 60_000), { tz: TZ, ...DEFAULT_REMINDER_SETTINGS })).toEqual([{ itemId: id, kind: "start" }]);
  });

  it("renaming a person renames their coming reminders", async () => {
    const p = await repo.createPerson("Em", "daughter", []);
    await addFactSmart(repo, { subjectType: "person", subjectId: p.id, key: "birthday", value: "--03-03", source: "told" }, TZ);
    const titles = async () => {
      const { results } = await repo.db.prepare("SELECT id, payload_enc FROM triggers WHERE anchor_type = 'fact'").all<{ id: string; payload_enc: string }>();
      return Promise.all(results.map(async (t) => (JSON.parse(await repo.cipher.decrypt(t.payload_enc, `triggers:${t.id}:payload`)) as { title: string }).title));
    };
    const before = await titles();
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((t) => t.includes("Em"))).toBe(true);
    await patchPerson(repo, json("PATCH", { name: "Emma" }), p.id, TZ);
    const after = await titles();
    expect(after).toHaveLength(before.length);
    expect(after.every((t) => t.includes("Emma"))).toBe(true);
  });
});
