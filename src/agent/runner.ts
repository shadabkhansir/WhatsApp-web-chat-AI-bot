// The agent turn: Messages API with our own tool loop (architecture 5). One call to runTurn answers
// one customer burst and returns what the tenant object should do; it sends nothing itself.
import type Anthropic from "@anthropic-ai/sdk";
import {
  LIMITS,
  type AgentRunner, type HandoverReason, type OutboundContent, type SkillPack, type ToolContext,
  type ToolJournal, type ToolResult, type TurnInput, type TurnResult,
} from "../shared/contracts";
import { checkGrounding } from "./grounding";
import { DEFAULT_MODEL_TIMEOUT_MS, ModelTransientError, type ModelClient, type ModelResponse } from "./modelClient";
import { buildRequest, burstHasContent, cap, CAPS, escapeText } from "./prompt";

export interface AgentRunnerDeps {
  model: ModelClient;
  /** Wall clock for the turn deadline. Defaults to Date.now. */
  now?: () => number;
}

/** Below this much time left, starting another model call cannot finish inside the deadline. */
const MIN_CALL_BUDGET_MS = 1_000;

export function createAgentRunner(deps: AgentRunnerDeps): AgentRunner {
  const clock = deps.now ?? (() => Date.now());

  return {
    async runTurn(input: TurnInput, journal: ToolJournal): Promise<TurnResult> {
      const usage: TurnResult["usage"] = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 0 };
      const done = (
        outcome: TurnResult["outcome"], reason: string,
        extra: { reply?: OutboundContent; handover?: { reasonCode: HandoverReason } } = {},
      ): TurnResult => ({ outcome, reason, usage, ...extra });
      const handover = (reasonCode: HandoverReason, reason: string): TurnResult => done("handover", reason, { handover: { reasonCode } });

      if (!burstHasContent(input.burst)) return done("no_reply", "empty_burst");

      const { request, groundingContext } = buildRequest(input);
      const messages: Anthropic.MessageParam[] = [...request.messages];
      const packByTool = new Map<string, SkillPack>();
      for (const pack of input.packs) for (const tool of pack.tools) packByTool.set(tool.name, pack);

      const facts: string[] = [];
      const startedAt = clock();
      let groundingRetried = false;

      while (usage.modelCalls < LIMITS.maxModelCallsPerTurn) {
        const remaining = LIMITS.turnDeadlineMs - (clock() - startedAt);
        // Safe to come back later: the journal stops any tool call from running twice.
        if (remaining < MIN_CALL_BUDGET_MS) return done("retry_later", "deadline");

        let res: ModelResponse;
        try {
          res = await deps.model.createMessage({ ...request, messages }, { timeoutMs: Math.min(remaining, DEFAULT_MODEL_TIMEOUT_MS) });
        } catch (err) {
          if (err instanceof ModelTransientError) return done("retry_later", "model_error");
          // Not retryable (bad request, auth, billing): a person has to pick the conversation up.
          return handover("other", "model_error_fatal");
        }
        usage.modelCalls += 1;
        usage.inputTokens += res.usage.input_tokens;
        usage.outputTokens += res.usage.output_tokens;
        usage.cacheReadTokens += res.usage.cache_read_input_tokens ?? 0;
        usage.cacheWriteTokens += res.usage.cache_creation_input_tokens ?? 0;

        if (res.stop_reason === "refusal") return handover("other", "refusal");

        if (res.stop_reason === "tool_use") {
          const calls = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
          // Full content, thinking blocks included and unchanged.
          messages.push({ role: "assistant", content: res.content });
          const toolResults: Anthropic.ToolResultBlockParam[] = [];
          let send: OutboundContent | undefined;
          let handoverReason: HandoverReason | undefined;
          // One at a time and in order: tools write to the same SQLite database.
          for (const call of calls) {
            const result = await runTool(call, input, journal, packByTool);
            if (!result.isError && result.facts) facts.push(...result.facts);
            send ??= result.sendAndEndTurn;
            handoverReason ??= result.handover?.reasonCode;
            toolResults.push({
              type: "tool_result",
              tool_use_id: call.id,
              content: cap(result.content, CAPS.toolResult),
              ...(result.isError ? { is_error: true } : {}),
            });
          }
          if (send) {
            // A tool may both send its own message and ask for a person; keep both.
            return done("reply", "ok", { reply: send, ...(handoverReason ? { handover: { reasonCode: handoverReason } } : {}) });
          }
          if (handoverReason) return handover(handoverReason, "tool_handover");
          if (toolResults.length === 0) return handover("cannot_answer", "empty_tool_use");
          messages.push({ role: "user", content: toolResults });
          continue;
        }

        // end_turn, max_tokens, stop_sequence and anything else: use the text, if there is any.
        const text = res.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        if (!text) return handover("cannot_answer", res.stop_reason === "max_tokens" ? "max_tokens" : "empty_reply");

        const ungrounded = checkGrounding(text, facts, groundingContext);
        if (ungrounded.length === 0) return done("reply", "ok", { reply: { type: "text", text: cap(text, CAPS.reply) } });
        if (groundingRetried) return handover("cannot_answer", "grounding_failed");

        groundingRetried = true;
        messages.push({ role: "assistant", content: res.content });
        messages.push({
          role: "user",
          content: [{
            type: "text",
            text:
              "<note>Your draft was not sent to the customer. It states values that are not in a tool result from this turn or in the business data: " +
              ungrounded.map((v) => escapeText(cap(v, 40))).join("; ") +
              ". Write the reply again using only prices, times and dates from tool results or the business data. " +
              "Look them up with a tool if you need to. If they are not available, do not state them: say a team member will confirm.</note>",
          }],
        });
      }
      // Covers a second grounding failure that had no model call left as well.
      return handover("cannot_answer", "loop_cap");
    },
  };
}

async function runTool(
  call: Anthropic.ToolUseBlock, input: TurnInput, journal: ToolJournal, packByTool: Map<string, SkillPack>,
): Promise<ToolResult> {
  const idempotencyKey = `${input.turnId}:${call.id}`;
  const recorded = journal.get(idempotencyKey);
  if (recorded) return recorded;

  const pack = packByTool.get(call.name);
  if (!pack) return { content: "Unknown tool.", isError: true };
  const args = call.input && typeof call.input === "object" && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
  const ctx: ToolContext = { ...input.toolContext, idempotencyKey };
  let result: ToolResult;
  try {
    result = await pack.execute(call.name, args, ctx);
  } catch {
    // Not journalled: the tool is idempotent on the key, so a resumed turn may try it again.
    // The error text is not passed on (rule 10: no message content in logs, and nothing internal to the model).
    return { content: "The tool failed. Do not guess the answer.", isError: true };
  }
  journal.put(idempotencyKey, call.name, result);
  return result;
}
