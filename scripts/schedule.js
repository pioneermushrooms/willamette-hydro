#!/usr/bin/env node
/*
 * Daily Automatic Schedule job (GitHub Actions: .github/workflows/schedule.yml). Node 20+, no dependencies.
 *
 * Cadence: a schedule is ISSUED twice a week (ISSUE_DAYS: Monday and Thursday, 00:00 Pacific), covering the days to the
 * next issue plus one day of overlap, with each project's release changes listed (data/schedule/issue.json, history in
 * data/schedule/issues/<date>.json). Every day at 00:00 the day's file (data/schedule/<date>.json, latest.json: what
 * the Schedule tab and the grades read) is the issue in force for that day — its releases, the pool expected with them
 * from the pool now. The 12:00 check monitors; it REVISES the issue mid-week only for a project (and its pass-through
 * partner) whose issued releases would go below the minimum or leave the pool off the issued plan by more than the
 * re-issue band (js/schedule-engine.js reissueCheck); the issue is then flagged "revised <weekday>".
 *
 *   node scripts/schedule.js issue        issue a schedule now (normally Mon / Thu 00:00 Pacific)
 *   node scripts/schedule.js day          today's file from the issue in force (issues one if none covers today)
 *   node scripts/schedule.js check        12:00 check of today's schedule against live data (adds .check; may revise)
 *   node scripts/schedule.js auto         before 12:00: issue on an issue day, else the day file; after: check if due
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
H.ref = require('../js/ref.js');   // CWMS down or slow: ratings, levels and rule curves from the copies bundled in data/ref (2026-12-29: every project failed with 'No elevation–storage table')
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
const DEC = require('./schedule-decisions.js');

// ramps 'rules': each project's published ramping limits (js/ramps.js); ramp: cfs/hr where none is published.
// tier 'auto': the mainstem tier follows the conservation-season designation (js/wateryear.js).
// Inflow: the pool-forecast model (js/poolfc.js inflowSeries, with data/poolfc/skill.json) from the basin rain outlook.
const poolSkill = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'skill.json'), 'utf8')); } catch (e) { return null; } })();
// Mainstem (Salem / Albany): routed through js/routing.js (data/routing/params.json), shortfalls allocated by the
// mainstem priority (default standard: cost cap 0.03; Lookout Point never below its target May–Sep — owner, 2026-12-11).
H.routing = require('../js/routing.js');
try { H.routing.setParams(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'routing', 'params.json'), 'utf8'))); } catch (e) { /* fixed lags */ }
const CFG = { hours: 7 * 24, mode: 'limit', ramps: 'rules', ramp: 100, tier: 'auto', bounds: 'flag', years: 10, poolSkill, routed: true, mainstemPriority: 'standard', protectMode: 'strict', operable: true };

const fPart = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
function pacific(t) { const o = {}; fPart.formatToParts(new Date(t)).forEach((p) => { o[p.type] = p.value; }); return { date: o.year + '-' + o.month + '-' + o.day, hour: +o.hour % 24 }; }
// Pacific midnight (start) of the Pacific day containing t.
function pacificMidnight(t) {
  const d = pacific(t).date;
  for (const off of [7, 8]) { const m = Date.parse(d + 'T00:00:00Z') + off * 3600e3; if (pacific(m).date === d && pacific(m).hour === 0) return m; }
  return Date.parse(d + 'T08:00:00Z');
}

const HOUR = 3600e3, DAY = 24 * HOUR;
const ISSUE_DAYS = [1, 4];   // Pacific weekdays (0 = Sunday): Monday and Thursday
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function weekday(date) { return new Date(date + 'T12:00:00Z').getUTCDay(); }
function addDays(date, k) { return new Date(Date.parse(date + 'T12:00:00Z') + k * DAY).toISOString().slice(0, 10); }
function isIssueDay(date) { return ISSUE_DAYS.indexOf(weekday(date)) >= 0; }
// The next issue day after `date`.
function nextIssue(date) { for (let k = 1; k <= 7; k++) { const d = addDays(date, k); if (isIssueDay(d)) return d; } return addDays(date, 7); }

