/*
 * Operability of a release schedule: could dam operators actually carry it out? Grades an hourly release series
 * (USACE's record or the engine's plan) the same way, and holds the constants the engine's operable mode enforces
 * (js/schedule-engine.js operableProfile).
 *
 *   score(code, t[], q[], opts) -> { hours, days, events, eventsPerDay, reversals, reversalsPer30d, offHours, offHoursShare,
 *                                    medianHoldH, shortHolds, rampHours, rampBreaches, rampBreachShare, offStep, maxQ }
 *     events:      release changes — maximal runs of hours whose change from the hour before is ≥ max(50 cfs, 5 %)
 *                  (after a 3-h running median, which removes gage noise);
 *     reversals:   an event in the opposite direction within REVERSAL_H of the previous one (flip-flop);
 *     offHours:    events that start outside PRACTICAL_H (local, Pacific);
 *     holds:       hours between the end of one event and the start of the next; shortHolds < MIN_HOLD_H;
 *     ramps:       hours whose change exceeds 1.1 × the published hourly limit + 10 cfs (js/ramps.js; cfs limits only:
 *                  ft/hr limits need the gage rating, opts.stage);
 *     offStep:     held levels (between events) that are not a multiple of the step size for their flow (plans only:
 *                  opts.measured — a gaged record is never a round number);
 *     overCap:     hours above CAPACITY.
 *
 * Constants (assumptions, documented in docs/reports): changes are planned at DECIDE_H (08:00, 16:00 Pacific); a new
 * level is held at least MIN_HOLD_H; no reversal within REVERSAL_H (except dam-safety / flood actions); releases no higher than CAPACITY;
 * levels in steps of STEP(q) — 50 cfs under 1,000 cfs, 100 under 5,000, 250 above (gate / unit settings).
 */
