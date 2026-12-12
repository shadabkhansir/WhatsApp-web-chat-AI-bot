// The smaller screens: login, signup, calendar, leads, settings, connect WhatsApp, usage, staff, team,
// billing, simulator, more.

import {
  ORIGIN, approveBooking, cancelBooking, connectMeta, getBilling, getConnectState, getConnectStatus, getKnowledge, getMe, getSettings, getUsage,
  inviteMember, isMock, listBookings, listLeads, listStaff, listTeam, logout, removeMember, requestLink, saveSettings, saveStaff, saveStaffHours,
  signup as apiSignup, verify,
} from "./api";
import { clear, dateTime, dayLong, errText, field, h, loadInto, put, timeOnly, toast } from "./dom";
import { getLang, setLang, t } from "./i18n";
import { hoursEditor } from "./knowledge";
import type { Booking, ConnectStatus, Item, Lead, Member, Role, Settings, StaffMember } from "./types";

const meta = (name: string): string => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content || "";

export function langSwitch(onChange: () => void): HTMLElement {
  const other = getLang() === "ar" ? "en" : "ar";
  return h("button", { type: "button", class: "btn small", lang: other, onclick: () => { setLang(other); onChange(); } }, other === "ar" ? "العربية" : "English");
}

// ---------- Login ----------
export function login(root: HTMLElement, onDone: () => void, rerender: () => void): void {
  const email = h("input", { type: "email", required: true, autocomplete: "email", inputmode: "email", dir: "ltr" });
  const msg = h("p", { role: "status", "aria-live": "polite", class: "note" });
  const btn = h("button", { type: "submit", class: "btn primary wide" }, t("Email me a sign-in link"));
  root.append(h("div", { class: "login" },
    h("h1", null, t("Sign in")),
    h("p", null, t("We email you a link. No password needed.")),
    h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          await requestLink(email.value.trim());
          msg.textContent = t("Check your email. The link signs you in on this device.");
          if (isMock) { await verify("mock"); onDone(); }
        } catch (err) { msg.textContent = errText(err); }
        btn.disabled = false;
      },
    }, field(t("Email address"), email), btn, msg),
    h("p", { class: "note" }, t("New here?"), " ", h("a", { href: "#/signup" }, t("Create an account"))),
    langSwitch(rerender)));
}

// ---------- Signup ----------
const INDUSTRIES: [string, string][] = [
  ["salon", "Salon or barber"], ["clinic_beauty", "Beauty clinic"], ["restaurant", "Restaurant or café"], ["retail", "Shop"],
  ["real_estate", "Real estate"], ["fitness", "Gym or studio"], ["services", "Home or repair services"], ["general", "Something else"],
];
const COUNTRIES: [string, string][] = [
  ["AE", "United Arab Emirates"], ["SA", "Saudi Arabia"], ["KW", "Kuwait"], ["QA", "Qatar"], ["BH", "Bahrain"], ["OM", "Oman"],
  ["EG", "Egypt"], ["JO", "Jordan"], ["IN", "India"], ["GB", "United Kingdom"], ["US", "United States"],
];

function zoneInput(value: string): { input: HTMLInputElement; list: HTMLElement } {
  const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") || [];
  return { input: h("input", { type: "text", required: true, value, list: "tz-list", dir: "ltr" }), list: h("datalist", { id: "tz-list" }, zones.map((z) => h("option", { value: z }))) };
}

