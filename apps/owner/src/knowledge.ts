// Knowledge: services, products and FAQs the AI answers from, plus opening hours and policies.

import { deleteItem, getKnowledge, importItems, saveHours, saveItem, savePolicy } from "./api";
import { clear, errText, field, h, hhmm, money, toast, toMajor, toMin, toMinor } from "./dom";
import { getLang, t } from "./i18n";
import type { HoursRow, Item, ItemInput, Policy } from "./types";

const KIND_LABEL: Record<Item["kind"], string> = { service: "Service", product: "Product", faq: "FAQ" };
const CSV_HEADER = "kind,name,description,price,currency,durationMin";

/** Sunday-first weekday names in the current language (weekday 0 = Sunday, as the backend stores it). */
export function weekdayNames(): string[] {
  const f = new Intl.DateTimeFormat(getLang(), { weekday: "long", timeZone: "UTC" });
  return [0, 1, 2, 3, 4, 5, 6].map((d) => f.format(new Date(Date.UTC(2024, 0, 7 + d)))); // 7 Jan 2024 is a Sunday
}

/**
 * A week of opening times: one open/close range per day; an unticked day is closed.
 * Used for the business (Knowledge, setup wizard) and for one staff member.
 */
export function hoursEditor(initial: HoursRow[], save: (rows: HoursRow[]) => Promise<void>, legend: string, hint?: string): HTMLElement {
  const days = weekdayNames().map((name, weekday) => {
    const row = initial.find((r) => r.weekday === weekday);
    const on = h("input", { type: "checkbox", checked: !!row, id: `hd${weekday}-${legend.length}-${Math.random().toString(36).slice(2, 7)}` });
    const open = h("input", { type: "time", value: hhmm(row?.openMin ?? 540), "aria-label": `${name}: ${t("Opens")}`, disabled: !row });
    const close = h("input", { type: "time", value: hhmm(row?.closeMin ?? 1080), "aria-label": `${name}: ${t("Closes")}`, disabled: !row });
    on.onchange = () => { open.disabled = close.disabled = !on.checked; };
    return { weekday, on, open, close, el: h("div", { class: "hours-row" }, h("span", { class: "check" }, on, h("label", { for: on.id }, name)), open, h("span", { "aria-hidden": "true" }, "–"), close) };
  });
  const btn = h("button", { type: "submit", class: "btn primary" }, t("Save hours"));
  return h("form", {
    class: "form",
    onsubmit: async (e: Event) => {
      e.preventDefault();
      const rows: HoursRow[] = [];
      for (const d of days) {
        if (!d.on.checked) continue;
        const openMin = toMin(d.open.value), closeMin = toMin(d.close.value);
        if (!(openMin < closeMin)) { toast(t("Closing time must be after opening time."), true); d.close.focus(); return; }
        rows.push({ weekday: d.weekday, openMin, closeMin });
      }
      btn.disabled = true;
      try { await save(rows); toast(t("Hours saved")); } catch (err) { toast(errText(err), true); }
      btn.disabled = false;
    },
  }, h("fieldset", null, h("legend", null, legend), hint ? h("p", { class: "hint" }, hint) : null, days.map((d) => d.el)), btn);
  // TODO: split shifts (two ranges in one day) once the backend stores them.
}

const POLICY_SUGGESTIONS = ["cancellation", "refund", "payment", "delivery", "late arrival"];

