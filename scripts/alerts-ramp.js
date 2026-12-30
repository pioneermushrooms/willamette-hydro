#!/usr/bin/env node
/*
 * Ramp-limit alert (`ramp`, on by default at HCR DEX FAL COT DOR CGR BLU FRN), run by scripts/alerts.js:
 * a dam's release changed faster than the published ramp limit (js/ramps.js ruleAt(code, t): WFOP / SEIS tables,
 * day / night, the night rate all day 1 Jan – 31 Mar, the 24-h caps). Method as the ramp audit v2:
 *   - the USACE 15-min release (CWMS, the series the site plots) on a 15-min grid, 3-point median (one-sample spikes go);
 *   - the change over any 60-min window vs the limit: cfs/hr and %/hr limits on the release (× 1.10 + 10 cfs);
 *     ft/hr limits on the USGS gage height below the dam (+ 0.02 ft) with the release moving the same way (≥ 5 %, ≥ 20 cfs);
 *     24-h caps on hourly means 24 h apart (gage fall > cap + 0.05 ft, release fall > 55 %, published up-caps);
 *   - confirmed: the USGS gage below the dam (flow or gage height) shows the same exceedance; and sustained: the change
 *     did not come back within 2 h (so an alert arrives 2 h after the ramp, once that is known);
 *   - not during flood-risk operations: release and inflow at or above the rule's high-flow threshold in the last 24 h
 *     (storm), or the pool more than 1 ft above its rule curve (evacuation; Dexter: Lookout Point's pool and curve).
 * Once per event (state ramp:CODE: the end of the last event seen, per test and direction; the first run at a dam only
 * records what it sees). Held while USACE data is
 * stale (last release reading > 45 min old) or the CWMS feed is down (scripts/alerts.js).
 * Backtest: scripts/alerts-ramp-backtest.js -> data/alerts/ramp-backtest.json.
 */
'use strict';
const RA = require('../js/ramps.js');
const F = require('./ntfy-format.js');

const MIN = 60e3, STEP = 15 * MIN, HOUR = 3600e3, W = 4;   // grid steps per hour
const DAMS = ['HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'];
const STORE = { DEX: 'LOP' };   // the storage pool behind a re-regulating dam (evacuation label)
const TOL = { frac: 1.10, cfsAbs: 10, ft: 0.02, dayFt: 0.05, dayFrac: 0.55, moveFrac: 0.05, moveCfs: 20, rebound: 0.25, reboundH: 2 };
const SPAN_H = 28;      // hours of release fetched: 24-h caps + the 60-min window + the 2-h confirmation
const STALE_MIN = 45;   // newest release reading older than this: no ramp alerts
const FRESH_H = 6;      // only events that ended within this many hours (no old news after an outage or on first run)

// { t: [ms], v } on the 15-min grid from `from` (nearest reading within 7 min). Pure.
function grid(s, from, n) {
  const out = new Array(n).fill(null);
  if (!s || !s.t) return out;
  for (let j = 0; j < s.t.length; j++) {
    const v = s.v[j]; if (v == null || !isFinite(v)) continue;
    const m = (s.t[j] - from) / MIN, i = Math.round(m / 15);
    if (i < 0 || i >= n || Math.abs(m - i * 15) > 7) continue;
    if (out[i] == null || Math.abs(m - i * 15) < 1) out[i] = v;
  }
  return out;
}
// 3-point median; a lone value keeps itself, a gap stays a gap. Pure.
function median3(a) {
  return a.map((c, i) => {
    if (c == null) return null;
    const w = [a[i - 1], c, a[i + 1]].filter((x) => x != null);
    if (w.length < 3) return c;
    w.sort((x, y) => x - y); return w[1];
  });
}
// The change from k − W to k comes back within reboundH h: the series goes on to its extreme m and then returns to
// within `rebound` of the excursion (a → m) of the starting level a. Pure.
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
// Hourly test at step k on one flow series Q (and, for ft limits, the gage height G). Pure.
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
// After sunset, or 1 Jan – 31 Mar at any hour (the night rate applies all day then). Pure.
function dayNight(t) { return !RA.isDay(t) ? 'night' : +F.pac(t, { month: 'numeric' }) <= 3 ? 'day (night rate)' : 'day'; }

