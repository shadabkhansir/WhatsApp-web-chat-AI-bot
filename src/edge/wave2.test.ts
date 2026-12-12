// Widget v2 routes, Meta connect completion, billing webhook, scheduled jobs, circuit breaker, operator routes.
import { describe, expect, it } from "vitest";
import { createFakeBillingProvider, createPaddleBillingProvider } from "./billing";
import { decryptTenantToken, hmacSha256Hex, signVisitorToken, verifyVisitorToken } from "./crypto";
import { createCircuit, runDaily, runHourly, setCircuit, type KvLike } from "./cron";
import { APP_ORIGIN, OPERATOR_EMAIL, OPERATOR_TOKEN, SECRET, TOKEN_KEY, createHarness, type Harness } from "./testing";

const SITE = "https://shop.test";
const DAY = 86_400_000;

const req = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://app.test${path}`, { method, headers: { "content-type": "application/json", origin: APP_ORIGIN, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

async function as(h: Harness, userId: string, tenantId: string, extra: Record<string, string> = {}) {
  const s = await h.login(userId, tenantId);
  const headers = { cookie: s.cookie, "x-csrf-token": s.csrf, ...extra };
  return { ...s, headers, call: (path: string, method = "GET", body?: unknown, more: Record<string, string> = {}) => h.app(req(path, method, body, { ...headers, ...more })) };
}

/* ---------- widget ---------- */

