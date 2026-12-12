// In-memory SQLite adapter for tests (Node 22 built-in). Production uses the Durable Object adapter in src/tenant.
import { DatabaseSync } from "node:sqlite";
import type { Db } from "../../src/shared/contracts";

export function createNodeDb(): Db {
  const db = new DatabaseSync(":memory:");
  let depth = 0;
  return {
    exec<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
      const stmt = db.prepare(sql);
      const p = params.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v)) as never[];
      if (/^\s*(select|with|pragma)/i.test(sql) || /\breturning\b/i.test(sql)) return stmt.all(...p) as T[];
      stmt.run(...p);
      return [];
    },
    transaction<T>(fn: () => T): T {
      const name = `sp_${depth++}`;
      db.exec(`SAVEPOINT ${name}`);
      try { const r = fn(); db.exec(`RELEASE ${name}`); return r; }
      catch (e) { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); throw e; }
      finally { depth--; }
    },
  };
}
