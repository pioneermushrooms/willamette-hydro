#!/usr/bin/env node
/*
 * History for the short-range trend forecast (js/trendfc.js, scripts/trendfc-fit.js): one calendar year per file of
 * hourly USACE computed inflow at the 13 dams, the releases of HCR / LOP / DET / GPR and the basin-mean hourly precipitation / temperature (Open-Meteo
 * archive, the js/weather.js basin points). Needs CWMS and the Open-Meteo archive (blocked in cloud sessions): run from
 * GitHub Actions (.github/workflows/trendfc-history.yml).
 *   node scripts/trendfc-history.js <year> [fromISO]     -> data/trendfc/hist-<year>.json.gz
 * Shape: { from, hours, note, inflow: { CODE: [cfs|null …] }, outflow: { HCR, LOP, DET, GPR: [cfs|null …] } (hourly mean
 *   release), rain: { CODE: [in|null …] }, temp: { CODE: [°F|null …] } }
 *   slot k = hour (from + k h − 1 h, from + k h]: inflow = mean of the computed inflow readings in the hour, rain = basin
 *   mean of the hour's precipitation ending at from + k h. The year runs Jan 1 to Jan 1 08:00Z (or to the current hour).
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const H = require('../js/data.js'), W = require('../js/weather.js');
const HOUR = 3600e3, DAY = 864e5, DIR = path.join(__dirname, '..', 'data', 'trendfc');
const CODES = ['HCR', 'LOP', 'FAL', 'CGR', 'BLU', 'FRN', 'COT', 'DOR', 'DET', 'GPR', 'DEX', 'BCL', 'FOS'];
const OUT_CODES = ['HCR', 'LOP', 'DET', 'GPR'];   // releases feeding a dam below (LOP, DEX, BCL, FOS): the trend's upstream input
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function raw(spec, a, b) {
  const s = { t: [], v: [] };
  for (let x = a; x < b; x += 30 * DAY) {
    const y = Math.min(b, x + 30 * DAY);
    let p = null;
    for (let k = 0; k < 3 && !p; k++) {
      try { p = await H.fetchCwms(spec, x, y); } catch (e) { if (k === 2) { console.log('  ' + spec.name + ' ' + new Date(x).toISOString().slice(0, 10) + ': ' + e.message); p = { t: [], v: [] }; } else await sleep(3000); }
    }
    for (let i = 0; i < p.t.length; i++) if (!s.t.length || p.t[i] > s.t[s.t.length - 1]) { s.t.push(p.t[i]); s.v.push(p.v[i]); }
  }
  return s;
}
function meanIn(s, t0, n) {
  const out = []; let k = 0;
  for (let i = 0; i < n; i++) {
    const h = t0 + i * HOUR; let sum = 0, m = 0;
    while (k < s.t.length && s.t[k] <= h - HOUR) k++;
    for (let j = k; j < s.t.length && s.t[j] <= h; j++) if (s.v[j] != null && isFinite(s.v[j])) { sum += s.v[j]; m++; }
    out.push(m ? Math.round(sum / m) : null);
  }
  return out;
}
async function getJson(url) {
  for (let k = 0; k < 4; k++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); console.log('  HTTP ' + r.status + ' ' + url.slice(0, 120)); } catch (e) { console.log('  ' + e.message); }
    await sleep(5000 * (k + 1));
  }
  throw new Error('failed: ' + url.slice(0, 160));
}
// Basin-mean hourly precipitation (in) and temperature (°F) on the slots.
async function weather(from, n) {
  const pts = [], owner = [];
  CODES.forEach((c) => W.BASINS[c].pts.forEach((p) => { pts.push(p); owner.push(c); }));
  const d0 = new Date(from - DAY).toISOString().slice(0, 10), d1 = new Date(Math.min(from + n * HOUR, Date.now() - 5 * DAY) + DAY).toISOString().slice(0, 10);
  const url = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + pts.map((p) => p[0]).join(',') + '&longitude=' + pts.map((p) => p[1]).join(',') +
    '&start_date=' + d0 + '&end_date=' + d1 + '&hourly=precipitation,temperature_2m&precipitation_unit=inch&temperature_unit=fahrenheit&timezone=GMT';
  const j = await getJson(url), arr = Array.isArray(j) ? j : [j];
  const rain = {}, temp = {}, cnt = {};
  CODES.forEach((c) => { rain[c] = new Array(n).fill(null); temp[c] = new Array(n).fill(null); cnt[c] = new Array(n).fill(0); });
  arr.forEach((loc, i) => {
    const c = owner[i], h = loc.hourly;
    h.time.forEach((ts, q) => {
      // Open-Meteo precipitation at time T is the sum over the hour before T: slot k ends at from + k h.
      const k = Math.round((Date.parse(ts + 'Z') - from) / HOUR);
      if (k < 0 || k >= n || h.precipitation[q] == null) return;
      rain[c][k] = (rain[c][k] || 0) + h.precipitation[q]; temp[c][k] = (temp[c][k] || 0) + (h.temperature_2m[q] || 0); cnt[c][k]++;
    });
  });
  CODES.forEach((c) => { for (let k = 0; k < n; k++) if (cnt[c][k]) { rain[c][k] = Math.round(rain[c][k] / cnt[c][k] * 1000) / 1000; temp[c][k] = Math.round(temp[c][k] / cnt[c][k] * 10) / 10; } });
  return { rain, temp };
}

(async () => {
  const year = +process.argv[2], fromISO = process.argv[3];
  let from = Date.UTC(year, 0, 1, 8); const to = Math.min(Date.UTC(year + 1, 0, 1, 8), Math.floor(Date.now() / HOUR) * HOUR);
  if (fromISO) from = Math.max(from, Date.parse(fromISO));
  const n = Math.round((to - from) / HOUR), out = { from, hours: n, note: 'Hourly USACE computed inflow, releases of the dams feeding another, and Open-Meteo archive basin rain / temperature (scripts/trendfc-history.js).', inflow: {}, outflow: {}, rain: {}, temp: {} };
  const w = await weather(from, n); out.rain = w.rain; out.temp = w.temp;
  for (const c of CODES) {
    const p = H.projects.find((x) => x.code === c);
    out.inflow[c] = meanIn(await raw(p.series.inflow, from - 2 * HOUR, to), from, n);
    const cnt = (a) => a.filter((v) => v != null).length;
    console.log(c + ': hours ' + n + ', inflow ' + cnt(out.inflow[c]) + ', rain ' + cnt(out.rain[c]) + ', total rain ' + out.rain[c].reduce((a, v) => a + (v || 0), 0).toFixed(1) + ' in');
  }
  for (const c of OUT_CODES) { const p = H.projects.find((x) => x.code === c); out.outflow[c] = meanIn(await raw(p.series.out, from - 2 * HOUR, to), from, n); console.log(c + ' release: ' + out.outflow[c].filter((v) => v != null).length); }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'hist-' + year + '.json.gz'), zlib.gzipSync(JSON.stringify(out), { level: 9 }));
})().catch((e) => { console.error(e); process.exit(1); });
