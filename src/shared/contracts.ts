// Shared contracts. Every module depends on this file and on nothing in another module's folder,
// except src/tenant and src/edge, which wire the modules together.
// Change this file only in the integration PR; if you need something new, add it at the bottom and note it.

/* ---------- storage ---------- */

/** Synchronous SQLite. Durable Object adapter in src/tenant/doDb.ts, Node adapter in test/helpers/nodeDb.ts. */
export interface Db {
  /** Runs one statement. Returns rows for SELECT / RETURNING, otherwise []. Use ? placeholders. */
  exec<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  /** Runs fn atomically; throws roll back. May be nested. */
  transaction<T>(fn: () => T): T;
}

/** Additive, idempotent schema steps. ids are unique across the repo: prefix with the module name, e.g. "core_001". */
export interface Migration { id: string; sql: string[] }

export const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;

/* ---------- conversations ---------- */

export type Channel = "whatsapp" | "web";
export type ConversationMode = "agent" | "human" | "paused";

/** One inbound customer message, already normalised by src/meta (WhatsApp) or src/edge (web). */
export interface InboundMessage {
  /** Idempotency key: wamid for WhatsApp, client message id for web. */
  externalId: string;
  channel: Channel;
  /** WhatsApp: BSUID if present, else wa_id. Web: visitor id. */
  externalUserId: string;
  /** E.164 without "+", when the platform shares it. */
  phone?: string;
  profileName?: string;
  /** Sender's clock, ms since epoch. */
  timestamp: number;
  kind: "text" | "button" | "list" | "image" | "document" | "audio" | "location" | "reaction" | "unsupported";
  text?: string;
  /** For kind button | list: the id we put on the button or row. */
  payloadId?: string;
  mediaId?: string;
  /** Click-to-WhatsApp ad data on a first message. */
  referral?: { ctwaClid?: string; sourceId?: string; sourceUrl?: string; headline?: string };
}

/** Message sent by the business owner from the WhatsApp Business app (coexistence echo). */
export interface EchoMessage { externalId: string; toExternalUserId: string; timestamp: number; text?: string }

export interface DeliveryStatus {
  externalId: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: number;
  /** Our outbox id, echoed back through biz_opaque_callback_data. */
  outboxId?: string;
  errorCode?: number;
  pricing?: { billable: boolean; category: string };
}

export type AccountEvent =
  | { type: "user_changed_id"; oldExternalUserId: string; newExternalUserId: string }
  | { type: "account_update"; event: string }
  | { type: "template_category_update"; templateName: string; newCategory: string };

/** Everything one webhook delivery can contain for one phone number. Produced by src/meta parseWebhook. */
export interface ParsedWebhook {
  phoneNumberId: string;
  messages: InboundMessage[];
  echoes: EchoMessage[];
  statuses: DeliveryStatus[];
  events: AccountEvent[];
}

export interface Button { id: string; title: string }
export interface ListRow { id: string; title: string; description?: string }

export type OutboundContent =
  | { type: "text"; text: string }
  | { type: "buttons"; text: string; buttons: Button[] }               // max 3, title <= 20 chars
  | { type: "list"; text: string; buttonLabel: string; rows: ListRow[] } // max 10 rows
  | { type: "request_phone"; text: string }
  | { type: "template"; name: string; language: string; bodyParams: string[] };

export type SendResult =
  | { ok: true; externalId: string }
  /** permanent: do not retry (window closed, opted out, no payment method). ambiguous: timeout, wait for status webhook. */
  | { ok: false; kind: "retryable" | "permanent" | "ambiguous"; code?: number; message: string };

/** Outbound port for WhatsApp. Implemented in src/meta. */
export interface WhatsAppSender {
  send(to: { externalUserId: string; phone?: string }, content: OutboundContent, opts: { outboxId: string }): Promise<SendResult>;
  sendTyping(inboundExternalId: string): Promise<void>;
}

/* ---------- skills and tools ---------- */

/** JSON-schema tool definition in Anthropic Messages API shape. Never include tenant, contact or conversation ids. */
export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
}

/** Server-supplied context for a tool call. The model never sees or sets these. */
export interface ToolContext {
  db: Db;
  now: number;            // ms since epoch
  timezone: string;       // IANA, the tenant's
  contactId: string;
  conversationId: string;
  /** false for web visitors who have not proved a WhatsApp number: may create requests and leads, never read or change records. */
  contactVerified: boolean;
  channel: Channel;
  /** turn_id + tool_use_id. Mutating tools must be idempotent on this key. */
  idempotencyKey: string;
}

export interface ToolResult {
  /** Text returned to the model (keep small; it is untrusted-labelled data, not instructions). */
  content: string;
  isError?: boolean;
  /** Facts the reply may state: prices, dates, times, as plain strings. Used by the grounding check. */
  facts?: string[];
  /** If set, the runtime sends this to the customer and ends the turn without another model call. */
  sendAndEndTurn?: OutboundContent;
  /** If set, the conversation moves to human mode after this turn. */
  handover?: { reasonCode: HandoverReason };
}

export type HandoverReason =
  | "customer_asked" | "always_handover_topic" | "cannot_answer" | "complaint" | "payment_or_refund" | "other";

/** What happens when the customer taps a button or list row that a skill created (payloadId prefix = pack.name + ":"). */
export interface ButtonOutcome {
  /** Sent to the customer directly, no model call. */
  reply?: OutboundContent;
  /** Short note added to history so the agent knows what happened, e.g. "Customer confirmed booking for Tue 10:00". */
  historyNote?: string;
  /** If true, also run an agent turn after this. */
  continueWithAgent?: boolean;
}

