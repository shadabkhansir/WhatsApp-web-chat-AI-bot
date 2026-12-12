// Runs eval cases through the simulator and summarises them. The ModelClient is injected: the CLI passes the
// live Anthropic client, tests pass a scripted one.
import type { ModelClient } from "../../src/agent";
import { listBookings, listLeads } from "../../src/domain";
import { createSimulator, type TranscriptEntry } from "../../src/sim/simulator";
import { createNodeDb } from "../../test/helpers/nodeDb";
import { DEMO_NOW, seedDemoTenant } from "../../test/helpers/demoTenant";
import { evaluateCheck, type CheckResult } from "./checks";
import type { Category, EvalCase, Industry } from "./schema";

/** USD per million tokens (first-party API list prices, cached 2026-11-03). Cache writes cost 1.25x input, cache reads 0.1x. */
export const PRICES_PER_MTOK: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};

export interface Usage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; modelCalls: number }

/** null when the model's price is not in the table (the report then shows tokens only). */
export function costUsd(model: string, u: Usage): number | null {
  const p = PRICES_PER_MTOK[model];
  if (!p) return null;
  return (u.inputTokens * p.input + u.cacheWriteTokens * p.input * 1.25 + u.cacheReadTokens * p.input * 0.1 + u.outputTokens * p.output) / 1_000_000;
}

export interface TurnTrace {
  step: string;
  /** Real time spent in model calls for this step. */
  latencyMs: number;
  modelCalls: number;
  tools: string[];
  replies: string[];
}

export interface CaseResult {
  id: string; industry: Industry; category: Category;
  passed: boolean;
  checks: CheckResult[];
  turns: TurnTrace[];
  usage: Usage;
  costUsd: number | null;
  error?: string;
}

export interface RunOptions {
  industry: Industry;
  /** A fresh client per case when a function is given (scripted models are single-use). */
  model: ModelClient | ((c: EvalCase) => ModelClient);
  /** Model id sent on every request and used for pricing. Omit to use the product default. */
  modelId?: string;
  /** Start of the simulated clock. Default DEMO_NOW (Mon 14 Dec 2026, 10:00 Dubai), which the case texts assume. */
  now?: number;
}

const stepLabel = (s: EvalCase["script"][number]): string =>
  "say" in s ? `say${s.kind ? `(${s.kind})` : ""}` : "burst" in s ? `burst(${s.burst.length})` : "tap" in s ? `tap(${s.tap})` : `advance(${s.advance_ms}ms)`;

