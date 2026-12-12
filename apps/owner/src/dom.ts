// Tiny DOM helpers. Text always goes in as text nodes, never as HTML.

import type { Stamp } from "./types";

export type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, unknown> | null;

const AS_PROPERTY = new Set(["value", "checked", "disabled", "hidden", "selected", "htmlFor", "type", "tabIndex"]);

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (AS_PROPERTY.has(k)) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  add(el, kids);
  return el;
}

function add(el: Node, kids: Child[]): void {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export function clear(el: Element): void { el.replaceChildren(); }

let fieldId = 0;
/** A labelled form control. The label is always visible and tied to the control. */
export function field<T extends HTMLElement>(label: string, control: T, hint?: string): HTMLElement {
  const id = control.id || `f${++fieldId}`;
  control.id = id;
  const hintEl = hint ? h("small", { class: "hint", id: id + "h" }, hint) : null;
  if (hintEl) control.setAttribute("aria-describedby", id + "h");
  return h("div", { class: "field" }, h("label", { for: id }, label), control, hintEl);
}

const toDate = (s: Stamp): Date => new Date(s);

export function timeShort(s: Stamp): string {
  const d = toDate(s);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short" }).format(d);
}
export function timeOnly(s: Stamp): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(toDate(s));
}
export function dayLong(s: Stamp): string {
  return new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(toDate(s));
}
export function dateTime(s: Stamp): string {
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(toDate(s));
}

function digits(currency: string): number {
  try { return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; }
  catch { return 2; }
}
export function money(minor: number | null, currency: string | null): string {
  if (minor == null) return "";
  if (!currency) return String(minor / 100);
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(minor / 10 ** digits(currency)); }
  catch { return `${minor / 100} ${currency}`; }
}
export function toMinor(major: number, currency: string): number { return Math.round(major * 10 ** digits(currency)); }
export function toMajor(minor: number, currency: string): number { return minor / 10 ** digits(currency); }

let toastTimer = 0;
/** Short confirmation or error, announced to screen readers. */
export function toast(text: string, isError = false): void {
  let el = document.getElementById("toast");
  if (!el) {
    el = h("div", { id: "toast", role: "status", "aria-live": "polite" });
    document.body.append(el);
  }
  el.textContent = text;
  el.className = isError ? "show error" : "show";
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { el.className = ""; }, 4000);
}

export const errText = (e: unknown): string => (e instanceof Error ? e.message : "Something went wrong");
