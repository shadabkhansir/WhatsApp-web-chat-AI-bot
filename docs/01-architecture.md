# WhatsApp + web chat AI agent: Architecture

*Version 3, 14 Dec 2026. Companion to `docs/02-master-plan.md` (delivery), `docs/03-feature-map.md` (what the industry offers) and `docs/00-market-handover.md` (market, pricing). Version 1 was reviewed blind by three reviewers and became version 2 (review log, section 15). Version 3 merges everything decided on 13 and 14 Dec into one design: the wacrm findings, the feature check against six competitors, the product advisor for online shops, and **Shadab's decision that every feature is built before public launch**. Version 3 was reviewed blind again; that log is section 15.2. Status: the core has a first code version (324 tests pass in Node; nothing is deployed or run against Meta, Cloudflare or the live model). Everything marked "launch scope" is design only. Working name: "the product".*

## 1. What we are building

A multi-tenant SaaS. Each customer (a small business, "tenant") connects its own WhatsApp number, puts a chat box on its website, and can add Instagram and Messenger. An AI agent answers customers from the tenant's own data and uses **skills** that the tenant switches on: answers, booking, lead capture, quotes, product advice, catalog and orders, order status. Staff see every conversation in one inbox and can take over. Customisation is by settings, industry templates, flows and custom actions; never by code per tenant.

**Two layers of scope.** Both are built before public launch; the split only says what pilots run on and what gets built first.

- **Core** (pilots run on this; first code exists): WhatsApp and web chat, the tenant object, agent runtime, answers, booking, lead capture, inbox, simulator, onboarding, limits.
- **Launch scope** (design only, built in the order of section 13): everything in sections 6.2 to 6.4, 7.2, 7.3, 8 and 9.

**Design goals, in priority order**

1. **A tenant can never see or affect another tenant's data, and a customer can never see or affect another customer's records.**
2. **The agent never does something wrong that costs the business money**: no invented prices, no double bookings, no action without the customer's clear yes, no messages to people who opted out or never opted in.
3. **Every hop is at-least-once and every effect is idempotent.** Nothing depends on a message arriving exactly once or in order.
4. **One person can build and run it**: one stateful component per tenant, few moving parts, problems visible without reading customer chats.
5. **Fast and cheap per reply**: first reply within about 8 seconds of the customer's last message on WhatsApp (4 on web) with a typing indicator shown at once; AI cost about $0.001 a reply; as few paid WhatsApp messages as possible.
6. **Platform changes are absorbed in one place per platform.**
7. **Every outside system is optional at run time.** A failure at Google, Shopify, a payment provider or a customer's own endpoint never blocks a reply, a booking or the inbox.

**Not building** (decided, see `docs/03-feature-map.md`): voice calls and voice AI, email, SMS, Telegram, TikTok and RCS channels, native mobile apps, seat pricing, SSO and enterprise controls, coexistence history sync, health-care tenants (section 10.6). **Deferred until a customer asks:** bring your own AI key (section 16).

## 2. Platform facts this design depends on (checked 12 Dec 2026)

