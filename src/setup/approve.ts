// Approval of setup drafts, and the staff routes for the setup jobs.
// Drafts live in `setup_drafts` (this tenant's own database) until the owner approves them one by one;
// only `applyApprovedDrafts` writes to the live `items` table, and only for the indexes the owner approved.
import type { Db, Migration } from "../shared/contracts";
import { newId } from "../shared/contracts";
import { listItems, upsertItem, type Item, type ItemInput } from "../domain";
import type { DomainRoute } from "../tenant";
import { SetupInputError, clean, normName, type SetupModelClient, type SetupUsage } from "./model";
import {
  MAX_IMAGE_BYTES, MAX_DRAFT_ITEMS, draftItemsFromImage, draftItemsFromText, draftItemsFromUrl, fromBase64, toMinor,
  type DraftItem, type DraftResult,
} from "./importPriceList";
import { UrlGuardError } from "./urlGuard";

export const setupMigration: Migration = {
  id: "setup_001",
  sql: [
    `CREATE TABLE IF NOT EXISTS setup_batches (
       id TEXT PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
       created_at INTEGER NOT NULL, created_by TEXT NOT NULL,
       input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, warnings TEXT NOT NULL DEFAULT '[]')`,
    `CREATE INDEX IF NOT EXISTS setup_batches_created ON setup_batches (created_at)`,
    `CREATE TABLE IF NOT EXISTS setup_drafts (
       batch_id TEXT NOT NULL, idx INTEGER NOT NULL, payload TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'draft', item_id TEXT, applied_at INTEGER,
       PRIMARY KEY (batch_id, idx))`,
  ],
};
export const setupMigrations: Migration[] = [setupMigration];

/** Imports (model calls) allowed per tenant in any 24 hours. Failed attempts count. */
export const MAX_IMPORTS_PER_DAY = 30;
/** Unapproved drafts are deleted after this long. */
export const DRAFT_TTL_MS = 7 * 86_400_000;
const MAX_TEXT_BODY_CHARS = 1_000_000;

export interface ApplyResult {
  applied: { index: number; item: Item; created: boolean }[];
  skipped: { index: number; reason: string }[];
}

/**
 * Writes the approved drafts, and only those, to the live items table through upsertItem.
 * Idempotent: a draft goes to the item with its own id if that exists, else to the existing item with the same kind
 * and name, else to a new item. Applying the same drafts again, or importing the same list again, updates in place.
 */
export function applyApprovedDrafts(db: Db, drafts: readonly DraftItem[], approvedIndexes: readonly number[], now: number): ApplyResult {
  const result: ApplyResult = { applied: [], skipped: [] };
  const indexes = [...new Set(approvedIndexes)].sort((a, b) => a - b);
  db.transaction(() => {
    const existing = listItems(db);
    const byId = new Map(existing.map((i) => [i.id, i]));
    const byName = new Map(existing.map((i) => [`${i.kind}:${normName(i.name)}`, i]));
    for (const index of indexes) {
      const d = Number.isInteger(index) ? drafts[index] : undefined;
      if (!d) { result.skipped.push({ index, reason: "no_such_draft" }); continue; }
      const key = `${d.kind}:${normName(d.name ?? "")}`;
      const target = (d.id ? byId.get(d.id) : undefined) ?? byName.get(key);
      // confidence, sourceText and priceText stay behind: only ItemInput fields reach the live table.
      const input: ItemInput = {
        id: target?.id ?? d.id ?? newId("item"), kind: d.kind, name: d.name, description: d.description ?? "",
        // A draft with no price or duration must not wipe what the owner already has on the live item.
        priceMinor: d.priceMinor ?? target?.priceMinor ?? null,
        currency: d.priceMinor != null ? d.currency ?? null : target?.currency ?? d.currency ?? null,
        durationMin: d.durationMin ?? target?.durationMin ?? null,
        active: true,
      };
      try {
        const item = db.transaction(() => upsertItem(db, input, now));
        byId.set(item.id, item); byName.set(key, item);
        result.applied.push({ index, item, created: !target });
      } catch (e) {
        result.skipped.push({ index, reason: e instanceof Error ? e.message : "invalid" });
      }
    }
  });
  return result;
}

/* ---------- draft storage ---------- */

