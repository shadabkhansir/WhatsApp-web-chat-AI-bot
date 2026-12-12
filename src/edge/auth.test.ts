import { describe, expect, it } from "vitest";
import { APP_ORIGIN, createCountingLimiter, createHarness, identityHeaders } from "./testing";

const jsonReq = (path: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
  new Request(`https://app.test${path}`, { method, headers: { "content-type": "application/json", origin: APP_ORIGIN, ...headers }, body: method === "GET" ? undefined : JSON.stringify(body) });

function twoTenants() {
  const h = createHarness();
  h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
  h.store.addUser("uB", "b@b.test", "Bilal", "tB", "owner");
  return h;
}

describe("magic-link login", () => {
  it("emails a single-use link, creates a hashed server-side session and a locked-down cookie", async () => {
    const h = twoTenants();
    expect((await h.app(jsonReq("/api/auth/request", { email: " A@a.test " }))).status).toBe(200);
    expect(h.emails).toHaveLength(1);
    const token = /#token=([A-Za-z0-9_-]+)/.exec(h.emails[0]!.text)![1]!;
    expect([...h.store.loginTokens.keys()]).not.toContain(token); // only the hash is stored

    const res = await h.app(jsonReq("/api/auth/verify", { token, tenantId: "tB" }));
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-sid=[A-Za-z0-9_-]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/);
    const sid = /__Host-sid=([^;]+)/.exec(cookie)![1]!;
    expect([...h.store.sessions.keys()]).not.toContain(sid);
    expect([...h.store.sessions.values()][0]!.tenantId).toBe("tA"); // body tenantId ignored
    const { csrf } = (await res.json()) as { csrf: string };
    expect(csrf.length).toBeGreaterThan(20);

    expect((await h.app(jsonReq("/api/auth/verify", { token }))).status).toBe(401); // used
  });

  it("gives the same answer for an unknown address and sends nothing", async () => {
    const h = twoTenants();
    expect((await h.app(jsonReq("/api/auth/request", { email: "nobody@x.test" }))).status).toBe(200);
    expect(h.emails).toHaveLength(0);
  });

  it("rejects an expired link, a wrong Origin, and too many requests", async () => {
    const h = createHarness({ auth: { limit: createCountingLimiter(2) } });
    h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
    await h.app(jsonReq("/api/auth/request", { email: "a@a.test" }));
    const token = /#token=([A-Za-z0-9_-]+)/.exec(h.emails[0]!.text)![1]!;
    expect((await h.app(jsonReq("/api/auth/verify", { token }, { origin: "https://evil.test" }))).status).toBe(403);
    h.clock.now += 16 * 60 * 1000;
    expect((await h.app(jsonReq("/api/auth/verify", { token }))).status).toBe(401);
    await h.app(jsonReq("/api/auth/request", { email: "a@a.test" }));
    expect((await h.app(jsonReq("/api/auth/request", { email: "a@a.test" }))).status).toBe(429);
  });

  it("fails closed when the app origin is not configured", async () => {
    const h = createHarness({ auth: { appOrigin: undefined }, api: { appOrigin: undefined } });
    h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
    const s = await h.login("uA", "tA");
    expect((await h.app(jsonReq("/api/auth/request", { email: "a@a.test" }))).status).toBe(500);
    expect((await h.app(jsonReq("/api/t/items", undefined, { cookie: s.cookie }, "GET"))).status).toBe(500);
  });
});

describe("staff sessions", () => {
  it("forwards /api/t/* to the session's tenant with the identity from the session row", async () => {
    const h = twoTenants();
    const s = await h.login("uA", "tA");
    const res = await h.app(jsonReq("/api/t/conversations?status=open", undefined, { cookie: s.cookie }, "GET"));
    expect(res.status).toBe(200);
    expect(h.tenants.get("tA").staffCalls).toEqual([{ staff: { userId: "uA", role: "owner", name: "Asha" }, method: "GET", path: "/conversations?status=open", body: undefined }]);
  });

  it("requires a session", async () => {
    const h = twoTenants();
    expect((await h.app(jsonReq("/api/t/items", undefined, {}, "GET"))).status).toBe(401);
    expect((await h.app(jsonReq("/api/t/items", undefined, { cookie: "__Host-sid=made-up" }, "GET"))).status).toBe(401);
    expect(h.tenants.requested).toEqual([]);
  });

  it("enforces Origin and CSRF on state-changing requests", async () => {
    const h = twoTenants();
    const s = await h.login("uA", "tA");
    const base = { cookie: s.cookie };
    expect((await h.app(jsonReq("/api/t/items", {}, { ...base, "x-csrf-token": s.csrf, origin: "https://evil.test" }))).status).toBe(403);
    const noOrigin = new Request("https://app.test/api/t/items", { method: "POST", headers: { ...base, "x-csrf-token": s.csrf }, body: "{}" });
    expect((await h.app(noOrigin)).status).toBe(403);
    expect((await h.app(jsonReq("/api/t/items", {}, base))).status).toBe(403);
    expect((await h.app(jsonReq("/api/t/items", {}, { ...base, "x-csrf-token": "wrong" }))).status).toBe(403);
    const other = await h.login("uB", "tB");
    expect((await h.app(jsonReq("/api/t/items", {}, { ...base, "x-csrf-token": other.csrf }))).status).toBe(403);
    expect(h.tenants.requested).toEqual([]);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect((await h.app(jsonReq("/api/t/items/1", {}, { ...base, "x-csrf-token": s.csrf }, method))).status).toBe(200);
    }
  });

  it("rejects a logged-out session, an expired one, and all of a user's sessions after revoke-all", async () => {
    const h = twoTenants();
    const s1 = await h.login("uA", "tA");
    const s2 = await h.login("uA", "tA");
    const s3 = await h.login("uA", "tA");
    const get = (cookie: string) => h.app(jsonReq("/api/t/items", undefined, { cookie }, "GET"));

    const out = await h.app(jsonReq("/api/auth/logout", {}, { cookie: s1.cookie, "x-csrf-token": s1.csrf }));
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get(s1.cookie)).status).toBe(401);
    expect((await get(s2.cookie)).status).toBe(200);

    expect((await h.app(jsonReq("/api/auth/revoke-all", {}, { cookie: s2.cookie, "x-csrf-token": s2.csrf }))).status).toBe(200);
    expect((await get(s2.cookie)).status).toBe(401);
    expect((await get(s3.cookie)).status).toBe(401);

    const s4 = await h.login("uA", "tA");
    h.clock.now += 3_600_001;
    expect((await get(s4.cookie)).status).toBe(401);
  });

  it("rejects a session as soon as the membership is removed", async () => {
    const h = twoTenants();
    const s = await h.login("uA", "tA");
    h.store.memberships.splice(0, h.store.memberships.length, ...h.store.memberships.filter((m) => m.userId !== "uA"));
    expect((await h.app(jsonReq("/api/t/items", undefined, { cookie: s.cookie }, "GET"))).status).toBe(401);
  });
});