/*
 * Exceedances at steps kFrom..kTo of one dam. D = { from, n, Qc (USACE release), Qu (USGS flow), Hu (USGS gage height) }:
 * 15-min grids, median-filtered. flood(t) -> false | 'storm' | 'evacuation'. Steps whose 2-h confirmation window runs
 * past the data are left out (judged on a later run). Returns hits { code, k, t, test, dir, unit, rate, lim, from, to,
 * night, rule, flood, status }; status 'verified' | 'unverified: no USGS data' | 'unverified: not in USGS' |
 * 'excluded: rebound within 2 h'. Pure.
 */
function scan(code, D, flood, kFrom, kTo) {
  const hits = [], fl = flood || (() => false), last = Math.min(kTo == null ? D.n - 1 : kTo, D.n - 1 - TOL.reboundH * W);
  for (let k = Math.max(W, kFrom || 0); k <= last; k++) {
    const t = D.from + k * STEP, r = RA.ruleAt(code, t);
    if (!r || r.unrestricted) continue;
    ['up', 'down'].forEach((dir) => {
      const c = stepTest(code, D.Qc, D.Hu, k, dir, t);
      if (!c || !c.over) return;
      const u = stepTest(code, D.Qu, D.Hu, k, dir, t);
      const status = c.rebound ? 'excluded: rebound within 2 h' : !u || (u.missing && c.unit !== 'ft') ? 'unverified: no USGS data' : !u.over ? 'unverified: not in USGS' : u.rebound ? 'excluded: rebound within 2 h' : 'verified';
      hits.push({ code, k, t, test: 'hourly', dir, unit: c.unit === 'ft' ? 'ft/hr' : c.unit === 'frac' ? 'cfs/hr (%)' : 'cfs/hr', rate: c.rate, lim: c.lim, from: c.q0, to: c.q1, night: dayNight(t), rule: r.cite || '', flood: fl(t), status });
    });
    if (k % W !== 0 || k < 24 * W) continue;
    const low = r.low || {}, ca = hourMean(D.Qc, k - 24 * W), cb = hourMean(D.Qc, k), ua = hourMean(D.Qu, k - 24 * W), ub = hourMean(D.Qu, k), ga = hourMean(D.Hu, k - 24 * W), gb = hourMean(D.Hu, k);
    if (ca == null || cb == null || (r.high && ca >= r.threshold)) continue;
    const holds = (X, a, b) => { const later = hourMean(X, Math.min(D.n - 1, k + TOL.reboundH * W)); return later == null || Math.abs(later - a) > Math.abs(b - a) * TOL.rebound; };
    const push = (dir, unit, rate, lim, okU, okHold) => hits.push({ code, k, t, test: 'daily', dir, unit, rate, lim, from: ca, to: cb, night: null, rule: (r.cite || '') + ' (24 h)', flood: fl(t),
      status: !okHold ? 'excluded: rebound within 2 h' : okU == null ? 'unverified: no USGS data' : okU ? 'verified' : 'unverified: not in USGS' });
    if (low.downDayFt != null && ga != null && gb != null && cb < ca) {
      const cap = code === 'DEX' ? Math.min(0.5, low.downDayFt) : low.downDayFt;
      if (ga - gb > cap + TOL.dayFt) push('down', 'ft/24h', ga - gb, cap, ua != null && ub != null ? ub < ua : null, holds(D.Hu, ga, gb));
    }
    if (low.downDayFrac != null && cb < (1 - TOL.dayFrac) * ca) push('down', '%/24h', (ca - cb) / ca * 100, low.downDayFrac * 100, ua != null && ub != null ? ub < (1 - TOL.dayFrac) * ua : null, holds(D.Qc, ca, cb));
    if (low.upDayFt != null && ga != null && gb != null && cb > ca && gb - ga > low.upDayFt + TOL.dayFt) push('up', 'ft/24h', gb - ga, low.upDayFt, ua != null && ub != null ? ub > ua : null, holds(D.Hu, ga, gb));
  }
  return hits;
}

