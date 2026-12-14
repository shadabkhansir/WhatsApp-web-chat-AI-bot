# WhatsApp + web chat AI agent: End-to-end plan

*Version 2, 12 Dec 2026. From today to a product with paying customers. Read with `WHATSAPP_AI_BOT_HANDOVER.md` (market, pricing, product shape) and `WHATSAPP_AI_BOT_ARCHITECTURE.md` (technical design, version 2). Owner: Shadab, solo, The Growth Folks. Working name: "the product". Version 1 of this plan was reviewed blind by three independent reviewers together with the architecture; the main change is the timeline, which was about half of what is realistic. Where this plan and the handover disagree on build length, scope or dates, this plan wins.*

## 1. The plan on one page

> **Scope decision, 14 Dec 2026 (Shadab):** every gap found in the feature check moves into launch scope (**P0**). The product goes live to the public only when the whole feature set is built. Nothing is left for "after 5 paying" or "after 20 paying". Pilots still start in week 9 on the core, because they are tests, not the launch. The cost is time: public launch moves from about week 26 to **about week 64** at 20 hours a week (section 3). Only the items marked "Skip" in `docs/03-feature-map.md` and bring-your-own AI key stay out.

| Stage | When | Outcome | Gate to pass |
|---|---|---|---|
| **0. Validate and set up** | Weeks 1 to 2 | 10 owner conversations, Meta verification started, name, domain, repo | 3 of 10 owners say they'd pay $39+ and that Meta's free agent isn't enough |
| **1. Build the core** | Weeks 3 to 8 | Thin WhatsApp slice first (weeks 3 to 4), **App Review submitted by week 6**, then web chat, inbox, agent with Answers and Booking, simulator | A demo tenant books correctly in English and Arabic; App Review is in Meta's queue |
| **2. Pilots** | Weeks 9 to 14 | 5 free pilots, onboarded by hand. They start on web chat; WhatsApp is added as soon as Meta allows (see 7) | 3 of 5 pilots agree a price before day 30 |
| **3. Build the full feature set (P0)** | Weeks 15 to about 62 | Every work package 13 to 44. Pilots that agreed a price stay on as paying early-access customers and test each feature as it lands | Every P0 work package passes its "done when"; at least 3 pilots are paying |
| **4. Public launch** | About weeks 63 to 64 | Full regression, website, self-serve signup opens to strangers | 5 paying customers; one signed up with no help |
| **5. Grow** | Launch plus 6 months | More industries and countries, agencies | 25 paying 3 months after launch |
| **6. Scale or stop** | Review 6 months after launch | Double down, hold, or park | MRR, churn, support hours per customer |

**Time assumption:** about 20 focused hours a week next to TagSure, ReviewSure and CatalogBadge, with Claude Code doing most of the coding. At 10 hours a week, roughly double every stage. The order does not change. The two things that do not speed up with more coding are Meta's reviews and owner conversations, which is why both start in week 1.

## 2. Stage 0: validate and set up (weeks 1 to 2)

**Validate (before writing code)**
- [ ] List 30 businesses in one Dubai area across two industries. Recommended: **salons and barbers** (booking) and **one lead-driven, non-health industry such as real estate agents or home services** (lead capture). Clinics are out of version 1 (health-data law, see architecture 8.6).
- [ ] 10 owner conversations. Ask: chats a day, missed chats, no-shows or lost leads a week, have they tried Meta's free agent, what they use now, what they'd pay. Also ask the **onboarding pre-check questions**: is the number on the WhatsApp Business app or personal WhatsApp, is there a Facebook business portfolio, is the number already with another provider, do they use broadcast lists.
- [ ] Test Meta Business Agent yourself on a UAE number with a real price list. Write down exactly what it can't do.
- [ ] Test on your own number (answers two open questions in architecture section 12): do greeting and away messages produce echo webhooks, and what does the owner lose when coexistence is switched on.

**Company and accounts**
- [ ] Product name, trademark check, domain.
- [ ] Meta: business portfolio for The Growth Folks, **business verification** (start day 1; it takes days to weeks), developer app with the WhatsApp product, accept the **Tech Provider** terms. Ask Meta support whether pilot businesses can be added as app testers before App Review passes.
- [ ] Cloudflare: product-scoped API token; names `<product>` and `<product>-staging`.
- [ ] Anthropic API workspace with a monthly spend limit. Check zero-data-retention and `inference_geo` for Haiku 5.5.
- [ ] Billing: choose a **merchant of record** (Paddle or Lemon Squeezy) rather than plain Stripe, so that VAT and sales tax worldwide are handled for you. Check UAE VAT registration position with the accountant.
- [ ] Resend for email.

