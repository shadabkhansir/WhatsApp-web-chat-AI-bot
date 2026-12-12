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

The layout is right-to-left when the page is; each message sets its own direction from its text.

## Build

```
npm install
npm run build      # dist/widget.js, fails if over 30 KB
npm run typecheck
```

Open `demo.html` through a static server to try it with no backend (`?rtl=1` for Arabic).

## What it talks to

- `POST /widget/session {widgetKey}` → `{visitorToken}` (kept in `localStorage`)
- `POST /widget/message {visitorToken, clientMessageId, text | payloadId}` → 202, retried three times with the same `clientMessageId`
- `GET /widget/ws?token=` for `{type:"message"}`, `{type:"typing"}` and `{type:"wa_link", url}`
- `GET /widget/messages?token=&after=` for history, and every 3 s when the socket has failed three times in a row

The server must allow cross-origin `POST` with `content-type: application/json` from the customer's site.

## Not done yet

- Turnstile challenge (`turnstileToken` is never sent; see the TODO in `ensureSession`).
- Images and other attachments.
