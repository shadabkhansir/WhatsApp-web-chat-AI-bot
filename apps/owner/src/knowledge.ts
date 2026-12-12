// Knowledge: services, products and FAQs the AI answers from. Add, edit, delete, CSV import.
// TODO: opening hours and policies editors (no API for them yet).

import { api, get } from "./api";
import { clear, errText, field, h, money, toast, toMajor, toMinor } from "./dom";
import type { Item } from "./types";

const KIND_LABEL: Record<Item["kind"], string> = { service: "Service", product: "Product", faq: "FAQ" };
const CSV_HEADER = "kind,name,description,price,currency,durationMin";

export function knowledge(root: HTMLElement): void {
  let items: Item[] = [];
  const tableWrap = h("div", { class: "table-wrap", "aria-live": "polite" });
  const dialog = h("dialog", { "aria-labelledby": "item-title" });

  root.append(
    h("div", { class: "toolbar" },
      h("button", { type: "button", class: "btn primary", onclick: () => edit(null) }, "Add item"),
      h("button", { type: "button", class: "btn", onclick: importCsv }, "Import CSV")),
    tableWrap, dialog);

  function draw(): void {
    clear(tableWrap);
    if (!items.length) {
      tableWrap.append(h("p", { class: "empty" }, "Nothing here yet. Add your services, products and common questions so the AI can answer from them."));
      return;
    }
    tableWrap.append(h("table", null,
      h("caption", { class: "sr" }, "Knowledge items"),
      h("thead", null, h("tr", null, ...["Name", "Type", "Price", "Minutes", "Status", "Actions"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", null, items.map((it) => h("tr", null,
        h("th", { scope: "row" }, h("span", { dir: "auto" }, it.name), h("small", { dir: "auto" }, it.description)),
        h("td", null, KIND_LABEL[it.kind]),
        h("td", null, money(it.priceMinor, it.currency) || "–"),
        h("td", null, it.durationMin ?? "–"),
        h("td", null, h("span", { class: `badge ${it.active ? "agent" : "paused"}` }, it.active ? "Active" : "Hidden")),
        h("td", { class: "cell-actions" },
          h("button", { type: "button", class: "btn small", "aria-label": `Edit ${it.name}`, onclick: () => edit(it) }, "Edit"),
          h("button", { type: "button", class: "btn small danger", "aria-label": `Delete ${it.name}`, onclick: () => void remove(it) }, "Delete")))))));
  }

  async function load(): Promise<void> {
    try { items = (await get<{ items: Item[] }>("/api/t/items")).items; draw(); }
    catch (e) { clear(tableWrap); tableWrap.append(h("p", { class: "empty error" }, errText(e))); }
  }

  async function remove(it: Item): Promise<void> {
    if (!confirm(`Delete “${it.name}”? The AI will stop using it.`)) return;
    try { await api("DELETE", `/api/t/items/${encodeURIComponent(it.id)}`); toast("Deleted"); await load(); }
    catch (e) { toast(errText(e), true); }
  }

  function edit(it: Item | null): void {
    const kind = h("select", null, ...(Object.keys(KIND_LABEL) as Item["kind"][]).map((k) => h("option", { value: k, selected: (it?.kind || "service") === k }, KIND_LABEL[k])));
    const name = h("input", { type: "text", required: true, dir: "auto", value: it?.name || "", maxlength: 120 });
    const desc = h("textarea", { rows: 3, dir: "auto", maxlength: 1000 }, it?.description || "");
    const currency = h("input", { type: "text", value: it?.currency || "AED", maxlength: 3, size: 4, pattern: "[A-Za-z]{3}" });
    const price = h("input", { type: "number", min: 0, step: "any", inputmode: "decimal", value: it?.priceMinor != null ? String(toMajor(it.priceMinor, it.currency || "AED")) : "" });
    const dur = h("input", { type: "number", min: 0, step: 5, inputmode: "numeric", value: it?.durationMin != null ? String(it.durationMin) : "" });
    const active = h("input", { type: "checkbox", checked: it ? it.active : true, id: "item-active" });
    const save = h("button", { type: "submit", class: "btn primary" }, "Save");

    const form = h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const cur = currency.value.trim().toUpperCase() || null;
        const body = {
          kind: kind.value as Item["kind"], name: name.value.trim(), description: desc.value.trim(),
          priceMinor: price.value && cur ? toMinor(Number(price.value), cur) : null, currency: price.value ? cur : null,
          durationMin: dur.value ? Number(dur.value) : null, active: active.checked,
        };
        save.disabled = true;
        try {
          // Edit is POST /api/t/items/:id (the API has no PUT for items).
          await api("POST", it ? `/api/t/items/${encodeURIComponent(it.id)}` : "/api/t/items", body);
          dialog.close();
          toast("Saved");
          await load();
        } catch (err) { toast(errText(err), true); }
        save.disabled = false;
      },
    },
      h("h2", { id: "item-title" }, it ? "Edit item" : "Add item"),
      field("Type", kind),
      field(kind.value === "faq" ? "Question" : "Name", name),
      field("Description or answer", desc, "The AI answers customers from this text."),
      h("div", { class: "cols" }, field("Price", price), field("Currency", currency), field("Minutes", dur)),
      h("div", { class: "check" }, active, h("label", { for: "item-active" }, "Active (the AI can use it)")),
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: () => dialog.close() }, "Cancel"), save));
    clear(dialog);
    dialog.append(form);
    dialog.showModal();
  }

  function importCsv(): void {
    const text = h("textarea", { rows: 8, required: true, dir: "auto", placeholder: `${CSV_HEADER}\nservice,Haircut,Wash and cut,60,AED,30` });
    const file = h("input", {
      type: "file", accept: ".csv,text/csv",
      onchange: async () => { const f = file.files?.[0]; if (f) text.value = await f.text(); },
    });
    const go = h("button", { type: "submit", class: "btn primary" }, "Import");
    const form = h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        go.disabled = true;
        try {
          await api("POST", "/api/t/items/import", { csv: text.value });
          dialog.close();
          toast("Imported");
          await load();
        } catch (err) { toast(errText(err), true); }
        go.disabled = false;
      },
    },
      h("h2", { id: "item-title" }, "Import from CSV"),
      field("Choose a CSV file", file),
      field("Or paste it here", text, `First line must be: ${CSV_HEADER}`),
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn", onclick: () => dialog.close() }, "Cancel"), go));
    clear(dialog);
    dialog.append(form);
    dialog.showModal();
  }

  void load();
}