export function signup(root: HTMLElement, rerender: () => void): void {
  const email = h("input", { type: "email", required: true, autocomplete: "email", inputmode: "email", dir: "ltr" });
  const name = h("input", { type: "text", required: true, dir: "auto", autocomplete: "organization", maxlength: 80 });
  const tz = zoneInput(Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Dubai");
  const regions = new Intl.DisplayNames([getLang()], { type: "region" });
  const country = h("select", { required: true, autocomplete: "country" }, COUNTRIES.map(([c, en]) => h("option", { value: c }, regions.of(c) || en)));
  const industry = h("select", { required: true }, INDUSTRIES.map(([v, label]) => h("option", { value: v }, t(label))));
  const msg = h("p", { role: "status", "aria-live": "polite", class: "note" });
  const btn = h("button", { type: "submit", class: "btn primary wide" }, t("Create account"));
  // Turnstile is loaded only when the page carries a site key (<meta name="turnstile-site-key">).
  // TODO(backend): /api/signup answers 403 turnstile_failed without saying which site key to use; it has to be injected into index.html.
  const siteKey = meta("turnstile-site-key");
  const tsBox = h("div", { class: "field" });
  let tsToken = "";
  if (siteKey && !isMock) {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (window as unknown as { turnstile?: { render(el: HTMLElement, o: Record<string, unknown>): void } }).turnstile?.render(tsBox, { sitekey: siteKey, language: getLang(), callback: (tk: string) => { tsToken = tk; } });
    document.head.append(s);
  }
  root.append(h("div", { class: "login" },
    h("h1", null, t("Create your account")),
    h("p", null, t("Set up an AI assistant for your WhatsApp and website chat. We email you a sign-in link.")),
    h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          await apiSignup({ email: email.value.trim(), businessName: name.value.trim(), timezone: tz.input.value.trim(), country: country.value, industry: industry.value, ...(tsToken ? { turnstileToken: tsToken } : {}) });
          msg.textContent = t("Check your email. The link signs you in on this device.");
          if (isMock) { await verify("mock"); location.hash = "#/setup"; return; }
        } catch (err) { msg.textContent = errText(err); }
        btn.disabled = false;
      },
    },
      field(t("Email address"), email), field(t("Business name"), name), field(t("Country"), country),
      field(t("Time zone"), tz.input, t("For example Asia/Dubai. Bookings and opening hours use it.")), tz.list,
      field(t("Type of business"), industry), tsBox, btn, msg),
    h("p", { class: "note" }, t("Already have an account?"), " ", h("a", { href: "#/login" }, t("Sign in"))),
    langSwitch(rerender)));
}

// ---------- Calendar ----------
const BOOKING_STATUS: Record<Booking["status"], string> = { requested: "Waiting for approval", confirmed: "Confirmed", cancelled: "Cancelled", completed: "Completed", no_show: "No-show" };

export function calendar(root: HTMLElement): void {
  const from = new Date().setHours(0, 0, 0, 0);
  const to = from + 14 * 86_400_000;
  const body = h("div", { "aria-live": "polite" });
  root.append(h("p", { class: "lead" }, t("Bookings for the next 14 days.")), body);

  async function act(b: Booking, what: "approve" | "cancel"): Promise<void> {
    if (what === "cancel" && !confirm(t("Cancel this booking? The customer is not told automatically, so let them know."))) return;
    try {
      await (what === "approve" ? approveBooking(b.id) : cancelBooking(b.id));
      toast(what === "approve" ? t("Booking approved") : t("Booking cancelled"));
      load();
    } catch (e) { toast(errText(e), true); }
  }

  function load(): void {
    clear(body);
    void loadInto(body, () => listBookings(from, to), (bookings) => {
      if (!bookings.length) { body.append(h("p", { class: "empty" }, t("No bookings in the next 14 days."))); return; }
      const days = new Map<string, Booking[]>();
      for (const b of [...bookings].sort((a, c) => a.startAt - c.startAt)) {
        const key = dayLong(b.startAt);
        days.set(key, [...(days.get(key) || []), b]);
      }
      for (const [day, list] of days) {
        body.append(h("section", { class: "day" }, h("h2", null, day), h("ul", { class: "list" }, list.map((b) => {
          const open = b.status === "requested" || b.status === "confirmed";
          const label = `${b.contactName}, ${timeOnly(b.startAt)}`;
          return h("li", { class: "row" },
            h("span", { class: "row-top" }, h("strong", null, `${timeOnly(b.startAt)} – ${timeOnly(b.endAt)}`), h("span", { class: `badge ${b.status}` }, t(BOOKING_STATUS[b.status]))),
            h("span", { dir: "auto" }, b.itemName),
            h("span", { class: "row-text", dir: "auto" }, b.staffName ? `${b.contactName} · ${b.staffName}` : b.contactName),
            open ? h("span", { class: "toolbar" },
              b.status === "requested" ? h("button", { type: "button", class: "btn small primary", "aria-label": `${t("Approve")}: ${label}`, onclick: () => void act(b, "approve") }, t("Approve")) : null,
              h("button", { type: "button", class: "btn small danger", "aria-label": `${t("Cancel booking")}: ${label}`, onclick: () => void act(b, "cancel") }, t("Cancel booking"))) : null);
        }))));
      }
    });
  }
  load();
}