(function (root, factory) {
  var api = factory(typeof require === 'function' && typeof module === 'object' ? require('./ramps.js') : (root.HYDRO && root.HYDRO.ramps));
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HYDRO = root.HYDRO || {};
  root.HYDRO.operability = api;
})(typeof self !== 'undefined' ? self : this, function (RA) {
  'use strict';

  var HOUR = 3600e3;
  var DECIDE_H = [8, 16], PRACTICAL_H = [6, 20], MIN_HOLD_H = 8, REVERSAL_H = 24, FLIP_BIG = Infinity;
  // Demonstrated release capacity (cfs): the highest 6-h mean release in the 2015–2026 record (scorecard inputs; most in
  // the April 2019 flood). A conservative stand-in for outlet capacity (powerhouse + regulating outlets + spillway at
  // the head), which the repository does not hold per dam; the true capacity at a full pool is higher.
  var CAPACITY = { HCR: 10127, LOP: 14117, DEX: 14908, FAL: 5729, COT: 2925, DOR: 8098, CGR: 5109, BLU: 3786, FRN: 4465, GPR: 12990, FOS: 21745, DET: 9880, BCL: 11190 };
  function STEP(q) { return q < 1000 ? 50 : q < 5000 ? 100 : 250; }
  function quantize(q) { var s = STEP(q); return Math.round(q / s) * s; }
  function localHour(t) { return new Date(t - 8 * HOUR).getUTCHours(); }   // Pacific standard time
  function big(a, b) { return Math.abs(a - b) >= Math.max(50, 0.05 * Math.max(a, b)); }

  function median3(q) {
    return q.map(function (v, i) {
      var w = [q[i - 1], v, q[i + 1]].filter(function (x) { return x != null && isFinite(x); });
      if (!w.length) return null;
      w.sort(function (a, b) { return a - b; });
      return w[Math.floor(w.length / 2)];
    });
  }

  function score(code, t, q, opts) {
    opts = opts || {};
    var s = opts.raw ? q.slice() : median3(q), n = s.length, ev = [], cur = null;
    for (var i = 1; i < n; i++) {
      if (s[i] == null || s[i - 1] == null) { cur = null; continue; }
      var ch = big(s[i], s[i - 1]) || (cur && Math.abs(s[i] - s[i - 1]) >= 10 && Math.sign(s[i] - s[i - 1]) === cur.dir);
      if (ch) {
        var dir = Math.sign(s[i] - s[i - 1]);
        if (cur && cur.dir === dir && cur.end === i - 1) cur.end = i;
        else { cur = { start: i, end: i, dir: dir, from: s[i - 1] }; ev.push(cur); }
        cur.to = s[i];
      } else cur = null;
    }
    var rev = 0, off = 0, holds = [], offStep = 0;
    ev.forEach(function (e, k) {
      var h = localHour(t[e.start]);
      if (h < PRACTICAL_H[0] || h >= PRACTICAL_H[1]) off++;
      if (k) {
        var p = ev[k - 1], gap = (t[e.start] - t[p.end]) / HOUR;
        holds.push(gap);
        if (e.dir !== p.dir && gap < REVERSAL_H) rev++;
        var lvl = s[e.start - 1];
        if (lvl != null && Math.abs(lvl - quantize(lvl)) > 1) offStep++;
      }
    });
    // Ramp rates (published hourly limits, cfs units).
    var rh = 0, rb = 0;
    if (RA && RA.limit) {
      for (var j = 1; j < n; j++) {
        if (q[j] == null || q[j - 1] == null) continue;
        var d = q[j] - q[j - 1];
        if (Math.abs(d) < 10) continue;
        var L = RA.limit(code, q[j - 1], d > 0 ? 'up' : 'down', t[j], opts.stage || null);
        if (L.unrestricted || L.cfs == null) continue;
        rh++;
        if (Math.abs(d) > 1.1 * L.cfs + 10) rb++;
      }
    }
    holds.sort(function (a, b) { return a - b; });
    var days = n / 24, valid = q.filter(function (x) { return x != null; });
    return {
      hours: n, days: Math.round(days * 10) / 10, events: ev.length, eventsPerDay: days ? ev.length / days : null,
      reversals: rev, reversalsPer30d: days ? rev / days * 30 : null, offHours: off, offHoursShare: ev.length ? off / ev.length : null,
      medianHoldH: holds.length ? holds[Math.floor(holds.length / 2)] : null, shortHolds: holds.filter(function (x) { return x < MIN_HOLD_H; }).length,
      shortHoldShare: holds.length ? holds.filter(function (x) { return x < MIN_HOLD_H; }).length / holds.length : null,
      rampHours: rh, rampBreaches: rb, rampBreachShare: rh ? rb / rh : null, offStep: opts.measured ? null : offStep, offStepShare: opts.measured ? null : ev.length > 1 ? offStep / (ev.length - 1) : null,
      maxQ: valid.length ? Math.max.apply(null, valid) : null, overCap: CAPACITY[code] ? q.filter(function (x) { return x != null && x > CAPACITY[code] * 1.001; }).length : null
    };
  }

  // Sum several scores (e.g. one per year) into one.
  function combine(list) {
    var o = { hours: 0, events: 0, reversals: 0, offHours: 0, shortHolds: 0, holdsN: 0, rampHours: 0, rampBreaches: 0, offStep: 0, offStepN: 0, maxQ: 0, overCap: 0, holdMedians: [] };
    list.forEach(function (s) {
      if (!s) return;
      o.hours += s.hours; o.events += s.events; o.reversals += s.reversals; o.offHours += s.offHours; o.shortHolds += s.shortHolds;
      o.holdsN += Math.max(0, s.events - 1); o.rampHours += s.rampHours; o.rampBreaches += s.rampBreaches; if (s.offStep != null) { o.offStep += s.offStep; o.offStepN += Math.max(0, s.events - 1); } o.maxQ = Math.max(o.maxQ, s.maxQ || 0); o.overCap += s.overCap || 0;
      if (s.medianHoldH != null) o.holdMedians.push(s.medianHoldH);
    });
    var days = o.hours / 24;
    o.holdMedians.sort(function (a, b) { return a - b; });
    return { days: Math.round(days), eventsPerDay: days ? o.events / days : null, reversalsPer30d: days ? o.reversals / days * 30 : null,
      offHoursShare: o.events ? o.offHours / o.events : null, shortHoldShare: o.holdsN ? o.shortHolds / o.holdsN : null,
      medianHoldH: o.holdMedians.length ? o.holdMedians[Math.floor(o.holdMedians.length / 2)] : null,
      rampBreachShare: o.rampHours ? o.rampBreaches / o.rampHours : null, rampBreaches: o.rampBreaches, offStepShare: o.offStepN ? o.offStep / o.offStepN : null, maxQ: o.maxQ, overCapHours: o.overCap };
  }

  return { CAPACITY: CAPACITY, DECIDE_H: DECIDE_H, PRACTICAL_H: PRACTICAL_H, MIN_HOLD_H: MIN_HOLD_H, REVERSAL_H: REVERSAL_H, FLIP_BIG: FLIP_BIG, STEP: STEP, quantize: quantize, localHour: localHour, score: score, combine: combine };
});
