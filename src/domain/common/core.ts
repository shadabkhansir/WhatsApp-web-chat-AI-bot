import type { ButtonOutcome, HandoverReason, SkillPack, ToolContext, ToolResult } from "../../shared/contracts";
import { badInput, fail, str } from "./util";

export const HANDOVER_REASONS: HandoverReason[] =
  ["customer_asked", "always_handover_topic", "cannot_answer", "complaint", "payment_or_refund", "other"];

const BUTTON_TITLE_MAX = 20; // WhatsApp reply button
const ROW_TITLE_MAX = 24;    // WhatsApp list row

/**
 * Whether we already hold a phone number for the contact. Uses `contactHasPhone` if the engine put it on the context
 * (not in the contract yet), else reads the tenant module's `contacts` table. Unknown counts as "no phone".
 */
function contactHasPhone(ctx: ToolContext & { contactHasPhone?: boolean }): boolean {
  if (typeof ctx.contactHasPhone === "boolean") return ctx.contactHasPhone;
  try {
    // The contacts table belongs to src/tenant; it may be missing (tests, other hosts) or shaped differently.
    const row = ctx.db.exec<{ phone: string | null }>("SELECT phone FROM contacts WHERE id = ?", ctx.contactId)[0];
    return typeof row?.phone === "string" && row.phone.trim() !== "";
  } catch { return false; }
}

/** Tools every conversation has: hand over to a person, and ask a multiple-choice question. */
export function createCorePack(): SkillPack {
  return {
    name: "core",
    migrations: [],
    tools: [
      {
        name: "handover_to_human",
        description: "Pass this conversation to a member of staff. Use when the customer asks for a person, complains, raises a payment or refund issue, the topic is on the always-hand-over list, or you cannot answer from the tools.",
        input_schema: {
          type: "object",
          properties: { reason_code: { type: "string", enum: HANDOVER_REASONS } },
          required: ["reason_code"], additionalProperties: false,
        },
      },
      {
        name: "ask_choice",
        description: "Ask the customer one question with 2 to 10 short options shown as tappable buttons (2-3 options) or a list (4-10). Ends your turn; the customer's choice arrives as their next message.",
        input_schema: {
          type: "object",
          properties: {
            question: { type: "string", maxLength: 600 },
            options: { type: "array", items: { type: "string", maxLength: ROW_TITLE_MAX }, minItems: 2, maxItems: 10 },
          },
          required: ["question", "options"], additionalProperties: false,
        },
      },
      {
        name: "request_phone",
        description: "Ask the customer to share their phone number with WhatsApp's own share-contact button. Use only when a phone number is needed (for example for a call-back) and give the reason. Ends your turn. Fails if the number is already known or the chat is not on WhatsApp.",
        input_schema: {
          type: "object",
          properties: { reason: { type: "string", maxLength: 300, description: "One short sentence shown to the customer saying why the number is needed." } },
          required: ["reason"], additionalProperties: false,
        },
      },
    ],
    promptFragment:
      "Use handover_to_human with a reason code when a person is needed; never promise a call-back time. " +
      "Use ask_choice when the customer must pick between a few options. " +
      "Use request_phone only when a phone number is really needed; never ask the customer to type their number.",
    execute(toolName, input, ctx): ToolResult {
      if (toolName === "handover_to_human") {
        const bad = badInput(input, ["reason_code"]);
        if (bad) return bad;
        const code = input.reason_code;
        if (typeof code !== "string" || !HANDOVER_REASONS.includes(code as HandoverReason)) {
          return fail(`reason_code must be one of: ${HANDOVER_REASONS.join(", ")}.`);
        }
        return { content: "Handing over to a person. Tell the customer briefly that a team member will reply here.", handover: { reasonCode: code as HandoverReason } };
      }
      if (toolName === "ask_choice") {
        const bad = badInput(input, ["question", "options"]);
        if (bad) return bad;
        const question = str(input, "question", 600);
        if (!question) return fail("question must be a non-empty string of at most 600 characters.");
        const raw = input.options;
        if (!Array.isArray(raw) || raw.length < 2 || raw.length > 10) return fail("options must be a list of 2 to 10 strings.");
        const options: string[] = [];
        for (const o of raw) {
          const t = typeof o === "string" ? o.trim() : "";
          if (!t || t.length > ROW_TITLE_MAX) return fail(`Each option must be 1 to ${ROW_TITLE_MAX} characters.`);
          if (options.includes(t)) return fail("Options must be different from each other.");
          options.push(t);
        }
        const id = (i: number) => `core:choice:${i + 1}`;
        if (options.length <= 3 && options.every((o) => o.length <= BUTTON_TITLE_MAX)) {
          return { content: "Question sent with buttons.", sendAndEndTurn: { type: "buttons", text: question, buttons: options.map((title, i) => ({ id: id(i), title })) } };
        }
        return { content: "Question sent as a list.", sendAndEndTurn: { type: "list", text: question, buttonLabel: "Choose", rows: options.map((title, i) => ({ id: id(i), title })) } };
      }
      if (toolName === "request_phone") {
        const bad = badInput(input, ["reason"]);
        if (bad) return bad;
        const reason = str(input, "reason", 300);
        if (!reason) return fail("reason must be a non-empty string of at most 300 characters.");
        if (!ctx || typeof ctx.contactId !== "string" || !ctx.db) return fail("The phone request is not available here.");
        if (contactHasPhone(ctx)) return fail("The customer's phone number is already known. Do not ask for it again.");
        // TODO: web visitors prove a number with "Continue on WhatsApp" (docs 6); that link is the engine's, not a tool here.
        if (ctx.channel !== "whatsapp") return fail("The phone request button only works on WhatsApp. Offer the customer to continue on WhatsApp instead.");
        return { content: "Phone request sent to the customer. Their number arrives only if they tap the button.", sendAndEndTurn: { type: "request_phone", text: reason } };
      }
      return fail(`Unknown tool ${toolName}.`);
    },
    onButton(payloadId): ButtonOutcome | null {
      // The option title is not recoverable from the id; the inbound message text carries it to the agent.
      return /^core:choice:\d{1,2}$/.test(payloadId) ? { continueWithAgent: true } : null;
    },
  };
}
