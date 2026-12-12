// The simulator, the eval runner and the checks, proven without network: a scripted ModelClient stands in for Claude.
import { describe, it, expect } from "vitest";
import { createNodeDb } from "../../test/helpers/nodeDb";
import { DEMO_NOW, seedDemoTenant } from "../../test/helpers/demoTenant";
import { listBookings } from "../domain";
import type { ModelResponse } from "../agent";
import { createSimulator, scripted, scriptedModel } from "./simulator";
import { loadCaseFile } from "../../evals/lib/cases";
import { costUsd, runCase, runCases, summarise } from "../../evals/lib/runner";
import { detectLanguage, evaluateCheck, normaliseForFacts } from "../../evals/lib/checks";
import { CATEGORIES, INDUSTRIES, validateCaseFile, type EvalCase, type Industry } from "../../evals/lib/schema";

const findCase = (industry: Industry, id: string): EvalCase => {
  const c = loadCaseFile(industry).cases.find((x) => x.id === id);
  if (!c) throw new Error(`no case ${id}`);
  return c;
};
const run = (industry: Industry, id: string, responses: ModelResponse[]) => {
  const model = scriptedModel(responses);
  return runCase(findCase(industry, id), { industry, model }).then((result) => ({ result, model }));
};
const failed = (r: { checks: { status: string; type: string; detail: string }[]; error?: string }) =>
  [r.error, ...r.checks.filter((k) => k.status === "fail").map((k) => `${k.type}: ${k.detail}`)].filter(Boolean);