// Hits -> events: consecutive steps (15 min; 24-h caps: hourly) of the same dam / test / direction / unit. An event is
// alertable when one of its steps is verified outside a flood-risk period; its worst such step is reported. Pure.
function events(hits) {
  const ev = [], open = {};
  hits.forEach((h) => {
    const key = h.code + '|' + h.test + '|' + h.dir + '|' + h.unit, gap = h.test === 'daily' ? HOUR : STEP, e = open[key];
    const ok = h.status === 'verified' && !h.flood;
    if (e && h.t - e.end <= gap) {
      e.end = h.t; e.steps++;
      if (ok && (!e.worst || h.rate / h.lim > e.worst.rate / e.worst.lim)) e.worst = h;
      if (h.flood) e.flood = e.flood || h.flood;
      return;
    }
    open[key] = { key, code: h.code, test: h.test, dir: h.dir, unit: h.unit, start: h.t, end: h.t, steps: 1, worst: ok ? h : null, first: h, flood: h.flood || false };
    ev.push(open[key]);
  });
  return ev;
}

// "Hills Creek · ramp limit" / "Down 0.37 ft/hr at night (limit 0.1)" / "877 → 529 cfs" / "6:15–7:15 PM". Pure.
function message(name, e) {
  const w = e.worst, f2 = (v) => (Math.round(v * 100) / 100).toString(), t12 = (t, ap) => F.pac(t, { hour: 'numeric', minute: '2-digit', hour12: true }).replace(ap ? /$/ : /\s?[AP]M$/, '');
  const span = (a, b) => { const am = F.pac(a, { hour: 'numeric', hour12: true }).slice(-2), bm = F.pac(b, { hour: 'numeric', hour12: true }).slice(-2); return t12(a, am !== bm) + '–' + t12(b, true); };
  const D = w.dir === 'up' ? 'Up' : 'Down';
  let what;
  if (w.unit === 'ft/hr') what = D + ' ' + f2(w.rate) + ' ft/hr ' + (w.night === 'night' ? 'at night' : 'in daytime') + ' (limit ' + f2(w.lim) + (w.night === 'day (night rate)' ? ', Jan–Mar night rate' : '') + ')';
  else if (w.unit === 'ft/24h') what = D + ' ' + f2(w.rate) + ' ft in 24 h (limit ' + f2(w.lim) + ')';
  else if (w.unit === '%/24h') what = D + ' ' + Math.round(w.rate) + ' % in 24 h (limit ' + Math.round(w.lim) + ' %)';
  else what = D + ' ' + F.fmt(w.rate) + ' cfs/hr ' + (w.night === 'night' ? 'at night' : 'in daytime') + ' (limit ' + F.fmt(w.lim) + ')';
  const when = w.test === 'daily' ? 'Over the 24 h to ' + F.pac(w.t, { hour: 'numeric', minute: '2-digit', hour12: true }) : span(w.t - HOUR, w.t);
  return { title: F.title(name, 'ramp limit'), message: F.body([what, F.fmt(w.from) + ' → ' + F.fmt(w.to) + ' cfs', when]) };
}

// Flood-risk label from live series over [from, from + n steps): storm (release and hourly-mean inflow both ≥ the
// threshold within the 24 h before) or evacuation (pool > rule curve + 1 ft; rc = { t, v } daily). Pure.
function floodFn(code, D, Qin, elev, rc) {
  const thrAt = (t) => { const r = RA.ruleAt(code, t); return r && r.threshold; };
  return (t) => {
    const k = Math.round((t - D.from) / STEP), thr = thrAt(t);
    if (thr) for (let j = Math.max(0, k - 24 * W); j <= k && j < D.n; j++) { const q = D.Qc[j], i = Qin ? hourMean(Qin, j) : null; if (q != null && i != null && q >= thr && i >= thr) return 'storm'; }
    if (rc && rc.t && elev && elev.t && elev.t.length) {
      let e = null; for (let i = elev.t.length - 1; i >= 0; i--) if (elev.t[i] <= t + 30 * MIN) { e = elev.v[i]; break; }
      if (e == null) e = elev.v[0];
      let rv = null; for (let i = 1; i < rc.t.length; i++) if (rc.t[i] >= t) { rv = rc.v[i - 1] + (t - rc.t[i - 1]) / (rc.t[i] - rc.t[i - 1]) * (rc.v[i] - rc.v[i - 1]); break; }
      if (e != null && rv != null && e > rv + 1) return 'evacuation';
    }
    return false;
  };
}

