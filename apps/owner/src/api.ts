// The one place that talks to the backend: cookie credentials, CSRF header, 401 -> login.
// With ?mock=1 every call is answered by mockServer.ts instead.

import type { LiveEvent } from "./types";
import { mockRequest, mockSubscribe } from "./mockServer";

export const isMock = new URLSearchParams(location.search).has("mock");

/** API origin: same origin by default; <meta name="api-origin" content="https://..."> overrides it. */
const ORIGIN = document.querySelector<HTMLMetaElement>('meta[name="api-origin"]')?.content || "";

const CSRF_KEY = "owner:csrf";
const USER_KEY = "owner:user";

export interface Session { name: string; role: string }

export function getSession(): Session | null {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || "null") as Session | null; } catch { return null; }
}

function setSession(csrf: string, s: Session): void {
  // TODO(backend): a GET /api/auth/session that re-issues the CSRF token would let us keep it in memory only.
  localStorage.setItem(CSRF_KEY, csrf);
  localStorage.setItem(USER_KEY, JSON.stringify(s));
}

export function clearSession(): void {
  localStorage.removeItem(CSRF_KEY);
  localStorage.removeItem(USER_KEY);
  stopLive();
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  if (isMock) return (await mockRequest(method, path, body)) as T;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["x-csrf-token"] = localStorage.getItem(CSRF_KEY) || "";
  let res: Response;
  try {
    res = await fetch(ORIGIN + path, { method, headers, credentials: "include", body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "You seem to be offline. Check your connection and try again.");
  }
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    clearSession();
    location.hash = "#/login";
    throw new ApiError(401, "Please sign in again.");
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { const j = (await res.json()) as { error?: string }; if (j.error) msg = j.error; } catch { /* no body */ }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204 || res.status === 202) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const get = <T>(path: string): Promise<T> => api<T>("GET", path);

export async function requestLink(email: string): Promise<void> { await api("POST", "/api/auth/request", { email }); }

export async function verify(token: string): Promise<Session> {
  const r = await api<{ csrf: string; user: { name: string }; role: string }>("POST", "/api/auth/verify", { token });
  const s = { name: r.user.name, role: r.role };
  setSession(r.csrf, s);
  return s;
}

export async function logout(): Promise<void> {
  try { await api("POST", "/api/auth/logout"); } catch { /* signing out locally is enough */ }
  clearSession();
}

// ---------- live updates ----------
type Listener = (e: LiveEvent) => void;
const listeners = new Set<Listener>();
let ws: WebSocket | null = null;
let retry = 0;
let timer = 0;
let wanted = false;
let unsubMock: (() => void) | null = null;

const emit = (e: LiveEvent): void => listeners.forEach((l) => l(e));

/** Subscribe to pushed messages and conversation changes. Returns the unsubscribe function. */
export function onLive(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function startLive(): void {
  if (wanted) return;
  wanted = true;
  if (isMock) { unsubMock = mockSubscribe(emit); return; }
  open();
}

function open(): void {
  if (!wanted || ws) return;
  const base = ORIGIN || location.origin;
  const sock = new WebSocket(base.replace(/^http/, "ws") + "/api/ws");
  ws = sock;
  sock.onopen = () => { retry = 0; };
  sock.onmessage = (ev) => {
    try { emit(JSON.parse(String(ev.data)) as LiveEvent); } catch { /* ignore malformed frames */ }
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    if (!wanted) return;
    // Reconnect with backoff: 1 s, 2 s, 4 s … capped at 30 s.
    timer = window.setTimeout(open, Math.min(30000, 1000 * 2 ** retry++));
  };
}

function stopLive(): void {
  wanted = false;
  clearTimeout(timer);
  unsubMock?.();
  unsubMock = null;
  ws?.close();
  ws = null;
}
