// Staff auth: magic-link login, server-side revocable sessions, Origin + CSRF on state-changing requests.
// The tenant id comes from the session row only, never from the request.
import type { StaffIdentity } from "../shared/contracts";
import { constantTimeEqual, randomToken, sha256Hex } from "./crypto";
import type { ControlStore, SessionRecord } from "./env";
import { clientIp, error, json, readJsonObject } from "./http";

export const SESSION_COOKIE = "__Host-sid";
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const LOGIN_TTL_MS = 15 * 60 * 1000;

export interface AuthDeps {
  store: ControlStore;
  /** Origin of the owner app. Auth routes fail closed (500) when missing. */
  appOrigin: string | undefined;
  /** Sends the magic link. Must not log the link. */
  sendEmail(to: string, subject: string, text: string): Promise<void>;
  /** true = allowed. */
  limit(key: string): Promise<boolean>;
  /** Closes the user's live inbox sockets in the tenant object after logout / revoke. Best effort. */
  closeUserSockets?(tenantId: string, userId: string): Promise<void>;
  now?(): number;
}

export interface StaffSession {
  staff: StaffIdentity;
  tenantId: string;
  sessionIdHash: string;
  csrf: string;
  email: string;
}

export type StaffResult = { ok: true; session: StaffSession } | { ok: false; response: Response };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export const sessionCookie = (value: string, maxAgeSeconds: number): string =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

export const originMatches = (req: Request, appOrigin: string | undefined): boolean => {
  const origin = req.headers.get("origin");
  return !!appOrigin && !!origin && origin === appOrigin;
};

/**
 * Resolves (user, tenant, role) from the session row and the user's current membership. Nothing in the URL,
 * headers (other than the cookie) or body can change the tenant. State-changing methods, and any request with
 * `checkOrigin` (WebSocket upgrades), must come from the app's Origin; state-changing methods also need X-CSRF-Token.
 */
export async function requireStaff(
  req: Request,
  store: ControlStore,
  opts: { appOrigin: string | undefined; now?: number; checkOrigin?: boolean },
): Promise<StaffResult> {
  const deny = (status: number, code: string): StaffResult => ({ ok: false, response: error(status, code) });
  if (!opts.appOrigin) return deny(500, "not_configured");
  const sid = readCookie(req, SESSION_COOKIE);
  if (!sid || sid.length > 200) return deny(401, "unauthenticated");
  const idHash = await sha256Hex(sid);
  const row: SessionRecord | null = await store.getSession(idHash);
  if (!row || row.expiresAt <= (opts.now ?? Date.now())) return deny(401, "unauthenticated");

  const unsafe = !SAFE_METHODS.has(req.method.toUpperCase());
  if ((unsafe || opts.checkOrigin) && !originMatches(req, opts.appOrigin)) return deny(403, "bad_origin");
  if (unsafe && !constantTimeEqual(req.headers.get("x-csrf-token") ?? "", row.csrf)) return deny(403, "bad_csrf");

  return {
    ok: true,
    session: {
      staff: { userId: row.userId, role: row.role, name: row.name },
      tenantId: row.tenantId,
      sessionIdHash: idHash,
      csrf: row.csrf,
      email: row.email,
    },
  };
}

export async function revokeAllSessionsForUser(store: ControlStore, userId: string): Promise<void> {
  await store.deleteSessionsForUser(userId);
}

export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** Handles /api/auth/*. Returns null when the path is not an auth route. */
export async function handleAuth(req: Request, path: string, deps: AuthDeps): Promise<Response | null> {
  if (!path.startsWith("/api/auth/")) return null;
  const now = deps.now ? deps.now() : Date.now();
  if (!deps.appOrigin) return error(500, "not_configured");
  const route = `${req.method} ${path}`;

  if (route === "POST /api/auth/request") {
    if (!originMatches(req, deps.appOrigin)) return error(403, "bad_origin");
    const body = await readJsonObject(req);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!EMAIL_RE.test(email)) return error(400, "bad_email");
    if (!(await deps.limit(`login:ip:${clientIp(req)}`)) || !(await deps.limit(`login:email:${await sha256Hex(email)}`))) return error(429, "rate_limited");
    // Same answer whether or not the address has an account (no enumeration).
    // TODO: self-service signup (create tenant + owner) is not built; only existing users get a link.
    const user = await deps.store.getUserByEmail(email);
    if (user) {
      const token = randomToken();
      await deps.store.createLoginToken(await sha256Hex(token), email, now + LOGIN_TTL_MS);
      await deps.sendEmail(email, "Your sign-in link", `Sign in: ${deps.appOrigin}/login#token=${token}\n\nThis link works once and expires in 15 minutes.`);
    }
    return json(200, { ok: true });
  }

  if (route === "POST /api/auth/verify") {
    if (!originMatches(req, deps.appOrigin)) return error(403, "bad_origin");
    if (!(await deps.limit(`verify:ip:${clientIp(req)}`))) return error(429, "rate_limited");
    const body = await readJsonObject(req);
    const token = typeof body?.token === "string" ? body.token : "";
    if (!token || token.length > 200) return error(400, "bad_token");
    const email = await deps.store.consumeLoginToken(await sha256Hex(token), now);
    if (!email) return error(401, "invalid_or_expired");
    const user = await deps.store.getUserByEmail(email);
    if (!user) return error(401, "invalid_or_expired");
    const memberships = await deps.store.listMemberships(user.id);
    // TODO: a user in several tenants gets the first one; add a switcher that picks among the user's OWN memberships.
    const membership = memberships[0];
    if (!membership) return error(403, "no_tenant");
    const sid = randomToken();
    const csrf = randomToken();
    await deps.store.createSession({ idHash: await sha256Hex(sid), userId: user.id, tenantId: membership.tenantId, csrf, expiresAt: now + SESSION_TTL_MS, createdAt: now });
    await deps.store.audit(user.id, "login", membership.tenantId, now);
    return json(200, { csrf, user: { name: user.name, email: user.email }, role: membership.role }, { "set-cookie": sessionCookie(sid, SESSION_TTL_MS / 1000) });
  }

  if (route === "GET /api/auth/session") {
    // Lets the app get its CSRF token back after a reload. Same-origin only: no CORS headers are ever set on /api.
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    return json(200, { csrf: r.session.csrf, user: { name: r.session.staff.name, email: r.session.email }, role: r.session.staff.role });
  }

  if (route === "POST /api/auth/logout" || route === "POST /api/auth/revoke-all") {
    const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
    if (!r.ok) return r.response;
    if (route.endsWith("/logout")) await deps.store.deleteSession(r.session.sessionIdHash);
    else await revokeAllSessionsForUser(deps.store, r.session.staff.userId);
    await deps.store.audit(r.session.staff.userId, route.endsWith("/logout") ? "logout" : "revoke_all_sessions", r.session.tenantId, now);
    try {
      // TODO: logout closes every socket of this user in the tenant (other devices reconnect); sockets are not tagged per session.
      await deps.closeUserSockets?.(r.session.tenantId, r.session.staff.userId);
    } catch {
      /* the session row is already gone; sockets are push-only */
    }
    return json(200, { ok: true }, { "set-cookie": sessionCookie("", 0) });
  }

  return error(404, "not_found");
}
