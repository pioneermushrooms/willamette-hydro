/*
 * Pool-elevation forecast for the trend recorder: where the pool goes over the next days if USACE keeps today's release,
 * with the rain and snow that are forecast.
 *
 *   project(code, now, inputs) -> { t[], v[], lo[], hi[] (ft, hourly, from the last observed pool), horizon (h),
 *     basis: { release (cfs), inflowSrc ('nwrfc' | 'rain'), issued (ms | null), line ('model' | 'trend' | 'trend+model' |
 *     'model+trend'), text }, parts: { 24, 72, h: { base, rain, snow }
 *     (ft at that lead) }, scenario } | null (no inflow estimate, or no skill in this season)
 *
 * Model (chosen and calibrated on one year of real data: scripts/poolfc-skill.js -> data/poolfc/skill.json):
 *   - Outflow: USACE's release held at its last-24-h mean (a 6-h mean loses to persistence at the peaking dams).
 *   - Inflow = base flow + rain runoff + melt:
 *       rain     basin-mean precipitation (Open-Meteo, js/weather.js points) falling below the snow level (freezing level
 *                − 1,000 ft, split over the basin's elevation range: js/snowmelt.js HYPSO), × runoff coefficient c ×
 *                local drainage area, routed through a gamma unit hydrograph (shape 3, mean lag Tm); past rain counts
 *                too (storms already on their way). c and Tm per basin, calibrated on the fixture year's storms.
 *                Precipitation on the lake itself (surface area from the rating) reaches the pool at once, rain or snow.
 *       snow     rain-on-snow melt from js/snowmelt.js on the SNOTEL pack (inputs.pack) plus the new snow of the last
 *                day and the forecast, routed the same way; new snow above the snow level is held until rain melts it.
 *       base     the last-24-h mean inflow less the rain runoff arriving then, receding toward the 30-day low
 *                (e^(−τ/96 h)).
 *     Where NWRFC forecasts the inflow (inputs.fc, issued within 36 h) its forecast is used instead — it already
 *     includes forecast precipitation and snow; the rain model still gives the breakdown (parts). With a scored skill
 *     entry, only where the NWRFC case is switched on (skill nwrfc.on[season]: scored on the live archive, ≥ 90 days,
 *     better than the rain model); its own bands, horizon and trend choice then apply.
 *   - Storage <-> elevation through the CWMS elevation–storage rating.
 *   - Dexter / Big Cliff (re-regulating, held in their power pools): pool held where it is.
 *   - Current trend: where the hindcast found the last-24-h ft/hr trend more accurate than the model (per project,
 *     season and lead: skill.json leads[L][season].use === 'trend' — most dams in the dry season, when the drawdown is
 *     steady), that trend is drawn instead; between leads the two lines are blended linearly. Needs the pool 24 h back
 *     (inputs.poolHist); without it the model is drawn.
 *   - Band: 10th–90th percentile of the hindcast errors of the line drawn, per project, season (wet Nov–Mar / dry
 *     Apr–Oct) and lead.
 *   - Horizon: per project and season, the last hindcast lead up to which the line drawn did not lose to persistence.
 *
 * inputs: { rating: { xs, ys }, pool: { t, v }, out: { t, v }, inflow: { t, v } (computed inflow record),
 *   fc: { t, v } | null (NWRFC inflow), fcIssued (ms), rain: { t[] (step end, ms), p[] (in per step, basin mean), fz[] (ft),
 *   temp[] (°F) } (past ≥ 10 days and the forecast), poolHist: { t[], v[] } (pool record covering 24 h back), pack: { swe, lo } | null (js/snowmelt.js pack()), skill,
 *   horizon (h, override), schedule, scheduleT0 }
 *
 * Browser: window.HYDRO.poolFc (load() reads data/poolfc/skill.json). Node: module.exports.
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./drawdown.js') : root.HYDRO.drawdown, node ? require('./snowmelt.js') : root.HYDRO.snowmelt, node ? require('./weather.js') : root.HYDRO.weather);
  if (node) module.exports = api;
  else root.HYDRO.poolFc = api;
})(typeof self !== 'undefined' ? self : this, function (D, SM, W) {
  'use strict';

  var HOUR = 3600e3, DAY = 24 * HOUR, AF = 3600 / 43560, CFS_PER_ACFT_HR = 43560 / 3600, ACFT_PER_IN_SQMI = 53.33;
  var LEADS = [6, 24, 72, 120], K_HOURS = 96, BASE_DAYS = 30, UH_SHAPE = 3, FC_FRESH_H = 36, PAST_RAIN_H = 240;
  var DEFAULT_RAIN = { c: 0.4, tm: 24 };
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

  // Gamma unit hydrograph (shape UH_SHAPE, mean tm hours), hourly ordinates summing to 1.
  var uhCache = {};
  function uh(tm) {
    var k = Math.round(tm * 10);
    if (uhCache[k]) return uhCache[k];
    var th = tm / UH_SHAPE, n = Math.ceil(tm * 5) + 1, o = [], s = 0;
    for (var i = 0; i < n; i++) { var x = i + 0.5, v = Math.pow(x, UH_SHAPE - 1) * Math.exp(-x / th); o.push(v); s += v; }
    o = o.map(function (v) { return v / s; });
    uhCache[k] = o;
    return o;
  }

  /*
   * Rain runoff and melt (cfs, hourly from t0 − PAST_RAIN_H to t0 + hours) from the basin precipitation series.
   * -> { t0, rain[], snow[] (cfs; index i = hour t0 − PAST_RAIN_H + i), rainFut[], snowFut[] (from precipitation after t0
   *    only) } or null without a series.
   */
  function runoffSeries(code, rain, t0, hours, prm, pack, poolAc) {
    if (!rain || !rain.t || !rain.t.length) return null;
    var fzAt = function (i) { var x = rain.fz && rain.fz[i]; return x != null && isFinite(x) ? x : null; };
    var hy = SM && SM.HYPSO[code] || [500, 5000], lo = hy[0], hi = hy[1], span = hy[1] - hy[0];
    var area = W && W.localArea ? W.localArea(code) : 100, start = t0 - PAST_RAIN_H * HOUR, n = PAST_RAIN_H + hours + 1;
    var u = uh(prm.tm), acc = { rain: new Array(n).fill(0), snow: new Array(n).fill(0), rainFut: new Array(n).fill(0), snowFut: new Array(n).fill(0) };
    var melted = 0, fresh = 0, freshLo = 0;   // new snow since t0 − 24 h (in, at a point above the snow level) and its mean snow level
    var add = function (key, ts, hrs, q, fut, route) {
      for (var hh = 0; hh < hrs; hh++) {
        var s0 = Math.round((ts + hh * HOUR - start) / HOUR);
        if (!route) { if (s0 >= 0 && s0 < n) { acc[key][s0] += q; if (fut) acc[key + 'Fut'][s0] += q; } continue; }
        for (var j = 0; j < u.length; j++) { var idx = s0 + j; if (idx < 0 || idx >= n) continue; acc[key][idx] += q * u[j]; if (fut) acc[key + 'Fut'][idx] += q * u[j]; }
      }
    };
    for (var i = 0; i < rain.t.length; i++) {
      var te = rain.t[i], dt = i > 0 ? Math.min(6 * HOUR, te - rain.t[i - 1]) : HOUR, ts = te - dt;
      if (te <= start || ts >= t0 + hours * HOUR) continue;
      var p = rain.p[i] || 0; if (!(p > 0)) continue;
      var fz = fzAt(i); if (fz == null) fz = rain.temp && rain.temp[i] != null ? lo + (rain.temp[i] - 32) / 3.5 * 1000 : lo + span;
      var sl = fz - 1000, fRain = Math.max(0, Math.min(1, (sl - lo) / span)), r = p * fRain, m = 0, recent = te > t0 - DAY;
      var hrs = Math.max(1, Math.round(dt / HOUR)), fut = ts >= t0;
      // Rain on snow: the SNOTEL pack (inputs.pack) plus the new snow of the last day and the forecast (a cold start
      // followed by warm rain melts what just fell).
      var swe = (pack && pack.swe > 0 ? pack.swe : 0) + fresh - melted;
      if (recent && swe > 0 && SM && SM.outlook) {
        var pLo = pack && pack.swe > 0 ? pack.lo : null, fLo = fresh > 0 ? freshLo / fresh : null;
        var hs = { t: [], p: [], fz: [], temp: [] };
        for (var h = 1; h <= hrs; h++) { hs.t.push(ts + h * HOUR); hs.p.push(p / hrs); hs.fz.push(fz); hs.temp.push(rain.temp ? rain.temp[i] : null); }
        var o = SM.outlook(hs, ts, hrs, { code: code, area: area, ratio: 1, pack: { swe: swe, lo: pLo == null ? fLo : fLo == null ? pLo : Math.min(pLo, fLo) } });
        m = o.meltBasinIn; melted += o.meltIn;
      }
      if (recent && sl < hi) { fresh += p; freshLo += p * Math.max(sl, lo); }
      if (r > 0) add('rain', ts, hrs, prm.c * r * area * ACFT_PER_IN_SQMI / hrs * CFS_PER_ACFT_HR, fut, true);
      if (m > 0) add('snow', ts, hrs, prm.c * m * area * ACFT_PER_IN_SQMI / hrs * CFS_PER_ACFT_HR, fut, true);
      // Precipitation on the reservoir itself reaches the pool at once, rain or snow.
      if (poolAc > 0) add('rain', ts, hrs, p / 12 * poolAc / hrs * CFS_PER_ACFT_HR, fut, false);
    }
    acc.t0 = start;
    return acc;
  }

  /*
   * Inflow model: tau (h after t0) -> { total, base, rain, snow, rainFut, snowFut } cfs; src 'nwrfc' | 'rain'.
   */
  function fcFresh(inputs, t0) {
    return !!(inputs.fc && inputs.fc.t && inputs.fc.t.length && inputs.fc.t[inputs.fc.t.length - 1] > t0 && (inputs.fcIssued == null || t0 - inputs.fcIssued <= FC_FRESH_H * HOUR));
  }
  // prm: { c, tm, k (base recession time constant, h; default K_HOURS) }.
  function inflowModel(code, inputs, t0, hours, prm, poolAc) {
    var K = prm.k || K_HOURS;
    var i24 = meanOver(inputs.inflow, t0 - DAY, t0 + 1), low = Infinity;
    for (var a = t0 - BASE_DAYS * DAY; a < t0; a += DAY) { var m = meanOver(inputs.inflow, a, a + DAY); if (m != null) low = Math.min(low, m); }
    if (i24 == null) return null;
    i24 = Math.max(0, i24); low = isFinite(low) ? Math.max(0, Math.min(low, i24)) : i24;
    var ro = runoffSeries(code, inputs.rain, t0, hours, prm, inputs.pack, poolAc);
    // tau = h − 0.5 samples hour [h − 1, h]: index PAST_RAIN_H + h − 1.
    var at = function (arr, tau) { if (!ro) return 0; var k = Math.floor(PAST_RAIN_H + tau); return k >= 0 && k < arr.length ? arr[k] : 0; };
    var q24 = 0; if (ro) { for (var h = -24; h < 0; h++) q24 += at(ro.rain, h) + at(ro.snow, h); q24 /= 24; }
    var b0 = Math.max(0, i24 - q24), lowB = Math.min(low, b0);
    var fresh = fcFresh(inputs, t0) ? inputs.fc : null;
    return { src: fresh ? 'nwrfc' : 'rain', issued: fresh ? inputs.fcIssued || null : null, hasRain: !!ro, f: function (tau) {
      var base = lowB + (b0 - lowB) * Math.exp(-tau / K), r = at(ro && ro.rain, tau), s = at(ro && ro.snow, tau);
      var o = { base: base, rain: r, snow: s, rainFut: at(ro && ro.rainFut, tau), snowFut: at(ro && ro.snowFut, tau), total: base + r + s };
      if (fresh) { var v = interp(fresh, t0 + tau * HOUR); if (v != null) o.total = Math.max(0, v); }
      return o;
    } };
  }

  /*
   * Hourly inflow forecast for the schedule engine: the same model as the pool line (NWRFC where its case is on and the
   * forecast fresh, else base recession + forecast rain + melt). inputs: { inflow, rain, pack?, fc?, fcIssued?, skill }.
   * -> { t[] (t0 + h, h = 0..hours), v[] (cfs), src: 'nwrfc' | 'rain', hasRain } or null (no recent inflow, or
   * persistence chosen for this project and season).
   */
  function inflowSeries(code, inputs, t0, hours) {
    inputs = inputs || {};
    var sk = inputs.skill && inputs.skill.projects ? inputs.skill.projects[code] : inputs.skill || null, sKey = season(t0);
    var nw = sk && sk.nwrfc && sk.nwrfc.on && sk.nwrfc.on[sKey];
    if (sk && sk.leads && !nw) inputs = Object.assign({}, inputs, { fc: null });
    // sk.inflow[season]: the schedule's own inflow fit { c, k, hold? (h: flat after that lead) }; null = the schedule
    // backtest kept persistence there (no series).
    var prm = sk && sk.rain ? sk.rain : DEFAULT_RAIN, ip = sk && sk.inflow ? sk.inflow[sKey] : undefined;
    if (ip === null && !(nw && fcFresh(inputs, t0))) return null;
    if (ip) prm = { c: ip.c, tm: prm.tm, k: ip.k };
    var inf = inflowModel(code, inputs, t0, hours, prm, 0);
    if (!inf) return null;
    var o = { t: [], v: [], src: inf.src, hasRain: inf.hasRain }, hold = ip && ip.hold ? ip.hold : Infinity;
    for (var h = 0; h <= hours; h++) { o.t.push(t0 + h * HOUR); o.v.push(h > hold ? o.v[h - 1] : Math.round(inf.f(Math.max(0.5, h - 0.5)).total)); }
    return o;
  }

  function fmtQ(q) { return Math.round(q / 10) * 10; }
  var fHM = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null;

  function project(code, now, inputs) {
    inputs = inputs || {};
    if (!inputs.rating || !inputs.pool || inputs.pool.v == null) return null;
    var rt; try { rt = D.makeRating(inputs.rating.xs, inputs.rating.ys); } catch (e) { return null; }
    var t0 = inputs.pool.t != null ? inputs.pool.t : now, e0 = inputs.pool.v;
    var sk = inputs.skill && inputs.skill.projects ? inputs.skill.projects[code] : inputs.skill || null;
    var sKey = season(t0), nw = sk && sk.nwrfc && sk.nwrfc.on && sk.nwrfc.on[sKey] ? sk.nwrfc : null;
    if (sk && sk.leads && !nw) inputs = Object.assign({}, inputs, { fc: null });   // NWRFC not (yet) shown to beat the rain model here
    else if (nw && fcFresh(inputs, t0)) sk = { horizon: nw.horizon, leads: nw.leads, rain: sk.rain };
    var hz = sk && sk.horizon != null ? (typeof sk.horizon === 'object' ? sk.horizon[sKey] : sk.horizon) : null;
    var horizon = inputs.horizon || (hz != null ? hz : HOLD[code] ? 24 : 72);
    if (!horizon) return null;   // no skill over persistence in this season: no forecast line
    var out = { t: [], v: [], lo: [], hi: [], horizon: horizon, basis: null, parts: null, scenario: null };
    var push = function (h, v) {
      var b = bandAt(sk, h, sKey);
      out.t.push(t0 + h * HOUR); out.v.push(round(v)); out.lo.push(round(b ? v - b[1] : v)); out.hi.push(round(b ? v - b[0] : v));
    };
    if (HOLD[code]) {
      for (var h0 = 0; h0 <= horizon; h0++) push(h0, e0);
      out.basis = { release: null, inflowSrc: null, issued: null, text: 'Held in its ' + HOLD[code] };
      return out;
    }
    // Where the hindcast drew the current trend: weight 1 = trend, 0 = model, linear between the leads.
    var slope = trendSlope(inputs.poolHist, t0, e0), wL = [];
    LEADS.forEach(function (L) { var e = sk && sk.leads && sk.leads[L] && sk.leads[L][sKey]; wL.push(slope != null && e && e.use === 'trend' ? 1 : 0); });
    var wAt = function (h) {
      if (h <= LEADS[0]) return wL[0];
      for (var i = 1; i < LEADS.length; i++) if (h <= LEADS[i]) return wL[i - 1] + (h - LEADS[i - 1]) / (LEADS[i] - LEADS[i - 1]) * (wL[i] - wL[i - 1]);
      return wL[wL.length - 1];
    };
    var allTrend = true, anyTrend = false;
    for (var hw = 0; hw <= horizon; hw++) { var w0 = wAt(hw); if (w0 < 1) allTrend = false; if (w0 > 0) anyTrend = true; }
    var q = meanOver(inputs.out, t0 - DAY, t0 + 1), prm = sk && sk.rain ? sk.rain : DEFAULT_RAIN;
    var poolAc = 0; try { poolAc = Math.max(0, rt.stor(e0 + 0.5) - rt.stor(e0 - 0.5)); } catch (e) { poolAc = 0; }   // lake surface, acres
    var inf = q == null ? null : inflowModel(code, inputs, t0, horizon, prm, poolAc);
    if (allTrend) {
      for (var ht = 0; ht <= horizon; ht++) push(ht, e0 + slope * ht);
      out.basis = { release: null, inflowSrc: null, issued: null, line: 'trend', text: 'Current trend' };
      return out;
    }
    if (q == null || !inf) return null;
    // Hourly water balance; the volumes of forecast rain and melt are kept to express them in feet.
    var S; try { S = rt.stor(e0); } catch (e) { return null; }
    var vRain = 0, vSnow = 0, parts = {}, partAt = function (h) {
      var dE = function (v) { try { return rt.elev(S) - rt.elev(Math.max(rt.storMin, S - v)); } catch (e) { return 0; } };
      var r = dE(vRain), s = dE(vSnow);
      return { base: round(rt.elev(S) - e0 - r - s), rain: round(r), snow: round(s) };
    };
    push(0, e0);
    for (var h = 1; h <= horizon; h++) {
      var x = inf.f(h - 0.5);
      // Forecast rain / melt in the total: from the rain model, or (NWRFC) the same share of its forecast.
      var share = inf.src === 'nwrfc' && x.base + x.rain + x.snow > 0 ? x.total / (x.base + x.rain + x.snow) : 1;
      vRain += x.rainFut * share * AF; vSnow += x.snowFut * share * AF;
      S += (x.total - q) * AF;
      S = Math.max(rt.storMin, Math.min(rt.storMax, S));
      var wh = wAt(h);
      push(h, wh ? wh * (e0 + slope * h) + (1 - wh) * rt.elev(S) : rt.elev(S));
      if (h === 24 || h === 72 || h === horizon) parts[h === horizon && h !== 24 && h !== 72 ? 'h' : h] = partAt(h);
    }
    if (horizon === 24 || horizon === 72) parts.h = parts[horizon];
    out.parts = parts;
    var when = inf.issued && fHM ? ' ' + fHM.format(new Date(inf.issued)) : '';
    var mText = 'Holds ' + fmtQ(q).toLocaleString('en-US') + ' cfs · ' + (inf.src === 'nwrfc' ? 'NWRFC inflow' + when : inf.hasRain ? 'rain outlook' : 'inflow receding');
    var first = wAt(0) >= 0.5, line = !anyTrend ? 'model' : first ? 'trend+model' : 'model+trend';
    out.basis = { release: fmtQ(q), inflowSrc: inf.src, issued: inf.issued, line: line,
      text: line === 'model' ? mText : line === 'trend+model' ? 'Current trend, then ' + mText.charAt(0).toLowerCase() + mText.slice(1) : mText + ', then current trend' };
    if (inputs.schedule && inputs.schedule.length && inputs.scheduleT0 != null) {
      var sc = inputs.schedule, st0 = inputs.scheduleT0, S2; try { S2 = rt.stor(e0); } catch (e) { S2 = null; }
      if (S2 != null) {
        var alt = [round(e0)];
        for (var k = 1; k <= horizon; k++) {
          var j = Math.round((t0 + (k - 0.5) * HOUR - st0) / HOUR), rel = j < 0 ? q : sc[Math.min(sc.length - 1, j)];
          S2 = Math.max(rt.storMin, Math.min(rt.storMax, S2 + (inf.f(k - 0.5).total - rel) * AF)); alt.push(round(rt.elev(S2)));
        }
        out.scenario = { label: 'Suggested releases', t: out.t.slice(), v: alt };
      }
    }
    return out;
  }
  function round(x) { return Math.round(x * 100) / 100; }
  // Last-24-h pool trend (ft/hr) from a pool record: the reading nearest 24 h before t0 (within 3 h). -> null without one.
  function trendSlope(hist, t0, e0) {
    if (!hist || !hist.t || !hist.t.length) return null;
    var best = null, bd = 3 * HOUR + 1;
    for (var i = 0; i < hist.t.length; i++) { var d = Math.abs(hist.t[i] - (t0 - DAY)); if (d < bd && hist.v[i] != null && isFinite(hist.v[i])) { bd = d; best = i; } }
    return best == null ? null : (e0 - hist.v[best]) / ((t0 - hist.t[best]) / HOUR);
  }

  var cache = null;
  // Browser: the hindcast skill / bands / rain parameters (data/poolfc/skill.json). -> Promise<doc>
  function load(force) {
    if (cache && !force) return cache;
    cache = fetch('data/poolfc/skill.json?t=' + Math.floor(Date.now() / 3600e3), { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('pool forecast skill ' + r.status); return r.json(); });
    cache.catch(function () { cache = null; });
    return cache;
  }

  return { LEADS: LEADS, K_HOURS: K_HOURS, HOLD: HOLD, DEFAULT_RAIN: DEFAULT_RAIN, FC_FRESH_H: FC_FRESH_H, project: project, inflowSeries: inflowSeries, trendSlope: trendSlope, bandAt: bandAt, season: season, meanOver: meanOver, uh: uh, runoffSeries: runoffSeries, load: load };
});
