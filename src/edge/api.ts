// Staff API (/api/t/*, /api/ws), Meta onboarding (/api/connect/meta) and the billing webhook stub.
// Every route takes the tenant from the session; ids in the path, headers or body never select a tenant.
import type { TenantApi } from "../shared/contracts";
import { requireStaff } from "./auth";
import { constantTimeEqual, encryptTenantToken, hmacSha256Hex } from "./crypto";
import type { ControlStore } from "./env";
import { H, error, forwardWithIdentity, isUpgrade, json, readJson, readJsonObject, staffSocketPath } from "./http";

export interface AccessibleNumber { phoneNumberId: string; wabaId: string; displayPhone?: string }

export interface ApiDeps {
  store: ControlStore;
  appOrigin: string | undefined;
  /** SESSION_SECRET: signs the OAuth state. */
  sessionSecret: string | undefined;
  /** TOKEN_KEY: encrypts tenant tokens. */
  tokenKey: string | undefined;
  getTenant(tenantId: string): TenantApi;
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

  if (path === "/billing/webhook") return handleBilling(req, deps);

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
    // TODO: subscribe the app to the WABA's webhooks and register the number (src/meta) before reporting "connected".
    return json(200, { ok: true, numbers: bound });
  }

  return null;
}

/** Signature-checked stub. Fails closed without a secret. */
async function handleBilling(req: Request, deps: ApiDeps): Promise<Response> {
  if (req.method !== "POST") return error(405, "method_not_allowed");
  if (!deps.billingSecret) return error(500, "not_configured");
  const raw = await req.text();
  const expected = await hmacSha256Hex(deps.billingSecret, raw);
  // TODO: use the chosen billing provider's real scheme (header name, timestamp tolerance, replay window).
  if (!constantTimeEqual((req.headers.get("x-signature") ?? "").toLowerCase(), expected)) return error(401, "bad_signature");
  // TODO: update tenants.plan / subscriptions idempotently on the provider's event id. The tenant comes from OUR
  // stored customer-id mapping, never from free metadata in the event.
  return json(200, { ok: true });
}
