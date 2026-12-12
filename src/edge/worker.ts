// Composition root: the ONLY edge file that imports other modules. Everything else takes injected collaborators.
// Spots that depend on another module's final shape are marked `// INTEGRATE:`.
import { anthropicModelClient, createAgentRunner } from "../agent";
import { createBookingPack, createCorePack, createKnowledgePack, createLeadsPack } from "../domain";
import { createWhatsAppSender, exchangeCode, listAccessibleNumbers, parseWebhook, verifyChallenge, verifyWebhookSignature } from "../meta";
import type { TenantApi, WhatsAppSender } from "../shared/contracts";
// INTEGRATE: src/tenant/index.ts is Node-safe and does not export the class; the Durable Object lives in tenantDo.ts.
import { TenantDO, configureTenantDO } from "../tenant/tenantDo";
import { createD1ControlStore } from "./controlStore";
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

configureTenantDO(({ env: rawEnv, ctx }) => {
  const env = rawEnv as Env;
  // INTEGRATE: relies on ctx.id.name being set inside the object (objects are always created with idFromName(tenantId)).
  // If the runtime leaves it undefined, the tenant id must be stored in the object on first ingest instead.
  const tenantId = ctx.id.name;
  return {
    packs: [createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()],
    // An empty key makes model calls fail, which the runner reports as retry_later / handover; nothing is sent blind.
    agent: createAgentRunner({ model: anthropicModelClient(env.ANTHROPIC_API_KEY ?? "") }),
    whatsapp: tenantId ? lazyWhatsAppSender(env, tenantId) : null,
    // INTEGRATE: domainRoutes ("/items", "/bookings", "/staff", "/leads") are not wired yet; those staff paths answer 404.
    // INTEGRATE: circuitOpen (daily LLM spend cap per tenant) is not wired.
  };
});

function tenantStub(env: Env, tenantId: string) {
  // TODO: EU tenants need env.TENANT.jurisdiction("eu") (architecture 8.7); needs tenants.country at lookup time.
  return env.TENANT.get(env.TENANT.idFromName(tenantId));
}

/* ---------- edge deps from Env ---------- */

function buildDeps(env: Env): { app: AppDeps; store: ControlStore; resolveTenant: (id: string) => Promise<string | null>; getTenant: (id: string) => TenantApi } {
  const store = createD1ControlStore(env.CONTROL_DB);
  // INTEGRATE: TenantDO extends DurableObject, so its public methods are callable over RPC on the stub.
  const getTenant = (tenantId: string): TenantApi => tenantStub(env, tenantId) as unknown as TenantApi;
  const tenantFetch = (tenantId: string, req: Request): Promise<Response> => tenantStub(env, tenantId).fetch(req) as unknown as Promise<Response>;
  const resolveTenant = createTenantResolver({
    cacheGet: (k) => env.CACHE.get(k),
    cachePut: (k, v, ttl) => env.CACHE.put(k, v, { expirationTtl: ttl }),
    lookup: (key) => lookupTenant(store, key),
  });
  const limit = createFixedWindowLimiter(
    { get: (k) => env.CACHE.get(k), put: (k, v, ttl) => env.CACHE.put(k, v, { expirationTtl: ttl }) },
    { "login:ip:": 10, "login:email:": 5, "verify:ip:": 20, "w:session:ip:": 20, "w:msg:ip:": 60, "w:msg:visitor:": 20, "w:ws:ip:": 30 },
  );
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
      async sendEmail(to, subject, text) {
        if (!env.RESEND_API_KEY || !env.EMAIL_FROM) throw new Error("email_not_configured");
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
          body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text }),
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error("email_send_failed");
      },
      async closeUserSockets(tenantId, userId) {
        // INTEGRATE: closeUserSockets is an extra RPC method on TenantDO, not part of TenantApi.
        await (tenantStub(env, tenantId) as unknown as { closeUserSockets(userId: string): Promise<number> }).closeUserSockets(userId);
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
      // INTEGRATE: after binding, call src/meta subscribeApp / registerNumber / createUtilityTemplates (see TODO in api.ts).
      cacheChannel: (phoneNumberId, tenantId) => env.CACHE.put(channelCacheKey(phoneNumberId), tenantId, { expirationTtl: 300 }),
      billingSecret: env.BILLING_WEBHOOK_SECRET,
    },
    widget: {
      store,
      sessionSecret: env.SESSION_SECRET,
      limit,
      getTenant,
      tenantFetch,
      async verifyTurnstile(token, ip) {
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
      },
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
    await handleRetryBatch(batch, {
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

  async scheduled(_event: unknown, env: Env): Promise<void> {
    // Platform jobs read and write Control D1 only.
    await createD1ControlStore(env.CONTROL_DB).purgeExpired(Date.now());
    // TODO: usage roll-up into usage_totals, expired support_access clean-up, journal retention.
  },
};