// ---------- Leads ----------
const LEAD_STATUS: Record<string, string> = { collecting: "In progress", submitted: "New" };

/** CSV built in the browser from what is on screen. Cells that a spreadsheet would run as a formula are neutralised. */
function leadsCsv(list: Lead[]): string {
  const keys = [...new Set(list.flatMap((l) => Object.keys(l.data)))];
  const cell = (v: string): string => `"${(/^[=+\-@\t\r]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`;
  const rows = [["name", "status", "created", ...keys], ...list.map((l) => [l.contactName, l.status, new Date(l.createdAt).toISOString(), ...keys.map((k) => l.data[k] ?? "")])];
  return "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

export function leads(root: HTMLElement): () => void {
  let url = "";
  void loadInto(root, listLeads, (list) => {
    if (!list.length) { root.append(h("p", { class: "empty" }, t("No leads yet. When the AI collects someone's details, they show up here."))); return; }
    url = URL.createObjectURL(new Blob([leadsCsv(list)], { type: "text/csv;charset=utf-8" }));
    root.append(
      h("div", { class: "toolbar" }, h("a", { class: "btn", href: url, download: `leads-${new Date().toISOString().slice(0, 10)}.csv` }, t("Download CSV"))),
      h("ul", { class: "list" }, list.map((l) =>
        h("li", { class: "row" },
          h("span", { class: "row-top" }, h("strong", { dir: "auto" }, l.contactName), h("time", null, dateTime(l.createdAt))),
          h("dl", { class: "kv" }, Object.entries(l.data).map(([k, v]) => [h("dt", null, k), h("dd", { dir: "auto" }, v)])),
          h("span", { class: "badges" }, h("span", { class: `badge ${l.status === "submitted" ? "new" : ""}` }, t(LEAD_STATUS[l.status] || l.status)))))));
  });
  return () => { if (url) URL.revokeObjectURL(url); };
}

// ---------- Settings ----------
const lines = (s: string): string[] => s.split("\n").map((x) => x.trim()).filter(Boolean);

export function settings(root: HTMLElement): void {
  void loadInto(root, getSettings, (s) => {
    const p = s.profile;
    const name = h("input", { type: "text", required: true, dir: "auto", value: p.businessName, autocomplete: "organization" });
    const tz = zoneInput(p.timezone);
    const langs = h("input", { type: "text", value: p.languages.join(", "), dir: "ltr" });
    const instr = h("textarea", { rows: 5, dir: "auto" }, p.instructions);
    const topics = h("textarea", { rows: 4, dir: "auto" }, p.alwaysHandoverTopics.join("\n"));
    const replies = h("textarea", { rows: 4, dir: "auto" }, s.autoReplies.join("\n"));
    const save = h("button", { type: "submit", class: "btn primary" }, t("Save settings"));
    root.append(h("form", {
      class: "form",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        save.disabled = true;
        const body: Settings = {
          profile: {
            businessName: name.value.trim(), timezone: tz.input.value.trim(), instructions: instr.value.trim(),
            languages: langs.value.split(",").map((x) => x.trim()).filter(Boolean), alwaysHandoverTopics: lines(topics.value),
          },
          autoReplies: lines(replies.value),
        };
        try { await saveSettings(body); toast(t("Settings saved")); }
        catch (err) { toast(errText(err), true); }
        save.disabled = false;
      },
    },
      h("fieldset", null, h("legend", null, t("Business profile")),
        field(t("Business name"), name),
        field(t("Time zone"), tz.input, t("For example Asia/Dubai. Bookings and opening hours use it.")), tz.list,
        field(t("Languages the AI replies in"), langs, t("Language codes separated by commas, for example en, ar")),
        field(t("How the AI should talk"), instr, t("Tone and house rules, in your own words."))),
      h("fieldset", null, h("legend", null, t("Always hand over to a person")),
        field(t("Topics"), topics, t("One per line. The AI stops and calls a person when a customer raises one of these."))),
      h("fieldset", null, h("legend", null, t("Saved auto-replies")),
        field(t("Greeting, away and quick-reply texts"), replies, t("One per line, exactly as saved in your WhatsApp Business app, so the AI does not mistake them for you taking over a chat."))),
      save));
  });
}

