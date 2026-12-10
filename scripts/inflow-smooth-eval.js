#!/usr/bin/env node
/*
 * Scores inflow estimates at the small / shallow pools for a year (Dec 2025 – Nov 2026) against gauged inflow:
 *   current     USACE 6-h computed inflow (hourly mean, as the site uses it)          data/alerts/year-fixture.json.gz
 *   usaceDaily  USACE daily computed inflow (<P>.Flow-In.Ave.~1Day.1Day…)              data/inflowcheck/ref-2026.json.gz
 *   medianN     rolling median of `current` over the last N h                           js/inflowsmooth.js
 *   mbN         outflow + least-squares storage slope over the last N h                 js/inflowsmooth.js (ratings: data/ref)
 * Reference (daily means, PST days): USGS gauges above the reservoir scaled by drainage area (Fern Ridge: 89 of 252 sq mi,
 * a weak reference), Big Cliff: Detroit's release (USACE).
 * Metrics per method: MAE and bias of daily means vs the reference, correlation, share of negative hours, median |hour-to-
 * hour change| (noise). Writes data/inflowcheck/eval-2026.json and prints a table.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const S = require('../js/inflowsmooth.js'), REF = require('../js/ref.js');
const HOUR = 3600e3, PST = 8 * HOUR;
const ROOT = path.join(__dirname, '..');
const gz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, f))).toString());

// Reference inflow per project: gauges above the pool × area scale, or an upstream dam's release.
const REFS = {
  FRN: { sites: ['14166500'], scale: 252 / 89.3 },
  COT: { sites: ['14152500'], scale: 104 / 72.1 },
  DOR: { sites: ['14154500'], scale: 265 / 211 },
  BCL: { dam: 'DET' },
  BLU: { sites: ['14161500'], scale: 88 / 24.1 },        // weak: Lookout Creek only (Blue R 14161100 has no daily flow)
  FAL: { sites: ['14150250'], scale: 184 / 29.8 },       // weak: Fall Cr above Tiller Cr only (14150290 has no daily flow)
  CGR: { sites: ['14159200'], scale: 208 / 160 }
};
const METHODS = ['current', 'usaceDaily', 'median6', 'median12', 'median24', 'mb6', 'mb9', 'mb12', 'mb24'];

const dayKey = (t) => new Date(t - PST).toISOString().slice(0, 10);
function dailyMean(s) { const by = {}; s.t.forEach((t, i) => { const k = dayKey(t - 1), b = by[k] || (by[k] = [0, 0]); b[0] += s.v[i]; b[1]++; }); const o = {}; Object.keys(by).forEach((k) => { if (by[k][1] >= 18) o[k] = by[k][0] / by[k][1]; }); return o; }
function arr2ser(t0, a) { const s = { t: [], v: [] }; a.forEach((v, i) => { if (v != null) { s.t.push(t0 + i * HOUR); s.v.push(v); } }); return s; }
function stats(est, ref) {
  const ks = Object.keys(ref).filter((k) => est[k] != null);
  if (ks.length < 30) return null;
  let ae = 0, b = 0, mx = 0, my = 0;
  ks.forEach((k) => { ae += Math.abs(est[k] - ref[k]); b += est[k] - ref[k]; mx += est[k]; my += ref[k]; });
  mx /= ks.length; my /= ks.length;
  let sxy = 0, sxx = 0, syy = 0;
  ks.forEach((k) => { sxy += (est[k] - mx) * (ref[k] - my); sxx += (est[k] - mx) ** 2; syy += (ref[k] - my) ** 2; });
  return { days: ks.length, mae: Math.round(ae / ks.length), bias: Math.round(b / ks.length), r: +(sxy / Math.sqrt(sxx * syy)).toFixed(3), refMean: Math.round(my) };
}
function noise(s) {
  const d = []; for (let i = 1; i < s.t.length; i++) if (s.t[i] - s.t[i - 1] === HOUR) d.push(Math.abs(s.v[i] - s.v[i - 1]));
  d.sort((a, b) => a - b); return d.length ? Math.round(d[d.length >> 1]) : null;
}

function evaluate() {
  const fx = gz('data/alerts/year-fixture.json.gz'), rf = gz('data/inflowcheck/ref-2026.json.gz'), res = { generated: Date.now(), from: fx.from, to: fx.to, projects: {} };
  Object.keys(REFS).forEach((code) => {
    const p = fx.projects[code], R = REFS[code];
    if (!p) return;
    const rtFile = path.join(ROOT, 'data', 'ref', REF.ratingFile(code + '.Elev-Forebay;Stor.Standard.CENWP')), rt = fs.existsSync(rtFile) ? JSON.parse(fs.readFileSync(rtFile, 'utf8')).data : null;
    // Reference daily inflow.
    let ref = {};
    if (R.dam) ref = dailyMean(arr2ser(fx.projects[R.dam].t0, fx.projects[R.dam].out));
    else {
      const days = {};
      R.sites.forEach((s) => Object.keys(rf.usgs[s] || {}).forEach((k) => { (days[k] = days[k] || []).push(rf.usgs[s][k]); }));
      Object.keys(days).forEach((k) => { if (days[k].length === R.sites.length) ref[k] = days[k].reduce((a, b) => a + b, 0) * R.scale; });
    }
    const cur = arr2ser(p.t0, p.in), out = arr2ser(p.t0, p.out), elev = arr2ser(p.t0, p.elev), n = p.out.length, ser = {};
    // Index-based windows keep this fast: each call sees only the last 25 hourly points.
    const slice = (s, i, k) => { const a = p.t0 + (i - k) * HOUR, b = p.t0 + i * HOUR; const o = { t: [], v: [] }; for (let j = 0; j < s.t.length; j++) { if (s.t[j] > b) break; if (s.t[j] > a) { o.t.push(s.t[j]); o.v.push(s.v[j]); } } return o; };
    const idx = (s) => { const m = {}; s.t.forEach((t, j) => { m[Math.round((t - p.t0) / HOUR)] = j; }); return m; };
    const ic = idx(cur), io = idx(out), ie = idx(elev);
    const near = (s, ii, i, k) => { const o = { t: [], v: [] }; for (let h = i - k + 1; h <= i; h++) { const j = ii[h]; if (j != null) { o.t.push(s.t[j]); o.v.push(s.v[j]); } } return o; };
    ser.current = cur;
    [6, 12, 24].forEach((k) => { ser['median' + k] = { t: [], v: [] }; for (let i = 0; i < n; i++) { const t = p.t0 + i * HOUR, v = S.median(near(cur, ic, i, k), t, k); if (v != null) { ser['median' + k].t.push(t); ser['median' + k].v.push(v); } } });
    [6, 9, 12, 24].forEach((k) => { ser['mb' + k] = { t: [], v: [] }; if (!rt) return; for (let i = 0; i < n; i++) { const t = p.t0 + i * HOUR, v = S.massBalance(near(out, io, i, k), near(elev, ie, i, k + 1), rt, t, k); if (v != null) { ser['mb' + k].t.push(t); ser['mb' + k].v.push(v); } } });
    const o = { ref: R.dam ? R.dam + ' release' : 'USGS ' + R.sites.join('+') + ' × ' + R.scale.toFixed(2), rating: !!rt, methods: {} };
    METHODS.forEach((m) => {
      if (m === 'usaceDaily') { const u = rf.usaceDaily[code]; if (u) { const st = stats(u.days, ref); const vals = Object.values(u.days); o.methods[m] = st && Object.assign(st, { negDays: +(vals.filter((v) => v < 0).length / vals.length).toFixed(3), series: u.name }); } return; }
      const s = ser[m]; if (!s || !s.t.length) return;
      const st = stats(dailyMean(s), ref);
      if (st) o.methods[m] = Object.assign(st, { negHours: +(s.v.filter((v) => v < 0).length / s.v.length).toFixed(3), noise: noise(s), hours: s.t.length });
    });
    res.projects[code] = o;
  });
  return res;
}

if (require.main === module) {
  const r = evaluate();
  fs.writeFileSync(path.join(ROOT, 'data', 'inflowcheck', 'eval-2026.json'), JSON.stringify(r, null, 1) + '\n');
  Object.keys(r.projects).forEach((c) => {
    const o = r.projects[c];
    console.log('\n' + c + ' (reference: ' + o.ref + ')');
    console.log('  method       days   MAE  bias     r  neg%  noise');
    Object.keys(o.methods).forEach((m) => { const x = o.methods[m]; if (!x) return; console.log('  ' + m.padEnd(11) + String(x.days).padStart(5) + String(x.mae).padStart(6) + String(x.bias).padStart(6) + String(x.r).padStart(7) + String(((x.negHours != null ? x.negHours : x.negDays) * 100).toFixed(1)).padStart(6) + String(x.noise == null ? '—' : x.noise).padStart(7)); });
  });
}
module.exports = { evaluate, REFS, METHODS };
