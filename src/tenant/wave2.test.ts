// Wave 2: tick jobs, visitor history, link codes, limits, usage, configure, and the fixes from the TODO list.
import { describe, expect, it } from "vitest";
import { createNodeDb } from "../../test/helpers/nodeDb";
import {
  LIMITS,
  type AgentRunner, type Db, type InboundMessage, type OutboundContent, type ParsedWebhook, type SkillPack,
  type SkillPackJobs, type StaffIdentity, type TickEffect, type TurnInput, type TurnResult, type WhatsAppSender,
} from "../shared/contracts";
import {
  IDLE_TICK_MS, LINK_CODE_TTL_MS, LINK_CONFIRM_TEXT, LINK_PREFILL, OPT_OUT_TEXT, TICK_MS, TenantEngine, estimateMicroUsd,
  sha256Hex, type TenantEvent,
} from "./engine";

const T0 = 1_800_000_000_000; // 2027-01-15T08:00:00Z
const HOUR = 3_600_000;
const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 1 };
const reply = (text: string, u = usage): TurnResult => ({ outcome: "reply", reply: { type: "text", text }, usage: u, reason: "ok" });
const owner: StaffIdentity = { userId: "u1", role: "owner", name: "Owner" };
const viewer: StaffIdentity = { userId: "u2", role: "viewer", name: "Viewer" };
const template = (name = "booking_reminder"): OutboundContent => ({ type: "template", name, language: "en", bodyParams: ["Tue 10:00"] });

/** A pack with its own table that has a contact_id column, like bookings. */
const bookingsPack: SkillPack = {
  name: "bk",
  migrations: [{ id: "bk_001", sql: [`CREATE TABLE IF NOT EXISTS bk_bookings (id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, at INTEGER)`] }],
  tools: [], promptFragment: "", execute: () => ({ content: "ok" }),
};

function harness(opts: { tick?: (ctx: { db: Db; now: number; timezone: string }) => TickEffect[] } = {}) {
  const db: Db = createNodeDb();
  let now = T0;
  let alarmAt: number | null = null;
  const events: { conversationId: string; event: TenantEvent }[] = [];
  const turns: TurnInput[] = [];
  const sends: { to: string; content: OutboundContent }[] = [];
  let agentImpl: (input: TurnInput) => Promise<TurnResult> = async () => reply("hello");
  const agent: AgentRunner = { runTurn: (i) => { turns.push(i); return agentImpl(i); } };
  const whatsapp: WhatsAppSender = {
    async send(to, content) { sends.push({ to: to.externalUserId, content }); return { ok: true, externalId: `wamid.out.${sends.length}` }; },
    async sendTyping() {},
  };
  let ticks = 0;
  const packs: SkillPack[] = [bookingsPack];
  if (opts.tick) {
    const tickPack: SkillPack & SkillPackJobs = {
      name: "tick", migrations: [], tools: [], promptFragment: "", execute: () => ({ content: "ok" }),
      onTick: (ctx) => { ticks++; return opts.tick!(ctx); },
    };
    packs.push(tickPack);
  }
  const engine = new TenantEngine({
    db, packs, agent, whatsapp, clock: () => now, setAlarm: (t) => { alarmAt = t; },
    webPush: (conversationId, event) => { events.push({ conversationId, event }); }, random: () => 0,
  });
  let n = 0;
  const wa = (text: string, extra: Partial<InboundMessage> = {}): InboundMessage => ({
    externalId: `wamid.in.${++n}`, channel: "whatsapp", externalUserId: "U1", phone: "97150000001", profileName: "Test",
    timestamp: now, kind: "text", text, ...extra,
  });
  const web = (text: string, visitor = "V1"): InboundMessage => ({
    externalId: `c${++n}`, channel: "web", externalUserId: visitor, timestamp: now, kind: "text", text,
  });
  const hook = (p: Partial<ParsedWebhook>): ParsedWebhook => ({ phoneNumberId: "PN1", messages: [], echoes: [], statuses: [], events: [], ...p });
  const q = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => db.exec<T>(sql, ...p);
  const h = {
    db, engine, events, turns, sends, wa, web, hook, q,
    ticks: () => ticks,
    now: () => now,
    advance: (ms: number) => { now += ms; },
    alarmAt: () => alarmAt,
    setAgent: (f: typeof agentImpl) => { agentImpl = f; },
    send: (...msgs: InboundMessage[]) => engine.ingestWhatsApp(hook({ messages: msgs })),
    async fire() { if (alarmAt !== null && alarmAt > now) now = alarmAt; alarmAt = null; await engine.alarm(); },
    /** Fire alarms until no turn is pending or running. */
    async settle() {
      for (let i = 0; i < 10 && q(`SELECT 1 FROM turns WHERE status IN ('pending','running')`).length; i++) await h.fire();
    },
    /** One customer WhatsApp message, answered (or blocked) before returning. */
    async ask(text: string, extra: Partial<InboundMessage> = {}) { await h.send(wa(text, extra)); await h.settle(); h.advance(1000); },
    contactOf: (channel: string, id: string) =>
      q<{ contact_id: string }>(`SELECT contact_id FROM contact_identities WHERE channel = ? AND external_user_id = ?`, channel, id)[0]?.contact_id,
    convOf: (channel: string) => q<{ id: string; contact_id: string; mode: string; needs_person: number; needs_reason: string | null }>(
      `SELECT * FROM conversations WHERE channel = ? ORDER BY created_at, rowid`, channel),
    notes: (conversationId: string) => q<{ text: string }>(`SELECT text FROM messages WHERE conversation_id = ? AND author = 'system'`, conversationId).map((r) => r.text),
  };
  return h;
}

