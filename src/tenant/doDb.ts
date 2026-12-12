// Adapter from a SQLite-backed Durable Object's storage to the Db contract.
import type { Db } from "../shared/contracts";

export function createDoDb(ctx: DurableObjectState): Db {
  return {
    exec<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
      const p = params.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
      return ctx.storage.sql.exec(sql, ...p).toArray() as T[];
    },
    transaction<T>(fn: () => T): T {
      return ctx.storage.transactionSync(fn);
    },
  };
}
