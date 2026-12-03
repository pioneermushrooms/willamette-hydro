/*
 * Independent daily check of USACE's reported Lookout Point outflow (LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV).
 * USACE's computed inflow is built from that same outflow plus the storage change, so it cannot check it.
 * Two estimates, each a daily mean in cfs, from data USACE does not derive from the LOP outflow:
 *
 *   A. Downstream:  LOP_out ≈ DEXO + ΔS_Dexter/Δt − local inflow between the dams
 *        DEXO = USGS 14150000 Middle Fork Willamette nr Dexter (daily mean), just below Dexter Dam.
 *        ΔS_Dexter from the DEX forebay elevation and the CWMS rating DEX.Elev-Forebay;Stor.Standard.CENWP.
 *        Local inflow: the area between the dams (Lookout Point → Dexter) is small; see LOCAL below.
 *   B. Upstream:    LOP_out ≈ inflow to Lookout Point − ΔS_LOP/Δt
 *        Inflow = gauged flow above the lake scaled by drainage area to the dam (see UP below).
 *        ΔS_LOP from the CWMS LOP storage series (LOP.Stor.Inst.0.0.MIXED-COMPUTED-REV).
 *
 * Days are USGS daily-value days: 00:00–24:00 Pacific STANDARD time (UTC−8 all year), so the CWMS hourly
 * values are averaged over the same window as the USGS daily means.
 *
 * Owner-only diagnostic: rendered by js/views/outflowcheck.js on the unlinked route #/x-outflow.
 * Browser: window.HYDRO.outflowCheck. Node: module.exports (check.js).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.outflowCheck = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600e3, DAY = 24 * HOUR, PST = 8 * HOUR;
  var CFS_PER_ACFT_DAY = 43560 / 86400;   // 1 ac-ft/day = 0.5042 cfs

  // Start (epoch ms) of the USGS daily-value day 'YYYY-MM-DD' (00:00 PST = 08:00 UTC).
  function dayStart(ymd) { return Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + PST; }
  function dayKey(t) { return new Date(t - PST).toISOString().slice(0, 10); }

  // Time-weighted mean of a step/linear series over [a, b): trapezoids between readings, clipped to the window.
  // Needs readings covering at least `minCover` of the window; null otherwise.
  function windowMean(s, a, b, minCover) {
    if (!s || !s.t || s.t.length < 2) return null;
    var sum = 0, cov = 0;
    for (var i = 0; i < s.t.length - 1; i++) {
      var t0 = s.t[i], t1 = s.t[i + 1];
      if (t1 <= a || t0 >= b) continue;
      if (t1 - t0 > 3 * HOUR) continue;            // do not bridge gaps
      var x0 = Math.max(a, t0), x1 = Math.min(b, t1), v0 = s.v[i], v1 = s.v[i + 1];
      var y0 = v0 + (v1 - v0) * (x0 - t0) / (t1 - t0), y1 = v0 + (v1 - v0) * (x1 - t0) / (t1 - t0);
      sum += (y0 + y1) / 2 * (x1 - x0); cov += x1 - x0;
    }
    return cov >= (minCover == null ? 0.8 : minCover) * (b - a) ? sum / cov : null;
  }

  // Value at t by linear interpolation between readings no more than `maxGap` apart (default 3 h).
  function valueAt(s, t, maxGap) {
    if (!s || !s.t || !s.t.length) return null;
    var lo = 0, hi = s.t.length - 1;
    if (t < s.t[0] || t > s.t[hi]) return null;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
    if (s.t[lo] === t) return s.v[lo];
    if (s.t[hi] === t) return s.v[hi];
    if (s.t[hi] - s.t[lo] > (maxGap || 3 * HOUR)) return null;
    return s.v[lo] + (s.v[hi] - s.v[lo]) * (t - s.t[lo]) / (s.t[hi] - s.t[lo]);
  }

  // Mean of the readings within ±half of t (robust end-of-day level: 15-min forebay readings jitter by ~0.05 ft).
  function levelAt(s, t, half) {
    half = half || HOUR;
    if (!s || !s.t) return null;
    if (!s.t.length || s.t[0] > t - half || s.t[s.t.length - 1] < t + half) return null;   // only a full, symmetric window
    var sum = 0, n = 0;
    for (var i = 0; i < s.t.length; i++) { if (s.t[i] < t - half) continue; if (s.t[i] > t + half) break; sum += s.v[i]; n++; }
    return n ? sum / n : valueAt(s, t);
  }

  // Linear interpolation in a rating { xs, ys } (xs ascending). Null outside the table.
  function rate(r, x) {
    if (!r || x == null || !r.xs || !r.xs.length || x < r.xs[0] || x > r.xs[r.xs.length - 1]) return null;
    var lo = 0, hi = r.xs.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (r.xs[m] <= x) lo = m; else hi = m; }
    if (r.xs[hi] === r.xs[lo]) return r.ys[lo];
    return r.ys[lo] + (r.ys[hi] - r.ys[lo]) * (x - r.xs[lo]) / (r.xs[hi] - r.xs[lo]);
  }

  // Storage change over the day starting at a, as a mean flow (cfs; + = filling).
  // From a storage series (ac-ft) when given, else from elevations through the rating.
  function dsCfs(opt, a) {
    var b = a + DAY, s0, s1;
    if (opt.stor) { s0 = levelAt(opt.stor, a, opt.half); s1 = levelAt(opt.stor, b, opt.half); }
    else { s0 = rate(opt.rating, levelAt(opt.elev, a, opt.half)); s1 = rate(opt.rating, levelAt(opt.elev, b, opt.half)); }
    return s0 == null || s1 == null ? null : (s1 - s0) * CFS_PER_ACFT_DAY;
  }

  /*
   * One row per day key in `days`. inp:
   *   reported: hourly LOP outflow {t, v};  dexo: { 'YYYY-MM-DD': cfs } (USGS daily mean)
   *   dex: { elev, rating } (Dexter forebay + elevation–storage);  lop: { stor } or { elev, rating }
   *   local: function (day) -> cfs between the dams (A), or null for 0
   *   upstream: function (day) -> cfs inflow to Lookout Point (B), or null when not available
   * Returns [{ day, reported, a, b, ra, rb, dsDex, dsLop, local, up, dexo }]; residual = reported − estimate.
   */
  function dailyRows(days, inp) {
    return days.map(function (d) {
      var a = dayStart(d);
      var rep = windowMean(inp.reported, a, a + DAY, 0.8);
      var dexo = inp.dexo ? inp.dexo[d] : null;
      var dsDex = inp.dex ? dsCfs(inp.dex, a) : null;
      var local = inp.local ? inp.local(d) : 0;
      var estA = dexo == null || dsDex == null || local == null ? null : dexo + dsDex - local;
      var up = inp.upstream ? inp.upstream(d) : null;
      var dsLop = inp.lop ? dsCfs(inp.lop, a) : null;
      var estB = up == null || dsLop == null ? null : up - dsLop;
      return { day: d, reported: rep, a: estA, b: estB, ra: rep == null || estA == null ? null : rep - estA, rb: rep == null || estB == null ? null : rep - estB,
        dsDex: dsDex, dsLop: dsLop, local: local, up: up, dexo: dexo };
    });
  }

  function quantile(sorted, q) {
    if (!sorted.length) return null;
    var i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  // Residual statistics: n, bias (mean), MAE, p90 of |r|, and the same relative to the reported flow (%).
  function stats(rows, key, filter) {
    var r = [], rel = [];
    rows.forEach(function (x) {
      if (x[key] == null || (filter && !filter(x))) return;
      r.push(x[key]); if (x.reported > 0) rel.push(Math.abs(x[key]) / x.reported);
    });
    if (!r.length) return { n: 0, bias: null, mae: null, p90: null, relMae: null, relP90: null };
    var abs = r.map(Math.abs).sort(function (p, q) { return p - q; }), relS = rel.sort(function (p, q) { return p - q; });
    var sum = r.reduce(function (s, x) { return s + x; }, 0);
    return { n: r.length, bias: sum / r.length, mae: abs.reduce(function (s, x) { return s + x; }, 0) / abs.length, p90: quantile(abs, 0.9),
      relMae: relS.length ? relS.reduce(function (s, x) { return s + x; }, 0) / relS.length : null, relP90: quantile(relS, 0.9) };
  }

  /*
   * Flag a day when both independent estimates disagree with the report in the same direction by more than
   * the threshold (abs cfs OR share of the reported flow, whichever is larger), or when only one estimate
   * exists and it is off by twice that. th = { abs, rel }.
   */
  function flag(row, th) {
    if (row.reported == null) return null;
    var lim = Math.max(th.abs, th.rel * row.reported);
    var a = row.ra, b = row.rb;
    if (a != null && b != null) return Math.abs(a) > lim && Math.abs(b) > lim && (a > 0) === (b > 0) ? (a > 0 ? 'high' : 'low') : null;
    var one = a != null ? a : b;
    return one != null && Math.abs(one) > 2 * lim ? (one > 0 ? 'high?' : 'low?') : null;
  }

  /*
   * Sources and areas (USGS site file, checked 2026-12-03; CWMS catalog, same day):
   *   Lookout Point dam 991 sq mi (USGS 14149010/14149011 below the dam carry no discharge), Dexter dam 1,000 sq mi
   *   (tailwater 14149510), DEXO 14150000 1,001 sq mi. So 10 sq mi drain in between Lookout Point and the DEXO gauge.
   *   Lost Creek and Fall Creek join below DEXO (DEXO is 1 sq mi below Dexter dam; Jasper 14152000 is 1,340).
   *   Above the lake: 14148000 MF Willamette blw North Fork nr Oakridge, 924 sq mi, leaves 67 sq mi ungauged.
   *   Unit runoff for ungauged area: (14148000 − 14145500 below Hills Creek) / (924 − 392 sq mi): the unregulated
   *   part of the same basin (Salt, Salmon, North Fork). Winberry Creek 14150800 (43.9 sq mi) gave similar results.
   *   ΔS Dexter: forebay elevation through DEX.Elev-Forebay;Stor.Standard.CENWP (CWMS lists DEX.Stor series, but
   *   they return no values). ΔS Lookout Point: LOP.Stor.Inst.0.0.MIXED-COMPUTED-REV (identical to elevation + rating).
   *   Reported: hourly averages are stamped at the END of their hour (CWMS convention); shifted 30 min to their middle.
   */
  var CONFIG = {
    series: { reported: 'LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV', lopStor: 'LOP.Stor.Inst.0.0.MIXED-COMPUTED-REV', dexElev: 'DEX.Elev-Forebay.Inst.0.0.MIXED-REV' },
    dexo: { site: '14150000', area: 1001 },
    upstream: [{ site: '14148000', area: 924 }, { site: '14145500', area: 392 }],
    areas: { lop: 991, betweenToDexo: 10, ungaugedAboveLop: 67, unitRef: 924 - 392 }
  };
  // Flag when both estimates depart from their own trailing 30-day median residual by more than 250 cfs or 10% of the
  // reported flow, whichever is larger, in the same direction. Validated on Dec 2025 – Nov 2026: 3 flags in 345 days.
  var THRESHOLD = { abs: 250, rel: 0.10 }, BIAS_DAYS = 30, BIAS_MIN = 10;
  var THRESHOLD_TEXT = 'both estimates off from their usual (30-day median) offset by more than 250 cfs or 10%, in the same direction';
  var NOTES = 'Both estimates normally sit above the reported release (Dec 2025 – Nov 2026: A by ~90 cfs, B by ~180 cfs; USACE’s own Dexter inflow ' +
    'exceeds the reported Lookout Point release by ~110 cfs). The flag looks for departures from that usual offset. Expect false flags in big storms ' +
    '(ungauged inflow between the dams) and when Dexter is being moved fast.';

  function unitRunoff(dv, d) {
    var mf = dv[CONFIG.upstream[0].site], hc = dv[CONFIG.upstream[1].site];
    return mf && hc && mf[d] != null && hc[d] != null ? Math.max(0, (mf[d] - hc[d]) / CONFIG.areas.unitRef) : null;
  }

  // Residuals relative to the median of the previous BIAS_DAYS days (at least BIAS_MIN values).
  function debias(rows) {
    return rows.map(function (r, i) {
      var o = {};
      ['ra', 'rb'].forEach(function (k) {
        var prev = [];
        for (var j = Math.max(0, i - BIAS_DAYS); j < i; j++) if (rows[j][k] != null) prev.push(rows[j][k]);
        prev.sort(function (p, q) { return p - q; });
        var b = prev.length >= BIAS_MIN ? prev[prev.length >> 1] : null;
        o[k + 'Bias'] = b; o[k + 'Dev'] = r[k] == null || b == null ? null : r[k] - b;
      });
      return o;
    });
  }

  /*
   * Full table for the page and for the validation: d = { reported, lopStor, dexElev, dexRating, dv: { site: { day: cfs } } }.
   * Rows carry raw residuals (ra, rb), the usual offsets (raBias, rbBias), departures (raDev, rbDev) and the flag.
   */
  function build(days, d) {
    var rep = d.reported ? { t: d.reported.t.map(function (t) { return t - HOUR / 2; }), v: d.reported.v } : null;
    var rows = dailyRows(days, {
      reported: rep, dexo: d.dv[CONFIG.dexo.site] || {},
      dex: { elev: d.dexElev, rating: d.dexRating }, lop: { stor: d.lopStor },
      local: function (day) { var u = unitRunoff(d.dv, day); return u == null ? null : u * CONFIG.areas.betweenToDexo; },
      upstream: function (day) { var mf = d.dv[CONFIG.upstream[0].site], u = unitRunoff(d.dv, day); return !mf || mf[day] == null || u == null ? null : mf[day] + u * CONFIG.areas.ungaugedAboveLop; }
    });
    var dev = debias(rows);
    return rows.map(function (r, i) {
      var o = Object.assign({}, r, dev[i]);
      o.flag = flag({ reported: r.reported, ra: o.raDev, rb: o.rbDev }, THRESHOLD);
      return o;
    });
  }

  return {
    HOUR: HOUR, DAY: DAY, CFS_PER_ACFT_DAY: CFS_PER_ACFT_DAY, CONFIG: CONFIG, THRESHOLD: THRESHOLD, THRESHOLD_TEXT: THRESHOLD_TEXT, NOTES: NOTES,
    unitRunoff: unitRunoff, debias: debias, build: build,
    dayStart: dayStart, dayKey: dayKey, windowMean: windowMean, valueAt: valueAt, levelAt: levelAt, rate: rate, dsCfs: dsCfs,
    dailyRows: dailyRows, stats: stats, quantile: quantile, flag: flag
  };
});
