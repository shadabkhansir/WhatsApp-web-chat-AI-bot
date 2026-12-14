import { describe, expect, it } from "vitest";
import { createHarness, part } from "./testing";
import { createTenantResolver, handleRetryBatch, type RetryMessage, type RetryDeps } from "./webhook";

const post = (parts: unknown[], sig = "sig:app-secret") =>
  new Request("https://x.test/webhook/meta", { method: "POST", headers: { "x-hub-signature-256": sig }, body: JSON.stringify({ parts }) });

function bind(h: ReturnType<typeof createHarness>, phoneNumberId: string, tenantId: string) {
  h.store.channels.set(phoneNumberId, { phoneNumberId, wabaId: "w", tenantId, displayPhone: null, tokenCipher: "c" });
}

describe("meta webhook", () => {
  it("answers the challenge handshake and refuses a wrong verify token", async () => {
    const h = createHarness();
    const ok = await h.app(new Request("https://x.test/webhook/meta?hub.mode=subscribe&hub.verify_token=verify-token&hub.challenge=42"));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("42");
    const bad = await h.app(new Request("https://x.test/webhook/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42"));
    expect(bad.status).toBe(403);
  });

  it("rejects a bad signature with 401 and touches nothing", async () => {
    const h = createHarness();
    bind(h, "pn1", "tA");
    const res = await h.app(post([part("pn1")], "sig:wrong"));
    expect(res.status).toBe(401);
    expect(h.journal.size).toBe(0);
    expect(h.tenants.requested).toEqual([]);
  });

  it("fails closed with 500 when the app secret is missing, even with a plausible signature", async () => {
    const h = createHarness({ webhook: { appSecret: undefined } });
    bind(h, "pn1", "tA");
    const res = await h.app(post([part("pn1")], "sig:undefined"));
    expect(res.status).toBe(500);
    expect(h.tenants.requested).toEqual([]);
  });

  it("fails closed on GET when the verify token is missing", async () => {
    const h = createHarness({ webhook: { verifyToken: undefined } });
    const res = await h.app(new Request("https://x.test/webhook/meta?hub.mode=subscribe&hub.verify_token=undefined&hub.challenge=1"));
    expect(res.status).toBe(500);
  });

  it("journals and ingests a good delivery, routing each part to its own tenant", async () => {
    const h = createHarness();
    bind(h, "pn1", "tA");
    bind(h, "pn2", "tB");
    const res = await h.app(post([part("pn1", "m1"), part("pn2", "m2")]));
    expect(res.status).toBe(200);
    expect([...h.journal.keys()][0]).toMatch(/^2026-12-12\/[0-9a-f]{64}$/);
    expect(h.tenants.get("tA").whatsapp.map((p) => p.phoneNumberId)).toEqual(["pn1"]);
    expect(h.tenants.get("tB").whatsapp.map((p) => p.phoneNumberId)).toEqual(["pn2"]);
    expect(h.queued).toEqual([]);
  });

  it("queues a pointer (not the body) and still answers 200 when ingest fails", async () => {
    const h = createHarness();
    bind(h, "pn1", "tA");
    h.tenants.get("tA").failIngest = true;
    const res = await h.app(post([part("pn1")]));
    expect(res.status).toBe(200);
    expect(h.queued).toEqual([{ journalKey: [...h.journal.keys()][0], phoneNumberId: "pn1" }]);
  });

  it("answers 500 when both ingest and the queue fail", async () => {
    const h = createHarness({ webhook: { enqueueRetry: async () => { throw new Error("queue down"); } } });
    bind(h, "pn1", "tA");
    h.tenants.get("tA").failIngest = true;
    expect((await h.app(post([part("pn1")]))).status).toBe(500);
  });

  it("answers 500 when ingest fails and the journal write failed (a pointer would point at nothing)", async () => {
    const h = createHarness({ webhook: { journalPut: async () => { throw new Error("r2 down"); } } });
    bind(h, "pn1", "tA");
    h.tenants.get("tA").failIngest = true;
    expect((await h.app(post([part("pn1")]))).status).toBe(500);
    expect(h.queued).toEqual([]);
  });

  it("journals and alerts an unknown number, answers 200, and reaches no tenant", async () => {
    const h = createHarness();
    const res = await h.app(post([part("pn-unknown")]));
    expect(res.status).toBe(200);
    expect(h.journal.size).toBe(1);
    expect(h.unknown).toEqual(["pn-unknown"]);
    expect(h.tenants.requested).toEqual([]);
  });

  it("queues when the tenant lookup itself fails", async () => {
    const h = createHarness({ webhook: { resolveTenant: async () => { throw new Error("d1 down"); } } });
    expect((await h.app(post([part("pn1")]))).status).toBe(200);
    expect(h.queued).toHaveLength(1);
  });
});

