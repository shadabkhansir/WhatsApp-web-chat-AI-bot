# Workers runtime tests

These tests run the tenant Durable Object (`src/tenant/tenantDo.ts`, `src/tenant/doDb.ts`) inside **workerd**, Cloudflare's
local runtime, through real Durable Object stubs. The Node tests (`npm test`) cover the engine's logic with a Node SQLite
adapter; these cover what Node cannot: the real SQLite storage API, alarms, RPC serialisation and hibernating WebSockets.

## Run

```
npm run test:workers   # only these (about 3 seconds)
npm test               # Node tests only; never picks these up
npm run ci             # typecheck + Node tests + workers tests
```

No Cloudflare account, secret or network is needed. Files here end in `.spec.ts` so the Node config
(`vitest.config.ts`, `*.test.ts`) ignores them; the workers config is `vitest.workers.config.ts` with `wrangler.test.jsonc`.

## How it is wired

- `entry.ts` is the test Worker. It exports the real `TenantDO`, configured through `configureTenantDO` with a scripted
  agent (replies `echo[...]: <text>`, throws on "please fail", hands over on "human please") and a fake WhatsApp sender
  that returns `wamid.FAKEn`. No skill packs.
- Storage is shared across a test file (`isolatedStorage: false`, because per-test isolation does not work with alarms
  and open WebSockets). Every test therefore uses its own tenant name from `tenantName()`.
- `runDueAlarm()` makes pending turns due and fires the alarm with the pool's `runDurableObjectAlarm`. One test instead
  waits for the real alarm to fire by itself.
- Package: `@cloudflare/vitest-pool-workers` 0.12.21, the last line that supports Vitest 3. It bundles workerd from
  March 2026, so `wrangler.test.jsonc` uses compatibility date 2026-03-01 while production uses 2026-12-01.
  Moving to Vitest 4 and `@cloudflare/vitest-plugin` removes that gap (and adds `evictDurableObject`).

## What is covered

| Area | Proved in workerd |
|---|---|
| Migrations | Run on first use; a rebuilt engine over the same storage applies nothing twice and keeps the data |
| Ingest | `ingestWeb` and `ingestWhatsApp` over RPC; a duplicate (also two concurrent calls) stores one message |
| Alarms | Ingest arms the alarm; the alarm runs the turn and sends one reply; a second run sends nothing; an agent failure is contained and the alarm is re-armed; the real alarm fires on its own |
| Db adapter | Binding of `undefined`, booleans, `null`, bigint; unsupported types rejected; `RETURNING` rows; rollback; nested transactions (inner rollback only, and outer rollback undoing finished inner work); async callbacks refused; raw `BEGIN`/`SAVEPOINT` unavailable |
| Identity | `ctx.id.name` in an RPC call and inside `alarm()`; `init(tenantId)` persistence, idempotency and refusal to rebind |
| Staff API | `staffRequest` round trip over RPC with plain JSON results: list, read, reply, mode, settings, usage, 403 and 404 |
| TenantApiV2 | `configure`, `visitorMessages`, `createLinkCode`, `usageSnapshot` delegate to the engine over RPC |
| WebSockets | Upgrade for inbox and visitor sockets; staff events reach inbox sockets only; the reply reaches the visitor of that conversation only; ping/pong; `closeUserSockets` closes only that user's sockets |
| Isolation | Two tenants' objects share no rows, settings, conversation ids or socket events, even with identical external ids |

## Tenant id inside the object

- On the current runtime (workerd 1.20261208, checked with `wrangler dev`), `ctx.id.name` is the tenant id in RPC calls
  and inside `alarm()`.
- On the workerd bundled with this test pool (March 2026) it is `undefined` in both. Cloudflare's docs also list cases
  where it stays undefined in production: access through `idFromString()`, and alarms created before 15 March 2026.
- So `TenantDO` does not depend on it alone. It persists the tenant id in its own storage (table `do_meta`) the first
  time it is known, and the deps factory receives it as `tenantId` (prefer that over reading `ctx.id.name`).
  `init(tenantId)` is the RPC the edge can call before first use with the id it used for `idFromName`; it is
  idempotent and refuses a different id. If the engine was built before the id was known, it is rebuilt on next use.

## What still needs a real deploy

- The edge Worker (`src/edge/worker.ts`) with its real bindings: Control D1, KV, R2, the retry queue, and the
  WebSocket upgrade forwarded from the edge to the object.
- WebSocket hibernation itself: the object being evicted with sockets open and woken by a push. This pool version has no
  eviction helper, so sockets are tested on a live object only.
- Recovery after a real eviction or deploy (the test rebuilds the engine in place, not the whole object).
- Alarm retries and back-off when `alarm()` throws, and behaviour under production CPU and wall-time limits.
- `ctx.id.name` on Cloudflare's network for this account, including jurisdiction-restricted namespaces.
- The real agent runner (Anthropic) and the real WhatsApp sender (Meta), with secrets.
- Behaviour on compatibility date 2026-12-01 (tests run on 2026-03-01).
