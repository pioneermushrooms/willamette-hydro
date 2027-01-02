/*
 * #/weather/history (was #/forecasts) — Forecast vs reality, per dam, a sub-page of Weather: how the forecasts changed over time and what happened.
 *   Rain: every model cycle kept (data/fcst-log/rain/YYYY-MM.jsonl.gz, six-model median on 6-h blocks) as a thin line,
 *     older paler, fanning off the rain that fell (bold: data/fcst-log/obs, the Open-Meteo archive on the same blocks;
 *     the hours it does not reach yet from the page's own weather fetch). Skill at 24 / 48 / 72 h from verify.json.
 *   Inflow: every NWRFC issuance (data/inflowfc-archive/YYYY-MM.jsonl.gz) against the USACE inflow (obs blocks, then
 *     the live series) and release; each schedule decision (data/schedule/decisions.json; before it fills, the daily
 *     issues data/schedule/<day>.json) with the inflow it assumed, the release it set and the inflow that came.
 * Pure helpers are exported for check.js (Node); the view registers in the browser as HYDRO.views.forecasts.
 */
(function (root, factory) {
  var api = factory(typeof module === 'object' && module.exports ? null : root.HYDRO);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.HYDRO.fcstview = api; }
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';

  var HOUR = 3600e3, BLOCK = 6 * HOUR, DAY = 24 * HOUR, LEADS = [24, 48, 72];

  // ---- pure helpers ------------------------------------------------------------------------------------------
  function parseJsonl(text) { return String(text || '').split('\n').filter(function (l) { return /\S/.test(l); }).map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean); }
  // The months a window touches, 'YYYY-MM' (UTC), oldest first.
  function months(t0, t1) {
    var out = [], d = new Date(t0); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    while (d.getTime() <= t1) { out.push(d.toISOString().slice(0, 7)); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)); }
    return out;
  }
  // Observed rain per 6-h block from t0: the archive blocks where they exist, else the live hourly series summed (only
  // whole blocks before now). -> [[block end ms, cumulative in]] starting at [t0, 0].
  function obsCum(arch, live, t0, now) {
    var out = [[t0, 0]], acc = 0;
    for (var b = t0; b + BLOCK <= now; b += BLOCK) {
      var v = null;
      if (arch && arch.v) { var i = Math.round((b - arch.start) / BLOCK); if (i >= 0 && i < arch.v.length) v = arch.v[i]; }
      if (v == null && live && live.t) { var s = 0, k = 0; for (var j = 0; j < live.t.length; j++) if (live.t[j] > b && live.t[j] <= b + BLOCK) { s += live.p[j] || 0; k++; } if (k >= 5) v = s; }
      if (v == null) break;
      acc += v; out.push([b + BLOCK, acc]);
    }
    return out;
  }
  function cumAt(cum, t) { var v = null; for (var i = 0; i < cum.length && cum[i][0] <= t; i++) v = cum[i][1]; return v; }
  // A rain run anchored to what had fallen by its first block -> [[t, cumulative]] up to t1.
  function runCum(run, base, t1) {
    var pts = [[run.start, base]], c = base;
    (run.med || []).forEach(function (v, i) { var t = run.start + (i + 1) * BLOCK; if (t > t1 || v == null) return; c += v; pts.push([t, c]); });
    return pts;
  }
  // A gzipped JSON-lines file -> rows ([] when missing or the browser cannot unzip).
  function getGz(u) {
    if (typeof DecompressionStream !== 'function' || typeof fetch !== 'function') return Promise.resolve([]);
    return fetch(u + '?t=' + Math.floor(Date.now() / 600000)).then(function (r) {
      if (!r.ok) return '';
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).text();
    }).then(parseJsonl, function () { return []; });
  }
  // Past rain runs for one dam (data/fcst-log/rain rows), oldest first: one per model cycle (the latest write),
  // cycles older than the current forecast and at most `days` old.
  function pastRuns(rows, basin, code, now, latest, days) {
    var by = {};
    (rows || []).forEach(function (r) {
      if (!r || r.c !== code || (r.b || 'willamette') !== basin || !r.med || r.cycle == null) return;
      if (r.cycle < now - (days || 7) * DAY || (latest != null && r.cycle >= latest)) return;
      if (!by[r.cycle] || r.at > by[r.cycle].at) by[r.cycle] = r;
    });
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return a.cycle - b.cycle; });
  }
  // A past run over the same window as the current chart, from `from` (a block start) to t1: running total at each
  // block end, the 6-h blocks (in), and its total over the first 72 h (null when the run does not cover them).
  function runOverlay(run, from, t1) {
    var cum = [{ t: from, v: 0 }], bars = [], acc = 0, w72 = 0, cov = from;
    (run.med || []).forEach(function (v, i) {
      var s0 = run.start + i * BLOCK; if (s0 < from || s0 + BLOCK > t1 || v == null) return;
      if (s0 !== cov) return;   // a gap: stop the line there
      acc += v; cov = s0 + BLOCK; cum.push({ t: cov, v: acc }); bars.push({ s: s0, v: v });
      if (cov <= from + 72 * HOUR) w72 += v;
    });
    return { cum: cum, bars: bars, was72: cov >= from + 72 * HOUR ? w72 : null };
  }
  // "−18 h" up to two days, then "−3 d".
  function runAge(cycle, now) { var h = Math.max(0, Math.round((now - cycle) / HOUR)); return h < 48 ? '−' + h + ' h' : '−' + Math.round(h / 24) + ' d'; }
  // NWRFC issuance { i (ISO), f: [[hours ahead, cfs]] } -> [[t, cfs]].
  function inflowRun(r) { var t0 = Date.parse(r.i); return (r.f || []).map(function (q) { return [t0 + q[0] * HOUR, q[1]]; }); }
  function flowErr(assumed, actual) { return assumed == null || actual == null || !actual ? null : (assumed - actual) / actual; }
  function flowLevel(e) { return e == null ? '' : Math.abs(e) >= 0.3 ? 'bust' : Math.abs(e) >= 0.15 ? 'off' : 'ok'; }
  // Mean of a series { t[], v[] } over [a, b), or null with less than half the window covered.
  function meanOver(s, a, b) {
    if (!s || !s.t) return null;
    var sum = 0, n = 0, t0 = null, t1 = null;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b && s.v[i] != null) { sum += s.v[i]; n++; if (t0 == null) t0 = s.t[i]; t1 = s.t[i]; }
    return n && t1 - t0 >= (b - a) / 2 ? sum / n : null;
  }
  // Inflow from the archive blocks (6-h means, at block middles) then the live series after them -> { t[], v[] }.
  function inflowSeries(arch, live) {
    var t = [], v = [], last = -Infinity;
    if (arch && arch.v) arch.v.forEach(function (x, i) { if (x == null) return; var tm = arch.start + i * BLOCK + BLOCK / 2; t.push(tm); v.push(x); last = arch.start + (i + 1) * BLOCK; });
    if (live && live.t) live.t.forEach(function (tm, i) { if (tm >= last && live.v[i] != null) { t.push(tm); v.push(live.v[i]); } });
    return { t: t, v: v };
  }
  // Schedule decisions for one dam, 72-h view: data/schedule/decisions.json entries
  //   -> [{ t, kind, assumed, src, release, actual, err, level, hindsight, rainIn, noRain }]
  function decisionsLog(doc, code) {
    return ((doc && doc.entries) || []).filter(function (e) { return e.code === code; }).map(function (e) {
      var s = e.score || null, d = e.decision || {}, inf = e.inflow || {}, err = s && s.errorPct != null ? s.errorPct / 100 : s ? flowErr(inf.mean72, s.actual72) : null;
      return { t: e.t0, kind: e.kind, hours: 72, assumed: inf.mean72, src: inf.src || '', release: d.release72 != null ? d.release72 : d.release24, actual: s ? s.actual72 : null, err: err, level: flowLevel(err),
        hindsight: s ? s.hindsightRelease72 : null, rainIn: e.rain ? e.rain.next72in : null, noRain: !!(s && s.releasedForRainThatDidNotCome), reasons: d.reasons || [] };
    }).sort(function (a, b) { return a.t - b.t; });
  }
  // Before decisions.json fills: the daily issues. inflowMean is the plan's mean over its whole horizon (168 h), so the
  // inflow that came is averaged over the same hours (not in until they have passed).
  function decisionsDaily(days, code, inflow, now) {
    return (days || []).map(function (d) {
      var p = d && d.schedule && (d.schedule.projects || []).filter(function (x) { return x.code === code; })[0];
      if (!p) return null;
      // the schedule's own start (its day's midnight); issuedAt can be a later re-issue of the file
      var t = d.schedule.t0 || Date.parse(d.issuedAt), hrs = d.schedule.hours || 24, actual = t + hrs * HOUR <= now + HOUR ? meanOver(inflow, t, t + hrs * HOUR) : null, e = flowErr(p.inflowMean, actual);
      return { t: t, kind: 'issue', hours: hrs, assumed: p.inflowMean, src: p.inflowSrc || '', release: p.release24, actual: actual, err: e, level: flowLevel(e) };
    }).filter(Boolean).sort(function (a, b) { return a.t - b.t; });
  }

  var api = { LEADS: LEADS, parseJsonl: parseJsonl, months: months, getGz: getGz, pastRuns: pastRuns, runOverlay: runOverlay, runAge: runAge, obsCum: obsCum, cumAt: cumAt, runCum: runCum, inflowRun: inflowRun, flowErr: flowErr, flowLevel: flowLevel,
    meanOver: meanOver, inflowSeries: inflowSeries, decisionsLog: decisionsLog, decisionsDaily: decisionsDaily };
  if (!H) return api;

  // ---- browser view --------------------------------------------------------------------------------------------
  var st = { el: null, code: null, d: null, live: {}, busy: {} };
  var fT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
  var fD = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric' });
  var fA = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', day: 'numeric' });
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function sgn(n, d) { return n == null ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  function pct(e) { return e == null ? '—' : sgn(e * 100, 0) + ' %'; }
  var tb = function () { return Math.floor(Date.now() / 600000); };
  function get(u) { return H.http.fetchJson(u + '?t=' + tb(), {}, 20000, 1).then(null, function () { return null; }); }
  function basinKey() { return H.basinId ? H.basinId() : 'willamette'; }
  function codeFromHash() { var m = /[?&]d=([A-Z]{3})/.exec(location.hash); return m ? m[1] : null; }
  function proj() { return H.projects.filter(function (p) { return p.code === st.code; })[0] || H.projects[0]; }

  function loadAll() {
    if (st.d || st.busy.all) return;
    st.busy.all = true;
    var now = Date.now(), ms = months(now - 12 * DAY, now), D = 'data/fcst-log/';
    var many = function (dir) { return Promise.all(ms.map(function (m) { return getGz(dir + m + '.jsonl.gz'); })).then(function (a) { return [].concat.apply([], a); }); };
    Promise.all([many(D + 'rain/'), many('data/inflowfc-archive/'), Promise.all(ms.map(function (m) { return get(D + 'obs/' + m + '.json'); })), get(D + 'verify.json'),
      H.basinHas && !H.basinHas('schedule') ? null : get('data/schedule/decisions.json'), H.basinHas && !H.basinHas('schedule') ? null : get('data/schedule/index.json')]).then(function (r) {
      st.d = { rain: r[0], inflow: r[1], obs: r[2].filter(Boolean), verify: r[3], decisions: r[4], days: [] };
      var days = r[5] && r[5].days && !(r[4] && r[4].entries && r[4].entries.length) ? r[5].days.slice(0, 10) : [];
      return Promise.all(days.map(function (d) { return get('data/schedule/' + d + '.json'); }));
    }).then(function (ds) { st.d.days = (ds || []).filter(Boolean); st.busy.all = false; render(); });
  }
  // the hours the observed archive does not reach yet: the page's own weather-model fetch
  function loadLive(code) {
    if (st.live[code] || st.busy[code] || !H.weather || !H.weather.BASINS[code]) return;
    st.busy[code] = true;
    var now = Date.now();
    H.weather.loadRange(code, now - 4 * DAY, now + DAY).then(function (r) { st.live[code] = r && r.s ? r.s : { t: [], p: [] }; st.busy[code] = false; render(); },
      function () { st.live[code] = { t: [], p: [] }; st.busy[code] = false; render(); });
  }
  // The month files' blocks for one series, joined into one { start, v } run.
  function obsJoin(kind, code) {
    var out = null;
    (st.d.obs || []).forEach(function (o) {
      var s = o[basinKey()] && o[basinKey()][kind] && o[basinKey()][kind][code]; if (!s) return;
      if (!out) { out = { start: s.start, v: s.v.slice() }; return; }
      var off = Math.round((s.start - out.start) / BLOCK); for (var i = 0; i < s.v.length; i++) out.v[off + i] = s.v[i];
    });
    return out;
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
  function ticks(max, n) { var raw = max / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }
  function yaxis(s, ymax, step, y, lab) {
    for (var v = 0; v <= ymax + 1e-9; v += step) s += '<line class="fl-hg" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/><text class="fl-ax" x="' + (ML - 6) + '" y="' + (y(v) + 3).toFixed(1) + '" text-anchor="end">' + lab(v) + '</text>';
    return s;
  }
  var path = function (pts, x, y) { return pts.map(function (p, j) { return (j ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join(''); };

  function rainChart(code) {
    var now = Date.now(), runs = st.d.rain.filter(function (r) { return r.b === basinKey() && r.c === code && r.med; }).sort(function (a, b) { return a.cycle - b.cycle; });
    if (!runs.length) return '<p class="na">No forecast runs logged for this basin yet.</p>';
    var t0 = Math.max(runs[0].start - DAY, now - 10 * DAY), t1 = Math.min(now + 4 * DAY, runs[runs.length - 1].start + 7 * DAY), oc = obsCum(obsJoin('rain', code), st.live[code], t0, now);
    var lines = runs.map(function (r) { var base = cumAt(oc, r.start); return base == null ? null : runCum(r, base, t1); });
    var obsEnd = oc[oc.length - 1][0];
    var ymax = Math.max(0.5, oc[oc.length - 1][1], Math.max.apply(null, lines.filter(Boolean).map(function (l) { return l[l.length - 1][1]; }).concat(0))) * 1.08, step = ticks(ymax, 4);
    var top = 14, h = 190, A = axis(t0, t1, top, h), x = A.x, y = function (v) { return top + h - v / ymax * h; }, s = yaxis(A.s, ymax, step, y, function (v) { return fmt(v, step < 1 ? 1 : 0); });
    lines.forEach(function (pts, k) {
      if (!pts) return;
      var r = runs[k], age = runs.length > 1 ? k / (runs.length - 1) : 1, last = k === lines.length - 1;
      // a bust: the first 24 h forecast ≥ 1 in and ≤ 0.4 in fell (js/fcstlog.js BUST), or a miss the other way
      var e24 = r.start + DAY, f24 = cumAt(pts, e24), o24 = e24 <= obsEnd ? cumAt(oc, e24) : null, base = pts[0][1], fd = f24 != null ? f24 - base : null, od = o24 != null ? o24 - base : null;
      var B = H.fcstlog && H.fcstlog.BUST || { fcstIn: 1, obsIn: 0.4 }, M = H.fcstlog && H.fcstlog.MISS || { fcstIn: 0.25, obsIn: 1 };
      var bust = fd != null && od != null && fd >= B.fcstIn && od <= B.obsIn, miss = fd != null && od != null && fd <= M.fcstIn && od >= M.obsIn;
      s += '<path class="fl-run' + (last ? ' fl-latest' : '') + (bust || miss ? ' fl-bust' : '') + '" style="opacity:' + (0.25 + 0.7 * age).toFixed(2) + '" d="' + path(pts, x, y) + '"><title>' + esc('Model run of ' + fT.format(r.cycle) + ': ' + fmt(fd, 2) + ' in in its first 24 h' + (od != null ? ', ' + fmt(od, 2) + ' in fell' : '') + (bust ? ' (bust)' : miss ? ' (missed)' : '')) + '</title></path>';
      if (bust || miss) s += '<circle class="fl-bustd" cx="' + x(e24).toFixed(1) + '" cy="' + y(f24).toFixed(1) + '" r="3.2"/>';
    });
    if (oc.length > 1) s += '<path class="fl-obs" d="' + path(oc, x, y) + '"/>';
    s += '<text class="fl-unit" x="' + (ML - 6) + '" y="' + (top - 4) + '" text-anchor="end">in</text>';
    return '<svg class="fl-svg" viewBox="0 0 ' + W + ' ' + (top + h + 20) + '" role="img" aria-label="Rain forecasts by model run against the rain that fell">' + s + '</svg>' +
      '<div class="fl-key"><span><i class="k-obs"></i>rain that fell, since ' + esc(fD.format(t0)) + '</span><span><i class="k-run"></i>each model run (median of six), older paler</span><span><i class="k-bust"></i>bust or miss in its first 24 h</span></div>';
  }

  // Skill from data/fcst-log/verify.json: bias is forecast ÷ observed.
  function word(b) { return b == null ? '' : b > 1.1 ? 'too wet' : b < 0.9 ? 'too dry' : 'about right'; }
  function rainSkill(code) {
    var v = st.d.verify, r = v && v.rain && v.rain[basinKey()] && v.rain[basinKey()][code];
    if (!r) return '';
    return '<div class="fl-skill">' + LEADS.map(function (L) {
      var k = r.leads && r.leads[L], n = k && k.n, bs = (r.busts || []).length, ms = (r.misses || []).length;
      if (!n) return '<div class="fl-sk"><span class="fl-skl">' + (L - 24) + '–' + L + ' h ahead</span><b class="mono">—</b><span class="fl-sks">no closed windows yet</span></div>';
      return '<div class="fl-sk' + (k.bias > 1.25 || k.bias < 0.8 ? ' fl-hi' : '') + '" title="' + esc(n + ' model runs over the last 30 days: ' + fmt(k.fcst, 2) + ' in forecast, ' + fmt(k.obs, 2) + ' in fell; typical miss ' + fmt(k.mae, 2) + ' in per run') + '"><span class="fl-skl">' + (L - 24) + '–' + L + ' h ahead</span>' +
        '<b class="mono">×' + fmt(k.bias, 2) + '</b><span class="fl-sks">' + word(k.bias) + ' · ±' + fmt(k.mae, 2) + ' in · ' + n + ' runs' + (L === 24 && (bs || ms) ? ' · <b class="fl-bustt">' + (bs ? bs + ' bust' + (bs > 1 ? 's' : '') : '') + (bs && ms ? ', ' : '') + (ms ? ms + ' miss' + (ms > 1 ? 'es' : '') : '') + '</b>' : '') + '</span></div>';
    }).join('') + '</div>';
  }
  function inflowSkill(code) {
    var k = st.d.verify && st.d.verify.inflow && st.d.verify.inflow[code];
    if (!k) return '';
    return '<p class="fl-iskill">NWRFC, last 30 days: ' + LEADS.map(function (L) { var x = k[L]; return x && x.n ? '<span title="' + esc(x.n + ' forecasts') + '">' + L + ' h <b class="mono">×' + fmt(x.bias, 2) + '</b> · ' + fmt(x.mape * 100, 0) + ' % off</span>' : ''; }).filter(Boolean).join(' · ') + '</p>';
  }

  function inflowChart(p, dec) {
    var snap = H.live && H.live.snap, d = snap && snap.projects[p.id], now = Date.now(), t0 = now - 8 * DAY, t1 = now + 5 * DAY;
    var inn = inflowSeries(obsJoin('inflow', p.code), d && d.inflow), out = d && (d.out || d.outflow);
    if (!inn.t.length && !d) return '<p class="na loading">Loading the inflow record…</p>';
    var runs = st.d.inflow.filter(function (r) { return r.c === p.code && Date.parse(r.i) >= t0; }).sort(function (a, b) { return Date.parse(a.i) - Date.parse(b.i); });
    // one run per 6 h is plenty on the chart (NWRFC re-issues often)
    var kept = [], lastT = -Infinity; runs.forEach(function (r, i) { var t = Date.parse(r.i); if (t - lastT >= 6 * HOUR || i === runs.length - 1) { kept.push(r); lastT = t; } });
    var vals = [];
    inn.t.forEach(function (t, i) { if (t >= t0) vals.push(inn.v[i]); });
    if (out) out.t.forEach(function (t, i) { if (t >= t0) vals.push(out.v[i]); });
    kept.forEach(function (r) { inflowRun(r).forEach(function (q) { if (q[0] <= t1) vals.push(q[1]); }); });
    dec.forEach(function (k) { vals.push(k.assumed, k.release, k.hindsight); });
    var ymax = Math.max.apply(null, vals.filter(function (v) { return v != null && isFinite(v); }).concat(100)) * 1.1, step = ticks(ymax, 4);
    var top = 14, h = 190, A = axis(t0, t1, top, h), x = A.x, y = function (v) { return top + h - v / ymax * h; }, s = yaxis(A.s, ymax, step, y, function (v) { return fmt(v / 1000, step < 1000 ? 1 : 0) + 'k'; });
    kept.forEach(function (r, k) {
      var age = kept.length > 1 ? k / (kept.length - 1) : 1, last = k === kept.length - 1, pts = inflowRun(r).filter(function (q) { return q[0] <= t1; });
      if (pts.length > 1) s += '<path class="fl-run fl-qrun' + (last ? ' fl-latest' : '') + '" style="opacity:' + (0.2 + 0.75 * age).toFixed(2) + '" d="' + path(pts, x, y) + '"><title>' + esc('NWRFC inflow forecast issued ' + fT.format(Date.parse(r.i))) + '</title></path>';
    });
    var line = function (s0, cls) { if (!s0) return ''; var q = []; s0.t.forEach(function (t, i) { if (t >= t0 && s0.v[i] != null) q.push([t, s0.v[i]]); }); return q.length > 1 ? '<path class="' + cls + '" d="' + path(q, x, y) + '"/>' : ''; };
    s += line(out, 'fl-out') + line(inn, 'fl-obs');
    // schedule decisions: the inflow assumed over its window (dashed) and the release set; the marker coloured by the miss
    dec.forEach(function (k) {
      if (k.t < t0 || k.t > t1) return;
      var xa = x(k.t), xb = x(Math.min(t1, k.t + Math.min(k.hours, 24) * HOUR)), when = k.t + k.hours * HOUR > now ? 'not in yet' : 'no record';
      var tip = fD.format(k.t) + (k.kind === 'revision' ? ' revision' : ' schedule') + ': assumed ' + fmt(k.assumed, 0) + ' cfs inflow over ' + k.hours + ' h' + (k.src ? ' (' + k.src + ')' : '') + (k.rainIn != null ? ', ' + fmt(k.rainIn, 2) + ' in of rain forecast' : '') +
        ' → release ' + fmt(k.release, 0) + ' cfs; inflow that came ' + (k.actual == null ? when : fmt(k.actual, 0) + ' cfs (' + pct(k.err) + ')') + (k.hindsight != null ? '; in hindsight ' + fmt(k.hindsight, 0) + ' cfs' : '') + (k.noRain ? ' · released for rain that did not come' : '');
      s += '<g class="fl-dec fl-' + (k.level || 'pend') + (k.noRain ? ' fl-norain' : '') + '"><title>' + esc(tip) + '</title><line x1="' + xa.toFixed(1) + '" x2="' + xa.toFixed(1) + '" y1="' + top + '" y2="' + (top + h) + '"/>' +
        (k.assumed != null ? '<path class="fl-assume" d="M' + xa.toFixed(1) + ' ' + y(k.assumed).toFixed(1) + 'H' + xb.toFixed(1) + '"/>' : '') +
        (k.release != null ? '<path class="fl-rel" d="M' + xa.toFixed(1) + ' ' + y(k.release).toFixed(1) + 'H' + xb.toFixed(1) + '"/>' : '') +
        '<path class="fl-tri" d="M' + (xa - 4).toFixed(1) + ' ' + (top + h + 1) + 'l4 -6l4 6z"/></g>';
    });
    s += '<text class="fl-unit" x="' + (ML - 6) + '" y="' + (top - 4) + '" text-anchor="end">cfs</text>';
    return '<svg class="fl-svg" viewBox="0 0 ' + W + ' ' + (top + h + 20) + '" role="img" aria-label="Inflow forecasts and schedule decisions against the inflow that came">' + s + '</svg>' +
      '<div class="fl-key"><span><i class="k-obs"></i>inflow (USACE)</span><span><i class="k-out"></i>release</span>' + (kept.length ? '<span><i class="k-run"></i>NWRFC runs, older paler</span>' : '') +
      (dec.length ? '<span><i class="k-assume"></i>inflow the schedule assumed</span><span><i class="k-rel"></i>release it set</span><span><i class="k-bust"></i>off by 30 %+</span>' : '') + '</div>';
  }

  function decTable(dec) {
    if (!dec.length) return '';
    var hs = dec.some(function (k) { return k.hindsight != null; }), now = Date.now();
    return '<table class="fl-table"><thead><tr><th>Issued</th><th>Assumed inflow (' + (dec[0].hours % 24 ? dec[0].hours + ' h' : dec[0].hours / 24 + ' d') + ' mean)</th><th>Release set</th><th>Inflow that came</th><th>Miss</th>' + (hs ? '<th>Release in hindsight</th>' : '') + '</tr></thead><tbody>' +
      dec.slice().reverse().map(function (k) {
        return '<tr class="fl-r-' + (k.level || 'pend') + '"><td>' + esc((narrow() ? fA : fD).format(k.t)) + (k.kind === 'revision' ? ' <span class="hint">rev</span>' : '') + '</td><td class="mono">' + fmt(k.assumed, 0) + (k.src && !narrow() ? ' <span class="hint">' + esc(k.src) + '</span>' : '') + '</td><td class="mono">' + fmt(k.release, 0) + '</td>' +
          '<td class="mono">' + (k.actual == null ? '<span class="na">' + (k.t + k.hours * HOUR > now ? 'not in yet' : 'no record') + '</span>' : fmt(k.actual, 0)) + '</td><td class="mono">' + pct(k.err) + (k.noRain ? ' <b class="fl-bustt" title="Released for rain that did not come">☂</b>' : '') + '</td>' +
          (hs ? '<td class="mono">' + fmt(k.hindsight, 0) + '</td>' : '') + '</tr>';
      }).join('') + '</tbody></table>';
  }

  function render() {
    if (!st.el) return;
    var p = proj(); st.code = p.code;
    size(); loadAll(); loadLive(p.code);
    var picks = H.projects.map(function (x) { return '<button type="button" class="fl-pick" data-fl="' + x.code + '" aria-pressed="' + (x.code === p.code) + '" title="' + esc(x.name) + '">' + x.code + '</button>'; }).join('');
    var h = '<div class="fl-head"><h3 class="fl-h">Forecast vs reality <span class="hint">' + esc(p.name) + '</span></h3><div class="fl-picks">' + picks + '</div></div>';
    if (!st.d) { st.el.innerHTML = h + '<p class="na loading">Loading the forecast log…</p>'; return; }
    var dlog = decisionsLog(st.d.decisions, p.code), dec = dlog.length ? dlog : decisionsDaily(st.d.days, p.code, inflowSeries(obsJoin('inflow', p.code), H.live && H.live.snap && H.live.snap.projects[p.id] && H.live.snap.projects[p.id].inflow), Date.now());
    var busts = dec.filter(function (k) { return k.level === 'bust'; }).length, norain = dec.filter(function (k) { return k.noRain; }).length;
    h += '<section class="fl-sec"><h3>Rain above ' + esc(p.name) + ' <span class="hint">each model run against the rain that fell</span></h3>' + rainSkill(p.code) + rainChart(p.code) + '</section>';
    if (H.basinHas && !H.basinHas('schedule') && !st.d.inflow.some(function (r) { return r.c === p.code; })) h += '';
    else h += '<section class="fl-sec"><h3>Inflow and the schedule <span class="hint">what was assumed, what was released, what came' + (busts ? ' · <b class="fl-bustt">' + busts + ' off by 30 %+</b>' : '') + (norain ? ' · <b class="fl-bustt">' + norain + ' released for rain that did not come</b>' : '') + '</span></h3>' +
      inflowSkill(p.code) + inflowChart(p, dec) + decTable(dec) + '</section>';
    st.el.innerHTML = h;
  }

  // Drawn by the Weather page (js/views/weather.js) into its "Forecast vs reality" pane, on first opening;
  // show(code) when the pane opens again (the dam from ?d=, else the basin picked on the Weather page).
  api.view = {
    title: 'Forecast vs reality',
    render: function (el, code) {
      st.el = el.querySelector('.view-body') || el;
      st.code = codeFromHash() || code || st.code;
      el.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-fl]'); if (b) { st.code = b.getAttribute('data-fl'); if (history.replaceState) history.replaceState(null, '', '#/weather/history?d=' + st.code); render(); } });
      document.addEventListener('hydro:data', function () { if (!el.hidden && !(el.closest && el.closest('[hidden]'))) render(); });
      render();
    },
    show: function (code) { var c = codeFromHash() || code; if (c) st.code = c; render(); },
    code: function () { return st.code; }
  };
  return api;
});
