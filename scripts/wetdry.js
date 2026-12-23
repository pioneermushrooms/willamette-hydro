#!/usr/bin/env node
/*
 * Wet or dry year (js/wetdry.js) -> data/wetdry/latest.json, daily from .github/workflows/wetdry.yml.
 *   node scripts/wetdry.js            current water year (builds the normals first when data/wetdry/normals.json is missing)
 *   node scripts/wetdry.js --normals  rebuild the WY1991–2020 normals (precipitation and runoff curves)
 * Sources (blocked in cloud sessions: run from Actions): Open-Meteo archive (ERA5) at the js/weather.js basin points,
 * USGS daily means, NRCS AWDB (reservoir-inflow daily flow, SNOTEL SWE with its median, water supply forecasts).
 */
'use strict';
const fs = require('fs'), path = require('path');
const WD = require('../js/wetdry.js'), W = require('../js/weather.js');
const ROOT = path.join(__dirname, '..');
// --basin <id>: another basin's sub-basins (js/basins/<id>.js wetdry) -> data/<id>/wetdry/. Default: the Willamette.
const BI = process.argv.indexOf('--basin'), BASIN = BI > 0 ? process.argv[BI + 1] : null;
const CFG = BASIN && BASIN !== 'willamette' ? require('../js/basins/' + BASIN + '.js').wetdry : { name: 'Willamette above Salem', subs: WD.SUBS, allWsf: WD.ALL_WSF };
const DIR = BASIN && BASIN !== 'willamette' ? path.join(ROOT, 'data', BASIN, 'wetdry') : path.join(ROOT, 'data', 'wetdry'), NORMALS = path.join(DIR, 'normals.json'), OUT = path.join(DIR, 'latest.json');
const AWDB = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(180000) });
      if (r.status === 429 && k < 6) { await sleep(65000); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 120));
      return await r.json();
    } catch (e) { if (k >= 4) throw e; await sleep(5000 * (k + 1)); }
  }
}
const pacToday = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// Precipitation points of a sub-basin: the unique js/weather.js basin points of its projects.
function points(sub) {
  if (sub.pts) return sub.pts;   // other basins list their points
  const seen = {}, out = [];
  sub.projects.forEach((c) => W.BASINS[c].pts.forEach((p) => { const k = p.join(','); if (!seen[k]) { seen[k] = 1; out.push(p); } }));
  return out;
}
// Open-Meteo archive daily precipitation (in) at many points -> [{ day: v }] in the same order. 4 points a request.
async function precip(pts, from, to) {
  const out = [];
  for (let i = 0; i < pts.length; i += 4) {
    const b = pts.slice(i, i + 4);
    const j = await getJson('https://archive-api.open-meteo.com/v1/archive?latitude=' + b.map((p) => p[0]).join(',') + '&longitude=' + b.map((p) => p[1]).join(',') +
      '&start_date=' + from + '&end_date=' + to + '&daily=precipitation_sum&precipitation_unit=inch&timezone=America%2FLos_Angeles');
    (Array.isArray(j) ? j : [j]).forEach((x) => { const m = {}; x.daily.time.forEach((d, k) => { const v = x.daily.precipitation_sum[k]; if (v != null) m[d] = v; }); out.push(m); });
  }
  return out;
}
// Daily mean flow (cfs) at a runoff gauge -> { day: v }.
async function flow(g, from, to) {
  const m = {};
  if (g.src === 'usgs') {
    const j = await getJson('https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items?f=json&skipGeometry=true&limit=50000&monitoring_location_id=USGS-' + g.id +
      '&parameter_code=00060&statistic_id=00003&time=' + encodeURIComponent(from + '/' + to) + '&properties=time,value');
    (j.features || []).forEach((f) => { const v = +f.properties.value; if (isFinite(v)) m[String(f.properties.time).slice(0, 10)] = v; });
  } else {
    const j = await getJson(AWDB + 'data?stationTriplets=' + g.id + ':OR:USGS&elements=SRDOO&duration=DAILY&beginDate=' + from + '&endDate=' + to);
    ((j[0] && j[0].data && j[0].data[0] && j[0].data[0].values) || []).forEach((x) => { if (x.value != null) m[x.date.slice(0, 10)] = x.value; });
  }
  return m;
}

// Normals: everything (missing file or --normals), else only what the file lacks (a gauge or sub-basin added later).
async function buildNormals(old) {
  const from = WD.wyStart(WD.NORMAL_WYS[0]), to = WD.NORMAL_WYS[1] + '-09-30';
  const out = old || { period: 'WY' + WD.NORMAL_WYS[0] + '–' + WD.NORMAL_WYS[1], built: new Date().toISOString(), precip: {}, runoff: {} };
  let changed = !old;
  for (const s of CFG.subs) {
    if (!out.precip[s.code]) {
      const maps = await precip(points(s), from, to);
      out.precip[s.code] = WD.normalCurve(WD.meanByDay(maps), 'zero'); changed = true;
      console.log('normals precip', s.code, 'Oct–Sep mean', out.precip[s.code][364], 'in');
    }
    for (const g of s.runoff.filter((x) => !(x.id in out.runoff))) {
      changed = true;
      try {
        const c = WD.normalCurve(await flow(g, from, to), g.fill || 'prev');
        out.runoff[g.id] = c[364] != null ? c : null;
        console.log('normals runoff', g.id, g.name, c[364] != null ? Math.round(c[364] * WD.CFSDAY_KAF) + ' kaf/yr' : 'too few years');
      } catch (e) { out.runoff[g.id] = null; console.log('normals runoff', g.id, 'failed', e.message); }
    }
  }
  // Gauges no longer used are dropped.
  const ids = [].concat.apply([], CFG.subs.map((s) => s.runoff.map((g) => g.id)));
  Object.keys(out.runoff).forEach((id) => { if (ids.indexOf(id) < 0) { delete out.runoff[id]; changed = true; } });
  if (changed) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(NORMALS, JSON.stringify(out) + '\n'); }
  return out;
}

