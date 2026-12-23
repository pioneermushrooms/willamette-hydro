#!/usr/bin/env node
/*
 * Geomap layers for another basin (one-time; public domain, USGS NHDPlus via NLDI), in the shapes of data/geo/:
 *   node scripts/basin-geo.js --basin rogue
 *   data/<basin>/geo/rivers.json          GeoJSON LineStrings, one per reach between network nodes, upstream → downstream:
 *        properties { river, from, to, km }; from / to: a dam code (LOS), a USGS site, a confluence 'c:<trib>-<main>' or
 *        the river mouth 'mouth:<river>'. Headwater reaches above a dam: { river, from: 'hw:<river>', to: <dam>,
 *        inflowOf: <dam>, km }. Also labels [{ river, name, lon, lat, angle }] and confluences [{ id, name, lon, lat }].
 *   data/<basin>/geo/basin.json           the drainage outline above the basin's outlet gauge (NLDI basin)
 *   data/<basin>/geo/project-basins.json  drainage polygons per rain area (js/basins/<id>.js rain codes): properties
 *        { code, outlet }; an area "local" to others is the outlet's basin with theirs cut out as holes (draw even-odd)
 * Simplified ~100 m, coordinates to 0.0001°. Needs api.water.usgs.gov (blocked in cloud sessions): run from Actions.
 */
'use strict';
const fs = require('fs'), path = require('path'), { simplify } = require('./weather-geo.js');
const NLDI = 'https://api.water.usgs.gov/nldi/linked-data/', TOL = 0.001;
// Per basin: rivers [id, name, gauge, km upstream, km downstream, nodes upstream → downstream], the outline's outlet, and
// the rain areas' drainages { code: [outlet gauge, codes cut out as holes] }. Nodes: dam codes and USGS sites (placed
// from js/basins/<id>.js ll), 'c:<trib>-<main>' (where the tributary first meets the main river) and 'mouth:<river>'.
const GEO = {
  rogue: {
    outlet: '14372300',
    rivers: [
      ['rogue', 'Rogue', '14335072', 30, 260, ['LOS', '14335072', '14337600', 'c:elk-rogue', '14339000', '14359000', '14361500', 'c:applegate-rogue', '14372300', 'mouth:rogue']],
      ['applegate', 'Applegate', '14362000', 6, 80, ['APP', '14362000', '14366000', '14369500', 'c:applegate-rogue']],
      ['elk', 'Elk Creek', '14338000', 25, 10, ['14338000', 'c:elk-rogue']]
    ],
    confluenceNames: { 'c:elk-rogue': 'Elk Creek / Rogue', 'c:applegate-rogue': 'Applegate / Rogue' },
    drainages: { LOS: ['14335072', []], APP: ['14362000', []], MID: ['14361500', ['LOS', 'APP']] }
  }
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
function km(line) {   // length of a [lon, lat] line, km (haversine)
  let s = 0;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]], R = 6371, rad = Math.PI / 180, dl = (b[1] - a[1]) * rad, dn = (b[0] - a[0]) * rad;
    const h = Math.sin(dl / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dn / 2) ** 2;
    s += 2 * R * Math.asin(Math.sqrt(h));
  }
  return s;
}
const d2 = (p, q) => (p[0] - q[0]) ** 2 + ((p[1] - q[1]) * 1.35) ** 2;
// Index of the chain vertex nearest a point, at or after `from`. Pure.
function nearest(chain, p, from) { let best = from || 0, bd = Infinity; for (let i = from || 0; i < chain.length; i++) { const d = d2(chain[i], p); if (d < bd) { bd = d; best = i; } } return best; }
// First vertex of a tributary chain that lies on the main chain (within ~150 m) -> { ti, mi }. Pure.
function meets(trib, main) {
  for (let i = 0; i < trib.length; i++) { const j = nearest(main, trib[i]); if (d2(trib[i], main[j]) < 0.0015 ** 2) return { ti: i, mi: j }; }
  return { ti: trib.length - 1, mi: nearest(main, trib[trib.length - 1]) };
}
// Split chains at their nodes -> reach features + confluences. chains: { river: coords }; spec rivers as in GEO;
// pos: { node id: [lon, lat] } for dams / gauges. Pure (check.js).
function reaches(chains, rivers, pos, names) {
  const conf = {}, feats = [];
  rivers.forEach(([river, , , , , nodes]) => nodes.filter((n) => /^c:/.test(n)).forEach((n) => {
    const [trib, main] = n.slice(2).split('-');
    if (conf[n] || !chains[trib] || !chains[main]) return;
    const m = meets(chains[trib], chains[main]);
    conf[n] = { ti: m.ti, mi: m.mi, p: chains[main][m.mi] };
  }));
  rivers.forEach(([river, , , , , nodes]) => {
    const ch = chains[river];
    if (!ch) return;
    let from = 0;
    const idx = nodes.map((n) => {
      let i;
      if (/^mouth:/.test(n)) i = ch.length - 1;
      else if (/^c:/.test(n)) i = conf[n] ? (n.slice(2).split('-')[0] === river ? conf[n].ti : conf[n].mi) : ch.length - 1;
      else i = nearest(ch, pos[n], from);
      from = i;
      return i;
    });
    if (idx[0] > 0) {   // headwater above the first node (a dam: its inflow)
      const line = ch.slice(0, idx[0] + 1), first = nodes[0], dam = !/^\d/.test(first);
      feats.push({ type: 'Feature', properties: Object.assign({ river, from: 'hw:' + river, to: first }, dam ? { inflowOf: first } : {}, { km: Math.round(km(line) * 10) / 10 }),
        geometry: { type: 'LineString', coordinates: simplify(line, TOL).map(r4) } });
    }
    for (let k = 1; k < nodes.length; k++) {
      const line = ch.slice(idx[k - 1], idx[k] + 1);
      if (line.length < 2) continue;
      feats.push({ type: 'Feature', properties: { river, from: nodes[k - 1], to: nodes[k], km: Math.round(km(line) * 10) / 10 }, geometry: { type: 'LineString', coordinates: simplify(line, TOL).map(r4) } });
    }
  });
  const confluences = Object.keys(conf).map((id) => ({ id, name: (names && names[id]) || id, lon: r4(conf[id].p)[0], lat: r4(conf[id].p)[1] }));
  return { feats, confluences };
}
function label(river, name, coords) {
  const i = Math.floor(coords.length / 2), a = coords[Math.max(0, i - 3)], b = coords[Math.min(coords.length - 1, i + 3)];
  const ang = Math.round(Math.atan2(-(b[1] - a[1]) * 1.35, b[0] - a[0]) * 180 / Math.PI);
  return { river, name, lon: r4(coords[i])[0], lat: r4(coords[i])[1], angle: ang > 90 ? ang - 180 : ang < -90 ? ang + 180 : ang };
}
async function outline(site) {
  const b = await get(NLDI + 'nwissite/USGS-' + site + '/basin?simplified=true&splitCatchment=false'), g = b.features[0].geometry;
  return simplify(g.type === 'MultiPolygon' ? g.coordinates[0][0] : g.coordinates[0], TOL).map(r4);
}

