# WhatsApp + web chat AI agent: Architecture

*Version 3.1, 14 Dec 2026 (3.1: takeover review, section 15.3). Companion to `docs/02-master-plan.md` (delivery), `docs/03-feature-map.md` (what the industry offers) and `docs/00-market-handover.md` (market, pricing). Version 1 was reviewed blind by three reviewers and became version 2 (review log, section 15). Version 3 merges everything decided on 13 and 14 Dec into one design: the wacrm findings, the feature check against six competitors, the product advisor for online shops, and **Shadab's decision that every feature is built before public launch**. Version 3 was then reviewed blind by three reviewers (security, reliability, platform and delivery); their 45 findings and what changed are in section 15.2. Status: the core has a first code version (324 tests pass in Node; nothing is deployed or run against Meta, Cloudflare or the live model). **That code predates version 3 and breaks several rules below** (blind re-send after a timeout, no send-time fence, effects applied before commit, an immediate two-way link, a reversible opt-out hash); the list is in `docs/TAKEOVER.md`, "Code against version 3". Everything marked "launch scope" is design only. Working name: "the product".*

## 1. What we are building

A multi-tenant SaaS. Each customer (a small business, "tenant") connects its own WhatsApp number, puts a chat box on its website, and can add Instagram and Messenger. An AI agent answers customers from the tenant's own data and uses **skills** that the tenant switches on: answers, booking, lead capture, quotes, product advice, catalog and orders, order status. Staff see every conversation in one inbox and can take over. Customisation is by settings, industry templates, flows and custom actions; never by code per tenant.

**Two layers of scope.** Both are built before public launch; the split only says what pilots run on and what gets built first.

- **Core** (pilots run on this; first code exists for most of it): WhatsApp and web chat, the tenant object, agent runtime, answers, booking, lead capture, inbox with its essentials (8.2), simulator, onboarding, limits, deletion, restore and the migration walk.
- **Launch scope** (design only, built in the order of section 13): everything else in sections 6.2 to 6.5, 7.2, 7.3, 8 and 9. The one table that says which package is in which block is section 3 of the master plan; if a sentence here disagrees with that table, the table wins.

**Design goals, in priority order**

1. **A tenant can never see or affect another tenant's data, and a customer can never see or affect another customer's records.**
2. **The agent never does something wrong that costs the business money**: no invented prices, no double bookings, no action without the customer's clear yes, no messages to people who opted out or never opted in.
3. **Every hop is at-least-once and every effect is idempotent.** Nothing depends on a message arriving exactly once or in order.
4. **One person can build and run it**: one stateful component per tenant, few moving parts, problems visible without reading customer chats.
5. **Fast and cheap per reply**: a typing indicator at once; the first reply within about 8 seconds of the customer's last message on WhatsApp (4 on web) for a turn that only answers from knowledge, and within about 15 seconds for a turn that calls tools (slot search and hold), because the debounce alone can take 8 seconds. Both are targets to measure in the live evals (WP 10), not promises: nothing is quoted in sales material before the evals show the real figure; AI cost about $0.001 a reply; as few paid WhatsApp messages as possible.
6. **Platform changes are absorbed in one place per platform.**
7. **Every outside system is optional at run time.** A failure at Google, Shopify, a payment provider or a customer's own endpoint never blocks a reply, a booking or the inbox.

**Not building** (decided, see `docs/03-feature-map.md`): voice calls and voice AI, email, SMS, Telegram, TikTok and RCS channels, native mobile apps, seat pricing, SSO and enterprise controls, coexistence history sync, health-care tenants (section 10.6). **Deferred until a customer asks:** bring your own AI key (section 16).

## 2. Platform facts this design depends on (checked 12 Dec 2026)

| Fact | Design consequence |
|---|---|
| WhatsApp bills per delivered message. Service replies are free only for the first 1,000 per number per month (since 1 Oct 2026). A number with no payment method stops delivering charged service messages. **Templates are charged separately and do not draw on the free 1,000**; whether a utility template sent inside an open window is still free is to verify on Meta's pricing page (open question 14). | One complete reply per turn; buttons and lists to cut turns; payment-method check at onboarding; warn the owner at 800 free messages. Inside an open window, confirmations go as free-form interactive messages, never as templates; a template is used only when the window is closed (reminders). |
| General-purpose AI assistants are banned on the WhatsApp Business API (15 Jan 2026); a business's own agent is allowed. | Agent is scoped to the tenant's topics. |
| **Usernames and BSUIDs**: a customer may have no visible phone number. Meta sends a business-scoped user ID per business portfolio; it changes if the customer changes number (`user_changed_number`, `user_changed_user_id`). Sends to a BSUID use a dedicated `recipient` field. A `REQUEST_CONTACT_INFO` button asks the customer to share their number. | Contact identity is the BSUID; phone is optional. |
| **Coexistence**: a number runs on the WhatsApp Business app and the Cloud API together. App-sent messages arrive as `smb_message_echoes`. Greeting, away and quick-reply messages keep working in the app. Throughput is capped at 20 messages a second. The link breaks if the phone app is unused for about 14 days. Broadcast lists are disabled. | Echo handling, an onboarding checklist, and reconnection handling (section 6). |
| Onboarding other businesses needs **Embedded Signup** with advanced access from **App Review**, and Tech Provider status. Review needs screencasts of a working app sending a message and creating a template. New Tech Providers can onboard 10 businesses a week at first, then 200. | A thin WhatsApp slice is built early to submit for review (see plan). |
| Click-to-WhatsApp ads put a `referral` with `ctwa_clid` on the first message. The **Conversions API for Business Messaging** takes events keyed by it, but needs extra permissions and Marketing API access; Meta restricts lower-funnel events for health data sources. | Referrals are stored and reported from the core; sending events to Meta is launch scope (8.12) and never for health tenants. |
| Reminder and confirmation templates are **utility**. "Time for your next visit" and review requests are **marketing** (dearer, need opt-in, Meta re-categorises on its own). | The core ships two utility templates. Marketing templates are sent only by broadcasts to contacts with a recorded opt-in (8.11). |
| Cloudflare **Durable Objects**: private SQLite database each (10 GB), single-threaded, alarms, WebSocket hibernation, 30-day point-in-time recovery; jurisdictions are EU, US and FedRAMP only. **Queues** are at-least-once with **no ordering guarantee and no per-key partitions**. | One Durable Object per tenant is the single authority; ordering is done by us. |
| **Claude Haiku 5.5**: $0.10 / $0.50 per million tokens (prompts to 100K), cache reads 0.1x, adaptive thinking on by default (thinking tokens bill as output), refusals have no server-side fallback, minimum cacheable prefix about 512 tokens. | Haiku 5.5, effort `low`; a refusal hands over to a person. |
| **Marketing messages** on WhatsApp need the customer's opt-in, cost several times a service message (UAE about $0.058 against $0.016), are capped per user by Meta, and a low quality rating reduces a number's limits or restricts it. | Opt-in is a recorded fact; campaigns show their cost first and stop on a quality drop (8.11). |
| **Business verification of the tenant** with Meta is reported to be required before a business can publish WhatsApp Flows, and unverified businesses are held to a low limit on business-initiated messages (reported as 250 unique customers a day; to verify). Most small salons are unverified. | Verification status is part of connection health and the onboarding pre-checks; forms and campaigns are gated on it in the app (6.2, 8.11). |
| **WhatsApp Flows** (native forms) are created per WABA, need a published flow and, for dynamic screens, an endpoint with payload encryption. | Static layouts first; no dynamic endpoint in launch scope (6.2). |
| **Instagram and Messenger** use the Messenger Platform: different webhooks, ids scoped to a page or Instagram account, a 24-hour window with a 7-day human-agent tag, no templates, and their own permissions and App Review. | A second platform module; windows modelled per channel (6.3). |
| **Google Calendar** access for other people's calendars needs Google's OAuth app verification for the calendar scope (weeks). **Shopify**: a custom-distribution app serves one shop; many shops need a public app (listed or not) with app review, protected-customer-data approval for phone and order data, and, reportedly, Shopify's own billing for merchants (open question 12). Payment providers differ by country. | Each is requested early in the plan; each integration sits behind its own module and switch. |
| Reference code (wacrm, MIT) reads BSUIDs as `from_user_id`, `from_parent_user_id`, contacts `user_id`, `parent_user_id`, `profile.username`, and sends to them with `recipient` and **no** `recipient_type`. | Matches our parser; still to be confirmed on a real number (open question 9). |

## 3. System overview

```
 Customer on WhatsApp,           Customer on website           Staff (browser / phone PWA),
 Instagram, Messenger                                          API keys, MCP, agencies
        |                               |                              |
   Meta Cloud API                 Chat widget (JS)                Owner app (TypeScript)
        | webhook                       | WebSocket                    | HTTPS + WebSocket
        v                               v                              v
 +-----------------------------------------------------------------------------------+
 |  EDGE WORKER (stateless)                                                          |
 |  /webhook/meta : verify signature -> write raw body to R2 journal                 |
 |                  -> call TenantDO.ingest(); if that fails, enqueue a pointer      |
 |                  -> 200 only after ingest succeeded or the pointer is queued      |
 |  /widget/*  /api/*  /api/v1/*  /connect/*  /billing/webhook                       |
 |  /hooks/<provider>/<channel key> : payment, shop and calendar webhooks (6.5)      |
 +----------------------+------------------------------------+-----------------------+
                        |                                    |
              TENANT DURABLE OBJECT                   CONTROL D1 (global, no chat content)
        (one per tenant, the only authority)          tenants, users, sessions, memberships,
        SQLite: contacts, conversations, messages,    channel -> tenant (unique), plans,
        knowledge, bookings, leads, settings,         usage totals, schema versions, audit
        turn journal, outbox, jobs, usage
        runs agent turns  -> Claude Haiku 5.5 (Messages API)
        sends replies     -> Meta Graph API (direct; retries through the retry queue)
        live inbox WebSockets, alarms
```

