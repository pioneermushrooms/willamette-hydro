/*
 * What a release change from the gate calculator means below the dam: gage-height change at the gage below
 * (its USGS stage–discharge rating), the ramp limit for that direction (js/ramps.js), how long the change takes
 * at the limit, and whether the new release falls below the minimum flow (js/minflows.js).
 * Browser: window.HYDRO.gateContext. Node: module.exports (check.js).
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./ramps.js') : null, node ? require('./minflows.js') : null);
  if (node) module.exports = api;
  else root.HYDRO.gateContext = api;
})(typeof self !== 'undefined' ? self : this, function (RN, MN) {
  'use strict';
  var HOUR = 3600e3, DAY_T = Date.UTC(2026, 6, 1, 20);   // a summer midday, for "the day rate"
  function R() { return RN || (typeof self !== 'undefined' && self.HYDRO && self.HYDRO.ramps); }
  function M() { return MN || (typeof self !== 'undefined' && self.HYDRO && self.HYDRO.minflows); }

  // Hours to move the release from q0 to q1 within the hourly limits (and the daily ones), from time t.
  // -> { hours, steps } | null (no published limit that way) | { hours: Infinity } (not within maxH).
  function rampTime(code, q0, q1, t, stage, maxH) {
    var rm = R(), dir = q1 > q0 ? 'up' : 'down';
    if (q1 === q0) return { hours: 0, steps: 0 };
    var l0 = rm.limit(code, q0, dir, t, stage);
    if (l0.unrestricted || l0.cfs == null) return null;
    var n = maxH || 96, o = rm.profile(code, q0, q1, t, n, stage, 1e9);
    for (var h = 1; h <= n; h++) {
      if (Math.abs(o[h] - q1) < 0.5) {
        var lim = rm.limit(code, o[h - 1], dir, t + (h - 1) * HOUR, stage).cfs, rem = Math.abs(q1 - o[h - 1]);
        return { hours: h - 1 + (lim > 0 ? Math.min(1, rem / lim) : 1), steps: h };
      }
    }
    return { hours: Infinity, steps: null };
  }

  /*
   * context(code, q0, q1, t, stage) for a change of total release from q0 to q1 (cfs) at time t.
   * stage: js/ramps.js stage() model of the gage below the dam, or null.
   * -> { dq, dir, into, gage: { site, name, h0, h1, dh } | null, limit: { now, night, day, nowCfs, over, dailyText, none, src },
   *      time, min: { cfs, below, src } | null }
   */
  function context(code, q0, q1, t, stage) {
    var rm = R(), r = rm.RULES[code] || {}, dq = q1 - q0, dir = dq >= 0 ? 'up' : 'down', out = { dq: dq, dir: dir };
    if (r.unrestricted) { out.into = r.below; return out; }
    if (r.gage && stage) {
      var h0 = stage.stage(q0), h1 = stage.stage(q1);
      out.gage = { site: r.gage, name: r.gageName ? r.gageName.split(' · ')[0] : r.gage, h0: h0, h1: h1, dh: h1 - h0 };
    } else out.gage = null;
    var lNow = rm.limit(code, q0, dir, t, stage), lN = rm.limit(code, q0, dir, null, stage, { night: true }), lD = rm.limit(code, q0, dir, DAY_T, stage);
    var set = q0 >= r.threshold && r.high ? r.high : r.low || {};
    var daily = dir === 'down' ? [set.downDayFt ? '≤ ' + set.downDayFt + ' ft/24 h' : '', set.downDayFrac ? '≤ ' + Math.round(set.downDayFrac * 100) + '%/24 h' : '']
      : [set.upDayFt ? '≤ ' + set.upDayFt + ' ft/24 h' : ''];
    out.limit = { none: !lNow.band, now: lNow, night: lN, day: lD, nowCfs: lNow.cfs, over: lNow.cfs != null && Math.abs(dq) > lNow.cfs + 0.5,
      dailyText: daily.filter(Boolean).join(', '), src: r.src || '', cite: r.cite || null, url: r.url || null };
    out.time = rampTime(code, q0, q1, t, stage);
    var mf = M() && M().projectMin ? M().projectMin(code, t) : null;
    out.min = mf && mf.cfs > 0 ? { cfs: mf.cfs, below: q1 < mf.cfs, src: mf.src, url: mf.url || mf.srcUrl || null } : null;
    return out;
  }

  // "0.1 ft/hr" | "500 cfs/hr" | "20%/hr" for a js/ramps.js limit() result.
  function rateText(l) {
    if (!l || !l.band) return null;
    return l.unit === 'ft' ? l.value + ' ft/hr' : l.unit === 'frac' ? Math.round(l.value * 100) + '%/hr' : Math.round(l.value).toLocaleString('en-US') + ' cfs/hr';
  }
  // "4 h 12 m" (h >= 1) or "35 m".
  function durText(h) {
    if (h == null) return null;
    if (!isFinite(h)) return '> 4 days';
    var m = Math.round(h * 60);
    return m < 60 ? m + ' m' : Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' m' : '');
  }

  return { context: context, rampTime: rampTime, rateText: rateText, durText: durText };
});
