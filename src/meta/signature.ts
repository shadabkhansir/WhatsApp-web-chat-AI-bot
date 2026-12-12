// Webhook authenticity. Web Crypto only (Workers and Node 20+).
const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  let out = "";
  for (const b of new Uint8Array(buf)) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Constant-time for equal lengths; length itself is not secret here (always 64 hex chars for a valid header). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verifies X-Hub-Signature-256 ("sha256=<hex>") over the exact raw request body.
 * Fails closed: empty secret, missing or malformed header all return false. Never throws.
 */
export async function verifyWebhookSignature(
  rawBody: string | ArrayBuffer,
  header: string | null | undefined,
  appSecret: string,
): Promise<boolean> {
  if (!appSecret || !header) return false;
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(header.trim());
  if (!m || !m[1]) return false;
  try {
    const key = await crypto.subtle.importKey("raw", enc.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const data = typeof rawBody === "string" ? enc.encode(rawBody) : new Uint8Array(rawBody);
    const mac = await crypto.subtle.sign("HMAC", key, data);
    return timingSafeEqual(toHex(mac), m[1].toLowerCase());
  } catch {
    return false;
  }
}

/**
 * GET handshake: returns the hub.challenge to echo back (as text/plain, 200), or null (answer 403).
 * Fails closed when the verify token is not configured.
 */
export function verifyChallenge(query: URLSearchParams | string, verifyToken: string): string | null {
  if (!verifyToken) return null;
  const q = typeof query === "string" ? new URLSearchParams(query.includes("?") ? query.slice(query.indexOf("?") + 1) : query) : query;
  const token = q.get("hub.verify_token");
  const challenge = q.get("hub.challenge");
  if (q.get("hub.mode") !== "subscribe" || !token || !challenge) return null;
  return timingSafeEqual(token, verifyToken) ? challenge : null;
}
