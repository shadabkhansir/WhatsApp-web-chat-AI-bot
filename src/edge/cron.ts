// Platform jobs (scheduled handler) and the model circuit breaker. Reads and writes Control D1 and KV only;
// the only tenant calls are usageSnapshot() and configure({ limits }).
import type { TenantApiV2 } from "../shared/contracts";
import type { ControlStore } from "./env";
import { DUNNING_GRACE_MS, pushLimits } from "./plans";

export interface CronDeps {
  store: ControlStore;
  getTenant(tenantId: string): Pick<TenantApiV2, "usageSnapshot" | "configure">;
  /** Content-free alert: ids and counts only. */
  alert?(kind: string, fields: Record<string, string>): void;
}

export interface HourlyResult { tenants: number; usageFailed: number; limitsFailed: number; paused: string[] }

/**
 * Hourly: expire trials and apply dunning (past_due for 7 days -> paused), then for every tenant that is not deleted
 * copy the object's cumulative usage counters into usage_totals and re-push its limits. Every step is idempotent.
 * TODO: one invocation walks all tenants (subrequest limit ~1000); fan out through a queue before that many tenants exist.
 */
export async function runHourly(deps: CronDeps, now: number): Promise<HourlyResult> {
  const paused = await deps.store.pauseLapsedSubscriptions(now, now - DUNNING_GRACE_MS);
  for (const id of paused) await deps.store.audit("cron", "subscription_paused", id, now);
  const tenants = await deps.store.listTenantOverviews();
  let usageFailed = 0, limitsFailed = 0;
  const CHUNK = 10;
  for (let i = 0; i < tenants.length; i += CHUNK) {
    await Promise.allSettled(
      tenants.slice(i, i + CHUNK).map(async (t) => {
        try {
          const snap = await deps.getTenant(t.id).usageSnapshot();
          if (/^\d{4}-\d{2}$/.test(snap.month)) await deps.store.upsertUsage(t.id, snap.month, snap.usage);
        } catch { usageFailed++; }
        try { await pushLimits(deps.store, deps.getTenant, t.id); } catch { limitsFailed++; }
      }),
    );
  }
  if (usageFailed + limitsFailed > 0) deps.alert?.("hourly_job_partial", { usageFailed: String(usageFailed), limitsFailed: String(limitsFailed) });
  return { tenants: tenants.length, usageFailed, limitsFailed, paused };
}

/** Daily: expired sessions and login tokens. TODO: expired support_access rows, old billing_events, journal retention. */
export async function runDaily(deps: Pick<CronDeps, "store">, now: number): Promise<void> {
  await deps.store.purgeExpired(now);
}

/* ---------- platform circuit breaker ---------- */

export const CIRCUIT_KEY = "circuit:model";
export const CIRCUIT_TTL_MS = 30_000;

export interface KvLike { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void>; delete(key: string): Promise<void> }

export const setCircuit = (kv: KvLike, open: boolean): Promise<void> => (open ? kv.put(CIRCUIT_KEY, "open") : kv.delete(CIRCUIT_KEY));
export const readCircuit = async (kv: Pick<KvLike, "get">): Promise<boolean> => (await kv.get(CIRCUIT_KEY)) === "open";

/**
 * Synchronous `circuitOpen` for the tenant engine (TenantDeps.circuitOpen is `() => boolean`). Returns the last
 * known value and refreshes it from KV in the background at most every 30 s. A KV error keeps the last value
 * (starts closed): an outage of the flag store must not stop every tenant's replies.
 */
export function createCircuit(kv: Pick<KvLike, "get">, opts: { ttlMs?: number; now?: () => number } = {}): { circuitOpen(): boolean; refresh(): Promise<void> } {
  const ttl = opts.ttlMs ?? CIRCUIT_TTL_MS;
  const clock = opts.now ?? Date.now;
  let open = false;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | null = null;
  const refresh = (): Promise<void> => {
    if (pending) return pending;
    checkedAt = clock();
    pending = readCircuit(kv)
      .then((v) => { open = v; })
      .catch(() => { /* keep the last value */ })
      .finally(() => { pending = null; });
    return pending;
  };
  return {
    circuitOpen() {
      if (clock() - checkedAt >= ttl) void refresh();
      return open;
    },
    refresh,
  };
}
