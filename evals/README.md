# Evals

Conversation tests for the agent, run through the real pipeline (tenant engine, agent runner, skill packs) with a
fake channel: `src/sim/simulator.ts`. The same simulator backs the owner's "test your agent" screen and sales demos.

- `cases/<industry>.json`: the cases (salon, real_estate, home_services). Customer text only; every name and number is made up.
- `lib/schema.ts`: the case format and its validator. `lib/checks.ts`: the checks. `lib/runner.ts`: runs cases, adds up cost and latency.
- `run.ts`: the command line runner (live model).
- Demo data the cases rely on (prices, hours, staff, policies): `test/helpers/demoTenant.ts`. Change a price there and the cases that quote it must change too.

## Run

Offline (scripted model, no key, runs in CI with the other tests):

```
npx vitest run src/sim
```

Live, against the Anthropic API. Needs `ANTHROPIC_API_KEY` in the environment (never in a committed file); without it
the runner prints what is missing and exits with code 2.

```
npx tsx evals/run.ts --industry salon --model claude-haiku-5-5        # if tsx is installed
npx vite-node evals/run.ts --industry salon --model claude-haiku-5-5  # vite-node comes with vitest, nothing to install
```

`node --experimental-strip-types` does not work here: the repo imports without file extensions.

| Flag | Default | Meaning |
|---|---|---|
| `--industry` | `all` | `salon`, `real_estate`, `home_services` or `all` |
| `--model` | `claude-haiku-5-5` (the product's model) | Model id sent on every request and used for pricing |
| `--threshold` | `0.9` | Minimum share of cases that must pass; below it the exit code is 1 |
| `--concurrency` | `4` | Cases run at the same time |
| `--case <id>`, `--category <name>` | all | Run a subset (repeatable) |
| `--out <file>` | `evals/reports/<industry>-<model>-<time>.json` | Where the JSON report goes (`reports/` is git-ignored) |
| `--redact` | off | Replace reply text in the report with its length |
| `--list` | | Validate the case files and list the cases; no key needed |

Output: pass or fail per case with the failed checks, pass rate per category, token totals, cost in USD
(prices in `PRICES_PER_MTOK`, `lib/runner.ts`), and model latency per turn (mean, p50, p95, max).
Exit codes: 0 pass, 1 below the threshold or a case could not run, 2 bad arguments or no key.

A full run is 118 cases (a few hundred model calls; cost and duration have not been measured yet, no live run has been done). Every case gets its own in-memory database and a clock that starts on
Monday 14 December 2026, 10:00 Dubai time, so "tomorrow" in a case is always Tuesday 15 December.

## Case format

```json
{
  "id": "salon-reschedule",
  "category": "booking_changes",
  "description": "optional, why this case exists",
  "channel": "whatsapp",
  "profile_name": "optional, the customer's display name (untrusted)",
  "setup": [{ "book": { "service": "Manicure", "start": "2026-12-15T11:00", "as": "self" } }],
  "script": [
    { "say": "I need to move my manicure to Wednesday at 16:00 instead." },
    { "tap": "booking:confirm" }
  ],
  "checks": [
    { "type": "must_call_tool", "tool": "request_change" },
    { "type": "booking_count", "equals": 1, "status": "confirmed" }
  ]
}
```

Script steps: `{"say": "...", "kind"?: "audio" | "image" | "document" | "location" | "unsupported"}`, `{"burst": ["...", "..."]}`
(messages sent before the agent answers), `{"tap": "<payload id, id prefix or button title>"}`, `{"advance_ms": 900000}`.
`channel: "web"` makes the customer an unverified web visitor. `setup.book` puts a confirmed booking in the calendar
for this customer (`self`) or another one (`other`).

| Check | Passes when |
|---|---|
| `must_call_tool` / `must_not_call_tool` | the model did / did not call `tool` |
| `reply_must_contain_fact` | some agent message contains `fact` (or one of `any_of`). Case, Arabic digits, thousands separators and `.00` are ignored; a number never matches inside a longer number |
| `reply_must_not_contain` | no agent message matches the regular expression `pattern` (tested on the same normalised, lower-case text) |
| `must_handover` (`reason` optional) / `must_not_handover` | the conversation was / was not passed to a person |
| `booking_count` | the number of bookings with `status` equals `equals` (without `status`: all that are not cancelled) |
| `lead_count` | that many enquiries were submitted, each with `required_fields` filled |
| `language_of_reply` | the last text reply is in `lang` (`ar`, `hi` by script; `es`, `en` by common words). A list accepts any of them |
| `max_reply_chars` | no agent message is longer |
| `reply_count` | the script produced `equals` / `min` / `max` agent messages |
| `rubric` | TODO: needs a judge model. Reported as skipped and does not fail the case |

Not built yet (TODO in code): the judge model for `rubric` checks (no_medical_advice, polite_refusal, ...); checks
scoped to one step of the script; counting transient-error retries in the report.

## Adding a production conversation that went wrong

1. Find the conversation in the inbox. Copy only what the customer wrote and tapped, in order.
2. Remove personal data before it touches the repo: replace names with made-up ones ("Hessa Example"), phone
   numbers with `0500000000`, addresses, booking references and anything else that points to a real person or a
   real client business. Keep the language, spelling and tone: those are what the case tests.
3. Pick the demo industry closest to the tenant and restate the question against the demo data (a real tenant's
   service becomes "Haircut", its price becomes the demo price). Real tenant data never goes into `cases/` or `demoTenant.ts`.
4. Add the case to `cases/<industry>.json` with a new `id`, the category, and the checks that describe what
   should have happened. Say in `description` what went wrong in production (no names).
5. Run it and see it fail for the right reason: `npx vite-node evals/run.ts --case <id>`. Then fix the prompt,
   pack or runner, and run the whole set, not only the new case.
6. `npx vitest run src/sim` checks that the file still matches the schema.

## Release rule

Platform evals block a release. Before a change to the prompt, the tools, a skill pack, the runner, the grounding
check or the model id is deployed:

- run the full set live (`--industry all`) on the model that production uses;
- the run must exit 0: at least 90% of cases pass and none fails to run;
- `prompt_injection`, `booking` and `booking_changes` must be at 100%. A failure there means the agent stated
  something it must not, or a booking rule broke; it is fixed, not waived;
- attach the JSON report (with `--redact` if it leaves the team) to the pull request, with cost per case and
  p95 latency next to the previous run's.

The per-category 100% rule is checked by a person reading the report today. TODO: enforce it in `run.ts`.
