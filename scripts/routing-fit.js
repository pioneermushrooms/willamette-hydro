#!/usr/bin/env node
/*
 * Fits the routing model (js/routing.js) from data/routing/hourly.json.gz and validates it on a held-out year.
 *   node scripts/routing-fit.js        -> data/routing/params.json, data/routing/ratings.json, data/routing/validation.json
 *
 * 1. Ratings: each river gauge's stage–flow relation from its paired hourly values over the last 12 months (USGS's own
 *    rating with shifts, as applied), as a monotone table. Willamette at Eugene publishes stage only: its flow is taken as
 *    the routed Jasper + Goshen flow, and its table is fitted against that.
 * 2. Events: clean release steps at each reach's upstream gauge (change ≥ STEP cfs, steady 12 h before and through the
 *    window after; the reach's other inputs and the downstream gauge steady before and at the end). Pulses (a rise that
 *    returns within 3–18 h) are kept separately for the peak-attenuation check.
 * 3. Fit per reach: lag + n linear reservoirs (time constant k) + gain g, grid search on the normalized response of the
 *    training events (before TEST_FROM). Flow classes by the upstream flow when each class has ≥ 8 events and the fitted
 *    travel times differ by ≥ 1 h. Baseline: a pure lag (with the same gain fit).
 * 4. Validation (events from TEST_FROM on): travel-time error (time to half the change), spread error (10–90 % time),
 *    peak attenuation on pulses; and a forward route every 6 h over the held-out year (observed release-gauge flows as the
 *    planned releases, each gauge's local inflow persisted from the issue time) vs the pure lag and persistence.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const RT = require('../js/routing.js');
const DIR = path.join(__dirname, '..', 'data', 'routing'), HOUR = 3600e3;
// Held-out year: from TEST_FROM (fixed, for the published validation) or the last 365 days of the fixture (--rolling).
let TEST_FROM = Date.UTC(2025, 11, 1, 8);
const FREE_GAIN = process.argv.includes('--free-gain');   // default: gain 1 (water is conserved); the fitted gain is reported
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;

function load() { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'hourly.json.gz')))); }
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const median = (a) => { const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
function slice(x, a, b) { if (a < 0 || b > x.length) return null; const s = x.slice(a, b); return s.some((v) => v == null) ? null : s; }
const range = (s) => Math.max.apply(null, s) - Math.min.apply(null, s);

// ---- 1. Ratings -------------------------------------------------------------------------------------------------------
// Monotone stage table from (h, q) pairs: median stage in flow bins (log-spaced), then forced non-decreasing.
function ratingFrom(pairs) {
  pairs = pairs.filter((p) => p[0] != null && p[1] != null && p[1] > 0);
  if (pairs.length < 500) return null;
  pairs.sort((a, b) => a[1] - b[1]);
  const lo = Math.log(pairs[0][1]), hi = Math.log(pairs[pairs.length - 1][1]), nb = 40, bins = [];
  for (let i = 0; i < nb; i++) bins.push([]);
  pairs.forEach((p) => bins[Math.min(nb - 1, Math.floor((Math.log(p[1]) - lo) / (hi - lo + 1e-9) * nb))].push(p));
  const h = [], q = [];
  bins.forEach((b) => { if (b.length >= 5) { const hh = median(b.map((p) => p[0])), qq = median(b.map((p) => p[1])); if (!q.length || (qq > q[q.length - 1] && hh >= h[h.length - 1])) { h.push(r2(hh)); q.push(Math.round(qq)); } } });
  return h.length >= 5 ? { h, q, n: pairs.length, qMin: pairs[0][1], qMax: pairs[pairs.length - 1][1] } : null;
}

// ---- 2. Events --------------------------------------------------------------------------------------------------------
const STEP = { '14150000': 200, '14151000': 150, '14153500': 100, '14155500': 150, '14159500': 150, '14162200': 100, '14152000': 200, '14157500': 150, '14162500': 200, '14165500': 200,
  '14181500': 200, '14183000': 250, '14187200': 200, '14187500': 200, '14166000': 300, '14171600': 400, '14174000': 400, '14189000': 300 };
// River miles per reach: data/routing/distances.json (USGS NLDI / NHDPlus flowlines, scripts/routing-distances.js), else
// these rough figures. A reach's mean travel time may not be shorter than distance / MAX_MPH: release steps that
// coincide with other changes otherwise pull some fits to impossible speeds (Albany → Salem 0.5 h for 35 miles).
// Tributaries (no release steps) use the distance at TRIB_MPH. The Lebanon Santiam canal is off the NHDPlus network: its
// diversion at Lebanon is about 3 miles below Waterloo.
const DIST_ROUGH = {
  '14150000>14152000': 8, '14151000>14152000': 9, '14153500>14157500': 18, '14155500>14157500': 12, '14159500>14162500': 13, '14162200>14162500': 10,
  '14162500>14165500': 41, '14165000>14165500': 6, '14152000>14166000': 34, '14157500>14166000': 30, '14165500>14166000': 21,
  '14181500>14183000': 20, '14182500>14183000': 3, '14187200>14187500': 15, '14183000>14189000': 40, '14187500>14189000': 25,
  '14188750>14189000': 10, '14188800>14189000': 12, '14166000>14171600': 29, '14170000>14171600': 22, '14171600>14174000': 13,
  '14171000>14174000': 23, '14173500>14174000': 2, '14174000>14191000': 35, '14189000>14191000': 33, '14190500>14191000': 36,
  '14187600>14189000': 20
};
const DIST = (() => {
  let d = {}; try { d = JSON.parse(fs.readFileSync(path.join(DIR, 'distances.json'), 'utf8')).reaches || {}; } catch (e) { /* rough figures only */ }
  const out = Object.assign({}, DIST_ROUGH, d); out['14187600>14189000'] = d['14187500>14189000'] ? Math.max(0, d['14187500>14189000'] - 3) : DIST_ROUGH['14187600>14189000'];
  return out;
})();
// Diversions: inputs that take water out of the river (gain −1), routed like the reach they leave.
const DIVERSIONS = { '14187600>14189000': '14187500>14189000' };
// MAX_MPH is chosen by --sweep on the training year (2026-12: 3 mph; 6 mph left the mainstem fits on the floor and
// raised the forward error at Albany / Salem by 15–30 %).
let MAX_MPH = +(process.env.ROUTING_MAX_MPH || 3);
const TRIB_MPH = 3, MPH_CANDIDATES = [6, 5, 4, 3.5, 3, 2.5];
// Rough travel time (h) into each gauge: the first-pass guess, and the length of the event window.
const GUESS = { '14152000': 2, '14157500': 6, '14162500': 3, '14165500': 8, '14166000': 9, '14183000': 3, '14187500': 2, '14189000': 8, '14171600': 12, '14174000': 4, '14191000': 10 };
// Reaches with too few clean steps borrow a reach of similar length into the same gauge.
const BORROW = { '14157500>14166000': '14152000>14166000' };
const tol = (a) => Math.max(40, 0.04 * Math.abs(a));
function windowFor(from, to) { return Math.max(42, Math.min(72, 2 * (GUESS[to] || 3) + 30)); }

