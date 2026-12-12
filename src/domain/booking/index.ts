// Booking skill. The model can find and hold slots and ask the customer to confirm; only the customer's
// button reply (onButton) turns a hold into a booking or cancels one. All slot maths is in the tenant time zone.
import type { ButtonOutcome, Db, OutboundContent, SkillPack, ToolContext, ToolResult } from "../../shared/contracts";
import { LIMITS, newId } from "../../shared/contracts";
import { fmtDate, fmtLocalIso, fmtTime, localParts, localToUtc, parseDate, parseLocalDateTime, weekdayOf } from "../common/time";
import { badInput, fail, formatPrice, str, tableExists } from "../common/util";

export const SLOT_GRID_MIN = 15;
export const MAX_SLOTS = 6;
const MAX_DAYS_AHEAD = 365;
const RESCHEDULE_INTENT_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type BookingStatus = "requested" | "confirmed" | "cancelled" | "completed" | "no_show";
export interface Booking {
  id: string; contactId: string; conversationId: string | null; itemId: string; staffId: string;
  startAt: number; endAt: number; status: BookingStatus; createdBy: string; remindedAt: number | null; createdAt: number;
}
interface BookingRow {
  id: string; contact_id: string; conversation_id: string | null; item_id: string; staff_id: string; start_at: number;
  end_at: number; status: BookingStatus; created_by: string; idempotency_key: string | null; reminded_at: number | null; created_at: number;
}
interface HoldRow {
  id: string; contact_id: string; conversation_id: string | null; item_id: string; staff_id: string; start_at: number; end_at: number;
  expires_at: number; kind: "new" | "reschedule"; target_booking_id: string | null; idempotency_key: string | null; created_at: number;
}
interface ServiceRow { id: string; name: string; price_minor: number | null; currency: string | null; duration_min: number | null }
interface StaffRow { id: string; name: string }
export interface Staff { id: string; name: string; active: boolean }

const toBooking = (r: BookingRow): Booking => ({
  id: r.id, contactId: r.contact_id, conversationId: r.conversation_id, itemId: r.item_id, staffId: r.staff_id,
  startAt: r.start_at, endAt: r.end_at, status: r.status, createdBy: r.created_by, remindedAt: r.reminded_at, createdAt: r.created_at,
});

