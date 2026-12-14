// Restorable backup: the tables as stored (encrypted columns stay encrypted), then the whole file is sealed with
// DATA_KEY. Restoring needs nothing but the file and DATA_KEY: `node scripts/restore.mjs` turns it into SQL for
// `wrangler d1 execute`. Unlike the JSON export (decrypted, for you to read), this brings back sign-in too.

/** In foreign-key order. Left out: sessions, login attempts and invite links (short-lived), push devices (re-subscribe after a
 * restore), search vectors (rebuilt by the cron from the notes) and Google events (fetched again). File bytes stay
 * in R2 under files/. */
export const SNAPSHOT_TABLES = [
  "settings",
  "people",
  "captures",
  "items",
  "facts",
  "things",
  "places",
  "links",
  "triggers",
  "patterns",
  "tips",
  "events",
  "passkeys",
  "members",
  "api_tokens",
  "files",
  "google_accounts",
  "google_calendars",
  "chat_messages",
  "chat_actions",
  "lists",
  "list_entries",
] as const;

/** Settings that are only transient state. */
const SKIP_SETTING = /^(challenge:|brief:|gstate:|cron_last_run$)/; // chat_summary is kept: it belongs with chat_messages

export interface Snapshot {
  format: "muninn-snapshot";
  version: 1;
  created_at: string;
  tables: Record<string, Record<string, unknown>[]>;
}

export async function buildSnapshot(db: D1Database, now = new Date()): Promise<Snapshot> {
  const tables: Snapshot["tables"] = {};
  for (const t of SNAPSHOT_TABLES) {
    const { results } = await db.prepare(`SELECT * FROM ${t}`).all<Record<string, unknown>>();
    tables[t] =
      t === "settings"
        ? results.filter((r) => !SKIP_SETTING.test(String(r.key)))
        : // Events are not backed up, so a restored calendar must not think its (empty) copy is current.
          t === "google_calendars"
          ? results.map((r) => ({ ...r, events_hash: null, synced_at: null }))
          : results;
  }
  return { format: "muninn-snapshot", version: 1, created_at: now.toISOString(), tables };
}
