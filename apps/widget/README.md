# Chat widget

One script, no dependencies, rendered inside a Shadow DOM so the host page's CSS cannot leak in or out.

## Embed

```html
<script src="https://YOUR-API-ORIGIN/widget.js" data-key="WIDGET_KEY" async></script>
```

The API origin is taken from the script's `src`. Optional attributes:

| Attribute | Purpose |
| --- | --- |
| `data-title` | Panel heading (default "Chat with us") |
| `data-lang` | `en` or `ar` for the built-in labels (default: the page's `lang`) |
| `data-api` | Use a different API origin (local demos only) |
| `data-turnstile-key` | Turnstile site key, used when the server asks for a check and does not send one |
| `data-wa="0"` | Hide the "Continue on WhatsApp" button |
| `data-test="1"` | Test mode for the owner app's simulator: opens at once, separate storage, sends `test: true` |

The layout is right-to-left when the page is; each message sets its own direction from its text.

## Build

```
npm install
npm run build      # dist/widget.js, fails if over 30 KB
npm run typecheck
```

Open `demo.html` through a static server to try it with no backend (`?rtl=1` for Arabic).

## What it talks to

- `POST /widget/session {widgetKey, token?, turnstileToken?}` → `{token, expiresAt}`. Not called until the visitor sends a first message. A `403` whose error mentions `turnstile` makes the widget load Turnstile (only then), run the check and ask again. The stored token goes along so a returning visitor keeps their conversation.
- `POST /widget/message {visitorToken, clientMessageId, text, payloadId?}` → `{ok, token, expiresAt}`, retried three times with the same `clientMessageId`.
- `GET /widget/messages?token=&after=` → `{messages}` for history, and every 3 s while the socket is down.
- `GET /widget/ws?token=` once a conversation exists, for `{type:"message", message, content}` (buttons and list rows are read from `content`) and `{type:"typing"}`.
- `POST /widget/link {visitorToken}` → `{code, waUrl?}` for "Continue on WhatsApp". Only `wa.me` / `api.whatsapp.com` links are accepted.

Every JSON answer may carry a new `visitorToken` (or `token`); it replaces the stored one.

Messages typed while offline, or not yet sent at a reload, are kept in `localStorage` and sent when the connection is back. The launcher shows an unread count for replies that arrive while the panel is closed.

The server must allow cross-origin `GET` and `POST` with `content-type: application/json` from the customer's site.

## Not done yet

- Images and other attachments.
- Turnstile is rendered next to the launcher in the page (not inside the shadow root); a page with a strict CSP must allow `challenges.cloudflare.com`.
