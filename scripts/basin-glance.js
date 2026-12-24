#!/usr/bin/env node
/*
 * data/<basin>/glance.json for a basin other than the Willamette (same shape as data/glance.json, scripts/glance.js):
 *   node scripts/basin-glance.js --basin rogue
 * Run by .github/workflows/alerts.yml after the Willamette run. No alerts or schedule yet for these basins (alerts
 * { active: 0, latest: [] }, schedule []); the dam target is the rule curve today; gauge flood levels from the basin's
 * NWPS file (data/<basin>/forecast/controlpoints.json); rain from Open-Meteo at the basin's rain points; NWS alerts
 * for Oregon filtered to the basin's area names. Written only when something besides the run time changed.
 * Needs CWMS, USGS, Open-Meteo and api.weather.gov (blocked in cloud sessions): runs in Actions.
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), HOUR = 3600e3;
// NWS area names shown per basin (counties, zones and places).
const AREAS = { rogue: /\b(Jackson|Josephine|Siskiyou)\b|Curry County Inland|Rogue|Medford|Grants Pass|Ashland|Applegate|Illinois Valley|South Central Oregon Cascades/i };

// Next 24 / 72 h of rain (in), area-weighted over the basin's rain points, from an Open-Meteo hourly answer. Pure.
function rainNext(rain, om, now) {
  const out = {}, list = Array.isArray(om) ? om : [om];
  let k = 0;
  Object.keys(rain).forEach((code) => {
    const sums = [0, 0];
    rain[code].pts.forEach(() => {
      const h = list[k++] && list[k - 1].hourly;
      if (!h) return;
      h.time.forEach((t, i) => {
        const ms = Date.parse(t + ':00Z'), v = h.precipitation[i] || 0;
        if (ms >= now && ms < now + 24 * HOUR) sums[0] += v;
        if (ms >= now && ms < now + 72 * HOUR) sums[1] += v;
      });
    });
    const n = rain[code].pts.length;
    out[code] = { next24: Math.round(sums[0] / n * 10) / 10, next72: Math.round(sums[1] / n * 10) / 10, area: rain[code].area };
  });
  return out;
}

async function main() {
  const bi = process.argv.indexOf('--basin'), id = bi > 0 ? process.argv[bi + 1] : null;
  if (!id || id === 'willamette') throw new Error('usage: basin-glance.js --basin <id> (the Willamette glance is written by alerts.js)');
  const H = require('../js/data.js'), B = require('../js/basins/' + id + '.js'), G = require('./glance.js'), REF = require('../js/ref.js');
  const now = Date.now(), dir = path.join(ROOT, 'data', id), file = path.join(dir, 'glance.json');
  const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
  const inputs = { elev: {}, inflow: {}, release: {} }, targets = {}, ratings = {};
  for (const p of B.projects) {
    const get = async (spec, b, e) => { try { return await H.fetchCwms(spec, b, e); } catch (err) { console.log('warning:', spec.name, err.message); return null; } };
    inputs.elev[p.code] = await get(p.series.elev, now - 8 * HOUR, now);
    inputs.inflow[p.code] = await get(p.series.inflow, now - 8 * HOUR, now);
    inputs.release[p.code] = await get(p.series.out, now - 8 * HOUR, now);
    const rule = await get(p.series.rule, now - 2 * 86400e3, now + 86400e3), r = rule && H.atOrBefore(rule, now);
    if (r) targets[p.code] = r.v;
    const rt = rd(path.join(ROOT, 'data', 'ref', REF.ratingFile(p.code + '.Elev-Forebay;Stor.Standard.CENWP')));
    if (rt && rt.data) ratings[p.code] = rt.data;
  }
  let usgs = {};
  try { usgs = H.parseUsgs(await H.usgsFetch({ sites: B.stations.map((s) => s.site), codes: ['00060', '00065'], period: 'PT6H' }, 45000)); } catch (e) { console.log('warning: usgs', e.message); }
  const cp = rd(path.join(dir, 'forecast', 'controlpoints.json')), thresholds = {};
  Object.keys((cp && cp.points) || {}).forEach((site) => { const t = cp.points[site].thresholds; if (t) thresholds[site] = t; });
  // Rain: Open-Meteo (3 tries), once more after 20 s; still nothing -> the previous file's block is kept (G.keepRain).
  let rain = {};
  const pts = [].concat.apply([], Object.keys(B.rain).map((c) => B.rain[c].pts));
  const rainUrl = 'https://api.open-meteo.com/v1/forecast?latitude=' + pts.map((p) => p[0]).join(',') + '&longitude=' + pts.map((p) => p[1]).join(',') +
    '&hourly=precipitation&precipitation_unit=inch&forecast_days=4&timezone=GMT';
  for (let k = 0; k < 2 && !Object.keys(rain).length; k++) {
    if (k) await new Promise((r) => setTimeout(r, 20000));
    try { rain = rainNext(B.rain, await H.http.fetchJson(rainUrl, {}, 30000, 3), Math.floor(now / HOUR) * HOUR); } catch (e) { console.log('warning: rain' + (k ? ' (retry)' : ''), e.message); }
  }
  let nws = [];
  try {
    const j = await H.http.fetchJson('https://api.weather.gov/alerts/active?area=OR', { headers: { Accept: 'application/geo+json' } }, 30000, 2);
    nws = (j.features || []).map((f) => f.properties).filter((a) => AREAS[id] && AREAS[id].test(a.areaDesc || ''))
      .map((a) => ({ event: a.event, severity: a.severity, area: a.areaDesc, onset: Date.parse(a.onset || a.effective), ends: Date.parse(a.ends || a.expires), url: a['@id'] || null }));
  } catch (e) { console.log('warning: nws', e.message); }
  const order = B.stations.map((s) => s.site);
  const g = G.build({ ratings, now, projects: B.projects, stations: B.stations, inputs, usgs, thresholds, flowrange: null, targets, muted: {},
    basins: {}, basinRain: () => null, state: {}, sent: [], prev: null, sched: null, wetdry: rd(path.join(dir, 'wetdry', 'latest.json')),
    extra: [], gaugeOrder: order, nws, areaRe: AREAS[id], generator: 'scripts/basin-glance.js --basin ' + id });
  const fresh = {}; Object.keys(rain).forEach((c) => { fresh[B.rain[c].name] = { next24: rain[c].next24, next72: rain[c].next72 }; });
  const prev = rd(file), kr = G.keepRain(fresh, prev, now);
  if (!Object.keys(fresh).length) console.log('warning: rain missing; ' + (Object.keys(kr.rain).length ? 'kept the previous block from ' + kr.rainAt : 'no previous block'));
  g.rain = kr.rain; g.rainAt = kr.rainAt;
  g.basin = id;
  const out = JSON.stringify(g);
  console.log(id + ' glance: ' + (out.length / 1024).toFixed(1) + ' KB, newest ' + g.newest + (G.same(g, prev) ? ' (unchanged)' : ''));
  if (!G.same(g, prev)) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, out + '\n'); }
}

if (require.main === module) main().catch((e) => { console.log('basin glance failed: ' + e.message); process.exitCode = 1; });
module.exports = { rainNext, AREAS };
