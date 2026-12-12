import { describe, expect, it } from "vitest";
import { createNodeDb } from "../../test/helpers/nodeDb";
import {
  LIMITS,
  type AgentRunner, type Db, type InboundMessage, type OutboundContent, type ParsedWebhook, type SendResult,
  type SkillPack, type StaffIdentity, type ToolJournal, type TurnInput, type TurnResult, type WhatsAppSender,
} from "../shared/contracts";
import { OPT_OUT_TEXT, TenantEngine, sha256Hex, type TenantEvent } from "./engine";
import { runMigrations } from "./schema";

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 1 };
const reply = (text: string): TurnResult => ({ outcome: "reply", reply: { type: "text", text }, usage, reason: "ok" });
const T0 = 1_800_000_000_000;

const fakePack: SkillPack = {
  name: "fake",
  migrations: [{ id: "fake_001", sql: [`CREATE TABLE IF NOT EXISTS fake_taps (payload TEXT, key TEXT)`] }],
  tools: [], promptFragment: "",
  execute: () => ({ content: "ok" }),
  onButton(payloadId, ctx) {
    ctx.db.exec(`INSERT INTO fake_taps (payload, key) VALUES (?, ?)`, payloadId, ctx.idempotencyKey);
    return { reply: { type: "text", text: "Booked." }, historyNote: "Customer confirmed.", continueWithAgent: payloadId.endsWith(":more") };
  },
};

function harness(opts: { circuitOpen?: () => boolean } = {}) {
  const db: Db = createNodeDb();
  let now = T0;
  let alarmAt: number | null = null;
  const events: { conversationId: string; event: TenantEvent }[] = [];
  const turns: TurnInput[] = [];
  const sends: { to: string; content: OutboundContent; outboxId: string }[] = [];
  const sendResults: SendResult[] = [];
  let agentImpl: (input: TurnInput, journal: ToolJournal) => Promise<TurnResult> = async () => reply("hello");
  const agent: AgentRunner = { runTurn: (i, j) => { turns.push(i); return agentImpl(i, j); } };
  const whatsapp: WhatsAppSender = {
    async send(to, content, o) {
      sends.push({ to: to.externalUserId, content, outboxId: o.outboxId });
      return sendResults.shift() ?? { ok: true, externalId: `wamid.out.${sends.length}` };
    },
    async sendTyping() {},
  };
  const engine = new TenantEngine({
    db, packs: [fakePack], agent, whatsapp, clock: () => now, setAlarm: (t) => { alarmAt = t; },
    webPush: (conversationId, event) => { events.push({ conversationId, event }); }, random: () => 0,
    ...(opts.circuitOpen ? { circuitOpen: opts.circuitOpen } : {}),
  });
  let n = 0;
  const wa = (text: string, extra: Partial<InboundMessage> = {}): InboundMessage => ({
    externalId: `wamid.in.${++n}`, channel: "whatsapp", externalUserId: "U1", phone: "97150000001", profileName: "Test",
    timestamp: now, kind: "text", text, ...extra,
  });
  const hook = (p: Partial<ParsedWebhook>): ParsedWebhook => ({ phoneNumberId: "PN1", messages: [], echoes: [], statuses: [], events: [], ...p });
  return {
    db, engine, events, turns, sends, sendResults, wa, hook,
    now: () => now,
    advance: (ms: number) => { now += ms; },
    alarmAt: () => alarmAt,
    setAgent: (f: typeof agentImpl) => { agentImpl = f; },
    send: (...msgs: InboundMessage[]) => engine.ingestWhatsApp(hook({ messages: msgs })),
    /** Jump to the scheduled alarm time and fire it. */
    async fire() { if (alarmAt !== null && alarmAt > now) now = alarmAt; alarmAt = null; await engine.alarm(); },
    q: <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => db.exec<T>(sql, ...p),
    conv: () => db.exec<{ id: string; mode: string; needs_person: number; needs_reason: string | null; referral: string | null }>(`SELECT * FROM conversations`)[0]!,
  };
}
const deferred = <T>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const owner: StaffIdentity = { userId: "u1", role: "owner", name: "Owner" };
const viewer: StaffIdentity = { userId: "u2", role: "viewer", name: "Viewer" };

