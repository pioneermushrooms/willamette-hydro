#!/usr/bin/env node
/*
 * Map outlines for the weather page (one-time; public domain, USGS):
 *   data/geo/willamette-huc8.json   Willamette HUC-8 subbasins (USGS Watershed Boundary Dataset)
 *   data/geo/project-basins.json    drainage above each dam (USGS NLDI basin of the NHDPlus reach at the dam point of
 *                                   js/weather.js)
 * Both simplified (Douglas–Peucker, ~0.004°) with coordinates rounded to 0.001° to keep the files small.
 * Needs hydro.nationalmap.gov and api.water.usgs.gov: run from GitHub Actions.
 */
'use strict';
const fs = require('fs'), path = require('path'), W = require('../js/weather.js');
const OUT = path.join(__dirname, '..', 'data', 'geo'), TOL = 0.004;
async function get(u) { for (let k = 0; ; k++) { try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 3) throw new Error(u + ': ' + e.message); await new Promise((s) => setTimeout(s, 3000 * (k + 1))); } } }

// Douglas–Peucker on a ring of [lon, lat]. A closed ring (first point = last) is split at the point farthest from its
// start, so the first baseline is not of zero length.
function simplify(pts, tol) {
  if (pts.length < 5) return pts;
  const f = pts[0], l = pts[pts.length - 1];
  if (f[0] === l[0] && f[1] === l[1]) {
    let m = 1, dm = -1;
    for (let i = 1; i < pts.length - 1; i++) { const d = Math.hypot(pts[i][0] - f[0], pts[i][1] - f[1]); if (d > dm) { dm = d; m = i; } }
    return dpLine(pts.slice(0, m + 1), tol).concat(dpLine(pts.slice(m), tol).slice(1));
  }
  return dpLine(pts, tol);
}
function dpLine(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let idx = -1, dmax = 0;
    const [x1, y1] = pts[a], [x2, y2] = pts[b], dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / L; if (d > dmax) { dmax = d; idx = i; } }
    if (dmax > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const round = (ring) => ring.map((p) => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000]);
function simplifyGeom(g) {
  const ring = (r) => { const s = round(simplify(r, TOL)); return s.length >= 4 ? s : null; };
  if (g.type === 'Polygon') return { type: 'Polygon', coordinates: g.coordinates.map(ring).filter(Boolean) };
  if (g.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map(ring).filter(Boolean)).filter((p) => p.length) };
  return g;
}

if (require.main === module) (async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const h = await get('https://hydro.nationalmap.gov/arcgis/rest/services/wbd/MapServer/4/query?where=huc8+LIKE+%271709%25%27&outFields=huc8,name,areasqkm&returnGeometry=true&outSR=4326&f=geojson');
  const huc = { type: 'FeatureCollection', src: 'USGS Watershed Boundary Dataset (public domain), simplified', features: h.features.map((f) => ({ type: 'Feature', properties: { huc8: f.properties.huc8, name: f.properties.name, areaSqMi: Math.round(f.properties.areasqkm / 2.59) }, geometry: simplifyGeom(f.geometry) })) };
  fs.writeFileSync(path.join(OUT, 'willamette-huc8.json'), JSON.stringify(huc) + '\n');
  console.log('huc8', huc.features.length, huc.features.map((f) => f.properties.huc8 + ' ' + f.properties.name).join('; '));
  const feats = [];
  // Where the dam point snaps to a small side reach, the basin of the USGS gauge just below the dam (LOP and DEX share
  // 14150000: the area between them is small; DET's includes Big Cliff's few square miles).
  const GAUGE = { LOP: '14150000', DEX: '14150000', DOR: '14155500', DET: '14181500', GPR: '14186200', FOS: '14187200' };   // FOS: its dam point is above the Middle Santiam arm
  for (const c of W.CODES) {
    try {
      if (GAUGE[c]) {
        try {
          const b = await get('https://api.water.usgs.gov/nldi/linked-data/nwissite/USGS-' + GAUGE[c] + '/basin?simplified=true&splitCatchment=false');
          feats.push({ type: 'Feature', properties: { code: c, gauge: GAUGE[c] }, geometry: simplifyGeom(b.features[0].geometry) });
          console.log(c, 'gauge', GAUGE[c], 'ok'); continue;
        } catch (e) { console.log(c, 'gauge', GAUGE[c], 'failed', e.message, '— dam point instead'); }
      }
      const [lat, lon] = W.BASINS[c].pts[0];
      const pos = await get('https://api.water.usgs.gov/nldi/linked-data/comid/position?f=json&coords=POINT(' + lon + '%20' + lat + ')');
      const comid = pos.features[0].properties.identifier || pos.features[0].properties.comid;
      const b = await get('https://api.water.usgs.gov/nldi/linked-data/comid/' + comid + '/basin?simplified=true&splitCatchment=false');
      feats.push({ type: 'Feature', properties: { code: c, comid: String(comid) }, geometry: simplifyGeom(b.features[0].geometry) });
      console.log(c, 'comid', comid, 'ok');
    } catch (e) { console.log(c, 'failed', e.message); }
  }
  fs.writeFileSync(path.join(OUT, 'project-basins.json'), JSON.stringify({ type: 'FeatureCollection', src: 'USGS NLDI / NHDPlus basins above each dam (public domain), simplified', features: feats }) + '\n');
  ['willamette-huc8.json', 'project-basins.json'].forEach((f) => console.log(f, Math.round(fs.statSync(path.join(OUT, f)).size / 1024), 'KB'));
})();
module.exports = { simplify, simplifyGeom };