export const bookingMigrations = [{
  id: "booking_001",
  sql: [
    `CREATE TABLE IF NOT EXISTS staff (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1)`,
    // Which services (items of kind service) a staff member does. No rows for a staff member = does all services.
    `CREATE TABLE IF NOT EXISTS staff_services (staff_id TEXT NOT NULL, item_id TEXT NOT NULL, PRIMARY KEY (staff_id, item_id))`,
    // TODO: resources (rooms, chairs) are stored but not yet part of slot maths.
    `CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1)`,
    // No rows at all for a staff member = follows business hours. Otherwise a weekday with no row is a day off.
    `CREATE TABLE IF NOT EXISTS staff_hours (staff_id TEXT NOT NULL, weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
       open_min INTEGER NOT NULL, close_min INTEGER NOT NULL, PRIMARY KEY (staff_id, weekday))`,
    `CREATE TABLE IF NOT EXISTS time_off (id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS time_off_staff ON time_off (staff_id, start_at)`,
    `CREATE TABLE IF NOT EXISTS bookings (
       id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, conversation_id TEXT, item_id TEXT NOT NULL, staff_id TEXT NOT NULL,
       start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
       status TEXT NOT NULL CHECK (status IN ('requested','confirmed','cancelled','completed','no_show')),
       created_by TEXT NOT NULL, idempotency_key TEXT UNIQUE, reminded_at INTEGER, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS bookings_staff_time ON bookings (staff_id, start_at)`,
    `CREATE INDEX IF NOT EXISTS bookings_contact ON bookings (contact_id, start_at)`,
    `CREATE TABLE IF NOT EXISTS booking_holds (
       id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, conversation_id TEXT, item_id TEXT NOT NULL, staff_id TEXT NOT NULL,
       start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
       kind TEXT NOT NULL DEFAULT 'new' CHECK (kind IN ('new','reschedule')), target_booking_id TEXT,
       idempotency_key TEXT UNIQUE, created_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS booking_holds_staff_time ON booking_holds (staff_id, start_at)`,
    `CREATE INDEX IF NOT EXISTS booking_holds_contact ON booking_holds (contact_id, expires_at)`,
    // A verified contact asked to move a booking; their next hold becomes a reschedule of it.
    `CREATE TABLE IF NOT EXISTS booking_change_intents (contact_id TEXT PRIMARY KEY, booking_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  ],
}];

/* ---------- staff API ---------- */

export function createStaff(db: Db, input: { id?: string; name: string; itemIds?: string[]; active?: boolean }): Staff {
  const name = (input.name ?? "").trim();
  if (!name) throw new Error("staff name is required");
  const id = input.id ?? newId("staff");
  db.transaction(() => {
    db.exec("INSERT INTO staff (id, name, active) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, active = excluded.active",
      id, name, input.active === false ? 0 : 1);
    if (input.itemIds) {
      db.exec("DELETE FROM staff_services WHERE staff_id = ?", id);
      for (const itemId of input.itemIds) db.exec("INSERT OR IGNORE INTO staff_services (staff_id, item_id) VALUES (?, ?)", id, itemId);
    }
  });
  return { id, name, active: input.active !== false };
}
export function listStaff(db: Db): Staff[] {
  return db.exec<{ id: string; name: string; active: number }>("SELECT * FROM staff ORDER BY name COLLATE NOCASE, id")
    .map((r) => ({ id: r.id, name: r.name, active: !!r.active }));
}
/** Replaces one staff member's week. Empty list = follows business hours again. */
export function setStaffHours(db: Db, staffId: string, rows: { weekday: number; openMin: number; closeMin: number }[]): void {
  for (const r of rows) {
    if (!Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6) throw new Error("weekday must be 0-6");
    if (!Number.isInteger(r.openMin) || !Number.isInteger(r.closeMin) || r.openMin < 0 || r.closeMin > 1440 || r.openMin >= r.closeMin) {
      throw new Error("open_min must be before close_min, within 0-1440");
    }
  }
  db.transaction(() => {
    db.exec("DELETE FROM staff_hours WHERE staff_id = ?", staffId);
    for (const r of rows) db.exec("INSERT OR REPLACE INTO staff_hours (staff_id, weekday, open_min, close_min) VALUES (?, ?, ?, ?)", staffId, r.weekday, r.openMin, r.closeMin);
  });
}
export function addTimeOff(db: Db, staffId: string, startAt: number, endAt: number): string {
  if (!(endAt > startAt)) throw new Error("time off must end after it starts");
  const id = newId("off");
  db.exec("INSERT INTO time_off (id, staff_id, start_at, end_at) VALUES (?, ?, ?, ?)", id, staffId, startAt, endAt);
  return id;
}
/** Bookings that start inside [from, to), any status unless given. */
export function listBookings(db: Db, range: { from: number; to: number; status?: BookingStatus }): Booking[] {
  const rows = range.status
    ? db.exec<BookingRow>("SELECT * FROM bookings WHERE start_at >= ? AND start_at < ? AND status = ? ORDER BY start_at, id", range.from, range.to, range.status)
    : db.exec<BookingRow>("SELECT * FROM bookings WHERE start_at >= ? AND start_at < ? ORDER BY start_at, id", range.from, range.to);
  return rows.map(toBooking);
}
export function cancelBookingByStaff(db: Db, bookingId: string): boolean {
  return db.transaction(() => {
    const b = db.exec<BookingRow>("SELECT * FROM bookings WHERE id = ?", bookingId)[0];
    if (!b || (b.status !== "confirmed" && b.status !== "requested")) return false;
    db.exec("UPDATE bookings SET status = 'cancelled' WHERE id = ?", bookingId);
    return true;
  });
}
/** Staff approve a request made by an unverified web visitor. False if it is not a request (a request already blocks its slot). */
export function approveBookingByStaff(db: Db, bookingId: string): boolean {
  return db.transaction(() => {
    const b = db.exec<BookingRow>("SELECT * FROM bookings WHERE id = ? AND status = 'requested'", bookingId)[0];
    if (!b) return false;
    db.exec("UPDATE bookings SET status = 'confirmed' WHERE id = ?", bookingId);
    return true;
  });
}
/** Confirmed bookings starting within the next 24 hours that have not had a reminder. */
export function dueReminders(db: Db, now: number): Booking[] {
  return db.exec<BookingRow>(
    "SELECT * FROM bookings WHERE status = 'confirmed' AND reminded_at IS NULL AND start_at > ? AND start_at <= ? ORDER BY start_at, id",
    now, now + DAY_MS).map(toBooking);
}
export function markReminded(db: Db, bookingId: string, now: number): void {
  db.exec("UPDATE bookings SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL", now, bookingId);
}
/** Housekeeping for the jobs alarm. Expired holds are already ignored everywhere; this only frees rows. */
export function purgeExpiredHolds(db: Db, now: number): void {
  db.exec("DELETE FROM booking_holds WHERE expires_at <= ?", now);
  db.exec("DELETE FROM booking_change_intents WHERE expires_at <= ?", now);
}

/* ---------- slot maths ---------- */

export interface Slot { startAt: number; endAt: number; staffId: string }

/** Open window (minutes of the local day) for a staff member on a weekday, or null if closed / off / not configured. */
function windowFor(db: Db, staffId: string, weekday: number): { open: number; close: number } | null {
  let open = 0, close = 1440, configured = false;
  if (tableExists(db, "hours") && (db.exec<{ n: number }>("SELECT count(*) AS n FROM hours")[0]?.n ?? 0) > 0) {
    const h = db.exec<{ open_min: number; close_min: number }>("SELECT open_min, close_min FROM hours WHERE weekday = ?", weekday)[0];
    if (!h) return null;
    open = h.open_min; close = h.close_min; configured = true;
  }
  if ((db.exec<{ n: number }>("SELECT count(*) AS n FROM staff_hours WHERE staff_id = ?", staffId)[0]?.n ?? 0) > 0) {
    const s = db.exec<{ open_min: number; close_min: number }>("SELECT open_min, close_min FROM staff_hours WHERE staff_id = ? AND weekday = ?", staffId, weekday)[0];
    if (!s) return null;
    open = Math.max(open, s.open_min); close = Math.min(close, s.close_min); configured = true;
  }
  // Neither business hours nor staff hours set: offer nothing rather than the whole day.
  return configured && open < close ? { open, close } : null;
}

/** The slot starting at a local wall time, if it is on the grid, exists (DST) and fits the open window. Ignores bookings. */
function slotAt(db: Db, tz: string, date: { y: number; m: number; d: number }, minuteOfDay: number, staffId: string, durationMin: number): Slot | null {
  if (minuteOfDay % SLOT_GRID_MIN !== 0) return null;
  const w = windowFor(db, staffId, weekdayOf(date.y, date.m, date.d));
  if (!w || minuteOfDay < w.open) return null;
  const startAt = localToUtc(date.y, date.m, date.d, minuteOfDay, tz);
  if (startAt === null) return null; // wall time skipped by a clock change
  const endAt = startAt + durationMin * 60_000; // real elapsed time, so a clock change never shortens a service
  const closeAt = localToUtc(date.y, date.m, date.d, w.close, tz) ?? startAt + (w.close - minuteOfDay) * 60_000;
  return endAt <= closeAt ? { startAt, endAt, staffId } : null;
}

/** True if nothing overlaps [startAt, endAt) for this staff member: bookings, live holds, time off. */
function isFree(db: Db, staffId: string, startAt: number, endAt: number, now: number, ignoreHoldId?: string): boolean {
  if (db.exec("SELECT 1 FROM bookings WHERE staff_id = ? AND status != 'cancelled' AND start_at < ? AND end_at > ? LIMIT 1", staffId, endAt, startAt).length) return false;
  if (db.exec("SELECT 1 FROM booking_holds WHERE staff_id = ? AND expires_at > ? AND start_at < ? AND end_at > ? AND id != ? LIMIT 1",
    staffId, now, endAt, startAt, ignoreHoldId ?? "").length) return false;
  if (db.exec("SELECT 1 FROM time_off WHERE staff_id = ? AND start_at < ? AND end_at > ? LIMIT 1", staffId, endAt, startAt).length) return false;
  return true;
}

/** Free slots on one local date for the given staff (in preference order), earliest first, one per start time. */
export function freeSlots(db: Db, tz: string, date: { y: number; m: number; d: number }, staffIds: string[], durationMin: number, now: number,
  filter?: (minuteOfDay: number) => boolean): Slot[] {
  const byStart = new Map<number, Slot>();
  for (const staffId of staffIds) {
    for (let min = 0; min < 1440; min += SLOT_GRID_MIN) {
      if (filter && !filter(min)) continue;
      const s = slotAt(db, tz, date, min, staffId, durationMin);
      if (!s || s.startAt <= now || byStart.has(s.startAt)) continue;
      if (isFree(db, staffId, s.startAt, s.endAt, now)) byStart.set(s.startAt, s);
    }
  }
  return [...byStart.values()].sort((a, b) => a.startAt - b.startAt);
}

/* ---------- lookups ---------- */

function resolveService(db: Db, query: string): ServiceRow | ToolResult {
  if (!tableExists(db, "items")) return fail("No services are set up.");
  const base = "SELECT id, name, price_minor, currency, duration_min FROM items WHERE kind = 'service' AND active = 1";
  let rows = db.exec<ServiceRow>(`${base} AND name = ? COLLATE NOCASE ORDER BY id`, query);
  if (!rows.length) rows = db.exec<ServiceRow>(`${base} AND name LIKE ? ESCAPE '\\' ORDER BY name COLLATE NOCASE, id LIMIT 6`, `%${query.replace(/[\\%_]/g, "\\$&")}%`);
  if (!rows.length) return fail("No bookable service with that name. Use search_items to find the right service name.");
  if (rows.length > 1) return fail(`More than one service matches: ${rows.map((r) => r.name).join("; ")}. Ask the customer which one, then use its exact name.`);
  const svc = rows[0]!;
  if (!svc.duration_min || svc.duration_min <= 0) return fail("That service has no duration set, so it cannot be booked here. Offer a handover.");
  return svc;
}

function resolveStaff(db: Db, itemId: string, name?: string): StaffRow[] | ToolResult {
  let rows = db.exec<StaffRow>(
    `SELECT s.id, s.name FROM staff s WHERE s.active = 1
       AND (NOT EXISTS (SELECT 1 FROM staff_services x WHERE x.staff_id = s.id)
            OR EXISTS (SELECT 1 FROM staff_services x WHERE x.staff_id = s.id AND x.item_id = ?))
     ORDER BY s.name COLLATE NOCASE, s.id`, itemId);
  // TODO: businesses with no staff rows get no slots; the owner app must create at least one staff member.
  if (!rows.length) return fail("Nobody is set up to take bookings for this service. Offer a handover.");
  if (name) {
    const n = name.toLowerCase();
    const exact = rows.filter((r) => r.name.toLowerCase() === n);
    rows = exact.length ? exact : rows.filter((r) => r.name.toLowerCase().includes(n));
    if (!rows.length) return fail("No staff member with that name does this service. Leave staff out to search everyone.");
  }
  return rows;
}

const isErr = (x: unknown): x is ToolResult => typeof x === "object" && x !== null && "content" in x;

interface Described { text: string; facts: string[] }
/** "Haircut on Tue 15 Dec 2026 at 10:00 with Sara (AED 50.00, 30 min)" plus the facts in it. */
function describe(db: Db, tz: string, r: { item_id: string; staff_id: string; start_at: number }): Described {
  const item = tableExists(db, "items")
    ? db.exec<ServiceRow>("SELECT id, name, price_minor, currency, duration_min FROM items WHERE id = ?", r.item_id)[0] : undefined;
  const staff = db.exec<StaffRow>("SELECT id, name FROM staff WHERE id = ?", r.staff_id)[0];
  const date = fmtDate(r.start_at, tz), time = fmtTime(r.start_at, tz);
  const facts = [date, time, `${date} at ${time}`];
  const extra: string[] = [];
  if (item?.price_minor != null && item.currency) { const p = formatPrice(item.price_minor, item.currency); extra.push(p); facts.push(p); }
  if (item?.duration_min) { extra.push(`${item.duration_min} min`); facts.push(`${item.duration_min} min`); }
  const text = `${item?.name ?? "Appointment"} on ${date} at ${time}${staff ? ` with ${staff.name}` : ""}${extra.length ? ` (${extra.join(", ")})` : ""}`;
  return { text, facts };
}

/** The contact's upcoming bookings in the fixed order that booking_ref numbers refer to. */
function upcoming(ctx: ToolContext): BookingRow[] {
  return ctx.db.exec<BookingRow>(
    "SELECT * FROM bookings WHERE contact_id = ? AND status IN ('confirmed','requested') AND start_at > ? ORDER BY start_at, id LIMIT 10",
    ctx.contactId, ctx.now);
}

const NOT_VERIFIED = "This contact is not verified, so existing bookings cannot be shown or changed here. Offer to continue on WhatsApp to verify their number, or offer a handover.";
const text = (t: string): OutboundContent => ({ type: "text", text: t });

/* ---------- tools ---------- */

function findSlots(input: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const bad = badInput(input, ["service", "date", "staff", "part_of_day"]);
  if (bad) return bad;
  const service = str(input, "service");
  if (!service) return fail("service must be the service name.");
  const date = parseDate(input.date);
  if (!date) return fail("date must be a real date as YYYY-MM-DD.");
  const part = input.part_of_day;
  if (part !== undefined && part !== "morning" && part !== "afternoon" && part !== "evening") return fail("part_of_day must be morning, afternoon or evening.");
  if (input.staff !== undefined && !str(input, "staff", 80)) return fail("staff must be a staff member's name, or left out.");
  const today = localParts(ctx.now, ctx.timezone);
  const dayDiff = (Date.UTC(date.y, date.m - 1, date.d) - Date.UTC(today.y, today.m - 1, today.d)) / DAY_MS;
  if (dayDiff < 0) return fail(`That date is in the past. Today is ${fmtLocalIso(ctx.now, ctx.timezone).slice(0, 10)}.`);
  if (dayDiff > MAX_DAYS_AHEAD) return fail("That date is too far ahead to book.");
  const svc = resolveService(ctx.db, service);
  if (isErr(svc)) return svc;
  const staff = resolveStaff(ctx.db, svc.id, str(input, "staff", 80));
  if (isErr(staff)) return staff;
  const filter = part === "morning" ? (m: number) => m < 720 : part === "afternoon" ? (m: number) => m >= 720 && m < 1020
    : part === "evening" ? (m: number) => m >= 1020 : undefined;
  const all = freeSlots(ctx.db, ctx.timezone, date, staff.map((s) => s.id), svc.duration_min!, ctx.now, filter);
  const dateLabel = fmtDate(localToUtc(date.y, date.m, date.d, 720, ctx.timezone) ?? Date.UTC(date.y, date.m - 1, date.d, 12), ctx.timezone);
  if (!all.length) return { content: `No free slots for ${svc.name} on ${dateLabel}${part ? ` (${part})` : ""}. Offer another day or time of day.`, facts: [dateLabel] };
  const slots = all.slice(0, MAX_SLOTS);
  const facts = new Set<string>([dateLabel]);
  const lines = slots.map((s, i) => {
    const t = fmtTime(s.startAt, ctx.timezone);
    facts.add(t); facts.add(`${dateLabel} at ${t}`);
    const name = staff.find((x) => x.id === s.staffId)?.name ?? "";
    return `${i + 1}. ${dateLabel} at ${t} with ${name} (start: ${fmtLocalIso(s.startAt, ctx.timezone)})`;
  });
  if (svc.price_minor != null && svc.currency) facts.add(formatPrice(svc.price_minor, svc.currency));
  facts.add(`${svc.duration_min} min`);
  const more = all.length > slots.length ? `\n${all.length - slots.length} later slots exist that day; use part_of_day to see them.` : "";
  return { content: `Free slots for ${svc.name} (${svc.duration_min} min):\n${lines.join("\n")}${more}\nTo reserve one, call hold_slot with its start value.`, facts: [...facts] };
}

function holdSlot(input: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const bad = badInput(input, ["service", "start", "staff"]);
  if (bad) return bad;
  const service = str(input, "service");
  if (!service) return fail("service must be the service name.");
  const start = parseLocalDateTime(input.start);
  if (!start) return fail("start must be a local date-time like 2026-12-15T10:00 (no time zone suffix).");
  if (start.minuteOfDay % SLOT_GRID_MIN !== 0) return fail("Slots start on the quarter hour. Use a start value from find_slots.");
  if (input.staff !== undefined && !str(input, "staff", 80)) return fail("staff must be a staff member's name, or left out.");
  const { db, now } = ctx;

  return db.transaction((): ToolResult => {
    const done = (h: HoldRow, again: boolean): ToolResult => {
      const d = describe(db, ctx.timezone, h);
      return { content: `${again ? "Already held" : "Held"}: ${d.text}. The hold lasts ${LIMITS.holdMinutes} minutes. Nothing is booked yet: call request_confirmation so the customer can confirm.`, facts: d.facts };
    };
    const prior = db.exec<HoldRow>("SELECT * FROM booking_holds WHERE idempotency_key = ?", ctx.idempotencyKey)[0];
    if (prior) return prior.contact_id === ctx.contactId ? done(prior, true) : fail("That request was already used.");

    const svc = resolveService(db, service);
    if (isErr(svc)) return svc;
    const staff = resolveStaff(db, svc.id, str(input, "staff", 80));
    if (isErr(staff)) return staff;

    const cap = ctx.contactVerified ? LIMITS.maxHoldsVerified : LIMITS.maxHoldsUnverified;
    const live = db.exec<{ n: number }>("SELECT count(*) AS n FROM booking_holds WHERE contact_id = ? AND expires_at > ?", ctx.contactId, now)[0]?.n ?? 0;
    if (live >= cap) return fail(`This customer already has ${live} slot(s) on hold, the maximum. Call request_confirmation for the held slot, or wait until it expires.`);

    let chosen: Slot | null = null;
    for (const s of staff) {
      const slot = slotAt(db, ctx.timezone, start, start.minuteOfDay, s.id, svc.duration_min!);
      if (slot && slot.startAt > now && isFree(db, s.id, slot.startAt, slot.endAt, now)) { chosen = slot; break; }
    }
    if (!chosen) return fail("That slot is not available (taken, outside opening hours, or in the past). Call find_slots again and offer other times.");

    // A pending reschedule request by this (verified) contact turns this hold into a move of that booking.
    let target: string | null = null;
    if (ctx.contactVerified) {
      const intent = db.exec<{ booking_id: string }>("SELECT booking_id FROM booking_change_intents WHERE contact_id = ? AND expires_at > ?", ctx.contactId, now)[0];
      if (intent && db.exec("SELECT 1 FROM bookings WHERE id = ? AND contact_id = ? AND status IN ('confirmed','requested')", intent.booking_id, ctx.contactId).length) {
        target = intent.booking_id;
      }
      db.exec("DELETE FROM booking_change_intents WHERE contact_id = ?", ctx.contactId);
    }
    const id = newId("hold");
    db.exec(
      `INSERT INTO booking_holds (id, contact_id, conversation_id, item_id, staff_id, start_at, end_at, expires_at, kind, target_booking_id, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ctx.contactId, ctx.conversationId, svc.id, chosen.staffId, chosen.startAt, chosen.endAt,
      now + LIMITS.holdMinutes * 60_000, target ? "reschedule" : "new", target, ctx.idempotencyKey, now);
    return done(db.exec<HoldRow>("SELECT * FROM booking_holds WHERE id = ?", id)[0]!, false);
  });
}