function widgetSetup(over: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(over);
  h.store.addTenant("tA", "Alpha");
  h.store.addTenant("tB", "Beta");
  h.store.widgetKeys.set("wkA", { key: "wkA", tenantId: "tA", allowedOrigins: [SITE] });
  h.store.widgetKeys.set("wkB", { key: "wkB", tenantId: "tB", allowedOrigins: ["https://other.test"] });
  const post = (path: string, body: unknown, origin: string | null = SITE) =>
    h.app(new Request(`https://x.test${path}`, { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify(body) }));
  const get = (path: string, origin: string | null = SITE) => h.app(new Request(`https://x.test${path}`, { headers: origin ? { origin } : {} }));
  const session = async () => ((await (await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" })).json()) as { token: string }).token;
  /** A token bound to a conversation, as /widget/message returns it. */
  const bound = async () => ((await (await post("/widget/message", { token: await session(), clientMessageId: "m1", text: "hi" })).json()) as { token: string }).token;
  return { h, post, get, session, bound };
}

describe("GET /widget/messages", () => {
  it("reads only the conversation inside the signed token and returns a refreshed token", async () => {
    const { h, get, bound } = widgetSetup();
    const token = await bound();
    h.tenants.get("tA").messagesByConversation.set("conv_1", [{ id: "m9", author: "agent", kind: "text", text: "hello", at: 1 }]);
    h.tenants.get("tA").messagesByConversation.set("conv_B", [{ id: "x", author: "agent", kind: "text", text: "SECRET-B", at: 1 }]);
    h.clock.now += 1000;
    const res = await get(`/widget/messages?token=${token}&after=m5&conversationId=conv_B&tenantId=tB`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { messages: { id: string }[]; token: string; expiresAt: number };
    expect(body.messages.map((m) => m.id)).toEqual(["m9"]);
    expect(JSON.stringify(body)).not.toContain("SECRET-B");
    expect(h.tenants.get("tA").visitorReads).toEqual([{ conversationId: "conv_1", afterId: "m5" }]);
    expect(h.tenants.get("tB").visitorReads).toEqual([]);
    expect(body.token).not.toBe(token);
    expect(await verifyVisitorToken(SECRET, body.token, h.clock.now)).toMatchObject({ tenantId: "tA", conversationId: "conv_1", exp: body.expiresAt });
    expect(res.headers.get("access-control-allow-origin")).toBe(SITE);
  });

  it("a token for conversation A cannot read B: the id is signed, and a forged or re-bound token is refused", async () => {
    const { h, get, bound, session } = widgetSetup();
    const token = await bound();
    const claims = (await verifyVisitorToken(SECRET, token, h.clock.now))!;
    const [v, , sig] = token.split(".");
    const forged = btoa(JSON.stringify({ t: "tA", k: "wkA", v: claims.visitorId, e: claims.exp, c: "conv_B" })).replace(/=+$/, "");
    expect((await get(`/widget/messages?token=${v}.${forged}.${sig}`)).status).toBe(401);
    expect((await get(`/widget/messages?token=${await signVisitorToken("attacker", { ...claims, conversationId: "conv_B" })}`)).status).toBe(401);
    // a validly signed token of tenant A re-pointed at tenant B's key is refused (key/tenant mismatch)
    expect((await get(`/widget/messages?token=${await signVisitorToken(SECRET, { ...claims, widgetKey: "wkB" })}`, "https://other.test")).status).toBe(401);
    expect((await get("/widget/messages")).status).toBe(401);
    expect((await get(`/widget/messages?token=${token}`, "https://evil.test")).status).toBe(403);
    expect((await get(`/widget/messages?token=${token}&after=${encodeURIComponent("x' OR 1=1")}`)).status).toBe(400);
    expect(h.tenants.get("tA").visitorReads).toEqual([]);
    expect(h.tenants.get("tB").visitorReads).toEqual([]);
    // before the first message there is no conversation: empty list, the tenant object is not asked
    const fresh = await get(`/widget/messages?token=${await session()}&conversationId=conv_1`);
    expect(((await fresh.json()) as { messages: unknown[] }).messages).toEqual([]);
    expect(h.tenants.get("tA").visitorReads).toEqual([]);
  });
});

describe("POST /widget/link", () => {
  it("creates a link code for the token's conversation and a wa.me URL from the tenant's own number", async () => {
    const { h, post, bound, session } = widgetSetup();
    expect((await post("/widget/link", { token: await session(), conversationId: "conv_1" })).status).toBe(409);
    const token = await bound();
    const noNumber = (await (await post("/widget/link", { token })).json()) as { code: string; waUrl?: string; token: string };
    expect(noNumber).toMatchObject({ code: "LINK-1" });
    expect(noNumber.waUrl).toBeUndefined();
    expect(noNumber.token.length).toBeGreaterThan(20);
    h.store.channels.set("pnA", { phoneNumberId: "pnA", wabaId: "w", tenantId: "tA", displayPhone: "+971 4 000 0000", tokenCipher: "x" });
    h.store.channels.set("pnB", { phoneNumberId: "pnB", wabaId: "w2", tenantId: "tB", displayPhone: "+1 555 999", tokenCipher: "y" });
    const res = (await (await post("/widget/link", { visitorToken: token, conversationId: "conv_B", tenantId: "tB" })).json()) as { code: string; waUrl: string };
    expect(res.waUrl).toBe("https://wa.me/97140000000?text=LINK-2");
    expect(h.tenants.get("tA").linkCodes).toEqual(["conv_1", "conv_1"]);
    expect(h.tenants.get("tB").linkCodes).toEqual([]);
    expect((await post("/widget/link", { token: "bad" })).status).toBe(401);
    expect((await post("/widget/link", { token }, "https://evil.test")).status).toBe(403);
  });
});

describe("widget Turnstile and CORS", () => {
  it("skips Turnstile only when it is not required (no secret in dev)", async () => {
    const dev = widgetSetup({ widget: { turnstileRequired: false, verifyTurnstile: async () => false } });
    expect((await dev.post("/widget/session", { widgetKey: "wkA" })).status).toBe(200);
    expect((await dev.post("/widget/session", { widgetKey: "wkA" }, "https://evil.test")).status).toBe(403); // the allow-list still applies
    const prod = widgetSetup();
    expect((await prod.post("/widget/session", { widgetKey: "wkA" })).status).toBe(403);
  });

  it("answers preflights and sets CORS headers only for origins on a widget key's allow-list", async () => {
    const { h, post, session } = widgetSetup();
    const preflight = (origin: string) => h.app(new Request("https://x.test/widget/message", { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } }));
    const ok = await preflight(SITE);
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(ok.headers.get("vary")).toBe("Origin");
    const no = await preflight("https://evil.test");
    expect(no.status).toBe(403);
    expect(no.headers.get("access-control-allow-origin")).toBeNull();
    const good = await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" });
    expect(good.headers.get("access-control-allow-origin")).toBe(SITE);
    // an origin allowed for key B gets no CORS grant on key A's responses
    const cross = await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" }, "https://other.test");
    expect(cross.status).toBe(403);
    expect(cross.headers.get("access-control-allow-origin")).toBeNull();
    const evil = await post("/widget/message", { token: await session(), clientMessageId: "m1", text: "hi" }, "https://evil.test");
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
  });
});

/* ---------- Meta connect ---------- */

async function connectSetup(numbers: { phoneNumberId: string; wabaId: string; displayPhone?: string }[], api: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness({ api: { listAccessibleNumbers: async () => numbers, ...api.api } });
  h.store.addTenant("tA", "Alpha", { planId: "pro", status: "active" });
  h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
  h.store.addUser("uV", "v@a.test", "Vik", "tA", "viewer");
  h.store.addUser("uB", "b@b.test", "Bilal", "tB", "owner");
  const a = await as(h, "uA", "tA");
  const { state } = (await (await a.call("/api/connect/meta/state")).json()) as { state: string };
  return { h, a, state };
}

describe("Meta connect completion", () => {
  it("subscribes, registers with the PIN, checks payment, creates templates, stores the token encrypted and configures the tenant", async () => {
    const { h, a, state } = await connectSetup([{ phoneNumberId: "pn1", wabaId: "w1", displayPhone: "+971 4 111 2222" }]);
    const res = await a.call("/api/connect/meta", "POST", { code: "c", state, pin: "123456" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, subscribed: true, registered: true, paymentMethod: true, templates: [{ name: "booking_confirmation", language: "en", ok: true }] });
    expect(h.onboardingCalls).toEqual(["subscribe:w1", "payment:w1", "templates:w1", "register:pn1"]);
    expect(await decryptTenantToken(TOKEN_KEY, "tA", h.store.channels.get("pn1")!.tokenCipher)).toBe("meta-token");
    await expect(decryptTenantToken(TOKEN_KEY, "tB", h.store.channels.get("pn1")!.tokenCipher)).rejects.toThrow();
    expect(JSON.stringify(body)).not.toMatch(/meta-token|123456/);
    expect(h.tenants.get("tA").configured).toEqual([{ whatsappNumber: "97141112222" }]);
    expect(h.tenants.requested.filter((t) => t !== "tA")).toEqual([]);
  });

  it("reports what is missing instead of failing: no PIN, subscribe error, unknown payment method, failed template", async () => {
    const { a, state } = await connectSetup([{ phoneNumberId: "pn1", wabaId: "w1" }], {
      api: {
        onboarding: {
          subscribeApp: async () => { throw new Error("meta down"); },
          registerNumber: async () => { throw new Error("should not be called"); },
          hasPaymentMethod: async () => null,
          createUtilityTemplates: async () => [{ name: "booking_reminder", language: "ar", ok: false }, { name: "booking_reminder", language: "en", ok: false, alreadyExists: true }],
        },
      },
    });
    const res = await a.call("/api/connect/meta", "POST", { code: "c", state });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      subscribed: false, registered: false, paymentMethod: null,
      templates: [{ name: "booking_reminder", language: "ar", ok: false }, { name: "booking_reminder", language: "en", ok: true }],
    });
    expect((await a.call("/api/connect/meta", "POST", { code: "c", state, pin: "12ab" })).status).toBe(400);
  });

  it("enforces the plan's number limit", async () => {
    const { h, a, state } = await connectSetup([{ phoneNumberId: "pn1", wabaId: "w" }, { phoneNumberId: "pn2", wabaId: "w" }, { phoneNumberId: "pn3", wabaId: "w" }]);
    expect((await a.call("/api/connect/meta", "POST", { code: "c", state })).status).toBe(409); // pro: 2 numbers
    expect(h.store.channels.size).toBe(0);
    expect(h.onboardingCalls).toEqual([]);
  });

  it("status shows only the session tenant's numbers; release is owner only and cannot touch another tenant's number", async () => {
    const { h, a } = await connectSetup([]);
    h.store.channels.set("pnA", { phoneNumberId: "pnA", wabaId: "wA", tenantId: "tA", displayPhone: "+1", tokenCipher: "bad-cipher" });
    h.store.channels.set("pnB", { phoneNumberId: "pnB", wabaId: "wB", tenantId: "tB", displayPhone: "+2", tokenCipher: "y" });
    const status = (await (await a.call("/api/connect/meta/status?tenantId=tB")).json()) as { connected: boolean; numbers: { phoneNumberId: string }[]; paymentMethod: unknown };
    expect(status).toMatchObject({ connected: true, numbers: [{ phoneNumberId: "pnA" }], paymentMethod: null });
    expect((await h.app(req("/api/connect/meta/status", "GET"))).status).toBe(401);

    const viewer = await as(h, "uV", "tA");
    expect((await viewer.call("/api/connect/meta/release", "POST", { phoneNumberId: "pnA" })).status).toBe(403);
    expect((await a.call("/api/connect/meta/release", "POST", { phoneNumberId: "pnB" })).status).toBe(404);
    expect(h.store.channels.has("pnB")).toBe(true);
    expect((await h.app(req("/api/connect/meta/release", "POST", { phoneNumberId: "pnA" }, { cookie: a.cookie }))).status).toBe(403); // no CSRF
    expect((await a.call("/api/connect/meta/release", "POST", { phoneNumberId: "pnA" })).status).toBe(200);
    expect([...h.store.channels.keys()]).toEqual(["pnB"]);
    expect(h.uncached).toEqual(["pnA"]);
    // a released number can be bound by another tenant
    expect(await h.store.bindChannel({ phoneNumberId: "pnA", wabaId: "wA", tenantId: "tB", displayPhone: null, tokenCipher: "z", createdAt: 1 })).toBe("bound");
  });
});

/* ---------- billing ---------- */

function billingSetup(over: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(over);
  h.store.addTenant("tA", "Alpha");
  h.store.addTenant("tB", "Beta");
  const send = async (ev: Record<string, unknown>, sig?: string) => {
    const raw = JSON.stringify(ev);
    return h.app(new Request("https://x.test/billing/webhook", { method: "POST", headers: { "x-signature": sig ?? (await hmacSha256Hex("billing-secret", raw)) }, body: raw }));
  };
  return { h, send };
}

describe("POST /billing/webhook", () => {
  it("rejects a forged or unsigned event and changes nothing", async () => {
    const { h, send } = billingSetup();
    const ev = { id: "e1", type: "subscription_created", checkoutRef: "co_tA", providerRef: "sub_1", planId: "pro", status: "active", occurredAt: 10 };
    expect((await send(ev, "00")).status).toBe(401);
    expect((await send(ev, await hmacSha256Hex("other-secret", JSON.stringify(ev)))).status).toBe(401);
    expect((await send(ev, "")).status).toBe(401);
    expect(h.store.subscriptions.get("tA")).toMatchObject({ planId: "trial", status: "trialing", providerRef: null });
    expect(h.tenants.requested).toEqual([]);
    const closed = billingSetup({ api: { billingSecret: undefined } });
    expect((await closed.send(ev)).status).toBe(500);
  });

  it("activates the subscription found by OUR checkout reference and pushes the plan's limits to that tenant only", async () => {
    const { h, send } = billingSetup();
    const res = await send({ id: "e1", type: "subscription_created", checkoutRef: "co_tA", providerRef: "sub_1", planId: "growth", status: "active", currentPeriodEnd: 999, occurredAt: 10, tenantId: "tB" });
    expect(res.status).toBe(200);
    expect(h.store.subscriptions.get("tA")).toMatchObject({ planId: "growth", status: "active", providerRef: "sub_1", currentPeriodEnd: 999 });
    expect(h.store.tenants.get("tA")!.plan).toBe("growth");
    expect(h.store.subscriptions.get("tB")).toMatchObject({ planId: "trial", status: "trialing" });
    expect(h.tenants.requested).toEqual(["tA"]);
    expect(h.tenants.get("tA").limits).toEqual({ repliesPerMonth: 3000, perContactRepliesPerDay: 40, dailyLlmUsdCap: 6 });
    // unknown reference, unknown plan id
    expect(await (await send({ id: "e2", type: "subscription_created", checkoutRef: "co_nobody", occurredAt: 11 })).json()).toMatchObject({ ignored: "unknown_subscription" });
    await send({ id: "e3", type: "subscription_updated", providerRef: "sub_1", planId: "enterprise", status: "active", occurredAt: 12 });
    expect(h.store.subscriptions.get("tA")!.planId).toBe("growth");
  });

  it("replaying an event is idempotent, and an older event never overwrites newer state", async () => {
    const { h, send } = billingSetup();
    await send({ id: "e1", type: "subscription_created", checkoutRef: "co_tA", providerRef: "sub_1", planId: "starter", status: "active", occurredAt: 100 });
    await send({ id: "e2", type: "cancelled", providerRef: "sub_1", occurredAt: 200 });
    expect(h.store.subscriptions.get("tA")!.status).toBe("cancelled");
    const audits = h.store.auditLog.length;
    const replay = await send({ id: "e1", type: "subscription_created", checkoutRef: "co_tA", providerRef: "sub_1", planId: "starter", status: "active", occurredAt: 100 });
    expect(await replay.json()).toEqual({ ok: true, duplicate: true });
    expect(h.store.subscriptions.get("tA")!.status).toBe("cancelled");
    expect(h.store.auditLog.length).toBe(audits);
    // a late, never-seen event that is older than the last applied one
    await send({ id: "e0", type: "subscription_updated", providerRef: "sub_1", status: "active", planId: "pro", occurredAt: 150 });
    expect(h.store.subscriptions.get("tA")).toMatchObject({ status: "cancelled", planId: "starter" });
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 0 });
  });

  it("is retried when the limits push fails: 500, event not recorded, replay applies it", async () => {
    const { h, send } = billingSetup();
    h.tenants.get("tA").failConfigure = true;
    const ev = { id: "e1", type: "subscription_created", checkoutRef: "co_tA", providerRef: "sub_1", planId: "pro", status: "active", occurredAt: 10 };
    expect((await send(ev)).status).toBe(500);
    expect(h.store.billingEvents.has("e1")).toBe(false);
    h.tenants.get("tA").failConfigure = false;
    expect((await send(ev)).status).toBe(200);
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 8000 });
  });

  it("dunning: payment_failed -> past_due keeps the agent on for 7 days, then the hourly job pauses it with zero limits", async () => {
    const { h, send } = billingSetup();
    const t0 = h.clock.now;
    await send({ id: "e1", type: "subscription_created", checkoutRef: "co_tA", providerRef: "sub_1", planId: "starter", status: "active", occurredAt: t0 });
    await send({ id: "e2", type: "payment_failed", providerRef: "sub_1", occurredAt: t0 + 1 });
    expect(h.store.subscriptions.get("tA")).toMatchObject({ status: "past_due", pastDueSince: t0 + 1 });
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 1000 });
    await send({ id: "e3", type: "payment_failed", providerRef: "sub_1", occurredAt: t0 + 3 * DAY }); // does not restart the clock
    expect(h.store.subscriptions.get("tA")!.pastDueSince).toBe(t0 + 1);

    const cron = { store: h.store, getTenant: h.tenants.getTenant };
    expect((await runHourly(cron, t0 + 6 * DAY)).paused).toEqual([]);
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 1000 });
    expect((await runHourly(cron, t0 + 7 * DAY + 2)).paused).toEqual(["tA"]);
    expect(h.store.subscriptions.get("tA")!.status).toBe("paused");
    expect(h.tenants.get("tA").limits).toEqual({ repliesPerMonth: 0, perContactRepliesPerDay: 0, dailyLlmUsdCap: 0 });
    expect(h.tenants.get("tB").limits).toMatchObject({ repliesPerMonth: 200 }); // the other tenant is untouched
    // the inbox stays readable while paused
    h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
    expect((await (await as(h, "uA", "tA")).call("/api/t/conversations")).status).toBe(200);
    // paying again resumes
    await send({ id: "e4", type: "subscription_updated", providerRef: "sub_1", status: "active", occurredAt: t0 + 8 * DAY });
    expect(h.store.subscriptions.get("tA")).toMatchObject({ status: "active", pastDueSince: null });
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 1000 });
  });
});

