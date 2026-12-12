// The one place that talks to the backend: cookie credentials, CSRF header, 401 -> login, and every
// mapping between the backend's JSON (Raw* below) and the shapes the screens use (types.ts).
// With ?mock=1 every call is answered by mockServer.ts, which returns the same raw shapes as the real
// backend, so mock mode exercises these adapters too.

import { t } from "./i18n";
import { mockRequest, mockSubscribe } from "./mockServer";
import type {
  AccountEvent, Billing, Booking, Channel, ConnectStatus, Conversation, Filter, HoursRow, Item, ItemInput, Knowledge, Lead,
  LinkCode, LiveEvent, Me, Member, Message, Mode, Policy, Profile, Role, Settings, StaffMember, Template, Usage,
} from "./types";

export const isMock = new URLSearchParams(location.search).has("mock");

/** API origin: same origin by default; <meta name="api-origin" content="https://..."> overrides it. */
export const ORIGIN = document.querySelector<HTMLMetaElement>('meta[name="api-origin"]')?.content || "";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = "") { super(message); }
}

// ---------- transport ----------
// The CSRF token lives in memory only; GET /api/auth/session gives it back after a reload.
let csrf = "";
let me: Me | null = null;
let onSignedOut: () => void = () => {};

export const getMe = (): Me | null => me;
export function setSignedOutHandler(fn: () => void): void { onSignedOut = fn; }

/** Server error codes the owner may actually see, in plain words. */
const ERRORS: Record<string, string> = {
  owner_only: "Only the account owner can do this.",
  read_only: "Your role can view but not change things.",
  forbidden: "You are not allowed to do this.",
  rate_limited: "Too many tries. Wait a minute and try again.",
  bad_email: "That email address does not look right.",
  invalid_or_expired: "That link has expired or was already used.",
  no_tenant: "This email is not linked to a business yet.",
  not_found: "That was not found. It may have been removed.",
  text_required: "Write a message first.",
  number_bound_to_another_account: "This WhatsApp number is already connected to another account.",
  no_numbers: "Meta did not share a WhatsApp number. Try again and pick a number.",
  meta_exchange_failed: "Meta did not confirm the connection. Try again.",
  not_configured: "This is not set up on the server yet.",
  bad_business_name: "Enter a business name of up to 80 characters.",
  bad_timezone: "Pick a time zone from the list, for example Asia/Dubai.",
  industry_not_supported: "Sorry, we cannot serve this type of business yet.",
  turnstile_failed: "We could not confirm you are a person. Reload the page and try again.",
  seat_limit: "Your plan has no free seats. Remove someone or upgrade.",
  cannot_change_self: "You cannot change your own role.",
  cannot_remove_self: "You cannot remove yourself.",
  web_conversation_required: "This only works in a website chat.",
};

async function raw<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
  if (isMock) return (await mockRequest(method, path, body)) as T;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["x-csrf-token"] = csrf;
  let res: Response;
  try {
    res = await fetch(ORIGIN + path, { method, headers, credentials: "include", body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, t("You seem to be offline. Check your connection and try again."));
  }
  if (res.ok) {
    if (res.status === 204 || res.status === 202) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
  let code = "";
  try { code = String(((await res.json()) as { error?: unknown }).error || ""); } catch { /* no body */ }
  const open = path.startsWith("/api/auth/") || path === "/api/signup";
  if (res.status === 401 && !open) {
    dropSession();
    onSignedOut();
    throw new ApiError(401, t("Please sign in again."), code);
  }
  // A stale CSRF token (another tab signed in again): fetch the current one and retry once.
  if (res.status === 403 && code === "bad_csrf" && !retried && (await restoreSession())) return raw<T>(method, path, body, true);
  throw new ApiError(res.status, ERRORS[code] ? t(ERRORS[code]!) : code ? `${t("Request failed")} (${code})` : `${t("Request failed")} (${res.status})`, code);
}

// ---------- small readers: the backend is trusted, but shapes drift, so every field has a fallback ----------
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : d);
const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
const numOrNull = (v: unknown): number | null => (v == null || v === "" ? null : num(v, 0));
const flag = (v: unknown): boolean => v === true || v === 1 || v === "1" || v === "true";
const strs = (v: unknown): string[] => arr(v).filter((x): x is string => typeof x === "string");
/** Milliseconds from a number or an ISO string. */
const stamp = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && v ? (Number.isFinite(Number(v)) ? Number(v) : Date.parse(v) || 0) : 0);
const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T => (all.includes(v as T) ? (v as T) : d);
const enc = encodeURIComponent;

