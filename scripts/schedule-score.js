#!/usr/bin/env node
/*
 * Grades issued schedules against what happened (js/schedule-score.js) -> data/schedule/scores.json.
 *
 *   node scripts/schedule-score.js [grade]        grade every issued schedule (data/schedule/YYYY-MM-DD.json) whose
 *                                                 day has ended and is not graded yet; re-grade the target date once
 *                                                 the window has ended. Fetches CWMS pools / releases and USGS flows.
 *   node scripts/schedule-score.js backfill [--fixture FILE] [--cache FILE]
 *                                                 past year from the real-data fixture: each day's schedule is issued
 *                                                 from the actual pool (persistence inflow, no forecasts), then graded.
 *   --stdout                                      print instead of writing.
 *
 * scores.json: { updated, method, days: [{ date, t0, t1, src: 'live' | 'backfill', projects: { CODE: grade },
 * points: { id: point } }], summary: { d7, d30, d365 } } — grade fields in js/schedule-score.js, plus b (pool band
 * ft, null for a power-pool band) and bf (flow band cfs).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const SS = require('../js/schedule-score.js');
const EN = require('../js/schedule-engine.js');
const D = require('../js/drawdown.js');

const HOUR = 3600e3, DAY = 24 * HOUR, AF = 3600 / 43560;
const DIR = path.join(__dirname, '..', 'data', 'schedule'), FILE = path.join(DIR, 'scores.json');
const POINTS = ['albany', 'salem', 'mehama', 'jefferson'];
const fDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const pdate = (t) => fDate.format(new Date(t));
const mean = (a) => { const v = a.filter((x) => x != null && isFinite(x)); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };

/*
 * Grade one issued schedule. A (actuals): { pool(code, t), outMean(code, a, b), outHourly(code, t0, n), rt(code),
 * point(id, site, a, b) } (null where unknown). -> { date, t0, t1, projects, points }
 */
function gradeSchedule(s, A, now) {
  const t0 = s.t0, t24 = t0 + DAY, projects = {}, points = {};
  s.projects.forEach((p) => {
    if (p.error || p.stale || !p.expect || !p.expect.E) return;
    const rt = A.rt(p.code), band = p.band || SS.bands(p.code, { rt, pool: p.pool, release: p.release24 });
    const sugMean = mean((p.profile || p.expect.O || []).slice(0, 24));   // schedules issued before 2026-12-04: expect.O only
    // Model skill: the schedule's own inflow (for a re-regulating dam: the actual upstream release + the schedule's
    // local inflow) with USACE's actual releases, from the actual pool at 00:00.
    let predE = null;
    const p0 = A.pool(p.code, t0), oh = A.outHourly(p.code, t0, 24);
    if (rt && p0 != null && oh && p.expect.I) {
      let I = p.expect.I;
      const uc = EN.FEEDS[p.code];
      if (uc && p.expect.local != null) { const uo = A.outHourly(uc, t0, 24); if (uo) I = uo.map((q) => q + p.expect.local); }
      try {
        let S = rt.stor(p0);
        for (let h = 0; h < 24; h++) S += ((I[h] || 0) - (oh[h] || 0)) * AF;
        predE = rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, S)));
      } catch (e) { predE = null; }
    }
    const actual = { pool: A.pool(p.code, t24), outMean: A.outMean(p.code, t0, t24), poolT1: s.t1 <= now ? A.pool(p.code, s.t1) : null };
    // Feasible target at the target date: a fill no higher than the pool reachable releasing only the minimum
    // (the schedule's floor) with the inflow that actually came.
    let feasT = null;
    if (actual.poolT1 != null && rt && p0 != null && p.target != null && band.kind === 'pool') {
      feasT = p.target;
      if (p.target > p0 && A.inMean) {
        try {
          let S = rt.stor(p0);
          for (let a = t0; a < s.t1; a += DAY) { const i = A.inMean(p.code, a, Math.min(s.t1, a + DAY)); S += (Math.max(0, i == null ? 0 : i) - (p.floor || 0)) * (Math.min(s.t1, a + DAY) - a) / HOUR * AF; }
          feasT = Math.min(p.target, rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, S))));
        } catch (e) { feasT = p.target; }
      }
    }
    const g = SS.grade({ code: p.code, band, expectE: p.expect.E[24], target: p.target, sugMean, predE, feasT, ceil: p.rule != null ? p.rule : null }, actual);
    if (!g.g) return;
    g.b = band.kind === 'power' ? null : band.pool; g.bf = band.flow;
    projects[p.code] = g;
  });
  ((s.basin && s.basin.points) || []).filter((pt) => POINTS.indexOf(pt.id) >= 0).forEach((pt) => {
    const arr = pt.arrives || t24, a = A.point(pt.id, pt.site, arr - 12 * HOUR, arr + 12 * HOUR), gp = SS.gradePoint(pt, a);
    if (gp) points[pt.id] = gp;
  });
  const wy = s.waterYear && s.waterYear.designation ? { d: s.waterYear.designation, s: s.waterYear.status } : null;
  // Water temperature below each dam that day vs its published target (informational).
  // The issue day (Pacific) of the schedule: its window starts that day (00:00 normally, later when the job ran late).
  const date = pdate(t0), temp = {};
  if (A.temp) EN.ORDER.forEach((c) => { const g = A.temp(c, date); if (g) temp[c] = g; });
  return { date, t0, t1: s.t1, wy, projects, points, temp };
}

