// Wave 2 (12 Dec 2026): timer hook, resources, split shifts, buffers, notice, request_phone, lead score / source / CSV,
// industry templates, Arabic search.
import { beforeEach, describe, expect, it } from "vitest";
import { createNodeDb } from "../../test/helpers/nodeDb";
import type { Db, ToolContext, ToolResult } from "../shared/contracts";
import {
  allMigrations, applyMigrations, applyIndustryTemplate, bookingConfirmationTemplate, cancelBookingByStaff, createBookingPack, createCorePack,
  createKnowledgePack, createLeadsPack, createResource, createStaff, exportLeadsCsv, getHours, getLeadFields, INDUSTRY_TEMPLATES, listIndustryTemplates,
  listItems, listLeads, listPolicies, listResources, normaliseText, scoreLead, searchItems, setHours, setItemResources, setLeadFields, setPolicy,
  setStaffHours, upsertItem, type BookingPack,
} from "./index";

const DUBAI = "Asia/Dubai";
const LONDON = "Europe/London";
const NOW = Date.UTC(2026, 11, 14, 6, 0); // Mon 14 Dec 2026: 10:00 in Dubai, 06:00 in London
const HOUR = 3_600_000;
const allDays = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, openMin: 540, closeMin: 1080 }));
let db: Db;
let n = 0;

function ctx(contactId: string, over: Partial<ToolContext> = {}): ToolContext {
  return { db, now: NOW, timezone: DUBAI, contactId, conversationId: `conv_${contactId}`, contactVerified: true, channel: "whatsapp", idempotencyKey: `w${++n}`, ...over };
}
const run = (p: BookingPack, tool: string, input: Record<string, unknown>, c: ToolContext) => p.execute(tool, input, c) as ToolResult;
const holdIdOf = (contactId: string) => db.exec<{ id: string }>("SELECT id FROM booking_holds WHERE contact_id = ? ORDER BY created_at DESC, rowid DESC", contactId)[0]?.id;
const rows = () => db.exec<{ id: string; contact_id: string; status: string; start_at: number; staff_id: string; reminded_at: number | null }>("SELECT * FROM bookings ORDER BY rowid");

function bookingDb(): Db {
  const d = createNodeDb();
  const migrations = allMigrations([createKnowledgePack(), createBookingPack()]);
  applyMigrations(d, migrations);
  applyMigrations(d, migrations); // idempotent, including the table rebuilds
  upsertItem(d, { id: "svc_cut", kind: "service", name: "Haircut", priceMinor: 5000, currency: "AED", durationMin: 30 }, NOW);
  setHours(d, allDays);
  createStaff(d, { id: "st_sara", name: "Sara" });
  return d;
}
/** Holds and confirms; returns the booking id. */
function book(p: BookingPack, contactId: string, start: string, over: Partial<ToolContext> = {}): string {
  const r = run(p, "hold_slot", { service: "Haircut", start }, ctx(contactId, over));
  expect(r.isError, r.content).toBeFalsy();
  expect(p.onButton!(`booking:confirm:${holdIdOf(contactId)}`, ctx(contactId, over))?.reply).toMatchObject({ type: "text" });
  return db.exec<{ id: string }>("SELECT id FROM bookings WHERE contact_id = ? ORDER BY rowid DESC", contactId)[0]!.id;
}