describe("schema", () => {
  it("applies each migration once", () => {
    const db = createNodeDb();
    runMigrations(db, fakePack.migrations);
    runMigrations(db, fakePack.migrations);
    expect(db.exec(`SELECT id FROM schema_migrations ORDER BY id`).map((r) => r.id)).toEqual(["core_001", "fake_001"]);
  });
});

describe("ingest", () => {
  it("duplicate webhook stores one message and one turn", async () => {
    const h = harness();
    const m = h.wa("hi", { referral: { ctwaClid: "c1" } });
    await h.send(m);
    await h.send(m);
    expect(h.q(`SELECT * FROM messages`)).toHaveLength(1);
    expect(h.q(`SELECT * FROM turns`)).toHaveLength(1);
    expect(h.q(`SELECT verified FROM contacts`)).toEqual([{ verified: 1 }]);
    expect(JSON.parse(h.conv().referral!)).toEqual({ ctwaClid: "c1" });
    expect(h.alarmAt()).toBe(T0 + LIMITS.debounceMs.whatsapp);
  });

  it("three quick messages make one turn with a three-message burst and one reply", async () => {
    const h = harness();
    await h.send(h.wa("one")); h.advance(500);
    await h.send(h.wa("two")); h.advance(500);
    await h.send(h.wa("three"));
    expect(h.q(`SELECT * FROM turns`)).toHaveLength(1);
    await h.fire();
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0]!.burst.map((b) => b.text)).toEqual(["one", "two", "three"]);
    expect(h.turns[0]!.history).toEqual([]);
    expect(h.turns[0]!.toolContext.contactVerified).toBe(true);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]!.content).toEqual({ type: "text", text: "hello" });
    expect(h.q(`SELECT status FROM turns`)).toEqual([{ status: "done" }]);
    expect(h.q(`SELECT status, external_id FROM outbox`)).toEqual([{ status: "sent", external_id: "wamid.out.1" }]);
    // the next turn sees the earlier exchange as history, not as burst
    h.advance(5000);
    await h.send(h.wa("four"));
    await h.fire();
    expect(h.turns[1]!.burst.map((b) => b.text)).toEqual(["four"]);
    expect(h.turns[1]!.history.map((x) => x.role)).toEqual(["customer", "customer", "customer", "agent"]);
  });

  it("debounce is capped from the first message", async () => {
    const h = harness();
    for (let i = 0; i < 9; i++) { await h.send(h.wa(`m${i}`)); h.advance(1500); }
    const due = h.q<{ due_at: number }>(`SELECT due_at FROM turns`)[0]!.due_at;
    expect(due).toBe(T0 + LIMITS.debounceCapMs.whatsapp);
  });

  it("web visitors are unverified and get replies through webPush", async () => {
    const h = harness();
    const r = await h.engine.ingestWeb({ externalId: "c1", channel: "web", externalUserId: "V1", timestamp: h.now(), kind: "text", text: "hi" });
    const again = await h.engine.ingestWeb({ externalId: "c1", channel: "web", externalUserId: "V1", timestamp: h.now(), kind: "text", text: "hi" });
    expect(again.conversationId).toBe(r.conversationId);
    expect(h.alarmAt()).toBe(T0 + LIMITS.debounceMs.web);
    await h.fire();
    expect(h.turns[0]!.toolContext.contactVerified).toBe(false);
    expect(h.turns[0]!.burst[0]!.externalId).toBe("c1");
    expect(h.sends).toHaveLength(0);
    const pushed = h.events.filter((e) => e.event.audience === "all");
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.conversationId).toBe(r.conversationId);
    expect(h.q(`SELECT status FROM outbox`)).toEqual([{ status: "sent" }]);
  });

  it("stale inbound is stored, flagged and not answered", async () => {
    const h = harness();
    await h.send(h.wa("old question", { timestamp: h.now() - LIMITS.staleInboundMs - 1000 }));
    expect(h.q(`SELECT * FROM messages`)).toHaveLength(1);
    expect(h.q(`SELECT * FROM turns`)).toHaveLength(0);
    expect(h.conv().needs_person).toBe(1);
    expect(h.conv().needs_reason).toBe("stale_inbound");
  });

  it("button payload is routed to the pack without the model", async () => {
    const h = harness();
    await h.send(h.wa("", { kind: "button", payloadId: "fake:confirm:1", text: "Confirm" }));
    expect(h.q(`SELECT payload FROM fake_taps`)).toEqual([{ payload: "fake:confirm:1" }]);
    expect(h.q(`SELECT * FROM turns`)).toHaveLength(0);
    expect(h.sends.map((s) => s.content)).toEqual([{ type: "text", text: "Booked." }]);
    expect(h.q(`SELECT author, text FROM messages ORDER BY seq`).map((m) => m.author)).toEqual(["customer", "agent", "system"]);
    // continueWithAgent schedules a turn whose burst is the tap and whose history has the note
    h.advance(1000);
    await h.send(h.wa("", { kind: "button", payloadId: "fake:x:more", text: "More" }));
    await h.fire();
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0]!.burst.map((b) => b.payloadId)).toEqual(["fake:x:more"]);
    expect(h.turns[0]!.history.at(-1)).toMatchObject({ role: "note", text: "Customer confirmed." });
    // unknown prefix goes to the agent
    h.advance(5000);
    await h.send(h.wa("", { kind: "button", payloadId: "other:1" }));
    expect(h.q(`SELECT * FROM turns WHERE status = 'pending'`)).toHaveLength(1);
  });

  it("opt-out stores a hash and suppresses sends until the customer writes again", async () => {
    const h = harness();
    await h.send(h.wa("hi")); await h.fire();
    expect(h.sends).toHaveLength(1);
    h.advance(1000);
    await h.send(h.wa(" STOP. "));
    expect(h.q(`SELECT hash FROM suppression`)).toEqual([{ hash: await sha256Hex("U1") }]);
    expect(h.q(`SELECT * FROM turns WHERE status = 'pending'`)).toHaveLength(0);
    // wave 2: the first opt-out gets exactly one fixed confirmation
    expect(h.sends).toHaveLength(2);
    expect(h.sends[1]!.content).toEqual({ type: "text", text: OPT_OUT_TEXT });
    // staff tries to write: not sent
    const c = h.conv();
    await h.engine.staffRequest(owner, "POST", `/conversations/${c.id}/messages`, { text: "are you sure?" });
    expect(h.sends).toHaveLength(2);
    expect(h.q(`SELECT status, error FROM outbox WHERE error IS NOT NULL`)).toEqual([{ status: "failed", error: "suppressed" }]);
    // customer reopens: replies allowed, templates still never
    h.advance(1000);
    await h.send(h.wa("إيقاف")); // Arabic stop word also counts, stays suppressed
    await h.send(h.wa("actually, hello"));
    await h.engine.staffRequest(owner, "POST", `/conversations/${c.id}/messages`, { text: "welcome back" });
    expect(h.sends).toHaveLength(3); // no second confirmation for the repeated stop word
    h.db.exec(`INSERT INTO outbox (id, conversation_id, content, status, attempts, next_at, created_at) VALUES ('ob_t', ?, ?, 'queued', 0, ?, ?)`,
      c.id, JSON.stringify({ type: "template", name: "promo", language: "en", bodyParams: [] }), h.now(), h.now());
    await h.engine.drainOutbox();
    expect(h.sends).toHaveLength(3);
    expect(h.q(`SELECT status, error FROM outbox WHERE id = 'ob_t'`)).toEqual([{ status: "failed", error: "suppressed" }]);
  });

  it("echo sets human mode but a saved auto-greeting does not", async () => {
    const h = harness();
    h.engine.setSetting("autoReplies", ["Hello! Thanks for contacting us."]);
    await h.send(h.wa("hi"));
    await h.engine.ingestWhatsApp(h.hook({ echoes: [{ externalId: "wamid.e1", toExternalUserId: "U1", timestamp: h.now(), text: "hello thanks  for contacting us" }] }));
    expect(h.conv().mode).toBe("agent");
    await h.fire();
    expect(h.sends).toHaveLength(1); // the agent still answers
    h.advance(1000);
    await h.send(h.wa("price?"));
    const echo = { externalId: "wamid.e2", toExternalUserId: "U1", timestamp: h.now(), text: "It is 50, I will call you" };
    await h.engine.ingestWhatsApp(h.hook({ echoes: [echo] }));
    await h.engine.ingestWhatsApp(h.hook({ echoes: [echo] })); // duplicate
    expect(h.conv().mode).toBe("human");
    expect(h.q(`SELECT * FROM messages WHERE author = 'app'`)).toHaveLength(2);
    expect(h.q(`SELECT * FROM turns WHERE status = 'pending'`)).toHaveLength(0);
    // messages in human mode schedule nothing
    await h.send(h.wa("ok"));
    expect(h.q(`SELECT * FROM turns WHERE status = 'pending'`)).toHaveLength(0);
    // auto-resume after the configured time without staff activity
    h.advance(LIMITS.autoResumeMs + 1);
    await h.fire();
    expect(h.conv().mode).toBe("agent");
  });

  it("statuses update messages and count free vs billable once; user_changed_id re-points the identity", async () => {
    const h = harness();
    await h.send(h.wa("hi")); await h.fire();
    const ob = h.sends[0]!.outboxId;
    const st = { externalId: "wamid.out.1", status: "delivered" as const, timestamp: h.now(), outboxId: ob, pricing: { billable: true, category: "marketing" } };
    await h.engine.ingestWhatsApp(h.hook({ statuses: [st, { ...st, status: "sent" }, { externalId: "wamid.zzz", status: "sent", timestamp: h.now(), pricing: { billable: false, category: "service" } }] }));
    expect(h.q(`SELECT status FROM messages WHERE direction = 'out'`)).toEqual([{ status: "delivered" }]);
    const u = Object.fromEntries(h.q<{ key: string; value: number }>(`SELECT key, value FROM usage`).map((r) => [r.key, r.value]));
    expect(u.wa_billable).toBe(1); expect(u.wa_free).toBe(1); expect(u.replies).toBe(1);
    await h.engine.ingestWhatsApp(h.hook({ events: [{ type: "user_changed_id", oldExternalUserId: "U1", newExternalUserId: "U9" }] }));
    await h.send(h.wa("me again", { externalUserId: "U9" }));
    expect(h.q(`SELECT * FROM contacts`)).toHaveLength(1);
  });
});

