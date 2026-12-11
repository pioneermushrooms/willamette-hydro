#!/usr/bin/env node
/*
 * Typical flow range per site for the home map's moving river marks (one-time, rerun to refresh):
 *   data/geo/flowrange.json  { src, generated, ranges: { "<usgs site>": [p1, p99], "<DAM>": [p1, p99] (release),
 *                              "in:<DAM>": [p1, p99] (inflow) }, meta: { id: { from, to, n, src } } }
 * Gauges (every site in data/geo/gauges.json): USGS daily mean discharge (00060 / 00003) from 2011 on, Water Data API;
 * a site it cannot serve falls back to data/routing/hourly.json.gz (~4 years hourly).
 * Dams: USACE CWMS release and computed inflow, 6-hour values 2015 on, from data/scorecards/inputs/YYYY.json.gz.
 * Percentiles of the values above 0 (computed inflow dips below 0 at small pools), floored at 10 cfs so a log scale works.
 * Needs api.waterdata.usgs.gov (blocked in cloud sessions): run from GitHub Actions.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'data', 'geo', 'flowrange.json'), FROM = '2011-01-01', FLOOR = 10;
async function get(u) { for (let k = 0; ; k++) { try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 3) throw new Error(e.message); await new Promise((s) => setTimeout(s, 4000 * (k + 1))); } } }

// [p1, p99] of the positive values (nearest rank), floored; null with fewer than 100 values. Pure (check.js).
function range(vals) {
  const s = vals.filter((v) => v != null && isFinite(v) && v > 0).sort((a, b) => a - b);
  if (s.length < 100) return null;
  const q = (f) => s[Math.min(s.length - 1, Math.max(0, Math.round(f * (s.length - 1))))];
  const r = (v) => Math.max(FLOOR, v >= 1000 ? Math.round(v / 10) * 10 : Math.round(v));
  return [r(q(0.01)), r(q(0.99))];
}

async function daily(site) {
  const u = 'https://api.waterdata.usgs.gov/ogcapi/v0/collections/daily/items?f=json&skipGeometry=true&limit=50000&monitoring_location_id=USGS-' + site +
    '&parameter_code=00060&statistic_id=00003&time=' + encodeURIComponent(FROM + '/' + new Date().toISOString().slice(0, 10)) + '&properties=time,value';
  const j = await get(u), pts = (j.features || []).map((f) => ({ t: String(f.properties.time).slice(0, 10), v: +f.properties.value })).filter((p) => isFinite(p.v)).sort((a, b) => (a.t < b.t ? -1 : 1));
  return pts;
}

if (require.main === module) (async () => {
  const gauges = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'geo', 'gauges.json'), 'utf8')).gauges;
  const hourly = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'routing', 'hourly.json.gz'))).toString());
  const ranges = {}, meta = {};
  for (const site of Object.keys(gauges).sort()) {
    let pts = [];
    try { pts = await daily(site); } catch (e) { console.log('  ' + site + ' daily failed: ' + e.message); }
    let r = pts.length >= 365 ? range(pts.map((p) => p.v)) : null;
    if (r) meta[site] = { from: pts[0].t, to: pts[pts.length - 1].t, n: pts.length, src: 'USGS daily mean' };
    else {
      const h = hourly.sites[site], vals = h ? (Array.isArray(h) ? h : h.v || h.q || []) : [];
      r = range(vals);
      if (r) meta[site] = { from: new Date(hourly.from).toISOString().slice(0, 10), n: vals.filter((v) => v != null).length, src: 'routing hourly (data/routing/hourly.json.gz)' };
    }
    if (r) ranges[site] = r;
    console.log(site.padEnd(9), (gauges[site][2] || '').slice(0, 34).padEnd(35), r ? r.join(' – ') : 'none', meta[site] ? meta[site].src + ' ' + (meta[site].from || '') + ' n ' + meta[site].n : '');
  }
  const years = fs.readdirSync(path.join(ROOT, 'data', 'scorecards', 'inputs')).filter((f) => /^\d{4}\.json\.gz$/.test(f)).sort();
  const acc = {};
  years.forEach((f) => {
    const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'scorecards', 'inputs', f))).toString());
    Object.keys(d.projects || {}).forEach((c) => {
      const p = d.projects[c];
      [['', p.out], ['in:', p.inflow]].forEach(([k, s]) => { if (s && s.v) (acc[k + c] = acc[k + c] || []).push(...s.v); });
    });
  });
  Object.keys(acc).sort().forEach((k) => {
    const r = range(acc[k]);
    if (r) { ranges[k] = r; meta[k] = { from: years[0].slice(0, 4), to: years[years.length - 1].slice(0, 4), n: acc[k].length, src: 'USACE CWMS 6-hour ' + (k.startsWith('in:') ? 'computed inflow' : 'release') }; }
    console.log(k.padEnd(9), r ? r.join(' – ') : 'none');
  });
  const out = { src: 'p1 / p99 of flow (cfs, values above 0, floored at ' + FLOOR + '): USGS daily means ' + FROM.slice(0, 4) + '– (gauges), USACE CWMS 6-hour release / computed inflow ' + years[0].slice(0, 4) + '– (dams) (scripts/flowrange.js)',
    generated: new Date().toISOString().slice(0, 10), ranges, meta };
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  console.log('flowrange.json', Object.keys(ranges).length, 'ranges', (fs.statSync(OUT).size / 1024).toFixed(1) + ' KB');
})().catch((e) => { console.log('failed: ' + e.message); process.exitCode = 1; });

module.exports = { range, FLOOR };
