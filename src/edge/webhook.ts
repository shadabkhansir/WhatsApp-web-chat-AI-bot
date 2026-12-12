// Meta webhook: verify -> journal -> ingest, else queue a pointer. 200 only when every part is ingested or queued.
// Nothing here logs bodies, phone numbers or tokens; collaborators are injected so this runs in Node with fakes.
import type { ParsedWebhook, TenantApi } from "../shared/contracts";
import { sha256Hex } from "./crypto";

/** What goes on the retry queue: a pointer to the journaled body, never the body. */
export interface RetryPointer { journalKey: string; phoneNumberId: string }

export interface WebhookDeps {
  /** META_APP_SECRET. POST fails closed (500) when missing. */
  appSecret: string | undefined;
  /** META_VERIFY_TOKEN. GET fails closed (500) when missing. */
  verifyToken: string | undefined;
  /** Constant-time check of X-Hub-Signature-256 over the raw body. */
  verifySignature(rawBody: string, signatureHeader: string | null, appSecret: string): boolean | Promise<boolean>;
  /** Returns hub.challenge when mode and token are right, else null. */
  verifyChallenge(params: URLSearchParams, verifyToken: string): string | null;
  /** One entry per phone number in the delivery. May throw on a malformed payload. */
  parseWebhook(payload: unknown): ParsedWebhook[];
  journalPut(key: string, body: string): Promise<void>;
  /** phone_number_id -> tenant id, or null when the number is not bound. */
  resolveTenant(phoneNumberId: string): Promise<string | null>;
  getTenant(tenantId: string): TenantApi;
  enqueueRetry(pointer: RetryPointer): Promise<void>;
  /** Content-free operator alert. Must not throw for the request to succeed; failures are swallowed. */
  alertUnknownNumber(phoneNumberId: string, journalKey: string): Promise<void> | void;
  now?(): number;
}

const text = (status: number, body: string): Response => new Response(body, { status, headers: { "content-type": "text/plain" } });

export const journalKeyFor = (now: number, id: string): string => `${new Date(now).toISOString().slice(0, 10)}/${id}`;

async function quietly(fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
  } catch {
    /* alerts are best effort */
  }
}

export async function handleMetaWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method === "GET") {
    if (!deps.verifyToken) return text(500, "not configured");
    const challenge = deps.verifyChallenge(new URL(req.url).searchParams, deps.verifyToken);
    return challenge === null ? text(403, "forbidden") : text(200, challenge);
  }
  if (req.method !== "POST") return text(405, "method not allowed");
  if (!deps.appSecret) return text(500, "not configured");

  const raw = await req.text();
  let signatureOk = false;
  try {
    signatureOk = await deps.verifySignature(raw, req.headers.get("x-hub-signature-256"), deps.appSecret);
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return text(401, "bad signature");

  const now = deps.now ? deps.now() : Date.now();
  // Meta sends no stable delivery id header; the body hash is stable across Meta's retries of the same delivery.
  const journalKey = journalKeyFor(now, req.headers.get("x-delivery-id")?.replace(/[^A-Za-z0-9_-]/g, "") || (await sha256Hex(raw)));
  let journaled = false;
  try {
    await deps.journalPut(journalKey, raw);
    journaled = true;
  } catch {
    journaled = false;
  }

  let parts: ParsedWebhook[];
  try {
    parts = deps.parseWebhook(JSON.parse(raw) as unknown);
  } catch {
    // Signed by Meta but not parseable by us: a retry will not help. Keep it only if the journal has it.
    return journaled ? text(200, "ok") : text(500, "journal failed");
  }

  let allHandled = true;
  for (const part of parts) {
    let tenantId: string | null;
    try {
      tenantId = await deps.resolveTenant(part.phoneNumberId);
    } catch {
      allHandled = (await queue(deps, journaled, journalKey, part.phoneNumberId)) && allHandled;
      continue;
    }
    if (tenantId === null) {
      // Not silently dropped: the body is in the journal and the operator is told. A retry from Meta would not help.
      await quietly(() => deps.alertUnknownNumber(part.phoneNumberId, journalKey));
      if (!journaled) allHandled = false;
      continue;
    }
    try {
      await deps.getTenant(tenantId).ingestWhatsApp(part);
    } catch {
      allHandled = (await queue(deps, journaled, journalKey, part.phoneNumberId)) && allHandled;
    }
  }
  return allHandled ? text(200, "ok") : text(500, "retry");
}

/** A pointer is only useful if the journal object exists. */
async function queue(deps: WebhookDeps, journaled: boolean, journalKey: string, phoneNumberId: string): Promise<boolean> {
  if (!journaled) return false;
  try {
    await deps.enqueueRetry({ journalKey, phoneNumberId });
    return true;
  } catch {
    return false;
  }
}

/* ---------- phone_number_id -> tenant: KV read cache, Control D1 is the truth ---------- */

