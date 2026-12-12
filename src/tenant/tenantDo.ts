// Thin Durable Object wrapper around TenantEngine. Not covered by Node tests: keep logic in engine.ts.
// Covered in workerd by test/workers (npm run test:workers).
import { DurableObject } from "cloudflare:workers";
import type {
  AgentRunner, Db, InboundMessage, ParsedWebhook, SkillPack, StaffIdentity, TenantApi, TenantApiV2, WhatsAppSender,
} from "../shared/contracts";
import { createDoDb } from "./doDb";
import { TenantEngine, type DomainRoute, type TenantEvent } from "./engine";

export interface TenantDeps {
  packs: SkillPack[];
  agent: AgentRunner;
  whatsapp: WhatsAppSender | null;
  circuitOpen?: () => boolean;
  domainRoutes?: Record<string, DomainRoute>;
}
/**
 * Called once per object instance (and again if the tenant id becomes known later through init()).
 * `db` lets the factory read tenant settings. `tenantId` is the object's own tenant id: `ctx.id.name` when the
 * runtime provides it, else the id persisted by `init(tenantId)`, else null. Prefer it over reading `ctx.id.name`.
 */
export type TenantDepsFactory = (args: { env: unknown; db: Db; ctx: DurableObjectState; tenantId: string | null }) => TenantDeps;

let depsFactory: TenantDepsFactory | null = null;
/** src/edge calls this at module load to wire the real packs, agent runner and sender. */
export function configureTenantDO(factory: TenantDepsFactory): void { depsFactory = factory; }

// INTEGRATE: wave 2 engine methods (TenantApiV2). Called through this narrow shape so this file compiles whether
// or not engine.ts has them yet; once it does, the cast in `e2` can go.
interface EngineV2 {
  visitorMessages(conversationId: string, afterId?: string): unknown;
  createLinkCode(conversationId: string): unknown;
  usageSnapshot(): unknown;
  configure(patch: Parameters<TenantApiV2["configure"]>[0]): unknown;
}

