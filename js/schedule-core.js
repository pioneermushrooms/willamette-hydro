/*
 * Automatic Schedule core (pure; no DOM, no fetching). Used by js/views/schedule.js and check.js.
 * PLANNING AID — not an operating schedule; verify against the water control manual, the current
 * operating orders and the USACE Reservoir Control Center.
 *
 * What it does, per project, for a planning window [t0, t0 + H]:
 *   - target  : rule-curve elevation at the end of the window (or the lower of it and the published
 *               IRRM / injunction target, if asked);
 *   - inflow  : hourly inflow for the window: the NWRFC inflow forecast where one covers it (held at its
 *               last value past its end), else the mean of the last 24 h of USACE computed inflow;
 *   - bounds  : the historical operating range of releases for this time of year (p10–p90 of daily
 *               mean outflow, same calendar window, past N years) — a guide, not a requirement;
 *   - release : found by js/drawdown.js plan() (ramp-limited, bisection) so the pool reaches the target.
 * Downstream: each river gauge's flow is projected as its current flow plus the sum of the release
 * changes of the projects above it (no routing / travel time), and compared with that gauge's own
 * historical range for the same window.
 *
 * Browser: window.HYDRO.scheduleCore. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.scheduleCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600 * 1000, DAY = 24 * HOUR;

  // Upstream order: a project's release can feed the next one (Lookout Point -> Dexter).
  var ORDER = ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'GPR'];
  // Dexter re-regulates Lookout Point: its inflow is Lookout Point's release plus local inflow.
  var FEEDS = { DEX: 'LOP' };
  // River gauges and the projects whose releases reach them (above the gauge). Long Tom (Fern Ridge) joins
  // the Willamette below Harrisburg; Green Peter is in the Santiam basin, outside these gauges.
  var CONTROL = [
    { id: 'middle-fork-jasper', codes: ['DEX', 'FAL'] },
    { id: 'coast-fork-goshen', codes: ['COT', 'DOR'] },
    { id: 'mckenzie-vida', codes: ['CGR', 'BLU'] },
    { id: 'mckenzie-coburg', codes: ['CGR', 'BLU'] },
    { id: 'willamette-harrisburg', codes: ['DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU'] }
  ];

  // Day of year (0-based, UTC calendar; plenty for a ±days window).
  function doy(t) { var d = new Date(t); return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY); }
  function inWindow(d, a, b) { return a <= b ? d >= a && d <= b : d >= a || d <= b; }   // b < a: wraps the new year

  function quantile(sorted, q) {
    if (!sorted.length) return null;
    var i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  /*
   * Historical range for the calendar window [tStart - padDays, tEnd + padDays] in each of the `years`
   * years before the current one, from a daily series { t, v }. -> { p10, p50, p90, min, max, n, years: [..] } | null
   */
  function windowStats(daily, tStart, tEnd, opts) {
    opts = opts || {};
    var pad = opts.padDays == null ? 10 : opts.padDays, years = opts.years || 10, now = opts.now || tEnd;
    if (!daily || !daily.t || !daily.t.length) return null;
    var a = doy(tStart - pad * DAY), b = doy(tEnd + pad * DAY), vals = [], ys = {};
    var since = tStart - years * 365.25 * DAY - (pad + 5) * DAY, before = now - (tEnd - tStart) - 40 * DAY;   // the past `years` years only
    for (var i = 0; i < daily.t.length; i++) {
      var t = daily.t[i], v = daily.v[i];
      if (t < since || t > before || v == null || !isFinite(v) || v < 0) continue;
      if (!inWindow(doy(t), a, b)) continue;
      vals.push(v); ys[new Date(t).getUTCFullYear()] = true;
    }
    if (vals.length < 20) return null;
    vals.sort(function (x, y) { return x - y; });
    return { p10: quantile(vals, 0.1), p50: quantile(vals, 0.5), p90: quantile(vals, 0.9), min: vals[0], max: vals[vals.length - 1], n: vals.length,
      years: Object.keys(ys).map(Number).sort() };
  }

  /*
   * Hourly inflow for n hours from t0: the forecast { t, v } where it covers (linear between points,
   * its first value before it starts, its last value after it ends), else `fallback` (cfs).
   * -> { series: [n + 1 values], fcHours: hours covered by the forecast, source: 'forecast'|'mixed'|'recent' }
   */
  function hourlyInflow(fc, fallback, t0, n) {
    var out = [], cover = 0;
    var has = fc && fc.t && fc.t.length >= 2;
    for (var h = 0; h <= n; h++) {
      var t = t0 + h * HOUR, v = null;
      if (has) {
        if (t <= fc.t[0]) v = fc.v[0];
        else if (t >= fc.t[fc.t.length - 1]) v = fc.v[fc.v.length - 1];
        else {
          for (var i = 1; i < fc.t.length; i++) if (fc.t[i] >= t) { var f = (t - fc.t[i - 1]) / (fc.t[i] - fc.t[i - 1]); v = fc.v[i - 1] + (fc.v[i] - fc.v[i - 1]) * f; break; }
        }
        if (t <= fc.t[fc.t.length - 1]) cover = h;
      }
      if (v == null) v = fallback;
      out.push(v == null ? null : Math.max(0, v));
    }
    var src = !has ? 'recent' : cover >= n ? 'forecast' : 'mixed';
    return { series: out, fcHours: has ? cover : 0, source: src };
  }

  function mean(a) { var s = 0, k = 0; a.forEach(function (x) { if (x != null && isFinite(x)) { s += x; k++; } }); return k ? s / k : null; }

  // Mean of the last 24 h of a series { t, v } (never below 0), or null.
  function recentMean(s, now, hours) {
    if (!s || !s.t || !s.t.length) return null;
    var end = s.t[s.t.length - 1], from = end - (hours || 24) * HOUR, sum = 0, k = 0;
    for (var i = s.t.length - 1; i >= 0 && s.t[i] > from; i--) { sum += s.v[i]; k++; }
    return k ? Math.max(0, sum / k) : null;
  }

  // Target elevation at time t: rule curve, or the lower of it and the published target.
  /*
   * Governing target for a project at time t (ft): the lower of the rule curve and the published (injunction / IRRM)
   * target (targetElev), except:
   *   - re-regulating pools (Dexter, Big Cliff): their power-pool band — as a single level, the pool now clamped into
   *     the band (hold); band: [lo, hi] for distance-to-band misses;
   *   - Cougar 1 Apr – 30 Sep (mode 'limit'): refill to the temperature tower's level — WFOP 2025 McKenzie 3.2:
   *     "Cougar Reservoir refill will be delayed from February 01 through sometime between April and June … refill to
   *     El. 1571 for water temperature control tower (WTCT) use. Once the reservoir has refilled above El. 1571 …, the
   *     WTCT will be utilized until the reservoir is drafted back below this elevation". 1,571 ft is a floor, not a
   *     setpoint: band [1571, rule curve]; as a single level, the pool now clamped into it (refill to 1,571, else hold).
   * -> { v, why, band? } | null
   */
  var POWER_POOL = { DEX: [690, 695], BCL: [1182, 1206] };
  var REFILL_HOLD = { CGR: { elev: 1571, from: 401, to: 930, why: 'WFOP delayed refill: at least the temperature tower level (1,571 ft)' } };
  var fMD = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric' }) : null;
  function monthDay(t) {
    if (fMD) { var o = {}; fMD.formatToParts(new Date(t)).forEach(function (p) { o[p.type] = +p.value; }); return o.month * 100 + o.day; }
    var d = new Date(t - 8 * 3600e3); return (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
  }
  function governing(code, t, rule, published, mode, pool) {
    var pp = POWER_POOL[code];
    if (pp) {
      var v = pool == null || !isFinite(pool) ? (pp[0] + pp[1]) / 2 : Math.max(pp[0], Math.min(pp[1], pool));
      return { v: v, why: 'power pool ' + pp[0] + '–' + pp[1] + ' ft (re-regulating)', band: pp };
    }
    var g = targetElev(rule, published, mode), h = REFILL_HOLD[code];
    if (h && mode === 'limit' && t != null) {
      var md = monthDay(t);
      if (md >= h.from && md <= h.to) {
        var top = rule != null ? Math.max(h.elev, rule) : h.elev, band = [h.elev, top];
        return { v: pool == null || !isFinite(pool) ? h.elev : Math.max(band[0], Math.min(band[1], pool)), why: h.why, band: band };
      }
    }
    return g;
  }
  // Distance (ft, >= 0) of a pool from a governing target (from its band when it has one).
  function missFrom(g, pool) {
    if (!g || pool == null) return null;
    if (g.band) return pool < g.band[0] ? g.band[0] - pool : pool > g.band[1] ? pool - g.band[1] : 0;
    return Math.abs(pool - g.v);
  }

  function targetElev(rule, published, mode) {
    if (mode === 'limit' && rule != null && published != null) return { v: Math.min(rule, published), why: published < rule ? 'published target (lower)' : 'rule curve (lower)' };
    if (rule != null) return { v: rule, why: 'rule curve' };
    if (published != null) return { v: published, why: 'published target (no rule curve)' };
    return null;
  }

  // Round a flow to a sensible step: 10 cfs below 2,000, 50 below 10,000, else 100.
  function roundFlow(q) { if (q == null || !isFinite(q)) return null; var s = q < 2000 ? 10 : q < 10000 ? 50 : 100; return Math.round(q / s) * s; }

  /*
   * Downstream projection. rows: { CODE: { now, suggested } } (cfs); gauges: { id: { now, stats } }.
   * -> [{ id, codes, now, delta, projected, stats, flag: 'low'|'high'|'' }]
   */
  function controlPoints(rows, gauges) {
    return CONTROL.map(function (c) {
      var g = gauges[c.id] || {}, delta = 0, used = [];
      c.codes.forEach(function (code) { var r = rows[code]; if (r && r.now != null && r.suggested != null) { delta += r.suggested - r.now; used.push(code); } });
      var projected = g.now == null ? null : Math.max(0, g.now + delta), st = g.stats;
      var flag = projected == null || !st ? '' : projected < st.p10 ? 'low' : projected > st.p90 ? 'high' : '';
      return { id: c.id, codes: c.codes, used: used, now: g.now == null ? null : g.now, delta: delta, projected: projected, stats: st || null, flag: flag };
    });
  }

  return { ORDER: ORDER, FEEDS: FEEDS, CONTROL: CONTROL, doy: doy, quantile: quantile, windowStats: windowStats, hourlyInflow: hourlyInflow,
    mean: mean, recentMean: recentMean, targetElev: targetElev, governing: governing, missFrom: missFrom, POWER_POOL: POWER_POOL, REFILL_HOLD: REFILL_HOLD, roundFlow: roundFlow, controlPoints: controlPoints };
});