export interface TenantResolverDeps {
  cacheGet(key: string): Promise<string | null>;
  cachePut(key: string, value: string, ttlSeconds: number): Promise<void>;
  lookup(phoneNumberId: string): Promise<string | null>;
  ttlSeconds?: number;
}

/** Account-level events (no phone number) arrive from src/meta keyed "waba:<wabaId>". */
export const WABA_PREFIX = "waba:";

/** The Control D1 lookup behind the resolver: a phone number id, or a WABA id for account-level events. */
export async function lookupTenant(
  store: { getChannel(id: string): Promise<{ tenantId: string } | null>; getTenantForWaba(wabaId: string): Promise<string | null> },
  key: string,
): Promise<string | null> {
  if (key.startsWith(WABA_PREFIX)) return store.getTenantForWaba(key.slice(WABA_PREFIX.length));
  return (await store.getChannel(key))?.tenantId ?? null;
}

export const channelCacheKey = (phoneNumberId: string): string => `chan:${phoneNumberId}`;

/** Only hits are cached (short TTL), so a newly connected number works at once. Cache errors fall through to the store. */
export function createTenantResolver(deps: TenantResolverDeps): (phoneNumberId: string) => Promise<string | null> {
  const ttl = deps.ttlSeconds ?? 300;
  return async (phoneNumberId) => {
    try {
      const hit = await deps.cacheGet(channelCacheKey(phoneNumberId));
      if (hit) return hit;
    } catch {
      /* fall through */
    }
    const tenantId = await deps.lookup(phoneNumberId);
    if (tenantId) {
      try {
        await deps.cachePut(channelCacheKey(phoneNumberId), tenantId, ttl);
      } catch {
        /* cache is optional */
      }
    }
    return tenantId;
  };
}

/* ---------- retry queue consumer ---------- */

/** Structural subset of a Cloudflare Queues message. */
export interface RetryMessage {
  body: unknown;
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface RetryDeps {
  journalGet(key: string): Promise<string | null>;
  parseWebhook(payload: unknown): ParsedWebhook[];
  resolveTenant(phoneNumberId: string): Promise<string | null>;
  getTenant(tenantId: string): TenantApi;
  /** Parks the pointer for the operator (replayable from the journal) and alerts. Reason is a content-free label. */
  deadLetter(pointer: RetryPointer, reason: string): Promise<void>;
  alertUnknownNumber(phoneNumberId: string, journalKey: string): Promise<void> | void;
  /** Default 5. Keep wrangler's max_retries >= this so our dead-letter path runs first. */
  maxAttempts?: number;
}

export const retryDelaySeconds = (attempts: number): number => Math.min(900, 5 * 2 ** Math.max(0, attempts - 1));

const isPointer = (b: unknown): b is RetryPointer =>
  typeof b === "object" && b !== null && typeof (b as RetryPointer).journalKey === "string" && typeof (b as RetryPointer).phoneNumberId === "string";

/** Re-reads the journaled body and ingests again. Ingest is idempotent on the message ids, so repeats are safe. */
export async function handleRetryBatch(batch: { messages: readonly RetryMessage[] }, deps: RetryDeps): Promise<void> {
  const maxAttempts = deps.maxAttempts ?? 5;
  for (const msg of batch.messages) {
    if (!isPointer(msg.body)) {
      msg.ack(); // not ours; nothing to replay
      continue;
    }
    const pointer: RetryPointer = { journalKey: msg.body.journalKey, phoneNumberId: msg.body.phoneNumberId };
    let permanent: string | null = null;
    try {
      const raw = await deps.journalGet(pointer.journalKey);
      if (raw === null) {
        permanent = "journal_missing";
      } else {
        let parts: ParsedWebhook[] | null = null;
        try {
          parts = deps.parseWebhook(JSON.parse(raw) as unknown);
        } catch {
          permanent = "unparseable";
        }
        if (parts) {
          const mine = parts.filter((p) => p.phoneNumberId === pointer.phoneNumberId);
          const tenantId = mine.length > 0 ? await deps.resolveTenant(pointer.phoneNumberId) : null;
          if (mine.length > 0 && tenantId === null) {
            await quietly(() => deps.alertUnknownNumber(pointer.phoneNumberId, pointer.journalKey));
          } else if (tenantId !== null) {
            const tenant = deps.getTenant(tenantId);
            for (const part of mine) await tenant.ingestWhatsApp(part);
          }
          msg.ack();
          continue;
        }
      }
    } catch {
      if (msg.attempts < maxAttempts) {
        msg.retry({ delaySeconds: retryDelaySeconds(msg.attempts) });
        continue;
      }
      permanent = "max_attempts";
    }
    try {
      await deps.deadLetter(pointer, permanent ?? "unknown");
      msg.ack();
    } catch {
      msg.retry({ delaySeconds: retryDelaySeconds(msg.attempts) }); // the platform dead letter queue is the last resort
    }
  }
}
