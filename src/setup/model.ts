// Shared model call for the setup jobs (price-list import, FAQ drafts).
// Setup jobs use Claude Sonnet 5.5 (docs/01-architecture.md 5.1). API rules for this model that shape the request:
//   - thinking is adaptive only ("disabled" and budget_tokens are a 400);
//   - forced tool_choice ("any" / "tool") is a 400, so JSON comes from structured outputs (output_config.format);
//   - no assistant prefill, no temperature / top_p / top_k.
// The request carries NO tools: whatever the uploaded content says, the model can only return JSON that this
// module then validates field by field. Nothing here writes to live tables.
import type { ModelClient, ModelRequest, ModelResponse } from "../agent/modelClient";

/** The existing narrow port is wide enough (image / document blocks and output_config are in its request type). */
export type SetupModelClient = ModelClient;

export const SETUP_MODEL = "claude-sonnet-5-5";
/** Non-streaming ceiling: above about 21k the SDK refuses a non-streaming call (expected time over 10 minutes). */
export const SETUP_MAX_TOKENS = 20_000;
/** Setup calls are slow next to a chat turn; the agent's 15 s default would cut them off. */
export const SETUP_TIMEOUT_MS = 120_000;

export interface SetupUsage { inputTokens: number; outputTokens: number }

/** Bad input from the caller (too big, wrong type). `code` is safe to return to the client; it never holds content. */
export class SetupInputError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = "SetupInputError"; this.code = code; }
}

export type UserContent = Exclude<ModelRequest["messages"][number]["content"], string>;

export function buildSetupRequest(args: { system: string; content: UserContent; schema: Record<string, unknown>; maxTokens?: number }): ModelRequest {
  return {
    model: SETUP_MODEL,
    max_tokens: args.maxTokens ?? SETUP_MAX_TOKENS,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: args.schema } },
    system: args.system,
    messages: [{ role: "user", content: args.content }],
  };
  // TODO: refusal fallback (`fallbacks: "default"`, beta server-side-fallback-2026-07-01) is not sent: it needs the
  // beta endpoint, which the shared ModelClient does not expose. A refusal comes back as a warning instead.
}

export interface JsonCallResult { value: unknown; warnings: string[]; usage: SetupUsage }

/** One call, one JSON object back (or null with a warning). Never throws for a model-side problem except transport errors. */
export async function callForJson(model: SetupModelClient, req: ModelRequest): Promise<JsonCallResult> {
  const res: ModelResponse = await model.createMessage(req, { timeoutMs: SETUP_TIMEOUT_MS });
  const usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
  if (res.stop_reason === "refusal") return { value: null, warnings: ["The assistant could not read this content. Add the items by hand."], usage };
  if (res.stop_reason === "max_tokens") {
    return { value: null, warnings: ["This list is too long to read in one go. Split it into smaller parts and import each one."], usage };
  }
  let text = "";
  for (const block of res.content) if (block.type === "text") text += block.text;
  try {
    return { value: JSON.parse(text) as unknown, warnings: [], usage };
  } catch {
    return { value: null, warnings: ["The assistant's answer could not be read. Try again."], usage };
  }
}

/** Wraps untrusted content in a tag the content cannot close: the tag carries a random nonce and any copy is removed. */
export function wrapUntrusted(label: string, text: string): { open: string; close: string; wrapped: string } {
  const tag = `${label}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const body = text.split(tag).join("");
  return { open: `<${tag}>`, close: `</${tag}>`, wrapped: `<${tag}>\n${body}\n</${tag}>` };
}

/* ---------- small text helpers shared by the checks ---------- */

/** Arabic-Indic and Persian digits to ASCII, so "١٥٠" and "150" compare equal. */
export function asciiDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}
export const normText = (s: string): string => asciiDigits(s).normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export const normName = (s: string): string => normText(s).replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();

/** Every number printed in the text, as values: "1,500" -> 1500, "150.00" -> 150, "1.500,50" -> 1500.5 as well. */
export function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const raw of asciiDigits(text).match(/\d[\d.,]*\d|\d/g) ?? []) {
    const a = Number(raw.replace(/,/g, ""));
    if (Number.isFinite(a)) out.add(a);
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(raw)) out.add(Number(raw.replace(/\./g, "").replace(",", ".")));
    else if (/^\d+,\d{1,2}$/.test(raw)) out.add(Number(raw.replace(",", ".")));
  }
  return out;
}

/** Removes control characters and trims to max. */
export function clean(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
