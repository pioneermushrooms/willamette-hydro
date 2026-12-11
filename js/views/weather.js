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
  // Dam and gauge positions for the Overview embed (lat, lon).
  var DAM_LL = { HCR: [43.712, -122.424], LOP: [43.915, -122.755], DEX: [43.917, -122.810], FAL: [43.950, -122.756], COT: [43.716, -123.054], DOR: [43.787, -122.957],
    CGR: [44.128, -122.244], BLU: [44.172, -122.330], FRN: [44.117, -123.297], DET: [44.721, -122.250], BCL: [44.752, -122.285], GPR: [44.426, -122.550], FOS: [44.415, -122.672] };
  var GAUGE_LL = { '14158050': [44.056, -123.087], '14166000': [44.270, -123.172], '14162500': [44.125, -122.470], '14163150': [44.103, -122.681], '14165500': [44.113, -123.047], '14152000': [43.998, -122.906], '14157500': [43.978, -123.004] };
  var LABEL_AT = { BCL: '14181500', FOS: '14187200' };
  var st = { el: null, sel: 'CGR', d: {}, err: null, hz: null };
  var fDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', day: 'numeric' });
  var fHr = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric' });
  var fHM = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fDn = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', day: 'numeric' }), fHa = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric' });
  function roTime(t) { return fWk.format(t) + ' ' + fDn.format(t) + ' · ' + fHa.format(t); }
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
    if (st.inEmbed) {
      // Overview embed: every dam and gauge, clickable (data-wx-pick = project / station id), the selected one ringed
      (H.projects || []).forEach(function (pr) { var ll = DAM_LL[pr.code]; if (!ll) return; var p = P([ll[1], ll[0]]), on = st.embed.selId === pr.id;
        mk += '<g class="wx-pick' + (on ? ' on' : '') + '" data-wx-pick="' + pr.id + '" tabindex="0" role="button" aria-label="' + esc(pr.name) + '"><rect class="wx-dam2" x="' + (p[0] - 4.5) + '" y="' + (p[1] - 4.5) + '" width="9" height="9" rx="1.5"/><title>' + esc(pr.name) + '</title></g>'; });
      (H.stations || []).forEach(function (sn) { var ll = GAUGE_LL[sn.site]; if (!ll) return; var p = P([ll[1], ll[0]]), on = st.embed.selId === sn.id;
        mk += '<g class="wx-pick' + (on ? ' on' : '') + '" data-wx-pick="' + sn.id + '" tabindex="0" role="button" aria-label="' + esc(sn.name) + '"><circle class="wx-g2" cx="' + p[0] + '" cy="' + p[1] + '" r="4.5"/><title>' + esc(sn.name) + '</title></g>'; });
    } else if (T) Object.keys(T.NODES).forEach(function (k) { var n = T.NODES[k], p = P([n[1], n[0]]); mk += n[3] === 'dam' ? '<rect class="wx-dam" x="' + (p[0] - 2.5) + '" y="' + (p[1] - 2.5) + '" width="5" height="5"><title>' + esc(n[2]) + ' dam</title></rect>' : '<circle class="wx-g" cx="' + p[0] + '" cy="' + p[1] + '" r="2"><title>' + esc(n[2]) + '</title></circle>'; });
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
    var tgt = st.inEmbed ? st.embed.el : st.el, narrow = tgt && tgt.clientWidth && tgt.clientWidth < (st.inEmbed ? 1000 : 700), n = Math.min(b.precip.length, 168), t0 = m.t0, W = narrow ? 760 : 1300, ML = narrow ? 52 : 64, MR = narrow ? 52 : 64, PW = W - ML - MR;
    var RT = 20, RH = narrow ? 130 : 150, ST = RT + RH + 30, SH = 64, AT = ST + SH + 30, AH = 58, Hh = AT + AH + 22;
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
    // Share of the basin getting rain (not snow), 0–100 %: blue = rain, grey = snow
    var SM = H.snowmelt, el = SM && SM.HYPSO[c], fz = b.freezingFt || [], below = SM ? SM.SNOW_BELOW_FZ : 1000, rs = el ? rainShareOver(b.precip, fz, el, 72, below) : null;
    var share = []; for (i = 0; i < n; i++) share.push(el ? rainShare(fz[i], el, below) : null);
    var ysh = function (v) { return ST + SH - v * SH; };
    [0, 0.5, 1].forEach(function (v) { s += '<line class="wx-hg" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f(ysh(v)) + '" y2="' + f(ysh(v)) + '"/><text class="wx-ax" x="' + (ML - 6) + '" y="' + f(ysh(v) + 3) + '" text-anchor="end">' + Math.round(v * 100) + '</text>'; });
    if (share.some(function (v) { return v != null; })) {
      var rp = '', sp = '';
      for (i = 0; i < n; i++) {
        if (share[i] == null) continue;
        var xa = f(x(i)), w = f(Math.max(0.6, PW / n + 0.3)), yv = ysh(share[i]);
        rp += 'M' + xa + ' ' + (ST + SH) + 'V' + f(yv) + 'h' + w + 'V' + (ST + SH) + 'Z';
        sp += 'M' + xa + ' ' + ST + 'V' + f(yv) + 'h' + w + 'V' + ST + 'Z';
      }
      s += '<path class="wx-rainsh" d="' + rp + '"/><path class="wx-snowsh" d="' + sp + '"/>';
      // one snow-level label: at the heaviest rain hour of the next 72 h
      var hi = -1, hv = 0; for (i = 0; i < Math.min(n, 72); i++) if ((b.precip[i] || 0) > hv && fz[i] != null) { hv = b.precip[i]; hi = i; }
      if (hi >= 0) s += '<text class="wx-dl" x="' + f(Math.min(W - MR - 140, x(hi) + 6)) + '" y="' + (ST + 13) + '">snow level ' + fmt(Math.round((fz[hi] - below) / 100) * 100) + ' ft</text>';
    }
    s += '<text class="wx-unit" x="' + (ML - 6) + '" y="' + (ST - 9) + '" text-anchor="end">% rain</text>' +
      (rs != null ? '<text class="wx-dl wx-rs" x="' + (W - MR - 6) + '" y="' + (ST - 8) + '" text-anchor="end">72 h: rain on ' + Math.round(rs * 100) + ' % of basin</text>' : '');
    // AR proxy (Newport): hourly value (larger of ECMWF / GFS), filled by level, with the 250 / 500 / 750 lines
    var a = st.d.ar, arv = [];
    if (a && a.hourly) {
      var off = Math.round(((a.t0 || t0) - t0) / HOUR);
      for (i = 0; i < n; i++) { var k2 = i - off, e1 = a.hourly.ecmwf && a.hourly.ecmwf[k2], g1 = a.hourly.gfs && a.hourly.gfs[k2]; arv.push(e1 == null && g1 == null ? null : Math.max(e1 || 0, g1 || 0)); }
      var amax = Math.max(800, Math.max.apply(null, arv.filter(function (v) { return v != null; }).concat(0))), ya = function (v) { return AT + AH - Math.min(v, amax) / amax * AH; };
      var lv = function (v) { return v >= 750 ? 'strong' : v >= 500 ? 'moderate' : v >= 250 ? 'weak' : 'none'; }, paths = { none: '', weak: '', moderate: '', strong: '' };
      for (i = 0; i < n; i++) if (arv[i] != null && arv[i] > 0) paths[lv(arv[i])] += 'M' + f(x(i)) + ' ' + (AT + AH) + 'V' + f(ya(arv[i])) + 'h' + f(Math.max(0.6, PW / n + 0.3)) + 'V' + (AT + AH) + 'Z';
      Object.keys(paths).forEach(function (k3) { if (paths[k3]) s += '<path class="wx-arf wx-arf-' + k3 + '" d="' + paths[k3] + '"/>'; });
      [[250, 'weak'], [500, 'mod'], [750, 'strong']].forEach(function (q) { s += '<line class="wx-arl" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f(ya(q[0])) + '" y2="' + f(ya(q[0])) + '"/><text class="wx-ax wx-axr" x="' + (W - MR + 6) + '" y="' + f(ya(q[0]) + 3) + '">' + q[1] + '</text>'; });
      s += '<line class="wx-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (AT + AH) + '" y2="' + (AT + AH) + '"/>';
    }
    s += '<text class="wx-unit" x="' + (ML - 6) + '" y="' + (AT - 9) + '" text-anchor="end">AR</text><text class="wx-dl wx-dim2" x="' + (ML + 6) + '" y="' + (AT - 8) + '">atmospheric river (coast proxy)</text>';
    // crosshair: hit area and the line (the readout is an HTML box over the chart)
    s += '<line class="wx-xh" x1="0" x2="0" y1="' + RT + '" y2="' + (AT + AH) + '" style="display:none"/><rect class="wx-hit" x="' + ML + '" y="' + RT + '" width="' + PW + '" height="' + (AT + AH - RT) + '"/>';
    var ghAt = function (j) {
      if (gh && gh.length && gh[j] != null) return gh[j];
      if (ghB) { var tt = t0 + (j + 1) * HOUR, v = null; ghB.forEach(function (p) { if (p.t <= tt) v = p.v; }); return v; }
      return null;
    };
    st.cur = { c: c, t0: t0, n: n, W: W, ML: ML, PW: PW, precip: b.precip, cum: cum, ens: eb && eb.cum ? eb.cum : null, ghAt: ghAt, fz: fz, below: below, share: share, ar: arv };
    var x72 = eb && eb.t72, tag = '';
    if (wv && Math.abs(wv.d) >= 0.1) {
      var upd = wv.d > 0, cls = upd && wv.d >= 0.25 ? 'wx-rise' : !upd ? 'wx-fall' : '';
      var tip = wv.src === 'models' ? 'Same 72 h (whole 6-h blocks from ' + fHr.format(wv.from) + '), median of the six models: ' + fmt(wv.was, 2) + ' in in the run of ' + wv.name + ', ' + fmt(wv.now, 2) + ' in now' : 'Next 72 h: ' + fmt(wv.was, 2) + ' in in the forecast cycle ' + wv.name + ' (archived), ' + fmt(wv.now, 2) + ' in now';
      tag = ' · <span class="wx-was ' + cls + '" title="' + esc(tip) + '">' + (upd ? '▲ +' : '▼ −') + fmt(Math.abs(wv.d), 2) + ' vs ' + esc(wv.name) + '</span>';
    }
    var head = '<div class="wx-sh"><b>' + esc(name(c)) + '</b> · 72 h: <b class="mono">' + fmt(b.t72, 2) + ' in</b>' + tag +
      (x72 ? ' <span class="wx-dim">· ensemble ' + fmt(x72.p10, 1) + '–' + fmt(x72.p90, 1) + ' in, ' + Math.round(x72.pOver1in * 100) + ' % ≥ 1 in</span>' : '') + ' ' + chip(b.agree72, b) + '</div>';
    return head + '<div class="wx-chs" data-wx-chart><svg class="wx-ch" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Rain per hour and running total, share of the basin getting rain, atmospheric-river proxy">' + s + '</svg><div class="wx-ro" data-wx-ro hidden></div></div>' +
      '<div class="wx-key2"><span><i class="k-bar"></i>rain/hr</span><span><i class="k-cum"></i>total</span><span><i class="k-band"></i>ensemble 10–90 %</span>' + (gh || ghB ? '<span><i class="k-gh"></i>earlier forecast</span>' : '') +
      '<span><i class="k-rsh"></i>rain</span><span><i class="k-ssh"></i>snow</span><span class="wx-ark">AR: <i class="wx-arf-weak"></i>weak <i class="wx-arf-moderate"></i>moderate <i class="wx-arf-strong"></i>strong</span></div>';
  }
  // Readout at hour j of the drawn chart (st.cur). -> html
  function readout(j) {
    var C = st.cur, t = C.t0 + j * HOUR, L = [];
    L.push('<b>' + esc(roTime(t)) + '</b>');
    L.push('rain <b>' + fmt(C.precip[j], 2) + '</b> in/hr · total <b>' + fmt(C.cum[j], 2) + '</b> in');
    var g = C.ghAt(j);
    if (C.ens || g != null) L.push((C.ens ? 'ensemble ' + fmt(C.ens.p10[j], 2) + '–' + fmt(C.ens.p90[j], 2) : '') + (g != null ? (C.ens ? ' · ' : '') + 'earlier ' + fmt(g, 2) : '') + ' in');
    if (C.fz[j] != null) L.push('snow level ' + fmt(Math.round((C.fz[j] - C.below) / 100) * 100) + ' ft' + (C.share[j] != null ? ' · rain on ' + Math.round(C.share[j] * 100) + ' %' : ''));
    if (C.ar[j] != null) { var v = C.ar[j]; L.push('AR ' + fmt(v) + ' (' + (v >= 750 ? 'strong' : v >= 500 ? 'moderate' : v >= 250 ? 'weak' : 'none') + ')'); }
    return L.join('<br>');
  }
  // Scrub: pointer / finger across the chart moves the line and the readout.
  function scrub(ev) {
    var box = ev.target.closest && ev.target.closest('[data-wx-chart]'), C = st.cur;
    if (!box || !C) return;
    var svg = box.querySelector('svg'), ln = svg.querySelector('.wx-xh'), ro = box.querySelector('[data-wx-ro]'), r = svg.getBoundingClientRect();
    var sx = (ev.clientX - r.left) / r.width * C.W, j = Math.floor((sx - C.ML) / C.PW * C.n);
    if (j < 0 || j >= C.n) { hideScrub(box); return; }
    var xl = C.ML + (j + 0.5) / C.n * C.PW;
    ln.setAttribute('x1', xl.toFixed(1)); ln.setAttribute('x2', xl.toFixed(1)); ln.style.display = '';
    ro.innerHTML = readout(j); ro.hidden = false;
    var px = (xl / C.W) * r.width, right = px > r.width * 0.6;
    ro.style.left = right ? '' : (px + 12) + 'px'; ro.style.right = right ? (r.width - px + 12) + 'px' : '';
  }
  function hideScrub(box) { var ln = box && box.querySelector('.wx-xh'), ro = box && box.querySelector('[data-wx-ro]'); if (ln) ln.style.display = 'none'; if (ro) ro.hidden = true; }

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

  // ---- Overview embed (mockup): the geographic map shaded by 72 h rain over the selected basin's chart ----
  function renderEmbed() {
    var E = st.embed;
    if (!E || !E.el) return;
    st.inEmbed = true;
    try {
      E.el.innerHTML = !st.d.models ? '<p class="na">Loading forecast…</p>' :
        '<div class="wx-emap">' + mapSVG() + '</div><div class="wx-echart">' + chart() + '</div>';
    } finally { st.inEmbed = false; }
  }
  // el: container; opts.onPick(id) for a dam / gauge; opts.selId: the selected project / station id.
  function embed(el, opts) {
    var first = !st.embed;
    st.embed = { el: el, onPick: opts && opts.onPick, selId: opts && opts.selId };
    var pr = (H.projects || []).filter(function (x) { return x.id === st.embed.selId; })[0]; if (pr) st.sel = pr.code;
    if (first) {
      el.addEventListener('click', function (e) {
        var pk = e.target.closest && e.target.closest('[data-wx-pick]'), bs = e.target.closest && e.target.closest('[data-wx-b]');
        if (pk && st.embed.onPick) st.embed.onPick(pk.getAttribute('data-wx-pick'));
        else if (bs) { st.sel = bs.getAttribute('data-wx-b'); renderEmbed(); }
      });
      el.addEventListener('pointermove', scrub); el.addEventListener('pointerdown', scrub);
      el.addEventListener('pointerleave', function () { hideScrub(el.querySelector('[data-wx-chart]')); }, true);
      ['models', 'ensemble', 'ar', 'huc8', 'project-basins', 'models-archive'].forEach(function (k) { H.weather.pageData(k).then(function (d) { st.d[k] = d; renderEmbed(); }); });
    }
    renderEmbed();
  }
  // The Overview selection changed: ring it, and follow it to its basin when it is a dam.
  function embedSelect(id) {
    if (!st.embed) return;
    st.embed.selId = id;
    var pr = (H.projects || []).filter(function (x) { return x.id === id; })[0]; if (pr) st.sel = pr.code;
    renderEmbed();
  }

  H.views.weather = {
    embed: embed, embedSelect: embedSelect,
    title: 'Weather',
    render: function (el) {
      st.el = el;
      el.addEventListener('click', function (e) { var t = e.target.closest && e.target.closest('[data-wx-b]'); if (t) select(t.getAttribute('data-wx-b')); });
      el.addEventListener('pointermove', scrub);
      el.addEventListener('pointerdown', scrub);
      el.addEventListener('pointerleave', function (e) { hideScrub(el.querySelector('[data-wx-chart]')); }, true);
      el.addEventListener('keydown', function (e) { var t = e.target.closest && e.target.closest('[data-wx-b]'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(t.getAttribute('data-wx-b')); } });
      render();
      var W = H.weather;
      ['models', 'ensemble', 'ar', 'verify', 'huc8', 'project-basins', 'models-archive'].forEach(function (k) {
        W.pageData(k).then(function (d) { st.d[k] = d; if (k === 'models' && !d) st.err = 'models'; render(); });
      });
      if (H.http) H.http.fetchJson('data/forecast-archive/rain.json?t=' + Math.floor(Date.now() / 600000), {}, 15000, 1).then(function (d) { st.d.rain = d; render(); }, function () { st.d.rain = null; });
      if (H.hazards) H.hazards.load().then(function (r) { st.hz = r; render(); }, function () { st.hz = { alerts: [] }; render(); });
    },
    _rainShare: rainShare, _readout: readout, _roTime: roTime, _runsText: runsText, _blockCum: blockCum, _ago: ago, _earlier: earlier, _cycleName: cycleName, _nextRun: nextRun, _niceStep: niceStep, _rainShareOver: rainShareOver, _issueSum: issueSum, _shade: shade, _st: st
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = H.views.weather;
})(typeof self !== 'undefined' ? self : this);