describe("billing providers", () => {
  it("fake provider ignores malformed events", () => {
    const p = createFakeBillingProvider();
    expect(p.parseEvent("{}")).toBeNull();
    expect(p.parseEvent("not json")).toBeNull();
    expect(p.parseEvent(JSON.stringify({ id: "e", type: "refund", occurredAt: 1 }))).toBeNull();
  });

  it("Paddle-shaped stub (unverified): checks ts + h1 inside a replay window and maps price ids to our plans", async () => {
    const p = createPaddleBillingProvider({ priceToPlan: { pri_1: "growth" }, checkoutBaseUrl: "https://pay.test/c" });
    const now = 1_800_000_000_000;
    const ts = String(now / 1000);
    const raw = JSON.stringify({ event_id: "evt_1", event_type: "subscription.updated", occurred_at: "2027-01-15T08:00:00Z", data: { id: "sub_9", status: "past_due", custom_data: { checkout_ref: "co_x", tenant_id: "tB" }, items: [{ price: { id: "pri_1" } }], current_billing_period: { ends_at: "2027-02-15T08:00:00Z" } } });
    const h1 = await hmacSha256Hex("s3cret", `${ts}:${raw}`);
    const hd = (v: string) => new Headers({ "paddle-signature": v });
    expect(await p.verifyWebhook(raw, hd(`ts=${ts};h1=${h1}`), "s3cret", now)).toBe(true);
    expect(await p.verifyWebhook(raw + " ", hd(`ts=${ts};h1=${h1}`), "s3cret", now)).toBe(false);
    expect(await p.verifyWebhook(raw, hd(`ts=${ts};h1=${h1}`), "s3cret", now + 600_000)).toBe(false);
    expect(await p.verifyWebhook(raw, hd(`ts=${ts};h1=${h1}`), "", now)).toBe(false);
    expect(await p.verifyWebhook(raw, new Headers(), "s3cret", now)).toBe(false);
    expect(p.parseEvent(raw)).toEqual({ id: "evt_1", type: "subscription_updated", occurredAt: Date.parse("2027-01-15T08:00:00Z"), providerRef: "sub_9", checkoutRef: "co_x", planId: "growth", status: "past_due", currentPeriodEnd: Date.parse("2027-02-15T08:00:00Z") });
    expect(p.parseEvent(JSON.stringify({ event_id: "e", event_type: "customer.created", occurred_at: "2027-01-15T08:00:00Z" }))).toBeNull();
    expect(await p.createCheckoutUrl({ checkoutRef: "co_x", planId: "growth", email: "a@a.test" })).toBe("https://pay.test/c?price=pri_1&checkout_ref=co_x");
    expect(await p.createCheckoutUrl({ checkoutRef: "co_x", planId: "pro", email: "a@a.test" })).toBeNull();
  });
});

