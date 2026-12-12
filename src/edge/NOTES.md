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