function requestConfirmation(input: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const bad = badInput(input, []);
  if (bad) return bad;
  const hold = ctx.db.exec<HoldRow>(
    "SELECT * FROM booking_holds WHERE contact_id = ? AND expires_at > ? ORDER BY created_at DESC, id DESC LIMIT 1", ctx.contactId, ctx.now)[0];
  if (!hold) return fail("There is no live hold for this customer. Call hold_slot first (holds expire after a few minutes).");
  const d = describe(ctx.db, ctx.timezone, hold);
  let summary = `Please confirm: ${d.text}.`;
  const facts = [...d.facts];
  if (hold.kind === "reschedule" && hold.target_booking_id) {
    const old = ctx.db.exec<BookingRow>("SELECT * FROM bookings WHERE id = ? AND contact_id = ?", hold.target_booking_id, ctx.contactId)[0];
    if (old) {
      const o = describe(ctx.db, ctx.timezone, old);
      summary = `Please confirm the change: ${d.text}. This replaces your booking on ${fmtDate(old.start_at, ctx.timezone)} at ${fmtTime(old.start_at, ctx.timezone)}.`;
      facts.push(...o.facts);
    }
  }
  if (!ctx.contactVerified) summary += " The team will approve your request.";
  return {
    content: "Confirmation buttons sent to the customer. The booking is NOT made until they tap Confirm.",
    facts: [...new Set(facts)],
    sendAndEndTurn: {
      type: "buttons", text: summary,
      buttons: [{ id: `booking:confirm:${hold.id}`, title: "Confirm" }, { id: `booking:change:${hold.id}`, title: "Change" }],
    },
  };
}

