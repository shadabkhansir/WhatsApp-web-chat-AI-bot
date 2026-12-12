// Test fakes for the edge. Not imported by production code.
import type { InboundMessage, ParsedWebhook, StaffIdentity, TenantApi, TenantApiV2, TenantLimits, TenantProfile, VisitorMessage } from "../shared/contracts";
import type { AccountDeps } from "./account";
import type { ApiDeps } from "./api";
import type { AuthDeps } from "./auth";
import { createFakeBillingProvider } from "./billing";
import type { OperatorDeps } from "./operator";
import { FALLBACK_PLANS } from "./plans";
import { sha256Hex } from "./crypto";
import type { ChannelRow, ControlStore, NewSession, PlanRow, Role, SubscriptionRow, TenantRow, UserRow, WidgetKeyRow } from "./env";
import { createApp, type AppDeps } from "./router";
import { lookupTenant, type RetryPointer, type WebhookDeps } from "./webhook";
import type { WidgetDeps } from "./widget";

export interface MemoryControlStore extends ControlStore {
  users: Map<string, UserRow>;
  memberships: { tenantId: string; userId: string; role: Role }[];
  sessions: Map<string, NewSession>;
  loginTokens: Map<string, { email: string; expiresAt: number; used: boolean }>;
  channels: Map<string, ChannelRow>;
  widgetKeys: Map<string, WidgetKeyRow>;
  auditLog: { actor: string; action: string; tenantId: string | null }[];
  tenants: Map<string, TenantRow & { createdAt: number; industry?: string }>;
  subscriptions: Map<string, SubscriptionRow>;
  plans: PlanRow[];
  billingEvents: Set<string>;
  usage: Map<string, Record<string, number>>;
  /** Also creates the tenant (name = id, trialing on the trial plan) when it does not exist yet. */
  addUser(id: string, email: string, name: string, tenantId: string, role: Role): void;
  addTenant(id: string, name?: string, sub?: Partial<SubscriptionRow>): void;
}

