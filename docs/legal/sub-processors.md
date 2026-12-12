# Sub-processors (draft)

> **DRAFT. NOT LEGAL ADVICE. DO NOT PUBLISH.**
> This is a first draft written by a non-lawyer from the product's design documents (`docs/01-architecture.md` section 8, `docs/00-market-handover.md`). It must be reviewed and rewritten as needed by a qualified lawyer before it is published, linked from the website or shown to a customer.
>
> **Open questions for the lawyer**
> 1. **UAE PDPL and free-zone position.** [COMPANY LEGAL NAME] is licensed in a UAE free zone ([FREE ZONE / LICENCE NUMBER]). Does Federal Decree-Law 45 of 2021 (PDPL) apply, or a free-zone regime, and what follows for transfers of personal data out of the UAE (we have no UAE hosting region; processing happens on Cloudflare's network and at Anthropic in the United States)?
> 2. **GDPR and UK GDPR.** We will sell to businesses in the EU and UK from outside both. Do we need an Article 27 representative in the EU and in the UK? Which transfer tool applies to each sub-processor (SCCs, UK addendum, adequacy)? Is a DPO required?
> 3. **Health data.** We exclude health-care businesses and health data by contract. Is the exclusion worded strongly enough, what must we do if a customer's client volunteers health information in a chat, and what would be needed before clinics could be accepted (UAE health-data law, GDPR Article 9)?
> 4. **Merchant of record.** The billing provider is not chosen. If a merchant of record is used, it is the seller of record and handles tax; the payment, refund, tax and invoicing wording in the Terms must match that provider's required wording.
> 5. **Liability caps.** Are the cap (fees paid in the previous 12 months), the exclusions and the carve-outs enforceable under the chosen governing law and against consumers or small businesses in the EU, UK and UAE? What should the cap be for data-protection claims under the DPA?
> 6. **Meta's role** (sub-processor, independent controller or the customer's own processor) and whether it belongs on this list.
> 7. **Legal entity names and processing locations** of each provider must be checked against the contracts actually signed.
>
> Placeholders in square brackets (company legal name, address, licence number, contact email, dates, governing law) are deliberately left blank. Do not guess them. `{{PRODUCT}}` is the product-name placeholder used across the site.

**Last updated:** [DATE]

[COMPANY LEGAL NAME] uses the companies below to provide {{PRODUCT}}. Each handles personal data only as needed for the purpose shown.

| Sub-processor | What it does for us | Personal data it handles | Where it processes |
|---|---|---|---|
| **Cloudflare, Inc.** | Hosting and application runtime (Workers, Durable Objects), databases (D1), file storage (R2), key-value storage, queues, bot protection (Turnstile) | All service data: accounts, contacts, conversations, bookings, leads, media, backups | Cloudflare's global network. For customers in the EU, the per-customer data store and file storage are placed in Cloudflare's EU jurisdiction; requests are still handled by the application runtime on Cloudflare's network, which is not limited to the EU. There is no UAE region for the data store. |
| **Anthropic, PBC** | The AI model that drafts the agent's replies | The content of the conversation being answered and the business's own data (services, prices, hours, policies) needed for that reply | United States, unless a regional inference option is available and enabled for the model we use. [CONFIRM RETENTION PERIOD AND TERMS] |
| **Meta Platforms, Inc. and affiliates (WhatsApp Cloud API)** | Delivers WhatsApp messages between the business and its customers | WhatsApp identifiers, phone numbers where shared, message content, delivery and pricing status | Meta's infrastructure, worldwide. [LAWYER: Meta's role. The business has its own contract with Meta/WhatsApp and pays Meta directly; confirm whether Meta is our sub-processor, an independent controller, or the Customer's own processor.] |
| **[BILLING PROVIDER, to be chosen; possibly a merchant of record]** | Subscription payments, invoices, tax | The business owner's name, email, billing address and payment details. No end-customer conversations | [TO BE CONFIRMED] |
| **Resend (Plus Five Five, Inc.)** [CONFIRM LEGAL ENTITY] | Sends sign-in links and alert emails to the business's staff | Staff email addresses. Alert emails say that a conversation needs attention and contain a link, not message content | United States [CONFIRM] |

## Data locations in short

- EU customers: data store and file storage in the EU. Message content is still processed on Cloudflare's global network and by Anthropic in the United States when a reply is generated.
- UAE customers: there is no UAE hosting region; data is processed outside the UAE.
- Internal queues hold pointers to messages, not their content. Alert emails hold no message content.

## Changes

We will update this page and notify account owners at least [30] days before adding or replacing a sub-processor, as set out in the [Data Processing Agreement](data-processing-agreement.md). Questions: [PRIVACY CONTACT EMAIL].
