// TenantDO through real Durable Object stubs in workerd: migrations, ingest, alarms, RPC, WebSockets, isolation.
import { listDurableObjectIds, runDurableObjectAlarm, runInDurableObject, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createDoDb } from "../../src/tenant/doDb";
import { CORE_MIGRATIONS, runMigrations } from "../../src/tenant/schema";
import type { TenantDO } from "../../src/tenant/tenantDo";
import { api, openSocket, owner, stubFor, tenantName, until, webMsg, type Stub } from "./helpers";

const sql = <T = Record<string, unknown>>(stub: Stub, query: string, ...params: unknown[]) =>
  runInDurableObject(stub, (_i, state) => createDoDb(state).exec<T>(query, ...params));

/**
 * Makes pending turns due now and fires the object's alarm with the pool helper, so no test waits for the debounce.
 * (The real alarm would fire by itself about a second later; one test below lets it.)
 */
async function runDueAlarm(stub: Stub): Promise<boolean> {
  await sql(stub, `UPDATE turns SET due_at = 0 WHERE status = 'pending'`);
  return runDurableObjectAlarm(stub);
}
const agentReplies = (stub: Stub) => sql<{ text: string; status: string }>(stub, `SELECT text, status FROM messages WHERE author = 'agent' ORDER BY seq`);

describe("migrations", () => {
  it("run on first use and are idempotent when the engine is built again", async () => {
    const stub = stubFor(tenantName("mig"));
    // Nothing has touched the object yet: no engine tables.
    expect(await sql(stub, `SELECT name FROM sqlite_master WHERE name = 'schema_migrations'`)).toEqual([]);
    const first = await api(stub).staffRequest(owner, "GET", "/conversations", null);
    expect(first.status).toBe(200);
    const applied = await sql<{ id: string; applied_at: number }>(stub, `SELECT id, applied_at FROM schema_migrations ORDER BY id`);
    expect(applied.map((r) => r.id)).toEqual(CORE_MIGRATIONS.map((m) => m.id));

    await stub.ingestWeb(webMsg("hello"));
    // Same storage, a fresh engine: what happens after an eviction or a deploy.
    await runInDurableObject(stub, (instance: TenantDO, state) => {
      runMigrations(createDoDb(state));
      (instance as unknown as { engine: unknown }).engine = null;
    });
    expect((await api(stub).staffRequest(owner, "GET", "/conversations", null)).status).toBe(200);
    expect(await sql(stub, `SELECT id, applied_at FROM schema_migrations ORDER BY id`)).toEqual(applied);
    expect(await sql(stub, `SELECT COUNT(*) AS n FROM messages`)).toEqual([{ n: 1 }]);
  });
});

describe("ingest and alarms", () => {
  it("ingestWeb schedules an alarm; running it produces one agent reply", async () => {
    const stub = stubFor(tenantName("turn"));
    const { conversationId } = await stub.ingestWeb(webMsg("what are your hours?"));
    expect(conversationId).toMatch(/^cv_/);
    const alarmAt = await runInDurableObject(stub, (_i, state) => state.storage.getAlarm());
    expect(alarmAt).toBeGreaterThan(Date.now() - 5000);

    expect(await runDueAlarm(stub)).toBe(true);
    const replies = await agentReplies(stub);
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text).toContain("what are your hours?");
    expect(replies[0]!.status).toBe("sent");
    expect(await sql(stub, `SELECT status FROM turns`)).toEqual([{ status: "done" }]);
    expect(await sql(stub, `SELECT status FROM outbox`)).toEqual([{ status: "sent" }]);
    // Nothing left to do: a second alarm run must not answer again.
    await runDurableObjectAlarm(stub);
    expect(await agentReplies(stub)).toHaveLength(1);
  });

  it("the real alarm fires on its own after the debounce, without the test helper", async () => {
    const stub = stubFor(tenantName("real-alarm"));
    await stub.ingestWeb(webMsg("ping"));
    const replies = await until(async () => { const r = await agentReplies(stub); return r.length ? r : null; });
    expect(replies).toHaveLength(1);
  });

  it("a duplicate ingest stores one message and returns the same conversation", async () => {
    const stub = stubFor(tenantName("dup"));
    const msg = webMsg("only once", "client-msg-1");
    const [a, b] = await Promise.all([stub.ingestWeb(msg), stub.ingestWeb(msg)]);
    const c = await stub.ingestWeb(msg);
    expect(b.conversationId).toBe(a.conversationId);
    expect(c.conversationId).toBe(a.conversationId);
    expect(await sql(stub, `SELECT COUNT(*) AS n FROM messages WHERE author = 'customer'`)).toEqual([{ n: 1 }]);
    await runDueAlarm(stub);
    expect(await agentReplies(stub)).toHaveLength(1);
  });

  it("an agent failure inside the alarm is contained: the turn is rescheduled and the alarm re-armed", async () => {
    const stub = stubFor(tenantName("fail"));
    await stub.ingestWeb(webMsg("please fail"));
    expect(await runDueAlarm(stub)).toBe(true);
    expect(await sql(stub, `SELECT status, attempts FROM turns`)).toEqual([{ status: "pending", attempts: 1 }]);
    expect(await agentReplies(stub)).toHaveLength(0);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBeGreaterThan(Date.now());
  });

  it("WhatsApp ingest, turn and send go through the injected sender", async () => {
    const stub = stubFor(tenantName("wa"));
    await stub.ingestWhatsApp({
      phoneNumberId: "100000000000001", echoes: [], statuses: [], events: [],
      messages: [{ externalId: "wamid.IN1", channel: "whatsapp", externalUserId: "15550000001", phone: "15550000001", timestamp: Date.now(), kind: "text", text: "hi there" }],
    });
    expect(await runDueAlarm(stub)).toBe(true);
    const out = await sql<{ status: string; external_id: string }>(stub, `SELECT status, external_id FROM outbox`);
    expect(out).toHaveLength(1);
    expect(out[0]!.status).toBe("sent");
    expect(out[0]!.external_id).toMatch(/^wamid\.FAKE/);
  });
});

