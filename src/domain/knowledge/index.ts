// Knowledge / answers skill: items (services, products, FAQs), policies and opening hours.
import type { Db, SkillPack, ToolResult } from "../../shared/contracts";
import { newId } from "../../shared/contracts";
import { DAY_NAMES, fmtMinutes } from "../common/time";
import { badInput, fail, formatPrice, str, toMinor } from "../common/util";

export type ItemKind = "service" | "product" | "faq";
const KINDS: ItemKind[] = ["service", "product", "faq"];
export const MAX_ITEMS_IN_CONTEXT = 300;

export interface Item {
  id: string; kind: ItemKind; name: string; description: string;
  priceMinor: number | null; currency: string | null; durationMin: number | null;
  active: boolean; updatedAt: number;
}
export interface ItemInput {
  id?: string; kind: ItemKind; name: string; description?: string;
  priceMinor?: number | null; currency?: string | null; durationMin?: number | null; active?: boolean;
}
export interface HoursRow { weekday: number; openMin: number; closeMin: number }

interface ItemRow {
  id: string; kind: ItemKind; name: string; description: string; price_minor: number | null;
  currency: string | null; duration_min: number | null; active: number; updated_at: number;
}
const toItem = (r: ItemRow): Item => ({
  id: r.id, kind: r.kind, name: r.name, description: r.description ?? "", priceMinor: r.price_minor,
  currency: r.currency, durationMin: r.duration_min, active: !!r.active, updatedAt: r.updated_at,
});

export const knowledgeMigrations = [{
  id: "knowledge_001",
  sql: [
    `CREATE TABLE IF NOT EXISTS items (
       id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('service','product','faq')),
       name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price_minor INTEGER, currency TEXT,
       duration_min INTEGER, active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS items_kind_active ON items (kind, active)`,
    `CREATE TABLE IF NOT EXISTS policies (key TEXT PRIMARY KEY, text TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS hours (
       weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
       open_min INTEGER NOT NULL, close_min INTEGER NOT NULL)`,
  ],
}, {
  // Split shifts: several open ranges per weekday. Rebuilds `hours` with a wider key; safe to run again.
  id: "knowledge_002",
  sql: [
    `CREATE TABLE IF NOT EXISTS hours_split (
       weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
       open_min INTEGER NOT NULL, close_min INTEGER NOT NULL, PRIMARY KEY (weekday, open_min))`,
    `INSERT OR IGNORE INTO hours_split (weekday, open_min, close_min) SELECT weekday, open_min, close_min FROM hours`,
    `DROP TABLE hours`,
    `ALTER TABLE hours_split RENAME TO hours`,
  ],
}];

/* ---------- text normalisation (Arabic and Latin) ---------- */

/**
 * Folds text for matching: lower case, no diacritics (Latin accents, Arabic harakat, hamza marks), no tatweel,
 * alef variants to bare alef, alef maqsura / Farsi ya to ya, ta marbuta to ha, Farsi kaf to kaf.
 */
export function normaliseText(s: string): string {
  return s.toLowerCase().normalize("NFKD")
    .replace(/[\p{M}\u0640]/gu, "")
    .replace(/[\u0671\u0672\u0673\u0675]/g, "\u0627")
    .replace(/[\u0649\u06cc\u06d2]/g, "\u064a")
    .replace(/\u0629/g, "\u0647")
    .replace(/\u06a9/g, "\u0643");
}
/** Normalised word tokens; the Arabic article "al-" is dropped from words that stay at least 3 letters long. */
export function searchTokens(s: string): string[] {
  return (normaliseText(s).match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => (t.length >= 5 && t.startsWith("\u0627\u0644") ? t.slice(2) : t));
}
const indexText = (s: string): string => searchTokens(s).join(" ");

/** True if a and b differ by at most `max` single-character edits. */
function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[b.length]! <= max;
}