export function createMemoryControlStore(): MemoryControlStore {
  const s: MemoryControlStore = {
    users: new Map(), memberships: [], sessions: new Map(), loginTokens: new Map(), channels: new Map(), widgetKeys: new Map(), auditLog: [],
    tenants: new Map(), subscriptions: new Map(), plans: [...FALLBACK_PLANS], billingEvents: new Set(), usage: new Map(),
    addTenant(id, name = id, sub = {}) {
      s.tenants.set(id, { id, name, plan: sub.planId ?? "trial", status: "active", timezone: "UTC", country: null, createdAt: s.tenants.size });
      s.subscriptions.set(id, {
        tenantId: id, planId: "trial", status: "trialing", trialEndsAt: Date.UTC(2027, 0, 1), currentPeriodEnd: null,
        providerRef: null, checkoutRef: `co_${id}`, pastDueSince: null, lastEventAt: 0, ...sub,
      });
    },
    addUser(id, email, name, tenantId, role) {
      if (!s.tenants.has(tenantId)) s.addTenant(tenantId);
      s.users.set(id, { id, email, name });
      s.memberships.push({ tenantId, userId: id, role });
    },
    async createLoginToken(tokenHash, email, expiresAt) { s.loginTokens.set(tokenHash, { email, expiresAt, used: false }); },
    async consumeLoginToken(tokenHash, now) {
      const t = s.loginTokens.get(tokenHash);
      if (!t || t.used || t.expiresAt <= now) return null;
      t.used = true;
      return t.email;
    },
    async getUserByEmail(email) { return [...s.users.values()].find((u) => u.email === email) ?? null; },
    async listMemberships(userId) { return s.memberships.filter((m) => m.userId === userId).map((m) => ({ tenantId: m.tenantId, role: m.role })); },
    async createSession(row) { s.sessions.set(row.idHash, row); },
    async getSession(idHash) {
      const row = s.sessions.get(idHash);
      if (!row) return null;
      const m = s.memberships.find((x) => x.userId === row.userId && x.tenantId === row.tenantId);
      const u = s.users.get(row.userId);
      if (!m || !u) return null;
      return { userId: row.userId, tenantId: row.tenantId, csrf: row.csrf, expiresAt: row.expiresAt, role: m.role, name: u.name, email: u.email };
    },
    async deleteSession(idHash) { s.sessions.delete(idHash); },
    async deleteSessionsForUser(userId) { for (const [k, v] of s.sessions) if (v.userId === userId) s.sessions.delete(k); },
    async getChannel(id) { return s.channels.get(id) ?? null; },
    async listChannelsForTenant(tenantId) { return [...s.channels.values()].filter((c) => c.tenantId === tenantId); },
    async getTenantForWaba(wabaId) {
      const ids = new Set([...s.channels.values()].filter((c) => c.wabaId === wabaId).map((c) => c.tenantId));
      return ids.size === 1 ? [...ids][0]! : null;
    },
    async bindChannel(c) {
      const existing = s.channels.get(c.phoneNumberId);
      if (existing && existing.tenantId !== c.tenantId) return "conflict";
      s.channels.set(c.phoneNumberId, { phoneNumberId: c.phoneNumberId, wabaId: c.wabaId, tenantId: c.tenantId, displayPhone: c.displayPhone, tokenCipher: c.tokenCipher });
      return "bound";
    },
    async getWidgetKey(key) { return s.widgetKeys.get(key) ?? null; },
    async originHasWidget(origin) { return [...s.widgetKeys.values()].some((k) => k.allowedOrigins.includes(origin)); },
    async createTenantWithOwner(t) {
      if ([...s.users.values()].some((u) => u.email === t.email)) return "email_taken";
      s.users.set(t.userId, { id: t.userId, email: t.email, name: "" });
      s.tenants.set(t.tenantId, { id: t.tenantId, name: t.name, plan: "trial", status: "active", timezone: t.timezone, country: t.country, industry: t.industry, createdAt: t.now });
      s.memberships.push({ tenantId: t.tenantId, userId: t.userId, role: "owner" });
      s.widgetKeys.set(t.widgetKey, { key: t.widgetKey, tenantId: t.tenantId, allowedOrigins: [] });
      s.subscriptions.set(t.tenantId, {
        tenantId: t.tenantId, planId: "trial", status: "trialing", trialEndsAt: t.trialEndsAt, currentPeriodEnd: null,
        providerRef: null, checkoutRef: t.checkoutRef, pastDueSince: null, lastEventAt: 0,
      });
      return "created";
    },
    async getTenant(id) {
      const t = s.tenants.get(id);
      return t ? { id: t.id, name: t.name, plan: t.plan, status: t.status, timezone: t.timezone, country: t.country } : null;
    },
    async setTenantStatus(id, status) {
      const t = s.tenants.get(id);
      if (!t || t.status === "deleted") return false;
      t.status = status;
      return true;
    },
    async listMembers(tenantId) {
      return s.memberships.filter((m) => m.tenantId === tenantId).map((m) => { const u = s.users.get(m.userId)!; return { userId: u.id, email: u.email, name: u.name, role: m.role }; });
    },
    async upsertMember(tenantId, email, role, newUserId) {
      let u = [...s.users.values()].find((x) => x.email === email);
      if (!u) s.users.set(newUserId, (u = { id: newUserId, email, name: "" }));
      const m = s.memberships.find((x) => x.tenantId === tenantId && x.userId === u.id);
      if (m) { m.role = role; return { userId: u.id, added: false }; }
      s.memberships.push({ tenantId, userId: u.id, role });
      return { userId: u.id, added: true };
    },
    async removeMember(tenantId, userId) {
      const i = s.memberships.findIndex((m) => m.tenantId === tenantId && m.userId === userId);
      if (i < 0) return false;
      s.memberships.splice(i, 1);
      return true;
    },
    async deleteSessionsForMember(tenantId, userId) { for (const [k, v] of s.sessions) if (v.userId === userId && v.tenantId === tenantId) s.sessions.delete(k); },
    async unbindChannel(tenantId, phoneNumberId) {
      if (s.channels.get(phoneNumberId)?.tenantId !== tenantId) return false;
      return s.channels.delete(phoneNumberId);
    },
    async deleteTenant(tenantId) {
      const t = s.tenants.get(tenantId);
      if (t) t.status = "deleted";
      const phoneNumberIds = [...s.channels.values()].filter((c) => c.tenantId === tenantId).map((c) => c.phoneNumberId);
      for (const id of phoneNumberIds) s.channels.delete(id);
      for (const [k, v] of s.widgetKeys) if (v.tenantId === tenantId) s.widgetKeys.delete(k);
      for (const [k, v] of s.sessions) if (v.tenantId === tenantId) s.sessions.delete(k);
      const userIds = s.memberships.filter((m) => m.tenantId === tenantId).map((m) => m.userId);
      s.memberships = s.memberships.filter((m) => m.tenantId !== tenantId);
      const sub = s.subscriptions.get(tenantId);
      if (sub) sub.status = "cancelled";
      for (const k of [...s.usage.keys()]) if (k.startsWith(`${tenantId}|`)) s.usage.delete(k);
      return { phoneNumberIds, userIds };
    },
    async listPlans() { return s.plans; },
    async getSubscription(tenantId) { const r = s.subscriptions.get(tenantId); return r ? { ...r } : null; },
    async findSubscription(providerRef, checkoutRef) {
      const all = [...s.subscriptions.values()];
      const r = (providerRef ? all.find((x) => x.providerRef === providerRef) : undefined) ?? (checkoutRef ? all.find((x) => x.checkoutRef === checkoutRef) : undefined);
      return r ? { ...r } : null;
    },
    async updateSubscription(tenantId, patch) {
      const r = s.subscriptions.get(tenantId);
      if (!r) return;
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) (r as unknown as Record<string, unknown>)[k] = v;
      const t = s.tenants.get(tenantId);
      if (t && patch.planId) t.plan = patch.planId;
    },
    async billingEventSeen(id) { return s.billingEvents.has(id); },
    async recordBillingEvent(id) { s.billingEvents.add(id); },
    async pauseLapsedSubscriptions(now, pastDueBefore) {
      const out: string[] = [];
      for (const r of s.subscriptions.values()) {
        const lapsed = (r.status === "trialing" && r.trialEndsAt !== null && r.trialEndsAt <= now) || (r.status === "past_due" && r.pastDueSince !== null && r.pastDueSince <= pastDueBefore);
        if (lapsed) { r.status = "paused"; out.push(r.tenantId); }
      }
      return out;
    },
    async listTenantOverviews() {
      return [...s.tenants.values()].filter((t) => t.status !== "deleted").map((t) => {
        const sub = s.subscriptions.get(t.id);
        return {
          id: t.id, name: t.name, plan: t.plan, status: t.status, subscriptionStatus: sub?.status ?? null, trialEndsAt: sub?.trialEndsAt ?? null,
          connected: [...s.channels.values()].some((c) => c.tenantId === t.id), createdAt: t.createdAt,
        };
      });
    },
    async upsertUsage(tenantId, month, usage) {
      const cur = s.usage.get(`${tenantId}|${month}`) ?? {};
      for (const [k, v] of Object.entries(usage)) cur[k] = Math.max(cur[k] ?? 0, v);
      s.usage.set(`${tenantId}|${month}`, cur);
    },
    async getUsage(tenantId, month) { return { ...(s.usage.get(`${tenantId}|${month}`) ?? {}) }; },
    async audit(actor, action, tenantId) { s.auditLog.push({ actor, action, tenantId }); },
    async purgeExpired(now) {
      for (const [k, v] of s.sessions) if (v.expiresAt <= now) s.sessions.delete(k);
      for (const [k, v] of s.loginTokens) if (v.expiresAt <= now) s.loginTokens.delete(k);
    },
  };
  return s;
}

