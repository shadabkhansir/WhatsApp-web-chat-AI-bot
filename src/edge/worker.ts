// Composition root: the ONLY edge file that imports other modules. Everything else takes injected collaborators.
// Spots that depend on another module's final shape are marked `// INTEGRATE:`.
import { domainRoutes } from "./domainRoutes";
import { anthropicModelClient, createAgentRunner } from "../agent";
import { createBookingPack, createCorePack, createKnowledgePack, createLeadsPack } from "../domain";
import {
  createUtilityTemplates, createWhatsAppSender, exchangeCode, hasPaymentMethod, listAccessibleNumbers, parseWebhook, registerNumber, subscribeApp,
  verifyChallenge, verifyWebhookSignature,
} from "../meta";
import type { TenantApi, TenantApiV2, WhatsAppSender } from "../shared/contracts";
// INTEGRATE: src/tenant/index.ts is Node-safe and does not export the class; the Durable Object lives in tenantDo.ts.
import { TenantDO, configureTenantDO } from "../tenant/tenantDo";
import { createPaddleBillingProvider } from "./billing";
import { createD1ControlStore } from "./controlStore";
import { createCircuit, readCircuit, runDaily, runHourly, setCircuit, type KvLike } from "./cron";
import { parseOperatorEmails } from "./operator";
import { decryptTenantToken } from "./crypto";
import type { ControlStore, Env } from "./env";
import { createApp, type AppDeps } from "./router";
import { channelCacheKey, createTenantResolver, handleRetryBatch, lookupTenant, type RetryMessage, type RetryPointer } from "./webhook";
import { createFixedWindowLimiter } from "./widget";

export { TenantDO };

const UPSTREAM_TIMEOUT_MS = 8000;

/** Content-free operator alert. TODO: send to a real channel (email / pager); for now it is a log line with ids only. */
function alert(kind: string, fields: Record<string, string>): void {
  console.error(JSON.stringify({ alert: kind, ...fields }));
}

/* ---------- tenant object wiring ---------- */

/**
 * The object's factory is synchronous but the tenant's token lives encrypted in Control D1, so the sender
 * loads and decrypts it on first use and keeps it for a few minutes (a reconnect picks up the new token).
 */
function lazyWhatsAppSender(env: Env, tenantId: string): WhatsAppSender {
  let cached: { sender: WhatsAppSender; at: number } | null = null;
  const get = async (): Promise<WhatsAppSender | null> => {
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.sender;
    if (!env.TOKEN_KEY) return null;
    // TODO: a tenant with several numbers sends from the first one; pick by the conversation's number.
    const channel = (await createD1ControlStore(env.CONTROL_DB).listChannelsForTenant(tenantId))[0];
    if (!channel) return null;
    const accessToken = await decryptTenantToken(env.TOKEN_KEY, tenantId, channel.tokenCipher);
    cached = { sender: createWhatsAppSender({ phoneNumberId: channel.phoneNumberId, accessToken, timeoutMs: UPSTREAM_TIMEOUT_MS }), at: Date.now() };
    return cached.sender;
  };
  return {
    async send(to, content, opts) {
      let sender: WhatsAppSender | null;
      try {
        sender = await get();
      } catch {
        return { ok: false, kind: "retryable", message: "could not load the WhatsApp channel" };
      }
      if (!sender) return { ok: false, kind: "permanent", message: "WhatsApp is not connected" };
      return sender.send(to, content, opts);
    },
    async sendTyping(inboundExternalId) {
      const sender = await get().catch(() => null);
      if (sender) await sender.sendTyping(inboundExternalId);
    },
  };
}

const kvOf = (env: Env): KvLike => ({ get: (k) => env.CACHE.get(k), put: (k, v) => env.CACHE.put(k, v), delete: (k) => env.CACHE.delete(k) });

function parsePriceMap(raw: string | undefined): Record<string, string> {
  try {
    const v: unknown = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  } catch {
    return {};
  }
}

/** Queue message asking for a deleted tenant's R2 objects to be removed. Distinguished from RetryPointer by `kind`. */
interface TenantDataDeletion { kind: "delete_tenant_data"; tenantId: string }
const isDeletion = (b: unknown): b is TenantDataDeletion =>
  typeof b === "object" && b !== null && (b as TenantDataDeletion).kind === "delete_tenant_data" && typeof (b as TenantDataDeletion).tenantId === "string";
/** Per-tenant R2 prefix (media, exports). TODO: nothing writes here yet; webhook journal objects are keyed by date/hash, can span tenants, and age out by a bucket lifecycle rule instead. */
const tenantPrefix = (tenantId: string): string => `tenants/${tenantId}/`;

let turnstileWarned = false;

