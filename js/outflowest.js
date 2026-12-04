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
 * Release steps (anchor-and-correct, used for the shown value): USACE's reported LOP release changes by ≥ 200 cfs between
 * hours ~3 times a day (peaking). A trailing window that straddles such a step is far off until it clears it, so:
 *   - the window starts at the latest reported step + 30 min (Dexter's settling), never straddling it, and the storage
 *     change is the least-squares slope of storage over that step-free window (no end averaging needed);
 *   - until the window has grown back to 3 h, the estimate is blended with an anchor = USACE's latest reported hour −
 *     the usual offset, weight = window length / 3 h; ± follows the measured error (≈0.5× the steady spread at +1 h,
 *     ≈1.1× at +3 h); no abnormal flag while the anchor is in play (it ties the estimate to USACE's own value).
 *   Scored on the year's 419 steps of ≥ 200 cfs that held 6 h (|error| vs the new reported level − usual offset,
 *   median / p90, cfs):           +1 h        +2 h        +3 h       +6 h      first within ±100 cfs
 *     old 6-h blocks            1689/4786   1750/4304   1766/4021  1336/2819   not within 6 h
 *     3-h trailing              2069/3607    964/1788    172/415     73/190     195 min
 *     anchor + reset (used)       30/97       48/163      75/225     66/148     60 min (the hour USACE reports)
 *   Steady state (all hours, about the usual offset): MAE 107 / p90 232 vs 102 / 205 for the 3-h trailing window
 *   (94 / 204 when the window holds no step).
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

  var HOUR = OC.HOUR, DAY = OC.DAY, PST = 8 * HOUR, Q = 15 * 60e3, WIN = 3 * HOUR, HALF = 45 * 60e3, STEP = WIN, BACK_DAYS = 30, MIN_PREV = 8, FULL = 200, PERSIST = HOUR,
    STEP_CFS = 200, GUARD = 30 * 60e3;   // a reported change of ≥ 200 cfs between hours is a step; skip 30 min of Dexter's settling after it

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

  // Release steps in USACE's reported hourly release (end-stamped means): { ts (start of the first new hour), known
  // (its end, when the step can be seen), from, to }.
  function steps(rep) {
    var out = [];
    if (!rep || !rep.t) return out;
    for (var i = 1; i < rep.t.length; i++) if (rep.t[i] - rep.t[i - 1] === HOUR && Math.abs(rep.v[i] - rep.v[i - 1]) >= STEP_CFS) out.push({ ts: rep.t[i] - HOUR, known: rep.t[i], from: rep.v[i - 1], to: rep.v[i] });
    return out;
  }

  // DEXO mean + storage slope (least squares on rating(level), 15-min readings) over [a, b]: the mass balance for a window
  // that holds no release step (the slope is then the net storage change; across a step it would not be).
  function balance(d, a, b) {
    var q = OC.windowMean(d.dexo, a + OC.CONFIG.tau, b + OC.CONFIG.tau, 0.75);
    if (q == null) return null;
    var n = 0, mt = 0, mv = 0, ts = [], vs = [], el = d.dexElev;
    for (var i = 0; i < el.t.length; i++) {
      if (el.t[i] < a) continue; if (el.t[i] > b) break;
      var sv = OC.rate(d.dexRating, el.v[i]); if (sv == null) continue;
      ts.push(el.t[i]); vs.push(sv); mt += el.t[i]; mv += sv; n++;
    }
    if (n < 3 || ts[0] - a > 0.3 * (b - a) || b - ts[n - 1] > 0.3 * (b - a)) return null;
    mt /= n; mv /= n;
    var sxy = 0, sxx = 0;
    for (i = 0; i < n; i++) { sxy += (ts[i] - mt) * (vs[i] - mv); sxx += (ts[i] - mt) * (ts[i] - mt); }
    return sxx ? q + (sxy / sxx) * 43560 * 1000 : null;
  }

  /*
   * Step-aware estimate ending at t1 (anchor-and-correct). The window starts at the latest known release step + GUARD,
   * or WIN back, whichever is later, so it never straddles a step. Inside WIN of a step the mass balance is blended with
   * an anchor = USACE's latest reported hour − the usual offset, weighted by how much of the window has filled
   * (w = window length / WIN): the number moves as soon as the step is reported and turns into the pure mass balance
   * over 3 h. Returns { est, t0, t1, w, changed (step time or null), anchor, mb }.
   */
  function stepAware(d, t1, usual, stepList, local) {
    var known = stepList.filter(function (x) { return x.known <= t1; }), s = known.length ? known[known.length - 1] : null;
    var a = s && s.ts + GUARD > t1 - WIN ? s.ts + GUARD : t1 - WIN, w = Math.max(0, Math.min(1, (t1 - a) / WIN));
    var mb = t1 - a >= 30 * 60e3 ? balance(d, a, t1) : null;
    if (mb != null) mb -= local;
    var lastRep = null;
    if (d.reported) for (var i = d.reported.t.length - 1; i >= 0; i--) if (d.reported.t[i] <= t1) { lastRep = d.reported.v[i]; break; }
    var anc = lastRep == null || usual == null ? null : lastRep - usual;
    var est = w >= 1 || anc == null ? mb : mb == null ? anc : w * mb + (1 - w) * anc;
    return { est: est, t0: a, t1: t1, w: w, changed: s && s.ts > t1 - WIN - GUARD ? s.ts : null, anchor: anc, mb: mb };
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
    // Step-aware estimate at the newest window end (the trailing windows above set the usual offset and the spread).
    var newest = w[w.length - 1], tNow = windowStart(Math.min(now, lastT(d.dexo) || 0, lastT(d.dexElev) || 0));   // no end averaging: up to the last reading
    var sa = stepAware(d, Math.max(newest.t1, tNow), r.usual, steps(d.reported), localToDexo(newest));
    if (sa.est != null) {
      var rep = d.reported ? OC.windowMean(OC.shift(d.reported, -HOUR / 2), sa.t0, sa.t1, 0.75) : null;
      if (rep == null && d.reported) { for (var i = d.reported.t.length - 1; i >= 0; i--) if (d.reported.t[i] <= sa.t1) { rep = d.reported.v[i]; break; } }
      r.est = sa.est; r.t0 = sa.t0; r.t1 = sa.t1; r.w = sa.w; r.changed = sa.changed;
      if (rep != null) { r.rep = rep; r.diff = rep - sa.est; r.dev = r.usual == null ? null : r.diff - r.usual; r.tint = tint(r.diff); }
      // Spread: as measured on the year's release steps, relative to the steady 3-h spread: ~0.5 right after a step
      // (anchored to USACE's value), ~0.8 at 2 h, ~1.1 at 3 h, then the steady spread.
      if (r.unc != null && sa.changed != null) r.unc = r.unc * (sa.w < 1 ? 0.5 + 0.6 * Math.min(1, Math.max(0, (sa.t1 - sa.changed - HOUR) / (2 * HOUR))) : 1);
      if (sa.changed != null) r.abnormal = false;   // inside a step the anchor ties the estimate to USACE's value: no flag
    }
    return r;
  }

  // Local inflow between Lookout Point and the DEXO gauge for a window (cfs), from its stored Dexter-side local.
  function localToDexo(win) { return win.local * OC.CONFIG.areas.betweenToDexo / OC.CONFIG.areas.betweenDams; }

  return { STEP_CFS: STEP_CFS, GUARD: GUARD, steps: steps, balance: balance, stepAware: stepAware, STEP: STEP, WIN: WIN, HALF: HALF, Q: Q, BACK_DAYS: BACK_DAYS, FULL: FULL, windowStart: windowStart, windows: windows, judge: judge, latest: latest, tint: tint };
});
