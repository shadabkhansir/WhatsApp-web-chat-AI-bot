// The Db adapter over real Durable Object SQLite storage: binding, results, transactions.
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createDoDb } from "../../src/tenant/doDb";
import { stubFor, tenantName } from "./helpers";

const inDb = <R>(label: string, fn: (db: ReturnType<typeof createDoDb>, state: DurableObjectState) => R) =>
  runInDurableObject(stubFor(tenantName(label)), (_instance, state) => fn(createDoDb(state), state));

describe("createDoDb in workerd", () => {
  it("binds undefined, booleans and null, and returns plain rows for SELECT and RETURNING", async () => {
    const rows = await inDb("bind", (db) => {
      db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b INTEGER, c INTEGER)`);
      expect(db.exec(`INSERT INTO t (a, b, c) VALUES (?, ?, ?)`, undefined, true, false)).toEqual([]);
      const ret = db.exec<{ id: number }>(`INSERT INTO t (a, b, c) VALUES (?, ?, ?) RETURNING id`, "x", null, 7);
      expect(ret).toEqual([{ id: 2 }]);
      expect(db.exec(`UPDATE t SET a = 'y' WHERE id = 2`)).toEqual([]);
      return db.exec(`SELECT * FROM t ORDER BY id`);
    });
    expect(rows).toEqual([{ id: 1, a: null, b: 1, c: 0 }, { id: 2, a: "y", b: null, c: 7 }]);
  });

  it("rejects unsupported parameter types with a clear error instead of storing garbage", async () => {
    await inDb("badbind", (db) => {
      db.exec(`CREATE TABLE t (a)`);
      expect(() => db.exec(`INSERT INTO t (a) VALUES (?)`, { nested: true })).toThrow(/parameter 1/);
      expect(() => db.exec(`INSERT INTO t (a) VALUES (?)`, Number.NaN)).toThrow(/parameter 1/);
      db.exec(`INSERT INTO t (a) VALUES (?)`, 12n);
      expect(db.exec(`SELECT a FROM t`)).toEqual([{ a: 12 }]);
    });
  });

  it("rolls back a transaction that throws", async () => {
    await inDb("rollback", (db) => {
      db.exec(`CREATE TABLE t (v TEXT)`);
      db.exec(`INSERT INTO t VALUES ('keep')`);
      expect(() => db.transaction(() => {
        db.exec(`INSERT INTO t VALUES ('lost-1')`);
        db.exec(`UPDATE t SET v = 'changed' WHERE v = 'keep'`);
        throw new Error("boom");
      })).toThrow("boom");
      expect(db.exec(`SELECT v FROM t`)).toEqual([{ v: "keep" }]);
      expect(db.transaction(() => { db.exec(`INSERT INTO t VALUES ('kept-2')`); return 42; })).toBe(42);
      expect(db.exec(`SELECT v FROM t ORDER BY v`)).toEqual([{ v: "keep" }, { v: "kept-2" }]);
    });
  });

  it("nested transactions: an inner failure that is caught undoes only the inner work", async () => {
    await inDb("nested-inner", (db) => {
      db.exec(`CREATE TABLE t (v TEXT)`);
      db.transaction(() => {
        db.exec(`INSERT INTO t VALUES ('outer-before')`);
        try {
          db.transaction(() => { db.exec(`INSERT INTO t VALUES ('inner')`); throw new Error("inner boom"); });
        } catch { /* outer carries on */ }
        db.transaction(() => { db.exec(`INSERT INTO t VALUES ('inner-ok')`); });
        db.exec(`INSERT INTO t VALUES ('outer-after')`);
      });
      expect(db.exec<{ v: string }>(`SELECT v FROM t ORDER BY rowid`).map((r) => r.v)).toEqual(["outer-before", "inner-ok", "outer-after"]);
    });
  });

  it("nested transactions: an outer failure undoes inner work that had already completed", async () => {
    await inDb("nested-outer", (db) => {
      db.exec(`CREATE TABLE t (v TEXT)`);
      expect(() => db.transaction(() => {
        db.transaction(() => { db.transaction(() => { db.exec(`INSERT INTO t VALUES ('deep')`); }); db.exec(`INSERT INTO t VALUES ('inner')`); });
        throw new Error("outer boom");
      })).toThrow("outer boom");
      expect(db.exec(`SELECT v FROM t`)).toEqual([]);
    });
  });

  it("refuses an async callback, which would silently commit before its work ran", async () => {
    await inDb("async-tx", (db) => {
      db.exec(`CREATE TABLE t (v TEXT)`);
      expect(() => db.transaction((async () => { db.exec(`INSERT INTO t VALUES ('x')`); }) as never)).toThrow(/synchronous/);
      expect(db.exec(`SELECT v FROM t`)).toEqual([]);
    });
  });

  it("raw SQL transaction statements are not available, so the adapter is the only way to get atomicity", async () => {
    await inDb("raw-tx", (db) => {
      expect(() => db.exec(`BEGIN`)).toThrow();
      expect(() => db.exec(`SAVEPOINT s1`)).toThrow();
    });
  });
});