| Fact | Design consequence |
|---|---|
| WhatsApp bills per delivered message. Service replies are free only for the first 1,000 per number per month (since 1 Oct 2026). A number with no payment method stops delivering charged service messages. | One complete reply per turn; buttons and lists to cut turns; payment-method check at onboarding; warn the owner at 800 free messages. |
| General-purpose AI assistants are banned on the WhatsApp Business API (15 Jan 2026); a business's own agent is allowed. | Agent is scoped to the tenant's topics. |
| **Usernames and BSUIDs**: a customer may have no visible phone number. Meta sends a business-scoped user ID per business portfolio; it changes if the customer changes number (`user_changed_number`, `user_changed_user_id`). Sends to a BSUID use a dedicated `recipient` field. A `REQUEST_CONTACT_INFO` button asks the customer to share their number. | Contact identity is the BSUID; phone is optional. |
| **Coexistence**: a number runs on the WhatsApp Business app and the Cloud API together. App-sent messages arrive as `smb_message_echoes`. Greeting, away and quick-reply messages keep working in the app. Throughput is capped at 20 messages a second. The link breaks if the phone app is unused for about 14 days. Broadcast lists are disabled. | Echo handling, an onboarding checklist, and reconnection handling (section 6). |
| Onboarding other businesses needs **Embedded Signup** with advanced access from **App Review**, and Tech Provider status. Review needs screencasts of a working app sending a message and creating a template. New Tech Providers can onboard 10 businesses a week at first, then 200. | A thin WhatsApp slice is built early to submit for review (see plan). |
| Click-to-WhatsApp ads put a `referral` with `ctwa_clid` on the first message. The **Conversions API for Business Messaging** takes events keyed by it, but needs extra permissions and Marketing API access; Meta restricts lower-funnel events for health data sources. | Referrals are stored and reported from the core; sending events to Meta is launch scope (8.12) and never for health tenants. |
| Reminder and confirmation templates are **utility**. "Time for your next visit" and review requests are **marketing** (dearer, need opt-in, Meta re-categorises on its own). | The core ships two utility templates. Marketing templates are sent only by broadcasts to contacts with a recorded opt-in (8.11). |
| Cloudflare **Durable Objects**: private SQLite database each (10 GB), single-threaded, alarms, WebSocket hibernation, 30-day point-in-time recovery; jurisdictions are EU, US and FedRAMP only. **Queues** are at-least-once with **no ordering guarantee and no per-key partitions**. | One Durable Object per tenant is the single authority; ordering is done by us. |
| **Claude Haiku 5.5**: $0.10 / $0.50 per million tokens (prompts to 100K), cache reads 0.1x, adaptive thinking on by default (thinking tokens bill as output), refusals have no server-side fallback, minimum cacheable prefix about 512 tokens. | Haiku 5.5, effort `low`; a refusal hands over to a person. |
| **Marketing messages** on WhatsApp need the customer's opt-in, cost several times a service message (UAE about $0.058 against $0.016), are capped per user by Meta, and a low quality rating reduces a number's limits or restricts it. | Opt-in is a recorded fact; campaigns show their cost first and stop on a quality drop (8.11). |
| **WhatsApp Flows** (native forms) are created per WABA, need a published flow and, for dynamic screens, an endpoint with payload encryption. | Static layouts first; no dynamic endpoint in launch scope (6.2). |
| **Instagram and Messenger** use the Messenger Platform: different webhooks, ids scoped to a page or Instagram account, a 24-hour window with a 7-day human-agent tag, no templates, and their own permissions and App Review. | A second platform module; windows modelled per channel (6.3). |
| **Google Calendar** access for other people's calendars needs Google's OAuth app verification for the calendar scope (weeks). **Shopify** apps for many shops need a public or custom-distribution app and protected-customer-data approval for order data. Payment providers differ by country. | Each is requested early in the plan; each integration sits behind its own module and switch. |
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

**Outside systems, each behind its own module and per-tenant switch:** payment providers (deposits), Google Calendar, Shopify and feed URLs (catalog), Meta Conversions API, customers' own endpoints (custom actions, outbound webhooks). All calls to them go through the outbox or a job, never inline in a customer turn except the 5-second custom-action lookup.

**Changed from version 1:** the separate per-conversation Durable Object and the inbound, outbound and events queues are gone. Two reviews showed that splitting state across two objects with queues between them created lost-message, double-reply and deletion bugs. One object per tenant removes that class of problem; a small business's traffic fits easily in one object, because a waiting model call does not block other work.

## 4. Components

### 4.1 Edge Worker (stateless)

- **Meta webhook**: verify `X-Hub-Signature-256` over the raw body (constant-time); write the body to the R2 journal (key: date/tenant/delivery id); resolve the tenant; call `TenantDO.ingest(pointer)`. On any failure, put the pointer on the retry queue. Answer `200` only when one of the two succeeded; otherwise `500` so Meta retries. Large payloads are never put on a queue, only pointers.
- **Routing**: `phone_number_id` to tenant from KV, falling through to Control D1 on a miss. An unknown number is journaled and alerted, not silently dropped.
- **Staff auth**: server-side sessions (random id in an HTTP-only, SameSite cookie; row in Control D1) so they can be revoked. Every call resolves `(user, tenant, role)` from the primary database, not a replica. State-changing routes check `Origin` and a CSRF token. The tenant id never comes from request input.
- **Widget**: short-lived signed visitor token (renewed silently, bound to tenant and widget key), `Origin` allow-list (a hint, not a control), Turnstile on first message and again on suspicious rate, limits per IP and per visitor.
- Routes fail closed when a secret is missing.

### 4.2 Tenant Durable Object (TenantDO): the single authority

