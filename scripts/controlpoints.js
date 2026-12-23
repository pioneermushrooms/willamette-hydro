#!/usr/bin/env node
/*
 * NWS (NWPS, api.water.noaa.gov) river forecasts at the schedule's 8 control points, flow AND stage, with the flood
 * thresholds. Run by .github/workflows/alerts.yml every 15 min; files are written only when an issuance changes.
 *
 *   data/forecast/controlpoints.json
 *     { src, fetched (ISO), ids: { <schedule point id>: "<USGS site>" }, points: { "<USGS site>": { id (schedule point id), name, lid, issued (ms), units: { stage: 'ft', flow: 'cfs' },
 *       thresholds: { action|minor|moderate|major: { stage, flow } } | null, t: [ms], stage: [ft|null], flow: [cfs|null],
 *       error? } } }
 *   data/forecast-archive/controlpoints.json
 *     { src, points: { "<USGS site>": [{ issued, t, stage, flow }] } }   newest first, KEEP issuances per point
 *
 * Times are epoch ms (as everywhere in the site); the series is NWPS's own steps (usually 6-hourly). The NWS location
 * id is looked up by the USGS site (NWPS metadata usgsId), so a wrong guess in LID cannot silently feed another gauge.
 * Needs api.water.noaa.gov (blocked in cloud sessions): runs in Actions.
 *   node scripts/controlpoints.js --basin rogue   another basin's forecast points (js/basins/<id>.js controlPoints) ->
 *     data/<id>/forecast/controlpoints.json and data/<id>/forecast-archive/controlpoints.json (same shapes)
 */
'use strict';
const fs = require('fs'), path = require('path');

const POINTS = [   // [USGS site, name, NWS location id, schedule id (js/schedule-engine.js POINTS)]
  ['14152000', 'Middle Fork at Jasper', 'JASO3', 'jasper'], ['14157500', 'Coast Fork near Goshen', 'GOSO3', 'goshen'], ['14162500', 'McKenzie near Vida', 'VIDO3', 'vida'],
  ['14166000', 'Willamette at Harrisburg', 'HARO3', 'harrisburg'], ['14174000', 'Willamette at Albany', 'ALBO3', 'albany'], ['14191000', 'Willamette at Salem', 'SLMO3', 'salem'],
  ['14189000', 'Santiam at Jefferson', 'JFFO3', 'jefferson'], ['14183000', 'North Santiam at Mehama', 'MEHO3', 'mehama']
];
const KEEP = 40;   // issuances kept per point in the archive (~10 days at 4 a day)
const ROOT = path.join(__dirname, '..');
// Files and points of a basin: the Willamette's (default) or js/basins/<id>.js controlPoints.
function target(basinId) {
  if (!basinId || basinId === 'willamette') return { points: POINTS, out: path.join(ROOT, 'data', 'forecast', 'controlpoints.json'), arc: path.join(ROOT, 'data', 'forecast-archive', 'controlpoints.json') };
  const b = require('../js/basins/' + basinId + '.js');
  return { points: b.controlPoints, out: path.join(ROOT, 'data', basinId, 'forecast', 'controlpoints.json'), arc: path.join(ROOT, 'data', basinId, 'forecast-archive', 'controlpoints.json') };
}
const round = (v, k) => (v == null ? null : Math.round(v * k) / k);

// One point from NWPS metadata + forecast JSON (js/nwps.js parsers). Pure.
function point(site, name, meta, fc, N) {
  const g = N.parseGauge(meta), f = N.parseForecast(fc);
  if (String(g.usgsId || '').replace(/^0+/, '') !== site.replace(/^0+/, '')) return { name, lid: g.lid, error: 'NWPS ' + g.lid + ' is USGS ' + g.usgsId + ', not ' + site };
  const out = { name, lid: g.lid, issued: f ? f.issued : null, units: { stage: g.stageUnits || 'ft', flow: 'cfs' }, thresholds: g.thresholds, t: [], stage: [], flow: [] };
  if (f) f.t.forEach((t, i) => { out.t.push(t); out.stage.push(round(f.stage[i], 100)); out.flow.push(f.flow[i] == null ? null : Math.round(f.flow[i])); });
  return out;
}
// Add the points' current issuances to the archive (newest first, KEEP per point). Returns { arc, added }. Pure.
function archive(arc0, points) {
  const arc = { src: 'NWS / NWPS forecast per issuance at the schedule control points (scripts/controlpoints.js)', points: {} };
  const old = (arc0 && arc0.points) || {};
  let added = 0;
  Object.keys(Object.assign({}, old, points)).forEach((id) => {
    const list = (old[id] || []).slice(), p = points[id];
    if (p && p.issued && p.t.length && !list.some((x) => x.issued === p.issued)) { list.unshift({ issued: p.issued, t: p.t, stage: p.stage, flow: p.flow }); added++; }
    arc.points[id] = list.sort((a, b) => b.issued - a.issued).slice(0, KEEP);
  });
  return { arc, added };
}

if (require.main === module) (async () => {
  const H = require('../js/data.js'), N = require('../js/nwps.js');
  const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
  const bi = process.argv.indexOf('--basin'), T = target(bi > 0 ? process.argv[bi + 1] : null), OUT = T.out, ARC = T.arc;
  const prev = rd(OUT), points = {};
  for (const [site, name, lid, id] of T.points) {
    try {
      const meta = await H.http.fetchJson(N.BASE + lid, {}, 20000, 3);
      let fc = null; try { fc = await H.http.fetchJson(N.BASE + lid + '/stageflow/forecast', {}, 20000, 3); } catch (e) { /* no forecast: thresholds only */ }
      points[site] = point(site, name, meta, fc, N);
    } catch (e) { points[site] = { name, lid, error: e.message }; }
    // keep the last good forecast when this run failed
    if (points[site].error && prev && prev.points && prev.points[site] && !prev.points[site].error) points[site] = Object.assign({}, prev.points[site], { error: points[site].error });
    points[site].id = id;
    const p = points[site]; console.log(site, lid, p.error ? 'error: ' + p.error : 'issued ' + (p.issued ? new Date(p.issued).toISOString() : 'none') + ', ' + p.t.length + ' steps, thresholds ' + (p.thresholds ? 'yes' : 'no'));
  }
  const issuesOf = (o) => JSON.stringify(Object.keys((o && o.points) || {}).sort().map((k) => [k, o.points[k].issued, o.points[k].error || null]));
  const changed = issuesOf({ points }) !== issuesOf(prev);
  if (changed) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    const ids = {}; T.points.forEach((x) => { ids[x[3]] = x[0]; });
    fs.writeFileSync(OUT, JSON.stringify({ src: 'NWS / NWPS (api.water.noaa.gov) stage + flow forecasts and flood thresholds, schedule control points (scripts/controlpoints.js)', fetched: new Date().toISOString(), ids, points }) + '\n');
  }
  const a = archive(rd(ARC), points);
  if (a.added) { fs.mkdirSync(path.dirname(ARC), { recursive: true }); fs.writeFileSync(ARC, JSON.stringify(a.arc) + '\n'); }
  console.log('controlpoints: ' + (changed ? 'written' : 'unchanged') + ', archive +' + a.added);
})().catch((e) => { console.log('controlpoints failed: ' + e.message); process.exitCode = 1; });

module.exports = { POINTS, KEEP, point, archive, target };
