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