configureTenantDO(({ env: rawEnv, ctx }) => {
  const env = rawEnv as Env;
  // Platform circuit breaker: KV flag "circuit:model", set by POST /op/circuit, cached 30 s per object instance.
  const circuit = createCircuit(kvOf(env));
  // INTEGRATE: relies on ctx.id.name being set inside the object (objects are always created with idFromName(tenantId)).
  // If the runtime leaves it undefined, the tenant id must be stored in the object on first ingest instead.
  const tenantId = ctx.id.name;
  return {
    packs: [createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()],
    // An empty key makes model calls fail, which the runner reports as retry_later / handover; nothing is sent blind.
    agent: createAgentRunner({ model: anthropicModelClient(env.ANTHROPIC_API_KEY ?? "") }),
    whatsapp: tenantId ? lazyWhatsAppSender(env, tenantId) : null,
    domainRoutes,
    // The per-tenant daily LLM spend cap is enforced inside the engine from TenantLimits.dailyLlmUsdCap (configure).
    circuitOpen: circuit.circuitOpen,
  };
});

function tenantStub(env: Env, tenantId: string) {
  // TODO: EU tenants need env.TENANT.jurisdiction("eu") (architecture 8.7); needs tenants.country at lookup time.
  return env.TENANT.get(env.TENANT.idFromName(tenantId));
}

/* ---------- edge deps from Env ---------- */

type Tenant = TenantApi & TenantApiV2;

