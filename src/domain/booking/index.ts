// Booking skill. The model can find and hold slots and ask the customer to confirm; only the customer's
// button reply (onButton) turns a hold into a booking or cancels one. All slot maths is in the tenant time zone.
import type { ButtonOutcome, Db, OutboundContent, SkillPack, SkillPackJobs, TickEffect, ToolContext, ToolResult } from "../../shared/contracts";
import { LIMITS, newId } from "../../shared/contracts";
import { fmtDate, fmtLocalIso, fmtTime, localParts, localToUtc, parseDate, parseLocalDateTime, weekdayOf } from "../common/time";
import { badInput, fail, formatPrice, str, tableExists } from "../common/util";
import { validateHours } from "../knowledge/index";

export const SLOT_GRID_MIN = 15;
export const MAX_SLOTS = 6;
const HOUR_MS = 60 * 60 * 1000;
const TICK_REMINDER_BATCH = 200;

export interface BookingPackOptions {
  /** Language of the booking_reminder template. Default "en". */
  reminderLanguage?: string;
  /** Idle minutes kept before and after every booking for the same staff member or resource. Default 0. */
  bufferMinutes?: number;
  /** A slot must start at least this many minutes from now. Default 60. */
  minNoticeMinutes?: number;
  /** Furthest local date that can be booked, in days from today. Default 60. */
  maxDaysAhead?: number;
  /** If set, the pack gets `confirmationTemplate(db, timezone, bookingId)` describing the booking_confirmation template in this language. */
  confirmationTemplateLanguage?: string;
}
/** The booking pack: a SkillPack with the timer hook, plus the optional confirmation-template describer. */
export type BookingPack = SkillPack & SkillPackJobs & {
  confirmationTemplate?(db: Db, timezone: string, bookingId: string): OutboundContent | null;
};
interface Rules { bufferMin: number; minNoticeMin: number; maxDaysAhead: number }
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
    // Rooms, chairs, tables. `type` groups interchangeable ones (added in place on 12 Dec 2026: the table had no writer before).
    `CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'resource', active INTEGER NOT NULL DEFAULT 1)`,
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
}, {
  id: "booking_002",
  sql: [
    // Split shifts: several ranges per staff member and weekday. Rebuild with a wider key; safe to run again.
    `CREATE TABLE IF NOT EXISTS staff_hours_split (staff_id TEXT NOT NULL, weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
       open_min INTEGER NOT NULL, close_min INTEGER NOT NULL, PRIMARY KEY (staff_id, weekday, open_min))`,
    `INSERT OR IGNORE INTO staff_hours_split (staff_id, weekday, open_min, close_min) SELECT staff_id, weekday, open_min, close_min FROM staff_hours`,
    `DROP TABLE staff_hours`,
    `ALTER TABLE staff_hours_split RENAME TO staff_hours`,
    // A service needs one free resource of each listed type (e.g. "chair"). No rows = needs none.
    `CREATE TABLE IF NOT EXISTS item_resources (item_id TEXT NOT NULL, resource_type TEXT NOT NULL, PRIMARY KEY (item_id, resource_type))`,
    // Which resources a hold or booking occupies. owner_id is a hold id until Confirm, then the booking id.
    `CREATE TABLE IF NOT EXISTS resource_use (owner_id TEXT NOT NULL, resource_id TEXT NOT NULL, PRIMARY KEY (owner_id, resource_id))`,
    `CREATE INDEX IF NOT EXISTS resource_use_resource ON resource_use (resource_id)`,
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
export interface Resource { id: string; name: string; type: string; active: boolean }
const cleanType = (t: string): string => (t ?? "").trim().toLowerCase();
/** Creates or updates a resource. Resources of the same type are interchangeable. */
export function createResource(db: Db, input: { id?: string; name: string; type: string; active?: boolean }): Resource {
  const name = (input.name ?? "").trim(), type = cleanType(input.type);
  if (!name) throw new Error("resource name is required");
  if (!type) throw new Error("resource type is required");
  const id = input.id ?? newId("res");
  db.exec("INSERT INTO resources (id, name, type, active) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, active = excluded.active",
    id, name, type, input.active === false ? 0 : 1);
  return { id, name, type, active: input.active !== false };
}
export function listResources(db: Db): Resource[] {
  return db.exec<{ id: string; name: string; type: string; active: number }>("SELECT * FROM resources ORDER BY type, name COLLATE NOCASE, id")
    .map((r) => ({ id: r.id, name: r.name, type: r.type, active: !!r.active }));
}
/** Replaces the resource types a service needs (one free resource of each type per booking). */
export function setItemResources(db: Db, itemId: string, types: string[]): void {
  const clean = [...new Set(types.map(cleanType))];
  if (clean.some((t) => !t)) throw new Error("resource type is required");
  db.transaction(() => {
    db.exec("DELETE FROM item_resources WHERE item_id = ?", itemId);
    for (const t of clean) db.exec("INSERT INTO item_resources (item_id, resource_type) VALUES (?, ?)", itemId, t);
  });
}
/** Replaces one staff member's week. Empty list = follows business hours again. Several rows on a weekday = split shift. */
export function setStaffHours(db: Db, staffId: string, rows: { weekday: number; openMin: number; closeMin: number }[]): void {
  validateHours(rows);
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
  if (tableExists(db, "resource_use")) {
    db.exec("DELETE FROM resource_use WHERE owner_id NOT IN (SELECT id FROM booking_holds) AND owner_id NOT IN (SELECT id FROM bookings)");
  }
}
/** Confirmed bookings whose end has passed become completed. Returns nothing; safe to call often. */
export function completePastBookings(db: Db, now: number): void {
  db.exec("UPDATE bookings SET status = 'completed' WHERE status = 'confirmed' AND end_at <= ?", now);
}

/* ---------- WhatsApp utility templates ---------- */

/** Body parameters shared by booking_reminder and booking_confirmation: [service name, date, time], date and time in tz. */
export function bookingTemplateParams(db: Db, tz: string, b: { itemId: string; startAt: number }): string[] {
  const name = tableExists(db, "items") ? db.exec<{ name: string }>("SELECT name FROM items WHERE id = ?", b.itemId)[0]?.name : undefined;
  return [name ?? "Appointment", fmtDate(b.startAt, tz), fmtTime(b.startAt, tz)];
}
/** The booking_confirmation template for a confirmed booking, for the engine to send when the 24-hour window is closed. null if not confirmed. */
export function bookingConfirmationTemplate(db: Db, tz: string, bookingId: string, language = "en"): OutboundContent | null {
  const b = db.exec<BookingRow>("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'", bookingId)[0];
  if (!b) return null;
  return { type: "template", name: "booking_confirmation", language, bodyParams: bookingTemplateParams(db, tz, { itemId: b.item_id, startAt: b.start_at }) };
}

/**
 * Timer work for the booking pack: purge expired holds, complete past bookings, and emit one reminder per confirmed
 * booking starting 23 to 25 hours from now. Bookings are marked reminded here; the engine also dedupes on dedupeKey.
 */
export function bookingTick(db: Db, now: number, timezone: string, language = "en"): TickEffect[] {
  return db.transaction(() => {
    purgeExpiredHolds(db, now);
    completePastBookings(db, now);
    const due = db.exec<BookingRow>(
      "SELECT * FROM bookings WHERE status = 'confirmed' AND reminded_at IS NULL AND start_at >= ? AND start_at <= ? ORDER BY start_at, id LIMIT ?",
      now + 23 * HOUR_MS, now + 25 * HOUR_MS, TICK_REMINDER_BATCH);
    return due.map((b): TickEffect => {
      markReminded(db, b.id, now);
      return {
        contactId: b.contact_id, conversationId: b.conversation_id, dedupeKey: `booking:reminder:${b.id}`,
        content: { type: "template", name: "booking_reminder", language, bodyParams: bookingTemplateParams(db, timezone, { itemId: b.item_id, startAt: b.start_at }) },
      };
    });
  });
}

/* ---------- slot maths ---------- */

export interface Slot { startAt: number; endAt: number; staffId: string }

interface Range { open: number; close: number }
/** Open ranges (minutes of the local day) for a staff member on a weekday: business hours intersected with staff hours. */
function windowsFor(db: Db, staffId: string, weekday: number): Range[] {
  let ranges: Range[] = [{ open: 0, close: 1440 }];
  let configured = false;
  const q = (sql: string, ...p: unknown[]) => db.exec<{ open_min: number; close_min: number }>(sql, ...p).map((r) => ({ open: r.open_min, close: r.close_min }));
  if (tableExists(db, "hours") && (db.exec<{ n: number }>("SELECT count(*) AS n FROM hours")[0]?.n ?? 0) > 0) {
    ranges = q("SELECT open_min, close_min FROM hours WHERE weekday = ? ORDER BY open_min", weekday);
    configured = true;
  }
  if ((db.exec<{ n: number }>("SELECT count(*) AS n FROM staff_hours WHERE staff_id = ?", staffId)[0]?.n ?? 0) > 0) {
    const own = q("SELECT open_min, close_min FROM staff_hours WHERE staff_id = ? AND weekday = ? ORDER BY open_min", staffId, weekday);
    ranges = ranges.flatMap((r) => own.map((o) => ({ open: Math.max(r.open, o.open), close: Math.min(r.close, o.close) })));
    configured = true;
  }
  // Neither business hours nor staff hours set: offer nothing rather than the whole day.
  return configured ? ranges.filter((r) => r.open < r.close) : [];
}

/** The slot starting at a local wall time, if it is on the grid, exists (DST) and fits one open range. Ignores bookings. */
function slotAt(db: Db, tz: string, date: { y: number; m: number; d: number }, minuteOfDay: number, staffId: string, durationMin: number,
  windows: Range[] = windowsFor(db, staffId, weekdayOf(date.y, date.m, date.d))): Slot | null {
  if (minuteOfDay % SLOT_GRID_MIN !== 0) return null;
  const w = windows.find((x) => minuteOfDay >= x.open && minuteOfDay < x.close);
  if (!w) return null;
  const startAt = localToUtc(date.y, date.m, date.d, minuteOfDay, tz);
  if (startAt === null) return null; // wall time skipped by a clock change
  const endAt = startAt + durationMin * 60_000; // real elapsed time, so a clock change never shortens a service
  const closeAt = localToUtc(date.y, date.m, date.d, w.close, tz) ?? startAt + (w.close - minuteOfDay) * 60_000;
  return endAt <= closeAt ? { startAt, endAt, staffId } : null;
}

interface Ignore { bufferMin?: number; ignoreHoldId?: string; ignoreBookingId?: string }

/** True if nothing overlaps [startAt, endAt) (widened by the buffer) for this staff member: bookings, live holds, time off. */
function isFree(db: Db, staffId: string, startAt: number, endAt: number, now: number, o: Ignore = {}): boolean {
  const buf = (o.bufferMin ?? 0) * 60_000, s = startAt - buf, e = endAt + buf;
  if (db.exec("SELECT 1 FROM bookings WHERE staff_id = ? AND status != 'cancelled' AND start_at < ? AND end_at > ? AND id != ? LIMIT 1",
    staffId, e, s, o.ignoreBookingId ?? "").length) return false;
  if (db.exec("SELECT 1 FROM booking_holds WHERE staff_id = ? AND expires_at > ? AND start_at < ? AND end_at > ? AND id != ? LIMIT 1",
    staffId, now, e, s, o.ignoreHoldId ?? "").length) return false;
  if (db.exec("SELECT 1 FROM time_off WHERE staff_id = ? AND start_at < ? AND end_at > ? LIMIT 1", staffId, endAt, startAt).length) return false;
  return true;
}

/** True if a booking or live hold occupies this resource during [startAt, endAt) widened by the buffer. */
function resourceBusy(db: Db, resourceId: string, startAt: number, endAt: number, now: number, o: Ignore = {}): boolean {
  const buf = (o.bufferMin ?? 0) * 60_000, s = startAt - buf, e = endAt + buf;
  if (db.exec(
    `SELECT 1 FROM resource_use u JOIN bookings b ON b.id = u.owner_id
     WHERE u.resource_id = ? AND b.status != 'cancelled' AND b.start_at < ? AND b.end_at > ? AND b.id != ? LIMIT 1`,
    resourceId, e, s, o.ignoreBookingId ?? "").length) return true;
  return db.exec(
    `SELECT 1 FROM resource_use u JOIN booking_holds h ON h.id = u.owner_id
     WHERE u.resource_id = ? AND h.expires_at > ? AND h.start_at < ? AND h.end_at > ? AND h.id != ? LIMIT 1`,
    resourceId, now, e, s, o.ignoreHoldId ?? "").length > 0;
}

/** Candidate resources per type a service needs, in a fixed order. Empty list = the service needs no resource. */
function resourcePools(db: Db, itemId: string): string[][] {
  if (!tableExists(db, "item_resources")) return [];
  return db.exec<{ resource_type: string }>("SELECT resource_type FROM item_resources WHERE item_id = ? ORDER BY resource_type", itemId)
    .map((t) => db.exec<{ id: string }>("SELECT id FROM resources WHERE type = ? AND active = 1 ORDER BY name COLLATE NOCASE, id", t.resource_type).map((r) => r.id));
}
/** One free resource from each pool, or null if some pool has none free. */
function pickResources(db: Db, pools: string[][], startAt: number, endAt: number, now: number, o: Ignore = {}): string[] | null {
  const out: string[] = [];
  for (const pool of pools) {
    const free = pool.find((id) => !resourceBusy(db, id, startAt, endAt, now, o));
    if (!free) return null;
    out.push(free);
  }
  return out;
}

export interface SlotOptions {
  /** The service: its required resources must be free too. */
  itemId?: string;
  bufferMin?: number;
  /** Slots starting sooner than this many minutes from now are left out. Default 0. */
  minNoticeMin?: number;
  /** A booking being moved: its own time does not block the new one. */
  ignoreBookingId?: string;
}

/** Free slots on one local date for the given staff (in preference order), earliest first, one per start time. */
export function freeSlots(db: Db, tz: string, date: { y: number; m: number; d: number }, staffIds: string[], durationMin: number, now: number,
  filter?: (minuteOfDay: number) => boolean, opts: SlotOptions = {}): Slot[] {
  const byStart = new Map<number, Slot>();
  const pools = opts.itemId ? resourcePools(db, opts.itemId) : [];
  const ign: Ignore = { bufferMin: opts.bufferMin, ignoreBookingId: opts.ignoreBookingId };
  const earliest = now + (opts.minNoticeMin ?? 0) * 60_000;
  const weekday = weekdayOf(date.y, date.m, date.d);
  for (const staffId of staffIds) {
    const windows = windowsFor(db, staffId, weekday);
    if (!windows.length) continue;
    for (let min = 0; min < 1440; min += SLOT_GRID_MIN) {
      if (filter && !filter(min)) continue;
      const s = slotAt(db, tz, date, min, staffId, durationMin, windows);
      if (!s || s.startAt <= now || s.startAt < earliest || byStart.has(s.startAt)) continue;
      if (isFree(db, staffId, s.startAt, s.endAt, now, ign) && pickResources(db, pools, s.startAt, s.endAt, now, ign)) byStart.set(s.startAt, s);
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

/** The booking a verified contact is in the middle of moving, if any. */
function pendingMove(ctx: ToolContext): string | null {
  if (!ctx.contactVerified) return null;
  const intent = ctx.db.exec<{ booking_id: string }>("SELECT booking_id FROM booking_change_intents WHERE contact_id = ? AND expires_at > ?", ctx.contactId, ctx.now)[0];
  if (!intent) return null;
  return ctx.db.exec("SELECT 1 FROM bookings WHERE id = ? AND contact_id = ? AND status IN ('confirmed','requested')", intent.booking_id, ctx.contactId).length
    ? intent.booking_id : null;
}
/** Whole local days from today to the date (negative = past). */
function daysAhead(ctx: ToolContext, date: { y: number; m: number; d: number }): number {
  const today = localParts(ctx.now, ctx.timezone);
  return (Date.UTC(date.y, date.m - 1, date.d) - Date.UTC(today.y, today.m - 1, today.d)) / DAY_MS;
}

function findSlots(input: Record<string, unknown>, ctx: ToolContext, rules: Rules): ToolResult {
  const bad = badInput(input, ["service", "date", "staff", "part_of_day"]);
  if (bad) return bad;
  const service = str(input, "service");
  if (!service) return fail("service must be the service name.");
  const date = parseDate(input.date);
  if (!date) return fail("date must be a real date as YYYY-MM-DD.");
  const part = input.part_of_day;
  if (part !== undefined && part !== "morning" && part !== "afternoon" && part !== "evening") return fail("part_of_day must be morning, afternoon or evening.");
  if (input.staff !== undefined && !str(input, "staff", 80)) return fail("staff must be a staff member's name, or left out.");
  const dayDiff = daysAhead(ctx, date);
  if (dayDiff < 0) return fail(`That date is in the past. Today is ${fmtLocalIso(ctx.now, ctx.timezone).slice(0, 10)}.`);
  if (dayDiff > rules.maxDaysAhead) return fail(`That date is too far ahead. Bookings open up to ${rules.maxDaysAhead} days ahead.`);
  const svc = resolveService(ctx.db, service);
  if (isErr(svc)) return svc;
  const staff = resolveStaff(ctx.db, svc.id, str(input, "staff", 80));
  if (isErr(staff)) return staff;
  const filter = part === "morning" ? (m: number) => m < 720 : part === "afternoon" ? (m: number) => m >= 720 && m < 1020
    : part === "evening" ? (m: number) => m >= 1020 : undefined;
  const all = freeSlots(ctx.db, ctx.timezone, date, staff.map((s) => s.id), svc.duration_min!, ctx.now, filter,
    { itemId: svc.id, bufferMin: rules.bufferMin, minNoticeMin: rules.minNoticeMin, ignoreBookingId: pendingMove(ctx) ?? undefined });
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

function holdSlot(input: Record<string, unknown>, ctx: ToolContext, rules: Rules): ToolResult {
  const bad = badInput(input, ["service", "start", "staff"]);
  if (bad) return bad;
  const service = str(input, "service");
  if (!service) return fail("service must be the service name.");
  const start = parseLocalDateTime(input.start);
  if (!start) return fail("start must be a local date-time like 2026-12-15T10:00 (no time zone suffix).");
  if (start.minuteOfDay % SLOT_GRID_MIN !== 0) return fail("Slots start on the quarter hour. Use a start value from find_slots.");
  if (input.staff !== undefined && !str(input, "staff", 80)) return fail("staff must be a staff member's name, or left out.");
  const { db, now } = ctx;
  if (daysAhead(ctx, start) > rules.maxDaysAhead) return fail(`That date is too far ahead. Bookings open up to ${rules.maxDaysAhead} days ahead.`);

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

    // A pending reschedule request by this (verified) contact turns this hold into a move of that booking;
    // the booking being moved does not block its own old time.
    const target = pendingMove(ctx);
    const ign: Ignore = { bufferMin: rules.bufferMin, ignoreBookingId: target ?? undefined };
    const pools = resourcePools(db, svc.id);
    let chosen: Slot | null = null;
    let resources: string[] = [];
    for (const s of staff) {
      const slot = slotAt(db, ctx.timezone, start, start.minuteOfDay, s.id, svc.duration_min!);
      if (!slot || slot.startAt <= now || slot.startAt < now + rules.minNoticeMin * 60_000) continue;
      if (!isFree(db, s.id, slot.startAt, slot.endAt, now, ign)) continue;
      const picked = pickResources(db, pools, slot.startAt, slot.endAt, now, ign);
      if (picked) { chosen = slot; resources = picked; break; }
    }
    if (!chosen) return fail("That slot is not available (taken, outside opening hours, too soon, or in the past). Call find_slots again and offer other times.");
    if (ctx.contactVerified) db.exec("DELETE FROM booking_change_intents WHERE contact_id = ?", ctx.contactId);
    const id = newId("hold");
    db.exec(
      `INSERT INTO booking_holds (id, contact_id, conversation_id, item_id, staff_id, start_at, end_at, expires_at, kind, target_booking_id, idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ctx.contactId, ctx.conversationId, svc.id, chosen.staffId, chosen.startAt, chosen.endAt,
      now + LIMITS.holdMinutes * 60_000, target ? "reschedule" : "new", target, ctx.idempotencyKey, now);
    for (const r of resources) db.exec("INSERT OR IGNORE INTO resource_use (owner_id, resource_id) VALUES (?, ?)", id, r);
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
  // The old booking stays in place until the move is confirmed, but it does not block its own time for the new hold.
  return {
    content: `Reschedule started for: ${d.text}. The existing booking stays in place until the customer confirms a new time. Now use find_slots, hold_slot and request_confirmation for the new time.`,
    facts: d.facts,
  };
}

/* ---------- button replies (the only place a booking is made or cancelled by a customer) ---------- */

function confirmHold(holdId: string, ctx: ToolContext, rules: Rules): ButtonOutcome {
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
    const moving = hold.kind === "reschedule" && hold.target_booking_id && ctx.contactVerified ? hold.target_booking_id : undefined;
    const ign: Ignore = { bufferMin: rules.bufferMin, ignoreHoldId: hold.id, ignoreBookingId: moving };
    const used = db.exec<{ resource_id: string }>("SELECT resource_id FROM resource_use WHERE owner_id = ?", hold.id).map((r) => r.resource_id);
    if (!isFree(db, hold.staff_id, hold.start_at, hold.end_at, now, ign) || used.some((r) => resourceBusy(db, r, hold.start_at, hold.end_at, now, ign))) {
      db.exec("DELETE FROM booking_holds WHERE id = ?", hold.id);
      db.exec("DELETE FROM resource_use WHERE owner_id = ?", hold.id);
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
    db.exec("UPDATE resource_use SET owner_id = ? WHERE owner_id = ?", id, hold.id);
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

export function createBookingPack(opts: BookingPackOptions = {}): BookingPack {
  const num = (v: number | undefined, d: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : d);
  const rules: Rules = { bufferMin: num(opts.bufferMinutes, 0), minNoticeMin: num(opts.minNoticeMinutes, 60), maxDaysAhead: num(opts.maxDaysAhead, 60) };
  const reminderLanguage = opts.reminderLanguage || "en";
  const confirmLanguage = opts.confirmationTemplateLanguage;
  const pack: BookingPack = {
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
          case "find_slots": return findSlots(input, ctx, rules);
          case "hold_slot": return holdSlot(input, ctx, rules);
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
      if (action === "confirm") return confirmHold(id, ctx, rules);
      if (action === "change") {
        if (ctx.db.exec("SELECT 1 FROM booking_holds WHERE id = ? AND contact_id = ?", id, ctx.contactId).length) {
          ctx.db.exec("DELETE FROM booking_holds WHERE id = ?", id);
          ctx.db.exec("DELETE FROM resource_use WHERE owner_id = ?", id);
        }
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
    onTick({ db, now, timezone }): TickEffect[] {
      return bookingTick(db, now, timezone, reminderLanguage);
    },
  };
  if (confirmLanguage) pack.confirmationTemplate = (db, timezone, bookingId) => bookingConfirmationTemplate(db, timezone, bookingId, confirmLanguage);
  return pack;
}