// ---------- adapters (exported for the mock and for a future contract test) ----------
const MODES = ["agent", "human", "paused"] as const;
const ROLES = ["owner", "agent", "viewer"] as const;

/** Engine row: snake_case, 0/1 flags, contact name in `profile_name` (src/tenant/engine.ts listConversations). */
export function toConversation(r: unknown): Conversation {
  const o = obj(r);
  const channel = oneOf<Channel>(o.channel, ["whatsapp", "web"], "web");
  return {
    id: str(o.id),
    contactName: str(o.profile_name) || str(o.phone) || (channel === "web" ? t("Web visitor") : t("Customer")),
    channel,
    mode: oneOf<Mode>(o.mode, MODES, "agent"),
    lastText: str(o.last_text),
    lastAt: stamp(o.last_at ?? o.last_customer_at ?? o.created_at),
    needsPerson: flag(o.needs_person),
  };
}

export function toMessage(r: unknown): Message {
  const o = obj(r);
  return {
    id: str(o.id), seq: num(o.seq), direction: o.direction === "in" ? "in" : "out",
    author: oneOf<Message["author"]>(o.author, ["customer", "agent", "staff", "app", "system"], "system"),
    kind: str(o.kind, "text"), text: str(o.text), at: stamp(o.at), status: str(o.status),
  };
}

/** Engine: GET /settings -> {settings: {profile: {...}, autoReplies: [...], ...other keys}}. */
export function toSettings(r: unknown): Settings {
  const s = obj(obj(r).settings);
  const p = obj(s.profile);
  return {
    profile: {
      businessName: str(p.businessName), timezone: str(p.timezone, "UTC"), instructions: str(p.instructions),
      alwaysHandoverTopics: strs(p.alwaysHandoverTopics), languages: strs(p.languages),
    },
    autoReplies: strs(s.autoReplies),
  };
}

export function toItem(r: unknown): Item {
  const o = obj(r);
  return {
    id: str(o.id), kind: oneOf<Item["kind"]>(o.kind, ["service", "product", "faq"], "service"), name: str(o.name), description: str(o.description),
    priceMinor: numOrNull(o.priceMinor), currency: o.currency ? str(o.currency) : null, durationMin: numOrNull(o.durationMin), active: o.active !== false,
  };
}
const toHours = (v: unknown): HoursRow[] => arr(v).map((x) => { const o = obj(x); return { weekday: num(o.weekday), openMin: num(o.openMin), closeMin: num(o.closeMin) }; });
const toPolicies = (v: unknown): Policy[] => arr(v).map((x) => ({ key: str(obj(x).key), text: str(obj(x).text) }));

export function toBooking(r: unknown): Booking {
  const o = obj(r);
  return {
    id: str(o.id), contactName: str(o.contactName) || t("Customer"), itemName: str(o.itemName), staffName: str(o.staffName),
    startAt: stamp(o.startAt), endAt: stamp(o.endAt),
    status: oneOf<Booking["status"]>(o.status, ["requested", "confirmed", "cancelled", "completed", "no_show"], "requested"),
  };
}

export function toLead(r: unknown): Lead {
  const o = obj(r);
  const data: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(o.data))) data[k] = str(v);
  return { id: str(o.id), contactName: str(o.contactName) || t("Customer"), status: str(o.status), data, createdAt: stamp(o.createdAt) };
}

