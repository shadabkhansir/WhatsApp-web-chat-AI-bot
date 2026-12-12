// The per-tenant engine: ingest, debounce, journaled turns with the commit fence, outbox, modes, jobs.
// Plain class over the Db contract so it runs in Node tests; src/tenant/tenantDo.ts wraps it in a Durable Object.
import {
  LIMITS, newId,
  type AccountEvent, type AgentRunner, type Channel, type ConversationMode, type Db, type DeliveryStatus,
  type EchoMessage, type HandoverReason, type HistoryEntry, type InboundMessage, type OutboundContent,
  type ParsedWebhook, type SkillPack, type StaffIdentity, type TenantApi, type TenantProfile, type ToolContext,
  type ToolJournal, type ToolResult, type TurnInput, type TurnResult, type WhatsAppSender,
  type Button, type ListRow, type SkillPackJobs, type TenantApiV2, type TenantLimits, type TickEffect, type VisitorMessage,
} from "../shared/contracts";
import { runMigrations } from "./schema";

/** Pushed to inbox sockets and, when audience is "all", to the web visitor's sockets of that conversation. */
export interface TenantEvent { type: string; audience: "staff" | "all"; [k: string]: unknown }

export type DomainRoute = (
  req: { staff: StaffIdentity; method: string; path: string; query: Record<string, string>; body: unknown; db: Db; now: number },
) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

export interface TenantEngineOptions {
  db: Db;
  packs: SkillPack[];
  agent: AgentRunner;
  whatsapp: WhatsAppSender | null;
  webPush: (conversationId: string, event: TenantEvent) => void;
  clock: () => number;
  setAlarm: (atMs: number) => void;
  /** Platform-wide circuit breaker: while true no new turns start. */
  circuitOpen?: () => boolean;
  /** Extension point: handlers keyed by first path segment ("/items", "/bookings", "/staff", "/leads"). */
  domainRoutes?: Record<string, DomainRoute>;
  /** 0..1, for the retry jitter. Defaults to Math.random. */
  random?: () => number;
}

