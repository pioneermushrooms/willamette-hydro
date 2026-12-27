/*
 * Short-range "trend" inflow forecast: where the inflow goes over the next hours from its recent trajectory and the
 * basin rain already fallen (plus the next hours' forecast rain), for the dams' trend card next to the NWRFC-based pool
 * forecast (js/poolfc.js). Short and honest: it stops at the per-dam horizon where the backtest beat persistence.
 *
 *   forecast(params, code, inflow, rain, now, opts) -> { t[], v[], lo[], hi[] (cfs, hourly from the last whole hour),
 *     horizon (h), q0, issued } | null
 *       params: data/trendfc/params.json (scripts/trendfc-fit.js); inflow: { t, v } computed inflow readings (≥ 48 h);
 *       rain: { t[] (hour end, ms), p[] (in, basin mean) } covering 48 h back and the forecast ahead (js/weather.js).
 *       opts.upstream: { t, v } the upstream dam's release (UP[code]: LOP <- HCR …), 60 h back plus its issued schedule
 *       ahead; without it the upstream terms read 'no change'. opts.gauge: { t, v } the summed flow of the USGS gauges in
 *       params.projects[code].gauge.sites (FAL: Winberry Creek), ≥ 12 h back; required where the fit used them.
 *   pool(rating, pool0, outCfs, fc) -> { t[], v[], lo[], hi[] } ft: the same mass balance as poolfc (release held).
 *
 * Model (per dam and lead L, fitted on the 2014– hourly history; Q = 3-h mean inflow, as computed inflow is noisy hour to
 *   hour): ΔQ = Q(t0 + L) − Q(t0) = a ridge regression on the level, the slope of the W-h mean (W = params win: 3, 6
 *   or 12 h) over the last W h and the W h before, the departure from the 48-h mean, the 12-h slope of the 3-h mean (slow sustained rises), for the dams below
 *   another (UP: LOP, DEX, BCL, FOS) the upstream release's change over the last 6 h and its scheduled change by the lead, the basin rain fallen 0–3 / 3–6 /
 *   6–12 / 12–24 / 24–48 h back and the forecast rain over the next L h (inches), the rain terms also × the level in
 *   1,000 cfs capped at params cap (the fit's 99th percentile: wetter basin, more runoff, no extrapolation). params set 'rain' = trajectory terms left out (zero
 *   coefficients) where they hurt. The change is clamped to the range seen in the history (no runaway extrapolation).
 *   Band: 10th–90th percentile of actual / forecast (params ratio, multiplicative: it scales with the line and stays
 *   above 0), per lead; a storm band (ratioStorm) when ≥ 0.25 in fell over the last 12 h or is forecast within the lead.
 *   Its lower edge never goes below the current inflow × params floor (the fastest recession seen at that lead).
 *   The hour slots end at the newest reading, so the latest partial hour is used.
 * Pure; ES5 (window.HYDRO.trendfc and module.exports).
 */
