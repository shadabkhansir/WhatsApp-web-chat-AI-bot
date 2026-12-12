import { beforeEach, describe, expect, it } from "vitest";
import { createNodeDb } from "../../../test/helpers/nodeDb";
import { LIMITS, type Db, type ToolContext, type ToolResult } from "../../shared/contracts";
import {
  allMigrations, applyMigrations, createBookingPack, createKnowledgePack, createStaff, setHours, setStaffHours, upsertItem,
  listBookings, cancelBookingByStaff, dueReminders, markReminded, addTimeOff, freeSlots,
} from "../index";
import { fmtLocalIso, localToUtc } from "../common/time";

const pack = createBookingPack({ minNoticeMinutes: 0, maxDaysAhead: 365 }); // wave 1 tests predate the notice and horizon defaults
const DUBAI = "Asia/Dubai";
const NOW = Date.UTC(2026, 11, 14, 6, 0); // Mon 14 Dec 2026, 10:00 in Dubai
let db: Db;
let n = 0;

function ctx(contactId: string, over: Partial<ToolContext> = {}): ToolContext {
  return { db, now: NOW, timezone: DUBAI, contactId, conversationId: `conv_${contactId}`, contactVerified: true, channel: "whatsapp", idempotencyKey: `k${++n}`, ...over };
}
const run = (tool: string, input: Record<string, unknown>, c: ToolContext) => pack.execute(tool, input, c) as ToolResult;
const holdIdOf = (contactId: string) => db.exec<{ id: string }>("SELECT id FROM booking_holds WHERE contact_id = ? ORDER BY created_at DESC, id DESC", contactId)[0]?.id;
const bookings = () => db.exec<{ id: string; contact_id: string; status: string; start_at: number }>("SELECT * FROM bookings ORDER BY created_at, rowid") // rowid: ids are random, so id order was flaky;
const allDays = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, openMin: 540, closeMin: 1080 }));

beforeEach(() => {
  db = createNodeDb();
  applyMigrations(db, allMigrations([createKnowledgePack(), pack]));
  applyMigrations(db, allMigrations([createKnowledgePack(), pack])); // idempotent
  upsertItem(db, { id: "svc_cut", kind: "service", name: "Haircut", priceMinor: 5000, currency: "AED", durationMin: 30 }, NOW);
  setHours(db, allDays);
  createStaff(db, { id: "st_sara", name: "Sara" });
});

describe("tool definitions", () => {
  it("has no confirm tool, no id fields, and closed schemas", () => {
    expect(pack.tools.map((t) => t.name).sort()).toEqual(["find_slots", "hold_slot", "list_my_bookings", "request_change", "request_confirmation"]);
    for (const t of pack.tools) {
      expect(t.input_schema.additionalProperties).toBe(false);
      expect(Object.keys(t.input_schema.properties).some((k) => /contact|tenant|conversation|_id$/.test(k))).toBe(false);
    }
  });
  it("returns errors, never throws, on bad input", () => {
    const c = ctx("a");
    for (const [tool, input] of [
      ["find_slots", {}], ["find_slots", { service: "Haircut", date: "2026-02-30" }], ["find_slots", { service: 5, date: "2026-12-15" }],
      ["find_slots", { service: "Haircut", date: "2026-12-15", contact_id: "x" }], ["find_slots", { service: "Haircut", date: "2026-12-13" }],
      ["hold_slot", { service: "Haircut", start: "tomorrow" }], ["hold_slot", { service: "Haircut", start: "2026-12-15T10:07" }],
      ["hold_slot", { service: "Nope", start: "2026-12-15T10:00" }], ["hold_slot", { service: "Haircut", start: "2026-12-15T10:00Z" }],
      ["request_change", { booking_ref: "bk_123", action: "cancel" }], ["request_change", { booking_ref: "1", action: "delete" }],
      ["request_confirmation", { hold: "x" }], ["nope", {}],
    ] as const) {
      expect(run(tool, input as Record<string, unknown>, c).isError, `${tool} ${JSON.stringify(input)}`).toBe(true);
    }
    expect(run("find_slots", null as unknown as Record<string, unknown>, c).isError).toBe(true);
  });
});

