// Test fakes for the edge. Not imported by production code.
import type { InboundMessage, ParsedWebhook, StaffIdentity, TenantApi } from "../shared/contracts";
import type { ApiDeps } from "./api";
import type { AuthDeps } from "./auth";
import { sha256Hex } from "./crypto";
import type { ChannelRow, ControlStore, NewSession, Role, UserRow, WidgetKeyRow } from "./env";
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
  addUser(id: string, email: string, name: string, tenantId: string, role: Role): void;
}

export function createMemoryControlStore(): MemoryControlStore {
  const s: MemoryControlStore = {
    users: new Map(), memberships: [], sessions: new Map(), loginTokens: new Map(), channels: new Map(), widgetKeys: new Map(), auditLog: [],
    addUser(id, email, name, tenantId, role) {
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
    async audit(actor, action, tenantId) { s.auditLog.push({ actor, action, tenantId }); },
    async purgeExpired(now) {
      for (const [k, v] of s.sessions) if (v.expiresAt <= now) s.sessions.delete(k);
      for (const [k, v] of s.loginTokens) if (v.expiresAt <= now) s.loginTokens.delete(k);
    },
  };
  return s;
}

export interface FakeTenant extends TenantApi {
  whatsapp: ParsedWebhook[];
  web: InboundMessage[];
  staffCalls: { staff: StaffIdentity; method: string; path: string; body: unknown }[];
  failIngest: boolean;
}

export function createFakeTenant(): FakeTenant {
  const t: FakeTenant = {
    whatsapp: [], web: [], staffCalls: [], failIngest: false,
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
    getTenant(id: string): TenantApi { requested.push(id); return get(id); },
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
  /** Creates a session directly in the store and returns the cookie and CSRF token. */
  login(userId: string, tenantId: string): Promise<{ cookie: string; csrf: string; sid: string }>;
}

/** Whole edge app over fakes. Signature rule for the fake Meta: header must equal "sig:" + appSecret. */
export function createHarness(overrides: { webhook?: Partial<WebhookDeps>; auth?: Partial<AuthDeps>; api?: Partial<ApiDeps>; widget?: Partial<WidgetDeps> } = {}): Harness {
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
    auth: { store, appOrigin: APP_ORIGIN, sendEmail: async (to, _s, text) => { emails.push({ to, text }); }, limit, now, ...overrides.auth },
    api: {
      store, appOrigin: APP_ORIGIN, sessionSecret: SECRET, tokenKey: TOKEN_KEY,
      getTenant: tenants.getTenant, tenantFetch: tenants.tenantFetch,
      exchangeCode: async () => ({ accessToken: "meta-token" }),
      listAccessibleNumbers: async () => [],
      cacheChannel: async () => {},
      billingSecret: "billing-secret", now,
      ...overrides.api,
    },
    widget: {
      store, sessionSecret: SECRET, verifyTurnstile: async (t) => t === "human", limit,
      getTenant: tenants.getTenant, tenantFetch: tenants.tenantFetch, now,
      ...overrides.widget,
    },
  };
  return {
    app: createApp(deps), store, tenants, emails, journal, queued, unknown, clock, deps,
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
