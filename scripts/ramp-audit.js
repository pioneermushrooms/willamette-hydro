#!/usr/bin/env node
/*
 * Ramp-rate audit v2: times in the last year when a dam's release changed faster than the published ramp limits
 * (js/ramps.js ruleAt(code, t): the 2025 WFOP tables before 23 Feb 2026, the 2026 ones after; SEIS App. A).
 * FINDINGS TO CHECK, not determinations: the limits are for normal operation (flood-risk operations and emergencies
 * allow faster changes), and the data are provisional.
 *
 *   node scripts/ramp-audit.js [--codes HCR,DEX,…]   -> data/analysis/ramp-violations-2026.csv, stdout summary
 *
 * Inputs
 *   data/analysis/ramp-raw.json.gz (scripts/ramp-raw.js): every 15-min value of the release series the site plots
 *     (CWMS <code>.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV; USACE's outflow is the below-dam USGS gage reading) and the
 *     USGS flow (00060) and gage height (00065) at that gage, 2025-12-01 – 2026-12-01.
 *   data/alerts/year-fixture.json.gz: hourly dam inflow and pool, for the flood-risk labels only.
 * Method
 *   Both flow series go on a 15-min grid and through a 3-point median (one-sample spikes go). Rates are the change
 *   over any 60-min window (value at t minus value at t − 60 min), stepped every 15 min.
 *   cfs/hr and % limits   exceeded when |ΔQ| > limit × 1.10 + 10 cfs;
 *   ft/hr limits          the USGS gage height; exceeded when |ΔH| > limit + 0.02 ft AND the release itself moved the
 *                         same way by ≥ 5 % and ≥ 20 cfs in that hour (a tributary rise below the dam is not the dam's);
 *   daily caps            hourly means 24 h apart, low-flow regime: gage fall > cap + 0.05 ft (lesser of 1 ft or
 *                         50 %; DEX 0.5 ft), release fall > 55 %, up-caps where published; consecutive hours
 *                         merge into one event.
 *   Persistence: a change counts only if it holds. If the flow comes back to within 25 % of the change of where it
 *   started within 2 h (a dip and rebound, or a spike and fall-back), the step is excluded as 'rebound'.
 *   Verification: a step is 'verified' when the CWMS series and the USGS published flow (or gage height) both
 *   exceed. 'no USGS data' = USGS published nothing then (data withheld); 'not in USGS' = USGS shows a slower change.
 *   Day / night by sunrise / sunset (ramps.isDay); 1 Jan – 31 Mar the night rate all day (ramps.limit does both).
 *   Flood risk (labelled, kept apart): 'storm' = release and dam inflow both at or above the rule's high-flow threshold
 *   within the 24 h before; 'evacuation' = the pool more than 1 ft above the rule curve (Dexter: Lookout Point's).
 *   Events: consecutive exceeding steps of the same dam, test and direction; times in America/Los_Angeles.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const RA = require('../js/ramps.js');
const MIN = 60e3, STEP = 15 * MIN, HOUR = 3600e3, ROOT = path.join(__dirname, '..');
const W = 4;   // steps per hour
const CODES_ALL = ['HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'];
const GAGE = { HCR: '14145500', DEX: '14150000', FAL: '14151000', COT: '14153500', DOR: '14155500', CGR: '14159500', BLU: '14162200', FRN: '14169000' };
const STORE = { DEX: 'LOP' };   // the storage pool behind a re-regulating dam (flood-evacuation label)
const TOL = { frac: 1.10, cfsAbs: 10, ft: 0.02, dayFt: 0.05, dayFrac: 0.55, moveFrac: 0.05, moveCfs: 20, rebound: 0.25, reboundH: 2 };

// RFC 4180: quote a field holding a comma, quote or line break; double inner quotes
function csvField(v) { const t = v == null ? '' : String(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }
const fmtPT = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const pt = (t) => fmtPT.format(new Date(t)).replace(',', '');

// A raw series { t: [min since rawFrom], v } on the 15-min grid of n steps from `from` (nearest value within 7 min).
function grid(s, from, n, rawFrom) {
  const out = new Array(n).fill(null); if (!s) return out;
  const off = (from - rawFrom) / MIN;
  for (let j = 0; j < s.t.length; j++) {
    const m = s.t[j] - off, i = Math.round(m / 15);
    if (i < 0 || i >= n || Math.abs(m - i * 15) > 7) continue;
    if (out[i] == null || Math.abs(m - i * 15) < 1) out[i] = s.v[j];
  }
  return out;
}
// 3-point median; a lone value keeps itself, a gap stays a gap.
function median3(a) {
  return a.map((c, i) => {
    if (c == null) return null;
    const w = [a[i - 1], c, a[i + 1]].filter((x) => x != null);
    if (w.length < 3) return c;
    w.sort((x, y) => x - y); return w[1];
  });
}
// The change from k − W to k comes back: within reboundH h the series goes on to its extreme m (the bottom of a dip,
// the top of a spike) and then returns to within `rebound` of the excursion (a → m) of the starting level a.
function rebounds(X, k, dir) {
  const a = X[k - W], end = Math.min(X.length - 1, k + TOL.reboundH * W);
  let m = X[k];
  for (let j = k + 1; j <= end; j++) {
    const x = X[j]; if (x == null) continue;
    if (dir === 'down' ? x < m : x > m) { m = x; continue; }
    if (dir === 'down' ? x >= a - (a - m) * TOL.rebound : x <= a + (m - a) * TOL.rebound) return true;
  }
  return false;
}
// Hourly test at step k on one flow series (Q) and, for ft limits, the gage height (G).
function stepTest(code, Q, G, k, dir, t) {
  const q0 = Q[k - W], q1 = Q[k];
  if (q0 == null || q1 == null) return null;
  const L = RA.limit(code, q0, dir, t, null);
  if (!L || !L.band || L.unrestricted) return null;
  const unit = L.band[2], val = L.band[1], dq = q1 - q0;
  if (dir === 'up' ? dq <= 0 : dq >= 0) return { over: false };
  if (unit === 'ft') {
    if (!G || G[k] == null || G[k - W] == null) return { over: false, missing: true, unit, L };
    const dh = G[k] - G[k - W];
    if (dir === 'up' ? dh <= 0 : dh >= 0) return { over: false, unit, L };
    const moved = Math.abs(dq) >= Math.max(TOL.moveCfs, TOL.moveFrac * q0);
    const rate = Math.abs(dh), over = rate > val + TOL.ft && moved;
    return { over, rate, lim: val, unit, L, rebound: over && (rebounds(G, k, dir) || rebounds(Q, k, dir)), q0, q1 };
  }
  let lim = unit === 'frac' ? val * q0 : val;
  if (dir === 'down') lim = Math.min(lim, 0.5 * q0);
  const rate = Math.abs(dq), over = rate > lim * TOL.frac + TOL.cfsAbs;
  return { over, rate, lim, unit, L, rebound: over && rebounds(Q, k, dir), q0, q1 };
}
function hourMean(X, k) { let s = 0, m = 0; for (let j = k - W + 1; j <= k; j++) if (j >= 0 && X[j] != null) { s += X[j]; m++; } return m >= 2 ? s / m : null; }

/*
 * One dam. D = { from, n, Qc, Qu, Hu } (15-min grids, already median-filtered); flood(t) -> false | 'storm' | 'evacuation'.
 * Returns step hits { code, k, t, test, dir, unit, rate, rateU, lim, from, to, night, regime, rule, flood, status, series }.
 */
