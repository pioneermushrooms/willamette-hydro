#!/usr/bin/env node
/*
 * Checks for Willamette Valley Hydro Dispatch.
 *
 *   node check.js          validate config shape, pure helpers, page wiring (offline)
 *   node check.js --live   also hit USGS NWIS, USACE CWMS and BPA for real and print
 *                          a table of which fields are live / missing
 *
 * Exits non-zero on any failure.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const H = require('./js/data.js');
const BPA = require('./scripts/fetch-bpa.js');
const LV = require('./js/cwms-levels.js');
const NW = require('./js/nwps.js');
const TC = require('./js/teacup-core.js');
const RT = require('./js/ratings.js');

const LIVE = process.argv.includes('--live');
let passes = 0;
const OFFLINE_ASYNC = [];   // offline checks that need a promise: awaited before the summary
let failures = 0;

function check(cond, msg) {
  if (cond) passes++;
  else { failures++; console.error('  FAIL ' + msg); }
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---- 1. Config shape -------------------------------------------------------
console.log('config');
const expectStations = {
  'willamette-eugene': '14158050', 'willamette-harrisburg': '14166000', 'mckenzie-vida': '14162500',
  'mckenzie-coburg': '14165500', 'middle-fork-jasper': '14152000', 'coast-fork-goshen': '14157500', 'mckenzie-leaburg': '14163150', 'longtom-monroe': '14170000',
  'willamette-albany': '14174000', 'willamette-salem': '14191000', 'nsantiam-mehama': '14183000', 'santiam-jefferson': '14189000'
};
check(H.stations.length === 12, '12 USGS stations (incl. McKenzie below Leaburg Dam, Long Tom at Monroe, Albany, Salem, Mehama, Jefferson)');
H.stations.forEach((s) => {
  const p = 'station ' + s.id + ': ';
  check(expectStations[s.id] === s.site, p + 'USGS site id ' + s.site);
  check(typeof s.name === 'string' && typeof s.river === 'string' && typeof s.short === 'string', p + 'names');
  check(Array.isArray(s.params) && s.params.every((k) => ['flow', 'stage', 'tempC'].includes(k)), p + 'params');
  check(s.params.includes(s.primary), p + 'primary param is listed');
  check(s.sourceUrl === 'https://waterdata.usgs.gov/monitoring-location/' + s.site + '/', p + 'source link');
});
const eug = H.stations.find((s) => s.id === 'willamette-eugene');
check(!eug.params.includes('flow') && eug.primary === 'stage', 'Eugene has no discharge; charts stage');
check(H.stations.find((s) => s.id === 'mckenzie-coburg').name === 'McKenzie near Coburg', 'Coburg label');

const expectProjects = { 'lookout-point': 'LOP', 'hills-creek': 'HCR', dexter: 'DEX', 'green-peter': 'GPR', cougar: 'CGR', 'fern-ridge': 'FRN', 'cottage-grove': 'COT', dorena: 'DOR', 'fall-creek': 'FAL', 'blue-river': 'BLU', detroit: 'DET', 'big-cliff': 'BCL', foster: 'FOS' };
const hydro = ['LOP', 'HCR', 'DEX', 'GPR', 'CGR', 'DET', 'BCL', 'FOS'];
const consLimits = {
  LOP: [825.0, 926.0, 113619, 438179], HCR: [1448.0, 1541.0, 155400, 350000], GPR: [922.0, 1010.0, 165628, 424402],
  CGR: [1532.0, 1690.0, 52200, 189000], COT: [750.0, 790.0, 3140, 31780], DOR: [770.5, 832.0, 7100, 72100], FRN: [353.0, 373.5, 2800, 97280],
  DET: [1450.0, 1563.5, 148267, 428754], FOS: [613.0, 637.0, 31100, 55901]
};
check(H.projects.length === 13, '13 USACE projects (10 + the Santiam: Detroit, Big Cliff, Foster)');
['FAL', 'COT', 'DOR', 'FRN', 'BLU', 'CGR', 'LOP', 'DEX', 'HCR'].forEach((c) => check(H.projects.some((p) => p.code === c), 'required project present: ' + c));
H.projects.forEach((p) => {
  const pre = 'project ' + p.code + ': ';
  check(expectProjects[p.id] === p.code, pre + 'id/code');
  check(p.hydro === hydro.includes(p.code), pre + 'hydropower flag');
  // No invented operating values may remain in config.
  ['generationMW', 'capacityMW', 'units', 'unitsOnline', 'ruleCurveFt', 'elevationFt', 'inflowCfs', 'outflowCfs', 'minTargetCfs', 'floodStageFt', 'trend']
    .forEach((k) => check(!(k in p), pre + 'no invented field "' + k + '"'));
  check(p.series.elev.name === p.code + '.Elev-Forebay.Inst.0.0.MIXED-REV', pre + 'elevation series name');
  check(p.series.rule.name === p.code + '.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC', pre + 'rule-curve series name');
  const cbt = p.code === 'LOP' || p.code === 'GPR' || p.code === 'DET';
  check(p.series.out.name === (cbt ? p.code + '.Flow-Out.Ave.1Hour.1Hour.CBT-REV' : p.code + '.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV'), pre + 'outflow series name');
  check(p.series.inflow.name === (p.code === 'DET' ? 'DET.Flow-In.Ave.1Hour.6Hours.CBT-COMPUTED-REV' : p.code + (cbt ? '.Flow-In.Ave.15Minutes.6Hours.CBT-COMPUTED-REV' : '.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV')), pre + 'inflow series name');
  Object.values(p.series).forEach((sp) => { if (sp) check(!/Power|%-Full|Stor-Filled/.test(sp.name), pre + 'no restricted series ' + sp.name); });
  if (p.code === 'DEX' || p.code === 'BCL') {
    check(p.cons === null && p.series.stor === null, pre + 'no conservation pool / no storage series (re-regulating)');
    check(p.code === 'DEX' ? p.powerPool.elevBottom === 690 && p.powerPool.elevTop === 695 : p.powerPool.elevBottom === 1182 && p.powerPool.elevTop === 1206, pre + 'power pool band');
  } else if (p.consFromLevels) {
    check(p.cons === null && !p.powerPool, pre + 'conservation limits read from CWMS levels at runtime');
    check(p.series.stor.name === p.code + '.Stor.Inst.0.0.MIXED-COMPUTED-REV', pre + 'storage series name');
  } else {
    const c = consLimits[p.code];
    check(p.cons.elevBottom === c[0] && p.cons.elevTop === c[1] && p.cons.storBottom === c[2] && p.cons.storTop === c[3], pre + 'CWMS conservation limits');
    check(p.series.stor.name === p.code + '.Stor.Inst.0.0.MIXED-COMPUTED-REV', pre + 'storage series name');
  }
  check(/^https:\/\//.test(p.sourceUrl) && p.apiUrl.includes(encodeURIComponent(p.series.elev.name)), pre + 'source links');
});

const ids = H.projects.concat(H.stations).map((e) => e.id);
check(new Set(ids).size === ids.length, 'ids unique');
const vb = H.basinMap.viewBox;
H.projects.concat(H.stations).forEach((e) => {
  check(e.map.x >= vb[0] && e.map.x <= vb[2] && e.map.y >= vb[1] && e.map.y <= vb[3], e.id + ': map node inside viewBox');
  check(H.basinMap.rivers.some((rv) => rv.points.some((pt) => pt[0] === e.map.x && pt[1] === e.map.y)), e.id + ': node lies on a river line');
});

// ---- 2. Pure helpers (fixtures, no network) --------------------------------
console.log('helpers');
const now = Date.UTC(2026, 9, 31, 0, 0);
const lop = H.projects.find((p) => p.code === 'LOP');
const pf = H.percentFull(lop, 70838.8);
check(pf.below && pf.clamped === 0 && pf.pct < 0, 'percentFull: below bottom of conservation clamps to 0 and flags below');
check(Math.abs(H.percentFull(lop, 438179).pct - 100) < 1e-9, 'percentFull: top = 100%');
check(H.percentFull(H.projects.find((p) => p.code === 'DEX'), 1000) === null, 'percentFull: n/a for Dexter');
check(H.freshness(now - 30 * 60e3, now) === 'fresh' && H.freshness(now - 4 * 3600e3, now) === 'stale' &&
  H.freshness(now - 13 * 3600e3, now) === 'very-stale' && H.freshness(null, now) === 'none', 'freshness thresholds 3 h / 12 h');
const rule = { t: [now - 86400e3, now + 3600e3], v: [880, 870] };
check(H.ruleToday(rule, now).v === 880, 'ruleToday picks latest daily value <= now');
check(H.interpolate(rule, now - 43200e3) > 870 && H.interpolate(rule, now - 43200e3) < 880, 'interpolate between daily rule values');
const mk = (elevV, ageH) => ({ elev: { t: [now - ageH * 3600e3], v: [elevV] }, rule });
check(H.reservoirStatus(lop, mk(860, 0.2), now).label === 'BELOW RULE CURVE', 'status: >10 ft below rule');
check(H.reservoirStatus(lop, mk(883, 0.2), now).label === 'ABOVE RULE CURVE', 'status: >2 ft above rule');
check(H.reservoirStatus(lop, mk(879, 0.2), now).level === 'normal', 'status: near rule');
check(H.reservoirStatus(lop, mk(879, 5), now).label === 'STALE', 'status: stale >3 h');
check(H.reservoirStatus(lop, mk(879, 5), now).level === 'stale' && H.reservoirStatus(lop, mk(860, 5), now).level === 'stale' && H.reservoirStatus(lop, mk(860, 0.2), now).level === 'watch',
  'status: stale data is its own level (purple), separate from off-rule (amber); stale wins when both apply');
{
  const cw = { t: [now - 10 * 3600e3, now - 9.5 * 3600e3], v: [800, 799] }, us = { t: [now - 9.5 * 3600e3 + 5 * 60000, now - 2 * 3600e3, now - 15 * 60000], v: [799, 797, 796] };
  const c = H.continueWith(cw, us);
  check(c.t.length === 4 && c.v[3] === 796 && c.usgsFrom === now - 2 * 3600e3 && c.cwmsLast === now - 9.5 * 3600e3 && H.continueWith(cw, null) === cw, 'continueWith: USACE series continued with USGS readings > 20 min newer');
  const d = { elev: cw, pool: c, rule: { t: [now - 3600e3], v: 796 } };
  check(H.reservoirStatus(lop, d, now).label !== 'STALE', 'status: pool carried on by the USGS lake gage is not stale');
  check(Object.keys(H.LAKE_GAGE).length === 11 && !H.LAKE_GAGE.BLU && !H.LAKE_GAGE.BCL, 'lake gages for 11 reservoirs (none at Blue River or Big Cliff)');
}
check(H.reservoirStatus(lop, mk(879, 13), now).level === 'low', 'status: red when >12 h');
check(H.reservoirStatus(lop, { elev: { t: [], v: [] } }, now).label === 'NO DATA', 'status: no data');
const usgsFixture = { value: { timeSeries: [
  { sourceInfo: { siteCode: [{ value: '14166000' }] }, variable: { variableCode: [{ value: '00060' }], unit: { unitCode: 'ft3/s' }, noDataValue: -999999 },
    values: [{ value: [{ value: '4190', dateTime: '2026-10-30T17:00:00.000-07:00', qualifiers: ['P'] }, { value: '-999999', dateTime: '2026-10-30T17:15:00.000-07:00', qualifiers: ['P'] }] }] }
] } };
const pu = H.parseUsgs(usgsFixture);
check(pu['14166000'].flow.v.length === 1 && pu['14166000'].flow.v[0] === 4190, 'parseUsgs drops -999999');
check(pu['14166000'].flow.t[0] === Date.UTC(2026, 9, 31, 0, 0) && pu['14166000'].flow.q[0] === 'P', 'parseUsgs time offset + qualifier');
check(Math.abs(H.cToF(12.9) - 55.22) < 1e-9, 'cToF');

// BPA parser incl. DST fall-back repeat hour
const bpaText = ['header', 'Date/Time       \tLoad\tVER\tHydro\tFossil/Biomass\tNuclear',
  '11/01/2026 01:55\t1\t2\t3000\t4\t5', '11/01/2026 01:00\t1\t2\t3100\t4\t5', '11/01/2026 01:05\t\t\t\t\t'].join('\r\n');
const bp = BPA.parseBpa(bpaText);
check(bp.rows.length === 2, 'BPA: empty future rows skipped');
check(bp.rows[0].iso === '2026-11-01T01:55:00-07:00' && bp.rows[1].iso === '2026-11-01T01:00:00-08:00', 'BPA: DST repeated hour mapped PDT then PST');
check(BPA.isoPacific(Date.UTC(2026, 6, 1, 19)) === '2026-07-01T12:00:00-07:00' && BPA.isoPacific(Date.UTC(2026, 11, 1, 20)) === '2026-12-01T12:00:00-08:00', 'BPA: isoPacific offsets');

// ---- 2b. CWMS levels: seasonal evaluator (hand-made fixture, LOP injunction shape) ---
console.log('levels');
{
  const ft = (m) => m / 0.3048;
  // Mimics LOP.Elev-Forebay.Inst.0.Injunction-Target (2025-02-01 version): origin Jan 1 08:00Z,
  // 12-month cycle, gaps (points without value), spring hold, fall drawdown, Dec deep pool.
  const fixture = { levels: [
    { 'location-level-id': 'LOP.Elev-Forebay.Inst.0.Injunction-Target', 'level-units-id': 'm', 'level-date': '2023-03-01T08:00:00Z',
      'interval-origin': '2023-01-01T08:00:00Z', 'interval-months': 12, 'interpolate-string': 'T',
      'seasonal-values': [{ value: 260, 'offset-months': 0, 'offset-minutes': 0 }, { value: 260, 'offset-months': 11, 'offset-minutes': 0 }] },
    { 'location-level-id': 'LOP.Elev-Forebay.Inst.0.Injunction-Target', 'level-units-id': 'm', 'level-date': '2025-02-01T08:00:00Z',
      'interval-origin': '2023-01-01T08:00:00Z', 'interval-months': 12, 'interpolate-string': 'T',
      'seasonal-values': [
        { 'offset-months': 0, 'offset-minutes': 0 },
        { value: 271.4244, 'offset-months': 2, 'offset-minutes': 14 * 1440 },   // Mar 15
        { value: 271.4244, 'offset-months': 3, 'offset-minutes': 14 * 1440 },   // Apr 15
        { 'offset-months': 3, 'offset-minutes': 15 * 1440 },                    // Apr 16: gap starts
        { value: 274.32, 'offset-months': 8, 'offset-minutes': 29 * 1440 },     // Sep 30: 900 ft
        { value: 251.46, 'offset-months': 9, 'offset-minutes': 30 * 1440 },     // Oct 31: 825 ft
        { value: 228.6, 'offset-months': 11, 'offset-minutes': 0 },             // Dec 1: 750 ft
        { value: 228.6, 'offset-months': 11, 'offset-minutes': 14 * 1440 },     // Dec 15
        { 'offset-months': 11, 'offset-minutes': 15 * 1440 }                    // Dec 16: gap
      ] },
    { 'location-level-id': 'LOP.Elev.Inst.0.Top of Dam', 'level-units-id': 'm', 'level-date': '1900-01-01T08:00:00Z', 'constant-value': 286.8168 },
    { 'location-level-id': 'LOP.Elev.Inst.0.Bottom of Flood', 'level-units-id': 'm', 'level-date': '1900-01-01T08:00:00Z', 'seasonal-values': [] },
    { 'location-level-id': 'LOP-BlackCanyon.Elev.Inst.0.Top of Dam', 'level-units-id': 'm', 'level-date': '1900-01-01T08:00:00Z', 'constant-value': 1 },
    { 'location-level-id': 'LOP.Flow.Inst.0.Min', 'level-units-id': 'cms', 'level-date': '1900-01-01T08:00:00Z', 'constant-value': 10 },
    { 'location-level-id': 'LOP.Elev.Inst.0.Step', 'level-units-id': 'm', 'level-date': '1900-01-01T08:00:00Z',
      'interval-origin': '2000-01-01T08:00:00Z', 'interval-months': 12, 'interpolate-string': 'F',
      'seasonal-values': [{ value: 100, 'offset-months': 0, 'offset-minutes': 0 }, { value: 200, 'offset-months': 6, 'offset-minutes': 0 }] }
  ] };
  const c = LV.compact(fixture, 'LOP', 0);
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol || 0.01);
  const at = (iso) => LV.valueAt(c, 'Elev-Forebay.Inst.0.Injunction-Target', Date.parse(iso));
  check(!('LOP-BlackCanyon' in c.levels) && !Object.keys(c.levels).some((k) => /BlackCanyon/.test(k)), 'levels: sub-location ids (LOP-...) excluded');
  check(!c.levels['Elev.Inst.0.Bottom of Flood'], 'levels: empty seasonal entries dropped');
  check(near(LV.constantAt(c, 'Elev.Inst.0.Top of Dam'), ft(286.8168)), 'levels: constant m -> ft');
  check(near(LV.constantAt(c, 'Flow.Inst.0.Min'), 353.147, 0.01), 'levels: cms -> cfs');
  check(LV.pick(c, 'Elev-Forebay.Inst.0.Injunction-Target', Date.parse('2024-06-01')).date === Date.parse('2023-03-01T08:00:00Z'), 'levels: picks version effective at the date');
  check(LV.pick(c, 'Elev-Forebay.Inst.0.Injunction-Target', Date.parse('2026-10-30')).date === Date.parse('2025-02-01T08:00:00Z'), 'levels: picks latest version <= date');
  check(near(at('2026-03-15T08:00:00Z'), ft(271.4244)) && near(at('2026-04-01T08:00:00Z'), ft(271.4244)), 'seasonal: knot value + flat hold (890.5 ft)');
  check(at('2026-03-01T08:00:00Z') === null, 'seasonal: before first valued knot (after Jan 1 gap) -> null');
  check(at('2026-07-01T08:00:00Z') === null, 'seasonal: inside gap (Apr 16 - Sep 30) -> null');
  check(at('2026-04-15T20:00:00Z') === null, 'seasonal: span ending at a gap knot -> null');
  const mid = at('2026-10-15T20:00:00Z');
  check(near(mid, 900 + (825 - 900) * ((Date.parse('2026-10-15T20:00:00Z') - Date.parse('2026-09-30T08:00:00Z')) / (Date.parse('2026-10-31T08:00:00Z') - Date.parse('2026-09-30T08:00:00Z'))), 0.01),
    'seasonal: linear interpolation between knots (Sep 30 -> Oct 31)');
  check(near(at('2026-12-10T08:00:00Z'), 750), 'seasonal: Dec deep pool 750 ft');
  check(at('2026-12-20T08:00:00Z') === null && at('2027-01-10T08:00:00Z') === null, 'seasonal: gap after Dec 16 wraps over new year -> null');
  check(near(at('2031-03-20T08:00:00Z'), ft(271.4244)), 'seasonal: repeats in later cycles');
  check(near(LV.valueAt(c, 'Elev.Inst.0.Step', Date.parse('2026-03-01T08:00:00Z')), ft(100)) &&
    near(LV.valueAt(c, 'Elev.Inst.0.Step', Date.parse('2026-09-01T08:00:00Z')), ft(200)), 'seasonal: interpolate-string F holds previous value (and wraps)');
  const ser = LV.seasonalSeries(LV.pick(c, 'Elev-Forebay.Inst.0.Injunction-Target', Date.parse('2026-10-30')), Date.parse('2026-09-01T08:00:00Z'), Date.parse('2026-12-31T08:00:00Z'));
  check(ser[0][1] === null && ser.some((p) => p[1] === null && p[0] > Date.parse('2026-12-15')) && ser.some((p) => near(p[1], 750)), 'seasonalSeries: knots + null breaks');
}

// ---- 2c. NWPS parsing (fixtures with sentinels) -----------------------------------
console.log('nwps');
{
  const g = NW.parseGauge({ lid: 'HARO3', name: 'Willamette River at Harrisburg', usgsId: '14166000',
    flood: { stageUnits: 'ft', categories: { action: { stage: 10.8, flow: 37000 }, minor: { stage: 14, flow: -9999 }, moderate: { stage: -9999, flow: -9999 }, major: { stage: 17, flow: 100000 } },
      crests: { historic: [{ occurredTime: '1943-01-01T00:00:00Z', stage: 21.1 }, { occurredTime: '1861-12-04T00:00:00Z', stage: 23 }, { occurredTime: '1999-01-01T00:00:00Z', stage: -999 }] } },
    status: { observed: { primary: 1.86, secondary: 4.19, secondaryUnit: 'kcfs', floodCategory: 'no_flooding', validTime: '2026-10-31T00:45:00Z' },
      forecast: { primary: -999, secondary: -999, floodCategory: 'fcst_not_current', validTime: '0001-01-01T00:00:00Z' } } });
  check(g.thresholds.action.stage === 10.8 && g.thresholds.moderate.stage === null && g.thresholds.minor.flow === null, 'nwps: -9999 thresholds -> null');
  check(g.observed.flow === 4190 && g.observed.category === 'none', 'nwps: kcfs -> cfs, no_flooding -> none');
  check(g.nwsForecastCategory === null, 'nwps: fcst_not_current -> no category');
  check(g.crests.length === 2 && g.crests[0].stage === 23, 'nwps: crests sorted, sentinels dropped');
  check(NW.categoryFor(12, g.thresholds) === 'action' && NW.categoryFor(15, g.thresholds) === 'minor' && NW.categoryFor(18, g.thresholds) === 'major' && NW.categoryFor(2, g.thresholds) === 'none', 'nwps: categoryFor');
  check(NW.parseGauge({ flood: { categories: { action: { stage: -9999 }, minor: { stage: -9999 }, moderate: { stage: -9999 }, major: { stage: -9999 } } }, status: {} }).thresholds === null, 'nwps: all -9999 -> no thresholds');
  check(NW.parseForecast({ issuedTime: '0001-01-01T00:00:00Z', data: [] }) === null, 'nwps: empty forecast -> null');
  const f = NW.parseForecast({ issuedTime: '2026-10-30T20:38:00Z', secondaryUnits: 'kcfs',
    data: [{ validTime: '2026-10-31T00:00:00Z', primary: 1.84, secondary: 4.16 }, { validTime: '2026-10-31T06:00:00Z', primary: 2.5, secondary: -999 }] });
  check(f.t.length === 2 && f.flow[0] === 4160 && f.flow[1] === null && f.stage[1] === 2.5, 'nwps: forecast parse + -999 -> null');
  const pk = NW.forecastPeak({ forecast: f, thresholds: g.thresholds }, Date.parse('2026-10-30T23:00:00Z'));
  check(pk.stage === 2.5 && pk.category === 'none', 'nwps: forecast peak + derived category');
  check(NW.LIDS['mckenzie-coburg'] === null && ['EUGO3', 'HARO3', 'VIDO3', 'JASO3', 'GOSO3'].every((l) => Object.values(NW.LIDS).includes(l)), 'nwps: LID map');
  check(NW.gaugeUrl('HARO3') === 'https://water.noaa.gov/gauges/HARO3', 'nwps: gauge link');
}

// ---- 2d. Teacup pure helpers ---------------------------------------------------------
console.log('teacup');
{
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol || 1e-6);
  const pf = TC.percentFull(70838.8, 113619, 438179);
  check(pf.below && pf.clamped === 0 && near(pf.pct, -13.18, 0.01), 'teacup: percentFull below bottom (LOP-like) clamps to 0');
  check(near(TC.percentFull(30218.5, 2800, 97280).pct, 29.02, 0.01), 'teacup: percentFull FRN-like 29.0 %');
  check(TC.percentFull(500, 100, 300).above && TC.percentFull(500, 100, 300).clamped === 100, 'teacup: percentFull above top clamps to 100');
  check(TC.percentFull(null, 1, 2) === null && TC.percentFull(5, 2, 2) === null, 'teacup: percentFull guards');
  check(TC.elevFraction(800, 825, 926) === 0 && near(TC.elevFraction(875.5, 825, 926), 0.5) && TC.elevFraction(999, 825, 926) === 1, 'teacup: elevFraction clamps');
  check(TC.ruleDelta(800.4, 875, 10, 2).status === 'below' && near(TC.ruleDelta(800.4, 875, 10, 2).delta, -74.6, 1e-9), 'teacup: ruleDelta below');
  check(TC.ruleDelta(693.2, 690.3, 10, 2).status === 'above', 'teacup: ruleDelta above (>2 ft)');
  check(TC.ruleDelta(363.6, 363.8, 10, 2).status === 'near' && TC.ruleDelta(870, 875, 10, 2).status === 'near', 'teacup: ruleDelta near band');
  check(TC.ruleDelta(null, 875, 10, 2).status === null, 'teacup: ruleDelta no data');

  // next target changes on a fixture shaped like the LOP injunction target (values in ft)
  const entry = { date: 0, unit: 'ft', s: { o: Date.parse('2023-01-01T08:00:00Z'), m: 12, i: true, p: [
    [0, 0, null], [2, 14 * 1440, 890.5], [3, 14 * 1440, 890.5], [3, 15 * 1440, null],
    [8, 29 * 1440, 900], [9, 30 * 1440, 825], [11, 0, 750], [11, 14 * 1440, 750], [11, 15 * 1440, null]] } };
  const ch = TC.nextTargetChanges(entry, Date.parse('2026-10-30T12:00:00Z'), 3);
  check(ch.length === 3 && ch[0].v === 825 && ch[0].t === Date.parse('2026-10-31T08:00:00Z'), 'teacup: next change 1 = 825 ft on Oct 31');
  check(ch[1].v === 750 && ch[1].t === Date.parse('2026-12-01T08:00:00Z'), 'teacup: next change 2 = 750 ft on Dec 1 (Dec 15 hold skipped)');
  check(ch[2].v === null && ch[2].t === Date.parse('2026-12-16T08:00:00Z'), 'teacup: next change 3 = target ends Dec 16');
  const ch2 = TC.nextTargetChanges(entry, Date.parse('2026-12-20T12:00:00Z'), 2);
  check(ch2[0].v === 890.5 && ch2[0].t === Date.parse('2027-03-15T08:00:00Z') && ch2[1].v === null, 'teacup: next changes wrap into next year');
  check(TC.nextTargetChanges({ date: 0, unit: 'ft', c: 900 }, Date.now(), 3).length === 0, 'teacup: constant level has no changes');

  // ruler scale
  const sc = TC.rulerScale({ hi: 945, lo: 795, floor: 688, top: 18, bottom: 540 });
  check(sc.broken, 'teacup: ruler breaks when streambed is far below focus range');
  check(near(sc.y(945), 18) && near(sc.y(688), 540), 'teacup: ruler endpoints map to top/bottom');
  check(sc.y(900) < sc.y(850) && sc.y(850) < sc.y(795) && sc.y(795) < sc.y(700), 'teacup: ruler monotonic (higher elevation = higher on screen)');
  const pxPerFtFocus = (sc.y(800) - sc.y(900)) / 100, pxPerFtBreak = (sc.y(688) - sc.y(795)) / 107;
  check(pxPerFtFocus > 3 * pxPerFtBreak, 'teacup: focus span gets more px/ft than the compressed span');
  check(sc.ticks.length >= 3 && sc.ticks.every((t) => t >= sc.lo - 1e-9 && t <= 945 + 1e-9), 'teacup: ruler ticks inside focus range');
  const sc2 = TC.rulerScale({ hi: 1550, lo: 1440, floor: 1430, top: 0, bottom: 100 });
  check(!sc2.broken && near(sc2.y(1430), 100) && near(sc2.y(1550), 0), 'teacup: no break when floor is near; linear to floor');
  const sp = TC.spreadLabels([{ y: 100 }, { y: 101 }, { y: 103 }, { y: 300 }], 14, 0, 400);
  check(sp.every((it, i) => !i || it.ly - sp[i - 1].ly >= 14 - 1e-6) && sp[3].ly === 300, 'teacup: labels spread >= gap, far label untouched');
  const sp2 = TC.spreadLabels([{ y: 2 }, { y: 3 }], 14, 0, 400);
  check(sp2[0].ly >= 0 && sp2[1].ly - sp2[0].ly >= 14 - 1e-6, 'teacup: spread respects min bound');

  const yr = TC.annualSeries(entry, 2026);
  check(yr.length === 365 && yr.some((p) => p[1] === null) && yr.some((p) => p[1] === 750), 'teacup: annualSeries 365 daily points with gaps');
  const cl = TC.consLimits(null, { cons: { elevBottom: 825, elevTop: 926, storBottom: 1, storTop: 2 } });
  check(cl.elevBottom === 825 && !cl.fromLevels, 'teacup: consLimits falls back to project constants');
}

// ---- 2e. Ratings (fixtures) -----------------------------------------------------------
console.log('ratings');
{
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= (tol || 1e-6);
  // simple-rating as ARRAY (several versions); rating-points as {point:[...]} with string numbers
  const arr = { 'rating-template': {}, 'simple-rating': [
    { 'rating-spec-id': 'X.Elev-Forebay;Stor.Standard.CENWP', 'units-id': 'ft;ac-ft', 'effective-date': '1988-01-01T02:00:00Z', 'create-date': '2022-04-14T20:47:00Z', 'rating-points': { point: [{ ind: '700.0', dep: '100.0' }, { ind: '710.0', dep: '300.0' }] } },
    { 'rating-spec-id': 'X.Elev-Forebay;Stor.Standard.CENWP', 'units-id': 'ft;ac-ft', 'effective-date': '2014-01-01T02:00:00Z', 'create-date': '2022-04-14T20:47:00Z', 'rating-points': { point: [{ ind: '710.0', dep: '500.0' }, { ind: '700.0', dep: '200.0' }, { ind: '720.0', dep: '900.0' }] } },
    { 'rating-spec-id': 'X', 'units-id': 'ft;ac-ft', 'effective-date': '2099-01-01T00:00:00Z', 'rating-points': { point: [{ ind: '1', dep: '1' }] } }] };
  const a = RT.parseCwms(arr, Date.parse('2026-10-30'));
  check(a.kind === '1d' && a.versions === 3 && a.effective === Date.parse('2014-01-01T02:00:00Z'), 'ratings: array form -> latest version <= today (future version ignored)');
  check(a.xs.join() === '700,710,720' && a.ys.join() === '200,500,900', 'ratings: string points parsed and sorted by ind');
  // simple-rating as OBJECT
  const obj = RT.parseCwms({ 'simple-rating': { 'units-id': 'ft;cfs', 'effective-date': '1954-01-01T02:00:00Z', 'rating-points': { point: [{ ind: '889.0', dep: '1610.0' }, { ind: '890.0', dep: '3010.0' }] } } });
  check(obj.kind === '1d' && obj.xs.length === 2 && obj.units === 'ft;cfs', 'ratings: object form');
  // 2-D: array of {other-ind, point}; a single-point curve serialized as an object
  const two = RT.parseCwms({ 'simple-rating': { 'units-id': 'ft,ft;cfs', 'effective-date': '1954-01-01T02:00:00Z', 'rating-points': [
    { 'other-ind': { position: '1', value: '1.0' }, point: [{ ind: '800', dep: '100' }, { ind: '900', dep: '200' }] },
    { 'other-ind': { position: '1', value: '2.0' }, point: [{ ind: '800', dep: '300' }, { ind: '900', dep: '500' }] },
    { 'other-ind': { position: '1', value: '0.5' }, point: { ind: '850', dep: '40' } }] } });
  check(two.kind === '2d' && two.others.join() === '0.5,1,2' && !two.transposed && two.curves[0].xs.length === 1, 'ratings: 2-D parse, openings sorted, single-point object curve');
  check(near(RT.interp2d(two, 1.5, 850).y, 275) && near(RT.interp2d(two, 1, 850).y, 150), 'ratings: 2-D interpolation between and on opening curves');
  check(RT.interp2d(two, 3, 850).out === 'above-opening', 'ratings: 2-D opening out of range flagged');
  // 2-D published with swapped axes (other-ind holds elevations) -> transposed
  const sw = RT.parseCwms({ 'simple-rating': { 'units-id': 'ft,ft;cfs', 'effective-date': '2000-01-01T00:00:00Z', 'rating-points': [
    { 'other-ind': { position: '1', value: '1658.0' }, point: [{ ind: '0.25', dep: '70' }, { ind: '0.5', dep: '140' }] },
    { 'other-ind': { position: '1', value: '1660.0' }, point: [{ ind: '0.25', dep: '90' }, { ind: '0.5', dep: '180' }] }] } });
  check(sw.transposed && sw.others.join() === '0.25,0.5' && sw.curves[1].xs.join() === '1658,1660' && sw.curves[1].ys.join() === '140,180', 'ratings: swapped 2-D axes detected and transposed');
  let threw = false; try { RT.parseCwms({ message: 'Failed to process request' }); } catch (e) { threw = true; }
  check(threw, 'ratings: error payload rejected');

  // USGS RDB (exsa) with comments, header, format row, STOR flag
  const rdb = ['# //WARNING The stage-discharge rating provided in this file should be', '# //RATING SHIFTED="20260603161002 PST"',
    '# //RATING ID="32.0" TYPE="STGQ" NAME="stage-discharge" AGING=????', 'INDEP\tSHIFT\tDEP\tSTOR', '16N\t16N\t16N\t1S',
    '1.00\t0.30\t2800.00\t', '1.01\t0.30\t2815.50\t*', '1.02\t0.30\t2831.00\t', ''].join('\n');
  const u = RT.parseUsgsRdb(rdb);
  check(u.xs.join() === '1,1.01,1.02' && u.ys[1] === 2815.5 && u.shift[0] === 0.3, 'ratings: USGS rdb rows parsed (format row skipped)');
  check(u.ratingId === '32.0' && u.shifted === '2026-06-03' && !u.baseOnly, 'ratings: USGS rating id + shift date');
  check(RT.parseUsgsRdb('# //WARNING This rating does not include any shifts that may have been\nINDEP\tSHIFT\tDEP\tSTOR\n16N\t16N\t16N\t1S\n').baseOnly &&
    RT.parseUsgsRdb('# nothing here\n').xs.length === 0, 'ratings: base-only flag; empty file -> no rows');
  // gage height is looked up directly (DEP already includes the shift; verified against live NWIS)
  check(near(RT.interp(u.xs, u.ys, 1.005).y, 2807.75), 'ratings: USGS lookup by gage height (no extra shift)');

  // interpolation
  check(near(RT.interp([700, 710, 720], [200, 500, 900], 705).y, 350) && RT.interp([700, 710], [1, 2], 710).y === 2, 'ratings: forward interpolation');
  check(RT.interp([700, 710], [1, 2], 699).out === 'below' && RT.interp([700, 710], [1, 2], 711).out === 'above', 'ratings: out of range flagged');
  check(near(RT.inverse([700, 710, 720], [200, 500, 900], 700).x, 715), 'ratings: reverse interpolation');
  check(RT.inverse([1, 2, 3], [5, 4, 6], 4.5).notMonotonic, 'ratings: reverse refused when not monotonic');
  check(RT.nearestIndex([1, 2, 3, 4], 2.6) === 2, 'ratings: nearest row');
  const csvExpected = 'A (ft),"B, ""x""' + '"\r\n1,"a,b"\r\n2,\r\n';
  check(RT.toCSV(['A (ft)', 'B, "x"'], [[1, 'a,b'], [2, null]]) === csvExpected, 'ratings: CSV quoting');
  check(RT.cwmsUrl('LOP.Elev-Forebay;Stor.Standard.CENWP') === 'https://cwms-data.usace.army.mil/cwms-data/ratings/LOP.Elev-Forebay%3BStor.Standard.CENWP?office=NWDP' &&
    RT.cwmsUrl('LOP-RegulatingOutlets.Opening,Elev-Forebay;Flow.Standard.CENWP').includes('Opening%2CElev-Forebay%3BFlow'), 'ratings: ids URL-encoded (; and ,)');
  check(RT.cwmsDefs('area', 'DEX').length === 0 && RT.cwmsDefs('area', 'LOP').length === 1 && RT.cwmsDefs('storage', 'DEX').length === 1, 'ratings: catalog (no DEX area)');
  const allR = RT.allDefs();
  check(allR.filter((d) => d.group === 'storage').length === 13 && allR.filter((d) => d.group === 'area').length === 11 &&
    allR.filter((d) => d.key === 'spillway').length === 13 && allR.filter((d) => d.group === 'usgs').length === 16, 'ratings: catalog counts storage 13 / area 11 (none published for DEX, BCL) / spillway 13 / USGS 16 (7 river gauges + 9 below-dam gages)');
}

// ---- 2f. TDG, SNOTEL, ODEQ (fixtures) -----------------------------------------------------
console.log('tdg / snotel / odeq');
{
  const TD = require('./js/tdg.js'), SN = require('./js/snotel.js');
  const p = TD.parse({ units: '%', values: [[1793300400000, 107, 0], [1793296800000, 106, 0], [1793304000000, null, 0]] });
  check(p.t.length === 2 && p.t[0] < p.t[1] && p.v.join() === '106,107', 'tdg: parse sorts and drops nulls');
  check(TD.level(110) === 'ok' && TD.level(110.1) === 'over' && TD.level(null) === null, 'tdg: >110 % flagged, 110 itself is not');
  check(H.cwmsUrl(TD.SERIES.DEX.name, '%', 0, 1).includes('name=DEXO.%25-Saturation-TDG') && H.cwmsUrl(TD.SERIES.DEX.name, '%', 0, 1).includes('unit=%25'), 'tdg: % URL-encoded in name and unit');
  const chip = TD.chipHTML('CGR', { series: { t: [Date.now() - 7200e3, Date.now() - 3600e3], v: [109, 111.5], name: 'x' } }, () => 'T', Date.now());
  check(/tdg-over/.test(chip) && /111\.5/.test(chip) && chip.includes(TD.REF_LABEL) && /CWMS reported, provisional/.test(chip), 'tdg: chip over 110 coloured, labelled, reference text');
  check(/no data/.test(TD.chipHTML('DEX', { series: { t: [], v: [] }, error: 'no data' })) && TD.chipHTML('LOP', {}) === '', 'tdg: no-data chip; no chip for projects without TDG');
  check(TD.REF_LABEL === '110% - Oregon/EPA TDG standard (reference)', 'tdg: reference label text');

  const sj = SN.parse([{ stationTriplet: '388:OR:SNTL', data: [
    { stationElement: { elementCode: 'WTEQ', storedUnitCode: 'in' }, values: [{ date: '2026-10-28', value: 0 }, { date: '2026-10-29', value: 0.1 }] },
    { stationElement: { elementCode: 'SNWD', storedUnitCode: 'in' }, values: [{ date: '2026-10-29', value: 0 }] },
    { stationElement: { elementCode: 'PREC', storedUnitCode: 'in' }, values: [{ date: '2026-10-29', value: 0.8 }] }] },
    { stationTriplet: '729:OR:SNTL', data: [{ stationElement: { elementCode: 'WTEQ' }, values: [{ date: '2026-10-29', value: null }] }] }]);
  check(sj['388:OR:SNTL'].swe.v.join() === '0,0.1' && sj['388:OR:SNTL'].depth.v[0] === 0 && sj['388:OR:SNTL'].last === '2026-10-29', 'snotel: parse SWE/depth, zeros kept, last date');
  check(sj['729:OR:SNTL'].swe.v.length === 0 && sj['729:OR:SNTL'].last === null, 'snotel: null values dropped');
  const ru = SN.rangeUrl(Date.UTC(2025, 9, 1), Date.UTC(2026, 8, 30));
  check(/elements=WTEQ&duration=DAILY&beginDate=2025-10-01&endDate=2026-09-30$/.test(ru) && SN.STATIONS.every((s) => ru.indexOf(s.triplet) >= 0), 'snotel: past-year request = daily SWE for every station over the range');
  const bm = SN.basinMean(SN.parse([{ stationTriplet: '719:OR:SNTL', data: [{ stationElement: { elementCode: 'WTEQ' }, values: [{ date: '2026-01-01', value: 10 }, { date: '2026-01-02', value: 12 }] }] },
    { stationTriplet: '619:OR:SNTL', data: [{ stationElement: { elementCode: 'WTEQ' }, values: [{ date: '2026-01-01', value: 20 }] }] },
    { stationTriplet: '388:OR:SNTL', data: [{ stationElement: { elementCode: 'WTEQ' }, values: [{ date: '2026-01-01', value: 99 }] }] }]), 'McKenzie');
  check(bm.dates.join() === '2026-01-01,2026-01-02' && bm.v.join() === '15,12' && bm.n.join() === '2,1', 'snotel: basin mean SWE per day over the stations reporting (other basins left out)');
  check(SN.STATIONS.length === 8 && SN.STATIONS.every((s) => /^\d+:OR:SNTL$/.test(s.triplet) && s.elevFt > 0), 'snotel: 8 Oregon SNOTEL stations configured');
  check(/stationTriplets=388:OR:SNTL,/.test(SN.url(9, Date.UTC(2026, 9, 30))) && /beginDate=2026-10-21&endDate=2026-10-30/.test(SN.url(9, Date.UTC(2026, 9, 30))) && /elements=WTEQ,SNWD/.test(SN.url()), 'snotel: request URL');

  // Area hazards (js/hazards.js): wildfires near the projects and NWS alerts for the basin
  {
    const HZ = require('./js/hazards.js');
    check(Math.abs(HZ.miles(44.05, -123.09, 43.75, -122.46) - 37.8) < 1.5 && Math.round(HZ.bearing(44, -123, 45, -123)) === 0, 'hazards: great-circle miles and bearing');
    const fj = { features: [
      { attributes: { IncidentName: 'Near Fire', IncidentTypeCategory: 'WF', IncidentSize: 1200, PercentContained: 20, FireCause: 'Human', FireDiscoveryDateTime: 1764000000000 }, geometry: { x: -122.30, y: 44.20 } },
      { attributes: { IncidentName: 'Rx Burn', IncidentTypeCategory: 'RX', IncidentSize: 50 }, geometry: { x: -122.9, y: 43.8 } },
      { attributes: { IncidentName: 'Far Fire', IncidentTypeCategory: 'WF', IncidentSize: 5 }, geometry: { x: -119.0, y: 42.0 } },
      { attributes: { IncidentName: 'Out Fire', IncidentTypeCategory: 'WF', FireOutDateTime: 1764000000000 }, geometry: { x: -122.3, y: 44.2 } }] };
    const fires = HZ.parseFires(fj, Date.now());
    check(fires.length === 2 && fires[0].name === 'Near Fire' && fires[0].near.code === 'BLU' && fires[0].near.mi < 5 && fires[0].type === 'wildfire' && fires[1].type === 'prescribed', 'hazards: fires near projects, nearest first, out/far dropped, prescribed flagged');
    const al = HZ.parseAlerts({ features: [{ properties: { event: 'Red Flag Warning', areaDesc: 'Willamette National Forest; Lane County Cascades', status: 'Actual' } },
      { properties: { event: 'Wind Advisory', areaDesc: 'Central Oregon Coast', status: 'Actual' } }, { properties: { event: 'High Wind Warning', areaDesc: 'Lane County Cascade Foothills', status: 'Actual' } }] });
    check(al.length === 2 && al[0].fire && !al[1].fire, 'hazards: NWS alerts kept only for the basin; fire weather flagged');
    check(HZ.fireStatus([], []).level === 'ok' && HZ.fireStatus(fires, []).level === 'alert' && HZ.fireStatus([], [al[0]]).level === 'alert' && HZ.fireStatus([Object.assign({}, fires[0], { near: { mi: 40 } })], []).level === 'watch', 'hazards: fire card level');
    check(/WFIGS_Incident_Locations_Current\/FeatureServer\/0\/query\?/.test(HZ.fireUrl()) && /geometry=-124\.1%2C43%2C-121\.4%2C44\.9/.test(HZ.fireUrl()), 'hazards: WFIGS query URL with the basin box');
    // Lat/lon -> Basin Schematic: least-squares affine fit through the 13 dams (+ local correction near them)
    const WX = require('./js/weather.js'), F = HZ.schematicFit();
    const damPt = (code) => WX.BASINS[code].pts[0], node = (code) => H.projects.find((p) => p.code === code).map;
    check(F && F.residuals.length === 13 && F.rms < 50 && F.residuals.every((r) => r.d < 75), 'hazards: schematic affine fit through all 13 dams, RMS residual ' + (F ? F.rms.toFixed(1) : '?') + ' (schematic is not to scale)');
    check(H.projects.filter((p) => p.code !== 'LOP' && p.code !== 'DEX').every((p) => { const q = HZ.toSchematic(damPt(p.code)[0], damPt(p.code)[1]); return Math.hypot(q.x - p.map.x, q.y - p.map.y) < 3; }), 'hazards: toSchematic puts each dam on its node (corrected)');
    const ld = HZ.toSchematic(damPt('LOP')[0], damPt('LOP')[1]), lop2 = node('LOP'), dex2 = node('DEX');
    check(Math.hypot(ld.x - (lop2.x + dex2.x) / 2, ld.y - (lop2.y + dex2.y) / 2) < 3, 'hazards: shared LOP/DEX lat/lon lands between their two nodes');
    const between = (a, b, aff) => { const pa = damPt(a), pb = damPt(b), m = HZ.toSchematic((pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, aff ? { affine: true } : null), na = node(a), nb = node(b);
      // Along the segment between the nodes (not at either end), and close to it.
      const ex = nb.x - na.x, ey = nb.y - na.y, L2 = ex * ex + ey * ey, t = ((m.x - na.x) * ex + (m.y - na.y) * ey) / L2, off = Math.abs((m.x - na.x) * ey - (m.y - na.y) * ex) / Math.sqrt(L2);
      return t > 0.2 && t < 0.8 && off < 0.15 * Math.sqrt(L2); };
    check(between('FRN', 'CGR') && between('GPR', 'HCR') && between('COT', 'DOR') && between('FRN', 'CGR', true), 'hazards: a point midway between two dams lands between their nodes');
    const far = HZ.toSchematic(44.9, -121.4), sw = HZ.toSchematic(43.0, -124.1);
    check(far.x > 440 && far.y < 0 && sw.x < 0 && sw.y > 500 && HZ.toSchematic(null, 1) === null, 'hazards: points beyond the schematic map outside its viewBox (clamped by the UI); bad input -> null');
  }

  // Power outages (js/outages.js, scripts/fetch-bpa-outages.js), fixtures in the formats seen live on 2026-11-28
  {
    const OU = require('./js/outages.js');
    const ll = OU.mercToLonLat(-13753468 + 118205, 5395310 + 31122);   // Lane Electric outage, Oakridge township
    check(Math.abs(ll.lat - 43.75) < 0.02 && Math.abs(ll.lon - (-122.48)) < 0.02, 'outages: NISC x/y offset from boundaryExtent -> Oakridge (43.75, -122.48)');
    const m = OU.lonLatToMerc(ll.lon, ll.lat);
    check(Math.abs(m.x - (-13753468 + 118205)) < 0.5 && Math.abs(m.y - (5395310 + 31122)) < 0.5, 'outages: Web Mercator round trip');
    const lane = OU.parseNisc(OU.COOPS[0], { totalServed: 16760, lastUpdate: 1795828948581, outages: [{ id: '282854', nbrOut: 1, planned: false, x: 118205, y: 31122 }],
      regionDataSets: [{ id: 'zipCode', description: 'Zip Code', regions: [{ id: '97463', numberOut: 1, numberServed: 2266 }] }, { id: 'Township', description: 'Township', regions: [{ id: 'OAKRIDGE', numberOut: 1, numberServed: 2219 }, { id: 'BLUE RIVER', numberOut: 0, numberServed: 627 }] }] },
      [-13753468.0, 5395310.0, -13555154.0, 5524844.0]);
    check(lane.out === 1 && lane.served === 16760 && lane.incidents[0].n === 1 && lane.regions.length === 1 && lane.regions[0].out === 1, 'outages: NISC summary parsed (customers out, regions with outages)');
    check(OU.titleCase('BLUE RIVER') === 'Blue River' && OU.titleCase('97463') === '97463' && OU.titleCase('Short Mtn') === 'Short Mtn', 'outages: region names title-cased');
    const ew = OU.parseEweb({ features: [{ attributes: { incidentid: 'E1', custcnt: 340, ostart: '11/28/2026 1:05 PM', etor: '11/28/2026 6:00 PM', name: 'River Rd', cause: 'Tree on line', status: 'Crew assigned', remarks: 'Crew on site' },
      geometry: { rings: [[[-123.10, 44.08], [-123.08, 44.08], [-123.08, 44.10], [-123.10, 44.10]]] } }] });
    check(ew.out === 340 && ew.incidents[0].cause === 'Tree on line' && Math.abs(ew.incidents[0].lat - 44.09) < 0.01 && ew.incidents[0].area === 'River Rd', 'outages: EWEB incident (customers, cause, area, location)');
    check(OU.status([lane], []).level === 'ok' && OU.status([ew], []).level === 'alert' && OU.status([OU.parseNisc(OU.COOPS[1], { outages: [{ nbrOut: 12, x: 0, y: 0 }] }, [0, 0])], []).level === 'watch' &&
      OU.status([], [{ stillOut: true, type: 'Auto', table: 'Transmission Line Interruptions' }]).level === 'alert', 'outages: card levels (ok / watch / alert, unplanned BPA line trip)');
    const FB = require('./scripts/fetch-bpa-outages.js');
    const dir = '<div class="tablelabel">Transmission Line Interruptions (2 outage(s))</div><div><table class="tableformat" border=1><thead class="tableheader"><th>Out Datetime<br>(PPT)</th><th>In Datetime<br>(PPT)</th><th>Name</th><th>Kilovolt</th><th>Duration<br>(minutes)</th><th>Outage<br>Type</th><th>Cause</th><th>Responsible<br>System</th><th>Megawatt<br>Loss</th><th>O&amp;M<br>District</th><th>OMS<br>Outage ID</th><th>OARS<br>Outage ID</th></thead><tbody>' +
      '<tr><td>10/12/2026&nbsp;09:33</td><td>&nbsp;</td><td>Cal Young-Santa Clara 115kV line</td><td>115.0</td><td>still out</td><td>Plan</td><td>Maintenance</td><td>BPA</td><td>&nbsp;</td><td>EUG</td><td>x</td><td>236001</td></tr>' +
      '<tr><td>11/26/2026&nbsp;11:27</td><td>11/26/2026&nbsp;11:32</td><td>Shelton-Fairmount No 3 230kV line</td><td>230.0</td><td>5</td><td>Auto</td><td>Unknown</td><td>BPA</td><td>&nbsp;</td><td>OLY</td><td>y</td><td>236002</td></tr></tbody></table>';
    const rows = FB.parse(dir);
    check(rows.length === 2 && rows[0].stillOut && rows[0].district === 'EUG' && rows[0].kv === 115 && rows[0].out === '2026-10-12T16:33:00.000Z' && !rows[1].stillOut && rows[1].in === '2026-11-26T19:32:00.000Z', 'bpa-outages: report table parsed (still out, Pacific times)');
    check(FB.isLocal(rows[0]) && !FB.isLocal(rows[1]) && FB.isLocal({ district: 'EUG', name: 'Alvey-Dixonville No 1 230kV line' }) && FB.isLocal({ district: 'SAL', name: 'Detroit-Santiam No 1 230kV line' }) && !FB.isLocal({ district: 'IDF', name: 'Swan Valley-Goshen No 1 161kV line' }), 'bpa-outages: Eugene district and Willamette powerhouses kept, same-named Idaho substations not');
  }

  // NWRFC inflow forecast page parser (rows as seen live 2026-11-28)
  {
    const FI = require('./scripts/fetch-inflow-fcst.js');
    const html = '<title>COAST FORK WILLAMETTE--COTTAGE GROVE DAM (COTO3) -- Text Summary Page</title><table><tr><td>Observed</td><td>Forecast/Trend&nbsp;Issued:&nbsp;2026-11-27 13:50 PST</td></tr><tr><td>Date/Time (PST)</td><td>Inflow</td><td>Date/Time (PST)</td><td>Inflow</td></tr>' +
      '<tr><td>2026-11-27 19:15</td><td>220</td><td>2026-11-27 22:00</td><td>428.46</td></tr><tr><td>2026-11-27 19:00</td><td>210</td><td>2026-11-28 04:00</td><td>412.04</td></tr><tr><td>&nbsp;</td><td>&nbsp;</td><td>2026-11-28 10:00</td><td>307.95</td></tr></table>';
    const p = FI.parse(html);
    check(p.name === 'COAST FORK WILLAMETTE--COTTAGE GROVE DAM (COTO3)' && p.issued === Date.UTC(2026, 10, 27, 21, 50) && p.obs.length === 2 && p.fcst.length === 3 && p.fcst[0][0] === Date.UTC(2026, 10, 28, 6, 0) && p.fcst[2][1] === 307.95 && p.obs[1][1] === 220, 'inflow forecast: NWRFC text page parsed (issued, observed, forecast; PST)');
  }

  // Incremental refresh: splice a short fresh fetch onto the stored series
  {
    const D = require('./js/data.js');
    const a = { t: [1, 2, 3, 4, 5], v: [10, 20, 30, 40, 50], q: null, name: 'x' }, b = { t: [4, 5, 6], v: [41, 51, 61], q: null, name: 'x' };
    const m = D.spliceSeries(a, b, 2);
    check(m.t.join() === '2,3,4,5,6' && m.v.join() === '20,30,41,51,61', 'splice: revisions win, new points appended, old points trimmed');
    check(D.spliceSeries(a, { t: [], v: [] }, 0) === a && D.spliceSeries(a, null, 0) === a && D.spliceSeries(null, b, 0) === b, 'splice: empty fetch keeps the stored series');
    const qa = D.spliceSeries({ t: [1, 2], v: [1, 2], q: ['A', 'P'] }, { t: [2, 3], v: [9, 9], q: ['P', 'P'] }, 0);
    check(qa.q.join() === 'A,P,P' && qa.v.join() === '1,9,9', 'splice: USGS qualifiers kept in step');
    check(/period=PT3H$/.test(D.usgsUrl(null, 3)) && /period=P7D$/.test(D.usgsUrl()), 'usgs: incremental URL asks for the last N hours');
    check(D.SETTINGS.pollMinutes === 3, 'poll every 3 minutes');
    // USGS Water Data API adapter: features -> legacy JSON shape, parsed by the same parsers.
    const feats = [
      { properties: { monitoring_location_id: 'USGS-14145100', parameter_code: '62614', statistic_id: '00011', time: '2026-11-30T05:20:00+00:00', value: '1445.10', unit_of_measure: 'ft', approval_status: 'Provisional', qualifier: null } },
      { properties: { monitoring_location_id: 'USGS-14145100', parameter_code: '62614', statistic_id: '00011', time: '2026-11-30T05:05:00+00:00', value: '1445.09', unit_of_measure: 'ft', approval_status: 'Provisional', qualifier: null } },
      { properties: { monitoring_location_id: 'USGS-14166000', parameter_code: '00060', statistic_id: '00011', time: '2026-11-30T05:20:00+00:00', value: '7880', unit_of_measure: 'ft^3/s', approval_status: 'Approved', qualifier: ['ICE'] } },
      { properties: { monitoring_location_id: 'USGS-14166000', parameter_code: '00060', statistic_id: '00011', time: '2026-11-30T05:35:00+00:00', value: null } }];
    const lj = D.usgsApiToLegacy(feats, {}, { '14166000': { name: 'WILLAMETTE R AT HARRISBURG', lat: 44.27, lon: -123.17 } });
    const lp = D.parseUsgs(lj);
    check(lp['14145100'].lake.v.join() === '1445.09,1445.1' && lp['14166000'].flow.v[0] === 7880 && lp['14166000'].flow.q[0] === 'A,ICE' && lp['14145100'].lake.q[0] === 'P', 'usgs api: features become legacy series (sorted, nulls dropped, approval + qualifiers)');
    check(lj.value.timeSeries.filter((t) => t.sourceInfo.siteCode[0].value === '14166000')[0].sourceInfo.geoLocation.geogLocation.latitude === 44.27, 'usgs api: coordinates from monitoring-locations');
    const dl = D.usgsApiToLegacy([{ properties: { monitoring_location_id: 'USGS-14145100', parameter_code: '62614', statistic_id: '32400', time: '2025-09-08', value: '1476.33', approval_status: 'Approved' } }], { daily: true });
    check(dl.value.timeSeries[0].values[0].value[0].dateTime === '2025-09-08T00:00:00.000' && dl.value.timeSeries[0].variable.options.option[0].value === 'Observation at 24:00', 'usgs api: daily values keep the legacy date stamp and 24:00 option');
    check(/collections\/continuous\/items\?.*monitoring_location_id=USGS-14145100,USGS-14166000&parameter_code=00060,62614.*time=PT3H/.test(D.usgsApiUrl({ sites: ['14145100', '14166000'], codes: ['00060', '62614'], period: 'PT3H' })) &&
      /collections\/daily\/items\?.*statistic_id=00003.*time=2025-01-01%2F2025-12-31/.test(D.usgsApiUrl({ sites: ['14166000'], codes: ['00060'], daily: true, stat: '00003', start: Date.UTC(2025, 0, 1, 12), end: Date.UTC(2025, 11, 31, 12) })) &&
      /nwis\/dv\/\?.*statCd=00003&startDT=2025-01-01&endDT=2025-12-31/.test(D.usgsLegacyUrl({ sites: ['14166000'], codes: ['00060'], daily: true, stat: '00003', start: Date.UTC(2025, 0, 1, 12), end: Date.UTC(2025, 11, 31, 12) })), 'usgs: Water Data API and legacy URLs for the same query');
    check(D.usgsState.source === 'api', 'usgs: Water Data API is the default source');
    const cf = D.usgsCsvFeatures('x,y,monitoring_location_id,parameter_code,time,value,approval_status,qualifier\n,,USGS-14166000,00060,2026-11-30 05:20:00+00:00,7880,Approved,"[\'ICE\']"\n,,USGS-14166000,00060,2026-11-30 05:35:00+00:00,,Provisional,\n');
    const cl = D.parseUsgs(D.usgsApiToLegacy(cf, {}, null));
    check(cf.length === 2 && cl['14166000'].flow.v.length === 1 && cl['14166000'].flow.t[0] === Date.UTC(2026, 10, 30, 5, 20) && cl['14166000'].flow.q[0] === 'A,ICE', 'usgs api: CSV rows parse to the same series (quoted fields, blanks dropped, space-separated time)');
    const cot = D.projects.filter((p) => p.code === 'COT')[0], gpr = D.projects.filter((p) => p.code === 'GPR')[0];
    check(cot.gage && cot.gage.site === '14153500' && cot.gage.short === 'COTO' && D.projects.filter((p) => p.code === 'FRN')[0].gage.site === '14169000' && D.projects.filter((p) => p.gage).length === 10 && !gpr.gage && /14153500/.test(D.usgsUrl()) && /14162200/.test(D.usgsUrl(null, 3)), 'below-dam gages: COTO on Cottage Grove, none for Green Peter, included in the USGS request');
  }

  // Basin precipitation (js/weather.js)
  {
    const WX = require('./js/weather.js'), Hr = 3600e3, T0 = Date.UTC(2026, 10, 27, 0);
    check(WX.CODES.length === 13 && WX.CODES.every((c) => WX.BASINS[c].area > 0 && WX.BASINS[c].pts.length === 2), 'weather: 13 projects with area and 2 points');
    const u = WX.url(['BLU', 'CGR'], 3, 3);
    check(/latitude=44\.17,44\.23,44\.13,43\.98&/.test(u) && /past_days=3&forecast_days=3/.test(u) && /precipitation_unit=inch/.test(u), 'weather: request URL lists both points per project');
    // two points per project, averaged; negative values floored
    const mk = (vals) => ({ hourly: { time: vals.map((_, i) => (T0 + i * Hr) / 1000), precipitation: vals, freezing_level_height: vals.map(() => 1000), temperature_2m: vals.map(() => 40) } });
    const pj = WX.parse([mk([0.1, 0.2, -0.1]), mk([0.3, 0.0, 0.1])], ['BLU']);
    check(Math.abs(pj.BLU.p[0] - 0.2) < 1e-9 && Math.abs(pj.BLU.p[1] - 0.1) < 1e-9 && pj.BLU.p[2] === 0 && pj.BLU.t[1] === T0 + Hr, 'weather: parse averages points, floors at 0');
    // Freezing level: Open-Meteo answers in the request's length unit. With precipitation_unit=inch (all our requests)
    // hourly_units.freezing_level_height is "ft" (verified 2026-12-04: 4,593 ft = 1,400 m); only "m" is converted.
    const withU = (u) => Object.assign(mk([0.1]), u ? { hourly_units: { freezing_level_height: u } } : {});
    const fzFt = WX.parse([withU('ft'), withU('ft')], ['BLU']).BLU.fz[0], fzM = WX.parse([withU('m'), withU('m')], ['BLU']).BLU.fz[0], fzNone = WX.parse([withU(null), withU(null)], ['BLU']).BLU.fz[0];
    const wxSrc = fs.readFileSync(path.join(__dirname, 'js', 'weather.js'), 'utf8');
    check(fzFt === 1000 && Math.round(fzM) === 3281 && fzNone === 1000 && !/avg\('freezing_level_height', i, 3\.28084\)/.test(wxSrc),
      'weather: freezing level kept in ft when Open-Meteo says "ft" (our imperial requests), converted only from "m" (was ×3.28 on feet: 3.3× too high)');
    // Series: dry 10 h, wet 5 h (0.1/h), now, wet 3 more h, dry 10 h.
    const ser = (arr) => ({ t: arr.map((_, i) => T0 + (i + 1) * Hr), p: arr, fz: arr.map(() => 4000), temp: arr.map(() => 38) });
    const s1 = ser([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const now1 = T0 + 15 * Hr;
    const w1 = WX.summarize(s1, now1, 88);
    check(w1.raining && w1.event && w1.event.end === null && w1.event.start === T0 + 10 * Hr && Math.abs(w1.event.total - 0.5) < 1e-9, 'weather: ongoing event start and total so far');
    check(w1.ends === T0 + 18 * Hr && Math.abs(w1.next6 - 0.3) < 1e-9 && Math.abs(w1.past6 - 0.5) < 1e-9, 'weather: forecast end and 6-h sums');
    check(Math.abs(w1.vol24 - 0.5 * 88 * 53.33) < 1e-6 && Math.abs(w1.vol24cfs - w1.vol24 / 1.9835) < 1e-6, 'weather: rain volume on the basin (ac-ft and cfs-day)');
    const w2 = WX.summarize(s1, T0 + 26 * Hr, 88);
    check(!w2.raining && w2.event.end === T0 + 18 * Hr && w2.nextStart === null, 'weather: dry since the last wet hour, no rain ahead');
    const w3 = WX.summarize(s1, T0 + 5 * Hr, 88);
    check(w3.event === null && w3.nextStart === T0 + 10 * Hr, 'weather: no recent event, next rain start');
    // SNOTEL hourly accumulation (PST stamps)
    const sj2 = WX.parseSnotel([{ stationTriplet: '619:OR:SNTL', data: [{ stationElement: { elementCode: 'PREC' }, values: [{ date: '2026-11-26 16:00', value: 40.1 }, { date: '2026-11-27 10:00', value: 41.0 }, { date: '2026-11-27 16:00', value: 41.3 }, { date: '2026-11-27 17:00', value: null }] }] }]);
    const a2 = sj2['619:OR:SNTL'];
    check(a2.t.length === 3 && a2.t[2] === Date.UTC(2026, 10, 28, 0), 'weather: SNOTEL hourly parse (PST to UTC, nulls dropped)');
    const d24 = WX.accumDiff(a2, Date.UTC(2026, 10, 28, 0, 30), 24), d6 = WX.accumDiff(a2, Date.UTC(2026, 10, 28, 0, 30), 6);
    check(Math.abs(d24.v - 1.2) < 1e-9 && Math.abs(d6.v - 0.3) < 1e-9, 'weather: SNOTEL 24-h and 6-h measured precipitation');
    check(WX.stationsFor('BLU').length >= 1 && WX.stationsFor('FRN').length === 0, 'weather: SNOTEL stations by basin');
    const C = (o) => WX.condition(Object.assign({ wcNow: null, dayNow: 1, ccNow: null, rateNow: 0, tempNow: 45 }, o));
    check(C({ wcNow: 63 }).key === 'rain' && C({ wcNow: 81 }).key === 'rain' && C({ wcNow: 73 }).key === 'snow' && C({ wcNow: 86 }).key === 'snow' && C({ wcNow: 53 }).key === 'drizzle' &&
      C({ wcNow: 67 }).key === 'freezing' && C({ wcNow: 95 }).key === 'thunder' && C({ wcNow: 45 }).key === 'fog' && C({ wcNow: 3 }).key === 'cloudy' && C({ wcNow: 2 }).key === 'partly', 'weather: WMO code to condition');
    check(C({ wcNow: 0 }).label === 'Sunny' && C({ wcNow: 0, dayNow: 0 }).label === 'Clear' && C({ wcNow: 0, dayNow: 0 }).night, 'weather: clear is sunny by day, clear at night');
    check(C({ rateNow: 0.05, tempNow: 30 }).key === 'snow' && C({ rateNow: 0.05 }).key === 'rain' && C({ ccNow: 90 }).key === 'cloudy' && C({}) === null, 'weather: fallback without a weather code');
    const pw = WX.parse([{ hourly: { time: [T0 / 1000], precipitation: [0.1], weather_code: [61], is_day: [1], cloud_cover: [100] } }, { hourly: { time: [T0 / 1000], precipitation: [0.1], weather_code: [73], is_day: [1], cloud_cover: [80] } }], ['BLU']);
    check(pw.BLU.wc[0] === 73 && pw.BLU.cc[0] === 90, 'weather: most significant code of the points, mean cloud cover');
    // Wind: mean speed, highest gust, vector-mean direction (350° and 10° average to north, not 180°)
    const pwd = WX.parse([{ hourly: { time: [T0 / 1000], precipitation: [0], wind_speed_10m: [10], wind_gusts_10m: [30], wind_direction_10m: [350] } }, { hourly: { time: [T0 / 1000], precipitation: [0], wind_speed_10m: [20], wind_gusts_10m: [48], wind_direction_10m: [10] } }], ['BLU']);
    check(pwd.BLU.ws[0] === 15 && pwd.BLU.wg[0] === 48 && (pwd.BLU.wd[0] < 5 || pwd.BLU.wd[0] > 355), 'weather: wind mean speed, max gust, vector-mean direction');
    check(WX.compass(225) === 'SW' && WX.compass(0) === 'N' && WX.compass(355) === 'N' && WX.windLevel(10, 25) === 'calm' && WX.windLevel(10, 35) === 'breezy' && WX.windLevel(32, 20) === 'advisory' && WX.windLevel(10, 46) === 'advisory' && WX.windLevel(10, 58) === 'warning' && WX.windLevel(40, 0) === 'warning', 'weather: compass and NWS wind levels');
    const sw = { t: [1, 2, 3, 4].map((h) => T0 + h * Hr), p: [0, 0, 0, 0], ws: [8, 12, 15, 30], wg: [20, 25, 47, 60], wd: [200, 225, 230, 240], wc: [], day: [], cc: [], fz: [], temp: [] };
    const ww = WX.summarize(sw, T0 + 2.5 * Hr, 88).wind;
    check(ww.speed === 12 && ww.gust === 25 && ww.from === 'SW' && ww.past24.gust === 25 && ww.next24.gust === 60 && ww.next24.t === T0 + 4 * Hr && ww.next24.level === 'warning', 'weather: wind now, past and next-24 h peak gusts');
  }

  // Rain -> runoff -> pool rise (js/runoff.js), NWRFC inflow forecast file (js/inflowfc.js)
  {
    const RO = require('./js/runoff.js'), IF = require('./js/inflowfc.js'), WX = require('./js/weather.js'), Hr = 3600e3, Dy = 24 * Hr, D0 = Date.UTC(2026, 9, 1);
    check(Math.abs(RO.rainVolume(1, 100) - 5333) < 1e-9 && Math.abs(RO.rainVolume(0.5, 389) - 0.5 * 389 * 53.33) < 1e-9, 'runoff: rain volume = in × sq mi × 53.33 ac-ft');
    // Hourly bars (value = total for the hour ending at t); forecast line after now.
    const now = D0 + 10 * Hr, past = { t: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((h) => D0 + h * Hr), v: [0, 0.1, 0.1, 0.1, 0, 0, 0, 0, 0.2, 0.2] };
    const fut = { t: [11, 12, 13].map((h) => D0 + h * Hr), v: [0.3, 0.3, 0], fc: true };
    const sr = RO.spanRain([past, fut], D0 + 1 * Hr, D0 + 12 * Hr, now);
    check(Math.abs(sr.total - 1.3) < 1e-9 && Math.abs(sr.fcst - 0.6) < 1e-9 && sr.n === 11 && sr.nFc === 2 && sr.from === D0 + Hr && sr.to === D0 + 12 * Hr, 'runoff: span rain total and forecast share (bar centres inside the span)');
    const dl = RO.daily([D0 + Hr, D0 + 24 * Hr, D0 + 25 * Hr], [0.1, 0.2, 0.3], 'sum', 1, 1);
    check(dl.t.join() === [D0, D0 + Dy].join() && Math.abs(dl.v[0] - 0.3) < 1e-9 && Math.abs(dl.v[1] - 0.3) < 1e-9, 'runoff: hourly sums stamped at hour end fall into the right day');
    // 40 days, baseflow 500 cfs; 2 in on days 10-11 -> 0.5 ratio over 100 sq mi = 5,333 ac-ft = 2,688.7 cfs-days.
    const mkDays = (f) => { const s = { t: [], v: [] }; for (let d = 0; d < 40; d++) { s.t.push(D0 + d * Dy); s.v.push(f(d)); } return s; };
    const ex = 5333 / 1.9835, excess = { 10: 0.4 * ex, 11: 0.3 * ex, 12: 0.2 * ex, 13: 0.1 * ex };
    const rain = mkDays((d) => (d === 10 || d === 11 ? 1 : 0.02)), inflow = mkDays((d) => 500 + (excess[d] || 0));
    const r1 = RO.deriveRatio(rain, inflow, 100);
    check(!r1.fallback && r1.events === 1 && Math.abs(r1.rainIn - 2) < 1e-9 && Math.abs(r1.ratio - 0.5) < 1e-6 && Math.abs(r1.runoffAcft - 5333) < 1e-6, 'runoff: ratio from a synthetic event = runoff above baseflow / rain volume (0.5) — got ' + r1.ratio);
    const r2 = RO.deriveRatio(rain, mkDays((d) => 500 + (excess[d] || 0) * 4), 100);
    check(!r2.fallback && r2.clamped && r2.ratio === 0.9 && r2.raw > 1.9, 'runoff: ratio clamped to 0.9');
    const r3 = RO.deriveRatio(mkDays((d) => (d === 10 ? 0.5 : 0)), inflow, 100);
    check(r3.fallback && r3.ratio === 0.4 && /0\.5 in/.test(r3.reason), 'runoff: under 1 in of event rain -> default 0.4 with a reason');
    const r4 = RO.deriveRatio(mkDays((d) => (d === 38 || d === 39 ? 1 : 0)), inflow, 100);
    check(r4.fallback && r4.events === 0 && r4.skipped === 1, 'runoff: an event still running off at the end of the record is skipped');
    check(RO.deriveRatio(null, inflow, 100).fallback, 'runoff: no record -> default');
    const pr = RO.poolRise([100, 200], [0, 10000], 150, 500);
    check(Math.abs(pr.stor0 - 5000) < 1e-9 && Math.abs(pr.dElev - 5) < 1e-9 && Math.abs(pr.elev1 - 155) < 1e-9, 'runoff: pool rise from a linear elevation–storage rating (100 ac-ft/ft)');
    check(RO.poolRise([100, 200], [0, 10000], 150, 6000).error && RO.poolRise([100, 200], [0, 10000], 250, 10).error && RO.poolRise(null, null, 1, 1).error, 'runoff: above the rating / outside it / no rating -> error');
    // Inflow forecast file
    const fj = { fetchedAt: '2026-11-28T00:00:00Z', errors: ['DEX DEXO3: no forecast rows'], projects: { COT: { lid: 'COTO3', name: 'X (COTO3)', issued: '2026-11-27T21:50:00.000Z', obs: [[2, 200], [1, 210]], fcst: [[D0 + 6 * Hr, 428.5], [D0, 400], [D0 + 12 * Hr, null]], page: 'https://www.nwrfc.noaa.gov/river/station/flowplot/flowplot.cgi?lid=COTO3' }, FAL: { lid: 'FALO3', fcst: [] } } };
    const fp = IF.parse(fj);
    check(fp.projects.COT && fp.projects.COT.t.join() === [D0, D0 + 6 * Hr].join() && fp.projects.COT.v[1] === 428.5 && fp.projects.COT.issued === Date.UTC(2026, 10, 27, 21, 50) && fp.projects.COT.obs.t[0] === 1 && !fp.projects.FAL, 'inflow forecast: file parsed (sorted, nulls dropped, empty projects left out)');
    const H1 = require('./js/data.js'); H1.levels = require('./js/cwms-levels.js'); H1.history = require('./js/history.js');
    const LY2 = require('./js/layers.js'), cot = H1.projects.find((p) => p.code === 'COT'), hcr = H1.projects.find((p) => p.code === 'HCR');
    const wf = LY2.withInflowFc(cot, { lines: [], src: 'x' }, fp, D0 - Dy, D0 + 3 * Dy);
    check(wf.lines.length === 1 && wf.lines[0].fc && /st-fcl/.test(wf.lines[0].cls) && wf.lines[0].issued === fp.projects.COT.issued && /NWRFC/.test(wf.src), 'inflow forecast: dashed forecast line added to the inflow / outflow strip');
    const wn = LY2.withInflowFc(hcr, { lines: [], src: 'x' }, fp, D0, D0 + Dy);
    check(!wn.lines.length && /No NWRFC inflow forecast for Hills Creek/.test(wn.note), 'inflow forecast: missing project -> strip note — ' + wn.note);
    check(WX.fcDaysFor(Date.now() + 3 * Dy, Date.now()) === 4 && WX.fcDaysFor(Date.now(), Date.now()) === 1 && WX.fcDaysFor(Date.now() + 40 * Dy, Date.now()) === 16, 'weather: forecast days for a window reaching into the future');
    const appF = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), idxF = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    check(/FC_ZONE_H = \{ '24h': 72, '7d': 72, '30d': 168 \}/.test(appF) && /initPrecipSelect\(\)/.test(appF) && idxF.indexOf('js/inflowfc.js') > idxF.indexOf('js/data.js') && idxF.indexOf('js/runoff.js') < idxF.indexOf('js/app.js') && idxF.indexOf('js/inflowfc.js') < idxF.indexOf('js/app.js'), 'trend recorder: forecast zone and rain selection wired; inflowfc/runoff scripts before app');
  }

  // ODEQ 2006 TMDL target: monthly steps (interpolate-string F), degC -> degF
  const odeq = LV.compact({ levels: [{ 'location-level-id': 'DEX.Temp-Water.Inst.0.ODEQ-2006TMDL-Target', 'level-units-id': 'C', 'level-date': '2012-01-01T08:00:00Z',
    'interval-origin': '2012-01-01T08:00:00Z', 'interval-months': 12, 'interpolate-string': 'F',
    'seasonal-values': [{ 'offset-months': 0, 'offset-minutes': 0 }, { value: 6.5, 'offset-months': 3, 'offset-minutes': 0 }, { value: 10.222, 'offset-months': 9, 'offset-minutes': 0 }, { 'offset-months': 11, 'offset-minutes': 0 }] }] }, 'DEX');
  const ov = LV.valueAt(odeq, LV.IDS.odeqTemp, Date.parse('2026-10-30T20:00:00Z'));
  check(ov === 10.222 && Math.abs(H.cToF(ov) - 50.4) < 0.05, 'odeq: step value today 10.222 °C = 50.4 °F');
  check(LV.valueAt(odeq, LV.IDS.odeqTemp, Date.parse('2026-12-15T20:00:00Z')) === null && LV.valueAt(odeq, LV.IDS.odeqTemp, Date.parse('2026-06-15T20:00:00Z')) === 6.5, 'odeq: winter gap null; held value mid-year');
  check(!/ODEQ_AT|odeqEntry/.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')),
    'odeq: no separate ODEQ line at Jasper (temperature targets come from js/temptargets.js, for the water below the dams)');
}

// ---- 2f. Live event feed: detect(prev, next, now) (js/events.js) ---------------------------
console.log('snow and runoff outlook');
{
  const SM = require('./js/snowmelt.js'), WXs = require('./js/weather.js'), SNs = require('./js/snotel.js'), Hr = 3600e3;
  const ser = (n, p, fz, T) => ({ t: Array.from({ length: n }, (_, i) => (i + 1) * Hr), p: Array(n).fill(p), fz: Array(n).fill(fz), temp: Array(n).fill(T) });
  // Late-Nov 2026 McKenzie storm: ~6 in of rain over 3 days at 36–43 °F at the stations (~4,700 ft): freezing level
  // ≈ 6,700 ft. Stations lost 0.7–0.9 in SWE: the released melt (after the pack's liquid-water holding) must land there.
  const ros = SM.outlook(ser(72, 6 / 72, 6700, 45), 0, 72, { code: 'CGR', area: 208, pack: { swe: 10, lo: 4770 } });
  check(ros.kind === 'ros' && ros.meltIn >= 0.7 && ros.meltIn <= 0.9 && ros.meltGrossIn > ros.meltIn && Math.abs(ros.meltGrossIn - ros.meltIn - SM.RETAIN * 10) < 1e-9 && ros.meltAcft > 0 && ros.rainIn > 4 && ros.snowIn > 0 && ros.rainIn + ros.snowIn > 5.99,
    'snowmelt: late-Nov McKenzie rain-on-snow case releases ' + ros.meltIn.toFixed(2) + ' in of melt (gross ' + ros.meltGrossIn.toFixed(2) + ' in less 5% of SWE held as liquid; observed SWE loss 0.7–0.9 in)');
  const cap = SM.outlook(ser(72, 6 / 72, 6700, 45), 0, 72, { code: 'CGR', area: 208, pack: { swe: 0.3, lo: 4770 } });
  check(Math.abs(cap.meltGrossIn - 0.3) < 1e-9 && Math.abs(cap.meltIn - 0.3 * (1 - SM.RETAIN)) < 1e-9, 'snowmelt: melt capped at the SWE on the ground (less the liquid the pack holds)');
  // Cold storm: freezing level 2,500 ft -> snow level 1,500 ft, below Cougar's pool: everything is stored as snow.
  const cold = SM.outlook(ser(72, 1.5 / 72, 2500, 30), 0, 72, { code: 'CGR', area: 208, pack: { swe: 10, lo: 3740 } });
  check(cold.kind === 'snow' && cold.rainIn === 0 && cold.runoffAcft === 0 && cold.meltIn === 0 && Math.abs(cold.storedAcft - 1.5 * 208 * 53.33) < 1,
    'snowmelt: cold storm (snow level below the basin) is all held as snow: ' + Math.round(cold.storedAcft) + ' ac-ft, no runoff');
  // Split: snow level in the middle of the basin's elevation range -> half rain, half snow; runoff = rain × ratio × area.
  const half = SM.outlook(ser(24, 0.1, (1700 + 7000) / 2 + 1000, 40), 0, 24, { code: 'CGR', area: 100, ratio: 0.5, pack: null });
  check(Math.abs(half.rainIn - 1.2) < 1e-9 && Math.abs(half.snowIn - 1.2) < 1e-9 && Math.abs(half.runoffAcft - 1.2 * 100 * 53.33 * 0.5) < 1e-6 && half.kind === 'rain',
    'snowmelt: rain below / snow above the snow level (1,000 ft under the freezing level), linear elevation split; runoff = rain × ratio × area');
  const dry = SM.outlook(ser(72, 0, 8000, 50), 0, 72, { code: 'CGR', area: 208, pack: { swe: 10, lo: 4770 } });
  const outside = SM.outlook(ser(72, 0.2, 8000, 50), 72 * Hr, 24, { code: 'CGR', area: 208 });
  check(dry.kind === 'dry' && dry.runoffAcft === 0 && outside.precipIn === 0, 'snowmelt: dry forecast (and hours outside the window) give no runoff');
  const pk = SM.pack(SNs.STATIONS.filter((x) => x.basin === 'McKenzie'), { '619:OR:SNTL': { swe: { v: [3, 4] } }, '733:OR:SNTL': { swe: { v: [0] } }, '719:OR:SNTL': { swe: { v: [6] } } });
  check(pk.n === 2 && pk.swe === 5 && pk.lo === 4770 && SM.pack([], {}) === null, 'snowmelt: snowpack from SNOTEL (mean SWE of stations with snow; pack bottom = lowest of them)');
  const tot = SM.total([{ area: 100, o: half }, { area: 300, o: cold }]);
  check(Math.abs(tot.rainIn - 0.3) < 1e-9 && tot.runoffAcft === half.runoffAcft && tot.storedAcft === half.storedAcft + cold.storedAcft, 'snowmelt: totals sum volumes and area-weight the inches');
  check(WXs.CODES.every((c) => SM.HYPSO[c] && SM.HYPSO[c][1] > SM.HYPSO[c][0] && c in SM.PACK_BASIN) && Object.values(SM.PACK_BASIN).every((b) => b === null || SNs.STATIONS.some((x) => x.basin === b)),
    'snowmelt: an elevation range and a snowpack basin for each of the 13 basins');
  const appS = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), htmlS = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(/\(runoffLine\(\) \|\| '<div class="bal-v">/.test(appS) && /snowOutlook\(feeds\.map/.test(appS) && !/class="ro-chip|bal-ro-card/.test(appS) && htmlS.indexOf('js/snowmelt.js') > 0 && htmlS.indexOf('js/snowmelt.js') < htmlS.indexOf('js/app.js'),
    'snowmelt: one runoff line in the basin balance (its own Runoff · 72 h cell) and a forward line in the snow card (no new card or chips); script loads before app.js');
}

console.log('map dams');
{
  const appM = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cssM = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/function riverAngle\(x, y\)/.test(appM) && /rotate\(' \+ \(damAngle\[e\.id\] \+ 90\)/.test(appM) && /rr \? 16 : 22, T = rr \? 7 : 9/.test(appM) && /<circle class="body" r="5\.5"\/>/.test(appM),
    'map: dams drawn as a wall across the river (rotated to the nearest river segment), smaller for re-regulating dams; gauges smaller circles');
  check(/\.node\.dam \.node-label \{[^}]*font-weight: 800/.test(cssM) && /\.node\.station \.node-label \{[^}]*font-weight: 500/.test(cssM) && /\.node\.station \.body \{[^}]*stroke-width: 1\.2/.test(cssM) && /\.node\.station:hover \.body/.test(cssM),
    'map: dam labels heavier than gauge labels; gauges recede; hover outline reaches gauges too');
  // The glyph angle: across a horizontal river the wall is vertical.
  const H0 = require('./js/data.js'), dams = H0.projects.filter((p) => /Re-regulating/.test(p.purpose || '')).map((p) => p.code).sort().join();
  check(dams === 'BCL,DEX', 'map: the re-regulating dams (smaller glyph) are Big Cliff and Dexter');
  const rl = appM.slice(appM.indexOf('  function renderList()'), appM.indexOf('  function netLimit()'));
  check(/rowAge\(\[el, oi \? null : inn, oo \? null : out\]\)/.test(rl) && /rowAge\(\[l\]\)/.test(rl) && !/ageChip\(/.test(rl) && /\.ws-name \.row-age \{/.test(cssM),
    'board: one age chip per stale row (after the name), none inside the number cells (an inflow / outflow over 3 h old carries its own short age instead, and is left out of the row chip); stale cells stay purple');
  // Label boxes (approx. 6.4 px per character at 10.5 px mono, 9 px tall above the baseline) must not overlap each
  // other or sit on a dam glyph (±11 px around the dam).
  const allN = H0.projects.concat(H0.stations).filter((e) => e.map), box = (e) => {
    const w = 6.4 * (e.short || e.name).length, x0 = e.map.x + e.map.lx - (e.map.anchor === 'end' ? w : e.map.anchor === 'middle' ? w / 2 : 0), y1 = e.map.y + e.map.ly;
    return { x0, x1: x0 + w, y0: y1 - 9, y1, n: e.code || e.id };
  };
  const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1, bx = allN.map(box), clash = [];
  bx.forEach((a, i) => bx.forEach((b, j) => { if (j > i && hit(a, b)) clash.push(a.n + '/' + b.n); }));
  H0.projects.forEach((d) => bx.forEach((b) => { if (b.n !== d.code && hit(b, { x0: d.map.x - 11, x1: d.map.x + 11, y0: d.map.y - 11, y1: d.map.y + 11 })) clash.push(b.n + ' on ' + d.code); }));
  check(clash.length === 0, 'map: no label overlaps another label or sits on a dam glyph' + (clash.length ? ' — ' + clash.join(', ') : ''));
  const idxM = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), lgM = idxM.slice(idxM.indexOf('<div class="map-legend">'), idxM.indexOf('</div>', idxM.indexOf('<div class="map-legend">')));
  const symRow = lgM.slice(lgM.indexOf('lg-sym'), lgM.indexOf('lg-st'));
  check(/\.lg-row \+ \.lg-row \{[^}]*border-top/.test(cssM) && (symRow.match(/<li>/g) || []).length === 3 && /\.map-legend \.lg-st'/.test(appM) && /class="lg-dam" x="-11"/.test(lgM) && /class="lg-dam rereg"/.test(lgM) && /class="lg-station"/.test(lgM) && (lgM.match(/<li[ >]/g) || []).length === 7 && /light watch[^<]*<\/span>Off rule curve/.test(lgM) && /light stale[^<]*<\/span>Stale data/.test(lgM) && /light low[^<]*<\/span>No data<\/li>/.test(lgM) &&
    ['.light.stale', '.status.stale .icon', '.node .core.stale', '.tag.stale'].every((k) => cssM.indexOf(k) >= 0) && /--stale: #/.test(cssM),
    'map: legend in two rows below the map (symbols, then status), separated by a rule, with the dam, re-regulating dam and gauge glyphs and the status lights (OK · off rule curve · stale data · no data); stale is purple everywhere status shows');
}

console.log('schedule view (compact)');
{
  const vmS = require('vm'), srcS = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8'), D0 = require('./js/data.js');
  const sb = { views: {}, freshness: D0.freshness, SETTINGS: D0.SETTINGS, http: {} };
  vmS.runInNewContext(srcS, { self: { HYDRO: sb }, Intl, Date, Math, document: { addEventListener() {} }, localStorage: { getItem() { return null; } } });
  const V = sb.views.schedule, now = Date.now();
  const p = { code: 'LOP', name: 'Lookout Point', pool: 753.0, poolT: now - 3600e3, target: 750, targetWhy: 'Injunction target', release24: 1370, floor: 1350, Q0: 3000 };
  check(V._shortWhy(p) === 'Draft to 750.0 (injunction)' && V._shortWhy(Object.assign({}, p, { pool: 745, target: 750, targetWhy: 'rule curve', release24: 1350 })) === 'Fill to 750.0 (rule) · at minimum',
    'schedule: one short “why” per project (draft / fill / hold to target, at minimum)');
  const pts = [{ id: 'salem', name: 'Willamette at Salem', codes: ['LOP'], projected: 18000, minimum: 6500, flag: '' }, { id: 'albany', name: 'Willamette at Albany', codes: ['LOP'], projected: 4000, minimum: 5000, flag: 'below minimum' }, { id: 'harrisburg', name: 'Willamette at Harrisburg', codes: ['LOP'], projected: 5000, flag: '' }];
  const rc = V._riverCell(p, pts);
  check(/Salem ✓/.test(rc) && /sc3-pt risk[^>]*>Albany ⚠/.test(rc) && !/Harrisburg/.test(rc), 'schedule: river column = Salem / Albany / Mehama / Jefferson met (✓) or at risk (⚠ below minimum / above action)');
  sb.boardStatus = (c) => (c === 'LOP' ? { level: 'watch', label: 'BELOW INJUNCTION', reason: 'x' } : null);
  check(V._statusOf(p).level === 'watch' && V._statusOf(Object.assign({}, p, { code: 'HCR', poolT: now - 5 * 3600e3 })).level === 'stale' && V._statusOf(Object.assign({}, p, { code: 'HCR' })).level === 'pending' && V._statusOf({ error: 'x' }).level === 'low',
    'schedule: status light is the board’s (same colours); before live data only stale / no data from the schedule’s pool time');
  // Accuracy: latest grade per row (H/C/M), 30-day hit share in the header, a 30-day strip in the opened row.
  const g = (x, err, agree) => ({ g: x, dev: Math.abs(err), err, dq: -120, agree, model: 0.1, b: 0.5, bf: 200 });
  V._setScores({ days: [{ date: '2026-11-24', projects: { LOP: g('hit', 0.1, true) } }, { date: '2026-11-25', projects: { LOP: g('miss', -1.4, false), DEX: { g: 'hit', dev: 0, err: 2, dq: 0, agree: true, model: 0, b: null, bf: 279 } } }],
    summary: { d30: { from: '2026-10-27', to: '2026-11-25', projects: { LOP: { n: 30, hit: 0.9, close: 0.1, miss: 0, poolErr: 0.2, agree: 0.8, model: 0.1 }, DEX: { n: 10, hit: 0.5, close: 0.2, miss: 0.3, poolErr: 0.3, agree: 1, model: 0.1 } }, points: { salem: { n: 30, met: 0.9 } } } } });
  const gc = V._gradeCell('LOP'), sl = V._scoreLine(), sp = V._strip('LOP');
  check(/class="sc3-g miss"[^>]*>M</.test(gc) && /Nov 25: miss — pool ended −1\.40 ft from the expected \(band ±0\.50 ft\) · release differed from USACE’s/.test(gc) && /model error \+0\.10 ft/.test(gc) && /its power pool/.test(V._gradeCell('DEX')) && V._gradeCell('FOS').indexOf('—') > 0,
    'schedule accuracy: latest grade per row as H/C/M with expected-vs-actual pool, band, agreement and model error in the tooltip');
  check(/30-day: <b>80% hit<\/b>/.test(sl) && /Salem minimum met 90%/.test(sl) && (sp.match(/sc3-gs /g) || []).length === 2 && /sc3-gs miss/.test(sp) && /hit 90% · close 10% · miss 0%/.test(sp),
    'schedule accuracy: 30-day hit share over all project-days in the header; 30-day grade strip and shares in the opened row');
  check(/data-sc3-row/.test(srcS) && /<details class="sc2-sec"[^>]*><summary>Options · recompute from live data/.test(srcS) && /methodsHTML\(\)/.test(srcS) && /backtestHTML\(\)/.test(srcS) && !/function scheduleHTML|function checkHTML/.test(srcS) && !/data-sc2="(un)?confirm"|sched-confirm|>Confirm</.test(srcS),
    'schedule: answer-first summary table with rows that expand to the detail; options, methods and backtest collapsed; no second full table; no Confirm (reference only)');
}

console.log('events');
{
  const EV = require('./js/events.js'), Hr = 3600e3, NOW = Date.UTC(2026, 10, 28, 18);
  // Hourly basin series from NOW - 48 h to NOW + 24 h; wet(i) gives in/hr for the hour ending NOW + i h.
  const wxSeries = (wet) => { const t = [], p = [], ws = [], wg = [], wd = []; for (let i = -48; i <= 24; i++) { t.push(NOW + i * Hr); p.push(wet(i)); ws.push(8); wg.push(15); wd.push(200); } return { t, p, ws, wg, wd, fz: t.map(() => 5000), temp: t.map(() => 45), wc: [], day: [], cc: [] }; };
  const wx = (s, code) => ({ fetchedAt: NOW, error: null, basins: { [code || 'BLU']: s } });
  const snapOf = (o) => Object.assign({ at: NOW, wx: null, hz: null, pw: null, nwps: null, snap: null }, o);
  const dry = wxSeries(() => 0), raining = wxSeries((i) => (i >= -1 && i <= 8 ? 0.12 : 0));
  check(EV.detect(null, snapOf({ wx: wx(raining) }), NOW).length === 0, 'events: no events on the first load (no previous snapshot)');
  check(EV.detect(snapOf({}), snapOf({ wx: wx(raining) }), NOW).length === 0, 'events: a source seen for the first time is seeded silently');
  {
    const pj = (i, o) => ({ projects: { 'cougar': { inflow: { t: [NOW - 900e3], v: [i] }, out: { t: [NOW - 900e3], v: [o] } } } });
    const up = EV.detect(snapOf({ snap: pj(800, 700) }), snapOf({ snap: pj(1400, 700) }), NOW).filter((e) => e.kind === 'net');
    const back = EV.detect(snapOf({ snap: pj(1400, 700) }), snapOf({ snap: pj(900, 700) }), NOW).filter((e) => e.kind === 'net');
    const quiet = EV.detect(snapOf({ snap: pj(800, 700) }), snapOf({ snap: pj(900, 700) }), NOW).filter((e) => e.kind === 'net');
    const old = EV.detect(snapOf({ snap: { projects: { cougar: { inflow: { t: [NOW - 10 * Hr], v: [800] }, out: { t: [NOW - 900e3], v: [700] } } } } }), snapOf({ snap: { projects: { cougar: { inflow: { t: [NOW - 10 * Hr], v: [2000] }, out: { t: [NOW - 900e3], v: [700] } } } } }), NOW).filter((e) => e.kind === 'net');
    check(EV.netLimit() === 500 && up.length === 1 && up[0].level === 'watch' && /filling: net \+700/.test(up[0].title) && back.length === 1 && back[0].level === 'info' && !quiet.length && !old.length,
      'events: net flow crossing ±500 cfs alerts (filling/drafting), back in balance is info, small or stale changes are quiet');
  }
  const st = EV.detect(snapOf({ wx: wx(dry) }), snapOf({ wx: wx(raining) }), NOW);
  const rs = st.filter((e) => e.kind === 'rain' && /^rain:start:BLU:/.test(e.id))[0];
  check(rs && rs.title === 'Rain started above Blue River' && /0\.12 in last hour/.test(rs.detail) && /forecast 0\.96 in next 24 h/.test(rs.detail) && rs.entityId === 'blue-river' && rs.time === NOW, 'events: rain started (amount last hour, next-24-h forecast, where)' + (rs ? ' — ' + rs.detail : ''));
  check(EV.detect(snapOf({ wx: wx(raining) }), snapOf({ wx: wx(raining) }), NOW).length === 0, 'events: unchanged data -> no events');
  const wetThen = wxSeries((i) => (i >= -14 && i <= -7 ? 0.1 : 0));
  const sp = EV.detect(snapOf({ at: NOW - 6 * Hr, wx: wx(wetThen) }), snapOf({ wx: wx(wetThen) }), NOW).filter((e) => /^rain:stop:BLU:/.test(e.id))[0];
  check(sp && sp.title === 'Rain stopped above Blue River' && /^0\.80 in this event/.test(sp.detail), 'events: rain stopped, with the event total' + (sp ? ' — ' + sp.detail : ''));
  const lopDex = EV.detect(snapOf({ wx: wx(dry, 'LOP') }), snapOf({ wx: wx(raining, 'LOP') }), NOW).filter((e) => /^rain:start:/.test(e.id));
  check(lopDex.length === 1 && /Lookout Point \/ Dexter/.test(lopDex[0].title), 'events: basins shared by two projects report once');
  const heavy = wxSeries((i) => (i > -6 && i <= 0 ? 0.2 : 0)), lighter = wxSeries((i) => (i > -6 && i <= 0 ? 0.05 : 0));
  const hv = EV.detect(snapOf({ wx: wx(lighter) }), snapOf({ wx: wx(heavy) }), NOW);
  check(hv.some((e) => /^rain:p6:0\.5:BLU/.test(e.id)) && hv.some((e) => /^rain:p6:1:BLU/.test(e.id) && e.level === 'alert'), 'events: heavy-rain milestones (past 6 h crosses 0.5 and 1 in)');
  const windy = wxSeries(() => 0); windy.wg = windy.wg.map(() => 50); windy.ws = windy.ws.map(() => 25);
  const wn = EV.detect(snapOf({ wx: wx(dry) }), snapOf({ wx: wx(windy) }), NOW).filter((e) => e.kind === 'wind')[0];
  check(wn && wn.level === 'watch' && /advisory/.test(wn.title) && /Gusts 50 mph/.test(wn.detail), 'events: wind gusts reach advisory level');
  // Fires
  const hz = (fires, alerts) => ({ fetchedAt: NOW, fires: fires || [], alerts: alerts || [], firesError: null, alertsError: null });
  const fire = { id: '2026-ORWIF-001', name: 'Tidbits Fire', type: 'wildfire', acres: 120, contained: 5, cause: 'Lightning', lat: 44.2, lon: -122.3, near: { code: 'BLU', name: 'Blue River', mi: 3.2, dir: 'NE' } };
  const nf = EV.detect(snapOf({ hz: hz([]) }), snapOf({ hz: hz([fire]) }), NOW);
  check(nf.length === 1 && nf[0].kind === 'fire' && nf[0].title === 'New wildfire: Tidbits Fire' && /120 ac · 5% contained · 3 mi NE of Blue River/.test(nf[0].detail) && nf[0].level === 'alert' && nf[0].entityId === 'blue-river', 'events: new wildfire (acres, containment, distance/direction from nearest project)');
  check(EV.detect(snapOf({ hz: hz([fire]) }), snapOf({ hz: hz([fire]) }), NOW).length === 0 && EV.detect(snapOf({ hz: Object.assign(hz([]), { firesError: 'x' }) }), snapOf({ hz: hz([fire]) }), NOW).length === 0, 'events: known fire or failed previous fire request -> no event');
  const grown = EV.detect(snapOf({ hz: hz([fire]) }), snapOf({ hz: hz([Object.assign({}, fire, { acres: 400, contained: 40 })]) }), NOW);
  check(grown.some((e) => /grew to 400 ac/.test(e.title)) && grown.some((e) => /40% contained/.test(e.title)), 'events: fire growth and containment change');
  const rw = EV.detect(snapOf({ hz: hz([], []) }), snapOf({ hz: hz([], [{ event: 'Red Flag Warning', area: 'Lane County Cascades', fire: true, onset: NOW, ends: NOW + 12 * Hr }]) }), NOW)[0];
  const rwOff = EV.detect(snapOf({ hz: hz([], [{ event: 'Wind Advisory', area: 'Lane County', onset: NOW }]) }), snapOf({ hz: hz([], []) }), NOW)[0];
  check(rw && rw.kind === 'alert' && rw.fire && /Red Flag Warning issued \(fire weather\)/.test(rw.title) && rw.level === 'alert' && rwOff && /Wind Advisory ended/.test(rwOff.title), 'events: NWS alert issued (fire weather flagged) and ended');
  // Power
  const util = (inc) => ({ key: 'epud', name: 'Emerald PUD', served: 22000, incidents: inc, regions: [], out: inc.reduce((a, x) => a + x.n, 0) });
  const pw = (inc, bpa) => ({ fetchedAt: NOW, utilities: [util(inc)], bpa: bpa ? { items: bpa } : null });
  const o12 = { id: 'A1', n: 12, cause: 'Tree on line', area: 'Creswell' }, o4 = { id: 'B2', n: 4 };
  const po = EV.detect(snapOf({ pw: pw([]) }), snapOf({ pw: pw([o12, o4]) }), NOW);
  check(po.length === 1 && po[0].kind === 'power' && po[0].title === 'Power outage: Emerald PUD, 12 customers' && /Creswell · Tree on line/.test(po[0].detail), 'events: new outage >= 10 customers (utility, customers, area, cause); < 10 ignored');
  const rest = EV.detect(snapOf({ pw: pw([o12, o4]) }), snapOf({ pw: pw([]) }), NOW);
  check(rest.length === 1 && rest[0].title === 'Power restored: Emerald PUD, 12 customers', 'events: outage >= 10 restored (small one silent)');
  const tot = EV.detect(snapOf({ pw: pw([o12]) }), snapOf({ pw: pw([o12, { id: 'D4', n: 60 }, { id: 'E5', n: 50 }]) }), NOW);
  const big = EV.detect(snapOf({ pw: pw([o12]) }), snapOf({ pw: pw([o12, { id: 'C3', n: 520 }]) }), NOW);
  check(tot.some((e) => /^pw:total:epud:100:/.test(e.id)) && !tot.some((e) => /^pw:total:epud:500:/.test(e.id)) &&
    big.length === 1 && big[0].level === 'alert' && /520 customers/.test(big[0].title), 'events: utility total crosses 100 (one large new outage reports itself, not a second total line)');
  const rainF = EV.detect(snapOf({ wx: wx(dry) }), snapOf({ wx: wx(wxSeries((i) => (i >= -1 && i <= 12 ? 0.12 : 0))) }), NOW);
  check(rainF.some((e) => /^rain:start:/.test(e.id)) && !rainF.some((e) => /^rain:f24:/.test(e.id)), 'events: rain start already carries the 24-h forecast (no second line)');
  const trip = { id: '9', table: 'Transmission Line Interruptions', name: 'Lookout Point-Alvey No 1 115kV line', kv: 115, type: 'Auto', cause: 'Lightning', stillOut: true, out: '2026-11-28T17:40:00.000Z' };
  const bt = EV.detect(snapOf({ pw: pw([], []) }), snapOf({ pw: pw([], [trip, Object.assign({}, trip, { id: '10', type: 'Plan' })]) }), NOW);
  check(bt.length === 1 && /BPA line tripped: Lookout Point-Alvey/.test(bt[0].title) && bt[0].level === 'alert', 'events: new unplanned BPA line trip (planned ignored)');
  // NWS river forecast
  const gauge = (issued) => ({ 'mckenzie-vida': { lid: 'VIDO3', gauge: { lid: 'VIDO3', name: 'McKenzie River near Vida', thresholds: null, forecast: { issued, t: [NOW + 3 * Hr, NOW + 33 * Hr, NOW + 60 * Hr], stage: [5.1, 6.2, 5.8], flow: [8000, 10500, 9800] } }, error: null } });
  const issuedA = Date.UTC(2026, 10, 28, 11, 40), issuedB = Date.UTC(2026, 10, 28, 17, 40);
  const fc = EV.detect(snapOf({ nwps: gauge(issuedA) }), snapOf({ nwps: gauge(issuedB) }), NOW);
  check(fc.length === 1 && fc[0].kind === 'forecast' && fc[0].title === 'New NWS forecast for McKenzie near Vida' && /^Issued 9:40 AM · peak 6\.2 ft Sun 7 PM/.test(fc[0].detail) && fc[0].entityId === 'mckenzie-vida', 'events: new NWS river forecast (issued, peak stage and when)' + (fc[0] ? ' — ' + fc[0].detail : ''));
  check(EV.detect(snapOf({ nwps: gauge(issuedB) }), snapOf({ nwps: gauge(issuedB) }), NOW).length === 0, 'events: same forecast issue -> no event');
  // Release change at the below-dam gage
  const gage = (vals, t0) => ({ t: vals.map((_, i) => t0 + i * 15 * 60e3), v: vals });
  const proj = (s) => ({ projects: { 'cottage-grove': { gage: s } }, stations: {} });
  const T0 = NOW - 2 * Hr;
  const before = gage([56, 56, 56, 56, 56, 56], T0), after = gage([56, 56, 56, 56, 56, 56, 148], T0);
  const rl = EV.detect(snapOf({ snap: proj(before) }), snapOf({ snap: proj(after) }), NOW);
  check(rl.length === 1 && rl[0].kind === 'release' && rl[0].title === 'COTO up 56 → 148 cfs (Cottage Grove release)' && rl[0].entityId === 'cottage-grove' && rl[0].level === 'watch', 'events: release change at the below-dam gage (>= 20% and >= 50 cfs in ~30 min)');
  const later = gage([56, 56, 56, 56, 56, 56, 148, 150], T0);
  check(EV.detect(snapOf({ snap: proj(after) }), snapOf({ snap: proj(later) }), NOW).length === 0, 'events: a release change is reported once, not again on the next reading');
  const small = gage([56, 56, 56, 56, 56, 56, 90], T0), pct = gage([2000, 2000, 2000, 2000, 2000, 2000, 2100], T0);
  check(EV.detect(snapOf({ snap: proj(before) }), snapOf({ snap: proj(small) }), NOW).length === 0 && EV.detect(snapOf({ snap: proj(gage([2000, 2000, 2000, 2000, 2000, 2000], T0)) }), snapOf({ snap: proj(pct) }), NOW).length === 0, 'events: small changes (< 50 cfs, or < 20%) ignored');
  // Remembered ids: the same event is not announced twice
  const store = { seen: [], events: [], readAt: 0, read: {}, desktop: false, off: [] };
  const f1 = EV.remember(store, nf), f2 = EV.remember(store, EV.detect(snapOf({ hz: hz([]) }), snapOf({ hz: hz([fire]) }), NOW + 60e3));
  check(f1.length === 1 && f2.length === 0 && store.events.length === 1 && store.seen.length === 1, 'events: de-duplicated by stable id across polls');
  const ehtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), eapp = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  check(/id="ev-bell"/.test(ehtml) && /id="ev-panel"/.test(ehtml) && /id="toasts"/.test(ehtml) && ehtml.indexOf('js/events.js') < ehtml.indexOf('js/notify.js') && ehtml.indexOf('js/notify.js') < ehtml.indexOf('js/app.js') &&
    (eapp.match(/trackEvents\(\);/g) || []).length >= 4, 'events: bell, panel, toasts wired; detection runs after each data source');
  check(!/\.sc\[open\]\s*\{[^}]*grid-column/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')), 'status cards: an open card no longer spans the row (its body is an overlay)');
}

// ---- 2g. Hourly Snapshot + long-range history (fixtures) ---------------------------------
console.log('snapshot / history');
{
  const SN = require('./js/snapshot.js');
  const HI = require('./js/history.js');
  const keys = [].concat(...SN.GROUPS.map((g) => g.items.map((it) => it.key)));
  check(SN.GROUPS.map((g) => g.code).join() === 'HCR,LOP,DEX,CGR', 'snapshot: groups HCR, LOP, DEX, CGR in order');
  check(keys.join() === 'HCR.elev,HCR.tw,HCRO,LOP.elev,DEX.fb,DEX.tw,DEXO,CGR.fb,CGR.tw,CGRO', 'snapshot: the 10 requested values');
  const item = (k) => [].concat(...SN.GROUPS.map((g) => g.items)).find((it) => it.key === k);
  check(item('HCRO').main.site === '14145500' && item('DEXO').main.site === '14150000' && item('CGRO').main.site === '14159500', 'snapshot: HCRO/DEXO/CGRO = USGS 14145500/14150000/14159500');
  check(item('DEX.tw').main.name === 'DEX.Elev-Tailwater.Inst.0.0.MIXED-REV' && item('LOP.elev').main.name === 'LOP.Elev-Forebay.Inst.0.0.MIXED-REV', 'snapshot: CWMS series ids');
  check(item('HCR.tw').main.site === '14145110' && item('CGR.tw').main.site === '14159410' && item('HCR.tw').main.param === '00065' && !item('HCR.tw').none && !item('CGR.tw').none, 'snapshot: HCR/CGR tailwater = USGS dam tailwater gages 14145110/14159410 (datum 0 ft NGVD29)');
  {
    const st = SN.state, it = item('HCRO'), hr = Date.parse('2026-10-31T04:00:00Z');
    st.series['usgs:14145500:00060'] = { t: [hr - 900e3, hr, hr + 900e3], v: [900, 1000, 1100] };
    st.series['usgs:14145500:00065'] = { t: [hr - 900e3, hr, hr + 900e3], v: [2.9, 3.0, 3.1] };
    const a = SN.shown(SN.itemModel(it, hr + 20 * 60e3));
    check(a.hour && a.v === 1000 && a.sub === 3.0 && a.t === hr, 'snapshot: one value = the :00 reading (with its stage) once published');
    const b = SN.shown(SN.itemModel(it, hr + 3600e3 + 5 * 60e3));
    check(!b.hour && b.v === 1100 && b.sub === 3.1 && b.t === hr + 900e3, 'snapshot: :00 not yet published -> latest, marked as latest');
    check(/\[latest /.test(SN.groupText(SN.GROUPS[0], hr + 3600e3 + 5 * 60e3)) && !/\[latest /.test(SN.groupText(SN.GROUPS[0], hr + 20 * 60e3).split('HCRO')[1]), 'snapshot: copy text labels latest only when :00 is missing');
    delete st.series['usgs:14145500:00060']; delete st.series['usgs:14145500:00065'];
  }
  const t20 = Date.parse('2026-10-31T03:00:00Z'); // 20:00 PDT
  check(SN.topOfHour(t20 + 47 * 60e3) === t20, 'snapshot: top of hour');
  check(SN.nextPollAt(Date.parse('2026-10-31T03:47:12Z')) === Date.parse('2026-10-31T03:50:40Z'), 'snapshot: next poll on the 5-minute mark + 40 s');
  check(SN.nextPollAt(Date.parse('2026-10-31T03:45:40Z')) === Date.parse('2026-10-31T03:50:40Z'), 'snapshot: poll exactly on a mark schedules the next one');
  const ser = { t: [t20 - 3600e3, t20 - 900e3, t20, t20 + 900e3], v: [1, 2, 3, 4] };
  const hv = SN.hourValue(ser, t20 + 40 * 60e3);
  check(hv.v === 3 && !hv.pending, 'snapshot: :00 value is the reading stamped exactly at the hour');
  const hp = SN.hourValue({ t: [t20 - 3600e3, t20 - 900e3], v: [1, 2] }, t20 + 10 * 60e3);
  check(hp.pending && hp.v === 1 && hp.prevT === t20 - 3600e3, 'snapshot: :00 not yet published -> pending, previous hour shown');
  check(SN.ageClass(t20, t20 + 30 * 60e3) === 'ok' && SN.ageClass(t20, t20 + 60 * 60e3) === 'lag' && SN.ageClass(t20, t20 + 120 * 60e3) === 'stale' && SN.ageClass(null, t20) === 'none', 'snapshot: age classes 45/90 min');
  const pc = SN.parseCwms({ values: [[2, 5, 0], [1, null, 0], [1, 4, 0]] });
  check(pc.t.join() === '1,2' && pc.v.join() === '4,5', 'snapshot: CWMS parse drops nulls, sorts');
  const pu2 = SN.parseUsgs({ value: { timeSeries: [{ sourceInfo: { siteCode: [{ value: '14150000' }] }, variable: { variableCode: [{ value: '00060' }], noDataValue: -999999 },
    values: [{ value: [{ value: '1250', dateTime: '2026-10-30T20:00:00.000-07:00' }, { value: '-999999', dateTime: '2026-10-30T20:05:00.000-07:00' }] }] }] } });
  check(pu2['usgs:14150000:00060'].v.join() === '1250' && pu2['usgs:14150000:00060'].t[0] === t20, 'snapshot: USGS parse keyed by site+param, no-data dropped');
  check(/sites=14145100,14145500|parameterCd=/.test(SN.usgsUrl()) && /period=PT3H/.test(SN.usgsUrl()), 'snapshot: one USGS request, last 3 h');
  // history
  check(HI.RANGES['30d'] === 30 && HI.RANGES['6m'] === 182 && HI.RANGES['1y'] === 365, 'history: ranges 30 D / 6 MO / 1 YR');
  check(Object.keys(HI.LAKE_SITE).length === 10 && HI.LAKE_SITE.LOP === '14149000' && HI.LAKE_SITE.FRN === '14168000', 'history: USGS lake gage for the 10 projects that have one');
  check(HI.pacificMidnight(2026, 11, 1) === Date.parse('2026-11-01T07:00:00Z') && HI.pacificMidnight(2026, 12, 1) === Date.parse('2026-12-01T08:00:00Z'), 'history: Pacific midnight (PDT and PST)');
  check(HI.dvTime('2026-10-29T00:00:00.000', true) === Date.parse('2026-10-30T07:00:00Z'), 'history: USGS 24:00 observation stamped at end of day');
  const mt = HI.monthTicks(Date.parse('2026-05-01T00:00:00Z'), Date.parse('2026-10-31T00:00:00Z'));
  check(mt.map((o) => o.m).join() === '5,6,7,8,9,10' && mt[0].t === Date.parse('2026-05-01T07:00:00Z'), 'history: monthly ticks at Pacific month starts');
  const wk = HI.dayTicks(Date.parse('2026-10-01T00:00:00Z'), Date.parse('2026-10-31T00:00:00Z'), true);
  check(wk.every((o) => o.dow === 1) && wk.length === 4 && wk[0].t === Date.parse('2026-10-05T07:00:00Z'), 'history: weekly ticks on Mondays');
  const bm = HI.bucketMean({ t: [0, 1000, 3600e3, 3600e3 + 1], v: [1, 3, 10, 20] }, 3600e3);
  check(bm.t.join() === '1800000,5400000' && bm.v.join() === '2,15', 'history: bucket means');
  const al = HI.appendLive({ t: [1, 2], v: [1, 2] }, { t: [1, 2, 3600e3 * 5, 3600e3 * 5 + 10], v: [9, 9, 4, 6] });
  check(al.t.length === 3 && al.v[2] === 6 && al.t[2] === 3600e3 * 5 + 10, 'history: live points appended after the history, last reading per hour (real timestamps)');
  const html2 = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(!html2.includes('id="snapshot"') && !html2.includes('js/snapshot.js'), 'Hourly Snapshot removed from the page (js/snapshot.js kept, unused)');
  check(['24h', '7d', '30d', '6m', '1y'].every((r) => html2.includes('data-range="' + r + '"')), 'trend: 24 H, 7 D, 30 D, 6 MO, 1 YR buttons');
  check(html2.indexOf('js/history.js') > html2.indexOf('js/data.js') && html2.indexOf('js/history.js') < html2.indexOf('js/views/tools.js'), 'script order: history after data, before views');
  check(!html2.includes('#/teacup') && !html2.includes('views/teacup.js') && html2.includes('id="res-list"') && html2.includes('id="basin-map"'), 'Teacup page folded into Overview (mini teacups in the list, levels in More)');
}

// ---- 2d. Storage / drawdown calculator (js/drawdown.js) ------------------------
console.log('drawdown calculator');
{
  const D = require('./js/drawdown.js');
  const close = (a, b, e) => Math.abs(a - b) <= e;
  check(close(D.AF_PER_CFS_HR, 0.082645, 1e-6) && D.FT3_PER_AF === 43560, 'calc: 1 cfs·hr = 0.082645 ac-ft, 1 ac-ft = 43,560 ft³');

  // Interpolation on an elevation–storage table, both directions; out of range is an error.
  const rt = D.makeRating([800, 850, 900], [0, 40000, 100000]);
  check(rt.stor(825) === 20000 && rt.stor(850) === 40000 && rt.stor(875) === 70000, 'calc: elevation -> storage (linear)');
  check(rt.elev(20000) === 825 && rt.elev(70000) === 875 && rt.elev(100000) === 900, 'calc: storage -> elevation (linear)');
  const throws = (f) => { try { f(); return false; } catch (e) { return e instanceof RangeError && /outside/.test(e.message); } };
  check(throws(() => rt.stor(799.9)) && throws(() => rt.stor(900.1)) && throws(() => rt.elev(-1)) && throws(() => rt.elev(100001)), 'calc: out-of-table values are errors');

  // Calculator 1 acceptance values.
  const c1 = D.convert({ volume: 1000, netFlow: 700 });
  check(c1.hours.toFixed(2) === '17.29', 'calc1: 1000 ac-ft @ 700 cfs net -> 17.29 hr');
  check(c1.steps[0] === '1,000 ac-ft × 43,560 = 43,560,000 ft³ ÷ 700 cfs = 62,229 s = 17.29 hr', 'calc1: math steps shown');
  check(D.convert({ volume: 1000, netFlow: 1200 }).hours.toFixed(2) === '10.08', 'calc1: 1000 ac-ft @ 1200 cfs net -> 10.08 hr');
  check(D.convert({ volume: 1000, outflow: 1500, inflow: 800 }).hours.toFixed(2) === '17.29', 'calc1: net flow = outflow − inflow');
  check(close(D.convert({ netFlow: 700, hours: 24 }).volume, 700 * 24 * 0.0826446, 0.01) && close(D.convert({ volume: 1000, hours: 10 }).netFlow, 1210, 0.01), 'calc1: solves for volume and for flow');
  const c1e = D.convert({ volume: 4000, netFlow: 1000, startElev: 850, rating: rt });
  check(c1e.elev.storStart === 40000 && c1e.elev.storEnd === 36000 && close(c1e.elev.end, 845, 1e-9) && close(c1e.elev.change, -5, 1e-9), 'calc1: elevation change from the starting pool (800 ac-ft/ft below 850)');
  const bad = (o) => { try { D.convert(o); return false; } catch (e) { return true; } };
  check(bad({ volume: 1000 }) && bad({ volume: 1000, netFlow: 700, hours: 3 }) && bad({ volume: 1000, netFlow: -700 }), 'calc1: needs exactly two inputs with consistent signs');

  // Calculator 2, hand-checked: linear table 800-900 ft <-> 0-100,000 ac-ft (1,000 ac-ft/ft),
  // S0 = 50,000, inflow 500 cfs, Q0 = Q_end = 500, ramps 100 cfs/hr, 24 h, 1-h steps.
  // With Qp = 1,000: outflows 500..900 (5 h), 1,000 x 14 h, then 1,000..600 (5 h)
  // = 21,500 cfs·h; inflow 12,000; net 9,500 cfs·h = 785.12 ac-ft.
  const lin = D.makeRating([800, 900], [0, 100000]);
  const t0 = Date.UTC(2026, 10, 10, 8), HR = 3600e3;
  const St = 50000 - 9500 * D.AF_PER_CFS_HR;
  const base = { rating: lin, S0: 50000, St, t0, tEnd: t0 + 24 * HR, Q0: 500, inflow: 500, ru: 100, rd: 100, Qmin: 300, Qmax: 3000, dtHr: 1 };
  const p1 = D.plan(base);
  check(p1.status === 'ok' && close(p1.Qp, 1000, 1), 'calc2: plateau 1,000 cfs (bisection) — got ' + (p1.Qp && p1.Qp.toFixed(2)));
  check(close(p1.Sfinal, St, 1) && close(p1.Efinal, 849.2149, 0.002), 'calc2: ends at target storage (±1 ac-ft) / 849.21 ft');
  check(p1.tPlateau === t0 + 5 * HR && p1.tRampDown === t0 + 19 * HR && p1.schedule.length === 25, 'calc2: plateau at +5 h, ramp-down at +19 h, 24 hourly steps');
  check(p1.schedule.slice(0, 6).map((r) => Math.round(r.O)).join() === '500,600,700,800,900,1000' && Math.round(p1.schedule[23].O) === 600, 'calc2: ramp-limited trapezoid steps');
  check(close(p1.netReleased, 785.12, 0.5) && close(p1.released, 21500 * D.AF_PER_CFS_HR, 1), 'calc2: total and net volume released');
  check(/^Ramp up from 500 to 1,000 cfs at 100 cfs\/hr by \d\d:00, hold until \d\d:00, ramp down to 500 cfs by \d\d:00/.test(p1.plain), 'calc2: plain-language line — ' + p1.plain);
  check(p1.belowMin.length === 0 && p1.label === D.LABEL && /Planning aid/.test(D.LABEL), 'calc2: no min-flow flags; planning-aid label');

  // Infeasible: max outflow 700 cfs. Net per hour at the plateau is 200 cfs, so
  // 9,500 cfs·h needs 400 + 200 (T − 4) >= 9,500 -> T = 50 h.
  const p2 = D.plan(Object.assign({}, base, { Qmax: 700 }));
  check(p2.status === 'infeasible-max' && !p2.ok, 'calc2: infeasible target reported');
  check(close(p2.Efinal, 849.636, 0.001), 'calc2: elevation reached at the deadline (849.64 ft)');
  check(p2.earliest === t0 + 50 * HR, 'calc2: earliest achievable time = +50 h');

  // Ramps alone exceed the window; overshoot below target; minimum-flow flag; rounding; 15-min steps.
  const p3 = D.plan(Object.assign({}, base, { Qend: 3000, Qmax: 4000 }));
  check(p3.status === 'ramp-window' && /longer than the 24\.00 hr window/.test(p3.messages[0]), 'calc2: ramp segments longer than the window reported');
  check(D.plan(Object.assign({}, base, { St: 49990, Qmin: 1500, Qmax: 3000 })).status === 'infeasible-min', 'calc2: even the minimum plateau overshoots below target');
  const p4 = D.plan(Object.assign({}, base, { Qmin: 600 }));
  check(p4.belowMin.join() === '0' && p4.messages.some((m) => /below the 600 cfs minimum/.test(m)), 'calc2: steps below min outflow flagged');
  const p5 = D.plan(Object.assign({}, base, { roundTo: 50, St: St - 10 }));
  check(p5.Qp % 50 === 0, 'calc2: plateau rounded to 50 cfs steps');
  const p6 = D.plan(Object.assign({}, base, { dtHr: 0.25 }));
  check(p6.schedule.length === 97 && close(p6.Sfinal, St, 1), 'calc2: 15-minute steps');
  check(D.parseSeries('900\n920, \n2026-11-10 03:00, 1,050\n\n') .join() === '900,920,1050', 'calc2: pasted hourly inflow series');
  const p7 = D.plan(Object.assign({}, base, { inflow: [500, 500, 600] }));
  check(p7.schedule[2].I === 600 && p7.schedule[10].I === 600 && p7.Qend === 600, 'calc2: hourly inflow series, last value held; Q_end defaults to inflow at target');
  // Ending outflow never below the minimum: inflow 259 at the target, min 600 -> ramp down to 600, not 259.
  const pMinEnd = D.plan(Object.assign({}, base, { inflow: 259, Q0: 900, Qmin: 600, Qmax: 3000, St: 49500 }));
  check(pMinEnd.Qend === 600 && pMinEnd.belowMin.length === 0 && Math.round(pMinEnd.schedule[pMinEnd.steps].O) === 600 && pMinEnd.messages.some((m) => /raised to the 600 cfs minimum/.test(m)), 'calc2: ending outflow raised to the minimum outflow (no steps below min) — ' + pMinEnd.plain);
  const pMinEnd2 = D.plan(Object.assign({}, base, { inflow: 259, Q0: 900, Qmin: 600, Qmax: 3000, St: 49500, Qend: 400 }));
  check(pMinEnd2.Qend === 600 && pMinEnd2.messages.some((m) => /entered 400 cfs/.test(m)), 'calc2: a typed ending outflow below the minimum is raised too');
  // Ending outflow never above the maximum (inflow at target 1,500 > max 1,200).
  const pCap = D.plan(Object.assign({}, base, { inflow: [500].concat(Array(30).fill(1500)), Qmax: 1200, Qmin: 300 }));
  check(pCap.Qend === 1200 && pCap.aboveMax.length === 0 && Math.max(...pCap.schedule.map((x) => x.O)) <= 1200 + 1e-6 && pCap.messages.some((m) => /capped at the 1,200 cfs maximum/.test(m)), 'calc2: ending outflow capped at the max outflow (never above max)');
  // Min outflow above inflow forces the pool past the target: say when.
  const pOver = D.plan(Object.assign({}, base, { Q0: 700, inflow: 300, Qmin: 600, Qmax: 3000, St: 49900 }));
  check(pOver.status === 'infeasible-min' && pOver.tPass > t0 && pOver.tPass < t0 + 24 * HR && pOver.messages.some((m) => /passes the target at/.test(m)), 'calc2: overshoot reports when the target is passed');
  // Min / max outflow optional: drawdown and fill both plan without them.
  const pNo = D.plan(Object.assign({}, base, { Qmin: undefined, Qmax: undefined }));
  const pFill = D.plan(Object.assign({}, base, { Qmin: undefined, Qmax: undefined, Q0: 1500, inflow: 900, St: 50300 }));
  check(pNo.status === 'ok' && Math.abs(pNo.Qp - 1000) < 1 && pFill.status === 'ok' && pFill.Qp < 900 && /^Ramp down from 1,500/.test(pFill.plain), 'calc2: min/max outflow optional (drawdown and fill)');
  // Direction-aware planner: drawdown vs fill decides which infeasible status is "not reachable" and which "overshoots".
  check(D.direction(50000, 49000, 1) === 'drawdown' && D.direction(50000, 51000, 1) === 'fill' && D.direction(50000, 50000.5, 1) === 'hold', 'calc2: direction from start and target storage');
  check(D.statusText('infeasible-max', 'drawdown').join() === 'err,NOT REACHABLE BY DEADLINE,true' && D.statusText('infeasible-min', 'drawdown')[1] === 'OVERSHOOTS BELOW TARGET' &&
    D.statusText('infeasible-min', 'fill').join() === 'err,NOT REACHABLE BY DEADLINE,true' && D.statusText('infeasible-max', 'fill')[1] === 'OVERSHOOTS ABOVE TARGET' &&
    D.statusText('infeasible-max', 'hold')[1] === 'ENDS ABOVE TARGET' && D.statusText('ok', 'fill')[1] === 'FEASIBLE', 'calc2: status badges are direction-aware');
  check(p1.dir === 'drawdown' && p2.badge[1] === 'NOT REACHABLE BY DEADLINE' && pOver.badge[1] === 'OVERSHOOTS BELOW TARGET' && pFill.dir === 'fill' && pFill.badge[1] === 'FEASIBLE', 'calc2: plan reports its direction and badge');
  // Fill, hand-checked: inflow 1,500, Q0 1,000, ramps 100 cfs/hr, min 600, 24 h. Plateau 600: ramp 1,000 -> 600 (4 h),
  // hold, ramp 600 -> 1,500 (9 h) = Q_end (inflow at target).
  const fillBase = Object.assign({}, base, { Q0: 1000, inflow: 1500, Qmin: 600, Qmax: 3000 });
  const pF = D.plan(Object.assign({}, fillBase, { St: 50000 + 12000 * D.AF_PER_CFS_HR }));
  check(pF.dir === 'fill' && pF.status === 'ok' && close(pF.Sfinal, pF.St, 1) && pF.Qp >= 600 && pF.Qp < 1000 && pF.belowMin.length === 0 && /^Ramp down from 1,000 to [\d,]+ cfs .*ramp up to 1,500 cfs/.test(pF.plain), 'calc2: fill plan holds water back, respects min outflow and ramps up to inflow — ' + pF.plain);
  const pFU = D.plan(Object.assign({}, fillBase, { St: 50000 + 30000 * D.AF_PER_CFS_HR }));
  const reachF = pFU.earliest && D.plan(Object.assign({}, fillBase, { St: pFU.St, tEnd: pFU.earliest }));
  check(pFU.status === 'infeasible-min' && pFU.badge[2] && Math.round(pFU.Qp) === 600 && pFU.messages.some((m) => /not reachable by the deadline: even a 600 cfs plateau \(min outflow\)/.test(m)) &&
    pFU.earliest > t0 + 24 * HR && reachF.status === 'ok', 'calc2: fill blocked by the min outflow is NOT REACHABLE, with the earliest time it is');
  const pFO = D.plan(Object.assign({}, fillBase, { inflow: 3000, Q0: 1000, Qmax: 1200, St: 50100 }));
  check(pFO.status === 'infeasible-max' && pFO.badge[1] === 'OVERSHOOTS ABOVE TARGET' && pFO.tPass > t0 && pFO.messages.some((m) => /above it by the deadline: the maximum outflow \(1,200 cfs\) is below inflow/.test(m)), 'calc2: fill overshoot above the target is reported, with when it is passed');
  // Ramp limits in gage height: rating q = 100·h² (h 0–10 ft), 0.2 ft/hr from 400 cfs (h = 2 ft).
  const rxs = [], rys = [];
  for (let h = 0; h <= 10.001; h += 0.1) { rxs.push(+h.toFixed(1)); rys.push(Math.round(100 * h * h)); }
  const sgm = D.stageFromRating(rxs, rys, 0, 'Test gage', 'test rating');
  check(Math.abs(sgm.stage(400) - 2) < 1e-9 && Math.abs(sgm.flow(3) - 900) < 1e-9 && sgm.qMax === 10000, 'stage ramp: rating converts flow <-> gage height');
  const rmS = D.rampModel(0.2, 0.2, sgm);
  check(Math.abs(rmS.time(400, 900) - 5) < 1e-9 && Math.abs(rmS.along(400, 900, 1) - 484) < 1e-6 && rmS.along(400, 900, 9) === 900, 'stage ramp: 2 -> 3 ft at 0.2 ft/hr takes 5 h; flow follows the rating (484 cfs after 1 h)');
  const ps = D.plan(Object.assign({}, base, { Q0: 400, inflow: 400, ru: 0.2, rd: 0.2, Qmin: 100, Qmax: 9000, St: 49500, stage: sgm }));
  const hs = ps.schedule.slice(0, 4).map((r) => r.h);
  check(ps.status === 'ok' && Math.abs(ps.Sfinal - 49500) <= 1 && hs.every((h, i) => !i || Math.abs(h - hs[i - 1] - 0.2) < 1e-6) && /at 0\.20 ft\/hr at Test gage/.test(ps.plain), 'stage ramp: plan meets target with gage height rising 0.2 ft per step — ' + ps.plain);
  const sgo = D.stageFromRating(rxs, rys, 300, 'Test gage', 'test rating');
  check(Math.abs(sgo.stage(100) - 2) < 1e-9 && sgo.qMax === 9700, 'stage ramp: other flow at the gage is added before reading the rating');
  let outErr = '';
  try { D.plan(Object.assign({}, base, { Q0: 20000, ru: 0.2, rd: 0.2, stage: sgm })); } catch (e) { outErr = e.message; }
  check(/outside the stage–discharge rating/.test(outErr), 'stage ramp: flows outside the rating are reported');
  const calcSrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'calc.js'), 'utf8');
  // The view in a sandbox (no DOM is touched at load) for its pure helpers.
  const vmC = require('vm'), MFc = require('./js/minflows.js'), sbH = { projects: H.projects, ratings: RT, drawdown: D, minflows: MFc };
  vmC.runInNewContext(calcSrc, { self: { HYDRO: sbH }, Intl, Date, Math, Promise });
  const CV = sbH.views.calc, dec5 = Date.UTC(2025, 11, 5, 20);   // before the 2026 WFOP (23 Feb 2026): BiOp rows
  check(CV._minSrcText(MFc.projectMin('DEX', dec5, true), dec5) === 'BiOp min · Dec · pool ≥ 90% of rule · 1,440 cfs' &&
    CV._minSrcText(MFc.projectMin('DEX', dec5, false), dec5) === 'BiOp min · Dec · pool < 90% of rule · 1,350 cfs (project operating min; BiOp 1,200)' &&
    CV._minSrcText(MFc.projectMin('HCR', dec5, null), dec5) === 'BiOp min · Dec · 400 cfs' && CV._minSrcText(MFc.projectMin('LOP', dec5, null), dec5) === 'Operating min · Dec · 1,350 cfs' &&
    CV._minSrcText(MFc.projectMin('BCL', Date.UTC(2026, 8, 10, 20), true), Date.UTC(2026, 8, 10, 20)) === 'WFOP min · Sep · 1,500 cfs', 'calc2: min outflow source line (BiOp row, level, project operating minimum; WFOP minimum from 23 Feb 2026)');
  check(/^no minimum at this dam: Detroit releases into Big Cliff/.test(CV._minSrcText(MFc.projectMin('DET', dec5, null), dec5)) && MFc.projectMin('DET', dec5, null).cfs === 0, 'calc2: notes-only project (Detroit) shows the note and leaves the min blank');
  check(/fillQmin\(true\)/.test(calcSrc.slice(calcSrc.indexOf('function useCurrent'), calcSrc.indexOf('// ---- Calculator 1'))) && /st\.qminEdited = true/.test(calcSrc) && /M\.projectMin\(code, t, high\)/.test(calcSrc) && /FEEDS = \{ DEX: 'LOP', BCL: 'DET', FOS: 'GPR' \}/.test(calcSrc),
    'calc2: min outflow prefilled from js/minflows.js (start date, level from the storage project upstream), refilled unless edited, and by Use current conditions');
  check(/put\('c2-qmin', m\.cfs/.test(calcSrc.slice(calcSrc.indexOf('function fillEmpty'), calcSrc.indexOf('function ready'))) && /!st\.qminEdited && H\.minflows/.test(calcSrc), 'calc2: auto-fill of empty fields also fills the min outflow (not when the user cleared it)');
  check(/cardHead\('Target by a time'/.test(calcSrc) && /drawdown: 'Plan drawdown', fill: 'Plan fill'/.test(calcSrc) && !/'Net drawdown'/.test(calcSrc) && !/-drawdown-plan\.csv/.test(calcSrc), 'calc2: planner card named for a target by a time (drawdown or fill); button label follows the target');
  const rd0 = CV._rampDefaults('LOP', 'cfs');
  sbH.ramps = { get: (c) => (c === 'LOP' ? { up: 50, down: 75, unit: 'cfs', src: 'test table' } : null) };
  check(rd0.up === 100 && rd0.down === 100 && CV._rampDefaults('LOP', 'cfs').down === 75 && CV._rampDefaults('LOP', 'ft').up === 0.2 && CV._rampDefaults('HCR', 'cfs').up === 100, 'calc2: ramp defaults come from HYDRO.ramps.get(code) when present, else 100 cfs/hr / 0.2 ft/hr');
  const RTs = require('./js/ratings.js'), belowSites = RTs.SITES.filter((x) => x.below);
  // Calculator redesign: one question at a time, answer first, readable labels, secondary options folded away.
  const cards = (calcSrc.match(/\['(whatif|plan|vol)', '([^']+)'\]/g) || []).map((x) => /'([^']+)', '([^']+)'/.exec(x)[2]);
  check(cards.join(' | ') === 'Level at a time | Target by a time | Volume · flow · time' && /H\.calc = \{\s*mount: function \(el, code, host\)/.test(calcSrc) && /if \(slot && c\) slot\.appendChild\(c\);/.test(calcSrc) && /st\.el = host;/.test(calcSrc) && !/role="tablist"/.test(calcSrc),
    'calc: three planner cards (level at a time, target by a time, volume · flow · time) mounted on the Tools page, moved into its section slots; no tabs');
  const ansIn = (fn) => { const i = calcSrc.indexOf('function ' + fn + '('), j = calcSrc.indexOf('\n  function ', i + 10); return /class="dd-answer"/.test(calcSrc.slice(i, j)); };
  check(['runC1', 'renderPlan', 'runWhen', 'renderWhatIf'].every(ansIn), 'calc: every calculator opens its result with a one-line answer');
  const moreAt = calcSrc.indexOf("moreIn(row('Start', field('c2-e0'");
  check(moreAt > 0 && calcSrc.indexOf("sel('c2-rmode'", moreAt) > moreAt && calcSrc.indexOf('gateFields()', moreAt) > moreAt && calcSrc.indexOf("sel('c2-dt'", moreAt) > moreAt && /<summary>More inputs<\/summary>/.test(calcSrc) &&
    /function fold\(h\)/.test(calcSrc) && /Show graph · table/.test(calcSrc),
    'calc: start, inflow, limits, ramp mode, gage, ending outflow, time step, rounding and gates behind “More inputs”; results answer first, the rest behind “Show graph · table”');
  const cssC = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), varOf = (n) => (new RegExp('--' + n + ':\\s*(#[0-9a-f]{6})', 'i').exec(cssC) || [])[1];
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4))); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  check(['panel', 'panel-2', 'bg', 'bg-2'].every((bg) => ratio(varOf('muted'), varOf(bg)) >= 4.5) && /\.field-label \{[^}]*color: var\(--muted\)/.test(cssC) && /\.bal-k span \{[^}]*color: var\(--muted\)/.test(cssC),
    'calc: field labels (and the board labels, same colour) meet WCAG AA 4.5:1 on every panel shade — ' + ratio(varOf('muted'), varOf('panel')).toFixed(2) + ':1');
  check(/\.dd-n input \{ width: calc\(9ch/.test(cssC) && /\.dd-dt input/.test(cssC) && /@media \(max-width: 640px\) \{\n  \.dd-tabs/.test(cssC) && (calcSrc.match(/, 'n'\)/g) || []).length >= 15,
    'calc: inputs sized to their content (numbers ~9 ch, date-times wider); full-width fields on phones');
  check(/id="c1-t1"|'c1-t1'/.test(calcSrc) && /hrs = \(t1 - t0\) \/ HOUR/.test(calcSrc) && /not both/.test(calcSrc), 'calc1: target date gives the duration (start → target); duration and target date are exclusive');
  check(/function inflowEstimate/.test(calcSrc) && /Math\.max\(0, Math\.round\(sum \/ n\)\)/.test(calcSrc) && !/set\('c1-in', lv\.inflow/.test(calcSrc), 'calc: current inflow = 24-h mean of computed inflow, never below 0 (no raw negative values)');
  check(/d\.o && \/Opening\/\.test\(d\.id\)/.test(calcSrc), 'gates: only gated structures (2-D opening ratings) offered; free-flow spillway excluded');
  check(/sel\('c2-tsrc'/.test(calcSrc) && /value="limit"/.test(calcSrc) && /Math\.min\(rv, tv\)/.test(calcSrc) && /dd-l-pubtgt/.test(calcSrc), 'calc2: target from rule curve, published interim/injunction target, or the lower (more limiting) of the two; target curve on the chart');
  const rg = {}; (calcSrc.match(/^\s{4}([A-Z]{3}): \{ site: '(\d{8})'/gm) || []).forEach((l) => { const m = /([A-Z]{3}): \{ site: '(\d{8})'/.exec(l); rg[m[1]] = m[2]; });
  check(['HCR', 'LOP', 'DEX', 'FAL', 'CGR', 'BLU', 'GPR', 'COT', 'DOR'].every((c) => rg[c]) && !rg.FRN && rg.HCR === '14145500' && rg.DEX === '14150000' && rg.CGR === '14159500' && !/c2-rg|gageList/.test(calcSrc),
    'stage ramp: one fixed downstream gage per dam (no gage list); none for Fern Ridge (FRNO not published)');
  check(Object.keys(rg).every((c) => RTs.SITES.some((x) => x.site === rg[c])) && belowSites.every((x) => /^[A-Z]{4} · below /.test(x.name)), 'stage ramp: every planner gage has its stage–discharge table on the Tables page (names lead with the 4-letter code)');
  // Gate openings from a 2-D rating: flow per ft of opening = 10 × (elev − 800) cfs, openings 0–4 ft.
  const g2 = { kind: '2d', others: [0, 1, 2, 4], curves: [0, 1, 2, 4].map((o) => ({ xs: [800, 900], ys: [0, o * 1000] })) };
  check(Math.abs(D.gateOpening(g2, 850, 750).opening - 1.5) < 1e-3 && D.gateOpening(g2, 850, 750).status === 'ok', 'gates: 750 cfs at 850 ft -> 1.5 ft opening');
  const gmax = D.gateOpening(g2, 850, 2500);
  check(gmax.status === 'max' && gmax.opening === 4 && gmax.qMax === 2000, 'gates: flow above full opening flagged (2,000 cfs max at 850 ft)');
  check(D.gateOpening(g2, 950, 100).status === 'elev' && D.gateOpening(g2, 850, 0).status === 'closed' && D.gateOpening(g2, null, 100).status === 'elev', 'gates: elevation outside rating / zero flow / no elevation');
  // Ramp 100 cfs/step at 850 ft (500 cfs per ft of opening there), hold 700 cfs while the pool falls, ramp down.
  const gsch = D.gateSchedule([{ O: 700, E: 850 }, { O: 800, E: 850 }, { O: 900, E: 850 }, { O: 900, E: 845 }, { O: 900, E: 840 }, { O: 800, E: 840 }], g2, { powerhouse: 200 });
  check(gsch.rows.map((g) => g.opening).join() === '1,1.2,1.4,1.56,1.75,1.5' && gsch.rows.map((g) => g.kind).join() === 'start,ramp,ramp,hold,hold,ramp', 'gates: exact openings per step (0.01 ft), net of other release; ramp vs hold steps');
  check(gsch.changes.map((c) => c.kind + '@' + c.i).join() === 'start@0,ramp@1,ramp@2,trim@3,trim@4,ramp@5' && gsch.changes[1].dq === 100 && gsch.changes[3].dq === 0, 'gates: ramp steps listed with their flow change; holds become trims once the opening drifts ≥ 0.1 ft');
  check(gsch.steps.up.min === 0.2 && gsch.steps.up.max === 0.2 && gsch.steps.down.min === 0.25 && gsch.steps.up.eMax === 850, 'gates: gate step implied by the ramp limit reported (+0.20 ft per 100 cfs at 850 ft; −0.25 ft at 840 ft)');
  const gsch3 = D.gateSchedule([{ O: 700, E: 850 }, { O: 700, E: 849 }, { O: 700, E: 848 }], g2, { powerhouse: 200, trim: 0.25 });
  check(gsch3.changes.length === 1, 'gates: small drifts during a hold stay below the trim threshold');
  const gsch2 = D.gateSchedule([{ O: 1000, E: 850 }], g2, { gates: 2 });
  check(gsch2.rows[0].q === 500 && gsch2.rows[0].opening === 1, 'gates: flow split across gates opened equally');
  const html2 = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(html2.indexOf('js/update-check.js') > html2.indexOf('js/app.js'), 'update check loads last');
  check(html2.indexOf('js/drawdown.js') > html2.indexOf('js/ratings.js') && html2.indexOf('js/views/calc.js') < html2.indexOf('js/router.js'), 'script order: drawdown after ratings, calc view before router');
}

// ---- 2e. Past-years overlay (js/history.js) -------------------------------------
console.log('past years');
{
  const HS = require('./js/history.js');
  const y = 2025, jan1 = HS.pacificMidnight(y, 1, 1);
  check(jan1 === Date.UTC(2025, 0, 1, 8) && HS.yearFrac(jan1, y) === 0 && HS.yearFrac(HS.pacificMidnight(y + 1, 1, 1), y) === 1, 'years: year fraction 0 at Jan 1, 1 at next Jan 1 (Pacific)');
  check(Math.abs(HS.yearFrac(HS.pacificMidnight(y, 7, 2), y) - 0.4986) < 0.001, 'years: Jul 2 is mid-year');
  const pool = { t: [HS.pacificMidnight(y, 5, 1), HS.pacificMidnight(y, 11, 20), HS.pacificMidnight(y, 12, 1), HS.pacificMidnight(y, 12, 20)], v: [1690, 1505, 1502.07, 1520] };
  const sm = HS.yearSummary(pool, y);
  check(sm.min === 1502.07 && sm.minT === pool.t[2] && sm.max === 1690 && sm.fallMean === (1505 + 1502.07) / 2 && sm.fallN === 2, 'years: summary low/high with dates, Nov 15–Dec 15 mean');
  check(HS.yearSummary(null, y) === null && typeof HS.loadYear === 'function', 'years: empty summary; loader exported');
  {
    // CWMS chunked fetch: begin and end are inclusive, so each chunk boundary reading comes back twice, and a
    // 6-hour bucket can straddle a boundary (start not on a 6-hour mark). 70 days of 15-min readings, v = hour index.
    const Q = 15 * 60e3, D = 864e5, s0 = Date.UTC(2026, 0, 3, 16, 17), e0 = s0 + 70 * D, t0 = Math.ceil(s0 / Q) * Q;
    const all = { t: [], v: [] }; for (let t = t0; t <= e0; t += Q) { all.t.push(t); all.v.push((t - t0) / 36e5); }
    const chunks = []; for (let b = s0; b < e0; b += 31 * D) chunks.push([b, Math.min(e0, b + 31 * D)]);
    const parts = chunks.map((c) => { const p = { t: [], v: [] }; all.t.forEach((t, i) => { if (t >= c[0] && t <= c[1]) { p.t.push(t); p.v.push(all.v[i]); } }); return p; });
    const dupes = (s) => s.t.filter((t, i) => i && t <= s.t[i - 1]).length;
    const old = { t: [], v: [] }; parts.forEach((p) => { const m = HS.bucketMean(p, 6 * 36e5); old.t.push(...m.t); old.v.push(...m.v); });
    const j = HS.joinChunks(parts, chunks, 6 * 36e5), ref = HS.bucketMean(all, 6 * 36e5);
    check(dupes(old) === 2, 'cwms chunks: joining per-chunk means (old way) repeats the boundary bucket (2 in 70 days)');
    check(dupes(j) === 0 && j.t.length === ref.t.length && j.v.every((v, i) => Math.abs(v - ref.v[i]) < 1e-9 && j.t[i] === ref.t[i]), 'cwms chunks: joined readings bucketed once = 6-hour means of the whole series, no repeated times');
    // Overlapping / out-of-order chunk content and an empty chunk are tolerated; the last chunk keeps its end reading.
    const odd = HS.joinChunks([{ t: [1, 2, 3], v: [1, 2, 3] }, { t: [], v: [] }, { t: [3, 3, 4, 5], v: [30, 31, 4, 5] }], [[0, 3], [3, 3], [3, 5]], 1);
    check(odd.t.join() === '1.5,2.5,3.5,4.5,5.5' && odd.v.join() === '1,2,31,4,5', 'cwms chunks: chunk end exclusive, repeated time keeps the later reading, final end kept');
    check(/joinChunks\(parts, chunks, 6 \* HOUR\)/.test(fs.readFileSync(path.join(__dirname, 'js', 'history.js'), 'utf8')), 'cwms chunks: cwmsChunks joins raw readings before taking 6-hour means');
  }
  const tc = fs.readFileSync(path.join(__dirname, 'js', 'pastyears.js'), 'utf8'), idxY = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(idxY.includes('data-range="years"') && idxY.includes('data-range="year"') && /MAX_YEARS = 6/.test(tc), 'years: YEAR and PAST YEARS ranges on the Trend Recorder, up to 6 years');
  const TCZ = require('./js/teacup-core.js'), eq = (z, a, b) => Math.abs(z[0] - a) < 1e-9 && Math.abs(z[1] - b) < 1e-9;
  // Band check: 10 readings; band 100-110 every day, mean 105.
  const band = (v) => Array.from({ length: 366 }, (_, i) => [i / 365, v]);
  const bc = TCZ.bandCheck([[0.1, 99], [0.2, 100], [0.3, 104], [0.4, 105], [0.5, 106], [0.6, 110], [0.7, 111], [0.8, 108], [0.9, 107], [0.95, 103]], band(100), band(110), band(105));
  check(bc.n === 10 && bc.inside === 0.8 && bc.below === 0.1 && bc.above === 0.1 && bc.medianVsMean === 1, 'band check: share inside / below / above p05–p95 and median vs mean');
  // Derived bands: 20 years, each a constant level 100..119 -> p05 ≈ 100.95, mean 109.5, p95 ≈ 118.05 every day; a one-day spike in one year barely moves it.
  const yrs = Array.from({ length: 20 }, (_, k) => Array.from({ length: 365 }, (_, d) => [d / 365, 100 + k + (k === 19 && d === 100 ? 300 : 0)]));
  const dbs = TCZ.derivedBands(yrs, 7, 5), at = (arr, f) => arr.reduce((b, p) => (Math.abs(p[0] - f) < Math.abs(b[0] - f) ? p : b))[1];
  check(dbs.statsAve.length >= 360 && Math.abs(at(dbs.statsP05, 0.5) - 100.95) < 0.01 && Math.abs(at(dbs.statsP95, 0.5) - 118.05) < 0.01 && Math.abs(at(dbs.statsAve, 0.5) - 109.5) < 0.01, 'derived bands: percentiles pooled across years');
  check(at(dbs.statsP95, 100 / 365) < 120 && at(dbs.statsP05, 100 / 365) > 100, 'derived bands: a one-day spike in one year does not make the band edge spike');
  check(TCZ.derivedBands([[[0.5, 1]]], 7, 5).statsAve.length === 0, 'derived bands: too few readings -> no band');
  const off = TCZ.bandCheck([[0.5, 120]], band(100), band(110), band(105));
  check(off.above === 1 && off.medianVsMean === 15 && TCZ.bandCheck([[0.5, 1]], [], [], []).n === 0, 'band check: offset shows as a steady difference; no band -> no readings counted');
  check(eq(TCZ.zoomBy([0, 1], 0.5), 0.25, 0.75) && eq(TCZ.zoomBy([0.25, 0.75], 2), 0, 1) && eq(TCZ.zoomBy([0, 0.5], 4), 0, 1), 'zoom: in/out about the centre, clamped to the year');
  check(eq(TCZ.zoomBy([0, 1], 0.5, 0.1), 0, 0.5), 'zoom: about a point near the edge stays inside the year');
  check(eq(TCZ.panBy([0.5, 0.75], 1), 0.625, 0.875) && eq(TCZ.panBy([0.8, 1], 1), 0.8, 1) && eq(TCZ.panBy([0, 0.2], -1), 0, 0.2), 'zoom: pan by half a window, stopping at year ends');
  const tiny = TCZ.clampZoom(0.5, 0.5001);
  check(Math.abs(tiny[1] - tiny[0] - TCZ.MIN_SPAN) < 1e-9 && eq(TCZ.clampZoom(0.9, 0.2), 0.2, 0.9), 'zoom: minimum ~3-day window; reversed drags are ordered');
  check(TCZ.dayTickStep(30, 800) <= 2 && TCZ.dayTickStep(90, 300) >= 14 && TCZ.niceStep(3) === 0.5 && TCZ.niceStep(0.3) === 0.05 && TCZ.niceStep(180) === 50, 'zoom: day-tick and elevation-grid steps adapt to the window');
  check(/data-tczoom/.test(tc) && /data-tcmonth/.test(tc) && /setPointerCapture/.test(tc), 'zoom: buttons, month labels and drag-to-zoom wired');
  const ZM = require('./js/zoom.js');
  check(eq(ZM.apply([0, 1], 'in', 0.01), 0.25, 0.75) && eq(ZM.apply([0.25, 0.75], 'out', 0.01), 0, 1) && eq(ZM.apply([0.2, 0.4], 'reset'), 0, 1), 'shared zoom: in / out / reset');
  check(eq(ZM.apply([0, 0.5], 'left', 0.01), 0, 0.5) && eq(ZM.apply([0.25, 0.5], 'right', 0.01), 0.375, 0.625) && eq(ZM.apply([0, 1], 'in', 0.01, 0.9), 0.5, 1), 'shared zoom: pan stops at the ends; zoom about a point');
  const zmin = ZM.clamp([0.5, 0.5], 2 / 24);
  check(Math.abs(zmin[1] - zmin[0] - 2 / 24) < 1e-9 && eq(ZM.clamp([0.7, 0.3], 0.01), 0.3, 0.7), 'shared zoom: per-chart minimum window (2 h of 24 H); reversed drag ordered');
  check(/function bar\(/.test(fs.readFileSync(path.join(__dirname, 'js', 'zoom.js'), 'utf8')) && /setYearsMode/.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')), 'trend recorder: PAST YEARS hosted in the Trend Recorder');
  const appSrc = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(/H\.zoom\.attach\(svg/.test(appSrc) && /state\.tzoom = \[0, 1\]/.test(appSrc) && idx.includes('id="trend-zoom"') && idx.indexOf('js/zoom.js') < idx.indexOf('js/app.js'), 'trend recorder: zoom wired, reset on range/point change');
}

// ---- 2f. Chart layers (js/layers.js) ---------------------------------------------
console.log('layers');
{
  const H0 = require('./js/data.js');
  H0.levels = require('./js/cwms-levels.js');
  H0.history = require('./js/history.js');
  const LY = require('./js/layers.js');
  check(LY.LEVELS.map((l) => l.key).join() === 'topDam,topMaxFlood,topFlood,topCons,spillwayCrest,topPower,bottomPower,bottomCons' && LY.LEVELS.every((l) => H0.levels.IDS[l.key]), 'layers: level lines map to CWMS level ids');
  const lvFix = H0.levels.compact({ levels: [
    { 'location-level-id': 'CGR.Elev.Inst.0.Top of Conservation', 'level-units-id': 'ft', 'level-date': '2020-01-01T08:00:00Z', 'constant-value': 1690 },
    { 'location-level-id': 'CGR.Elev.Inst.0.Spillway Crest', 'level-units-id': 'ft', 'level-date': '2020-01-01T08:00:00Z', 'constant-value': 1656 },
    { 'location-level-id': 'CGR.Elev.Inst.0.Bottom of Conservation', 'level-units-id': 'ft', 'level-date': '2020-01-01T08:00:00Z', 'constant-value': 1532 }] }, 'CGR', Date.now());
  const lvv = LY.levelValues(lvFix, Date.now());
  check(lvv.map((l) => l.key + '=' + Math.round(l.v)).join() === 'topCons=1690,spillwayCrest=1656,bottomCons=1532', 'layers: level values only for published levels, top to bottom — got ' + lvv.map((l) => l.key + '=' + l.v).join());
  const falLv = H0.levels.compact({ levels: [
    { 'location-level-id': 'FAL.Elev.Inst.0.Top of Conservation', 'level-units-id': 'ft', 'level-date': '2020-01-01T08:00:00Z', 'constant-value': 830 },
    { 'location-level-id': 'FAL.Temp-Water.Inst.0.ODEQ-2006TMDL-Target', 'level-units-id': 'C', 'level-date': '2012-01-01T08:00:00Z', 'constant-value': 13 },
    { 'location-level-id': 'FAL.Elev-Forebay.Inst.0.Injunction-Target', 'level-units-id': 'ft', 'level-date': '2023-01-01T08:00:00Z', 'interval-origin': '2023-01-01T08:00:00Z', 'interval-months': 12,
      'seasonal-values': [{ 'offset-months': 0, 'offset-minutes': 0, value: 728 }, { 'offset-months': 6, 'offset-minutes': 0, value: 820 }] }] }, 'FAL', Date.now());
  const ft = LY.targetFor('FAL', falLv);
  check(ft && ft.id === 'Elev-Forebay.Inst.0.Injunction-Target' && ft.discovered && /Injunction Target/i.test(ft.label) && H0.levels.pick(falLv, ft.id, Date.now()), 'layers: Fall Creek target found in its CWMS levels (not the ODEQ temperature target) — ' + (ft && ft.label));
  check(LY.targetFor('CGR', null).id === H0.levels.IDS.injunctionTarget && LY.targetFor('DEX', { levels: {} }) === null, 'layers: known targets still used; none -> null');
  check(LY.TARGETS.CGR.idKey === 'injunctionTarget' && LY.TARGETS.HCR.idKey === 'interimRisk' && !LY.TARGETS.DEX, 'layers: published targets for LOP/GPR/CGR (injunction) and HCR (IRRM)');
  const res = H0.projects.find((p) => p.code === 'CGR'), riv = H0.stations.find((s) => s.id === 'middle-fork-jasper'), eug = H0.stations.find((s) => s.id === 'willamette-eugene');
  check(LY.stripsFor(res).map((x) => x.key).join() === 'flows,gageht,temp,turb,tdg,precip', 'layers: reservoir strips = inflow/outflow, gage height, temp, turbidity, TDG, basin precipitation');
  check(H0.projects.filter((p) => p.gage || p.tail).length === 13 && H0.projects.find((p) => p.code === 'LOP').series.tail.name === 'DEX.Elev-Forebay.Inst.0.0.MIXED-REV' && H0.projects.find((p) => p.code === 'GPR').tail.name === 'Foster pool', 'data: every project has a below-dam level (USGS gage height, or tailwater pool for LOP/GPR)');
  check(LY.stripsFor(riv, 'flow').map((x) => x.key).join() === 'stage,temp,turb' && LY.stripsFor(eug, 'stage').map((x) => x.key).join() === 'temp,turb', 'layers: river strips exclude the main parameter (and flow where none is published)');
  check(LY.PCODE.turb === '63680' && LY.PCODE.temp === '00010' && LY.TDG.DEX && LY.TDG.CGR && LY.BELOW_DAM.CGR.site === '14159500', 'layers: USGS turbidity 63680 / temp 00010; TDG for DEX, CGR; CGR downstream gage 14159500');
  check(LY.CHART_TOGGLES.filter((t) => t.on).map((t) => t.key).join() === 'rule,target' && LY.STRIPS.reservoir.filter((t) => t.on).map((t) => t.key).join() === 'flows,gageht,precip', 'layers: defaults (rule curve, target; 30-yr bands off; inflow/outflow, gage height and precipitation strips)');
  const appS = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), idxL = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(idxL.includes('id="trend-layers"') && idxL.includes('id="trend-strips"') && idxL.includes('id="years-box"') && /H\.trend = \{/.test(appS) && /syncStrips\(t, rest\)/.test(appS), 'layers: toggle bar, strips with synced cursor, PAST YEARS box and open() wired');
  check(idxL.indexOf('js/layers.js') > idxL.indexOf('js/cwms-levels.js') && idxL.indexOf('js/pastyears.js') < idxL.indexOf('js/app.js'), 'script order: layers and pastyears before app');
}

// ---- 2g. Every browser script parses -----------------------------------------------
{
  const vm = require('vm');
  const files = fs.readdirSync(path.join(__dirname, 'js')).filter((f) => f.endsWith('.js')).map((f) => 'js/' + f)
    .concat(fs.readdirSync(path.join(__dirname, 'js', 'views')).filter((f) => f.endsWith('.js')).map((f) => 'js/views/' + f));
  const bad = files.filter((f) => { try { new vm.Script(fs.readFileSync(path.join(__dirname, f), 'utf8'), { filename: f }); return false; } catch (e) { console.error('  ' + f + ': ' + e.message); return true; } });
  check(!bad.length, 'all ' + files.length + ' browser scripts parse' + (bad.length ? ' (failed: ' + bad.join(', ') + ')' : ''));
}

// ---- 3. Page wiring ---------------------------------------------------------
console.log('page');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const header = (html.match(/<header[\s\S]*?<\/header>/) || [''])[0];
const footer = (html.match(/<footer[\s\S]*?<\/footer>/) || [''])[0];
const NOTICE = 'Live data from USGS and USACE; provisional, not official.';
check(header.includes(NOTICE) && footer.includes(NOTICE), 'header + footer carry the live-data notice');
{
  // Every local script/stylesheet carries the same ?v= tag, so a new index.html never runs with old cached code.
  const assets = html.match(/(?:src|href)="(?:js|css)\/[^"]+"/g) || [];
  const tags = new Set(assets.map((a) => (a.match(/\?v=([\w.-]+)"$/) || [])[1]));
  check(assets.length >= 15 && tags.size === 1 && !tags.has(undefined), 'all ' + assets.length + ' local scripts/styles share one ?v= cache-busting tag');
  const SV = require('./scripts/stamp-version.js');
  check(tags.has(SV.tag()), 'cache-busting tag is current (?v=' + SV.tag() + '); run node scripts/stamp-version.js after code changes');
}
check(/not affiliated with USGS, USACE or BPA/.test(header) && /not affiliated with USGS, USACE or BPA/.test(footer), 'not-affiliated text in header + footer');
check(!/illustrative/i.test(html), 'no "illustrative" wording left in page');
(html.match(/(?:src|href)="([^"#:]+)"/g) || []).forEach((m) => {
  const ref = m.replace(/^(?:src|href)="/, '').replace(/"$/, '').replace(/\?.*$/, '');
  check(fs.existsSync(path.join(__dirname, ref)), 'referenced file exists: ' + ref);
});
['README.md', 'LICENSE', '.nojekyll', 'data/bpa.json', '.github/workflows/update-bpa.yml', 'scripts/stamp-version.js', 'js/router.js', 'js/teacup-core.js', 'js/ratings.js', 'scripts/check-links.js', 'js/tdg.js', 'js/snotel.js', 'js/views/tools.js', 'js/views/docs.js', 'js/views/sources.js'].forEach((f) => check(fs.existsSync(path.join(__dirname, f)), f + ' exists'));
['overview', 'tools', 'sources', 'docs'].forEach((r) => {
  check(html.includes('href="#/' + r + '"') && html.includes('data-view="' + r + '"'), 'route + view exist: ' + r);
});
check(html.indexOf('js/teacup-core.js') > html.indexOf('js/cwms-levels.js') && html.indexOf('js/teacup-core.js') < html.indexOf('js/app.js'), 'script order: teacup-core after levels, before app');
check(!/biological-opinion-upper-willamette-valley/.test(fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8')), 'docs: 404 BiOp URL not linked');
check(/'docs\/reports\/willamette-ramping-limits\.pdf'/.test(fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8')) && fs.existsSync(path.join(__dirname, 'docs', 'reports', 'willamette-ramping-limits.pdf')) && fs.existsSync(path.join(__dirname, 'docs', 'reports', 'willamette-ramping-limits.html')), 'docs: the printable ramping-limits sheet (PDF, with its HTML source) is linked from the Docs page');
check((fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8').match(/target="_blank" rel="noopener"/g) || []).length >= 1, 'docs: external links open in new tab with rel=noopener');
check(/Published targets, not a statement of current operations\./.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')), 'levels and targets carry the published-target disclaimer');
{
  global.self = global.self || {}; self.HYDRO = self.HYDRO || {};
  require('./js/views/sources.js');
  const SV2 = self.HYDRO.views.sources, items = [].concat(...SV2.GROUPS.map((g) => g.items));
  check(items.length >= 20 && items.every((it) => it.q && it.a && (it.kind === null || SV2.KIND[it.kind])), 'sources: FAQ entries each tagged with a known kind');
  check(['Pool elevation', 'Outflow', 'Storage', 'Rule curve', '% full'].every((q) => items.some((it) => it.q.indexOf(q) === 0)) && items.some((it) => /^Inflow/.test(it.q)) && items.some((it) => /^Rain above the dam/.test(it.q)), 'sources: covers pool, inflow, outflow, storage, rule curve, % full, rain');
}
check(html.indexOf('js/cwms-levels.js') < html.indexOf('js/router.js') && html.indexOf('js/router.js') < html.indexOf('js/app.js') &&
  html.indexOf('js/views/docs.js') < html.indexOf('js/router.js'), 'script order: modules, views, router, app');
const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8') + fs.readFileSync(path.join(__dirname, 'js', 'data.js'), 'utf8');
check(!/mulberry|seeded|gauss\(/i.test(app), 'no seeded generator left in JS');
const bj = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'bpa.json'), 'utf8'));
check(isNum(bj.latest.hydroMW) && /[+-]\d{2}:\d{2}$/.test(bj.latest.time) && Array.isArray(bj.series) && bj.series.length > 0, 'data/bpa.json shape');

// ---- 4. Live ---------------------------------------------------------------
async function live() {
  console.log('\nlive (real APIs)');
  {
    // Rogue: every listed CWMS series and the USGS gauges return current data.
    const RB = require('./js/basins/rogue.js'), rs = await H.loadAll({ basin: 'rogue', now: Date.now() }), fresh = (x) => { const l = H.latest(x); return l && Date.now() - l.t < 12 * 3600e3; };
    const bad = [];
    RB.projects.forEach((p) => ['elev', 'stor', 'out', 'inflow'].forEach((k) => { if (!fresh(rs.projects[p.id][k])) bad.push(p.code + '.' + k); }));
    RB.stations.forEach((st) => { if (!fresh((rs.stations[st.id] || {}).flow)) bad.push(st.site + ' flow'); });
    check(!bad.length, 'live Rogue: pool, storage, outflow and inflow of Lost Creek and Applegate, and flow at the 10 gauges, current (≤ 12 h)' + (bad.length ? ' — ' + bad.join(', ') : ''));
  }
  const t0 = Date.now();
  const snap = await H.loadAll();
  const ms = Date.now() - t0;
  const nowL = Date.now();
  const rows = [];
  const fmtAge = (t) => (t == null ? '' : ((nowL - t) / 60000).toFixed(0) + ' min');
  const cell = (s, d) => {
    const l = H.latest(s);
    return l ? `${l.v.toFixed(d)} (${fmtAge(l.t)})` : 'MISSING';
  };

  check(snap.sources.usgs.ok, 'USGS request succeeded' + (snap.sources.usgs.error ? ' (' + snap.sources.usgs.error + ')' : ''));
  H.stations.forEach((s) => {
    const d = snap.stations[s.id] || {};
    s.params.forEach((k) => check(d[k] && d[k].t.length > 0, `USGS ${s.site} ${k} returns data`));
    check(H.stationPrimary(s, d) !== null, `USGS ${s.site} primary (${s.primary}) has data`);
    if (!s.params.includes('flow')) check(!d.flow || !d.flow.t.length, `USGS ${s.site} still has no discharge series (else update config)`);
    rows.push({ site: s.site, name: s.name, flow_cfs: s.params.includes('flow') ? cell(d.flow, 0) : 'n/a (no gauge)', stage_ft: cell(d.stage, 2),
      temp_C: cell(d.tempC, 1), status: H.stationStatus(s, d, nowL).label });
  });
  console.table(rows);

  const prow = [];
  H.projects.forEach((p) => {
    const d = snap.projects[p.id] || {};
    check(d.elev && d.elev.t.length > 0, `CWMS ${p.series.elev.name} returns data`);
    const r = H.ruleToday(d.rule, nowL);
    check(r != null && isNum(r.v), `CWMS ${p.code} rule curve has a value for today`);
    const st = H.latest(d.stor);
    const pfv = st ? H.percentFull(p, st.v) : null;
    prow.push({ code: p.code, elev_ft: cell(d.elev, 1), rule_today_ft: r ? r.v.toFixed(1) : 'MISSING', stor_acft: p.noStorage ? 'n/a' : cell(d.stor, 0),
      pct_full: pfv ? (pfv.below ? 'below cons.' : pfv.pct.toFixed(1)) : 'n/a', out_cfs: cell(d.out, 0), comp_in_cfs: cell(d.inflow, 0), status: H.reservoirStatus(p, d, nowL).label });
  });
  console.table(prow);
  console.log('CWMS series ok/empty/failed: %d/%d/%d', snap.sources.cwms.ok, snap.sources.cwms.empty, snap.sources.cwms.failed);
  snap.sources.cwms.errors.forEach((e) => console.log('  ' + e));
  const bs = H.basinStorage(snap, nowL), tr = H.totalRelease(snap, nowL);
  console.log('derived: basin storage %s%% (%d/%d), total release %s cfs (%d/%d); fetched in %d ms',
    bs.pct == null ? 'n/a' : bs.pct.toFixed(1), bs.reporting, bs.total, tr.cfs == null ? 'n/a' : tr.cfs.toFixed(0), tr.reporting, tr.total, ms);


  // NOAA NWPS: thresholds + forecasts
  console.log('\nNOAA NWPS');
  const nw = await NW.loadAll();
  const nrows = [];
  for (const [id, o] of Object.entries(nw)) {
    const g = o.gauge;
    if (o.lid) {
      check(g && g.thresholds && g.thresholds.action.stage != null, `NWPS ${o.lid} returns flood thresholds` + (o.error ? ' (' + o.error + ')' : ''));
      check(g && g.forecast && g.forecast.t.length > 0, `NWPS ${o.lid} returns a forecast`);
    } else check(!o.gauge, `${id}: no NWPS gauge mapped (no flood stages published)`);
    nrows.push({ station: id, lid: o.lid || '—', thresholds_ft: g && g.thresholds ? NW.CATS.map((c) => g.thresholds[c].stage ?? '-').join('/') : 'none',
      observed: g ? `${g.observed.stage} ft ${g.observed.category}` : (o.error || 'n/a'), issued: g && g.forecast ? new Date(g.forecast.issued).toISOString().slice(0, 16) : '—',
      peak7d: g && g.peak ? `${g.peak.stage} ft ${new Date(g.peak.t).toISOString().slice(5, 16)} ${g.peak.category}` : '—' });
  }
  console.table(nrows);

  // CWMS levels: real LOP injunction target today
  console.log('\nCWMS levels (LOP)');
  try {
    const lv = await LV.fetchProjectLevels('LOP');
    const e = LV.pick(lv, LV.IDS.injunctionTarget);
    check(e && e.s, 'LOP injunction target found (seasonal)');
    const v = LV.valueAt(lv, LV.IDS.injunctionTarget);
    console.log('  LOP Injunction-Target version %s, today = %s ft (published target, not current operations)',
      e ? new Date(e.date).toISOString().slice(0, 10) : '—', v == null ? 'null (gap: target not applicable today)' : v.toFixed(1));
    check(LV.constantAt(lv, LV.IDS.bottomCons) != null && Math.abs(LV.constantAt(lv, LV.IDS.bottomCons) - 825) < 0.1, 'LOP bottom of conservation = 825 ft');
    const stats = ['statsP05', 'statsP25', 'statsAve', 'statsP75', 'statsP95'].map((k) => LV.valueAt(lv, LV.IDS[k]));
    check(stats.every((x) => x != null) && stats.every((x, i) => !i || x >= stats[i - 1]), 'LOP 30-yr stats for today are ordered p05<=p25<=avg<=p75<=p95');
    console.log('  LOP 30-yr stats today (ft): p05 %s  p25 %s  avg %s  p75 %s  p95 %s', ...stats.map((x) => x.toFixed(1)));
  } catch (e) {
    check(false, 'LOP levels fetch: ' + e.message);
  }


  // CWMS levels availability matrix (all 8 projects, concurrency 3)
  console.log('\nCWMS levels availability (today)');
  const codes = ['LOP', 'HCR', 'DEX', 'GPR', 'CGR', 'FRN', 'COT', 'DOR'];
  const got = {};
  let qi = 0;
  await Promise.all([0, 1, 2].map(async () => {
    while (qi < codes.length) { const c = codes[qi++]; try { got[c] = await LV.fetchProjectLevels(c); } catch (e) { got[c] = e; } }
  }));
  const rulerKeys = ['streambed', 'bottomCons', 'topCons', 'topFlood', 'topMaxFlood', 'spillwayCrest', 'topDam'];
  const statKeys = ['statsMin', 'statsP05', 'statsP25', 'statsAve', 'statsP75', 'statsP95', 'statsMax'];
  const targetIds = { inj_elev: 'Elev-Forebay.Inst.0.Injunction-Target', irrm_elev: 'Elev.Inst.0.Interim Risk Reduction Measure', interim_stor: 'Stor.Inst.0.Interim_Operations', inj_stor: 'Stor.Inst.0.Injunction-Target' };
  const mrows = [];
  for (const c of codes) {
    const d = got[c];
    if (d instanceof Error) { check(false, `levels ${c}: ${d.message}`); mrows.push({ code: c, error: d.message }); continue; }
    const row = { code: c };
    const have = rulerKeys.filter((k) => LV.constantAt(d, LV.IDS[k]) != null);
    row.ruler = have.length + '/7';
    row.missing = rulerKeys.filter((k) => !have.includes(k)).join(',') || '—';
    const stats = statKeys.map((k) => LV.valueAt(d, LV.IDS[k]));
    row.stats = stats.filter((v) => v != null).length + '/7';
    for (const [k, id] of Object.entries(targetIds)) {
      const e = LV.pick(d, id);
      row[k] = !e ? '—' : (e.c != null ? 'const ' : '') + (LV.evalSeasonal(e, Date.now()) == null ? 'null today' : LV.evalSeasonal(e, Date.now()).toFixed(1));
    }
    mrows.push(row);
    check(LV.constantAt(d, LV.IDS.topDam) != null && LV.constantAt(d, LV.IDS.streambed) != null, `levels ${c}: top of dam + streambed published`);
    check(stats.every((v) => v != null), `levels ${c}: 30-yr stats available today`);
  }
  console.table(mrows);
  for (const c of ['LOP', 'GPR', 'CGR']) check(LV.pick(got[c], targetIds.inj_elev) != null, `levels ${c}: elevation injunction target published`);
  check(LV.pick(got.HCR, targetIds.irrm_elev) != null, 'levels HCR: elevation Interim Risk Reduction Measure published');


  // Published ratings: every catalogued rating must load (documented-unavailable ones are not catalogued)
  console.log('\nPublished ratings (CWMS + USGS)');
  const defs = RT.allDefs(), rrows = [];
  let ri = 0;
  await Promise.all([0, 1, 2, 3].map(async () => {
    while (ri < defs.length) {
      const d = defs[ri++];
      try {
        const e = await RT.load(d);
        const r = e.data;
        const xs = r.kind === '2d' ? [].concat(...r.curves.map((cv) => cv.xs)) : r.xs, ys = r.kind === '2d' ? [].concat(...r.curves.map((cv) => cv.ys)) : r.ys;
        rrows.push({ rating: d.source === 'usgs' ? 'USGS ' + d.site + ' exsa' : d.id.replace('.Standard.CENWP', ''), kind: r.kind + (r.kind === '2d' ? ' ' + r.others.length + ' openings' : '') + (r.transposed ? ' (transposed)' : ''),
          points: xs.length, x: `${Math.min(...xs)}–${Math.max(...xs)} ${d.xu}`, y: `${+Math.min(...ys).toPrecision(4)}–${+Math.max(...ys).toPrecision(6)} ${d.yu}`,
          effective: d.source === 'usgs' ? 'rating ' + r.ratingId + ', shifts ' + r.shifted + (r.baseOnly ? ' (base only)' : '') : new Date(r.effective).toISOString().slice(0, 10) });
        check(xs.length > 0, `rating ${d.id} has points`);
      } catch (err) {
        rrows.push({ rating: d.id, kind: 'FAILED', points: 0, x: err.message });
        check(false, `rating ${d.id}: ${err.message}`);
      }
    }
  }));
  rrows.sort((a, b) => (a.rating < b.rating ? -1 : 1));
  console.table(rrows);
  console.log('Documented unavailable (not catalogued): DEX area; ' + Object.entries(RT.UNAVAILABLE.structures).map(([k, v]) => k + ' (' + v + ')').join('; '));


  // TDG (CWMS), SNOTEL (NRCS AWDB), ODEQ targets (CWMS levels)
  console.log('\nTDG / SNOTEL / ODEQ');
  const TDl = require('./js/tdg.js'), SNl = require('./js/snotel.js');
  const tdg = await TDl.loadAll();
  for (const [k, o] of Object.entries(tdg)) {
    const s = o.series, n = s ? s.t.length : 0;
    check(n > 0, `TDG ${k} returns data` + (o.error ? ' (' + o.error + ')' : ''));
    if (n) console.log(`  TDG ${k}: ${s.v[n - 1]} % at ${new Date(s.t[n - 1]).toISOString()} (${n} pts, 7-d range ${Math.min(...s.v)}–${Math.max(...s.v)} %)`);
  }
  const sn = await SNl.load({ force: true });
  check(!sn.error, 'SNOTEL request ok' + (sn.error ? ' (' + sn.error + ')' : ''));
  const srows = SNl.STATIONS.map((st) => {
    const o = sn.stations[st.triplet];
    check(o && o.swe.v.length > 0 && o.last, `SNOTEL ${st.triplet} ${st.name} returns SWE`);
    return { station: st.name, triplet: st.triplet, swe_in: o ? o.swe.v.at(-1) : 'MISSING', depth_in: o && o.depth.v.length ? o.depth.v.at(-1) : 'MISSING', last: o ? o.last : '—' };
  });
  console.table(srows);
  const odeqRows = [];
  for (const c of ['LOP', 'HCR', 'DEX', 'FAL', 'GPR', 'CGR', 'BLU', 'FRN', 'COT', 'DOR']) {
    const d = got[c];
    if (!d || d instanceof Error) continue;
    const e = LV.pick(d, LV.IDS.odeqTemp), v = e ? LV.evalSeasonal(e, Date.now()) : null;
    odeqRows.push({ code: c, published: e ? 'yes (' + new Date(e.date).toISOString().slice(0, 10) + ')' : 'no', today_C: v == null ? '—' : v.toFixed(2), today_F: v == null ? '—' : H.cToF(v).toFixed(1) });
  }
  console.table(odeqRows);
  check(odeqRows.find((r) => r.code === 'DEX' && r.published !== 'no'), 'ODEQ target published for DEX (drawn at Jasper)');

  // Hourly Snapshot: every value against the raw APIs
  console.log('\nHourly Snapshot (live)');
  {
    const SN = require('./js/snapshot.js');
    const nowS = Date.now();
    await SN.load(nowS);
    const rows = [];
    SN.GROUPS.forEach((g) => g.items.forEach((it) => {
      const m = SN.itemModel(it, Date.now());
      rows.push({ key: it.key, latest: m.latest ? m.latest.v : null, at: m.latest ? new Date(m.latest.t).toISOString().slice(11, 16) + 'Z' : '', ageMin: m.latest ? Math.round((Date.now() - m.latest.t) / 60e3) : '',
        hour: m.hour ? (m.hour.pending ? 'pending' : m.hour.v) : '', sub: m.sub ? m.sub.v : '', usgsCheck: m.check ? m.check.v : '' });
      if (it.none) check(true, 'snapshot ' + it.key + ': documented not public (' + (m.latest ? 'NOW RETURNS DATA - update config' : 'still empty') + ')');
      else check(m.latest && (Date.now() - m.latest.t) < 3 * 3600e3, 'snapshot ' + it.key + ' has a reading in the last 3 h');
    }));
    console.table(rows);
  }

  // Long-range history: one reservoir and one river per range
  console.log('\nHistory (30 D / 6 MO / 1 YR)');
  {
    const HI = require('./js/history.js');
    const lopP = H.projects.find((p) => p.code === 'LOP'), jas = H.stations.find((s) => s.id === 'middle-fork-jasper');
    for (const r of ['30d', '6m', '1y']) {
      const a = await HI.load(lopP, r);
      check(!a.error && a.pool && a.pool.t.length > (r === '30d' ? 1000 : 100) && a.rule && a.rule.t.length >= HI.RANGES[r] - 2,
        `history LOP ${r}: ${a.pool ? a.pool.t.length : 0} pool pts, ${a.rule ? a.rule.t.length : 0} rule pts (${a.src || a.error})`);
      const b = await HI.load(jas, r);
      check(!b.error && b.flow && b.flow.t.length > (r === '30d' ? 1000 : 100), `history Jasper ${r}: ${b.flow ? b.flow.t.length : 0} flow pts`);
    }
  }

  // BPA: parse the real file
  try {
    const text = await BPA.fetchText(BPA.SOURCE);
    const parsed = BPA.parseBpa(text);
    const j = BPA.buildJson(parsed, Date.now());
    check(parsed.rows.length > 100, 'BPA real file parsed (' + parsed.rows.length + ' rows)');
    check(isNum(j.latest.hydroMW) && (Date.now() - j.latest.epochMs) < 3 * 3600e3, 'BPA latest hydro is recent: ' + j.latest.hydroMW + ' MW @ ' + j.latest.time);
    const ts = parsed.rows.map((r) => r.t);
    check(ts.every((t, i) => !i || t > ts[i - 1]), 'BPA timestamps strictly increasing');
  } catch (e) {
    check(false, 'BPA fetch/parse: ' + e.message);
  }
}

// --links: verify every external link on the Docs page (scripts/check-links.js)
const LINKS = process.argv.includes('--links');
async function links() {
  console.log('\nDocs links');
  const bad = await require('./scripts/check-links.js').main();
  check(bad === 0, 'all Docs links reachable (' + bad + ' failed)');
}

Promise.resolve().then(() => Promise.all(OFFLINE_ASYNC)).then(() => (LIVE ? live() : null)).then(() => (LINKS ? links() : null)).then(() => {
  console.log('\n' + passes + ' passed, ' + failures + ' failed' + (LIVE ? '' : '  (run with --live to test real APIs)'));
  process.exit(failures ? 1 : 0);
}, (e) => { console.error(e); process.exit(1); });

// ---- Automatic Schedule core (js/schedule-core.js) ----
{
  const SC = require('./js/schedule-core.js'), DAYm = 864e5, now = Date.UTC(2026, 11, 3, 12);
  // 10 past years of daily flows: 1,000 cfs in early December, 3,000 in June.
  const t = [], v = [];
  for (let y = 2015; y <= 2026; y++) for (let d = 0; d < 365; d++) { const tt = Date.UTC(y, 0, 1) + d * DAYm; if (tt > now) break; t.push(tt); v.push(d > 320 ? 1000 + (y % 3) * 100 : d > 140 && d < 200 ? 3000 : 2000); }
  const w = SC.windowStats({ t, v }, now, now + 7 * DAYm, { years: 10, now });
  check(w && w.p10 >= 1000 && w.p90 <= 1200 && w.years.length === 10 && w.years.indexOf(2026) < 0, 'schedule: historical range uses the same calendar window in the past 10 years only');
  const wy = SC.windowStats({ t, v }, Date.UTC(2026, 11, 28), Date.UTC(2027, 0, 4), { years: 10, now: Date.UTC(2026, 11, 28) });
  check(wy && wy.n > 100, 'schedule: a window across the new year wraps');
  const fc = { t: [now, now + 6 * 3600e3, now + 12 * 3600e3], v: [100, 160, 220] };
  const hi = SC.hourlyInflow(fc, 50, now, 24);
  check(hi.series.length === 25 && hi.series[0] === 100 && hi.series[3] === 130 && hi.series[24] === 220 && hi.source === 'mixed' && hi.fcHours === 12, 'schedule: forecast interpolated hourly, held after its end');
  check(SC.hourlyInflow(null, 75, now, 6).series.every((x) => x === 75) && SC.hourlyInflow(null, 75, now, 6).source === 'recent', 'schedule: no forecast -> recent mean');
  check(SC.targetElev(700, 690, 'limit').v === 690 && SC.targetElev(700, 690, 'rule').v === 700 && SC.targetElev(null, 690, 'rule').v === 690 && SC.targetElev(null, null, 'rule') === null, 'schedule: target = rule curve, or the lower of rule and published target');
  check(SC.roundFlow(1234) === 1230 && SC.roundFlow(5432) === 5450 && SC.roundFlow(12345) === 12300, 'schedule: suggested flows rounded to 10 / 50 / 100 cfs');
  const cp = SC.controlPoints({ DEX: { now: 2000, suggested: 2500 }, FAL: { now: 100, suggested: 100 }, COT: { now: 300, suggested: 200 } },
    { 'middle-fork-jasper': { now: 3000, stats: { p10: 3200, p90: 4000 } }, 'coast-fork-goshen': { now: 1500, stats: { p10: 1000, p90: 1300 } } });
  const jas = cp.filter((c) => c.id === 'middle-fork-jasper')[0], gos = cp.filter((c) => c.id === 'coast-fork-goshen')[0];
  check(jas.delta === 500 && jas.projected === 3500 && jas.flag === '' && gos.projected === 1400 && gos.flag === 'high', 'schedule: river projection = now + upstream release changes, flagged against its historical range');
  // A full plan through js/drawdown.js with a linear rating: pool must fall 2 ft with steady inflow.
  const DD = require('./js/drawdown.js'), rr = DD.makeRating([700, 710], [10000, 20000]);
  const r = DD.plan({ rating: rr, S0: rr.stor(706), St: rr.stor(704), t0: now, tEnd: now + 7 * 24 * 3600e3, Q0: 500, inflow: 500, ru: 100, rd: 100, Qmin: 300, Qmax: 2000, dtHr: 1 });
  check(r.status === 'ok' && r.Qp > 500 && Math.abs(r.Efinal - 704) < 0.05, 'schedule: plan drops the pool to the target with a release above inflow');
}

// ---- Status against the governing target (published injunction / IRRM target below the rule curve) ----
{
  const D0 = require('./js/data.js'), T = Date.now(), lop = D0.projects.find((p) => p.code === 'LOP');
  const d = { elev: { t: [T - 600e3], v: [826] }, rule: { t: [T - 3600e3], v: [898] } };
  const plain = D0.reservoirStatus(lop, d, T), gov = D0.reservoirStatus(lop, d, T, { v: 825, label: 'Injunction target', kind: 'target' });
  const below = D0.reservoirStatus(lop, d, T, { v: 840, label: 'Injunction target', kind: 'target' }), higher = D0.reservoirStatus(lop, d, T, { v: 905, label: 'Injunction target', kind: 'target' });
  check(plain.label === 'BELOW RULE CURVE' && gov.level === 'normal' && gov.label === 'NEAR INJUNCTION TGT' && below.label === 'BELOW INJUNCTION TGT' && higher.label === 'BELOW RULE CURVE',
    'status: a published injunction target lower than the rule curve supersedes it (pool 72 ft below rule but at the target is not flagged); a target above the rule curve does not');
}

// ---- Basin rain outlook (js/weather.js basinOutlook) ----
{
  const WX = require('./js/weather.js'), T = Date.UTC(2026, 11, 3, 12), ser = {};
  WX.CODES.forEach((c) => { const s = { t: [], p: [], temp: [], wc: [], cc: [] }; for (let h = -48; h <= 100; h++) { s.t.push(T + h * 3600e3); s.p.push(h > 0 ? (c === 'DET' ? 0.05 : 0.01) : 0); s.temp.push(40); s.wc.push(61); s.cc.push(90); } ser[c] = s; });
  const o = WX.basinOutlook(ser, T), wDet = WX.localArea('DET'), wAll = WX.CODES.reduce((a, c) => a + WX.localArea(c), 0);
  const exp24 = (24 * 0.01 * (wAll - wDet) + 24 * 0.05 * wDet) / wAll;
  check(o && Math.abs(o.next24 - exp24) < 1e-9 && Math.abs(o.next96 - 4 * exp24) < 1e-9 && o.past24 === 0 && o.cond.key === 'rain' && WX.localArea('LOP') === 991 - 389 && WX.localArea('DEX') === 5,
    'weather: basin rain outlook = area-weighted over local drainage areas (nested basins counted once), next 24/72/96 h, one condition for the icon');
}

// ---- Pool rate (js/data.js poolRate) ----
{
  const D0 = require('./js/data.js'), T = Date.UTC(2026, 11, 3, 12), s = { t: [], v: [] };
  for (let i = 0; i <= 24; i++) { s.t.push(T - (24 - i) * 15 * 60e3); s.v.push(+(1445 - 0.04 * (24 - i) / 4 + (i % 2 ? 0.01 : 0)).toFixed(2)); }
  const pr = D0.poolRate(s);
  check(pr && Math.abs(pr.v - 0.04) < 0.005 && pr.n === 25 && !D0.poolRate({ t: [T - 36e5, T], v: [1, 2] }), 'poolRate: least-squares ft/hr over the last 6 h, ignores 0.01 ft jitter; needs 3+ readings over 1.5 h');
}

// ---- Minimum flows (js/minflows.js) and the schedule engine (js/schedule-engine.js) ----
{
  const MF = require('./js/minflows.js'), EN = require('./js/schedule-engine.js');
  const d = (m, dd) => Date.UTC(2025, m - 1, dd, 20);   // BiOp table dates: before the 2026 WFOP took over (23 Feb 2026)
  check(MF.projectMin('HCR', d(12, 3)).cfs === 400 && MF.projectMin('DEX', d(12, 3), true).cfs === 1440 && MF.projectMin('DEX', d(12, 3), false).cfs === 1350 && MF.projectMin('LOP', d(12, 3)).cfs === 1350 && MF.projectMin('GPR', d(6, 1)).cfs === 50,
    'minflows: Dec uses the 15-Nov row; Dexter high/low level with the 1,350 cfs Lookout Point/Dexter operating minimum; Green Peter 50 cfs');
  check(MF.projectMin('FAL', d(9, 5)).cfs === 200 && MF.projectMin('FAL', d(10, 20)).cfs === 50 && MF.projectMin('CGR', d(5, 20), false).cfs === 300 && MF.projectMin('DOR', d(7, 2)).cfs === 100 && MF.projectMin('COT', d(2, 3)).cfs === 75,
    'minflows: semi-monthly rows (Fall Creek 200 in Sept, Cougar low level in May, Dorena/Cottage Grove summer values)');
  const ms = MF.mainstemMin(d(10, 10), 'mid'), mw = MF.mainstemMin(d(12, 10), 'mid'), ma = MF.mainstemMin(d(4, 10), 'high');
  check(ms.salemInst === 8000 && ms.salem7 === 10000 && ms.albany === 4500 && mw.salemInst === 6500 && mw.albany === 5000 && ma.salem7 === 17800 && ma.albany === null,
    'minflows: Salem/Albany thresholds by period and water-supply tier; navigation minimums Nov–Mar');
  // Engine: two projects feeding Salem; Salem short of its minimum -> releases raised where storage is spare.
  const t0 = Date.UTC(2026, 9, 10, 7), rat = { xs: [700, 800], ys: [0, 100000] };
  const inp = { t0, hours: 72, mode: 'limit', ramp: 100, tier: 'mid', bounds: 'flag',
    projects: { HCR: { name: 'Hills Creek', rating: rat, pool: { v: 760, t: t0 }, Q0: 500, inflowMean: 500, fc: null, ruleNow: 760, ruleEnd: 760, pubEnd: null, hist: null },
      FRN: { name: 'Fern Ridge', rating: rat, consBottom: 0, pool: { v: 745, t: t0 }, Q0: 300, inflowMean: 300, fc: null, ruleNow: 740, ruleEnd: 745, pubEnd: null, hist: null } },
    gauges: { salem: { name: 'Salem', now: 7000, action: 60000 }, albany: { name: 'Albany', now: 6000, action: 60000 } } };
  const s = EN.build(inp), hcr = s.projects.filter((p) => p.code === 'HCR')[0], gpr = s.projects.filter((p) => p.code === 'FRN')[0];
  const salem = s.basin.points.filter((p) => p.id === 'salem')[0];
  check(hcr.floor === 400 && hcr.release24 === 500 && gpr.release24 >= 1300 && salem.projected >= 8000 && salem.projected < 8640 && s.basin.notes.some((n) => /Salem/.test(n)) && gpr.reasons.some((r) => /Salem minimum/.test(r)) && gpr.Efinal < 745,
    'engine: Salem below its October minimum (8,000 cfs) -> releases raised at the projects above Salem toward the minimum + 8% (8,640 cfs; at least the minimum here, the rest limited by storage; Fern Ridge here; Hills Creek reaches it via Dexter), pool drawn below target to supply it');
  // Inflow from the pool-forecast model (fcRain) takes precedence over the NWRFC series and persistence.
  const inpR = JSON.parse(JSON.stringify(inp)), tR = inpR.t0;
  inpR.projects.FRN.fc = { t: [tR, tR + 80 * 3600e3], v: [900, 900] };
  inpR.projects.FRN.fcRain = { t: [tR, tR + 80 * 3600e3], v: [2000, 2000], src: 'rain' };
  const fR = EN.build(inpR).projects.filter((p) => p.code === 'FRN')[0];
  const PFm = require('./js/poolfc.js'), fs6 = PFm.inflowSeries('DET', { inflow: { t: [tR - 48 * 3600e3, tR - 3600e3], v: [1500, 1500] }, rain: { t: [tR - 24 * 3600e3, tR + 6 * 3600e3, tR + 72 * 3600e3], p: [0, 1, 0], fz: [12000, 12000, 12000], temp: [50, 45, 50] }, skill: { rain: { c: 0.5, tm: 12 } } }, tR, 72);
  check(fR.inflowSrc === 'rain outlook (inflow model)' && Math.abs(fR.inflowMean - 2000) < 1 && fs6 && fs6.t.length === 73 && fs6.src === 'rain' && Math.max.apply(null, fs6.v) > 1500 + 1000,
    'engine: inflow from the pool-forecast model (js/poolfc.js inflowSeries: recession + forecast rain) when given, ahead of the NWRFC series and persistence');
  // Per-project / season switch (data/poolfc/skill.json inflow, picked by the schedule backtest): null keeps persistence;
  // hold flattens the series after that lead.
  const inR = { inflow: { t: [tR - 48 * 3600e3, tR - 3600e3], v: [1500, 1500] }, rain: { t: [tR - 24 * 3600e3, tR + 6 * 3600e3, tR + 72 * 3600e3], p: [0, 1, 0], fz: [12000, 12000, 12000], temp: [50, 45, 50] } };
  const sR = PFm.season(tR), swOff = {}, swHold = {}; swOff[sR] = null; swHold[sR] = { c: 0.5, k: 96, hold: 10 };
  const fOff = PFm.inflowSeries('DET', Object.assign({}, inR, { skill: { rain: { c: 0.5, tm: 12 }, inflow: swOff } }), tR, 72);
  const fHold = PFm.inflowSeries('DET', Object.assign({}, inR, { skill: { rain: { c: 0.5, tm: 12 }, inflow: swHold } }), tR, 72);
  const skPick = JSON.parse(fs.readFileSync('data/poolfc/skill.json', 'utf8')), picked = Object.keys(skPick.projects).filter((c) => skPick.projects[c].inflowPick);
  check(fOff === null && fHold && fHold.v.slice(10).every((v) => v === fHold.v[10]) && picked.length >= 8 && picked.every((c) => { const y = skPick.projects[c].inflowPick.year; return y.final.sim <= y.persistence.sim + 0.5 && y.final.w15 >= y.persistence.w15 - 2; }),
    'schedule inflow switch: persistence where skill.json inflow[season] is null, flat after hold; the picked set does not do worse than persistence in the backtest (pool miss, within ±15 %)');
  // Same shortfall in early June: the stored water must last to 1 Nov, so the raise is limited to the season's share.
  const tj = Date.UTC(2026, 5, 5, 7), inpJ = JSON.parse(JSON.stringify(inp)); inpJ.t0 = tj; inpJ.projects.FRN.consBottom = 30000;
  inpJ.projects.FRN.pool.t = tj; inpJ.projects.HCR.pool.t = tj; inpJ.gauges.salem.now = 5000;
  const gJ = EN.build(inpJ).projects.filter((p) => p.code === 'FRN')[0], capJ = (45000 - 30000) / ((Date.UTC(2026, 10, 1) - tj) / 3600e3 * 3600 / 43560);
  check(gJ.release24 - 300 > 0 && gJ.release24 - 300 <= capJ + 60 && gJ.Efinal > 744, 'engine: in June a Salem shortfall draws only the season’s share of stored water (it has to last to 1 Nov)');
  check(hcr.steps.length >= 1 && hcr.steps.every((x) => (x.from - t0) % 3600e3 === 0 && (x.to - t0) % 3600e3 === 0) && hcr.steps[0].from === t0 && hcr.steps[hcr.steps.length - 1].to === t0 + 24 * 3600e3,
    'engine: the daily table covers 00:00–24:00 in whole hours');
  const ck = EN.check(s, { HCR: { pool: { v: hcr.expect.E[12] + 0.1 }, Q0: hcr.expect.O[12] }, GPR: { pool: { v: gpr.expect.E[12] - 1 }, Q0: 300 } }, t0 + 12 * 3600e3);
  check(ck.hour === 12 && ck.projects.filter((p) => p.code === 'HCR')[0].onTrack && !ck.projects.filter((p) => p.code === 'FRN')[0].onTrack, 'engine: 12:00 check flags a project off its expected pool / outflow');
  const tb = EN.table({ out: [1000, 900, 800, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 800, 800] }, 0, 24);
  check(tb.length === 3 && tb[0].q0 === 1000 && tb[0].q1 === 700 && tb[0].to === 3 * 3600e3 && tb[1].q0 === 700 && tb[1].to === 23 * 3600e3 && tb[2].q0 === 800, 'engine: ramps collapse to one row, holds to another');
}

// ---- Schedule engine: the Santiam (Detroit -> Big Cliff, Green Peter -> Foster) ----
{
  const EN = require('./js/schedule-engine.js'), t0 = Date.UTC(2026, 9, 10, 7), rat = { xs: [0, 2000], ys: [0, 2000000] }, small = { xs: [0, 2000], ys: [0, 20000] };
  const P = (name, r, pool, q, inflow, rule) => ({ name, rating: r, consBottom: 0, pool: { v: pool, t: t0 }, Q0: q, inflowMean: inflow, fc: null, ruleNow: rule, ruleEnd: rule, pubEnd: null, hist: null });
  const inp = { t0, hours: 72, mode: 'limit', ramp: 100, tier: 'mid', bounds: 'flag',
    projects: { DET: P('Detroit', rat, 1500, 1200, 1200, 1500), BCL: P('Big Cliff', small, 1190, 1250, 1250, 1190), GPR: P('Green Peter', rat, 1000, 1200, 1200, 1000), FOS: P('Foster', small, 620, 1500, 1500, 620) },
    gauges: { salem: { name: 'Salem', now: 6000, action: 90000 }, albany: { name: 'Albany', now: 6000, action: 90000 } } };
  const s = EN.build(inp), g = (c) => s.projects.filter((p) => p.code === c)[0];
  const det = g('DET'), bcl = g('BCL'), gpr = g('GPR'), fos = g('FOS'), salem = s.basin.points.filter((p) => p.id === 'salem')[0];
  check(det.release24 > 1200 && gpr.release24 > 1200 && bcl.reasons.some((r) => /from Detroit/.test(r)) && fos.reasons.some((r) => /from Green Peter/.test(r)) &&
    Math.round(bcl.release24 - 1250) === Math.round(det.release24 - 1200) && Math.round(salem.projected) >= 8000 && /Detroit’s schedule/.test(bcl.inflowSrc),
    'engine: a Salem shortfall is met from Detroit and Green Peter storage, passing through Big Cliff and Foster hour by hour');
  check(EN.POINTS.filter((p) => p.id === 'salem')[0].codes.join() === 'DEX,FAL,COT,DOR,CGR,BLU,FRN,BCL,FOS' && EN.POINTS.some((p) => p.id === 'jefferson' && p.site === '14189000'),
    'engine: Salem counts the Santiam (Big Cliff, Foster releases); Santiam at Jefferson is a control point');
  // Local inflow between Detroit and Big Cliff: Big Cliff's mean inflow over the last 24 h less Detroit's release
  // over the same 24 h (its record), not Detroit's current release (it just went 1,000 -> 2,000 cfs).
  const quiet = { salem: { name: 'Salem', now: 20000, action: 90000 }, albany: { name: 'Albany', now: 20000, action: 90000 } };
  const inpL = { t0, hours: 72, mode: 'limit', ramp: 100, tier: 'mid', bounds: 'flag', gauges: quiet,
    projects: { DET: Object.assign(P('Detroit', rat, 1500, 2000, 1200, 1500), { outHist: { t: [t0 - 48 * 3600e3, t0 - 1800e3], v: [1000, 2000] } }), BCL: P('Big Cliff', small, 1190, 1300, 1300, 1190) } };
  const bL = EN.build(inpL).projects.filter((p) => p.code === 'BCL')[0];
  const inpL0 = JSON.parse(JSON.stringify(inpL)); delete inpL0.projects.DET.outHist;
  const bL0 = EN.build(inpL0).projects.filter((p) => p.code === 'BCL')[0];
  check(/ 300 cfs local/.test(bL.inflowSrc) && / 0 cfs local/.test(bL0.inflowSrc),
    'engine: local inflow above a re-regulating dam = its 24-h mean inflow less the upstream release over the same 24 h (current release only without a record)');
  // Foster below its refill target: Green Peter's floor covers Foster's minimum plus the refill over the window.
  const fosR = { xs: [600, 640], ys: [20000, 60000] };   // 1,000 ac-ft per ft
  const inpF = (fosPool, gprPool) => ({ t0: Date.UTC(2026, 4, 20, 7), hours: 168, mode: 'limit', ramp: 100, tier: 'mid', bounds: 'flag', gauges: quiet,
    projects: { GPR: Object.assign(P('Green Peter', rat, gprPool, 800, 300, 1000), { consBottom: 900000 }), FOS: P('Foster', fosR, fosPool, 900, 1100, 637) } });
  const fill = (fp, gp) => { const x = inpF(fp, gp); x.projects.GPR.pool.t = x.projects.FOS.pool.t = x.t0; return EN.build(x).projects.filter((p) => p.code === 'GPR')[0]; };
  const gLow = fill(617, 1000), gAt = fill(637, 1000), gEmpty = fill(617, 880);
  const fMin = require('./js/minflows.js').projectMin('FOS', Date.UTC(2026, 4, 20, 7), true).cfs, fMinLo = require('./js/minflows.js').projectMin('FOS', Date.UTC(2026, 4, 20, 7), false).cfs, refill = 20 * 1000 / (168 * 3600 / 43560);
  check(Math.abs(gLow.floor - Math.round(fMin + refill - 300)) <= 1 && /to bring its pool to target/.test(gLow.floorSrc) &&
    gAt.floor === Math.round(fMin - 300) && !/to bring its pool/.test(gAt.floorSrc) && gEmpty.floor === Math.round(fMinLo - 300) && !/to bring its pool/.test(gEmpty.floorSrc),
    'engine: Green Peter covers Foster’s minimum less local inflow, plus Foster’s refill to target over the window (not at target; not from below Green Peter’s conservation pool)');
}

// ---- Schedule engine: travel time and dead band ----
{
  const EN = require('./js/schedule-engine.js'), t0 = Date.UTC(2026, 9, 10, 7), rat = { xs: [700, 800], ys: [0, 100000] };
  const base = (extra) => Object.assign({ t0, hours: 72, mode: 'limit', ramp: 100, ramps: 'flat', tier: 'mid', bounds: 'flag',
    projects: { FRN: { name: 'Fern Ridge', rating: rat, pool: { v: 745, t: t0 }, Q0: 1300, inflowMean: 300, fc: null, ruleNow: 740, ruleEnd: 745, pubEnd: null, hist: null,
      outHist: { t: [t0 - 48 * 3600e3, t0 - 6 * 3600e3], v: [300, 1300] } } },
    gauges: { salem: { name: 'Salem', now: 7000, action: 90000 }, albany: { name: 'Albany', now: 6000, action: 90000 } } }, extra || {});
  // Fern Ridge went 300 -> 1,300 cfs 6 h ago; Salem (30 h away) has not seen it yet: the projection counts it in transit.
  const hi = { salem: { name: 'Salem', now: 20000, action: 90000 }, albany: { name: 'Albany', now: 15000, action: 90000 } };
  const withH = EN.build(base({ gauges: hi })), noHist = base({ gauges: hi }); delete noHist.projects.FRN.outHist;
  const without = EN.build(noHist), sw = withH.basin.points.filter((p) => p.id === 'salem')[0], so = without.basin.points.filter((p) => p.id === 'salem')[0];
  check(Math.round(sw.delta - so.delta) === 1000 && sw.arrives === t0 + 52 * 3600e3, 'schedule: a release change still in transit (made 6 h ago, Salem 28 h away) counts toward the river point');
  // Dead band: yesterday planned a release close to today's plan -> keep yesterday's.
  const plain = EN.build(base({ gauges: {} })).projects[0].release24;
  const s2 = EN.build(base({ prev: { FRN: plain + 60 }, deadband: 100, gauges: {} })), g2 = s2.projects[0];
  const s3 = EN.build(base({ prev: { FRN: plain + 400 }, deadband: 100, gauges: {} })).projects[0];
  check(g2.held && g2.release24 === plain + 60 && g2.reasons.some((r) => /Held at yesterday/.test(r)) && !s3.held && s3.release24 === plain, 'schedule: within the dead band yesterday’s planned release is kept; beyond it, the new plan');
  const c = EN.decide({ projects: [{ code: 'A', onTrack: false, expectQ: 1000 }, { code: 'B', onTrack: false, expectQ: 1000 }, { code: 'C', onTrack: true, expectQ: 500 }] }, { A: 1060, B: 1500, C: 400 }, 100);
  check(c.projects[0].action === 'hold' && c.projects[1].action === 'change' && c.projects[2].action === 'on track', 'schedule: 12:00 check holds small differences (effects still arriving), changes large ones');
}

// ---- Schedule: real-data regression (data/schedule/fixtures/backtest-inputs.json.gz) ----
// One year of real CWMS / USGS inputs (2025-11 to 2026-12, scripts/schedule-fixture.js), replayed offline over three
// three-week windows: the December 2025 flood, the May refill (Foster fills to 637 ft), the August drawdown.
// The thresholds fail on the phantom-water bugs fixed in Dec 2026 (Big Cliff / Foster pools drifting 10–25 ft).
{
  const FX = require('./scripts/schedule-fixture.js'), BT = require('./scripts/schedule-backtest.js'), { pacificMidnight } = require('./scripts/schedule.js');
  const fx = FX.load(), f = fx.packed, H6 = 6 * 3600e3, CODES = Object.keys(f.projects);
  // Data quality of the fixture itself.
  const q = [];
  CODES.forEach((c) => {
    const p = f.projects[c], xs = p.rating && p.rating.xs, ys = p.rating && p.rating.ys;
    if (!xs || !xs.every((x, i) => !i || x > xs[i - 1]) || !ys.every((y, i) => !i || y >= ys[i - 1])) q.push(c + ' rating not monotonic');
    ['elev', 'out', 'inflow'].forEach((k) => {
      const s = p[k], v = s.v, n = v.length;
      let nul = 0, gap = 0, maxGap = 0, run = 1, maxRun = 1;
      for (let i = 0; i < n; i++) {
        if (v[i] == null) { nul++; maxGap = Math.max(maxGap, ++gap); continue; }
        gap = 0; if (i && v[i] === v[i - 1]) maxRun = Math.max(maxRun, ++run); else run = 1;
        if (!isFinite(v[i])) q.push(c + ' ' + k + ' not finite');
      }
      if (s.dt !== H6 || n < 1400) q.push(c + ' ' + k + ' not 6-hourly for a year');
      if (nul / n > 0.03) q.push(c + ' ' + k + ' ' + nul + ' gaps');
      if (maxGap * 6 > 7 * 24) q.push(c + ' ' + k + ' gap of ' + maxGap * 6 + ' h');
      if (k === 'inflow' && maxRun * 6 > 48) q.push(c + ' inflow flat for ' + maxRun * 6 + ' h');
      const vv = v.filter((x) => x != null), lo = Math.min.apply(null, vv), hi = Math.max.apply(null, vv);
      if (k === 'elev' && (lo < xs[0] || hi > xs[xs.length - 1])) q.push(c + ' pool ' + lo + '–' + hi + ' ft outside its rating ' + xs[0] + '–' + xs[xs.length - 1]);
      if (k === 'out' && (lo < 0 || hi > 100000)) q.push(c + ' release ' + lo + '–' + hi + ' cfs');
      if (k === 'inflow' && (lo < -1000 || hi > 100000 || vv.filter((x) => x < 0).length / vv.length > 0.35)) q.push(c + ' inflow ' + lo + '–' + hi + ' cfs');
    });
    const r = p.rule.v.filter((x) => x != null);
    if (!r.length || Math.min.apply(null, r) < xs[0] || Math.max.apply(null, r) > xs[xs.length - 1]) q.push(c + ' rule curve outside its rating');
  });
  ['salem', 'albany'].forEach((k) => { const s = fx.ms[k]; if (s.t.length < 360 || !s.t.every((t, i) => !i || t > s.t[i - 1]) || Math.min.apply(null, s.v) < 1000 || Math.max.apply(null, s.v) > 500000) q.push(k + ' daily flows'); });
  const sal = {}; fx.ms.salem.t.forEach((t, i) => { sal[t] = fx.ms.salem.v[i]; });
  const both = fx.ms.albany.t.filter((t) => sal[t] != null), salemBelow = both.filter((t, i) => sal[t] < fx.ms.albany.v[fx.ms.albany.t.indexOf(t)]).length;
  if (salemBelow > 0.05 * both.length) q.push('Salem below Albany (upstream) on ' + salemBelow + ' days');
  check(CODES.length === 13 && q.length === 0, 'schedule fixture: 13 projects, 6-hourly year, gaps ≤ 7 days and ≤ 3%, no flat inflow, pools/rules inside their ratings, flows in range, Salem ≥ Albany' + (q.length ? ' — ' + q.join('; ') : ''));
  const inp = BT.fromDoc(fx);
  check(CODES.every((c) => ['elev', 'out', 'inflow', 'rule'].every((k) => inp.data[c][k].t.every((t, i, a) => !i || t > a[i - 1]))), 'schedule fixture: times strictly increasing after load (no repeated chunk-boundary readings)');
  // Replay.
  const w = (a, b) => [pacificMidnight(Date.parse(a + 'T12:00:00Z')), pacificMidnight(Date.parse(b + 'T12:00:00Z'))];
  const r = BT.replay(inp, { windows: [w('2025-12-01', '2025-12-21'), w('2026-05-07', '2026-05-27'), w('2026-08-01', '2026-08-21')] });
  const P = (c) => r.projects.filter((p) => p.code === c)[0], dg = r.diag;
  const miss = ['DEX', 'BCL', 'FOS'].map((c) => c + ' ' + P(c).simTargetErr.toFixed(1) + '/' + P(c).actTargetErr.toFixed(1) + ' ft');
  check(['DEX', 'BCL', 'FOS'].every((c) => P(c).days >= 60 && P(c).simTargetErr <= 2 * P(c).actTargetErr + 0.5), 'schedule replay: re-regulating / downstream pools (Dexter, Big Cliff, Foster) stay within 2× the actual miss from target + 0.5 ft (Dexter / Big Cliff: distance from their power pool, actual 0; ' + miss.join(', ') + ')');
  // The basin step's own action-flow cut (action flows at the points, caps off — as live without a fresh NWS forecast):
  // Big Cliff / Dexter pass Detroit's / Lookout Point's changes through without draining (Dec 2025 storm: Detroit cut for Mehama).
  const rA = BT.replay(inp, { windows: [w('2025-12-01', '2025-12-21')], actionGauges: true }), PA = (c) => rA.projects.filter((p) => p.code === c)[0];
  check(!rA.diag.BCL.pinnedHours && !rA.diag.DEX.pinnedHours && PA('DEX').simTargetErr <= 0.5 && PA('BCL').simTargetErr <= 1.5,
    'schedule replay: with the basin step cutting for an action flow (Mehama, Dec 2025), Big Cliff / Dexter are never drained to the end of their tables (before the fix: Big Cliff 41 h); distance from the power pool (' + ['DEX', 'BCL'].map((c) => c + ' ' + PA(c).simTargetErr.toFixed(1) + ' ft').join(', ') + '; pinned ' + rA.diag.BCL.pinnedHours + ' h)');
  check(EN_CODES_ALL(r).every((c) => dg[c].pinnedHours <= 24), 'schedule replay: no simulated pool at an end of its storage table for more than 24 h per window set (' + EN_CODES_ALL(r).filter((c) => dg[c].pinnedHours).map((c) => c + ' ' + dg[c].pinnedHours + ' h').join(', ') + ')');
  check(['DEX', 'BCL', 'FOS'].every((c) => dg[c].localAF > 0 && dg[c].phantomAF / dg[c].inflowAF <= 0.01), 'schedule replay: local inflow is clipped only as daily totals — water not in the record ≤ 1% of inflow (' + ['DEX', 'BCL', 'FOS'].map((c) => c + ' ' + (100 * dg[c].phantomAF / dg[c].inflowAF).toFixed(2) + '%').join(', ') + ')');
  check(['salem', 'albany'].every((k) => r.basin[k].days >= 40 && r.basin[k].suggested >= r.basin[k].actual - 0.05), 'schedule replay: Salem / Albany minimum met with the suggested releases no worse than actual less 5 points (Salem ' + Math.round(100 * r.basin.salem.suggested) + '% vs ' + Math.round(100 * r.basin.salem.actual) + '%, Albany ' + Math.round(100 * r.basin.albany.suggested) + '% vs ' + Math.round(100 * r.basin.albany.actual) + '%)');
  check(EN_CODES_ALL(r).every((c) => dg[c].belowFloor === 0), 'schedule replay: suggested daily release never below the engine’s own floor (days still ramping up to it excepted: ' + EN_CODES_ALL(r).filter((c) => dg[c].rampDays).map((c) => c + ' ' + dg[c].rampDays).join(', ') + ')');
  // Twice-weekly issue (Mon / Thu) followed hour by hour, revised mid-week by the re-issue rule: fewer release changes,
  // minimums and Salem / Albany still met.
  const rw = BT.replay(inp, { windows: [w('2025-12-01', '2025-12-21'), w('2026-05-07', '2026-05-27'), w('2026-08-01', '2026-08-21')], cadence: { days: [1, 4] } });
  const sumEv = (rr) => rr.projects.reduce((a, p) => a + (p.eventsPerDay || 0), 0), dgw = rw.diag;
  check(sumEv(rw) < 0.75 * sumEv(r) && rw.reissues.issues >= 15 && rw.reissues.issues <= 21 && ['salem', 'albany'].every((k) => rw.basin[k].suggested >= r.basin[k].suggested - 0.05) &&
    rw.projects.every((p) => p.minMet == null || p.minMet >= P(p.code).minMet - 0.05) && EN_CODES_ALL(rw).every((c) => dgw[c].belowFloor <= 2),
    'schedule replay, issued Mon / Thu: release changes (ramps a day, all projects) ' + sumEv(r).toFixed(1) + ' → ' + sumEv(rw).toFixed(1) + ' (< 75 %); ' + rw.reissues.issues + ' issues, ' + rw.reissues.days + ' days revised; Salem / Albany ' + Math.round(100 * rw.basin.salem.suggested) + ' / ' + Math.round(100 * rw.basin.albany.suggested) + '%; minimums met as often (−5 pts at most)');
  function EN_CODES_ALL(rr) { return rr.projects.filter((p) => p.days).map((p) => p.code); }
}

// ---- Yearly scorecards (scripts/scorecards.js) on the real-data fixture's 2026 (6-hour means as hourly values) ----
{
  const SC = require('./scripts/scorecards.js'), FX = require('./scripts/schedule-fixture.js'), BT = require('./scripts/schedule-backtest.js');
  const fx = FX.load(), inp = BT.fromDoc(fx), y = 2026, a = SC.yearStart(y), end = Math.min(SC.yearStart(y + 1), inp.today - 8 * 864e5), n = Math.round((end - a) / 36e5);
  const hrs = (srs) => { const o = []; for (let h = 0; h < n; h++) { const v = BT.at(srs, a + h * 36e5 + 18e5); o.push(v == null ? null : Math.round(v * 100) / 100); } return o; };
  const raw = { year: y, start: a, end, hours: n, projects: {}, gages: fx.gages || {}, ms: { salem: {}, albany: {} }, temp: null };
  Object.keys(fx.raw).forEach((c) => { const x = inp.data[c]; raw.projects[c] = { E: hrs(x.elev), Q: hrs(x.out), I: hrs(x.inflow), rule: x.rule, rating: x.rating, lv: fx.raw[c].lv }; });
  ['salem', 'albany'].forEach((k) => { inp.ms[k].t.forEach((t, i) => { raw.ms[k][new Date(t + 4 * 36e5).toISOString().slice(0, 10)] = inp.ms[k].v[i]; }); });
  const wy = JSON.parse(fs.readFileSync('data/schedule/wateryear.json', 'utf8'));
  const base = SC.scoreYear(raw, wy, 'test');
  // Inject a 2,000 cfs one-hour jump at Fall Creek in July and a week of zero release at Cottage Grove in August.
  const hJ = Math.round((Date.UTC(2026, 6, 10, 10) - a) / 36e5), dA = Math.round((Date.UTC(2026, 7, 10, 7) - a) / 864e5);
  raw.projects.FAL.Q = raw.projects.FAL.Q.slice(); raw.projects.FAL.Q[hJ] += 2000;
  raw.projects.COT.Q = raw.projects.COT.Q.map((q, h) => (h >= dA * 24 && h < (dA + 7) * 24 ? 0 : q));
  const hit = SC.scoreYear(raw, wy, 'test'), P = (d, c) => d.projects[c];
  const size = JSON.stringify(base).length;
  check(Object.keys(base.projects).length === 13 && base.year === 2026 && base.days >= 300 && P(base, 'DEX').pool.withinBand >= 95 && P(base, 'DEX').refill === null && P(base, 'DET').ramps.unrestricted &&
    P(base, 'HCR').refill && P(base, 'HCR').refill.date === '2026-05-15' && P(base, 'FAL').minimum.n > 200 && P(base, 'FAL').ramps.hours > 7000 && base.basin.designation === wy.years['2026'].designation && base.basin.salem.n > 300 && base.notes.length >= 6 && size < 20000,
    'scorecards: 13 projects with n per metric (pool vs governing target, refill 15 May, minimums, ramps, peaks), basin with the year’s designation; a year file < 20 kB (' + size + ' B)');
  check(P(hit, 'FAL').ramps.breaches === P(base, 'FAL').ramps.breaches + 2 && P(hit, 'FAL').ramps.worst.ratio > 3 && P(hit, 'FAL').ramps.up >= 1 && P(hit, 'FAL').ramps.down >= 1 &&
    P(hit, 'COT').minimum.met < P(base, 'COT').minimum.met && P(hit, 'COT').minimum.worst.release === 0 && /2026-08-1/.test(P(hit, 'COT').minimum.worst.date),
    'scorecards: an injected 2,000 cfs hourly jump counts as two ramp breaches (up, then down) and is the worst; a week of zero release lowers minimum-met with the worst day dated');
}

// ---- Scorecards over the new year (scripts/scorecards.js yearsToBuild / dropEmpty) ----
{
  const SC = require('./scripts/scorecards.js'), os = require('os'), HR = 3600e3;
  const jan1 = Date.UTC(2027, 0, 1, 19), jan2 = Date.UTC(2027, 0, 2, 9), feb = Date.UTC(2027, 1, 10, 12);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-')), fsd = require('path');
  check(SC.yearsToBuild(['current'], jan1).join() === '2026' && SC.yearsToBuild(['current'], jan2).join() === '2026,2027' && SC.yearsToBuild(['current'], feb).join() === '2027' &&
    SC.yearsToBuild(['2015', '--cache', '2016', 'current'], feb).join() === '2015,2027' && SC.yearsToBuild(['2031'], feb).length === 0,
    'scorecards: "current" on 1 Jan builds only last year (the new year has no ended day yet), both years from 2 Jan through January, then this year; future years are skipped');
  let threw = false; try { SC.writeYear({ year: 2099, days: 0, projects: {}, basin: {} }); } catch (e) { threw = /no complete day/.test(e.message); }
  check(threw && !fs.existsSync(fsd.join(__dirname, 'data', 'scorecards', '2099.json')), 'scorecards: a year with no scored day is never written');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- Scorecard context (scripts/scorecards-context.js): benchmark, composite, supply class ----
{
  const CX = require('./scripts/scorecards-context.js');
  const card = (y, cls, st, v) => ({ basin: { designation: cls, storage15May: { af: st }, benchmark: { composite: v } }, projects: { DET: { benchmark: { composite: v } } } });
  const cards = { 2015: card(2015, 'deficit', 0.8e6, 50), 2016: card(2016, 'insufficient', 1.0e6, 60), 2017: card(2017, 'insufficient', 1.1e6, 80), 2018: card(2018, 'adequate', 1.3e6, 90) };
  CX.supplyContext(cards);
  const s16 = cards[2016].projects.DET.supply, s17 = cards[2017].basin.supply;
  const w = CX.WEIGHTS, wsum = Object.keys(w).reduce((a, k) => a + w[k], 0);
  let ok = true, why = '';
  for (const y of fs.readdirSync('data/scorecards').filter((f) => /^\d{4}\.json$/.test(f))) {
    const d = JSON.parse(fs.readFileSync('data/scorecards/' + y, 'utf8')), b = d.basin.benchmark;
    if (!(d.days >= 1)) { ok = false; why = y + ' has no scored day (' + d.period + ')'; continue; }
    if (!b || b.composite == null || b.composite < 0 || b.composite > 100 || b.allReachable == null) { ok = false; why = y + ' basin'; }
    Object.keys(d.projects).forEach((c) => { const p = d.projects[c].benchmark; if (!p || p.composite == null || p.composite < 0 || p.composite > 100 || !d.projects[c].supply) { ok = false; why = y + ' ' + c; } });
    if (!d.notes.some((n) => /^Composite 0–100/.test(n)) || d.notes.filter((n) => /^Bounds/.test(n)).length !== 1 || d.notes.some((n) => /^Benchmark/.test(n))) { ok = false; why = y + ' notes'; }
    // Actual never above its bound (pool reachable, minimum could be met, refill, Salem / Albany).
    const le = (u, v) => u == null || v == null || u <= v + 1e-9;
    Object.keys(d.projects).forEach((c) => { const p = d.projects[c].benchmark;
      if (!p || !p.pool || !p.scores) return;   // reported above (no benchmark)
      if (!le(p.pool.actual, p.pool.bound) || (p.minimum && !le(p.minimum.actual, p.minimum.bound)) || (p.refill && !le(p.refill.actual, p.refill.bound)) || Object.keys(p.scores).some((k) => p.scores[k] != null && p.scores[k] > 1)) { ok = false; why = y + ' ' + c + ' actual > bound'; } });
    if (!b) continue;
    ['salem', 'albany'].forEach((k) => { if (!b[k] || !le(b[k].actual, b[k].bound)) { ok = false; why = y + ' ' + k + (b[k] ? ' actual > bound' : ' missing'); } });
    if (!le(b.allInBandActual, b.allReachable) || !le(b.meanInBandActual, b.meanReachable)) { ok = false; why = y + ' basin actual > bound'; }
  }
  check(wsum === 100 && s16.class === 'insufficient' && s16.classMean === 80 && s16.vsClass === -20 && s16.rank === '2 of 2' && s16.expected != null && s17.classMean === 60 && ok,
    'scorecard context: supply class mean / rank / storage line; every year file has at least one scored day and a 0–100 composite per project and basin, the bounds and weights (sum 100) in its notes, once; actual ≤ bound for pool in band, minimum met, refill, Salem / Albany and the basin, every year and project; scores ≤ 1' + (why ? ' — ' + why : ''));
}

// ---- Basin-wide schedule: routed mainstem (js/routing.js pathKernel; engine inp.routed, opt-in) ----
{
  const RO = require('./js/routing.js'); if (!RO.getParams()) RO.setParams(JSON.parse(fs.readFileSync('data/routing/params.json', 'utf8')));
  const mh = (u) => { let m = 0, g = 0; u.forEach((v, i) => { m += v * i; g += v; }); return { g, m: m / g }; };
  const dA = mh(RO.pathKernel('DEX', '14174000')), dS = mh(RO.pathKernel('DEX', '14191000')), fA = RO.pathKernel('14170000', '14174000'), bA = RO.pathKernel('BCL', '14174000');
  check(Math.abs(dA.g - 1) < 0.05 && dA.m > 8 && dA.m < 36 && dS.m > dA.m && fA && bA === null,
    'routing pathKernel: Dexter → Albany unit response sums to ~1, mean ' + dA.m.toFixed(1) + ' h (Salem ' + dS.m.toFixed(1) + ' h, later); Fern Ridge enters at Long Tom at Monroe; Big Cliff does not reach Albany');
}

// ---- Basin-wide schedule default D: priority 'standard', Lookout Point strict (May–Sep), basin.supply ----
{
  const BT = require('./scripts/schedule-backtest.js'), FX = require('./scripts/schedule-fixture.js'), IN = require('./js/schedule-inputs.js');
  const inp = BT.fromDoc(FX.load()), got = [];
  BT.replay(inp, { windows: [[Date.UTC(2026, 6, 20, 7), Date.UTC(2026, 6, 23, 7)]], routed: true, mainstemPriority: 'standard', protectMode: 'strict', onDay: (t0, sc) => { got.push(sc.basin); } });
  const sup = [].concat.apply([], got.map((b) => b.supply)), lop = sup.filter((x) => x.code === 'LOP');
  const sched = fs.readFileSync('scripts/schedule.js', 'utf8');
  check(got.length >= 3 && got.every((b) => b.settings.routed && b.settings.priority === 'standard' && b.settings.protect === 'strict') && sup.length >= 1 && sup.every((x) => x.cfs > 0 && x.why && /Albany|Salem/.test(x.for)) && lop.length === 0 &&
    IN.MAINSTEM.DEFAULTS.mainstemPriority === 'standard' && IN.MAINSTEM.DEFAULTS.protectMode === 'strict' && /mainstemPriority: 'standard', protectMode: 'strict'/.test(sched),
    'basin-wide schedule (default: routed, priority standard, Lookout Point strict): July shortfalls at Albany supplied by other dams with a reason each (' + Array.from(new Set(sup.map((x) => x.code))).join(', ') + '), none from Lookout Point below its target; the live job and the explore defaults agree');
}

// ---- Deep-drawdown season targets (js/schedule-core.js heldPublished / drawdownHold; owner 2026-12-16) ----
{
  const C = require('./js/schedule-core.js'), EN = require('./js/schedule-engine.js'), D1 = 864e5;
  const dec20 = Date.UTC(2026, 11, 20, 20), endDec15 = Date.UTC(2026, 11, 15, 8);
  // Lookout Point: published 750 ft to 15 Dec, nothing after -> held at 750 ft (below its 825 ft rule curve).
  const pubAt = (t) => (t < endDec15 ? 750 : null), h = C.heldPublished(pubAt, dec20, 825), hMar = C.heldPublished(pubAt, Date.UTC(2027, 2, 1, 20), 825);
  // Green Peter: no published target, pool 785 ft vs a 922 ft rule curve -> held at 785 (assumed); not in April; not near the rule.
  const g = C.drawdownHold('GPR', dec20, 922, null, 785), gApr = C.drawdownHold('GPR', Date.UTC(2027, 3, 1, 20), 922, null, 785), gNear = C.drawdownHold('GPR', dec20, 922, null, 900);
  const rat = { xs: [700, 1100], ys: [0, 400000] }, t0 = Date.UTC(2026, 11, 17, 8);
  const s = EN.build({ t0, hours: 72, mode: 'limit', ramp: 100, ramps: 'flat', tier: 'mid', bounds: 'flag', gauges: { salem: { name: 'Salem', now: 30000, action: 90000 }, albany: { name: 'Albany', now: 30000, action: 90000 } },
    projects: { GPR: { name: 'Green Peter', rating: rat, consBottom: 0, pool: { v: 785, t: t0 }, Q0: 2000, inflowMean: 2000, fc: null, ruleNow: 922, ruleEnd: 922, pubEnd: null, hist: null, drawdownProgram: true } } });
  const gp = s.projects.filter((p) => p.code === 'GPR')[0];
  check(h && h.v === 750 && h.heldFrom != null && hMar === null && g && g.v === 785 && /assumed/.test(g.why) && gApr === null && gNear === null &&
    gp.target === 785 && gp.targetAssumed && /assumed/.test(gp.targetWhy) && gp.release24 >= 1500 && gp.reasons.some((r) => /assumed/.test(r)),
    'drawdown season: an ended published target keeps its last value (Lookout Point 750 ft after 15 Dec, not in March); with none in force a pool far below the rule curve is held (Green Peter 785 ft, labelled assumed) and the plan passes the inflow (' + gp.release24 + ' cfs) instead of refilling');
}

// ---- Flood storage at USACE's pace (js/schedule-engine.js EVAC / FULL, refill ahead; js/schedule-core.js storm recession) ----
{
  const C = require('./js/schedule-core.js'), EN = require('./js/schedule-engine.js'), HR = 3600e3, t0 = Date.UTC(2026, 11, 20, 8);
  // No forecast: a storm day (20,000 cfs vs a 2,000 cfs base) recedes; an ordinary day is held.
  const st = C.hourlyInflow(null, 20000, t0, 168, 2000), calm = C.hourlyInflow(null, 3000, t0, 168, 2000);
  const ser = (a, n, f) => { const t = [], v = []; for (let h = 0; h < n; h++) { t.push(a + h * HR); v.push(f(h)); } return { t, v }; };
  const base = C.inflowBase(ser(t0 - 7 * 24 * HR, 7 * 24, (h) => (h < 48 ? 1500 : 4000)), t0);
  check(st.source === 'recession' && st.series[0] < 20000 && st.series[168] < 6500 && st.series[168] > 2000 && calm.source === 'recent' && calm.series[168] === 3000 && base === 1500,
    'storm inflow without a forecast recedes toward the 7-day low (20,000 → ' + Math.round(st.series[168]) + ' cfs in a week); an ordinary day is held; base = lowest daily mean of the last 7 days');
  // Fall Creek in a storm, 780 ft (rule curve 728), 3,000 cfs in. Jasper (action 19,500 cfs) already carries 17,000 cfs:
  // the release is held to the room left under 90 % of action; with the river low (5,000 cfs) the plan releases freely.
  const rat = { xs: [680, 840], ys: [0, 160000] };
  const mk = (pool, inflow, extra) => EN.build(Object.assign({ t0, hours: 168, mode: 'limit', ramp: 1000, ramps: 'flat', tier: 'mid', bounds: 'none', gauges: {},
    projects: { FAL: Object.assign({ name: 'Fall Creek', rating: rat, consBottom: 0, pool: { v: pool, t: t0 }, Q0: 1000, inflowMean: inflow, fc: null, ruleNow: 728, ruleEnd: 728, pubEnd: null, hist: null }, extra || {}) } }, extra && extra.inp || {})).projects[0];
  const jas = (now) => ({ inp: { gauges: { jasper: { name: 'Jasper', now: now, action: 19500, fc: { t: [t0, t0 + 300 * HR], q: [now, now], issued: t0 - 3 * HR } } } } });
  const wf = (o) => Object.assign(o, { fullPool: 830 });
  const fHi = mk(780, 3000, wf(jas(17000))), fLo = mk(780, 3000, wf(jas(5000))), fFull = mk(829, 6000, wf(jas(18000)));
  const mx = (p) => Math.max.apply(null, p.profile), mx24 = (p) => Math.max.apply(null, p.profile.slice(1, 25));
  // An NWS forecast at Jasper rising to 18,500 cfs within 12 h (river 5,000 now): Fall Creek is held back ahead of the rise.
  const fcJ = { t: [t0, t0 + 12 * HR, t0 + 200 * HR], q: [5000, 18500, 18500], issued: t0 - 3 * HR };
  const fFc = mk(780, 3000, wf({ inp: { gauges: { jasper: { name: 'Jasper', now: 5000, action: 19500, fc: fcJ } } } }));
  const fOld = mk(780, 3000, wf({ inp: { gauges: { jasper: { name: 'Jasper', now: 5000, action: 19500, fc: Object.assign({}, fcJ, { issued: t0 - 48 * HR }) } } } }));
  check(fHi.flood && mx24(fHi) <= 0.9 * 19500 - 16000 + 600 && /Jasper/.test(fHi.reasons.join(' ')) && !fLo.flood && mx(fLo) > mx(fHi) && !fFull.flood,
    'flood control: Fall Creek is held to the room under Jasper’s action flow while the river is high (first day ≤ ' + Math.round(mx24(fHi)) + ' cfs), releases freely when it is low (' + Math.round(mx(fLo)) + ' cfs), and never at the cost of rising above full pool');
  check(fFc.flood && mx(fFc) < mx(fLo) && !fOld.flood, 'flood control: an NWS forecast rise at Jasper holds Fall Creek back before it arrives (' + Math.round(mx(fFc)) + ' vs ' + Math.round(mx(fLo)) + ' cfs); a forecast over 36 h old is ignored');
  // Refill season: rule curve 900 ft at the window's end but 930 ft three weeks later; the pool at 915 ft is kept, not drawn to 900.
  const rat2 = { xs: [700, 1100], ys: [0, 800000] };
  const mg = (pool, inflow, extra) => EN.build({ t0, hours: 168, mode: 'limit', ramp: 1000, ramps: 'flat', tier: 'mid', bounds: 'none', gauges: {},
    projects: { GPR: Object.assign({ name: 'Green Peter', rating: rat2, consBottom: 0, pool: { v: pool, t: t0 }, Q0: 1000, inflowMean: inflow, fc: null, ruleNow: 922, ruleEnd: 922, pubEnd: null, hist: null }, extra || {}) } }).projects[0];
  // Dam safety: 3 ft above full pool (1,010 ft) with 3,000 cfs in -> back to full pool within the day, whatever the dead band.
  const sc = mg(1013, 3000, { fullPool: 1010, ruleEnd: 1010, Q0: 3000 }), scIn = EN.build({ t0, hours: 168, mode: 'limit', ramp: 1000, ramps: 'flat', tier: 'mid', bounds: 'none', gauges: {}, prev: { GPR: 3000 }, deadband: 500,
    projects: { GPR: { name: 'Green Peter', rating: rat2, consBottom: 0, pool: { v: 1013, t: t0 }, Q0: 3000, inflowMean: 3000, fc: null, ruleNow: 1010, ruleEnd: 1010, pubEnd: null, hist: null, fullPool: 1010 } } }).projects[0];
  check(/Dam safety/.test(sc.reasons[0]) && sc.expect.E[24] <= 1010.3 && scIn.expect.E[24] <= 1010.3,
    'dam safety: a pool 3 ft above full pool is brought back within a day (' + sc.expect.E[24] + ' ft at 24 h), dead band or not');
  // Deep drawdown: Green Peter at 800 ft, published target 780 ft (rule curve 922): back to it within 48 h, not over the week.
  const ddU = mg(800, 2000, { pubEnd: 780, drawdownProgram: true, Q0: 2000 }), ddR = mg(800, 2000, { pubEnd: 780, ruleEnd: 785, Q0: 2000 });
  check(ddU.reasons.some((r) => /Deep drawdown/.test(r)) && ddU.expect.E.length > 24 && ddU.profile[24] > ddR.profile[24],
    'deep drawdown: a pool 20 ft above its published target returns within 48 h (release at 24 h ' + Math.round(ddU.profile[24]) + ' vs ' + Math.round(ddR.profile[24]) + ' cfs when it is not deep drawdown)');
  const f = mg(915, 2000, { ruleEnd: 900, ruleAhead: 930 }), fNo = mg(915, 2000, { ruleEnd: 900 });
  check(f.target === 915 && /refill/.test(f.targetWhy) && fNo.target === 900 && mx(f) < mx(fNo),
    'refill season: water above a rising rule curve is kept (target ' + f.target + ' ft instead of ' + fNo.target + ' ft; release ' + Math.round(mx(f)) + ' vs ' + Math.round(mx(fNo)) + ' cfs)');
}

// ---- NWS control-point forecasts (data/forecast/controlpoints.json -> js/schedule-inputs.js cpForecasts) ----
{
  const IN = require('./js/schedule-inputs.js');
  const doc = { ids: { salem: '14191000', mehama: '14183000' }, points: { '14191000': { id: 'salem', lid: 'SLMO3', issued: 5, t: [1, 2, 3], flow: [19800, null, 19100] }, '14183000': { lid: 'MEHO3', t: [1, 2], flow: [null, null] } } };
  const o = IN.cpForecasts(doc);
  check(o.salem && o.salem.q.join() === '19800,19100' && o.salem.issued === 5 && !o.mehama && Object.keys(IN.cpForecasts(null)).length === 0,
    'control-point forecasts: NWS flow steps by point id (null steps dropped; a point without flow skipped)');
}

// ---- Operable mode (js/schedule-engine.js operableProfile, js/operability.js) ----
{
  const EN = require('./js/schedule-engine.js'), OP = require('./js/operability.js'), t0 = Date.UTC(2026, 6, 10, 7);
  const rat = { xs: [700, 1100], ys: [0, 800000] };
  const mk = (op) => EN.build({ t0, hours: 168, mode: 'limit', ramp: 100, ramps: 'flat', tier: 'mid', bounds: 'none', gauges: {}, operable: op,
    projects: { GPR: { name: 'Green Peter', rating: rat, consBottom: 0, pool: { v: 1005, t: t0 }, Q0: 1234, inflowMean: 2600, fc: null, ruleNow: 1000, ruleEnd: 995, pubEnd: null, hist: null } } }).projects[0];
  const a = mk(true), b = mk(false);
  const starts = []; for (let h = 1; h < a.profile.length; h++) if (Math.abs(a.profile[h] - a.profile[h - 1]) > 1 && Math.abs(a.profile[h - 1] - a.profile[h - 2 < 0 ? 0 : h - 2]) <= 1) starts.push(OP.localHour(t0 + h * 3600e3));
  const sc = OP.score('GPR', a.profile.map((q, h) => t0 + h * 3600e3), a.profile, { raw: true });
  check(starts.length && starts.every((h) => OP.DECIDE_H.indexOf(h) >= 0) && sc.reversals === 0 && sc.shortHolds === 0 && sc.offStep === 0 && a.profile.every((q) => q <= OP.CAPACITY.GPR) && b.profile.length === a.profile.length,
    'operable mode: changes start only at 08:00 / 16:00, levels on the step grid, held ≥ 8 h, no reversals, within capacity (' + starts.length + ' changes in a week)');
  const IN = require('./js/schedule-inputs.js');
  check(typeof IN.gather === 'function' && /operable: env\.operable === undefined/.test(fs.readFileSync(path.join(__dirname, 'js', 'schedule-inputs.js'), 'utf8')) && /operable: true/.test(fs.readFileSync(path.join(__dirname, 'scripts', 'schedule.js'), 'utf8')),
    'operable mode is the default for the live schedule (scripts/schedule.js, the Schedule tab; Unconstrained kept for research)');
}

// ---- Decision log (scripts/schedule-decisions.js -> data/schedule/decisions.json) ----
{
  const DEC = require('./scripts/schedule-decisions.js'), EN = require('./js/schedule-engine.js'), HR = 3600e3, t0 = Date.UTC(2026, 11, 20, 8);
  const e = { inflow: { mean72: 6000 }, decision: { Q0: 2000, release72: 4000 } };
  const over = DEC.scoreEntry(e, 3000, 50), ok = DEC.scoreEntry(e, 5800, 50), under = DEC.scoreEntry({ inflow: { mean72: 2000 }, decision: { Q0: 2000, release72: 2000 } }, 4000, 50);
  const ser = { t: [], v: [] }; for (let h = 0; h < 80; h++) { ser.t.push(t0 + h * HR); ser.v.push(h < 72 ? 1000 : 9999); }
  const rat = { xs: [700, 1100], ys: [0, 800000] };
  const p = EN.build({ t0, hours: 168, mode: 'limit', ramp: 100, ramps: 'flat', tier: 'mid', bounds: 'none', gauges: {},
    projects: { GPR: { name: 'Green Peter', rating: rat, consBottom: 0, pool: { v: 950, t: t0 }, Q0: 1500, inflowMean: 2400, fc: null, ruleNow: 922, ruleEnd: 922, pubEnd: null, hist: null } } }).projects[0];
  check(over.overForecast && over.releasedForRainThatDidNotCome && over.error72 === 3000 && over.hindsightRelease72 === 1000 && over.releaseDelta72 === -3000 &&
    !ok.overForecast && !ok.releasedForRainThatDidNotCome && under.underForecast && under.hindsightRelease72 === 4000 && DEC.meanOver(ser, t0, t0 + 72 * HR) === 1000 &&
    p.inflow72 === 2400 && p.release72 > 1500,
    'decision log: assumed vs actual 72-h inflow, the release that would have ended at the planned pool with it, "released for rain that did not come" (forecast high by > max(15 %, 200 cfs) while the plan raised releases); the engine reports its 72-h inflow and release');
  // Join keys with data/fcst-log: rain.cycle = data/weather/models.json latestRun, inflow.cycle = the NWRFC issue time (ms).
  const tmp = require('path').join(require('os').tmpdir(), 'dec-check-' + process.pid + '.json'), now = Date.now();
  let models = null; try { models = JSON.parse(require('fs').readFileSync('data/weather/models.json', 'utf8')); } catch (err) { /* none */ }
  const doc = DEC.record('issue', { t0: now, projects: [{ code: 'GPR', name: 'Green Peter', t0: now, Q0: 1500, release24: 1600, release72: 1700, inflow72: 2400 }] },
    { projects: { GPR: { fc: { issued: Date.UTC(2026, 11, 22, 23, 30) }, rainInfo: { src: 'x', fetchedAt: now, next72in: 1.2 } } } }, now, null, tmp);
  try { require('fs').unlinkSync(tmp); } catch (err) { /* gone */ }
  const de = doc.entries[0];
  check(de && de.inflow.cycle === Date.parse('2026-12-22T23:30:00Z') && de.rain.cycle === (models && models.latestRun != null ? models.latestRun : null) && de.rain.next72in === 1.2,
    'decision log: each entry carries the forecast join keys (inflow.cycle = NWRFC issue time in ms, rain.cycle = weather models.json latestRun)');
}

// ---- USACE outage: the schedule carries the releases in force forward, contract-valid; no grades without actuals ----
{
  const SJ = require('./scripts/schedule.js'), SC = require('./scripts/schedule-score.js'), V = require('./js/schema.js');
  const sch = JSON.parse(fs.readFileSync(path.join(__dirname, 'api/v0/schemas/schedule.schema.json'), 'utf8'));
  const HR = 3600e3, ti = Date.UTC(2026, 11, 28, 8), t0 = ti + 24 * HR, prof = [], E = [];
  for (let h = 0; h < 120; h++) { prof.push(h < 30 ? 1300 : h === 30 ? 1400 : 1500); E.push(1449 - h * 0.01); }
  const iss = { date: '2026-12-28', schedule: { t0: ti, projects: [{ code: 'HCR', name: 'Hills Creek', pool: 1449, target: 1448, profile: prof, expect: { E, O: prof.slice(0, 25) }, changes: [] }] } };
  const err = (code, name) => ({ code, name, error: 'No elevation–storage table.' });
  const s = { t0, t1: t0 + 168 * HR, hours: 168, projects: [err('HCR', 'Hills Creek'), err('LOP', 'Lookout Point')] };
  const f = SJ.fillGaps(s, iss, { sources: { cwms: { ok: 0, failed: 66, empty: 0 } } }, '2000-01-10', '2026-12-29T07:15:00Z');
  const h = f.s.projects[0], l = f.s.projects[1], doc = { date: '2026-12-29', issuedAt: '2026-12-28T08:03:10Z', schedule: f.s };
  check(V.validate(sch, doc).length === 0 && h.stale && !h.error && h.profile.length === 96 && h.profile[0] === 1300 && h.release24 === 1500 &&
    h.changes.length === 1 && h.changes[0].from === t0 + 6 * HR && Math.abs(h.pool - E[24]) < 0.01 && h.target === 1448 && /USACE data unavailable since 2026-12-29T07:15/.test(h.staleWhy) &&
    l.stale && l.pool === null && l.target === null && l.changes.length === 0 && f.stale.join() === 'HCR,LOP' &&
    SJ.needsRebuild(doc) && !SJ.needsRebuild({ schedule: { projects: [{ code: 'HCR' }] } }) && SJ.cwmsDown({ sources: { cwms: { ok: 0 } } }) && !SJ.cwmsDown({ sources: { cwms: { ok: 5 } } }),
    'USACE outage: a dam with no plan keeps the issued releases re-timed to today (stale, with why); one with none in force keeps pool / target null, no changes; the day file stays v0-contract valid and is rebuilt by the next run');
  const g2 = { projects: { HCR: { g: 'hit' } } }, plan = { projects: [{ code: 'HCR', expect: { E: [1] } }, { code: 'LOP', expect: { E: [1] } }, { code: 'DEX', expect: { E: [1] } }] };
  check(!SC.enoughActuals(plan, g2) && SC.enoughActuals({ projects: plan.projects.slice(0, 2) }, g2) && !SC.enoughActuals({ projects: [h] }, { projects: {} }) &&
    SC.dropEmpty([{ date: 'a', src: 'live', projects: {} }, { date: 'b', src: 'live', projects: { HCR: {} } }, { date: 'c', src: 'backfill', projects: {} }]).map((d) => d.date).join() === 'b,c',
    'USACE outage: a day is graded only when at least half of its planned dams have actuals; days stored with no grade are dropped and graded again; stale dams are not graded');
  const sjs = fs.readFileSync(path.join(__dirname, 'scripts/schedule.js'), 'utf8');
  check(/\nH\.ref = require\('\.\.\/js\/ref\.js'\);/.test(sjs) && /cwmsDown\(snap\) \|\| doc\.schedule\.projects\.every\(\(p\) => p\.stale\)\) \{ console\.log\('check skipped/.test(sjs),
    'USACE outage: the schedule job reads ratings / levels / rule curves from data/ref when CWMS fails (H.ref), and skips the noon check while USACE is down');
}

// ---- Ramps: a daily limit only slows a fall (js/ramps.js profile) ----
{
  const RA = require('./js/ramps.js'), pr = RA.profile('FAL', 1700, 696, Date.UTC(2024, 10, 23, 8), 24, null, 100);
  check(pr.every((q, i) => !i || q <= pr[i - 1] + 1e-9) && Math.abs(pr[24] - 696) < 1,
    'ramps: Fall Creek 1,700 -> 696 cfs falls steadily and stays at 696 (the daily 50 % limit never lifts the release back up: ' + pr.slice(0, 8).map(Math.round).join(' ') + ')');
}

// ---- Outcome scorecard, engine vs USACE (scripts/schedule-scorecard.js -> data/schedule/scorecard-asissued.json) ----
{
  const f = path.join(__dirname, 'data', 'schedule', 'scorecard-asissued.json');
  const d = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null, w = d && d.windows['WY2015-2026'];
  const cols = (o) => o && ['usace', 'gefs', 'hindsight'].every((k) => k in o);
  check(d && w && d.windows['NWM-era 2019-2026'] && Object.keys(w.points).length === 8 && Object.keys(w.dams).length === 13 && Object.keys(d.storms).length === 5 &&
    Object.keys(w.points).every((k) => cols(w.points[k].actionDays) && cols(w.points[k].peakCfs)) && cols(w.dams.LOP.minimumMet) && w.dams.LOP.deepDrawdownDaysHeld && cols(w.dams.BCL.powerPoolDeviationFt) &&
    cols(w.basin.salemMinimumMet) && d.method && d.method.caveats.length >= 4 && Object.keys(d.perYear).length === 12,
    'scorecard: engine (as issued, hindsight) vs USACE for WY2015–2026 and 2019–26 — 8 control points, 13 dams, Salem / Albany, 5 named storms, per-year rows and method notes');
}

// ---- Stale USACE CBT feeds (js/schedule-inputs.js liveFlows): a frozen release / inflow is not taken as current ----
{
  const Hd = require('./js/data.js'); Hd.scheduleCore = require('./js/schedule-core.js'); Hd.scheduleEngine = require('./js/schedule-engine.js'); Hd.drawdown = require('./js/drawdown.js');
  const IN = require('./js/schedule-inputs.js'), HR = 3600e3, now = Date.UTC(2026, 11, 16, 20), gp = Hd.projects.find((p) => p.code === 'GPR'), fo = Hd.projects.find((p) => p.code === 'FOS');
  const ser = (a, b, f) => { const t = [], v = []; for (let x = a; x <= b; x += HR) { t.push(x); v.push(f(x)); } return { t, v }; };
  const stopped = now - 12 * HR;
  // Green Peter's CBT release / inflow stopped 12 h ago at 1,000 cfs; Foster (USGS-continued) was 1,300 before and is 1,800 now; the pool rose.
  const snap = { projects: {} };
  snap.projects[gp.id] = { out: ser(now - 48 * HR, stopped, () => 1000), inflow: ser(now - 48 * HR, stopped, () => 900), pool: ser(now - 48 * HR, now, (x) => 900 + Math.max(0, x - stopped) / HR * 0.05) };
  snap.projects[fo.id] = { out: ser(now - 48 * HR, now, (x) => (x <= stopped ? 1300 : 1800)) };
  const rating = { xs: [700, 1100], ys: [0, 400000] };
  const lf = IN.liveFlows(Hd, snap, 'GPR', now, rating);
  check(lf.stale && lf.Q0 === 1500 && /stopped 12 h ago/.test(lf.note) && lf.inflowMean > 1500 && lf.inStale,
    'stale USACE feed: Green Peter’s release 12 h frozen at 1,000 cfs is estimated from Foster now (1,800) less the 300 cfs difference before (' + lf.Q0 + ' cfs); inflow from the pool’s rise since (' + lf.inflowMean + ' cfs); noted');
  const fresh = IN.liveFlows(Hd, { projects: { [fo.id]: snap.projects[fo.id] } }, 'FOS', now, null);
  check(!fresh.stale && fresh.Q0 === 1800 && fresh.note === null, 'fresh feed: release / inflow used as they are, no note');
  // The CBT inflow is 6-hour averages: 5 h since its last value is normal (not stale); 9 h is.
  const in6 = (age) => { const sp = { projects: {} }; sp.projects[gp.id] = { out: ser(now - 48 * HR, now, () => 1000), inflow: ser(now - 48 * HR, now - age * HR, () => 900), pool: ser(now - 48 * HR, now, () => 900) }; sp.projects[fo.id] = snap.projects[fo.id]; return IN.liveFlows(Hd, sp, 'GPR', now, rating); };
  const a5 = in6(5), a9 = in6(9);
  check(!a5.stale && !a5.inStale && a5.note === null && a9.inStale && /inflow data stopped 9 h ago/.test(a9.note),
    'stale inflow: the 6-hour-average inflow is stale only after 8 h (5 h: used as is; 9 h: estimated and noted); release stays at 3 h');
}

// ---- Schedule job due (scripts/schedule-due.js: the alerts workflow starts schedule.yml when GitHub's cron is late) ----
{
  const SD = require('./scripts/schedule-due.js'), os = require('os'), path = require('path'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdue-'));
  const mon9 = Date.parse('2026-12-14T17:00:00Z'), mon13 = Date.parse('2026-12-14T21:00:00Z');   // Mon 09:00 / 13:00 PST
  const a = SD.due(mon9, dir);
  fs.writeFileSync(path.join(dir, '2026-12-14.json'), JSON.stringify({ date: '2026-12-14', check: null }));
  const b = SD.due(mon9, dir), c = SD.due(mon13, dir);
  fs.writeFileSync(path.join(dir, '2026-12-14.json'), JSON.stringify({ date: '2026-12-14', check: { at: mon13 } }));
  const d = SD.due(mon13, dir), al = fs.readFileSync('.github/workflows/alerts.yml', 'utf8');
  check(a.due && !b.due && c.due && /noon check/.test(c.why) && !d.due && /schedule-due\.js/.test(al) && /gh workflow run schedule\.yml/.test(al) && /actions: write/.test(al),
    'schedule due: no file for today -> due (issue / day file); before 12:00 written -> not; after 12:00 without its check -> due; the alerts workflow starts schedule.yml then');
}

// ---- Twice-weekly issue: issue -> day files -> mid-week revision (scripts/schedule.js, js/schedule-engine.js reissueCheck) ----
{
  const EN = require('./js/schedule-engine.js'), SJ = require('./scripts/schedule.js'), t0 = Date.UTC(2026, 9, 12, 7), rat = { xs: [0, 2000], ys: [0, 2000000] };
  const P = (name, pool, q, inflow, rule) => ({ name, rating: rat, consBottom: 0, pool: { v: pool, t: t0 }, Q0: q, inflowMean: inflow, fc: null, ruleNow: rule, ruleEnd: rule, pubEnd: null, hist: null });
  const base = (t, pool, extra) => Object.assign({ t0: t, hours: 168, mode: 'limit', ramps: 'flat', ramp: 100, tier: 'mid', bounds: 'flag', gauges: { salem: { name: 'Salem', now: 30000, action: 90000 }, albany: { name: 'Albany', now: 30000, action: 90000 } },
    projects: { FRN: P('Fern Ridge', pool, 1000, 1000, 1350) } }, extra || {});
  // Monday 2026-10-12 issue, covering to Friday 00:00 (next issue Thursday + 1 day).
  const s1 = EN.build(base(t0, 1360, { expectHours: 96 })), f1 = s1.projects[0];
  const issue = { date: '2026-10-12', nextIssue: SJ.nextIssue('2026-10-12'), schedule: s1, revised: null };
  const byDay = SJ.changesByDay(s1), nCh = Object.keys(byDay).reduce((a, d) => a + byDay[d].length, 0);
  check(issue.nextIssue === '2026-10-15' && SJ.nextIssue('2026-10-15') === '2026-10-19' && SJ.isIssueDay('2026-10-19') && !SJ.isIssueDay('2026-10-14') && f1.expect.E.length === 97 && f1.changes.length >= 1 && nCh === f1.changes.length && byDay['2026-10-12'] && byDay['2026-10-12'][0].code === 'FRN',
    'schedule issue: Mon / Thu, covering to the next issue + 1 day (expect 96 h); its ramps listed per day (changesByDay)');
  // Tuesday's file: the issued releases from 24 h on, the pool expected with them from the pool now.
  const t2 = t0 + 24 * 3600e3, q2 = SJ.issuedFrom(f1, t2, s1.t0), pool2 = f1.expect.E[24] + 0.2;
  const b2 = EN.build(base(t2, pool2, { holdProfile: { FRN: q2 } })), d2 = SJ.dayFromIssue(issue, b2), p2 = d2.projects[0];
  check(q2[0] === f1.profile[24] && p2.profile[5] === f1.profile[29] && p2.expect.E.length === 25 && Math.abs(p2.expect.E[0] - pool2) < 0.01 && d2.issue.date === '2026-10-12' && d2.issue.next === '2026-10-15' && /As issued 2026-10-12/.test(p2.reasons[0]),
    'schedule day file: the issue in force for that day (issued releases from that hour; pool expected with them from the pool now; labelled with the issue)');
  // Re-issue rule: on plan -> none; a pool well off the plan, away from target -> revise; issued release below the minimum -> revise.
  const ex = f1.expect.E[72], keep = (pool) => EN.build(base(t2, pool, { holdProfile: { FRN: q2 }, keepHours: 48 })).projects[0];
  const on = EN.reissueCheck(q2, keep(pool2), ex), off = EN.reissueCheck(q2, keep(pool2 + 6), ex), lowQ = EN.reissueCheck(q2.map(() => 10), Object.assign({}, keep(pool2), { minimum: 50 }), ex);
  // Flow band: a pool off its plan whose fresh plan keeps the release within max(200 cfs, 15 %) is watched, not revised.
  const kp = keep(pool2 + 6), same = EN.reissueCheck(kp.profile.slice(), kp, ex), sameOff = EN.reissueCheck(kp.profile.slice(), kp, ex, { flowBand: false });
  check(!same.need && /within/.test(same.watch || '') && sameOff.need,
    'schedule re-issue rule: a pool off its plan is not revised when the fresh plan keeps the release within the flow band (watch instead); minimums always revise');
  check(!on.need && off.need && /above the issued plan/.test(off.why) && lowQ.need && /below the minimum/.test(lowQ.why),
    'schedule re-issue rule: none on plan; revised when the pool would end more than max(1 ft, 2 × band) off the issued plan away from target, or below the minimum');
}

// ---- Ramping limits below the dams (js/ramps.js) ----
// Gage ratings from the real-data fixture (USGS stage–discharge, current ratings).
{
  const RA = require('./js/ramps.js'), EN = require('./js/schedule-engine.js'), FX = require('./scripts/schedule-fixture.js'), G = FX.load().gages;
  const st = (c) => RA.stage(G[RA.RULES[c].gage]), night = Date.UTC(2026, 6, 1, 9), noon = Date.UTC(2026, 6, 1, 20);
  check(Object.keys(RA.RULES).length === 13 && Object.keys(RA.RULES).every((c) => { const r = RA.RULES[c]; return r.src && (r.unrestricted ? !!r.below : r.threshold > 0 && (!r.gage || (G[r.gage] && G[r.gage].xs.length > 100 && G[r.gage].ys.every((y, i, a) => !i || y >= a[i - 1])))); }),
    'ramps: a sourced rule for each of the 13 projects; every gage-height limit has its USGS rating in the fixture');
  // The gage conversion reproduces the SEIS / 2008 BiOp cfs decrements for 0.1 ft/hr (night, Table 2-16) within 15%.
  const seis = [['BCL', 1200, 100], ['BCL', 1500, 110], ['HCR', 1000, 75], ['FOS', 900, 100], ['FOS', 1900, 150]];
  const conv = seis.map(([c, q, e]) => [c, q, e, RA.limit(c, q, 'down', night, st(c)).cfs]);
  check(conv.every(([c, q, e, v]) => Math.abs(v - e) <= 0.15 * e), 'ramps: 0.1 ft/hr at the gage below the dam ≈ the SEIS Table 2-16 decrements (' + conv.map(([c, q, e, v]) => c + ' ' + q + ': ' + Math.round(v) + ' vs ' + e).join(', ') + ' cfs/hr)');
  const bD = RA.limit('BCL', 1200, 'down', noon, st('BCL')).cfs, bN = RA.limit('BCL', 1200, 'down', night, st('BCL')).cfs, bW = RA.limit('BCL', 1200, 'down', Date.UTC(2026, 1, 10, 20), st('BCL')).cfs;
  check(bD > 1.7 * bN && Math.abs(bW - RA.limit('BCL', 1200, 'down', Date.UTC(2026, 1, 10, 9), st('BCL')).cfs) < 1 && RA.limit('BCL', 5000, 'down', noon, st('BCL')).cfs === 1000 && RA.limit('BCL', 5000, 'up', noon, st('BCL')).cfs === 1500 &&
    RA.limit('DEX', 6000, 'down', night).cfs === 2500 && RA.limit('CGR', 1000, 'down', night, st('CGR')).cfs === 150 && RA.limit('GPR', 1000, 'down', night).unrestricted && RA.limit('COT', 500, 'up', noon, st('COT')).cfs === null,
    'ramps: day 0.2 / night 0.1 ft/hr (night rate all day 1 Jan–31 Mar); above the threshold 20%/hr down and banded cfs up (Big Cliff), Dexter’s sliding scale, Cougar 150 cfs/hr at night, Green Peter unrestricted, no published up-ramp at Cottage Grove');
  const s0 = RA.sun(Date.UTC(2026, 11, 3, 20)), s1 = RA.sun(Date.UTC(2026, 5, 21, 20));
  check(Math.abs(s0.rise - Date.UTC(2026, 11, 3, 15, 30)) < 20 * 60e3 && Math.abs(s0.set - Date.UTC(2026, 11, 4, 0, 30)) < 20 * 60e3 && Math.abs(s1.rise - Date.UTC(2026, 5, 21, 12, 25)) < 20 * 60e3 && RA.isDay(noon) && !RA.isDay(night),
    'ramps: daytime = sunrise to sunset over the basin (3 Dec 07:30–16:30 PST, 21 Jun from 05:25 PDT)');
  // Owner's question: 1,000 -> 250 cfs. Within the limits it takes many hours (and the daily limits) — never one step.
  const t7 = Date.UTC(2026, 6, 1, 7), dx = st('DEX'), pd = RA.profile('DEX', 1000, 250, t7, 72, dx, 100), hrs = (p) => p.findIndex((x) => x <= 250);
  const okHourly = pd.every((q, h) => !h || pd[h - 1] - q <= RA.limit('DEX', pd[h - 1], 'down', t7 + (h - 1) * 3600e3, dx).cfs + 1e-6);
  const okDaily = pd.every((q, h) => h < 24 || dx.stage(Math.max.apply(null, pd.slice(h - 24, h))) - dx.stage(q) <= 0.5 + 1e-6);
  const pb = RA.profile('BCL', 1000, 250, t7, 72, st('BCL'), 100);
  check(okHourly && okDaily && hrs(pd) >= 24 && hrs(pb) >= 24 && RA.profile('GPR', 1000, 250, t7, 3, null, 100)[1] === 250,
    'ramps: 1,000 → 250 cfs takes ' + hrs(pd) + ' h at Dexter (0.1/0.2 ft/hr, 0.5 ft/day) and ' + hrs(pb) + ' h at Big Cliff (1 ft/day); Green Peter (peaking into Foster) in one step');
  // Engine: Detroit -> Big Cliff with the published limits: Big Cliff's first day stays within its hourly limits;
  // Detroit is planned at Big Cliff's limits; 'flat' restores one rate.
  const t0 = Date.UTC(2026, 9, 10, 7), rat = { xs: [0, 2000], ys: [0, 2000000] }, small = { xs: [1160, 1220], ys: [1650, 8550] };
  const P = (name, r, pool, q, inflow, rule, gage) => ({ name, rating: r, consBottom: 0, pool: { v: pool, t: t0 }, Q0: q, inflowMean: inflow, fc: null, ruleNow: rule, ruleEnd: rule, pubEnd: null, hist: null, gage });
  const inp = (ramps) => ({ t0, hours: 72, mode: 'limit', ramps, ramp: 100, tier: 'mid', bounds: 'flag', gauges: { salem: { name: 'Salem', now: 20000, action: 90000 }, albany: { name: 'Albany', now: 20000, action: 90000 } },
    projects: { DET: P('Detroit', rat, 1500, 3000, 1500, 1500, null), BCL: P('Big Cliff', small, 1205, 3000, 1600, 1193, G['14181500']) } });
  const sr = EN.build(inp('rules')), sf = EN.build(inp('flat')), g = (s, c) => s.projects.filter((p) => p.code === c)[0];
  const bcl = g(sr, 'BCL'), prof = bcl.profile.slice(0, 25), bs = RA.stage(G['14181500']);
  const within = prof.every((q, h) => !h || Math.abs(q - prof[h - 1]) <= RA.limit('BCL', prof[h - 1], q < prof[h - 1] ? 'down' : 'up', t0 + (h - 1) * 3600e3, bs).cfs + 1);
  check(sr.ramps === 'rules' && sf.ramps === 'flat' && within && /20%\/hr/.test(bcl.ramp.text) && prof[4] < 2000 && /Big Cliff’s limits/.test(g(sr, 'DET').ramp.text) &&
    g(sf, 'BCL').profile.slice(0, 25).every((q, h, a) => !h || Math.abs(q - a[h - 1]) <= 100.01) && /flat/.test(g(sf, 'BCL').ramp.text),
    'engine: Big Cliff’s first day within its published limits (20%/hr down from 3,000 cfs, then 0.1/0.2 ft/hr at Niagara); Detroit planned at Big Cliff’s limits; ramps “flat” = one rate');
}
// Calculator interface: HYDRO.ramps.get(code[, t]) -> { up, down, unit, src }, read by js/views/calc.js rampDefaults.
{
  const RA = require('./js/ramps.js'), fsx = require('fs'), vmx = require('vm');
  const b = RA.get('BCL'), f = RA.get('FOS'), c = RA.get('CGR'), x = RA.get('COT');
  check(b.unit === 'ft' && b.up === 0.3 && b.down === 0.1 && b.downDay === 0.2 && /^WFOP 2026 NS-3/.test(b.src) && f.unit === 'ft' && f.up === 0.25 && f.upCfs === 300 && /300 cfs\/hr ≈ 0\.25 ft\/hr/.test(f.src) &&
    c.unit === 'cfs' && c.down === 150 && c.up === 200 && x.up === null && RA.get('LOP') === null && RA.get('GPR') === null && RA.get('DET') === null && RA.get('XXX') === null,
    'ramps.get: Big Cliff 0.3 up / 0.1 down ft/hr (night; 0.2 by day) citing WFOP NS-3; Foster up 300 cfs/hr as ≈ 0.25 ft/hr; Cougar 150 cfs/hr at night; Cottage Grove no up limit; peaking dams null');
  // The Calculator's own rampDefaults picks these up (view in a sandbox, as in the calc2 tests above).
  const sb = { projects: require('./js/data.js').projects, ratings: require('./js/ratings.js'), drawdown: require('./js/drawdown.js'), minflows: require('./js/minflows.js'), ramps: RA };
  vmx.runInNewContext(fsx.readFileSync('js/views/calc.js', 'utf8'), { self: { HYDRO: sb }, Intl, Date, Math, Promise });
  const rd = sb.views.calc._rampDefaults, gageSrc = fsx.readFileSync('js/views/calc.js', 'utf8');
  const ft = rd('BCL', 'ft'), cf = rd('CGR', 'cfs'), fo = rd('FOS', 'ft'), lop = rd('LOP', 'cfs'), bclCfs = rd('BCL', 'cfs');
  const gagesMatch = Object.keys(RA.RULES).filter((k) => RA.RULES[k].gage).every((k) => gageSrc.indexOf(k + ": { site: '" + RA.RULES[k].gage + "'") >= 0);
  check(ft.up === 0.3 && ft.down === 0.1 && /NS-3/.test(ft.src) && cf.up === 200 && cf.down === 150 && fo.up === 0.25 && fo.down === 0.1 && lop.up === 100 && bclCfs.up === 100 && gagesMatch,
    'calc2: rampDefaults takes the published limits from js/ramps.js (Big Cliff ft/hr, Cougar cfs/hr, Foster ft/hr), keeps 100 cfs/hr for the peaking dams and for a unit the rule is not in; ramps.js gages = the Calculator’s RAMP_GAGE sites');
  // Messages under the ramp fields: day/night rule, unpublished up limits, peaking dams, a unit the rule is not in.
  const cot = rd('COT', 'ft'), frn = rd('FRN', 'cfs');
  check(/re-regulated by Dexter/.test(lop.src) && /re-regulated by Foster/.test(rd('GPR', 'cfs').src) && /re-regulated by Big Cliff/.test(rd('DET', 'ft').src) &&
    /down 0\.1 ft\/hr at night, 0\.2 by day/.test(ft.src) && cot.up === 0.2 && cot.down === 0.1 && /up 0\.2 ft\/hr is this site’s default, not a published limit/.test(cot.src) &&
    frn.up === 100 && /not a published limit/.test(frn.src) && /choose “Gage height”/.test(bclCfs.src),
    'calc2: ramp line names the source, the day/night rule, an up limit that is only the site default (Cottage Grove, Fern Ridge), the re-regulating dam below a peaking dam, and a rule in other units');
  const rf = sb.views.calc._rulesFor;
  check(!rf('LOP') && !rf('GPR') && !rf('DET') && rf('BCL') && rf('FRN') && /value="rules"/.test(gageSrc), 'calc2: “Published rules” ramp mode offered where the dam has its own rule');
  // The planner with the published (flow-dependent) model: Cougar below 1,200 cfs: up 200 cfs/hr, down 150 cfs/hr at night.
  const Dd = require('./js/drawdown.js'), linR = Dd.makeRating([800, 900], [0, 100000]), tq = Date.UTC(2026, 10, 10, 8);
  const pr = Dd.plan({ rating: linR, S0: 50000, St: 49200, t0: tq, tEnd: tq + 24 * 3600e3, Q0: 500, inflow: 500, ru: 1, rd: 1, dtHr: 1,
    rampModel: RA.model('CGR', null, 100), rampLabel: 'the published limits (WFOP 2025 MCK-2, night rate)' });
  const st0 = pr.schedule.map((x) => Math.round(x.O)), ups = st0.slice(1, 3).map((v, i) => v - st0[i]);
  check(pr.status === 'ok' && ups[0] === 200 && pr.rampLabel && /at the published limits \(WFOP 2025 MCK-2, night rate\)/.test(pr.plain) &&
    pr.schedule.slice(1).every((x, i) => x.O - pr.schedule[i].O <= 200 + 1e-6 && pr.schedule[i].O - x.O <= 150 + 1e-6),
    'calc2: plan with js/ramps.js model() keeps every step within Cougar’s published 200 up / 150 down cfs/hr and names the rule — ' + pr.plain);
  const html = fsx.readFileSync('index.html', 'utf8');
  check(html.indexOf('js/ramps.js') > 0 && html.indexOf('js/ramps.js') < html.indexOf('js/views/calc.js') && html.indexOf('js/ramps.js') < html.indexOf('js/schedule-engine.js'), 'script order: ramps.js before the calc view and the schedule engine');
  // What-if (calculator 3): pool level at a time for outflow × inflow combinations, no schedule.
  const W1 = Dd.whatIf({ rating: linR, S0: 50000, t0: tq, t1: tq + 24 * 3600e3, outflows: [1500, 2000, 2500], inflows: [2000], targetAt: () => 850.1 });
  const w = W1.scenarios;
  check(w.length === 3 && Math.abs(w[0].E1 - (850 + 500 * 24 * Dd.AF_PER_CFS_HR / 1000)) < 1e-9 && Math.abs(w[1].dE) < 1e-12 && Math.abs(w[2].dE + 0.99174) < 1e-4 && Math.abs(w[2].vs + 1.09174) < 1e-4,
    'whatIf: constant flows integrate exactly (±500 cfs for 24 h = ±0.99 ft on a 1,000 ac-ft/ft table); change and vs-target columns');
  check(w[0].cross && w[0].cross.dir === 'above' && Math.abs((w[0].cross.t - tq) / 3600e3 - 0.1 / (500 * Dd.AF_PER_CFS_HR / 1000)) < 0.01 && !w[1].cross && !w[2].cross,
    'whatIf: time the pool crosses the target (rises above 850.1 ft after 2.42 h at +500 cfs); none when it never does');
  const W2 = Dd.whatIf({ rating: linR, S0: 50000, t0: tq, t1: tq + 24 * 3600e3, outflows: [500, 2500], inflows: [500, 1500] });
  check(W2.scenarios.length === 4 && W2.scenarios.map((x) => x.O + '/' + x.I).join() === '500/500,2500/500,500/1500,2500/1500' && W2.scenarios[0].dE === 0 && W2.scenarios[0].g1 === null && W2.scenarios[0].vs === null,
    'whatIf: one row per outflow × inflow; no target -> no comparison');
  // Ramp at Cougar's published limits (200 cfs/hr up from 500): the 24-h release is 1,500 less the ramp's shortfall.
  const W3 = Dd.whatIf({ rating: linR, S0: 50000, t0: tq, t1: tq + 24 * 3600e3, outflows: [1500], inflows: [500], Q0: 500, rampModel: RA.model('CGR', null, 100) });
  check(W3.ramped && W3.scenarios[0].E1 > w[0].E0 - 1000 * 24 * Dd.AF_PER_CFS_HR / 1000 + 0.05 && W3.scenarios[0].E1 < 850, 'whatIf: ramping from Q0 at the published limits releases less than a step change');
  let thr = '';
  try { Dd.whatIf({ rating: linR, S0: 50000, t0: tq, t1: tq, outflows: [1], inflows: [1] }); } catch (e) { thr = e.message; }
  check(/after the start/.test(thr) && Dd.parseList('1500, 2,000 2500').join() === '1500,2000,2500' && Dd.parseList('1,500,2,000').join() === '1500,2000' && Dd.parseList('').length === 0,
    'whatIf: target time after the start; flow lists with commas, spaces and thousands separators');
  sb.interpolate = require('./js/data.js').interpolate;
  const fcI = sb.views.calc._fcInflow(1000, { t: [tq, tq + 48 * 3600e3], v: [3000, 3000] }, tq);
  check(fcI.at(tq) === 1000 && fcI.at(tq + 6 * 3600e3) === 2000 && fcI.at(tq + 24 * 3600e3) === 3000 && /→ NWRFC/.test(fcI.label) && /cardHead\('Level at a time'/.test(gageSrc) && /ready\('w', runWhatIf\)/.test(gageSrc) && /class="dd-answer"/.test(gageSrc),
    'whatIf: inflow moves to the NWRFC forecast over 12 h; level-at-a-time card with the answer line first, empty fields auto-filled');
  const RHR = 3600e3, R = sb.views.calc._recedingInflow, r = R(5000, 1000, tq, 'LOP');
  check(r && r.at(tq) === 5000 && Math.abs(r.at(tq + 168 * RHR) - (1000 + 4000 / Math.E)) < 1e-6 && r.at(tq + 2000 * RHR) < 1001 && /5,000 receding/.test(r.label) &&
    R(1900, 1000, tq, 'LOP') === null && R(5000, 1000, tq, 'DEX') === null && R(5000, 1000, tq, 'BCL') === null && R(5000, 1000, tq, 'FOS') === null && R(5000, null, tq, 'LOP') === null &&
    /id="w-rec" checked/.test(gageSrc) && /useRec = !useFc && recEl && recEl\.checked/.test(gageSrc) && /j\.p50\['in:' \+ code\]/.test(gageSrc) && /\(inflows\.length \+ rec\.length \+ 1\) \* outs\.length <= 12/.test(gageSrc),
    'whatIf: after a storm (inflow > 2 × the typical inflow, flowrange p50) an extra line with the inflow receding toward the typical value, 7-day time constant (not DEX / BCL / FOS, not with the NWRFC option, at most 12 lines)');
}

// ---- Lookout Point outflow check (js/outflowcheck.js; hidden route #/x-outflow) ----
{
  const OC = require('./js/outflowcheck.js'), HR = 3600e3, D = 864e5;
  const days = ['2026-11-01', '2026-11-02', '2026-11-03'], t0 = OC.dayStart(days[0]);
  check(t0 === Date.UTC(2026, 10, 1, 8) && OC.dayKey(t0 + 23 * HR) === '2026-11-01' && OC.dayKey(t0 + D) === '2026-11-02', 'outflow check: days are USGS daily-value days, 00:00–24:00 PST (UTC−8 all year)');
  // Synthetic mass balance. Linear ratings: Dexter 1,000 ac-ft per ft, Lookout Point 5,000 ac-ft per ft.
  // LOP releases 3,000 cfs (peaking: 4,000 for 12 h, 2,000 for 12 h); Dexter fills 0.5 ft/day (500 ac-ft = +252 cfs);
  // 100 cfs enters between the dams, so the gauge below Dexter reads 3,000 + 100 − 252 = 2,848.
  // Upstream inflow 3,500 cfs; Lookout Point stores 500 cfs. Records start a day early; the release record stops mid-day 3.
  const hourly = (f, n) => { const s = { t: [], v: [] }; for (let h = -24; h <= (n || 3 * 24); h++) { s.t.push(t0 + h * HR); s.v.push(f(h)); } return s; };
  const fill = 500 / OC.CFS_PER_ACFT_DAY, dexRate = { xs: [680, 700], ys: [0, 20000] }, lopRate = { xs: [800, 900], ys: [0, 500000] };
  const dexS = 0.5 * 1000 * OC.CFS_PER_ACFT_DAY;
  const inp = {
    reported: hourly((h) => ((h + 24) % 24 < 12 ? 4000 : 2000), 60),
    dexo: { '2026-11-01': 3100 - dexS, '2026-11-02': 3100 - dexS, '2026-11-03': 3100 - dexS },
    dex: { elev: (() => { const s = { t: [], v: [] }; for (let q = -96; q <= 4 * 96; q++) { s.t.push(t0 + q * 9e5); s.v.push(690 + 0.5 * q / 96 + (q % 2 ? 0.04 : -0.04)); } return s; })(), rating: dexRate },
    lop: { elev: hourly((h) => 850 + (fill / 5000) * h / 24, 4 * 24), rating: lopRate },
    local: () => 100, upstream: () => 3500
  };
  const rows = OC.dailyRows(days, inp);
  check(rows.length === 3 && rows.slice(0, 2).every((r) => Math.abs(r.reported - 3000) < 1e-6), 'outflow check: reported daily mean is time-weighted over the PST day (peaking 4,000/2,000 → 3,000)');
  check(rows.slice(0, 2).every((r) => Math.abs(r.dsDex - dexS) < 3 && Math.abs(r.a - 3000) < 3 && Math.abs(r.ra) < 3), 'outflow check: estimate A = DEXO + ΔS Dexter − local inflow recovers the release (15-min level jitter averaged out)');
  check(rows.slice(0, 2).every((r) => Math.abs(r.dsLop - 500) < 1 && Math.abs(r.b - 3000) < 1 && Math.abs(r.rb) < 1), 'outflow check: estimate B = upstream inflow − ΔS Lookout Point recovers the release');
  check(rows[2].reported === null && rows[2].ra === null, 'outflow check: a day without a full record gives no residual');
  // A reporting error: the reported series reads 15% high on day 2.
  const bad = Object.assign({}, inp, { reported: hourly((h) => ((h + 24) % 24 < 12 ? 4000 : 2000) * (h >= 24 && h < 48 ? 1.15 : 1), 60) });
  const br = OC.dailyRows(days, bad), th = { abs: 250, rel: 0.1 };
  check(OC.flag(br[0], th) === null && OC.flag(br[1], th) === 'high' && Math.abs(br[1].ra - 450) < 20, 'outflow check: a 15% over-report is flagged when both estimates agree; normal days are not');
  check(OC.flag({ reported: 3000, ra: 400, rb: -400 }, th) === null && OC.flag({ reported: 3000, ra: 700, rb: null }, th) === 'high?' && OC.flag({ reported: 3000, ra: 500, rb: null }, th) === null,
    'outflow check: estimates that disagree with each other do not flag; one estimate alone needs twice the threshold');
  const st = OC.stats([{ ra: 100, reported: 1000 }, { ra: -300, reported: 1000 }, { ra: 200, reported: 1000 }, { ra: null }], 'ra');
  check(st.n === 3 && st.bias === 0 && Math.abs(st.mae - 200) < 1e-9 && Math.abs(st.p90 - 280) < 1e-9 && Math.abs(st.relMae - 0.2) < 1e-9, 'outflow check: residual stats (bias, MAE, p90 of |r|, relative MAE)');
  check(OC.rate(dexRate, 690) === 10000 && OC.rate(dexRate, 701) === null && OC.windowMean({ t: [t0, t0 + 10 * HR], v: [1, 1] }, t0, t0 + D) === null, 'outflow check: rating null outside the table; no bridging of gaps over 3 h');
}
{
  const OC = require('./js/outflowcheck.js');
  // Real year (Dec 2025 – Nov 2026), daily: the flag pipeline on the residuals reported − A / − B.
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'outflowcheck', 'year-2026.json'), 'utf8'));
  const rows = fx.days.map((d, i) => ({ day: d, reported: fx.reported[i], ra: fx.reported[i] == null || fx.a[i] == null ? null : fx.reported[i] - fx.a[i], rb: fx.reported[i] == null || fx.b[i] == null ? null : fx.reported[i] - fx.b[i] }));
  const dev = OC.debias(rows), flagged = rows.filter((r, i) => OC.flag({ reported: r.reported, ra: dev[i].raDev, rb: dev[i].rbDev }, OC.THRESHOLD)).map((r) => r.day);
  const sa = OC.stats(rows, 'ra'), sb = OC.stats(rows, 'rb'), da = OC.stats(dev, 'raDev');
  check(fx.days.length === 365 && sa.n >= 350 && sa.bias < -60 && sa.bias > -120 && sa.mae < 120 && sb.n >= 350 && da.mae < 60,
    'outflow check (real year): A = DEXO + ΔS Dexter − local sits ~' + Math.round(-sa.bias) + ' cfs above the reported release (MAE ' + Math.round(sa.mae) + '), ' + Math.round(da.mae) + ' cfs about its 30-day usual offset');
  check(flagged.length === 3 && flagged.join() === '2025-12-18,2025-12-19,2026-05-06', 'outflow check (real year): 3 flagged days in 345 at 250 cfs / 10% (' + flagged.join(', ') + ')');
  // Injected one-day reporting errors on every 7th day: a 500 cfs over-report and a dropout to zero are caught.
  const caught = (f) => { let hit = 0, n = 0; for (let k = 40; k < rows.length; k += 7) { if (rows[k].reported == null) continue; const e = f(rows[k].reported), rr = rows.map((r, i) => (i === k ? { day: r.day, reported: r.reported + e, ra: r.ra == null ? null : r.ra + e, rb: r.rb == null ? null : r.rb + e } : r)), dd = OC.debias(rr); n++; if (OC.flag({ reported: rr[k].reported, ra: dd[k].raDev, rb: dd[k].rbDev }, OC.THRESHOLD)) hit++; } return hit / n; };
  const c500 = caught(() => 500), c0 = caught((q) => -q);
  check(c500 >= 0.95 && c0 === 1, 'outflow check (real year): injected +500 cfs errors caught ' + Math.round(100 * c500) + '%, a reported zero 100%');
  // Estimated release beside the reported one (js/outflowest.js on the outflow check's math).
  {
    const OE = require('./js/outflowest.js'), H1 = 3600e3, now0 = Date.UTC(2026, 11, 3, 20, 10), t0 = now0 - 31 * 864e5;
    const ser = (step, f) => { const t = [], v = []; for (let x = t0; x <= now0; x += step) { t.push(x); v.push(f(x)); } return { t, v }; };
    const base = (rep) => ({ reported: ser(H1, rep), dexo: ser(H1 / 4, () => 2000), mf: ser(H1 / 4, () => 900), hc: ser(H1 / 4, () => 900), dexElev: ser(H1 / 4, () => 690), dexRating: { xs: [600, 700], ys: [0, 100000] } });
    const steady = OE.latest(base(() => 2080), now0);
    check(steady && steady.est === 2000 && Math.abs(steady.rep - 2080) < 1e-9 && Math.abs(steady.diff - 80) < 1e-9 && Math.abs(steady.usual - 80) < 1e-9 && Math.abs(steady.dev) < 1e-9 && !steady.abnormal && steady.t1 - steady.t0 === 3 * H1 && steady.t1 % (15 * 60e3) === 0 && steady.t1 === Date.UTC(2026, 11, 3, 20, 0) && steady.n > 700 && steady.changed === null && steady.w === 1,
      'outflow est.: 3-h best estimate (DEXO + storage slope − local) every 15 min, up to the last forebay reading; same-window reported mean; usual 30-day offset; no flag at the usual offset');
    const jump = OE.latest(base((t) => (t > now0 - 14 * H1 ? 2480 : 2080)), now0);
    check(jump.abnormal && Math.abs(jump.dev - 400) < 1 && jump.lim === 250 && jump.tint === 1, 'outflow est.: a 400 cfs departure from the usual offset (> 250 cfs flag threshold), sustained over an hour, is abnormal');
    check(OE.tint(0) === 0 && OE.tint(50) === 0.0625 && OE.tint(100) === 0.25 && OE.tint(-200) === 1 && OE.tint(350) === 1 && OE.tint(null) === 0,
      'outflow est.: colour weight (|d|/200)²: quiet at the usual 0–100 cfs, full amber at 200 cfs');
    check(OE.latest({ reported: null, dexo: null, dexElev: null, dexRating: null }, now0) === null, 'outflow est.: nothing when the data is missing');
    // Dexter inflow: best DEX inflow = best LOP release + local inflow between the dams (unit runoff 1 cfs/sq mi here),
    // against USACE's DEX computed inflow (6-h trailing mean, end-stamped -> shifted 3 h).
    const withDex = (din) => Object.assign(base(() => 2080), { mf: ser(H1 / 4, () => 1432), hc: ser(H1 / 4, () => 900), dexIn: ser(H1 / 4, din) });
    const dq = OE.latest(withDex(() => 2100), now0), C0 = require('./js/outflowcheck.js').CONFIG;
    check(dq.dex && Math.abs(dq.est - (2000 - C0.areas.betweenToDexo)) < 1e-9 && Math.abs(dq.dex.local - C0.areas.betweenDams) < 1e-9 && Math.abs(dq.dex.est - (dq.est + C0.areas.betweenDams)) < 1e-9 &&
      Math.abs(dq.dex.est - dq.dex.estDex) < 1e-9 && Math.abs(dq.dex.rep - 2100) < 1e-9 && Math.abs(dq.dex.diff - (2100 - dq.dex.est)) < 1e-9 && Math.abs(dq.dex.dev) < 1e-9 && !dq.dex.abnormal && dq.dex.t1 - dq.dex.t0 === 3 * H1 && dq.dex.t1 <= dq.t1,
      'outflow est.: Dexter inflow = LOP release + local inflow between the dams, vs USACE DEX computed inflow over the same 3-h window (older: that series is a 6-h trailing mean)');
    const dj = OE.latest(withDex((t) => (t > now0 - 11 * H1 ? 2500 : 2100)), now0);
    check(dj.dex.abnormal && dj.dex.tint === 1 && !dj.abnormal && OE.latest(base(() => 2080), now0).dex === null,
      'outflow est.: Dexter inflow judged against its own usual offset (abnormal on a 400 cfs jump; the LOP pair unaffected); no Dexter pair without USACE DEX inflow');
    // A release step: Lookout Point goes 2,000 -> 3,000 cfs at T; Dexter passes 2,000 and stores the rest. USACE's hour
    // ending T + 1 h shows the step; from then the estimate is anchored to it (reported − usual offset, 0 here) and
    // blends into the post-step mass balance, so it sits at ~3,000 from T + 1 h instead of creeping up over 3 h.
    {
      const T = Math.floor((now0 - 10 * H1) / 9e5) * 9e5, R0 = { xs: [600, 700], ys: [0, 100000] };   // 1,000 ac-ft per ft
      const lev = (t) => 690 + (t > T ? (t - T) / 1000 * 1000 / 43560 / 1000 : 0);   // +1,000 cfs into storage
      const dd = { reported: ser(H1, (t) => (t - H1 / 2 > T ? 3000 : 2000)), dexo: ser(H1 / 4, () => 2000), mf: ser(H1 / 4, () => 900), hc: ser(H1 / 4, () => 900), dexElev: ser(H1 / 4, lev), dexRating: R0 };
      const L = (h) => OE.latest(dd, T + h * H1);   // the records run on past it: the window ends at T + h
      const e = [0.5, 1.25, 1.5, 2, 3, 4].map((h) => L(h)), ts = OE.steps(dd.reported)[0].ts;   // the reported hours end at :10 here
      check(e[0].est < 2700 && e[0].changed === null && e.slice(1).every((x) => Math.abs(x.est - 3000) < 40) && e.slice(1, 5).every((x) => x.changed === ts) && e[5].changed === null && !e.some((x) => x.abnormal),
        'outflow est.: after a 1,000 cfs release step the estimate jumps to the new level once USACE reports the hour (anchor), stays there as the mass balance takes over, and says "changed" until the window clears the step (est ' + e.map((x) => Math.round(x.est)).join(', ') + ')');
      check(OE.steps({ t: [0, H1, 2 * H1, 3 * H1], v: [1000, 1150, 1400, 1400] }).length === 1 && OE.steps({ t: [0, H1, 2 * H1, 3 * H1], v: [1000, 1150, 1400, 1400] })[0].ts === H1,
        'outflow est.: a step is a change of ≥ 200 cfs between consecutive reported hours (dated to the start of the new hour)');
    }
    // One stretch of real data (Oct 10 – Nov 25 2026): hourly over the last 10 days, the estimate tracks USACE's reported
    // release within ~115 cfs of the usual offset and flags only sustained departures; the newest window ends ≤ 1 h
    // before the data does (6-h blocks: up to 6 h + more).
    {
      const fx = require('./data/outflowcheck/fast-40d.json'), S = (x) => ({ t: x.t.map((m) => x.t0 + m * 60000), v: x.v });
      const dd = { dexo: S(fx.dexo), dexElev: S(fx.dexElev), reported: S(fx.reported), dexRating: fx.dexRating }, end = Date.parse('2026-11-25T08:00:00Z');
      const devs = [], flagged = [];
      for (let t = end - 10 * 864e5; t <= end; t += H1) { const x = OE.latest(dd, t); if (!x || x.dev == null) continue; devs.push(Math.abs(x.dev)); if (x.abnormal) flagged.push(new Date(x.t1).toISOString().slice(5, 13)); }
      devs.sort((p, q) => p - q);
      const mae = devs.reduce((a, x) => a + x, 0) / devs.length, last = OE.latest(dd, end);
      check(devs.length >= 230 && mae < 125 && flagged.length <= 12 && flagged.every((k) => /^11-2[0345]/.test(k)) && end - last.t1 <= 1.5 * H1 && last.unc > 150 && last.unc < 260,
        'outflow est. (real data): MAE ' + Math.round(mae) + ' cfs about the usual offset (hourly, 10 days); ' + flagged.length + ' flagged hours, all in two sustained departures; newest window ends ' + Math.round((end - last.t1) / 60e3) + ' min before the data; ± ' + Math.round(last.unc) + ' cfs');
    }
    {
      const appT = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
      check(!/6-h mean/.test(appT) && /'changed ' \+ hm\(r\.changed\) \+ ' · 3-h trend' : '3-h trend to ' \+ hm\(r\.t1\)/.test(appT) && /-h trend to ' \+ hm\(r\.t1\)/.test(appT),
        'outflow est.: tooltips say "changed hh:mm · 3-h trend" after a release step, else "3-h trend to hh:mm" (no 6-h blocks left)');
    }
    const appD = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), tipD = appD.slice(appD.indexOf('function oestDexTip'), appD.indexOf('\n  }', appD.indexOf('function oestDexTip')));
    check(/p\.code === 'DEX' && oest\.r && oest\.r\.dex/.test(appD) && (tipD.match(/\\n/g) || []).length === 1 && /cw\(C\.series\.dexIn, 'cfs'\)\.then\(null/.test(appD),
      'outflow est.: Dexter pair on the DEX row and readout only; tooltip of two lines; DEX inflow fetched with the same lazy load (optional)');
    const appE = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
    check(/p\.code === 'LOP' && oest\.r/.test(appE) && /if \(state\.snap\) \{ loadOest\(\);/.test(appE) && /30 \* 60000/.test(appE) && /<i>USACE<\/i>/.test(appE) && /<i>Est\.<\/i>/.test(appE) && /'≈' \+ fmt\(r\.est, 0\)/.test(appE),
      'outflow est.: Lookout Point only; loaded lazily every 30 min without blocking the board; USACE over Est. in the same cell');
  }
  // Unlinked route: exact hash only; no link, menu entry or public mention.
  const rt = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const pub = ['README.md', 'js/views/sources.js', 'js/views/docs.js'].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
  // Owner decision (2026-12-03): the Lookout Point outflow readout links to the check; that is the only link.
  const appO = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  check((appO.match(/#\/x-outflow/g) || []).length === 1 && /<a href="#\/x-outflow">Outflow check ▸<\/a>/.test(appO), 'outflow check: linked once, from the Lookout Point outflow readout (estimate tooltip) only');
  check(/var HIDDEN = \{ '#\/x-outflow': 'x-outflow' \}/.test(rt) && /HIDDEN\.hasOwnProperty\(location\.hash\)/.test(rt) && !/x-outflow/.test(rt.split('var HIDDEN')[0]),
    'outflow check: router renders #/x-outflow only for that exact hash and keeps it out of ROUTES');
  check(!/x-outflow|outflow check/i.test(idx.replace(/<script src="js\/(views\/)?outflowcheck\.js\?v=[0-9a-f]+"><\/script>/g, '')) && !/x-outflow|outflowcheck|outflow check/i.test(pub),
    'outflow check: no link, nav tab, section or text in index.html, README, Sources or Docs (only its two script tags)');
  const vw = fs.readFileSync(path.join(__dirname, 'js', 'views', 'outflowcheck.js'), 'utf8');
  check(/unlisted, not secret/.test(vw) && /data-view', 'x-outflow'/.test(vw), 'outflow check: the page creates its own section and says “unlisted, not secret”');
}
{
  // Sub-daily: Lookout Point peaks 4,000 cfs 06–18 h and 1,000 otherwise; Dexter passes a steady 2,500 and absorbs the swing.
  const OC = require('./js/outflowcheck.js'), HR = 3600e3, Q = 15 * 60e3, t0 = OC.dayStart('2026-11-10');
  const rel = (t) => { const h = ((t - t0) / HR) % 24; return h >= 6 && h < 18 ? 4000 : 1000; };
  const rating = { xs: [680, 700], ys: [0, 20000] };   // 1,000 ac-ft per ft
  const elev = { t: [], v: [] }, dexo = { t: [], v: [] }, rep = { t: [], v: [] };
  let S = 10000;
  for (let t = t0 - 6 * HR; t <= t0 + 54 * HR; t += Q) { elev.t.push(t); elev.v.push(680 + S / 1000 + ((t / Q) % 2 ? 0.005 : -0.005)); dexo.t.push(t); dexo.v.push(2500); S += (rel(t) - 2500) * (Q / 1000) / 43560; }
  for (let t = t0 - 6 * HR + HR; t <= t0 + 54 * HR; t += HR) { rep.t.push(t); rep.v.push(rel(t - HR)); }   // hour-ending stamps, as CWMS
  const hrs = OC.hourly({ dexoIv: dexo, dexElev: elev, dexRating: rating, dv: {}, reported: rep }, t0, t0 + 48 * HR);
  const err = hrs.filter((x) => x.best != null && x.reported != null).map((x) => Math.abs(x.best - x.reported));
  check(hrs.length === 48 && err.length >= 46 && err.reduce((s, x) => s + x, 0) / err.length < 120 && Math.abs(hrs[8].best - 4000) < 200 && Math.abs(hrs[20].best - 1000) < 200,
    'outflow check: hourly reconstruction (15-min DEXO + Dexter level) recovers the Lookout Point peaking pattern (MAE ' + Math.round(err.reduce((s, x) => s + x, 0) / err.length) + ' cfs with ±0.005 ft level jitter)');
  const r6 = OC.reconstruct({ dexo, dexElev: elev, dexRating: rating }, t0, t0 + 48 * HR, 6 * HR, 0, HR);
  check(r6.length === 8 && r6.every((x, i) => Math.abs(x.lopOut - (i % 4 === 1 || i % 4 === 2 ? 4000 : 1000)) < 160), 'outflow check: 6-hour reconstruction matches the 6-hour release blocks within 160 cfs (±1 h level smoothing across a sharp step)');
  check(OC.CONFIG.areas.betweenDams === 9 && OC.CONFIG.areas.betweenToDexo === 10 && OC.CONFIG.dexInShift === -3 * HR && OC.CONFIG.series.dexIn === 'DEX.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV',
    'outflow check: 9 sq mi between the dams (10 to the DEXO gauge); USACE DEX inflow (6-h trailing mean) centred by −3 h');
}

// ---- Schedule accuracy: bands, noon check, outcome grades (js/schedule-score.js, scripts/schedule-score.js) ----
{
  const SS = require('./js/schedule-score.js'), EN = require('./js/schedule-engine.js'), D = require('./js/drawdown.js');
  // Bands: flow max(200, 15%); pool max(0.5 ft, one day of the flow band over the area), at most 2 ft; power pools.
  const bBlu = SS.bands('BLU', { area: 400, release: 213 }), bBig = SS.bands('DET', { area: 2561, release: 1317 }), bFlood = SS.bands('FOS', { area: 913, release: 15000 }), bDex = SS.bands('DEX', { release: 1500 });
  check(SS.flowBand(500) === 200 && SS.flowBand(4000) === 600 && Math.abs(bBlu.pool - 0.99) < 0.01 && bBig.pool === 0.5 && bFlood.pool === 2 && bFlood.flow === 2250 && bDex.kind === 'power' && bDex.power[0] === 690 && SS.bands('BCL', {}).power[1] === 1206,
    'scores: flow band max(200 cfs, 15%); pool band max(0.5 ft, a day of the flow band over the area) capped at 2 ft (Blue River ≈ 1 ft, Detroit 0.5 ft); Dexter / Big Cliff on their power pool');
  // Grades: within the band hit, twice it close, beyond miss; ended closer to the target than planned = on plan;
  // a release disagreement alone is never a miss; power pool.
  const e = { code: 'CGR', band: { flow: 200, pool: 0.7, kind: 'pool' }, expectE: 1531.35, target: 1520, sugMean: 1108 };
  const gMiss = SS.grade(e, { pool: 1534.02, outMean: 365 }), gClose = SS.grade(e, { pool: 1532.5, outMean: 1100 }), gHit = SS.grade(e, { pool: 1531.8, outMean: 400 }), gBetter = SS.grade(e, { pool: 1529.0, outMean: 3000 });
  const gPow = SS.grade({ code: 'BCL', band: SS.bands('BCL', {}), expectE: 1190 }, { pool: 1206.6 }), gPowMiss = SS.grade({ code: 'BCL', band: SS.bands('BCL', {}), expectE: 1190 }, { pool: 1208 });
  check(gMiss.g === 'miss' && gClose.g === 'close' && gHit.g === 'hit' && gHit.agree === false && gBetter.g === 'hit' && gBetter.dev === 0 && gPow.g === 'close' && gPowMiss.g === 'miss' && SS.grade(e, { pool: 1531.4, outMean: 1150, poolT1: 1520.4 }).tg === 'hit',
    'scores: Cougar 8 Apr 2026 (expected 1531.35, actual 1534.02, band 0.7) is a miss; within the band a hit even with releases 700 cfs apart; ending closer to the target than planned is on plan; Big Cliff graded on its power pool; target date graded apart');
  const pt = SS.gradePoint({ projected: 6000, minimum: 6500 }, 6800);
  check(pt.met === true && pt.predMet === false && pt.right === false && pt.err === -12 && SS.gradePoint({ projected: 9000 }, null) === null, 'scores: river point — minimum met, our projection’s call right or wrong, % error');
  const days = [{ date: '2026-01-01', projects: { HCR: { g: 'hit', err: 0.1, agree: true, model: 0.05 } } }, { date: '2026-01-02', projects: { HCR: { g: 'miss', err: -1.2, agree: false, model: 0.2, tg: 'hit' } } }, { date: '2026-01-03', projects: { HCR: { g: 'close', err: 0.6, agree: true } } }];
  const sm = SS.summarize(days, 2);
  check(sm.days === 2 && sm.from === '2026-01-02' && sm.projects.HCR.n === 2 && sm.projects.HCR.miss === 0.5 && sm.projects.HCR.close === 0.5 && sm.projects.HCR.agree === 0.5 && sm.projects.HCR.thit === 1, 'scores: rolling summary over the last n days (shares, median errors, target-date hits)');
  // Engine: the issued schedule carries its band, inflow and local inflow; the noon check judges the pool band only.
  const t0 = Date.UTC(2026, 9, 10, 7), rat = { xs: [700, 800], ys: [0, 100000] };
  const inp = { t0, hours: 72, mode: 'limit', ramp: 100, ramps: 'flat', tier: 'mid', bounds: 'flag', gauges: {},
    projects: { FRN: { name: 'Fern Ridge', rating: rat, pool: { v: 745, t: t0 }, Q0: 800, inflowMean: 300, fc: null, ruleNow: 740, ruleEnd: 744, pubEnd: null, hist: null } } };
  const s = EN.build(inp), fr = s.projects[0];
  const ck = EN.check(s, { FRN: { pool: { v: fr.expect.E[12] + 0.4 }, Q0: fr.expect.O[12] + 500 } }, t0 + 12 * 3600e3), ck2 = EN.check(s, { FRN: { pool: { v: fr.expect.E[12] + 0.8 }, Q0: fr.expect.O[12] } }, t0 + 12 * 3600e3);
  check(fr.band && fr.band.pool === 0.5 && fr.band.flow === 200 && fr.expect.I.length === 25 && ck.projects[0].onTrack && !ck2.projects[0].onTrack,
    'schedule check: on track when the pool is inside its band (0.4 ft off with outflow 500 cfs off is on track; 0.8 ft off is not)');
  const inpH = JSON.parse(JSON.stringify(inp)); inpH.hold = { FRN: fr.expect.O[12] };
  const keep = EN.build(inpH).projects[0];
  const mk = (holdE, Efinal, nr) => EN.decide({ projects: [{ code: 'FRN', onTrack: false, expectQ: 1000, target: 744, band: { flow: 200, pool: 0.5, kind: 'pool' } }] }, { FRN: { release24: nr, Efinal, holdE } }).projects[0];
  check(keep.holdE != null && Math.abs(keep.holdE - keep.Efinal) < 2 && mk(744.3, 744.0, 1600).action === 'hold' && mk(746, 744.1, 1600).action === 'change' && mk(746, 744.1, 1150).action === 'hold' && mk(746, 746.2, 1600).action === 'hold',
    'schedule decide: change only when keeping the issued release misses the target by more than the band and the re-plan does better; within the flow band of the re-plan: hold (dead band)');
  // Grading an issued schedule with actuals: model skill uses the actual releases with the schedule's own inflow.
  const SC = require('./scripts/schedule-score.js'), rt = D.makeRating(rat.xs, rat.ys), DAY = 864e5;
  const flatOut = (q) => () => Array(24).fill(q);
  const sugMean = fr.profile.slice(0, 24).reduce((a, b) => a + b, 0) / 24;
  const A = { pool: (c, t) => (t === t0 ? 745 : t === t0 + DAY ? fr.expect.E[24] + 0.2 : null), outMean: () => sugMean + 150, outHourly: flatOut(fr.expect.O[0]), rt: () => rt, point: () => null };
  const gs = SC.gradeSchedule(s, A, t0 + 2 * DAY), gf = gs.projects.FRN;
  const predE = rt.elev(rt.stor(745) + fr.expect.I.slice(0, 24).reduce((a, b) => a + b, 0) * 3600 / 43560 - 24 * fr.expect.O[0] * 3600 / 43560);
  check(gs.date === '2026-10-10' && gf.g === 'hit' && gf.b === 0.5 && gf.bf === 200 && Math.abs(gf.model - (predE - (fr.expect.E[24] + 0.2))) < 0.011 && gf.agree === true && gf.dq === -150,
    'scores: an issued schedule graded from actuals (outcome, flow agreement, model skill from the actual releases and the planned inflow)');
  // A schedule issued late in the day (the job ran in the afternoon) is still graded under its issue day, once.
  const late = SC.gradeSchedule(Object.assign({}, s, { t0: s.t0 + 13 * 3600e3 }), A, t0 + 2 * DAY);
  const pd = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(t)), scd = JSON.parse(fs.readFileSync('data/schedule/scores.json', 'utf8')).days;
  check(late.date === '2026-10-10' && scd.every((d) => d.t0 == null || d.date === pd(d.t0)) && new Set(scd.map((d) => d.date)).size === scd.length,
    'scores: graded under the issue day (a 13:00 issue stays on its day; one grade per day in scores.json)');
  // The backfilled history (data/schedule/scores.json) and the browser loader.
  const doc = JSON.parse(fs.readFileSync('data/schedule/scores.json', 'utf8')), last = doc.days[doc.days.length - 1];
  const html = fs.readFileSync('index.html', 'utf8');
  check(doc.days.length >= 360 && doc.days.every((d, i, a) => !i || d.date > a[i - 1].date) && doc.summary.d30.projects.DET && doc.summary.d365.days >= 360 && last.projects.HCR && /hit|close|miss/.test(last.projects.HCR.g) && doc.days.some((d) => d.points && d.points.salem) &&
    typeof SS.load === 'function' && html.indexOf('js/schedule-score.js') > 0 && html.indexOf('js/schedule-score.js') < html.indexOf('js/schedule-engine.js'),
    'scores: a year of backfilled grades (sorted, rolling 7/30/365-day summaries, Salem/Albany) in data/schedule/scores.json; HYDRO.scheduleScores.load() loaded before the engine');
}

// ---- Targets: level version in force, power pools, Cougar's WFOP refill, feasible target-date grade, water year ----
{
  const C = require('./js/schedule-core.js'), WY = require('./js/wateryear.js'), SS = require('./js/schedule-score.js');
  const BT = require('./scripts/schedule-backtest.js'), FX = require('./scripts/schedule-fixture.js'), inp = BT.fromDoc(FX.load());
  // 1. The published target in force on each date: Detroit's 1,425 ft fall target took effect 1 Aug 2026 (not Dec 2025).
  const det = inp.data.DET.pub, hcr = inp.data.HCR.pub;
  check(det.at(Date.UTC(2025, 11, 10)) === null && det.at(Date.UTC(2026, 10, 20)) === 1425 && hcr.at(Date.UTC(2026, 3, 15)) === 1511,
    'targets: the location-level version in force on each date (Detroit 1,425 ft only from its 2026-08-01 version; Hills Creek IRRM 1,511 ft in April)');
  // 4. Dexter / Big Cliff: their power pool; 3. Cougar 1 Apr – 30 Sep: at least 1,571 ft (WFOP), up to the rule curve.
  const jul = Date.UTC(2026, 6, 1, 20), mar = Date.UTC(2026, 2, 1, 20);
  const gd = C.governing('DEX', jul, 690.31, null, 'limit', 692.4), gb = C.governing('BCL', jul, 1193, 1193, 'limit', 1210);
  const cHi = C.governing('CGR', jul, 1690, null, 'limit', 1576), cLo = C.governing('CGR', jul, 1690, null, 'limit', 1550), cMar = C.governing('CGR', mar, 1600, 1520, 'limit', 1540);
  check(gd.v === 692.4 && gd.band[1] === 695 && gb.v === 1206 && C.missFrom(gb, 1210) === 4 && C.missFrom(gd, 692) === 0 &&
    cHi.v === 1576 && cLo.v === 1571 && /WFOP/.test(cHi.why) && C.missFrom(cLo, 1550) === 21 && cMar.v === 1520 && C.governing('CGR', jul, 1690, null, 'rule', 1576).v === 1690,
    'targets: Dexter / Big Cliff hold inside their power pool; Cougar Apr–Sep refills to at least 1,571 ft (WFOP temperature tower) and holds above it; March and rule-curve mode unchanged');
  // 6. Conservation-season designation (SEIS App. A Table 2-12) and the 2026 season from the recorded pools.
  const st = (af) => () => af;
  const sDec = WY.season(Date.UTC(2026, 11, 3, 20), st(1e6)), sApr = WY.season(Date.UTC(2026, 3, 15, 20), st(800000), () => 0.65), sJun = WY.season(Date.UTC(2026, 5, 15, 20), st(1.3e6));
  check(WY.designate(850000) === 'deficit' && WY.designate(1.0e6) === 'insufficient' && WY.designate(1.3e6) === 'adequate' && WY.designate(1.5e6) === 'abundant' && WY.tier('insufficient') === 'low' && WY.tier('abundant') === 'high' &&
    sDec.status === 'none' && sApr.status === 'provisional' && sApr.designation === 'adequate' && sJun.status === 'final' && sJun.designation === 'adequate' &&
    Math.abs(Object.keys(WY.RULE_RANGE).reduce((s, c) => s + WY.capacity(c, require('./js/drawdown.js').makeRating(inp.data[c].rating.xs, inp.data[c].rating.ys)), 0) - 1.6e6) < 20000,
    'water year: SEIS Table 2-12 thresholds (0.90 / 1.20 / 1.48 MAF), none Nov–Mar, provisional 1 Apr – 19 May (projected), final from the 10–20 May mean; 11 reservoirs hold 1.60 MAF (authorized 1.59)');
  const sc = JSON.parse(fs.readFileSync('data/schedule/scores.json', 'utf8')), y26 = sc.waterYear.years['2026'];
  const julDay = sc.days.filter((d) => d.date === '2026-07-15')[0], decDay = sc.days.filter((d) => d.date === '2025-12-15')[0];
  check(y26.designation === 'insufficient' && y26.status === 'final' && julDay.wy.d === 'insufficient' && decDay.wy === null && /Table 2-12/.test(sc.waterYear.src),
    'water year: 2026 graded as an insufficient season (mid-May system storage ≈ 1.07 MAF), shown with each day’s grades in scores.json');
  // Past years (scripts/wateryear-backfill.js -> data/schedule/wateryear.json): same rule on CWMS mid-May pools since 1975.
  {
    const wy = JSON.parse(fs.readFileSync('data/schedule/wateryear.json', 'utf8')).years, ys = Object.keys(wy), WYB = require('./scripts/wateryear-backfill.js');
    const tiny = WYB.backfill([{ y: 2099, HCR: { v: [1541] }, LOP: { v: [926] }, FAL: { v: [830] }, COT: { v: [790] }, DOR: { v: [832] }, CGR: { v: [1690] }, BLU: { v: [1350] }, FRN: { v: [373.5] }, GPR: { v: [1010] }, FOS: { v: [637] }, DET: { v: [1563.5] } }], WYB.ratings());
    check(ys[0] === '1975' && ys[ys.length - 1] === '2026' && ys.length === 52 && ys.every((y) => WY.designate(wy[y].af) === wy[y].designation && wy[y].n >= 10) &&
      wy['2015'].designation === 'deficit' && wy['2001'].designation === 'deficit' && wy['2021'].designation === 'insufficient' && wy['2026'].designation === y26.designation && Math.abs(wy['2026'].af - 1.07e6) < 0.02e6 &&
      tiny['2099'].designation === 'abundant' && Math.abs(tiny['2099'].af - 1.6e6) < 0.02e6,
      'water year backfill: 1975–2026 designations from CWMS mid-May pools (2001 and 2015 deficit, 2021 insufficient, 2026 = the scored season); full pools → abundant');
  }
  // 2. Target date: graded against the feasible target (a fill no higher than reachable at minimum releases); the rule
  //    curve kept as the ceiling.
  const e = { code: 'HCR', band: { flow: 200, pool: 0.5, kind: 'pool' }, expectE: 1470, target: 1511, feasT: 1480.2, ceil: 1541, sugMean: 600 };
  const g = SS.grade(e, { pool: 1470.1, outMean: 620, poolT1: 1480.5 });
  check(g.tg === 'hit' && g.tf === 1480.2 && g.tc === 'miss' && Math.abs(g.tcdev + 60.5) < 0.01 && sc.summary.d365.projects.FRN.thit > 0.7 && sc.summary.d365.projects.FRN.chit < 0.4 && sc.days.some((d) => d.projects.HCR && d.projects.HCR.tf != null),
    'scores: target date vs the feasible target (hit), rule curve reported as the ceiling (miss, −60.5 ft); Fern Ridge 84% feasible vs 22% ceiling over the year');
  check(/tier: 'auto'/.test(fs.readFileSync('scripts/schedule.js', 'utf8')) && /env\.tier !== 'auto'/.test(fs.readFileSync('js/schedule-inputs.js', 'utf8')) && fs.readFileSync('index.html', 'utf8').indexOf('js/wateryear.js') < fs.readFileSync('index.html', 'utf8').indexOf('js/schedule-inputs.js'),
    'water year: the daily job and the Schedule tab take the mainstem tier from the season designation (tier auto); wateryear.js loads before the inputs');
}

// ---- Board water temperature column and the temperature target band (js/app.js, js/layers.js) ----
{
  const appSrc = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), dataSrc = fs.readFileSync(path.join(__dirname, 'js', 'data.js'), 'utf8');
  // The cell functions (js/app.js), run with a stub tempTargets (get -> { kind, lo, hi, metric, table } °C or null; status -> { sevenDadm, dailyMean }).
  const body = appSrc.slice(appSrc.indexOf('  // ---- Water temperature against its target'), appSrc.indexOf('  function netLimit()'));
  const bt = appSrc.match(/  function bandText\(lo, hi\) \{[^\n]*\n/)[0];
  const mk = (TT, done) => {
    const Hs = { tempTargets: TT, cToF: (c) => c * 9 / 5 + 32, projects: [{ code: 'DEX', name: 'Dexter' }], latest: (s) => (s.t.length ? { t: s.t[s.t.length - 1], v: s.v[s.v.length - 1] } : null) };
    return new Function('H', 'fmt', 'esc', 'stamp', 'isStale', 'state', 'L', bt + 'function cell(v, cls, title) { return \'<span class="ws-v mono\' + (cls ? \' \' + cls : \'\') + \'" title="\' + title + \'">\' + v + \'</span>\'; }\n' + body +
      '\nttLoad.done = ' + !!done + ';\nreturn { tempRedSeason: tempRedSeason, tempCell: tempCell, tempDelta: tempDelta, tempTint: tempTint, tempVia: tempVia, bandText: bandText };')(
      Hs, (v, d) => (v == null ? '—' : v.toFixed(d)), (x) => x, () => 'stamp', () => false, {}, null);
  };
  const now = Date.now(), ser = (c) => ({ t: [now - 7200e3, now - 3600e3], v: [c - 0.5, c] });
  const TGS = { DEX: { kind: 'tmdl', lo: null, hi: 13.9, metric: '7DADM' }, CGR: { kind: 'agency', lo: 10, hi: 12, metric: 'daily mean', table: 'SF McKenzie column; 2025 WFOP Table MCK-4' } };
  const TTs = { DAMS: { DEX: {}, CGR: {}, LOP: { via: 'DEX' }, FRN: {} }, get: (c) => TGS[c] || null, status: () => ({ sevenDadm: 15.9, dailyMean: 15.5 }) };
  const A = mk(TTs, true), parse = (h) => ({ cls: (h.match(/class="ws-v mono ?([^"]*)"/) || [])[1] || '', tt: +((h.match(/--tt:([\d.]+)/) || [])[1] || 0), v: h.replace(/<[^>]+>/g, ''), title: (h.match(/title="([^"]*)"/) || [])[1] || '' });
  const dIn = parse(A.tempCell('DEX', ser(13), 'USGS 14150000 DEXO')), d4 = parse(A.tempCell('DEX', ser(17.9), '')), cIn = parse(A.tempCell('CGR', ser(11), '')), c1 = parse(A.tempCell('CGR', ser(13), '')), c5 = parse(A.tempCell('CGR', ser(15), '')), c25 = parse(A.tempCell('CGR', ser(14.5), '')), cold = parse(A.tempCell('CGR', ser(8.5), ''));
  check(dIn.cls === '' && dIn.tt === 0 && d4.cls === '' && d4.tt === 0 && cIn.cls === '' && cIn.tt === 0 && c1.cls === 'tp-warm' && Math.abs(c1.tt - 0.11) < 0.006 && c5.cls === (A.tempRedSeason(now) ? 'tp-crit' : 'tp-warm') && c5.tt === 1 && c25.cls === c5.cls && cold.cls === 'tp-cold' && Math.abs(cold.tt - 0.25) < 0.006,
    'board temp: shaded by degrees off target, (|Δ|/3)² — inside plain, 1 °C over barely amber (0.11), > 2 °C over an agency band red, 1.5 °C under it blue (0.25); a 2006 TMDL target (superseded) is not shown or judged');
  check(A.tempRedSeason(Date.UTC(2026, 7, 10, 20)) && A.tempRedSeason(Date.UTC(2026, 3, 1, 20)) && A.tempRedSeason(Date.UTC(2026, 9, 31, 20)) && !A.tempRedSeason(Date.UTC(2026, 11, 3, 20)) && !A.tempRedSeason(Date.UTC(2026, 2, 31, 20)),
    'board temp: red only Apr–Oct (Pacific); in winter an agency band exceeded by > 2 °C stays amber (Cougar winter floor 5 °C)');
  check(A.tempDelta(TGS.DEX, 5) === 0 && A.tempDelta(TGS.CGR, 9) === -1 && A.tempDelta(null, 9) === null && A.tempTint(3) === 1 && A.tempTint(-1.5) === 0.25 && A.tempTint(null) === 0,
    'board temp: Δ = live reading outside the band (TMDL: hi only), tint min(1, (|Δ|/3)²)');
  check(dIn.v === '55.4' && dIn.title === 'Now 55.4 °F · no target today' && /^Now 51\.8 °F · within target 10\.0–12\.0 °C\n7-day avg max 60\.6 °F · daily mean 59\.9 °F$/.test(cIn.title) &&
    /^Now 47\.3 °F · 1\.5 °C below target 10\.0–12\.0 °C$/m.test(cold.title) && cIn.title.split('\n').every((l) => l.length <= 50),
    'board temp: short two-line tooltip "Now … · Δ above/below target" / "7-day avg max · daily mean" (no sources) — ' + JSON.stringify([dIn.title, cIn.title, cold.title]));
  const frn = parse(A.tempCell('FRN', ser(15), '')), riv = parse(A.tempCell('middle-fork-jasper', ser(15), 'USGS 14152000')), lop = parse(A.tempCell('LOP', ser(15), 'USGS 14150000', A.tempVia({ code: 'LOP' }))), emp = parse(A.tempCell('DEX', null, 'USGS 1'));
  const ld = parse(mk(TTs, false).tempCell('FRN', ser(15), ''));
  check(frn.cls === '' && /· no target today$/.test(frn.title) && riv.cls === '' && riv.v === '59.0' && /· no target$/.test(riv.title) && lop.v === '—' && lop.title === 'Same gauge as Dexter: see that row' && emp.v === '—' && emp.title === 'No water temperature reported' && /target loading/.test(ld.title),
    'board temp: plain with no target (dams out of season, river gauges); Lookout Point / Detroit point to the Dexter / Big Cliff row; — without data; "loading" until the levels arrive');
  // Wiring: gauge temperature stored, column after gage / stage and before rain in both row kinds, header, grid, colours.
  check(/gageTempC = \(parsed\[p\.tempGage\.site\] \|\| \{\}\)\.tempC/.test(dataSrc) && /'gageTempC', 'lake'\]/.test(appSrc) &&
    /belowCell\(p\) \+ tempCell\(p\.code, d && d\.gageTempC/.test(appSrc) && /tempCell\(s\.id, d && d\.tempC, 'USGS ' \+ s\.site\) \+ wxCells\(gaugeWx\(s\)\)/.test(appSrc),
    'board temp: below-dam gauge temperature stored (gageTempC); cell after gage ft (reservoirs) and stage (rivers), before rain');
  check((idx.match(/>Temp °F<\/span>/g) || []).length === 2 && /Gage ft<\/span>\s*<span class="ws-hc"[^>]*>Temp °F/.test(idx) && /\.ws-v\.tp-warm \{ color: color-mix\(in srgb, var\(--amber\) calc\(var\(--tt, 0\) \* 100%\), var\(--text-2\)\); \}/.test(css) &&
    /\.ws-v\.tp-cold \{ color: color-mix\(in srgb, var\(--cold\)/.test(css) && /--cold: #/.test(css) && !/\.ws-v\.tp-[a-z]+ \{[^}]*(background|font-weight)/.test(css) && idx.indexOf('js/temptargets.js') > 0 && idx.indexOf('js/temptargets.js') < idx.indexOf('js/app.js'),
    'board temp: "Temp °F" header in both groups (after Gage ft); text colour only (amber / --cold gradient, no bold or background); temptargets.js loaded before app.js');
  const lastRule = (sel) => { const m = css.match(new RegExp('\\n' + sel.replace(/\./g, '\\.') + '[^{]*\\{ grid-template-columns: ([^;]+);', 'g')); return m ? m[m.length - 1].replace(/^[^:]+: /, '').replace(/;$/, '') : ''; };
  const cols = (t) => t.replace(/minmax\([^)]*\)/g, 'M').trim().split(/\s+/).length;
  check(cols(lastRule('.ws-row-res, .ws-hrow.ws-row-res')) === 13 && cols(lastRule('.ws-row-riv, .ws-hrow.ws-row-riv')) === 10,
    'board temp: grids have one more column (reservoir 13 with TDG %, river 10 with the forecast peak) — ' + cols(lastRule('.ws-row-res, .ws-hrow.ws-row-res')) + '/' + cols(lastRule('.ws-row-riv, .ws-hrow.ws-row-riv')));
  // One fact, not two: no separate ODEQ line in the river details; the trend draws the band instead of the ODEQ line.
  check(!/ODEQ 2006 TMDL temperature target for DEX\/LOP today/.test(appSrc) && /L\.tempBand\(e\.id, start, end\)/.test(appSrc) && /st-tband/.test(appSrc) && /\.st-tband \{/.test(css),
    'temp target: DEX/LOP ODEQ text line removed; main chart and strips draw the target band');
  // layers.tempBand: daily steps from temptargets.get, °C -> °F, equal days merged, null without a target.
  const L = require('./js/layers.js'), Hd = require('./js/data.js'), keep = Hd.tempTargets, day = 864e5;
  const t0 = Date.parse('2026-07-01T08:00:00Z'), t1 = t0 + 4 * day;   // PST midnight (days are PST)
  Hd.tempTargets = { get: (c, t) => (c !== 'DEX' ? null : t < t0 + 2 * day ? { kind: 'agency', lo: 10, hi: 13, src: 'S' } : { kind: 'tmdl', lo: 9, hi: 16, metric: '7DADM', src: 'S' }) };
  const b = L.tempBand('DEX', t0, t1), bn = L.tempBand('FRN', t0, t1);
  Hd.tempTargets = keep;
  const bn2 = L.tempBand('DEX', t0, t1);
  check(b && b.segs.length === 1 && b.segs[0].t0 === t0 && b.segs[0].t1 === t0 + 2 * day && Math.abs(b.segs[0].lo - 50) < 1e-9 && Math.abs(b.segs[0].hi - 55.4) < 1e-9 && bn === null && (keep ? true : bn2 === null),
    'temp target: layers.tempBand gives daily °F steps of the agency band (runs merged); the superseded 2006 TMDL days are left out; null with no target or no temptargets module');
}

// ---- 2025 TMDL temperature comparison on the board and the strip (js/tempsurrogate.js, js/app.js, js/layers.js, js/data.js) ----
{
  const TT = require('./js/temptargets.js'), TS = require('./js/tempsurrogate.js'), D = require('./js/data.js'), zl = require('zlib');
  const appSrc = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), laySrc = fs.readFileSync(path.join(__dirname, 'js', 'layers.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  // Which dams: no BiOp / USACE band of their own or through the dam they feed.
  const derived = Object.keys(TT.DAMS).filter((c) => !TT.DAMS[c].band && !(TT.DAMS[c].via && TT.DAMS[TT.DAMS[c].via].band)).sort();
  check(JSON.stringify(TS.TMDL_ONLY.slice().sort()) === JSON.stringify(derived) && TS.TMDL_ONLY.length === 8 && TS.TMDL_ONLY.every((c) => TT.SURROGATE[c]),
    'temp TMDL: the TMDL-only dams are the 8 without an agency band (HCR LOP DEX COT DOR BLU FRN GPR)');
  // Live batch: every release / inflow gauge of the surrogate, kept per site; spliced on incremental refreshes.
  const all = new Set(); Object.keys(TT.SURROGATE).forEach((c) => TS.sitesOf(c).forEach((x) => all.add(x)));
  const us = D._usgsSites ? D._usgsSites() : null, dsrc = fs.readFileSync(path.join(__dirname, 'js', 'data.js'), 'utf8');
  check(JSON.stringify([...all].sort()) === JSON.stringify(D.TEMP_SITES.slice().sort()) && /\.concat\(TEMP_SITES\)/.test(dsrc) && /snap\.tempSites\[s\] = \{ tempC: x\.tempC \|\| null, flow: x\.flow \|\| null \}/.test(dsrc) &&
    /next\.tempSites = prev\.tempSites \|\| \{\}/.test(appSrc) && /\['tempC', 'flow'\]\.forEach\(function \(k\) \{ b\[k\] = b\[k\] \? H\.spliceSeries/.test(appSrc) && idx.indexOf('js/tempsurrogate.js') > idx.indexOf('js/temptargets.js') && idx.indexOf('js/tempsurrogate.js') < idx.indexOf('js/app.js'),
    'temp TMDL: the ' + all.size + ' release / inflow gauges are in the live USGS batch (water temperature and flow, snap.tempSites), kept on failure, spliced on refresh; tempsurrogate.js loads after temptargets.js');
  // Real 2026 daily data (fixture): the strip line is inflow 7DADM + allowance (°F); the text is short.
  const fx = JSON.parse(zl.gunzipSync(fs.readFileSync(path.join(__dirname, 'data', 'temptargets', 'surrogate-2026.json.gz'))).toString());
  const r = TT.surrogate('HCR', '2026-08-15', fx.sites), t0 = Date.parse('2026-08-13T08:00:00Z'), bd = TS.band('HCR', fx.sites, t0, t0 + 3 * 864e5), out = TS.band('HCR', fx.sites, Date.parse('2026-12-02T08:00:00Z'), Date.parse('2026-12-04T08:00:00Z'));
  check(r && r.season && bd && bd.segs.length === 3 && Math.abs(bd.segs[2].hi - (r.inflow + 0.06) * 1.8 - 32) < 1e-9 && bd.segs[2].lo === null && bd.segs[0].t0 === t0 && out === null && bd.srcLinks[0].text === 'ODEQ 2025 TMDL' && /^https:\/\/www\.oregon\.gov\/deq\//.test(bd.srcLinks[0].url) &&
    TS.surText({ season: true, release: 15.24, inflow: 13.04, hua: 0.06, excess: 2.14 }) === 'Release 7DADM 15.2 °C vs inflow 13.0 + 0.06 → +2.1 °C (ODEQ 2025 TMDL)' && TS.surText({ season: false }) === 'Out of the TMDL season (ODEQ 2025 TMDL)',
    'temp TMDL: strip target = inflow 7DADM + allowance per day (°F, hi only), none out of season (2026 data: HCR Aug 15 release ' + (r ? r.release.toFixed(1) + ' vs ' + r.inflow.toFixed(1) : '?') + ' °C); tooltip "Release 7DADM … vs inflow … + hua → Δ °C (ODEQ 2025 TMDL)"');
  const crit = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'temptargets', 'criteria.json'), 'utf8'));
  const cJun = TS.critText(TT.criterion('DEX', Date.parse('2026-06-01T20:00:00Z'), crit), crit), cJul = TS.critText(TT.criterion('DEX', Date.parse('2026-07-20T20:00:00Z'), crit), crit), cFrn = TS.critText(TT.criterion('FRN', Date.parse('2026-07-20T20:00:00Z'), crit), crit);
  check(cJun === 'Reach limit 13 °C (spawning to Jun 15)' && cJul === 'Reach limit 16 °C' && cFrn === 'Reach limit: narrative (Cool Water Species)',
    'temp TMDL: reach criterion line — "Reach limit 13 °C (spawning to Jun 15)", "Reach limit 16 °C", Fern Ridge narrative — ' + JSON.stringify([cJun, cJul, cFrn]));
  // Board cell (js/app.js tmdlCell) with a synthetic live snapshot: hourly readings, one daily maximum per site.
  const body = appSrc.slice(appSrc.indexOf('  // ---- Water temperature against its target'), appSrc.indexOf('  function netLimit()'));
  const bt = appSrc.match(/  function bandText\(lo, hi\) \{[^\n]*\n/)[0], NOW = Date.parse('2026-08-15T22:00:00Z');
  const ser = (max, q) => { const t = [], v = []; for (let h = 9 * 24; h >= 0; h--) { const tt = NOW - h * 3600e3, ph = new Date(tt - 7 * 3600e3).getUTCHours(); t.push(tt); v.push(q != null ? q : max - Math.abs(ph - 15) * 0.1); } return { t, v }; };
  const snapOf = (rel, up) => ({ fetchedAt: rel * 1000 + up, tempSites: { '14145500': { tempC: ser(rel) }, '14144790': { tempC: ser(up), flow: ser(0, 300) }, '14144900': { tempC: ser(up), flow: ser(0, 100) } } });
  const mk = (snap, cr) => new Function('H', 'fmt', 'esc', 'stamp', 'isStale', 'state', 'L', 'CRIT', bt + 'function cell(v, cls, title) { return \'<span class="ws-v mono\' + (cls ? \' \' + cls : \'\') + \'" title="\' + title + \'">\' + v + \'</span>\'; }\n' + body +
    '\nttCrit = CRIT; ttLoad.done = true;\nreturn { tempCell: tempCell, tempVia: tempVia };')(
    { tempTargets: TT, tempSurrogate: TS, cToF: (c) => c * 9 / 5 + 32, projects: [], latest: (s) => (s && s.t.length ? { t: s.t[s.t.length - 1], v: s.v[s.v.length - 1] } : null) },
    (v, d) => (v == null ? '—' : v.toFixed(d)), (x) => x, () => 'stamp', () => false, { snap }, null, cr);
  const parse = (h) => ({ cls: (h.match(/class="ws-v mono ?([^"]*)"/) || [])[1] || '', tt: +((h.match(/--tt:([\d.]+)/) || [])[1] || 0), v: h.replace(/<[^>]+>/g, ''), title: (h.match(/title="([^"]*)"/) || [])[1] || '' });
  const realNow = Date.now; Date.now = () => NOW;
  let warm, cool, few, oos, lopVia, stuck;
  try {
    warm = parse(mk(snapOf(15.24, 13.04), crit).tempCell('HCR', null, ''));
    cool = parse(mk(snapOf(12.5, 13.04), null).tempCell('HCR', null, ''));
    const s3 = snapOf(15.24, 13.04); s3.tempSites['14144790'].tempC = { t: s3.tempSites['14144790'].tempC.t.slice(-60), v: s3.tempSites['14144790'].tempC.v.slice(-60) }; s3.tempSites['14144900'].tempC = s3.tempSites['14144790'].tempC;
    few = parse(mk(s3, null).tempCell('HCR', null, ''));
    lopVia = mk(snapOf(15, 13), null).tempVia({ code: 'LOP' });
    const s4 = snapOf(15.24, 13.04), rs = s4.tempSites['14145500'].tempC; rs.v = rs.v.slice(0, -3).concat([-0.1, -0.1, -0.1]);
    stuck = parse(mk(s4, null).tempCell('HCR', null, ''));
  } finally { Date.now = realNow; }
  Date.now = () => Date.parse('2026-12-03T22:00:00Z');
  try { oos = parse(mk(snapOf(15.24, 13.04), null).tempCell('HCR', null, '')); } finally { Date.now = realNow; }
  check(stuck.v !== '31.8' && /^Now \d+\.\d °F/.test(stuck.title) && !/31\.8/.test(stuck.title), 'temp sanity: the board cell shows the newest plausible reading, not a stuck −0.1 °C (' + stuck.v + ')');
  check(warm.cls === 'tp-warm' && Math.abs(warm.tt - Math.pow(2.14 / 3, 2)) < 0.02 && warm.v === '59.4' && /^Now 59\.4 °F · Release 7DADM 15\.2 °C vs inflow 13\.0 \+ 0\.06 → \+2\.1 °C \(ODEQ 2025 TMDL\)\nReach limit 16 °C$/.test(warm.title) &&
    cool.cls === '' && cool.tt === 0 && /→ −0\.6 °C/.test(cool.title) && few.cls === '' && /TMDL: fewer than 7 days of data/.test(few.title) && oos.cls === '' && /outside the TMDL season/.test(oos.title) && lopVia === null,
    'temp TMDL: board cell shaded by the release 7DADM above inflow 7DADM + allowance (same (Δ/3)² tint; never red); plain when cooler, with < 7 days of data or out of season; Lookout Point reads its own release gauge — ' + JSON.stringify([warm.title, cool.title]));
  check(/sgr = key === 'temp' && tmdlOnly\(e\.code\) \? H\.tempTargets\.SURROGATE\[e\.code\] : null/.test(laySrc) && /usgs\(sgr\.release, key, start, end\), surSites\(e\.code, start, end\)/.test(laySrc) && /H\.tempSurrogate\.band\(e\.code, x\[1\], start, end\)/.test(laySrc) &&
    /dv\(s, '00010', '00001'\)/.test(laySrc) && /TS\.mergeSites\(out, TS\.liveSites\(\)\)/.test(laySrc) && /H\.tempSurrogate\.setLive\(tsSites\)/.test(appSrc),
    'temp TMDL: the trend strip of a TMDL-only dam reads the release gauge and draws inflow 7DADM + allowance dashed (USGS daily maxima, the live days on top)');
  check(/v: r\.s\.v\.map\(function \(c\) \{ return okT && !okT\(c\) \? null : H\.cToF\(c\); \}\)/.test(laySrc) &&
    /if \(l\.v\[i\] == null\) \{ pen = false; continue; \}/.test(appSrc) && /t <= M\.end && l\.v\[i\] != null\) vals\.push/.test(appSrc),
    'temp sanity: impossible raw readings (TT.okTemp) on the water-temperature strip become nulls, drawn as a gap and left out of the scale (Fern Ridge −0.1 °C, Oct 2026)');
}

// ---- Water-temperature targets below the dams (js/temptargets.js; fixture data/temptargets/fixture-2026.json) ----
{
  const TT = require('./js/temptargets.js'), fx = require('./data/temptargets/fixture-2026.json'), L = fx.levels;
  const at = (d) => Date.parse(d + 'T20:00:00Z'), F = (c) => c * 9 / 5 + 32;
  check(Object.keys(TT.DAMS).length === 13 && Object.keys(TT.DAMS).every((c) => /^\d{8}$/.test(TT.DAMS[c].gauge) && fx.gauges[TT.DAMS[c].gauge]), 'temp targets: all 13 dams have a USGS water-temperature gauge below them, with a year of daily data in the fixture');
  // CWMS levels equal the 2025 WFOP tables (°F, monthly max/min): NS-4 below Big Cliff and MCK-4 below Cougar.
  const NS4 = [[42, 38], [42, 38], [44, 42], [46, 42], [50, 46], [54, 48], [55, 52], [55, 52], [54, 48], [52, 46], [46, 42], [46, 41]];
  const MCK4 = [[40.1, 40.1], [42.1, 41.0], [42.1, 41.0], [45.1, 43.2], [49.1, 46.0], [56.1, 51.1], [61.2, 54.1], [60.3, 54.1], [56.1, 52.3], [49.1, 47.1], [44.1, 43.2], [41.0, 41.0]];
  const mid = (m) => at('2026-' + String(m + 1).padStart(2, '0') + '-15');
  const bad = [];
  NS4.forEach((x, m) => { const g = TT.get('BCL', mid(m), L); if (Math.abs(F(g.hi) - x[0]) > 0.15 || Math.abs(F(g.lo) - x[1]) > 0.15) bad.push('NS-4 m' + (m + 1) + ' ' + F(g.hi).toFixed(1) + '/' + F(g.lo).toFixed(1)); });
  MCK4.forEach((x, m) => { const g = TT.get('CGR', mid(m), L); if (Math.abs(F(g.hi) - x[0]) > 0.15 || Math.abs(F(g.lo) - x[1]) > 0.15) bad.push('MCK-4 m' + (m + 1) + ' ' + F(g.hi).toFixed(1) + '/' + F(g.lo).toFixed(1)); });
  // 2024 NMFS BiOp Table 4.1-2, South Santiam below Foster and Fall Creek columns (same values); Oct–Nov "< 50 °F" only.
  const SS = [[40.1, 40.1], [42.1, 41], [42.1, 41], [45.1, 43.2], [49.1, 46], [56.1, 51.1], [61.2, 54.1], [60.3, 54.1], [56.1, 52.3], [50, null], [50, null], [41, 41]];
  ['FOS', 'FAL'].forEach((c) => SS.forEach((x, m) => { const g = TT.get(c, mid(m), L); if (g.kind !== 'agency' || Math.abs(F(g.hi) - x[0]) > 0.15 || (x[1] == null ? g.lo !== null : Math.abs(F(g.lo) - x[1]) > 0.15)) bad.push(c + ' m' + (m + 1)); }));
  check(bad.length === 0, 'temp targets: CWMS BCLO / CGRO / SSFO / FALO bands equal 2024 NMFS BiOp Table 4.1-2 (and 2025 WFOP Tables NS-4, MCK-4) in every month; no minimum in Oct–Nov where the BiOp says "< 50 °F"' + (bad.length ? ' — ' + bad.join(', ') : ''));
  const det = TT.get('DET', at('2026-07-15'), L), dex = TT.get('DEX', at('2026-07-15'), L), dexJan = TT.info('DEX', at('2026-01-15'), L);
  check(det.kind === 'agency' && det.metric === 'daily mean' && det.gauge === '14181500' && /NS-4/.test(det.src) && /BiOp/.test(det.src), 'temp targets: Detroit uses the agency band (BiOp / WFOP NS-4, daily average) at Niagara 14181500');
  check(dex.kind === 'tmdl' && dex.lo === null && Math.abs(dex.hi - 17.39) < 0.01 && dex.metric === '7DADM' && dex.gauge === '14150000' && dexJan.kind === 'none' && dexJan.hi === null && /No published temperature target/.test(dexJan.src),
    'temp targets: Dexter uses the ODEQ 2006 TMDL target (7DADM, Jul 17.4 °C); none published in January, said plainly');
  const docsTxt = fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8');
  check(dex.src === 'ODEQ 2006 TMDL dam target (superseded 2024–25)' && /Temp-Water\.Inst\.0\.ODEQ-2006TMDL-Target$/.test(dex.id) && dex.links.length === 2 && dex.links.every((l) => /^https:\/\/www\.oregon\.gov\/deq\/wq\/tmdls\//.test(l.url)) &&
    /id: 'temp', title: 'Water temperature targets'/.test(docsTxt) && /tmdlRwillamette\.aspx/.test(docsTxt) && /tmdlRwillmainstem\.aspx/.test(docsTxt),
    'temp targets: the 2006 TMDL target is labelled superseded (2024–25), with links to DEQ’s current TMDL pages; the Docs page explains the replacement');
  check(TT.get('XXX', 0, L) === null && TT.info('CGR', at('2026-07-15'), {}).kind === 'unloaded' && TT.get('CGR', at('2026-07-15'), {}) === null && TT.get('DEX', at('2026-01-15'), L) === null && TT.get('HCR', at('2026-07-15'), L).ref.label === 'USACE biological reference',
    'temp targets: get() null for an unknown key, for no published target, and before levels load (info() says which); reference bands returned but not judged');
  // Daily stats, 7DADM and status.
  const s = { t: [], v: [] }, t0 = Date.UTC(2026, 6, 1, 8);
  for (let h = 0; h < 10 * 24; h++) { s.t.push(t0 + h * 3600e3); s.v.push(15 + 2 * Math.sin((h % 24) / 24 * 2 * Math.PI) + (h >= 9 * 24 ? 3 : 0)); }
  const ds = TT.dailyStats(s), k = Object.keys(ds).sort();
  check(k.length === 10 && k[0] === '2026-07-01' && Math.abs(ds['2026-07-01'].max - 17) < 0.01 && Math.abs(ds['2026-07-01'].min - 13) < 0.01 && Math.abs(TT.sevenDadm(ds, '2026-07-07') - 17) < 0.01 && TT.sevenDadm(ds, '2026-07-06') === null,
    'temp targets: daily max/min/mean on USGS (PST) days; 7DADM needs all 7 days');
  const st10 = TT.status('DEX', ds, Date.UTC(2026, 6, 10, 20), L), st9 = TT.status('DEX', ds, Date.UTC(2026, 6, 9, 20), L);
  check(st9.state === 'warn' && Math.abs(st9.value - 17) < 0.01 && st10.state === 'over' && Math.abs(st10.value - (17 * 6 + 20) / 7) < 0.01, 'temp targets: status warn just under the TMDL 7DADM (within 0.5 °C), over once a hot day lifts the 7-day average above 17.4 °C');
  const cg = {}, cgAt = (mean) => { cg['2026-07-15'] = { max: mean + 1, min: mean - 1, mean: mean }; return TT.status('CGR', cg, at('2026-07-15'), L).state; };   // band 12.3–16.2 °C
  const cgOk = cgAt(16.0), cgOver = cgAt(16.5), cgUnder = cgAt(12.0), cgFine = cgAt(14.0);
  check(cgOk === 'warn' && cgOver === 'over' && cgUnder === 'under' && cgFine === 'ok' && TT.status('CGR', {}, at('2026-07-15'), L).state === null && TT.status('CGR', {}, at('2026-07-15'), L).why === 'nodata',
    'temp targets: agency band on the daily mean — within 0.5 °C (warn) / over / under / ok / no data');
  // Board interface: keys (code, project id, below-dam USGS site, river station id) and status() from a raw series.
  check(TT.resolve('DEX') === 'DEX' && TT.resolve('dexter') === 'DEX' && TT.resolve('lookout-point') === 'LOP' && TT.resolve('14150000') === 'DEX' && TT.resolve('14181500') === 'BCL' && TT.resolve('middle-fork-jasper') === null && TT.get('middle-fork-jasper', at('2026-07-15'), L) === null,
    'temp targets: keys — project code, project id or below-dam USGS site; river gauges (e.g. Jasper) have no published target');
  const raw = { t: s.t, v: s.v }, sr = TT.status('dexter', raw, Date.UTC(2026, 6, 10, 20), L), sj = TT.status('middle-fork-jasper', raw, Date.UTC(2026, 6, 10, 20), L);
  check(sr.state === 'over' && Math.abs(sr.sevenDadm - (17 * 6 + 20) / 7) < 0.01 && sr.value === sr.sevenDadm && sr.target.metric === '7DADM' && Math.abs(sr.dailyMax - 20) < 0.01 && sj.state === null && /no published target/.test(sj.why),
    'temp targets: status(key, raw 15-min series, t) -> state + 7DADM + daily mean/max; river gauge -> null state');
  // One year of real data: how often each dam met its target in 2026 (Jan 1 – Nov 30).
  const daysOf = (g) => { const o = {}; g.days.forEach((d, i) => { o[d] = { max: g.max[i], min: g.min[i], mean: g.mean[i] }; }); return o; };
  const sm = {}; Object.keys(TT.DAMS).forEach((c) => { sm[c] = TT.summary(c, daysOf(fx.gauges[TT.DAMS[c].gauge]), '2026-01-01', '2026-11-30', L); });
  // FRN: 13 days of an impossible −0.1 °C (USGS 14169000, 2–14 Oct) are missing data, not 'inside target' (19 days without a 7DADM).
  check(Object.keys(sm).every((c) => sm[c].days === 334 && sm[c].judged >= (c === 'FRN' ? 190 : 200)) && sm.FRN.nodata === 19 && Math.round(100 * sm.FRN.met) === 0 && Math.round(100 * sm.DET.met) === 48 && Math.round(100 * sm.CGR.met) === 10 && Math.round(100 * sm.DEX.met) === 9 && Math.round(100 * sm.FOS.met) === 14,
    'temp targets (2026): share of days inside the published target — ' + Object.keys(sm).map((c) => c + ' ' + Math.round(100 * sm[c].met) + '%').join(', '));
}

// ---- Scores: water temperature below the dams vs the published targets (informational) ----
{
  const SS = require('./js/schedule-score.js'), TT = require('./js/temptargets.js'), SC = require('./scripts/schedule-score.js'), fx = require('./data/temptargets/fixture-2026.json');
  const band = { kind: 'agency', lo: 11.11, hi: 12.78, metric: 'daily mean' }, tmdl = { kind: 'tmdl', lo: null, hi: 16.5, metric: '7DADM' };
  const a = SS.gradeTemp(band, 12), b = SS.gradeTemp(band, 13.5), c = SS.gradeTemp(band, 9.3), d = SS.gradeTemp(tmdl, 18.53);
  check(a.g === 'hit' && a.d === 0 && b.g === 'close' && b.d === 0.7 && c.g === 'miss' && c.d === -1.8 && d.k === 'tmdl' && d.d === 2 && d.g === 'miss' && SS.gradeTemp({ kind: 'none' }, 12) === null && SS.gradeTemp(band, null) === null,
    'scores temp: °C outside the band (+ warm / − cold), hit inside, close within 1 °C, miss beyond; nothing without a target or a value');
  // The accessor on the real fixture matches js/temptargets.js status() on the same day.
  const T = SC.fixtureTemp(), dex = T('DEX', '2026-08-10'), cg = T('CGR', '2026-08-10');
  const days = {}; const g = fx.gauges[TT.DAMS.DEX.gauge]; g.days.forEach((k, i) => { days[k] = { max: g.max[i], min: g.min[i], mean: g.mean[i] }; });
  const st = TT.status('DEX', days, Date.parse('2026-08-10T20:00:00Z'), fx.levels);
  const sur = JSON.parse(require('zlib').gunzipSync(fs.readFileSync('data/temptargets/surrogate-2026.json.gz')).toString()).sites, sr = TT.surrogate('DEX', '2026-08-10', sur);
  check(dex.k === 'surrogate' && Math.abs(dex.v - sr.release) < 0.06 && Math.abs(dex.i - sr.inflow - sr.hua) < 0.06 && dex.g === (sr.excess <= 0 ? 'hit' : sr.excess <= 1 ? 'close' : 'miss') && cg.k === 'agency' && cg.d < 0 && T('DEX', '2026-01-15') === null &&
    SS.gradeSurrogate({ season: true, release: 15, inflow: 14, hua: 0.1, excess: 0.9 }).g === 'close' && SS.gradeSurrogate({ season: true, release: 14, inflow: 14.5, hua: 0, excess: -0.5 }).d === 0 && SS.gradeSurrogate({ season: false }) === null,
    'scores temp: TMDL dams graded on the 2024–25 surrogate (Dexter 10 Aug 2026: release 7DADM ' + dex.v + ' vs inflow + allowance ' + dex.i + ' °C, as temptargets.surrogate); Cougar colder than its band; nothing outside the season (January)');
  const sc = JSON.parse(fs.readFileSync('data/schedule/scores.json', 'utf8')), t = sc.summary.d365.temp;
  check(Object.keys(t).length === 13 && t.DET.kind === 'agency' && t.FRN.kind === 'surrogate' && t.DET.n >= 300 && Math.abs(t.DET.hit - 0.46) < 0.05 && t.FRN.warm > 0.8 && sc.days.filter((x) => x.temp && x.temp.DEX).length >= 120 &&
    sc.days.every((x) => !x.temp || Object.keys(x.temp).every((c) => x.temp[c].k !== 'tmdl')),
    'scores temp: a year of daily temperature grades for the 13 dams (Detroit inside its band ~46% of days; Fern Ridge warmer than its inflow ~93% of in-season days); no 2006 TMDL grades left');
}

// ---- Schedule tab: twice-weekly issue line, day-by-day change list, noon watch / revised (js/views/schedule.js) ----
{
  const src = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const body = src.slice(src.indexOf('  // ---- Twice-weekly issue'), src.indexOf('  function render() {'));
  const TZ = 'America/Los_Angeles', HOUR = 3600e3, Hm = 3600e3, mon = Date.parse('2026-12-14T08:00:00Z');
  const fDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }), fHM = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const fDate = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const rv = { date: '2026-12-16', day: 'Wed', codes: ['GPR', 'FOS'], why: { GPR: 'pool 2.6 ft above the plan', FOS: 'with Green Peter (pass-through)' } };
  const c = (code, d, h0, h1, q0, q1) => ({ code, from: mon + (d * 24 + h0) * Hm, to: mon + (d * 24 + h1) * Hm, q0, q1 });
  const iss = { date: '2026-12-14', nextIssue: '2026-12-17', cover: { from: mon, to: mon + 4 * 24 * Hm }, revised: rv,
    changesByDay: { '2026-12-14': [c('LOP', 0, 6, 9.5, 1300, 2000)], '2026-12-16': [c('GPR', 2, 13, 16, 1200, 900), c('FRN', 2, 9, 10, 131, 250)] } };
  const mk = (st, todayKey) => new Function('st', 'esc', 'fmt', 'fDay', 'fDate', 'HOUR', 'today', 'day', 'hm', body + '\nreturn { issueLine: issueLine, changesHTML: changesHTML, wd: wd };')(
    st, (x) => String(x), (v) => Number(v).toLocaleString('en-US'), fDay, fDate, HOUR, () => todayKey, (t) => fDay.format(new Date(t)), (t) => fHM.format(new Date(t)).replace(/^24/, '00'));
  const W = mk({ iss }, '2026-12-16'), il = W.issueLine({ schedule: {} }), ch = W.changesHTML();
  const days = ch.match(/<div class="sc3-day[^"]*">/g) || [];
  check(/^<span class="sc3-iss">Issued Mon Dec 14 · next Thu Dec 17 · <b class="sc3-rev" tabindex="0" title="Revised Wed:\nGPR: pool 2\.6 ft above the plan\nFOS: with Green Peter \(pass-through\)">revised Wed \(GPR, FOS\)<\/b><\/span>$/.test(il) &&
    mk({ iss: null }, '2026-12-16').issueLine({ schedule: { issue: { date: '2026-12-14', next: '2026-12-17', revised: null } } }) === '<span class="sc3-iss">Issued Mon Dec 14 · next Thu Dec 17</span>' && mk({ iss: null }, 'x').issueLine({ schedule: {} }) === '',
    'schedule weekly: header "Issued Mon Dec 14 · next Thu Dec 17 · revised Wed (GPR, FOS)", the revision in amber with its reasons on hover; from the day file when issue.json is missing');
  const W2 = mk({ iss, showPast: true }, '2026-12-16').changesHTML();
  check(/^<div class="sc3-days" aria-label="Release changes by day"><button type="button" class="sc3-pastl" data-sc3-past aria-expanded="false">Mon–Tue: 1 change ▸<\/button>/.test(ch) &&
    /^<div class="sc3-days show-past"[^>]*><button[^>]*aria-expanded="true">Mon–Tue: 1 change ▾<\/button>/.test(W2) && mk({ iss }, '2026-12-14').changesHTML().indexOf('sc3-pastl') < 0 &&
    /@media \(max-width: 640px\) \{[^}]*\}\s*\.sc3-days:not\(\.show-past\) \.sc3-day\.past \{ display: none; \}/.test(css),
    'schedule weekly: on a phone the past days fold into one line, "Mon–Tue: 1 change ▸", that opens them');
  check(days.length === 4 && days[0] === '<div class="sc3-day past">' && days[2] === '<div class="sc3-day today">' && days[3] === '<div class="sc3-day">' &&
    /<li class="mono"><b>LOP<\/b> 06:00–09:30 · 1,300 → 2,000 cfs<\/li>/.test(ch) && /<li class="mono rev" title="Revised Wed"><b>GPR<\/b> 13:00–16:00 · 1,200 → 900 cfs<\/li>/.test(ch) && /<li class="mono"><b>FRN<\/b>/.test(ch) &&
    (ch.match(/<p class="hint">no changes<\/p>/g) || []).length === 2 && mk({ iss: null }, 'x').changesHTML() === '' &&
    /h \+= changesHTML\(\) \+ summaryHTML\(s, doc, 'i'\);/.test(src) && /data\/schedule\/issue\.json/.test(src) && /\.sc3-day\.past \{ opacity: 0\.5; \}/.test(css) && /\.sc3-day\.today \{ border-color: var\(--amber\); \}/.test(css),
    'schedule weekly: one block per day of the issue (past dimmed, today marked), each change "LOP 06:00–09:30 · 1,300 → 2,000 cfs", revised projects amber from the revision day, "no changes" days kept; above the project table');
  check(/a === 'revised' \? ' <span class="badge warn" title="' \+ esc\('12:00 check revised the issue: '/.test(src) && /a === 'watch' \? ' <span class="badge plain" title="12:00 check: off its band, within the re-issue rule">noon: watch<\/span>'/.test(src) &&
    /12:00 check: ' \+ \[rev \? '<b class="sc3-chg">' \+ rev \+ ' revised<\/b>' : '', wat \? wat \+ ' watch' : ''\]/.test(src),
    'schedule weekly: the 12:00 check shows "noon: watch" (plain) or "noon: revised" (amber, reason on hover) in the row, and "12:00 check: 2 revised · 1 watch" in the header');
}

// ---- Schedule tab: conservation-season designation and water-temperature deviation (js/views/schedule.js) ----
{
  const src = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const body = src.slice(src.indexOf('  // ---- Conservation-season (water-year) designation'), src.indexOf('  // Expanded row: the last 30 graded days'));
  const mk = (scores) => new Function('st', 'esc', 'fmt', 'signed', 'md', 'H', body + '\nreturn { wyInfo: wyInfo, wySpan: wySpan, tempCell: tempCell, tempSum: tempSum };')(
    { scores }, (x) => String(x), (v, d) => (v == null ? '—' : (+v).toFixed(d || 0)), (n, d) => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(d), (x) => x, { tempSurrogate: require('./js/tempsurrogate.js'), cite: require('./js/cite.js'), waterYear: require('./js/wateryear.js') });
  const days = [{ date: '2026-08-14', temp: { DEX: { k: 'tmdl', v: 19, d: 2.5, g: 'miss' } } }, { date: '2026-08-15', temp: { DEX: { k: 'tmdl', v: 19.1, d: 2.6, g: 'miss' }, FAL: { k: 'agency', v: 19.1, d: 2.6, g: 'miss' }, CGR: { k: 'agency', v: 10.1, d: -2.2, g: 'miss' }, FOS: { k: 'agency', v: 12, d: 0, g: 'hit' } } }];
  const A = mk({ days, waterYear: { years: { 2025: { designation: 'adequate', status: 'final' }, 2026: { designation: 'insufficient', status: 'final', asOf: '2026-11-01' } }, src: 'S' }, summary: { d30: { temp: { DEX: { n: 30, hit: 0.2, close: 0.3, miss: 0.5, warm: 0.8, cold: 0, outC: 1.7, kind: 'tmdl' }, FAL: { n: 30, hit: 0.2, close: 0.3, miss: 0.5, warm: 0.8, cold: 0, outC: 1.7, kind: 'agency' } } } } });
  const dex = A.tempCell('FAL'), dx6 = A.tempCell('DEX'), cgr = A.tempCell('CGR'), fos = A.tempCell('FOS'), frn = A.tempCell('FRN');
  check(/class="sc3-tc mono tp-warm" style="--tt:0\.75"[^>]*>\+2\.6</.test(dex) && /tp-cold" style="--tt:0\.54"[^>]*>−2\.2</.test(cgr) && />0<\/span>$/.test(fos) && !/tp-/.test(fos) && /na/.test(frn) && /Aug 15|2026-08-15: 19\.1 °C, 2\.6 °C above target\nLast 30 days: warm 80% · cold 0% of days · median 1\.7 °C off"/.test(dex),
    'schedule temp: deviation °C (+ warm amber / − cold blue, tint (|Δ|/3)²; 0 inside, plain), with the 30-day warm/cold shares in the tooltip');
  const S = mk({ days: days.concat([{ date: '2026-08-16', temp: { HCR: { k: 'surrogate', v: 17.0, i: 15.8, d: 1.2, g: 'miss' }, DOR: { k: 'surrogate', v: 14.1, i: 15.0, d: 0, g: 'hit' } } }]),
    summary: { d30: { temp: { HCR: { n: 30, hit: 0.1, close: 0.2, miss: 0.7, warm: 0.9, cold: 0, outC: 1.4, kind: 'surrogate' } } } } });
  const hcr = S.tempCell('HCR'), dor = S.tempCell('DOR');
  check(/^<span class="na" title="Not graded yet \(2025 TMDL: release vs inflow \+ allowance\)">—<\/span>$/.test(dx6) && A.tempSum('DEX') === null && A.tempSum('FAL').kind === 'agency' &&
    /^<span class="sc3-tc mono tp-warm" style="--tt:0\.16" title="2026-08-16: release 7DADM 17\.0 °C, 1\.2 °C above inflow \+ allowance \(15\.8 °C\)\nLast 30 days: warm 90% of days · median 1\.4 °C off">\+1\.2<\/span>$/.test(hcr) &&
    /title="2026-08-16: release 7DADM 14\.1 °C, not above inflow \+ allowance \(15\.0 °C\)">0<\/span>$/.test(dor) && !/tp-cold/.test(dor),
    'schedule temp: TMDL dams graded on the 2025 rule ("release 7DADM … above inflow + allowance", warm only, no cold share); grades against the superseded 2006 targets are not shown — ' + JSON.stringify([hcr, dor]));
  const old = mk({ days: days.concat([{ date: '2026-08-30', temp: {} }]) }).tempCell('FAL');
  check(/>—</.test(old) && /No target now \(last 2026-08-15: \+2\.6 °C\)/.test(old), 'schedule temp: a deviation older than a week before the latest graded day shows — (out of season)');
  const w1 = A.wyInfo(null), w2 = A.wyInfo({ waterYear: { designation: 'abundant', status: 'provisional', year: 2027 } });
  check(w1.year === 2026 && w1.d === 'insufficient' && w1.past && /class="sc3-wy dry"/.test(A.wySpan(w1)) && /Mid-May reservoir storage \(approx\.\)/.test(A.wySpan(w1)) && A.wySpan(w1).match(/title="([^"]*)"/)[1].length < 110 && w2.d === 'abundant' && /prov\./.test(A.wySpan(w2)) && !/dry/.test(A.wySpan(w2)),
    'schedule water year: the issued schedule\'s designation, else the latest season in the scores; dry years in amber; tooltip short (≤ 110 chars): mid-May storage, approx.');
  check(/<a class="cite" href="https:\/\/www\.bpa\.gov\/[^"]*Appendix-A\.pdf#page=52" target="_blank" rel="noopener">SEIS 2-12 ↗<\/a>/.test(A.wySpan(w1)), 'schedule water year: the designation links its source (SEIS App. A Table 2-12)');
  check(/scoreLine\(\) \+ \(wyInfo\(s\) \? '<span class="sc3-sep">·<\/span>' \+ wySpan\(wyInfo\(s\), 'Water supply ' \+ wyInfo\(s\)\.year/.test(src) && /<b>Salem minimum met<\/b>' \+ \(wyInfo\(null\) \? ' \(' \+ wySpan/.test(src) &&
    />Temp Δ°C<\/th>/.test(src) && /colspan="7">' \+ detailHTML/.test(src) && /kv\('Water temp, 30 d'/.test(src) && /\.sc3-tc\.tp-warm \{ color: color-mix/.test(css) && /\.sc3-wy\.dry b \{ color: var\(--warn\); \}/.test(css),
    'schedule: designation beside the 30-day hit share and the Salem minimum-met line; Temp Δ°C column; 30-day temperature line in an opened row; text colour only');
}

// ---- Trend chart y range: data first, reference lines only where they fit (js/app.js trendScale) ----
{
  const src = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const body = src.slice(src.indexOf('  var REF_SPAN = 3;'), src.indexOf('  function layerSVG('));
  const T = new Function(body + '\nreturn { trendScale: trendScale, minSpanFor: minSpanFor, REF_SPAN: REF_SPAN };')();
  const rule = (v) => ({ key: 'rule', label: 'RULE CURVE', vals: [v - 0.1, v], last: v, cls: 'el-rule' });
  const lop = T.trendScale([768.7, 768.5, 768.4], [rule(819.6)], 1), frn = T.trendScale([355.28, 355.2], [rule(353.5)], 1);
  const long = T.trendScale([760, 790, 812], [rule(819.6)], 1), flat = T.trendScale([768.4, 768.4], [], 1);
  check(lop.hi - lop.lo === 1 && Math.abs(lop.lo - 768.05) < 1e-9 && lop.out.length === 1 && lop.out[0].v === 819.6 && lop.out[0].cls === 'el-rule',
    'trend scale: Lookout Point 24 h — the pool fills the chart (1 ft minimum span); the rule curve 51 ft above is left out and named at the edge');
  check(frn.lo === 353.4 && frn.out.length === 0 && long.lo === 760 && long.hi === 819.6 && long.out.length === 0 && flat.hi - flat.lo === 1,
    'trend scale: a nearby rule curve (Fern Ridge) and a long window whose rule lies within 3× the data span still include it; a flat pool gets a 1 ft span');
  const lv = T.trendScale([100, 110], [{ key: 'lvl:a', label: 'A', vals: [125], last: 125 }, { key: 'lvl:b', label: 'B', vals: [200], last: 200 }, { key: 'lvl:c', label: 'C', vals: [80], last: 80 }], 0);
  check(lv.lo === 100 && lv.hi === 125 && lv.out.length === 2 && lv.out[0].key === 'lvl:b' && lv.out[1].key === 'lvl:c' && T.REF_SPAN === 3,
    'trend scale: references join in priority order while the range stays within 3× the data span; the rest go out — ' + JSON.stringify(lv));
  check(T.minSpanFor({ res: true }, [800]) === 1 && T.minSpanFor({ param: 'temp' }, [50]) === 2 && T.minSpanFor({ param: 'flow' }, [3000]) === 300 && T.minSpanFor({ param: 'flow' }, [200]) === 50 && T.minSpanFor({ param: 'stage' }, [5]) === 0.5,
    'trend scale: minimum spans — pool 1 ft, temperature 2 °F, flow 10% (≥ 50 cfs), stage 0.5 ft');
  check(/var sc = trendScale\(vals, refs, minSpanFor\(M, vals\)\);/.test(src) && /sc\.out\.forEach/.test(src) && /class="edge-lab ' \+ r\.cls/.test(src) && /var lvIn = M\.levels\.filter/.test(src) && /#chart \.edge-lab\.el-rule \{ fill: var\(--amber\); \}/.test(css),
    'trend scale: the chart uses it; references left out get an edge label in their colour (↑ / ↓); level lines outside are not drawn');
}

// ---- Pool-elevation forecast (js/poolfc.js; skill from scripts/poolfc-skill.js -> data/poolfc/skill.json) ----
{
  const PF = require('./js/poolfc.js'), W = require('./js/weather.js'), sk = JSON.parse(fs.readFileSync('data/poolfc/skill.json', 'utf8'));
  const t0 = Date.UTC(2026, 6, 10, 7), H = 3600e3, rat = { xs: [700, 800], ys: [0, 100000] };   // 1,000 ac-ft per ft
  const flat = (v, n, step) => ({ t: Array.from({ length: n }, (_, i) => t0 - (n - 1 - i) * (step || 6) * H), v: Array(n).fill(v) });
  const prm = { horizon: { wet: 72, dry: 72 }, rain: { c: 0.5, tm: 12 }, leads: sk.projects.DET.leads };
  const base = { rating: rat, pool: { t: t0, v: 750 }, out: flat(500, 8), inflow: flat(1000, 130), fc: null, skill: prm };
  // 1. No rain: the water balance with the release held at its 24-h mean; hourly, from the last pool reading.
  const f = PF.project('DET', t0, base), rise24 = 500 * 24 * 3600 / 43560 / 1000;
  check(f.t.length === 73 && f.v.length === 73 && f.lo.length === 73 && f.t[0] === t0 && f.t[24] === t0 + 24 * H && Math.abs(f.v[24] - (750 + rise24)) < 0.02 &&
    f.basis.release === 500 && f.basis.text === 'Holds 500 cfs · inflow receding' && Math.abs(f.parts[24].base - rise24) < 0.02 && f.parts[24].rain === 0 && f.hi[72] - f.lo[72] > f.hi[24] - f.lo[24],
    'pool forecast: hourly water balance from the last pool reading, release held at its 24-h mean (+' + rise24.toFixed(2) + ' ft/day here); parts and a band that widens with lead');
  // 2. One inch of forecast rain 6 h ahead, all below the snow level: runoff c × rain × local area, routed (Tm 12 h).
  const rain = (p, fz) => ({ t: [t0 - 24 * H, t0 + 6 * H, t0 + 72 * H], p: [0, p, 0], fz: [12000, fz, 12000], temp: [50, 45, 50] });
  const g = PF.project('DET', t0, Object.assign({}, base, { rain: rain(1, 12000) })), vol = 0.5 * 1 * W.localArea('DET') * 53.33;
  check(g.basis.text === 'Holds 500 cfs · rain outlook' && Math.abs(g.parts[72].rain - vol / 1000) < 0.05 * vol / 1000 && g.parts[24].rain > 0 && g.parts[24].rain < g.parts[72].rain && Math.abs(g.v[72] - f.v[72] - g.parts[72].rain) < 0.02,
    'pool forecast: forecast rain adds c × rain × local area (Detroit: ' + (vol / 1000).toFixed(1) + ' ft from 1 in at c 0.5), arriving through the unit hydrograph');
  // 3. Snow: below-freezing basin holds it (no runoff); rain on a SNOTEL pack adds melt.
  const sn = PF.project('DET', t0, Object.assign({}, base, { rain: rain(1, 500) }));
  const ros = PF.project('DET', t0, Object.assign({}, base, { rain: rain(2, 9000), pack: { swe: 4, lo: 3000 } }));
  const lake = 1 / 12;   // 1 in on the 1,000-acre lake of the test rating, ft
  check(Math.abs(sn.parts[72].rain - lake) < 0.005 && sn.parts[72].snow === 0 && Math.abs(sn.v[72] - f.v[72] - lake) < 0.01 && ros.parts[72].snow > 0,
    'pool forecast: snow on the basin is held (only the 1 in on the lake itself reaches the pool: +' + lake.toFixed(2) + ' ft); rain on the snowpack adds melt (js/snowmelt.js)');
  // Cold then warm: 1.5 in of snow (freezing level 2,400 ft), then 2 in of rain at 9,000 ft — the new snow melts, no SNOTEL pack needed.
  const cw = { t: [t0 - 24 * H, t0 + 6 * H, t0 + 30 * H, t0 + 72 * H], p: [0, 1.5, 2, 0], fz: [12000, 2400, 9000, 12000], temp: [50, 30, 45, 50] };
  const cwf = PF.project('DET', t0, Object.assign({}, base, { rain: cw })), warmOnly = PF.project('DET', t0, Object.assign({}, base, { rain: { t: cw.t, p: [0, 0, 2, 0], fz: cw.fz, temp: cw.temp } }));
  check(cwf.parts[72].snow > 0 && warmOnly.parts[72].snow === 0 && cwf.v[72] > warmOnly.v[72],
    'pool forecast: snow that falls in the forecast melts when warm rain follows (+' + cwf.parts[72].snow + ' ft of melt at Detroit here)');
  // 4. NWRFC: used when issued within 36 h (it already includes forecast rain and snow); stale -> the rain model.
  const fc = { t: [t0, t0 + 96 * H], v: [3000, 3000] };
  // NWRFC is used only where the monthly re-score switched it on for the season (skill nwrfc.on).
  const nwLeads = {}; PF.LEADS.forEach((L) => { nwLeads[L] = { dry: Object.assign({}, prm.leads[L].dry, { use: 'model', p10: -0.1, p90: 0.1 }) }; });
  const nwOn = Object.assign({}, prm, { nwrfc: { on: { wet: false, dry: true }, horizon: { wet: 0, dry: 120 }, leads: nwLeads } });
  const nwOff = Object.assign({}, prm, { nwrfc: { on: { wet: true, dry: false }, horizon: { wet: 120, dry: 0 }, leads: nwLeads } });
  const fr = PF.project('DET', t0, Object.assign({}, base, { skill: nwOn, fc, fcIssued: t0 - 10 * H, rain: rain(1, 12000) })), st = PF.project('DET', t0, Object.assign({}, base, { skill: nwOn, fc, fcIssued: t0 - 48 * H }));
  const off = PF.project('DET', t0, Object.assign({}, base, { skill: nwOff, fc, fcIssued: t0 - 10 * H })), unscored = PF.project('DET', t0, Object.assign({}, base, { fc, fcIssued: t0 - 10 * H }));
  check(fr.basis.inflowSrc === 'nwrfc' && /^Holds 500 cfs · NWRFC inflow \d\d:\d\d$/.test(fr.basis.text) && fr.basis.issued === t0 - 10 * H && Math.abs(fr.v[24] - 750 - 2500 * 24 * 3600 / 43560 / 1000) < 0.03 && fr.parts[24].rain > 0 &&
    fr.horizon === 120 && Math.abs(fr.hi[120] - fr.lo[120] - 0.2) < 0.01 &&
    st.basis.inflowSrc === 'rain' && Math.abs(st.v[24] - f.v[24]) < 0.01 && off.basis.inflowSrc === 'rain' && unscored.basis.inflowSrc === 'rain',
    'pool forecast: a fresh NWRFC forecast drives the inflow only where its case is switched on for the season (its own band and horizon); otherwise, or stale (> 36 h), the rain model');
  // 5. Dexter / Big Cliff held; no line without skill; suggested-release scenario.
  const dex = PF.project('DEX', t0, Object.assign({}, base, { skill: sk.projects.DEX }));
  const none = PF.project('FOS', Date.UTC(2026, 0, 10, 20), Object.assign({}, base, { pool: { t: Date.UTC(2026, 0, 10, 20), v: 750 }, skill: { horizon: { wet: 0, dry: 24 } } }));
  const sc = PF.project('DET', t0, Object.assign({}, base, { schedule: Array(80).fill(1000), scheduleT0: t0 }));
  check(dex.v.length === 25 && dex.v.every((v) => v === 750) && /power pool/.test(dex.basis.text) && none === null && Math.abs(sc.scenario.v[24] - 750) < 0.02 && PF.project('DET', t0, Object.assign({}, base, { inflow: { t: [], v: [] } })) === null,
    'pool forecast: Dexter / Big Cliff held in the power pool; no line where the hindcast showed no skill or without an inflow estimate; suggested-release scenario');
  check(fs.readFileSync('index.html', 'utf8').indexOf('js/poolfc.js') > fs.readFileSync('index.html', 'utf8').indexOf('js/drawdown.js') && fs.readFileSync('index.html', 'utf8').indexOf('js/snowmelt.js') < fs.readFileSync('index.html', 'utf8').indexOf('js/poolfc.js') && typeof PF.load === 'function',
    'pool forecast: HYDRO.poolFc loaded after drawdown.js / snowmelt.js / weather.js; load() reads data/poolfc/skill.json');
  // 6. Current trend: drawn where the hindcast found it better (skill use = 'trend'), blended into the model between leads.
  const hist = { t: [t0 - 24 * H, t0 - 12 * H], v: [750.5, 750.25] };   // falling 0.5 ft/day
  const trd = PF.project('DET', t0, Object.assign({}, base, { poolHist: hist, skill: sk.projects.DET }));
  const mixLeads = {}; PF.LEADS.forEach((L) => { mixLeads[L] = { dry: Object.assign({}, sk.projects.DET.leads[L].dry, { use: L === 6 ? 'trend' : 'model' }) }; });
  const mix = PF.project('DET', t0, Object.assign({}, base, { poolHist: hist, skill: { horizon: { dry: 72 }, rain: prm.rain, leads: mixLeads } }));
  const noHist = PF.project('DET', t0, Object.assign({}, base, { skill: sk.projects.DET }));
  check(trd.basis.line === 'trend' && trd.basis.text === 'Current trend' && Math.abs(trd.v[24] - 749.5) < 0.01 && Math.abs(trd.v[120] - 747.5) < 0.01 && trd.parts === null &&
    mix.basis.line === 'trend+model' && mix.basis.text === 'Current trend, then holds 500 cfs · inflow receding' && Math.abs(mix.v[6] - (750 - 0.125)) < 0.01 && Math.abs(mix.v[24] - f.v[24]) < 0.01 &&
    noHist.basis.line === 'model' && Math.abs(noHist.v[24] - f.v[24]) < 0.01 && Math.abs(PF.trendSlope(hist, t0, 750) * 24 + 0.5) < 1e-9,
    'pool forecast: the last-24-h trend is drawn where the hindcast found it better ("Current trend"), blended into the model between leads; without the pool record, the model');
  // The hindcast skill file: every project, horizons by the persistence rule, bands that widen, rain parameters.
  const skc = Object.keys(sk.projects);
  check(skc.length === 13 && skc.every(function (c) {
    const p = sk.projects[c], L = PF.LEADS;
    return ['wet', 'dry'].every(function (s) {
      const h = p.horizon[s];
      if (L.indexOf(h) < 0) return false;
      // the horizon is the last lead where the model is no worse than flat; held projects stop at 24 h
      return L.every(function (l) { const x = p.leads[l] && p.leads[l][s]; return !x || l > h || PF.HOLD[c] || x.mae <= x.flat + 0.005; });
    }) && (PF.HOLD[c] || (p.rain && p.rain.c > 0 && p.rain.tm > 0)) &&
      (PF.HOLD[c] || p.leads[120].all.p90 - p.leads[120].all.p10 > p.leads[6].all.p90 - p.leads[6].all.p10);   // a held power pool swings within the day at any lead
  }), 'pool forecast skill: 13 projects; horizons where the model is no worse than flat; rain c/Tm calibrated; bands widen with lead');
  check(skc.every((c) => PF.LEADS.every((L) => ['wet', 'dry'].every((k) => { const x = sk.projects[c].leads[L][k]; return (x.use === 'trend' ? x.mae === x.trend : x.mae === x.model) && x.mae <= x.model; }))) &&
    PF.LEADS.every((L) => sk.projects.DET.leads[L].dry.use === 'trend') && sk.projects.FOS.horizon.dry > 24,
    'pool forecast skill: the line drawn is the model or the trend, whichever the hindcast found better per season and lead (Detroit dry season: trend; Foster gains a dry-season horizon)');
  // NWRFC re-score (scripts/poolfc-skill.js --nwrfc, monthly in schedule-backtest.yml): synthetic perfect forecasts on the fixture.
  {
    const SKS = require('./scripts/poolfc-skill.js'), BTm = require('./scripts/schedule-backtest.js'), FXm = require('./scripts/schedule-fixture.js');
    const inp = BTm.fromDoc(FXm.load()), x = inp.data.DET, mk = (from, to) => { const ls = []; for (let t = from; t < to; t += 24 * H) { const fl = []; for (let h = 1; h <= 240; h++) { const q = BTm.at(x.inflow, t + h * H); if (q != null) fl.push([h, Math.round(q)]); } ls.push({ c: 'DET', lid: 'DETO3', i: new Date(t).toISOString().replace('.000', ''), f: fl }); } return ls; };
    const long = SKS.nwrfcSkill(inp, sk, mk(Date.UTC(2025, 11, 1, 18), Date.UTC(2026, 2, 20))).DET, short = SKS.nwrfcSkill(inp, sk, mk(Date.UTC(2025, 11, 1, 18), Date.UTC(2026, 0, 15))).DET;
    check(long.days >= SKS.NW_MIN_DAYS && long.storms >= SKS.NW_MIN_STORM && long.on.wet === true && long.on.dry === false && long.leads[72].wet.mae < sk.projects.DET.leads[72].wet.mae &&
      short.days < SKS.NW_MIN_DAYS && short.on.wet === false && Object.keys(sk.projects).every((c) => !sk.projects[c].nwrfc || ['wet', 'dry'].every((k) => typeof sk.projects[c].nwrfc.on[k] === 'boolean')),
      'pool forecast NWRFC re-score: forecasts from the live archive are scored like the rain hindcast; the case switches on per season only with ≥ ' + SKS.NW_MIN_DAYS + ' days, ≥ ' + SKS.NW_MIN_STORM + ' storm issues and a better 24 / 72-h line (perfect test forecasts: ' + long.leads[72].wet.mae + ' ft vs ' + sk.projects.DET.leads[72].wet.mae + ' at 72 h)');
    const wf = fs.readFileSync('.github/workflows/schedule-backtest.yml', 'utf8');
    check(/schedule-backtest\.js[^\n]*--cache/.test(wf) && /poolfc-skill\.js --nwrfc --cache/.test(wf) && /commit-data\.sh[^\n]*data\/poolfc\/skill\.json/.test(wf), 'schedule-backtest.yml re-scores NWRFC for the pool forecast monthly and commits skill.json');
  }
  const dst = sk.projects.DET.leads[72].storm;
  check(dst.n > 50 && dst.mae < dst.trend && dst.mae < dst.flat && sk.projects.DET.horizon.wet >= 72,
    'pool forecast skill: Detroit wet-season storms at 72 h beat the trend and flat lines with forecast rain (' + dst.mae + ' vs ' + dst.trend + ' / ' + dst.flat + ' ft)');
}

// ---- Trend chart: pool forecast drawing (js/app.js on js/poolfc.js) ----
{
  const src = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const grab = (name) => { const a = src.indexOf('  function ' + name + '('); let i = src.indexOf('{', a), dpt = 0; for (; i < src.length; i++) { if (src[i] === '{') dpt++; else if (src[i] === '}' && !--dpt) break; } return src.slice(a, i + 1) + '\n'; };
  const F = new Function('fmt', 'signed', 'H', grab('pfLegend') + grab('pfTip') + grab('pfSplit') + grab('pfRead') + 'return { pfLegend: pfLegend, pfTip: pfTip, pfSplit: pfSplit, pfRead: pfRead };')(
    (v, d) => (+v).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }), (n, d) => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(d),
    { interpolate: (s, t) => { for (let i = 1; i < s.t.length; i++) if (s.t[i] >= t) return s.v[i - 1] + (s.v[i] - s.v[i - 1]) * (t - s.t[i - 1]) / (s.t[i] - s.t[i - 1]); return null; } });
  const f = { t: [0, 3600e3, 7200e3], v: [768.4, 768.5, 768.6], lo: [768.4, 768.3, 768.2], hi: [768.4, 768.8, 769.0], basis: { release: 1300, inflowSrc: 'rain' }, parts: { 24: { base: -0.3, rain: 0.8, snow: 0.2 }, h: { base: 0.1, rain: 0.02, snow: 0 } } };
  const lg = (basis, parts) => F.pfLegend({ basis, parts });
  check(lg({ text: 'Current trend', line: 'trend' }, null) === 'Pool forecast · current trend' && lg({ text: 'Current trend, then holds 1,300 cfs · rain outlook', inflowSrc: 'rain', line: 'trend+model' }, { h: { base: 0, rain: 0.8, snow: 0.3 } }) === 'Pool forecast · current trend, then holds 1,300 cfs · rain outlook · snowmelt incl.' &&
    lg({ text: 'Holds 1,300 cfs · NWRFC inflow 13:00', inflowSrc: 'nwrfc', line: 'model' }, { h: { base: 0, rain: 0.8, snow: 0.3 } }) === 'Pool forecast · holds 1,300 cfs · NWRFC inflow 13:00' && lg({ text: 'Held in its power pool 690–695 ft' }, null) === 'Pool forecast · held in its power pool 690–695 ft',
    'pool forecast: legend from basis.text (trend / model / mix), + snowmelt incl. on the rain model only');
  check(F.pfTip({ basis: { inflowSrc: 'nwrfc' }, parts: f.parts }, 24) === 'Inflow: NWRFC forecast' && F.pfTip({ basis: { line: 'trend' }, parts: null }, 24) === '' && F.pfTip({ basis: { inflowSrc: 'rain' }, parts: f.parts }, 24) === 'Rain +0.8 ft · snowmelt +0.2 ft · base inflow −0.3 ft',
    'pool forecast: stats tooltip — rain / snowmelt / base split on the rain model, "Inflow: NWRFC forecast" on NWRFC, nothing on a trend line');
  check(F.pfSplit(f.parts[24]) === 'Rain +0.8 ft · snowmelt +0.2 ft · base inflow −0.3 ft' && F.pfSplit(f.parts.h) === 'Base inflow +0.1 ft',
    'pool forecast: the +24 / +72 h tooltip splits the change into rain / snowmelt / base inflow in ft (zero parts left out)');
  check(/pool forecast<\/span> <b class="rd-v">768\.5 ft<\/b> <span class="hint">768\.3–768\.8/.test(F.pfRead(f, 3600e3)) && /beyond the pool forecast/.test(F.pfRead(f, 9e6)) && /no pool forecast/.test(F.pfRead(null, 1)),
    'pool forecast: crosshair readout right of now gives the forecast pool and its range');
  check(/var vals = inView\(M\.v, M\.t\)\.concat\(M\.fc\.v, M\.pf \? M\.pf\.v : \[\]\);/.test(src) && /refs\.push\(\{ key: 'pfband', label: null/.test(src) && /if \(!r\.label \|\| r\.v == null/.test(src) &&
    /class="pf-band"/.test(src) && /class="fc-line pf-line"/.test(src) && /NOW · POOL FORECAST →/.test(src) && /<dt>Pool \+' \+ h \+ ' h<\/dt>/.test(src) && /#chart \.pf-band \{ fill: var\(--cyan\)/.test(css) &&
    /pf: res && fz && !long \? poolFcFor\(e, projData\(e\), fz\.to\) : null/.test(src),
    'pool forecast: drawn in the forecast zone (dashed line + light band), the line counts as data for the scale and the band is clipped if it alone would squeeze the data; stats +24 / +72 h');
}

// ---- NWRFC inflow-forecast archive (scripts/archive-inflow-fcst.js -> data/inflowfc-archive) ----
{
  const AR = require('./scripts/archive-inflow-fcst.js'), zl = require('zlib');
  const fc = { projects: { LOP: { lid: 'LOPO3', issued: '2026-12-03T18:36:00.000Z', fcst: [[Date.parse('2026-12-04T00:00:00Z'), 1234.56], [Date.parse('2026-12-04T06:00:00Z'), 1300.2]] }, DEX: { lid: 'DEXO3', issued: null, fcst: [] } } };
  const a = AR.newLines(fc, {}), b = AR.newLines(fc, a.index), c = AR.newLines({ projects: { LOP: Object.assign({}, fc.projects.LOP, { issued: '2026-12-04T00:10:00.000Z' }) } }, a.index);
  check(a.lines.length === 1 && a.lines[0].c === 'LOP' && a.lines[0].i === '2026-12-03T18:36:00Z' && JSON.stringify(a.lines[0].f) === '[[5.4,1235],[11.4,1300]]' && a.index.LOP === '2026-12-03T18:36:00Z' && b.lines.length === 0 && c.lines.length === 1,
    'forecast archive: one line per new NWRFC issuance (hours after issue, whole cfs); the same issuance is not stored twice; projects without a forecast are skipped');
  const back = AR.decode(a.lines[0]);
  check(back.issued === Date.parse('2026-12-03T18:36:00Z') && back.fcst[0][0] === Date.parse('2026-12-04T00:00:00Z') && back.fcst[1][1] === 1300, 'forecast archive: lines decode back to times and flows');
  const dir = path.join(__dirname, 'data', 'inflowfc-archive'), files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d\.jsonl\.gz$/.test(f)).sort(), idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  const all = [].concat(...files.map((f) => zl.gunzipSync(fs.readFileSync(path.join(dir, f))).toString().split('\n').filter(Boolean).map((s) => JSON.parse(s))));
  const keys = all.map((l) => l.c + ' ' + l.i), last = {}; all.forEach((l) => { if (!last[l.c] || l.i > last[l.c]) last[l.c] = l.i; });
  check(files.length >= 2 && all.length >= 100 && new Set(keys).size === keys.length && Object.keys(idx).every((k) => idx[k] === last[k]) && all.every((l) => l.f.length >= 10 && l.f.every((x, i) => i === 0 || x[0] > l.f[i - 1][0]) && files.indexOf(l.i.slice(0, 7) + '.jsonl.gz') >= 0),
    'forecast archive: ' + all.length + ' issuances in ' + files.join(', ') + ' (backfilled from the committed copies since 2026-11-27), no duplicates, each in its month file, index = newest per project');
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'update-bpa.yml'), 'utf8');
  check(/node scripts\/archive-inflow-fcst\.js/.test(wf) && /commit-data\.sh[^\n]*data\/inflowfc-archive/.test(wf) && wf.indexOf('archive-inflow-fcst') > wf.indexOf('fetch-inflow-fcst.js'), 'forecast archive: update-bpa.yml archives after each forecast copy and commits the archive');
}

// ---- Phone alerts via ntfy (scripts/alerts.js, .github/workflows/alerts.yml, data/alerts/) ----
{
  const AL = require('./scripts/alerts.js'), W = require('./js/weather.js');
  const cfg = Object.assign(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8')), { projects: {} });   // hourly rules (no per-project overrides)
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'fixture.json'), 'utf8')), now = Date.parse(fx.now), HR = 3600e3;
  const names = AL.namesFrom(H), ev = (inp, st, t) => AL.evaluate(inp, st, cfg, t, names, W.localArea);
  const a = ev(fx.inputs, {}, now), keys = a.msgs.map((m) => m.key).sort().join(',');
  const lop = a.msgs.find((m) => m.key === 'release:LOP');
  check(keys === 'flood:willamette-harrisburg,rain:McKenzie,release:LOP' && lop && lop.title === 'Lookout Point · release up' && /^Out 1,300 → 2,400 cfs\n\+1,100 cfs\n(Pool [\d,.]+ ft\n)?14:00 PT$/.test(lop.message) && /#\/overview\/lookout-point$/.test(lop.click),
    'alerts: the fixture gives a Lookout Point release alert (1,300 → 2,400 cfs, 14:00 Pacific), McKenzie heavy rain and Harrisburg action stage; small changes (DET +150, FAL +180 cfs) stay quiet');
  const b = ev(fx.inputs, a.state, now + 15 * 60e3);
  check(b.msgs.length === 0, 'alerts: the next run sends nothing again (state per key)');
  const more = JSON.parse(JSON.stringify(fx.inputs)); more.release.LOP.t.push(Date.parse('2026-12-04T23:00:00Z')); more.release.LOP.v.push(3600);
  check(ev(more, a.state, now + 45 * 60e3).msgs.length === 0 && ev(more, {}, now + 45 * 60e3).msgs.some((m) => /^Out 1,300 → 3,600 cfs\n\+2,300 cfs\n/.test(m.message) && /15:00 PT$/.test(m.message)),
    'alerts: a project stays quiet for quietHours after a release alert; steps not yet alerted are joined into one message (first → last)');
  const dry = JSON.parse(JSON.stringify(fx.inputs)); dry.rain.CGR = { next24: 0.3, next72: 0.6 }; dry.rain.BLU = { next24: 0.2, next72: 0.5 };
  const c = ev(dry, a.state, now + HR), d = ev(fx.inputs, c.state, now + 2 * HR);
  const mid = JSON.parse(JSON.stringify(fx.inputs)); mid.rain.CGR = { next24: 0.8, next72: 1.5 }; mid.rain.BLU = { next24: 0.7, next72: 1.4 };
  check(c.state['rain:McKenzie'].active === false && d.msgs.some((m) => m.key === 'rain:McKenzie') && ev(fx.inputs, ev(mid, a.state, now + HR).state, now + 2 * HR).msgs.length === 0,
    'alerts: heavy rain is sent once per event, re-armed only when the outlook drops below half the thresholds');
  const up = JSON.parse(JSON.stringify(fx.inputs)); up.flood['willamette-harrisburg'].peak.category = 'minor';
  const gone = JSON.parse(JSON.stringify(fx.inputs)); gone.flood['willamette-harrisburg'].peak = null;
  check(ev(up, a.state, now + HR).msgs.some((m) => m.key === 'flood:willamette-harrisburg' && /· minor flood forecast$/.test(m.title) && /^Crest [\d.]+ ft\n/.test(m.message)) && ev(gone, a.state, now + HR).state['flood:willamette-harrisburg'].cat === null,
    'alerts: a flood forecast is sent again only when its category rises, and re-armed when it drops below action');
  const hs = AL.hourly({ t: [0, HR + 10 * 60e3, 5 * HR], v: [1, 2, 4] }, 0, 5 * HR);
  check(JSON.stringify(hs.map((x) => x.t / HR)) === '[0,1,2,5]' && JSON.stringify(hs.map((x) => x.v)) === '[1,1,2,4]',
    'alerts: hourly values = last reading at each whole hour, none when the record is older than 75 min');
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8'), st = fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'state.json'), 'utf8');
  check(/cron: '[\d,]+ \* \* \* \*'/.test(wf) && /NTFY_TOPIC: \$\{\{ secrets\.NTFY_TOPIC \}\}/.test(wf) && /node scripts\/alerts\.js/.test(wf) && /commit-data\.sh[^\n]*data\/alerts\/state\.json/.test(wf) && !/topic/i.test(JSON.stringify(cfg)) && typeof JSON.parse(st) === 'object',
    'alerts: alerts.yml runs every 15 min with the topic from the NTFY_TOPIC secret (none committed) and commits data/alerts/state.json');
  check(/#\\\/overview\\\/\(\[a-z-\]\+\)\$/.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')), 'alerts: #/overview/<id> opens that project or gauge in the Trend Recorder (alert click link)');
}

// ---- Long-range USGS strips (js/layers.js): turbidity has daily medians only; gage height no daily values ----
{
  const LY = require('./js/layers.js'), HD = require('./js/data.js'), HDAY = 864e5, PST = 8 * 3600e3;
  const dm = LY.dailyMeans({ t: [Date.UTC(2026, 0, 1, 9), Date.UTC(2026, 0, 1, 20), Date.UTC(2026, 0, 2, 7, 30), Date.UTC(2026, 0, 2, 9)], v: [1, 3, 5, 7] });
  check(JSON.stringify(dm.v) === '[3,7]' && dm.t[0] === Date.UTC(2026, 0, 1) + PST + HDAY / 2, 'long-range strips: instantaneous values reduced to Pacific-day means');
  check(LY.DV_STAT.turb === '00008' && LY.DV_STAT.temp === '00003' && LY.DV_STAT.flow === '00003' && LY.DV_STAT.stage === '00003', 'long-range strips: turbidity asks for USGS daily medians (no daily mean is published), the others for daily means');
  // Stub USGS: daily values exist for turbidity (median) and temp (mean); gage height only as instantaneous values.
  const realFetch = HD.usgsFetch, realHist = HD.history, asked = [], end = Date.UTC(2026, 11, 1), start = end - 365 * HDAY;
  const legacy = (code, pts) => ({ value: { timeSeries: [{ variable: { variableCode: [{ value: code }], noDataValue: -999999, options: { option: [{ value: '' }] } }, values: [{ value: pts.map((p) => ({ value: String(p[1]), dateTime: new Date(p[0]).toISOString() })) }] }] } });
  HD.history = require('./js/history.js');
  HD.usgsFetch = (q) => {
    asked.push((q.daily ? 'dv' : 'iv') + ':' + q.codes[0] + ':' + (q.stat || '') + ':' + Math.round((q.end - q.start) / HDAY));
    if (q.daily) return Promise.resolve(q.codes[0] === '63680' && q.stat === '00008' ? legacy('63680', [[start, 2.5], [start + HDAY, 3.5]]) : legacy(q.codes[0], []));
    return Promise.resolve(legacy(q.codes[0], [[q.start + 3600e3, 4], [q.start + 7200e3, 6]]));
  };
  OFFLINE_ASYNC.push(Promise.all([LY.usgs('14150000', 'turb', start, end), LY.usgs('14150000', 'stage', start, end), LY.usgs('14150000', 'turb', end - 30 * HDAY, end)]).then((r) => {
    HD.usgsFetch = realFetch; HD.history = realHist;
    check(r[0].s && r[0].s.t.length === 2 && r[0].how === 'USGS daily medians' && asked[0] === 'dv:63680:00008:365', 'long-range strips: 1-yr turbidity = USGS daily medians (shown on 6 mo / 1 yr) — ' + asked.join(' '));
    check(r[1].s && r[1].s.t.length === 7 && r[1].s.v.every((v) => v === 5) && /daily means of USGS instantaneous/.test(r[1].how) && asked.filter((a) => /^iv:00065:/.test(a)).length === 7 && asked.filter((a) => /^iv:00065:/.test(a)).every((a) => +a.split(':')[3] <= 60),
      'long-range strips: 1-yr gage height (no daily values) = daily means of instantaneous values fetched in ≤ 60-day requests');
    check(r[2].how === 'USGS instantaneous' && asked.some((a) => a === 'iv:63680::30'), 'long-range strips: 30-day turbidity still uses instantaneous values');
  }));
}

// ---- Past-year outflow estimates (scripts/build-outflowest.js -> data/outflowest/YYYY.json) ----
{
  const OE = require('./scripts/build-outflowest.js'), dir = path.join(__dirname, 'data', 'outflowest');
  const rows = [{ day: '2025-12-31', bestLopOut: 1, reported: 1 }, { day: '2026-01-01', bestLopOut: 1290.4, reported: 1200, bestDexIn: 1300.6, dexInUsace: 1250 }, { day: '2026-01-02', bestLopOut: null, reported: 1180, bestDexIn: null, dexInUsace: null }];
  const f = OE.yearFile(2026, rows, '2026-12-04');
  check(f.year === 2026 && f.days.join() === '2026-01-01,2026-01-02' && f.lopEst.join() === '1290,' && f.lopReported.join() === '1200,1180' && f.lopDiff.join() === '90,' && f.dexInEst[0] === 1301 && f.dexInDiff[0] === 51 && f.dexInUsace[1] === null,
    'outflow estimates: a year file keeps only that year’s days; estimate, USACE and difference (estimate − USACE) in whole cfs, null where missing');
  const idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')), files = fs.readdirSync(dir).filter((x) => /^\d{4}\.json$/.test(x));
  const bad = idx.years.filter((y) => {
    const g = JSON.parse(fs.readFileSync(path.join(dir, y + '.json'), 'utf8')), n = g.days.length, keys = ['lopEst', 'lopReported', 'lopDiff', 'dexInEst', 'dexInUsace', 'dexInDiff'];
    return g.year !== y || n < 300 || !keys.every((k) => g[k].length === n) || g.days[0] !== y + '-01-01' || g.lopEst.filter((v) => v != null).length < 0.9 * n ||
      !g.lopDiff.every((d, i) => d == null || d === g.lopEst[i] - g.lopReported[i]);
  });
  check(idx.years.length >= 12 && idx.years[0] <= 2015 && files.length === idx.years.length && !bad.length, 'outflow estimates: ' + idx.years.length + ' years published (' + idx.years[0] + '–' + idx.years[idx.years.length - 1] + '), each complete and consistent' + (bad.length ? ' — bad: ' + bad.join() : ''));
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'schedule-backtest.yml'), 'utf8');
  check(/node scripts\/build-outflowest\.js current/.test(wf) && /commit-data\.sh[^\n]*data\/outflowest/.test(wf), 'outflow estimates: the monthly workflow rebuilds the current year and commits data/outflowest');
}

// ---- Fish counts (scripts/fish-fetch.js -> data/fish/) ----
{
  const FF = require('./scripts/fish-fetch.js'), fdir = path.join(__dirname, 'data', 'fish'), fx = (f) => fs.readFileSync(path.join(fdir, 'fixtures', f), 'utf8');
  const sum = (a) => a.reduce((t, v) => t + (v || 0), 0);
  const d24 = FF.parseDart(fx('dart-2024.csv'), 2024), wa = FF.parseWfAnnual(fx('wf-annual.txt'));
  check(d24.days === 366 && sum(d24.species.springChinook) === 21989 && sum(d24.species.springChinookJack) === 603 && wa.years['2024'].springChinook === 21989 && wa.years['2024'].springChinookJack === 603 && d24.species.coho.filter((v) => v == null).length > 0,
    'fish: Willamette Falls 2024 from DART (daily) adds up to ODFW’s annual sheet: 21,989 spring Chinook adults and 603 jacks; days without data stay empty, not zero');
  check(Object.keys(wa.years).length === 54 && wa.skipped.length === 0 && wa.years['1971'].springChinookMiniJack === null && wa.years['1998'].springChinookMiniJack === 1096 && wa.sumsOff['1983'].join() === 'coho' && wa.years['1983'].cohoTotal === 3689,
    'fish: the ODFW annual sheet parses for all 54 years (1971–2024), mini-jacks only where counted, published totals kept (rows that do not add up are listed)');
  const mt = FF.monthTotals(d24.species.springChinook, 2024);
  check(mt.length === 12 && sum(mt) === 21989 && mt[4] > mt[0], 'fish: monthly totals add up to the year');
  // summary: 10 earlier years with 100 fish on 1 May each, this year 150 by 1 May
  const mk = (y, n) => { const sp = {}; Object.keys(FF.WFF_SPECIES).forEach((k) => { sp[k] = new Array(365).fill(0); }); sp.springChinook[FF.dayIndex(y, y + '-05-01')] = n; return { year: y, days: 365, species: sp, last: y + '-12-31' }; };
  const files = {}; for (let y = 2015; y <= 2025; y++) files[y] = mk(y, y === 2020 ? 40 : 100); files[2025].last = '2025-06-30'; files[2025].species.springChinook[FF.dayIndex(2025, '2025-05-01')] = 150;
  const sm = FF.summarize(files, 2025), sc = sm.species.springChinook;
  check(sm.years10.join() === '2015,2024' && sc.toDate === 150 && sc.avg10ToDate === 94 && sc.pctOfAvg === 160 && sc.months[4] === 150 && sc.min10[4] === 40 && sc.max10[4] === 100 && sc.months[6] === null,
    'fish: this year vs the 10 years before — to date 150 vs a 94 average (160 %), May range 40–100, months after the last count left empty');
  const f10 = FF.parseFoster(fx('foster-2026-10.bbox.html')), f06 = FF.parseFoster(fx('foster-2026-06.bbox.html')), f01 = FF.parseFoster(fx('foster-2019-01.bbox.html')), f05 = FF.parseFoster(fx('foster-2025-05.bbox.html')), f03 = FF.parseFoster(fx('foster-2024-03.bbox.html'));
  check(f10.year === 2026 && f10.month === 10 && f10.carry.springChinook === 5031 && f10.end.springChinook === 5033 && f10.end.summerSteelhead === 1820 && f10.days[7].springChinook === 2 && f10.mismatches === 0 &&
    f03.end.winterSteelhead === 149 && f03.end.summerSteelhead === 6,
    'fish: Foster Dam sheets — columns found from the numbers (Oct 2026: 5,031 → 5,033 spring Chinook, 1,820 summer steelhead; Mar 2024: 149 winter steelhead)');
  check(f06.end.springChinook === 1971 && f06.mismatches === 2 && f01.month === 1 && f01.year === 2019 && f01.end.summerSteelhead === 1409 && f05.end.springChinookJack === 1,
    'fish: Foster sheets with arithmetic slips (June 2026, 2 counted), the older layout with outplanting columns (Jan 2019) and a blank cumulative cell (May 2025) still parse');
  const fy = FF.fosterYear(2026, [f06, f10]);
  check(fy.through === '2026-10' && fy.missingMonths.join() === '1,2,3,4,5,7,8,9' && fy.cum.springChinook === 5033 && fy.daily[0].date === '2026-06-03', 'fish: a Foster year lists its months, the missing ones, the latest printed cumulative and the daily counts');
  const mi = FF.parseMinto(fx('minto.html'));
  check(mi.length === 2 && mi[0].from === '2026-01-01' && mi[0].to === '2026-09-30' && mi[0].counts['Spring chinook -- Ad-clipped'] === 4034 && mi[0].counts['Winter steelhead'] === 444,
    'fish: Minto year-to-date tables (1 Jan–30 Sep 2026: 4,034 ad-clipped spring Chinook)');
  // the published files
  const yNow = new Date(Date.now() - 8 * 3600e3).getUTCFullYear(), wffYears = fs.readdirSync(fdir).filter((f) => /^wff-\d{4}\.json$/.test(f)).map((f) => +f.slice(4, 8)).sort();
  const sumDoc = JSON.parse(fs.readFileSync(path.join(fdir, 'wff-summary.json'), 'utf8')), w26 = JSON.parse(fs.readFileSync(path.join(fdir, 'wff-' + wffYears[wffYears.length - 1] + '.json'), 'utf8'));
  const okFiles = wffYears[0] <= 2000 && wffYears[wffYears.length - 1] >= yNow - 1 && wffYears.length >= 26 && Object.keys(w26.species).length === 7 && w26.src && /DART/.test(sumDoc.src) && sumDoc.years10 && sumDoc.years10[1] === sumDoc.year - 1;
  const fosterNow = fs.existsSync(path.join(fdir, 'foster-' + sumDoc.year + '.json')) || fs.existsSync(path.join(fdir, 'foster-' + (sumDoc.year - 1) + '.json'));
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'fish.yml'), 'utf8');
  check(okFiles && fosterNow && fs.existsSync(path.join(fdir, 'minto.json')) && fs.existsSync(path.join(fdir, 'wf-annual.json')) && /cron:/.test(wf) && /fish-fetch\.js" "\$@"|fish-fetch\.js "\$@"/.test(wf) && /commit-data\.sh[^\n]*data\/fish/.test(wf) && /\$age" -ge 6/.test(wf) && /minto\.json'\)\.fetched/.test(wf),
    'fish: data/fish has Willamette Falls ' + wffYears[0] + '–' + wffYears[wffYears.length - 1] + ', the summary, Foster, Minto and the annual sheet; fish.yml fetches daily and commits them (Foster / Minto on Mondays or when 6+ days old, as the cron runs hours late)');
}

// ---- What-if horizon: long enough for the slow mainstem (routing refit: Salem ~1.5 days to half-way) ----
{
  const RO = require('./js/routing.js'), WI = require('./js/whatif.js'), wsrc = fs.readFileSync(path.join(__dirname, 'js', 'whatif.js'), 'utf8');
  RO.setParams(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'params.json'), 'utf8'))); RO.setRatings(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'ratings.json'), 'utf8')));
  const t = Date.UTC(2026, 11, 10, 22), r = WI.plan('DEX', 1640, '±', 500, t, null, {}), sa = r && r.sites['14191000'];
  check(/hours: o\.hours \|\| Math\.max\(96, rampH \+ 72\)/.test(wsrc) && sa && (sa.t[sa.t.length - 1] - t) / 36e5 >= 96 && Math.abs(sa.final - 500) < 25 && sa.by > t,
    'what-if: routed at least 96 h (and 72 h past the ramp) so Salem reaches its full change before the "by" time is read');
}
// ---- What-if on Compare (js/whatif.js on js/routing.js; js/views/compare.js) ----
{
  const RO = require('./js/routing.js'), WI = require('./js/whatif.js'), RAm = require('./js/ramps.js'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8');
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  RO.setParams(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'params.json'), 'utf8'))); RO.setRatings(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'ratings.json'), 'utf8')));
  const t = Date.UTC(2026, 11, 10, 22), hm = (x) => new Date(x).toISOString().slice(11, 16);
  const r = WI.plan('DEX', 1640, '±', 500, t, null, { base: { '14152000': 2800 } }), j = r && r.sites['14152000'];
  const rq = WI.plan('DEX', 1640, '=', 2140, t, null, {}), rl = WI.plan('LOP', 1640, '±', 500, t, null, {}), rc = WI.plan('CGR', 440, '±', -140, t, null, {}), rs = WI.plan('DET', 1400, '±', 500, t, null, {});
  // ramped at the published limit: Dexter's gage limit through a stage model (0.1 ft/hr at night ~ a few hours)
  const stg = RAm.stage({ xs: [1, 2, 3, 4, 5, 6], ys: [0, 500, 1200, 2100, 3200, 4500] }), rr = WI.plan('DEX', 1640, '±', 500, Date.UTC(2026, 11, 11, 10), stg, {});
  const ln = WI.line(r, '14152000', 2800), lf = WI.line(r, '14152000', 4.6, true);
  check(JSON.stringify(Object.keys(WI.OK).sort()) === '["BCL","BLU","CGR","COT","DET","DEX","DOR","FAL","FOS","GPR","LOP"]' && WI.OK.BCL === 'rough' && WI.rampCode('DET') === 'BCL' && WI.rampCode('GPR') === 'FOS' && WI.OK.CGR === 'rough' && WI.OK.BLU === 'rough' && WI.OK.COT === 'rough' && WI.OK.DOR === 'rough' && WI.OK.DEX === '' && WI.OK.FAL === '' && !('HCR' in WI.OK) && !('FRN' in WI.OK) && rs && rs.rough && Object.keys(rs.sites).indexOf('14191000') >= 0 &&
    r.dq === 500 && rq.dq === 500 && rq.q1 === 2140 && rl.dq === 500 && Object.keys(rl.sites).join() === Object.keys(r.sites).join() && rc.rough && Object.keys(rc.sites)[0] === '14162500' &&
    j && j.final === 500 && j.by > t && j.finalFt > 0.1 && j.finalFt < 0.6 && rr.rampH >= 7 && rr.rampH <= 48 &&
    ln.t[0] === t && ln.v[0] === 2800 && ln.v[ln.v.length - 1] === 3300 && lf.v[lf.v.length - 1] > 4.6 &&
    /^\+500 cfs · \+0\.\d\d ft by \d\d:\d\d$/.test(WI.note(j, hm)) && WI.note({ final: 500, finalFt: 0, by: t }, hm) === '+500 cfs by ' + hm(t),
    'what-if: offered for the modelled dams (Middle Fork; Coast Fork, McKenzie and Santiam "rough", Detroit / Green Peter through Big Cliff / Foster; not Hills Creek or Fern Ridge; hidden when the routing tables fail to load); ± or = cfs, ramped at the published limits incl. the daily cap (Dexter +500 cfs ≈ a day at 0.5 ft/day), routed to the gauges below; note "+500 cfs · +0.31 ft by 16:00" — ' + WI.note(j, hm) + ', ramp ' + rr.rampH + ' h');
  check(idx.indexOf('js/routing.js') > 0 && idx.indexOf('js/whatif.js') > idx.indexOf('js/routing.js') && idx.indexOf('js/whatif.js') < idx.indexOf('js/views/compare.js') &&
    /wiOk = s\.kind === 'res' && H\.whatIf && H\.routing && !st\.wiNo && \(k in H\.whatIf\.OK\)/.test(cmp) && /data-cp-wi="' \+ k \+ '"/.test(cmp) && /data-cp-wi-x aria-label="Close what-if"/.test(cmp) &&
    /'<path class="cp-wi" d="' \+ pathOf\(wl, x, y\) \+ '"\/>'/.test(cmp) && /n\.textContent = s && st\.wiR\.dq \? 'what-if ' \+ H\.whatIf\.note\(s, hmT\) \+ \(st\.wiR\.rough \? ' · rough' : ''\)/.test(cmp) &&
    /off screen: /.test(cmp) && /H\.routing\.load\(\)\.then\(null, function \(\) \{ st\.wiNo = true;/.test(cmp) && /\.cp-wi \{ fill: none; stroke: #e070ff; stroke-width: 1\.4; stroke-dasharray: 5 4;/.test(css),
    'what-if: one control row on the dam panel (± / =, cfs, start hour, ✕), one faint dashed line and one note per river panel below; gauges off screen listed in the row; not remembered');
}

// ---- Routing below the dams (js/routing.js, scripts/routing-fit.js -> data/routing/) ----
{
  const RO = require('./js/routing.js'), RF2 = require('./scripts/routing-fit.js'), rdir = path.join(__dirname, 'data', 'routing');
  const P = JSON.parse(fs.readFileSync(path.join(rdir, 'params.json'), 'utf8')), RTG = JSON.parse(fs.readFileSync(path.join(rdir, 'ratings.json'), 'utf8')), V = JSON.parse(fs.readFileSync(path.join(rdir, 'validation.json'), 'utf8'));
  const u = RO.kernel({ lag: 2.5, n: 2, k: 1.5, g: 0.9 }), tot = u.reduce((a, v) => a + v, 0), mtt = u.reduce((a, v, i) => a + v * (i + 0.5), 0) / tot;
  check(Math.abs(tot - 0.9) < 1e-4 && Math.abs(mtt - (2.5 + 3 + 0.5)) < 0.05 && RO.kernel({ lag: 0, n: 0, k: 1 }).join() === '1',
    'routing: a reach response (lag + n reservoirs of k h) carries the gain g and arrives on average lag + n·k h later');
  const pp = { reaches: { 'a>b': { lag: 3, n: 2, k: 1, g: 1 } } }, flat = RO.routeArray('a>b', Array(60).fill(1000), pp);
  check(flat.slice(30).every((v) => Math.abs(v - 1000) < 0.01) && flat[0] < 1, 'routing: a steady flow comes out unchanged once the reach has filled (no water lost or made)');
  // Synthetic event: a 400 cfs step at the upstream gauge, the downstream gauge following 4 h later.
  const xs = Array(200).fill(1500).map((v, i) => (i >= 80 ? 1900 : v)), ys = xs.map((v, i) => 3000 + (i >= 84 ? 400 : 0)), ev = RF2.findEvents({ up: xs, dn: ys }, 'up', 'dn', [], { reaches: { 'up>dn': { lag: 3, n: 0, k: 1, g: 1 } } });
  const f = RF2.fit(ev.steps);
  check(ev.steps.length === 1 && Math.abs(ev.steps[0].dq - 400) < 1 && Math.abs(f.travelH - 4.5) <= 1 && f.g === 1,
    'routing fit: a clean 400 cfs release step is found and its 4 h travel time is recovered (fitted ' + f.travelH + ' h incl. the hourly half step)');
  const ids = []; RO.NETWORK.nodes.forEach((n) => n.inputs.forEach((i) => ids.push(i + '>' + n.site)));
  const okP = ids.every((id) => { const r = P.reaches[id]; return r && r.lag >= 0 && r.n >= 0 && r.k > 0 && (r.method === 'diversion' ? r.g === -1 : r.g > 0.5 && r.g < 1.5) && r.travelH > 0; });
  const mph = V.maxMph || 6, tooFast = ids.filter((id) => RF2.DIST[id] && !P.reaches[id].method && !/>14158050$/.test(id) && P.reaches[id].travelH + 0.01 < RF2.DIST[id] / mph);   // fitted reaches (tributaries use distance at 3 mph; Eugene is fitted to its stage)
  check(ids.length === 29 && okP && !tooFast.length && P.reaches['14150000>14152000'].travelH < 4 && P.reaches['14152000>14166000'].travelH > 5 && P.reaches['14152000>14166000'].travelH < 20 && P.events['14150000>14152000'].nTrain >= 20,
    'routing: data/routing/params.json has all ' + ids.length + ' reaches, none faster than ' + mph + ' mph (chosen on the training year)' + (tooFast.length ? ' (too fast: ' + tooFast.join(', ') + ')' : '') + '; Dexter to Jasper ' + P.reaches['14150000>14152000'].travelH + ' h, Jasper to Harrisburg ' + P.reaches['14152000>14166000'].travelH + ' h (' + P.events['14150000>14152000'].nTrain + ' training steps below Dexter)');
  const mono = Object.keys(RTG.sites).every((s) => { const r = RTG.sites[s]; return r.h.length >= 5 && r.h.every((v, i) => !i || v >= r.h[i - 1]) && r.q.every((v, i) => !i || v > r.q[i - 1]); });
  const nr = Object.keys(RTG.sites).length;
  check(nr === 12 && RTG.sites['14191000'] && mono && RO.stage('14166000', 6500, RTG) > RO.stage('14166000', 4000, RTG), 'routing: stage tables for the ' + nr + ' river gauges (Eugene from routed flow, Salem…), each rising with flow');
  RO.setParams(P); RO.setRatings(RTG);
  const t0 = Date.UTC(2026, 11, 10, 20), d = RO.delta('DEX', 500, t0, 0, { hours: 96 }), dc = RO.delta('LOP', -300, t0, 4, { hours: 96 });
  const ds = RO.delta('DET', 400, t0, 0, { hours: 96 }), dg = RO.delta('GPR', -300, t0, 6, { hours: 96 });
  check(ds['14183000'].lagH < ds['14189000'].lagH && ds['14189000'].lagH < ds['14191000'].lagH && Math.abs(ds['14191000'].dq[95] - 400) <= 5 && !ds['14187500'] && dg['14187500'] && Math.abs(dg['14191000'].dq[95] + 300) <= 5 && !ds['14166000'],
    'routing: Detroit (through Big Cliff) reaches Mehama in ' + ds['14183000'].lagH + ' h, Jefferson in ' + ds['14189000'].lagH + ' h and Salem in ' + ds['14191000'].lagH + ' h; Green Peter goes through Foster and Waterloo; neither touches Harrisburg');
  check(d['14152000'].lagH >= 1 && d['14152000'].lagH <= 4 && d['14166000'].lagH > d['14152000'].lagH + 4 && Math.abs(d['14166000'].dq[95] - 500) <= 2 && d['14152000'].dstage[95] > 0.1 && !d['14162500'] && Math.abs(dc['14166000'].dq[95] + 300) <= 2 && d['14191000'] && d['14191000'].lagH > d['14166000'].lagH,
    'routing: +500 cfs at Dexter is half-way at Jasper in ' + d['14152000'].lagH + ' h (+' + d['14152000'].dstage[47] + ' ft) and at Harrisburg in ' + d['14166000'].lagH + ' h; Lookout Point changes pass through Dexter; the McKenzie is untouched');
  // Forward route: Dexter steps up 600 cfs at t0; Jasper's local inflow (observed − routed) is carried forward.
  const H1 = 3600e3, t = [], v = [], tj = [], vj = [];
  for (let k = -72; k < 48; k++) { t.push(t0 + k * H1); v.push(k < 0 ? 2000 : 2600); if (k < 0) { tj.push(t0 + k * H1); vj.push(2300); } }
  const fr = RO.route(null, { DEX: { t, v }, FAL: { t, v: v.map(() => 200) } }, t0, 48, { observed: { '14152000': { t: tj, v: vj } } });
  check(fr['14152000'].local === 100 && Math.abs(fr['14152000'].q[0] - 2300) <= 5 && fr['14152000'].q[12] === 2900 && fr['14166000'] == null && fr['14158050'] == null,
    'routing: a forward route keeps Jasper’s local inflow (+' + fr['14152000'].local + ' cfs) and adds the routed release step (2,300 → 2,900 cfs); gauges with an unknown input are left out');
  const fw = V.forward, hb = fw.model['14166000'], jp = fw.model['14152000'];
  check(hb.mae[6] < fw.persist['14166000'].mae[6] && jp.mae[24] < fw.persist['14152000'].mae[24] && hb.n > 1000 && V.events['14150000>14152000'].model.n >= 5,
    'routing validation: over the held-out year the route beats persistence (Harrisburg 6 h MAE ' + hb.mae[6] + ' vs ' + fw.persist['14166000'].mae[6] + ' cfs; Jasper 24 h ' + jp.mae[24] + ' vs ' + fw.persist['14152000'].mae[24] + ')');
}

// ---- Routing: river distances, the Lebanon canal, the monthly refit ----
{
  const RF3 = require('./scripts/routing-fit.js'), dist = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'distances.json'), 'utf8'));
  const Pr = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'params.json'), 'utf8')), Vr = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'validation.json'), 'utf8'));
  check(Object.keys(dist.reaches).length >= 28 && RF3.DIST['14183000>14189000'] === dist.reaches['14183000>14189000'] && dist.reaches['14174000>14191000'] > 30 && dist.reaches['14174000>14191000'] < 40,
    'routing: reach distances are USGS NHDPlus river miles (Mehama → Jefferson ' + dist.reaches['14183000>14189000'] + ' mi, Albany → Salem ' + dist.reaches['14174000>14191000'] + ' mi)');
  const cn = Pr.reaches['14187600>14189000'], jf = require('./js/routing.js').NETWORK.nodes.find((n) => n.site === '14189000');
  check(cn && cn.g === -1 && cn.method === 'diversion' && jf.optional.indexOf('14187600') >= 0 && RF3.MPH_CANDIDATES.indexOf(Vr.maxMph) >= 0 && Vr.trainScore > 0,
    'routing: the Lebanon Santiam canal is taken out above Jefferson (optional input, gain −1); speed floor ' + Vr.maxMph + ' mph chosen on the training year');
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'routing-refit.yml'), 'utf8');
  check(/cron:/.test(wf) && /routing-fixture\.js/.test(wf) && /routing-fit\.js --sweep --rolling/.test(wf) && /routing-rain\.js/.test(wf) && /node check\.js/.test(wf) && /commit-data\.sh[^\n]*data\/routing/.test(wf),
    'routing: routing-refit.yml refits monthly (fixture, floor sweep with a guard against a worse fit, rain, checks) and commits data/routing');
}

// ---- Routing: rain-scaled local inflow (scripts/routing-rain.js -> data/routing/rain.json) ----
{
  const RO = require('./js/routing.js'), RN = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'rain.json'), 'utf8'));
  const P = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'params.json'), 'utf8'));
  // 1 in of rain in the hour before t0 raises the rain-driven flow over the next hours, then it recedes.
  const rain = Array(288).fill(0); rain[239] = 1;
  const f6 = RO.rainFeature(rain, 6, 6), f48 = RO.rainFeature(rain, 48, 6), dry = RO.rainFeature(Array(288).fill(0), 24, 12);
  check(f6 > 0 && f48 < f6 && dry === 0, 'routing rain: rain just before t0 raises the local flow over the next hours and then recedes; no rain, no change');
  // route(…, { rain }) adds exactly the fitted correction at a gauge with a rain fit.
  const H1 = 3600e3, t0 = Date.UTC(2026, 11, 10, 20), t = [], v = [], tr = [], vr = [], tj = [], vj = [];
  for (let k = -240; k < 48; k++) { if (k >= -72) { t.push(t0 + k * H1); v.push(2000); } tr.push(t0 + k * H1); vr.push(k >= -12 && k < 6 ? 0.1 : 0); if (k < 0 && k >= -72) { tj.push(t0 + k * H1); vj.push(2300); } }
  const rel = { DEX: { t, v }, FAL: { t, v: v.map(() => 200) } }, obs = { '14152000': { t: tj, v: vj } }, rr = { LOP: { t: tr, v: vr }, DEX: { t: tr, v: vr }, FAL: { t: tr, v: vr } };
  const a = RO.route(null, rel, t0, 48, { observed: obs, params: P }), b = RO.route(null, rel, t0, 48, { observed: obs, params: P, rain: rr, rainParams: RN });
  const want = RO.rainCorrection(RN.sites['14152000'], vr, 24);
  check(b['14152000'].rain && !a['14152000'].rain && Math.abs(b['14152000'].q[23] - a['14152000'].q[23] - want) <= 1 && want > 0,
    'routing rain: 1.8 in over the 18 h around t0 adds +' + Math.round(want) + ' cfs at Jasper 24 h ahead (route with rain = route + the fitted correction)');
  const better = ['14158050', '14165500', '14166000', '14189000', '14191000'].every((s) => [24, 48].every((h) => RN.sites[s].mae[h].rain < RN.sites[s].mae[h].persisted));
  const hb = RN.sites['14166000'].mae;
  check(better && hb[48].n > 300, 'routing rain: cross-validated, rain-scaled local inflow beats persisted local at Eugene, Coburg, Harrisburg, Jefferson and Salem 24 and 48 h ahead (Harrisburg 48 h ' + hb[48].persisted + ' → ' + hb[48].rain + ' cfs)');
}

// ---- Weather page data (scripts/weather-fetch.js, scripts/weather-geo.js -> data/weather/, data/geo/) ----
{
  const WF = require('./scripts/weather-fetch.js'), WG = require('./scripts/weather-geo.js'), WX = require('./js/weather.js'), wd = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', f), 'utf8'));
  check(WF.quantile([1, 2, 3, 4, 5], 0.5) === 3 && WF.quantile([0, 10], 0.9) === 9 && WF.agreement([1, 1.1, 0.9, 1.05]).label === 'agree' && WF.agreement([0.4, 1.4, 0.6]).label === 'split' && WF.agreement([0.02, 0.05, 0.03]).label === 'dry' && WF.agreement([1, 2]) === null,
    'weather: model agreement from the spread of the models’ totals (agree / differ / split; dry below 0.1 in; needs 3 models)');
  check(WF.ivtProxy(30, 15, 247.5) === 450 && WF.ivtProxy(30, 15, 90) === 0 && Math.round(WF.ivtProxy(30, 15, 200)) === Math.round(450 * Math.cos(47.5 * Math.PI / 180)) && WF.arLevel(300) === 'weak' && WF.arLevel(800) === 'strong' && WF.arLevel(100) === 'none',
    'weather: atmospheric-river proxy = water vapour × onshore 850 hPa wind (offshore wind counts 0); weak ≥ 250, moderate ≥ 500, strong ≥ 750');
  const ring = []; for (let i = 0; i <= 360; i += 5) ring.push([Math.cos(i * Math.PI / 180), Math.sin(i * Math.PI / 180)]); ring[ring.length - 1] = ring[0];
  const sr = WG.simplify(ring, 0.01);
  check(sr.length > 10 && sr.length < ring.length && sr[0] === ring[0] && sr[sr.length - 1] === ring[0], 'weather map: a closed ring simplifies to fewer points and stays closed');
  const R = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(__dirname, 'data', 'poolfc', 'rain-fixture.json.gz')))), vf = WF.verifyFrom(R), vj = wd('weather/verify.json');
  check(vf.leads[1].hitRate >= vf.leads[4].hitRate && vf.leads[1].heavyDays > 50 && vj.leads[1].hitRate === vf.leads[1].hitRate && /Heavy-rain days called 1 day ahead: \d+ %/.test(vj.line),
    'weather: verification of the basin rain forecast — ' + vj.line + ' (' + vj.leads[1].heavyDays + ' heavy days, ERA5 as truth)');
  const m = wd('weather/models.json'), e = wd('weather/ensemble.json'), a = wd('weather/ar.json'), h8 = wd('geo/willamette-huc8.json'), pb = wd('geo/project-basins.json');
  // December basin freezing levels sit roughly 2,000–10,000 ft (a unit slip makes them 3.3 × too high)
  const fzAll = [].concat.apply([], WX.CODES.map((c) => m.basins[c].freezingFt.filter((v) => v != null))).sort((x, y) => x - y), fzMax = fzAll[fzAll.length - 1], fzMed = fzAll[fzAll.length >> 1];
  const unitsOk = WF.unitFactor({ p: 'mm' }, 'p', 'in') === 1 / 25.4 && WF.unitFactor({ p: 'inch' }, 'p', 'in') === 1 && WF.unitFactor({ z: 'ft' }, 'z', 'ft') === 1 && WF.unitFactor({ z: 'm' }, 'z', 'ft') === 3.281 && WF.unitFactor({ z: 'furlong' }, 'z', 'ft') === null && WF.unitFactor({ w: 'km/h' }, 'w', 'm/s') === 1 / 3.6;
  const okM = unitsOk && fzMax < 15000 && fzMed > 1000 && fzMed < 10000 && WX.CODES.every((c) => { const b = m.basins[c]; return b && b.precip.length === m.hours && b.freezingFt.length === m.hours && [168, 384].indexOf(m.hours) >= 0 && Object.keys(b.models).length >= 5 && b.t72 === (b.agree72 ? b.agree72.median : b.t72); });
  const okE = WX.CODES.every((c) => { const b = e.basins[c]; return b && b.members >= 100 && b.cum.p10.length === e.hours && b.t72 && b.t72.p10 <= b.t72.p50 && b.t72.p50 <= b.t72.p90; });
  check(okM && okE && Object.keys(e.ensembles).length >= 3 && [28, 64].indexOf(a.blocks.length) >= 0 && a.blocks.every((x) => ['none', 'weak', 'moderate', 'strong', null].indexOf(x.level) >= 0) && /Open-Meteo/.test(m.src),
    'weather: models.json (6 models, hourly mean, totals = median of the models; freezing level median ' + fzMed + ' ft, max ' + fzMax + ' ft; units read from each response), ensemble.json (' + e.basins.CGR.members + ' members pooled, p10 ≤ p50 ≤ p90) and ar.json (six-hour blocks, 7 or 16 days) for all 13 basins');
  const pts = (g) => (g.type === 'Polygon' ? g.coordinates : [].concat.apply([], g.coordinates)).reduce((t, r) => t + r.length, 0);
  check(h8.features.length === 12 && h8.features.every((f) => /^1709/.test(f.properties.huc8) && pts(f.geometry) >= 20) && pb.features.length === 13 && pb.features.every((f) => pts(f.geometry) >= 10),
    'weather map: the 12 Willamette HUC-8 subbasins and the 13 drainages above the dams, simplified');
  const wfy = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'weather.yml'), 'utf8');
  check(/cron:/.test(wfy) && /weather-fetch\.js all/.test(wfy) && /commit-data\.sh[^\n]*data\/weather/.test(wfy) && typeof WX.pageData === 'function' && Math.abs(WX.groupValue(['CGR', 'BLU'], { CGR: 1, BLU: 2 }) - (WX.localArea('CGR') + 2 * WX.localArea('BLU')) / (WX.localArea('CGR') + WX.localArea('BLU'))) < 1e-9,
    'weather: weather.yml refreshes data/weather every 6 h; js/weather.js loads the page files and area-weights basin groups');
}

// ---- Forecast vintages (js/fcstvintage.js, data/forecast-archive/; alerts and brief) ----
{
  const FV = require('./js/fcstvintage.js'), AL = require('./scripts/alerts.js'), BR = require('./scripts/brief.js'), AR = require('./scripts/archive-inflow-fcst.js'), W = require('./js/weather.js');
  const HR = 3600e3, t0 = Date.UTC(2026, 11, 11, 5);
  check(FV.slotOf(t0) === Date.UTC(2026, 11, 11, 0) && FV.slotOf(Date.UTC(2026, 11, 11, 3, 59)) === Date.UTC(2026, 11, 10, 18), 'forecast vintages: issuances are grouped by 6-h model cycle (a cycle counts 4 h after its run)');
  // hourly rain series: `rate` in/h from t until t + 168 h
  const ser = (t, rate) => { const o = { t: [], p: [] }; for (let k = 1; k <= 170; k++) { o.t.push(Math.floor(t / HR) * HR + k * HR); o.p.push(rate); } return o; };
  const mk = (t, rate) => ({ CGR: ser(t, rate), BLU: ser(t, rate) });
  let a = FV.addRain(null, t0 - 24 * HR, mk(t0 - 24 * HR, 0.01));
  const a2 = FV.addRain(a.arc, t0 - 23 * HR, mk(t0 - 23 * HR, 0.05));
  a = FV.addRain(a2.arc, t0 - 6 * HR, mk(t0 - 6 * HR, 0.02));
  const old = FV.addRain({ issues: [{ slot: 0, at: t0 - 80 * HR, t0: t0 - 80 * HR, codes: { CGR: [1] } }] }, t0, mk(t0, 0.03));
  check(a.arc.issues.length === 2 && a2.added === false && old.arc.issues.length === 1 && old.added, 'forecast vintages: one issuance per cycle is stored; issuances older than ~2 days are dropped');
  const ch = FV.rainChange(a.arc, mk(t0, 0.03), ['CGR', 'BLU'], t0, 24, W.localArea);
  check(ch.now === 0.72 && ch.dayAgo === 0.24 && ch.dDay === 0.48 && ch.prev === 0.48 && ch.dPrev === 0.24 && ch.dayAgoAt === t0 - 24 * HR,
    'forecast vintages: next 24 h now 0.72 in vs 0.24 in the forecast issued 24 h ago (+0.48) and 0.48 the previous cycle — over the same hours');
  const cr = FV.addCrest(FV.addCrest(null, 'g', t0 - 12 * HR, { t: t0 + 48 * HR, stage: 13.2 }).arc, 'g', t0, { t: t0 + 40 * HR, stage: 14.1 }), cc = FV.crestChange(cr.arc, 'g');
  check(cc.stage === 14.1 && cc.prevStage === 13.2 && cc.dStage === 0.9 && FV.addCrest(cr.arc, 'g', t0, { t: 1, stage: 1 }).added === false, 'forecast vintages: NWS crest per issuance — now 14.1 ft, was 13.2');
  // alerts: an active rain event re-alerts on a material rise, notes when it eases; a flood crest re-alerts when it rises
  const cfg = AL.normalize({}).cfg, names = AL.namesFrom(H), ev = (inp, st) => AL.evaluate(inp, st, cfg, t0, names, W.localArea);
  const rain = (n24, n72) => ({ CGR: { next24: n24, next72: n72 }, BLU: { next24: n24, next72: n72 } });
  const up = ev({ rain: rain(1.2, 2.0), rainChange: { McKenzie: { h72: { dDay: 0.7 } } } }, { 'rain:McKenzie': { active: true, at: t0 - 6 * HR, next24: 1.1, next72: 1.2 } });
  const flat = ev({ rain: rain(1.2, 1.5) }, { 'rain:McKenzie': { active: true, at: t0 - 6 * HR, next24: 1.1, next72: 1.2 } });
  const eased = ev({ rain: rain(0.2, 0.6) }, { 'rain:McKenzie': { active: true, at: t0 - 6 * HR, next24: 1.1, next72: 2.3 } });
  const mu = up.msgs.find((m) => m.key === 'rain:McKenzie'), me = eased.msgs.find((m) => m.key === 'rain:McKenzie');
  check(mu && mu.title === 'McKenzie · rain forecast up' && /^Next 72h 1\.2 → 2\.0 in\nSince last alert\n\+0\.7 in vs yesterday\n\d\d:\d\d PT$/.test(mu.message) && up.state['rain:McKenzie'].next72 === 2 &&
    !flat.msgs.some((m) => m.key === 'rain:McKenzie') && me && /^Next 72h 2\.3 → 0\.6 in\n/.test(me.message) && eased.state['rain:McKenzie'].active === false && cfg.rain.riseFrac === 0.5 && cfg.rain.riseIn === 0.5,
    'alerts: a rain event re-alerts when its forecast rises ≥ 50 % and ≥ 0.5 in ("2.0 in next 72 h, up from 1.2"), and says when it eases');
  const fl = (stage) => ({ 'willamette-harrisburg': { name: 'Willamette at Harrisburg', units: 'ft', peak: { t: t0 + 40 * HR, stage, category: 'action' } } });
  const f1 = ev({ flood: fl(14.1), crestPrev: { 'willamette-harrisburg': { stage: 14.1, prevStage: 13.2 } } }, { 'flood:willamette-harrisburg': { cat: 'action', at: t0 - 12 * HR, stage: 13.2 } });
  const f0 = ev({ flood: fl(13.4) }, { 'flood:willamette-harrisburg': { cat: 'action', at: t0 - 12 * HR, stage: 13.2 } }), fm = f1.msgs.find((m) => m.key === 'flood:willamette-harrisburg');
  check(fm && fm.title === 'Harrisburg · flood crest up' && /^Crest 13\.2 → 14\.1 ft\n\w{3} \d\d:\d\d PT\nAction stage\n/.test(fm.message) && !f0.msgs.length && cfg.flood.riseFt === 0.5,
    'alerts: an active flood forecast re-alerts when the crest rises ≥ 0.5 ft ("crest now 14.1 ft … was 13.2")');
  // brief: rain change since yesterday, crest vs the previous issuance
  const bcfg = Object.assign({}, cfg, { brief: Object.assign({}, cfg.brief, { sections: ['rain', 'crests'] }) });
  const bm = BR.build({ out: {}, elev: {}, targets: {}, rain: { CGR: { past24: 0.2, next24: 1.4 }, BLU: { past24: 0.2, next24: 1.4 } }, rainChange: { McKenzie: { h24: { dDay: 0.7 } } },
    crests: [{ id: 'willamette-harrisburg', name: 'Harrisburg', stage: 14.1, units: 'ft', t: t0 + 40 * HR, category: 'action' }], crestPrev: { 'willamette-harrisburg': { prevStage: 13.2 } }, state: {} }, bcfg, t0, names, { eff: AL.eff, localArea: W.localArea });
  check(/\nMcK 0\.2 \/ 1\.4 · fcst \+0\.7\n/.test(bm.message) && /\nHarrisburg 14\.1 ft \w+ action · was 13\.2$/.test(bm.message), 'brief: the rain line says how the next 24 h moved since yesterday; crests say what the previous NWS issuance had');
  // NWRFC: latest vs previous issuance
  const ln = (i, f) => ({ c: 'FOS', lid: 'FOSO3', i, f });
  const vi = AR.vintages([ln('2026-12-09T22:29:00Z', [[6, 3000], [30, 3800], [54, 3500]]), ln('2026-12-10T23:33:00Z', [[6, 4200], [30, 6281], [54, 5000], [78, 4000]])]).FOS;
  check(vi.peak === 6281 && vi.samePeak === 4200 && vi.prevPeak === 3500 && vi.dPeak === 700 && vi.prev.length >= 1 && vi.prevIssued === Date.parse('2026-12-09T22:29:00Z'),
    'forecast vintages: NWRFC latest vs previous issuance — the new peak (6,281 cfs), and the change over the hours both cover (+700)');
  const aw = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8'), bw = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'update-bpa.yml'), 'utf8');
  check(/commit-data\.sh[^\n]*data\/alerts\/state\.json data\/forecast-archive/.test(aw) && /data\/forecast-archive\/inflow\.json/.test(bw), 'forecast vintages: the alerts and BPA workflows commit data/forecast-archive');
}

// ---- Site events to the phone (scripts/alerts-events.js; alerts.js; alerts.yml) ----
{
  const AE = require('./scripts/alerts-events.js'), AL = require('./scripts/alerts.js'), w = [];
  const ec = AE.normalizeEvents({ watch: 'yes', kinds: { power: false, bogus: true } }, w);
  check(ec.on && ec.alert && ec.watch === false && ec.kinds.power === false && ec.kinds.rain === true && w.length === 2 && AL.normalize({}).cfg.events.alert === true,
    'events to phone: config events { on, alert, watch, kinds } — bad fields keep the default with a warning; alerts on by default, watch off');
  const t = Date.UTC(2026, 11, 11, 20), snap = { at: t }, stub = () => [
    { id: 'nws:on:Winter Storm Warning|Cascades of Lane County:1797010000000', kind: 'alert', level: 'alert', title: 'Winter Storm Warning', detail: 'Cascades of Lane County until Sat 4 PM' },
    { id: 'rain:f24:CGR:2496', kind: 'rain', level: 'watch', title: 'Heavy rain ahead: Cougar', detail: '1.2 in next 24 h', entityId: 'cougar' },
    { id: 'pw:new:eweb:9', kind: 'power', level: 'alert', title: 'Outage: 300 EWEB customers', detail: 'Springfield' },
    { id: 'rel:LOP:1', kind: 'release', level: 'alert', title: 'x', detail: 'x' }];
  const cfg = { site: 'https://x/', events: AE.normalizeEvents({}, []) };
  const r1 = AE.evaluate(snap, snap, t, cfg, {}, cfg.site, stub), r2 = AE.evaluate(snap, snap, t, cfg, r1.sentKeys, cfg.site, stub);
  const rw = AE.evaluate(snap, snap, t, { site: '', events: AE.normalizeEvents({ watch: true, kinds: { power: false } }, []) }, {}, '', stub);
  check(r1.msgs.length === 2 && r1.msgs[0].priority === 5 && r1.msgs[0].key === 'event:nws:on:Winter Storm Warning|Cascades of Lane County:1797010000000' && r1.msgs[0].click === 'https://x/#/overview' && r2.msgs.length === 0 &&
    rw.msgs.map((m) => m.key.split(':')[1]).join() === 'nws,rain' && rw.msgs[1].priority === 3 && rw.msgs[1].click === '#/overview/cougar' && AE.evaluate(null, snap, t, cfg, {}, '', stub).msgs.length === 0,
    'events to phone: level alert events go out at high priority, once per event id (the page’s ids); watch events only when enabled; kinds can be switched off; release / net stay with the ntfy alerts; the first snapshot only seeds');
  // Muted dams (every per-project alert off, as GPR / DET / BCL / FOS in config.json): their basin rain / wind and nearest
  // fires are not sent; others still are
  const cfgFile = AL.normalize(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8'))).cfg, mids = AE.mutedIds(cfgFile);
  const idOf = (c) => H.projects.find((p) => p.code === c).id, stubM = () => [
    { id: 'rain:p6:1:DET:1', kind: 'rain', level: 'alert', title: 'Heavy rain: Detroit', entityId: idOf('DET') },
    { id: 'wind:GPR:warning:1', kind: 'wind', level: 'alert', title: 'Wind warning: Green Peter', entityId: idOf('GPR') },
    { id: 'fire:new:9', kind: 'fire', level: 'alert', title: 'New fire 10 mi E of Foster', entityId: idOf('FOS') },
    { id: 'rain:p6:1:CGR:1', kind: 'rain', level: 'alert', title: 'Heavy rain: Cougar', entityId: idOf('CGR') },
    { id: 'nws:on:x', kind: 'alert', level: 'alert', title: 'Winter Storm Warning' }];
  const rm = AE.evaluate(snap, snap, t, Object.assign({}, cfgFile, { site: '' }), {}, '', stubM);
  check(['GPR', 'DET', 'BCL', 'FOS'].every((c) => mids.has(idOf(c))) && mids.size === 4 && rm.msgs.map((m) => m.key).join() === 'event:rain:p6:1:CGR:1,event:nws:on:x' && rm.muted.length === 3 && AE.mutedIds(null).size === 0,
    'events to phone: events tied to a muted dam (all its alerts off: GPR / DET / BCL / FOS now) are not sent; other dams and area-wide warnings still are');
  const st = { 'event:a': { at: t - 5 * 864e5 }, 'event:b': { at: t - 864e5 }, 'release:LOP': { at: 1 } };
  check(AE.prune(st, t) === 1 && !st['event:a'] && st['event:b'] && st['release:LOP'], 'events to phone: sent event ids are kept 4 days in state.json');
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8'), gi = fs.readFileSync(path.join(__dirname, '.gitignore'), 'utf8');
  check(/actions\/cache@v4/.test(wf) && /path: \.cache\/events-snap\.json/.test(wf) && /restore-keys: events-snap-/.test(wf) && /^\.cache\/$/m.test(gi), 'events to phone: the previous snapshot lives in the Actions cache (.cache/, never committed)');
}

// ---- Weather: model run times, 6-h blocks, like-for-like "was" (scripts/weather-fetch.js, js/weather.js) ----
{
  const WF = require('./scripts/weather-fetch.js'), WX = require('./js/weather.js'), HR = 3600e3, t0 = Date.UTC(2026, 11, 11, 20);
  // hourly 0.1 in/h from t0: the first whole UTC 6-h block starts at 00Z (4 h later)
  const p = new Array(168).fill(0.1), b = WF.blocksOf(p, t0);
  check(b.start === Date.UTC(2026, 11, 12, 0) && b.v.length === 64 && WF.NBLOCK === 64 && WF.HOURS === 384 && b.v[0] === 0.6 && b.v[27] === null && b.v[63] === null &&
    WF.lastHour([1, null, 2, null, null]) === 3 && WF.lastHour([null]) === null, 'weather: 16-day horizon (384 h, 64 six-hour blocks on UTC 00/06/12/18); a block past a model\'s end is empty (null, not 0); each model\'s end hour is recorded');
  const bl = { start: b.start, models: { a: [0.6, 0.6, 0.6, 0.6], b: [1.2, 1.2, 1.2, 1.2], c: [0, 0, 0, 0], d: [0.6, null, 0.6, 0.6] } }, a0 = b.start, a1 = b.start + 24 * HR;
  check(WF.medianWindow(bl, a0, a1) === 2.4 && WX.medianWindow(bl, a0, a1) === 2.4 && WX.medianWindow(bl, a0, a0 + 12 * HR) === 1.2 && WF.medianWindow(bl, a0 + 3 * HR, a0 + 9 * HR) === null,
    'weather: "now" and "was" = the median of the models’ totals over the same whole blocks (a model missing a block is left out); page and script agree');
  const arc = { issues: [{ latestRun: t0 - 30 * HR }, { latestRun: t0 - 24 * HR }, { latestRun: t0 - 6 * HR }] };
  check(WX.wasIssue(arc, t0, 24).latestRun === t0 - 24 * HR && WX.wasIssue(arc, t0, 6).latestRun === t0 - 6 * HR && WX.wasIssue(arc, t0, 48) === null, 'weather: the run to compare with is the newest at least 6 / 24 h older than the latest run');
  const P = WF.pts(), nLoc = P.q.split('&')[0].split(',').length;
  check(nLoc === 23 && P.of('LOP').join() === P.of('DEX').join() && P.of('CGR').length === 2 && P.of('BCL').length === 2, 'weather: each query location once (LOP / DEX and DET / BCL share points): 23 locations, not 26');
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'weather', 'models.json'), 'utf8')), wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'weather.yml'), 'utf8');
  const runsOk = !m.runs || (Object.keys(m.runs).length === 6 && m.latestRun > Date.UTC(2026, 0, 1) && Object.values(m.runs).every((r) => r.init == null || r.init <= r.available));
  check(runsOk && /data\/forecast-archive\/models\.json/.test(wf), 'weather: models.json carries each model’s run (init / available) and the latest run; the workflow commits the model archive');
}

// ---- Saved reference data (js/ref.js, scripts/snapshot-ref.js, data/ref/): fallback when CWMS / USGS are down ----
{
  const RF = require('./js/ref.js'), SR = require('./scripts/snapshot-ref.js'), HD = require('./js/data.js'), RT = require('./js/ratings.js'), LVm = require('./js/cwms-levels.js');
  const dir = path.join(__dirname, 'data', 'ref'), idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')), inv = SR.inventory(), DAYr = 864e5;
  const missing = inv.filter((it) => !fs.existsSync(path.join(dir, it.file))).map((it) => it.key);
  const bad = inv.filter((it) => fs.existsSync(path.join(dir, it.file))).filter((it) => { const j = JSON.parse(fs.readFileSync(path.join(dir, it.file), 'utf8')); return !j.src || !(j.fetchedAt > 0) || SR.check(it.kind, j.data); }).map((it) => it.key);
  check(inv.length >= 95 && !missing.length && !bad.length && Object.keys(idx.items).length === inv.length,
    'saved reference data: all ' + inv.length + ' items saved (ratings, location levels, rule curves), each with its source and fetch time, each passing the sanity check' + (missing.length ? ' — missing ' + missing.join(', ') : '') + (bad.length ? ' — bad ' + bad.join(', ') : ''));
  check(SR.check('rating', { kind: '1d', xs: [1, 2], ys: [1, 2] }) && SR.check('rating', null) && SR.check('levels', { levels: {} }) && SR.check('rule', { t: [0], v: [1] }) && !SR.check('rule', { t: Array.from({ length: 400 }, (_, i) => i), v: Array(400).fill(900) }),
    'saved reference data: empty or short answers fail the sanity check (an outage never overwrites a good copy)');
  const rw = RF.ruleWindow({ t0: Date.UTC(2026, 0, 1), t: [0, 1, 2, 365], v: [10, 11, 12, 99] }, Date.UTC(2027, 0, 1), Date.UTC(2027, 0, 2));
  const rw2 = RF.ruleWindow({ t0: Date.UTC(2026, 0, 1), t: [0, 1, 2], v: [10, 11, 12] }, Date.UTC(2028, 0, 2), Date.UTC(2028, 0, 2));
  check(rw.v[0] === 99 && rw2.v[0] === 11 && RF.ruleCode('LOP.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC') === 'LOP' && RF.ruleCode('LOP.Elev-Forebay.Inst.0.0.MIXED-REV') === null,
    'saved reference data: the rule curve outside the saved span repeats the same day of another year');
  check(RF.note({ src: 'bundled', at: Date.UTC(2026, 11, 4, 20) }, 'rating') === 'Using saved rating (Dec 4)' && RF.note(null, 'rating') === '' &&
    RF.notes([['rating', { at: Date.UTC(2026, 11, 4, 20) }], ['rule curve', { at: Date.UTC(2026, 11, 2, 20) }], ['gate rating', null]]) === 'Using saved rating and rule curve (Dec 2)',
    'saved reference data: one short note names what is saved and its date');
  // Offline: every fetch fails, no browser cache -> ratings, levels and the rule curve come from data/ref.
  const realFetch = HD.http.fetchJson;
  const asked = [];
  HD.http.fetchJson = (u) => { asked.push(u); return Promise.reject(new Error('HTTP 503')); };
  HD.ref = RF; RT._clearMemory();
  const sdef = RT.cwmsDefs('storage', 'LOP')[0], gdef = Object.assign({ source: 'cwms' }, RT.cwmsDefs('outlet', 'LOP').find((d) => d.key === 'ro'));
  OFFLINE_ASYNC.push(Promise.all([RT.load(sdef, { force: true }), RT.load(gdef, { force: true }), LVm.fetchProjectLevels('CGR', { force: true }), HD.fetchCwms(HD.projects.find((p) => p.code === 'GPR').series.rule, Date.UTC(2027, 5, 1), Date.UTC(2027, 5, 10))]).then((r) => {
    HD.http.fetchJson = realFetch; delete HD.ref; RT._clearMemory();
    check(r[0].saved && r[0].saved.src === 'bundled' && r[0].data.kind === '1d' && r[0].data.xs.length > 50 && r[1].data.kind === '2d' && r[1].saved,
      'saved reference data: with CWMS down, the elevation–storage and gate ratings load from data/ref (marked saved)');
    check(r[2].saved && Object.keys(r[2].levels).length > 3 && r[3].saved && r[3].t.length >= 10 && r[3].t[0] === Date.UTC(2027, 5, 1) && r[3].v.every((v) => v > 800),
      'saved reference data: with CWMS down, location levels and the rule curve (even a future window) load from data/ref');
    check(asked.some((u) => /timeseries\?.*name=GPR\.Elev-RuleCurve/.test(u)) && asked.some((u) => /\/levels\?/.test(u)),
      'saved reference data: CWMS requests go through the shared fetch helper (the offline test reaches them even where CWMS is reachable)');
  }, (e) => { HD.http.fetchJson = realFetch; delete HD.ref; check(false, 'saved reference data: offline fallback failed — ' + e.message); }));
  const foot = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), docsJs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8'), appJs = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  check(/Weather data by Open-Meteo\.com/.test(foot) && /CC BY 4\.0/.test(foot) && /NRCS SNOTEL/.test(foot) && /Terms\./.test(docsJs) && /Saved copies/.test(docsJs) && !fs.readdirSync(dir).some((f) => /weather|meteo|nwps/i.test(f)),
    'saved reference data: sources credited (Open-Meteo CC BY 4.0 attribution, NRCS, NWS); terms on the Docs page; no Open-Meteo or forecast data saved');
  check(/saveSnap\(state\.snap\)/.test(appJs) && /savedSnap\(\)/.test(appJs) && /SNAP_KEEP = 24 \* HOUR/.test(appJs), 'board: the last good snapshot (24 h) is kept in the browser and shown at start-up, so an outage shows stale values, not an empty board');
  const rd = (id) => JSON.parse(fs.readFileSync(path.join(dir, RF.ratingFile(id)), 'utf8')).data, b1 = rd('BLU-RegOutlet.Opening,Elev-Forebay;Flow.Standard.CENWP'), b2 = rd('BLU-RegulatingOutlets.Opening,Elev-Forebay;Flow.Standard.CENWP');
  let bn = 0, bok = 0; b1.others.forEach((o, i) => { const j = b2.others.indexOf(o); if (j >= 0) b1.curves[i].xs.forEach((x, k) => { const m = b2.curves[j].xs.indexOf(x); if (m >= 0) { bn++; if (Math.abs(b2.curves[j].ys[m] - 2 * b1.curves[i].ys[k]) <= 0.6) bok++; } }); });
  check(bn > 1000 && bok === bn && RT.gateInfo('roBlu2', 'BLU').total && !RT.gateInfo('roBlu1', 'BLU').total && RT.gateInfo('spillwayGated', 'DET').n === 6 && RT.gateInfo('spillwayGated', 'FOS').n === 4 && RT.gateInfo('ro', 'FAL').n === 2,
    'outlet ratings: DET / BCL / FOS / FAL / BLU spillway gates and DET upper, FAL, BLU outlets offered; BLU 2-gate rating = 2 × 1-gate at all ' + bn + ' points (marked as covering both gates)');
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'refresh-ref.yml'), 'utf8');
  check(/cron: '\d+ \d+ \* \* \d'/.test(wf) && /node scripts\/snapshot-ref\.js/.test(wf) && /commit-data\.sh[^\n]*data\/ref/.test(wf), 'saved reference data: refreshed weekly (refresh-ref.yml), committed only on a change');
}

// Owner, Dec 2026: no alarms for now at GPR, DET, BCL, FOS (every type 'on: false' in their project block).
// unmute() gives the config as it was before, so the rule checks below still test the per-dam settings.
const MUTED = ['GPR', 'DET', 'BCL', 'FOS'];
const unmute = (c) => { const o = JSON.parse(JSON.stringify(c)); MUTED.forEach((k) => { const b = o.projects[k] || {}; Object.keys(b).forEach((t) => { delete b[t].on; }); if (k !== 'BCL') b.surge.on = true; }); return o; };

// ---- Alerts v2: per-project config, net flow, net acceleration, backtest (scripts/alerts.js, scripts/alerts-backtest.js) ----
{
  const AL = require('./scripts/alerts.js'), AB = require('./scripts/alerts-backtest.js'), HR = 3600e3;
  const cfgFile = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8')), nf = AL.normalize(cfgFile);
  const SURGE = { HCR: 300, LOP: 1000, GPR: 1500, DET: 1000, FOS: 1000, CGR: 500, FRN: 500, COT: 200, DOR: 750, FAL: 500, BLU: 750 };
  const muted = MUTED.every((k) => AL.PTYPES.every((t) => !AL.eff(nf.cfg, t, k).on));
  const nu = AL.normalize(unmute(cfgFile));
  const sudden = muted && H.projects.every((p) => { const n = AL.eff(nu.cfg, 'net', p.code), a = AL.eff(nu.cfg, 'netAccel', p.code), s = AL.eff(nu.cfg, 'surge', p.code), g = AL.eff(nu.cfg, 'gage', p.code);
    return !n.on && !a.on && g.on && (SURGE[p.code] ? s.on && s.cfs === SURGE[p.code] : !s.on); }) && H.projects.every((p) => MUTED.indexOf(p.code) >= 0 || AL.eff(nf.cfg, 'gage', p.code).on);
  check(!nf.warnings.length && sudden && AL.eff(nf.cfg, 'gage', 'FRN').negCfs === 500 && AL.eff(nf.cfg, 'gage', 'HCR').negCfs === 100 && AL.eff(nf.cfg, 'gage', 'HCR').gapHours === 4 && AL.eff(nf.cfg, 'gage', 'HCR').gapHoursHourly === 6 &&
    AL.eff(nf.cfg, 'release', 'LOP').meanHours === 24 && AL.eff(nf.cfg, 'release', 'HCR').meanHours === 1 && Object.keys(nf.cfg.rain.basins).length === 6 && AL.PTYPES.indexOf('surge') >= 0,
    'alerts v2: config — standing net / net-rate alerts off at all 13 (owner); inflow surge at the 11 dams with their own inflow (not DEX / BCL), per-dam thresholds from the year replay; gage checks at all 13; GPR / DET / BCL / FOS muted for now (owner); no warnings');
  const old = AL.normalize({ release: { pct: 0.3, cfs: 400, lookbackHours: 3, quietHours: 3 }, rain: { in24: 1.5 } }), bad = AL.normalize({ defaults: { net: { cfs: -1, on: 'yes', bogus: 1 } }, projects: { xx: {}, BLU: { net: { holdHours: 2.5 } } }, flood: { category: 'severe' } });
  check(old.cfg.defaults.release.pct === 0.3 && old.cfg.defaults.release.cfs === 400 && old.cfg.rain.in24 === 1.5 && !old.warnings.length &&
    bad.warnings.length === 6 && bad.cfg.defaults.net.cfs === 2000 && bad.cfg.defaults.net.on === false && AL.eff(bad.cfg, 'net', 'BLU').holdHours === 2 && bad.cfg.flood.category === 'action' &&
    AL.normalize(null).cfg.defaults.release.on === true && AL.normalize('junk').warnings.length === 1,
    'alerts v2: old flat config still read; bad fields fall back to defaults with a warning (never a crash)');
  // Net flow: in 240, out 350 for 2 hours -> one alert; again only after it recovers to < 50 cfs.
  const t0 = Date.UTC(2026, 11, 4, 0), ser = (vals) => ({ t: vals.map((_, i) => t0 + i * HR), v: vals });
  const cfgN = AL.normalize({ defaults: { release: { on: false }, net: { on: true, cfs: 100, holdHours: 2 } }, rain: { basins: {} } }).cfg, nm = { BLU: { name: 'Blue River', id: 'blue-river' } };
  const inp = (outs, ins, el) => ({ release: { BLU: ser(outs) }, inflow: { BLU: ser(ins) }, elev: { BLU: ser(el || outs.map((_, i) => 1340 - 0.05 * i)) } });
  const nowN = t0 + 5 * HR + 60e3;
  const n1 = AL.evaluate(inp([350, 350, 350, 350, 350, 350], [400, 380, 300, 260, 240, 238]), {}, cfgN, nowN, nm);
  const n0 = AL.evaluate(inp([350, 350, 350, 350, 350, 350], [400, 380, 300, 300, 300, 238]), {}, cfgN, nowN, nm);
  const n2 = AL.evaluate(inp([350, 350, 350, 350, 350, 350], [400, 380, 300, 260, 240, 238]), n1.state, cfgN, nowN + HR, nm);
  check(n1.msgs.length === 1 && n1.msgs[0].title === 'Blue River · net −112 cfs' && /^Net −112 cfs\nIn 238 · out 350 cfs\nDrafting 0\.05 ft\/h\n\d\d:\d\d PT$/.test(n1.msgs[0].message) && n1.state['net:BLU'].net === -112 && n0.msgs.length === 0 && n2.msgs.length === 0,
    'alerts v2: net alert after 2 h beyond ±100 cfs, with in / out and the pool trend; not repeated — got ' + (n1.msgs[0] && n1.msgs[0].message));
  const n3 = AL.evaluate(inp([350, 350, 350, 350, 350, 350, 350], [238, 238, 238, 238, 238, 310, 320]), n1.state, cfgN, nowN + HR, nm);
  check(n3.state['net:BLU'].active === false && n3.msgs.length === 0, 'alerts v2: the net alert re-arms when |net| drops below half the threshold');
  const cfgA = AL.normalize({ defaults: { release: { on: false }, netAccel: { on: true, cfsPerHour: 40, hours: 3 } }, rain: { basins: {} } }).cfg;
  const a1 = AL.evaluate(inp([350, 350, 350, 350, 350, 350], [370, 370, 370, 330, 280, 240]), {}, cfgA, nowN, nm);
  check(a1.msgs.length === 1 && a1.msgs[0].title === 'Blue River · net falling fast' && /^Net \+20 → −110 cfs\nIn 3 h\nInflow dropping\n/.test(a1.msgs[0].message) && a1.state['netAccel:BLU'].rate === -43,
    'alerts v2: net acceleration alert names the change and its cause — got ' + (a1.msgs[0] && a1.msgs[0].message));
  // Release on 24-h means: hourly peaking (0 / 3,000) is quiet; a change in the daily mean alerts.
  const peak = []; for (let i = 0; i < 60; i++) peak.push(i % 24 < 12 ? 3000 : 0);
  const step = peak.map((v, i) => (i >= 36 ? v + 1000 : v));
  const cfgR = AL.normalize({ defaults: { release: { on: true, pct: 0.2, cfs: 200, meanHours: 24 } }, rain: { basins: {} } }).cfg, nowR = t0 + 59 * HR + 60e3;
  const lop = { LOP: { name: 'Lookout Point', id: 'lookout-point' } };
  const r24a = AL.evaluate({ release: { LOP: ser(peak) } }, {}, cfgR, nowR, lop), r24b = AL.evaluate({ release: { LOP: ser(step) } }, {}, cfgR, nowR, lop);
  check(r24a.msgs.length === 0 && r24b.msgs.length === 1 && r24b.msgs[0].title === 'Lookout Point · release up' && /^Daily mean 1,500 → 2,\d{3} cfs\n\+1,\d{3} cfs\n\d\d:\d\d PT$/.test(r24b.msgs[0].message),
    'alerts v2: release on 24-h means ignores hourly peaking and catches a change in the daily mean — got ' + (r24b.msgs[0] && r24b.msgs[0].message));
  // Backtest file: per project, the shape the setup page reads.
  const bt = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'backtest.json'), 'utf8')), codes = Object.keys(bt.projects);
  check(codes.length === 13 && bt.months >= 11 && codes.every((c) => { const o = bt.projects[c]; return o.release.length >= 5 && o.net.length >= 9 && o.netAccel.length >= 10 && o.net.every((x) => x.perMonth >= 0 && x.cfs > 0) && o.suggested; }) &&
    bt.projects.LOP.release.find((x) => x.cfs === 200 && !x.meanHours).perMonth > 30 && bt.projects.LOP.release.find((x) => x.cfs === 200 && x.meanHours === 24).perMonth < 12,
    'alerts v2: backtest.json for all 13 projects (alerts per month by threshold; LOP hourly peaking > 30/mo vs < 12/mo on 24-h means)');
  const mini = { t0, out: [350, 350, 350, 350, 350, 350, 350, 350, 350, 350, 350, 350, 350, 350, 350], in: [400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 300, 230, 220, 220], elev: Array(15).fill(1340) };
  const rp = AB.replay(mini, 'BLU', AB.only('net', { cfs: 100, holdHours: 2 }), nm);
  check(rp.length === 1 && rp[0].key === 'net:BLU', 'alerts v2: the backtest replays the same rules hour by hour');
  // netFlip: filling (+350) held, then drafting (−450) held 2 h -> one alert; the first held sign is taken silently.
  const cfgF = AL.normalize({ defaults: { release: { on: false }, netFlip: { on: true, minCfs: 200, pct: 0.1, holdHours: 2, meanHours: 1, quietHours: 6 } }, rain: { basins: {} } }).cfg;
  const fo = [1650, 1650, 1650, 1650, 1650, 1650], fi = [2000, 2000, 2000, 2000, 1200, 1200];
  const f0 = AL.evaluate(inp(fo.slice(0, 4), fi.slice(0, 4)), {}, cfgF, t0 + 3 * HR + 60e3, nm);
  const f1 = AL.evaluate(inp(fo, fi), f0.state, cfgF, t0 + 5 * HR + 60e3, nm);
  const f2 = AL.evaluate(inp(fo, fi), f1.state, cfgF, t0 + 5 * HR + 120e3, nm);
  const fNone = AL.evaluate(inp(fo, fi), {}, cfgF, t0 + 5 * HR + 60e3, nm);
  check(f0.msgs.length === 0 && f0.state['netFlip:BLU'].sign === 1 && f1.msgs.length === 1 && f1.msgs[0].title === 'Blue River · now drafting' &&
    /^Out 1,650 > in 1,200 cfs\nNet −450 cfs · was filling \+350\nPool 1,339\.\d ft\n\d\d:\d\d PT$/.test(f1.msgs[0].message) && f1.state['netFlip:BLU'].sign === -1 && f2.msgs.length === 0 && fNone.msgs.length === 0 && fNone.state['netFlip:BLU'].sign === -1,
    'alerts v2: netFlip alerts once when a filling pool starts drafting (out > in, net, the earlier net); no state = taken silently — got ' + (f1.msgs[0] && f1.msgs[0].message));
  const fe = { minCfs: 200, pct: 0.1, holdHours: 2, quietHours: 6 }, pt = (h, net, out) => ({ t: t0 + h * HR, in: out + net, out, net });
  const fs1 = AL.netFlipStep([pt(1, -300, 1000), pt(2, 150, 1000)], { sign: -1, t: t0, net: -300 }, fe, t0 + 2 * HR);   // +150 < 200: not held
  const fs2 = AL.netFlipStep([pt(1, 300, 4000), pt(2, 300, 4000)], { sign: -1, t: t0, net: -300 }, fe, t0 + 2 * HR);    // 300 < 10 % of 4,000
  const fs3 = AL.netFlipStep([pt(1, 300, 1000), pt(2, 300, 1000)], { sign: -1, t: t0, net: -300, at: t0 - 2 * HR }, fe, t0 + 2 * HR);   // within quietHours
  const fs4 = AL.netFlipStep([pt(1, 300, 1000), pt(2, 300, 1000)], { sign: -1, t: t0 - 72 * HR, net: -300 }, fe, t0 + 2 * HR);   // 48-h gap: reseeded
  const fs5 = AL.netFlipStep([pt(1, 300, 1000), pt(3, 300, 1000)], { sign: -1, t: t0, net: -300 }, fe, t0 + 3 * HR);   // a missing hour
  check(!fs1.flip && fs1.state.sign === -1 && !fs2.flip && !fs3.flip && fs3.state.sign === 1 && !fs4.flip && fs4.state.sign === 1 && !fs5.flip,
    'alerts v2: netFlip needs |net| ≥ max(minCfs, pct × out) for holdHours whole hours; quiet after an alert; a 48-h gap re-seeds silently');
  const cfgM = AL.normalize({ defaults: { release: { on: true } }, projects: { FOS: { release: { on: false }, gage: { on: false } }, DET: { release: { on: false }, netFlip: { on: true } } }, rain: { basins: {} } }).cfg;
  check(AL.eff(cfgM, 'netFlip', 'BLU').on && !AL.eff(cfgM, 'netFlip', 'FOS').on && AL.eff(cfgM, 'netFlip', 'DET').on && AL.eff(AB.only('netFlip', {}), 'netFlip', 'BLU').on && !AL.eff(AB.only('net', { cfs: 100 }), 'netFlip', 'BLU').on,
    'alerts v2: netFlip is on by default but keeps a muted dam (every other type off there) muted unless set on there');
  const fcfg = AL.normalize(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8')));
  check(fcfg.warnings.length === 0 && ['GPR', 'DET', 'BCL', 'FOS', 'DEX'].every((c) => !AL.eff(fcfg.cfg, 'netFlip', c).on) && AL.eff(fcfg.cfg, 'netFlip', 'LOP').meanHours === 24 &&
    AL.eff(fcfg.cfg, 'netFlip', 'HCR').on && AL.eff(fcfg.cfg, 'netFlip', 'HCR').meanHours === 1 && AB.GRID.netFlip.length >= 5 &&
    codes.every((c) => !bt.projects[c].netFlip || bt.projects[c].netFlip.every((x) => x.perMonth >= 0 && (x.withRelease === null || (x.withRelease >= 0 && x.withRelease <= 1)))),
    'alerts v2: netFlip off at the muted dams and DEX (re-regulating), 24-h means at LOP (as its release alert); backtest rows (once re-run) with the share near release changes');
  // diverge: net 0 → −90 → −420 over 3-h windows (rate −30 → −110 cfs/h: ≥ 100 and ≥ 2× the window before) -> one alert.
  const cfgD = AL.normalize({ defaults: { release: { on: false }, netFlip: { on: false }, diverge: { on: true, cfsPerHour: 100, ratio: 2, hours: 3, direction: 'both' } }, rain: { basins: {} } }).cfg;
  const dOut = Array(7).fill(1000), dIn = [1000, 970, 940, 910, 800, 690, 580];
  const d1 = AL.evaluate(inp(dOut, dIn), {}, cfgD, t0 + 6 * HR + 60e3, nm);
  const d2 = AL.evaluate(inp(dOut, dIn), d1.state, cfgD, t0 + 6 * HR + 120e3, nm);
  const dStep = AL.evaluate(inp(dOut, [1000, 1000, 1000, 1000, 800, 700, 610]), {}, cfgD, t0 + 6 * HR + 60e3, nm);   // from rest: a surge, not an acceleration
  const dLin = AL.evaluate(inp(dOut, [1000, 900, 800, 700, 600, 500, 400]), {}, cfgD, t0 + 6 * HR + 60e3, nm);       // steady −100 cfs/h: large, not accelerating
  const dRe = AL.evaluate(inp(dOut.concat([1000, 1000, 1000]), dIn.concat([600, 590, 585])), d1.state, cfgD, t0 + 9 * HR + 60e3, nm);
  check(d1.msgs.length === 1 && d1.msgs[0].title === 'Blue River · divergence accelerating' && /^Net ±0 → −90 → −420 cfs\nRate −30 → −110 cfs\/h\nIn 580 · out 1,000 cfs\n/.test(d1.msgs[0].message) &&
    d2.msgs.length === 0 && dStep.msgs.length === 0 && dLin.msgs.length === 0 && dRe.state['diverge:BLU'].active === false && !AL.eff(AL.normalize({}).cfg, 'diverge', 'BLU').on,
    'alerts v2: diverge alerts when the net\'s rate grows ≥ 2× to ≥ 100 cfs/h (not a step from rest, not a steady rate); once, re-armed when it slows; off by default — got ' + (d1.msgs[0] && d1.msgs[0].message));
  const cfgDF = AL.normalize({ defaults: { release: { on: false }, netFlip: { on: false }, diverge: { on: true } }, rain: { basins: {} } }).cfg;
  const dFillIn = [1000, 1030, 1060, 1090, 1200, 1310, 1420];
  const dF1 = AL.evaluate(inp(dOut, dIn), {}, cfgDF, t0 + 6 * HR + 60e3, nm), dF2 = AL.evaluate(inp(dOut, dFillIn), {}, cfgDF, t0 + 6 * HR + 60e3, nm);
  const dBad = AL.normalize({ defaults: { diverge: { direction: 'up' } } }), dDr = AL.normalize({ defaults: { diverge: { direction: 'draft' } } }).cfg;
  check(cfgDF.defaults.diverge.direction === 'fill' && dF1.msgs.length === 0 && dF2.msgs.length === 1 && /^Net ±0 → \+90 → \+420 cfs\nRate \+30 → \+110 cfs\/h/.test(dF2.msgs[0].message) &&
    dBad.warnings.length === 1 && dBad.cfg.defaults.diverge.direction === 'fill' && AL.divergeStep(AL.rolling(AL.netSeries(ser(dOut), ser(dIn), t0, t0 + 6 * HR), 1), AL.eff(dDr, 'diverge', 'BLU')).hit,
    'alerts v2: diverge direction — fill (default) alerts only when inflow pulls away from outflow; draft / both; an unknown direction warns and keeps fill');
  check(codes.every((c) => !bt.projects[c].diverge || bt.projects[c].diverge.every((x) => x.perMonth >= 0 && x.ratio >= 1)) && AB.GRID.diverge.some((x) => x.cfsPerHour === 100 && x.ratio === 2 && x.hours === 3 && x.direction === 'fill'),
    'alerts v2: the backtest covers diverge, including the default (100 cfs/h, 2×, 3 h)');
  const AC = require('./js/alerts-config.js'), acfg = AC.normalize(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8')));
  check(H.projects.every((p) => AC.effective(acfg, 'project', p.code, 'netFlip').on === AL.eff(fcfg.cfg, 'netFlip', p.code).on && AC.effective(acfg, 'project', p.code, 'netFlip').meanHours === AL.eff(fcfg.cfg, 'netFlip', p.code).meanHours),
    'alert settings: the setup page shows the same netFlip on / mean hours per dam as scripts/alerts.js applies');
}

// ---- River lines for the home map (data/geo/rivers.json, scripts/rivers-geo.js) ----
{
  const RG = require('./scripts/rivers-geo.js'), rv = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'rivers.json'), 'utf8')), F = rv.features;
  const want = []; Object.keys(RG.SEG).forEach((r) => { for (let k = 1; k < RG.SEG[r].length; k++) want.push(r + ':' + RG.SEG[r][k - 1] + '>' + RG.SEG[r][k]); });
  const got = F.map((f) => f.properties.river + ':' + f.properties.from + '>' + f.properties.to);
  const codes = H.projects.map((p) => p.code), confIds = rv.confluences.map((c) => c.id), ok = (x) => /^\d{8}$/.test(x) || codes.indexOf(x) >= 0 || confIds.indexOf(x) >= 0;
  const lonlat = (c) => c[0] > -124 && c[0] < -121.9 && c[1] > 43.5 && c[1] < 45.1;
  const kmOf = (a, b) => Math.hypot((b[0] - a[0]) * 80.2, (b[1] - a[1]) * 111.2);
  // each segment starts where the one before it on the same river ends; confluence ends sit on the listed point
  const joined = F.every((f, i) => { const pv = F[i - 1]; return !pv || pv.properties.river !== f.properties.river || kmOf(pv.geometry.coordinates[pv.geometry.coordinates.length - 1], f.geometry.coordinates[0]) < 0.2; });
  const atConf = F.every((f) => ['from', 'to'].every((k) => { const id = f.properties[k], c = rv.confluences.find((x) => x.id === id); if (!c) return true; const cs = f.geometry.coordinates, e = k === 'from' ? cs[0] : cs[cs.length - 1]; return kmOf(e, [c.lon, c.lat]) < 0.3; }));
  const size = fs.statSync(path.join(__dirname, 'data', 'geo', 'rivers.json')).size;
  check(rv.type === 'FeatureCollection' && got.join() === want.join() && F.length === 33 && F.every((f) => f.geometry.type === 'LineString' && f.geometry.coordinates.length >= 2 && f.geometry.coordinates.every(lonlat) && ok(f.properties.from) && ok(f.properties.to)) &&
    rv.confluences.length === 9 && joined && atConf && size <= 60 * 1024 && codes.every((c) => F.some((f) => f.properties.from === c || f.properties.to === c)),
    'rivers.json: 33 river segments (13 rivers) split at every dam, gauge and confluence, lon / lat LineStrings that join end to end, 9 confluence points, every project on a line, ≤ 60 KB (' + (size / 1024).toFixed(1) + ' KB)');
  const mi = (r, a, b) => { const f = F.find((x) => x.properties.river === r && x.properties.from === a && x.properties.to === b); return f && f.properties.km * 0.6214; };
  check(Math.abs(mi('nsan', '14183000', 'c:nsan-ssan') + mi('san', 'c:nsan-ssan', '14189000') - 27.9) < 1.5 && Math.abs(mi('mf', 'DEX', '14152000') - 8) < 1.5,
    'rivers.json: lengths agree with the routing distances (Mehama → Jefferson ~27.9 mi, Dexter → Jasper ~8 mi)');
}

// ---- Headwater stems above the dams and river labels (data/geo/headwaters.json, rivers.json labels) ----
{
  const RG = require('./scripts/rivers-geo.js'), hw = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'headwaters.json'), 'utf8')), rv = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'rivers.json'), 'utf8'));
  const F = hw.features, codes = H.projects.map((p) => p.code), kmOf = (a, b) => Math.hypot((b[0] - a[0]) * 80.2, (b[1] - a[1]) * 111.2);
  const damsFed = ['HCR', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'GPR', 'FOS'];
  // a stem ends at its dam (the start of that dam's first river segment) or at its listed confluence
  const startOf = (code) => { const f = rv.features.find((x) => x.properties.from === code); return f && f.geometry.coordinates[0]; };
  const ends = F.every((f) => { const cs = f.geometry.coordinates, e = cs[cs.length - 1], to = f.properties.to, c = hw.confluences.concat(rv.confluences).find((x) => x.id === to), at = c ? [c.lon, c.lat] : startOf(to); return at && kmOf(e, at) < 2; });
  check(F.length === 13 && F.every((f) => /^hw:[a-z-]+$/.test(f.properties.from) && f.geometry.coordinates.length >= 5 && f.properties.km >= 15 && f.properties.km <= 60 && (f.properties.inflowOf == null ? f.properties.river === 'mck' : codes.indexOf(f.properties.inflowOf) >= 0)) &&
    damsFed.every((c) => F.some((f) => f.properties.to === c && f.properties.inflowOf === c)) && hw.confluences.length === 2 && ends && fs.statSync(path.join(__dirname, 'data', 'geo', 'headwaters.json')).size <= 40 * 1024,
    'headwaters.json: the inflow stem above each of the 10 head dams (15–60 km, ending at the dam) plus the upper McKenzie, Breitenbush and Quartzville; inflowOf names the dam');
  const L = rv.labels || [];
  check(L.length === Object.keys(RG.NAMES).length && L.every((l) => l.name && l.angle >= -90 && l.angle <= 90 && l.lon > -124 && l.lon < -121.7 && l.lat > 43.4 && l.lat < 45.1) && L.find((l) => l.river === 'mck').name === 'McKenzie',
    'rivers.json: one label anchor per river ({ river, name, lon, lat, angle within ±90° })');
}

// ---- Gauge positions and gauged tributaries (data/geo/gauges.json, tributaries.json) ----
{
  const RT = require('./js/routing.js'), RG = require('./scripts/rivers-geo.js'), G = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'gauges.json'), 'utf8')).gauges;
  const T = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'tributaries.json'), 'utf8')), rv = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'rivers.json'), 'utf8'));
  const segIds = []; rv.features.forEach((f) => [f.properties.from, f.properties.to].forEach((x) => { if (/^\d{8}$/.test(x)) segIds.push(x); }));
  const kmOf = (a, b) => Math.hypot((b[0] - a[0]) * 80.2, (b[1] - a[1]) * 111.2);
  // every gauge that a river segment starts or ends at sits on that end
  const onEnds = rv.features.every((f) => ['from', 'to'].every((k) => { const id = f.properties[k]; if (!/^\d{8}$/.test(id)) return true; const cs = f.geometry.coordinates, e = k === 'from' ? cs[0] : cs[cs.length - 1]; return kmOf(e, [G[id][1], G[id][0]]) < 1.5; }));
  check(Object.keys(RT.SITES).concat(segIds).every((id) => G[id] && G[id][0] > 43.4 && G[id][0] < 45.1 && G[id][1] > -124 && G[id][1] < -121.7 && typeof G[id][2] === 'string') && onEnds,
    'gauges.json: [lat, lon, name] for every routing site (tributaries and the Lebanon canal included) and every gauge on the river lines, which sit on their segment ends');
  const tribs = Object.keys(RG.TRIBS);
  check(T.features.length === tribs.length && T.features.every((f) => tribs.indexOf(f.properties.gauge) >= 0 && f.properties.name && f.properties.km > 5 && f.properties.km < 60 && T.confluences.some((c) => c.id === f.properties.to) &&
    f.geometry.coordinates.some((c) => kmOf(c, [G[f.properties.gauge][1], G[f.properties.gauge][0]]) < 1.5)),
    'tributaries.json: a stem for each gauged tributary of the routing model (not the canal), through its gauge to its confluence');
}

// ---- Flow ranges for the map's river marks (data/geo/flowrange.json, scripts/flowrange.js) ----
{
  const FR = require('./scripts/flowrange.js'), fr = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'flowrange.json'), 'utf8')), R = fr.ranges;
  const G = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'gauges.json'), 'utf8')).gauges, codes = H.projects.map((p) => p.code);
  const ok = (r) => Array.isArray(r) && r.length === 2 && r[0] >= FR.FLOOR && r[1] > r[0] * 1.5;
  check(Object.keys(G).every((id) => ok(R[id])) && codes.every((c) => ok(R[c]) && ok(R['in:' + c])) && Object.keys(R).length === Object.keys(G).length + 26 &&
    R['14191000'][1] > R['14174000'][1] && R['14174000'][1] > R['14166000'][1] && R['14158050'][0] === R['14152000'][0] + R['14157500'][0] && R['in:BLU'][0] >= R.BLU[0] / 2,
    'flowrange.json: [p1, p99] cfs for every gauge, each dam\'s release and inflow (ranges grow down the mainstem; Eugene = Jasper + Goshen; small-pool inflow floored at the release p1)');
  check(codes.every((c) => fr.p50 && fr.p50['in:' + c] > R['in:' + c][0] && fr.p50['in:' + c] < R['in:' + c][1] && fr.p50[c] > 0), 'flowrange.json: median daily inflow / release per dam (p50, inside its p1–p99), the glance snapshot\'s typical inflow');
  const dm = FR.dailyMeans({ t0: Date.UTC(2020, 0, 1), dt: 6 * 3600e3, v: [1, 2, 3, 4, 10, null, null, null, 5, 5] });
  check(dm.join() === '2.5,5' && FR.range(Array(200).fill(0).map((_, i) => i - 50)).join() === '10,148', 'flowrange: daily means need half a day of values; percentiles of positive values, floored at 10 cfs');
}

// ---- Phone notification layout (scripts/ntfy-format.js, scripts/ntfy-samples.js) ----
{
  const NF = require('./scripts/ntfy-format.js'), NS = require('./scripts/ntfy-samples.js'), all = NS.samples();
  const types = all.map((x) => x.type), need = ['release', 'surge', 'surge (steep)', 'gage (jump, no rain)', 'gage (negative)', 'gap', 'gap back', 'poolfc', 'mainstemFc', 'rain', 'rain up', 'rain eased', 'flood', 'flood crest up', 'event', 'brief'];
  const wide = all.filter((x) => NF.longest(x.message) > NF.WIDTH || x.title.length > NF.WIDTH).map((x) => x.type);
  const timed = all.filter((x) => x.type !== 'brief').every((x) => /\n\d\d:\d\d PT$/.test(x.message));
  const site = all.filter((x) => x.type !== 'event' && x.type !== 'brief').every((x) => / · /.test(x.title));
  check(need.every((t) => types.indexOf(t) >= 0) && !wide.length && timed && site && !all.some((x) => /\(gage\?\)|\(data feed\?\)|basin average|\(was /.test(x.message)),
    'ntfy layout: every message type has a "<site> · <what>" title and one short fact per line (≤ ' + NF.WIDTH + ' characters), the time last; no method notes' + (wide.length ? ' — too wide: ' + wide.join(', ') : ''));
  check(NF.dur(45 * 60e3) === '45 min' && NF.dur(90 * 60e3) === '1.5 h' && NF.dur(26 * 3600e3) === '26 h' && NF.wrap('No inflow: ', ['Hills Creek', 'Lookout Point', 'Cougar', 'Dorena']).every((l) => l.length <= 40) &&
    NF.signed(-862) === '−862' && NF.minus(-100) === '−100' && NF.time(Date.UTC(2026, 11, 10, 15, 15)) === '07:15 PT', 'ntfy layout: helpers (durations, wrapped lists, signs, Pacific time)');
}

// ---- Basins: the Willamette default and the Rogue (js/data.js basins, js/basins/rogue.js) ----
{
  const D = require('./js/data.js'), RB = require('./js/basins/rogue.js');
  const W0 = D.basins.willamette;
  check(D.projects.length === 13 && D.stations.length === 12 && W0.projects === D.projects && W0.stations === D.stations && W0.basinMap === D.basinMap && D.basin() === W0 && D.basin('rogue') === RB &&
    D.usgsSites().join() === D.usgsSites(W0).join() && D.usgsUrl(7) === D.usgsUrl(7, null, W0) && D.projects.every((p) => p.office === 'NWDP' && /office=NWDP&name=/.test(p.apiUrl)) &&
    D.projects.find((p) => p.code === 'DET').series.inflow.name === 'DET.Flow-In.Ave.1Hour.6Hours.CBT-COMPUTED-REV' && D.projects.find((p) => p.code === 'LOP').series.out.name === 'LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV' &&
    D.usgsSites().indexOf(RB.stations[0].site) < 0 && D.projects.every((p) => ['LOS', 'APP'].indexOf(p.code) < 0),
    'basins: the Willamette stays the default and unchanged (13 projects, 12 gauges, its series, USGS sites and map); loading the Rogue adds nothing to it');
  let dup = false; try { D.registerBasin({ id: 'rogue', stations: [], projects: [] }); } catch (e) { dup = true; }
  check(dup && Object.keys(D.basins).join() === 'willamette,rogue', 'basins: a basin id can be registered once');
  const vb = RB.basinMap.viewBox, inMap = (m) => m && m.x >= 0 && m.x <= vb[2] && m.y >= 0 && m.y <= vb[3];
  const sites = RB.stations.map((s) => s.site), los = RB.projects[0], app = RB.projects[1];
  check(RB.id === 'rogue' && RB.office === 'NWDP' && RB.dataDir === 'data/rogue/' && RB.BOARD_ORDER.join() === 'LOS,APP' && RB.projects.map((p) => p.code).join() === 'LOS,APP' &&
    RB.projects.every((p) => p.kind === 'reservoir' && p.series.elev.name === p.code + '.Elev-Forebay.Inst.0.0.MIXED-REV' && p.series.inflow.name === p.code + '.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV' &&
      p.series.out.name === p.code + '.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV' && p.series.stor.name === p.code + '.Stor.Inst.0.0.MIXED-COMPUTED-REV' && p.series.rule.name === p.code + '.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC' &&
      p.cons.elevBottom < p.cons.elevTop && p.cons.storBottom < p.cons.storTop && /^\d{8}$/.test(p.lake) && inMap(p.map) && p.minRelease && p.minRelease.approx) &&
    los.lake === '14335040' && app.lake === '14361900' && los.gage === null && los.tempGage.site === '14335072' && app.gage.site === '14362000' && RB.ramping === null && RB.routing === null &&
    sites.length === 10 && new Set(sites).size === 10 && sites.every((x) => /^14\d{6}$/.test(x)) && RB.stations.every((s) => s.kind === 'river' && inMap(s.map) && s.params.indexOf('tempC') >= 0) &&
    RB.controlPoints.length === 9 && RB.controlPoints.every((c) => sites.indexOf(c[0]) >= 0 || RB.projects.some((p) => p.lake === c[0])) && RB.stations.filter((s) => s.nws).every((s) => RB.controlPoints.some((c) => c[2] === s.nws && c[0] === s.site)) &&
    Object.keys(RB.rain).every((k) => RB.rain[k].area > 0 && RB.rain[k].pts.every((q) => q[0] > 41.9 && q[0] < 43 && q[1] > -124.2 && q[1] < -122.2)) &&
    RB.wetdry.subs.map((x) => x.code).join() === 'UPR,APP,MID' && RB.basinMap.rivers.some((r) => r.main) && D.usgsSites(RB).length === 12,
    'Rogue: Lost Creek and Applegate with the publicly readable CWMS series (pool, inflow, outflow, storage, rule curve), conservation limits, lake gauges, approximate minimum releases; 10 gauges with flow, stage and temperature on the schematic map; 9 NWPS points; rain points in the basin; no published ramping or travel times');
  const rt = (c) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ref', 'ratings', c + '.Elev-Forebay_Stor.Standard.CENWP.json'), 'utf8')).data;
  const at = (r, x) => { for (let i = 1; i < r.xs.length; i++) if (r.xs[i] >= x) { const a = (x - r.xs[i - 1]) / (r.xs[i] - r.xs[i - 1]); return r.ys[i - 1] + a * (r.ys[i] - r.ys[i - 1]); } return null; };
  check(RB.projects.every((p) => Math.abs(at(rt(p.code), p.cons.elevBottom) - p.cons.storBottom) < 2 && Math.abs(at(rt(p.code), p.cons.elevTop) - p.cons.storTop) < 2) &&
    ['LOS', 'APP'].every((c) => fs.existsSync(path.join(__dirname, 'data', 'ref', 'rule', c + '.json')) && fs.existsSync(path.join(__dirname, 'data', 'ref', 'levels', c + '.json'))),
    'Rogue: conservation storage limits match the saved CWMS elevation–storage ratings; rule curves and location levels saved in data/ref');
  {
    const RT = require('./js/ratings.js'), raw = { 'simple-rating': { 'rating-spec-id': 'X', 'units-id': 'ft;ac-ft', 'effective-date': '2020-01-01T00:00:00Z',
      'rating-points': { point: [{ ind: 1546.5, dep: 0.000128 }].concat(Array.from({ length: 12 }, (_, i) => ({ ind: 1546.6 + i, dep: 1.3e-8 + i * 100 }))) } } };
    const xs = Array.from({ length: 13 }, (_, i) => i + 1), up = Array.from({ length: 12 }, (_, i) => i + 1);
    const pr = RT.parseCwms(raw), dip = RT.trimLeading(xs, [0, 5, 3].concat(up.slice(0, 10).map((v) => v + 10))), los = rt('LOS');
    check(pr.xs[0] === 1546.6 && pr.ys.length === 12 && dip.dropped === 0 && RT.inverse(xs, [99].concat(up), 2.5).x === 3.5 && RT.inverse(xs, [0, 5, 3].concat(up.slice(0, 10).map((v) => v + 10)), 4).notMonotonic &&
      los.ys.every((v, i) => !i || v >= los.ys[i - 1]) && Math.abs(RT.inverse(los.xs, los.ys, 197030.58).x - 1778.88) < 0.01,
      'ratings: leading points that break the rise are dropped (CWMS Lost Creek storage starts with a stray 0.000128 ac-ft at 1546.5 ft), on parse and in inverse(); a later dip is still refused; the saved Lost Creek table is monotonic (197,031 ac-ft → 1778.88 ft)');
  }
  const CP = require('./scripts/controlpoints.js'), BG = require('./scripts/basin-glance.js'), BGeo = require('./scripts/basin-geo.js');
  const tg = CP.target('rogue'), tw = CP.target();
  const om = [{ hourly: { time: ['2026-12-23T12:00', '2026-12-23T13:00', '2026-12-25T13:00'], precipitation: [0.1, 0.2, 0.5] } }, { hourly: { time: ['2026-12-23T12:00'], precipitation: [0.3] } }];
  const rn = BG.rainNext({ X: { pts: [[1, 1], [2, 2]], area: 5 } }, om, Date.UTC(2026, 11, 23, 12));
  check(tg.points === RB.controlPoints && /data\/rogue\/forecast\/controlpoints\.json$/.test(tg.out) && /data\/forecast\/controlpoints\.json$/.test(tw.out) && tw.points === CP.POINTS &&
    rn.X.next24 === 0.3 && rn.X.next72 === 0.6 && BG.AREAS.rogue.test('Josephine County') && !BG.AREAS.rogue.test('Curry County Coast') && BGeo.GEO.rogue.outlet === '14372300' &&
    RB.stations.concat(RB.projects).every((x) => x.ll && x.ll[0] > 41.9 && x.ll[0] < 42.9 && x.ll[1] > -124.2 && x.ll[1] < -122.5) && (() => {
      const mn = [], tb = []; for (let i = 0; i <= 100; i++) mn.push([-123 + i * 0.01, 42.5]); for (let i = 0; i <= 20; i++) tb.push([-122.6, 42.7 - i * 0.01]);
      const r = BGeo.reaches({ m: mn, t: tb }, [['m', 'M', '', 0, 0, ['D', 'g1', 'c:t-m', 'mouth:m']], ['t', 'T', '', 0, 0, ['20000000', 'c:t-m']]], { D: [-122.95, 42.5], g1: [-122.7, 42.5], 20000000: [-122.6, 42.65] }, {});
      return r.feats.map((f) => f.properties.from + '>' + f.properties.to).join() === 'hw:m>D,D>g1,g1>c:t-m,c:t-m>mouth:m,hw:t>20000000,20000000>c:t-m' && r.feats[0].properties.inflowOf === 'D' && !r.feats[4].properties.inflowOf &&
        r.confluences[0].lon === -122.6 && Math.abs(r.feats[1].properties.km - 20.5) < 0.2;
    })(),
    'Rogue feeds: forecast points to data/rogue/forecast/ (Willamette file unchanged), rain next 24 / 72 h averaged over the points, NWS alerts for the inland basin only, outline above Agness; lat / lon on every gauge and dam; reaches split at dams, gauges and confluences');
  const al = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8'), wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'wetdry.yml'), 'utf8');
  check(/- name: Rogue forecasts and glance\n\s+timeout-minutes: 4\n\s+continue-on-error: true/.test(al) && /^    timeout-minutes: 15$/m.test(al) && /weather-fetch\.js models --basin rogue/.test(fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'weather.yml'), 'utf8')) && /controlpoints\.js --basin rogue/.test(al) && /basin-glance\.js --basin rogue/.test(al) && /commit-data\.sh[^\n]*data\/rogue/.test(al) && /wetdry\.js --basin rogue/.test(wf) && /data\/rogue\/wetdry/.test(wf) &&
    !fs.existsSync(path.join(__dirname, '.github', 'workflows', 'rogue-bootstrap.yml')),
    'Rogue feeds: forecast points and glance every alerts run (own 4-min limit, a failure never blocks the Willamette commit), wet / dry daily, committed under data/rogue');
  const RD = path.join(__dirname, 'data', 'rogue');
  if (fs.existsSync(path.join(RD, 'glance.json'))) {
    const g = require('./test/glance-fixture.js').glance('data/rogue/glance.json'), c = JSON.parse(fs.readFileSync(path.join(RD, 'forecast', 'controlpoints.json'), 'utf8'));
    const wd = JSON.parse(fs.readFileSync(path.join(RD, 'wetdry', 'latest.json'), 'utf8')), rv = JSON.parse(fs.readFileSync(path.join(RD, 'geo', 'rivers.json'), 'utf8')), bs = JSON.parse(fs.readFileSync(path.join(RD, 'geo', 'basin.json'), 'utf8'));
    check(Object.keys(g).filter((k) => ['rainAt', 'provenance', 'disclaimer'].indexOf(k) < 0).join() === 'generated,newest,dams,gauges,rain,alerts,schedule,nws,wetdry,basin' && Object.keys(g.rain).length === 3 && g.basin === 'rogue' && g.dams.map((d) => d.code).join() === 'LOS,APP' && g.gauges.length === 10 &&
      Object.keys(g.dams[0]).join() === 'code,name,pool,ftHr,target,vsTarget,inflow,inflowSrc,inflowT,outflow,outflowT,net,netTypical,t,muted' && g.dams.every((d) => d.pool > 1700 && d.target > 1800) &&
      Object.keys(c.points).length === 9 && c.points['14361500'].thresholds && c.points['14361500'].thresholds.minor.stage === 20 && wd.subs.map((x) => x.code).join() === 'UPR,APP,MID' && wd.basin.name === 'Rogue above Grants Pass' &&
      bs.features[0].geometry.coordinates[0].length > 50,
      'Rogue data: glance.json in the Willamette shape (2 dams with rule-curve targets, 10 gauges), NWPS points with flood categories (Grants Pass minor 20 ft), wet / dry for 3 sub-basins, basin outline');
    const pb = fs.existsSync(path.join(RD, 'geo', 'project-basins.json')) ? JSON.parse(fs.readFileSync(path.join(RD, 'geo', 'project-basins.json'), 'utf8')) : null;
    const md = fs.existsSync(path.join(RD, 'weather', 'models.json')) ? JSON.parse(fs.readFileSync(path.join(RD, 'weather', 'models.json'), 'utf8')) : null;
    const reach = rv.features.filter((f) => !/^hw:/.test(f.properties.from)), hw = rv.features.filter((f) => /^hw:/.test(f.properties.from));
    const nodes = new Set(reach.map((f) => f.properties.from).concat(reach.map((f) => f.properties.to)));
    check(['LOS', 'APP', '14335072', '14337600', '14338000', '14339000', '14359000', '14361500', '14362000', '14366000', '14369500', '14372300', 'c:elk-rogue', 'c:applegate-rogue', 'mouth:rogue'].every((n) => nodes.has(n)) &&
      reach.every((f) => f.properties.km > 0 && f.geometry.coordinates.length >= 2) && hw.some((f) => f.properties.inflowOf === 'LOS') && hw.some((f) => f.properties.inflowOf === 'APP') &&
      rv.confluences.length === 2 && rv.labels.length === 3 && pb && pb.features.map((f) => f.properties.code).join() === 'LOS,APP,MID' && pb.features[2].geometry.coordinates.length === 3 &&
      md && Object.keys(md.basins).join() === 'LOS,APP,MID' && md.basins.LOS.precip.length === md.hours,
      'Rogue geo / weather: river reaches split at both dams, the 10 gauges and 2 confluences (from / to / km, headwaters as dam inflow), labels; drainages LOS / APP / MID (MID with the dams\' drainages as holes); models.json keyed LOS / APP / MID');
  }
}

// ---- Reservoir outlines (scripts/lakes-geo.js -> data/geo/lakes.json, data/rogue/geo/lakes.json) ----
{
  const D = require('./js/data.js'), RB = require('./js/basins/rogue.js'), LG = require('./scripts/lakes-geo.js'), RG = require('./scripts/rivers-geo.js');
  const lk = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
  const W = lk('data/geo/lakes.json'), R = lk('data/rogue/geo/lakes.json');
  const ring = (g) => (g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0][0]);
  const inside = (pt, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const near = (f, ll) => ring(f.geometry).some((p) => Math.abs(p[0] - ll[1]) < 0.03 && Math.abs(p[1] - ll[0]) < 0.03);
  const ok = (fc, projects, llOf) => fc.features.length === projects.length && fc.features.map((f) => f.properties.code).join() === projects.map((p) => p.code).join() &&
    fc.features.every((f) => { const p = projects.find((x) => x.code === f.properties.code); return f.properties.name && f.properties.project === p.name && f.properties.fullPoolFt === LG.fullPool(p) && f.properties.fullPoolFt > 300 &&
      f.properties.areaSqMi > 0.1 && f.properties.areaSqMi < 15 && ring(f.geometry).length >= 8 && near(f, llOf(p)); });
  check(ok(W, D.projects, (p) => RG.DAMS[p.code]) && ok(R, RB.projects, (p) => p.ll) && !inside([-123.0, 44.0], ring(W.features[0].geometry)) &&
    W.features.find((f) => f.properties.code === 'GPR').properties.name === 'Green Peter Lake' && W.features.find((f) => f.properties.code === 'DEX').properties.fullPoolFt === 695 &&
    W.features.find((f) => f.properties.code === 'FAL').properties.fullPoolFt === 830 && R.features[0].properties.fullPoolFt === 1872 && fs.statSync(path.join(__dirname, 'data/geo/lakes.json')).size < 80 * 1024 &&
    !fs.existsSync(path.join(__dirname, '.github', 'workflows', 'lakes-bootstrap.yml')),
    'reservoir outlines: one NHD lake polygon per dam (13 Willamette + Lost Creek, Applegate) at its dam, with the lake name, the dam, full pool (top of conservation; power pool at Dexter / Big Cliff; CWMS levels at Fall Creek / Blue River) and area; < 80 KB');
  const fx = (n, a) => ({ attributes: { gnis_name: n, areasqkm: a } });
  check(LG.pick('DET', 'Detroit', [fx('Big Cliff Reservoir', 9), fx('Detroit Lake', 14)]).attributes.gnis_name === 'Detroit Lake' && LG.pick('GPR', 'Green Peter', [fx(null, 1), fx(null, 15)]).attributes.areasqkm === 15,
    'reservoir outlines: the lake named for the dam wins, else the largest waterbody near it');
}

// ---- Forecast vs reality log (js/fcstlog.js, scripts/fcst-log.js -> data/fcst-log/) ----
// ---- History workflows over the new year: years computed, January finishes the year just ended ----
{
  const wf = (f) => fs.readFileSync(path.join(__dirname, '.github', 'workflows', f), 'utf8');
  const bad = ['fcst-history.yml', 'fcst-history-nwm.yml', 'usgs-hourly-history.yml'].filter((f) => { const w = wf(f);
    return /year: \[\d/.test(w) || !/fromJSON\(needs\.plan\.outputs\.years\)/.test(w) || !/seq 20\d\d \$\(date -u \+%Y\)/.test(w) || !/date -u \+%m\)" = 01/.test(w); });
  check(!bad.length, 'history workflows (forecast rain, NWM, USGS hourly): no hardcoded year list; the current-year run also finishes last year in January' + (bad.length ? ' — ' + bad.join(', ') : ''));
}

// ---- Fish counts over the new year (scripts/fish-fetch.js summaryYear; dart per year) ----
{
  const FF = require('./scripts/fish-fetch.js'), src = fs.readFileSync(path.join(__dirname, 'scripts', 'fish-fetch.js'), 'utf8');
  check(FF.summaryYear({ 2025: { last: '2025-12-30' }, 2026: { last: '2026-12-29' }, 2027: { last: null } }) === 2026 && FF.summaryYear({ 2026: { last: '2026-12-29' }, 2027: { last: '2027-01-03' } }) === 2027 &&
    FF.summaryYear({ 2027: { last: null } }) === null && /try \{ d = parseDart\(/.test(src) && /no data yet/.test(src),
    'fish counts: the summary stays on the latest year with a counted day (a new year with no count yet does not replace it); one year failing (DART has no table for the new year on 1 Jan) does not stop the others or the summary');
}

// ---- Forecast log verification across a month / year boundary (scripts/fcst-log.js monthsSpan) ----
{
  const FL = require('./scripts/fcst-log.js'), src = fs.readFileSync(path.join(__dirname, 'scripts', 'fcst-log.js'), 'utf8');
  check(FL.monthsSpan(Date.UTC(2026, 10, 22), Date.UTC(2027, 0, 1, 12)).join() === '2026-11,2026-12,2027-01' && FL.monthsSpan(Date.UTC(2026, 5, 3), Date.UTC(2026, 5, 20)).join() === '2026-06' &&
    FL.monthsSpan(Date.UTC(2026, 0, 31), Date.UTC(2026, 2, 1)).join() === '2026-01,2026-02,2026-03' && /months = monthsSpan\(now - 40 \* DAY, now\)/.test(src),
    'forecast log verification reads every month of its window (on 1 Jan: Nov, Dec and Jan; the 40-day window no longer skips the month in between)');
}
{
  const F = require('./js/fcstlog.js'), L = require('./scripts/fcst-log.js'), HR = 3600e3, B6 = 6 * HR, s0 = Date.UTC(2026, 11, 20, 0);
  const bl = F.blocks(new Array(30).fill(0.1), s0 - 2 * HR, 4, 'sum');
  check(bl.start === s0 && bl.v.join() === '0.6,0.6,0.6,0.6' && F.medianBlocks({ a: [1, 0], b: [3, 0], c: [2, 5] }).join() === '2,0' &&
    F.cumBlocks([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2], s0, s0, 2).join() === '0.6,0.6' && F.blockStart(s0 + 7 * HR) === s0 + B6,
    'forecast log: 6-h blocks on UTC 00/06/12/18 (whole blocks only), the models\' median block by block, ensemble percentile curves differenced on the same blocks');
  const run = { cycle: s0 - HR, start: s0, v: new Array(12).fill(0.3) }, obs = { start: s0 - B6, v: [0].concat(new Array(12).fill(0.05)) };
  const vr = F.verifyRain([run], obs), wet = F.verifyRain([{ cycle: 1, start: s0, v: new Array(12).fill(0) }], { start: s0, v: new Array(12).fill(0.3) });
  check(vr.leads[24].n === 1 && vr.leads[24].fcst === 1.2 && vr.leads[24].obs === 0.2 && vr.leads[24].bias === 6 && vr.leads[72].mae === 1 && vr.busts.length === 1 && vr.busts[0].fcst === 1.2 &&
    wet.misses.length === 1 && wet.busts.length === 0 && F.verifyRain([run], { start: s0, v: [0.1] }).leads[24].n === 0,
    'forecast log: rain verified on lead windows (24 h = blocks 0–3, 48 h, 72 h) against the observed blocks: totals, bias (forecast / observed), mean abs. error; busts (≥ 1 in forecast, ≤ 0.4 in observed) and misses; windows with a missing block skipped');
  const iss = [{ issued: s0, t: [s0 + 24 * HR, s0 + 48 * HR, s0 + 72 * HR], v: [1100, 1000, 900] }], fo = { start: s0, v: new Array(16).fill(1000) };
  const vf = F.verifyFlow(iss, fo), bm = L.blockMeans([s0 + HR, s0 + 2 * HR, s0 + 3 * HR, s0 + 7 * HR], [100, 200, 300, 400], s0, s0 + 12 * HR);
  check(vf[24].bias === 1.1 && vf[24].mape === 0.1 && vf[48].bias === 1 && vf[72].mape === 0.1 && vf[72].n === 1 && bm.v.join() === '200,' && bm.start === s0,
    'forecast log: inflow / river flow forecasts verified at the step nearest issue + lead against the observed 6-h mean (bias, mean abs. % error); readings → 6-h means (≥ 3 hours covered)');
  const recs = L.rainRecords('willamette', { latestRun: 5, generated: '2026-12-20T00:00:00Z', basins: { HCR: { blocks: { start: s0, models: { a: [1, 2], b: [3, 4] } } } } }, null);
  const pr = L.poolRecords({ issuedAt: '2026-12-20T08:00:00Z', schedule: { t0: s0, projects: [{ code: 'HCR', expect: { E: [1, 2], O: [3, 4] }, inflowMean: 1234.5, inflowSrc: 'NWRFC forecast' }, { code: 'DEX' }] } });
  const long = L.rainRecords('willamette', { latestRun: 6, generated: '2026-12-20T00:00:00Z', basins: { HCR: { blocks: { start: s0, models: { a: new Array(64).fill(0.1) } } } } }, null);
  check(long[0].med.length === 28, 'forecast log: the rain log keeps 7 days (28 blocks) per run though the forecast runs 16 days');
  check(recs.length === 1 && recs[0].med.join() === '2,3' && recs[0].cycle === 5 && recs[0].ens === null && pr.length === 1 && pr[0].c === 'HCR' && pr[0].inflowMean === 1235 && pr[0].issued === Date.parse('2026-12-20T08:00:00Z') &&
    pr[0].target === null && pr[0].inflow72 === null && L.poolRecords({ issuedAt: '2026-12-20T08:00:00Z', schedule: { t0: s0, projects: [{ code: 'X', expect: { E: [1] }, target: 1500, targetWhy: 'rule', release24: 900, inflow72: 1200, release72: 950 }] } })[0].release72 === 950 &&
    F.cycleAt([{ cycle: 10, at: 100 }, { cycle: 20, at: 200 }, { cycle: 30, at: 300 }], 250) === 20 && F.cycleAt([{ cycle: 10, at: 100 }], 50) === null,
    'forecast log: a rain record per area and model cycle (models\' median blocks, ensemble percentiles when there are any); our schedule\'s pool / outflow forecast, target and the inflow / release it assumed per dam and issue (newer engine fields optional); a rain fetch time maps to the model cycle logged then');
  const wx = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'weather.yml'), 'utf8'), al = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8'), fl = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'fcst-log.yml'), 'utf8');
  check(/fcst-log\.js rain/.test(wx) && /commit-data\.sh[^\n]*data\/fcst-log/.test(wx) && /fcst-log\.js nwps/.test(al) && /commit-data\.sh[^\n]*data\/alerts\/state\.json [^\n]*data\/fcst-log/.test(al) && /cron:/.test(fl) && /fcst-log\.js daily/.test(fl) && !/push:/.test(fl),
    'forecast log: rain logged after every weather run, NWPS after every alerts run, observations and verification daily; all committed under data/fcst-log');
  const rl = L.readLines('rain', '2026-12'), nl = L.readLines('nwps', '2026-12'), pl = L.readLines('pool', '2026-12');
  const key = (r) => r.b + '|' + r.c + '|' + r.cycle;
  check(rl.length >= 13 && new Set(rl.map(key)).size === rl.length && rl.every((r) => r.med.length === 28 && r.start % B6 === 0) && rl.some((r) => r.b === 'rogue') && rl.some((r) => r.ens && r.ens.p90) &&
    nl.length >= 15 && nl.some((r) => r.b === 'rogue') && new Set(nl.map((r) => r.b + r.site + r.issued)).size === nl.length && pl.length >= 13 && pl.every((r) => r.E.length >= 24),
    'forecast log data: rain runs per area (both basins, 28 six-hour blocks, ensemble percentiles for the Willamette), NWPS issuances per control point, schedule forecasts per dam; no duplicates');
  const vj = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'fcst-log', 'verify.json'), 'utf8'));
  check(Object.keys(vj).join() === 'generated,window,leads,bust,miss,rain,inflow,flow' && Object.keys(vj.rain).join() === 'willamette,rogue' && Object.keys(vj.rain.willamette).length === 13 &&
    Object.values(vj.rain.willamette).every((x) => x.leads[24] && Array.isArray(x.busts)) && Object.keys(vj.inflow).length === 11 && Object.keys(vj.flow.willamette).length === 8 &&
    !fs.existsSync(path.join(__dirname, '.github', 'workflows', 'fcst-bootstrap.yml')),
    'forecast log: verify.json per basin — rain per area by lead, NWRFC inflow for the 11 storage dams, NWPS flow per control point');
}

// ---- Glance rain kept when a weather fetch fails (scripts/glance.js keepRain, scripts/basin-glance.js) ----
{
  const G = require('./scripts/glance.js'), t = Date.UTC(2026, 11, 24, 4, 5), bg = fs.readFileSync(path.join(__dirname, 'scripts', 'basin-glance.js'), 'utf8');
  const fresh = G.keepRain({ McKenzie: { next24: 0.4, next72: 1.2 } }, null, t), prev = { generated: '2026-12-24T03:50:00.000Z', rain: { McKenzie: { next24: 0.5, next72: 1.1 } }, rainAt: '2026-12-24T03:00:00.000Z' };
  const kept = G.keepRain({}, prev, t), old = G.keepRain({}, { generated: '2026-12-24T03:50:00.000Z', rain: { X: { next24: 0, next72: 0 } } }, t), none = G.keepRain({}, { rain: {} }, t);
  check(fresh.rainAt === '2026-12-24T04:00:00.000Z' && fresh.rain.McKenzie.next24 === 0.4 && kept.rain === prev.rain && kept.rainAt === '2026-12-24T03:00:00.000Z' && old.rainAt === '2026-12-24T03:50:00.000Z' &&
    none.rainAt === null && Object.keys(none.rain).length === 0 && /G\.keepRain\(fresh, prev, now\)/.test(bg) && /k < 2 && !Object\.keys\(rain\)\.length/.test(bg) && /setTimeout\(r, 20000\)/.test(bg),
    'glance rain: a failed weather fetch keeps the previous file\'s rain block with its own time (rainAt), never an empty one; a fresh block is stamped with the run\'s hour; the Rogue glance retries once after 20 s first');
}

// ---- Generated data on the branch `data` (docs/data-branch.md) ----
{
  const wd = path.join(__dirname, '.github', 'workflows'), rdw = (f) => fs.readFileSync(path.join(wd, f), 'utf8');
  const files = fs.readdirSync(wd).filter((f) => /\.yml$/.test(f)), bad = [];
  files.forEach((f) => {
    const w = rdw(f), writes = /commit-data\.sh/.test(w);
    if (/git add [^\n]*data\//.test(w)) bad.push(f + ': commits data/ on its own ref');
    if (writes && !/ref: data, path: data/.test(w)) bad.push(f + ': writes data without checking out the data branch');
    // the commit step itself: only file preparation (mkdir / cp / ls) before commit-data.sh, no stray exit or git add
    (w.match(/- name: Commit[^\n]*\n\s+run: \|\n([\s\S]*?)commit-data\.sh/g) || []).forEach((blk) => {
      blk.split('\n').slice(2, -1).forEach((l) => { if (l.trim() && !/^\s*(mkdir|cp|ls|rm) /.test(l)) bad.push(f + ': stray line in the commit step: ' + l.trim().slice(0, 40)); });
    });
  });
  const writers = files.filter((f) => /commit-data\.sh "/.test(rdw(f)));
  const pg = rdw('pages.yml'), names = writers.filter((f) => f !== 'data-sync.yml').map((f) => (rdw(f).match(/^name: (.+)$/m) || [])[1]);
  const cd = fs.readFileSync(path.join(__dirname, 'scripts', 'commit-data.sh'), 'utf8'), gi = fs.readFileSync(path.join(__dirname, '.gitignore'), 'utf8'), sq = rdw('data-squash.yml');
  check(!bad.length && writers.length === 14 && names.every((n) => n && pg.indexOf("'" + n + "'") >= 0) && /branches: \[main\]/.test(pg) && /ref: data, path: data/.test(pg) && /actions\/deploy-pages@v4/.test(pg) &&
    /target="data-\$\(echo "\$\{GITHUB_REF_NAME\}" \| tr '\/' '-'\)"/.test(cd) && /pull -q --rebase -X theirs origin "\$target"/.test(cd) && /^\/data\/$/m.test(gi) &&
    /--force-with-lease=data:\$old/.test(sq) && /cron:/.test(sq) && (rdw('check.yml').match(/ref: data, path: data/g) || []).length === 2 && fs.existsSync(path.join(__dirname, 'data', 'glance.json')),
    'data branch: every workflow that writes data checks out the branch data at data/ and commits through scripts/commit-data.sh (data on main, data-<ref> on test runs); none commits data/ on its own ref; pages.yml publishes main + data after each of them; history squashed weekly; data/ ignored on main' + (bad.length ? ' — ' + bad.join(' | ') : ''));
}

// ---- v0 data contracts (docs/api.md, api/v0/index.json, api/v0/schemas/, js/schema.js) ----
{
  const V = require('./js/schema.js'), rdj = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8'));
  const idx = rdj('api/v0/index.json'), doc = fs.readFileSync(path.join(__dirname, 'docs', 'api.md'), 'utf8'), bad = [];
  idx.endpoints.forEach((e) => {
    const sc = rdj(e.schema);
    if (!/^https:\/\/json-schema\.org\/draft\/2020-12\/schema$/.test(sc.$schema) || sc.$id.indexOf(e.schema) < 0) bad.push(e.id + ': schema header');
    Object.keys(e.paths).forEach((b) => {
      const f = e.paths[b];
      if (!fs.existsSync(path.join(__dirname, f))) { bad.push(f + ' missing'); return; }
      const err = V.validate(sc, rdj(f));
      if (err.length) bad.push(f + ': ' + err.slice(0, 3).join('; '));
    });
    if (doc.indexOf('`' + e.paths.willamette + '`') < 0) bad.push(e.id + ' not in docs/api.md');
  });
  check(idx.version === 'v0' && idx.endpoints.map((e) => e.id).join() === 'glance,controlpoints,wetdry,models,schedule,routing' && idx.basins.join() === 'willamette,rogue' && /not an official/.test(idx.disclaimer) && !bad.length,
    'data contracts: api/v0/index.json lists 6 public files (both basins where they exist), each with a JSON Schema; every committed file validates and is in docs/api.md' + (bad.length ? ' — ' + bad.slice(0, 4).join(' | ') : ''));
  const gs = rdj('api/v0/schemas/glance.schema.json'), g0 = rdj('data/glance.json');
  const broken = JSON.parse(JSON.stringify(g0)); broken.dams[0].pool = 'high'; delete broken.gauges; broken.alerts.active = -1;
  const e1 = V.validate(gs, broken), anyOf = V.validate({ anyOf: [{ type: 'null' }, { type: 'object', required: ['a'] }] }, { b: 1 });
  check(e1.some((m) => /dams\[0\]\.pool: expected number\|null, got string/.test(m)) && e1.some((m) => /missing gauges/.test(m)) && e1.some((m) => /alerts\.active: -1 < 0/.test(m)) &&
    anyOf.length === 1 && V.validate({ type: 'integer' }, 2.5).length === 1 && V.validate({ type: 'number' }, 3).length === 0 && V.validate({ $defs: { x: { enum: [1] } }, $ref: '#/$defs/x' }, 2).length === 1 &&
    V.validate({ type: 'string', pattern: '^a' }, 'ba').length === 1 && V.validate({ type: 'array', items: { type: 'string' } }, ['a', 1]).length === 1,
    'data contracts: the validator reports wrong types, missing keys, ranges, enums, patterns, items, anyOf and $ref');
  // The builders' own output carries provenance + disclaimer and validates (Willamette build in a minimal run).
  const G = require('./scripts/glance.js'), D = require('./js/data.js');
  const gb = G.build({ now: Date.UTC(2026, 11, 24, 12), projects: D.projects, stations: D.stations, inputs: {}, usgs: {}, thresholds: {}, flowrange: null, targets: {}, muted: {}, basins: {}, basinRain: () => null, state: {}, sent: [], prev: null, sched: null });
  const bg = fs.readFileSync(path.join(__dirname, 'scripts', 'basin-glance.js'), 'utf8');
  check(V.validate(gs, gb).length === 0 && gb.provenance.version === 'v0' && gb.provenance.schema === 'api/v0/schemas/glance.schema.json' && gb.provenance.sources.length >= 4 && gb.disclaimer === G.DISCLAIMER &&
    /not an official agency product/.test(gb.disclaimer) && /generator: 'scripts\/basin-glance\.js --basin ' \+ id/.test(bg),
    'data contracts: glance.json from both writers carries provenance (v0, schema, generator, sources) and the disclaimer, and validates against its schema');
  const rep = fs.readFileSync(path.join(__dirname, 'docs', 'reports', 'cwms-offices-2026-12.md'), 'utf8');
  check(/32 of 34 offices/.test(rep) && /NWDM/.test(rep) && /Lost Creek \(LOS\)/.test(rep) && /Catalog extents are unreliable/.test(rep),
    'CWMS offices probe (2026-12-23) saved: which offices serve live public values, catalog caveats, the Rogue details');
}

// ---- AR proxy ensemble share (scripts/weather-fetch.js ar) ----
{
  const wf = fs.readFileSync(path.join(__dirname, 'scripts', 'weather-fetch.js'), 'utf8');
  check(/const jobs = \{ models, ar, ensemble,/.test(wf) && /e\.cause\.code \|\| e\.cause\.message/.test(wf) && /const AR_ENS = 'ecmwf_ifs025'/.test(wf) && /'&models=' \+ AR_ENS/.test(wf) && /ensShare: share \?/.test(wf) && !/gefsShare/.test(wf) && !/models=ncep_gefs025'\), eh = e\.hourly/.test(wf) && /usable members/.test(wf),
    'AR proxy: the member share comes from the ECMWF ensemble (Open-Meteo\'s GEFS has no water vapour / 850 hPa wind), recorded as ensShare with the model; an empty answer logs a warning instead of failing silently');
}

// ---- Wet or dry year (js/wetdry.js, scripts/wetdry.js -> data/wetdry/latest.json) ----
{
  const WD = require('./js/wetdry.js'), W = require('./js/weather.js'), H = require('./js/data.js'), G = require('./scripts/glance.js');
  check(WD.wyOf('2026-12-22') === 2027 && WD.wyOf('2026-09-30') === 2026 && WD.dayIndex('2026-10-01') === 0 && WD.dayIndex('2026-12-22') === 82 && WD.dayIndex('2027-09-30') === 364 && WD.dayIndex('2024-09-30') === 365,
    'wet/dry: water year from Oct 1 (WY 2027 starts 2026-10-01), day 0 on Oct 1, 365 on Sep 30 of a leap year');
  check(WD.verdict(74) === 'dry' && WD.verdict(75) === 'below normal' && WD.verdict(89) === 'below normal' && WD.verdict(90) === 'normal' && WD.verdict(110) === 'normal' && WD.verdict(111) === 'wet' && WD.verdict(null) === null,
    'wet/dry: verdict thresholds — < 75 % dry, 75–89 % below normal, 90–110 % normal, > 110 % wet');
  const codes = [].concat.apply([], WD.SUBS.map((s) => s.projects)), trip = /^\d+:OR:(SNTL|USGS)$/;
  check(WD.SUBS.map((s) => s.code).join() === 'MF,CF,MCK,LT,SAN' && codes.every((c) => W.BASINS[c]) && H.projects.filter((p) => p.code !== 'DEX').every((p) => codes.indexOf(p.code) >= 0) &&
    WD.SUBS.every((s) => s.runoff.length && s.runoff.every((g) => /^\d{8}$/.test(g.id) && /^(usgs|awdb)$/.test(g.src)) && s.snotel.concat(s.wsf).every((t) => trip.test(t))) &&
    WD.SUBS.reduce((a, s) => a + s.area, 0) === 3042,
    'wet/dry: five sub-basins (Middle Fork, Coast Fork, McKenzie, Long Tom, Santiam) cover every project basin (Dexter shares Lookout Point\'s), each with runoff gauges, SNOTEL stations and NRCS forecast points');
  // Synthetic year: 0.2 in/day; normal 0.25 in/day -> 80 %. A missing day of flow repeats the day before.
  const byDay = {}, t0 = Date.UTC(2026, 9, 1);
  for (let i = 0; i <= 82; i++) byDay[new Date(t0 + i * 864e5).toISOString().slice(0, 10)] = 0.2;
  const normal = []; for (let i = 0; i < 366; i++) normal.push(Math.round(0.25 * (i + 1) * 100) / 100);
  const pp = WD.precipPart(byDay, normal, '2026-12-23');
  const fl = {}; for (let i = 0; i <= 80; i++) if (i !== 40) fl[new Date(t0 + i * 864e5).toISOString().slice(0, 10)] = 100;
  const nf = []; for (let i = 0; i < 366; i++) nf.push(50 * (i + 1));
  const ro = WD.runoffPart([{ id: 'a', byDay: fl, normal: nf }, { id: 'b', byDay: null, normal: nf }], '2026-12-23');
  check(pp.through === '2026-12-22' && pp.in === 16.6 && pp.normalIn === 20.75 && pp.pct === 80 && ro.through === '2026-12-20' && ro.pct === 200 && ro.gauges.join() === 'a' && ro.kaf === Math.round(8100 * WD.CFSDAY_KAF * 10) / 10,
    'wet/dry: precipitation to date vs the normal curve on the same day; runoff volume (kaf) to the last day every gauge reports, a gauge without data left out, a missing day filled with the day before');
  const gap = {}; for (let i = 0; i <= 82; i++) if (i % 3) gap[new Date(t0 + i * 864e5).toISOString().slice(0, 10)] = 1;
  const nc = WD.normalCurve(byDay, 'zero');
  check(WD.cumulate(gap, 2027, 82, 'zero') === null && WD.cumulate(gap, 2027, 82, 'dry')[82] === 55 && nc.every((v) => v === null),
    'wet/dry: a year missing more than 5 % of its days is not used (an intermittent creek: missing days count as dry); a normal needs at least 20 complete years');
  const sw = WD.swePart([{ triplet: 'x', swe: 8, median: 14.4, date: '2026-12-22' }, { triplet: 'y', swe: 4, median: 10, date: '2026-12-22' }, { triplet: 'z', swe: 3, median: null }]);
  const early = WD.swePart([{ triplet: 'x', swe: 0.5, median: 1, date: '2026-11-10' }]);
  const wf = WD.wsfPart([{ triplet: 'a', issued: '2026-03-01', value: 176, normal: 235 }, { triplet: 'b', issued: '2026-04-01', value: 100, normal: 0 }]);
  check(sw.pct === 49 && sw.stations === 2 && sw.counted && !early.counted && wf.pct === 75 && wf.points === 1 && wf.issued === '2026-03-01',
    'wet/dry: snowpack as the sum of SWE vs the sum of medians (counted once the station-mean median is ≥ 2 in); water supply forecast as 50 % exceedance vs normal');
  const c1 = WD.compose({ precip: { pct: 80 }, runoff: { pct: 60 }, swe: early, wsf: null }), c2 = WD.compose({ precip: { pct: 80 }, runoff: { pct: 60 }, swe: sw, wsf: wf });
  const wp = WD.weightedPrecip([{ area: 100, precip: { in: 10, normalIn: 20, through: '2026-12-22' } }, { area: 300, precip: { in: 30, normalIn: 30, through: '2026-12-21' } }, { area: 50, precip: null }]);
  check(c1.pct === 70 && c1.verdict === 'dry' && c2.pct === Math.round((80 + 60 + 49 + 75) / 4) && c2.verdict === 'dry' && wp.pct === 91 && wp.through === '2026-12-21' && WD.compose({}).verdict === null,
    'wet/dry: the verdict averages the available parts (early-season snow left out); basin-wide precipitation is area-weighted over the sub-basins');
  const brief = G.wetdryBrief({ basin: { verdict: 'below normal', pct: 82, precip: { pct: 85, through: '2026-12-22' }, runoff: { pct: 79, through: '2026-12-21' }, swe: early, wsf: null },
    subs: WD.SUBS.map((s) => ({ code: s.code, verdict: 'normal', pct: 95 })) });
  check(Object.keys(brief).join() === 'verdict,pct,precipPct,runoffPct,swePct,wsfPct,through,subs' && brief.through === '2026-12-21' && brief.swePct === null && brief.wsfPct === null && Object.keys(brief.subs).join() === 'MF,CF,MCK,LT,SAN' && G.wetdryBrief(null) === null,
    'wet/dry: glance.json carries the basin verdict, % of normal per part (snow null early in the season), the oldest data day and each sub-basin\'s verdict');
  const wf2 = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'wetdry.yml'), 'utf8'), scr = fs.readFileSync(path.join(__dirname, 'scripts', 'wetdry.js'), 'utf8');
  check(/cron:/.test(wf2) && !/push:/.test(wf2) && /node scripts\/wetdry\.js/.test(wf2) && /commit-data\.sh[^\n]*data\/wetdry/.test(wf2) && /archive-api\.open-meteo\.com/.test(scr) && /centralTendencyType=MEDIAN/.test(scr) && /forecasts\?stationTriplets=/.test(scr) && /--normals/.test(scr) && /!\(x\.id in out\.runoff\)/.test(scr),
    'wet/dry: daily workflow; Open-Meteo archive, USGS / NRCS daily flow, SNOTEL medians and NRCS forecasts; normals rebuilt on request, and built for a gauge added later');
  const dir = path.join(__dirname, 'data', 'wetdry');
  if (fs.existsSync(path.join(dir, 'latest.json'))) {
    const L = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8')), N = JSON.parse(fs.readFileSync(path.join(dir, 'normals.json'), 'utf8'));
    const okPart = (x, lo, hi) => x == null || (x.pct >= lo && x.pct <= hi);
    check(L.basin && L.subs.map((s) => s.code).join() === 'MF,CF,MCK,LT,SAN' && [L.basin].concat(L.subs).every((b) => b.pct > 0 && b.pct < 400 && WD.verdict(b.pct) === b.verdict && b.precip && okPart(b.precip, 1, 500) && okPart(b.runoff, 1, 800)) &&
      L.basin.runoff && L.basin.runoff.gauges.length >= 8 && N.period === 'WY1991–2020' && WD.SUBS.every((s) => N.precip[s.code] && N.precip[s.code].length === 366 && N.precip[s.code][364] > 30 && N.precip[s.code][364] < 150),
      'wet/dry data: every sub-basin and the basin have a verdict from precipitation and runoff, ≥ 8 runoff gauges basin-wide; normals WY1991–2020 with a plausible annual precipitation (30–150 in)');
  }
}

// ---- Live snapshot for the phone widget (data/glance.json, scripts/glance.js) ----
{
  const G = require('./scripts/glance.js'), AL = require('./scripts/alerts.js'), W = require('./js/weather.js'), HR = 3600e3, now = Date.UTC(2026, 11, 16, 18, 7);
  const s = (v, ago) => ({ t: [now - (ago || 0) - HR, now - (ago || 0)], v: [v, v] }), inputs = { release: {}, inflow: {}, elev: {}, rain: {} };
  H.projects.forEach((p, i) => { inputs.release[p.code] = s(1000 + i); inputs.inflow[p.code] = s(1200 + i, 30 * 60e3); inputs.elev[p.code] = { t: [0, 1, 2, 3, 4, 5, 6].map((h) => now - (6 - h) * HR), v: [0, 1, 2, 3, 4, 5, 6].map((h) => 1500.123 + i - (p.code === 'LOP' ? 0.12 * h : 0)) }; inputs.rain[p.code] = { next24: 0.84, next72: 2.11 }; });
  const usgs = {}; G.EXTRA.concat(H.stations.map((x) => [x.site])).forEach(([site]) => { usgs[site] = { flow: s(60000), stage: s(14.37) }; });
  const fr = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'flowrange.json'), 'utf8')), cfg = AL.normalize(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8'))).cfg;
  const sched = { projects: [{ code: 'GPR', changes: [{ from: Date.UTC(2026, 11, 16, 16), q0: 1030, q1: 140 }, { from: Date.UTC(2026, 11, 18, 16), q0: 140, q1: 500 }] }] };
  const muted = {}; H.projects.forEach((p) => { muted[p.code] = AL.PTYPES.every((t) => !AL.eff(cfg, t, p.code).on); });
  const state = { 'rain:McKenzie': { active: true }, 'flood:willamette-harrisburg': { cat: 'action' }, 'release:LOP': { at: now }, gap: { codes: [] } };
  inputs.elev.CGR = s(1509.3);   // two readings: too few for a rate
  const g = G.build({ now, projects: H.projects, stations: H.stations, inputs, usgs, thresholds: { '14166000': { action: { stage: 14 }, minor: { stage: 18 } } }, flowrange: fr, targets: { HCR: 1495 }, muted,
    basins: cfg.rain.basins, basinRain: (c) => AL.basinRain(c, inputs.rain, W.localArea), state, sent: [{ key: 'release:LOP', title: 'Lookout Point · release up' }, { key: 'brief', title: 'brief' }],
    prev: { alerts: { latest: [{ title: 'Cougar · inflow surge', at: '2026-12-16T17:00:00.000Z' }] } }, sched });
  const size = JSON.stringify(g).length, d0 = g.dams.find((x) => x.code === 'HCR'), hb = g.gauges.find((x) => x.id === '14166000'), sl = g.gauges.find((x) => x.id === '14191000');
  const keys = (o) => Object.keys(o).join();
  check(keys(g) === 'generated,newest,dams,gauges,rain,rainAt,alerts,schedule,nws,wetdry,provenance,disclaimer' && g.provenance.generator === 'scripts/glance.js' && g.rainAt === new Date(Math.floor(now / 3600e3) * 3600e3).toISOString() && g.wetdry === null && Array.isArray(g.nws) && g.gauges.map((x) => x.id).join() === G.GAUGE_ORDER.join() && g.dams.length === 13 && keys(d0) === 'code,name,pool,ftHr,target,vsTarget,inflow,inflowSrc,inflowT,outflow,outflowT,net,netTypical,t,muted' && d0.inflowSrc === 'usace' && d0.ftHr === 0 && g.dams.find((x) => x.code === 'LOP').ftHr === -0.12 && g.dams.find((x) => x.code === 'CGR').ftHr === null &&
    g.dams.map((x) => x.code).join() === H.projects.map((p) => p.code).join() && d0.pool > 1500 && d0.target === 1495 && Math.abs(d0.vsTarget - (d0.pool - 1495)) < 0.011 && d0.net === 200 && d0.netTypical > 0 && g.dams.filter((x) => x.muted).map((x) => x.code).sort().join() === 'BCL,DET,FOS,GPR' &&
    g.gauges.length >= 11 && keys(hb) === 'id,name,cfs,stageFt,level,t' && hb.level === 'action' && sl.level === 'none' && g.gauges.find((x) => x.id === '14174000').level === 'p99' &&
    Object.keys(g.rain).length === 6 && g.rain.McKenzie.next24 === 0.8 && g.alerts.active === 2 && g.alerts.latest.map((x) => x.title).join() === 'Lookout Point · release up,Cougar · inflow surge' &&
    g.schedule.length === 1 && g.schedule[0].from === 1030 && g.schedule[0].to === 140 && g.newest === new Date(now).toISOString() && size <= 15 * 1024 && !/ntfy|topic|secret/i.test(JSON.stringify(g)),
    'glance.json: stable keys — dams × 13 (pool, target, inflow / outflow / net, typical inflow, muted), gauges with NWS level or p99, basin rain, active / latest alerts, today\'s schedule changes; ≤ 15 KB (' + (size / 1024).toFixed(1) + ' KB)');
  const T = Date.UTC(2026, 12 - 1, 16, 12), A = (event, severity, area, onset) => ({ event, severity, area, onset: T + onset * 3600e3, ends: T + 30 * 3600e3, url: 'https://api.weather.gov/alerts/x' + onset });
  const nl = G.nwsList([A('Wind Advisory', 'Minor', 'Willamette Valley; Lower Columbia', 1), A('Special Weather Statement', 'Moderate', 'Cascades of Lane County', 2), A('Winter Storm Warning', 'Severe', 'Cascades of Lane County; Cascades of Linn County; Northern Oregon Cascades', 0),
    A('High Wind Watch', 'Moderate', 'Coast Range of Lane County', 3), A('Flood Warning', 'Moderate', 'Lane, OR', 4), A('Wind Advisory', 'Minor', 'Willamette Valley; Lower Columbia', 1)]);
  check(nl.map((x) => x.event).join() === 'Winter Storm Warning,Flood Warning,High Wind Watch,Wind Advisory' && nl[0].areas.join() === 'Cascades of Lane County,Cascades of Linn County,Northern Oregon Cascades' &&
    nl[3].areas.join() === 'Willamette Valley' && Object.keys(nl[0]).join() === 'event,severity,areas,until,url' && nl[0].until === new Date(T + 30 * 3600e3).toISOString() && G.nwsList(Array(20).fill(0).map((_, i) => A('Wind Advisory ' + i, 'Minor', 'Willamette Valley', i))).length === 6,
    'glance.json nws: every wind product and every warning (not other statements), most severe then newest first, areas in the basin, ≤ 6; dams in data.js order, gauges upstream → downstream');
  check(G.same(g, Object.assign({}, g, { generated: 'x' })) && !G.same(g, Object.assign({}, g, { newest: 'x' })) && /data\/glance\.json/.test(fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8')),
    'glance.json: rewritten only when something besides the run time changed, and committed with the alert state');
}

// ---- Hourly USGS history at the control points (scripts/usgs-hourly-history.js; manual workflow) ----
{
  const U = require('./scripts/usgs-hourly-history.js'), CP = require('./scripts/controlpoints.js');
  check(U.SITES.slice().sort().join() === CP.POINTS.map((x) => x[0]).sort().join(), 'usgs hourly history: the same 8 USGS sites as the control points');
  const y = U.yearSpan(2025, null, Date.UTC(2030, 0, 1)), f = U.yearSpan(2014, '2014-10-01T07:00:00Z', Date.UTC(2030, 0, 1)), cur = U.yearSpan(2026, null, Date.UTC(2026, 11, 18, 20, 37));
  check(y.from === Date.UTC(2025, 0, 1, 8) && y.hours === 8760 && f.from === Date.UTC(2014, 9, 1, 7) && f.to === Date.UTC(2015, 0, 1, 8) &&
    cur.to === Date.UTC(2026, 11, 18, 20) && cur.hours === Math.round((cur.to - cur.from) / 3600e3),
    'usgs hourly history: a file covers one year from Jan 1 08:00Z (2014 from Oct 1), the current year up to the last full hour');
  const acc = { q: { s: new Float64Array(3), c: new Uint16Array(3) }, h: { s: new Float64Array(3), c: new Uint16Array(3) } }, t0 = Date.UTC(2025, 0, 1, 8);
  const iso = (m) => new Date(t0 + m * 60e3).toISOString();
  U.accumulate(acc, { value: { timeSeries: [
    { variable: { variableCode: [{ value: '00060' }] }, values: [{ value: [{ value: '100', dateTime: iso(0) }, { value: '201', dateTime: iso(15) }, { value: '-999999', dateTime: iso(30) }, { value: '500', dateTime: iso(120) }, { value: '9', dateTime: iso(-15) }] }] },
    { variable: { variableCode: [{ value: '00065' }] }, values: [{ value: [{ value: '4.123', dateTime: iso(60) }, { value: '4.2', dateTime: iso(75) }] }] }
  ] } }, t0, 3);
  check(U.means(acc.q, 'q', 3).join() === '151,,500' && U.means(acc.h, 'h', 3).join() === ',4.16,',
    'usgs hourly history: hourly means of the 15-min values (flow whole cfs, stage to 0.01 ft); fill values and values outside the file are dropped, empty hours null');
  const wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'usgs-hourly-history.yml'), 'utf8');
  check(/workflow_dispatch/.test(wf) && !/push:/.test(wf) && (wf.match(/cron: '([^']+)'/g) || []).every((c) => / 1 1 \*'$/.test(c)) && /cron: '30 8 1 1 \*'/.test(wf) && /usgs-hourly-history\.js/.test(wf) && /commit-data\.sh[^\n]*data\/usgs-hourly/.test(wf) && /2014-10-01/.test(wf) &&
    /seq 2014 \$\(date -u \+%Y\)/.test(wf) && /fromJSON\(needs\.plan\.outputs\.years\)/.test(wf) && /date -u \+%m\)" = 01/.test(wf) && /inputs\.year/.test(wf),
    'usgs hourly history: manual workflow plus a Jan 1 run that finishes the year just ended (one job per year from 2014-10 to the current year, or the current year — in January also the year before — or one given year), commits data/usgs-hourly');
  const zlib = require('zlib'), dir = path.join(__dirname, 'data', 'usgs-hourly'), files = fs.readdirSync(dir).filter((f) => /^cp-\d{4}\.json\.gz$/.test(f)).sort();
  const yrs = files.map((f) => +f.slice(3, 7)), bad = [];
  files.forEach((f) => {
    const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f)))), yr = +f.slice(3, 7), sp = U.yearSpan(yr, yr === 2014 ? '2014-10-01T07:00:00Z' : null, Date.now());
    if (d.from !== sp.from || (yr < new Date().getUTCFullYear() && d.hours !== sp.hours)) bad.push(f + ' span');
    U.SITES.forEach((s) => ['q', 'h'].forEach((p) => {
      const a = d.sites[s] && d.sites[s][p];
      if (!a || a.length !== d.hours || a.filter((v) => v != null).length < 0.85 * d.hours) bad.push(f + ' ' + s + p);
    }));
  });
  check(yrs[0] === 2014 && yrs.every((y, i) => !i || y === yrs[i - 1] + 1) && yrs.length >= 13 && !bad.length,
    'usgs hourly history: one file per year 2014 on with no gaps between years, each the full year span, flow and stage at all 8 sites at least 85 % complete' + (bad.length ? ' — ' + bad.slice(0, 5).join(', ') : ''));
}

// ---- NWS forecasts at the schedule control points (data/forecast/controlpoints.json, scripts/controlpoints.js) ----
{
  const CP = require('./scripts/controlpoints.js'), N = require('./js/nwps.js'), c = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'forecast', 'controlpoints.json'), 'utf8'));
  const arc = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'forecast-archive', 'controlpoints.json'), 'utf8')), ids = CP.POINTS.map((x) => x[0]);
  const okPoint = (p) => p && !p.error && p.issued > 0 && p.t.length >= 8 && p.t.length === p.stage.length && p.t.length === p.flow.length && p.t.every((t, i) => !i || t > p.t[i - 1]) &&
    p.units.flow === 'cfs' && p.thresholds && ['action', 'minor', 'moderate', 'major'].every((k) => p.thresholds[k] && p.thresholds[k].stage > 0);
  check(ids.length === 8 && ids.every((id) => okPoint(c.points[id])) && Object.keys(c.ids).sort().join() === 'albany,goshen,harrisburg,jasper,jefferson,mehama,salem,vida' && Object.keys(c.ids).every((k) => c.points[c.ids[k]].id === k) && c.points['14183000'].thresholds.action.flow === 16500 && c.points['14189000'].thresholds.action.flow === 42000 &&
    ids.every((id) => arc.points[id] && arc.points[id].length >= 1 && arc.points[id][0].issued === c.points[id].issued) && /controlpoints\.js/.test(fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8')),
    'controlpoints: NWS stage + flow forecasts (epoch-ms steps) and action / minor / moderate / major thresholds at Jasper, Goshen, Vida, Harrisburg, Albany, Salem, Jefferson, Mehama (Mehama 16,500 / Jefferson 42,000 cfs action), archived per issuance, run by alerts.yml');
  const meta = { lid: 'XXXO3', usgsId: '14191000', flood: { stageUnits: 'ft', categories: { action: { stage: 21.2, flow: 91 } } } };
  const fc = { issuedTime: '2026-12-17T23:03:00Z', primaryUnits: 'ft', secondaryUnits: 'kcfs', data: [{ validTime: '2026-12-18T00:00:00Z', primary: 8.714, secondary: 19.8 }, { validTime: '2026-12-18T06:00:00Z', primary: 8.64, secondary: 19.5 }] };
  const p1 = CP.point('14191000', 'Salem', meta, fc, N), bad = CP.point('14174000', 'Albany', meta, fc, N);
  const a1 = CP.archive(null, { '14191000': p1 }), a2 = CP.archive(a1.arc, { '14191000': p1 });
  check(p1.flow.join() === '19800,19500' && p1.stage[0] === 8.71 && p1.issued === Date.parse('2026-12-17T23:03:00Z') && /not 14174000/.test(bad.error) && a1.added === 1 && a2.added === 0 && a2.arc.points['14191000'].length === 1 && CP.KEEP === 40,
    'controlpoints: kcfs to cfs, a NWS id that names another USGS site is refused, the archive adds each issuance once (newest first, 40 kept)');
}

// ---- Forecast history as issued (data/forecast-archive/history, scripts/fcst-history-*.py) ----
{
  const zlib = require('zlib'), HD = path.join(__dirname, 'data', 'forecast-archive', 'history'), W = require('./js/weather.js');
  const rainFiles = fs.existsSync(HD) ? fs.readdirSync(HD).filter((f) => /^rain-\d{4}\.json\.gz$/.test(f)).sort() : [];
  const years = rainFiles.map((f) => +f.slice(5, 9)), rd = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(HD, f))).toString());
  let days = 0, bad = [], size = 0;
  rainFiles.forEach((f) => {
    const d = rd(f), keys = Object.keys(d.issues); days += keys.length; size += fs.statSync(path.join(HD, f)).size;
    const okShape = d.dt_h === 6 && d.leads_h.length === 40 && d.leads_h[39] === 240 && d.codes.length === 13 && W.CODES.every((c) => d.codes.indexOf(c) >= 0) &&
      keys.every((k) => d.model[k] && d.codes.every((c) => d.issues[k][c].length === 40 && d.issues[k][c].every((v) => v === null || (v >= 0 && v < 10)))) &&
      d.codes.every((c) => JSON.stringify(d.pts[c]) === JSON.stringify(W.BASINS[c].pts));
    if (!okShape) bad.push(f);
  });
  const r15 = rainFiles.length ? rd('rain-2015.json.gz') : null, dec8 = r15 && r15.issues['2015-12-08'];
  check(years[0] === 2014 && years.indexOf(2026) >= 0 && years.every((y, i) => !i || y === years[i - 1] + 1) && !bad.length && days >= 4400 && size < 5 * 1024 * 1024 &&
    dec8 && dec8.CGR.reduce((a, b) => a + (b || 0), 0) > 5,
    'forecast history: GEFS rain as issued (00Z, 6-hourly to 240 h) for the 13 basins at the live outlook\'s points, Oct 2014 → now, one gzip file a year (' + days + ' issues, ' + (size / 1048576).toFixed(1) + ' MB; Dec 2015 storm forecast at Cougar)' + (bad.length ? ' — bad: ' + bad.join(', ') : ''));
  const nwmFiles = fs.existsSync(HD) ? fs.readdirSync(HD).filter((f) => /^nwm-\d{4}\.json\.gz$/.test(f)) : [];
  check(nwmFiles.every((f) => { const d = rd(f); return d.units === 'cfs' && d.leads_h.length === 40 && Object.keys(d.lakes).length === 12 && Object.keys(d.points).length === 8 &&
    Object.keys(d.issues).every((k) => Object.keys(d.lakes).concat(Object.keys(d.points)).every((c) => d.issues[k][c].length === 40 && d.issues[k][c].every((v) => v === null || v >= 0))); }),
    'forecast history: NWM files (when built) carry 40 six-hour leads of reservoir inflow at 12 lakes and flow at the 8 control points, in cfs, no negatives');
}

// ---- Sudden-change alerts: inflow surge, impossible / stuck / missing readings (scripts/alerts-sudden.js) ----
{
  const AL = require('./scripts/alerts.js'), AS = require('./scripts/alerts-sudden.js'), AB = require('./scripts/alerts-backtest.js'), HR = 3600e3, Q = 15 * 60e3;
  const t0 = Date.UTC(2026, 11, 4, 8), nm = { HCR: { name: 'Hills Creek', id: 'hills-creek' }, LOP: { name: 'Lookout Point', id: 'lookout-point' }, CGR: { name: 'Cougar', id: 'cougar' }, DET: { name: 'Detroit', id: 'detroit' } };
  const q15 = (f, n) => { const t = [], v = []; for (let i = 0; i < n; i++) { t.push(t0 + i * Q); v.push(f(i, t0 + i * Q)); } return { t, v }; };   // 15-min readings
  const N = 30 * 4, end = t0 + (N - 1) * Q, rel = q15(() => 400, N);
  const cfgS = AL.normalize({ defaults: { release: { on: false }, surge: { on: true, cfs: 300 }, gage: { on: true } }, rain: { basins: {} } }).cfg;
  const run = (inflow, st, now, extra) => AL.evaluate(Object.assign({ release: { HCR: rel }, inflow: { HCR: inflow } }, extra), st || {}, cfgS, now || end + 60e3, nm);
  // flat 500 for 28 h, then 500 → 1,200 over the last hour
  const rise = q15((i) => (i >= N - 4 ? 500 + 175 * (i - N + 5) : 500), N), s1 = run(rise);
  const s2 = run(q15((i) => (i >= N - 4 ? 500 + 175 * (i - N + 5) : 500), N + 1), s1.state, end + Q + 60e3);
  check(s1.msgs.length === 1 && s1.msgs[0].key === 'surge:HCR' && s1.msgs[0].kind === 'surge' && s1.msgs[0].priority === 4 && s1.msgs[0].title === 'Hills Creek · inflow surge' && /^In 500 → [\d,]+ cfs\n\+[\d,]+ cfs in (15|30|45) min\nOut 400 cfs\n\d\d:\d\d PT$/.test(s1.msgs[0].message) && !s2.msgs.length,
    'sudden: an inflow jump over the recent baseline alerts once, at the reading it crosses, and is not repeated — got ' + (s1.msgs[0] && s1.msgs[0].message));
  const back = q15((i) => (i >= N - 4 && i < N ? 500 + 175 * (i - N + 5) : 500), N + 7 * 4), s3 = run(back, s1.state, end + 7 * HR + 60e3);
  check(s3.state['surge:HCR'].active === false && !s3.msgs.length, 'sudden: the surge re-arms once inflow is back near its baseline (after quietHours)');
  // a daily swing (USACE's computed inflow at the peaking plants) is not a surge: same hour yesterday is the baseline
  const daily = (i, t) => { const h = ((t - t0) / HR) % 24; return h >= 20 ? 1500 : 500; }, d1 = run(q15(daily, N));
  check(!d1.msgs.length, 'sudden: a swing that also happened at the same hour yesterday is not a surge');
  // below a dam: an upstream release step is not a surge; the same rise with the upstream flat is (local inflow)
  // Lookout Point's computed inflow follows a Hills Creek release step as a 6-h mean about an hour later (year 2026)
  const hcrUp = q15((i) => (i >= N - 16 ? 1900 : 900), N), hcrFlat = q15(() => 900, N), lopIn = q15((i, t) => 600 + AS.meanOver(hcrUp, t - HR, 6), N), lopStep = q15((i) => (i >= N - 8 ? 2500 : 1500), N);
  const cfgL = AL.normalize({ defaults: { release: { on: false }, surge: { on: true, cfs: 500 } }, rain: { basins: {} } }).cfg;
  const l1 = AL.evaluate({ release: { LOP: rel }, inflow: { LOP: lopIn }, upstream: { LOP: hcrUp } }, {}, cfgL, end + 60e3, nm);
  const l2 = AL.evaluate({ release: { LOP: rel }, inflow: { LOP: lopStep }, upstream: { LOP: hcrFlat } }, {}, cfgL, end + 60e3, nm);
  check(!l1.msgs.length && l2.msgs.length === 1 && l2.msgs[0].title === 'Lookout Point · local inflow surge' && /^Local in 600 → 1,600 cfs\n\+1,000 cfs in /.test(l2.msgs[0].message),
    'sudden: below a dam the upstream release is taken off (an upstream release step is not a surge) — got ' + (l2.msgs[0] && l2.msgs[0].message));
  // no rain in the basin over 12 h: the jump is sent as a suspect gage reading
  const dry = run(rise, {}, null, { rainPast: { HCR: 0 } }), wet = run(rise, {}, null, { rainPast: { HCR: 0.4 } });
  check(dry.msgs.length === 1 && dry.msgs[0].kind === 'gage' && dry.msgs[0].title === 'Hills Creek · inflow suspect' && /^In 500 → [\d,]+ cfs\n.*\nNo rain in 12 h\nGage or data error\?\n/.test(dry.msgs[0].message) && /\nRain 12h 0\.4 in\n/.test(wet.msgs[0].message) && wet.msgs[0].kind === 'surge',
    'sudden: a jump with no basin rain in the last 12 h is labelled a suspect gage — got ' + (dry.msgs[0] && dry.msgs[0].message));
  // storm: a second dam surging within STORM_HOURS arrives silently
  const two = AL.evaluate({ release: { HCR: rel, CGR: rel }, inflow: { HCR: rise, CGR: q15((i) => (i >= N - 4 ? 900 + 175 * (i - N + 5) : 900), N) } }, {}, cfgS, end + 60e3, nm);
  check(two.msgs.length === 2 && two.msgs.filter((m) => m.priority === 4).length === 1 && two.msgs.some((m) => m.priority === 2) && AS.STORM_HOURS === 6,
    'sudden: in a storm only the first surge rings; others within 6 h arrive silently');
  // gage: 450 → −100 in an hour
  const neg = q15((i) => (i >= N - 2 ? -100 : 450), N), g1 = run(neg), g2 = run(q15((i) => (i >= N - 2 ? -100 : 450), N + 1), g1.state, end + Q + 60e3);
  const g3 = run(q15((i) => (i >= N - 2 && i < N + 2 ? -100 : 450), N + 3), g2.state, end + 3 * Q + 60e3);
  check(g1.msgs.length === 1 && g1.msgs[0].key === 'gage:HCR' && g1.msgs[0].title === 'Hills Creek · inflow suspect' && /^In 450 → −100 cfs in 1 h\nGage or data error\?\n\d\d:\d\d PT$/.test(g1.msgs[0].message) && !g2.msgs.length && g3.state['gage:HCR'].inflow.active === false,
    'sudden: an inflow reading below −100 where it was positive is a suspect gage, sent once, re-armed at ≥ 0 — got ' + (g1.msgs[0] && g1.msgs[0].message));
  const small = run(q15((i) => (i >= N - 2 ? -120 : 30), N));
  check(!small.msgs.length, 'sudden: small negatives around zero (evaporation, noise) are not gage alerts');
  const flat = run(q15((i) => (i < N - 52 ? 500 + (i % 3) : 640), N));
  check(flat.msgs.length === 1 && /^In stuck at 640 cfs\nSince \d\d:\d\d PT\nGage or data error\?\n\d\d:\d\d PT$/.test(flat.msgs[0].message), 'sudden: an inflow unchanged for 12 h is flagged as stuck — got ' + (flat.msgs[0] && flat.msgs[0].message));
  // missing data: one message for all projects out (a USACE outage), only when seen on 2 consecutive runs, sent once;
  // a quiet "data back" note when it returns; the hourly computed inflows get 6 h (USACE posts them ~1–4 h late)
  const stale = q15((i) => 500 + (i % 5), N - 17), codes = ['HCR', 'LOP', 'CGR', 'DET'], ins = {}, rels = {}; codes.forEach((c) => { ins[c] = stale; rels[c] = q15(() => 400, N - 17); });   // the whole feed stale
  const cfgG = AL.normalize({ defaults: { release: { on: false }, gage: { on: true } }, rain: { basins: {} } }).cfg;
  const o0 = AL.evaluate({ release: rels, inflow: ins }, {}, cfgG, end + 60e3, nm), o1 = AL.evaluate({ release: rels, inflow: ins }, o0.state, cfgG, end + Q + 60e3, nm), o2 = AL.evaluate({ release: rels, inflow: ins }, o1.state, cfgG, end + 2 * Q + 60e3, nm);
  const fresh = {}; codes.forEach((c) => { fresh[c] = q15((i) => 500 + (i % 5), N + 3); });
  const o3 = AL.evaluate({ release: rels, inflow: fresh }, o2.state, cfgG, end + 3 * Q + 60e3, nm), bk = o3.msgs.find((m) => m.key === 'gapback');
  const once = AL.evaluate({ release: rels, inflow: fresh }, o0.state, cfgG, end + Q + 60e3, nm);
  check(!o0.msgs.length && o1.msgs.length === 1 && o1.msgs[0].key === 'gap' && o1.msgs[0].title === 'USACE data · stalled' && /^No data: CGR, DET, HCR, LOP\nLast reading \d\d:\d\d PT\n4\.\d h ago\n\d\d:\d\d PT$/.test(o1.msgs[0].message) &&
    !o2.msgs.length && o3.state.gap.codes.length === 0 && bk && bk.priority === 2 && /^Data back: CGR, DET, HCR, LOP\nLatest reading \d\d:\d\d PT\nBack after \d+ min\n/.test(bk.message) && !once.msgs.length,
    'sudden: missing inflow at several projects is one "data stalled" message once seen on 2 runs, sent once, then a quiet "data back" note; a gap that clears after one run sends nothing — got ' + (o1.msgs[0] && JSON.stringify(o1.msgs[0].message)));
  const hrly = (hoursOld) => { const t = [], v = []; for (let k = 30; k >= hoursOld; k--) { t.push(end - k * HR); v.push(800 + (k % 3)); } return { t, v }; };
  const runs = (o, relS, elS, n) => { let st = {}, m = []; for (let k = 0; k < n; k++) { const r = AL.evaluate({ release: { LOP: relS }, inflow: { LOP: hrly(o) }, elev: elS ? { LOP: elS } : {} }, st, cfgG, end + k * Q, nm); st = r.state; m = m.concat(r.msgs); } return m; };
  const relOld = hrly(8), lop5 = runs(5, relOld, null, 3), lop7 = runs(7, relOld, null, 3), lopFresh = runs(9, rel, q15(() => 760.2, N), 3);
  const old = AL.evaluate({ release: { LOP: rel }, inflow: { LOP: hrly(9) } }, { gap: { codes: ['LOP'], pending: { LOP: 3 }, since: { LOP: end - HR } } }, cfgG, end, nm);
  check(AS.stepMin(hrly(5)) === 60 && !lop5.length && lop7.length === 1 && lop7[0].title === 'Lookout Point · no USACE data' && AS.GAP_RUNS === 2 && !lopFresh.length && !old.msgs.length && old.state.gap.v === 2 && !old.state.gap.codes.length,
    'sudden: missing data = nothing new from the dam: an hourly computed inflow 5 h behind is normal lag, 7 h with the release stale too is a gap; USACE\'s inflow computation stalled 9 h while pool and release keep coming is not (LOP 2026-12-16); old gap state clears silently');
  // steep-rise trigger (off by default): ≥ cfs / 2 within 1 h fires before the baseline test passes; not from a
  // negative reading (a gage recovering); with releaseFilter, not after a release step of that size in the last 2 h
  const cfgT = (o) => AL.normalize({ defaults: { release: { on: false }, surge: Object.assign({ on: true, cfs: 600 }, o) }, rain: { basins: {} } }).cfg;
  const fast = q15((i) => (i >= N - 1 ? 850 : 500), N), relStep = q15((i) => (i >= N - 3 ? 900 : 400), N);
  const st0 = AL.evaluate({ release: { HCR: rel }, inflow: { HCR: fast } }, {}, cfgT({}), end + 60e3, nm), st1 = AL.evaluate({ release: { HCR: rel }, inflow: { HCR: fast } }, {}, cfgT({ steep: true }), end + 60e3, nm);
  const st2 = AL.evaluate({ release: { HCR: rel }, inflow: { HCR: q15((i) => (i >= N - 1 ? 300 : i >= N - 5 ? -100 : 500), N) } }, {}, cfgT({ steep: true }), end + 60e3, nm);
  const st3 = AL.evaluate({ release: { HCR: relStep }, inflow: { HCR: fast } }, {}, cfgT({ steep: true, releaseFilter: true }), end + 60e3, nm);
  check(AL.DEFAULTS.defaults.surge.steep === false && !st0.msgs.length && st1.msgs.length === 1 && st1.msgs[0].title === 'Hills Creek · inflow rising fast' && st1.msgs[0].message.startsWith('In 500 → 850 cfs\n+350 cfs in 1 h\n') && st1.state['surge:HCR'].trigger === 'steep' &&
    !st2.msgs.length && !st3.msgs.length, 'sudden: the steep-rise trigger (off by default) fires on ≥ cfs / 2 in 1 h, not on a recovery from a negative reading, and with releaseFilter not after a release step — got ' + (st1.msgs[0] && st1.msgs[0].message));
  // replay: the backtest runs the same rules (hourly fixture) and reads the feeding dam's release
  const yr = { t0, out: Array(40).fill(400), in: Array(40).fill(500).map((v, i) => (i >= 36 ? 1400 : v)), elev: Array(40).fill(1500) };
  const rp = AB.replay(yr, 'HCR', AB.only('surge', { cfs: 300 }), nm);
  check(rp.length === 1 && rp[0].key === 'surge:HCR' && rp[0].kind === 'surge', 'sudden: the backtest replays surge alerts hour by hour');
  const bt = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'backtest.json'), 'utf8'));
  check(Object.keys(bt.projects).every((c) => bt.projects[c].surge && bt.projects[c].surge.length >= 6 && bt.projects[c].gage && bt.projects[c].gage.length >= 3) && bt.projects.HCR.surge.find((x) => x.cfs === 300).perMonth < 1 && bt.projects.DEX.surge.find((x) => x.cfs === 200).perMonth > 2,
    'sudden: backtest.json has surge / gage rates per project and threshold (HCR quiet at 300 cfs; DEX, fed by peaking Lookout Point, not at 200)');
}

// ---- State criteria and the 2025 TMDL surrogate (js/temptargets.js, data/temptargets/criteria.json) ----
{
  const TT = require('./js/temptargets.js'), zl = require('zlib'), D = 864e5;
  const crit = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'temptargets', 'criteria.json'), 'utf8'));
  const codes = Object.keys(TT.SURROGATE), at = (s) => Date.parse(s + 'T20:00:00Z');
  check(codes.length === 13 && codes.every((c) => crit.gauges[TT.SURROGATE[c].release]) && crit.gauges['14169000'].c7dadm === null &&
    Object.keys(crit.gauges).every((g) => { const x = crit.gauges[g]; return (x.c7dadm === null || x.c7dadm === 16 || x.c7dadm === 18) && (x.spawn === null || (x.spawn.length === 2 && x.spawn.every((d) => /^\d\d-\d\d$/.test(d)))); }),
    'temp criteria: a DEQ criterion (16 / 18 °C, spawning dates) for every dam\'s release gauge; Fern Ridge narrative (null)');
  const c1 = TT.criterion('HCR', at('2026-01-10'), crit), c2 = TT.criterion('HCR', at('2026-07-10'), crit), c3 = TT.criterion('LOP', at('2026-10-10'), crit), c4 = TT.criterion('FRN', at('2026-07-10'), crit);
  check(c1.c === 13 && c1.kind === 'spawning' && c2.c === 16 && c2.kind === 'year-round' && c3.c === 18 && c4.c === null && c4.kind === 'narrative' && TT.criterion('XXX', 0, crit) === null,
    'temp criteria: 13 °C inside the spawning dates (Sep 15 – May 15 wraps the new year), else 16 / 18 °C; narrative stays null');
  // Synthetic: release 15 °C, upstream 12 °C (2000 cfs) and 14 °C (1000 cfs) -> inflow 12.67, over by 2.27 (DET allowance 0.10).
  const days = (v) => { const o = {}; for (let i = 0; i < 9; i++) o[new Date(Date.UTC(2026, 6, 1 + i, 12)).toISOString().slice(0, 10)] = v; return o; };
  const sites = { '14180520': { tmax: days(15) }, '14178000': { tmax: days(12), q: days(2000) }, '14179000': { tmax: days(14), q: days(1000) } };
  const r = TT.surrogate('DET', '2026-07-09', sites), rA = TT.surrogate('DET', '2026-07-09', Object.assign({}, sites, { '14179000': { tmax: days(14) } })), rOff = TT.surrogate('DET', '2026-12-20', sites);
  check(r.season && Math.abs(r.inflow - 12.667) < 0.01 && r.weights === 'flow' && Math.abs(r.excess - (15 - 12.667 - 0.1)) < 0.01 && r.over && rA.weights === 'area' && Math.abs(rA.inflow - (12 * 216 + 14 * 108) / 324) < 0.01 &&
    rOff.season === false && TT.surrogate('DET', '2026-07-03', sites) === null,
    'temp surrogate: release 7DADM vs the flow-weighted 7DADM entering the reservoir (area weights without flows) plus the dam\'s allowance; only in its season; null without 7 days');
  const fx = JSON.parse(zl.gunzipSync(fs.readFileSync(path.join(__dirname, 'data', 'temptargets', 'surrogate-2026.json.gz'))).toString());
  const sum = {}; codes.forEach((c) => { sum[c] = TT.surrogateSummary(c, fx.sites, '2026-01-01', '2026-12-03'); });
  check(codes.every((c) => sum[c].judged >= 100) && sum.BCL.over === 0 && sum.FRN.share > 0.8 && sum.DET.byMonth['08'][1] === 0 && sum.DET.byMonth['10'][1] === sum.DET.byMonth['10'][0],
    'temp surrogate 2026: every dam judged ≥ 100 days; ' + codes.map((c) => c + ' ' + Math.round(sum[c].share * 100) + '%').join(', ') + ' warmer than inflow (Detroit cold in August, warm all of October)');
}

// ---- WFOP 2026 (effective 23 Feb 2026): ramp tables by date, change log, seasonal maximums as soft caps ----
{
  const RA = require('./js/ramps.js'), MF = require('./js/minflows.js'), EN = require('./js/schedule-engine.js');
  const now = Date.UTC(2026, 6, 1, 8), old = Date.UTC(2026, 0, 10, 8);
  const up = (c, q, t) => RA.limit(c, q, 'up', t, null, { night: true }).cfs, dn = (c, q, t) => RA.limit(c, q, 'down', t, null, { night: true }).cfs;
  check(up('HCR', 2500, now) === 500 && up('HCR', 2500, old) === 1000 && up('HCR', 9000, now) === 1500 && up('HCR', 18000, old) === 2000 && up('HCR', 1000, now) === 200 &&
    RA.limit('HCR', 1000, 'up', old, null, { night: true }).unit === 'ft' && dn('CGR', 3000, now) === 500 && dn('CGR', 3000, old) === 600 && dn('BCL', 3000, now) === dn('BCL', 3000, old) &&
    /WFOP 2026/.test(RA.get('FOS').src) && /WFOP 2025/.test(RA.get('FOS', old).src) && RA.EFF_2026 === Date.UTC(2026, 1, 23, 8),
    'ramps: 2026 WFOP from 23 Feb 2026 (Hills Creek up 300 / 500 / 800, max 1,500; low flow 200 cfs/hr; Cougar flood down-ramp 500 cfs/hr), 2025 tables before');
  check(RA.CHANGES.length >= 10 && RA.CHANGES.every((c) => c.code && c.table && c.item && c.from && c.to && c.eff === '2026-02-23' && /^https:\/\/public\.crohms\.org\/.*2026.*#page=\d+$/.test(c.url) && typeof c.affects === 'boolean') &&
    RA.CHANGES.filter((c) => c.affects).length === 12,
    'ramps.CHANGES: what the 2026 WFOP changed, each with table, from → to, effective date, page link and whether the site\'s numbers changed');
  const mx = (c, m, d) => MF.projectMax(c, Date.UTC(2026, m - 1, d, 20));
  check(mx('FOS', 3, 16).cfs === 3000 && mx('FOS', 5, 15).cfs === 3000 && mx('FOS', 5, 16) === null && mx('FOS', 9, 30).cfs === 3000 && mx('FOS', 10, 1) === null && mx('CGR', 9, 1).cfs === 580 && mx('CGR', 10, 1) === null &&
    MF.projectMax('FOS', Date.UTC(2025, 8, 10, 20)) === null && mx('FOS', 4, 1).srcLinks[0].url.indexOf('#page=8') > 0,
    'minflows.projectMax: Foster 3,000 cfs 16 Mar – 15 May and 1 – 30 Sep, Cougar 580 cfs in September (2026 WFOP; none before 23 Feb 2026)');
  // Minimums: from 23 Feb 2026 the WFOP table governs where it publishes one (owner decision), the BiOp elsewhere / before.
  const mn = (c, m, d, hi) => MF.projectMin(c, Date.UTC(2026, m - 1, d, 20), hi);
  check(mn('BCL', 9, 10, false).cfs === 1500 && mn('BCL', 8, 10, true).cfs === 1000 && mn('BCL', 10, 20, true).cfs === 1200 && mn('FOS', 3, 20, false).cfs === 1500 && mn('FOS', 7, 10, true).cfs === 800 &&
    mn('CGR', 6, 10, false).cfs === 400 && mn('DEX', 5, 20, true).cfs === 1200 && mn('LOP', 5, 20).cfs === 0 && mn('BLU', 6, 10).cfs === 50 && mn('COT', 7, 2).cfs === 50 &&
    mn('BCL', 9, 10, false).wfop && /#page=9$/.test(mn('BCL', 9, 10, false).srcLinks[0].url) && MF.projectMin('BCL', Date.UTC(2026, 1, 10, 20), true).biop === 1050 && MF.projectMin('DEX', Date.UTC(2026, 1, 20, 20), true).cfs === 1350,
    'minflows: from 23 Feb 2026 the 2026 WFOP minimums govern (Big Cliff 1,500 Sep – mid-Oct, 1,000 Jul 16 – Aug; Foster 1,500 / 800; Cougar 400 in June; Dexter 1,200 year-round); Blue River, Coast Fork, Fern Ridge keep the BiOp; BiOp before');
  check(MF.projectMax('DEX', Date.UTC(2026, 8, 10, 20)).cfs === 3500 && MF.projectMax('FAL', Date.UTC(2026, 8, 10, 20)).cfs === 400 && /Overview\.pdf#page=7$/.test(MF.projectMax('DEX', Date.UTC(2026, 8, 10, 20)).srcLinks[0].url),
    'minflows.projectMax: Table OVE-3 adds Dexter 3,500 and Fall Creek 400 cfs through 30 Sep (when possible)');
  const t0 = Date.UTC(2026, 8, 10, 7), rat = { xs: [700, 800], ys: [0, 100000] };
  const mk = (pool) => ({ t0, hours: 72, mode: 'rule', ramp: 100, ramps: 'flat', tier: 'mid', bounds: 'flag',
    projects: { CGR: { name: 'Cougar', rating: rat, pool: { v: pool, t: t0 }, Q0: 400, inflowMean: 300, fc: null, ruleNow: 760, ruleEnd: 760, pubEnd: null, hist: null } }, gauges: {} });
  const a = EN.build(mk(760.5)).projects[0], b = EN.build(mk(765)).projects[0];
  check(a.cap && a.cap.cfs === 580 && a.cap.kept && Math.max.apply(null, a.profile) <= 580.5 && b.cap && !b.cap.kept && Math.max.apply(null, b.profile) > 580 && b.reasons.some((r) => /seasonal maximum of 580 cfs/.test(r)),
    'schedule: the WFOP seasonal maximum caps the release (Cougar 580 cfs in September) unless the pool would then end above its target (soft cap)');
}

// ---- Time-aware ramp model for the Calculator (js/ramps.js timed(): clock day / night rates, daily limits, rules by date) ----
{
  const RA = require('./js/ramps.js'), D = require('./js/drawdown.js'), H6 = 3600e3;
  const st = RA.stage({ xs: [1, 2, 3, 4, 5, 6, 8, 10], ys: [100, 400, 900, 1600, 2500, 3600, 6400, 10000] }, 0);
  const t0 = Date.UTC(2026, 6, 10, 15), tm = RA.timed('CGR', st, 100, t0), nm = RA.model('CGR', st, 100);
  const a = tm.time(1100, 300, 0), b = nm.time(1100, 300), p = []; for (let h = 0; h <= Math.ceil(a); h++) p.push(tm.along(1100, 300, h, 0));
  const over = p.some((q, h) => h && Math.abs(q - p[h - 1]) > RA.limit('CGR', p[h - 1], 'down', t0 + (h - 1) * H6, st).cfs + 0.5);
  const day24 = p.slice(0, 25), dropFrac = 1 - Math.min.apply(null, day24) / Math.max.apply(null, day24);
  const hcrJul = RA.timed('HCR', st, 100, t0).time(400, 1400, 0), hcrFeb = RA.timed('HCR', st, 100, Date.UTC(2026, 1, 10, 15)).time(400, 1400, 0);
  const rt = D.makeRating([600, 650], [0, 50000]), plan = D.plan({ rating: rt, S0: rt.stor(630), St: rt.stor(625), t0, tEnd: t0 + 5 * 24 * H6, Q0: 1100, inflow: 300, ru: 1, rd: 1, rampModel: tm, Qmin: 300, dtHr: 1 });
  check(a > b && !over && dropFrac <= 0.5 + 1e-6 && hcrJul < 6 && hcrFeb > 24 && plan.status === 'ok' && plan.schedule.every((r, i, s) => !i || r.O == null || s[i - 1].O == null || Math.abs(r.O - s[i - 1].O) <= RA.limit('CGR', s[i - 1].O, r.O > s[i - 1].O ? 'up' : 'down', s[i - 1].t, st).cfs + 0.5),
    'ramps.timed: the Calculator plans with the clock (day / night) rate and the daily limits (Cougar 1,100 → 300 cfs: ' + a.toFixed(1) + ' h vs ' + b.toFixed(1) + ' h night-only without daily limits; never above the hour\'s limit; ≤ 50% a day) and the rules in force on the date (Hills Creek up 400 → 1,400 cfs: ' + hcrJul.toFixed(0) + ' h in July 2026, ' + hcrFeb.toFixed(0) + ' h under the 2025 table)');
}

// ---- Cited sources link to the document: every rule-table citation carries srcLinks [{ text, url (https) }] ----
{
  const MF = require('./js/minflows.js'), RA = require('./js/ramps.js'), WY = require('./js/wateryear.js'), TT = require('./js/temptargets.js');
  const HOSTS = /^https:\/\/(www\.fisheries\.noaa\.gov|www\.bpa\.gov|public\.crohms\.org|www\.oregon\.gov)\//, bad = [];
  const ok = (r, what) => { if (!r) return; if (!r.src || !Array.isArray(r.srcLinks) || !r.srcLinks.length || !r.srcLinks.every((l) => l && l.text && HOSTS.test(l.url))) bad.push(what); };
  for (let m = 0; m < 12; m++) {
    const t = Date.UTC(2026, m, 15, 20);
    Object.keys(MF.PROJECT).forEach((c) => { ok(MF.projectMin(c, t, true), 'minflows ' + c); ok(MF.projectMin(c, t, false), 'minflows ' + c + ' low'); });
    ['low', 'mid', 'high'].forEach((k) => ok(MF.mainstemMin(t, k), 'mainstem ' + m + ' ' + k));
    ok(WY.season(t, () => 1.1e6, () => 0.7), 'water year ' + m);
  }
  Object.keys(RA.RULES).forEach((c) => { [100, 5000, 20000].forEach((q) => ok(RA.describe(c, q, null, Date.UTC(2026, 6, 1, 20)), 'ramps ' + c + ' ' + q)); ok(RA.get(c), 'ramp default ' + c); });
  const tl = [TT.LINKS.biop, TT.LINKS.tmdl].concat(Object.keys(TT.LINKS.tables).map((k) => TT.LINKS.tables[k]));
  check(!bad.length && tl.every((l) => HOSTS.test(l.url)) && MF.LINKS.trib.url.indexOf('#page=71') > 0 && /#page=52$/.test(WY.SRC_LINKS[0].url) && RA.LINKS.BCL[0].text === 'WFOP 2026 Table NS-3' && RA.linksAt('BCL', Date.UTC(2026, 0, 10))[0].text === 'WFOP 2025 Table NS-3',
    'cited sources: minimum flows, mainstem minimums, ramp limits, water year and temperature targets each carry srcLinks to the source document (NMFS 2024 BiOp, WVS SEIS App. A, 2025 WFOP chapters, 2025 / 2026 WFOP chapters by date, ODEQ TMDL, WBR 2019) with the table page' + (bad.length ? ' — missing: ' + bad.slice(0, 5).join(', ') : ''));
}

// ---- Impossible water temperatures are missing data (js/temptargets.js okTemp) ----
{
  const TT = require('./js/temptargets.js'), zl = require('zlib'), t0 = Date.UTC(2026, 9, 2, 8), Hm = 3600e3;
  const ser = { t: [], v: [] }; for (let i = 0; i < 24; i++) { ser.t.push(t0 + i * Hm); ser.v.push(i < 12 ? 14 : i < 20 ? -0.1 : i < 22 ? -999999 : 40); }
  const ds = TT.dailyStats(ser), d = ds['2026-10-02'];
  check(TT.okTemp(0) && TT.okTemp(22.5) && !TT.okTemp(-0.1) && !TT.okTemp(-999999) && !TT.okTemp(35.1) && !TT.okTemp(NaN) && !TT.okTemp(null) && (!d || (d.min >= 0 && d.max <= 35)),
    'temp sanity: readings below 0 °C or above 35 °C and USGS sentinels are dropped before daily stats');
  check(TT.dayMean({ max: 16.9, min: -0.1, mean: 7.2 }) === null && TT.dayMean({ max: 17.5, min: 16.7, mean: 17.2 }) === 17.2 && TT.dayMean({ mean: 12 }) === 12,
    'temp sanity: a daily mean is dropped when that day\'s minimum is impossible (USGS 14169000, 1 Oct 2026: max 16.9, min −0.1, mean 7.2)');
  const fx = JSON.parse(zl.gunzipSync(fs.readFileSync(path.join(__dirname, 'data', 'temptargets', 'surrogate-2026.json.gz'))).toString());
  const oct = []; for (let k = 1; k <= 31; k++) { const r = TT.surrogate('FRN', '2026-10-' + String(k).padStart(2, '0'), fx.sites); if (r && r.season) oct.push(r); }
  check(fx.sites['14169000'].tmax['2026-10-05'] === -0.1 && oct.length && oct.every((r) => r.release >= 0 && r.excess > -10), 'temp sanity: Fern Ridge\'s stuck −0.1 °C (2–14 Oct 2026) no longer gives "−14 °C vs inflow"');
}

// ---- Morning brief (scripts/brief.js via scripts/alerts.js) ----
{
  const B = require('./scripts/brief.js'), AL = require('./scripts/alerts.js'), W = require('./js/weather.js'), HR = 3600e3;
  const cfg = AL.normalize(unmute(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8')))).cfg;
  const six = Date.parse('2026-12-10T14:05:00Z'), b = cfg.brief;
  check(b.on && b.hour === 6 && b.sections.length === 6 && B.due(b, {}, six) && !B.due(b, {}, six - 20 * 60e3) && !B.due(b, { brief: { day: '2026-12-10' } }, six) && B.due(b, { brief: { day: '2026-12-09' } }, six) &&
    !B.due(b, {}, Date.parse('2026-12-11T02:30:00Z')) && !B.due(Object.assign({}, b, { on: false }), {}, six),
    'brief: due once a day at or after 06:00 Pacific (not before, not twice, not after 18:00, not when off)');
  const w = []; const nb = B.normalizeBrief({ on: 'yes', hour: 25, sections: ['rain', 'bogus'], offFt: 3 }, w);
  check(w.length === 3 && nb.on === true && nb.hour === 6 && nb.sections.length === 6 && nb.offFt === 3, 'brief: bad config fields fall back to defaults with a warning');
  const ser = (vals, t1) => ({ t: vals.map((_, i) => t1 - (vals.length - 1 - i) * HR), v: vals });
  const out = {}, elev = {};
  out.FOS = ser(Array(15).fill(1374).concat(Array(12).fill(2082)), six); out.HCR = ser(Array(27).fill(400), six);
  elev.GPR = ser(Array(27).fill(780).map((v, i) => v + i * 0.06), six); elev.HCR = ser(Array(27).fill(1447), six);
  const d = { out, elev, targets: { GPR: 920, HCR: 1448 }, rain: { CGR: { past24: 0.2, next24: 1.4 }, BLU: { past24: 0.1, next24: 1.0 } },
    crests: [{ id: 'willamette-harrisburg', name: 'Willamette at Harrisburg', stage: 12.4, units: 'ft', t: six + 2 * 864e5, category: 'action' }],
    mainstem: { salem: { now: 10300, min: 6500 }, albany: { now: 4840, min: 5000 } },
    state: { 'rain:McKenzie': { active: true }, 'rain:Long Tom': { active: true }, 'release:DET': { at: six - 3 * HR, from: 2242, to: 1380 }, 'net:BLU': { active: true, net: -112 }, 'surge:CGR': { at: six - 2 * HR, base: 1618, v: 2227 }, 'gage:HCR': { inflow: { active: true } }, gap: { codes: ['DOR'] },
      'poolfc:GPR': { active: true, dir: 'below' }, 'mainstemFc:albany': { active: true } } };
  const m = B.build(d, cfg, six, AL.namesFrom(H), { eff: AL.eff, localArea: W.localArea }), L = m.message.split('\n');
  const want = ['Releases overnight', 'FOS 1,374 → 2,082 cfs', 'Pools', 'GPR −138.4 ft vs tgt, +1.4 ft/d', 'Rain past / next 24h, in', 'RAIN', 'Crests ≥ action, 5 days', 'Harrisburg 12.4 ft Sat action',
    'Salem 10,300 cfs · min 6,500', 'Albany 4,840 cfs, BELOW min 5,000', 'Alerts', 'Heavy rain LT, McK', 'HCR gage suspect', 'No inflow: DOR', 'Albany fcst below min', 'BLU net −112', 'GPR pool fcst below tgt', 'DET release 2,242 → 1,380', 'CGR surge 1,618 → 2,227'];
  check(m.title === 'Willamette · brief Thu, Dec 10' && L.length === want.length && L.every((l, i) => (want[i] === 'RAIN' ? /^McK 0\.\d \/ 1\.\d$/.test(l) : l === want[i]) && l.length <= 40) && /#\/compare\?s=HCR,LOP,.*FOS&r=3d$/.test(m.click),
    'brief: a short header per section and one item per line (≤ 40 characters) — releases, pools off target or fast, basin rain, NWS crests, Salem / Albany vs minimum, active alerts; click opens Compare with all dams — got ' + JSON.stringify(L));
  const mOut = B.build(Object.assign({}, d, { out: {} }), cfg, six, AL.namesFrom(H), { eff: AL.eff, localArea: W.localArea });
  check(mOut.message.split('\n')[0] === 'Releases: no USACE data' && L[0] === 'Releases overnight',
    'brief: with no USACE release data at all (feed down) it says so, not "no big changes" — got ' + mOut.message.split('\n')[0]);
}

// ---- Small-pool inflow (js/inflowsmooth.js, scripts/inflow-smooth-eval.js) ----
{
  const IS = require('./js/inflowsmooth.js'), HR = 3600e3, t0 = Date.UTC(2026, 6, 1);
  const rt = { xs: [100, 110], ys: [1000, 2000] };   // 100 ac-ft per ft
  const elev = { t: [], v: [] }, out = { t: [], v: [] }, spiky = { t: [], v: [] };
  for (let i = 0; i <= 12; i++) { elev.t.push(t0 + i * HR); elev.v.push(100 + 0.1 * i + (i % 2 ? 0.01 : -0.01)); out.t.push(t0 + i * HR); out.v.push(500); spiky.t.push(t0 + i * HR); spiky.v.push(i % 3 === 0 ? 2500 : 600); }
  const mb = IS.massBalance(out, elev, rt, t0 + 12 * HR, 6), md = IS.median(spiky, t0 + 12 * HR, 12);
  check(Math.abs(mb - (500 + 10 * IS.CFS_PER_ACFT_HR)) < 15 && md === 600 && IS.massBalance(out, { t: [t0], v: [100] }, rt, t0 + 12 * HR, 6) === null,
    'inflow smoothing: mass balance = mean outflow + least-squares storage slope (10 ac-ft/h → +121 cfs, reading jitter ignored); 12-h median drops spikes');
  const b = IS.best('BCL', { inflow: spiky }, null, t0 + 6 * HR, t0 + 12 * HR), same = IS.best('FRN', { inflow: spiky }, null, t0, t0 + 12 * HR);
  check(IS.BEST.BCL.method === 'median' && IS.BEST.DOR.method === 'massBalance' && !IS.BEST.FRN && !IS.BEST.COT && b.v.every((v) => v === 600) && same === spiky,
    'inflow smoothing: Big Cliff uses a 12-h median, Dorena a 6-h mass balance; Fern Ridge / Cottage Grove unchanged (their summer negatives are evaporation, not noise)');
  const ev = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'inflowcheck', 'eval-2026.json'), 'utf8')), P = ev.projects;
  check(P.BCL.methods.median12.noise < 20 && P.BCL.methods.current.noise > 200 && P.DOR.methods.mb6.mae < P.DOR.methods.current.mae && P.FRN.methods.current.negHours > 0.25 && P.FRN.methods.median12.negHours > 0.25,
    'inflow smoothing: the year evaluation backs the choices (BCL noise ' + P.BCL.methods.current.noise + ' → ' + P.BCL.methods.median12.noise + ' cfs/h; DOR daily MAE ' + P.DOR.methods.current.mae + ' → ' + P.DOR.methods.mb6.mae + ' cfs; FRN negatives persist under every method)');
}

// ---- Morning brief as a file for MCP (scripts/brief.js record / save -> data/brief/latest.json + archive) ----
{
  const BR = require('./scripts/brief.js'), AL = require('./scripts/alerts.js'), os = require('os'), now = Date.UTC(2026, 11, 30, 14, 5);
  const cfg = AL.normalize({ brief: { sections: ['releases', 'crests', 'alerts'] } }).cfg;
  const m = BR.build({ out: {}, crests: [], state: { 'release:HCR': { at: now - 3600e3, from: 800, to: 500 } } }, cfg, now, {}, { eff: AL.eff });
  const rec = BR.record(m, now), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-'));
  fs.mkdirSync(path.join(dir, 'archive')); fs.writeFileSync(path.join(dir, 'archive', '2026-10-01.json'), '{}'); fs.writeFileSync(path.join(dir, 'archive', '2026-12-20.json'), '{}');
  BR.save(dir, rec, now, 30);
  const arc = fs.readdirSync(path.join(dir, 'archive')).sort(), back = JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8'));
  const flat = rec.items.reduce((a, it) => a.concat([it.head], it.lines), []);
  check(rec.generatedAt === '2026-12-30T14:05:00.000Z' && rec.day === '2026-12-30' && rec.text === m.message && flat.join('\n') === m.message &&
    rec.items.map((i) => i.section).join() === 'releases,crests,alerts' && rec.items[2].lines[0] === 'HCR release 800 → 500' && back.text === m.message &&
    arc.join() === '2026-12-20.json,2026-12-30.json' && /data\/brief/.test(fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'alerts.yml'), 'utf8')) &&
    /B\.save\(path\.join\(ROOT, 'data', 'brief'\)/.test(fs.readFileSync(path.join(__dirname, 'scripts', 'alerts.js'), 'utf8')),
    'morning brief file: { generatedAt, day, title, text, items[{ section, head, lines }], link }; items rebuild the text; latest.json + a daily archive copy, 30 days kept; written by the alerts run and committed');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- Forecast alerts (scripts/alerts-forecast.js): pool forecast passing its target, NWS mainstem below minimum ----
{
  const AF = require('./scripts/alerts-forecast.js'), AL = require('./scripts/alerts.js'), HR = 3600e3, t0 = Date.UTC(2026, 11, 10, 16);
  const nf = AL.normalize(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8'))).cfg;
  check(nf.defaults.poolfc.on === false && nf.mainstemFc.on === false && nf.defaults.poolfc.hours === 36, 'forecast alerts: off by default (pool forecast 36 h, mainstem 5 days)');
  // Pool falling 0.15 ft/h from 782.7 against a 780 ft target: line crosses at 19 h (780.0 at 18 h is still on target); the band (±1 ft) at 25 h.
  const v = [], lo = [], hi = []; for (let h = 0; h <= 80; h++) { v.push(782.7 - 0.15 * h); lo.push(v[h] - 1); hi.push(v[h] + 1); }
  const f = { t0, v, lo, hi }, tgt = () => 780;
  const cl = AF.crossing(f, tgt, 36, 'line'), cb = AF.crossing(f, tgt, 36, 'band'), cn = AF.crossing(f, tgt, 12, 'line');
  check(cl.lead === 19 && cl.dir === 'below' && !cl.band && cb.lead === 25 && cb.band && cn === null && AF.crossing(f, () => null, 36, 'line') === null,
    'forecast alerts: crossing = first hour the forecast line (or its whole band) passes the target within the window');
  const cfg = AL.normalize({ projects: { GPR: { poolfc: { on: true, hours: 36, confidence: 'line' } } }, mainstemFc: { on: true, days: 5 }, rain: { basins: {} } }).cfg;
  const names = { GPR: { name: 'Green Peter', id: 'green-peter' } };
  const fcA = { t: [t0 + 30 * HR, t0 + 60 * HR, t0 + 200 * HR], flow: [5600, 4810, 4500] };
  const a1 = AF.evaluate({ poolfc: { GPR: { f, tgt } }, mainstem: { albany: { fc: fcA, min: 5000 } } }, {}, cfg, t0, names, AL.eff);
  const a2 = AF.evaluate({ poolfc: { GPR: { f, tgt } }, mainstem: { albany: { fc: fcA, min: 5000 } } }, a1.state, cfg, t0 + 6 * HR, names, AL.eff);
  const flat = { t0, v: v.map(() => 782.7), lo: v.map(() => 781.7), hi: v.map(() => 783.7) };
  const a3 = AF.evaluate({ poolfc: { GPR: { f: flat, tgt } } }, a1.state, cfg, t0 + 12 * HR, names, AL.eff);
  const gm = a1.msgs.find((m) => m.key === 'poolfc:GPR'), am = a1.msgs.find((m) => m.key === 'mainstemFc:albany');
  check(gm && gm.title === 'Green Peter · pool forecast below target' && /^Below target in ~19 h\nTarget 780\.0 ft\nTrend −3\.6 ft\/day\n\d\d:\d\d PT$/.test(gm.message) && am && am.title === 'Albany · forecast below minimum' && /^Forecast 4,810 cfs\n\w{3} \d\d:\d\d PT\nMinimum 5,000 cfs\n/.test(am.message) &&
    a2.msgs.length === 0 && a3.state['poolfc:GPR'].active === false && AF.evaluate({ poolfc: { DEX: { f, tgt } } }, {}, AL.normalize({ defaults: { poolfc: { on: true } } }).cfg, t0, {}, AL.eff).msgs.length === 0,
    'forecast alerts: pool and mainstem forecast alerts fire once per event, re-arm when the forecast clears; Dexter / Big Cliff have no target crossing — got ' + JSON.stringify([gm && gm.title, gm && gm.message, am && am.title, am && am.message]));
  const bt = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'forecast-backtest.json'), 'utf8')), r36 = bt.runs.find((r) => r.hours === 36 && r.confidence === 'band');
  check(r36 && Object.keys(r36.projects).length === 11 && r36.projects.LOP.falseAlarm <= 0.1 && r36.projects.DET.warned >= 4,
    'forecast alerts: backtest of the pool alert on the fixture year (36 h, band: LOP ' + Math.round(r36.projects.LOP.falseAlarm * 100) + '% false alarms, DET ' + r36.projects.DET.warned + ' of ' + r36.projects.DET.realCrossings + ' crossings warned)');
}

// ---- Scorecard (#/scorecard, js/views/scorecard.js; data/scorecards/) ----
{
  const scs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'scorecard.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), rt = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8');
  const sidx = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'scorecards', 'index.json'), 'utf8'));
  const body = scs.slice(scs.indexOf('  // Rank of `year`'), scs.indexOf('  // Sparkline'));
  const rankOf = new Function(body + '\nreturn rankOf;')();
  const r1 = rankOf([10, 20, 30, 40, 50, 60], 60, 'hi'), r2 = rankOf([10, 20, 30, 40, 50, 60], 10, 'hi'), r3 = rankOf([5, 9, 1, 0], 9, 'lo'), r4 = rankOf([1, null], 1, 'hi'), r5 = rankOf([1, 2, 3], 2, null);
  check(r1.rank === 1 && !r1.worst && r2.rank === 6 && r2.worst && r3.rank === 4 && r3.worst && r4 === null && r5 === null,
    'scorecard: each value ranked among the project\'s own years (higher or lower is better); amber only in its worst third; no rank for information-only columns or under 3 years');
  check(/var ROUTES = \['overview', 'compare', 'weather', 'tools', 'schedule', 'scorecard', 'fish', 'alerts', 'sources', 'docs', 'glance', 'install'\]/.test(rt) && /<a href="#\/scorecard" data-route="scorecard">Scorecard<\/a>/.test(idx) &&
    /data-view="scorecard"/.test(idx) && idx.indexOf('js/views/scorecard.js') > idx.indexOf('js/views/schedule.js') && sidx.years.length >= 12 &&
    /class="num na" title="Re-regulated below: no limit of its own">no limit<\/td>/.test(scs) && /Years before 2024 are graded against the 2024 BiOp minimums/.test(scs) && /<details class="sc-notes"><summary>How it is graded \(/.test(scs),
    'scorecard: its own route after Schedule; year chips (dry years amber), one projects × metrics table with sparklines of the yearly median, "no limit" for the re-regulated dams, Salem / Albany line, caveat and the year\'s notes');
}

// ---- Scorecard graded against what was achievable (benchmark / reach / supply from claude/schedule-scorecards) ----
{
  const scs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'scorecard.js'), 'utf8');
  const isShort = new Function('var SHORT = 0.75;\n' + scs.slice(scs.indexOf('  function isShort'), scs.indexOf('  function cell(c, code)')) + '\nreturn isShort;')();
  check(isShort('pool', { v: 4.2, a: 12 }) && !isShort('pool', { v: 2.5, a: 2.2 }) && !isShort('pool', { v: 2.2, a: 3.6 }) && isShort('min', { v: 23.2, a: 55.7 }) && !isShort('min', { v: 53.5, a: 70.3 }) && !isShort('min', { v: 61.3, a: 68.6 }) &&
    isShort('refill', { v: -10, score: 0.6 }) && !isShort('refill', { v: -10, score: 0.83 }) && !isShort('pool', null),
    'scorecard: amber only when actual is well under achievable (under 75 % of it and ≥ 5 points short; refill by its score) — not on raw values');
  const y21 = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'scorecards', '2021.json'), 'utf8'));
  check(/<br>' \+ sparkBasin\(\)/.test(scs) && /scoreCell\(pp && pp\.benchmark, pp && pp\.supply, code\)/.test(scs) && /'± vs ' \+ esc\(sup\.class\) \+ '-yr avg'/.test(scs) && /'± vs expected'/.test(scs) && /Score <span class="hint">' \+ scoreVs\(bb && bb\.supply\)/.test(scs) && /var sub = d == null \? '' : signed\(d\);/.test(scs) && /' years: ' \+ \(sup\.classYears/.test(scs) &&
    /ft<\/span>' \+ \(x\.score != null \? ' · ' \+ Math\.round\(x\.score \* 100\) \+ ' %'/.test(scs) && /out of reach ' \+ x\.out \+ ' d/.test(scs) &&
    /class="sc-basinrow"/.test(scs) && /mainsCell\('Albany', bbm\.albany\)/.test(scs) && !/chievable/.test(scs) && /'actual \/ reachable'/.test(scs) && y21.basin.benchmark.composite != null && y21.projects.FOS.benchmark.pool.bound >= y21.projects.FOS.benchmark.pool.actual && y21.basin.benchmark.albany.bound != null && y21.projects.DET.benchmark.reach.daysOutOfReach > 0,
    'scorecard: 0–100 score leads, each cell just the score and a signed delta ("66 +2") against the comparison named once in the header ("± vs insufficient-yr avg", else "± vs expected"); tooltip lists the class years and scores; basin sparkline, refill as May 15 pool · % of possible on the face (possible and target under it), actual / reachable (pool) or / possible per metric — the word "achievable" is gone, "out of reach N d", basin row with Salem / Albany actual / possible');
}

// ---- Board: "vs target" tooltip with feeds missing (rule curve, pool or target not loaded) ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  const fn = app.slice(app.indexOf('  function govTip(gv, r, el, code)'), app.indexOf('  function govShort(g)'));
  const govTip = new Function('function fmt(n, d) { return Number(n).toFixed(d || 0); }\nfunction signed(n, d) { return (n > 0 ? "+" : n < 0 ? "−" : "±") + fmt(Math.abs(n), d); }\n' + fn + '\nreturn govTip;')();
  const tg = { v: 1540, label: 'injunction', kind: 'target' }, rule = { v: 1550 }, pool = { v: 1545 };
  let ok = true, out = [];
  try {
    out = [govTip(tg, null, pool), govTip(tg, rule, null), govTip(tg, null, null), govTip(tg, rule, pool), govTip({ v: 1550, label: 'rule curve', kind: 'rule' }, null, null), govTip(null, rule, pool)];
  } catch (e) { ok = false; }
  check(ok && /it supersedes the rule curve\)$/.test(out[0]) && /rule curve, 1550\.0 ft\)$/.test(out[1]) && /supersedes the rule curve\)$/.test(out[2]) && /pool −5\.0 ft vs rule\)$/.test(out[3]) &&
    out[4] === 'Rule curve 1550.0 ft today' && out[5] === '' && /govTip\(gv, r, el, p\.code\)\) \+/.test(app),
    'board: "vs target" tooltip never throws with the rule curve, the pool or the target missing (rule-kind target with a null rule curve falls back to the target value)');
}

// ---- Browser smoke test (scripts/smoke.js, run by CI) ----
{
  const sm = fs.readFileSync(path.join(__dirname, 'scripts', 'smoke.js'), 'utf8'), wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'check.yml'), 'utf8');
  check(/var ROUTES = / .test(sm) && /page\.on\('pageerror'/.test(sm) && /'blocked', 'empty'/.test(sm) && /r\.abort\(\)/.test(sm) && /node scripts\/smoke\.js/.test(wf) && /playwright install --with-deps chromium/.test(wf),
    'smoke: every route in one browser session with the APIs blocked and then empty, failing on any page error; run in CI');
}

// ---- Scorecard page notes (bounds; minimum always possible) ----
{
  const scs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'scorecard.js'), 'utf8');
  const pageNotes = new Function(scs.slice(scs.indexOf('  function pageNotes(doc)'), scs.indexOf('  function render()')) + '\nreturn pageNotes;')();
  const y21 = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'scorecards', '2021.json'), 'utf8'));
  const n1 = pageNotes(y21), n2 = pageNotes({ projects: { FOS: { benchmark: { minimum: { bound: 92 } } } }, basin: {} });
  check(n1.length === 2 && /every miss was an operating choice/.test(n1[1]) && /actual ≤ bound/.test(n1[0]) && n2.length === 1 && pageNotes(null).length === 0 && /pageNotes\(doc\)\.concat/.test(scs),
    'scorecard: folded notes start with how the upper bounds read, and say every minimum miss was an operating choice only when the minimum was 100 % possible everywhere that year');
}

// ---- Travel-time map (js/travelmap.js; Tools › River; link from the what-if bar) ----
{
  const T = require('./js/travelmap.js'), ts = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8');
  const P = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'params.json'), 'utf8')), Dm = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'routing', 'distances.json'), 'utf8'));
  const m = T.build(P, Dm), path_ = (a, b) => m.paths.find((p) => p.from === a && p.to === b);
  const sumDS = ['14150000>14152000', '14152000>14166000', '14166000>14171600', '14171600>14174000', '14174000>14191000'].reduce((s, k) => s + P.reaches[k].lag + P.reaches[k].n * P.reaches[k].k, 0);
  const svg = T.svg(m), html = T.html(P, Dm), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(T.travelH({ reaches: { 'a>b': { lag: 1, n: 2, k: 0.25 } } }, 'a>b') === 1.5 && T.travelH(P, 'x>y') === null &&
    m.edges.every((e) => T.NODES[e.a] && T.NODES[e.b] && e.h != null && e.mi != null) && m.edges.length === Object.keys(T.DOWN).length + T.SPURS.length &&
    Math.abs(path_('14150000', '14191000').h - sumDS) < 1e-9 && path_('14181500', '14191000').h > 15 && path_('14150000', '14191000').h > 25 && m.paths.every((p) => p.h != null),
    'travel map: each reach = lag + n·k from the routing fit, every station placed, path totals summed down the network (Dexter → Salem ' + Math.round(path_('14150000', '14191000').h) + ' h, Big Cliff → Salem ' + Math.round(path_('14181500', '14191000').h) + ' h)');
  check(/<svg class="tm-svg" viewBox="0 0 \d+ \d+"/.test(svg) && (svg.match(/class="tm-dam"/g) || []).length === 9 && (svg.match(/class="tm-g"/g) || []).length === 12 && />Hills Creek</.test(svg) && /Dexter → Salem/.test(html) &&
    /<section class="tl-card tm-card" data-tm>/.test(ts) && /H\.routing\.load\(\), H\.http\.fetchJson\('data\/routing\/distances\.json'/.test(ts) && /if \(open && c\.hasAttribute\('data-tm'\)\) ttFill\(\);/.test(ts) &&
    /data-cp-tt title=/.test(cmp) && /sessionStorage\.setItem\('wvhd:tools-tt-go', '1'\)/.test(cmp) && idx.indexOf('js/travelmap.js') > 0 && idx.indexOf('js/travelmap.js') < idx.indexOf('js/views/tools.js'),
    'travel map: Tools › Downstream card (folded by default, remembered like every card), drawn on open from params / distances; "travel times ↗" in the what-if bar opens it');
}

// ---- Weather page (#/weather, js/views/weather.js; data/weather/*, data/geo/*) ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const WV = require('./js/views/weather.js'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), rs = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8');
  const ws = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8');
  const el = [1000, 5000], HR = 3600e3;
  const iss = { t0: 0, codes: { CGR: [0.1, 0.2, 0.3, 0.4] } };
  check(WV._rainShare(7000, el, 1000) === 1 && WV._rainShare(2000, el, 1000) === 0 && WV._rainShare(4000, el, 1000) === 0.5 && WV._rainShare(null, el) === null &&
    Math.abs(WV._rainShareOver([0.1, 0.1, 0], [4000, 6000, 6000], el, 72, 1000) - 0.75) < 1e-9 && WV._rainShareOver([0, 0], [4000, 4000], el, 72, 1000) === null &&
    Math.abs(WV._issueSum(iss, 'CGR', 0, 2 * HR) - 0.3) < 1e-9 && WV._issueSum(iss, 'CGR', 0, 9 * HR) === null && WV._issueSum(iss, 'FOS', 0, HR) === null &&
    WV._shade(0.05) !== WV._shade(1.5) && WV._shade(null) === '#20242a',
    'weather: rain share of a basin from the snow level (freezing − 1000 ft, linear hypsometry; rain-weighted over 72 h), archived cycle totals over the same 72 h, 72 h shading');
  check(/'compare', 'weather', 'tools'/.test(rs) && /<a href="#\/weather" data-route="weather">Weather<\/a>/.test(idx) && /data-view="weather"/.test(idx) && /js\/views\/weather\.js\?v=/.test(idx) &&
    /\['models', 'ensemble', 'ar', 'verify', 'huc8', 'project-basins', 'models-archive'\]\.forEach/.test(ws) && /data-wx-b="' \+ c \+ '"/.test(ws) && /atmospheric river \(coast proxy\)/.test(ws) && /models agree/.test(ws) && /v && v\.line/.test(ws) && /H\.travelMap/.test(ws),
    'weather: own route and nav link; map of the drainages above the dams shaded by the 72 h median (tap to select), basin table with ensemble range, chance ≥ 1 in and model agreement, selected-basin chart (hourly rain, ensemble band, snow level vs basin), storm outlook (AR proxy, NWS alerts), revisions by cycle, the verification line');
}

// ---- One Weather page: Outlook · Storm tracker · Forecast vs reality; page menu (six tabs + More; phone menu) ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), rt = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8'), ws = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  const NAV = require('./js/nav.js'), SK = require('./js/views/storm.js'), W = require('./js/weather.js'), WV = require('./js/views/weather.js');
  const ROUTES = JSON.parse(/var ROUTES = (\[[^\]]*\])/.exec(rt)[1].replace(/'/g, '"'));
  const navHtml = idx.slice(idx.indexOf('<nav class="tabs routes" id="nav"'), idx.indexOf('</nav>', idx.indexOf('<nav class="tabs routes" id="nav"')));
  const links = (navHtml.match(/data-route="[a-z]+"/g) || []).map((x) => x.slice(12, -1));
  const moreHtml = navHtml.slice(navHtml.indexOf('nav-more-list'));
  const moreLinks = (moreHtml.match(/data-route="[a-z]+"/g) || []).map((x) => x.slice(12, -1));
  check(ROUTES.length === 12 && ROUTES.indexOf('forecasts') < 0 && links.length === 11 && links.join() === NAV.MAIN.concat(NAV.MORE).join() && moreLinks.join() === NAV.MORE.join() &&
    NAV.MAIN.length === 6 && NAV.MORE.length === 5 && ROUTES.filter((r) => r !== 'glance').every((r) => links.filter((l) => l === r).length === 1) &&
    NAV.label('docs') === 'Docs' && NAV.label('weather') === 'More' && NAV.label('install') === 'Add to phone' &&
    /<button type="button" class="nav-menu" id="nav-menu" aria-expanded="false" aria-controls="nav-list">/.test(navHtml) && /class="nav-more-b" id="nav-more-b" aria-expanded="false"/.test(navHtml) &&
    idx.indexOf('src="js/nav.js') > idx.indexOf('src="js/router.js') && /js\/nav\.js\?v=/.test(idx) &&
    /@media \(max-width: 760px\) \{\n  \.topbar > \.tabs \{ position: relative; width: auto; flex: 0 0 auto; order: -3; \}/.test(css) && /\.tabs\.open \.nav-list \{ display: flex; \}/.test(css) && /\.nav-more\.open \.nav-more-list \{ display: flex; \}/.test(css) && /\.nav-more\.on \.nav-more-b \{ color: #000; background: var\(--amber\)/.test(css),
    'page menu: 11 pages after the Weather merge (Forecasts gone): six tabs (Overview, Compare, Weather, Schedule, Tools, Fish) + More (Scorecard, Alerts, Sources, Docs, Add to phone; the button names the page when it is one of them); phone ≤ 760 px: one menu button with the page name opening the whole list');
  check(WV._pane('#/weather') === 'outlook' && WV._pane('#/weather/storm') === 'storm' && WV._pane('#/weather/history?d=LOP') === 'history' && WV._pane('#/weather/stormy') === 'outlook' &&
    !/wx-subs|data-wx-tab/.test(idx) && !/wx-subs/.test(css) &&
    /<div class="view-body" data-wx-pane="outlook"><\/div>\n      <section class="wx-storm" id="wx-storm" aria-label="Storm watch"><h3 class="wx-h3">Storm watch<\/h3><div data-wx-pane="storm"><\/div><\/section>\n      <details class="wx-hist" id="wx-history"><summary><b>Forecast vs reality<\/b>/.test(idx) &&
    /H\.fcstview\.view\.render\(el, st\.sel\)/.test(ws) && /H\.storm\.render\(st\.el\.querySelector\('\[data-wx-pane="storm"\]'\)\)/.test(ws) && /ev\.detail\.route === 'weather'\) showPane\(\)/.test(ws) &&
    /if \(p === 'history' && det\) \{ det\.open = true; openHistory\(\); \}/.test(ws) && /det\.addEventListener\('toggle', function \(\) \{ if \(det\.open\) openHistory\(\); \}\)/.test(ws) && /tgt\.scrollIntoView\(\{ block: 'start' \}\)/.test(ws) &&
    /nh = '#\/' \+ MOVED\[m\[1\]\] \+ location\.hash\.slice\(2 \+ m\[1\]\.length\)/.test(rt),
    'weather: one page, no tabs: the Outlook, then the storm row, then Forecast vs reality folded at the bottom (drawn on first opening, on the Outlook\'s basin); #/weather/storm and #/weather/history scroll there (history opens); #/forecasts?d=X lands on #/weather/history?d=X');
  const HR = 3600e3, now = Date.UTC(2027, 0, 2, 12), t = [], p = [];
  for (let i = -30; i <= 30; i++) { t.push(now + i * HR); p.push(i <= 0 ? 0.01 : 0.08); }
  const ser = { t: t, p: p, fz: t.map(() => 5000), temp: t.map(() => 40) }, cell = WV._dayCell('CGR', { basins: { CGR: ser } }, W, now);
  check(W.rainTier(0.01) === 0 && W.rainTier(0.3) === 2 && W.rainTier(2) === 4 && W.rainJump(0.24, 1.92) === 'up2' && W.rainJump(0.6, 0.1) === 'dn' && W.rainJump(null, 1) === '' &&
    /^<td class="num mono wx-day wx-up2"><span class="rt rt-1">0\.24<\/span> <span class="ws-arr rj-up2">▲<\/span> <span class="rt rt-4">1\.92<\/span><\/td>$/.test(cell) &&
    /function rainAmt\(v\) \{ return H\.weather\.rainAmt\(v\); \}/.test(app) && !/var RAIN_TIERS/.test(app) && /title="Basin rain, past 24 h → next 24 h, in">24 h → next<\/th>/.test(ws) && WV._dayCell('CGR', { basins: {} }, W, now) === '<td class="num mono wx-dim">—</td>',
    'weather: the basin table has the board\'s "24 h → next" rain (same numbers, impact tiers and jump marks, one shared helper in js/weather.js)');
  const hosts = SK.TILES.map((x) => new URL(x.src).hostname);
  const sks = fs.readFileSync(path.join(__dirname, 'js', 'views', 'storm.js'), 'utf8'), TK = {};
  SK.TILES.forEach((x) => { TK[x.key] = x; });
  check(SK.TILES.map((x) => x.key).join() === 'sat,rad,wpc,qpf,pac' && SK.TILES.every((x) => /^https:\/\//.test(x.src) && /^https:\/\//.test(x.page) && x.every > 0 && x.note && x.cap && x.cap.length <= 75) &&
    hosts.every((h) => /(^|\.)(noaa\.gov|weather\.gov)$/.test(h)) && TK.pac.src === 'https://ocean.weather.gov/shtml/P_full_00hrsfc.gif' && /L = storm; fronts move east toward Oregon in 1–3 days/.test(TK.pac.cap) &&
    TK.wpc.alt.map((a) => a[1].replace('https://www.wpc.ncep.noaa.gov/', '')).join() === 'sfc/namussfcwbg.gif,basicwx/92fndfd.gif,basicwx/94fndfd.gif' && TK.wpc.alt[0][1] === TK.wpc.src &&
    TK.qpf.alt.map((a) => a[0] + '=' + a[1].replace('https://www.wpc.ncep.noaa.gov/', '')).join() === 'Day 1=qpf/fill_94qwbg.gif,Day 2=qpf/fill_98qwbg.gif,Day 3=qpf/fill_99qwbg.gif,7 days=qpf/p168i.gif' && TK.qpf.alt[0][1] === TK.qpf.src &&
    /\/GEOCOLOR\/600x600\.jpg$/.test(TK.sat.src) && /GOES18-PNW-GEOCOLOR-600x600\.gif$/.test(TK.sat.big) && SK.TILES.filter((x) => x.big).length === 1 && /bust\(t\.big \|\| srcOf\(t\)/.test(sks) &&
    SK._bust('https://x/a.gif', 10, 0) === 'https://x/a.gif?t=0' && SK._bust('https://x/a.gif', 10, 9 * 60e3) === SK._bust('https://x/a.gif', 10, 0) && SK._bust('https://x/a.gif', 10, 10 * 60e3) !== SK._bust('https://x/a.gif', 10, 0) &&
    idx.indexOf('js/views/storm.js') > idx.indexOf('js/views/forecasts.js') && idx.indexOf('js/views/storm.js') < idx.indexOf('src="js/router.js') &&
    /referrerpolicy="no-referrer"/.test(sks) && /image did not load/.test(sks) && /\.sk-grid \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/.test(css) && /'<div class="sk-cap">' \+ esc\(t\.cap\) \+ '<\/div>'/.test(sks),
    'storm row: five official NOAA / NWS images after the pressure chart, each with a one-line caption: GOES West still (its 7 MB loop only when opened), NWS radar loop, WPC fronts now / +24 h / +48 h, WPC rain forecast Day 1 / 2 / 3 / 7 days, OPC North Pacific ("L = storm; fronts move east toward Oregon in 1–3 days"); reloaded on each source\'s cadence, click for full size, a failed image links the source');
  // basin pressure: fast falls, the chart
  const HP = 3600e3, n0 = Date.UTC(2027, 0, 5, 12), pt = [], pv = [];
  for (let i = -48; i <= 168; i++) { pt.push(n0 + i * HP); pv.push(i < 20 ? 1020 : i < 30 ? 1020 - (i - 20) * 1.5 : 1005 + (i - 30) * 0.2); }
  const PS = { t: pt, v: pv }, falls = W.pressureFalls(PS), phtml = SK._pressureHTML(PS, n0, 600, W.pressureFalls), pu = W.pressureUrl(W.pressurePts());
  const flat = W.pressureFalls({ t: pt, v: pt.map(() => 1012) }), slow = W.pressureFalls({ t: pt, v: pt.map((x, i) => 1030 - i * 0.9) });
  check(falls.length === 1 && falls[0].a === n0 + 20 * HP && falls[0].b === n0 + 30 * HP && Math.abs(falls[0].fall - 4.5) < 1e-9 && !flat.length && !slow.length &&
    Math.abs(SK._change3(PS, n0 + 26 * HP) + 4.5) < 1e-9 && SK._change3(PS, n0) === 0 &&
    /<b class="mono">1020\.0 hPa<\/b> <span class="mono">30\.12 inHg<\/span> · <span class="mono">±0\.0 in 3 h<\/span> · <span class="pr-hot">fast fall /.test(phtml) &&
    /class="pr-fall"/.test(phtml) && /falling: storm approaching/.test(phtml) && /class="pr-line pr-fc"/.test(phtml) && /class="pr-now"/.test(phtml) && !/falling: storm/.test(SK._pressureHTML({ t: pt, v: pt.map(() => 1012) }, n0, 600, W.pressureFalls)) &&
    /&hourly=pressure_msl&/.test(pu) && /past_days=2&forecast_days=7$/.test(pu) && W.pressurePts().length >= 2 && W.pressurePts().length <= 4 &&
    W.parsePressure([{ hourly: { time: [0, 3600], pressure_msl: [1010, 1012] } }, { hourly: { time: [0, 3600], pressure_msl: [1014, null] } }]).v.join() === '1012,1012' && W.parsePressure({}) === null,
    'basin pressure: mean sea-level pressure over the basin (one small Open-Meteo request, past 2 days + 7 days), hPa and inHg; falls over 3 hPa in 3 h in amber with "falling: storm approaching"; forecast dashed; a slow or no fall is not flagged');
}

// ---- USACE outage detail: which series, per dam, and what stands in (js/feedhealth.js; banner, board, Compare) ----
{
  const FH = require('./js/feedhealth.js'), HR = 3600e3, now = Date.UTC(2027, 0, 2, 15), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const ser = (hAgo) => ({ t: [now - (hAgo + 1) * HR, now - hAgo * HR], v: [1, 2] });
  const P = [
    { code: 'DET', id: 'det', name: 'Detroit', lake: '14180500', series: { elev: 1, stor: 1, out: 1, inflow: 1, rule: 1 } },
    { code: 'BCL', id: 'bcl', name: 'Big Cliff', gage: { site: '14181500' }, series: { elev: 1, stor: null, out: 1, inflow: 1, rule: 1 } },
    { code: 'FOS', id: 'fos', name: 'Foster', lake: '14186600', gage: { site: '14187200' }, series: { elev: 1, stor: 1, out: 1, inflow: 1, rule: 1 } }
  ];
  const S = {
    det: { elev: ser(8), pool: Object.assign(ser(0), { usgsFrom: now - 7 * HR }), inflow: ser(8), stor: null, out: ser(0), rule: ser(30) },
    bcl: { elev: ser(0), inflow: ser(0), out: ser(1), stor: null },
    fos: { elev: ser(0), inflow: ser(0), out: ser(5), outNow: Object.assign(ser(0), { usgsFrom: now - 4 * HR }), stor: ser(0) }
  };
  const rows = FH.scan(P, S, now, 3), f = (t) => ((now - t) / HR) + 'h';
  const html = FH.listHTML(rows, f, (x) => String(x));
  check(rows.map((r) => r.code + ':' + r.items.map((i) => i.what + (i.sub ? '=' + i.sub : '')).join('/')).join(' ') === 'DET:pool=USGS lake gauge 14180500/inflow/storage FOS:outflow=USGS gauge 14187200' && FH.count(rows) === 4 &&
    FH.find(rows, 'DET', 'stor').last === null && FH.find(rows, 'BCL', 'out') === null && FH.find(rows, 'DET', 'rule') === null &&
    FH.tip(FH.find(rows, 'DET', 'elev'), f) === 'USACE pool feed down since 8h, showing USGS lake gauge 14180500' && FH.tip(FH.find(rows, 'DET', 'inflow'), f) === 'USACE inflow feed down since 8h; no stand-in' && FH.tip(FH.find(rows, 'DET', 'stor'), f) === 'USACE storage feed not answering; no stand-in' &&
    /<li><b title="Detroit">DET<\/b> <span class="fh-sub">pool: USGS lake gauge 14180500<\/span> · <span class="fh-none">inflow: none, last 8h<\/span> · <span class="fh-none">storage: none, no data<\/span><\/li>/.test(html) &&
    /FH\.scan\(H\.projects, s\.projects, Date\.now\(\), H\.SETTINGS\.staleHours\)/.test(app) && /USACE series behind at ' \+ fh\.length \+ ' dam'/.test(app) && /<b>Some USACE series are behind<\/b>/.test(app) && (app.match(/\+ fhList \+ '<\/div>'\);/g) || []).length === 3 &&
    /fhTip\(p, 'inflow'\)/.test(app) && /outUsgs\(d, out\) \? ' usgs-fill' : ''/.test(app) && /cls: 'fh-mk', tip: FH\.tip\(fhIt\('elev'\), fmtT\)/.test(cmp) && /fhIt\('inflow'\)/.test(cmp) && /fhIt\('out'\)/.test(cmp) &&
    idx.indexOf('src="js/feedhealth.js') > idx.indexOf('src="js/data.js') && idx.indexOf('src="js/feedhealth.js') < idx.indexOf('src="js/app.js'),
    'USACE outage detail: the banner folds out a list of the series behind per dam (pool / inflow / outflow / storage) and what stands in (USGS lake gauge, gauge below the dam, or none with its last time); also for a partial outage; the board and Compare mark those values with "USACE … feed down since …, showing …"');
}

// ---- Ramp-limit alert (scripts/alerts-ramp.js; alerts.js; alerts-config.js; setup page; scripts/alerts-ramp-backtest.js) ----
{
  const AR = require('./scripts/alerts-ramp.js'), AL = require('./scripts/alerts.js'), AC = require('./js/alerts-config.js'), HR = 3600e3;
  const now = Date.UTC(2026, 6, 1, 20);   // July: Cougar below its threshold, up limit 200 cfs/hr
  const series = (f) => { const t = [], v = []; for (let x = now - 28 * HR; x <= now; x += 900e3) { t.push(x); v.push(f(x)); } return { t, v }; };
  const step = series((x) => (x < now - 4 * HR ? 400 : 800)), dip = series((x) => (x >= now - 4 * HR && x < now - 3 * HR ? 800 : 400)), slow = series((x) => Math.min(800, 400 + Math.max(0, x - (now - 6 * HR)) / HR * 200));
  const eff = (t, c) => ({ on: c === 'CGR' }), nm = () => 'Cougar', link = () => 'x', seeded = { 'ramp:CGR': { seen: {} } };
  const run = (rel, q, st, extra) => AR.evaluate(Object.assign({ release: { CGR: rel }, rampGauge: { CGR: { q, h: null } }, inflow: {}, elev: {}, ruleCurve: {} }, extra || {}), st, now, eff, nm, link);
  const a = run(step, step, seeded), m = a.msgs[0] || {};
  const stale = run({ t: step.t.filter((t) => t < now - HR), v: step.v.slice(0, step.t.filter((t) => t < now - HR).length) }, step, seeded);
  const storm = run(series((x) => (x < now - 4 * HR ? 1300 : 1700)), series((x) => (x < now - 4 * HR ? 1300 : 1700)), seeded, { inflow: { CGR: series(() => 2000) } });
  check(run(step, step, {}).msgs.length === 0 && a.msgs.length === 1 && m.key === 'ramp:CGR' && m.title === 'Cougar · ramp limit' && m.message === 'Up 400 cfs/hr in daytime (limit 200)\n400 → 800 cfs\n8:00–9:00 AM · low-flow period (unsure)' &&
    run(step, step, a.state).msgs.length === 0 && run(step, null, seeded).msgs.length === 0 && run(step, series(() => 400), seeded).msgs.length === 0 &&
    run(dip, dip, seeded).msgs.length === 0 && run(slow, slow, seeded).msgs.length === 0 && stale.msgs.length === 0 && storm.msgs.length === 0,
    'ramp alert: a held step past the limit, confirmed by the USGS gage, sends one message (Dam · ramp limit / rate vs limit / from → to / time span); first run records only; not again for the same event; nothing without USGS confirmation, for a dip that comes back within 2 h, a ramp within the limit, stale USACE data or a high-flow release');
  // ramps.period(): inflow (6-h mean) over the threshold, or (1 Nov – 30 Apr) the pool > 1 ft over the target, is the high period: no alert
  const withIn = run(step, step, seeded, { inflow: { CGR: series(() => 600) } }), mIn = (withIn.msgs[0] || {}).message || '';
  const hiIn = run(step, step, seeded, { inflow: { CGR: series(() => 1500) } });
  const wNow = Date.UTC(2026, 0, 15, 20), wser = (f) => { const t = [], v = []; for (let x = wNow - 28 * HR; x <= wNow; x += 900e3) { t.push(x); v.push(f(x)); } return { t, v }; };
  const wstep = wser((x) => (x < wNow - 4 * HR ? 400 : 800)), wrun = (pool) => AR.evaluate({ release: { CGR: wstep }, rampGauge: { CGR: { q: wstep, h: null } }, inflow: { CGR: wser(() => 500) }, elev: { CGR: wser(() => pool) }, target: { CGR: 1550 }, ruleCurve: {} }, seeded, wNow, eff, nm, link);
  const pe = AR.periodFn('CGR', { from: now - 2 * HR, n: 9, Qc: new Array(9).fill(900) }, new Array(9).fill(500), { t: [now - HR], v: [1600] }, 1550)(now);
  check(withIn.msgs.length === 1 && /low-flow period$/.test(mIn) && withIn.state['ramp:CGR'].period === 'low' && hiIn.msgs.length === 0 &&
    wrun(1550.5).msgs.length === 1 && wrun(1552).msgs.length === 0 && pe.period === 'low' && !pe.unsure &&
    AR.periodFn('CGR', { from: now - 2 * HR, n: 9, Qc: new Array(9).fill(1300) }, null, null, null)(now).period === 'high',
    'ramp alert uses ramps.period(): alerts only in the low-flow period (high when the release or 6-h inflow reaches the threshold, or Nov–Apr the pool is > 1 ft over the target); the message and state say the period, "(unsure)" with inputs missing');
  // Jan–Mar: daylight down-ramps judged on the day rate (0.2), with the preferred 0.1 named; night on 0.1; ≥ 0.02 ft over to alert
  const falRun = (stepT, dh, q1) => {
    const nw = stepT + 4 * HR, t = [], q = [], h = [];
    for (let x = nw - 28 * HR; x <= nw; x += 900e3) { t.push(x); const after = x >= stepT; q.push(after ? q1 : 506); h.push(after ? +(3 - dh).toFixed(2) : 3); }
    return AR.evaluate({ release: { FAL: { t, v: q } }, rampGauge: { FAL: { q: { t, v: q }, h: { t, v: h } } }, inflow: {}, elev: {}, ruleCurve: {} }, { 'ramp:FAL': { seen: {} } }, nw, (ty, c) => ({ on: c === 'FAL' }), () => 'Fall Creek', () => 'x');
  };
  const dayJ = Date.UTC(2027, 0, 1, 19), nightJ = Date.UTC(2027, 0, 2, 10);   // 11:00 and 02:00 PT
  const fd21 = falRun(dayJ, 0.21, 410), fd25 = falRun(dayJ, 0.25, 400), fn12 = falRun(nightJ, 0.12, 440), fn11 = falRun(nightJ, 0.11, 445);
  check(fd21.msgs.length === 0 && fd25.msgs.length === 1 && /^Down 0\.25 ft\/hr in daytime \(day limit 0\.2; NMFS prefers 0\.1 Jan–Mar\)\n506 → 400 cfs\n/.test(fd25.msgs[0].message) &&
    fn12.msgs.length === 1 && /^Down 0\.12 ft\/hr at night \(limit 0\.1\)/.test(fn12.msgs[0].message) && fn11.msgs.length === 0,
    'ramp alert Jan–Mar: a daytime cut of 0.21 ft/hr (Fall Creek, 1 Jan, 506 → 410) is within the required day rate 0.2 — no alert; 0.25 alerts and names the preferred 0.1; at night 0.12 alerts, 0.11 does not (≥ 0.02 ft over to alert)');
  // cfs/hr tolerance: over by more than max(10 cfs, 5 % of the limit)
  const cfsRun = (to) => run(series((x) => (x < now - 4 * HR ? 400 : to)), series((x) => (x < now - 4 * HR ? 400 : to)), seeded);
  check(cfsRun(610).msgs.length === 0 && cfsRun(611).msgs.length === 1, 'ramp alert cfs/hr tolerance: Cougar up limit 200 — a 210 cfs step passes, 211 alerts (max(10 cfs, 5 %))');
  // night events name the sun time of that day: before sunrise (morning) / after sunset (evening); daytime events do not
  const sunMsg = (t, night) => AR.message('Dam Z', { worst: { test: 'hourly', dir: 'down', unit: 'ft/hr', rate: 0.2, lim: 0.1, night, from: 500, to: 400, t } }).message.split('\n')[2];
  const RAs = require('./js/ramps.js'), rise = RAs.sun(Date.UTC(2027, 0, 2, 15, 45)).rise, riseTxt = F12(rise);
  function F12(t) { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', hour12: true }).format(t).replace(/\s?[AP]M$/, ''); }
  check(sunMsg(Date.UTC(2027, 0, 2, 15, 45), 'night') === '6:45–7:45 AM (before sunrise ' + riseTxt + ') · low-flow period' && /^7:4\d$/.test(riseTxt) &&
    /^4:30–5:30 PM \(after sunset 4:4\d PM\) · low-flow period$/.test(sunMsg(Date.UTC(2027, 0, 3, 1, 30), 'night')) &&
    /^1:00–2:00 AM \(before sunrise 7:4\d\)/.test(sunMsg(Date.UTC(2027, 0, 2, 10), 'night')) && sunMsg(Date.UTC(2027, 0, 2, 20), 'day (Jan–Mar)') === '11:00 AM–12:00 PM · low-flow period',
    'ramp alert message: a night event names that day\'s sunrise (morning) or sunset (evening), from ramps.sun(); a daytime event does not');
  const msg = AR.message('Dam X', { worst: { test: 'hourly', dir: 'down', unit: 'ft/hr', rate: 0.25, lim: 0.1, night: 'night', from: 1000, to: 700, t: Date.UTC(2025, 11, 7, 3, 15) } });
  check(msg.message === 'Down 0.25 ft/hr at night (limit 0.1)\n1,000 → 700 cfs\n6:15–7:15 PM (after sunset 4:30 PM) · low-flow period' &&
    AR.message('Dam Y', { worst: { test: 'daily', dir: 'down', unit: '%/24h', rate: 60.4, lim: 50, from: 500, to: 198, t: Date.UTC(2026, 10, 1, 22) } }).message === 'Down 60 % in 24 h (limit 50 %)\n500 → 198 cfs\nOver the 24 h to 2:00 PM · low-flow period',
    'ramp alert message: ft/hr at night with its limit, and a 24-h cap');
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8')), cfg = AL.normalize(raw).cfg, c2 = AC.normalize(raw);
  const muted = AL.normalize({ projects: { HCR: { release: { on: false }, gage: { on: false } } }, defaults: { gage: { on: false } } }).cfg;
  const codes = ['HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'LOP', 'GPR', 'DET', 'BCL', 'FOS'];
  check(AL.PTYPES.indexOf('ramp') >= 0 && AC.PROJECT_TYPES.indexOf('ramp') >= 0 && AL.DEFAULTS.defaults.ramp.on === true &&
    codes.every((c) => AL.eff(cfg, 'ramp', c).on === (AR.DAMS.indexOf(c) >= 0) && AC.effective(c2, 'project', c, 'ramp').on === AL.eff(cfg, 'ramp', c).on) &&
    AR.DAMS.join() === AC.RAMP_DAMS.join() && AL.eff(muted, 'ramp', 'HCR').on === false && AL.eff(muted, 'netFlip', 'HCR').on === false && AL.eff(muted, 'ramp', 'CGR').on === true &&
    AL.eff(AL.normalize({ projects: { FOS: { ramp: { on: true } } } }).cfg, 'ramp', 'FOS').on === false,
    'ramp alert settings: on by default at the 8 ramp dams, off at LOP and the Santiam; a muted dam stays muted (netFlip too); setup-page model and alerts.js agree');
  const view = fs.readFileSync(path.join(__dirname, 'js', 'views', 'alerts.js'), 'utf8'), AJ = fs.readFileSync(path.join(__dirname, 'scripts', 'alerts.js'), 'utf8');
  check(/ramp: \['on'\]/.test(view) && !/ramp-backtest/.test(view) && /Ramp limit/.test(view) && /\^ramp:/.test(AJ) && /alerts-ramp\.js'\)\.gather/.test(AJ),
    'ramp alert wiring: setup-page column (on only; the backtest stays private); held while the USACE feed is down; gauges gathered live');
  const B = require('./scripts/alerts-ramp-backtest.js'), w = { test: 'hourly', dir: 'down', unit: 'ft/hr' };
  const evs = [Object.assign({ code: 'HCR', start: 0, end: 2 * HR, worst: {}, flood: false }, w), Object.assign({ code: 'HCR', start: 2.5 * HR, end: 3 * HR, worst: {}, flood: false }, w), Object.assign({ code: 'HCR', start: 9 * HR, end: 9 * HR, worst: null, flood: false }, w), Object.assign({ code: 'HCR', start: 20 * HR, end: 20 * HR, worst: {}, flood: 'storm' }, w), Object.assign({ code: 'HCR', start: 30 * HR, end: 30 * HR, worst: {}, flood: false }, w)];
  const BR = require('./scripts/brief.js'), bcfg = AL.normalize({ brief: { sections: ['alerts'] } }).cfg;
  const bm = BR.build({ state: { 'ramp:HCR': { at: now - HR, last: 'Down 0.25 ft/hr at night (limit 0.1) · 1,000 → 700 cfs', seen: {} } } }, bcfg, now, {}, { eff: AL.eff });
  check(/HCR ramp limit \(down 0\.25 ft\/hr at night\)/.test(bm.message), 'morning brief lists a ramp-limit alert of the last 24 h');
  check(B.alerts(evs).length === 2, 'ramp alert backtest: once per event (a follow-on within 1 h joins it); unconfirmed and flood-labelled events not sent');
}

// ---- Alert settings: forecast updates during an active alert (rain riseIn / riseFrac / downgrade, flood riseFt) ----
{
  const A = require('./js/alerts-config.js'), av = fs.readFileSync(path.join(__dirname, 'js', 'views', 'alerts.js'), 'utf8');
  const n = A.normalize({ rain: { in24: 1 }, flood: {} });
  const bad = A.normalize({ rain: { riseIn: 0, riseFrac: 0.5, downgrade: 'yes', overrides: { MF: { riseIn: 1 } } }, flood: { riseFt: 30 } });
  const errs = A.validate(bad, null);
  check(n.rain.riseIn === 0.5 && n.rain.riseFrac === 0.5 && n.rain.downgrade === true && n.flood.riseFt === 0.5 && A.validate(n, null).length === 0 &&
    errs.some((e) => /Forecast rise rain riseIn/.test(e)) && errs.some((e) => /Forecast rise rain downgrade/.test(e)) && errs.some((e) => /Forecast rise flood riseFt/.test(e)) && errs.some((e) => /MF: unknown setting "riseIn"/.test(e)) &&
    /data-al-rise="rain\|riseIn"/.test(av) && /data-al-rise="rain\|riseFrac"/.test(av) && /data-al-rise="rain\|downgrade"/.test(av) && /data-al-rise="flood\|riseFt"/.test(av) && /v = Math\.round\(v\) \/ 100/.test(av),
    'alerts: forecast-rise settings (rain: again if up ≥ in and ≥ %, note when it eases; flood: again if the crest rises ≥ ft) — top level only, defaults 0.5 in / 50 % / on / 0.5 ft, validated; per-basin overrides of them rejected');
}

// ---- How the forecast moved, on the page (js/fcstghost.js on js/fcstvintage.js) ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const FVm = require('./js/fcstvintage.js'); global.HYDRO.fcstVintage = FVm;
  const G = require('./js/fcstghost.js'), HR = 3600e3, now = Date.UTC(2026, 11, 11, 18), t0 = Math.floor((now - 24 * HR) / HR) * HR, v = [];
  for (let k = 1; k <= 168; k++) v.push(t0 + k * HR > now && t0 + k * HR <= now + 24 * HR ? 0.02 : 0);
  G.set({ issues: [{ slot: FVm.slotOf(now - 24 * HR), at: now - 24 * HR, t0, codes: { DET: v } }] },
    { projects: { DET: { issued: now, prevIssued: now - 24 * HR, prev: [[now, 1000], [now + 6 * HR, 1500]], dPeak: 2479, peak: 7775, prevPeak: 3802 }, FOS: { prev: [[now, 1]], dPeak: 40 } } },
    { gauges: { HARO3: [{ issued: 1, t: now, stage: 13.2 }, { issued: 2, t: now + HR, stage: 14.1 }], JASO3: [{ issued: 1, t: now, stage: 9 }, { issued: 2, t: now, stage: 9.05 }] } });
  const ser = { t: [], p: [] }; for (let h = -2; h <= 48; h++) { ser.t.push(now + h * HR); ser.p.push(h > 0 && h <= 24 ? 0.05 : 0); }
  const gh = G.rainGhost('DET', now, now + 48 * HR, now), rd = G.rainDelta(['DET'], { DET: ser }, 24, null, now), ip = G.inflowPrev('DET');
  check(gh && gh.t.length === 48 && gh.v.filter((x) => x > 0).length === 24 && gh.v[0] === 0.02 && G.rainGhost('FOS', now, now + 48 * HR, now) === null && rd && Math.abs(rd.d - 0.72) < 1e-9 && G.rainTag(rd, 'was') === 'forecast was 0.48 in yesterday' && G.rainTag(rd, 'short') === 'fcst was 0.48' && G.rainTag(rd, 'move') === 'forecast raised 0.48 → 1.20 in' && G.rainTag({ d: -0.3, now: 0.2, was: 0.5 }, 'move') === 'forecast lowered 0.50 → 0.20 in' && G.rainTag({ d: 0.05, now: 1, was: 0.95 }) === '' && G.rainTag(null) === '' &&
    ip && ip.prev.t.length === 2 && G.inflowTag(ip) === 'NWRFC forecast raised +2,479 cfs vs previous run' && G.inflowTag(G.inflowPrev('FOS')) === '' &&
    G.crestWas(G.crest('HARO3')) === '(forecast was 13.2 ft)' && G.crestWas(G.crest('JASO3')) === '' && G.crest('NONE') === null,
    'vintage: worded as a forecast revision — "forecast was 0.48 in yesterday", "fcst was 0.48", "forecast raised 0.48 → 1.20 in" (hidden under 0.1 in), "NWRFC forecast raised +2,479 cfs vs previous run" (≥ 100 cfs), "(forecast was 13.2 ft)" when the crest moved ≥ 0.1 ft');
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(/sd = withVintage\(def, sd, M\);/.test(app) && /cls: 'st-a st-ghost', bars: true, fc: true, ghost: true/.test(app) && /cls: 'st-in st-fcl st-ghostl', fc: true, ghost: true/.test(app) && /return !l\.ghost && \(ahead \? l\.fc : !l\.fc\)/.test(app) &&
    !/rainVintage\(\)/.test(app) && /crestWasHTML\(s\) \+ '<\/p>'/.test(app) && /addEventListener\('hydro:vintage', function \(\) \{ renderStrips\(\); renderBalance\(\); renderDetails\(\); \}\)/.test(app) &&
    /class=\\"cp-rain-gh\\"|class="cp-rain-gh"/.test(cmp) && /document\.addEventListener\('hydro:vintage', update\)/.test(cmp) && idx.indexOf('js/fcstvintage.js') > 0 && idx.indexOf('js/fcstghost.js') > idx.indexOf('js/fcstvintage.js') && idx.indexOf('js/fcstghost.js') < idx.indexOf('js/app.js'),
    'vintage: ghost bars on the trend-card rain strip and the Compare rain strips, previous NWRFC run dashed on the inflow strip (not read out at the cursor), tags on the strips and the NWS crest line (the basin balance no longer has a rain column); redrawn when the archives arrive');
}

// ---- Alert settings: site events to the phone (events: { on, alert, watch, kinds }) ----
{
  const A = require('./js/alerts-config.js'), av = fs.readFileSync(path.join(__dirname, 'js', 'views', 'alerts.js'), 'utf8');
  const n = A.normalize({}), e = n.events;
  const bad = A.normalize({ events: { on: 'yes', watch: true, extra: 1, kinds: { rain: false, release: true, wind: 2 } } }), errs = A.validate(bad, null);
  check(e && e.on === true && e.alert === true && e.watch === false && A.EVENT_KINDS.join() === 'rain,wind,fire,alert,power,forecast' && A.EVENT_KINDS.every((k) => e.kinds[k] === true) && A.validate(n, null).length === 0 &&
    errs.some((x) => /Site events on: not true \/ false/.test(x)) && errs.some((x) => /unknown setting "extra"/.test(x)) && errs.some((x) => /unknown kind "release" \(covered by the release \/ net-flow alerts\)/.test(x)) && errs.some((x) => /kind wind: not true \/ false/.test(x)) && bad.events.kinds.rain === false,
    'alerts: site events block — on / critical / watch and six kinds (release / net rejected: they have their own alerts), defaults on / on / off / all kinds, validated');
  check(/<h3 class="al-h">Site events<\/h3>/.test(av) && /data-al-ev="alert"> Critical \(red\)/.test(av) && /data-al-ev="watch"> Watch \(amber\)/.test(av) && /data-al-ev="kind\|' \+ k \+ '"/.test(av) && /Same events as the bell, sent once\./.test(av) && /\^event:/.test(av),
    'alerts page: "Site events" row (on, critical, watch, the six kinds, "Same events as the bell, sent once.", last sent from state.json)');
}

// ---- Weather v2: one rain chart, snow vs basin, AR on the time axis, forecast revisions, run times ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const WV = require('./js/views/weather.js'), ws = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), HR = 3600e3, D = 24 * HR;
  const t = Date.UTC(2026, 11, 11, 18), arc = { issues: [{ slot: t - 30 * HR, at: t - 26 * HR, t0: 0, codes: {} }, { slot: t - 12 * HR, at: t - 8 * HR, t0: 0, codes: {} }, { slot: t - 6 * HR, at: t - 2 * HR, t0: 0, codes: {} }] };
  const e1 = WV._earlier(arc), e2 = WV._earlier({ issues: arc.issues.slice(1) }), nx = WV._nextRun(Date.UTC(2026, 11, 11, 11, 0));
  check(e1 && e1.ago === 'day' && e1.iss.at === t - 26 * HR && e2 && e2.ago === 'cycle' && e2.iss.at === t - 8 * HR && WV._earlier({ issues: arc.issues.slice(2) }) === null &&
    WV._cycleName({ slot: Date.UTC(2026, 11, 10, 12) }, t) === 'yesterday 4 AM' && WV._cycleName({ slot: Date.UTC(2026, 11, 11, 6) }, t) === 'yesterday 10 PM' && WV._cycleName({ slot: Date.UTC(2026, 11, 11, 15) }, t) === 'today 7 AM' && !/getUTCHours\(\)\)\.slice\(-2\) \+ 'Z'/.test(ws) &&
    nx === Date.UTC(2026, 11, 11, 16, 17) && WV._nextRun(Date.UTC(2026, 11, 11, 23, 0)) === Date.UTC(2026, 11, 12, 4, 17) && WV._niceStep(0.07, 3) === 0.05 && WV._niceStep(3.4, 3) === 2,
    'weather v2: earlier forecast = the archived cycle ~24 h before the newest (else the previous cycle), named in plain Pacific time ("yesterday 4 AM", no UTC cycle); next refresh from the workflow schedule (:17 past 04/10/16/22 UTC)');
  check(/'in\/hr'|>in\/hr</.test(ws) && />in total</.test(ws) && /class="wx-cum"/.test(ws) && /class="wx-ghost"/.test(ws) && /class="wx-bar wx-bar-snow"/.test(ws) && /r = share\[i\] == null \? 1 : share\[i\]/.test(ws) && />snow level ' \+ fmt\(/.test(ws) && /next 72 h: ' \+ Math\.round\(rs \* 100\) \+ ' % falls as rain/.test(ws) &&
    /class="wx-arf wx-arf-' \+ k3/.test(ws) && /' vs ' \+ esc\(wv\.name\)/.test(ws) && /Δ prev/.test(ws) && /'Models from '/.test(ws) && /now - gen > 8 \* HOUR/.test(ws) && /wx-stale/.test(ws) && !/class="wx-p50"/.test(ws),
    'weather v2: one rain chart (bars in/hr left, running total and ensemble 10–90 % right, earlier forecast dashed), snow level against the basin elevations, each hour\'s bar split into the rain and the snow part, "next 72 h: X % falls as rain", AR strip on the same time axis, "vs yesterday 4 AM forecast", Δ prev column, model run / fetched / next (purple when > 8 h old)');
}

// ---- Weather: real run times and the like-for-like six-model "was" (data/forecast-archive/models.json) ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const WV = require('./js/views/weather.js'), ws = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), HR = 3600e3;
  const t12 = Date.UTC(2026, 11, 11, 12), t6 = Date.UTC(2026, 11, 11, 6);
  const rt = WV._runsText({ modelLabels: { ecmwf_ifs025: 'ECMWF', gfs_seamless: 'GFS' }, runs: { ecmwf_ifs025: { init: t12 }, gfs_seamless: { init: t6 }, icon_seamless: { init: null } } });
  const fb = WV._runsText({ generated: '2026-12-11T19:42:00Z', latestRun: t12 }), bc = WV._blockCum({ start: t6, models: { a: [0.1, 0.2, 0.3], b: [0.3, 0.4, 0.1], c: [0.2, 0.3, 0.2] } }, t12);
  check(rt === 'Runs ECMWF Fri 4 AM · GFS Thu 10 PM' && fb === 'Models from Fri 4 AM' && bc && bc.length === 2 && Math.abs(bc[0].v - 0.3) < 1e-9 && Math.abs(bc[1].v - 0.5) < 1e-9 && bc[0].t === t12 + 6 * HR &&
    WV._ago(2 * HR) === '2 h ago' && WV._ago(50 * HR) === '2 d ago' &&
    /W\.wasIssue\(ma, m\.latestRun, 24\) \|\| W\.wasIssue\(ma, m\.latestRun, 6\)/.test(ws) && /W\.medianWindow\(b\.blocks, a, bb\)/.test(ws) && /\(upd \? '▲ \+' : '▼ −'\) \+ fmt\(Math\.abs\(wv\.d\), 2\) \+ ' vs '/.test(ws) && /wv\.d >= 0\.25 \? 'wx-rise' : !upd \? 'wx-fall'/.test(ws) && !/same 72 h\)/.test(ws) && /72 h total by model run/.test(ws),
    'weather: "Runs ECMWF 12Z · GFS 06Z" from the model metadata (else the inferred cycle), fetched time with its age; "was" from the six-model archive over the same whole 6-h blocks (median of the models), dashed as its cumulative; 72 h by run from the archive history');
}

// ---- Weather v3: scrub readout, AR as a continuous proxy, % of the basin getting rain ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const WV = require('./js/views/weather.js'), ws = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), HR = 3600e3;
  WV._st.cur = { t0: Date.UTC(2026, 11, 13, 0), n: 3, precip: [0.05, 0.1, 0], cum: [0.05, 0.15, 0.15], ens: { p10: [0, 0.1, 0.1], p90: [0.2, 0.4, 0.5] }, ghAt: (j) => (j === 1 ? 0.07 : null), fz: [5500, null, 6000], below: 1000, share: [0.6, null, 0.8], ar: [320, null, 800] };
  const r1 = WV._readout(1).replace(/<[^>]+>/g, ''), r2 = WV._readout(2).replace(/<[^>]+>/g, '');
  check(/^Sat 12 · 5 PM/.test(WV._roTime(Date.UTC(2026, 11, 13, 1))) && /rain 0\.10 in\/hr · total 0\.15 in/.test(r1) && /ensemble 0\.10–0\.40 · earlier 0\.07 in/.test(r1) && !/snow level/.test(r1) && !/AR/.test(r1) &&
    /snow level 5,000 ft · rain on 80 %/.test(r2) && /AR 800 \(strong\)/.test(r2) &&
    /el\.addEventListener\('pointermove', scrub\)/.test(ws) && /class="wx-hit"/.test(ws) && /touch-action: pan-y/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')) &&
    /\[\[250, 'weak'\], \[500, 'mod'\], \[750, 'strong'\]\]/.test(ws) && /a\.hourly\.ecmwf/.test(ws) && !/% rain</.test(ws) && !/class="wx-elev"/.test(ws) && /SH = 0, AT = RT \+ RH \+ 30/.test(ws),
    'weather v3: one scrub line across rain, rain share and AR with a readout (time, rain/hr, total, ensemble, earlier, snow level + % rain, AR level); AR drawn from the hourly proxy with weak / mod / strong lines; the rain / snow split drawn inside the rain bars (no separate % rain panel)');
}

// ---- Alerts page: inflow surge / gage check columns; net-flow columns on request ----
{
  const av = fs.readFileSync(path.join(__dirname, 'js', 'views', 'alerts.js'), 'utf8'), A = require('./js/alerts-config.js');
  const cols = new Function(/(var PCT = [^\n]*\n  var COLS = \{[^\n]*\};)/.exec(av)[1] + '\nreturn { COLS: COLS, PCT: PCT };')();
  check(A.PROJECT_TYPES.every((t) => cols.COLS[t] && cols.COLS[t].every((f) => A.SPEC[t][f])) && cols.COLS.surge.join() === 'on,cfs,frac,quietHours,rainIn' && cols.COLS.gage.join() === 'on,negCfs,flatHours,gapHours' && cols.PCT.frac === 1 &&
    /surge: \['Inflow surge'/.test(av) && /gage: \['Gage check'/.test(av) && /var NET_KEY = 'wvhd:alerts-net';/.test(av) && /\(t !== 'net' && t !== 'netAccel'\)/.test(av) && /data-al-net aria-pressed=/.test(av),
    'alerts page: every project alert type has its columns (Inflow surge: on, cfs, % above baseline, calm h, rain in; Gage check: on, < −cfs, flat h, gap h) with backtest rates; net flow / net-flow change hidden unless used or asked for');
}

// ---- Schedule tab: Salem / Albany routed means, supplying dams, explore (basin-wide schedule) ----
{
  const sv = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8'), IN = require('./js/schedule-inputs.js');
  check(/routed: true, mainstemPriority: 'standard', protectMode: 'strict'(, operable: 'on')? \};/.test(sv) && IN.MAINSTEM.DEFAULTS.mainstemPriority === 'standard' && IN.MAINSTEM.DEFAULTS.protectMode === 'strict' &&
    /h \+= mainstemHTML\(b, key\);/.test(sv) && /x\.routed\.slice\(0, 4\)/.test(sv) && />For the ' \+ esc\(g\.k\) \+ ':</.test(sv) && /data-cfg="mainstemPriority"/.test(sv) && /data-cfg="protectMode"/.test(sv) && /data-sc2="explore"/.test(sv) &&
    /Exploration: /.test(sv) && /Not the issued schedule\./.test(sv) && /sup\.slice\(\)\.sort\(function \(a, c\) \{ return \(c\.cfs \|\| 0\) - \(a\.cfs \|\| 0\); \}\)/.test(sv) && /class="sc3-exl">Explore</.test(sv) && /\.sc3-explore select \{[^}]*height: 28px; min-height: 0/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')) && /set\.priority === D\.mainstemPriority && set\.protect === D\.protectMode/.test(sv),
    'schedule tab: Salem / Albany routed daily means vs the minimum (low days amber), the dams supplying a shortfall grouped by what it is for, largest cfs first, with each one\'s reason, an Explore control (priority + Lookout Point mode, default standard + strict) that re-runs live, results with other settings labelled an exploration');
}

// ---- Overview basin map, geographic mockup (?map=geo): schematic markers + rivers by flow on real geography ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), ws = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8');
  global.self = global.self || global; const D = require('./js/data.js'), RV = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'rivers.json'), 'utf8'));
  const ll = /var GEO_LL = \{([\s\S]*?)\};/.exec(app)[1];
  const placed = D.projects.every((p) => new RegExp('\\b' + p.code + ':').test(ll)) && D.stations.every((st) => ll.indexOf("'" + st.site + "'") >= 0);
  const nodes = {}; RV.features.forEach((f) => { nodes[f.properties.from] = 1; nodes[f.properties.to] = 1; });
  const ends = Object.keys(nodes).every((k) => /^c:/.test(k) ? RV.confluences.some((c) => c.id === k) : /^\d{8}$/.test(k) || D.projects.some((p) => p.code === k));
  check(placed && ends && D.projects.every((p) => nodes[p.code]) && /function geoFlow\(node, memo\)/.test(app) && /class="gm-river gm-q/.test(app) && /class="node gm-node /.test(app) && /statusOf\(e\)/.test(app) &&
    /var GEO_KEY = 'wvhd:map2'/.test(app) && /\[\?&\]map=\(geo\|schematic\)/.test(app) && /function rainCard\(\) \{\n    var el = document\.querySelector\('\#ov-rain \[data-gm-chart\]'\)/.test(app) && /H\.views\.weather\.embedChart\(el, code\)/.test(app) && /function embedChart\(el, code\)/.test(ws) && /if \(geoOn\(\)\) geoDraw\(\);/.test(app),
    'overview geographic map (mockup, ?map=geo): every dam and gauge placed and drawn with its status like the schematic, rivers from data/geo/rivers.json (every end a dam, gauge or listed confluence; every dam on the network) sized and coloured by flow, drainages shaded by 72 h rain, the selected basin\'s rain chart below');
}

// ---- Geographic map v3: river names, downstream gauges with flows, smoothed geometry, toned colours ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  const fnS = new Function(app.slice(app.indexOf('  function geoSimplify(pts, tol)'), app.indexOf('  function geoSmooth(pts, closed)')) + '\nreturn { s: geoSimplify, r: geoSimplifyRing };')();
  const line = [[0, 0], [1, 0.05], [2, -0.05], [3, 0], [4, 5], [5, 0]], ring = [[0, 0], [10, 0.1], [20, 0], [20, 20], [10, 20.1], [0, 20], [0, 0]];
  const sl = fnS.s(line, 1), sr = fnS.r(ring, 1);
  check(sl.length === 4 && sl[0] === line[0] && sl[sl.length - 1] === line[5] && sr.length >= 4 && sr.length < ring.length &&
    /var GEO_DS = \{/.test(app) && /'14174000': \[44\.639, -123\.106\]/.test(app) && /'14191000': \[44\.944, -123\.042\]/.test(app) && /'14171600': \['Corvallis'/.test(app) && !/'14174000': \['Albany'/.test(app) && /class="gm-ds gm-g' \+/.test(app) && /var GEO_RNAME = \[\['WILLAMETTE'/.test(app) && /\['N\. SANTIAM'/.test(app) && /class="gm-rname"/.test(app) && /function geoSmooth\(pts, closed\)/.test(app),
    'geographic map: Douglas–Peucker (rings split at their far point) + Catmull–Rom smoothing; river names at fixed spots; downstream gauges not on the board (Corvallis, Waterloo) drawn small with their USGS flow; Monroe, Albany, Salem, Mehama, Jefferson are board gauges now (in the tooltip), which also feeds the segments below them');
}

// ---- Geographic map v4: headwater stems into the reservoirs by inflow, every routing gauge with its flow, labels placed clear ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), RT = fs.readFileSync(path.join(__dirname, 'js', 'routing.js'), 'utf8');
  const hwj = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'headwaters.json'), 'utf8'));
  const sites = Object.keys(eval('(' + RT.slice(RT.indexOf('var SITES = ') + 12, RT.indexOf('};', RT.indexOf('var SITES = ')) + 1) + ')'));
  const placed = sites.filter((k) => new RegExp("'" + k + "': \\[").test(app.slice(app.indexOf('var GEO_LL'), app.indexOf('var GEO_HWNAME'))) || /^1415|14159500|14162200|14181500|14187200/.test(k));
  const hit = new Function(app.slice(app.indexOf('  function geoHit(boxes, r)'), app.indexOf('  function geoPlace(')) + '\nreturn geoHit;')();
  check(hwj.features.length >= 11 && hwj.features.every((f) => f.properties.from.indexOf('hw:') === 0) && /get\(GD \+ 'headwaters\.json'\)/.test(app) && /gm-hw ' \+ \(q == null \? 'gm-hwx'/.test(app) && /H\.latest\(d0\.inflow\)/.test(app) && /get\(GD \+ 'tributaries\.json'\), get\(GD \+ 'gauges\.json'\)/.test(app) && /q = pr\.gauge \? \(geo\.ds && geo\.ds\[pr\.gauge\]/.test(app) &&
    placed.length === sites.length && /var NP = geoNodePos\(P\), PL = geoPlace\(NP, all, names\)/.test(app) && /PL\.at\[k\]/.test(app) && /lb = PL\.at\[geoKey\(e\)\] \|\| GEO_LBL/.test(app) &&
    hit([[0, 0, 10, 10]], [5, 5, 15, 15]) && !hit([[0, 0, 10, 10]], [11, 0, 20, 10]) && /function geoGaugeTip\(k\)/.test(app) && !/gm-q-lab/.test(app),
    'geographic map: the rivers above each dam (data/geo/headwaters.json) styled by that dam\'s inflow, neutral where none; the tributary stems (data/geo/tributaries.json) by their gauge\'s flow; every gauge (positions from data/geo/gauges.json) the routing reads on the map (names on the map, flow / stage / NWS flood thresholds in the tooltip; downstream and tributary gauges small), labels set on the first side clear of markers, labels and river names');
}

// ---- Geographic map v5: marching ants by flow within the historical range, smoother outlines, overlays at real positions ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const A = new Function(app.slice(app.indexOf('  var GEO_TOL_RIVER'), app.indexOf('  // Fires and outages from the board')) + '\nreturn { frac: geoAntFrac, ant: geoAnt, tolR: GEO_TOL_RIVER, tolB: GEO_TOL_BASIN };')();
  const durOf = (q, r) => +/animation-duration:([\d.]+)s/.exec(A.ant('M0 0L9 9', q, r, 3))[1];
  check(A.frac(100, [100, 10000]) === 0 && A.frac(10000, [100, 10000]) === 1 && Math.abs(A.frac(1000, [100, 10000]) - 0.5) < 1e-9 && A.frac(50, [100, 10000]) === 0 && A.frac(2e5, [100, 10000]) === 1 &&
    A.ant('M0 0', null, [1, 2], 3) === '' && durOf(100, [100, 10000]) === 8 && durOf(10000, [100, 10000]) === 0.6 && durOf(1000, [100, 10000]) < durOf(500, [100, 10000]) &&
    A.tolR >= 3 && A.tolB >= 4 && /GEO_TOL_RIVER\), false\)/.test(app) && /GEO_TOL_BASIN\), true\)/.test(app) &&
    /\.gm-ant \{[^}]*animation: gm-ants linear infinite/.test(css) && /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important/.test(css) &&
    /get\(GD \+ 'flowrange\.json'\)/.test(app) && (() => { const R = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'flowrange.json'), 'utf8')).ranges, P = require('./js/data.js').projects || (global.HYDRO && global.HYDRO.projects) || []; return ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'BCL', 'GPR', 'FOS'].every((c) => R[c] && R['in:' + c] && R[c][0] > 0 && R[c][1] > R[c][0]) && ['14191000', '14166000', '14165000'].every((k) => R[k] && R[k][1] > R[k][0]); })() && /s \+= geoHazards\(P, b\);/.test(app) && /it\.lon < b\[0\] \|\| it\.lon > b\[2\] \|\| it\.lat < b\[1\] \|\| it\.lat > b\[3\]\) return;/.test(app) &&
    /if \(geoOn\(\)\) geoDraw\(\);\n/.test(app.slice(app.indexOf('function renderMapHazards'))) && /function geoTipShow\(key\)/.test(app),
    'geographic map: ants along every river in its flow direction, 8 s per cycle at the historical low to 0.6 s at the high (log scale; p1–p99 per gauge, dam release and dam inflow from data/geo/flowrange.json), none where the flow is unknown, still under reduced motion; heavier simplification; fires and outages at their real positions with the tooltip, any outside the map left off');
}

// ---- Geographic map v6 + basin balance grid: calm markers, names only on the map, gauge tooltips, wider map column ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const bal = app.slice(app.indexOf('  function renderBalance()'), app.indexOf('  // Expected runoff, next 72 h (a cell of the basin balance strip)'));
  const order = ['>Inflow<', '>Release<', '>Net<', '>Storage<'].map((k) => bal.indexOf(k)).concat([bal.indexOf('runoffCell()'), bal.indexOf('>BPA hydro<')]);
  const wyAt = bal.indexOf('wyCell() + \'</div>\'');
  check(/class="bal-row bal-grid' \+ \(H\.basinHas\('bpa'\) \? '' : ' no-bpa'\) \+ '">/.test(bal) && /\(movers \? '<div class="bal-movers">'/.test(bal) && !/'<span class="bal-movers">'/.test(bal) && /Filling most/.test(bal) && /Drafting most/.test(bal) &&
    order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])) && wyAt > bal.indexOf('>BPA hydro<') && !/tdgCell\(\)/.test(bal) && !/Rain · next 24 h|Rain · past 24 h|function rainCol/.test(app) && />Runoff · 72 h<\/span>/.test(app) &&
    /@media \(min-width: 1101px\), \(max-width: 760px\) \{\n  \.bal \.bal-grid \{ flex: 1 1 auto; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); grid-auto-rows: 1fr; \}/.test(css) &&
    /\.bal \.bal-grid:not\(\.no-bpa\) > \.bal-k:last-child \{ grid-column: 1 \/ -1;/.test(css) && /@media \(min-width: 761px\) and \(max-width: 1100px\) \{[^@]*\.bal \.bal-grid \{ grid-auto-flow: column; grid-auto-columns: minmax\(0, 1fr\); \}/.test(css) &&
    !/\.bal \.bal-grid \{ display: grid; grid-template-columns: repeat\(5/.test(css),
    'basin balance: header (state, n reporting), then the cells inflow, release, net, storage, runoff 72 h, BPA hydro, water year in a 3-column grid (beside the rain chart, and on a phone; water year full width last) or one strip between phone and desktop; filling / drafting most beneath; no rain cells (rain is on the rain chart and the board)');
  check(/\.gm-node \.halo \{ animation: none; opacity: 0; \}/.test(css) && /\.gm-node \.halo\.low \{ animation: gm-calm/.test(css) && /\.gm-rname \{ font: italic/.test(css) && /\.gm-gname, \.gm-ds text\.gm-gname, \.node text\.node-label\.gm-gname \{ font: 400 8px var\(--sans\)/.test(css) &&
    !/gm-q-lab|gm-dsq/.test(app) && /function geoGaugeTip\(k\)/.test(app) && /'14191000': 'SLMO3'/.test(app) && /closest\('\[data-gm-tip\]'\)/.test(app) && /codes: \['00060', '00065'\]/.test(app) &&
    /\.basin-top \{ grid-template-columns: minmax\(340px, 1fr\) minmax\(0, 1\.6fr\); column-gap: var\(--gap\); \}/.test(css),
    'geographic map: static status dots (a faint slow pulse only for no data), river names italic and gauge names upright plain-case grey, no numbers on the map; hover / tap / focus on a gauge shows flow, stage and the NWS action / flood / moderate / major stages with the distance to each; the map column ~15 % wider');
}

// ---- Basin balance water-year cell; TDG per site (board column, map tooltips) ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const wysrc = app.slice(app.indexOf('  var WY = { doc: null, at: 0 }'), app.indexOf('  // Expected runoff, next 72 h (a cell of the basin balance strip)'));
  const tdsrc = app.slice(app.indexOf('  // ---- Total dissolved gas below a dam'), app.indexOf('  function geoDamTip(code)'));
  const PROJ = [{ code: 'DEX', gage: { site: '14150000' } }, { code: 'CGR', gage: { site: '14159500' } }, { code: 'FAL', gage: { site: '14151000' } }];
  const mk = (wy, tdg) => new Function('H', 'state', 'WYDOC', [
    "var NA = '<span class=\"na\">no data</span>';",
    "function esc(x) { return String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\"/g, '&quot;'); }",
    "function fmt(v, d) { return Number(v).toFixed(d || 0); }",
    "function isStale() { return false; } function stamp() { return 'Wed 10:15'; } var fmtClock = { format: function () { return '03:57'; } };",
    "function cell(v, cls, title) { return '<span class=\"ws-v mono' + (cls ? ' ' + cls : '') + '\"' + (title ? ' title=\"' + esc(title) + '\"' : '') + '>' + v + '</span>'; }",
    wysrc, tdsrc,
    'WY.doc = WYDOC; return { wy: wyCell(), cell: tdgCell, line: tdgLine, site: tdgAtSite };'].join('\n'))({ projects: PROJ, tdg: { STANDARD: 110, SERIES: { CGR: { label: 'Cougar tailwater' }, DEX: { label: 'Dexter tailwater' } } } }, { tdg: tdg }, wy);
  const part = (pct, extra) => Object.assign({ pct: pct }, extra || {});
  const doc = { wy: 2027, normals: 'WY1991–2020', basin: { pct: 67, verdict: 'dry', precip: part(80), runoff: part(56), swe: part(66, { counted: true }), wsf: null },
    subs: [{ code: 'MCK', name: 'McKenzie', pct: 74, verdict: 'dry', precip: part(82), runoff: part(66), swe: part(73, { counted: true }), wsf: null }, { code: 'LT', name: 'Long Tom', pct: 76, verdict: 'below normal', precip: part(76), runoff: part(77), swe: null, wsf: null }] };
  const ser = (v) => ({ series: { t: [1, 2], v: [100, v] } });
  const a = mk(doc, { CGR: ser(112.4), DEX: ser(104.8) }), b = mk(Object.assign({}, doc, { basin: { pct: 121, verdict: 'wet', precip: part(130), runoff: part(118), swe: part(20, { counted: false }), wsf: part(115) } }), null), m = mk({ missing: true }, { CGR: { series: null }, DEX: ser(99) });
  check(/wy-dry/.test(a.wy) && />DRY<\/b><i class="mono">67%</.test(a.wy) && /precip <b class="mono">80%<\/b> · runoff <b class="mono">56%/.test(a.wy) && /snow <b class="mono">66%<\/b> of normal/.test(a.wy) &&
    /Water year 2027/.test(a.wy) && /McKenzie: Dry 74% · precip 82% · runoff 66% · snow 73%/.test(a.wy) && /Long Tom: Below normal 76% · precip 76% · runoff 77%(\n|")/.test(a.wy) &&
    /wy-wet/.test(b.wy) && />WET</.test(b.wy) && /Apr–Sep fcst <b class="mono">115%<\/b> of normal/.test(b.wy) && !/snow <b/.test(b.wy) && /not published yet/.test(m.wy) &&
    /fetchJson\(H\.basinDir\(\) \+ 'wetdry\/latest\.json'/.test(app) && /\.wy-dry \.wy-v \{ color/.test(css) && /\.wy-wet \.wy-v \{ color/.test(css),
    'basin balance: a water-year cell from data/wetdry/latest.json (verdict tinted dry → wet with its % of normal; precip, runoff, snow once counted, the Apr–Sep forecast once issued; each sub-basin in the hover; "not published yet" without the file)');
  check(/tdg-hi[^>]*title="Cougar tailwater TDG 112\.4% at Wed 10:15 · above the 110% standard">112\.4</.test(a.cell({ code: 'CGR' })) && !/tdg-hi/.test(a.cell({ code: 'DEX' })) && />104\.8</.test(a.cell({ code: 'DEX' })) &&
    /TDG not measured below this dam">.*—/.test(a.cell({ code: 'FAL' })) && />…</.test(b.cell({ code: 'DEX' })) && /no recent reading">.*—/.test(m.cell({ code: 'CGR' })) &&
    a.line('CGR') === 'TDG 112.4% · over 110% · 03:57' && a.line('DEX') === 'TDG 104.8% · 03:57' && a.line('FAL') === null &&
    a.site('14159500') === 'CGR' && a.site('14150000') === 'DEX' && a.site('14151000') === null &&
    /tempVia\(p\)\) \+ \(H\.basinHas\('tdg'\) \? tdgCell\(p\) : ''\) \+ wxCells/.test(app) && /Temp °F<\/span><span class="ws-hc ws-hc-tdg"[^>]*>TDG %<\/span>/.test(idx) && /\.ws-v\.tdg-hi \{ color: var\(--warn\)/.test(css) &&
    /concat\(tdgLine\(code\) \? \[tdgLine\(code\)\] : \[\]\)/.test(app) && /var tc = tdgAtSite\(k\);\n    if \(tc && tdgLine\(tc\)\) lines\.push\(tdgLine\(tc\)\);/.test(app) && /key: 'tdg', label: 'TDG below dam'/.test(fs.readFileSync(path.join(__dirname, 'js', 'layers.js'), 'utf8')),
    'TDG per site: a "TDG %" column on the reservoir board after Temp (latest %, amber above 110 %, time on hover, "—" where not measured, "…" while loading); a TDG line in the map tooltip of Dexter / Cougar dams and of their below-dam gauges; the Trend Recorder keeps its TDG layer');
}

// ---- Geographic map v7: basin areas on a shared border network (no overlaps), markers spaced apart ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  const BA = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'basin-areas.json'), 'utf8'));
  const codes = BA.areas.map((a) => a.code);
  // point-in-polygon spot check: no sample point of one area lies inside another (beyond 0.002° of rounding)
  const inside = (pt, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
  let clash = 0;
  BA.areas.forEach((a, i) => { const r = a.rings[0]; for (let k = 0; k < r.length - 1; k += 7) { const m = [(r[k][0] + r[k + 1][0]) / 2, (r[k][1] + r[k + 1][1]) / 2], cx = r.reduce((s2, q) => s2 + q[0], 0) / r.length, cy = r.reduce((s2, q) => s2 + q[1], 0) / r.length, d = Math.hypot(cx - m[0], cy - m[1]) || 1, pt = [m[0] + (cx - m[0]) / d * 0.004, m[1] + (cy - m[1]) / d * 0.004]; if (!inside(pt, r)) continue; BA.areas.forEach((b, j) => { if (j !== i && inside(pt, b.rings[0])) clash++; }); } });
  const np = new Function('all', 'GEO_LL', 'geoKey', app.slice(app.indexOf('  function geoNodePos(P)'), app.indexOf('  function geoPlace(NP, all, names)')) + '\nreturn geoNodePos;');
  const LL = { A: [0, 0], B: [0, 0.5], C: [5, 5] }, fn = np([{ code: 'A', kind: 'reservoir' }, { code: 'B', kind: 'reservoir' }, { code: 'C', kind: 'reservoir' }], LL, (e) => e.code);
  const pos = fn((lon, lat) => [lon * 10, lat * 10]);
  check(codes.length === 11 && ['DEX', 'BCL'].every((c) => codes.indexOf(c) < 0 && BA.outlines[c]) && Object.keys(BA.outlines).length === 13 && clash === 0 &&
    Math.hypot(pos.A[0] - pos.B[0], pos.A[1] - pos.B[1]) >= 15.9 && pos.C[0] === 50 && pos.C[1] === 50 && pos.A[2] === 0 && pos.B[2] === 5 && pos.B[3] === 0 &&
    /get\(GD \+ 'basin-areas\.json'\)/.test(app) && /class="gm-basin-sel"/.test(app) && /class="gm-lead"/.test(app) && /var NP = geoNodePos\(P\)/.test(app) && fs.existsSync(path.join(__dirname, 'scripts', 'basin-areas.py')),
    'geographic map: basin areas from data/geo/basin-areas.json (each dam\'s own area, no overlaps; DEX and BCL outline-only; shared borders drawn once; the selected drainage outlined), dam / gauge markers pushed apart where they would overlap with a leader to the true spot');
}

// ---- Geographic map v8: the default map; drainage and river hover with rain labels; sticky tooltips ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const BA = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'geo', 'basin-areas.json'), 'utf8'));
  // geoOn: geo unless the new key holds an explicit 'schematic' (the old key, which held the default, is ignored)
  const mk = (store, hash) => new Function('localStorage', 'location', app.slice(app.indexOf("  var GEO_KEY = 'wvhd:map2'"), app.indexOf(', geo = {', app.indexOf("var GEO_KEY = 'wvhd:map2'"))) + ';\n' + app.slice(app.indexOf('  function geoOn() {'), app.indexOf('  function geoKey(e)')) + '\nreturn geoOn();')({ getItem: (k) => store[k] == null ? null : store[k], setItem: (k, v) => { store[k] = v; } }, { hash: hash || '#/overview' });
  const ttl = new Function(app.slice(app.indexOf('  function geoTitle(n)'), app.indexOf('  function geoDamTip(code)')) + '\nreturn geoTitle;')();
  check(mk({}) === true && mk({ 'wvhd:map': 'schematic' }) === true && mk({ 'wvhd:map2': 'schematic' }) === false && mk({}, '#/overview?map=schematic') === false && ttl('McKENZIE') === 'McKenzie' && ttl('MIDDLE FORK') === 'Middle Fork' &&
    BA.areas.filter((a) => a.label).length === 11 && /class="gm-alab"/.test(app) && /data-gm-tip="a:' \+ c/.test(app) && /class="gm-rhit" data-gm-tip="' \+ rk/.test(app) && /data-gm-tip="d:' \+ e\.code/.test(app) && /data-gm-tip="h:' \+ i/.test(app) &&
    /var GEO_TIP_HOLD = 1000, GEO_TIP_JIT = 8/.test(app) && /function geoTipLeave\(\)/.test(app) && /ev\.key === 'Escape' && gt\.key/.test(app) && /\.gm-area\.gm-hot \{/.test(css) && /\.gm-river\.gm-hot \{/.test(css) &&
    /hzTip\.hold = setTimeout\(function \(\) \{ hzTip\.hold = null; hideHzTip\(false\); \}, 1000\)/.test(app),
    'geographic map: the default (an explicit schematic choice kept under a new key); each drainage lit on hover with its 72 h rain written on it; the hovered river reach lit with its name and flow; tooltips on gauges, dams, drainages, rivers, fires / outages stay 1 s after the pointer leaves and through jitter under 8 px, close on another target, a click elsewhere or Esc (the schematic\'s fire / outage tip holds 1 s too)');
}

// ---- Board: Net cfs chip graded by size relative to the dam's typical inflow ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const lv = new Function(app.slice(app.indexOf('  function netLevel(n, S)'), app.indexOf('  function netCell(inn, out, note, code, old)')) + '\nreturn netLevel;')();
  check(lv(10, 1000) === 0 && lv(29, 1000) === 0 && lv(40, 1000) >= 1 && lv(2000, 1000) === 5 && lv(-2000, 1000) === 5 && lv(300, 300) > lv(300, 3000) && [50, 100, 200, 400, 800, 1600].map((n) => lv(n, 1000)).every((v, i, a) => !i || v >= a[i - 1]) &&
    /'<span class="net-chip ' \+ \(n > 0 \? 'nf' : 'nd'\) \+ lv \+ '">'/.test(app) && /NET_FR\.r\['in:' \+ code\]/.test(app) && /\.net-chip\.nf5 \{/.test(css) && /\.net-chip\.nd5 \{/.test(css) && !/net-up' : 'net-dn'/.test(app),
    'board: Net cfs on a chip, blue filling / red drafting, five steps by |net| on a log scale relative to the dam\'s typical inflow (geometric mean of its p1–p99 inflow), plain near zero and when old');
}

// ---- Geographic map: river warning levels (NWS flood categories; p99 stand-in) ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const src = app.slice(app.indexOf('  var LV_CAT = '), app.indexOf('  function geoPulse(d, L, w)'));
  const mk = (gauge, R, proj) => new Function('H', 'geo', 'state', 'stData', 'projData', 'outOf', 'fmt', src + '\nreturn geoLevel;')(
    { stations: gauge.e ? [gauge.e] : [], projects: proj ? [proj.p] : [], latest: (x) => x && x.v != null ? { v: x.v } : null },
    { range: { ranges: R }, ds: gauge.ds || {}, dsStage: gauge.dsStage || {}, dsNwps: gauge.dsNwps || {} },
    { nwps: gauge.nwps || {} }, () => gauge.d || {}, () => proj ? proj.d : {}, (d) => d.out, (v, n) => Number(v).toFixed(n || 0));
  const th = { action: { stage: 10 }, minor: { stage: 12 }, moderate: { stage: 14 }, major: { stage: 16 } };
  const ds = (h) => mk({ ds: { '14191000': 5000 }, dsStage: { '14191000': h }, dsNwps: { '14191000': { thresholds: th } } }, {})('14191000');
  const p99 = mk({ ds: { '14165000': 3500 } }, { '14165000': [16, 3020] })('14165000');
  const dam = mk({}, { FAL: [50, 3030] }, { p: { code: 'FAL' }, d: { out: { v: 3100 } } })('FAL');
  check(ds(9.9).lv === 0 && ds(10).lv === 1 && ds(12.5).lv === 2 && ds(14).lv === 3 && ds(17).lv === 4 && /^Moderate flood 14\.0 ft · now 14\.0 ft$/.test(ds(14).line) &&
    p99.lv === 1 && /^≈ action \(99th pct\) 3020 cfs · now 3500 cfs$/.test(p99.line) && dam.lv === 1 && mk({ ds: { '14187600': 999 } }, { '14187600': [50, 224] })('14187600').lv === 0 &&
    /geoPulse\(d, RL, w\) \+ '<path class="gm-river gm-q/.test(app) && /class="gm-lvring lv'/.test(app) && /class="gm-kl lv4"/.test(app) && /'st-lv' \+ lv/.test(app) &&
    /\.gm-pulse\.lv4, \.gm-lvring\.lv4/.test(css) && /@media \(prefers-reduced-motion: reduce\) \{ \.gm-pulse, \.gm-lvring \{ animation: none/.test(css),
    'geographic map: rivers and gauge rings pulse by NWS level (amber action, soft red minor, red moderate, magenta-red major, faster as it rises; static under reduced motion); no NWS stages: p99 flow as an amber "≈ action"; the Lebanon canal has none; tooltips name the level; legend; the board\'s stage cell tinted the same');
}

// ---- At a glance (#/glance) and the installable app (manifest, service worker) ----
{
  const GL = require('./js/views/glance.js'), html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), sw = fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8');
  const man = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.webmanifest'), 'utf8')), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), rt = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8');
  const ch = GL._schedChanges({ schedule: { projects: [{ code: 'HCR', Q0: 443, release24: 690 }, { code: 'LOP', Q0: 1200, release24: 1180 }, { code: 'FOS', Q0: 3000, release24: 1500 }, { code: 'X', Q0: null, release24: 10 }] } });
  const A = require('./js/alerts-config.js'), mu = GL._mutedCodes ? null : null;
  check(ch.length === 2 && ch[0].code === 'HCR' && ch[0].from === 440 && ch[0].to === 690 && ch[1].code === 'FOS' && GL._schedChanges({}).length === 0 &&
    GL._flowK(12906) === '12.9k' && GL._flowK(980) === '980' && GL._flowK(null) === '—' &&
    man.short_name === 'Willamette' && man.start_url === './#/glance' && man.display === 'standalone' && man.icons.every((i) => fs.existsSync(path.join(__dirname, i.src))) &&
    /<link rel="manifest" href="manifest\.webmanifest">/.test(html) && /<section class="view view-glance" data-view="glance" hidden><\/section>/.test(html) && html.indexOf('js/views/glance.js') < html.indexOf('js/router.js') && html.indexOf('js/pwa.js') > 0 &&
    /if \(!isShell\(url\)\) return;/.test(sw) && !/data\//.test(sw.replace(/\/\*[\s\S]*?\*\//g, '')) && /'glance', 'install'\]/.test(rt) && /classList\.toggle\('glance-mode', r === 'glance'\)/.test(rt) &&
    /H\.glanceModel = glanceModel;/.test(app) && /H\.refreshNow = function/.test(app),
    'at a glance: #/glance one-screen phone page (dam tiles, river gauges by warning level, rain, today\'s release changes ≥ 50 cfs and 10 %, alerts, data age), installable (manifest starts at #/glance; the service worker caches the app shell only, never data/ or the agency APIs)');
}

// ---- Add to phone (#/install), install prompt, Scriptable widget ----
{
  const IN = require('./js/views/install.js'), html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), pwa = fs.readFileSync(path.join(__dirname, 'js', 'pwa.js'), 'utf8');
  check(/raw\.githubusercontent\.com\/pioneermushrooms\/willamette-hydro\/data\//.test(fs.readFileSync(path.join(__dirname, 'docs', 'widget', 'willamette-scriptable.js'), 'utf8')) && !/willamette-hydro\/main\/data\//.test(fs.readFileSync(path.join(__dirname, 'docs', 'widget', 'willamette-scriptable.js'), 'utf8')),
    'iPhone widget script reads the branch data (main has no data/)');
  const iv = fs.readFileSync(path.join(__dirname, 'js', 'views', 'install.js'), 'utf8'), scr = fs.readFileSync(path.join(__dirname, 'docs', 'widget', 'willamette-scriptable.js'), 'utf8');
  check(IN._platform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5) === 'ios' && IN._platform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5) === 'ios' && IN._platform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0) === 'desktop' &&
    IN._platform('Mozilla/5.0 (Linux; Android 14; Pixel 7)', 5) === 'android' && /<a href="#\/install" data-route="install" class="tab-add"/.test(html) && !/class="add-phone"/.test(html) && /data-view="install"/.test(html) && html.indexOf('js/views/install.js') < html.indexOf('js/router.js') &&
    /addEventListener\('beforeinstallprompt', function \(e\) \{\s*e\.preventDefault\(\);\s*H\.installPrompt = e;/.test(pwa) && /display-mode: standalone/.test(iv) && /root\.navigator\.standalone === true/.test(iv) &&
    /os === 'ios' \? iosHTML\(\) : os === 'android' \? androidHTML\(\)/.test(iv) && /docs\/widget\/willamette-scriptable\.js/.test(iv) &&
    /data\/'/.test(scr) && /getJSON\('glance\.json'\)/.test(scr) && /getJSON\('weather\/models\.json'\)/.test(scr) && /config\.widgetFamily/.test(scr) && /Script\.setWidget\(widget\)/.test(scr) && / cfs'\)/.test(scr),
    'add to phone: a tab-row link to #/install (a dismissible bottom hint on phones); Android Install button from beforeinstallprompt (else ⋮ → Add to Home screen), iPhone Share → Add to Home Screen only, installed state; Scriptable widget (72 h rain, worst river level, dams by |net| cfs; medium / large)');
}

// ---- Add to phone, round 2: iPhone first and simple, widget under Advanced; glance wind strip, board order ----
{
  const iv = fs.readFileSync(path.join(__dirname, 'js', 'views', 'install.js'), 'utf8'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), GL = require('./js/views/glance.js');
  const t0 = Date.parse('2026-12-16T18:00:00Z');   // 10:00 PST
  check(/os === 'ios' \? iosHTML\(\) : os === 'android' \? androidHTML\(\) : iosHTML\(\) \+ androidHTML\(\)/.test(iv) && /class="in-share"/.test(iv) && /<details class="in-adv"><summary>Advanced: home-screen widget<\/summary>/.test(iv) &&
    /var HINT_KEY = 'wvhd:addhint'/.test(iv) && /root\.innerWidth <= 640 && !standalone\(\)/.test(iv) &&
    /H\.boardProjects \? H\.boardProjects\(\) : H\.projects/.test(app) && /function glanceWind\(\)/.test(app) && /wind \(advisory\|watch\|warning\)/.test(app) && !/var ORDER = \[/.test(fs.readFileSync(path.join(__dirname, 'js', 'views', 'glance.js'), 'utf8')) &&
    new Function(app.slice(app.indexOf('  function glanceAreas(area)'), app.indexOf('  // Active NWS wind products')) + '\nreturn glanceAreas;')()('Cascades in Lane County; Cascades in Linn County; South Willamette Valley') === 'Cascades of Lane, Linn · South Willamette Valley' &&
    GL._until(Date.parse('2026-12-17T00:00:00Z'), t0) === 'until 4 PM' && GL._until(Date.parse('2026-12-18T00:00:00Z'), t0) === 'until Thu 4 PM',
    'add to phone round 2: iPhone leads with Share → Add to Home Screen → Add (Share icon drawn), Android keeps Install first, the widget under "Advanced"; phones get a dismissible bottom hint; #/glance shows active wind products above the status strip, and dams / gauges in the board\'s order');
}

// ---- iPhone widget: explicit steps, copy inside the tap, a robust Scriptable script ----
{
  const iv = fs.readFileSync(path.join(__dirname, 'js', 'views', 'install.js'), 'utf8'), scr = fs.readFileSync(path.join(__dirname, 'docs', 'widget', 'willamette-scriptable.js'), 'utf8');
  const steps = (iv.slice(iv.indexOf('<ol class="in-steps in-long">'), iv.indexOf("'</ol>' +", iv.indexOf('in-long'))).match(/<li>/g) || []).length;
  check(steps === 7 && /Copy script/.test(iv) && /Untitled Script/.test(iv) && /Select script in widget configurator/.test(iv) && /When Interacting/.test(iv) && /raw\.githubusercontent\.com\/pioneermushrooms\/willamette-hydro\/main\/docs\/widget\/willamette-scriptable\.js/.test(iv) &&
    /document\.execCommand\('copy'\)/.test(iv) && /loadScript\(\);/.test(iv) &&
    /r\.response && r\.response\.statusCode/.test(scr) && /file \+ ': HTTP ' \+ code/.test(scr) && /if \(fam === 'small'\) return small\(/.test(scr) && /presentSmall\(\)/.test(scr) && /presentMedium\(\)/.test(scr) &&
    /w\.refreshAfterDate = new Date/.test(scr) && /'at ' \+ STEP \+ ': ' \+ String\(\(e && e\.message\) \|\| e\)/.test(scr) && /console\.error\(e\)/.test(scr) && /function section\(w, name, fn\)/.test(scr) && !/toLocale/.test(scr),
    'iPhone widget: 7 explicit numbered steps (copy, rename, test run, add, pick the script, when interacting, wait), the script copied inside the tap (else shown to copy by hand), a raw-file Share → Scriptable alternative; the script names the failing file and HTTP status, has a small size, and sets its refresh');
}

// ---- Board / glance: USACE inflow or outflow over 3 h old ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), gl = fs.readFileSync(path.join(__dirname, 'js', 'views', 'glance.js'), 'utf8');
  const src = app.slice(app.indexOf('  var FLOW_OLD_H = 3;'), app.indexOf('  // Net = inflow − outflow (+ filling, − drafting) on a chip'));
  const HOUR = 3600e3, now = Date.now(), fmtClock = { format: () => '01:00:00' };
  const fn = new Function('HOUR', 'fmtClock', 'fmt', 'esc', src + '\nreturn { old: flowOld, cell: flowOldCell };')(HOUR, fmtClock, (v) => String(v), (x) => x);
  const o = fn.old({ t: now - 9.2 * HOUR, v: 1 }, 'inflow');
  check(fn.old({ t: now - 2.9 * HOUR }, 'inflow') === null && o && o.text === 'USACE inflow last posted 01:00 (9 h ago)' &&
    fn.cell('<span class="ws-v mono is-stale" title="x">2,439</span>', o) === '<span class="ws-v mono flow-old" title="USACE inflow last posted 01:00 (9 h ago)">2,439<span class="age-b">9h</span></span>' &&
    /if \(old\) return cell\('—', 'flow-old', 'No net: ' \+ old\.text\);/.test(app) && /netCell\(inn, out, sm && sm\.note, p\.code, oi \|\| oo\)/.test(app) &&
    /H\.inflowSmooth\.massBalance\(outOf\(d\), poolOf\(d\), rt, Date\.now\(\), 6\)/.test(app) && /<small class="gl-est">est<\/small>/.test(gl) && /class="age-b">' \+ Math\.floor\(d\.old\.h\)/.test(gl),
    'stale flows: an inflow / outflow over 3 h old is greyed with its age ("9h") and "USACE inflow last posted 01:00 (9 h ago)", Net blank with why; on #/glance the 6-h mass-balance estimate marked "est", else "—" and the age');
}

// ---- Schedule's assumed / held targets: tag on the Schedule tab, a line in the board's vs-target tooltip ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), sv = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8');
  const sw = new Function('fmt', sv.slice(sv.indexOf('  function shortWhy(p) {'), sv.indexOf('  // A target the schedule assumed')) + '\nreturn shortWhy;')((n, d) => Number(n).toFixed(d || 0));
  const asm = { pool: 780, target: 785, targetAssumed: true, targetWhy: 'assumed: held at its drawdown level until refill (1 Feb) — no published target in force', release24: 1500, floor: 50 };
  const held = { pool: 1440, target: 1425, targetWhy: 'IRRM (last value, held since 2026-11-30)', release24: 1500, floor: 50 };
  const st = new Function('H', 'SCHED', 'fmt', 'renderList', app.slice(app.indexOf('  function schedProject(code) {'), app.indexOf('  function govTip(gv, r, el, code) {')) + '\nreturn schedTarget;')(
    {}, { doc: { schedule: { projects: [Object.assign({ code: 'GPR' }, asm), Object.assign({ code: 'DET' }, held), { code: 'LOP', target: 800, targetWhy: 'rule curve' }] } }, at: Date.now() }, (n, d) => Number(n).toFixed(d || 0), () => {});
  check(sw(asm) === 'Fill to 785.0 (assumed)' && sw(held) === 'Draft to 1425.0 (IRRM, held)' && /asmTag\(p\) \+/.test(sv) && /class="sc3-asm" title="/.test(sv) &&
    st('GPR') === ' · Schedule target 785.0 ft [assumed]: held at its drawdown level until refill (1 Feb) — no published target in force' && st('DET') === ' · Schedule target 1425.0 ft: IRRM (last value, held since 2026-11-30)' && st('LOP') === '' && st('XXX') === '',
    'schedule targets: an assumed target is tagged "assumed" on the Schedule tab (reason on hover) and named in the board\'s vs-target tooltip; a held published target shows "(…, held)" and its held-since label');
}

// ---- Forecast mockups: control-point peaks (board column, map tooltip), NWRFC inflow in the Trend Recorder and Compare ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), lay = fs.readFileSync(path.join(__dirname, 'js', 'layers.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), DAY = 864e5, HOUR = 3600e3, now = Date.now();
  const peak = new Function('DAY', 'HOUR', app.slice(app.indexOf('  function cpPeak(pt, days)'), app.indexOf('  function cpK(q)')) + '\nreturn cpPeak;')(DAY, HOUR);
  const pt = { t: [now + 6 * HOUR, now + 2 * DAY, now + 4 * DAY, now + 6 * DAY], flow: [1000, 21000, 8000, 99000], stage: [3, 10.2, 6, 20], thresholds: { action: { flow: 19500 }, minor: { flow: 22100 }, moderate: { flow: 40700 } }, issued: now };
  const pk = peak(pt, 5);
  check(pk && pk.q === 21000 && pk.lv === 1 && pk.h === 10.2 && peak({ t: [now - DAY], flow: [5] }, 5) === null &&
    /return d && d\.points \? d\.points\[site\] \|\| null : null;/.test(app) && />Peak 5 d</.test(html) && /function cpSpark\(pt, pk\)/.test(app) && /extra: cpSpark\(cpFor\(k\), pk\)/.test(app) &&
    /NWRFC forecast <span class="st-at">issued /.test(app) && /NWRFC 7 d mean/.test(app) && /Drawn as the continuation of the observed inflow/.test(lay) &&
    !/data-cp-fcin/.test(cmp) && /function fcInflow\(code, obs, now, b\)/.test(cmp) && /o\.fcIn = true;/.test(cmp) && /class="cp-fcin"/.test(cmp) && />NWRFC<\/text>/.test(cmp),
    'forecast mockups: River gauges "Peak 5 d" (NWS control-point forecast, tinted by the level it reaches) and a tooltip hydrograph; Trend Recorder NWRFC inflow dashed from the last observed inflow with its issue time and 7-day mean; Compare: the NWRFC inflow continuation always on, faint, tagged "NWRFC" at the join');
}

// ---- Merge hygiene: no conflict markers in tracked text files; each script loaded once ----
{
  const exts = /\.(js|css|html|md|json|yml)$/, bad = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    if (e.name === '.git' || e.name === 'node_modules') return;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (exts.test(e.name) && /^(<{7}|>{7}) /m.test(fs.readFileSync(p, 'utf8'))) bad.push(path.relative(__dirname, p));
  });
  walk(__dirname);
  check(!bad.length, 'no merge conflict markers in tracked files' + (bad.length ? ': ' + bad.join(', ') : ''));
  const srcs = (fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').match(/<script src="([^"?]+)/g) || []);
  check(srcs.length === new Set(srcs).size, 'index.html loads each script once (' + srcs.length + ' tags)');
}

// ---- Past years: water temperature (with target), gage height, water-supply class per year (js/pastyears.js) ----
{
  const src = fs.readFileSync(path.join(__dirname, 'js', 'pastyears.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/\{ key: 'temp', label: 'Water temp below dam', unit: '°F'[^}]*group: 'wq'/.test(src) && /\{ key: 'gageht', label: 'Gage height below dam', unit: 'ft'[^}]*group: 'wq'/.test(src) &&
    /data-pygroup="wq"/.test(src) && /wvhd:py-. \+ g/.test(src) && /codes: \['00010', '00065'\]|req\(tg, \['00010'\]\)/.test(src) && /c \* 9 \/ 5 \+ 32/.test(src),
    'past years: "Water temp · gage height" chip adds two strips (USGS daily means below the dam, °F; one request per year), remembered per browser');
  check(/function tempBand\(code, cy\)/.test(src) && /class="py-tband"/.test(src) && /if \(g && g\.kind !== 'agency'\) g = null;/.test(src) && /\.py-tband \{ fill: none; stroke: #e070ff/.test(css),
    'past years: the temperature strip draws the agency target band dashed (the superseded 2006 TMDL targets are left out), on the reference year\'s calendar');
  check(/data\/schedule\/wateryear\.json/.test(src) && /class="py-wy' \+ \(w\.designation === 'insufficient' \|\| w\.designation === 'deficit' \? ' dry'/.test(src) && /\.py-wy\.dry \{ color: var\(--warn\); \}/.test(css) && /No gage below '/.test(src),
    'past years: each year in the legend carries its water-supply class where known (dry years amber); dams without a below-dam gage say so');
}
{
  const src = fs.readFileSync(path.join(__dirname, 'js', 'pastyears.js'), 'utf8');
  check(/var GROUPS = \['wq', 'turb', 'oest', 'swe'\];/.test(src) && /\{ key: 'turb', label: 'Turbidity below dam', unit: 'FNU'[^}]*group: 'turb'/.test(src) && /stat: '00008'/.test(src) &&
    /\{ key: 'lopDiff', label: 'LOP release: Est − USACE', unit: 'cfs'[^}]*signed: true[^}]*only: 'LOP'/.test(src) && /\{ key: 'dexInDiff', label: 'DEX inflow: Est − USACE'[^}]*only: 'DEX'/.test(src) && /class="py-zero"/.test(src) && /data\/outflowest\/' \+ y \+ '\.json/.test(src) &&
    /\{ key: 'swe', label: 'Snowpack \(SWE\)'/.test(src) && /H\.snotel\.loadRange\(/.test(src) && /H\.snotel\.basinMean\(r\.stations, basin\)/.test(src) &&
    /g === 'turb' \? !!\(H\.layers && H\.layers\.BELOW_DAM\[code\]\) : g === 'oest' \? code === 'LOP' \|\| code === 'DEX'/.test(src),
    'past years: chips for turbidity (daily median, dams with a turbidity gauge), release / inflow Est − USACE difference with a zero line (LOP / DEX) and snowpack (SNOTEL basin mean), each off by default');
  const PY = fs.readFileSync(path.join(__dirname, 'data', 'outflowest', '2025.json'), 'utf8'), j = JSON.parse(PY);
  check(j.days.length >= 365 && j.lopDiff.length === j.days.length && j.dexInDiff.length === j.days.length && j.lopDiff[0] === j.lopEst[0] - j.lopReported[0], 'past years: data/outflowest/2025.json has the daily differences drawn (est − USACE)');
}

// ---- Alert settings (#/alerts, js/alerts-config.js, js/views/alerts.js) ----
{
  const A = require('./js/alerts-config.js'), cfg0 = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'config.json'), 'utf8'));
  const c = A.normalize(cfg0);
  check(c.defaults.release.pct === (cfg0.release.pct != null ? cfg0.release.pct : 0.2) && c.defaults.release.on === true && c.defaults.net && c.defaults.net.holdHours === 2 && c.defaults.netAccel && c.rain.overrides && c.flood.overrides &&
    A.validate(c, null).length === 0, 'alert settings: an older config.json gains defaults (release from its top-level pct / cfs), overrides and the new types; it validates');
  A.setValue(c, 'project', 'LOP', 'release', 'cfs', 300); A.setValue(c, 'project', 'LOP', 'net', 'on', true); A.setValue(c, 'project', 'HCR', 'release', 'cfs', c.defaults.release.cfs);
  const lop = A.effective(c, 'project', 'LOP', 'release');
  check(lop.cfs === 300 && lop.pct === c.defaults.release.pct && A.isOverridden(c, 'project', 'LOP', 'release', 'cfs') && !A.isOverridden(c, 'project', 'LOP', 'release', 'pct') && !(c.projects.HCR && c.projects.HCR.release),
    'alert settings: a site inherits each default it does not override; an override equal to the default is not stored');
  A.setValue(c, 'project', null, 'release', 'cfs', 300);
  check(!(c.projects.LOP.release && 'cfs' in c.projects.LOP.release) && c.projects.LOP.net.on === true && A.effective(c, 'project', 'HCR', 'release').cfs === 300, 'alert settings: changing a default drops overrides that now equal it');
  A.setValue(c, 'rain', 'McKenzie', 'rain', 'on', false); A.setValue(c, 'flood', 'willamette-eugene', 'flood', 'category', 'minor');
  check(c.rain.overrides.McKenzie.on === false && A.effective(c, 'flood', 'willamette-eugene', 'flood').category === 'minor' && A.effective(c, 'flood', 'mckenzie-vida', 'flood').category === c.flood.category,
    'alert settings: rain basins and flood gauges override the top-level rain / flood values');
  const bad = JSON.parse(JSON.stringify(c)); bad.defaults.release.pct = 9; bad.projects.XYZ = { net: { cfs: -5 } }; bad.flood.overrides['willamette-eugene'].category = 'huge';
  check(A.validate(bad, { projects: Object.keys(c.projects), rain: Object.keys(c.rain.basins), flood: ['willamette-eugene'] }).length === 4, 'alert settings: out-of-range values, unknown sites and categories are refused before saving');
  const base = A.normalize(cfg0), remote = JSON.parse(JSON.stringify(base)); remote.maxPerRun = 9;
  const merged = A.applyChanges(remote, A.changes(base, c));
  check(merged.maxPerRun === 9 && merged.projects.LOP.net.on === true && merged.defaults.release.cfs === 300 && merged.rain.overrides.McKenzie.on === false,
    'alert settings: on a save conflict, the page re-applies its edits onto the newer file (both kept)');
  const ser = JSON.parse(A.serialize(c)), legacy = A.normalize({ release: { pct: 0.3, cfs: 100, quietHours: 3 } });
  A.setValue(legacy, 'project', null, 'release', 'cfs', 250);
  const serL = JSON.parse(A.serialize(legacy));
  check(!('pct' in ser.release) && !('cfs' in ser.release) && ser.release.quietHours === cfg0.release.quietHours && serL.release.cfs === 250 && serL.release.pct === 0.3 && serL.defaults.release.pct === 0.3,
    'alert settings: an old flat file\'s release pct / cfs seed the defaults and stay in step on save; a new file gets no top-level copies');
  const rows = [{ pct: 0.2, cfs: 200, perMonth: 3 }, { pct: 0.2, cfs: 400, perMonth: 1 }];
  const r1 = A.rate(rows, { pct: 0.2, cfs: 200 }), r2 = A.rate(rows, { pct: 0.2, cfs: 300 }), r3 = A.rate([{ category: 'action', perMonth: 0.3 }], { category: 'minor' });
  check(r1.n === 3 && !r1.approx && r2.n === 2 && r2.approx && r3 === null && A.rate(null, {}) === null, 'alert settings: "~N/mo" from the backtest rows: exact, interpolated along one threshold (≈), none without rows');
  const btx = { projects: { LOP: { release: [{ pct: 0.2, cfs: 200, perMonth: 78 }, { pct: 0.2, cfs: 200, meanHours: 24, perMonth: 7.3 }], suggested: { release: { pct: 0.2, cfs: 200, meanHours: 24 }, netAccel: null } } } };
  const e1 = A.rateFor(btx, 'project', 'LOP', 'release', { on: true, pct: 0.2, cfs: 200, meanHours: 1 }), e24 = A.rateFor(btx, 'project', 'LOP', 'release', { on: true, pct: 0.2, cfs: 200, meanHours: 24 });
  check(e1.n === 78 && !e1.approx && e24.n === 7.3 && A.suggested(btx, 'LOP', 'release').meanHours === 24 && A.suggested(btx, 'LOP', 'netAccel') === null && A.hasRates(btx, 'project') && !A.hasRates(btx, 'rain') &&
    A.SPEC.release.meanHours && A.SPEC.net.holdHours.max === 48 && A.SPEC.netAccel.hours.max === 24 &&
    A.PROJECT_TYPES.join() === require('./scripts/alerts.js').PTYPES.join() && Object.keys(A.SPEC.netFlip).join() === Object.keys(require('./scripts/alerts.js').SPEC.netFlip).join() && Object.keys(A.SPEC.diverge).join() === Object.keys(require('./scripts/alerts.js').SPEC.diverge).join() && A.SPEC.netFlip.minCfs.def === require('./scripts/alerts.js').DEFAULTS.defaults.netFlip.minCfs,
    'alert settings: mean hours on every dam type (backtest rows without it count as 1 h); the backtest\'s suggestion and per-group "~/mo" only where it has rows; limits as scripts/alerts.js');
  const vsrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'alerts.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const fetches = (vsrc.match(/fetch\(([^,)]+)/g) || []).map((x) => x.slice(6));
  check(/'alerts'/.test(fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8')) && /<a href="#\/alerts" data-route="alerts">Alerts<\/a>/.test(idx) && /data-view="alerts"/.test(idx) &&
    idx.indexOf('js/alerts-config.js') < idx.indexOf('js/views/alerts.js') && fetches.length === 2 && fetches.every((f) => f === 'path' || /^API \+ /.test(f)) &&
    /API = 'https:\/\/api\.github\.com\/repos\/' \+ REPO/.test(vsrc) && !/console\./.test(vsrc) && /Alert settings \(from setup page\)/.test(vsrc) && /data-al-token-forget/.test(vsrc) && /data-al-copy/.test(vsrc),
    'alert settings page: own route and nav link; the token goes only to api.github.com (the one other fetch reads site files) and is never logged; commit message, Forget token, Copy settings');
  // Morning brief row (data/alerts/config.json "brief"; same rules as scripts/brief.js normalizeBrief).
  const B = require('./scripts/brief.js'), nbA = A.normalize({}), nbF = A.normalize(cfg0);
  const okB = (b) => A.validate(Object.assign(A.normalize(cfg0), { brief: b }), null).filter((e) => /^Morning brief/.test(e));
  const wb = []; const ref = B.normalizeBrief(cfg0.brief, wb);
  check(JSON.stringify(nbA.brief) === JSON.stringify({ on: true, hour: 6, offFt: 5, fastFt: 1.5, sections: ['releases', 'pools', 'rain', 'crests', 'mainstem', 'alerts'] }) &&
    JSON.stringify(Object.keys(ref).sort().map((k) => [k, ref[k]])) === JSON.stringify(Object.keys(nbF.brief).sort().map((k) => [k, nbF.brief[k]])) && !wb.length &&
    okB({ on: true, hour: 7, sections: ['alerts', 'rain'], offFt: 2, fastFt: 0.5 }).length === 0 && okB({ on: 'yes' }).length === 1 && okB({ hour: 24 }).length === 1 && okB({ hour: 6.5 }).length === 1 &&
    okB({ offFt: 0 }).length === 1 && okB({ fastFt: -1 }).length === 1 && okB({ sections: ['rain', 'bogus'] }).length === 1 && JSON.parse(A.serialize(nbF)).brief.hour === nbF.brief.hour &&
    A.changes(A.normalize(cfg0), A.normalize(cfg0)).length === 0,
    'alert settings: the morning brief block gets the brief.js defaults, validates with the same rules (on, hour 0–23, offFt / fastFt > 0, sections from the six) and is saved with the file');
  const avs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'alerts.js'), 'utf8');
  check(/briefHTML\(\) \+ eventsHTML\(\) \+ '<h3 class="al-h">Last alerts<\/h3>'/.test(avs) && /for \(var h = 0; h < 18; h\+\+\)/.test(avs) && /data-al-brief-sec="' \+ k \+ '"/.test(avs) &&
    /if \(i >= 0\) s\.splice\(i, 1\); else s\.push\(k\);/.test(avs) && /x\.textContent = BRIEF_LAB\[k\]\[0\] \+ \(n >= 0 && ord\.length > 1 \? ' ' \+ \(n \+ 1\) : ''\)/.test(avs) && /if \(k !== 'on'\) i\.disabled = !b\.on;/.test(avs),
    'alert settings: one Morning brief row (On, hour 00–17 Pacific, six line chips numbered in send order: a line switched on goes last, pool thresholds), greyed when off');
  // Forecast alerts on the page: Pool forecast columns (on · within h · line / band · ~/mo · false %) and the mainstem row.
  const fbt = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'alerts', 'forecast-backtest.json'), 'utf8'));
  const r36 = A.fcRate(fbt, 'LOP', { hours: 36, confidence: 'band' }), r48 = A.fcRate(fbt, 'LOP', { hours: 48, confidence: 'line' }), rx = A.fcRate(fbt, 'DEX', { hours: 36, confidence: 'band' });
  const okM = (m) => A.validate(Object.assign(A.normalize(cfg0), { mainstemFc: m }), null).filter((e) => /^Mainstem forecast/.test(e));
  check(r36 && !r36.approx && r36.hours === 36 && r36.perMonth === fbt.runs.find((r) => r.hours === 36 && r.confidence === 'band').projects.LOP.perMonth && r48 && r48.approx && r48.hours === 36 && r48.confidence === 'line' && rx === null &&
    JSON.stringify(A.normalize({}).mainstemFc) === '{"on":false,"days":5}' && okM({ on: true, days: 3 }).length === 0 && okM({ days: 11 }).length === 1 && okM({ on: 1 }).length === 1 &&
    /poolfc: \['on', 'hours', 'confidence'\]/.test(avs) && /if \(t === 'poolfc' && p && A\.NO_POOLFC\.indexOf\(code\) >= 0\)/.test(avs) && JSON.stringify(A.NO_POOLFC) === '["DEX","BCL"]' &&
    /function fcText\(r\) \{ return r \? \(r\.approx \? '≈' : '~'\) \+ fmt\(r\.perMonth, 1\) \+ \(r\.falseAlarm != null \? ' · ' \+ Math\.round\(r\.falseAlarm \* 100\) \+ '%' : ''\)/.test(avs) &&
    /data-al-ms="on"> Salem \/ Albany forecast below their minimum/.test(avs) && /spec\.kind === 'cat' \|\| spec\.kind === 'choice'/.test(avs),
    'alert settings: Pool forecast columns (on, within h, line / band, "~1.5 · 22%" from the forecast backtest, ≈ for the nearest run; Dexter / Big Cliff —) and one mainstem forecast row (on, days 1–10)');
}

// ---- Fish page (#/fish, js/views/fish.js) ----
{
  const F = require('./js/views/fish.js'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), rs = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8');
  const c = F._cumulative([1, null, 2, -1, 3]), band = F._cumBand([[1, 1], [3, 3]]);
  check(c.join() === '1,1,3,2,5' && band.avg[0] === 2 && band.lo[1] === 2 && band.hi[1] === 6 && band.avg.length === 366 && band.hi[365] === 6,
    'fish: cumulative counts skip missing days (null), keep corrections; 10-year band = mean / min / max per day of year, carried to day 366');
  const odfw = { years: { 1999: { steelhead: null, winterSteelhead: 10, summerSteelhead: 5, coho: 7 }, 2000: { winterSteelhead: 4, summerSteelhead: null } } };
  const ser = F._annualSeries('steelhead', odfw, { 2000: { steelhead: 99 }, 2001: { steelhead: 8 } });
  check(ser.map((p) => p.y + ':' + p.v).join() === '1999:15,2000:4,2001:8' && F._annualSeries('coho', odfw, {}).length === 1,
    'fish: annual Falls series — ODFW sheet (winter + summer steelhead summed) first, DART totals only for later years');
  const doc = { through: '2025-10', missingMonths: [7], daily: [{ date: '2025-03-02', winterSteelhead: 3 }, { date: '2025-06-10', springChinook: 40 }, { date: '2025-11-01', springChinook: 9 }] };
  check(F._fosterTo(doc, 6).springChinook === 40 && F._fosterTo(doc, 6).winterSteelhead === 3 && !F._fosterTo(doc, 5).springChinook && F._fosterComplete(doc, 6) && !F._fosterComplete(doc, 8) && !F._fosterComplete(doc, 11),
    'fish: Foster to-month totals from the trap days; earlier years count only when their sheets reach the month with none missing');
  check(/'scorecard', 'fish', 'alerts'/.test(rs) && /<a href="#\/fish" data-route="fish">Fish<\/a>/.test(idx) && /data-view="fish"/.test(idx) && /js\/views\/fish\.js\?v=/.test(idx) && /data\/fish\//.test(fs.readFileSync(path.join(__dirname, 'js', 'views', 'fish.js'), 'utf8')),
    'fish: #/fish route, "Fish" nav link, its section and script; reads data/fish/');
  const fsrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'fish.js'), 'utf8');
  check(/var ORDER = \['springChinook', 'fallChinook', 'coho', 'steelhead'\];/.test(fsrc) && /S\.species\[k \+ 'Jack'\]/.test(fsrc) && /title="Jacks: /.test(fsrc) &&
    /FOSTER = \['springChinook', 'summerSteelhead', 'winterSteelhead'\]/.test(fsrc) && /\['springChinookMiniJack', 'mini-jacks'\]/.test(fsrc) && /\.fi-jk \{/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')),
    'fish: jacks fold under their adult row (small sub-value and tooltip), Falls and Foster; no separate jack rows');
}
// ---- Overview order (board rows and project tabs) ----
{
  const D = require('./js/data.js'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8');
  check(D.boardProjects().map((p) => p.code).join(' ') === 'LOP DEX HCR CGR FAL COT DOR BLU FRN GPR DET BCL FOS' && D.boardProjects().length === D.projects.length &&
    D.projects.map((p) => p.code).join() !== D.boardProjects().map((p) => p.code).join() && /list = H\.boardProjects\(\);/.test(app) && /setHTML\(\$\('#res-list'\), H\.boardProjects\(\)\.map/.test(app),
    'overview: board rows and project tabs in the owner order LOP DEX HCR CGR FAL COT DOR BLU FRN GPR DET BCL FOS (other pages keep the basin order)');
  check(/var DEFAULT = DAMS\.slice\(\);/.test(cmp) && /st\.sites = \[set\[0\]\];/.test(cmp), 'compare: first visit selects all dams; clearing a group with "All" keeps one site instead of re-filling the default');
}
// ---- Compare view (#/compare, js/views/compare.js) ----
{
  const vm = require('vm'), src = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const D = require('./js/data.js'), ctx = { HYDRO: { projects: D.projects, stations: D.stations }, Intl, Date, Math, JSON, Number, String, Object, Array, isFinite };
  ctx.self = ctx; vm.runInNewContext(src, ctx);
  const C = ctx.HYDRO.views.compare;
  check(C && C._readSites('#/compare?s=det,LOP,JASPER,XYZ,DET', null).join() === 'LOP,DET,JASPER' && C._readSites('#/compare', '["FOS","CGR"]').join() === 'CGR,FOS' && C._readSites('', null).join() === 'HCR,LOP,DEX,FAL,COT,DOR,CGR,BLU,FRN,DET,BCL,GPR,FOS' && C._readSites('', '[]').length === 13 &&
    C._readSites('#/compare?s=' + 'HCR,LOP,DEX,FAL,COT,DOR,CGR,BLU,FRN,DET'.toString(), null).length === 10 && Object.keys(C.SITES).length === 13 + D.stations.length,
    'compare: sites from the URL (?s=, case-insensitive, unknown and repeated dropped, no limit), else localStorage, else (first visit) all 13 dams and no river gauges, in group and basin order; 13 projects + river gauges offered');
  {
    const secs = C._sections(Object.keys(C.SITES));
    check(secs.map((g) => g.label).join() === 'Willamette,Santiam,Rivers' && secs[0].sites.join() === 'HCR,LOP,DEX,FAL,COT,DOR,CGR,BLU,FRN' && secs[1].sites.join() === 'DET,BCL,GPR,FOS,MEHAMA,JEFFERSON' &&
      secs[2].sites.length === D.stations.length - 2 && C._sections(['DET', 'JASPER']).map((g) => g.key).join() === 'san,riv' &&
      /class="cp-sec"/.test(src) && /data-cp-all="' \+ r\.all \+ '"/.test(src) && /data-cp-all="dams"/.test(src) && /data-cp-all="gauges"/.test(src) &&
      /\{ lab: 'Willamette', sub: 'dams', sites: GROUPS\[0\]\.sites, all: 'wil', dam: true \}, \{ lab: 'Santiam', sub: 'dams', sites: SAN_D, all: 'sand', dam: true \},/.test(src) && /\{ lab: 'Willamette', sub: 'rivers', sites: GAUGES, all: 'riv' \}, \{ lab: 'Santiam', sub: 'rivers', sites: SAN_G, all: 'sanr' \}/.test(src) &&
      /var ALL_SETS = \{ dams: DAMS, gauges: GAUGES\.concat\(SAN_G\), sand: SAN_D, sanr: SAN_G \};/.test(src) &&
      /\.cp-bar\.cp-cgrid \{ display: grid; grid-template-columns: var\(--cp-lab\) minmax\(0, 1fr\);/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')) && /\.cp-cgrid \.cp-dams \.chip \{ width: 38px; \}/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')) && /\.cp-sec \{ grid-column: 1 \/ -1;/.test(fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8')),
      'compare: panels and chips in three groups — Willamette (HCR … FRN), Santiam (DET, BCL, GPR, FOS, then the Mehama / Jefferson gauges), Rivers — each with a full-width heading; empty groups left out. Chips in an aligned grid (fixed label column; rows Willamette dams, Santiam dams, Willamette rivers, Santiam rivers, each with All; then All dams / All gauges; then the range) with uniform dam / river / All widths');
    const S = { main: { t: [0, 1], v: [800, 812.3] }, gov: { now: 800, kind: 'target' } };
    check(C._nameTip('watch', S, 0) === 'Off target: 12.3 ft above' && C._nameTip('normal', { main: S.main, gov: { now: 813, kind: 'rule' } }, 0) === 'OK: 0.7 ft below rule curve' &&
      C._nameTip('stale', S, 5 * 3600e3) === 'Stale data: last reading 5 h ago' && C._nameTip('low', null, null) === 'No data' && C._nameTip('normal', { main: S.main }, 0) === 'OK' &&
      /Name: <span><i class="light normal"><\/i>OK<\/span><span><i class="light watch"><\/i>Off rule curve<\/span><span><i class="light stale"><\/i>Stale data<\/span><span><i class="light low"><\/i>No data/.test(src),
      'compare: name colour legend in the map-light terms (OK / Off rule curve / Stale data / No data); the name tooltip says the status in a few words');
  }
  {
    const o1 = C._readOpts('#/compare?s=LOP&r=7d&sc=fit&cfs=1&fit=0&k=1', '{"range":"24h","fit":true}'), o2 = C._readOpts('#/compare?s=LOP', '{"range":"24h","scale":"fit","fit":false}'), o3 = C._readOpts('#/compare?r=9y&sc=x', null);
    check(o1.range === '7d' && o1.scale === 'fit' && !o1.flowShared && o1.fit && o1.fcIn && o1.kiosk && o2.range === '24h' && o2.scale === 'fit' && o2.fit && !o2.kiosk && o3.range === '3d' && o3.scale === 'fit' && o3.fit &&
      /'&r=' \+ st\.range \+ '&sc=' \+ st\.scale \+ \(st\.kiosk \? '&k=1' : ''\);/.test(src) && !/data-cp-flow|data-cp-fit|Shared cfs|Fit window/.test(src) && /root\.sessionStorage/.test(src),
      'compare: range, scale and kiosk come from the URL first (old cfs= / fit=0 / fi= links still open: always fitted, own flow scales, NWRFC on) (each window bookmarkable), then this tab, then localStorage; bad values fall back');
    const L = C._fitLayout;
    const one = L([1], 1850, 750), wide = L([1, 1], 1850, 770), tall = L([1, 1], 900, 1500), four = L([2, 2], 1850, 760), six = L([3, 3], 1850, 760), many = L([9, 4, 7], 1850, 760);
    check(one && one.cols === 1 && one.rows === 1 && one.ph > 700 && wide && wide.cols === 2 && wide.rows === 1 && tall && tall.cols === 1 && tall.rows === 2 &&
      four && four.cols === 2 && !four.flow && six && six.cols === 3 && six.rows === 2 && many === null && L([1], 1000, 150) === null,
      'compare fit: columns × rows from the window and the count (1 = full window; 2 side by side when wide, stacked when tall; 4 = 2×2; 6 = 3×2); below 220 px a panel falls back to the scrolling grid');
    {
      const st0 = C._st, now = Date.now(), Hh = 3600e3, ser = (vs, step, end) => ({ t: vs.map((v, i) => end - (vs.length - 1 - i) * step), v: vs });
      const saveSer = st0.ser, saveRange = st0.range;
      st0.range = '3d';
      st0.ser = { DET: { main: ser([1448, 1449, 1450], Hh, now), fc: ser([1450, 1452], 24 * Hh, now + 24 * Hh), gov: { t: [now - 48 * Hh, now + 48 * Hh], v: [1449.9, 1449.9] },
        flowsIn: ser([1900, 1950, 2000], Hh, now), flowsOut: ser([1300, 1300, 1300], Hh, now), rain: ser([0, 0.12, 0], Hh, now) } };
      const past = C._hoverDots('DET', now - Hh - 10 * 60e3), fut = C._hoverDots('DET', now + 12 * Hh), none = C._hoverDots('DET', now - 30 * Hh);
      const byCls = (a, c) => a.filter((d) => d.cls === c)[0];
      check(byCls(past, 'main').txt === '1,449.0 ft' && byCls(past, 'main').t === now - Hh && byCls(past, 'in').txt === '1,950 cfs in' && byCls(past, 'out').txt === '1,300 cfs out' && byCls(past, 'rule').txt === '1,449.9' &&
        byCls(past, 'rain').txt === '0.12 in/h' && byCls(fut, 'fc') && Math.abs(byCls(fut, 'fc').v - 1451) < 1e-9 && !byCls(fut, 'main') && !byCls(fut, 'in') &&
        !byCls(none, 'main') && !byCls(none, 'in') && !byCls(none, 'rain') && byCls(none, 'rule'),
        'compare hover dots: each line\'s value at the cursor (readings snap to the nearest, forecast and target interpolate), inflow / outflow read "1,950 cfs in" / "1,300 cfs out", none where a line has no data, forecast dots ahead of now');
      st0.ser = saveSer; st0.range = saveRange;
      const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css3 = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
      check(/<g id="cross-dots"><\/g>/.test(app) && /function crossDots\(dots, cx, g\)/.test(app) && /function stripDots\(dg, view, vals, g\)/.test(app) && /H\.teacupCore\.spreadLabels\(items, 13/.test(app) &&
        /function resReadout\(M, t, g\)/.test(app) && /tip\.hidden = !html;/.test(app) && /return v\.lab === 'Target';/.test(app) && /' cfs in' : \/outflow\/i\.test/.test(app) &&
        /var clear = function \(\) \{ if \(st\.t != null\) cross\(null\); \};/.test(src) && /function restT\(k\)/.test(src) && /function placeCt\(ct, D, t, rest\)/.test(src) && /class="cp-ct"/.test(src) && /crossOne\(key, st\.t\);/.test(src) && /crossAt\(g\.M\.t\[g\.M\.t\.length - 1\], true\)/.test(app) && /function placeTip\(tip, cx, cy, side, g, rect\)/.test(app) && /addEventListener\('touchend', clear/.test(src) && /class="cp-dots"/.test(src) && /paint-order: stroke/.test(css3) && /\.cp-hl \{ font: 600 calc\(10px \* var\(--k, 1\)\)/.test(css3),
        'hover dots on the trend chart, its strips and Compare: labels beside the dots with a dark halo, spread so they never overlap, scaled with the panel; the chart box shows ft/hr and net cfs, strip boxes only a temperature target; off the charts both rest at the latest reading (dimmer line, current values); the box sits by the pool dot inside the plot');
    }
    check(C._sizeK(480, 250) === 1 && Math.abs(C._sizeK(921, 357) - 357 / 320) < 1e-9 && C._sizeK(2500, 1150) === 1.6,
      'compare fit: text and margins scale with the panel, 1 to 1.6');
    const css2 = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
    check(/body\.cp-kiosk \.site-header, body\.cp-kiosk \.topbar, body\.cp-kiosk \.site-footer, body\.cp-kiosk \.cp-bar \{ display: none; \}/.test(css2) && /body\.cp-fit main \{ max-width: none;/.test(css2) &&
      /\.cp-ax \{ font: calc\(9px \* var\(--k, 1\)\)/.test(css2) && /data-cp-kiosk/.test(src) && /F11 also works/.test(src) && /requestFullscreen/.test(src) && /'fullscreenchange'/.test(src) && !/data-cp-fit/.test(src),
      'compare: charts always fit the window (no toggle); ⛶ kiosk hides the page header, nav and controls and asks for full screen (Esc or ⛶ brings them back); text sizes follow the panel');
  }
  const s1 = C._scale([768.3, 768.5], [819.6], 1), s2 = C._scale([355.2, 355.25], [353.5], 1);
  check(s1.hi - s1.lo < 1.3 && !s1.inRef && s2.inRef && s2.lo < 353.5, 'compare: panel scale as the trend chart — data first (1 ft minimum), the rule curve only within 3× the data span');
  const t0 = Date.parse('2026-12-01T08:00:00Z'), tk3 = C._ticks(t0, t0 + 3 * 864e5), tk1 = C._ticks(t0, t0 + 864e5);
  check(tk3.length === 4 && tk3.every((k) => (k.t - t0) % 864e5 === 0) && tk1.length === 5 && /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(tk1[0].lab) && tk1[1].lab === '6:00',
    'compare: time ticks at Pacific midnights (3 d) or every 6 h (24 h)');
  check(/var ROUTES = \['overview', 'compare',/.test(fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8')) && /<a href="#\/compare" data-route="compare">Compare<\/a>/.test(idx) && /data-view="compare"/.test(idx) &&
    idx.indexOf('js/views/compare.js') > idx.indexOf('js/data.js') && /poolForecast: function \(id, until\)/.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')) &&
    /IntersectionObserver/.test(src) && /hydro:data/.test(src) && /wx: state\.wx/.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')),
    'compare: own route and nav link; panels drawn on screen only, redrawn on the 3-min poll from the shared live data (snapshot, weather), pool forecast from the trend chart');
  // Monitoring view: grid by count, same-span pool scale, release changes, rates that stand out, a header that never wraps.
  check([1, 2, 4, 8].every((n) => C._columns(n) === 2) && [9, 12, 13, 20].every((n) => C._columns(n) === 3), 'compare: 1–8 sites in 2 columns, 9 or more in 3');
  const sp = C._scale([768.3, 768.5], [819.6], 1, 8.6), sp2 = C._scale([1450.0, 1450.2], [1450.1], 1, 8.6);
  check(Math.abs((sp.hi - sp.lo) - 8.6 * 1.16) < 1e-9 && Math.abs((sp.hi + sp.lo) / 2 - 768.4) < 1e-9 && !sp.inRef && Math.abs((sp2.hi - sp2.lo) - (sp.hi - sp.lo)) < 1e-9 && sp2.inRef,
    'compare: "same span" gives every pool panel the same feet (centred on its own data), so equal slopes are equal rates; the target shows only when it falls inside');
  const T0 = Date.parse('2026-12-03T08:00:00Z'), H1 = 3600e3, out = { t: [], v: [] };
  for (let h = 0; h <= 30; h++) { out.t.push(T0 + h * H1); out.v.push(h < 10 ? 1300 : h < 11 ? 1650 : h < 20 ? 2000 : h < 25 ? 2020 : 800); }
  const stp = C._releaseSteps(out, { releaseCfs: 50, releasePct: 0.2, releaseLag: 30 * 60000 });
  check(stp.length === 2 && stp[0].v0 === 1300 && stp[0].v1 === 2000 && stp[0].t === T0 + 11 * H1 && stp[1].v1 === 800,
    'compare: release changes marked by the alert rule (≥ 50 cfs and ≥ 20 %), steps the same way within 2 h merged (1,300 → 2,000), small drifts ignored');
  const pool = { t: [], v: [] }; for (let h = 0; h <= 72; h++) { pool.t.push(T0 + h * H1); pool.v.push(800 + 0.01 * h); }
  check(Math.abs(C._typicalRate(pool) - 0.01) < 1e-9, 'compare: the typical rate over the window (median 6-h slope) is what a current rate is judged against');
  const css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/\.cp-vals \{ display: flex; flex-wrap: nowrap;/.test(css) && /container-type: inline-size/.test(css) && /@container \(max-width: 740px\) \{ \.cv\.r4 \{ display: none; \} \}/.test(css) && /\.cp-grid\.cols-3 \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/.test(css) &&
    /\.cp-name\.s-watch \{ color: var\(--warn\); \}/.test(css) && /\.cp-age\.stale \{ color: var\(--stale\); \}/.test(css) && /data-cp-all="dams"/.test(src) && !/data-cp-scale/.test(src) && !/Same span/.test(src) && /o\.scale = 'fit';/.test(src) && /function update\(\)/.test(src) &&
    /document\.addEventListener\('hydro:data', update\)/.test(src) && /govSeries: function \(id, a, b\)/.test(fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8')),
    'compare: one fixed header row (no wrap; lower-priority cells drop by panel width), name in the board status colour, stale age purple, All dams, pool panels fitted each (no same-span option), governing target, updates in place on the poll');
}

// ---- Smoothed inflow on the board (js/inflowsmooth.js BEST) and the negative-inflow note ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), docs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8'), IS = require('./js/inflowsmooth.js');
  check(JSON.stringify(Object.keys(IS.BEST).sort()) === '["BCL","DOR"]' && /sm = smoothInflow\(p, d\), inn = sm \|\| inn0;/.test(app) && /S\.best\(p\.code, \{ inflow: d\.inflow, out: outOf\(d\), elev: poolOf\(d\) \}, rt, now - 6 \* HOUR, now\)/.test(app) &&
    /note: 'smoothed \(' \+ m\.hours \+ '-h ' \+ \(m\.method === 'median' \? 'median' : 'mass balance'\) \+ '\)'/.test(app) && /netCell\(inn, out, sm && sm\.note, p\.code, oi \|\| oo\)/.test(app) && /if \(H\.inflowSmooth && H\.inflowSmooth\.BEST\[code\]\) renderList\(\);/.test(app) &&
    /Negative summer inflow at Fern Ridge and Cottage Grove is real, not an error: lake evaporation and withdrawals then exceed what flows in\./.test(docs),
    'inflow: the board\'s inflow and net at Big Cliff (12-h median) and Dorena (6-h mass balance) use the smoothed series, tooltip "smoothed (…)" with the latest reading; Docs explains negative summer inflow at Fern Ridge / Cottage Grove');
}

// ---- Tools page organization: two-line picker, one pool field, sections by objective, two columns ----
{
  const ts = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/<span class="tl-pgw"><span class="tl-grp">' \+ esc\(PICK_SHORT\[r\[0\]\] \|\| r\[0\]\) \+ '<\/span><span class="tl-pg">'/.test(ts) && /<span class="tl-grp">Gauges<\/span><span class="tl-pg">' \+ gauges/.test(ts) && !/tl-vh|tl-riv/.test(ts) &&
    /\.tl-pg \.tl-s\[aria-pressed="true"\] \{ color: #0b0d0f; background: var\(--cyan\); \}/.test(css),
    'tools org: the site picker in pill groups like the header basin switch (dams by river with small labels, then gauges), the selected one lit');
  check(/function poolNow\(\) \{ if \(st\.pool != null/.test(ts) && /data-tl-pool inputmode="decimal"/.test(ts) && !/inp\('gE'|inp\('spE'|'Pool \(ft\)'/.test(ts) &&
    /x = rev \? num\('stE'\) : poolNow\(\)/.test(ts) && /var d = e\.data, x = poolNow\(\);/.test(ts) && /E = poolNow\(\)/.test(ts) && /data-tl-pool-live/.test(ts),
    'tools org: one pool field in the now line (live by default, typed value shown amber with "live …" to go back) feeds pool ↔ storage, the gates and the free spillway; the cards have no pool inputs');
  check(/concat\(free \? \[\['spillFree', 'Spillway \(free\)'\]\] : \[\]\)/.test(ts) && /if \(freeOn\(\) \|\| \(!gateDef\(\) && C\.spill\.def\(\)\)\) return C\.spill\.calc\(\);/.test(ts) && /var DAM_CARDS = \['gate', 'gauge', 'stor'\];/.test(ts),
    'tools org: the free spillway is the gate card\'s last tab ("Spillway (free)"), not a card of its own');
  check(/grp\('Storage', cardOf\('stor'\) \+ '<div data-calc-slot="whatif"><\/div><div data-calc-slot="plan"><\/div><div data-calc-slot="vol"><\/div>'\)/.test(ts) &&
    /grp\('Releases · gates', cardOf\('gate'\)\) \+ grp\('Downstream', cardOf\('gauge'\) \+ ttHTML\(\)\)/.test(ts) && !/secHTML|SEC_KEY/.test(ts) && /var FOLD_KEY = 'wvhd:tools-open';/.test(ts) &&
    /foldSet\(c, !!m\[id\], false\);/.test(ts) && /c\.classList\.toggle\('folded', !open\);/.test(ts) && /\.tl-card\.folded > :not\(\.tl-h\) \{ display: none !important; \}/.test(css) && /function paintKey\(k\)/.test(ts) &&
    /return sumCard\(p\.name, cell\('Pool', poolField\(v\)/.test(ts) && /\.tl-sum \{ display: flex;/.test(css),
    'tools org: one summary card (name, pool box, vs rule, in, out, net, time); the cards in three groups, Storage (pool ↔ storage, level at a time, target by a time, volume · flow · time) | Releases · gates (gate opening ↔ flow) · Downstream (gauge, travel times); each card folded to its header line with its key result until opened, remembered per browser');
  check(/@media \(min-width: 1100px\) \{ \.tl-cols \{ grid-template-columns: minmax\(0, 1\.15fr\) minmax\(0, 1fr\); \}/.test(css) && /\.tl-sec\[data-tl-sec="pool"\] \{ order: 2; \}/.test(css) &&
    /' · ratings saved ' \+ fMD\.format/.test(ts) && /tag\.textContent = r\.tag \|\| '';/.test(ts),
    'tools org: two columns from 1,100 px (one column below, Pool right after Release); the saved-rating date once in the now line, not on every card');
}

// ---- Tools page (#/tools, js/views/tools.js; #/tables and #/calc land on it) ----
{
  const vm = require('vm'), D0 = require('./js/data.js'), tsrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8');
  const sb = { projects: D0.projects, stations: D0.stations, ratings: require('./js/ratings.js'), ramps: require('./js/ramps.js'), views: {} };
  vm.runInNewContext(tsrc, { self: { HYDRO: sb }, Intl, Date, Math, location: { hash: '' } });
  const T = sb.views.tools, picked = [];
  T._PICK.forEach((v) => v[1].forEach((r) => picked.push(...r[1])));
  const gauges = []; T._PICK.forEach((v) => v[1].forEach((r) => gauges.push(...r[2])));
  check(picked.slice().sort().join() === D0.projects.map((p) => p.code).sort().join() && gauges.slice().sort().join() === D0.stations.map((x) => x.short).sort().join() &&
    T._PICK.map((v) => v[0]).join() === 'Willamette,Santiam' && T._PICK[0][1][0][0] === 'Middle Fork' && T._PICK[0][1][0][1].join() === 'HCR,LOP,DEX,FAL' && T._PICK[1][1][0][1].join() === 'DET,BCL',
    'tools: site picker by valley and river (Middle Fork HCR LOP DEX FAL …; Santiam North DET BCL, South GPR FOS), every dam and river gauge once');
  const gs = (k) => { T._st.sel = k; T._st.gsite = null; return T._gaugeSite(); };
  check(gs('DEX') === '14150000' && gs('LOP') === '14150000' && gs('BLU') === '14162200' && gs('DET') === '14181500' && gs('GPR') === '14187200' && gs('FRN') === null && gs('JASPER') === '14152000',
    'tools: the gauge card follows the site: the gauge below the dam (for a peaking dam, below its re-regulating dam), or the river gauge picked');
  const rsrc = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  check(/var ALIAS = \{ tables: 'tools', calc: 'tools' \}/.test(rsrc) && /'tools'/.test(rsrc) && !/'tables', 'calc'/.test(rsrc) && /<a href="#\/tools" data-route="tools">Tools<\/a>/.test(idx) && !/data-route="tables"|data-route="calc"/.test(idx) &&
    !fs.existsSync(path.join(__dirname, 'js', 'views', 'tables.js')) && idx.indexOf('js/views/calc.js') < idx.indexOf('js/views/tools.js'),
    'tools: one Tools page replaces Tables and Calculator (old routes redirect; nav link Tools); the planner cards come from js/views/calc.js');
  check(['stor', 'gate', 'spill', 'gauge'].every((k) => T._C[k] && T._C[k].title) && T._C.stor.title === 'Pool ↔ storage' && T._C.gate.title === 'Gate opening ↔ flow' && T._C.spill.title === 'Spillway free flow' && T._C.gauge.title === 'Gauge stage ↔ flow' &&
    /Show ' \+ k/.test(tsrc) && /function savedTag\(entries\)/.test(tsrc) && /'saved ' \+ fMD\.format/.test(tsrc) && /H\.cite\.info\(info, /.test(tsrc) && !/<p class="hint"/.test(tsrc),
    'tools: rating cards (pool ↔ storage + area, gate opening ↔ flow, spillway free flow, gauge stage ↔ flow): one answer, Show graph / Show table collapsed, source in an "i" popover, "saved Dec 4" tag offline, no description text');
}

// ---- Max up / Max down (js/gate-context.js maxStep) ----
{
  const G = require('./js/gate-context.js'), RM = require('./js/ramps.js');
  const stg = RM.stage({ xs: [4, 5, 6, 7], ys: [500, 1500, 3000, 5000] }, 0), night = Date.UTC(2026, 11, 5, 8), day = Date.UTC(2026, 6, 5, 20);
  // 0.1 ft/hr at night at 2,000 cfs on the 1,500 cfs/ft segment: the flow that moves the stage by exactly 0.1 ft is 150 cfs.
  const dn = G.maxStep('DEX', 2000, 'down', night, stg, { qMin: 1440 }), dd = G.maxStep('DEX', 2000, 'down', day, stg, { qMin: 500 });
  check(Math.abs(dn.q1 - 1850) < 1e-6 && dn.bind === 'hour' && Math.abs(stg.stage(2000) - stg.stage(dn.q1) - 0.1) < 1e-9 && dn.next && dn.next.day && dn.next.limit.value === 0.2 &&
    Math.abs(dd.q1 - 1700) < 1e-6 && dd.bind === 'hour' && dd.next && !dd.next.day,
    'max step: the hourly gage-height limit becomes the flow that moves the gauge by exactly that much at the current stage (night 0.1 ft = 150 cfs, day 0.2 ft = 300 cfs at DEXO), with the next day / night rate');
  const mn = G.maxStep('DEX', 1500, 'down', night, stg, { qMin: 1440 }), fu = G.maxStep('DEX', 2000, 'up', night, stg, { qFull: 2100 }), lop = G.maxStep('LOP', 3000, 'down', night, null, { qMin: 1350 });
  const cot = G.maxStep('COT', 300, 'up', night, null, { qFull: 900 }), blu = G.maxStep('BLU', 300, 'down', night, null, { qMin: 50 }), atMin = G.maxStep('DEX', 1440, 'down', night, stg, { qMin: 1440 });
  check(mn.q1 === 1440 && mn.bind === 'min' && fu.q1 === 2100 && fu.bind === 'full' && lop.into === 'DEX' && lop.q1 === 1350 && lop.bind === 'min' && cot.none && cot.q1 === 900 && cot.bind === 'full' &&
    blu.q1 === 200 && blu.bind === 'hour' && blu.limit.unit === 'cfs' && atMin.q1 === 1440 && atMin.dq === 0,
    'max step: the binding limit wins (hourly ramp, minimum flow, full open); peaking dams are capped only by the minimum / full open (re-regulated below); no published up limit → full open');
  const tsrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8');
  check(/data-tl-gmatch="max-up"/.test(tsrc) && /data-tl-gmatch="max-down"/.test(tsrc) && /'No ramp limit here \(re-regulated by '/.test(tsrc) && /'limited by full open'/.test(tsrc) && /' rate ' \+ G\.rateText\(m\.next\.limit\) \+ ' from '/.test(tsrc),
    'max step: Max up / Max down buttons on the gate card; the line names the binding limit with its source link and the next day / night change');
}

// ---- Citations as links, "i" popovers (js/cite.js) ----
{
  const CI = require('./js/cite.js');
  const l1 = CI.link('BiOp 2024 Table 2.3-5', 'https://example.gov/biop.pdf'), l2 = CI.link('WFOP <x>', 'javascript:alert(1)'), l3 = CI.of({ cite: 'WFOP 2025 MCK-3', url: 'https://x.gov/wfop' }), l4 = CI.of({ src: 'SEIS' });
  check(/^<a class="cite" href="https:\/\/example\.gov\/biop\.pdf" target="_blank" rel="noopener">BiOp 2024 Table 2\.3-5 ↗<\/a>$/.test(l1) && l2 === 'WFOP &lt;x&gt;' && /target="_blank" rel="noopener">WFOP 2025 MCK-3 ↗<\/a>/.test(l3) && l4 === 'SEIS' &&
    CI.urlOf({ srcUrl: 'https://a' }) === 'https://a' && CI.urlOf({ source: { url: 'https://b' } }) === 'https://b',
    'citations: a source with an https url becomes <a target=_blank rel=noopener> with ↗; other schemes and records without a url stay plain text');
  const pop = CI.info('Ramp: ' + l3, 'About');
  check(/<button type="button" class="tl-i" data-pop="pop\d+" aria-expanded="false" aria-controls="pop\d+" aria-label="About">i<\/button><span class="pop" id="pop\d+" role="note" hidden>Ramp: <a class="cite"/.test(pop),
    'citations: "i" is a click / tap popover (button + note) that can hold links, not a title tooltip');
  const tools = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8'), calcS = fs.readFileSync(path.join(__dirname, 'js', 'views', 'calc.js'), 'utf8'), gc = fs.readFileSync(path.join(__dirname, 'js', 'gate-context.js'), 'utf8');
  check(!/class="tl-i" tabindex="0" title=/.test(tools + calcS) && /rampCite\(L, L\.srcLinks\)/.test(tools) && /H\.cite\.of\(c\.min, ml\.label\)/.test(tools) && /function minCite\(t\)/.test(calcS) &&
    /H\.cite\.links\(H\.ramps\.LINKS\[/.test(tools + calcS) && /function citesFor\(code\)/.test(calcS) && /H\.cite\.of\(m, ml\.label\)/.test(calcS) && fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').indexOf('js/cite.js') > 0,
    'citations: Tools and planner cards cite ramp limits and minimum flows as links (inline and in the "i" popover) from the sources\' srcLinks');
  // srcLinks [{ text, url }] (js/minflows.js, js/ramps.js, js/wateryear.js, js/temptargets.js) rendered as "·"-separated links.
  const GCt = require('./js/gate-context.js'), RMt = require('./js/ramps.js'), MFt = require('./js/minflows.js');
  const two = CI.of({ src: 'x', srcLinks: [{ text: 'A', url: 'https://a.gov/x.pdf#page=9' }, { text: 'B', url: 'https://b.gov/' }] }), one = CI.of({ src: 'x', srcLinks: [] }, 'lbl');
  const cBlu = GCt.context('BLU', 300, 200, Date.UTC(2026, 6, 1, 20), null), mBlu = GCt.maxStep('BLU', 300, 'down', Date.UTC(2026, 6, 1, 20), null, { qMin: 50 }), mn = MFt.projectMin('DEX', Date.UTC(2026, 10, 20));
  check(two === '<a class="cite" href="https://a.gov/x.pdf#page=9" target="_blank" rel="noopener">A ↗</a> · <a class="cite" href="https://b.gov/" target="_blank" rel="noopener">B ↗</a>' && one === 'lbl' && CI.links(null) === '' &&
    CI.urlOf({ srcLinks: [{ text: 'A', url: 'https://a.gov/' }] }) === 'https://a.gov/' &&
    cBlu.limit.srcLinks === RMt.LINKS.BLU && /MCK-3/.test(cBlu.limit.srcLinks[0].text) && /#page=\d+$/.test(cBlu.limit.srcLinks[0].url) && mBlu.srcLinks === RMt.LINKS.BLU &&
    mn && mn.wfop && mn.cfs === 1200 && /^<a class="cite" href="https:\/\/public\.crohms\.org\/[^"]*\/2026\/final\/2026%20WFOP%20Chapter%205%20MF%20Willamette\.pdf#page=13" target="_blank" rel="noopener">WFOP 2026 Table MFW-4 ↗<\/a>$/.test(CI.of(mn)),
    'citations: srcLinks render as "·"-separated links (each https, new tab); the gate context and max step carry the ramp rule\'s and the minimum\'s source links');
  const schS = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8'), appS = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), laS = fs.readFileSync(path.join(__dirname, 'js', 'layers.js'), 'utf8');
  check(/srcA\(M\.SRC_TRIB, ML\.trib\)/.test(schS) && /srcA\(M\.SRC_MAIN, ML\.main\)/.test(schS) && /srcA\(M\.SRC_NAV, ML\.nav\)/.test(schS) && /srcA\('SEIS App\. A Table 2-12', WL\)/.test(schS) && /minLinks\(p\.floorSrc\)/.test(schS) &&
    /srcLinks: links/.test(laS) && /H\.cite\.links\(M\.tLinks\)/.test(appS) && /<i class="st-tgt"><\/i>target' \+ \(tb\.metric/.test(appS) && /H\.cite\.links\(tb\.srcLinks\)/.test(appS),
    'citations: Schedule methods, row minimums and the water-supply designation link their documents; the trend legend and the water-temperature strip key link the temperature-target source');
  const ml = CI.minLabel({ src: 'NMFS 2024 WVS Biological Opinion, Table 2.3-5 (row from Nov 15, pool ≥ 90% of rule curve)' }), mo = CI.minLabel({ src: 'Project operating minimum 1350 cfs (NMFS notes)' });
  check(ml.label === '2024 BiOp Table 2.3-5' && ml.period === 'from Nov 15' && mo.label === 'Project operating minimum 1350 cfs' && mo.period === '',
    'citations: the amber below-minimum line names its source and period, e.g. "Below BiOp minimum 1,440 cfs (from Nov 15) · 2024 BiOp Table 2.3-5 ↗"; the ramp line ends with its WFOP / SEIS table');
}

// ---- Rule changes: "2026" tag, docs table, Tools notice (js/cite.js changeTag, js/views/docs.js, js/views/tools.js) ----
{
  const CI = require('./js/cite.js'), RA = require('./js/ramps.js'), CH = RA.CHANGES;
  const hcr = CI.changeTag(CH, 'HCR'), dex = CI.changeTag(CH, 'DEX'), blu = CI.changeTag(CH, 'BLU');
  const pop = (hcr.match(/<span class="pop"[^>]*>([\s\S]*)<\/span><\/span>$/) || [])[1] || '';
  check(Array.isArray(CH) && CH.length >= 5 && CH.every((c) => c.code && c.table && c.item && c.from != null && c.to != null && /^\d{4}-\d\d-\d\d$/.test(c.eff) && /^https:\/\//.test(c.url) && typeof c.affects === 'boolean'),
    'rule changes: js/ramps.js CHANGES rows carry code, table, item, from, to, effective date, https url and affects');
  check(/^<span class="pop-wrap rc-wrap"><button type="button" class="rc-tag" data-pop="pop\d+"[^>]*aria-label="What changed in 2026">2026<\/button><span class="pop" id="pop\d+" role="note" hidden>/.test(hcr) &&
    /^<b>Changed 23 Feb 2026<\/b> \(2026 WFOP\)<br>Up-ramp, high flow/.test(pop) && / → <b>300 \/ 500 \/ 800 cfs\/hr/.test(pop) && pop.indexOf('Not used here:') > pop.indexOf('Up-ramp, low flow') &&
    /<a class="cite" href="https:\/\/public\.crohms\.org\/[^"]*2026[^"]*#page=11" target="_blank" rel="noopener">WFOP 2026 Table MFW-2 ↗<\/a>/.test(pop) && (pop.match(/WFOP 2026 Table MFW-2 ↗/g) || []).length === 1 &&
    /<a href="#\/docs\/changes">All rule changes<\/a>$/.test(pop) && /class="rc-tag"/.test(dex) && /Minimum flow \(the site now follows the WFOP\)/.test(dex) && blu === '' &&
    /class="rc-tag rc-info"/.test(CI.changeTag([{ code: 'X', table: 'T-1', item: 'i', from: 'a', to: 'b', eff: '2026-02-23', url: 'https://x.gov/t', affects: false }], 'X')) && CI.dateText('2026-02-23') === '23 Feb 2026' &&
    CI.linksTagged([{ text: 'WFOP 2026 Table MFW-2', url: 'https://a.gov/w' }, { text: 'SEIS', url: 'https://b.gov/s' }], '<T>') === '<a class="cite" href="https://a.gov/w" target="_blank" rel="noopener">WFOP 2026 Table MFW-2 ↗</a><T> · <a class="cite" href="https://b.gov/s" target="_blank" rel="noopener">SEIS ↗</a>' &&
    CI.changesOf(CH, 'CGR').length >= 2 && CI.changesOf(CH, 'HCR')[0].affects && !CI.changesOf(CH, 'HCR').slice(-1)[0].affects,
    'rule changes: a "2026" tag where a project\'s rules changed (grey where none of it is used here); hover / tap shows "Changed 23 Feb 2026", each change from → to (used here first), one link per table and "All rule changes"; none where nothing changed');
  const tsrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8'), ssrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'schedule.js'), 'utf8'), dsrc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/H\.cite\.changeTag\(H\.ramps\.CHANGES, st\.sel\)/.test(tsrc) && /H\.cite\.linksTagged\(links, tag\)/.test(tsrc) && /C\.linksTagged\(links, tag\)/.test(ssrc) && /function rampCite\(r, links\)/.test(tsrc) && /cite = rampCite\(r, m\.srcLinks\)/.test(tsrc) && /rampCite\(L, L\.srcLinks\)/.test(tsrc) &&
    /kv\('Ramp', esc\(p\.ramp\.text\) \+ ruleCite\(p\.code, p\.ramp\.srcLinks\)\)/.test(ssrc) && /kv\('Maximum', fmt\(p\.cap\.cfs\)/.test(ssrc) && /C\.changeTag\(R\.CHANGES, code\)/.test(ssrc) &&
    /@media \(hover: hover\) \{ \.rc-wrap:hover > \.pop\[hidden\] \{ display: block; \} \}/.test(css),
    'rule changes: the tag sits beside the cited table on the Tools ramp line and Max line, and on the Schedule row\'s Ramp and Maximum lines; hover opens it on a pointer, tap elsewhere');
  // Docs "Rule changes" table, rendered with a minimal DOM.
  const body = { innerHTML: '' }, el = { querySelector: () => body }, prevSelf = global.self, prevDoc = global.document;
  global.document = { addEventListener: () => {}, getElementById: () => null };
  global.self = { HYDRO: { views: {}, ramps: RA, cite: CI, projects: [{ code: 'HCR', name: 'Hills Creek' }, { code: 'CGR', name: 'Cougar' }] } };
  delete require.cache[require.resolve('./js/views/docs.js')];
  require('./js/views/docs.js');
  global.self.HYDRO.views.docs.render(el);
  const tb = (body.innerHTML.match(/<section class="panel doc-sec" id="docs-changes">([\s\S]*?)<\/section>/) || [])[1] || '';
  const rows = tb.match(/<tr( class="rc-used")?><td>/g) || [], used = rows.filter((r) => /rc-used/.test(r)).length;
  check(/<h2>Rule changes<\/h2>/.test(tb) && rows.length === CH.length && used === CH.filter((c) => c.affects).length && rows.slice(0, used).every((r) => /rc-used/.test(r)) &&
    /<td>Hills Creek<\/td><td class="mono">MFW-2<\/td>/.test(tb) && /<td class="mono">23 Feb 2026<\/td>/.test(tb) && /WFOP 2026 MFW-2 ↗<\/a>/.test(tb) && /docs-changes[\s\S]*docs-sources/.test(body.innerHTML) &&
    /\^#\\\/docs\\\/\(\[a-z-\]\+\)\//.test(dsrc),
    'rule changes: Docs has one "Rule changes" table (project, table, change, from → to, effective date, source link), the changes used here first; #/docs/changes scrolls to it');
  global.self = prevSelf; global.document = prevDoc;
  check(/var NOTICE_KEY = 'wvhd:notice:wfop2026'/.test(tsrc) && />Ramp tables updated to the ' \+ esc\(yr\) \+ ' WFOP \(from '/.test(tsrc) && /<a href="#\/docs\/changes">what changed<\/a>/.test(tsrc) &&
    /localStorage\.setItem\(NOTICE_KEY/.test(tsrc) && /innerHTML = noticeHTML\(\) \+ pickerHTML\(\)/.test(tsrc),
    'rule changes: a one-time notice above Tools ("Ramp tables updated to the 2026 WFOP · what changed"), dismissed per browser');
}

// ---- Gate calculator (js/ratings.js gateCalc; Tools page card, js/views/tools.js) ----
{
  const R = require('./js/ratings.js'), src = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8');
  const rt = { kind: '2d', others: [1, 2, 4], curves: [{ xs: [100, 110], ys: [100, 200] }, { xs: [100, 110], ys: [200, 400] }, { xs: [100, 110], ys: [300, 700] }] };
  const c = R.openingCurve(rt, 105), op = R.gateOpening(rt, 300, 105), back = R.gateFlow(rt, op.opening, 105), mid = R.gateOpening(rt, 225, 105);
  check(JSON.stringify(c) === JSON.stringify({ o: [0, 1, 2, 4], q: [0, 150, 300, 500] }) && op.opening === 2 && back.q === 300 && Math.abs(mid.opening - 1.5) < 1e-9 && R.gateFlow(rt, 0.5, 105).q === 75 && R.openingCurve(rt, 120) === null,
    'gate calc: flow vs opening at a fixed elevation (closed = 0), its inverse (opening for a flow) and back again');
  const two = R.gateCalc(rt, 105, 2, 'flow', 600), tot = R.gateCalc(rt, 105, 2, 'flow', 300, true), over = R.gateCalc(rt, 105, 2, 'flow', 2000), fwd = R.gateCalc(rt, 105, 3, 'open', 4);
  check(two.opening === 2 && two.perGate === 300 && two.qMaxAll === 1000 && tot.opening === 2 && tot.qMaxAll === 500 && over.out === 'above' && over.opening === null && over.qMaxAll === 1000 && fwd.flow === 1500,
    'gate calc: n gates at equal openings share the flow (2 gates × 300 cfs at 2 ft); a total rating ignores the count; above full open reports the max for n gates');
  check(R.gateInfo('ro', 'LOP').n === 4 && R.gateInfo('spillwayGated', 'LOP').n === 5 && R.gateInfo('sluice', 'FRN').n === 1 && R.gateInfo('ro', 'FRN').n === 4 && R.gateInfo('spillwayGated', 'FRN').n === null &&
    R.gateInfo('ro2', 'CGR').total === true && R.gateInfo('ro1', 'CGR').total === false && R.gateInfo('ro', 'DOR').n === 5 && R.gateInfo('spillwayGated', 'DEX').n === 7,
    'gate calc: gates per structure from the CWMS per-gate locations (LOP 4 ROs / 5 spillbays, FRN 4 ROs + 1 sluice, DOR 5, DEX 7; FRN spillway unknown); CGR 2-gate rating covers both');
  check(/C\.gate = \{/.test(src) && /' at <b>' \+ fmt\(rq\.opening, 2\) \+ ' ft<\/b>'/.test(src) && /fully open<\/span>/.test(src) && /per gate, equal openings/.test(src) && /covering all gates/.test(src) &&
    /'opening per gate \(ft\)'/.test(src) && /data-tl-csv/.test(src) && !/gc-old/.test(src),
    'gate calc: answer-first card, small chart of flow vs opening per gate count and a short table with its CSV behind toggles; the flow-vs-elevation view is gone');
  {
    const G = require('./js/gate-context.js'), RM = require('./js/ramps.js');
    const stg = RM.stage({ xs: [4, 5, 6, 7], ys: [500, 1500, 3000, 5000] }, 0), night = Date.UTC(2026, 11, 5, 8);
    const c = G.context('DEX', 2000, 1500, night, stg);
    check(Math.abs(c.gage.h0 - (5 + 500 / 1500)) < 1e-9 && Math.abs(c.gage.h1 - 5) < 1e-9 && Math.abs(c.gage.dh + 1 / 3) < 1e-9 && c.gage.name === 'DEXO' && c.dq === -500 && c.dir === 'down',
      'gate context: a release change is converted to gage height through the USGS rating below the dam (Dexter 2,000 → 1,500 cfs: 5.33 → 5.00 ft)');
    // Night 0.1 ft/hr at 2,000 cfs on a 1,500 cfs/ft segment = 150 cfs/hr: 1,850, 1,700, 1,550, then 50 of the next hour's 150 (≈ 0.33 h).
    check(c.limit.nowCfs === 150 && c.limit.over && c.limit.dailyText === '≤ 0.5 ft/24 h' && Math.abs(c.time.hours - (3 + 50 / 150)) < 0.11 && c.time.steps === 4 &&
      G.durText(3.43) === '3 h 26 m' && G.durText(0.5) === '30 m' && G.rateText(c.limit.now) === '0.1 ft/hr' && G.rateText(c.limit.day) === '0.2 ft/hr',
      'gate context: ramp limit for the direction (night 0.1 / day 0.2 ft/hr at DEXO), daily limit, time at the limit (≈ 3 h 26 m in 4 hourly steps); one step over the limit is flagged');
    const lop = G.context('LOP', 2000, 1500, night, null), blu = G.context('BLU', 300, 40, night, null), frn = G.context('FRN', 200, 100, night, null);
    check(lop.into === 'DEX' && !lop.limit && blu.min && blu.min.below && blu.min.cfs === 50 && frn.gage === null && G.context('COT', 100, 300, night, null).limit.none,
      'gate context: peaking dams release into the re-regulating pool (no limit at the dam); below the BiOp minimum is flagged; no gage rating (Fern Ridge); no published up limit (Cottage Grove)');
    check(/data-tl-gmatch="in"/.test(src) && /data-tl-gmatch="out"/.test(src) && /no live data/.test(src) && /'Inflow, 6-h average, cfs'/.test(src) && /Assumes all flow through this outlet: powerhouse flow is not published/.test(src) &&
      /'Match inflow ' \+ fmt\(q\) \+ ' cfs'/.test(src) && fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').indexOf('js/gate-context.js') > fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').indexOf('js/ramps.js'),
      'gate calc: now line (as the board; "no live data" offline), Match inflow / Use current out at the current pool; the outlet-only caveat (no published powerhouse flow) in the card\'s "i" tooltip');
  }
}

// ---- Basin switch (js/basin-pick.js, js/basin-ui.js): Willamette default, ?basin= remembered, pages per basin ----
{
  const BP = require('./js/basin-pick.js'), BU = require('./js/basin-ui.js');
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), rt = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8');
  const mem = (v) => ({ v: v, getItem() { return this.v; }, setItem(k, x) { this.v = x; } });
  const st = mem(null), loc = { pathname: '/willamette-hydro/', search: '?x=1&basin=willamette', hash: '#/compare?a=LOP', href: '' };
  BP.go('rogue', loc, st);
  check(BP.pick('', null) === 'willamette' && BP.pick('?basin=rogue', null) === 'rogue' && BP.pick('?basin=nile', mem('rogue')) === 'rogue' && BP.pick('', mem('rogue')) === 'rogue' && BP.pick('', mem('xyz')) === 'willamette' &&
    BP.href('rogue', loc) === '/willamette-hydro/?x=1&basin=rogue#/compare?a=LOP' && st.v === 'rogue' && loc.href === '/willamette-hydro/?x=1&basin=rogue#/compare?a=LOP' &&
    BU.id() === 'willamette' && BU.has('schedule') && BU.has('fish') && BU.routeOn('schedule') &&
    idx.indexOf('js/basin-pick.js') > 0 && idx.indexOf('js/basin-pick.js') < idx.indexOf('js/data.js') && idx.indexOf('js/basin-ui.js') > idx.indexOf('js/data.js') && idx.indexOf('js/basin-ui.js') < idx.indexOf('js/router.js') &&
    /<nav class="basin-sw" aria-label="Basin"><a href="\?basin=willamette" data-basin="willamette">Willamette<\/a><a href="\?basin=rogue" data-basin="rogue">Rogue<\/a><\/nav>/.test(idx) &&
    /\(!H\.basinRouteOn \|\| H\.basinRouteOn\(m\[1\]\)\)/.test(rt),
    'basin switch: Willamette by default; ?basin= wins and is remembered (localStorage), unknown ids ignored; the link keeps the page, its hash and other parameters; Willamette has every page; Schedule / Scorecard / Fish need the basin to have them (else Overview)');
}

// ---- Rogue on the basin switch: feature defaults, river lines cut at the dams and gauges, per-basin files ----
{
  const BU = require('./js/basin-ui.js'), RG = require('./js/basins/rogue.js');
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), wx = fs.readFileSync(path.join(__dirname, 'js', 'weather.js'), 'utf8'), bu = fs.readFileSync(path.join(__dirname, 'js', 'basin-ui.js'), 'utf8');
  const d = BU.defaults(RG);
  const src = app.slice(app.indexOf('  function geoNodeLL(e)'), app.indexOf('  // Rain for another basin'));
  const all = RG.projects.concat(RG.stations).map((e) => Object.assign({}, e, { kind: e.code ? 'reservoir' : 'river' }));
  // plain lines (one per river, as a basin might ship them) built from data's reaches, cut again by the browser
  const reaches = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'rogue', 'geo', 'rivers.json'), 'utf8')).features, plain = { features: [] };
  ['rogue', 'applegate', 'elk'].forEach((rv) => { const cs = []; reaches.filter((f) => f.properties.river === rv).forEach((f) => f.geometry.coordinates.forEach((c) => { const l = cs[cs.length - 1]; if (!l || l[0] !== c[0] || l[1] !== c[1]) cs.push(c); })); plain.features.push({ properties: { river: rv, name: rv === 'elk' ? 'Elk Creek' : rv.charAt(0).toUpperCase() + rv.slice(1) }, geometry: { type: 'LineString', coordinates: cs } }); });
  const split = new Function('all', 'GEO_LL', 'raw', 'function geoKey(e) { return e.kind === "reservoir" ? e.code : e.site; }\n' + src + '\nreturn geoSplitBasin(raw);');
  const r = split(all, {}, plain), F = r.rivers.features, hw = r.hw.features, rogue = F.filter((f) => f.properties.river === 'rogue');
  const ord = (rv) => reaches.filter((f) => f.properties.river === rv && /^(LOS|APP|\d{8})$/.test(f.properties.from)).map((f) => f.properties.from);
  check(!d.schedule && !d.fish && !d.tdg && !d.bpa && !d.biop && !d.snotel && !d.nwsAlerts && !d.outages && d.levels && d.controlPoints && d.wetdry && !d.ramps &&
    r.placed === 12 && hw.length === 2 && hw.map((f) => f.properties.inflowOf).join() === 'LOS,APP' &&
    rogue.map((f) => f.properties.from).join() === ord('rogue').join() && F.filter((f) => f.properties.river === 'applegate').map((f) => f.properties.from).join() === ord('applegate').join() &&
    rogue.every((f, i) => i === 0 || f.geometry.coordinates[0].join() === rogue[i - 1].geometry.coordinates.slice(-1)[0].join()) && rogue[rogue.length - 1].properties.to === 'c:rogue' &&
    RG.projects.concat(RG.stations).every((e) => e.ll && e.ll.length === 2) && reaches.some((f) => f.properties.from === 'hw:rogue' && f.properties.inflowOf === 'LOS') &&
    /var hwIn = r\[0\]\.features\.filter/.test(app) && /!GEO_RNAME\.length && r\[0\]\.labels && r\[0\]\.labels\.length\) GEO_RNAME = r\[0\]\.labels\.map/.test(app) && /fill-rule="evenodd"/.test(app) &&
    /geo\.raw = r\[0\]/.test(app) && /var GD = H\.basinDir\(\) \+ 'geo\/'/.test(app) && /H\.liveModels = function \(\)/.test(app) && /D \+ 'weather\/' \+ name/.test(wx) &&
    /reobj\(H\.nwps\.LIDS, L\)/.test(bu) && /refill\(H\.projects, c\.projects\)/.test(bu),
    'Rogue: no schedule / fish / TDG / BPA / BiOp / SNOTEL / NWS-alert / outage parts, its own levels, forecasts and wet/dry year; the map reads its reach file (headwater stems by dam inflow or their gauge, river names from its labels, drainages even-odd); plain river lines (another basin) are cut where the dams and gauges snap on into the same reaches (above a dam its inflow, then node → node, the last reach into the next river; the cuts join); files from the basin directory; rain from the page\'s own weather fetch; NWS gauge ids swapped in');
}

// ---- Geographic map: reservoirs as water (lakes.json per basin), tint by % of conservation storage, hover ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const fill = new Function(app.slice(app.indexOf('  var GEO_LAKE = '), app.indexOf('  function geoLakeNow(p)')) + '\nreturn geoLakeFill;')();
  check(fill(null) === '#2a4559' && fill(0) === '#1d3c55' && fill(24) === '#1d3c55' && fill(50) === '#2470a0' && fill(99) === '#2f8fc6' && fill(100) === '#4fb6ea' &&
    /get\(GD \+ 'lakes\.json'\)\]\)\.then/.test(app) && /geo\.lakes = r\[9\]/.test(app) && /s \+= rhit \+ geoLakes\(P, f1, tips\) \+ alabs;/.test(app) &&
    /data-gm-tip="' \+ k \+ '" data-gm-hot="' \+ k \+ '" style="fill:' \+ col \+ ';stroke:' \+ col/.test(app) && /'<path class="gm-lake-halo lk-' \+ st\.level/.test(app) &&
    /% of conservation storage/.test(app) && /Below the conservation pool/.test(app) && /<tspan class="gm-lakep" dx="2\.5">/.test(app) && /e\.code\.length \* 5\.9 \+ \(geoLakePct\(e\) != null \? 20 : 0\)/.test(app) &&
    /\.gm-lake-halo\.lk-watch \{ stroke: #ffb000/.test(css) && /lakes, % of conservation storage/.test(app),
    'geographic map: each reservoir as water from its basin\'s lakes.json, drawn fat over the drainage shading, deeper blue the fuller its conservation pool, a halo in the dam\'s status colour (amber off its target); % full beside the dam\'s code; hover: pool, governing target and difference, % of conservation storage (or below the pool); a key entry');
}

// ---- Forecast vs reality (#/forecasts, js/views/forecasts.js): logged forecast runs against what happened, decisions ----
{
  const F = require('./js/views/forecasts.js'), H0 = 3600e3, B0 = 6 * H0, D0 = 24 * H0;
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), rt = fs.readFileSync(path.join(__dirname, 'js', 'router.js'), 'utf8'), vw = fs.readFileSync(path.join(__dirname, 'js', 'views', 'forecasts.js'), 'utf8');
  const t0 = Date.UTC(2026, 11, 20);
  // archive blocks for the first day, the live hourly series after them
  const arch = { start: t0 - B0, v: [9, 0.1, 0.2, 0.3, 0.4, null, null] }, live = { t: [], p: [] };
  for (let i = 1; i <= 48; i++) { live.t.push(t0 + 24 * H0 + i * H0); live.p.push(0.01); }
  const oc = F.obsCum(arch, live, t0, t0 + 2 * D0 + H0);
  const run = { start: t0 + D0, med: [0.5, 0.5, 0.5, 0.5, 0.2] }, rc = F.runCum(run, F.cumAt(oc, t0 + D0), t0 + D0 + 3 * B0);
  const inf = F.inflowRun({ i: '2026-12-20T00:00:00Z', f: [[0.5, 100], [6.5, 200]] });
  const ser = F.inflowSeries({ start: t0, v: [1000, null, 1200] }, { t: [t0 + 2 * B0, t0 + 3 * B0, t0 + 3 * B0 + H0], v: [7, 1300, 1310] });
  const doc = { entries: [{ code: 'DET', kind: 'issue', t0: t0, decision: { release24: 3000, release72: 3200, reasons: ['refill'] }, inflow: { src: 'NWRFC forecast', mean72: 3000 }, rain: { next72in: 1.8 },
    score: { actual72: 2000, errorPct: 50, hindsightRelease72: 2300, releasedForRainThatDidNotCome: true } }, { code: 'DET', kind: 'revision', t0: t0 + D0, decision: { release24: 2500 }, inflow: { mean72: 2100 }, rain: null, score: null }, { code: 'GPR', t0: t0 }] };
  const L = F.decisionsLog(doc, 'DET');
  const inflow = { t: [], v: [] }; for (let i = 0; i < 72; i++) { inflow.t.push(t0 + i * H0); inflow.v.push(2000); }
  const days = [{ date: '2026-12-20', issuedAt: '2026-12-23T08:00:00Z', schedule: { t0: t0, projects: [{ code: 'DET', inflowMean: 3000, inflowSrc: 'NWRFC forecast', release24: 3500 }] } }];
  const dd = F.decisionsDaily(days, 'DET', inflow, t0 + 3 * D0);
  check(oc.length === 9 && Math.abs(oc[4][1] - 1.0) < 1e-9 && oc[4][0] === t0 + D0 && Math.abs(oc[8][1] - 1.24) < 1e-9 &&
    rc.length === 4 && rc[0][1] === oc[4][1] && Math.abs(rc[3][1] - 2.5) < 1e-9 &&
    inf[0][0] === Date.parse('2026-12-20T00:30:00Z') && inf[1][1] === 200 && ser.v.join() === '1000,1200,1300,1310' &&
    F.months(Date.UTC(2026, 10, 25), Date.UTC(2027, 0, 2)).join() === '2026-11,2026-12,2027-01' && F.parseJsonl('{"a":1}\n\nx\n{"b":2}').length === 2 &&
    L.length === 2 && L[0].hours === 72 && L[0].assumed === 3000 && L[0].release === 3200 && L[0].actual === 2000 && L[0].err === 0.5 && L[0].level === 'bust' && L[0].hindsight === 2300 && L[0].noRain && L[0].rainIn === 1.8 &&
    L[1].kind === 'revision' && L[1].release === 2500 && L[1].actual === null && L[1].level === '' &&
    dd.length === 1 && dd[0].t === t0 && dd[0].actual === 2000 && dd[0].level === 'bust' && F.flowLevel(-0.2) === 'off' && F.flowLevel(0.05) === 'ok' &&
    !/'forecasts'/.test(rt.slice(rt.indexOf('var ROUTES'), rt.indexOf('var ALIAS'))) && /var MOVED = \{ forecasts: 'weather\/history' \}/.test(rt) && !/data-route="forecasts"/.test(idx) && !/data-view="forecasts"/.test(idx) &&
    /<details class="wx-hist" id="wx-history"><summary><b>Forecast vs reality<\/b>/.test(idx) && /data-wx-pane="history"/.test(idx) &&
    idx.indexOf('js/fcstlog.js') > 0 && idx.indexOf('js/fcstlog.js') < idx.indexOf('js/views/forecasts.js') && /id="trend-fl" href="#\/weather\/history"/.test(idx) && /tfl\.setAttribute\('href', '#\/weather\/history\?d=' \+/.test(app) &&
    /getGz\(dir \+ m \+ '\.jsonl\.gz'\)/.test(vw) && /many\(D \+ 'rain\/'\), many\('data\/inflowfc-archive\/'\)/.test(vw) && /get\(D \+ 'verify\.json'\)/.test(vw) && /get\('data\/schedule\/decisions\.json'\)/.test(vw) && /root\.HYDRO\.fcstview = api/.test(vw),
    'forecast vs reality: rain that fell on the logged 6-h blocks (the live series where the archive stops), each model run anchored to it; NWRFC runs as times and flows; inflow from the archive blocks then the live series; schedule decisions from decisions.json (72 h: assumed vs actual, hindsight release, released for rain that did not come; revisions), else the daily issues (24 h); a folded section at the bottom of Weather (#/weather/history opens it; the old #/forecasts lands there with its ?d=), linked from the Trend Recorder');
}

// ---- Assistant dock (js/assistant.js): chat fish + gate-height calculator ----
{
  const A = require('./js/assistant.js'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), src = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8');
  const m = A.md('Net **−400 cfs** at `DET`\n- pool 1,450 ft\n- steady\n<img src=x onerror=alert(1)>\n[link](javascript:alert(1))');
  const hist = Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(i === 13 ? 10 : 600) }));
  const b = A.body(hist, 'rogue', '#/overview', 'tok', 'S1'), b2 = A.body(hist, null, 'javascript:x', null, null);
  check(/<b>−400 cfs<\/b>/.test(m) && /<code>DET<\/code>/.test(m) && /<ul><li>pool 1,450 ft<\/li><li>steady<\/li><\/ul>/.test(m) && /&lt;img src=x onerror=alert\(1\)&gt;/.test(m) && !/<img|<a /.test(m) &&
    A.gate(2.4, 1300, 1650) === 2.4 / 1300 * 1650 && A.gate('2', '0', '5') === null && A.gate('', 1, 1) === null && A.gate('1.5', '1000', '2000') === 3 &&
    b.messages.length === 10 && b.messages.every((x) => x.role !== 'user' || x.content.length <= 500) && b.basin === 'rogue' && b.turnstile === 'tok' && b.session === 'S1' && b.page === '#/overview' && b2.page === '' && b2.basin === 'willamette' && b2.session === null && A.configUrl('https://w.dev/chat') === 'https://w.dev/config' &&
    (() => { const o = A.outcome(200, { reply: 'hi', refused: true, tools: ['get_reservoir_status'], asOf: '2026-12-24T01:00:00Z', session: 'S2' }); return o.kind === 'reply' && o.refused && o.session === 'S2' && o.tools.length === 1; })() &&
    A.outcome(429, { error: { code: 'rate_limited', retryAfter: 60 } }).retry === 60 && A.outcome(401, { error: { code: 'session_expired' } }).kind === 'verify' && A.outcome(401, { error: { code: 'turnstile_required' } }).kind === 'verify' &&
    A.outcome(401, { error: { code: 'passcode_wrong' } }).kind === 'passcode' && A.outcome(503, { error: { code: 'daily_cap' } }).kind === 'resting' && A.outcome(503, { error: { code: 'disabled' } }).kind === 'off' &&
    A.outcome(502, { error: { code: 'upstream_error' } }).kind === 'offline' && A.outcome(0, null).kind === 'offline' && A.outcome(400, { error: { code: 'bad_request', message: 'Too long' } }).text === 'Too long' &&
    /replace\(\/af-c\(\\d\)\/g, 'af-c\$1-' \+ n\)/.test(src) && /'before-interactive-callback': function \(\) \{ tsShow\(true\); \}/.test(src) && /callback: function \(t\) \{ tsDone\(\{ ok: true, t: t \}\); \}/.test(src) && /\.as-ts \{ height: 0; overflow: hidden;/.test(css) && /\.as-fish \{ width: 72px; height: 72px;/.test(css) && /\.as-calc-btn \{ outline: none;[^}]*border: 0;[^}]*background: none;/.test(css) && /\.as-fish:focus-visible, \.as-calc-btn:focus-visible \{ outline: 2px solid/.test(css) &&
    [1, 2, 3].every((k) => /class="af-bob"/.test(A.AVATARS[k]) && /class="af-tail"/.test(A.AVATARS[k]) && /class="af-lid"/.test(A.AVATARS[k])) &&
    /inBox\('h', 'ft', 'Current gate height'\)/.test(src) && /inBox\('q', 'cfs', 'Current flow'\)/.test(src) && /inBox\('qd', 'cfs', 'Desired flow'\)/.test(src) && /title="Required gate height"/.test(src) && /Assistant not connected yet/.test(src) &&
    /sessionStorage', HIST/.test(src) && /localStorage', CALC/.test(src) && /e\.key === 'Escape'/.test(src) && A.CHIPS.length === 3 &&
    /@media \(prefers-reduced-motion: reduce\) \{ \.af-bob, \.af-tail, \.af-lid, \.af-ring \{ animation: none !important; \} \}/.test(css) && /\.as-pop\[hidden\] \{ display: none !important; \}/.test(css) &&
    /body\.glance-mode \.as-dock, body\.glance-mode \.as-pop \{ display: none; \}/.test(css) && idx.indexOf('js/assistant-config.js') > 0 && idx.indexOf('js/assistant-config.js') < idx.indexOf('js/assistant.js?'),
    'assistant: replies are escaped text with bold / code / bullets only (no HTML, no links from the model); refused answers muted, tools used and data time noted; history sent as the last 10 turns, user turns cut to 500 characters, with the basin, the page, the session from the last reply and a Turnstile token; the Worker\'s error codes: verify again (once), passcode, try later, resting until tomorrow, switched off, offline; "not connected yet" without an endpoint; three fish with bob, tail flick and blink (still under reduced motion), each copy with its own clip id (a clip in the hidden panel left the round window square); no box around the dock buttons (fish 72 px), the focus ring for keyboard focus only; the Turnstile box only while it needs the person (gone after its "Success!"); calculator: current gate height ÷ current flow × desired flow, live, kept in localStorage, Esc / ✕ closes; hidden on #/glance');
}

// ---- Overview top: alert chips, map view toggle, no rebuild when nothing changed (no flicker) ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), wx = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/if \(mapEl && mapEl\.__html !== svg \+ key\) \{ mapEl\.innerHTML = svg \+ key; mapEl\.__html = svg \+ key; \}/.test(app) && /if \(el\.__html !== html\) \{ el\.innerHTML = html; el\.__html = html; \}/.test(wx),
    'overview refresh: the geographic map and the rain chart are rewritten only when their markup changed, so the 60 s refresh does not flicker or drop a hover');
  check(/sw\.className = 'map-seg'/.test(app) && /<button type="button" data-map="geo">Map<\/button><button type="button" data-map="schematic">Schematic<\/button>/.test(app) && /b\.setAttribute\('aria-pressed', String\(\(b\.getAttribute\('data-map'\) === 'geo'\) === on\)\)/.test(app) &&
    !/\.map-switch/.test(css) && /#ws-map \.ws-group-head h2 \{ margin-right: auto; \}/.test(css) && /\.map-seg button\[aria-pressed="true"\] \{ color: #000; background: var\(--amber\); \}/.test(css),
    'basin map: one compact Map | Schematic toggle at the right of the card header, the active side lit');
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const og = idx.slice(idx.indexOf('<div class="ov-grid" id="ov-grid">'), idx.indexOf('<section class="basin-top" id="basin-top">'));
  check(og.indexOf('<div class="top-row">') > 0 && og.indexOf('id="status-cards"') < og.indexOf('id="totals"') && og.indexOf('id="totals"') < og.indexOf('id="ov-rain"') && /<section class="panel ov-rain" id="ov-rain"[^>]*><div class="gm-chart" data-gm-chart>/.test(og) &&
    !/data-gm-chart><\/div>/.test(app) && /if \(!on\) \{ if \(gm\) gm\.hidden = true; rainCard\(\); return; \}/.test(app) && /if \(geoOn\(\)\) geoDraw\(\); else rainCard\(\);/.test(app) &&
    /@media \(min-width: 1101px\) \{\n  \.ov-grid \{ display: grid; grid-template-columns: minmax\(340px, 1fr\) minmax\(0, 1\.6fr\);[^}]*align-items: stretch; \}\n  \.ov-grid > \.basin-top \{ grid-column: 1 \/ -1; \}/.test(css) &&
    /\.ov-grid > \.top-row, \.ov-grid > \.basin-top \{ display: contents; \}/.test(css) && /\.ov-grid \.status-cards \{ order: 1; \} \.ov-grid > \.ov-rain \{ order: 2; \} \.ov-grid \.totals \{ order: 3; \} \.ov-grid \.ws-board \{ order: 4; \} \.ov-grid \.ws-map-panel \{ order: 5; \}/.test(css) &&
    /\.top-row \.status-cards \{ display: flex; flex-direction: column; gap: 6px; position: relative; z-index: 19; \}/.test(css) && /\.top-row \.sc summary \{ grid-template-columns: 16px auto minmax\(0, 1fr\) 10px; gap: 7px; padding: 4px 10px;/.test(css),
    'overview top: alerts as one-line chips stacked over the basin balance (left) beside the selected basin\'s rain chart (right, above the board, drawn with either map), then the map and the board; narrow: alerts, rain, balance, board, map');
}

// ---- Dock calculator: Site, the math layout, rating-table openings with the fewest gates (or a picked count) ----
{
  const A = require('./js/assistant.js'), Rt = require('./js/ratings.js'), src = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const rt = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ref', 'ratings', 'LOP-RegulatingOutlets.Opening_Elev-Forebay_Flow.Standard.CENWP.json'), 'utf8')).data;
  const j = 9, i = 2, op = rt.others[j], E = rt.curves[j].xs[i], q1 = rt.curves[j].ys[i], gi = Rt.gateInfo('ro', 'LOP'), N = gi.n;
  const defs = A.gateDefs(Rt, 'LOP'), rts = {}; defs.forEach((d) => { rts[d.id] = d.key === 'ro' ? rt : null; });
  const roAt = (e, q, pick) => A.gateLines(Rt, rts, 'LOP', e, q, pick).filter((x) => x.key === 'ro')[0];
  const qMax = Rt.gateCalc(rt, E, 1, 'flow', null).qMaxAll, qMin = Rt.gateCalc(rt, E, 1, 'open', rt.others.filter((o) => o > 0).sort((x, y) => x - y)[0]).flow;
  const one = roAt(E, q1), two = roAt(E, q1 * 2, { ro: 2 }), need2 = roAt(E, qMax * 1.5), twoAs = roAt(E, qMax * 1.5, { ro: 4 }), bad = roAt(E, qMax * 1.5, { ro: 1 }), sp = A.gateLines(Rt, rts, 'LOP', E, q1).filter((x) => x.key === 'spillwayGated')[0];
  const oNeed3 = A.gateOpts(Rt, rt, E, qMax * 2.5, N, false), oTiny = A.gateOpts(Rt, rt, E, qMin * 1.5, N, false), oTotal = A.gateOpts(Rt, rt, E, q1, 2, true);
  check(N === 4 && defs.length === 2 && one.text === op.toFixed(2) + ' ft' && one.n === 1 && two.n === 2 && two.text === op.toFixed(2) + ' ft ×2' && need2.n === 2 && need2.opts.join() === '2,3,4' && twoAs.n === 4 && / ×4$/.test(twoAs.text) && bad.n === 2 &&
    one.opts[0] === 1 && oNeed3.opts.join() === '3,4' && oTiny.opts.join() === '1' && oTotal.opts.join() === '1' &&
    A.gateOpts(Rt, rt, E, qMax * 5, N, false).opts.length === 0 && roAt(E, qMax * 5).text === '> max' && roAt(E, qMax * 5).n === N && A.gateOpts(Rt, null, E, 100, N, false).opts.length === 0 &&
    sp.text === 'no rating' && roAt(null, 500).text === 'no pool' && roAt(rt.curves[0].xs[0] - 50, 100).text === '< min' && A.gateLines(Rt, {}, 'LOP', E, 100)[0].text === '…' && A.gateDefs(Rt, 'LOS').length === 0,
    'calculator openings: the fewest gates that pass the flow at the pool (LOP ROs: ' + op + ' ft for ' + q1 + ' cfs on 1 gate, the same opening ×2 for twice that when 2 are picked; 1.5 × a fully open gate needs 2), a picked count kept when possible (×4) and dropped when not (×1 for too much); the menu lists only counts within the rating (none above fully open, none below the smallest opening); "> max" uses every gate; a rating for all gates is one choice');
  check(/'<div class="as-top"><select data-c="site" aria-label="Site"><\/select><\/div>'/.test(src) && /<span class="as-rv"><b class="mono" data-c="out">—<\/b><i class="as-u">ft<\/i><\/span>/.test(src) &&
    /'<div class="as-rtw"><button type="button" class="as-book" data-c="book" aria-expanded="false" aria-label="Check the rating tables"><span class="as-bk-ic">' \+ BOOK_ICON \+ '<\/span><span class="as-bk-t">Check the rating tables<\/span><\/button>'/.test(src) &&
    /p\.querySelector\('\[data-c="rt"\]'\)\.innerHTML = '';\n    if \(on && !REDUCED\(\)\) setTimeout\(calcNow, DOTS_MS \+ 10\);/.test(src) && /\.as-calc \.as-rt\[hidden\] \{ display: none; \}/.test(css) && /var DOTS_MS = 120;/.test(src) && /box\.classList\.toggle\('as-cascade', !!st\.cascade\); st\.cascade = false;/.test(src) &&
    /\.as-rtw\.open \.as-bk-t \{ opacity: 0; transform: translateX\(-10px\); max-width: 0; \}/.test(css) && /\.as-rt\.as-cascade > div \{ animation: as-line 0\.18s ease-out both; \}/.test(css) && /@keyframes as-grow/.test(css) &&
    /\.as-calc \.as-book:hover, \.as-calc \.as-book:focus-visible \{ background: none; color: var\(--cyan\);/.test(css) && /<div class="as-frac"><i class="as-ml">now<\/i>' \+ inBox\('h', 'ft', 'Current gate height'\) \+ '<span class="as-bar"><\/span>' \+ inBox\('q', 'cfs', 'Current flow'\)/.test(src) &&
    /'<span class="as-op">×<\/span>/.test(src) && /'<span class="as-op">=<\/span>/.test(src) && /<b class="as-dots" role="img" aria-label="loading"><i><\/i><i><\/i><i><\/i><\/b>/.test(src) && /' <select data-open="' \+ esc\(l\.key\) \+ '" aria-label="' \+ esc\(l\.label\) \+ ' openings">'/.test(src) &&
    /\(st\.pick\[code\] = st\.pick\[code\] \|\| \{\}\)\[o\.getAttribute\('data-open'\)\] = \+o\.value/.test(src) && /save\('localStorage', CALC, \{ site: code, h: get\('h'\), q: get\('q'\), qd: get\('qd'\), b: get\('b'\), open: st\.pick \}\)/.test(src) && /function fillFlow\(\)/.test(src) &&
    /\.as-bar \{ height: 2px;/.test(css) && /@keyframes as-dot/.test(css),
    'calculator layout: Site on top, then [gate ft / flow cfs] × [target cfs] = "9.23 ft" inline; below the line the bare book + "Check the rating tables" as one button: open, the label fades and slides left, dots grow in (a short minimum, none with reduced motion), then the lines cascade in; the book lines "RO 2.10 ft ×2" with the ×n a menu of the possible counts (remembered per site), moving dots while a rating loads');
}

// ---- Dock calculator fixes: one row per physical structure; a new site starts blank; the book refreshes, never closes ----
{
  const A = require('./js/assistant.js'), Rt = require('./js/ratings.js'), src = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8');
  const G = (c) => A.gateGroups(Rt, c).map((g) => g.label + ':' + g.defs.map((d) => d.key).join('/')).join(' ');
  const rd = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'ref', 'ratings', f), 'utf8')).data;
  const cg1 = rd('CGR-RegOutlets.Opening_Elev-Forebay_Flow.Standard.CENWP.json'), cg2 = rd('CGR-RegulatingOutlets-2Gates.Opening_Elev-Forebay_Flow.Standard.CENWP.json');
  const defs = A.gateDefs(Rt, 'CGR'), id = (k) => defs.filter((d) => d.key === k)[0].id, E = cg1.curves[5].xs[3], q = cg1.curves[5].ys[3];
  const per = {}; per[id('roCgr')] = cg1; per[id('ro1')] = cg1; per[id('ro2')] = cg2; per[id('spillwayGated')] = null;
  const fb = {}; fb[id('roCgr')] = null; fb[id('ro1')] = null; fb[id('ro2')] = cg2; fb[id('spillwayGated')] = null;
  const wait = {}; wait[id('spillwayGated')] = null;
  const Lp = A.gateLines(Rt, per, 'CGR', E, q * 2, { ro: 2 }).filter((l) => l.key === 'ro'), Lf = A.gateLines(Rt, fb, 'CGR', E, q * 2).filter((l) => l.key === 'ro'), Lw = A.gateLines(Rt, wait, 'CGR', E, q).filter((l) => l.key === 'ro');
  const all = ['LOP', 'HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'BCL', 'GPR', 'FOS'].map((c) => A.gateGroups(Rt, c)), labs = all.map((gs) => gs.map((g) => g.label));
  check(G('CGR') === 'Spillway:spillwayGated RO:roCgr/ro1/ro2' && G('BLU') === 'Spillway:spillwayGated RO:roBlu1/roBlu2' && G('DET') === 'Spillway:spillwayGated Upper RO:roUpper' && G('FRN') === 'Spillway:spillwayGated RO:ro Sluice:sluice' &&
    labs.every((l) => new Set(l).size === l.length) && all.every((gs) => gs.every((g) => !Rt.gateInfo(g.defs[0].key, '').total || g.defs.length === 1)) &&
    Lp.length === 1 && Lp[0].id === id('roCgr') && Lp[0].n === 2 && Lp[0].opts.length >= 1 && / ×2$/.test(Lp[0].text) && Lf.length === 1 && Lf[0].id === id('ro2') && Lf[0].opts.join() === '1' && Lw.length === 1 && Lw[0].text === '…',
    'calculator: one row per physical structure at every dam (CGR\'s three regulating-outlet ratings and BLU\'s two are one "RO" row: the per-gate rating with the openings menu, the all-gates rating only when no per-gate one loads; DET\'s upper ROs and FRN\'s sluice stay their own rows)');
  check(/i\.value = ''; \}\);\n      (st\.rampN = 0; )?fillFlow\(\); bookOpen\(false\); calcNow\(\);/.test(src) && /p\.querySelector\('\[data-c="q"\]'\)\.value = Math\.round\(L\.out\);/.test(src) && /addEventListener\('click', function \(\) \{ bookOpen\(true\); calcNow\(\); \}\)/.test(src) && !/st\.book = !st\.book/.test(src) &&
    /if \(allEmpty\(\)\) bookOpen\(false\);/.test(src) && /'Refresh the rating tables' : 'Check the rating tables'/.test(src),
    'calculator: a new site clears gate height, desired flow, the result and the tables (no auto-run) and fills Current flow with its latest outflow; the book opens the tables and, with them showing, refreshes them (dots, then lines); the label returns only when the numbers are cleared');
}

// ---- Rain chart, 16 days: split time axis (next 72 h a third of the width), low-confidence tail ----
{
  const wx = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  // the axis functions as written, on a 760-wide chart (ML 52, PW 656) for 384 h and for 168 h
  const ax = (n) => new Function('n', 'ML', 'PW', wx.slice(wx.indexOf('    var NEAR = n > 168'), wx.indexOf('    var hw = function')) + 'return { x: x, xinv: xinv, NEAR: NEAR };')(n, 52, 656);
  const A = ax(384), B = ax(168);
  check(/n = Math\.min\(lastVal\(b\.precip\), 384\)/.test(wx) && /lo2 = NEAR && ec && ec > lo && ec < n \? ec : null/.test(wx) && />GFS only<\/text>/.test(wx) && /\.wx-bar-lo2 \{ opacity: 0\.25; \}/.test(css) && A.NEAR === 72 && Math.abs(A.x(72) - (52 + 0.34 * 656)) < 1e-9 && Math.abs(A.x(384) - 708) < 1e-9 && [0, 30, 72, 100, 250, 384].every((h) => Math.abs(A.xinv(A.x(h)) - h) < 1e-9) &&
    B.NEAR === 0 && Math.abs(B.x(84) - (52 + 328)) < 1e-9 &&
    /lo = NEAR \? Math\.min\(168, ec \|\| 168\) : null/.test(wx) && /m\.modelEnds && m\.modelEnds\.ecmwf_ifs025/.test(wx) && />lower confidence<\/text>/.test(wx) && /xm - lastX >= 46/.test(wx) && /class="wx-bar wx-bar-lo"/.test(wx) &&
    /while \(ne < n && eb\.cum\.p90\[ne\] != null && eb\.cum\.p10\[ne\] != null\) ne\+\+;/.test(wx) && /C\.xinv \? C\.xinv\(sx\)/.test(wx) && /\.wx-lo \{ fill: url\(#wx-hatch\); \}/.test(css) && /\.wx-bar-lo \{ opacity: 0\.45; \}/.test(css),
    'rain chart, 16 days: up to 384 h; past 7 days the axis gives the next 72 h a third of the width and compresses the rest (x / xinv round-trip; a 7-day forecast keeps the linear axis); day labels thinned; after day 7 (or where ECMWF ends) hatched, lighter bars, "lower confidence", fainter still with "GFS only" after ECMWF ends; the window ends at the last hour with a value; the ensemble band stops where the ensembles end');
}

// ---- Rain card: past forecast runs (data/fcst-log/rain) as an overlay, one at a time, off by default ----
{
  const F = require('./js/views/forecasts.js'), H6 = 6 * 3600e3, now = Date.UTC(2026, 11, 24, 5), latest = Date.UTC(2026, 11, 24, 0);
  const row = (c, cyc, at, med, b) => ({ b: b || 'willamette', c, cycle: cyc, at, start: cyc + H6, med });
  const rows = [row('LOP', latest - H6, 1, [0.1, 0.2, 0.3]), row('LOP', latest - H6, 5, [0.4, 0.4, 0.4]), row('LOP', latest - 2 * H6, 1, [0.1]), row('LOP', latest, 1, [9]),
    row('LOP', now - 8 * 864e5, 1, [1]), row('DET', latest - H6, 1, [1]), row('LOP', latest - 3 * H6, 1, [1], 'rogue'), null];
  const pr = F.pastRuns(rows, 'willamette', 'LOP', now, latest, 7);
  const run = { start: 0, med: [0.5, 0.2, null, 0.3] }, ovA = F.runOverlay(run, H6, 4 * H6), long = F.runOverlay({ start: 0, med: new Array(14).fill(0.1) }, 0, 100 * H6);
  check(pr.length === 2 && pr[0].cycle === latest - 2 * H6 && pr[1].cycle === latest - H6 && pr[1].at === 5 && pr[1].med[0] === 0.4 &&
    ovA.cum.length === 2 && ovA.cum[1].v === 0.2 && ovA.bars.length === 1 && ovA.bars[0].s === H6 && ovA.was72 === null &&
    Math.abs(long.was72 - 1.2) < 1e-9 && long.cum.length === 15 && F.runAge(now - 18 * 3600e3, now) === '−18 h' && F.runAge(now - 50 * 3600e3, now) === '−2 d' && F.runAge(now - 96 * 3600e3, now) === '−4 d' && typeof F.getGz === 'function',
    'past rain runs: one per model cycle (the latest write), older than the current forecast and at most 7 days, this dam and basin only; overlay = running total and 6-h blocks over the chart window from its first block (stops at a gap), 72 h total only when covered; age "−18 h", then "−2 d"');
  const wx = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), fc = fs.readFileSync(path.join(__dirname, 'js', 'views', 'forecasts.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  check(/runRows: undefined, arRows: undefined, runSel: null/.test(wx) && /if \(!F \|\| !st\.runRows \|\| !st\.runRows\.length\) return out;/.test(wx) && !/inEmbed \|\|/.test(wx) && /function loadRuns\(\)/.test(wx) && /render\(\);\n      showPane\(\);\n      loadRuns\(\);/.test(wx) && /runStep\(bt\.getAttribute\('data-run'\)\); render\(\);/.test(wx) && /F\.getGz\('data\/fcst-log\/rain\/' \+ mo \+ '\.jsonl\.gz'\)/.test(wx) &&
    /var wv = rk\.run \? null : was72\(c, now\)/.test(wx) && /'<path class="wx-run" d="'/.test(wx) && /'<path class="wx-runbar" d="'/.test(wx) && /'<span><i class="k-run"><\/i>' \+ esc\(rk\.name\) \+ ' forecast<\/span>'/.test(wx) &&
    /data-run="older" aria-label="Older forecast"/.test(wx) && /data-run="newer" aria-label="Newer forecast"/.test(wx) && /class="wx-run-now" data-run="now">now</.test(wx) && /<span class="wx-run-t">Earlier forecasts<\/span>/.test(wx) && /'<b>' \+ esc\(rk\.age\) \+ '<\/b> <i>' \+ esc\(rk\.name\) \+ '<\/i>'/.test(wx) && /past AR not archived yet/.test(wx) &&
    /ghLab: ov \? rk\.name \+ ' forecast' : 'earlier'/.test(wx) && /'was <b class="mono">' \+ fmt\(ov\.was72, 2\) \+ ' in<\/b> · '/.test(wx) && (fc.match(/function getGz\(u\)/g) || []).length === 1 &&
    /\.wx-runs \{ float: right;/.test(css) && /\.wx-run \{ fill: none; stroke: var\(--amber\)/.test(css),
    'rain card: "Earlier forecasts ‹ −29 h Sun 4 PM › now" in the header (off by default; plain Pacific time, no UTC cycles; AR row says past AR is not archived yet); a picked run is drawn as an amber running total with outline 6-h bars instead of the earlier-forecast line, "was X in · Sun 4 PM forecast" in the header and in the readout; "now" clears it; it follows the selected dam; the same on the Weather page (one chart(), one loader) and on the overview card');
}

// ---- Calculator: [ your reading ] ± net = total ----
{
  const A = require('./js/assistant.js'), src = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8');
  const n1 = A.netCalc('2', 3.05, ''), n2 = A.netCalc('2', 1.6, '12.5'), n3 = A.netCalc('', 3, '10'), n4 = A.netCalc('2', null, '10'), n5 = A.netCalc('2.004', 2.004, '7');
  check(n1.net === 1.05 && n1.total === null && n2.net === -0.4 && n2.total === 12.1 && n3.net === null && n3.total === null && n4.net === null && n5.net === 0 && n5.total === 7 &&
    /<input type="number" inputmode="decimal" step="any" data-c="b" aria-label="Your gate reading"/.test(src) && /<i class="as-ml">net<\/i><b class="mono" data-c="net">—<\/b>/.test(src) && /<i class="as-ml">total<\/i><b class="mono" data-c="tot">—<\/b>/.test(src) &&
    /\(nt\.net > 0 \? '\+' : nt\.net < 0 \? '−' : '±'\) \+ Math\.abs\(nt\.net\)\.toFixed\(2\)/.test(src) && /i\.value = ''; \}\);\n      (st\.rampN = 0; )?fillFlow\(\);/.test(src),
    'calculator: a second row [ your reading ] ± net = total: net = required − current gate height, signed, 2 decimals; total = the reading plus the net (— with the box empty); the box is kept with the other inputs and cleared on a site change');
}

// ---- Chat: the Turnstile check in a fresh browser (scripts/chat-verify-test.js runs it in a browser in CI) ----
{
  const A = require('./js/assistant.js'), src = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8'), wf = fs.readFileSync(path.join(__dirname, '.github', 'workflows', 'check.yml'), 'utf8');
  check(A.verifyNote({ ok: false, why: 'blocked' }) === 'Verification blocked by this browser or network' && A.verifyNote({ ok: false, why: 'timeout' }) === 'Verification didn\'t finish' &&
    A.verifyNote({ ok: false, why: 'error', code: '300030' }) === 'Verification failed (300030)' && A.verifyNote(undefined) === 'Verification failed' &&
    /st\.tsTimer = setTimeout\(function \(\) \{ if \(st\.tsAsk\) tsTimer\(\); else tsDone\(\{ ok: false, why: 'timeout' \}\); \}, TS_WAIT\);/.test(src) && /var TS_WAIT = 20000/.test(src) &&
    /'error-callback': function \(code\) \{ tsDone\(\{ ok: false, why: 'error', code: String\(code \|\| 'error'\) \}\); return true; \}/.test(src) && /'expired-callback': function \(\) \{ tsDone\(\{ ok: false, why: 'error', code: 'expired' \}\); \}/.test(src) &&
    /if \(st\.tsFlight\) return st\.tsFlight;/.test(src) && /if \(st\.ts && Date\.now\(\) - st\.tsAt < TS_FRESH\)/.test(src) && !/tsWait/.test(src) &&
    /s\.onerror = function \(\) \{ st\.tsP = null;/.test(src) && /data-retry>Try again<\/button>/.test(src) && /function retry\(\)/.test(src) && /run: node scripts\/chat-verify-test\.js/.test(wf) && fs.existsSync(path.join(__dirname, 'scripts', 'chat-verify-test.js')),
    'chat verification: no time limit while the challenge shows (20 s only if Turnstile never asks or answers); errors and expiry answer at once with their code; one check at a time, a fresh unused token reused, never a reset mid-challenge; a blocked script loads again on retry; short notes ("Verification blocked by this browser or network", "Verification didn\'t finish", "Verification failed (code)") with Try again; the browser test runs in CI');
}

// ---- Compare "vs tgt" colour as the board (above 2 ft / below 10 ft), with the reason on hover ----
{
  const cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  const L = new Function(cmp.slice(cmp.indexOf('  function tgtLevel('), cmp.indexOf('  // -> { [cell]: { text, cls, tip } }')) + 'return tgtLevel;')();
  check(L(3, false, 2, 10).cls === 'warn' && L(3, false, 2, 10).tip === 'More than 2 ft above the target' && L(1.9, false, 2, 10).cls === '' && L(-9, false, 2, 10).cls === '' &&
    L(-11, false, 2, 10).tip === 'More than 10 ft below the target' && L(0.5, true, 2, 10).cls === 'crit' && L(0.5, true, 2, 10).tip === 'Crossed the target in the last 24 h' && L(null, false, 2, 10).cls === '' &&
    /var off = tgtLevel\(dev, crossed, above, below\);/.test(cmp) && /if \(c\.tip\) b\.title = c\.tip; else b\.removeAttribute\('title'\);/.test(cmp) && !/Math\.abs\(dev\) > thr/.test(cmp) &&
    /dev < -H\.SETTINGS\.ruleBelowFt \|\| dev > H\.SETTINGS\.ruleAboveFt \? 'watchtext'/.test(app) && !/Math\.abs\(dev\) > H\.SETTINGS\.ruleBelowFt/.test(app),
    'Compare "vs tgt": amber more than 2 ft above or 10 ft below the target (as the board), red when it crossed in the last 24 h, each with its reason on hover; the trend card\'s "vs target" uses the same thresholds');
}

// ---- A hanging USACE CWMS (2026-12-29: connections accepted, never answered) ----
console.log('cwms outage');
OFFLINE_ASYNC.push((async () => {
  const H = require('./js/data.js'), AL = require('./scripts/alerts.js');
  let calls = 0;
  const hang = (u, o) => { calls++; return new Promise((res, rej) => { if (o && o.signal) o.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }); }); };
  const stall = (u, o) => Promise.resolve({ ok: true, json: () => new Promise((res, rej) => { o.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }); }) });
  const hs = H.http.create(() => stall), hh = H.http.create(() => hang);   // own instances: no global fetch swapped
  const e0 = await hs.fetchJson('https://example.org/x', {}, 50, 1).then(() => 'ok', (e) => e.message);
  const msgs = [];
  for (let i = 0; i < 4; i++) msgs.push(await hh.fetchJson('https://cwms-data.usace.army.mil/cwms-data/timeseries?x', {}, 50, 2).then(() => 'ok', (e) => e.message));
  const st = hh.status();
  check(e0 === 'timeout' && msgs[0] === 'timeout' && msgs.slice(1).every((m) => /not responding/.test(m)) && calls === 2 && st.down && st.fails === 2 && !H.http.status().down,
    'cwms outage: a stalled body times out; after 2 timeouts the CWMS breaker fails every further request at once (2 network calls for 4 requests) — got ' + e0 + ' / ' + msgs.join(', ') + ' / calls ' + calls);
  const t0 = Date.UTC(2026, 11, 29, 15), Q = 9e5, d1 = AL.cwmsFeed(undefined, true, t0, t0 - 8 * 3600e3, 'S'), d2 = AL.cwmsFeed(d1.state, true, t0 + Q, t0 + Q - 1800e3, 'S');
  const u1 = AL.cwmsFeed(d2.state, false, t0 + 2 * Q, null, 'S'), f1 = AL.cwmsFeed(u1.state, true, t0 + 3 * Q, t0 + 2 * Q, 'S');   // one good run between hangs: still the same outage
  const u2 = AL.cwmsFeed(f1.state, false, t0 + 4 * Q, null, 'S'), u3 = AL.cwmsFeed(u2.state, false, t0 + 5 * Q, null, 'S'), u4 = AL.cwmsFeed(u3.state, false, t0 + 6 * Q, null, 'S');
  const r1 = AL.cwmsFeed(u4.state, true, t0 + 7 * Q, t0 + 6 * Q, 'S'), late = AL.cwmsFeed(u4.state, true, t0 + 8 * 3600e3, t0 + 7 * 3600e3, 'S');
  check(d1.msg && d1.msg.title === 'USACE data · feed down' && /^USACE data feed down since 23:00 PT\nRiver gauges \(USGS\) still live/.test(d1.msg.message) && !d2.msg && d2.state.since === t0 - 8 * 3600e3 &&
    !u1.msg && u1.state.down && !f1.msg && f1.state.since === t0 - 8 * 3600e3 && !u2.msg && u3.msg && u3.msg.title === 'USACE data · back' && /Down 9\.3 h/.test(u3.msg.message) && !u4.msg &&
    !r1.msg && r1.state.down && r1.state.since === t0 - 8 * 3600e3 && late.msg && late.state.since === t0 + 7 * 3600e3 && AL.cwmsFeed(undefined, false, t0).msg === null,
    'cwms outage: one note when USACE stops answering, with since = its newest reading kept for the whole outage; "back" only after 2 good runs; a failure again within 6 h resumes the same outage (no new note) — got ' + JSON.stringify([d1.msg && d1.msg.message, u3.msg && u3.msg.message]));
  const asrc = fs.readFileSync(path.join(__dirname, 'scripts', 'alerts.js'), 'utf8'), V = require('./js/schema.js'), gs = JSON.parse(fs.readFileSync(path.join(__dirname, 'api', 'v0', 'schemas', 'glance.schema.json'), 'utf8'));
  check(/r\.msgs = r\.msgs\.filter\(\(m\) => m\.key !== 'gap' && m\.key !== 'gapback'\)/.test(asrc) && /H\.LAKE_GAGE\[p\.code\]/.test(asrc) && /g\.feeds = \{ usace: \{ ok: !fst\.down/.test(asrc) && /d\.outflowT \|\| ''/.test(asrc) &&
    V.validate(gs.properties.feeds, { usace: { ok: false, since: '2026-12-29T07:15:00Z', pools: 'usgs lake gages' } }).length === 0,
    'cwms outage: the alerts run holds the per-dam gap alerts, takes pools from the USGS lake gages and reports feeds.usace in glance.json (schema)');
})());
// ---- Scripts fall back to the bundled reference data (data/ref) when CWMS fails ----
check(/^H\.ref = require\('\.\.\/js\/ref\.js'\);/m.test(fs.readFileSync(path.join(__dirname, 'scripts', 'schedule.js'), 'utf8')),
  'schedule script: ratings, levels and rule curves fall back to the copies in data/ref when CWMS is down (H.ref set)');

// ---- Test snapshots during a USACE outage (test/glance-fixture.js) ----
console.log('glance fixture');
{
  const GF = require('./test/glance-fixture.js'), fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'test', 'fixtures', 'glance.json'), 'utf8')), rfx = JSON.parse(fs.readFileSync(path.join(__dirname, 'test', 'fixtures', 'rogue-glance.json'), 'utf8'));
  const down = Object.assign({}, fx, { dams: fx.dams.map((d) => Object.assign({}, d, { inflow: null, outflow: null })) });
  check(GF.healthy(fx) && GF.healthy(rfx) && fx.dams.length === 13 && rfx.dams.length === 2 && !GF.healthy(down) && !GF.healthy(null) &&
    (GF.healthy(GF.glance('data/glance.json'))) && (GF.healthy(GF.glance('data/rogue/glance.json'))),
    'test snapshots: the checks reading glance.json use the live copy when it has USACE flows, else the pinned healthy copy (now: ' + (GF.usedFixture().join(', ') || 'live') + ')');
}

// ---- Forecast log: the atmospheric-river proxy per model cycle (scripts/fcst-log.js ar/) ----
{
  const FL = require('./scripts/fcst-log.js'), ar = { generated: '2026-12-29T22:12:32.209Z', t0: 1798581600000, ens: { model: 'ecmwf_ifs025', members: 51 },
    hourly: { ecmwf: [310.4, 312.6, null], gfs: [272, 271.5, 260] }, blocks: [{ t: 1798581600000, ensShare: 0.9804 }, { t: 1798603200000, ensShare: 0 }] };
  const r = FL.arRecord('willamette', ar, { latestRun: 1798567200000 }), fsrc = fs.readFileSync(path.join(__dirname, 'scripts', 'fcst-log.js'), 'utf8');
  check(r && r.b === 'willamette' && r.cycle === 1798567200000 && r.at === Date.parse(ar.generated) && r.t0 === ar.t0 && r.h.ecmwf.join() === '310,313,' && r.h.gfs.join() === '272,272,260' &&
    r.ens.model === 'ecmwf_ifs025' && r.ens.share.join() === '0.98,0' && FL.arRecord('willamette', null, {}) === null && /append\('ar', \[r\], \(x\) => x\.cycle, \(x\) => x\.b \+ '\|' \+ x\.cycle\)/.test(fsrc) && /logRain\(\); try \{ logAr\(\);/.test(fsrc),
    'forecast log: the atmospheric-river proxy is kept per model cycle (data/fcst-log/ar/, hourly ECMWF / GFS integers from t0, ensemble share per 6-h block), logged with the rain');
}

// ---- Mass-balance calibration (js/massbal.js; backtest scripts/massbal-backtest.js) ----
console.log('mass balance');
{
  const MB = require('./js/massbal.js'), HR = 3600e3, T0 = Date.UTC(2026, 11, 1), AFH = 3600 / 43560;
  // pool rising by (reported net + 100 cfs) worth of storage, 1 ac-ft per 0.001 ft (linear rating)
  const pool = { t: [], v: [] }, inQ = { t: [], v: [] }, outQ = { t: [], v: [] };
  for (let h = 0; h <= 10 * 24; h++) { const t = T0 + h * HR; pool.t.push(t); pool.v.push(700 + 0.001 * (1100 * AFH) * h); inQ.t.push(t); inQ.v.push(2000); outQ.t.push(t); outQ.v.push(1000); }
  const c = MB.calibrate({ pool, inflow: inQ, outflow: outQ, stor: (e) => (e - 700) * 1000, now: T0 + 10 * 24 * HR, days: 7 });
  const noisy = MB.calibrate({ pool, inflow: { t: inQ.t, v: inQ.v.map((v, i) => v + (Math.floor(i / 24) % 2 ? 900 : -900)) }, outflow: outQ, stor: (e) => (e - 700) * 1000, now: T0 + 10 * 24 * HR, days: 7 });
  check(c && c.rawOffsetCfs === 100 && c.offsetCfs === 100 && c.observedNetCfs === 1100 && c.reportedNetCfs === 1000 && MB.apply(1000, c) === 1100 && noisy && Math.abs(noisy.offsetCfs) < Math.abs(noisy.rawOffsetCfs) + 1 && noisy.shrink < 0.5,
    'mass balance: the gap between the pool\'s storage change and the reported net (cfs), shrunk toward 0 when the days disagree — got ' + JSON.stringify(c) + ' / ' + JSON.stringify(noisy));
}

// ---- Trend inflow / pool forecast (js/trendfc.js, scripts/trendfc-fit.js -> data/trendfc/params.json) ----
console.log('trend forecast');
{
  const TF = require('./js/trendfc.js'), FT = require('./scripts/trendfc-fit.js'), HR = 3600e3, T0 = Date.UTC(2026, 0, 1);
  const spike = TF.clean([500, 510, 520, 250000, 530, 540, 550, -90000, 560]);
  check(spike[3] === null && spike[7] === null && spike[2] === 520 && spike[8] === 560, 'trend forecast: glitches in the computed inflow (±100,000 cfs) are dropped, real values kept');
  // 60 h of inflow rising 20 cfs/h from 1,000 after rain; params: ΔQ = slope × L at every lead (coef on FEATS[1]).
  const nF = TF.FEATS.length, q = [], p = [];
  for (let k = 0; k < 61; k++) { q.push(k < 50 ? 1000 : 1000 + 20 * (k - 49)); p.push(k >= 44 && k <= 52 ? 0.08 : 0); }
  const x = TF.featuresAt(q, p, 60, 6, 3, 5000);
  const coefFor = (L) => { const c = new Array(nF + 1).fill(0); c[2] = L; return c; };
  const params = { projects: { CGR: { win: 3, cap: 5000, horizon: 12, leads: {} } } };
  TF.LEADS.forEach((L) => { params.projects.CGR.leads[L] = { coef: coefFor(L), lim: [-0.5, 0.5], band: [-0.1, 0.2], bandStorm: [-0.2, 0.4] }; });
  const inflow = { t: q.map((_, k) => T0 + k * HR), v: q }, rain = { t: p.map((_, k) => T0 + k * HR), p };
  const f = TF.forecast(params, 'CGR', inflow, rain, T0 + 60 * HR + 300e3);
  check(x && Math.abs(x.v[1] - 20) < 1e-9 && !x.rising && x.storm && Math.abs(x.q0 - 1200) < 1e-9 && f && f.horizon === 12 && f.t.length === 13 && f.v[0] === 1200 && f.v[6] === 1320 && f.v[12] === 1440 &&
    f.lo[6] === 1320 - 0.2 * 1200 && f.hi[6] === 1320 + 0.4 * 1200 && f.v[3] === 1260,
    'trend forecast: level, slope and rain features (a steady rise is not a steepening one); the line from the 3-h mean inflow to the dam\'s horizon, hourly between leads, storm band — got ' + (f && f.v.join(',')));
  params.projects.CGR.leads[6].coef[2] = 1000;   // a runaway slope is clamped to the history's range (+50 %)
  const fc = TF.forecast(params, 'CGR', inflow, rain, T0 + 60 * HR + 300e3);
  check(fc.v[6] === 1800 && TF.forecast(params, 'CGR', inflow, rain, T0 + 65 * HR) === null && TF.forecast(params, 'FAL', inflow, rain, T0 + 60 * HR) === null &&
    TF.forecast({ projects: { CGR: Object.assign({}, params.projects.CGR, { horizon: 0 }) } }, 'CGR', inflow, rain, T0 + 60 * HR) === null,
    'trend forecast: clamped to the range seen in the history; none on stale inflow, without parameters or where the backtest gave no horizon');
  // Multiplicative band (ratio), the newest partial hour, and parameters from another model version.
  TF.LEADS.forEach((L) => { params.projects.CGR.leads[L].coef[2] = L; params.projects.CGR.leads[L].ratioStorm = [0.5, 1.25]; });
  const fr = TF.forecast(params, 'CGR', inflow, rain, T0 + 60 * HR + 300e3);
  const q15 = { t: [], v: [] }; for (let k = 0; k <= 60 * 4 + 3; k++) { q15.t.push(T0 + k * 15 * 60e3); q15.v.push(k <= 240 ? 1000 : 3000); }   // a jump in the last 45 min
  const fp = TF.forecast(params, 'CGR', q15, rain, T0 + 60 * HR + 46 * 60e3), fw = TF.forecast(params, 'CGR', q15, rain, T0 + 60 * HR + 5 * 60e3);
  const old = JSON.parse(JSON.stringify(params)); old.feats = TF.FEATS.map((f) => f.id).concat(['notAFeature']);
  params.projects.CGR.leads[6].floor = 0.8; const ff = TF.forecast(params, 'CGR', inflow, rain, T0 + 60 * HR + 300e3); delete params.projects.CGR.leads[6].floor;
  check(fr.lo[6] === 1320 * 0.5 && fr.hi[6] === 1320 * 1.25 && ff.lo[6] === 1200 * 0.8 && fp && fp.q0 > fw.q0 && fp.issued === T0 + 60 * HR + 45 * 60e3 && TF.forecast(old, 'CGR', inflow, rain, T0 + 60 * HR + 300e3) === null,
    'trend forecast: band = p10 / p90 of actual ÷ forecast (scales with the line, ≥ 0), not below the fastest recession from now; the newest partial hour is used; parameters naming a feature this module does not know draw nothing');
  // Upstream release (LOP <- HCR): a scheduled step up of 1,000 cfs arrives in the forecast; without it, nothing changes.
  const iUF = TF.FEATS.findIndex((f) => f.id === 'upFuture'), pU = JSON.parse(JSON.stringify(params));
  TF.LEADS.forEach((L) => { const c = pU.projects.CGR.leads[L]; c.coef.fill(0); c.coef[iUF + 1] = 1; delete c.ratioStorm; c.lim = [-1, 1]; });
  pU.projects.LOP = pU.projects.CGR;
  const relT = [], relV = []; for (let k = -70; k <= 30; k++) { relT.push(T0 + 60 * HR + k * HR); relV.push(k <= 3 ? 2000 : 3000); }   // steady 2,000, then 3,000 from +4 h
  const fu = TF.forecast(pU, 'LOP', inflow, rain, T0 + 60 * HR + 300e3, { upstream: { t: relT, v: relV } }), fn = TF.forecast(pU, 'LOP', inflow, rain, T0 + 60 * HR + 300e3);
  check(TF.UP.LOP === 'HCR' && fu && fn && fu.v[12] === fu.v[0] + 1000 && fn.v[12] === fn.v[0] && fu.v[3] === fu.v[0],
    'trend forecast: the upstream release (Hills Creek into Lookout Point) and its issued schedule feed the dam below; without it, no change is assumed — got ' + (fu && fu.v.join(',')));
  // Gauge input (FAL: Winberry Creek, scaled 184 / 43.9 sq mi): gauge-implied inflow above the computed one pulls the line up; no gauge, no line.
  const iG = TF.FEATS.findIndex((f) => f.id === 'gVsQ'), pG = JSON.parse(JSON.stringify(params));
  TF.LEADS.forEach((L) => { const c = pG.projects.CGR.leads[L]; c.coef.fill(0); c.coef[iG + 1] = 0.5; delete c.ratioStorm; c.lim = [-1, 1]; });
  pG.projects.FAL = Object.assign({}, pG.projects.CGR, { gauge: TF.GAUGES.FAL });
  const gT = [], gV = []; for (let k = -60; k <= 0; k++) { gT.push(T0 + 60 * HR + k * HR); gV.push(1200 * 43.9 / 184 + 50 * 43.9 / 184); }   // implies 1,250 cfs
  const fg = TF.forecast(pG, 'FAL', inflow, rain, T0 + 60 * HR + 300e3, { gauge: { t: gT, v: gV } });
  check(TF.GAUGES.FAL.sites[0] === '14150800' && fg && Math.abs(fg.v[6] - (1200 + 0.5 * 50)) <= 1 && TF.forecast(pG, 'FAL', inflow, rain, T0 + 60 * HR + 300e3) === null,
    'trend forecast: a measured USGS gauge above the pool (Fall Creek: Winberry Creek, scaled to the basin) feeds the forecast; without it no line — got ' + (fg && fg.v[6]));
  const fsrc = fs.readFileSync(path.join(__dirname, 'scripts', 'trendfc-fit.js'), 'utf8'), hrm = /const HORIZON_RULE = (\{[^\n]*\});/.exec(fsrc);
  check(hrm && /^\{ FAL: \{ maxOverallLoss: 0\.10, why: '[^']+' \} \}$/.test(hrm[1]) && /\(!hr && !\(s\.all\.fullNoFc <= tol \* s\.all\.persist\)\)/.test(fsrc) && /s\.rising\.fullNoFc <= 0\.8 \* s\.rising\.persist/.test(fsrc),
    'trend forecast: the horizon exception is per dam and documented (only Fall Creek: ≤ 10 % overall loss when rising limbs win by ≥ 20 %, also without forecast inputs)');
  const rating = { xs: [1000, 1010, 1020], ys: [0, 10000, 30000] }, flat = TF.pool(rating, 1005, 1200, { t: [0, HR], v: [1200, 1200], lo: [1200, 1200], hi: [1200, 1200] });
  const up = TF.pool(rating, 1005, 0, { t: [0, HR, 2 * HR], v: [12100, 12100, 12100], lo: [12100, 12100, 12100], hi: [12100, 12100, 12100] });
  check(flat.v[1] === 1005 && up.v[0] === 1005 && Math.abs(up.v[2] - (1005 + 2 * 12100 * 3600 / 43560 / 1000)) < 0.01, 'trend forecast: pool line by mass balance (inflow = release: flat; 12,100 cfs for 2 h into 1,000 ac-ft/ft: +2 ft)');
  const beta = FT.ridge([[1, 2], [2, 1], [3, 4], [4, 3], [5, 6]], [5, 4, 11, 10, 17], 1e-9);
  check(Math.abs(beta[0] - 0) < 1e-6 && Math.abs(beta[1] - 1) < 1e-6 && Math.abs(beta[2] - 2) < 1e-6, 'trend forecast: the fit\'s ridge regression recovers y = x1 + 2 x2');
  const sbt = fs.readFileSync(path.join(__dirname, 'scripts', 'schedule-backtest.js'), 'utf8'), ssc = fs.readFileSync(path.join(__dirname, 'scripts', 'schedule-scorecard.js'), 'utf8');
  check(/opts\.fcHist === 'trend' && !EN\.FEEDS\[c\]\) fcH = trendSeries\(c, t0, x\.inflow\)/.test(sbt) && /if \(l\.coefTrain\) \{ l\.coef = l\.coefTrain;/.test(sbt) && /trendop: \{ fcHist: 'trend', operable: true \}, persop: \{ operable: true \}/.test(ssc),
    'trend forecast: the schedule replay can run on the simulated trend forecast (fitted on 2014–2022 only), with a no-forecast run beside it');
  const pf = path.join(__dirname, 'data', 'trendfc', 'params.json');
  if (fs.existsSync(pf)) {
    const P = JSON.parse(fs.readFileSync(pf, 'utf8')), codes = Object.keys(P.projects);
    check(codes.length >= 10 && codes.every((c) => TF.CODES.indexOf(c) >= 0) && codes.every((c) => { const o = P.projects[c]; return TF.LEADS.indexOf(o.horizon) >= 0 || o.horizon === 0; }) &&
      codes.every((c) => TF.LEADS.every((L) => !P.projects[c].leads[L] || (P.projects[c].leads[L].coef.length === P.feats.length + 1 && P.projects[c].leads[L].band[0] <= 0 && P.projects[c].leads[L].band[1] >= 0))) && P.feats.every((id) => TF.FEATS.some((f) => f.id === id)),
      'trend forecast: params.json for the modelled dams (coefficients per lead in the module\'s feature order, bands around 0, horizon a scored lead or none)');
  }
}

// ---- Trend line (js/trendfc.js): trend card pool + inflow strip, Compare dam panels ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const tfp = new Function('esc', app.slice(app.indexOf('  function tfPath(f, x, y, tag) {'), app.indexOf('  // Legend text from the model\'s basis')) + 'return tfPath;')((x) => x);
  const svg = tfp({ t: [0, 1, 2], v: [10, 12, 14], lo: [10, 11, 12], hi: [10, 13, 16] }, (t) => t * 10, (v) => 100 - v, 'trend');
  check(/<path class="tf-band" d="M0\.0 90\.0L10\.0 87\.0L20\.0 84\.0L20\.0 88\.0L10\.0 89\.0L0\.0 90\.0Z"\/><path class="tf-line" d="M0\.0 90\.0L10\.0 88\.0L20\.0 86\.0"\/><text class="tf-tag" x="23\.0" y="89\.0">trend<\/text>/.test(svg) &&
    idx.indexOf('js/trendfc.js') > idx.indexOf('js/poolfc.js') && idx.indexOf('js/trendfc.js') < idx.indexOf('js/app.js') &&
    /H\.basinDir\(\) \+ 'trendfc\/params\.json/.test(app) && /H\.trendfc\.forecast\(pr, p\.code, d\.inflow, inp\.rain, Date\.now\(\)/.test(app) && /H\.trendfc\.pool\(inp\.rating, el\.v, f\.release, f\)/.test(app) && /o\.t\[j\] > now - DAY/.test(app) &&
    /tf: res && fz && !long \? trendFor\(e, projData\(e\)\) : null/.test(app) && /if \(M\.tf && M\.tf\.pool && M\.tf\.pool\.t\.length > 1\) s \+= tfPath\(M\.tf\.pool, x, y, 'trend'\);/.test(app) &&
    /label: 'Trend inflow', t: tfs\.t, v: tfs\.v, lo: tfs\.lo, hi: tfs\.hi, cls: 'st-trend', fc: true, trend: true/.test(app) && /if \(l\.trend\) \{ svg \+= tfPath\(l, x, y, 'trend'\); return; \}/.test(app) &&
    /'Trend: recent rise \+ rain fallen, to \+' \+ M\.tf\.horizon \+ ' h; ' \+ TF_TIP/.test(app) && /TF_TIP = 'rain \+ slope model, tested 2023–26'/.test(app) && /trendForecast: function \(id\)/.test(app) &&
    /flowsTf: st\.range !== '30d' && H\.trend && H\.trend\.trendForecast \? tfOn\(/.test(cmp) && /<g class="cp-tf"><title>Trend inflow/.test(cmp) &&
    /\.tf-line \{ fill: none; stroke: #b7a3dc; stroke-width: 1\.4; stroke-dasharray: 2 3;/.test(css) && /\.tf-band \{ fill: rgba\(183, 163, 220, 0\.13\);/.test(css),
    'trend line: js/trendfc.js on the trend card (the pool line with its band, release held at the 24-h mean outflow as the pool forecast; the inflow strip\'s trend inflow) and on Compare\'s dam flow strips; lilac short dashes, a faint band, a tiny "trend" tag at the end; legend "trend, to +N h" with the model on hover; none where js/trendfc.js gives none (FAL / DET / GPR, unmodelled or stale)');
}

// ---- Trend line anchored at the latest inflow reading (the model starts from its 3-h mean) ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), HR = 3600e3, T0 = 1.8e12;
  const A = new Function('HOUR', app.slice(app.indexOf('  function tfAnchor(f, last, ease) {'), app.indexOf('  function trendFor(p, d) {')) + 'return tfAnchor;')(HR);
  const f = { t: [0, 1, 2, 3, 4, 6].map((h) => T0 + h * HR), v: [1000, 1100, 1200, 1300, 1400, 1600], lo: [1000, 1050, 1100, 1150, 1200, 1300], hi: [1000, 1150, 1300, 1450, 1600, 1900], horizon: 6 };
  const up = A(f, { t: T0 + 0.5 * HR, v: 1600 }), dn = A(f, { t: T0, v: 400 }), e3 = A(f, { t: T0, v: 400 }, 3);
  check(up.v[0] === 1600 && up.t[0] === T0 + 0.5 * HR && up.lo[0] === 1600 && up.hi[0] === 1600 && up.v[1] === 1100 + 500 && up.v[3] === 1300 + 300 && up.v[5] === 1600 &&
    up.lo[1] === 1050 + 500 && up.hi[3] === 1450 + 300 && up.raw === f && f.v[0] === 1000 && dn.v[0] === 400 && dn.v[3] === 1000 && dn.v[5] === 1600 && e3.v[1] === 700 && e3.v[3] === 1300 &&
    A(A(f, { t: T0, v: 400 }).raw, { t: T0, v: 900 }).v[0] === 900 && A(f, null) === f &&
    /if \(f\) f = tfAnchor\(f, li\);/.test(app) && /tfAnchor\(M\.tf\.raw \|\| M\.tf, lastPt\(sd\.lines\.filter\(function \(l\) \{ return l\.cls === 'st-in' && !l\.fc; \}\)\[0\]\)\)/.test(app) &&
    /var E = \(ease \|\| f\.horizon \|\| 3\) \* HOUR/.test(app) && /trendAnchor: tfAnchor/.test(app) && /tfOn\(H\.trend\.trendForecast\(site\.e\.id\), slice\(src\.inflow, a, now\)\)/.test(cmp),
    'trend line: starts exactly at the latest plotted inflow reading (the strip\'s own line, Compare\'s own line; the pool line from the latest reading, so it starts at the pool with no kink); the offset from the model\'s 3-h mean eased out linearly over the forecast\'s horizon (band too), reaching the model\'s own value at the horizon');
}

// ---- Trend line: the release of the dam above (LOP <- HCR …) and its issued schedule ahead go into js/trendfc.js ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), HR = 3600e3, NOW = Date.now(), T0 = Math.floor(NOW / HR) * HR - 24 * HR;
  const src = app.slice(app.indexOf('  function tfUpstream(code) {'), app.indexOf('  function trendFor(p, d) {'));
  const mk = (sched, out) => new Function('H', 'HOUR', 'outOf', 'projData', 'SCHED', 'schedProject', src + 'return tfUpstream;')(
    { trendfc: { UP: { LOP: 'HCR' } }, projects: [{ code: 'HCR' }] }, HR, (d) => d, () => out, { doc: sched ? { schedule: { t0: T0 } } : null }, () => (sched ? { profile: sched } : null));
  const out = { t: [NOW - 80 * HR, NOW - 2 * HR, NOW - HR, NOW + HR], v: [9, 800, 850, 999] };
  const a = mk([700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 700, 1500, 1500], out)('LOP'), b = mk(null, out)('LOP');
  check(a && a.t[0] === NOW - 2 * HR && a.v[0] === 800 && a.v[1] === 850 && a.t[2] > NOW - HR && a.t[2] === T0 + 24 * HR && a.v[a.v.length - 1] === 1500 &&
    b && b.t.length === 2 && mk(null, out)('CGR') === null && mk(null, { t: [], v: [] })('LOP') === null &&
    /H\.trendfc\.forecast\(pr, p\.code, d\.inflow, inp\.rain, Date\.now\(\), up \|\| gg \? \{ upstream: up \|\| undefined, gauge: gg \|\| undefined \} : undefined\)/.test(app) &&
    /if \(!up && \/\^\(DEX\|BCL\|FOS\)\$\/\.test\(p\.code\)\) return null;/.test(app) && /trendUpstream: tfUpstream/.test(app) && /<b>Trend line\.<\/b>.*suggested schedule, which is not the USACE plan/.test(fs.readFileSync(path.join(__dirname, 'js', 'views', 'docs.js'), 'utf8')) && /f\.release != null && !\/\^\(DEX\|BCL\)\$\/\.test\(p\.code\) \? H\.trendfc\.pool\(/.test(app),
    'trend line: the release of the dam above (H.trendfc.UP: LOP <- HCR, DEX <- LOP, BCL <- DET, FOS <- GPR) goes to js/trendfc.js as opts.upstream: its outflow over the last 72 h, then the issued schedule\'s hourly profile after the newest reading; the re-regulating pools (DEX / BCL / FOS) draw a trend only with it, and DEX / BCL (held in their power pool) only the inflow trend, no pool line; the Docs page says the schedule ahead is this site\'s suggestion, not the USACE plan');
}

// ---- Power BI demo (demo/powerbi, scripts/demo-export.js -> data/demo on the branch `data`) ----
console.log('power bi demo');
{
  const sdir = path.join(__dirname, 'demo', 'powerbi'), ddir = path.join(__dirname, 'data', 'demo'), DX = require('./scripts/demo-export.js'), MS = require('./demo/powerbi/measures.js');
  const tabs = Object.keys(DX.TABLES), rd = (f) => fs.readFileSync(f, 'utf8');
  check(tabs.length === 14 && DX.RELS.length === 20 && DX.RELS.every(([ft, fc, tt, tc]) => DX.TABLES[ft][fc] && DX.TABLES[tt][tc] && /^dim_/.test(tt)), 'demo: 14 tables, 20 fact-to-dimension relationships on existing columns');
  const names = MS.map((m) => m.name), dax = rd(path.join(sdir, 'measures.dax')), pq = rd(path.join(sdir, 'power-query.m')), tv = rd(path.join(sdir, 'model-tmdl-view.tmdl'));
  check(MS.length === 43 && new Set(names).size === names.length && MS.every((m) => DX.TABLES[m.table] && m.doc && m.expr) &&
    MS.every((m) => (m.expr.match(/\[([^\]]+)\]/g) || []).every((ref) => { const n = ref.slice(1, -1); return names.indexOf(n) >= 0 || tabs.some((t) => DX.TABLES[t][n] && m.expr.indexOf(t + ref) >= 0); })) &&
    names.every((n) => dax.indexOf('\n' + n + ' =\n') >= 0),
  'demo: 43 named, documented measures; every [reference] is a measure or a column of the table it names; all in measures.dax');
  const URL = 'https://pioneermushrooms.github.io/willamette-hydro/data/demo/';
  check(pq.indexOf('// BaseUrl\n"' + URL + '" meta [IsParameterQuery=true') === 0 && (pq.match(/^\/\/ /gm) || []).length === tabs.length + 1 &&
    tabs.every((t) => pq.indexOf('\n// ' + t + '\nlet\n    Source = Csv.Document(Web.Contents(BaseUrl, [RelativePath = "' + t + '.csv"])') >= 0) &&
    /^createOrReplace\n/.test(tv) && !/^\s*\/\/\//m.test(tv) && tv.indexOf('expression BaseUrl = "' + URL + '"') >= 0 && tabs.every((t) => tv.indexOf('\n\ttable ' + t + '\n') >= 0 && tv.indexOf('[RelativePath = "' + t + '.csv"]') >= 0) &&
    names.every((n) => tv.indexOf("measure '" + n.replace(/'/g, "''") + "' =") >= 0 || tv.indexOf('measure ' + n + ' =') >= 0) && (tv.match(/\n\trelationship /g) || []).length === 20,
  'demo: power-query.m = the BaseUrl parameter + one web query per table, each headed by its name only (pastable in one go); the TMDL-view script creates the BaseUrl parameter, every table (RelativePath, refreshable in the service), every measure and the 20 relationships, with no /// lines');
  const NE = require('./scripts/demo-features.js').newestEval;
  check(NE(['eval-2026.json', 'ref-2026.json.gz', 'eval-2031.json', 'eval-2027.json', 'eval-x.json']) === 'eval-2031.json' && NE(['ref-2026.json.gz']) === null && NE([]) === null && NE(null) === null,
    'demo: the inflow-check feature row reads the newest data/inflowcheck/eval-YYYY.json present, whatever the current year');
  check(DX.SOURCES.every((s) => s[3]) && DX.SOURCES.filter((s) => s[2] === 'hindsight').every((s) => /not achievable/.test(s[3])) && DX.METRICS.every((m) => m[5] && m[6]), 'demo: every source has an honesty label (hindsight = not achievable) and every metric names its evidence and period');
  const wf = rd(path.join(__dirname, '.github', 'workflows', 'demo-export.yml')), pg = rd(path.join(__dirname, '.github', 'workflows', 'pages.yml'));
  check(/name: Power BI demo data/.test(wf) && /commit-data\.sh "demo: Power BI tables" data\/demo/.test(wf) && /--replay/.test(wf) && /cron:/.test(wf) && /- 'Power BI demo data'/.test(pg), 'demo: weekly workflow commits data/demo to the data branch (monthly with the daily replay); Pages redeploys after it');
  const html = rd(path.join(__dirname, 'demo', 'index.html'));
  check(/fetch\('\.\.\/data\/demo\/summary\.json'/.test(html) && /Where USACE did better/.test(html) && /Prototype — not validated/.test(html), 'demo: the one-pager reads the published summary.json (embedded copy offline), labels itself a prototype and keeps "Where USACE did better"');
  // Against the data branch, when exported locally (data/demo is generated, not on main).
  if (fs.existsSync(path.join(ddir, 'summary.json'))) {
    const bad = [];
    tabs.forEach((t) => { const f = path.join(ddir, t + '.csv'); if (!fs.existsSync(f)) { bad.push(t + ' missing'); return; }
      const lines = rd(f).trim().split('\n'), hd = lines[0].split(','), want = Object.keys(DX.TABLES[t]);
      if (hd.join(',') !== want.join(',')) { bad.push(t + ' header'); return; }
      const step = Math.max(1, Math.floor(lines.length / 500));
      for (let i = 1; i < lines.length; i += step) { const cells = lines[i].match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '')); want.forEach((c, k) => { const v = cells[k], ty = DX.TABLES[t][c]; if (v === '' || v == null) return;
        if ((ty === 'num' && !/^-?\d+(\.\d+)?(e-?\d+)?$/.test(v)) || (ty === 'int' && !/^-?\d+$/.test(v)) || (ty === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v))) bad.push(t + '.' + c + '=' + v); }); } });
    const S = JSON.parse(rd(path.join(ddir, 'summary.json'))), fm = rd(path.join(ddir, 'fact_feature_metrics.csv'));
    // summary.json may come from an earlier demo-export run than this code (published weekly): any label it has used is accepted.
    const TF_LABELS = ['upcoming', 'validated prototype, not yet live', 'validated prototype, live on the site since 2026-12-27'];
    check(!bad.length && TF_LABELS.indexOf(S.trendForecast) >= 0 && (S.trendForecast === 'upcoming' || fs.existsSync(path.join(__dirname, 'data', 'trendfc', 'params.json'))) && S.features.length === 19 && S.features.every((f) => f.metrics.length) && /,289,177,USACE recorded,days,lower,/.test(fm),
      'demo: every published CSV matches its header and Power Query types (sampled); every feature has evidence or counts; the flood con is in the feature table; the trend forecast counts only once its backtest is on the data branch' + (bad.length ? ' — ' + bad.slice(0, 5).join(', ') : ''));
    const O = JSON.parse(rd(path.join(__dirname, 'data', 'schedule', 'scorecard-operable.json'))).windows['WY2015-2026'], rows = DX.scorecardRows();
    const v = (loc, m, s) => (rows.filter((x) => x.window === 'WY2015-2026' && x.location_id === loc && x.metric_id === m && x.source_id === s)[0] || {}).value;
    check(v('LOP', 'min_flow_met', 'engine_operable') === O.dams.LOP.minimumMet.gefs && v('ALBANY_MAIN', 'mainstem_min_met', 'engine_operable') === O.basin.albanyMinimumMet.gefs &&
      v('salem', 'flood_action_days', 'usace') === O.points.salem.actionDays.usace && v('salem', 'flood_action_days', 'engine_operable') === O.points.salem.actionDays.gefs,
    'demo: fact_scorecard copies the operable scorecard (Lookout Point minimum, Albany, Salem flood days)');
    if (fs.existsSync(path.join(__dirname, 'data', 'schedule', 'trend-replay.json'))) {
      const TR = JSON.parse(rd(path.join(__dirname, 'data', 'schedule', 'trend-replay.json'))).windows['2015-2026'], tv = (s) => (rows.filter((x) => x.window === 'Trend replay 2015-2026' && x.location_id === 'ALL_POINTS' && x.metric_id === 'flood_action_days' && x.source_id === s)[0] || {}).value;
      check(tv('engine_trend') === TR.actionDays.trend && tv('engine_noforecast') === TR.actionDays.noForecast && tv('usace') === TR.actionDays.usace && DX.SOURCES.some((x) => x[0] === 'engine_trend' && /simulated forecast \(trend model\)/.test(x[1]) && x[2] === 'simulation'),
        'demo: the trend-model schedule replay is in fact_scorecard, labelled "simulated forecast (trend model)" (a simulation, not hindsight)');
    }
  }
}

// ---- Trend line: Fall Creek's measured inflow gauge (USGS 14150800 Winberry Creek) in the USGS batch and to js/trendfc.js ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), dsrc = fs.readFileSync(path.join(__dirname, 'js', 'data.js'), 'utf8');
  const D = require('./js/data.js'), fal = D.projects.filter((p) => p.code === 'FAL')[0];
  const g = new Function(app.slice(app.indexOf('  function tfGauge(p, d) {'), app.indexOf('  function trendFor(p, d) {')) + 'return tfGauge;')();
  const one = g({ inGages: ['a'] }, { inGages: { a: { t: [1, 2, 3], v: [10, null, 30] } } }), two = g({ inGages: ['a', 'b'] }, { inGages: { a: { t: [1, 2, 3], v: [10, 20, 30] }, b: { t: [2, 3], v: [5, 6] } } });
  check(JSON.stringify(D.INFLOW_GAGES) === '{"FAL":["14150800"]}' && fal.inGages[0] === '14150800' && D.usgsSites().indexOf('14150800') >= 0 &&
    JSON.stringify(one) === '{"t":[1,3],"v":[10,30]}' && JSON.stringify(two) === '{"t":[2,3],"v":[25,36]}' && g({}, {}) === null && g({ inGages: ['a'] }, { inGages: { a: null } }) === null &&
    /snap\.projects\[p\.id\]\.inGages = p\.inGages\.reduce/.test(dsrc) && /if \(!p\.gage && !p\.lake && !p\.inGages\) return;/.test(app) && /bi\[g\] = H\.spliceSeries\(ai\[g\], bi\[g\], keepFrom\)/.test(app),
    'trend line: Fall Creek\'s inflow gauge (USGS 14150800, Winberry Creek near Lowell) is fetched with the other USGS gauges, kept across refreshes, summed on shared readings and passed to js/trendfc.js as opts.gauge (FAL draws a trend only with it)');
}

// ---- Feed banner: USACE not responding (no forebay reading at all) vs USACE delayed ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  check(/down = cwNew == null && \(cw\.failed > 0 \|\| !!\(hs && hs\.down\)\);/.test(app) && /var hs = H\.http && H\.http\.status \? H\.http\.status\(\) : null/.test(app) &&
    /<b>USACE data not responding' \+ \(since != null \? ' since ' \+ esc\(stamp\(since\)\) : ''\) \+ '<\/b>/.test(app) && !/stamp\(hs\.since\)/.test(app) && /\} else if \(bn\) \{\n\s+bn\.hidden = !lag;/.test(app),
    'feed banner: when USACE gives no forebay reading at all (its requests fail, or js/data.js\'s circuit breaker is open), "USACE data not responding since …" with pools from USGS lake gages; otherwise the delayed banner as before');
}

// ---- Outage banner time: from the alerts run's record (glance.json feeds.usace.since), else the newest USACE reading ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), NOW = Date.now();
  const src = app.slice(app.indexOf('  var FEEDS = { doc: null, at: 0 };'), app.indexOf('  function renderFeed() {'));
  const mk = (doc, projData) => { const F = new Function('H', 'renderFeed', src + 'FEEDS.doc = arguments[2]; FEEDS.at = Date.now(); return outageSince;');
    return F({ projects: [{ id: 'lop', series: { elev: {}, out: {}, rule: {} } }], latest: (x) => (x && x.t.length ? { t: x.t[x.t.length - 1], v: x.v[x.v.length - 1] } : null) }, () => {}, doc)({ projects: { lop: projData } }); };
  const rec = '2026-12-29T07:00:00.000Z', pd = { out: { t: [NOW - 9 * 3600e3], v: [1] }, rule: { t: [NOW + 864e5], v: [1] } };
  check(mk({ usace: { ok: false, since: rec } }, pd) === Date.parse(rec) && mk({ usace: { ok: true, since: null } }, pd) === NOW - 9 * 3600e3 && mk(null, pd) === NOW - 9 * 3600e3 &&
    mk(null, { rule: { t: [NOW + 864e5], v: [1] } }) === null && /H\.basinDir\(\) \+ 'glance\.json/.test(src),
    'outage banner: "since" is glance.json feeds.usace.since (the alerts run), else the newest USACE reading the page holds (not the rule curve), else no time — never the browser\'s first failure');
}

// ---- Dock calculator: gage height ⇄ flow, the ramp rate in force now (with its cfs at the current stage), auto ramp ----
{
  const RA = require('./js/ramps.js'), A = require('./js/assistant.js'), asrc = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8');
  const sm = RA.stage({ xs: [1, 2, 3, 4, 5, 6, 8, 10], ys: [100, 400, 900, 1600, 2500, 3600, 6400, 10000] }, 0), day = Date.UTC(2026, 6, 10, 19), night = Date.UTC(2026, 6, 10, 8);
  const dexD = A.rampNowFor(RA, 'DEX', 1200, 'down', day, sm), dexN = A.rampNowFor(RA, 'DEX', 1200, 'down', night, sm), want = Math.round(1200 - sm.flow(sm.stage(1200) - 0.2)), wantN = Math.round(1200 - sm.flow(sm.stage(1200) - 0.1));
  const hcrU = A.rampNowFor(RA, 'HCR', 400, 'up', day, sm), lop = A.rampNowFor(RA, 'LOP', 1200, 'down', day, sm);
  check(dexD.text === '0.2 ft/hr' && dexD.cfs === want && dexN.text === '0.1 ft/hr' && dexN.cfs === wantN && /night rate/.test(dexN.tip) && /WFOP 2026 MFW-4/.test(dexD.tip) &&
    hcrU.text === '200 cfs/hr' && hcrU.cfs === 200 && lop.unrestricted && lop.below === 'DEX' && A.rampNowFor(RA, 'COT', 400, 'up', day, sm).none && A.rampNowFor(RA, 'DEX', 1200, 'down', day, null).needRating && A.rampNowFor(RA, 'DEX', '', 'down', day, sm) === null &&
    A.rampStep(1100, '', 80, 'down') === 1020 && A.rampStep(1100, 1050, 80, 'down') === 1050 && A.rampStep(400, 500, 200, 'up') === 500 && A.rampStep(400, '', 200, 'up') === 600 && A.rampStep(50, '', 80, 'down') === 0 &&
    /data-c="gh" aria-label="Gage height"/.test(asrc) && /data-c="gq" aria-label="Flow at the gage"/.test(asrc) && /if \(from === 'gh'\) b\.value = Math\.round\(sm\.flow\(v\)\); else a\.value = /.test(asrc) &&
    /h = 'Ramp set at ' \+ esc\(name\(rd\.below\)\)/.test(asrc) && !/as-rps/.test(asrc),
    'dock calculator: gage height ⇄ flow through the below-dam USGS rating; "Ramp 0.2 ft/hr ≈ ' + want + ' cfs" — the ft limit\'s cfs equivalent at the current stage from the rating (day / night by the clock, rule on hover); Auto ramp steps Current flow by it, not past the desired flow; peaking dams "Ramp set at" the re-regulating dam');
}
// ---- History during a CWMS outage: 7-day saved snapshot, USGS fill before the first USACE reading, Compare note ----
{
  const app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), HR = 3600e3;
  const ub = new Function(app.slice(app.indexOf('  function usgsBefore(s, usgs) {'), app.indexOf('  function withUsgsFill(snap) {')) + 'return usgsBefore;')();
  const cw = { t: [10 * HR, 11 * HR], v: [5, 6], usgsFrom: 11 * HR }, us = { t: [8 * HR, 9 * HR, 9.9 * HR, 10 * HR], v: [1, 2, 3, 4] }, f = ub(cw, us);
  check(JSON.stringify(f.t) === JSON.stringify([8 * HR, 9 * HR, 10 * HR, 11 * HR]) && JSON.stringify(f.v) === '[1,2,5,6]' && f.usgsUntil === 10 * HR && f.usgsFrom === 11 * HR && cw.t.length === 2 &&
    ub(cw, null) === cw && ub(cw, { t: [10 * HR], v: [1] }) === cw && ub(null, us) === null &&
    /d\.pool = usgsBefore\(H\.continueWith\(d\.elev, p\.lake \? d\.lake : null\), p\.lake \? d\.lake : null\);/.test(app) &&
    /trimSnap\(snap, Date\.now\(\) - H\.SETTINGS\.historyDays \* DAY\)/.test(app) && /if \(s\.length >= 2e6\) s = JSON\.stringify\(\{ savedAt: Date\.now\(\), snap: trimSnap\(snap, Date\.now\(\) - SNAP_KEEP\) \}\);/.test(app) &&
    /var gapTo = !longR && cwf && \(el0 == null \|\| el0 > a \+ 2 \* HOUR\)/.test(cmp) && /USACE history unavailable<\/text>/.test(cmp) && /<g class="cp-gap"><title>USACE history unavailable before /.test(cmp),
    'CWMS outage: the browser keeps the full 7-day window (24 h if too big), USGS lake / below-dam gage readings fill in before the first USACE reading, and Compare marks "USACE history unavailable" where USACE history is missing while CWMS is failing');
}

// ---- Rain card: the picked earlier forecast's AR from the archive (data/fcst-log/ar) as an outline ----
{
  global.self = global.self || global; global.HYDRO = global.HYDRO || {};
  const WV = require('./js/views/weather.js'), wx = fs.readFileSync(path.join(__dirname, 'js', 'views', 'weather.js'), 'utf8'), c = 1.8e12;
  WV._st.arRows = [{ b: 'rogue', cycle: c, t0: c, h: { ecmwf: [1] } }, { b: 'willamette', cycle: c, t0: c, h: { ecmwf: [300], gfs: [200] } }, { b: 'willamette', cycle: c + 6 * 3600e3, t0: c, h: { ecmwf: [9] } }];
  const hit = WV._arRun({ cycle: c }), miss = WV._arRun({ cycle: c - 6 * 3600e3 });
  WV._st.arRows = undefined;
  check(hit && hit.h.ecmwf[0] === 300 && miss === null && WV._arRun(null) === null &&
    /F\.getGz\('data\/fcst-log\/ar\/' \+ mo \+ '\.jsonl\.gz'\)\.then\(null, function \(\) \{ return \[\]; \}\)/.test(wx) && /'<path class="wx-arrun" d="'/.test(wx) &&
    /arPast \? '<tspan class="wx-arrl"> · outline: ' \+ esc\(rk\.name\) \+ ' forecast<\/tspan>' : '<tspan class="wx-arna"> · past AR not archived yet/.test(wx),
    'rain card: a picked earlier forecast draws that model cycle\'s AR proxy (data/fcst-log/ar, this basin) as an amber outline over today\'s; "past AR not archived yet" only for cycles the archive lacks');
}

// ---- Dock calculator: Auto ramp sets the target (Desired flow) to one step from Current flow ----
{
  const asrc = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8'), ar = asrc.slice(asrc.indexOf('  function autoRamp(dir) {'), asrc.indexOf('  // "RO 2.10 ft ×2"'));
  check(!/data-c="q"\]'\)\.value = /.test(ar) && /p\.querySelector\('\[data-c="qd"\]'\)\.value = rampStep\(get\('q'\), '', r\.cfs, dir\);/.test(ar) && /calcNow\(\);/.test(ar) && !/st\.rampQ|st\.rampN/.test(asrc) && !/ · next <b>/.test(asrc),
    'dock calculator: Auto ramp sets Desired flow to Current flow ∓ one allowed ramp step (always from Current flow, not stacked), so the gate result is for that step; Current flow stays as entered');
}

// ---- High / low flow period (js/ramps.js period()) and the dock calculator's period tag ----
{
  const RA = require('./js/ramps.js'), A = require('./js/assistant.js'), asrc = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8');
  const jan = Date.UTC(2027, 0, 15, 20), jul = Date.UTC(2026, 6, 15, 20), oct31 = Date.UTC(2026, 10, 1, 6, 59), nov1 = Date.UTC(2026, 10, 1, 8, 1), apr30 = Date.UTC(2027, 4, 1, 6, 59), may1 = Date.UTC(2027, 4, 1, 8, 1);
  const P = (code, i) => RA.period(code, i), base = { release: 800, inflow6h: 900, pool: 700, target: 700 };
  const rel = P('DEX', Object.assign({}, base, { release: 3000, t: jul })), inf = P('DEX', Object.assign({}, base, { inflow6h: 3200, t: jul })), pool = P('DEX', Object.assign({}, base, { pool: 703.1, t: jan }));
  const edge = (t) => P('HCR', { release: 500, inflow6h: 500, pool: 1450, target: 1448, t: t }).period;
  check(RA.RULES.HCR.threshold === 2000 && rel.period === 'high' && rel.why === 'release' && inf.why === 'inflow' && Math.abs(inf.over - 3200) < 1e-9 && pool.why === 'pool' && Math.abs(pool.over - 3.1) < 1e-9 &&
    P('DEX', Object.assign({}, base, { pool: 703.1, t: jul })).period === 'low' && P('DEX', Object.assign({}, base, { pool: 701, t: jan })).period === 'low' &&
    edge(oct31) === 'low' && edge(nov1) === 'high' && edge(apr30) === 'high' && edge(may1) === 'low' &&
    P('DEX', { release: 800, inflow6h: null, pool: 700, target: 700, t: jan }).unsure === true && P('DEX', { release: 800, inflow6h: null, pool: null, target: null, t: jan }).unsure === true &&
    P('DEX', { release: null, inflow6h: 3500, pool: null, target: null, t: jan }).unsure === false && P('DEX', Object.assign({}, base, { t: jul })).unsure === false && P('DEX', { release: 800, inflow6h: 900, pool: null, target: null, t: jul }).unsure === false &&
    P('LOP', base) === null && RA.POOL_OF.DEX === 'LOP' &&
    RA.limit('DEX', 800, 'up', jul, null, { period: 'high' }).regime === 'high' && RA.limit('DEX', 800, 'up', jul, null, { period: 'high' }).cfs === 500 && RA.limit('DEX', 3500, 'down', jul, null, { period: 'low' }).regime === 'low' && RA.limit('DEX', 3500, 'down', jul, null).regime === 'high' &&
    A.periodText(rel, null) === 'High-flow period · release 3,000 ≥ 3,000' && A.periodText(inf, null) === 'High-flow period · inflow 3,200 ≥ 3,000' && A.periodText(pool, null, 'Lookout Point') === 'High-flow period · Lookout Point pool +3.1 ft over target' &&
    A.periodText(P('DEX', Object.assign({}, base, { t: jul })), null) === 'Low-flow period' && A.periodText(P('DEX', { release: 800, inflow6h: null, pool: 700, target: 700, t: jan }), null) === 'Low-flow period ?' && A.periodText(rel, 'low') === 'Low-flow period · set by hand' &&
    /pc = byC\(RA\.POOL_OF\[code\] \|\| code\)/.test(asrc) && /rampNowFor\(RA, code, q, 'down', Date\.now\(\), sm \|\| null, per\)/.test(asrc) && /rampNowFor\(RA, code, q, 'up', Date\.now\(\), sm \|\| null, per\)/.test(asrc) && /Working interpretation; WFOP \/ SEIS don\\'t define it exactly/.test(asrc) && /data-c="flip"/.test(asrc),
    'ramp period: high if release or 6-h inflow ≥ the threshold (Hills Creek 2,000), or 1 Nov – 30 Apr with the pool > governing target + 1 ft (Dexter: Lookout Point); else low, unsure when inputs are missing; ramps.limit / profile follow it (high-flow bands below the threshold too); the calculator tags it above the ramp line with ⇄ to flip');
}

// ---- Dock calculator: − ramp / + ramp (both directions, the chosen period, day / night) ----
{
  const RA = require('./js/ramps.js'), A = require('./js/assistant.js'), asrc = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8');
  const sm = RA.stage({ xs: [1, 2, 3, 4, 5, 6, 8, 10], ys: [100, 400, 900, 1600, 2500, 3600, 6400, 10000] }, 0), night = Date.UTC(2026, 6, 10, 8), day = Date.UTC(2026, 6, 10, 19);
  const hd = A.rampNowFor(RA, 'HCR', 1000, 'down', night, sm, 'low'), hu = A.rampNowFor(RA, 'HCR', 1000, 'up', night, sm, 'low'), hdD = A.rampNowFor(RA, 'HCR', 1000, 'down', day, sm, 'low');
  const want = Math.round(1000 - sm.flow(sm.stage(1000) - 0.1)), huH = A.rampNowFor(RA, 'HCR', 1000, 'up', day, sm, 'high'), cot = A.rampNowFor(RA, 'COT', 500, 'up', day, sm, 'low');
  check(hd.text === '0.1 ft/hr' && hd.cfs === want && hdD.text === '0.2 ft/hr' && hu.text === '200 cfs/hr' && hu.cfs === 200 && huH.text === '500 cfs/hr' &&
    A.rampStep(1000, '', hd.cfs, 'down') === 1000 - want && A.rampStep(1000, '', hu.cfs, 'up') === 1200 && cot.none === true && A.rampNowFor(RA, 'LOP', 500, 'up', day, sm, 'low').unrestricted &&
    /data-c="auto" data-dir="' \+ dir \+ '"/.test(asrc) && /\(dir === 'up' \? '\+' : '−'\) \+ '<\/button>'/.test(asrc) && /'No published ' \+ dir \+ '-ramp limit'/.test(asrc) &&
    /btn\(rd\.unrestricted \? null : rd, 'down'\) \+ btn\(rd\.unrestricted \? null : ru, 'up'\)/.test(asrc) && /autoRamp\(b\.getAttribute\('data-dir'\) === 'up' \? 'up' : 'down'\)/.test(asrc) && /rampStep\(get\('q'\), '', r\.cfs, dir\);/.test(asrc),
    'dock calculator: − / + set Desired flow to Current flow − one down-step / + one up-step (the chosen period, day / night; Hills Creek low-flow: down 0.1 ft/hr ≈ ' + want + ' cfs at night vs up 200 cfs/hr, 500 in the high-flow period); + disabled "No published up-ramp limit" (Cottage Grove; both at the peaking dams); always from Current flow');
}

// ---- Dock calculator: "= inflow"; the calculator icon on Compare cards and the trend recorder ----
{
  const A = require('./js/assistant.js'), asrc = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8'), cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8');
  const within = A.matchInflow(1200, 1340, 245, 200), up = A.matchInflow(1200, 2100, 245, 200), dn = A.matchInflow(1200, 600, 245, 200), noCap = A.matchInflow(500, 900, 83, null);
  check(within.target === 1340 && !within.clamped && up.target === 1400 && up.clamped && up.inflow === 2100 && dn.target === 955 && dn.clamped && noCap.target === 900 && !noCap.clamped && A.matchInflow(1200, null, 245, 200) === null &&
    /'Inflow ' \+ mi\.inflow\.toLocaleString\('en-US'\) \+ ': one step max → '/.test(asrc) && /'Target = inflow '/.test(asrc) && /'No inflow'/.test(asrc) && /data-c="match"/.test(asrc) && /aria-label=\"Target = inflow\">=in<\/button>/.test(asrc) && /inBox\('qd', 'cfs', 'Desired flow'\) \+ '<span class=\"as-rb\" data-c=\"rbtn\"><\/span><\/div>'/.test(asrc) && asrc.indexOf('data-c=\"ramp\" hidden') < asrc.indexOf('as-eq as-net') && asrc.indexOf('data-c=\"per\" hidden') < asrc.indexOf('as-eq as-net') && (asrc.match(/data-c=\"ramp\" hidden/g) || []).length === 1 && /rb\.innerHTML = btn\(/.test(asrc) && /calc\.querySelector\('\[data-c=\"rbtn\"\]'\)\.addEventListener\('click'/.test(asrc) &&
    /function siteInflow\(code, meanOnly\)/.test(asrc) && /var inf = siteInflow\(code, true\);/.test(asrc) && /api\.openCalc = openCalc; api\.calcSites = calcSites;/.test(asrc) && /if \(sel\.value !== code\) \{ sel\.value = code; sel\.dispatchEvent\(new Event\('change'\)\); \}/.test(asrc) &&
    /calcBtn\(s\)/.test(cmp) && /data-cp-calc="' \+ esc\(s\.e\.code\)/.test(cmp) && /H\.assistant\.openCalc\(cb\.getAttribute\('data-cp-calc'\)\)/.test(cmp) && /s\.kind !== 'res'/.test(cmp) &&
    /'<h2>' \+ esc\(e\.name\) \+ calcIcon\(e\) \+ '<\/h2>/.test(app) && /data-calc-open="' \+ esc\(e\.code\)/.test(app) && /H\.assistant\.openCalc\(b\.getAttribute\('data-calc-open'\)\)/.test(app),
    'dock calculator: "= inflow" sets Desired flow to the inflow (6-h mean, else latest) or one allowed step toward it (1,200 → inflow 2,100: 1,400; → 600: 955; no published up limit: the inflow), disabled "No inflow"; the buttons [−] [+] [=in] sit right under the TARGET box, the ramp limits and the period just under the equation (no lower ramp row); a calculator icon on each dam\'s Compare card and by the trend recorder\'s title opens the calculator on that dam (gauges: none)');
}

// ---- River gauges: Long Tom at Monroe tracked; the NWS forecast on Compare river cards ----
{
  const cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), D = require('./js/data.js'), NW = require('./js/nwps.js'), TV = fs.readFileSync(path.join(__dirname, 'js', 'views', 'tools.js'), 'utf8');
  const rf = new Function(cmp.slice(cmp.indexOf('  function last(s) {'), cmp.indexOf('\n', cmp.indexOf('  function last(s) {')) + 1) + cmp.slice(cmp.indexOf('  function riverFc(g, key, obs, b) {'), cmp.indexOf('  // "Fcst crest')) + 'return riverFc;')();
  const T0 = 1.8e12, HR = 3600e3, g = { forecast: { issued: T0 - HR, t: [T0 - 2 * HR, T0 + 6 * HR, T0 + 12 * HR, T0 + 30 * HR, T0 + 60 * HR], flow: [900, 1100, null, 1500, 1600], stage: [3, 3.2, 3.4, 3.8, 4] } };
  const obs = { t: [T0 - HR, T0], v: [980, 1000] }, a = rf(g, 'flow', obs, T0 + 24 * HR), st = rf(g, 'stage', { t: [T0], v: [3.1] }, T0 + 24 * HR);
  const mon = D.stations.find((x) => x.id === 'longtom-monroe');
  check(a.t.join() === [T0, T0 + 6 * HR, T0 + 30 * HR].join() && a.v.join() === '1000,1100,1500' && a.issued === T0 - HR && st.v.join() === '3.1,3.2,3.4,3.8' && rf(null, 'flow', obs, T0) === null && rf({ forecast: { t: [T0 - HR], flow: [1], stage: [1] } }, 'flow', obs, T0 + HR) === null &&
    mon && mon.site === '14170000' && mon.short === 'MONROE' && mon.river === 'Long Tom' && 'longtom-monroe' in NW.LIDS && NW.LIDS['longtom-monroe'] === null && D.usgsSites().indexOf('14170000') >= 0 && /\['Long Tom', \['FRN'\], \['MONROE'\]\]/.test(TV) &&
    /rfc: rf \}/.test(cmp) && /'<path class="cp-rfc" d="'/.test(cmp) && /'Fcst crest ' \+ \(useFlow \? fmt\(pk\.flow\) \+ ' cfs' : fmt\(pk\.stage, 1\) \+ ' ft'\)/.test(cmp) && /' · action '/.test(cmp) && /cr\.hidden = !ct;/.test(cmp) && /data-cp-crest="' \+ k \+ '" hidden/.test(cmp),
    'river gauges: Long Tom at Monroe (USGS 14170000) tracked (no NWS forecast point); Compare river cards draw the NWS forecast dashed from the latest reading (its unit, not on 30 d) and one line "Fcst crest 1,600 cfs Fri 4 PM · action …" — nothing without a forecast');
}

// ---- Compare: River forecasts (compact table, collapsed summary, 7-day stage sparkline vs action / flood) ----
{
  const cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8'), NW = require('./js/nwps.js'), HR = 3600e3, DAYX = 24 * HR, now = Date.UTC(2027, 0, 1, 18);
  const src = cmp.slice(cmp.indexOf('  var RF_FRESH = 24 * HOUR'), cmp.indexOf('  // Open / closed as last set here'));
  const fc = (issued, st) => ({ issued, t: st.map((_, i) => now + i * 6 * HR), stage: st, flow: st.map((v) => v * 1000) });
  const nwps = {
    a: { gauge: { forecast: fc(now - 2 * HR, [10, 11, 12.6, 13, 12]), thresholds: { action: { stage: 12 }, minor: { stage: 15 } } } },
    b: { gauge: { forecast: fc(now - 30 * HR, [5, 20]), thresholds: { action: { stage: 12 } } } },
    c: { gauge: { forecast: fc(now - HR, [6, 5.6, 5.2, 5]), thresholds: { action: { stage: 12 } } } },
    d: { gauge: { forecast: fc(now - HR, [8, 9, 9.2, 9.1]), thresholds: { action: { stage: 10 }, minor: { stage: 14 } } } }, e: { gauge: null } };
  const stations = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, short: id.toUpperCase() + 'X', name: 'Gauge ' + id, river: id === 'c' ? 'North Santiam' : 'Willamette' }));
  const mk = (nw) => new Function('H', 'HOUR', 'DAY', 'live', 'last', 'fmt', 'esc', 'fCr', src + 'return { rfRows: rfRows, rfHTML: rfHTML, rfBlock: rfBlock, rfTrend: rfTrend, rfSpark: rfSpark };')(
    { stations, nwps: { forecastPeak: (g, t, d) => NW.forecastPeak(g, t, d) } }, HR, DAYX, () => ({ nwps: nw, snap: { stations: { a: { flow: { t: [now], v: [9000] } } } } }),
    (x) => (x && x.t.length ? { t: x.t[x.t.length - 1], v: x.v[x.v.length - 1] } : null), (v, d) => Number(v).toFixed(d || 0), (x) => String(x), { format: () => 'Sat 4 AM' });
  const R = mk(nwps), rows = R.rfRows(now), closed = R.rfBlock(rows, false, now, 'River forecasts', 'wil'), open = R.rfBlock(rows, true, now, 'River forecasts', 'wil'), sp = R.rfSpark(rows[0], now);
  const both = R.rfHTML(rows, () => false, now), wilOnly = R.rfHTML(rows.filter((r) => r.reg === 'wil'), () => false, now);
  check(rows.map((r) => r.key).join() === 'AX,DX,CX' && rows[0].level === 'act' && rows[0].trend === 'rising' && rows[2].trend === 'falling' && R.rfTrend({ t: [now, now + HR], stage: [5, 5.2] }, now) === 'steady' &&
    /<b>River forecasts<\/b> <span>2 rising · <b class="rf-act">1 to action<\/b><\/span> <i aria-hidden="true">▸<\/i>/.test(closed) && !/cp-rf-tab/.test(closed) &&
    /<span>Gauge<\/span><span>Now<\/span><span>Forecast peak \(next 7 d\)<\/span><span>When<\/span><span>Forecast vs flood levels<\/span>/.test(open) && /9,000|9000 cfs/.test(open) && /13000 cfs <i class="cp-rf-dv">\(\+4000\)<\/i>/.test(open) && /class="rf-act"/.test(open) && /↑<span> rising<\/span>/.test(open) &&
    /class="cp-rf-ln cp-rf-act"/.test(sp) && /class="cp-rf-ln"/.test(sp) && /class="cp-rf-th cp-rf-act"/.test(sp) && />act 12<\/text>/.test(sp) && />fld 15<\/text>/.test(sp) && /class=\"cp-rf-th cp-rf-flood\"/.test(sp) && ((s1) => !/cp-rf-th cp-rf-flood/.test(s1) && /class=\"cp-rf-tl cp-rf-dim\"[^>]*>fld 14 ↑<\/text>/.test(s1) && /class=\"cp-rf-th cp-rf-act\"/.test(s1))(R.rfSpark(rows[1], now)) && ((s2) => /class=\"cp-rf-tl cp-rf-dim\"[^>]*>act 12 ↑<\/text>/.test(s2) && !/cp-rf-th/.test(s2))(R.rfSpark(rows[2], now)) && /class="cp-rf-dl"/.test(sp) &&
    R.rfHTML([], () => true, now) === '' && mk({}).rfRows(now).length === 0 && rows.find((r) => r.key === 'CX').reg === 'san' && rows.find((r) => r.key === 'AX').reg === 'wil' &&
    /<h3 class="cp-rf-t">River forecasts<\/h3><div class="cp-rf-blk" data-cp-rf-reg="wil">.*data-cp-rf-toggle="wil"[^>]*><b>Willamette<\/b> <span>2 rising · <b class="rf-act">1 to action<\/b>.*<div class="cp-rf-blk" data-cp-rf-reg="san">.*<b>Santiam<\/b> <span>none rising · none to action<\/span>/.test(both) && !/data-cp-rf-reg="san"/.test(wilOnly) &&
    /'<div class="cp-top"><div class="cp-top-l"><div class="cp-bar cp-cgrid">'/.test(cmp) && /'<div class="cp-top-r"><div class="cp-rf" data-cp-rf hidden><\/div><\/div><\/div>'/.test(cmp) && /localStorage\.getItem\(RF_KEY \+ ':' \+ reg\)/.test(cmp) &&
    /\.cp-top \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/.test(css) && /@media \(max-width: 900px\) \{ \.cp-top \{ grid-template-columns: 1fr; \} \}/.test(css) && /@container \(max-width: 620px\)/.test(css) &&
    /\.chip \{\n[^}]*border-radius: 5px;/.test(css) &&
    /el\.hidden = !html;/.test(cmp) && /st\.sites = ordered\(st\.sites\.concat\(rk\)\); saveSites\(\); render\(\);/.test(cmp) && /data-cp-rf-toggle/.test(cmp) && /rows\.some\(function \(r\) \{ return r\.level; \}\)/.test(cmp) &&
    !/#3ec98a/.test(css.slice(css.indexOf('/* Compare: River forecasts'), css.indexOf('body.cp-kiosk .cp-rf'))) && /\.cp-rf-ln\.cp-rf-act \{ stroke: var\(--amber\);/.test(css) && /body\.cp-kiosk \.cp-rf \{ display: none; \}/.test(css),
    'compare: River forecasts in two region blocks (Willamette, Santiam; a region without a fresh forecast dropped), right of the selections (stacked ≤ 900 px); square-ish chips (5 px); gauges with a fresh NWS forecast (last 24 h), closest to action first; one summary line ("2 rising · 1 to action ▸") that opens a compact table with labeled columns (Gauge · Now · Forecast peak (next 7 d) with +/− and ↑↓ · When · a 7-day stage line scaled to its own forecast: gray, amber above action, red above flood; act / fld dashed lines only inside the range or ≤ 20 % above its top, else an edge label "act 12 ↑"; each level faint gray while the peak is below 80 % of it; day ticks); open by default only when a gauge reaches action; no green; hidden when none; a row shows its card');
}

// ---- Scorecard: opens on the latest complete year ----
{
  const scs = fs.readFileSync(path.join(__dirname, 'js', 'views', 'scorecard.js'), 'utf8');
  const dy = new Function(scs.slice(scs.indexOf('  function defaultYear(j) {'), scs.indexOf('  function getJSON(f) {')) + 'return defaultYear;')();
  const S = (o) => { const sm = {}; Object.keys(o).forEach((y) => { sm[y] = { days: o[y] }; }); return { years: Object.keys(o).map(Number), summary: sm }; };
  check(dy(S({ 2024: 366, 2025: 365, 2026: 344 })) === 2025 && dy(S({ 2024: 366, 2025: 365, 2026: 365 })) === 2026 && dy(S({ 2024: 366, 2025: 365, 2026: 365, 2027: 0 })) === 2026 &&
    dy(S({ 2024: 365, 2025: 300 })) === 2024 && dy(S({ 2025: 200, 2026: 10 })) === 2025 && dy(S({ 2026: 100 })) === 2026 && dy({ years: [] }) === undefined &&
    /: defaultYear\(j\);/.test(scs) && !/j\.years\[j\.years\.length - 2\] \|\| j\.years\[0\]/.test(scs),
    'scorecard: opens on the latest complete year (its summary covers every day to 31 Dec, leap years 366), else the year before the last — not blindly the second-to-last (2027 with no scored day yet opens 2026, not 2025)');
}

// ---- Compare: a tight flow axis; one right edge for every card, the longest forecast among them (≤ 16 d) ----
{
  const cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), HR = 3600e3, DAYX = 24 * HR, now = Date.UTC(2027, 0, 2, 18);
  const C = new Function(cmp.slice(cmp.indexOf('  var FLOW_PAD = 0.10;'), cmp.indexOf('  // ---- Drawing ----')) + 'return { _flowRange: flowRange, _flowSc: flowSc, _outOfRange: outOfRange };')();
  const r1 = C._flowRange([3180, 3200, 3215, 3190]), r2 = C._flowRange([800, 2400]), r3 = C._flowRange([40, 45, null, NaN]), r4 = C._flowRange([]);
  const sp1 = 0.1 * (3180 + 3200 + 3215 + 3190) / 4;
  const f1 = C._flowSc([7000, 7900], [16500]), f2 = C._flowSc([15000, 17000], [16500]);
  check(Math.abs((r1.hi - r1.lo) - sp1 * 1.2) < 1e-6 && Math.abs((r1.lo + r1.hi) / 2 - 3197.5) < 1e-9 && r1.lo > 2800 &&
    Math.abs(r2.lo - (800 - 1600 * 0.1)) < 1e-9 && Math.abs(r2.hi - (2400 + 1600 * 0.1)) < 1e-9 && Math.abs((r3.hi - r3.lo) - 120) < 1e-9 && r4.lo === 0 && r4.hi === 100 &&
    !f1.inRef && f1.hi < 16500 && f2.inRef &&
    !/Math\.min\(0, Math\.min\.apply\(null, mv\)\)/.test(cmp) && /\[\]\.concat\(S\.flowsIn \? S\.flowsIn\.v : \[\], S\.flowsOut \? S\.flowsOut\.v : \[\], S\.flowsTf \? S\.flowsTf\.v : \[\]\) : S\.sub\.v;/.test(cmp) &&
    (() => { const o = C._outOfRange({ t: [1, 2, 3, 4], v: [1000, 6000, 5800, 700] }, 900, 1500); return o.up.t === 2 && o.up.v === 6000 && o.dn.t === 4 && o.dn.v === 700; })() &&
    C._outOfRange({ t: [1], v: [1000] }, 900, 1500).up === null && /clipMarks\(S\.flowsFc, mlo, mhi, x, my0, D\.FH, 'cp-clip-fc'\)/.test(cmp) &&
    /rivQ \? flowSc\(S\.main\.v, refVals\)/.test(cmp) && /clipMarks\(S\.rfc, sc\.lo, sc\.hi, x, top, D\.PH, 'cp-clip-rfc'\)/.test(cmp) &&
    /var ph0 = res \? 80 : 96, fh0 = res \? 64 : 38, fk = res \? 0\.38 : 0\.12;/.test(cmp) && /var rivQ = !res && S\.unit === 'cfs', sc = rivQ \? flowSc\(/.test(cmp) &&
    /Math\.max\(0, Math\.min\(1, 1 - \(v - mlo\) \/ \(mhi - mlo\)\)\) \* D\.FH/.test(cmp),
    'compare: the flow axis is tight to the OBSERVED flow in the past window (and a dam\'s trend line), 10 % padding, at least max(100 cfs, 10 % of the mean), never forced to 0; the NWRFC inflow / NWS river forecast is clipped at the edge with "↑ 5,800" / "↓ 900" where it leaves; a river\'s action line joins only when it falls inside; a dam\'s flow chart takes ~40 % of the plot');
  const src = cmp.slice(cmp.indexOf('  var FC_FAR = 16 * DAY;'), cmp.indexOf('  function compute() {'));
  const mk = (st0, pfEnd) => new Function('DAY', 'st', 'SITES', 'live', 'H', src + 'return fcEnd;')(DAYX, st0,
    { DEX: { kind: 'res', e: { id: 'dex', code: 'DEX' } }, FOS: { kind: 'res', e: { id: 'fos', code: 'FOS' } } }, () => ({}), { trend: { poolForecast: () => ({ t: [now, now + pfEnd * DAYX] }) } });
  const ifc = { projects: { DEX: { t: [now, now + 10 * DAYX] }, FOS: { t: [now, now + 20 * DAYX] } } };
  check(mk({ range: '7d', sites: ['DEX'], fcIn: true, ifc: ifc }, 3)(now) === now + 3 * DAYX && mk({ range: '7d', sites: ['DEX', 'FOS'], fcIn: true, ifc: ifc }, 3)(now) === now + 3 * DAYX &&
    mk({ range: '30d', sites: ['DEX'], fcIn: true, ifc: ifc }, 3)(now) === null && mk({ range: '3d', sites: ['DEX'], fcIn: true, ifc: { projects: {} } }, 18)(now) === now + 16 * DAYX &&
    /st\.win\[0\], st\.win\[1\]/.test(cmp) && /a = st\.win\[0\], b = st\.win\[1\];/.test(cmp),
    'compare: one right edge for all cards (st.win) — the longest pool or NWS river forecast among them, capped at 16 d; the ~9-day NWRFC inflow forecast does not stretch it (its line stops at the edge); not on 30 d for dams');
}

// ---- Fish: day / night for the ramp-rate cutoffs (js/assistant.js sunState / sunText / sunRing; js/ramps.js sun) ----
{
  const A = require('./js/assistant.js'), RA = require('./js/ramps.js'), HR = 3600e3, as = fs.readFileSync(path.join(__dirname, 'js', 'assistant.js'), 'utf8'), css = fs.readFileSync(path.join(__dirname, 'css', 'style.css'), 'utf8');
  const fmt = (t) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(t);
  const noonJan = Date.UTC(2027, 0, 2, 20), sJan = RA.sun(noonJan), dJan = A.sunState(RA, noonJan), tJan = A.sunText(dJan, fmt);
  const soon = A.sunState(RA, sJan.set - 18 * 60e3), tSoon = A.sunText(soon, fmt);
  const lateJan = Date.UTC(2027, 0, 3, 7), nJan = A.sunState(RA, lateJan), tN = A.sunText(nJan, fmt);          // 11 PM PST
  const early = Date.UTC(2027, 0, 2, 13), nE = A.sunState(RA, early);                                              // 5 AM PST
  const noonJul = Date.UTC(2027, 6, 2, 19), dJul = A.sunState(RA, noonJul), tJul = A.sunText(dJul, fmt);
  const rise = RA.sun(noonJul).rise, tR = A.sunText(A.sunState(RA, rise - 29 * 60e3), fmt);
  check(fmt(sJan.rise) === '7:51 AM' || /^7:[45]\d AM$/.test(fmt(sJan.rise)), 'fish sun: Jan sunrise near 7:50 AM over the basin (' + fmt(sJan.rise) + ')');
  check(dJan.day && dJan.fry && dJan.night && dJan.next.kind === 'sunset' && dJan.next.t === sJan.set && dJan.frac > 0.4 && dJan.frac < 0.6 && !dJan.soon &&
    tJan.line === 'Day · sunset ' + fmt(sJan.set) && tJan.line2 === 'night rate all day (fry)' && /night rate, 0\.1 ft\/hr/.test(tJan.tip) && /1 Jan to 31 Mar the night rate applies all day \(fry\)/.test(tJan.tip) && tJan.cls === 'is-day' &&
    soon.soon && soon.mins === 18 && tSoon.line === 'sunset in 18 min' && tSoon.cls === 'is-day is-soon' &&
    !nJan.day && nJan.next.kind === 'sunrise' && nJan.next.t === RA.sun(lateJan + 24 * HR).rise && nJan.start === RA.sun(lateJan).set && tN.line === 'Night · sunrise ' + fmt(nJan.next.t) && tN.cls === 'is-night' &&
    !nE.day && nE.next.t === RA.sun(early).rise && nE.start === RA.sun(early - 24 * HR).set && nE.frac > 0.5 &&
    dJul.day && !dJul.fry && !dJul.night && tJul.line2 === '' && /day rate, 0\.2 ft\/hr/.test(tJul.tip) && tR.line === 'sunrise in 29 min' && A.sunState(RA, rise - 31 * 60e3).soon === false &&
    /class="as-sg"/.test(A.sunRing(dJan)) && /class="as-mg"/.test(A.sunRing(nJan)) && A.sunState(null, noonJan) === null &&
    /<span class="as-sun" data-as-sun><\/span><\/button>/.test(as) && /paintSun\(\); setInterval\(paintSun, 60000\);/.test(as) && /data-as="chat"/.test(as) &&
    /var sn = \/flood season\/\.test\(rd\.tip \|\| ''\) \? null : sunState\(RA, Date\.now\(\)\);/.test(as) && /sn\.fry \? 'night rate \(fry\)' : sn\.night \? 'night' : 'day'/.test(as) &&
    /\.as-fish\.is-night > svg:first-child \{ filter: brightness\(0\.72\)/.test(css) && /\.as-sunl\.is-soon b \{ color: var\(--amber\); \}/.test(css) && typeof RA.frySeason === 'function',
    'fish: a sun by day / moon at night on an arc over the bubble (how far through the day or night), "Day · sunset 4:41 PM" / "Night · sunrise 7:47 AM", amber "sunset in 18 min" within 30 min; 1 Jan – 31 Mar "night rate all day (fry)"; the hover names the down-ramp limit in force (day 0.2 / night 0.1 ft/hr); the calculator\'s ramp line says day / night from the same state; the fish still opens the chat');
}

// ---- Compare / recorder: the chart reaches the end of the forecasts on every range ----
{
  const cmp = fs.readFileSync(path.join(__dirname, 'js', 'views', 'compare.js'), 'utf8'), app = fs.readFileSync(path.join(__dirname, 'js', 'app.js'), 'utf8'), HR = 3600e3, DAYX = 24 * HR, now = Date.UTC(2027, 0, 2, 18);
  const src = cmp.slice(cmp.indexOf('  var FC_FAR = 16 * DAY;'), cmp.indexOf('  function compute() {'));
  const mk = (range, sites) => new Function('DAY', 'st', 'SITES', 'live', 'H', src + 'return fcEnd;')(DAYX, { range, sites },
    { HARRISBURG: { kind: 'riv', e: { id: 'h' } }, MONROE: { kind: 'riv', e: { id: 'm' } }, LOP: { kind: 'res', e: { id: 'lop' } } },
    () => ({ nwps: { h: { gauge: { forecast: { t: [now - HR, now + 7 * DAYX] } } }, m: { gauge: null } } }), { trend: { poolForecast: () => ({ t: [now, now + 3 * DAYX] }) } });
  const right = (range, sites) => Math.max(range === '30d' ? now + 2 * HR : now + DAYX, mk(range, sites)(now) || 0);
  check(['24h', '3d', '7d', '30d'].every((r) => right(r, ['HARRISBURG']) === now + 7 * DAYX) && right('3d', ['LOP']) === now + 3 * DAYX && right('30d', ['LOP']) === now + 2 * HR &&
    right('3d', ['MONROE']) === now + DAYX && right('7d', ['LOP', 'HARRISBURG']) === now + 7 * DAYX &&
    /st\.win = \[now - rangeH\(\) \* HOUR, Math\.max\(st\.range === '30d' \? now \+ 2 \* HOUR : now \+ DAY, fe \|\| 0\)\];/.test(cmp) && /var rf = riverFc\(nw, flow \? 'flow' : 'stage', flow \|\| stage, b\);/.test(cmp) &&
    /H\.trend\.poolForecast\(site\.e\.id, now \+ FC_FAR\)/.test(cmp) && /class="cp-rfc-pk"/.test(cmp) && /var fcEnd = now \+ 16 \* 24 \* HOUR;/.test(app),
    'compare: the right edge = max(the range\'s usual look-ahead, the end of the shown forecasts) — a river\'s 7-day NWS forecast shows whole on 24 h / 3 d / 7 d / 30 d; a dam\'s pool forecast to its end (not on 30 d); no forecast: the usual look-ahead; the recorder draws the whole NWS forecast on every range');
}

// ---- MCP server tools (mcp/tools.js; offline, against this checkout's data; no npm packages needed) ----
console.log('mcp');
OFFLINE_ASYNC.push(require('./mcp/test.js').run(check));

// ---- Chat Worker (worker/; mocks only: no network, no Cloudflare, no OpenAI) ----
console.log('chat worker');
OFFLINE_ASYNC.push(import('./worker/test.mjs').then((m) => m.run(check)));
