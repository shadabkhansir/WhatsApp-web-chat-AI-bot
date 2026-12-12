// App shell and hash router. No framework: each screen is a function that fills <main>
// and may return a cleanup function (used to unsubscribe from live updates).

import { getSession, isMock, startLive, verify } from "./api";
import { clear, h } from "./dom";
import { conversationView, inboxList } from "./inbox";
import { knowledge } from "./knowledge";
import { calendar, connect, leads, login, more, settings, usage } from "./screens";

type Cleanup = (() => void) | void;
interface Route { title: string; tab: string; render: (root: HTMLElement, arg?: string) => Cleanup }

const go = (hash: string): void => { if (location.hash === hash) render(); else location.hash = hash; };

const ROUTES: Record<string, Route> = {
  inbox: { title: "Inbox", tab: "inbox", render: (r, id) => (id ? conversationView(r, id) : inboxList(r)) },
  knowledge: { title: "Knowledge", tab: "knowledge", render: knowledge },
  calendar: { title: "Calendar", tab: "calendar", render: calendar },
  leads: { title: "Leads", tab: "leads", render: leads },
  settings: { title: "Settings", tab: "settings", render: settings },
  connect: { title: "Connect WhatsApp", tab: "connect", render: connect },
  usage: { title: "Usage", tab: "usage", render: usage },
  more: { title: "More", tab: "more", render: (r) => more(r, () => go("#/login")) },
};

// [route, label, shown in the phone tab bar]
const NAV: [string, string, boolean][] = [
  ["inbox", "Inbox", true], ["knowledge", "Knowledge", true], ["calendar", "Calendar", true], ["leads", "Leads", true],
  ["settings", "Settings", false], ["connect", "Connect WhatsApp", false], ["usage", "Usage", false], ["more", "More", true],
];
const MORE_TABS = new Set(["settings", "connect", "usage"]);

const app = document.getElementById("app")!;
let cleanup: Cleanup;

function render(): void {
  if (typeof cleanup === "function") cleanup();
  cleanup = undefined;
  clear(app);

  const [name = "", arg] = location.hash.replace(/^#\/?/, "").split("?")[0]!.split("/");
  const session = getSession();

  if (!session || name === "login") {
    if (session && name === "login") { go("#/inbox"); return; }
    document.title = "Sign in";
    const main = h("main", { id: "main", class: "bare" });
    app.append(main);
    login(main, () => go("#/inbox"));
    return;
  }

  const route = ROUTES[name];
  if (!route) { go("#/inbox"); return; }
  startLive();
  document.title = route.title;

  const main = h("main", { id: "main", tabIndex: -1 });
  app.append(
    h("header", { class: "top" }, h("h1", null, route.title), isMock ? h("span", { class: "badge warn" }, "Demo data") : null),
    main,
    h("nav", { class: "nav", "aria-label": "Main" }, NAV.map(([r, label, onPhone]) => {
      const current = route.tab === r || (r === "more" && MORE_TABS.has(route.tab));
      return h("a", { href: `#/${r}`, class: onPhone ? "" : "wide-only", "aria-current": current ? "page" : null, "data-r": r }, label);
    })));
  cleanup = route.render(main, arg ? decodeURIComponent(arg) : undefined);
}

window.addEventListener("hashchange", render);

if (isMock && !getSession()) void verify("mock").then(render);
else render();

// TODO: service worker for offline shell and push notifications when a chat needs a person.
