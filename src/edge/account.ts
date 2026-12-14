// Signup, the current user (/api/me), tenant switch, team, billing overview and tenant deletion.
// Every route except signup takes the tenant from the session row. The only tenant id read from a request is in
// POST /api/tenant/switch, and it is accepted only if it is one of the caller's OWN memberships.
import type { TenantApiV2 } from "../shared/contracts";
import { EMAIL_RE, LOGIN_TTL_MS, SESSION_TTL_MS, originMatches, requireStaff, sessionCookie, type StaffSession } from "./auth";
import type { BillingProvider } from "./billing";
import { randomToken, sha256Hex } from "./crypto";
import type { ControlStore, Role } from "./env";
import { clientIp, error, json, readJsonObject } from "./http";
import { TRIAL_DAYS, loadPlans, loadTenantBilling } from "./plans";

export interface AccountDeps {
  store: ControlStore;
  appOrigin: string | undefined;
  sendEmail(to: string, subject: string, text: string): Promise<void>;
  limit(key: string): Promise<boolean>;
  /** false only when TURNSTILE_SECRET is unset (local dev). */
  turnstileRequired: boolean;
  verifyTurnstile(token: string, ip: string): Promise<boolean>;
  getTenant(tenantId: string): TenantApiV2;
  billing: BillingProvider;
  /** Drops the KV routing entry of a released / deleted number. Best effort. */
  uncacheChannel(phoneNumberId: string): Promise<void>;
  /** Queues deletion of the tenant's R2 objects. */
  enqueueTenantDataDeletion(tenantId: string): Promise<void>;
  now?(): number;
}

const ROLES: readonly Role[] = ["owner", "agent", "viewer"];
// CLAUDE.md rule 13: no health-care tenants until the legal question is closed.
const BLOCKED_INDUSTRIES = new Set(["health", "healthcare", "health-care", "clinic", "medical", "dental", "dentist", "pharmacy", "hospital"]);
const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;

function validTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

async function sendLoginLink(deps: AccountDeps, email: string, now: number, subject: string, intro: string): Promise<void> {
  const token = randomToken();
  await deps.store.createLoginToken(await sha256Hex(token), email, now + LOGIN_TTL_MS);
  await deps.sendEmail(email, subject, `${intro}${deps.appOrigin}/login#token=${token}\n\nThis link works once and expires in 15 minutes.`);
}

