// Lead capture skill: the owner configures the fields; the agent fills them and submits. Allowed for unverified contacts.
import type { Db, SkillPack, ToolContext, ToolResult } from "../../shared/contracts";
import { newId } from "../../shared/contracts";
import { badInput, fail, str } from "../common/util";

export const LEAD_VALUE_MAX = 500;
export interface LeadField { key: string; label: string; required: boolean; order: number }
export interface Lead {
  id: string; contactId: string; conversationId: string; status: "collecting" | "submitted";
  data: Record<string, string>; score: number | null; sourceRef: string | null; createdAt: number; submittedAt: number | null;
}
interface LeadRow {
  id: string; contact_id: string; conversation_id: string; status: "collecting" | "submitted"; data: string;
  score: number | null; source_ref: string | null; created_at: number; submitted_at: number | null;
}
const parseData = (s: string): Record<string, string> => { try { return JSON.parse(s) as Record<string, string>; } catch { return {}; } };
const toLead = (r: LeadRow): Lead => ({
  id: r.id, contactId: r.contact_id, conversationId: r.conversation_id, status: r.status, data: parseData(r.data),
  score: r.score, sourceRef: r.source_ref, createdAt: r.created_at, submittedAt: r.submitted_at,
});

export const leadsMigrations = [{
  id: "leads_001",
  sql: [
    `CREATE TABLE IF NOT EXISTS lead_fields (key TEXT PRIMARY KEY, label TEXT NOT NULL, required INTEGER NOT NULL DEFAULT 0, "order" INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS leads (
       id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
       status TEXT NOT NULL CHECK (status IN ('collecting','submitted')), data TEXT NOT NULL DEFAULT '{}',
       score INTEGER, source_ref TEXT, created_at INTEGER NOT NULL, submitted_at INTEGER)`,
    `CREATE INDEX IF NOT EXISTS leads_contact ON leads (contact_id, conversation_id, status)`,
  ],
}];

/* ---------- CRUD (staff API) ---------- */

/** Replaces the field configuration. Keys: lower-case letters, digits and underscores. */
export function setLeadFields(db: Db, fields: { key: string; label: string; required?: boolean; order?: number }[]): void {
  const seen = new Set<string>();
  for (const f of fields) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(f.key)) throw new Error(`invalid lead field key: ${f.key}`);
    if (seen.has(f.key)) throw new Error(`duplicate lead field key: ${f.key}`);
    if (!f.label?.trim()) throw new Error(`label is required for ${f.key}`);
    seen.add(f.key);
  }
  db.transaction(() => {
    db.exec("DELETE FROM lead_fields");
    fields.forEach((f, i) => db.exec(`INSERT INTO lead_fields (key, label, required, "order") VALUES (?, ?, ?, ?)`,
      f.key, f.label.trim(), f.required ? 1 : 0, f.order ?? i));
  });
}
export function getLeadFields(db: Db): LeadField[] {
  return db.exec<{ key: string; label: string; required: number; order: number }>(`SELECT * FROM lead_fields ORDER BY "order", key`)
    .map((r) => ({ key: r.key, label: r.label, required: !!r.required, order: r.order }));
}
export function listLeads(db: Db, opts: { status?: "collecting" | "submitted"; limit?: number } = {}): Lead[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const rows = opts.status
    ? db.exec<LeadRow>("SELECT * FROM leads WHERE status = ? ORDER BY created_at DESC, id LIMIT ?", opts.status, limit)
    : db.exec<LeadRow>("SELECT * FROM leads ORDER BY created_at DESC, id LIMIT ?", limit);
  return rows.map(toLead);
}

/* ---------- pack ---------- */

const current = (ctx: ToolContext, status: string): LeadRow | undefined => ctx.db.exec<LeadRow>(
  "SELECT * FROM leads WHERE contact_id = ? AND conversation_id = ? AND status = ? ORDER BY created_at DESC, id LIMIT 1",
  ctx.contactId, ctx.conversationId, status)[0];