export interface FakeTenant extends TenantApi, TenantApiV2 {
  configured: { profile?: Partial<TenantProfile>; limits?: TenantLimits; whatsappNumber?: string; autoReplies?: string[] }[];
  /** Last limits pushed by the edge. */
  limits: TenantLimits | null;
  closedUsers: string[];
  visitorReads: { conversationId: string; afterId?: string }[];
  linkCodes: string[];
  messagesByConversation: Map<string, VisitorMessage[]>;
  usage: { month: string; usage: Record<string, number> };
  failConfigure: boolean;
  whatsapp: ParsedWebhook[];
  web: InboundMessage[];
  staffCalls: { staff: StaffIdentity; method: string; path: string; body: unknown }[];
  failIngest: boolean;
}

export function createFakeTenant(): FakeTenant {
  const t: FakeTenant = {
    whatsapp: [], web: [], staffCalls: [], failIngest: false,
    configured: [], limits: null, closedUsers: [], visitorReads: [], linkCodes: [], messagesByConversation: new Map(),
    usage: { month: "2026-12", usage: {} }, failConfigure: false,
    async visitorMessages(conversationId, afterId) {
      t.visitorReads.push({ conversationId, ...(afterId ? { afterId } : {}) });
      return { messages: t.messagesByConversation.get(conversationId) ?? [] };
    },
    async createLinkCode(conversationId) { t.linkCodes.push(conversationId); return { code: `LINK-${t.linkCodes.length}` }; },
    async closeUserSockets(userId) { t.closedUsers.push(userId); },
    async usageSnapshot() { return t.usage; },
    async configure(patch) {
      if (t.failConfigure) throw new Error("configure failed");
      t.configured.push(patch);
      if (patch.limits) t.limits = patch.limits;
    },
    async ingestWhatsApp(parsed) {
      if (t.failIngest) throw new Error("ingest failed");
      t.whatsapp.push(parsed);
    },
    async ingestWeb(msg) {
      if (t.failIngest) throw new Error("ingest failed");
      t.web.push(msg);
      return { conversationId: "conv_1" };
    },
    async staffRequest(staff, method, path, body) {
      t.staffCalls.push({ staff, method, path, body });
      return { status: 200, body: { ok: true } };
    },
  };
  return t;
}