/** Handles /api/signup, /api/me, /api/tenant/*, /api/team*, /api/billing. Returns null for other paths. */
export async function handleAccount(req: Request, url: URL, deps: AccountDeps): Promise<Response | null> {
  const path = url.pathname;
  const method = req.method.toUpperCase();
  const mine = path === "/api/signup" || path === "/api/me" || path === "/api/billing" || path === "/api/team" || path.startsWith("/api/team/") || path.startsWith("/api/tenant/");
  if (!mine) return null;
  if (!deps.appOrigin) return error(500, "not_configured");
  const now = deps.now ? deps.now() : Date.now();

  if (path === "/api/signup") {
    if (method !== "POST") return error(405, "method_not_allowed");
    if (!originMatches(req, deps.appOrigin)) return error(403, "bad_origin");
    const ip = clientIp(req);
    if (!(await deps.limit(`signup:ip:${ip}`))) return error(429, "rate_limited");
    const body = await readJsonObject(req);
    const s = (k: string): string => (typeof body?.[k] === "string" ? (body[k] as string).trim() : "");
    const email = s("email").toLowerCase();
    const businessName = s("businessName");
    const timezone = s("timezone");
    const country = s("country").toUpperCase();
    const industry = s("industry").toLowerCase();
    if (!EMAIL_RE.test(email)) return error(400, "bad_email");
    if (!businessName || businessName.length > 80) return error(400, "bad_business_name");
    if (!validTimezone(timezone)) return error(400, "bad_timezone");
    if (!/^[A-Z]{2}$/.test(country)) return error(400, "bad_country");
    if (!/^[a-z0-9-]{1,40}$/.test(industry)) return error(400, "bad_industry");
    if (BLOCKED_INDUSTRIES.has(industry)) return error(422, "industry_not_supported");
    if (deps.turnstileRequired) {
      const t = s("turnstileToken");
      if (!t || !(await deps.verifyTurnstile(t, ip))) return error(403, "turnstile_failed");
    }
    if (!(await deps.limit(`signup:email:${await sha256Hex(email)}`))) return error(429, "rate_limited");

    // Same answer whether the address is new or not (no enumeration). An existing user just gets a sign-in link.
    const tenantId = newId("t");
    const created = (await deps.store.getUserByEmail(email))
      ? "email_taken"
      : await deps.store.createTenantWithOwner({
          tenantId, name: businessName, timezone, country, industry, userId: newId("u"), email,
          widgetKey: `wk_${randomToken(18)}`, checkoutRef: `co_${randomToken(24)}`, trialEndsAt: now + TRIAL_DAYS * 86_400_000, now,
        });
    if (created === "created") {
      await deps.store.audit("signup", "tenant_created", tenantId, now);
      try {
        const b = await loadTenantBilling(deps.store, tenantId);
        await deps.getTenant(tenantId).configure({ profile: { businessName, timezone }, ...(b ? { limits: b.limits } : {}) });
      } catch {
        // The hourly job pushes limits again. TODO: the profile is not re-pushed; the owner sets it in settings.
        await deps.store.audit("signup", "tenant_configure_failed", tenantId, now);
      }
      await sendLoginLink(deps, email, now, "Welcome: your sign-in link", "Your account is ready. Sign in: ");
    } else {
      await sendLoginLink(deps, email, now, "Your sign-in link", "Sign in: ");
    }
    return json(200, { ok: true });
  }

  const r = await requireStaff(req, deps.store, { appOrigin: deps.appOrigin, now });
  if (!r.ok) return r.response;
  const session: StaffSession = r.session;
  const { staff, tenantId } = session;

  if (path === "/api/me" && method === "GET") {
    const b = await loadTenantBilling(deps.store, tenantId);
    if (!b) return error(404, "not_found");
    const memberships = await deps.store.listMemberships(staff.userId);
    const tenants: { id: string; name: string; role: Role; current: boolean }[] = [];
    for (const m of memberships) {
      const t = await deps.store.getTenant(m.tenantId);
      if (t && t.status !== "deleted") tenants.push({ id: t.id, name: t.name, role: m.role, current: t.id === tenantId });
    }
    return json(200, {
      user: { id: staff.userId, name: staff.name, email: session.email },
      role: staff.role,
      tenant: { id: b.tenant.id, name: b.tenant.name, status: b.tenant.status, timezone: b.tenant.timezone },
      plan: b.plan ? { id: b.plan.id, name: b.plan.name } : null,
      subscriptionStatus: b.subscription?.status ?? null,
      trialEndsAt: b.subscription?.trialEndsAt ?? null,
      tenants,
    });
  }

  if (path === "/api/tenant/switch" && method === "POST") {
    const body = await readJsonObject(req);
    const target = typeof body?.tenantId === "string" ? body.tenantId : "";
    // Only the caller's own memberships are candidates; anything else looks like "not found".
    const membership = (await deps.store.listMemberships(staff.userId)).find((m) => m.tenantId === target);
    const t = membership ? await deps.store.getTenant(target) : null;
    if (!membership || !t || t.status === "deleted") return error(404, "not_found");
    const sid = randomToken();
    const csrf = randomToken();
    await deps.store.createSession({ idHash: await sha256Hex(sid), userId: staff.userId, tenantId: target, csrf, expiresAt: now + SESSION_TTL_MS, createdAt: now });
    await deps.store.deleteSession(session.sessionIdHash);
    await deps.store.audit(staff.userId, "tenant_switch", target, now);
    return json(200, { csrf, role: membership.role, tenant: { id: t.id, name: t.name } }, { "set-cookie": sessionCookie(sid, SESSION_TTL_MS / 1000) });
  }

  if (path === "/api/tenant/delete" && method === "POST") {
    if (staff.role !== "owner") return error(403, "owner_only");
    const t = await deps.store.getTenant(tenantId);
    if (!t) return error(404, "not_found");
    const body = await readJsonObject(req);
    const typed = typeof body?.confirm === "string" ? body.confirm.trim() : "";
    if (!typed || typed !== t.name.trim()) return error(400, "confirmation_mismatch");
    const removed = await deps.store.deleteTenant(tenantId, now);
    await deps.store.audit(staff.userId, "tenant_deleted", tenantId, now);
    const tenant = deps.getTenant(tenantId);
    await Promise.allSettled([
      ...removed.phoneNumberIds.map((id) => deps.uncacheChannel(id)),
      ...removed.userIds.map((id) => tenant.closeUserSockets(id)),
      tenant.configure({ limits: { repliesPerMonth: 0, perContactRepliesPerDay: 0, dailyLlmUsdCap: 0 } }),
    ]);
    let dataDeletionQueued = true;
    try { await deps.enqueueTenantDataDeletion(tenantId); } catch { dataDeletionQueued = false; await deps.store.audit(staff.userId, "tenant_data_deletion_not_queued", tenantId, now); }
    // TODO: delete the Durable Object's storage (needs a tenant method, e.g. TenantApiV2.destroy()); until then the
    //       object keeps its data but is unreachable (no channel, key, session or membership points at it).
    // TODO: cancel the subscription AT THE PROVIDER (BillingProvider has no cancel call yet); the row is marked cancelled only locally.
    // TODO: unsubscribe our app from the WABA at Meta.
    return json(200, { ok: true, dataDeletionQueued }, { "set-cookie": sessionCookie("", 0) });
  }

  if (path === "/api/billing" && method === "GET") {
    const b = await loadTenantBilling(deps.store, tenantId);
    if (!b) return error(404, "not_found");
    let usage: { month: string; usage: Record<string, number> };
    try {
      usage = await deps.getTenant(tenantId).usageSnapshot(); // the object's own counters are the truth
    } catch {
      const month = new Date(now).toISOString().slice(0, 7);
      usage = { month, usage: await deps.store.getUsage(tenantId, month) }; // up to an hour old
    }
    const plans = (await loadPlans(deps.store)).filter((p) => p.priceUsd > 0);
    const checkout: Record<string, string | null> = {};
    if (staff.role === "owner" && b.subscription) {
      for (const p of plans) checkout[p.id] = await deps.billing.createCheckoutUrl({ checkoutRef: b.subscription.checkoutRef, planId: p.id, email: session.email }).catch(() => null);
    }
    return json(200, {
      plan: b.plan ?? null,
      status: b.subscription?.status ?? null,
      trialEndsAt: b.subscription?.trialEndsAt ?? null,
      currentPeriodEnd: b.subscription?.currentPeriodEnd ?? null,
      limits: b.limits,
      usage,
      plans,
      checkout,
    });
  }

  if (path === "/api/team" || path.startsWith("/api/team/")) {
    if (staff.role !== "owner") return error(403, "owner_only");
    if (path === "/api/team" && method === "GET") return json(200, { members: await deps.store.listMembers(tenantId) });

    if (path === "/api/team" && method === "POST") {
      const body = await readJsonObject(req);
      const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      const role = ROLES.find((x) => x === body?.role);
      if (!EMAIL_RE.test(email)) return error(400, "bad_email");
      if (!role) return error(400, "bad_role");
      if (email === session.email.toLowerCase()) return error(400, "cannot_change_self"); // keeps at least one owner
      if (!(await deps.limit(`invite:tenant:${tenantId}`))) return error(429, "rate_limited");
      const members = await deps.store.listMembers(tenantId);
      const isMember = members.some((m) => m.email === email);
      const b = await loadTenantBilling(deps.store, tenantId);
      const seats = b?.plan ? b.plan.seats : 1;
      if (!isMember && seats !== null && members.length >= seats) return error(409, "seat_limit");
      const res = await deps.store.upsertMember(tenantId, email, role, newId("u"), now);
      await deps.store.audit(staff.userId, res.added ? "member_invited" : "member_role_changed", tenantId, now);
      if (res.added) {
        try { await sendLoginLink(deps, email, now, "You have been invited", "You have been added to a team inbox. Sign in: "); } catch { /* they can request a link themselves */ }
      }
      return json(200, { ok: true, member: { userId: res.userId, email, role } });
    }

    if (path.startsWith("/api/team/") && method === "DELETE") {
      const userId = decodeURIComponent(path.slice("/api/team/".length));
      if (!userId || userId.includes("/")) return error(404, "not_found");
      if (userId === staff.userId) return error(400, "cannot_remove_self");
      // Scoped to the session's tenant: a user id from another tenant is simply not a member here.
      if (!(await deps.store.removeMember(tenantId, userId))) return error(404, "not_found");
      await deps.store.deleteSessionsForMember(tenantId, userId);
      await deps.store.audit(staff.userId, "member_removed", tenantId, now);
      try { await deps.getTenant(tenantId).closeUserSockets(userId); } catch { /* sessions are already dead; sockets are push-only */ }
      return json(200, { ok: true });
    }
    return error(405, "method_not_allowed");
  }

  return error(404, "not_found");
}
