import { describe, expect, it } from "vitest";
import { constantTimeEqual, decryptTenantToken, encryptTenantToken, randomToken, sha256Hex, signVisitorToken, verifyVisitorToken } from "./crypto";

describe("crypto", () => {
  it("hashes, compares and makes distinct random tokens", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "a")).toBe(false);
    expect(randomToken()).not.toBe(randomToken());
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("encrypts tenant tokens under a per-tenant key", async () => {
    const c = await encryptTenantToken("k", "tA", "EAAB-secret");
    expect(c).not.toContain("EAAB");
    expect(await decryptTenantToken("k", "tA", c)).toBe("EAAB-secret");
    await expect(decryptTenantToken("k", "tB", c)).rejects.toThrow();
    await expect(decryptTenantToken("other", "tA", c)).rejects.toThrow();
    await expect(decryptTenantToken("k", "tA", c.slice(0, -2) + (c.endsWith("AA") ? "BB" : "AA"))).rejects.toThrow();
    await expect(encryptTenantToken("", "tA", "x")).rejects.toThrow();
  });

  it("verifies visitor tokens and rejects tampered, expired or wrong-secret ones", async () => {
    const claims = { tenantId: "tA", widgetKey: "wk", visitorId: "v1", exp: 2000 };
    const t = await signVisitorToken("s", claims);
    expect(await verifyVisitorToken("s", t, 1000)).toEqual(claims);
    expect(await verifyVisitorToken("s", t, 2000)).toBeNull();
    expect(await verifyVisitorToken("s", t, 2500, 1000)).toEqual(claims);
    expect(await verifyVisitorToken("other", t, 1000)).toBeNull();
    expect(await verifyVisitorToken("", t, 1000)).toBeNull();
    const [v, , sig] = t.split(".");
    const forged = btoa(JSON.stringify({ t: "tB", k: "wk", v: "v1", e: 2000 })).replace(/=+$/, "");
    expect(await verifyVisitorToken("s", `${v}.${forged}.${sig}`, 1000)).toBeNull();
    expect(await verifyVisitorToken("s", "garbage", 1000)).toBeNull();
  });
});
