// End to end through the real modules: signed Meta webhook -> parse -> tenant engine -> agent runner (scripted model)
// -> booking pack -> WhatsApp sender -> Meta stand-in. No network.
import { describe, it, expect } from "vitest";
import { createNodeDb } from "./helpers/nodeDb";
import { createMetaStandIn } from "./helpers/metaStandIn";
import { verifyWebhookSignature, parseWebhook, createWhatsAppSender } from "../src/meta";
import { createCorePack, createKnowledgePack, createBookingPack, createLeadsPack, upsertItem, setHours, createStaff, listBookings } from "../src/domain";
import { createAgentRunner, type ModelClient, type ModelResponse } from "../src/agent";
import { TenantEngine } from "../src/tenant";

const usage = { input_tokens: 10, output_tokens: 5 };
const toolUse = (id: string, name: string, input: unknown): ModelResponse =>
  ({ content: [{ type: "tool_use", id, name, input }] as never, stop_reason: "tool_use", usage });

describe("booking over WhatsApp, end to end", () => {
  it("books only after the customer taps Confirm, and a replayed webhook changes nothing", async () => {
    let now = Date.UTC(2026, 11, 14, 6, 0, 0); // Mon 14 Dec 2026, 10:00 in Dubai
    const db = createNodeDb();
    const meta = createMetaStandIn({ appSecret: "test-secret" });
    const script: ModelResponse[] = [
      toolUse("tu_1", "hold_slot", { service: "Haircut", start: "2026-12-15T11:00" }),
      toolUse("tu_2", "request_confirmation", {}),
    ];
    const model: ModelClient = { async createMessage() { const r = script.shift(); if (!r) throw new Error("model called more than scripted"); return r; } };
    let alarmAt = 0;
    const engine = new TenantEngine({
      db, packs: [createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()],
      agent: createAgentRunner({ model, now: () => now }),
      whatsapp: createWhatsAppSender({ phoneNumberId: "300000000000001", accessToken: "standin-token", fetch: meta.fetch as never }),
      webPush: () => {}, clock: () => now, setAlarm: (t) => { alarmAt = t; }, random: () => 0,
    });
    await engine.staffRequest({ userId: "u1", role: "owner", name: "Owner" }, "PUT", "/settings",
      { profile: { businessName: "Demo Salon", timezone: "Asia/Dubai", instructions: "", alwaysHandoverTopics: [], languages: ["en", "ar"] } });
    const item = upsertItem(db, { kind: "service", name: "Haircut", priceMinor: 5000, currency: "AED", durationMin: 30 }, now);
    setHours(db, [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, openMin: 9 * 60, closeMin: 18 * 60 })));
    createStaff(db, { name: "Sara", itemIds: [item.id] });

    const deliver = async (payload: unknown) => {
      const { rawBody, signatureHeader } = meta.signedWebhook(payload);
      expect(await verifyWebhookSignature(rawBody, signatureHeader, "test-secret")).toBe(true);
      for (const parsed of parseWebhook(JSON.parse(rawBody))) await engine.ingestWhatsApp(parsed);
    };
    const runAlarms = async () => { for (let i = 0; i < 5 && alarmAt && alarmAt <= now + 10_000; i++) { now = Math.max(now, alarmAt); alarmAt = 0; await engine.alarm(); } };

    const first = meta.inboundText({ text: "Haircut tomorrow at 11 please", at: now });
    await deliver(first);
    await deliver(first); // Meta redelivery
    await runAlarms();

    expect(listBookings(db, { from: 0, to: now + 30 * 86_400_000 })).toHaveLength(0); // the model cannot book
    const buttons = meta.sent.map((s) => JSON.stringify(s.body)).find((b) => b.includes("booking:confirm:"));
    expect(buttons, "confirmation buttons were sent once").toBeTruthy();
    expect(meta.sent.filter((s) => JSON.stringify(s.body).includes("booking:confirm:"))).toHaveLength(1);
    const holdId = /booking:confirm:([A-Za-z0-9_]+)/.exec(buttons!)![1]!;

    const tap = meta.inboundButtonReply({ payloadId: `booking:confirm:${holdId}`, title: "Confirm", at: now });
    await deliver(tap);
    await deliver(tap); // double tap / redelivery
    await runAlarms();

    const booked = listBookings(db, { from: 0, to: now + 30 * 86_400_000 });
    expect(booked).toHaveLength(1);
    expect(booked[0]!.status).toBe("confirmed");
    expect(new Date(booked[0]!.startAt).toISOString()).toBe("2026-12-15T07:00:00.000Z"); // 11:00 Dubai
    expect(script).toHaveLength(0);
  });
});