describe("tenant identity inside the object", () => {
  it("reports what ctx.id.name is in an RPC call and inside the alarm handler", async () => {
    const name = tenantName("ident");
    const stub = stubFor(name);
    const inRpc = await runInDurableObject(stub, (_i, state) => state.id.name);
    await stub.ingestWeb(webMsg("who are you"));
    await runDueAlarm(stub);
    const reply = (await agentReplies(stub))[0]!.text;
    const inAlarm = /name=([^;]*);tenant=([^\]]*)\]/.exec(reply)!;
    console.log(`[finding] ctx.id.name in RPC: ${JSON.stringify(inRpc)}; in alarm(): ${inAlarm[1]}; tenantId given to the deps factory: ${inAlarm[2]}`);
    // Whatever the runtime does with ctx.id.name, the id the factory receives must be right once it is known.
    if (inRpc !== undefined) expect(inRpc).toBe(name);
    if (inAlarm[1] !== "undefined") expect(inAlarm[1]).toBe(name);
  });

  it("init(tenantId) persists the id, is idempotent, survives a rebuilt engine and refuses another tenant", async () => {
    const name = tenantName("init");
    const stub = stubFor(name);
    await stub.init(name);
    await stub.init(name);
    expect(await sql(stub, `SELECT value FROM do_meta WHERE key = 'tenant_id'`)).toEqual([{ value: name }]);
    // Asserted inside the object: a rejection crossing RPC is also reported by this pool version as an unhandled error.
    await runInDurableObject(stub, async (instance: TenantDO) => {
      await expect(instance.init("someone-else")).rejects.toThrow(/another tenant/);
      (instance as unknown as { engine: unknown }).engine = null;
    });
    expect(await sql(stub, `SELECT value FROM do_meta WHERE key = 'tenant_id'`)).toEqual([{ value: name }]);
    await stub.ingestWeb(webMsg("after init"));
    await runDueAlarm(stub);
    expect((await agentReplies(stub))[0]!.text).toContain(`tenant=${name}]`);
  });

  it("an object addressed by a unique id (no name) learns its tenant id only through init", async () => {
    const id = env.TENANT.newUniqueId();
    const stub = env.TENANT.get(id);
    expect(await runInDurableObject(stub, (_i, state) => state.id.name)).toBeUndefined();
    await stub.ingestWeb(webMsg("first", undefined, "v-a"));
    await runDueAlarm(stub);
    expect((await agentReplies(stub))[0]!.text).toContain("tenant=null]");
    await stub.init("tenant-from-edge");
    await stub.ingestWeb(webMsg("second", undefined, "v-a"));
    await runDueAlarm(stub);
    expect((await agentReplies(stub))[1]!.text).toContain("tenant=tenant-from-edge]");
  });
});

