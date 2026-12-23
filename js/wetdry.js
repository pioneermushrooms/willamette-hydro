/*
 * Wet or dry year (not the conservation-season designation, which is js/wateryear.js): water-year-to-date (from Oct 1) vs normal, per sub-basin and basin-wide.
 *   precip  basin precipitation (Open-Meteo ERA5 archive at js/weather.js basin points) vs its WY1991–2020 mean to date
 *   runoff  inflow volume to date at unregulated gauges above the reservoirs (USGS daily means; NRCS reservoir-inflow
 *           records for Fall Creek, Cottage Grove, Dorena) vs the WY1991–2020 mean to date
 *   swe     SNOTEL snow water equivalent today vs the NRCS 1991–2020 median for the day (only once the median is ≥ 2 in)
 *   wsf     NRCS water supply forecast, Apr–Sep volume at 50 % exceedance vs its normal (issued Jan–Jun)
 * The verdict averages the parts that are available. Built by scripts/wetdry.js -> data/wetdry/latest.json.
 * Browser: window.HYDRO.wetdry. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.HYDRO = root.HYDRO || {}).wetdry = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 864e5, CFSDAY_KAF = 1.9835 / 1000;
  // Percent of normal: below `dry` dry, below `below` below normal, above `wet` wet, else normal.
  var THRESH = { dry: 75, below: 90, wet: 110 };
  var SWE_MIN_MEDIAN = 2;   // in: station-mean median SWE below this (early season) leaves snow out of the verdict
  var NORMAL_WYS = [1991, 2020];
  // Sub-basins. area: sq mi above the dams (js/weather.js); projects: whose basin points give precipitation;
  // runoff: unregulated inflow gauges ({ id, src: 'usgs' | 'awdb' }); snotel: station triplets; wsf: NRCS forecast points.
  var SUBS = [
    { code: 'MF', name: 'Middle Fork', area: 1180, projects: ['HCR', 'LOP', 'FAL'],
      runoff: [{ id: '14151000', src: 'awdb', name: 'Fall Creek Reservoir inflow' }],
      snotel: ['388:OR:SNTL', '729:OR:SNTL', '710:OR:SNTL'], wsf: ['14145500:OR:USGS', '14150000:OR:USGS'] },
    { code: 'CF', name: 'Coast Fork', area: 369, projects: ['COT', 'DOR'],
      runoff: [{ id: '14153500', src: 'awdb', name: 'Cottage Grove Lake inflow' }, { id: '14155500', src: 'awdb', name: 'Dorena Lake inflow' }],
      snotel: ['529:OR:SNTL'], wsf: [] },
    { code: 'MCK', name: 'McKenzie', area: 296, projects: ['CGR', 'BLU'],
      runoff: [{ id: '14159200', src: 'usgs', name: 'South Fork McKenzie above Cougar' }, { id: '14161500', src: 'usgs', name: 'Lookout Creek' }],
      snotel: ['719:OR:SNTL', '619:OR:SNTL', '1166:OR:SNTL', '733:OR:SNTL', '526:OR:SNTL'],
      wsf: ['14162500:OR:USGS', '14159500:OR:USGS', '14158850:OR:USGS', '14162200:OR:USGS'] },
    { code: 'LT', name: 'Long Tom', area: 252, projects: ['FRN'],
      runoff: [{ id: '14166500', src: 'usgs', name: 'Long Tom near Noti' }], snotel: [], wsf: [] },
    { code: 'SAN', name: 'Santiam', area: 945, projects: ['DET', 'BCL', 'GPR', 'FOS'],
      runoff: [{ id: '14178000', src: 'usgs', name: 'North Santiam below Boulder Creek' }, { id: '14179000', src: 'usgs', name: 'Breitenbush River' },
        { id: '14185900', src: 'usgs', name: 'Quartzville Creek' }, { id: '14185000', src: 'usgs', name: 'South Santiam below Cascadia' }],
      snotel: ['614:OR:SNTL', '434:OR:SNTL', '552:OR:SNTL', '584:OR:SNTL'],
      wsf: ['14181500:OR:USGS', '14183000:OR:USGS', '14186100:OR:USGS', '14186600:OR:USGS', '14187500:OR:USGS'] }
  ];
  var ALL_WSF = ['14191000:OR:USGS'];   // basin-wide: Willamette at Salem

  function ymd(t) { return new Date(t).toISOString().slice(0, 10); }
  function dayMs(d) { return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)); }
  // Water year of a date (WY 2027 runs 2026-10-01 to 2027-09-30).
  function wyOf(d) { return +d.slice(0, 4) + (+d.slice(5, 7) >= 10 ? 1 : 0); }
  function wyStart(wy) { return (wy - 1) + '-10-01'; }
  // Day of the water year, 0 on Oct 1.
  function dayIndex(d) { return Math.round((dayMs(d) - dayMs(wyStart(wyOf(d)))) / DAY); }
  function pct(a, b) { return a != null && b > 0 ? Math.round(100 * a / b) : null; }
  function verdict(p) { return p == null ? null : p < THRESH.dry ? 'dry' : p < THRESH.below ? 'below normal' : p > THRESH.wet ? 'wet' : 'normal'; }

  // Cumulative daily values of one water year to day index n (inclusive) from { 'YYYY-MM-DD': v }.
  // fill 'zero' (precipitation) or 'prev' (flow: a missing day repeats the day before): null when more than 5 % of the
  // days (and more than 2) are missing. fill 'dry' (an intermittent creek that reports nothing while dry): missing = 0, no limit.
  function cumulate(byDay, wy, n, fill) {
    var t0 = dayMs(wyStart(wy)), out = new Array(n + 1), s = 0, prev = null, miss = 0;
    for (var i = 0; i <= n; i++) {
      var v = byDay[ymd(t0 + i * DAY)];
      if (v == null || !isFinite(v)) { miss++; v = fill === 'prev' ? prev : 0; }   // 'zero' and 'dry': 0
      if (v != null) { s += v; prev = v; }
      out[i] = s;
    }
    return fill !== 'dry' && miss > 2 && miss > 0.05 * (n + 1) ? null : out;
  }
  // Mean cumulative curve (366 days) over the normal water years; a year counts where it is complete to that day.
  function normalCurve(byDay, fill) {
    var sum = new Array(366), cnt = new Array(366), i, wy;
    for (i = 0; i < 366; i++) { sum[i] = 0; cnt[i] = 0; }
    for (wy = NORMAL_WYS[0]; wy <= NORMAL_WYS[1]; wy++) {
      var c = cumulate(byDay, wy, 364, fill);
      if (!c) continue;
      for (i = 0; i < 366; i++) { sum[i] += c[Math.min(i, 364)]; cnt[i]++; }
    }
    var out = new Array(366);
    for (i = 0; i < 366; i++) out[i] = cnt[i] >= 20 ? Math.round(sum[i] / cnt[i] * 100) / 100 : null;
    return out;
  }
  // Daily mean of several { day: v } maps (days where every map has a value).
  function meanByDay(maps) {
    var out = {};
    if (!maps.length) return out;
    Object.keys(maps[0]).forEach(function (d) {
      var s = 0;
      for (var i = 0; i < maps.length; i++) { var v = maps[i][d]; if (v == null || !isFinite(v)) return; s += v; }
      out[d] = s / maps.length;
    });
    return out;
  }
  // Last day (YYYY-MM-DD) with a value in every map, not after `until`.
  function lastCommon(maps, until) {
    var best = null;
    if (!maps.length) return null;
    Object.keys(maps[0]).forEach(function (d) {
      if (d > until || (best && d <= best)) return;
      for (var i = 0; i < maps.length; i++) if (maps[i][d] == null) return;
      best = d;
    });
    return best;
  }
  // Precipitation part: daily basin-mean precip map + its normal curve -> { in, normalIn, pct, through }.
  function precipPart(byDay, normal, today) {
    var through = lastCommon([byDay], today);
    if (!through || !normal || wyOf(through) !== wyOf(today)) return null;
    var n = dayIndex(through), c = cumulate(byDay, wyOf(through), n, 'zero');
    if (!c || normal[n] == null) return null;
    return { in: Math.round(c[n] * 100) / 100, normalIn: normal[n], pct: pct(c[n], normal[n]), through: through };
  }
  // Runoff part: gauges [{ id, byDay, normal, fill? }] -> volumes to the last day every gauge reports (kaf). fill 'dry'
  // (an intermittent creek): missing days count as no flow; else a missing day repeats the day before.
  function runoffPart(gauges, today) {
    var ok = gauges.filter(function (g) { return g.byDay && g.normal; });
    var through = lastCommon(ok.map(function (g) { return g.byDay; }), today);
    if (!through || wyOf(through) !== wyOf(today)) return null;
    var n = dayIndex(through), vol = 0, nor = 0, used = [];
    ok.forEach(function (g) {
      var c = cumulate(g.byDay, wyOf(through), n, g.fill || 'prev');
      if (!c || g.normal[n] == null) return;
      vol += c[n]; nor += g.normal[n]; used.push(g.id);
    });
    if (!used.length) return null;
    return { kaf: Math.round(vol * CFSDAY_KAF * 10) / 10, normalKaf: Math.round(nor * CFSDAY_KAF * 10) / 10, pct: pct(vol, nor), through: through, gauges: used };
  }
  // Snow part: [{ triplet, swe, median, date }] -> sum vs sum of medians (stations with both).
  function swePart(stations) {
    var s = 0, m = 0, used = [], date = null;
    (stations || []).forEach(function (x) {
      if (x.swe == null || x.median == null) return;
      s += x.swe; m += x.median; used.push(x.triplet);
      if (!date || x.date > date) date = x.date;
    });
    if (!used.length) return null;
    var mean = m / used.length;
    return { in: Math.round(s / used.length * 10) / 10, medianIn: Math.round(mean * 10) / 10, pct: pct(s, m), date: date, stations: used.length, counted: mean >= SWE_MIN_MEDIAN };
  }
  // Water supply forecast part: [{ triplet, issued, value, normal }] -> sum vs sum of normals.
  function wsfPart(points) {
    var v = 0, nor = 0, used = 0, issued = null;
    (points || []).forEach(function (p) {
      if (p.value == null || !(p.normal > 0)) return;
      v += p.value; nor += p.normal; used++;
      if (!issued || p.issued > issued) issued = p.issued;
    });
    return used ? { kaf: Math.round(v), normalKaf: Math.round(nor), pct: pct(v, nor), issued: issued, points: used } : null;
  }
  // Verdict from the parts: mean of precip, runoff, snow (when counted) and the forecast.
  function compose(parts) {
    var xs = [];
    if (parts.precip && parts.precip.pct != null) xs.push(parts.precip.pct);
    if (parts.runoff && parts.runoff.pct != null) xs.push(parts.runoff.pct);
    if (parts.swe && parts.swe.counted && parts.swe.pct != null) xs.push(parts.swe.pct);
    if (parts.wsf && parts.wsf.pct != null) xs.push(parts.wsf.pct);
    if (!xs.length) return { pct: null, verdict: null };
    var p = Math.round(xs.reduce(function (a, b) { return a + b; }, 0) / xs.length);
    return { pct: p, verdict: verdict(p) };
  }
  // Area-weighted basin-wide precipitation from the sub-basin parts.
  function weightedPrecip(subs) {
    var a = 0, x = 0, nx = 0, through = null;
    subs.forEach(function (s) {
      var p = s.precip;
      if (!p) return;
      a += s.area; x += s.area * p.in; nx += s.area * p.normalIn;
      if (!through || p.through < through) through = p.through;
    });
    return a ? { in: Math.round(x / a * 100) / 100, normalIn: Math.round(nx / a * 100) / 100, pct: pct(x, nx), through: through } : null;
  }

  return { THRESH: THRESH, SWE_MIN_MEDIAN: SWE_MIN_MEDIAN, NORMAL_WYS: NORMAL_WYS, SUBS: SUBS, ALL_WSF: ALL_WSF, CFSDAY_KAF: CFSDAY_KAF,
    wyOf: wyOf, wyStart: wyStart, dayIndex: dayIndex, pct: pct, verdict: verdict, cumulate: cumulate, normalCurve: normalCurve,
    meanByDay: meanByDay, lastCommon: lastCommon, precipPart: precipPart, runoffPart: runoffPart, swePart: swePart, wsfPart: wsfPart,
    compose: compose, weightedPrecip: weightedPrecip };
});
