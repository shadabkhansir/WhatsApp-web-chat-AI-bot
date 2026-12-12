# Privacy Policy (draft)

> **DRAFT. NOT LEGAL ADVICE. DO NOT PUBLISH.**
> This is a first draft written by a non-lawyer from the product's design documents (`docs/01-architecture.md` section 8, `docs/00-market-handover.md`). It must be reviewed and rewritten as needed by a qualified lawyer before it is published, linked from the website or shown to a customer.
>
> **Open questions for the lawyer**
> 1. **UAE PDPL and free-zone position.** [COMPANY LEGAL NAME] is licensed in a UAE free zone ([FREE ZONE / LICENCE NUMBER]). Does Federal Decree-Law 45 of 2021 (PDPL) apply, or a free-zone regime, and what follows for transfers of personal data out of the UAE (we have no UAE hosting region; processing happens on Cloudflare's network and at Anthropic in the United States)?
> 2. **GDPR and UK GDPR.** We will sell to businesses in the EU and UK from outside both. Do we need an Article 27 representative in the EU and in the UK? Which transfer tool applies to each sub-processor (SCCs, UK addendum, adequacy)? Is a DPO required?
> 3. **Health data.** We exclude health-care businesses and health data by contract. Is the exclusion worded strongly enough, what must we do if a customer's client volunteers health information in a chat, and what would be needed before clinics could be accepted (UAE health-data law, GDPR Article 9)?
> 4. **Merchant of record.** The billing provider is not chosen. If a merchant of record is used, it is the seller of record and handles tax; the payment, refund, tax and invoicing wording in the Terms must match that provider's required wording.
> 5. **Liability caps.** Are the cap (fees paid in the previous 12 months), the exclusions and the carve-outs enforceable under the chosen governing law and against consumers or small businesses in the EU, UK and UAE? What should the cap be for data-protection claims under the DPA?
>
> Placeholders in square brackets (company legal name, address, licence number, contact email, dates, governing law) are deliberately left blank. Do not guess them. `{{PRODUCT}}` is the product-name placeholder used across the site.

**Last updated:** [DATE]

## 1. Who we are

{{PRODUCT}} is provided by [COMPANY LEGAL NAME], [REGISTERED ADDRESS], licence number [LICENCE NUMBER] ("we", "us"). Contact for privacy matters: [PRIVACY CONTACT EMAIL].

## 2. Two different roles

{{PRODUCT}} is software that businesses use to answer their own customers on WhatsApp and on their websites, take bookings and capture enquiries.

- **When you are a customer of a business that uses {{PRODUCT}}** (you messaged a salon, an estate agent, a home-services company), that business decides why and how your data is used. It is the controller and we process the data on its behalf under a data processing agreement. Please contact that business first about your data; we will help it respond.
- **When you are a business owner, a member of staff with an account, or a visitor to our own website**, we are the controller of the data described in section 3.2.

## 3. What data is processed

### 3.1 On behalf of businesses (we act as processor)

- Contact identifiers: WhatsApp business-scoped user id, phone number when WhatsApp or the person shares it, profile name, a random visitor id for website chat.
- Conversation content: messages, button choices, images, documents and locations the person sends, and the replies.
- Booking and enquiry records: service, time, staff member, status, answers to the business's qualifying questions, custom fields the business sets up.
- Advertising referral: if a chat starts from a Click-to-WhatsApp ad, the ad reference Meta attaches to the first message.
- Opt-out records: a hashed marker that a person asked not to be messaged.
- Technical records: delivery status and Meta's pricing category for each message. Logs do not contain message text, phone numbers or access tokens.

**Health data is not accepted.** Businesses may not use {{PRODUCT}} for health care or to collect health information (see the Acceptable Use Policy). Please do not send medical details in a chat handled by {{PRODUCT}}.

### 3.2 For our own purposes (we act as controller)

- Account data of business owners and staff: name, email address, role, sign-in and audit records.
- Business profile: business name, country, WhatsApp Business Account and phone number ids, plan and usage counts.
- Billing data: handled by our billing provider ([BILLING PROVIDER]); we receive the subscription status and invoices, not full card numbers.
- Support communications.
- Our website: [STATE WHAT IS COLLECTED. The marketing site as built sets no cookies and loads no third-party scripts, fonts or trackers, apart from the chat widget on the demo page. Update this if analytics are added.]
- Demo chat: messages typed into the demo on our website, which may be reviewed to improve the product.

## 4. Why we use it and the legal basis

| Purpose | Data | Basis (GDPR terms; [LAWYER: map to PDPL]) |
|---|---|---|
| Provide the service to businesses | 3.1 | On the business's instructions, as its processor |
| Create and run accounts, bill, give support | 3.2 | Contract |
| Keep the service secure, prevent abuse, keep audit trails | 3.1 technical records, 3.2 | Legitimate interests |
| Meet legal and tax duties | 3.2 | Legal obligation |
| Product updates by email to account holders | Email | Legitimate interests, with opt-out [LAWYER: or consent] |

We do not sell personal data. We do not use customers' conversations for advertising. Conversations are sent to the AI model provider only to produce the reply in that conversation. [LAWYER/FOUNDER: confirm against Anthropic's terms that inputs are not used to train models, and state it.] A weekly quality review of agent replies uses only businesses that have opted in, or our own demo accounts.

