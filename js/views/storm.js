/*
 * Storm tracker (#/weather/storm, a sub-page of Weather): the classic weather-site picture of what is coming in.
 *   Pacific surface analysis (NOAA OPC), North America surface analysis and forecast charts (NOAA WPC: fronts and
 *   pressure), the GOES West Pacific Northwest satellite loop (NOAA NESDIS STAR) and the NWS Pacific Northwest radar loop.
 * Official public images loaded straight into <img> (no server, no API key); each tile says when this page loaded it
 * and how often the source updates, reloads itself on that cadence while the tab is open, and opens full size on click.
 * A tile whose image does not load says so and links the source page.
 * Browser: HYDRO.storm = { render(el), refresh(), TILES }; Node (check.js): the same object, render unused.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  var MIN = 60e3;
  // every: the source's update cadence, minutes (also how often the tile reloads). alt: other frames of the same chart.
  // big: what opens full size when it differs from the tile (the 7 MB satellite loop: the tile shows the 200 KB still).
  var TILES = [
    { key: 'pac', title: 'Pacific surface analysis', by: 'NOAA OPC', every: 360, note: 'every 6 h',
      src: 'https://ocean.weather.gov/shtml/P_full_00hrsfc.gif', page: 'https://ocean.weather.gov/Pac_tab.php' },
    { key: 'wpc', title: 'Surface fronts and pressure', by: 'NOAA WPC', every: 180, note: 'every 3 h',
      src: 'https://www.wpc.ncep.noaa.gov/sfc/namussfcwbg.gif', page: 'https://www.wpc.ncep.noaa.gov/#page=sfc',
      alt: [['now', 'https://www.wpc.ncep.noaa.gov/sfc/namussfcwbg.gif'], ['+24 h', 'https://www.wpc.ncep.noaa.gov/basicwx/92fndfd.gif'], ['+48 h', 'https://www.wpc.ncep.noaa.gov/basicwx/94fndfd.gif']] },
    { key: 'sat', title: 'GOES West satellite', by: 'NOAA NESDIS', every: 10, note: 'every 5–10 min · tap for the loop',
      src: 'https://cdn.star.nesdis.noaa.gov/GOES18/ABI/SECTOR/pnw/GEOCOLOR/600x600.jpg', big: 'https://cdn.star.nesdis.noaa.gov/GOES18/ABI/SECTOR/pnw/GEOCOLOR/GOES18-PNW-GEOCOLOR-600x600.gif', page: 'https://www.star.nesdis.noaa.gov/GOES/sector.php?sat=G18&sector=pnw' },
    { key: 'rad', title: 'Radar loop', by: 'NWS', every: 10, note: 'every ~10 min',
      src: 'https://radar.weather.gov/ridge/standard/PACNORTHWEST_loop.gif', page: 'https://radar.weather.gov/region/pacnorthwest/standard' }
  ];
  var st = { el: null, pick: {}, at: {}, timer: null };
  var fHM = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hm(t) { return fHM ? fHM.format(t).replace(/^24/, '00') : ''; }
  // The image URL with a cache-buster that changes once per update period, so a reload fetches the new frame.
  function bust(u, every, now) { return u + (u.indexOf('?') < 0 ? '?' : '&') + 't=' + Math.floor(now / (every * MIN)); }
  function srcOf(t) { var k = st.pick[t.key]; return t.alt && k != null ? t.alt[k][1] : t.src; }

  function tileHTML(t, now) {
    var alt = t.alt ? '<span class="sk-alt" role="group" aria-label="Frame">' + t.alt.map(function (a, i) { return '<button type="button" data-sk-alt="' + t.key + ':' + i + '" aria-pressed="' + ((st.pick[t.key] || 0) === i) + '">' + esc(a[0]) + '</button>'; }).join('') + '</span>' : '';
    return '<figure class="sk-tile" data-sk="' + t.key + '"><figcaption><b>' + esc(t.title) + '</b> <a class="sk-by" href="' + esc(t.page) + '" target="_blank" rel="noopener">' + esc(t.by) + '</a></figcaption>' +
      '<button type="button" class="sk-img" data-sk-open="' + t.key + '" title="Open full size"><img alt="' + esc(t.title) + ', ' + esc(t.by) + '" loading="lazy" referrerpolicy="no-referrer" src="' + esc(bust(srcOf(t), t.every, now)) + '"></button>' +
      '<div class="sk-ts"><span data-sk-ts>loaded ' + esc(hm(now)) + ' PT</span> · updates ' + esc(t.note) + alt + '</div></figure>';
  }
  function draw() {
    if (!st.el) return;
    var now = Date.now();
    TILES.forEach(function (t) { st.at[t.key] = now; });
    st.el.innerHTML = '<div class="sk-grid">' + TILES.map(function (t) { return tileHTML(t, now); }).join('') + '</div><div class="sk-box" data-sk-box hidden></div>';
    wire();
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
    if (!st.timer) st.timer = setInterval(function () { if (st.el && !st.el.hidden && !document.hidden) refresh(); }, MIN);
  }

  H.storm = { TILES: TILES, render: render, refresh: refresh, _bust: bust };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.storm;
})(typeof self !== 'undefined' ? self : this);