// The issued hourly releases of project p from time t (its own t0 where it was revised); null past the issue's end.
function issuedFrom(p, t, t0) {
  if (!p || p.error || !p.profile) return null;
  const off = Math.round((t - (p.t0 != null ? p.t0 : t0)) / HOUR);
  return off >= 0 && off < p.profile.length - 1 ? p.profile.slice(off) : null;
}

/*
 * A day's schedule from the issue in force. issue: the issue doc; s: build() from the day's start with inp.holdProfile =
 * the issued releases (so keep.E is the pool expected with them from the pool now). Each project keeps the build's
 * target, floor, band and inflow, with the issued releases: profile, expect.O, steps, changes, release24; expect.E =
 * keep.E. A project the issue does not cover keeps the build's own plan.
 */
function dayFromIssue(issue, s) {
  const t0 = s.t0, byCode = {};
  issue.schedule.projects.forEach((p) => { byCode[p.code] = p; });
  const projects = s.projects.map((p) => {
    const q = issuedFrom(byCode[p.code], t0, issue.schedule.t0);
    if (p.error || !q || !p.keep) return p;
    const n = p.profile.length, out = p.profile.map((x, h) => q[Math.min(h, q.length - 1)]);
    const row = { out };
    return Object.assign({}, p, {
      profile: out, release24: H.scheduleCore.roundFlow(out[Math.min(24, n - 1)]), Efinal: p.keepE, held: null, holdE: null, keepE: undefined, keep: undefined,
      expect: Object.assign({}, p.expect, { E: p.keep.E.slice(0, 25), O: out.slice(0, 25).map(Math.round) }),
      steps: H.scheduleEngine.table(row, t0, 24), changes: H.scheduleEngine.table(row, t0, 24).filter((x) => x.q0 !== x.q1),
      reasons: ['As issued ' + issue.date + (issue.revised ? ' (revised ' + issue.revised.day + ')' : '') + '.']
    });
  });
  return Object.assign({}, s, { projects, basin: issue.schedule.basin, issue: { date: issue.date, revised: issue.revised || null, next: issue.nextIssue } });
}

/*
 * USACE outage / incomplete inputs. A project the build could not plan (no rating, no pool: CWMS down) keeps the releases
 * in force — the issue's, else the newest earlier day file's — re-timed to t0 and flagged stale: true with staleWhy; one
 * with none in force keeps the error with pool / target null and no changes (the v0 contract holds either way).
 */
