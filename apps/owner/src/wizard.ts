// First-run setup: template -> opening hours -> services -> try it -> connect WhatsApp.
// Each step saves on its own, so leaving half-way loses nothing; every step can be skipped.

import { applyTemplate, getKnowledge, getMe, listTemplates, saveHours } from "./api";
import { errText, h, loadInto, toast } from "./dom";
import { getLang, t } from "./i18n";
import { hoursEditor, knowledge } from "./knowledge";
import { connect, simulator } from "./screens";

const STEPS = ["Type of business", "Opening hours", "Services", "Try it", "Connect WhatsApp"];
const doneKey = (): string => `owner:setup:${getMe()?.tenantId || "t"}`;

export function setupDone(): boolean { try { return localStorage.getItem(doneKey()) === "1"; } catch { return true; } }
export function markSetupDone(): void { try { localStorage.setItem(doneKey(), "1"); } catch { /* asks again next time */ } }

/** True for an account with nothing in it yet (no items and no hours). */
export async function looksNew(): Promise<boolean> {
  try { const k = await getKnowledge(); return k.items.length === 0 && k.hours.length === 0; } catch { return false; }
}

export function wizard(root: HTMLElement, arg: string | undefined): void {
  const step = Math.min(STEPS.length, Math.max(1, Number(arg) || 1));
  const body = h("div", { class: "wizard-body" });
  const go = (n: number): void => { location.hash = `#/setup/${n}`; };
  const finish = (): void => { markSetupDone(); location.hash = "#/inbox"; };
  const last = step === STEPS.length;

  root.append(
    h("ol", { class: "steps", "aria-label": t("Setup steps") }, STEPS.map((s, i) =>
      h("li", { "aria-current": i + 1 === step ? "step" : null, class: i + 1 < step ? "done" : "" }, h("a", { href: `#/setup/${i + 1}` }, h("span", { class: "num", "aria-hidden": "true" }, i + 1), h("span", { class: "sr-phone" }, t(s)))))),
    h("h2", null, t("Step {n} of {total}: {name}", { n: step, total: STEPS.length, name: t(STEPS[step - 1]!) })),
    body,
    h("div", { class: "wizard-nav" },
      step > 1 ? h("button", { type: "button", class: "btn", onclick: () => go(step - 1) }, t("Back")) : h("span"),
      h("span", { class: "toolbar" },
        h("button", { type: "button", class: "btn", onclick: finish }, last ? t("Do this later") : t("Skip setup")),
        last ? h("button", { type: "button", class: "btn primary", onclick: finish }, t("Finish"))
          : h("button", { type: "button", class: "btn primary", onclick: () => go(step + 1) }, t("Next")))));

  if (step === 1) {
    body.append(h("p", { class: "lead" }, t("Pick the closest match. We add example services, questions and house rules that you can change.")));
    void loadInto(body, listTemplates, (list) => {
      if (!list.length) { body.append(h("p", { class: "empty" }, t("No templates yet. Go to the next step."))); return; }
      const lang = getLang();
      const btn = h("button", { type: "submit", class: "btn primary" }, t("Use this template"));
      body.append(h("form", {
        class: "form",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const id = new FormData(e.target as HTMLFormElement).get("tpl");
          if (typeof id !== "string") return;
          btn.disabled = true;
          try { await applyTemplate(id); toast(t("Template applied")); go(2); }
          catch (err) { toast(errText(err), true); btn.disabled = false; }
        },
      }, h("fieldset", null, h("legend", null, t("Type of business")),
        h("ul", { class: "checklist" }, list.map((tp, i) => h("li", { class: "check" },
          h("input", { type: "radio", name: "tpl", value: tp.id, id: `tpl${i}`, required: true }), h("label", { for: `tpl${i}`, dir: "auto" }, tp.name[lang]))))), btn));
    });
  } else if (step === 2) {
    void loadInto(body, getKnowledge, (k) => {
      body.append(hoursEditor(k.hours, async (rows) => { await saveHours(rows); }, t("Opening hours"), t("Untick a day when you are closed. Times are in your business time zone.")));
    });
  } else if (step === 3) {
    body.append(h("p", { class: "lead" }, t("Add what you sell, one by one or from a spreadsheet. The AI only quotes prices that are listed here.")));
    knowledge(body, true);
  } else if (step === 4) {
    simulator(body);
  } else {
    connect(body);
  }
}