/* ---------- full-text index (optional) ---------- */
// Created lazily, not in a migration, so a SQLite build without FTS5 still migrates. LIKE is the fallback.
const ftsState = new WeakMap<Db, boolean>();
function hasFts(db: Db): boolean {
  let ok = ftsState.get(db);
  if (ok === undefined) {
    try {
      // items_search holds normalised text (see normaliseText), so Arabic spelling variants and accents match.
      db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS items_search USING fts5(id UNINDEXED, name, description)");
      const n = db.exec<{ n: number }>("SELECT count(*) AS n FROM items_search")[0]?.n ?? 0;
      if (n === 0) {
        for (const r of db.exec<{ id: string; name: string; description: string }>("SELECT id, name, description FROM items")) {
          db.exec("INSERT INTO items_search (id, name, description) VALUES (?, ?, ?)", r.id, indexText(r.name), indexText(r.description ?? ""));
        }
      }
      ok = true;
    } catch { ok = false; }
    ftsState.set(db, ok);
  }
  return ok;
}
function syncFts(db: Db, id: string): void {
  if (!hasFts(db)) return;
  db.exec("DELETE FROM items_search WHERE id = ?", id);
  const r = db.exec<{ name: string; description: string }>("SELECT name, description FROM items WHERE id = ?", id)[0];
  if (r) db.exec("INSERT INTO items_search (id, name, description) VALUES (?, ?, ?)", id, indexText(r.name), indexText(r.description ?? ""));
}

/* ---------- CRUD (staff API) ---------- */

export function upsertItem(db: Db, input: ItemInput, now: number = Date.now()): Item {
  if (!KINDS.includes(input.kind)) throw new Error("invalid item kind");
  const name = (input.name ?? "").trim();
  if (!name) throw new Error("item name is required");
  for (const [k, v] of [["priceMinor", input.priceMinor], ["durationMin", input.durationMin]] as const) {
    if (v != null && (!Number.isInteger(v) || v < 0)) throw new Error(`${k} must be a non-negative integer`);
  }
  const id = input.id ?? newId("item");
  db.transaction(() => {
    db.exec(
      `INSERT INTO items (id, kind, name, description, price_minor, currency, duration_min, active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, description = excluded.description,
         price_minor = excluded.price_minor, currency = excluded.currency, duration_min = excluded.duration_min,
         active = excluded.active, updated_at = excluded.updated_at`,
      id, input.kind, name, (input.description ?? "").trim(), input.priceMinor ?? null,
      input.currency ? input.currency.toUpperCase() : null, input.durationMin ?? null, input.active === false ? 0 : 1, now,
    );
    syncFts(db, id);
  });
  return toItem(db.exec<ItemRow>("SELECT * FROM items WHERE id = ?", id)[0]!);
}

export function listItems(db: Db, opts: { kind?: ItemKind; activeOnly?: boolean } = {}): Item[] {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.kind) { where.push("kind = ?"); params.push(opts.kind); }
  if (opts.activeOnly) where.push("active = 1");
  const sql = `SELECT * FROM items ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY kind, name COLLATE NOCASE, id`;
  return db.exec<ItemRow>(sql, ...params).map(toItem);
}

export function deleteItem(db: Db, id: string): void {
  db.transaction(() => {
    db.exec("DELETE FROM items WHERE id = ?", id);
    if (hasFts(db)) db.exec("DELETE FROM items_search WHERE id = ?", id);
  });
}

/** Sets or, with empty text, removes a policy. Keys are stored lower-case. */
export function setPolicy(db: Db, key: string, text: string): void {
  const k = key.trim().toLowerCase();
  if (!k) throw new Error("policy key is required");
  if (!text.trim()) { db.exec("DELETE FROM policies WHERE key = ?", k); return; }
  db.exec("INSERT INTO policies (key, text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET text = excluded.text", k, text.trim());
}
/** All policies, including blank placeholders an industry template created for the owner to fill in. */
export function listPolicies(db: Db): { key: string; text: string }[] {
  return db.exec<{ key: string; text: string }>("SELECT key, text FROM policies ORDER BY key");
}
/** Policies the agent may quote: blank placeholders are left out. */
const writtenPolicies = (db: Db) => listPolicies(db).filter((p) => p.text.trim() !== "");

/** Throws unless every row is a valid range and ranges on the same weekday do not overlap. Shared with staff hours. */
export function validateHours(rows: HoursRow[]): void {
  for (const r of rows) {
    if (!Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6) throw new Error("weekday must be 0-6");
    if (!Number.isInteger(r.openMin) || !Number.isInteger(r.closeMin) || r.openMin < 0 || r.closeMin > 1440 || r.openMin >= r.closeMin) {
      throw new Error("open_min must be before close_min, within 0-1440");
    }
  }
  const sorted = [...rows].sort((a, b) => a.weekday - b.weekday || a.openMin - b.openMin);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.weekday === sorted[i - 1]!.weekday && sorted[i]!.openMin < sorted[i - 1]!.closeMin) throw new Error("hours on the same weekday must not overlap");
  }
}

