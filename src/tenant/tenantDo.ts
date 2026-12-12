// Thin Durable Object wrapper around TenantEngine. Not covered by Node tests: keep logic in engine.ts.
import { DurableObject } from "cloudflare:workers";
import type {
  AgentRunner, Db, InboundMessage, ParsedWebhook, SkillPack, StaffIdentity, TenantApi, WhatsAppSender,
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
/** Called once per object instance. `db` lets the factory read tenant settings (e.g. the phone number id). */
export type TenantDepsFactory = (args: { env: unknown; db: Db; ctx: DurableObjectState }) => TenantDeps;

let depsFactory: TenantDepsFactory | null = null;
/** src/edge calls this at module load to wire the real packs, agent runner and sender. */
export function configureTenantDO(factory: TenantDepsFactory): void { depsFactory = factory; }

export class TenantDO extends DurableObject implements TenantApi {
  private engine: TenantEngine | null = null;

  private get e(): TenantEngine {
    if (this.engine) return this.engine;
    if (!depsFactory) throw new Error("TenantDO not configured: call configureTenantDO(factory) first");
    const db = createDoDb(this.ctx);
    const deps = depsFactory({ env: this.env, db, ctx: this.ctx });
    this.engine = new TenantEngine({
      db, packs: deps.packs, agent: deps.agent, whatsapp: deps.whatsapp,
      ...(deps.circuitOpen ? { circuitOpen: deps.circuitOpen } : {}),
      ...(deps.domainRoutes ? { domainRoutes: deps.domainRoutes } : {}),
      clock: () => Date.now(),
      setAlarm: (atMs) => { void this.ctx.storage.setAlarm(atMs); },
      webPush: (conversationId, event) => this.broadcast(conversationId, event),
    });
    return this.engine;
  }

  /* ---- TenantApi (RPC from src/edge) ---- */
  ingestWhatsApp(parsed: ParsedWebhook): Promise<void> { return this.e.ingestWhatsApp(parsed); }
  ingestWeb(msg: InboundMessage): Promise<{ conversationId: string }> { return this.e.ingestWeb(msg); }
  staffRequest(staff: StaffIdentity, method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    return this.e.staffRequest(staff, method, path, body);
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
    if (seg[0] !== "ws" || !seg[2] || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("not found", { status: 404 });
    }
    const tags = seg[1] === "inbox" ? ["inbox", `user:${seg[2]}`] : seg[1] === "visitor" ? [`conv:${seg[2]}`] : null;
    if (!tags) return new Response("not found", { status: 404 });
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

  /** Called by the edge when a member is removed or a session is revoked. */
  async closeUserSockets(userId: string): Promise<number> {
    const sockets = this.ctx.getWebSockets(`user:${userId}`);
    for (const ws of sockets) { try { ws.close(4001, "session ended"); } catch { /* already closed */ } }
    return sockets.length;
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Sockets are push-only; messages come in over HTTP (ingestWeb / staffRequest).
    // TODO: periodic session re-check for inbox sockets (edge sends "recheck", or closes via closeUserSockets).
    if (message === "ping") ws.send("pong");
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ }
  }
}