**Legal basics (needed for App Review and for customers)**
- [ ] Privacy policy, terms of service, data-processing agreement, acceptable-use policy (no spam, no banned industries, no health data in version 1).
- [ ] Public list of sub-processors: Cloudflare, Anthropic, Meta, the billing provider, Resend, and Google once calendar sync exists.
- [ ] Non-payment policy written down: failed payment retries for 7 days with reminders, then the agent pauses (inbox stays readable), data deleted after 60 days.

**Repo**
- [ ] New private repo. Keep `catalog-chat/` (money-making-main-repository-project PR #2) as reference only; the architecture changed. Add a `CLAUDE.md` with the rules in section 4.

## 3. What gets built: work packages

One work package = one thread = one pull request, tests first. Each has a "done when" that can be checked on a phone.

| WP | Name | Done when | Weeks |
|---|---|---|---|
| 1 | Skeleton: Worker, Control D1, TenantDO, CI, staging, content-free turn events | Create a tenant and see an empty inbox on staging | 3 |
| 2 | **Meta slice**: webhook with R2 journal, send a message, create a template, Embedded Signup with Meta-verified binding, token vault | Your own number receives and answers a fixed reply; a second test business connects through Embedded Signup; a replayed webhook causes no duplicate | 3 to 5 |
| 3 | **App Review submission**: screencasts, privacy policy, permissions (messaging, management, and the events permission for later ad conversions) | Submitted to Meta | 5 to 6 |
| 4 | Auth and team: magic link, server-side sessions, roles | Owner invites an agent; agent can't open billing; removing them closes their session at once | 5 |
| 5 | Knowledge: items, FAQs, hours, policies, CSV import | Upload a price list; edit an item | 5 to 6 |
| 6 | Web chat widget and live inbox | A message on a test site reaches the inbox in about a second, both ways, on two phones | 6 |
| 7 | Agent runtime: ingest, debounce, journaled turn, commit fence, Answers skill, grounding check | Three quick messages get one correct reply within the latency target; killing the Worker mid-turn causes no duplicate reply; a staff reply during a turn cancels the agent's draft | 6 to 7 |
| 8 | Booking skill: staff, resources, slots, holds, two-step button confirmation, change and cancel, confirmation and reminder templates | 20 simultaneous attempts on one slot give exactly one booking; a booking cannot be created without the customer's button tap; a reminder goes out 24 hours before | 7 to 8 |
| 9 | Handover, modes, echo handling, auto-resume | "I want a person" alerts staff within 10 seconds; an owner reply from the phone app pauses the agent; an auto-greeting does not | 8 |
| 10 | Simulator and platform eval runner | Owner chats with their own agent before connecting WhatsApp; a failing platform test set blocks a release | 8 |
| 11 | Pilot hardening: opt-out, payment-method check, 800-free-message alert, connection health, basic report (chats, bookings, leads, handovers), minimal operator page | A pilot's day-25 numbers come from the product, not a spreadsheet | 9 to 11 |
| 12 | Web-to-WhatsApp linking by one-time code; verified versus unverified contacts | A web visitor cannot see or change a booking until they prove the number | 10 |
| 13 | Lead capture skill and leads view, `request_phone` for username users | A lead with all required fields reaches the owner in the app and on WhatsApp | 12 to 13 |
| 14 | Industry templates; price-list import from photo or link with owner approval | A new salon tenant is ready to test in 10 minutes | 15 to 16 |
| 15 | Billing and limits: plans, trial, usage caps, dunning, non-payment pause | A stranger signs up, connects and pays without talking to you | 16 to 18 |
| 16 | Self-serve onboarding: pre-checks, coexistence checklist, help articles in English and Arabic | A stranger connects a number with no call | 18 to 20 |
| 17 | Ad source report: Click-to-WhatsApp referral stored and shown per booking and lead | Report shows bookings per ad | 20 |
| 18 | Restore drill, tenant deletion, export, migration walk | A demo tenant is restored and reconciled from the runbook | 21 to 22 |

**Added 13 Dec 2026 (architecture section 14):**

| WP | Name | Done when | When |
|---|---|---|---|
| 19 | Own-app connection mode | A pilot business connects its real number with its own Meta app and a forged webhook for that channel is rejected | Before pilots (weeks 7 to 8), if Stage 0 confirms it works |
| 20 | Lead pipeline board | A lead moves from new to won on a phone and the report shows leads by stage | With lead capture (weeks 12 to 13) |
| 21 | Public API keys and outbound webhooks | A revoked key stops working at once; a booking fires a signed webhook | P0, weeks 38 to 47 |
| 22 | Agency accounts and white label | An agency creates two client businesses, sees both, and neither client can see the other | P0, weeks 38 to 47 |
| 23 | MCP server over the public API | Claude lists today's bookings read-only; a write needs opt-in and confirm | P0, weeks 38 to 47, after WP 21 |

Bring-your-own AI key is deferred until a customer asks (architecture 14.5).

**Added 14 Dec 2026 after checking six competitors (`docs/03-feature-map.md`, architecture section 15):**

| WP | Name | Done when | When |
|---|---|---|---|
| 24 | Contacts: list, search, tags, notes, custom fields, history, CSV import and export, merge, saved filters | An owner finds a customer by name, sees their chats, bookings and leads, and imports 200 contacts from a file | Before pilots end (weeks 10 to 12) |
| 25 | Inbox essentials: assign to a teammate, internal notes, labels, quick replies, snooze, after-hours setting, push alerts | Two staff share the inbox on phones without answering the same chat twice; an alert arrives when a chat needs a person | Before pilots start (weeks 8 to 9) |
| 26 | Growth tools: WhatsApp link, QR code and chat button, each with a source tag | A QR on the shop door opens a chat and the report shows chats from "door QR" | P0, weeks 15 to 26 |
| 28 | Knowledge from a website: crawl the business's own pages into FAQ drafts the owner approves | A salon's site becomes 10 approved FAQs in five minutes | P0, weeks 15 to 26 |
| 29 | Dashboard and customer rating: chats, response time, AI resolution rate, bookings, no-shows, leads by source, rating after a chat | The day-25 pilot call uses only this screen | P0, weeks 15 to 26 (extends WP 17) |
| 32 | Two-factor login for owners, data export, audit log view | An owner turns on an authenticator app; export arrives as a file | P0, weeks 15 to 26 |
| 27 | AI help for staff: suggest a reply, summarise, translate | A staff member answers an Arabic chat with a suggested reply they edited | P0, weeks 27 to 37 |
| 30 | Deposits and payment links in chat | A booking is confirmed only after a deposit is paid, where the owner requires one | P0, weeks 27 to 37 |
| 33 | WhatsApp native forms for lead capture and booking | A lead form is completed inside WhatsApp in one screen | P0, weeks 27 to 37 |
| 31 | Instagram DMs and Messenger as channels | An Instagram DM is answered by the same agent and appears in the same inbox | P0, weeks 38 to 47. The Instagram and Messenger permissions go into the App Review submission |

**Added 14 Dec 2026, product suggestions for online shops (architecture 15.1):**

| WP | Name | Done when | When |
|---|---|---|---|
| 34 | Product advisor skill: read-only catalog sync (Shopify, Google Merchant Center feed, Meta catalog, CSV) and a `recommend_products` tool that returns product cards with image, price, stock and a link to the product or cart | "A gift under 200 AED for my mother" returns three in-stock products with correct prices on WhatsApp and on the website chat, and each click is counted | P0, weeks 48 to 62, tested first with CatalogBadge shops; it is the first part of the catalog and orders skill (WP 38) |

**Moved into launch scope on 14 Dec 2026 (they were "after 5 paying" or "after 20 paying"; architecture section 16):**

| WP | Name | Done when | When |
|---|---|---|---|
| 35 | Voice notes in: transcribe, then answer as text | A customer's Arabic voice note gets a correct text reply; the transcript shows in the inbox | P0, weeks 27 to 37 |
| 36 | Google Calendar sync, both ways | A booking appears in the staff member's Google Calendar and a busy event there blocks the slot | P0, weeks 27 to 37. Google's OAuth verification starts in week 15 |
| 37 | Conversion events to Meta (bookings and leads from Click-to-WhatsApp ads) | A booking that came from an ad shows as a conversion in Meta Events Manager | P0, weeks 27 to 37. Needs the events permission and Marketing API access |
| 44 | Round-robin assignment and a calendar per location | Two branches of one salon each show their own slots; new chats rotate between two staff | P0, weeks 27 to 37 |
| 41 | Custom actions: call the customer's own system (notify and lookup) | An owner adds an order-lookup action by settings only and the agent uses it | P0, weeks 38 to 47 |
| 38 | Catalog, cart and orders, with Shopify abandoned-cart and order notices | A customer builds a cart in chat, pays on the shop's checkout, and gets the order confirmation in WhatsApp | P0, weeks 48 to 62 |
| 40 | Order status | "Where is my order?" from a verified number returns the right status and nothing for anyone else | P0, weeks 48 to 62 |
| 39 | Quotes | The agent collects the job details and the owner sends a priced quote the customer accepts by button | P0, weeks 48 to 62 |
| 42 | Broadcasts, follow-up campaigns, review requests and a template manager, opt-in only | A campaign goes only to opted-in contacts, shows its Meta cost before sending, and an opt-out is honoured at once | P0, weeks 48 to 62 |
| 43 | Visual flow builder | An owner builds a three-step flow with a condition on a phone-sized screen and it runs once per trigger | P0, weeks 48 to 62 |

**Build order for P0** (one row = one block of work at 20 hours a week):

| Weeks | Work packages | Why this order |
|---|---|---|
| 15 to 26 | 13 to 18, 20, 26, 28, 29, 32 | What a paying salon or agent needs first: leads, templates, billing, reports, security |
| 27 to 37 | 30, 36, 35, 27, 33, 37, 44 | Makes booking and lead capture stronger for the first two industries |
| 38 to 47 | 31, 21, 23, 22, 41 | New channels and everything other software or an agency plugs into |
| 48 to 62 | 34, 38, 40, 39, 42, 43 | Online shops, campaigns and the flow builder: the largest and riskiest block |
| 63 to 64 | Full regression, evals for every skill in English and Arabic, launch | |

**Effect on dates.** The 18 work packages that moved add about 36 weeks of build at 20 hours a week (my estimate, package by package; none has been started). Public launch moves from about week 26 to **about week 64, roughly 15 months from the start**. At 40 hours a week it is about 8 months. More parallel coding sessions shorten the coding but not your review, the phone testing, or the outside approvals below.

**Outside approvals to start early, because they cannot be hurried:**
- Meta App Review: add the Instagram, Messenger and events permissions to the submission. A wider request is reviewed more slowly and is more likely to be sent back, so submit WhatsApp first if Meta allows a second submission.
- Google OAuth verification for the Calendar scope (weeks): start in week 15.
- A payment provider for deposits in each launch country: start in week 15.
- Shopify app review if the product advisor is listed as a public app.

**Risk Shadab accepted with this decision, and how the plan limits it.** Nobody outside the pilots can buy for about 15 months, and the catalog, campaign and flow-builder block is built before any online shop has asked for it. The pilots and the two early kill criteria (section 10) still run on the core in weeks 1 to 14, so the idea is tested before the long build. A checkpoint at week 26 is added to the kill criteria.

**Cut from version 1 after review:** per-conversation objects, extra queues, coexistence history sync, push notifications, an AI gateway, a second LLM provider, per-tenant evals that block publishing, a full operator console. The first 10 customers are onboarded by hand.

## 4. Engineering rules (go into the repo's CLAUDE.md)

1. Tenant id comes from the session or the Meta-verified channel, never from request input. Every route has a cross-tenant test.
2. One Durable Object per tenant is the only authority for that tenant's data, modes, turns and sends. Control D1 holds no conversation content.
3. Every hop is at-least-once; every effect is idempotent (delivery id, `turn_id + tool_use_id`, outbox id).
4. No tool takes a contact, tenant or conversation id from the model. The model never gets credentials or a tool that changes settings.
5. The model cannot confirm anything. Bookings, changes and cancellations happen only on the customer's button reply in a later turn.
6. Unverified web visitors can create requests and leads, never read or change records.
7. A reply is sent only if nothing newer happened in the conversation since the turn started.
8. One reply per customer turn. Count paid and free WhatsApp messages.
9. Verify signatures on every webhook. Routes fail closed when a secret is missing.
10. No message bodies, phone numbers or tokens in logs or alerts.
11. Meta-specific code stays in one module with the Graph version in one constant. Official Cloud API only; no WhatsApp Web libraries.
12. Tests first. No live Meta or Anthropic calls in CI; use the Meta stand-in and recorded model responses.
13. Behaviour changes update the architecture document in the same pull request.
14. No customisation by code for one tenant. No health-care tenants until the legal question is closed.

## 5. Testing and quality

| Layer | What | Tool |
|---|---|---|
| Unit | Slot maths, time zones, message pricing category, parsers | Vitest |
| Durable Object | Booking race, hold expiry, alarms, turn recovery after a kill, commit fence, migrations | Vitest with the Cloudflare Workers pool |
| Integration | Webhook to reply against a **Meta stand-in** (fake Graph API, signed webhooks, duplicates, out-of-order and late deliveries) with recorded model responses | Local simulator |
| Agent evals | Per-industry sets: prices, hours, bookings, off-topic, prompt injection, Arabic, Hindi, Spanish | Nightly and on prompt changes; blocks a platform release |
| Security | Cross-tenant sweep, auth matrix, onboarding binding forgery, unverified-contact access, webhook forgery, secret scanning | CI |
| Manual | Phone checks in Arabic (right to left) and English on iOS and Android | Checklist per release |
| Pilot | First week of each pilot: the owner reviews all agent chats daily in the app | Review screen |

Release rule: nothing ships to production with a failing platform eval or cross-tenant test.

## 6. Environments and release

- **Local**: `wrangler dev` with the Meta stand-in. **Staging**: a real Meta test number. **Production**: gradual rollouts.
- Feature branch per work package, pull request, CI (lint, types, tests, secret scan), merge, auto-deploy to staging, manual promote to production.
- Schema migrations: additive, backward compatible for one release, rolled out by an operator-driven walk (demo tenants first) with a recovery bookmark per tenant.
- Rollback: redeploy the previous Worker version.

## 7. Launch plan

**Pilots (weeks 9 to 14)**
- 5 pilots, 30 days free, price agreed up front, onboarded by you in person.
- **WhatsApp for pilots depends on Meta.** In order of preference: (a) App Review has passed and they connect through Embedded Signup; (b) Meta confirms pilots can be added as app testers; (b2) the pilot connects through its **own Meta app** (architecture 14.1), which may need no review on our side; test this first in Stage 0; (c) the pilot runs web chat plus a "Chat on WhatsApp" link to a new number you register for them under your own account, clearly temporary. Decide per pilot; do not promise WhatsApp on their main number before (a) or (b) is real.
- Before connecting: coexistence checklist (greeting and away messages off, Meta's own agent off, broadcast lists will stop, open the phone app at least every two weeks) and a payment method on their WhatsApp account.
- Weekly 15-minute check-in; day-25 conversion call with numbers from the basic report.
- A small Click-to-WhatsApp ad per pilot (AED 300 to 500 of their budget) once WhatsApp is live, to show bookings per ad.

**Public launch (about weeks 63 to 64, after every P0 work package is done)**
- [ ] App Review passed, Embedded Signup live for strangers (10 businesses a week at first).
- [ ] Website with one page per industry, pricing with an honest Meta-fee calculator, a live demo anyone can chat with.
- [ ] 2 case studies with real numbers.
- [ ] Every P0 work package passes its "done when" on staging and with the early-access pilots.
- [ ] Self-serve signup, trial, billing, help articles for the top 10 questions in English and Arabic.
- [ ] Support WhatsApp number running on the product itself.
- [ ] Status page and incident runbook.

## 8. Getting customers

| Channel | When | Detail |
|---|---|---|
| In person, one Dubai area | Stages 0 to 3 | Demo on your phone with their own price list |
| TagSure and CatalogBadge customers | Stage 2 onward | "Your ads now turn into bookings on WhatsApp" |
| Click-to-WhatsApp ads for the product itself | Stage 3 | The ad opens a chat with our own agent, which books a demo |
| SEO by industry and country | Stage 3 onward | "WhatsApp booking for salons", "Meta Business Agent alternative", in English, Arabic, Spanish, Portuguese |
| Agencies and resellers | From the end of Stage 3 | Agency plan with white label (WP 22); 20 to 30% recurring or volume pricing |
| Meta partner directory | After Tech Provider approval | Free inbound |
| Done-for-you setup ($149 to $399) | From stage 2 | Cash early and learning about new industries |

Global rollout after the UAE: UK and Europe, then Brazil and Mexico. India only with a cheaper plan. Support languages at launch: English and Arabic; the agent itself answers in the customer's language.

## 9. Operating it alone

- **Support**: the product answers its own support number; you take handovers. Target under 30 minutes of your time per customer per month.
- **Daily (10 minutes)**: operator page: failed sends, handover rate, disconnected numbers, LLM spend.
- **Weekly**: review 20 agent turns per industry from tenants who opted in or your demo tenants; add failures to the eval sets.
- **Quarterly (1 Jan, 1 Apr, 1 Jul, 1 Oct)**: Meta rate card, Graph API version, policy changes; update the fee calculator. Restore drill.
- **Incidents**: runbook for Meta outage, Anthropic outage, bad deploy, leaked token, restricted number.
- **Hire trigger**: about 80 to 100 customers or 15 support hours a week.

## 10. Money

**Costs to first paying customer (estimate)**

| Item | Cost |
|---|---|
| Domain, trademark search | $50 to $300 |
| Cloudflare Workers Paid | $5 a month |
| Anthropic API during build, evals and pilots | $30 to $70 a month |
| Meta test and pilot message fees | under $30 a month |
| Legal: templates, plus one hour of advice on data terms | $0 to $500 |
| Claude Code | existing subscription |
| **Total over about 5 months** | **about $400 to $1,200** |

**What a customer pays Meta (say this in every sales conversation).** A busy salon with 30 chats a day has about 900 conversations a month. At 4 to 6 agent messages each that is 3,600 to 5,400 service messages; the first 1,000 are free. In the UAE the rest costs about **$40 to $70 a month**, on top of our plan. Chats that start from a Click-to-WhatsApp ad are free for 72 hours. Buttons and one-reply-per-turn bring the count down; the usage page shows it live. A business with 10 chats a day pays Meta roughly $3 to $13. This makes the real price for the busiest customers closer to $110 to $180 a month, which is still under a part-time receptionist but must not be a surprise.

**Revenue targets** (blended $65 a month): 3 to 5 paying early-access pilots from about week 14 ($200 to $325 MRR), 5 paying strangers within a month of public launch, 25 three months after launch ($1,600), 50 five months after launch ($3,250, about AED 12K), about 210 for AED 50K a month. Setup fees add $150 to $400 per assisted customer.

**Kill criteria**
1. Stage 0: fewer than 3 of 10 owners would pay, or most say Meta's free agent is enough: park.
2. Stage 2: fewer than 3 of 5 pilots agree a price: change industry once, then park.
3. Stage 2: Meta fees are the reason pilots refuse: test a lower-message design or web-chat-first positioning once, then park.
4. Week 26 checkpoint (added with the all-features decision): fewer than 3 pilots paying, or the hours spent are far behind plan: stop adding features and decide again before starting the next block.
5. Six months after public launch: under 25 paying, or monthly churn above 8%, or support above 1 hour per customer a month: hold and rethink.

## 11. Main risks

| Risk | Response |
|---|---|
| Meta's free agent gains calendars and web chat | Lead with outcomes and bookings-per-ad proof; stay close to two industries |
| App Review or business verification is slow or rejected | Start in week 1; submit by week 6; pilots can run on web chat; fallback (c) in section 7 |
| Meta message fees make the total price too high for busy customers | Honest calculator, buttons, one reply per turn, ad-window chats are free; kill criterion 3 |
| All features before launch: about 15 months with no public sales | Paying early-access pilots from week 14, week 26 checkpoint, build order puts the proven industries first |
| Four products, one person | This plan pauses, not TagSure, if hours run out; 10 hours a week doubles the dates |
| Agent makes a costly mistake | Grounding check, button confirmation, evals, first-week review, handover |
| Owner's number disconnects or loses features under coexistence | Checklist before connecting, health alerts, reconnect flow |
| Support load | Hand-onboard the first 10, then self-serve is a Stage 3 gate; no per-tenant code |
| Data incident | Per-tenant databases, encrypted tokens, no content in logs, support grants, runbook |

## 12. Decisions needed from Shadab

1. Product name.
2. First two industries. Recommended: salons and barbers, plus one non-health lead-driven industry (real estate agents or home services). Clinics wait for legal advice.
3. Launch skills. **Decided 14 Dec 2026: all of them (P0).** Pilots still start on Answers, Booking and Lead capture.
4. Prices $39 / $69 / $109 and the setup fee, knowing busy customers also pay Meta $40 to $70.
5. Hours a week for this next to TagSure and ReviewSure. The dates above assume 20.
6. Start Stage 0 now, or wait until TagSure has its first customers. Stage 0 costs about 15 hours and almost no money, and it is the only way to learn whether owners pay when Meta's agent is free.
