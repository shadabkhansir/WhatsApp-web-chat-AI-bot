// Node-safe exports. The Durable Object class lives in ./tenantDo (imports "cloudflare:workers"):
// src/edge imports it from "../tenant/tenantDo" so Node tests can import this file.
export { CORE_MIGRATIONS, runMigrations } from "./schema";
export {
  TenantEngine, normaliseText, sha256Hex, STOP_WORDS, SEND_BACKOFF_MS, WATCHDOG_MS, AMBIGUOUS_WAIT_MS,
  MAX_TURN_ATTEMPTS, DEFAULT_HANDOVER_TEXT, TICK_MS, IDLE_TICK_MS, ACTIVE_WINDOW_MS, WA_WINDOW_MS, LINK_CODE_TTL_MS,
  LINK_CONFIRM_TEXT, LINK_PREFILL, OPT_OUT_TEXT, estimateMicroUsd,
  type TenantEngineOptions, type TenantEvent, type DomainRoute,
} from "./engine";
export { createDoDb } from "./doDb";
export type { TenantDeps, TenantDepsFactory } from "./tenantDo";
