/*
 * Estimated Lookout Point release beside the reported one (board row and readout). The math is the outflow
 * check's (js/outflowcheck.js): best estimate = USGS DEXO below Dexter + Dexter storage change − local inflow
 * between the dams, over a TRAILING 3-hour window that moves every 15 minutes (the newest window ends at the last
 * time both the 15-min DEXO and the Dexter forebay are in). Storage change = rating(mean level ±45 min around the
 * window end) − the same at its start, over the window length. Chosen on one year of data (Dec 2025 – Nov 2026)
 * against USACE's reported release over the same windows, about the usual offset:
 *     window ±level  MAE  p90   lag to half a release step (median)
 *     1 h    ±30     124  262    45 min
 *     2 h    ±30     109  227    75 min
 *     3 h    ±45      98  197   105 min      <- used: the shortest window near the 6-h blocks' accuracy
 *     6 h    ±45      82  167   195 min      (fixed 6-h blocks: same MAE, but up to 6 h older)
 * A least-squares slope of storage, a median-of-3 prefilter and an exponential filter were all worse: the release
 * balance needs the window's net storage change, which a fitted slope blurs when Lookout Point peaks inside it.
 * It is compared with USACE's reported release averaged over the SAME window.
 *
 *   latest(d, now) -> the newest window with both values, the usual offset (median of reported − estimate over the
 *                     previous 30 days of windows, sampled hourly), the spread (± = 90th percentile of the departures
 *                     from it) and whether this window AND the one ending an hour earlier both depart from it, the same
 *                     way, by more than the outflow check's flag threshold (one 3-h window alone flagged 6.6% of hours
 *                     in Oct–Nov 2026; with the persistence rule see check.js).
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

  var HOUR = OC.HOUR, DAY = OC.DAY, PST = 8 * HOUR, Q = 15 * 60e3, WIN = 3 * HOUR, HALF = 45 * 60e3, STEP = WIN, BACK_DAYS = 30, MIN_PREV = 8, FULL = 200, PERSIST = HOUR;

  // Start of the 15-min interval containing t.
  function windowStart(t) { return Math.floor(t / Q) * Q; }

  // Last time with data in a series (null if none).
  function lastT(s) { return s && s.t && s.t.length ? s.t[s.t.length - 1] : null; }

  // One trailing window [t − WIN, t]: { t (start), t1 (end), est, rep, diff, local, estDex, repDex, diffDex }.
  function one(d, t1, rep, din) {
    var C = OC.CONFIG, t = t1 - WIN;
    var mf = OC.windowMean(d.mf, t, t1, 0.75), hc = OC.windowMean(d.hc, t, t1, 0.75);
    var unit = mf == null || hc == null ? 0 : Math.max(0, (mf - hc) / C.areas.unitRef);
    var q = OC.windowMean(d.dexo, t + C.tau, t1 + C.tau, 0.75);
    var s0 = OC.rate(d.dexRating, OC.levelAt(d.dexElev, t, HALF)), s1 = OC.rate(d.dexRating, OC.levelAt(d.dexElev, t1, HALF));
    var est = q == null || s0 == null || s1 == null ? null : q + (s1 - s0) * 43560 / (WIN / 1000) - unit * C.areas.betweenToDexo;
    var m = rep ? OC.windowMean(rep, t, t1, 0.75) : null, local = unit * C.areas.betweenDams;
    var estDex = est == null ? null : est + local, md = din ? OC.windowMean(din, t, t1, 0.75) : null;
    return { t: t, t1: t1, est: est, rep: m, diff: est == null || m == null ? null : m - est,
      local: local, estDex: estDex, repDex: md, diffDex: estDex == null || md == null ? null : md - estDex };
  }

  // Trailing windows over the last BACK_DAYS days, one per hour (for the usual offset), then every 15 min up to the
  // newest window the data allows (its end ≤ last DEXO reading and ≤ last forebay reading − HALF).
  function windows(d, now) {
    if (!d || !d.dexo || !d.dexElev || !d.dexRating) return [];
    var rep = d.reported ? OC.shift(d.reported, -HOUR / 2) : null;   // hourly means are end-stamped: centre them
    var din = d.dexIn ? OC.shift(d.dexIn, OC.CONFIG.dexInShift) : null;   // 6-h trailing means, end-stamped: centre them
    var endData = Math.min(now, lastT(d.dexo) || 0, (lastT(d.dexElev) || 0) - HALF);
    var tEnd = windowStart(endData), out = [];
    for (var t1 = Math.ceil((now - BACK_DAYS * DAY) / HOUR) * HOUR; t1 < tEnd - 3 * HOUR; t1 += HOUR) out.push(one(d, t1, rep, din));
    for (t1 = Math.max(tEnd - 3 * HOUR, out.length ? out[out.length - 1].t1 + Q : tEnd - 3 * HOUR); t1 <= tEnd; t1 += Q) out.push(one(d, t1, rep, din));
    return out;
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
    // Persistence: the window ending PERSIST earlier must depart the same way (a 3-h window alone is too noisy).
    var pw = null;
    for (var j = i - 1; j >= 0; j--) { if (w[j].t1 <= cur.t1 - PERSIST) { pw = w[j].t1 === cur.t1 - PERSIST ? w[j] : null; break; } }
    var pdev = pw && pw[k.diff] != null && usual != null ? pw[k.diff] - usual : null;
    var persists = pdev != null && Math.abs(pdev) > Math.max(OC.THRESHOLD.abs, OC.THRESHOLD.rel * pw[k.rep]) && (pdev > 0) === (dev > 0);
    return { t0: cur.t, t1: cur.t1, rep: cur[k.rep], est: cur[k.est], diff: diff, usual: usual, dev: dev, unc: unc, n: prev.length + 1,
      lim: lim, abnormal: dev != null && Math.abs(dev) > lim && persists, tint: tint(diff), local: cur.local, estDex: cur.estDex };
  }

  // Lookout Point release (top-level fields) and, when USACE's DEX inflow is given, Dexter inflow (r.dex, same shape).
  function latest(d, now) {
    var w = windows(d, now), r = judge(w, { rep: 'rep', est: 'est', diff: 'diff' });
    var dx = judge(w, { rep: 'repDex', est: 'estDex', diff: 'diffDex' });
    if (!r) return dx ? { dex: dx, est: null } : null;
    r.dex = dx;
    return r;
  }

  return { STEP: STEP, WIN: WIN, HALF: HALF, Q: Q, BACK_DAYS: BACK_DAYS, FULL: FULL, windowStart: windowStart, windows: windows, judge: judge, latest: latest, tint: tint };
});
