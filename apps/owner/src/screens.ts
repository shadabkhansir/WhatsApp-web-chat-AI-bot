// The smaller screens: login, calendar, leads, settings, connect WhatsApp, usage, more.

import { api, get, getSession, isMock, logout, requestLink, verify } from "./api";
import { dateTime, dayLong, errText, field, h, timeOnly, toast } from "./dom";
import type { Booking, Lead, Settings, Usage } from "./types";

async function loadInto<T>(root: HTMLElement, path: string, draw: (data: T) => void): Promise<void> {
  const busy = h("p", { class: "empty", role: "status" }, "Loading…");
  root.append(busy);
  try { const data = await get<T>(path); busy.remove(); draw(data); }
  catch (e) { busy.textContent = errText(e); busy.classList.add("error"); }
}

// ---------- Login ----------
export function login(root: HTMLElement, onDone: () => void): void {
  const email = h("input", { type: "email", required: true, autocomplete: "email", inputmode: "email" });
  const msg = h("p", { role: "status", "aria-live": "polite", class: "note" });
  const btn = h("button", { type: "submit", class: "btn primary wide" }, "Email me a sign-in link");
  root.append(h("div", { class: "login" },
    h("h1", null, "Sign in"),
    h("p", null, "We email you a link. No password needed."),
    h("form", {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          await requestLink(email.value.trim());
          msg.textContent = "Check your email. The link signs you in on this device.";
          if (isMock) { await verify("mock"); onDone(); }
        } catch (err) { msg.textContent = errText(err); }
        btn.disabled = false;
      },
    }, field("Email address", email), btn, msg)));

  // Magic link: ?token=… in the query string or after the hash route.
  const fromHash = location.hash.includes("?") ? new URLSearchParams(location.hash.split("?")[1]) : null;
  const token = new URLSearchParams(location.search).get("token") || fromHash?.get("token");
  if (token) {
    msg.textContent = "Signing you in…";
    // Drop the one-time token from the address bar and history straight away.
    const url = new URL(location.href);
    url.searchParams.delete("token");
    url.hash = "#/login";
    history.replaceState(null, "", url);
    verify(token).then(onDone, (e) => { msg.textContent = `That link did not work (${errText(e)}). Ask for a new one.`; });
  }
}

// ---------- Calendar ----------
export function calendar(root: HTMLElement): void {
  const from = new Date().setHours(0, 0, 0, 0);
  const to = from + 14 * 86_400_000;
  root.append(h("p", { class: "lead" }, "Bookings for the next 14 days."));
  void loadInto<{ bookings: Booking[] }>(root, `/api/t/bookings?from=${from}&to=${to}`, ({ bookings }) => {
    if (!bookings.length) { root.append(h("p", { class: "empty" }, "No bookings in the next 14 days.")); return; }
    const days = new Map<string, Booking[]>();
    for (const b of [...bookings].sort((a, c) => +new Date(a.startAt) - +new Date(c.startAt))) {
      const key = dayLong(b.startAt);
      days.set(key, [...(days.get(key) || []), b]);
    }
    for (const [day, list] of days) {
      root.append(h("section", { class: "day" }, h("h2", null, day), h("ul", { class: "list" }, list.map((b) =>
        h("li", { class: "row" },
          h("span", { class: "row-top" }, h("strong", null, `${timeOnly(b.startAt)} – ${timeOnly(b.endAt)}`), h("span", { class: `badge ${b.status}` }, b.status)),
          h("span", { dir: "auto" }, b.itemName),
          h("span", { class: "row-text", dir: "auto" }, `${b.contactName} · with ${b.staffName}`))))));
    }
  });
}

// ---------- Leads ----------
export function leads(root: HTMLElement): void {
  void loadInto<{ leads: Lead[] }>(root, "/api/t/leads", ({ leads: list }) => {
    if (!list.length) { root.append(h("p", { class: "empty" }, "No leads yet. When the AI collects someone's details, they show up here.")); return; }
    root.append(h("ul", { class: "list" }, list.map((l) =>
      h("li", { class: "row" },
        h("span", { class: "row-top" }, h("strong", { dir: "auto" }, l.contactName), h("time", null, dateTime(l.createdAt))),
        h("dl", { class: "kv" }, Object.entries(l.data || {}).map(([k, v]) => [h("dt", null, k), h("dd", { dir: "auto" }, String(v))])),
        h("span", { class: "badges" }, h("span", { class: `badge ${l.status}` }, l.status))))));
  });
}

// ---------- Settings ----------
const lines = (s: string): string[] => s.split("\n").map((x) => x.trim()).filter(Boolean);