function policiesEditor(initial: Policy[]): HTMLElement {
  let list = initial;
  const wrap = h("div", { class: "form" });
  function draw(): void {
    clear(wrap);
    const rows = list.map((p) => {
      const text = h("textarea", { rows: 3, dir: "auto", maxlength: 2000 }, p.text);
      return h("form", { class: "policy", onsubmit: (e: Event) => { e.preventDefault(); void put(p.key, text.value); } },
        field(p.key, text), h("div", { class: "toolbar" },
          h("button", { type: "submit", class: "btn small" }, t("Save")),
          h("button", { type: "button", class: "btn small danger", "aria-label": `${t("Delete")} ${p.key}`, onclick: () => { if (confirm(t("Delete “{name}”? The AI will stop using it.", { name: p.key }))) void put(p.key, ""); } }, t("Delete"))));
    });
    const key = h("input", { type: "text", required: true, maxlength: 40, list: "policy-keys", dir: "auto" });
    const text = h("textarea", { rows: 3, required: true, dir: "auto", maxlength: 2000 });
    wrap.append(
      h("fieldset", null, h("legend", null, t("Policies")),
        h("p", { class: "hint" }, t("Rules the AI must quote exactly: cancellation, refunds, payment.")),
        rows.length ? rows : h("p", { class: "empty" }, t("No policies yet."))),
      h("form", { onsubmit: (e: Event) => { e.preventDefault(); void put(key.value, text.value); } },
        h("fieldset", null, h("legend", null, t("Add a policy")),
          field(t("Topic"), key, t("One or two words, for example: cancellation")),
          h("datalist", { id: "policy-keys" }, POLICY_SUGGESTIONS.map((k) => h("option", { value: k }))),
          field(t("What the AI should say"), text),
          h("button", { type: "submit", class: "btn" }, t("Add policy")))));
  }
  async function put(k: string, text: string): Promise<void> {
    try { list = await savePolicy(k.trim(), text); toast(text.trim() ? t("Saved") : t("Deleted")); draw(); }
    catch (e) { toast(errText(e), true); }
  }
  draw();
  return wrap;
}

