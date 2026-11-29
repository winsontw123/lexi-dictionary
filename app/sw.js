const CACHE_NAME = "lexi-app-shell-v09";
const SHELL = [
  "./index.html",
  "./styles.css",
  "./app.js",
  "./koreader-importer.js",
  "./koreader-importer.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "../diagnostics/lexi-v07/freedictionary-adapter.js"
];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("lexi-app-") && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const isAppAsset = url.pathname.includes("/app/") || url.pathname.includes("/diagnostics/lexi-v07/");
  if (!isAppAsset) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const fresh = await fetch(request, { cache: "no-cache" });
      if (fresh.ok) await cache.put(request, fresh.clone());
      return fresh;
    } catch (error) {
      const cached = await cache.match(request);
      if (cached) return cached;
      throw error;
    }
  })());
});