describe("booking onTick", () => {
  beforeEach(() => { db = bookingDb(); });

  it("sends one reminder 23 to 25 hours ahead, with date and time in the tenant time zone (Asia/Dubai)", () => {
    const pack = createBookingPack();
    const id = book(pack, "a", "2026-12-15T10:00");  // exactly 24 hours ahead
    book(pack, "b", "2026-12-15T13:00");             // 27 hours ahead: not yet
    const effects = pack.onTick!({ db, now: NOW, timezone: DUBAI });
    expect(effects).toEqual([{
      contactId: "a", conversationId: "conv_a", dedupeKey: `booking:reminder:${id}`,
      content: { type: "template", name: "booking_reminder", language: "en", bodyParams: ["Haircut", "Tue 15 Dec 2026", "10:00"] },
    }]);
    expect(pack.onTick!({ db, now: NOW, timezone: DUBAI })).toEqual([]);
    expect(pack.onTick!({ db, now: NOW + 60_000, timezone: DUBAI })).toEqual([]);
    expect(rows().map((r) => r.reminded_at)).toEqual([NOW, null]);
    const later = pack.onTick!({ db, now: NOW + 3 * HOUR, timezone: DUBAI });
    expect(later.map((e) => e.contactId)).toEqual(["b"]);
    expect(later[0]!.content).toMatchObject({ bodyParams: ["Haircut", "Tue 15 Dec 2026", "13:00"] });
    expect(pack.onTick!({ db, now: NOW + 3 * HOUR, timezone: DUBAI })).toEqual([]);
  });

  it("fires once for a Europe/London booking, in London time, and uses the language option", () => {
    const pack = createBookingPack({ reminderLanguage: "ar" });
    const id = book(pack, "a", "2026-12-15T10:00", { timezone: LONDON }); // 10:00 UTC, 28 hours ahead
    expect(rows()[0]!.start_at).toBe(Date.UTC(2026, 11, 15, 10, 0));
    expect(pack.onTick!({ db, now: NOW, timezone: LONDON })).toEqual([]);
    let sent = 0;
    for (let t = NOW; t <= NOW + 30 * HOUR; t += 60_000) {
      for (const e of pack.onTick!({ db, now: t, timezone: LONDON })) {
        sent++;
        expect(t).toBe(NOW + 3 * HOUR); // the first minute inside the 25-hour mark
        expect(e).toEqual({
          contactId: "a", conversationId: "conv_a", dedupeKey: `booking:reminder:${id}`,
          content: { type: "template", name: "booking_reminder", language: "ar", bodyParams: ["Haircut", "Tue 15 Dec 2026", "10:00"] },
        });
      }
    }
    expect(sent).toBe(1);
  });

  it("does not remind cancelled or requested bookings, or ones already inside 23 hours", () => {
    const pack = createBookingPack();
    const a = book(pack, "a", "2026-12-15T10:00");
    cancelBookingByStaff(db, a);
    book(pack, "web", "2026-12-15T10:30", { contactVerified: false, channel: "web" }); // a request
    book(pack, "c", "2026-12-14T15:00"); // 5 hours ahead
    expect(pack.onTick!({ db, now: NOW, timezone: DUBAI })).toEqual([]);
    expect(pack.onTick!({ db, now: NOW + 30 * 60_000, timezone: DUBAI })).toEqual([]);
  });

  it("purges expired holds and completes confirmed bookings after their end", () => {
    const pack = createBookingPack();
    const a = book(pack, "a", "2026-12-14T12:00"); // ends 12:30 Dubai = NOW + 2.5 h
    const cancelled = book(pack, "b", "2026-12-14T13:00");
    cancelBookingByStaff(db, cancelled);
    createResource(db, { id: "chair_1", name: "Chair 1", type: "chair" });
    setItemResources(db, "svc_cut", ["chair"]);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-14T16:00" }, ctx("c")).isError).toBeFalsy();
    expect(db.exec("SELECT 1 FROM resource_use").length).toBe(1);

    pack.onTick!({ db, now: NOW + 5 * 60_000, timezone: DUBAI });
    expect(db.exec("SELECT 1 FROM booking_holds").length).toBe(1);
    expect(rows().map((r) => r.status)).toEqual(["confirmed", "cancelled"]);

    pack.onTick!({ db, now: NOW + 11 * 60_000, timezone: DUBAI });
    expect(db.exec("SELECT 1 FROM booking_holds").length).toBe(0);
    expect(db.exec("SELECT 1 FROM resource_use").length).toBe(0);

    pack.onTick!({ db, now: NOW + 2.5 * HOUR - 1, timezone: DUBAI });
    expect(rows()[0]!.status).toBe("confirmed");
    expect(pack.onTick!({ db, now: NOW + 2.5 * HOUR, timezone: DUBAI })).toEqual([]);
    expect(rows().map((r) => [r.id, r.status])).toEqual([[a, "completed"], [cancelled, "cancelled"]]);
  });

  it("keeps the in-window text reply on Confirm and describes the confirmation template only when asked", () => {
    const plain = createBookingPack();
    expect(plain.confirmationTemplate).toBeUndefined();
    const pack = createBookingPack({ confirmationTemplateLanguage: "ar" });
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a")).isError).toBeFalsy();
    const out = pack.onButton!(`booking:confirm:${holdIdOf("a")}`, ctx("a"));
    expect(out?.reply).toEqual({ type: "text", text: "You're booked: Haircut on Tue 15 Dec 2026 at 10:00 with Sara (AED 50.00, 30 min)." });
    const id = rows()[0]!.id;
    expect(pack.confirmationTemplate!(db, DUBAI, id)).toEqual({ type: "template", name: "booking_confirmation", language: "ar", bodyParams: ["Haircut", "Tue 15 Dec 2026", "10:00"] });
    expect(bookingConfirmationTemplate(db, DUBAI, id)).toMatchObject({ language: "en" });
    expect(bookingConfirmationTemplate(db, DUBAI, "bk_nope")).toBeNull();
    cancelBookingByStaff(db, id);
    expect(pack.confirmationTemplate!(db, DUBAI, id)).toBeNull();
  });
});