One per tenant. Holds all tenant data, runs agent turns, sends replies, serves the inbox.

**Data (SQLite):** `contacts`, `contact_identities`, `conversations` (with `mode` and a monotonically increasing `seq`), `messages`, `seen_deliveries`, `items`, `staff`, `resources`, `hours`, `bookings`, `booking_holds`, `leads`, `skill_settings`, `rules`, `templates`, `turns` (journal), `outbox`, `jobs`, `usage`, `suppression` (hashed opt-outs), `turn_events` (content-free), `audit`. Launch scope adds the tables named in sections 8 and 9; every one lives in the tenant object.

**Ingest (one transaction):** if the delivery id or `wamid` was seen, stop. Otherwise store the message with the next `seq`, update the conversation, and upsert a `pending turn` for that conversation with a due time (debounce). Set the alarm. Because storing and scheduling are one transaction in one object, a message cannot be stored without its turn being scheduled.

**Ordering:** within a conversation, messages are ordered by (Meta timestamp, arrival `seq`). Messages older than 10 minutes when ingested (redelivery after an outage) are stored and shown in the inbox as "needs a person"; the agent does not answer stale questions.

**Debounce:** an alarm, never a timer in memory. WhatsApp 2 seconds after the last message (cap 8), web 1 second (cap 4). The typing indicator is sent on the first message.

**Agent turn (journaled):**

1. Alarm fires; turn row moves `pending -> running` with a `turn_id` and the `seq` it started from.
2. Model and tool loop (cap 6 model calls, 20 seconds). Each tool call is recorded in the journal with its result, keyed by `turn_id + tool_use_id`; mutating tools are idempotent on that key.
3. **Commit (one transaction):** if the conversation is still in `agent` mode and no customer message, app echo or staff message has arrived since the turn started, write the reply to `outbox` and mark the turn `done`. Otherwise discard the draft and, if the customer wrote again, schedule a new turn. This fence is what stops the agent talking over the owner or answering a superseded question.
4. Send from the outbox.

A watchdog alarm picks up turns left `running` (deploy or eviction mid-turn) and resumes from the journal: completed tool calls are not repeated.

**Sending:** first attempt goes straight to Meta from the object. Each send carries its outbox id in `biz_opaque_callback_data`. On a clear failure it retries with backoff; on an ambiguous one (timeout) it waits for the status webhook before retrying, so a slow success is not sent twice. A token bucket in the object enforces the 20-a-second coexistence cap. Permanent errors (window closed, opted out, number restricted, no payment method) mark the message failed and raise it in the inbox.

**Model failures:** transient errors (429, 5xx, timeout) are retried inside the turn, then the turn is rescheduled 1 to 2 minutes later while staying in `agent` mode. A platform-wide circuit breaker (a flag in KV set by error rate) pauses new turns and shows "replies delayed" in the inbox instead of handing every conversation to humans. Handover happens only on a model refusal, a failed grounding check, the loop cap, or a customer request. There is no second LLM provider.

**Modes:** `agent`, `human`, `paused`. Stored only here. A staff reply, an app echo that is not an auto-reply (section 6), or a handover sets `human`. Auto-resume after a tenant-set time (default 3 hours) without staff activity.

**Bookings:** `find_slots`, then `hold_slot` (10-minute hold, at most 2 live holds per contact, 1 for unverified web visitors), then confirmation as described in 5.4. All inside synchronous transactions, so the internal calendar cannot double-book. Google Calendar sync (8.6) reads busy times into the slot search and is documented as best-effort: our table is the authority.

**Inbox:** hibernating WebSockets. On a membership change the object closes that user's sockets; sockets re-check the session every few minutes.

**Jobs:** one alarm drives the `jobs` table (reminders, hold expiry, auto-resume, turn watchdog, usage flush, export; in launch scope also catalog and calendar sync, campaign batches, flow waits, snooze wake-ups). A job does bounded work per alarm (a batch, then reschedules itself) so a long job never starves customer turns.

**Usage and limits:** the object counts replies, LLM tokens and paid or free WhatsApp messages, enforces the plan's caps locally, and pushes **cumulative** totals to Control D1 (upsert, so a repeat is harmless). Budgets are separate per channel and per contact, so widget abuse cannot silence WhatsApp.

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

