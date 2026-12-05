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

  // Source links of the ramp rule in force at t (js/ramps.js; the WFOP edition follows the date).
  function linksOf(rm, code, t) { return (rm.linksAt ? rm.linksAt(code, t) : rm.LINKS && rm.LINKS[code]) || null; }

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
      dailyText: daily.filter(Boolean).join(', '), src: r.src || '', cite: r.cite || null, srcLinks: linksOf(rm, code, t) };
    out.time = rampTime(code, q0, q1, t, stage);
    var mf = M() && M().projectMin ? M().projectMin(code, t) : null;
    out.min = mf && mf.cfs > 0 ? { cfs: mf.cfs, below: q1 < mf.cfs, src: mf.src, srcLinks: mf.srcLinks || null } : null;
    return out;
  }

  /*
   * Largest release change allowed in the next hour from q0 in direction dir ('up' | 'down') at time t, and which
   * limit binds. opts: { qFull: full-open capacity (cfs) of the outlet as set, qMin: minimum flow (cfs) }.
   * Hourly limit from js/ramps.js limit() (ft/hr converted through the gauge rating at the current stage; down never
   * more than 50% in an hour); daily caps of the low-flow regime (ft or share per 24 h, assuming no other change in
   * the last 24 h); the minimum flow (down) and full open (up). Peaking dams have no limit of their own (ramps.js
   * treats them as unrestricted: re-regulated below), so only full open / the minimum apply there.
   * -> { q1, dq, bind: 'hour' | 'day-ft' | 'day-frac' | 'min' | 'full' | 'none', limit, into, none, next: { t, rate } | null }
   */
  function maxStep(code, q0, dir, t, stage, opts) {
    var rm = R(), r = rm.RULES[code] || {}, o = opts || {}, up = dir === 'up', cands = [], out = { dir: dir };
    if (r.unrestricted) out.into = r.below;
    var l = r.unrestricted ? null : rm.limit(code, q0, dir, t, stage);
    out.limit = l;
    out.srcLinks = linksOf(rm, code, t);
    if (l && l.cfs != null) cands.push({ q: up ? q0 + l.cfs : q0 - l.cfs, bind: 'hour' });
    else if (!r.unrestricted) out.none = true;
    var set = q0 >= r.threshold && r.high ? r.high : r.low || {};
    if (!r.unrestricted && !(q0 >= r.threshold && r.high)) {
      if (!up && set.downDayFt && stage) cands.push({ q: stage.flow(stage.stage(q0) - set.downDayFt), bind: 'day-ft' });
      if (!up && set.downDayFrac) cands.push({ q: set.downDayFrac * q0, bind: 'day-frac' });
      if (up && set.upDayFt && stage) cands.push({ q: stage.flow(stage.stage(q0) + set.upDayFt), bind: 'day-ft' });
    }
    if (up && o.qFull != null) cands.push({ q: o.qFull, bind: 'full' });
    if (!up) cands.push({ q: o.qMin > 0 ? Math.min(q0, o.qMin) : 0, bind: o.qMin > 0 ? 'min' : 'zero' });
    var best = null;
    cands.forEach(function (c) { if (!isFinite(c.q)) return; if (!best || (up ? c.q < best.q - 0.5 : c.q > best.q + 0.5)) best = c; });
    out.q1 = best ? Math.max(0, best.q) : q0;
    if (up && out.q1 < q0) out.q1 = q0;
    out.dq = out.q1 - q0; out.bind = best ? best.bind : 'none';
    // When the hourly rate changes with the time of day: the next sunrise / sunset, and the rate after it.
    if (l && l.band && !r.unrestricted) {
      var s = rm.sun(t), day = rm.isDay(t), tn = day ? s.set : t < s.rise ? s.rise : rm.sun(t + 864e5).rise;
      var ln = rm.limit(code, q0, dir, tn + 60e3, stage);
      if (ln.band && (ln.value !== l.value || ln.unit !== l.unit)) out.next = { t: tn, limit: ln, day: !day };
    }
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

  return { context: context, rampTime: rampTime, maxStep: maxStep, rateText: rateText, durText: durText };
});
