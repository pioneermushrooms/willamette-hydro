#!/usr/bin/env node
/*
 * Ramp-rate audit: hours in the last year when a dam's release changed faster than the published ramp limits
 * (js/ramps.js ruleAt(code, t): the 2025 WFOP tables before 23 Feb 2026, the 2026 ones after; SEIS App. A).
 * FINDINGS TO CHECK, not determinations: the limits are for normal operation (flood-risk operations and emergencies
 * allow faster changes), the data are provisional, and hourly values hide the exact timing.
 *
 *   node scripts/ramp-audit.js [--codes HCR,DEX,…]   -> data/analysis/ramp-violations-2026.csv, stdout summary
 *
 * Inputs: data/alerts/year-fixture.json.gz (USACE hourly release / inflow, 2025-12-01 – 2026-12-01) and
 * data/usgs-hourly/ramp-<year>.json.gz (hourly means of the USGS gage height at each rule's gage).
 * Tests, per hour h (the change from h − 1 h to h):
 *   cfs/hr and % limits   the USACE hourly release; exceeded when |ΔQ| > limit × 1.10 + 10 cfs;
 *   ft/hr limits          the gage height at the rule's gage (hourly means of the 15-min values); exceeded when |ΔH|
 *                         > limit + 0.02 ft AND the release itself moved the same way by ≥ 5 % and ≥ 20 cfs over the
 *                         last 2 h (a rain-driven tributary rise below the dam is not the dam's);
 *   daily caps            over the last 24 h, in the low-flow regime: a fall of the gage height > the cap + 0.05 ft
 *                         (lesser of 1 ft or 50 %; DEX 0.5 ft), a release fall > 55 % (50 % + tolerance), an up-cap
 *                         where published (DEX 0.5 ft / day; HCR 0.5 ft / day under the 2025 WFOP); one per PT day.
 *   Day / night by sunrise / sunset (ramps.isDay); 1 Jan – 31 Mar the night rate all day (ramps.limit does both).
 *   Glitches: a single-hour value that jumps away and back (release by > 30 %, gage by > 0.3 ft) is dropped.
 *   Flood risk (labelled, kept apart): 'storm' = release and dam inflow both at or above the rule's high-flow threshold
 *   within the 24 h before; 'evacuation' = the pool more than 1 ft above the rule curve (flood storage being released;
 *   rule curve from data/ref/rule; for Dexter, Lookout Point's pool and curve).
 * Events: consecutive exceeding hours of the same dam, test and direction.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const RA = require('../js/ramps.js');
const HOUR = 3600e3, ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2), ci = argv.indexOf('--codes');
const CODES = ci >= 0 ? argv[ci + 1].split(',') : ['HCR', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'];
const STORE = { DEX: 'LOP' };   // the storage pool behind a re-regulating dam (flood-evacuation label)
// RFC 4180: quote a field holding a comma, quote or line break; double inner quotes
function csvField(v) { const t = v == null ? '' : String(v); return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }
const TOL = { frac: 1.10, cfsAbs: 10, ft: 0.02, dayFt: 0.05, dayFrac: 0.55, moveFrac: 0.05, moveCfs: 20 };

const pt = (t) => new Date(t - 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ');
// Drop one-hour spikes: a value far from both neighbours, which agree with each other.
function despike(a, rel, abs) {
  const out = a.slice();
  for (let k = 1; k + 1 < a.length; k++) {
    const p = a[k - 1], c = a[k], n = a[k + 1];
    if (p == null || c == null || n == null) continue;
    const big = (x, y) => (abs != null ? Math.abs(x - y) > abs : Math.abs(x - y) > rel * Math.max(1, Math.abs(y)));
    const agree = abs != null ? Math.abs(p - n) <= abs / 3 : Math.abs(p - n) <= 0.1 * Math.max(1, Math.abs(p));
    if (big(c, p) && big(c, n) && agree) out[k] = null;
  }
  return out;
}
function loadGages() {
  const g = {}, dir = path.join(ROOT, 'data', 'usgs-hourly');
  fs.readdirSync(dir).filter((f) => /^ramp-\d{4}\.json\.gz$/.test(f)).forEach((f) => {
    const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f))));
    Object.keys(d.sites).forEach((s) => { (g[s] = g[s] || []).push({ from: d.from, h: d.sites[s].h }); });
  });
  return g;
}
// Gage height on the fixture's hourly slots: slot k (the hour ending t0 + k h) = the USGS hourly mean of [t − 1 h, t).
function gageOn(parts, t0, n) {
  const out = new Array(n).fill(null);
  (parts || []).forEach((p) => { for (let k = 0; k < n; k++) { const j = Math.round((t0 + k * HOUR - HOUR - p.from) / HOUR); if (j >= 0 && j < p.h.length && p.h[j] != null) out[k] = p.h[j]; } });
  return out;
}

function audit(code, P, H, rc) {
  const n = P.out.length, t0 = P.t0, Q = despike(P.out, 0.3), I = P.in, G = H ? despike(H, null, 0.3) : null, hits = [];
  const rule = (t) => RA.ruleAt(code, t);
  // flood risk: release and inflow both ≥ the high-flow threshold at some hour in the last 24 h
  const fr = new Array(n).fill(false);
  for (let k = 0; k < n; k++) {
    const r = rule(t0 + k * HOUR); if (!r || !r.threshold) continue;
    for (let j = Math.max(0, k - 24); j <= k; j++) if (Q[j] != null && I[j] != null && Q[j] >= r.threshold && I[j] >= r.threshold) { fr[k] = 'storm'; break; }
    if (!fr[k] && rc && P.elev && P.elev[k] != null) { const rv = ruleAtT(rc, t0 + k * HOUR); if (rv != null && P.elev[k] > rv + 1) fr[k] = 'evacuation'; }
  }
  for (let k = 1; k < n; k++) {
    const t = t0 + k * HOUR, q0 = Q[k - 1], q1 = Q[k];
    if (q0 == null || q1 == null) continue;
    const r = rule(t); if (!r || r.unrestricted) continue;
    const moved = (dir) => { const qa = Q[Math.max(0, k - 2)] != null ? Q[Math.max(0, k - 2)] : q0, d = q1 - qa; return (dir === 'up' ? d > 0 : d < 0) && Math.abs(d) >= Math.max(TOL.moveCfs, TOL.moveFrac * qa); };
    ['up', 'down'].forEach((dir) => {
      const L = RA.limit(code, q0, dir, t, null);
      if (!L || !L.band || L.unrestricted) return;
      const unit = L.band[2], val = L.band[1], night = L.night != null ? L.night : !RA.isDay(t), dn = !night ? 'day' : RA.isDay(t) ? 'day (night rate, 1 Jan – 31 Mar)' : 'night';
      let rate = null, lim = null, over = false;
      if (unit === 'ft') {
        if (!G || G[k] == null || G[k - 1] == null) return;
        const dh = G[k] - G[k - 1];
        if (dir === 'up' ? dh <= 0 : dh >= 0) return;
        rate = Math.abs(dh); lim = val; over = rate > val + TOL.ft && moved(dir);
      } else {
        const dq = q1 - q0;
        if (dir === 'up' ? dq <= 0 : dq >= 0) return;
        lim = unit === 'frac' ? val * q0 : val;
        if (dir === 'down') lim = Math.min(lim, 0.5 * q0);
        rate = Math.abs(dq); over = rate > lim * TOL.frac + TOL.cfsAbs;
      }
      if (over) hits.push({ code, k, t, test: 'hourly', dir, unit: unit === 'ft' ? 'ft/hr' : 'cfs/hr', rate, lim, from: q0, to: q1, night: dn, regime: L.regime, rule: (r.cite || '') + (unit === 'frac' ? ' (' + Math.round(val * 100) + ' %/hr)' : ''), flood: fr[k] });
    });
    // daily caps (low-flow regime, 24 h back)
    if (k >= 24 && Q[k - 24] != null) {
      const qa = Q[k - 24], ra = rule(t), low = ra.low || {}, regimeLow = !ra.high || qa < ra.threshold;
      if (!regimeLow) continue;
      const ga = G ? G[k - 24] : null, gb = G ? G[k] : null;
      if (low.downDayFt != null && ga != null && gb != null && q1 < qa) {
        const cap = Math.min(low.downDayFt, code === 'DEX' ? 0.5 : low.downDayFt);
        if (ga - gb > cap + TOL.dayFt) hits.push({ code, k, t, test: 'daily', dir: 'down', unit: 'ft/24h', rate: ga - gb, lim: cap, from: qa, to: q1, night: null, regime: 'low', rule: (ra.cite || '') + ' daily', flood: fr[k] });
      }
      if (low.downDayFrac != null && q1 < (1 - TOL.dayFrac) * qa) hits.push({ code, k, t, test: 'daily', dir: 'down', unit: '%/24h', rate: (qa - q1) / qa * 100, lim: low.downDayFrac * 100, from: qa, to: q1, night: null, regime: 'low', rule: (ra.cite || '') + ' daily', flood: fr[k] });
      if (low.upDayFt != null && ga != null && gb != null && q1 > qa && gb - ga > low.upDayFt + TOL.dayFt) hits.push({ code, k, t, test: 'daily', dir: 'up', unit: 'ft/24h', rate: gb - ga, lim: low.upDayFt, from: qa, to: q1, night: null, regime: 'low', rule: (ra.cite || '') + ' daily', flood: fr[k] });
    }
  }
  return hits;
}
// Consecutive hours of the same test / direction / unit -> events; daily hits: one per PT day.
// Rule curve (daily) at t, linear between days; null outside.
function ruleAtT(rc, t) {
  for (let i = 1; i < rc.t.length; i++) if (rc.t[i] >= t) { const f = (t - rc.t[i - 1]) / (rc.t[i] - rc.t[i - 1]); return rc.v[i - 1] + f * (rc.v[i] - rc.v[i - 1]); }
  return null;
}
function events(hits) {
  const ev = [], seen = {};
  hits.forEach((h) => {
    if (h.test === 'daily') {
      const key = h.code + h.dir + h.unit + pt(h.t).slice(0, 10);
      if (seen[key]) { const e = seen[key]; if (h.rate > e.maxRate) { e.maxRate = h.rate; e.worstT = h.t; } e.hours++; return; }
      const e = { code: h.code, test: 'daily', dir: h.dir, unit: h.unit, start: h.t, end: h.t, hours: 1, from: h.from, to: h.to, maxRate: h.rate, lim: h.lim, worstT: h.t, night: null, regime: h.regime, rule: h.rule, flood: h.flood };
      seen[key] = e; ev.push(e); return;
    }
    const last = ev.filter((e) => e.code === h.code && e.test === 'hourly' && e.dir === h.dir && e.unit === h.unit).pop();
    if (last && h.t - last.end === HOUR) { last.end = h.t; last.hours++; last.to = h.to; last.flood = last.flood || h.flood; if (h.rate / h.lim > last.maxRate / last.lim) { last.maxRate = h.rate; last.lim = h.lim; last.worstT = h.t; last.night = h.night; last.rule = h.rule; } return; }
    ev.push({ code: h.code, test: 'hourly', dir: h.dir, unit: h.unit, start: h.t, end: h.t, hours: 1, from: h.from, to: h.to, maxRate: h.rate, lim: h.lim, worstT: h.t, night: h.night, regime: h.regime, rule: h.rule, flood: h.flood });
  });
  return ev;
}

function main() {
  const fx = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'alerts', 'year-fixture.json.gz'))));
  const gages = loadGages(), all = [];
  CODES.forEach((c) => {
    const P = fx.projects[c], r = RA.ruleAt(c, null); if (!P) return;
    const G = r && r.gage ? gageOn(gages[r.gage], P.t0, P.out.length) : null;
    // flood storage: Dexter re-regulates Lookout Point, so LOP's pool against LOP's rule curve says whether it is evacuating
    const sc = STORE[c] || c, SP = fx.projects[sc];
    let rc = null; try { rc = require('../js/ref.js').ruleWindow(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ref', 'rule', sc + '.json'), 'utf8')).data, P.t0 - 86400e3, P.t0 + (P.out.length + 24) * HOUR); } catch (e) { rc = null; }
    all.push(...events(audit(c, Object.assign({}, P, { elev: SP ? SP.elev : P.elev }), G, rc)));
  });
  const r1 = (v, d) => (v == null ? '' : (Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).toString());
  const head = 'dam,test,direction,start_pt,end_pt,hours,from_cfs,to_cfs,worst_pt,worst_rate,limit,unit,ratio,day_night,regime,flood_risk,rule';
  const rows = all.map((e) => [e.code, e.test, e.dir, pt(e.start), pt(e.end), e.hours, Math.round(e.from), Math.round(e.to), pt(e.worstT), r1(e.maxRate, e.unit.indexOf('ft') === 0 ? 2 : 0), r1(e.lim, e.unit.indexOf('ft') === 0 ? 2 : 0), e.unit, r1(e.maxRate / e.lim, 2),
    e.night == null ? '' : e.night, e.regime, e.flood || 'no', e.rule].map(csvField).join(','));
  const dir = path.join(ROOT, 'data', 'analysis'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ramp-violations-2026.csv'), head + '\n' + rows.join('\n') + '\n');
  CODES.forEach((c) => {
    const e = all.filter((x) => x.code === c), norm = e.filter((x) => !x.flood), hr = norm.filter((x) => x.test === 'hourly'), dy = norm.filter((x) => x.test === 'daily');
    const worst = hr.slice().sort((a, b) => b.maxRate / b.lim - a.maxRate / a.lim)[0];
    console.log(c.padEnd(4) + ' hourly events ' + hr.length + ' (' + hr.reduce((s, x) => s + x.hours, 0) + ' h; up ' + hr.filter((x) => x.dir === 'up').length + ', down ' + hr.filter((x) => x.dir === 'down').length + ')  daily ' + dy.length + '  flood-risk events ' + (e.length - norm.length) +
      (worst ? '  worst ' + pt(worst.worstT) + ' ' + worst.dir + ' ' + Math.round(worst.from) + '→' + Math.round(worst.to) + ' cfs, ' + r1(worst.maxRate, worst.unit === 'ft/hr' ? 2 : 0) + ' vs ' + r1(worst.lim, worst.unit === 'ft/hr' ? 2 : 0) + ' ' + worst.unit + ' (' + worst.night + ', ' + worst.rule + ')' : ''));
  });
}
if (require.main === module) main();
module.exports = { csvField, despike, audit, events, gageOn, ruleAtT, TOL };