(function (root) {
  'use strict';
  var HOUR = 3600e3;
  var CODES = ['HCR', 'LOP', 'FAL', 'CGR', 'BLU', 'FRN', 'COT', 'DOR', 'DET', 'GPR', 'DEX', 'BCL', 'FOS'];
  var UP = { LOP: 'HCR', DEX: 'LOP', BCL: 'DET', FOS: 'GPR' };   // the dam whose release flows into each of these
  // Measured USGS inflow gauges above a pool (sum × basin area / gauged area): a steadier view of the inflow than
  // USACE's computed series. Fall Creek: Winberry Creek near Lowell (Fall Creek near Lowell has no data since 2014).
  var GAUGES = { FAL: { sites: ['14150800'], area: 43.9, basin: 184 } };
  var LEADS = [3, 6, 9, 12, 18, 24];
  var BINS = [[0, 3], [3, 6], [6, 12], [12, 24], [24, 48]];
  var FLOOR = 100;   // cfs: the scale of the relative change never below this (computed inflow can be ≤ 0)
  var FEATS = [{ id: 'level', kind: 'level' }, { id: 'slope', kind: 'slope' }, { id: 'slopePrev', kind: 'slope' }, { id: 'vs48', kind: 'level' }, { id: 'slope12', kind: 'slope' }];
  BINS.forEach(function (b) { FEATS.push({ id: 'rain' + b[0] + '_' + b[1], kind: 'past' }); });
  BINS.forEach(function (b) { FEATS.push({ id: 'rainW' + b[0] + '_' + b[1], kind: 'past' }); });
  FEATS.push({ id: 'fcRain', kind: 'future' }, { id: 'fcRainW', kind: 'future' });
  FEATS.push({ id: 'upPast', kind: 'past' }, { id: 'upFuture', kind: 'future' });   // the upstream schedule counts as a forecast
  FEATS.push({ id: 'gVsQ', kind: 'past' }, { id: 'gSlope', kind: 'past' }, { id: 'gSlopePrev', kind: 'past' });   // gauge-implied inflow − computed; its 3-h slopes

  // Spikes in USACE's computed inflow (glitches of ±100,000 cfs in some years) -> null: a value further than
  // max(2,000 cfs, 2 × |median|) from the median of its neighbours within 3 h. Returns a copy.
  function clean(q) {
    var out = q.slice();
    for (var k = 0; k < q.length; k++) {
      if (q[k] == null) continue;
      var nb = [];
      for (var j = k - 3; j <= k + 3; j++) if (j !== k && j >= 0 && j < q.length && q[j] != null) nb.push(q[j]);
      if (nb.length < 2) continue;
      nb.sort(function (x, y) { return x - y; });
      var med = nb.length % 2 ? nb[(nb.length - 1) / 2] : (nb[nb.length / 2 - 1] + nb[nb.length / 2]) / 2;
      if (Math.abs(q[k] - med) > Math.max(500, 2 * Math.abs(med))) out[k] = null;
    }
    return out;
  }
  // Mean of the W hours ending at i (null if any is missing).
  function meanW(q, i, W) { var s = 0; for (var k = i - W + 1; k <= i; k++) { if (k < 0 || q[k] == null) return null; s += q[k]; } return s / W; }
  function sum(p, a, b) { var s = 0; for (var k = a; k <= b; k++) { if (p[k] == null) return null; s += p[k]; } return s; }
  /*
   * Features at hour index i for lead L from hourly inflow q[] and rain p[] (slot k = the hour ending at k; p beyond i
   * is the forecast). -> { v[] (FEATS order), q0, rising } | null when data are missing.
   */
  function featuresAt(q, p, i, L, win, cap, u, g) {
    var W = win || 3;
    if (i < 48 || q[i] == null) return null;
    var qs = meanW(q, i, W), q3 = meanW(q, i - W, W), q6 = meanW(q, i - 2 * W, W);
    if (qs == null || q3 == null || q6 == null) return null;
    var s48 = 0, m = 0;
    for (var k = i - 47; k <= i; k++) if (q[k] != null) { s48 += q[k]; m++; }
    if (m < 36) return null;
    var q0 = meanW(q, i, 3); if (q0 == null) return null;
    // wetness proxy for the rain terms: the level in 1,000 cfs, capped at the fit's 99th percentile (no extrapolation)
    var q12 = meanW(q, i - 12, 3); if (q12 == null) return null;
    var base = Math.max(FLOOR, q0), w = Math.max(0, Math.min(cap || Infinity, qs)) / 1000, v = [qs, (qs - q3) / W, (q3 - q6) / W, qs - s48 / m, (q0 - q12) / 12], past = [];
    for (var b = 0; b < BINS.length; b++) { var r = sum(p, i - BINS[b][1] + 1, i - BINS[b][0]); if (r == null) return null; past.push(r); }
    past.forEach(function (r) { v.push(r); });
    past.forEach(function (r) { v.push(r * w); });
    var f = sum(p, i + 1, i + L); if (f == null) f = 0;
    v.push(f, f * w);
    // Upstream release u[] (dams below another: UP), same slots, the issued schedule beyond i (held where missing):
    // its change over the last 6 h, and its mean over (L − 6 h, L] less now (what arrives around the lead).
    var up0 = u ? meanW(u, i, 3) : null, up6 = u ? meanW(u, i - 6, 3) : null, uf = 0;
    if (up0 != null) { var last = up0, su = 0; for (var e = i + 1; e <= i + L; e++) { if (u[e] != null) last = u[e]; if (e > i + L - 6) su += last; } uf = su / Math.min(6, L) - up0; }
    v.push(up0 != null && up6 != null ? up0 - up6 : 0, uf);
    // Gauge-implied inflow g[] (scaled, same slots): its departure from the computed inflow and its slopes (0 without).
    var g0 = g ? meanW(g, i, 3) : null, g3 = g ? meanW(g, i - 3, 3) : null, g6 = g ? meanW(g, i - 6, 3) : null;
    if (g0 != null && g3 != null && g6 != null) v.push(g0 - q0, g0 - g3, g3 - g6); else v.push(0, 0, 0);
    var r12 = sum(p, i - 11, i);
    // rising limb (the same for every W): rain ≥ 0.25 in over 12 h and the 3-h mean rising faster than 3 h before
    var a3 = meanW(q, i - 3, 3), b3 = meanW(q, i - 6, 3);
    return { v: v, q0: q0, base: base, storm: (r12 != null && r12 >= 0.25) || f >= 0.25, rising: r12 != null && r12 >= 0.25 && a3 != null && b3 != null && q0 - a3 > 0 && q0 - a3 > a3 - b3 };
  }
  // Range of the change relative to the level: [0.1 %, 99.9 %] of the history (ratios = ΔQ / max(Q, FLOOR)).
  function limits(ratios) {
    var a = ratios.filter(function (x) { return isFinite(x); }).sort(function (x, y) { return x - y; });
    if (!a.length) return [-1, 1];
    return [a[Math.floor(0.001 * (a.length - 1))], a[Math.ceil(0.999 * (a.length - 1))]];
  }
  // q0 + the change dq, dq / max(q0, FLOOR) clamped to lim.
  function clamp(q0, dq, lim) {
    var base = Math.max(FLOOR, q0);
    return Math.max(0, q0 + Math.max(lim[0] * base, Math.min(lim[1] * base, dq)));
  }
  // Hourly means of readings over (h − 1 h, h] for whole hours h in [from, to]: array aligned to `from`.
  function hourlyMeans(s, from, to) {
    var out = [], k = 0;
    for (var h = from; h <= to; h += HOUR) {
      while (k < s.t.length && s.t[k] <= h - HOUR) k++;
      var a = 0, m = 0;
      for (var j = k; j < s.t.length && s.t[j] <= h; j++) if (s.v[j] != null && isFinite(s.v[j])) { a += s.v[j]; m++; }
      out.push(m ? a / m : null);
    }
    return out;
  }
  function forecast(params, code, inflow, rain, now, opts) {
    var pp = params && params.projects && params.projects[code];
    if (!pp || !pp.horizon || !inflow || !inflow.t || !inflow.t.length || !rain || !rain.t) return null;
    // Hour slots end at the newest reading (not the last whole hour): a fast rise in the latest 15-min readings counts.
    var hEnd = Math.min(now, inflow.t[inflow.t.length - 1]);
    if (now - hEnd > 3 * HOUR) return null;
    var from = hEnd - 60 * HOUR, q = clean(hourlyMeans(inflow, from, hEnd)), i = q.length - 1, n = i + 1 + pp.horizon, p = [];
    for (var k = 0; k < n; k++) p.push(null);
    // each rain hour goes to the slot holding its end
    for (var r = 0; r < rain.t.length; r++) { var kk = Math.ceil((rain.t[r] - from) / HOUR - 1e-9); if (kk >= 0 && kk < n && rain.p[r] != null) p[kk] = rain.p[r]; }
    for (var z = i + 1; z < n; z++) if (p[z] == null) p[z] = 0;   // no forecast: no rain assumed
    // The parameters' feature list (params.feats; this module's FEATS when absent): older fits keep working; a feature
    // this module does not know -> no line.
    // opts.upstream { t, v }: the upstream dam's release record and its issued schedule ahead (LOP: Hills Creek)
    var us = opts && opts.upstream, u = null;
    if (us && us.t && us.t.length) { u = hourlyMeans(us, from, from + (n - 1) * HOUR); }
    // opts.gauge { t, v }: the summed flow of params.projects[code].gauge.sites (USGS), scaled here to the basin
    var gs = opts && opts.gauge, gg = null, gp = pp.gauge;
    if (gp && gs && gs.t && gs.t.length) gg = hourlyMeans(gs, from, hEnd).map(function (x) { return x == null ? null : x * gp.basin / gp.area; });
    if (gp && !gg) return null;   // fitted with the gauge: no line without it
    var ids = FEATS.map(function (f) { return f.id; }), idx = (params.feats || ids).map(function (id) { return ids.indexOf(id); });
    if (idx.indexOf(-1) >= 0) return null;
    var pts = [{ L: 0, v: null, lo: null, hi: null }];
    var q0 = null;
    for (var a = 0; a < LEADS.length && LEADS[a] <= pp.horizon; a++) {
      var L = LEADS[a], c = pp.leads[L], x = featuresAt(q, p, i, L, pp.win, pp.cap, u, gg);
      if (!c || !x || c.coef.length !== idx.length + 1) return null;
      q0 = x.q0;
      var dq = c.coef[0]; for (var j = 0; j < idx.length; j++) dq += c.coef[j + 1] * x.v[idx[j]];
      var v = clamp(x.q0, dq, c.lim);
      var bd = x.storm && c.bandStorm ? c.bandStorm : c.band, br = x.storm && c.ratioStorm ? c.ratioStorm : c.ratio;
      // ratio: p10 / p90 of actual / forecast (scales with the line, never below 0); older params: band × level
      var pt = br ? { L: L, v: v, lo: v * br[0], hi: v * br[1] } : { L: L, v: v, lo: Math.max(0, v + bd[0] * x.base), hi: Math.max(0, v + bd[1] * x.base) };
      if (c.floor != null) pt.lo = Math.min(v, Math.max(pt.lo, x.q0 * c.floor));   // not below the fastest recession seen from the current inflow
      pts.push(pt);
    }
    if (q0 == null) return null;
    pts[0].v = pts[0].lo = pts[0].hi = q0;
    var out = { t: [], v: [], lo: [], hi: [], horizon: pts[pts.length - 1].L, q0: q0, issued: hEnd };
    for (var hh = 0; hh <= out.horizon; hh++) {
      var b2 = 1; while (pts[b2].L < hh) b2++;
      var A = pts[b2 - 1], B = pts[b2], f2 = (hh - A.L) / (B.L - A.L);
      out.t.push(hEnd + hh * HOUR);
      ['v', 'lo', 'hi'].forEach(function (key) { out[key].push(Math.round(A[key] + f2 * (B[key] - A[key]))); });
    }
    return out;
  }
  // Pool line from the trend inflow: storage += (in − out) per hour through the elevation–storage rating { xs (ft), ys (ac-ft) }.
  function interp(xs, ys, x) {
    if (x <= xs[0]) return ys[0] + (x - xs[0]) * (ys[1] - ys[0]) / (xs[1] - xs[0]);
    for (var k = 1; k < xs.length; k++) if (xs[k] >= x) return ys[k - 1] + (x - xs[k - 1]) * (ys[k] - ys[k - 1]) / (xs[k] - xs[k - 1]);
    var m = xs.length - 1; return ys[m] + (x - xs[m]) * (ys[m] - ys[m - 1]) / (xs[m] - xs[m - 1]);
  }
  function pool(rating, pool0, outCfs, fc) {
    if (!rating || !rating.xs || rating.xs.length < 2 || pool0 == null || outCfs == null || !fc) return null;
    var CFS_H = 3600 / 43560, s0 = interp(rating.xs, rating.ys, pool0), res = { t: fc.t.slice(), v: [], lo: [], hi: [] };
    ['v', 'lo', 'hi'].forEach(function (key) {
      var s = s0, arr = res[key];
      for (var k = 0; k < fc.t.length; k++) {
        if (k) s += ((fc[key][k - 1] + fc[key][k]) / 2 - outCfs) * CFS_H;
        arr.push(Math.round(interp(rating.ys, rating.xs, s) * 100) / 100);
      }
    });
    return res;
  }
  var api = { CODES: CODES, UP: UP, GAUGES: GAUGES, LEADS: LEADS, FEATS: FEATS, FLOOR: FLOOR, featuresAt: featuresAt, clean: clean, meanW: meanW, limits: limits, clamp: clamp, hourlyMeans: hourlyMeans, forecast: forecast, pool: pool };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.HYDRO = root.HYDRO || {}; root.HYDRO.trendfc = api; }
})(typeof self !== 'undefined' ? self : this);
