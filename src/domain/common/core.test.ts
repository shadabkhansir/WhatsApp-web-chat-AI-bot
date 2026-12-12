import { describe, expect, it } from "vitest";
import type { SkillPack, ToolContext, ToolResult } from "../../shared/contracts";
import { allMigrations, createBookingPack, createCorePack, createKnowledgePack, createLeadsPack } from "../index";

const pack = createCorePack();
const ctx = {} as ToolContext;
const run = (tool: string, input: Record<string, unknown>) => pack.execute(tool, input, ctx) as ToolResult;

describe("core pack", () => {
  it("handover takes only a fixed reason code", () => {
    expect(run("handover_to_human", { reason_code: "complaint" }).handover).toEqual({ reasonCode: "complaint" });
    expect(run("handover_to_human", { reason_code: "customer is angry about X" }).isError).toBe(true);
    expect(run("handover_to_human", { reason_code: "other", note: "free text" }).isError).toBe(true);
    expect(run("handover_to_human", {}).handover).toBeUndefined();
  });

  it("ask_choice sends buttons for 2-3 options and a list for 4-10", () => {
    expect(run("ask_choice", { question: "Which?", options: ["Morning", "Evening"] }).sendAndEndTurn).toEqual({
      type: "buttons", text: "Which?", buttons: [{ id: "core:choice:1", title: "Morning" }, { id: "core:choice:2", title: "Evening" }],
    });
    const list = run("ask_choice", { question: "Which?", options: ["A", "B", "C", "D"] }).sendAndEndTurn;
    expect(list).toMatchObject({ type: "list", rows: [{ id: "core:choice:1", title: "A" }, {}, {}, { id: "core:choice:4", title: "D" }] });
    expect(run("ask_choice", { question: "Which?", options: ["A fairly long option 21", "B"] }).sendAndEndTurn).toMatchObject({ type: "list" });
    for (const options of [["A"], "A,B", ["A", 2], ["A", "A"], ["A", "x".repeat(25)], Array.from({ length: 11 }, (_, i) => `o${i}`)]) {
      expect(run("ask_choice", { question: "Which?", options }).isError).toBe(true);
    }
    expect(run("ask_choice", { options: ["A", "B"] }).isError).toBe(true);
  });

  it("onButton hands the choice to the agent", () => {
    expect(pack.onButton!("core:choice:2", ctx)).toEqual({ continueWithAgent: true });
    expect(pack.onButton!("core:other:2", ctx)).toBeNull();
  });

  it("all packs: unique names, tool names and migration ids; closed schemas without id fields", () => {
    const packs: SkillPack[] = [createCorePack(), createKnowledgePack(), createBookingPack(), createLeadsPack()];
    const tools = packs.flatMap((p) => p.tools);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    expect(new Set(packs.map((p) => p.name)).size).toBe(4);
    const ids = allMigrations(packs).map((m) => m.id);
    expect(ids).toEqual(["knowledge_001", "knowledge_002", "booking_001", "booking_002", "leads_001"]);
    for (const t of tools) {
      expect(t.input_schema.additionalProperties).toBe(false);
      expect(Object.keys(t.input_schema.properties).filter((k) => /tenant|contact|conversation/.test(k))).toEqual([]);
    }
    expect(tools.some((t) => /confirm_booking|cancel_booking|^confirm$/.test(t.name))).toBe(false);
  });
});