/* ---------- scheduled jobs and circuit ---------- */

describe("scheduled jobs", () => {
  it("hourly: rolls usage up idempotently per tenant, expires trials, and skips deleted tenants; one failing tenant does not stop the rest", async () => {
    const h = createHarness();
    const now = h.clock.now;
    h.store.addTenant("tA", "Alpha", { trialEndsAt: now - 1 });
    h.store.addTenant("tB", "Beta", { planId: "starter", status: "active" });
    h.store.addTenant("tC", "Gone");
    h.store.tenants.get("tC")!.status = "deleted";
    h.store.addTenant("tD", "Broken", { planId: "pro", status: "active" });
    h.tenants.get("tA").usage = { month: "2026-12", usage: { replies: 5 } };
    h.tenants.get("tB").usage = { month: "2026-12", usage: { replies: 7, llm_usd_micros: 1200 } };
    const alerts: string[] = [];
    const cron = { store: h.store, getTenant: (id: string) => { if (id === "tD") throw new Error("object down"); return h.tenants.getTenant(id); }, alert: (k: string) => { alerts.push(k); } };

    const r1 = await runHourly(cron, now);
    expect(r1).toMatchObject({ tenants: 3, usageFailed: 1, limitsFailed: 1, paused: ["tA"] });
    expect(alerts).toEqual(["hourly_job_partial"]);
    expect(h.tenants.requested).not.toContain("tC");
    expect(await h.store.getUsage("tA", "2026-12")).toEqual({ replies: 5 });
    expect(await h.store.getUsage("tB", "2026-12")).toEqual({ replies: 7, llm_usd_micros: 1200 });
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 0 }); // trial ended
    expect(h.tenants.get("tB").limits).toMatchObject({ repliesPerMonth: 1000 });

    await runHourly(cron, now + 1); // same snapshot again: no double counting
    h.tenants.get("tB").usage = { month: "2026-12", usage: { replies: 9, llm_usd_micros: 1200 } };
    await runHourly(cron, now + 2);
    expect(await h.store.getUsage("tB", "2026-12")).toEqual({ replies: 9, llm_usd_micros: 1200 });
    expect(await h.store.getUsage("tA", "2026-12")).toEqual({ replies: 5 });
  });

  it("daily: deletes expired sessions and login tokens only", async () => {
    const h = createHarness();
    h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
    await h.login("uA", "tA"); // expires in 1 hour
    await h.store.createSession({ idHash: "old", userId: "uA", tenantId: "tA", csrf: "c", expiresAt: h.clock.now - 1, createdAt: 0 });
    await h.store.createLoginToken("t-old", "a@a.test", h.clock.now - 1);
    await h.store.createLoginToken("t-new", "a@a.test", h.clock.now + 1000);
    await runDaily({ store: h.store }, h.clock.now);
    expect(h.store.sessions.has("old")).toBe(false);
    expect(h.store.sessions.size).toBe(1);
    expect([...h.store.loginTokens.keys()]).toEqual(["t-new"]);
  });
});

