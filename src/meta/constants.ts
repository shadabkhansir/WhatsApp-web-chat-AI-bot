// The only place the Graph API version lives. Bump deliberately and re-run the Meta stand-in tests.
// TODO(verify): confirm this is the version our Meta app is pinned to before going live.
export const GRAPH_VERSION = "v24.0";
export const GRAPH_HOST = "https://graph.facebook.com";
export const GRAPH_BASE_URL = `${GRAPH_HOST}/${GRAPH_VERSION}`;
export const DEFAULT_TIMEOUT_MS = 8000;

/** Account-level webhooks (account_update, template category) carry a WABA id and no phone_number_id.
 *  parseWebhook reports them under the key `waba:<wabaId>` in ParsedWebhook.phoneNumberId. */
export const WABA_KEY_PREFIX = "waba:";
