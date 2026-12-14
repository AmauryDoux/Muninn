// How numbers the user reads are written: temperatures and clock times. One place decides, so the morning message,
// the suggestions, the summary and the notifications always agree. Pure: no I/O.

export interface Style {
  /** Temperatures in °F rather than °C. */
  fahrenheit: boolean;
  /** "3:00 PM" rather than "15:00". */
  h12: boolean;
}

/**
 * The user's choice in Settings ("temp_unit": F or C, "clock": 12 or 24); "auto" or unset follows the currency: US
 * conventions for USD (the default), metric and 24h otherwise. The app itself formats with the phone's own locale
 * unless the user chose.
 */
export function styleFor(currency: string | null | undefined, tempUnit?: string | null, clock?: string | null): Style {
  const us = (currency ?? "USD").toUpperCase() === "USD";
  return { fahrenheit: tempUnit === "F" ? true : tempUnit === "C" ? false : us, h12: clock === "12" ? true : clock === "24" ? false : us };
}

/** styleFor from a settings map. */
export function styleOf(m: Map<string, string>): Style {
  return styleFor(m.get("currency"), m.get("temp_unit"), m.get("clock"));
}

/** A Celsius reading in the user's unit, rounded: "37°F" or "3°C". */
export function degrees(celsius: number, fahrenheit: boolean): string {
  return `${Math.round(fahrenheit ? (celsius * 9) / 5 + 32 : celsius)}°${fahrenheit ? "F" : "C"}`;
}

/** "48 to 61°F": a day's low and high. */
export function degreeRange(lowC: number, highC: number, fahrenheit: boolean): string {
  const n = (c: number) => Math.round(fahrenheit ? (c * 9) / 5 + 32 : c);
  return `${n(lowC)} to ${n(highC)}°${fahrenheit ? "F" : "C"}`;
}

/** A clock time in the user's zone: "3:00 PM" or "15:00". */
export function clockText(at: Date, tz: string, h12: boolean): string {
  return h12
    ? new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(/ /g, " ")
    : new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}
