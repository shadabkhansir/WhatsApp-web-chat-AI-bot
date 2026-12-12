import { describe, expect, it } from "vitest";
import { createMetaStandIn } from "../../test/helpers/metaStandIn";
import { verifyChallenge, verifyWebhookSignature } from "./index";

const meta = createMetaStandIn({ appSecret: "made-up-app-secret" });

describe("verifyWebhookSignature", () => {
  it("accepts a correctly signed body (string and ArrayBuffer)", async () => {
    const { rawBody, signatureHeader } = meta.signedWebhook(meta.inboundText({ text: "مرحبا hello" }));
    expect(await verifyWebhookSignature(rawBody, signatureHeader, "made-up-app-secret")).toBe(true);
    const buf = new TextEncoder().encode(rawBody).buffer as ArrayBuffer;
    expect(await verifyWebhookSignature(buf, signatureHeader.toUpperCase().replace("SHA256=", "sha256="), "made-up-app-secret")).toBe(true);
  });
  it("rejects a tampered body, a wrong secret and a malformed header", async () => {
    const { rawBody, signatureHeader } = meta.signedWebhook({ a: 1 });
    expect(await verifyWebhookSignature(rawBody + " ", signatureHeader, "made-up-app-secret")).toBe(false);
    expect(await verifyWebhookSignature(rawBody, signatureHeader, "other-secret")).toBe(false);
    expect(await verifyWebhookSignature(rawBody, signatureHeader.replace("sha256=", "sha1="), "made-up-app-secret")).toBe(false);
    expect(await verifyWebhookSignature(rawBody, signatureHeader.slice(0, -2), "made-up-app-secret")).toBe(false);
    expect(await verifyWebhookSignature(rawBody, null, "made-up-app-secret")).toBe(false);
  });
  it("fails closed when the secret is missing", async () => {
    const empty = createMetaStandIn({ appSecret: "" }).signedWebhook({ a: 1 });
    expect(await verifyWebhookSignature(empty.rawBody, empty.signatureHeader, "")).toBe(false);
  });
});

describe("verifyChallenge", () => {
  const q = "hub.mode=subscribe&hub.verify_token=made-up-verify&hub.challenge=1158201444";
  it("returns the challenge for the right token", () => {
    expect(verifyChallenge(new URLSearchParams(q), "made-up-verify")).toBe("1158201444");
    expect(verifyChallenge(`https://example.test/webhook?${q}`, "made-up-verify")).toBe("1158201444");
  });
  it("returns null for a wrong token, wrong mode or missing secret", () => {
    expect(verifyChallenge(q, "another")).toBeNull();
    expect(verifyChallenge(q.replace("subscribe", "unsubscribe"), "made-up-verify")).toBeNull();
    expect(verifyChallenge(q, "")).toBeNull();
  });
});