function listMyBookings(input: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const bad = badInput(input, []);
  if (bad) return bad;
  if (!ctx.contactVerified) return fail(NOT_VERIFIED);
  const rows = upcoming(ctx);
  if (!rows.length) return { content: "This customer has no upcoming bookings." };
  const facts = new Set<string>();
  const lines = rows.map((r, i) => {
    const d = describe(ctx.db, ctx.timezone, r);
    d.facts.forEach((f) => facts.add(f));
    return `${i + 1}. ${d.text}${r.status === "requested" ? " [awaiting approval]" : ""}`;
  });
  return { content: `Upcoming bookings (use the number as booking_ref):\n${lines.join("\n")}`, facts: [...facts] };
}

function requestChange(input: Record<string, unknown>, ctx: ToolContext): ToolResult {
  const bad = badInput(input, ["booking_ref", "action"]);
  if (bad) return bad;
  if (!ctx.contactVerified) return fail(NOT_VERIFIED);
  const ref = typeof input.booking_ref === "number" ? String(input.booking_ref) : input.booking_ref;
  if (typeof ref !== "string" || !/^\d{1,2}$/.test(ref.trim())) return fail("booking_ref must be the number shown by list_my_bookings, such as 1.");
  const action = input.action;
  if (action !== "cancel" && action !== "reschedule") return fail("action must be cancel or reschedule.");
  const booking = upcoming(ctx)[Number(ref.trim()) - 1];
  if (!booking) return fail("No upcoming booking with that number. Call list_my_bookings and use a number from it.");
  const d = describe(ctx.db, ctx.timezone, booking);
  if (action === "cancel") {
    return {
      content: "Cancel buttons sent to the customer. The booking is NOT cancelled until they tap the button.",
      facts: d.facts,
      sendAndEndTurn: {
        type: "buttons", text: `Cancel this booking? ${d.text}.`,
        buttons: [{ id: `booking:cancel:${booking.id}`, title: "Cancel booking" }, { id: `booking:keep:${booking.id}`, title: "Keep booking" }],
      },
    };
  }
  ctx.db.exec(
    "INSERT INTO booking_change_intents (contact_id, booking_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(contact_id) DO UPDATE SET booking_id = excluded.booking_id, expires_at = excluded.expires_at",
    ctx.contactId, booking.id, ctx.now + RESCHEDULE_INTENT_MS);
  // TODO: the old slot stays busy until the move is confirmed, so a new time overlapping the old one is refused.
  return {
    content: `Reschedule started for: ${d.text}. The existing booking stays in place until the customer confirms a new time. Now use find_slots, hold_slot and request_confirmation for the new time.`,
    facts: d.facts,
  };
}

