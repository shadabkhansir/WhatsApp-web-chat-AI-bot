import { describe, expect, it } from "vitest";
import { createMetaStandIn } from "../../test/helpers/metaStandIn";
import { parseWebhook, toMs } from "./index";

const meta = createMetaStandIn({ appSecret: "s" });
const PN = "300000000000001";

/** Builds a messages webhook with one raw message. */
const withMessage = (message: Record<string, unknown>, contact: Record<string, unknown> = { profile: { name: "Made Up" }, wa_id: "971500000099" }) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "200000000000001", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { display_phone_number: "971500000001", phone_number_id: PN },
    contacts: [contact], messages: [{ from: "971500000099", id: "wamid.TEST1", timestamp: "1765500000", ...message }],
  } }] }],
});
const one = (body: unknown) => {
  const parsed = parseWebhook(body);
  expect(parsed).toHaveLength(1);
  return parsed[0]!;
};

describe("parseWebhook: messages", () => {
  it("text, with phone, profile name and ms timestamp", () => {
    const p = one(meta.inboundText({ text: "Hi", from: "971500000022", name: "Lina", id: "wamid.A", at: 1765500000000 }));
    expect(p.phoneNumberId).toBe(PN);
    expect(p.messages).toEqual([{ externalId: "wamid.A", channel: "whatsapp", externalUserId: "971500000022", phone: "971500000022", profileName: "Lina", timestamp: 1765500000000, kind: "text", text: "Hi" }]);
  });
  it("prefers the business-scoped user id and keeps the phone", () => {
    const m = one(meta.inboundText({ text: "Hi", from: "971500000022", userId: "AE.made-up-bsuid-1" })).messages[0]!;
    expect(m.externalUserId).toBe("AE.made-up-bsuid-1");
    expect(m.phone).toBe("971500000022");
  });
  it("works with a user id and no phone at all", () => {
    const body = withMessage({ from: undefined, from_user_id: "AE.made-up-bsuid-2", type: "text", text: { body: "x" } }, { profile: { name: "N" }, user_id: "AE.made-up-bsuid-2" });
    const m = one(body).messages[0]!;
    expect(m.externalUserId).toBe("AE.made-up-bsuid-2");
    expect(m.phone).toBeUndefined();
  });
  it("interactive button and list replies", () => {
    expect(one(meta.inboundButtonReply({ payloadId: "booking:confirm:1", title: "Confirm" })).messages[0]).toMatchObject({ kind: "button", payloadId: "booking:confirm:1", text: "Confirm" });
    expect(one(meta.inboundListReply({ payloadId: "booking:slot:2", title: "10:00" })).messages[0]).toMatchObject({ kind: "list", payloadId: "booking:slot:2", text: "10:00" });
  });
  it("template quick-reply button", () => {
    expect(one(withMessage({ type: "button", button: { payload: "booking:cancel:9", text: "Cancel" } })).messages[0]).toMatchObject({ kind: "button", payloadId: "booking:cancel:9", text: "Cancel" });
  });
  it("image, document, audio", () => {
    expect(one(withMessage({ type: "image", image: { id: "9001", mime_type: "image/jpeg", caption: "see" } })).messages[0]).toMatchObject({ kind: "image", mediaId: "9001", text: "see" });
    expect(one(withMessage({ type: "document", document: { id: "9002", filename: "a.pdf" } })).messages[0]).toMatchObject({ kind: "document", mediaId: "9002", text: "a.pdf" });
    expect(one(withMessage({ type: "audio", audio: { id: "9003", voice: true } })).messages[0]).toMatchObject({ kind: "audio", mediaId: "9003" });
  });
  it("location and reaction", () => {
    expect(one(withMessage({ type: "location", location: { latitude: 25.2, longitude: 55.27, name: "Shop" } })).messages[0]).toMatchObject({ kind: "location", text: "25.2,55.27 | Shop" });
    expect(one(withMessage({ type: "reaction", reaction: { message_id: "wamid.X", emoji: "👍" } })).messages[0]).toMatchObject({ kind: "reaction", text: "👍" });
  });
  it("unknown types become unsupported", () => {
    expect(one(withMessage({ type: "sticker", sticker: { id: "1" } })).messages[0]!.kind).toBe("unsupported");
    expect(one(withMessage({ type: "something_new" })).messages[0]!.kind).toBe("unsupported");
    expect(one(withMessage({ type: "interactive", interactive: { type: "nfm_reply" } })).messages[0]!.kind).toBe("unsupported");
  });
  it("referral with ctwa_clid", () => {
    const m = one(meta.inboundText({ text: "Hi", referral: { source_url: "https://example.test/ad", source_id: "120000000000001", source_type: "ad", headline: "Book now", ctwa_clid: "made-up-clid" } })).messages[0]!;
    expect(m.referral).toEqual({ ctwaClid: "made-up-clid", sourceId: "120000000000001", sourceUrl: "https://example.test/ad", headline: "Book now" });
  });
  it("number change system message becomes a user_changed_id event, not a message", () => {
    const p = one(withMessage({ type: "system", system: { body: "changed", type: "user_changed_number", wa_id: "971500000077" } }));
    expect(p.messages).toEqual([]);
    expect(p.events).toEqual([{ type: "user_changed_id", oldExternalUserId: "971500000099", newExternalUserId: "971500000077" }]);
  });
});

