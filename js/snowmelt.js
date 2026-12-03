/*
 * Expected runoff from forecast precipitation and the snowpack: how much of the next 24–72 h of rain reaches
 * each reservoir, how much is held as new snow, and how much melt rain-on-snow adds.
 *
 *   Rain or snow by elevation. Each basin's drainage area is taken as spread evenly between a low and a high
 *     elevation (HYPSO, rounded from topographic maps: dam pool to the high ridges; a rough linear hypsometry).
 *     Snow falls above the snow level, taken as 1,000 ft below the model freezing level (Open-Meteo
 *     freezing_level_height, js/weather.js), the usual Pacific Northwest rule of thumb; rain below it. New snow
 *     is held on the ground, not runoff now.
 *   Rain-on-snow melt. Where it rains on snowpack (NRCS SNOTEL SWE, js/snotel.js: the pack is taken to cover
 *     the basin above the lowest station that has snow), melt is the US Army Corps of Engineers (1956) "Snow
 *     Hydrology" rain-on-snow equation for forested basins, per day:
 *         M = (0.074 + 0.007 · P) · (T − 32) + 0.05   in, with P rain (in/day), T air temperature (°F),
 *     applied hour by hour without the constant, with T at the middle of the rained-on pack from the freezing
 *     level and a 3.5 °F / 1,000 ft lapse rate, capped at the SWE on the ground. The pack holds the first 5 % of
 *     its SWE of that water as liquid before any drains (liquid-water holding capacity: USACE 1956, "Snow
 *     Hydrology", ch. 5, 2–5 %; Colbeck 1972, J. Glaciology 11(63), ~3–5 % by mass), so only the rest runs off.
 *     Check against the late-Nov 2026 McKenzie storm (5–7.5 in of rain at 36–43 °F; stations lost 0.7–0.9 in
 *     SWE): about 1.35 in gross melt, 0.85 in released at a 10-in pack (check.js).
 *   Runoff = (rain + melt) × the basin's runoff ratio (js/runoff.js, default 0.4) over the LOCAL drainage area
 *     (js/weather.js localArea: water from above an upstream dam is that dam's).
 *
 * Planning aid: model precipitation and freezing level, a rough elevation split and a rule-of-thumb melt.
 * Browser: window.HYDRO.snowmelt. Node: module.exports (pure functions).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.snowmelt = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600e3;
  var ACFT_PER_IN_SQMI = 53.33;
  var SNOW_BELOW_FZ = 1000;   // ft: snow level below the freezing level
  var LAPSE = 3.5;            // °F per 1,000 ft
  var WET = 0.01;             // in/hr
  var DEFAULT_RATIO = 0.4;
  var RETAIN = 0.05;          // liquid water held in the pack, share of SWE (USACE 1956: 2–5 %; Colbeck 1972)
  // Elevation range of each basin's drainage area, ft (low = about the full pool, high = the upper ridges).
  var HYPSO = {
    HCR: [1550, 7000], LOP: [930, 6000], DEX: [700, 2500], FAL: [830, 4500], CGR: [1700, 7000], BLU: [1350, 5500],
    FRN: [370, 1500], COT: [790, 2500], DOR: [830, 5500], DET: [1560, 7500], BCL: [1180, 4000], GPR: [1000, 5500], FOS: [640, 4500]
  };
  // SNOTEL basin whose stations stand for the snowpack (js/snotel.js basins). The Santiam has no station in the
  // list: the McKenzie stations (Santiam Jct. is on the divide) stand in. Fern Ridge: low basin, no pack.
  var PACK_BASIN = {
    HCR: 'Middle Fork Willamette', LOP: 'Middle Fork Willamette', DEX: 'Middle Fork Willamette', FAL: 'Middle Fork Willamette',
    CGR: 'McKenzie', BLU: 'McKenzie', COT: 'Coast Fork Willamette', DOR: 'Coast Fork Willamette',
    DET: 'McKenzie', BCL: 'McKenzie', GPR: 'McKenzie', FOS: 'McKenzie', FRN: null
  };

  // 'dry' (< 0.05 in), 'ros' (rain-on-snow adds ≥ 50 ac-ft of melt over ≥ 3 h), 'snow' (more falls as snow than as
  // rain: mostly stored), else 'rain'.
  function kindOf(r) { return r.precipIn < 0.05 ? 'dry' : r.meltAcft >= 50 && r.rosHours >= 3 ? 'ros' : r.snowIn > r.rainIn ? 'snow' : 'rain'; }

  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }

  /*
   * Snowpack for a basin from SNOTEL: stations [{ triplet, elevFt }] and data { triplet: { swe: { v[] } } }.
   * -> { swe (mean in over the stations with snow), lo (ft, lowest station with ≥ 0.1 in), n } or null (no snow).
   */
  function pack(stations, data) {
    var sum = 0, n = 0, lo = null;
    (stations || []).forEach(function (st) {
      var o = data && data[st.triplet], v = o && o.swe && o.swe.v.length ? o.swe.v[o.swe.v.length - 1] : null;
      if (v == null || !(v >= 0.1)) return;
      sum += v; n++;
      if (lo == null || st.elevFt < lo) lo = st.elevFt;
    });
    return n ? { swe: sum / n, lo: lo, n: n } : null;
  }

  /*
   * Outlook for one basin over (now, now + hours]. s: hourly { t[], p[] (in), fz[] (ft), temp[] (°F) };
   * opts: { code, area (sq mi, local), ratio, pack: { swe, lo } | null, elev: [lo, hi] (default HYPSO[code]) }.
   * -> { hours, precipIn, rainIn, snowIn (basin-mean in), meltIn (in at the pack), meltBasinIn, rosHours,
   *      runoffAcft, rainRunoffAcft, meltAcft, storedAcft, ratio, kind: 'dry' | 'rain' | 'snow' | 'ros' }
   */
  function outlook(s, now, hours, opts) {
    var e = opts.elev || HYPSO[opts.code] || [500, 5000], lo = e[0], hi = e[1], span = hi - lo;
    var area = opts.area || 0, ratio = opts.ratio > 0 ? opts.ratio : DEFAULT_RATIO, pk = opts.pack && opts.pack.swe > 0 ? opts.pack : null;
    var r = { hours: hours, precipIn: 0, rainIn: 0, snowIn: 0, meltIn: 0, meltBasinIn: 0, rosHours: 0, ratio: ratio };
    if (s && s.t) {
      for (var i = 0; i < s.t.length; i++) {
        if (s.t[i] <= now || s.t[i] > now + hours * HOUR) continue;
        var p = s.p[i] || 0, fz = s.fz ? s.fz[i] : null;
        if (fz == null || !isFinite(fz)) fz = s.temp && s.temp[i] != null ? lo + (s.temp[i] - 32) / LAPSE * 1000 : hi;   // no freezing level: from the temperature near the dam
        var sl = fz - SNOW_BELOW_FZ, fRain = clamp((sl - lo) / span, 0, 1);
        r.precipIn += p; r.rainIn += p * fRain; r.snowIn += p * (1 - fRain);
        // Rain on the pack: the band from the bottom of the pack up to the snow level.
        if (pk && p >= WET && r.meltIn < pk.swe) {
          var zb = Math.max(pk.lo, lo), zt = Math.min(sl, hi);
          if (zt > zb) {
            var T = 32 + LAPSE * (fz - (zb + zt) / 2) / 1000;
            if (T > 32) {
              var m = Math.min(pk.swe - r.meltIn, (0.074 / 24 + 0.007 * p) * (T - 32));
              r.meltIn += m; r.meltBasinIn += m * (zt - zb) / span; r.rosHours++;
            }
          }
        }
      }
    }
    // Liquid-water holding capacity: the pack keeps the first RETAIN × SWE of melt as liquid before any drains out.
    r.meltGrossIn = r.meltIn;
    if (pk && r.meltIn > 0) {
      var out = Math.max(0, r.meltIn - RETAIN * pk.swe), k = out / r.meltIn;
      r.meltIn = out; r.meltBasinIn *= k;
    }
    var v = area * ACFT_PER_IN_SQMI;
    r.rainRunoffAcft = r.rainIn * v * ratio;
    r.meltAcft = r.meltBasinIn * v * ratio;
    r.runoffAcft = r.rainRunoffAcft + r.meltAcft;
    r.storedAcft = r.snowIn * v;
    r.kind = kindOf(r);
    return r;
  }

  // Sum of outlooks (same window). -> totals like outlook(); inches are area-weighted means.
  function total(list) {
    var t = { precipIn: 0, rainIn: 0, snowIn: 0, meltBasinIn: 0, meltIn: 0, runoffAcft: 0, rainRunoffAcft: 0, meltAcft: 0, storedAcft: 0, area: 0, rosHours: 0 }, w = 0;
    list.forEach(function (x) {
      if (!x || !x.o) return;
      var a = x.area || 0, o = x.o;
      ['precipIn', 'rainIn', 'snowIn', 'meltBasinIn'].forEach(function (k) { t[k] += a * o[k]; });
      ['runoffAcft', 'rainRunoffAcft', 'meltAcft', 'storedAcft'].forEach(function (k) { t[k] += o[k]; });
      t.meltIn = Math.max(t.meltIn, o.meltIn); t.rosHours = Math.max(t.rosHours, o.rosHours);
      w += a;
    });
    if (w) ['precipIn', 'rainIn', 'snowIn', 'meltBasinIn'].forEach(function (k) { t[k] /= w; });
    t.area = w;
    t.kind = kindOf(t);
    return t;
  }

  return { RETAIN: RETAIN, HYPSO: HYPSO, PACK_BASIN: PACK_BASIN, SNOW_BELOW_FZ: SNOW_BELOW_FZ, LAPSE: LAPSE, DEFAULT_RATIO: DEFAULT_RATIO, ACFT_PER_IN_SQMI: ACFT_PER_IN_SQMI,
    pack: pack, outlook: outlook, total: total };
});
