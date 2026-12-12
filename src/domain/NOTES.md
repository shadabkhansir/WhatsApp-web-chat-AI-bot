# src/domain notes for the integration PR

No change to `src/shared/contracts.ts` is required. Things the other modules need to know:

- **Migrations**: `allMigrations(packs)` returns them in pack order. Put knowledge before booking (booking reads `items` and `hours`).
  All SQL is `CREATE ... IF NOT EXISTS`. The FTS5 index `items_search` is created lazily by the knowledge code, not by a migration,
  so a SQLite build without FTS5 still works (LIKE fallback). Items must be written through `upsertItem` / `deleteItem` to keep it in step.
- **Table name clash to check**: booking owns a table called `staff` (bookable people). If `src/tenant` also has a `staff` table for
  logins, one of them must be renamed in the integration PR.
- **Booking status `requested`** was added: an unverified web contact's Confirm tap creates a `requested` booking that staff approve
  with `approveBookingByStaff`. A request blocks its slot.
- **Button payloads**: `booking:confirm|change:<holdId>`, `booking:cancel|keep:<bookingId>`, `core:choice:<n>`. `onButton` is idempotent;
  the booking idempotency key is `hold:<holdId>`.
- **Reschedule**: `request_change(reschedule)` stores an intent (30 minutes); the contact's next `hold_slot` becomes a reschedule hold,
  and confirming it books the new time and cancels the old booking in one transaction. The booking being moved does not block its own time.
- **Jobs alarm**: call the pack's `onTick` (wave 2, below). `purgeExpiredHolds`, `dueReminders` and `markReminded` remain for direct use.
- **Suggested contract additions (not needed now)**: a referral / source field on `ToolContext` so leads can fill `source_ref`;
  `ButtonOutcome` could carry `facts` if button replies ever go through the grounding check.

Not built from wave 1 (TODO in code): businesses with no staff rows (no slots are offered), 12-hour clock or localised date formats
(times are 24-hour, dates like "Tue 15 Dec 2026").

## Wave 2 (12 Dec 2026)

**Migrations.** `knowledge_002` and `booking_002` are new (order is now knowledge_001, knowledge_002, booking_001, booking_002, leads_001).
They rebuild `hours` and `staff_hours` with a wider key so a weekday can have several rows (split shifts), and add `item_resources`
and `resource_use`. `booking_001` was edited in place to give `resources` a `type` column: the table had no writer before, but a local
database created before today has the old shape and must be recreated. The search index is now `items_search` (normalised text);
an old `items_fts` table is simply unused.

**Timer hook.** `createBookingPack(opts)` returns `BookingPack = SkillPack & SkillPackJobs & { confirmationTemplate? }`. `onTick` purges
expired holds, marks confirmed bookings completed once their end has passed, and returns one `TickEffect` per confirmed booking starting
23 to 25 hours ahead (`booking_reminder`, dedupeKey `booking:reminder:<bookingId>`). The booking is marked reminded inside `onTick`, so
the engine must persist the returned effects in the same transaction as the call, or a crash between the two loses that reminder.
A booking made less than 23 hours before its start gets no reminder. Reminders are emitted for web contacts too (an approved request);
the engine has to drop templates it cannot deliver.

**Template parameters do not match Meta's registered templates yet.** As asked, `bodyParams` is `[service name, date, time]`.
`src/meta/onboarding.ts` registers `booking_reminder` / `booking_confirmation` with `{{1}}` = customer name, `{{2}}` = service,
`{{3}}` = date and time. One side must change before a real send (this module has no customer name: it belongs to the contact).
`bookingTemplateParams` is the single place to change here.

**Confirmation template.** Confirm still answers with the in-window text. With `confirmationTemplateLanguage` set, the pack exposes
`confirmationTemplate(db, timezone, bookingId)`; `bookingConfirmationTemplate(db, tz, bookingId, language)` is the same without a pack.
The engine needs the booking id: see the contract wishes.

**Pack options.** Booking: `reminderLanguage` ("en"), `bufferMinutes` (0), `minNoticeMinutes` (60), `maxDaysAhead` (60),
`confirmationTemplateLanguage` (unset). Leads: `keywordWeights`, `sourceFor(conversationId, db)` (default `referralSourceFor`, which
reads `conversations.referral` if that table exists). `src/edge/worker.ts` builds the packs with no options, so these are the same for
every tenant until options come from tenant settings.

**request_phone** fails when a phone is known (`ctx.contactHasPhone` if present, else `contacts.phone`, read inside try/catch) and on
the web channel (the button is WhatsApp-only).

**Industry templates.** `applyIndustryTemplate` writes only this module's tables and returns `skills`, `profilePatch`
(`instructions` = tone, `alwaysHandoverTopics`) and `promptFragment` for the caller to store with `configure`. Decisions to confirm:
starter services and FAQs are created **switched off** (so the agent never quotes a placeholder; `activateStarterItems: true` turns them
on); services carry placeholder durations; default opening hours are generic; policies are rows with blank text that the agent never
sees (`listPolicies` returns them for the owner app, and saving blank text still deletes the row).

**Contract wishes (not needed to compile).**
- `ToolContext.contactHasPhone?: boolean`, so `request_phone` does not read another module's table.
- `ToolContext.referral` (or a source string), so leads need no callback into `conversations`.
- `ButtonOutcome.bookingId` or `ButtonOutcome.fallbackTemplate?: OutboundContent`, so the engine can send `booking_confirmation`
  when the free-form reply cannot be delivered.
- `SkillPackJobs.onTick` could take a `markSent` callback, or the engine could call `markReminded` after a successful send.
- The enabled-skills list, per-tenant pack options and the per-industry `promptFragment` have no home in `TenantProfile` yet.

**Docs.** `docs/01-architecture.md` 5.3 should list `get_item_details`, `get_hours` and the timer hook (rule 12); it is outside this folder.

TODO left in code or not built: staff API routes for resources, lead export and templates (they live in `src/edge`); buffers apply
equally to staff and resources and not to time off; a service needs exactly one resource per listed type; typo matching in search is
single-letter edits only (no transpositions) and scans at most 5000 active items; lead score is not recalculated when the owner changes
the fields; template data has no per-country variants (weekend days, currency).