// Temperature accessor: (code, 'YYYY-MM-DD') -> grade. Dams with a resource-agency band (js/temptargets.js get kind
// 'agency'): js/schedule-score.js gradeTemp on the gauge's daily statistics { day: { max, min, mean } } (°C) by USGS
// site. The other dams (ODEQ TMDL): the 2024–25 TMDL surrogate (release 7DADM no warmer than the inflow 7DADM plus
// the dam's allowance, js/temptargets.js surrogate) within each dam's allocation season, from sur = { site: { tmax,
// q } } (USGS daily); applied to the whole record (backdated before the TMDL's adoption in 2025).
function tempAccessor(levels, bySite, sur) {
  const TT = require('../js/temptargets.js');
  return (code, key) => {
    const d = TT.DAMS[code];
    if (!d) return null;
    const tg = TT.get(code, Date.parse(key + 'T20:00:00Z'), levels);
    if (tg && tg.kind === 'agency') { const days = bySite[d.gauge]; return days ? SS.gradeTemp(tg, days[key] ? days[key].mean : null) : null; }
    if (TT.SURROGATE && TT.SURROGATE[code] && sur) return SS.gradeSurrogate(TT.surrogate(code, key, sur));
    return null;
  };
}
function fixtureTemp(file, surFile) {
  const fx = JSON.parse(fs.readFileSync(file || path.join(__dirname, '..', 'data', 'temptargets', 'fixture-2026.json'), 'utf8')), bySite = {};
  Object.keys(fx.gauges).forEach((s) => { const g = fx.gauges[s], o = {}; g.days.forEach((k, i) => { o[k] = { max: g.max[i], min: g.min[i], mean: g.mean[i] }; }); bySite[s] = o; });
  let sur = null;
  try { sur = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(surFile || path.join(__dirname, '..', 'data', 'temptargets', 'surrogate-2026.json.gz'))).toString()).sites; } catch (e) { sur = null; }
  return tempAccessor(fx.levels, bySite, sur);
}

function summaries(days) { return { d7: SS.summarize(days, 7), d30: SS.summarize(days, 30), d365: SS.summarize(days, 365) }; }
const METHOD = 'Outcome grades: the actual pool at 24:00 vs the pool the schedule expected (a pool that ended closer to the governing target than planned counts as on plan): hit within the pool band, close within twice it, miss beyond. Pool band = max(0.5 ft, one day of the flow band over the pool area), at most 2 ft; flow band = max(200 cfs, 15%) on 24-h means; Dexter / Big Cliff: inside the power pool (close within 1 ft). agree = suggested vs USACE 24-h mean release within the flow band (reported, never a miss). model = pool predicted from USACE’s actual releases and the schedule’s inflow − actual pool. tg = the actual pool at the target date vs a feasible target (the governing target, but a fill no higher than reachable releasing only the minimum with the inflow that came; tf); tc = vs the rule-curve ceiling. wy = the conservation-season designation (js/wateryear.js) the schedule was issued under. temp (per day, informational) = water temperature below each dam: where a resource-agency band is published, the daily mean vs the band (k agency); elsewhere the 2024–25 ODEQ TMDL surrogate within the dam’s allocation season — the release 7DADM no warmer than the inflow 7DADM plus the dam’s allowance (k surrogate; v release, i inflow + allowance; applied back to Dec 2025, before its adoption): d = °C outside (+ over, − under), hit inside, close within 1 °C, miss beyond. Backfill days: issued from the actual pool each day with persistence inflow (no archived forecasts).';