describe("find_slots and hold_slot", () => {
  it("lists up to 6 slots with facts and skips taken ones", () => {
    const r = run("find_slots", { service: "haircut", date: "2026-12-15" }, ctx("a"));
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain("1. Tue 15 Dec 2026 at 09:00 with Sara (start: 2026-12-15T09:00)");
    expect(r.content.match(/^\d\. /gm)?.length).toBe(6);
    expect(r.facts).toEqual(expect.arrayContaining(["Tue 15 Dec 2026", "09:00", "10:15", "AED 50.00", "30 min"]));
    expect(r.content).not.toMatch(/st_sara|svc_cut/);

    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T09:00" }, ctx("b")).isError).toBeFalsy();
    const r2 = run("find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a"));
    expect(r2.content).toContain("1. Tue 15 Dec 2026 at 09:30");
    expect(r2.content).not.toContain("at 09:00");
    expect(r2.content).not.toContain("at 09:15");
  });
  it("respects part of day, today's clock, closed days, staff hours and time off", () => {
    expect(run("find_slots", { service: "Haircut", date: "2026-12-14" }, ctx("a")).content).toContain("1. Mon 14 Dec 2026 at 10:15");
    expect(run("find_slots", { service: "Haircut", date: "2026-12-15", part_of_day: "evening" }, ctx("a")).content).toContain("1. Tue 15 Dec 2026 at 17:00");
    setHours(db, allDays.filter((d) => d.weekday !== 2)); // closed Tuesdays
    expect(run("find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a")).content).toMatch(/^No free slots/);
    setHours(db, allDays);
    setStaffHours(db, "st_sara", [{ weekday: 2, openMin: 780, closeMin: 900 }]);
    const r = run("find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a"));
    expect(r.content).toContain("1. Tue 15 Dec 2026 at 13:00");
    expect(r.content).toContain("6. Tue 15 Dec 2026 at 14:15");
    expect(run("find_slots", { service: "Haircut", date: "2026-12-16" }, ctx("a")).content).toMatch(/^No free slots/); // day off
    addTimeOff(db, "st_sara", Date.UTC(2026, 11, 15, 9, 0), Date.UTC(2026, 11, 15, 10, 0)); // 13:00-14:00 Dubai
    expect(run("find_slots", { service: "Haircut", date: "2026-12-15" }, ctx("a")).content).toContain("1. Tue 15 Dec 2026 at 14:00");
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T13:30" }, ctx("a")).isError).toBe(true);
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T14:45" }, ctx("a")).isError).toBe(true); // would end after close
  });
  it("uses a second staff member when the first is busy", () => {
    createStaff(db, { id: "st_tom", name: "Tom" });
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a")).content).toContain("with Sara");
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b")).content).toContain("with Tom");
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("c")).isError).toBe(true);
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T11:00", staff: "tom" }, ctx("c")).content).toContain("with Tom");
  });
  it("is idempotent on the idempotency key", () => {
    const c = ctx("a");
    const first = run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, c);
    const again = run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, c);
    expect(first.isError).toBeFalsy();
    expect(again.isError).toBeFalsy();
    expect(again.content).toContain("Already held");
    expect(db.exec("SELECT id FROM booking_holds").length).toBe(1);
  });
  it("enforces hold caps: 2 verified, 1 unverified; expired holds do not count", () => {
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("v")).isError).toBeFalsy();
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T11:00" }, ctx("v")).isError).toBeFalsy();
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T12:00" }, ctx("v")).isError).toBe(true);
    const web = { contactVerified: false, channel: "web" as const };
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T13:00" }, ctx("u", web)).isError).toBeFalsy();
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T14:00" }, ctx("u", web)).isError).toBe(true);
    const later = NOW + LIMITS.holdMinutes * 60_000;
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T14:00" }, ctx("u", { ...web, now: later })).isError).toBeFalsy();
    expect(LIMITS.maxHoldsVerified).toBe(2);
  });
});

