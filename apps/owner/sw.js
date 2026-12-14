// Service worker: makes the app installable and lets the shell open offline.
// It caches ONLY the static app shell below. API, widget and WebSocket requests are never touched,
// so no customer data is ever stored here.
const CACHE = "owner-shell-v1";
const SHELL = ["./", "index.html", "main.js", "styles.css", "manifest.webmanifest", "icon.svg"];
const shellUrls = new Set(SHELL.map((p) => new URL(p, self.registration.scope).href));

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  url.search = "";
  url.hash = "";
  if (e.request.method !== "GET" || !shellUrls.has(url.href)) return; // everything else goes straight to the network
  // Network first, so a new deploy shows up at once; the cached copy is only for when the network fails.
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(url.href, copy)); }
      return res;
    }).catch(() => caches.match(url.href).then((hit) => hit || Response.error())),
  );
});
