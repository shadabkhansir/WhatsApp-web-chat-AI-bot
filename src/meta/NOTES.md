# src/meta notes for the integration PR

No change to `src/shared/contracts.ts` is required. Things the other modules need to know:

1. **Account-level events have no phone number.** `account_update` and `template_category_update` webhooks carry only a WABA id.
   `parseWebhook` returns them with `phoneNumberId = "waba:<wabaId>"` (`WABA_KEY_PREFIX`). The edge must route those by WABA id.
   Suggested contract change: add `wabaId?: string` to `ParsedWebhook`.
2. **`listAccessibleNumbers(token, { appId, appSecret }, deps?)`** needs the app credentials, because `debug_token` is called with the app token.
3. **`hasPaymentMethod`** returns `boolean | null` (`null` = Meta did not tell us).
4. **`createUtilityTemplates`** returns one result per template and language and does not throw; check `ok`.
5. **`request_phone`** is sent as plain text for now. The customer's answer is not parsed into `phone` (a shared contact card is not proof).
6. `SendResult.message` is Meta's error text with long digit runs masked, capped at 200 characters.

## Unverified against a live Meta payload

- BSUID field names: inbound `from_user_id` / `user_id` / `contacts[].user_id`, echo `to_user_id`, outbound `recipient`.
- `user_changed_user_id` shape (read from `system` messages and a guessed `user_id_update` field).
- `REQUEST_CONTACT_INFO` payload; `primary_funding_id` as the payment signal; template "already exists" subcode 2388024.
- Whether `register` is needed, or rejected, for coexistence numbers.
- `GRAPH_VERSION` (`v24.0`) and the rate table in `pricing.ts`.
- Whether the Business app's auto-replies produce echoes at all.

No new dependencies.