function buildDeps(env: Env): { app: AppDeps; store: ControlStore; resolveTenant: (id: string) => Promise<string | null>; getTenant: (id: string) => Tenant } {
  const store = createD1ControlStore(env.CONTROL_DB);
  // INTEGRATE: TenantDO extends DurableObject, so its public methods are callable over RPC on the stub.
  // INTEGRATE: the TenantApiV2 methods (visitorMessages, createLinkCode, closeUserSockets, usageSnapshot, configure) land in
  // src/tenant this round; TenantDO must expose them as public RPC methods.
  const getTenant = (tenantId: string): Tenant => tenantStub(env, tenantId) as unknown as Tenant;
  const tenantFetch = (tenantId: string, req: Request): Promise<Response> => tenantStub(env, tenantId).fetch(req) as unknown as Promise<Response>;
  const resolveTenant = createTenantResolver({
    cacheGet: (k) => env.CACHE.get(k),
    cachePut: (k, v, ttl) => env.CACHE.put(k, v, { expirationTtl: ttl }),
    lookup: (key) => lookupTenant(store, key),
  });
  const limit = createFixedWindowLimiter(
    { get: (k) => env.CACHE.get(k), put: (k, v, ttl) => env.CACHE.put(k, v, { expirationTtl: ttl }) },
    {
      "login:ip:": 10, "login:email:": 5, "verify:ip:": 20, "w:session:ip:": 20, "w:msg:ip:": 60, "w:msg:visitor:": 20, "w:ws:ip:": 30,
      "w:poll:ip:": 120, "w:poll:visitor:": 40, "w:link:ip:": 10, "w:link:visitor:": 3, "signup:ip:": 5, "signup:email:": 3, "invite:tenant:": 10,
    },
  );
  const sendEmail = async (to: string, subject: string, text: string): Promise<void> => {
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) throw new Error("email_not_configured");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error("email_send_failed");
  };
  const verifyTurnstile = async (token: string, ip: string): Promise<boolean> => {
    if (!env.TURNSTILE_SECRET) return false; // fail closed
    try {
      const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, ...(ip !== "unknown" ? { remoteip: ip } : {}) }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      return res.ok && ((await res.json()) as { success?: boolean }).success === true;
    } catch {
      return false;
    }
  };
  // Turnstile is skipped when the secret is unset (local dev). Loud on purpose: a production deploy must set it.
  const turnstileRequired = !!env.TURNSTILE_SECRET;
  if (!turnstileRequired && !turnstileWarned) {
    turnstileWarned = true;
    alert("turnstile_disabled", { reason: "TURNSTILE_SECRET is not set" });
  }
  // UNVERIFIED Paddle-shaped stub (see billing.ts). Replace or verify before taking payments.
  const billing = createPaddleBillingProvider({ priceToPlan: parsePriceMap(env.BILLING_PRICE_MAP), ...(env.BILLING_CHECKOUT_URL ? { checkoutBaseUrl: env.BILLING_CHECKOUT_URL } : {}) });
  const uncacheChannel = (phoneNumberId: string): Promise<void> => env.CACHE.delete(channelCacheKey(phoneNumberId));
  const kv = kvOf(env);
  const metaApp = { appId: env.META_APP_ID ?? "", appSecret: env.META_APP_SECRET ?? "" };
  const meta = { timeoutMs: UPSTREAM_TIMEOUT_MS };

  const app: AppDeps = {
    webhook: {
      appSecret: env.META_APP_SECRET,
      verifyToken: env.META_VERIFY_TOKEN,
      verifySignature: (raw, header, secret) => verifyWebhookSignature(raw, header, secret),
      verifyChallenge: (params, token) => verifyChallenge(params, token),
      parseWebhook,
      journalPut: async (key, body) => { await env.JOURNAL.put(key, body); },
      resolveTenant,
      getTenant,
      enqueueRetry: async (pointer) => { await env.RETRY_QUEUE.send(pointer); },
      alertUnknownNumber: (phoneNumberId, journalKey) => alert("unknown_number", { phoneNumberId, journalKey }),
    },
    auth: {
      store,
      appOrigin: env.APP_ORIGIN,
      limit,
      sendEmail,
      async closeUserSockets(tenantId, userId) {
        await getTenant(tenantId).closeUserSockets(userId);
      },
    },
    api: {
      store,
      appOrigin: env.APP_ORIGIN,
      sessionSecret: env.SESSION_SECRET,
      tokenKey: env.TOKEN_KEY,
      getTenant,
      tenantFetch,
      exchangeCode: async (code) => ({ accessToken: await exchangeCode(code, metaApp.appId, metaApp.appSecret, meta) }),
      listAccessibleNumbers: (accessToken) => listAccessibleNumbers(accessToken, metaApp, meta),
      onboarding: {
        subscribeApp: (wabaId, token) => subscribeApp(wabaId, token, meta),
        registerNumber: (phoneNumberId, token, pin) => registerNumber(phoneNumberId, token, pin, meta),
        hasPaymentMethod: (wabaId, token) => hasPaymentMethod(wabaId, token, meta),
        createUtilityTemplates: (wabaId, token) => createUtilityTemplates(wabaId, token, meta),
      },
      uncacheChannel,
      billing,
      cacheChannel: (phoneNumberId, tenantId) => env.CACHE.put(channelCacheKey(phoneNumberId), tenantId, { expirationTtl: 300 }),
      billingSecret: env.BILLING_WEBHOOK_SECRET,
    },
    widget: {
      store,
      sessionSecret: env.SESSION_SECRET,
      limit,
      getTenant,
      tenantFetch,
      turnstileRequired,
      verifyTurnstile,
    },
    account: {
      store,
      appOrigin: env.APP_ORIGIN,
      sendEmail,
      limit,
      turnstileRequired,
      verifyTurnstile,
      getTenant,
      billing,
      uncacheChannel,
      enqueueTenantDataDeletion: async (tenantId) => { await env.RETRY_QUEUE.send({ kind: "delete_tenant_data", tenantId } satisfies TenantDataDeletion); },
    },
    operator: {
      store,
      appOrigin: env.APP_ORIGIN,
      operatorToken: env.OPERATOR_TOKEN,
      operatorEmails: parseOperatorEmails(env.OPERATOR_EMAILS),
      getTenant,
      setCircuit: (open) => setCircuit(kv, open),
      getCircuit: () => readCircuit(kv),
    },
    ...(env.ASSETS ? { assets: (req: Request) => env.ASSETS!.fetch(req as never) as unknown as Promise<Response> } : {}),
    onError: (route, errorName) => console.error(JSON.stringify({ error: errorName, route })),
  };
  return { app, store, resolveTenant, getTenant };
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return createApp(buildDeps(env).app)(req);
  },

  async queue(batch: { messages: readonly RetryMessage[] }, env: Env): Promise<void> {
    const { resolveTenant, getTenant } = buildDeps(env);
    // Tenant data deletions share the queue with webhook retry pointers.
    const retries: RetryMessage[] = [];
    for (const msg of batch.messages) {
      if (!isDeletion(msg.body)) { retries.push(msg); continue; }
      try {
        // Only objects under the tenant's own prefix; one page per delivery, re-queued until the prefix is empty.
        const listed = await env.JOURNAL.list({ prefix: tenantPrefix(msg.body.tenantId), limit: 500 });
        if (listed.objects.length > 0) await env.JOURNAL.delete(listed.objects.map((o) => o.key));
        if (listed.truncated) await env.RETRY_QUEUE.send(msg.body);
        msg.ack();
      } catch {
        msg.retry({ delaySeconds: 60 });
      }
    }
    await handleRetryBatch({ messages: retries }, {
      journalGet: async (key) => (await env.JOURNAL.get(key))?.text() ?? null,
      parseWebhook,
      resolveTenant,
      getTenant,
      async deadLetter(pointer: RetryPointer, reason: string) {
        // Parked next to the journal so the operator can replay it; the body itself is already under pointer.journalKey.
        await env.JOURNAL.put(`dead/${pointer.journalKey}/${pointer.phoneNumberId}.json`, JSON.stringify({ ...pointer, reason, at: Date.now() }));
        alert("dead_letter", { journalKey: pointer.journalKey, reason });
      },
      alertUnknownNumber: (phoneNumberId, journalKey) => alert("unknown_number", { phoneNumberId, journalKey }),
      maxAttempts: 5,
    });
    // TODO: failed outbound sends are re-driven by the tenant object's own outbox/alarm, not by this queue yet.
  },

  async scheduled(event: { cron?: string }, env: Env): Promise<void> {
    // Platform jobs read and write Control D1 only (plus usageSnapshot / configure on each tenant object).
    const { store, getTenant } = buildDeps(env);
    const now = Date.now();
    if (event.cron === DAILY_CRON) {
      await runDaily({ store }, now);
      return;
    }
    await runHourly({ store, getTenant, alert }, now);
    // TODO: expired support_access clean-up, journal retention, old billing_events.
  },
};

/** Must match wrangler.jsonc triggers.crons: hourly "7 * * * *", daily "17 3 * * *". */
const DAILY_CRON = "17 3 * * *";
