# Data Processing Agreement (draft)

> **DRAFT. NOT LEGAL ADVICE. DO NOT PUBLISH.**
> This is a first draft written by a non-lawyer from the product's design documents (`docs/01-architecture.md` section 8, `docs/00-market-handover.md`). It must be reviewed and rewritten as needed by a qualified lawyer before it is published, linked from the website or shown to a customer.
>
> **Open questions for the lawyer**
> 1. **UAE PDPL and free-zone position.** [COMPANY LEGAL NAME] is licensed in a UAE free zone ([FREE ZONE / LICENCE NUMBER]). Does Federal Decree-Law 45 of 2021 (PDPL) apply, or a free-zone regime, and what follows for transfers of personal data out of the UAE (we have no UAE hosting region; processing happens on Cloudflare's network and at Anthropic in the United States)?
> 2. **GDPR and UK GDPR.** We will sell to businesses in the EU and UK from outside both. Do we need an Article 27 representative in the EU and in the UK? Which transfer tool applies to each sub-processor (SCCs, UK addendum, adequacy)? Is a DPO required?
> 3. **Health data.** We exclude health-care businesses and health data by contract. Is the exclusion worded strongly enough, what must we do if a customer's client volunteers health information in a chat, and what would be needed before clinics could be accepted (UAE health-data law, GDPR Article 9)?
> 4. **Merchant of record.** The billing provider is not chosen. If a merchant of record is used, it is the seller of record and handles tax; the payment, refund, tax and invoicing wording in the Terms must match that provider's required wording.
> 5. **Liability caps.** Are the cap (fees paid in the previous 12 months), the exclusions and the carve-outs enforceable under the chosen governing law and against consumers or small businesses in the EU, UK and UAE? What should the cap be for data-protection claims under the DPA?
> 6. **Meta's role.** The Customer contracts with Meta for WhatsApp and pays Meta directly. Is Meta our sub-processor, the Customer's own processor, or an independent controller for WhatsApp messages? The list below includes Meta for transparency pending this answer.
> 7. **Anthropic terms.** Confirm the retention period, the no-training commitment and the transfer mechanism in the contract we actually sign, and whether a regional inference option exists for the model used.
> 8. **Audit clause and breach-notification period** that a solo-founder company can actually meet.
>
> Placeholders in square brackets (company legal name, address, licence number, contact email, dates, governing law) are deliberately left blank. Do not guess them. `{{PRODUCT}}` is the product-name placeholder used across the site.

**Version:** [DATE]

This agreement forms part of the Terms of Service between [COMPANY LEGAL NAME] ("Processor", "we") and the business holding the account ("Customer", "Controller"). It applies where we process personal data on the Customer's behalf.

## 1. Subject, duration, nature and purpose

- **Subject and purpose:** providing {{PRODUCT}}: receiving and sending the Customer's WhatsApp and website chat messages, generating replies with an AI model from the Customer's approved information, managing bookings and enquiries, sending booking confirmations and reminders, showing conversations and reports to the Customer's staff.
- **Duration:** the term of the subscription, plus the deletion period in section 10.
- **Data subjects:** the Customer's customers and prospects who contact it by WhatsApp or website chat; the Customer's staff.
- **Types of data:** WhatsApp business-scoped user id; phone number where shared; profile name; website visitor id; message content and media; booking and enquiry details; answers to the Customer's own questions and custom fields; ad referral data attached by Meta; opt-out markers; delivery and pricing status.
- **Special categories:** none intended. **Health data and other special-category data must not be processed through the service** (Acceptable Use Policy). If an individual volunteers such data in a chat, the Customer should delete it using the tools provided. [LAWYER: see open question 3.]

## 2. Instructions

We process personal data only on the Customer's documented instructions: this agreement, the Terms, and the Customer's configuration and use of the service. We will tell the Customer if we believe an instruction breaks the law. We do not sell the data, use it for advertising, or use it to train AI models. [CONFIRM AGAINST SUB-PROCESSOR TERMS.] We may use content-free operational data (counts, timings, error codes) to run and improve the service.

## 3. Confidentiality and our own access

People who can access the data are bound by confidentiality. Our operator console shows health information and counts only. Reading a Customer's conversations requires a time-limited support grant approved by the Customer in the app, and each view is logged. Quality review of agent replies uses only Customers who have opted in, or our own demo accounts.

## 4. Security measures

- A separate data store per Customer; the Customer is identified from the authenticated session or the Meta-verified WhatsApp channel, never from request input.
- WhatsApp access tokens encrypted with AES-GCM under a per-Customer key wrapped by a platform key; tokens are write-only and never logged.
- Encryption in transit; verified signatures on incoming webhooks.
- Staff roles (owner, agent, viewer), revocable sessions and an audit trail; two-factor authentication for our operator access.
- No message bodies, phone numbers or tokens in logs or alerts.
- Bot protection on the website chat, per-channel and per-contact limits, and a daily AI spending cap per Customer.
- Backups, which age out within 30 days.

We hold no external security certification at the date of this draft.

## 5. Sub-processors

The Customer gives general authorisation to use the sub-processors below. We will give at least [30] days' notice of a new or replacement sub-processor by [email / the sub-processors page]; the Customer may object on reasonable data-protection grounds and, if we cannot resolve the objection, may end the affected service with a pro-rata refund. We have contracts with each sub-processor imposing data-protection duties equivalent to these, and remain responsible for them.

| Sub-processor | What it does for us | Personal data it handles | Where it processes |
|---|---|---|---|
| **Cloudflare, Inc.** | Hosting and application runtime (Workers, Durable Objects), databases (D1), file storage (R2), key-value storage, queues, bot protection (Turnstile) | All service data: accounts, contacts, conversations, bookings, leads, media, backups | Cloudflare's global network. For customers in the EU, the per-customer data store and file storage are placed in Cloudflare's EU jurisdiction; requests are still handled by the application runtime on Cloudflare's network, which is not limited to the EU. There is no UAE region for the data store. |
| **Anthropic, PBC** | The AI model that drafts the agent's replies | The content of the conversation being answered and the business's own data (services, prices, hours, policies) needed for that reply | United States, unless a regional inference option is available and enabled for the model we use. [CONFIRM RETENTION PERIOD AND TERMS] |
| **Meta Platforms, Inc. and affiliates (WhatsApp Cloud API)** | Delivers WhatsApp messages between the business and its customers | WhatsApp identifiers, phone numbers where shared, message content, delivery and pricing status | Meta's infrastructure, worldwide. [LAWYER: Meta's role. The business has its own contract with Meta/WhatsApp and pays Meta directly; confirm whether Meta is our sub-processor, an independent controller, or the Customer's own processor.] |
| **[BILLING PROVIDER, to be chosen; possibly a merchant of record]** | Subscription payments, invoices, tax | The business owner's name, email, billing address and payment details. No end-customer conversations | [TO BE CONFIRMED] |
| **Resend (Plus Five Five, Inc.)** [CONFIRM LEGAL ENTITY] | Sends sign-in links and alert emails to the business's staff | Staff email addresses. Alert emails say that a conversation needs attention and contain a link, not message content | United States [CONFIRM] |

## 6. Where data is processed, and transfers

Stated honestly:

- For Customers in the EU, the per-Customer data store and file storage are located in the EU.
- Even for those Customers, message content also passes through our application runtime on Cloudflare's global network and is sent to Anthropic in the United States each time the agent generates a reply. Staff alert emails are sent via Resend in the United States and carry no message content. Internal queues carry pointers, not content.
- There is no UAE hosting region. Personal data of UAE Customers and their customers is processed outside the UAE.
- WhatsApp messages are transmitted by Meta worldwide.

Transfer mechanisms: [EU SCCs MODULE(S) / UK ADDENDUM / UAE PDPL MECHANISM, to be completed by the lawyer, with annexes].

## 7. Helping the Customer

Taking the nature of the processing into account, we will help the Customer respond to data-subject requests (the app provides export and deletion of a contact), carry out impact assessments, and consult authorities. If a data subject contacts us directly we will refer them to the Customer.

## 8. Personal data breach

We will notify the Customer without undue delay, and in any case within [72] hours, after becoming aware of a personal data breach affecting its data, with the information we have, and will provide updates and reasonable help.

## 9. Audits

We will make available the information needed to show compliance with this agreement. The Customer may audit once a year on [30] days' notice, at its own cost, during business hours and under confidentiality, or more often after a breach or where an authority requires it. [LAWYER: see open question 8.]

## 10. Return and deletion

On termination, and after the export period in the Terms, we delete the Customer's data store, its stored files (message journal, media, exports), its account and routing records and pending queue entries. Backups age out within 30 days. Data held by the AI provider is deleted according to its retention terms [PERIOD]. When a single contact is deleted at the Customer's request, their records are removed, but a hashed opt-out marker is kept so that the person is not messaged again.

## 11. The Customer's responsibilities

The Customer is responsible for the lawfulness of the processing, including a lawful basis, its privacy notice, any required consent or opt-in for WhatsApp messages, the accuracy of the information it gives the agent, and not submitting prohibited data.

## 12. Liability and order of precedence

Liability under this agreement is subject to the limits in the Terms [LAWYER: see open question 5]. If this agreement conflicts with the Terms, this agreement prevails on data protection. If it conflicts with standard contractual clauses that apply, the clauses prevail.

**Processor:** [COMPANY LEGAL NAME], [REGISTERED ADDRESS], licence number [LICENCE NUMBER], [PRIVACY CONTACT EMAIL].
