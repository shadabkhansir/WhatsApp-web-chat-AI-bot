// Public surface of src/setup: draft-only setup jobs. See NOTES.md for wiring.
export { SETUP_MODEL, SETUP_MAX_TOKENS, SETUP_TIMEOUT_MS, SetupInputError, buildSetupRequest, type SetupModelClient, type SetupUsage } from "./model";
export {
  draftItemsFromImage, draftItemsFromText, draftItemsFromUrl, enforceRules, MAX_DRAFT_ITEMS, MAX_SOURCE_CHARS, MAX_IMAGE_BYTES,
  type DraftItem, type DraftResult, type ImportOptions,
} from "./importPriceList";
export { assertUrlAllowed, fetchPageText, htmlToText, UrlGuardError, type SafeFetchOptions, type UrlGuardOptions } from "./urlGuard";
export { draftFaqs, faqToDraftItem, factsText, MAX_FAQ_DRAFTS, type FaqDraft, type FaqInput, type FaqResult } from "./draftFaqs";
export {
  applyApprovedDrafts, setupRoutes, setupMigration, setupMigrations, saveDraftBatch, loadDraftBatch, MAX_IMPORTS_PER_DAY,
  type ApplyResult, type SetupRouteDeps,
} from "./approve";
