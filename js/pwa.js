/*
 * Installable app (manifest.webmanifest, start page #/glance): registers sw.js, which caches the app shell only
 * (pages, scripts, styles, icons) and never live data. Only on https or localhost, where browsers allow it.
 * Keeps Chrome's install prompt (beforeinstallprompt) for the #/install page's Install button: H.installPrompt,
 * announced with the 'hydro:installable' event; 'hydro:installed' once the app is installed.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  root.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    H.installPrompt = e;
    try { document.dispatchEvent(new CustomEvent('hydro:installable')); } catch (x) { /* old browsers */ }
  });
  root.addEventListener('appinstalled', function () {
    H.installPrompt = null; H.installedNow = true;
    try { document.dispatchEvent(new CustomEvent('hydro:installed')); } catch (x) { /* old browsers */ }
  });
  var nav = root.navigator;
  if (!nav || !nav.serviceWorker || !root.location || !(root.location.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(root.location.hostname))) return;
  root.addEventListener('load', function () { nav.serviceWorker.register('sw.js').catch(function () { /* the site works without it */ }); });
})(typeof self !== 'undefined' ? self : this);