describe("confirmation", () => {
  it("request_confirmation sends Confirm / Change buttons for the latest live hold and books nothing", () => {
    expect(run("request_confirmation", {}, ctx("a")).isError).toBe(true);
    run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a"));
    const r = run("request_confirmation", {}, ctx("a"));
    const id = holdIdOf("a");
    expect(r.sendAndEndTurn).toEqual({
      type: "buttons", text: "Please confirm: Haircut on Tue 15 Dec 2026 at 10:00 with Sara (AED 50.00, 30 min).",
      buttons: [{ id: `booking:confirm:${id}`, title: "Confirm" }, { id: `booking:change:${id}`, title: "Change" }],
    });
    expect(r.facts).toEqual(expect.arrayContaining(["Tue 15 Dec 2026", "10:00", "AED 50.00"]));
    expect(bookings().length).toBe(0);
    expect(run("request_confirmation", {}, ctx("b")).isError).toBe(true); // another contact has no hold
  });

  it("20 interleaved hold/confirm attempts on one slot yield exactly one booking", () => {
    const input = { service: "Haircut", start: "2026-12-15T10:00" };
    let okHolds = 0;
    const holdIds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const c = `c${i}`;
      if (!run("hold_slot", input, ctx(c)).isError) okHolds++;
      const own = holdIdOf(c);
      if (own) holdIds.push(own);
      // Every contact tries to confirm every hold id seen so far, including other people's.
      for (const h of holdIds) pack.onButton!(`booking:confirm:${h}`, ctx(c));
      // And a hold attempt again after the confirms.
      run("hold_slot", input, ctx(c));
    }
    expect(okHolds).toBe(1);
    const rows = bookings();
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ contact_id: "c0", status: "confirmed", start_at: Date.UTC(2026, 11, 15, 6, 0) });
    expect(db.exec("SELECT id FROM booking_holds").length).toBe(0);
  });

  it("an expired hold cannot be confirmed, and whoever holds the slot next gets it", () => {
    run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a"));
    const a = holdIdOf("a")!;
    const later = NOW + LIMITS.holdMinutes * 60_000;
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("b", { now: later })).isError).toBeFalsy();
    const b = holdIdOf("b")!;
    const out = pack.onButton!(`booking:confirm:${a}`, ctx("a", { now: later }));
    expect(out?.continueWithAgent).toBe(true);
    expect(out?.reply).toMatchObject({ type: "text" });
    expect((out!.reply as { text: string }).text).toMatch(/expired/);
    expect(bookings().length).toBe(0);
    expect(pack.onButton!(`booking:confirm:${b}`, ctx("b", { now: later + 1000 }))?.historyNote).toMatch(/confirmed booking/);
    expect(bookings().map((r) => r.contact_id)).toEqual(["b"]);
  });

  it("double delivery of the same confirm button creates one booking and repeats the answer", () => {
    run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a"));
    const id = holdIdOf("a")!;
    const first = pack.onButton!(`booking:confirm:${id}`, ctx("a"));
    const second = pack.onButton!(`booking:confirm:${id}`, ctx("a"));
    expect((first!.reply as { text: string }).text).toBe("You're booked: Haircut on Tue 15 Dec 2026 at 10:00 with Sara (AED 50.00, 30 min).");
    expect(second!.reply).toEqual(first!.reply);
    expect(second!.continueWithAgent).toBeFalsy();
    expect(bookings().length).toBe(1);
    // A different contact replaying the same button learns nothing and books nothing.
    const other = pack.onButton!(`booking:confirm:${id}`, ctx("b"));
    expect((other!.reply as { text: string }).text).not.toContain("Haircut");
    expect(bookings().length).toBe(1);
  });

  it("Change releases the hold only for its owner", () => {
    run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a"));
    const id = holdIdOf("a")!;
    pack.onButton!(`booking:change:${id}`, ctx("b"));
    expect(holdIdOf("a")).toBe(id);
    expect(pack.onButton!(`booking:change:${id}`, ctx("a"))).toMatchObject({ continueWithAgent: true });
    expect(holdIdOf("a")).toBeUndefined();
    expect(pack.onButton!("booking:nope:1", ctx("a"))).toBeNull();
    expect(pack.onButton!("other:confirm:1", ctx("a"))).toBeNull();
  });

  it("an unverified web contact's confirm creates a request for staff, which still blocks the slot", () => {
    const web = { contactVerified: false, channel: "web" as const };
    run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("u", web));
    const out = pack.onButton!(`booking:confirm:${holdIdOf("u")}`, ctx("u", web));
    expect((out!.reply as { text: string }).text).toMatch(/request is in/);
    expect(bookings()[0]).toMatchObject({ status: "requested", contact_id: "u" });
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a")).isError).toBe(true);
    expect(run("list_my_bookings", {}, ctx("u", web)).isError).toBe(true);
    expect(pack.contactContext!(ctx("u", web))).toBe("");
  });
});

