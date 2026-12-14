// Grounding check (architecture 5.4): every money amount, clock time and explicit date in a draft
// reply must appear in this turn's tool facts or in the tenant's system context.
// Deliberately not checked: weekday names, relative days ("tomorrow"), durations, percentages.

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EASTERN_ARABIC = "۰۱۲۳۴۵۶۷۸۹";

/** Latin digits and separators, lower case. Keeps string length so indexes still point into the original. */
export function normaliseDigits(s: string): string {
  let out = "";
  for (const ch of s) {
    const a = ARABIC_INDIC.indexOf(ch);
    const e = EASTERN_ARABIC.indexOf(ch);
    if (a >= 0) out += String(a);
    else if (e >= 0) out += String(e);
    else if (ch === "٫") out += ".";
    else if (ch === "٬") out += ",";
    else out += ch;
  }
  return out.toLowerCase();
}

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6,
  july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10,
  november: 11, nov: 11, december: 12, dec: 12,
  "يناير": 1, "فبراير": 2, "مارس": 3, "أبريل": 4, "ابريل": 4, "مايو": 5, "يونيو": 6, "يوليو": 7,
  "أغسطس": 8, "اغسطس": 8, "سبتمبر": 9, "أكتوبر": 10, "اكتوبر": 10, "نوفمبر": 11, "ديسمبر": 12,
};
const MONTH_ALT = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");
// Letters of any script must not touch the match (so "mar" inside "market" is not a month).
const NL = "(?<![\\p{L}\\p{N}])";
const NR = "(?![\\p{L}\\p{N}])";

const DATE_PATTERNS: RegExp[] = [
  /(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/gu, // ISO
  /(?<![\d/.])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d/])/gu, // 15/12 or 15/12/2026
  new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})${NR}(?:,?\\s+\\d{4})?`, "gu"),
  new RegExp(`${NL}(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d|:)(?:,?\\s+\\d{4})?`, "gu"),
];

const MERIDIEM = "(a\\.?m\\.?|p\\.?m\\.?|ص|م|صباحا|صباحًا|مساء|مساءً)";
const TIME_COLON = new RegExp(`(?<![\\d:.])(\\d{1,2})[:.](\\d{2})(?![\\d:])(?:\\s*${MERIDIEM}${NR})?`, "gu");
const TIME_BARE = new RegExp(`(?<![\\d:.,])(\\d{1,2})\\s*${MERIDIEM}${NR}`, "gu");

const CURRENCY_WORD = "(?:aed|sar|usd|dhs?|dirhams?|riyals?|dollars?|درهم|دراهم|ريالات|ريال)";
const CURRENCY_SIGN = "[$£€]";
const AMOUNT = "(\\d[\\d,]*(?:\\.\\d+)?)";
const MONEY_AFTER = new RegExp(`${AMOUNT}\\s*(?:${CURRENCY_WORD}${NR}|${CURRENCY_SIGN})`, "gu");
const MONEY_BEFORE = new RegExp(`(?:${NL}${CURRENCY_WORD}|${CURRENCY_SIGN})\\s*${AMOUNT}`, "gu");
const NUMBER = /\d[\d,]*(?:\.\d+)?/gu;

interface TimeValue { minutes: number; explicit: boolean; raw: string }
interface Extracted {
  /** Each date as its possible "M-D" readings (15/12 is unambiguous, 3/4 has two). */
  dates: { keys: string[]; raw: string }[];
  times: TimeValue[];
  money: { value: string; raw: string }[];
  /** Every plain number left after dates and times are removed. */
  numbers: Set<string>;
}

const numKey = (s: string): string => String(parseFloat(s.replace(/,/g, "")));
const blank = (s: string, start: number, len: number): string => s.slice(0, start) + " ".repeat(len) + s.slice(start + len);

function extract(original: string): Extracted {
  let text = normaliseDigits(original);
  const out: Extracted = { dates: [], times: [], money: [], numbers: new Set() };
  const rawAt = (i: number, len: number): string => original.slice(i, i + len).trim();

  DATE_PATTERNS.forEach((re, idx) => {
    for (const m of [...text.matchAll(re)]) {
      const keys: string[] = [];
      const add = (mo: number, d: number): void => {
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) keys.push(`${mo}-${d}`);
      };
      if (idx === 0) add(Number(m[2]), Number(m[3]));
      else if (idx === 1) { add(Number(m[2]), Number(m[1])); add(Number(m[1]), Number(m[2])); }
      else if (idx === 2) add(MONTHS[m[2] ?? ""] ?? 0, Number(m[1]));
      else add(MONTHS[m[1] ?? ""] ?? 0, Number(m[2]));
      if (keys.length === 0) continue;
      out.dates.push({ keys, raw: rawAt(m.index, m[0].length) });
      text = blank(text, m.index, m[0].length);
    }
  });

  const addTime = (m: RegExpMatchArray, h: number, min: number, mer: string | undefined): void => {
    if (h > 24 || min > 59) return;
    let explicit = h >= 13 || h === 0;
    if (mer) {
      const pm = mer.startsWith("p") || mer.startsWith("م");
      if (h <= 12) { h = (h % 12) + (pm ? 12 : 0); explicit = true; }
    }
    const i = m.index ?? 0;
    out.times.push({ minutes: (h % 24) * 60 + min, explicit, raw: rawAt(i, m[0].length) });
    text = blank(text, i, m[0].length);
  };
  for (const m of [...text.matchAll(TIME_COLON)]) {
    // "9.50" with no am/pm is a number, not a time.
    if (m[0].includes(".") && !m[3]) continue;
    addTime(m, Number(m[1]), Number(m[2]), m[3]);
  }
  for (const m of [...text.matchAll(TIME_BARE)]) addTime(m, Number(m[1]), 0, m[2]);

  for (const re of [MONEY_AFTER, MONEY_BEFORE]) {
    for (const m of text.matchAll(re)) {
      const value = numKey(m[1] ?? "");
      if (!out.money.some((x) => x.value === value)) out.money.push({ value, raw: rawAt(m.index, m[0].length) });
    }
  }
  for (const m of text.matchAll(NUMBER)) out.numbers.add(numKey(m[0]));
  return out;
}

/** Without am/pm and with an hour of 1 to 12, "5:00" may mean 05:00 or 17:00. */
const timesMatch = (a: TimeValue, b: TimeValue): boolean =>
  a.minutes === b.minutes || ((!a.explicit || !b.explicit) && a.minutes % 720 === b.minutes % 720);

/**
 * Returns the values in replyText that are not backed by allowedFacts or systemContextText
 * (as written in the reply). An empty list means the reply is grounded.
 */
export function checkGrounding(replyText: string, allowedFacts: string[], systemContextText: string): string[] {
  const reply = extract(replyText);
  if (reply.dates.length + reply.times.length + reply.money.length === 0) return [];
  const known = extract([...allowedFacts, systemContextText].join("\n"));
  const knownDates = new Set(known.dates.flatMap((d) => d.keys));
  const ungrounded: string[] = [];
  for (const m of reply.money) if (!known.numbers.has(m.value)) ungrounded.push(m.raw);
  for (const t of reply.times) if (!known.times.some((k) => timesMatch(t, k))) ungrounded.push(t.raw);
  for (const d of reply.dates) if (!d.keys.some((k) => knownDates.has(k))) ungrounded.push(d.raw);
  return [...new Set(ungrounded)];
}
