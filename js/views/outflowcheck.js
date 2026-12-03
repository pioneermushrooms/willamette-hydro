/*
 * Lookout Point outflow check (#/x-outflow): owner-only diagnostic on an unlinked route. Not in any menu.
 * The site is public, so "hidden" means unlinked, not secret.
 * Daily table (reported LOP outflow, estimates A and B, residuals, flag) and one chart, last 45 days.
 * Math: js/outflowcheck.js. Data: CWMS (LOP outflow and storage, DEX forebay), USGS daily means, CWMS DEX rating.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, OC = H.outflowCheck;
  H.views = H.views || {};
  var DAY = 864e5, NDAYS = 45, LEAD = 32;   // LEAD days before the table feed the 30-day usual offset
  var st = { el: null, busy: false, rows: null, err: null, at: null };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n) { return n == null || !isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US'); }
  function signed(n) { return n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(Math.round(n)).toLocaleString('en-US'); }

  // USGS legacy-format JSON -> { 'YYYY-MM-DD': value } for one site (daily means).
  function dvMap(j, site) {
    var out = {};
    ((j && j.value && j.value.timeSeries) || []).forEach(function (ts) {
      if (ts.sourceInfo.siteCode[0].value !== site || ts.variable.variableCode[0].value !== '00060') return;
      (ts.values || []).forEach(function (b) { (b.value || []).forEach(function (p) { var v = parseFloat(p.value); if (isFinite(v) && v > -999) out[String(p.dateTime).slice(0, 10)] = v; }); });
    });
    return out;
  }

  function load() {
    var now = Date.now(), end = now, start = now - (NDAYS + LEAD + 2) * DAY, C = OC.CONFIG;
    var days = [];
    for (var t = OC.dayStart(OC.dayKey(start + DAY)); t + DAY <= now; t += DAY) days.push(OC.dayKey(t));
    var cw = function (name, unit) { return H.fetchCwms({ name: name, unit: unit }, start, end); };
    var sites = [C.dexo.site].concat(C.upstream.map(function (u) { return u.site; }));
    var dv = H.usgsFetch({ sites: sites, codes: ['00060'], daily: true, stat: '00003', start: start, end: end }, 60000);
    var def = Object.assign({ group: 'storage', code: 'DEX', source: 'cwms' }, H.ratings.cwmsDefs('storage', 'DEX')[0]);
    return Promise.all([cw(C.series.reported, 'cfs'), cw(C.series.lopStor, 'ac-ft'), cw(C.series.dexElev, 'ft'), dv, H.ratings.load(def)]).then(function (r) {
      var maps = {}; sites.forEach(function (s) { maps[s] = dvMap(r[3], s); });
      return OC.build(days, { reported: r[0], lopStor: r[1], dexElev: r[2], dexRating: r[4].data, dv: maps }).slice(-NDAYS);
    });
  }

  function chart(rows) {
    var w = 760, h = 190, pl = 52, pr = 8, pt = 10, pb = 22, xs = rows.length;
    var vals = []; rows.forEach(function (r) { [r.reported, r.a, r.b].forEach(function (v) { if (v != null) vals.push(v); }); });
    if (!vals.length) return '';
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), pad = (hi - lo) * 0.08 || 100; lo = Math.max(0, lo - pad); hi += pad;
    var X = function (i) { return pl + (w - pl - pr) * (xs > 1 ? i / (xs - 1) : 0.5); }, Y = function (v) { return pt + (h - pt - pb) * (1 - (v - lo) / (hi - lo)); };
    var line = function (k, cls) {
      var d = '', on = false;
      rows.forEach(function (r, i) { var v = r[k]; if (v == null) { on = false; return; } d += (on ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); on = true; });
      return '<path class="' + cls + '" d="' + d + '"/>';
    };
    var ticks = '', step = Math.pow(10, Math.floor(Math.log(hi - lo) / Math.LN10)), s0 = Math.ceil(lo / step) * step;
    if ((hi - lo) / step < 3) step /= 2;
    for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks += '<line class="oc-grid" x1="' + pl + '" x2="' + (w - pr) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '"/><text class="oc-ax" x="' + (pl - 4) + '" y="' + (Y(v) + 3).toFixed(1) + '" text-anchor="end">' + fmt(v) + '</text>';
    var flags = rows.map(function (r, i) { return r.flag ? '<circle class="oc-flag" cx="' + X(i).toFixed(1) + '" cy="' + Y(r.reported).toFixed(1) + '" r="4"/>' : ''; }).join('');
    var xl = rows.map(function (r, i) { return i % 7 === 0 ? '<text class="oc-ax" x="' + X(i).toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle">' + r.day.slice(5) + '</text>' : ''; }).join('');
    void s0;
    return '<svg class="oc-chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Reported outflow and the two estimates, cfs">' + ticks + xl +
      line('a', 'oc-a') + line('b', 'oc-b') + line('reported', 'oc-rep') + flags + '</svg>' +
      '<p class="oc-legend"><span class="oc-k oc-rep"></span>reported <span class="oc-k oc-a"></span>A downstream <span class="oc-k oc-b"></span>B upstream <span class="oc-k oc-flagk"></span>flagged</p>';
  }

  function draw() {
    var el = st.el, C = OC.CONFIG;
    if (!el) return;
    var h = '<p class="oc-note">Owner-only diagnostic on an unlinked address. The site is public, so this page is unlisted, not secret.</p>' +
      '<p class="oc-what">Checks USACE’s reported Lookout Point outflow (<code>' + esc(C.series.reported) + '</code>) against two estimates that do not use it. ' +
      '<b>A</b> = USGS ' + esc(C.dexo.site) + ' below Dexter + Dexter storage change − local inflow between the dams. ' +
      '<b>B</b> = inflow to Lookout Point from the gauges above the lake, scaled by drainage area − Lookout Point storage change. ' +
      'Daily means, cfs, USGS days (00:00–24:00 PST). Residual = reported − estimate. Flag: ' + esc(OC.THRESHOLD_TEXT) + '.</p>' +
      '<p><button type="button" class="btn" data-oc="reload"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Loading…' : 'Reload') + '</button></p>';
    if (st.err) h += '<p class="warntext">' + esc(st.err) + '</p>';
    if (st.rows) {
      var rows = st.rows.slice().reverse();
      var sa = OC.stats(st.rows, 'ra'), sb = OC.stats(st.rows, 'rb'), last = st.rows[st.rows.length - 1] || {}, nf = st.rows.filter(function (r) { return r.flag; }).length;
      h += '<p class="oc-sum"><b>' + (nf ? nf + ' flagged day' + (nf > 1 ? 's' : '') : 'No flagged days') + '</b> in the last ' + st.rows.length + '. Usual offset (30-day median of reported − estimate): A ' + signed(last.raBias) + ', B ' + signed(last.rbBias) + ' cfs. ' +
        'Over the table: A bias ' + signed(sa.bias) + ', MAE ' + fmt(sa.mae) + ' cfs (n ' + sa.n + ') · B bias ' + signed(sb.bias) + ', MAE ' + fmt(sb.mae) + ' cfs (n ' + sb.n + ').</p>';
      h += chart(st.rows);
      h += '<div class="table-scroll"><table class="ws-table oc-table"><thead><tr><th>Day</th><th>Reported</th><th>A</th><th>B</th><th>Rep − A</th><th>Rep − B</th><th>Flag</th></tr></thead><tbody>' +
        rows.map(function (r) {
          return '<tr' + (r.flag ? ' class="oc-flagged"' : '') + '><th class="mono">' + esc(r.day) + '</th><td class="mono">' + fmt(r.reported) + '</td><td class="mono">' + fmt(r.a) + '</td><td class="mono">' + fmt(r.b) + '</td>' +
            '<td class="mono" title="vs usual offset: ' + signed(r.raDev) + '">' + signed(r.ra) + '</td><td class="mono" title="vs usual offset: ' + signed(r.rbDev) + '">' + signed(r.rb) + '</td><td>' + (r.flag ? '<span class="badge warn">' + esc(r.flag) + '</span>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      h += '<p class="hint">' + esc(OC.NOTES) + '</p>';
    }
    el.innerHTML = h;
  }

  function run() {
    if (st.busy) return;
    st.busy = true; st.err = null; draw();
    load().then(function (rows) { st.rows = rows; st.at = Date.now(); }, function (e) { st.err = 'Could not load: ' + (e && e.message || e); })
      .then(function () { st.busy = false; draw(); });
  }

  // The page's section is created here, so index.html carries no trace of it.
  function ensureSection() {
    var sec = document.querySelector('[data-view="x-outflow"]');
    if (sec) return sec;
    var main = document.querySelector('main') || document.body;
    sec = document.createElement('section');
    sec.className = 'view panel view-x-outflow'; sec.setAttribute('data-view', 'x-outflow'); sec.hidden = true;
    sec.innerHTML = '<div class="panel-head"><h2>Lookout Point outflow check</h2><span class="panel-tag mono">OWNER DIAGNOSTIC · UNLISTED</span></div><div class="view-body"></div>';
    main.appendChild(sec);
    return sec;
  }
  ensureSection();

  H.views['x-outflow'] = {
    title: 'Lookout Point outflow check',
    render: function (sec) {
      st.el = sec.querySelector('.view-body') || sec;
      st.el.addEventListener('click', function (e) { if (e.target.closest('[data-oc="reload"]')) run(); });
      run();
    }
  };
})(typeof self !== 'undefined' ? self : this);