/** Engine: {month, usage: {replies, replies_web, replies_whatsapp, wa_free, wa_billable, …token counters}}. */
export function toUsage(r: unknown): Usage {
  const o = obj(r); const u = obj(o.usage);
  return { month: str(o.month), replies: num(u.replies), repliesWeb: num(u.replies_web), repliesWhatsapp: num(u.replies_whatsapp), waFree: num(u.wa_free), waBillable: num(u.wa_billable) };
}

export function toStaff(r: unknown): StaffMember {
  const o = obj(r);
  // TODO(backend): GET /staff returns only {id,name,active}; itemIds and hours are read when present.
  return { id: str(o.id), name: str(o.name), active: o.active !== false, itemIds: Array.isArray(o.itemIds) ? strs(o.itemIds) : null, hours: Array.isArray(o.hours) ? toHours(o.hours) : null };
}

/**
 * src/edge/account.ts: {user, role, tenant, plan: {id,name}|null, subscriptionStatus, trialEndsAt, tenants}.
 * The earlier draft nested status and trialEndsAt inside `plan`; both are read.
 */
export function toMe(r: unknown): Me {
  const o = obj(r); const u = obj(o.user); const tn = obj(o.tenant); const p = obj(o.plan);
  const status = str(o.subscriptionStatus) || str(p.status);
  const trial = o.trialEndsAt ?? p.trialEndsAt;
  return {
    name: str(u.name) || str(u.email), email: str(u.email), role: oneOf<Role>(o.role, ROLES, "viewer"),
    tenantId: str(tn.id), tenantName: str(tn.name),
    plan: o.plan || status ? { name: str(p.name), status, trialEndsAt: trial == null ? null : stamp(trial) } : null,
    // TODO(backend): /api/me does not document a widget key; the Simulator needs one (tenant.widgetKey is read if sent).
    widgetKey: str(tn.widgetKey) || str(o.widgetKey) || null,
  };
}

export function toMember(r: unknown): Member {
  const o = obj(r);
  const email = str(o.email);
  return { id: str(o.userId) || str(o.id) || email, email, name: str(o.name) || email, role: oneOf<Role>(o.role, ROLES, "viewer"), pending: flag(o.pending) || o.status === "invited" };
}

