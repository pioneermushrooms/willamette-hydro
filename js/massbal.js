/*
 * Mass-balance calibration: how far USACE's reported inflow − outflow is from the storage change the pool actually
 * shows, over the last few days. Projections at "current flows" (time to target, the pool forecast, the drawdown
 * calculator) inherit that gap; adding the recent residual as an offset ("calibrated flows") removes most of it.
 *
 *   calibrate({ pool, inflow, outflow, stor, now, days }) -> { days, n, offsetCfs, rawOffsetCfs, sdCfs, shrink,
 *     reportedNetCfs, observedNetCfs } | null
 *       pool / inflow / outflow: { t[], v[] } (ms; ft / cfs), stor(ft) -> ac-ft (the CWMS elevation–storage rating),
 *       days: window (default DAYS). Per whole day of the window: residual (cfs) = (storage change − reported net
 *       volume) / day; offset = their mean, shrunk toward 0 when the days disagree (k = m² / (m² + s² / n)).
 *   apply(netCfs, cal) -> netCfs + offset (cal null: unchanged).
 * Window chosen by the backtest (scripts/massbal-backtest.js -> data/massbal/backtest.json). Pure; ES5.
 */
(function (root) {
  'use strict';
  var HOUR = 3600e3, DAY = 24 * HOUR, AF_PER_CFS_HR = 3600 / 43560, DAYS = 7;

  // Linear value of a series at t (null outside or across a gap > 6 h).
  function at(s, t) {
    if (!s || !s.t || !s.t.length || t < s.t[0] || t > s.t[s.t.length - 1]) return null;
    var lo = 0, hi = s.t.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
    if (s.t[hi] === s.t[lo]) return s.v[lo];
    if (s.t[hi] - s.t[lo] > 6 * HOUR) return null;
    return s.v[lo] + (s.v[hi] - s.v[lo]) * (t - s.t[lo]) / (s.t[hi] - s.t[lo]);
  }
  // Mean of a series over [a, b) from its readings (null with fewer than 3, or less than 60 % of the span covered).
  function meanOver(s, a, b) {
    if (!s || !s.t) return null;
    var sum = 0, n = 0, t0 = null, t1 = null;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b && s.v[i] != null && isFinite(s.v[i])) { sum += s.v[i]; n++; if (t0 == null) t0 = s.t[i]; t1 = s.t[i]; }
    return n >= 3 && t1 - t0 >= 0.6 * (b - a) ? sum / n : null;
  }
  function calibrate(o) {
    var days = o.days || DAYS, end = Math.floor(o.now / HOUR) * HOUR, r = [], rep = 0, obs = 0;
    for (var d = days; d >= 1; d--) {
      var a = end - d * DAY, b = a + DAY, e0 = at(o.pool, a), e1 = at(o.pool, b), qi = meanOver(o.inflow, a, b), qo = meanOver(o.outflow, a, b);
      if (e0 == null || e1 == null || qi == null || qo == null) continue;
      var dS;
      try { dS = o.stor(e1) - o.stor(e0); } catch (err) { continue; }
      if (!isFinite(dS)) continue;
      var obsNet = dS / (24 * AF_PER_CFS_HR);
      r.push(obsNet - (qi - qo)); rep += qi - qo; obs += obsNet;
    }
    if (r.length < Math.max(2, Math.ceil(days / 2))) return null;
    var n = r.length, m = r.reduce(function (x, y) { return x + y; }, 0) / n;
    var s2 = n > 1 ? r.reduce(function (x, y) { return x + (y - m) * (y - m); }, 0) / (n - 1) : 0;
    var k = m * m + s2 / n > 0 ? (m * m) / (m * m + s2 / n) : 0;
    return { days: days, n: n, offsetCfs: Math.round(m * k), rawOffsetCfs: Math.round(m), sdCfs: Math.round(Math.sqrt(s2)), shrink: Math.round(k * 100) / 100,
      reportedNetCfs: Math.round(rep / n), observedNetCfs: Math.round(obs / n) };
  }
  function apply(net, cal) { return cal && cal.offsetCfs != null ? net + cal.offsetCfs : net; }

  var api = { DAYS: DAYS, calibrate: calibrate, apply: apply, at: at, meanOver: meanOver };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.HYDRO = root.HYDRO || {}; root.HYDRO.massbal = api; }
})(typeof self !== 'undefined' ? self : this);
