// Small Fetch API helpers shared by the edge routes.

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export const error = (status: number, code: string, headers: Record<string, string> = {}): Response => json(status, { error: code }, headers);

/** Reads a JSON object body with a size cap. Returns null for missing, oversized or non-object bodies. */
export async function readJsonObject(req: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown> | null> {
  const v = await readJson(req, maxBytes);
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Reads any JSON body. Returns undefined when there is no body and null when it is invalid or too large. */
export async function readJson(req: Request, maxBytes = 64 * 1024): Promise<unknown> {
  const text = await req.text();
  if (text.length === 0) return undefined;
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Set by Cloudflare at the edge; a client cannot spoof it there. "unknown" only in tests and local dev. */
export const clientIp = (req: Request): string => req.headers.get("cf-connecting-ip") ?? "unknown";

export const isUpgrade = (req: Request): boolean => (req.headers.get("upgrade") ?? "").toLowerCase() === "websocket";

/** Identity headers the Worker sets on requests forwarded to the tenant object. Client-supplied copies are always stripped. */
export const IDENTITY_PREFIX = "x-wa-";
export const H = {
  tenantId: "x-wa-tenant-id",
  kind: "x-wa-conn-kind", // "staff" | "visitor"
  staffUserId: "x-wa-staff-user-id",
  staffRole: "x-wa-staff-role",
  staffName: "x-wa-staff-name", // encodeURIComponent
  visitorId: "x-wa-visitor-id",
} as const;

/** Socket paths the tenant object accepts (src/tenant/tenantDo.ts). */
export const staffSocketPath = (userId: string): string => `/ws/inbox/${encodeURIComponent(userId)}`;
export const visitorSocketPath = (conversationId: string): string => `/ws/visitor/${encodeURIComponent(conversationId)}`;

/** Copies the request for the tenant object: drops cookies, credentials and any client-sent identity header, then sets ours. */
export function forwardWithIdentity(req: Request, path: string, identity: Record<string, string>): Request {
  const headers = new Headers();
  req.headers.forEach((value, name) => {
    const n = name.toLowerCase();
    if (n.startsWith(IDENTITY_PREFIX) || n === "cookie" || n === "authorization") return;
    headers.set(name, value);
  });
  for (const [k, v] of Object.entries(identity)) headers.set(k, v);
  const url = new URL(req.url);
  url.pathname = path; // the tenant object trusts this path; it is built by the Worker, never taken from the client
  url.search = ""; // tokens in the query string stop at the Worker
  return new Request(url.toString(), { method: "GET", headers });
}