/** Records every tenant id the edge asked for, so tests can prove which objects were reachable. */
export function createFakeTenants() {
  const tenants = new Map<string, FakeTenant>();
  const requested: string[] = [];
  const forwarded: { tenantId: string; req: Request }[] = [];
  const get = (id: string): FakeTenant => {
    let t = tenants.get(id);
    if (!t) tenants.set(id, (t = createFakeTenant()));
    return t;
  };
  return {
    requested, forwarded, get,
    getTenant(id: string): TenantApi & TenantApiV2 { requested.push(id); return get(id); },
    async tenantFetch(id: string, req: Request): Promise<Response> { requested.push(id); forwarded.push({ tenantId: id, req }); return new Response("ws"); },
  };
}

/** Allows `max` calls per key, forever (no window). */
export function createCountingLimiter(max = Number.POSITIVE_INFINITY) {
  const counts = new Map<string, number>();
  return async (key: string): Promise<boolean> => {
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n <= max;
  };
}

export const APP_ORIGIN = "https://app.test";
export const SECRET = "test-session-secret";
export const TOKEN_KEY = "test-token-key";

export interface Harness {
  app(req: Request): Promise<Response>;
  store: MemoryControlStore;
  tenants: ReturnType<typeof createFakeTenants>;
  emails: { to: string; text: string }[];
  journal: Map<string, string>;
  queued: RetryPointer[];
  unknown: string[];
  clock: { now: number };
  deps: AppDeps;
  /** KV stand-in: channel cache deletions, the circuit flag, queued tenant-data deletions, onboarding calls. */
  uncached: string[];
  circuit: { open: boolean };
  dataDeletions: string[];
  onboardingCalls: string[];
  /** Creates a session directly in the store and returns the cookie and CSRF token. */
  login(userId: string, tenantId: string): Promise<{ cookie: string; csrf: string; sid: string }>;
}

/** Whole edge app over fakes. Signature rule for the fake Meta: header must equal "sig:" + appSecret. */
export const OPERATOR_TOKEN = "op-token";
export const OPERATOR_EMAIL = "ops@platform.test";

