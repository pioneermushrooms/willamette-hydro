/*
 * Automatic Schedule engine (pure; no DOM, no fetching). The same code runs in the browser (Schedule tab),
 * in the daily job (scripts/schedule.js, 00:00 issue / 12:00 check) and in the backtest.
 * PLANNING AID — not an operating schedule.
 *
 * build(inp) -> schedule. inp:
 *   t0 (ms, whole hour), hours (planning window, e.g. 168), mode ('limit' | 'rule'),
 *   ramps ('rules' (default): each project's published ramping limits, js/ramps.js | 'flat': `ramp` for all),
 *   ramp (cfs/hr: the flat rate, and the rate where no limit is published),
 *   tier ('low' | 'mid' | 'high': NWRFC water-supply forecast class for the mainstem thresholds),
 *   projects: { CODE: { name, rating: { xs, ys } (elev ft -> storage ac-ft), pool: { v, t }, Q0 (cfs),
 *               inflowMean (cfs, last 24 h), fc: { t, v } | null (NWRFC inflow forecast), fcRain: { t, v, src } | null
 *               (js/poolfc.js inflowSeries; takes precedence over fc),
 *               ruleNow, ruleEnd, pubEnd, pubLabel (ft / text), hist: { p10, p50, p90, min, max } | null,
 *               gage: { xs, ys } | null (USGS stage–discharge rating of the gage below the dam, for ramp limits
 *               given in ft/hr) } },
 *   gauges:   { id: { name, now (cfs), action (cfs, NWS action flow) | null, hist | null } }
 *
 * Per project: target = rule curve at the end of the window, or the lower of it and the published
 * IRRM / injunction target (mode 'limit'); minimum release = the published minimum (js/minflows.js:
 * NMFS 2024 BiOp tributary thresholds and project operating minimums), else the lowest release on record
 * for the date; maximum release = the WFOP 2026 seasonal maximum where there is one (Foster, Cougar), dropped when
 * the pool would otherwise end above its target; release = js/drawdown.js plan() (ramp-limited) so the pool reaches the target. Ramping: the
 * published limits below each dam (js/ramps.js: WFOP tables in force on the date — 2026 from 23 Feb 2026, else 2025; SEIS / 2008 BiOp 0.1 ft/hr night, 0.2 ft/hr
 * day); the plan uses the night rate (time-invariant), hourly re-ramps (dead band, basin changes) use the rate
 * for the hour and the daily limits. A peaking dam above a re-regulating one (Lookout Point, Green Peter,
 * Detroit) has no limit of its own; basin changes passed through the re-regulating dam follow its limits.
 * Basin: river control points (Jasper, Goshen, Vida, Coburg, Harrisburg, Albany, Salem) are projected as
 * their current flow plus the release changes above them (no travel time). Where Albany or Salem would fall
 * below its BiOp mainstem minimum plus an 8% margin (daily means and estimated travel times), releases are raised at the projects above it with the most storage to
 * spare; where a point would exceed its NWS action flow, releases are cut where they can be (not below a
 * project's minimum). Albany first, then Salem.
 * Output schedule: whole hours, the first 24 h as a table of (project, from, to, outflow).
 *
 * Browser: window.HYDRO.scheduleEngine. Node: module.exports.
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./drawdown.js') : root.HYDRO.drawdown, node ? require('./minflows.js') : root.HYDRO.minflows, node ? require('./schedule-core.js') : root.HYDRO.scheduleCore,
    node ? require('./ramps.js') : root.HYDRO.ramps || null, node ? require('./schedule-score.js') : root.HYDRO.scheduleScores || null,
    node ? require('./routing.js') : root.HYDRO.routing || null, node ? require('./operability.js') : root.HYDRO.operability || null);
  if (node) module.exports = api;
  else root.HYDRO.scheduleEngine = api;
})(typeof self !== 'undefined' ? self : this, function (D, MF, C, RA, SS, RO, OP) {
  'use strict';

  var HOUR = 3600 * 1000, AF = 3600 / 43560;   // ac-ft per cfs-hour
  // Upstream before downstream (a re-regulating project's inflow is its upstream project's schedule).
  var ORDER = ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'GPR', 'FOS', 'DET', 'BCL'];
  var NAMES = { HCR: 'Hills Creek', LOP: 'Lookout Point', DEX: 'Dexter', FAL: 'Fall Creek', COT: 'Cottage Grove', DOR: 'Dorena', CGR: 'Cougar', BLU: 'Blue River', FRN: 'Fern Ridge', GPR: 'Green Peter',
    FOS: 'Foster', DET: 'Detroit', BCL: 'Big Cliff' };
  // Downstream project -> the storage project releasing into it. A river need is met by changing the upstream
  // release, which passes through the downstream dam hour by hour; the downstream minimum (BiOp level set by the
  // upstream reservoir's storage) is the upstream project's floor less the local inflow between them.
  var FEEDS = { DEX: 'LOP', BCL: 'DET', FOS: 'GPR' };
  // Where a dam's water enters the routing network (js/routing.js RELEASE has the gauged ones): Fern Ridge via Long Tom at Monroe.
  var ROUTE_FROM = { FRN: '14170000' };
  // Mainstem priority (inp.mainstemPriority: name or a number): the most pool harm (pool bands per cfs at the window's
  // end, plus ft below the 1-Nov target beyond the fall-drawdown water) accepted per cfs of Salem / Albany raise.
  // Projects kept out of mainstem supply in season below their governing target (owner, 2026-12-11: Lookout Point's
  // summer recreation and power).
  var PROTECT = { LOP: { from: 5, to: 9, why: 'recreation and power season' } };
  var PRIORITY_LAMBDA = { pools: Infinity, low: 0.02, standard: 0.03, balanced: 0.05, high: Infinity };   // standard: the default (owner, 2026-12-11)
  // Storage at an elevation, clamped to the table.
  function stAt(rt, e) { return rt.stor(Math.max(rt.elev(rt.storMin), Math.min(rt.elev(rt.storMax), e))); }
  var MAIN_MARGIN = 0.08;   // Salem / Albany: plan 8% above the mainstem minimum
  var FEEDS_INTO = { LOP: 'DEX', DET: 'BCL', GPR: 'FOS' };
  // Flood control at the control points (POINTS with an NWS id): in a storm the dams together keep each point below its
  // NWS action flow (inp.gauges[id].action), counting the uncontrolled flow there (now, less the dams' releases,
  // following the inflow forecast's rise or recession) and each dam's travel time (lag). Where the river has room the
  // plan releases as it would; while a peak passes it holds back; on the recession it releases again. Never at the
  // cost of dam safety: a pool that would rise above full pool (p.fullPool, top of conservation; FULL lists them) keeps
  // its uncapped plan.
  var REFILL_AHEAD_D = 21;
  var DD_URGENT_H = 48;
  var DD_RIVER_FRAC = 0.6;
  var LOOKAHEAD_FT = 1;   // ...and only for an overtop of more than this (a smaller one fits in the surcharge space)
  var LOOKAHEAD_H = 48;
  var LOOKAHEAD_AT = { FOS: true };   // where the look-ahead is on by default (inp.lookAhead true: everywhere; false: nowhere)   // dam-safety look-ahead acts only on an overtop forecast within this many hours (further out the
                         // inflow forecast is too uncertain to release into the river for it; the surcharge rule still acts)   // deep drawdown: back to target within this many hours (planProject)
  var SURCHARGE_FT = 0.5;   // above full pool by more than this: back to full pool within a day (dam safety)
  var STORM_MARGIN = { FOS: { ft: 5, cfs: 6000 } };   // see planProject (storm margin)
  var TOP_MARGIN = { FOS: 1 };
  var FLOOD_BUFFER = { FOS: 5 };   // ft under full pool a flood cap may not fill into (forecast error at a small, flashy pool)
  var FLOOD_MARGIN = 0.9;   // releases fill the river to 90 % of the action flow, a margin for forecast and timing errors
  var FULL = { HCR: 1541, LOP: 926, FAL: 830, COT: 790, DOR: 832, CGR: 1690, BLU: 1350, FRN: 373.5, GPR: 1010, DET: 1563.5, FOS: 637 };
  // River control points: USGS site, NWS gauge, projects above (the most downstream release on each river).
  // Long Tom (FRN) joins above Albany; the Santiam (Big Cliff, Foster) joins between Albany and Salem.
  // lag: approximate travel time (hours) from each project's release to the point, from river distance at
  // roughly 3 mph — an estimate, used so a point is judged against the release that reaches it now.
  var POINTS = [
    { id: 'jasper', name: 'Middle Fork at Jasper', site: '14152000', lid: 'JASO3', codes: ['DEX', 'FAL'], lag: { DEX: 3, FAL: 4 } },
    { id: 'goshen', name: 'Coast Fork near Goshen', site: '14157500', lid: 'GOSO3', codes: ['COT', 'DOR'], lag: { COT: 6, DOR: 7 } },
    { id: 'vida', name: 'McKenzie near Vida', site: '14162500', lid: 'VIDO3', codes: ['CGR', 'BLU'], lag: { CGR: 4, BLU: 2 } },
    { id: 'coburg', name: 'McKenzie near Coburg', site: '14165500', lid: null, codes: ['CGR', 'BLU'], lag: { CGR: 10, BLU: 8 } },
    { id: 'harrisburg', name: 'Willamette at Harrisburg', site: '14166000', lid: 'HARO3', codes: ['DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU'], lag: { DEX: 14, FAL: 15, COT: 14, DOR: 15, CGR: 16, BLU: 14 } },
    { id: 'albany', name: 'Willamette at Albany', site: '14174000', lid: 'ALBO3', codes: ['DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'], lag: { DEX: 30, FAL: 31, COT: 30, DOR: 31, CGR: 32, BLU: 30, FRN: 18 }, min: 'albany' },
    { id: 'mehama', name: 'North Santiam at Mehama', site: '14183000', lid: 'MEHO3', codes: ['BCL'], lag: { BCL: 5 } },
    { id: 'jefferson', name: 'Santiam at Jefferson', site: '14189000', lid: 'JFFO3', codes: ['BCL', 'FOS'], lag: { BCL: 14, FOS: 14 } },
    { id: 'salem', name: 'Willamette at Salem', site: '14191000', lid: 'SLMO3', codes: ['DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'BCL', 'FOS'], lag: { DEX: 40, FAL: 41, COT: 40, DOR: 41, CGR: 42, BLU: 40, FRN: 28, BCL: 20, FOS: 20 }, min: 'salem' }
  ];

  // BiOp high/low level for a project: storage at or above 90% of the rule-curve storage, judged at the storage
  // reservoir (the upstream one for Dexter, Big Cliff, Foster). null if unknown.
  function highLevel(code, projects) {
    var q = projects[FEEDS[code]] || projects[code];
    if (!q || !q.rating || !q.pool || q.ruleNow == null) return null;
    try { var rt = D.makeRating(q.rating.xs, q.rating.ys); return rt.stor(q.pool.v) >= 0.9 * rt.stor(q.ruleNow); } catch (e) { return null; }
  }

  // Hours from t to the end of the conservation (dry) season, 1 Nov; 0 from 1 Nov to 31 Jan (flood season).
  function seasonHours(t) {
    var d = new Date(t), y = d.getUTCFullYear(), m = d.getUTCMonth();
    if (m >= 10 || m === 0) return 0;
    return Math.max(0, (Date.UTC(y, 10, 1) - t) / 3600e3);
  }
  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
  function signed0(n) { return (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n)); }

  // Hourly simulation: S[h+1] = S[h] + (I[h] - O[h]) * AF. -> { E: [...], S: [...] } (n + 1 values)
  function simulate(rt, S0, inflow, out) {
    var S = [S0], E = [];
    for (var h = 0; h < out.length; h++) {
      if (h > 0) S.push(S[h - 1] + ((inflow[h - 1] || 0) - out[h - 1]) * AF);
      var s = Math.max(rt.storMin, Math.min(rt.storMax, S[h]));
      E.push(rt.elev(s));
    }
    return { E: E, S: S };
  }

  // Storage at the last hour of simulate() without the elevation lookups (same unclamped water balance).
  function endStorage(S0, inflow, out) {
    var S = S0;
    for (var h = 0; h < out.length - 1; h++) S += ((inflow[h] || 0) - out[h]) * AF;
    return S;
  }

  // Step from a to b at most `ramp` per hour, then hold: hourly profile of n + 1 values.
  function rampTo(a, b, ramp, n) {
    var o = [], q = a;
    for (var h = 0; h <= n; h++) { o.push(q); q = q < b ? Math.min(b, q + ramp) : Math.max(b, q - ramp); }
    return o;
  }

  // Mean of a release record over [a, b): hourly samples of the step series (null if it does not cover it).
  function meanRelease(oh, a, b) {
    if (!oh || !oh.t || !oh.t.length || oh.t[0] > a) return null;
    var sum = 0, k = 0, i = 0, v = null;
    for (var t = a; t < b; t += HOUR) {
      while (i < oh.t.length && oh.t[i] <= t) { v = oh.v[i]; i++; }
      if (v != null) { sum += v; k++; }
    }
    return k ? sum / k : null;
  }

  // Local inflow between an upstream project and the re-regulating dam below it: the downstream dam's mean
  // inflow over the last 24 h less the upstream release over the same 24 h (from its release record; its
  // current release only when there is no record). Matching the periods matters: after a release change the
  // current release is not what arrived over the past day.
  function localInflow(down, up, t0) {
    var upMean = up ? meanRelease(up.outHist, t0 - 24 * HOUR, t0) : null;
    if (upMean == null) upMean = up && up.Q0 != null ? up.Q0 : 0;
    return Math.max(0, (down.inflowMean || 0) - upMean);
  }

  // Release (cfs, over the planning window) a downstream pool needs on top of its own minimum to reach its
  // target: (target storage − storage) spread over the window; 0 when at or above target, when this project
  // is at or below its conservation-pool bottom, or when the downstream pool cannot be read.
  function downstreamFill(dx, inp, Sup, upBottom, dc) {
    if (!dx || !dx.rating || !dx.rating.xs || !dx.pool) return 0;
    if (upBottom != null && Sup <= upBottom) return 0;
    var tg = C.governing(dc, inp.t0 + inp.hours * HOUR, dx.ruleEnd, dx.pubEnd, inp.mode, dx.pool.v);
    if (!tg) return 0;
    try {
      var rt = D.makeRating(dx.rating.xs, dx.rating.ys), dS = rt.stor(tg.v) - rt.stor(dx.pool.v);
      return dS > 0 ? dS / (inp.hours * AF) : 0;
    } catch (e) { return 0; }
  }

  function planProject(code, p, inp, done) {
    var n = inp.hours, t0 = inp.t0, t1 = t0 + n * HOUR, row = { code: code, name: p.name || NAMES[code], reasons: p.dataNote ? [p.dataNote] : [] };
    if (!p.rating || !p.rating.xs || !p.pool || p.Q0 == null) { row.error = !p.rating ? 'No elevation–storage table.' : 'No current pool or outflow reading.'; return row; }
    var rt = D.makeRating(p.rating.xs, p.rating.ys);
    row.rt = rt; row.pool = p.pool.v; row.poolT = p.pool.t; row.Q0 = p.Q0; row.outHist = p.outHist || null;
    // Ramping: the published limits (js/ramps.js) or one flat rate.
    // A peaking dam above a re-regulating one has no limit of its own, but its daily schedule is planned at the
    // re-regulating dam's limits (what can reach the river; the re-regulating pool only smooths within the day).
    var rules = inp.ramps !== 'flat' && RA && RA.RULES[code] ? RA.RULES[code] : null;
    var rc = rules && rules.unrestricted && rules.below && RA.RULES[rules.below] ? rules.below : code, rp = inp.projects[rc] || {};
    var stage = rules && rp.gage ? RA.stage(rp.gage) : null;
    row.rampRule = rules; row.stage = stage; row.rampCode = rc;
    row.rampFn = rules ? function (a, b, n) { return RA.profile(rc, a, b, t0, n, stage, inp.ramp); } : function (a, b, n) { return rampTo(a, b, inp.ramp, n); };
    row.rm = rules ? RA.model(rc, stage, inp.ramp, null, t0) : null;
    row.ramp = rules ? RA.describe(code, p.Q0, stage, t0) : { text: fmt(inp.ramp) + ' cfs/hr up and down (flat)', src: null };
    if (rules && rc !== code) row.ramp.text += '; planned at ' + (inp.projects[rc] && inp.projects[rc].name || NAMES[rc]) + '’s limits';
    if (rules && RA.RULES[rc].gage && !stage) row.ramp.text += ' (no gage rating: ft/hr limits not applied)';
    // Release at a past time (from the release record), for travel-time-aware river projections.
    var oh = p.outHist;
    row.relAt = oh && oh.t && oh.t.length ? function (t) {
      if (t >= oh.t[oh.t.length - 1]) return oh.v[oh.v.length - 1];
      var v = null; for (var i = oh.t.length - 1; i >= 0; i--) if (oh.t[i] <= t) { v = oh.v[i]; break; }
      return v;
    } : null;
    // Governing target (js/schedule-core.js governing): lower of rule curve and published target; Dexter / Big Cliff
    // hold inside their power pool; Cougar's summer refill only to the temperature tower's level (WFOP).
    // Deep-drawdown season without a published target in force: hold the pool (an assumption, labelled).
    // Only where a deep-drawdown program is in force (a published injunction / IRRM target version for the date):
    // before it (e.g. 2015–2022 at Green Peter) a low pool is a drought or other operation, and refill applies.
    var hold = inp.mode !== 'rule' && C.drawdownHold && p.drawdownProgram ? C.drawdownHold(code, t1, p.ruleEnd, p.pubEnd, p.pool.v, p.poolLow) : null;
    // Refill season: where the rule curve keeps rising after the window (p.ruleAhead, its value REFILL_AHEAD_D days
    // later), water already above the rule curve counts toward refill: the pool is not drawn below where it is now,
    // up to that later value.
    var ruleEnd = p.ruleEnd;
    if (inp.mode !== 'rule' && ruleEnd != null && p.ruleAhead != null && p.ruleAhead > ruleEnd + 0.5 && p.pool.v > ruleEnd) {
      ruleEnd = Math.min(p.pool.v, p.ruleAhead);
      row.refillAhead = { from: p.ruleEnd, to: ruleEnd, ahead: p.ruleAhead };
    }
    var tgt = C.governing(code, t1, ruleEnd, hold ? hold.v : p.pubEnd, inp.mode, p.pool.v);
    if (!tgt) { row.error = 'No rule curve or published target for the end of the window.'; return row; }
    row.target = tgt.v; row.targetBand = tgt.band || null;
    row.targetWhy = tgt.band || /WFOP/.test(tgt.why) ? tgt.why : tgt.why === 'rule curve' || tgt.why === 'rule curve (lower)' ? 'rule curve' : (p.pubLabel || 'published target');
    if (row.refillAhead && row.targetWhy === 'rule curve') { row.targetWhy = 'rule curve (refill: kept above the window’s end value)'; row.reasons.push('Refill season: water above the rule curve is kept toward refill (target ' + fmt(row.refillAhead.to) + ' ft, not the ' + fmt(row.refillAhead.from) + ' ft rule-curve value at the window’s end).'); }
    if (hold) { row.targetWhy = hold.why; row.targetAssumed = true; row.reasons.push('Target ' + fmt(hold.v) + ' ft ' + hold.why + ' (the rule curve, ' + fmt(p.ruleEnd) + ' ft, would refill now).'); }
    else if (p.pubHeldFrom != null && row.targetWhy === (p.pubLabel || 'published target')) row.targetWhy += ' (last value, held since ' + new Date(p.pubHeldFrom - 8 * HOUR).toISOString().slice(0, 10) + ')';
    row.rule = p.ruleEnd; row.pub = p.pubEnd; row.pubLabel = p.pubLabel || null;
    var S0, St;
    try { S0 = rt.stor(p.pool.v); St = rt.stor(tgt.v); } catch (e) { row.error = e.message; return row; }
    row.S0 = S0; row.St = St; row.consBottom = p.consBottom != null ? p.consBottom : null;
    // Storage at the governing target on 1 Nov (p.seasonEnd, ft), for the mainstem season budget.
    row.seasonEnd = p.seasonEnd != null ? p.seasonEnd : null;
    if (p.seasonEnd != null) { try { row.seasonEndS = rt.stor(Math.max(rt.elev(rt.storMin), Math.min(rt.elev(rt.storMax), p.seasonEnd))); } catch (e) { row.seasonEndS = null; } }
    // Minimum release: published, else the lowest on record for the date.
    var high = highLevel(code, inp.projects);
    var mf = MF.projectMin(code, t0, high);
    row.floor = mf ? mf.cfs : p.hist ? p.hist.min : 0; row.minimum = mf ? mf.cfs : null;
    row.floorSrc = mf ? mf.src : p.hist ? 'lowest release on record for this time of year (no published minimum)' : 'none';
    // An upstream project (Lookout Point, Detroit, Green Peter) must cover the downstream dam's minimum less
    // the local inflow between them.
    var dc = FEEDS_INTO[code], dx = dc && inp.projects[dc];
    if (dx && dx.pool) {
      var dmin = MF.projectMin(dc, t0, highLevel(dc, inp.projects)), dlocal = localInflow(dx, p, t0);
      // ...plus what the downstream pool needs to reach its own target over the window (Foster's spring refill
      // comes from Green Peter's releases; local inflow alone does not fill it). Only from water above this
      // project's conservation-pool bottom.
      var fill = downstreamFill(dx, inp, S0, p.consBottom, dc);
      var need = (dmin ? dmin.cfs : 0) + fill - dlocal;
      if (need > row.floor) {
        row.floor = Math.round(need);
        row.floorSrc = (dx.name || NAMES[dc]) + '’s ' + (dmin ? 'minimum (' + dmin.cfs + ' cfs)' : 'release') + (fill >= 1 ? ' plus ' + fmt(fill) + ' cfs to bring its pool to target' : '') + ' less its local inflow; ' + row.floorSrc;
      }
    }
    if (mf && mf.note) row.floorNote = mf.note;
    // Inflow: Dexter = Lookout Point's schedule + local; else NWRFC forecast, else recent mean.
    var inflow, src;
    var uc = FEEDS[code], up = uc && done[uc];
    if (up && up.out) {
      var local = localInflow(p, inp.projects[uc], t0);
      row.local = local;
      // In a storm Foster's local inflow recedes like a project's own (C.hourlyInflow), toward the same share of its base.
      // Not at the re-regulating dams (Dexter, Big Cliff): they hold a narrow power pool day to day, and the next day's
      // local inflow is closer to the last 24 h than to a recession.
      var lb = code === 'FOS' && p.inflowBase != null && p.inflowMean > 0 ? local * Math.min(1, p.inflowBase / p.inflowMean) : null;
      // p.localFc: a forecast of this local inflow, hourly from t0 (the backtest's hindsight run); else the recent local held / receding.
      var lh = p.localFc && p.localFc.length ? p.localFc : C.hourlyInflow(null, local, t0, n, lb).series;
      inflow = up.out.map(function (q, h) { return q + lh[Math.min(h, lh.length - 1)]; });
      src = up.name + '’s schedule + ' + fmt(local) + ' cfs local' + (lb != null && local > 2 * lb ? ', receding (storm)' : '');
    } else {
      // The pool forecast's inflow where given (js/poolfc.js inflowSeries, p.fcRain: NWRFC where its case is switched on,
      // else recession + forecast rain + melt); else the NWRFC series; else the last 24 h held.
      var useRain = p.fcRain && p.fcRain.t && p.fcRain.t.length >= 2;
      var hi = C.hourlyInflow(useRain ? p.fcRain : p.fc, p.inflowMean, t0, n, p.inflowBase);
      inflow = hi.series;
      src = useRain ? (p.fcRain.src === 'nwrfc' ? 'NWRFC forecast (pool-forecast model)' : 'rain outlook (inflow model)') : hi.source === 'forecast' ? 'NWRFC forecast' : hi.source === 'mixed' ? 'NWRFC forecast, then held' : hi.source === 'recession' ? 'last 24 h, receding (storm; no forecast)' : 'last 24 h (no forecast)';
    }
    if (inflow.some(function (x) { return x == null; })) { row.error = 'No inflow to plan with.'; return row; }
    row.inflow = inflow; row.inflowSrc = src; row.inflowMean = C.mean(inflow);
    var Qmax = inp.bounds === 'hist' && p.hist ? Math.max(p.hist.p90, row.floor + 50) : null;
    // Seasonal maximum (WFOP 2026: Foster, Cougar): kept unless the pool would then end above its target.
    var cap = MF.projectMax ? MF.projectMax(code, t0) : null, Qcap = cap && cap.cfs > row.floor && (Qmax == null || cap.cfs < Qmax) ? cap.cfs : null;
    try {
      // Storm margin (Foster, Oct–May): a small pool on a flashy river. With a storm in the inflow forecast (the next 72 h
      // above max(2× now, STORM_IN cfs)) the target is kept STORM_MARGIN ft under full pool, drafting ahead of it.
      // Top margin: a pool whose target is full pool aims TOP_MARGIN ft under it (inflow swings over a day overtop a small pool).
      var tm = inp.fosterMargin === false ? null : TOP_MARGIN[code];
      if (tm && p.fullPool != null && inp.mode !== 'rule' && row.target > p.fullPool - tm) { try { St = Math.min(St, rt.stor(p.fullPool - tm)); row.target = p.fullPool - tm; } catch (e) { /* keep */ } }
      var sm = inp.fosterMargin === false ? null : STORM_MARGIN[code], mon = new Date(t0 - 8 * HOUR).getUTCMonth();
      if (sm && p.fullPool != null && inp.mode !== 'rule' && (mon >= 9 || mon <= 4)) {
        var pk = 0; for (var hk = 0; hk <= Math.min(72, inflow.length - 1); hk++) pk = Math.max(pk, inflow[hk]);
        var lvl = p.fullPool - sm.ft;
        if (pk > Math.max(2 * inflow[0], sm.cfs) && tgt.v > lvl) {
          try { St = Math.min(St, rt.stor(lvl)); row.target = lvl; row.stormMargin = { ft: sm.ft, peak: Math.round(pk) }; row.reasons.push('Storm margin: inflow forecast to reach ' + fmt(pk) + ' cfs; the pool is kept ' + sm.ft + ' ft under full pool (' + fmt(lvl) + ' ft).'); } catch (e) { /* keep the target */ }
        }
      }
      var planWith = function (qx, st) { return D.plan({ rating: rt, S0: S0, St: st != null ? st : St, t0: t0, tEnd: t1, Q0: p.Q0, inflow: inflow, ru: inp.ramp, rd: inp.ramp, rampModel: row.rm, Qmin: row.floor, Qmax: qx, dtHr: 1 }); };
      var r = null;
      if (!r) r = planWith(Qcap != null ? Qcap : Qmax);
      // Deep drawdown (a published target in force more than 5 ft under the rule curve; fish passage): a pool more than
      // 2 ft above it returns within DD_URGENT_H hours, then passes its inflow — not spread over the week.
      // Only once the storm has peaked here (the inflow forecast for the next 48 h no longer rises above now): releasing
      // a drawdown pool into a rising river adds to the downstream peak.
      var inPk48 = 0; for (var h48 = 0; h48 <= Math.min(DD_URGENT_H, inflow.length - 1); h48++) inPk48 = Math.max(inPk48, inflow[h48]);
      var receding = inPk48 <= 1.1 * inflow[0] + 50;
      // ...and not while a river point below is high (> DD_RIVER_FRAC of its action flow; inp.cpState or the gauges):
      // the dam's own inflow may have peaked while the river below is still rising from other tributaries.
      var cps = inp.cpState || inp.gauges || {}, dc2 = FEEDS_INTO[code] || code;
      var riverHigh = POINTS.some(function (pt) { var g = cps[pt.id]; return g && g.action > 0 && g.now != null && (pt.codes.indexOf(code) >= 0 || pt.codes.indexOf(dc2) >= 0) && g.now > DD_RIVER_FRAC * g.action; });
      receding = receding && !riverHigh;
      if (inp.mode !== 'rule' && inp.ddUrgent !== false && receding && p.pubEnd != null && p.ruleEnd != null && p.pubEnd < p.ruleEnd - 5 && tgt.v <= p.pubEnd + 0.01 && p.pool.v > tgt.v + 2 && n > DD_URGENT_H) {
        try {
          var rU = D.plan({ rating: rt, S0: S0, St: St, t0: t0, tEnd: t0 + DD_URGENT_H * HOUR, Q0: p.Q0, inflow: inflow.slice(0, DD_URGENT_H + 1), ru: inp.ramp, rd: inp.ramp, rampModel: row.rm, Qmin: row.floor, Qmax: Qcap != null ? Qcap : Qmax, dtHr: 1 });
          var oU = rU.schedule.map(function (x) { return x.O; }).slice(0, DD_URGENT_H + 1);
          if (oU.length === DD_URGENT_H + 1) {
            var tail = row.rampFn(oU[DD_URGENT_H], Math.max(row.floor, C.mean(inflow.slice(DD_URGENT_H))), n - DD_URGENT_H);
            r = { status: rU.status, plain: rU.plain, schedule: oU.concat(tail.slice(1)).map(function (q) { return { O: q }; }) };
            row.ddUrgent = true;
            row.reasons.push('Deep drawdown: back to the ' + fmt(tgt.v) + ' ft target within ' + DD_URGENT_H + ' h (fish passage), then passing the inflow.');
          }
        } catch (e) { /* keep the weekly plan */ }
      }
      if (Qcap != null) {
        row.cap = { cfs: cap.cfs, src: cap.src, srcLinks: cap.srcLinks, kept: r.status !== 'infeasible-max' };
        if (!row.cap.kept) {
          r = planWith(Qmax);
          row.reasons.push('Above the WFOP seasonal maximum of ' + fmt(cap.cfs) + ' cfs (' + cap.label + '): the pool would otherwise end above its target.');
        }
      }
      row.status = r.status; row.plain = r.plain;
      row.out = r.schedule.map(function (x) { return x.O; });
      while (row.out.length < n + 1) row.out.push(row.out[row.out.length - 1]);
      row.out = row.out.slice(0, n + 1);
    } catch (e) { row.error = e.message; return row; }
    row.hist = p.hist || null;
    // Dead band: when yesterday's schedule already planned a release for today and today's plan is within
    // max(100 cfs, 10%) of it, keep yesterday's — the effects of recent changes take hours to days to show.
    var prev = inp.prev && inp.prev[code];
    if (prev != null && isFinite(prev) && row.out) {
      var planned = row.out[Math.min(24, row.out.length - 1)], band = Math.max(inp.deadband == null ? 100 : inp.deadband, 0.1 * prev);
      if (Math.abs(planned - prev) <= band && prev >= row.floor) {
        var held = row.rampFn(p.Q0, prev, row.out.length - 1);
        var eHeld = simulate(rt, S0, inflow, held).E, ePlan = simulate(rt, S0, inflow, row.out).E;
        var missHeld = Math.abs(eHeld[eHeld.length - 1] - tgt.v), missPlan = Math.abs(ePlan[ePlan.length - 1] - tgt.v);
        if (missHeld <= missPlan + 0.5) {   // a hold that misses the target by another half foot or more is not kept
          row.out = held;
          row.held = { prev: prev, planned: planned };
          row.reasons.push('Held at yesterday’s planned ' + fmt(prev) + ' cfs (today’s plan ' + fmt(planned) + ' cfs is within ' + fmt(band) + ' cfs; recent changes are still taking effect).');
        }
      }
    }
    // Full pool (top of conservation, from the inputs): flood storage is never held above it.
    var full = p.fullPool != null ? p.fullPool : null;
    row.full = full;
    var fc = inp._floodCap && inp._floodCap[code];
    if (fc && row.out) capProfile(row, fc, inp, rt, S0, inflow, code);
    // Dam safety look-ahead (inp.lookAhead true; off by default: as-issued replays showed it pre-releasing small spring-full
    // pools into rising rivers, raising Salem's April 2019 peak; the surcharge rule below keeps the dam-safety gain):
    // if the planned pool would rise above full pool within LOOKAHEAD_H, release more before that
    // hour (spread evenly from now to it, ramped), so the pool peaks at full pool.
    if (full != null && row.out && inp.mode !== 'rule' && (inp.lookAhead === true || (inp.lookAhead !== false && LOOKAHEAD_AT[code]))) {
      var lim0 = full + LOOKAHEAD_FT - (inp.fosterMargin === false ? 0 : (TOP_MARGIN[code] || 0)), Sl = null; try { Sl = stAt(rt, lim0); } catch (e) { Sl = null; }
      for (var it = 0; it < 3 && Sl != null; it++) {
        var simA = simulate(rt, S0, inflow, row.out), hx = -1, worst = 0;
        for (var hh2 = 1; hh2 < Math.min(simA.S.length, LOOKAHEAD_H + 1); hh2++) if (simA.S[hh2] - Sl > worst) { worst = simA.S[hh2] - Sl; hx = hh2; }
        if (hx < 1 || worst < 1) break;
        // Spread over at least 6 h, each hour's extra no more than the ramp allows from now (R2 cfs/h).
        var hs = Math.max(hx, 6), add = worst / (AF * hs) * (1 + 0.5 * it), R2 = Math.max(inp.ramp || 100, 300);
        row.out = row.out.map(function (q, h) { return h >= 1 && h <= hs ? q + Math.min(add, R2 * h) : q; });
        if (!row.lookAhead) { row.lookAhead = true; row.reasons.push('Dam safety: released ahead so the pool does not rise above full pool (' + fmt(full) + ' ft) in the coming days.'); }
      }
    }
    // Dam safety: a pool above full pool (FULL) is brought back to it within a day, ramping up as fast as the plan's
    // limits allow — not over the week, whatever the dead band or a flood cap would hold.
    if (full != null && row.out && p.pool.v > full + SURCHARGE_FT && inp.mode !== 'rule') {
      var Sf = null; try { Sf = stAt(rt, full); } catch (e) { Sf = null; }
      if (Sf != null && S0 > Sf) {
        var inMean = 0; for (var hh = 0; hh < 24; hh++) inMean += inflow[Math.min(hh, inflow.length - 1)]; inMean /= 24;
        var need = inMean + (S0 - Sf) / (24 * AF), ramp = row.rampFn(p.Q0, Math.max(p.Q0, need), row.out.length - 1);
        if (Math.max.apply(null, row.out.slice(1, 25)) < need - 1) {
          row.out = row.out.map(function (q, h) { return h === 0 ? q : h <= 24 ? Math.max(q, ramp[h]) : q; });
          row.surcharge = { need: Math.round(need) };
          row.reasons.unshift('Dam safety: the pool is ' + (p.pool.v - full).toFixed(1) + ' ft above full pool (' + fmt(full) + ' ft); released at up to ' + fmt(need) + ' cfs to bring it back within a day.');
        }
      }
    }
    // A re-regulating dam below a dam held for flood control passes its uneven release through (plus the day's
    // correction to its own target), instead of a plateau planned on the window's total.
    // Also whenever the plan would drain it below its power pool within 48 h (a sharply rising upstream release: the
    // planner's plateau, set on the window's total, empties the small pool first). Not for overfilling: passing the
    // upstream swings through then sends them down the river (Jasper / Mehama).
    var leaves = false;
    if ((code === 'DEX' || code === 'BCL') && up && row.out && tgt.band) {
      var eL = simulate(rt, S0, inflow, row.out).E;
      for (var hl = 1; hl <= Math.min(48, eL.length - 1); hl++) if (eL[hl] < tgt.band[0] - 0.5) { leaves = true; break; }
    }
    if ((code === 'DEX' || code === 'BCL') && up && (up.flood || leaves) && row.out) {
      var corr = (S0 - St) / (24 * 3600 / 43560);
      row.out = row.out.map(function (q, h) { return h === 0 ? q : Math.max(row.floor, inflow[Math.min(h, inflow.length - 1)] + (h <= 24 ? corr : 0)); });
      row.reasons.push(up.flood ? 'Passes ' + up.name + '’s flood-control release through.' : 'Passes ' + up.name + '’s release through (its changes would otherwise drain the pool below its power pool).');
    }
    if (inp.operable && row.out && OP) operableProfile(row, inp, code);
    return row;
  }

  /*
   * Operable mode (inp.operable): the plan made into one dam operators could carry out (js/operability.js constants):
   * a new release level is chosen only at a decision hour (08:00, 16:00 Pacific) from the plan's mean over the next
   * MIN_HOLD_H hours, rounded to the step for its flow (gate / unit settings), changed only when it differs by
   * ≥ max(50 cfs, 5 %), held at least MIN_HOLD_H, never reversed within REVERSAL_H, never under the minimum release nor
   * above the dam's demonstrated capacity, and reached at the published ramp rates. Dam-safety and flood-control actions
   * keep their timing (capacity still applies).
   */
  function operableProfile(row, inp, code) {
    // Dam-safety / flood actions keep their timing, but no release above the dam's capacity in any case.
    var cap = OP.CAPACITY[code];
    if (row.surcharge || row.flood || row.lookAhead) { if (cap) row.out = row.out.map(function (q) { return Math.min(q, cap); }); return; }
    var des = row.out, n = des.length - 1, t0 = inp.t0, level = row.Q0, lastH = -Infinity, lastDir = 0, T = [level];
    // The last change before now (inp.lastChange[code] { t, dir }): the hold and no-reversal rules carry across issues.
    var lc = inp.lastChange && inp.lastChange[code];
    if (lc && lc.t != null) { lastH = (lc.t - t0) / HOUR; lastDir = lc.dir || 0; }
    for (var h = 1; h <= n; h++) {
      if (OP.DECIDE_H.indexOf(OP.localHour(t0 + h * HOUR)) >= 0 && h - lastH >= OP.MIN_HOLD_H) {
        var w = des.slice(h, Math.min(n + 1, h + OP.MIN_HOLD_H)), m = w.reduce(function (a, b) { return a + b; }, 0) / w.length;
        var cand = Math.max(row.floor || 0, OP.quantize(m)), d = cand - level;
        if (cand < (row.floor || 0)) cand = row.floor;
        // REVERSAL_H counted from the end of the ramp (as graded): a margin of 6 h for the ramp itself.
        var flip = lastDir && Math.sign(d) !== lastDir && h - lastH < OP.REVERSAL_H + 6 && Math.abs(d) < OP.FLIP_BIG * Math.max(level, 1);
        if (OP.CAPACITY[code]) cand = Math.min(cand, OP.CAPACITY[code]);
        if (Math.abs(d) >= Math.max(50, 0.05 * Math.max(cand, level)) && !flip) { level = cand; lastH = h; lastDir = Math.sign(d); }
      }
      // Never below the minimum release (a floor above the held level is met at once).
      if (level < (row.floor || 0)) level = row.floor;
      T.push(level);
    }
    var out = [des[0]], prof = null, k = 0;
    for (var j = 1; j <= n; j++) {
      if (j === 1 || T[j] !== T[j - 1]) { prof = row.rampFn(out[j - 1], T[j], n - j + 1); k = 1; }
      out.push(Math.min(cap || Infinity, Math.max(row.floor || 0, prof[Math.min(k, prof.length - 1)]))); k++;
    }
    row.out = out;
    row.operable = true;
  }

  /*
   * Hold a planned release under an hourly flood cap (fc.cap[h], from floodCaps): water the cap holds back is released
   * in the next hours with room (none left in the window: it stays in the pool), never below the minimum release, and
   * changed no faster than the plan's own ramp. Kept only if the pool stays at or below full pool (dam safety).
   */
  function capProfile(row, fc, inp, rt, S0, inflow, code) {
    var q = row.out.slice(), n = q.length, cap = fc.cap, carry = 0, R = inp.ramp || 100, i;
    for (i = 1; i < n; i++) R = Math.max(R, Math.abs(row.out[i] - row.out[i - 1]));
    if (!q.some(function (x, h) { return h > 0 && x > cap[Math.min(h, cap.length - 1)] + 1; })) return;
    for (i = 1; i < n; i++) { var c = Math.max(row.floor, cap[Math.min(i, cap.length - 1)]), d = q[i] + carry, v = Math.max(row.floor, Math.min(c, d)); carry = Math.max(0, d - v); q[i] = v; }
    for (i = n - 2; i >= 1; i--) q[i] = Math.min(q[i], q[i + 1] + R);            // start lowering early enough to meet a cap at the ramp rate
    for (i = 1; i < n; i++) q[i] = Math.max(row.floor, Math.max(q[i - 1] - R, Math.min(q[i], q[i - 1] + R)));
    var E = simulate(rt, S0, inflow, q).E, top = Math.max.apply(null, E);
    var full = row.full;
    var buf = FLOOD_BUFFER[code] || 0;
    if (full != null && top > full - buf + 0.05) { row.reasons.push('Not held back for ' + fc.why + ': the pool would rise above full pool (' + fmt(full) + ' ft).'); return; }
    var lo = Math.min.apply(null, q.slice(1, 25)), hi0 = Math.max.apply(null, row.out.slice(1));
    row.out = q; row.flood = { why: fc.why, min: Math.round(lo), was: Math.round(hi0) };
    row.reasons.push('Flood control: held to ' + fmt(lo) + '–' + fmt(Math.max.apply(null, q.slice(1))) + ' cfs (plan ' + fmt(hi0) + ' cfs) to keep ' + fc.why + '; the rest is stored and released as the river drops.');
  }

  /*
   * Hourly flood caps per dam from the control points (see FULL above). For each point with an action flow and a
   * reading now: uncontrolled flow = now − the dams' current releases, scaled through the window by the upstream
   * inflow forecast (its storm rise or recession); room(h) = action − uncontrolled(h). When the planned releases,
   * lagged to the point, would exceed the room, each dam gets the room in proportion to its planned release (never below
   * its minimum). Dexter / Big Cliff / Foster caps pass to Lookout Point / Detroit / Green Peter less their local inflow.
   * -> { CODE: { cap: [n+1], why } } or null.
   */
  function interpAt(s, t) {
    if (t < s.t[0] || t > s.t[s.t.length - 1]) return null;
    for (var i = 1; i < s.t.length; i++) if (s.t[i] >= t) { var f = (t - s.t[i - 1]) / ((s.t[i] - s.t[i - 1]) || 1); return s.q[i - 1] + (s.q[i] - s.q[i - 1]) * f; }
    return s.q[s.q.length - 1];
  }
  // A control point's flood cap is on only with a fresh NWS river forecast there (issued < 36 h; or a natural-flow
  // forecast natFc), unless inp.floodCaps === 'all' (research: caps from the reading alone). Off with inp.floodCaps false.
  function cpFresh(g, inp) {
    if (!g || inp.mode === 'rule' || inp.floodCaps === false) return false;
    if (inp.floodCaps === 'all') return g.now != null;
    if (g.natFc && g.natFc.length) return true;
    return !!(g.fc && g.fc.t && g.fc.t.length > 1 && g.fc.issued != null && inp.t0 - g.fc.issued <= 36 * HOUR);
  }
  function floodCaps(rows, inp) {
    if (inp.mode === 'rule' || inp.floodCaps === false || !inp.gauges) return null;
    var n = inp.hours, caps = {}, any = false;
    var up = function (c) { return FEEDS[c] ? [FEEDS[c]].concat(c === 'DEX' ? ['HCR'] : []) : [c]; };
    POINTS.forEach(function (pt) {
      var g = inp.gauges[pt.id];
      if (!pt.lid || !g || !(g.action > 0) || g.now == null || !cpFresh(g, inp)) return;
      var codes = pt.codes.filter(function (c) { return rows[c] && rows[c].out && !rows[c].error; });
      if (!codes.length) return;
      // g.daily: the reading is yesterday's daily mean (the backtest); compare it with yesterday's releases (moved by their
      // travel time) and inflow. Otherwise a reading now, with the releases and inflow now.
      var lagC = function (c) { return (pt.lag && pt.lag[c]) || 0; };
      var relRef = function (c) { var r = rows[c]; if (!g.daily) return r.Q0 || 0; var m = meanRelease(r.outHist, inp.t0 - (24 + lagC(c)) * HOUR, inp.t0 - lagC(c) * HOUR); return m == null ? r.Q0 || 0 : m; };
      var nat0 = Math.max(0, g.now - codes.reduce(function (a, c) { return a + relRef(c); }, 0));
      var stor = []; codes.forEach(function (c) { up(c).forEach(function (u) { if (rows[u] && rows[u].inflow && stor.indexOf(u) < 0) stor.push(u); }); });
      var in0 = stor.reduce(function (a, u) { var pm = inp.projects[u] && inp.projects[u].inflowMean; return a + (g.daily && pm != null ? pm : rows[u].inflow[0]); }, 0);
      var ratio = function (h) { h = Math.min(h, n); if (!(in0 > 0)) return 1; return stor.reduce(function (a, u) { return a + rows[u].inflow[Math.min(h, rows[u].inflow.length - 1)]; }, 0) / in0; };
      // g.natFc: a forecast of the uncontrolled flow there, hourly from t0 (an NWS river forecast less the dams' releases;
      // the backtest's hindsight run uses what came); else the reading scaled by the inflow forecast.
      // g.fc { t, q, issued }: an NWS river forecast at the point (it assumes USACE's planned releases, which we do not
      // have): natural flow = forecast − the dams' releases there (recorded up to now, the current release held after).
      if (!g.natFc && g.fc && g.fc.t && g.fc.t.length > 1 && !(g.fc.issued && inp.t0 - g.fc.issued > 36 * HOUR)) {
        g = Object.assign({}, g, { natFc: [] });
        for (var hf = 0; hf <= n + 48; hf++) {
          var tf = inp.t0 + hf * HOUR, qf = interpAt(g.fc, tf);
          if (qf == null) break;
          var relF = 0; codes.forEach(function (c) { var tl = tf - lagC(c) * HOUR, r = rows[c], v = tl < inp.t0 && r.relAt ? r.relAt(tl) : null; relF += v == null ? (r.Q0 || 0) : v; });
          g.natFc.push(Math.max(0, qf - relF));
        }
        if (!g.natFc.length) g.natFc = null;
      }
      var lim = FLOOD_MARGIN * g.action;
      var natAt = function (h) { return g.natFc && g.natFc.length ? g.natFc[Math.min(h, g.natFc.length - 1)] : nat0 * ratio(h); };
      var room = function (h) { return lim - natAt(h); };
      // Drawdown trade-off (inp.drawdownFlood, 0..1): for a dam in deep drawdown (a published target in force more than
      // 5 ft under the rule curve) whose pool is above that target, the river may run from 90 % of action (0) up to the
      // minor-flood flow (1) before it is held back — fish passage against downstream flood.
      var ddT = inp.drawdownFlood > 0 && g.minor > g.action ? Math.min(1, inp.drawdownFlood) : 0;
      var limDD = lim + ddT * (g.minor - lim);
      var inDD = function (c) { return up(c).some(function (u) { var r = rows[u]; return r && r.pub != null && r.rule != null && r.pub < r.rule - 5 && r.pool > r.pub + 0.5; }); };
      var lag = function (c) { return (pt.lag && pt.lag[c]) || 0; };
      var rel = function (c, h) { var r = rows[c]; if (h >= 0) return r.out[Math.min(h, r.out.length - 1)]; var v = r.relAt ? r.relAt(inp.t0 + h * HOUR) : null; return v == null ? r.Q0 : v; };
      var bind = false;
      for (var h = 0; h <= n && !bind; h++) { var a = 0; codes.forEach(function (c) { a += rel(c, h - lag(c)); }); if (a > room(h) + 1) bind = true; }
      if (!bind) return;
      var wish = codes.map(function (c) { var o = rows[c].out; return Math.max(1, o.reduce(function (x, y) { return x + y; }, 0) / o.length); }), ws = wish.reduce(function (x, y) { return x + y; }, 0);
      var why = pt.name + ' under its action flow (' + fmt(g.action) + ' cfs, with a ' + Math.round(100 * (1 - FLOOD_MARGIN)) + '% margin)';
      codes.forEach(function (c, i) {
        var dd = ddT > 0 && inDD(c), cp = [];
        for (var k = 0; k <= n; k++) { var rm = dd ? limDD - natAt(k + lag(c)) : room(k + lag(c)); cp.push(Math.max(rows[c].floor || 0, rm * wish[i] / ws)); }
        if (!caps[c]) caps[c] = { cap: cp, why: why }; else { caps[c].cap = caps[c].cap.map(function (x, k) { if (cp[k] < x) { caps[c].why = why; return cp[k]; } return x; }); }
        any = true;
      });
    });
    if (!any) return null;
    ['DEX', 'BCL', 'FOS'].forEach(function (c) {
      var k = caps[c], u = FEEDS[c], r = rows[c], ru = rows[u];
      if (!k || !ru || !ru.out || !r.inflow) return;
      var cu = k.cap.map(function (x, h) { var loc = Math.max(0, r.inflow[Math.min(h, r.inflow.length - 1)] - ru.out[Math.min(h, ru.out.length - 1)]); return Math.max(ru.floor || 0, x - loc); });
      if (!caps[u]) caps[u] = { cap: cu, why: k.why }; else caps[u].cap = caps[u].cap.map(function (x, h) { return Math.min(x, cu[h]); });
      if (c !== 'FOS') delete caps[c];
    });
    return caps;
  }

  // Release reached by 24:00 (after the day's ramps): what the river settles at, for the basin balance.
  function day1(row) { return row.out[Math.min(24, row.out.length - 1)]; }

  function basin(rows, inp) {
    var g = inp.gauges || {}, mm = MF.mainstemMin(inp.t0, inp.tier), notes = [], supply = [];
    // Projected flow once today's releases have arrived: the gauge now + (each release by 24:00 − the release
    // that is reaching the gauge now, i.e. the one made `lag` hours ago). Changes already in transit count.
    var project = function (pt) {
      var gg = g[pt.id] || {}, delta = 0, maxLag = 0;
      pt.codes.forEach(function (c) {
        var r = rows[c];
        if (!r || !r.out) return;
        var lag = (pt.lag && pt.lag[c]) || 0, seen = r.relAt ? r.relAt(inp.t0 - lag * HOUR) : null;
        delta += day1(r) - (seen == null ? r.Q0 : seen);
        if (lag > maxLag) maxLag = lag;
      });
      return { now: gg.now == null ? null : gg.now, delta: delta, projected: gg.now == null ? null : Math.max(0, gg.now + delta), arrives: inp.t0 + (24 + maxLag) * HOUR };
    };
    // Raise (amount > 0) or cut (amount < 0) releases above a river point.
    //  - Dexter re-regulates Lookout Point: water for the river comes from Lookout Point's storage and passes
    //    through Dexter (Dexter's release moves with it).
    //  - A raise draws only on storage above each project's conservation-pool bottom (or above its target where
    //    none is published), spread in proportion to that water and capped so the pool stays above it over the
    //    window. What cannot be supplied is returned as a shortfall (it would need the Santiam projects, Detroit
    //    and Foster, which are not modeled).
    //  - A cut is spread by how far each release is above its minimum, never below it.
    var adjust = function (codes, amount, why) {
      var list = [];   // a downstream re-regulating project is moved through its upstream reservoir
      codes.forEach(function (c) { var u = FEEDS[c] && rows[FEEDS[c]] && rows[FEEDS[c]].out ? FEEDS[c] : c; if (list.indexOf(u) < 0) list.push(u); });
      var can = list.map(function (c) { return rows[c]; }).filter(function (r) { return r && r.out; });
      if (!can.length) return 0;
      var hours = inp.hours, endS = function (r) { return endStorage(r.S0, r.inflow, r.out); };
      var room = can.map(function (r) {
        if (amount < 0) return Math.max(0, day1(r) - r.floor);
        // Stored water above the conservation-pool bottom is spread over the rest of the dry season (to 1 Nov),
        // after keeping back what the project needs to hold its own minimum release that long — so a Salem
        // shortfall in May does not empty a reservoir that still has to get through September.
        var bottom = r.consBottom != null ? r.consBottom : r.St, left = Math.max(hours, seasonHours(inp.t0));
        var reserve = Math.max(0, r.floor - (r.inflowMean || 0)) * left * AF;
        if (inp.basinExp === 'deep') { bottom = r.rt ? r.rt.storMin : bottom; }
        // Season budget (inp.basinBudget 'season'): water that leaves anyway by 1 Nov — down to the governing target
        // then (the fall drawdown), where that is below the conservation-pool bottom.
        if (inp.basinBudget === 'season' && r.seasonEndS != null) bottom = Math.min(bottom, r.seasonEndS);
        // With a priority, any stored water may go (to the bottom of the table) and the cost cap below decides; 'pools'
        // (pools first): only water above the 1-Nov target, i.e. what leaves anyway — no pool taken below its fall target.
        if (inp.mainstemPriority === 'pools') bottom = r.seasonEndS != null ? Math.max(r.seasonEndS, Math.min(bottom, r.seasonEndS)) : bottom;
        else if (inp.mainstemPriority && r.rt) bottom = r.rt.storMin;
        return Math.max(0, (endS(r) - bottom - reserve) / (left * AF));
      });
      var sw = room.reduce(function (x, y) { return x + y; }, 0);
      if (!(sw > 0)) return 0;
      var want = amount > 0 ? Math.min(amount, sw) : Math.max(amount, -sw), moved = 0;
      // Shares: in proportion to that water; or (inp.basinAlloc 'greedy', raises) 50 cfs at a time from the project whose
      // pool it hurts least — the change in its miss from the governing target at the window's end in pool bands
      // (negative for a pool above its target: it supplies first), within its share of the water.
      var shares = can.map(function (r, i) { return want * room[i] / sw; }), supplyWhy = null;
      if ((inp.basinAlloc === 'greedy' || inp.mainstemPriority) && want > 0) {
        var x = can.map(function () { return 0; }), left2 = want, STEP = 50;
        var tolOf = can.map(function (r) { var b = SS && r.rt ? SS.bands(r.code, { rt: r.rt, pool: r.pool, release: day1(r) }) : null; return b && b.kind === 'pool' ? b.pool : 1; });
        // Season-aware part (with a mainstem priority): the water above the 1-Nov target leaves anyway (free to take
        // earlier); each acre-foot beyond it ends the season that much below the target (ft over the pool's area there).
        var fall = can.map(function (r) { return r.seasonEndS != null ? Math.max(0, endS(r) - r.seasonEndS) : 0; });
        var areaAt = can.map(function (r) { if (r.seasonEnd == null || !r.rt) return null; try { return stAt(r.rt, r.seasonEnd + 0.5) - stAt(r.rt, r.seasonEnd - 0.5); } catch (e) { return null; } });
        // Protected in season (PROTECT, e.g. Lookout Point May–Sep: recreation and power): supplies only water above its
        // governing target, never below it.
        var mon = new Date(inp.t0 - 8 * HOUR).getUTCMonth() + 1;
        var missAt = function (r, i, extra) {
          try {
            var e = r.rt.elev(Math.max(r.rt.storMin, Math.min(r.rt.storMax, endS(r) - extra * hours * AF))), m = C.missFrom({ v: r.target, band: r.targetBand }, e) / tolOf[i];
            var pr = PROTECT[r.code];
            if (extra > 0 && pr && mon >= pr.from && mon <= pr.to && e < (r.targetBand ? r.targetBand[0] : r.target)) {
              // 'strict' (default, owner 2026-12-11): nothing below its target; 'fall': only the water above its 1-Nov
              // target (its own fall drawdown, released anyway); a number: its cost × that.
              var pm = inp.protectMode || 'strict';
              if (pm === 'strict') return Infinity;
              if (pm === 'fall') { if (extra * hours * AF > fall[i] + 1) return Infinity; }
              else m *= +pm;
            }
            if (inp.mainstemPriority && areaAt[i] > 0) m += Math.max(0, extra * hours * AF - fall[i]) / areaAt[i] / tolOf[i];
            return m;
          } catch (er) { return Infinity; }
        };
        // Cost cap (mainstem priority): a step is taken only while its cost per cfs (pool bands) is at most lambda.
        var lam = inp.mainstemPriority ? (typeof inp.mainstemPriority === 'number' ? inp.mainstemPriority : PRIORITY_LAMBDA[inp.mainstemPriority]) : Infinity;
        while (left2 > 1) {
          var best = -1, bc = Infinity, bst = 0;
          can.forEach(function (r, i) { var st = Math.min(STEP, left2, room[i] - x[i]); if (st < 1) return; var cst = (missAt(r, i, x[i] + st) - missAt(r, i, x[i])) / st; if (cst < bc) { bc = cst; best = i; bst = st; } });
          if (best < 0 || bc > lam) break;
          x[best] += bst; left2 -= bst;
        }
        shares = x;
        // Why each project supplied (for the schedule's mainstem list).
        supplyWhy = can.map(function (r, i) {
          if (!(x[i] >= 1)) return null;
          var e0 = r.rt.elev(Math.max(r.rt.storMin, Math.min(r.rt.storMax, endS(r)))), tg = r.targetBand ? r.targetBand[0] : r.target;
          return e0 > tg + tolOf[i] ? 'pool ' + (e0 - tg).toFixed(1) + ' ft above its target' : fall[i] > x[i] * hours * AF ? 'water it releases anyway by 1 Nov (fall drawdown)' : 'least pool harm per cfs among the projects above';
        });
      }
      can.forEach(function (r, i) {
        var share = shares[i];
        if (Math.abs(share) < 1) return;
        var before = r.out, target = day1(r) + share, n1 = r.out.length - 1;
        // Operable mode: the change is rounded to a gate / unit step and starts at the next decision hour.
        var h0 = 0;
        if (inp.operable && OP) { target = Math.max(r.floor || 0, OP.quantize(target)); for (var hd = 1; hd <= n1; hd++) if (OP.DECIDE_H.indexOf(OP.localHour(inp.t0 + hd * HOUR)) >= 0) { h0 = hd; break; } }
        var delayed = function (fn, a, b) { if (!h0) return fn(a, b, n1); var tail = fn(before[h0] != null ? before[h0] : a, b, n1 - h0); return before.slice(0, h0).concat(tail); };
        var d = FEEDS_INTO[r.code] && rows[FEEDS_INTO[r.code]];
        if (d && d.out && r.rampRule && r.rampRule.unrestricted) {
          // A peaking dam above a re-regulating one: the change reaches the river through the re-regulating dam,
          // so it follows that dam's limits (its new release ramps there; the upstream release moves with it).
          var dTarget = inp.operable && OP ? Math.max(d.floor, OP.quantize(day1(d) + share)) : day1(d) + share;
          var dNew = (h0 ? d.out.slice(0, h0).concat(d.rampFn(d.out[h0], dTarget, n1 - h0)) : d.rampFn(d.Q0, dTarget, n1)).map(function (q) { return Math.max(d.floor, q); });
          r.out = before.map(function (q, h) { return Math.max(r.floor || 0, q + dNew[h] - d.out[h]); });
        } else r.out = delayed(r.rampFn, r.Q0, target);
        // The re-regulating dam below passes the change hour for hour; where that would take it under its own minimum,
        // the upstream release keeps that much more (else the re-regulating pool releases its minimum on less inflow
        // and drains: Big Cliff, Dexter).
        if (d && d.out) r.out = r.out.map(function (q, h) { if (h === 0 || h >= before.length || h >= d.out.length) return q; var dq = d.out[h] + q - before[h]; return dq < d.floor ? q + (d.floor - dq) : q; });
        r.basin = (r.basin || 0) + share; moved += share;
        if (share > 0) supply.push({ code: r.code, name: r.name, cfs: Math.round(share), for: why, why: supplyWhy && supplyWhy[i] ? supplyWhy[i] : 'share of the storage that can be spared to 1 Nov' });
        r.reasons.push((share > 0 ? 'Raised ' : 'Cut ') + fmt(Math.abs(share)) + ' cfs for ' + why + '.');
        if (d && d.out) {   // the change passes through the downstream dam, hour by hour
          d.out = d.out.map(function (q, h) { return h < r.out.length ? Math.max(d.floor, q + r.out[h] - before[h]) : q; });   // ≥ floor already (above)
          d.inflow = d.inflow.map(function (q, h) { return h < r.out.length ? q + r.out[h] - before[h] : q; });
          d.basin = (d.basin || 0) + share;
          d.reasons.push('Passes ' + signed0(share) + ' cfs from ' + r.name + ' for ' + why + '.');
        }
      });
      return moved;
    };
    var pts = POINTS.map(function (pt) {
      var o = Object.assign({}, pt, project(pt)), gg = g[pt.id] || {};
      o.action = gg.action || null; o.hist = gg.hist || null;
      o.minimum = pt.min === 'albany' ? mm.albany : pt.min === 'salem' ? mm.salemInst : null;
      return o;
    });
    // Routed projection (js/routing.js params loaded, inp.routed === true): each project's release history and planned
    // hourly releases through the unit response from its release gauge to the point; the point's daily mean for each
    // day of the window = the gauge's last daily mean + the change in routed release flow since then (local and
    // tributary inflow held). -> { days: [cfs per day from t0], kern: { CODE: u[] } } or null.
    var RT = RO && RO.getParams && RO.getParams() && inp.routed === true ? RO : null;   // opt-in while it is evaluated
    var routedDays = function (pt) {
      var gg = g[pt.id] || {};
      if (!RT || !pt.site || gg.now == null) return null;
      var M = 48, n = inp.hours, sum = new Array(n).fill(0), base = 0, kern = {}, ok = false;
      pt.codes.forEach(function (c) {
        var r = rows[c]; if (!r || !r.out) return;
        var u = RT.pathKernel(ROUTE_FROM[c] || c, pt.site); if (!u) return;
        kern[c] = u; ok = true;
        var Q = function (h) { if (h >= 0) return r.out[Math.min(h, r.out.length - 1)]; var v = r.relAt ? r.relAt(inp.t0 + h * HOUR) : null; return v == null ? r.Q0 : v; };
        var y = function (h) { var acc = 0; for (var j = 0; j < u.length; j++) acc += u[j] * Q(h - j); return acc; };
        var b = 0; for (var h = -24; h < 0; h++) b += y(h); base += b / 24;
        for (var k = 0; k < n; k++) sum[k] += y(k);
      });
      if (!ok) return null;
      var days = [];
      for (var d = 0; d * 24 + 24 <= n; d++) { var m = 0; for (var hh = d * 24; hh < d * 24 + 24; hh++) m += sum[hh]; days.push(Math.max(0, gg.now + m / 24 - base)); }
      return { days: days, kern: kern };
    };
    // Share of a step raise at t0 that has reached the point on average over day d (mean over the codes).
    var arrived = function (kern, d) {
      var cs = Object.keys(kern), tot = 0;
      cs.forEach(function (c) { var u = kern[c], cum = 0, m = 0; for (var h = 0; h < 24 * (d + 1); h++) { if (h < u.length) cum += u[h]; if (h >= 24 * d) m += cum; } tot += m / 24; });
      return cs.length ? tot / cs.length : 0;
    };
    var COVER_DAYS = inp.coverDays || 4;
    // Mainstem minimums (Albany, then Salem), then NWS action flows everywhere.
    ['albany', 'salem'].forEach(function (id) {
      var pt = pts.filter(function (x) { return x.id === id; })[0];
      var rd = routedDays(pt);
      if (rd) {
        // Each day of the cover that a raise made now can still reach (≥ half arrived): raise by the largest need.
        var movedAll = 0, needLeft = 0, why = pt.name.replace('Willamette at ', '') + ' minimum (routed)';
        for (var it = 0; it < 3; it++) {
          var need = 0, worst = null;
          for (var d = 1; d < Math.min(rd.days.length, COVER_DAYS + 1); d++) {
            var mmD = MF.mainstemMin(inp.t0 + (24 * d + 12) * HOUR, inp.tier), minD = id === 'albany' ? mmD.albany : mmD.salemInst, f = arrived(rd.kern, d);
            if (minD == null || f < 0.5) continue;
            var nd = (minD * (1 + MAIN_MARGIN) - rd.days[d]) / f;
            if (nd > need) { need = nd; worst = { d: d, min: minD, proj: rd.days[d] }; }
          }
          if (need <= 25) { needLeft = 0; break; }
          var mv = adjust(pt.codes, need, why + ' ' + fmt(worst.min) + ' cfs (day ' + (worst.d + 1) + ')');
          movedAll += mv; needLeft = need - mv;
          if (mv < 1) break;
          rd = routedDays(pt);
        }
        pt.routed = rd ? rd.days.map(function (v) { return Math.round(v); }) : null;
        if (movedAll > 0 || needLeft > 50) notes.push(pt.name + ' (routed): releases raised ' + fmt(movedAll) + ' cfs to keep it above its minimum on the coming days' + (needLeft > 50 ? '; ' + fmt(needLeft) + ' cfs short — more would spend these reservoirs’ stored water faster than it has to last (to 1 Nov) or draw them below their conservation pools' : '') + '.');
        return;
      }
      var pr = project(pt);
      // Aimed a margin above the minimum (MAIN_MARGIN: the projection uses daily means and estimated travel times;
      // a plan that lands exactly on an instantaneous minimum misses it on part of the days).
      var aim = pt.minimum != null ? pt.minimum * (1 + MAIN_MARGIN) : null;
      if (aim != null && pr.projected != null && pr.projected < aim) {
        var need = aim - pr.projected;
        var moved = adjust(pt.codes, need, pt.name.replace('Willamette at ', '') + ' minimum ' + fmt(pt.minimum) + ' cfs (reaches it in about ' + Math.round((pr.arrives - inp.t0) / HOUR - 24) + ' h)');
        notes.push(pt.name + ' would be ' + fmt(pr.projected) + ' cfs, ' + (pr.projected < pt.minimum ? 'below its minimum ' : 'within ' + Math.round(MAIN_MARGIN * 100) + '% of its minimum ') + fmt(pt.minimum) + ' cfs (' + mm.src + '): releases raised ' + fmt(moved) + ' cfs above it' +
          (need - moved > 50 ? '; ' + fmt(need - moved) + ' cfs short — more would spend these reservoirs’ stored water faster than it has to last (to 1 Nov) or draw them below their conservation pools' : '') + '.');
      }
    });
    pts.forEach(function (pt) {
      var pr = project(pt);
      if (pt.action && pr.projected != null && pr.projected > pt.action) {
        // Points with a reading now are handled hour by hour by the flood caps (floodCaps) before this step.
        var gp = inp.gauges && inp.gauges[pt.id];
        if (gp && gp.now != null && cpFresh(gp, inp)) { notes.push(pt.name + ' would be ' + fmt(pr.projected) + ' cfs, above the NWS action flow ' + fmt(pt.action) + ' cfs' + (rows[pt.codes[0]] && rows[pt.codes[0]].flood ? '' : ' with the river’s own flow') + '.'); return; }
        var moved = adjust(pt.codes, pt.action - pr.projected, pt.name + ' NWS action flow ' + fmt(pt.action) + ' cfs');
        notes.push(pt.name + ' would be ' + fmt(pr.projected) + ' cfs, above the NWS action flow ' + fmt(pt.action) + ' cfs: releases cut ' + fmt(-moved) + ' cfs above it' + (pr.projected + moved > pt.action ? ' (not enough room above the minimums to stay below it)' : '') + '.');
      }
    });
    return { points: pts.map(function (pt) { var pr = project(pt); return Object.assign(pt, pr, { flag: pr.projected == null ? '' : pt.minimum != null && pr.projected < pt.minimum ? 'below minimum' : pt.action && pr.projected > pt.action ? 'above action' : pt.hist && pr.projected < pt.hist.p10 ? 'below usual' : pt.hist && pr.projected > pt.hist.p90 ? 'above usual' : '' }); }),
      notes: notes, mainstem: mm,
      // Which projects supplied Salem / Albany and why; the settings used.
      supply: (function () { var o = [], k = {}; supply.forEach(function (x) { var key = x.code + '|' + x.for; if (k[key]) k[key].cfs += x.cfs; else { k[key] = Object.assign({}, x); o.push(k[key]); } }); return o; })(), settings: { routed: !!(RO && RO.getParams && RO.getParams() && inp.routed === true), priority: inp.mainstemPriority || null, protect: inp.mainstemPriority ? (inp.protectMode || 'strict') : null } };
  }

  // Whole-hour table for the first `hours` hours: consecutive hours with the same rounded flow merge;
  // a steady ramp is one row "a → b".
  function table(row, t0, hours) {
    var q = row.out.slice(0, hours + 1).map(C.roundFlow), rows = [], h = 0;
    while (h < hours) {
      var a = q[h], j = h + 1;
      if (q[j] === a) { while (j < hours && q[j + 1] === a) j++; rows.push({ from: t0 + h * HOUR, to: t0 + (j + 1 > hours ? hours : j + 1) * HOUR, q0: a, q1: a }); h = j + 1; continue; }
      var dir = q[j] > a ? 1 : -1;
      while (j < hours && (q[j + 1] - q[j]) * dir > 0) j++;
      rows.push({ from: t0 + h * HOUR, to: t0 + j * HOUR, q0: a, q1: q[j] });
      h = j;
    }
    return rows;
  }

  function build(inp) {
    var rows = {};
    ORDER.forEach(function (code) { if (inp.projects[code]) rows[code] = planProject(code, inp.projects[code], inp, rows); });
    // Flood control at the control points: plan again with the caps (upstream dams first, so Dexter / Big Cliff / Foster
    // see the capped releases).
    var caps = floodCaps(rows, inp);
    if (caps) {
      var inp2 = Object.assign({}, inp, { _floodCap: caps }), rows2 = {};
      ORDER.forEach(function (code) { if (inp.projects[code]) rows2[code] = planProject(code, inp.projects[code], inp2, rows2); });
      rows = rows2;
    }
    var b = basin(rows, inp), n = inp.hours, eh = Math.min(n, inp.expectHours || 24);
    // Operable mode: the basin step's supply / cut shifts are filtered again at the dams releasing to the river (not at
    // Lookout Point / Detroit / Green Peter, whose releases a re-regulating or downstream dam passes on hour by hour).
    if (inp.operable && OP) ORDER.forEach(function (code) { var r = rows[code]; if (r && !r.error && r.out && r.basin && !FEEDS_INTO[code]) { operableProfile(r, inp, code); } });
    var out = { t0: inp.t0, t1: inp.t0 + n * HOUR, hours: n, mode: inp.mode, ramp: inp.ramp, waterYear: inp.waterYear || null, ramps: inp.ramps === 'flat' || !RA ? 'flat' : 'rules', tier: inp.tier, basin: b, projects: [] };
    ORDER.forEach(function (code) {
      var r = rows[code];
      if (!r) return;
      if (r.error) { out.projects.push({ code: code, name: r.name, error: r.error }); return; }
      var sim = simulate(r.rt, r.S0, r.inflow, r.out), hp = inp.holdProfile && inp.holdProfile[code];
      var keep = hp && hp.length ? { E: simulate(r.rt, r.S0, r.inflow, r.out.map(function (q, h) { return hp[Math.min(h, hp.length - 1)]; })).E.map(function (x) { return Math.round(x * 100) / 100; }) } : null;
      r.Efinal = sim.E[sim.E.length - 1];
      var reached = Math.abs(r.Efinal - r.target) <= 0.3;
      if (!reached) r.reasons.push(r.Efinal > r.target ? 'Ends ' + (r.Efinal - r.target).toFixed(1) + ' ft above target: ' + (r.out[r.out.length - 1] <= r.floor + 1 ? 'inflow is too low to draft further while holding the minimum release' : 'release limited') + '.' : 'Ends ' + (r.target - r.Efinal).toFixed(1) + ' ft below target' + (r.out[24] <= r.floor + 1 ? ': already at the minimum release (' + fmt(r.floor) + ' cfs), inflow too low to fill' : r.basin > 0 ? ': releasing extra water for the river downstream' : '') + '.');
      out.projects.push({
        code: code, name: r.name, pool: r.pool, poolT: r.poolT, target: r.target, targetBand: r.targetBand || null, targetWhy: r.targetWhy, targetAssumed: !!r.targetAssumed, rule: r.rule, pub: r.pub, pubLabel: r.pubLabel,
        Q0: r.Q0, release24: C.roundFlow(day1(r)), floor: r.floor, minimum: r.minimum, floorSrc: r.floorSrc, floorNote: r.floorNote || null,
        inflowMean: r.inflowMean, inflowSrc: r.inflowSrc, inflow72: r.inflow ? Math.round(C.mean(r.inflow.slice(0, 73))) : null, release72: r.out ? Math.round(C.mean(r.out.slice(0, 73))) : null, Efinal: r.Efinal, reached: reached, status: r.status, hist: r.hist,
        basinShift: r.basin || 0, flood: r.flood || null, surcharge: r.surcharge || null, lookAhead: !!r.lookAhead, full: r.full != null ? r.full : null, reasons: r.reasons, ramp: r.ramp ? { text: r.ramp.text, src: r.ramp.src || null, srcLinks: r.ramp.srcLinks || null } : null, cap: r.cap || null,
        steps: table(r, inp.t0, Math.min(r.out.length - 1, inp.expectHours || 24)),
        profile: r.out.map(function (x) { return Math.round(x * 10) / 10; }), held: r.held || null,
        // Expected pool and outflow each hour of the first 24 h, or of inp.expectHours (an issue covering several days),
        // for the 12:00 check and the grades.
        expect: { E: sim.E.slice(0, eh + 1).map(function (x) { return Math.round(x * 100) / 100; }), O: r.out.slice(0, eh + 1).map(function (x) { return Math.round(x); }),
          I: r.inflow.slice(0, eh + 1).map(function (x) { return Math.round(x); }), local: r.local == null ? null : Math.round(r.local) },
        // Tolerances for checking and grading this schedule (js/schedule-score.js), set from the pool and release now.
        band: SS ? SS.bands(code, { rt: r.rt, pool: r.pool, release: day1(r) }) : null,
        // Pool at the end of the window if the release were held at inp.hold[code] (the noon check: keep the
        // schedule as issued?).
        holdE: inp.hold && inp.hold[code] != null ? Math.round(simulate(r.rt, r.S0, r.inflow, r.rampFn(r.Q0, inp.hold[code], r.out.length - 1)).E[r.out.length - 1] * 100) / 100 : null,
        // ...or, at hour inp.keepHours (default the window's end), if the issued schedule's hourly releases from now on
        // (inp.holdProfile[code]; its last value held) were kept.
        keepE: keep ? keep.E[Math.min(keep.E.length - 1, inp.keepHours || keep.E.length - 1)] : null,
        keep: keep ? { E: keep.E.slice(0, eh + 1) } : null,
        // Release changes in the first expectHours (one row per ramp: from, to (ms), q0 → q1 cfs).
        changes: table(r, inp.t0, Math.min(r.out.length - 1, eh)).filter(function (x) { return x.q0 !== x.q1; })
      });
    });
    return out;
  }

  /*
   * 12:00 check of an issued schedule against the live state. live: { CODE: { pool: {v,t}, Q0 } }.
   * On track when the pool is inside its band around the expected pool (js/schedule-score.js: max(0.5 ft, one day of
   * the flow band over the pool's area); re-regulating pools: inside their power pool). The outflow difference is
   * reported but never decides. -> { at, hour, projects: [{ code, expectE, pool, dE, expectQ, Q, dQ, band, onTrack }] }
   */
  function check(sched, live, at) {
    var h = Math.max(0, Math.min(24, Math.round((at - sched.t0) / HOUR)));
    return { at: at, hour: h, projects: sched.projects.filter(function (p) { return !p.error; }).map(function (p) {
      var l = live[p.code] || {}, eE = p.expect.E[h], eQ = p.expect.O[h], pool = l.pool ? l.pool.v : null, q = l.Q0 == null ? null : l.Q0;
      var dE = pool == null ? null : pool - eE, dQ = q == null ? null : q - eQ;
      var band = p.band || (SS ? SS.bands(p.code, { release: p.release24 }) : { flow: 200, pool: 0.5, kind: 'pool' });
      var on = SS ? SS.onTrack(band, eE, pool) : dE != null && Math.abs(dE) <= 0.5;
      return { code: p.code, name: p.name, expectE: eE, pool: pool, dE: dE, expectQ: eQ, Q: q, dQ: dQ, band: band, target: p.target, onTrack: on === true };
    }) };
  }

  /*
   * Action for each checked project given the re-plan from noon. replan: { CODE: { release24, Efinal, holdE } } —
   * the re-planned release, the pool it reaches by the end of the window, and the pool reached if the issued
   * release is kept (build() with inp.hold); a plain number (release only) is accepted too.
   *   'on track'  the pool is inside its band;
   *   'hold'      off its band, but keeping the issued release still ends within the band of the target (or the
   *               re-plan is within the flow band of it: the dead band — effects of recent changes still arriving);
   *   'change'    keeping the issued release would miss the target by more than the band, and the re-plan does
   *               better. A flow difference alone never asks for a change.
   */
  function decide(c, replan, deadband) {
    c.projects.forEach(function (x) {
      var rp = replan[x.code], nr = rp == null ? null : typeof rp === 'number' ? rp : rp.release24;
      x.newRelease = nr == null ? null : nr;
      var b = x.band || { flow: Math.max(deadband == null ? 100 : deadband, 0.1 * (x.expectQ || 0)), pool: 0.5, kind: 'pool' };
      var flowOk = nr != null && x.expectQ != null && Math.abs(nr - x.expectQ) <= Math.max(b.flow, deadband || 0);
      if (x.onTrack) { x.action = 'on track'; return; }
      if (nr == null) { x.action = 'check'; return; }
      if (rp && typeof rp === 'object' && rp.holdE != null && x.target != null) {
        var tol = b.kind === 'power' ? Math.max(1, (b.power[1] - b.power[0]) / 2) : b.pool;
        var missKeep = Math.abs(rp.holdE - x.target), missNew = rp.Efinal == null ? missKeep : Math.abs(rp.Efinal - x.target);
        x.projMiss = Math.round((missKeep) * 100) / 100;
        x.action = missKeep <= tol || flowOk || missNew >= missKeep - 0.1 ? 'hold' : 'change';
        return;
      }
      x.action = flowOk ? 'hold' : 'change';
    });
    return c;
  }

  /*
   * Mid-week re-issue (schedules issued twice a week): does project p of a fresh plan need its issued schedule replaced?
   * p: build() with inp.holdProfile = the issued hourly releases from now (issuedQ) and inp.keepHours = hours to the next
   * issue; expectE: the pool the issue expected then. Yes when keeping the issued releases would
   *   - go below the minimum release in the next 24 h (p.floor; minimums change by date), or
   *   - put the pool at the next issue more than max(1 ft, twice its band: a daily grade's miss) away from where the
   *     issue expected it, on the far side from the governing target (a pool that drifts toward its target is left
   *     alone); re-regulating pools: more than 0.5 ft outside their power pool.
   * -> { need, why, dev (ft, kept − expected) }.
   */
  function reissueCheck(issuedQ, p, expectE, opts) {
    // Dam safety: a pool above full pool always revises (the fresh plan brings it back within a day).
    if (p && !p.error && (p.surcharge || (p.full != null && p.pool > p.full + SURCHARGE_FT))) return { need: true, kind: 'safety', why: 'dam safety: the pool is above full pool' };
    // ...or would rise above it under the issued schedule: the fresh plan releases ahead (by more than the flow band).
    if (p && !p.error && p.lookAhead && p.profile && issuedQ && issuedQ.length > 1) {
      var m24 = Math.min(25, issuedQ.length, p.profile.length), ai = 0, an = 0;
      for (var k2 = 1; k2 < m24; k2++) { ai += issuedQ[k2]; an += p.profile[k2]; }
      ai /= m24 - 1; an /= m24 - 1;
      if (an - ai > Math.max(200, 0.15 * ai)) return { need: true, kind: 'safety', why: 'dam safety: the pool would rise above full pool under the issued schedule' };
    }
    // Flood control: a fresh plan held back for a control point that would release less over the next day than the
    // issued schedule (by more than the flow band) revises it — the river is rising toward its action flow.
    if (p && !p.error && p.flood && p.profile && issuedQ && issuedQ.length > 1) {
      var n24 = Math.min(25, issuedQ.length, p.profile.length), si = 0, sn = 0;
      for (var k = 1; k < n24; k++) { si += issuedQ[k]; sn += p.profile[k]; }
      si /= n24 - 1; sn /= n24 - 1;
      if (si - sn > Math.max(200, 0.15 * si)) return { need: true, kind: 'flood', why: 'flood control: ' + p.flood.why + ' (next 24 h ' + fmt(sn) + ' cfs vs ' + fmt(si) + ' cfs issued)' };
    }
    var r = reissueCheck0(issuedQ, p, expectE);
    // A pool off its plan is revised only when the fresh plan's release (at 24 h) differs from the issued one by more
    // than the flow band (max(200 cfs, 15 %)): a revision that leaves the release about where it is changes nothing
    // (e.g. a dam already at its minimum). Minimum shortfalls always revise. opts.flowBand === false: off.
    if (r.need && r.kind === 'pool' && !(opts && opts.flowBand === false) && p.profile && p.profile.length > 24) {
      var qi = issuedQ[Math.min(24, issuedQ.length - 1)], qn = p.profile[24], fb = Math.max(200, 0.15 * Math.max(qi || 0, qn || 0));
      if (Math.abs(qn - qi) <= fb) return { need: false, why: null, watch: r.why + '; the new plan’s release (' + fmt(qn) + ' cfs) is within ' + fmt(fb) + ' cfs of the issued one', dev: r.dev };
    }
    return r;
  }
  function reissueCheck0(issuedQ, p, expectE) {
    if (!p || p.error || !issuedQ || !issuedQ.length) return { need: false, why: null };
    var lo = Infinity; for (var h = 0; h < Math.min(24, issuedQ.length); h++) lo = Math.min(lo, issuedQ[h]);
    var b = p.band || { kind: 'pool', pool: 0.5, flow: 200 };
    if (p.minimum != null && lo < p.minimum - 1) return { need: true, why: 'issued release ' + fmt(lo) + ' cfs would be below the minimum ' + fmt(p.minimum) + ' cfs' };
    // A floor set by the dam below (its minimum less the local inflow) moves with that inflow: only a shortfall beyond the flow band.
    if (lo < p.floor - Math.max(1, b.flow || 0)) return { need: true, why: 'issued release ' + fmt(lo) + ' cfs would be well below the ' + fmt(p.floor) + ' cfs needed downstream' };
    if (p.keepE == null || p.target == null) return { need: false, why: null };
    var g = { v: p.target, band: p.targetBand };
    // Re-regulating pools: only when they would leave their power pool by more than half a foot.
    if (b.kind === 'power') { var out = C.missFrom(g, p.keepE); return out > 0.5 ? { need: true, kind: 'pool', why: 'the pool would be ' + out.toFixed(1) + ' ft outside its power pool by the next issue' } : { need: false, why: null }; }
    if (expectE == null) return { need: false, why: null };
    // Off by more than a daily grade's "miss" (twice the pool band), at least 1 ft.
    var tol = Math.max(1, 2 * b.pool), dev = Math.round((p.keepE - expectE) * 100) / 100;
    if (Math.abs(dev) > tol && C.missFrom(g, p.keepE) > C.missFrom(g, expectE))
      return { need: true, kind: 'pool', why: 'the pool would be ' + Math.abs(dev).toFixed(1) + ' ft ' + (dev > 0 ? 'above' : 'below') + ' the issued plan by the next issue (band ' + tol.toFixed(1) + ' ft)', dev: dev };
    return { need: false, why: null, dev: dev };
  }

  return { reissueCheck: reissueCheck, FULL: FULL, floodCaps: floodCaps, REFILL_AHEAD_D: REFILL_AHEAD_D, ORDER: ORDER, NAMES: NAMES, FEEDS: FEEDS, FEEDS_INTO: FEEDS_INTO, POINTS: POINTS, simulate: simulate, rampTo: rampTo, table: table, build: build, check: check, decide: decide, ramps: RA };
});
