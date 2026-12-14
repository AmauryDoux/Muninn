// How numbers the user reads are written: temperatures and clock times. One place decides, so the morning message,
// the suggestions, the summary and the notifications always agree. Pure: no I/O.

export interface Style {
  /** Temperatures in °F rather than °C. */
  fahrenheit: boolean;
  /** "3:00 PM" rather than "15:00". */
  h12: boolean;
}

/**
 * US conventions when the user's currency is USD (the default), metric and 24h otherwise. The currency is the only
 * regional setting the server holds; the app itself formats with the phone's own locale.
 */
export function styleFor(currency: string | null | undefined): Style {
  const us = (currency ?? "USD").toUpperCase() === "USD";
  return { fahrenheit: us, h12: us };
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
