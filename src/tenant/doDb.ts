// Adapter from a SQLite-backed Durable Object's storage to the Db contract.
// Runtime behaviour is proved in workerd by test/workers/doDb.spec.ts.
import type { Db } from "../shared/contracts";

/** SQLite storage accepts null, numbers, strings and ArrayBuffers. Anything else is a bug in the caller: fail loudly. */
function bind(v: unknown, i: number): string | number | null | ArrayBuffer {
  if (v === undefined || v === null) return null;
  switch (typeof v) {
    case "boolean": return v ? 1 : 0;
    case "string": return v;
    case "number":
      if (!Number.isFinite(v)) throw new TypeError(`Db.exec: parameter ${i + 1} is not a finite number`);
      return v;
    case "bigint":
      if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) throw new TypeError(`Db.exec: parameter ${i + 1} is out of the safe integer range`);
      return Number(v);
    default:
      if (v instanceof ArrayBuffer) return v;
      if (ArrayBuffer.isView(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
      throw new TypeError(`Db.exec: parameter ${i + 1} has unsupported type ${typeof v}`);
  }
}

export function createDoDb(ctx: DurableObjectState): Db {
  return {
    exec<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
      // toArray() consumes the cursor, which is also what makes a write statement run to completion.
      return ctx.storage.sql.exec(sql, ...params.map(bind)).toArray() as T[];
    },
    transaction<T>(fn: () => T): T {
      // transactionSync nests (the runtime opens a savepoint per level), which the engine relies on.
      return ctx.storage.transactionSync(() => {
        const r = fn();
        // An async callback would return at its first await and commit: the rest would run outside the transaction.
        if (r !== null && typeof r === "object" && typeof (r as { then?: unknown }).then === "function") {
          throw new TypeError("Db.transaction: the callback must be synchronous");
        }
        return r;
      });
    },
  };
}
