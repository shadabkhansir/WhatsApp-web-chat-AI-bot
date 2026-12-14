// Turns one Meta webhook delivery into ParsedWebhook[] (one per phone_number_id).
// Everything in the payload is untrusted data. This file never throws: unknown shapes are skipped.
import type { AccountEvent, DeliveryStatus, EchoMessage, InboundMessage, ParsedWebhook } from "../shared/contracts";
import { WABA_KEY_PREFIX } from "./constants";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined;

/** Meta sends seconds as a string; some fields are already ms. Returns ms since epoch, 0 if unreadable. */
export function toMs(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

const isPhone = (s: string | undefined): s is string => !!s && /^\d{6,15}$/.test(s);

/**
 * Identity. BSUID field names are NOT fully verified against a live payload (docs/01 section 2):
 * we read `from_user_id` / `user_id` on the message and `user_id` on the matching contacts[] entry,
 * and fall back to the phone-based `from` / `wa_id`. Prefer the business-scoped id; keep the phone when present.
 * TODO(verify on a real number with a username-only customer).
 */
function identity(msg: Obj, contacts: Obj[]): { externalUserId?: string; phone?: string; profileName?: string } {
  const from = str(msg["from"]);
  const msgUserId = str(msg["from_user_id"]) ?? str(msg["user_id"]);
  const contact =
    contacts.find((c) => (from && str(c["wa_id"]) === from) || (msgUserId && str(c["user_id"]) === msgUserId)) ??
    (contacts.length === 1 ? contacts[0] : undefined);
  const bsuid = msgUserId ?? (contact ? str(contact["user_id"]) : undefined);
  const waId = from ?? (contact ? str(contact["wa_id"]) : undefined);
  const phone = isPhone(waId) ? waId : undefined;
  return {
    externalUserId: bsuid ?? waId,
    phone,
    profileName: contact ? str(obj(contact["profile"])["name"]) : undefined,
  };
}

const SYSTEM_ID_CHANGES = new Set(["user_changed_number", "customer_changed_number", "user_changed_user_id", "customer_identity_changed"]);

function parseMessage(msg: Obj, contacts: Obj[], out: ParsedWebhook): void {
  const id = str(msg["id"]);
  const type = str(msg["type"]) ?? "unknown";
  const who = identity(msg, contacts);

  // Number / id change notices arrive as type "system". Field names for the BSUID variant are unverified: read several.
  if (type === "system") {
    const sys = obj(msg["system"]);
    const sysType = str(sys["type"]);
    if (sysType && SYSTEM_ID_CHANGES.has(sysType)) {
      const newId = str(sys["new_user_id"]) ?? str(sys["user_id"]) ?? str(sys["new_wa_id"]) ?? str(sys["wa_id"]);
      const oldId = str(sys["old_user_id"]) ?? who.externalUserId;
      if (oldId && newId && oldId !== newId) out.events.push({ type: "user_changed_id", oldExternalUserId: oldId, newExternalUserId: newId });
    }
    return;
  }

  if (!id || !who.externalUserId) return;
  const m: InboundMessage = {
    externalId: id,
    channel: "whatsapp",
    externalUserId: who.externalUserId,
    timestamp: toMs(msg["timestamp"]),
    kind: "unsupported",
  };
  if (who.phone) m.phone = who.phone;
  if (who.profileName) m.profileName = who.profileName;

  const media = (key: string): void => {
    const o = obj(msg[key]);
    const mediaId = str(o["id"]);
    if (mediaId) m.mediaId = mediaId;
    const caption = str(o["caption"]) ?? (key === "document" ? str(o["filename"]) : undefined);
    if (caption) m.text = caption;
  };

  switch (type) {
    case "text": {
      const body = str(obj(msg["text"])["body"]);
      if (body !== undefined) { m.kind = "text"; m.text = body; }
      break;
    }
    case "interactive": {
      const i = obj(msg["interactive"]);
      const iType = str(i["type"]);
      const reply = iType === "button_reply" ? obj(i["button_reply"]) : iType === "list_reply" ? obj(i["list_reply"]) : undefined;
      const payloadId = reply ? str(reply["id"]) : undefined;
      if (reply && payloadId) {
        m.kind = iType === "button_reply" ? "button" : "list";
        m.payloadId = payloadId;
        const title = str(reply["title"]);
        if (title) m.text = title;
      }
      break;
    }
    case "button": { // quick-reply button on a template
      const b = obj(msg["button"]);
      const payloadId = str(b["payload"]);
      const text = str(b["text"]);
      if (payloadId || text) {
        m.kind = "button";
        if (payloadId) m.payloadId = payloadId;
        if (text) m.text = text;
      }
      break;
    }
    case "image": m.kind = "image"; media("image"); break;
    case "document": m.kind = "document"; media("document"); break;
    case "audio": m.kind = "audio"; media("audio"); break;
    case "location": {
      const l = obj(msg["location"]);
      const lat = str(l["latitude"]), lng = str(l["longitude"]);
      if (lat && lng) {
        m.kind = "location";
        m.text = [`${lat},${lng}`, str(l["name"]), str(l["address"])].filter(Boolean).join(" | ");
      }
      break;
    }
    case "reaction": {
      m.kind = "reaction";
      const emoji = str(obj(msg["reaction"])["emoji"]);
      if (emoji) m.text = emoji; // absent emoji = reaction removed
      break;
    }
    default: break; // sticker, video, contacts, order, unknown ... -> "unsupported"
    // TODO: the customer's answer to request_phone is unverified; it must not be read from a shared contact card
    // (anyone can share someone else's card). Until verified on a real number it stays "unsupported".
  }

  const r = msg["referral"];
  if (isObj(r)) {
    const referral: NonNullable<InboundMessage["referral"]> = {};
    const clid = str(r["ctwa_clid"]), sid = str(r["source_id"]), surl = str(r["source_url"]), head = str(r["headline"]);
    if (clid) referral.ctwaClid = clid;
    if (sid) referral.sourceId = sid;
    if (surl) referral.sourceUrl = surl;
    if (head) referral.headline = head;
    m.referral = referral;
  }
  out.messages.push(m);
}

const STATUSES = new Set(["sent", "delivered", "read", "failed"]);

function parseStatus(s: Obj, out: ParsedWebhook): void {
  const id = str(s["id"]);
  const status = str(s["status"]);
  if (!id || !status || !STATUSES.has(status)) return; // e.g. "deleted", "played": skipped
  const d: DeliveryStatus = { externalId: id, status: status as DeliveryStatus["status"], timestamp: toMs(s["timestamp"]) };
  const outboxId = str(s["biz_opaque_callback_data"]);
  if (outboxId) d.outboxId = outboxId;
  const firstError = obj(arr(s["errors"])[0]);
  if (typeof firstError["code"] === "number") d.errorCode = firstError["code"];
  const p = s["pricing"];
  if (isObj(p)) d.pricing = { billable: p["billable"] === true, category: str(p["category"]) ?? "unknown" };
  out.statuses.push(d);
}

function parseEcho(e: Obj, out: ParsedWebhook): void {
  const id = str(e["id"]);
  // BSUID recipient field name unverified: read to_user_id / recipient_user_id, fall back to the phone-based `to`.
  const to = str(e["to_user_id"]) ?? str(e["recipient_user_id"]) ?? str(e["to"]);
  if (!id || !to) return;
  const echo: EchoMessage = { externalId: id, toExternalUserId: to, timestamp: toMs(e["timestamp"]) };
  const type = str(e["type"]);
  const text = str(obj(e["text"])["body"]) ?? (type ? str(obj(e[type])["caption"]) : undefined);
  if (text) echo.text = text;
  out.echoes.push(echo);
}

/** Parses a whole webhook body. Returns [] for anything that is not a WhatsApp Business Account delivery. */
export function parseWebhook(body: unknown): ParsedWebhook[] {
  const byKey = new Map<string, ParsedWebhook>();
  const bucket = (key: string): ParsedWebhook => {
    let b = byKey.get(key);
    if (!b) { b = { phoneNumberId: key, messages: [], echoes: [], statuses: [], events: [] }; byKey.set(key, b); }
    return b;
  };
  try {
    const root = obj(body);
    if (root["object"] !== "whatsapp_business_account") return [];
    for (const entryRaw of arr(root["entry"])) {
      const entry = obj(entryRaw);
      const wabaId = str(entry["id"]);
      for (const changeRaw of arr(entry["changes"])) {
        try {
          const change = obj(changeRaw);
          const field = str(change["field"]);
          const value = obj(change["value"]);
          const phoneNumberId = str(obj(value["metadata"])["phone_number_id"]);
          const accountKey = phoneNumberId ?? (wabaId ? WABA_KEY_PREFIX + wabaId : undefined);

          if (field === "messages" && phoneNumberId) {
            const out = bucket(phoneNumberId);
            const contacts = arr(value["contacts"]).filter(isObj);
            for (const m of arr(value["messages"])) if (isObj(m)) parseMessage(m, contacts, out);
            for (const s of arr(value["statuses"])) if (isObj(s)) parseStatus(s, out);
          } else if (field === "smb_message_echoes" && phoneNumberId) {
            const out = bucket(phoneNumberId);
            for (const e of arr(value["message_echoes"])) if (isObj(e)) parseEcho(e, out);
          } else if (field === "account_update" && accountKey) {
            const event = str(value["event"]);
            if (event) bucket(accountKey).events.push({ type: "account_update", event });
          } else if (field === "template_category_update" && accountKey) {
            const templateName = str(value["message_template_name"]);
            const newCategory = str(value["new_category"]);
            if (templateName && newCategory) bucket(accountKey).events.push({ type: "template_category_update", templateName, newCategory });
          } else if ((field === "user_id_update" || field === "user_changed_user_id") && accountKey) {
            // Speculative: a dedicated field for BSUID changes. Shape unverified; harmless if Meta never sends it.
            const oldId = str(value["old_user_id"]) ?? str(value["previous_user_id"]);
            const newId = str(value["new_user_id"]) ?? str(value["user_id"]);
            if (oldId && newId && oldId !== newId) bucket(accountKey).events.push({ type: "user_changed_id", oldExternalUserId: oldId, newExternalUserId: newId });
          }
          // any other field: skipped
        } catch { /* one bad change never loses the rest */ }
      }
    }
  } catch { /* fall through with what we have */ }
  const isEmpty = (p: ParsedWebhook): boolean => !p.messages.length && !p.echoes.length && !p.statuses.length && !p.events.length;
  return [...byKey.values()].filter((p) => !isEmpty(p));
}

export type { AccountEvent };