export function createHarness(overrides: {
  webhook?: Partial<WebhookDeps>; auth?: Partial<AuthDeps>; api?: Partial<ApiDeps>; widget?: Partial<WidgetDeps>;
  account?: Partial<AccountDeps>; operator?: Partial<OperatorDeps>;
} = {}): Harness {
  const uncached: string[] = [];
  const circuit = { open: false };
  const dataDeletions: string[] = [];
  const onboardingCalls: string[] = [];
  const billing = createFakeBillingProvider();
  const sendEmail = async (to: string, _s: string, text: string) => { emails.push({ to, text }); };
  const store = createMemoryControlStore();
  const tenants = createFakeTenants();
  const emails: { to: string; text: string }[] = [];
  const journal = new Map<string, string>();
  const queued: RetryPointer[] = [];
  const unknown: string[] = [];
  const clock = { now: Date.UTC(2026, 11, 12, 10, 0, 0) };
  const now = () => clock.now;
  const limit = createCountingLimiter();
  const deps: AppDeps = {
    webhook: {
      appSecret: "app-secret", verifyToken: "verify-token",
      verifySignature: (_raw, header, secret) => header === `sig:${secret}`,
      verifyChallenge: (p, token) => (p.get("hub.mode") === "subscribe" && p.get("hub.verify_token") === token ? p.get("hub.challenge") : null),
      parseWebhook: (payload) => (payload as { parts: ParsedWebhook[] }).parts,
      journalPut: async (k, b) => { journal.set(k, b); },
      resolveTenant: (id) => lookupTenant(store, id),
      getTenant: tenants.getTenant,
      enqueueRetry: async (p) => { queued.push(p); },
      alertUnknownNumber: (id) => { unknown.push(id); },
      now,
      ...overrides.webhook,
    },
    auth: { store, appOrigin: APP_ORIGIN, sendEmail, limit, now, ...overrides.auth },
    api: {
      store, appOrigin: APP_ORIGIN, sessionSecret: SECRET, tokenKey: TOKEN_KEY,
      getTenant: tenants.getTenant, tenantFetch: tenants.tenantFetch,
      exchangeCode: async () => ({ accessToken: "meta-token" }),
      listAccessibleNumbers: async () => [],
      cacheChannel: async () => {},
      uncacheChannel: async (id) => { uncached.push(id); },
      onboarding: {
        subscribeApp: async (wabaId) => { onboardingCalls.push(`subscribe:${wabaId}`); },
        registerNumber: async (id) => { onboardingCalls.push(`register:${id}`); },
        hasPaymentMethod: async (wabaId) => { onboardingCalls.push(`payment:${wabaId}`); return true; },
        createUtilityTemplates: async (wabaId) => { onboardingCalls.push(`templates:${wabaId}`); return [{ name: "booking_confirmation", language: "en", ok: true }]; },
      },
      billing,
      billingSecret: "billing-secret", now,
      ...overrides.api,
    },
    widget: {
      store, sessionSecret: SECRET, turnstileRequired: true, verifyTurnstile: async (t) => t === "human", limit,
      getTenant: tenants.getTenant, tenantFetch: tenants.tenantFetch, now,
      ...overrides.widget,
    },
    account: {
      store, appOrigin: APP_ORIGIN, sendEmail, limit, turnstileRequired: true, verifyTurnstile: async (t) => t === "human",
      getTenant: tenants.getTenant, billing,
      uncacheChannel: async (id) => { uncached.push(id); },
      enqueueTenantDataDeletion: async (id) => { dataDeletions.push(id); },
      now,
      ...overrides.account,
    },
    operator: {
      store, appOrigin: APP_ORIGIN, operatorToken: OPERATOR_TOKEN, operatorEmails: [OPERATOR_EMAIL],
      getTenant: tenants.getTenant,
      setCircuit: async (open) => { circuit.open = open; },
      getCircuit: async () => circuit.open,
      now,
      ...overrides.operator,
    },
  };
  return {
    app: createApp(deps), store, tenants, emails, journal, queued, unknown, clock, deps, uncached, circuit, dataDeletions, onboardingCalls,
    async login(userId, tenantId) {
      const sid = `sid-${userId}-${tenantId}-${store.sessions.size}`;
      const csrf = `csrf-${userId}-${store.sessions.size}`;
      await store.createSession({ idHash: await sha256Hex(sid), userId, tenantId, csrf, expiresAt: clock.now + 3_600_000, createdAt: clock.now });
      return { cookie: `__Host-sid=${sid}`, csrf, sid };
    },
  };
}

/** The identity headers on a forwarded request. */
export function identityHeaders(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  req.headers.forEach((v, k) => { if (k.startsWith("x-wa-")) out[k] = v; });
  return out;
}

export const part = (phoneNumberId: string, id = "wamid.1"): ParsedWebhook => ({
  phoneNumberId,
  messages: [{ externalId: id, channel: "whatsapp", externalUserId: "u1", timestamp: 1, kind: "text", text: "hi" }],
  echoes: [], statuses: [], events: [],
});
