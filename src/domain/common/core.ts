import type { ButtonOutcome, HandoverReason, SkillPack, ToolResult } from "../../shared/contracts";
import { badInput, fail, str } from "./util";

export const HANDOVER_REASONS: HandoverReason[] =
  ["customer_asked", "always_handover_topic", "cannot_answer", "complaint", "payment_or_refund", "other"];

const BUTTON_TITLE_MAX = 20; // WhatsApp reply button
const ROW_TITLE_MAX = 24;    // WhatsApp list row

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
      // TODO: request_phone (docs 5.3) is not built here; it was not in this work package.
    ],
    promptFragment:
      "Use handover_to_human with a reason code when a person is needed; never promise a call-back time. " +
      "Use ask_choice when the customer must pick between a few options.",
    execute(toolName, input): ToolResult {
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
      return fail(`Unknown tool ${toolName}.`);
    },
    onButton(payloadId): ButtonOutcome | null {
      // The option title is not recoverable from the id; the inbound message text carries it to the agent.
      return /^core:choice:\d{1,2}$/.test(payloadId) ? { continueWithAgent: true } : null;
    },
  };
}