function readScores() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return { days: [] }; } }
function writeScores(days, stdout) {
  // One grade per issue day: the date comes from the schedule's start; a repeat of a day keeps the live grade, then the
  // latest-issued schedule.
  const by = {};
  days.forEach((d) => { if (d.t0 != null) d.date = pdate(d.t0); const o = by[d.date]; if (!o || (d.src === 'live') > (o.src === 'live') || ((d.src === 'live') === (o.src === 'live') && d.t0 >= o.t0)) by[d.date] = d; });
  days = Object.keys(by).map((k) => by[k]);
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  // Conservation-season designation per year: the final one (from 20 May), else the latest provisional.
  const wyYears = {};
  days.forEach((d) => { if (!d.wy) return; const y = d.date.slice(0, 4), cur = wyYears[y]; if (!cur || d.wy.s === 'final' || cur.status !== 'final') wyYears[y] = { designation: d.wy.d, status: d.wy.s, asOf: d.date }; });
  const doc = { updated: new Date().toISOString(), method: METHOD, waterYear: { years: wyYears, src: require('../js/wateryear.js').SRC }, bands: { flowMin: SS.FLOW_MIN, flowFrac: SS.FLOW_FRAC, poolMin: SS.POOL_MIN, poolMax: SS.POOL_MAX, powerPool: SS.POWER_POOL }, summary: summaries(days), days };
  if (stdout) { console.log(JSON.stringify(doc.summary, null, 1)); return doc; }
  fs.writeFileSync(FILE, JSON.stringify(doc) + '\n');
  console.log('wrote ' + FILE + ' (' + days.length + ' days, ' + Math.round(fs.statSync(FILE).size / 1024) + ' KB)');
  return doc;
}

// ---- Backfill from the real-data fixture -------------------------------------------------------
function fixtureActuals(inputs) {
  const BT = require('./schedule-backtest.js'), data = inputs.data, rts = {};
  Object.keys(data).forEach((c) => { if (data[c].rating) rts[c] = D.makeRating(data[c].rating.xs, data[c].rating.ys); });
  const site = { '14191000': inputs.ms.salem, '14174000': inputs.ms.albany };
  return {
    pool: (c, t) => (data[c] ? BT.at(data[c].elev, t) : null),
    outMean: (c, a, b) => (data[c] ? BT.meanOver(data[c].out, a, b) : null),
    inMean: (c, a, b) => (data[c] ? BT.meanOver(data[c].inflow, a, b) : null),
    outHourly: (c, t0, n) => { if (!data[c]) return null; const h = BT.hourly(data[c].out, t0, n); return h.some((x) => x == null) ? null : h; },
    rt: (c) => rts[c] || null,
    point: (id, s, a, b) => (site[s] ? BT.meanOver(site[s], a - 12 * HOUR, b) : null)   // daily values are stamped at the day's start
  };
}
function backfill(fixtureFile, cacheFile) {
  const BT = require('./schedule-backtest.js'), FX = require('./schedule-fixture.js'), zlib = require('zlib');
  const { pacificMidnight } = require('./schedule.js');
  const doc = cacheFile ? JSON.parse(zlib.gunzipSync(fs.readFileSync(cacheFile)).toString()) : FX.load(fixtureFile);
  const inputs = BT.fromDoc(doc), A = fixtureActuals(inputs);
  try { A.temp = fixtureTemp(); } catch (e) { console.log('temperature fixture not available: ' + e.message); }
  const dEnd = doc.today - 8 * DAY, dStart = dEnd - ((doc.days || 365) - 1) * DAY, days = [];
  // Gauges for the projection: the backfill knows only Salem and Albany (daily); Mehama / Jefferson are not graded.
  BT.replay(inputs, { windows: [[dStart, dEnd]], fromActual: true, onDay: (t0, s) => {
    const g = gradeSchedule(s, A, doc.today);
    g.src = 'backfill';
    days.push(g);
  } });
  return days;
}