describe("turn commit fence", () => {
  it("a staff reply during a running turn discards the agent draft", async () => {
    const h = harness();
    const d = deferred<TurnResult>();
    h.setAgent(() => d.promise);
    await h.send(h.wa("can I book?"));
    const running = h.fire();
    await Promise.resolve();
    expect(h.q(`SELECT status FROM turns`)).toEqual([{ status: "running" }]);
    const res = await h.engine.staffRequest(owner, "POST", `/conversations/${h.conv().id}/messages`, { text: "I'll take this" });
    expect(res.status).toBe(201);
    d.resolve(reply("agent draft that must not go out"));
    await running;
    expect(h.q(`SELECT status FROM turns`)).toEqual([{ status: "discarded" }]);
    expect(h.sends.map((s) => s.content)).toEqual([{ type: "text", text: "I'll take this" }]);
    expect(h.q(`SELECT * FROM messages WHERE author = 'agent'`)).toHaveLength(0);
    expect(h.conv().mode).toBe("human");
  });

  it("a customer message during a running turn discards the draft and reschedules", async () => {
    const h = harness();
    const d = deferred<TurnResult>();
    h.setAgent(() => d.promise);
    await h.send(h.wa("first"));
    const running = h.fire();
    await Promise.resolve();
    h.advance(3000);
    await h.send(h.wa("wait, different question"));
    expect(h.q(`SELECT * FROM turns`)).toHaveLength(1); // nothing new while one runs
    d.resolve(reply("answer to a superseded question"));
    await running;
    expect(h.sends).toHaveLength(0);
    expect(h.q(`SELECT status FROM turns ORDER BY rowid`).map((t) => t.status)).toEqual(["discarded", "pending"]);
    h.setAgent(async () => reply("answer to both"));
    await h.fire();
    expect(h.turns[1]!.burst.map((b) => b.text)).toEqual(["first", "wait, different question"]);
    expect(h.sends.map((s) => s.content)).toEqual([{ type: "text", text: "answer to both" }]);
  });

  it("a mode switch during a running turn discards the draft", async () => {
    const h = harness();
    const d = deferred<TurnResult>();
    h.setAgent(() => d.promise);
    await h.send(h.wa("hello"));
    const running = h.fire();
    await Promise.resolve();
    await h.engine.staffRequest(owner, "POST", `/conversations/${h.conv().id}/mode`, { mode: "paused" });
    d.resolve(reply("nope"));
    await running;
    expect(h.sends).toHaveLength(0);
    expect(h.q(`SELECT status FROM turns`)).toEqual([{ status: "discarded" }]);
  });

  it("handover sets human mode, tells the customer and notifies staff", async () => {
    const h = harness();
    h.setAgent(async () => ({ outcome: "handover", handover: { reasonCode: "complaint" }, usage, reason: "refusal" }));
    await h.send(h.wa("I want a refund")); await h.fire();
    expect(h.conv().mode).toBe("human");
    expect(h.conv().needs_person).toBe(1);
    expect(h.sends).toHaveLength(1);
    expect(h.events.some((e) => e.event.type === "handover")).toBe(true);
    expect(h.q(`SELECT * FROM messages WHERE author = 'system'`)).toHaveLength(1);
  });

  it("retry_later reschedules 60-120 s later in agent mode, then gives up after 5 attempts", async () => {
    const h = harness();
    h.setAgent(async () => ({ outcome: "retry_later", usage, reason: "model_error" }));
    await h.send(h.wa("hi")); await h.fire();
    expect(h.q(`SELECT status, attempts, due_at FROM turns`)).toEqual([{ status: "pending", attempts: 1, due_at: h.now() + 60_000 }]);
    expect(h.conv().mode).toBe("agent");
    expect(h.alarmAt()).toBe(h.now() + 60_000);
    for (let i = 0; i < 4; i++) await h.fire();
    expect(h.q(`SELECT status, attempts FROM turns`)).toEqual([{ status: "failed", attempts: 5 }]);
    expect(h.conv().needs_person).toBe(1);
    expect(h.conv().mode).toBe("agent");
    expect(h.sends).toHaveLength(0);
  });

  it("an agent that throws is treated as retry_later", async () => {
    const h = harness();
    h.setAgent(async () => { throw new Error("boom"); });
    await h.send(h.wa("hi")); await h.fire();
    expect(h.q(`SELECT status FROM turns`)).toEqual([{ status: "pending" }]);
  });

  it("the circuit breaker pauses new turns", async () => {
    let open = true;
    const h = harness({ circuitOpen: () => open });
    await h.send(h.wa("hi")); await h.fire();
    expect(h.turns).toHaveLength(0);
    expect(h.alarmAt()).toBeGreaterThan(h.now());
    open = false;
    await h.fire();
    expect(h.sends).toHaveLength(1);
  });

  it("watchdog recovers a stuck turn and the journal prevents duplicate tool execution", async () => {
    const h = harness();
    let executions = 0;
    const never = new Promise<TurnResult>(() => {});
    // First run: executes a tool, records it, then the object "dies" before answering.
    h.setAgent(async (input, journal) => {
      const key = `${input.turnId}:tool_1`;
      if (!journal.get(key)) { executions++; journal.put(key, "hold_slot", { content: "held 10:00" }); }
      return never;
    });
    await h.send(h.wa("book 10:00"));
    void h.fire();
    await Promise.resolve();
    expect(h.q(`SELECT status FROM turns`)).toEqual([{ status: "running" }]);
    // Resumed run: same turn id, tool result comes from the journal.
    h.setAgent(async (input, journal) => {
      const key = `${input.turnId}:tool_1`;
      let r = journal.get(key);
      if (!r) { executions++; r = { content: "held 10:00" }; journal.put(key, "hold_slot", r); }
      return reply(r.content);
    });
    h.advance(61_000);
    await h.engine.alarm();
    expect(executions).toBe(1);
    expect(h.turns).toHaveLength(2);
    expect(h.turns[1]!.turnId).toBe(h.turns[0]!.turnId);
    expect(h.q(`SELECT status, attempts FROM turns`)).toEqual([{ status: "done", attempts: 1 }]);
    expect(h.sends.map((s) => s.content)).toEqual([{ type: "text", text: "held 10:00" }]);
  });
});