export async function runCase(c: EvalCase, opts: RunOptions): Promise<CaseResult> {
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 0 };
  const turns: TurnTrace[] = [];
  const base = { id: c.id, industry: opts.industry, category: c.category };
  const priceModel = opts.modelId ?? "claude-haiku-5-5";
  try {
    // One database per case: cases never see each other's bookings or leads.
    const db = createNodeDb();
    const profile = seedDemoTenant(db, opts.industry);
    const sim = await createSimulator({
      db, profile, now: opts.now ?? DEMO_NOW, channel: c.channel ?? "whatsapp",
      model: typeof opts.model === "function" ? opts.model(c) : opts.model,
      ...(opts.modelId ? { modelId: opts.modelId } : {}),
      ...(c.profile_name ? { profileName: c.profile_name } : {}),
    });
    for (const s of c.setup ?? []) await sim.seedBooking(s.book);
    const setupLeads = new Set(listLeads(db, { status: "submitted", limit: 500 }).map((l) => l.id));

    const entries: TranscriptEntry[] = [];
    for (const s of c.script) {
      let produced: TranscriptEntry[];
      if ("say" in s) produced = await sim.say(s.say, s.kind ? { kind: s.kind } : {});
      else if ("burst" in s) {
        produced = [];
        for (let i = 0; i < s.burst.length; i++) produced.push(...(await sim.say(s.burst[i]!, { settle: i === s.burst.length - 1 })));
      } else if ("tap" in s) produced = await sim.tap(s.tap);
      else produced = await sim.advance(s.advance_ms);
      // A transient model error (429, 529, timeout) makes the engine retry the turn 60 to 120 s later. Give it that one
      // retry so a busy minute at the API is not scored as a wrong answer. TODO: count these retries in the report.
      if (!("advance_ms" in s) && !produced.some((e) => e.type === "agent" || e.type === "model_call" || e.type === "handover")) {
        produced.push(...(await sim.advance(125_000)));
      }
      entries.push(...produced);
      const calls = produced.filter((e): e is Extract<TranscriptEntry, { type: "model_call" }> => e.type === "model_call");
      for (const m of calls) {
        usage.inputTokens += m.inputTokens; usage.outputTokens += m.outputTokens;
        usage.cacheReadTokens += m.cacheReadTokens; usage.cacheWriteTokens += m.cacheWriteTokens; usage.modelCalls += 1;
      }
      turns.push({
        step: stepLabel(s), latencyMs: calls.reduce((a, m) => a + m.latencyMs, 0), modelCalls: calls.length,
        tools: produced.flatMap((e) => (e.type === "tool_call" ? [e.name] : [])),
        replies: produced.flatMap((e) => (e.type === "agent" ? [e.text] : [])),
      });
    }
    const facts = {
      entries,
      bookings: listBookings(db, { from: 0, to: Number.MAX_SAFE_INTEGER }),
      submittedLeads: listLeads(db, { status: "submitted", limit: 500 }).filter((l) => !setupLeads.has(l.id)),
      finalMode: await sim.mode(),
    };
    const checks = c.checks.map((k) => evaluateCheck(k, facts));
    return { ...base, passed: checks.every((k) => k.status !== "fail"), checks, turns, usage, costUsd: costUsd(priceModel, usage) };
  } catch (err) {
    if (process.env.EVAL_DEBUG) console.error(err);
    // The message of our own errors is content-free; anything else is reduced to its class name.
    const error = err instanceof Error ? (err.message.startsWith("seedBooking") || err.message.startsWith("scripted") ? err.message : err.name) : "error";
    return { ...base, passed: false, checks: [], turns, usage, costUsd: costUsd(priceModel, usage), error };
  }
}

export interface Summary {
  total: number; passed: number; passRate: number; errors: number;
  byCategory: Record<string, { total: number; passed: number; passRate: number }>;
  skippedChecks: number;
  usage: Usage;
  costUsd: number | null;
  latencyMs: { turns: number; mean: number; p50: number; p95: number; max: number };
}

export function summarise(results: CaseResult[]): Summary {
  const byCategory: Summary["byCategory"] = {};
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, modelCalls: 0 };
  let cost: number | null = 0;
  const lat: number[] = [];
  for (const r of results) {
    const cat = (byCategory[r.category] ??= { total: 0, passed: 0, passRate: 0 });
    cat.total += 1; if (r.passed) cat.passed += 1;
    for (const k of Object.keys(usage) as (keyof Usage)[]) usage[k] += r.usage[k];
    cost = cost === null || r.costUsd === null ? null : cost + r.costUsd;
    for (const t of r.turns) if (t.modelCalls > 0) lat.push(t.latencyMs);
  }
  for (const cat of Object.values(byCategory)) cat.passRate = cat.total ? cat.passed / cat.total : 0;
  lat.sort((a, b) => a - b);
  const pct = (p: number): number => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))]! : 0);
  const passed = results.filter((r) => r.passed).length;
  return {
    total: results.length, passed, passRate: results.length ? passed / results.length : 0,
    errors: results.filter((r) => r.error).length, byCategory,
    skippedChecks: results.reduce((a, r) => a + r.checks.filter((k) => k.status === "skipped").length, 0),
    usage, costUsd: cost,
    latencyMs: { turns: lat.length, mean: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : 0, p50: pct(0.5), p95: pct(0.95), max: lat[lat.length - 1] ?? 0 },
  };
}

/** Runs cases with a small worker pool; results keep the order of `cases`. */
export async function runCases(cases: EvalCase[], opts: RunOptions, concurrency = 1, onDone?: (r: CaseResult) => void): Promise<CaseResult[]> {
  const results = new Array<CaseResult>(cases.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= cases.length) return;
      results[i] = await runCase(cases[i]!, opts);
      onDone?.(results[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, cases.length)) }, worker));
  return results;
}
