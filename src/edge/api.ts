// Staff API (/api/t/*, /api/ws), Meta onboarding (/api/connect/meta) and the billing webhook stub.
// Every route takes the tenant from the session; ids in the path, headers or body never select a tenant.
import type { TenantApi, TenantApiV2 } from "../shared/contracts";
import { requireStaff } from "./auth";
import { handleBillingWebhook, type BillingProvider } from "./billing";
import { constantTimeEqual, decryptTenantToken, encryptTenantToken, hmacSha256Hex } from "./crypto";
import type { ControlStore } from "./env";
import { loadTenantBilling } from "./plans";
import { H, error, forwardWithIdentity, isUpgrade, json, readJson, readJsonObject, staffSocketPath } from "./http";

export interface AccessibleNumber { phoneNumberId: string; wabaId: string; displayPhone?: string }

/** Post-bind Meta calls (src/meta onboarding), injected. Any of them may throw; hasPaymentMethod returns null when unknown. */
export interface OnboardingCalls {
  subscribeApp(wabaId: string, accessToken: string): Promise<void>;
  registerNumber(phoneNumberId: string, accessToken: string, pin: string): Promise<void>;
  hasPaymentMethod(wabaId: string, accessToken: string): Promise<boolean | null>;
  createUtilityTemplates(wabaId: string, accessToken: string): Promise<{ name: string; language: string; ok: boolean; alreadyExists?: boolean }[]>;
}

/** What the app shows after connecting: anything false / null / not ok is still missing. */
export interface ConnectChecklist {
  subscribed: boolean;
  registered: boolean;
  paymentMethod: boolean | null;
  templates: { name: string; language: string; ok: boolean }[];
}

export interface ApiDeps {
  store: ControlStore;
  appOrigin: string | undefined;
  /** SESSION_SECRET: signs the OAuth state. */
  sessionSecret: string | undefined;
  /** TOKEN_KEY: encrypts tenant tokens. */
  tokenKey: string | undefined;
  getTenant(tenantId: string): TenantApi & TenantApiV2;
  onboarding: OnboardingCalls;
  /** Drops the KV routing entry after a release. Best effort. */
  uncacheChannel(phoneNumberId: string): Promise<void>;
  billing: BillingProvider;
  /** Forwards a WebSocket upgrade to the tenant object. */
  tenantFetch(tenantId: string, req: Request): Promise<Response>;
  /** Exchanges the Embedded Signup code for a business token. Server-side call to Meta. */
  exchangeCode(code: string): Promise<{ accessToken: string }>;
  /** The numbers Meta says this token can use. The only source of ids that get bound. */
  listAccessibleNumbers(accessToken: string): Promise<AccessibleNumber[]>;
  /** Refreshes the KV routing cache after a bind. Best effort. */
  cacheChannel(phoneNumberId: string, tenantId: string): Promise<void>;
  billingSecret: string | undefined;
  now?(): number;
}

const STAFF_PREFIX = "/api/t";

const connectState = (secret: string, sessionIdHash: string): Promise<string> => hmacSha256Hex(secret, `connect-state/v1:${sessionIdHash}`);

