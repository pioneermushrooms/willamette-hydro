#!/usr/bin/env node
/*
 * Outcome scorecard of the schedule engine against USACE's actual operation, from the backtest
 * (scripts/schedule-backtest.js replay, outcomes) -> data/schedule/scorecard-asissued.json.
 *
 *   node scripts/schedule-scorecard.js run  --variant gefs|perf --years 2015-2026 --out FILE   one variant, per-year results
 *   node scripts/schedule-scorecard.js merge FILE...                                           -> data/schedule/scorecard-asissued.json
 *
 * Variants: gefs = forecasts as issued (our inflow model on that day's 00Z GEFS rain; no control-point river forecast, so
 * the flood caps stay off, as live without a fresh NWS forecast); perf = hindsight (the inflow that came and the
 * uncontrolled flow that came at the control points; flood caps on) — an upper bound, not achievable.
 * USACE = the recorded operation on the same days, scored the same way.
 * A run takes ~30 min per variant for 12 years; split the years over processes and merge.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const BT = require('./schedule-backtest.js');
const FX = require('./schedule-fixture.js');
const SC = require('./scorecards.js');
const EN = require('../js/schedule-engine.js');
const OP = require('../js/operability.js');
const zlib = require('zlib');

const DAY = 864e5, HOUR = 36e5;
const OUT = path.join(__dirname, '..', 'data', 'schedule', 'scorecard-asissued.json');
const BASE = { cadence: { days: [1, 4] }, routed: true, mainstemPriority: 'standard', protectMode: 'strict' };
const VARIANTS = { gefs: { fcHist: 'gefs' }, perf: { perfectInflow: true }, gefsop: { fcHist: 'gefs', operable: true }, perfop: { perfectInflow: true, operable: true },
  // simulated forecast (trend model, js/trendfc.js) at the 7 dams with a validated horizon, persistence elsewhere; and the no-forecast run
  trendop: { fcHist: 'trend', operable: true }, persop: { operable: true },
  // blend: the trend line for its first 12–24 h, then the GEFS-rain inflow model (days 2–7); GEFS model alone at FAL / DET / GPR
  blendop: { fcHist: 'trendgefs', operable: true } };
const STORMS = [
  { id: 'dec2015', name: 'December 2015', year: 2015, from: '2015-12-01', to: '2015-12-31' },
  { id: 'feb-apr2019', name: 'February–April 2019', year: 2019, from: '2019-02-01', to: '2019-04-30' },
  { id: 'jan2021', name: 'January 2021', year: 2021, from: '2021-01-01', to: '2021-02-10' },
  { id: 'nov2024', name: 'November 2024', year: 2024, from: '2024-11-01', to: '2024-12-15' },
  { id: 'dec2025', name: 'December 2025', year: 2025, from: '2025-12-01', to: '2025-12-31' }
];
const POINTS = ['jasper', 'goshen', 'vida', 'harrisburg', 'albany', 'mehama', 'jefferson', 'salem'];
const DAMS = ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'GPR', 'FOS', 'DET', 'BCL'];
const NARR = ['LOP', 'GPR', 'DET', 'FOS', 'CGR'];   // dams in the storm day-by-day tables

function runYears(variant, y0, y1) {
  const res = {};
  for (let y = y0; y <= y1; y++) {
    const fx = FX.load(path.join(__dirname, '..', 'data', 'scorecards', 'inputs', y + '.json.gz')), inp = BT.fromDoc(fx);
    const a = SC.yearStart(y), end = Math.min((fx.packed.end || fx.today) - 8 * DAY, SC.yearStart(y + 1) - DAY);
    const t0 = Date.now();
    const r = BT.replay(inp, Object.assign({ windows: [[a, end]], trace: true, keepHourly: true }, BASE, VARIANTS[variant]));
    // Operability of the releases followed (js/operability.js), per dam.
    const ops = {}; Object.keys(r.hourlyOut || {}).forEach((c) => { const h = r.hourlyOut[c]; ops[c] = OP.score(c, h.t, h.q, { raw: true }); });
    const storms = STORMS.filter((s) => s.year === y), trace = {};
    storms.forEach((s) => {
      const A = Date.parse(s.from + 'T08:00:00Z'), B = Date.parse(s.to + 'T08:00:00Z') + DAY;
      trace[s.id] = {};
      NARR.forEach((c) => { trace[s.id][c] = (r.trace[c] || []).filter((x) => x.t0 >= A && x.t0 < B).map((x) => ({ d: new Date(x.t0 + 12 * HOUR - 8 * HOUR).toISOString().slice(0, 10), sp: rnd(x.pool, 1), ap: rnd(x.actPool, 1), sq: rnd(x.q, 0), aq: rnd(x.actQ, 0) })); });
    });
    res[y] = {
      from: new Date(a).toISOString().slice(0, 10), to: new Date(end).toISOString().slice(0, 10),
      outcomes: r.outcomes, basin: r.basin, reissues: r.reissues, inflowSkill: r.inflowSkill, operability: ops,
      projects: r.projects.map((p) => ({ code: p.code, days: p.days, minMet: p.minMet, actMinMet: p.actMinMet, may15: p.may15, simTargetErr: p.simTargetErr, actTargetErr: p.actTargetErr,
        changes6PerDay: p.changes6PerDay, actChanges6PerDay: p.actChanges6PerDay, eventsPerDay: p.eventsPerDay, releaseMAE: p.releaseMAE })),
      trace
    };
    console.log(variant + ' ' + y + ' done in ' + Math.round((Date.now() - t0) / 1000) + ' s');
  }
  return res;
}
function rnd(v, d) { if (v == null || !isFinite(v)) return null; const f = Math.pow(10, d); return Math.round(v * f) / f; }

// ---- Merge ----------------------------------------------------------------------------------------------------
function merge(parts) {
  const V = { gefs: {}, perf: {} };
  parts.forEach((p) => { Object.assign(V[p.variant], p.years); });
  const years = Object.keys(V.gefs).map(Number).sort((a, b) => a - b);
  const windows = { 'WY2015-2026': years, 'NWM-era 2019-2026': years.filter((y) => y >= 2019) };
  const doc = {
    generated: new Date().toISOString(),
    engine: 'js/schedule-engine.js as on main (non-flood parts; flood caps only with a fresh NWS control-point forecast)',
    columns: { usace: 'USACE actual operation (recorded pools / releases)', gefs: 'engine, forecasts as issued (GEFS-driven inflow, no river forecast)', hindsight: 'engine with the inflow and river flows that came (upper bound, not achievable)' },
    windows: {}, storms: {}, perYear: {}, method: METHOD
  };
  Object.keys(windows).forEach((wk) => { doc.windows[wk] = summarize(V, windows[wk]); });
  STORMS.forEach((s) => { if (V.gefs[s.year]) doc.storms[s.id] = storm(V, s); });
  years.forEach((y) => {
    const g = V.gefs[y], h = V.perf[y];
    const row = { from: g.from, to: g.to, points: {} };
    POINTS.forEach((k) => { const a = g.outcomes.points[k], b = h && h.outcomes.points[k]; if (!a) return; row.points[k] = { actionDays: [a.actDays, a.simDays, b ? b.simDays : null], minorDays: [a.actMinor, a.simMinor, b ? b.simMinor : null], peakCfs: [a.actPeak, a.simPeak, b ? b.simPeak : null] }; });
    row.totals = ['actDays', 'simDays'].map((f) => POINTS.reduce((s, k) => s + (g.outcomes.points[k] ? g.outcomes.points[k][f] : 0), 0)).concat([h ? POINTS.reduce((s, k) => s + (h.outcomes.points[k] ? h.outcomes.points[k].simDays : 0), 0) : null]);
    doc.perYear[y] = row;
  });
  return doc;
}
const W = (rows, key, wkey) => { let num = 0, den = 0; rows.forEach((r) => { if (r && r[key] != null && r[wkey]) { num += r[key] * r[wkey]; den += r[wkey]; } }); return den ? num / den : null; };
function summarize(V, ys) {
  const out = { years: ys[0] + '–' + ys[ys.length - 1], points: {}, dams: {}, basin: {} };
  POINTS.forEach((k) => {
    const s = (v, f) => ys.reduce((a, y) => a + ((V[v][y] && V[v][y].outcomes.points[k]) ? V[v][y].outcomes.points[k][f] : 0), 0);
    const m = (v, f) => ys.reduce((a, y) => Math.max(a, (V[v][y] && V[v][y].outcomes.points[k]) ? V[v][y].outcomes.points[k][f] : 0), 0);
    const any = V.gefs[ys[0]] && V.gefs[ys[0]].outcomes.points[k];
    if (!any) return;
    const o = V.gefs[ys[0]].outcomes.points[k];
    out.points[k] = { actionCfs: o.action, minorCfs: o.minor, days: s('gefs', 'n'),
      actionDays: { usace: s('gefs', 'actDays'), gefs: s('gefs', 'simDays'), hindsight: s('perf', 'simDays') },
      minorDays: { usace: s('gefs', 'actMinor'), gefs: s('gefs', 'simMinor'), hindsight: s('perf', 'simMinor') },
      peakCfs: { usace: m('gefs', 'actPeak'), gefs: Math.round(m('gefs', 'simPeak')), hindsight: Math.round(m('perf', 'simPeak')) } };
  });
  DAMS.forEach((c) => {
    const P = (v) => ys.map((y) => V[v][y] && V[v][y].projects.filter((p) => p.code === c)[0]).filter(Boolean);
    const O = (v) => ys.map((y) => V[v][y] && V[v][y].outcomes.pools[c]).filter(Boolean);
    const sum = (arr, f) => arr.reduce((a, x) => a + (x[f] || 0), 0), mx = (arr, f) => arr.reduce((a, x) => Math.max(a, x[f] || 0), 0);
    const may = (arr, act) => { const m = arr.filter((p) => p.may15 && p.may15.act != null && p.may15.rule != null); return m.length ? rnd(m.reduce((a, p) => a + Math.max(0, p.may15.rule - (act ? p.may15.act : p.may15.sim)), 0) / m.length, 1) : null; };
    const g = P('gefs'), h = P('perf'), og = O('gefs'), oh = O('perf');
    const d = {
      minimumMet: { usace: rnd(W(g, 'actMinMet', 'days'), 3), gefs: rnd(W(g, 'minMet', 'days'), 3), hindsight: rnd(W(h, 'minMet', 'days'), 3) },
      may15BelowRuleFt: { usace: may(g, true), gefs: may(g, false), hindsight: may(h, false), years: g.filter((p) => p.may15 && p.may15.act != null).length },
      summerShortfallFt: { usace: og.length && sum(og, 'sumN') ? rnd(sum(og, 'sumAct') / sum(og, 'sumN'), 1) : null, gefs: og.length && sum(og, 'sumN') ? rnd(sum(og, 'sumSim') / sum(og, 'sumN'), 1) : null, hindsight: oh.length && sum(oh, 'sumN') ? rnd(sum(oh, 'sumSim') / sum(oh, 'sumN'), 1) : null },
      overFullPool: { daysOver1ft: { usace: sum(og, 'actFull'), gefs: sum(og, 'simFull'), hindsight: sum(oh, 'simFull') }, maxFt: { usace: rnd(mx(og, 'actOver'), 1), gefs: rnd(mx(og, 'simOver'), 1), hindsight: rnd(mx(oh, 'simOver'), 1) } },
      releaseChangesPerDay6h: { usace: rnd(W(g, 'actChanges6PerDay', 'days'), 2), gefs: rnd(W(g, 'changes6PerDay', 'days'), 2), hindsight: rnd(W(h, 'changes6PerDay', 'days'), 2) },
      revisionDays: { gefs: ys.reduce((a, y) => a + ((V.gefs[y] && V.gefs[y].reissues && V.gefs[y].reissues.projects[c]) || 0), 0), hindsight: ys.reduce((a, y) => a + ((V.perf[y] && V.perf[y].reissues && V.perf[y].reissues.projects[c]) || 0), 0) }
    };
    const ddN = sum(og, 'ddN');
    if (ddN) d.deepDrawdownDaysHeld = { eligible: ddN, usace: sum(og, 'ddAct'), gefs: sum(og, 'ddSim'), hindsight: sum(oh, 'ddSim') };
    if (c === 'DEX' || c === 'BCL') d.powerPoolDeviationFt = { usace: rnd(W(g, 'actTargetErr', 'days'), 2), gefs: rnd(W(g, 'simTargetErr', 'days'), 2), hindsight: rnd(W(h, 'simTargetErr', 'days'), 2) };
    out.dams[c] = d;
  });
  ['salem', 'albany'].forEach((k) => {
    const rows = (v) => ys.map((y) => V[v][y] && V[v][y].basin[k]).filter(Boolean);
    out.basin[k + 'MinimumMet'] = { usace: rnd(W(rows('gefs'), 'actual', 'days'), 3), gefs: rnd(W(rows('gefs'), 'suggested', 'days'), 3), hindsight: rnd(W(rows('perf'), 'suggested', 'days'), 3) };
  });
  out.revisionDays = { gefs: ys.reduce((a, y) => a + ((V.gefs[y] && V.gefs[y].reissues && V.gefs[y].reissues.days) || 0), 0), hindsight: ys.reduce((a, y) => a + ((V.perf[y] && V.perf[y].reissues && V.perf[y].reissues.days) || 0), 0), issues: ys.reduce((a, y) => a + ((V.gefs[y] && V.gefs[y].reissues && V.gefs[y].reissues.issues) || 0), 0) };
  out.totals = { actionDays: { usace: sum2(out.points, 'actionDays', 'usace'), gefs: sum2(out.points, 'actionDays', 'gefs'), hindsight: sum2(out.points, 'actionDays', 'hindsight') }, minorDays: { usace: sum2(out.points, 'minorDays', 'usace'), gefs: sum2(out.points, 'minorDays', 'gefs'), hindsight: sum2(out.points, 'minorDays', 'hindsight') } };
  return out;
}
function sum2(points, f, k) { return Object.keys(points).reduce((a, p) => a + points[p][f][k], 0); }
function storm(V, s) {
  const inRange = (d) => d >= s.from && d <= s.to, o = { name: s.name, from: s.from, to: s.to, points: {}, daily: {}, dams: {} };
  POINTS.forEach((k) => {
    const g = V.gefs[s.year].outcomes.points[k], h = V.perf[s.year] && V.perf[s.year].outcomes.points[k];
    if (!g || !g.daily) return;
    const gd = g.daily.filter((r) => inRange(r[0])), hd = h && h.daily ? h.daily.filter((r) => inRange(r[0])) : [];
    const cnt = (arr, i, thr) => arr.filter((r) => thr != null && r[i] >= thr).length, pk = (arr, i) => arr.reduce((a, r) => Math.max(a, r[i]), 0);
    o.points[k] = { actionDays: { usace: cnt(gd, 1, g.action), gefs: cnt(gd, 2, g.action), hindsight: cnt(hd, 2, g.action) }, minorDays: { usace: cnt(gd, 1, g.minor), gefs: cnt(gd, 2, g.minor), hindsight: cnt(hd, 2, g.minor) },
      peakCfs: { usace: pk(gd, 1), gefs: pk(gd, 2), hindsight: pk(hd, 2) } };
    // Daily max flow (cfs) where any column is above half the action flow: [date, usace, gefs, hindsight].
    o.daily[k] = gd.filter((r, i) => Math.max(r[1], r[2], hd[i] ? hd[i][2] : 0) >= 0.5 * g.action).map((r) => { const hr = hd.filter((x) => x[0] === r[0])[0]; return [r[0], r[1], r[2], hr ? hr[2] : null]; });
  });
  NARR.forEach((c) => {
    const g = (V.gefs[s.year].trace[s.id] || {})[c] || [], h = V.perf[s.year] ? ((V.perf[s.year].trace[s.id] || {})[c] || []) : [];
    // Per day: [date, pool USACE, pool engine, pool hindsight, release USACE, release engine, release hindsight] (ft, cfs daily mean).
    o.dams[c] = g.map((x) => { const y = h.filter((z) => z.d === x.d)[0]; return [x.d, x.ap, x.sp, y ? y.sp : null, x.aq, x.sq, y ? y.sq : null]; });
  });
  return o;
}

const METHOD = {
  replay: 'Each day of the year from 00:00 Pacific the engine plans the next 7 days for the 13 projects (scripts/schedule-backtest.js replay): schedules issued Mondays and Thursdays and followed hour by hour between, revised by the re-issue rule (EN.reissueCheck) on other days; basin-wide supply on (routed, standard priority, Lookout Point protected May–Sep). The pools are simulated: each day the engine\'s releases are applied to the inflow that actually came, so the engine\'s pools drift from USACE\'s, and each project is scored on its own simulated pool.',
  engineSees: 'gefs: the pools / releases of the simulation at 00:00, the recorded inflow and releases up to then, the published targets and rule curves, and the 00Z GEFS control-run basin rain issued that day (past 10 days from earlier issues) through our inflow model (js/poolfc.js); no NWRFC inflow forecast (no history exists) and no river forecast at the control points, so the flood caps are off (as live without a fresh NWS forecast). hindsight: the inflow and the uncontrolled river flow that actually came.',
  controlPoints: 'NWS action / minor-flood flows from NWPS. A day counts when its daily maximum is at or above the threshold. USACE: the USGS daily maximum. Engine: that daily maximum plus the largest hourly change the engine\'s releases make at the point that day (engine − USACE release of each dam above it, moved by its travel time; no attenuation). data/schedule/control-points.json.gz.',
  dams: 'Minimum met: days whose engine (or USACE) daily mean release is at or above the BiOp minimum (js/minflows.js, 2024 BiOp tables applied to all years). Deep drawdown: days with a published target in force more than 5 ft under the rule curve, Oct–Jan, held = pool within 2 ft above it. 15 May: ft below the rule curve, mean over years. Summer shortfall: mean ft below the rule curve, Jun–Sep. Over full pool: days more than 1 ft above top of conservation, and the largest excess. Power pool (DEX, BCL): mean ft outside the power pool. Release changes: 6-h steps whose mean differs from the previous by ≥ max(50 cfs, 5 %) (USACE\'s record is 6-hourly). Revision days: days the issued schedule was revised between issues (engine only).',
  basin: 'Salem / Albany: days the daily mean is at or above the mainstem minimum of the year\'s water-supply tier; engine = USACE flow + (engine − USACE releases above it), same day.',
  caveats: [
    'Simulated pools: after a few days the engine runs a different pool than USACE did; its scores are for its own trajectory, not a re-run of USACE\'s days.',
    'Control-point flows are estimated, not routed: USACE\'s observed daily maximum plus the engine\'s release difference, travel time only (no attenuation), so engine peaks are approximate (likely high where releases differ for a few hours).',
    'The release record is 6-hourly; pools are 6-hourly too. Hourly behaviour within a day is not scored.',
    'gefs inflow is our model on GEFS rain only; USACE had NWRFC inflow and river forecasts (no public history), so the flood comparison favours USACE. hindsight is an upper bound no forecast can reach.',
    'Targets and minimums are today\'s published ones applied to all 12 years (USACE operated to the rules of each year: the 2008 BiOp, the injunction from 2021, etc.).',
    'USACE operations include constraints the engine does not know (maintenance, dam-safety work, spill tests, temperature operations beyond the WFOP rules modelled).'
  ]
};

// ---- Operability report: engine (plain / operable mode) vs USACE's hourly record, and outcomes with the constraints ----
// USACE hourly releases at the gauges below the dams (data/routing/hourly.json.gz, Oct 2022 →): the dams whose release
// reaches the river there. Lookout Point, Detroit and Green Peter peak for power into Dexter, Big Cliff and Foster.
const OUTLET = { DEX: '14150000', FAL: '14151000', COT: '14153500', DOR: '14155500', CGR: '14159500', BLU: '14162200', BCL: '14181500', FOS: '14187200' };
function usaceHourly(y0, y1) {
  let R; try { R = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'routing', 'hourly.json.gz')))); } catch (e) { return null; }
  const out = {};
  Object.keys(OUTLET).forEach((c) => {
    const s = R.sites[OUTLET[c]]; if (!s) return;
    const list = [];
    for (let y = y0; y <= y1; y++) {
      const a = SC.yearStart(y), b = SC.yearStart(y + 1), t = [], q = [];
      for (let k = 0; k < R.hours; k++) { const tt = R.from + k * HOUR; if (tt >= a && tt < b) { t.push(tt); q.push(s.q[k]); } }
      if (t.length > 24 * 30) list.push(OP.score(c, t, q, { measured: true }));
    }
    out[c] = OP.combine(list);
  });
  return out;
}
function operability(parts) {
  const V = {}; parts.forEach((p) => { V[p.variant] = Object.assign(V[p.variant] || {}, p.years); });
  const years = Object.keys(V.gefs || V.gefsop).map(Number).sort((a, b) => a - b), recent = years.filter((y) => y >= 2023);
  const opOf = (v, ys, c) => V[v] ? OP.combine(ys.map((y) => V[v][y] && V[v][y].operability && V[v][y].operability[c]).filter(Boolean)) : null;
  const R = (x) => { if (!x) return null; const o = {}; Object.keys(x).forEach((k) => { o[k] = typeof x[k] === 'number' ? Math.round(x[k] * 1000) / 1000 : x[k]; }); return o; };
  const usace = usaceHourly(2023, 2026);
  const doc = { generated: new Date().toISOString(), constants: { decisionHoursPacific: OP.DECIDE_H, practicalHours: OP.PRACTICAL_H, minHoldH: OP.MIN_HOLD_H, noReversalH: OP.REVERSAL_H, steps: 'q < 1,000 cfs: 50; < 5,000: 100; else 250', capacityCfs: OP.CAPACITY },
    operability: { note: 'Per dam: release changes per day, reversals (flip-flops) per 30 days, share of changes starting outside 06–20, share of holds shorter than ' + OP.MIN_HOLD_H + ' h, share of ramping hours above 1.1 × the published hourly limit + 10 cfs, share of held levels off the step grid (plans only), hours above capacity. USACE: hourly gaged release below the dam, 2023–2026 (3-h running median removes gage noise). Engine: the hourly releases the backtest followed.',
      '2023-2026': {}, '2015-2026': {} }, outcomes: {} };
  DAMS.forEach((c) => {
    doc.operability['2023-2026'][c] = { usace: usace && usace[c] ? R(usace[c]) : null, engine: R(opOf('gefs', recent, c)), engineOperable: R(opOf('gefsop', recent, c)) };
    doc.operability['2015-2026'][c] = { engine: R(opOf('gefs', years, c)), engineOperable: R(opOf('gefsop', years, c)) };
  });
  // Outcomes with and without the constraints (as-issued GEFS): the same summary as the scorecard, engine columns only.
  [['WY2015-2026', years], ['NWM-era 2019-2026', years.filter((y) => y >= 2019)]].forEach(([wk, ys]) => {
    // summarize() reads its third column from .perf: here the operable run; the key is renamed 'operable'.
    doc.outcomes[wk] = renameKey(summarize({ gefs: V.gefs, perf: V.gefsop }, ys), 'hindsight', 'operable');
  });
  doc.outcomes.columns = { usace: 'USACE actual', gefs: 'engine, forecasts as issued, no operability constraints', operable: 'engine, forecasts as issued, operable mode (constraints enforced)' };
  return doc;
}

function renameKey(o, a, b) { if (Array.isArray(o)) return o.map((x) => renameKey(x, a, b)); if (!o || typeof o !== 'object') return o; const r = {}; Object.keys(o).forEach((k) => { r[k === a ? b : k] = renameKey(o[k], a, b); }); return r; }

function main() {
  const a = process.argv.slice(2);
  if (a[0] === 'run') {
    const v = a[a.indexOf('--variant') + 1], yr = a[a.indexOf('--years') + 1].split('-').map(Number), out = a[a.indexOf('--out') + 1];
    fs.writeFileSync(out, JSON.stringify({ variant: v, years: runYears(v, yr[0], yr[1] || yr[0]) }));
  } else if (a[0] === 'merge') {
    const doc = merge(a.slice(1).map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))));
    fs.writeFileSync(OUT, JSON.stringify(doc, null, 1));
    console.log('wrote ' + OUT);
  } else if (a[0] === 'operability') {
    const doc = operability(a.slice(1).map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))));
    const f = path.join(__dirname, '..', 'data', 'schedule', 'operability.json');
    fs.writeFileSync(f, JSON.stringify(doc, null, 1));
    console.log('wrote ' + f);
  } else console.log('usage: run --variant gefs|perf|gefsop|perfop --years 2015-2026 --out FILE | merge FILE... | operability FILE...');
}
if (require.main === module) main();
module.exports = { STORMS, merge, summarize };
