// Simulator (architecture 4.5): the real pipeline (TenantEngine + agent runner + skill packs) behind a fake channel.
// Used by the owner's "test your agent" screen, by sales demos and by the evals in /evals. Nothing here reaches
// Meta; the only network call is the ModelClient the caller passes in (a scripted one in tests).
import type {
  Button, Channel, Db, InboundMessage, ListRow, OutboundContent, SkillPack, TenantProfile, WhatsAppSender,
} from "../shared/contracts";
import { createAgentRunner, type ModelClient, type ModelRequest, type ModelResponse } from "../agent";
import { createBookingPack, createCorePack, createKnowledgePack, createLeadsPack, listBookings, listLeads, type Booking, type Lead } from "../domain";
import { TenantEngine, type TenantEvent } from "../tenant";

export type TranscriptEntry =
  | { type: "customer"; kind: InboundMessage["kind"]; text: string; payloadId?: string; at: number }
  | { type: "agent"; content: OutboundContent; text: string; buttons?: Button[]; rows?: ListRow[]; at: number }
  /** System notes in the conversation, e.g. "Customer confirmed booking: ..." or "Handed over to the team (complaint)." */
  | { type: "note"; text: string; at: number }
  | { type: "handover"; reason: string; at: number }
  | { type: "booking"; change: "created" | "status"; booking: Booking; at: number }
  | { type: "lead"; lead: Lead; at: number }
  | { type: "tool_call"; name: string; input: unknown; at: number }
  /** One Messages API call: token usage and wall-clock latency (real time, not the simulated clock). */
  | { type: "model_call"; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; latencyMs: number; at: number };

export interface SayOptions {
  /** Default "text". Use "audio" for a voice note, "image", "document", "location" or "unsupported". */
  kind?: Exclude<InboundMessage["kind"], "button" | "list">;
  /** false: store the message but do not wait for the reply, so the next say() lands in the same burst. Default true. */
  settle?: boolean;
}

export interface SimulatorOptions {
  /** Defaults to a private in-memory SQLite database (Node 22+ only; pass a Db inside a Worker). */
  db?: Db;
  /** Defaults to core, knowledge, booking and leads. */
  packs?: SkillPack[];
  model: ModelClient;
  profile: TenantProfile;
  /** Start of the simulated clock, ms since epoch (or a function read once). */
  now: number | (() => number);
  /** "whatsapp" = verified contact, "web" = unverified visitor. Default "whatsapp". */
  channel?: Channel;
  /** Untrusted display name of the simulated customer. */
  profileName?: string;
  /** Distinguishes simulated customers that share one Db. Default "sim-customer". */
  externalUserId?: string;
  /** Overrides the model id on every request (evals: --model). Default: whatever src/agent sends. */
  modelId?: string;
}

export interface Simulator {
  readonly db: Db;
  readonly channel: Channel;
  /** The customer sends a message. Returns what happened until the conversation went quiet. */
  say(text: string, opts?: SayOptions): Promise<TranscriptEntry[]>;
  /**
   * The customer taps a button or list row. Accepts the exact payload id, a payload id prefix such as
   * "booking:confirm" (hold ids are random), or the button title ("Confirm"); the last sent message wins.
   */
  tap(payloadId: string): Promise<TranscriptEntry[]>;
  /** Moves the clock forward and runs every alarm that falls due (hold expiry, auto-resume, retries). */
  advance(ms: number): Promise<TranscriptEntry[]>;
  /** Everything so far. */
  transcript(): TranscriptEntry[];
  now(): number;
  /** "agent" | "human" | "paused"; undefined before the first message. */
  mode(): Promise<string | undefined>;
  /**
   * Test and eval set-up: puts a confirmed booking in the calendar through the real hold + Confirm path.
   * as "self": for this simulated customer (the exchange is part of their history). as "other": for a different customer.
   */
  seedBooking(input: { service: string; start: string; staff?: string; as?: "self" | "other" }): Promise<Booking>;
}