export function settings(root: HTMLElement): void {
  void loadInto<Settings>(root, "/api/t/settings", (s) => {
    const name = h("input", { type: "text", required: true, dir: "auto", value: s.businessName, autocomplete: "organization" });
    const tz = h("input", { type: "text", required: true, value: s.timezone, list: "tz-list" });
    const zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") || [];
    const langs = h("input", { type: "text", value: s.languages.join(", ") });
    const instr = h("textarea", { rows: 5, dir: "auto" }, s.instructions);
    const topics = h("textarea", { rows: 4, dir: "auto" }, s.alwaysHandoverTopics.join("\n"));
    const replies = h("textarea", { rows: 4, dir: "auto" }, s.autoReplies.join("\n"));
    const save = h("button", { type: "submit", class: "btn primary" }, "Save settings");
    root.append(h("form", {
      class: "form",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        save.disabled = true;
        const body: Settings = {
          businessName: name.value.trim(), timezone: tz.value.trim(), instructions: instr.value.trim(),
          languages: langs.value.split(",").map((x) => x.trim()).filter(Boolean),
          alwaysHandoverTopics: lines(topics.value), autoReplies: lines(replies.value),
        };
        try { await api("PUT", "/api/t/settings", body); toast("Settings saved"); }
        catch (err) { toast(errText(err), true); }
        save.disabled = false;
      },
    },
      h("fieldset", null, h("legend", null, "Business profile"),
        field("Business name", name),
        field("Time zone", tz, "For example Asia/Dubai. Bookings and opening hours use it."),
        h("datalist", { id: "tz-list" }, zones.map((z) => h("option", { value: z }))),
        field("Languages the AI replies in", langs, "Language codes separated by commas, for example en, ar"),
        field("How the AI should talk", instr, "Tone and house rules, in your own words.")),
      h("fieldset", null, h("legend", null, "Always hand over to a person"),
        field("Topics", topics, "One per line. The AI stops and calls a person when a customer raises one of these.")),
      h("fieldset", null, h("legend", null, "Saved auto-replies"),
        field("Greeting, away and quick-reply texts", replies, "One per line, exactly as saved in your WhatsApp Business app, so the AI does not mistake them for you taking over a chat.")),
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

export function connect(root: HTMLElement): void {
  const btn = h("button", {
    type: "button", class: "btn primary wide", disabled: true, "aria-describedby": "connect-help",
    onclick: () => {
      // TODO: Meta Embedded Signup (coexistence). Load the Facebook SDK, call FB.login with the config id,
      // and POST the returned code to the server. The server binds the OAuth state to this session and
      // asks Meta which WABA and numbers the token covers; nothing the browser sends is trusted.
      toast("Connecting to WhatsApp is not available yet.", true);
    },
  }, "Connect WhatsApp");
  const help = h("p", { id: "connect-help", class: "note", "aria-live": "polite" });
  const boxes: HTMLInputElement[] = [];
  const update = (): void => {
    const left = boxes.filter((b) => !b.checked).length;
    btn.disabled = left > 0;
    help.textContent = left ? `Tick all ${CHECKLIST.length} boxes to continue (${left} left).` : "All set. You can connect now.";
  };
  const items = CHECKLIST.map((text, i) => {
    const box = h("input", { type: "checkbox", id: `chk${i}`, onchange: update });
    boxes.push(box);
    return h("li", { class: "check" }, box, h("label", { for: `chk${i}` }, text));
  });
  root.append(
    h("p", { class: "lead" }, "You keep using the WhatsApp Business app on your phone. Before you connect, go through this list."),
    h("fieldset", null, h("legend", null, "Before you connect"), h("ul", { class: "checklist" }, items)),
    help, btn);
  update();
}

// ---------- Usage ----------
export function usage(root: HTMLElement): void {
  void loadInto<Usage>(root, "/api/t/usage", (u) => {
    const n = new Intl.NumberFormat();
    const usd = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
    const tile = (label: string, value: string, hint: string): HTMLElement =>
      h("div", { class: "tile" }, h("dt", null, label), h("dd", null, value), h("small", null, hint));
    root.append(h("dl", { class: "tiles" },
      tile("AI replies used", n.format(u.replies), "This month"),
      tile("Free WhatsApp messages left", n.format(u.freeMessagesLeft), "This month"),
      tile("Estimated Meta cost", usd.format(u.estimatedMetaCostUsd), "Charged by Meta, not by us")));
  });
}

// ---------- More (phones) ----------
export function more(root: HTMLElement, onSignedOut: () => void): void {
  const s = getSession();
  root.append(
    h("ul", { class: "list" },
      ...[["#/settings", "Settings"], ["#/connect", "Connect WhatsApp"], ["#/usage", "Usage"]].map(([href, label]) =>
        h("li", null, h("a", { class: "row", href }, h("strong", null, label))))),
    h("p", { class: "note" }, s ? `Signed in as ${s.name} (${s.role})` : ""),
    h("button", { type: "button", class: "btn", onclick: async () => { await logout(); onSignedOut(); } }, "Sign out"));
}