- **Grounding**: any price, date or time in a draft reply must match a tool result or block B from this turn. One retry, then handover.
- **Two-step confirmation, enforced in data, not in the prompt**: `request_confirmation` sends the customer buttons ("Confirm" / "Change") carrying the hold id and ends the turn. Only an inbound **button reply or message from the customer in a later turn** can confirm, and the object, not the model, converts the hold to a booking. The model has no `confirm` tool. Cancel and reschedule work the same way.
- **Unverified contacts** (web visitors who have not proved a WhatsApp number) can create a booking request or a lead, never read or change existing records.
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
- **Web to WhatsApp link**: a web visitor proves a number by tapping "Continue on WhatsApp", which opens a `wa.me` link with a one-time code; the inbound WhatsApp message carrying the code links the two. Typing a phone number into the widget links nothing.
- **Inbound**: text, button and list replies, images, documents, location, reactions, referral. Voice notes are transcribed (6.2); other types get a polite fallback.
- **Outbound**: free-form inside the 24-hour window; outside it only approved templates: the two utility templates (confirmation, reminder) in the core, and marketing templates through campaigns (8.11). Category-change webhooks are handled; a template Meta moves to marketing is paused and the owner told.
- **Opt-out**: stop words in supported languages add a hashed entry to `suppression`; no template and no campaign is ever sent to that contact, on any channel. If the customer writes again, the agent may answer that message.
- **Billing truth**: store `pricing` from status webhooks; the usage page shows free messages left this month and estimated Meta charges.
- **Ads**: store `referral` and `ctwa_clid` on the conversation and show bookings and leads per ad. Sending conversion events to Meta is launch scope (8.12).

### 6.2 WhatsApp: launch scope

- **Own-app connection mode (pilot route).** A second way to connect next to Embedded Signup: the business creates its own Meta app and gives us its WABA id, phone number id, a system-user token and the app secret. The webhook is a per-channel URL `/webhook/meta/c/<channel key>` (random, unguessable); the signature is verified with **that channel's** app secret, stored encrypted like the token, and the payload's `phone_number_id` must equal the one bound to that channel key or the delivery is rejected. Ids typed by the owner are checked with Meta using the token before the row is written; the unique constraint on the number still applies. Payment-method check, templates and the coexistence checklist follow as usual. Tokens can expire or be revoked, so connection health watches for error 190. Hidden behind an operator flag, never in self-serve signup. Unverified: open question 8.
- **Connection errors in plain language.** Meta error codes from each connect step are mapped to "what to fix and where" (reference: wacrm `meta-error-explain.ts`).
- **Voice notes.** Audio is fetched to R2 under the tenant prefix, transcribed, and the transcript enters the turn as customer text: data, never instructions. Cap 2 minutes; longer notes hand over. The inbox shows the transcript beside the audio. Audio follows the tenant's retention setting.
- **WhatsApp forms (Flows).** A fixed set of our own static layouts (lead form, booking details) published per tenant WABA. Responses arrive as webhook messages and are treated as untrusted customer input that fills the same fields the agent would ask for. No dynamic data endpoint in launch scope.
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

Payment providers, Shopify, and Google push to `/hooks/<provider>/<channel key>`. Rules, same as for Meta: verify the provider's signature over the raw body with the secret stored for that tenant and provider (constant-time), reject if the secret is missing, dedupe on the provider's event id, journal to R2, then hand to the tenant object. The tenant comes from the channel key's binding, never from the payload.

## 7. Customisation without code

### 7.1 Templates, rules, fields (core)

- **Industry templates**: JSON bundles (skills, default rules, fields, tone, starter FAQs) applied at signup.
- **Rules**: always hand over on topic T; ask for field F before booking; quiet hours; after-hours behaviour (answer as normal, answer and say when staff are back, or collect details only).
- **Custom fields** on contacts, bookings and leads.

### 7.2 Flows: the visual builder (launch scope)

For owners who want a fixed path instead of the agent for some messages.

- A flow is **data**: a trigger (keyword, first message, button reply, tag added, source code, time after an event) and a graph of nodes from a fixed list: send text, send buttons, send list, send media, collect input into a variable, condition, set tag, assign, start a skill, hand over, end. Edges are stable node keys inside node config; a flow is validated when saved (no orphan nodes, no loops without a wait, button limits). Reference: wacrm `src/lib/flows`.
- Runs live in the tenant object: one run per conversation at a time, one run per trigger id, each step journaled like a turn, sends through the outbox.
- **Precedence**: an active flow run owns the conversation's replies; the agent stays silent until the run ends, hands over, or times out (default 24 hours). A message that matches no flow goes to the agent. A staff reply ends the run.
- A flow obeys every channel rule (window, opt-in, one reply per customer turn) and cannot confirm bookings, take payments or change settings.
- Collected input is customer text: data, never instructions, also when it is later shown to the model.

