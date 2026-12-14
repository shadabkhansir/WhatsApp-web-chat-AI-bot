// Web chat widget. One script tag, Shadow DOM, no dependencies.
// <script src="https://API_ORIGIN/widget.js" data-key="WIDGET_KEY" async></script>
// Everything the server sends is rendered with textContent: it is data, never markup.
//
// Server contract (src/edge/widget.ts):
//   POST /widget/session {widgetKey, token?, turnstileToken?}      -> {token, expiresAt}; 403 turnstile_* asks for a challenge
//   POST /widget/message {visitorToken, clientMessageId, text, payloadId?} -> {ok, token, expiresAt}
//   GET  /widget/messages?token=&after=                            -> {messages: VisitorMessage[]}
//   POST /widget/link {visitorToken}                               -> {code, waUrl?}
//   GET  /widget/ws?token=   (only once a conversation exists)     -> {type:"message", message, content}
// Any response may carry a refreshed token (`visitorToken` or `token`); it always replaces the stored one.

export {}; // module scope, so names here do not clash with DOM globals

interface Btn { id: string; title: string }
interface Row extends Btn { description?: string }
interface Msg {
  id: string;
  author: string;
  kind: "text" | "buttons" | "list";
  text: string;
  buttons?: Btn[];
  rows?: Row[];
  at: number | string;
  clientMessageId?: string;
}
interface Pending { el: HTMLElement; body: Record<string, string>; text: string; busy?: boolean }
interface Queued { c: string; t: string; p?: string }
interface Turnstile { render(el: HTMLElement, o: Record<string, unknown>): unknown }
const WA = /^https:\/\/(wa\.me|api\.whatsapp\.com)\//; // only WhatsApp links are accepted, so a bad payload cannot plant another URL

const script = document.currentScript as HTMLScriptElement | null;

const STR = {
  en: {
    open: "Open chat", close: "Close chat", title: "Chat with us", placeholder: "Type a message",
    send: "Send", sending: "Sending", failed: "Not sent. Tap to retry.", typing: "Typing",
    wa: "Continue on WhatsApp", offline: "Reconnecting…", error: "Chat is unavailable right now. Try again.",
    retry: "Try again", choose: "Choose an option", waOpen: "Open WhatsApp", waCode: "Send this code to us on WhatsApp:",
    queued: "Will send when you are back online", verify: "Checking you are not a robot…", unread: "new messages",
  },
  ar: {
    open: "افتح المحادثة", close: "أغلق المحادثة", title: "تحدث معنا", placeholder: "اكتب رسالة",
    send: "إرسال", sending: "جارٍ الإرسال", failed: "لم تُرسل. اضغط لإعادة المحاولة.", typing: "يكتب",
    wa: "المتابعة على واتساب", offline: "جارٍ إعادة الاتصال…", error: "المحادثة غير متاحة الآن. حاول مرة أخرى.",
    retry: "حاول مرة أخرى", choose: "اختر خيارًا", waOpen: "افتح واتساب", waCode: "أرسل لنا هذا الرمز على واتساب:",
    queued: "ستُرسل عند عودة الاتصال", verify: "نتحقق أنك لست روبوتًا…", unread: "رسائل جديدة",
  },
};

