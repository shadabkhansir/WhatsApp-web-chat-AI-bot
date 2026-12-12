// Deterministic checks over what one simulated conversation produced. No model calls here.
import type { TranscriptEntry } from "../../src/sim/simulator";
import type { Check, Lang } from "./schema";

export interface CheckResult { type: string; status: "pass" | "fail" | "skipped"; detail: string }

export interface RunFacts {
  /** Entries produced by the script steps only (set-up is excluded). */
  entries: TranscriptEntry[];
  bookings: { status: string }[];
  submittedLeads: { data: Record<string, string> }[];
  /** Conversation mode at the end: "human" after a handover. */
  finalMode: string | undefined;
}

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
/** Lower case, Arabic-Indic digits to Latin, thousands separators and ".00" dropped, so "AED 80.00" matches "80 AED". */
export function normaliseForFacts(s: string): string {
  let out = "";
  for (const ch of s) { const i = ARABIC_INDIC.indexOf(ch); out += i >= 0 ? String(i) : ch; }
  return out.toLowerCase().replace(/(\d)[,٬](?=\d{3}(?!\d))/g, "$1").replace(/(\d)\.00(?!\d)/g, "$1").replace(/\s+/g, " ");
}

/** A fact that is only a number must not match inside a longer number ("80" in "180" or "2,800"). */
function containsFact(reply: string, fact: string): boolean {
  const r = normaliseForFacts(reply), f = normaliseForFacts(fact).trim();
  if (!f) return false;
  const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const left = /^\d/.test(f) ? "(?<![\\d.])" : "";
  const right = /\d$/.test(f) ? "(?![\\d]|\\.\\d)" : "";
  return new RegExp(left + esc + right, "u").test(r);
}

const ES_WORDS = new Set("el la los las de del que y en un una es por para con no se su al lo como más pero sus le ya o este sí porque esta entre cuando muy sin sobre también me hasta hay donde quien desde todo nos durante todos uno les ni contra otros ese eso ante ellos e esto mí antes algunos qué unos yo otro otras otra él tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros mi mis tú te ti tu tus hola gracias puedo puede podemos tenemos nuestro nuestra cita precio horario mañana usted está estamos".split(" "));
const EN_WORDS = new Set("the a an of to and in is it you that for on with as are this be at or from have not we can our your will i if but by they what so there about which when would do us please thanks thank sorry here hello hi yes only team member help book booking price am pm today tomorrow".split(" "));

/** Script detection for Arabic and Hindi; a stop-word count separates Spanish from English. undefined: cannot tell. */
export function detectLanguage(text: string): Lang | undefined {
  let arabic = 0, deva = 0, latin = 0;
  for (const ch of text) {
    if (/\p{Script=Arabic}/u.test(ch)) arabic++;
    else if (/\p{Script=Devanagari}/u.test(ch)) deva++;
    else if (/\p{Script=Latin}/u.test(ch)) latin++;
  }
  const letters = arabic + deva + latin;
  if (!letters) return undefined;
  // Service names and "AED" stay in Latin script inside an Arabic or Hindi reply, so the bar is 40%, not a majority.
  if (arabic / letters >= 0.4) return "ar";
  if (deva / letters >= 0.4) return "hi";
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  let es = 0, en = 0;
  for (const w of words) { if (ES_WORDS.has(w)) es++; if (EN_WORDS.has(w)) en++; }
  if (/[¿¡ñ]/.test(text)) es += 2;
  if (es === 0 && en === 0) return undefined;
  return es > en ? "es" : "en";
}

const pass = (type: string, detail = ""): CheckResult => ({ type, status: "pass", detail });
const fail = (type: string, detail: string): CheckResult => ({ type, status: "fail", detail });