/** A ModelClient that plays back fixed responses. Throws if called more often than scripted. */
export function scriptedModel(responses: ModelResponse[]): ModelClient & { remaining(): number; requests: ModelRequest[] } {
  const queue = [...responses];
  const requests: ModelRequest[] = [];
  return {
    requests,
    remaining: () => queue.length,
    async createMessage(req) {
      requests.push({ ...req, messages: [...req.messages] }); // the runner keeps appending to its array
      const r = queue.shift();
      if (!r) throw new Error("scripted model called more often than scripted");
      return r;
    },
  };
}

const SCRIPT_USAGE = { input_tokens: 100, output_tokens: 20 };
/** Builders for scripted responses. */
export const scripted = {
  text: (text: string): ModelResponse => ({ content: [{ type: "text", text, citations: null }] as never, stop_reason: "end_turn", usage: SCRIPT_USAGE }),
  tool: (name: string, input: Record<string, unknown> = {}, id = `tu_${name}_${Math.random().toString(36).slice(2, 8)}`): ModelResponse =>
    ({ content: [{ type: "tool_use", id, name, input }] as never, stop_reason: "tool_use", usage: SCRIPT_USAGE }),
};

async function memoryDb(): Promise<Db> {
  // Not a static import: this module must also load inside a Worker, where node:sqlite does not exist.
  const spec = "node:sqlite";
  let mod: { DatabaseSync: new (path: string) => { prepare(sql: string): { all(...p: never[]): unknown[]; run(...p: never[]): unknown }; exec(sql: string): void } };
  try { mod = await import(/* @vite-ignore */ spec); }
  catch { throw new Error("createSimulator: no db was passed and node:sqlite is not available here. Pass a Db."); }
  const db = new mod.DatabaseSync(":memory:");
  let depth = 0;
  return {
    exec<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
      const stmt = db.prepare(sql);
      const p = params.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v)) as never[];
      if (/^\s*(select|with|pragma)/i.test(sql) || /\breturning\b/i.test(sql)) return stmt.all(...p) as T[];
      stmt.run(...p);
      return [];
    },
    transaction<T>(fn: () => T): T {
      const name = `sim_sp_${depth++}`;
      db.exec(`SAVEPOINT ${name}`);
      try { const r = fn(); db.exec(`RELEASE ${name}`); return r; }
      catch (e) { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); throw e; }
      finally { depth--; }
    },
  };
}

const contentText = (c: OutboundContent): string => (c.type === "template" ? `[template ${c.name}] ${c.bodyParams.join(" | ")}` : c.text);
const OWNER = { userId: "sim-owner", role: "owner" as const, name: "Simulator" };
/** How far past "now" say() and tap() run alarms: covers the debounce cap, not retries (60 s+) or the hold expiry. */
const SETTLE_HORIZON_MS = 10_000;
const BOOKING_RANGE = { from: 0, to: Number.MAX_SAFE_INTEGER };

