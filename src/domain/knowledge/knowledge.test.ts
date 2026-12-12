import { beforeEach, describe, expect, it } from "vitest";
import { createNodeDb } from "../../../test/helpers/nodeDb";
import type { Db, ToolContext, ToolResult } from "../../shared/contracts";
import { allMigrations, applyMigrations, createKnowledgePack, deleteItem, importItemsCsv, listItems, setHours, setPolicy, upsertItem, formatPrice } from "../index";

const pack = createKnowledgePack();
let db: Db;
const ctx = (): ToolContext => ({ db, now: 1_800_000_000_000, timezone: "Asia/Dubai", contactId: "c1", conversationId: "v1", contactVerified: false, channel: "web", idempotencyKey: "k" });
const run = (tool: string, input: Record<string, unknown>) => pack.execute(tool, input, ctx()) as ToolResult;

beforeEach(() => {
  db = createNodeDb();
  applyMigrations(db, allMigrations([pack, pack]));
  applyMigrations(db, pack.migrations);
});

describe("knowledge", () => {
  it("formats prices by currency", () => {
    expect(formatPrice(15000, "AED")).toBe("AED 150.00");
    expect(formatPrice(1500, "KWD")).toBe("KWD 1.500");
    expect(formatPrice(999, "gbp")).toBe("GBP 9.99");
  });

  it("search_items returns formatted matches and the same strings as facts", () => {
    upsertItem(db, { kind: "service", name: "Haircut", description: "Wash and cut", priceMinor: 5000, currency: "AED", durationMin: 30 });
    upsertItem(db, { kind: "service", name: "Beard trim", priceMinor: 2500, currency: "AED", durationMin: 15 });
    upsertItem(db, { kind: "product", name: "Hair wax", priceMinor: 4000, currency: "AED" });
    upsertItem(db, { kind: "service", name: "Hair colour", priceMinor: 20000, currency: "AED", durationMin: 90, active: false });
    const r = run("search_items", { query: "hair" });
    expect(r.isError).toBeFalsy();
    expect(r.content).toContain("Haircut (service) | AED 50.00 | 30 min | Wash and cut");
    expect(r.content).toContain("Hair wax (product) | AED 40.00");
    expect(r.content).not.toContain("Hair colour"); // inactive
    expect(r.content).not.toContain("Beard");
    expect(r.facts).toEqual(expect.arrayContaining(["AED 50.00", "30 min", "AED 40.00"]));
    for (const f of r.facts!) expect(r.content).toContain(f);
    expect(run("search_items", { query: "zzz" }).content).toMatch(/No matching/);
    expect(run("search_items", { query: "'; DROP TABLE items; -- \" OR *" }).isError).toBeFalsy();
  });

  it("finds by substring (LIKE fallback) and caps at 8", () => {
    for (let i = 0; i < 12; i++) upsertItem(db, { kind: "product", name: `Shampoo ${String(i).padStart(2, "0")}` });
    expect(run("search_items", { query: "shampoo" }).content.split("\n").length).toBe(8);
    expect(run("search_items", { query: "ampoo" }).content.split("\n").length).toBe(8);
  });

  it("deleted and updated items leave the index", () => {
    const it1 = upsertItem(db, { kind: "service", name: "Massage" });
    upsertItem(db, { id: it1.id, kind: "service", name: "Facial" });
    expect(run("search_items", { query: "massage" }).content).toMatch(/No matching/);
    expect(run("search_items", { query: "facial" }).content).toContain("Facial");
    deleteItem(db, it1.id);
    expect(run("search_items", { query: "facial" }).content).toMatch(/No matching/);
    expect(listItems(db)).toEqual([]);
  });

  it("get_policy and get_hours return facts", () => {
    expect(run("get_hours", {}).content).toMatch(/not been set/);
    setPolicy(db, "Cancellation", "Free cancellation up to 24 hours before. After that AED 50.00 is charged.");
    setHours(db, [{ weekday: 1, openMin: 540, closeMin: 1080 }, { weekday: 6, openMin: 600, closeMin: 840 }]);
    const p = run("get_policy", { topic: "cancellation policy" });
    expect(p.content).toContain("Free cancellation");
    expect(p.facts).toEqual(expect.arrayContaining(["24", "50.00"]));
    expect(run("get_policy", { topic: "parking" }).content).toContain("Topics available: cancellation");
    const h = run("get_hours", {});
    expect(h.content).toContain("Monday: 09:00-18:00");
    expect(h.content).toContain("Sunday: closed");
    expect(h.facts).toEqual(expect.arrayContaining(["09:00", "18:00", "10:00", "14:00", "09:00-18:00"]));
  });

  it("rejects bad input without throwing", () => {
    expect(run("search_items", {}).isError).toBe(true);
    expect(run("search_items", { query: 4 }).isError).toBe(true);
    expect(run("search_items", { query: "x", tenant_id: "t" }).isError).toBe(true);
    expect(run("get_policy", { topic: "" }).isError).toBe(true);
    expect(run("get_hours", { day: 1 }).isError).toBe(true);
    expect(run("nope", {}).isError).toBe(true);
    for (const t of pack.tools) expect(t.input_schema.additionalProperties).toBe(false);
  });

  it("systemContext is deterministic and sorted, and drops the list above 300 items", () => {
    upsertItem(db, { id: "b", kind: "service", name: "Zebra wash", priceMinor: 100, currency: "AED" });
    upsertItem(db, { id: "a", kind: "service", name: "apple peel", durationMin: 20 });
    setPolicy(db, "refunds", "No refunds.");
    setPolicy(db, "cancellation", "24 hours.");
    setHours(db, [{ weekday: 1, openMin: 540, closeMin: 1080 }]);
    const s = pack.systemContext!(db);
    expect(s).toBe(pack.systemContext!(db));
    expect(s.indexOf("apple peel")).toBeLessThan(s.indexOf("Zebra wash"));
    expect(s.indexOf("cancellation")).toBeLessThan(s.indexOf("refunds"));
    expect(s).toContain("Monday: 09:00-18:00");
    db.transaction(() => { for (let i = 0; i < 300; i++) upsertItem(db, { kind: "product", name: `P${i}` }); });
    const big = pack.systemContext!(db);
    expect(big).not.toContain("Zebra wash");
    expect(big).toContain("302 active items");
  });

  it("imports CSV with quotes, reporting bad rows", () => {
    const csv = 'kind,name,description,price,currency,duration_min\r\nservice,Haircut,"Wash, cut and ""style""",50,AED,30\nproduct,Wax,,12.5,aed,\nbogus,X,,,,\nservice,,,,,\nservice,Bad price,,abc,AED,\n';
    const r = importItemsCsv(db, csv);
    expect(r.imported).toBe(2);
    expect(r.errors.length).toBe(3);
    const items = listItems(db);
    expect(items.map((i) => [i.kind, i.name, i.priceMinor, i.currency, i.durationMin])).toEqual([["product", "Wax", 1250, "AED", null], ["service", "Haircut", 5000, "AED", 30]]);
    expect(items[1]!.description).toBe('Wash, cut and "style"');
    expect(importItemsCsv(db, "foo,bar\n1,2").imported).toBe(0);
  });
});
