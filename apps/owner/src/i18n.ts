// Tiny i18n: English text is the key, AR maps it to Arabic. A missing entry falls back to English,
// so a new string never breaks the screen. {name} placeholders are filled from `vars`.

import { AR } from "./strings.ar";

export type Lang = "en" | "ar";
const KEY = "owner:lang";

function initial(): Lang {
  try { const s = localStorage.getItem(KEY); if (s === "en" || s === "ar") return s; } catch { /* storage blocked */ }
  return (navigator.language || "en").toLowerCase().startsWith("ar") ? "ar" : "en";
}
let lang: Lang = initial();

function apply(): void {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}
apply();

export const getLang = (): Lang => lang;
export function setLang(l: Lang): void {
  lang = l;
  try { localStorage.setItem(KEY, l); } catch { /* this page only */ }
  apply();
}

export function t(s: string, vars?: Record<string, string | number>): string {
  let out = (lang === "ar" && AR[s]) || s;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
}
