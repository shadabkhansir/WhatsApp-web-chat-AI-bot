// Web Crypto only (works in Workers and in Node 20+).

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Returns null for anything that is not valid base64url. */
export function fromBase64Url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const toHex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(input: string | ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<string> {
  const data = typeof input === "string" ? enc.encode(input) : input;
  return toHex(await crypto.subtle.digest("SHA-256", data));
}

/** URL-safe random token, 256 bits by default. */
export function randomToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Constant-time string comparison (time depends only on the longer length). */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  return toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(message)));
}

/* ---------- tenant token encryption: AES-256-GCM, key = HKDF(TOKEN_KEY, info = tenant id) ---------- */

const TOKEN_SALT = enc.encode("wa-agent/tenant-token/v1");

async function tenantKey(tokenKey: string, tenantId: string): Promise<CryptoKey> {
  if (!tokenKey) throw new Error("token_key_missing");
  const ikm = await crypto.subtle.importKey("raw", enc.encode(tokenKey), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: TOKEN_SALT, info: enc.encode(tenantId) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Returns "v1.<iv>.<ciphertext>". The tenant id is also bound as additional data. */
export async function encryptTenantToken(tokenKey: string, tenantId: string, plaintext: string): Promise<string> {
  const key = await tenantKey(tokenKey, tenantId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(tenantId) }, key, enc.encode(plaintext));
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ct))}`;
}

/** Throws on a wrong tenant, wrong key or tampered ciphertext. */
export async function decryptTenantToken(tokenKey: string, tenantId: string, cipher: string): Promise<string> {
  const [v, ivB64, ctB64, extra] = cipher.split(".");
  const iv = ivB64 ? fromBase64Url(ivB64) : null;
  const ct = ctB64 ? fromBase64Url(ctB64) : null;
  if (v !== "v1" || !iv || !ct || extra !== undefined) throw new Error("token_cipher_malformed");
  const key = await tenantKey(tokenKey, tenantId);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(tenantId) }, key, ct);
  return dec.decode(pt);
}

/* ---------- visitor tokens: "v1.<payload>.<hmac>" ---------- */

export interface VisitorClaims {
  tenantId: string;
  widgetKey: string;
  visitorId: string;
  /** ms since epoch */
  exp: number;
  /** Set by the server after the visitor's first message; the only conversation this visitor may listen to. */
  conversationId?: string;
}

const VISITOR_PREFIX = "visitor-token/v1:"; // domain separation from other uses of the same secret

export async function signVisitorToken(secret: string, claims: VisitorClaims): Promise<string> {
  if (!secret) throw new Error("session_secret_missing");
  const payload = toBase64Url(enc.encode(JSON.stringify({ t: claims.tenantId, k: claims.widgetKey, v: claims.visitorId, e: claims.exp, ...(claims.conversationId ? { c: claims.conversationId } : {}) })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(VISITOR_PREFIX + payload));
  return `v1.${payload}.${toBase64Url(new Uint8Array(sig))}`;
}

/**
 * Returns the claims when the signature is valid and the token has not expired, else null.
 * graceMs lets a caller accept a recently expired token (renewal only); the caller must check `exp` itself then.
 */
export async function verifyVisitorToken(secret: string, token: string, now: number, graceMs = 0): Promise<VisitorClaims | null> {
  if (!secret || typeof token !== "string" || token.length > 2048) return null;
  const [v, payload, sigB64, extra] = token.split(".");
  if (v !== "v1" || !payload || !sigB64 || extra !== undefined) return null;
  const sig = fromBase64Url(sigB64);
  const raw = fromBase64Url(payload);
  if (!sig || !raw) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), sig, enc.encode(VISITOR_PREFIX + payload));
  if (!ok) return null;
  try {
    const p = JSON.parse(dec.decode(raw)) as Record<string, unknown>;
    if (typeof p.t !== "string" || typeof p.k !== "string" || typeof p.v !== "string" || typeof p.e !== "number") return null;
    if (p.e + graceMs <= now) return null;
    if (p.c !== undefined && typeof p.c !== "string") return null;
    return { tenantId: p.t, widgetKey: p.k, visitorId: p.v, exp: p.e, ...(p.c ? { conversationId: p.c } : {}) };
  } catch {
    return null;
  }
}
