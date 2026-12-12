// Small fetch wrapper for the Graph API: timeout through AbortController, JSON in and out, never throws.
// Nothing here logs. Tokens travel only in the Authorization header (or where Meta requires, the query string).
import { DEFAULT_TIMEOUT_MS } from "./constants";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GraphError { message?: string; code?: number; error_subcode?: number; type?: string }

export type GraphResponse =
  | { kind: "ok"; status: number; json: Record<string, unknown> }
  | { kind: "http_error"; status: number; error: GraphError }
  | { kind: "timeout" }
  | { kind: "network" };

export interface GraphRequest {
  fetch?: FetchLike;
  timeoutMs?: number;
  method?: "GET" | "POST";
  token?: string;
  body?: unknown;
}

export async function graphRequest(url: string, req: GraphRequest = {}): Promise<GraphResponse> {
  const doFetch: FetchLike = req.fetch ?? ((u, i) => fetch(u, i));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    if (req.token) headers["Authorization"] = `Bearer ${req.token}`;
    if (req.body !== undefined) headers["Content-Type"] = "application/json";
    const res = await doFetch(url, {
      method: req.method ?? (req.body !== undefined ? "POST" : "GET"),
      headers,
      body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      signal: controller.signal,
    });
    let json: Record<string, unknown> = {};
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object") json = parsed as Record<string, unknown>;
    } catch { /* empty or non-JSON body */ }
    if (timedOut) return { kind: "timeout" };
    if (res.ok) return { kind: "ok", status: res.status, json };
    const e = json["error"];
    return { kind: "http_error", status: res.status, error: e && typeof e === "object" ? (e as GraphError) : {} };
  } catch {
    return timedOut ? { kind: "timeout" } : { kind: "network" };
  } finally {
    clearTimeout(timer);
  }
}

/** Error text safe to store: short, with long digit runs (phone numbers, ids) masked. */
export function safeErrorMessage(e: GraphError, status: number): string {
  const raw = typeof e.message === "string" && e.message ? e.message : `HTTP ${status}`;
  return raw.replace(/\d{7,}/g, "[redacted]").slice(0, 200);
}
