// Time-zone helpers built on Intl only (no dependencies). All instants are ms since epoch, UTC.

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export interface LocalParts { y: number; m: number; d: number; h: number; mi: number; weekday: number; minuteOfDay: number }

/** The wall clock in tz at instant ms, expressed as if it were UTC. */
function localAsUtc(ms: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const part of fmt(tz).formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
  return Date.UTC(p.year ?? 1970, (p.month ?? 1) - 1, p.day ?? 1, (p.hour ?? 0) % 24, p.minute ?? 0, p.second ?? 0);
}

export function localParts(ms: number, tz: string): LocalParts {
  const d = new Date(localAsUtc(ms, tz));
  const h = d.getUTCHours(), mi = d.getUTCMinutes();
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h, mi, weekday: d.getUTCDay(), minuteOfDay: h * 60 + mi };
}

/** Local wall time (date + minute of day) to a UTC instant. null when that wall time does not exist (DST gap). */
export function localToUtc(y: number, m: number, d: number, minuteOfDay: number, tz: string): number | null {
  const guess = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  const off = (ms: number) => localAsUtc(ms, tz) - ms;
  const o1 = off(guess);
  let c = guess - o1;
  const o2 = off(c);
  if (o2 !== o1) c = guess - o2;
  return c + off(c) === guess ? c : null;
}

export const weekdayOf = (y: number, m: number, d: number): number => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

/** Parses YYYY-MM-DD; null if malformed or not a real date. */
export function parseDate(s: unknown): { y: number; m: number; d: number } | null {
  if (typeof s !== "string") return null;
  const r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!r) return null;
  const y = Number(r[1]), m = Number(r[2]), d = Number(r[3]);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return { y, m, d };
}

/** Parses a local ISO date-time (YYYY-MM-DDTHH:MM, optional :SS). Zone suffixes are rejected: times are tenant-local. */
export function parseLocalDateTime(s: unknown): { y: number; m: number; d: number; minuteOfDay: number } | null {
  if (typeof s !== "string") return null;
  const r = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(s.trim());
  if (!r) return null;
  const date = parseDate(r[1]);
  const h = Number(r[2]), mi = Number(r[3]);
  if (!date || h > 23 || mi > 59) return null;
  return { ...date, minuteOfDay: h * 60 + mi };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const p2 = (n: number) => String(n).padStart(2, "0");

/** "09:30" from a minute of day. */
export const fmtMinutes = (min: number): string => `${p2(Math.floor(min / 60))}:${p2(min % 60)}`;
/** "Tue 15 Dec 2026" */
export function fmtDate(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${DAYS[p.weekday]} ${p.d} ${MONTHS[p.m - 1]} ${p.y}`;
}
/** "10:00" (24-hour) */
export const fmtTime = (ms: number, tz: string): string => fmtMinutes(localParts(ms, tz).minuteOfDay);
/** "2026-12-15T10:00", the form hold_slot accepts. */
export function fmtLocalIso(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${p.y}-${p2(p.m)}-${p2(p.d)}T${p2(p.h)}:${p2(p.mi)}`;
}