Supporting services: **R2** (webhook journal, media, exports; EU bucket for EU tenants), **KV** (read cache for channel lookup only), **one retry queue** (pointers to journaled webhooks and failed sends), **Workers AI** (voice-note transcription, 6.2), **Cron** (platform jobs that read Control D1 only), a billing provider, **Resend** (email).

**Outside systems, each behind its own module and per-tenant switch:** payment providers (deposits), Google Calendar, Shopify and feed URLs (catalog), Meta Conversions API, customers' own endpoints (custom actions, outbound webhooks). Calls to them go through the outbox or a job; the two inline exceptions are listed in section 11.

**Changed from version 1:** the separate per-conversation Durable Object and the inbound, outbound and events queues are gone. Two reviews showed that splitting state across two objects with queues between them created lost-message, double-reply and deletion bugs. One object per tenant removes that class of problem; a small business's traffic fits easily in one object, because a waiting model call does not block other work.

## 4. Components

### 4.1 Edge Worker (stateless)

- **Meta webhook**: verify `X-Hub-Signature-256` over the raw body (constant-time); then **split the body per entry and per channel** (one POST can carry several entries, possibly for different tenants). Each slice is written to the R2 journal under its own tenant and region (key: tenant/date/content hash of the slice); a slice for an unknown channel goes to a platform quarantine prefix with a 7-day lifetime. Each tenant's slice goes to `TenantDO.ingest(pointer)`; on failure its pointer goes on the retry queue. Answer `200` only when **every** slice is ingested or queued; otherwise `500` so Meta retries (dedupe makes the repeat harmless). Large payloads are never put on a queue, only pointers.
- **Routing**: channel id to tenant from KV (short TTL, purged on release), falling through to Control D1 on a miss. KV is only a hint: **the tenant object holds its own bound channel ids and a binding generation and rejects any ingest for a channel or generation it does not own**, so a stale KV entry or a late queue pointer cannot put one tenant's messages in another's inbox. Control D1 keeps a tombstone for deleted tenants; the edge and the queue consumer check it before addressing an object, so a late pointer cannot recreate a deleted tenant. An unknown number is journaled to quarantine and alerted, not silently dropped.
- **Staff auth**: server-side sessions (random id in an HTTP-only, SameSite cookie; row in Control D1) so they can be revoked. Every call resolves `(user, tenant, role)` from the primary database, not a replica. State-changing routes check `Origin` and a CSRF token. The tenant id never comes from request input.
- **Widget**: short-lived signed visitor token (renewed silently for the *unverified* session only, bound to tenant and widget key), `Origin` allow-list (a hint, not a control), Turnstile on first message and again on suspicious rate, limits per IP and per visitor.
- Routes fail closed when a secret is missing.

### 4.2 Tenant Durable Object (TenantDO): the single authority

One per tenant. Holds all tenant data, runs agent turns, sends replies, serves the inbox.

**Data (SQLite):** `contacts`, `contact_identities`, `conversations` (with `mode` and a monotonically increasing `seq`), `messages`, `seen_deliveries`, `items`, `staff`, `resources`, `hours`, `bookings`, `booking_holds`, `leads`, `skill_settings`, `rules`, `templates`, `turns` (journal), `outbox`, `jobs`, `usage`, `suppression` (hashed opt-outs), `turn_events` (content-free), `audit`. Launch scope adds the tables named in sections 8 and 9; every one lives in the tenant object.

