// Inbox list and single conversation view, both updated live from the WebSocket.

import { api, get, onLive } from "./api";
import { clear, errText, h, timeOnly, timeShort, toast } from "./dom";
import type { Conversation, Filter, Message, Mode } from "./types";

const FILTERS: [Filter, string][] = [["needs_person", "Needs a person"], ["agent", "AI handling"], ["all", "All"]];
let filter: Filter = "needs_person";

const MODE_LABEL: Record<Mode, string> = { agent: "AI handling", human: "Person replying", paused: "Paused" };
const CHANNEL_LABEL = { whatsapp: "WhatsApp", web: "Web chat" };

function matches(c: Conversation, f: Filter): boolean {
  return f === "needs_person" ? c.needsPerson : f === "agent" ? c.mode === "agent" && !c.needsPerson : true;
}

export function inboxList(root: HTMLElement): () => void {
  let list: Conversation[] = [];
  const tabs = h("div", { class: "tabs", role: "tablist", "aria-label": "Conversation filter" });
  const body = h("div", { id: "inbox-list", role: "tabpanel", "aria-live": "polite" });
  root.append(tabs, body);

  function drawTabs(): void {
    clear(tabs);
    for (const [f, label] of FILTERS) {
      tabs.append(h("button", {
        type: "button", role: "tab", "aria-selected": String(f === filter), "aria-controls": "inbox-list",
        onclick: () => { filter = f; drawTabs(); void load(); },
      }, label));
    }
  }

  function draw(): void {
    clear(body);
    if (!list.length) {
      body.append(h("p", { class: "empty" }, filter === "needs_person" ? "Nobody is waiting for a person. The AI is handling the rest." : "No conversations here yet."));
      return;
    }
    const ul = h("ul", { class: "list" });
    for (const c of [...list].sort((a, b) => +new Date(b.lastAt) - +new Date(a.lastAt))) {
      ul.append(h("li", null, h("a", { class: "row", href: `#/inbox/${encodeURIComponent(c.id)}` },
        h("span", { class: "row-top" },
          h("strong", { dir: "auto" }, c.contactName),
          h("time", null, timeShort(c.lastAt))),
        h("span", { class: "row-text", dir: "auto" }, c.lastText),
        h("span", { class: "badges" },
          h("span", { class: `badge ${c.channel}` }, CHANNEL_LABEL[c.channel]),
          c.needsPerson ? h("span", { class: "badge warn" }, "Needs a person") : h("span", { class: `badge ${c.mode}` }, MODE_LABEL[c.mode])))));
    }
    body.append(ul);
  }

  async function load(): Promise<void> {
    body.setAttribute("aria-busy", "true");
    try {
      list = (await get<{ conversations: Conversation[] }>(`/api/t/conversations?filter=${filter}`)).conversations;
      draw();
    } catch (e) {
      clear(body);
      body.append(h("p", { class: "empty error" }, errText(e)));
    }
    body.removeAttribute("aria-busy");
  }

  drawTabs();
  void load();

  return onLive((e) => {
    if (e.type !== "conversation") return;
    list = list.filter((c) => c.id !== e.conversation.id);
    if (matches(e.conversation, filter)) list.push(e.conversation);
    draw();
  });
}

const AUTHOR_LABEL: Record<Message["author"], string> = {
  customer: "Customer", agent: "AI", staff: "Staff", app: "WhatsApp app", system: "System",
};