describe("outbox", () => {
  it("retryable failures back off 5 s, 30 s, 2 min, 10 min and then fail", async () => {
    const h = harness();
    for (let i = 0; i < 5; i++) h.sendResults.push({ ok: false, kind: "retryable", code: 500, message: "x" });
    await h.send(h.wa("hi")); await h.fire();
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      const row = h.q<{ status: string; next_at: number }>(`SELECT status, next_at FROM outbox`)[0]!;
      expect(row.status).toBe("queued");
      waits.push(row.next_at - h.now());
      expect(h.alarmAt()).toBe(row.next_at);
      await h.fire();
    }
    expect(waits).toEqual([5_000, 30_000, 120_000, 600_000]);
    expect(h.sends).toHaveLength(5);
    expect(new Set(h.sends.map((s) => s.outboxId)).size).toBe(1);
    expect(h.q(`SELECT status FROM outbox`)).toEqual([{ status: "failed" }]);
    expect(h.conv().needs_person).toBe(1);
  });

  it("a retry that succeeds is sent once more and marked sent", async () => {
    const h = harness();
    h.sendResults.push({ ok: false, kind: "retryable", message: "x" });
    await h.send(h.wa("hi")); await h.fire(); await h.fire();
    expect(h.sends).toHaveLength(2);
    expect(h.q(`SELECT status FROM outbox`)).toEqual([{ status: "sent" }]);
  });

  it("an ambiguous send waits for the status webhook and is not sent twice when it arrives", async () => {
    const h = harness();
    h.sendResults.push({ ok: false, kind: "ambiguous", message: "timeout" });
    await h.send(h.wa("hi")); await h.fire();
    expect(h.q(`SELECT status FROM outbox`)).toEqual([{ status: "awaiting_status" }]);
    h.advance(10_000);
    await h.engine.drainOutbox();
    expect(h.sends).toHaveLength(1); // still waiting
    await h.engine.ingestWhatsApp(h.hook({ statuses: [{ externalId: "wamid.late", status: "sent", timestamp: h.now(), outboxId: h.sends[0]!.outboxId }] }));
    expect(h.q(`SELECT status, external_id FROM outbox`)).toEqual([{ status: "sent", external_id: "wamid.late" }]);
    h.advance(120_000);
    await h.engine.alarm();
    expect(h.sends).toHaveLength(1);
  });

  it("an ambiguous send with no status webhook is retried after 60 s", async () => {
    const h = harness();
    h.sendResults.push({ ok: false, kind: "ambiguous", message: "timeout" });
    await h.send(h.wa("hi")); await h.fire();
    const sentAt = h.now();
    await h.fire();
    expect(h.now() - sentAt).toBe(60_000);
    expect(h.sends).toHaveLength(2);
    expect(h.q(`SELECT status FROM outbox`)).toEqual([{ status: "sent" }]);
  });

  it("a permanent failure is not retried and flags the conversation", async () => {
    const h = harness();
    h.sendResults.push({ ok: false, kind: "permanent", code: 131047, message: "window closed" });
    await h.send(h.wa("hi")); await h.fire();
    expect(h.q(`SELECT status FROM outbox`)).toEqual([{ status: "failed" }]);
    expect(h.q(`SELECT status FROM messages WHERE direction = 'out'`)).toEqual([{ status: "failed" }]);
    expect(h.conv().needs_person).toBe(1);
    expect(h.alarmAt()).toBeNull();
  });

  it("the token bucket caps sends per second", async () => {
    const h = harness();
    await h.send(h.wa("hi"));
    const c = h.conv();
    for (let i = 0; i < 30; i++) {
      h.db.exec(`INSERT INTO outbox (id, conversation_id, content, status, attempts, next_at, created_at) VALUES (?, ?, ?, 'queued', 0, ?, ?)`,
        `ob_${i}`, c.id, JSON.stringify({ type: "text", text: `n${i}` }), h.now(), h.now());
    }
    await h.engine.drainOutbox();
    expect(h.sends).toHaveLength(LIMITS.whatsappSendsPerSecond);
    expect(h.alarmAt()).toBeGreaterThan(h.now());
    h.advance(1000);
    await h.engine.drainOutbox();
    expect(h.sends).toHaveLength(30);
  });
});

