# WhatsApp + web chat AI bot for small businesses: Handover

*Written 12 Dec 2026 so this idea can move to its own project. Paste this into the new project, or point the new project at this file. Working name below is "the bot"; no product name has been chosen yet.*

> **Update, later on 12 Dec 2026.** Two companion documents now exist: `WHATSAPP_AI_BOT_ARCHITECTURE.md` (technical design, version 2, after three blind reviews) and `WHATSAPP_AI_BOT_MASTER_PLAN.md` (end-to-end plan). **They replace this file's tech architecture, MVP scope, build length and dates.** Realistic time to a self-serve product is about 5 months at 20 hours a week, not 6 to 8 weeks. This file remains the source for market, pricing and product shape.

## What it is (one paragraph)

An AI assistant that answers a small business's customers on **WhatsApp and on its website**, using only that business's own data (services, prices, hours, FAQs), **books appointments into a real calendar**, sends reminders, and hands the chat to a person when it should. Every conversation lands in one shared inbox. Priced **$39 to $109 a month** (AED 149 to 399), AI included at a flat price.

- Company: **The Growth Folks** (UAE, SHAMS licence). Separate product from TagSure, ReviewSure and CatalogBadge. **Not a ReviewSure module** (Shadab, 28 Nov 2026).
- Owner: Shadab (GitHub `shadabkhansir`). Solo. Strong on GTM, GA4, Meta and Google Ads; builds on Cloudflare serverless.
- Status: **idea / brainstorming stage.** Ranked #1 in `plans/fastest-to-money-ranking.md`. Draft code (`catalog-chat/`: bot, search, booking, WhatsApp in/out, reminders) exists in money-making-main-repository-project PR #2. Nothing launched, no customers.
- Market: **global**, not Gulf-only (project rule since 28 Nov 2026). First pilots can still be in Dubai because that is where Shadab can sell in person.

## Read this first: what changed since the 27 Nov plan