/* ---------- button replies (the only place a booking is made or cancelled by a customer) ---------- */

function confirmHold(holdId: string, ctx: ToolContext): ButtonOutcome {
  const { db, now } = ctx;
  const key = `hold:${holdId}`;
  const gone: ButtonOutcome = {
    reply: text("Sorry, that booking request is no longer available. Let's find you another time."),
    historyNote: "Customer tapped Confirm but the hold was not found.", continueWithAgent: true,
  };
  return db.transaction((): ButtonOutcome => {
    const confirmed = (b: BookingRow, again: boolean): ButtonOutcome => {
      const d = describe(db, ctx.timezone, b);
      return b.status === "requested"
        ? { reply: text(`Thanks! Your request is in: ${d.text}. The team will confirm it shortly.`), historyNote: again ? undefined : `Customer requested a booking: ${d.text}. Awaiting staff approval.` }
        : { reply: text(`You're booked: ${d.text}.`), historyNote: again ? undefined : `Customer confirmed booking: ${d.text}.` };
    };
    // Double delivery of the same button: the booking already exists; repeat the answer, create nothing.
    const existing = db.exec<BookingRow>("SELECT * FROM bookings WHERE idempotency_key = ?", key)[0];
    if (existing) return existing.contact_id === ctx.contactId ? confirmed(existing, true) : gone;

    const hold = db.exec<HoldRow>("SELECT * FROM booking_holds WHERE id = ? AND contact_id = ?", holdId, ctx.contactId)[0];
    if (!hold) return gone;
    if (hold.expires_at <= now) {
      db.exec("DELETE FROM booking_holds WHERE id = ?", hold.id);
      return { reply: text("Sorry, that hold has expired, so the slot was released. Let's check the time again."), historyNote: "Customer tapped Confirm after the hold expired; nothing was booked.", continueWithAgent: true };
    }
    if (!isFree(db, hold.staff_id, hold.start_at, hold.end_at, now, hold.id)) {
      db.exec("DELETE FROM booking_holds WHERE id = ?", hold.id);
      return { reply: text("Sorry, that time has just been taken. Let's find you another one."), historyNote: "Customer tapped Confirm but the slot was no longer free; nothing was booked.", continueWithAgent: true };
    }
    const id = newId("bk");
    db.exec(
      `INSERT INTO bookings (id, contact_id, conversation_id, item_id, staff_id, start_at, end_at, status, created_by, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'customer', ?, ?)`,
      id, ctx.contactId, ctx.conversationId, hold.item_id, hold.staff_id, hold.start_at, hold.end_at,
      ctx.contactVerified ? "confirmed" : "requested", key, now);
    if (hold.kind === "reschedule" && hold.target_booking_id && ctx.contactVerified) {
      db.exec("UPDATE bookings SET status = 'cancelled' WHERE id = ? AND contact_id = ? AND status IN ('confirmed','requested')", hold.target_booking_id, ctx.contactId);
    }
    db.exec("DELETE FROM booking_holds WHERE id = ?", hold.id);
    return confirmed(db.exec<BookingRow>("SELECT * FROM bookings WHERE id = ?", id)[0]!, false);
  });
}

