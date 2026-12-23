#!/usr/bin/env node
/*
 * Geomap layers for another basin (one-time; public domain, USGS NHDPlus via NLDI):
 *   node scripts/basin-geo.js --basin rogue
 *   data/<basin>/geo/rivers.json  GeoJSON LineStrings, one per river: properties { river, name }, traced downstream from
 *                                  a gauge (and upstream far enough to include the dam), simplified ~100 m
 *   data/<basin>/geo/basin.json   the drainage outline above the basin's outlet gauge (NLDI basin), simplified
 * Needs api.water.usgs.gov (blocked in cloud sessions): run from GitHub Actions.
 */
'use strict';
const fs = require('fs'), path = require('path'), { simplify } = require('./weather-geo.js');
const NLDI = 'https://api.water.usgs.gov/nldi/linked-data/', TOL = 0.001;
// Per basin: rivers [id, name, gauge, km upstream, km downstream] and the outlet gauge of the outline.
const GEO = {
  rogue: { outlet: '14372300', rivers: [['rogue', 'Rogue', '14335072', 25, 250], ['applegate', 'Applegate', '14362000', 4, 80], ['elk', 'Elk Creek', '14338000', 20, 8]] }
};
async function get(u) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 3) throw new Error(u + ': ' + e.message); await new Promise((s) => setTimeout(s, 3000 * (k + 1))); }
  }
}
// Flowline features -> one ordered coordinate chain (upstream to downstream). Pure.
function chainCoords(feats) {
  const fl = feats.map((f) => f.geometry.type === 'MultiLineString' ? [].concat(...f.geometry.coordinates) : f.geometry.coordinates);
  const key = (p) => p[0].toFixed(5) + ',' + p[1].toFixed(5), byStart = {}, ends = new Set();
  fl.forEach((c) => { byStart[key(c[0])] = c; ends.add(key(c[c.length - 1])); });
  let c = fl.find((x) => !ends.has(key(x[0]))) || fl[0];
  const out = [], seen = new Set();
  while (c && !seen.has(c)) { seen.add(c); c.forEach((p, i) => { if (i || !out.length) out.push(p); }); c = byStart[key(c[c.length - 1])]; }
  return out;
}
const r4 = (p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4];

async function main() {
  const bi = process.argv.indexOf('--basin'), id = bi > 0 ? process.argv[bi + 1] : null, cfg = GEO[id];
  if (!cfg) throw new Error('usage: basin-geo.js --basin ' + Object.keys(GEO).join('|'));
  const dir = path.join(__dirname, '..', 'data', id, 'geo'), feats = [];
  for (const [river, name, site, up, dn] of cfg.rivers) {
    const u = (await get(NLDI + 'nwissite/USGS-' + site + '/navigation/UM/flowlines?distance=' + up)).features;
    const d = (await get(NLDI + 'nwissite/USGS-' + site + '/navigation/DM/flowlines?distance=' + dn)).features;
    const line = chainCoords(u.concat(d));
    feats.push({ type: 'Feature', properties: { river, name }, geometry: { type: 'LineString', coordinates: simplify(line, TOL).map(r4) } });
    console.log(river, line.length, 'points ->', feats[feats.length - 1].geometry.coordinates.length);
  }
  const b = await get(NLDI + 'nwissite/USGS-' + cfg.outlet + '/basin?simplified=true&splitCatchment=false');
  const g = b.features[0].geometry, ring = (g.type === 'MultiPolygon' ? g.coordinates[0][0] : g.coordinates[0]);
  fs.mkdirSync(dir, { recursive: true });
  const src = 'USGS NHDPlus via NLDI (api.water.usgs.gov/nldi), scripts/basin-geo.js';
  fs.writeFileSync(path.join(dir, 'rivers.json'), JSON.stringify({ type: 'FeatureCollection', src, generated: new Date().toISOString().slice(0, 10), features: feats }) + '\n');
  fs.writeFileSync(path.join(dir, 'basin.json'), JSON.stringify({ type: 'FeatureCollection', src, generated: new Date().toISOString().slice(0, 10),
    features: [{ type: 'Feature', properties: { outlet: cfg.outlet }, geometry: { type: 'Polygon', coordinates: [simplify(ring, TOL).map(r4)] } }] }) + '\n');
  console.log('outline', ring.length, 'points');
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { GEO, chainCoords };
