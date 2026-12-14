import { describe, expect, it } from "vitest";
import { signVisitorToken, verifyVisitorToken } from "./crypto";
import { SECRET, createCountingLimiter, createHarness, identityHeaders } from "./testing";
import { VISITOR_TOKEN_TTL_MS, createFixedWindowLimiter } from "./widget";

const SITE = "https://shop.test";

function setup(over: Parameters<typeof createHarness>[0] = {}) {
  const h = createHarness(over);
  h.store.widgetKeys.set("wkA", { key: "wkA", tenantId: "tA", allowedOrigins: [SITE] });
  h.store.widgetKeys.set("wkB", { key: "wkB", tenantId: "tB", allowedOrigins: ["https://other.test"] });
  const post = (path: string, body: unknown, origin: string | null = SITE, ip = "1.1.1.1") =>
    h.app(new Request(`https://x.test${path}`, { method: "POST", headers: { "cf-connecting-ip": ip, ...(origin ? { origin } : {}) }, body: JSON.stringify(body) }));
  const session = async () => ((await (await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" })).json()) as { token: string }).token;
  return { h, post, session };
}

describe("widget session", () => {
  it("issues a token bound to the key's tenant after Turnstile and the Origin allow-list", async () => {
    const { h, post } = setup();
    const res = await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human", tenantId: "tB", visitorId: "v-chosen" });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const claims = (await verifyVisitorToken(SECRET, token, h.clock.now))!;
    expect(claims).toMatchObject({ tenantId: "tA", widgetKey: "wkA", exp: h.clock.now + VISITOR_TOKEN_TTL_MS });
    expect(claims.visitorId).not.toBe("v-chosen"); // the server picks the visitor id
  });

  it("refuses a bad Turnstile token, a foreign or missing Origin, and an unknown key", async () => {
    const { post } = setup();
    expect((await post("/widget/session", { widgetKey: "wkA", turnstileToken: "bot" })).status).toBe(403);
    expect((await post("/widget/session", { widgetKey: "wkA" })).status).toBe(403);
    expect((await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" }, "https://evil.test")).status).toBe(403);
    expect((await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" }, null)).status).toBe(403);
    expect((await post("/widget/session", { widgetKey: "nope", turnstileToken: "human" })).status).toBe(404);
  });

  it("renews a valid token silently with the same visitor id, but an expired one needs Turnstile again", async () => {
    const { h, post, session } = setup();
    const token = await session();
    const first = (await verifyVisitorToken(SECRET, token, h.clock.now))!;
    h.clock.now += 60_000;
    const renewed = await post("/widget/session", { widgetKey: "wkA", token });
    expect(renewed.status).toBe(200);
    const again = (await verifyVisitorToken(SECRET, ((await renewed.json()) as { token: string }).token, h.clock.now))!;
    expect(again.visitorId).toBe(first.visitorId);
    h.clock.now += VISITOR_TOKEN_TTL_MS + 1;
    expect((await post("/widget/session", { widgetKey: "wkA", token })).status).toBe(403);
    const back = await post("/widget/session", { widgetKey: "wkA", token, turnstileToken: "human" });
    expect((await verifyVisitorToken(SECRET, ((await back.json()) as { token: string }).token, h.clock.now))!.visitorId).toBe(first.visitorId);
  });

  it("fails closed without the signing secret", async () => {
    const { post } = setup({ widget: { sessionSecret: undefined } });
    expect((await post("/widget/session", { widgetKey: "wkA", turnstileToken: "human" })).status).toBe(500);
  });
});

describe("widget message", () => {
  it("turns a visitor message into a web InboundMessage for the token's tenant only", async () => {
    const { h, post, session } = setup();
    const token = await session();
    const { visitorId } = (await verifyVisitorToken(SECRET, token, h.clock.now))!;
    const res = await post("/widget/message", { token, clientMessageId: "m1", text: " hello ", tenantId: "tB", externalUserId: "someone-else", phone: "971500000000", kind: "button", payloadId: "booking:confirm" });
    expect(res.status).toBe(200);
    expect(h.tenants.requested).toEqual(["tA"]);
    expect(h.tenants.get("tA").web).toEqual([{ externalId: `web:${visitorId}:m1`, channel: "web", externalUserId: visitorId, timestamp: h.clock.now, kind: "text", text: "hello" }]);
  });

  it("rejects tampered, expired, wrong-secret and cross-tenant tokens", async () => {
    const { h, post, session } = setup();
    const token = await session();
    const [v, payload, sig] = token.split(".");
    const claims = (await verifyVisitorToken(SECRET, token, h.clock.now))!;
    const swapped = btoa(JSON.stringify({ t: "tB", k: "wkB", v: claims.visitorId, e: claims.exp })).replace(/=+$/, "");
    const msg = (t: string, origin = SITE) => post("/widget/message", { token: t, clientMessageId: "m1", text: "hi" }, origin);
    expect((await msg(`${v}.${swapped}.${sig}`)).status).toBe(401);
    expect((await msg(`${v}.${payload}.${sig!.slice(0, -2)}AA`)).status).toBe(401);
    expect((await msg(await signVisitorToken("attacker-secret", claims))).status).toBe(401);
    expect((await msg("")).status).toBe(401);
    // a validly signed token whose key now belongs to another tenant is refused
    expect((await msg(await signVisitorToken(SECRET, { ...claims, widgetKey: "wkB" }), "https://other.test")).status).toBe(401);
    // a deleted key revokes its tokens
    h.store.widgetKeys.delete("wkA");
    expect((await msg(token)).status).toBe(401);
    h.store.widgetKeys.set("wkA", { key: "wkA", tenantId: "tA", allowedOrigins: [SITE] });
    h.clock.now += VISITOR_TOKEN_TTL_MS + 1;
    expect((await msg(token)).status).toBe(401);
    expect(h.tenants.requested).toEqual([]);
  });

  it("validates the message", async () => {
    const { post, session } = setup();
    const token = await session();
    expect((await post("/widget/message", { token, clientMessageId: "m 1", text: "hi" })).status).toBe(400);
    expect((await post("/widget/message", { token, clientMessageId: "m1", text: "" })).status).toBe(400);
    expect((await post("/widget/message", { token, clientMessageId: "m1", text: "x".repeat(4001) })).status).toBe(400);
    expect((await post("/widget/message", { token, clientMessageId: "m1", text: "hi" }, "https://evil.test")).status).toBe(403);
  });

  it("rate limits per visitor and per IP", async () => {
    const perVisitor = setup({ widget: { limit: (() => { const l = createCountingLimiter(2); return async (k: string) => (k.startsWith("w:msg:visitor:") ? l(k) : true); })() } });
    const token = await perVisitor.session();
    const send = (s: typeof perVisitor, t: string, id: string, ip = "1.1.1.1") => s.post("/widget/message", { token: t, clientMessageId: id, text: "hi" }, SITE, ip);
    expect((await send(perVisitor, token, "m1")).status).toBe(200);
    expect((await send(perVisitor, token, "m2", "2.2.2.2")).status).toBe(200);
    expect((await send(perVisitor, token, "m3", "3.3.3.3")).status).toBe(429); // a new IP does not help
    expect(perVisitor.h.tenants.get("tA").web).toHaveLength(2);
    const other = await perVisitor.session();
    expect((await send(perVisitor, other, "m1")).status).toBe(200); // another visitor is unaffected

    const perIp = setup({ widget: { limit: (() => { const l = createCountingLimiter(1); return async (k: string) => (k.startsWith("w:msg:ip:") ? l(k) : true); })() } });
    const t2 = await perIp.session();
    expect((await send(perIp, t2, "m1")).status).toBe(200);
    expect((await send(perIp, t2, "m2")).status).toBe(429);
    expect((await send(perIp, t2, "m3", "9.9.9.9")).status).toBe(200);
  });
});

describe("widget websocket", () => {
  it("forwards the upgrade with the visitor identity from the token and nothing from the client", async () => {
    const { h, post, session } = setup();
    const token = await session();
    const { visitorId } = (await verifyVisitorToken(SECRET, token, h.clock.now))!;
    const ws = (t: string) => h.app(new Request(`https://x.test/widget/ws?token=${t}`, { headers: { upgrade: "websocket", origin: SITE, "x-wa-tenant-id": "tB", "x-wa-staff-role": "owner", "x-wa-conn-kind": "staff" } }));
    expect((await ws(token)).status).toBe(409); // no conversation yet, and none can be named by the client
    const sent = await post("/widget/message", { token, clientMessageId: "m1", text: "hi" });
    const bound = ((await sent.json()) as { token: string }).token;
    const res = await h.app(new Request(`https://x.test/widget/ws/../ws?token=${bound}&conversationId=conv_other`, { headers: { upgrade: "websocket", origin: SITE, "x-wa-tenant-id": "tB" } }));
    expect(res.status).toBe(200);
    const { tenantId, req } = h.tenants.forwarded[0]!;
    expect(tenantId).toBe("tA");
    expect(new URL(req.url).pathname).toBe("/ws/visitor/conv_1");
    expect(new URL(req.url).search).toBe("");
    expect(identityHeaders(req)).toEqual({ "x-wa-tenant-id": "tA", "x-wa-conn-kind": "visitor", "x-wa-visitor-id": visitorId });
    expect(req.url).not.toContain(bound);
    expect((await ws("bad")).status).toBe(401);
    expect(h.tenants.forwarded).toHaveLength(1);
  });
});

describe("fixed window limiter", () => {
  it("counts per key and window, with the longest prefix rule", async () => {
    const m = new Map<string, string>();
    let now = 0;
    const limit = createFixedWindowLimiter({ get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }, { "w:": 5, "w:msg:visitor:": 2 }, { now: () => now });
    expect([await limit("w:msg:visitor:a"), await limit("w:msg:visitor:a"), await limit("w:msg:visitor:a")]).toEqual([true, true, false]);
    expect(await limit("w:msg:visitor:b")).toBe(true);
    now = 61_000;
    expect(await limit("w:msg:visitor:a")).toBe(true);
  });
});