/*
 * Alerts due now. inputs: release / inflow / elev { CODE: { t, v } } (USACE), rampGauge { CODE: { q: {t, v}, h: {t, v} } }
 * (USGS below the dam), ruleCurve { CODE: { t, v } }. eff(type, code) -> settings. Returns { msgs, state, log }. Pure.
 */
function evaluate(inputs, state0, now, eff, nm, link) {
  const state = JSON.parse(JSON.stringify(state0 || {})), msgs = [], log = [];
  const from = Math.floor((now - SPAN_H * HOUR) / STEP) * STEP, n = Math.floor((now - from) / STEP) + 1;
  DAMS.forEach((code) => {
    if (!eff('ramp', code).on) return;
    const rel = inputs.release && inputs.release[code];
    const newest = rel && rel.t && rel.t.length ? rel.t[rel.t.length - 1] : null;
    if (newest == null || now - newest > STALE_MIN * MIN) { log.push(code + ' stale'); return; }
    const g = (inputs.rampGauge && inputs.rampGauge[code]) || {};
    const D = { from, n, Qc: median3(grid(rel, from, n)), Qu: median3(grid(g.q, from, n)), Hu: median3(grid(g.h, from, n)) };
    const sc = STORE[code] || code, fl = floodFn(code, D, inputs.inflow && inputs.inflow[code] ? median3(grid(inputs.inflow[code], from, n)) : null, inputs.elev && inputs.elev[sc], inputs.ruleCurve && inputs.ruleCurve[sc]);
    const key = 'ramp:' + code, seed = !state[key], st = state[key] || {}, seen = Object.assign({}, st.seen || {});   // first run at a dam: events seen, none sent
    const evs = events(scan(code, D, fl));
    evs.forEach((e) => {
      const sub = e.test + '|' + e.dir + '|' + e.unit, prev = seen[sub];
      const fresh = prev == null || e.start > prev + HOUR;   // not the continuation of an event already seen
      seen[sub] = prev == null ? e.end : Math.max(prev, e.end);
      if (seed || !fresh || !e.worst || e.flood || e.end < now - FRESH_H * HOUR - TOL.reboundH * HOUR) return;
      const m = message(nm(code), e);
      msgs.push({ key, title: m.title, message: m.message, click: link(code), tags: ['warning'], priority: 3 });
      st.at = now; st.last = m.message.split('\n')[0] + ' · ' + m.message.split('\n')[1];   // for the setup page's last-alerts list
    });
    Object.keys(seen).forEach((s) => { if (seen[s] < now - 48 * HOUR) delete seen[s]; });
    state[key] = Object.assign({}, st, { seen });
  });
  return { msgs, state, log };
}

// Live extras for the ramp alert: the USGS gages below the dams (flow + gage height, 28 h) and the rule curves.
async function gather(H, cfg, eff) {
  const out = { rampGauge: {}, ruleCurve: {} }, errors = [], on = DAMS.filter((c) => eff(cfg, 'ramp', c).on);
  if (!on.length) return { inputs: out, errors };
  const site = (c) => { const p = H.projects.find((x) => x.code === c); return p && p.gage && p.gage.site; };
  try {
    const u = H.parseUsgs(await H.usgsFetch({ sites: on.map(site).filter(Boolean), codes: ['00060', '00065'], period: 'PT' + SPAN_H + 'H' }, 45000));
    on.forEach((c) => { const s = u[site(c)]; if (s) out.rampGauge[c] = { q: s.flow ? { t: s.flow.t, v: s.flow.v } : null, h: s.stage ? { t: s.stage.t, v: s.stage.v } : null }; });
  } catch (e) { errors.push('ramp gauges: ' + e.message); }
  const fs = require('fs'), path = require('path'), REF = require('../js/ref.js'), now = Date.now();
  on.concat(['LOP']).forEach((c) => {
    try { out.ruleCurve[c] = REF.ruleWindow(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ref', 'rule', c + '.json'), 'utf8')).data, now - 2 * 864e5, now + 864e5); } catch (e) { /* no rule curve: no evacuation label */ }
  });
  return { inputs: out, errors };
}

module.exports = { DAMS, TOL, SPAN_H, STALE_MIN, grid, median3, rebounds, stepTest, scan, events, message, floodFn, evaluate, gather, dayNight };
