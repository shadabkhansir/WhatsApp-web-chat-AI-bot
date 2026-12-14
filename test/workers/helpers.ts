import { env } from "cloudflare:test";
import type { InboundMessage, StaffIdentity, TenantApi, TenantApiV2 } from "../../src/shared/contracts";

let n = 0;
/** A tenant name no other test uses: storage is shared across the file, isolation comes from the name. */
export const tenantName = (label: string): string => `t-${label}-${++n}-${crypto.randomUUID().slice(0, 8)}`;
export const stubFor = (name: string) => env.TENANT.get(env.TENANT.idFromName(name));
export type Stub = ReturnType<typeof stubFor>;

export const owner: StaffIdentity = { userId: "u_owner", role: "owner", name: "Owner" };

export function webMsg(text: string, externalId: string = crypto.randomUUID(), visitor = "visitor-1"): InboundMessage {
  return { externalId, channel: "web", externalUserId: visitor, timestamp: Date.now(), kind: "text", text };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function until<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 8000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("until: timed out");
    await sleep(50);
  }
}

/** Opens a WebSocket to the object the way the edge forwards an authenticated upgrade. */
export async function openSocket(stub: Stub, path: string) {
  const res = await stub.fetch(`https://tenant.internal${path}`, { headers: { Upgrade: "websocket" } });
  const ws = res.webSocket;
  if (res.status !== 101 || !ws) throw new Error(`upgrade failed: ${res.status}`);
  ws.accept();
  const events: Array<Record<string, unknown>> = [];
  const raw: string[] = [];
  let closed: { code: number; reason: string } | null = null;
  ws.addEventListener("message", (e) => {
    const data = String(e.data);
    raw.push(data);
    try { events.push(JSON.parse(data) as Record<string, unknown>); } catch { /* "pong" */ }
  });
  ws.addEventListener("close", (e) => { closed = { code: e.code, reason: e.reason }; });
  return { ws, events, raw, closed: () => closed };
}

/**
 * The stub's RPC surface as the edge sees it. The generated stub type maps `staffRequest` to `never` because its
 * `body: unknown` is not provably serialisable; the edge casts the same way (src/edge/worker.ts).
 */
export type TenantRpc = TenantApi & TenantApiV2 & { init(tenantId: string): Promise<void> };
export const api = (stub: Stub): TenantRpc => stub as unknown as TenantRpc;