export function saveDraftBatch(db: Db, batchId: string, res: DraftResult): DraftItem[] {
  const drafts = res.drafts.slice(0, MAX_DRAFT_ITEMS).map((d) => ({ ...d, id: d.id ?? newId("item") }));
  db.transaction(() => {
    db.exec(`DELETE FROM setup_drafts WHERE batch_id = ?`, batchId);
    drafts.forEach((d, idx) => db.exec(`INSERT INTO setup_drafts (batch_id, idx, payload) VALUES (?, ?, ?)`, batchId, idx, JSON.stringify(d)));
    db.exec(`UPDATE setup_batches SET status = 'ready', warnings = ?, input_tokens = ?, output_tokens = ? WHERE id = ?`,
      JSON.stringify(res.warnings), res.usage?.inputTokens ?? 0, res.usage?.outputTokens ?? 0, batchId);
  });
  return drafts;
}

interface DraftRow { idx: number; payload: string; status: string; item_id: string | null }
export function loadDraftBatch(db: Db, batchId: string): { drafts: DraftItem[]; rows: DraftRow[]; warnings: string[] } | null {
  const batch = db.exec<{ warnings: string }>(`SELECT warnings FROM setup_batches WHERE id = ? AND status = 'ready'`, batchId)[0];
  if (!batch) return null;
  const rows = db.exec<DraftRow>(`SELECT idx, payload, status, item_id FROM setup_drafts WHERE batch_id = ? ORDER BY idx`, batchId);
  const drafts: DraftItem[] = [];
  for (const r of rows) drafts[r.idx] = JSON.parse(r.payload) as DraftItem;
  return { drafts, rows, warnings: JSON.parse(batch.warnings) as string[] };
}

/* ---------- staff routes ---------- */

export interface SetupRouteDeps {
  model: SetupModelClient;
  fetch: typeof fetch;
  /** Our own apex domains: links to them (and their subdomains) are refused. */
  ownDomains: string[];
  /** Called after each model call so the integrator can count setup tokens toward the tenant's daily spend cap. */
  onUsage?: (usage: SetupUsage) => void;
}

