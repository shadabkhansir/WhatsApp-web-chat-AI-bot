// Bindings and secrets of the edge Worker, and the ControlStore port over Control D1.
import type { StaffIdentity } from "../shared/contracts";

export interface Env {
  // bindings
  CONTROL_DB: D1Database;
  TENANT: DurableObjectNamespace;
  JOURNAL: R2Bucket;
  CACHE: KVNamespace;
  RETRY_QUEUE: Queue;
  ASSETS?: Fetcher;
  // secrets (wrangler secret put; local values in .dev.vars). Routes fail closed when one they need is missing.
  META_APP_SECRET?: string;
  META_VERIFY_TOKEN?: string;
  META_APP_ID?: string;
  ANTHROPIC_API_KEY?: string;
  SESSION_SECRET?: string;
  TOKEN_KEY?: string;
  TURNSTILE_SECRET?: string;
  RESEND_API_KEY?: string;
  /** Not in the original list: needed by POST /billing/webhook, which fails closed without it. */
  BILLING_WEBHOOK_SECRET?: string;
  // vars
  /** Origin of the owner app, e.g. "https://app.example.com". State-changing staff routes require this Origin. */
  APP_ORIGIN?: string;
  EMAIL_FROM?: string;
}

export type Role = StaffIdentity["role"];

export interface UserRow { id: string; email: string; name: string }
export interface MembershipRow { tenantId: string; role: Role }
export interface ChannelRow { phoneNumberId: string; wabaId: string; tenantId: string; displayPhone: string | null; tokenCipher: string }
export interface WidgetKeyRow { key: string; tenantId: string; allowedOrigins: string[] }

/** A session joined with the user's CURRENT membership in the session's tenant. */
export interface SessionRecord {
  userId: string;
  tenantId: string;
  csrf: string;
  expiresAt: number;
  role: Role;
  name: string;
  email: string;
}

export interface NewSession { idHash: string; userId: string; tenantId: string; csrf: string; expiresAt: number; createdAt: number }
export interface NewChannel { phoneNumberId: string; wabaId: string; tenantId: string; displayPhone: string | null; tokenCipher: string; createdAt: number }

/** The Control D1 queries the edge needs. D1 implementation: controlStore.ts. In-memory fake: testing.ts. */
export interface ControlStore {
  // login
  createLoginToken(tokenHash: string, email: string, expiresAt: number): Promise<void>;
  /** Atomically marks an unused, unexpired token used and returns its email; otherwise null. Single use. */
  consumeLoginToken(tokenHash: string, now: number): Promise<string | null>;
  getUserByEmail(email: string): Promise<UserRow | null>;
  listMemberships(userId: string): Promise<MembershipRow[]>;
  // sessions
  createSession(s: NewSession): Promise<void>;
  /** Null when the row is missing OR the user no longer has a membership in the session's tenant. Expiry is checked by the caller. */
  getSession(idHash: string): Promise<SessionRecord | null>;
  deleteSession(idHash: string): Promise<void>;
  deleteSessionsForUser(userId: string): Promise<void>;
  // channels
  getChannel(phoneNumberId: string): Promise<ChannelRow | null>;
  listChannelsForTenant(tenantId: string): Promise<ChannelRow[]>;
  /** For account-level webhooks that carry only a WABA id. Null unless every number of that WABA belongs to one tenant. */
  getTenantForWaba(wabaId: string): Promise<string | null>;
  /** Atomic. "conflict" when the number is already bound to a different tenant (nothing is changed). */
  bindChannel(c: NewChannel): Promise<"bound" | "conflict">;
  // widget
  getWidgetKey(key: string): Promise<WidgetKeyRow | null>;
  // platform
  audit(actor: string, action: string, tenantId: string | null, at: number): Promise<void>;
  purgeExpired(now: number): Promise<void>;
}