describe("tick jobs", () => {
  it("a reminder effect is delivered once across repeated ticks", async () => {
    let effects: TickEffect[] = [];
    const h = harness({ tick: () => effects });
    await h.ask("hi");
    const contactId = h.contactOf("whatsapp", "U1")!;
    effects = [{ contactId, conversationId: null, content: template(), dedupeKey: "booking:reminder:b1" }];
    const before = h.sends.length;
    for (let i = 0; i < 5; i++) await h.fire();
    expect(h.ticks()).toBeGreaterThanOrEqual(5);
    expect(h.sends.slice(before).map((s) => s.content)).toEqual([template()]);
    expect(h.q(`SELECT dedupe_key, outcome FROM sent_effects`)).toEqual([{ dedupe_key: "booking:reminder:b1", outcome: "queued" }]);
    expect(h.q(`SELECT * FROM outbox WHERE content LIKE '%booking_reminder%'`)).toHaveLength(1);
    // a new engine over the same database (eviction) does not send it again
    const again = new TenantEngine({
      db: h.db, packs: [{ name: "tick", migrations: [], tools: [], promptFragment: "", execute: () => ({ content: "ok" }), onTick: () => effects } as SkillPack & SkillPackJobs],
      agent: { runTurn: async () => reply("x") }, whatsapp: { send: async (to, content) => { h.sends.push({ to: to.externalUserId, content }); return { ok: true, externalId: "w" }; }, sendTyping: async () => {} },
      clock: () => h.now(), setAlarm: () => {}, webPush: () => {},
    });
    await again.alarm();
    expect(h.sends.slice(before)).toHaveLength(1);
  });

  it("outside the 24-hour window only templates go out; other content is dropped and recorded", async () => {
    let effects: TickEffect[] = [];
    const h = harness({ tick: () => effects });
    await h.ask("hi");
    const contactId = h.contactOf("whatsapp", "U1")!;
    const conversationId = h.convOf("whatsapp")[0]!.id;
    // inside the window free text is fine
    effects = [{ contactId, conversationId, content: { type: "text", text: "Your hold expired." }, dedupeKey: "hold:1" }];
    await h.fire();
    expect(h.sends.at(-1)!.content).toEqual({ type: "text", text: "Your hold expired." });
    h.advance(25 * HOUR);
    const before = h.sends.length;
    effects = [
      { contactId, conversationId, content: { type: "text", text: "See you tomorrow!" }, dedupeKey: "free:1" },
      { contactId, conversationId, content: template(), dedupeKey: "tpl:1" },
    ];
    await h.fire(); await h.fire();
    expect(h.sends.slice(before).map((s) => s.content.type)).toEqual(["template"]);
    expect(h.q(`SELECT dedupe_key, outcome FROM sent_effects ORDER BY dedupe_key`)).toEqual([
      { dedupe_key: "free:1", outcome: "dropped_outside_window" }, { dedupe_key: "hold:1", outcome: "queued" }, { dedupe_key: "tpl:1", outcome: "queued" },
    ]);
    expect(h.q(`SELECT 1 FROM turn_events WHERE kind = 'tick_dropped_outside_window'`)).toHaveLength(1);
    expect(h.q(`SELECT 1 FROM messages WHERE text LIKE '%See you tomorrow%'`)).toHaveLength(0);
  });

  it("never sends to a suppressed contact, to another contact's conversation, or a template to a web-only contact", async () => {
    let effects: TickEffect[] = [];
    const h = harness({ tick: () => effects });
    await h.ask("hi");
    await h.engine.ingestWeb(h.web("hello from the web")); await h.settle();
    const waContact = h.contactOf("whatsapp", "U1")!;
    const webContact = h.contactOf("web", "V1")!;
    const webConv = h.convOf("web")[0]!.id;
    effects = [
      { contactId: waContact, conversationId: webConv, content: template(), dedupeKey: "mismatch" },
      { contactId: webContact, conversationId: null, content: template(), dedupeKey: "web-template" },
    ];
    await h.fire();
    await h.send(h.wa("stop")); // one confirmation goes out, then nothing
    const before = h.sends.length;
    effects = [{ contactId: waContact, conversationId: null, content: template(), dedupeKey: "after-stop" }];
    await h.fire(); await h.fire();
    expect(h.sends).toHaveLength(before);
    expect(Object.fromEntries(h.q<{ dedupe_key: string; outcome: string }>(`SELECT dedupe_key, outcome FROM sent_effects`).map((r) => [r.dedupe_key, r.outcome]))).toEqual({
      mismatch: "dropped_contact_mismatch", "web-template": "dropped_no_whatsapp", "after-stop": "dropped_suppressed",
    });
  });

  it("heartbeat: 60 s while the tenant was active in the last 48 h, then 15 min; none without a tick pack", async () => {
    const h = harness({ tick: () => [] });
    await h.ask("hi");
    await h.fire();
    expect(h.alarmAt()).toBe(h.now() + TICK_MS);
    const n = h.ticks();
    await h.fire();
    expect(h.ticks()).toBe(n + 1);
    h.advance(49 * HOUR);
    await h.fire();
    expect(h.alarmAt()).toBe(h.now() + IDLE_TICK_MS);
    // a throwing pack does not stop the alarm from being re-armed
    const bad = harness({ tick: () => { throw new Error("boom"); } });
    await bad.ask("hi");
    expect(bad.sends).toHaveLength(1);
    expect(bad.alarmAt()).not.toBeNull();
    const plain = harness();
    await plain.ask("hi");
    expect(plain.alarmAt()).toBeNull();
  });
});

