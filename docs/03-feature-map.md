# Feature map: what the industry offers and where we stand

*14 Dec 2026. Sources read the same day: the pricing and plan-comparison pages of Wati, respond.io, Interakt, Gallabox, Tidio and Manychat, plus the wacrm README (13 Dec) and Meta Business Agent (12 Dec). Plan pages list what vendors sell, not how well it works. Statuses for our product come from the code and `docs/TAKEOVER.md`.*

## What the market looks like

| Product | Entry price | How they charge | What stands out |
|---|---|---|---|
| Wati | $64 a month (3 users) | Plan + extra users $39 to $89 + AI credits + automation triggers | Every channel, AI agent builder, ad accounts and conversion tracking on Pro ($135) |
| respond.io | $79 a month | Plan + monthly active contacts + AI credits | AI agents and broadcasts only from $159; calendar integrations; MCP |
| Interakt | $69 a quarter | Plan + template markups; AI agents add-on $74.99 | Commerce: catalog, checkout bot, WhatsApp Pay, Shopify |
| Gallabox | $150 a month (AED 549) | Plan + users + AI credits | Sells in AED. **Appointment booking and lead pipeline only on the $632 plan** |
| Tidio | $33 a month (50 conversations) | Per conversation + add-ons | Web chat first; AI agent with actions; help centre; branding removal $20 |
| Manychat | $14 a month | Per active contact | Instagram and TikTok comment and DM automation for creators |
| wacrm | Free (self-hosted) | None | Inbox, pipelines, broadcasts, automation builder; one business per install |
| Meta Business Agent | Free allowance | Meta One plans | Answers from the catalogue; no calendar, no web chat |

**What this means for us.** Everyone sells inbox, broadcasts and flow builders, and most charge extra for seats and AI. Booking with an AI agent sits in the top tiers ($159 to $632) or is missing. A flat $39 to $109 with AI and booking included is a real position. The price of that position is that buyers will still expect the basic inbox and contact tools listed below.

## Feature map

Status: **Built** (in the repo, tested, not yet deployed), **Planned** (already in the master plan), **New** (added today, work package in brackets), **Skip** (deliberately not doing, reason given).

### Channels

| Feature | Offered by | Our status |
|---|---|---|
| WhatsApp, official API | All | Built |
| Website chat widget | Wati, Gallabox, Tidio, respond.io | Built |
| Website to WhatsApp handover | Few | Built (one-time code) |
| Instagram DMs, Messenger (competitors also handle comments; we do direct messages only) | Wati, Interakt, Gallabox, Manychat, respond.io | **New (WP 31)**, launch scope. Salons live on Instagram, so this is the first extra channel |
| WhatsApp voice notes in | Several | Planned, launch scope (WP 35) |
| Calls and voice AI | Wati, Gallabox, respond.io, Tidio | Skip: per-minute costs, a different product |
| Email, SMS, Telegram, TikTok, RCS | Wati, respond.io, Manychat | Skip: not where small appointment businesses lose customers |

### Inbox and team

| Feature | Offered by | Our status |
|---|---|---|
| Shared inbox, take over, hand back to AI | All | Built |
| Roles (owner, agent, viewer), invites | All | Built |
| Assign a chat to a teammate, round robin | All | **New (WP 25)**: manual assign in WP 25, round robin in WP 44 |
| Internal notes, labels, quick replies, snooze and reminders | All | **New (WP 25)** |
| Business hours and away behaviour | All | **New (WP 25)**: hours exist for booking; the agent's after-hours wording and staff alerts need a setting |
| Installable phone app with push alerts | respond.io, Manychat, Wati | Partly built (installable web app). Push alerts: **New (WP 25)** |
| Visitor page history, live typing preview | Tidio | Skip for now |
| Teams and departments, custom roles, number masking | Higher tiers everywhere | Skip until a customer with 10+ staff asks |

### Contacts and CRM

| Feature | Offered by | Our status |
|---|---|---|
| Contact list with search and history | All | **New (WP 24)**: data exists, screen does not |
| Tags, notes, custom fields | All | **New (WP 24)** |
| CSV import and export, merge duplicates | All | **New (WP 24)** |
| Segments (saved filters) | Wati, Interakt, respond.io | **New (WP 24)**, simple version |
| Lead pipeline board | Gallabox (top tier), Wati (top tier), wacrm | Planned (WP 20) |
| HubSpot, Salesforce sync | Wati, respond.io, Gallabox | Skip: reachable later through our public API |

### AI