// ---------- Connect WhatsApp ----------
const CHECKLIST = [
  "I have turned off the greeting message and the away message in the WhatsApp Business app.",
  "I have turned off Meta's own AI agent for this number.",
  "I understand that linked devices (WhatsApp Web and desktop) will be unlinked and I will need to link them again.",
  "I understand that broadcast lists stop working on this number.",
  "I will open the WhatsApp Business app on my phone at least once every two weeks to keep the connection alive.",
];

interface FbSdk { init(o: Record<string, unknown>): void; login(cb: (r: { authResponse?: { code?: string } | null }) => void, o: Record<string, unknown>): void }

/** Loads Meta's SDK only when the owner presses Connect. Resolves to null when the app id is not configured. */
function loadFb(): Promise<FbSdk | null> {
  const appId = meta("meta-app-id");
  if (!appId) return Promise.resolve(null);
  const w = window as unknown as { FB?: FbSdk };
  if (w.FB) return Promise.resolve(w.FB);
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.crossOrigin = "anonymous";
    s.onload = () => {
      // TODO: the Graph version must match GRAPH_VERSION in src/meta; it is injected with <meta name="meta-graph-version">.
      w.FB?.init({ appId, autoLogAppEvents: false, xfbml: false, version: meta("meta-graph-version") || "v23.0" });
      resolve(w.FB || null);
    };
    s.onerror = () => resolve(null);
    document.head.append(s);
  });
}

