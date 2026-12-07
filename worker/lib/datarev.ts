// A cheap fingerprint of everything suggestions, the day planner and the summary are built from. When it moves,
// what was computed from the old data is recomputed. One query, no decryption.
//
// - `data_rev` is bumped by triggers (migration 0011) on every change to items, facts, people, things and calendar
//   events, including edits that keep no timestamp. Bookkeeping writes (a reminder sent, a sync that found nothing new)
//   do not bump it, so they no longer trigger replans.
// - The settings that change what is suggested: holidays, home location, time zone, and the day's forecast.
// - The local date, so yesterday's suggestions never outlive midnight.
export async function dataFingerprint(db: D1Database, today = ""): Promise<string> {
  const r = await db
    .prepare(
      `SELECT
         (SELECT rev FROM data_rev WHERE id = 1) AS rev,
         (SELECT group_concat(key || '=' || value, ';') FROM (SELECT key, value FROM settings WHERE key IN ('holidays', 'home_lat', 'home_lon', 'tz') ORDER BY key)) AS prefs,
         (SELECT substr(value, 1, 40) FROM settings WHERE key = 'weather') AS weather`,
    )
    .first<Record<string, string | number | null>>();
  return [today, ...(r ? Object.values(r) : [])].map((v) => v ?? "").join("|");
}