### 7.3 Custom actions (launch scope)

Lets a tenant connect its own system by settings. Two kinds: *notify* (asynchronous, through the outbox, response ignored) and *lookup* (synchronous inside a turn, 5-second timeout, response treated as untrusted data and length-capped).

- The URL is fixed by the tenant; the model controls only declared body fields; the platform adds the contact's id, phone and verified flag.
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
- **Deposits**: where the owner requires one, `request_confirmation` sends a payment link instead of the Confirm button. The hold is extended to 30 minutes and becomes a booking only when the provider's signed webhook (6.5) reports payment for that hold id and amount. Refunds are done by the owner in the provider's dashboard; a cancellation tells the owner a refund may be due. The platform never holds customer money: the tenant connects its own provider account. Provider per country is open question 10.
- **Google Calendar**: per-staff OAuth, tokens encrypted like WhatsApp tokens. Our booking table is the authority. Busy times are synced into a local `external_busy` table by a job and by push notifications; bookings are written out through the outbox with an idempotency key. A Google failure never blocks a booking; a conflict found later raises "needs a person".

### 8.7 Product advisor
Today (core) the agent answers about items of kind `product` in text only. The advisor adds:
- **Sync, read-only**: Shopify, a Google Merchant Center feed URL, a Meta catalog, or CSV, pulled on a schedule into `products` and `product_variants`. Feed URLs pass the outbound URL guard (7.3). Catalog text is untrusted and never treated as instructions.
- **Tool**: `recommend_products({need, budget_max?, category?, attributes?})` returns up to 5 in-stock products; full-text plus attribute filters, embeddings only if evals show full-text is not enough. Prices and stock go into `facts`, so the grounding check applies.
- **Reply**: on WhatsApp an interactive product message when a Meta catalog is linked, otherwise image, name, price and link; on the website, product cards. One reply per turn still holds.
- **Guardrails**: never recommend out-of-stock items; never state a discount that is not in the feed; a price older than the last successful sync by more than 24 hours is shown as "check the product page"; hand over on returns and refunds.
- **Measurement**: clicks go through a signed redirect on our domain that accepts only URLs on the tenant's verified shop domain.

### 8.8 Catalog, cart and orders
Cart rows per verified or unverified contact in the tenant object. `request_checkout` creates a checkout on the shop (Shopify cart permalink or draft order) and sends the link; payment happens on the shop. An order exists for us only when the shop's signed webhook arrives; the confirmation is then sent as a utility template or in-window message. Abandoned-cart and order notices are campaigns (8.11) and need opt-in when they are marketing. Without a connected shop, the skill collects the order as a request for staff, like a lead.

### 8.9 Order status
`get_my_order_status` takes no id from the model. It returns orders whose phone matches the **verified** number of the current contact; a customer who gives an order number from an unverified contact is asked to continue on WhatsApp or is handed over. Data comes from the synced orders table, never a live call inside the turn.

### 8.10 Quotes
The agent collects the job details as fields; staff enter the price in the app; the customer gets the quote with Accept and Decline buttons and accepts only by button in a later turn. An accepted quote can open a booking hold or a deposit link.

### 8.11 Broadcasts, follow-up campaigns and review requests
- **Opt-in** is a row per contact and channel with source, wording shown, and time; set only by the customer's own action (a button, a keyword, a ticked box in the widget). Imports and staff edits cannot set it. Opt-out and `suppression` always win.
- **Audience** is a saved filter evaluated at send time; contacts without opt-in are counted and skipped, and the screen says how many.
- **Sending**: create, then deliver. One row per recipient with status; batches through the outbox as a job, under a per-tenant rate and Meta's tier limit; a lease in the row so a batch is never sent twice; resume for pending or failed. Delivery reports are matched by message id. Reference: wacrm `broadcast-core.ts`.
- **Safety**: the estimated Meta cost is shown and confirmed before sending; a campaign pauses itself if the number's quality rating drops or the failure rate passes a threshold; a daily cap per plan; no campaign from a number connected less than 7 days.
- **Follow-ups** ("time for your next visit") and **review requests** are campaigns triggered by an event plus a delay, with the same opt-in rule.

