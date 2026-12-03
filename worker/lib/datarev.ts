// A cheap fingerprint of everything suggestions and summaries are built from. When anything the user changes
// (an item added, done, snoozed or edited, a fact or person, a thing, a calendar sync) moves it, what was computed
// from the old data is recomputed. One query, no decryption.
export async function dataFingerprint(db: D1Database): Promise<string> {
  const r = await db
    .prepare(
      `SELECT
         (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*) FROM items) AS items,
         (SELECT COUNT(*) FROM items WHERE status = 'open') AS open_items,
         (SELECT COALESCE(MAX(created_at), '') || ':' || COUNT(*) FROM facts WHERE active = 1) AS facts,
         (SELECT COALESCE(MAX(created_at), '') || ':' || COUNT(*) FROM people) AS people,
         (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*) FROM things) AS things,
         (SELECT COALESCE(MAX(synced_at), '') FROM google_calendars WHERE enabled = 1) AS calendars,
         (SELECT COUNT(*) FROM calendar_events) AS events`,
    )
    .first<Record<string, string | number>>();
  return r ? Object.values(r).join("|") : "";
}
