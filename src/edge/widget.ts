// Website chat widget routes. Visitors are unverified: they get a signed, short-lived token bound to
// (tenant, widget key, visitor id). The tenant always comes from the widget key row / the signed token.
import type { InboundMessage, TenantApi } from "../shared/contracts";
import { randomToken, signVisitorToken, verifyVisitorToken } from "./crypto";
import type { ControlStore, WidgetKeyRow } from "./env";
import { H, clientIp, error, forwardWithIdentity, isUpgrade, json, readJsonObject, visitorSocketPath } from "./http";

export const VISITOR_TOKEN_TTL_MS = 30 * 60 * 1000;
/** An expired token still proves the visitor id for this long, so a returning visitor keeps their conversation (after Turnstile). */
export const VISITOR_RENEW_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 4000;

export interface WidgetDeps {
  store: ControlStore;
  /** SESSION_SECRET. Widget routes fail closed (500) when missing. */
  sessionSecret: string | undefined;
  /** Server-side Turnstile check. Must return false when its own secret is missing. */
  verifyTurnstile(token: string, ip: string): Promise<boolean>;
  /** true = allowed. */
  limit(key: string): Promise<boolean>;
  getTenant(tenantId: string): TenantApi;
  tenantFetch(tenantId: string, req: Request): Promise<Response>;
  now?(): number;
}

// The widget runs on customers' sites and sends no cookies, so any origin may call; the allow-list is checked per key.
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, OPTIONS", "access-control-max-age": "86400" };
const fail = (status: number, code: string): Response => error(status, code, CORS);

/** A hint, not a control (a non-browser client can send any Origin); the token, Turnstile and limits are the controls. */
const originAllowed = (req: Request, key: WidgetKeyRow): boolean => {
  const origin = req.headers.get("origin");
  return !!origin && key.allowedOrigins.includes(origin);
};