function cancelBooking(bookingId: string, ctx: ToolContext): ButtonOutcome {
  const notFound: ButtonOutcome = { reply: text("Sorry, I couldn't find that booking."), historyNote: "Customer tapped Cancel but no matching booking of theirs was found.", continueWithAgent: true };
  if (!ctx.contactVerified) return notFound;
  return ctx.db.transaction((): ButtonOutcome => {
    const b = ctx.db.exec<BookingRow>("SELECT * FROM bookings WHERE id = ? AND contact_id = ?", bookingId, ctx.contactId)[0];
    if (!b) return notFound;
    const d = describe(ctx.db, ctx.timezone, b);
    if (b.status === "cancelled") return { reply: text(`That booking is already cancelled: ${d.text}.`) };
    if (b.status !== "confirmed" && b.status !== "requested") return notFound;
    ctx.db.exec("UPDATE bookings SET status = 'cancelled' WHERE id = ?", b.id);
    return { reply: text(`Your booking is cancelled: ${d.text}.`), historyNote: `Customer cancelled booking: ${d.text}.` };
  });
}

/* ---------- pack ---------- */

export function createBookingPack(): SkillPack {
  return {
    name: "booking",
    migrations: bookingMigrations,
    tools: [
      {
        name: "find_slots",
        description: "Find up to 6 free appointment slots for a service on one date, in the business's local time. Use before offering any time.",
        input_schema: {
          type: "object",
          properties: {
            service: { type: "string", description: "Service name as returned by search_items." },
            date: { type: "string", description: "Local date, YYYY-MM-DD." },
            staff: { type: "string", description: "Optional staff member's name." },
            part_of_day: { type: "string", enum: ["morning", "afternoon", "evening"] },
          },
          required: ["service", "date"], additionalProperties: false,
        },
      },
      {
        name: "hold_slot",
        description: `Reserve one slot for this customer for ${LIMITS.holdMinutes} minutes. This does not book it. After a successful hold, call request_confirmation.`,
        input_schema: {
          type: "object",
          properties: {
            service: { type: "string", description: "Service name." },
            start: { type: "string", description: "Local start date-time from find_slots, e.g. 2026-12-15T10:00." },
            staff: { type: "string", description: "Optional staff member's name." },
          },
          required: ["service", "start"], additionalProperties: false,
        },
      },
      {
        name: "request_confirmation",
        description: "Send the customer Confirm / Change buttons for their held slot and end your turn. Only the customer's tap makes the booking.",
        input_schema: { type: "object", properties: {}, additionalProperties: false },
      },
      {
        name: "list_my_bookings",
        description: "List this customer's own upcoming bookings, numbered. Verified customers only.",
        input_schema: { type: "object", properties: {}, additionalProperties: false },
      },
      {
        name: "request_change",
        description: "Start a cancellation or a reschedule of one of this customer's own upcoming bookings. Cancel sends the customer buttons and ends your turn; reschedule keeps the booking until a new time is confirmed. Verified customers only.",
        input_schema: {
          type: "object",
          properties: {
            booking_ref: { type: "string", description: "The number from list_my_bookings, e.g. \"1\"." },
            action: { type: "string", enum: ["cancel", "reschedule"] },
          },
          required: ["booking_ref", "action"], additionalProperties: false,
        },
      },
    ],
    promptFragment:
      "Booking: use find_slots, then hold_slot, then request_confirmation. You cannot confirm, cancel or move a booking yourself; " +
      "only the customer's button tap does that. Never say a booking is made, cancelled or changed unless a note in the conversation says so. " +
      "Offer only times returned by find_slots. For changes, call list_my_bookings then request_change.",
    execute(toolName, input, ctx): ToolResult {
      try {
        switch (toolName) {
          case "find_slots": return findSlots(input, ctx);
          case "hold_slot": return holdSlot(input, ctx);
          case "request_confirmation": return requestConfirmation(input, ctx);
          case "list_my_bookings": return listMyBookings(input, ctx);
          case "request_change": return requestChange(input, ctx);
          default: return fail(`Unknown tool ${toolName}.`);
        }
      } catch {
        return fail("The booking system had a problem. Try once more, then hand over.");
      }
    },
    onButton(payloadId, ctx): ButtonOutcome | null {
      const r = /^booking:(confirm|change|cancel|keep):([A-Za-z0-9_-]{1,80})$/.exec(payloadId);
      if (!r) return null;
      const action = r[1], id = r[2]!;
      if (action === "confirm") return confirmHold(id, ctx);
      if (action === "change") {
        ctx.db.exec("DELETE FROM booking_holds WHERE id = ? AND contact_id = ?", id, ctx.contactId);
        return { historyNote: "Customer tapped Change: they want a different time. The held slot was released.", continueWithAgent: true };
      }
      if (action === "cancel") return cancelBooking(id, ctx);
      return { reply: text("No problem, your booking stays as it is."), historyNote: "Customer chose to keep their booking." };
    },
    contactContext(ctx): string {
      if (!ctx.contactVerified) return "";
      const rows = upcoming(ctx);
      if (!rows.length) return "";
      return "This customer's upcoming bookings:\n" + rows.map((r, i) =>
        `${i + 1}. ${describe(ctx.db, ctx.timezone, r).text}${r.status === "requested" ? " [awaiting approval]" : ""}`).join("\n");
    },
  };
}