The plans in `plans/1-saas-whatsapp-bot/` (business-research PR #1) were written on 27 Nov 2026. Two facts change the strategy and were not in them. Both were checked on the web on 12 Dec 2026.

1. **Meta now ships its own AI agent for small businesses, for free.** *Meta Business Agent* launched globally on 3 June 2026 inside the WhatsApp Business app (also Instagram and Messenger). It answers from the business's catalogue, website, Facebook Page and past chats, books appointments, qualifies leads and hands over to a person. It is free up to an unpublished monthly allowance; more replies need a **Meta One** plan (from $14.99, then $49.99, $149, $499 a month; launched 15 Sep 2026, still "limited testing", prices vary by country). On the Cloud API it costs $2 per million tokens, which Meta puts at about 4 to 5 cents per reply. Meta claims over a million businesses use it.
   - **Consequence:** "an AI that answers your WhatsApp" is no longer something a small business pays $40 to $110 for. Meta gives it away. The 27 Nov selling point ("grounded in your data, answers on its own, hands over") is now Meta's default.
   - **Where Meta's agent is weak (our opening):** the app version uses the WhatsApp catalogue only and **connects to no outside system** (no real calendar with staff and chairs, no booking database, no CRM); **no website chat**; limited control over answers; reported to sometimes reply in the wrong language; loses context after a human takes over; not available in every market; and on the API version some categories, **health included**, are excluded. Sources: syncxperts.com and flowup.agency summaries citing Meta's newsroom and 360dialog's known-limitations page (third-party, verify in the app).
2. **WhatsApp replies are no longer free.** Since **1 Oct 2026** Meta charges for free-form service replies after the **first 1,000 per business number per month**, at the market's utility rate, and charges utility templates sent inside the 24-hour window again. The 27 Nov cost table assumed replies inside 24 hours were free. That is now wrong for any busy business. Rates (Meta rate card from 1 Oct 2026, as reproduced by reflektlab.ai, checked 5 Nov and updated 7 Dec 2026):

| Market | Marketing | Utility / authentication / service (after 1,000 free) |
|---|---|---|
| US, Canada | $0.0250 | $0.0034 |
| UAE | $0.0576 | $0.0157 |
| Saudi Arabia | $0.0576 | $0.0107 |
| India | $0.0118 | $0.0014 |
| UK | $0.0635 | $0.0220 |
| France | $0.0859 | $0.0300 |
| Germany | $0.1365 | $0.0550 |
| Brazil | $0.0625 | $0.0068 |
| Mexico | $0.0397 | $0.0085 |

   Still free: incoming messages; the first 1,000 service replies per number per month; everything in the window after a customer comes from a **Click-to-WhatsApp ad** (Meta's own agent is charged even there). Meta changes rates only on 1 Jan, 1 Apr, 1 Jul, 1 Oct. India accounts must bill in INR from 1 Jan 2027.

3. **AI policy is fine for us.** Since 15 Jan 2026 Meta bans *general-purpose* AI assistants (ChatGPT-style products) on the WhatsApp Business API. A business's own bot answering about its own services and bookings is explicitly allowed. Meta has started enforcing (a French startup, Twin, was given 30 days to leave). **Rule for the product:** the bot must stay on the business's topics and politely refuse everything else.

## The new pitch (proposed, not tested)

Not "AI answers your WhatsApp" (Meta does that free) but **"fewer no-shows and more bookings, on WhatsApp and your website, in one inbox."**

What a business gets that Meta's free agent does not:
- **Bookings into a real calendar**: several staff or chairs, durations, buffers, no double bookings; cancel and reschedule by message.
- **Reminders and confirmations** 24 hours before, with a no-show count in the monthly report.
- **Website chat and WhatsApp in one inbox**, with staff take-over and hand-back that keeps the context.
- **Control and accuracy**: answers only from the price list the owner approved; never invents a price; topics it must not touch (medical advice, refunds) always go to a person.
- **A monthly report that proves value**: messages answered, bookings made, after-hours bookings, no-shows avoided. This is what stops churn.
- **Works with Meta, not against it**: WhatsApp *coexistence* lets the owner keep the WhatsApp Business app on their phone while the bot runs through the API on the same number.

Honest test of the pitch: if 5 pilot owners say "Meta's free one is good enough", the idea is weak at this price. That is kill criterion #1 below.

## Product shape: one core, switchable skills, industry templates (Shadab's direction, 12 Dec 2026)

Shadab's definition of the product: **WhatsApp chat plus normal web chat, with an AI agent that can do many things for a client, customised business by business.** It is broader than a booking bot. The plan below keeps that breadth without turning into custom agency work. Where later sections say "booking receptionist", read it as the first skill and the first sales pitch, not the whole product.

**Three layers**

1. **Core (same for every customer):** WhatsApp + web chat, one shared inbox, an AI agent that answers from the business's own data, handover to staff, monthly report.
2. **Skills (switched on per business).** Each skill is a set of agent tools, its data tables and a settings page:
   - **Answers**: FAQs, prices, hours, policies (always on).
   - **Booking**: calendar, staff, reminders, reschedule.
   - **Catalog and orders**: product questions, stock, taking an order, COD confirmation (the `catalog-chat` draft already has catalog search).
   - **Lead capture**: asks the qualifying questions, scores the lead, sends it to the owner or a sheet (real estate, clinics, B2B services).
   - **Quotes**: collects details and photos, returns a price range or passes to staff.
   - **Order status and after-sales**: "where is my order", returns, complaints routing.
   - **Follow-ups**: reminders, "time for your next visit", review request, payment link.
3. **Customisation without code:**
   - **Industry templates** (salon, clinic, real estate, restaurant, online shop, tutor, car service) that pre-set the skills, tone, rules and fields.
   - **Custom fields and rules** per business (what to ask, what never to say, when to hand over).
   - **Custom actions**: the agent can call a webhook, Google Sheet or the business's own system when a rule fires. This covers the "my business is different" cases.

**The rule that keeps it a product:** customise by settings, never by code for one client. If a client needs something new, build it as a skill or action every customer can use, or say no.

**Build order:** core + Answers + Booking + Lead capture first (covers most service businesses, and the draft code has most of it), then Catalog and orders, then the rest as customers ask.

**Selling:** one product, but sold by industry page ("for salons", "for clinics", "for real estate"). "An AI agent that does many things" is too vague to buy; "never miss a booking" or "every lead answered in 10 seconds" is not.

**Plans map to skills:** Starter = core + 1 skill; Growth = 3 skills; Pro = all skills + custom actions. Optional **done-for-you setup**, $149 to $399 one-off, for owners who want it configured for them (Zoe charges $400). It brings cash early and is still only configuration.

**Risk to watch:** breadth is where a solo founder drowns. Each new skill is more to support in every language. Hold the line at three skills (Answers, Booking, Lead capture) until 20 customers pay. Follow-up campaigns ("time for your next visit", review requests) are marketing templates under Meta's rules, need opt-in and cost more, so they also wait.

## How to be the best in our class (added 12 Dec 2026, after reading the reference repos)

**The class we can win:** *the AI booking receptionist for appointment businesses, on WhatsApp and the website.* Not "WhatsApp platform" (WATI, respond.io and Meta own that) and not "AI chatbot" (Meta gives it away).

**What the open-source projects show.** I read the READMEs of the inboxes (`gokapso/whatsapp-cloud-inbox`), gateways (`watahub`, `euron-open-whatsapp-gateway`, `open-bsp-api`), booking bots (`Mulaudzi1/whatsapp-booking-bot`, `kisinja/nails-bot-server`) and Workers agents (`whatsapp-fitness-agent`, `waflare`). Each does one layer well. **None joins the layers for a non-technical owner.** The gateways and inboxes are developer or campaign tools with no booking. The booking bots are single-business projects with no inbox, no web chat and no self-serve setup; one handles only one chair. That joined-up product, set up in minutes by a salon owner, is the gap.

**Seven things that would make it the strongest in that class** (source of the idea in brackets):

1. **A booking engine that is never wrong.** Several staff and chairs, service durations, buffers, minimum notice; a short **hold** on the slot while the customer confirms; the slot **re-checked at confirmation** so two customers can't take it; reschedule and cancel by message. Promise "zero double bookings" and test it with a race test. (booking-bot, nails-bot)
2. **Replies like a good receptionist.** Customers send three short messages in a row; **collect the burst and answer once**, completely. It reads as human and it halves Meta's per-message bill. Understand **voice notes** (Workers AI Whisper), which Gulf, Indian and Latin American customers use constantly. (fitness-agent, waflare)
3. **Ten-minute setup with no Meta account needed to try it.** Owner pastes an Instagram link, website or a photo of the price list; AI builds the services table for them to approve. A **simulator** lets them chat with their own bot before connecting WhatsApp. The same simulator is the sales demo. Then one-click Embedded Signup with coexistence. (booking-bot simulator, euron Meta stand-in, watahub one-call connect)
4. **Trust controls an owner can understand.** Never invents a price. "Fix this answer" on any bot reply teaches the bot. Handover **pauses the bot for that chat and resumes automatically** after a few hours if staff forget. A built-in test set of trick questions (off-topic, discounts, medical, prompt injection) run on every settings change. (nails-bot escalation, waflare guardrail tests)
5. **Proof of money, from ad to booking. This is the unfair advantage.** Capture the **Click-to-WhatsApp ad referral** on the first message, tie it to the booking, and report "this ad produced 14 bookings worth AED 4,200". Later send the booking back to Meta as a conversion so the ads optimise for bookings, not chats. No repo, no Dubai rival and not Meta's free agent does this end to end, and it is exactly Shadab's skill set (ads plus tracking; TagSure cross-sell). (watahub and waflare capture the referral; nobody closes the loop)
6. **Number health watch.** Show quality rating, messaging tier and template status; alert the owner before a number is restricted; honour STOP/opt-out automatically. Owners fear losing their WhatsApp number more than anything. (euron gateway)
7. **Built to be run by one person.** A content-free timeline per message (received, model step, tool, reply sent) for debugging without reading chats; duplicate-safe webhooks by Meta message id; routes that refuse to run with a missing secret; an operator view of every customer's connection state. (fitness-agent, watahub, euron)

Also worth taking: `euron-open-whatsapp-gateway/docs/meta` is a full guide to Meta app setup, business verification and App Review, including screencast scripts. Use it for the Tech Provider application.

**Candid limits.** Every feature above can be copied, and Meta can add calendars to its free agent. Features 1 to 4 make the product good; only **5 (ad-to-booking proof) plus niche focus and distribution** are hard for others to match. Don't build all seven before selling.

**What this changes in the MVP.** Add to the first version: burst batching, slot hold and re-check, the simulator, price-list import, auto-resume after handover, and storing the ad referral (it is one field). The build length is now set in the master plan (core in about 6 weeks after setup, pilots after that), not the old 6-week plan. Voice notes, conversion events to Meta, number health and deposits come after the first 5 paying customers.

## Ideal customer (ICP)

**Appointment-based small businesses** with 2 to 15 staff, 30+ WhatsApp chats a day, and a no-show problem. Single owner who decides alone.

| Segment | Why it fits | Price tolerance at $39 to $109 | Order |
|---|---|---|---|
| Salons, barbers, nail and beauty studios | Many chats, no-shows cost money, owner decides alone | Good in GCC, UK, EU, US; weak in India | 1st (Dubai pilots) |
| Aesthetic, dental, physio clinics | High value per booking; Meta's API agent excludes health | Good | **Not in version 1.** UAE health-data law restricts processing outside the UAE and our model provider is in the US; needs legal advice first |
| Real estate agents, home services (lead-driven, no health data) | Every missed lead is lost money; lead capture skill | Good | 2nd |
| Tutors, driving schools, fitness studios | Booking plus FAQs, lots of after-hours questions | Medium | 3rd |
| Real estate agents | Leads at all hours, viewing bookings | Good, but different flow | Later |

**Countries, global view.** WhatsApp-first markets where $39 to $109 is affordable: GCC, UK, Spain, Italy, Germany, Netherlands, Brazil and Mexico (upper end of SMBs), US Hispanic businesses, South Africa. **India is huge but will not pay $39+** (AiSensy starts at ₹1,500/month); treat India as a later, cheaper plan or skip. Beachhead: Dubai in person for pilots (Shadab is there), then self-serve in English, Arabic, Spanish and Portuguese.

## MVP scope

**Superseded by the master plan (work packages) and architecture version 2.** Kept for history: reuse `catalog-chat/` from PR #2 as reference and the old build plan in `plans/1-saas-whatsapp-bot/build-plan.md`. Changes in this handover are marked **(new)**.

**In the MVP**
- Bot answers from the business's data; refuses off-topic questions **(new: required by the Jan 2026 AI policy)**.
- WhatsApp on the business's own number via Meta **Embedded Signup with coexistence (new)**, plus a one-line website chat box.
- Own booking calendar: staff/chairs, durations, cancel and reschedule by message.
- 24-hour reminders (utility template) and booking confirmations.
- Shared inbox: Needs a person / Bot handling / Closed; take over, hand back, internal note.
- Owner alerts on WhatsApp when a chat needs a person.
- Settings: services and prices (table or CSV), hours, FAQs, blocked topics, chat box look, team.
- **Reply-efficient bot (new):** one complete reply instead of three short ones. Every outbound message now costs money after 1,000 a month.
- Monthly value report (moved up from "next" because it is the answer to "why not Meta's free one").
- 14-day trial, Stripe billing, usage limits.

**Next (after 5 paying customers)**: Google Calendar two-way sync, Instagram DMs, review request after a visit (link only; ReviewSure stays separate), deposits by payment link, Spanish and Portuguese onboarding.

**Skip**: broadcasts and marketing campaigns (Meta marketing rates are high and it is a different product), flow builder, ticketing, email channel, CRM pipelines, native app, custom work for one customer.

## Pricing tiers and unit economics

Prices in USD for a global market; AED shown because pilots start in Dubai. This settles the open pricing decision from the 27 Nov plan in favour of the higher version (Shadab asked for $40 to $110).

| Plan | Price / month | AI replies included | Includes |
|---|---|---|---|
| **Starter** | **$39** (AED 149) | 1,000 | 1 WhatsApp number + web chat, AI answers, booking for 1 calendar with confirmations and 24-hour reminders, handover, 2 seats |
| **Growth** | **$69** (AED 249) | 3,000 | Up to 5 staff calendars, 3 skills, monthly report with bookings per ad, 5 seats |
| **Pro** | **$109** (AED 399) | 8,000 | Unlimited calendars, 2 numbers or locations, Google Calendar sync, priority support |

Extra replies about $1 per 100. Yearly plan: 2 months free. Free setup for the first 20 customers.

**Decision (proposed): Meta's WhatsApp fees are paid by the business, directly to Meta.** The business adds a card in Meta's billing during Embedded Signup (this is how Zoe and most platforms do it). Reason: the same busy customer costs about $5 a month in Meta fees in India and about $190 in Germany (table below). Bundling them would wreck margins in expensive markets. Our price covers software and AI only.

**Our cost per customer per month** (estimates; check in the pilot):

| Cost | Starter | Growth | Pro | Notes |
|---|---|---|---|---|
| AI (Claude Haiku 5.5) | ~$1 | ~$3 | ~$8 | $0.10 / $0.50 per million input/output tokens; ~$0.001 per reply allowing for tool calls and ~4K tokens of business data per turn |
| Cloudflare | ~$0.3 | ~$0.5 | ~$1 | Workers paid plan $5/month total covers the first hundreds |
| Payment fees (~3.5% + $0.30; about 5% + $0.50 with a merchant of record that handles VAT worldwide) | ~$1.7 | ~$2.7 | ~$4.1 | Stripe figures shown |
| **Total** | **~$3** | **~$6** | **~$13** | |
| **Gross margin** | **~92%** | **~91%** | **~88%** | before Shadab's time |

AI is now almost free; the real costs are **Meta's fees (paid by the customer, but they make the total cost of ownership look higher than Meta's own agent)** and **Shadab's support time**. One hour of support per Starter customer per month wipes out most of its margin, so self-serve setup is not optional.

**What the customer actually pays Meta (corrected after review; the first version understated it 3 to 4 times).** Meta counts every delivered message, not every conversation. A busy salon with 30 chats a day has about 900 conversations a month; at 4 to 6 agent messages each that is 3,600 to 5,400 service messages, of which 1,000 are free.

| Customer | Messages a month | UAE | UK | Germany | US | Brazil | India |
|---|---|---|---|---|---|---|---|
| Quiet (10 chats a day) | about 1,500 | $8 | $11 | $28 | $2 | $3 | $1 |
| Busy (30 chats a day) | about 4,500 | $55 | $77 | $193 | $12 | $24 | $5 |

Chats that start from a Click-to-WhatsApp ad are free for 72 hours, and buttons plus one reply per turn cut the count. Still, a busy UAE customer on Growth really pays about $69 + $55. Say this in the sales conversation and put a calculator on the pricing page. If the business has no payment method on its WhatsApp account, replies stop after the free 1,000, so onboarding must check it. If Meta fees are why pilots refuse to pay, that is a kill signal (master plan, kill criterion 3).

**Revenue math.** At a blended $65 a month: 50 customers = $3,250 MRR (about AED 12K); 100 = $6,500 (about AED 24K); about 210 customers to reach AED 50K/month on this product alone. SMB churn of 3 to 5% a month is normal in this category, so growth has to beat about 5 to 10 lost customers a month at 200.

## Competitors (updated 12 Dec 2026)

Full table with sources: `plans/1-saas-whatsapp-bot/competitors.md` (27 Nov 2026). Changes since then:

| Competitor | Price | What it means for us |
|---|---|---|
| **Meta Business Agent** (new, biggest threat) | Free allowance, then Meta One $14.99 to $499; API $2/M tokens (~4 to 5 cents a reply) | Sets the floor at free for "AI answers questions". We must sell bookings, reminders, web chat, control and proof, not answers. |
| Yma (UAE, on Altegio) | AED 490/month | Local salon/clinic receptionist; we are about half the price |
| AI Upyoo (Dubai) | AED 499 to 799/month | Same |
| Zoe (MENA, Beirut agency) | $59/month + $400 setup, AI tokens prepaid | Closest model; wins on agency-led sales and SEO, not tech |
| WATI / AiSensy / respond.io / Tidio / Intercom | $33 to $159+ plus AI credits | General platforms, per-seat or per-AI-credit; heavier than a salon needs |

Lesson from the Zoe teardown still holds: the tech is a commodity, **distribution and niche focus are the moat**.

## Tech architecture

Same as `plans/1-saas-whatsapp-bot/build-plan.md`, with the changes below.

| Part | Built with |
|---|---|
| API Worker | Cloudflare Workers, TypeScript: widget API, WhatsApp webhook, inbox API, settings, auth, Stripe webhooks |
| Live chat | Durable Objects, one per business (WebSockets) |
| Data | D1 (businesses, users, channels, contacts, conversations, messages, items, bookings, usage); R2 for files and weekly D1 backup |
| Jobs | Queues (WhatsApp sends with retries) and Cron (reminders, monthly reports) |
| Bot | **Claude Haiku 5.5** (`claude-haiku-5-5`) via the Anthropic TypeScript SDK, Messages API with tool use (`search_items`, `check_slots`, `book`, `cancel`, `handover`), prompt caching on the per-business system prompt. A short in-Worker loop, not Managed Agents: replies need to be fast and cheap, and the loop is small. |
| WhatsApp | Meta Cloud API, direct. **The Growth Folks must become a Meta Tech Provider** to onboard other businesses through Embedded Signup (business verification + app review). Coexistence onboarding so owners keep their app. 360dialog only as a stop-gap: at EUR 49+ per number per month it kills the Starter margin. |
| Owner app | React + Vite on Cloudflare Pages, installable PWA |
| Login / billing | Magic link (Resend); Stripe (Razorpay only if India is added) |

**Open-source WhatsApp projects (checked 12 Dec 2026).** Use only the official Cloud API. QR-code / WhatsApp Web libraries and gateways (Baileys, whatsapp-web.js, whatsmeow, neonize, WAHA, GOWA, WPPConnect, and Evolution API's Baileys mode) reverse-engineer WhatsApp Web. That breaks WhatsApp's terms and puts customers' numbers at risk of a ban, so they are not acceptable in a paid product. Two are useful as references only. **Evolution API** has a Cloud API mode and a Chatwoot integration. Its licence is Apache 2.0 plus brand conditions: you must keep its logo and show a usage notice, or buy a commercial licence. **Chatwoot** is an open-source inbox (MIT core; its `enterprise/` folder has its own licence) with a native Cloud API channel. Both need Docker, Postgres or Redis servers, not Cloudflare Workers. Copy their inbox and Cloud API patterns rather than deploying them, and check each licence before copying any code.

**Reference repos on the official Cloud API (found 12 Dec 2026; read for patterns, check licence before copying code):** `gokapso/whatsapp-cloud-inbox` (MIT, TypeScript, inbox), `matiasbattocchia/open-bsp-api` (Unlicense, TypeScript, multi-channel platform), `Secreto31126/whatsapp-api-js` (MIT, dependency-free TS client, works on Workers), `fbsamples/whatsapp-api-examples` (Meta's examples), `Hub-Ventures/watahub` and `euron-sde-team/euron-open-whatsapp-gateway` (MIT, multi-tenant gateways with Embedded Signup), `spirit122/whatsapp-mcp-server` and `fkrein1/whatsapp-fitness-agent` (MIT, Cloud API on Cloudflare Workers), `Mulaudzi1/whatsapp-booking-bot` (MIT, C#, booking flow with signed, idempotent webhooks), `david-lev/pywa` (MIT, Python, good docs on templates and Flows). Avoid `dannybyarun/whatsflare` (Baileys inside a Durable Object, unofficial).

**New engineering rules from this handover**
- **Topic guard** in the system prompt and a cheap classifier: off-topic questions get a polite refusal (Meta AI policy).
- **Message budget**: the bot writes one complete reply per customer turn; count paid vs free messages per number in `usage` and show it to the owner.
- **Send inside the window**: confirmations go out while the 24-hour window is open (service message), not the next day (utility template).
- **Track the pricing category** from Meta's status webhooks (`pricing.category`, `pricing.type`) so reports match Meta's bill.
- Encrypt WhatsApp tokens (AES-GCM, key from a Worker secret), verify webhook signatures, `business_id` on every query, secrets only via `wrangler secret put`.
- Privacy: UAE PDPL and GDPR (EU/UK customers); data processing terms; delete a business's data on request; don't send customer chats anywhere except Claude for the reply.

## Go-to-market and first customers

1. **Week 1 to 2, 10 conversations before code changes.** List 30 salons and lead-driven businesses in one Dubai area (Al Barsha, JLT or Karama). Ask: chats a day, no-shows a week, have they tried Meta's free agent, what they would pay. *This is the most important step; the Meta agent question did not exist when the plan was written.*
2. **Demo per prospect**: load the salon's real price list (Instagram or menu) into a demo tenant; show it booking in Arabic and English on your phone, and show the no-show reminder.
3. **5 free 30-day pilots**, payment agreed before the pilot ends. Measure bookings, after-hours bookings, no-shows. Turn the best into a one-page case study.
4. **Use Shadab's ads skill as the wedge**: run a small **Click-to-WhatsApp ad** for each pilot. Replies in the 72-hour ad window are free from Meta for our bot (Meta's own agent is charged there). "Ads that turn into bookings while you sleep" is a pitch no Dubai rival with no ads background can make. Natural cross-sell from TagSure clients.
5. **Global, self-serve, from month 3**: SEO pages ("Meta Business Agent alternative with booking", "WhatsApp booking bot for salons" in English, Spanish, Portuguese, Arabic), the Meta Business Partner directory once Tech Provider status is approved, and agencies that resell for 20 to 30%.
6. Short videos of the bot booking at 2 a.m. in several languages.

## Risks (candid)

| Risk | How bad | Response |
|---|---|---|
| **Meta Business Agent makes the product unnecessary** | High. Meta can add calendar sync and web chat at any time. | Sell outcomes (bookings, no-shows) and the monthly report, not answers. Kill criterion if pilots prefer Meta's free agent. Keep the build small until pilots pay. |
| **Platform risk: Meta changes prices or rules again** | High. Prices changed in Jul 2025, Jan, Jul and Oct 2026. | Customer pays Meta directly; quarterly rate check (1 Jan, 1 Apr, 1 Jul, 1 Oct); web chat works without Meta. |
| Meta Tech Provider approval slow | Medium | Start business verification and Tech Provider application in week 1; pilot on the web chat box meanwhile; 360dialog as short stop-gap. |
| Owners won't pay after the pilot | Medium | Show their own numbers; agree price before the pilot starts. |
| Support load for a solo founder | High | 30-minute self-serve setup is a hard gate by month 3; no custom features for one customer. |
| Wrong answer or invented price | Medium | Answers only from approved data; hands over when unsure; owner reviews the first week. |
| Clinics: medical questions and health data | High | Clinics are out of version 1 until a lawyer confirms how UAE health-data rules apply. |
| Arabic dialect quality | Medium | A native Gulf-Arabic speaker reviews prompts and the first replies. |
| India won't pay $39 | Low (just skip it) | Not a target until a cheaper plan makes sense. |
| Spread too thin across TagSure, ReviewSure, CatalogBadge and this | High | Time-box: 2 weeks of conversations, then build only if 3 of 10 say they'd pay; stage gates in the master plan. |

## Kill criteria

- In the first 10 conversations, most owners say Meta's free agent is enough → park before building more.
- Fewer than 3 of 5 pilot owners would pay after 30 days → park.
- Under 25 paying by month 9, or monthly churn above 8% → hold and rethink (dates from the master plan).
- Meta's message fees are the reason pilots refuse → test a lower-message design once, then park.

## Open decisions for Shadab

1. **Product name and domain** (not chosen).
2. **Who pays Meta fees**: recommended = customer pays Meta directly (above).
3. **First niche**: recommended = salons in one Dubai area, then one lead-driven non-health industry (real estate agents or home services). Clinics wait for legal advice.
4. **Where the code lives**: new repo for this project, starting from `catalog-chat/` in PR #2.
5. **Pricing**: $39 / $69 / $109 proposed; confirm.

## Next steps

1. Create the new project and repo; copy `catalog-chat/` from money-making-main-repository-project PR #2.
2. Start **Meta Business Verification** and the **Tech Provider** application for The Growth Folks.
3. Open the WhatsApp Business app, check whether **Meta Business Agent** is available on a UAE number, and test it with a salon price list. Know exactly what it does before selling against it.
4. List 30 salons and lead-driven businesses in one Dubai area; hold 10 owner conversations with the questions in GTM step 1.
5. Pick the name and buy the domain.
6. Only after 3 owners say they'd pay: run the build in `WHATSAPP_AI_BOT_MASTER_PLAN.md` (work packages 1 to 18).

## Where everything is

- This handover: `growth-folks/WHATSAPP_AI_BOT_HANDOVER.md` (Business Idea project files and business-research repo).
- Architecture (version 2, with the blind-review log): `growth-folks/WHATSAPP_AI_BOT_ARCHITECTURE.md`.
- End-to-end plan (stages, work packages, launch, money): `growth-folks/WHATSAPP_AI_BOT_MASTER_PLAN.md`.
- Product plan, build plan, competitors (27 Nov 2026): `plans/1-saas-whatsapp-bot/` in business-research **PR #1** (branch `claude/project-thread-a901zk`, source copy) and money-making-main-repository-project PR #3.
- Draft code: `catalog-chat/` in money-making-main-repository-project **PR #2**.
- Ranking: `plans/fastest-to-money-ranking.md` (bot = #1); shared rules: `plans/00-solo-operating-model.md`.
- Original artifacts: [product plan](https://claude.ai/artifact/HVhXjmTgnSisVXqu2xCCgY), [channels and inbox build plan](https://claude.ai/artifact/DuoYqjygK6ZhCsQteSXnEE), [competitors](https://claude.ai/artifact/A1Yu4chcoCDJuoprkbkvmD), [Zoe teardown](https://claude.ai/artifact/SzC1yrcxAcvRvrJDMGCHHZ).

## Sources checked 12 Dec 2026

- Meta, WhatsApp Business Platform pricing: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- Rate table and Oct 2026 changes: https://reflektlab.ai/blog/whatsapp-business-api-pricing/ ; Twilio notice: https://help.twilio.com/articles/53100480177819
- AI chatbot policy: https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform/ ; https://respond.io/blog/whatsapp-general-purpose-chatbots-ban
- Meta Business Agent and Meta One: https://www.syncxperts.com/blog/meta-business-agent-whatsapp ; https://flowup.agency/whatsapp-business-ai/ (both cite Meta's 3 Jun and 15 Sep 2026 announcements)
- Claude Haiku 5.5 price: Anthropic API pricing ($0.10 / $0.50 per million tokens, cached 3 Nov 2026)

## Unverified / watch

- Meta Business Agent's free allowance, country list and exact Meta One prices (Meta hasn't published them; check in the app).
- Whether Meta Business Agent can sync with outside calendars soon (would remove our main edge).
- Meta's own rate card CSV, in AED and USD, for the exact UAE numbers; the table above is a third-party copy.
- Tech Provider requirements and timeline for a UAE free-zone company.
