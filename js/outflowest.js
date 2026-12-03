/*
 * Estimated Lookout Point release beside the reported one (board row and readout). The math is the outflow
 * check's (js/outflowcheck.js): best estimate = USGS DEXO below Dexter + Dexter storage change − local inflow
 * between the dams, here over 6-hour windows (00/06/12/18 PST), the finest resolution that holds up (~80 cfs
 * MAE; single hours scatter ~130 cfs). It is compared with USACE's reported release averaged over the SAME window.
 *
 *   latest(d, now) -> the newest complete window with both values, the usual offset (median of reported − estimate
 *                     over the previous 30 days of windows), the spread (± = 90th percentile of the departures from
 *                     it) and whether this window departs from it by more than the outflow check's flag threshold.
 *   tint(diff)     -> 0..1 colour weight: (|diff| / 200 cfs)², so the usual 0–100 cfs offset stays quiet
 *                     (100 cfs = 0.25) and 200 cfs or more is full amber.
 *
 * Dexter inflow (same windows): best DEX inflow = best LOP release + the local inflow between the two dams (unit
 *   runoff × CONFIG.areas.betweenDams, as OC.build), compared with USACE's computed DEX inflow — a 6-h trailing
 *   mean stamped at its end, so shifted by CONFIG.dexInShift (−3 h) before averaging over the window.
 * d = { reported: hourly LOP outflow {t, v} (end-stamped), dexo: 15-min DEXO {t, v}, mf / hc: 15-min flows at the
 *       two upstream gauges (unit runoff for the local inflow), dexElev: DEX forebay {t, v}, dexRating: {xs, ys},
 *       dexIn (optional): USACE DEX computed inflow {t, v} }.
 * Browser: window.HYDRO.outflowEst. Node: module.exports.
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./outflowcheck.js') : root.HYDRO.outflowCheck);
  if (node) module.exports = api;
  else root.HYDRO.outflowEst = api;
})(typeof self !== 'undefined' ? self : this, function (OC) {
  'use strict';

  var HOUR = OC.HOUR, DAY = OC.DAY, PST = 8 * HOUR, STEP = 6 * HOUR, BACK_DAYS = 30, MIN_PREV = 8, FULL = 200;

  // Start of the 6-h window (PST-aligned) containing t.
  function windowStart(t) { return Math.floor((t - PST) / STEP) * STEP + PST; }

  // All complete 6-h windows in [now − BACK_DAYS, now]: [{ t, est, rep, diff }].
  function windows(d, now) {
    var C = OC.CONFIG, a = windowStart(now - BACK_DAYS * DAY), b = windowStart(now);
    var unit = function (t) {   // unit runoff (cfs per sq mi) of the unregulated basin over the window; 0 when unknown
      var mf = OC.windowMean(d.mf, t, t + STEP, 0.75), hc = OC.windowMean(d.hc, t, t + STEP, 0.75);
      return mf == null || hc == null ? 0 : Math.max(0, (mf - hc) / C.areas.unitRef);
    };
    var rec = OC.reconstruct({ dexo: d.dexo, dexElev: d.dexElev, dexRating: d.dexRating, local: function (t) { return unit(t) * C.areas.betweenToDexo; } }, a, b, STEP, C.tau, HOUR);
    var rep = d.reported ? OC.shift(d.reported, -HOUR / 2) : null;   // hourly means are end-stamped: centre them
    var din = d.dexIn ? OC.shift(d.dexIn, C.dexInShift) : null;      // 6-h trailing means, end-stamped: centre them
    return rec.map(function (r) {
      var m = rep ? OC.windowMean(rep, r.t, r.t + STEP, 0.75) : null, local = unit(r.t) * C.areas.betweenDams;
      var estDex = r.lopOut == null ? null : r.lopOut + local, md = din ? OC.windowMean(din, r.t, r.t + STEP, 0.75) : null;
      return { t: r.t, est: r.lopOut, rep: m, diff: r.lopOut == null || m == null ? null : m - r.lopOut,
        local: local, estDex: estDex, repDex: md, diffDex: estDex == null || md == null ? null : md - estDex };
    });
  }

  function tint(diff) { if (diff == null || !isFinite(diff)) return 0; var x = Math.min(1, Math.abs(diff) / FULL); return x * x; }

  // Newest window with a difference under keys { rep, est, diff }: usual offset, spread and the abnormal test.
  function judge(w, k) {
    var i = w.length - 1;
    while (i >= 0 && w[i][k.diff] == null) i--;
    if (i < 0) return null;
    var cur = w[i], prev = w.slice(0, i).filter(function (x) { return x[k.diff] != null; }).map(function (x) { return x[k.diff]; });
    var sorted = prev.slice().sort(function (p, q) { return p - q; });
    var usual = sorted.length >= MIN_PREV ? OC.quantile(sorted, 0.5) : null;
    var dep = usual == null ? null : prev.map(function (x) { return Math.abs(x - usual); }).sort(function (p, q) { return p - q; });
    var unc = dep ? OC.quantile(dep, 0.9) : null, diff = cur[k.diff], dev = usual == null ? null : diff - usual;
    var lim = Math.max(OC.THRESHOLD.abs, OC.THRESHOLD.rel * cur[k.rep]);
    return { t0: cur.t, t1: cur.t + STEP, rep: cur[k.rep], est: cur[k.est], diff: diff, usual: usual, dev: dev, unc: unc, n: prev.length + 1,
      lim: lim, abnormal: dev != null && Math.abs(dev) > lim, tint: tint(diff), local: cur.local, estDex: cur.estDex };
  }

  // Lookout Point release (top-level fields) and, when USACE's DEX inflow is given, Dexter inflow (r.dex, same shape).
  function latest(d, now) {
    var w = windows(d, now), r = judge(w, { rep: 'rep', est: 'est', diff: 'diff' });
    var dx = judge(w, { rep: 'repDex', est: 'estDex', diff: 'diffDex' });
    if (!r) return dx ? { dex: dx, est: null } : null;
    r.dex = dx;
    return r;
  }

  return { STEP: STEP, BACK_DAYS: BACK_DAYS, FULL: FULL, windowStart: windowStart, windows: windows, judge: judge, latest: latest, tint: tint };
});