describe("model circuit breaker", () => {
  it("is synchronous, caches the KV flag for 30 s, and keeps the last value when KV fails", async () => {
    const m = new Map<string, string>();
    let reads = 0, fail = false, now = 0;
    const kv: KvLike = {
      get: async (k) => { reads++; if (fail) throw new Error("kv down"); return m.get(k) ?? null; },
      put: async (k, v) => { m.set(k, v); },
      delete: async (k) => { m.delete(k); },
    };
    const c = createCircuit(kv, { now: () => now });
    expect(c.circuitOpen()).toBe(false); // starts closed, kicks off a read
    await c.refresh();
    await setCircuit(kv, true);
    now = 29_000;
    expect(c.circuitOpen()).toBe(false); // still cached
    expect(reads).toBe(1);
    now = 30_001;
    c.circuitOpen();
    await c.refresh();
    expect(c.circuitOpen()).toBe(true);
    expect(reads).toBe(2);
    fail = true;
    now = 70_000;
    c.circuitOpen();
    await c.refresh();
    expect(c.circuitOpen()).toBe(true);
    fail = false;
    await setCircuit(kv, false);
    now = 110_000;
    c.circuitOpen();
    await c.refresh();
    expect(c.circuitOpen()).toBe(false);
  });
});

/* ---------- operator ---------- */

