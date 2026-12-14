// Core schema of the per-tenant SQLite database. Additive, idempotent steps only.
import type { Db, Migration } from "../shared/contracts";

export const CORE_MIGRATIONS: Migration[] = [
  {
    id: "core_001",
    sql: [
      `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS contacts (
         id TEXT PRIMARY KEY, verified INTEGER NOT NULL DEFAULT 0, phone TEXT, profile_name TEXT, created_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS contact_identities (
         channel TEXT NOT NULL, external_user_id TEXT NOT NULL, contact_id TEXT NOT NULL,
         PRIMARY KEY (channel, external_user_id))`,
      `CREATE INDEX IF NOT EXISTS idx_identities_contact ON contact_identities (contact_id)`,
      `CREATE TABLE IF NOT EXISTS conversations (
         id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, channel TEXT NOT NULL,
         mode TEXT NOT NULL DEFAULT 'agent', mode_changed_at INTEGER NOT NULL,
         last_customer_at INTEGER, last_staff_at INTEGER,
         last_seq INTEGER NOT NULL DEFAULT 0,           -- numbering of messages
         last_activity_seq INTEGER NOT NULL DEFAULT 0,  -- the fence: customer, staff and non-auto echo messages
         referral TEXT, needs_person INTEGER NOT NULL DEFAULT 0, needs_reason TEXT,
         reopened_after_optout INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_conversations_contact ON conversations (contact_id, channel)`,
      `CREATE TABLE IF NOT EXISTS messages (
         id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL,
         direction TEXT NOT NULL CHECK (direction IN ('in','out')),
         author TEXT NOT NULL CHECK (author IN ('customer','agent','staff','app','system')),
         kind TEXT NOT NULL, text TEXT, payload_id TEXT, media_id TEXT,
         external_id TEXT UNIQUE, status TEXT, turn_id TEXT, at INTEGER NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conversation_id, seq)`,
      `CREATE TABLE IF NOT EXISTS seen_deliveries (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS turns (
         id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('pending','running','done','discarded','failed')),
         due_at INTEGER NOT NULL, first_at INTEGER NOT NULL, started_seq INTEGER,
         attempts INTEGER NOT NULL DEFAULT 0, started_at INTEGER)`,
      `CREATE INDEX IF NOT EXISTS idx_turns_status ON turns (status, due_at)`,
      `CREATE TABLE IF NOT EXISTS tool_journal (key TEXT PRIMARY KEY, tool TEXT NOT NULL, result TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS outbox (
         id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, message_id TEXT, content TEXT NOT NULL,
         status TEXT NOT NULL CHECK (status IN ('queued','sending','sent','failed','awaiting_status')),
         attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, external_id TEXT, error TEXT,
         created_at INTEGER NOT NULL,
         bypass_suppression INTEGER NOT NULL DEFAULT 0)`, // only the one opt-out confirmation sets this
      `CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox (status, next_at)`,
      `CREATE TABLE IF NOT EXISTS jobs (
         id TEXT PRIMARY KEY, kind TEXT NOT NULL, due_at INTEGER NOT NULL, payload TEXT, done INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS usage (month TEXT NOT NULL, key TEXT NOT NULL, value INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (month, key))`,
      `CREATE TABLE IF NOT EXISTS suppression (hash TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
      // content-free: never store text, phone numbers or ids of people here
      `CREATE TABLE IF NOT EXISTS turn_events (at INTEGER NOT NULL, kind TEXT NOT NULL, ms INTEGER)`,
      // wave 2 (added to core_001 because nothing is deployed yet; after the first deploy new tables need a new migration id)
      // tick effects (reminders ...): one row per dedupe key, written in the same transaction as the outbox row
      `CREATE TABLE IF NOT EXISTS sent_effects (dedupe_key TEXT PRIMARY KEY, at INTEGER NOT NULL, outcome TEXT)`,
      // web-to-WhatsApp link codes: only the SHA-256 of the code is stored
      `CREATE TABLE IF NOT EXISTS link_codes (
         code_hash TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
         used_at INTEGER, created_at INTEGER NOT NULL)`,
      // account-level notices for the owner app (reconnect, template category change, limit reached). No customer data.
      `CREATE TABLE IF NOT EXISTS tenant_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT)`,
    ],
  },
];

/** Applies the core migrations and then `migrations` (all packs' migrations), each id once. */
export function runMigrations(db: Db, migrations: Migration[] = []): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)`);
  const applied = new Set(db.exec<{ id: string }>(`SELECT id FROM schema_migrations`).map((r) => r.id));
  for (const m of [...CORE_MIGRATIONS, ...migrations]) {
    if (applied.has(m.id)) continue;
    db.transaction(() => {
      for (const sql of m.sql) db.exec(sql);
      db.exec(`INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)`, m.id, Date.now());
    });
    applied.add(m.id);
  }
}
