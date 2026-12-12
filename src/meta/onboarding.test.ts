import { describe, expect, it } from "vitest";
import { createMetaStandIn } from "../../test/helpers/metaStandIn";
import { createUtilityTemplates, exchangeCode, hasPaymentMethod, listAccessibleNumbers, MetaOnboardingError, registerNumber, subscribeApp, UTILITY_TEMPLATES } from "./index";

const APP = { appId: "100000000000001", appSecret: "made-up-app-secret" };
const setup = () => createMetaStandIn({
  appSecret: APP.appSecret, appId: APP.appId,
  accounts: [
    { wabaId: "200000000000001", numbers: [{ id: "300000000000001", displayPhone: "+971 50 000 0001" }], hasPaymentMethod: true },
    { wabaId: "200000000000002", numbers: [{ id: "300000000000002", displayPhone: "+971 50 000 0002" }, { id: "300000000000003", displayPhone: "+971 50 000 0003" }] },
  ],
});

describe("onboarding", () => {
  it("exchanges the code for a token; a bad code throws", async () => {
    const meta = setup();
    expect(await exchangeCode(meta.signupCode, APP.appId, APP.appSecret, { fetch: meta.fetch })).toBe(meta.accessToken);
    await expect(exchangeCode("forged", APP.appId, APP.appSecret, { fetch: meta.fetch })).rejects.toBeInstanceOf(MetaOnboardingError);
    await expect(exchangeCode("", APP.appId, APP.appSecret, { fetch: meta.fetch })).rejects.toBeInstanceOf(MetaOnboardingError);
  });

  it("lists only what Meta says the token can reach; forged browser ids cannot get in", async () => {
    const meta = setup();
    // The browser claims this WABA and number. The API takes no ids, so the claim has nowhere to go.
    const forged = { wabaId: "299999999999999", phoneNumberId: "399999999999999" };
    const numbers = await listAccessibleNumbers(meta.accessToken, APP, { fetch: meta.fetch });
    expect(numbers).toEqual([
      { wabaId: "200000000000001", phoneNumberId: "300000000000001", displayPhone: "+971 50 000 0001" },
      { wabaId: "200000000000002", phoneNumberId: "300000000000002", displayPhone: "+971 50 000 0002" },
      { wabaId: "200000000000002", phoneNumberId: "300000000000003", displayPhone: "+971 50 000 0003" },
    ]);
    expect(numbers.some((n) => n.wabaId === forged.wabaId || n.phoneNumberId === forged.phoneNumberId)).toBe(false);
    expect(meta.requests.every((r) => !r.url.includes(forged.wabaId) && !r.url.includes(forged.phoneNumberId))).toBe(true);
    expect(meta.requests[0]!.path).toBe("/debug_token");
  });

  it("rejects an invalid token and a token issued for another app", async () => {
    const meta = setup();
    await expect(listAccessibleNumbers("forged-token", APP, { fetch: meta.fetch })).rejects.toThrow(/not valid/);
    const otherApp: typeof meta.fetch = async () => new Response(JSON.stringify({ data: { is_valid: true, app_id: "199999999999999", granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["200000000000001"] }] } }));
    await expect(listAccessibleNumbers("t", APP, { fetch: otherApp })).rejects.toThrow(/another app/);
  });

  it("subscribes the app and registers the number", async () => {
    const meta = setup();
    await subscribeApp("200000000000001", meta.accessToken, { fetch: meta.fetch });
    await registerNumber("300000000000001", meta.accessToken, "123456", { fetch: meta.fetch });
    expect(meta.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /200000000000001/subscribed_apps", "POST /300000000000001/register"]);
    expect(meta.requests[1]!.body).toEqual({ messaging_product: "whatsapp", pin: "123456" });
    await expect(registerNumber("300000000000001", meta.accessToken, "12", { fetch: meta.fetch })).rejects.toThrow(/6 digits/);
    meta.failNext(1, 403, 200);
    await expect(subscribeApp("200000000000001", meta.accessToken, { fetch: meta.fetch })).rejects.toMatchObject({ step: "subscribeApp", code: 200 });
  });

  it("payment method: true, false, and null when Meta does not answer", async () => {
    const meta = setup();
    expect(await hasPaymentMethod("200000000000001", meta.accessToken, { fetch: meta.fetch })).toBe(true);
    expect(await hasPaymentMethod("200000000000002", meta.accessToken, { fetch: meta.fetch })).toBe(false);
    meta.failNext(1, 500);
    expect(await hasPaymentMethod("200000000000001", meta.accessToken, { fetch: meta.fetch })).toBeNull();
  });

  it("creates the two utility templates in English and Arabic", async () => {
    const meta = setup();
    const results = await createUtilityTemplates("200000000000001", meta.accessToken, { fetch: meta.fetch });
    expect(results.map((r) => [r.name, r.language, r.ok])).toEqual([
      ["booking_confirmation", "en", true], ["booking_confirmation", "ar", true], ["booking_reminder", "en", true], ["booking_reminder", "ar", true],
    ]);
    expect(meta.templates).toHaveLength(4);
    for (const t of meta.templates) {
      expect(t["category"]).toBe("UTILITY");
      const body = (t["components"] as any[])[0];
      expect(body.type).toBe("BODY");
      expect(body.text).toContain("{{1}}");
      expect(body.example.body_text[0]).toHaveLength(3);
    }
    for (const t of UTILITY_TEMPLATES) expect(t.body).not.toMatch(/^\{\{|\}\}$/); // Meta rejects a variable at either end
  });

  it("template creation reports failures and treats 'already exists' as ok", async () => {
    const meta = setup();
    meta.failNext(1, 400, 100, 2388024);
    meta.failNext(1, 400, 100);
    const results = await createUtilityTemplates("200000000000001", meta.accessToken, { fetch: meta.fetch });
    expect(results[0]).toMatchObject({ ok: true, alreadyExists: true });
    expect(results[1]).toMatchObject({ ok: false, code: 100 });
    expect(results[2]!.ok && results[3]!.ok).toBe(true);
  });
});
