/*
 * Steadier reservoir inflow where USACE's computed inflow is noisy (small or shallow pools: Fern Ridge, Cottage Grove,
 * Big Cliff). USACE computes inflow as outflow + storage change from forebay readings; at a small pool a 0.01 ft reading
 * step is hundreds of cfs, so its 6-h values swing and go negative. Two alternatives, both trailing (usable live):
 *   massBalance  outflow + storage slope, the slope a least-squares fit of storage (forebay through the CWMS
 *                elevation–storage rating) over the last `hours`; outflow averaged over the same hours
 *   median       rolling median of USACE's computed inflow over the last `hours`
 * scripts/inflow-smooth-eval.js scores them against gauged inflow for a year (data/inflowcheck/eval-2026.json).
 * Browser: window.HYDRO.inflowSmooth. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.inflowSmooth = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600e3;
  var CFS_PER_ACFT_HR = 43560 / 3600;   // 1 ac-ft per hour = 12.1 cfs

  // Linear interpolation in a rating { xs, ys } (null outside the table). Pure.
  function rate(rt, x) {
    if (!rt || !rt.xs || x == null || x < rt.xs[0] || x > rt.xs[rt.xs.length - 1]) return null;
    var lo = 0, hi = rt.xs.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (rt.xs[m] <= x) lo = m; else hi = m; }
    var f = rt.xs[hi] === rt.xs[lo] ? 0 : (x - rt.xs[lo]) / (rt.xs[hi] - rt.xs[lo]);
    return rt.ys[lo] + f * (rt.ys[hi] - rt.ys[lo]);
  }

  // Points of {t, v} in (a, b].
  function win(s, a, b) {
    var t = [], v = [];
    if (!s || !s.t) return { t: t, v: v };
    for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b && s.v[i] != null && isFinite(s.v[i])) { t.push(s.t[i]); v.push(s.v[i]); }
    return { t: t, v: v };
  }

  /*
   * Mass-balance inflow at time t (cfs) over the trailing `hours`: mean outflow + least-squares slope of storage.
   * out, elev: {t, v}; rt: elevation–storage rating { xs (ft), ys (ac-ft) }. null with too few points (< 60 % of the
   * hours with an elevation, or no outflow). Pure.
   */
  function massBalance(out, elev, rt, t, hours) {
    var a = t - hours * HOUR, e = win(elev, a, t), o = win(out, a, t);
    if (e.t.length < Math.max(3, Math.ceil(0.6 * hours)) || !o.v.length) return null;
    var xs = [], ys = [];
    for (var i = 0; i < e.t.length; i++) { var s = rate(rt, e.v[i]); if (s != null) { xs.push((e.t[i] - t) / HOUR); ys.push(s); } }
    if (xs.length < 3) return null;
    var mx = 0, my = 0, n = xs.length;
    for (i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    var sxy = 0, sxx = 0;
    for (i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); }
    if (!(sxx > 0)) return null;
    var qo = 0;
    for (i = 0; i < o.v.length; i++) qo += o.v[i];
    return qo / o.v.length + (sxy / sxx) * CFS_PER_ACFT_HR;
  }

  // Rolling median of `s` over the trailing `hours` at time t (null without ≥ 3 values). Pure.
  function median(s, t, hours) {
    var w = win(s, t - hours * HOUR, t).v.slice().sort(function (x, y) { return x - y; });
    if (w.length < 3) return null;
    var m = w.length >> 1;
    return w.length % 2 ? w[m] : (w[m - 1] + w[m]) / 2;
  }

  // An hourly series of one method over [a, b]. fn(t) -> value or null. Pure.
  function series(fn, a, b) {
    var out = { t: [], v: [] };
    for (var t = Math.ceil(a / HOUR) * HOUR; t <= b; t += HOUR) { var v = fn(t); if (v != null && isFinite(v)) { out.t.push(t); out.v.push(v); } }
    return out;
  }

  /*
   * Which inflow to use where USACE's is noisy (data/inflowcheck/eval-2026.json, Dec 2025 – Nov 2026, vs gauged inflow):
   *   BCL  12-h median: hour-to-hour noise 300 → 4 cfs, negative hours 16.5 → 10 %, daily MAE 187 → 208 cfs
   *        (Detroit's hourly peaking into a tiny pool; the rest of the negatives are hours Detroit releases nothing)
   *   DOR  6-h mass balance: daily MAE 37 → 32 cfs, r 0.994 → 0.996
   * Not changed: FRN and COT — their summer negatives are not noise: the monthly mean computed inflow is −64 / −68 cfs
   * (FRN Jul / Aug), −10 cfs (COT Aug): evaporation and withdrawals from the lake exceed the inflow; no method removes them.
   */
  var BEST = { BCL: { method: 'median', hours: 12 }, DOR: { method: 'massBalance', hours: 6 } };

  /*
   * The inflow series to use for `code` over [a, b] (hourly): the BEST method where one is listed, else `inflow` as is.
   * d = { inflow, out, elev } ({t, v}), rt = elevation–storage rating (massBalance only). Pure.
   */
  function best(code, d, rt, a, b) {
    var m = BEST[code];
    if (!m || !d) return d && d.inflow;
    if (m.method === 'median') return series(function (t) { return median(d.inflow, t, m.hours); }, a, b);
    if (m.method === 'massBalance' && rt) return series(function (t) { return massBalance(d.out, d.elev, rt, t, m.hours); }, a, b);
    return d.inflow;
  }

  return { HOUR: HOUR, CFS_PER_ACFT_HR: CFS_PER_ACFT_HR, BEST: BEST, rate: rate, massBalance: massBalance, median: median, series: series, best: best };
});
