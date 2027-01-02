#!/usr/bin/env node
/*
 * Ramp-limit alert (`ramp`, on by default at HCR DEX FAL COT DOR CGR BLU FRN), run by scripts/alerts.js:
 * a dam's release changed faster than the published ramp limit (js/ramps.js ruleAt(code, t): WFOP / SEIS tables,
 * day / night, the night rate all day 1 Jan – 31 Mar, the 24-h caps). Method as the ramp audit v2:
 *   - the USACE 15-min release (CWMS, the series the site plots) on a 15-min grid, 3-point median (one-sample spikes go);
 *   - the change over any 60-min window vs the limit: cfs/hr and %/hr limits on the release (over by more than
 *     max(10 cfs, 5 %)); ft/hr limits on the USGS gage height below the dam (over by 0.02 ft or more); 1 Jan – 31 Mar in
 *     daylight the required day rate (NMFS prefers the night rate then; the message says so) with the release moving the same way (≥ 5 %, ≥ 20 cfs);
 *     24-h caps on hourly means 24 h apart (gage fall > cap + 0.05 ft, release fall > 55 %, published up-caps);
 *   - confirmed: the USGS gage below the dam (flow or gage height) shows the same exceedance; and sustained: the change
 *     did not come back within 2 h (so an alert arrives 2 h after the ramp, once that is known);
 *   - only in the low-flow period (js/ramps.js period(): release or 6-h mean inflow below the dam's threshold, and from
 *     1 Nov to 30 Apr the pool no more than 1 ft over the governing target; Dexter: Lookout Point's pool and target).
 *     The message says the period, and "(unsure)" when an input was missing.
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
const TOL = { cfsFrac: 0.05, cfsAbs: 10, ft: 0.02, dayFt: 0.05, dayFrac: 0.55, moveFrac: 0.05, moveCfs: 20, rebound: 0.25, reboundH: 2 };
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
// Hourly test at step k on one flow series Q (and, for ft limits, the gage height G). 1 Jan – 31 Mar in daylight the
// required day rate is the limit (NMFS prefers the night rate then; pref = that preferred value, for the message).
// Tolerance: ft/hr exceeded by ≥ 0.02 ft (gage resolution 0.01 ft: 0.11 vs 0.1 is not an alert, 0.12 is); cfs/hr
// exceeded by more than max(10 cfs, 5 % of the limit). Pure.
const DAY_REF = Date.UTC(2026, 6, 1, 20);   // a summer noon: ramps.limit's day rate (night is by the clock and 1 Jan – 31 Mar)
function stepTest(code, Q, G, k, dir, t, period) {
  const q0 = Q[k - W], q1 = Q[k];
  if (q0 == null || q1 == null) return null;
  const jm = dir === 'down' && RA.isDay(t) && +F.pac(t, { month: 'numeric' }) <= 3;   // Jan–Mar daylight
  const opt = (o) => Object.assign(period ? { period } : {}, o || {});
  const L = jm ? RA.limit(code, q0, dir, DAY_REF, null, opt({ at: t })) : RA.limit(code, q0, dir, t, null, opt());
  if (!L || !L.band || L.unrestricted) return null;
  const Pn = jm ? RA.limit(code, q0, dir, t, null, opt()) : null, pref = Pn && Pn.band && Pn.band[1] !== L.band[1] && Pn.band[2] === L.band[2] ? Pn.band : null;
  const unit = L.band[2], val = L.band[1], dq = q1 - q0;
  if (dir === 'up' ? dq <= 0 : dq >= 0) return { over: false };
  if (unit === 'ft') {
    if (!G || G[k] == null || G[k - W] == null) return { over: false, missing: true, unit, L };
    const dh = G[k] - G[k - W];
    if (dir === 'up' ? dh <= 0 : dh >= 0) return { over: false, unit, L };
    const moved = Math.abs(dq) >= Math.max(TOL.moveCfs, TOL.moveFrac * q0);
    const rate = Math.round(Math.abs(dh) * 100) / 100, over = rate >= val + TOL.ft - 1e-9 && moved;
    return { over, rate, lim: val, pref: pref ? pref[1] : null, unit, L, rebound: over && (rebounds(G, k, dir) || rebounds(Q, k, dir)), q0, q1 };
  }
  const lv = (b) => { let x = b[2] === 'frac' ? b[1] * q0 : b[1]; if (dir === 'down') x = Math.min(x, 0.5 * q0); return x; };
  const lim = lv(L.band), rate = Math.abs(dq), over = rate > lim + Math.max(TOL.cfsAbs, TOL.cfsFrac * lim);
  return { over, rate, lim, pref: pref ? lv(pref) : null, unit, L, rebound: over && rebounds(Q, k, dir), q0, q1 };
}
function hourMean(X, k) { let s = 0, m = 0; for (let j = k - W + 1; j <= k; j++) if (j >= 0 && X[j] != null) { s += X[j]; m++; } return m >= 2 ? s / m : null; }
// Night (after sunset), day, or day 1 Jan – 31 Mar (judged on the day rate; NMFS prefers the night rate then). Pure.
function dayNight(t) { return !RA.isDay(t) ? 'night' : +F.pac(t, { month: 'numeric' }) <= 3 ? 'day (Jan–Mar)' : 'day'; }

/*
 * Exceedances at steps kFrom..kTo of one dam. D = { from, n, Qc (USACE release), Qu (USGS flow), Hu (USGS gage height) }:
 * 15-min grids, median-filtered. periodAt(t) -> ramps.period() result | null (null: by the release, as ramps.limit);
 * a high-flow step is kept with flood = 'high (release | inflow | pool)' and judged on the high-period limits. Steps whose 2-h confirmation window runs
 * past the data are left out (judged on a later run). Returns hits { code, k, t, test, dir, unit, rate, lim, from, to,
 * night, rule, flood, status }; status 'verified' | 'unverified: no USGS data' | 'unverified: not in USGS' |
 * 'excluded: rebound within 2 h'. Pure.
 */
