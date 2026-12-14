# WhatsApp + web chat AI agent: End-to-end plan

*Version 3.1, 14 Dec 2026 (3.1: takeover review, architecture 15.3). From today to a product with paying customers. Read with `docs/01-architecture.md` (technical design, version 3), `docs/03-feature-map.md` (what the industry offers), `docs/00-market-handover.md` (market, pricing) and `docs/TAKEOVER.md` (what code exists). Owner: Shadab, solo, The Growth Folks. Working name: "the product". Version 1 was reviewed blind and re-timed (version 2). Version 3 merges the decisions of 13 and 14 Dec: the features found in wacrm and in six competitors, the product advisor for online shops, and Shadab's decision that every feature is built before public launch. Version 3 was then reviewed blind by three reviewers; their 45 findings changed the dates, the order and several gates (architecture 15.2). Where this plan and the handover disagree, this plan wins.*

## 1. The plan on one page

> **Scope decision, 14 Dec 2026 (Shadab):** every gap found in the feature check is launch scope (**P0**). The product goes live to the public only when the whole feature set is built. Pilots still run early on the core, because they are tests, not the launch. Only the items marked "Skip" in `docs/03-feature-map.md` and bring-your-own AI key stay out.
>
> **What that costs, after the blind review:** public launch at **about week 90, roughly 21 months** at 20 hours a week (about 12 months at 40). The first estimate of week 64 gave every hour to new build; from the first pilot on, about 6 of the 20 weekly hours go to running what exists (pilots, support, fixes, approvals), and launch preparation needs six weeks, not two.
>
> **Do Stage 0 before more code (added 14 Dec 2026).** Two waves of code and three versions of these documents exist, but none of Stage 0 has been done: no owner conversations, no Meta business verification. Kill criterion 1 (do 3 of 10 owners pay when Meta's agent is free?) is the cheapest test in the whole plan, about 15 hours, and Meta business verification has the longest lead time of anything here. Both start this week; the integration work in Stage 1 can run alongside, but no new feature work starts until the 10 conversations are done.
>
> **State of the code, 14 Dec 2026:** a first version of the core (work packages 1, 2, 4 to 10, 12, 13 and parts of 11, 14, 15, 16) was written on 12 Dec: 324 tests pass in Node, nothing is deployed, and nothing has run against Meta, Cloudflare or the live model. Stage 1 is therefore "make it real", not "write it". The dates are not shortened for this, because the untested half of each package is the slow half.

| Stage | When | Outcome | Gate to pass |
|---|---|---|---|
| **0. Validate and set up** | Weeks 1 to 2 | 10 owner conversations, Meta verification started, name, domain, the spare-number tests | 3 of 10 owners say they'd pay $39+ and that Meta's free agent isn't enough |
| **1. Make the core real** | Weeks 3 to 10 | The six integration steps in `docs/TAKEOVER.md`, staging deploy, WhatsApp on a real number, **App Review submitted by week 6**, evals run live, Answers, Booking and Lead capture verified end to end, deletion, migration walk and one restore drill | A demo tenant books and captures a lead correctly in English and Arabic; App Review is in Meta's queue; the restore drill passed; operator login has two-factor |
| **2. Pilots** | Weeks 11 to 16 | 5 free pilots, onboarded by hand. They start on web chat; WhatsApp is added as soon as Meta allows (section 7) | 3 of 5 pilots make a first payment by day 35 |
| **3. Build the full feature set (P0)** | Weeks 17 to 84, in four blocks | Every remaining work package. Paying pilots stay on as early-access customers | Each block: its packages pass their "done when", its regression and evals pass, its outside approval is granted, and the checkpoint question is answered yes |
| **4. Public launch** | Weeks 85 to 90 | Full regression, security sweep, self-serve signup opens to strangers | 5 paying strangers within a month of opening |
| **5. Grow** | Launch plus 6 months | More industries and countries, agencies | 25 paying 3 months after launch |
| **6. Scale or stop** | Review 6 months after launch | Double down, hold, or park | MRR, churn, support hours per customer |

**Time assumption:** 20 focused hours a week next to TagSure, ReviewSure and CatalogBadge, with Claude Code doing most of the coding. Until the first pilot all 20 go to building. **From week 11, 6 hours a week are reserved for running**: pilot visits and check-ins, support, bug fixes in what is already live, the weekly review of agent turns, approvals and their paperwork. Build dates from week 11 are calculated on 14 hours. At 10 hours a week, roughly double every stage. The things that do not speed up with more coding are Meta's and others' reviews, owner conversations, and testing on real phones.

## 2. Stage 0: validate and set up (weeks 1 to 2)

**Validate (overdue: code exists already, so do these first, this week)**
- [ ] List 30 businesses in one Dubai area across two industries. Recommended: **salons and barbers** (booking) and **one lead-driven, non-health industry such as real estate agents or home services** (lead capture). Clinics are out of version 1 (health-data law, see architecture 10.6).
- [ ] 10 owner conversations. Ask: chats a day, missed chats, no-shows or lost leads a week, have they tried Meta's free agent, what they use now, what they'd pay. Also ask the **onboarding pre-check questions**: is the number on the WhatsApp Business app or personal WhatsApp, is there a Facebook business portfolio, is the number already with another provider, do they use broadcast lists.
- [ ] Test Meta Business Agent yourself on a UAE number with a real price list. Write down exactly what it can't do.
- [ ] Test on your own number (answers open questions in architecture section 14): do greeting and away messages produce echo webhooks, and what does the owner lose when coexistence is switched on.
- [ ] Test on a spare number: can a business's own Meta app use the Cloud API without our App Review, and can it keep the WhatsApp Business app on the same number? (Probably not; this decides WP 19 and what pilots are promised.)
- [ ] Ask each owner whether their business is verified with Meta. Forms and campaigns depend on it.

**Company and accounts**
- [ ] Product name, trademark check, domain.
- [ ] Meta: business portfolio for The Growth Folks, **business verification** (start day 1; it takes days to weeks), developer app with the WhatsApp product, accept the **Tech Provider** terms. Ask Meta support whether pilot businesses can be added as app testers before App Review passes.
- [ ] Cloudflare: product-scoped API token; names `<product>` and `<product>-staging`.
- [ ] Anthropic API workspace with a monthly spend limit. Check zero-data-retention and `inference_geo` for Haiku 5.5.
- [ ] Billing: choose a **merchant of record** (Paddle or Lemon Squeezy) rather than plain Stripe, so that VAT and sales tax worldwide are handled for you. Confirm in writing that the provider allows the setup service and agency invoices; if not, those are invoiced by The Growth Folks directly. Check UAE VAT registration position with the accountant.
- [ ] Resend for email.

**Legal basics (needed for App Review and for customers)**
- [ ] Privacy policy, terms of service, data-processing agreement, acceptable-use policy (no spam, no banned industries, no health data in version 1).
- [ ] **A fixed-fee legal review before the first paying pilot** ($1,500 to $3,000): sending UAE customers' chat content to US processors under the UAE data protection law, the processing terms chain with agencies, marketing consent per launch country, and AI disclosure to end customers.
- [ ] Public list of sub-processors, generated per feature (architecture 10.7): Cloudflare, Anthropic, Meta, the billing provider, Resend, and Google once calendar sync exists.
- [ ] Non-payment policy written down: failed payment retries for 7 days with reminders, then the agent pauses (inbox stays readable), data deleted after 60 days.

**Repo**
- [ ] New private repo. Keep `catalog-chat/` (money-making-main-repository-project PR #2) as reference only; the architecture changed. Add a `CLAUDE.md` with the rules in section 4.

## 3. What gets built: work packages

One work package = one thread = one pull request, tests first. Each has a "done when" that can be checked on a phone. Every package ships behind a per-tenant switch that is off by default. "Code" says what exists today: **first code** means written and passing tests in Node but never run on real services; **none** means design only. **This section is the single source of truth for which package is in which block**; the architecture section for each is in the last column.

**Stage 1, make the core real (weeks 3 to 10)**

| WP | Name | Done when | Code | Arch. |
|---|---|---|---|---|
| 1 | Skeleton: Worker, Control D1, TenantDO, CI, staging, content-free turn events | Create a tenant and see an empty inbox on staging | First code | 4 |
| 2 | **Meta slice**: webhook split per entry with R2 journal, send a message, create a template, Embedded Signup with Meta-verified binding, token vault | Your own number receives and answers a fixed reply; a second test business connects through Embedded Signup; a replayed webhook causes no duplicate; a body with two entries reaches two tenants | First code | 4.1, 6.1 |
| 3 | **App Review submission** for WhatsApp: screencasts, privacy policy, permissions | Submitted to Meta by week 6 | Needs a person | 2 |
| 4 | Auth and team: magic link, server-side sessions, roles, **two-factor for the operator** | Owner invites an agent; agent can't open billing; removing them closes their session at once | First code | 4.1, 9.5 |
| 5 | Knowledge: items, FAQs, hours, policies, CSV import | Upload a price list; edit an item | First code | 5 |
| 6 | Web chat widget and live inbox | A message on a test site reaches the inbox in about a second, both ways, on two phones | First code | 4.5 |
| 7 | Agent runtime: ingest routing, debounce, journaled turn with staged effects, commit fence, send-time re-check, Answers skill, grounding check, AI disclosure | Three quick messages get one correct reply within the latency target; killing the Worker mid-turn causes no duplicate reply or duplicate lead; a staff reply during a turn cancels the agent's draft | First code. To fix: staged effects, send-time fence and time-to-live, no re-send after a timeout or an interrupted send, alarm re-arm, AI disclosure; reply time measured for answer-only and tool turns (TAKEOVER, "Code against version 3") | 4.2, 5 |
| 8 | Booking skill: staff, resources, slots, holds, single-use button confirmation, change and cancel, reminder template | 20 simultaneous attempts on one slot give exactly one booking; no booking without the customer's button tap; an old Confirm button does nothing; a reminder goes out 24 hours before | First code (reminder template parameters to fix first, see TAKEOVER) | 4.2, 5.4 |
| 9 | Handover, modes, echo handling, auto-resume | "I want a person" alerts staff within 10 seconds; an owner reply from the phone app pauses the agent; an auto-greeting does not | First code | 4.2, 6.1 |
| 10 | Simulator and platform eval runner | Owner chats with their own agent before connecting WhatsApp; a failing platform test set blocks a release | First code; 118 eval cases never run live | 5.4 |
| 12 | Web-to-WhatsApp link by one-time code, one-way; verified versus unverified contacts | A web visitor cannot see or change a booking until WhatsApp confirms with a Yes button; a forwarded link gives the sender nothing | First code. Today a redeemed code merges the web visitor into the WhatsApp contact with full rights at once, which is the forwarded-link attack; make it one-way first | 6.1 |
| 13 | Lead capture skill and leads view, `request_phone` for username users | A lead with all required fields reaches the owner in the app and on WhatsApp | First code | 5.3 |
| 18a | Tenant and customer deletion, migration walk with per-tenant release, tombstone log, first restore drill | A demo tenant is deleted and a late webhook does not recreate it; a demo tenant is restored and reconciled from the runbook without re-sending anything | None | 10.9, 11 |

**Stage 2, alongside the pilots (weeks 11 to 16)**

| WP | Name | Done when | Code | Arch. |
|---|---|---|---|---|
| 11 | Pilot hardening: opt-out, payment-method and business-verification checks, 800-free-message alert, connection health, basic report, minimal operator page, overdue-alarm check | A pilot's month-end numbers come from the product, not a spreadsheet | Partly | 6.1, 4.2 |
| 25 | Inbox essentials: assign, internal notes, labels, quick replies, snooze, after-hours setting, push alerts, AI badge | Two staff share the inbox on phones without answering the same chat twice; an alert arrives when a chat needs a person | None | 8.2 |
| 15a | Billing, first slice: provider account, one plan, a hosted checkout link, the non-payment pause applied by hand | A pilot pays its first month through a link and gets a tax-correct receipt | Partly (provider is a stub) | n/a |
| 19 | Own-app connection mode, **only if the Stage 0 spare-number test shows it is worth it** | A pilot connects a new or moved number with its own Meta app and a forged webhook for that channel is rejected | None | 6.2 |

**Block A (weeks 17 to 33): what a paying salon or agent needs**

| WP | Name | Done when | Code | Arch. |
|---|---|---|---|---|
| 14 | Industry templates; price-list import from photo or link with owner approval | A new salon tenant is ready to test in 10 minutes | First code, import not wired | 7.1, 8.13 |
| 15 | Billing and limits, complete: plans, trial, usage caps, dunning, automatic non-payment pause | A recruited tester who has had no contact with you signs up on staging, connects and pays | Partly | n/a |
| 16 | Self-serve onboarding: pre-checks, coexistence checklist, business-verification step, plain-language Meta errors | The same kind of tester connects a number with no call | Partly | 6.1, 6.2 |
| 24 | Contacts: list, search, tags, notes, custom fields, history, CSV import and export, merge, saved filters | An owner finds a customer by name, sees their chats, bookings and leads, and imports 200 contacts from a file, none of them opted in | None | 8.1 |
| 20 | Lead pipeline board | A lead moves from new to won on a phone and the report shows leads by stage | None | 8.3 |
| 17 | Ad source report | Report shows bookings and leads per ad | None | 6.1 |
| 29 | Dashboard and customer rating | A pilot's monthly review uses only this screen | None | 8.4 |
| 26 | Growth tools: WhatsApp link, QR code and chat button, each with a source tag | A QR on the shop door opens a chat and the report shows chats from "door QR" | None | 6.2 |
| 28 | Knowledge from a website | A salon's site becomes 10 approved FAQs in five minutes | Partly (`src/setup`) | 8.13 |
| 32 | Two-factor login for owners, owner data export, audit log view, the role table | An owner turns on an authenticator app; an agent cannot create an API key or export | None | 9.5 |
| 45 | Launch material: website with a page per industry, fee calculator, public demo, help articles in English and Arabic, status page, incident runbook | A stranger understands the price including Meta's fees without talking to you | Site and calculator: first code | n/a |

**Block B (weeks 34 to 49): stronger booking and lead capture**

| WP | Name | Done when | Code | Arch. |
|---|---|---|---|---|
| 36 | Google Calendar sync, both ways. **Thin slice first (weeks 34 to 35), then submit Google's verification** | A booking appears in the staff member's Google Calendar, a busy event there blocks the slot, and our own event does not block itself | None | 8.6, 6.5 |
| 30 | Deposits and payment links in chat | A booking is confirmed only after the provider's signed webhook; a payment after the hold expired raises "refund due" for a person | None | 8.6, 6.5 |
| 35 | Voice notes in | A customer's Arabic voice note gets a correct text reply; the transcript shows in the inbox | None | 6.2 |
| 27 | AI help for staff: suggest a reply, summarise, translate | A staff member answers an Arabic chat with a suggested reply they edited | None | 8.14 |
| 33 | WhatsApp native forms | A verified business's lead form is completed inside WhatsApp in one screen; an unverified business is told what to do | None | 6.2 |
| 37 | Conversion events to Meta | A booking that came from an ad shows as a conversion in Meta Events Manager for a test account | None | 8.12 |
| 44 | Round-robin assignment and a calendar per location | Two branches of one salon each show their own slots; new chats rotate between two staff | None | 8.5 |

**Block C (weeks 50 to 63): new channels and everything others plug into**

| WP | Name | Done when | Code | Arch. |
|---|---|---|---|---|
| 31 | Instagram DMs and Messenger. **Thin slice first (weeks 50 to 51), then the second Meta App Review submission** | An Instagram DM is answered by the same agent, appears in the same inbox, and cannot read a booking made on WhatsApp | None | 6.3 |
| 21 | Public API keys and outbound webhooks | A revoked key stops working at once; a booking fires a signed webhook with an event id; a webhook URL pointing at a private address is refused; a retried write returns the first result | None | 9.1, 9.2 |
| 23 | MCP server over the public API | Claude lists today's bookings read-only; a price change through MCP waits for the owner's approval in the app | None | 9.3 |
| 22 | Agency accounts and white label | An agency creates two client businesses, sees both, and neither client can see the other | None | 9.4 |
| 41 | Custom actions | An owner adds an order-lookup action by settings only, on a host they verified; it answers a verified customer and refuses an unverified one | None | 7.3 |

**Block D (weeks 64 to 84): online shops, campaigns, flows**

| WP | Name | Done when | Code | Arch. |
|---|---|---|---|---|
| 34 | Product advisor: catalog sync and `recommend_products` with product cards. **Shopify thin slice first (weeks 64 to 66), then Shopify's review if a public app is chosen** | "A gift under 200 AED for my mother" returns three in-stock products with correct prices on WhatsApp and on the website, and each click is counted | None | 8.7 |
| 38 | Catalog, cart and orders, with Shopify | A customer builds a cart in chat, pays on the shop's checkout, and the confirmation arrives in the chat that built the cart, only after the shop's webhook | None | 8.8 |
| 40 | Order status | "Where is my order?" from the chat that placed it returns the status; a different number asking about that order gets nothing | None | 8.9 |
| 39 | Quotes | The agent collects the job details and the owner sends a priced quote the customer accepts by button | None | 8.10 |
| 42 | Broadcasts, follow-up campaigns, review requests, template manager | A campaign goes only to opted-in contacts, shows its Meta cost before sending, resumes after an interruption without double sending, and an opt-out is honoured at once | None | 8.11 |
| 43 | Visual flow builder | An owner builds a three-step flow with a condition on a phone-sized screen; it runs once per trigger, the agent stays silent while it runs, and "stop" still works inside it | None | 7.2 |

**Every block ends with its own exit task:** regression of everything built so far, the eval sets for that block's skills in English and Arabic, and a cross-tenant sweep of the new routes. A block is not done until that passes.

**Stage 4, public launch (weeks 85 to 90):** full regression, a security sweep across all routes, every outside approval granted, two case studies from pilots, signup opened to strangers at 10 businesses a week.

**Dates.** Blocks A to D are about 48 weeks of build at 20 hours a week (my estimate, package by package), stretched to 68 weeks because 6 hours a week go to running the product. Public launch is **about week 90, roughly 21 months from the start**; at 40 hours a week about 12 months. More parallel coding sessions shorten the coding but not your review, the phone testing, or the outside approvals. Treat the dates of blocks C and D as plus or minus 30%.

**Outside approvals.** Each one needs a working slice to show the reviewer, so each is "thin slice, submit, build the rest while it is reviewed", as with WhatsApp. An approval that has not been granted blocks the launch, not the build.

| Approval | Thin slice | Submit | Needed by |
|---|---|---|---|
| Meta business verification and App Review for WhatsApp | WP 2 | Weeks 1 and 6 | Pilots on WhatsApp |
| Google OAuth verification, Calendar scope | Weeks 34 to 35 | Week 36 | End of block B |
| Payment provider for deposits, per launch country | Choose in week 30 | Account opened by week 34 | WP 30 |
| Meta App Review, second submission: Instagram, Messenger, events | Weeks 50 to 51 | Week 52 | End of block C |
| Shopify (only if a public app is chosen; open question 12) | Weeks 64 to 66 | Week 67 | Launch |

**Checkpoint at the end of each block (weeks 33, 49, 63).** Two questions, both must be yes before the next block starts: are at least 3 pilots still paying and using it, and **is one named real business waiting for the next block** (an agency before block C, an online shop before block D, ideally a CatalogBadge customer)? Block D especially is built for a customer the pilots do not represent; without a design partner it would reach launch untested by any real user. **Rule: block D does not start without a named online shop that has agreed to use it.** If there is none at week 63, block D moves after launch and the launch date is recalculated without it; that is Shadab's call at the checkpoint, made with this rule in front of him.

**Risk Shadab accepted with the all-features decision.** Nobody outside the pilots can buy for about 21 months. The review's advice, and mine, is to open sales after block B (about week 49) and build blocks C and D with paying customers and design partners; that is a decision for Shadab (section 12).

**Still cut:** per-conversation objects, extra queues, coexistence history sync, an AI gateway, a second LLM provider, per-tenant evals that block publishing, a full operator console, native mobile apps, and everything marked "Skip" in the feature map. The first 10 customers are onboarded by hand.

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

**Pilots (weeks 11 to 16)**
- 5 pilots, 30 days free, price agreed up front, onboarded by you in person. At least one is lead-driven; lead capture is live before they start. The first payment, through the WP 15a link, is due by day 35.
- **WhatsApp for pilots depends on Meta.** In order of preference: (a) App Review has passed and they connect through Embedded Signup; (b) Meta confirms pilots can be added as app testers; (b2) the pilot connects a new or moved number through its **own Meta app** (architecture 6.2), if the Stage 0 test shows that works; it cannot keep the WhatsApp Business app on that number; (c) the pilot runs web chat only until (a) is real. Registering other businesses' numbers under our own account is not done: it risks display-name rejection and a policy flag. Decide per pilot; do not promise WhatsApp on their main number before (a) or (b) is real.
- Before connecting: coexistence checklist (greeting and away messages off, Meta's own agent off, broadcast lists will stop, open the phone app at least every two weeks) and a payment method on their WhatsApp account.
- Weekly 15-minute check-in; day-25 conversion call with numbers from the basic report (WP 11).
- A small Click-to-WhatsApp ad per pilot (AED 300 to 500 of their budget) once WhatsApp is live, to show bookings per ad.

**Public launch (weeks 85 to 90, after every P0 work package is done)**
- [ ] App Review passed, Embedded Signup live for strangers (10 businesses a week at first).
- [ ] Website, fee calculator, live demo, help articles, status page and runbook (WP 45, built in block A, refreshed here).
- [ ] 2 case studies with real numbers.
- [ ] Every P0 work package passes its "done when" on staging; packages the pilots can use are also checked with them, and blocks C and D with their design partners.
- [ ] Every outside approval in section 3 is granted.
- [ ] Self-serve signup, trial, billing, help articles for the top 10 questions in English and Arabic.
- [ ] Support WhatsApp number running on the product itself.
- [ ] Status page and incident runbook.

## 8. Getting customers

| Channel | When | Detail |
|---|---|---|
| In person, one Dubai area | Stages 0 to 3 | Demo on your phone with their own price list |
| TagSure and CatalogBadge customers | Stage 2 onward | "Your ads now turn into bookings on WhatsApp" |
| Click-to-WhatsApp ads for the product itself | From public launch | The ad opens a chat with our own agent, which books a demo |
| SEO by industry and country | From block A onward | "WhatsApp booking for salons", "Meta Business Agent alternative", in English, Arabic, Spanish, Portuguese |
| Agencies and resellers | Recruit during block C (WP 22), sell from public launch | Agency plan with white label (WP 22); 20 to 30% recurring or volume pricing |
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
| Legal templates | $0 to $500 |
| Claude Code | existing subscription |
| Fixed-fee legal review before the first paying pilot | $1,500 to $3,000 |
| **Total to first paying pilot (about 4 months)** | **about $1,900 to $4,200** |
| **Total to public launch (about 21 months)**, same monthly items plus test accounts at a payment provider, Shopify and Google | **about $3,300 to $5,800** |

**What a customer pays Meta (say this in every sales conversation).** A busy salon with 30 chats a day has about 900 conversations a month. At 4 to 6 agent messages each that is 3,600 to 5,400 service messages; the first 1,000 are free. **Templates are extra and never free**: one reminder per booking (say 300 a month) is charged at the utility rate, so confirmations inside an open chat are sent as normal messages, not templates. In the UAE the rest costs about **$40 to $70 a month**, on top of our plan. Chats that start from a Click-to-WhatsApp ad are free for 72 hours. Buttons and one-reply-per-turn bring the count down; the usage page shows it live. A business with 10 chats a day pays Meta roughly $3 to $13. This makes the real price for the busiest customers closer to $110 to $180 a month, which is still under a part-time receptionist but must not be a surprise.

**Revenue targets** (blended $65 a month): 3 to 5 paying early-access pilots from about week 16 ($200 to $325 MRR), 5 paying strangers within a month of public launch, 25 three months after launch ($1,600), 50 five months after launch ($3,250, about AED 12K), about 210 for AED 50K a month. Setup fees add $150 to $400 per assisted customer.

**Kill criteria**
1. Stage 0: fewer than 3 of 10 owners would pay, or most say Meta's free agent is enough: park.
2. Stage 2: fewer than 3 of 5 pilots make a first payment by day 35: change industry once, then park.
3. Stage 2: Meta fees are the reason pilots refuse: test a lower-message design or web-chat-first positioning once, then park.
4. Block checkpoints at weeks 33, 49 and 63 (added with the all-features decision): fewer than 3 pilots paying and using it, no named business waiting for the next block, or the hours spent are far behind plan: stop adding features and decide again before starting the next block.
5. Six months after public launch: under 25 paying, or monthly churn above 8%, or support above 1 hour per customer a month: hold and rethink.

## 11. Main risks

| Risk | Response |
|---|---|
| Meta's free agent gains calendars and web chat | Lead with outcomes and bookings-per-ad proof; stay close to two industries |
| App Review or business verification is slow or rejected | Start in week 1; submit by week 6; pilots can run on web chat; fallback (c) in section 7 |
| Meta message fees make the total price too high for busy customers | Honest calculator, buttons, one reply per turn, ad-window chats are free; kill criterion 3 |
| All features before launch: about 21 months with no public sales | Paying early-access pilots from week 16, a checkpoint and a design partner for each block, build order puts the proven industries first; option to open sales after block B (decision 7) |
| Running the product eats the build hours | 6 of 20 hours a week reserved for running from week 11; dates calculated on the rest |
| Shopify may force its own billing on a public app | Per-shop custom app for the first shops; decide before block D (architecture open question 12) |
| Small businesses are often not verified with Meta, which blocks forms and limits campaigns | Checked in Stage 0 conversations and onboarding; guided verification step; said in sales material |
| Four products, one person | This plan pauses, not TagSure, if hours run out; 10 hours a week doubles the dates |
| Agent makes a costly mistake | Grounding check, button confirmation, evals, first-week review, handover |
| Owner's number disconnects or loses features under coexistence | Checklist before connecting, health alerts, reconnect flow |
| Support load | Hand-onboard the first 10, then self-serve is a launch gate; no per-tenant code |
| Data incident | Per-tenant databases, encrypted tokens, no content in logs, support grants, runbook |

## 12. Decisions needed from Shadab

1. Product name.
2. First two industries. Recommended: salons and barbers, plus one non-health lead-driven industry (real estate agents or home services). Clinics wait for legal advice.
3. Launch skills. **Decided 14 Dec 2026: all of them (P0).** Pilots still start on Answers, Booking and Lead capture.
4. Prices $39 / $69 / $109 and the setup fee, knowing busy customers also pay Meta $40 to $70.
5. Hours a week for this next to TagSure and ReviewSure. The dates above assume 20.
6. Start Stage 0 now, or wait until TagSure has its first customers. Stage 0 costs about 15 hours and almost no money, and it is the only way to learn whether owners pay when Meta's agent is free.
7. **Open sales after block B (about week 49) or only after everything (about week 90)?** Decided on 14 Dec: everything first. The blind review, the takeover review and I recommend opening after block B and building blocks C and D with paying customers; the plan works either way because every package is behind a switch. **The decision is taken again at the block B checkpoint (week 49)** with the pilots' numbers in hand, because by then the cost of waiting another 41 weeks for public sales is known, not estimated.
