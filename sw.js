/*
 * Service worker for the installable app: app-shell caching only.
 *  - Pages (navigations): network first, the cached shell when offline.
 *  - Scripts, styles, icons, manifest from this site: cache first (their URLs carry ?v= stamps, so a new build is a
 *    new URL); refreshed in the background.
 *  - Everything else (data/*.json, the agency APIs, weather) is never cached here: it always goes to the network.
 */
var SHELL = 'wvhd-shell-v1';
var CORE = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(CORE); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== SHELL; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
function isShell(url) {
  return url.origin === self.location.origin && /\/(css|js|icons)\/[^?]+\.(css|js|png|svg)$|\/manifest\.webmanifest$/.test(url.pathname);
}
self.addEventListener('fetch', function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (req.mode === 'navigate' && url.origin === self.location.origin) {
    e.respondWith(fetch(req).then(function (r) { var cp = r.clone(); caches.open(SHELL).then(function (c) { c.put('index.html', cp); }); return r; })
      .catch(function () { return caches.match('index.html'); }));
    return;
  }
  if (!isShell(url)) return;   // live data and other sites: straight to the network, never cached
  e.respondWith(caches.open(SHELL).then(function (c) {
    return c.match(req).then(function (hit) {
      var net = fetch(req).then(function (r) { if (r.ok) c.put(req, r.clone()); return r; });
      return hit || net;
    });
  }));
});
