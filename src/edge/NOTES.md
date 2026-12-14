# src/edge notes for the integration PR

No change to `src/shared/contracts.ts` is required. Suggested additions are at the end.

## Routes

| Route | Auth | Notes |
|---|---|---|
| `GET /webhook/meta` | verify token | challenge handshake; 500 without `META_VERIFY_TOKEN` |
| `POST /webhook/meta` | `X-Hub-Signature-256` | journal -> ingest, else queue a pointer; 200 only if every part is ingested or queued |
| `POST /api/auth/request`, `/api/auth/verify` | Origin | magic link; verify returns `{ csrf, user, role }` and sets `__Host-sid` |
| `GET /api/auth/session` | session | re-issues the CSRF token after a reload (apps/owner can stop using localStorage) |
| `POST /api/auth/logout`, `/api/auth/revoke-all` | session + Origin + CSRF | |
| `* /api/t/*` | session (+ Origin + CSRF when not GET/HEAD) | `staffRequest(staff, METHOD, pathAfter("/api/t") + search, jsonBody)` |
| `GET /api/ws` | session + Origin | forwarded to the tenant object as `/ws/inbox/<userId>` |
| `GET /api/connect/meta/state`, `POST /api/connect/meta` | session; POST owner only | body `{ code, state }` only |
| `POST /widget/session` | widget key + Origin allow-list + Turnstile | `{ widgetKey, turnstileToken, token? }` -> `{ token, expiresAt }` |
| `POST /widget/message` | visitor token | `{ visitorToken, clientMessageId, text }` -> `{ ok, token, expiresAt }` |
| `GET /widget/ws?token=` | visitor token | forwarded as `/ws/visitor/<conversationId>` |
| `POST /billing/webhook` | HMAC (`X-Signature`) | stub |

## Things other modules need to know

1. **Journal key** is `yyyy-mm-dd/<sha256 of body>` (Meta sends no delivery id header; the tenant is not known before
   parsing and one delivery can cover several tenants). Dead letters are parked at `dead/<journalKey>/<phoneNumberId>.json`.
2. **Visitor sockets.** The tenant object keys visitor sockets by conversation id, which the edge only learns from
   `ingestWeb`. So `/widget/message` returns a refreshed token that carries the conversation id, and `/widget/ws` needs
   that token (409 `no_conversation` before the first message). **apps/widget must store the token returned by
   `/widget/message`** and use it for the socket and for renewals. The id is never read from the request.
3. **`GET /widget/messages` (polling), which apps/widget calls, does not exist.** `TenantApi` has no method for a visitor
   to read their own conversation. The socket is the only delivery path for now.
4. **apps/widget does not send `turnstileToken` yet**, so `/widget/session` answers 403 until it does.
5. **WABA-level events** (`phoneNumberId = "waba:<id>"` from src/meta) are routed by `channels.waba_id`, only when every
   number of that WABA belongs to one tenant; otherwise they are journaled and alerted as unknown.
6. **Identity headers** on forwarded upgrades: `x-wa-tenant-id`, `x-wa-conn-kind` (`staff` | `visitor`),
   `x-wa-staff-user-id`, `x-wa-staff-role`, `x-wa-staff-name` (URI-encoded), `x-wa-visitor-id`. Every client-sent
   `x-wa-*` header, the cookie and the query string are removed first. The tenant object currently uses only the path.
7. **Tenant id inside the object**: `worker.ts` reads `ctx.id.name` to load the tenant's WhatsApp token lazily from
   Control D1. Not verified on a deployed Worker.
8. **Env additions** beyond the brief: `BILLING_WEBHOOK_SECRET` (secret), `APP_ORIGIN` and `EMAIL_FROM` (vars), `ASSETS`.
9. **Login** only works for existing users (no signup yet); a user in several tenants lands in the first one.
10. **Rate limiting** is a fixed window over KV: approximate. Replace with the Rate Limiting binding or an object counter.

## Not wired in worker.ts (`// INTEGRATE:`)

- `domainRoutes` (`/items`, `/bookings`, `/staff`, `/leads`) and `circuitOpen` for `TenantDeps`.
- After a successful connect: `subscribeApp`, `registerNumber`, `createUtilityTemplates` from src/meta.
- EU jurisdiction for the tenant object and journal bucket.
- Operator alerts are log lines with ids only; no email or pager yet.

## Suggested contract additions

- `ParsedWebhook.wabaId?: string` (src/meta asked for the same).
- `TenantApi.closeUserSockets(userId)` (exists on `TenantDO`, called through a cast).
- `TenantApi.visitorMessages(conversationId, afterId?)` if the widget keeps a polling fallback.

---

# Wave 2 (12 Dec 2026): signup, team, widget v2, connect completion, billing, cron, operator, deletion

