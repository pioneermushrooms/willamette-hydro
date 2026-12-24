#!/usr/bin/env node
/*
 * Reservoir outlines for the geomaps (one-time; public domain, USGS National Hydrography Dataset waterbodies, the
 * hydro.nationalmap.gov NHD map service): data/geo/lakes.json (the 13 Willamette dams) and data/rogue/geo/lakes.json
 * (Lost Creek, Applegate).
 *   GeoJSON FeatureCollection of Polygons / MultiPolygons, one per dam:
 *     properties { code, name (the lake's NHD / GNIS name; '<dam> Lake' when NHD has none: Green Peter), project (dam name), fullPoolFt (top of conservation, or the
 *       top of the power pool at Dexter / Big Cliff), areaSqMi (NHD), nhdId }
 *   The waterbody picked is the NHD reservoir / lake near the dam whose name matches the project, else the largest one
 *   within ~3 km of the dam. NHD draws the lake at its mapped (usually full) pool, not today's level.
 * Simplified (~30 m), coordinates to 0.0001°. Needs hydro.nationalmap.gov: run from Actions.
 *   node scripts/lakes-geo.js
 */
'use strict';
const fs = require('fs'), path = require('path'), { simplify } = require('./weather-geo.js');
const ROOT = path.join(__dirname, '..'), NHD = 'https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/', TOL = 0.0003;
// Expected lake names (NHD GNIS); the dam's name is tried as well.
const LAKE = { HCR: /Hills Creek/i, LOP: /Lookout Point/i, DEX: /Dexter/i, FAL: /Fall Creek/i, COT: /Cottage Grove/i, DOR: /Dorena/i, CGR: /Cougar/i,
  BLU: /Blue River/i, FRN: /Fern Ridge/i, DET: /Detroit/i, BCL: /Big Cliff/i, GPR: /Green Peter/i, FOS: /Foster/i, LOS: /Lost Creek/i, APP: /Applegate/i };

async function get(u) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 3) throw new Error(u.slice(0, 120) + ': ' + e.message); await new Promise((s) => setTimeout(s, 3000 * (k + 1))); }
  }
}
const r4 = (p) => [Math.round(p[0] * 1e4) / 1e4, Math.round(p[1] * 1e4) / 1e4];
// Full pool (ft): top of conservation, or of the power pool (re-regulating dams), or CWMS "Top of Conservation" levels.
function fullPool(p) {
  if (p.cons && p.cons.elevTop != null) return p.cons.elevTop;
  if (p.powerPool && p.powerPool.elevTop != null) return p.powerPool.elevTop;
  try {
    const lv = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ref', 'levels', p.code + '.json'), 'utf8')).data.levels['Elev.Inst.0.Top of Conservation'];
    return lv && lv.length ? lv[lv.length - 1].c : null;
  } catch (e) { return null; }
}
// Pick the dam's waterbody from NHD features near it: name match first, else the largest. Pure.
function pick(code, project, feats) {
  const nm = (f) => String(f.attributes.gnis_name || f.attributes.GNIS_NAME || '');
  const area = (f) => +(f.attributes.areasqkm || f.attributes.AREASQKM || 0);
  const named = feats.filter((f) => LAKE[code].test(nm(f)) || (project && new RegExp(project, 'i').test(nm(f))));
  const pool = (named.length ? named : feats).slice().sort((a, b) => area(b) - area(a));
  return pool[0] || null;
}
function geometry(rings) {   // Esri rings -> GeoJSON (outer rings clockwise in Esri; holes counter-clockwise)
  const signed = (r) => { let s = 0; for (let i = 1; i < r.length; i++) s += (r[i][0] - r[i - 1][0]) * (r[i][1] + r[i - 1][1]); return s; };
  const polys = [];
  rings.forEach((r) => { const ring = simplify(r, TOL).map(r4); if (ring.length < 4) return; if (signed(r) > 0 || !polys.length) polys.push([ring]); else polys[polys.length - 1].push(ring); });
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
}

async function main() {
  const H = require('../js/data.js'), RB = require('../js/basins/rogue.js'), RG = require('./rivers-geo.js');
  const meta = await get(NHD + '?f=json');
  const layer = (meta.layers || []).filter((l) => /waterbody/i.test(l.name)).sort((a, b) => (/large/i.test(b.name) ? 1 : 0) - (/large/i.test(a.name) ? 1 : 0))[0];
  if (!layer) throw new Error('no waterbody layer in ' + JSON.stringify((meta.layers || []).map((l) => l.id + ':' + l.name)));
  console.log('NHD layer', layer.id, layer.name);
  const sets = [
    { file: path.join(ROOT, 'data', 'geo', 'lakes.json'), projects: H.projects.map((p) => ({ p, ll: RG.DAMS[p.code] })) },
    { file: path.join(ROOT, 'data', 'rogue', 'geo', 'lakes.json'), projects: RB.projects.map((p) => ({ p, ll: p.ll })) }
  ];
  for (const set of sets) {
    const feats = [];
    for (const { p, ll } of set.projects) {
      const d = 0.03, env = [ll[1] - d, ll[0] - d, ll[1] + d, ll[0] + d].join(',');
      const q = NHD + layer.id + '/query?geometry=' + env + '&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=true&outSR=4326&f=json';
      let j;
      try { j = await get(q); } catch (e) { console.log(p.code, 'failed', e.message); continue; }
      const cand = (j.features || []).filter((f) => f.geometry && f.geometry.rings);
      const f = pick(p.code, p.name, cand);
      if (!f) { console.log(p.code, 'no waterbody (' + cand.length + ' candidates)'); continue; }
      const a = f.attributes, nm = a.gnis_name || a.GNIS_NAME || p.name + ' Lake', km2 = +(a.areasqkm || a.AREASQKM || 0);
      feats.push({ type: 'Feature', properties: { code: p.code, name: nm, project: p.name, fullPoolFt: fullPool(p), areaSqMi: Math.round(km2 / 2.58999 * 100) / 100, nhdId: String(a.permanent_identifier || a.PERMANENT_IDENTIFIER || a.objectid || '') },
        geometry: geometry(f.geometry.rings) });
      console.log(p.code, nm, km2.toFixed(2) + ' km²', 'of ' + cand.length + ' candidates', 'full pool', fullPool(p));
    }
    fs.mkdirSync(path.dirname(set.file), { recursive: true });
    fs.writeFileSync(set.file, JSON.stringify({ type: 'FeatureCollection', src: 'USGS National Hydrography Dataset waterbodies (hydro.nationalmap.gov NHD, layer ' + layer.name + '), scripts/lakes-geo.js',
      generated: new Date().toISOString().slice(0, 10), features: feats }) + '\n');
  }
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { pick, fullPool, geometry, LAKE };