const META_TABLE = `CREATE TABLE IF NOT EXISTS do_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;

export class TenantDO extends DurableObject implements TenantApi, TenantApiV2 {
  private engine: TenantEngine | null = null;
  private db: Db | null = null;

  private get database(): Db { return (this.db ??= createDoDb(this.ctx)); }

  private get e(): TenantEngine {
    if (this.engine) return this.engine;
    if (!depsFactory) throw new Error("TenantDO not configured: call configureTenantDO(factory) first");
    const db = this.database;
    const deps = depsFactory({ env: this.env, db, ctx: this.ctx, tenantId: this.tenantId() });
    this.engine = new TenantEngine({
      db, packs: deps.packs, agent: deps.agent, whatsapp: deps.whatsapp,
      ...(deps.circuitOpen ? { circuitOpen: deps.circuitOpen } : {}),
      ...(deps.domainRoutes ? { domainRoutes: deps.domainRoutes } : {}),
      clock: () => Date.now(),
      // Not awaited: the write is covered by the object's output gate, so nothing leaves before it is durable.
      setAlarm: (atMs) => { void this.ctx.storage.setAlarm(atMs); },
      webPush: (conversationId, event) => this.broadcast(conversationId, event),
    });
    return this.engine;
  }

  private get e2(): EngineV2 {
    const engine = this.e as unknown as Partial<EngineV2>;
    return {
      visitorMessages: (c, a) => this.v2(engine, "visitorMessages")(c, a),
      createLinkCode: (c) => this.v2(engine, "createLinkCode")(c),
      usageSnapshot: () => this.v2(engine, "usageSnapshot")(),
      configure: (p) => this.v2(engine, "configure")(p),
    };
  }
  private v2<K extends keyof EngineV2>(engine: Partial<EngineV2>, name: K): EngineV2[K] {
    const fn = engine[name];
    if (typeof fn !== "function") throw new Error(`TenantEngine.${name} is not implemented yet`);
    return (fn as (...a: unknown[]) => unknown).bind(engine) as EngineV2[K];
  }

  /* ---- identity ---- */

  /**
   * The tenant id of this object. Objects are always addressed with idFromName(tenantId), so `ctx.id.name` is the
   * tenant id where the runtime sets it. It is not guaranteed in every entry point (see test/workers/README.md),
   * so the id is also persisted in the object's own storage the first time it is known, and read from there after.
   */
  private tenantId(): string | null {
    const name = this.ctx.id.name;
    this.database.exec(META_TABLE);
    const stored = this.database.exec<{ value: string }>(`SELECT value FROM do_meta WHERE key = 'tenant_id'`)[0]?.value ?? null;
    if (name && !stored) this.database.exec(`INSERT OR IGNORE INTO do_meta (key, value) VALUES ('tenant_id', ?)`, name);
    return name ?? stored;
  }

  /**
   * Tells the object its tenant id. Idempotent. The edge calls it with the id it used for idFromName (from the
   * session or the Meta-verified channel, never from request input). Refuses to rebind an object to another tenant.
   */
  async init(tenantId: string): Promise<void> {
    if (typeof tenantId !== "string" || !tenantId) throw new Error("init: tenantId required");
    const known = this.tenantId();
    if (known === tenantId) return;
    if (known !== null) throw new Error("init: object already belongs to another tenant");
    this.database.exec(`INSERT INTO do_meta (key, value) VALUES ('tenant_id', ?)`, tenantId);
    // Deps built without a tenant id (e.g. no WhatsApp sender) are rebuilt on next use. State lives in SQLite.
    this.engine = null;
  }

  /* ---- TenantApi (RPC from src/edge) ---- */
  async ingestWhatsApp(parsed: ParsedWebhook): Promise<void> { await this.e.ingestWhatsApp(parsed); }
  async ingestWeb(msg: InboundMessage): Promise<{ conversationId: string }> {
    const r = await this.e.ingestWeb(msg);
    return { conversationId: r.conversationId };
  }
  async staffRequest(staff: StaffIdentity, method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const r = await this.e.staffRequest(staff, method, path, body);
    // Domain routes are injected code: make sure what crosses RPC is plain JSON (no class instances, functions, bigint).
    return { status: r.status, body: r.body === undefined ? null : JSON.parse(JSON.stringify(r.body)) };
  }

  /* ---- TenantApiV2 ---- */
  async visitorMessages(conversationId: string, afterId?: string): ReturnType<TenantApiV2["visitorMessages"]> {
    return (await this.e2.visitorMessages(conversationId, afterId)) as Awaited<ReturnType<TenantApiV2["visitorMessages"]>>;
  }
  async createLinkCode(conversationId: string): ReturnType<TenantApiV2["createLinkCode"]> {
    return (await this.e2.createLinkCode(conversationId)) as Awaited<ReturnType<TenantApiV2["createLinkCode"]>>;
  }
  async usageSnapshot(): ReturnType<TenantApiV2["usageSnapshot"]> {
    return (await this.e2.usageSnapshot()) as Awaited<ReturnType<TenantApiV2["usageSnapshot"]>>;
  }
  async configure(patch: Parameters<TenantApiV2["configure"]>[0]): Promise<void> { await this.e2.configure(patch); }

  /** Called by the edge when a member is removed or a session is revoked. Closes only that user's inbox sockets. */
  async closeUserSockets(userId: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets(`user:${userId}`)) {
      try { ws.close(4001, "session ended"); } catch { /* already closed */ }
    }
  }

  override async alarm(): Promise<void> { await this.e.alarm(); }

  /* ---- hibernating WebSockets ---- */

  /**
   * The edge authenticates, then forwards the upgrade here with trusted paths:
   *   /ws/inbox/<userId>            staff inbox socket
   *   /ws/visitor/<conversationId>  web visitor socket
   */
  override async fetch(request: Request): Promise<Response> {
    const seg = new URL(request.url).pathname.split("/").filter(Boolean);
    if (seg[0] !== "ws" || !seg[2] || seg.length !== 3) return new Response("not found", { status: 404 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const key = decodeURIComponent(seg[2]);
    const tags = seg[1] === "inbox" ? ["inbox", `user:${key}`] : seg[1] === "visitor" ? [`conv:${key}`] : null;
    // The runtime rejects tags longer than 256 characters; fail as a normal response instead of an exception.
    if (!tags || tags.some((t) => t.length > 256)) return new Response("not found", { status: 404 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], tags);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private broadcast(conversationId: string, event: TenantEvent): void {
    const data = JSON.stringify(event);
    const targets = [...this.ctx.getWebSockets("inbox")];
    if (event.audience === "all") targets.push(...this.ctx.getWebSockets(`conv:${conversationId}`));
    for (const ws of targets) { try { ws.send(data); } catch { /* socket gone */ } }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Sockets are push-only; messages come in over HTTP (ingestWeb / staffRequest).
    // TODO: periodic session re-check for inbox sockets (edge sends "recheck", or closes via closeUserSockets).
    if (message === "ping") ws.send("pong");
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // Complete the closing handshake. 1005/1006 (and other reserved codes) cannot be sent back.
    try { ws.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code); } catch { /* already closed */ }
  }
}