function opSetup(over: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(over);
  h.store.addTenant("tOps", "Platform");
  h.store.addTenant("tA", "Alpha", { planId: "growth", status: "active" });
  h.store.addUser("uOp", OPERATOR_EMAIL, "Ops", "tOps", "owner");
  h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
  h.store.channels.set("pnA", { phoneNumberId: "pnA", wabaId: "w", tenantId: "tA", displayPhone: "+971 4 000 0000", tokenCipher: "cipher" });
  const bearer = { authorization: `Bearer ${OPERATOR_TOKEN}` };
  return { h, bearer };
}

describe("/op/*", () => {
  it("fails closed without the secret or the allow-list, and needs BOTH the token and an allow-listed session", async () => {
    for (const operator of [{ operatorToken: undefined }, { operatorToken: "" }, { operatorEmails: [] }]) {
      const { h, bearer } = opSetup({ operator });
      const op = await as(h, "uOp", "tOps", bearer);
      expect((await op.call("/op/tenants")).status).toBe(500);
      expect((await op.call("/op/circuit", "POST", { open: true })).status).toBe(500);
      expect((await op.call("/op/tenants/tA/pause", "POST", {})).status).toBe(500);
      expect((await op.call("/op/tenants", "GET", undefined, { authorization: "Bearer " })).status).toBe(500);
      expect(h.circuit.open).toBe(false);
    }
    const { h, bearer } = opSetup();
    const op = await as(h, "uOp", "tOps");
    expect((await op.call("/op/tenants")).status).toBe(401); // session but no token
    expect((await op.call("/op/tenants", "GET", undefined, { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await op.call("/op/tenants", "GET", undefined, { authorization: `Bearer ${OPERATOR_TOKEN}x` })).status).toBe(401);
    expect((await h.app(req("/op/tenants", "GET", undefined, bearer))).status).toBe(401); // token but no session
    const owner = await as(h, "uA", "tA", bearer);
    expect((await owner.call("/op/tenants")).status).toBe(403); // token + session, e-mail not allow-listed
    expect((await owner.call("/op/tenants/tA/pause", "POST", {})).status).toBe(403);
    expect((await owner.call("/op/circuit", "POST", { open: true })).status).toBe(403);
    expect((await h.app(req("/op/circuit", "POST", { open: true }, { ...bearer, cookie: op.cookie }))).status).toBe(403); // no CSRF
    expect(h.circuit.open).toBe(false);
    expect(h.store.tenants.get("tA")!.status).toBe("active");
  });

  it("lists tenants with plan, status, connection and usage, and nothing about conversations", async () => {
    const { h, bearer } = opSetup();
    await h.store.upsertUsage("tA", "2026-12", { replies: 42 });
    const op = await as(h, "uOp", "tOps", bearer);
    const res = await op.call("/op/tenants");
    expect(res.status).toBe(200);
    const text = await res.text();
    const a = (JSON.parse(text) as { tenants: Record<string, unknown>[] }).tenants.find((t) => t.id === "tA")!;
    expect(a).toMatchObject({ name: "Alpha", plan: "growth", status: "active", subscriptionStatus: "active", connected: true, usage: { replies: 42 } });
    expect(text).not.toMatch(/cipher|971|a@a\.test/);
    expect(h.tenants.requested).toEqual([]); // no tenant object is touched
    // there is no operator route into tenant data
    for (const p of ["/op/tenants/tA/conversations", "/op/tenants/tA/messages", "/op/t/conversations", "/op/tenants/tA"]) expect((await op.call(p)).status).toBe(404);
    expect(h.tenants.requested).toEqual([]);
  });

  it("sets the circuit flag and pauses / resumes a tenant with zero limits, audited", async () => {
    const { h, bearer } = opSetup();
    const op = await as(h, "uOp", "tOps", bearer);
    expect((await op.call("/op/circuit", "POST", { open: "yes" })).status).toBe(400);
    expect((await op.call("/op/circuit", "POST", { open: true })).status).toBe(200);
    expect(h.circuit.open).toBe(true);
    expect(await (await op.call("/op/circuit")).json()).toEqual({ open: true });
    await op.call("/op/circuit", "POST", { open: false });
    expect(h.circuit.open).toBe(false);

    expect((await op.call("/op/tenants/nope/pause", "POST", {})).status).toBe(404);
    expect((await op.call("/op/tenants/tA/pause", "POST", {})).status).toBe(200);
    expect(h.store.tenants.get("tA")!.status).toBe("paused");
    expect(h.tenants.get("tA").limits).toEqual({ repliesPerMonth: 0, perContactRepliesPerDay: 0, dailyLlmUsdCap: 0 });
    expect(h.tenants.get("tOps").limits).toBeNull();
    // the owner can still read the inbox
    expect((await (await as(h, "uA", "tA")).call("/api/t/conversations")).status).toBe(200);
    expect((await op.call("/op/tenants/tA/pause", "POST", { paused: false })).status).toBe(200);
    expect(h.tenants.get("tA").limits).toMatchObject({ repliesPerMonth: 3000 });
    expect(h.store.auditLog.filter((x) => x.actor === "operator:uOp").map((x) => x.action)).toEqual(["op_circuit_open", "op_circuit_close", "op_tenant_paused", "op_tenant_resumed"]);
  });
});