// Clean events at the upstream gauge of reach from>to. The downstream response is taken net of the reach's other
// inputs routed with the current parameters (P), and an event is clean when the remaining local inflow is flat:
// steady over the 12 h before, and back to the same level (± tolerance) at the end of the window.
function findEvents(D, from, to, others, P) {
  const x = D[from], W = windowFor(from, to), n = x.length, steps = [], pulses = [], step = STEP[from] || 200, L = 12 + W;
  let y = D[to].slice();
  others.forEach((o) => { const r = RT.routeArray(o + '>' + to, D[o], P); if (r) y = y.map((v, i) => (v == null || D[o][i] == null ? null : v - r[i])); });
  const own = RT.routeArray(from + '>' + to, x, P);
  const resid = y.map((v, i) => (v == null || x[i] == null ? null : v - own[i]));
  for (let s = 13; s < n - L; s++) {
    const pre = slice(x, s - 12, s);
    if (!pre) continue;
    const A = mean(pre.slice(-6));
    if (range(pre) > tol(A) || Math.abs(x[s] - A) < 0.25 * step) continue;
    const xs = slice(x, s - 12, s - 12 + L), ys = slice(y, s - 12, s - 12 + L), rs = slice(resid, s - 12, s - 12 + L);
    if (!xs || !ys || !rs) continue;
    const ytol = Math.max(100, 0.05 * mean(ys.slice(0, 12)));
    const rPre = rs.slice(0, 12), r0 = mean(rPre.slice(-6)), rEnd = mean(rs.slice(-6));
    const clean = range(rPre) <= ytol && Math.abs(rEnd - r0) <= ytol;
    // step: the change ends (flow then steady 12 h) within 12 h of its start and stays through the window
    let e = -1;
    for (let j = 12; j <= 24 && e < 0; j++) { const w = xs.slice(j, j + 12); if (w.length === 12 && range(w) <= tol(mean(w)) && Math.abs(mean(w) - A) >= step) e = j; }
    if (e >= 0) {
      const B = mean(xs.slice(e, e + 12)), post = xs.slice(e);
      if (range(post) <= 1.5 * tol(B)) { if (clean) steps.push({ s, A, B, dq: B - A, xs, ys }); s += W; continue; }
    }
    // pulse: rises ≥ step and comes back to the old flow within 3–18 h, then steady
    let back = -1;
    for (let j = 15; j < 30; j++) if (Math.abs(xs[j] - A) <= tol(A)) { back = j; break; }
    if (back >= 15) {
      const tail = xs.slice(back), pk = xs.slice(12, back).reduce((m, v) => (Math.abs(v - A) > Math.abs(m) ? v - A : m), 0);
      if (range(tail) <= 2 * tol(A) && Math.abs(pk) >= step) { if (clean) pulses.push({ s, A, peak: pk, xs, ys }); s += W; continue; }
    }
  }
  return { steps, pulses };
}