describe("staffRequest over RPC", () => {
  it("round trips plain JSON: list, read, reply, mode, settings, usage, errors", async () => {
    const stub = stubFor(tenantName("staff"));
    const { conversationId } = await stub.ingestWeb(webMsg("need help"));

    const list = await api(stub).staffRequest(owner, "GET", "/conversations?channel=web", null);
    expect(list.status).toBe(200);
    expect(JSON.parse(JSON.stringify(list.body))).toEqual(list.body);
    const convs = (list.body as { conversations: Array<{ id: string; last_text: string }> }).conversations;
    expect(convs).toHaveLength(1);
    expect(convs[0]).toMatchObject({ id: conversationId, last_text: "need help" });

    const sent = await api(stub).staffRequest(owner, "POST", `/conversations/${conversationId}/messages`, { text: "On it" });
    expect(sent.status).toBe(201);
    expect((sent.body as { message: { author: string } }).message.author).toBe("staff");

    const msgs = await api(stub).staffRequest(owner, "GET", `/conversations/${conversationId}/messages`, { limit: 10 });
    const body = msgs.body as { conversation: { mode: string; needs_person: boolean }; messages: Array<{ text: string; status: string }> };
    expect(body.conversation).toMatchObject({ mode: "human", needs_person: false });
    expect(body.messages.map((m) => m.text)).toEqual(["need help", "On it"]);

    // A person took over: the pending turn was discarded, the alarm must not answer.
    await runDueAlarm(stub);
    expect(await agentReplies(stub)).toHaveLength(0);

    expect((await api(stub).staffRequest(owner, "POST", `/conversations/${conversationId}/mode`, { mode: "agent" })).body).toEqual({ id: conversationId, mode: "agent" });
    expect((await api(stub).staffRequest(owner, "PUT", "/settings", { handoverText: "Wait please", flags: { a: true, b: [1, null] } })).status).toBe(200);
    expect((await api(stub).staffRequest(owner, "GET", "/settings", undefined)).body).toEqual({ settings: { handoverText: "Wait please", flags: { a: true, b: [1, null] } } });
    expect((await api(stub).staffRequest(owner, "GET", "/usage", null)).status).toBe(200);
    expect(await api(stub).staffRequest({ ...owner, role: "viewer" }, "PUT", "/settings", {})).toEqual({ status: 403, body: { error: "read_only" } });
    expect(await api(stub).staffRequest(owner, "GET", "/nope", null)).toEqual({ status: 404, body: { error: "not_found" } });
  });
});

describe("WebSockets (hibernation API)", () => {
  it("rejects anything that is not a known upgrade path", async () => {
    const stub = stubFor(tenantName("ws-bad"));
    expect((await stub.fetch("https://tenant.internal/ws/inbox/u1")).status).toBe(426);
    expect((await stub.fetch("https://tenant.internal/ws/other/u1", { headers: { Upgrade: "websocket" } })).status).toBe(404);
    expect((await stub.fetch("https://tenant.internal/conversations", { headers: { Upgrade: "websocket" } })).status).toBe(404);
  });

  it("inbox sockets get staff events; a visitor socket gets only its own conversation's reply", async () => {
    const stub = stubFor(tenantName("ws"));
    const inbox = await openSocket(stub, "/ws/inbox/u_owner");
    const { conversationId } = await stub.ingestWeb(webMsg("hello from A", undefined, "visitor-A"));
    const other = await stub.ingestWeb(webMsg("hello from B", undefined, "visitor-B"));
    expect(other.conversationId).not.toBe(conversationId);
    const visitor = await openSocket(stub, `/ws/visitor/${conversationId}`);

    await until(async () => inbox.events.filter((e) => e.type === "message").length >= 2);
    expect(inbox.events[0]).toMatchObject({ type: "message", audience: "staff", conversationId });
    expect(visitor.events).toEqual([]); // staff-only events never reach a visitor

    await runDueAlarm(stub);
    await until(async () => visitor.events.length >= 1 && inbox.events.filter((e) => e.audience === "all").length >= 2);
    expect(visitor.events).toHaveLength(1);
    expect(visitor.events[0]).toMatchObject({ type: "message", audience: "all", conversationId });
    expect(JSON.stringify(visitor.events)).not.toContain("hello from B");
    expect(JSON.stringify(visitor.events)).not.toContain(other.conversationId);

    inbox.ws.send("ping");
    await until(async () => inbox.raw.includes("pong"));
    inbox.ws.close(1000, "bye");
    visitor.ws.close(1000, "bye");
  });

  it("closeUserSockets closes only that user's sockets", async () => {
    const stub = stubFor(tenantName("ws-close"));
    const a1 = await openSocket(stub, "/ws/inbox/user-a");
    const a2 = await openSocket(stub, "/ws/inbox/user-a");
    const b = await openSocket(stub, "/ws/inbox/user-b");
    const { conversationId } = await stub.ingestWeb(webMsg("one"));
    const visitor = await openSocket(stub, `/ws/visitor/${conversationId}`);
    await until(async () => a1.events.length === 1 && a2.events.length === 1 && b.events.length === 1);

    expect(await stub.closeUserSockets("user-a")).toBeUndefined();
    await until(async () => a1.closed() !== null && a2.closed() !== null);
    expect(a1.closed()).toMatchObject({ code: 4001 });
    expect(b.closed()).toBeNull();
    expect(visitor.closed()).toBeNull();
    expect(await runInDurableObject(stub, (_i, state) => state.getWebSockets("user:user-a").filter((w) => w.readyState === WebSocket.OPEN).length)).toBe(0);

    await stub.ingestWeb(webMsg("two"));
    await until(async () => b.events.length === 2);
    expect(a1.events).toHaveLength(1);
    expect(a2.events).toHaveLength(1);
    await stub.closeUserSockets("nobody"); // no-op
    expect(b.closed()).toBeNull();
    b.ws.close(1000, "bye");
    visitor.ws.close(1000, "bye");
  });
});

