import { describe, expect, it } from "vitest";
import { createMetaStandIn } from "../../test/helpers/metaStandIn";
import { createWhatsAppSender, GRAPH_VERSION } from "./index";

const PN = "300000000000001";
const setup = (timeoutMs?: number) => {
  const meta = createMetaStandIn({ appSecret: "s" });
  const sender = createWhatsAppSender({ phoneNumberId: PN, accessToken: "made-up-token", fetch: meta.fetch, timeoutMs });
  return { meta, sender };
};
const to = { externalUserId: "971500000099", phone: "971500000099" };

describe("createWhatsAppSender: payloads", () => {
  it("text: endpoint, auth header, recipient, callback data", async () => {
    const { meta, sender } = setup();
    const r = await sender.send(to, { type: "text", text: "Hello" }, { outboxId: "out_1" });
    expect(r).toEqual({ ok: true, externalId: meta.sent[0]!.wamid });
    expect(meta.requests[0]!.url).toBe(`https://graph.facebook.com/${GRAPH_VERSION}/${PN}/messages`);
    expect(meta.requests[0]!.authorization).toBe("Bearer made-up-token");
    expect(meta.sent[0]!.body).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", to: "971500000099", type: "text", text: { preview_url: false, body: "Hello" }, biz_opaque_callback_data: "out_1" });
  });
  it("buttons: max 3, titles cut to 20", async () => {
    const { meta, sender } = setup();
    const buttons = [1, 2, 3, 4].map((n) => ({ id: `booking:b${n}`, title: `Button number ${n} is far too long` }));
    await sender.send(to, { type: "buttons", text: "Pick", buttons }, { outboxId: "out_2" });
    const i = meta.sent[0]!.body["interactive"] as any;
    expect(meta.sent[0]!.body["type"]).toBe("interactive");
    expect(i.type).toBe("button");
    expect(i.body).toEqual({ text: "Pick" });
    expect(i.action.buttons).toHaveLength(3);
    expect(i.action.buttons[0]).toEqual({ type: "reply", reply: { id: "booking:b1", title: "Button number 1 is f" } });
  });
  it("list", async () => {
    const { meta, sender } = setup();
    await sender.send(to, { type: "list", text: "Times", buttonLabel: "Choose", rows: [{ id: "booking:s1", title: "10:00", description: "Tue" }, { id: "booking:s2", title: "11:00" }] }, { outboxId: "out_3" });
    expect(meta.sent[0]!.body["interactive"]).toEqual({ type: "list", body: { text: "Times" }, action: { button: "Choose", sections: [{ rows: [{ id: "booking:s1", title: "10:00", description: "Tue" }, { id: "booking:s2", title: "11:00" }] }] } });
  });
  it("template with body params", async () => {
    const { meta, sender } = setup();
    await sender.send(to, { type: "template", name: "booking_reminder", language: "ar", bodyParams: ["Sara", "Haircut", "Tue 10:00"] }, { outboxId: "out_4" });
    expect(meta.sent[0]!.body["template"]).toEqual({ name: "booking_reminder", language: { code: "ar" }, components: [{ type: "body", parameters: [{ type: "text", text: "Sara" }, { type: "text", text: "Haircut" }, { type: "text", text: "Tue 10:00" }] }] });
  });
  it("request_phone falls back to text; BSUID-only contact uses `recipient`", async () => {
    const { meta, sender } = setup();
    await sender.send({ externalUserId: "AE.made-up-bsuid-1" }, { type: "request_phone", text: "Please share your number" }, { outboxId: "out_5" });
    expect(meta.sent[0]!.body).toMatchObject({ recipient: "AE.made-up-bsuid-1", type: "text", text: { body: "Please share your number" } });
    expect(meta.sent[0]!.body["to"]).toBeUndefined();
  });
  it("sendTyping marks read with a typing indicator and never throws", async () => {
    const { meta, sender } = setup();
    await sender.sendTyping("wamid.IN1");
    expect(meta.requests[0]!.body).toEqual({ messaging_product: "whatsapp", status: "read", message_id: "wamid.IN1", typing_indicator: { type: "text" } });
    meta.failNext(1, 500);
    await expect(sender.sendTyping("wamid.IN2")).resolves.toBeUndefined();
  });
});

describe("createWhatsAppSender: error classification", () => {
  const send = (s: ReturnType<typeof setup>) => s.sender.send(to, { type: "text", text: "x" }, { outboxId: "out_e" });
  it("timeout is ambiguous", async () => {
    const s = setup(20);
    s.meta.timeoutNext();
    expect(await send(s)).toEqual({ ok: false, kind: "ambiguous", message: "timeout" });
  });
  it("network failure is ambiguous", async () => {
    const sender = createWhatsAppSender({ phoneNumberId: PN, accessToken: "t", fetch: async () => { throw new TypeError("fetch failed"); } });
    expect(await sender.send(to, { type: "text", text: "x" }, { outboxId: "o" })).toMatchObject({ ok: false, kind: "ambiguous" });
  });
  it("429 and 5xx are retryable", async () => {
    for (const status of [429, 500, 503]) {
      const s = setup();
      s.meta.failNext(1, status);
      expect(await send(s)).toMatchObject({ ok: false, kind: "retryable" });
    }
  });
  it("known Meta codes are permanent, whatever the status", async () => {
    for (const [status, code] of [[400, 131047], [400, 131026], [400, 131050], [400, 131042], [403, 131031], [403, 368], [401, 190], [500, 131042]] as const) {
      const s = setup();
      s.meta.failNext(1, status, code);
      expect(await send(s)).toMatchObject({ ok: false, kind: "permanent", code });
    }
  });
  it("other 4xx are permanent; Meta throttle codes are retryable", async () => {
    const a = setup(); a.meta.failNext(1, 400, 100);
    expect(await send(a)).toMatchObject({ ok: false, kind: "permanent", code: 100 });
    const b = setup(); b.meta.failNext(1, 400, 131056);
    expect(await send(b)).toMatchObject({ ok: false, kind: "retryable", code: 131056 });
  });
  it("never leaks the token or a phone number in the result", async () => {
    const sender = createWhatsAppSender({ phoneNumberId: PN, accessToken: "made-up-token", fetch: async () =>
      new Response(JSON.stringify({ error: { message: "Recipient 971500000099 not allowed made-up-token?", code: 131030 } }), { status: 400 }) });
    const r = await sender.send(to, { type: "text", text: "x" }, { outboxId: "o" });
    expect(JSON.stringify(r)).not.toContain("971500000099");
    const ok = await setup().sender.send(to, { type: "text", text: "x" }, { outboxId: "o" });
    expect(JSON.stringify(ok)).not.toContain("made-up-token");
  });
  it("missing token is permanent without a network call", async () => {
    const meta = createMetaStandIn({ appSecret: "s" });
    const sender = createWhatsAppSender({ phoneNumberId: PN, accessToken: "", fetch: meta.fetch });
    expect(await sender.send(to, { type: "text", text: "x" }, { outboxId: "o" })).toMatchObject({ ok: false, kind: "permanent" });
    expect(meta.requests).toHaveLength(0);
  });
});