function cwmsDown(snap) { const c = snap && snap.sources && snap.sources.cwms; return !c || c.ok === 0; }
// all: every project failed (no live readings anywhere) — reported as the outage too.
function staleWhy(snap, since, err, all) { return cwmsDown(snap) || all ? 'USACE data unavailable since ' + since : 'inputs incomplete' + (err ? ': ' + err : ''); }
// The release plan of project p (planned from srcT0, or its own t0) from t0 on, as a day-file project; null if it has ended.
function carry(p, srcT0, t0, why, from) {
  const q = issuedFrom(p, t0, srcT0);
  if (!q || q.length < 25) return null;
  const off = Math.round((t0 - (p.t0 != null ? p.t0 : srcT0)) / HOUR), x = p.expect || {}, row = { out: q };
  const sl = (a) => (Array.isArray(a) ? a.slice(off, off + 25) : a);
  const E = sl(x.E), steps = H.scheduleEngine.table(row, t0, 24);
  return Object.assign({}, p, {
    t0: undefined, profile: q, release24: H.scheduleCore.roundFlow(q[24]), keep: undefined, keepE: undefined,
    pool: E && E[0] != null ? Math.round(E[0] * 100) / 100 : p.pool != null ? p.pool : null, target: p.target != null ? p.target : null,
    expect: Object.assign({}, x, { E, I: sl(x.I), O: q.slice(0, 25).map(Math.round) }),
    steps, changes: steps.filter((c) => c.q0 !== c.q1), stale: true, staleWhy: why,
    reasons: ['Carried forward from ' + from + ' (' + why + ').']
  });
}
// The newest earlier day file (within 7 days) that has a plan for `code`: { p, t0, date } or null.
function lastPlan(code, date) {
  for (let k = 1; k <= 7; k++) {
    const d = read(addDays(date, k * -1)), q = d && d.schedule && d.schedule.projects.filter((x) => x.code === code && !x.error)[0];
    if (q) return { p: q, t0: d.schedule.t0, date: d.date };
  }
  return null;
}
// Fill the projects of a day schedule s that have no plan (see above). -> { s, stale: [codes] }
function fillGaps(s, iss, snap, date, since) {
  const all = s.projects.every((p) => p.error), stale = [], byCode = {};
  if (iss) iss.schedule.projects.forEach((p) => { if (!p.error) byCode[p.code] = p; });
  const projects = s.projects.map((p) => {
    if (!p.error) return p;
    const why = staleWhy(snap, since, p.error, all);
    let c = byCode[p.code] ? carry(byCode[p.code], iss.schedule.t0, s.t0, why, 'the issue of ' + iss.date) : null;
    if (!c) { const lp = lastPlan(p.code, date); if (lp) c = carry(lp.p, lp.t0, s.t0, why, 'the schedule of ' + lp.date); }
    stale.push(p.code);
    return c || Object.assign({}, p, { pool: p.pool != null ? p.pool : null, target: p.target != null ? p.target : null, changes: p.changes || [], stale: true, staleWhy: why });
  });
  return { s: Object.assign({}, s, { projects }), stale };
}
// When the outage began: kept from yesterday's file while it lasts.
// Today's file counts too: a stale one, or one written with no CWMS series at all (before this handling: its run time).
function staleSince(date, now) {
  for (const d of [read(date), read(addDays(date, -1))]) {
    if (d && d.stale && d.stale.since) return d.stale.since;
    if (d && d.date === date && d.sources && /^0\//.test(d.sources.cwms || '')) return d.dayAt || d.issuedAt;
  }
  return new Date(now).toISOString();
}
// A day file written with projects that have neither a plan nor the stale flag (before the outage handling), or with
// stale projects: rebuilt by the next run.
function needsRebuild(doc) { return !!(doc && doc.schedule && doc.schedule.projects.some((p) => p.error || p.stale)); }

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
}// NWS river forecasts at the control points (data/forecast/controlpoints.json, js/schedule-inputs.js cpForecasts).
function cpFc() { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'forecast', 'controlpoints.json'), 'utf8')); } catch (e) { return null; } }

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

