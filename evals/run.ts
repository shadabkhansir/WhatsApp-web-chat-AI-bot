// Eval runner. Live runs call the Anthropic API through the product's own client (src/agent anthropicModelClient).
//
//   npx tsx evals/run.ts --industry salon --model claude-haiku-5-5        (if tsx is installed)
//   npx vite-node evals/run.ts --industry salon --model claude-haiku-5-5  (vite-node ships with vitest, already installed)
//
// Plain `node --experimental-strip-types` does not work: the repo uses extensionless imports (bundler resolution).
// See evals/README.md for every flag.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { anthropicModelClient, MODEL } from "../src/agent";
import { runCases, summarise, type CaseResult } from "./lib/runner";
import { loadCaseFile } from "./lib/cases";
import { INDUSTRIES, type EvalCase, type Industry } from "./lib/schema";

const here = path.dirname(fileURLToPath(import.meta.url));

interface Args {
  industries: Industry[]; model: string; threshold: number; concurrency: number;
  caseIds: string[]; categories: string[]; out?: string; list: boolean; redact: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { industries: [...INDUSTRIES], model: MODEL, threshold: 0.9, concurrency: 4, caseIds: [], categories: [], list: false, redact: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    const value = (): string => { const v = argv[++i]; if (v === undefined) throw new Error(`${flag} needs a value`); return v; };
    switch (flag) {
      case "--industry": {
        const v = value();
        if (v !== "all") {
          if (!(INDUSTRIES as readonly string[]).includes(v)) throw new Error(`--industry must be one of ${INDUSTRIES.join(", ")} or all`);
          a.industries = [v as Industry];
        }
        break;
      }
      case "--model": a.model = value(); break;
      case "--threshold": a.threshold = Number(value()); if (!(a.threshold >= 0 && a.threshold <= 1)) throw new Error("--threshold must be between 0 and 1"); break;
      case "--concurrency": a.concurrency = Math.max(1, Math.floor(Number(value())) || 1); break;
      case "--case": a.caseIds.push(value()); break;
      case "--category": a.categories.push(value()); break;
      case "--out": a.out = value(); break;
      case "--list": a.list = true; break;
      case "--redact": a.redact = true; break;
      case "--help": case "-h":
        console.log("Usage: evals/run.ts [--industry salon|real_estate|home_services|all] [--model id] [--threshold 0.9] [--concurrency 4]\n" +
          "                    [--case id]... [--category name]... [--out report.json] [--redact] [--list]");
        process.exit(0);
      // eslint-disable-next-line no-fallthrough
      default: throw new Error(`Unknown flag ${flag}. Try --help.`);
    }
  }
  return a;
}

const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;

async function main(): Promise<number> {
  let args: Args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error((e as Error).message); return 2; }

  const sets: { industry: Industry; cases: EvalCase[] }[] = [];
  try {
    for (const industry of args.industries) {
      const cases = loadCaseFile(industry).cases.filter((c) =>
        (!args.caseIds.length || args.caseIds.includes(c.id)) && (!args.categories.length || args.categories.includes(c.category)));
      if (cases.length) sets.push({ industry, cases });
    }
  } catch (e) { console.error((e as Error).message); return 2; }
  const total = sets.reduce((n, s) => n + s.cases.length, 0);
  if (!total) { console.error("No cases match."); return 2; }

  if (args.list) {
    for (const s of sets) for (const c of s.cases) console.log(`${s.industry}\t${c.category}\t${c.id}`);
    console.log(`${total} cases`);
    return 0;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error(
      "ANTHROPIC_API_KEY is not set, so the live eval cannot run.\n" +
      "Set it in your shell (never in a committed file) and run again, e.g.\n" +
      "  ANTHROPIC_API_KEY=... npx vite-node evals/run.ts --industry salon\n" +
      "To check the case files without a key: --list. The offline test is `npx vitest run src/sim`.");
    return 2;
  }

  // Longer timeout and one more retry than production: an eval should measure the agent, not a slow minute at the API.
  const model = anthropicModelClient(apiKey, { timeoutMs: 30_000, maxRetries: 2 });
  console.log(`Running ${total} cases on ${args.model} (concurrency ${args.concurrency})`);
  const results: CaseResult[] = [];
  for (const s of sets) {
    results.push(...(await runCases(s.cases, { industry: s.industry, model, modelId: args.model }, args.concurrency, (r) => {
      const failed = r.checks.filter((k) => k.status === "fail").map((k) => `${k.type}: ${k.detail}`);
      console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.industry}/${r.id}${r.error ? `  [error: ${r.error}]` : ""}${failed.length ? `\n      ${failed.join("\n      ")}` : ""}`);
    })));
  }

  const summary = summarise(results);
  console.log("\nPass rate by category");
  for (const [cat, v] of Object.entries(summary.byCategory).sort()) console.log(`  ${cat.padEnd(20)} ${String(v.passed).padStart(3)}/${String(v.total).padEnd(3)} ${pct(v.passRate)}`);
  console.log(`\nOverall ${summary.passed}/${summary.total} (${pct(summary.passRate)}), threshold ${pct(args.threshold)}`);
  if (summary.errors) console.log(`Cases that could not run: ${summary.errors}`);
  if (summary.skippedChecks) console.log(`Checks skipped (rubric checks need a judge model, not built yet): ${summary.skippedChecks}`);
  const u = summary.usage;
  console.log(`Tokens: ${u.inputTokens} in, ${u.outputTokens} out, ${u.cacheReadTokens} cache read, ${u.cacheWriteTokens} cache write, ${u.modelCalls} model calls`);
  console.log(summary.costUsd === null ? `Cost: no price on file for ${args.model} (add it to PRICES_PER_MTOK)` : `Cost: $${summary.costUsd.toFixed(4)} (${`$${(summary.costUsd / summary.total).toFixed(5)}`} per case)`);
  const l = summary.latencyMs;
  console.log(`Latency per turn (model time): mean ${l.mean} ms, p50 ${l.p50} ms, p95 ${l.p95} ms, max ${l.max} ms over ${l.turns} turns`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = args.out ?? path.join(here, "reports", `${args.industries.length === 1 ? args.industries[0] : "all"}-${args.model}-${stamp}.json`);
  mkdirSync(path.dirname(out), { recursive: true });
  // --redact drops reply text, for a report that is attached to a ticket or leaves the machine.
  const cases = args.redact ? results.map((r) => ({ ...r, turns: r.turns.map((t) => ({ ...t, replies: t.replies.map((x) => `[${x.length} chars]`) })) })) : results;
  writeFileSync(out, JSON.stringify({ ranAt: new Date().toISOString(), model: args.model, threshold: args.threshold, summary, cases }, null, 2));
  console.log(`Report: ${out}`);

  return summary.passRate >= args.threshold && summary.errors === 0 ? 0 : 1;
}

// tsx and node put this file at argv[1]; vite-node removes it from argv. Either way the flags start at argv[2].
main().then((code) => process.exit(code), (e) => { console.error(e instanceof Error ? e.name : "error"); process.exit(1); });
