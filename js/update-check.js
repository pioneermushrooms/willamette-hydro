/*
 * Picks up new deploys of this site in pages that are already open.
 *
 * The page fingerprints the deployed index.html (its ?v= build stamp plus an FNV-1a hash of the page), fetched
 * fresh, and reacts only when the same new build is seen twice in a row (CDN edges can disagree after a deploy).
 * It checks every 10 minutes and whenever the tab becomes visible again. When the fingerprint
 * changes while the tab is hidden it reloads quietly (keeping the route), so the page is already
 * current when you come back. While you are looking at the page it never reloads by itself: it
 * shows a banner with a Reload button instead. The Tools page always gets the banner (entered values would be lost).
 * Data files (data/bpa.json) are not part of the fingerprint.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO || (root.HYDRO = {});
  var EVERY_MS = 10 * 60 * 1000;
  var base = null, seen = null, busy = false, lastCheck = 0;

  function fnv(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16);
  }

  // The deployed build, read from a fresh copy of index.html: its ?v= stamp (a hash of js/ and css/, see
  // scripts/stamp-version.js) plus a hash of the page itself. A unique query skips the browser, the CDN and the
  // service worker (which never caches index.html fetches), so a stale copy of a script can't look like a new build.
  function fingerprint() {
    var u = (location.pathname || './') + '?u=' + Date.now();
    return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) { var m = /\?v=([0-9a-f]+)/.exec(t); return (m ? m[1] : '') + ':' + fnv(t.replace(/\?v=[0-9a-f]+/g, '')); }, function () { return null; });
  }

  function banner() {
    if (document.getElementById('update-banner')) return;
    var d = document.createElement('div');
    d.id = 'update-banner';
    d.className = 'update-banner';
    d.setAttribute('role', 'status');
    d.innerHTML = '<span>A new version of this site is available.</span> <button type="button" class="btn">Reload</button>';
    d.querySelector('button').addEventListener('click', function () { location.reload(); });
    document.body.appendChild(d);
  }

  function check() {
    if (busy || !base) return;
    busy = true; lastCheck = Date.now();
    fingerprint().then(function (fp) {
      busy = false;
      if (!fp || fp === base) { seen = null; return; }
      // GitHub Pages' CDN can hand out the old and the new build for a few minutes after a deploy: act only when
      // the same new build is seen on two checks in a row.
      if (seen !== fp) { seen = fp; setTimeout(check, 90 * 1000); return; }
      if (document.hidden && !/^#\/(tools|calc|tables)/.test(location.hash)) { saveScroll(); location.reload(); }   // saveScroll marks this reload as ours
      else banner();
    });
  }

  /*
   * Scroll position across reloads. The browser's own restoration jumps to a pixel offset before the
   * live data has filled the page, which can land on the reservoir or river cards. Instead remember
   * the section at the top of the screen and the offset into it, and return there once data is drawn.
   */
  var ANCHORS = ['#totals', '#basin-top', '#workspace', '#trends', '#ws-more', '#snow'];
  var SKEY = 'wvhd:scroll';
  function saveScroll() {
    try {
      var best = null;
      ANCHORS.forEach(function (sel) {
        var el = document.querySelector(sel);
        if (el && el.offsetParent !== null && el.getBoundingClientRect().top <= 1) best = { sel: sel, off: Math.round(-el.getBoundingClientRect().top) };
      });
      sessionStorage.setItem(SKEY, JSON.stringify({ hash: location.hash, y: scrollY, a: best }));
    } catch (e) { /* storage unavailable */ }
  }
  function restoreScroll() {
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(SKEY) || 'null'); sessionStorage.removeItem(SKEY); } catch (e) { return; }
    if (!saved || saved.hash !== location.hash) return;
    var go = function () {
      var el = saved.a && document.querySelector(saved.a.sel);
      window.scrollTo(0, el ? el.getBoundingClientRect().top + scrollY + saved.a.off : saved.y);
    };
    // After the first data render; then keep the section in place while late content above it
    // (detail panel, weather, history) changes height, for up to 10 s or until the reader scrolls.
    var once = function () {
      document.removeEventListener('hydro:data', once);
      go();
      if (typeof ResizeObserver === 'undefined') return;
      var ro = new ResizeObserver(function () { go(); });
      var stop = function () { ro.disconnect(); ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (ev) { removeEventListener(ev, stop, true); }); };
      ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (ev) { addEventListener(ev, stop, true); });
      ro.observe(document.body);
      setTimeout(stop, 10000);
    };
    document.addEventListener('hydro:data', once);
    setTimeout(function () { document.removeEventListener('hydro:data', once); }, 30000);
  }

  function start() {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    // Only the site's own update reload returns to where you were; opening or reloading the page
    // yourself starts at the top.
    restoreScroll();
    fingerprint().then(function (fp) { base = fp; });
    setInterval(check, EVERY_MS);
    document.addEventListener('visibilitychange', function () {
      if (Date.now() - lastCheck > 60 * 1000) check();
    });
  }

  H.updateCheck = { check: check, fingerprint: fingerprint, fnv: fnv };
  if (typeof document !== 'undefined' && location.protocol !== 'file:') start();
})(typeof self !== 'undefined' ? self : this);