function scan(code, D, periodAt, kFrom, kTo) {
  const hits = [], last = Math.min(kTo == null ? D.n - 1 : kTo, D.n - 1 - TOL.reboundH * W);
  for (let k = Math.max(W, kFrom || 0); k <= last; k++) {
    const t = D.from + k * STEP, r = RA.ruleAt(code, t);
    if (!r || r.unrestricted) continue;
    const pe = periodAt ? periodAt(t) : null, pp = pe ? pe.period : null, fl = pe && pe.period === 'high' ? 'high (' + pe.why + ')' : false, unsure = !!(pe && pe.unsure);
    ['up', 'down'].forEach((dir) => {
      const c = stepTest(code, D.Qc, D.Hu, k, dir, t, pp);
      if (!c || !c.over) return;
      const u = stepTest(code, D.Qu, D.Hu, k, dir, t, pp);
      const status = c.rebound ? 'excluded: rebound within 2 h' : !u || (u.missing && c.unit !== 'ft') ? 'unverified: no USGS data' : !u.over ? 'unverified: not in USGS' : u.rebound ? 'excluded: rebound within 2 h' : 'verified';
      hits.push({ code, k, t, test: 'hourly', dir, unit: c.unit === 'ft' ? 'ft/hr' : c.unit === 'frac' ? 'cfs/hr (%)' : 'cfs/hr', rate: c.rate, lim: c.lim, pref: c.pref, from: c.q0, to: c.q1, night: dayNight(t), rule: r.cite || '', flood: fl, unsure, status });
    });
    if (k % W !== 0 || k < 24 * W) continue;
    const low = r.low || {}, ca = hourMean(D.Qc, k - 24 * W), cb = hourMean(D.Qc, k), ua = hourMean(D.Qu, k - 24 * W), ub = hourMean(D.Qu, k), ga = hourMean(D.Hu, k - 24 * W), gb = hourMean(D.Hu, k);
    if (ca == null || cb == null || fl || (!pe && r.high && ca >= r.threshold)) continue;   // the 24-h caps are low-period limits
    const holds = (X, a, b) => { const later = hourMean(X, Math.min(D.n - 1, k + TOL.reboundH * W)); return later == null || Math.abs(later - a) > Math.abs(b - a) * TOL.rebound; };
    const push = (dir, unit, rate, lim, okU, okHold) => hits.push({ code, k, t, test: 'daily', dir, unit, rate, lim, from: ca, to: cb, night: null, rule: (r.cite || '') + ' (24 h)', flood: fl, unsure,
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
// alertable when one of its steps is verified in the low-flow period; its worst such step is reported. Pure.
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

// "Dam · ramp limit" / "Down 0.25 ft/hr at night (limit 0.1)" / "1,000 → 700 cfs" / "6:15–7:15 PM". Pure.
function message(name, e) {
  const w = e.worst, f2 = (v) => (Math.round(v * 100) / 100).toString(), t12 = (t, ap) => F.pac(t, { hour: 'numeric', minute: '2-digit', hour12: true }).replace(ap ? /$/ : /\s?[AP]M$/, '');
  const span = (a, b) => { const am = F.pac(a, { hour: 'numeric', hour12: true }).slice(-2), bm = F.pac(b, { hour: 'numeric', hour12: true }).slice(-2); return t12(a, am !== bm) + '–' + t12(b, true); };
  const D = w.dir === 'up' ? 'Up' : 'Down';
  let what;
  const lim = (v) => (w.pref != null ? '(day limit ' + v(w.lim) + '; NMFS prefers ' + v(w.pref) + ' Jan–Mar)' : '(limit ' + v(w.lim) + ')');
  if (w.unit === 'ft/hr') what = D + ' ' + f2(w.rate) + ' ft/hr ' + (w.night === 'night' ? 'at night' : 'in daytime') + ' ' + lim(f2);
  else if (w.unit === 'ft/24h') what = D + ' ' + f2(w.rate) + ' ft in 24 h (limit ' + f2(w.lim) + ')';
  else if (w.unit === '%/24h') what = D + ' ' + Math.round(w.rate) + ' % in 24 h (limit ' + Math.round(w.lim) + ' %)';
  else what = D + ' ' + F.fmt(w.rate) + ' cfs/hr ' + (w.night === 'night' ? 'at night' : 'in daytime') + ' ' + lim(F.fmt);
  // night events: the sun reference for that day, so an alert read hours later still says why the night rate applied
  const sunRef = () => {
    if (w.test !== 'hourly' || w.night !== 'night') return '';
    const s = RA.sun(w.t), am = +F.pac(w.t, { hour: 'numeric', hourCycle: 'h23' }) < 12;
    return am ? ' (before sunrise ' + t12(s.rise, false) + ')' : ' (after sunset ' + t12(s.set, true) + ')';
  };
  const when = w.test === 'daily' ? 'Over the 24 h to ' + F.pac(w.t, { hour: 'numeric', minute: '2-digit', hour12: true }) : span(w.t - HOUR, w.t) + sunRef();
  return { title: F.title(name, 'ramp limit'), message: F.body([what, F.fmt(w.from) + ' → ' + F.fmt(w.to) + ' cfs', when + ' · low-flow period' + (w.unsure ? ' (unsure)' : '')]) };
}

// ramps.period() at time t from live series: release (USACE, the grid D.Qc), 6-h mean inflow (Qin grid), the pool
// (elev, latest reading at or before t, within 12 h) and the governing target (a number, or { t, v } daily). For Dexter
// pass Lookout Point's pool and target (ramps.POOL_OF). Pure.
function periodFn(code, D, Qin, elev, target) {
  const tgt = typeof target === 'number' ? () => target : target && target.t ? (t) => {
    for (let i = 1; i < target.t.length; i++) if (target.t[i] >= t) return target.v[i - 1] + (t - target.t[i - 1]) / (target.t[i] - target.t[i - 1]) * (target.v[i] - target.v[i - 1]);
    return null;
  } : () => null;
  return (t) => {
    const k = Math.round((t - D.from) / STEP);
    let s = 0, m = 0; if (Qin) for (let j = Math.max(0, k - 6 * W + 1); j <= k && j < D.n; j++) if (Qin[j] != null) { s += Qin[j]; m++; }
    let pool = null;
    if (elev && elev.t) for (let i = elev.t.length - 1; i >= 0; i--) if (elev.t[i] <= t + 30 * MIN) { if (t - elev.t[i] <= 12 * HOUR) pool = elev.v[i]; break; }
    return RA.period(code, { release: k >= 0 && k < D.n ? D.Qc[k] : null, inflow6h: m >= 4 ? s / m : null, pool, target: tgt(t), t });
  };
}

/*
 * Alerts due now. inputs: release / inflow / elev { CODE: { t, v } } (USACE), rampGauge { CODE: { q: {t, v}, h: {t, v} } }
 * (USGS below the dam), target { CODE: ft } (governing target, data/schedule/latest.json), ruleCurve { CODE: { t, v } } (fallback). eff(type, code) -> settings. Returns { msgs, state, log }. Pure.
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
    const sc = RA.POOL_OF[code] || code, tg = inputs.target && inputs.target[sc] != null ? inputs.target[sc] : inputs.ruleCurve && inputs.ruleCurve[sc];
    const fl = periodFn(code, D, inputs.inflow && inputs.inflow[code] ? median3(grid(inputs.inflow[code], from, n)) : null, inputs.elev && inputs.elev[sc], tg);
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
      st.period = 'low' + (e.worst.unsure ? ' (unsure)' : '');
    });
    Object.keys(seen).forEach((s) => { if (seen[s] < now - 48 * HOUR) delete seen[s]; });
    state[key] = Object.assign({}, st, { seen });
  });
  return { msgs, state, log };
}

// Live extras for the ramp alert: the USGS gages below the dams (flow + gage height, 28 h) and the rule curves.
async function gather(H, cfg, eff) {
  const out = { rampGauge: {}, ruleCurve: {}, target: {} }, errors = [], on = DAMS.filter((c) => eff(cfg, 'ramp', c).on);
  if (!on.length) return { inputs: out, errors };
  const site = (c) => { const p = H.projects.find((x) => x.code === c); return p && p.gage && p.gage.site; };
  try {
    const u = H.parseUsgs(await H.usgsFetch({ sites: on.map(site).filter(Boolean), codes: ['00060', '00065'], period: 'PT' + SPAN_H + 'H' }, 45000));
    on.forEach((c) => { const s = u[site(c)]; if (s) out.rampGauge[c] = { q: s.flow ? { t: s.flow.t, v: s.flow.v } : null, h: s.stage ? { t: s.stage.t, v: s.stage.v } : null }; });
  } catch (e) { errors.push('ramp gauges: ' + e.message); }
  const fs = require('fs'), path = require('path'), REF = require('../js/ref.js'), now = Date.now();
  // Governing target for the period's pool test: today's issued schedule (lower of rule curve and published target).
  try { JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'schedule', 'latest.json'), 'utf8')).schedule.projects.forEach((p) => { if (p.target != null) out.target[p.code] = p.target; }); } catch (e) { errors.push('ramp: no issued schedule (rule curve used as the target)'); }
  on.concat(['LOP']).forEach((c) => {
    try { out.ruleCurve[c] = REF.ruleWindow(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ref', 'rule', c + '.json'), 'utf8')).data, now - 2 * 864e5, now + 864e5); } catch (e) { /* no rule curve: no fallback target */ }
  });
  return { inputs: out, errors };
}

module.exports = { DAMS, TOL, SPAN_H, STALE_MIN, grid, median3, rebounds, stepTest, scan, events, message, periodFn, evaluate, gather, dayNight };
