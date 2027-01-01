/* Staff board service worker: lets the board shell open with no connection.
 * Network-first for the shell (updates arrive at once), cache as fallback. API calls are never cached:
 * live data comes from SSE/polling and offline actions live in IndexedDB, not here. */
var CACHE = "staff-shell-v30"; // bump on every shell change, here and in app.js (VERSION): open boards compare the two and reload
var SHELL = ["/staff/", "/staff/app.js", "/staff/pickup.js", "/staff/phone.js", "/staff/app.css", "/staff/manifest.webmanifest", "/staff/icon.svg"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }));
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }));
  self.clients.claim();
});

self.addEventListener("fetch", function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || SHELL.indexOf(url.pathname) === -1) return;
  e.respondWith(
    fetch(e.request)
      .then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        return res;
      })
      .catch(function () { return caches.match(e.request); })
  );
});
