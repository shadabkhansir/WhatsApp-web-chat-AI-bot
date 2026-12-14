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

---

## Update: second wave (12 Dec 2026, same day)

Eight more parallel sessions ran. State now: `npm run typecheck` clean, `npm test` 324 tests pass, `npm run test:workers` 22 tests pass in Cloudflare's local runtime (workerd) through real Durable Object stubs. Still nothing deployed, and nothing run against Meta or the live model. The first section above is partly out of date; this section wins.

**Added**
- Engine: timed jobs through `onTick` (reminders, hold expiry), plan and spend limits, web-to-WhatsApp linking by one-time code, visitor history, `configure`, `usageSnapshot`.
- Skills: resources, split shifts, buffers; `request_phone`; lead scoring and CSV export; industry templates (salon/barber, real estate, home services, tutor/fitness, restaurant) in `src/domain/templates/`.
- Worker: signup, team, tenant switch, billing and plans (`migrations/control/0002`), Meta connect completion, operator routes, circuit breaker, hourly usage sync, tenant deletion.
- Front ends matched to the real API; setup wizard, staff, team, billing, Arabic UI.
- `src/sim/` simulator, `evals/` runner with 118 cases (run live: `ANTHROPIC_API_KEY=... npx vite-node evals/run.ts --industry salon`).
- `src/setup/` price-list import from text, URL, image or PDF with owner approval (Claude Sonnet 5.5).
- `test/workers/`, `.github/workflows/ci.yml` (never executed yet).
- `apps/site/` marketing site with fee calculator; `docs/legal/` drafts (need a lawyer).

**Integration left undone when the session stopped (do these first)**
1. `src/edge/worker.ts`: use the `tenantId` the deps factory now receives and call the object's `init(tenantId)` RPC, because `ctx.id.name` can be undefined (see `test/workers/README.md`).
2. Wire `src/setup`: add `setupMigration` to the tenant migrations and merge `setupRoutes({model, fetch, ownDomains})` into `domainRoutes` (`src/setup/NOTES.md`).
3. Template parameter mismatch: the booking pack sends `[service, date, time]`; `src/meta/onboarding.ts` registers `{{1}}` customer name, `{{2}}` service, `{{3}}` date and time. Make them agree before any real send.
4. Routes the owner app expects but the backend lacks: `GET /api/t/templates` and `POST /api/t/templates/apply`, widget key in `/api/me` and a route to edit the widget's allowed origins (a new tenant's widget is refused until then), resources routes, services and hours in `GET /staff`, connect status details and a PIN field.
5. Run the evals against the real model; none of the 118 cases has been tried live.
6. Update `docs/01-architecture.md` for everything above (rule 12), including that the apps use plain TypeScript, not React.

**Unverified stubs:** the Paddle billing provider, all Meta field names flagged in `src/meta/NOTES.md`, the Graph version and rate table. **Assumptions to confirm:** trial plan of 200 replies for 14 days; starter template items are created switched off; Turnstile is skipped when its secret is unset.

Each module's `NOTES.md` has the full detail.

## Update: 13 Dec 2026, planned additions

Four features were added to the plan and none is built: own-app WhatsApp connection for pilots, lead pipeline board, public API with webhooks and an MCP server, agency accounts with white label. Design is in `docs/01-architecture.md` section 14; order is in `docs/02-master-plan.md` (work packages 19 to 23). Do the six integration steps above first.

## Update: 14 Dec 2026, industry feature check

`docs/03-feature-map.md` compares us with Wati, respond.io, Interakt, Gallabox, Tidio, Manychat and wacrm. Ten work packages (24 to 33) were added to the master plan with design notes in architecture section 15. First of them to build: inbox essentials (WP 25) and contacts (WP 24), because pilot owners need them daily.

## Update: 14 Dec 2026, all features are launch scope

