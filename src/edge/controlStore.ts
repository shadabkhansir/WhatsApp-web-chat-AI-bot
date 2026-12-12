// ControlStore over Control D1. Plain queries on the primary (no D1 read-replica session is opened),
// so a revoked session or removed membership takes effect on the next request.
import type {
  ChannelRow, ControlStore, MembershipRow, NewChannel, NewSession, PlanRow, Role, SessionRecord, SubscriptionRow, SubscriptionStatus,
  TenantOverview, TenantRow, TenantStatus, UserRow, WidgetKeyRow,
} from "./env";

interface SubDbRow {
  tenant_id: string; plan_id: string; status: SubscriptionStatus; trial_ends_at: number | null; current_period_end: number | null;
  provider_ref: string | null; checkout_ref: string; past_due_since: number | null; last_event_at: number;
}
const SUB_COLS = "tenant_id, plan_id, status, trial_ends_at, current_period_end, provider_ref, checkout_ref, past_due_since, last_event_at";
const toSub = (r: SubDbRow): SubscriptionRow => ({
  tenantId: r.tenant_id, planId: r.plan_id, status: r.status, trialEndsAt: r.trial_ends_at, currentPeriodEnd: r.current_period_end,
  providerRef: r.provider_ref, checkoutRef: r.checkout_ref, pastDueSince: r.past_due_since, lastEventAt: r.last_event_at,
});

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
    async originHasWidget(origin) {
      const r = await db
        .prepare("SELECT 1 AS x FROM widget_keys, json_each(widget_keys.allowed_origins) WHERE json_each.value = ? LIMIT 1")
        .bind(origin)
        .first<{ x: number }>();
      return !!r;
    },

    /* ---------- wave 2: signup, tenants, team ---------- */

    async createTenantWithOwner(t) {
      if (await db.prepare("SELECT 1 AS x FROM users WHERE email = ?").bind(t.email).first()) return "email_taken";
      try {
        // db.batch is one transaction: a unique-email race rolls everything back.
        await db.batch([
          db.prepare("INSERT INTO users (id, email, name, created_at) VALUES (?, ?, '', ?)").bind(t.userId, t.email, t.now),
          db
            .prepare("INSERT INTO tenants (id, name, plan, status, timezone, country, industry, created_at) VALUES (?, ?, 'trial', 'active', ?, ?, ?, ?)")
            .bind(t.tenantId, t.name, t.timezone, t.country, t.industry, t.now),
          db.prepare("INSERT INTO memberships (tenant_id, user_id, role) VALUES (?, ?, 'owner')").bind(t.tenantId, t.userId),
          db.prepare("INSERT INTO widget_keys (key, tenant_id, allowed_origins) VALUES (?, ?, '[]')").bind(t.widgetKey, t.tenantId),
          db
            .prepare("INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at, checkout_ref, updated_at) VALUES (?, 'trial', 'trialing', ?, ?, ?)")
            .bind(t.tenantId, t.trialEndsAt, t.checkoutRef, t.now),
        ]);
      } catch {
        return "email_taken";
      }
      return "created";
    },
    async getTenant(tenantId) {
      const r = await db
        .prepare("SELECT id, name, plan, status, timezone, country FROM tenants WHERE id = ?")
        .bind(tenantId)
        .first<TenantRow>();
      return r ?? null;
    },
    async setTenantStatus(tenantId, status) {
      const res = await db.prepare("UPDATE tenants SET status = ? WHERE id = ? AND status != 'deleted'").bind(status, tenantId).run();
      return res.meta.changes > 0;
    },
    async listMembers(tenantId) {
      const res = await db
        .prepare("SELECT u.id AS userId, u.email, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = ? ORDER BY u.email")
        .bind(tenantId)
        .all<{ userId: string; email: string; name: string; role: Role }>();
      return res.results;
    },
    async upsertMember(tenantId, email, role, newUserId, now) {
      await db.prepare("INSERT INTO users (id, email, name, created_at) VALUES (?, ?, '', ?) ON CONFLICT(email) DO NOTHING").bind(newUserId, email, now).run();
      const user = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<{ id: string }>();
      if (!user) throw new Error("user_missing");
      const existing = await db.prepare("SELECT 1 AS x FROM memberships WHERE tenant_id = ? AND user_id = ?").bind(tenantId, user.id).first();
      await db
        .prepare("INSERT INTO memberships (tenant_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(tenant_id, user_id) DO UPDATE SET role = excluded.role")
        .bind(tenantId, user.id, role)
        .run();
      return { userId: user.id, added: !existing };
    },
    async removeMember(tenantId, userId) {
      const res = await db.prepare("DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?").bind(tenantId, userId).run();
      return res.meta.changes > 0;
    },
    async deleteSessionsForMember(tenantId, userId) {
      await db.prepare("DELETE FROM sessions WHERE tenant_id = ? AND user_id = ?").bind(tenantId, userId).run();
    },
    async unbindChannel(tenantId, phoneNumberId) {
      const res = await db.prepare("DELETE FROM channels WHERE phone_number_id = ? AND tenant_id = ?").bind(phoneNumberId, tenantId).run();
      return res.meta.changes > 0;
    },
    async deleteTenant(tenantId, now) {
      const chans = await db.prepare("SELECT phone_number_id FROM channels WHERE tenant_id = ?").bind(tenantId).all<{ phone_number_id: string }>();
      const members = await db.prepare("SELECT user_id FROM memberships WHERE tenant_id = ?").bind(tenantId).all<{ user_id: string }>();
      await db.batch([
        db.prepare("UPDATE tenants SET status = 'deleted', deleted_at = ? WHERE id = ?").bind(now, tenantId),
        db.prepare("DELETE FROM channels WHERE tenant_id = ?").bind(tenantId),
        db.prepare("DELETE FROM widget_keys WHERE tenant_id = ?").bind(tenantId),
        db.prepare("DELETE FROM sessions WHERE tenant_id = ?").bind(tenantId),
        db.prepare("DELETE FROM memberships WHERE tenant_id = ?").bind(tenantId),
        db.prepare("UPDATE subscriptions SET status = 'cancelled', updated_at = ? WHERE tenant_id = ?").bind(now, tenantId),
        db.prepare("DELETE FROM usage_totals WHERE tenant_id = ?").bind(tenantId),
      ]);
      return { phoneNumberIds: chans.results.map((c) => c.phone_number_id), userIds: members.results.map((m) => m.user_id) };
    },

    /* ---------- wave 2: plans, subscriptions, usage ---------- */

    async listPlans() {
      const res = await db
        .prepare("SELECT id, name, price_usd AS priceUsd, replies_per_month AS repliesPerMonth, seats, numbers FROM plans ORDER BY price_usd")
        .all<PlanRow>();
      return res.results;
    },
    async getSubscription(tenantId) {
      const r = await db.prepare(`SELECT ${SUB_COLS} FROM subscriptions WHERE tenant_id = ?`).bind(tenantId).first<SubDbRow>();
      return r ? toSub(r) : null;
    },
    async findSubscription(providerRef, checkoutRef) {
      if (providerRef) {
        const r = await db.prepare(`SELECT ${SUB_COLS} FROM subscriptions WHERE provider_ref = ?`).bind(providerRef).first<SubDbRow>();
        if (r) return toSub(r);
      }
      if (checkoutRef) {
        const r = await db.prepare(`SELECT ${SUB_COLS} FROM subscriptions WHERE checkout_ref = ?`).bind(checkoutRef).first<SubDbRow>();
        if (r) return toSub(r);
      }
      return null;
    },
    async updateSubscription(tenantId, patch, now) {
      const cols: Record<string, string> = {
        planId: "plan_id", status: "status", currentPeriodEnd: "current_period_end", providerRef: "provider_ref", pastDueSince: "past_due_since", lastEventAt: "last_event_at",
      };
      const sets: string[] = ["updated_at = ?"];
      const vals: unknown[] = [now];
      for (const [k, v] of Object.entries(patch)) {
        const col = cols[k];
        if (!col || v === undefined) continue;
        sets.push(`${col} = ?`);
        vals.push(v);
      }
      const stmts = [db.prepare(`UPDATE subscriptions SET ${sets.join(", ")} WHERE tenant_id = ?`).bind(...vals, tenantId)];
      // tenants.plan mirrors the subscription for cheap listing.
      if (patch.planId) stmts.push(db.prepare("UPDATE tenants SET plan = ? WHERE id = ?").bind(patch.planId, tenantId));
      await db.batch(stmts);
    },
    async billingEventSeen(eventId) {
      return !!(await db.prepare("SELECT 1 AS x FROM billing_events WHERE id = ?").bind(eventId).first());
    },
    async recordBillingEvent(eventId, now) {
      await db.prepare("INSERT OR IGNORE INTO billing_events (id, at) VALUES (?, ?)").bind(eventId, now).run();
    },
    async pauseLapsedSubscriptions(now, pastDueBefore) {
      const res = await db
        .prepare(
          `UPDATE subscriptions SET status = 'paused', updated_at = ?
            WHERE (status = 'trialing' AND trial_ends_at IS NOT NULL AND trial_ends_at <= ?)
               OR (status = 'past_due' AND past_due_since IS NOT NULL AND past_due_since <= ?)
           RETURNING tenant_id`,
        )
        .bind(now, now, pastDueBefore)
        .all<{ tenant_id: string }>();
      return res.results.map((r) => r.tenant_id);
    },
    async listTenantOverviews() {
      const res = await db
        .prepare(
          `SELECT t.id, t.name, t.plan, t.status, t.created_at AS createdAt, s.status AS subscriptionStatus, s.trial_ends_at AS trialEndsAt,
                  EXISTS (SELECT 1 FROM channels c WHERE c.tenant_id = t.id) AS connected
             FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id = t.id
            WHERE t.status != 'deleted' ORDER BY t.created_at`,
        )
        .all<{ id: string; name: string; plan: string; status: TenantStatus; createdAt: number; subscriptionStatus: SubscriptionStatus | null; trialEndsAt: number | null; connected: number }>();
      return res.results.map((r): TenantOverview => ({ ...r, connected: !!r.connected }));
    },
    async upsertUsage(tenantId, month, usage) {
      const stmts = Object.entries(usage)
        .filter(([, v]) => Number.isFinite(v))
        .map(([k, v]) =>
          db
            .prepare(
              `INSERT INTO usage_totals (tenant_id, month, key, value) VALUES (?, ?, ?, ?)
               ON CONFLICT(tenant_id, month, key) DO UPDATE SET value = MAX(usage_totals.value, excluded.value)`,
            )
            .bind(tenantId, month, k, v),
        );
      if (stmts.length > 0) await db.batch(stmts);
    },
    async getUsage(tenantId, month) {
      const res = await db.prepare("SELECT key, value FROM usage_totals WHERE tenant_id = ? AND month = ?").bind(tenantId, month).all<{ key: string; value: number }>();
      return Object.fromEntries(res.results.map((r) => [r.key, r.value]));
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