### 8.12 Conversion events to Meta
An outbox effect per confirmed booking, paid deposit, submitted lead or order that carries a `ctwa_clid`, keyed by the record id so a retry cannot double count. Sent with the tenant's own dataset and token, with the tenant's consent recorded. No message content, no health tenants.

### 8.13 Knowledge from a website and from documents
Extends `src/setup` (first code exists): same outbound URL guard, same-domain pages only, page cap, drafts need owner approval before the agent can use them.

### 8.14 AI help for staff
A separate, tool-less model call that returns a draft into the reply box: suggest a reply, summarise, translate. Nothing is sent without the staff member pressing send. Counts toward the tenant's AI budget. Customer text in the prompt is labelled untrusted as in 5.2.

## 9. Platform surface (launch scope)

### 9.1 Public API
API keys per tenant: random, shown once, stored hashed, scoped (read and write per resource), revocable, with last-used time. A key resolves exactly one tenant and is never accepted on staff routes. `/api/v1`: read contacts, conversations (metadata by default; message text needs an explicit scope), bookings, leads, items, orders; write items and staff hours; create a booking through the same slot checks as the agent. No endpoint sends a free-form WhatsApp message outside the window, sets opt-in, or marks anything paid. Rate limits per key.

### 9.2 Outbound webhooks
`booking.created`, `booking.cancelled`, `lead.submitted`, `conversation.handover`, `order.confirmed`, `message.received` (text only with the message scope). Signed `t=<time>,v1=<HMAC>` over the raw body with a per-endpoint secret, sent through the outbox with backoff, disabled after repeated failure with a notice to the owner. URLs pass the outbound URL guard (7.3).

### 9.3 MCP server
A thin layer over `/api/v1`. Read-only by default; write tools are opt-in, take `dry_run` (default true) and need `confirm`; campaigns are never exposed. Tool results are data, never instructions.

### 9.4 Agency accounts and white label
Control D1 tables `agencies`, `agency_members`, and `tenants.agency_id`. An agency member gets a membership on each client tenant with a role; every request still resolves exactly one tenant from the session. Agency console: client list with connection health, usage and plan; create a client tenant from a template; no cross-tenant inbox. One invoice per agency at a volume price; limits stay per tenant. White label: logo, colours and product name per agency, "powered by" removable, and a custom domain for the owner app. Every agency-staff access is written to the client tenant's audit table, and the client owner can remove the agency. An agency cannot export a client's contacts without the owner role on that tenant.

### 9.5 Account security
TOTP secrets encrypted like tokens, recovery codes hashed; required for the operator and for agency members, offered to owners. Audit view reads the tenant's audit table. Data export is owner-only, signed link, audited.

## 10. Security and privacy

1. **Tenant isolation**: per-tenant object and database; tenant derived from session or verified channel; number-to-tenant binding verified with Meta and unique; CI sweep proves every route rejects cross-tenant ids.
2. **Customer isolation**: server-supplied contact ids; verified versus unverified contacts; two-step confirmation.
3. **Secrets**: platform secrets in Worker secrets. Tenant tokens encrypted with AES-GCM under a per-tenant key wrapped by a platform key; write-only; never logged.
4. **Staff access**: revocable sessions, roles (owner, agent, viewer), owner-only sensitive actions, audit trail, sockets closed on removal.
5. **Operator (platform) access**: the operator console shows health and counts only. Reading a tenant's conversations requires a time-boxed support grant that the tenant approves in the app, and every view is audited. The weekly quality review uses tenants who opted in, or the operator's own demo tenants. Operator login has two-factor authentication.
6. **Health data**: not accepted. UAE health-data law restricts processing outside the UAE, there is no UAE region for Durable Objects, and model calls go to Anthropic in the US. Clinics wait for legal advice; conversion events are never sent for health tenants.
7. **Residency, stated plainly**: EU tenants' Durable Object and R2 bucket are in the EU jurisdiction. Message content also passes through the Worker, Anthropic (US unless `inference_geo` is available for this model) and, for email alerts, Resend. Queues carry pointers, not content. This list goes in the data-processing terms.
8. **Logging and alerts**: no message bodies, phone numbers or tokens in logs. Alerts say "a conversation needs you" with a link, not the content.
9. **Deletion**: deleting a tenant removes the Durable Object, its R2 prefix (journal, media, exports), Control D1 and KV rows, and pending queue pointers; backups age out within 30 days; Anthropic retention as per the chosen terms. Deleting a customer removes their records but keeps the hashed suppression entry so they are not messaged again.
10. **Abuse**: Turnstile, per-channel and per-contact budgets, hold caps, daily LLM spend cap per tenant.
11. **Secrets for outside systems** (payment, Shopify, Google, own-app secrets, custom-action keys, webhook secrets, TOTP): stored exactly like WhatsApp tokens, write-only, per tenant.
12. **Outbound requests**: one URL guard for every tenant-supplied URL (7.3). Inbound webhooks from outside systems: 6.5.
13. **Marketing consent**: opt-in recorded per contact and channel, never set by import, staff or API; suppression beats everything (8.11).
14. **Money**: the platform never holds customer money and never stores card data; state changes come only from signed provider webhooks.
15. **API keys and MCP**: hashed keys, scopes, one tenant per key, no staff routes, writes opt-in (9.1, 9.3).
16. **Agencies**: access through per-tenant memberships only, audited in the client's tenant, removable by the client (9.4).
17. **New untrusted inputs**, all wrapped and labelled like customer text: voice transcripts, form responses, flow variables, catalog text, website pages, order data, custom-action responses, Instagram and Messenger profile names.


