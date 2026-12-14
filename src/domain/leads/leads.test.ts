import { beforeEach, describe, expect, it } from "vitest";
import { createNodeDb } from "../../../test/helpers/nodeDb";
import type { Db, ToolContext, ToolResult } from "../../shared/contracts";
import { applyMigrations, createLeadsPack, listLeads, setLeadFields } from "../index";

const pack = createLeadsPack();
let db: Db;
const ctx = (contactId = "c1"): ToolContext => ({ db, now: 1_800_000_000_000, timezone: "Asia/Dubai", contactId, conversationId: `v_${contactId}`, contactVerified: false, channel: "web", idempotencyKey: "k" });
const run = (tool: string, input: Record<string, unknown>, c = ctx()) => pack.execute(tool, input, c) as ToolResult;

beforeEach(() => {
  db = createNodeDb();
  applyMigrations(db, pack.migrations);
  applyMigrations(db, pack.migrations);
  setLeadFields(db, [{ key: "name", label: "Full name", required: true }, { key: "budget", label: "Budget" }, { key: "phone", label: "Phone", required: true }]);
});

describe("leads", () => {
  it("saves configured fields only, for unverified contacts, and caps the value length", () => {
    expect(run("save_lead_field", { key: "name", value: "Asha" }).content).toMatch(/Still needed: Phone/);
    expect(run("save_lead_field", { key: "email", value: "x" }).isError).toBe(true);
    expect(run("save_lead_field", { key: "name" }).isError).toBe(true);
    expect(run("save_lead_field", { key: "name", value: "a", contact_id: "c2" }).isError).toBe(true);
    run("save_lead_field", { key: "budget", value: "x".repeat(2000) });
    const lead = listLeads(db)[0]!;
    expect(lead).toMatchObject({ contactId: "c1", status: "collecting" });
    expect(lead.data.name).toBe("Asha");
    expect(lead.data.budget!.length).toBe(500);
    expect(listLeads(db).length).toBe(1);
  });

  it("submit fails listing missing required fields, then succeeds once, idempotently", () => {
    expect(run("submit_lead", {}).isError).toBe(true);
    run("save_lead_field", { key: "name", value: "Asha" });
    const miss = run("submit_lead", {});
    expect(miss.isError).toBe(true);
    expect(miss.content).toContain("phone (Phone)");
    expect(miss.content).not.toContain("budget");
    run("save_lead_field", { key: "phone", value: "0500000000" });
    expect(run("submit_lead", {}).isError).toBeFalsy();
    const again = run("submit_lead", {});
    expect(again.isError).toBeFalsy();
    expect(again.content).toMatch(/Already submitted/);
    const leads = listLeads(db, { status: "submitted" });
    expect(leads.length).toBe(1);
    expect(leads[0]!.submittedAt).toBe(1_800_000_000_000);
    expect(listLeads(db).length).toBe(1);
  });

  it("keeps contacts apart and lists fields in the system context", () => {
    run("save_lead_field", { key: "name", value: "Asha" });
    run("save_lead_field", { key: "name", value: "Bilal" }, ctx("c2"));
    expect(listLeads(db).map((l) => l.data.name).sort()).toEqual(["Asha", "Bilal"]);
    expect(pack.systemContext!(db)).toBe("Lead fields:\n- name: Full name (required)\n- budget: Budget\n- phone: Phone (required)");
    expect(() => setLeadFields(db, [{ key: "Bad Key", label: "x" }])).toThrow();
  });
});
