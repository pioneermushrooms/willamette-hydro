#!/usr/bin/env node
/*
 * Backtest of the ramp-limit alert (scripts/alerts-ramp.js) over the ramp-audit year: the same detection on the whole
 * year of 15-min USACE release and USGS gage data, then the live once-per-event rule. Alerts a month per dam.
 *   node scripts/alerts-ramp-backtest.js      -> data/alerts/ramp-backtest.json, stdout table
 * Inputs: data/analysis/ramp-raw.json.gz (scripts/ramp-raw.js: every 15-min CWMS release and USGS flow / gage height
 * at the gage below each dam) and data/alerts/year-fixture.json.gz (hourly inflow and pool, for ramps.period(); the rule curve stands in for the governing target, whose history is not kept).
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const AR = require('./alerts-ramp.js');
const MIN = 60e3, STEP = 15 * MIN, HOUR = 3600e3, ROOT = path.join(__dirname, '..');
const GAGE = { HCR: '14145500', DEX: '14150000', FAL: '14151000', COT: '14153500', DOR: '14155500', CGR: '14159500', BLU: '14162200', FRN: '14169000' };
const month = (t) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' }).format(new Date(t));

// Raw { t: [min since rawFrom], v } -> { t: [ms], v }.
const ms = (s, rawFrom) => (s ? { t: s.t.map((m) => rawFrom + m * MIN), v: s.v } : null);
// Hourly fixture values (slot k = t0 + k h) held over the 4 grid steps up to each hour.
function holdHourly(a, t0, from, n) {
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i++) { const k = Math.ceil((from + i * STEP - t0) / HOUR); if (k >= 0 && k < a.length) out[i] = a[k]; }
  return out;
}

// The live rule on a whole year of events: per dam / test / direction / unit, an event is sent when it starts more
// than 1 h after the last one seen ended, has a verified step in the low-flow period, and no high-period step. Pure.
function alerts(evs) {
  const seen = {}, out = [];
  evs.slice().sort((a, b) => a.start - b.start).forEach((e) => {
    const sub = e.code + '|' + e.test + '|' + e.dir + '|' + e.unit, prev = seen[sub], fresh = prev == null || e.start > prev + HOUR;
    seen[sub] = prev == null ? e.end : Math.max(prev, e.end);
    if (fresh && e.worst && !e.flood) out.push(e);
  });
  return out;
}

function main() {
  const R = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'analysis', 'ramp-raw.json.gz'))));
  const fx = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data', 'alerts', 'year-fixture.json.gz'))));
  // the span both inputs cover (the fixture rolls forward each January; the raw file is fixed)
  const from = Math.max(fx.from, R.from), to = Math.min(fx.to, R.to), n = Math.round((to - from) / STEP), months = Math.round((to - from) / (30.44 * 864e5) * 10) / 10;
  const REF = require('../js/ref.js'), out = { from: new Date(from).toISOString(), to: new Date(to).toISOString(), months, note: 'Ramp-limit alert backtest (scripts/alerts-ramp-backtest.js): confirmed (USGS) and sustained (2 h) exceedances in the low-flow period (ramps.period, rule curve as the target), once per event.', projects: {} };
  AR.DAMS.forEach((c) => {
    const g = R.usgs[GAGE[c]] || {}, P = fx.projects[c], sc = require('../js/ramps.js').POOL_OF[c] || c, S = fx.projects[sc];
    const D = { from, n, Qc: AR.median3(AR.grid(ms(R.cwms[c], R.from), from, n)), Qu: AR.median3(AR.grid(ms(g.q, R.from), from, n)), Hu: AR.median3(AR.grid(ms(g.h, R.from), from, n)) };
    let rc = null; try { rc = REF.ruleWindow(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ref', 'rule', sc + '.json'), 'utf8')).data, from - 864e5, to + 864e5); } catch (e) { rc = null; }
    const elev = { t: S.elev.map((_, k) => S.t0 + k * HOUR), v: S.elev };
    const fl = AR.periodFn(c, D, holdHourly(P.in, P.t0, from, n), elev, rc);
    const evs = AR.events(AR.scan(c, D, fl)), sent = alerts(evs), byMonth = {};
    sent.forEach((e) => { const m = month(e.worst.t); byMonth[m] = (byMonth[m] || 0) + 1; });
    out.projects[c] = { alerts: sent.length, perMonth: Math.round(sent.length / months * 10) / 10, byMonth,
      examples: sent.slice().sort((a, b) => b.worst.rate / b.worst.lim - a.worst.rate / a.worst.lim).slice(0, 3).map((e) => AR.message(c, e).message.replace(/\n/g, ' · ') + ' · ' + new Date(e.worst.t).toISOString().slice(0, 10)) };
    console.log(c.padEnd(4), String(sent.length).padStart(3), 'alerts', String(out.projects[c].perMonth).padStart(4), '/mo', JSON.stringify(byMonth));
  });
  fs.writeFileSync(path.join(ROOT, 'data', 'alerts', 'ramp-backtest.json'), JSON.stringify(out, null, 1) + '\n');
  return out;
}

if (require.main === module) main();
module.exports = { alerts, holdHourly };