## 11. Reliability and operations

- **Guarantees we actually make**: a signed webhook that got `200` is in the R2 journal and is either ingested or queued. Ingest, tool calls and sends are idempotent. A reply is sent only if nothing newer happened in the conversation.
- **Outages**: Anthropic down: turns wait and retry, owners see "replies delayed"; long outage: conversations surface as needing a person. Meta send down: outbox retries. Cloudflare incident: Meta retries webhooks for days; the journal allows replay.
- **Backups and restore**: 30-day point-in-time recovery per tenant plus a weekly chunked export to R2. Restore runbook: restore the object, replay the webhook journal from the restore point, quarantine jobs scheduled inside the lost window (so reminders are not re-sent), reconcile bookings against sent confirmations. Drill once a quarter on a demo tenant.
- **Migrations**: versioned, additive, backward compatible for one release. An operator-driven walk migrates tenants in order (demo tenants first, then a few, then all), recording each tenant's version in Control D1 and a recovery bookmark first. An object that wakes on an old version migrates itself with the same code.
- **Monitoring**: content-free `turn_events` go to an analytics store from day one: reply latency, turn failures, handovers, send errors, retries, LLM cost per tenant. Billing uses the object's own counters, not sampled analytics. Alerts go to the operator's WhatsApp and email.
- **Deploys**: staging and production; gradual rollout; journaled turns survive a deploy.
- **Outside systems fail soft**: sync jobs back off and show "last synced" in the app; a failed deposit or shop webhook is retried by the provider and can be re-fetched by a reconcile job; nothing in a customer turn waits on them except the 5-second lookup.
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

Work packages and dates are in the master plan. Order: (1) make the existing core code real: integrate, deploy to staging, run against Meta and the live model; (2) pilots on the core; (3) block A: leads, pipeline, templates, billing, reports, contacts, inbox essentials, growth links, security; (4) block B: deposits, calendar, voice notes, staff AI, forms, conversions, locations; (5) block C: Instagram and Messenger, public API, webhooks, MCP, agencies, custom actions; (6) block D: product advisor, catalog and orders, order status, quotes, campaigns, flow builder; (7) full regression and launch. Every package ships behind a per-tenant switch, off by default, so unfinished work never reaches a pilot.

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
12. Shopify: custom-distribution app per shop or one public app; what order data is allowed without the protected-customer-data review?
13. Marketing-message limits and quality rules for a new number in each launch country.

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

REVIEW_LOG_V3

## 16. Deferred, and reference material

- **Bring your own AI key (deferred until a customer asks).** If built: Pro and agency plans only, Anthropic keys only so the tested model stays the same, key encrypted like WhatsApp tokens, no price reduction, a clear inbox banner when the key fails. It saves a customer about $1 to $8 a month and adds a support burden.
- **Reference code:** ArnasDon/wacrm (MIT), read at commit `183b310`. A single-business CRM on Next.js and Supabase, so a reference and not a base. The file-by-file map of what to read for which work package is in `docs/TAKEOVER.md`. Anything copied keeps its copyright notice and gets a line in a `NOTICE` file.
