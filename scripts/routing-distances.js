#!/usr/bin/env node
/*
 * River distance between the routing gauges (miles) from USGS NLDI / NHDPlus flowlines: the flowlines downstream of the
 * upstream gauge minus those downstream of the downstream gauge are the river between them; the two end reaches are cut
 * at each gauge's position on its NHDPlus reach (measure: 0 at the downstream end, 100 at the upstream end).
 * Needs api.water.usgs.gov (blocked in cloud sessions): run from GitHub Actions.
 *   node scripts/routing-distances.js  -> data/routing/distances.json  { reach: miles }
 */
'use strict';
const fs = require('fs'), path = require('path'), RT = require('../js/routing.js');
const NLDI = 'https://api.water.usgs.gov/nldi/linked-data/nwissite/USGS-';
async function get(u) { for (let k = 0; ; k++) { try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (k >= 3) throw new Error(u + ': ' + e.message); await new Promise((s) => setTimeout(s, 3000 * (k + 1))); } } }
const R = 3958.8, rad = (d) => d * Math.PI / 180;
function lineMiles(g) {
  const parts = g.type === 'MultiLineString' ? g.coordinates : [g.coordinates]; let m = 0;
  parts.forEach((cs) => { for (let i = 1; i < cs.length; i++) { const [x1, y1] = cs[i - 1], [x2, y2] = cs[i], a = Math.sin(rad(y2 - y1) / 2) ** 2 + Math.cos(rad(y1)) * Math.cos(rad(y2)) * Math.sin(rad(x2 - x1) / 2) ** 2; m += 2 * R * Math.asin(Math.sqrt(a)); } });
  return m;
}
const cache = {};
async function site(s) {
  if (cache[s]) return cache[s];
  const f = await get(NLDI + s), p = (f.features ? f.features[0] : f).properties;
  const fl = await get(NLDI + s + '/navigation/DM/flowlines?distance=600'), len = {};
  fl.features.forEach((x) => { len[x.properties.nhdplus_comid] = lineMiles(x.geometry); });
  return (cache[s] = { comid: String(p.comid), measure: +p.measure, len });
}
(async () => {
  const out = { note: 'River miles between gauges from USGS NLDI DM flowlines (NHDPlus), cut at each gauge\'s reach measure (scripts/routing-distances.js).', generated: new Date().toISOString().slice(0, 10), reaches: {}, sites: {} };
  const ids = []; RT.NETWORK.nodes.forEach((n) => n.inputs.forEach((i) => ids.push([i, n.site])));
  if (RT.NETWORK.nodes.every((n) => n.inputs.indexOf('14187600') < 0)) ids.push(['14187600', '14189000']);
  for (const [a, b] of ids) {
    try {
      const A = await site(a), B = await site(b);
      out.sites[a] = { comid: A.comid, measure: A.measure }; out.sites[b] = { comid: B.comid, measure: B.measure };
      let miles;
      if (A.comid === B.comid) miles = A.len[A.comid] * (A.measure - B.measure) / 100;
      else {
        const between = Object.keys(A.len).filter((c) => !(c in B.len));
        if (!(B.comid in A.len)) throw new Error(b + ' is not downstream of ' + a);
        miles = between.reduce((s, c) => s + (c === A.comid ? A.len[c] * A.measure / 100 : A.len[c]), 0) + B.len[B.comid] * (1 - B.measure / 100);
      }
      out.reaches[a + '>' + b] = Math.round(miles * 10) / 10;
      console.log(a + '>' + b, (RT.SITES[a] || a) + ' -> ' + (RT.SITES[b] || b), out.reaches[a + '>' + b], 'mi');
    } catch (e) { console.log(a + '>' + b, 'failed', e.message); }
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'routing', 'distances.json'), JSON.stringify(out, null, 1) + '\n');
})();