type Res = { status: number; body: unknown };
const bad = (error: string, extra: Record<string, unknown> = {}): Res => ({ status: 400, body: { error, ...extra } });
const obj = (b: unknown): Record<string, unknown> => (b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const view = (drafts: DraftItem[], rows?: DraftRow[]): unknown[] =>
  drafts.map((d, index) => ({ index, ...d, status: rows?.find((r) => r.idx === index)?.status ?? "draft" }));

const EDITABLE = ["kind", "name", "description", "priceMinor", "currency", "durationMin"] as const;

/** The owner's own corrections, typed in the approval screen. Trusted, but still validated by upsertItem. */
function withEdit(d: DraftItem, edit: unknown): DraftItem {
  const e = obj(edit);
  const out: DraftItem = { ...d };
  for (const k of EDITABLE) {
    if (!(k in e)) continue;
    const v = e[k];
    if (k === "kind") { if (v === "service" || v === "product" || v === "faq") out.kind = v; }
    else if (k === "name" || k === "description") { if (typeof v === "string") out[k] = clean(v, k === "name" ? 120 : 1000); }
    else if (k === "currency") out.currency = typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : null;
    else out[k] = typeof v === "number" ? v : null;
  }
  // The owner picked a currency for a price that was printed without one.
  if (out.priceMinor == null && !("priceMinor" in e) && out.currency && d.priceText) {
    out.priceMinor = toMinor(Number(d.priceText.replace(/,/g, "")), out.currency);
  }
  return out;
}

/**
 * Staff routes under /setup, in the DomainRoute shape of src/edge/domainRoutes.ts:
 *   POST /setup/import-text  { text, defaultCurrency? }
 *   POST /setup/import-url   { url, defaultCurrency? }
 *   POST /setup/import-image { base64, mediaType, defaultCurrency? }
 *   GET  /setup/drafts/:batchId
 *   POST /setup/apply        { batchId, approvedIndexes: number[], edits?: { [index]: {...} } }
 * Owner or agent only. `db` is the calling tenant's own database (the engine supplies it), so a batch id from
 * another tenant is simply not found.
 */
export function setupRoutes(deps: SetupRouteDeps): Record<string, DomainRoute> {
  const handler: DomainRoute = async ({ staff, method, path, body, db, now }) => {
    if (staff.role !== "owner" && staff.role !== "agent") return { status: 403, body: { error: "forbidden" } };
    const s = path.split("?")[0]!.split("/").filter(Boolean); // ["setup", action, id?]
    const b = obj(body);
    const action = s[1];

    if (method === "GET" && action === "drafts" && s[2] && s.length === 3) {
      const batch = loadDraftBatch(db, s[2]);
      return batch ? { status: 200, body: { batchId: s[2], drafts: view(batch.drafts, batch.rows), warnings: batch.warnings } } : { status: 404, body: { error: "not_found" } };
    }
    if (method !== "POST" || s.length !== 2) return { status: 404, body: { error: "not_found" } };

    if (action === "apply") {
      const batchId = typeof b.batchId === "string" ? b.batchId : "";
      const approved = Array.isArray(b.approvedIndexes) ? b.approvedIndexes.filter((n): n is number => Number.isInteger(n) && (n as number) >= 0) : null;
      if (!batchId || !approved || approved.length > MAX_DRAFT_ITEMS) return bad("invalid_request");
      const batch = loadDraftBatch(db, batchId);
      if (!batch) return { status: 404, body: { error: "not_found" } };
      const edits = obj(b.edits);
      const drafts = batch.drafts.map((d, i) => (String(i) in edits ? withEdit(d, edits[String(i)]) : d));
      const result = db.transaction(() => {
        const r = applyApprovedDrafts(db, drafts, approved, now);
        for (const a of r.applied) {
          db.exec(`UPDATE setup_drafts SET status = 'applied', item_id = ?, applied_at = ? WHERE batch_id = ? AND idx = ?`, a.item.id, now, batchId, a.index);
        }
        return r;
      });
      return { status: 200, body: { applied: result.applied.map((a) => ({ index: a.index, itemId: a.item.id, created: a.created })), skipped: result.skipped } };
    }

    if (action !== "import-text" && action !== "import-url" && action !== "import-image") return { status: 404, body: { error: "not_found" } };

    // Validate what can be validated before a model call is spent.
    const defaultCurrency = typeof b.defaultCurrency === "string" && /^[A-Za-z]{3}$/.test(b.defaultCurrency) ? { defaultCurrency: b.defaultCurrency.toUpperCase() } : {};
    let run: () => Promise<DraftResult>;
    if (action === "import-text") {
      const text = b.text;
      if (typeof text !== "string" || !text.trim()) return bad("empty_input");
      if (text.length > MAX_TEXT_BODY_CHARS) return bad("too_large");
      run = () => draftItemsFromText(deps.model, text, defaultCurrency);
    } else if (action === "import-url") {
      const url = b.url;
      if (typeof url !== "string" || !url || url.length > 2_000) return bad("invalid_url");
      run = () => draftItemsFromUrl(deps.model, url, { fetch: deps.fetch, ownDomains: deps.ownDomains, ...defaultCurrency });
    } else {
      const base64 = b.base64, mediaType = b.mediaType;
      if (typeof base64 !== "string" || typeof mediaType !== "string" || !base64) return bad("empty_input");
      if (base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 1_024) return bad("too_large");
      run = async () => draftItemsFromImage(deps.model, { bytes: fromBase64(base64), mediaType }, defaultCurrency);
    }

    db.exec(`DELETE FROM setup_drafts WHERE batch_id IN (SELECT id FROM setup_batches WHERE created_at < ?)`, now - DRAFT_TTL_MS);
    db.exec(`DELETE FROM setup_batches WHERE created_at < ?`, now - DRAFT_TTL_MS);
    const recent = db.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM setup_batches WHERE created_at > ?`, now - 86_400_000)[0]?.n ?? 0;
    if (recent >= MAX_IMPORTS_PER_DAY) return { status: 429, body: { error: "too_many_imports" } };

    const batchId = newId("setup");
    db.exec(`INSERT INTO setup_batches (id, source, created_at, created_by) VALUES (?, ?, ?, ?)`, batchId, action.slice("import-".length), now, staff.userId);
    try {
      const res = await run();
      if (res.usage) deps.onUsage?.(res.usage);
      const drafts = saveDraftBatch(db, batchId, res);
      return { status: 200, body: { batchId, drafts: view(drafts), warnings: res.warnings } };
    } catch (e) {
      db.exec(`UPDATE setup_batches SET status = 'failed' WHERE id = ?`, batchId);
      // Codes only: no upstream message, URL or content goes back or into logs.
      if (e instanceof UrlGuardError) return bad("url_not_allowed", { reason: e.code });
      if (e instanceof SetupInputError) return bad(e.code);
      if (e instanceof Error && e.name === "ModelTransientError") return { status: 503, body: { error: "try_again" } };
      return { status: 502, body: { error: "model_error" } };
    }
  };
  return { "/setup": handler };
}