// Modelled downstream change for an event under kernel u: Σ u_j Δx(t − j), Δx relative to the pre-event flow.
function respond(ev, u) {
  const dx = ev.xs.map((v) => v - ev.A), out = [];
  for (let t = 0; t < ev.ys.length; t++) { let s = 0; for (let j = 0; j < u.length && j <= t; j++) if (t - j < dx.length) s += u[j] * dx[t - j]; out.push(s); }
  return out;
}
const obsResp = (ev) => { const b = mean(ev.ys.slice(6, 12)); return ev.ys.map((v) => v - b); };
const scale = (ev) => Math.abs(ev.dq || ev.peak);

// Time (h from the start of the upstream change) to fraction f of the final change.
function tFrac(r, f, fin) {
  for (let t = 12; t < r.length; t++) if (Math.abs(r[t]) >= f * Math.abs(fin)) {
    const a = Math.abs(r[t - 1]), b = Math.abs(r[t]), x = f * Math.abs(fin);
    return t - 12 - 1 + (b > a ? (x - a) / (b - a) : 1);
  }
  return null;
}
const finalOf = (r) => mean(r.slice(-6));

// ---- 3. Fit -------------------------------------------------------------------------------------------------------------
const LAGS = []; for (let l = 0; l <= 30; l += 0.5) LAGS.push(l);
const NS = [0, 1, 2, 3, 4], KS = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12];
function grid(pureLag) {
  const out = [];
  LAGS.forEach((lag) => (pureLag ? [0] : NS).forEach((n) => (n === 0 ? [1] : KS).forEach((k) => out.push({ lag, n, k }))));
  return out;
}
// Least-squares gain for a shape, then the normalized SSE; returns the best { lag, n, k, g, sse }.
function fit(events, pureLag, minT) {
  let best = null;
  grid(pureLag).forEach((p) => {
    if (minT && p.lag + p.n * p.k + 0.5 < minT) return;
    const u = RT.kernel(Object.assign({ g: 1 }, p));
    let sm = 0, so = 0, mm = 0; const rs = events.map((ev) => { const m = respond(ev, u), o = obsResp(ev), w = 1 / scale(ev) ** 2; for (let t = 0; t < o.length; t++) { sm += w * m[t] * o[t]; mm += w * m[t] * m[t]; so += w * o[t] * o[t]; } return null; });
    void rs;
    const gFit = Math.max(0.7, Math.min(1.3, mm > 0 ? sm / mm : 1)), g = FREE_GAIN ? gFit : 1, sse = so - 2 * g * sm + g * g * mm;
    if (!best || sse < best.sse) best = Object.assign({}, p, { g: r2(g), gFit: r2(gFit), sse });
  });
  best.travelH = r1(best.lag + best.n * best.k + 0.5);
  return best;
}

function evalEvent(ev, p) {
  const m = respond(ev, RT.kernel(p)), o = obsResp(ev);
  const fo = finalOf(o), fm = finalOf(m);
  const t50o = tFrac(o, 0.5, fo), t50m = tFrac(m, 0.5, fm), t10o = tFrac(o, 0.1, fo), t90o = tFrac(o, 0.9, fo), t10m = tFrac(m, 0.1, fm), t90m = tFrac(m, 0.9, fm);
  const mae = mean(o.map((v, i) => Math.abs(v - m[i]))) / scale(ev);
  const dx = ev.xs.map((v) => v - ev.A), t50x = tFrac(dx, 0.5, finalOf(dx));
  return { t50x, t50o, t50m, spreadO: t90o != null && t10o != null ? t90o - t10o : null, spreadM: t90m != null && t10m != null ? t90m - t10m : null, mae };
}
function evalPulse(ev, p) {
  const m = respond(ev, RT.kernel(p)), o = obsResp(ev), pk = (r) => r.reduce((a, v) => (Math.abs(v) > Math.abs(a) ? v : a), 0);
  return { attO: pk(o) / ev.peak, attM: pk(m) / ev.peak };
}
function summarize(evs, p, pulses) {
  const r = evs.map((e) => evalEvent(e, p)).filter((x) => x.t50o != null && x.t50m != null);
  const tt = r.map((x) => x.t50m - x.t50o), sp = r.filter((x) => x.spreadO != null && x.spreadM != null).map((x) => x.spreadM - x.spreadO);
  const pr = (pulses || []).map((e) => evalPulse(e, p)), at = pr.map((x) => x.attM - x.attO);
  return {
    n: r.length,
    travelErrH: r.length ? { bias: r2(mean(tt)), mae: r2(mean(tt.map(Math.abs))) } : null,
    spreadErrH: sp.length ? { bias: r2(mean(sp)), mae: r2(mean(sp.map(Math.abs))) } : null,
    shapeMae: r.length ? r2(mean(r.map((x) => x.mae))) : null,   // mean |obs − model| over the window, as a share of the step
    pulses: pr.length ? { n: pr.length, attObs: r2(mean(pr.map((x) => x.attO))), attErr: { bias: r2(mean(at)), mae: r2(mean(at.map(Math.abs))) } } : { n: 0 }
  };
}