function audit(code, D, flood) {
  const hits = [], fl = flood || (() => false);
  // night = after sunset or 1 Jan – 31 Mar at any hour (as ramps.limit applies it; month in Pacific time)
  const label = (t) => (!RA.isDay(t) ? 'night' : +pt(t).slice(5, 7) <= 3 ? 'day (night rate, 1 Jan – 31 Mar)' : 'day');
  for (let k = W; k < D.n; k++) {
    const t = D.from + k * STEP, r = RA.ruleAt(code, t);
    if (!r || r.unrestricted) continue;
    ['up', 'down'].forEach((dir) => {
      const c = stepTest(code, D.Qc, D.Hu, k, dir, t);
      if (!c || !c.over) return;
      const u = stepTest(code, D.Qu, D.Hu, k, dir, t);
      let status;
      if (c.rebound) status = 'excluded: rebound within 2 h';
      else if (!u || (u.missing && c.unit !== 'ft')) status = 'unverified: no USGS data';
      else if (!u.over) status = 'unverified: not in USGS';
      else if (u.rebound) status = 'excluded: rebound within 2 h (USGS)';
      else status = 'verified';
      const unit = c.unit === 'ft' ? 'ft/hr' : 'cfs/hr', series = c.unit === 'ft' ? 'USGS ' + GAGE[code] + ' gage height; release CWMS + USGS flow' : 'CWMS ' + code + '.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV + USGS ' + GAGE[code] + ' flow';
      hits.push({ code, k, t, test: 'hourly', dir, unit, rate: c.rate, rateU: u && u.over != null && u.rate != null ? u.rate : null, lim: c.lim, from: c.q0, to: c.q1, night: label(t), regime: c.L.regime,
        rule: (r.cite || '') + (c.unit === 'frac' ? ' (' + Math.round(c.L.band[1] * 100) + ' %/hr)' : ''), flood: fl(t), status, series });
    });
    // daily caps: hourly means 24 h apart, once an hour, low-flow regime
    if (k % W !== 0 || k < 24 * W) continue;
    const low = r.low || {};
    const one = (Q) => ({ a: hourMean(Q, k - 24 * W), b: hourMean(Q, k) });
    const c = one(D.Qc), u = one(D.Qu), g = { a: hourMean(D.Hu, k - 24 * W), b: hourMean(D.Hu, k) };
    if (c.a == null || c.b == null || (r.high && c.a >= r.threshold)) continue;
    const holds = (Q, a, b) => { const later = hourMean(Q, Math.min(D.n - 1, k + TOL.reboundH * W)); return later == null || Math.abs(later - a) > Math.abs(b - a) * TOL.rebound; };
    const push = (dir, unit, rate, lim, okU, okHold) => hits.push({ code, k, t, test: 'daily', dir, unit, rate, rateU: null, lim, from: c.a, to: c.b, night: null, regime: 'low', rule: (r.cite || '') + ' daily', flood: fl(t),
      status: !okHold ? 'excluded: rebound within 2 h' : okU == null ? 'unverified: no USGS data' : okU ? 'verified' : 'unverified: not in USGS',
      series: unit === '%/24h' ? 'CWMS + USGS ' + GAGE[code] + ' flow, hourly means' : 'USGS ' + GAGE[code] + ' gage height, hourly means' });
    if (low.downDayFt != null && g.a != null && g.b != null && c.b < c.a) {
      const cap = code === 'DEX' ? Math.min(0.5, low.downDayFt) : low.downDayFt;
      if (g.a - g.b > cap + TOL.dayFt) push('down', 'ft/24h', g.a - g.b, cap, u.a != null && u.b != null ? u.b < u.a : null, holds(D.Hu, g.a, g.b));
    }
    if (low.downDayFrac != null && c.b < (1 - TOL.dayFrac) * c.a) push('down', '%/24h', (c.a - c.b) / c.a * 100, low.downDayFrac * 100, u.a != null && u.b != null ? u.b < (1 - TOL.dayFrac) * u.a : null, holds(D.Qc, c.a, c.b));
    if (low.upDayFt != null && g.a != null && g.b != null && c.b > c.a && g.b - g.a > low.upDayFt + TOL.dayFt) push('up', 'ft/24h', g.b - g.a, low.upDayFt, u.a != null && u.b != null ? u.b > u.a : null, holds(D.Hu, g.a, g.b));
  }
  return hits;
}