describe("slot maths", () => {
  beforeEach(() => { db = bookingDb(); });

  it("resources: one chair cannot be used by two staff at once", () => {
    const pack = createBookingPack();
    createStaff(db, { id: "st_tom", name: "Tom" });
    createResource(db, { id: "chair_1", name: "Chair 1", type: "Chair" });
    setItemResources(db, "svc_cut", ["chair"]);
    expect(listResources(db)).toEqual([{ id: "chair_1", name: "Chair 1", type: "chair", active: true }]);

    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a")).content).toContain("with Sara");
    // Tom is free at 10:00, the only chair is not.
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:15", staff: "Tom" }, ctx("b")).isError).toBe(true);
    const slots = run(pack, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("b")).content;
    expect(slots).toContain("at 09:30");
    expect(slots).not.toMatch(/at 09:45|at 10:00|at 10:15/);
    expect(slots).toContain("at 10:30");

    pack.onButton!(`booking:confirm:${holdIdOf("a")}`, ctx("a"));
    const bookingId = rows()[0]!.id;
    expect(db.exec("SELECT owner_id, resource_id FROM resource_use")).toEqual([{ owner_id: bookingId, resource_id: "chair_1" }]);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b")).isError).toBe(true); // still one chair

    createResource(db, { id: "chair_2", name: "Chair 2", type: "chair" });
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b")).content).toContain("with Tom");
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("c")).isError).toBe(true); // both staff busy

    cancelBookingByStaff(db, bookingId); // frees Sara and chair 1
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("c")).content).toContain("with Sara");
    expect(db.exec("SELECT 1 FROM booking_holds").length).toBe(2);
  });

  it("resources: an inactive or missing resource type means no slots; services without a type are unaffected", () => {
    const pack = createBookingPack();
    upsertItem(db, { id: "svc_wash", kind: "service", name: "Wash", durationMin: 15 }, NOW);
    setItemResources(db, "svc_cut", ["room"]);
    expect(run(pack, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a")).content).toMatch(/^No free slots/);
    createResource(db, { id: "room_1", name: "Room", type: "room", active: false });
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Wash", start: "2026-12-15T10:00" }, ctx("a")).isError).toBeFalsy();
    expect(() => createResource(db, { name: "X", type: " " })).toThrow();
  });

  it("split shifts for the business: no slot runs over the break", () => {
    const pack = createBookingPack();
    setHours(db, [0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => [{ weekday, openMin: 960, closeMin: 1200 }, { weekday, openMin: 540, closeMin: 780 }]));
    expect(getHours(db).filter((h) => h.weekday === 2)).toEqual([{ weekday: 2, openMin: 540, closeMin: 780 }, { weekday: 2, openMin: 960, closeMin: 1200 }]);
    const r = run(pack, "find_slots", { service: "Haircut", date: "2026-12-15", part_of_day: "afternoon" }, ctx("a")).content;
    expect(r).toContain("1. Tue 15 Dec 2026 at 12:00");
    expect(r).toContain("3. Tue 15 Dec 2026 at 12:30");
    expect(r).toContain("4. Tue 15 Dec 2026 at 16:00");
    expect(r).not.toMatch(/at 12:45|at 13:|at 14:|at 15:/);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T12:45" }, ctx("a")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T14:00" }, ctx("a")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T19:30" }, ctx("a")).isError).toBeFalsy();
    const hours = (createKnowledgePack().execute("get_hours", {}, ctx("a")) as ToolResult);
    expect(hours.content).toContain("Tuesday: 09:00-13:00, 16:00-20:00");
    expect(hours.facts).toEqual(expect.arrayContaining(["09:00-13:00", "16:00-20:00"]));
    expect(() => setHours(db, [{ weekday: 1, openMin: 540, closeMin: 780 }, { weekday: 1, openMin: 720, closeMin: 900 }])).toThrow(/overlap/);
  });

  it("split shifts for staff, intersected with business hours", () => {
    const pack = createBookingPack();
    setStaffHours(db, "st_sara", [{ weekday: 2, openMin: 480, closeMin: 600 }, { weekday: 2, openMin: 1020, closeMin: 1140 }]); // 08-10 and 17-19; business 09-18
    const r = run(pack, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a")).content;
    expect(r.match(/at (\d\d:\d\d) with/g)).toEqual(["at 09:00 with", "at 09:15 with", "at 09:30 with", "at 17:00 with", "at 17:15 with", "at 17:30 with"]);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T08:00" }, ctx("a")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T12:00" }, ctx("a")).isError).toBe(true);
    expect(() => setStaffHours(db, "st_sara", [{ weekday: 2, openMin: 480, closeMin: 600 }, { weekday: 2, openMin: 590, closeMin: 700 }])).toThrow(/overlap/);
  });

  it("buffer minutes keep a gap before and after every booking and hold", () => {
    const pack = createBookingPack({ bufferMinutes: 15 });
    book(pack, "a", "2026-12-15T10:00"); // 10:00-10:30
    const r = run(pack, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("b")).content;
    expect(r.match(/at (\d\d:\d\d) with/g)).toEqual(["at 09:00 with", "at 09:15 with", "at 10:45 with", "at 11:00 with", "at 11:15 with", "at 11:30 with"]);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T09:30" }, ctx("b")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:30" }, ctx("b")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:45" }, ctx("b")).isError).toBeFalsy();
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T11:15" }, ctx("c")).isError).toBe(true); // inside b's hold buffer
    expect(pack.onButton!(`booking:confirm:${holdIdOf("b")}`, ctx("b"))?.reply).toMatchObject({ text: expect.stringMatching(/^You're booked/) });
  });

  it("minimum notice defaults to 60 minutes and maximum days ahead to 60; both are options", () => {
    const pack = createBookingPack();
    expect(run(pack, "find_slots", { service: "Haircut", date: "2026-12-14" }, ctx("a")).content).toContain("1. Mon 14 Dec 2026 at 11:00");
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-14T10:45" }, ctx("a")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-14T11:00" }, ctx("a")).isError).toBeFalsy();
    expect(run(pack, "find_slots", { service: "Haircut", date: "2027-02-12" }, ctx("b")).isError).toBeFalsy(); // day 60
    expect(run(pack, "find_slots", { service: "Haircut", date: "2027-02-13" }, ctx("b")).content).toMatch(/too far ahead/);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2027-02-13T10:00" }, ctx("b")).content).toMatch(/too far ahead/);

    const loose = createBookingPack({ minNoticeMinutes: 0, maxDaysAhead: 90 });
    expect(run(loose, "find_slots", { service: "Haircut", date: "2026-12-14" }, ctx("c")).content).toContain("1. Mon 14 Dec 2026 at 10:15");
    expect(run(loose, "hold_slot", { service: "Haircut", start: "2027-02-13T10:00" }, ctx("c")).isError).toBeFalsy();
    const strict = createBookingPack({ minNoticeMinutes: 24 * 60 });
    expect(run(strict, "find_slots", { service: "Haircut", date: "2026-12-14" }, ctx("d")).content).toMatch(/^No free slots/);
    expect(run(strict, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("d")).content).toContain("1. Tue 15 Dec 2026 at 10:00");
  });

  it("a booking can be moved onto a time that overlaps its own old slot (staff and resource)", () => {
    const pack = createBookingPack();
    createResource(db, { id: "chair_1", name: "Chair 1", type: "chair" });
    setItemResources(db, "svc_cut", ["chair"]);
    const old = book(pack, "a", "2026-12-15T10:00");
    // Without a reschedule in progress the old booking blocks its neighbours, also for its owner.
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:15" }, ctx("a")).isError).toBe(true);

    expect(run(pack, "request_change", { booking_ref: "1", action: "reschedule" }, ctx("a")).isError).toBeFalsy();
    expect(run(pack, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a")).content).toContain("at 10:15");
    expect(run(pack, "find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("b")).content).not.toContain("at 10:15"); // only the owner
    const held = run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:15" }, ctx("a"));
    expect(held.isError, held.content).toBeFalsy();
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b")).isError).toBe(true);
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:30" }, ctx("b")).isError).toBe(true);
    expect(rows().map((r) => r.status)).toEqual(["confirmed"]); // nothing moved yet

    const out = pack.onButton!(`booking:confirm:${holdIdOf("a")}`, ctx("a"));
    expect(out?.reply).toMatchObject({ text: expect.stringContaining("at 10:15") });
    expect(rows().map((r) => [r.id === old, r.status])).toEqual([[true, "cancelled"], [false, "confirmed"]]);
    expect(rows()[1]!.start_at).toBe(Date.UTC(2026, 11, 15, 6, 15));
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b")).isError).toBe(true);  // overlaps the new time
    expect(run(pack, "hold_slot", { service: "Haircut", start: "2026-12-15T09:45" }, ctx("b")).isError).toBeFalsy(); // old 10:00 start is released
  });
});

describe("core request_phone", () => {
  const core = createCorePack();
  const ask = (c: ToolContext, input: Record<string, unknown> = { reason: "So the team can call you back." }) => core.execute("request_phone", input, c) as ToolResult;
  beforeEach(() => { db = createNodeDb(); });

  it("asks only when the contact has no phone", () => {
    // No contacts table at all (it belongs to the tenant module): treated as no phone.
    expect(ask(ctx("c1"))).toMatchObject({ sendAndEndTurn: { type: "request_phone", text: "So the team can call you back." } });
    db.exec("CREATE TABLE contacts (id TEXT PRIMARY KEY, verified INTEGER NOT NULL DEFAULT 0, phone TEXT, profile_name TEXT, created_at INTEGER NOT NULL)");
    db.exec("INSERT INTO contacts (id, phone, created_at) VALUES ('c1', NULL, 0), ('c2', '971500000001', 0), ('c3', '', 0)");
    expect(ask(ctx("c1")).sendAndEndTurn).toMatchObject({ type: "request_phone" });
    expect(ask(ctx("c3")).sendAndEndTurn).toMatchObject({ type: "request_phone" });
    const known = ask(ctx("c2"));
    expect(known.isError).toBe(true);
    expect(known.content).toMatch(/already known/);
    expect(known.sendAndEndTurn).toBeUndefined();
    expect(known.content).not.toContain("971500000001");
  });

  it("prefers contactHasPhone from the context, refuses on web, and validates input", () => {
    db.exec("CREATE TABLE contacts (id TEXT PRIMARY KEY, phone TEXT)");
    db.exec("INSERT INTO contacts (id, phone) VALUES ('c2', '971500000001')");
    const withFlag = (v: boolean, id: string) => ({ ...ctx(id), contactHasPhone: v }) as ToolContext;
    expect(ask(withFlag(true, "c1")).content).toMatch(/already known/);
    expect(ask(withFlag(false, "c2")).sendAndEndTurn).toMatchObject({ type: "request_phone" });
    const web = ask(ctx("c1", { channel: "web", contactVerified: false }));
    expect(web.isError).toBe(true);
    expect(web.sendAndEndTurn).toBeUndefined();
    for (const input of [{}, { reason: "" }, { reason: 5 }, { reason: "x".repeat(301) }, { reason: "ok", phone: "1" }]) {
      expect(ask(ctx("c1"), input).isError).toBe(true);
    }
    const tool = core.tools.find((t) => t.name === "request_phone")!;
    expect(Object.keys(tool.input_schema.properties)).toEqual(["reason"]);
  });
});

describe("leads: score, source and export", () => {
  const fields = [{ key: "name", label: "Full name", required: true }, { key: "budget", label: "Budget" }, { key: "phone", label: "Phone", required: true }];
  beforeEach(() => {
    db = createNodeDb();
    applyMigrations(db, createLeadsPack().migrations);
    setLeadFields(db, fields);
  });
  const web = (id: string): ToolContext => ctx(id, { contactVerified: false, channel: "web" });

  it("scores the share of required fields plus keyword weights", () => {
    const pack = createLeadsPack({ keywordWeights: { urgent: 20, "Just looking": -30 } });
    pack.execute("save_lead_field", { key: "name", value: "Asha" }, web("a"));
    expect(listLeads(db)[0]!.score).toBe(50);
    pack.execute("save_lead_field", { key: "budget", value: "2M, URGENT move" }, web("a"));
    expect(listLeads(db)[0]!.score).toBe(70);
    pack.execute("save_lead_field", { key: "phone", value: "0500000001" }, web("a"));
    expect((pack.execute("submit_lead", {}, web("a")) as ToolResult).isError).toBeFalsy();
    expect(listLeads(db)[0]).toMatchObject({ status: "submitted", score: 120 });

    const f = getLeadFields(db);
    expect(scoreLead({}, f)).toBe(0);
    expect(scoreLead({ name: "A", phone: "1" }, f)).toBe(100);
    expect(scoreLead({ name: "just looking" }, f, { "just looking": -80 })).toBe(0); // never negative
    expect(scoreLead({ budget: "1" }, f.map((x) => ({ ...x, required: false })))).toBe(33); // no required fields: share of all
    expect(scoreLead({ a: "x" }, [])).toBe(0);
  });

  it("fills source_ref from the callback, or from the conversation's referral when the table exists", () => {
    const seen: string[] = [];
    const custom = createLeadsPack({ sourceFor: (conversationId, d) => { seen.push(conversationId); expect(d).toBe(db); return "ad_42"; } });
    custom.execute("save_lead_field", { key: "name", value: "Asha" }, web("a"));
    custom.execute("save_lead_field", { key: "budget", value: "1" }, web("a"));
    expect(seen).toEqual(["conv_a"]); // once, when the lead is created
    expect(listLeads(db)[0]!.sourceRef).toBe("ad_42");

    const pack = createLeadsPack();
    pack.execute("save_lead_field", { key: "name", value: "B" }, web("b")); // no conversations table
    db.exec("CREATE TABLE conversations (id TEXT PRIMARY KEY, referral TEXT)");
    db.exec("INSERT INTO conversations (id, referral) VALUES (?, ?), (?, ?), (?, NULL), (?, ?)",
      "conv_c", JSON.stringify({ ctwaClid: "clid_1", sourceId: "ad_9" }), "conv_d", JSON.stringify({ sourceId: "ad_9", headline: "Offer" }), "conv_e", "conv_f", "{not json");
    for (const c of ["c", "d", "e", "f"]) pack.execute("save_lead_field", { key: "name", value: c }, web(c));
    createLeadsPack({ sourceFor: () => { throw new Error("boom"); } }).execute("save_lead_field", { key: "name", value: "g" }, web("g"));
    const by = Object.fromEntries(listLeads(db).map((l) => [l.contactId, l.sourceRef]));
    expect(by).toEqual({ a: "ad_42", b: null, c: "clid_1", d: "ad_9", e: null, f: null, g: null });
  });

  it("exports CSV with formula-injection escaping and quoting", () => {
    const pack = createLeadsPack({ sourceFor: () => "=cmd|' /C calc'!A0" });
    const values: [string, string, string][] = [["a", "=SUM(A1:A9)", "+971500000001"], ["b", "-5", "@handle"], ["c", 'Asha "Ash", K', "plain"]];
    values.forEach(([c, name, phone], i) => {
      pack.execute("save_lead_field", { key: "name", value: name }, { ...web(c), now: NOW + i });
      pack.execute("save_lead_field", { key: "phone", value: phone }, { ...web(c), now: NOW + i });
    });
    pack.execute("submit_lead", {}, { ...web("a"), now: NOW + 10 });
    const lines = exportLeadsCsv(db).split("\r\n");
    expect(lines[0]).toBe("id,status,created_at,submitted_at,score,source_ref,name,budget,phone");
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe("");
    const tail = (line: string) => line.slice(line.indexOf(",") + 1);
    expect(tail(lines[1]!)).toBe(`submitted,2026-12-14T06:00:00.000Z,2026-12-14T06:00:00.010Z,100,'=cmd|' /C calc'!A0,'=SUM(A1:A9),,'+971500000001`);
    expect(tail(lines[2]!)).toBe(`collecting,2026-12-14T06:00:00.001Z,,100,'=cmd|' /C calc'!A0,'-5,,'@handle`);
    expect(tail(lines[3]!)).toBe(`collecting,2026-12-14T06:00:00.002Z,,100,'=cmd|' /C calc'!A0,"Asha ""Ash"", K",,plain`);
    for (const line of lines.slice(1, 4)) for (const cell of line.split(",")) expect(cell).not.toMatch(/^"?[=+\-@]/);
    db.exec("DELETE FROM leads");
    expect(exportLeadsCsv(db)).toBe("id,status,created_at,submitted_at,score,source_ref,name,budget,phone\r\n");
  });
});

describe("industry templates", () => {
  const packs = () => [createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()];
  beforeEach(() => { db = createNodeDb(); applyMigrations(db, allMigrations(packs())); });
  const counts = () => ({
    items: db.exec("SELECT 1 FROM items").length, hours: db.exec("SELECT 1 FROM hours").length, policies: db.exec("SELECT 1 FROM policies").length,
    leadFields: db.exec("SELECT 1 FROM lead_fields").length, staff: db.exec("SELECT 1 FROM staff").length,
  });
  const ARABIC = /[\u0600-\u06FF]/;

  it("lists the five templates, none for health care, each complete in English and Arabic", () => {
    expect(listIndustryTemplates().map((t) => t.id)).toEqual(["salon_barber", "real_estate_agent", "home_services", "tutor_fitness", "restaurant"]);
    expect(JSON.stringify(INDUSTRY_TEMPLATES)).not.toMatch(/clinic|dental|dentist|doctor|medical centre|pharmacy|hospital/i);
    for (const t of INDUSTRY_TEMPLATES) {
      const texts = [t.label, t.description, t.tone, ...t.alwaysHandoverTopics, ...t.items.flatMap((i) => [i.name, i.description]),
        ...t.leadFields.map((f) => f.label), ...t.policies.map((p) => p.label)];
      for (const x of texts) {
        expect(x.en.trim(), t.id).not.toBe("");
        expect(x.en, t.id).not.toMatch(ARABIC);
        expect(x.ar, `${t.id}: ${x.en}`).toMatch(ARABIC);
      }
      expect(t.items.every((i) => i.priceMinor === null)).toBe(true);
      expect(JSON.stringify(t)).not.toMatch(/\b(AED|USD|SAR|GBP|EUR)\b|[$£€]\s?\d/);
      expect(t.policies.map((p) => p.key)).toEqual(expect.arrayContaining(["cancellation", "deposits"]));
      expect(t.hours.length).toBeGreaterThan(0);
      expect(t.alwaysHandoverTopics.length).toBeGreaterThan(0);
      expect(t.promptFragment.length).toBeGreaterThan(40);
      expect(t.promptFragment.length).toBeLessThan(500);
      expect(t.skills).toContain("knowledge");
      expect(t.skills).toContain("leads");
      expect(new Set(t.items.map((i) => i.key)).size).toBe(t.items.length);
    }
    expect(INDUSTRY_TEMPLATES.find((t) => t.id === "real_estate_agent")!.leadFields.map((f) => f.key)).toEqual(["buy_or_rent", "area", "budget", "bedrooms", "move_in_date"]);
    expect(INDUSTRY_TEMPLATES.find((t) => t.id === "home_services")!.leadFields.map((f) => f.key)).toEqual(["service_needed", "address_area", "preferred_time", "photos_note"]);
    expect(listIndustryTemplates().find((t) => t.id === "restaurant")).toMatchObject({ skills: ["knowledge", "leads"], serviceCount: 0 });
  });

  it("applies every template; applying twice adds nothing", () => {
    for (const t of INDUSTRY_TEMPLATES) {
      db = createNodeDb();
      applyMigrations(db, allMigrations(packs()));
      const first = applyIndustryTemplate(db, t.id, { now: NOW });
      const after = counts();
      expect(after, t.id).toEqual({ items: t.items.length, hours: t.hours.length, policies: t.policies.length, leadFields: t.leadFields.length, staff: 0 });
      expect(first.created).toEqual({ items: t.items.length, leadFields: t.leadFields.length, policies: t.policies.length, hoursSet: true, staff: false });
      const second = applyIndustryTemplate(db, t.id, { now: NOW + 1 });
      expect(counts(), t.id).toEqual(after);
      expect(second.created).toEqual({ items: 0, leadFields: 0, policies: 0, hoursSet: false, staff: false });
      expect(second.skills).toEqual(t.skills);
      expect(second.profilePatch).toEqual({ instructions: t.tone.en, alwaysHandoverTopics: t.alwaysHandoverTopics.map((x) => x.en) });
      expect(second.promptFragment).toBe(t.promptFragment);
    }
  });

  it("starter items have no price and stay switched off; blank policies never reach the agent", () => {
    applyIndustryTemplate(db, "salon_barber", { now: NOW });
    const items = listItems(db);
    expect(items.every((i) => i.priceMinor === null && i.currency === null && !i.active)).toBe(true);
    expect(items.filter((i) => i.kind === "service").every((i) => (i.durationMin ?? 0) > 0)).toBe(true);
    expect(listPolicies(db)).toEqual([{ key: "cancellation", text: "" }, { key: "deposits", text: "" }, { key: "late_arrival", text: "" }]);
    const knowledge = createKnowledgePack();
    const context = knowledge.systemContext!(db);
    expect(context).not.toMatch(/Policies|cancellation|Example service/);
    expect((knowledge.execute("get_policy", { topic: "cancellation" }, ctx("a")) as ToolResult).content).toMatch(/has not written any policies/);
    expect((knowledge.execute("search_items", { query: "example service" }, ctx("a")) as ToolResult).content).toMatch(/No matching/);
    setPolicy(db, "cancellation", "Free up to 24 hours before.");
    expect((knowledge.execute("get_policy", { topic: "cancellation" }, ctx("a")) as ToolResult).content).toContain("Free up to 24 hours before.");
    expect(applyIndustryTemplate(db, "salon_barber", { activateStarterItems: true }).created.items).toBe(0); // existing rows are left alone
  });

  it("keeps what the owner already set, writes Arabic on request, and can add a first staff member", () => {
    setHours(db, [{ weekday: 1, openMin: 600, closeMin: 660 }]);
    setLeadFields(db, [{ key: "area", label: "Neighbourhood", required: false }, { key: "notes", label: "Notes" }]);
    setPolicy(db, "cancellation", "Owner text.");
    const r = applyIndustryTemplate(db, "real_estate_agent", { language: "ar", now: NOW, firstStaffName: " Omar ", activateStarterItems: true });
    expect(getHours(db)).toEqual([{ weekday: 1, openMin: 600, closeMin: 660 }]);
    expect(getLeadFields(db).map((f) => [f.key, f.label, f.required])).toEqual([
      ["area", "Neighbourhood", false], ["notes", "Notes", false], ["buy_or_rent", "شراء أم إيجار", true], ["budget", "الميزانية", true],
      ["bedrooms", "عدد غرف النوم", false], ["move_in_date", "تاريخ الانتقال", false],
    ]);
    expect(listPolicies(db).find((p) => p.key === "cancellation")!.text).toBe("Owner text.");
    expect(r.created).toEqual({ items: 5, leadFields: 4, policies: 2, hoursSet: false, staff: true });
    expect(r.language).toBe("ar");
    expect(r.profilePatch.instructions).toMatch(ARABIC);
    expect(r.profilePatch.alwaysHandoverTopics.every((x) => ARABIC.test(x))).toBe(true);
    expect(listItems(db).every((i) => ARABIC.test(i.name) && i.active)).toBe(true);
    expect(db.exec("SELECT id, name FROM staff")).toEqual([{ id: "tpl_staff_1", name: "Omar" }]);

    upsertItem(db, { id: "tpl_real_estate_agent_viewing", kind: "service", name: "Villa viewing", durationMin: 60 }, NOW);
    applyIndustryTemplate(db, "real_estate_agent", { language: "ar", firstStaffName: "Someone else" });
    expect(listItems(db).find((i) => i.id === "tpl_real_estate_agent_viewing")!.name).toBe("Villa viewing");
    expect(db.exec("SELECT 1 FROM staff").length).toBe(1);
  });

  it("restaurant creates no services, and an unknown template throws", () => {
    const r = applyIndustryTemplate(db, "restaurant", { firstStaffName: "Lina" });
    expect(r.skills).toEqual(["knowledge", "leads"]);
    expect(listItems(db).every((i) => i.kind === "faq")).toBe(true);
    expect(r.created.staff).toBe(false);
    expect(() => applyIndustryTemplate(db, "dental_clinic")).toThrow(/unknown industry template/);
    expect(counts().staff).toBe(0);
  });

  it("skips tables of skills that are not installed", () => {
    db = createNodeDb();
    applyMigrations(db, createKnowledgePack().migrations);
    const r = applyIndustryTemplate(db, "salon_barber", { firstStaffName: "Sara" });
    expect(r.created).toMatchObject({ leadFields: 0, staff: false, hoursSet: true });
  });
});

describe("knowledge: Arabic and English matching, get_item_details", () => {
  const pack = createKnowledgePack();
  const k = (tool: string, input: Record<string, unknown>) => pack.execute(tool, input, ctx("a")) as ToolResult;
  const names = (q: string) => searchItems(db, q).map((i) => i.name);
  beforeEach(() => {
    db = createNodeDb();
    applyMigrations(db, pack.migrations);
    upsertItem(db, { kind: "service", name: "قصّ الشَّعر", description: "قص وتصفيف للرجال", priceMinor: 5000, currency: "AED", durationMin: 30 }, NOW);
    upsertItem(db, { kind: "service", name: "صبغة كاملة", description: "تشمل الغسيل. المدة قد تصل إلى 120 دقيقة.", priceMinor: 25000, currency: "AED", durationMin: 90 }, NOW);
    upsertItem(db, { kind: "service", name: "مانيكير أظافر", priceMinor: 8000, currency: "AED", durationMin: 45 }, NOW);
    upsertItem(db, { kind: "product", name: "حلوى العيد", description: "علبة هدية" }, NOW);
    upsertItem(db, { kind: "faq", name: "أين الموقع؟", description: "شارع الإمارات، مبنى 12" }, NOW);
    upsertItem(db, { kind: "product", name: "Café Latte Blend", description: "Crème brûlée notes" }, NOW);
    upsertItem(db, { kind: "service", name: "Beard Trim", priceMinor: 3000, currency: "AED", durationMin: 15 }, NOW);
  });

  it("normalises alef, ya, ta marbuta, diacritics, tatweel and case", () => {
    expect(normaliseText("أَحْمَد إبراهيم آمنة ٱلله")).toBe("احمد ابراهيم امنه الله");
    expect(normaliseText("مستشفى")).toBe(normaliseText("مستشفي"));
    expect(normaliseText("صبغة")).toBe(normaliseText("صبغه"));
    expect(normaliseText("شـــعـــر")).toBe("شعر");
    expect(normaliseText("CAFÉ Crème")).toBe("cafe creme");
  });

  it("finds Arabic items whatever the spelling variant", () => {
    expect(names("قص شعر")[0]).toBe("قصّ الشَّعر");          // no shadda, no article
    expect(names("الشعر")).toContain("قصّ الشَّعر");
    expect(names("قَصُّ")).toContain("قصّ الشَّعر");          // query with diacritics
    expect(names("صبغه")).toEqual(["صبغة كاملة"]);            // ha for ta marbuta
    expect(names("اظافر")).toEqual(["مانيكير أظافر"]);        // bare alef for hamza
    expect(names("الأظافر")).toEqual(["مانيكير أظافر"]);
    expect(names("حلوي")).toEqual(["حلوى العيد"]);            // ya for alef maqsura
    expect(names("الامارات")).toEqual(["أين الموقع؟"]);       // description, hamza below
    expect(names("مانكير")).toEqual(["مانيكير أظافر"]);       // one letter missing
    expect(names("سيارة")).toEqual([]);
  });

  it("finds English items across case, accents and small typos", () => {
    expect(names("cafe")).toEqual(["Café Latte Blend"]);
    expect(names("CAFÉ LATTÉ")).toEqual(["Café Latte Blend"]);
    expect(names("creme brulee")).toEqual(["Café Latte Blend"]);
    expect(names("berd trim")[0]).toBe("Beard Trim");
    expect(names("beerd")).toEqual(["Beard Trim"]); // one wrong letter (a swap of two letters counts as two edits: not matched)
    expect(names("zzzz")).toEqual([]);
    const r = k("search_items", { query: "صبغه" });
    expect(r.content).toContain("صبغة كاملة (service) | AED 250.00 | 90 min");
    expect(r.facts).toEqual(expect.arrayContaining(["AED 250.00", "90 min"]));
  });

  it("get_item_details returns one item in full, with facts", () => {
    const r = k("get_item_details", { name: "صبغه كامله" });
    expect(r.isError).toBeFalsy();
    expect(r.content).toBe("صبغة كاملة (service)\nPrice: AED 250.00\nDuration: 90 min\nDescription: تشمل الغسيل. المدة قد تصل إلى 120 دقيقة.");
    expect(r.facts).toEqual(expect.arrayContaining(["AED 250.00", "90 min", "120"]));
    expect(k("get_item_details", { name: "beard trim" }).content).toContain("Beard Trim (service)\nPrice: AED 30.00\nDuration: 15 min\nDescription: none");
    const faq = k("get_item_details", { name: "أين الموقع" });
    expect(faq.content).toBe("أين الموقع؟ (faq)\nPrice: not set\nDescription: شارع الإمارات، مبنى 12");
    expect(faq.facts).toEqual(["12"]);
    expect(k("get_item_details", { name: "cafe" }).content).toContain("Café Latte Blend (product)");
  });

  it("get_item_details reports ambiguity and misses, and rejects bad input", () => {
    upsertItem(db, { kind: "service", name: "Beard Trim Deluxe", durationMin: 30 }, NOW);
    expect(k("get_item_details", { name: "beard trim" }).content).toContain("Beard Trim (service)"); // exact name wins
    const many = k("get_item_details", { name: "beard" });
    expect(many.content).toMatch(/More than one item matches: .*Beard Trim.*Beard Trim Deluxe|More than one item matches: .*Beard Trim Deluxe.*Beard Trim/);
    expect(many.facts).toBeUndefined();
    expect(k("get_item_details", { name: "سيارة" }).content).toMatch(/No item with that name/);
    upsertItem(db, { id: "off", kind: "service", name: "Hidden Service", active: false }, NOW);
    expect(k("get_item_details", { name: "Hidden Service" }).content).toMatch(/No item with that name/);
    for (const input of [{}, { name: "" }, { name: 3 }, { name: "x", id: "off" }]) expect(k("get_item_details", input).isError).toBe(true);
    expect(pack.tools.map((t) => t.name)).toEqual(["search_items", "get_item_details", "get_policy", "get_hours"]);
  });
});
