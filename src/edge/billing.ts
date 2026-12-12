// Provider-neutral billing: the BillingProvider port, a Paddle-shaped stub (UNVERIFIED), a fake for tests,
// and the webhook handler. The tenant is always found through OUR stored references, never a tenant id in the event.
import type { TenantApiV2 } from "../shared/contracts";
import { constantTimeEqual, hmacSha256Hex } from "./crypto";
import type { ControlStore, SubscriptionPatch, SubscriptionStatus } from "./env";
import { error, json } from "./http";
import { loadPlans, pushLimits, TRIAL_PLAN_ID } from "./plans";

export type BillingEventType = "subscription_created" | "subscription_updated" | "payment_failed" | "cancelled";

export interface BillingEvent {
  /** Provider event id: the idempotency key. */
  id: string;
  type: BillingEventType;
  /** The provider's subscription id. */
  providerRef?: string;
  /** The reference we passed to checkout (subscriptions.checkout_ref). */
  checkoutRef?: string;
  /** OUR plan id, already mapped from the provider's price id. */
  planId?: string;
  status?: SubscriptionStatus;
  currentPeriodEnd?: number;
  /** ms since epoch; older events never overwrite newer state. */
  occurredAt: number;
}

export interface BillingProvider {
  name: string;
  /** Constant-time signature check over the raw body. Must return false when anything is missing. */
  verifyWebhook(rawBody: string, headers: Headers, secret: string, now: number): Promise<boolean>;
  /** null = an event we do not act on (answered 200 so the provider stops retrying). */
  parseEvent(rawBody: string): BillingEvent | null;
  /** null = checkout is not configured. */
  createCheckoutUrl(input: { checkoutRef: string; planId: string; email: string }): Promise<string | null>;
}

const STATUSES: readonly SubscriptionStatus[] = ["trialing", "active", "past_due", "paused", "cancelled"];
const TYPES: readonly BillingEventType[] = ["subscription_created", "subscription_updated", "payment_failed", "cancelled"];
const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 && v.length <= 200 ? v : undefined);

/** Test provider. Signature: X-Signature = hex HMAC-SHA256(secret, rawBody). Body is a BillingEvent as JSON. */
export function createFakeBillingProvider(): BillingProvider {
  return {
    name: "fake",
    async verifyWebhook(rawBody, headers, secret) {
      if (!secret) return false;
      return constantTimeEqual((headers.get("x-signature") ?? "").toLowerCase(), await hmacSha256Hex(secret, rawBody));
    },
    parseEvent(rawBody) {
      let b: Record<string, unknown>;
      try { b = JSON.parse(rawBody) as Record<string, unknown>; } catch { return null; }
      const id = str(b?.id);
      const type = TYPES.find((t) => t === b?.type);
      if (!id || !type || typeof b.occurredAt !== "number") return null;
      const status = STATUSES.find((s) => s === b.status);
      return {
        id, type, occurredAt: b.occurredAt,
        ...(str(b.providerRef) ? { providerRef: str(b.providerRef)! } : {}),
        ...(str(b.checkoutRef) ? { checkoutRef: str(b.checkoutRef)! } : {}),
        ...(str(b.planId) ? { planId: str(b.planId)! } : {}),
        ...(status ? { status } : {}),
        ...(typeof b.currentPeriodEnd === "number" ? { currentPeriodEnd: b.currentPeriodEnd } : {}),
      };
    },
    async createCheckoutUrl({ checkoutRef, planId }) {
      return `https://checkout.test/?plan=${encodeURIComponent(planId)}&ref=${encodeURIComponent(checkoutRef)}`;
    },
  };
}

/**
 * Paddle Billing shaped provider. UNVERIFIED STUB: written from memory of Paddle's documentation, never run against
 * Paddle. Before use, check against the live docs and a sandbox webhook:
 *  - header `Paddle-Signature: ts=<unix seconds>;h1=<hex hmac-sha256 of "<ts>:<raw body>">`
 *  - event names `subscription.created`, `subscription.updated`, `subscription.canceled`, `transaction.payment_failed`
 *  - fields `event_id`, `occurred_at`, `data.id` / `data.subscription_id`, `data.status`, `data.custom_data`,
 *    `data.items[0].price.id`, `data.current_billing_period.ends_at`
 *  - how a hosted checkout link is created (the URL built below is a placeholder, not Paddle's API)
 */
