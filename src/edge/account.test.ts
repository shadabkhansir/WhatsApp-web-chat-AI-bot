import { describe, expect, it } from "vitest";
import { APP_ORIGIN, createCountingLimiter, createHarness, type Harness } from "./testing";

const SIGNUP = { email: "New@Shop.test", businessName: "Glow Salon", timezone: "Asia/Dubai", country: "ae", industry: "salon", turnstileToken: "human" };

const req = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://app.test${path}`, { method, headers: { "content-type": "application/json", origin: APP_ORIGIN, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

async function as(h: Harness, userId: string, tenantId: string) {
  const s = await h.login(userId, tenantId);
  const headers = { cookie: s.cookie, "x-csrf-token": s.csrf };
  return { ...s, headers, call: (path: string, method = "GET", body?: unknown) => h.app(req(path, method, body, headers)) };
}

function twoTenants() {
  const h = createHarness();
  h.store.addTenant("tA", "Alpha", { planId: "growth", status: "active" });
  h.store.addTenant("tB", "Beta");
  h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
  h.store.addUser("uAg", "agent@a.test", "Gita", "tA", "agent");
  h.store.addUser("uB", "b@b.test", "Bilal", "tB", "owner");
  return h;
}

describe("POST /api/signup", () => {
  it("creates user, tenant, owner membership, widget key and trial, configures the tenant and mails a link", async () => {
    const h = createHarness();
    const res = await h.app(req("/api/signup", "POST", { ...SIGNUP, tenantId: "tX", role: "owner" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const tenant = [...h.store.tenants.values()][0]!;
    expect(tenant).toMatchObject({ name: "Glow Salon", timezone: "Asia/Dubai", country: "AE", plan: "trial", status: "active" });
    expect(tenant.id).not.toBe("tX"); // the server picks the id
    const user = await h.store.getUserByEmail("new@shop.test");
    expect(h.store.memberships).toEqual([{ tenantId: tenant.id, userId: user!.id, role: "owner" }]);
    expect([...h.store.widgetKeys.values()]).toMatchObject([{ tenantId: tenant.id, allowedOrigins: [] }]);
    const sub = h.store.subscriptions.get(tenant.id)!;
    expect(sub).toMatchObject({ planId: "trial", status: "trialing", trialEndsAt: h.clock.now + 14 * 86_400_000 });
    expect(h.tenants.requested).toEqual([tenant.id]);
    expect(h.tenants.get(tenant.id).configured).toEqual([
      { profile: { businessName: "Glow Salon", timezone: "Asia/Dubai" }, limits: { repliesPerMonth: 200, perContactRepliesPerDay: 40, dailyLlmUsdCap: 1 } },
    ]);
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0]!.to).toBe("new@shop.test");
    // the link signs the new owner in
    const token = /#token=([A-Za-z0-9_-]+)/.exec(h.emails[0]!.text)![1]!;
    const verify = await h.app(req("/api/auth/verify", "POST", { token }));
    expect(verify.status).toBe(200);
    expect(((await verify.json()) as { role: string }).role).toBe("owner");
  });

  it("gives the same answer for an existing address, creates nothing, and only sends a sign-in link", async () => {
    const h = twoTenants();
    const before = h.store.tenants.size;
    const res = await h.app(req("/api/signup", "POST", { ...SIGNUP, email: "a@a.test" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.store.tenants.size).toBe(before);
    expect(h.store.memberships.filter((m) => m.userId === "uA")).toHaveLength(1);
    expect(h.emails).toHaveLength(1);
    expect(h.tenants.requested).toEqual([]);
  });

  it("needs Turnstile, the app Origin, valid fields, and is rate limited; health care is refused", async () => {
    const h = createHarness({ account: { limit: createCountingLimiter(7) } });
    const post = (b: unknown, headers = {}) => h.app(req("/api/signup", "POST", b, headers));
    expect((await post({ ...SIGNUP, turnstileToken: "bot" })).status).toBe(403);
    expect((await post({ ...SIGNUP, turnstileToken: undefined })).status).toBe(403);
    expect((await post(SIGNUP, { origin: "https://evil.test" })).status).toBe(403);
    expect((await post({ ...SIGNUP, email: "nope" })).status).toBe(400);
    expect((await post({ ...SIGNUP, timezone: "Mars/Olympus" })).status).toBe(400);
    expect((await post({ ...SIGNUP, country: "UAE" })).status).toBe(400);
    expect((await post({ ...SIGNUP, businessName: "" })).status).toBe(400);
    expect((await post({ ...SIGNUP, industry: "clinic" })).status).toBe(422);
    expect((await post(SIGNUP)).status).toBe(429); // 8th counted call from this IP
    expect(h.store.tenants.size).toBe(0);
    const dev = createHarness({ account: { turnstileRequired: false } });
    expect((await dev.app(req("/api/signup", "POST", { ...SIGNUP, turnstileToken: undefined }))).status).toBe(200);
    const closed = createHarness({ account: { appOrigin: undefined } });
    expect((await closed.app(req("/api/signup", "POST", SIGNUP))).status).toBe(500);
  });

  it("still creates the account when the tenant object cannot be configured", async () => {
    const h = createHarness({ account: { getTenant: () => { throw new Error("down"); } } });
    expect((await h.app(req("/api/signup", "POST", SIGNUP))).status).toBe(200);
    expect(h.store.tenants.size).toBe(1);
    expect(h.store.auditLog.map((a) => a.action)).toContain("tenant_configure_failed");
    expect(h.emails).toHaveLength(1);
  });
});

describe("GET /api/me and POST /api/tenant/switch", () => {
  it("returns the session's user, role, tenant, plan and trial end, and only the user's own tenants", async () => {
    const h = twoTenants();
    h.store.memberships.push({ tenantId: "tB", userId: "uA", role: "viewer" });
    const a = await as(h, "uA", "tA");
    const res = await a.call("/api/me?tenantId=tB");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      user: { id: "uA", email: "a@a.test" }, role: "owner", tenant: { id: "tA", name: "Alpha" }, plan: { id: "growth" }, subscriptionStatus: "active",
      tenants: [{ id: "tA", role: "owner", current: true }, { id: "tB", role: "viewer", current: false }],
    });
    const b = await as(h, "uB", "tB");
    const mine = (await (await b.call("/api/me")).json()) as { tenant: { id: string }; tenants: { id: string }[] };
    expect(mine.tenant.id).toBe("tB");
    expect(mine.tenants.map((t) => t.id)).toEqual(["tB"]);
    expect((await h.app(req("/api/me", "GET"))).status).toBe(401);
  });

  it("switches only among the caller's own memberships and replaces the session row", async () => {
    const h = twoTenants();
    h.store.memberships.push({ tenantId: "tB", userId: "uA", role: "viewer" });
    const b = await as(h, "uB", "tB");
    expect((await b.call("/api/tenant/switch", "POST", { tenantId: "tA" })).status).toBe(404); // not a member of tA
    expect((await b.call("/api/me")).status).toBe(200); // still in tB

    const a = await as(h, "uA", "tA");
    expect((await h.app(req("/api/tenant/switch", "POST", { tenantId: "tB" }, { cookie: a.cookie }))).status).toBe(403); // no CSRF
    const res = await a.call("/api/tenant/switch", "POST", { tenantId: "tB" });
    expect(res.status).toBe(200);
    const { csrf, role } = (await res.json()) as { csrf: string; role: string };
    expect(role).toBe("viewer");
    const sid = /__Host-sid=([^;]+)/.exec(res.headers.get("set-cookie")!)![1]!;
    expect((await a.call("/api/me")).status).toBe(401); // old session row is gone
    const me = await h.app(req("/api/me", "GET", undefined, { cookie: `__Host-sid=${sid}`, "x-csrf-token": csrf }));
    expect(((await me.json()) as { tenant: { id: string }; role: string })).toMatchObject({ tenant: { id: "tB" }, role: "viewer" });
  });
});

describe("/api/team", () => {
  it("is owner only and lists only the session tenant's members", async () => {
    const h = twoTenants();
    const agent = await as(h, "uAg", "tA");
    expect((await agent.call("/api/team")).status).toBe(403);
    expect((await agent.call("/api/team", "POST", { email: "x@x.test", role: "agent" })).status).toBe(403);
    expect((await agent.call("/api/team/uA", "DELETE")).status).toBe(403);
    const a = await as(h, "uA", "tA");
    const { members } = (await (await a.call("/api/team?tenantId=tB")).json()) as { members: { email: string }[] };
    expect(members.map((m) => m.email).sort()).toEqual(["a@a.test", "agent@a.test"]);
  });

  it("invites by e-mail into the session tenant, validates the role, enforces seats, and cannot change the caller", async () => {
    const h = twoTenants();
    const a = await as(h, "uA", "tA");
    const res = await a.call("/api/team", "POST", { email: " New@a.test ", role: "viewer", tenantId: "tB" });
    expect(res.status).toBe(200);
    const { member } = (await res.json()) as { member: { userId: string } };
    expect(h.store.memberships.filter((m) => m.userId === member.userId)).toEqual([{ tenantId: "tA", userId: member.userId, role: "viewer" }]);
    expect(h.emails.map((e) => e.to)).toEqual(["new@a.test"]);
    expect((await a.call("/api/team", "POST", { email: "new@a.test", role: "agent" })).status).toBe(200); // role change, no second mail
    expect(h.emails).toHaveLength(1);
    expect((await a.call("/api/team", "POST", { email: "x@a.test", role: "admin" })).status).toBe(400);
    expect((await a.call("/api/team", "POST", { email: "a@a.test", role: "viewer" })).status).toBe(400);
    // an existing user of another tenant can be invited; their other membership is untouched
    expect((await a.call("/api/team", "POST", { email: "b@b.test", role: "agent" })).status).toBe(200);
    expect(h.store.memberships.filter((m) => m.userId === "uB").map((m) => `${m.tenantId}:${m.role}`).sort()).toEqual(["tA:agent", "tB:owner"]);
    // trial plan (tB): 2 seats
    const b = await as(h, "uB", "tB");
    expect((await b.call("/api/team", "POST", { email: "s2@b.test", role: "agent" })).status).toBe(200);
    expect((await b.call("/api/team", "POST", { email: "s3@b.test", role: "agent" })).status).toBe(409);
  });

  it("removing a member kills their sessions and sockets; another tenant's user id is not found", async () => {
    const h = twoTenants();
    const a = await as(h, "uA", "tA");
    const agent = await as(h, "uAg", "tA");
    expect((await agent.call("/api/t/conversations")).status).toBe(200);
    expect((await a.call("/api/team/uB", "DELETE")).status).toBe(404); // cross-tenant
    expect(h.store.memberships.some((m) => m.userId === "uB" && m.tenantId === "tB")).toBe(true);
    expect((await a.call("/api/team/uA", "DELETE")).status).toBe(400);
    expect((await a.call("/api/team/uAg", "DELETE")).status).toBe(200);
    expect((await agent.call("/api/t/conversations")).status).toBe(401);
    expect((await agent.call("/api/me")).status).toBe(401);
    expect([...h.store.sessions.values()].some((s) => s.userId === "uAg")).toBe(false);
    expect(h.tenants.get("tA").closedUsers).toEqual(["uAg"]);
    expect(h.tenants.get("tB").closedUsers).toEqual([]);
    // a session made after removal is dead too (membership is checked on every request)
    const again = await as(h, "uAg", "tA");
    expect((await again.call("/api/me")).status).toBe(401);
  });
});

describe("GET /api/billing", () => {
  it("shows the session tenant's plan, status, usage and checkout links (owner only for links)", async () => {
    const h = twoTenants();
    h.tenants.get("tA").usage = { month: "2026-12", usage: { replies: 12 } };
    h.tenants.get("tB").usage = { month: "2026-12", usage: { replies: 999 } };
    const a = await as(h, "uA", "tA");
    const body = (await (await a.call("/api/billing?tenantId=tB")).json()) as { plan: { id: string; priceUsd: number }; status: string; usage: { usage: Record<string, number> }; checkout: Record<string, string>; limits: { repliesPerMonth: number } };
    expect(body.plan).toMatchObject({ id: "growth", priceUsd: 69, repliesPerMonth: 3000, seats: 5 });
    expect(body.status).toBe("active");
    expect(body.usage.usage).toEqual({ replies: 12 });
    expect(body.limits.repliesPerMonth).toBe(3000);
    expect(Object.keys(body.checkout).sort()).toEqual(["growth", "pro", "starter"]);
    expect(body.checkout.pro).toContain("co_tA");
    expect(JSON.stringify(body)).not.toContain("co_tB");
    const agent = await as(h, "uAg", "tA");
    expect(((await (await agent.call("/api/billing")).json()) as { checkout: object }).checkout).toEqual({});
    expect((await h.app(req("/api/billing", "GET"))).status).toBe(401);
  });
});

describe("POST /api/tenant/delete", () => {
  it("needs the owner and the typed business name, then removes everything that points at the tenant", async () => {
    const h = twoTenants();
    h.store.channels.set("pnA", { phoneNumberId: "pnA", wabaId: "w", tenantId: "tA", displayPhone: null, tokenCipher: "x" });
    h.store.channels.set("pnB", { phoneNumberId: "pnB", wabaId: "w2", tenantId: "tB", displayPhone: null, tokenCipher: "y" });
    h.store.widgetKeys.set("wkA", { key: "wkA", tenantId: "tA", allowedOrigins: [] });
    h.store.widgetKeys.set("wkB", { key: "wkB", tenantId: "tB", allowedOrigins: [] });
    const agent = await as(h, "uAg", "tA");
    const a = await as(h, "uA", "tA");
    const b = await as(h, "uB", "tB");
    expect((await agent.call("/api/tenant/delete", "POST", { confirm: "Alpha" })).status).toBe(403);
    expect((await a.call("/api/tenant/delete", "POST", { confirm: "Beta", tenantId: "tB" })).status).toBe(400);
    expect((await a.call("/api/tenant/delete", "POST", {})).status).toBe(400);
    expect(h.store.tenants.get("tA")!.status).toBe("active");

    const res = await a.call("/api/tenant/delete", "POST", { confirm: "Alpha", tenantId: "tB" });
    expect(res.status).toBe(200);
    expect(h.store.tenants.get("tA")!.status).toBe("deleted");
    expect(h.store.tenants.get("tB")!.status).toBe("active");
    expect([...h.store.channels.keys()]).toEqual(["pnB"]);
    expect([...h.store.widgetKeys.keys()]).toEqual(["wkB"]);
    expect(h.uncached).toEqual(["pnA"]);
    expect(h.dataDeletions).toEqual(["tA"]);
    expect(h.tenants.get("tA").closedUsers.sort()).toEqual(["uA", "uAg"]);
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 0 });
    expect((await a.call("/api/me")).status).toBe(401);
    expect((await agent.call("/api/t/conversations")).status).toBe(401);
    expect((await b.call("/api/me")).status).toBe(200);
    expect(h.store.auditLog).toContainEqual({ actor: "uA", action: "tenant_deleted", tenantId: "tA" });
  });
});