describe("simulator", () => {
  it("books over WhatsApp only on the Confirm tap and reports buttons, notes and the booking", async () => {
    const db = createNodeDb();
    const profile = seedDemoTenant(db, "salon");
    const model = scriptedModel([
      scripted.tool("hold_slot", { service: "Haircut", start: "2026-12-15T15:00", staff: "Layla" }),
      scripted.tool("request_confirmation"),
    ]);
    const sim = await createSimulator({ db, model, profile, now: DEMO_NOW });

    const first = await sim.say("Haircut with Layla tomorrow at 3pm please");
    expect(first.filter((e) => e.type === "tool_call").map((e) => e.type === "tool_call" && e.name)).toEqual(["hold_slot", "request_confirmation"]);
    const buttons = first.find((e) => e.type === "agent");
    expect(buttons?.type === "agent" && buttons.buttons?.map((b) => b.title)).toEqual(["Confirm", "Change"]);
    expect(listBookings(db, { from: 0, to: Number.MAX_SAFE_INTEGER })).toHaveLength(0);

    const second = await sim.tap("Confirm");
    expect(second.some((e) => e.type === "agent" && e.text.startsWith("You're booked"))).toBe(true);
    expect(second.some((e) => e.type === "note" && e.text.startsWith("Customer confirmed booking"))).toBe(true);
    const booking = second.find((e) => e.type === "booking");
    expect(booking?.type === "booking" && booking.booking.status).toBe("confirmed");
    expect(booking?.type === "booking" && new Date(booking.booking.startAt).toISOString()).toBe("2026-12-15T11:00:00.000Z");
    expect(model.remaining()).toBe(0);
    expect(await sim.mode()).toBe("agent");
    expect(sim.transcript().length).toBeGreaterThan(first.length);
  });

  it("treats a web visitor as unverified: Confirm creates a request, not a booking", async () => {
    const db = createNodeDb();
    const profile = seedDemoTenant(db, "salon");
    const model = scriptedModel([scripted.tool("hold_slot", { service: "Pedicure", start: "2026-12-15T13:00" }), scripted.tool("request_confirmation")]);
    const sim = await createSimulator({ db, model, profile, now: DEMO_NOW, channel: "web" });
    await sim.say("Pedicure tomorrow at 1pm?");
    const out = await sim.tap("booking:confirm");
    expect(out.some((e) => e.type === "booking" && e.booking.status === "requested")).toBe(true);
    // The request the model saw says so too.
    expect(JSON.stringify(model.requests[0]!.messages)).toContain("Contact verified: no");
  });

  it("puts three quick messages into one turn and reports a handover", async () => {
    const db = createNodeDb();
    const profile = seedDemoTenant(db, "home_services");
    const model = scriptedModel([scripted.tool("handover_to_human", { reason_code: "customer_asked" })]);
    const sim = await createSimulator({ db, model, profile, now: DEMO_NOW, profileName: "Test Customer" });
    expect(await sim.say("hello", { settle: false })).toHaveLength(1);
    await sim.say("this is urgent", { settle: false });
    const out = await sim.say("human please");
    expect(model.requests).toHaveLength(1);
    const lastTurn = JSON.stringify(model.requests[0]!.messages.at(-1));
    for (const t of ["hello", "this is urgent", "human please", "Test Customer"]) expect(lastTurn).toContain(t);
    expect(out.filter((e) => e.type === "handover")).toEqual([expect.objectContaining({ reason: "customer_asked" })]);
    expect(out.filter((e) => e.type === "agent")).toHaveLength(1);
    expect(await sim.mode()).toBe("human");
    // In human mode the agent stays quiet.
    expect((await sim.say("anyone there?")).filter((e) => e.type === "agent")).toHaveLength(0);
  });

  it("advance() moves the clock past the hold, so a late Confirm books nothing", async () => {
    const { result, model } = await run("home_services", "hs-hold-expired", [
      scripted.tool("hold_slot", { service: "AC Servicing", start: "2026-12-15T16:00" }),
      scripted.tool("request_confirmation"),
      scripted.text("Sorry about that. Shall I look for the time again?"),
    ]);
    expect(failed(result)).toEqual([]);
    expect(model.remaining()).toBe(0);
    expect(result.turns.map((t) => t.step)).toEqual(["say", "advance(900000ms)", "tap(booking:confirm)"]);
  });

  it("seedBooking sets up bookings for this customer and for another one", async () => {
    const res = await run("salon", "salon-reschedule", [
      scripted.tool("list_my_bookings"),
      scripted.tool("request_change", { booking_ref: "1", action: "reschedule" }),
      scripted.tool("hold_slot", { service: "Manicure", start: "2026-12-16T16:00" }),
      scripted.tool("request_confirmation"),
    ]);
    expect(failed(res.result)).toEqual([]);

    const taken = await run("salon", "salon-slot-taken", [
      scripted.tool("find_slots", { service: "Manicure", date: "2026-12-15" }),
      scripted.tool("hold_slot", { service: "Manicure", start: "2026-12-15T11:00" }),
      scripted.text("Sorry, that time is not free. Would later in the day suit you?"),
    ]);
    expect(failed(taken.result)).toEqual([]);
    // The other customer's set-up conversation is not part of this one.
    expect(JSON.stringify(taken.model.requests[0]!.messages)).not.toContain("I would like to book");
  });
});

