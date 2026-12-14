// Embedded Signup (with coexistence). Every function takes an injectable fetch. Nothing here logs.
// Rule: ids posted by the browser are never trusted. After the code exchange we ask Meta which WABAs and numbers
// the token can reach (listAccessibleNumbers) and bind only those.
import { GRAPH_BASE_URL } from "./constants";
import { graphRequest, safeErrorMessage, type FetchLike, type GraphResponse } from "./http";

export interface OnboardingDeps { fetch?: FetchLike; timeoutMs?: number; baseUrl?: string }

export class MetaOnboardingError extends Error {
  constructor(public readonly step: string, public readonly code: number | undefined, message: string) {
    super(`${step}: ${message}`);
    this.name = "MetaOnboardingError";
  }
}

const base = (d?: OnboardingDeps): string => d?.baseUrl ?? GRAPH_BASE_URL;
const seg = encodeURIComponent;

function fail(step: string, res: GraphResponse): never {
  if (res.kind === "http_error") throw new MetaOnboardingError(step, res.error.code, safeErrorMessage(res.error, res.status));
  throw new MetaOnboardingError(step, undefined, res.kind);
}

/** Exchanges the Embedded Signup code for a business token. Server side only: uses the app secret. */
export async function exchangeCode(code: string, appId: string, appSecret: string, deps?: OnboardingDeps): Promise<string> {
  if (!code || !appId || !appSecret) throw new MetaOnboardingError("exchangeCode", undefined, "missing code or app credentials");
  const q = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
  const res = await graphRequest(`${base(deps)}/oauth/access_token?${q}`, { fetch: deps?.fetch, timeoutMs: deps?.timeoutMs });
  if (res.kind !== "ok") fail("exchangeCode", res);
  const token = res.json["access_token"];
  if (typeof token !== "string" || !token) throw new MetaOnboardingError("exchangeCode", undefined, "no access_token in response");
  return token;
}

export interface AccessibleNumber { wabaId: string; phoneNumberId: string; displayPhone: string }

/**
 * Asks Meta what this token can reach: debug_token -> granular_scopes (WABA ids) -> each WABA's phone_numbers.
 * Also checks the token is valid and was issued for OUR app. Takes no ids from the caller on purpose.
 */
export async function listAccessibleNumbers(
  token: string,
  app: { appId: string; appSecret: string },
  deps?: OnboardingDeps,
): Promise<AccessibleNumber[]> {
  if (!token || !app.appId || !app.appSecret) throw new MetaOnboardingError("listAccessibleNumbers", undefined, "missing token or app credentials");
  const q = new URLSearchParams({ input_token: token });
  const dbg = await graphRequest(`${base(deps)}/debug_token?${q}`, {
    fetch: deps?.fetch, timeoutMs: deps?.timeoutMs, token: `${app.appId}|${app.appSecret}`,
  });
  if (dbg.kind !== "ok") fail("debug_token", dbg);
  const data = dbg.json["data"];
  const d = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (d["is_valid"] !== true) throw new MetaOnboardingError("debug_token", undefined, "token is not valid");
  if (String(d["app_id"] ?? "") !== app.appId) throw new MetaOnboardingError("debug_token", undefined, "token belongs to another app");

  const wabaIds = new Set<string>();
  const scopes = Array.isArray(d["granular_scopes"]) ? (d["granular_scopes"] as unknown[]) : [];
  for (const s of scopes) {
    if (!s || typeof s !== "object") continue;
    const scope = (s as Record<string, unknown>)["scope"];
    // Both scopes list WABA ids as target_ids. TODO(verify): tokens with no target_ids (all assets) are not handled.
    if (scope !== "whatsapp_business_management" && scope !== "whatsapp_business_messaging") continue;
    const targets = (s as Record<string, unknown>)["target_ids"];
    if (Array.isArray(targets)) for (const t of targets) if (typeof t === "string" && /^\d+$/.test(t)) wabaIds.add(t);
  }

  const out: AccessibleNumber[] = [];
  for (const wabaId of wabaIds) {
    // TODO: paging (a WABA with more than 100 numbers). Not expected for small businesses.
    const res = await graphRequest(`${base(deps)}/${seg(wabaId)}/phone_numbers?fields=id,display_phone_number&limit=100`, {
      fetch: deps?.fetch, timeoutMs: deps?.timeoutMs, token,
    });
    if (res.kind !== "ok") fail("phone_numbers", res);
    const rows = Array.isArray(res.json["data"]) ? (res.json["data"] as unknown[]) : [];
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const id = (r as Record<string, unknown>)["id"];
      const display = (r as Record<string, unknown>)["display_phone_number"];
      if (typeof id === "string" && id) out.push({ wabaId, phoneNumberId: id, displayPhone: typeof display === "string" ? display : "" });
    }
  }
  return out;
}

