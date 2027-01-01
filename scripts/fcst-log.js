#!/usr/bin/env node
/*
 * Forecast vs reality log (js/fcstlog.js) -> data/fcst-log/. Kept for good (one file per month), both basins.
 *   node scripts/fcst-log.js rain     after weather-fetch (weather.yml): each new model cycle's basin rain per area, and the
 *                                     atmospheric-river proxy (ar/)
 *   node scripts/fcst-log.js nwps     after controlpoints (alerts.yml): each new NWPS issuance at the control points
 *   node scripts/fcst-log.js daily    (fcst-log.yml): our schedule's pool / inflow forecast, the observed rain / inflow /
 *                                     river flow of the last 10 days (re-fetched: later data replaces provisional), verify
 * Files:
 *   rain/YYYY-MM.jsonl.gz   { b (basin), c (area code), cycle (newest model init, ms), at (fetched, ms), start (first 6-h
 *                           block, ms), med: [28 × 6-h median of the six models, in], ens: { p10, p50, p90 } (ensemble
 *                           percentile curves differenced on the same blocks; Willamette only) | null }
 *   ar/YYYY-MM.jsonl.gz     { b, cycle (models.json latestRun, as rain), at (ar.json generated, ms), t0 (first hour, ms),
 *                           h: { ecmwf: [cfs-like proxy, integer per hour], gfs: [...] }, ens: { model, share: [per 6-h
 *                           block from t0: share of members ≥ 250] } | null }: the atmospheric-river proxy
 *                           (data/weather/ar.json, Willamette), one line per model cycle (the first fetch of it)
 *   nwps/YYYY-MM.jsonl.gz   { b, site, lid, issued, t: [ms], flow: [cfs], stage: [ft] }
 *   pool/YYYY-MM.jsonl.gz   { c, issued, t0, E: [ft hourly], O: [cfs hourly], inflowMean (cfs), inflowSrc, target, targetWhy,
 *                           release24, inflow72, release72 (null when the schedule file lacks them) }; joins
 *                           data/schedule/decisions.json on (c, t0)
 *   (NWRFC reservoir inflow per issuance is already kept in data/inflowfc-archive/YYYY-MM.jsonl.gz.)
 *   obs/YYYY-MM.json        { b: { rain: { c: { start, v } }, inflow: { c: { start, v } }, flow: { site: { start, v } } } }:
 *                           6-h blocks of the month (rain totals in from the Open-Meteo archive at the basin points, ERA5 /
 *                           ERA5T, the last ~5 days provisional; inflow and flow 6-h means, cfs: USACE CWMS, USGS)
 *   verify.json             last 30 days: rain per area by lead (24 / 48 / 72 h windows): forecast and observed totals,
 *                           bias (forecast / observed), mean abs. error, busts (forecast ≥ 1 in, got ≤ 0.4 in) and misses;
 *                           NWRFC inflow per dam and NWPS flow per control point by lead: bias and mean abs. % error
 * Needs Open-Meteo, CWMS and USGS (blocked in cloud sessions): runs in Actions.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const F = require('../js/fcstlog.js');
const ROOT = path.join(__dirname, '..'), DIR = path.join(ROOT, 'data', 'fcst-log'), DAY = 864e5, HOUR = 3600e3;
// The rain log keeps 7 days (28 six-hour blocks) per run, though the forecast now runs 16 days: verification goes to 72 h.
const LOG_BLOCKS = 28;
const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };

// ---- month files --------------------------------------------------------------------------------------------------------
// Every month 'YYYY-MM' from the one holding a to the one holding b (UTC), in order. Pure.
function monthsSpan(a, b) {
  const out = [], d = new Date(Date.UTC(new Date(a).getUTCFullYear(), new Date(a).getUTCMonth(), 1)), end = F.monthOf(b);
  for (let i = 0; i < 120; i++) { const m = F.monthOf(d.getTime()); out.push(m); if (m >= end) break; d.setUTCMonth(d.getUTCMonth() + 1); }
  return out;
}
function readLines(kind, month) {
  const f = path.join(DIR, kind, month + '.jsonl.gz');
  if (!fs.existsSync(f)) return [];
  return zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
// Append records not yet in their month's file (key(rec) identifies one). Returns the number added.
function append(kind, recs, timeOf, key) {
  const byMonth = {};
  recs.forEach((r) => { (byMonth[F.monthOf(timeOf(r))] = byMonth[F.monthOf(timeOf(r))] || []).push(r); });
  let added = 0;
  Object.keys(byMonth).forEach((m) => {
    const old = readLines(kind, m), seen = new Set(old.map(key)), add = byMonth[m].filter((r) => !seen.has(key(r)));
    if (!add.length) return;
    fs.mkdirSync(path.join(DIR, kind), { recursive: true });
    fs.writeFileSync(path.join(DIR, kind, m + '.jsonl.gz'), zlib.gzipSync(old.concat(add).map((r) => JSON.stringify(r)).join('\n') + '\n', { level: 9 }));
    added += add.length;
  });
  return added;
}
const monthStart = (m) => Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 1);
const monthBlocks = (m) => Math.round((Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 1) - monthStart(m)) / F.BLOCK);
// Merge { start, v } block values into a month object's series (newer values replace older ones).
function mergeObs(obj, b, kind, id, series) {
  series.v.forEach((v, k) => {
    if (v == null) return;
    const t = series.start + k * F.BLOCK, m = F.monthOf(t), o = obj[m] = obj[m] || rd(path.join(DIR, 'obs', m + '.json')) || {};
    const s = ((o[b] = o[b] || {})[kind] = o[b][kind] || {})[id] = o[b][kind][id] || { start: monthStart(m), v: new Array(monthBlocks(m)).fill(null) };
    s.v[Math.round((t - s.start) / F.BLOCK)] = v;
  });
}
// The observed blocks of a basin / kind / id over months -> one { start, v } series.
function obsSeries(b, kind, id, months) {
  const parts = months.map((m) => { const o = rd(path.join(DIR, 'obs', m + '.json')); return o && o[b] && o[b][kind] && o[b][kind][id]; }).filter(Boolean);
  if (!parts.length) return null;
  const start = parts[0].start, v = [];
  parts.forEach((p) => { const off = Math.round((p.start - start) / F.BLOCK); p.v.forEach((x, k) => { v[off + k] = x; }); });
  return { start, v: Array.from(v, (x) => (x === undefined ? null : x)) };
}

// ---- basins ----------------------------------------------------------------------------------------------------------
function basins() {
  const H = require('../js/data.js'), W = require('../js/weather.js'), RB = require('../js/basins/rogue.js'), CP = require('./controlpoints.js');
  return [
    { id: 'willamette', dir: 'data/', rain: W.BASINS, projects: H.projects.filter((p) => !p.noStorage), points: CP.POINTS.map((x) => x[0]) },
    { id: 'rogue', dir: 'data/rogue/', rain: RB.rain, projects: RB.projects, points: RB.controlPoints.filter((x) => RB.stations.some((s) => s.site === x[0])).map((x) => x[0]) }
  ];
}

// ---- rain: each new model cycle ----------------------------------------------------------------------------------------
function rainRecords(b, models, ens) {
  if (!models || !models.basins) return [];
  const cycle = models.latestRun || models.t0;
  return Object.keys(models.basins).map((c) => {
    const x = models.basins[c], bl = x.blocks;
    if (!bl || !bl.models) return null;
    const med = F.medianBlocks(bl.models).slice(0, LOG_BLOCKS), e = ens && ens.basins && ens.basins[c] && ens.basins[c].cum;
    const pc = e && e.p50 ? { p10: F.cumBlocks(e.p10, ens.t0, bl.start, med.length), p50: F.cumBlocks(e.p50, ens.t0, bl.start, med.length), p90: F.cumBlocks(e.p90, ens.t0, bl.start, med.length) } : null;
    return { b, c, cycle, at: Date.parse(models.generated) || Date.now(), start: bl.start, med, ens: pc };
  }).filter(Boolean);
}
function logRain() {
  let n = 0;
  basins().forEach((B) => {
    const m = rd(path.join(ROOT, B.dir, 'weather', 'models.json')), e = B.id === 'willamette' ? rd(path.join(ROOT, 'data', 'weather', 'ensemble.json')) : null;
    n += append('rain', rainRecords(B.id, m, e), (r) => r.cycle, (r) => r.b + '|' + r.c + '|' + r.cycle);
  });
  console.log('fcst-log rain: +' + n);
}
// ---- atmospheric-river proxy: each new model cycle (data/weather/ar.json) -------------------------------------------
// One record from ar.json (cycle = the rain log's, from models.json). Pure (check.js).
function arRecord(b, ar, models) {
  if (!ar || !ar.hourly || !ar.t0) return null;
  const ints = (a) => (a || []).map((v) => (v == null || !isFinite(v) ? null : Math.round(v)));
  const ens = ar.ens && ar.blocks ? { model: ar.ens.model, share: ar.blocks.map((x) => (x.ensShare == null ? null : Math.round(x.ensShare * 100) / 100)) } : null;
  return { b, cycle: (models && (models.latestRun || models.t0)) || ar.t0, at: Date.parse(ar.generated) || Date.now(), t0: ar.t0, h: { ecmwf: ints(ar.hourly.ecmwf), gfs: ints(ar.hourly.gfs) }, ens };
}
function logAr() {
  const r = arRecord('willamette', rd(path.join(ROOT, 'data', 'weather', 'ar.json')), rd(path.join(ROOT, 'data', 'weather', 'models.json')));
  console.log('fcst-log ar: +' + (r ? append('ar', [r], (x) => x.cycle, (x) => x.b + '|' + x.cycle) : 0));
}
// ---- NWPS: each new issuance -----------------------------------------------------------------------------------------
function logNwps() {
  let n = 0;
  basins().forEach((B) => {
    const cp = rd(path.join(ROOT, B.dir, 'forecast', 'controlpoints.json')), recs = [];
    Object.keys((cp && cp.points) || {}).forEach((site) => { const p = cp.points[site]; if (p.issued && p.t && p.t.length) recs.push({ b: B.id, site, lid: p.lid, issued: p.issued, t: p.t, flow: p.flow, stage: p.stage }); });
    n += append('nwps', recs, (r) => r.issued, (r) => r.b + '|' + r.site + '|' + r.issued);
  });
  console.log('fcst-log nwps: +' + n);
}
// ---- our schedule's pool / inflow forecast -----------------------------------------------------------------------------
function poolRecords(latest) {
  const s = latest && latest.schedule;
  if (!s || !s.projects) return [];
  const issued = Date.parse(latest.issuedAt) || s.t0;
  const opt = (v) => (v === undefined ? null : v);
  return s.projects.filter((p) => p.expect && p.expect.E).map((p) => ({ c: p.code, issued, t0: s.t0, E: p.expect.E, O: p.expect.O || null, inflowMean: p.inflowMean != null ? Math.round(p.inflowMean) : null, inflowSrc: p.inflowSrc || null,
    target: opt(p.target), targetWhy: opt(p.targetWhy), release24: opt(p.release24), inflow72: opt(p.inflow72), release72: opt(p.release72) }));   // inflow72 / release72: newer engines only
}

// ---- observed ---------------------------------------------------------------------------------------------------------
async function observe(now) {
  const H = require('../js/data.js'), from = F.blockStart(now - 10 * DAY), months = {};
  const day = (t) => new Date(t).toISOString().slice(0, 10);
  for (const B of basins()) {
    // rain: Open-Meteo archive hourly at the area points (GMT), area mean
    const codes = Object.keys(B.rain), pts = [], who = [];
    codes.forEach((c) => B.rain[c].pts.forEach((p) => { pts.push(p); who.push(c); }));
    for (let i = 0; i < pts.length; i += 10) {
      const b = pts.slice(i, i + 10);
      try {
        const j = await H.http.fetchJson('https://archive-api.open-meteo.com/v1/archive?latitude=' + b.map((p) => p[0]).join(',') + '&longitude=' + b.map((p) => p[1]).join(',') +
          '&start_date=' + day(from) + '&end_date=' + day(now - DAY) + '&hourly=precipitation&precipitation_unit=inch&timezone=GMT', {}, 60000, 3);
        (Array.isArray(j) ? j : [j]).forEach((x, k) => { b[k].h = x.hourly; });
      } catch (e) { console.log('obs rain failed:', e.message); }
    }
    codes.forEach((c) => {
      const hs = pts.map((p, i) => (who[i] === c ? p.h : null)).filter(Boolean);
      if (!hs.length) return;
      const t0 = Date.parse(hs[0].time[0] + ':00Z'), hourly = hs[0].time.map((_, k) => { const v = hs.map((h) => h.precipitation[k]); return v.some((x) => x == null) ? null : v.reduce((a, x) => a + x, 0) / v.length; });
      mergeObs(months, B.id, 'rain', c, F.blocks(hourly, t0, Math.floor((now - t0) / F.BLOCK) - 1, 'sum'));
    });
    // reservoir inflow: CWMS, 6-h means of the readings
    for (const p of B.projects) {
      try {
        const s = await H.fetchCwms(p.series.inflow, from, now);
        mergeObs(months, B.id, 'inflow', p.code, blockMeans(s.t, s.v, from, now));
      } catch (e) { console.log('obs inflow', p.code, 'failed:', e.message); }
    }
    // river flow at the control points: USGS
    try {
      const u = H.parseUsgs(await H.usgsFetch({ sites: B.points, codes: ['00060'], period: 'P11D' }, 60000));
      B.points.forEach((site) => { const f = u[site] && u[site].flow; if (f) mergeObs(months, B.id, 'flow', site, blockMeans(f.t, f.v, from, now)); });
    } catch (e) { console.log('obs flow failed:', e.message); }
  }
  fs.mkdirSync(path.join(DIR, 'obs'), { recursive: true });
  Object.keys(months).forEach((m) => fs.writeFileSync(path.join(DIR, 'obs', m + '.json'), JSON.stringify(months[m]) + '\n'));
  console.log('fcst-log obs: months ' + Object.keys(months).join(', '));
}
// Irregular readings -> 6-h block means from `from` (blocks with ≥ 1/2 of an hourly coverage). Pure.
function blockMeans(t, v, from, now) {
  const start = F.blockStart(from), n = Math.floor((now - start) / F.BLOCK), sum = new Array(n).fill(0), cnt = new Array(n).fill(0), hrs = new Array(n).fill(null).map(() => new Set());
  t.forEach((x, i) => { const k = Math.floor((x - start) / F.BLOCK); if (k >= 0 && k < n && v[i] != null && isFinite(v[i])) { sum[k] += v[i]; cnt[k]++; hrs[k].add(Math.floor(x / HOUR)); } });
  return { start, v: sum.map((s, k) => (hrs[k].size >= 3 ? Math.round(s / cnt[k]) : null)) };
}

// ---- verification -----------------------------------------------------------------------------------------------------
function verify(now) {
  const since = now - 30 * DAY, months = monthsSpan(now - 40 * DAY, now);   // every month in between (on 1 Jan: Nov, Dec, Jan)
  const out = { generated: new Date(now).toISOString(), window: { from: new Date(since).toISOString(), to: new Date(now).toISOString() }, leads: F.LEADS, bust: F.BUST, miss: F.MISS, rain: {}, inflow: {}, flow: {} };
  const rain = [].concat.apply([], months.map((m) => readLines('rain', m))).filter((r) => r.cycle >= since);
  const nwps = [].concat.apply([], months.map((m) => readLines('nwps', m))).filter((r) => r.issued >= since);
  basins().forEach((B) => {
    out.rain[B.id] = {};
    Object.keys(B.rain).forEach((c) => {
      const runs = rain.filter((r) => r.b === B.id && r.c === c).map((r) => ({ cycle: r.cycle, start: r.start, v: r.med }));
      const o = obsSeries(B.id, 'rain', c, months);
      if (runs.length && o) { const v = F.verifyRain(runs, o); v.busts = v.busts.slice(0, 10); v.misses = v.misses.slice(0, 10); out.rain[B.id][c] = v; }
    });
    out.flow[B.id] = {};
    B.points.forEach((site) => {
      const iss = nwps.filter((r) => r.b === B.id && r.site === site && r.flow).map((r) => ({ issued: r.issued, t: r.t, v: r.flow }));
      const o = obsSeries(B.id, 'flow', site, months);
      if (iss.length && o) out.flow[B.id][site] = F.verifyFlow(iss, o);
    });
  });
  // NWRFC inflow (Willamette; data/inflowfc-archive lines { c, i, f: [[hours ahead, cfs]] })
  const arc = [].concat.apply([], months.map((m) => { const f = path.join(ROOT, 'data', 'inflowfc-archive', m + '.jsonl.gz'); return fs.existsSync(f) ? zlib.gunzipSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; }));
  basins()[0].projects.forEach((p) => {
    const iss = arc.filter((x) => x.c === p.code && Date.parse(x.i) >= since).map((x) => { const i = Date.parse(x.i); return { issued: i, t: x.f.map((s) => i + s[0] * HOUR), v: x.f.map((s) => s[1]) }; });
    const o = obsSeries('willamette', 'inflow', p.code, months);
    if (iss.length && o) out.inflow[p.code] = F.verifyFlow(iss, o);
  });
  fs.writeFileSync(path.join(DIR, 'verify.json'), JSON.stringify(out) + '\n');
  console.log('fcst-log verify: rain areas ' + Object.values(out.rain).reduce((a, x) => a + Object.keys(x).length, 0) + ', inflow ' + Object.keys(out.inflow).length + ', flow ' + Object.values(out.flow).reduce((a, x) => a + Object.keys(x).length, 0));
}

// One-time: the runs already kept in the short archives (data/forecast-archive/models.json ~2.5 days of model blocks,
// data/*forecast-archive/controlpoints.json ~10 days of NWPS issuances).
function backfill() {
  const a = rd(path.join(ROOT, 'data', 'forecast-archive', 'models.json')), recs = [];
  ((a && a.issues) || []).forEach((i) => Object.keys(i.basins || {}).forEach((c) => {
    const bl = i.basins[c];
    if (bl && bl.models) recs.push({ b: 'willamette', c, cycle: i.latestRun || i.t0, at: i.at, start: bl.start, med: F.medianBlocks(bl.models), ens: null });
  }));
  console.log('backfill rain: +' + append('rain', recs, (r) => r.cycle, (r) => r.b + '|' + r.c + '|' + r.cycle));
  let n = 0;
  basins().forEach((B) => {
    const arc = rd(path.join(ROOT, B.dir, 'forecast-archive', 'controlpoints.json')), cp = rd(path.join(ROOT, B.dir, 'forecast', 'controlpoints.json')), out = [];
    Object.keys((arc && arc.points) || {}).forEach((site) => arc.points[site].forEach((x) => { if (x.issued && x.t && x.t.length) out.push({ b: B.id, site, lid: cp && cp.points[site] ? cp.points[site].lid : null, issued: x.issued, t: x.t, flow: x.flow, stage: x.stage }); }));
    n += append('nwps', out, (r) => r.issued, (r) => r.b + '|' + r.site + '|' + r.issued);
  });
  console.log('backfill nwps: +' + n);
  const sd = path.join(ROOT, 'data', 'schedule'), pr = [];
  fs.readdirSync(sd).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).forEach((f) => pr.push.apply(pr, poolRecords(rd(path.join(sd, f)))));
  console.log('backfill pool: +' + append('pool', pr, (r) => r.issued, (r) => r.c + '|' + r.issued));
}

async function main(what) {
  const now = Date.now();
  if (what === 'backfill') return backfill();
  if (what === 'rain') { logRain(); try { logAr(); } catch (e) { console.log('warning: fcst-log ar: ' + e.message); } return; }
  if (what === 'nwps') return logNwps();
  if (what === 'daily') {
    console.log('fcst-log pool: +' + append('pool', poolRecords(rd(path.join(ROOT, 'data', 'schedule', 'latest.json'))), (r) => r.issued, (r) => r.c + '|' + r.issued));
    await observe(now);
    return verify(now);
  }
  if (what === 'verify') return verify(now);   // verification only, from the logs on disk
  throw new Error('usage: fcst-log.js rain | nwps | daily | verify | backfill');
}
if (require.main === module) Promise.resolve(main(process.argv[2])).catch((e) => { console.log('fcst-log failed: ' + e.message); process.exitCode = 1; });
// The model cycle a rain fetch at `fetchedAt` (ms or ISO) used: the newest logged cycle fetched at or before it.
function cycleAt(fetchedAt, basin) {
  const t = typeof fetchedAt === 'number' ? fetchedAt : Date.parse(fetchedAt), ms = monthsSpan(t - 32 * DAY, t);
  return F.cycleAt([].concat.apply([], ms.map((m) => readLines('rain', m))).filter((r) => r.b === (basin || 'willamette')), t);
}
module.exports = { monthsSpan, verify, arRecord, cycleAt, rainRecords, poolRecords, blockMeans, readLines, append, mergeObs, obsSeries, DIR };