describe("ownership", () => {
  function book(contact: string, start: string): string {
    expect(run("hold_slot", { service: "Haircut", start }, ctx(contact)).isError).toBeFalsy();
    pack.onButton!(`booking:confirm:${holdIdOf(contact)}`, ctx(contact));
    return db.exec<{ id: string }>("SELECT id FROM bookings WHERE contact_id = ? ORDER BY created_at DESC, id DESC", contact)[0]!.id;
  }

  it("a contact cannot confirm another contact's hold", () => {
    run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("a"));
    const id = holdIdOf("a")!;
    const out = pack.onButton!(`booking:confirm:${id}`, ctx("b"));
    expect(out?.continueWithAgent).toBe(true);
    expect(bookings().length).toBe(0);
    expect(holdIdOf("a")).toBe(id); // untouched
  });

  it("a contact lists only their own bookings; unverified contacts are told to verify", () => {
    book("a", "2026-12-15T10:00");
    book("b", "2026-12-15T11:00");
    const mine = run("list_my_bookings", {}, ctx("a"));
    expect(mine.content).toContain("1. Haircut on Tue 15 Dec 2026 at 10:00");
    expect(mine.content).not.toContain("11:00");
    expect(mine.content).not.toMatch(/bk_/);
    expect(run("list_my_bookings", {}, ctx("c")).content).toMatch(/no upcoming/);
    const unverified = run("list_my_bookings", {}, ctx("a", { contactVerified: false }));
    expect(unverified.isError).toBe(true);
    expect(unverified.content).toMatch(/WhatsApp/);
    expect(unverified.content).not.toContain("Haircut");
    expect(pack.contactContext!(ctx("a"))).toContain("1. Haircut on Tue 15 Dec 2026 at 10:00");
    expect(pack.contactContext!(ctx("b"))).not.toContain("10:00");
  });

  it("a contact cannot cancel another contact's booking, by tool or by button", () => {
    const a = book("a", "2026-12-15T10:00");
    expect(run("request_change", { booking_ref: "1", action: "cancel" }, ctx("b")).isError).toBe(true); // b has no booking 1
    expect(run("request_change", { booking_ref: "1", action: "cancel" }, ctx("a", { contactVerified: false })).isError).toBe(true);
    pack.onButton!(`booking:cancel:${a}`, ctx("b"));
    pack.onButton!(`booking:cancel:${a}`, ctx("a", { contactVerified: false }));
    expect(bookings()[0]!.status).toBe("confirmed");

    const r = run("request_change", { booking_ref: "1", action: "cancel" }, ctx("a"));
    expect(r.sendAndEndTurn).toMatchObject({ type: "buttons", buttons: [{ id: `booking:cancel:${a}`, title: "Cancel booking" }, { id: `booking:keep:${a}`, title: "Keep booking" }] });
    expect(bookings()[0]!.status).toBe("confirmed"); // the tool alone cancels nothing
    expect(pack.onButton!(`booking:keep:${a}`, ctx("a"))?.reply).toBeTruthy();
    expect(bookings()[0]!.status).toBe("confirmed");
    expect(pack.onButton!(`booking:cancel:${a}`, ctx("a"))?.historyNote).toMatch(/cancelled/);
    expect(bookings()[0]!.status).toBe("cancelled");
    expect(pack.onButton!(`booking:cancel:${a}`, ctx("a"))?.historyNote).toBeUndefined(); // repeat is harmless
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-15T10:00" }, ctx("c")).isError).toBeFalsy(); // slot is free again
  });

  it("reschedule keeps the old booking until the new hold is confirmed", () => {
    const old = book("a", "2026-12-15T10:00");
    const r = run("request_change", { booking_ref: "1", action: "reschedule" }, ctx("a"));
    expect(r.isError).toBeFalsy();
    expect(r.sendAndEndTurn).toBeUndefined();
    expect(run("hold_slot", { service: "Haircut", start: "2026-12-16T12:00" }, ctx("a")).isError).toBeFalsy();
    expect(db.exec<{ kind: string; target_booking_id: string }>("SELECT kind, target_booking_id FROM booking_holds")[0]).toEqual({ kind: "reschedule", target_booking_id: old });
    expect(run("request_confirmation", {}, ctx("a")).sendAndEndTurn).toMatchObject({ text: expect.stringMatching(/replaces your booking on Tue 15 Dec 2026 at 10:00/) });
    expect(bookings().map((b) => b.status)).toEqual(["confirmed"]);
    pack.onButton!(`booking:confirm:${holdIdOf("a")}`, ctx("a"));
    expect(bookings().map((b) => b.status)).toEqual(["cancelled", "confirmed"]);
  });
});

