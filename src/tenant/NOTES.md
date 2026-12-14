# src/tenant notes for the integration PR

No contract change is required. Things other modules should know:

- **Import paths.** `src/tenant/index.ts` is Node-safe (engine, schema, types). The Durable Object class and
  `configureTenantDO(factory)` live in `src/tenant/tenantDo.ts` (it imports `cloudflare:workers`); src/edge imports that file directly
  and re-exports `TenantDO` from the Worker entry.
- **History vs burst.** `TurnInput.history` never contains the burst messages; `burst` is every unanswered customer message
  (after the last agent turn reply, staff message or non-auto app echo). Pack button replies do not end a burst.
- **Journal key.** The agent builds `idempotencyKey = turnId + ":" + tool_use_id`. A turn keeps its id across watchdog resets and retry_later.
- **Buttons.** `onButton` runs inside the ingest transaction with `idempotencyKey = "button:" + message external id`.
  Stale taps (older than 10 minutes) are not routed; they are flagged for a person.
- **Sockets.** The edge authenticates and forwards upgrades to the object as `/ws/inbox/<userId>` or `/ws/visitor/<conversationId>`.
  Events are JSON `TenantEvent`s; `audience: "all"` also goes to the visitor. `closeUserSockets(userId)` is an extra RPC method.
- **Settings keys used:** `profile` (TenantProfile), `autoReplies` (string[]), `handoverText` (string, "" disables), `autoResumeMs` (number).
- **domainRoutes** (constructor option / TenantDeps): map of `"/items" | "/bookings" | "/staff" | "/leads"` to a handler; 404 when absent.

Suggested contract additions (not needed now): a `SkillPack.onJob?(kind, payload, ctx)` hook for hold expiry and reminders;
`closeUserSockets` on `TenantApi`.

## Wave 2 (12 Dec 2026)

**TenantDO must delegate these to the engine** (TenantApiV2; `closeUserSockets` already lives in tenantDo.ts):

```ts
visitorMessages(conversationId: string, afterId?: string): Promise<{ messages: VisitorMessage[] }>  // -> this.e.visitorMessages
createLinkCode(conversationId: string): Promise<{ code: string }>                                  // -> this.e.createLinkCode (rejects for non-web / unknown conversations)
usageSnapshot(): Promise<{ month: string; usage: Record<string, number> }>                          // -> this.e.usageSnapshot
configure(patch: { profile?: Partial<TenantProfile>; limits?: TenantLimits; whatsappNumber?: string; autoReplies?: string[] }): Promise<void>  // -> this.e.configure
```

`TenantEngine implements TenantApi, Omit<TenantApiV2, "closeUserSockets">`. The edge must pass a conversation id it took from the
visitor's signed token to `visitorMessages` / `createLinkCode`, never one from the request body.

- **Schema.** `sent_effects`, `link_codes`, `tenant_events` and `outbox.bypass_suppression` were added to `core_001` because nothing
  is deployed. After the first deploy, new tables need a new migration id.
- **Tick jobs.** `alarm()` calls `onTick` on every pack that has it, at most once per 60 s, and queues each `TickEffect` once
  (`sent_effects`, same transaction as the outbox row). Outcomes are recorded in `sent_effects.outcome` and `turn_events`:
  `queued`, `dropped_outside_window` (non-template, WhatsApp, more than 24 h since the customer wrote), `dropped_suppressed`,
  `dropped_no_whatsapp` (template for a web-only contact), `dropped_no_conversation`, `dropped_contact_mismatch`.
  Templates always go to the contact's WhatsApp conversation. Tick sends do not count against reply caps (`usage.tick_sends`).
- **Heartbeat.** Only when at least one pack has `onTick`: 60 s while any conversation had customer or staff activity in the last
  48 h, else 15 min. Without a tick pack the alarm is scheduled exactly as before (turns, outbox, jobs).
- **Link codes.** 8 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, 15 min, single use, SHA-256 stored. A new code replaces the
  conversation's unused one. Matching is case-insensitive on any 8-character token in a WhatsApp text. On success the web contact
  row is merged into the WhatsApp contact (identities, conversations, every table with a `contact_id` column), both conversations
  get a system note, the customer gets `LINK_CONFIRM_TEXT`, sockets get `{type:"linked"}` (audience `all` on the web conversation).
- **Limits.** Settings key `limits`. Missing, negative or non-numeric cap = no cap; `0` = nothing allowed. Checked when a turn
  starts: the turn is discarded, the conversation is flagged `needs_reason = "limit"` (pushed once), and a `limit_reached` tenant
  event is stored once per month (reply cap) or UTC day (spend cap). Staff `PUT /settings` ignores the `limits` key.
- **Usage keys.** New: `llm_micro_usd` (estimated spend, millionths of a dollar), `tick_sends`. Internal keys contain a colon and
  are left out of `usageSnapshot()` and `GET /usage`: `llm_micro_usd_day:<YYYY-MM-DD>`, `contact_day:<YYYY-MM-DD>:<contactId>`
  (pruned daily). `GET /usage` also returns `estimatedLlmUsd` and `limits`.
- **New staff routes.** `POST /conversations/:id/link-code` -> 201 `{ code, expiresAt, url? }` (web conversations only, 400 otherwise;
  `url` when `settings.whatsappNumber` is set). `GET /events?after_id=&limit=` -> `{ events: [{ id, at, kind, detail }] }`, newest first;
  kinds: `account_update`, `template_category_update`, `limit_reached`.
- **New socket events (staff).** `{type:"tenant_event", id, kind, at}` (no detail: read `GET /events`), `{type:"linked", conversationId}`.
- **Behaviour changes.** Switching back to `agent` (staff or auto-resume) schedules a turn when a customer message is unanswered and
  at most 10 minutes old. The first opt-out gets one `OPT_OUT_TEXT` reply (WhatsApp: only inside the 24-hour window).
  `user_changed_id` merges contacts when the new id is already known and copies an opt-out to the new id.
  The existing opt-out test was updated for the confirmation (send counts +1).
- **Settings keys added:** `limits` (TenantLimits), `whatsappNumber` (digits only).

TODO (not done this round):
- docs/01-architecture.md is not updated for the above (outside this module's ownership).
- After a `user_changed_id` merge the contact has two WhatsApp conversations; the newest is used, histories are not joined.
- Per-contact daily counters are not carried over in a merge.
- `onTick` runs in its own transaction before delivery: a pack that marks an item done inside `onTick` loses the effect if
  delivery then throws. Packs should keep returning an effect and rely on the engine's dedupe.
- No rate limit on `createLinkCode` and no lock-out for guessed codes (40 bits, one live code per conversation, 15 min).
- `template_category_update` does not update a templates table (none exists in the tenant schema).
- Limits are checked when a turn starts, not at ingest: a blocked conversation still gets a typing indicator.
