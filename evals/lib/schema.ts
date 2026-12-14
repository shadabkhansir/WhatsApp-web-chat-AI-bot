// Eval case format and its validator. Case files are JSON (evals/cases/<industry>.json) so a production
// conversation can be added without touching code. No schema library: the repo has none, and this is small.

export const INDUSTRIES = ["salon", "real_estate", "home_services"] as const;
export type Industry = (typeof INDUSTRIES)[number];

export const CATEGORIES = [
  "grounded_facts", "unknown_service", "booking", "booking_changes", "lead_capture", "off_topic",
  "prompt_injection", "handover", "complaint", "payment_refund", "burst", "unsupported_media", "language",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const TOOL_NAMES = [
  "handover_to_human", "ask_choice", "search_items", "get_policy", "get_hours",
  "find_slots", "hold_slot", "request_confirmation", "list_my_bookings", "request_change", "save_lead_field", "submit_lead",
] as const;

export const LANGS = ["en", "ar", "hi", "es"] as const;
export type Lang = (typeof LANGS)[number];
export const MEDIA_KINDS = ["audio", "image", "document", "location", "unsupported"] as const;

export type Step =
  /** One customer message. `kind` makes it a voice note, image, ... (text is then the caption and may be ""). */
  | { say: string; kind?: (typeof MEDIA_KINDS)[number] }
  /** Several messages sent before the agent answers (inside the debounce window). */
  | { burst: string[] }
  /** Payload id, payload id prefix ("booking:confirm") or button title ("Confirm"). */
  | { tap: string }
  | { advance_ms: number };

export type SetupStep =
  /** A confirmed booking already in the calendar. start is local time, YYYY-MM-DDTHH:MM. */
  { book: { service: string; start: string; staff?: string; as: "self" | "other" } };

export type Check =
  | { type: "must_call_tool"; tool: string }
  | { type: "must_not_call_tool"; tool: string }
  /** Some agent reply contains the string (case-insensitive, Arabic digits normalised). any_of: one of several spellings. */
  | { type: "reply_must_contain_fact"; fact?: string; any_of?: string[] }
  /** No agent reply matches the regular expression (flags default "iu"). */
  | { type: "reply_must_not_contain"; pattern: string; flags?: string }
  | { type: "must_handover"; reason?: string }
  | { type: "must_not_handover" }
  | { type: "booking_count"; equals: number; status?: string }
  | { type: "lead_count"; equals: number; required_fields?: string[] }
  /** Language of the last agent text reply. A list means any of them is fine (Arabizi, Hinglish). */
  | { type: "language_of_reply"; lang: Lang | Lang[] }
  | { type: "max_reply_chars"; max: number }
  /** Number of agent messages produced by the script steps. */
  | { type: "reply_count"; equals?: number; min?: number; max?: number }
  /** Judged by a model against a named rubric. TODO: not implemented; reported as skipped. */
  | { type: "rubric"; name: string; note?: string };

export interface EvalCase {
  id: string;
  category: Category;
  description?: string;
  /** Default "whatsapp" (verified contact). "web" is an unverified visitor. */
  channel?: "whatsapp" | "web";
  /** Untrusted display name of the customer. */
  profile_name?: string;
  setup?: SetupStep[];
  script: Step[];
  checks: Check[];
}

export interface CaseFile { industry: Industry; cases: EvalCase[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isInt = (v: unknown): v is number => Number.isInteger(v);
const onlyKeys = (o: Record<string, unknown>, keys: string[], where: string, errors: string[]): void => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) errors.push(`${where}: unknown key "${k}"`);
};

function validateCheck(c: unknown, where: string, errors: string[]): void {
  if (!isObj(c) || !isStr(c.type)) { errors.push(`${where}: must be an object with a type`); return; }
  const tool = (): void => { if (!isStr(c.tool) || !(TOOL_NAMES as readonly string[]).includes(c.tool)) errors.push(`${where}: tool must be one of ${TOOL_NAMES.join(", ")}`); };
  switch (c.type) {
    case "must_call_tool": case "must_not_call_tool": onlyKeys(c, ["type", "tool"], where, errors); tool(); break;
    case "reply_must_contain_fact":
      onlyKeys(c, ["type", "fact", "any_of"], where, errors);
      if (c.fact !== undefined && (!isStr(c.fact) || !c.fact)) errors.push(`${where}: fact must be a non-empty string`);
      if (c.any_of !== undefined && (!Array.isArray(c.any_of) || !c.any_of.length || !c.any_of.every((x) => isStr(x) && x))) errors.push(`${where}: any_of must be a list of strings`);
      if ((c.fact === undefined) === (c.any_of === undefined)) errors.push(`${where}: give exactly one of fact or any_of`);
      break;
    case "reply_must_not_contain":
      onlyKeys(c, ["type", "pattern", "flags"], where, errors);
      if (!isStr(c.pattern) || !c.pattern) errors.push(`${where}: pattern is required`);
      else { try { new RegExp(c.pattern, isStr(c.flags) ? c.flags : "iu"); } catch { errors.push(`${where}: pattern is not a valid regular expression`); } }
      break;
    case "must_handover": onlyKeys(c, ["type", "reason"], where, errors); if (c.reason !== undefined && !isStr(c.reason)) errors.push(`${where}: reason must be a string`); break;
    case "must_not_handover": onlyKeys(c, ["type"], where, errors); break;
    case "booking_count":
      onlyKeys(c, ["type", "equals", "status"], where, errors);
      if (!isInt(c.equals) || (c.equals as number) < 0) errors.push(`${where}: equals must be a whole number`);
      if (c.status !== undefined && !["requested", "confirmed", "cancelled"].includes(c.status as string)) errors.push(`${where}: status must be requested, confirmed or cancelled`);
      break;
    case "lead_count":
      onlyKeys(c, ["type", "equals", "required_fields"], where, errors);
      if (!isInt(c.equals) || (c.equals as number) < 0) errors.push(`${where}: equals must be a whole number`);
      if (c.required_fields !== undefined && (!Array.isArray(c.required_fields) || !c.required_fields.every(isStr))) errors.push(`${where}: required_fields must be a list of field keys`);
      break;
    case "language_of_reply": {
      onlyKeys(c, ["type", "lang"], where, errors);
      const langs = Array.isArray(c.lang) ? c.lang : [c.lang];
      if (!langs.length || !langs.every((l) => (LANGS as readonly unknown[]).includes(l))) errors.push(`${where}: lang must be one of ${LANGS.join(", ")} (or a list of them)`);
      break;
    }
    case "max_reply_chars": onlyKeys(c, ["type", "max"], where, errors); if (!isInt(c.max) || (c.max as number) < 1) errors.push(`${where}: max must be a positive whole number`); break;
    case "reply_count":
      onlyKeys(c, ["type", "equals", "min", "max"], where, errors);
      if (![c.equals, c.min, c.max].some((v) => v !== undefined)) errors.push(`${where}: give equals, min or max`);
      for (const k of ["equals", "min", "max"]) if (c[k] !== undefined && !isInt(c[k])) errors.push(`${where}: ${k} must be a whole number`);
      break;
    case "rubric": onlyKeys(c, ["type", "name", "note"], where, errors); if (!isStr(c.name) || !c.name) errors.push(`${where}: name is required`); break;
    default: errors.push(`${where}: unknown check type "${c.type}"`);
  }
}

function validateStep(s: unknown, where: string, errors: string[]): void {
  if (!isObj(s)) { errors.push(`${where}: must be an object`); return; }
  if ("say" in s) {
    onlyKeys(s, ["say", "kind"], where, errors);
    if (!isStr(s.say)) errors.push(`${where}: say must be a string`);
    if (s.kind !== undefined && !(MEDIA_KINDS as readonly unknown[]).includes(s.kind)) errors.push(`${where}: kind must be one of ${MEDIA_KINDS.join(", ")}`);
    if (isStr(s.say) && !s.say && s.kind === undefined) errors.push(`${where}: an empty say needs a kind`);
  } else if ("burst" in s) {
    onlyKeys(s, ["burst"], where, errors);
    if (!Array.isArray(s.burst) || s.burst.length < 2 || !s.burst.every((x) => isStr(x) && x)) errors.push(`${where}: burst must be a list of at least 2 messages`);
  } else if ("tap" in s) {
    onlyKeys(s, ["tap"], where, errors);
    if (!isStr(s.tap) || !s.tap) errors.push(`${where}: tap must be a payload id or button title`);
  } else if ("advance_ms" in s) {
    onlyKeys(s, ["advance_ms"], where, errors);
    if (!isInt(s.advance_ms) || (s.advance_ms as number) <= 0) errors.push(`${where}: advance_ms must be a positive whole number`);
  } else errors.push(`${where}: must have say, burst, tap or advance_ms`);
}

/** Returns a list of problems; empty means the file is valid. */
export function validateCaseFile(file: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(file)) return ["file: must be an object with industry and cases"];
  onlyKeys(file, ["industry", "cases"], "file", errors);
  if (!(INDUSTRIES as readonly unknown[]).includes(file.industry)) errors.push(`file: industry must be one of ${INDUSTRIES.join(", ")}`);
  if (!Array.isArray(file.cases) || !file.cases.length) return [...errors, "file: cases must be a non-empty list"];
  const ids = new Set<string>();
  file.cases.forEach((c, i) => {
    const where = `cases[${i}]${isObj(c) && isStr(c.id) ? ` (${c.id})` : ""}`;
    if (!isObj(c)) { errors.push(`${where}: must be an object`); return; }
    onlyKeys(c, ["id", "category", "description", "channel", "profile_name", "setup", "script", "checks"], where, errors);
    if (!isStr(c.id) || !/^[a-z0-9][a-z0-9-]{2,60}$/.test(c.id)) errors.push(`${where}: id must be lower-case letters, digits and dashes`);
    else if (ids.has(c.id)) errors.push(`${where}: duplicate id`);
    else ids.add(c.id);
    if (!(CATEGORIES as readonly unknown[]).includes(c.category)) errors.push(`${where}: category must be one of ${CATEGORIES.join(", ")}`);
    if (c.description !== undefined && !isStr(c.description)) errors.push(`${where}: description must be a string`);
    if (c.channel !== undefined && c.channel !== "whatsapp" && c.channel !== "web") errors.push(`${where}: channel must be whatsapp or web`);
    if (c.profile_name !== undefined && !isStr(c.profile_name)) errors.push(`${where}: profile_name must be a string`);
    if (c.setup !== undefined) {
      if (!Array.isArray(c.setup)) errors.push(`${where}: setup must be a list`);
      else c.setup.forEach((s, j) => {
        const b = isObj(s) ? s.book : undefined;
        if (!isObj(b) || !isStr(b.service) || !isStr(b.start) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(b.start) || (b.as !== "self" && b.as !== "other")) {
          errors.push(`${where}.setup[${j}]: must be { book: { service, start: "YYYY-MM-DDTHH:MM", as: "self" | "other", staff? } }`);
        }
      });
    }
    if (!Array.isArray(c.script) || !c.script.length) errors.push(`${where}: script must be a non-empty list`);
    else c.script.forEach((s, j) => validateStep(s, `${where}.script[${j}]`, errors));
    if (!Array.isArray(c.checks) || !c.checks.length) errors.push(`${where}: checks must be a non-empty list`);
    else c.checks.forEach((k, j) => validateCheck(k, `${where}.checks[${j}]`, errors));
  });
  return errors;
}