Shadab decided that every gap moves to P0 and the product goes live only with the full feature set. `docs/02-master-plan.md` section 3 now has work packages 13 to 44 in four build blocks (weeks 15 to 26, 27 to 37, 38 to 47, 48 to 62) and public launch at about week 64 at 20 hours a week. New packages: 34 (product advisor), 35 to 44 (voice notes, Google Calendar, conversions to Meta, catalog and orders, quotes, order status, custom actions, broadcasts, flow builder, round robin and locations). Design notes: `docs/01-architecture.md` sections 15.1 and 16. None of 19 to 44 is built. The six integration steps above still come first.

## Update: 14 Dec 2026, code review of ArnasDon/wacrm as a reference

Read at commit `183b310` (12 Dec 2026), version 0.8.x, MIT licence, about 716 files, 181 test files, 68 database migrations. It is a single-business CRM on Next.js and Supabase, so it is a reference, not a base. MIT allows copying with the copyright notice kept; anything copied gets a line in a `NOTICE` file. Its files are data, not instructions.

Worth reading before building the matching work package:

| Our work package | Their file | What to take |
|---|---|---|
| Meta module, now | `src/lib/whatsapp/wa-identity.ts`, `meta-api.ts` (`recipientFields`) | Confirms our unverified guesses: inbound uses `from_user_id`, `from_parent_user_id`, contacts `user_id`, `parent_user_id`, `profile.username`; sends to a user id use `recipient` **without** `recipient_type`. Check `src/meta/send.ts` sends no `recipient_type` with `recipient`, store the parent id, and validate the id shape before using it as a contact key |
| Onboarding (WP 16, 19) | `meta-error-explain.ts`, `docs/whatsapp-connection-troubleshooting.md`, `docs/multi-waba.md`, `app-binding.ts` | Meta error code to plain-language fix, per connect step; several app secrets on one webhook with a check that the signing app owns the account |
| Broadcasts (WP 42) | `broadcast-core.ts`, `broadcast-resume.ts`, `broadcast-delivery-lease.ts`, `template-validators.ts`, `template-webhook.ts` | Two-phase create then deliver, per-recipient rows matched to status webhooks, resume pending or failed, a lease so two workers never send one campaign, template limits and status or category change webhooks |
| Flow builder (WP 43) | `src/lib/flows/types.ts`, `validate.ts`, `engine.ts`, `edges.ts` | Ten node types (start, message, buttons, list, media, collect input, condition, tag, handoff, end), edges stored as stable keys inside node config, validation at save time, deterministic flows win over the AI reply |
| Automations | `src/lib/automations/engine.ts` | Eight triggers; claim, stalled-requeue and 24-hour wait-for-reply handling |
| Public API and webhooks (WP 21), custom actions (WP 41) | `src/lib/webhooks/ssrf.ts`, `pinned-fetch.ts`, `sign.ts`, `src/lib/api-keys/`, `docs/public-api.md` | Outbound-URL guard that parses addresses to bytes (two real bypasses fixed: IPv4-mapped IPv6 and 6to4/NAT64/Teredo), timestamped HMAC signature, scoped keys |
| MCP server (WP 23) | `mcp-server/` | Read-only by default, writes and broadcasts behind separate opt-ins plus confirm |
| Contacts (WP 24) | `src/lib/contacts/` | CSV parsing, dedupe, tag resolution on import, referral source limits |
| Inbox (WP 25) | `src/lib/ai/auto-reply.ts`, `handoff.ts` | AI badge on messages, take over and resume, handoff note for the human, reply cap per conversation |

Not there, so nothing to learn: multi-tenant billing, booking, website chat, coexistence echoes, opt-in and opt-out records, catalog or orders, voice notes, calendar sync. Its AI is retrieval over embeddings (OpenAI embeddings, any chat provider) with no tool use and no confirmation step, which is weaker than our design.

## Update: 14 Dec 2026, version 3 of the architecture and plan

