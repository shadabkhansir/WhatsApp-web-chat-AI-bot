# WhatsApp + web chat AI agent: Architecture

*Version 2, 12 Dec 2026. Companion to `WHATSAPP_AI_BOT_MASTER_PLAN.md` (delivery) and `WHATSAPP_AI_BOT_HANDOVER.md` (market, pricing). Researched and written with Claude Fable 5.2; platform facts checked on the web the same day. Version 1 went through three independent blind reviews (security, reliability and cost, Meta platform and delivery); this version fixes what they found. The review log is section 13. Status: design only, no code. Working name: "the product".*

## 1. What we are building

A multi-tenant SaaS. Each customer (a small business, "tenant") connects its own WhatsApp number and puts a chat box on its website. An AI agent answers customers from the tenant's own data and uses **skills** (booking, lead capture, later catalog and orders, quotes, order status) that the tenant switches on. Staff see every conversation in one inbox and can take over. Customisation is by settings, industry templates and, later, custom actions; never by code per tenant.

**Design goals, in priority order**

1. **A tenant can never see or affect another tenant's data, and a customer can never see or affect another customer's records.**
2. **The agent never does something wrong that costs the business money**: no invented prices, no double bookings, no action without the customer's clear yes, no messages to people who opted out.
3. **Every hop is at-least-once and every effect is idempotent.** Nothing depends on a message arriving exactly once or in order.
4. **One person can build and run it**: one stateful component per tenant, few moving parts, problems visible without reading customer chats.
5. **Fast and cheap per reply**: first reply within about 8 seconds of the customer's last message on WhatsApp (4 on web) with a typing indicator shown at once; AI cost about $0.001 a reply; as few paid WhatsApp messages as possible.
6. **Platform changes are absorbed in one place.**

**Non-goals for version 1:** marketing broadcasts and follow-up campaigns, voice calls, Instagram and Messenger, a visual flow builder, native apps, coexistence history sync, custom actions, health-care tenants (see 8.6).

## 2. Platform facts this design depends on (checked 12 Dec 2026)

| Fact | Design consequence |
|---|---|
| WhatsApp bills per delivered message. Service replies are free only for the first 1,000 per number per month (since 1 Oct 2026). A number with no payment method stops delivering charged service messages. | One complete reply per turn; buttons and lists to cut turns; payment-method check at onboarding; warn the owner at 800 free messages. |
| General-purpose AI assistants are banned on the WhatsApp Business API (15 Jan 2026); a business's own agent is allowed. | Agent is scoped to the tenant's topics. |
| **Usernames and BSUIDs**: a customer may have no visible phone number. Meta sends a business-scoped user ID per business portfolio; it changes if the customer changes number (`user_changed_number`, `user_changed_user_id`). Sends to a BSUID use a dedicated `recipient` field. A `REQUEST_CONTACT_INFO` button asks the customer to share their number. | Contact identity is the BSUID; phone is optional. |
| **Coexistence**: a number runs on the WhatsApp Business app and the Cloud API together. App-sent messages arrive as `smb_message_echoes`. Greeting, away and quick-reply messages keep working in the app. Throughput is capped at 20 messages a second. The link breaks if the phone app is unused for about 14 days. Broadcast lists are disabled. | Echo handling, an onboarding checklist, and reconnection handling (section 6). |
| Onboarding other businesses needs **Embedded Signup** with advanced access from **App Review**, and Tech Provider status. Review needs screencasts of a working app sending a message and creating a template. New Tech Providers can onboard 10 businesses a week at first, then 200. | A thin WhatsApp slice is built early to submit for review (see plan). |
| Click-to-WhatsApp ads put a `referral` with `ctwa_clid` on the first message. The **Conversions API for Business Messaging** takes events keyed by it, but needs extra permissions and Marketing API access; Meta restricts lower-funnel events for health data sources. | Version 1 stores and reports referrals; sending events to Meta comes later and never for health tenants. |
| Reminder and confirmation templates are **utility**. "Time for your next visit" and review requests are **marketing** (dearer, need opt-in, Meta re-categorises on its own). | Version 1 ships two utility templates only. |
| Cloudflare **Durable Objects**: private SQLite database each (10 GB), single-threaded, alarms, WebSocket hibernation, 30-day point-in-time recovery; jurisdictions are EU, US and FedRAMP only. **Queues** are at-least-once with **no ordering guarantee and no per-key partitions**. | One Durable Object per tenant is the single authority; ordering is done by us. |
| **Claude Haiku 5.5**: $0.10 / $0.50 per million tokens (prompts to 100K), cache reads 0.1x, adaptive thinking on by default (thinking tokens bill as output), refusals have no server-side fallback, minimum cacheable prefix about 512 tokens. | Haiku 5.5, effort `low`; a refusal hands over to a person. |