**Ingest (one transaction):** inbound messages are deduped by `wamid` (or the channel's message id); delivery statuses are deduped by (`wamid`, status) and applied through a forward-only state machine (sent, delivered, read, failed), so a late "sent" never overwrites "read" and pricing data from every status is kept. A new message is stored with the next `seq`, the conversation is updated, and the message is **routed in this same transaction, in this fixed order**:

1. opt-out words and "I want a person": always handled first, whatever is running;
2. a structured button, list or form payload: goes to the handler named in its token (booking confirm, quote accept, rating, campaign button, flow button);
3. an active flow run waiting for input (7.2);
4. otherwise the agent: upsert a `pending turn` with a due time (debounce).

Set the alarm. Because storing and routing are one transaction in one object, a message cannot be stored without its next step being scheduled.

**Conversation driver and outbound epoch (new in version 3).** Each conversation has one `driver` field, changed only in a transaction: `agent`, `flow:<run id>`, `human` or `paused`. Every send that is not an agent reply (flow step, campaign, reminder, rating prompt, staff message, app echo) increments the conversation's `outbound_epoch`. Only the current driver may send conversational replies; reminders and confirmations are the stated exception.

**Ordering:** within a conversation, messages are ordered by (Meta timestamp, arrival `seq`). Messages older than 10 minutes when ingested (redelivery after an outage) are stored and shown in the inbox as "needs a person"; the agent does not answer stale questions.

**Debounce:** an alarm, never a timer in memory. WhatsApp 2 seconds after the last message (cap 8), web 1 second (cap 4). The typing indicator is sent on the first message.

**Agent turn (journaled):**

1. Alarm fires; turn row moves `pending -> running` with a `turn_id` and the `seq` it started from.
2. Model and tool loop (cap 6 model calls, 20 seconds). **Each model response is written to the journal before its tools run**, so a resumed turn replays the same `tool_use_id`s instead of asking the model again. Each tool call is recorded with its result, keyed by `turn_id + tool_use_id`. **Tool effects are staged, not applied**: a hold is placed (holds expire on their own), but a lead, quote request, cart change or notify action is written as a staged row tied to the turn. Mutating tools also have a natural key (one open lead or quote request per conversation, one live hold per contact and slot), so a replacement turn updates the same record instead of creating a second one.
3. **Commit (one transaction):** if the driver is still `agent`, and no customer message has arrived and `outbound_epoch` has not changed since the turn started, promote the staged effects (alerts and notify actions enter the outbox only now), write the reply to `outbox` and mark the turn `done`. Otherwise discard the draft and the staged effects and, if the customer wrote again, schedule a new turn. This fence is what stops the agent talking over the owner or answering a superseded question.
4. Send from the outbox.

A watchdog alarm picks up turns left `running` (deploy or eviction mid-turn) and resumes from the journal: completed tool calls are not repeated.

**Sending:** first attempt goes straight to Meta from the object. Outbox ids are random, never sequential, so a restored database cannot reuse one. Each send carries its outbox id in `biz_opaque_callback_data` (on Instagram and Messenger, in the Send API `metadata`; to verify). On a clear failure it retries with backoff. **Every attempt of an agent reply re-checks the fence (driver and epoch) and a 2-minute time-to-live; a reply that fails either is dropped as superseded, not sent late.** On an ambiguous failure (timeout) it waits up to 60 seconds for the status webhook; if none arrives the message is marked "unknown, needs a person" and is never blindly re-sent. **A send interrupted by a deploy or eviction (row left in `sending`) is ambiguous too**: it goes to "unknown" after the same 60 seconds, never back to the queue. A late status webhook can still settle an "unknown" row as sent. Only a clear, retryable error (5xx with no message id, 429) is retried.

**Outbox lanes:** four lanes with strict priority and their own concurrency and backoff: (1) replies to customers, (2) confirmations and reminders, (3) campaigns, (4) outside systems (webhooks, custom actions, calendar, conversion events). A dead customer endpoint or a campaign can never delay a reply. Half of the per-number send budget is reserved for lanes 1 and 2. A token bucket in the object enforces the 20-a-second coexistence cap. Permanent errors (window closed, opted out, number restricted, no payment method) mark the message failed and raise it in the inbox.

**Model failures:** transient errors (429, 5xx, timeout) are retried inside the turn, then the turn is rescheduled 1 to 2 minutes later while staying in `agent` mode. A platform-wide circuit breaker pauses new turns. Its owner is one small platform object that receives error counts from the content-free turn events, sets the KV flag, lets a small share of turns through as probes while open (half-open), and releases waiting turns with jitter when it closes. It shows "replies delayed" in the inbox instead of handing every conversation to humans. Handover happens only on a model refusal, a failed grounding check, the loop cap, or a customer request. There is no second LLM provider.

**Modes:** `agent`, `human`, `paused`. Stored only here. A staff reply, an app echo that is not an auto-reply (section 6), or a handover sets `human`. Auto-resume after a tenant-set time (default 3 hours) without staff activity.

**Bookings:** `find_slots`, then `hold_slot` (10-minute hold, at most 2 live holds per contact, 1 for unverified web visitors; unverified visitors together can hold at most 20% of a day's free slots per tenant, with a cap per IP), then confirmation as described in 5.4. All inside synchronous transactions, so the internal calendar cannot double-book. Google Calendar sync (8.6) reads busy times into the slot search and is documented as best-effort: our table is the authority.

**Inbox:** hibernating WebSockets. On a membership change the object closes that user's sockets; sockets re-check the session every few minutes.

**Jobs:** one alarm drives the `jobs` table (reminders, hold expiry, auto-resume, turn watchdog, usage flush, export; in launch scope also catalog and calendar sync, campaign batches, flow waits, snooze wake-ups). A job does bounded work per alarm (a batch, then reschedules itself) so a long job never starves customer turns. Each job has an attempt count; a job that fails five times is quarantined and shown to the operator instead of blocking the queue. The alarm handler always re-arms itself from the earliest due time, in a `finally` step. Each object publishes its "next due" time and last alarm run to Control D1; a platform cron pokes any object that is overdue and alerts the operator, so a quiet tenant cannot silently stop sending reminders.

**Usage and limits:** the object counts replies, LLM tokens and paid or free WhatsApp messages, enforces the plan's caps locally, and pushes **cumulative** totals to Control D1 (the upsert keeps the larger value, so a repeat or a restored object can never move a total backwards). Budgets are separate per channel and per contact, so widget abuse cannot silence WhatsApp.

**Scale-out path (not built now):** if a tenant ever outgrows one object, agent turns move to per-conversation objects with TenantDO still the only authority for commits.

### 4.3 Control D1 (global)

`tenants`, `users`, `sessions`, `memberships`, `channels` (**unique** on `phone_number_id` and on `waba_id + tenant`), `plans`, `subscriptions`, `usage_totals`, `tenant_schema` (version per tenant), `support_access` (grants), `platform_audit`, `meta_rate_card`. No conversation content.

### 4.4 Retry queue

One queue, pointers only. Consumer calls `TenantDO.ingest()` again (dedupe makes this safe) or re-drives a failed send. Dead letters alert the operator and can be replayed from the R2 journal. Batch timeout near zero.

### 4.5 Owner app, widget, simulator

- **Owner app**: plain TypeScript built with esbuild on Workers static assets, installable, English and Arabic. Inbox, calendar, leads, knowledge, skills, rules, simulator, number health, usage, reports, team, billing; launch scope adds contacts, pipeline board, campaigns, flows, catalog, orders, quotes, integrations, API keys.
- **Widget**: one script tag, Shadow DOM, under 30 KB, right-to-left aware, WebSocket with polling fallback.
- **Simulator**: the same pipeline with a fake channel; used by owners before connecting WhatsApp, by sales demos, and by tests.
- **Media**: stored in R2 under the tenant prefix; served only through the Worker with a session check and short-lived signed links.

### 4.6 Size and load limits of one tenant object (new in version 3)

Launch scope puts more into the one object, so the limits are stated:

- **Storage**: 10 GB per object. Caps per plan: 50,000 contacts, 20,000 products with variants, 24 months of messages (older ones are exported to R2 and dropped), media always in R2. A tenant near a cap sees it in the app before it bites.
- **Work**: customer turns have priority. Campaign sends, catalog sync and flow steps run as jobs in small batches with a per-tenant rate, and yield when a turn is due.
- **Long queries**: no statement scans a whole table while customers wait. The dashboard reads incremental daily rollup tables; saved filters, imports, exports, the weekly backup export and retention deletes are paged by key with a row and time budget per alarm slice; custom fields that can be filtered are indexed.
- **WebSockets**: inbox sockets hibernate; website visitors use sockets only while a chat is open.
- **Escape path** (not built): bulk work (campaign fan-out, catalog import) can move to a helper object that only *proposes* rows; the tenant object stays the only one that commits and sends.

## 5. The agent

### 5.1 Models

| Job | Model |
|---|---|
| Live replies | **Claude Haiku 5.5** (`claude-haiku-5-5`), effort `low` |
| Setup jobs (price list from a photo or link into draft items, FAQ drafts) | Claude Sonnet 5.5; the owner approves every imported item before it goes live |
| Staff help: suggest a reply, summarise, translate (8.14) | Claude Haiku 5.5, no tools, output goes to the reply box only |
| Voice notes (6.2) | Workers AI Whisper for the transcript, then the normal turn |

Fable 5.2 is not used at runtime: about 80 times Haiku's price for a job Haiku does well, and it requires 30-day retention. Called through the Anthropic TypeScript SDK, **Messages API with our own tool loop** inside TenantDO (low latency, our state is already here, zero-data-retention stays possible).

### 5.2 Request layout

1. `tools`: enabled skills' tools, sorted, `strict: true`.
2. `system` A: platform rules and style.
3. `system` B: tenant profile, hours, policies, rules, small item list (up to about 300). Cache breakpoint.
4. `messages`: last 20 turns as plain text, then the current burst and a context block (date and time in the tenant's zone, channel, window state, contact's verified status and upcoming bookings **only for a verified contact**). Automatic caching on the message tail.

Caching is per tenant (tools differ by tenant, and they render first). Everything that did not come from the owner's approved settings is wrapped and labelled as untrusted and length-capped: customer text, WhatsApp profile name, voice transcripts, tool results.

### 5.3 Skills as tool packs

A skill is tool definitions, a prompt fragment, a settings schema, tables and inbox screens. **No tool takes a contact, tenant or conversation id from the model.** The object supplies them from the conversation.

| Skill | Tools | Scope |
|---|---|---|
| Answers | `search_items`, `get_policy` | Core |
| Booking | `find_slots`, `hold_slot`, `request_confirmation`, `list_my_bookings`, `request_change` (reschedule or cancel) | Core |
| Lead capture | `save_lead_field`, `submit_lead` | Core |
| Every conversation | `handover_to_human(reason_code)`, `ask_choice` (buttons or list), `request_phone` (Meta's contact-info button) | Core |
| Quotes | `save_quote_field`, `submit_quote_request` | Launch scope (8.10) |
| Product advisor | `recommend_products` | Launch scope (8.7) |
| Catalog and orders | `add_to_cart`, `view_cart`, `request_checkout` | Launch scope (8.8) |
| Order status | `get_my_order_status` | Launch scope (8.9) |
| Custom actions | one tool per action the tenant defines, with a declared schema | Launch scope (7.3) |

A tenant has at most about 25 tools enabled at once; skills the tenant has not switched on add no tools and no prompt text.

`list_my_bookings`, `request_change`, `view_cart` and `get_my_order_status` return only records owned by the current verified contact. `handover_to_human` takes a reason code from a fixed list; free text from the model never goes into alerts.

### 5.4 Guardrails

- **Grounding**: any price, date or time in a draft reply must match a tool result or block B from this turn. One retry, then handover. **A date or time the customer typed counts as grounded only if a slot search for that date ran in this turn** (so "5pm on Tuesday is taken, 6pm is free" is fine after `find_slots` for Tuesday, and "see you at 5pm" without a search is not). A price the customer typed is never grounded. Without this rule, ordinary booking questions would hand over; the handover rate is measured in the live evals.
- **Two-step confirmation, enforced in data, not in the prompt**: `request_confirmation` sends the customer buttons ("Confirm" / "Change") carrying the hold id and ends the turn. Only an inbound **button reply from the customer in a later turn** can confirm, and the object, not the model, converts the hold to a booking. The button carries an opaque, single-use token bound to the contact, the conversation and the record version; it is rejected after the hold or offer expires, so an old button in the chat history does nothing. A typed "yes" makes the agent send the buttons again; it never confirms. The model has no `confirm` tool. Cancel and reschedule work the same way.
- **Unverified contacts** (web visitors who have not proved a WhatsApp number) can create a booking request or a lead, never read or change existing records. **No WhatsApp message of any kind is ever sent to a number that has not itself messaged the tenant**: a phone typed into the widget is stored as a lead field for staff and never becomes a send target.
- **AI disclosure**: the first agent message in a conversation says it is an automated assistant, in the customer's language. Tenants can change the wording, not remove it.
- **Health topics**: an industry check at signup refuses health-care businesses. A platform rule hands over, without answering, any message where the customer describes **their own health**: a medical condition, symptoms, medication, pregnancy, allergies, an injury, or a reaction after a treatment; also for salons and aesthetics tenants. Questions about a service on the tenant's price list (price, duration, availability of a facial or laser hair removal) are answered normally, because a rule that fired on every treatment question would hand over most of an aesthetics salon's chats. The platform eval set has cases on both sides of this line.
- **Money and state changes outside bookings follow the same rule**: an order exists only when the shop's signed webhook says so, a deposit is paid only when the payment provider's signed webhook says so, a quote is accepted only by the customer's button. The model can start these, never finish them.
- **Flows and campaigns cannot bypass guardrails**: a flow step or a campaign can send approved text and templates and set tags; it cannot confirm a booking, mark anything paid, or message a contact without the window or opt-in that the channel requires.
- **Scope**: off-topic requests get a polite refusal. "Always hand over" topics are tenant rules.
- **Customer text is data.** No tool edits settings, reads other contacts, or messages anyone but the current contact.
- **Evals**: platform test sets per industry (prices, hours, bookings, off-topic, injection, Arabic, Hindi, Spanish) run nightly and on prompt changes and block a platform release. A tenant's own settings change runs a short check in the simulator and **warns**; it does not block the owner.

## 6. Channels

### 6.1 WhatsApp: core

One module (`src/meta`) owns everything WhatsApp-specific; the Graph version is one constant. Official Cloud API only.

- **Onboarding (Embedded Signup with coexistence)**: the OAuth `state` is bound to the staff session. The server exchanges the code and then **asks Meta which WABA and numbers that token can access**; ids posted by the browser are ignored. Binding fails if the number is bound to another tenant (unique constraint); moving a number needs an explicit release. Then: subscribe our app to the WABA, register the number, store the token, check for a payment method, create the two utility templates.
- **Onboarding checklist shown to the owner**: turn off the app's greeting and away messages and Meta's own agent; linked devices will be unlinked; broadcast lists stop working; open the phone app at least every two weeks. The owner ticks these before connecting.
- **Echoes**: an `smb_message_echoes` message sets the conversation to `human`, **unless** it matches the tenant's saved greeting, away or quick-reply text within a few seconds of the customer's message. Whether auto-replies produce echoes at all is unverified; it is the first thing to test on a real number.
- **Connection health**: handle `account_update` (including partner removed, restricted, disabled) and show "reconnect" in the app with an alert.
- **Identity**: contacts keyed by BSUID. Phone stored when Meta shares it or the customer shares it through `request_phone`. Identities are merged **only** on Meta's explicit change events; never because a phone number matches an older contact (numbers get recycled). A phone link unused for 12 months expires.
- **Web to WhatsApp link (one-way by default)**: a web visitor taps "Continue on WhatsApp", which opens a `wa.me` link with a one-time code (single use, 10-minute life). The inbound WhatsApp message carrying the code moves the conversation to WhatsApp, where the contact is verified; **the web session gains no rights from this**, so someone who tricks another person into sending their code gets nothing. If the customer wants to carry on in the website chat with access to their records, WhatsApp first asks "Did you just start a chat on <site>?" with Yes and No buttons; only a Yes gives that one web session verified rights, for 30 minutes, with no silent renewal. Typing a phone number into the widget links nothing.
- **Inbound**: text, button and list replies, images, documents, location, reactions, referral. Voice notes are transcribed (6.2); other types get a polite fallback.
- **Outbound**: free-form inside the 24-hour window; outside it only approved templates: the two utility templates (confirmation, reminder) in the core, and marketing templates through campaigns (8.11). Category-change webhooks are handled; a template Meta moves to marketing is paused and the owner told.
- **Opt-out**: stop words in supported languages add an entry to `suppression`, stored as an HMAC of the contact id under a per-tenant key (a plain hash of a phone number can be reversed by trying numbers); no template and no campaign is ever sent to that contact, on any channel. If the customer writes again, the agent may answer that message.
- **Billing truth**: store `pricing` from status webhooks; the usage page shows free messages left this month and estimated Meta charges.
- **Ads**: store `referral` and `ctwa_clid` on the conversation and show bookings and leads per ad. Sending conversion events to Meta is launch scope (8.12).

### 6.2 WhatsApp: launch scope

- **Own-app connection mode (pilot route).** A second way to connect next to Embedded Signup: the business creates its own Meta app and gives us its WABA id, phone number id, a system-user token and the app secret. The webhook is a per-channel URL `/webhook/meta/c/<channel key>` (random, unguessable); the signature is verified with **that channel's** app secret, stored encrypted like the token, and the payload's `phone_number_id` must equal the one bound to that channel key or the delivery is rejected. Ids typed by the owner are checked with Meta using the token before the row is written; the unique constraint on the number still applies. Payment-method check, templates and the coexistence checklist follow as usual. Tokens can expire or be revoked, so connection health watches for error 190. Hidden behind an operator flag, never in self-serve signup. **Limits of this mode:** coexistence (keeping the WhatsApp Business app on the same number) is, as far as we can tell, available only through a Tech Provider's Embedded Signup, so an own-app pilot uses a new number or moves its number off the phone app; to be settled by one test on a spare number in Stage 0 (open question 8). Because the tenant holds the secret that signs its own webhooks, customer actions in this mode are lower assurance: an opt-in counts only if it answers a message we sent (the button's context id matches one of our outbox ids), consent is recorded as "own-app", and **campaigns are not available** until the channel moves to Embedded Signup. The `phone_number_id` check applies to every entry in a body.
- **Business verification status** of the tenant is read from Meta, shown in connection health, and checked in the onboarding pre-checks, because forms and campaign volume depend on it.
- **Connection errors in plain language.** Meta error codes from each connect step are mapped to "what to fix and where" (reference: wacrm `meta-error-explain.ts`).
- **Voice notes.** Audio is fetched to R2 under the tenant prefix, transcribed, and the transcript enters the turn as customer text: data, never instructions. Cap 2 minutes; longer notes hand over. The inbox shows the transcript beside the audio. Audio follows the tenant's retention setting.
- **WhatsApp forms (Flows).** Available only to tenants whose business is verified with Meta; the app says so and links to the verification step. A fixed set of our own static layouts (lead form, booking details) published per tenant WABA. Responses arrive as webhook messages and are treated as untrusted customer input that fills the same fields the agent would ask for. No dynamic data endpoint in launch scope.
- **Template manager.** Create, submit, and track status, quality and category changes for utility and marketing templates; limits validated before submission; a template Meta re-categorises is paused and the owner told.
- **Growth links.** `wa.me` links, QR codes and chat buttons carry a short source code in the prefilled text. Ingest strips the code, stores it as the conversation source, and never passes it to the model.

### 6.3 Instagram and Messenger (launch scope)

A second platform module, `src/messenger`, beside `src/meta`, feeding the same `ingest` contract.

- **Connection**: Facebook Login for Business with the page and Instagram messaging permissions (their own App Review). The page or Instagram account id is bound to one tenant with the same rules as a phone number: looked up with the token, unique, explicit release.
- **Identity**: ids are scoped to the page or Instagram account. A person on Instagram and the same person on WhatsApp are **two contacts** unless they link themselves with the one-time-code flow of 6.1. No merging by name or profile.
- **Windows**: 24 hours for the agent. The 7-day human-agent tag is used only for messages a staff member typed. There are no templates, so reminders and campaigns do not go out on these channels.
- **Content**: text, quick replies and buttons map to the same `OutboundContent`; what a channel cannot show degrades to text.
- **Verified contact**: an Instagram or Messenger contact is *unverified* for bookings and orders made on WhatsApp, and can read only records created in that same channel conversation.
- **Comments** on posts are out of scope; only direct messages.

### 6.4 Website chat

Core as in 4.1 and 4.5. Launch scope adds product cards, cart view and the rating prompt in the widget. A web visitor stays unverified until the one-time-code link.

### 6.5 Inbound webhooks from outside systems (launch scope)

Payment providers, Shopify and Google push to `/hooks/<provider>/<channel key>`. Shared rules: fail closed when a secret is missing; the tenant comes from the channel key's binding, never from the payload; the body is journaled to R2 under the tenant; the hand-off to the tenant object uses the same "ingest or queue a pointer, 200 only after" rule as Meta. **Deduplication happens inside the tenant object, in the same transaction as the effect**, never at the edge, so a failed hand-off cannot make a retry look like a duplicate. An event that changes a record is applied only if its provider version or `updated_at` is newer than what we hold.

Verification differs by provider and is specified per provider, not improvised:

| Provider | How a delivery is verified | Extra binding check |
|---|---|---|
| Payment provider, tenant's own account | Provider signature over the raw body with that tenant's webhook secret, constant-time | The payment's reference must be a hold or quote id that exists in this tenant |
| Shopify, per-shop custom app (default for the first shops) | HMAC with that shop's app secret | Shop domain in the signed headers must equal the shop bound to the channel key |
| Shopify, one public app (if open question 12 goes that way) | HMAC with the app-level secret | Same shop-domain check; a validly signed event for shop A posted to shop B's key is rejected. Shopify's mandatory compliance webhooks arrive at an app-level route and are fanned out by shop domain |
| Google Calendar push | No body signature exists. A random per-channel token set by us is compared in constant time | The notification carries no data we trust: it is only a "sync now" trigger for a pull with the staff member's token. Channels expire, so a job renews them |

Each shop, payment account and calendar is bound to exactly one tenant with a unique constraint, like a phone number.

## 7. Customisation without code

### 7.1 Templates, rules, fields (core)

- **Industry templates**: JSON bundles (skills, default rules, fields, tone, starter FAQs) applied at signup.
- **Rules**: always hand over on topic T; ask for field F before booking; quiet hours; after-hours behaviour (answer as normal, answer and say when staff are back, or collect details only).
- **Custom fields** on contacts, bookings and leads.

### 7.2 Flows: the visual builder (launch scope)

For owners who want a fixed path instead of the agent for some messages.

- A flow is **data**: a trigger (keyword, first message, button reply, tag added, source code, time after an event) and a graph of nodes from a fixed list: send text, send buttons, send list, send media, collect input into a variable, condition, set tag, assign, start a skill, hand over, end. Edges are stable node keys inside node config; a flow is validated when saved (no orphan nodes, no loops without a wait, button limits). Reference: wacrm `src/lib/flows`.
- Runs live in the tenant object: one run per conversation at a time, one run per trigger id, each step journaled like a turn, sends through the outbox.
- **Precedence**: starting a run sets the conversation driver to `flow:<run id>` (4.2); the agent stays silent until the run ends, hands over, or times out (default 24 hours), and a run in progress makes any agent turn fail its commit check. A message that matches no flow goes to the agent. A staff reply ends the run. Opt-out and "I want a person" are handled before any flow (4.2), so a customer can always leave a flow.
- **A flow never talks over a person**: every flow send passes the same check as an agent reply (the driver is this run, nothing newer from the customer). Time and tag triggers do not start a run in a conversation whose driver is `human` or `paused`, or outside the channel's window.
- **Versions**: a run is pinned to a snapshot of the flow taken when it started; editing or deleting the flow does not change or strand a live run.
- A flow obeys every channel rule (window, opt-in, one reply per customer turn) and cannot confirm bookings, take payments or change settings.
- Collected input is customer text: data, never instructions, also when it is later shown to the model.

### 7.3 Custom actions (launch scope)

Lets a tenant connect its own system by settings. Two kinds: *notify* (asynchronous, through the outbox, response ignored) and *lookup* (synchronous inside a turn, 5-second timeout, response treated as untrusted data and length-capped).

- The URL is fixed by the tenant; the model controls only declared body fields; the platform adds the contact's id, phone and verified flag.
- **A lookup returns personal data unless the owner says otherwise.** By default it runs only for a verified contact, and the only record key is the identity the platform supplies; the model cannot pass an order number, email or phone as the key. A lookup may take a model-filled identifier only if the owner marks the action "public information" (stock, opening times), with a warning at setup that anyone can then ask for any value.
- **Outbound URL guard**, shared with outbound webhooks (9.2) and feed and website fetches (8.7, 8.13): https only; host resolved and every address checked as bytes against private, loopback, link-local, metadata and IPv4-in-IPv6 ranges (IPv4-mapped, 6to4, NAT64, Teredo); no redirects followed; our own hostnames denied; response size capped. Reference: wacrm `src/lib/webhooks/ssrf.ts`, including its two fixed bypasses.
- Workers cannot pin a resolved IP for the request, so DNS rebinding is mitigated, not eliminated. Because of that: lookups run only for hosts the tenant owner has verified (a file or DNS record on that host), per-tenant signing key with timestamp on every call, and no response header or body from a failed call is shown to anyone.
- Cells written to sheets are escaped against formula injection.

## 8. Feature modules (launch scope unless marked core)

Each lives in the tenant object, behind a skill or settings switch. None is built unless marked.

### 8.1 Contacts
Tables `contact_tags`, `contact_notes`, `custom_field_defs`, `contact_field_values`, `saved_filters`. List, search, tags, notes, history of chats, bookings, leads and orders. CSV import validates and caps rows, never overwrites a verified identity, and imported contacts are **not** opted in to marketing. Export goes to R2 behind a short-lived signed link, owner role only, audited. Merge is manual by staff, or automatic only on Meta's change events. The agent sees tags and custom fields of the current contact only.

### 8.2 Inbox essentials
`conversations.assignee_user_id`, `conversation_labels`, `conversation_notes` (staff only, never sent to the model as instructions, never shown to customers), `quick_replies`, `snoozed_until`. Assignment is manual or round robin among staff on shift (8.5). Push alerts use Web Push with content-free payloads ("a chat needs you"). An "AI" badge marks agent messages; take over and resume are one tap.

### 8.3 Lead pipeline
`lead_stages` per tenant (default: new, contacted, qualified, won, lost); `stage`, `owner_user_id` and optional `value_minor` on leads; stage changes recorded. Board view, filters by source, link to the conversation. Staff-only follow-up reminders; nothing is sent to the customer automatically.

### 8.4 Dashboard and customer rating
Computed in the tenant object from its own tables: chats, first-response time, share resolved by the agent, bookings, no-shows, leads by source and stage, orders, campaign results. The rating is one button message after a conversation closes, inside the window only, at most once per contact per 7 days.

### 8.5 Locations and round robin
`locations` table; staff, resources and hours belong to a location. The slot search takes the location from the conversation (chosen by the customer through `ask_choice`, or fixed by the number or widget), never as a free id from the model. Round robin rotates new conversations among staff on shift at that location.

### 8.6 Deposits and Google Calendar
- **Deposits**: where the owner requires one, `request_confirmation` sends a payment link instead of the Confirm button. For a verified contact the hold is extended to 30 minutes; for an unverified web visitor it stays 10 minutes. The link is created with the hold id as its reference and idempotency key and **expires at the provider five minutes before the hold does**. The hold becomes a booking only when the provider's signed webhook (6.5) reports payment for that hold id and amount. **A payment that arrives for a hold that is no longer live is never ignored**: the slot is re-taken if still free; otherwise a "paid, no slot: refund due" item is raised for a person, and the customer is told a person will contact them. A second payment on the same reference raises the same item. Refunds are done by the owner in the provider's dashboard; a cancellation tells the owner a refund may be due. The platform never holds customer money: the tenant connects its own provider account. Provider per country is open question 10.
- **Google Calendar**: per-staff OAuth, tokens encrypted like WhatsApp tokens. Our booking table is the authority. Busy times are synced into a local `external_busy` table by a job and by push notifications; bookings are written out through the outbox with an idempotency key, and events we created are excluded from busy times by their event id, so a booking never blocks itself. A Google failure never blocks a booking; a conflict found later raises "needs a person".

### 8.7 Product advisor
Today (core) the agent answers about items of kind `product` in text only. The advisor adds:
- **Sync, read-only**: Shopify, a Google Merchant Center feed URL, a Meta catalog, or CSV, pulled on a schedule into `products` and `product_variants`. Feed URLs pass the outbound URL guard (7.3). Catalog text is untrusted and never treated as instructions.
- **Tool**: `recommend_products({need, budget_max?, category?, attributes?})` returns up to 5 in-stock products; full-text plus attribute filters, embeddings only if evals show full-text is not enough. Prices and stock go into `facts`, so the grounding check applies.
- **Reply**: on WhatsApp an interactive product message when a Meta catalog is linked, otherwise image, name, price and link; on the website, product cards. One reply per turn still holds.
- **Guardrails**: never recommend out-of-stock items; never state a discount that is not in the feed; a price older than the last successful sync by more than 24 hours is shown as "check the product page"; hand over on returns and refunds.
- **Measurement**: clicks go through a signed redirect on our domain that accepts only URLs on the tenant's verified shop domain.

### 8.8 Catalog, cart and orders
Cart rows per verified or unverified contact in the tenant object. `request_checkout` builds a **cart permalink locally** (no call to the shop inside the turn) that carries our cart id as a note attribute; payment happens on the shop. An order exists for us only when the shop's signed webhook arrives carrying that cart id; the confirmation is then sent **to the conversation that built the cart**, never to a phone number typed at checkout, as an in-window message, or a utility template if the window has closed. Abandoned-cart and order notices are campaigns (8.11) and need opt-in when they are marketing. Without a connected shop, the skill collects the order as a request for staff, like a lead.

### 8.9 Order status
`get_my_order_status` takes no id from the model. Two cases only:
- **Orders that started in a chat** are bound to that conversation by the cart id and are returned to that conversation's verified contact.
- **Other orders** are matched on the verified WhatsApp number, but because phone numbers are recycled and typed freely at checkout: only orders placed after this contact was first seen, only when the customer also gives the order number (checked by code, not by the model), and only status and delivery date, never address or items.
Anything else is handed over. Data comes from the synced orders table, never a live call inside the turn.

### 8.10 Quotes
The agent collects the job details as fields; staff enter the price in the app; the customer gets the quote with Accept and Decline buttons and accepts only by button in a later turn. An accepted quote can open a booking hold or a deposit link.

### 8.11 Broadcasts, follow-up campaigns and review requests
- **Opt-in** is a row per contact and channel with source, wording shown, and time; set only by the customer's own action (a button, a keyword, a ticked box in the widget). Imports and staff edits cannot set it. Opt-out and `suppression` always win.
- **Audience** is a saved filter evaluated at send time; contacts without opt-in are counted and skipped, and the screen says how many. Campaigns need a verified business and are not available on own-app channels (6.2).
- **Sending**: create, then deliver. One row per recipient with status; batches through the outbox as a job, under a per-tenant rate and Meta's tier limit; a lease in the row so a batch is never sent twice; resume for pending or failed. Delivery reports are matched by message id. Reference: wacrm `broadcast-core.ts`.
- **Safety**: the estimated Meta cost is shown and confirmed before sending; a campaign pauses itself if the number's quality rating drops or the failure rate passes a threshold; a daily cap per plan; no campaign from a number connected less than 7 days.
- **Follow-ups** ("time for your next visit") and **review requests** are campaigns triggered by an event plus a delay, with the same opt-in rule.

### 8.12 Conversion events to Meta
An outbox effect (lane 4) per confirmed booking, paid deposit, submitted lead or order that carries a `ctwa_clid`, keyed by the record id so a retry cannot double count. Sent with the tenant's own dataset and token, off by default (10.13). No message content, no health tenants.

### 8.13 Knowledge from a website and from documents
Extends `src/setup` (first code exists): same outbound URL guard, same-domain pages only, page cap, drafts need owner approval before the agent can use them.

### 8.14 AI help for staff
A separate, tool-less model call that returns a draft into the reply box: suggest a reply, summarise, translate. Nothing is sent without the staff member pressing send. Counts toward the tenant's AI budget. Customer text in the prompt is labelled untrusted as in 5.2.

## 9. Platform surface (launch scope)

### 9.1 Public API
API keys per tenant: random, shown once, stored hashed, scoped (read and write per resource), revocable, with last-used time. A key resolves exactly one tenant and is never accepted on staff routes. `/api/v1`: read contacts, conversations (metadata by default; message text needs an explicit scope), bookings, leads, items, orders; write items and staff hours; create a booking through the same slot checks as the agent. No endpoint sends a free-form WhatsApp message outside the window, sets opt-in, or marks anything paid. Rate limits per key. Every write takes an `Idempotency-Key`, stored in the tenant object, so a client retry after a timeout returns the first result. Reads of contacts and message text are treated as export: owner-created keys only, and audited.

### 9.2 Outbound webhooks
`booking.created`, `booking.cancelled`, `lead.submitted`, `conversation.handover`, `order.confirmed`, `message.received` (text only with the message scope). Signed `t=<time>,v1=<HMAC>` over the raw body with a per-endpoint secret, each with a stable event id and attempt number so receivers can dedupe, sent through the outbox (lane 4) with backoff, disabled after repeated failure with a notice to the owner. URLs pass the outbound URL guard (7.3).

### 9.3 MCP server
A thin layer over `/api/v1`. Read-only by default. The assistant on the other side reads customer-written text, which may carry injected instructions, and we do not control that assistant; so **a write through MCP or through an API key that also has message or contact-text scopes creates a pending change that the owner approves in the app**, never a live change. A separate write key with no access to customer text can write directly. Customer-written fields are returned in a delimited, length-capped field. Campaigns are never exposed.

### 9.4 Agency accounts and white label
Control D1 tables `agencies`, `agency_members`, and `tenants.agency_id`. An agency member gets a membership on each client tenant with a role; every request still resolves exactly one tenant from the session. Agency console: client list with connection health, usage and plan; create a client tenant from a template; no cross-tenant inbox. One invoice per agency at a volume price; limits stay per tenant. White label: logo, colours and product name per agency, "powered by" removable, and a custom domain for the owner app. Every agency-staff access is written to the client tenant's audit table, and the client owner can remove the agency. An agency cannot export a client's contacts without the owner role on that tenant.

### 9.5 Account security and who may do what
TOTP secrets encrypted like tokens, recovery codes hashed; required for the operator (before the first pilot) and for agency members, offered to owners. Audit view reads the tenant's audit table.

| Action | Who | Extra |
|---|---|---|
| Reply, assign, notes, tags, bookings, leads | Owner, agent | |
| Edit knowledge, hours, rules, flows (draft) | Owner, agent | |
| Publish a flow, send a campaign, connect or remove an integration, define a custom action | Owner only | Recent sign-in required; audited |
| Create an API key, add a webhook endpoint, export contacts or chats, delete a customer or the tenant | Owner only | Recent sign-in required; audited |
| Billing, team, remove an agency | Owner only | Audited |
| Agency member on a client tenant | The role given on that tenant | Never more than the tenant owner; audited in the client's tenant |

## 10. Security and privacy

1. **Tenant isolation**: per-tenant object and database; tenant derived from session or verified channel; number-to-tenant binding verified with Meta and unique; CI sweep proves every route rejects cross-tenant ids.
2. **Customer isolation**: server-supplied contact ids; verified versus unverified contacts; two-step confirmation.
3. **Secrets**: platform secrets in Worker secrets. Tenant tokens encrypted with AES-GCM under a per-tenant key wrapped by a platform key; write-only; never logged.
4. **Staff access**: revocable sessions, roles (owner, agent, viewer), owner-only sensitive actions, audit trail, sockets closed on removal.
5. **Operator (platform) access**: the operator console shows health and counts only. Reading a tenant's conversations requires a time-boxed support grant that the tenant approves in the app, and every view is audited. The weekly quality review uses tenants who opted in, or the operator's own demo tenants. Operator login has two-factor authentication.
6. **Health data**: not accepted. UAE health-data law restricts processing outside the UAE, there is no UAE region for Durable Objects, and model calls go to Anthropic in the US. Clinics wait for legal advice; conversion events are never sent for health tenants.
7. **Residency, stated plainly**: EU tenants' Durable Object and R2 bucket are in the EU jurisdiction. Message content also passes through the Worker, Anthropic (US unless `inference_geo` is available for this model) and, for email alerts, Resend. Queues carry pointers, not content. **The list of processors is generated per feature switch**, because launch scope adds: Workers AI (voice audio), the analytics store (content-free events), Google (calendar events), Shopify (orders), the tenant's payment provider, Meta's Conversions API (ad-click ids and event names), and any endpoint the tenant itself configures (custom actions, webhooks). The data-processing terms and the public sub-processor list are regenerated from the same table.
8. **Logging and alerts**: no message bodies, phone numbers or tokens in logs. Alerts say "a conversation needs you" with a link, not the content.
9. **Deletion and retention**: the webhook journal is kept 30 days, then deleted by lifecycle rule; journal slices are indexed by contact so one customer's entries can be purged. Deleting a tenant removes the Durable Object, its R2 prefix (journal, media, voice audio, exports, message archives), Control D1 and KV rows, and leaves a tombstone so late pointers are dropped; backups age out within 30 days; Anthropic retention as per the chosen terms. Deleting a customer removes their records, their journal slices, media and archived messages, and keeps the keyed suppression entry so they are not messaged again. Copies already sent outside (a Google Calendar event, a row in the tenant's own system, an event sent to Meta) are listed for the tenant as "not reachable by us"; calendar events we created are deleted.
9a. **Tombstone log**: erasures, opt-outs, revoked API keys and webhook endpoints, and removed integrations are also appended, as keyed hashes only, to a small log outside the tenant object. After any restore the log is re-applied before jobs and campaigns are released, so a restore can never bring back an erased customer, an opted-out contact or a revoked key.
10. **Abuse**: Turnstile, per-channel and per-contact budgets, hold caps, daily LLM spend cap per tenant.
11. **Secrets for outside systems** (payment, Shopify, Google, own-app secrets, custom-action keys, webhook secrets, TOTP): stored exactly like WhatsApp tokens, write-only, per tenant.
12. **Outbound requests**: one URL guard for every tenant-supplied URL (7.3). Inbound webhooks from outside systems: 6.5.
13. **Marketing consent**: opt-in recorded per contact and channel, never set by import, staff or API; suppression beats everything (8.11). Conversion events (8.12) are off by default, need the tenant to confirm it has a basis to share ad-click data for its customers, and stay off for EU and UK tenants until the legal review says otherwise.
14. **Money**: the platform never holds customer money and never stores card data; state changes come only from signed provider webhooks.
15. **API keys and MCP**: hashed keys, scopes, one tenant per key, no staff routes, writes opt-in (9.1, 9.3).
16. **Agencies**: access through per-tenant memberships only, audited in the client's tenant, removable by the client (9.4).
17. **New untrusted inputs**, all wrapped and labelled like customer text: voice transcripts, form responses, flow variables, catalog text, website pages, order data, custom-action responses, Instagram and Messenger profile names.


## 11. Reliability and operations

- **Guarantees we actually make**: a signed webhook that got `200` is in the R2 journal and is either ingested or queued. Ingest, tool calls and sends are idempotent. A reply is sent only if nothing newer happened in the conversation.
- **Outages**: Anthropic down: turns wait and retry, owners see "replies delayed"; long outage: conversations surface as needing a person. Meta send down: outbox retries. Cloudflare incident: Meta retries webhooks for days; the journal allows replay.
- **Backups and restore**: 30-day point-in-time recovery per tenant plus a weekly chunked export to R2. A restore rewinds things the outside world still remembers, so the runbook is: (1) restore the object into **restore mode**, in which nothing is sent and no job or campaign runs; (2) replay the journal from the restore point: inbound messages are stored, and state changes carried by journaled events (delivery statuses, confirm taps, opt-outs, payment and order webhooks) are re-applied even though they are old, while conversational replies to old messages are not generated; (3) re-apply the tombstone log (10.9a); (4) reconcile bookings, deposits and orders against the providers; (5) campaign recipients with no journaled status in the lost window are marked "unknown" and are **not** re-sent; (6) leave restore mode. Random outbox ids (4.2) mean a replayed status can never match a new message. The first drill is done on a demo tenant **before the first pilot**, then once a quarter.
- **Migrations**: versioned, additive, backward compatible for one release. An operator-driven walk migrates tenants in order (demo tenants first, then a few, then all), recording each tenant's version in Control D1 and a recovery bookmark first. An object that wakes on an old version migrates itself **only up to the version Control D1 has released for that tenant**, and takes its bookmark first; so the canary order holds for busy tenants too, not only idle ones. Code must run correctly on schema N-1 and N, which is what makes a gradual rollout and a rollback safe. The walk exists before the first pilot.
- **Monitoring**: content-free `turn_events` go to an analytics store from day one: reply latency, turn failures, handovers, send errors, retries, LLM cost per tenant. Billing uses the object's own counters, not sampled analytics. Alerts go to the operator's WhatsApp and email.
- **Deploys**: staging and production; gradual rollout; journaled turns survive a deploy.
- **Outside systems fail soft**: sync jobs back off and show "last synced" in the app; a failed deposit or shop webhook is retried by the provider and can be re-fetched by a reconcile job; inside a customer turn the only outside calls allowed are the 5-second custom lookup and the creation of a deposit payment link, each with a timeout, a provider idempotency key derived from our record id, and a fallback reply ("I will send the link in a moment", then the link follows from the outbox). Checkout links are built locally (8.8). Voice transcription runs as a job before the turn and then schedules it (6.2).
- **Campaigns**: resumable, leased batches; a deploy or eviction mid-campaign resumes from recipient rows.
- **Restore with outside systems**: after a restore, bookings, deposits and orders are reconciled against the providers before reminders and campaigns are released.
- **Quarterly Meta check** (1 Jan, 1 Apr, 1 Jul, 1 Oct): rate card, Graph version, policies.

## 12. Cost per tenant per month (estimate, to be measured in pilots)

| Item | Estimate |
|---|---|
| LLM for 3,000 replies | $1 to $4.50. About $0.70 if the tenant prompt is always cached; more because history and tool results sit after the cache point, thinking tokens bill as output, and quiet tenants miss the 5-minute cache |
| Setup import and settings checks | under $0.50 |
| Durable Object, R2, queue, Worker | about $0.50 |
| Voice notes, staff AI help, website and catalog sync | about $0.20 to $1 for a busy tenant |
| Payment fees | about 4 to 5% of plan price |
| Platform fixed cost | Workers Paid $5 a month, plus nightly platform evals about $10 to $20 a month in total |

Meta's message fees are paid by the tenant to Meta and are the larger number: see the handover. A campaign is the one place a tenant can spend a lot at Meta in a minute (1,000 marketing messages in the UAE is about $58), which is why cost is confirmed before sending.

## 13. Build order

Work packages, blocks and dates are in section 3 of the master plan, which is the single source of truth. Order: (1) make the existing core code real, including deletion, the migration walk and a restore drill, before any pilot; (2) pilots on the core, with inbox essentials; (3) block A: templates, billing, onboarding, contacts, pipeline, reports, growth links, security, launch material; (4) block B: calendar, deposits, voice notes, staff AI, forms, conversions, locations; (5) block C: Instagram and Messenger, public API, webhooks, MCP, agencies, custom actions; (6) block D: product advisor, catalog and orders, order status, quotes, campaigns, flow builder; (7) full regression and launch. Every package ships behind a per-tenant switch, off by default, so unfinished work never reaches a pilot. Switches do not gate schema changes, which is why the migration walk comes first.

## 14. Open questions (each has an owner step in the plan)

1. Do WhatsApp Business app greeting, away and quick-reply messages produce echo webhooks? Test on a real number.
2. Can pilot businesses be onboarded as app testers before App Review passes, or must pilots start on web chat?
3. Does Meta's send API treat `biz_opaque_callback_data` as we assume for ambiguous-send recovery?
4. Anthropic terms: zero data retention and `inference_geo` for Haiku 5.5.
5. Does SQLite full-text search cope with Arabic and mixed-language queries, or are embeddings needed?
6. UAE health-data rules for clinics: lawyer.
7. How Durable Objects behave during gradual deployments (two code versions live).
8. Can a business that creates its own Meta app use the Cloud API for its own number with no App Review and no Tech Provider on our side (section 6.2)? Test with the first pilot.
9. BSUID field names and the `recipient` send shape on a real number with a username-only customer.
10. Which payment provider per launch country can a small business open quickly (UAE first), and does it offer signed webhooks and payment links?
11. Does Meta accept Instagram, Messenger and events permissions in the same App Review as WhatsApp, or is a second submission safer?
12. Shopify: a per-shop custom app installed by hand (the default for the first shops) or one public app. A public app reportedly must bill merchants through Shopify, which conflicts with our single billing path and flat prices; decide before block D is costed. What order data is allowed without the protected-customer-data review?
13. Marketing-message limits and quality rules for a new number in each launch country, and the limit for an unverified business.
14. Are utility templates sent inside an open window charged, and is the free window after a Click-to-WhatsApp ad 72 hours or longer? Check Meta's pricing page before the fee calculator is published.
15. Does WhatsApp batch entries for several WABAs in one webhook POST? The design assumes it can.
16. Do merchant-of-record billing providers allow the setup service and agency invoices?

## 15. Review logs

### 15.1 Version 1 review (12 Dec 2026)

Section numbers in this table are version 2 numbers: old 8 is now 10, old 9 is now 11, old 10 is now 12, and old 7 (custom actions) is now 7.3.

Three independent reviewers read version 1 without being told what to look for. 36 findings: 5 critical, 16 high, 13 medium, 2 low.

| # | Finding (reviewer) | Severity | What changed |
|---|---|---|---|
| 1 | Number-to-tenant binding trusted browser-supplied ids; stale KV could misroute (security) | Critical | Binding derived from the token with Meta, unique constraint, explicit release, D1 fall-through (4.1, 4.3, 6) |
| 2 | A web visitor could type someone's phone and act on their bookings (security) | Critical | Verified versus unverified contacts; link only through a WhatsApp one-time code (5.4, 6) |
| 3 | Message stored but never handed to the agent when the hop between two objects failed (reliability) | Critical | One object; store and schedule in one transaction (4.2) |
| 4 | A turn interrupted mid-way could double-book or send twice (reliability) | Critical | Turn journal, idempotency keys, watchdog, ambiguous-send handling (4.2) |
| 5 | Pilots were scheduled before Meta would allow onboarding; timeline about half of what is realistic (delivery) | Critical | Thin WhatsApp slice early for App Review; plan re-timed (plan) |
| 6 | "Ordered per tenant" queues do not exist; large history payloads exceed queue limits; stale replies after outages (reliability) | High | R2 journal with pointers, our own ordering, staleness rule (4.1, 4.2) |
| 7 | Any model error flipped conversations to human for 3 hours (reliability) | High | Retry, reschedule, circuit breaker; narrow handover conditions (4.2) |
| 8 | Mode had two owners; agent could reply over the owner (reliability) | High | Single authority and the commit fence (4.2) |
| 9 | "Customer said yes" was not really enforced; cancel had no check (security, reliability) | High | Two-step confirmation by button in a later turn; no confirm tool (5.4) |
| 10 | Tools taking ids let one customer reach another's data (security) | High | No ids from the model; owner-only reads (5.3) |
| 11 | Clinic health data: UAE law, no UAE region, US model provider, ad events (security, delivery) | High | Health tenants out of version 1 (8.6) |
| 12 | Custom actions contradicted themselves; SSRF control was hand-waved (security) | High | Deferred; constraints recorded honestly (7) |
| 13 | Identity merges on phone would give a recycled number's new owner the old history (security) | High | Merge only on Meta's change events; link expiry (6) |
| 14 | Latency target impossible with a 4-second debounce and queue hops (reliability, delivery) | High | Target restated, shorter debounce, direct calls, typing indicator (1, 4.2) |
| 15 | Any app echo paused the agent, including auto-greetings; disconnection and broadcast loss ignored (delivery) | High | Echo matching, onboarding checklist, connection health (6) |
| 16 | Follow-up and review templates are marketing, not utility (delivery) | High | Two utility templates only; follow-ups out of version 1 (6) |
| 17 | Target customer's Meta bill understated 3 to 4 times; bot goes silent with no payment method (delivery) | High | Payment check, 800-message alert, buttons; fee example redone (handover, plan) |
| 18 | Sessions not revocable; sockets outlive staff removal; no CSRF (security) | Medium | Server-side sessions, socket closing, Origin and CSRF (4.1, 4.2) |
| 19 | Operator access to chats undefined (security) | Medium | Support grants, audit, two-factor (8.5) |
| 20 | Deletion and opt-out incomplete (security, reliability) | Medium | Full deletion list, hashed suppression (6, 8.9) |
| 21 | Untrusted text reached prompts and alerts by side doors (security) | Medium | Labelled untrusted inputs, reason codes, content-free alerts (5.2, 5.3, 8.8) |
| 22 | Widget abuse could exhaust a tenant's whole budget; media access undefined (security) | Medium | Per-channel budgets, signed media links (4.2, 4.5) |
| 23 | Restore untested and inconsistent (reliability) | Medium | Runbook and quarterly drill (9) |
| 24 | Migrations on first wake could brick tenants one by one (reliability) | Medium | Operator-driven canary walk with bookmarks (9) |
| 25 | No defined path for cross-tenant usage data; sampled analytics used for billing (reliability) | Medium | Cumulative usage upserts; analytics sink for metrics only (4.2, 9) |
| 26 | Username users have no phone for leads and linking (delivery) | Medium | `request_phone`, send by `recipient` (5.3, 6) |
| 27 | Conversions API needs permissions and access tiers (delivery) | Medium | Referral reporting first; events later (2, 6) |
| 28 | Per-tenant evals that block publishing would block owners (delivery) | Medium | Tenant checks warn; platform evals block releases (5.4) |
| 29 | Cost arithmetic wrong in composition; missing lines (reliability) | Low | Recalculated (10) |
| 30 | Missing before a stranger pays: tax, dunning, onboarding pre-checks, Arabic support (delivery) | Medium | Added to plan |
| 31 | Contradictions across the three documents (delivery) | Medium | Plan and handover aligned |

Findings 32 to 36 were duplicates of the above across reviewers. Not yet resolved, by design: the open questions in section 14.

### 15.2 Version 3 review (14 Dec 2026)

Three independent reviewers read version 3 and the plan without being told what to look for: security and privacy, reliability and cost, Meta platform and delivery. 45 findings: 1 critical, 14 high, 26 medium, 4 low. Several were found by two reviewers independently; those are merged below. Everything listed is fixed in this document or the plan unless marked open.

| # | Finding (reviewer) | Severity | What changed |
|---|---|---|---|
| 1 | The timeline gave every hour to new build and none to running pilots, support and approvals (delivery) | Critical | 6 of 20 hours reserved from week 11; all dates recalculated; launch about week 90 (plan 1, 3) |
| 2 | A forwarded one-time-code link let an attacker's web session act as the victim (security) | High | Link is one-way; web rights need a Yes button on WhatsApp and last 30 minutes (6.1) |
| 3 | Custom lookups let any visitor fetch another customer's data by typing an order number (security) | High | Lookups are verified-only with a platform-supplied key unless marked public (7.3) |
| 4 | Order status matched on phone number, which recycles and is typed freely at checkout (security) | High | Orders bound to the chat that built the cart; phone matches need the order number and return status only (8.8, 8.9) |
| 5 | One webhook body can carry several tenants; stale routing or a late pointer could cross tenants or recreate a deleted one (security, reliability) | High | Split per entry, journal per tenant, object checks channel and binding generation, deleted-tenant tombstone (4.1) |
| 6 | Effects of a discarded turn stayed and were repeated by the next turn (reliability) | High | Staged effects promoted at commit, natural keys, model response journaled before tools (4.2) |
| 7 | A deposit could be paid after its hold expired: money taken, no booking, nobody told (security, reliability) | High | Link expires before the hold; "paid, no slot: refund due" path (8.6) |
| 8 | A restore rewound state the outside world remembers: re-sent campaigns, lost opt-outs and deletions, revived keys (security, reliability) | High | Restore mode, tombstone log, random ids, usage totals never go down, campaigns not re-sent (10.9a, 11) |
| 9 | Flows, campaigns and job sends were outside the commit fence; nobody owned an inbound button (security, reliability) | High | Conversation driver, outbound epoch, fixed routing order at ingest, flow version pinning (4.2, 7.2) |
| 10 | "Nothing newer happened" was checked at commit only, not when a retry finally sends (reliability) | High | Re-check and time-to-live on every send attempt; bounded wait on ambiguous sends (4.2) |
| 11 | Approvals were scheduled before the feature existed, with no review time after (delivery) | High | Thin slice, submit, build during review; approvals are launch gates (plan 3) |
| 12 | Own-app mode cannot keep a number in coexistence; fallback of registering pilots' numbers under our account is risky (delivery) | High | Stage 0 spare-number test; WP 19 rewritten for a new or moved number; fallback removed (6.2, plan 2, 7) |
| 13 | A public Shopify app must reportedly use Shopify billing, which conflicts with our billing and prices (delivery) | High | Per-shop custom app first; decision before block D (open question 12) |
| 14 | Tenants must be verified with Meta for forms, and unverified ones have a low campaign limit (delivery) | High | Verification status in health and onboarding; features gated on it (2, 6.2, 8.11) |
| 15 | Pilots could not validate blocks C and D, yet gates relied on them (delivery) | High | A named design partner per block; checkpoint asks for one (plan 3) |
| 16 | Two weeks for launch held months of work (delivery) | High | Launch material moved to block A (WP 45), regression per block, six-week launch stage (plan 3) |
| 17 | One signature rule did not fit Google or Shopify; dedupe at the edge could lose a payment event (security, reliability, delivery) | Medium | Per-provider verification table, dedupe inside the object, version check on updates (6.5) |
| 18 | No role rules for API keys, webhooks, campaigns, custom actions: an unaudited export path (security) | Medium | Role table; owner-only, recent sign-in, audited (9.5) |
| 19 | MCP writes could be driven by customer-written text (security) | Medium | Writes become pending changes approved in the app (9.3) |
| 20 | Unverified visitors could trigger WhatsApp sends to typed numbers and block the calendar (security) | Medium | Never send to a number that has not messaged; share cap on unverified holds (4.2, 5.4) |
| 21 | In own-app mode the tenant can forge customer actions, including opt-in (security) | Medium | Opt-in must answer our own message; no campaigns in that mode (6.2) |
| 22 | Deletion and retention did not reach the journal, archives and outside copies; suppression hash reversible (security) | Medium | 30-day journal, extended deletion list, keyed suppression (6.1, 10.9) |
| 23 | Real customer data arrived before deletion, restore, the migration walk and operator two-factor (security, reliability, delivery) | Medium | All four moved before the first pilot (plan 3, WP 18a, WP 4) |
| 24 | Self-migration on wake defeated the canary walk (reliability) | Medium | Objects migrate only to the version released for them; code runs on N-1 and N (11) |
| 25 | One alarm with no poison-job handling or outside liveness check (reliability) | Medium | Attempt counts, quarantine, re-arm, overdue check from Control D1 (4.2) |
| 26 | Statuses deduped by message id would drop delivered and read (reliability) | Medium | Dedupe by message id and status, forward-only (4.2) |
| 27 | Campaigns and slow third-party endpoints shared one send path with replies (reliability) | Medium | Four outbox lanes with strict priority (4.2) |
| 28 | Several tools needed an outside call inside the turn, against the stated rule (reliability) | Medium | Rule stated per tool; local cart links; two bounded exceptions (8.8, 11) |
| 29 | Long queries could hold the object's only thread (reliability) | Medium | Rollup tables, paged scans with budgets, indexes (4.6) |
| 30 | Lead-driven pilots started before the lead skill was real (delivery) | Medium | WP 13 moved into Stage 1 (plan 3) |
| 31 | Pilots were to pay before billing existed; provider may not allow services (delivery) | Medium | Minimal billing slice during pilots; provider check in Stage 0 (plan 2, 3) |
| 32 | Meta fee picture left out template charges (delivery) | Medium | In-window confirmations are not templates; reminders counted in the fee example (2, plan 10); open question 14 |
| 33 | Several gates could not be tested as written (delivery) | Medium | Gates rewritten: first payment by day 35, recruited tester on staging, monthly review (plan 1, 3) |
| 34 | Legal work scoped as templates plus one hour (delivery) | Medium | Fixed-fee review before the first paying pilot; AI disclosure in the core (plan 2, 5.4) |
| 35 | Residency, processor and consent statements not updated for launch scope; health exclusion only in terms (security) | Medium | Processor list per feature, conversion events off by default, health-topic handover and signup check (5.4, 10.7, 10.13) |
| 36 | Confirmation allowed "a message", buttons never expired (security) | Low | Button only, single-use token, expiry (5.4) |
| 37 | API and webhook retries lacked idempotency tokens (reliability) | Low | Idempotency key on writes, event ids on webhooks (9.1, 9.2) |
| 38 | Circuit breaker had no owner or recovery probe (reliability) | Low | One platform object owns it; half-open probes; jittered release (4.2) |
| 39 | Scope, numbering and status contradictions across the documents (delivery) | Low | Plan section 3 is the single source of truth, with an architecture column; statements corrected |

Open after this review, by design: the open questions in section 14, and Shadab's decision on whether to open sales after block B (plan section 12, decision 7).


### 15.3 Takeover review (14 Dec 2026)

A new session read the plan, this document and the code before starting the integration work. What changed:

| # | Finding | What changed |
|---|---|---|
| 1 | The existing code contradicts version 3 in places that are bugs, not polish: a timed-out send is re-sent after 60 seconds, a send cut off by an eviction is re-sent, there is no fence or time-to-live re-check at send time, tool effects apply before commit, a link code gives the web session full rights at once, opt-outs are a plain SHA-256, the alarm does not re-arm in a `finally` | Listed in `docs/TAKEOVER.md` as part of the version 3 changes; interrupted sends are now named as ambiguous (4.2) |
| 2 | The 8-second target cannot hold for booking turns: debounce up to 8 seconds plus up to six model calls | Separate targets for answer-only and tool turns, both measured before they are quoted (1, goal 5) |
| 3 | Grounding rejected every time the customer typed, so normal booking questions would hand over | Customer-typed dates and times count when a slot search for that date ran in the turn (5.4) |
| 4 | "Hand over on any treatment question" would fire on most chats of an aesthetics salon | Narrowed to the customer's own health; price-list questions are answered (5.4) |
| 5 | Plan risks: Stage 0 not started although code and three document versions exist; no public sales for about 21 months; block D built without a buyer | Plan sections 1, 2, 3 and 12 (Stage 0 first, decision 7 revisited at week 49, block D needs a named shop) |

## 16. Deferred, and reference material

- **Bring your own AI key (deferred until a customer asks).** If built: Pro and agency plans only, Anthropic keys only so the tested model stays the same, key encrypted like WhatsApp tokens, no price reduction, a clear inbox banner when the key fails. It saves a customer about $1 to $8 a month and adds a support burden.
- **Reference code:** ArnasDon/wacrm (MIT), read at commit `183b310`. A single-business CRM on Next.js and Supabase, so a reference and not a base. The file-by-file map of what to read for which work package is in `docs/TAKEOVER.md`. Anything copied keeps its copyright notice and gets a line in a `NOTICE` file.
