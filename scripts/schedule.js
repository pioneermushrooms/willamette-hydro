#!/usr/bin/env node
/*
 * Daily Automatic Schedule job (GitHub Actions: .github/workflows/schedule.yml). Node 20+, no dependencies.
 *
 *   node scripts/schedule.js issue        build today's schedule (meant for 00:00 Pacific) -> data/schedule/<date>.json
 *   node scripts/schedule.js check        12:00 check of today's schedule against live data (adds .check)
 *   node scripts/schedule.js auto         issue if today's schedule is missing (before 12:00 Pacific), check if due (after)
 *   --stdout                              print instead of writing
 *
 * The engine and the input gathering are the site's own modules (js/schedule-engine.js, js/schedule-inputs.js),
 * so the file this writes matches what the Schedule tab computes. PLANNING AID — not an operating schedule.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'schedule');
const H = require('../js/data.js');
H.ratings = require('../js/ratings.js');
H.levels = require('../js/cwms-levels.js');
H.layers = require('../js/layers.js');
H.history = require('../js/history.js');
H.minflows = require('../js/minflows.js');
H.scheduleCore = require('../js/schedule-core.js');
H.scheduleEngine = require('../js/schedule-engine.js');
H.drawdown = require('../js/drawdown.js');
H.waterYear = require('../js/wateryear.js');
H.weather = require('../js/weather.js');
H.poolFc = require('../js/poolfc.js');
const IN = require('../js/schedule-inputs.js');
const FC = require('../js/inflowfc.js');

// ramps 'rules': each project's published ramping limits (js/ramps.js); ramp: cfs/hr where none is published.
// tier 'auto': the mainstem tier follows the conservation-season designation (js/wateryear.js).
// Inflow: the pool-forecast model (js/poolfc.js inflowSeries, with data/poolfc/skill.json) from the basin rain outlook.
const poolSkill = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'skill.json'), 'utf8')); } catch (e) { return null; } })();
const CFG = { hours: 7 * 24, mode: 'limit', ramps: 'rules', ramp: 100, tier: 'auto', bounds: 'flag', years: 10, poolSkill };

const fPart = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
function pacific(t) { const o = {}; fPart.formatToParts(new Date(t)).forEach((p) => { o[p.type] = p.value; }); return { date: o.year + '-' + o.month + '-' + o.day, hour: +o.hour % 24 }; }
// Pacific midnight (start) of the Pacific day containing t.
function pacificMidnight(t) {
  const d = pacific(t).date;
  for (const off of [7, 8]) { const m = Date.parse(d + 'T00:00:00Z') + off * 3600e3; if (pacific(m).date === d && pacific(m).hour === 0) return m; }
  return Date.parse(d + 'T08:00:00Z');
}

function live() {
  return H.loadAll({}).then((snap) => {
    H.projects.forEach((p) => {
      const d = snap.projects[p.id];
      if (!d) return;
      d.pool = H.continueWith(d.elev, p.lake ? d.lake : null);
      d.outNow = H.continueWith(d.out, p.gage ? d.gage : null);
    });
    return snap;
  });
}
function forecasts() {
  try { return FC.parse(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'inflow-fcst.json'), 'utf8'))); } catch (e) { return null; }
}
function file(date) { return path.join(DIR, date + '.json'); }
function read(date) { try { return JSON.parse(fs.readFileSync(file(date), 'utf8')); } catch (e) { return null; } }
function write(doc, stdout) {
  const txt = JSON.stringify(doc) + '\n';
  if (stdout) { process.stdout.write(JSON.stringify(doc, null, 1).slice(0, 12000) + '\n'); return; }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(file(doc.date), txt);
  fs.writeFileSync(path.join(DIR, 'latest.json'), txt);
  // index of the last 60 days
  const days = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse().slice(0, 60);
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify({ updated: new Date().toISOString(), days }) + '\n');
  // keep 60 days on disk
  fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && days.indexOf(f.slice(0, 10)) < 0).forEach((f) => fs.unlinkSync(path.join(DIR, f)));
}

// Yesterday's planned release for each project during the first 24 h of `t0` (for the dead band).
function prevPlan(t0) {
  const y = read(pacific(t0 - 12 * 3600e3).date === pacific(t0).date ? pacific(t0 - 36 * 3600e3).date : pacific(t0 - 12 * 3600e3).date);
  if (!y || !y.schedule) return null;
  const out = {}, off = Math.round((t0 - y.schedule.t0) / 3600e3);
  y.schedule.projects.forEach((p) => {
    if (!p.profile || off < 0 || off + 24 > p.profile.length) return;
    out[p.code] = p.profile[Math.min(p.profile.length - 1, off + 24)];
  });
  return out;
}

async function issue(stdout) {
  const now = Date.now(), date = pacific(now).date, start = pacificMidnight(now);
  const snap = await live();
  const t0guess = now - start < 4 * 3600e3 ? start : Math.ceil(now / 3600e3) * 3600e3;
  const inp = await IN.gather(H, Object.assign({ now: now, snap: snap, fc: forecasts(), prev: prevPlan(t0guess), deadband: 100 }, CFG));
  // The schedule starts at 00:00 Pacific when the job runs within 4 h of midnight (GitHub runs scheduled jobs
  // late), else at the next whole hour.
  inp.t0 = now - start < 4 * 3600e3 ? start : Math.ceil(now / 3600e3) * 3600e3;
  const s = H.scheduleEngine.build(inp);
  const doc = { date, issuedAt: new Date(now).toISOString(), cfg: CFG, schedule: s, check: null,
    sources: { cwms: snap.sources.cwms.ok + '/' + (snap.sources.cwms.ok + snap.sources.cwms.failed + snap.sources.cwms.empty), usgs: snap.sources.usgs.ok, forecast: !!(inp.projects.LOP && inp.projects.LOP.fc) } };
  write(doc, stdout);
  console.log('issued ' + date + ': ' + s.projects.map((p) => p.code + ' ' + (p.error ? 'ERR ' + p.error : p.release24)).join(' · '));
}

async function check(stdout) {
  const now = Date.now(), date = pacific(now).date, doc = read(date);
  if (!doc) { console.log('no schedule issued for ' + date + '; nothing to check'); return; }
  const snap = await live();
  const liveBy = {};
  H.projects.forEach((p) => {
    const d = snap.projects[p.id] || {};
    liveBy[p.code] = { pool: H.latest(d.pool || d.elev), Q0: (H.latest(d.outNow || d.out) || {}).v };
  });
  const c = H.scheduleEngine.check(doc.schedule, liveBy, now);
  // What must change: re-plan from now to the same end of window.
  const inp = await IN.gather(H, Object.assign({ now: now, snap: snap, fc: forecasts() }, CFG, { hours: Math.max(24, Math.round((doc.schedule.t1 - now) / 3600e3)) }));
  // Also project the pool if the issued release is kept (the scheduled outflow for this hour).
  inp.hold = {};
  c.projects.forEach((x) => { if (x.expectQ != null) inp.hold[x.code] = x.expectQ; });
  const re = H.scheduleEngine.build(inp);
  const replan = {};
  re.projects.forEach((p) => { if (!p.error) replan[p.code] = { release24: p.release24, Efinal: p.Efinal, holdE: p.holdE }; });
  H.scheduleEngine.decide(c, replan, 100);
  c.projects.forEach((x) => { const r = re.projects.filter((p) => p.code === x.code)[0]; if (r && !r.error && x.action === 'change') x.newSteps = r.steps; });
  doc.check = c;
  write(doc, stdout);
  console.log('checked ' + date + ': ' + c.projects.map((p) => p.code + ' ' + p.action + (p.action === 'change' ? ' →' + p.newRelease : '')).join(' · '));
}

async function main() {
  const mode = process.argv[2] || 'auto', stdout = process.argv.includes('--stdout');
  if (mode === 'issue') return issue(stdout);
  if (mode === 'check') return check(stdout);
  const p = pacific(Date.now()), doc = read(p.date);
  if (p.hour < 12) { if (!doc) return issue(stdout); console.log('already issued for ' + p.date); return; }
  if (!doc) return issue(stdout).then(() => check(stdout));
  if (!doc.check) return check(stdout);
  console.log('issued and checked for ' + p.date);
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { pacific, pacificMidnight };