describe("staff API", () => {
  it("viewer can read but cannot post, change mode or settings", async () => {
    const h = harness();
    await h.send(h.wa("hi"));
    const id = h.conv().id;
    const list = await h.engine.staffRequest(viewer, "GET", "/conversations?mode=agent", null);
    expect(list.status).toBe(200);
    expect((list.body as { conversations: unknown[] }).conversations).toHaveLength(1);
    expect((await h.engine.staffRequest(viewer, "GET", `/conversations/${id}/messages`, null)).status).toBe(200);
    expect((await h.engine.staffRequest(viewer, "POST", `/conversations/${id}/messages`, { text: "x" })).status).toBe(403);
    expect((await h.engine.staffRequest(viewer, "POST", `/conversations/${id}/mode`, { mode: "human" })).status).toBe(403);
    expect((await h.engine.staffRequest(viewer, "PUT", "/settings", { a: 1 })).status).toBe(403);
    expect(h.q(`SELECT * FROM messages`)).toHaveLength(1);
    expect(h.conv().mode).toBe("agent");
  });

  it("settings are owner-only to write; usage, filters, unknown and domain routes", async () => {
    const h = harness();
    const agentUser: StaffIdentity = { userId: "u3", role: "agent", name: "A" };
    expect((await h.engine.staffRequest(agentUser, "PUT", "/settings", { profile: {} })).status).toBe(403);
    expect((await h.engine.staffRequest(owner, "PUT", "/settings", { profile: { businessName: "Shop", timezone: "Asia/Dubai" } })).status).toBe(200);
    const s = await h.engine.staffRequest(agentUser, "GET", "/settings", null);
    expect((s.body as { settings: { profile: { businessName: string } } }).settings.profile.businessName).toBe("Shop");
    await h.send(h.wa("hi")); await h.fire();
    expect(h.turns[0]!.profile.timezone).toBe("Asia/Dubai");
    expect(h.turns[0]!.toolContext.timezone).toBe("Asia/Dubai");
    const u = await h.engine.staffRequest(owner, "GET", "/usage", null);
    expect((u.body as { usage: Record<string, number> }).usage.replies).toBe(1);
    expect(((await h.engine.staffRequest(owner, "GET", "/conversations", { mode: "human" })).body as { conversations: unknown[] }).conversations).toHaveLength(0);
    expect((await h.engine.staffRequest(owner, "GET", "/items", null)).status).toBe(404);
    expect((await h.engine.staffRequest(owner, "GET", "/conversations/nope/messages", null)).status).toBe(404);
  });
});
