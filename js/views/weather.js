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
  var fWk = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' });
  var fH2 = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fMD = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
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
    return '<table class="wx-t"><thead><tr><th>Basin</th><th class="num" title="Median of the models">72 h in</th><th class="num" title="Ensemble 10th–90th percentile">range</th><th class="num" title="Share of ensemble members with 1 in or more">≥ 1 in</th><th class="num" title="72 h now minus the earlier archived forecast for the same hours">Δ prev</th><th>models</th></tr></thead><tbody>' +
      ORDER.filter(function (c) { return m.basins[c]; }).map(function (c) {
        var b = m.basins[c], x = e && e.basins[c] && e.basins[c].t72, w = was72(c, Date.now());
        return '<tr class="wx-row' + (st.sel === c ? ' on' : '') + '" data-wx-b="' + c + '" tabindex="0"><th><b>' + c + '</b> <span class="wx-nm">' + esc(name(c)) + '</span></th>' +
          '<td class="num mono"><b>' + fmt(b.t72, 2) + '</b></td><td class="num mono wx-dim">' + (x ? fmt(x.p10, 1) + '–' + fmt(x.p90, 1) : '—') + '</td>' +
          '<td class="num mono' + (x && x.pOver1in >= 0.5 ? ' wx-hot' : '') + '">' + (x ? Math.round(x.pOver1in * 100) + ' %' : '—') + '</td><td class="num mono' + (w && w.d >= 0.1 ? ' wx-up' : w && w.d <= -0.1 ? ' wx-dn' : ' wx-dim') + '"' + (w ? ' title="was ' + fmt(w.was, 2) + ' in at ' + esc(w.name) + '"' : '') + '>' + (w ? (w.d > 0 ? '+' : w.d < 0 ? '−' : '±') + fmt(Math.abs(w.d), 1) : '—') + '</td><td>' + chip(b.agree72, b) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  // ---- This forecast vs an earlier one (data/forecast-archive/rain.json) ----
  // The archived issuance ~24 h before the newest (else the previous cycle). -> { iss, ago: 'day' | 'cycle' } | null
  function earlier(arc) {
    var list = arc && arc.issues ? arc.issues.slice().sort(function (a, b) { return a.at - b.at; }) : [];
    if (list.length < 2) return null;
    var last = list[list.length - 1], day = null, cyc = null;
    list.forEach(function (x) { if (x.at <= last.at - 23 * HOUR) day = x; if (x.slot < last.slot) cyc = x; });
    return day ? { iss: day, ago: 'day' } : cyc ? { iss: cyc, ago: 'cycle' } : null;
  }
  // "12Z yesterday" / "18Z today" / "06Z Tue" for an issuance's model cycle.
  function cycleName(iss, now) {
    var sl = iss.slot != null ? iss.slot : iss.at, z = ('0' + new Date(sl).getUTCHours()).slice(-2) + 'Z';
    var dd = Math.round((Math.floor(now / DAY) - Math.floor(sl / DAY)));
    return z + ' ' + (dd === 0 ? 'today' : dd === 1 ? 'yesterday' : fWk.format(sl));
  }
  // { was, d, name } for a basin's next 72 h vs the earlier forecast, or null.
  function zName(t, now) {
    var z = ('0' + new Date(t).getUTCHours()).slice(-2) + 'Z', dd = Math.floor(now / DAY) - Math.floor(t / DAY);
    return z + ' ' + (dd === 0 ? 'today' : dd === 1 ? 'yesterday' : fWk.format(t));
  }
  // A basin's next 72 h now vs an earlier forecast. Preferred: the six-model archive, like for like (the same whole 6-h
  // blocks, median of the models; data/forecast-archive/models.json). Fallback: the alerts' rain archive.
  // -> { now, was, d, name, hours, src: 'models' | 'rain', iss } | null
  function was72(c, now) {
    var m = st.d.models, b = m && m.basins[c], W = H.weather, ma = st.d['models-archive'];
    if (b && b.blocks && ma && W && W.wasIssue && W.medianWindow) {
      var iss = W.wasIssue(ma, m.latestRun, 24) || W.wasIssue(ma, m.latestRun, 6), a = b.blocks.start, bb = a + 72 * HOUR;
      var nv = W.medianWindow(b.blocks, a, bb), wv = iss && iss.basins && iss.basins[c] ? W.medianWindow(iss.basins[c], a, bb) : null;
      if (nv != null && wv != null) return { now: nv, was: wv, d: nv - wv, name: zName(iss.latestRun || iss.t0, now), from: a, src: 'models', iss: iss };
      return null;
    }
    var e = earlier(st.d.rain);
    if (!e || !b || b.t72 == null) return null;
    var a2 = Math.floor(now / HOUR) * HOUR, v = issueSum(e.iss, c, a2, a2 + 72 * HOUR);
    return v == null ? null : { now: b.t72, was: v, d: b.t72 - v, name: cycleName(e.iss, now), src: 'rain', iss: e.iss };
  }
  // Cumulative median of an archived run's 6-h blocks for a basin, from `from`: [{ t (block end), v }].
  function blockCum(bl, from) {
    if (!bl || !bl.models) return null;
    var keys = Object.keys(bl.models), n = keys.reduce(function (x, k) { return Math.max(x, bl.models[k].length); }, 0), acc = 0, out = [];
    for (var k = 0; k < n; k++) {
      var s0 = bl.start + k * 6 * HOUR; if (s0 < from) continue;
      var vs = keys.map(function (q) { return bl.models[q][k]; }).filter(function (v) { return v != null; }).sort(function (x, y) { return x - y; });
      if (!vs.length) break;
      var mid = vs.length >> 1; acc += vs.length % 2 ? vs[mid] : (vs[mid - 1] + vs[mid]) / 2; out.push({ t: s0 + 6 * HOUR, v: acc });
    }
    return out.length ? out : null;
  }

  // ---- Selected basin chart: rain (bars, in/hr; cumulative line and ensemble band, in total), snow level vs the
  // basin's elevations, the AR proxy — one time axis ----
  function niceStep(max, n) { var r = max / (n || 3), p = Math.pow(10, Math.floor(Math.log(r) / Math.LN10)), k = r / p; return (k <= 1 ? 1 : k <= 2 ? 2 : k <= 5 ? 5 : 10) * p; }
  function chart() {
    var c = st.sel, m = st.d.models, e = st.d.ensemble, b = m && m.basins[c], eb = e && e.basins[c], now = Date.now();
    if (!b) return '<p class="na">No forecast for this basin.</p>';
    var n = Math.min(b.precip.length, 168), t0 = m.t0, W = 1300, ML = 64, MR = 64, PW = W - ML - MR;
    var RT = 20, RH = 150, ST = RT + RH + 30, SH = 120, AT = ST + SH + 18, AH = 16, Hh = AT + AH + 22;
    var x = function (i) { return ML + i / n * PW; }, f = function (v) { return v.toFixed(1); }, s = '';
    // time axis: midnight grid across the panels, day names at noon
    for (var d = Math.ceil((t0 + 8 * HOUR) / DAY) * DAY - 16 * HOUR; d < t0 + n * HOUR; d += DAY) {
      var xi = x((d - t0) / HOUR), xm = x((d + 12 * HOUR - t0) / HOUR);
      if (xi > ML) s += '<line class="wx-grid" x1="' + f(xi) + '" x2="' + f(xi) + '" y1="' + RT + '" y2="' + (AT + AH) + '"/>';
      if (xm > ML + 10 && xm < W - MR - 10) s += '<text class="wx-ax" x="' + f(xm) + '" y="' + (Hh - 6) + '" text-anchor="middle">' + esc(fDay.format(d + 12 * HOUR)) + '</text>';
    }
    // Rain: bars on the left axis (in/hr)
    var pmax = Math.max(0.02, Math.max.apply(null, b.precip.slice(0, n))), ps = niceStep(pmax, 3), ptop = Math.ceil(pmax / ps) * ps, yb = function (v) { return RT + RH - v / ptop * RH; };
    for (var tk = 0; tk <= ptop + 1e-9; tk += ps) s += '<line class="wx-hg" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f(yb(tk)) + '" y2="' + f(yb(tk)) + '"/><text class="wx-ax" x="' + (ML - 6) + '" y="' + f(yb(tk) + 3) + '" text-anchor="end">' + fmt(tk, ps < 0.01 ? 3 : 2) + '</text>';
    var bars = ''; for (var i = 0; i < n; i++) if (b.precip[i] > 0) bars += 'M' + f(x(i)) + ' ' + (RT + RH) + 'V' + f(yb(b.precip[i])) + 'h' + f(Math.max(0.8, PW / n - 0.5)) + 'V' + (RT + RH) + 'Z';
    s += '<path class="wx-bar" d="' + bars + '"/>';
    // Cumulative on the right axis (in total): model-mean line, ensemble 10–90 % band, the earlier forecast dashed
    var cum = [], acc = 0; for (i = 0; i < n; i++) { acc += b.precip[i] || 0; cum.push(acc); }
    var wv = was72(c, now), gh = null;
    var ghB = wv && wv.src === 'models' ? blockCum(wv.iss.basins[c], wv.from) : null;
    if (wv && wv.src === 'rain') { gh = []; var g0 = Math.floor(now / HOUR) * HOUR, ga = 0, vv = wv.iss.codes[c]; for (i = 0; i < n; i++) { var te = t0 + (i + 1) * HOUR, j2 = Math.round((te - wv.iss.t0) / HOUR) - 1; if (te > g0 && vv && j2 >= 0 && j2 < vv.length && vv[j2] != null) ga += vv[j2]; gh.push(j2 >= 0 && vv && j2 < vv.length ? ga : null); } }
    var cmax = Math.max(0.1, cum[n - 1], eb && eb.cum ? eb.cum.p90[n - 1] : 0, gh ? Math.max.apply(null, gh.filter(function (v) { return v != null; }).concat(0)) : 0, wv && wv.src === 'models' ? wv.was : 0), cs = niceStep(cmax, 3), ctop = Math.ceil(cmax / cs) * cs, yc = function (v) { return RT + RH - v / ctop * RH; };
    for (tk = 0; tk <= ctop + 1e-9; tk += cs) s += '<text class="wx-ax wx-axr" x="' + (W - MR + 6) + '" y="' + f(yc(tk) + 3) + '">' + fmt(tk, cs < 1 ? 1 : 0) + '</text>';
    if (eb && eb.cum) {
      var up = '', dn = '';
      for (i = 0; i < n; i++) up += (i ? 'L' : 'M') + f(x(i + 1)) + ' ' + f(yc(eb.cum.p90[i]));
      for (i = n - 1; i >= 0; i--) dn += 'L' + f(x(i + 1)) + ' ' + f(yc(eb.cum.p10[i]));
      s += '<path class="wx-band" d="' + up + dn + 'Z"/>';
    }
    if (ghB) { var gq = 'M' + f(x((wv.from - t0) / HOUR)) + ' ' + f(yc(0)); ghB.forEach(function (p) { var xi2 = (p.t - t0) / HOUR; if (xi2 <= n) gq += 'L' + f(x(xi2)) + ' ' + f(yc(p.v)); }); s += '<path class="wx-ghost" d="' + gq + '"/>'; gh = gh || []; }
    if (gh && gh.length) { var gp = '', pen = false; for (i = 0; i < n; i++) { if (gh[i] == null) { pen = false; continue; } gp += (pen ? 'L' : 'M') + f(x(i + 1)) + ' ' + f(yc(gh[i])); pen = true; } s += '<path class="wx-ghost" d="' + gp + '"/>'; }
    var cl = ''; for (i = 0; i < n; i++) cl += (i ? 'L' : 'M') + f(x(i + 1)) + ' ' + f(yc(cum[i]));
    s += '<path class="wx-cum" d="' + cl + '"/>';
    [24, 72].forEach(function (hh) { if (hh <= n) s += '<circle class="wx-cd" cx="' + f(x(hh)) + '" cy="' + f(yc(cum[hh - 1])) + '" r="3"/><text class="wx-pt" x="' + f(x(hh)) + '" y="' + f(yc(cum[hh - 1]) - 7) + '" text-anchor="middle">' + hh + ' h</text>'; });
    s += '<line class="wx-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (RT + RH) + '" y2="' + (RT + RH) + '"/>' +
      '<text class="wx-unit" x="' + (ML - 6) + '" y="' + (RT - 9) + '" text-anchor="end">in/hr</text><text class="wx-unit" x="' + (W - MR + 6) + '" y="' + (RT - 9) + '">in total</text>';
    // Snow level vs the basin's elevations
    var SM = H.snowmelt, el = SM && SM.HYPSO[c], fz = b.freezingFt || [], below = SM ? SM.SNOW_BELOW_FZ : 1000, rs = el ? rainShareOver(b.precip, fz, el, 72, below) : null;
    var fzv = fz.slice(0, n).filter(function (v) { return v != null; });
    if (el) {
      var lo = Math.floor(Math.min(el[0], fzv.length ? Math.min.apply(null, fzv) - below : el[0]) / 1000) * 1000, hi = Math.min(SL_CAP, Math.ceil(Math.max(el[1], fzv.length ? Math.max.apply(null, fzv) - below : el[1]) / 1000) * 1000);
      lo = Math.max(0, lo); var ys = function (v) { return ST + SH - (Math.max(lo, Math.min(v, hi)) - lo) / (hi - lo) * SH; }, es = niceStep(hi - lo, 3);
      for (tk = Math.ceil(lo / es) * es; tk <= hi; tk += es) s += '<line class="wx-hg" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f(ys(tk)) + '" y2="' + f(ys(tk)) + '"/><text class="wx-ax" x="' + (ML - 6) + '" y="' + f(ys(tk) + 3) + '" text-anchor="end">' + fmt(tk) + '</text>';
      s += '<rect class="wx-elev" x="' + ML + '" width="' + PW + '" y="' + f(ys(el[1])) + '" height="' + f(ys(el[0]) - ys(el[1])) + '"/>';
      if (fzv.length) {
        // the part of the basin above the snow level (snow), then the snow-level line
        var top = '', bot = '', sl = ''; pen = false;
        for (i = 0; i < n; i++) { var sv = fz[i] == null ? null : fz[i] - below; if (sv == null) { pen = false; continue; } var cut = Math.max(el[0], Math.min(el[1], sv)); top += (top ? 'L' : 'M') + f(x(i + 0.5)) + ' ' + f(ys(el[1])); bot = 'L' + f(x(i + 0.5)) + ' ' + f(ys(cut)) + bot; sl += (pen ? 'L' : 'M') + f(x(i + 0.5)) + ' ' + f(ys(sv)); pen = true; }
        s += '<path class="wx-snow" d="' + top + bot + 'Z"/><path class="wx-sl" d="' + sl + '"/>';
        var li = Math.min(n - 1, 71), lv = fz[li] == null ? null : fz[li] - below;
        if (lv != null) s += '<text class="wx-dl" x="' + f(x(li) + 6) + '" y="' + f(ys(lv) - 5) + '">snow level</text>';
      }
      s += '<text class="wx-dl wx-dim2" x="' + (W - MR - 6) + '" y="' + f(ys(el[0]) - 5) + '" text-anchor="end">basin elevations ' + fmt(el[0]) + '–' + fmt(el[1]) + ' ft</text>' +
        (rs != null ? '<text class="wx-dl wx-rs" x="' + (W - MR - 6) + '" y="' + (ST + 12) + '" text-anchor="end">rain on ' + Math.round(rs * 100) + ' % of basin (72 h)</text>' : '') +
        '<text class="wx-unit" x="' + (ML - 6) + '" y="' + (ST - 9) + '" text-anchor="end">ft</text>';
    }
    // AR proxy (Newport), 6-h blocks on the same time axis
    var a = st.d.ar;
    if (a && a.blocks) a.blocks.forEach(function (bk) {
      var i0 = (bk.t - t0) / HOUR, i1 = i0 + 6; if (i1 <= 0 || i0 >= n) return;
      var xa = x(Math.max(0, i0)), xb = x(Math.min(n, i1));
      s += '<rect class="wx-ar wx-ar-' + esc(bk.level) + '" x="' + f(xa + 0.5) + '" y="' + AT + '" width="' + f(Math.max(0.5, xb - xa - 1)) + '" height="' + AH + '"><title>' + esc(fHr.format(bk.t) + ': ' + bk.level + ' (ECMWF ' + fmt(bk.ecmwf) + ', GFS ' + fmt(bk.gfs) + ')') + '</title></rect>';
    });
    s += '<text class="wx-unit" x="' + (ML - 6) + '" y="' + (AT + 12) + '" text-anchor="end">AR</text>';
    var x72 = eb && eb.t72, tag = '';
    if (wv && Math.abs(wv.d) >= 0.1) {
      var up = wv.d > 0, cls = up && wv.d >= 0.25 ? 'wx-rise' : !up ? 'wx-fall' : '';
      var tip = wv.src === 'models' ? 'Same 72 h (whole 6-h blocks from ' + fHr.format(wv.from) + '), median of the six models: ' + fmt(wv.was, 2) + ' in in the run of ' + wv.name + ', ' + fmt(wv.now, 2) + ' in now' : 'Next 72 h: ' + fmt(wv.was, 2) + ' in in the forecast cycle ' + wv.name + ' (archived), ' + fmt(wv.now, 2) + ' in now';
      tag = ' · <span class="wx-was ' + cls + '" title="' + esc(tip) + '">' + (up ? '▲ +' : '▼ −') + fmt(Math.abs(wv.d), 2) + ' vs ' + esc(wv.name) + '</span>';
    }
    var head = '<div class="wx-sh"><b>' + esc(name(c)) + '</b> · 72 h: <b class="mono">' + fmt(b.t72, 2) + ' in</b>' + tag +
      (x72 ? ' <span class="wx-dim">· ensemble ' + fmt(x72.p10, 1) + '–' + fmt(x72.p90, 1) + ' in, ' + Math.round(x72.pOver1in * 100) + ' % ≥ 1 in</span>' : '') + ' ' + chip(b.agree72, b) + '</div>';
    return head + '<div class="wx-chs"><svg class="wx-ch" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Rain per hour and running total, snow level, atmospheric-river proxy">' + s + '</svg></div>' +
      '<div class="wx-key2"><span><i class="k-bar"></i>rain/hr</span><span><i class="k-cum"></i>total (model mean)</span><span><i class="k-band"></i>ensemble 10–90 %</span>' + (gh ? '<span><i class="k-gh"></i>earlier forecast</span>' : '') +
      '<span><i class="k-sl"></i>snow level</span><span><i class="k-snow"></i>snow</span><span class="wx-ark">AR strength (coast proxy): <i class="wx-ar-weak"></i>weak <i class="wx-ar-moderate"></i>moderate <i class="wx-ar-strong"></i>strong</span></div>';
  }

  // ---- NWS alerts ----
  function storm() {
    var al = st.hz && st.hz.alerts ? st.hz.alerts : null;
    return '<div class="wx-nws"><span class="wx-dim">NWS:</span> ' + (al == null ? '<span class="wx-dim">loading…</span>' : al.length ? al.slice(0, 4).map(function (x) {
      return '<a class="wx-al" href="' + esc(x.url || 'https://www.weather.gov/pqr/') + '" target="_blank" rel="noopener" title="' + esc(x.headline || '') + '">' + esc(x.event) + (x.ends ? ' <span class="wx-dim">to ' + esc(fHr.format(Date.parse(x.ends) || x.ends)) + '</span>' : '') + '</a>';
    }).join('') : '<span class="wx-dim">no alerts for the basin</span>') + '</div>';
  }

  // ---- Revisions (archived forecast cycles) ----
  function revisions() {
    var ma = st.d['models-archive'], hist = ma && ma.history ? ma.history.filter(function (h) { return h.t && h.t[st.sel] && h.t[st.sel][1] != null; }) : [];
    if (hist.length) {
      var rows2 = hist.slice(-10), mx2 = Math.max.apply(null, rows2.map(function (h) { return h.t[st.sel][1]; }).concat(0.1)), now2 = Date.now();
      return '<div class="wx-rev">' + rows2.map(function (h, i) { var v = h.t[st.sel][1], last = i === rows2.length - 1; return '<div class="wx-rr' + (last ? ' now' : '') + '"><span class="mono">' + esc(h.latestRun ? zName(h.latestRun, now2) : fHM.format(h.at)) + '</span><i style="width:' + Math.round(v / mx2 * 100) + '%"></i><b class="mono">' + fmt(v, 2) + '</b></div>'; }).join('') + '</div>';
    }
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
    body.innerHTML = '<p class="wx-cap">' + runLine(m) + (v && v.line ? ' · <span title="' + esc(v.note || '') + '">' + esc(v.line) + '</span>' : '') + '</p>' +
      '<div class="wx-top"><div class="wx-mapbox">' + mapSVG() + '</div><div class="wx-tbox">' + table() + '</div></div>' +
      '<section class="wx-sec"><h3>Selected basin</h3>' + chart() + storm() + '</section>' +
      '<section class="wx-sec"><h3>72 h total by model run, ' + esc(st.sel) + '</h3>' + revisions() + '</section>';
  }
  // "Model run 12Z Dec 11 · fetched 11:42 PT · next ~16:17 PT"; purple when the fetch is over 8 h old.
  var CRON_H = [4, 10, 16, 22], CRON_M = 17;
  function nextRun(now) { var d = Math.floor(now / DAY) * DAY; for (var k = 0; k < 8; k++) { var t = d + Math.floor(k / 4) * DAY + CRON_H[k % 4] * HOUR + CRON_M * 60000; if (t > now) return t; } return null; }
  // Model run hours (Open-Meteo metadata, models.json runs): "ECMWF 12Z · GFS 06Z · …"; else the cycle inferred from the
  // fetch time. -> html
  function runsText(m) {
    var lab = m.modelLabels || {}, rs = m.runs || {}, items = Object.keys(rs).filter(function (k) { return rs[k] && rs[k].init; }).map(function (k) { return (lab[k] || k) + ' ' + ('0' + new Date(rs[k].init).getUTCHours()).slice(-2) + 'Z'; });
    if (items.length) return 'Runs ' + items.join(' · ');
    var gen = Date.parse(m.generated) || null, FV = H.fcstVintage, run = m.latestRun || (gen && FV ? FV.slotOf(gen) : null);
    return run != null ? 'Model run ' + ('0' + new Date(run).getUTCHours()).slice(-2) + 'Z ' + fMD.format(run) : '';
  }
  function ago(ms) { var h = Math.round(ms / HOUR); return h < 1 ? 'just now' : h < 48 ? h + ' h ago' : Math.round(h / 24) + ' d ago'; }
  // "Runs ECMWF 12Z · GFS 06Z … · fetched 11:42 PT (2 h ago) · next ~14:17 PT"; the fetch in purple when over 8 h old.
  function runLine(m) {
    if (!m) return 'Loading…';
    var now = Date.now(), gen = Date.parse(m.generated) || null, nx = nextRun(now), stale = gen && now - gen > 8 * HOUR;
    var hm = function (t) { return fH2.format(t).replace(/^24/, '00'); }, rt = runsText(m);
    return '<span title="' + esc('6 deterministic models' + (st.d.ensemble ? ', ' + st.d.ensemble.basins[ORDER[0]].members + ' ensemble members' : '') + '; Open-Meteo, refreshed every 6 h') + '">' + esc(rt) + '</span>' +
      (gen ? (rt ? ' · ' : '') + '<b class="' + (stale ? 'wx-stale' : 'wx-fresh') + '">fetched ' + esc(hm(gen)) + ' PT (' + ago(now - gen) + ')</b>' : '') +
      (nx ? ' · next ~' + esc(hm(nx)) + ' PT' : '');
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
      ['models', 'ensemble', 'ar', 'verify', 'huc8', 'project-basins', 'models-archive'].forEach(function (k) {
        W.pageData(k).then(function (d) { st.d[k] = d; if (k === 'models' && !d) st.err = 'models'; render(); });
      });
      if (H.http) H.http.fetchJson('data/forecast-archive/rain.json?t=' + Math.floor(Date.now() / 600000), {}, 15000, 1).then(function (d) { st.d.rain = d; render(); }, function () { st.d.rain = null; });
      if (H.hazards) H.hazards.load().then(function (r) { st.hz = r; render(); }, function () { st.hz = { alerts: [] }; render(); });
    },
    _rainShare: rainShare, _runsText: runsText, _blockCum: blockCum, _ago: ago, _earlier: earlier, _cycleName: cycleName, _nextRun: nextRun, _niceStep: niceStep, _rainShareOver: rainShareOver, _issueSum: issueSum, _shade: shade, _st: st
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.views.weather;
})(typeof self !== 'undefined' ? self : this);