// ---- 4. Forward route over the held-out year ------------------------------------------------------------------------
function series(F, site, a, b) { const q = F.sites[site] && F.sites[site].q; if (!q) return null; const t = [], v = []; for (let k = Math.max(0, a); k < Math.min(q.length, b); k++) if (q[k] != null) { t.push(F.from + k * HOUR); v.push(q[k]); } return { t, v }; }
function forward(F, D, P, ratings, eugQ, win, keep) {
  const nodes = RT.NETWORK.nodes.map((n) => n.site), srcs = [];
  RT.NETWORK.nodes.forEach((n) => n.inputs.forEach((i) => { if (nodes.indexOf(i) < 0 && srcs.indexOf(i) < 0) srcs.push(i); }));
  const RELS = srcs.filter((s) => RT.TRIBUTARIES.indexOf(s) < 0), TRIBS = srcs.filter((s) => RT.TRIBUTARIES.indexOf(s) >= 0);
  const OBS = nodes.filter((s) => s !== '14158050' && D[s]);
  const H = [1, 3, 6, 12, 24, 48], kTest = Math.ceil((TEST_FROM - F.from) / HOUR), res = {};
  const sites = OBS.concat(['14158050']);
  const blank = () => ({ err: H.map(() => []), errStage: H.map(() => []), changeErr: H.map(() => []) });
  const acc = { model: {}, lag: {}, persist: {} };
  Object.keys(acc).forEach((m) => sites.forEach((s) => { acc[m][s] = blank(); }));
  // win: [first, last) hour index of issue times; default the held-out year
  const k0a = win ? win[0] : kTest + 72, k0b = win ? win[1] : F.hours - 48;
  for (let k0 = k0a; k0 < k0b; k0 += 6) {
    const t0 = F.from + k0 * HOUR, rel = {}, obs = {};
    if (keep && !keep(t0)) continue;   // e.g. one season's issue times
    RELS.forEach((s) => { rel[s] = series(F, s, k0 - 72, k0 + 48); });     // releases: the plan (here: what happened)
    TRIBS.forEach((s) => { rel[s] = series(F, s, k0 - 72, k0); });          // tributaries: observed to t0, then held
    OBS.forEach((s) => { obs[s] = series(F, s, k0 - 72, k0); });
    obs['14158050'] = eugQ ? { t: [], v: [] } : null;
    if (eugQ) for (let k = k0 - 72; k < k0; k++) if (eugQ[k] != null) { obs['14158050'].t.push(F.from + k * HOUR); obs['14158050'].v.push(eugQ[k]); }
    // did a release change by ≥ 200 cfs between 24 h before and the end of the window?
    const changed = RELS.some((s) => { const w = slice(D[s], k0 - 24, k0 + 48); return w && range(w) >= 200; });
    const runs = { model: RT.route(null, rel, t0, 48, { observed: obs, params: P.model, ratings }), lag: RT.route(null, rel, t0, 48, { observed: obs, params: P.lag, ratings }) };
    sites.forEach((s) => {
      const truth = s === '14158050' ? eugQ : D[s], hObs = F.sites[s] && F.sites[s].h, last = truth && truth[k0 - 1];
      H.forEach((h, i) => {
        const k = k0 + h - 1, o = truth && truth[k];
        if (o == null) return;
        Object.keys(runs).forEach((m) => {
          const r = runs[m][s]; if (!r) return;
          const e = Math.abs(r.q[h - 1] - o); acc[m][s].err[i].push(e); if (changed) acc[m][s].changeErr[i].push(e);
          if (hObs && hObs[k] != null && r.stage[h - 1] != null) acc[m][s].errStage[i].push(Math.abs(r.stage[h - 1] - hObs[k]));
        });
        if (last != null) { const e = Math.abs(last - o); acc.persist[s].err[i].push(e); if (changed) acc.persist[s].changeErr[i].push(e); }
      });
    });
  }
  const m0 = (a) => (a.length ? Math.round(mean(a)) : null), m2 = (a) => (a.length ? r2(mean(a)) : null);
  Object.keys(acc).forEach((m) => { res[m] = {}; sites.forEach((s) => { const A = acc[m][s]; res[m][s] = { mae: {}, maeWhenReleasesChange: {}, stageMae: {} }; H.forEach((h, i) => { res[m][s].mae[h] = m0(A.err[i]); res[m][s].maeWhenReleasesChange[h] = m0(A.changeErr[i]); if (m !== 'persist') res[m][s].stageMae[h] = m2(A.errStage[i]); }); res[m][s].n = A.err[0].length; res[m][s].nChange = A.changeErr[0].length; }); });
  return res;
}