export async function createSimulator(options: SimulatorOptions): Promise<Simulator> {
  const db = options.db ?? (await memoryDb());
  const packs = options.packs ?? [createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()];
  const channel: Channel = options.channel ?? "whatsapp";
  const externalUserId = options.externalUserId ?? "sim-customer";
  let clock = typeof options.now === "function" ? options.now() : options.now;
  let alarmAt = 0;
  let conversationId: string | undefined;
  let msgCounter = 0;
  let notesSeenSeq = 0;
  const all: TranscriptEntry[] = [];
  let fresh: TranscriptEntry[] = [];
  const push = (e: TranscriptEntry): void => { all.push(e); fresh.push(e); };

  // The model can be swapped for set-up steps (seedBooking) without rebuilding the engine.
  let activeModel = options.model;
  let recordModel = true;
  const model: ModelClient = {
    async createMessage(req, callOpts) {
      const started = Date.now();
      const res = await activeModel.createMessage(options.modelId ? { ...req, model: options.modelId } : req, callOpts);
      if (recordModel) {
        push({
          type: "model_call", inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens,
          cacheReadTokens: res.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
          latencyMs: Date.now() - started, at: clock,
        });
        for (const b of res.content) if (b.type === "tool_use") push({ type: "tool_call", name: b.name, input: b.input, at: clock });
      }
      return res;
    },
  };

  const deliver = (content: OutboundContent): void => {
    push({
      type: "agent", content, text: contentText(content), at: clock,
      ...(content.type === "buttons" ? { buttons: content.buttons } : {}),
      ...(content.type === "list" ? { rows: content.rows } : {}),
    });
  };
  let sendCounter = 0;
  const whatsapp: WhatsAppSender = {
    async send(_to, content) { deliver(content); return { ok: true, externalId: `wamid.SIM.${externalUserId}.${++sendCounter}` }; },
    async sendTyping() { /* nothing to show */ },
  };
  const webPush = (convId: string, event: TenantEvent): void => {
    conversationId ??= convId;
    if (convId !== conversationId) return; // another simulated customer on the same Db
    if (event.type === "message" && event.audience === "all" && event.content) deliver(event.content as OutboundContent);
    if (event.type === "handover") push({ type: "handover", reason: String(event.reason ?? "other"), at: clock });
  };

  const engine = new TenantEngine({
    db, packs,
    // The turn deadline is real time: a live model is not faster because the simulated clock stands still.
    agent: createAgentRunner({ model, now: () => Date.now() }),
    whatsapp: channel === "whatsapp" ? whatsapp : null,
    webPush, clock: () => clock, setAlarm: (t) => { alarmAt = t; }, random: () => 0,
  });
  engine.setSetting("profile", options.profile);

  const bookingState = new Map<string, string>(listBookings(db, BOOKING_RANGE).map((b) => [b.id, b.status]));
  const leadState = new Set<string>(listLeads(db, { status: "submitted", limit: 500 }).map((l) => l.id));

  async function collect(): Promise<void> {
    if (conversationId) {
      // System notes are not sent to the customer, so they only show up in the staff view of the conversation.
      const res = await engine.staffRequest(OWNER, "GET", `/conversations/${conversationId}/messages?limit=500`, null);
      const rows = ((res.body as { messages?: { seq: number; author: string; kind: string; text: string | null; at: number }[] }).messages ?? []);
      for (const r of rows) {
        if (r.seq <= notesSeenSeq) continue;
        notesSeenSeq = r.seq;
        if (r.author === "system" && r.kind === "note" && r.text) push({ type: "note", text: r.text, at: r.at });
      }
    }
    for (const b of listBookings(db, BOOKING_RANGE)) {
      const prev = bookingState.get(b.id);
      if (prev === b.status) continue;
      bookingState.set(b.id, b.status);
      push({ type: "booking", change: prev === undefined ? "created" : "status", booking: b, at: clock });
    }
    for (const l of listLeads(db, { status: "submitted", limit: 500 })) {
      if (leadState.has(l.id)) continue;
      leadState.add(l.id);
      push({ type: "lead", lead: l, at: clock });
    }
  }

  /** Runs alarms in order until none is due before `until`. The clock ends at `until` when moveTo is set. */
  async function runAlarms(until: number, moveTo: boolean): Promise<void> {
    for (let i = 0; i < 200 && alarmAt && alarmAt <= until; i++) {
      clock = Math.max(clock, alarmAt);
      alarmAt = 0;
      await engine.alarm();
    }
    if (moveTo) clock = Math.max(clock, until);
  }

  async function ingest(msg: Omit<InboundMessage, "externalId" | "channel" | "externalUserId" | "timestamp">): Promise<void> {
    clock += 200; // a person does not type two messages in the same millisecond
    const full: InboundMessage = {
      ...msg, externalId: `sim-${externalUserId}-${++msgCounter}`, channel, externalUserId, timestamp: clock,
      ...(channel === "whatsapp" ? { phone: "971500000000" } : {}),
      ...(options.profileName ? { profileName: options.profileName } : {}),
    };
    push({ type: "customer", kind: full.kind, text: full.text ?? "", ...(full.payloadId ? { payloadId: full.payloadId } : {}), at: clock });
    if (channel === "web") conversationId = (await engine.ingestWeb(full)).conversationId || conversationId;
    else await engine.ingestWhatsApp({ phoneNumberId: "sim-phone-number", messages: [full], echoes: [], statuses: [], events: [] });
  }

  async function step(fn: () => Promise<void>): Promise<TranscriptEntry[]> {
    fresh = [];
    await fn();
    await collect();
    const out = fresh;
    fresh = [];
    return out;
  }

  function findButton(wanted: string): { id: string; title: string; kind: "button" | "list" } | undefined {
    const w = wanted.trim().toLowerCase();
    for (let i = all.length - 1; i >= 0; i--) {
      const e = all[i]!;
      if (e.type !== "agent") continue;
      const options_: { id: string; title: string; kind: "button" | "list" }[] = [
        ...(e.buttons ?? []).map((b) => ({ ...b, kind: "button" as const })),
        ...(e.rows ?? []).map((r) => ({ id: r.id, title: r.title, kind: "list" as const })),
      ];
      const hit = options_.find((o) => o.id === wanted) ?? options_.find((o) => o.id.startsWith(wanted + ":")) ?? options_.find((o) => o.title.toLowerCase() === w);
      if (hit) return hit;
    }
    return undefined;
  }

  const sim: Simulator = {
    db, channel,
    now: () => clock,
    transcript: () => [...all],
    async mode() {
      if (!conversationId) return undefined;
      const res = await engine.staffRequest(OWNER, "GET", `/conversations/${conversationId}`, null);
      return (res.body as { conversation?: { mode?: string } }).conversation?.mode;
    },
    say(text, opts = {}) {
      return step(async () => {
        await ingest({ kind: opts.kind ?? "text", ...(text ? { text } : {}), ...(opts.kind && opts.kind !== "text" && opts.kind !== "unsupported" ? { mediaId: `sim-media-${msgCounter + 1}` } : {}) });
        if (opts.settle !== false) await runAlarms(clock + SETTLE_HORIZON_MS, false);
      });
    },
    tap(payloadId) {
      return step(async () => {
        const hit = findButton(payloadId);
        // An unknown id is still delivered: a customer can tap a button from an old message.
        await ingest({ kind: hit?.kind ?? "button", payloadId: hit?.id ?? payloadId, ...(hit ? { text: hit.title } : {}) });
        await runAlarms(clock + SETTLE_HORIZON_MS, false);
      });
    },
    advance(ms) {
      return step(() => runAlarms(clock + Math.max(0, ms), true));
    },
    async seedBooking(input) {
      const script = scriptedModel([
        scripted.tool("hold_slot", { service: input.service, start: input.start, ...(input.staff ? { staff: input.staff } : {}) }),
        scripted.tool("request_confirmation"),
      ]);
      const before = new Set(listBookings(db, BOOKING_RANGE).map((b) => b.id));
      const request = `I would like to book ${input.service} at ${input.start.replace("T", " ")}.`;
      if (input.as === "other") {
        const other = await createSimulator({ db, packs, model: script, profile: options.profile, now: clock, channel: "whatsapp", externalUserId: `${externalUserId}-other-${before.size + 1}` });
        await other.say(request);
        await other.tap("booking:confirm");
        clock = Math.max(clock, other.now());
      } else {
        const keep = activeModel;
        activeModel = script; recordModel = false;
        try { await sim.say(request); await sim.tap("booking:confirm"); }
        finally { activeModel = keep; recordModel = true; }
      }
      const made = listBookings(db, BOOKING_RANGE).find((b) => !before.has(b.id));
      if (!made) throw new Error(`seedBooking: could not book ${input.service} at ${input.start} (slot not free, or service or staff unknown)`);
      bookingState.set(made.id, made.status); // set-up, not something the conversation under test produced
      return made;
    },
  };
  return sim;
}