/** Handles /widget/*. Returns null for other paths. */
export async function handleWidget(req: Request, url: URL, deps: WidgetDeps): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith("/widget/")) return null;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!deps.sessionSecret) return fail(500, "not_configured");
  const secret = deps.sessionSecret;
  const now = deps.now ? deps.now() : Date.now();
  const ip = clientIp(req);

  if (path === "/widget/session" && req.method === "POST") {
    if (!(await deps.limit(`w:session:ip:${ip}`))) return fail(429, "rate_limited");
    const body = await readJsonObject(req);
    const widgetKey = typeof body?.widgetKey === "string" ? body.widgetKey : "";
    const key = widgetKey ? await deps.store.getWidgetKey(widgetKey) : null;
    if (!key) return fail(404, "unknown_widget");
    if (!originAllowed(req, key)) return fail(403, "origin_not_allowed");

    // Renewal: a still-valid token for the same key and tenant is renewed silently. An expired one (within grace)
    // keeps its visitor id but must pass Turnstile again. Otherwise the server picks a new visitor id.
    const old = typeof body?.token === "string" ? await verifyVisitorToken(secret, body.token, now, VISITOR_RENEW_GRACE_MS) : null;
    const sameBinding = old !== null && old.widgetKey === key.key && old.tenantId === key.tenantId;
    const silent = sameBinding && old.exp > now;
    if (!silent) {
      const turnstileToken = typeof body?.turnstileToken === "string" ? body.turnstileToken : "";
      if (!turnstileToken || !(await deps.verifyTurnstile(turnstileToken, ip))) return fail(403, "turnstile_failed");
    }
    const visitorId = sameBinding ? old.visitorId : `v_${randomToken(16)}`;
    const exp = now + VISITOR_TOKEN_TTL_MS;
    const conversationId = sameBinding ? old.conversationId : undefined;
    const token = await signVisitorToken(secret, { tenantId: key.tenantId, widgetKey: key.key, visitorId, exp, ...(conversationId ? { conversationId } : {}) });
    return json(200, { token, expiresAt: exp }, CORS);
  }

  if (path === "/widget/message" && req.method === "POST") {
    if (!(await deps.limit(`w:msg:ip:${ip}`))) return fail(429, "rate_limited");
    const body = await readJsonObject(req);
    // apps/widget sends `visitorToken`; `token` is accepted too.
    const presented = typeof body?.visitorToken === "string" ? body.visitorToken : typeof body?.token === "string" ? body.token : "";
    const claims = presented ? await verifyVisitorToken(secret, presented, now) : null;
    if (!claims) return fail(401, "bad_token");
    // The key must still exist and still belong to the token's tenant (deleting a key revokes its tokens).
    const key = await deps.store.getWidgetKey(claims.widgetKey);
    if (!key || key.tenantId !== claims.tenantId) return fail(401, "bad_token");
    if (!originAllowed(req, key)) return fail(403, "origin_not_allowed");
    if (!(await deps.limit(`w:msg:visitor:${claims.tenantId}:${claims.visitorId}`))) return fail(429, "rate_limited");
    // TODO: ask for Turnstile again on a suspicious rate (architecture 4.1) instead of only limiting.

    const clientMessageId = typeof body?.clientMessageId === "string" ? body.clientMessageId : "";
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientMessageId)) return fail(400, "bad_message_id");
    if (!text || text.length > MAX_TEXT) return fail(400, "bad_text");

    const msg: InboundMessage = {
      // Scoped to the visitor so one visitor cannot collide with (and suppress) another's message id.
      externalId: `web:${claims.visitorId}:${clientMessageId}`,
      channel: "web",
      externalUserId: claims.visitorId,
      timestamp: now, // the visitor's clock is not trusted
      kind: "text",
      text,
    };
    const res = await deps.getTenant(claims.tenantId).ingestWeb(msg);
    // The conversation id comes from the tenant object, so the refreshed token can open a socket for this conversation only.
    const exp = now + VISITOR_TOKEN_TTL_MS;
    const token = await signVisitorToken(secret, { ...claims, exp, conversationId: res.conversationId });
    return json(200, { ok: true, token, expiresAt: exp }, CORS);
  }

  if (path === "/widget/ws" && req.method === "GET") {
    if (!isUpgrade(req)) return fail(426, "upgrade_required");
    if (!(await deps.limit(`w:ws:ip:${ip}`))) return fail(429, "rate_limited");
    // Browsers cannot set headers on a WebSocket, so the token travels in the query string; it is stripped before forwarding.
    const claims = await verifyVisitorToken(secret, url.searchParams.get("token") ?? "", now);
    if (!claims) return fail(401, "bad_token");
    const key = await deps.store.getWidgetKey(claims.widgetKey);
    if (!key || key.tenantId !== claims.tenantId) return fail(401, "bad_token");
    if (!originAllowed(req, key)) return fail(403, "origin_not_allowed");
    // No conversation yet (no message sent): nothing to listen to. The id is never taken from the request.
    if (!claims.conversationId) return fail(409, "no_conversation");
    return deps.tenantFetch(
      claims.tenantId,
      forwardWithIdentity(req, visitorSocketPath(claims.conversationId), { [H.tenantId]: claims.tenantId, [H.kind]: "visitor", [H.visitorId]: claims.visitorId }),
    );
  }

  return fail(404, "not_found");
}

/* ---------- fixed-window limiter over any counter store (KV in production) ---------- */

export interface CounterStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
}

/**
 * Approximate (KV is eventually consistent and this is read-then-write), which is acceptable as a coarse abuse brake.
 * TODO: move to the Workers Rate Limiting binding or a Durable Object counter for exact limits.
 * `rules` maps a key prefix to its limit per window; the longest matching prefix wins.
 */
export function createFixedWindowLimiter(
  counters: CounterStore,
  rules: Record<string, number>,
  opts: { windowSeconds?: number; defaultLimit?: number; now?: () => number } = {},
): (key: string) => Promise<boolean> {
  const windowSeconds = opts.windowSeconds ?? 60;
  const prefixes = Object.keys(rules).sort((a, b) => b.length - a.length);
  return async (key) => {
    const prefix = prefixes.find((p) => key.startsWith(p));
    const max = prefix !== undefined ? (rules[prefix] ?? opts.defaultLimit ?? 60) : (opts.defaultLimit ?? 60);
    const bucket = Math.floor((opts.now ? opts.now() : Date.now()) / 1000 / windowSeconds);
    const k = `rl:${key}:${bucket}`;
    try {
      const n = Number((await counters.get(k)) ?? "0");
      if (n >= max) return false;
      await counters.put(k, String(n + 1), Math.max(60, windowSeconds * 2));
      return true;
    } catch {
      return true; // a cache outage must not take chat down; Turnstile and the tenant's own budgets still apply
    }
  };
}
