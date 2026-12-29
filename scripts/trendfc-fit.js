#!/usr/bin/env node
/*
 * Fit and backtest of the short-range trend inflow forecast (js/trendfc.js) on the hourly history 2014–
 * (data/trendfc/hist-<year>.json.gz, scripts/trendfc-history.js) -> data/trendfc/params.json.
 *
 * Per dam and lead (TF.LEADS h), a ridge regression of the inflow change on the features of js/trendfc.js
 * featuresAt() (targets winsorized at 0.1 / 99.9 %): the recent trajectory (level, slopes over 3 / 12 h), the basin
 * rain already fallen (0–3, 3–6, 6–12, 12–24, 24–48 h back, also × the level, capped), the rain forecast for the next
 * L h, and for the dams below another (TF.UP) the upstream release's recent and coming change (the release that came
 * stands in for the issued schedule; scored like the rain forecast, fullNoFc holds it). Wet season (Oct–May) only. Fitted on 2014–2022, scored on 2023– (then refitted on all years for the
 * live parameters; coefTrain / limTrain keep the fit on the years before the split, for replays that must not see the
 * scored years). Compared with persistence (Q(t0)), slope-only and rain-only fits of the same form, the full fit
 * without the forecast rain, and the NWRFC forecast as issued (data/inflowfc-archive, Nov 2026 on).
 * Rising limb = at t0 rain ≥ 0.25 in over 12 h and the 3-h mean inflow rising faster than 3 h before (known at t0).
 * Per dam: the smoothing window W (3, 6, 12 h) and the feature set (full, or rain-only where the trajectory terms
 * hurt) with the longer horizon, then the lower error vs persistence; fullNoFc = that fit without the forecast rain.
 * The scored rain 'forecast' is the rain that fell (perfect); fullNoFc assumes none. Horizon per dam = the longest lead
 * up to which the fit beats persistence on the rising limbs and is within 5 % of it overall, both with and without the
 * forecast rain (live forecasts sit between the two). Q = 3-h mean inflow at t0 and at t0 + L (USACE computed inflow is noisy hour to hour); W smooths only
 * the trajectory features.
 * Band: ratio = 10th / 90th percentile of actual / forecast (the module's band; ratioStorm for the stormy hours); band =
 * the same of the errors relative to max(Q(t0), 100 cfs), kept for older module versions, per lead; floor = the 2nd
 * percentile of Q(t0 + L) / Q(t0) at high flows (upper quarter; the fastest storm recession seen): the band's lower edge never goes below Q(t0) × floor; bandStorm the same over
 * the stormy hours (≥ 0.25 in over 12 h, or in the coming L h).
 *
 *   node scripts/trendfc-fit.js [--dir DIR] [--stdout]
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const TF = require('../js/trendfc.js');
const HOUR = 3600e3;
const argv = process.argv.slice(2), di = argv.indexOf('--dir');
const DIR = di >= 0 ? argv[di + 1] : path.join(__dirname, '..', 'data', 'trendfc');
const SPLIT = Date.UTC(2023, 0, 1);
// Documented per-dam exceptions to the horizon rule (owner decision): the overall loss vs persistence of the run with the
// forecast inputs may reach maxOverallLoss (default rule: 5 %, both runs) where the rising limbs win by ≥ 20 % at that
// lead with and without the forecast inputs.
const HORIZON_RULE = { FAL: { maxOverallLoss: 0.10, why: 'owner 2026-12-29: Fall Creek computed inflow is noisy hour to hour; the gauge-fed forecast clearly wins on rising limbs' } };

function load() {
  const files = fs.readdirSync(DIR).filter((f) => /^hist-\d{4}\.json\.gz$/.test(f)).sort();
  const all = {};   // CODE: { t0, q[], p[] } on one continuous hourly axis
  let t0 = null, n = 0;
  const parts = files.map((f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, f)))));
  t0 = parts[0].from; const last = parts[parts.length - 1]; n = Math.round((last.from + last.hours * HOUR - t0) / HOUR);
  TF.CODES.forEach((c) => {
    const q = new Array(n).fill(null), p = new Array(n).fill(null), u = new Array(n).fill(null);
    parts.forEach((d) => { const o = Math.round((d.from - t0) / HOUR); for (let k = 0; k < d.hours; k++) { if (d.inflow[c]) q[o + k] = d.inflow[c][k]; if (d.rain[c]) p[o + k] = d.rain[c][k]; if (d.outflow && d.outflow[c]) u[o + k] = d.outflow[c][k]; } });
    all[c] = { q: TF.clean(q), p, out: u.some((v) => v != null) ? u : null };
  });
  // USGS gauges above a pool (TF.GAUGES; data/usgs-hourly/up-<year>.json.gz in DIR, slots labelled by their start: +1)
  const ups = fs.readdirSync(DIR).filter((f) => /^up-\d{4}\.json\.gz$/.test(f)).map((f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, f)))));
  Object.keys(TF.GAUGES).forEach((c) => {
    if (!ups.length || !all[c]) return;
    const G = TF.GAUGES[c], g = new Array(n).fill(null);
    ups.forEach((d) => { const o = Math.round((d.from - t0) / HOUR); for (let k = 0; k < d.hours; k++) { let s = 0, ok = true; G.sites.forEach((si) => { const v = d.sites[si] && d.sites[si].q[k]; if (v == null) ok = false; else s += v; }); if (ok && o + k + 1 < n) g[o + k + 1] = s * G.basin / G.area; } });
    all[c].gauge = g;
  });
  return { t0, n, all };
}
// Truth: the W-h mean inflow ending at hour k (as the level the forecast starts from).
const truthAt = (q, k, W) => (k < q.length ? TF.meanW(q, k, W) : null);
// The wetness cap: 99th percentile of the hourly inflow before the scoring split.
const capOf = (q) => Math.round(pct(q.slice(0, Math.round((SPLIT - T0) / HOUR)).filter((v) => v != null), 0.99));
let T0 = 0;
const wet = (t) => { const m = new Date(t).getUTCMonth(); return m >= 9 || m <= 4; };

// Ridge regression: X rows (features), y -> coefficients (with intercept first). Standardized internally.
function ridge(X, y, lambda) {
  const m = X[0].length, n = X.length, mu = new Array(m).fill(0), sd = new Array(m).fill(0);
  X.forEach((r) => r.forEach((v, j) => { mu[j] += v / n; }));
  X.forEach((r) => r.forEach((v, j) => { sd[j] += (v - mu[j]) * (v - mu[j]) / n; }));
  for (let j = 0; j < m; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const ym = y.reduce((a, v) => a + v, 0) / n, A = [], b = new Array(m).fill(0);
  for (let j = 0; j < m; j++) A.push(new Array(m).fill(0));
  for (let i = 0; i < n; i++) {
    const z = X[i].map((v, j) => (v - mu[j]) / sd[j]), yy = y[i] - ym;
    for (let j = 0; j < m; j++) { b[j] += z[j] * yy; for (let k = j; k < m; k++) A[j][k] += z[j] * z[k]; }
  }
  for (let j = 0; j < m; j++) { for (let k = 0; k < j; k++) A[j][k] = A[k][j]; A[j][j] += lambda * n; }
  // Gaussian elimination
  const w = b.slice(), M = A.map((r) => r.slice());
  for (let c = 0; c < m; c++) {
    let piv = c; for (let r = c + 1; r < m; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]]; [w[c], w[piv]] = [w[piv], w[c]];
    for (let r = 0; r < m; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < m; k++) M[r][k] -= f * M[c][k]; w[r] -= f * w[c]; }
  }
  const beta = w.map((v, j) => v / M[j][j] / sd[j]);
  return [ym - beta.reduce((a, v, j) => a + v * mu[j], 0)].concat(beta);
}
const SETS = {   // feature columns per model (indexes into TF.features())
  slope: TF.FEATS.map((f, j) => (f.kind === 'slope' || f.kind === 'level' ? j : -1)).filter((j) => j >= 0),
  rain: TF.FEATS.map((f, j) => (f.kind !== 'slope' ? j : -1)).filter((j) => j >= 0),
  full: TF.FEATS.map((f, j) => j)
};
const pick = (x, cols) => cols.map((j) => x[j]);
const pct = (a, p) => { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.max(0, Math.round(p * (b.length - 1))))]; };
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const r0 = (v) => (v == null ? null : Math.round(v));

function nwrfcIndex() {
  const dir = path.join(__dirname, '..', 'data', 'inflowfc-archive'), idx = {};
  if (!fs.existsSync(dir)) return idx;
  fs.readdirSync(dir).filter((f) => /\.jsonl\.gz$/.test(f)).forEach((f) => {
    zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString().split('\n').filter(Boolean).forEach((l) => {
      const r = JSON.parse(l), t = Date.parse(r.i); (idx[r.c] = idx[r.c] || []).push({ t, f: r.f.map((x) => [t + x[0] * HOUR, x[1]]) });
    });
  });
  Object.keys(idx).forEach((c) => idx[c].sort((a, b) => a.t - b.t));
  return idx;
}
// The latest NWRFC issuance at or before t (≤ 36 h old), interpolated to t + L; null without one.
function nwrfcAt(list, t, L) {
  if (!list) return null;
  let best = null; for (const r of list) { if (r.t <= t) best = r; else break; }
  if (!best || t - best.t > 36 * HOUR) return null;
  const tt = t + L * HOUR, f = best.f;
  for (let k = 1; k < f.length; k++) if (f[k][0] >= tt) { if (f[k - 1][0] > tt) return null; const a = f[k - 1], b = f[k]; return a[1] + (b[1] - a[1]) * (tt - a[0]) / (b[0] - a[0]); }
  return null;
}

function main() {
  const { t0, n, all } = load(); T0 = t0;
  const nw = nwrfcIndex(), out = { generatedAt: new Date().toISOString(), period: [new Date(t0).toISOString(), new Date(t0 + n * HOUR).toISOString()],
    split: new Date(SPLIT).toISOString().slice(0, 10), leads: TF.LEADS, feats: TF.FEATS.map((f) => f.id), note: 'scripts/trendfc-fit.js', projects: {} };
  const lambda = 0.01;
  // One dam at one smoothing window W -> { win, leads, score, horizon }.
  const fitDam = (code, W, set) => {
    const { q, p } = all[code], pr = { win: W, set, cap: capOf(all[code].q), leads: {}, score: {} }, cap = pr.cap;
    const upOut = TF.UP[code] && all[TF.UP[code]] ? all[TF.UP[code]].out : null;   // upstream release: the record ahead stands in for the issued schedule
    if (upOut) pr.up = TF.UP[code];
    if (all[code].gauge) pr.gauge = TF.GAUGES[code];
    // samples: every 3rd wet-season hour with features and truth
    TF.LEADS.forEach((L) => {
      const tr = { X: [], y: [] }, te = [];
      for (let i = 60; i + L < n; i += 3) {
        const t = t0 + i * HOUR; if (!wet(t)) continue;
        const x = TF.featuresAt(q, p, i, L, W, cap, upOut, all[code].gauge || null), tq = truthAt(q, i + L, 3); if (!x || tq == null) continue;
        const dq = tq - x.q0;
        if (t < SPLIT) { tr.X.push(x.v); tr.y.push(dq); } else te.push({ t, x, truth: tq });
      }
      if (tr.X.length < 500) return;
      const fit = {}; Object.keys(SETS).forEach((s) => { fit[s] = ridge(tr.X.map((r) => pick(r, SETS[s])), tr.y, lambda); });
      const lim = TF.limits(tr.y.map((v, k) => v / Math.max(TF.FLOOR, tr.X[k][0])));
      const wins = (a) => { const lo = pct(a, 0.001), hi = pct(a, 0.999); return a.map((v) => Math.max(lo, Math.min(hi, v))); };
      tr.y = wins(tr.y);
      const pred = (s, x, noFc) => { const v = noFc ? x.v.map((u, j) => (TF.FEATS[j].kind === 'future' ? 0 : u)) : x.v, c = fit[s]; return TF.clamp(x.q0, c[0] + pick(v, SETS[s]).reduce((a, u, j) => a + u * c[j + 1], 0), lim); };
      const err = { persist: [], slope: [], rain: [], full: [], fullNoFc: [], nwrfc: [], persistN: [], fullN: [], noFcN: [] }, rise = { persist: [], slope: [], rain: [], full: [], fullNoFc: [] }, rel = [], relS = [], rat = [], ratS = [], fall = [];
      const hiQ = pct(tr.X.map((r) => r[0]), 0.75);   // high flows (upper quarter of the wet season) for the recession floor
      te.forEach((s) => {
        const e = (v) => Math.abs(v - s.truth), pf = pred(set, s.x);
        err.persist.push(e(s.x.q0)); err.slope.push(e(pred('slope', s.x))); err.rain.push(e(pred('rain', s.x))); err.full.push(e(pred('full', s.x))); err.fullNoFc.push(e(pred(set, s.x, true)));
        (s.x.storm ? relS : rel).push((s.truth - pf) / s.x.base);   // actual − forecast: the band is v + band × base
        if (s.x.q0 >= hiQ) fall.push(Math.max(0, s.truth) / s.x.q0);   // how far a high inflow fell in L h: the band's recession floor
        (s.x.storm ? ratS : rat).push(Math.max(TF.FLOOR, s.truth) / Math.max(TF.FLOOR, pf));   // actual / forecast: the multiplicative band
        if (s.x.rising) { rise.persist.push(e(s.x.q0)); rise.slope.push(e(pred('slope', s.x))); rise.rain.push(e(pred('rain', s.x))); rise.full.push(e(pred('full', s.x))); rise.fullNoFc.push(e(pred(set, s.x, true))); }
        const nv = nwrfcAt(nw[code], s.t, L); if (nv != null) { err.nwrfc.push(e(nv)); err.persistN.push(e(s.x.q0)); err.fullN.push(e(pf)); err.noFcN.push(e(pred(set, s.x, true))); }
      });
      const M = (o) => { const r = {}; Object.keys(o).forEach((k) => { r[k] = r0(mean(o[k])); }); r.n = o.persist ? o.persist.length : 0; return r; };
      pr.score[L] = { all: M({ persist: err.persist, slope: err.slope, rain: err.rain, full: err.full, fullNoFc: err.fullNoFc }), rising: M(rise),
        nwrfc: err.nwrfc.length ? { n: err.nwrfc.length, nwrfc: r0(mean(err.nwrfc)), persist: r0(mean(err.persistN)), full: r0(mean(err.fullN)), fullNoFc: r0(mean(err.noFcN)) } : null };
      // live parameters: refit on all years
      const X = tr.X.concat(te.map((s) => s.x.v)), y = tr.y.concat(wins(te.map((s) => s.truth - s.x.q0)));
      const cs = ridge(X.map((r) => pick(r, SETS[set])), y, lambda), coef = [cs[0]].concat(TF.FEATS.map((f, j) => { const k = SETS[set].indexOf(j); return k >= 0 ? cs[k + 1] : 0; }));
      const ct = [fit[set][0]].concat(TF.FEATS.map((f, j) => { const k = SETS[set].indexOf(j); return k >= 0 ? fit[set][k + 1] : 0; }));   // fitted on the years before SPLIT only (replays of those years)
      pr.leads[L] = { coef: coef.map((v) => +v.toPrecision(5)), coefTrain: ct.map((v) => +v.toPrecision(5)), limTrain: lim.map((v) => +v.toFixed(3)), lim: TF.limits(y.map((v, k) => v / Math.max(TF.FLOOR, X[k][0]))).map((v) => +v.toFixed(3)),
        band: [+pct(rel, 0.1).toFixed(3), +pct(rel, 0.9).toFixed(3)], bandStorm: [+pct(relS, 0.1).toFixed(3), +pct(relS, 0.9).toFixed(3)],
        ratio: [+pct(rat, 0.1).toFixed(3), +pct(rat, 0.9).toFixed(3)], ratioStorm: [+pct(ratS, 0.1).toFixed(3), +pct(ratS, 0.9).toFixed(3)], floor: +pct(fall, 0.02).toFixed(3) };
    });
    // horizon: longest lead up to which the full fit beats persistence on the rising limbs and overall
    let h = 0;
    // Per-dam exception (HORIZON_RULE): a larger overall loss is accepted where the rising limbs clearly win (≥ 20 % better).
    const hr = HORIZON_RULE[code], tol = hr ? 1 + hr.maxOverallLoss : 1.05;
    for (const L of TF.LEADS) {
      const s = pr.score[L]; if (!s) break;
      const riseOk = s.rising[set] < s.rising.persist && s.rising.fullNoFc < s.rising.persist && (!hr || (s.rising[set] <= 0.8 * s.rising.persist && s.rising.fullNoFc <= 0.8 * s.rising.persist));
      // exception: the overall loss is judged on the run with the forecast inputs (live has them); the run without must still win the rising limbs by ≥ 20 %
      if (!riseOk || !(s.all[set] <= tol * s.all.persist) || (!hr && !(s.all.fullNoFc <= tol * s.all.persist))) break;
      h = L;
    }
    if (hr) pr.horizonRule = hr;
    pr.horizon = h;
    pr.ratio = mean(TF.LEADS.filter((L) => pr.score[L]).map((L) => pr.score[L].all[set] / pr.score[L].all.persist + pr.score[L].rising[set] / pr.score[L].rising.persist));
    return pr;
  };
  TF.CODES.forEach((code) => {
    // window: the longer horizon, then the lower mean error vs persistence (overall + rising limbs)
    const prs = [].concat.apply([], [3, 6, 12].map((W) => ['full', 'rain'].map((set) => fitDam(code, W, set)))).sort((a, b) => b.horizon - a.horizon || a.ratio - b.ratio), pr = prs[0], h = pr.horizon;
    pr.ratio = +pr.ratio.toFixed(3);
    out.projects[code] = pr;
    console.log(code + '  ' + pr.set + ' win ' + pr.win + ' (next ' + prs[1].horizon + ' h, ' + prs[1].ratio.toFixed(2) + ')  horizon ' + h + ' h  ' + TF.LEADS.map((L) => { const s = pr.score[L]; return s ? L + 'h ' + s.all.persist + '/' + s.all.full + ' r ' + s.rising.persist + '/' + s.rising.slope + '/' + s.rising.rain + '/' + s.rising.full + '/' + s.rising.fullNoFc : ''; }).join('  '));
  });
  if (argv.indexOf('--stdout') >= 0) console.log(JSON.stringify(out));
  else { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, 'params.json'), JSON.stringify(out) + '\n'); }
}
if (require.main === module) main();
module.exports = { ridge, nwrfcAt };
