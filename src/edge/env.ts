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
  /** Guards /op/*. Those routes fail closed without it. */
  OPERATOR_TOKEN?: string;
  /** Comma-separated e-mail addresses allowed to use /op/* (in addition to OPERATOR_TOKEN). Empty = nobody. */
  OPERATOR_EMAILS?: string;
  /** Paddle-shaped provider stub (UNVERIFIED): JSON map of provider price id -> plan id, and the hosted checkout base URL. */
  BILLING_PRICE_MAP?: string;
  BILLING_CHECKOUT_URL?: string;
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
  /** true when at least one widget key lists this origin (CORS preflight carries no key). */
  originHasWidget(origin: string): Promise<boolean>;
  // signup, tenants, team (wave 2)
  /** Atomic: user (if new) + tenant + owner membership + widget key + trial subscription. "email_taken" changes nothing. */
  createTenantWithOwner(t: NewTenant): Promise<"created" | "email_taken">;
  getTenant(tenantId: string): Promise<TenantRow | null>;
  setTenantStatus(tenantId: string, status: "active" | "paused"): Promise<boolean>;
  listMembers(tenantId: string): Promise<MemberRow[]>;
  /** Adds the user (created if the address is new) to the tenant or changes their role. */
  upsertMember(tenantId: string, email: string, role: Role, newUserId: string, now: number): Promise<{ userId: string; added: boolean }>;
  /** false when the user is not a member of THIS tenant. */
  removeMember(tenantId: string, userId: string): Promise<boolean>;
  deleteSessionsForMember(tenantId: string, userId: string): Promise<void>;
  /** false when the number is not bound to THIS tenant. */
  unbindChannel(tenantId: string, phoneNumberId: string): Promise<boolean>;
  /** Marks the tenant deleted and removes its channels, widget keys, sessions and memberships. Returns what was removed. */
  deleteTenant(tenantId: string, now: number): Promise<{ phoneNumberIds: string[]; userIds: string[] }>;
  // plans, subscriptions, usage (wave 2)
  listPlans(): Promise<PlanRow[]>;
  getSubscription(tenantId: string): Promise<SubscriptionRow | null>;
  /** Looks a subscription up by the provider's subscription id, else by our checkout reference. */
  findSubscription(providerRef: string | undefined, checkoutRef: string | undefined): Promise<SubscriptionRow | null>;
  updateSubscription(tenantId: string, patch: SubscriptionPatch, now: number): Promise<void>;
  billingEventSeen(eventId: string): Promise<boolean>;
  recordBillingEvent(eventId: string, now: number): Promise<void>;
  /** Trials past their end and past_due subscriptions older than the cutoff move to 'paused'. Returns the tenants changed. */
  pauseLapsedSubscriptions(now: number, pastDueBefore: number): Promise<string[]>;
  /** Tenants that are not deleted, with plan, status and connection: content-free. */
  listTenantOverviews(): Promise<TenantOverview[]>;
  /** Idempotent: sets each counter to the snapshot value (never lowers it). */
  upsertUsage(tenantId: string, month: string, usage: Record<string, number>): Promise<void>;
  getUsage(tenantId: string, month: string): Promise<Record<string, number>>;
  // platform
  audit(actor: string, action: string, tenantId: string | null, at: number): Promise<void>;
  purgeExpired(now: number): Promise<void>;
}

/* ---------- wave 2 rows ---------- */

export type TenantStatus = "active" | "paused" | "deleted";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "paused" | "cancelled";

export interface TenantRow { id: string; name: string; plan: string; status: TenantStatus; timezone: string; country: string | null }
export interface MemberRow { userId: string; email: string; name: string; role: Role }
/** seats / numbers null = unlimited. */
export interface PlanRow { id: string; name: string; priceUsd: number; repliesPerMonth: number; seats: number | null; numbers: number | null }
export interface SubscriptionRow {
  tenantId: string; planId: string; status: SubscriptionStatus; trialEndsAt: number | null; currentPeriodEnd: number | null;
  providerRef: string | null; checkoutRef: string; pastDueSince: number | null; lastEventAt: number;
}
export type SubscriptionPatch = Partial<Pick<SubscriptionRow, "planId" | "status" | "currentPeriodEnd" | "providerRef" | "pastDueSince" | "lastEventAt">>;
export interface NewTenant {
  tenantId: string; name: string; timezone: string; country: string; industry: string;
  userId: string; email: string; widgetKey: string; checkoutRef: string; trialEndsAt: number; now: number;
}
export interface TenantOverview {
  id: string; name: string; plan: string; status: TenantStatus; subscriptionStatus: SubscriptionStatus | null;
  trialEndsAt: number | null; connected: boolean; createdAt: number;
}