const RANK = (s) => (s === 'verified' ? 0 : s.indexOf('unverified') === 0 ? 1 : 2);
// Consecutive steps (15 min; daily caps: hourly) of the same dam / test / direction / unit -> one event, best status wins.
function events(hits) {
  const ev = [], open = {};
  hits.forEach((h) => {
    const key = h.code + h.test + h.dir + h.unit, last = open[key];
    if (last && h.t - last.end <= (h.test === 'daily' ? HOUR : STEP)) {
      last.end = h.t; last.steps++; last.to = h.to; last.flood = last.flood || h.flood;
      const better = RANK(h.status) < RANK(last.status) || (RANK(h.status) === RANK(last.status) && h.rate / h.lim > last.maxRate / last.lim);
      if (better) Object.assign(last, { maxRate: h.rate, rateU: h.rateU, lim: h.lim, worstT: h.t, night: h.night, rule: h.rule, status: h.status });
      return;
    }
    open[key] = { code: h.code, test: h.test, dir: h.dir, unit: h.unit, start: h.t, end: h.t, steps: 1, from: h.from, to: h.to, maxRate: h.rate, rateU: h.rateU, lim: h.lim, worstT: h.t, night: h.night, regime: h.regime, rule: h.rule, flood: h.flood, status: h.status, series: h.series };
    ev.push(open[key]);
  });
  return ev;
}
// Rule curve (daily) at t, linear between days; null outside.
function ruleAtT(rc, t) {
  for (let i = 1; i < rc.t.length; i++) if (rc.t[i] >= t) { const f = (t - rc.t[i - 1]) / (rc.t[i] - rc.t[i - 1]); return rc.v[i - 1] + f * (rc.v[i] - rc.v[i - 1]); }
  return null;
}
// Flood-risk label at time t from the hourly fixture (release / inflow / pool) and the rule curve.
function floodLabeler(code, P, SP, rc) {
  const n = P.out.length, lab = new Array(n).fill(false);
  for (let k = 0; k < n; k++) {
    const t = P.t0 + k * HOUR, r = RA.ruleAt(code, t); if (!r || !r.threshold) continue;
    for (let j = Math.max(0, k - 24); j <= k; j++) if (P.out[j] != null && P.in[j] != null && P.out[j] >= r.threshold && P.in[j] >= r.threshold) { lab[k] = 'storm'; break; }
    const E = SP ? SP.elev : P.elev;
    if (!lab[k] && rc && E && E[k] != null) { const rv = ruleAtT(rc, t); if (rv != null && E[k] > rv + 1) lab[k] = 'evacuation'; }
  }
  return (t) => { const k = Math.ceil((t - P.t0) / HOUR); return k >= 0 && k < n ? lab[k] : false; };
}

