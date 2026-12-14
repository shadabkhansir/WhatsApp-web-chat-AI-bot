import type { Db, Migration, SkillPack, ToolResult } from "../../shared/contracts";

export const fail = (content: string): ToolResult => ({ content, isError: true });

/** Returns an error result if input is not a plain object or has keys outside `allowed`. */
export function badInput(input: unknown, allowed: string[]): ToolResult | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return fail("Invalid input: expected an object.");
  const extra = Object.keys(input).filter((k) => !allowed.includes(k));
  return extra.length ? fail(`Invalid input: unknown field(s) ${extra.join(", ")}.`) : null;
}

/** Trimmed non-empty string no longer than max, else undefined. */
export function str(input: Record<string, unknown>, key: string, max = 200): string | undefined {
  const v = input[key];
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : undefined;
}

function fractionDigits(currency: string): number {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; }
  catch { return 2; }
}

/** "AED 150.00" from minor units. Deterministic; plain spaces only. */
export function formatPrice(minor: number, currency: string): string {
  const cur = (currency || "").toUpperCase();
  const digits = fractionDigits(cur);
  const value = minor / 10 ** digits;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: cur, currencyDisplay: "code" }).format(value).replace(/\s/g, " ");
  } catch {
    return `${cur} ${value.toFixed(digits)}`.trim();
  }
}

/** Decimal amount ("150", "150.5") to minor units for the currency; null if not a number. */
export function toMinor(amount: string, currency: string): number | null {
  const n = Number(amount.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0 || amount.trim() === "") return null;
  return Math.round(n * 10 ** fractionDigits((currency || "").toUpperCase()));
}

export function tableExists(db: Db, name: string): boolean {
  return db.exec("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?", name).length > 0;
}

/** All migrations of the given packs, in pack order, de-duplicated by id. */
export function allMigrations(packs: SkillPack[]): Migration[] {
  const seen = new Set<string>();
  const out: Migration[] = [];
  for (const p of packs) for (const m of p.migrations) if (!seen.has(m.id)) { seen.add(m.id); out.push(m); }
  return out;
}

/** Runs migrations directly (tests and simple callers). The tenant module normally tracks applied ids itself. */
export function applyMigrations(db: Db, migrations: Migration[]): void {
  for (const m of migrations) for (const sql of m.sql) db.exec(sql);
}
