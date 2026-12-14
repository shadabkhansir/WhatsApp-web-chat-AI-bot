import { describe, expect, it } from "vitest";
import { decryptTenantToken, hmacSha256Hex } from "./crypto";
import { APP_ORIGIN, TOKEN_KEY, createHarness } from "./testing";

async function setup(numbers: { phoneNumberId: string; wabaId: string; displayPhone?: string }[]) {
  const seen: string[] = [];
  const h = createHarness({ api: { exchangeCode: async (code) => { seen.push(code); return { accessToken: "meta-token" }; }, listAccessibleNumbers: async () => numbers } });
  h.store.addUser("uA", "a@a.test", "Asha", "tA", "owner");
  h.store.addUser("uV", "v@a.test", "Vik", "tA", "viewer");
  h.store.addUser("uB", "b@b.test", "Bilal", "tB", "owner");
  const s = await h.login("uA", "tA");
  const headers = { cookie: s.cookie, "x-csrf-token": s.csrf, origin: APP_ORIGIN, "content-type": "application/json" };
  const stateRes = await h.app(new Request("https://app.test/api/connect/meta/state", { headers: { cookie: s.cookie } }));
  const { state } = (await stateRes.json()) as { state: string };
  const connect = (body: unknown, hd: Record<string, string> = headers) => h.app(new Request("https://app.test/api/connect/meta", { method: "POST", headers: hd, body: JSON.stringify(body) }));
  return { h, s, state, connect, seen, headers };
}

describe("POST /api/connect/meta", () => {
  it("binds only the numbers Meta returned for the token and ignores ids in the body", async () => {
    const { h, state, connect } = await setup([{ phoneNumberId: "pn-real", wabaId: "waba-real", displayPhone: "+971 4 000 0000" }]);
    const res = await connect({ code: "c1", state, phone_number_id: "pn-forged", phoneNumberId: "pn-forged", waba_id: "waba-forged", tenantId: "tB" });
    expect(res.status).toBe(200);
    expect([...h.store.channels.keys()]).toEqual(["pn-real"]);
    const row = h.store.channels.get("pn-real")!;
    expect(row.tenantId).toBe("tA");
    expect(row.wabaId).toBe("waba-real");
    expect(row.tokenCipher).not.toContain("meta-token");
    expect(await decryptTenantToken(TOKEN_KEY, "tA", row.tokenCipher)).toBe("meta-token");
    expect(JSON.stringify(await res.json())).not.toContain("meta-token");
  });

  it("refuses with 409 a number already bound to another tenant, and binds nothing", async () => {
    const { h, state, connect } = await setup([{ phoneNumberId: "pn-new", wabaId: "w" }, { phoneNumberId: "pn-taken", wabaId: "w" }]);
    h.store.channels.set("pn-taken", { phoneNumberId: "pn-taken", wabaId: "w", tenantId: "tB", displayPhone: null, tokenCipher: "theirs" });
    const res = await connect({ code: "c1", state });
    expect(res.status).toBe(409);
    expect(h.store.channels.get("pn-taken")).toMatchObject({ tenantId: "tB", tokenCipher: "theirs" });
    expect(h.store.channels.has("pn-new")).toBe(false);
  });

  it("requires the state bound to this session, the owner role, and CSRF", async () => {
    const { h, s, state, connect, seen, headers } = await setup([{ phoneNumberId: "pn1", wabaId: "w" }]);
    expect((await connect({ code: "c1", state: "guess" })).status).toBe(403);
    expect((await connect({ code: "c1" })).status).toBe(403);
    const otherSession = await h.login("uB", "tB");
    const otherState = await hmacSha256Hex("wrong-secret", s.sid);
    expect((await connect({ code: "c1", state: otherState })).status).toBe(403);
    // tenant B's owner cannot use tenant A's state
    expect((await connect({ code: "c1", state }, { ...headers, cookie: otherSession.cookie, "x-csrf-token": otherSession.csrf })).status).toBe(403);
    const viewer = await h.login("uV", "tA");
    expect((await connect({ code: "c1", state }, { ...headers, cookie: viewer.cookie, "x-csrf-token": viewer.csrf })).status).toBe(403);
    expect((await connect({ code: "c1", state }, { ...headers, "x-csrf-token": "" })).status).toBe(403);
    expect(seen).toEqual([]);
    expect(h.store.channels.size).toBe(0);
  });
});

describe("POST /billing/webhook", () => {
  const post = (h: ReturnType<typeof createHarness>, sig: string) => h.app(new Request("https://x.test/billing/webhook", { method: "POST", headers: { "x-signature": sig }, body: "{}" }));
  it("checks the signature and fails closed without a secret", async () => {
    const h = createHarness();
    expect((await post(h, "bad")).status).toBe(401);
    expect((await post(h, await hmacSha256Hex("billing-secret", "{}"))).status).toBe(200);
    const closed = createHarness({ api: { billingSecret: undefined } });
    expect((await post(closed, await hmacSha256Hex("", "{}").catch(() => "x"))).status).toBe(500);
  });
});