describe("visitorMessages", () => {
  it("returns only that web conversation's customer, agent and staff messages, with buttons and rows", async () => {
    const h = harness();
    const buttons: OutboundContent = { type: "buttons", text: "Confirm Tue 10:00?", buttons: [{ id: "bk:yes", title: "Confirm" }, { id: "bk:no", title: "Cancel" }] };
    const list: OutboundContent = { type: "list", text: "Pick a time", buttonLabel: "Times", rows: [{ id: "bk:t1", title: "10:00", description: "Tue" }, { id: "bk:t2", title: "11:00" }] };
    h.setAgent(async () => ({ outcome: "reply", reply: buttons, usage, reason: "ok" }));
    const { conversationId: a } = await h.engine.ingestWeb(h.web("book me in", "V1")); await h.settle();
    h.setAgent(async () => ({ outcome: "handover", handover: { reasonCode: "customer_asked" }, usage, reason: "ok" }));
    h.advance(5000);
    await h.engine.ingestWeb(h.web("a person please", "V1")); await h.settle();
    await h.engine.staffRequest(owner, "POST", `/conversations/${a}/messages`, { text: "Hi, Sara here." });
    h.setAgent(async () => ({ outcome: "reply", reply: list, usage, reason: "ok" }));
    const { conversationId: b } = await h.engine.ingestWeb(h.web("secret from another visitor", "V2")); await h.settle();
    await h.ask("whatsapp secret");

    const { messages } = await h.engine.visitorMessages(a);
    expect(messages.map((m) => [m.author, m.kind, m.text])).toEqual([
      ["customer", "text", "book me in"],
      ["agent", "buttons", "Confirm Tue 10:00?"],
      ["customer", "text", "a person please"],
      ["agent", "text", "Thank you. A member of our team will reply here shortly."],
      ["staff", "text", "Hi, Sara here."],
    ]);
    expect(messages[1]!.buttons).toEqual([{ id: "bk:yes", title: "Confirm" }, { id: "bk:no", title: "Cancel" }]);
    expect(h.notes(a).length).toBeGreaterThan(0); // the handover note exists but is not shown
    expect(JSON.stringify(messages)).not.toMatch(/secret|Handed over/);
    const other = (await h.engine.visitorMessages(b)).messages;
    expect(other.map((m) => m.kind)).toEqual(["text", "list"]);
    expect(other[1]!.rows).toEqual([{ id: "bk:t1", title: "10:00", description: "Tue" }, { id: "bk:t2", title: "11:00" }]);
    // paging
    expect((await h.engine.visitorMessages(a, messages[2]!.id)).messages.map((m) => m.id)).toEqual(messages.slice(3).map((m) => m.id));
    // a cursor from another conversation never widens the result
    expect((await h.engine.visitorMessages(a, other[0]!.id)).messages.map((m) => m.id)).toEqual(messages.map((m) => m.id));
    // WhatsApp and unknown conversations are not readable through the widget
    expect(await h.engine.visitorMessages(h.convOf("whatsapp")[0]!.id)).toEqual({ messages: [] });
    expect(await h.engine.visitorMessages("cv_nope")).toEqual({ messages: [] });
  });
});