/** Handles /api/t/*, /api/ws, /api/connect/meta*, /billing/webhook. Returns null for other paths. */
export async function handleApi(req: Request, url: URL, deps: ApiDeps): Promise<Response | null> {
  const path = url.pathname;
  const now = deps.now ? deps.now() : Date.now();

  if (path === "/billing/webhook") {
    return handleBillingWebhook(req, { store: deps.store, provider: deps.billing, billingSecret: deps.billingSecret, getTenant: deps.getTenant, now: () => now });
  }

  if (path === "/api/ws") {
    if (req.method !== "GET") return error(405, "method_not_allowed");
    if (!isUpgrade(req)) return error(426, "upgrade_required");
    // Browsers attach cookies to cross-site WebSocket handshakes in some modes, so the Origin is checked here too.
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now, checkOrigin: true });
    if (!r.ok) return r.response;
    const { staff, tenantId } = r.session;
    return deps.tenantFetch(
      tenantId,
      forwardWithIdentity(req, staffSocketPath(staff.userId), {
        [H.tenantId]: tenantId,
        [H.kind]: "staff",
        [H.staffUserId]: staff.userId,
        [H.staffRole]: staff.role,
        [H.staffName]: encodeURIComponent(staff.name),
      }),
    );
  }

  if (path === STAFF_PREFIX || path.startsWith(`${STAFF_PREFIX}/`)) {
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const body = hasBody ? await readJson(req, 256 * 1024) : undefined;
    if (body === null) return error(400, "bad_json");
    const rest = (path.slice(STAFF_PREFIX.length) || "/") + url.search;
    const out = await deps.getTenant(r.session.tenantId).staffRequest(r.session.staff, req.method.toUpperCase(), rest, body);
    return json(out.status, out.body ?? null);
  }

  if (path === "/api/connect/meta/state" && req.method === "GET") {
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    if (!deps.sessionSecret) return error(500, "not_configured");
    return json(200, { state: await connectState(deps.sessionSecret, r.session.sessionIdHash) });
  }

  if (path === "/api/connect/meta") {
    if (req.method !== "POST") return error(405, "method_not_allowed");
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    if (!deps.sessionSecret || !deps.tokenKey) return error(500, "not_configured");
    const { staff, tenantId, sessionIdHash } = r.session;
    if (staff.role !== "owner") return error(403, "owner_only");
    const body = await readJsonObject(req);
    // Only `code` and `state` are read. Any waba id, phone number id or tenant id in the body is ignored.
    const code = typeof body?.code === "string" ? body.code : "";
    const state = typeof body?.state === "string" ? body.state : "";
    // Optional 6-digit two-step PIN for registering the number. Never logged or stored.
    const pin = typeof body?.pin === "string" && /^\d{6}$/.test(body.pin) ? body.pin : null;
    if (body?.pin !== undefined && pin === null) return error(400, "bad_pin");
    if (!code || code.length > 2048) return error(400, "bad_code");
    if (!constantTimeEqual(state, await connectState(deps.sessionSecret, sessionIdHash))) return error(403, "bad_state");

    let numbers: AccessibleNumber[];
    let accessToken: string;
    try {
      accessToken = (await deps.exchangeCode(code)).accessToken;
      numbers = await deps.listAccessibleNumbers(accessToken);
    } catch {
      return error(502, "meta_exchange_failed");
    }
    if (numbers.length === 0) return error(422, "no_numbers");

    // Refuse the whole request before binding anything if a number belongs to another tenant.
    for (const n of numbers) {
      const existing = await deps.store.getChannel(n.phoneNumberId);
      if (existing && existing.tenantId !== tenantId) return error(409, "number_bound_to_another_account");
    }
    // Plan limit on numbers (null = unlimited). Numbers already bound to this tenant do not count twice.
    const billing = await loadTenantBilling(deps.store, tenantId);
    const maxNumbers = billing?.plan ? billing.plan.numbers : 1;
    if (maxNumbers !== null) {
      const ids = new Set([...(await deps.store.listChannelsForTenant(tenantId)).map((c) => c.phoneNumberId), ...numbers.map((n) => n.phoneNumberId)]);
      if (ids.size > maxNumbers) return error(409, "number_limit");
    }
    const tokenCipher = await encryptTenantToken(deps.tokenKey, tenantId, accessToken);
    const bound: { phoneNumberId: string; displayPhone: string | null }[] = [];
    for (const n of numbers) {
      const displayPhone = n.displayPhone ?? null;
      // bindChannel is atomic, so a race with another tenant still ends in a conflict, not a takeover.
      const res = await deps.store.bindChannel({ phoneNumberId: n.phoneNumberId, wabaId: n.wabaId, tenantId, displayPhone, tokenCipher, createdAt: now });
      if (res === "conflict") return error(409, "number_bound_to_another_account");
      bound.push({ phoneNumberId: n.phoneNumberId, displayPhone });
      try {
        await deps.cacheChannel(n.phoneNumberId, tenantId);
      } catch {
        /* cache is optional */
      }
    }
    await deps.store.audit(staff.userId, "connect_meta", tenantId, now);

    // Completion steps. Each is best effort and reported, so the app can show what is still missing; a retry of
    // the whole connect is safe (bind, subscribe and template creation are idempotent).
    const wabaIds = [...new Set(numbers.map((n) => n.wabaId))];
    const attempt = async (fn: () => Promise<void>): Promise<boolean> => { try { await fn(); return true; } catch { return false; } };
    let subscribed = true;
    let paymentMethod: boolean | null = true;
    const templates: ConnectChecklist["templates"] = [];
    for (const wabaId of wabaIds) {
      if (!(await attempt(() => deps.onboarding.subscribeApp(wabaId, accessToken)))) subscribed = false;
      const pm = await deps.onboarding.hasPaymentMethod(wabaId, accessToken).catch(() => null);
      if (pm === false) paymentMethod = false;
      else if (pm === null && paymentMethod !== false) paymentMethod = null;
      const created = await deps.onboarding.createUtilityTemplates(wabaId, accessToken).catch(() => []);
      // Meta's error text is not passed through.
      for (const t of created) templates.push({ name: t.name, language: t.language, ok: t.ok || t.alreadyExists === true });
    }
    // TODO(verify): coexistence numbers may already be registered by the Business app; without a PIN we skip and report false.
    let registered = pin !== null;
    if (pin !== null) {
      for (const n of numbers) if (!(await attempt(() => deps.onboarding.registerNumber(n.phoneNumberId, accessToken, pin)))) registered = false;
    }
    let configured = true;
    const display = (bound.find((b) => b.displayPhone)?.displayPhone ?? "").replace(/\D/g, "");
    if (display) configured = await attempt(() => deps.getTenant(tenantId).configure({ whatsappNumber: display }));
    const checklist: ConnectChecklist = { subscribed, registered, paymentMethod, templates };
    // TODO: persist the checklist so GET /api/connect/meta/status can show it without calling Meta again.
    return json(200, { ok: true, numbers: bound, ...checklist, configured });
  }

  if (path === "/api/connect/meta/status" && req.method === "GET") {
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    const channels = await deps.store.listChannelsForTenant(r.session.tenantId);
    let paymentMethod: boolean | null = null;
    const first = channels[0];
    if (first && deps.tokenKey) {
      try {
        paymentMethod = await deps.onboarding.hasPaymentMethod(first.wabaId, await decryptTenantToken(deps.tokenKey, r.session.tenantId, first.tokenCipher));
      } catch { paymentMethod = null; }
    }
    return json(200, {
      connected: channels.length > 0,
      numbers: channels.map((c) => ({ phoneNumberId: c.phoneNumberId, displayPhone: c.displayPhone })),
      paymentMethod,
    });
  }

  if (path === "/api/connect/meta/release") {
    if (req.method !== "POST") return error(405, "method_not_allowed");
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    const { staff, tenantId } = r.session;
    if (staff.role !== "owner") return error(403, "owner_only");
    const body = await readJsonObject(req);
    const phoneNumberId = typeof body?.phoneNumberId === "string" ? body.phoneNumberId : "";
    // The id only selects among THIS tenant's numbers; another tenant's number is "not found".
    if (!phoneNumberId || !(await deps.store.unbindChannel(tenantId, phoneNumberId))) return error(404, "not_found");
    await deps.store.audit(staff.userId, "release_meta_number", tenantId, now);
    try { await deps.uncacheChannel(phoneNumberId); } catch { /* the cache entry expires in 5 minutes */ }
    // TODO: unsubscribe the app from the WABA at Meta when its last number is released, and clear whatsappNumber in the tenant.
    return json(200, { ok: true });
  }

  return null;
}