const httpsUrl = (v: unknown): string | null => (typeof v === "string" && /^https:\/\//.test(v) ? v : null);
/** Only real WhatsApp links are passed on, so a bad payload cannot plant another URL. */
const waUrl = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/(wa\.me|api\.whatsapp\.com)\//.test(v) ? v : null);

/**
 * src/edge/account.ts: {plan: {id,name,…}|null, status, limits: {repliesPerMonth}, usage: {month, usage: {replies}},
 * plans: [{id,name,priceUsd,repliesPerMonth}], checkout: {planId: url|null}}. The earlier draft was
 * {plan, status, usage: {replies, limit}, checkoutUrl}; both are read.
 */
export function toBilling(r: unknown): Billing {
  const o = obj(r); const u = obj(o.usage); const counters = obj(u.usage); const p = obj(o.plan); const checkout = obj(o.checkout);
  const upgrades = arr(o.plans).map((x) => {
    const pl = obj(x);
    return { id: str(pl.id), name: str(pl.name), priceUsd: num(pl.priceUsd), repliesPerMonth: num(pl.repliesPerMonth), url: httpsUrl(checkout[str(pl.id)]) };
  }).filter((x) => x.url && x.id !== str(p.id));
  return {
    plan: typeof o.plan === "string" ? o.plan : str(p.name), status: str(o.status),
    replies: num(counters.replies ?? u.replies), limit: num(obj(o.limits).repliesPerMonth ?? u.limit ?? p.repliesPerMonth),
    checkoutUrl: httpsUrl(o.checkoutUrl), upgrades,
  };
}

/**
 * POST /api/connect/meta -> {ok, numbers, subscribed, registered, paymentMethod: bool|null, templates: [{name,language,ok}]}.
 * GET  /api/connect/meta/status -> {connected, numbers, paymentMethod: bool|null} only. Missing or null = unknown.
 */
export function toConnectStatus(r: unknown): ConnectStatus {
  const o = obj(r);
  const tri = (v: unknown): boolean | null => (v === undefined || v === null ? null : flag(v));
  const templates = Array.isArray(o.templates) ? o.templates.length > 0 && o.templates.every((x) => flag(obj(x).ok)) : tri(o.templates);
  return { connected: o.connected === undefined ? arr(o.numbers).length > 0 || flag(o.ok) : flag(o.connected), subscribed: tri(o.subscribed), registered: tri(o.registered), paymentMethod: tri(o.paymentMethod), templates };
}

const toTemplate = (r: unknown): Template => {
  const o = obj(r); const n = typeof o.name === "string" ? { en: o.name, ar: o.name } : obj(o.name);
  return { id: str(o.id), name: { en: str(n.en) || str(o.id), ar: str(n.ar) || str(n.en) || str(o.id) } };
};
/** The engine names the link `url`; /widget/link names it `waUrl`. */
const toLinkCode = (r: unknown): LinkCode => ({ code: str(obj(r).code), waUrl: waUrl(obj(r).waUrl) || waUrl(obj(r).url) });

// ---------- session ----------
function dropSession(): void { csrf = ""; me = null; stopLive(); }

function adoptSession(r: unknown): void {
  const o = obj(r);
  csrf = str(o.csrf) || csrf;
  me = { ...toMe(o), plan: me?.plan ?? null, tenantId: me?.tenantId ?? "", tenantName: me?.tenantName ?? "", widgetKey: me?.widgetKey ?? null };
}

/** Called at start-up and after a stale CSRF token. True when a session exists. */
export async function restoreSession(): Promise<boolean> {
  try {
    adoptSession(await raw<unknown>("GET", "/api/auth/session"));
  } catch { return false; }
  try { me = toMe(await raw<unknown>("GET", "/api/me")); } catch { /* /api/me is newer than the session route; the basics are enough */ }
  return true;
}

export async function requestLink(email: string): Promise<void> { await raw("POST", "/api/auth/request", { email }); }

export async function verify(token: string): Promise<void> {
  adoptSession(await raw<unknown>("POST", "/api/auth/verify", { token }));
  try { me = toMe(await raw<unknown>("GET", "/api/me")); } catch { /* see restoreSession */ }
}

export async function logout(): Promise<void> {
  try { await raw("POST", "/api/auth/logout"); } catch { /* signing out locally is enough */ }
  dropSession();
}

export interface SignupInput { email: string; businessName: string; timezone: string; country: string; industry: string; turnstileToken?: string }
export async function signup(input: SignupInput): Promise<void> { await raw("POST", "/api/signup", input); }

// ---------- conversations ----------
const FILTER_QUERY: Record<Filter, string> = { needs_person: "needs_person=1", agent: "mode=agent&needs_person=0", all: "" };
const names = new Map<string, Conversation>();

export async function listConversations(filter: Filter): Promise<{ conversations: Conversation[]; repliesDelayed: boolean }> {
  const q = FILTER_QUERY[filter];
  const r = obj(await raw<unknown>("GET", `/api/t/conversations?limit=200${q ? "&" + q : ""}`));
  const conversations = arr(r.conversations).map(toConversation);
  for (const c of conversations) names.set(c.id, c);
  return { conversations, repliesDelayed: flag(r.repliesDelayed) };
}

/**
 * One conversation with its messages. Mode and the needs-a-person flag come with the messages; the contact name
 * only comes with the list. TODO(backend): put the contact name in GET /conversations/:id/messages.
 */
export async function getConversation(id: string): Promise<{ conversation: Conversation; messages: Message[] }> {
  const r = obj(await raw<unknown>("GET", `/api/t/conversations/${enc(id)}/messages?limit=200`));
  if (!names.has(id)) { try { await listConversations("all"); } catch { /* the name is a nicety */ } }
  const known = names.get(id);
  const head = toConversation({ ...obj(r.conversation), id });
  const messages = arr(r.messages).map(toMessage);
  const last = messages[messages.length - 1];
  return {
    conversation: { ...head, contactName: known?.contactName || head.contactName, lastText: last?.text || known?.lastText || "", lastAt: last?.at || known?.lastAt || 0 },
    messages,
  };
}

export async function sendReply(id: string, text: string): Promise<Message> {
  return toMessage(obj(await raw<unknown>("POST", `/api/t/conversations/${enc(id)}/messages`, { text })).message);
}
export async function setMode(id: string, mode: Mode): Promise<void> { await raw("POST", `/api/t/conversations/${enc(id)}/mode`, { mode }); }
export async function createLinkCode(id: string): Promise<LinkCode> { return toLinkCode(await raw<unknown>("POST", `/api/t/conversations/${enc(id)}/link-code`, {})); }

// ---------- settings, usage ----------
export async function getSettings(): Promise<Settings> { return toSettings(await raw<unknown>("GET", "/api/t/settings")); }
/** The engine stores each top-level key of the body as one settings key, so the body is {profile, autoReplies}. */
export async function saveSettings(s: Settings): Promise<void> { await raw("PUT", "/api/t/settings", { profile: s.profile, autoReplies: s.autoReplies }); }
export async function saveProfile(profile: Profile): Promise<void> { await raw("PUT", "/api/t/settings", { profile }); }
export async function getUsage(): Promise<Usage> { return toUsage(await raw<unknown>("GET", "/api/t/usage")); }

// ---------- knowledge ----------
export async function getKnowledge(): Promise<Knowledge> {
  const r = obj(await raw<unknown>("GET", "/api/t/items"));
  return { items: arr(r.items).map(toItem), hours: toHours(r.hours), policies: toPolicies(r.policies) };
}
/** Create and edit are both POST: /items makes a new one, /items/:id replaces that one (there is no PUT). */
export async function saveItem(input: ItemInput, id?: string): Promise<Item> {
  return toItem(obj(await raw<unknown>("POST", id ? `/api/t/items/${enc(id)}` : "/api/t/items", input)).item);
}
export async function deleteItem(id: string): Promise<void> { await raw("DELETE", `/api/t/items/${enc(id)}`); }
export async function importItems(csv: string): Promise<{ imported: number; errors: string[] }> {
  const r = obj(await raw<unknown>("POST", "/api/t/items/import", { csv }));
  return { imported: num(r.imported), errors: strs(r.errors) };
}
export async function saveHours(hours: HoursRow[]): Promise<HoursRow[]> { return toHours(obj(await raw<unknown>("PUT", "/api/t/items/hours", { hours })).hours); }
/** Empty text removes the policy. */
export async function savePolicy(key: string, text: string): Promise<Policy[]> { return toPolicies(obj(await raw<unknown>("PUT", "/api/t/items/policies", { key, text })).policies); }

// ---------- bookings, leads, staff ----------
export async function listBookings(from: number, to: number): Promise<Booking[]> {
  return arr(obj(await raw<unknown>("GET", `/api/t/bookings?from=${from}&to=${to}`)).bookings).map(toBooking);
}
export async function approveBooking(id: string): Promise<void> { await raw("POST", `/api/t/bookings/${enc(id)}/approve`, {}); }
export async function cancelBooking(id: string): Promise<void> { await raw("POST", `/api/t/bookings/${enc(id)}/cancel`, {}); }
export async function listLeads(): Promise<Lead[]> { return arr(obj(await raw<unknown>("GET", "/api/t/leads")).leads).map(toLead); }

export async function listStaff(): Promise<StaffMember[]> { return arr(obj(await raw<unknown>("GET", "/api/t/staff")).staff).map(toStaff); }
/** `itemIds` is sent only when the owner changed it: an empty list means "does every service". */
export async function saveStaff(input: { id?: string; name: string; active: boolean; itemIds?: string[] }): Promise<StaffMember> {
  return toStaff(obj(await raw<unknown>("POST", "/api/t/staff", input)).staff);
}
export async function saveStaffHours(id: string, hours: HoursRow[]): Promise<void> { await raw("PUT", `/api/t/staff/${enc(id)}/hours`, { hours }); }

// ---------- team, billing, connect, events, templates (routes being added on the backend) ----------
export async function listTeam(): Promise<Member[]> {
  const r = obj(await raw<unknown>("GET", "/api/team"));
  return arr(r.members ?? r.team).map(toMember);
}
export async function inviteMember(email: string, role: Role): Promise<void> { await raw("POST", "/api/team", { email, role }); }
export async function removeMember(m: Member): Promise<void> { await raw("DELETE", `/api/team/${enc(m.id)}`); }

export async function getBilling(): Promise<Billing> { return toBilling(await raw<unknown>("GET", "/api/billing")); }

export async function getConnectStatus(): Promise<ConnectStatus> { return toConnectStatus(await raw<unknown>("GET", "/api/connect/meta/status")); }
export async function getConnectState(): Promise<string> { return str(obj(await raw<unknown>("GET", "/api/connect/meta/state")).state); }
export async function connectMeta(code: string, state: string): Promise<ConnectStatus> {
  // TODO(backend): the route also reads a `pin` to register the number; without one it reports registered:false. No PIN field here yet.
  return toConnectStatus({ connected: true, ...obj(await raw<unknown>("POST", "/api/connect/meta", { code, state })) });
}

/** Account notices from the tenant engine: {events: [{id, at, kind, detail}]}, newest first. */
export async function listEvents(): Promise<AccountEvent[]> {
  return arr(obj(await raw<unknown>("GET", "/api/t/events")).events).map((x) => {
    const o = obj(x);
    return { id: str(o.id), kind: str(o.kind ?? o.type), at: stamp(o.at), event: str(obj(o.detail).event) };
  });
}
/**
 * True when the newest Meta account notice says our access was removed or the account was disabled.
 * TODO(backend): there is no explicit "reconnect needed" event or flag; this reads Meta's account_update event names
 * (PARTNER_REMOVED, ACCOUNT_DELETED, DISABLED_UPDATE …) and anything whose kind mentions a lost connection.
 */
export function needsReconnect(events: AccountEvent[]): boolean {
  const lost = events.find((e) => /reconnect|disconnect|token_(invalid|expired)/i.test(e.kind));
  const account = events.find((e) => e.kind === "account_update");
  return !!lost || (!!account && /REMOVED|DELETED|UNINSTALLED|DISABLED|OFFBOARD/i.test(account.event));
}
export const limitReached = (events: AccountEvent[]): boolean => events.some((e) => e.kind === "limit_reached" && new Date(e.at).toISOString().slice(0, 7) === new Date().toISOString().slice(0, 7));

export async function listTemplates(): Promise<Template[]> { return arr(obj(await raw<unknown>("GET", "/api/t/templates")).templates).map(toTemplate); }
export async function applyTemplate(id: string): Promise<void> { await raw("POST", "/api/t/templates/apply", { id }); }

// ---------- live updates ----------
type Listener = (e: LiveEvent) => void;
const listeners = new Set<Listener>();
let ws: WebSocket | null = null;
let retry = 0;
let timer = 0;
let wanted = false;
let unsubMock: (() => void) | null = null;

/** Engine pushes {type: message|mode|needs_person|handover|status, conversationId, …}; anything else is dropped. */
export function toLiveEvent(r: unknown): LiveEvent | null {
  const o = obj(r); const conversationId = str(o.conversationId);
  if (!conversationId) return null;
  if (o.type === "message" && o.message) return { type: "message", conversationId, message: toMessage(o.message) };
  if (o.type === "mode") return { type: "mode", conversationId, mode: oneOf<Mode>(o.mode, MODES, "agent") };
  if (o.type === "needs_person" || o.type === "handover") return { type: "needs_person", conversationId };
  if (o.type === "status") return { type: "status", conversationId, messageId: str(o.messageId), status: str(o.status) };
  return null;
}
const emit = (r: unknown): void => { const e = toLiveEvent(r); if (e) listeners.forEach((l) => l(e)); };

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
    try { emit(JSON.parse(String(ev.data))); } catch { /* ignore malformed frames */ }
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