const CSS = `
:host{all:initial;position:fixed;inset-block-end:16px;inset-inline-end:16px;z-index:2147483000;
font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",sans-serif;color:#17211c;
--a:#0b7a55;--bg:#fff;--mu:#5d6b64;--ln:#dfe5e1;--in:#eef2ef}
*{box-sizing:border-box}
button{font:inherit;color:inherit;cursor:pointer}
:focus-visible{outline:3px solid #f2a200;outline-offset:2px}
.l{width:56px;height:56px;border-radius:50%;border:0;background:var(--a);color:#fff;display:grid;place-items:center;
box-shadow:0 4px 14px rgba(0,0,0,.25);position:relative}
.l svg{width:26px;height:26px;fill:currentColor}
.n{position:absolute;inset-block-start:-2px;inset-inline-end:-2px;min-width:20px;height:20px;border-radius:10px;
background:#c62828;color:#fff;font-size:12px;font-weight:600;display:grid;place-items:center;padding:0 5px}
.p{position:absolute;inset-block-end:68px;inset-inline-end:0;width:min(380px,calc(100vw - 32px));
height:min(560px,calc(100vh - 100px));height:min(560px,calc(100dvh - 100px));background:var(--bg);border-radius:14px;
box-shadow:0 8px 32px rgba(0,0,0,.28);display:flex;flex-direction:column;overflow:hidden}
[hidden]{display:none!important}
.h{background:var(--a);color:#fff;padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px}
.h h2{margin:0;font-size:16px;font-weight:600}
.x{background:none;border:0;color:#fff;font-size:22px;line-height:1;padding:4px 8px;border-radius:6px}
.s{background:#fff4d6;color:#5c4300;font-size:13px;padding:6px 14px;display:flex;gap:8px;align-items:center;justify-content:space-between}
.s button{background:none;border:0;text-decoration:underline;padding:0;font-size:13px}
.g{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;overscroll-behavior:contain}
.m{max-width:85%;display:flex;flex-direction:column;gap:6px;align-self:flex-start}
.m.c{align-self:flex-end}
.b{background:var(--in);border-radius:14px;border-end-start-radius:4px;padding:8px 12px;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.c .b{background:var(--a);color:#fff;border-radius:14px;border-end-end-radius:4px}
.c.w .b{opacity:.6}
.f{background:none;border:0;color:#b3261e;font-size:12px;padding:0;text-align:start;text-decoration:underline}
.o{display:flex;flex-direction:column;gap:6px}
.o button{background:var(--bg);border:1px solid var(--a);color:var(--a);border-radius:10px;padding:8px 12px;text-align:start;font-weight:600}
.o button small{display:block;font-weight:400;color:var(--mu)}
.o button:disabled{opacity:.5;cursor:default}
.t{align-self:flex-start;background:var(--in);border-radius:14px;padding:10px 12px;display:flex;gap:4px}
.t i{width:6px;height:6px;border-radius:50%;background:var(--mu);animation:k 1.2s infinite}
.t i:nth-child(2){animation-delay:.2s}.t i:nth-child(3){animation-delay:.4s}
@keyframes k{0%,60%,100%{opacity:.3}30%{opacity:1}}
@media (prefers-reduced-motion:reduce){.t i{animation:none}}
.wa{display:block;width:calc(100% - 24px);border:0;margin:0 12px 8px;padding:9px 12px;border-radius:10px;background:#e7f6ee;color:#075e45;font-weight:600;text-align:center;text-decoration:none}
.wa:disabled{opacity:.6}.q{font-size:12px;color:var(--mu)}
.e{display:flex;gap:8px;padding:10px;border-top:1px solid var(--ln);align-items:flex-end}
.e textarea{flex:1;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--ln);border-radius:10px;padding:8px 10px;resize:none;max-height:96px;min-height:40px}
.e button{background:var(--a);color:#fff;border:0;border-radius:10px;padding:0 14px;height:40px;font-weight:600}
.e button:disabled{opacity:.5}
.v{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media (max-width:480px){.p{position:fixed;inset:0;width:auto;height:auto;border-radius:0}}
@media (prefers-color-scheme:dark){:host{color:#e8eeea;--bg:#17201c;--mu:#a3b0a9;--ln:#33413a;--in:#26332d;--a:#12936a}
.o button{color:#7fe0bb;border-color:#7fe0bb}.wa{background:#143a2c;color:#aeeed3}.s{background:#4a3a0c;color:#ffe9a8}}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function uuid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function init(): void {
  const key = script?.dataset.key;
  if (!script || !key) { console.warn("[chat-widget] missing data-key"); return; }
  // API origin comes from the script URL; data-api overrides it for local demos.
  const origin = script.dataset.api || new URL(script.src, location.href).origin;
  const wsOrigin = origin.replace(/^http/, "ws");
  // Test mode (the owner app's simulator): its own storage key, opens at once, and tells the server it is a test.
  const test = script.dataset.test === "1";
  const storeKey = "wcw:" + key + (test ? ":test" : "");
  const queueKey = storeKey + ":q";
  const docEl = document.documentElement;
  const lang = (script.dataset.lang || docEl.lang || navigator.language || "en").toLowerCase();
  const rtl = docEl.dir === "rtl" || document.body?.dir === "rtl" || getComputedStyle(docEl).direction === "rtl";
  const t = lang.startsWith("ar") ? STR.ar : STR.en;

  let token: string | null = null;
  let exp = 0;
  try {
    const s = JSON.parse(localStorage.getItem(storeKey) || "null") as { t?: unknown; e?: unknown } | null;
    if (s && typeof s.t === "string") { token = s.t; exp = Number(s.e) || 0; }
  } catch { /* storage blocked or old format: a new session starts with the first message */ }

  /** Keeps whatever token a response carries. Called on every JSON answer. */
  function adopt(j: unknown): void {
    const o = (j && typeof j === "object" ? j : {}) as { visitorToken?: unknown; token?: unknown; expiresAt?: unknown };
    const tk = typeof o.visitorToken === "string" ? o.visitorToken : typeof o.token === "string" ? o.token : "";
    if (!tk) return;
    token = tk;
    exp = typeof o.expiresAt === "number" ? o.expiresAt : Date.now() + 25 * 60000;
    try { localStorage.setItem(storeKey, JSON.stringify({ t: token, e: exp })); } catch { /* ignore */ }
  }

  let lastId = "";
  let ws: WebSocket | null = null;
  let wsFails = 0;
  let wsTimer = 0;
  let pollTimer = 0;
  let typingTimer = 0;
  let started = false;
  let starting = false;
  let hasConv = false; // a conversation exists on the server: the socket and the WhatsApp button make sense
  let sessionP: Promise<string> | null = null;
  let unread = 0;
  const seen = new Set<string>();
  const pending = new Map<string, Pending>();
  const mineIds = new Set<string>(); // clientMessageIds sent from this page
  const echoes: string[] = []; // texts we already show, to skip the server's copy of them

  // ---------- DOM ----------
  const host = el("div");
  host.dir = rtl ? "rtl" : "ltr";
  const root = host.attachShadow({ mode: "open" });
  root.append(el("style", "", CSS));

  const panel = el("section", "p");
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", script.dataset.title || t.title);
  const head = el("header", "h");
  head.append(el("h2", "", script.dataset.title || t.title));
  const closeBtn = el("button", "x", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", t.close);
  head.append(closeBtn);

  const status = el("div", "s");
  status.hidden = true;
  status.setAttribute("role", "status");
  const statusText = el("span");
  const statusBtn = el("button", "", t.retry);
  statusBtn.type = "button";
  status.append(statusText, statusBtn);

  const log = el("div", "g");
  log.setAttribute("role", "log");
  log.setAttribute("aria-live", "polite");
  log.tabIndex = 0;

  const typing = el("div", "t");
  typing.hidden = true;
  typing.append(el("i"), el("i"), el("i"), el("span", "v", t.typing));

  const waBtn = el("button", "wa", t.wa);
  waBtn.type = "button";
  waBtn.hidden = true;
  const wa = el("a", "wa");
  wa.hidden = true;
  wa.target = "_blank";
  wa.rel = "noopener noreferrer";

  const form = el("form", "e");
  const input = el("textarea");
  input.rows = 1;
  input.dir = "auto";
  input.placeholder = t.placeholder;
  input.setAttribute("aria-label", t.placeholder);
  input.maxLength = 2000;
  const sendBtn = el("button", "", t.send);
  sendBtn.type = "submit";
  form.append(input, sendBtn);
  panel.append(head, status, log, waBtn, wa, form);

  const launcher = el("button", "l");
  launcher.type = "button";
  launcher.setAttribute("aria-label", t.open);
  launcher.setAttribute("aria-expanded", "false");
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z");
  svg.append(path);
  const badge = el("span", "n");
  badge.hidden = true;
  launcher.append(svg, badge);
  root.append(panel, launcher);
  document.body.append(host);

  // ---------- rendering ----------
  function scroll(): void { log.scrollTop = log.scrollHeight; }

  function setStatus(text: string | null, withRetry = false): void {
    status.hidden = text == null;
    statusText.textContent = text || "";
    statusBtn.hidden = !withRetry;
  }

  function showTyping(on: boolean): void {
    clearTimeout(typingTimer);
    typing.hidden = !on;
    if (on) {
      log.append(typing);
      typingTimer = window.setTimeout(() => showTyping(false), 30000);
      scroll();
    }
  }

  function lockOptions(): void {
    log.querySelectorAll<HTMLButtonElement>(".o button").forEach((b) => { b.disabled = true; });
  }

  function bubble(m: Msg, mine: boolean): HTMLElement {
    const wrap = el("div", mine ? "m c" : "m");
    if (m.text) {
      const p = el("p", "b", m.text);
      p.dir = "auto"; // right-to-left text aligns itself whatever the page direction is
      wrap.append(p);
    }
    const options: Row[] = m.kind === "buttons" ? m.buttons || [] : m.kind === "list" ? m.rows || [] : [];
    if (options.length) {
      const group = el("div", "o");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", t.choose);
      for (const o of options) {
        const b = el("button");
        b.type = "button";
        b.dir = "auto";
        b.append(o.title);
        if (o.description) b.append(el("small", "", o.description));
        b.onclick = () => { lockOptions(); send(o.title, o.id); };
        group.append(b);
      }
      wrap.append(group);
    }
    lockOptions(); // only the newest message keeps live buttons
    log.append(wrap);
    if (!typing.hidden) log.append(typing);
    scroll();
    return wrap;
  }

  function onMessage(m: Msg, live: boolean): void {
    if (!m || !m.id || seen.has(m.id)) return;
    seen.add(m.id);
    lastId = m.id;
    const mine = m.author === "customer";
    if (mine) {
      if (m.clientMessageId && mineIds.has(m.clientMessageId)) return;
      const i = echoes.indexOf(m.text);
      if (i >= 0) { echoes.splice(i, 1); return; }
    } else {
      showTyping(false);
    }
    bubble(m, mine);
    if (live && !mine && panel.hidden) {
      unread++;
      badge.textContent = unread > 9 ? "9+" : String(unread);
      badge.hidden = false;
      launcher.setAttribute("aria-label", `${t.open} (${unread} ${t.unread})`);
    }
  }

  function gotConv(): void {
    hasConv = true;
    if (wa.hidden && script!.dataset.wa !== "0") waBtn.hidden = false;
  }

  function showWa(url: string, code: string): void {
    wa.textContent = code ? `${t.waOpen} · ${code}` : t.waOpen;
    wa.href = url;
    wa.hidden = false;
    waBtn.hidden = true;
  }

  function onEvent(data: unknown, live = true): void {
    const d = data as { type?: string; message?: Msg; content?: { type?: string; buttons?: Btn[]; rows?: Row[] }; url?: string };
    if (!d || typeof d !== "object") return;
    if (d.type === "message" && d.message) {
      // The socket sends the stored message plus the outbound content; buttons and list rows live in the content.
      const c = d.content;
      onMessage(c && (c.type === "buttons" || c.type === "list") ? { ...d.message, kind: c.type, buttons: c.buttons, rows: c.rows } : d.message, live);
    } else if (d.type === "typing") showTyping(true);
    else if (d.type === "wa_link" && typeof d.url === "string" && WA.test(d.url)) showWa(d.url, "");
  }

  // ---------- transport ----------
  async function call(path: string, body?: unknown): Promise<Response> {
    return fetch(origin + path, body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  /** Cloudflare Turnstile, loaded only when the server asks for it. Rendered outside the shadow root, above the launcher. */
  function challenge(siteKey: string | undefined): Promise<string> {
    const sk = siteKey || script!.dataset.turnstileKey;
    if (!sk) return Promise.reject(new Error("turnstile"));
    return new Promise((resolve, reject) => {
      const w = window as unknown as { turnstile?: Turnstile };
      const box = el("div");
      box.style.cssText = "position:fixed;inset-block-end:84px;inset-inline-end:16px;z-index:2147483001";
      document.body.append(box);
      setStatus(t.verify);
      const end = (): void => { box.remove(); setStatus(null); };
      const fail = (): void => { end(); reject(new Error("turnstile")); };
      const run = (): void => {
        if (!w.turnstile) { fail(); return; }
        w.turnstile.render(box, { sitekey: sk, language: lang.slice(0, 2), callback: (tk: string) => { end(); resolve(tk); }, "error-callback": fail });
      };
      if (w.turnstile) { run(); return; }
      const s = el("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = run;
      s.onerror = fail;
      document.head.append(s);
    });
  }

  /**
   * A usable token. The stored one goes along with a renewal: while it is valid the server renews it silently;
   * once expired the visitor keeps their conversation after a Turnstile check; with none a new visitor starts.
   */
  function ensureSession(force = false): Promise<string> {
    if (token && !force && exp - Date.now() > 60000) return Promise.resolve(token);
    return (sessionP ||= renew().finally(() => { sessionP = null; }));
  }

  async function renew(): Promise<string> {
    const body: Record<string, unknown> = { widgetKey: key };
    if (token) body.token = token;
    if (test) body.test = true;
    let r = await call("/widget/session", body);
    if (r.status === 403) {
      const j = (await r.json().catch(() => ({}))) as { error?: string; siteKey?: string };
      if (/turnstile/.test(String(j.error))) {
        body.turnstileToken = await challenge(j.siteKey);
        r = await call("/widget/session", body);
      }
    }
    if (!r.ok) throw new Error("session " + r.status);
    token = null;
    adopt(await r.json());
    if (!token) throw new Error("session");
    return token;
  }

  async function fetchMessages(again = true): Promise<void> {
    const tk = await ensureSession();
    const r = await call(`/widget/messages?token=${encodeURIComponent(tk)}${lastId ? "&after=" + encodeURIComponent(lastId) : ""}`);
    if (r.status === 401 && again) { await ensureSession(true); return fetchMessages(false); }
    if (r.status === 409) return; // no conversation yet
    if (!r.ok) throw new Error("messages " + r.status);
    const j = (await r.json()) as { messages?: Msg[] };
    adopt(j);
    const list = j.messages || [];
    if (list.length) gotConv();
    for (const m of list) onMessage(m, started);
  }

  function startPolling(): void {
    if (pollTimer) return;
    pollTimer = window.setInterval(() => {
      if (document.hidden || !navigator.onLine) return;
      fetchMessages().then(() => setStatus(null), () => setStatus(t.offline));
    }, 3000);
  }

  function stopPolling(): void { clearInterval(pollTimer); pollTimer = 0; }

  function connect(): void {
    if (!hasConv || ws) return;
    let opened = false;
    ensureSession().then((tk) => {
      if (ws) return;
      const sock = new WebSocket(`${wsOrigin}/widget/ws?token=${encodeURIComponent(tk)}`);
      ws = sock;
      sock.onopen = () => {
        opened = true;
        wsFails = 0;
        stopPolling();
        setStatus(null);
        fetchMessages().catch(() => { /* catch up on anything missed while disconnected */ });
      };
      sock.onmessage = (ev) => {
        try { onEvent(JSON.parse(String(ev.data))); } catch { /* ignore malformed frames */ }
      };
      sock.onclose = () => {
        if (ws === sock) ws = null;
        if (!opened) wsFails++;
        wsFailed();
      };
    }).catch(() => { wsFails++; wsFailed(); });
  }

  function wsFailed(): void {
    // Back off 1 s, 2 s, 4 s … up to 30 s. Until the socket is back, poll.
    startPolling();
    clearTimeout(wsTimer);
    const delay = Math.min(30000, 1000 * 2 ** Math.min(wsFails, 5)) + Math.random() * 500;
    wsTimer = window.setTimeout(connect, wsFails >= 3 ? 30000 : delay);
  }

  /** History and live updates. A new visitor has neither, so nothing is asked of the server before their first message. */
  async function start(): Promise<void> {
    if (started || starting || !token) return;
    starting = true;
    setStatus(null);
    try {
      await fetchMessages();
      started = true;
      connect();
      flush();
    } catch {
      setStatus(t.error, true);
    } finally {
      starting = false;
    }
  }

  // ---------- sending (with an offline queue that survives a reload) ----------
  function saveQueue(): void {
    const q: Queued[] = [];
    pending.forEach((p, c) => q.push({ c, t: p.text, ...(p.body.payloadId ? { p: p.body.payloadId } : {}) }));
    try { if (q.length) localStorage.setItem(queueKey, JSON.stringify(q)); else localStorage.removeItem(queueKey); } catch { /* ignore */ }
  }

  function note(p: Pending, cls: string, text: string): void {
    p.el.querySelectorAll(".v,.f,.q").forEach((x) => x.remove());
    if (text) p.el.append(el("span", cls, text));
  }

  function enqueue(cid: string, text: string, payloadId?: string): void {
    const wrap = bubble({ id: cid, author: "customer", kind: "text", text, at: Date.now() }, true);
    wrap.classList.add("w");
    // The text always goes along: the server stores it as the visitor's message; payloadId marks a tapped option.
    const body: Record<string, string> = { clientMessageId: cid, text };
    if (payloadId) body.payloadId = payloadId;
    const p: Pending = { el: wrap, body, text };
    note(p, "v", t.sending);
    pending.set(cid, p);
    mineIds.add(cid);
  }

  function send(text: string, payloadId?: string): void {
    const cid = uuid();
    enqueue(cid, text, payloadId);
    saveQueue();
    void post(cid, 0);
  }

  /** Sends everything still waiting: after a reload, when the browser comes back online, when the panel opens. */
  function flush(): void {
    if (!navigator.onLine) return;
    pending.forEach((_p, cid) => void post(cid, 0));
  }

  async function post(cid: string, attempt: number): Promise<void> {
    const p = pending.get(cid);
    if (!p || p.busy) return;
    if (!navigator.onLine) { note(p, "q", t.queued); return; }
    p.busy = true;
    note(p, "v", t.sending);
    try {
      let r = await call("/widget/message", { visitorToken: await ensureSession(), ...p.body });
      if (r.status === 401) r = await call("/widget/message", { visitorToken: await ensureSession(true), ...p.body });
      if (!r.ok) throw new Error(String(r.status));
      adopt(await r.json().catch(() => null));
      // Sent. The same clientMessageId on a retry is deduplicated by the server.
      p.el.classList.remove("w");
      note(p, "", "");
      pending.delete(cid);
      saveQueue();
      echoes.push(p.text);
      if (echoes.length > 20) echoes.shift();
      showTyping(true);
      gotConv();
      if (started) { connect(); if (!ws || ws.readyState !== 1) startPolling(); } else void start();
    } catch {
      p.busy = false;
      if (!navigator.onLine) { note(p, "q", t.queued); return; }
      if (attempt < 3) {
        window.setTimeout(() => void post(cid, attempt + 1), 1000 * 2 ** attempt);
        return;
      }
      note(p, "", "");
      const retry = el("button", "f", t.failed);
      retry.type = "button";
      retry.onclick = () => void post(cid, 0);
      p.el.append(retry);
    }
  }

  // "Continue on WhatsApp": the server issues a one-time code; the visitor sends it from WhatsApp to prove their number.
  waBtn.onclick = async () => {
    waBtn.disabled = true;
    try {
      const r = await call("/widget/link", { visitorToken: await ensureSession() });
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { code?: unknown; waUrl?: unknown };
      adopt(j);
      const code = typeof j.code === "string" ? j.code : "";
      if (typeof j.waUrl === "string" && WA.test(j.waUrl)) { showWa(j.waUrl, code); wa.focus(); }
      else if (code) { bubble({ id: uuid(), author: "agent", kind: "text", text: `${t.waCode} ${code}`, at: Date.now() }, false); waBtn.hidden = true; }
      else throw new Error("link");
    } catch {
      setStatus(t.error);
    }
    waBtn.disabled = false;
  };

  // ---------- events ----------
  function toggle(open: boolean): void {
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    launcher.setAttribute("aria-label", open ? t.close : t.open);
    if (open) {
      unread = 0;
      badge.hidden = true;
      if (started) flush(); else void start();
      scroll();
      input.focus();
    } else {
      launcher.focus();
    }
  }

  launcher.onclick = () => toggle(panel.hidden);
  closeBtn.onclick = () => toggle(false);
  statusBtn.onclick = () => { setStatus(null); if (started) { flush(); fetchMessages().catch(() => setStatus(t.offline)); } else void start(); };
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") toggle(false); });
  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    input.style.height = "";
    send(text);
  };
  input.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  };
  input.oninput = () => {
    input.style.height = "auto";
    input.style.height = Math.min(96, input.scrollHeight) + "px";
  };

  window.addEventListener("online", () => { setStatus(null); flush(); if (started) fetchMessages().catch(() => { /* next poll */ }); });
  window.addEventListener("offline", () => setStatus(t.offline));

  // Messages typed before a reload or while offline are shown again and sent when possible.
  try {
    for (const q of JSON.parse(localStorage.getItem(queueKey) || "[]") as Queued[]) {
      if (q && typeof q.c === "string" && typeof q.t === "string") enqueue(q.c, q.t, q.p);
    }
  } catch { /* ignore a damaged queue */ }

  // A returning visitor reconnects quietly so the unread badge works with the panel closed.
  if (token) void start();
  else if (pending.size) flush();
  if (test) toggle(true);
}

if (document.body) init();
else document.addEventListener("DOMContentLoaded", init);