function readIssue() { try { return JSON.parse(fs.readFileSync(path.join(DIR, 'issue.json'), 'utf8')); } catch (e) { return null; } }
function writeIssue(doc, stdout) {
  if (stdout) { process.stdout.write(JSON.stringify({ date: doc.date, nextIssue: doc.nextIssue, cover: doc.cover, revised: doc.revised }, null, 1) + '\n'); return; }
  const txt = JSON.stringify(doc) + '\n', hd = path.join(DIR, 'issues');
  fs.mkdirSync(hd, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'issue.json'), txt);
  fs.writeFileSync(path.join(hd, doc.date + '.json'), txt);
  const keep = fs.readdirSync(hd).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
  keep.slice(30).forEach((f) => fs.unlinkSync(path.join(hd, f)));   // about 15 weeks of issues
}
// Release changes per day of an issue: { 'YYYY-MM-DD': [{ code, name, from, to, q0, q1 }] } (Pacific days).
function changesByDay(sched) {
  const days = {};
  sched.projects.forEach((p) => (p.changes || []).forEach((c) => { const d = pacific(c.from).date; (days[d] = days[d] || []).push({ code: p.code, name: p.name, from: c.from, to: c.to, q0: c.q0, q1: c.q1 }); }));
  Object.keys(days).forEach((d) => days[d].sort((a, b) => a.from - b.from));
  return days;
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

function sources(snap, inp) { return { cwms: snap.sources.cwms.ok + '/' + (snap.sources.cwms.ok + snap.sources.cwms.failed + snap.sources.cwms.empty), usgs: snap.sources.usgs.ok, forecast: !!(inp.projects.LOP && inp.projects.LOP.fc) }; }
// The schedule starts at 00:00 Pacific when the job runs within 4 h of midnight (GitHub runs scheduled jobs late),
// else at the next whole hour.
function startOf(now) { const start = pacificMidnight(now); return now - start < 4 * HOUR ? start : Math.ceil(now / HOUR) * HOUR; }

// Issue: plan the window from now; the issue covers to the next issue day + 1 day (overlap). The dead band holds a
// project at the release the previous issue had planned (fewer changes).
async function issue(stdout) {
  const now = Date.now(), date = pacific(now).date, t0 = startOf(now), next = nextIssue(date);
  const coverTo = pacificMidnight(Date.parse(next + 'T12:00:00Z')) + DAY;
  const snap = await live(), old = readIssue(), prev = {};
  if (old) old.schedule.projects.forEach((p) => { const q = issuedFrom(p, t0, old.schedule.t0); if (q && q.length > 24) prev[p.code] = q[24]; });
  const inp = await IN.gather(H, Object.assign({ now: now, snap: snap, fc: forecasts(), cpFc: cpFc(), prev: Object.keys(prev).length ? prev : prevPlan(t0), deadband: 100 }, CFG));
  inp.t0 = t0; inp.expectHours = Math.round((coverTo - t0) / HOUR);
  let s = H.scheduleEngine.build(inp);
  const bad = s.projects.filter((p) => p.error).map((p) => p.code);
  // USACE down / inputs incomplete: keep the issue in force while it covers tomorrow (today's file carries it forward).
  if (bad.length && old && old.cover && old.cover.to >= t0 + DAY && (cwmsDown(snap) || bad.length * 2 >= s.projects.length)) {
    console.log('issue postponed (' + staleWhy(snap, 'now', null, bad.length === s.projects.length) + '; no plan for ' + bad.join(', ') + '): the issue of ' + old.date + ' stays in force');
    return day(stdout, true, { snap, inp });
  }
  // Otherwise projects without a plan keep the previous issue's releases (flagged stale).
  let staleInfo = null;
  if (bad.length) {
    const since = staleSince(date, now), f = fillGaps(s, old, snap, date, since);
    s = f.s; staleInfo = { since, why: staleWhy(snap, since, null, f.stale.length === s.projects.length), codes: f.stale };
  }
  const doc = { date, kind: 'issue', issuedAt: new Date(now).toISOString(), nextIssue: next, cover: { from: t0, to: coverTo }, revised: null, revisions: [], cfg: CFG, schedule: s,
    changesByDay: changesByDay(s), sources: sources(snap, inp), stale: staleInfo };
  writeIssue(doc, stdout);
  // Decision log (data/schedule/decisions.json): what drove each release; earlier entries scored once 72 h have passed.
  if (!stdout) { try { DEC.record('issue', s, inp, now, null); DEC.score(snap, H, now); } catch (e) { console.log('decision log: ' + e.message); } }
  // Today's file: the issue's first day.
  write({ date, issuedAt: doc.issuedAt, cfg: CFG, schedule: Object.assign({}, s, { issue: { date, revised: null, next } }), check: null, sources: doc.sources, stale: staleInfo }, stdout);
  console.log('issued ' + date + ' (next ' + next + '): ' + s.projects.map((p) => p.code + ' ' + (p.error ? 'ERR ' + p.error : p.release24 + ' (' + (p.changes || []).length + ' changes)')).join(' · '));
}

// Day file from the issue in force (a new issue if none covers today).
// keepIssue: the issue was postponed (USACE down), so no new issue is attempted; pre: its { snap, inp }.
async function day(stdout, keepIssue, pre) {
  const now = Date.now(), date = pacific(now).date, t0 = startOf(now), iss = readIssue();
  if (!keepIssue && (!iss || !iss.cover || iss.cover.to < t0 + DAY || isIssueDay(date) && iss.date !== date)) return issue(stdout);
  const snap = pre ? pre.snap : await live(), hp = {};
  iss.schedule.projects.forEach((p) => { const q = issuedFrom(p, t0, iss.schedule.t0); if (q) hp[p.code] = q; });
  const inp = pre ? pre.inp : await IN.gather(H, Object.assign({ now: now, snap: snap, fc: forecasts(), cpFc: cpFc() }, CFG));
  inp.t0 = t0; inp.holdProfile = hp;
  let s = dayFromIssue(iss, H.scheduleEngine.build(inp)), staleInfo = null;
  if (s.projects.some((p) => p.error)) {
    const since = staleSince(date, now), errs = Array.from(new Set(s.projects.filter((p) => p.error).map((p) => p.error))), f = fillGaps(s, iss, snap, date, since);
    s = f.s; staleInfo = { since, why: staleWhy(snap, since, null, f.stale.length === s.projects.length), codes: f.stale };
    console.log('no plan from live data for ' + f.stale.join(', ') + ': ' + errs.join(' | ') + ' (CWMS ' + sources(snap, inp).cwms + ')');
    if (f.stale.length === s.projects.length) {
      // Nothing planned from live data: today's file is the issue in force, unchanged, if one was already written.
      const cur = read(date);
      if (cur && !needsRebuild(cur)) { console.log('USACE data unavailable: today\'s file kept as written'); return; }
    }
  }
  write({ date, issuedAt: iss.issuedAt, dayAt: new Date(now).toISOString(), cfg: CFG, schedule: s, check: null, sources: sources(snap, inp), stale: staleInfo }, stdout);
  console.log('day ' + date + ' from issue ' + iss.date + (iss.revised ? ' (revised ' + iss.revised.day + ')' : '') + ': ' + s.projects.map((p) => p.code + ' ' + (p.stale ? 'stale ' : '') + (p.error && !p.profile ? 'ERR' : p.release24)).join(' · ') + (staleInfo ? ' — ' + staleInfo.why : ''));
}

async function check(stdout) {
  const now = Date.now(), date = pacific(now).date, doc = read(date);
  if (!doc) { console.log('no schedule issued for ' + date + '; nothing to check'); return; }
  const snap = await live();
  // USACE down: no check (nothing to compare with, and no revision from guesses); a later slot retries.
  if (cwmsDown(snap) || doc.schedule.projects.every((p) => p.stale)) { console.log('check skipped: USACE data unavailable'); return; }
  const liveBy = {};
  H.projects.forEach((p) => {
    const d = snap.projects[p.id] || {};
    // A frozen USACE release feed is not taken as the release now (js/schedule-inputs.js liveFlows).
    const lf = IN.liveFlows(H, snap, p.code, now, null);
    liveBy[p.code] = { pool: H.latest(d.pool || d.elev), Q0: lf.Q0, stale: lf.note };
  });
  const c = H.scheduleEngine.check(doc.schedule, liveBy, now);
  // What must change: re-plan from now to the same end of window.
  const inp = await IN.gather(H, Object.assign({ now: now, snap: snap, fc: forecasts(), cpFc: cpFc() }, CFG, { hours: Math.max(24, Math.round((doc.schedule.t1 - now) / 3600e3)) }));
  // Also project the pool if the issued release is kept (the scheduled outflow for this hour).
  inp.hold = {};
  c.projects.forEach((x) => { if (x.expectQ != null) inp.hold[x.code] = x.expectQ; });
  // Re-issue rule: keep the issued releases (holdProfile) to the next issue (keepHours) vs what the issue expected then.
  const iss = readIssue(), t1 = Math.ceil(now / HOUR) * HOUR, hp = {}, exp = {};
  let keepH = 24;
  if (iss) {
    keepH = Math.max(24, Math.round((pacificMidnight(Date.parse(iss.nextIssue + 'T12:00:00Z')) - t1) / HOUR));
    iss.schedule.projects.forEach((p) => {
      const q = issuedFrom(p, t1, iss.schedule.t0); if (!q) return;
      hp[p.code] = q;
      const off = Math.round((t1 - (p.t0 != null ? p.t0 : iss.schedule.t0)) / HOUR) + keepH;
      exp[p.code] = p.expect && p.expect.E && off < p.expect.E.length ? p.expect.E[off] : null;
      inp.prev = inp.prev || {}; inp.prev[p.code] = q[Math.min(24, q.length - 1)];
    });
    inp.holdProfile = hp; inp.keepHours = keepH; inp.expectHours = Math.round((iss.cover.to - t1) / HOUR); inp.deadband = 100;
  }
  const re = H.scheduleEngine.build(inp);
  const replan = {};
  re.projects.forEach((p) => { if (!p.error) replan[p.code] = { release24: p.release24, Efinal: p.Efinal, holdE: p.holdE }; });
  H.scheduleEngine.decide(c, replan, 100);
  const flag = {};
  const watchWhy = {};
  const staleCode = {}; doc.schedule.projects.forEach((p) => { if (p.stale) staleCode[p.code] = true; });
  if (iss) re.projects.forEach((p) => { if (!hp[p.code] || p.error || staleCode[p.code]) return; const r = H.scheduleEngine.reissueCheck(hp[p.code], p, exp[p.code]); if (r.need) flag[p.code] = r.why; else if (r.watch) watchWhy[p.code] = r.watch; });
  const E = H.scheduleEngine;
  Object.keys(flag).forEach((k) => { [E.FEEDS[k], E.FEEDS_INTO[k]].forEach((c2) => { if (c2 && hp[c2] && !flag[c2]) flag[c2] = 'with ' + (E.NAMES[k] || k) + ' (pass-through)'; }); });
  // Monitoring only: 'change' becomes 'watch' (off its band, within the re-issue rule); 'revised' where the issue is revised.
  c.projects.forEach((x) => {
    const r = re.projects.filter((p) => p.code === x.code)[0];
    if (flag[x.code]) { x.action = 'revised'; x.why = flag[x.code]; if (r && !r.error) x.newSteps = r.steps; }
    else if (x.action === 'change' || watchWhy[x.code]) { x.action = 'watch'; if (watchWhy[x.code]) x.why = watchWhy[x.code]; }
  });
  const codes = Object.keys(flag);
  if (iss && codes.length) {
    const dayName = WEEKDAY[weekday(date)];
    iss.schedule.projects = iss.schedule.projects.map((p) => { const r = re.projects.filter((q) => q.code === p.code)[0]; return flag[p.code] && r && !r.error ? Object.assign({}, r, { t0: re.t0, keep: undefined, keepE: undefined }) : p; });
    iss.revised = { at: new Date(now).toISOString(), date, day: dayName, codes, why: flag };
    iss.revisions = (iss.revisions || []).concat([iss.revised]);
    iss.changesByDay = changesByDay(iss.schedule);
    writeIssue(iss, stdout);
    if (!stdout) { try { DEC.record('revision', re, inp, now, codes); } catch (e) { console.log('decision log: ' + e.message); } }
    c.reissue = { date, day: dayName, codes, why: flag };
  }
  if (!stdout) { try { DEC.score(snap, H, now); } catch (e) { console.log('decision log: ' + e.message); } }
  doc.check = c;
  write(doc, stdout);
  console.log('checked ' + date + ': ' + c.projects.map((p) => p.code + ' ' + p.action).join(' · ') + (codes.length ? ' — issue revised for ' + codes.join(', ') : ''));
}

async function main() {
  const mode = process.argv[2] || 'auto', stdout = process.argv.includes('--stdout');
  if (mode === 'issue') return issue(stdout);
  if (mode === 'day') return day(stdout);
  if (mode === 'check') return check(stdout);
  const p = pacific(Date.now()), doc = read(p.date);
  // A file with unplanned or stale projects (USACE outage) is rebuilt at each slot until the data are back.
  const redo = needsRebuild(doc);
  if (p.hour < 12) { if (!doc || redo) return isIssueDay(p.date) ? issue(stdout) : day(stdout); console.log('already written for ' + p.date); return; }
  if (!doc || redo) return (isIssueDay(p.date) ? issue(stdout) : day(stdout)).then(() => check(stdout));
  if (!doc.check) return check(stdout);
  console.log('issued and checked for ' + p.date);
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { pacific, pacificMidnight, ISSUE_DAYS, isIssueDay, nextIssue, issuedFrom, dayFromIssue, changesByDay, carry, fillGaps, needsRebuild, cwmsDown };
