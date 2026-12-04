#!/usr/bin/env node
/*
 * Daily Lookout Point release / Dexter inflow estimates for past years (Trend Recorder "Past years").
 * A year of 15-min data is too heavy for the browser, so the daily values are published as files:
 *
 *   node scripts/build-outflowest.js 2024 2025 2026     build these calendar years
 *   node scripts/build-outflowest.js current            this year (and last year during January)
 *
 *   data/outflowest/YYYY.json   { year, built, days: ['YYYY-MM-DD' …],            USGS days, 00:00–24:00 PST
 *                                 lopEst, lopReported, lopDiff,                      cfs; diff = estimate − reported
 *                                 dexInEst, dexInUsace, dexInDiff }                  null where a day has no value
 *   data/outflowest/index.json  { years: [YYYY …] }
 * Estimates: js/outflowcheck.js build() — best LOP release = USGS 14150000 below Dexter + Dexter storage change −
 * local inflow between the dams; best DEX inflow = that + the local inflow above Dexter. Reported: USACE
 * LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV; USACE DEX inflow: DEX.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV.
 * Needs CWMS and USGS (blocked in cloud sessions): run from GitHub Actions (schedule-backtest.yml, monthly).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'outflowest');
const DAY = 864e5, HOUR = 3600e3;
const r0 = (v) => (v == null || !isFinite(v) ? null : Math.round(v));

// One year's file from build() rows (only that year's days). Pure (check.js).
function yearFile(year, rows, built) {
  const ys = String(year), rs = rows.filter((r) => r.day.slice(0, 4) === ys);
  const col = (f) => rs.map((r) => r0(f(r)));
  const diff = (a, b) => (a == null || b == null ? null : a - b);
  return {
    note: 'Daily means (cfs) on USGS days (00:00–24:00 PST). lopEst: best estimate of the Lookout Point release (USGS 14150000 below Dexter + Dexter storage change − local inflow); ' +
      'lopReported: USACE LOP.Flow-Out.Ave.1Hour.1Hour.CBT-REV; dexInEst: best Dexter inflow; dexInUsace: USACE DEX computed inflow; diff = estimate − USACE. Built by scripts/build-outflowest.js.',
    year: +year, built: built || null,
    days: rs.map((r) => r.day),
    lopEst: col((r) => r.bestLopOut), lopReported: col((r) => r.reported), lopDiff: col((r) => diff(r0(r.bestLopOut), r0(r.reported))),
    dexInEst: col((r) => r.bestDexIn), dexInUsace: col((r) => r.dexInUsace), dexInDiff: col((r) => diff(r0(r.bestDexIn), r0(r.dexInUsace)))
  };
}

// Raw CWMS series over a long window, fetched in 60-day pieces one after another (joined, no repeats).
async function cwmsRaw(H, name, unit, start, end) {
  const s = { t: [], v: [] };
  for (let a = start; a < end; a += 60 * DAY) {
    const b = Math.min(end, a + 60 * DAY);
    let p = null;
    for (let k = 0; k < 3 && !p; k++) { try { p = await H.fetchCwms({ name, unit }, a, b); } catch (e) { if (k === 2) throw e; await new Promise((r) => setTimeout(r, 3000)); } }
    for (let i = 0; i < p.t.length; i++) if (!s.t.length || p.t[i] > s.t[s.t.length - 1]) { s.t.push(p.t[i]); s.v.push(p.v[i]); }
  }
  return s;
}

function dvMap(j, site) {
  const out = {};
  ((j && j.value && j.value.timeSeries) || []).forEach((ts) => {
    if (ts.sourceInfo.siteCode[0].value !== site || ts.variable.variableCode[0].value !== '00060') return;
    (ts.values || []).forEach((b) => (b.value || []).forEach((p) => { const v = parseFloat(p.value); if (isFinite(v) && v > -999) out[String(p.dateTime).slice(0, 10)] = v; }));
  });
  return out;
}

async function buildYear(year) {
  const H = require('../js/data.js'), OC = require('../js/outflowcheck.js'), R = require('../js/ratings.js'), C = OC.CONFIG;
  const first = OC.dayStart(year + '-01-01'), last = Math.min(OC.dayStart((year + 1) + '-01-01'), OC.dayStart(OC.dayKey(Date.now())));
  const start = first - 2 * DAY, end = last + DAY;
  const days = []; for (let t = first; t < last; t += DAY) days.push(OC.dayKey(t));
  const sites = [C.dexo.site].concat(C.upstream.map((u) => u.site));
  const dvj = await H.usgsFetch({ sites, codes: ['00060'], daily: true, stat: '00003', start, end }, 90000);
  const dv = {}; sites.forEach((s) => { dv[s] = dvMap(dvj, s); });
  const def = Object.assign({ group: 'storage', code: 'DEX', source: 'cwms' }, R.cwmsDefs('storage', 'DEX')[0]);
  const rating = (await R.load(def)).data;
  const reported = await cwmsRaw(H, C.series.reported, 'cfs', start, end);
  const lopStor = await cwmsRaw(H, C.series.lopStor, 'ac-ft', start, end);
  const dexElev = await cwmsRaw(H, C.series.dexElev, 'ft', start, end);
  let dexIn = null; try { dexIn = await cwmsRaw(H, C.series.dexIn, 'cfs', start, end); } catch (e) { console.log('  DEX inflow: ' + e.message); }
  const rows = OC.build(days, { reported, lopStor, dexElev, dexRating: rating, dv, dexInUsace: dexIn && dexIn.t.length ? dexIn : null });
  console.log(year + ': ' + days.length + ' days; series points reported ' + reported.t.length + ', DEX elev ' + dexElev.t.length + ', DEX inflow ' + (dexIn ? dexIn.t.length : 0) + ', DEXO days ' + Object.keys(dv[C.dexo.site]).length);
  return yearFile(year, rows, new Date().toISOString().slice(0, 10));
}

async function main() {
  let years = process.argv.slice(2);
  if (!years.length) { console.log('usage: node scripts/build-outflowest.js <year …> | current'); return; }
  const now = new Date(Date.now() - 8 * HOUR);
  if (years[0] === 'current') years = now.getUTCMonth() === 0 ? [now.getUTCFullYear() - 1, now.getUTCFullYear()] : [now.getUTCFullYear()];
  fs.mkdirSync(DIR, { recursive: true });
  for (const y of years.map(Number)) {
    try {
      const f = await buildYear(y), n = (k) => f[k].filter((v) => v != null).length;
      console.log('  lopEst ' + n('lopEst') + ', lopReported ' + n('lopReported') + ', dexInEst ' + n('dexInEst') + ', dexInUsace ' + n('dexInUsace') + ' of ' + f.days.length + ' days');
      if (!n('lopEst') && !n('lopReported')) { console.log('  nothing to publish for ' + y); continue; }
      fs.writeFileSync(path.join(DIR, y + '.json'), JSON.stringify(f) + '\n');
    } catch (e) { console.log(y + ' failed: ' + e.message); }
  }
  const all = fs.readdirSync(DIR).map((f) => /^(\d{4})\.json$/.exec(f)).filter(Boolean).map((m) => +m[1]).sort();
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify({ years: all }) + '\n');
}

if (require.main === module) main().catch((e) => { console.log('failed: ' + e.message); process.exitCode = 1; });
module.exports = { yearFile, DIR };