## 5. Automated replies

Replies may be written by an AI model using the business's own approved information. The agent cannot confirm a booking, change or cancellation on its own: that happens only when the person presses a confirm button. A person can ask for a human at any time and the business's staff can take over any conversation. [LAWYER: is an AI disclosure to end customers required in any target market, and who must give it?]

## 6. Who receives the data

- The business you are talking to and its authorised staff.
- Our sub-processors, listed in [sub-processors.md](sub-processors.md): Cloudflare, Anthropic, Meta (WhatsApp), our billing provider and Resend.
- Authorities, where the law requires it.
- A buyer or successor, if the business is transferred, under the same commitments.

Our own staff cannot browse a business's conversations. Reading them requires a time-limited support grant that the business approves in the app, and each view is recorded.

## 7. Where data is processed

We state this plainly because it matters to some businesses:

- For businesses in the EU, the main data store and file storage are located in the EU.
- Message content is nevertheless also processed outside the EU: by the application runtime on Cloudflare's global network, and by Anthropic in the United States when a reply is generated. Email alerts are sent through Resend in the United States and do not contain message content.
- There is no hosting region in the UAE. Data relating to UAE businesses and their customers is processed outside the UAE.
- WhatsApp messages are carried by Meta under Meta's own terms.

Transfers rely on [TRANSFER MECHANISMS, e.g. standard contractual clauses; LAWYER to complete for EU, UK and UAE].

## 8. How long we keep it

- Business data: for as long as the business has an account. When an account is closed we delete the business's data store, stored files and exports, and its account records; backups age out within 30 days.
- A single customer's records are deleted when the business asks. A hashed opt-out marker is kept so that the person is not messaged again.
- A phone number linked to a contact and not used for 12 months is removed from that contact.
- Billing and tax records: [PERIOD REQUIRED BY LAW].
- AI provider: retention as set out in its terms with us [STATE PERIOD].

## 9. Your rights

Depending on where you live you may have the right to access, correct, delete, restrict or object to the use of your data, to receive a copy, and to withdraw consent. If you are a customer of a business using {{PRODUCT}}, send the request to that business; if you send it to us we will pass it on. For data we control, write to [PRIVACY CONTACT EMAIL]. You may complain to your data protection authority [LIST: UAE Data Office or free-zone authority; EU/UK authorities].

To stop WhatsApp messages from a business, reply STOP (or the equivalent word in your language).

## 10. Security

Each business's data is held in a separate store; access tokens for WhatsApp are encrypted with a per-business key; staff sessions can be revoked; our operator access uses two-factor authentication; logs exclude message content. No system is perfectly secure, and we will notify affected businesses of a personal data breach without undue delay [LAWYER: set periods].

## 11. Children

The service is for businesses. It is not directed at children. [LAWYER: age wording per market.]

## 12. Changes

We will post changes here and, for material changes, tell account holders by email at least [N] days before they take effect.

## 13. Contact and representatives

[COMPANY LEGAL NAME], [REGISTERED ADDRESS], [PRIVACY CONTACT EMAIL].
EU representative: [TO BE APPOINTED IF REQUIRED]. UK representative: [TO BE APPOINTED IF REQUIRED].