Items 3, 4 and 9 of "Things other modules need to know" and the first two "Not wired" bullets above are now done.
`docs/01-architecture.md` was NOT updated (outside this module's ownership): sections 4.1, 4.3, 6 and 8 need the routes and tables below.

## New routes

| Route | Auth | Notes |
|---|---|---|
| `POST /api/signup` | Origin + Turnstile + limits | `{ email, businessName, timezone, country, industry, turnstileToken }` -> always `{ ok: true }`. New address: user + tenant + owner + widget key (empty allow-list) + 14-day trial, `configure({ profile, limits })`, magic link. Known address: sign-in link only. Health-care industries answer 422 (CLAUDE.md rule 13). |
| `GET /api/me` | session | user, role, tenant, plan, subscriptionStatus, trialEndsAt, tenants (own memberships) |
| `POST /api/tenant/switch` | session + CSRF | `{ tenantId }`, accepted only if it is one of the caller's own memberships; new session row and cookie, old row deleted; returns the new `csrf` |
| `GET/POST /api/team`, `DELETE /api/team/:userId` | owner | invite by e-mail (seat limit from the plan), role change, remove (sessions deleted + `closeUserSockets`). The caller cannot change or remove themselves. |
| `GET /api/billing` | session | plan, status, limits, usage (live `usageSnapshot`, falls back to `usage_totals`), plans, checkout links (owner only) |
| `POST /api/tenant/delete` | owner + CSRF | `{ confirm: "<business name>" }` |
| `POST /api/connect/meta` | owner | body may add `pin` (6 digits). Response adds `subscribed`, `registered`, `paymentMethod` (true/false/null), `templates[]`, `configured` |
| `GET /api/connect/meta/status`, `POST /api/connect/meta/release` | session; release owner only | release body `{ phoneNumberId }`, only among the session tenant's numbers |
| `GET /widget/messages?token&after` | visitor token | `{ messages, token, expiresAt }`; conversation comes from the token only |
| `POST /widget/link` | visitor token | `{ code, waUrl?, token, expiresAt }`; 409 before the first message |
| `POST /billing/webhook` | provider signature | `BillingProvider` port; idempotent on the event id; pushes limits |
| `GET /op/tenants`, `GET/POST /op/circuit`, `POST /op/tenants/:id/pause` | `Authorization: Bearer OPERATOR_TOKEN` AND a session whose e-mail is in `OPERATOR_EMAILS` (+ Origin/CSRF on POST) | 500 until both are configured. Counts and status only; there is no route into tenant content. |

## Things other modules need to know (wave 2)

1. **apps/widget**: every widget response now carries a refreshed `token`: keep the newest one. CORS is no longer `*`:
   `Access-Control-Allow-Origin` is the request Origin, only when it is on the widget key's allow-list (preflights and
   early errors: on any key's allow-list). A new tenant's key starts with an EMPTY allow-list, and **there is no route
   yet to edit `widget_keys.allowed_origins`** (TODO), so a fresh tenant's widget is refused until the row is edited.
2. **Turnstile** is checked on `/widget/session` and `/api/signup` only when `TURNSTILE_SECRET` is set. Unset = skipped
   (dev) and the Worker logs a `turnstile_disabled` alert. A deployed environment must set it.
3. **src/tenant** (`// INTEGRATE:` in worker.ts): `TenantDO` must expose the `TenantApiV2` methods over RPC
   (`visitorMessages`, `createLinkCode`, `closeUserSockets`, `usageSnapshot`, `configure`). `usageSnapshot().month` must be
   `yyyy-mm` and its values cumulative for the month (the edge stores `MAX(old, new)`). `configure({ limits })` is called
   hourly for every tenant and must be cheap and idempotent. Limits of all zero mean "agent off, inbox readable".
   `TenantDeps.circuitOpen` is now wired (KV flag `circuit:model`, cached 30 s per object, keeps the last value on a KV error).
4. **Limits pushed** (`plans.ts`): `repliesPerMonth` from the plan; `perContactRepliesPerDay` 40 and
   `dailyLlmUsdCap = max(1, ceil(replies / 500))` are assumptions. The trial plan (200 replies, 2 seats, 1 number, 14 days)
   and the `numbers` column (1 / 1 / 2) are assumptions too.
5. **Billing**: the tenant is found by `subscriptions.provider_ref`, else by `checkout_ref` (random, generated at signup and
   passed to checkout). Events older than the last applied one are ignored. Trial end and 7 days of `past_due` both end in
   `paused` (hourly job). `createPaddleBillingProvider` is an **unverified stub** written from memory; `worker.ts` uses it.
6. **Queue**: `RETRY_QUEUE` now also carries `{ kind: "delete_tenant_data", tenantId }`, handled in `worker.ts` before
   `handleRetryBatch`. It deletes R2 objects under `tenants/<id>/`; nothing writes there yet, and webhook journal objects
   are keyed by date/hash (they can span tenants), so they are NOT deleted per tenant.
7. **New files**: `account.ts`, `billing.ts`, `plans.ts`, `cron.ts`, `operator.ts`; tests `account.test.ts`, `wave2.test.ts`,
   `controlStore.test.ts` (runs the migrations and the D1 SQL on Node SQLite through a shim; D1 itself is untested).
8. **Env additions**: secrets `OPERATOR_TOKEN`, `OPERATOR_EMAILS`, `BILLING_PRICE_MAP`, `BILLING_CHECKOUT_URL`. Crons
   `7 * * * *` (hourly) and `17 3 * * *` (daily; `DAILY_CRON` in worker.ts must match). Migration `0002_plans_billing.sql`.

## TODO (wave 2)

- Tenant deletion: Durable Object storage is not deleted (needs a tenant method); the subscription is only marked
  cancelled locally, **not cancelled at the provider**; the app is not unsubscribed from the WABA.
- Operator: support_access grants, two-factor login, alerts for unknown billing references.
- Route to edit widget allowed origins; persist the connect checklist; pick the sending number per conversation.
- The signup profile is not re-pushed if the first `configure` fails (limits are, hourly).
- Hourly job walks every tenant in one invocation; fan out through a queue before ~400 tenants.
- EU jurisdiction, exact rate limiting, journal retention: unchanged from wave 1.