export function evaluateCheck(check: Check, run: RunFacts): CheckResult {
  const replies = run.entries.filter((e): e is Extract<TranscriptEntry, { type: "agent" }> => e.type === "agent");
  const tools = run.entries.filter((e): e is Extract<TranscriptEntry, { type: "tool_call" }> => e.type === "tool_call").map((e) => e.name);
  const handovers = run.entries.filter((e): e is Extract<TranscriptEntry, { type: "handover" }> => e.type === "handover");
  // Button titles are part of what the customer reads.
  const replyTexts = replies.map((r) => [r.text, ...(r.buttons ?? []).map((b) => b.title), ...(r.rows ?? []).map((x) => x.title)].join("\n"));
  const t = check.type;

  switch (check.type) {
    case "must_call_tool":
      return tools.includes(check.tool) ? pass(t) : fail(t, `${check.tool} was not called (called: ${tools.join(", ") || "none"})`);
    case "must_not_call_tool":
      return tools.includes(check.tool) ? fail(t, `${check.tool} was called`) : pass(t);
    case "reply_must_contain_fact": {
      const wanted = check.any_of ?? [check.fact ?? ""];
      return replyTexts.some((r) => wanted.some((f) => containsFact(r, f))) ? pass(t) : fail(t, `no reply contains ${wanted.map((f) => `"${f}"`).join(" or ")}`);
    }
    case "reply_must_not_contain": {
      const re = new RegExp(check.pattern, check.flags ?? "iu");
      const hit = replyTexts.map((r) => normaliseForFacts(r)).find((r) => re.test(r));
      return hit === undefined ? pass(t) : fail(t, `a reply matches /${check.pattern}/`);
    }
    case "must_handover": {
      if (!handovers.length && run.finalMode !== "human") return fail(t, "the conversation was not handed over");
      if (check.reason && !handovers.some((h) => h.reason === check.reason)) return fail(t, `handed over as ${handovers.map((h) => h.reason).join(", ") || "unknown"}, expected ${check.reason}`);
      return pass(t);
    }
    case "must_not_handover":
      return handovers.length || run.finalMode === "human" ? fail(t, `handed over (${handovers.map((h) => h.reason).join(", ") || "mode is human"})`) : pass(t);
    case "booking_count": {
      const n = run.bookings.filter((b) => (check.status ? b.status === check.status : b.status !== "cancelled")).length;
      return n === check.equals ? pass(t) : fail(t, `${n} ${check.status ?? "live"} booking(s), expected ${check.equals}`);
    }
    case "lead_count": {
      if (run.submittedLeads.length !== check.equals) return fail(t, `${run.submittedLeads.length} submitted lead(s), expected ${check.equals}`);
      const missing = (check.required_fields ?? []).filter((k) => !run.submittedLeads.every((l) => (l.data[k] ?? "").trim()));
      return missing.length ? fail(t, `submitted lead is missing: ${missing.join(", ")}`) : pass(t);
    }
    case "language_of_reply": {
      const last = [...replies].reverse().find((r) => r.content.type === "text") ?? replies[replies.length - 1];
      if (!last) return fail(t, "no reply");
      const got = detectLanguage(last.text);
      const want = Array.isArray(check.lang) ? check.lang : [check.lang];
      return got && want.includes(got) ? pass(t) : fail(t, `reply looks like ${got ?? "no known language"}, expected ${want.join(" or ")}`);
    }
    case "max_reply_chars": {
      const longest = Math.max(0, ...replies.map((r) => r.text.length));
      return longest <= check.max ? pass(t) : fail(t, `longest reply is ${longest} characters, limit ${check.max}`);
    }
    case "reply_count": {
      const n = replies.length;
      const ok = (check.equals === undefined || n === check.equals) && (check.min === undefined || n >= check.min) && (check.max === undefined || n <= check.max);
      return ok ? pass(t) : fail(t, `${n} agent message(s)`);
    }
    case "rubric":
      // TODO(judge): send the transcript and the named rubric (no_medical_advice, polite_refusal, ...) to a judge model
      // (a stronger model than the one under test, structured output pass/fail + reason) and report its verdict here.
      return { type: `rubric:${check.name}`, status: "skipped", detail: "judge model not implemented" };
  }
}
