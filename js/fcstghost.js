/*
 * How the forecasts moved, for display: the rain forecast issued ~24 h ago (ghost bars behind today's), the previous
 * NWRFC inflow issuance (dashed beside the current one) and the previous NWS crest. Reads the archives written by the
 * workflows (data/forecast-archive/rain.json, inflow.json, crests.json; js/fcstvintage.js does the arithmetic).
 * Every function returns null / '' until the archives load, or when they hold nothing to compare.
 * Browser: window.HYDRO.fcstGhost (fires 'hydro:vintage' on document when the archives arrive); Node: module.exports.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  var HOUR = 3600e3, DIR = 'data/forecast-archive/', TTL = 30 * 60000, MIN_IN = 0.1, MIN_CFS = 100, MIN_FT = 0.1;
  var st = { rain: null, inflow: null, crests: null, at: 0, p: null };
  function FV() { return H.fcstVintage; }

  function get(f) {
    if (H.http && H.http.fetchJson) return H.http.fetchJson(DIR + f + '?t=' + Math.floor(Date.now() / TTL), {}, 15000, 1).then(null, function () { return null; });
    if (typeof fetch === 'function') return fetch(DIR + f).then(function (r) { return r.ok ? r.json() : null; }).then(null, function () { return null; });
    return Promise.resolve(null);
  }
  // Loads (or refreshes after 30 min) the three archives. -> Promise of st.
  function load() {
    if (st.p && Date.now() - st.at < TTL) return st.p;
    st.at = Date.now();
    st.p = Promise.all([get('rain.json'), get('inflow.json'), get('crests.json')]).then(function (r) {
      st.rain = r[0]; st.inflow = r[1]; st.crests = r[2];
      if (typeof document !== 'undefined' && typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('hydro:vintage'));
      return st;
    });
    return st.p;
  }
  function set(rain, inflow, crests) { st.rain = rain; st.inflow = inflow; st.crests = crests; st.at = Date.now(); st.p = Promise.resolve(st); }

  // Yesterday's forecast for a basin code: hourly { t, v } (t = end of the hour) for hours ending in (a, b], or null.
  function rainGhost(code, a, b, now) {
    var fv = FV(), iss = fv && st.rain ? fv.pickRain(st.rain, now || Date.now(), 24) : null, v = iss && iss.codes[code];
    if (!v) return null;
    var t = [], out = [];
    for (var j = 0; j < v.length; j++) { var te = iss.t0 + (j + 1) * HOUR; if (te > a && te <= b && v[j] != null) { t.push(te); out.push(v[j]); } }
    return t.length ? { t: t, v: out, at: iss.at } : null;
  }
  // Forecast rain over the next `hours` now minus yesterday's forecast for the same hours (in), or null.
  // series: { CODE: { t, p } } hourly; area: code -> weight (multi-basin sums), optional.
  function rainDelta(codes, series, hours, area, now) {
    var fv = FV();
    if (!fv || !st.rain) return null;
    var c = fv.rainChange(st.rain, series, codes, now || Date.now(), hours, area);
    return c && c.dDay != null ? { d: c.dDay, now: c.now, was: c.dayAgo, at: c.dayAgoAt, hours: hours } : null;
  }
  function sgn(v, d) { var r = Math.pow(10, d), x = Math.round(Math.abs(v) * r) / r; return (v > 0 ? '+' : '−') + x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  // Wording of a rain-forecast change (only when it moved ≥ 0.1 in; else ''), always naming it the FORECAST:
  //   'was'   -> "forecast was 0.49 in yesterday"          (beside "Next 24 h 1.80 in")
  //   'short' -> "fcst was 0.49"                            (Compare cell "0.00→1.80 (fcst was 0.49)")
  //   'move'  -> "forecast raised 0.49 → 1.80 in"           (Overview, a line of its own)
  function rainTag(r, form) {
    if (!r || r.was == null || Math.abs(r.d) < MIN_IN) return '';
    var w = r.was.toFixed(2), n = r.now.toFixed(2);
    if (form === 'short') return 'fcst was ' + w;
    if (form === 'move') return 'forecast ' + (r.d > 0 ? 'raised ' : 'lowered ') + w + ' → ' + n + ' in';
    return 'forecast was ' + w + ' in yesterday';
  }

  // NWRFC previous issuance for a project: { prev: { t, v }, issued, prevIssued, d } (d = change of the peak over the
  // hours both issuances cover), or null.
  function inflowPrev(code) {
    var p = st.inflow && st.inflow.projects && st.inflow.projects[code];
    if (!p || !p.prev || !p.prev.length) return null;
    return { prev: { t: p.prev.map(function (x) { return x[0]; }), v: p.prev.map(function (x) { return x[1]; }) }, issued: p.issued, prevIssued: p.prevIssued, d: p.dPeak == null ? null : p.dPeak, peak: p.peak, prevPeak: p.prevPeak };
  }
  // "NWRFC forecast raised +2,479 cfs vs previous run" (|Δ| ≥ 100 cfs), else ''.
  function inflowTag(r) { return r && r.d != null && Math.abs(r.d) >= MIN_CFS ? 'NWRFC forecast ' + (r.d > 0 ? 'raised ' : 'lowered ') + sgn(r.d, 0) + ' cfs vs previous run' : ''; }

  // NWS crest now vs the previous issuance for a station: { stage, t, prevStage, dStage, … } or null.
  function crest(id) { var fv = FV(); return fv && st.crests ? fv.crestChange(st.crests, id) : null; }
  // "(forecast was 13.2 ft)" when the crest moved ≥ 0.1 ft since the previous issuance, else ''.
  function crestWas(c) { return c && c.prevStage != null && c.dStage != null && Math.abs(c.dStage) >= MIN_FT ? '(forecast was ' + c.prevStage.toFixed(1) + ' ft)' : ''; }

  var api = { load: load, set: set, rainGhost: rainGhost, rainDelta: rainDelta, rainTag: rainTag, inflowPrev: inflowPrev, inflowTag: inflowTag, crest: crest, crestWas: crestWas, _st: st };
  H.fcstGhost = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