describe("time zones", () => {
  const slotsOn = (tz: string, y: number, m: number, d: number, dur = 60) => freeSlots(db, tz, { y, m, d }, ["st_sara"], dur, 0);

  it("Asia/Dubai has no clock changes: 10:00 local is 06:00 UTC all year", () => {
    for (const [y, m, d] of [[2027, 1, 15], [2027, 3, 28], [2027, 7, 15], [2027, 10, 31]] as const) {
      const s = slotsOn(DUBAI, y, m, d);
      expect(s.length).toBe(33); // 09:00..17:00 on a 15-minute grid for a 60-minute service
      expect(s[4]!.startAt).toBe(Date.UTC(y, m - 1, d, 6, 0));
      expect(fmtLocalIso(s[4]!.startAt, DUBAI).slice(11)).toBe("10:00");
    }
  });

  it("Europe/London: local times hold across summer and winter", () => {
    expect(slotsOn("Europe/London", 2027, 1, 15)[4]!.startAt).toBe(Date.UTC(2027, 0, 15, 10, 0)); // GMT
    expect(slotsOn("Europe/London", 2027, 7, 15)[4]!.startAt).toBe(Date.UTC(2027, 6, 15, 9, 0)); // BST
    const c = ctx("a", { timezone: "Europe/London", now: Date.UTC(2027, 6, 1) });
    expect(run("hold_slot", { service: "Haircut", start: "2027-07-15T10:00" }, c).content).toContain("Thu 15 Jul 2027 at 10:00");
    expect(db.exec<{ start_at: number }>("SELECT start_at FROM booking_holds")[0]!.start_at).toBe(Date.UTC(2027, 6, 15, 9, 0));
  });

  it("Europe/London spring forward (28 Mar 2027): the skipped hour yields no slots and none repeat", () => {
    setHours(db, [{ weekday: 0, openMin: 0, closeMin: 240 }]);
    const s = slotsOn("Europe/London", 2027, 3, 28);
    const labels = s.map((x) => fmtLocalIso(x.startAt, "Europe/London").slice(11));
    // 01:00-01:45 do not exist that night. A service runs 60 real minutes, so 00:15 ends at 02:15 local.
    expect(labels).toEqual(["00:00", "00:15", "00:30", "00:45", "02:00", "02:15", "02:30", "02:45", "03:00"]);
    expect(new Set(s.map((x) => x.startAt)).size).toBe(s.length);
    expect(s.every((x) => x.endAt - x.startAt === 3_600_000)).toBe(true);
    expect(localToUtc(2027, 3, 28, 90, "Europe/London")).toBeNull();
  });

  it("Europe/London fall back (31 Oct 2027): each wall time maps to one instant, strictly increasing", () => {
    setHours(db, [{ weekday: 0, openMin: 0, closeMin: 240 }]);
    const s = slotsOn("Europe/London", 2027, 10, 31, 30);
    const labels = s.map((x) => fmtLocalIso(x.startAt, "Europe/London").slice(11));
    expect(labels).toEqual(["00:00", "00:15", "00:30", "00:45", "01:00", "01:15", "01:30", "01:45", "02:00", "02:15", "02:30", "02:45", "03:00", "03:15", "03:30"]);
    for (let i = 1; i < s.length; i++) expect(s[i]!.startAt).toBeGreaterThan(s[i - 1]!.startAt);
  });
});

describe("staff functions", () => {
  it("lists, cancels and reminds", () => {
    run("hold_slot", { service: "Haircut", start: "2026-12-15T09:00" }, ctx("a"));
    pack.onButton!(`booking:confirm:${holdIdOf("a")}`, ctx("a"));
    run("hold_slot", { service: "Haircut", start: "2026-12-17T09:00" }, ctx("a"));
    pack.onButton!(`booking:confirm:${holdIdOf("a")}`, ctx("a"));
    const all = listBookings(db, { from: NOW, to: NOW + 7 * 86_400_000 });
    expect(all.length).toBe(2);
    const due = dueReminders(db, NOW);
    expect(due.map((b) => b.id)).toEqual([all[0]!.id]);
    markReminded(db, due[0]!.id, NOW);
    expect(dueReminders(db, NOW)).toEqual([]);
    expect(cancelBookingByStaff(db, all[1]!.id)).toBe(true);
    expect(cancelBookingByStaff(db, all[1]!.id)).toBe(false);
    expect(listBookings(db, { from: NOW, to: NOW + 7 * 86_400_000, status: "confirmed" }).length).toBe(1);
  });
});