export function conversationView(root: HTMLElement, id: string): () => void {
  let conv: Conversation | null = null;
  const seen = new Set<string>();
  const optimistic: { text: string; el: HTMLElement }[] = [];

  const title = h("h2", { dir: "auto" }, "Conversation");
  const badges = h("span", { class: "badges" });
  const head = h("div", { class: "conv-head" }, h("a", { href: "#/inbox", class: "back", "aria-label": "Back to inbox" }, "‹ Inbox"), h("div", null, title, badges));
  const log = h("div", { class: "log", role: "log", "aria-live": "polite", "aria-label": "Messages", tabIndex: 0 });
  const handBack = h("button", { type: "button", class: "btn", onclick: () => void setMode("agent") }, "Hand back to AI");
  const pause = h("button", { type: "button", class: "btn", onclick: () => void setMode("paused") }, "Pause");
  const actions = h("div", { class: "conv-actions" }, handBack, pause);
  const input = h("textarea", { id: "reply", rows: 2, dir: "auto", required: true, maxlength: 4000, "aria-describedby": "reply-note" });
  const send = h("button", { type: "submit", class: "btn primary" }, "Send");
  const note = h("p", { id: "reply-note", class: "note" }, "Replying pauses the AI for this chat");
  const form = h("form", { class: "reply", onsubmit: (e: Event) => { e.preventDefault(); void reply(); } },
    h("label", { for: "reply" }, "Your reply"), note, h("div", { class: "reply-row" }, input, send));
  root.append(h("div", { class: "conv" }, head, log, actions, form));

  function drawHead(): void {
    if (!conv) return;
    title.textContent = conv.contactName;
    clear(badges);
    badges.append(h("span", { class: `badge ${conv.channel}` }, CHANNEL_LABEL[conv.channel]), h("span", { class: `badge ${conv.mode}` }, MODE_LABEL[conv.mode]));
    if (conv.needsPerson) badges.append(h("span", { class: "badge warn" }, "Needs a person"));
    handBack.disabled = conv.mode === "agent" && !conv.needsPerson;
    pause.disabled = conv.mode === "paused";
    note.textContent = conv.mode === "agent" ? "Replying pauses the AI for this chat" : "The AI is not replying in this chat. Use “Hand back to AI” when you are done.";
  }

  function bubble(m: Message, pending = false): HTMLElement {
    if (m.author === "system") return h("p", { class: "sys", dir: "auto" }, m.text);
    const label = m.author === "customer" ? conv?.contactName || AUTHOR_LABEL.customer : AUTHOR_LABEL[m.author];
    return h("div", { class: `msg ${m.direction} ${m.author}${pending ? " pending" : ""}` },
      h("span", { class: "who" }, label),
      h("p", { dir: "auto" }, m.text || `[${m.kind}]`),
      h("time", null, timeOnly(m.at), m.direction === "out" && m.status ? ` · ${pending ? "sending" : m.status}` : ""));
  }

  function append(m: Message): void {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    if (m.author === "staff") {
      const i = optimistic.findIndex((o) => o.text === m.text);
      if (i >= 0) optimistic.splice(i, 1)[0]!.el.remove();
    }
    log.append(bubble(m));
    log.scrollTop = log.scrollHeight;
  }

  async function load(): Promise<void> {
    try {
      const [all, msgs] = await Promise.all([
        get<{ conversations: Conversation[] }>("/api/t/conversations?filter=all"),
        get<{ messages: Message[] }>(`/api/t/conversations/${encodeURIComponent(id)}/messages`),
      ]);
      conv = all.conversations.find((c) => c.id === id) || null;
      drawHead();
      msgs.messages.forEach(append);
    } catch (e) {
      log.append(h("p", { class: "empty error" }, errText(e)));
    }
  }

  async function reply(): Promise<void> {
    const text = input.value.trim();
    if (!text) return;
    const el = bubble({ id: "", direction: "out", author: "staff", kind: "text", text, at: Date.now(), status: "sending" }, true);
    const entry = { text, el };
    optimistic.push(entry);
    log.append(el);
    log.scrollTop = log.scrollHeight;
    input.value = "";
    send.disabled = true;
    try {
      await api("POST", `/api/t/conversations/${encodeURIComponent(id)}/messages`, { text });
      el.classList.remove("pending");
      if (conv) { conv.mode = conv.mode === "agent" ? "human" : conv.mode; conv.needsPerson = false; drawHead(); }
    } catch (e) {
      const i = optimistic.indexOf(entry);
      if (i >= 0) optimistic.splice(i, 1);
      el.remove();
      input.value = text; // nothing is lost: the text goes back in the box
      toast(`Not sent. ${errText(e)}`, true);
    }
    send.disabled = false;
    input.focus();
  }

  async function setMode(mode: Mode): Promise<void> {
    try {
      await api("POST", `/api/t/conversations/${encodeURIComponent(id)}/mode`, { mode });
      if (conv) { conv.mode = mode; if (mode === "agent") conv.needsPerson = false; drawHead(); }
      toast(mode === "agent" ? "The AI is handling this chat again" : "Paused. Nobody replies until you hand it back.");
    } catch (e) {
      toast(errText(e), true);
    }
  }

  void load();

  return onLive((e) => {
    if (e.type === "message" && e.conversationId === id) append(e.message);
    else if (e.type === "conversation" && e.conversation.id === id) { conv = e.conversation; drawHead(); }
  });
}
