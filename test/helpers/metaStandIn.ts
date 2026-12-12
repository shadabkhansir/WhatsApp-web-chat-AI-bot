// Fake Graph API for tests. No network. Made-up ids only.
// Usage: const meta = createMetaStandIn({ appSecret: "s" }); createWhatsAppSender({ ..., fetch: meta.fetch })
import { createHmac } from "node:crypto";

export interface StandInSent { phoneNumberId: string; body: Record<string, unknown>; wamid: string | null; authorization: string | null }
export interface StandInRequest { method: string; url: string; path: string; body: unknown; authorization: string | null }
export interface StandInAccount { wabaId: string; numbers: { id: string; displayPhone: string }[]; hasPaymentMethod?: boolean }

export interface MetaStandInOptions {
  appSecret: string;
  appId?: string;
  /** What Embedded Signup "granted". Used by oauth/access_token, debug_token and phone_numbers. */
  accounts?: StandInAccount[];
  /** Code accepted by oauth/access_token and the token it returns. */
  signupCode?: string;
  accessToken?: string;
}

type Failure = { kind: "status"; status: number; code?: number; subcode?: number } | { kind: "timeout" };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function createMetaStandIn(opts: MetaStandInOptions) {
  const appId = opts.appId ?? "100000000000001";
  const accessToken = opts.accessToken ?? "standin-token";
  const signupCode = opts.signupCode ?? "standin-code";
  const accounts = opts.accounts ?? [{ wabaId: "200000000000001", numbers: [{ id: "300000000000001", displayPhone: "+971 50 000 0001" }], hasPaymentMethod: true }];
  const sent: StandInSent[] = [];
  const requests: StandInRequest[] = [];
  const templates: Record<string, unknown>[] = [];
  const failures: Failure[] = [];
  let seq = 0;
  let clock = 1_765_500_000; // seconds; advanced by builders so timestamps are ordered

  const nextWamid = (): string => `wamid.STANDIN${String(++seq).padStart(6, "0")}`;
  const nowSec = (at?: number): string => String(at !== undefined ? Math.floor(at / 1000) : ++clock);

  async function fetchImpl(url: string | URL | Request, init?: RequestInit): Promise<Response> {
    const u = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const authorization = headers.get("Authorization");
    let body: unknown;
    if (typeof init?.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
    requests.push({ method, url: u.href, path, body, authorization });

    const failure = failures.shift();
    if (failure?.kind === "timeout") {
      // Never answers; rejects when the caller's AbortController fires, like a real hung connection.
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        const abort = (): void => reject(new DOMException("The operation was aborted.", "AbortError"));
        if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (failure?.kind === "status") {
      if (/\/messages$/.test(path) && body && typeof body === "object") {
        sent.push({ phoneNumberId: path.split("/")[1] ?? "", body: body as Record<string, unknown>, wamid: null, authorization });
      }
      return json(failure.status, { error: { message: `(#${failure.code ?? failure.status}) stand-in failure`, type: "OAuthException", code: failure.code ?? failure.status, ...(failure.subcode ? { error_subcode: failure.subcode } : {}), fbtrace_id: "STANDIN" } });
    }

    const parts = path.split("/").filter(Boolean);
    // POST /{phone_number_id}/messages
    if (method === "POST" && parts.length === 2 && parts[1] === "messages") {
      const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      if (b["status"] === "read") { return json(200, { success: true }); }
      const wamid = nextWamid();
      sent.push({ phoneNumberId: parts[0] ?? "", body: b, wamid, authorization });
      const to = typeof b["to"] === "string" ? b["to"] : typeof b["recipient"] === "string" ? b["recipient"] : "";
      return json(200, { messaging_product: "whatsapp", contacts: [{ input: to, wa_id: to }], messages: [{ id: wamid }] });
    }
    if (method === "GET" && path === "/oauth/access_token") {
      if (u.searchParams.get("client_id") !== appId || u.searchParams.get("client_secret") !== opts.appSecret || u.searchParams.get("code") !== signupCode) {
        return json(400, { error: { message: "Invalid verification code", type: "OAuthException", code: 100 } });
      }
      return json(200, { access_token: accessToken, token_type: "bearer" });
    }
    if (method === "GET" && path === "/debug_token") {
      const valid = u.searchParams.get("input_token") === accessToken && authorization === `Bearer ${appId}|${opts.appSecret}`;
      const ids = accounts.map((a) => a.wabaId);
      return json(200, { data: valid
        ? { app_id: appId, is_valid: true, granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ids }, { scope: "whatsapp_business_messaging", target_ids: ids }] }
        : { is_valid: false } });
    }
    const account = accounts.find((a) => a.wabaId === parts[0]);
    if (account && authorization !== `Bearer ${accessToken}`) return json(401, { error: { message: "Invalid OAuth access token", type: "OAuthException", code: 190 } });
    if (account && method === "GET" && parts[1] === "phone_numbers") {
      return json(200, { data: account.numbers.map((n) => ({ id: n.id, display_phone_number: n.displayPhone })) });
    }
    if (account && method === "POST" && parts[1] === "subscribed_apps") return json(200, { success: true });
    if (account && method === "POST" && parts[1] === "message_templates") {
      const t = (body ?? {}) as Record<string, unknown>;
      templates.push({ wabaId: account.wabaId, ...t });
      return json(200, { id: `40000000000${String(templates.length).padStart(4, "0")}`, status: "PENDING", category: t["category"] });
    }
    if (account && method === "GET" && parts.length === 1) {
      return json(200, { id: account.wabaId, ...(account.hasPaymentMethod ? { primary_funding_id: "500000000000001" } : {}) });
    }
    if (method === "POST" && parts.length === 2 && parts[1] === "register") return json(200, { success: true });
    return json(404, { error: { message: "Unsupported stand-in request", type: "GraphMethodException", code: 100 } });
  }

  const envelope = (wabaId: string, field: string, value: Record<string, unknown>): Record<string, unknown> =>
    ({ object: "whatsapp_business_account", entry: [{ id: wabaId, changes: [{ field, value }] }] });
  const meta = (phoneNumberId: string): Record<string, unknown> =>
    ({ messaging_product: "whatsapp", metadata: { display_phone_number: "971500000001", phone_number_id: phoneNumberId } });
  const defaultWaba = accounts[0]?.wabaId ?? "200000000000001";
  const defaultNumber = accounts[0]?.numbers[0]?.id ?? "300000000000001";

  interface From { phoneNumberId?: string; wabaId?: string; from?: string; userId?: string; name?: string; id?: string; at?: number }
  const inbound = (o: From, message: Record<string, unknown>): Record<string, unknown> => {
    const from = o.from ?? "971500000099";
    const contact: Record<string, unknown> = { profile: { name: o.name ?? "Test Customer" }, wa_id: from };
    if (o.userId) contact["user_id"] = o.userId;
    return envelope(o.wabaId ?? defaultWaba, "messages", {
      ...meta(o.phoneNumberId ?? defaultNumber),
      contacts: [contact],
      messages: [{ from, id: o.id ?? `wamid.INBOUND${String(++seq).padStart(6, "0")}`, timestamp: nowSec(o.at), ...message }],
    });
  };

  return {
    /** Pass as the `fetch` option of the sender / onboarding functions. */
    fetch: fetchImpl as (url: string, init?: RequestInit) => Promise<Response>,
    /** Every /messages send attempt (failed ones have wamid null). */
    sent,
    /** Every request of any kind, in order. */
    requests,
    /** Templates created through message_templates. */
    templates,
    appId, accessToken, signupCode, accounts,
    /** The next n calls answer with this HTTP status and Meta error code (default: code = status). */
    failNext(n: number, status: number, code?: number, subcode?: number): void {
      for (let i = 0; i < n; i++) failures.push({ kind: "status", status, code, subcode });
    },
    /** The next n calls hang until the caller aborts. */
    timeoutNext(n = 1): void { for (let i = 0; i < n; i++) failures.push({ kind: "timeout" }); },
    reset(): void { sent.length = 0; requests.length = 0; templates.length = 0; failures.length = 0; },

    /** Serialises and signs a webhook body the way Meta does. */
    signedWebhook(body: unknown): { rawBody: string; signatureHeader: string } {
      const rawBody = typeof body === "string" ? body : JSON.stringify(body);
      return { rawBody, signatureHeader: "sha256=" + createHmac("sha256", opts.appSecret).update(rawBody, "utf8").digest("hex") };
    },

    /* ---- payload builders, real Meta webhook shape ---- */
    inboundText(o: From & { text: string; referral?: Record<string, unknown> }): Record<string, unknown> {
      return inbound(o, { type: "text", text: { body: o.text }, ...(o.referral ? { referral: o.referral } : {}) });
    },
    inboundButtonReply(o: From & { payloadId: string; title?: string; contextId?: string }): Record<string, unknown> {
      return inbound(o, {
        type: "interactive", context: { from: "971500000001", id: o.contextId ?? "wamid.STANDIN000000" },
        interactive: { type: "button_reply", button_reply: { id: o.payloadId, title: o.title ?? "OK" } },
      });
    },
    inboundListReply(o: From & { payloadId: string; title?: string }): Record<string, unknown> {
      return inbound(o, { type: "interactive", interactive: { type: "list_reply", list_reply: { id: o.payloadId, title: o.title ?? "Row" } } });
    },
    /** Owner wrote from the WhatsApp Business app (coexistence). */
    echo(o: { phoneNumberId?: string; wabaId?: string; to?: string; text: string; id?: string; at?: number }): Record<string, unknown> {
      return envelope(o.wabaId ?? defaultWaba, "smb_message_echoes", {
        ...meta(o.phoneNumberId ?? defaultNumber),
        message_echoes: [{ from: "971500000001", to: o.to ?? "971500000099", id: o.id ?? `wamid.ECHO${String(++seq).padStart(6, "0")}`, timestamp: nowSec(o.at), type: "text", text: { body: o.text } }],
      });
    },
    status(o: { phoneNumberId?: string; wabaId?: string; wamid: string; status: "sent" | "delivered" | "read" | "failed"; outboxId?: string; recipient?: string; at?: number; errorCode?: number; billable?: boolean; category?: string }): Record<string, unknown> {
      const s: Record<string, unknown> = { id: o.wamid, status: o.status, timestamp: nowSec(o.at), recipient_id: o.recipient ?? "971500000099" };
      if (o.outboxId) s["biz_opaque_callback_data"] = o.outboxId;
      if (o.status === "failed") s["errors"] = [{ code: o.errorCode ?? 131026, title: "Message undeliverable" }];
      else if (o.status !== "read") s["pricing"] = { billable: o.billable ?? false, pricing_model: "PMP", category: o.category ?? "service", type: o.billable ? "regular" : "free_customer_service" };
      return envelope(o.wabaId ?? defaultWaba, "messages", { ...meta(o.phoneNumberId ?? defaultNumber), statuses: [s] });
    },
    accountUpdate(o: { wabaId?: string; event: string }): Record<string, unknown> {
      return envelope(o.wabaId ?? defaultWaba, "account_update", { event: o.event });
    },
  };
}

export type MetaStandIn = ReturnType<typeof createMetaStandIn>;
