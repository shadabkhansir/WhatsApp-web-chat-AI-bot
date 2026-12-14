// Inbox list and single conversation view, both updated live from the WebSocket.

import { createLinkCode, getConversation, listConversations, onLive, sendReply, setMode as apiSetMode } from "./api";
import { clear, errText, h, timeOnly, timeShort, toast } from "./dom";
import { t } from "./i18n";
import type { Conversation, Filter, Message, Mode } from "./types";

const FILTERS: [Filter, string][] = [["needs_person", "Needs a person"], ["agent", "AI handling"], ["all", "All"]];
let filter: Filter = "needs_person";

const MODE_LABEL: Record<Mode, string> = { agent: "AI handling", human: "Person replying", paused: "Paused" };
const CHANNEL_LABEL = { whatsapp: "WhatsApp", web: "Web chat" };

export function inboxList(root: HTMLElement): () => void {
  let list: Conversation[] = [];
  let delayed = false;
  let reloadTimer = 0;
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": t("Conversation filter") });
  const body = h("div", { id: "inbox-list", role: "tabpanel", "aria-live": "polite" });
  root.append(tabs, body);

  function drawTabs(): void {
    clear(tabs);
    for (const [f, label] of FILTERS) {
      tabs.append(h("button", {
        type: "button", role: "tab", "aria-selected": String(f === filter), "aria-controls": "inbox-list",
        onclick: () => { filter = f; drawTabs(); void load(); },
      }, t(label)));
    }
  }

  function draw(): void {
    clear(body);
    if (delayed) body.append(h("p", { class: "banner warn", role: "status" }, t("AI replies are delayed right now. Customers may wait longer than usual.")));
    if (!list.length) {
      body.append(h("p", { class: "empty" }, filter === "needs_person" ? t("Nobody is waiting for a person. The AI is handling the rest.") : t("No conversations here yet.")));
      return;
    }
    const ul = h("ul", { class: "list" });
    for (const c of [...list].sort((a, b) => b.lastAt - a.lastAt)) {
      ul.append(h("li", null, h("a", { class: "row", href: `#/inbox/${encodeURIComponent(c.id)}` },
        h("span", { class: "row-top" },
          h("strong", { dir: "auto" }, c.contactName),
          c.lastAt ? h("time", null, timeShort(c.lastAt)) : null),
        h("span", { class: "row-text", dir: "auto" }, c.lastText),
        h("span", { class: "badges" },
          h("span", { class: `badge ${c.channel}` }, t(CHANNEL_LABEL[c.channel])),
          c.needsPerson ? h("span", { class: "badge warn" }, t("Needs a person")) : h("span", { class: `badge ${c.mode}` }, t(MODE_LABEL[c.mode]))))));
    }
    body.append(ul);
  }

  async function load(): Promise<void> {
    body.setAttribute("aria-busy", "true");
    try {
      const r = await listConversations(filter);
      list = r.conversations;
      delayed = r.repliesDelayed;
      draw();
    } catch (e) {
      clear(body);
      body.append(h("p", { class: "empty error" }, errText(e)));
    }
    body.removeAttribute("aria-busy");
  }

  drawTabs();
  void load();

  // The server pushes small events, not whole rows, so the list is re-read (at most once a second).
  const off = onLive(() => {
    clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(() => void load(), 1000);
  });
  return () => { clearTimeout(reloadTimer); off(); };
}

const AUTHOR_LABEL: Record<Message["author"], string> = {
  customer: "Customer", agent: "AI", staff: "Staff", app: "WhatsApp app", system: "System",
};
const STATUS_LABEL: Record<string, string> = { queued: "sending", sent: "sent", delivered: "delivered", read: "read", failed: "not sent" };

