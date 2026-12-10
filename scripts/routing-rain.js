#!/usr/bin/env node
/*
 * Rain-scaled local inflow for forward routes (js/routing.js route(…, { rain })): the route with the local inflow persisted
 * is corrected, per gauge and lead hour, by a linear fit on basin rain:
 *   correction(h) = b0 + b1 · rain forecast over (t0, t0 + h] + b2 · rain past 24 h + b3 · rain past 72 h + b4 · local-inflow change over the past 24 h
 * Rain: data/poolfc/rain-fixture.json.gz (Open-Meteo, per dam basin, 6-h steps): the forecast as issued 1 day before its
 * valid time (p1) for the first 24 h of lead, 2 days before (p2) beyond — never newer than the issue time allows; past
 * rain from ERA5 (else lead-0). Local areas use the nearby dam basins (LOCAL_BASINS).
 * The fixture covers one year (the routing hold-out), so the fit is cross-validated: leave one month out.
 *   node scripts/routing-rain.js   -> data/routing/rain.json (coefficients fitted on all months + CV skill)
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const RT = require('../js/routing.js');
const DIR = path.join(__dirname, '..', 'data', 'routing'), HOUR = 3600e3;
const LEADS = [6, 12, 24, 48];
const LOCAL_BASINS = {
  '14152000': ['LOP', 'DEX', 'FAL'], '14157500': ['COT', 'DOR'], '14162500': ['CGR', 'BLU'], '14165500': ['CGR', 'BLU'],
  '14158050': ['LOP', 'DEX', 'FAL', 'COT', 'DOR'], '14166000': ['LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'],
  '14183000': ['DET', 'BCL'], '14187500': ['FOS', 'GPR'], '14189000': ['DET', 'BCL', 'FOS', 'GPR'],
  '14171600': ['FRN', 'LOP', 'CGR', 'BLU'], '14174000': ['FRN', 'FOS', 'GPR'], '14191000': ['FRN', 'DET', 'BCL', 'FOS', 'GPR']
};
const NODES = RT.NETWORK.nodes.map((n) => n.site), SRCS = [];
RT.NETWORK.nodes.forEach((n) => n.inputs.forEach((i) => { if (NODES.indexOf(i) < 0 && SRCS.indexOf(i) < 0) SRCS.push(i); }));
const RELS = SRCS.filter((s) => RT.TRIBUTARIES.indexOf(s) < 0), TRIBS = SRCS.filter((s) => RT.TRIBUTARIES.indexOf(s) >= 0);
const OBS = NODES.filter((s) => s !== '14158050');
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// Basin-mean rain (in) between a and b (ms) from 6-h steps; `lead` picks the forecast vintage for each step.
function rainSum(R, codes, a, b, vintage) {
  let tot = 0, n = 0;
  codes.forEach((c) => {
    const d = R[c]; if (!d) return;
    let s = 0;
    const k0 = Math.max(0, Math.floor((a - d.t0) / d.step) - 1), k1 = Math.min(d.p1.length - 1, Math.ceil((b - d.t0) / d.step) + 1);
    for (let k = k0; k <= k1; k++) {
      const ts = d.t0 + k * d.step, te = ts + d.step, ov = Math.max(0, Math.min(te, b) - Math.max(ts, a)) / d.step;
      if (!ov) continue;
      const key = vintage(te), v = key === 'past' ? (d.era5 && d.era5[k] != null ? d.era5[k] : d.p0[k]) : d[key][k];
      s += (v || 0) * ov;
    }
    tot += s; n++;
  });
  return n ? tot / n : null;
}

function series(F, site, a, b, arr) { const q = arr || (F.sites[site] && F.sites[site].q) || []; const t = [], v = []; for (let k = Math.max(0, a); k < Math.min(q.length, b); k++) if (q[k] != null) { t.push(F.from + k * HOUR); v.push(q[k]); } return { t, v }; }

// Rows per issue time: for each site and lead, the persisted-route error (obs − route) and the features.
function rows(F, P, R, ratings, eugQ) {
  const rs = R.LOP, from = Math.max(rs.t0 + 4 * 864e5, F.from), to = Math.min(rs.t0 + rs.p1.length * rs.step, F.from + F.hours * HOUR) - 49 * HOUR, out = [];
  const truthOf = (s) => (s === '14158050' ? eugQ : F.sites[s].q);
  for (let t0 = Math.ceil(from / (6 * HOUR)) * 6 * HOUR; t0 < to; t0 += 6 * HOUR) {
    const k0 = Math.round((t0 - F.from) / HOUR), mk = (tt) => { const rel = {}, obs = {}; RELS.forEach((s) => { rel[s] = series(F, s, k0 - 96, k0 + 48); }); TRIBS.forEach((s) => { rel[s] = series(F, s, k0 - 96, k0 - tt); }); OBS.forEach((s) => { obs[s] = series(F, s, k0 - 96, k0 - tt); }); obs['14158050'] = series(F, '14158050', k0 - 96, k0 - tt, eugQ); return { rel, obs }; };
    const a = mk(0), now = RT.route(null, a.rel, t0, 48, { observed: a.obs, params: P, ratings });
    const b = mk(24), then = RT.route(null, b.rel, t0 - 24 * HOUR, 24, { observed: b.obs, params: P, ratings });
    Object.keys(LOCAL_BASINS).forEach((s) => {
      const r = now[s], truth = truthOf(s); if (!r || !then[s] || !truth) return;
      const codes = LOCAL_BASINS[s], past24 = rainSum(R, codes, t0 - 24 * HOUR, t0, () => 'past'), past72 = rainSum(R, codes, t0 - 72 * HOUR, t0, () => 'past');
      // hourly basin rain from 10 days before t0 to t0 + 48 h: past = reanalysis, ahead = the forecast vintage allowed
      const rain = [];
      for (let j = -240; j < 48; j++) { const a0 = t0 + j * HOUR; rain.push(rainSum(R, codes, a0, a0 + HOUR, j < 0 ? () => 'past' : (te) => (te - t0 <= 24 * HOUR ? 'p1' : 'p2')) || 0); }
      LEADS.forEach((h) => {
        const o = truth[k0 + h - 1]; if (o == null) return;
        out.push({ t0, month: new Date(t0).toISOString().slice(0, 7), site: s, h, y: o - r.q[h - 1], rain, wet: past24 + rainSum(R, codes, t0, t0 + 24 * HOUR, () => 'p1') >= 0.25 });
      });
    });
  }
  return out;
}

// Change in rain-driven local flow between t0 and t0 + h for a unit response of mean lag T (2 reservoirs):
// Σ rain(τ) · [u(t0 + h − τ) − u(t0 − τ)]  (in·h⁻¹ units; × the fitted cfs-per-inch coefficient).
const feature = (rain, h, T) => RT.rainFeature(rain, h, T);   // shared with js/routing.js (route … { rain })
const TS = [3, 6, 12, 18, 24, 36, 48];
// Rows with x = [fast term (lag Tf), slow term (lag 4·Tf)].
const withX = (rs, T) => rs.map((r) => Object.assign({}, r, { x: [feature(r.rain, r.h, T), feature(r.rain, r.h, 4 * T)] }));

// Least squares (normal equations, small ridge) -> coefficients.
function lsq(rs) {
  const m = rs[0].x.length, A = [], b = new Array(m).fill(0);
  for (let i = 0; i < m; i++) A.push(new Array(m).fill(0));
  rs.forEach((r) => { for (let i = 0; i < m; i++) { b[i] += r.x[i] * r.y; for (let j = 0; j < m; j++) A[i][j] += r.x[i] * r.x[j]; } });
  for (let i = 0; i < m; i++) A[i][i] += 1e-6 * A[i][i] + 1e-9;
  // Gaussian elimination
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let c = 0; c < m; c++) {
    let p = c; for (let r = c + 1; r < m; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) continue;
    for (let r = 0; r < m; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= m; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[m] / row[i]));
}
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
// Least absolute deviations by iteratively reweighted least squares: the correction stays near zero on dry hours.
function lad(rs) {
  let c = lsq(rs);
  for (let it = 0; it < 25; it++) {
    const w = rs.map((r) => 1 / Math.max(20, Math.abs(r.y - dot(c, r.x))));
    c = lsq(rs.map((r, i) => ({ y: r.y * Math.sqrt(w[i]), x: r.x.map((v) => v * Math.sqrt(w[i])) })));
  }
  return c;
}

function main() {
  const F = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'hourly.json.gz'))));
  const R = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'rain-fixture.json.gz'))));
  const P = JSON.parse(fs.readFileSync(path.join(DIR, 'params.json'), 'utf8')), ratings = JSON.parse(fs.readFileSync(path.join(DIR, 'ratings.json'), 'utf8'));
  const er = ratings.sites['14158050'], hE = F.sites['14158050'].h, eugQ = hE.map((h) => (h == null ? null : Math.round(RT.interp(er.h, er.q, h))));
  const all = rows(F, P, R, ratings, eugQ), months = Array.from(new Set(all.map((r) => r.month))).sort();
  const res = { note: 'Rain correction of the persisted-local route (scripts/routing-rain.js): coef [b0, b1 rain ahead in, b2 rain past 24 h in, b3 past 72 h in, b4 local change past 24 h cfs] per site and lead h; skill from leave-one-month-out cross-validation over ' + months[0] + '–' + months[months.length - 1] + '.', generated: new Date().toISOString().slice(0, 10), basins: LOCAL_BASINS, sites: {} };
  Object.keys(LOCAL_BASINS).forEach((s) => {
    res.sites[s] = { coef: {}, mae: {}, maeWet: {} };
    LEADS.forEach((h) => {
      const rs = all.filter((r) => r.site === s && r.h === h); if (rs.length < 100) return;
      const ePers = [], eRain = [], wP = [], wR = [], sP = [], sR = [], byT = {};
      TS.forEach((T) => { byT[T] = withX(rs, T); });
      const best = (idx) => { let b = null; TS.forEach((T) => { const tr = byT[T].filter((_, i) => idx(i)), c = lad(tr), e = mean(tr.map((r) => Math.abs(r.y - dot(c, r.x)))); if (!b || e < b.e) b = { T, c, e }; }); return b; };
      months.forEach((m) => {
        const inTr = (i) => rs[i].month !== m; if (!rs.some((r) => r.month === m)) return;
        const b = best(inTr);
        byT[b.T].forEach((r, i) => { if (inTr(i)) return; const p = Math.abs(r.y), q = Math.abs(r.y - dot(b.c, r.x)); ePers.push(p); eRain.push(q); sP.push(p * p); sR.push(q * q); if (r.wet) { wP.push(p); wR.push(q); } });
      });
      const fin = best(() => true), c = fin.c;
      res.sites[s].lagH = res.sites[s].lagH || {}; res.sites[s].lagH[h] = fin.T;
      res.sites[s].coef[h] = c.map((v) => Math.round(v * 10) / 10);
      res.sites[s].mae[h] = { persisted: Math.round(mean(ePers)), rain: Math.round(mean(eRain)), n: ePers.length };
      res.sites[s].rmse = res.sites[s].rmse || {}; res.sites[s].rmse[h] = { persisted: Math.round(Math.sqrt(mean(sP))), rain: Math.round(Math.sqrt(mean(sR))) };
      res.sites[s].maeWet[h] = wP.length ? { persisted: Math.round(mean(wP)), rain: Math.round(mean(wR)), n: wP.length } : null;
    });
  });
  fs.writeFileSync(path.join(DIR, 'rain.json'), JSON.stringify(res, null, 1) + '\n');
  return res;
}
if (require.main === module) {
  const r = main();
  Object.keys(r.sites).forEach((s) => console.log(s, RT.SITES[s], LEADS.map((h) => { const m = r.sites[s].mae[h], w = r.sites[s].maeWet[h]; const q = r.sites[s].rmse[h]; return h + 'h ' + (m ? m.persisted + '→' + m.rain + ' rmse ' + q.persisted + '→' + q.rain : '-') + (w ? ' (wet ' + w.persisted + '→' + w.rain + ', n ' + w.n + ')' : ''); }).join(' | ')));
}
module.exports = { rainSum, lsq, lad, main, LOCAL_BASINS, rows, withX, feature, dot };