/** Replaces the whole week. A weekday with no row is closed; several rows on one weekday are a split shift. */
export function setHours(db: Db, rows: HoursRow[]): void {
  validateHours(rows);
  db.transaction(() => {
    db.exec("DELETE FROM hours");
    for (const r of rows) db.exec("INSERT OR REPLACE INTO hours (weekday, open_min, close_min) VALUES (?, ?, ?)", r.weekday, r.openMin, r.closeMin);
  });
}
export function getHours(db: Db): HoursRow[] {
  return db.exec<{ weekday: number; open_min: number; close_min: number }>("SELECT * FROM hours ORDER BY weekday, open_min")
    .map((r) => ({ weekday: r.weekday, openMin: r.open_min, closeMin: r.close_min }));
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = ""; rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * Imports items from CSV. Header row required; columns: kind, name, description, price (decimal), currency, duration_min.
 * Only `name` is required (kind defaults to service). Rows with errors are skipped and reported; good rows are still imported.
 */
export function importItemsCsv(db: Db, text: string, now: number = Date.now()): { imported: number; errors: string[] } {
  const rows = parseCsv(text);
  const header = rows[0]?.map((h) => h.trim().toLowerCase());
  if (!header || !header.includes("name")) return { imported: 0, errors: ["Header row with a 'name' column is required."] };
  const col = (r: string[], name: string) => { const i = header.indexOf(name); return i < 0 ? "" : (r[i] ?? "").trim(); };
  const errors: string[] = [];
  let imported = 0;
  db.transaction(() => {
    rows.slice(1).forEach((r, idx) => {
      const line = idx + 2;
      const kind = (col(r, "kind").toLowerCase() || "service") as ItemKind;
      const name = col(r, "name");
      if (!KINDS.includes(kind)) { errors.push(`Row ${line}: kind must be service, product or faq.`); return; }
      if (!name) { errors.push(`Row ${line}: name is missing.`); return; }
      const currency = col(r, "currency").toUpperCase() || null;
      const priceText = col(r, "price");
      let priceMinor: number | null = null;
      if (priceText) {
        priceMinor = currency ? toMinor(priceText, currency) : null;
        if (priceMinor === null) { errors.push(`Row ${line}: price needs a number and a currency.`); return; }
      }
      const durText = col(r, "duration_min");
      const durationMin = durText ? Number(durText) : null;
      if (durationMin !== null && (!Number.isInteger(durationMin) || durationMin <= 0)) { errors.push(`Row ${line}: duration_min must be a whole number.`); return; }
      upsertItem(db, { kind, name, description: col(r, "description"), priceMinor, currency, durationMin }, now);
      imported++;
    });
  });
  return { imported, errors };
}

/* ---------- rendering ---------- */

const priceOf = (r: ItemRow): string | null => (r.price_minor != null && r.currency ? formatPrice(r.price_minor, r.currency) : null);
const durationOf = (r: ItemRow): string | null => (r.duration_min != null ? `${r.duration_min} min` : null);
function itemLine(r: ItemRow): string {
  return [`${r.name} (${r.kind})`, priceOf(r), durationOf(r), r.description || null].filter(Boolean).join(" | ");
}
function itemFacts(rows: ItemRow[]): string[] {
  const facts = new Set<string>();
  for (const r of rows) { const p = priceOf(r); if (p) facts.add(p); const d = durationOf(r); if (d) facts.add(d); }
  return [...facts];
}
/** Numbers, prices and clock times inside free text, so the grounding check can match them. */
const numbersIn = (text: string): string[] => [...new Set(text.match(/\d[\d.,:]*\d|\d/g) ?? [])];

function hoursLines(db: Db): { lines: string[]; facts: string[] } {
  const rows = getHours(db);
  const facts = new Set<string>();
  const lines = DAY_NAMES.map((day, wd) => {
    const ranges = rows.filter((x) => x.weekday === wd).map((r) => {
      const o = fmtMinutes(r.openMin), c = fmtMinutes(r.closeMin);
      facts.add(o); facts.add(c); facts.add(`${o}-${c}`);
      return `${o}-${c}`;
    });
    return ranges.length ? `${day}: ${ranges.join(", ")}` : `${day}: closed`;
  });
  return { lines, facts: [...facts] };
}

/* ---------- search ---------- */

export function searchItems(db: Db, query: string, limit = 8): Item[] { return searchRows(db, query, limit).map(toItem); }

const FALLBACK_SCAN_MAX = 5000;

function searchRows(db: Db, query: string, limit: number): ItemRow[] {
  const tokens = [...new Set(searchTokens(query))].slice(0, 8);
  if (!tokens.length) return [];
  if (hasFts(db)) {
    try {
      const match = tokens.map((t) => `"${t}"*`).join(" OR ");
      const rows = db.exec<ItemRow>(
        `SELECT i.* FROM items_search f JOIN items i ON i.id = f.id
         WHERE items_search MATCH ? AND i.active = 1 ORDER BY bm25(items_search), i.name COLLATE NOCASE, i.id LIMIT ?`, match, limit);
      if (rows.length) return rows;
    } catch { /* fall through to the scan */ }
  }
  // Fallback scan on normalised text: substring matches, then small typos in a name word. Deterministic order.
  // TODO: tenants with more than FALLBACK_SCAN_MAX active items only get the scan over the first 5000 by name.
  const rows = db.exec<ItemRow>("SELECT * FROM items WHERE active = 1 ORDER BY name COLLATE NOCASE, id LIMIT ?", FALLBACK_SCAN_MAX);
  const scored: { r: ItemRow; score: number }[] = [];
  for (const r of rows) {
    const nameWords = searchTokens(r.name);
    const name = nameWords.join(" "), desc = indexText(r.description ?? "");
    let score = 0;
    for (const t of tokens) {
      if (name.includes(t)) score += 4;
      else if (t.length >= 4 && nameWords.some((w) => withinEdits(t, w, t.length >= 8 ? 2 : 1))) score += 2;
      else if (desc.includes(t)) score += 1;
    }
    if (score > 0) scored.push({ r, score });
  }
  return scored.sort((x, y) => y.score - x.score).slice(0, limit).map((x) => x.r); // sort is stable: ties stay in name order
}

/** One active item by name: exact (after normalisation) first, else the search. Several rows = ambiguous. */
function findByName(db: Db, name: string): ItemRow[] {
  const want = indexText(name);
  if (!want) return [];
  const rows = searchRows(db, name, 5);
  const exact = rows.filter((r) => indexText(r.name) === want);
  if (exact.length) return exact;
  const all = db.exec<ItemRow>("SELECT * FROM items WHERE active = 1 ORDER BY name COLLATE NOCASE, id LIMIT ?", FALLBACK_SCAN_MAX)
    .filter((r) => indexText(r.name) === want);
  return all.length ? all : rows;
}

/* ---------- pack ---------- */

export function createKnowledgePack(): SkillPack {
  return {
    name: "knowledge",
    migrations: knowledgeMigrations,
    tools: [
      {
        name: "search_items",
        description: "Search the business's services, products and FAQs. Returns up to 8 matches with name, price and duration. Use before quoting any price or duration.",
        input_schema: { type: "object", properties: { query: { type: "string", maxLength: 200 } }, required: ["query"], additionalProperties: false },
      },
      {
        name: "get_item_details",
        description: "Get the full details of one service, product or FAQ by name: price, duration and the whole description. Use when the customer asks about one specific item.",
        input_schema: { type: "object", properties: { name: { type: "string", maxLength: 200 } }, required: ["name"], additionalProperties: false },
      },
      {
        name: "get_policy",
        description: "Get the business's written policy on a topic (for example cancellation, refunds, parking, payment).",
        input_schema: { type: "object", properties: { topic: { type: "string", maxLength: 100 } }, required: ["topic"], additionalProperties: false },
      },
      {
        name: "get_hours",
        description: "Get the business's opening hours for each day of the week, in the business's local time.",
        input_schema: { type: "object", properties: {}, additionalProperties: false },
      },
    ],
    promptFragment:
      "State prices, durations, opening hours and policies only as returned by search_items, get_item_details, get_policy, get_hours or the business facts block. " +
      "If something is not there, say you do not have it and offer a handover; never guess.",
    execute(toolName, input, ctx): ToolResult {
      try {
        if (toolName === "search_items") {
          const bad = badInput(input, ["query"]);
          if (bad) return bad;
          const query = str(input, "query", 200);
          if (!query) return fail("query must be a non-empty string of at most 200 characters.");
          const rows = searchRows(ctx.db, query, 8);
          if (!rows.length) return { content: "No matching items. Do not invent one; offer to hand over if the customer needs it." };
          return { content: rows.map((r, i) => `${i + 1}. ${itemLine(r)}`).join("\n"), facts: itemFacts(rows) };
        }
        if (toolName === "get_item_details") {
          const bad = badInput(input, ["name"]);
          if (bad) return bad;
          const name = str(input, "name", 200);
          if (!name) return fail("name must be a non-empty string of at most 200 characters.");
          const rows = findByName(ctx.db, name);
          if (!rows.length) return { content: "No item with that name. Do not invent one; use search_items or offer a handover." };
          if (rows.length > 1) return { content: `More than one item matches: ${rows.map((r) => r.name).join("; ")}. Ask the customer which one, then use its exact name.` };
          const r = rows[0]!;
          const lines = [`${r.name} (${r.kind})`, `Price: ${priceOf(r) ?? "not set"}`];
          if (r.kind !== "faq") lines.push(`Duration: ${durationOf(r) ?? "not set"}`);
          lines.push(`Description: ${r.description || "none"}`);
          return { content: lines.join("\n"), facts: [...new Set([...itemFacts([r]), ...numbersIn(r.description ?? "")])] };
        }
        if (toolName === "get_policy") {
          const bad = badInput(input, ["topic"]);
          if (bad) return bad;
          const topic = str(input, "topic", 100);
          if (!topic) return fail("topic must be a non-empty string of at most 100 characters.");
          const all = writtenPolicies(ctx.db);
          const t = topic.toLowerCase();
          const words = t.match(/[\p{L}\p{N}]{3,}/gu) ?? [];
          const hits = all.filter((p) => p.key === t);
          if (!hits.length) hits.push(...all.filter((p) => p.key.includes(t) || t.includes(p.key) || words.some((w) => p.key.includes(w))));
          if (!hits.length) hits.push(...all.filter((p) => words.some((w) => p.text.toLowerCase().includes(w))));
          if (!hits.length) {
            return { content: all.length ? `No policy on that topic. Topics available: ${all.map((p) => p.key).join(", ")}.` : "The business has not written any policies." };
          }
          const top = hits.slice(0, 3);
          return { content: top.map((p) => `${p.key}: ${p.text}`).join("\n"), facts: [...new Set(top.flatMap((p) => [p.text, ...numbersIn(p.text)]))] };
        }
        if (toolName === "get_hours") {
          const bad = badInput(input, []);
          if (bad) return bad;
          const { lines, facts } = hoursLines(ctx.db);
          if (!facts.length) return { content: "Opening hours have not been set." };
          return { content: lines.join("\n"), facts };
        }
        return fail(`Unknown tool ${toolName}.`);
      } catch {
        return fail("The lookup failed. Try once more, then hand over.");
      }
    },
    systemContext(db: Db): string {
      const parts: string[] = [];
      const { lines, facts } = hoursLines(db);
      if (facts.length) parts.push("Opening hours (local time):\n" + lines.join("\n"));
      const policies = writtenPolicies(db);
      if (policies.length) parts.push("Policies:\n" + policies.map((p) => `- ${p.key}: ${p.text}`).join("\n"));
      const n = db.exec<{ n: number }>("SELECT count(*) AS n FROM items WHERE active = 1")[0]?.n ?? 0;
      if (n > 0 && n <= MAX_ITEMS_IN_CONTEXT) {
        const rows = db.exec<ItemRow>("SELECT * FROM items WHERE active = 1 ORDER BY kind, name COLLATE NOCASE, id");
        parts.push("Items:\n" + rows.map((r) => `- ${itemLine(r)}`).join("\n"));
      } else if (n > MAX_ITEMS_IN_CONTEXT) {
        parts.push(`Items: ${n} active items; use search_items to look them up.`);
      }
      return parts.join("\n\n");
    },
  };
}
