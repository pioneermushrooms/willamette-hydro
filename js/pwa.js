/*
 * Installable app (manifest.webmanifest, start page #/glance): registers sw.js, which caches the app shell only
 * (pages, scripts, styles, icons) and never live data. Only on https or localhost, where browsers allow it.
 */
(function (root) {
  'use strict';
  var nav = root.navigator;
  if (!nav || !nav.serviceWorker || !root.location || !(root.location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(root.location.hostname))) return;
  root.addEventListener('load', function () { nav.serviceWorker.register('sw.js').catch(function () { /* the site works without it */ }); });
})(typeof self !== 'undefined' ? self : this);