describe("link codes", () => {
  async function linked() {
    const h = harness();
    const { conversationId: webConv } = await h.engine.ingestWeb(h.web("can I book?", "V1")); await h.settle();
    const { conversationId: otherWeb } = await h.engine.ingestWeb(h.web("me too", "V2")); await h.settle();
    const webContact = h.contactOf("web", "V1")!;
    h.db.exec(`INSERT INTO bk_bookings (id, contact_id, at) VALUES ('b1', ?, ?)`, webContact, T0);
    return { h, webConv, otherWeb, webContact };
  }

  it("is 8 characters, stored hashed, and links the web visitor to the WhatsApp contact without an agent turn", async () => {
    const { h, webConv, otherWeb, webContact } = await linked();
    const { code } = await h.engine.createLinkCode(webConv);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(h.q(`SELECT code_hash, conversation_id, expires_at FROM link_codes`)).toEqual([
      { code_hash: await sha256Hex(code), conversation_id: webConv, expires_at: h.now() + LINK_CODE_TTL_MS }]);
    expect(JSON.stringify(h.q(`SELECT * FROM link_codes`))).not.toContain(code);
    expect(h.turns.at(-1)!.toolContext.contactVerified).toBe(false);

    const turnsBefore = h.turns.length;
    await h.send(h.wa(`${LINK_PREFILL} ${code.toLowerCase()}`));
    await h.settle();
    expect(h.turns).toHaveLength(turnsBefore); // not a question for the agent
    expect(h.sends.map((s) => s.content)).toEqual([{ type: "text", text: LINK_CONFIRM_TEXT }]);
    const waContact = h.contactOf("whatsapp", "U1")!;
    // the web identity and conversation now belong to the verified WhatsApp contact; the old row is gone
    expect(h.contactOf("web", "V1")).toBe(waContact);
    expect(h.q(`SELECT contact_id FROM conversations WHERE id = ?`, webConv)).toEqual([{ contact_id: waContact }]);
    expect(h.q(`SELECT verified FROM contacts WHERE id = ?`, waContact)).toEqual([{ verified: 1 }]);
    expect(h.q(`SELECT 1 FROM contacts WHERE id = ?`, webContact)).toHaveLength(0);
    // rows in any table with a contact_id column follow the merge
    expect(h.q(`SELECT contact_id FROM bk_bookings`)).toEqual([{ contact_id: waContact }]);
    expect(h.notes(webConv).join(" ")).toMatch(/linked/i);
    expect(h.notes(h.convOf("whatsapp")[0]!.id).join(" ")).toMatch(/linked/i);
    expect(h.events.some((e) => e.conversationId === webConv && e.event.type === "linked" && e.event.audience === "all")).toBe(true);
    // the other visitor is untouched
    expect(h.q(`SELECT verified FROM contacts WHERE id = ?`, h.contactOf("web", "V2"))).toEqual([{ verified: 0 }]);
    expect(h.q(`SELECT contact_id FROM conversations WHERE id = ?`, otherWeb)).toEqual([{ contact_id: h.contactOf("web", "V2") }]);
    // the visitor's next web turn is verified
    h.advance(5000);
    await h.engine.ingestWeb(h.web("show my bookings", "V1")); await h.settle();
    expect(h.turns.at(-1)!.toolContext).toMatchObject({ contactVerified: true, contactId: waContact, conversationId: webConv, channel: "web" });
    // the code never reaches the model as a question, even later
    expect(JSON.stringify(h.turns.map((t) => t.burst))).not.toContain(code);
  });

  it("is single use: the second message with the same code is ordinary text", async () => {
    const { h, webConv } = await linked();
    const { code } = await h.engine.createLinkCode(webConv);
    await h.send(h.wa(code)); await h.settle();
    const turnsBefore = h.turns.length;
    h.advance(5000);
    await h.send(h.wa(code, { externalUserId: "U2", phone: "97150000002" })); await h.settle();
    expect(h.turns).toHaveLength(turnsBefore + 1);
    expect(h.turns.at(-1)!.burst.map((b) => b.text)).toEqual([code]);
    expect(h.contactOf("web", "V1")).toBe(h.contactOf("whatsapp", "U1"));
    expect(h.sends.filter((s) => s.content.type === "text" && s.content.text === LINK_CONFIRM_TEXT)).toHaveLength(1);
  });

  it("an expired or wrong code is ordinary text and links nothing", async () => {
    const { h, webConv, webContact } = await linked();
    const { code } = await h.engine.createLinkCode(webConv);
    await h.send(h.wa("ABCDEFGH")); await h.settle(); // right shape, wrong code
    expect(h.turns.at(-1)!.burst.map((b) => b.text)).toEqual(["ABCDEFGH"]);
    h.advance(LINK_CODE_TTL_MS + 1);
    await h.send(h.wa(code)); await h.settle();
    expect(h.turns.at(-1)!.burst.map((b) => b.text)).toEqual([code]);
    expect(h.contactOf("web", "V1")).toBe(webContact);
    expect(h.q(`SELECT verified FROM contacts WHERE id = ?`, webContact)).toEqual([{ verified: 0 }]);
    expect(h.q(`SELECT used_at FROM link_codes`)).toEqual([{ used_at: null }]);
    expect(h.sends.some((s) => s.content.type === "text" && s.content.text === LINK_CONFIRM_TEXT)).toBe(false);
  });

  it("wrong conversation: only web conversations get codes, a code links only its own conversation, a new code replaces the old", async () => {
    const { h, webConv, otherWeb } = await linked();
    await h.ask("hi");
    await expect(h.engine.createLinkCode(h.convOf("whatsapp")[0]!.id)).rejects.toThrow();
    await expect(h.engine.createLinkCode("cv_nope")).rejects.toThrow();
    const first = (await h.engine.createLinkCode(webConv)).code;
    const second = (await h.engine.createLinkCode(webConv)).code;
    expect(h.q(`SELECT 1 FROM link_codes`)).toHaveLength(1);
    await h.ask(first); // replaced: ordinary text
    expect(h.contactOf("web", "V1")).not.toBe(h.contactOf("whatsapp", "U1"));
    await h.ask(second);
    expect(h.contactOf("web", "V1")).toBe(h.contactOf("whatsapp", "U1"));
    expect(h.contactOf("web", "V2")).not.toBe(h.contactOf("whatsapp", "U1"));
    expect(h.q(`SELECT contact_id FROM conversations WHERE id = ?`, otherWeb)).toEqual([{ contact_id: h.contactOf("web", "V2") }]);
  });

  it("staff route returns the code and a wa.me link when the number is configured", async () => {
    const { h, webConv } = await linked();
    await h.ask("hi");
    const r1 = await h.engine.staffRequest(owner, "POST", `/conversations/${webConv}/link-code`, null);
    expect(r1.status).toBe(201);
    expect((r1.body as { url?: string }).url).toBeUndefined();
    await h.engine.configure({ whatsappNumber: "+971 50 000 0009" });
    const r2 = await h.engine.staffRequest(owner, "POST", `/conversations/${webConv}/link-code`, null);
    const body = r2.body as { code: string; url: string; expiresAt: number };
    expect(body.url).toBe(`https://wa.me/971500000009?text=${encodeURIComponent(`${LINK_PREFILL} ${body.code}`)}`);
    expect(body.expiresAt).toBe(h.now() + LINK_CODE_TTL_MS);
    expect((await h.engine.staffRequest(viewer, "POST", `/conversations/${webConv}/link-code`, null)).status).toBe(403);
    expect((await h.engine.staffRequest(owner, "POST", `/conversations/${h.convOf("whatsapp")[0]!.id}/link-code`, null)).status).toBe(400);
    expect((await h.engine.staffRequest(owner, "POST", `/conversations/cv_nope/link-code`, null)).status).toBe(404);
  });
});