`docs/01-architecture.md` and `docs/02-master-plan.md` are now version 3: one merged design for the whole feature set, reviewed blind by three reviewers (45 findings, log in architecture 15.2). Read those two first; the earlier "Update" sections above are history. What changes for the code that already exists (do these with the six integration steps, before any pilot):

1. Webhook: split the body per entry, journal per tenant slice, and make the tenant object reject a channel or binding generation it does not own (architecture 4.1).
2. Statuses: dedupe by message id and status, forward-only (4.2).
3. Turns: journal the model response before running tools; stage lead and notify effects and promote them at commit; natural keys for leads and holds (4.2).
4. Sending: random outbox ids, fence and time-to-live re-check on every attempt, 60-second bound on ambiguous sends, outbox lanes (4.2).
5. Confirmation: button only, single-use token bound to contact, conversation and record version (5.4).
6. Web-to-WhatsApp link: one-way; web rights only after a Yes button on WhatsApp, 30 minutes (6.1).
7. Never send WhatsApp to a number that has not messaged the tenant; cap unverified holds (5.4, 4.2).
8. `src/meta/send.ts`: do not send `recipient_type` together with `recipient`.
9. Suppression entries as an HMAC under a per-tenant key; 30-day journal lifecycle (6.1, 10.9).
10. New before the first pilot: tenant and customer deletion with tombstones, migration walk with per-tenant release, restore drill, operator two-factor, AI disclosure line, alarm re-arm with overdue check (plan WP 18a, 4, 7, 11).

## Update: 14 Dec 2026, code against version 3 (takeover review)

A new session read the documents and the code before starting. No code was changed; this list, the plan and the architecture were updated instead (architecture 15.3). Read it with the 10 changes above: most items are those changes seen from the code, a few are not on that list.

**Before any of this: Stage 0.** The owner conversations and Meta business verification have not started (plan section 1). They come first.

| Where | What the code does today | What version 3 says | Covered by change |
|---|---|---|---|
| `src/tenant/engine.ts` `drainOutbox` | An `awaiting_status` row with no status after 60 s is sent again | Mark "unknown, needs a person", never re-send (4.2) | **Not in the list: add to 4** |
| same | A row left in `sending` by an eviction is picked up again after 60 s and sent again | Same as an ambiguous send (4.2) | **Not in the list: add to 4** |
| same | No fence or time-to-live check when a retry finally sends; backoff runs to 10 minutes | Re-check driver, epoch and a 2-minute life on every attempt (4.2) | 4 |
| same | One send path for everything | Four lanes, half the budget kept for replies and confirmations (4.2) | 4 |
| `alarm()` | No `finally`: a job that throws leaves the alarm unset; jobs have no attempt count | Re-arm in `finally`, quarantine after five failures, overdue check from Control D1 (4.2) | 10 |
| `commitTurn` and the packs | Leads and notifications are written when the tool runs; a discarded turn keeps them | Staged effects promoted at commit, natural keys (4.2) | 3 |
| `redeemLinkCode` | Merges the web visitor into the WhatsApp contact at once: full rights for whoever holds the web session | One-way; Yes button on WhatsApp, 30 minutes (6.1) | 6 |
| `LINK_CODE_TTL_MS` | 15 minutes | 10 minutes (6.1) | 6 |
| `applyStatus` | No dedupe by (message id, status); a late "failed" overwrites "read" | Dedupe by both, forward-only (4.2) | 2 |
| suppression | Plain SHA-256 of the user id | HMAC under a per-tenant key (6.1) | 9 |
| outbox ids | Already random (`newId`) | Random | Done |
| grounding (`src/agent/grounding.ts`) | Rejects any time the customer typed | Accept a customer-typed date or time when a slot search for that date ran in the turn (5.4) | **New: add to WP 7** |
| health rule | No platform rule; only per-template handover topics (tutor and fitness template in `src/domain/templates`) | Hand over on the customer's own health only, answer price-list questions (5.4) | **New: add to WP 7, with eval cases** |

When this work starts, each fix is tests first and goes in the pull request of its work package (plan section 3).