export interface SkillPack {
  /** Unique; also the prefix of button payload ids this pack creates: `${name}:...`. */
  name: string;
  migrations: Migration[];
  tools: ToolDef[];
  /** Rules for the model, appended to the cached system prompt. */
  promptFragment: string;
  execute(toolName: string, input: Record<string, unknown>, ctx: ToolContext): ToolResult | Promise<ToolResult>;
  onButton?(payloadId: string, ctx: ToolContext): ButtonOutcome | null;
  /** Tenant facts for the cached system block (e.g. the price list). Must be deterministic for the same data. */
  systemContext?(db: Db): string;
  /** Per-turn context for a verified contact (e.g. their upcoming bookings). */
  contactContext?(ctx: ToolContext): string;
}

/* ---------- agent runtime ---------- */

export interface HistoryEntry { role: "customer" | "agent" | "staff" | "note"; text: string; at: number }

export interface TenantProfile {
  businessName: string;
  timezone: string;
  /** Free text the owner wrote: about, tone, policies. Trusted. */
  instructions: string;
  /** Topics that must always go to a person. */
  alwaysHandoverTopics: string[];
  languages: string[];
}

export interface TurnInput {
  turnId: string;
  profile: TenantProfile;
  packs: SkillPack[];
  history: HistoryEntry[];        // oldest first, capped by caller (20)
  burst: InboundMessage[];        // the new customer messages this turn answers
  toolContext: Omit<ToolContext, "idempotencyKey">;
  profileName?: string;           // untrusted
}

/** Lets a turn resume after a crash without repeating tool calls. Backed by the tenant's tool journal table. */
export interface ToolJournal {
  get(idempotencyKey: string): ToolResult | undefined;
  put(idempotencyKey: string, toolName: string, result: ToolResult): void;
}

export interface TurnResult {
  outcome: "reply" | "handover" | "no_reply" | "retry_later";
  reply?: OutboundContent;
  handover?: { reasonCode: HandoverReason };
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; modelCalls: number };
  /** Content-free label for metrics: ok, refusal, grounding_failed, loop_cap, model_error ... */
  reason: string;
}

/** Implemented in src/agent. */
export interface AgentRunner { runTurn(input: TurnInput, journal: ToolJournal): Promise<TurnResult> }

/* ---------- tenant object RPC surface (implemented in src/tenant, called by src/edge) ---------- */

export interface StaffIdentity { userId: string; role: "owner" | "agent" | "viewer"; name: string }

export interface TenantApi {
  /** Idempotent. Stores messages and schedules turns in one transaction. */
  ingestWhatsApp(parsed: ParsedWebhook): Promise<void>;
  ingestWeb(msg: InboundMessage): Promise<{ conversationId: string }>;
  /** Staff JSON API. path like "/conversations", "/conversations/:id/messages", "/items" ... */
  staffRequest(staff: StaffIdentity, method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }>;
}

/* ---------- limits ---------- */

export const LIMITS = {
  debounceMs: { whatsapp: 2000, web: 1000 },
  debounceCapMs: { whatsapp: 8000, web: 4000 },
  staleInboundMs: 10 * 60 * 1000,
  maxModelCallsPerTurn: 6,
  turnDeadlineMs: 20_000,
  holdMinutes: 10,
  maxHoldsVerified: 2,
  maxHoldsUnverified: 1,
  historyTurns: 20,
  autoResumeMs: 3 * 60 * 60 * 1000,
  whatsappSendsPerSecond: 20,
} as const;

/* ---------- wave 2 additions (12 Dec 2026) ---------- */

/** Something a skill wants sent on a timer (reminder, hold-expired notice). The engine dedupes on dedupeKey. */
export interface TickEffect {
  contactId: string;
  conversationId: string | null;
  content: OutboundContent;
  /** Stable key, e.g. `booking:reminder:<bookingId>`. Never sent twice. */
  dedupeKey: string;
}

/** Optional hook on a SkillPack (declared separately so wave 1 packs still typecheck): called by the engine about once a minute. Must be cheap and idempotent. */
export interface SkillPackJobs {
  onTick?(ctx: { db: Db; now: number; timezone: string }): TickEffect[];
}

/** One message as a web visitor may see it (never staff notes or system messages). */
export interface VisitorMessage {
  id: string; author: "customer" | "agent" | "staff"; kind: "text" | "buttons" | "list";
  text: string; buttons?: Button[]; rows?: ListRow[]; at: number;
}

/** Tenant settings key "limits", written by the edge from the plan. Enforced in the engine. */
export interface TenantLimits { repliesPerMonth: number; perContactRepliesPerDay: number; dailyLlmUsdCap: number }

/** Additional tenant object methods. TenantDO implements TenantApi & TenantApiV2. */
export interface TenantApiV2 {
  /** History for the widget's polling fallback. Only that conversation, only visitor-visible messages. */
  visitorMessages(conversationId: string, afterId?: string): Promise<{ messages: VisitorMessage[] }>;
  /** One-time code a web visitor sends from WhatsApp to prove their number ("Continue on WhatsApp"). Expires in 15 minutes. */
  createLinkCode(conversationId: string): Promise<{ code: string }>;
  closeUserSockets(userId: string): Promise<void>;
  /** Cumulative counters for the current month, pushed to Control D1 by the edge's scheduled handler. */
  usageSnapshot(): Promise<{ month: string; usage: Record<string, number> }>;
  /** Operator or signup flow: set profile, limits, WhatsApp display number (for wa.me links). Never called with request-supplied tenant ids. */
  configure(patch: { profile?: Partial<TenantProfile>; limits?: TenantLimits; whatsappNumber?: string; autoReplies?: string[] }): Promise<void>;
}