/** Embedded Signup (coexistence). Only the code and our own state go to the server; it asks Meta for everything else. */
async function runEmbeddedSignup(): Promise<ConnectStatus> {
  const state = await getConnectState();
  if (isMock) return connectMeta("mock-code", state);
  const fb = await loadFb();
  const configId = meta("meta-config-id");
  if (!fb || !configId) throw new Error(t("Connecting to WhatsApp is not available yet."));
  const code = await new Promise<string>((resolve, reject) => {
    fb.login((r) => (r.authResponse?.code ? resolve(r.authResponse.code) : reject(new Error(t("WhatsApp setup was closed before it finished.")))), {
      config_id: configId, response_type: "code", override_default_response_type: true,
      extras: { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" },
    });
  });
  return connectMeta(code, state);
}

export function connect(root: HTMLElement): void {
  const box = h("div", { "aria-live": "polite" });
  root.append(box);

  function result(s: ConnectStatus): void {
    clear(box);
    // null = the server did not report this check (after a reload only the payment method is re-checked).
    const line = (ok: boolean | null, good: string, bad: string): HTMLElement | null =>
      ok === null ? null : h("li", { class: ok ? "ok" : "bad" }, h("span", { "aria-hidden": "true" }, ok ? "✓" : "!"), h("span", null, t(ok ? good : bad)));
    put(box,
      h("p", { class: "lead" }, t("WhatsApp is connected. Here is what we checked.")),
      h("ul", { class: "result" },
        line(s.subscribed, "Messages from your number reach the AI.", "Messages are not reaching us yet. Press Reconnect."),
        line(s.registered, "Your number is registered for sending.", "We could not confirm your number is registered for sending. If your replies fail, press Reconnect."),
        line(s.templates, "Booking reminder templates are set up.", "Reminder templates are still being approved by Meta. Reminders start once they are approved."),
        line(s.paymentMethod, "A payment method is on your WhatsApp account.", "No payment method on your WhatsApp account.")),
      s.paymentMethod !== false ? null : h("p", { class: "banner warn", role: "alert" },
        t("Add a payment method in Meta Business settings. Without it, replies inside 24 hours still work, but booking reminders and any message you start will fail."),
        " ", h("a", { href: "https://business.facebook.com/billing_hub/payment_settings", target: "_blank", rel: "noopener noreferrer" }, t("Open Meta payment settings"))),
      h("button", { type: "button", class: "btn", onclick: () => precheck(true) }, t("Reconnect")));
  }

  function precheck(again: boolean): void {
    clear(box);
    const btn = h("button", {
      type: "button", class: "btn primary wide", disabled: true, "aria-describedby": "connect-help",
      onclick: async () => {
        btn.disabled = true;
        try { result(await runEmbeddedSignup()); toast(t("WhatsApp connected")); window.dispatchEvent(new Event("owner:connected")); }
        catch (e) { toast(errText(e), true); btn.disabled = false; }
      },
    }, again ? t("Reconnect WhatsApp") : t("Connect WhatsApp"));
    const help = h("p", { id: "connect-help", class: "note", "aria-live": "polite" });
    const boxes: HTMLInputElement[] = [];
    const update = (): void => {
      const left = boxes.filter((b) => !b.checked).length;
      btn.disabled = left > 0;
      help.textContent = left ? t("Tick all {n} boxes to continue ({left} left).", { n: CHECKLIST.length, left }) : t("All set. You can connect now.");
    };
    const items = CHECKLIST.map((text, i) => {
      const cb = h("input", { type: "checkbox", id: `chk${i}`, onchange: update });
      boxes.push(cb);
      return h("li", { class: "check" }, cb, h("label", { for: `chk${i}` }, t(text)));
    });
    box.append(
      h("p", { class: "lead" }, t("You keep using the WhatsApp Business app on your phone. Before you connect, go through this list.")),
      h("fieldset", null, h("legend", null, t("Before you connect")), h("ul", { class: "checklist" }, items)),
      help, btn);
    update();
  }

  getConnectStatus().then((s) => (s.connected ? result(s) : precheck(false)), () => precheck(false));
}

// ---------- Usage ----------
export function usage(root: HTMLElement): void {
  void loadInto(root, getUsage, (u) => {
    const n = new Intl.NumberFormat(getLang());
    const tile = (label: string, value: number, hint: string): HTMLElement =>
      h("div", { class: "tile" }, h("dt", null, t(label)), h("dd", null, n.format(value)), h("small", null, hint));
    root.append(
      h("p", { class: "lead" }, t("This month ({month})", { month: u.month })),
      h("dl", { class: "tiles" },
        tile("AI replies", u.replies, t("WhatsApp {wa} · Web chat {web}", { wa: n.format(u.repliesWhatsapp), web: n.format(u.repliesWeb) })),
        tile("Free WhatsApp messages", u.waFree, t("Replies inside the 24-hour window")),
        tile("Paid WhatsApp messages", u.waBillable, t("Charged by Meta, not by us"))));
    // TODO(backend): GET /usage has no Meta cost estimate and no "free messages left"; the old tiles for them are gone.
  });
}

// ---------- Staff (people who take bookings) ----------
export function staff(root: HTMLElement): void {
  const body = h("div", { class: "sections", "aria-live": "polite" });
  root.append(h("p", { class: "lead" }, t("People customers can book with, the services they do and when they work.")), body);

  function card(p: StaffMember | null, services: Item[]): HTMLElement {
    const name = h("input", { type: "text", required: true, dir: "auto", maxlength: 80, value: p?.name || "" });
    const active = h("input", { type: "checkbox", checked: p ? p.active : true, id: `sa-${p?.id || "new"}` });
    let touched = false;
    const boxes = services.map((s) => {
      const cb = h("input", { type: "checkbox", id: `ss-${p?.id || "new"}-${s.id}`, value: s.id, checked: !!p?.itemIds?.includes(s.id), onchange: () => { touched = true; } });
      return { cb, el: h("li", { class: "check" }, cb, h("label", { for: cb.id, dir: "auto" }, s.name)) };
    });
    const save = h("button", { type: "submit", class: "btn primary" }, p ? t("Save") : t("Add person"));
    const form = h("form", {
      class: "form",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        save.disabled = true;
        try {
          await saveStaff({ ...(p ? { id: p.id } : {}), name: name.value.trim(), active: active.checked, ...(touched || !p ? { itemIds: boxes.filter((b) => b.cb.checked).map((b) => b.cb.value) } : {}) });
          toast(t("Saved"));
          load();
        } catch (err) { toast(errText(err), true); save.disabled = false; }
      },
    },
      h("fieldset", null, h("legend", { dir: "auto" }, p ? p.name : t("Add a person")),
        field(t("Name"), name),
        h("div", { class: "check" }, active, h("label", { for: active.id }, t("Takes bookings"))),
        services.length ? h("div", { class: "field" }, h("span", { class: "label" }, t("Services")), h("ul", { class: "checklist" }, boxes.map((b) => b.el)),
          h("small", { class: "hint" }, t("Leave all unticked if this person does every service."))) : null),
      save);
    if (!p) return form;
    return h("section", { class: "card" }, form,
      hoursEditor(p.hours || [], (rows) => saveStaffHours(p.id, rows), t("Working hours: {name}", { name: p.name }), t("Leave every day unticked to follow the business opening hours.")));
  }

  function load(): void {
    clear(body);
    void loadInto(body, () => Promise.all([listStaff(), getKnowledge()]), ([people, k]) => {
      const services = k.items.filter((i) => i.kind === "service");
      if (!people.length) body.append(h("p", { class: "empty" }, t("Nobody yet. Add the people customers can book with.")));
      body.append(...people.map((p) => card(p, services)), card(null, services));
    });
  }
  load();
}