describe("limits and usage", () => {
  it("the monthly reply cap stops turns, flags the conversation once and raises one tenant event", async () => {
    const h = harness();
    await h.engine.configure({ limits: { repliesPerMonth: 2, perContactRepliesPerDay: 100, dailyLlmUsdCap: 100 } });
    await h.ask("one"); await h.ask("two");
    expect(h.sends).toHaveLength(2);
    await h.ask("three"); await h.ask("four");
    expect(h.turns).toHaveLength(2);
    expect(h.sends).toHaveLength(2);
    const c = h.convOf("whatsapp")[0]!;
    expect([c.needs_person, c.needs_reason, c.mode]).toEqual([1, "limit", "agent"]);
    expect(h.events.filter((e) => e.event.type === "needs_person" && e.event.reason === "limit")).toHaveLength(1);
    expect(h.q(`SELECT kind, detail FROM tenant_events`)).toEqual([{ kind: "limit_reached", detail: JSON.stringify({ limit: "replies_per_month", period: "2027-01" }) }]);
    expect(h.q(`SELECT status FROM turns ORDER BY rowid`).map((r) => r.status)).toEqual(["done", "done", "discarded", "discarded"]);
    // next month the counter starts again
    h.advance(20 * 24 * HOUR);
    await h.ask("five");
    expect(h.sends).toHaveLength(3);
  });

  it("the per-contact daily cap stops only that contact, until the next UTC day", async () => {
    const h = harness();
    await h.engine.configure({ limits: { repliesPerMonth: 1000, perContactRepliesPerDay: 1, dailyLlmUsdCap: 100 } });
    await h.ask("one"); await h.ask("two");
    expect(h.sends).toHaveLength(1);
    await h.ask("hello", { externalUserId: "U2", phone: "97150000002" });
    expect(h.sends.map((s) => s.to)).toEqual(["U1", "U2"]);
    expect(h.q(`SELECT 1 FROM tenant_events`)).toHaveLength(0);
    h.advance(24 * HOUR);
    await h.ask("three");
    expect(h.sends.map((s) => s.to)).toEqual(["U1", "U2", "U1"]);
    // yesterday's per-contact counters are pruned
    expect(h.q(`SELECT key FROM usage WHERE key LIKE 'contact_day:2027-01-15:%'`)).toHaveLength(0);
  });

  it("records token usage and estimated spend, and the daily spend cap stops turns for the rest of the UTC day", async () => {
    const h = harness();
    const big = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 2 }; // $0.10 a turn
    h.setAgent(async () => reply("ok", big));
    await h.engine.configure({ limits: { repliesPerMonth: 1000, perContactRepliesPerDay: 1000, dailyLlmUsdCap: 0.15 } });
    await h.ask("one"); await h.ask("two"); await h.ask("three");
    expect(h.turns).toHaveLength(2);
    expect(h.convOf("whatsapp")[0]!.needs_reason).toBe("limit");
    const snap = await h.engine.usageSnapshot();
    expect(snap.month).toBe("2027-01");
    expect(snap.usage).toMatchObject({ input_tokens: 2_000_000, model_calls: 4, replies: 2, replies_whatsapp: 2, llm_micro_usd: 200_000 });
    expect(Object.keys(snap.usage).some((k) => k.includes(":"))).toBe(false); // no per-contact or per-day keys leave the tenant
    const u = await h.engine.staffRequest(owner, "GET", "/usage", null);
    expect(u.body).toMatchObject({ month: "2027-01", estimatedLlmUsd: 0.2, limits: { dailyLlmUsdCap: 0.15 } });
    expect(h.q(`SELECT detail FROM tenant_events WHERE kind = 'limit_reached'`)).toEqual([{ detail: JSON.stringify({ limit: "daily_llm_usd", period: "2027-01-15" }) }]);
    h.advance(24 * HOUR);
    await h.ask("four");
    expect(h.turns).toHaveLength(3);
  });

  it("prices: $0.10 in, $0.50 out per million, cache read 0.1x, cache write 1.25x", () => {
    expect(estimateMicroUsd({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(100_000);
    expect(estimateMicroUsd({ inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(500_000);
    expect(estimateMicroUsd({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 })).toBe(10_000);
    expect(estimateMicroUsd({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 })).toBe(125_000);
    expect(estimateMicroUsd({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBe(4);
  });

  it("configure merges the profile and writes limits, number and auto replies; staff cannot write limits", async () => {
    const h = harness();
    await h.engine.configure({ profile: { businessName: "Shop", timezone: "Asia/Dubai" } });
    await h.engine.configure({ profile: { instructions: "Be brief." }, limits: { repliesPerMonth: 5, perContactRepliesPerDay: 3, dailyLlmUsdCap: 1 }, whatsappNumber: "+971 50 1", autoReplies: ["Hello!"] });
    expect(h.engine.getSetting("profile", {})).toEqual({ businessName: "Shop", timezone: "Asia/Dubai", instructions: "Be brief." });
    expect(h.engine.getSetting("whatsappNumber", "")).toBe("971501");
    expect(h.engine.getSetting("autoReplies", [])).toEqual(["Hello!"]);
    expect((await h.engine.staffRequest(owner, "PUT", "/settings", { limits: { repliesPerMonth: 1e9 }, handoverText: "x" })).status).toBe(200);
    expect(h.engine.getSetting("limits", null)).toEqual({ repliesPerMonth: 5, perContactRepliesPerDay: 3, dailyLlmUsdCap: 1 });
    expect(h.engine.getSetting("handoverText", "")).toBe("x");
    await h.ask("hi");
    expect(h.turns[0]!.profile).toMatchObject({ businessName: "Shop", timezone: "Asia/Dubai", instructions: "Be brief.", languages: ["en"] });
  });
});

describe("fixes", () => {
  it("mode back to agent answers the pending question", async () => {
    const h = harness();
    await h.ask("hi");
    const id = h.convOf("whatsapp")[0]!.id;
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "human" });
    h.advance(60_000);
    await h.send(h.wa("are you open on Friday?"));
    expect(h.q(`SELECT 1 FROM turns WHERE status = 'pending'`)).toHaveLength(0);
    h.advance(60_000);
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "agent" });
    expect(h.q(`SELECT 1 FROM turns WHERE status = 'pending'`)).toHaveLength(1);
    expect(h.alarmAt()).toBe(h.now() + LIMITS.debounceMs.whatsapp);
    await h.settle();
    expect(h.turns.at(-1)!.burst.map((b) => b.text)).toEqual(["are you open on Friday?"]);
    expect(h.sends).toHaveLength(2);
  });

  it("mode back to agent does not answer a stale or already answered message", async () => {
    const h = harness();
    await h.ask("hi");
    const id = h.convOf("whatsapp")[0]!.id;
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "human" });
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "agent" });
    expect(h.q(`SELECT 1 FROM turns WHERE status = 'pending'`)).toHaveLength(0); // "hi" was answered
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "paused" });
    await h.send(h.wa("old question"));
    h.advance(LIMITS.staleInboundMs + 1);
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "agent" });
    expect(h.q(`SELECT 1 FROM turns WHERE status = 'pending'`)).toHaveLength(0);
    // answered by a person in between: nothing to do either
    await h.send(h.wa("new question"));
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/messages`, { text: "Yes." });
    await h.engine.staffRequest(owner, "POST", `/conversations/${id}/mode`, { mode: "agent" });
    expect(h.q(`SELECT 1 FROM turns WHERE status = 'pending'`)).toHaveLength(0);
  });

  it("user_changed_id merges the two contacts when the new id already exists and carries an opt-out over", async () => {
    const h = harness();
    await h.ask("hi");
    await h.ask("hello", { externalUserId: "U9", phone: "97150000009" });
    const oldContact = h.contactOf("whatsapp", "U1")!;
    const newContact = h.contactOf("whatsapp", "U9")!;
    h.db.exec(`INSERT INTO bk_bookings (id, contact_id, at) VALUES ('b1', ?, ?)`, oldContact, T0);
    await h.send(h.wa("stop"));
    await h.engine.ingestWhatsApp(h.hook({ events: [{ type: "user_changed_id", oldExternalUserId: "U1", newExternalUserId: "U9" }] }));
    expect(h.q(`SELECT id FROM contacts`)).toEqual([{ id: newContact }]);
    expect(h.q(`SELECT external_user_id, contact_id FROM contact_identities`)).toEqual([{ external_user_id: "U9", contact_id: newContact }]);
    expect(h.q(`SELECT DISTINCT contact_id FROM conversations`)).toEqual([{ contact_id: newContact }]);
    expect(h.q(`SELECT contact_id FROM bk_bookings`)).toEqual([{ contact_id: newContact }]);
    expect(h.q(`SELECT hash FROM suppression ORDER BY hash`).map((r) => r.hash)).toEqual([await sha256Hex("U1"), await sha256Hex("U9")].sort());
    // the simple case still re-points the identity
    await h.engine.ingestWhatsApp(h.hook({ events: [{ type: "user_changed_id", oldExternalUserId: "U9", newExternalUserId: "U10" }] }));
    expect(h.contactOf("whatsapp", "U10")).toBe(newContact);
  });

  it("an opt-out gets one fixed confirmation and nothing after it", async () => {
    const h = harness();
    await h.ask("hi");
    await h.send(h.wa("STOP"));
    expect(h.sends.map((s) => s.content)).toEqual([{ type: "text", text: "hello" }, { type: "text", text: OPT_OUT_TEXT }]);
    await h.send(h.wa("stop")); await h.send(h.wa("Unsubscribe"));
    await h.settle();
    expect(h.sends).toHaveLength(2);
    expect(h.turns).toHaveLength(1);
    // a stop word redelivered a day later gets no confirmation (outside the window)
    const late = harness();
    await late.send(late.wa("stop", { timestamp: T0 - 25 * HOUR }));
    expect(late.sends).toHaveLength(0);
    expect(late.q(`SELECT 1 FROM suppression`)).toHaveLength(1);
  });

  it("account_update and template_category_update are stored and pushed to staff without content; GET /events lists them", async () => {
    const h = harness();
    await h.engine.ingestWhatsApp(h.hook({ events: [
      { type: "account_update", event: "PARTNER_REMOVED" },
      { type: "template_category_update", templateName: "booking_reminder", newCategory: "MARKETING" },
    ] }));
    const pushed = h.events.filter((e) => e.event.type === "tenant_event").map((e) => e.event);
    expect(pushed.map((e) => [e.audience, e.kind])).toEqual([["staff", "account_update"], ["staff", "template_category_update"]]);
    expect(JSON.stringify(pushed)).not.toMatch(/PARTNER_REMOVED|booking_reminder|MARKETING/);
    const r = await h.engine.staffRequest(viewer, "GET", "/events", null);
    expect(r.status).toBe(200);
    expect((r.body as { events: { kind: string; detail: unknown }[] }).events.map((e) => [e.kind, e.detail])).toEqual([
      ["template_category_update", { templateName: "booking_reminder", newCategory: "MARKETING" }],
      ["account_update", { event: "PARTNER_REMOVED" }],
    ]);
    const first = (r.body as { events: { id: number }[] }).events.at(-1)!.id;
    expect(((await h.engine.staffRequest(owner, "GET", `/events?after_id=${first}`, null)).body as { events: unknown[] }).events).toHaveLength(1);
  });
});
