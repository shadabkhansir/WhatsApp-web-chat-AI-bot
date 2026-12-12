// Plan -> tenant limits, and the one place that pushes limits into the tenant object.
import type { TenantApiV2, TenantLimits } from "../shared/contracts";
import type { ControlStore, PlanRow, SubscriptionRow, SubscriptionStatus, TenantRow } from "./env";

export const TRIAL_PLAN_ID = "trial";
export const TRIAL_DAYS = 14;
export const DUNNING_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Used when the plans table cannot be read or has no row (should not happen after migration 0002). Mirrors the seed. */
export const FALLBACK_PLANS: readonly PlanRow[] = [
  { id: "trial", name: "Trial", priceUsd: 0, repliesPerMonth: 200, seats: 2, numbers: 1 },
  { id: "starter", name: "Starter", priceUsd: 39, repliesPerMonth: 1000, seats: 2, numbers: 1 },
  { id: "growth", name: "Growth", priceUsd: 69, repliesPerMonth: 3000, seats: 5, numbers: 1 },
  { id: "pro", name: "Pro", priceUsd: 109, repliesPerMonth: 8000, seats: null, numbers: 2 },
];

// ASSUMPTION (not in the brief): per-contact daily cap and the daily LLM spend cap are derived from the monthly allowance.
const PER_CONTACT_REPLIES_PER_DAY = 40;
const dailyUsdCap = (repliesPerMonth: number): number => Math.max(1, Math.ceil(repliesPerMonth / 500));

export const ZERO_LIMITS: TenantLimits = { repliesPerMonth: 0, perContactRepliesPerDay: 0, dailyLlmUsdCap: 0 };

/** The agent runs only while the subscription is trialing, active or (during the 7-day dunning grace) past_due. */
export const agentAllowed = (status: SubscriptionStatus | null, tenantStatus: TenantRow["status"]): boolean =>
  tenantStatus === "active" && (status === "trialing" || status === "active" || status === "past_due");

export function limitsFor(plan: PlanRow | undefined, status: SubscriptionStatus | null, tenantStatus: TenantRow["status"]): TenantLimits {
  if (!plan || !agentAllowed(status, tenantStatus)) return ZERO_LIMITS; // agent stops; the inbox stays readable
  return { repliesPerMonth: plan.repliesPerMonth, perContactRepliesPerDay: PER_CONTACT_REPLIES_PER_DAY, dailyLlmUsdCap: dailyUsdCap(plan.repliesPerMonth) };
}

export async function loadPlans(store: ControlStore): Promise<PlanRow[]> {
  const rows = await store.listPlans();
  return rows.length > 0 ? rows : [...FALLBACK_PLANS];
}

export interface TenantBilling { tenant: TenantRow; subscription: SubscriptionRow | null; plan: PlanRow | undefined; limits: TenantLimits }

export async function loadTenantBilling(store: ControlStore, tenantId: string): Promise<TenantBilling | null> {
  const tenant = await store.getTenant(tenantId);
  if (!tenant) return null;
  const subscription = await store.getSubscription(tenantId);
  const plan = (await loadPlans(store)).find((p) => p.id === (subscription?.planId ?? tenant.plan));
  return { tenant, subscription, plan, limits: limitsFor(plan, subscription?.status ?? null, tenant.status) };
}

/** Recomputes the tenant's limits from Control D1 and pushes them to the tenant object. Idempotent. Throws if the push fails. */
export async function pushLimits(store: ControlStore, getTenant: (tenantId: string) => Pick<TenantApiV2, "configure">, tenantId: string): Promise<TenantLimits | null> {
  const b = await loadTenantBilling(store, tenantId);
  if (!b || b.tenant.status === "deleted") return null;
  await getTenant(tenantId).configure({ limits: b.limits });
  return b.limits;
}