export function conversationView(root: HTMLElement, id: string): () => void {
  let conv: Conversation | null = null;
  const seen = new Map<string, { m: Message; el: HTMLElement }>();
  const optimistic: { text: string; el: HTMLElement }[] = [];

  const title = h("h2", { dir: "auto" }, t("Conversation"));
  const badges = h("span", { class: "badges" });
  const head = h("div", { class: "conv-head" }, h("a", { href: "#/inbox", class: "back", "aria-label": t("Back to inbox") }, `‹ ${t("Inbox")}`), h("div", null, title, badges));
  const log = h("div", { class: "log", role: "log", "aria-live": "polite", "aria-label": t("Messages"), tabIndex: 0 });
  const handBack = h("button", { type: "button", class: "btn", onclick: () => void setMode("agent") }, t("Hand back to AI"));
  const pause = h("button", { type: "button", class: "btn", onclick: () => void setMode("paused") }, t("Pause"));
  const waLink = h("button", { type: "button", class: "btn", hidden: true, onclick: () => void sendWaLink() }, t("Send WhatsApp link"));
  const actions = h("div", { class: "conv-actions" }, handBack, pause, waLink);
  const input = h("textarea", { id: "reply", rows: 2, dir: "auto", required: true, maxlength: 4000, "aria-describedby": "reply-note" });
  const send = h("button", { type: "submit", class: "btn primary" }, t("Send"));
  const note = h("p", { id: "reply-note", class: "note" }, t("Replying pauses the AI for this chat"));
  const form = h("form", { class: "reply", onsubmit: (e: Event) => { e.preventDefault(); void reply(); } },
    h("label", { for: "reply" }, t("Your reply")), note, h("div", { class: "reply-row" }, input, send));
  root.append(h("div", { class: "conv" }, head, log, actions, form));

  function drawHead(): void {
    if (!conv) return;
    title.textContent = conv.contactName;
    clear(badges);
    badges.append(h("span", { class: `badge ${conv.channel}` }, t(CHANNEL_LABEL[conv.channel])), h("span", { class: `badge ${conv.mode}` }, t(MODE_LABEL[conv.mode])));
    if (conv.needsPerson) badges.append(h("span", { class: "badge warn" }, t("Needs a person")));
    handBack.disabled = conv.mode === "agent" && !conv.needsPerson;
    pause.disabled = conv.mode === "paused";
    waLink.hidden = conv.channel !== "web";
    note.textContent = conv.mode === "agent" ? t("Replying pauses the AI for this chat") : t("The AI is not replying in this chat. Use “Hand back to AI” when you are done.");
  }

  function bubble(m: Message, pending = false): HTMLElement {
    if (m.author === "system") return h("p", { class: "sys", dir: "auto" }, m.text);
    const label = m.author === "customer" ? conv?.contactName || t(AUTHOR_LABEL.customer) : t(AUTHOR_LABEL[m.author]);
    const status = pending ? "queued" : m.status;
    return h("div", { class: `msg ${m.direction} ${m.author}${pending ? " pending" : ""}${status === "failed" ? " failed" : ""}` },
      h("span", { class: "who" }, label),
      h("p", { dir: "auto" }, m.text || `[${m.kind}]`),
      h("time", null, timeOnly(m.at), m.direction === "out" && status ? ` · ${t(STATUS_LABEL[status] || status)}` : ""));
  }

  function append(m: Message): void {
    const old = seen.get(m.id);
    if (old) { // the POST answer and the pushed copy are the same message; the later one wins
      const el = bubble(m);
      old.el.replaceWith(el);
      seen.set(m.id, { m, el });
      return;
    }
    if (m.author === "staff") {
      const i = optimistic.findIndex((o) => o.text === m.text);
      if (i >= 0) optimistic.splice(i, 1)[0]!.el.remove();
    }
    const el = bubble(m);
    seen.set(m.id, { m, el });
    log.append(el);
    log.scrollTop = log.scrollHeight;
  }

  async function load(): Promise<void> {
    try {
      const r = await getConversation(id);
      conv = r.conversation;
      drawHead();
      r.messages.forEach(append);
    } catch (e) {
      log.append(h("p", { class: "empty error" }, errText(e)));
    }
  }

  async function reply(): Promise<void> {
    const text = input.value.trim();
    if (!text) return;
    const el = bubble({ id: "", seq: 0, direction: "out", author: "staff", kind: "text", text, at: Date.now(), status: "queued" }, true);
    const entry = { text, el };
    optimistic.push(entry);
    log.append(el);
    log.scrollTop = log.scrollHeight;
    input.value = "";
    send.disabled = true;
    try {
      append(await sendReply(id, text));
      if (conv) { conv.mode = "human"; conv.needsPerson = false; drawHead(); }
    } catch (e) {
      const i = optimistic.indexOf(entry);
      if (i >= 0) optimistic.splice(i, 1);
      el.remove();
      input.value = text; // nothing is lost: the text goes back in the box
      toast(`${t("Not sent.")} ${errText(e)}`, true);
    }
    send.disabled = false;
    input.focus();
  }

  async function setMode(mode: Mode): Promise<void> {
    try {
      await apiSetMode(id, mode);
      if (conv) { conv.mode = mode; if (mode === "agent") conv.needsPerson = false; drawHead(); }
      toast(mode === "agent" ? t("The AI is handling this chat again") : t("Paused. Nobody replies until you hand it back."));
    } catch (e) {
      toast(errText(e), true);
    }
  }

  /** Web chat only: a one-time code moves the chat to WhatsApp. The text goes in the reply box so a person reads it before sending. */
  async function sendWaLink(): Promise<void> {
    waLink.disabled = true;
    try {
      const { code, waUrl } = await createLinkCode(id);
      input.value = waUrl
        ? t("Continue this chat on WhatsApp: {url} (the code {code} is already filled in, just press send).", { url: waUrl, code })
        : t("To continue on WhatsApp, send the code {code} to our WhatsApp number.", { code });
      input.focus();
      toast(t("Link added to your reply. Check it, then press Send. The code works for 15 minutes."));
    } catch (e) { toast(errText(e), true); }
    waLink.disabled = false;
  }

  void load();

  return onLive((e) => {
    if (e.conversationId !== id) return;
    if (e.type === "message") append(e.message);
    else if (e.type === "status") { const s = seen.get(e.messageId); if (s) append({ ...s.m, status: e.status }); }
    else if (conv) {
      if (e.type === "mode") conv.mode = e.mode; else conv.needsPerson = true;
      drawHead();
    }
  });
}