/** `itemsOnly` is the setup wizard's "add or import services" step. */
export function knowledge(root: HTMLElement, itemsOnly = false): void {
  let items: Item[] = [];
  const tableWrap = h("div", { class: "table-wrap", "aria-live": "polite" });
  const extra = h("div", { class: "sections" });
  const dialog = h("dialog", { "aria-labelledby": "item-title" });

  root.append(
    h("div", { class: "toolbar" },
      h("button", { type: "button", class: "btn primary", onclick: () => edit(null) }, t("Add item")),
      h("button", { type: "button", class: "btn", onclick: importCsv }, t("Import CSV"))),
    tableWrap, extra, dialog);

  function draw(): void {
    clear(tableWrap);
    if (!items.length) {
      tableWrap.append(h("p", { class: "empty" }, t("Nothing here yet. Add your services, products and common questions so the AI can answer from them.")));
      return;
    }
    tableWrap.append(h("table", null,
      h("caption", { class: "sr" }, t("Knowledge items")),
      h("thead", null, h("tr", null, ...["Name", "Type", "Price", "Minutes", "Status", "Actions"].map((x) => h("th", { scope: "col" }, t(x))))),
      h("tbody", null, items.map((it) => h("tr", null,
        h("th", { scope: "row" }, h("span", { dir: "auto" }, it.name), h("small", { dir: "auto" }, it.description)),
        h("td", null, t(KIND_LABEL[it.kind])),
        h("td", null, money(it.priceMinor, it.currency) || "–"),
        h("td", null, it.durationMin ?? "–"),
        h("td", null, h("span", { class: `badge ${it.active ? "agent" : "paused"}` }, it.active ? t("Active") : t("Hidden"))),
        h("td", { class: "cell-actions" },
          h("button", { type: "button", class: "btn small", "aria-label": `${t("Edit")} ${it.name}`, onclick: () => edit(it) }, t("Edit")),
          h("button", { type: "button", class: "btn small danger", "aria-label": `${t("Delete")} ${it.name}`, onclick: () => void remove(it) }, t("Delete"))))))));
  }

  async function load(first = false): Promise<void> {
    try {
      const k = await getKnowledge();
      items = k.items;
      draw();
      if (first && !itemsOnly) {
        extra.append(
          hoursEditor(k.hours, async (rows) => { await saveHours(rows); }, t("Opening hours"), t("Untick a day when you are closed. Times are in your business time zone.")),
          policiesEditor(k.policies));
      }
    } catch (e) { clear(tableWrap); tableWrap.append(h("p", { class: "empty error" }, errText(e))); }
  }

  async function remove(it: Item): Promise<void> {
    if (!confirm(t("Delete “{name}”? The AI will stop using it.", { name: it.name }))) return;
    try { await deleteItem(it.id); toast(t("Deleted")); await load(); }
    catch (e) { toast(errText(e), true); }
  }

  function edit(it: Item | null): void {
    const kind = h("select", null, ...(Object.keys(KIND_LABEL) as Item["kind"][]).map((k) => h("option", { value: k, selected: (it?.kind || "service") === k }, t(KIND_LABEL[k]))));
    const name = h("input", { type: "text", required: true, dir: "auto", value: it?.name || "", maxlength: 120 });
    const desc = h("textarea", { rows: 3, dir: "auto", maxlength: 1000 }, it?.description || "");
    const currency = h("input", { type: "text", value: it?.currency || "AED", maxlength: 3, size: 4, pattern: "[A-Za-z]{3}" });
    const price = h("input", { type: "number", min: 0, step: "any", inputmode: "decimal", value: it?.priceMinor != null ? String(toMajor(it.priceMinor, it.currency || "AED")) : "" });
    const dur = h("input", { type: "number", min: 0, step: 5, inputmode: "numeric", value: it?.durationMin != null ? String(it.durationMin) : "" });
    const active = h("input", { type: "checkbox", checked: it ? it.active : true, id: "item-active" });
    const save = h("button", { type: "submit", class: "btn primary" }, t("Save"));

    const form = h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const cur = currency.value.trim().toUpperCase() || null;
        const body: ItemInput = {
          kind: kind.value as Item["kind"], name: name.value.trim(), description: desc.value.trim(),
          priceMinor: price.value && cur ? toMinor(Number(price.value), cur) : null, currency: price.value ? cur : null,
          durationMin: dur.value ? Number(dur.value) : null, active: active.checked,
        };
        save.disabled = true;
        try {
          await saveItem(body, it?.id);
          dialog.close();
          toast(t("Saved"));
          await load();
        } catch (err) { toast(errText(err), true); }
        save.disabled = false;
      },
    },
      h("h2", { id: "item-title" }, it ? t("Edit item") : t("Add item")),
      field(t("Type"), kind),
      field(t("Name or question"), name),
      field(t("Description or answer"), desc, t("The AI answers customers from this text.")),
      h("div", { class: "cols" }, field(t("Price"), price), field(t("Currency"), currency), field(t("Minutes"), dur)),
      h("div", { class: "check" }, active, h("label", { for: "item-active" }, t("Active (the AI can use it)"))),
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: () => dialog.close() }, t("Cancel")), save));
    clear(dialog);
    dialog.append(form);
    dialog.showModal();
  }

  function importCsv(): void {
    const text = h("textarea", { rows: 8, required: true, dir: "ltr", placeholder: `${CSV_HEADER}\nservice,Haircut,Wash and cut,60,AED,30` });
    const file = h("input", {
      type: "file", accept: ".csv,text/csv",
      onchange: async () => { const f = file.files?.[0]; if (f) text.value = await f.text(); },
    });
    const problems = h("ul", { class: "problems", role: "alert" });
    const go = h("button", { type: "submit", class: "btn primary" }, t("Import"));
    const form = h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        go.disabled = true;
        clear(problems);
        try {
          const r = await importItems(text.value);
          toast(t("Imported {n} items", { n: r.imported }), r.imported === 0);
          await load();
          // Lines the server refused stay on screen so they can be fixed and imported again.
          if (r.errors.length) problems.append(...r.errors.slice(0, 20).map((x) => h("li", { dir: "auto" }, x)));
          else dialog.close();
        } catch (err) { toast(errText(err), true); }
        go.disabled = false;
      },
    },
      h("h2", { id: "item-title" }, t("Import from CSV")),
      field(t("Choose a CSV file"), file),
      field(t("Or paste it here"), text, `${t("First line must be:")} ${CSV_HEADER}`),
      problems,
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: () => dialog.close() }, t("Close")), go));
    clear(dialog);
    dialog.append(form);
    dialog.showModal();
  }

  void load(true);
}