// ---- main -----------------------------------------------------------------------------------------------------------------
function main(opts) {
  opts = opts || {};
  if (opts.mph) MAX_MPH = opts.mph;
  const F = opts.F || load(), D = {};
  if (opts.rolling) TEST_FROM = F.from + (F.hours - 365 * 24) * HOUR;
  const kTest = Math.ceil((TEST_FROM - F.from) / HOUR);
  Object.keys(F.sites).forEach((s) => { if (F.sites[s].q) D[s] = F.sites[s].q; });
  // Ratings from the last 12 months.
  const ratings = { note: 'Stage (ft) vs flow (cfs) per gauge, from paired hourly USGS values over the 12 months to the fixture end (scripts/routing-fit.js); Eugene (stage only) against routed Jasper + Goshen flow.', sites: {} };
  const k12 = F.hours - 365 * 24;
  Object.keys(F.sites).forEach((s) => { const S = F.sites[s]; if (S.q && S.h) { const pairs = []; for (let k = k12; k < F.hours; k++) pairs.push([S.h[k], S.q[k]]); const r = ratingFrom(pairs); if (r) ratings.sites[s] = r; } });

  const reaches = [];
  RT.NETWORK.nodes.forEach((node) => node.inputs.forEach((from) => reaches.push({ id: from + '>' + node.site, from, to: node.site, others: node.inputs.filter((o) => o !== from), stageOnly: node.stageOnly })));
  const P = { model: { reaches: {} }, lag: { reaches: {} } }, report = {}, seasonReport = {};
  // Eugene: flow = Jasper + Goshen routed; fitted after those reaches exist (uses the Harrisburg-reach shapes scaled).
  // Pass 1 with a rough guess for every reach, pass 2 with pass 1's fits (for the other inputs' routed flow).
  const guess = { reaches: {} };
  reaches.forEach((r) => { guess.reaches[r.id] = { lag: Math.max(0, (GUESS[r.to] || 3) - 1.5), n: 1, k: 1, g: DIVERSIONS[r.id] ? -1 : 1 }; });
  for (let pass = 1; pass <= 2; pass++) reaches.filter((r) => !r.stageOnly).forEach((r) => {
    const prior = pass === 1 ? guess : { reaches: Object.assign({}, guess.reaches, P.model.reaches) };
    if (DIVERSIONS[r.id]) {
      const src = P.model.reaches[DIVERSIONS[r.id]] || prior.reaches[DIVERSIONS[r.id]];
      P.model.reaches[r.id] = Object.assign({}, src, { g: -1, gFit: undefined, method: 'diversion', from: DIVERSIONS[r.id] }); delete P.model.reaches[r.id].classes;
      P.lag.reaches[r.id] = Object.assign({}, P.lag.reaches[DIVERSIONS[r.id]] || src, { g: -1, method: 'diversion' });
      report[r.id] = { note: 'diversion (water taken out): routed like ' + DIVERSIONS[r.id] + ' with gain −1' };
      return;
    }
    const ev = findEvents(D, r.from, r.to, r.others, prior);
    const train = ev.steps.filter((e) => e.s < kTest), test = ev.steps.filter((e) => e.s >= kTest);
    const trainP = ev.pulses.filter((e) => e.s < kTest), testP = ev.pulses.filter((e) => e.s >= kTest);
    if (train.length < 5) {
      // Too few clean steps: borrow the reach that joins the same gauge from a similar distance.
      const from = BORROW[r.id] && P.model.reaches[BORROW[r.id]];
      if (pass === 2) console.log(r.id, 'too few events', train.length, from ? '-> borrows ' + BORROW[r.id] : '');
      if (from) { P.model.reaches[r.id] = Object.assign({}, from, { borrowed: BORROW[r.id] }); P.lag.reaches[r.id] = Object.assign({}, P.lag.reaches[BORROW[r.id]], { borrowed: BORROW[r.id] }); }
      else {
        // No release steps (a tributary): travel time from the distance. (A fit on the hourly changes around storm rises
        // was tried and gave 30–48 h for the Long Tom, Marys and Luckiamute: storms move every gauge at once.)
        const T = DIST[r.id] ? DIST[r.id] / TRIB_MPH : 3, kp = { lag: r1(Math.max(0, T - 1.5)), n: 1, k: 1, g: 1, travelH: r1(Math.max(0, T - 1.5) + 1.5), method: 'distance' };
        P.model.reaches[r.id] = kp; P.lag.reaches[r.id] = Object.assign({}, kp, { lag: r1(T - 0.5 > 0 ? T - 0.5 : 0), n: 0 });
        if (pass === 2) console.log(r.id, '   tributary: travel from distance', kp.travelH, 'h');
      }
      report[r.id] = { nTrain: train.length, nTest: test.length, note: 'too few clean events to fit' + (from ? '; uses the parameters of ' + BORROW[r.id] : P.model.reaches[r.id] && P.model.reaches[r.id].method ? '; travel time from the distance (' + (DIST[r.id] || '?') + ' mi at ' + TRIB_MPH + ' mph)' : '') };
      return;
    }
    const minT = DIST[r.id] ? DIST[r.id] / MAX_MPH : 0, all = fit(train, false, minT), lag = fit(train, true, minT);
    // Flow classes by the upstream flow (terciles of the training events), kept only when 5-fold cross-validation on
    // the training events (contiguous in time) beats one kernel by ≥ 5 % and every class has ≥ 10 events.
    let classes = null, cv = null;
    const qOf = (e) => Math.min(e.A, e.B), sseOf = (evs, p) => { const u = RT.kernel(p); return evs.reduce((t, e) => { const m = respond(e, u), o = obsResp(e), w = 1 / scale(e) ** 2; return t + w * o.reduce((z, v, i) => z + (v - m[i]) ** 2, 0); }, 0); };
    const cutsOf = (evs) => { const qs = evs.map(qOf).sort((a, b) => a - b); return [qs[Math.floor(qs.length / 3)], qs[Math.floor(2 * qs.length / 3)]]; };
    const groupOf = (evs, cuts) => { const g = [[], [], []]; evs.forEach((e) => g[qOf(e) < cuts[0] ? 0 : qOf(e) < cuts[1] ? 1 : 2].push(e)); return g; };
    if (train.length >= 30) {
      let one = 0, three = 0;
      for (let f = 0; f < 5; f++) {
        const lo = Math.floor(f * train.length / 5), hi = Math.floor((f + 1) * train.length / 5), held = train.slice(lo, hi), rest = train.slice(0, lo).concat(train.slice(hi));
        one += sseOf(held, fit(rest, false, minT));
        const cuts = cutsOf(rest), gr = groupOf(rest, cuts), fits = gr.map((g) => fit(g.length >= 4 ? g : rest, false, minT));
        three += groupOf(held, cuts).reduce((t, g, i) => t + sseOf(g, fits[i]), 0);
      }
      cv = { oneKernel: r2(one), flowClasses: r2(three) };
      const cuts = cutsOf(train), groups = groupOf(train, cuts);
      if (three < 0.95 * one && groups.every((g) => g.length >= 10)) {
        const fits = groups.map((g) => fit(g, false, minT));
        classes = fits.map((f, i) => ({ qMax: i < 2 ? Math.round(cuts[i]) : null, lag: f.lag, n: f.n, k: f.k, g: f.g, travelH: f.travelH, nTrain: groups[i].length }));
      }
    }
    // Seasons: wet (Nov–Apr) vs dry (May–Oct) by the event's start month. Each season is fitted (reported either way);
    // the split is kept only when 5-fold cross-validation on the training events beats one kernel by ≥ 5 % and each
    // season has ≥ 8 events.
    const wetOf = (e) => { const m = new Date(F.from + e.s * HOUR - 8 * HOUR).getUTCMonth() + 1; return m >= 11 || m <= 4; };
    const sTrain = { wet: train.filter(wetOf), dry: train.filter((e) => !wetOf(e)) };
    const seasonFit = {}; ['wet', 'dry'].forEach((k) => { seasonFit[k] = sTrain[k].length >= 4 ? fit(sTrain[k], false, minT) : null; });
    let seasons = null, cvSeason = null;
    if (sTrain.wet.length >= 8 && sTrain.dry.length >= 8) {
      let one = 0, two = 0;
      for (let f = 0; f < 5; f++) {
        const lo = Math.floor(f * train.length / 5), hi = Math.floor((f + 1) * train.length / 5), held = train.slice(lo, hi), rest = train.slice(0, lo).concat(train.slice(hi));
        one += sseOf(held, fit(rest, false, minT));
        const rw = rest.filter(wetOf), rd = rest.filter((e) => !wetOf(e)), fw = fit(rw.length >= 4 ? rw : rest, false, minT), fd = fit(rd.length >= 4 ? rd : rest, false, minT);
        two += sseOf(held.filter(wetOf), fw) + sseOf(held.filter((e) => !wetOf(e)), fd);
      }
      cvSeason = { oneKernel: r2(one), seasons: r2(two) };
      if (two < 0.95 * one) seasons = { wet: seasonFit.wet, dry: seasonFit.dry };
    }
    const strip = (f) => ({ lag: f.lag, n: f.n, k: f.k, g: f.g, gFit: f.gFit, travelH: f.travelH });
    P.model.reaches[r.id] = Object.assign(strip(all), classes ? { classes } : {}, seasons ? { seasons: { wet: strip(seasons.wet), dry: strip(seasons.dry) } } : {});
    seasonReport[r.id] = { all: all.travelH, wet: seasonFit.wet && seasonFit.wet.travelH, dry: seasonFit.dry && seasonFit.dry.travelH, nWet: sTrain.wet.length, nDry: sTrain.dry.length, kept: !!seasons, cv: cvSeason };
    P.lag.reaches[r.id] = strip(lag);
    const evalSet = (pp) => {
      // class-aware: each test event uses the class of its upstream flow
      const pick = (e) => RT.reachParams(r.id, Math.min(e.A, e.B), { reaches: { [r.id]: pp } }, F.from + e.s * HOUR);
      const by = test.map((e) => ({ e, p: pick(e) }));
      const out = summarize([], pp, []);
      const per = by.map(({ e, p }) => evalEvent(e, p)).filter((x) => x.t50o != null && x.t50m != null);
      const tt = per.map((x) => x.t50m - x.t50o), sp = per.filter((x) => x.spreadO != null && x.spreadM != null).map((x) => x.spreadM - x.spreadO);
      const pr = testP.map((e) => evalPulse(e, RT.reachParams(r.id, e.A, { reaches: { [r.id]: pp } }, F.from + e.s * HOUR))), at = pr.map((x) => x.attM - x.attO);
      out.n = per.length;
      out.travelErrH = per.length ? { bias: r2(mean(tt)), mae: r2(mean(tt.map(Math.abs))) } : null;
      out.spreadErrH = sp.length ? { bias: r2(mean(sp)), mae: r2(mean(sp.map(Math.abs))) } : null;
      out.shapeMae = per.length ? r2(mean(per.map((x) => x.mae))) : null;
      out.pulses = pr.length ? { n: pr.length, attObs: r2(mean(pr.map((x) => x.attO))), attErr: { bias: r2(mean(at)), mae: r2(mean(at.map(Math.abs))) } } : { n: 0 };
      const obsT = per.filter((x) => x.t50x != null).map((x) => x.t50o - x.t50x);   // downstream half-change time after the upstream one
      out.obsTravelH = obsT.length ? { median: r1(median(obsT)), min: r1(Math.min.apply(null, obsT)), max: r1(Math.max.apply(null, obsT)) } : null;
      return out;
    };
    report[r.id] = { nTrain: train.length, nTest: test.length, cv, seasons: seasonReport[r.id], nPulsesTrain: trainP.length, nPulsesTest: testP.length, model: evalSet(P.model.reaches[r.id]), pureLag: evalSet(P.lag.reaches[r.id]) };
    if (pass === 2) console.log(r.id, 'train', train.length, 'test', test.length, 'pulses', trainP.length + '/' + testP.length, '| fit lag', all.lag, 'n', all.n, 'k', all.k, 'g', all.g, 'gFit', all.gFit, 'travel', all.travelH, 'h', classes ? '| classes ' + classes.map((c) => (c.qMax || '∞') + ':' + c.travelH).join(' ') : '', seasonReport[r.id].wet != null ? '| wet ' + seasonReport[r.id].wet + ' (' + seasonReport[r.id].nWet + ') dry ' + seasonReport[r.id].dry + ' (' + seasonReport[r.id].nDry + ')' + (seasons ? ' KEPT' : '') : '', '| min', r1(minT), 'h | pure lag', lag.lag, 'g', lag.g, cv ? '| cv one ' + cv.oneKernel + ' classes ' + cv.flowClasses : '');
  });

  // Eugene (stage only): its flow ≈ Jasper + Goshen routed by a lag fitted on the stage; rating against that flow.
  let eugQ = null;
  {
    const hE = F.sites['14158050'].h, J = D['14152000'], G = D['14157500'], ids = ['14152000>14158050', '14157500>14158050'];
    let best = null;
    for (let L = 0; L <= 12; L += 0.5) {
      const p = { lag: L, n: 1, k: 1, g: 1 }, rp = { reaches: { [ids[0]]: p, [ids[1]]: p } };
      const q = RT.routeArray(ids[0], J.map((v) => v == null ? null : v), rp), qg = RT.routeArray(ids[1], G, rp), pairs = [];
      if (!q || !qg) continue;
      for (let k = k12; k < F.hours; k++) if (hE[k] != null && J[k] != null && G[k] != null) pairs.push([hE[k], q[k] + qg[k]]);
      const rt = ratingFrom(pairs); if (!rt) continue;
      const err = mean(pairs.map((pr) => Math.abs(RT.interp(rt.q, rt.h, pr[1]) - pr[0])));
      if (!best || err < best.err) best = { L, err, rt, p };
    }
    if (best) {
      P.model.reaches[ids[0]] = P.model.reaches[ids[1]] = P.lag.reaches[ids[0]] = P.lag.reaches[ids[1]] = { lag: best.L, n: 1, k: 1, g: 1, travelH: r1(best.L + 1.5) };
      ratings.sites['14158050'] = Object.assign(best.rt, { fromRoutedFlow: true });
      // Eugene "observed" flow: its stage through that table (inverted), for the forward check
      eugQ = hE.map((h) => (h == null ? null : Math.round(RT.interp(best.rt.h, best.rt.q, h))));
      report[ids[0]] = report[ids[1]] = { note: 'stage-only gauge: lag fitted to the stage (mean |stage error| ' + r2(best.err) + ' ft over the last 12 months)', travelH: r1(best.L + 1.5) };
      console.log('Eugene lag', best.L, 'stage err', r2(best.err), 'ft');
    }
  }

  // Typical flows (medians), the base for Δstage when none is given.
  const typical = {};
  Object.keys(D).forEach((s) => { typical[s] = Math.round(median(D[s].filter((v) => v != null))); });
  if (eugQ) typical['14158050'] = Math.round(median(eugQ.filter((v) => v != null)));
  const fwd = forward(F, D, P, ratings, eugQ);
  // The same forward check over the 12 months before the held-out year (training data): used to choose MAX_MPH.
  const kT = Math.ceil((TEST_FROM - F.from) / HOUR), fwdTrain = forward(F, D, P, ratings, eugQ, [kT - 365 * 24, kT - 48]);
  const score = (f) => Math.round(Object.keys(f.model).reduce((t, s) => t + [6, 12, 24].reduce((u, h) => u + (f.model[s].mae[h] || 0), 0), 0));

  const gen = new Date().toISOString().slice(0, 10), span = { from: new Date(F.from).toISOString(), to: new Date(F.from + F.hours * HOUR).toISOString(), testFrom: new Date(TEST_FROM).toISOString() };
  const params = { seasonsNote: 'seasons: wet Nov–Apr / dry May–Oct, used by the issue time (route) or the change time (delta) when present', note: 'Routing parameters per reach (from>to USGS sites): lag h, n reservoirs of k h, gain g; travelH = mean travel time. Fitted by scripts/routing-fit.js on clean release steps before testFrom.', generated: gen, span, reaches: P.model.reaches, pureLag: P.lag.reaches, typical, events: {} };
  Object.keys(report).forEach((id) => { if (report[id].nTrain != null) params.events[id] = { nTrain: report[id].nTrain, nTest: report[id].nTest, travelErrH: report[id].model && report[id].model.travelErrH, shapeMae: report[id].model && report[id].model.shapeMae }; });
  const validation = { note: 'Held-out validation (scripts/routing-fit.js). events: steps from testFrom on; forward: route issued every 6 h over the held-out year with observed release-gauge flows as the planned releases and local inflow persisted; mae cfs by lead hour. trainScore / testScore: sum over gauges of the 6, 12 and 24 h MAE (training year / held-out year).', generated: gen, span, events: report, seasons: seasonReport, maxMph: MAX_MPH, trainScore: score(fwdTrain), testScore: score(fwd), forwardTrain: fwdTrain, forward: fwd };
  // Score of any parameter set on this run's held-out year (the refit guard).
  const scoreOf = (pp) => score(forward(F, D, { model: { reaches: pp.reaches }, lag: { reaches: pp.pureLag || pp.reaches } }, ratings, eugQ));
  const out = { params, ratings, validation, report, fwd, scoreOf, F };
  if (opts.write !== false) writeOut(out);
  return out;
}
function writeOut(o) {
  fs.writeFileSync(path.join(DIR, 'params.json'), JSON.stringify(o.params, null, 1) + '\n');
  fs.writeFileSync(path.join(DIR, 'ratings.json'), JSON.stringify(o.ratings) + '\n');
  fs.writeFileSync(path.join(DIR, 'validation.json'), JSON.stringify(o.validation, null, 1) + '\n');
}