| Feature | Offered by | Our status |
|---|---|---|
| AI agent that answers from business data | All | Built, with a check against invented prices |
| AI agent that takes actions (book, capture lead) | Tidio, Wati, respond.io, Gallabox | Built: booking with button confirmation, lead capture |
| Human handover rules | All | Built |
| Learn from a website link or file | Tidio, Interakt, Wati | Partly built (price list from link, photo or PDF). FAQ pages from a site crawl: **New (WP 28)** |
| Test the agent before going live | Tidio, Wati | Built (simulator) |
| AI help for staff: suggest a reply, summarise, translate | Wati, respond.io, Gallabox, Tidio | **New (WP 27)** |
| Owner instructions to the agent | Tidio, Wati | Built |
| Multilingual replies | All | Built, untested on the live model |
| Bring your own AI key | wacrm | Deferred until asked |
| Customer satisfaction scoring by AI | Wati | Skip |

### Booking, payments and commerce

| Feature | Offered by | Our status |
|---|---|---|
| Appointment booking inside chat | Gallabox (top tier); respond.io through Calendly or Cal.com | Built: staff, services, resources, reminders, change and cancel |
| Google Calendar sync | respond.io | Planned, launch scope (WP 36) |
| Deposit or payment link in chat | Interakt, Gallabox, Wati | **New (WP 30)**: a deposit is the strongest fix for no-shows |
| WhatsApp native forms (Flows) | Interakt, Gallabox, Wati | **New (WP 33)** for lead capture and booking |
| Product suggestions from the catalog | Tidio, Interakt, Wati, Meta Business Agent | Partly built (text answers from the item list). Product advisor with cards, stock and filters: **New (WP 34)** |
| Catalog, cart, checkout, order updates | Interakt, Wati, Gallabox | Planned, launch scope (WP 38, order status WP 40, quotes WP 39) |
| Shopify: abandoned cart, order notices | Interakt, Wati | Planned with catalog (WP 38); natural cross-sell with CatalogBadge |

### Marketing and growth

| Feature | Offered by | Our status |
|---|---|---|
| Broadcasts and drip campaigns | All | Planned, launch scope (WP 42, opt-in only) |
| Template manager | All | Partly built (two utility templates). Full manager comes with broadcasts (WP 42) |
| Opt-out handling | Interakt, Wati | Built |
| Click-to-WhatsApp ad source on each chat | Gallabox, Wati | Built (stored). Report: planned (WP 17) |
| Send conversions back to Meta | Wati Pro, Gallabox Essential, Interakt | Planned, launch scope (WP 37) |
| WhatsApp links, QR codes, chat buttons | respond.io, Wati | **New (WP 26)**: a QR for the shop door and a link for Instagram bio, each with a source tag |
| Review requests after a visit | Few | Planned with broadcasts (WP 42; it is a marketing template) |

### Automation and integrations

| Feature | Offered by | Our status |
|---|---|---|
| Visual flow builder | All | Planned, launch scope (WP 43). Our skills and rules cover the common cases |
| Welcome and away messages, keyword rules | All | Covered by the agent; no separate builder |
| Public API and webhooks | All (often higher tiers) | Planned (WP 21) |
| MCP server | respond.io, Tidio, wacrm | Planned (WP 23) |
| Zapier, Make, n8n | respond.io | Reachable through WP 21 webhooks; native apps later |
| Custom actions (call the customer's own system) | Tidio, Wati, respond.io | Planned, launch scope (WP 41) |

### Reports

| Feature | Offered by | Our status |
|---|---|---|
| Usage and Meta-fee estimate | Few | Built |
| Dashboard: chats, response time, AI resolution rate, bookings, no-shows, leads by source | All | **New (WP 29)**, extends the planned report |
| Customer rating after a chat | Tidio, Wati | **New (WP 29)** |
| Per-agent performance | All | Skip until teams are larger |

### Account, security and platform

| Feature | Offered by | Our status |
|---|---|---|
| Self-serve signup, trial, plans, billing | All | Built (billing provider is an unverified stub) |
| Two-factor login for owners | respond.io | **New (WP 32)**, before selling to strangers |
| Data export, audit log view | respond.io, Tidio | **New (WP 32)**; tenant and customer deletion is WP 18a, before the first pilot |
| Agency and white label, remove branding | Tidio ($20 add-on), Wati partners | Planned (WP 22) |
| Several numbers or locations | All (add-on) | Partly built (Pro allows 2 numbers). Multi-location calendar: WP 44 |
| SSO, IP allow-list, HIPAA | Enterprise tiers | Skip |
| Done-for-you onboarding | Wati, respond.io, Gallabox | Planned (setup service $149 to $399) |

## What changes in the plan

**Decision 14 Dec 2026 (Shadab): every gap is launch scope (P0).** The product opens to the public only with the whole list above built, except the rows marked "Skip". Every package, its block and its dates are in `docs/02-master-plan.md` section 3, which is the single source of truth. Pilots run on the core from week 11. After the blind review of version 3 the public launch estimate is about week 90 at 20 hours a week.

## What we will not chase

Seat pricing, AI credits, automation-trigger metering, voice, email, SMS and enterprise security. Each is a reason the incumbents cost $150 to $600 a month. Staying out keeps the product simple enough for one person to run.
