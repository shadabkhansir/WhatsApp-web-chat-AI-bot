# src/agent notes for the integration PR

No contract change is required. Points the wiring in `src/tenant` needs to know:

1. **`TurnResult` with `outcome: "reply"` may also carry `handover`.** When a tool result has both
   `sendAndEndTurn` and `handover` (for example a hand-over tool that sends "a person will reply"),
   the runner returns the reply and the handover together. Send the reply, then move to human mode.
2. **`history` must not contain the burst.** The burst is rendered again in the final user turn.
3. **`retry_later` has two reasons:** `model_error` (429, 5xx, 529, timeout) and `deadline`
   (`LIMITS.turnDeadlineMs` ran out). The caller owns the retry limit.
4. **Non-retryable model errors** (400, 401, 403) become a handover with reason `model_error_fatal`,
   so a bad key shows up as conversations moving to people. Alert on that reason.
5. **Grounding uses `ToolResult.facts` only**, not `content`. A pack that returns a price or slot
   without listing it in `facts` will make the reply fail the check.
6. **Media with no caption gets a reply** (the model is told the customer sent an image it cannot open).
   Only bursts with no text and no media (reactions, empty messages) return `no_reply`.

## Open questions / TODO

- Grounding does not accept values from the customer's own message, so "5pm is not available" fails
  unless a tool returned 17:00 as a fact. Decide whether times and dates (not money) in the burst
  should count. Suggested contract addition if not: none, this is internal to `runner.ts`.
- Weekday names, "tomorrow", durations and percentages are not checked.
- Automatic caching of the message tail (architecture 5.2, top-level `cache_control`) is not sent;
  only the breakpoint on system block B. Add it if tool-loop turns show low cache reads.
- `MAX_TOKENS` is 4096 (covers thinking at low effort plus a short reply). Not measured yet.
- Tool calls in one response run one after another, not in parallel (shared SQLite).
