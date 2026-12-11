/*
 * Weather (#/weather): the basin rain outlook as a forecaster would read it.
 *   Map: the drainages above the dams shaded by the 72 h forecast (median of six models), HUC-8 outlines and the dams /
 *   gauges for orientation; tap a basin to select it.
 *   Basins: 72 h median, ensemble p10–p90, chance of ≥ 1 in, model agreement (the six totals on hover).
 *   Selected basin: hourly rain (model mean) over the ensemble's cumulative p10–p90 band, and the snow level against the
 *   basin's elevation range ("rain on X % of the basin").
 *   Storm outlook: the atmospheric-river proxy at Newport (6-h blocks) and the NWS alerts for the basin.
 *   Revisions: the next 72 h as each archived forecast cycle had it (data/forecast-archive/rain.json).
 *   Credibility: how often heavy-rain days were called a day ahead (data/weather/verify.json).
 * Data: HYDRO.weather.pageData('models' | 'ensemble' | 'ar' | 'verify' | 'huc8' | 'project-basins').
 * Browser: window.HYDRO.views.weather (pure helpers with a leading underscore for check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  H.views = H.views || {};
  var HOUR = 3600e3, DAY = 24 * HOUR;
  var ORDER = ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'BCL', 'GPR', 'FOS'];
  // 72 h shading: in -> fill (sequential blue, dry = dark ground).
  var SCALE = [[0.1, '#1d2a35'], [0.5, '#1e4a6b'], [1, '#2471a3'], [2, '#3b9bd8'], [3, '#7cc4f0'], [Infinity, '#c9e8ff']];
  var SL_CAP = 14000;   // snow-level axis top, ft (higher values drawn at the top)
  var LABEL_AT = { BCL: '14181500', FOS: '14187200' };
  var st = { el: null, sel: 'CGR', d: {}, err: null, hz: null };
  var fDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', day: 'numeric' });
  var fHr = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric' });
  var fHM = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function name(c) { var p = (H.projects || []).filter(function (x) { return x.code === c; })[0]; return p ? p.name : c; }
  function shade(v) { if (v == null) return '#20242a'; for (var i = 0; i < SCALE.length; i++) if (v < SCALE[i][0]) return SCALE[i][1]; return SCALE[SCALE.length - 1][1]; }
  function ink(v) { return v != null && v >= 2 ? '#0e1012' : '#e3e5df'; }

  // Share of the basin below the snow level (rain), linear hypsometry between elev [lo, hi]; snow level = freezing − 1000 ft.
  function rainShare(fz, elev, below) {
    if (fz == null || !elev) return null;
    var sl = fz - (below == null ? 1000 : below);
    return Math.max(0, Math.min(1, (sl - elev[0]) / (elev[1] - elev[0])));
  }
  // Rain share over the next `hours`, weighted by the hourly precipitation (null when dry or no freezing level).
  function rainShareOver(precip, fz, elev, hours, below) {
    var w = 0, s = 0;
    for (var i = 0; i < Math.min(hours, precip.length); i++) { var r = rainShare(fz[i], elev, below), p = precip[i]; if (r == null || !(p > 0)) continue; w += p; s += p * r; }
    return w >= 0.05 ? s / w : null;
  }
  // Sum of an archived issuance for a basin over hours ending in (a, b]; null when the window is not covered.
  function issueSum(iss, code, a, b) {
    var v = iss && iss.codes && iss.codes[code], s = 0, n = 0;
    if (!v) return null;
    for (var j = 0; j < v.length; j++) { var te = iss.t0 + (j + 1) * HOUR; if (te > a && te <= b) { n++; if (v[j] != null) s += v[j]; } }
    return n >= Math.round((b - a) / HOUR) - 1 ? s : null;
  }

  // ---- Map ----
  function bbox(fc) {
    var b = [Infinity, Infinity, -Infinity, -Infinity];
    (fc.features || []).forEach(function (f) { rings(f).forEach(function (r) { r.forEach(function (p) { b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]); }); }); });
    return b;
  }
  function rings(f) { var g = f.geometry || {}; return g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? [].concat.apply([], g.coordinates) : []; }
  function area(r) { var a = 0; for (var i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); }
  function centroid(f) { var big = rings(f).slice().sort(function (a, b) { return area(b) - area(a); })[0] || [], x = 0, y = 0; big.forEach(function (p) { x += p[0]; y += p[1]; }); return big.length ? [x / big.length, y / big.length] : null; }
  function mapSVG() {
    var pb = st.d['project-basins'], hu = st.d.huc8, m = st.d.models;
    if (!pb) return '<p class="na">Map loading…</p>';
    var b = bbox(pb), padX = (b[2] - b[0]) * 0.06, padY = (b[3] - b[1]) * 0.05; b = [b[0] - padX, b[1] - padY, b[2] + padX, b[3] + padY];
    var lat0 = (b[1] + b[3]) / 2, kx = Math.cos(lat0 * Math.PI / 180), W = 460, sc = W / ((b[2] - b[0]) * kx), Hh = Math.round((b[3] - b[1]) * sc) + 4;
    var P = function (p) { return [((p[0] - b[0]) * kx * sc).toFixed(1), ((b[3] - p[1]) * sc + 2).toFixed(1)]; };
    var path = function (f) { return rings(f).map(function (r) { return 'M' + r.map(function (p) { return P(p).join(' '); }).join('L') + 'Z'; }).join(''); };
    var h = '';
    if (hu) hu.features.forEach(function (f) { h += '<path class="wx-huc" d="' + path(f) + '"><title>' + esc(f.properties.name) + ' (HUC ' + esc(f.properties.huc8) + ')</title></path>'; });
    // Drainages above the dams, larger first (LOP and DEX share an outline; drawn once, labelled LOP/DEX).
    var feats = pb.features.slice().sort(function (a, c) { return rings(c).reduce(function (s, r) { return s + area(r); }, 0) - rings(a).reduce(function (s, r) { return s + area(r); }, 0); });
    var seen = {}, labs = '';
    feats.forEach(function (f) {
      var c = f.properties.code, key = c === 'DEX' ? 'LOP' : c;
      if (seen[key]) return; seen[key] = 1;
      var v = m && m.basins[c] ? m.basins[c].t72 : null, on = st.sel === c || (key === 'LOP' && st.sel === 'DEX');
      h += '<path class="wx-pb' + (on ? ' on' : '') + '" data-wx-b="' + c + '" d="' + path(f) + '" style="fill:' + shade(v) + '"><title>' + esc(name(c)) + (key === 'LOP' ? ' / Dexter' : '') + ': ' + fmt(v, 2) + ' in next 72 h</title></path>';
      // Drainages that contain an upstream one (BCL ⊃ DET, FOS ⊃ GPR): label at the dam, not the shared centroid.
      var at = LABEL_AT[c] && H.travelMap && H.travelMap.NODES[LABEL_AT[c]], ce = at ? [at[1], at[0] - 0.04] : centroid(f), pp = ce && P(ce);
      if (pp) labs += '<text class="wx-ml" x="' + pp[0] + '" y="' + pp[1] + '" style="fill:' + ink(v) + '" text-anchor="middle"><tspan class="wx-mc" x="' + pp[0] + '" dy="-2">' + (key === 'LOP' ? 'LOP/DEX' : c) + '</tspan><tspan x="' + pp[0] + '" dy="11">' + fmt(v, 2) + '</tspan></text>';
    });
    // Dams and gauges for orientation (js/travelmap.js table).
    var T = H.travelMap, mk = '';
    if (T) Object.keys(T.NODES).forEach(function (k) { var n = T.NODES[k], p = P([n[1], n[0]]); mk += n[3] === 'dam' ? '<rect class="wx-dam" x="' + (p[0] - 2.5) + '" y="' + (p[1] - 2.5) + '" width="5" height="5"><title>' + esc(n[2]) + ' dam</title></rect>' : '<circle class="wx-g" cx="' + p[0] + '" cy="' + p[1] + '" r="2"><title>' + esc(n[2]) + '</title></circle>'; });
    var key = '<div class="wx-key">72 h, in ' + SCALE.map(function (s, i) { return '<i style="background:' + s[1] + '"></i>' + (i === 0 ? '&lt;0.1' : i === SCALE.length - 1 ? '3+' : SCALE[i - 1][0] + '–' + s[0]); }).join('') + '</div>';
    return '<svg class="wx-map" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Basin map shaded by 72-hour forecast rain">' + h + mk + labs + '</svg>' + key;
  }

  // ---- Basin table ----
  function chip(a, b) {
    if (!a) return '';
    var lab = a.label === 'agree' ? 'models agree' : a.label === 'differ' ? 'models differ' : a.label === 'split' ? 'split' : 'dry';
    var tip = b && b.models ? Object.keys(b.models).map(function (k) { var x = b.models[k]; return x.label + ' ' + fmt(x.t72, 2); }).join(' · ') : '';
    return '<span class="wx-chip wx-' + esc(a.label) + '" title="72 h by model: ' + esc(tip) + '">' + lab + '</span>';
  }
  function table() {
    var m = st.d.models, e = st.d.ensemble;
    if (!m) return '<p class="na">Loading forecast…</p>';
    return '<table class="wx-t"><thead><tr><th>Basin</th><th class="num" title="Median of the models">72 h in</th><th class="num" title="Ensemble 10th–90th percentile">range</th><th class="num" title="Share of ensemble members with 1 in or more">≥ 1 in</th><th>models</th></tr></thead><tbody>' +
      ORDER.filter(function (c) { return m.basins[c]; }).map(function (c) {
        var b = m.basins[c], x = e && e.basins[c] && e.basins[c].t72;
        return '<tr class="wx-row' + (st.sel === c ? ' on' : '') + '" data-wx-b="' + c + '" tabindex="0"><th><b>' + c + '</b> <span class="wx-nm">' + esc(name(c)) + '</span></th>' +
          '<td class="num mono"><b>' + fmt(b.t72, 2) + '</b></td><td class="num mono wx-dim">' + (x ? fmt(x.p10, 1) + '–' + fmt(x.p90, 1) : '—') + '</td>' +
          '<td class="num mono' + (x && x.pOver1in >= 0.5 ? ' wx-hot' : '') + '">' + (x ? Math.round(x.pOver1in * 100) + ' %' : '—') + '</td><td>' + chip(b.agree72, b) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  // ---- Selected basin chart ----
  function chart() {
    var c = st.sel, m = st.d.models, e = st.d.ensemble, b = m && m.basins[c], eb = e && e.basins[c];
    if (!b) return '<p class="na">No forecast for this basin.</p>';
    var n = Math.min(b.precip.length, 168), t0 = m.t0, W = 1300, ML = 40, MR = 62, PW = W - ML - MR, H1 = 80, H2 = 74, H3 = 66, G = 14, top2 = H1 + G, top3 = top2 + H2 + G, Hh = top3 + H3 + 18;
    var x = function (i) { return ML + i / n * PW; }, f = function (v) { return v.toFixed(1); }, s = '';
    // days
    for (var d = Math.ceil(t0 / DAY) * DAY + 8 * HOUR; d < t0 + n * HOUR; d += DAY) {
      var xi = x((d - t0) / HOUR);
      if (xi < ML) continue;
      s += '<line class="wx-grid" x1="' + f(xi) + '" x2="' + f(xi) + '" y1="0" y2="' + (Hh - 16) + '"/><text class="wx-ax" x="' + f(xi + 3) + '" y="' + (Hh - 4) + '">' + esc(fDay.format(d)) + '</text>';
    }
    // 1: hourly bars (model mean)
    var pmax = Math.max(0.05, Math.max.apply(null, b.precip.slice(0, n))), y1 = function (v) { return H1 - v / pmax * (H1 - 4); };
    var bars = ''; for (var i = 0; i < n; i++) if (b.precip[i] > 0) bars += 'M' + f(x(i)) + ' ' + H1 + 'V' + f(y1(b.precip[i])) + 'h' + f(Math.max(0.8, PW / n - 0.4)) + 'V' + H1 + 'Z';
    s += '<path class="wx-bar" d="' + bars + '"/><line class="wx-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + H1 + '" y2="' + H1 + '"/>' +
      '<text class="wx-ax" x="' + (ML - 4) + '" y="10" text-anchor="end">' + fmt(pmax, 2) + '</text><text class="wx-lab" x="' + (W - MR + 4) + '" y="12">in/h</text>';
    // 2: cumulative (ensemble p10–p90 band, p50; the model median total as a dot at 24 / 72 h)
    if (eb && eb.cum) {
      var cm = Math.max(0.1, eb.cum.p90[n - 1] || 0), y2 = function (v) { return top2 + H2 - v / cm * (H2 - 4); }, up = '', dn = '', md = '';
      for (var k = 0; k < n; k++) { up += (k ? 'L' : 'M') + f(x(k + 1)) + ' ' + f(y2(eb.cum.p90[k])); md += (k ? 'L' : 'M') + f(x(k + 1)) + ' ' + f(y2(eb.cum.p50[k])); }
      for (k = n - 1; k >= 0; k--) dn += 'L' + f(x(k + 1)) + ' ' + f(y2(eb.cum.p10[k]));
      s += '<path class="wx-band" d="' + up + dn + 'Z"/><path class="wx-p50" d="' + md + '"/><line class="wx-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (top2 + H2) + '" y2="' + (top2 + H2) + '"/>' +
        '<text class="wx-ax" x="' + (ML - 4) + '" y="' + (top2 + 10) + '" text-anchor="end">' + fmt(cm, 1) + '</text><text class="wx-lab" x="' + (W - MR + 4) + '" y="' + (top2 + 12) + '">in total</text>';
      [24, 72].forEach(function (hh) { if (hh <= n) s += '<text class="wx-pt" x="' + f(x(hh)) + '" y="' + f(y2(eb.cum.p90[hh - 1]) - 4) + '" text-anchor="middle">' + fmt(eb.cum.p50[hh - 1], 2) + '</text>'; });
    }
    // 3: snow level (median of the models) against the basin's elevation range
    var SM = H.snowmelt, el = SM && SM.HYPSO[c], fz = b.freezingFt || [], below = SM ? SM.SNOW_BELOW_FZ : 1000, rs = el ? rainShareOver(b.precip, fz, el, 72, below) : null;
    var fzv = fz.slice(0, n).filter(function (v) { return v != null; });
    if (fzv.length && el) {
      var lo = Math.min(el[0], Math.min.apply(null, fzv) - below) - 300, hi = Math.min(SL_CAP, Math.max(el[1], Math.max.apply(null, fzv) - below) + 300), y3 = function (v) { return top3 + H3 - (Math.min(v, hi) - lo) / (hi - lo) * H3; }, sl = '';
      for (var q = 0, pen = false; q < n; q++) { if (fz[q] == null) { pen = false; continue; } sl += (pen ? 'L' : 'M') + f(x(q + 0.5)) + ' ' + f(y3(fz[q] - below)); pen = true; }
      s += '<rect class="wx-elev" x="' + ML + '" width="' + PW + '" y="' + f(y3(el[1])) + '" height="' + f(y3(el[0]) - y3(el[1])) + '"><title>' + esc(name(c)) + ' basin ' + fmt(el[0]) + '–' + fmt(el[1]) + ' ft</title></rect>' +
        '<path class="wx-sl" d="' + sl + '"/>' + (function () { var o = ''; for (var tk = Math.ceil(lo / 2000) * 2000; tk <= hi; tk += 2000) o += '<text class="wx-ax" x="' + (ML - 4) + '" y="' + f(y3(tk) + 3) + '" text-anchor="end">' + tk / 1000 + 'k</text><line class="wx-grid" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f(y3(tk)) + '" y2="' + f(y3(tk)) + '"/>'; return o; })() +
        '<text class="wx-lab" x="' + (W - MR + 4) + '" y="' + (top3 + 12) + '">snow</text><text class="wx-lab" x="' + (W - MR + 4) + '" y="' + (top3 + 23) + '">level ft</text>';
    }
    var x72 = eb && eb.t72, head = '<div class="wx-sh"><b>' + esc(name(c)) + '</b> <span class="mono">' + fmt(b.t72, 2) + ' in</span> next 72 h' +
      (x72 ? ' <span class="wx-dim">(' + fmt(x72.p10, 1) + '–' + fmt(x72.p90, 1) + ' in, ' + Math.round(x72.pOver1in * 100) + ' % chance ≥ 1 in)</span>' : '') +
      (rs != null ? ' · <b>rain on ' + Math.round(rs * 100) + ' %</b> of the basin' : '') + ' ' + chip(b.agree72, b) + '</div>';
    return head + '<svg class="wx-ch" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Hourly rain, cumulative band and snow level">' + s + '</svg>' +
      '<div class="wx-key2"><span><i class="k-bar"></i>rain per hour (model mean)</span><span><i class="k-band"></i>ensemble total, 10–90 %</span><span><i class="k-sl"></i>snow level</span><span><i class="k-el"></i>basin elevation</span></div>';
  }

  // ---- Storm outlook ----
  function storm() {
    var a = st.d.ar, h = '';
    if (a && a.blocks) {
      var cells = a.blocks.map(function (bk) {
        var v = Math.max(bk.ecmwf || 0, bk.gfs || 0);
        return '<i class="wx-ar wx-ar-' + esc(bk.level) + '" title="' + esc(fHr.format(bk.t) + ': ECMWF ' + fmt(bk.ecmwf) + ', GFS ' + fmt(bk.gfs) + ' kg/m/s · ' + bk.level) + '"></i>';
      }).join('');
      var days = a.blocks.filter(function (bk) { return +fH.format(bk.t) < 6; }).map(function (bk) { return '<span>' + esc(fDay.format(bk.t)) + '</span>'; }).join('');
      var peak = a.blocks.reduce(function (p, bk) { var v = Math.max(bk.ecmwf || 0, bk.gfs || 0); return v > p.v ? { v: v, bk: bk } : p; }, { v: -1, bk: null });
      h += '<div class="wx-arrow"><span class="wx-arl" title="' + esc(a.note || '') + '">Atmospheric river (proxy)</span><span class="wx-arc">' + cells + '</span>' +
        '<span class="wx-arp">' + (peak.bk && peak.bk.level !== 'none' ? 'peak ' + esc(peak.bk.level) + ' ' + esc(fHr.format(peak.bk.t)) : 'none in 7 days') + '</span></div><div class="wx-ard">' + days + '</div>';
    } else h += '<p class="na">Storm outlook loading…</p>';
    var al = st.hz && st.hz.alerts ? st.hz.alerts : null;
    h += '<div class="wx-nws">' + (al == null ? '<span class="wx-dim">NWS alerts loading…</span>' : al.length ? al.slice(0, 4).map(function (x) {
      return '<a class="wx-al" href="' + esc(x.url || 'https://www.weather.gov/pqr/') + '" target="_blank" rel="noopener" title="' + esc(x.headline || '') + '">' + esc(x.event) + (x.ends ? ' <span class="wx-dim">to ' + esc(fHr.format(Date.parse(x.ends) || x.ends)) + '</span>' : '') + '</a>';
    }).join('') : '<span class="wx-dim">No NWS alerts for the basin</span>') + '</div>';
    return h;
  }

  // ---- Revisions (archived forecast cycles) ----
  function revisions() {
    var arc = st.d.rain, c = st.sel, now = Date.now(), a = Math.floor(now / HOUR) * HOUR, b = a + 72 * HOUR;
    var rows = arc && arc.issues ? arc.issues.map(function (iss) { return { at: iss.at, v: issueSum(iss, c, a, b) }; }).filter(function (r) { return r.v != null; }) : [];
    var cur = st.d.models && st.d.models.basins[c] ? st.d.models.basins[c].t72 : null;
    if (!rows.length) return '<p class="wx-dim">No earlier cycles archived yet.</p>';
    var mx = Math.max.apply(null, rows.map(function (r) { return r.v; }).concat(cur || 0, 0.1));
    return '<div class="wx-rev">' + rows.map(function (r) { return '<div class="wx-rr"><span class="mono">' + esc(fHM.format(r.at)) + '</span><i style="width:' + Math.round(r.v / mx * 100) + '%"></i><b class="mono">' + fmt(r.v, 2) + '</b></div>'; }).join('') +
      (cur != null ? '<div class="wx-rr now"><span class="mono">now (models)</span><i style="width:' + Math.round(cur / mx * 100) + '%"></i><b class="mono">' + fmt(cur, 2) + '</b></div>' : '') + '</div>';
  }

  function render() {
    if (!st.el) return;
    var m = st.d.models, v = st.d.verify, body = st.el.querySelector('.view-body');
    if (!m && st.err) { body.innerHTML = '<p class="na">Weather data did not load.</p>'; return; }
    body.innerHTML =
      '<p class="wx-cap">' + (m ? 'Forecast from ' + esc(fHM.format(m.t0)) + ' · 6 models' + (st.d.ensemble ? ' · ' + st.d.ensemble.basins[ORDER[0]].members + ' ensemble members' : '') : 'Loading…') +
      (v && v.line ? ' · <span title="' + esc(v.note || '') + '">' + esc(v.line) + '</span>' : '') + '</p>' +
      '<div class="wx-top"><div class="wx-mapbox">' + mapSVG() + '</div><div class="wx-tbox">' + table() + '</div></div>' +
      '<section class="wx-sec"><h3>Selected basin</h3>' + chart() + '</section>' +
      '<div class="wx-two"><section class="wx-sec"><h3>Storm outlook</h3>' + storm() + '</section>' +
      '<section class="wx-sec"><h3>Next 72 h, ' + esc(st.sel) + ', by forecast cycle</h3>' + revisions() + '</section></div>';
  }
  function select(c) { if (c && c !== st.sel) { st.sel = c; render(); } }

  H.views.weather = {
    title: 'Weather',
    render: function (el) {
      st.el = el;
      el.addEventListener('click', function (e) { var t = e.target.closest && e.target.closest('[data-wx-b]'); if (t) select(t.getAttribute('data-wx-b')); });
      el.addEventListener('keydown', function (e) { var t = e.target.closest && e.target.closest('[data-wx-b]'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(t.getAttribute('data-wx-b')); } });
      render();
      var W = H.weather;
      ['models', 'ensemble', 'ar', 'verify', 'huc8', 'project-basins'].forEach(function (k) {
        W.pageData(k).then(function (d) { st.d[k] = d; if (k === 'models' && !d) st.err = 'models'; render(); });
      });
      if (H.http) H.http.fetchJson('data/forecast-archive/rain.json?t=' + Math.floor(Date.now() / 600000), {}, 15000, 1).then(function (d) { st.d.rain = d; render(); }, function () { st.d.rain = null; });
      if (H.hazards) H.hazards.load().then(function (r) { st.hz = r; render(); }, function () { st.hz = { alerts: [] }; render(); });
    },
    _rainShare: rainShare, _rainShareOver: rainShareOver, _issueSum: issueSum, _shade: shade, _st: st
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.views.weather;
})(typeof self !== 'undefined' ? self : this);