function main() {
  const argv = process.argv.slice(2), ci = argv.indexOf('--codes'), CODES = ci >= 0 ? argv[ci + 1].split(',') : CODES_ALL;
  const R = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'analysis', 'ramp-raw.json.gz'))));
  const fx = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'alerts', 'year-fixture.json.gz'))));
  const from = fx.from, n = Math.round((fx.to - fx.from) / STEP), all = [];
  CODES.forEach((c) => {
    const g = R.usgs[GAGE[c]] || {};
    const D = { from, n, Qc: median3(grid(R.cwms[c], from, n, R.from)), Qu: median3(grid(g.q, from, n, R.from)), Hu: median3(grid(g.h, from, n, R.from)) };
    const sc = STORE[c] || c;
    let rc = null; try { rc = require('../js/ref.js').ruleWindow(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ref', 'rule', sc + '.json'), 'utf8')).data, from - 864e5, fx.to + 864e5); } catch (e) { rc = null; }
    all.push(...events(audit(c, D, floodLabeler(c, fx.projects[c], fx.projects[sc], rc))));
  });
  const r1 = (v, d) => (v == null ? '' : (Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).toString());
  const dec = (e) => (e.unit.indexOf('ft') === 0 ? 2 : 0);
  const head = 'dam,status,test,direction,start_pt,end_pt,from_cfs,to_cfs,worst_pt,worst_rate,usgs_rate,limit,unit,ratio,day_night,regime,flood_risk,rule,series';
  const rows = all.map((e) => [e.code, e.status, e.test, e.dir, pt(e.start - (e.test === 'hourly' ? HOUR : 0)), pt(e.end), Math.round(e.from), Math.round(e.to), pt(e.worstT), r1(e.maxRate, dec(e)), r1(e.rateU, dec(e)), r1(e.lim, dec(e)), e.unit,
    r1(e.maxRate / e.lim, 2), e.night || '', e.regime, e.flood || 'no', e.rule, e.series].map(csvField).join(','));
  const dir = path.join(ROOT, 'data', 'analysis'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ramp-violations-2026.csv'), head + '\n' + rows.join('\n') + '\n');
  const S = {};
  all.forEach((e) => { const s = S[e.code] = S[e.code] || {}; const k = e.status.split(':')[0] + (e.flood && e.status === 'verified' ? '/flood' : '') + '/' + e.test; s[k] = (s[k] || 0) + 1; });
  Object.keys(S).forEach((c) => console.log(c, JSON.stringify(S[c])));
  return all;
}

if (require.main === module) main();
module.exports = { csvField, grid, median3, rebounds, stepTest, audit, events, ruleAtT, floodLabeler, pt, TOL, W };