/** Subscribes our app to the WABA's webhooks. Idempotent on Meta's side. */
export async function subscribeApp(wabaId: string, token: string, deps?: OnboardingDeps): Promise<void> {
  const res = await graphRequest(`${base(deps)}/${seg(wabaId)}/subscribed_apps`, { fetch: deps?.fetch, timeoutMs: deps?.timeoutMs, token, method: "POST" });
  if (res.kind !== "ok") fail("subscribeApp", res);
}

/**
 * Registers the number for Cloud API use with a 6-digit two-step PIN.
 * TODO(verify): coexistence numbers may already be registered by the Business app flow; if Meta rejects this call
 * for them, the caller should treat that as "already registered" once we know the error code.
 */
export async function registerNumber(phoneNumberId: string, token: string, pin: string, deps?: OnboardingDeps): Promise<void> {
  if (!/^\d{6}$/.test(pin)) throw new MetaOnboardingError("registerNumber", undefined, "pin must be 6 digits");
  const res = await graphRequest(`${base(deps)}/${seg(phoneNumberId)}/register`, {
    fetch: deps?.fetch, timeoutMs: deps?.timeoutMs, token, body: { messaging_product: "whatsapp", pin },
  });
  if (res.kind !== "ok") fail("registerNumber", res);
}

/**
 * Best effort: true / false when Meta tells us, null when we cannot tell (never throws).
 * TODO(verify): `primary_funding_id` on the WABA node is the signal used here; confirm with a real WABA and
 * with a token that has only Embedded Signup permissions.
 */
export async function hasPaymentMethod(wabaId: string, token: string, deps?: OnboardingDeps): Promise<boolean | null> {
  const res = await graphRequest(`${base(deps)}/${seg(wabaId)}?fields=primary_funding_id`, { fetch: deps?.fetch, timeoutMs: deps?.timeoutMs, token });
  if (res.kind !== "ok") return null;
  const id = res.json["primary_funding_id"];
  return (typeof id === "string" && id.length > 0 && id !== "0") || (typeof id === "number" && id > 0);
}

export interface UtilityTemplateSpec { name: string; language: string; body: string; example: string[] }

/** The only two templates version 1 ships. Params: {{1}} customer name, {{2}} service, {{3}} date and time. */
export const UTILITY_TEMPLATES: readonly UtilityTemplateSpec[] = [
  { name: "booking_confirmation", language: "en", body: "Hi {{1}}, your booking for {{2}} on {{3}} is confirmed. Reply here if you need to change it.", example: ["Sara", "Haircut", "Tue 14 Jan, 10:00"] },
  { name: "booking_confirmation", language: "ar", body: "مرحباً {{1}}، تم تأكيد حجزك لخدمة {{2}} في {{3}}. راسلنا هنا إذا أردت تغيير الموعد.", example: ["سارة", "قص شعر", "الثلاثاء 14 يناير، 10:00"] },
  { name: "booking_reminder", language: "en", body: "Hi {{1}}, a reminder of your booking for {{2}} on {{3}}. Reply here if you need to change it.", example: ["Sara", "Haircut", "Tue 14 Jan, 10:00"] },
  { name: "booking_reminder", language: "ar", body: "مرحباً {{1}}، نذكّرك بموعد حجزك لخدمة {{2}} في {{3}}. راسلنا هنا إذا أردت تغيير الموعد.", example: ["سارة", "قص شعر", "الثلاثاء 14 يناير، 10:00"] },
];

export interface TemplateCreateResult { name: string; language: string; ok: boolean; alreadyExists?: boolean; id?: string; code?: number; message?: string }

const TEMPLATE_EXISTS_SUBCODE = 2388024; // "Content in this language already exists". TODO(verify) subcode.

/** Creates both utility templates in English and Arabic. Never throws; returns one result per template+language. */
export async function createUtilityTemplates(wabaId: string, token: string, deps?: OnboardingDeps): Promise<TemplateCreateResult[]> {
  const results: TemplateCreateResult[] = [];
  for (const t of UTILITY_TEMPLATES) {
    const res = await graphRequest(`${base(deps)}/${seg(wabaId)}/message_templates`, {
      fetch: deps?.fetch, timeoutMs: deps?.timeoutMs, token,
      body: {
        name: t.name, language: t.language, category: "UTILITY",
        components: [{ type: "BODY", text: t.body, example: { body_text: [t.example] } }],
      },
    });
    const r: TemplateCreateResult = { name: t.name, language: t.language, ok: false };
    if (res.kind === "ok") {
      r.ok = true;
      if (typeof res.json["id"] === "string") r.id = res.json["id"];
    } else if (res.kind === "http_error") {
      if (res.error.error_subcode === TEMPLATE_EXISTS_SUBCODE) { r.ok = true; r.alreadyExists = true; }
      if (res.error.code !== undefined) r.code = res.error.code;
      r.message = safeErrorMessage(res.error, res.status);
    } else {
      r.message = res.kind;
    }
    results.push(r);
  }
  return results;
}
