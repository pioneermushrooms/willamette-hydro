/*
 * Forecast vintages: how a forecast has changed since it was last issued.
 *
 * Rain (Open-Meteo basin rain, js/weather.js): one issuance per 6-hour model cycle is kept in
 * data/forecast-archive/rain.json — hourly basin rain for the next 168 h per project basin — for about two days, so the
 * page and the alerts can compare this forecast with the previous cycle's and with the one issued 24 h ago over the same
 * valid hours ("McKenzie next 72 h: 1.9 in, was 1.2 yesterday, +0.7").
 * NWS crests (js/nwps.js): the forecast crest of each issuance per gauge, data/forecast-archive/crests.json.
 *
 *   slotOf(t)                                   model cycle (UTC 00/06/12/18) assumed out by time t (4 h after the run)
 *   addRain(arc, now, series)                   store this cycle's issuance once -> { arc, added }
 *   pickRain(arc, now, back)                    issuance to compare with: back 'cycle' (the previous cycle) or hours
 *   issueSum(issue, codes, a, b, area)          area-weighted basin rain (in) for hours ending in (a, b]
 *   rainChange(arc, series, codes, now, hours, area)  { now, prev, dayAgo, dPrev, dDay, prevAt, dayAgoAt }
 *   addCrest(arc, id, issued, peak)             store a gauge's crest for a new NWS issuance
 *   crestChange(arc, id)                        { stage, t, prevStage, prevT, issued, prevIssued, dStage }
 * Times epoch ms; rain in inches; stage ft.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HYDRO = root.HYDRO || {};
  root.HYDRO.fcstVintage = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var HOUR = 3600e3, SLOT = 6 * HOUR, DELAY = 4 * HOUR, HOURS = 168, KEEP = 54 * HOUR, CREST_KEEP = 8;

  function slotOf(t) { return Math.floor((t - DELAY) / SLOT) * SLOT; }
  function r2(v) { return Math.round(v * 100) / 100; }

  // Sum of an hourly {t, p} series over hours ending in (a, b].
  function seriesSum(s, a, b) {
    var tot = 0;
    if (!s || !s.t) return null;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b && s.p[i] != null) tot += s.p[i];
    return tot;
  }

  /*
   * Store this cycle's rain forecast (series: { CODE: {t, p} } hourly, p = rain in the hour ending at t) unless the cycle
   * is already stored. An issuance: { slot, at, t0, codes: { CODE: [in, hour ending t0 + 1 h … t0 + 168 h] } }.
   * Issuances older than ~54 h are dropped (enough for "24 h ago" and the previous cycle).
   */
  function addRain(arc, now, series) {
    arc = arc && arc.issues ? arc : { issues: [] };
    var slot = slotOf(now), have = arc.issues.some(function (x) { return x.slot === slot; });
    var keep = arc.issues.filter(function (x) { return now - x.at <= KEEP; });
    if (have) return { arc: { issues: keep }, added: false };
    var t0 = Math.floor(now / HOUR) * HOUR, codes = {}, any = false;
    Object.keys(series || {}).forEach(function (c) {
      var s = series[c], v = [];
      if (!s || !s.t) return;
      var byT = {};
      for (var i = 0; i < s.t.length; i++) byT[s.t[i]] = s.p[i];
      for (var k = 1; k <= HOURS; k++) { var x = byT[t0 + k * HOUR]; v.push(x == null ? null : r2(x)); }
      if (v.some(function (x) { return x != null; })) { codes[c] = v; any = true; }
    });
    if (!any) return { arc: { issues: keep }, added: false };
    keep.push({ slot: slot, at: now, t0: t0, codes: codes });
    keep.sort(function (a, b) { return a.at - b.at; });
    return { arc: { issues: keep }, added: true };
  }

  // The issuance to compare with: 'cycle' -> the latest from an earlier cycle than now's; hours -> the latest issued at
  // least that many hours ago (an hour's slack).
  function pickRain(arc, now, back) {
    var list = (arc && arc.issues) || [], best = null, slot = slotOf(now);
    list.forEach(function (x) {
      var ok = back === 'cycle' ? x.slot < slot : x.at <= now - (back - 1) * HOUR;
      if (ok && (!best || x.at > best.at)) best = x;
    });
    return best;
  }

  // Area-weighted basin rain (in) of an issuance for hours ending in (a, b]; null when the window is not covered.
  function issueSum(issue, codes, a, b, area) {
    if (!issue) return null;
    var w = 0, tot = 0;
    codes.forEach(function (c) {
      var v = issue.codes[c];
      if (!v) return;
      var k = area ? area(c) : 1, s = 0, n = 0;
      for (var j = 0; j < v.length; j++) {
        var te = issue.t0 + (j + 1) * HOUR;
        if (te > a && te <= b) { n++; if (v[j] != null) s += v[j]; }
      }
      if (n < Math.round((b - a) / HOUR) - 1) return;   // window not covered by this issuance
      w += k; tot += k * s;
    });
    return w ? tot / w : null;
  }

  // The basin's rain over the next `hours` now vs the previous cycle and vs 24 h ago, over the same valid hours.
  function rainChange(arc, series, codes, now, hours, area) {
    var a = Math.floor(now / HOUR) * HOUR, b = a + hours * HOUR, w = 0, tot = 0;
    codes.forEach(function (c) { var s = seriesSum(series && series[c], a, b); if (s == null) return; var k = area ? area(c) : 1; w += k; tot += k * s; });
    if (!w) return null;
    var cur = tot / w, pc = pickRain(arc, now, 'cycle'), pd = pickRain(arc, now, 24);
    var prev = issueSum(pc, codes, a, b, area), day = issueSum(pd, codes, a, b, area);
    return {
      hours: hours, now: r2(cur), prev: prev == null ? null : r2(prev), dayAgo: day == null ? null : r2(day),
      dPrev: prev == null ? null : r2(cur - prev), dDay: day == null ? null : r2(cur - day),
      prevAt: pc ? pc.at : null, dayAgoAt: pd ? pd.at : null
    };
  }

  // NWS crest per issuance: arc { gauges: { id: [{ issued, t, stage, flow }] } } (latest last, CREST_KEEP kept).
  function addCrest(arc, id, issued, peak) {
    arc = arc && arc.gauges ? arc : { gauges: {} };
    if (!issued || !peak || peak.stage == null) return { arc: arc, added: false };
    var list = arc.gauges[id] || [];
    if (list.some(function (x) { return x.issued === issued; })) return { arc: arc, added: false };
    list = list.concat([{ issued: issued, t: peak.t, stage: r2(peak.stage), flow: peak.flow == null ? null : Math.round(peak.flow) }]).sort(function (a, b) { return a.issued - b.issued; }).slice(-CREST_KEEP);
    arc.gauges[id] = list;
    return { arc: arc, added: true };
  }
  function crestChange(arc, id) {
    var list = arc && arc.gauges && arc.gauges[id];
    if (!list || !list.length) return null;
    var c = list[list.length - 1], p = list.length > 1 ? list[list.length - 2] : null;
    return { stage: c.stage, t: c.t, issued: c.issued, prevStage: p ? p.stage : null, prevT: p ? p.t : null, prevIssued: p ? p.issued : null, dStage: p ? r2(c.stage - p.stage) : null };
  }

  return { HOUR: HOUR, HOURS: HOURS, slotOf: slotOf, seriesSum: seriesSum, addRain: addRain, pickRain: pickRain, issueSum: issueSum, rainChange: rainChange, addCrest: addCrest, crestChange: crestChange };
});
