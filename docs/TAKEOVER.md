# Takeover guide

*Written 12 Dec 2026 at the end of the first build session. For whoever continues: Shadab, or a Claude session in another project. Read `CLAUDE.md` first, then this.*

## State in one paragraph

All six modules exist, typecheck cleanly, and pass 178 tests in Node (`npm run typecheck`, `npm test`). One end-to-end test (`test/e2e.booking.test.ts`) drives a signed Meta webhook through the real parser, tenant engine, agent runner, booking skill and WhatsApp sender against a fake Meta, and proves a booking is created only after the customer taps Confirm. **Nothing has run on Cloudflare, against Meta, or against the Anthropic API.** No account, secret or deployment exists yet.

## What exists

| Folder | What | Tests |
|---|---|---|
| `src/shared/contracts.ts` | Interfaces every module codes against | - |
| `src/meta/` | Webhook signature, webhook parser, sender with error classes, Embedded Signup calls, utility templates, rate table, echo matcher | 46 |
| `src/domain/` | Skill packs: core (handover, choices), knowledge (items, hours, policies), booking (slots, holds, button confirmation, change, cancel), leads | 37 |
| `src/agent/` | Claude Haiku 5.5 tool loop, cached prompt layout, grounding check, journal-based resume | 24 |
| `src/tenant/` | Per-tenant engine: idempotent ingest, debounce, journaled turns, commit fence, outbox with retries, modes, staff API; Durable Object wrapper | 26 |
| `src/edge/` | Worker: Meta webhook with R2 journal and retry queue, magic-link sessions with CSRF, staff API proxy, widget routes, Meta connect, Control D1 schema, staff routes for skill data | 44 |
| `apps/widget/` | Embeddable chat widget, 11.8 KB, no framework | builds, browser-checked |
| `apps/owner/` | Owner inbox app (8 screens), mock mode with `?mock=1` | builds, browser-checked |
| `test/helpers/` | Node SQLite adapter, Meta stand-in | - |

Each module has a `NOTES.md` with details for integrators. Read the one for the module you touch.

## What needs a person (cannot be coded around)

1. Cloudflare account resources: D1, R2, KV, Queue. Put the ids in `wrangler.jsonc` (placeholders are marked) and run `migrations/control/0001_init.sql`.
2. Secrets with `wrangler secret put`: `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_APP_ID`, `ANTHROPIC_API_KEY`, `SESSION_SECRET`, `TOKEN_KEY`, `TURNSTILE_SECRET`, `RESEND_API_KEY`, `BILLING_WEBHOOK_SECRET`, plus vars `APP_ORIGIN`, `EMAIL_FROM`.
3. Meta: business verification, developer app, Tech Provider terms, App Review (see `docs/02-master-plan.md` Stage 0 and work packages 2 and 3).
4. A billing provider (merchant of record) and its webhook signature scheme.

## Next coding steps, in order

1. **First deploy to staging and smoke test.** `tenantDo.ts` and `doDb.ts` are typechecked but never executed. Check in particular: `ctx.id.name` is available inside the object (the WhatsApp sender relies on it; fallback is to store the tenant id on first ingest), `transactionSync` behaviour, alarms, WebSocket hibernation.
2. **Tenant signup.** There is login but no way to create a tenant or its first owner. Add an operator-only route or script.
3. **Close the widget gaps** (listed in `src/edge/NOTES.md`): `GET /widget/messages` for the polling fallback and history needs a visitor-read method on `TenantApi`; the widget must send a Turnstile token and keep the token returned by `/widget/message`.
4. **Owner app against the real API.** It was built against a mock. Known mismatches: conversation list filters (`filter=` in the app, `mode`/`needs_person` in the engine), settings shape (app sends flat fields, engine stores `profile` and `autoReplies` keys), usage shape. Fix on one side and add a contract test.
5. **Jobs that are still stubs in the engine:** hold expiry, 24-hour reminders (the booking pack already has `dueReminders`, `markReminded`, `purgeExpiredHolds`; add an `onJob` hook to `SkillPack`), usage flush to Control D1, export.
6. **After Meta connect:** call `subscribeApp`, `registerNumber`, `hasPaymentMethod`, `createUtilityTemplates`, and store the encrypted token.
7. **Verify Meta assumptions on a real number** (all marked in `src/meta/NOTES.md`): business-scoped user id field names, the contact-info request message, payment-method signal, whether auto-greetings produce echoes, `biz_opaque_callback_data` round trip.
8. **Agent quality:** build the eval sets per industry and run them against the real model; measure `max_tokens` and cost per reply; decide whether a time the customer typed themselves counts as grounded (today it does not, so "5pm isn't available" needs the time to come from a tool).
9. Then the remaining work packages in the master plan: web-to-WhatsApp linking by one-time code, plan limits and billing, operator page, restore drill.

## Known gaps and decisions taken in a hurry

- The owner app and widget use plain TypeScript with esbuild, not React + Vite as architecture 4.5 says. Decide and update one of them.
- `user_changed_id` does not merge two existing contacts.
- Switching a conversation back to the agent does not answer messages that arrived while a person had it.
- Per-plan caps, per-contact budgets and the daily spend circuit breaker are not enforced.
- Alerts are log lines only.
- The rate limiter on KV is approximate.
- Booking: resources and split shifts are not in the slot maths.
- Graph API version and the Meta rate table are constants that must be checked against Meta before launch.

## How this was built

Six parallel sessions each owned one folder and coded only against `src/shared/contracts.ts`. Keep that discipline: a module imports nothing from another module's folder, except `src/edge/worker.ts` and `src/edge/domainRoutes.ts`, which wire them together.