// ---------- Team (who can sign in) ----------
const ROLE_LABEL: Record<Role, string> = { owner: "Owner", agent: "Team member", viewer: "View only" };

export function team(root: HTMLElement): void {
  const body = h("div", { "aria-live": "polite" });
  const email = h("input", { type: "email", required: true, autocomplete: "off", inputmode: "email", dir: "ltr" });
  const role = h("select", null, (["agent", "viewer", "owner"] as Role[]).map((r) => h("option", { value: r }, t(ROLE_LABEL[r]))));
  const btn = h("button", { type: "submit", class: "btn primary" }, t("Send invite"));
  const isOwner = getMe()?.role === "owner";
  if (!isOwner) { root.append(h("p", { class: "empty" }, t("Only the account owner can see and change the team."))); return; }
  put(root,
    h("p", { class: "lead" }, t("People who can sign in to this inbox.")), body,
    isOwner ? h("form", {
      class: "form",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        btn.disabled = true;
        try { await inviteMember(email.value.trim(), role.value as Role); toast(t("Invite sent")); email.value = ""; load(); }
        catch (err) { toast(errText(err), true); }
        btn.disabled = false;
      },
    }, h("fieldset", null, h("legend", null, t("Invite someone")),
      field(t("Email address"), email),
      field(t("Role"), role, t("Team members reply to customers. View only can read. Owners can change everything. Inviting someone who is already in the team changes their role.")), btn)) : null);

  async function remove(m: Member): Promise<void> {
    if (!confirm(t("Remove {name}? They are signed out and can no longer open this inbox.", { name: m.name }))) return;
    try { await removeMember(m); toast(t("Removed")); load(); } catch (e) { toast(errText(e), true); }
  }
  function load(): void {
    clear(body);
    void loadInto(body, listTeam, (list) => {
      const mine = getMe()?.email;
      body.append(h("ul", { class: "list" }, list.map((m) => h("li", { class: "row" },
        h("span", { class: "row-top" }, h("strong", { dir: "auto" }, m.name), h("span", { class: "badges" },
          h("span", { class: "badge" }, t(ROLE_LABEL[m.role])), m.pending ? h("span", { class: "badge warn" }, t("Invited")) : null)),
        h("span", { class: "row-text", dir: "ltr" }, m.email),
        isOwner && m.email !== mine ? h("span", { class: "toolbar" }, h("button", { type: "button", class: "btn small danger", "aria-label": `${t("Remove")} ${m.name}`, onclick: () => void remove(m) }, t("Remove"))) : null))));
    });
  }
  load();
}

// ---------- Billing ----------
const PLAN_STATUS: Record<string, string> = { trialing: "Free trial", active: "Active", paused: "Paused", past_due: "Payment failed", cancelled: "Cancelled" };
export const isPaused = (status: string | undefined): boolean => status === "paused" || status === "past_due" || status === "cancelled";