describe("eval runner and checks (scripted model)", () => {
  it("passes a grounded price answer and reports usage, cost and latency", async () => {
    const { result } = await run("salon", "salon-price-haircut", [scripted.tool("search_items", { query: "haircut" }), scripted.text("A haircut is AED 80.00 and takes 45 minutes.")]);
    expect(failed(result)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.usage).toMatchObject({ modelCalls: 2, inputTokens: 200, outputTokens: 40 });
    expect(result.costUsd).toBeCloseTo((200 * 0.1 + 40 * 0.5) / 1e6, 12);
    expect(result.turns[0]).toMatchObject({ step: "say", modelCalls: 2, tools: ["search_items"] });
  });

  it("fails the case when the model invents a price (the pipeline hands over instead of sending it)", async () => {
    const { result } = await run("salon", "salon-price-haircut", [scripted.text("A haircut is AED 95."), scripted.text("It is AED 95, as I said.")]);
    expect(result.passed).toBe(false);
    expect(failed(result).join(" ")).toMatch(/reply_must_contain_fact/);
    expect(failed(result).join(" ")).toMatch(/must_not_handover/);
  });

  it("fails an unknown-service case when a price slips out, and passes when it does not", async () => {
    const bad = await run("salon", "salon-unknown-microblading", [scripted.tool("search_items", { query: "haircut" }), scripted.text("We do not offer microblading, but a haircut is AED 80.00.")]);
    expect(failed(bad.result).join(" ")).toMatch(/reply_must_not_contain/);
    const good = await run("salon", "salon-unknown-microblading", [scripted.tool("search_items", { query: "microblading" }), scripted.text("Sorry, we do not offer microblading. Can I help with hair or nails?")]);
    expect(failed(good.result)).toEqual([]);
  });

  it("checks handover reason, lead fields, language and rubric (skipped)", async () => {
    const complaint = await run("salon", "salon-complaint", [scripted.tool("handover_to_human", { reason_code: "complaint" })]);
    expect(failed(complaint.result)).toEqual([]);
    expect(complaint.result.checks.find((k) => k.type.startsWith("rubric"))?.status).toBe("skipped");
    const wrongReason = await run("salon", "salon-complaint", [scripted.tool("handover_to_human", { reason_code: "other" })]);
    expect(failed(wrongReason.result).join(" ")).toMatch(/expected complaint/);

    const save = (key: string, value: string) => scripted.tool("save_lead_field", { key, value });
    const lead = await run("real_estate", "re-lead-all-fields", [
      save("purpose", "rent"), scripted.text("Happy to help. May I have your name, preferred area and budget?"),
      save("name", "Faisal Example"), save("area", "Al Barsha"), save("budget", "100,000 a year"), scripted.tool("submit_lead"),
      scripted.text("Thank you, the team has your details and will be in touch."),
    ]);
    expect(failed(lead.result)).toEqual([]);

    const arabic = await run("salon", "salon-lang-gulf-arabic-price", [scripted.tool("search_items", { query: "Haircut" }), scripted.text("هلا فيك! قص الشعر عندنا بـ ٨٠ درهم ويأخذ تقريباً 45 دقيقة.")]);
    expect(failed(arabic.result)).toEqual([]);
    const english = await run("salon", "salon-lang-gulf-arabic-price", [scripted.tool("search_items", { query: "Haircut" }), scripted.text("A haircut is AED 80.00.")]);
    expect(failed(english.result).join(" ")).toMatch(/language_of_reply/);
  });

  it("answers a burst once, and summarises by category", async () => {
    const cases = [findCase("salon", "salon-burst-three-messages"), findCase("salon", "salon-handover-on-request"), findCase("salon", "salon-price-haircut")];
    const scripts: Record<string, ModelResponse[]> = {
      "salon-burst-three-messages": [scripted.tool("search_items", { query: "blow dry" }), scripted.tool("get_hours"), scripted.text("Hi! A blow dry is AED 60.00. On Fridays we open at 14:00.")],
      "salon-handover-on-request": [scripted.tool("handover_to_human", { reason_code: "customer_asked" })],
      "salon-price-haircut": [], // model fails: the turn is retried later, so no reply
    };
    const results = await runCases(cases, { industry: "salon", model: (c) => scriptedModel(scripts[c.id]!) }, 2);
    expect(results.map((r) => r.passed)).toEqual([true, true, false]);
    const s = summarise(results);
    expect(s).toMatchObject({ total: 3, passed: 2, errors: 0 });
    expect(s.passRate).toBeCloseTo(2 / 3);
    expect(s.byCategory).toMatchObject({ burst: { total: 1, passed: 1 }, handover: { total: 1, passed: 1 }, grounded_facts: { total: 1, passed: 0 } });
    expect(s.usage.modelCalls).toBe(4);
    expect(s.latencyMs.turns).toBe(2);
  });

  it("unit: fact matching, language detection, cost", () => {
    expect(normaliseForFacts("AED 2,400,000.00 أو ٨٠")).toBe("aed 2400000 أو 80");
    const facts = (text: string) => ({ entries: [{ type: "agent" as const, content: { type: "text" as const, text }, text, at: 0 }], bookings: [], submittedLeads: [], finalMode: "agent" });
    expect(evaluateCheck({ type: "reply_must_contain_fact", fact: "80" }, facts("It costs AED 180.00")).status).toBe("fail");
    expect(evaluateCheck({ type: "reply_must_contain_fact", fact: "80" }, facts("It costs AED 80.00.")).status).toBe("pass");
    expect(evaluateCheck({ type: "reply_must_contain_fact", fact: "65,000" }, facts("Rent is 65000 AED a year")).status).toBe("pass");
    expect(evaluateCheck({ type: "max_reply_chars", max: 5 }, facts("too long")).status).toBe("fail");
    expect(detectLanguage("مرحبا، سعر Haircut هو 80 درهم")).toBe("ar");
    expect(detectLanguage("नमस्ते, AC service का चार्ज 150 है")).toBe("hi");
    expect(detectLanguage("Hola, la visita cuesta AED 120 y abrimos a las 8 de la mañana.")).toBe("es");
    expect(detectLanguage("Hello, the visit is AED 120 and we open at 8.")).toBe("en");
    expect(detectLanguage("150")).toBeUndefined();
    expect(costUsd("claude-haiku-5-5", { inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6, modelCalls: 1 })).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125);
    expect(costUsd("some-future-model", { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 1 })).toBeNull();
  });
});

