// Safe fetch of an owner-supplied link (their website or menu page). Runs on Workers.
//
// What is enforced, per hop (the first URL and every redirect target):
//   https only, no credentials in the URL, default port only, hostname is not an IP literal, not localhost,
//   not *.localhost / *.internal / *.local, not a single-label name, and not one of our own domains.
// Plus: at most 2 redirects (followed by hand so each hop is re-checked), 5 s for the whole fetch including the
// body, 1 MB body cap, text/html or text/plain only.
//
// DNS rebinding, stated honestly: this is MITIGATED, NOT ELIMINATED. A Worker cannot resolve a name itself, pin the
// resolved address, or see which address `fetch` connected to, so a public-looking hostname that resolves to a
// private or special address passes the hostname check. What limits the damage: the request leaves from
// Cloudflare's network, not from a private network of ours (there is nothing "internal" next to a Worker unless a
// tunnel or VPC binding is added, and none is used here); our own hostnames are blocked by name; only GET with no
// credentials, cookies or secrets is sent; and the response is only ever turned into text for the model, never
// returned raw to the caller. If this code is ever run somewhere with a real private network, add a resolver-level check.

export class UrlGuardError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = "UrlGuardError"; this.code = code; }
}

export const URL_FETCH_TIMEOUT_MS = 5_000;
export const URL_MAX_BYTES = 1_000_000;
export const URL_MAX_REDIRECTS = 2;
const BLOCKED_SUFFIXES = [".localhost", ".internal", ".local"];

export interface UrlGuardOptions {
  /** Our own domains (apex names). The name itself and every subdomain are refused. */
  ownDomains?: string[];
}

/** Throws UrlGuardError unless the URL is allowed. Returns the parsed URL. */
export function assertUrlAllowed(raw: string, opts: UrlGuardOptions = {}): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new UrlGuardError("invalid_url"); }
  if (url.protocol !== "https:") throw new UrlGuardError("https_only");
  if (url.username !== "" || url.password !== "") throw new UrlGuardError("credentials_in_url");
  if (url.port !== "" && url.port !== "443") throw new UrlGuardError("port_not_allowed");
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) throw new UrlGuardError("invalid_url");
  // The URL parser has already turned 0x7f.1, 2130706433 and similar into dotted form, and keeps IPv6 in brackets.
  if (host.startsWith("[") || host.includes(":")) throw new UrlGuardError("ip_literal");
  if (/^\d+(\.\d+){3}$/.test(host)) throw new UrlGuardError("ip_literal");
  const labels = host.split(".");
  if (/^(0x[0-9a-f]+|\d+)$/.test(labels[labels.length - 1]!)) throw new UrlGuardError("ip_literal");
  if (host === "localhost" || labels.length < 2) throw new UrlGuardError("blocked_host");
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw new UrlGuardError("blocked_host");
  for (const d of opts.ownDomains ?? []) {
    const own = d.toLowerCase().replace(/^\.+|\.+$/g, "");
    if (own && (host === own || host.endsWith(`.${own}`))) throw new UrlGuardError("own_domain");
  }
  return url;
}

export interface SafeFetchOptions extends UrlGuardOptions {
  fetch: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

/** Fetches the page and returns it as plain text (HTML is stripped). Throws UrlGuardError with a content-free code. */
export async function fetchPageText(rawUrl: string, opts: SafeFetchOptions): Promise<{ text: string; finalUrl: string }> {
  const maxBytes = opts.maxBytes ?? URL_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? URL_MAX_REDIRECTS;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? URL_FETCH_TIMEOUT_MS);
  try {
    let url = assertUrlAllowed(rawUrl, opts);
    for (let hop = 0; ; hop++) {
      let res: Response;
      try {
        res = await opts.fetch(url.toString(), {
          method: "GET", redirect: "manual", signal: ctrl.signal,
          headers: { accept: "text/html, text/plain;q=0.9", "user-agent": "setup-import/1.0" },
        });
      } catch { throw new UrlGuardError(ctrl.signal.aborted ? "timeout" : "fetch_failed"); }
      if (res.status >= 300 && res.status < 400) {
        void res.body?.cancel().catch(() => undefined);
        const loc = res.headers.get("location");
        if (!loc) throw new UrlGuardError("bad_redirect");
        if (hop >= maxRedirects) throw new UrlGuardError("too_many_redirects");
        let next: string;
        try { next = new URL(loc, url).toString(); } catch { throw new UrlGuardError("bad_redirect"); }
        url = assertUrlAllowed(next, opts); // every hop is re-checked
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw new UrlGuardError("http_error");
      const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (type !== "text/html" && type !== "text/plain") throw new UrlGuardError("content_type_not_allowed");
      const declared = Number(res.headers.get("content-length") ?? "");
      if (Number.isFinite(declared) && declared > maxBytes) throw new UrlGuardError("too_large");
      const bytes = await readCapped(res, maxBytes, ctrl.signal);
      // TODO: honour a non-UTF-8 charset from the content-type header or a <meta> tag.
      const body = new TextDecoder("utf-8").decode(bytes);
      return { text: type === "text/html" ? htmlToText(body) : body, finalUrl: url.toString() };
    }
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(res: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { void reader.cancel().catch(() => undefined); throw new UrlGuardError("too_large"); }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof UrlGuardError) throw e;
    throw new UrlGuardError(signal.aborted ? "timeout" : "fetch_failed");
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Small tag stripper: enough to turn a menu or price page into lines of text. Not an HTML parser. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|head|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|object)\b[\s\S]*$/gi, " ") // unclosed block: drop the rest
    .replace(/<\/(td|th)\s*>/gi, " | ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|li|ul|ol|tr|table|h[1-6]|section|article|header|footer|dt|dd|dl|option|nav|main|aside)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/<[^>]*$/, " ");
  s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
  return s.split("\n").map((l) => l.replace(/[ \t\r\f\v ]+/g, " ").replace(/( \| )+$/, "").trim()).filter(Boolean).join("\n");
}