/*
 * Refit (routing-refit.yml): fit at each speed floor, keep the floor with the lowest training-year score, then compare
 * with the published parameters on the same held-out year — the new fit is written only if it is not worse (≤ +1 %).
 */
function refit(opts) {
  let best = null, F = null;
  MPH_CANDIDATES.forEach((mph) => {
    const r = main(Object.assign({}, opts, { mph, write: false, F }));
    F = r.F;
    console.log('floor', mph, 'mph: train', r.validation.trainScore, 'test', r.validation.testScore);
    if (!best || r.validation.trainScore < best.validation.trainScore) best = r;
  });
  let old = null; try { old = JSON.parse(fs.readFileSync(path.join(DIR, 'params.json'), 'utf8')); } catch (e) { /* first fit */ }
  const oldScore = old ? best.scoreOf(old) : null, newScore = best.validation.testScore;
  const keep = oldScore != null && newScore > oldScore * 1.01;
  console.log('chosen floor', best.validation.maxMph, 'mph; held-out score new', newScore, 'published', oldScore == null ? '-' : oldScore, '->', keep ? 'KEPT the published fit' : 'WROTE the new fit');
  if (!keep) writeOut(best);
  return { wrote: !keep, newScore, oldScore, mph: best.validation.maxMph };
}

if (require.main === module && process.argv.includes('--sweep')) {
  refit({ rolling: process.argv.includes('--rolling') });
} else if (require.main === module) {
  const { fwd } = main({ rolling: process.argv.includes('--rolling') });
  RT.NETWORK.nodes.map((n) => n.site).filter((s) => fwd.model[s]).forEach((s) => {
    const f = (m) => [1, 6, 12, 24, 48].map((h) => fwd[m][s].mae[h]).join('/'), c = (m) => [6, 24, 48].map((h) => fwd[m][s].maeWhenReleasesChange[h]).join('/');
    console.log(s, RT.SITES[s], '| MAE 1/6/12/24/48 h model', f('model'), 'lag', f('lag'), 'persist', f('persist'), '| release-change 6/24/48 model', c('model'), 'lag', c('lag'), 'persist', c('persist'), '| stage 12/24 h', fwd.model[s].stageMae[12], fwd.model[s].stageMae[24]);
  });
}
module.exports = { forward, load, ratingFrom, findEvents, respond, fit, tFrac, main, refit, DIST, DIST_ROUGH, DIVERSIONS, MPH_CANDIDATES, TRIB_MPH, maxMph: () => MAX_MPH };
