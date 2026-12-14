// Outbound port for WhatsApp (Cloud API /messages). Plain fetch, no SDK. The access token is never logged
// and never appears in a SendResult.
import type { OutboundContent, SendResult, WhatsAppSender } from "../shared/contracts";
import { DEFAULT_TIMEOUT_MS, GRAPH_BASE_URL } from "./constants";
import { graphRequest, safeErrorMessage, type FetchLike } from "./http";

export interface WhatsAppSenderOptions {
  phoneNumberId: string;
  accessToken: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Override for tests. */
  baseUrl?: string;
}

/** Meta error codes that will not succeed on retry. */
export const PERMANENT_META_CODES: ReadonlySet<number> = new Set([
  131047, // re-engagement: 24-hour window closed
  131026, // message undeliverable
  131050, // user opted out of marketing messages
  131042, // payment issue on the WABA
  131031, // account locked
  368,    // temporarily blocked for policy violations
  190,    // access token expired or invalid
]);

/** Meta throttling codes that arrive with assorted HTTP statuses. */
export const RETRYABLE_META_CODES: ReadonlySet<number> = new Set([4, 80007, 130429, 131048, 131056, 131016]);

const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

/** Maps our content to the Cloud API payload fields (without recipient and callback data). Exported for tests. */
export function toCloudApiPayload(content: OutboundContent): Record<string, unknown> {
  switch (content.type) {
    case "text":
      return { type: "text", text: { preview_url: false, body: content.text } };
    case "buttons":
      return {
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: content.text },
          action: { buttons: content.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: cut(b.title, 20) } })) },
        },
      };
    case "list":
      return {
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: content.text },
          action: {
            button: cut(content.buttonLabel, 20),
            sections: [{
              rows: content.rows.slice(0, 10).map((r) => ({
                id: r.id, title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}),
              })),
            }],
          },
        },
      };
    case "template":
      return {
        type: "template",
        template: {
          name: content.name,
          language: { code: content.language },
          ...(content.bodyParams.length
            ? { components: [{ type: "body", parameters: content.bodyParams.map((text) => ({ type: "text", text })) }] }
            : {}),
        },
      };
    case "request_phone":
      // TODO(verify): Meta's REQUEST_CONTACT_INFO button (docs/01 section 2). The exact /messages payload is not
      // verified, so this is a plain-text fallback: the customer reads the request and types or shares the number.
      return { type: "text", text: { preview_url: false, body: content.text } };
  }
}

/**
 * Recipient. A phone goes in `to`. A business-scoped user id (no phone shared) goes in the dedicated
 * `recipient` field. TODO(verify): the exact name/shape of the BSUID recipient field on a real number.
 */
export function toRecipient(to: { externalUserId: string; phone?: string }): Record<string, unknown> {
  if (to.phone) return { to: to.phone };
  if (/^\d{6,15}$/.test(to.externalUserId)) return { to: to.externalUserId };
  return { recipient: to.externalUserId };
}

export function createWhatsAppSender(opts: WhatsAppSenderOptions): WhatsAppSender {
  const url = `${opts.baseUrl ?? GRAPH_BASE_URL}/${encodeURIComponent(opts.phoneNumberId)}/messages`;
  const base = { fetch: opts.fetch, timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, token: opts.accessToken };

  return {
    async send(to, content, sendOpts): Promise<SendResult> {
      if (!opts.accessToken || !opts.phoneNumberId) return { ok: false, kind: "permanent", message: "WhatsApp sender is not configured" };
      const body = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...toRecipient(to),
        ...toCloudApiPayload(content),
        biz_opaque_callback_data: sendOpts.outboxId,
      };
      const res = await graphRequest(url, { ...base, body });
      // The request may have reached Meta: do not resend, wait for the status webhook (matched by outboxId).
      if (res.kind === "timeout") return { ok: false, kind: "ambiguous", message: "timeout" };
      if (res.kind === "network") return { ok: false, kind: "ambiguous", message: "network error" };
      if (res.kind === "ok") {
        const first = Array.isArray(res.json["messages"]) ? (res.json["messages"] as unknown[])[0] : undefined;
        const id = first && typeof first === "object" ? (first as Record<string, unknown>)["id"] : undefined;
        return typeof id === "string" && id
          ? { ok: true, externalId: id }
          : { ok: false, kind: "ambiguous", message: "accepted without a message id" };
      }
      const code = typeof res.error.code === "number" ? res.error.code : undefined;
      const message = safeErrorMessage(res.error, res.status);
      const withCode = code !== undefined ? { code } : {};
      if (code !== undefined && PERMANENT_META_CODES.has(code)) return { ok: false, kind: "permanent", ...withCode, message };
      if (res.status === 429 || res.status >= 500 || (code !== undefined && RETRYABLE_META_CODES.has(code))) {
        return { ok: false, kind: "retryable", ...withCode, message };
      }
      return { ok: false, kind: "permanent", ...withCode, message };
    },

    /** Marks the inbound message read and shows "typing…". Best effort: failures are swallowed. */
    async sendTyping(inboundExternalId: string): Promise<void> {
      if (!opts.accessToken || !inboundExternalId) return;
      await graphRequest(url, {
        ...base,
        body: { messaging_product: "whatsapp", status: "read", message_id: inboundExternalId, typing_indicator: { type: "text" } },
      });
    },
  };
}
