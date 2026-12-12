// ControlStore over Control D1. Plain queries on the primary (no D1 read-replica session is opened),
// so a revoked session or removed membership takes effect on the next request.
import type { ChannelRow, ControlStore, MembershipRow, NewChannel, NewSession, Role, SessionRecord, UserRow, WidgetKeyRow } from "./env";

interface ChannelDbRow { phone_number_id: string; waba_id: string; tenant_id: string; display_phone: string | null; token_cipher: string }

const toChannel = (r: ChannelDbRow): ChannelRow => ({
  phoneNumberId: r.phone_number_id, wabaId: r.waba_id, tenantId: r.tenant_id, displayPhone: r.display_phone, tokenCipher: r.token_cipher,
});

const parseOrigins = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

export function createD1ControlStore(db: D1Database): ControlStore {
  return {
    async createLoginToken(tokenHash, email, expiresAt) {
      await db.prepare("INSERT INTO login_tokens (token_hash, email, expires_at, used) VALUES (?, ?, ?, 0)").bind(tokenHash, email, expiresAt).run();
    },
    async consumeLoginToken(tokenHash, now) {
      const row = await db
        .prepare("UPDATE login_tokens SET used = 1 WHERE token_hash = ? AND used = 0 AND expires_at > ? RETURNING email")
        .bind(tokenHash, now)
        .first<{ email: string }>();
      return row?.email ?? null;
    },
    async getUserByEmail(email) {
      return (await db.prepare("SELECT id, email, name FROM users WHERE email = ?").bind(email).first<UserRow>()) ?? null;
    },
    async listMemberships(userId) {
      const res = await db
        .prepare("SELECT tenant_id, role FROM memberships WHERE user_id = ? ORDER BY tenant_id")
        .bind(userId)
        .all<{ tenant_id: string; role: Role }>();
      return res.results.map((r): MembershipRow => ({ tenantId: r.tenant_id, role: r.role }));
    },
    async createSession(s: NewSession) {
      await db
        .prepare("INSERT INTO sessions (id_hash, user_id, tenant_id, csrf, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(s.idHash, s.userId, s.tenantId, s.csrf, s.expiresAt, s.createdAt)
        .run();
    },
    async getSession(idHash) {
      const r = await db
        .prepare(
          `SELECT s.user_id, s.tenant_id, s.csrf, s.expires_at, m.role, u.name, u.email
             FROM sessions s
             JOIN memberships m ON m.tenant_id = s.tenant_id AND m.user_id = s.user_id
             JOIN users u ON u.id = s.user_id
            WHERE s.id_hash = ?`,
        )
        .bind(idHash)
        .first<{ user_id: string; tenant_id: string; csrf: string; expires_at: number; role: Role; name: string; email: string }>();
      if (!r) return null;
      const rec: SessionRecord = { userId: r.user_id, tenantId: r.tenant_id, csrf: r.csrf, expiresAt: r.expires_at, role: r.role, name: r.name, email: r.email };
      return rec;
    },
    async deleteSession(idHash) {
      await db.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(idHash).run();
    },
    async deleteSessionsForUser(userId) {
      await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
    },
    async getChannel(phoneNumberId) {
      const r = await db
        .prepare("SELECT phone_number_id, waba_id, tenant_id, display_phone, token_cipher FROM channels WHERE phone_number_id = ?")
        .bind(phoneNumberId)
        .first<ChannelDbRow>();
      return r ? toChannel(r) : null;
    },
    async listChannelsForTenant(tenantId) {
      const res = await db
        .prepare("SELECT phone_number_id, waba_id, tenant_id, display_phone, token_cipher FROM channels WHERE tenant_id = ? ORDER BY created_at")
        .bind(tenantId)
        .all<ChannelDbRow>();
      return res.results.map(toChannel);
    },
    async getTenantForWaba(wabaId) {
      const res = await db.prepare("SELECT DISTINCT tenant_id FROM channels WHERE waba_id = ? LIMIT 2").bind(wabaId).all<{ tenant_id: string }>();
      return res.results.length === 1 ? (res.results[0]?.tenant_id ?? null) : null;
    },
    async bindChannel(c: NewChannel) {
      // One statement: insert, or refresh the row only if it already belongs to the same tenant.
      const res = await db
        .prepare(
          `INSERT INTO channels (phone_number_id, waba_id, tenant_id, display_phone, token_cipher, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(phone_number_id) DO UPDATE SET
             waba_id = excluded.waba_id, display_phone = excluded.display_phone, token_cipher = excluded.token_cipher
           WHERE channels.tenant_id = excluded.tenant_id`,
        )
        .bind(c.phoneNumberId, c.wabaId, c.tenantId, c.displayPhone, c.tokenCipher, c.createdAt)
        .run();
      return res.meta.changes > 0 ? "bound" : "conflict";
    },
    async getWidgetKey(key) {
      const r = await db
        .prepare("SELECT key, tenant_id, allowed_origins FROM widget_keys WHERE key = ?")
        .bind(key)
        .first<{ key: string; tenant_id: string; allowed_origins: string }>();
      if (!r) return null;
      const row: WidgetKeyRow = { key: r.key, tenantId: r.tenant_id, allowedOrigins: parseOrigins(r.allowed_origins) };
      return row;
    },
    async audit(actor, action, tenantId, at) {
      await db
        .prepare("INSERT INTO platform_audit (id, at, actor, action, tenant_id) VALUES (?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), at, actor, action, tenantId)
        .run();
    },
    async purgeExpired(now) {
      await db.batch([
        db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
        db.prepare("DELETE FROM login_tokens WHERE expires_at <= ?").bind(now),
      ]);
    },
  };
}
