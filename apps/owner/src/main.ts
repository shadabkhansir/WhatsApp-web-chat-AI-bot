// App shell and hash router. No framework: each screen is a function that fills <main>
// and may return a cleanup function (used to unsubscribe from live updates).

import { getMe, isMock, limitReached, listEvents, needsReconnect, restoreSession, setSignedOutHandler, startLive, verify } from "./api";
import { clear, h, put } from "./dom";
import { t } from "./i18n";
import { conversationView, inboxList } from "./inbox";
import { knowledge } from "./knowledge";
import { MORE_LINKS, billing, calendar, connect, isPaused, leads, login, more, settings, signup, simulator, staff, team, usage } from "./screens";
import { looksNew, markSetupDone, setupDone, wizard } from "./wizard";

type Cleanup = (() => void) | void;
interface Route { title: string; render: (root: HTMLElement, arg?: string) => Cleanup }

const go = (hash: string): void => { if (location.hash === hash) render(); else location.hash = hash; };

const ROUTES: Record<string, Route> = {
  inbox: { title: "Inbox", render: (r, id) => (id ? conversationView(r, id) : inboxList(r)) },
  knowledge: { title: "Knowledge", render: (r) => knowledge(r) },
  calendar: { title: "Calendar", render: calendar },
  leads: { title: "Leads", render: leads },
  staff: { title: "Staff", render: staff },
  team: { title: "Team", render: team },
  billing: { title: "Billing", render: billing },
  usage: { title: "Usage", render: usage },
  settings: { title: "Settings", render: settings },
  connect: { title: "Connect WhatsApp", render: connect },
  simulator: { title: "Simulator", render: simulator },
  setup: { title: "Setup guide", render: wizard },
  more: { title: "More", render: (r) => more(r, () => go("#/login"), render) },
};

// Phone tab bar: four main screens and "More"; wide screens list everything in the side bar.
const TABS = ["inbox", "knowledge", "calendar", "leads"];
const IN_MORE = new Set(MORE_LINKS.map(([r]) => r));

const app = document.getElementById("app")!;
let cleanup: Cleanup;
let reconnect = false;
let atLimit = false;

function banners(): HTMLElement | null {
  const list: HTMLElement[] = [];
  if (reconnect) {
    list.push(h("p", { class: "banner danger", role: "alert" }, t("WhatsApp is disconnected. Customers' messages are not reaching the AI."), " ",
      h("a", { href: "#/connect" }, t("Reconnect WhatsApp"))));
  }
  if (atLimit && !isPaused(getMe()?.plan?.status)) {
    list.push(h("p", { class: "banner warn", role: "status" }, t("You have used all AI replies for this month. You can still reply yourself."), " ", h("a", { href: "#/billing" }, t("Open billing"))));
  }
  if (isPaused(getMe()?.plan?.status)) {
    list.push(h("p", { class: "banner warn", role: "status" }, t("AI replies are paused. You can still reply yourself."), " ", h("a", { href: "#/billing" }, t("Open billing"))));
  }
  return list.length ? h("div", { class: "banners" }, list) : null;
}

function render(): void {
  if (typeof cleanup === "function") cleanup();
  cleanup = undefined;
  clear(app);

  const [name = "", arg] = location.hash.replace(/^#\/?/, "").split("?")[0]!.split("/");
  const me = getMe();

  if (!me) {
    const isSignup = name === "signup";
    document.title = t(isSignup ? "Create your account" : "Sign in");
    const main = h("main", { id: "main", class: "bare" });
    app.append(main);
    if (isSignup) signup(main, render); else login(main, () => go("#/inbox"), render);
    return;
  }

  const route = ROUTES[name];
  if (!route) { go("#/inbox"); return; }
  startLive();
  document.title = t(route.title);

  const main = h("main", { id: "main", tabIndex: -1 });
  const link = (r: string, label: string, onPhone: boolean, current: boolean): HTMLElement =>
    h("a", { href: `#/${r}`, class: onPhone ? "" : "wide-only", "aria-current": current ? "page" : null, "data-r": r }, t(label));
  put(app,
    h("header", { class: "top" }, h("h1", null, t(route.title)), isMock ? h("span", { class: "badge warn" }, t("Demo data")) : null),
    banners(),
    main,
    h("nav", { class: "nav", "aria-label": t("Main") },
      TABS.map((r) => link(r, ROUTES[r]!.title, true, name === r)),
      MORE_LINKS.map(([r, label]) => link(r, label, false, name === r)),
      link("more", "More", true, name === "more" || IN_MORE.has(name))));
  cleanup = route.render(main, arg ? decodeURIComponent(arg) : undefined);
}

/** The emailed link is APP_ORIGIN/login#token=…; older links used ?token=. The token is removed from the address bar at once. */
function takeToken(): string | null {
  const inHash = /(?:^#|[?&])token=([^&]+)/.exec(location.hash);
  const token = inHash ? decodeURIComponent(inHash[1]!) : new URLSearchParams(location.search).get("token");
  if (!token) return null;
  const url = new URL(location.href);
  url.searchParams.delete("token");
  url.pathname = url.pathname.replace(/login\/?$/, "");
  url.hash = "#/inbox";
  history.replaceState(null, "", url);
  return token;
}

async function checkEvents(): Promise<void> {
  if (!getMe()) return;
  try {
    const events = await listEvents();
    const now = needsReconnect(events), limit = limitReached(events);
    // Only repaint when a banner changes, and never under someone who is typing.
    if (now !== reconnect || limit !== atLimit) {
      reconnect = now; atLimit = limit;
      const el = document.activeElement;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || document.querySelector("dialog[open]"))) render();
    }
  } catch { /* the banner is a hint; the Connect screen shows the real state */ }
}

async function boot(): Promise<void> {
  setSignedOutHandler(() => go("#/login"));
  const token = takeToken();
  if (token) {
    try { await verify(token); }
    catch { location.hash = "#/login"; render(); app.querySelector(".login .note")?.replaceChildren(t("That link has expired or was already used.")); return; }
  } else {
    await restoreSession();
  }
  window.addEventListener("hashchange", render);
  window.addEventListener("owner:connected", () => { reconnect = false; });
  const me = getMe();
  // First run: an owner with an empty account lands in the setup guide once.
  if (me?.role === "owner" && !setupDone() && !location.hash.startsWith("#/setup")) {
    if (await looksNew()) { location.hash = "#/setup"; } else markSetupDone();
  }
  render();
  void checkEvents();
  window.setInterval(() => void checkEvents(), 5 * 60_000);
}

void boot();

// Installable app: the service worker caches the app shell only (never API answers). Not in mock mode, so demos stay fresh.
if ("serviceWorker" in navigator && !isMock) void navigator.serviceWorker.register("sw.js").catch(() => { /* the app works without it */ });
// TODO: push notifications when a chat needs a person.
