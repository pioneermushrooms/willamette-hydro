/*
 * Storm row (the Weather page, under the Outlook; #/weather/storm scrolls here): what is coming in, at a glance.
 *   Basin pressure: mean sea-level pressure over the basin, past 2 days and 7 days ahead (Open-Meteo, js/weather.js
 *   loadPressure); fast falls (> 3 hPa in 3 h) in amber, "falling: storm approaching".
 *   Images: GOES West satellite (the still; the 7 MB loop only when opened), NWS radar loop, NOAA WPC fronts and
 *   pressure (now / +24 h / +48 h), WPC rain forecast (Day 1 / 2 / 3 / 7 days), NOAA OPC North Pacific pressure map.
 * Official public images loaded straight into <img> (no server, no API key). Each tile has a one-line caption saying
 * how to read it, says when this page loaded it and how often the source updates, reloads itself on that cadence,
 * and opens full size on click. A tile whose image does not load says so and links the source page.
 * Browser: HYDRO.storm = { render(el), refresh(), TILES }; Node (check.js): the same object.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  var MIN = 60e3, HOUR = 3600e3, DAY = 24 * HOUR, INHG = 0.0295300;
  var WPC = 'https://www.wpc.ncep.noaa.gov/';
  // every: the source's update cadence, minutes (also how often the tile reloads). alt: other frames of the same chart.
  // big: what opens full size when it differs from the tile (the 7 MB satellite loop: the tile shows the 200 KB still).
  // cap: one line on how to read it.
  var TILES = [
    { key: 'sat', title: 'Satellite', by: 'NOAA GOES West', every: 10, note: 'every 5–10 min · tap for the loop',
      cap: 'Clouds over the Northwest · bright white = thick storm clouds',
      src: 'https://cdn.star.nesdis.noaa.gov/GOES18/ABI/SECTOR/pnw/GEOCOLOR/600x600.jpg', big: 'https://cdn.star.nesdis.noaa.gov/GOES18/ABI/SECTOR/pnw/GEOCOLOR/GOES18-PNW-GEOCOLOR-600x600.gif',
      page: 'https://www.star.nesdis.noaa.gov/GOES/sector.php?sat=G18&sector=pnw' },
    { key: 'rad', title: 'Radar', by: 'NWS', every: 10, note: 'every ~10 min',
      cap: 'Rain falling now · green light, yellow and red heavy',
      src: 'https://radar.weather.gov/ridge/standard/PACNORTHWEST_loop.gif', page: 'https://radar.weather.gov/region/pacnorthwest/standard' },
    { key: 'wpc', title: 'Fronts', by: 'NOAA WPC', every: 180, note: 'every 3 h',
      cap: 'Oregon is top left · blue = cold front, red = warm, L = low (storm)',
      src: WPC + 'sfc/namussfcwbg.gif', page: WPC + '#page=sfc',
      alt: [['now', WPC + 'sfc/namussfcwbg.gif'], ['+24 h', WPC + 'basicwx/92fndfd.gif'], ['+48 h', WPC + 'basicwx/94fndfd.gif']] },
    { key: 'qpf', title: 'Forecast rain', by: 'NOAA WPC', every: 360, note: 'every 6 h',
      cap: 'Inches of rain expected · Oregon is top left',
      src: WPC + 'qpf/fill_94qwbg.gif', page: WPC + 'qpf/qpf2.shtml',
      alt: [['Day 1', WPC + 'qpf/fill_94qwbg.gif'], ['Day 2', WPC + 'qpf/fill_98qwbg.gif'], ['Day 3', WPC + 'qpf/fill_99qwbg.gif'], ['7 days', WPC + 'qpf/p168i.gif']] },
    { key: 'pac', title: 'North Pacific', by: 'NOAA OPC', every: 360, note: 'every 6 h',
      cap: 'Pressure map · L = storm; fronts move east toward Oregon in 1–3 days',
      src: 'https://ocean.weather.gov/shtml/P_full_00hrsfc.gif', page: 'https://ocean.weather.gov/Pac_tab.php' }
  ];
  var st = { el: null, pick: {}, at: {}, timer: null, pr: undefined };
  var fHM = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null;
  var fDay = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }) : null;
  var fYMD = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }) : null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hm(t) { return fHM ? fHM.format(t).replace(/^24/, '00') : ''; }
  function fx(v, d) { return v == null || !isFinite(v) ? '—' : Number(v).toFixed(d); }
  // The image URL with a cache-buster that changes once per update period, so a reload fetches the new frame.
  function bust(u, every, now) { return u + (u.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(now / (every * MIN)); }
  function srcOf(t) { var k = st.pick[t.key]; return t.alt && k != null ? t.alt[k][1] : t.src; }

  // ---- Basin pressure chart ----
  function valAt(s, t) { var best = null; for (var i = 0; i < s.t.length && s.t[i] <= t; i++) best = i; return best == null ? null : s.v[best]; }
  // The 3-h change ending at t (hPa; negative = falling), or null.
  function change3(s, t) { var a = valAt(s, t - 3 * HOUR), b = valAt(s, t); return a == null || b == null ? null : b - a; }
  // -> html: head line (now, inHg, 3-h change, the next fast fall) + svg
  function pressureHTML(s, now, W0, fallsFn) {
    var W = W0 || 600, Hh = 330, ML = 44, MR = 46, T = 14, B = 24, PW = W - ML - MR, PH = Hh - T - B;
    if (!s || !s.t || s.t.length < 2) return '<p class="na">Pressure not loaded.</p>';
    var t0 = now - 2 * DAY, t1 = Math.min(s.t[s.t.length - 1], now + 7 * DAY), vs = [];
    s.t.forEach(function (t, i) { if (t >= t0 && t <= t1) vs.push(s.v[i]); });
    if (vs.length < 2) return '<p class="na">Pressure not loaded.</p>';
    var lo = Math.floor(Math.min.apply(null, vs) / 4) * 4 - 2, hi = Math.ceil(Math.max.apply(null, vs) / 4) * 4 + 2;
    var x = function (t) { return ML + (t - t0) / (t1 - t0) * PW; }, y = function (v) { return T + (hi - v) / (hi - lo) * PH; }, f = function (v) { return v.toFixed(1); };
    var g = '', step = hi - lo > 30 ? 8 : 4;
    for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) g += '<line class="pr-grid" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f(y(v)) + '" y2="' + f(y(v)) + '"/><text class="pr-ax" x="' + (ML - 5) + '" y="' + f(y(v) + 3) + '" text-anchor="end">' + v + '</text><text class="pr-ax" x="' + (W - MR + 5) + '" y="' + f(y(v) + 3) + '">' + fx(v * INHG, 2) + '</text>';
    // day ticks at local midnight
    var seen = {}, first = Math.ceil(t0 / HOUR) * HOUR;
    seen[fYMD ? fYMD.format(first) : ''] = true;
    for (var tt = first; tt <= t1; tt += HOUR) {
      var dk = fYMD ? fYMD.format(tt) : String(Math.floor(tt / DAY));
      if (seen[dk]) continue; seen[dk] = true;
      g += '<line class="pr-day" x1="' + f(x(tt)) + '" x2="' + f(x(tt)) + '" y1="' + T + '" y2="' + (T + PH) + '"/>';
      if (tt + 12 * HOUR <= t1) g += '<text class="pr-ax" x="' + f(x(tt + 12 * HOUR)) + '" y="' + (Hh - 7) + '" text-anchor="middle">' + esc(fDay ? fDay.format(tt + 12 * HOUR) : '') + '</text>';
    }
    var past = '', fut = '';
    s.t.forEach(function (t, i) { if (t < t0 || t > t1) return; var pt = f(x(t)) + ' ' + f(y(s.v[i])); if (t <= now) past += (past ? 'L' : 'M') + pt; if (t >= now - HOUR) fut += (fut ? 'L' : 'M') + pt; });
    var ff = fallsFn || (H.weather && H.weather.pressureFalls), falls = ff ? ff(s) : [], fl = '', lab = '';
    falls.forEach(function (q) {
      if (q.b < t0 || q.a > t1) return;
      var d = '';
      s.t.forEach(function (t, i) { if (t >= q.a && t <= q.b && t >= t0 && t <= t1) d += (d ? 'L' : 'M') + f(x(t)) + ' ' + f(y(s.v[i])); });
      fl += '<path class="pr-fall" d="' + d + '"/>';
    });
    var next = falls.filter(function (q) { return q.b >= now - 3 * HOUR; })[0];
    if (next) { var lx = Math.max(ML + 4, Math.min(W - MR - 150, x(Math.max(next.a, t0)))); lab = '<text class="pr-lab" x="' + f(lx) + '" y="' + (T + 11) + '">falling: storm approaching</text>'; }
    var svg = '<svg class="pr-svg" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Basin pressure, past 2 days and 7 days ahead">' + g +
      '<path class="pr-line" d="' + past + '"/><path class="pr-line pr-fc" d="' + fut + '"/>' + fl +
      '<line class="pr-now" x1="' + f(x(now)) + '" x2="' + f(x(now)) + '" y1="' + T + '" y2="' + (T + PH) + '"/><text class="pr-ax pr-nowt" x="' + f(x(now) + 3) + '" y="' + (T + PH - 4) + '">now</text>' + lab +
      '<text class="pr-unit" x="' + (ML - 5) + '" y="' + (T - 3) + '" text-anchor="end">hPa</text><text class="pr-unit" x="' + (W - MR + 5) + '" y="' + (T - 3) + '">inHg</text></svg>';
    var pv = valAt(s, now), c3 = change3(s, now);
    var head = '<div class="pr-head"><b class="mono">' + fx(pv, 1) + ' hPa</b> <span class="mono">' + fx(pv == null ? null : pv * INHG, 2) + ' inHg</span>' +
      (c3 != null ? ' · <span class="mono' + (c3 < -3 ? ' pr-hot' : '') + '">' + (c3 > 0 ? '+' : c3 < 0 ? '−' : '±') + fx(Math.abs(c3), 1) + ' in 3 h</span>' : '') +
      (next ? ' · <span class="pr-hot">' + (next.a <= now ? 'falling fast now' : 'fast fall ' + esc(fDay ? fDay.format(next.a) : '') + ' ' + esc(hm(next.a))) + '</span>' : '') + '</div>';
    return head + svg;
  }
  function pressureTile(now) {
    var body = st.pr === undefined ? '<p class="na">Loading pressure…</p>' : pressureHTML(st.pr && st.pr.s, now);
    return '<figure class="sk-tile sk-pr" data-sk="pr"><figcaption><b>Basin pressure</b> <a class="sk-by" href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a></figcaption>' +
      '<div class="sk-cap">Barometer over the basin · a fast fall (amber) means a storm is coming</div>' + body +
      '<div class="sk-ts">past 2 days solid · forecast dashed · updates every 6 h</div></figure>';
  }

  function tileHTML(t, now) {
    var alt = t.alt ? '<span class="sk-alt" role="group" aria-label="Frame">' + t.alt.map(function (a, i) { return '<button type="button" data-sk-alt="' + t.key + ':' + i + '" aria-pressed="' + ((st.pick[t.key] || 0) === i) + '">' + esc(a[0]) + '</button>'; }).join('') + '</span>' : '';
    return '<figure class="sk-tile" data-sk="' + t.key + '"><figcaption><b>' + esc(t.title) + '</b> <a class="sk-by" href="' + esc(t.page) + '" target="_blank" rel="noopener">' + esc(t.by) + '</a>' + alt + '</figcaption>' +
      '<div class="sk-cap">' + esc(t.cap) + '</div>' +
      '<button type="button" class="sk-img" data-sk-open="' + t.key + '" title="Open full size"><img alt="' + esc(t.title) + ', ' + esc(t.by) + '" loading="lazy" referrerpolicy="no-referrer" src="' + esc(bust(srcOf(t), t.every, now)) + '"></button>' +
      '<div class="sk-ts"><span data-sk-ts>loaded ' + esc(hm(now)) + ' PT</span> · updates ' + esc(t.note) + '</div></figure>';
  }
  function draw() {
    if (!st.el) return;
    var now = Date.now();
    TILES.forEach(function (t) { st.at[t.key] = now; });
    st.el.innerHTML = '<div class="sk-grid">' + pressureTile(now) + TILES.map(function (t) { return tileHTML(t, now); }).join('') + '</div><div class="sk-box" data-sk-box hidden></div>';
    wire();
  }
  function drawPressure() { var f = st.el && st.el.querySelector('[data-sk="pr"]'); if (f) f.outerHTML = pressureTile(Date.now()); }
  function loadPr(force) {
    if (!H.weather || !H.weather.loadPressure) return;
    H.weather.loadPressure({ force: !!force }).then(function (r) { st.pr = r; drawPressure(); });
  }
  // a failed image: say so in the tile and link the source page
  function wire() {
    st.el.querySelectorAll('.sk-tile img').forEach(function (im) {
      im.onerror = function () { var f = im.closest('.sk-tile'), t = tile(f && f.getAttribute('data-sk')); if (!f || !t) return; f.classList.add('sk-err'); f.querySelector('[data-sk-ts]').innerHTML = 'image did not load · <a href="' + esc(t.page) + '" target="_blank" rel="noopener">open at ' + esc(t.by) + '</a>'; };
      im.onload = function () { var f = im.closest('.sk-tile'); if (f) f.classList.remove('sk-err'); };
    });
  }
  function tile(k) { for (var i = 0; i < TILES.length; i++) if (TILES[i].key === k) return TILES[i]; return null; }
  // Reload the tiles whose update period has passed (the minute timer, and on returning to the tab).
  function refresh() {
    if (!st.el) return;
    var now = Date.now();
    TILES.forEach(function (t) {
      if (now - (st.at[t.key] || 0) < t.every * MIN) return;
      var f = st.el.querySelector('[data-sk="' + t.key + '"]'), im = f && f.querySelector('img');
      if (!im) return;
      st.at[t.key] = now; im.src = bust(srcOf(t), t.every, now);
      f.querySelector('[data-sk-ts]').textContent = 'loaded ' + hm(now) + ' PT';
    });
    if (st.pr && st.pr.fetchedAt && now - st.pr.fetchedAt > HOUR) loadPr(true);
  }
  function open(k) {
    var t = tile(k), box = st.el.querySelector('[data-sk-box]');
    if (!t || !box) return;
    box.innerHTML = '<div class="sk-box-in"><div class="sk-box-hd"><b>' + esc(t.title) + '</b> · ' + esc(t.by) + ' <a href="' + esc(t.page) + '" target="_blank" rel="noopener">source ↗</a><button type="button" class="sk-x" data-sk-close aria-label="Close">×</button></div>' +
      '<img alt="' + esc(t.title) + '" referrerpolicy="no-referrer" src="' + esc(bust(t.big || srcOf(t), t.every, Date.now())) + '"></div>';
    box.hidden = false;
  }
  function close() { var box = st.el && st.el.querySelector('[data-sk-box]'); if (box) { box.hidden = true; box.innerHTML = ''; } }

  function render(el) {
    st.el = el;
    el.addEventListener('click', function (e) {
      var c = e.target.closest ? e.target : null; if (!c) return;
      var a = c.closest('[data-sk-alt]');
      if (a) { var p = a.getAttribute('data-sk-alt').split(':'), t = tile(p[0]); st.pick[p[0]] = +p[1]; var f = el.querySelector('[data-sk="' + p[0] + '"]'); if (f && t) { f.outerHTML = tileHTML(t, Date.now()); st.at[t.key] = Date.now(); wire(); } return; }
      var o = c.closest('[data-sk-open]'); if (o) { open(o.getAttribute('data-sk-open')); return; }
      if (c.closest('[data-sk-close]') || c.matches('[data-sk-box]')) close();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    draw();
    loadPr(false);
    if (!st.timer) st.timer = setInterval(function () { if (st.el && !(st.el.closest && st.el.closest('[hidden]')) && !document.hidden) refresh(); }, MIN);
  }

  H.storm = { TILES: TILES, render: render, refresh: refresh, _bust: bust, _pressureHTML: pressureHTML, _change3: change3 };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.storm;
})(typeof self !== 'undefined' ? self : this);