// ---- Live grading of issued schedules ----------------------------------------------------------
async function liveActuals(H, from, to) {
  H.ratings = H.ratings || require('../js/ratings.js');
  H.history = H.history || require('../js/history.js');
  const byCode = {}, cache = {}, rts = {};
  H.projects.forEach((p) => { byCode[p.code] = p; });
  const series = async (c, key) => {
    const k = c + ':' + key;
    if (!cache[k]) cache[k] = H.fetchCwms(byCode[c].series[key], from - 2 * HOUR, to + 2 * HOUR).catch(() => ({ t: [], v: [] }));
    return cache[k];
  };
  const codes = EN.ORDER.filter((c) => byCode[c]);
  await Promise.all(codes.map(async (c) => {
    await Promise.all([series(c, 'elev'), series(c, 'out'), series(c, 'inflow')]);
    try { const e = await H.ratings.load(H.ratings.cwmsDefs('storage', c)[0]); if (e.data.kind === '1d') rts[c] = D.makeRating(e.data.xs, e.data.ys); } catch (e) { /* no rating: no model skill */ }
  }));
  const S = {};
  for (const c of codes) S[c] = { elev: await series(c, 'elev'), out: await series(c, 'out'), inflow: await series(c, 'inflow') };
  const sites = EN.POINTS.filter((p) => POINTS.indexOf(p.id) >= 0).map((p) => p.site), flows = {};
  try {
    const j = await H.usgsFetch({ sites, codes: ['00060'], daily: true, stat: '00003', start: from - DAY, end: to + DAY }, 60000);
    ((j && j.value && j.value.timeSeries) || []).forEach((ts) => { flows[ts.sourceInfo.siteCode[0].value] = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)['00060']; });
  } catch (e) { /* river points not graded */ }
  // Water temperature: published targets (CWMS levels) and USGS daily max / min / mean (00010) at the gauges below the dams.
  let temp = null;
  try {
    const TT = require('../js/temptargets.js'), levels = await TT.load();
    const tsites = Array.from(new Set(Object.keys(TT.DAMS).map((c) => TT.DAMS[c].gauge))), bySite = {};
    for (const [stat, key] of [['00001', 'max'], ['00002', 'min'], ['00003', 'mean']]) {
      const j = await H.usgsFetch({ sites: tsites, codes: ['00010'], daily: true, stat, start: from - 9 * DAY, end: to + DAY }, 60000);
      ((j && j.value && j.value.timeSeries) || []).forEach((ts) => {
        const site = ts.sourceInfo.siteCode[0].value, s = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)['00010'];
        if (!s) return;
        const o = bySite[site] || (bySite[site] = {});
        s.t.forEach((t, i) => { const k = new Date(t - 8 * HOUR + 12 * HOUR).toISOString().slice(0, 10); (o[k] = o[k] || {})[key] = s.v[i]; });
      });
    }
    // Surrogate (TMDL dams): daily max temperature and mean flow at each dam's release and upstream gauges.
    const sur = {}, ssites = [];
    Object.keys(TT.SURROGATE || {}).forEach((c) => { const g = TT.SURROGATE[c]; [g.release].concat(g.up.map((u) => u.site)).forEach((x) => { if (ssites.indexOf(x) < 0) ssites.push(x); }); });
    for (const [code, stat, key] of [['00010', '00001', 'tmax'], ['00060', '00003', 'q']]) {
      try {
        const j = await H.usgsFetch({ sites: ssites, codes: [code], daily: true, stat, start: from - 9 * DAY, end: to + DAY }, 60000);
        ((j && j.value && j.value.timeSeries) || []).forEach((ts) => {
          const site = ts.sourceInfo.siteCode[0].value, s = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)[code];
          if (!s) return;
          sur[site] = sur[site] || {};
          const o = sur[site][key] = sur[site][key] || {};
          s.t.forEach((t, i) => { o[new Date(t - 8 * HOUR + 12 * HOUR).toISOString().slice(0, 10)] = s.v[i]; });
        });
      } catch (e) { /* surrogate not graded */ }
    }
    temp = tempAccessor(levels, bySite, sur);
  } catch (e) { /* temperature not graded */ }
  const meanOver = (s, a, b) => { if (!s || !s.t) return null; let sum = 0, k = 0; for (let i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b) { sum += s.v[i]; k++; } return k ? sum / k : null; };
  const at = (s, t) => (s && s.t && s.t.length ? H.interpolate(s, t) : null);
  return {
    pool: (c, t) => (S[c] ? at(S[c].elev, t) : null),
    outMean: (c, a, b) => (S[c] ? meanOver(S[c].out, a, b) : null),
    inMean: (c, a, b) => (S[c] ? meanOver(S[c].inflow, a, b) : null),
    outHourly: (c, t0, n) => { if (!S[c]) return null; const o = []; for (let h = 0; h < n; h++) { const m = meanOver(S[c].out, t0 + h * HOUR, t0 + (h + 1) * HOUR); o.push(m == null ? at(S[c].out, t0 + h * HOUR + HOUR / 2) : m); } return o.some((x) => x == null) ? null : o; },
    rt: (c) => rts[c] || null,
    point: (id, site, a, b) => meanOver(flows[site], a - 12 * HOUR, b),
    temp
  };
}
// A day is graded only when at least half of the projects it planned (not stale) got a grade: fewer means the USACE
// pools / releases were missing.
function enoughActuals(s, g) {
  const planned = s.projects.filter((p) => !p.error && !p.stale && p.expect && p.expect.E).length;
  return planned > 0 && Object.keys(g.projects).length * 2 >= planned;
}
// Days written with no project grade (graded during a USACE outage before this rule): dropped so they are graded again.
function dropEmpty(days) { return days.filter((d) => d.src !== 'live' || Object.keys(d.projects || {}).length > 0); }
async function gradeLive(stdout) {
  const H = require('../js/data.js'), now = Date.now(), sc = readScores(), have = {};
  H.ref = H.ref || require('../js/ref.js');   // ratings from data/ref when CWMS is down (model skill)
  dropEmpty(sc.days).forEach((d) => { have[d.date] = d; });
  const files = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const todo = files.map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))).filter((doc) => {
    const s = doc.schedule; if (!s || s.t0 + DAY + 2 * HOUR > now) return false;
    if (!s.projects.some((p) => !p.error && !p.stale)) return false;   // nothing planned from live data (USACE outage)
    const g = have[pdate(s.t0)];
    return !g || g.src === 'backfill' || (s.t1 + 2 * HOUR <= now && Object.keys(g.projects).some((c) => g.projects[c].tg == null && g.projects[c].b != null));
  });
  if (!todo.length) { console.log('nothing to grade'); return; }
  const from = Math.min.apply(null, todo.map((d) => d.schedule.t0)), to = Math.min(now, Math.max.apply(null, todo.map((d) => Math.max(d.schedule.t1, d.schedule.t0 + DAY))));
  const A = await liveActuals(H, from, to);
  todo.forEach((doc) => {
    const g = gradeSchedule(doc.schedule, A, now);
    // No USACE actuals (CWMS outage): no grade for the day, a later run grades it; an earlier grade stands.
    if (!enoughActuals(doc.schedule, g)) { console.log('not graded ' + doc.date + ': USACE actuals missing'); return; }
    g.src = 'live'; have[g.date] = g;
    console.log('graded ' + doc.date + ': ' + Object.keys(g.projects).map((c) => c + ' ' + g.projects[c].g).join(' · '));
  });
  writeScores(Object.keys(have).map((k) => have[k]), stdout);
}

async function main() {
  const mode = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'grade', stdout = process.argv.includes('--stdout');
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
  if (mode === 'backfill') {
    const days = backfill(arg('--fixture'), arg('--cache')), sc = readScores(), keep = sc.days.filter((d) => d.src === 'live'), dates = {};
    keep.forEach((d) => { dates[d.date] = true; });
    writeScores(keep.concat(days.filter((d) => !dates[d.date])), stdout);
    return;
  }
  return gradeLive(stdout);
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { writeScores, readScores, gradeSchedule, enoughActuals, dropEmpty, fixtureActuals, fixtureTemp, tempAccessor, backfill, summaries, METHOD, liveActuals };
