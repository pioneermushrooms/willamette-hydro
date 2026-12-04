#!/usr/bin/env node
/*
 * Hindcast skill of the pool forecast (js/poolfc.js) on the real-data year (data/schedule/fixtures) ->
 * data/poolfc/skill.json: per project, lead (6, 24, 72, 120 h) and season (wet Nov–Mar, dry Apr–Oct):
 * n, MAE of the forecast, of "pool stays where it is" (flat) and of "the last-24-h ft/hr continues" (trend), and the
 * 10th / 90th percentiles of the forecast error (forecast − actual, ft) used as the band. Horizon (per season) = the
 * longest lead up to which the forecast does not lose to flat at any lead. Forecasts issued every 6 h; no NWRFC forecasts were archived,
 * so the inflow is the recession from recent inflow.
 *
 *   node scripts/poolfc-skill.js [--fixture FILE] [--stdout]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PF = require('../js/poolfc.js');
const EN = require('../js/schedule-engine.js');
const BT = require('./schedule-backtest.js');
const FX = require('./schedule-fixture.js');

const HOUR = 3600e3, DAY = 24 * HOUR, OUT = path.join(__dirname, '..', 'data', 'poolfc', 'skill.json');

function pct(a, p) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.max(0, Math.round(p * (b.length - 1))))]; }
function mae(a) { return a.length ? a.reduce((s, v) => s + Math.abs(v), 0) / a.length : null; }
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

function hindcast(fixtureFile, opts) {
  opts = opts || {};
  const doc = FX.load(fixtureFile), inp = BT.fromDoc(doc), at = BT.at;
  const dEnd = opts.end || doc.today - 8 * DAY, dStart = opts.start || dEnd - 364 * DAY, every = (opts.every || 6) * HOUR;
  const projects = {};
  for (const c of EN.ORDER) {
    const x = inp.data[c], acc = {};
    PF.LEADS.forEach((L) => { acc[L] = { all: { e: [], flat: [], trend: [] }, wet: { e: [], flat: [], trend: [] }, dry: { e: [], flat: [], trend: [] } }; });
    for (let t0 = dStart; t0 <= dEnd; t0 += every) {
      const e0 = at(x.elev, t0), eM = at(x.elev, t0 - DAY);
      if (e0 == null) continue;
      const fc = PF.project(c, t0, { rating: x.rating, pool: { t: t0, v: e0 }, out: x.out, inflow: x.inflow, fc: null, horizon: 120, step: 6 });
      if (!fc) continue;
      const sKey = PF.season(t0);
      PF.LEADS.forEach((L) => {
        const a = at(x.elev, t0 + L * HOUR), i = fc.t.indexOf(t0 + L * HOUR);
        if (a == null || i < 0) return;
        [acc[L].all, acc[L][sKey]].forEach((b) => { b.e.push(fc.v[i] - a); b.flat.push(e0 - a); if (eM != null) b.trend.push(e0 + (e0 - eM) / 24 * L - a); });
      });
    }
    const leads = {};
    PF.LEADS.forEach((L) => {
      leads[L] = {};
      ['all', 'wet', 'dry'].forEach((k) => { const b = acc[L][k]; leads[L][k] = { n: b.e.length, mae: r2(mae(b.e)), flat: r2(mae(b.flat)), trend: r2(mae(b.trend)), p10: r2(pct(b.e, 0.1)), p90: r2(pct(b.e, 0.9)) }; });
    });
    // Horizon per season: the longest lead up to which the forecast does not lose to persistence ("pool stays where it
    // is") at any lead (ties within 0.005 ft count as not losing). Re-regulating dams: the forecast IS persistence, 24 h.
    const horizon = {};
    ['all', 'wet', 'dry'].forEach((k) => {
      if (PF.HOLD[c]) { horizon[k] = 24; return; }
      let h = 0;
      for (const L of PF.LEADS) { const b = acc[L][k]; if (b.e.length && mae(b.e) <= mae(b.flat) + 0.005) h = L; else break; }
      horizon[k] = h;
    });
    projects[c] = { horizon, model: PF.HOLD[c] ? 'held (power pool)' : 'water balance, release held, recession inflow', leads };
  }
  return { generatedAt: new Date().toISOString(), period: new Date(dStart).toISOString().slice(0, 10) + ' to ' + new Date(dEnd).toISOString().slice(0, 10), every: (opts.every || 6) + ' h',
    note: 'Hindcast on the real-data fixture (CWMS 6-hour means). Errors are forecast − actual pool (ft); band = p10..p90. No NWRFC forecasts were archived: inflow here is the recession from recent inflow; the live forecast uses NWRFC where available.',
    leads: PF.LEADS, projects };
}

if (require.main === module) {
  const i = process.argv.indexOf('--fixture'), doc = hindcast(i > 0 ? process.argv[i + 1] : null);
  if (process.argv.includes('--stdout')) { console.log(JSON.stringify(doc, null, 1)); }
  else { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(doc) + '\n'); console.log('wrote ' + OUT); }
  console.log('code  horizon wet/dry | MAE ft model / flat / trend at 6, 24, 72, 120 h');
  Object.keys(doc.projects).forEach((c) => { const p = doc.projects[c]; console.log(c.padEnd(4) + ' ' + String(p.horizon.wet).padStart(4) + '/' + String(p.horizon.dry).padEnd(4) + ' h | ' + PF.LEADS.map((L) => { const a = p.leads[L].all; return L + 'h ' + a.mae + '/' + a.flat + '/' + a.trend; }).join('  ')); });
}
module.exports = { hindcast };
