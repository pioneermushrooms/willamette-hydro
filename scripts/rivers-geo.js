#!/usr/bin/env node
/*
 * River lines for the home map (one-time; public domain, USGS NHDPlus via NLDI): data/geo/rivers.json, a GeoJSON
 * FeatureCollection of LineStrings, one per schematic segment, split at the gauges, dams and confluences:
 *   properties { river: mf | fall | cf | row | main | sfmck | blue | mck | lt | nsan | msan | ssan | san, from, to }
 *   from / to: USGS site id, project code (a dam) or 'c:<a>-<b>' (a confluence, listed in `confluences` with lon / lat).
 * Each river is traced once as a chain: upstream main stem (UM) from a gauge just below its head dam far enough to
 * include the dam, then downstream main stem (DM). Dams and gauges are placed at the nearest chain vertex; confluences
 * where one chain first meets another. Simplified (Douglas–Peucker, ~100 m), coordinates to 0.0001°.
 * Needs api.water.usgs.gov (blocked in cloud sessions): run from GitHub Actions.
 */
'use strict';
const fs = require('fs'), path = require('path'), { simplify } = require('./weather-geo.js');
const NLDI = 'https://api.water.usgs.gov/nldi/linked-data/';
const TOL = 0.001, OUT = path.join(__dirname, '..', 'data', 'geo', 'rivers.json');
async function get(u) { for (let k = 0; ; k++) { try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 3) throw new Error(u + ': ' + e.message); await new Promise((s) => setTimeout(s, 3000 * (k + 1))); } } }

// Dam axes (lat, lon), placed on their river's chain.
const DAMS = { HCR: [43.7105, -122.4235], LOP: [43.9150, -122.7570], DEX: [43.9210, -122.8100], FAL: [43.9470, -122.7560], COT: [43.7160, -123.0520],
  DOR: [43.7870, -122.9550], CGR: [44.1290, -122.2430], BLU: [44.1720, -122.3300], FRN: [44.1170, -123.2980], DET: [44.7210, -122.2500],
  BCL: [44.7510, -122.2840], GPR: [44.4480, -122.5510], FOS: [44.4160, -122.6690] };
// Chains: a gauge below the head dam, km upstream to include the dam, km downstream (mckup: the McKenzie above the
// South Fork, only to place their confluence).
const CHAINS = {
  mf: ['14145500', 25, 420], fall: ['14151000', 4, 20], cf: ['14153500', 4, 80], row: ['14155500', 4, 20], sfmck: ['14159500', 4, 130],
  blue: ['14162200', 4, 10], mckup: ['14159000', 1, 20], lt: ['14170000', 60, 30], nsan: ['14181500', 30, 150], msan: ['14186200', 8, 130]
};
// Segments per chain, upstream to downstream: points are dams, gauges or confluences (the chain it meets, by name).
const SEG = {
  mf: ['HCR', 'LOP', 'DEX', '14152000', 'c:mf-cf'],
  main: ['c:mf-cf', '14158050', 'c:mck-main', '14166000', 'c:lt-main', '14171600', '14174000', 'c:san-main', '14191000'],
  fall: ['FAL', 'c:fall-mf'], cf: ['COT', 'c:row-cf', '14157500', 'c:mf-cf'], row: ['DOR', 'c:row-cf'],
  sfmck: ['CGR', 'c:sfmck-mck'], blue: ['BLU', 'c:blue-mck'], mck: ['c:sfmck-mck', 'c:blue-mck', '14162500', '14165500', 'c:mck-main'],
  lt: ['FRN', '14170000', 'c:lt-main'], nsan: ['DET', 'BCL', '14183000', 'c:nsan-ssan'], msan: ['GPR', 'FOS'],
  ssan: ['FOS', '14187500', 'c:nsan-ssan'], san: ['c:nsan-ssan', '14189000', 'c:san-main']
};
// Which chain carries each segment list (main / mck / ssan / san ride on another river's chain below its confluence).
const ON = { mf: 'mf', main: 'mf', fall: 'fall', cf: 'cf', row: 'row', sfmck: 'sfmck', blue: 'blue', mck: 'sfmck', lt: 'lt', nsan: 'nsan', msan: 'msan', ssan: 'msan', san: 'nsan' };
// Confluence 'c:a-b': where chain a first meets chain b.
const CONF = { 'c:mf-cf': ['cf', 'mf'], 'c:fall-mf': ['fall', 'mf'], 'c:row-cf': ['row', 'cf'], 'c:sfmck-mck': ['sfmck', 'mckup'], 'c:blue-mck': ['blue', 'sfmck'],
  'c:mck-main': ['sfmck', 'mf'], 'c:lt-main': ['lt', 'mf'], 'c:nsan-ssan': ['msan', 'nsan'], 'c:san-main': ['nsan', 'mf'] };
const CNAME = { 'c:mf-cf': 'Middle Fork / Coast Fork', 'c:fall-mf': 'Fall Creek / Middle Fork', 'c:row-cf': 'Row River / Coast Fork', 'c:sfmck-mck': 'South Fork / McKenzie',
  'c:blue-mck': 'Blue River / McKenzie', 'c:mck-main': 'McKenzie / Willamette', 'c:lt-main': 'Long Tom / Willamette', 'c:nsan-ssan': 'North / South Santiam', 'c:san-main': 'Santiam / Willamette' };

