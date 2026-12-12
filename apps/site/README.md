# Marketing site

Static marketing site for `{{PRODUCT}}` (the product has no name yet). Plain HTML, CSS and a little vanilla JavaScript. No framework, no dependencies, no external fonts, scripts or trackers.

## Build

```
node build.mjs            # writes dist/
node build.mjs --serve    # builds, then previews on http://127.0.0.1:4173/ (PORT=... to change)
node build.mjs --proof    # includes the proof placeholder blocks (see below)
node --test               # unit tests for the Meta fee calculation
```

Needs Node 20 or later. Nothing to install. `dist/` is not committed. Deploy `dist/` to any static host; internal links are relative, so it also works under a sub-path.

## Set the product name

Change `productName` in `site.config.json` (or set `PRODUCT_NAME=...` for one build). Every page, title, JSON-LD block and SVG takes the name from there through the `{{PRODUCT}}` token. Set `siteUrl` at the same time: canonical, hreflang, Open Graph and sitemap URLs use it. The build prints a warning while either is still a placeholder.

| Key in `site.config.json` | Meaning |
|---|---|
| `productName` | Replaces `{{PRODUCT}}` everywhere |
| `siteUrl` | Public origin, no trailing slash |
| `signupUrl` | When set, plan buttons read "Start 14-day trial" and link here; when empty they link to the demo |
| `widget.scriptUrl`, `widget.key` | The chat widget on the demo page (`https://API-ORIGIN/widget.js` and a widget key). Placeholders until a demo tenant exists |
| `showProof` | Same as `--proof` |

## Where things are

| Path | What |
|---|---|
| `content/en.mjs`, `content/ar.mjs` | All copy. Each page is a list of blocks |
| `templates/layout.html`, `templates/blocks/*.html` | One template per block type. `{{x}}` is escaped, `{{{x}}}` is raw HTML, `{{#x}}…{{/x}}` loops or tests |
| `data/meta-rates.json` | Meta rate table, copied from `src/meta/pricing.ts` (not imported) |
| `data/plans.json` | Plan prices and reply limits |
| `src/fee-calc.mjs` | The fee calculation. Inlined into `dist/assets/calculator.js` and imported by the test |
| `src/calculator-ui.js` | Form wiring for the calculator |
| `assets/` | Stylesheet, favicon, share-image source |

Pages: home, salons and barbers, real estate, home services, pricing (with calculator), comparison with Meta Business Agent, security and privacy, demo. Arabic (`/ar/`, right-to-left): home, pricing, salons. Arabic navigation links to English for the pages that have no Arabic version.

To add a page, add an entry to `pages` in a content file. To link to a page from copy, write `[[page:id]]`.

## Meta rate table

`data/meta-rates.json` must match `src/meta/pricing.ts`. At each quarterly check (1 January, 1 April, 1 July, 1 October) update both, plus `tableLabel` and `checkedLabel`, and run `node --test`. The calculator's assumptions are listed on the pricing page and at the top of `src/fee-calc.mjs`.

## Proof blocks

Blocks of type `proof` mark where case studies will go. They are left out of the build unless `--proof`, `SHOW_PROOF=1` or `showProof` is set, and then render with a "PLACEHOLDER. NOT FOR PUBLICATION." banner. Replace them with real numbers that the customer has approved in writing. Never publish a `--proof` build as it is.

## Must be reviewed before launch

1. **Product name and domain** in `site.config.json`.
2. **Arabic copy**: written without a native speaker. A native Gulf-Arabic speaker must review `content/ar.mjs`. Each Arabic page carries an HTML comment saying so; remove `reviewComment` once done.
3. **Claims that describe the planned product, not what runs today** (see `docs/TAKEOVER.md`). Check each against the shipped product and delete what is not true on launch day: 14-day trial, yearly plan with 2 months free, extra replies at about $1 per 100, the simulator, CSV upload, 24-hour reminders, monthly report and no-show count, bookings per ad, auto-resume after handover, WhatsApp alerts for leads, "continue on WhatsApp" from the website chat, EU data location, operator support grants and two-factor sign-in, English and Arabic help articles.
4. **Google Calendar sync** is listed under Pro as "planned, not available yet". The handover lists it as a Pro inclusion; the master plan builds it only after 5 paying customers.
5. **Comparison page**: every statement about Meta Business Agent comes from third-party summaries dated 12 December 2026. Test Meta's agent on a real UAE number and correct the table. Have a lawyer check comparative-advertising and trademark use.
6. **Meta rates**: a third-party copy of Meta's October 2026 rate card. Check against Meta's own rate card. The assumption that ad-started chats do not use the free 1,000 is ours and unverified.
7. **Security page**: the sub-processor table still says "Billing provider (to be named)". Resend's location is unconfirmed. It must agree with `docs/legal/` once a lawyer has reviewed those drafts. Add a security contact.
8. **Legal links**: the footer says terms and privacy policy will be linked before launch. Link the reviewed documents and remove that line.
9. **Demo page**: set the widget URL and key, load an invented salon into the demo tenant, and decide whether demo chats are stored (the page says they may be reviewed).
10. **Share image**: add `assets/og.png` (1200 x 630). `assets/og.svg` is only a starting point; most platforms do not show SVG previews.
11. **Prices and tax wording** once the billing provider is chosen.
