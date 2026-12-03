/*
 * Lookout Point outflow check (#/x-outflow): owner-only diagnostic on an unlinked route. Not in any menu.
 * The site is public, so "hidden" means unlinked, not secret.
 *   1. Daily, last 45 days: reported LOP outflow, USACE DEX computed inflow, and our best estimate of the one
 *      quantity both describe (LOP outflow ≈ DEX inflow), with the independent upstream check B and a flag.
 *   2. Hourly, last 3 days: reported LOP outflow vs our reconstruction from 15-min DEXO + Dexter forebay.
 * Math: js/outflowcheck.js. Data: CWMS (LOP outflow and storage, DEX forebay and computed inflow), USGS (daily and
 * 15-min), CWMS DEX elevation–storage rating.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, OC = H.outflowCheck;
  H.views = H.views || {};
  var DAY = 864e5, HOUR = 3600e3, NDAYS = 45, LEAD = 32, HDAYS = 3;   // LEAD days before the table feed the 30-day usual offset
  var TZ = 'America/Los_Angeles';
  var st = { el: null, busy: false, rows: null, hours: null, err: null };
  var fHr = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric' });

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
    var ivStart = now - (HDAYS + 1) * DAY;
    var iv = H.usgsFetch({ sites: [C.dexo.site], codes: ['00060'], start: ivStart, end: now }, 60000).then(function (j) { var p = H.parseUsgs(j)[C.dexo.site]; return p && p.flow; }, function () { return null; });
    var dexIn = cw(C.series.dexIn, 'cfs').then(null, function () { return null; });
    var def = Object.assign({ group: 'storage', code: 'DEX', source: 'cwms' }, H.ratings.cwmsDefs('storage', 'DEX')[0]);
    return Promise.all([cw(C.series.reported, 'cfs'), cw(C.series.lopStor, 'ac-ft'), cw(C.series.dexElev, 'ft'), dv, H.ratings.load(def), iv, dexIn]).then(function (r) {
      var maps = {}; sites.forEach(function (s) { maps[s] = dvMap(r[3], s); });
      var d = { reported: r[0], lopStor: r[1], dexElev: r[2], dexRating: r[4].data, dv: maps, dexoIv: r[5], dexInUsace: r[6] };
      var h0 = Math.floor((now - HDAYS * DAY) / HOUR) * HOUR, h1 = Math.floor((now - 2 * HOUR) / HOUR) * HOUR;
      return { rows: OC.build(days, d).slice(-NDAYS), hours: r[5] ? OC.hourly(d, h0, h1) : null };
    });
  }

  // Small line chart: series = [{ key, cls }], x = row index, labels every `every` rows via xlabel(row).
  function chart(rows, series, xlabel, every, h, aria, band) {
    var w = 760, pl = 52, pr = 8, pt = 10, pb = 22, n = rows.length;
    var vals = []; rows.forEach(function (r) { series.forEach(function (s) { if (r[s.key] != null) vals.push(r[s.key]); }); });
    if (!vals.length) return '';
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), pad = (hi - lo) * 0.08 || 100; lo = Math.max(0, lo - pad); hi += pad;
    var X = function (i) { return pl + (w - pl - pr) * (n > 1 ? i / (n - 1) : 0.5); }, Y = function (v) { return pt + (h - pt - pb) * (1 - (v - lo) / (hi - lo)); };
    var path = function (k) {
      var d = '', on = false;
      rows.forEach(function (r, i) { var v = r[k]; if (v == null) { on = false; return; } d += (on ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); on = true; });
      return d;
    };
    var step = Math.pow(10, Math.floor(Math.log(hi - lo) / Math.LN10)); if ((hi - lo) / step < 3) step /= 2;
    var g = '';
    for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) g += '<line class="oc-grid" x1="' + pl + '" x2="' + (w - pr) + '" y1="' + Y(v).toFixed(1) + '" y2="' + Y(v).toFixed(1) + '"/><text class="oc-ax" x="' + (pl - 4) + '" y="' + (Y(v) + 3).toFixed(1) + '" text-anchor="end">' + fmt(v) + '</text>';
    rows.forEach(function (r, i) { if (i % every === 0) g += '<text class="oc-ax" x="' + X(i).toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle">' + esc(xlabel(r)) + '</text>'; });
    if (band) {   // uncertainty band around one series
      var up = '', dn = '';
      rows.forEach(function (r, i) { if (r[band.key] == null || r[band.unc] == null) return; up += (up ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(r[band.key] + r[band.unc]).toFixed(1); dn = 'L' + X(i).toFixed(1) + ' ' + Y(r[band.key] - r[band.unc]).toFixed(1) + dn; });
      if (up) g += '<path class="oc-band" d="' + up + dn + 'Z"/>';
    }
    series.forEach(function (s) { g += '<path class="' + s.cls + '" d="' + path(s.key) + '"/>'; });
    rows.forEach(function (r, i) { if (r.flag) g += '<circle class="oc-flag" cx="' + X(i).toFixed(1) + '" cy="' + Y(r.reported).toFixed(1) + '" r="4"/>'; });
    return '<svg class="oc-chart" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="' + esc(aria) + '">' + g + '</svg>';
  }
  function legend(items) { return '<p class="oc-legend">' + items.map(function (x) { return '<span class="oc-k ' + x[0] + '"></span>' + esc(x[1]); }).join(' ') + '</p>'; }

  function draw() {
    var el = st.el, C = OC.CONFIG;
    if (!el) return;
    var h = '<p class="oc-note">Owner-only diagnostic on an unlinked address. The site is public, so this page is unlisted, not secret.</p>' +
      '<p class="oc-what">Lookout Point’s release and Dexter’s inflow are the same water, apart from ~' + C.areas.betweenDams + ' sq mi of local inflow between the dams (typically 5–25 cfs). ' +
      '<b>Best estimate</b> = USGS ' + esc(C.dexo.site) + ' below Dexter + Dexter storage change (forebay through the CWMS rating) − that local inflow. ' +
      'It is compared with USACE’s <b>reported</b> release (<code>' + esc(C.series.reported) + '</code>), USACE’s <b>computed Dexter inflow</b> (<code>' + esc(C.series.dexIn) + '</code>), and an upstream check <b>B</b> ' +
      '(gauged inflow above the lake − Lookout Point storage change). Daily means, cfs, USGS days (00:00–24:00 PST). Flag: ' + esc(OC.THRESHOLD_TEXT) + '.</p>' +
      '<p><button type="button" class="btn" data-oc="reload"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Loading…' : 'Reload') + '</button></p>';
    if (st.err) h += '<p class="warntext">' + esc(st.err) + '</p>';
    if (st.rows) {
      var rows = st.rows, last = rows[rows.length - 1] || {}, nf = rows.filter(function (r) { return r.flag; }).length;
      var sa = OC.stats(rows, 'ra');
      h += '<p class="oc-sum"><b>' + (nf ? nf + ' flagged day' + (nf > 1 ? 's' : '') : 'No flagged days') + '</b> in the last ' + rows.length + '. Reported − best: ' + signed(sa.bias) + ' cfs on average (usual offset now ' + signed(last.raBias) + ').</p>';
      h += '<h3 class="oc-h">Daily: reported release, USACE Dexter inflow, best estimate</h3>' +
        chart(rows, [{ key: 'b', cls: 'oc-b' }, { key: 'dexInUsace', cls: 'oc-din' }, { key: 'bestLopOut', cls: 'oc-a' }, { key: 'reported', cls: 'oc-rep' }], function (r) { return r.day.slice(5); }, 7, 190, 'Daily flows, cfs', { key: 'bestLopOut', unc: 'bestUnc' }) +
        legend([['oc-rep', 'reported LOP release'], ['oc-din', 'USACE DEX computed inflow'], ['oc-a', 'best: LOP release = DEX inflow (band: rating ±6% + level noise)'], ['oc-b', 'B upstream check'], ['oc-flagk', 'flagged']]);
      if (st.hours && st.hours.some(function (x) { return x.best != null; })) {
        h += '<h3 class="oc-h">Hourly, last ' + HDAYS + ' days: reported release vs reconstruction</h3>' +
          chart(st.hours, [{ key: 'dexInUsace', cls: 'oc-din' }, { key: 'best', cls: 'oc-a' }, { key: 'reported', cls: 'oc-rep' }], function (x) { return fHr.format(new Date(x.t)); }, 12, 170, 'Hourly flows, cfs') +
          legend([['oc-rep', 'reported (hourly)'], ['oc-a', 'reconstructed from 15-min DEXO + Dexter level'], ['oc-din', 'USACE DEX inflow (6-h mean)']]) +
          '<p class="hint">Hourly shows the peaking shape well (R² 0.99 within the day over the past year) but single hours scatter ~130 cfs; use 6-hour or daily values to judge a discrepancy.</p>';
      }
      h += '<div class="table-scroll"><table class="ws-table oc-table"><thead><tr><th>Day</th><th>Reported LOP</th><th>USACE DEX in</th><th>Best (LOP = DEX)</th><th>±</th><th>B</th><th>Rep − best</th><th>Flag</th></tr></thead><tbody>' +
        rows.slice().reverse().map(function (r) {
          return '<tr' + (r.flag ? ' class="oc-flagged"' : '') + '><th class="mono">' + esc(r.day) + '</th><td class="mono">' + fmt(r.reported) + '</td><td class="mono">' + fmt(r.dexInUsace) + '</td>' +
            '<td class="mono" title="best DEX inflow (incl. local between the dams): ' + fmt(r.bestDexIn) + '"><b>' + fmt(r.bestLopOut) + '</b></td><td class="mono oc-unc">' + fmt(r.bestUnc) + '</td><td class="mono">' + fmt(r.b) + '</td>' +
            '<td class="mono" title="vs usual offset: A ' + signed(r.raDev) + ', B ' + signed(r.rbDev) + '">' + signed(r.ra) + '</td><td>' + (r.flag ? '<span class="badge warn">' + esc(r.flag) + '</span>' : '') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
      h += '<p class="hint">' + esc(OC.NOTES) + '</p>';
    }
    el.innerHTML = h;
  }

  function run() {
    if (st.busy) return;
    st.busy = true; st.err = null; draw();
    load().then(function (r) { st.rows = r.rows; st.hours = r.hours; }, function (e) { st.err = 'Could not load: ' + (e && e.message || e); })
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