export function createLeadsPack(): SkillPack {
  return {
    name: "leads",
    migrations: leadsMigrations,
    tools: [
      {
        name: "save_lead_field",
        description: "Save one detail the customer gave for their enquiry (only the fields the business configured, listed in the business facts). Call once per field as the customer provides it.",
        input_schema: {
          type: "object",
          properties: { key: { type: "string", maxLength: 40 }, value: { type: "string", maxLength: LEAD_VALUE_MAX } },
          required: ["key", "value"], additionalProperties: false,
        },
      },
      {
        name: "submit_lead",
        description: "Submit the customer's enquiry to the business once all required fields are saved. Fails with the list of missing required fields.",
        input_schema: { type: "object", properties: {}, additionalProperties: false },
      },
    ],
    promptFragment:
      "To take an enquiry, ask for the configured lead fields one or two at a time, save each with save_lead_field, then call submit_lead. " +
      "Save only what the customer actually said. Do not promise a response time.",
    execute(toolName, input, ctx): ToolResult {
      try {
        if (toolName === "save_lead_field") {
          const bad = badInput(input, ["key", "value"]);
          if (bad) return bad;
          const key = str(input, "key", 40);
          const fields = getLeadFields(ctx.db);
          if (!key || !fields.some((f) => f.key === key)) {
            return fail(fields.length ? `Unknown field. Allowed keys: ${fields.map((f) => f.key).join(", ")}.` : "The business has not configured any lead fields.");
          }
          if (typeof input.value !== "string" || !input.value.trim()) return fail("value must be a non-empty string.");
          const value = input.value.trim().slice(0, LEAD_VALUE_MAX);
          const data = ctx.db.transaction(() => {
            let lead = current(ctx, "collecting");
            if (!lead) {
              const id = newId("lead");
              // TODO: source_ref (click-to-WhatsApp referral) and score are left null; ToolContext carries neither.
              ctx.db.exec("INSERT INTO leads (id, contact_id, conversation_id, status, data, created_at) VALUES (?, ?, ?, 'collecting', '{}', ?)",
                id, ctx.contactId, ctx.conversationId, ctx.now);
              lead = current(ctx, "collecting")!;
            }
            const d = { ...parseData(lead.data), [key]: value };
            ctx.db.exec("UPDATE leads SET data = ? WHERE id = ?", JSON.stringify(d), lead.id);
            return d;
          });
          const missing = fields.filter((f) => f.required && !data[f.key]).map((f) => f.label);
          return { content: missing.length ? `Saved. Still needed: ${missing.join(", ")}.` : "Saved. All required fields are present; call submit_lead when the customer is done." };
        }
        if (toolName === "submit_lead") {
          const bad = badInput(input, []);
          if (bad) return bad;
          return ctx.db.transaction((): ToolResult => {
            const lead = current(ctx, "collecting");
            if (!lead) {
              return current(ctx, "submitted")
                ? { content: "Already submitted. Tell the customer the team has their details." }
                : fail("Nothing to submit yet. Save the fields with save_lead_field first.");
            }
            const data = parseData(lead.data);
            const missing = getLeadFields(ctx.db).filter((f) => f.required && !data[f.key]);
            if (missing.length) return fail(`Cannot submit. Missing required fields: ${missing.map((f) => `${f.key} (${f.label})`).join(", ")}.`);
            ctx.db.exec("UPDATE leads SET status = 'submitted', submitted_at = ? WHERE id = ? AND status = 'collecting'", ctx.now, lead.id);
            return { content: "Submitted. Tell the customer the team has their details and will be in touch." };
          });
        }
        return fail(`Unknown tool ${toolName}.`);
      } catch {
        return fail("Saving failed. Try once more, then hand over.");
      }
    },
    systemContext(db: Db): string {
      const fields = getLeadFields(db);
      if (!fields.length) return "";
      return "Lead fields:\n" + fields.map((f) => `- ${f.key}: ${f.label}${f.required ? " (required)" : ""}`).join("\n");
    },
  };
}