async function snow(triplets, today) {
  if (!triplets.length) return [];
  const j = await getJson(AWDB + 'data?stationTriplets=' + triplets.join(',') + '&elements=WTEQ&duration=DAILY&beginDate=' + addDays(today, -7) + '&endDate=' + today + '&centralTendencyType=MEDIAN');
  return (j || []).map((st) => {
    const v = ((st.data && st.data[0] && st.data[0].values) || []).filter((x) => x.value != null).pop();
    return v ? { triplet: st.stationTriplet, swe: v.value, median: v.median != null ? v.median : null, date: v.date.slice(0, 10) } : { triplet: st.stationTriplet, swe: null, median: null };
  });
}
// Latest NRCS forecast this water year: SRVO to Sep 30 at 50 % exceedance, from the newest issue (Apr–Sep when it has it).
async function forecasts(triplets, wy) {
  if (!triplets.length) return [];
  const j = await getJson(AWDB + 'forecasts?stationTriplets=' + triplets.join(',') + '&elementCodes=SRVO&beginPublicationDate=' + WD.wyStart(wy) + '&endPublicationDate=' + wy + '-09-30');
  return (j || []).map((p) => {
    const xs = (p.data || []).filter((d) => d.forecastValues && d.forecastValues['50'] != null && d.periodNormal > 0 && (d.forecastPeriod || [])[1] === '09-30');
    xs.sort((a, b) => (a.publicationDate < b.publicationDate ? -1 : a.publicationDate > b.publicationDate ? 1 : (a.forecastPeriod[0] < b.forecastPeriod[0] ? 1 : -1)));
    const x = xs.pop();
    return x ? { triplet: p.stationTriplet, issued: x.publicationDate.slice(0, 10), period: x.forecastPeriod.join('–'), value: x.forecastValues['50'], normal: x.periodNormal } : null;
  }).filter(Boolean);
}

async function main() {
  let normals = null;
  try { normals = JSON.parse(fs.readFileSync(NORMALS, 'utf8')); } catch (e) { /* build below */ }
  normals = await buildNormals(process.argv.includes('--normals') ? null : normals);
  const now = Date.now(), today = pacToday(now), yesterday = addDays(today, -1), wy = WD.wyOf(yesterday), from = WD.wyStart(wy);
  const subs = [], allGauges = [], allSnow = [];
  for (const s of CFG.subs) {
    const pm = WD.meanByDay(await precip(points(s), from, yesterday));   // today's archive value is partial
    const gauges = [];
    for (const g of s.runoff) {
      let m = null;
      try { m = await flow(g, from, today); } catch (e) { console.log('runoff', g.id, 'failed', e.message); }
      const ds = m ? Object.keys(m).sort() : [];
      console.log('runoff', g.id, ds.length + ' days', ds[0] || '-', '→', ds[ds.length - 1] || '-', 'missing', ds.length ? WD.dayIndex(ds[ds.length - 1]) + 1 - ds.length : '-');
      gauges.push({ id: g.id, byDay: m, normal: normals.runoff[g.id], fill: g.fill });
    }
    allGauges.push.apply(allGauges, gauges);
    let st = [];
    try { st = await snow(s.snotel, today); } catch (e) { console.log('snotel', s.code, 'failed', e.message); }
    allSnow.push.apply(allSnow, st);
    let fc = [];
    try { fc = await forecasts(s.wsf, wy); } catch (e) { console.log('forecast', s.code, 'failed', e.message); }
    const parts = { precip: WD.precipPart(pm, normals.precip[s.code], yesterday), runoff: WD.runoffPart(gauges, yesterday), swe: WD.swePart(st), wsf: WD.wsfPart(fc) };
    subs.push(Object.assign({ code: s.code, name: s.name, area: s.area }, WD.compose(parts), parts));
  }
  let fcAll = [];
  try { fcAll = await forecasts(CFG.allWsf, wy); } catch (e) { console.log('forecast (basin) failed', e.message); }
  const all = { precip: WD.weightedPrecip(subs), runoff: WD.runoffPart(allGauges, yesterday), swe: WD.swePart(allSnow), wsf: WD.wsfPart(fcAll) };
  const out = { generated: new Date(now).toISOString(), wy, today, normals: normals.period, thresholds: WD.THRESH,
    basin: Object.assign({ code: 'ALL', name: CFG.name }, WD.compose(all), all), subs };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
  [out.basin].concat(subs).forEach((b) => console.log(b.code.padEnd(4), String(b.verdict).padEnd(13), b.pct, '| precip', b.precip && b.precip.pct, '| runoff', b.runoff && b.runoff.pct, '| swe', b.swe && b.swe.pct + (b.swe && !b.swe.counted ? ' (early)' : ''), '| wsf', b.wsf && b.wsf.pct));
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { points };
