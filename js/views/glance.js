/*
 * At a glance (#/glance): one phone screen, no scrolling, for a home-screen app (manifest.webmanifest starts here).
 *  - active NWS wind products (Wind Advisory, High Wind Watch / Warning) with their areas, above everything;
 *  - status strip: the worst river warning level, active NWS alerts and new feed events, and the data's age
 *    (fetched / newest reading; purple when the newest reading is over 30 min old);
 *  - the 13 dams as tiles: code, status dot, pool vs what governs today, net cfs on the board's graded chip
 *    (dams whose alerts are all off in data/alerts/config.json are dimmed);
 *  - key river gauges with flow, tinted by NWS warning level (p99 stand-in where NWS has none);
 *  - basin rain next 24 h / 72 h; today's release changes from the issued schedule (data/schedule/latest.json).
 * Numbers come from the board (js/app.js glanceModel, refreshed on 'hydro:data'). Refreshes every 5 min while shown,
 * and on a pull-down. A tile opens the full page for that dam or gauge.
 * Browser: window.HYDRO.views.glance (pure helpers with a leading underscore for check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  H.views = H.views || {};
  var REFRESH_MS = 5 * 60 * 1000, OLD_MS = 30 * 60 * 1000, PULL_PX = 70;
  var st = { el: null, muted: null, sched: null, timer: null, pull: null };
  var LV_SHORT = ['', 'Action', 'Minor flood', 'Moderate flood', 'Major flood'];
  var dayF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }), hourF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
  // "until 4 PM" today, "until Wed 4 PM" on another day
  function until(t, now) {
    if (!t) return '';
    var h = hourF.format(t).replace(':00', '');
    return 'until ' + (dayF.format(t) === dayF.format(now || Date.now()) && t - (now || Date.now()) < 864e5 ? '' : dayF.format(t) + ' ') + h;
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n, d) { return n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  // 12,906 -> "12.9k"; 980 -> "980"
  function flowK(q) { return q == null ? '—' : q >= 9950 ? fmt(q / 1000, q >= 99500 ? 0 : 1) + 'k' : fmt(q, 0); }
  var clockF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function clock(t) { return t ? clockF.format(t).replace(/^24/, '00') : '—'; }
  function getJSON(url) { return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); }); }

  // Today's release changes from the issued schedule: [{ code, from, to }] where the next-24-h release differs from
  // the release at issue by at least 50 cfs and 10 %.
  function schedChanges(doc) {
    var ps = doc && doc.schedule && doc.schedule.projects;
    if (!ps || !ps.length) return [];
    return ps.filter(function (p) { return p.Q0 != null && p.release24 != null && Math.abs(p.release24 - p.Q0) >= Math.max(50, 0.1 * p.Q0); })
      .map(function (p) { return { code: p.code, from: Math.round(p.Q0 / 10) * 10, to: Math.round(p.release24 / 10) * 10 }; });
  }
  // A dam is "muted" when every one of its alert types is off.
  function mutedCodes(cfg) {
    var A = H.alertsConfig; if (!A || !cfg) return {};
    var c = A.normalize(cfg), out = {};
    Object.keys(c.projects || {}).forEach(function (code) { if (A.PROJECT_TYPES.every(function (t) { var e = A.effective(c, 'project', code, t); return !e || !e.on; })) out[code] = true; });
    return out;
  }

  function strip(m) {
    var w = m.worst, now = Date.now(), old = !m.newest || now - m.newest > OLD_MS;
    var lv = '<span class="gl-lv lv' + w.lv + '">' + (w.lv ? esc((w.approx ? '≈ ' : '') + LV_SHORT[w.lv]) + ' · ' + esc(w.where) : 'Rivers normal') + '</span>';
    var al = '<span class="gl-al' + (m.nwsAlerts ? ' on' : '') + '" title="Active NWS alerts for the basin · new events in the feed">' + (m.nwsAlerts == null ? 'NWS —' : m.nwsAlerts + ' NWS') + (m.unread ? ' · ' + m.unread + ' new' : '') + '</span>';
    var age = '<span class="gl-age' + (old ? ' old' : '') + '" title="Fetched ' + clock(m.fetchedAt) + ' · newest reading ' + clock(m.newest) + '">' + (m.fetching ? 'updating…' : 'upd ' + clock(m.fetchedAt)) + ' · data ' + clock(m.newest) + '</span>';
    return '<div class="gl-top">' + lv + al + age + '</div>';
  }
  function damTile(d) {
    var muted = st.muted && st.muted[d.code];
    return '<a class="gl-dam' + (muted ? ' muted' : '') + (d.stale ? ' stale' : '') + '" href="#/overview/' + esc(d.id) + '" title="' + esc(d.name + ' · ' + d.statusLabel + (d.gov ? ' · vs ' + d.gov : '') + (muted ? ' · alerts off' : '')) + '">' +
      '<span class="gl-dh"><b>' + esc(d.code) + '</b><i class="gl-dot ' + esc(d.status) + '"></i></span>' +
      '<span class="gl-dev">' + (d.dev == null ? '—' : signed(d.dev, 1)) + '<small>ft</small></span>' +
      '<span class="gl-net"' + (d.old ? ' title="' + esc(d.old.text + (d.netEst ? ' · net from the pool’s storage change + outflow (6 h)' : '')) + '"' : '') + '>' +
        (d.net == null ? '—' : d.netLv ? '<span class="net-chip ' + (d.net > 0 ? 'nf' : 'nd') + d.netLv + '">' + signed(d.net, 0) + '</span>' : signed(d.net, 0)) +
        (d.netEst ? '<small class="gl-est">est</small>' : d.old ? '<span class="age-b">' + Math.floor(d.old.h) + 'h</span>' : '') + '</span></a>';
  }
  function gaugeTile(g) {
    return '<a class="gl-g lv' + g.lv + '" href="#/overview' + (g.id ? '/' + esc(g.id) : '') + '" title="' + esc(g.name + (g.line ? ' · ' + g.line : '')) + '"><span>' + esc(g.name) + '</span><b>' + flowK(g.flow) + '</b></a>';
  }
  function paint() {
    var el = st.el; if (!el || el.hidden) return;
    var m = H.glanceModel ? H.glanceModel() : null, body = el.querySelector('[data-gl]');
    if (!m) { body.innerHTML = '<p class="gl-wait">Loading live data…</p>'; return; }
    var ch = schedChanges(st.sched), r = m.rain;
    // active wind products first, above the status strip
    var wind = (m.wind || []).map(function (w) { return '<div class="gl-wind' + (/warning/i.test(w.event) ? ' warn' : '') + '"><b>' + esc(w.event) + '</b>' + (w.where ? ' · ' + esc(w.where) : '') + (w.ends ? ' · ' + esc(until(w.ends)) : '') + '</div>'; }).join('');
    body.innerHTML = wind + strip(m) +
      '<div class="gl-dams">' + m.dams.map(damTile).join('') + '<a class="gl-dam gl-key" href="#/overview"><span>pool vs tgt</span><span>net cfs</span><span class="gl-keyl">full board ›</span></a></div>' +
      '<div class="gl-sec">Rivers <small>cfs</small></div><div class="gl-gauges">' + m.gauges.map(gaugeTile).join('') + '</div>' +
      '<a class="gl-row gl-rain" href="#/weather"><span>Rain</span><span>24 h <b>' + (r ? fmt(r.next24, 2) : '—') + '</b></span><span>72 h <b>' + (r ? fmt(r.next72, 2) : '—') + '</b> in</span><span class="gl-dim">past 24 h ' + (r ? fmt(r.past24, 2) : '—') + '</span></a>' +
      '<a class="gl-row gl-sched" href="#/schedule"><span>Schedule</span>' + (st.sched == null ? '<span class="gl-dim">…</span>' : ch.length ? ch.slice(0, 6).map(function (c) { return '<span class="gl-ch">' + esc(c.code) + ' ' + flowK(c.from) + '<i>' + (c.to > c.from ? '↑' : '↓') + '</i>' + flowK(c.to) + '</span>'; }).join('') : '<span class="gl-dim">no release changes today</span>') + '</a>';
  }
  function refresh() { if (H.refreshNow) H.refreshNow(); paint(); }

  // Pull down from the top to refresh.
  function bindPull(el) {
    var ind = el.querySelector('.gl-pull');
    el.addEventListener('touchstart', function (e) { st.pull = (window.scrollY || 0) <= 0 && e.touches.length === 1 ? { y: e.touches[0].clientY, d: 0 } : null; }, { passive: true });
    el.addEventListener('touchmove', function (e) {
      if (!st.pull) return;
      st.pull.d = Math.max(0, e.touches[0].clientY - st.pull.y);
      ind.style.height = Math.min(PULL_PX, st.pull.d / 2) + 'px'; ind.classList.toggle('go', st.pull.d >= PULL_PX * 2 - 10);
    }, { passive: true });
    el.addEventListener('touchend', function () { if (st.pull && st.pull.d >= PULL_PX * 2 - 10) refresh(); st.pull = null; ind.style.height = '0'; ind.classList.remove('go'); });
  }

  function render(el) {
    st.el = el;
    el.innerHTML = '<div class="gl"><div class="gl-pull" aria-hidden="true">release to refresh</div><div data-gl></div></div>';
    bindPull(el);
    // after the board's handler finishes (it clears its 'fetching' flag after announcing the data)
    document.addEventListener('hydro:data', function () { setTimeout(paint, 0); });
    document.addEventListener('hydro:route', function (e) { if (e.detail && e.detail.route === 'glance') paint(); });
    getJSON('data/alerts/config.json').then(function (c) { st.muted = mutedCodes(c); paint(); }, function () { st.muted = {}; });
    getJSON('data/schedule/latest.json').then(function (d) { st.sched = d; paint(); }, function () { st.sched = {}; paint(); });
    // every 5 min while this page is on screen; the strip's ages every minute
    st.timer = setInterval(function () { if (!el.hidden && document.visibilityState === 'visible') refresh(); }, REFRESH_MS);
    setInterval(function () { if (!el.hidden) paint(); }, 60000);
    paint();
  }

  H.views.glance = { title: 'At a glance', render: render, _schedChanges: schedChanges, _mutedCodes: mutedCodes, _flowK: flowK, _until: until };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.views.glance;
})(typeof self !== 'undefined' ? self : this);