export function createPaddleBillingProvider(cfg: { priceToPlan: Record<string, string>; checkoutBaseUrl?: string; toleranceSeconds?: number }): BillingProvider {
  const tolerance = cfg.toleranceSeconds ?? 300;
  const statusMap: Record<string, SubscriptionStatus> = { active: "active", trialing: "trialing", past_due: "past_due", paused: "paused", canceled: "cancelled" };
  return {
    name: "paddle-unverified",
    async verifyWebhook(rawBody, headers, secret, now) {
      if (!secret) return false;
      const parts = new Map((headers.get("paddle-signature") ?? "").split(";").map((p) => { const i = p.indexOf("="); return [p.slice(0, i), p.slice(i + 1)] as const; }));
      const ts = parts.get("ts"), h1 = parts.get("h1");
      if (!ts || !h1 || !/^\d{1,12}$/.test(ts)) return false;
      if (Math.abs(now / 1000 - Number(ts)) > tolerance) return false; // replay window
      return constantTimeEqual(h1.toLowerCase(), await hmacSha256Hex(secret, `${ts}:${rawBody}`));
    },
    parseEvent(rawBody) {
      let b: Record<string, unknown>;
      try { b = JSON.parse(rawBody) as Record<string, unknown>; } catch { return null; }
      const id = str(b?.event_id);
      const data = (b?.data && typeof b.data === "object" ? b.data : {}) as Record<string, unknown>;
      const occurredAt = Date.parse(String(b?.occurred_at ?? ""));
      const typeMap: Record<string, BillingEventType> = {
        "subscription.created": "subscription_created", "subscription.updated": "subscription_updated",
        "subscription.canceled": "cancelled", "transaction.payment_failed": "payment_failed",
      };
      const type = typeMap[String(b?.event_type ?? "")];
      if (!id || !type || !Number.isFinite(occurredAt)) return null;
      const providerRef = type === "payment_failed" ? str(data.subscription_id) : str(data.id);
      const custom = (data.custom_data && typeof data.custom_data === "object" ? data.custom_data : {}) as Record<string, unknown>;
      const items = Array.isArray(data.items) ? (data.items as { price?: { id?: unknown } }[]) : [];
      const planId = cfg.priceToPlan[String(items[0]?.price?.id ?? "")];
      const status = type === "payment_failed" ? undefined : statusMap[String(data.status ?? "")];
      const period = (data.current_billing_period && typeof data.current_billing_period === "object" ? data.current_billing_period : {}) as Record<string, unknown>;
      const end = Date.parse(String(period.ends_at ?? ""));
      return {
        id, type, occurredAt,
        ...(providerRef ? { providerRef } : {}),
        ...(str(custom.checkout_ref) ? { checkoutRef: str(custom.checkout_ref)! } : {}),
        ...(planId ? { planId } : {}),
        ...(status ? { status } : {}),
        ...(Number.isFinite(end) ? { currentPeriodEnd: end } : {}),
      };
    },
    async createCheckoutUrl({ checkoutRef, planId }) {
      const priceId = Object.entries(cfg.priceToPlan).find(([, plan]) => plan === planId)?.[0];
      if (!cfg.checkoutBaseUrl || !priceId) return null;
      // TODO(verify): placeholder link format. The e-mail is deliberately not put in the URL.
      return `${cfg.checkoutBaseUrl}?price=${encodeURIComponent(priceId)}&checkout_ref=${encodeURIComponent(checkoutRef)}`;
    },
  };
}

export interface BillingDeps {
  store: ControlStore;
  provider: BillingProvider;
  /** BILLING_WEBHOOK_SECRET. The webhook fails closed (500) without it. */
  billingSecret: string | undefined;
  getTenant(tenantId: string): Pick<TenantApiV2, "configure">;
  now?(): number;
}

/**
 * POST /billing/webhook. Order: verify -> parse -> find OUR subscription -> skip if the event id was applied ->
 * apply (state-setting, so a crash before the event id is recorded is safe to replay) -> push limits -> record the id.
 * A failed limits push answers 500 so the provider retries.
 */
export async function handleBillingWebhook(req: Request, deps: BillingDeps): Promise<Response> {
  if (req.method !== "POST") return error(405, "method_not_allowed");
  if (!deps.billingSecret) return error(500, "not_configured");
  const now = deps.now ? deps.now() : Date.now();
  const raw = await req.text();
  if (raw.length > 256 * 1024) return error(413, "too_large");
  if (!(await deps.provider.verifyWebhook(raw, req.headers, deps.billingSecret, now))) return error(401, "bad_signature");
  const ev = deps.provider.parseEvent(raw);
  if (!ev) return json(200, { ok: true, ignored: "unhandled_event" });
  if (await deps.store.billingEventSeen(ev.id)) return json(200, { ok: true, duplicate: true });
  const sub = await deps.store.findSubscription(ev.providerRef, ev.checkoutRef);
  // Unknown reference: nothing to bind it to. 200 so the provider does not retry for days. TODO: operator alert.
  if (!sub) return json(200, { ok: true, ignored: "unknown_subscription" });

  if (ev.occurredAt >= sub.lastEventAt) {
    const plans = await loadPlans(deps.store);
    const patch: SubscriptionPatch = { lastEventAt: ev.occurredAt };
    if (ev.providerRef && !sub.providerRef) patch.providerRef = ev.providerRef;
    if (ev.type === "cancelled") {
      patch.status = "cancelled";
      patch.pastDueSince = null;
    } else if (ev.type === "payment_failed") {
      // Dunning clock starts at the first failure; later failures do not restart it. A paused/cancelled subscription stays so.
      if (sub.status !== "paused" && sub.status !== "cancelled") {
        patch.status = "past_due";
        patch.pastDueSince = sub.pastDueSince ?? ev.occurredAt;
      }
    } else {
      const status = ev.status ?? "active";
      patch.status = status;
      patch.pastDueSince = status === "past_due" ? (sub.pastDueSince ?? ev.occurredAt) : null;
      if (ev.planId && ev.planId !== TRIAL_PLAN_ID && plans.some((p) => p.id === ev.planId)) patch.planId = ev.planId;
      if (ev.currentPeriodEnd !== undefined) patch.currentPeriodEnd = ev.currentPeriodEnd;
    }
    await deps.store.updateSubscription(sub.tenantId, patch, now);
    await deps.store.audit(`billing:${deps.provider.name}`, `billing_${ev.type}`, sub.tenantId, now);
  }
  await pushLimits(deps.store, deps.getTenant, sub.tenantId);
  await deps.store.recordBillingEvent(ev.id, now);
  return json(200, { ok: true });
}