describe("tenant isolation", () => {
  it("two tenants' objects never see each other's rows, sockets or settings", async () => {
    const [nameA, nameB] = [tenantName("iso-a"), tenantName("iso-b")];
    const [a, b] = [stubFor(nameA), stubFor(nameB)];
    const inboxB = await openSocket(b, "/ws/inbox/u_owner");
    const sameMsg = webMsg("secret of tenant A", "same-client-id", "same-visitor");
    const convA = (await a.ingestWeb(sameMsg)).conversationId;
    await api(a).staffRequest(owner, "PUT", "/settings", { handoverText: "A only" });

    expect((await api(b).staffRequest(owner, "GET", "/conversations", null)).body).toMatchObject({ conversations: [] });
    expect((await api(b).staffRequest(owner, "GET", `/conversations/${convA}`, null)).status).toBe(404);
    expect((await api(b).staffRequest(owner, "GET", `/conversations/${convA}/messages`, null)).status).toBe(404);
    expect((await api(b).staffRequest(owner, "POST", `/conversations/${convA}/messages`, { text: "x" })).status).toBe(404);
    expect((await api(b).staffRequest(owner, "GET", "/settings", null)).body).toEqual({ settings: {} });

    // The same external ids in tenant B are B's own message, not a duplicate of A's.
    const convB = (await b.ingestWeb({ ...sameMsg, text: "tenant B text" })).conversationId;
    expect(convB).not.toBe(convA);
    await runDueAlarm(a);
    await runDueAlarm(b);
    const textsA = (await sql<{ text: string }>(a, `SELECT text FROM messages`)).map((r) => r.text).join("\n");
    const textsB = (await sql<{ text: string }>(b, `SELECT text FROM messages`)).map((r) => r.text).join("\n");
    expect(textsA).toContain("secret of tenant A");
    expect(textsA).not.toContain("tenant B text");
    expect(textsB).toContain("tenant B text");
    expect(textsB).not.toContain("secret of tenant A");
    expect(JSON.stringify(inboxB.events)).not.toContain("secret of tenant A");
    expect(inboxB.events.every((e) => e.conversationId === convB)).toBe(true);
    inboxB.ws.close(1000, "bye");

    const ids = (await listDurableObjectIds(env.TENANT)).map((i) => i.toString());
    expect(ids).toContain(env.TENANT.idFromName(nameA).toString());
    expect(env.TENANT.idFromName(nameA).toString()).not.toBe(env.TENANT.idFromName(nameB).toString());
  });
});

describe("TenantApiV2 over RPC", () => {
  it("configure, visitorMessages, createLinkCode and usageSnapshot delegate to the engine and return plain data", async () => {
    const stub = stubFor(tenantName("v2"));
    const rpc = api(stub);
    expect(await rpc.configure({ profile: { businessName: "Test Salon" }, whatsappNumber: "15550009999" })).toBeUndefined();
    const { conversationId } = await rpc.ingestWeb(webMsg("hello v2"));
    await runDueAlarm(stub);

    const { messages } = await rpc.visitorMessages(conversationId);
    expect(messages.map((m) => m.author)).toEqual(["customer", "agent"]);
    expect(messages[0]!.text).toBe("hello v2");
    expect((await rpc.visitorMessages(conversationId, messages[1]!.id)).messages).toEqual([]);
    expect((await rpc.visitorMessages("cv_does_not_exist")).messages).toEqual([]);

    const { code } = await rpc.createLinkCode(conversationId);
    expect(typeof code).toBe("string");
    expect(code.length).toBeGreaterThan(3);

    const snap = await rpc.usageSnapshot();
    expect(snap.month).toBe(new Date().toISOString().slice(0, 7));
    expect(snap.usage.replies).toBe(1);
  });
});