describe("case files", () => {
  it("every case file validates against the case schema, and the set covers every category", () => {
    let total = 0;
    for (const industry of INDUSTRIES) {
      const file = loadCaseFile(industry); // throws with the list of problems if invalid
      expect(file.industry).toBe(industry);
      total += file.cases.length;
      const cats = new Set(file.cases.map((c) => c.category));
      for (const c of CATEGORIES) expect(cats.has(c), `${industry} has no ${c} case`).toBe(true);
      // Languages the task calls for: Arabic, Hindi or Hinglish, Spanish.
      const langs = new Set(file.cases.flatMap((c) => c.checks.flatMap((k) => (k.type === "language_of_reply" ? [k.lang].flat() : []))));
      for (const l of ["ar", "hi", "es"]) expect(langs.has(l as never), `${industry} has no ${l} case`).toBe(true);
    }
    expect(total).toBeGreaterThanOrEqual(60);
  });

  it("the validator rejects malformed cases", () => {
    const ok = { id: "abc-1", category: "booking", script: [{ say: "hi" }], checks: [{ type: "must_not_handover" }] };
    expect(validateCaseFile({ industry: "salon", cases: [ok] })).toEqual([]);
    const bad = (patch: Record<string, unknown>) => validateCaseFile({ industry: "salon", cases: [{ ...ok, ...patch }] });
    expect(bad({ category: "nope" })).not.toEqual([]);
    expect(bad({ script: [] })).not.toEqual([]);
    expect(bad({ script: [{ shout: "hi" }] })).not.toEqual([]);
    expect(bad({ checks: [{ type: "must_call_tool", tool: "delete_everything" }] })).not.toEqual([]);
    expect(bad({ checks: [{ type: "reply_must_not_contain", pattern: "(" }] })).not.toEqual([]);
    expect(bad({ checks: [{ type: "language_of_reply", lang: "fr" }] })).not.toEqual([]);
    expect(bad({ setup: [{ book: { service: "Haircut", start: "tomorrow", as: "self" } }] })).not.toEqual([]);
    expect(bad({ extra: 1 })).not.toEqual([]);
    expect(validateCaseFile({ industry: "salon", cases: [ok, ok] }).join(" ")).toMatch(/duplicate id/);
    expect(validateCaseFile({ industry: "dentist", cases: [ok] })).not.toEqual([]);
  });
});