describe("cross-tenant isolation", () => {
  it("a tenant A session only ever reaches tenant A's object, whatever the path, query, headers or body say", async () => {
    const h = twoTenants();
    const s = await h.login("uA", "tA");
    const auth = { cookie: s.cookie, "x-csrf-token": s.csrf };
    const spoof = { "x-wa-tenant-id": "tB", "x-tenant-id": "tB", "x-wa-staff-user-id": "uB", "x-wa-staff-role": "owner" };
    const attempts: Request[] = [
      jsonReq("/api/t/tB/conversations", undefined, auth, "GET"),
      jsonReq("/api/t/conversations?tenantId=tB&tenant_id=tB", undefined, auth, "GET"),
      jsonReq("/api/t/../t/tB/items", undefined, auth, "GET"),
      jsonReq("/api/t/%2e%2e/tB/items", undefined, auth, "GET"),
      jsonReq("/api/t/items", { tenantId: "tB", tenant_id: "tB", userId: "uB", role: "owner" }, { ...auth, ...spoof }),
      jsonReq("/api/t/items", undefined, { ...auth, ...spoof }, "GET"),
      jsonReq("/api/ws?tenantId=tB", undefined, { ...auth, ...spoof, upgrade: "websocket" }, "GET"),
      jsonReq("/api/connect/meta", { code: "c", state: "s", tenantId: "tB" }, { ...auth, ...spoof }),
      jsonReq("/api/auth/session", undefined, { ...auth, ...spoof }, "GET"),
    ];
    for (const req of attempts) await h.app(req);
    expect(h.tenants.requested.length).toBeGreaterThan(0);
    expect(new Set(h.tenants.requested)).toEqual(new Set(["tA"]));
    expect(h.tenants.get("tB").staffCalls).toEqual([]);
    for (const call of h.tenants.get("tA").staffCalls) expect(call.staff).toEqual({ userId: "uA", role: "owner", name: "Asha" });
  });

  it("sets identity headers itself on the WebSocket upgrade and strips client-supplied ones, cookies and the query", async () => {
    const h = twoTenants();
    const s = await h.login("uA", "tA");
    const res = await h.app(jsonReq("/api/ws?tenantId=tB", undefined, { cookie: s.cookie, upgrade: "websocket", "x-wa-tenant-id": "tB", "x-wa-staff-role": "owner", "x-wa-visitor-id": "v9", "x-wa-anything": "1" }, "GET"));
    expect(res.status).toBe(200);
    const { tenantId, req } = h.tenants.forwarded[0]!;
    expect(tenantId).toBe("tA");
    expect(identityHeaders(req)).toEqual({ "x-wa-tenant-id": "tA", "x-wa-conn-kind": "staff", "x-wa-staff-user-id": "uA", "x-wa-staff-role": "owner", "x-wa-staff-name": "Asha" });
    expect(req.headers.get("cookie")).toBeNull();
    expect(req.headers.get("upgrade")).toBe("websocket");
    expect(new URL(req.url).search).toBe("");
    expect(new URL(req.url).pathname).toBe("/ws/inbox/uA");
  });

  it("refuses a WebSocket upgrade from another origin or without a session", async () => {
    const h = twoTenants();
    const s = await h.login("uA", "tA");
    expect((await h.app(jsonReq("/api/ws", undefined, { cookie: s.cookie, upgrade: "websocket", origin: "https://evil.test" }, "GET"))).status).toBe(403);
    expect((await h.app(jsonReq("/api/ws", undefined, { upgrade: "websocket" }, "GET"))).status).toBe(401);
    expect((await h.app(jsonReq("/api/ws", undefined, { cookie: s.cookie }, "GET"))).status).toBe(426);
    expect(h.tenants.forwarded).toEqual([]);
  });
});