describe("parseWebhook: statuses, echoes, account events", () => {
  it("status with pricing and outbox id", () => {
    const p = one(meta.status({ wamid: "wamid.S1", status: "delivered", outboxId: "out_abc", billable: true, category: "utility", at: 1765500001000 }));
    expect(p.statuses).toEqual([{ externalId: "wamid.S1", status: "delivered", timestamp: 1765500001000, outboxId: "out_abc", pricing: { billable: true, category: "utility" } }]);
  });
  it("failed status carries the error code; unknown statuses are skipped", () => {
    expect(one(meta.status({ wamid: "wamid.S2", status: "failed", errorCode: 131047 })).statuses[0]).toMatchObject({ status: "failed", errorCode: 131047 });
    const body = meta.status({ wamid: "wamid.S3", status: "sent" }) as any;
    body.entry[0].changes[0].value.statuses[0].status = "played";
    expect(parseWebhook(body)).toEqual([]);
  });
  it("coexistence echo", () => {
    const p = one(meta.echo({ to: "971500000022", text: "On my way", id: "wamid.E1", at: 1765500002000 }));
    expect(p.echoes).toEqual([{ externalId: "wamid.E1", toExternalUserId: "971500000022", timestamp: 1765500002000, text: "On my way" }]);
  });
  it("account_update and template category update are keyed by WABA", () => {
    const p = one(meta.accountUpdate({ event: "PARTNER_REMOVED" }));
    expect(p.phoneNumberId).toBe("waba:200000000000001");
    expect(p.events).toEqual([{ type: "account_update", event: "PARTNER_REMOVED" }]);
    const t = one({ object: "whatsapp_business_account", entry: [{ id: "200000000000001", changes: [{ field: "template_category_update", value: { message_template_id: 1, message_template_name: "booking_reminder", message_template_language: "en", previous_category: "UTILITY", new_category: "MARKETING" } }] }] });
    expect(t.events).toEqual([{ type: "template_category_update", templateName: "booking_reminder", newCategory: "MARKETING" }]);
  });
  it("groups several changes by phone number", () => {
    const a = meta.inboundText({ text: "1" }) as any;
    const b = meta.inboundText({ text: "2", phoneNumberId: "300000000000002" }) as any;
    const c = meta.status({ wamid: "wamid.S9", status: "read" }) as any;
    a.entry.push(...b.entry, ...c.entry);
    const parsed = parseWebhook(a);
    expect(parsed.map((p) => [p.phoneNumberId, p.messages.length, p.statuses.length])).toEqual([[PN, 1, 1], ["300000000000002", 1, 0]]);
  });
  it("never throws on junk", () => {
    for (const junk of [null, undefined, 1, "x", [], {}, { object: "page" }, { object: "whatsapp_business_account", entry: "no" },
      { object: "whatsapp_business_account", entry: [null, { changes: [null, { field: "messages", value: { metadata: { phone_number_id: PN }, messages: [null, 3, {}, { id: 5 }], statuses: [{}, "x"] } }] }] }]) {
      expect(parseWebhook(junk)).toEqual([]);
    }
  });
  it("toMs", () => {
    expect(toMs("1765500000")).toBe(1765500000000);
    expect(toMs(1765500000123)).toBe(1765500000123);
    expect(toMs("nope")).toBe(0);
  });
});
