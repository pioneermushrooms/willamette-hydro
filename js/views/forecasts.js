/*
 * #/forecasts — Forecast vs reality, per dam: how the forecasts changed over time and what happened.
 *   Rain: every archived forecast run (data/forecast-archive/rain.json, hourly, one per 6-h model cycle; models.json
 *     history 24 / 72 h totals) as a thin line, older paler, fanning off the rain that fell (bold; js/weather.js
 *     loadRange, the model's own analysis of the past hours).
 *   Inflow: the NWRFC runs kept (data/forecast-archive/inflow.json) against the USACE inflow and release (bold); each
 *     schedule issue (data/schedule/<day>.json) marked with the inflow it assumed, the release it set and the inflow
 *     that came.
 *   Skill: forecast vs observed at 24 / 48 / 72 h, bias, and the busts.
 * Pure helpers are exported for check.js (Node); the view registers in the browser.
 */
(function (root, factory) {
  var api = factory(typeof module === 'object' && module.exports ? null : root.HYDRO);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.HYDRO.views = root.HYDRO.views || {}; root.HYDRO.fcstlog = api; root.HYDRO.views.forecasts = api.view; }
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';

  var HOUR = 3600e3, DAY = 24 * HOUR, LEADS = [24, 48, 72];

  // ---- pure helpers ------------------------------------------------------------------------------------------
  // Rain that fell in [a, b) from an hourly series { t[], p[] } (each value is the hour ending at t); null when the
  // series does not cover the window.
  function obsSum(s, a, b) {
    if (!s || !s.t || !s.t.length || s.t[0] > a + HOUR || s.t[s.t.length - 1] < b - HOUR) return null;
    var v = 0;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b) v += s.p[i] || 0;
    return v;
  }
  // A bust: off by at least 0.25 in and by half of what fell (rain), or by 30 % (inflow).
  function rainBust(f, o) { return f != null && o != null && Math.abs(f - o) >= Math.max(0.25, 0.5 * o); }
  function flowErr(assumed, actual) { return assumed == null || actual == null || !actual ? null : (assumed - actual) / actual; }
  function flowLevel(e) { return e == null ? '' : Math.abs(e) >= 0.3 ? 'bust' : Math.abs(e) >= 0.15 ? 'off' : 'ok'; }

  // Forecast samples for one basin code: { at, f: { 24: in, 48: in, 72: in } } from the hourly runs (rain.json issues)
  // and the 24 / 72 h totals of the model history (models.json), one per 6-h slot (the hourly run wins).
  function rainSamples(code, rainArch, modelsArch) {
    var out = {}, slot = function (t) { return Math.round(t / (6 * HOUR)); };
    ((modelsArch && modelsArch.history) || []).forEach(function (h) {
      var v = h.t && h.t[code]; if (!v) return;
      out[slot(h.at)] = { at: h.latestRun || h.at, f: { 24: v[0], 72: v[1] } };
    });
    ((rainArch && rainArch.issues) || []).forEach(function (is) {
      var p = is.codes && is.codes[code]; if (!p) return;
      var f = {}; LEADS.forEach(function (L) { if (p.length >= L) { var s = 0; for (var i = 0; i < L; i++) s += p[i] || 0; f[L] = s; } });
      out[slot(is.t0)] = { at: is.t0, f: f, hourly: p };
    });
    return Object.keys(out).map(function (k) { return out[k]; }).sort(function (a, b) { return a.at - b.at; });
  }
  // Skill at each lead over the samples whose window has closed: n, mean forecast / observed, bias, MAE, busts.
  function rainSkill(samples, obs, now) {
    var res = {};
    LEADS.forEach(function (L) {
      var n = 0, sf = 0, so = 0, sa = 0, busts = [];
      samples.forEach(function (x) {
        var f = x.f[L]; if (f == null || x.at + L * HOUR > now) return;
        var o = obsSum(obs, x.at, x.at + L * HOUR); if (o == null) return;
        n++; sf += f; so += o; sa += Math.abs(f - o);
        if (rainBust(f, o)) busts.push({ at: x.at, f: f, o: o });
      });
      res[L] = n ? { n: n, f: sf / n, o: so / n, bias: (sf - so) / n, mae: sa / n, busts: busts } : { n: 0, busts: [] };
    });
    return res;
  }
  // Mean of a series { t[], v[] } over [a, b), or null with less than half the window covered.
  function meanOver(s, a, b) {
    if (!s || !s.t) return null;
    var sum = 0, n = 0, t0 = null, t1 = null;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b && s.v[i] != null) { sum += s.v[i]; n++; if (t0 == null) t0 = s.t[i]; t1 = s.t[i]; }
    return n && t1 - t0 >= (b - a) / 2 ? sum / n : null;
  }
  // Schedule decisions for one dam: [{ t, day, assumed, src, release, actual, err, level }] from the daily issues.
  function decisions(days, code, inflow, now) {
    return (days || []).map(function (d) {
      var p = d && d.schedule && (d.schedule.projects || []).filter(function (x) { return x.code === code; })[0];
      if (!p) return null;
      // the schedule's own start (its day's midnight); issuedAt can be a later re-issue of the file
      var t = d.schedule.t0 || Date.parse(d.issuedAt), actual = t + DAY <= now + HOUR ? meanOver(inflow, t, t + DAY) : null, e = flowErr(p.inflowMean, actual);
      return { t: t, day: d.date, assumed: p.inflowMean, src: p.inflowSrc || '', release: p.release24, actual: actual, err: e, level: flowLevel(e) };
    }).filter(Boolean).sort(function (a, b) { return a.t - b.t; });
  }

  var api = { LEADS: LEADS, obsSum: obsSum, rainBust: rainBust, flowErr: flowErr, flowLevel: flowLevel, rainSamples: rainSamples, rainSkill: rainSkill, meanOver: meanOver, decisions: decisions };
  if (!H) return api;

  // ---- browser view --------------------------------------------------------------------------------------------
  var st = { el: null, code: null, arch: null, days: null, obs: {}, busy: {} };
  var fT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
  var fD = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric' });
  var fA = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', day: 'numeric' });
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function sgn(n, d) { return n == null ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  function pct(e) { return e == null ? '—' : sgn(e * 100, 0) + ' %'; }
  function get(u) { return H.http.fetchJson(u + '?t=' + Math.floor(Date.now() / 600000), {}, 20000, 1).then(null, function () { return null; }); }

  function codeFromHash() { var m = /[?&]d=([A-Z]{3})/.exec(location.hash); return m ? m[1] : null; }
  function proj() { return H.projects.filter(function (p) { return p.code === st.code; })[0] || H.projects[0]; }

  function loadAll() {
    if (st.arch || st.busy.arch) return;
    st.busy.arch = true;
    var D = H.basinDir ? H.basinDir() : 'data/';
    Promise.all([get(D + 'forecast-archive/rain.json'), get(D + 'forecast-archive/models.json'), get(D + 'forecast-archive/inflow.json'),
      H.basinHas && !H.basinHas('schedule') ? null : get('data/schedule/index.json')]).then(function (r) {
      st.arch = { rain: r[0], models: r[1], inflow: r[2] };
      var days = r[3] && r[3].days ? r[3].days.slice(0, 10) : [];
      return Promise.all(days.map(function (d) { return get('data/schedule/' + d + '.json'); }));
    }).then(function (ds) { st.days = (ds || []).filter(Boolean); st.busy.arch = false; render(); });
  }
  function loadObs(code) {
    if (st.obs[code] || st.busy[code] || !H.weather || !H.weather.BASINS[code]) return;
    st.busy[code] = true;
    var now = Date.now();
    H.weather.loadRange(code, now - 8 * DAY, now + 3 * DAY).then(function (r) { st.obs[code] = r && r.s ? r.s : { t: [], p: [] }; st.busy[code] = false; render(); },
      function () { st.obs[code] = { t: [], p: [], error: true }; st.busy[code] = false; render(); });
  }

  // ---- charts ---------------------------------------------------------------------------------------------------
  var W = 900, ML = 52, MR = 16, PW = W - ML - MR;
  // a phone: a narrower canvas so the text stays readable
  function narrow() { return !!(st.el && st.el.clientWidth && st.el.clientWidth < 640); }
  function size() { W = narrow() ? 470 : 900; ML = narrow() ? 40 : 52; PW = W - ML - MR; }
  function axis(t0, t1, top, h) {
    var x = function (t) { return ML + (t - t0) / (t1 - t0) * PW; }, s = '';
    var every = (t1 - t0) / DAY > 9 ? 2 : 1, k = 0;
    for (var d = Math.ceil((t0 + 8 * HOUR) / DAY) * DAY - 16 * HOUR + DAY; d < t1; d += DAY, k++) {
      s += '<line class="fl-grid" x1="' + x(d).toFixed(1) + '" x2="' + x(d).toFixed(1) + '" y1="' + top + '" y2="' + (top + h) + '"/>';
      if (k % every === 0) s += '<text class="fl-ax" x="' + x(d + 12 * HOUR).toFixed(1) + '" y="' + (top + h + 13) + '" text-anchor="middle">' + esc(fA.format(d + 12 * HOUR)) + '</text>';
    }
    var now = Date.now();
    if (now > t0 && now < t1) s += '<line class="fl-now" x1="' + x(now).toFixed(1) + '" x2="' + x(now).toFixed(1) + '" y1="' + (top - 4) + '" y2="' + (top + h) + '"/><text class="fl-nowl" x="' + (x(now) + 4).toFixed(1) + '" y="' + (top + 6) + '">now</text>';
    return { x: x, s: s };
  }
  function ticks(max, n) { var raw = max / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p, step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; return step; }

  function rainChart(code, samples, obs, skill) {
    var now = Date.now(), runs = samples.filter(function (x) { return x.hourly; });
    if (!runs.length && !samples.length) return '<p class="na">No archived rain forecasts for this basin yet.</p>';
    var first = Math.min.apply(null, samples.map(function (x) { return x.at; })), t0 = Math.max(first - 12 * HOUR, now - 7 * DAY), t1 = now + 72 * HOUR;
    var top = 14, h = 190, A = axis(t0, t1, top, h), x = A.x;
    // observed cumulative from t0 (bold), then each run anchored to it at its issue time
    var oc = [], acc = 0;
    if (obs && obs.t) for (var i = 0; i < obs.t.length; i++) if (obs.t[i] > t0 && obs.t[i] <= now) { acc += obs.p[i] || 0; oc.push([obs.t[i], acc]); }
    var at = function (t) { var v = 0; for (var k = 0; k < oc.length && oc[k][0] <= t; k++) v = oc[k][1]; return v; };
    var lines = runs.map(function (r) { var base = at(r.at), c = base, pts = [[r.at, base]]; r.hourly.forEach(function (p, j) { var t = r.at + (j + 1) * HOUR; if (t > t1) return; c += p || 0; pts.push([t, c]); }); return pts; });
    var ymax = Math.max(0.5, acc, Math.max.apply(null, lines.map(function (l) { return l.length ? l[l.length - 1][1] : 0; }).concat(0))) * 1.08, step = ticks(ymax, 4);
    var y = function (v) { return top + h - v / ymax * h; }, s = A.s;
    for (var v = 0; v <= ymax; v += step) s += '<line class="fl-hg" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/><text class="fl-ax" x="' + (ML - 6) + '" y="' + (y(v) + 3).toFixed(1) + '" text-anchor="end">' + fmt(v, step < 1 ? 1 : 0) + '</text>';
    lines.forEach(function (pts, k) {
      var age = runs.length > 1 ? k / (runs.length - 1) : 1, last = k === lines.length - 1, b = runs[k];
      var bust = b.f[24] != null && b.at + 24 * HOUR <= now && rainBust(b.f[24], obsSum(obs, b.at, b.at + 24 * HOUR));
      s += '<path class="fl-run' + (last ? ' fl-latest' : '') + (bust ? ' fl-bust' : '') + '" style="opacity:' + (0.25 + 0.7 * age).toFixed(2) + '" d="' + pts.map(function (p, j) { return (j ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join('') + '"><title>' + esc('Forecast issued ' + fT.format(b.at) + ': ' + fmt(b.f[24], 2) + ' in in 24 h' + (b.f[72] != null ? ', ' + fmt(b.f[72], 2) + ' in in 72 h' : '') + (bust ? ' (bust)' : '')) + '</title></path>';
      if (bust) { var e = pts[Math.min(24, pts.length - 1)]; s += '<circle class="fl-bustd" cx="' + x(e[0]).toFixed(1) + '" cy="' + y(e[1]).toFixed(1) + '" r="3.2"/>'; }
    });
    if (oc.length > 1) s += '<path class="fl-obs" d="' + oc.map(function (p, j) { return (j ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join('') + '"/>';
    s += '<text class="fl-unit" x="' + (ML - 6) + '" y="' + (top - 4) + '" text-anchor="end">in</text>';
    return '<svg class="fl-svg" viewBox="0 0 ' + W + ' ' + (top + h + 20) + '" role="img" aria-label="Rain forecasts by issue time against the rain that fell">' + s + '</svg>' +
      '<div class="fl-key"><span><i class="k-obs"></i>rain that fell (since ' + esc(fD.format(t0)) + ')</span><span><i class="k-run"></i>each forecast run, older paler</span><span><i class="k-bust"></i>bust at 24 h</span></div>';
  }

  function skillStrip(skill) {
    return '<div class="fl-skill">' + LEADS.map(function (L) {
      var k = skill[L];
      if (!k || !k.n) return '<div class="fl-sk"><span class="fl-skl">' + L + ' h</span><b class="mono">—</b><span class="fl-sks">no closed windows yet</span></div>';
      var cls = Math.abs(k.bias) >= 0.25 ? ' fl-hi' : '';
      return '<div class="fl-sk' + cls + '" title="' + esc(k.n + ' forecasts whose ' + L + ' h window has passed: forecast ' + fmt(k.f, 2) + ' in, fell ' + fmt(k.o, 2) + ' in on average; mean miss ' + fmt(k.mae, 2) + ' in') + '"><span class="fl-skl">' + L + ' h</span>' +
        '<b class="mono">' + sgn(k.bias, 2) + ' in</b><span class="fl-sks">' + (k.bias > 0.05 ? 'too wet' : k.bias < -0.05 ? 'too dry' : 'about right') + ' · ' + k.n + ' runs' + (k.busts.length ? ' · <b class="fl-bustt">' + k.busts.length + ' bust' + (k.busts.length > 1 ? 's' : '') + '</b>' : '') + '</span></div>';
    }).join('') + '</div>';
  }

  function inflowChart(p, dec) {
    var snap = H.live && H.live.snap, d = snap && snap.projects[p.id];
    if (!d) return '<p class="na loading">Loading the inflow record…</p>';
    var now = Date.now(), t0 = now - 7 * DAY, t1 = now + 5 * DAY, top = 14, h = 190, A = axis(t0, t1, top, h), x = A.x;
    var inn = d.inflow, out = d.out || d.outflow, f = st.arch && st.arch.inflow && st.arch.inflow.projects && st.arch.inflow.projects[p.code];
    var runs = f ? [f.prev && { at: f.prevIssued, pts: f.prev }, f.fcst && { at: f.issued, pts: f.fcst }].filter(Boolean) : [];
    var vals = [];
    [inn, out].forEach(function (s) { if (s) s.t.forEach(function (t, i) { if (t >= t0) vals.push(s.v[i]); }); });
    runs.forEach(function (r) { r.pts.forEach(function (q) { if (q[0] <= t1) vals.push(q[1]); }); });
    dec.forEach(function (k) { vals.push(k.assumed, k.release); });
    var ymax = Math.max.apply(null, vals.filter(function (v) { return v != null && isFinite(v); }).concat(100)) * 1.1, step = ticks(ymax, 4), y = function (v) { return top + h - v / ymax * h; }, s = A.s;
    for (var v = 0; v <= ymax; v += step) s += '<line class="fl-hg" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/><text class="fl-ax" x="' + (ML - 6) + '" y="' + (y(v) + 3).toFixed(1) + '" text-anchor="end">' + fmt(v / 1000, step < 1000 ? 1 : 0) + 'k</text>';
    var line = function (s0, cls) { if (!s0) return ''; var q = ''; s0.t.forEach(function (t, i) { if (t >= t0 && s0.v[i] != null) q += (q ? 'L' : 'M') + x(t).toFixed(1) + ' ' + y(s0.v[i]).toFixed(1); }); return q ? '<path class="' + cls + '" d="' + q + '"/>' : ''; };
    runs.forEach(function (r, k) { s += '<path class="fl-run fl-qrun' + (k === runs.length - 1 ? ' fl-latest' : '') + '" style="opacity:' + (k === runs.length - 1 ? 0.95 : 0.4) + '" d="' + r.pts.filter(function (q) { return q[0] <= t1; }).map(function (q, j) { return (j ? 'L' : 'M') + x(q[0]).toFixed(1) + ' ' + y(q[1]).toFixed(1); }).join('') + '"><title>' + esc('NWRFC inflow forecast issued ' + fT.format(r.at)) + '</title></path>'; });
    s += line(out, 'fl-out') + line(inn, 'fl-obs');
    // schedule issues: the inflow assumed for the next 24 h (dashed) and the release set; the marker coloured by the miss
    dec.forEach(function (k) {
      if (k.t < t0 || k.t > t1) return;
      var xa = x(k.t), xb = x(Math.min(t1, k.t + DAY)), tip = fD.format(k.t) + ' schedule: assumed ' + fmt(k.assumed, 0) + ' cfs inflow' + (k.src ? ' (' + k.src + ')' : '') + ' → release ' + fmt(k.release, 0) + ' cfs; actual inflow ' + (k.actual == null ? (k.t + DAY > Date.now() ? 'not in yet' : 'no record') : fmt(k.actual, 0) + ' cfs (' + pct(k.err) + ')');
      s += '<g class="fl-dec fl-' + (k.level || 'pend') + '"><title>' + esc(tip) + '</title><line x1="' + xa.toFixed(1) + '" x2="' + xa.toFixed(1) + '" y1="' + top + '" y2="' + (top + h) + '"/>' +
        (k.assumed != null ? '<path class="fl-assume" d="M' + xa.toFixed(1) + ' ' + y(k.assumed).toFixed(1) + 'H' + xb.toFixed(1) + '"/>' : '') +
        (k.release != null ? '<path class="fl-rel" d="M' + xa.toFixed(1) + ' ' + y(k.release).toFixed(1) + 'H' + xb.toFixed(1) + '"/>' : '') +
        '<path class="fl-tri" d="M' + (xa - 4).toFixed(1) + ' ' + (top + h + 1) + 'l4 -6l4 6z"/></g>';
    });
    s += '<text class="fl-unit" x="' + (ML - 6) + '" y="' + (top - 4) + '" text-anchor="end">cfs</text>';
    return '<svg class="fl-svg" viewBox="0 0 ' + W + ' ' + (top + h + 20) + '" role="img" aria-label="Inflow forecasts and schedule decisions against the inflow that came">' + s + '</svg>' +
      '<div class="fl-key"><span><i class="k-obs"></i>inflow (USACE)</span><span><i class="k-out"></i>release</span>' + (runs.length ? '<span><i class="k-run"></i>NWRFC forecast runs, older paler</span>' : '') +
      (dec.length ? '<span><i class="k-assume"></i>inflow the schedule assumed</span><span><i class="k-rel"></i>release it set</span><span><i class="k-bust"></i>off by 30 %+</span>' : '') + '</div>';
  }

  function decTable(dec) {
    if (!dec.length) return '';
    return '<table class="fl-table"><thead><tr><th>Issued</th><th>Assumed inflow</th><th>Release set</th><th>Actual inflow</th><th>Miss</th></tr></thead><tbody>' +
      dec.slice().reverse().map(function (k) {
        return '<tr class="fl-r-' + (k.level || 'pend') + '"><td>' + esc((narrow() ? fA : fD).format(k.t)) + '</td><td class="mono">' + fmt(k.assumed, 0) + (k.src && !narrow() ? ' <span class="hint">' + esc(k.src) + '</span>' : '') + '</td><td class="mono">' + fmt(k.release, 0) + '</td><td class="mono">' + (k.actual == null ? '<span class="na">' + (k.t + DAY > Date.now() ? 'not in yet' : 'no record') + '</span>' : fmt(k.actual, 0)) + '</td><td class="mono">' + pct(k.err) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function render() {
    if (!st.el) return;
    var p = proj(); st.code = p.code;
    size();
    loadAll(); loadObs(p.code);
    var picks = H.projects.map(function (x) { return '<button type="button" class="fl-pick" data-fl="' + x.code + '" aria-pressed="' + (x.code === p.code) + '" title="' + esc(x.name) + '">' + x.code + '</button>'; }).join('');
    var h = '<div class="fl-head"><h2>Forecast vs reality <span class="hint">' + esc(p.name) + '</span></h2><div class="fl-picks">' + picks + '</div></div>';
    if (!st.arch) { st.el.innerHTML = h + '<p class="na loading">Loading the forecast archive…</p>'; return; }
    var obs = st.obs[p.code], samples = rainSamples(p.code, st.arch.rain, st.arch.models), skill = obs ? rainSkill(samples, obs, Date.now()) : null;
    var inn = H.live && H.live.snap && H.live.snap.projects[p.id] && H.live.snap.projects[p.id].inflow, dec = decisions(st.days, p.code, inn, Date.now());
    var busts = dec.filter(function (k) { return k.level === 'bust'; }).length;
    h += '<section class="fl-sec"><h3>Rain above ' + esc(p.name) + ' <span class="hint">each forecast run against the rain that fell</span></h3>' +
      (skill ? skillStrip(skill) : '') + (obs ? rainChart(p.code, samples, obs, skill) : '<p class="na loading">Loading the rain record…</p>') + '</section>';
    h += '<section class="fl-sec"><h3>Inflow and the schedule <span class="hint">what was assumed, what was released, what came' + (busts ? ' · <b class="fl-bustt">' + busts + ' day' + (busts > 1 ? 's' : '') + ' off by 30 %+</b>' : '') + '</span></h3>' +
      inflowChart(p, dec) + decTable(dec) + '</section>';
    st.el.innerHTML = h;
  }

  api.view = {
    title: 'Forecast vs reality',
    render: function (el) {
      st.el = el.querySelector('.view-body') || el;
      st.code = codeFromHash() || st.code;
      el.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-fl]'); if (b) { st.code = b.getAttribute('data-fl'); if (history.replaceState) history.replaceState(null, '', '#/forecasts?d=' + st.code); render(); } });
      document.addEventListener('hydro:data', function () { if (!el.hidden) render(); });
      document.addEventListener('hydro:route', function (ev) { if (ev.detail && ev.detail.route === 'forecasts') { var c = codeFromHash(); if (c && c !== st.code) { st.code = c; } render(); } });
      render();
    }
  };
  return api;
});