export const STOP_WORDS = ["stop", "unsubscribe", "إيقاف", "الغاء"];
export const SEND_BACKOFF_MS = [5_000, 30_000, 120_000, 600_000];
export const WATCHDOG_MS = 60_000;
export const AMBIGUOUS_WAIT_MS = 60_000;
export const MAX_TURN_ATTEMPTS = 5;
export const DEFAULT_HANDOVER_TEXT = "Thank you. A member of our team will reply here shortly.";
/** Tick jobs (SkillPackJobs.onTick) run about once a minute while the tenant was active in the last 48 h, else every 15 min. */
export const TICK_MS = 60_000;
export const IDLE_TICK_MS = 15 * 60_000;
export const ACTIVE_WINDOW_MS = 48 * 60 * 60 * 1000;
/** WhatsApp customer service window: free-form content only within 24 h of the customer's last message. */
export const WA_WINDOW_MS = 24 * 60 * 60 * 1000;
export const LINK_CODE_TTL_MS = 15 * 60 * 1000;
/** No 0/O/1/I: the code is typed or pasted by a person. 32 symbols, 8 characters = 40 bits. */
const LINK_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LINK_CODE_RE = /(?<![A-Z0-9])[A-HJ-NP-Z2-9]{8}(?![A-Z0-9])/g;
export const LINK_PREFILL = "Link my chat:";
export const LINK_CONFIRM_TEXT = "Thanks. Your WhatsApp number is now linked to your chat on our website.";
export const OPT_OUT_TEXT = "You will not receive further messages from us. Send a message here any time to start again.";
/** Claude Haiku 5.5, USD per million tokens = micro-USD per token: 0.10 in, 0.50 out, cache read 0.1x, cache write 1.25x. */
export function estimateMicroUsd(u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number {
  return Math.ceil((u.inputTokens * 100 + u.outputTokens * 500 + u.cacheReadTokens * 10 + u.cacheWriteTokens * 125) / 1000);
}
const DEFAULT_PROFILE: TenantProfile = { businessName: "", timezone: "UTC", instructions: "", alwaysHandoverTopics: [], languages: ["en"] };

/** Lower-case, strip punctuation and repeated spaces: used for stop words and auto-reply matching. */
export function normaliseText(s: string | undefined | null): string {
  return (s ?? "").normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function contentText(c: OutboundContent): string {
  switch (c.type) {
    case "text": case "request_phone": return c.text;
    case "buttons": return `${c.text}\n${c.buttons.map((b) => `[${b.title}]`).join(" ")}`;
    case "list": return `${c.text}\n${c.rows.map((r) => `- ${r.title}`).join("\n")}`;
    case "template": return `[template ${c.name}] ${c.bodyParams.join(" | ")}`;
  }
}

interface ConvRow {
  id: string; contact_id: string; channel: Channel; mode: ConversationMode; mode_changed_at: number;
  last_customer_at: number | null; last_staff_at: number | null; last_seq: number; last_activity_seq: number;
  referral: string | null; needs_person: number; needs_reason: string | null; reopened_after_optout: number; created_at: number;
}
interface MsgRow {
  id: string; conversation_id: string; seq: number; direction: "in" | "out"; author: string; kind: string;
  text: string | null; payload_id: string | null; media_id: string | null; external_id: string | null;
  status: string | null; turn_id: string | null; at: number;
}
interface TurnRow {
  id: string; conversation_id: string; status: string; due_at: number; first_at: number;
  started_seq: number | null; attempts: number; started_at: number | null;
}
interface OutboxRow {
  id: string; conversation_id: string; message_id: string | null; content: string; status: string;
  attempts: number; next_at: number; external_id: string | null; error: string | null; bypass_suppression: number;
}
type Res = { status: number; body: unknown };
const STATUS_RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };

export class TenantEngine implements TenantApi, Omit<TenantApiV2, "closeUserSockets"> {
  private readonly db: Db;
  private readonly o: TenantEngineOptions;
  private bucket: { tokens: number; at: number };
  /** In memory only: after an eviction the first alarm ticks again, which is safe because effects are deduped. */
  private lastTickAt: number | null = null;
  private lastPruneDay = "";

  constructor(options: TenantEngineOptions) {
    this.o = options;
    this.db = options.db;
    runMigrations(this.db, options.packs.flatMap((p) => p.migrations));
    this.bucket = { tokens: LIMITS.whatsappSendsPerSecond, at: options.clock() };
  }

  /* ================= settings ================= */

  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.exec<{ json: string }>(`SELECT json FROM settings WHERE key = ?`, key)[0];
    if (!r) return fallback;
    try { return JSON.parse(r.json) as T; } catch { return fallback; }
  }
  setSetting(key: string, value: unknown): void {
    this.db.exec(`INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`, key, JSON.stringify(value));
  }
  private profile(): TenantProfile { return { ...DEFAULT_PROFILE, ...this.getSetting<Partial<TenantProfile>>("profile", {}) }; }

  /* ================= ingest ================= */

  async ingestWhatsApp(parsed: ParsedWebhook): Promise<void> {
    const hashes = new Map<string, string>();
    for (const m of parsed.messages) if (!hashes.has(m.externalUserId)) hashes.set(m.externalUserId, await sha256Hex(m.externalUserId));
    // Link codes are looked up by hash, so candidates are hashed here, outside the synchronous transaction.
    const codeHashes = new Map<string, string[]>();
    const openCodes = this.db.exec(`SELECT 1 FROM link_codes WHERE used_at IS NULL AND expires_at > ? LIMIT 1`, this.o.clock()).length > 0;
    if (openCodes) {
      for (const m of parsed.messages) {
        if (m.kind !== "text" || !m.text) continue;
        const candidates = [...new Set(m.text.toUpperCase().match(LINK_CODE_RE) ?? [])].slice(0, 5);
        if (candidates.length) codeHashes.set(m.externalId, await Promise.all(candidates.map(sha256Hex)));
      }
    }
    for (const ev of parsed.events) {
      if (ev.type === "user_changed_id") {
        for (const id of [ev.oldExternalUserId, ev.newExternalUserId]) if (!hashes.has(id)) hashes.set(id, await sha256Hex(id));
      }
    }
    const typing: string[] = [];
    let drain = false;
    for (const m of parsed.messages) {
      const r = this.db.transaction(() => this.ingestOne({ ...m, channel: "whatsapp" }, hashes.get(m.externalUserId)!, codeHashes.get(m.externalId)));
      if (r.newTurn) typing.push(m.externalId);
      if (r.drain) drain = true;
    }
    for (const e of parsed.echoes) this.db.transaction(() => this.ingestEcho(e));
    for (const s of parsed.statuses) this.db.transaction(() => this.applyStatus(s));
    for (const ev of parsed.events) this.db.transaction(() => this.applyEvent(ev, hashes));
    this.scheduleAlarm();
    // Typing indicator on the first message of a burst; best effort, never blocks or fails ingest.
    for (const id of typing) { try { void this.o.whatsapp?.sendTyping(id).catch(() => {}); } catch { /* ignore */ } }
    if (drain || parsed.messages.some((m) => m.kind === "button" || m.kind === "list")) await this.drainOutbox();
  }

  async ingestWeb(msg: InboundMessage): Promise<{ conversationId: string }> {
    const hash = await sha256Hex(msg.externalUserId);
    const r = this.db.transaction(() => this.ingestOne({ ...msg, channel: "web" }, hash));
    this.scheduleAlarm();
    if (r.drain || msg.kind === "button" || msg.kind === "list") await this.drainOutbox();
    return { conversationId: r.conversationId };
  }

  private ingestOne(m: InboundMessage, userHash: string, codeHashes?: string[]): { conversationId: string; newTurn: boolean; drain?: boolean } {
    const now = this.o.clock();
    // Web client ids are only unique per visitor.
    const extId = m.channel === "web" ? `web:${m.externalUserId}:${m.externalId}` : m.externalId;
    if (this.db.exec(`SELECT 1 FROM seen_deliveries WHERE id = ?`, extId).length) {
      const prev = this.db.exec<{ conversation_id: string }>(`SELECT conversation_id FROM messages WHERE external_id = ?`, extId)[0];
      return { conversationId: prev?.conversation_id ?? "", newTurn: false };
    }
    this.db.exec(`INSERT INTO seen_deliveries (id, at) VALUES (?, ?)`, extId, now);

    const contactId = this.resolveContact(m.channel, m.externalUserId, m.phone, m.profileName, now);
    const conv = this.openConversation(contactId, m.channel, now);
    const stale = now - m.timestamp > LIMITS.staleInboundMs;
    const isReaction = m.kind === "reaction";
    const msg = this.insertMessage(conv.id, {
      direction: "in", author: "customer", kind: m.kind, text: m.text ?? null, payloadId: m.payloadId ?? null,
      mediaId: m.mediaId ?? null, externalId: extId, status: "received", at: m.timestamp, bumpActivity: !isReaction,
    });
    this.db.exec(`UPDATE conversations SET last_customer_at = ? WHERE id = ?`, now, conv.id);
    if (m.referral && !conv.referral && conv.last_seq === 0) {
      this.db.exec(`UPDATE conversations SET referral = ? WHERE id = ?`, JSON.stringify(m.referral), conv.id);
    }
    this.o.webPush(conv.id, { type: "message", audience: "staff", conversationId: conv.id, message: this.publicMessage(msg) });
    const out: { conversationId: string; newTurn: boolean; drain?: boolean } = { conversationId: conv.id, newTurn: false };

    // Opt-out: store only the hash. No turn; nothing more is sent unless the customer writes again.
    if (m.kind === "text" && STOP_WORDS.includes(normaliseText(m.text))) {
      const already = this.db.exec(`SELECT 1 FROM suppression WHERE hash = ?`, userHash).length > 0;
      this.db.exec(`INSERT OR IGNORE INTO suppression (hash, at) VALUES (?, ?)`, userHash, now);
      this.db.exec(`UPDATE conversations SET reopened_after_optout = 0 WHERE id = ?`, conv.id);
      this.db.exec(`UPDATE turns SET status = 'discarded' WHERE conversation_id = ? AND status = 'pending'`, conv.id);
      // Exactly one fixed confirmation, on the first opt-out only, and on WhatsApp only inside the 24-hour window.
      if (!already && (m.channel === "web" || now - m.timestamp < WA_WINDOW_MS)) {
        const confirm = this.queueOutbound(conv.id, "agent", { type: "text", text: OPT_OUT_TEXT }, null);
        this.db.exec(`UPDATE outbox SET bypass_suppression = 1 WHERE message_id = ?`, confirm.id);
        out.drain = true;
      }
      return out;
    }
    if (this.db.exec(`SELECT 1 FROM suppression WHERE hash = ?`, userHash).length) {
      this.db.exec(`UPDATE conversations SET reopened_after_optout = 1 WHERE id = ?`, conv.id);
    }
    if (isReaction) return out;

    // Redelivery after an outage: show it to a person, the agent does not answer stale questions.
    if (stale) { this.flag(conv.id, "stale_inbound"); return out; }

    // "Continue on WhatsApp": a valid one-time code links the web visitor to this WhatsApp contact.
    // The message is not a question for the agent. A wrong, used or expired code is ordinary text.
    if (m.channel === "whatsapp" && m.kind === "text" && codeHashes?.length) {
      if (this.redeemLinkCode(codeHashes, contactId, conv, now)) {
        this.db.exec(`UPDATE messages SET status = 'handled' WHERE id = ?`, msg.id);
        out.drain = true;
        return out;
      }
    }

    // Buttons a skill created are handled deterministically, without the model.
    if ((m.kind === "button" || m.kind === "list") && m.payloadId) {
      const pack = this.o.packs.find((p) => m.payloadId!.startsWith(p.name + ":"));
      if (pack?.onButton) {
        const contact = this.db.exec<{ verified: number }>(`SELECT verified FROM contacts WHERE id = ?`, contactId)[0];
        const ctx: ToolContext = {
          db: this.db, now, timezone: this.profile().timezone, contactId, conversationId: conv.id,
          contactVerified: !!contact?.verified, channel: m.channel, idempotencyKey: `button:${extId}`,
        };
        const outcome = pack.onButton(m.payloadId, ctx);
        if (outcome) {
          if (outcome.reply) this.queueOutbound(conv.id, "agent", outcome.reply, null);
          if (outcome.historyNote) {
            this.insertMessage(conv.id, { direction: "out", author: "system", kind: "note", text: outcome.historyNote, at: now });
          }
          if (outcome.continueWithAgent && conv.mode === "agent") out.newTurn = this.upsertTurn(conv.id, m.channel, now);
          // Fully handled by the pack: keep it out of later agent bursts.
          else if (!outcome.continueWithAgent) this.db.exec(`UPDATE messages SET status = 'handled' WHERE id = ?`, msg.id);
          return out;
        }
      }
    }
    if (conv.mode === "agent") out.newTurn = this.upsertTurn(conv.id, m.channel, now);
    return out;
  }

  private resolveContact(channel: Channel, externalUserId: string, phone: string | undefined, profileName: string | undefined, now: number): string {
    const ident = this.db.exec<{ contact_id: string }>(
      `SELECT contact_id FROM contact_identities WHERE channel = ? AND external_user_id = ?`, channel, externalUserId)[0];
    if (ident) {
      if (phone) this.db.exec(`UPDATE contacts SET phone = ? WHERE id = ?`, phone, ident.contact_id);
      if (profileName) this.db.exec(`UPDATE contacts SET profile_name = ? WHERE id = ?`, profileName, ident.contact_id);
      return ident.contact_id;
    }
    const id = newId("ct");
    this.db.exec(`INSERT INTO contacts (id, verified, phone, profile_name, created_at) VALUES (?, ?, ?, ?, ?)`,
      id, channel === "whatsapp" ? 1 : 0, phone ?? null, profileName ?? null, now);
    this.db.exec(`INSERT INTO contact_identities (channel, external_user_id, contact_id) VALUES (?, ?, ?)`, channel, externalUserId, id);
    return id;
  }

  private openConversation(contactId: string, channel: Channel, now: number): ConvRow {
    const existing = this.db.exec<ConvRow>(
      `SELECT * FROM conversations WHERE contact_id = ? AND channel = ? ORDER BY created_at DESC LIMIT 1`, contactId, channel)[0];
    if (existing) return existing;
    const id = newId("cv");
    this.db.exec(`INSERT INTO conversations (id, contact_id, channel, mode, mode_changed_at, created_at) VALUES (?, ?, ?, 'agent', ?, ?)`,
      id, contactId, channel, now, now);
    return this.conv(id)!;
  }

  private conv(id: string): ConvRow | undefined { return this.db.exec<ConvRow>(`SELECT * FROM conversations WHERE id = ?`, id)[0]; }

  private insertMessage(conversationId: string, m: {
    direction: "in" | "out"; author: "customer" | "agent" | "staff" | "app" | "system"; kind: string; text: string | null;
    payloadId?: string | null; mediaId?: string | null; externalId?: string | null; status?: string | null;
    turnId?: string | null; at: number; bumpActivity?: boolean;
  }): MsgRow {
    const seq = this.db.exec<{ last_seq: number }>(
      `UPDATE conversations SET last_seq = last_seq + 1 WHERE id = ? RETURNING last_seq`, conversationId)[0]!.last_seq;
    if (m.bumpActivity) this.db.exec(`UPDATE conversations SET last_activity_seq = ? WHERE id = ?`, seq, conversationId);
    const id = newId("msg");
    this.db.exec(
      `INSERT INTO messages (id, conversation_id, seq, direction, author, kind, text, payload_id, media_id, external_id, status, turn_id, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, conversationId, seq, m.direction, m.author, m.kind, m.text, m.payloadId ?? null, m.mediaId ?? null,
      m.externalId ?? null, m.status ?? null, m.turnId ?? null, m.at);
    return this.db.exec<MsgRow>(`SELECT * FROM messages WHERE id = ?`, id)[0]!;
  }

  private publicMessage(m: MsgRow) {
    return { id: m.id, seq: m.seq, direction: m.direction, author: m.author, kind: m.kind, text: m.text, status: m.status, at: m.at };
  }

  /** Message row + outbox row in the caller's transaction. */
  private queueOutbound(conversationId: string, author: "agent" | "staff" | "system", content: OutboundContent, turnId: string | null, bumpActivity = false): MsgRow {
    const now = this.o.clock();
    const msg = this.insertMessage(conversationId, {
      direction: "out", author, kind: content.type, text: contentText(content), status: "queued", turnId, at: now, bumpActivity,
    });
    this.db.exec(
      `INSERT INTO outbox (id, conversation_id, message_id, content, status, attempts, next_at, created_at) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?)`,
      newId("ob"), conversationId, msg.id, JSON.stringify(content), now, now);
    return msg;
  }

  private flag(conversationId: string, reason: string): void {
    this.db.exec(`UPDATE conversations SET needs_person = 1, needs_reason = ? WHERE id = ?`, reason, conversationId);
    this.o.webPush(conversationId, { type: "needs_person", audience: "staff", conversationId, reason });
  }

  /** Debounce: one pending turn per conversation. Returns true when a new turn row was created. */
  private upsertTurn(conversationId: string, channel: Channel, now: number): boolean {
    // A running turn will be fenced out at commit and reschedules itself (or the watchdog does).
    if (this.db.exec(`SELECT 1 FROM turns WHERE conversation_id = ? AND status = 'running'`, conversationId).length) return false;
    const pending = this.db.exec<TurnRow>(`SELECT * FROM turns WHERE conversation_id = ? AND status = 'pending'`, conversationId)[0];
    if (pending) {
      const due = Math.min(now + LIMITS.debounceMs[channel], pending.first_at + LIMITS.debounceCapMs[channel]);
      this.db.exec(`UPDATE turns SET due_at = ? WHERE id = ?`, due, pending.id);
      return false;
    }
    this.db.exec(`INSERT INTO turns (id, conversation_id, status, due_at, first_at, attempts) VALUES (?, ?, 'pending', ?, ?, 0)`,
      newId("turn"), conversationId, now + LIMITS.debounceMs[channel], now);
    return true;
  }

  private setMode(conversationId: string, mode: ConversationMode, now: number): void {
    this.db.exec(`UPDATE conversations SET mode = ?, mode_changed_at = ? WHERE id = ?`, mode, now, conversationId);
    if (mode === "human") {
      this.db.exec(`INSERT OR REPLACE INTO jobs (id, kind, due_at, payload, done) VALUES (?, 'auto_resume', ?, ?, 0)`,
        `auto_resume:${conversationId}`, now + this.autoResumeMs(), JSON.stringify({ conversationId }));
    }
    if (mode !== "agent") this.db.exec(`UPDATE turns SET status = 'discarded' WHERE conversation_id = ? AND status = 'pending'`, conversationId);
    this.o.webPush(conversationId, { type: "mode", audience: "staff", conversationId, mode });
  }
  private autoResumeMs(): number { return this.getSetting<number>("autoResumeMs", LIMITS.autoResumeMs); }

  private ingestEcho(e: EchoMessage): void {
    const now = this.o.clock();
    if (this.db.exec(`SELECT 1 FROM seen_deliveries WHERE id = ?`, e.externalId).length) return;
    this.db.exec(`INSERT INTO seen_deliveries (id, at) VALUES (?, ?)`, e.externalId, now);
    const contactId = this.resolveContact("whatsapp", e.toExternalUserId, undefined, undefined, now);
    const conv = this.openConversation(contactId, "whatsapp", now);
    const norm = normaliseText(e.text);
    const auto = norm !== "" && this.getSetting<string[]>("autoReplies", []).some((a) => normaliseText(a) === norm);
    // A saved auto-reply (greeting, away message) is not the owner taking over: it does not move the fence.
    const msg = this.insertMessage(conv.id, {
      direction: "out", author: "app", kind: auto ? "auto_reply" : "text", text: e.text ?? null,
      externalId: e.externalId, status: "sent", at: e.timestamp, bumpActivity: !auto,
    });
    if (!auto) {
      this.db.exec(`UPDATE conversations SET last_staff_at = ? WHERE id = ?`, now, conv.id);
      this.setMode(conv.id, "human", now);
    }
    this.o.webPush(conv.id, { type: "message", audience: "staff", conversationId: conv.id, message: this.publicMessage(msg) });
  }

  private applyStatus(s: DeliveryStatus): void {
    const now = this.o.clock();
    const ob = (s.outboxId ? this.db.exec<OutboxRow>(`SELECT * FROM outbox WHERE id = ?`, s.outboxId)[0] : undefined)
      ?? this.db.exec<OutboxRow>(`SELECT * FROM outbox WHERE external_id = ?`, s.externalId)[0];
    if (ob) {
      if (s.status === "failed") {
        this.db.exec(`UPDATE outbox SET status = 'failed', error = ?, external_id = COALESCE(external_id, ?) WHERE id = ?`,
          `status_failed:${s.errorCode ?? ""}`, s.externalId, ob.id);
        if (ob.message_id) this.db.exec(`UPDATE messages SET status = 'failed' WHERE id = ?`, ob.message_id);
        this.flag(ob.conversation_id, "send_failed");
      } else {
        // A status webhook settles an ambiguous send: it did go out, never send it again.
        if (ob.status !== "failed") this.db.exec(`UPDATE outbox SET status = 'sent', external_id = ? WHERE id = ?`, s.externalId, ob.id);
        if (ob.message_id) {
          const cur = this.db.exec<{ status: string | null }>(`SELECT status FROM messages WHERE id = ?`, ob.message_id)[0];
          if ((STATUS_RANK[s.status] ?? 0) > (STATUS_RANK[cur?.status ?? "queued"] ?? 0)) {
            this.db.exec(`UPDATE messages SET status = ?, external_id = COALESCE(external_id, ?) WHERE id = ?`, s.status, s.externalId, ob.message_id);
          }
        }
      }
      this.o.webPush(ob.conversation_id, { type: "status", audience: "staff", conversationId: ob.conversation_id, messageId: ob.message_id, status: s.status });
    }
    // Paid vs free, counted once per message.
    if (s.pricing && !this.db.exec(`SELECT 1 FROM seen_deliveries WHERE id = ?`, `price:${s.externalId}`).length) {
      this.db.exec(`INSERT INTO seen_deliveries (id, at) VALUES (?, ?)`, `price:${s.externalId}`, now);
      this.addUsage(s.pricing.billable ? "wa_billable" : "wa_free", 1);
      if (s.pricing.billable) this.addUsage(`wa_billable_${s.pricing.category}`, 1);
    }
  }

  private applyEvent(ev: AccountEvent, hashes?: Map<string, string>): void {
    if (ev.type === "user_changed_id") {
      const ident = (id: string) => this.db.exec<{ contact_id: string }>(
        `SELECT contact_id FROM contact_identities WHERE channel = 'whatsapp' AND external_user_id = ?`, id)[0];
      const oldI = ident(ev.oldExternalUserId);
      const newI = ident(ev.newExternalUserId);
      if (oldI && newI) {
        // Both ids are known: the old id is dead, and everything the old contact had follows the new one.
        this.db.exec(`DELETE FROM contact_identities WHERE channel = 'whatsapp' AND external_user_id = ?`, ev.oldExternalUserId);
        this.mergeContacts(oldI.contact_id, newI.contact_id);
        // TODO: the merged contact now has two WhatsApp conversations; the newest is used, their histories are not joined.
      } else if (oldI) {
        this.db.exec(`UPDATE contact_identities SET external_user_id = ? WHERE channel = 'whatsapp' AND external_user_id = ?`,
          ev.newExternalUserId, ev.oldExternalUserId);
      }
      // An opt-out belongs to the person, not the id: carry it over.
      const oldHash = hashes?.get(ev.oldExternalUserId);
      const newHash = hashes?.get(ev.newExternalUserId);
      if (oldHash && newHash && this.db.exec(`SELECT 1 FROM suppression WHERE hash = ?`, oldHash).length) {
        this.db.exec(`INSERT OR IGNORE INTO suppression (hash, at) VALUES (?, ?)`, newHash, this.o.clock());
      }
    } else if (ev.type === "account_update") {
      this.tenantEvent("account_update", { event: ev.event });
    } else {
      // TODO: also update a templates table once src/meta owns one.
      this.tenantEvent("template_category_update", { templateName: ev.templateName, newCategory: ev.newCategory });
    }
  }

  /** Account-level notice for the owner app. The socket push carries no detail: the app reads GET /events. */
  private tenantEvent(kind: string, detail: unknown): void {
    const now = this.o.clock();
    const row = this.db.exec<{ id: number }>(
      `INSERT INTO tenant_events (at, kind, detail) VALUES (?, ?, ?) RETURNING id`, now, kind, JSON.stringify(detail ?? null))[0];
    this.o.webPush("", { type: "tenant_event", audience: "staff", id: row?.id ?? null, kind, at: now });
  }

  /**
   * Moves everything `fromId` owns to `intoId` and deletes `fromId`: identities, conversations and every pack table
   * that has a contact_id column (bookings, leads ...). Call inside a transaction.
   */
  private mergeContacts(fromId: string, intoId: string): void {
    if (fromId === intoId) return;
    const from = this.db.exec<{ verified: number; phone: string | null; profile_name: string | null }>(
      `SELECT verified, phone, profile_name FROM contacts WHERE id = ?`, fromId)[0];
    if (!from || !this.db.exec(`SELECT 1 FROM contacts WHERE id = ?`, intoId).length) return;
    const tables = this.db.exec<{ name: string; sql: string | null }>(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`);
    for (const t of tables) {
      if (t.name === "contacts" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(t.name) || !/\bcontact_id\b/.test(t.sql ?? "")) continue;
      let hasColumn = true; // the CREATE statement mentions it; confirm with the pragma where the platform allows it
      try {
        hasColumn = this.db.exec<{ name: string }>(`PRAGMA table_info("${t.name}")`).some((c) => c.name === "contact_id");
      } catch { /* keep the answer from sqlite_master */ }
      if (!hasColumn) continue;
      // OR IGNORE: a row that would break a unique constraint stays with the old id instead of failing the merge.
      this.db.exec(`UPDATE OR IGNORE "${t.name}" SET contact_id = ? WHERE contact_id = ?`, intoId, fromId);
    }
    this.db.exec(
      `UPDATE contacts SET verified = MAX(verified, ?), phone = COALESCE(phone, ?), profile_name = COALESCE(profile_name, ?) WHERE id = ?`,
      from.verified, from.phone, from.profile_name, intoId);
    this.db.exec(`DELETE FROM contacts WHERE id = ?`, fromId);
    // TODO: per-contact daily reply counters (usage keys contact_day:<day>:<contactId>) are not carried over.
  }

  /* ================= link codes ================= */

  /** One-time code a web visitor sends from WhatsApp. Only its hash is stored; a new code replaces the conversation's unused one. */
  async createLinkCode(conversationId: string): Promise<{ code: string }> {
    const conv = this.conv(conversationId);
    if (!conv || conv.channel !== "web") throw new Error("link_code_needs_web_conversation");
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const code = [...bytes].map((b) => LINK_CODE_ALPHABET[b % LINK_CODE_ALPHABET.length]).join(""); // 256 % 32 = 0: unbiased
    const hash = await sha256Hex(code);
    const now = this.o.clock();
    this.db.transaction(() => {
      this.db.exec(`DELETE FROM link_codes WHERE (conversation_id = ? AND used_at IS NULL) OR expires_at < ?`, conv.id, now - WA_WINDOW_MS);
      this.db.exec(`INSERT INTO link_codes (code_hash, conversation_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)`,
        hash, conv.id, now + LINK_CODE_TTL_MS, now);
    });
    // TODO: cap codes per conversation per hour at the edge (each call invalidates the previous code, so only one is live).
    return { code };
  }

  /** Inside the ingest transaction. Returns true when a code was consumed and the contacts are linked. */
  private redeemLinkCode(codeHashes: string[], waContactId: string, waConv: ConvRow, now: number): boolean {
    const code = this.db.exec<{ code_hash: string; conversation_id: string }>(
      `SELECT code_hash, conversation_id FROM link_codes WHERE used_at IS NULL AND expires_at > ?
         AND code_hash IN (${codeHashes.map(() => "?").join(",")}) LIMIT 1`, now, ...codeHashes)[0];
    const webConv = code ? this.conv(code.conversation_id) : undefined;
    if (!code || !webConv || webConv.channel !== "web") return false;
    this.db.exec(`UPDATE link_codes SET used_at = ? WHERE code_hash = ?`, now, code.code_hash);
    // The web identity now points at the WhatsApp contact, which is verified: the visitor may read and change their records.
    this.mergeContacts(webConv.contact_id, waContactId);
    this.insertMessage(webConv.id, { direction: "out", author: "system", kind: "note", text: "Visitor verified: linked to their WhatsApp number.", at: now });
    this.insertMessage(waConv.id, { direction: "out", author: "system", kind: "note", text: "Linked to this customer's web chat.", at: now });
    this.queueOutbound(waConv.id, "agent", { type: "text", text: LINK_CONFIRM_TEXT }, null);
    this.o.webPush(webConv.id, { type: "linked", audience: "all", conversationId: webConv.id });
    this.o.webPush(waConv.id, { type: "linked", audience: "staff", conversationId: waConv.id, webConversationId: webConv.id });
    return true;
  }

  /* ================= usage and limits ================= */

  private addUsage(key: string, n: number): void {
    if (!n) return;
    const month = new Date(this.o.clock()).toISOString().slice(0, 7);
    this.db.exec(`INSERT INTO usage (month, key, value) VALUES (?, ?, ?) ON CONFLICT(month, key) DO UPDATE SET value = value + excluded.value`, month, key, n);
  }
  private usageValue(month: string, key: string): number {
    return this.db.exec<{ value: number }>(`SELECT value FROM usage WHERE month = ? AND key = ?`, month, key)[0]?.value ?? 0;
  }
  /** Monthly counters without the internal per-day and per-contact keys (those contain a ":" and never leave the tenant). */
  private usageFor(month: string): Record<string, number> {
    const usage: Record<string, number> = {};
    for (const r of this.db.exec<{ key: string; value: number }>(`SELECT key, value FROM usage WHERE month = ?`, month)) {
      if (!r.key.includes(":")) usage[r.key] = r.value;
    }
    return usage;
  }

  /** Cumulative counters for the current month (UTC). `llm_micro_usd` is the estimated model spend in millionths of a dollar. */
  async usageSnapshot(): Promise<{ month: string; usage: Record<string, number> }> {
    const month = new Date(this.o.clock()).toISOString().slice(0, 7);
    return { month, usage: this.usageFor(month) };
  }

  /** Operator or signup flow (never reachable from the staff API): profile is merged, the other keys are replaced. */
  async configure(patch: { profile?: Partial<TenantProfile>; limits?: TenantLimits; whatsappNumber?: string; autoReplies?: string[] }): Promise<void> {
    this.db.transaction(() => {
      if (patch.profile) this.setSetting("profile", { ...this.getSetting<Partial<TenantProfile>>("profile", {}), ...patch.profile });
      if (patch.limits) this.setSetting("limits", patch.limits);
      if (patch.whatsappNumber !== undefined) this.setSetting("whatsappNumber", String(patch.whatsappNumber).replace(/\D/g, ""));
      if (patch.autoReplies) this.setSetting("autoReplies", patch.autoReplies.filter((s) => typeof s === "string"));
    });
  }

  /**
   * Which cap stops a new turn, or null. A missing, negative or non-numeric cap means no cap; 0 means nothing is allowed.
   * Days and months are UTC.
   */
  private limitHit(conv: ConvRow, now: number): "replies_per_month" | "per_contact_per_day" | "daily_llm_usd" | null {
    const l = this.getSetting<Partial<TenantLimits> | null>("limits", null);
    if (!l || typeof l !== "object") return null;
    const cap = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
    const day = new Date(now).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const monthly = cap(l.repliesPerMonth);
    if (monthly !== null && this.usageValue(month, "replies") >= monthly) return "replies_per_month";
    const usd = cap(l.dailyLlmUsdCap);
    if (usd !== null && this.usageValue(month, `llm_micro_usd_day:${day}`) >= usd * 1_000_000) return "daily_llm_usd";
    const perContact = cap(l.perContactRepliesPerDay);
    if (perContact !== null && this.usageValue(month, `contact_day:${day}:${conv.contact_id}`) >= perContact) return "per_contact_per_day";
    return null;
  }

  /* ================= alarm ================= */

  async alarm(): Promise<void> {
    const now = this.o.clock();
    this.db.transaction(() => this.watchdog(now));
    this.db.transaction(() => this.runJobs(now));
    if (!this.o.circuitOpen?.()) {
      const due = this.db.exec<{ id: string }>(`SELECT id FROM turns WHERE status = 'pending' AND due_at <= ? ORDER BY due_at`, now);
      await Promise.allSettled(due.map((t) => this.runTurn(t.id).then(() => this.drainOutbox())));
    }
    try { await this.runTicks(now); } catch { /* a failing pack job must not stop turns or sends */ }
    this.pruneDailyCounters(now);
    await this.drainOutbox();
    this.scheduleAlarm();
  }

  private hasTickPacks(): boolean {
    return this.o.packs.some((p) => typeof (p as SkillPack & SkillPackJobs).onTick === "function");
  }

  /** About once a minute: ask every pack for timed effects (reminders, hold-expired notices) and deliver each once. */
  private async runTicks(now: number): Promise<void> {
    if (!this.hasTickPacks()) return;
    if (this.lastTickAt !== null && now - this.lastTickAt < TICK_MS) return;
    this.lastTickAt = now;
    const timezone = this.profile().timezone;
    for (const pack of this.o.packs) {
      const jobs = pack as SkillPack & SkillPackJobs;
      if (typeof jobs.onTick !== "function") continue;
      let effects: TickEffect[];
      try {
        effects = this.db.transaction(() => jobs.onTick!({ db: this.db, now, timezone })) ?? [];
      } catch {
        this.db.exec(`INSERT INTO turn_events (at, kind, ms) VALUES (?, 'tick_failed', NULL)`, now);
        continue;
      }
      for (const e of effects) {
        // TODO: if this throws after the pack marked the item as done in onTick, the effect is lost; packs should
        // keep returning an effect until it is old rather than marking it themselves (the engine dedupes).
        try { await this.deliverEffect(e, now); } catch { this.db.exec(`INSERT INTO turn_events (at, kind, ms) VALUES (?, 'tick_effect_failed', NULL)`, now); }
      }
    }
  }

  /** Exactly once per dedupeKey: the sent_effects row and the outbox row are written in one transaction. */
  private async deliverEffect(e: TickEffect, now: number): Promise<void> {
    if (!e || typeof e.dedupeKey !== "string" || !e.dedupeKey || !e.content) return;
    if (this.db.exec(`SELECT 1 FROM sent_effects WHERE dedupe_key = ?`, e.dedupeKey).length) return;
    // Hashes for the opt-out check are computed before the synchronous transaction.
    const idents = this.db.exec<{ channel: Channel; external_user_id: string }>(
      `SELECT channel, external_user_id FROM contact_identities WHERE contact_id = ?`, e.contactId);
    const hashes = await Promise.all(idents.map((i) => sha256Hex(i.external_user_id)));
    this.db.transaction(() => {
      if (this.db.exec(`SELECT 1 FROM sent_effects WHERE dedupe_key = ?`, e.dedupeKey).length) return;
      const latest = (channel?: Channel) => this.db.exec<ConvRow>(
        `SELECT * FROM conversations WHERE contact_id = ? ${channel ? "AND channel = ?" : ""}
         ORDER BY COALESCE(last_customer_at, created_at) DESC LIMIT 1`, e.contactId, ...(channel ? [channel] : []))[0];
      const named = e.conversationId ? this.conv(e.conversationId) : undefined;
      let conv: ConvRow | undefined;
      let outcome = "queued";
      if (named && named.contact_id !== e.contactId) outcome = "dropped_contact_mismatch";
      // A template only exists on WhatsApp, so it goes to the contact's WhatsApp conversation even if the booking was made on the web.
      else if (e.content.type === "template") conv = named?.channel === "whatsapp" ? named : latest("whatsapp");
      else conv = named ?? latest("whatsapp") ?? latest();
      if (outcome === "queued") {
        if (!conv) outcome = e.content.type === "template" ? "dropped_no_whatsapp" : "dropped_no_conversation";
        // Never to a contact who opted out, on any of their identities.
        else if (hashes.some((h) => this.db.exec(`SELECT 1 FROM suppression WHERE hash = ?`, h).length > 0)) outcome = "dropped_suppressed";
        // Outside the 24-hour window WhatsApp accepts only templates.
        else if (conv.channel === "whatsapp" && e.content.type !== "template"
          && !(conv.last_customer_at !== null && now - conv.last_customer_at < WA_WINDOW_MS)) outcome = "dropped_outside_window";
      }
      this.db.exec(`INSERT INTO sent_effects (dedupe_key, at, outcome) VALUES (?, ?, ?)`, e.dedupeKey, now, outcome);
      this.db.exec(`INSERT INTO turn_events (at, kind, ms) VALUES (?, ?, NULL)`, now, `tick_${outcome}`);
      if (outcome === "queued" && conv) {
        this.queueOutbound(conv.id, "agent", e.content, null);
        this.addUsage("tick_sends", 1);
      }
    });
  }

  /** Per-day keys in the usage table are only needed for today's caps. */
  private pruneDailyCounters(now: number): void {
    const day = new Date(now).toISOString().slice(0, 10);
    if (day === this.lastPruneDay) return;
    this.lastPruneDay = day;
    this.db.exec(`DELETE FROM usage WHERE (key LIKE 'contact_day:%' AND key < ?) OR (key LIKE 'llm_micro_usd_day:%' AND key < ?)`,
      `contact_day:${day}:`, `llm_micro_usd_day:${day}`);
  }

  /** Turns left running by a deploy or eviction go back to pending; the journal stops tools running twice. */
  private watchdog(now: number): void {
    const stuck = this.db.exec<TurnRow>(`SELECT * FROM turns WHERE status = 'running' AND started_at <= ?`, now - WATCHDOG_MS);
    for (const t of stuck) {
      if (t.attempts + 1 >= MAX_TURN_ATTEMPTS) {
        this.db.exec(`UPDATE turns SET status = 'failed', attempts = attempts + 1 WHERE id = ?`, t.id);
        this.flag(t.conversation_id, "agent_unavailable");
      } else {
        this.db.exec(`UPDATE turns SET status = 'pending', due_at = ?, attempts = attempts + 1, started_at = NULL WHERE id = ?`, now, t.id);
      }
      this.db.exec(`INSERT INTO turn_events (at, kind, ms) VALUES (?, 'watchdog_reset', NULL)`, now);
    }
  }

  private runJobs(now: number): void {
    const jobs = this.db.exec<{ id: string; kind: string; payload: string | null }>(
      `SELECT id, kind, payload FROM jobs WHERE done = 0 AND due_at <= ? ORDER BY due_at`, now);
    for (const j of jobs) {
      let payload: Record<string, unknown> = {};
      try { payload = j.payload ? JSON.parse(j.payload) : {}; } catch { /* ignore */ }
      if (j.kind === "auto_resume") {
        const c = this.conv(String(payload.conversationId ?? ""));
        if (c && c.mode === "human") {
          const resumeAt = Math.max(c.mode_changed_at, c.last_staff_at ?? 0) + this.autoResumeMs();
          if (resumeAt > now) { this.db.exec(`UPDATE jobs SET due_at = ? WHERE id = ?`, resumeAt, j.id); continue; }
          this.setMode(c.id, "agent", now);
          this.insertMessage(c.id, { direction: "out", author: "system", kind: "note", text: "Assistant resumed automatically.", at: now });
          this.resumeIfUnanswered(c.id, now);
        }
      }
      // Hold expiry and reminders are pack jobs now: see runTicks (SkillPackJobs.onTick).
      // TODO(export): no export job yet. Usage is pulled by the edge through usageSnapshot().
      this.db.exec(`UPDATE jobs SET done = 1 WHERE id = ?`, j.id);
    }
  }

  /** Schedule a job; exposed for packs/edge wiring. */
  addJob(kind: string, dueAt: number, payload: unknown, id: string = newId("job")): string {
    this.db.exec(`INSERT OR REPLACE INTO jobs (id, kind, due_at, payload, done) VALUES (?, ?, ?, ?, 0)`, id, kind, dueAt, JSON.stringify(payload ?? {}));
    this.scheduleAlarm();
    return id;
  }

  private scheduleAlarm(): void {
    const now = this.o.clock();
    const one = (sql: string, ...p: unknown[]) => this.db.exec<{ t: number | null }>(sql, ...p)[0]?.t ?? null;
    const c: number[] = [];
    const turn = one(`SELECT MIN(due_at) AS t FROM turns WHERE status = 'pending'`);
    if (turn !== null) c.push(this.o.circuitOpen?.() ? Math.max(turn, now + 30_000) : turn);
    const running = one(`SELECT MIN(started_at) AS t FROM turns WHERE status = 'running'`);
    if (running !== null) c.push(running + WATCHDOG_MS);
    const ob = one(`SELECT MIN(next_at) AS t FROM outbox WHERE status IN ('queued','sending','awaiting_status')`);
    if (ob !== null) c.push(ob <= now && this.bucket.tokens < 1 ? now + Math.ceil(1000 / LIMITS.whatsappSendsPerSecond) : ob);
    const job = one(`SELECT MIN(due_at) AS t FROM jobs WHERE done = 0`);
    if (job !== null) c.push(job);
    // Heartbeat for pack jobs (reminders, hold expiry). Only when a pack has onTick: everything else above is
    // scheduled exactly, so a tenant without timed jobs needs no heartbeat.
    if (this.hasTickPacks()) {
      const last = one(`SELECT MAX(MAX(COALESCE(last_customer_at, 0), COALESCE(last_staff_at, 0), created_at)) AS t FROM conversations`);
      const interval = last !== null && now - last < ACTIVE_WINDOW_MS ? TICK_MS : IDLE_TICK_MS;
      c.push(Math.max(now, (this.lastTickAt ?? now - interval) + interval));
    }
    if (c.length) this.o.setAlarm(Math.min(...c));
  }

  /** After a person hands the conversation back: answer a customer message that is still waiting, unless it is stale. */
  private resumeIfUnanswered(conversationId: string, now: number): void {
    const conv = this.conv(conversationId);
    if (!conv || conv.mode !== "agent") return;
    const last = this.burstRows(conv.id).at(-1);
    if (last && now - last.at <= LIMITS.staleInboundMs) this.upsertTurn(conv.id, conv.channel, now);
  }

  /* ================= turns ================= */

  /** Customer messages not yet answered: everything after the last agent turn reply, staff message or app echo. */
  private burstRows(conversationId: string): MsgRow[] {
    return this.db.exec<MsgRow>(
      `SELECT * FROM messages WHERE conversation_id = ? AND author = 'customer' AND kind <> 'reaction' AND COALESCE(status, '') <> 'handled'
         AND seq > COALESCE((SELECT MAX(seq) FROM messages WHERE conversation_id = ?
               AND (author = 'staff' OR (author = 'app' AND kind <> 'auto_reply') OR (author = 'agent' AND turn_id IS NOT NULL))), 0)
       ORDER BY at, seq`, conversationId, conversationId);
  }

  private journal(): ToolJournal {
    const db = this.db;
    return {
      get(key) {
        const r = db.exec<{ result: string }>(`SELECT result FROM tool_journal WHERE key = ?`, key)[0];
        return r ? (JSON.parse(r.result) as ToolResult) : undefined;
      },
      put(key, tool, result) {
        db.exec(`INSERT INTO tool_journal (key, tool, result) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING`, key, tool, JSON.stringify(result));
      },
    };
  }

  async runTurn(turnId: string): Promise<void> {
    const startedAt = this.o.clock();
    const input = this.db.transaction((): TurnInput | null => {
      const turn = this.db.exec<TurnRow>(`SELECT * FROM turns WHERE id = ?`, turnId)[0];
      if (!turn || turn.status !== "pending") return null;
      const conv = this.conv(turn.conversation_id);
      const burst = conv ? this.burstRows(conv.id) : [];
      if (!conv || conv.mode !== "agent" || burst.length === 0) {
        this.db.exec(`UPDATE turns SET status = 'discarded' WHERE id = ?`, turnId);
        return null;
      }
      // Plan caps and the daily spend breaker: no model call. A person is told once per conversation.
      const limit = this.limitHit(conv, startedAt);
      if (limit) {
        this.db.exec(`UPDATE turns SET status = 'discarded' WHERE id = ?`, turnId);
        this.db.exec(`INSERT INTO turn_events (at, kind, ms) VALUES (?, ?, NULL)`, startedAt, `turn_blocked:${limit}`);
        if (!(conv.needs_person && conv.needs_reason === "limit")) this.flag(conv.id, "limit");
        if (limit !== "per_contact_per_day") {
          const iso = new Date(startedAt).toISOString();
          const detail = JSON.stringify({ limit, period: limit === "replies_per_month" ? iso.slice(0, 7) : iso.slice(0, 10) });
          if (!this.db.exec(`SELECT 1 FROM tenant_events WHERE kind = 'limit_reached' AND detail = ?`, detail).length) {
            this.tenantEvent("limit_reached", JSON.parse(detail));
          }
        }
        return null;
      }
      this.db.exec(`UPDATE turns SET status = 'running', started_seq = ?, started_at = ? WHERE id = ?`, conv.last_activity_seq, startedAt, turnId);
      const contact = this.db.exec<{ verified: number; profile_name: string | null; phone: string | null }>(
        `SELECT verified, profile_name, phone FROM contacts WHERE id = ?`, conv.contact_id)[0];
      const ident = this.db.exec<{ external_user_id: string }>(
        `SELECT external_user_id FROM contact_identities WHERE contact_id = ? AND channel = ?`, conv.contact_id, conv.channel)[0];
      const burstIds = new Set(burst.map((b) => b.id));
      // History excludes the burst itself, so the agent never sees a message twice.
      const recent = this.db.exec<MsgRow>(
        `SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?`, conv.id, LIMITS.historyTurns + burst.length);
      const history: HistoryEntry[] = recent.filter((r) => !burstIds.has(r.id)).slice(0, LIMITS.historyTurns).reverse().map((r) => ({
        role: r.author === "customer" ? "customer" : r.author === "agent" ? "agent" : r.author === "system" ? "note" : "staff",
        text: r.text ?? `[${r.kind}]`, at: r.at,
      }));
      const profile = this.profile();
      const prefix = conv.channel === "web" ? `web:${ident?.external_user_id ?? ""}:` : "";
      return {
        turnId, profile, packs: this.o.packs, history,
        burst: burst.map((b): InboundMessage => ({
          externalId: (b.external_id ?? b.id).slice(prefix && (b.external_id ?? "").startsWith(prefix) ? prefix.length : 0),
          channel: conv.channel, externalUserId: ident?.external_user_id ?? "",
          ...(contact?.phone ? { phone: contact.phone } : {}), timestamp: b.at, kind: b.kind as InboundMessage["kind"],
          ...(b.text !== null ? { text: b.text } : {}), ...(b.payload_id ? { payloadId: b.payload_id } : {}),
          ...(b.media_id ? { mediaId: b.media_id } : {}),
        })),
        toolContext: {
          db: this.db, now: startedAt, timezone: profile.timezone, contactId: conv.contact_id, conversationId: conv.id,
          contactVerified: !!contact?.verified, channel: conv.channel,
        },
        ...(contact?.profile_name ? { profileName: contact.profile_name } : {}),
      };
    });
    if (!input) return;

    let result: TurnResult;
    try {
      result = await this.o.agent.runTurn(input, this.journal());
    } catch {
      result = { outcome: "retry_later", reason: "agent_threw", usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 0 } };
    }
    this.db.transaction(() => this.commitTurn(turnId, startedAt, result));
  }

  /** The fence. One transaction: the reply goes out only if nothing newer happened since the turn started. */
  private commitTurn(turnId: string, startedAt: number, result: TurnResult): void {
    const now = this.o.clock();
    const turn = this.db.exec<TurnRow>(`SELECT * FROM turns WHERE id = ?`, turnId)[0];
    // The watchdog took this run away (or it was already settled): this draft has no authority.
    if (!turn || turn.status !== "running" || turn.started_at !== startedAt) return;
    const conv = this.conv(turn.conversation_id)!;
    const u = result.usage;
    this.addUsage("input_tokens", u.inputTokens); this.addUsage("output_tokens", u.outputTokens);
    this.addUsage("cache_read_tokens", u.cacheReadTokens); this.addUsage("cache_write_tokens", u.cacheWriteTokens);
    this.addUsage("model_calls", u.modelCalls);
    const day = new Date(now).toISOString().slice(0, 10);
    const microUsd = estimateMicroUsd(u);
    this.addUsage("llm_micro_usd", microUsd); this.addUsage(`llm_micro_usd_day:${day}`, microUsd);
    const event = (kind: string) => this.db.exec(`INSERT INTO turn_events (at, kind, ms) VALUES (?, ?, ?)`, now, kind, now - startedAt);

    if (conv.mode !== "agent" || conv.last_activity_seq !== turn.started_seq) {
      this.db.exec(`UPDATE turns SET status = 'discarded' WHERE id = ?`, turnId);
      event("turn_discarded");
      if (conv.mode === "agent" && this.burstRows(conv.id).length) this.upsertTurn(conv.id, conv.channel, now);
      return;
    }

    if (result.outcome === "retry_later") {
      const attempts = turn.attempts + 1;
      if (attempts >= MAX_TURN_ATTEMPTS) {
        this.db.exec(`UPDATE turns SET status = 'failed', attempts = ? WHERE id = ?`, attempts, turnId);
        this.flag(conv.id, "agent_unavailable");
        event("turn_failed");
      } else {
        const due = now + 60_000 + Math.floor((this.o.random ?? Math.random)() * 60_000);
        this.db.exec(`UPDATE turns SET status = 'pending', attempts = ?, due_at = ?, started_at = NULL WHERE id = ?`, attempts, due, turnId);
        event("turn_retry_later");
      }
      return;
    }

    this.db.exec(`UPDATE turns SET status = 'done' WHERE id = ?`, turnId);
    event(`turn_${result.outcome}:${result.reason}`.slice(0, 80));
    if (result.outcome === "reply" && result.reply) {
      this.queueOutbound(conv.id, "agent", result.reply, turnId);
      this.addUsage("replies", 1); this.addUsage(`replies_${conv.channel}`, 1);
      this.addUsage(`contact_day:${day}:${conv.contact_id}`, 1);
    }
    if (result.outcome === "handover" || result.handover) {
      const reason: HandoverReason = result.handover?.reasonCode ?? "other";
      this.setMode(conv.id, "human", now);
      this.insertMessage(conv.id, { direction: "out", author: "system", kind: "note", text: `Handed over to the team (${reason}).`, turnId, at: now });
      if (result.outcome === "handover") {
        const text = this.getSetting<string>("handoverText", DEFAULT_HANDOVER_TEXT);
        const content: OutboundContent | null = result.reply ?? (text ? { type: "text", text } : null);
        if (content) this.queueOutbound(conv.id, "agent", content, turnId);
      }
      this.flag(conv.id, `handover:${reason}`);
      this.o.webPush(conv.id, { type: "handover", audience: "staff", conversationId: conv.id, reason });
    }
  }

  /* ================= outbox ================= */

  private takeToken(now: number): boolean {
    const rate = LIMITS.whatsappSendsPerSecond;
    this.bucket.tokens = Math.min(rate, this.bucket.tokens + (Math.max(0, now - this.bucket.at) / 1000) * rate);
    this.bucket.at = now;
    if (this.bucket.tokens < 1) return false;
    this.bucket.tokens -= 1;
    return true;
  }

  async drainOutbox(): Promise<void> {
    const now = this.o.clock();
    const due = this.db.exec<OutboxRow>(
      `SELECT * FROM outbox WHERE status IN ('queued','sending','awaiting_status') AND next_at <= ? ORDER BY created_at, rowid`, now);
    for (const row of due) {
      const conv = this.conv(row.conversation_id);
      if (!conv) { this.db.exec(`UPDATE outbox SET status = 'failed', error = 'no_conversation' WHERE id = ?`, row.id); continue; }
      const content = JSON.parse(row.content) as OutboundContent;
      const msg = row.message_id ? this.db.exec<MsgRow>(`SELECT * FROM messages WHERE id = ?`, row.message_id)[0] : undefined;

      if (conv.channel === "web") {
        this.db.transaction(() => {
          this.db.exec(`UPDATE outbox SET status = 'sent' WHERE id = ?`, row.id);
          if (msg) this.db.exec(`UPDATE messages SET status = 'sent' WHERE id = ?`, msg.id);
        });
        this.o.webPush(conv.id, { type: "message", audience: "all", conversationId: conv.id, content, message: msg ? { ...this.publicMessage(msg), status: "sent" } : null });
        continue;
      }

      const fail = (error: string) => this.db.transaction(() => {
        this.db.exec(`UPDATE outbox SET status = 'failed', error = ? WHERE id = ?`, error, row.id);
        if (msg) this.db.exec(`UPDATE messages SET status = 'failed' WHERE id = ?`, msg.id);
        this.flag(conv.id, "send_failed");
      });
      if (!this.o.whatsapp) { fail("no_sender"); continue; }
      const ident = this.db.exec<{ external_user_id: string; phone: string | null }>(
        `SELECT i.external_user_id, c.phone FROM contact_identities i JOIN contacts c ON c.id = i.contact_id
         WHERE i.contact_id = ? AND i.channel = 'whatsapp'`, conv.contact_id)[0];
      if (!ident) { fail("no_identity"); continue; }
      // Opt-outs: templates never; other content only inside a conversation the customer reopened.
      const hash = await sha256Hex(ident.external_user_id);
      if (this.db.exec(`SELECT 1 FROM suppression WHERE hash = ?`, hash).length
        && (content.type === "template" || !(this.conv(conv.id)?.reopened_after_optout || row.bypass_suppression))) { fail("suppressed"); continue; }
      if (!this.takeToken(this.o.clock())) break; // 20 a second; the alarm picks the rest up

      // Claim the row; a concurrent drain or a crash mid-send is then treated like an ambiguous send.
      const claimed = this.db.exec(
        `UPDATE outbox SET status = 'sending', next_at = ? WHERE id = ? AND status IN ('queued','sending','awaiting_status') AND next_at <= ? RETURNING id`,
        now + AMBIGUOUS_WAIT_MS, row.id, now);
      if (!claimed.length) continue;

      let res: Awaited<ReturnType<WhatsAppSender["send"]>>;
      try {
        res = await this.o.whatsapp.send({ externalUserId: ident.external_user_id, ...(ident.phone ? { phone: ident.phone } : {}) }, content, { outboxId: row.id });
      } catch {
        res = { ok: false, kind: "ambiguous", message: "send threw" };
      }
      const after = this.o.clock();
      this.db.transaction(() => {
        const cur = this.db.exec<OutboxRow>(`SELECT * FROM outbox WHERE id = ?`, row.id)[0];
        if (!cur || cur.status !== "sending") return; // a status webhook settled it meanwhile
        if (res.ok) {
          this.db.exec(`UPDATE outbox SET status = 'sent', external_id = ? WHERE id = ?`, res.externalId, row.id);
          if (msg) this.db.exec(`UPDATE messages SET status = 'sent', external_id = COALESCE(external_id, ?) WHERE id = ? AND status = 'queued'`, res.externalId, msg.id);
          this.o.webPush(conv.id, { type: "status", audience: "staff", conversationId: conv.id, messageId: row.message_id, status: "sent" });
        } else if (res.kind === "permanent") {
          this.db.exec(`UPDATE outbox SET status = 'failed', error = ? WHERE id = ?`, `permanent:${res.code ?? ""}`, row.id);
          if (msg) this.db.exec(`UPDATE messages SET status = 'failed' WHERE id = ?`, msg.id);
          this.flag(conv.id, "send_failed");
        } else {
          const attempts = cur.attempts + 1;
          const backoff = SEND_BACKOFF_MS[attempts - 1];
          if (backoff === undefined) {
            this.db.exec(`UPDATE outbox SET status = 'failed', attempts = ?, error = ? WHERE id = ?`, attempts, `gave_up:${res.kind}:${res.code ?? ""}`, row.id);
            if (msg) this.db.exec(`UPDATE messages SET status = 'failed' WHERE id = ?`, msg.id);
            this.flag(conv.id, "send_failed");
          } else if (res.kind === "ambiguous") {
            // Maybe it went out: wait for the status webhook before trying again.
            this.db.exec(`UPDATE outbox SET status = 'awaiting_status', attempts = ?, next_at = ?, error = 'ambiguous' WHERE id = ?`, attempts, after + AMBIGUOUS_WAIT_MS, row.id);
          } else {
            this.db.exec(`UPDATE outbox SET status = 'queued', attempts = ?, next_at = ?, error = ? WHERE id = ?`, attempts, after + backoff, `retryable:${res.code ?? ""}`, row.id);
          }
        }
      });
    }
    this.scheduleAlarm();
  }

  /* ================= staff API ================= */

  async staffRequest(staff: StaffIdentity, method: string, path: string, body: unknown): Promise<Res> {
    const m = method.toUpperCase();
    const [rawPath = "", qs = ""] = path.split("?");
    const query: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(qs)) query[k] = v;
    if (m === "GET" && body && typeof body === "object") for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) query[k] ??= String(v);
    const seg = rawPath.split("/").filter(Boolean);
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const now = this.o.clock();

    if (!["owner", "agent", "viewer"].includes(staff.role)) return { status: 403, body: { error: "forbidden" } };
    if (m !== "GET" && staff.role === "viewer") return { status: 403, body: { error: "read_only" } };

    if (seg[0] === "conversations") {
      if (seg.length === 1 && m === "GET") return this.listConversations(query);
      const conv = seg[1] ? this.conv(seg[1]) : undefined;
      if (!conv) return { status: 404, body: { error: "not_found" } };
      if (seg.length === 2 && m === "GET") return { status: 200, body: { conversation: conv } };
      if (seg[2] === "messages" && m === "GET") {
        const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 500);
        const before = Number(query.before_seq) || Number.MAX_SAFE_INTEGER;
        const rows = this.db.exec<MsgRow>(
          `SELECT * FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`, conv.id, before, limit).reverse();
        return { status: 200, body: { conversation: { id: conv.id, mode: conv.mode, channel: conv.channel, needs_person: !!conv.needs_person }, messages: rows.map((r) => this.publicMessage(r)) } };
      }
      if (seg[2] === "messages" && m === "POST") {
        const text = typeof b.text === "string" ? b.text.trim() : "";
        if (!text) return { status: 400, body: { error: "text_required" } };
        const msg = this.db.transaction(() => {
          // Bumps the fence: any running turn for this conversation is discarded at commit.
          const row = this.queueOutbound(conv.id, "staff", { type: "text", text }, null, true);
          this.db.exec(`UPDATE conversations SET last_staff_at = ?, needs_person = 0, needs_reason = NULL WHERE id = ?`, now, conv.id);
          this.setMode(conv.id, "human", now);
          return row;
        });
        this.o.webPush(conv.id, { type: "message", audience: "staff", conversationId: conv.id, message: this.publicMessage(msg), by: staff.userId });
        await this.drainOutbox();
        return { status: 201, body: { message: this.publicMessage(msg) } };
      }
      if (seg[2] === "mode" && m === "POST") {
        const mode = b.mode;
        if (mode !== "agent" && mode !== "human" && mode !== "paused") return { status: 400, body: { error: "bad_mode" } };
        this.db.transaction(() => {
          this.setMode(conv.id, mode, now);
          if (mode === "human") this.db.exec(`UPDATE conversations SET last_staff_at = ? WHERE id = ?`, now, conv.id);
          if (mode === "agent") {
            this.db.exec(`UPDATE conversations SET needs_person = 0, needs_reason = NULL WHERE id = ?`, conv.id);
            this.resumeIfUnanswered(conv.id, now);
          }
        });
        this.scheduleAlarm();
        return { status: 200, body: { id: conv.id, mode } };
      }
      if (seg[2] === "link-code" && m === "POST") {
        if (conv.channel !== "web") return { status: 400, body: { error: "web_conversation_required" } };
        const { code } = await this.createLinkCode(conv.id);
        const number = String(this.getSetting<unknown>("whatsappNumber", "") ?? "").replace(/\D/g, "");
        return {
          status: 201,
          body: {
            code, expiresAt: now + LINK_CODE_TTL_MS,
            ...(number ? { url: `https://wa.me/${number}?text=${encodeURIComponent(`${LINK_PREFILL} ${code}`)}` } : {}),
          },
        };
      }
      return { status: 405, body: { error: "method_not_allowed" } };
    }

    if (seg[0] === "settings" && seg.length === 1) {
      if (m === "GET") {
        const out: Record<string, unknown> = {};
        for (const r of this.db.exec<{ key: string; json: string }>(`SELECT key, json FROM settings`)) {
          try { out[r.key] = JSON.parse(r.json); } catch { /* skip */ }
        }
        return { status: 200, body: { settings: out } };
      }
      if (m === "PUT") {
        if (staff.role !== "owner") return { status: 403, body: { error: "owner_only" } };
        // "limits" comes from the plan: only configure() (operator / billing) may write it.
        this.db.transaction(() => { for (const [k, v] of Object.entries(b)) if (k !== "limits") this.setSetting(k, v); });
        return { status: 200, body: { ok: true } };
      }
      return { status: 405, body: { error: "method_not_allowed" } };
    }

    if (seg[0] === "usage" && seg.length === 1 && m === "GET") {
      const month = query.month ?? new Date(now).toISOString().slice(0, 7);
      const usage = this.usageFor(month);
      return { status: 200, body: { month, usage, estimatedLlmUsd: (usage.llm_micro_usd ?? 0) / 1_000_000, limits: this.getSetting<TenantLimits | null>("limits", null) } };
    }

    if (seg[0] === "events" && seg.length === 1 && m === "GET") {
      const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
      const rows = this.db.exec<{ id: number; at: number; kind: string; detail: string | null }>(
        `SELECT id, at, kind, detail FROM tenant_events WHERE id > ? ORDER BY id DESC LIMIT ?`, Number(query.after_id) || 0, limit);
      const events = rows.map((r) => {
        let detail: unknown = null;
        try { detail = r.detail ? JSON.parse(r.detail) : null; } catch { /* skip */ }
        return { id: r.id, at: r.at, kind: r.kind, detail };
      });
      return { status: 200, body: { events } };
    }

    // EXTENSION POINT (domainRoutes): /items, /bookings, /staff, /leads are served by handlers injected by src/edge.
    const route = seg[0] ? this.o.domainRoutes?.[`/${seg[0]}`] : undefined;
    if (route) {
      if (m !== "GET" && seg[0] === "staff" && staff.role !== "owner") return { status: 403, body: { error: "owner_only" } };
      return route({ staff, method: m, path: rawPath, query, body, db: this.db, now });
    }
    return { status: 404, body: { error: "not_found" } };
  }

  /* ================= web visitor ================= */

  /**
   * What the visitor of one web conversation may see: customer, agent and staff messages only. Never system notes,
   * app echoes, failed sends or anything from another conversation (afterId from elsewhere is ignored).
   */
  async visitorMessages(conversationId: string, afterId?: string): Promise<{ messages: VisitorMessage[] }> {
    const conv = this.conv(conversationId);
    if (!conv || conv.channel !== "web") return { messages: [] };
    const afterSeq = afterId
      ? this.db.exec<{ seq: number }>(`SELECT seq FROM messages WHERE id = ? AND conversation_id = ?`, afterId, conv.id)[0]?.seq ?? 0
      : 0;
    const rows = this.db.exec<MsgRow & { ob_content: string | null }>(
      `SELECT m.*, (SELECT o.content FROM outbox o WHERE o.message_id = m.id LIMIT 1) AS ob_content
       FROM messages m
       WHERE m.conversation_id = ? AND m.seq > ? AND m.author IN ('customer','agent','staff')
         AND m.kind NOT IN ('reaction','note') AND COALESCE(m.status, '') <> 'failed'
       ORDER BY m.seq LIMIT 200`, conv.id, afterSeq);
    const messages: VisitorMessage[] = [];
    for (const r of rows) {
      const author = r.author as VisitorMessage["author"];
      let content: OutboundContent | null = null;
      if (r.direction === "out" && r.ob_content) { try { content = JSON.parse(r.ob_content) as OutboundContent; } catch { content = null; } }
      if (content?.type === "buttons") {
        const buttons: Button[] = content.buttons.map((b) => ({ id: b.id, title: b.title }));
        messages.push({ id: r.id, author, kind: "buttons", text: content.text, buttons, at: r.at });
      } else if (content?.type === "list") {
        const listRows: ListRow[] = content.rows.map((x) => ({ id: x.id, title: x.title, ...(x.description ? { description: x.description } : {}) }));
        messages.push({ id: r.id, author, kind: "list", text: content.text, rows: listRows, at: r.at });
      } else {
        const text = content && (content.type === "text" || content.type === "request_phone") ? content.text
          : r.text ?? (r.kind === "button" || r.kind === "list" || r.kind === "text" ? "" : `[${r.kind}]`);
        if (text) messages.push({ id: r.id, author, kind: "text", text, at: r.at });
      }
    }
    return { messages };
  }

  private listConversations(q: Record<string, string>): Res {
    const where: string[] = []; const p: unknown[] = [];
    if (q.mode) { where.push(`c.mode = ?`); p.push(q.mode); }
    if (q.channel) { where.push(`c.channel = ?`); p.push(q.channel); }
    if (q.needs_person !== undefined) { where.push(`c.needs_person = ?`); p.push(q.needs_person === "1" || q.needs_person === "true" ? 1 : 0); }
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 200);
    const rows = this.db.exec<Record<string, unknown>>(
      `SELECT c.id, c.channel, c.mode, c.mode_changed_at, c.last_customer_at, c.needs_person, c.needs_reason, c.created_at,
              ct.id AS contact_id, ct.profile_name, ct.phone, ct.verified,
              (SELECT text FROM messages m WHERE m.conversation_id = c.id ORDER BY seq DESC LIMIT 1) AS last_text,
              (SELECT at FROM messages m WHERE m.conversation_id = c.id ORDER BY seq DESC LIMIT 1) AS last_at
       FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY COALESCE(c.last_customer_at, c.created_at) DESC LIMIT ?`, ...p, limit);
    return { status: 200, body: { conversations: rows, repliesDelayed: !!this.o.circuitOpen?.() } };
  }
}