async function main() {
  const bi = process.argv.indexOf('--basin'), id = bi > 0 ? process.argv[bi + 1] : null, cfg = GEO[id];
  if (!cfg) throw new Error('usage: basin-geo.js --basin ' + Object.keys(GEO).join('|'));
  const B = require('../js/basins/' + id + '.js'), dir = path.join(__dirname, '..', 'data', id, 'geo'), chains = {}, pos = {};
  B.stations.forEach((s) => { pos[s.site] = [s.ll[1], s.ll[0]]; });
  B.projects.forEach((p) => { pos[p.code] = [p.ll[1], p.ll[0]]; });
  for (const [river, , site, up, dn] of cfg.rivers) {
    const u = (await get(NLDI + 'nwissite/USGS-' + site + '/navigation/UM/flowlines?distance=' + up)).features;
    const d = (await get(NLDI + 'nwissite/USGS-' + site + '/navigation/DM/flowlines?distance=' + dn)).features;
    chains[river] = chainCoords(u.concat(d));
    console.log(river, chains[river].length, 'points, ' + Math.round(km(chains[river])) + ' km');
  }
  const r = reaches(chains, cfg.rivers, pos, cfg.confluenceNames);
  r.feats.forEach((f) => console.log('  ' + f.properties.river, f.properties.from, '→', f.properties.to, f.properties.km + ' km'));
  const src = 'USGS NHDPlus via NLDI (api.water.usgs.gov/nldi), scripts/basin-geo.js', day = new Date().toISOString().slice(0, 10);
  const labels = cfg.rivers.map(([river, name]) => label(river, name, chains[river]));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rivers.json'), JSON.stringify({ type: 'FeatureCollection', src, generated: day, labels, confluences: r.confluences, features: r.feats }) + '\n');
  fs.writeFileSync(path.join(dir, 'basin.json'), JSON.stringify({ type: 'FeatureCollection', src, generated: day,
    features: [{ type: 'Feature', properties: { outlet: cfg.outlet }, geometry: { type: 'Polygon', coordinates: [await outline(cfg.outlet)] } }] }) + '\n');
  const rings = {}, pf = [];
  for (const code of Object.keys(cfg.drainages)) rings[code] = await outline(cfg.drainages[code][0]);
  Object.keys(cfg.drainages).forEach((code) => {
    const [outlet, holes] = cfg.drainages[code];
    pf.push({ type: 'Feature', properties: { code, outlet }, geometry: { type: 'Polygon', coordinates: [rings[code]].concat(holes.map((h) => rings[h])) } });
    console.log('drainage', code, rings[code].length, 'points' + (holes.length ? ', holes ' + holes.join(' ') : ''));
  });
  fs.writeFileSync(path.join(dir, 'project-basins.json'), JSON.stringify({ type: 'FeatureCollection', src, features: pf }) + '\n');
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { GEO, chainCoords, reaches, nearest, meets, km };