describe("tenant resolver", () => {
  it("reads KV first, falls through to the store, and caches only hits", async () => {
    const kv = new Map<string, string>();
    let lookups = 0;
    const resolve = createTenantResolver({
      cacheGet: async (k) => kv.get(k) ?? null,
      cachePut: async (k, v) => { kv.set(k, v); },
      lookup: async (id) => { lookups++; return id === "pn1" ? "tA" : null; },
    });
    expect(await resolve("pn1")).toBe("tA");
    expect(await resolve("pn1")).toBe("tA");
    expect(lookups).toBe(1);
    expect(await resolve("nope")).toBeNull();
    expect(await resolve("nope")).toBeNull();
    expect(lookups).toBe(3);
  });
});

describe("retry queue consumer", () => {
  function setup(over: Partial<RetryDeps> = {}) {
    const h = createHarness();
    bind(h, "pn1", "tA");
    h.journal.set("2026-12-12/abc", JSON.stringify({ parts: [part("pn1", "m1"), part("pn2", "m2")] }));
    const dead: { reason: string }[] = [];
    const deps: RetryDeps = {
      journalGet: async (k) => h.journal.get(k) ?? null,
      parseWebhook: h.deps.webhook.parseWebhook,
      resolveTenant: h.deps.webhook.resolveTenant,
      getTenant: h.tenants.getTenant,
      deadLetter: async (_p, reason) => { dead.push({ reason }); },
      alertUnknownNumber: (id) => { h.unknown.push(id); },
      maxAttempts: 3,
      ...over,
    };
    const msg = (attempts: number, body: unknown = { journalKey: "2026-12-12/abc", phoneNumberId: "pn1" }) => {
      const m = { body, attempts, acked: 0, retried: [] as number[], ack() { m.acked++; }, retry(o?: { delaySeconds?: number }) { m.retried.push(o?.delaySeconds ?? 0); } };
      return m satisfies RetryMessage;
    };
    return { h, deps, dead, msg };
  }

  it("re-ingests only the pointer's phone number from the journal and acks", async () => {
    const { h, deps, msg } = setup();
    const m = msg(1);
    await handleRetryBatch({ messages: [m] }, deps);
    expect(m.acked).toBe(1);
    expect(h.tenants.get("tA").whatsapp.map((p) => p.phoneNumberId)).toEqual(["pn1"]);
    expect(h.tenants.requested).toEqual(["tA"]);
  });

  it("retries with growing backoff, then dead-letters at max attempts", async () => {
    const { h, deps, dead, msg } = setup();
    h.tenants.get("tA").failIngest = true;
    const first = msg(1), second = msg(2), last = msg(3);
    await handleRetryBatch({ messages: [first, second, last] }, deps);
    expect(first.retried).toEqual([5]);
    expect(second.retried).toEqual([10]);
    expect(last.acked).toBe(1);
    expect(dead).toEqual([{ reason: "max_attempts" }]);
  });

  it("dead-letters at once when the journal object is gone", async () => {
    const { deps, dead, msg } = setup();
    const m = msg(1, { journalKey: "missing", phoneNumberId: "pn1" });
    await handleRetryBatch({ messages: [m] }, deps);
    expect(dead).toEqual([{ reason: "journal_missing" }]);
    expect(m.acked).toBe(1);
  });
});

describe("account-level events", () => {
  it("routes a waba:<id> part by WABA id, and only when the WABA belongs to one tenant", async () => {
    const h = createHarness();
    bind(h, "pn1", "tA");
    h.store.channels.get("pn1")!.wabaId = "111";
    expect((await h.app(post([{ ...part("waba:111"), messages: [] }]))).status).toBe(200);
    expect(h.tenants.requested).toEqual(["tA"]);
    h.store.channels.set("pn2", { phoneNumberId: "pn2", wabaId: "111", tenantId: "tB", displayPhone: null, tokenCipher: "c" });
    expect((await h.app(post([{ ...part("waba:111", "m9"), messages: [] }]))).status).toBe(200);
    expect(h.tenants.requested).toEqual(["tA"]);
    expect(h.unknown).toEqual(["waba:111"]);
  });
});
