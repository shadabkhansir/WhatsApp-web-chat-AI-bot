# src/domain notes for the integration PR

No change to `src/shared/contracts.ts` is required. Things the other modules need to know:

- **Migrations**: `allMigrations(packs)` returns them in pack order. Put knowledge before booking (booking reads `items` and `hours`).
  All SQL is `CREATE ... IF NOT EXISTS`. The FTS5 index `items_fts` is created lazily by the knowledge code, not by a migration,
  so a SQLite build without FTS5 still works (LIKE fallback). Items must be written through `upsertItem` / `deleteItem` to keep it in step.
- **Table name clash to check**: booking owns a table called `staff` (bookable people). If `src/tenant` also has a `staff` table for
  logins, one of them must be renamed in the integration PR.
- **Booking status `requested`** was added: an unverified web contact's Confirm tap creates a `requested` booking that staff approve
  with `approveBookingByStaff`. A request blocks its slot.
- **Button payloads**: `booking:confirm|change:<holdId>`, `booking:cancel|keep:<bookingId>`, `core:choice:<n>`. `onButton` is idempotent;
  the booking idempotency key is `hold:<holdId>`.
- **Reschedule**: `request_change(reschedule)` stores an intent (30 minutes); the contact's next `hold_slot` becomes a reschedule hold,
  and confirming it books the new time and cancels the old booking in one transaction.
- **Jobs alarm**: call `purgeExpiredHolds(db, now)` occasionally, and `dueReminders` / `markReminded` for reminders.
- **Suggested contract additions (not needed now)**: a referral / source field on `ToolContext` so leads can fill `source_ref`;
  `ButtonOutcome` could carry `facts` if button replies ever go through the grounding check.

Not built (TODO in code): resources in slot maths, split shifts (one open range per day), lead `score` and `source_ref`,
`request_phone` tool, moving a booking to a time that overlaps its own old slot, businesses with no staff rows (no slots are offered),
12-hour clock or localised date formats (times are 24-hour, dates like "Tue 15 Dec 2026").
