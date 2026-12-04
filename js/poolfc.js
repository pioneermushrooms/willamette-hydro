/*
 * Pool-elevation forecast for the trend recorder: where the pool goes over the next days if USACE keeps today's release.
 *
 *   project(code, now, inputs) -> { t[], v[] (ft), lo[], hi[], basis, horizon (h), src, scenario } | null
 *
 * Model (chosen by hindcast skill on one year of real data, scripts/poolfc-skill.js -> data/poolfc/skill.json):
 *   - outflow: USACE's release held at its last-24-h mean. (A 6-h mean loses to persistence at the peaking dams —
 *     Lookout Point, Detroit, Green Peter release nothing for hours most nights.)
 *   - inflow: the NWRFC inflow forecast where there is one (inputs.fc, 6-hourly, ~10 days; held past its end);
 *     otherwise a recession from the last-24-h mean inflow toward the lowest daily inflow of the last 30 days,
 *     I(τ) = base + (I24 − base)·e^(−τ/96 h).
 *   - storage <-> elevation through the CWMS elevation–storage rating (js/drawdown.js makeRating).
 *   - Dexter and Big Cliff (re-regulating, held in their power pools): the pool held where it is (flat), which beats
 *     the water balance at every lead in the hindcast.
 *   - band (lo / hi): the 10th–90th percentile of the hindcast errors for this project, season (wet Nov–Mar, dry
 *     Apr–Oct) and lead time, interpolated between leads (6, 24, 72, 120 h); it widens with lead time.
 *   - horizon: per project and season, the last hindcast lead up to which the forecast does not lose to "the pool
 *     stays where it is" (persistence); the line stops there (none at all when it loses even at 6 h).
 *   - scenario (optional): the same pool with the releases of today's issued schedule (inputs.schedule: hourly
 *     release profile from inputs.scheduleT0).
 * The hindcast has no archived NWRFC forecasts, so its skill (and the band) is for the recession inflow; with a
 * forecast the inflow should be better, the band is then conservative.
 *
 * inputs: { rating: { xs, ys }, pool: { t, v } (latest pool), out: { t, v } (release record), inflow: { t, v } (computed
 *   inflow record), fc: { t, v } | null (NWRFC inflow forecast), skill: data/poolfc/skill.json (or its projects[code]),
 *   step (h, default 6), horizon (h; default from the skill file), schedule, scheduleT0 }
 *
 * Browser: window.HYDRO.poolFc (load() reads data/poolfc/skill.json). Node: module.exports.
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./drawdown.js') : root.HYDRO.drawdown);
  if (node) module.exports = api;
  else root.HYDRO.poolFc = api;
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  var HOUR = 3600e3, DAY = 24 * HOUR, AF = 3600 / 43560;
  var LEADS = [6, 24, 72, 120], K_HOURS = 96, BASE_DAYS = 30;
  var HOLD = { DEX: 'power pool 690–695 ft', BCL: 'power pool 1182–1206 ft' };   // re-regulating: flat by skill

  function meanOver(s, a, b) {
    if (!s || !s.t) return null;
    var sum = 0, k = 0;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b && s.v[i] != null && isFinite(s.v[i])) { sum += s.v[i]; k++; }
    return k ? sum / k : null;
  }
  function interp(s, t) {   // linear inside the series; last value held after its end; null before its start
    if (!s || !s.t || !s.t.length || t < s.t[0]) return null;
    for (var i = 1; i < s.t.length; i++) if (s.t[i] >= t) return s.v[i - 1] + (s.v[i] - s.v[i - 1]) * (t - s.t[i - 1]) / (s.t[i] - s.t[i - 1]);
    return s.v[s.v.length - 1];
  }
  function season(t) { var m = new Date(t - 8 * HOUR).getUTCMonth() + 1; return m >= 11 || m <= 3 ? 'wet' : 'dry'; }

  // Error band (ft) at lead h from a skill entry { leads: { '6': { wet: { p10, p90 }, dry: … }, … } }; 0 at h = 0.
  function bandAt(sk, h, seasonKey) {
    if (!sk || !sk.leads) return null;
    var pts = [[0, 0, 0]];
    LEADS.forEach(function (L) { var e = sk.leads[L] && (sk.leads[L][seasonKey] || sk.leads[L].all); if (e && e.p10 != null) pts.push([L, e.p10, e.p90]); });
    if (pts.length < 2) return null;
    for (var i = 1; i < pts.length; i++) if (h <= pts[i][0]) { var a = pts[i - 1], b = pts[i], w = (h - a[0]) / (b[0] - a[0]); return [a[1] + w * (b[1] - a[1]), a[2] + w * (b[2] - a[2])]; }
    var l = pts[pts.length - 1]; return [l[1], l[2]];
  }

  /*
   * Inflow function tau (h after t0) -> cfs: the NWRFC forecast where it covers t, else the recession from the recent mean.
   */
  function inflowFn(inputs, t0) {
    var i24 = meanOver(inputs.inflow, t0 - DAY, t0 + 1), base = Infinity;
    for (var a = t0 - BASE_DAYS * DAY; a < t0; a += DAY) { var m = meanOver(inputs.inflow, a, a + DAY); if (m != null) base = Math.min(base, m); }
    if (i24 == null) return null;
    i24 = Math.max(0, i24); base = isFinite(base) ? Math.max(0, Math.min(base, i24)) : i24;
    var fc = inputs.fc && inputs.fc.t && inputs.fc.t.length && inputs.fc.t[inputs.fc.t.length - 1] > t0 ? inputs.fc : null;
    return { fc: !!fc, f: function (tau) {
      if (fc) { var v = interp(fc, t0 + tau * HOUR); if (v != null) return Math.max(0, v); }
      return base + (i24 - base) * Math.exp(-tau / K_HOURS);
    } };
  }

  function project(code, now, inputs) {
    inputs = inputs || {};
    if (!inputs.rating || !inputs.pool || inputs.pool.v == null) return null;
    var rt; try { rt = D.makeRating(inputs.rating.xs, inputs.rating.ys); } catch (e) { return null; }
    var t0 = inputs.pool.t != null ? inputs.pool.t : now, e0 = inputs.pool.v, step = inputs.step || 6;
    var sk = inputs.skill && inputs.skill.projects ? inputs.skill.projects[code] : inputs.skill || null;
    var sKey = season(t0), hz = sk && sk.horizon != null ? (typeof sk.horizon === 'object' ? sk.horizon[sKey] : sk.horizon) : null;
    var horizon = inputs.horizon || (hz != null ? hz : HOLD[code] ? 24 : 72);
    if (!horizon) return null;   // no skill over persistence in this season: no forecast line
    var out = { t: [t0], v: [round(e0)], lo: [round(e0)], hi: [round(e0)], horizon: horizon, basis: null, src: null, scenario: null };
    var push = function (h, v) {
      var b = bandAt(sk, h, sKey);
      out.t.push(t0 + h * HOUR); out.v.push(round(v)); out.lo.push(round(b ? v - b[1] : v)); out.hi.push(round(b ? v - b[0] : v));
    };
    if (HOLD[code]) {
      for (var h0 = step; h0 <= horizon; h0 += step) push(h0, e0);
      out.basis = 'held in the ' + HOLD[code] + ' (re-regulating dam)';
      out.src = 'Pool held where it is: Dexter / Big Cliff re-regulate the dam above and stay in their power pool; band from one year of hindcasts.';
      return out;
    }
    var q = meanOver(inputs.out, t0 - DAY, t0 + 1), inf = inflowFn(inputs, t0);
    if (q == null || !inf) return null;
    var sim = function (rel) {
      var S; try { S = rt.stor(e0); } catch (e) { return null; }
      var o = [];
      for (var h = 1; h <= horizon; h++) {
        S += (inf.f(h - 0.5) - rel(h - 0.5)) * AF;
        S = Math.max(rt.storMin, Math.min(rt.storMax, S));
        if (h % step === 0) o.push(rt.elev(S));
      }
      return o;
    };
    var main = sim(function () { return q; });
    if (!main) return null;
    main.forEach(function (v, i) { push((i + 1) * step, v); });
    out.basis = 'release held at ' + Math.round(q).toLocaleString('en-US') + ' cfs (last 24-h mean); inflow ' + (inf.fc ? 'NWRFC forecast' : 'receding from the last 24 h (no forecast)');
    out.src = 'Water balance on the CWMS elevation–storage table; band = 10th–90th percentile of one year of hindcast errors (' + sKey + ' season), widening with lead time; horizon ' + horizon + ' h, the longest lead that beat “pool stays where it is”.';
    if (inputs.schedule && inputs.schedule.length && inputs.scheduleT0 != null) {
      var sc = inputs.schedule, st0 = inputs.scheduleT0;
      var rel = function (tau) { var k = Math.round((t0 + tau * HOUR - st0) / HOUR); return k < 0 ? q : sc[Math.min(sc.length - 1, k)]; };
      var alt = sim(rel);
      if (alt) out.scenario = { label: 'with today’s suggested releases', t: out.t.slice(), v: [round(e0)].concat(alt.map(round)) };
    }
    return out;
  }
  function round(x) { return Math.round(x * 100) / 100; }

  var cache = null;
  // Browser: the hindcast skill / bands (data/poolfc/skill.json). -> Promise<doc>
  function load(force) {
    if (cache && !force) return cache;
    cache = fetch('data/poolfc/skill.json?t=' + Math.floor(Date.now() / 3600e3), { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('pool forecast skill ' + r.status); return r.json(); });
    cache.catch(function () { cache = null; });
    return cache;
  }

  return { LEADS: LEADS, K_HOURS: K_HOURS, HOLD: HOLD, project: project, bandAt: bandAt, season: season, meanOver: meanOver, load: load };
});