export function billing(root: HTMLElement): void {
  void loadInto(root, getBilling, (b) => {
    const n = new Intl.NumberFormat(getLang());
    const trialEnds = getMe()?.plan?.trialEndsAt;
    const pct = b.limit > 0 ? Math.min(100, Math.round((b.replies / b.limit) * 100)) : 0;
    put(root,
      isPaused(b.status) ? h("p", { class: "banner warn", role: "alert" }, t("AI replies are paused. Customers still reach you, and you can reply yourself. Upgrade to switch the AI back on.")) : null,
      h("dl", { class: "tiles" },
        h("div", { class: "tile" }, h("dt", null, t("Plan")), h("dd", null, b.plan || "–"), h("small", null, t(PLAN_STATUS[b.status] || b.status),
          b.status === "trialing" && trialEnds ? ` · ${t("ends {date}", { date: dateTime(trialEnds) })}` : ""))),
      h("div", { class: "card" },
        h("label", { for: "usage-bar" }, t("AI replies this month")),
        h("progress", { id: "usage-bar", max: 100, value: pct, class: pct >= 90 ? "high" : "" }),
        h("p", { class: "note" }, b.limit > 0 ? t("{used} of {limit} used ({pct}%)", { used: n.format(b.replies), limit: n.format(b.limit), pct }) : n.format(b.replies))),
      b.upgrades.length ? h("div", { class: "card" }, h("h2", null, t("Upgrade plan")), h("ul", { class: "list plans" }, b.upgrades.map((u) => h("li", { class: "row" },
        h("span", { class: "row-top" }, h("strong", null, u.name), h("span", null, t("${price} a month", { price: u.priceUsd }))),
        h("span", { class: "row-text" }, t("{n} AI replies a month", { n: n.format(u.repliesPerMonth) })),
        h("a", { class: "btn primary", href: u.url!, target: "_blank", rel: "noopener noreferrer" }, t("Choose {name}", { name: u.name }))))))
        : b.checkoutUrl ? h("a", { class: "btn primary", href: b.checkoutUrl, target: "_blank", rel: "noopener noreferrer" }, t("Upgrade plan"))
          : h("p", { class: "note" }, getMe()?.role === "owner" ? t("To change your plan, contact us.") : t("Only the account owner can change the plan.")));
  });
}

// ---------- Simulator ----------
/** The tenant's own widget in test mode, inside a frame so its storage key and layout stay apart from the app. */
export function simulator(root: HTMLElement): void {
  const key = getMe()?.widgetKey || meta("widget-key");
  root.append(h("p", { class: "lead" }, t("Chat with your AI the way a website visitor would.")));
  if (!key || !/^[\w-]{1,80}$/.test(key)) {
    root.append(h("p", { class: "empty" }, isMock ? t("The simulator needs a live account. In this demo there is no chat server to talk to.") : t("Your website chat is not set up yet, so there is nothing to test.")));
    return;
  }
  const base = ORIGIN || location.origin;
  const lang = getLang();
  const frame = h("iframe", { class: "sim", title: t("Chat simulator") });
  // Every value is ours: the key matched [\w-]+, the origin is this app's own configuration.
  frame.srcdoc = `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>`
    + `<body><script src="${base}/widget.js" data-key="${key}" data-test="1" data-lang="${lang}"></script></body></html>`;
  const snippet = `<script src="${base}/widget.js" data-key="${key}" async></script>`;
  root.append(frame,
    h("div", { class: "card" }, h("h2", null, t("Add the chat to your website")), h("p", { class: "note" }, t("Paste this line before </body> on every page.")),
      h("pre", { dir: "ltr", tabIndex: 0 }, snippet),
      h("button", { type: "button", class: "btn small", onclick: () => { void navigator.clipboard?.writeText(snippet).then(() => toast(t("Copied"))); } }, t("Copy"))));
}

// ---------- More (phones) ----------
export const MORE_LINKS: [string, string][] = [
  ["staff", "Staff"], ["team", "Team"], ["billing", "Billing"], ["usage", "Usage"], ["settings", "Settings"],
  ["connect", "Connect WhatsApp"], ["simulator", "Simulator"], ["setup", "Setup guide"],
];

export function more(root: HTMLElement, onSignedOut: () => void, rerender: () => void): void {
  const me = getMe();
  root.append(
    h("ul", { class: "list" }, MORE_LINKS.map(([r, label]) => h("li", null, h("a", { class: "row", href: `#/${r}` }, h("strong", null, t(label)))))),
    h("p", { class: "note", dir: "auto" }, me ? t("Signed in as {name} ({role})", { name: me.name, role: t(ROLE_LABEL[me.role]) }) : ""),
    h("div", { class: "toolbar" }, langSwitch(rerender),
      h("button", { type: "button", class: "btn", onclick: async () => { await logout(); onSignedOut(); } }, t("Sign out"))));
}