## 3. System overview

```
 Customer on WhatsApp            Customer on website           Staff (browser / phone PWA)
        |                               |                              |
   Meta Cloud API                 Chat widget (JS)                Owner app (React)
        | webhook                       | WebSocket                    | HTTPS + WebSocket
        v                               v                              v
 +-----------------------------------------------------------------------------------+
 |  EDGE WORKER (stateless)                                                          |
 |  /webhook/meta : verify signature -> write raw body to R2 journal                 |
 |                  -> call TenantDO.ingest(); if that fails, enqueue a pointer      |
 |                  -> 200 only after ingest succeeded or the pointer is queued      |
 |  /widget/*  /api/*  /connect/meta  /billing/webhook                               |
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

Supporting services: **R2** (webhook journal, media, exports; EU bucket for EU tenants), **KV** (read cache for channel lookup only), **one retry queue** (pointers to journaled webhooks and failed sends), **Workers AI** (voice notes, later), **Cron** (platform jobs that read Control D1 only), a billing provider, **Resend** (email).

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

**Data (SQLite):** `contacts`, `contact_identities`, `conversations` (with `mode` and a monotonically increasing `seq`), `messages`, `seen_deliveries`, `items`, `staff`, `resources`, `hours`, `bookings`, `booking_holds`, `leads`, `skill_settings`, `rules`, `templates`, `turns` (journal), `outbox`, `jobs`, `usage`, `suppression` (hashed opt-outs), `turn_events` (content-free), `audit`.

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

**Model failures:** transient errors (429, 5xx, timeout) are retried inside the turn, then the turn is rescheduled 1 to 2 minutes later while staying in `agent` mode. A platform-wide circuit breaker (a flag in KV set by error rate) pauses new turns and shows "replies delayed" in the inbox instead of handing every conversation to humans. Handover happens only on a model refusal, a failed grounding check, the loop cap, or a customer request. There is no second LLM provider in version 1.

**Modes:** `agent`, `human`, `paused`. Stored only here. A staff reply, an app echo that is not an auto-reply (section 6), or a handover sets `human`. Auto-resume after a tenant-set time (default 3 hours) without staff activity.

**Bookings:** `find_slots`, then `hold_slot` (10-minute hold, at most 2 live holds per contact, 1 for unverified web visitors), then confirmation as described in 5.4. All inside synchronous transactions, so the internal calendar cannot double-book. External calendar sync (later) checks free/busy at confirmation and is documented as best-effort.

**Inbox:** hibernating WebSockets. On a membership change the object closes that user's sockets; sockets re-check the session every few minutes.

**Jobs:** one alarm drives the `jobs` table (reminders, hold expiry, auto-resume, turn watchdog, usage flush, export).

**Usage and limits:** the object counts replies, LLM tokens and paid or free WhatsApp messages, enforces the plan's caps locally, and pushes **cumulative** totals to Control D1 (upsert, so a repeat is harmless). Budgets are separate per channel and per contact, so widget abuse cannot silence WhatsApp.

**Scale-out path (not built now):** if a tenant ever outgrows one object, agent turns move to per-conversation objects with TenantDO still the only authority for commits.

### 4.3 Control D1 (global)

`tenants`, `users`, `sessions`, `memberships`, `channels` (**unique** on `phone_number_id` and on `waba_id + tenant`), `plans`, `subscriptions`, `usage_totals`, `tenant_schema` (version per tenant), `support_access` (grants), `platform_audit`, `meta_rate_card`. No conversation content.

### 4.4 Retry queue

One queue, pointers only. Consumer calls `TenantDO.ingest()` again (dedupe makes this safe) or re-drives a failed send. Dead letters alert the operator and can be replayed from the R2 journal. Batch timeout near zero.

### 4.5 Owner app, widget, simulator

- **Owner app**: React + Vite on Workers static assets, installable. Inbox, calendar, leads, knowledge, skills, rules, simulator, number health, usage, reports, team, billing.
- **Widget**: one script tag, Shadow DOM, under 30 KB, right-to-left aware, WebSocket with polling fallback.
- **Simulator**: the same pipeline with a fake channel; used by owners before connecting WhatsApp, by sales demos, and by tests.
- **Media**: stored in R2 under the tenant prefix; served only through the Worker with a session check and short-lived signed links.

## 5. The agent

### 5.1 Models

| Job | Model |
|---|---|
| Live replies | **Claude Haiku 5.5** (`claude-haiku-5-5`), effort `low` |
| Setup jobs (price list from a photo or link into draft items, FAQ drafts) | Claude Sonnet 5.5; the owner approves every imported item before it goes live |
| Hard-turn escalation to Sonnet 5.5 | Later, opt-in |
| Voice notes | Workers AI Whisper, later |

Fable 5.2 is not used at runtime: about 80 times Haiku's price for a job Haiku does well, and it requires 30-day retention. Called through the Anthropic TypeScript SDK, **Messages API with our own tool loop** inside TenantDO (low latency, our state is already here, zero-data-retention stays possible).

### 5.2 Request layout

1. `tools`: enabled skills' tools, sorted, `strict: true`.
2. `system` A: platform rules and style.
3. `system` B: tenant profile, hours, policies, rules, small item list (up to about 300). Cache breakpoint.
4. `messages`: last 20 turns as plain text, then the current burst and a context block (date and time in the tenant's zone, channel, window state, contact's verified status and upcoming bookings **only for a verified contact**). Automatic caching on the message tail.

Caching is per tenant (tools differ by tenant, and they render first). Everything that did not come from the owner's approved settings is wrapped and labelled as untrusted and length-capped: customer text, WhatsApp profile name, voice transcripts, tool results.

### 5.3 Skills as tool packs

A skill is tool definitions, a prompt fragment, a settings schema, tables and inbox screens. **No tool takes a contact, tenant or conversation id from the model.** The object supplies them from the conversation.

| Skill | Tools | Version |
|---|---|---|
| Answers | `search_items`, `get_policy` | 1 |
| Booking | `find_slots`, `hold_slot`, `request_confirmation`, `list_my_bookings`, `request_change` (reschedule or cancel) | 1 |
| Lead capture | `save_lead_field`, `submit_lead` | 1 |
| Every conversation | `handover_to_human(reason_code)`, `ask_choice` (buttons or list), `request_phone` (Meta's contact-info button) | 1 |
| Catalog and orders, quotes, order status, custom actions | Launch scope since 14 Dec 2026 (section 16) | 1, built after the core |

`list_my_bookings` and `request_change` return only records owned by the current verified contact. `handover_to_human` takes a reason code from a fixed list; free text from the model never goes into alerts.

### 5.4 Guardrails

- **Grounding**: any price, date or time in a draft reply must match a tool result or block B from this turn. One retry, then handover.
- **Two-step confirmation, enforced in data, not in the prompt**: `request_confirmation` sends the customer buttons ("Confirm" / "Change") carrying the hold id and ends the turn. Only an inbound **button reply or message from the customer in a later turn** can confirm, and the object, not the model, converts the hold to a booking. The model has no `confirm` tool. Cancel and reschedule work the same way.
- **Unverified contacts** (web visitors who have not proved a WhatsApp number) can create a booking request or a lead, never read or change existing records.
- **Scope**: off-topic requests get a polite refusal. "Always hand over" topics are tenant rules.
- **Customer text is data.** No tool edits settings, reads other contacts, or messages anyone but the current contact.
- **Evals**: platform test sets per industry (prices, hours, bookings, off-topic, injection, Arabic, Hindi, Spanish) run nightly and on prompt changes and block a platform release. A tenant's own settings change runs a short check in the simulator and **warns**; it does not block the owner.

## 6. WhatsApp integration layer

One module owns everything Meta-specific; the Graph version is one constant.

- **Onboarding (Embedded Signup with coexistence)**: the OAuth `state` is bound to the staff session. The server exchanges the code and then **asks Meta which WABA and numbers that token can access**; ids posted by the browser are ignored. Binding fails if the number is bound to another tenant (unique constraint); moving a number needs an explicit release. Then: subscribe our app to the WABA, register the number, store the token, check for a payment method, create the two utility templates.
- **Onboarding checklist shown to the owner**: turn off the app's greeting and away messages and Meta's own agent; linked devices will be unlinked; broadcast lists stop working; open the phone app at least every two weeks. The owner ticks these before connecting.
- **Echoes**: an `smb_message_echoes` message sets the conversation to `human`, **unless** it matches the tenant's saved greeting, away or quick-reply text within a few seconds of the customer's message. Whether auto-replies produce echoes at all is unverified; it is the first thing to test on a real number.
- **Connection health**: handle `account_update` (including partner removed, restricted, disabled) and show "reconnect" in the app with an alert.
- **Identity**: contacts keyed by BSUID. Phone stored when Meta shares it or the customer shares it through `request_phone`. Identities are merged **only** on Meta's explicit change events; never because a phone number matches an older contact (numbers get recycled). A phone link unused for 12 months expires.
- **Web to WhatsApp link**: a web visitor proves a number by tapping "Continue on WhatsApp", which opens a `wa.me` link with a one-time code; the inbound WhatsApp message carrying the code links the two. Typing a phone number into the widget links nothing.
- **Inbound**: text, button and list replies, images, documents, location, reactions, referral. Voice notes and other types get a polite fallback until supported.
- **Outbound**: free-form inside the 24-hour window; outside it only the two utility templates (confirmation, reminder). Category-change webhooks are handled; a template Meta moves to marketing is paused and the owner told.
- **Opt-out**: stop words in supported languages add a hashed entry to `suppression`; no template is ever sent to that contact. If the customer writes again, the agent may answer that message.
- **Billing truth**: store `pricing` from status webhooks; the usage page shows free messages left this month and estimated Meta charges.
- **Ads**: store `referral` and `ctwa_clid` on the conversation and show bookings and leads per ad. Sending conversion events to Meta is a later feature behind extra permissions.

## 7. Customisation without code

- **Industry templates**: JSON bundles (skills, default rules, fields, tone, starter FAQs) applied at signup.
- **Rules**: always hand over on topic T; ask for field F before booking; quiet hours.
- **Custom fields** on contacts, bookings and leads.
- **Custom actions (later, after 20 paying tenants)**. Design constraints recorded now: two kinds, *notify* (asynchronous, no response used) and *lookup* (synchronous, 5-second timeout, response treated as untrusted data); the URL is fixed by the tenant and the model controls only declared body fields; the platform adds the contact's id, phone and verified flag; no redirects; our own hostnames denied; per-tenant signing key with timestamp; cells written to sheets are escaped against formula injection. Workers cannot pin a resolved IP, so DNS rebinding is mitigated, not eliminated; this is one reason the feature waits.

## 8. Security and privacy

1. **Tenant isolation**: per-tenant object and database; tenant derived from session or verified channel; number-to-tenant binding verified with Meta and unique; CI sweep proves every route rejects cross-tenant ids.
2. **Customer isolation**: server-supplied contact ids; verified versus unverified contacts; two-step confirmation.
3. **Secrets**: platform secrets in Worker secrets. Tenant tokens encrypted with AES-GCM under a per-tenant key wrapped by a platform key; write-only; never logged.
4. **Staff access**: revocable sessions, roles (owner, agent, viewer), owner-only sensitive actions, audit trail, sockets closed on removal.
5. **Operator (platform) access**: the operator console shows health and counts only. Reading a tenant's conversations requires a time-boxed support grant that the tenant approves in the app, and every view is audited. The weekly quality review uses tenants who opted in, or the operator's own demo tenants. Operator login has two-factor authentication.
6. **Health data**: not accepted in version 1. UAE health-data law restricts processing outside the UAE, there is no UAE region for Durable Objects, and model calls go to Anthropic in the US. Clinics wait for legal advice; conversion events are never sent for health tenants.
7. **Residency, stated plainly**: EU tenants' Durable Object and R2 bucket are in the EU jurisdiction. Message content also passes through the Worker, Anthropic (US unless `inference_geo` is available for this model) and, for email alerts, Resend. Queues carry pointers, not content. This list goes in the data-processing terms.
8. **Logging and alerts**: no message bodies, phone numbers or tokens in logs. Alerts say "a conversation needs you" with a link, not the content.
9. **Deletion**: deleting a tenant removes the Durable Object, its R2 prefix (journal, media, exports), Control D1 and KV rows, and pending queue pointers; backups age out within 30 days; Anthropic retention as per the chosen terms. Deleting a customer removes their records but keeps the hashed suppression entry so they are not messaged again.
10. **Abuse**: Turnstile, per-channel and per-contact budgets, hold caps, daily LLM spend cap per tenant.

## 9. Reliability and operations

- **Guarantees we actually make**: a signed webhook that got `200` is in the R2 journal and is either ingested or queued. Ingest, tool calls and sends are idempotent. A reply is sent only if nothing newer happened in the conversation.
- **Outages**: Anthropic down: turns wait and retry, owners see "replies delayed"; long outage: conversations surface as needing a person. Meta send down: outbox retries. Cloudflare incident: Meta retries webhooks for days; the journal allows replay.
- **Backups and restore**: 30-day point-in-time recovery per tenant plus a weekly chunked export to R2. Restore runbook: restore the object, replay the webhook journal from the restore point, quarantine jobs scheduled inside the lost window (so reminders are not re-sent), reconcile bookings against sent confirmations. Drill once a quarter on a demo tenant.
- **Migrations**: versioned, additive, backward compatible for one release. An operator-driven walk migrates tenants in order (demo tenants first, then a few, then all), recording each tenant's version in Control D1 and a recovery bookmark first. An object that wakes on an old version migrates itself with the same code.
- **Monitoring**: content-free `turn_events` go to an analytics store from day one: reply latency, turn failures, handovers, send errors, retries, LLM cost per tenant. Billing uses the object's own counters, not sampled analytics. Alerts go to the operator's WhatsApp and email.
- **Deploys**: staging and production; gradual rollout; journaled turns survive a deploy.
- **Quarterly Meta check** (1 Jan, 1 Apr, 1 Jul, 1 Oct): rate card, Graph version, policies.

## 10. Cost per tenant per month (estimate, to be measured in pilots)

| Item | Estimate |
|---|---|
| LLM for 3,000 replies | $1 to $4.50. About $0.70 if the tenant prompt is always cached; more because history and tool results sit after the cache point, thinking tokens bill as output, and quiet tenants miss the 5-minute cache |
| Setup import and settings checks | under $0.50 |
| Durable Object, R2, queue, Worker | about $0.50 |
| Payment fees | about 4 to 5% of plan price |
| Platform fixed cost | Workers Paid $5 a month, plus nightly platform evals about $10 to $20 a month in total |

Meta's message fees are paid by the tenant to Meta and are the larger number: see the handover.

## 11. Build order

See the master plan for work packages and dates. The order is: skeleton and TenantDO; a thin WhatsApp slice (send a message, create a template, Embedded Signup) to submit for App Review early; knowledge, web chat and inbox; agent runtime with journal and fence; booking; simulator; full WhatsApp; lead capture, templates, reports, billing.

## 12. Open questions (each has an owner step in the plan)

1. Do WhatsApp Business app greeting, away and quick-reply messages produce echo webhooks? Test on a real number.
2. Can pilot businesses be onboarded as app testers before App Review passes, or must pilots start on web chat?
3. Does Meta's send API treat `biz_opaque_callback_data` as we assume for ambiguous-send recovery?
4. Anthropic terms: zero data retention and `inference_geo` for Haiku 5.5.
5. Does SQLite full-text search cope with Arabic and mixed-language queries, or are embeddings needed?
6. UAE health-data rules for clinics: lawyer.
7. How Durable Objects behave during gradual deployments (two code versions live).
8. Can a business that creates its own Meta app use the Cloud API for its own number with no App Review and no Tech Provider on our side (section 14.1)? Test with the first pilot.

## 13. Review log (12 Dec 2026)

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

Findings 32 to 36 were duplicates of the above across reviewers. Not yet resolved, by design: the open questions in section 12.

## 14. Additions planned 13 Dec 2026

Prompted by reading the open-source project wacrm (ArnasDon/wacrm, MIT, Next.js and Supabase, one business per install). We keep our own multi-tenant design; these four features are added to the plan, and one is deliberately deferred. None is built yet.

### 14.1 Own-app connection mode (pilot route)

A second way to connect WhatsApp next to Embedded Signup: the business creates its own Meta app and gives us its WABA id, phone number id, a system-user access token and the app secret. Purpose: pilots can go live on their real number before our App Review passes.

- Webhook: a per-channel URL `/webhook/meta/c/<channel key>` (random, unguessable key). The signature is verified with **that channel's** app secret, stored encrypted like the token. The shared `/webhook/meta` route keeps using our own app secret.
- Binding: ids typed by the owner are checked with Meta using the token (the number must belong to that WABA, and the token must reach it) before the row is written. The unique constraint on the number still applies.
- The same checks as the normal route follow: payment method, templates, coexistence checklist.
- Limits: the owner does the Meta setup with our guide (about 30 minutes, usually with us on a call); tokens can expire or be revoked, so connection health must watch for error 190. This mode is hidden behind an operator flag, not offered in self-serve signup.
- Unverified: see open question 8.

### 14.2 Agency accounts and white label

- New Control D1 tables: `agencies`, `agency_members`, and `tenants.agency_id`. An agency member gets a membership on each client tenant with a role; the existing tenant switcher does the rest. Tenant isolation does not change: every request still resolves one tenant from the session.
- Agency console: list of client businesses with connection health, usage and plan; create a client tenant from an industry template; no cross-tenant inbox in version 1.
- Billing: the agency pays for its clients on one invoice at a volume price; limits are still per tenant.
- White label: logo, colours and product name in the owner app and widget per agency; "powered by" removable; custom domain later.
- Every agency-staff access to a client tenant is written to that tenant's audit table, and the client owner can remove the agency.

### 14.3 Public API, outbound webhooks and MCP server

- API keys per tenant: random, shown once, stored hashed, scoped (read, write per resource), revocable, with last-used time. A key resolves exactly one tenant; it is never accepted on staff routes.
- `/api/v1`: read contacts, conversations (metadata by default; message text needs an explicit scope), bookings, leads, items; write items and staff hours; create a booking through the same slot checks as the agent. No endpoint sends a free-form WhatsApp message outside the 24-hour window.
- Outbound webhooks: `booking.created`, `booking.cancelled`, `lead.submitted`, `conversation.handover`; signed with a per-tenant secret and timestamp, retried with backoff, URL rules as for custom actions (section 7).
- MCP server: a thin layer over `/api/v1` for Claude and similar assistants. Read-only by default; write tools are opt-in, take `dry_run` (default true) and return a diff. Tool results are data, never instructions.
- Rate limits per key; usage counted per tenant.

### 14.4 Lead pipeline

- `lead_stages` per tenant (default: new, contacted, qualified, won, lost) and a `stage`, `owner_user_id` and optional `value_minor` on leads; stage changes are recorded.
- Owner app: board view with drag between stages, filters by source ad, link from a lead to its conversation.
- Staff-only follow-up reminders ("3 leads have had no reply for 24 hours"). Nothing is sent to the customer automatically.
- The report gains leads by stage and by ad.

### 14.5 Bring your own AI key (deferred)

Not built until a customer asks. If built: Pro and agency plans only, Anthropic keys only so the tested model stays the same, key encrypted like WhatsApp tokens, no price reduction, and a clear inbox banner when the key fails. Reason for deferring: it saves about $1 to $8 a month per customer and adds a support burden.

### 14.6 Visual automation builder and broadcasts

Launch scope since 14 Dec 2026 (section 16, WP 42 and 43). Visual automation builder and broadcasts with opt-in. wacrm's implementations are a useful MIT-licensed reference for both.

## 15. Additions planned 14 Dec 2026 (industry feature check)

Full comparison in `docs/03-feature-map.md`. Design notes for the new work packages; none is built.

- **Contacts (WP 24).** New tenant tables `contact_tags`, `contact_notes`, `custom_field_defs`, `contact_field_values`, `saved_filters`. Import validates and caps rows, never overwrites a verified WhatsApp identity, and imported contacts are **not** opted in to marketing. Export goes to R2 with a short-lived signed link. Merge reuses the engine's existing contact merge. The agent sees tags and custom fields of the current contact only.
- **Inbox essentials (WP 25).** `conversations.assignee_user_id`, `conversation_labels`, `conversation_notes` (staff only, never sent to the model as instructions, never shown to visitors), `quick_replies`, `snoozed_until` (a job wakes it). After-hours behaviour is a setting: answer as normal, answer and say when staff are back, or collect details only. Push alerts use Web Push with content-free payloads ("a chat needs you").
- **Growth tools (WP 26).** Links and QR codes carry a short source code in the prefilled text; ingest strips it, stores it as the conversation source, and never passes it to the model as an instruction.
- **Staff AI help (WP 27).** A separate, tool-less model call that returns a draft into the reply box; nothing is sent without the staff member pressing send. Counts toward the tenant's AI budget.
- **Website knowledge (WP 28).** Extends `src/setup`: same URL guard, same-domain pages only, page cap, drafts need owner approval.
- **Dashboard and rating (WP 29).** Computed inside the tenant object from its own tables. The rating is one button message after a conversation closes, inside the 24-hour window only.
- **Deposits (WP 30).** A payment provider creates a link; the hold stays until the provider's signed webhook confirms payment, then the booking is created by the same path as the Confirm button. The model never sees card data and cannot mark anything paid. Provider choice depends on country (open question).
- **Instagram and Messenger (WP 31).** New `Channel` values and a second module beside `src/meta` for the Messenger Platform; needs its own Meta permissions and review. The 24-hour rule and human-agent tag differ from WhatsApp and must be modelled separately.
- **Account security (WP 32).** TOTP secrets encrypted like tokens, recovery codes hashed, required for the operator and offered to owners. Audit view reads the tenant's existing audit table.
- **WhatsApp forms (WP 33).** Flows are created per tenant from a fixed set of our own layouts; responses arrive as webhooks and are treated as untrusted customer input.

### 15.1 Product advisor for online shops (WP 34)

Today the agent can answer questions about items of kind `product` from the knowledge list (name, description, price), in text only. It cannot filter by attributes, check stock, show images or send product cards.

- **Sync, read-only:** Shopify (Admin API), a Google Merchant Center feed URL, a Meta catalog, or CSV. Scheduled pull into tenant tables `products` and `product_variants` (title, description, price, sale price, currency, availability, image URL, product URL, category, attributes). The catalog is data from an outside system: descriptions are untrusted text and are never treated as instructions.
- **Tool:** `recommend_products({need, budget_max?, category?, attributes?})` returns up to 5 in-stock products. Retrieval is full-text plus attribute filters; embeddings only if evals show full-text is not enough. Every price and stock state it returns goes into `facts`, so the grounding check applies as it does for services.
- **Reply format:** on WhatsApp, an interactive product message when the tenant has a Meta catalog linked, otherwise image, name, price and link; on the website, product cards in the widget. One reply per turn still holds.
- **Buying:** version 1 sends the customer to the shop's own product or cart link with a source tag. No cart or payment inside the chat until the catalog and orders skill.
- **Measurement:** clicks per recommendation and, with the shop's order webhook, orders that followed a chat.
- **Guardrails:** never recommend out-of-stock items, never state a discount that is not in the feed, hand over on returns, refunds and order problems.
- **Positioning risk:** this is where Meta's free agent is strongest, and Interakt and Wati sell commerce cheaply. Our angle is the website chat plus WhatsApp in one, and feeds already cleaned by CatalogBadge.

## 16. Scope decision 14 Dec 2026: everything is launch scope

Shadab decided that every planned feature is built before public launch. Wherever this document says "later", "after 5 paying" or "after 20 paying", read "launch scope, built after the core" (order in `docs/02-master-plan.md` section 3). The rules in `CLAUDE.md` do not change. Design notes for the packages that had none; nothing here is built.

- **Voice notes (WP 35).** Media is fetched to R2, transcribed (Workers AI Whisper), and the transcript enters the turn as customer text: data, never instructions. Cap length; over the cap, hand over. Audio is deleted on the tenant's retention setting.
- **Google Calendar sync (WP 36).** Per-staff OAuth, tokens encrypted like WhatsApp tokens. Our booking table stays the authority; Google busy times are read into the slot search and bookings are written out through the outbox with an idempotency key. A Google failure never blocks a booking.
- **Conversion events to Meta (WP 37).** An outbox effect per confirmed booking or submitted lead that has a `ctwa_clid`, keyed by booking or lead id so a retry cannot double count. No message content is sent.
- **Round robin and locations (WP 44).** `locations` table; staff, resources and hours belong to a location; the slot search takes the location from the conversation, never from the model. Assignment rotates among staff who are on shift.
- **Custom actions (WP 41).** As recorded in section 6: notify and lookup only, set up by settings, a fixed allow-list of hosts per tenant, 5-second timeout, results treated as data.
- **Catalog, cart and orders (WP 38), order status (WP 40).** Builds on the product tables in 15.1. The cart lives in the tenant object; payment happens on the shop's own checkout; an order is confirmed only by the shop's signed webhook, never by the model. Order status is returned only to the verified number on the order.
- **Quotes (WP 39).** The agent collects fields like a lead; the price is entered by staff; the customer accepts by button in a later turn, as with bookings.
- **Broadcasts and campaigns (WP 42).** Opt-in is a recorded fact per contact with source and time; imports never opt anyone in. Sends go through the outbox with per-tenant rate limits, show the Meta cost before sending, and stop on quality-rating drops. Marketing templates only.
- **Visual flow builder (WP 43).** Flows are data (trigger, conditions, actions from a fixed list), run by the tenant object with one run per trigger id. A flow cannot confirm a booking, change settings or call anything outside the custom-action allow-list.
- **Instagram and Messenger (WP 31)** moves to launch scope with its design in section 15 unchanged; the extra permissions join the App Review submission.
