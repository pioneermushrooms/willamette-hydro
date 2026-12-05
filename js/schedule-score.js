/*
 * Schedule accuracy: tolerance bands, the noon on-track test, and outcome-based daily grades of issued schedules.
 * The schedules are a planning reference (nobody acts on them), so a grade asks "did the pool end up where it
 * should", not "did USACE release what we suggested".
 *
 * Bands (per project, set when a schedule is issued):
 *   flow  max(200 cfs, 15% of the release), on 24-h means — never on instantaneous flows.
 *   pool  max(0.5 ft, one day of the flow band over the pool's surface area), at most 2 ft: a flow difference
 *         inside the flow band can never by itself make a pool miss (up to 2 ft — in a flood 15% of the release
 *         can move a small pool 5–10 ft a day, and a band that wide would grade anything a hit). From the real-data year (data/schedule/fixtures): 0.5 ft at
 *         the large reservoirs, ~0.5 ft Cottage Grove, ~0.65 ft Cougar, ~1 ft Blue River, ~1.2 ft Foster at
 *         3,600 cfs. Typical day-to-day pool changes are 0.1–0.8 ft (median).
 *   Re-regulating pools (Dexter 690–695 ft, Big Cliff 1182–1206 ft): judged on their power-pool band instead
 *   (they swing daily by design).
 *
 * grade(entry, actual) -> one project's grade for one issued day:
 *   outcome   'hit' | 'close' | 'miss' from the actual pool at 24:00 vs the schedule's expected pool, where a pool
 *             that ended closer to the governing target than planned counts as on plan (dev = 0); hit within
 *             the pool band, close within twice it. Re-regulating: hit inside the power pool, close within 1 ft.
 *   agree     the suggested 24-h mean release within the flow band of USACE's actual 24-h mean (reported only;
 *             never a miss by itself).
 *   model     model skill: the pool predicted at 24:00 from USACE's ACTUAL releases and the inflow the schedule
 *             planned with, minus the actual pool (ft) — separates a wrong inflow / model from a different choice.
 *   target    once the window ends: the actual pool at the target date vs a FEASIBLE target (tg / tdev): the governing
 *             target, but when it asks for a fill, no higher than the pool reachable releasing only the minimum with the
 *             inflow that came (tf) — in a dry year the rule curve cannot be reached. Also vs the ceiling (tc / tcdev):
 *             the rule curve, an upper limit in the conservation season, not a goal. Reported apart from the outcome.
 *
 *   temp      water temperature below the dam that day vs its published target (js/temptargets.js; agency band on the
 *             daily mean, ODEQ TMDL on the 7DADM): °C outside the band, hit / close (within 1 °C) / miss. Informational.
 *
 * Browser: window.HYDRO.scheduleScores (load() reads data/schedule/scores.json). Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.scheduleScores = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var AF = 3600 / 43560, DAY_H = 24;
  var POWER_POOL = { DEX: [690, 695], BCL: [1182, 1206] };   // js/data.js powerPool (re-regulating pools)
  var FLOW_MIN = 200, FLOW_FRAC = 0.15, POOL_MIN = 0.5, POOL_MAX = 2, CLOSE_X = 2, POWER_CLOSE = 1;

  function flowBand(q) { return Math.max(FLOW_MIN, FLOW_FRAC * Math.abs(q || 0)); }

  /*
   * Bands for a project. ctx: { area (ac-ft per ft at the pool) | rt (js/drawdown.js rating) + pool, release (cfs) }.
   * -> { flow, pool (ft) | null, kind: 'pool' | 'power', power: [lo, hi] | null }
   */
  function bands(code, ctx) {
    ctx = ctx || {};
    var fb = flowBand(ctx.release), pp = POWER_POOL[code];
    if (pp) return { flow: Math.round(fb), pool: null, kind: 'power', power: pp };
    var area = ctx.area;
    if (area == null && ctx.rt && ctx.pool != null) {
      try { area = ctx.rt.stor(ctx.pool + 0.5) - ctx.rt.stor(ctx.pool - 0.5); } catch (e) { area = null; }
    }
    var ft = area > 0 ? fb * DAY_H * AF / area : POOL_MIN;
    return { flow: Math.round(fb), pool: Math.round(Math.min(POOL_MAX, Math.max(POOL_MIN, ft)) * 100) / 100, kind: 'pool', power: null };
  }

  // Noon check: on track when the pool is inside its band (power pool for re-regulating pools). Flow is reported.
  function onTrack(band, expectE, pool) {
    if (pool == null) return null;
    if (band && band.kind === 'power') return pool >= band.power[0] && pool <= band.power[1];
    var b = band && band.pool != null ? band.pool : POOL_MIN;
    return expectE != null && Math.abs(pool - expectE) <= b;
  }

  function level(dev, band) { return dev <= band ? 'hit' : dev <= CLOSE_X * band ? 'close' : 'miss'; }

  /*
   * entry: { code, band, expectE (pool expected at 24:00), target, sugMean (suggested 24-h mean release),
   *          predE (pool predicted at 24:00 from the actual releases; optional), feasT (feasible target, ft; optional,
   *          default target), ceil (rule curve at the target date; optional) }
   * actual: { pool (at 24:00), outMean (actual 24-h mean release), poolT1 (actual pool at the target date; optional) }
   * -> { g: outcome, dev, err, agree, dq, model, tg, tdev } (ft / cfs, rounded)
   */
  function grade(entry, actual) {
    var b = entry.band || bands(entry.code, {}), out = { g: null };
    if (actual.pool == null) return out;
    if (b.kind === 'power') {
      var lo = b.power[0], hi = b.power[1], d = actual.pool < lo ? lo - actual.pool : actual.pool > hi ? actual.pool - hi : 0;
      out.g = d === 0 ? 'hit' : d <= POWER_CLOSE ? 'close' : 'miss'; out.dev = r2(d);
    } else if (entry.expectE != null) {
      var e = entry.expectE, t = entry.target, dev = Math.abs(actual.pool - e);
      // Ended closer to the governing target than planned: on plan, whatever the release was.
      if (t != null && Math.abs(actual.pool - t) <= Math.abs(e - t)) dev = 0;
      out.g = level(dev, b.pool); out.dev = r2(dev);
    }
    out.err = entry.expectE != null ? r2(actual.pool - entry.expectE) : null;
    if (entry.sugMean != null && actual.outMean != null) {
      out.dq = Math.round(entry.sugMean - actual.outMean);
      out.agree = Math.abs(out.dq) <= flowBand(Math.max(entry.sugMean, actual.outMean));
    }
    if (entry.predE != null) out.model = r2(entry.predE - actual.pool);
    if (actual.poolT1 != null && entry.target != null && b.kind === 'pool') {
      var ft = entry.feasT != null ? entry.feasT : entry.target;
      out.tdev = r2(Math.abs(actual.poolT1 - ft)); out.tg = level(out.tdev, b.pool);
      if (entry.feasT != null) out.tf = r2(entry.feasT);
      if (entry.ceil != null) { out.tcdev = r2(actual.poolT1 - entry.ceil); out.tc = level(Math.abs(out.tcdev), b.pool); }
    }
    return out;
  }
  function r2(x) { return x == null || !isFinite(x) ? null : Math.round(x * 100) / 100; }

  /*
   * Water temperature below a dam on one day (informational; the release engine does not use it). target: from
   * js/temptargets.js get() — { kind: 'agency' (daily-mean band lo–hi) | 'tmdl' (7DADM ≤ hi) | 'none' | …, lo, hi,
   * metric }; value: the metric's value that day (°C: daily mean or 7DADM). -> { k, v, d, g } or null: k = target
   * kind ('agency': daily mean vs the band; 'tmdl': 7DADM vs the maximum — the limits themselves are in
   * js/temptargets.js get() for that day); v = the metric's value (°C); d = °C outside the band (+ over the maximum,
   * − under the minimum, 0 inside); g = hit inside, close within 1 °C, miss beyond. null without a target or value.
   */
  var TEMP_CLOSE = 1;
  function gradeTemp(target, value) {
    if (!target || (target.kind !== 'agency' && target.kind !== 'tmdl') || value == null || !isFinite(value)) return null;
    var d = target.hi != null && value > target.hi ? value - target.hi : target.lo != null && value < target.lo ? value - target.lo : 0;
    return { k: target.kind, v: Math.round(value * 10) / 10, d: Math.round(d * 10) / 10, g: d === 0 ? 'hit' : Math.abs(d) <= TEMP_CLOSE ? 'close' : 'miss' };
  }

  /*
   * The 2024–25 TMDL surrogate for one day (js/temptargets.js surrogate(): the release 7DADM vs the inflow 7DADM plus
   * the dam's allowance). -> { k: 'surrogate', v (release 7DADM), i (inflow 7DADM + allowance), d (°C over, ≥ 0),
   * g: hit (not over) | close (within 1 °C) | miss } or null (outside the season, or a 7DADM missing).
   */
  function gradeSurrogate(r) {
    if (!r || r.season === false || r.release == null || r.inflow == null) return null;
    var d = Math.max(0, r.excess);
    return { k: 'surrogate', v: Math.round(r.release * 10) / 10, i: Math.round((r.inflow + (r.hua || 0)) * 10) / 10, d: Math.round(d * 10) / 10, g: d <= 0 ? 'hit' : d <= TEMP_CLOSE ? 'close' : 'miss' };
  }

  /*
   * River points: our projection vs what happened. pt: { id, projected, minimum }, actual daily mean flow.
   * -> { met (actual >= minimum), predMet (projected >= minimum), right (prediction of met/not met correct), err (%) }
   */
  function gradePoint(pt, actual) {
    if (actual == null) return null;
    var o = { act: Math.round(actual), proj: pt.projected == null ? null : Math.round(pt.projected) };
    if (pt.minimum != null) { o.min = pt.minimum; o.met = actual >= pt.minimum; if (pt.projected != null) { o.predMet = pt.projected >= pt.minimum; o.right = o.predMet === o.met; } }
    if (pt.projected != null && actual > 0) o.err = Math.round(100 * (pt.projected - actual) / actual);
    return o;
  }

  /*
   * Rolling summaries over the last n days (by date string) of days [{ date, projects: { CODE: grade }, points }].
   * -> { CODE: { n, hit, close, miss (shares), poolErr (median |err| ft), agree (share), model (median |model| ft),
   *              tn, thit (target-date hits vs the feasible target), chit (vs the rule-curve ceiling) }, points: { id: { n, met, right } } }
   */
  function summarize(days, n) {
    var list = days.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(-n), out = { days: list.length, from: list.length ? list[0].date : null, to: list.length ? list[list.length - 1].date : null, projects: {}, points: {} };
    var med = function (a) { if (!a.length) return null; a.sort(function (x, y) { return x - y; }); return r2(a[Math.floor(a.length / 2)]); };
    var acc = {}, pts = {}, tmp = {};
    list.forEach(function (d) {
      Object.keys(d.projects || {}).forEach(function (c) {
        var g = d.projects[c], a = acc[c] || (acc[c] = { n: 0, hit: 0, close: 0, miss: 0, err: [], ag: 0, agn: 0, model: [], tn: 0, thit: 0, cn: 0, chit: 0 });
        if (!g || !g.g) return;
        a.n++; a[g.g]++;
        if (g.err != null) a.err.push(Math.abs(g.err));
        if (g.agree != null) { a.agn++; if (g.agree) a.ag++; }
        if (g.model != null) a.model.push(Math.abs(g.model));
        if (g.tg) { a.tn++; if (g.tg === 'hit') a.thit++; }
        if (g.tc) { a.cn++; if (g.tc === 'hit') a.chit++; }
      });
      Object.keys(d.temp || {}).forEach(function (c) {
        var g = d.temp[c], a = tmp[c] || (tmp[c] = { n: 0, hit: 0, close: 0, miss: 0, warm: 0, cold: 0, over: [], k: g && g.k });
        if (!g || !g.g) return;
        a.n++; a[g.g]++; if (g.d !== 0) a.over.push(Math.abs(g.d)); if (g.d > 0) a.warm++; if (g.d < 0) a.cold++;
      });
      Object.keys(d.points || {}).forEach(function (id) {
        var p = d.points[id], a = pts[id] || (pts[id] = { n: 0, met: 0, rn: 0, right: 0 });
        if (!p || p.met == null) return;
        a.n++; if (p.met) a.met++;
        if (p.right != null) { a.rn++; if (p.right) a.right++; }
      });
    });
    var sh = function (x, y) { return y ? Math.round(1000 * x / y) / 1000 : null; };
    Object.keys(acc).forEach(function (c) {
      var a = acc[c];
      out.projects[c] = { n: a.n, hit: sh(a.hit, a.n), close: sh(a.close, a.n), miss: sh(a.miss, a.n), poolErr: med(a.err), agree: sh(a.ag, a.agn), model: med(a.model), tn: a.tn, thit: sh(a.thit, a.tn), chit: sh(a.chit, a.cn) };
    });
    Object.keys(pts).forEach(function (id) { var a = pts[id]; out.points[id] = { n: a.n, met: sh(a.met, a.n), right: sh(a.right, a.rn) }; });
    // Temperature: shares of days inside / within 1 °C / beyond, warmer than the maximum / colder than the minimum, and
    // the median °C outside the band on the days outside.
    out.temp = {};
    Object.keys(tmp).forEach(function (c) { var a = tmp[c]; out.temp[c] = { n: a.n, hit: sh(a.hit, a.n), close: sh(a.close, a.n), miss: sh(a.miss, a.n), warm: sh(a.warm, a.n), cold: sh(a.cold, a.n), outC: med(a.over), kind: a.k }; });
    return out;
  }

  var cache = null;
  // Browser: the scores file (data/schedule/scores.json), fetched once. -> Promise<doc>
  function load(force) {
    if (cache && !force) return cache;
    var url = 'data/schedule/scores.json?t=' + Math.floor(Date.now() / 600000);
    cache = fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('scores ' + r.status); return r.json(); });
    cache.catch(function () { cache = null; });
    return cache;
  }

  return { POWER_POOL: POWER_POOL, FLOW_MIN: FLOW_MIN, FLOW_FRAC: FLOW_FRAC, POOL_MIN: POOL_MIN, POOL_MAX: POOL_MAX, flowBand: flowBand, bands: bands, onTrack: onTrack,
    grade: grade, gradePoint: gradePoint, gradeTemp: gradeTemp, gradeSurrogate: gradeSurrogate, TEMP_CLOSE: TEMP_CLOSE, summarize: summarize, load: load };
});