const km = (a, b) => { const R = 6371, r = Math.PI / 180, x = (b[0] - a[0]) * r * Math.cos((a[1] + b[1]) / 2 * r), y = (b[1] - a[1]) * r; return R * Math.hypot(x, y); };
// Flowlines (NHD digitised downstream) chained from the most upstream one: [{ comid, coords }] in flow order.
function order(feats, downstream) {
  const fl = feats.map((f) => ({ comid: String(f.properties.nhdplus_comid), coords: f.geometry.type === 'MultiLineString' ? [].concat(...f.geometry.coordinates) : f.geometry.coordinates }));
  const key = (p) => p[0].toFixed(5) + ',' + p[1].toFixed(5), byStart = {}, ends = new Set();
  fl.forEach((f) => { byStart[key(f.coords[0])] = f; ends.add(key(f.coords[f.coords.length - 1])); });
  let head = fl.find((f) => !ends.has(key(f.coords[0])));
  if (!head) head = fl[0];
  const out = [], seen = new Set();
  for (let f = head; f && !seen.has(f.comid); f = byStart[key(f.coords[f.coords.length - 1])]) { seen.add(f.comid); out.push(f); }
  if (out.length < fl.length * 0.8) console.log('  warning: chained ' + out.length + ' of ' + fl.length + ' flowlines' + (downstream ? '' : ' (upstream)'));
  return out;
}
async function chain(site, upKm, downKm) {
  const up = order((await get(NLDI + 'nwissite/USGS-' + site + '/navigation/UM/flowlines?distance=' + upKm)).features, false);
  const dn = order((await get(NLDI + 'nwissite/USGS-' + site + '/navigation/DM/flowlines?distance=' + downKm)).features, true);
  const seen = new Set(), segs = [];
  up.concat(dn).forEach((f) => { if (!seen.has(f.comid)) { seen.add(f.comid); segs.push(f); } });
  // re-chain the union (UM and DM overlap on the gauge's reach)
  const all = order(segs.map((s) => ({ properties: { nhdplus_comid: s.comid }, geometry: { type: 'LineString', coordinates: s.coords } })), true);
  const pts = [], comid = [];
  all.forEach((f) => f.coords.forEach((p, i) => { if (i || !pts.length) { pts.push(p); comid.push(f.comid); } }));
  return { pts, comid, set: new Set(all.map((f) => f.comid)) };
}
function nearest(ch, lonlat, from) {
  let bi = -1, bd = Infinity;
  for (let i = from || 0; i < ch.pts.length; i++) { const d = km(ch.pts[i], lonlat); if (d < bd) { bd = d; bi = i; } }
  return { i: bi, km: bd };
}

if (require.main === module) (async () => {
  const C = {}, sites = {};
  for (const r of Object.keys(CHAINS)) { const [s, u, d] = CHAINS[r]; C[r] = await chain(s, u, d); console.log(r, 'chain from', s, C[r].pts.length, 'points', C[r].set.size, 'reaches'); }
  const conf = {};
  Object.keys(CONF).forEach((k) => {
    const [a, b] = CONF[k], ch = C[a], i = ch.comid.findIndex((c) => C[b].set.has(c));
    if (i < 0) throw new Error(k + ': ' + a + ' never meets ' + b);
    conf[k] = ch.pts[i]; console.log(k, CNAME[k], ch.pts[i].map((x) => x.toFixed(4)).join(','));
  });
  const ids = new Set(); Object.keys(SEG).forEach((r) => SEG[r].forEach((x) => { if (/^\d{8}$/.test(x)) ids.add(x); }));
  for (const id of ids) { const f = await get(NLDI + 'nwissite/USGS-' + id); sites[id] = (f.features ? f.features[0] : f).geometry.coordinates; }
  const where = (x) => (x.startsWith('c:') ? conf[x] : DAMS[x] ? [DAMS[x][1], DAMS[x][0]] : sites[x]);
  const feats = [];
  Object.keys(SEG).forEach((r) => {
    const ch = C[ON[r]], list = SEG[r];
    let from = 0;
    const idx = list.map((x) => { const n = nearest(ch, where(x), from); from = n.i; if (n.km > 1.5) console.log('  warning: ' + r + ' ' + x + ' is ' + n.km.toFixed(1) + ' km from the chain'); return n.i; });
    for (let k = 1; k < list.length; k++) {
      const line = ch.pts.slice(idx[k - 1], idx[k] + 1);
      if (line.length < 2) { console.log('  warning: ' + r + ' ' + list[k - 1] + ' → ' + list[k] + ' is empty'); continue; }
      let len = 0; for (let i = 1; i < line.length; i++) len += km(line[i - 1], line[i]);
      const s = simplify(line, TOL).map((p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4]);
      feats.push({ type: 'Feature', properties: { river: r, from: list[k - 1], to: list[k], km: Math.round(len * 10) / 10 }, geometry: { type: 'LineString', coordinates: s } });
      console.log(r.padEnd(5), (list[k - 1] + ' → ' + list[k]).padEnd(28), (len * 0.6214).toFixed(1) + ' mi', s.length + ' pts');
    }
  });
  const out = { type: 'FeatureCollection', src: 'USGS NHDPlus flowlines via NLDI (public domain), simplified ~100 m (scripts/rivers-geo.js)', generated: new Date().toISOString().slice(0, 10),
    confluences: Object.keys(conf).map((k) => ({ id: k, name: CNAME[k], lon: Math.round(conf[k][0] * 1e4) / 1e4, lat: Math.round(conf[k][1] * 1e4) / 1e4 })), features: feats };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  console.log('rivers.json', feats.length, 'segments', (fs.statSync(OUT).size / 1024).toFixed(1) + ' KB');
})().catch((e) => { console.log('failed: ' + e.message); process.exitCode = 1; });

module.exports = { SEG, CONF, DAMS, CHAINS, ON };
