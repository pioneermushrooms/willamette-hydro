#!/usr/bin/env node
/*
 * Builds the rain fixture for the pool-forecast hindcast from Open-Meteo responses (probe output, JSON lines
 * { api, from, to, data: { CODE: { t0, step, v: { var: [...] } } } }) -> data/poolfc/rain-fixture.json.gz:
 *   { CODE: { t0, step (ms, 6 h), p0 (in per 6 h, lead 0), p1..p4 (as forecast 1–4 days before), fz (ft), temp (°F),
 *     era5 (in, reanalysis, if fetched) } }
 * p0..p4 from Open-Meteo's previous-runs API (precipitation, precipitation_previous_day1..4): what the forecast said
 * N days before the time it is valid for — an honest hindcast input. Freezing level: Open-Meteo returns it in FEET when
 * precipitation_unit=inch (values ~3,000–12,000 in Oregon winters), so it is stored as is.
 *   node scripts/poolfc-rain.js LINES.jsonl
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const OUT = path.join(__dirname, '..', 'data', 'poolfc', 'rain-fixture.json.gz');

function build(lines) {
  const out = {}, put = (c, t0, step, key, arr) => {
    const o = out[c] || (out[c] = { t0: null, step, series: {} });
    const s = o.series[key] || (o.series[key] = {});
    arr.forEach((v, i) => { if (v != null) s[t0 + i * step] = v; });
  };
  lines.forEach((r) => {
    const map = r.api === 'era5' ? { precipitation: 'era5' } : { precipitation: 'p0', precipitation_previous_day1: 'p1', precipitation_previous_day2: 'p2', precipitation_previous_day3: 'p3', precipitation_previous_day4: 'p4', freezing_level_height: 'fz', temperature_2m: 'temp' };
    Object.keys(r.data).forEach((c) => { const d = r.data[c]; Object.keys(map).forEach((k) => { if (d.v[k]) put(c, d.t0, d.step, map[k], k === 'freezing_level_height' ? d.v[k].map((x) => (x == null ? null : Math.round(x))) : k === 'temperature_2m' ? d.v[k].map((x) => (x == null ? null : Math.round(x * 10) / 10)) : d.v[k]); }); });
  });
  const doc = {};
  Object.keys(out).forEach((c) => {
    const o = out[c], keys = Object.keys(o.series), ts = new Set();
    keys.forEach((k) => Object.keys(o.series[k]).forEach((t) => ts.add(+t)));
    const all = Array.from(ts).sort((a, b) => a - b), t0 = all[0], n = Math.round((all[all.length - 1] - t0) / o.step) + 1, d = { t0, step: o.step };
    keys.forEach((k) => { const a = new Array(n).fill(null); Object.keys(o.series[k]).forEach((t) => { a[Math.round((+t - t0) / o.step)] = o.series[k][t]; }); d[k] = a; });
    doc[c] = d;
  });
  return doc;
}
function load(file) { return JSON.parse(zlib.gunzipSync(fs.readFileSync(file || OUT)).toString()); }

if (require.main === module) {
  const lines = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const doc = build(lines);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, zlib.gzipSync(JSON.stringify(doc), { level: 9 }));
  console.log('wrote ' + OUT + ' (' + Math.round(fs.statSync(OUT).size / 1024) + ' KB): ' + Object.keys(doc).map((c) => c + ' ' + doc[c].p0.length + ' steps').join(', '));
}
module.exports = { build, load, OUT };
