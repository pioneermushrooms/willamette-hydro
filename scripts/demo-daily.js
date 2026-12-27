#!/usr/bin/env node
/*
 * Daily rows for the Power BI demo (demo/powerbi): the 12-year replay of the schedule in its default operable mode,
 * forecasts as issued (the "gefsop" variant of scripts/schedule-scorecard.js), kept day by day instead of summed.
 *
 *   node scripts/demo-daily.js run --years 2015-2017 --out FILE   one worker (about 2–3 min per year)
 *   node scripts/demo-daily.js all [--jobs 4]                     every year 2015–2026 in parallel -> .cache/demo/daily-YYYY.json
 *
 * Per day and dam: the simulated pool and release (engine), the recorded pool and release (USACE), the rule curve,
 * the governing target (scored exactly as scripts/schedule-backtest.js scores it) and the BiOp minimum flow.
 * Per year: the control-point flood-day counts (engine vs USACE) from the replay's outcomes.
 * scripts/demo-export.js turns these files into demo/powerbi/fact_daily_operations.csv.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CACHE = path.join(ROOT, '.cache', 'demo');
const BASE = { cadence: { days: [1, 4] }, routed: true, mainstemPriority: 'standard', protectMode: 'strict' };
const VARIANT = { fcHist: 'gefs', operable: true };   // = schedule-scorecard.js 'gefsop'

function rnd(v, d) { if (v == null || !isFinite(v)) return null; const f = Math.pow(10, d); return Math.round(v * f) / f; }

function runYears(y0, y1) {
  const BT = require('./schedule-backtest.js');
  const FX = require('./schedule-fixture.js');
  const SC = require('./scorecards.js');
  const C = require('../js/schedule-core.js');
  const MF = require('../js/minflows.js');
  const DAY = BT.DAY, HOUR = BT.HOUR;
  const res = {};
  for (let y = y0; y <= y1; y++) {
    const fx = FX.load(path.join(ROOT, 'data', 'scorecards', 'inputs', y + '.json.gz')), inp = BT.fromDoc(fx);
    const a = SC.yearStart(y), end = Math.min((fx.packed.end || fx.today) - 8 * DAY, SC.yearStart(y + 1) - DAY);
    const t1 = Date.now();
    const r = BT.replay(inp, Object.assign({ windows: [[a, end]], trace: true }, BASE, VARIANT));
    const rows = [];
    Object.keys(r.trace || {}).forEach((c) => {
      const x = inp.data[c];
      r.trace[c].forEach((d) => {
        const t0 = d.t0, actPool = d.actPool;
        // Governing target, as the backtest scores it (held published target, drawdown hold, rule curve).
        const ruleT = BT.at(x.rule, t0), hpT = x.pub ? C.heldPublished(x.pub.at, t0, ruleT, actPool) : null, pubT = hpT ? hpT.v : null;
        let low = null; for (let i = 0; i < x.elev.t.length; i++) if (x.elev.t[i] >= t0 - 60 * DAY && x.elev.t[i] <= t0 && (low == null || x.elev.v[i] < low)) low = x.elev.v[i];
        const holdT = x.pub && x.pub.inForce(t0) ? C.drawdownHold(c, t0, ruleT, pubT, actPool, low) : null;
        const g = C.governing(c, t0, ruleT, holdT ? holdT.v : pubT, 'limit', null);
        const mf = MF.projectMin(c, t0, null);
        rows.push({
          d: new Date(t0 + 12 * HOUR - 8 * HOUR).toISOString().slice(0, 10), c,
          sp: rnd(d.pool, 2), ap: rnd(actPool, 2), sq: rnd(d.q, 0), aq: rnd(d.actQ, 0),
          rule: rnd(ruleT, 2), tgt: g ? rnd(g.v, 2) : null, lo: g && g.band ? g.band[0] : null, hi: g && g.band ? g.band[1] : null,
          why: g ? (holdT ? 'drawdown hold (assumed)' : g.why) : null,
          sm: g ? rnd(C.missFrom(g, d.pool), 2) : null, am: g && actPool != null ? rnd(C.missFrom(g, actPool), 2) : null,
          min: mf ? mf.cfs : null
        });
      });
    });
    const pts = {};
    Object.keys((r.outcomes && r.outcomes.points) || {}).forEach((k) => { const o = r.outcomes.points[k]; pts[k] = { action: o.action, minor: o.minor, n: o.n, actDays: o.actDays, simDays: o.simDays, actMinor: o.actMinor, simMinor: o.simMinor, actPeak: o.actPeak, simPeak: rnd(o.simPeak, 0) }; });
    res[y] = { from: new Date(a).toISOString().slice(0, 10), to: new Date(end).toISOString().slice(0, 10), rows, points: pts, basin: r.basin };
    console.log('demo-daily ' + y + ': ' + rows.length + ' rows in ' + Math.round((Date.now() - t1) / 1000) + ' s');
  }
  return res;
}

function all(jobs) {
  fs.mkdirSync(CACHE, { recursive: true });
  const years = []; for (let y = 2015; y <= 2026; y++) years.push(y);
  let next = 0, running = 0;
  return new Promise((resolve) => {
    const launch = () => {
      if (next >= years.length && !running) return resolve();
      while (running < jobs && next < years.length) {
        const y = years[next++], out = path.join(CACHE, 'daily-' + y + '.json');
        running++;
        const p = spawn(process.execPath, [__filename, 'run', '--years', String(y), '--out', out], { stdio: 'inherit' });
        p.on('exit', (code) => { running--; if (code) console.log('year ' + y + ' failed (' + code + ')'); launch(); });
      }
    };
    launch();
  });
}

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a[0] === 'run') {
    const yr = a[a.indexOf('--years') + 1].split('-').map(Number), out = a[a.indexOf('--out') + 1];
    const res = runYears(yr[0], yr[1] || yr[0]);
    Object.keys(res).forEach((y) => fs.writeFileSync(out.indexOf('YYYY') >= 0 ? out.replace('YYYY', y) : out, JSON.stringify(Object.assign({ year: +y, variant: 'gefsop' }, res[y]))));
  } else if (a[0] === 'all') {
    const j = a.indexOf('--jobs') > 0 ? +a[a.indexOf('--jobs') + 1] : 4;
    all(j).then(() => console.log('done -> ' + path.relative(ROOT, CACHE)));
  } else console.log('usage: run --years Y0[-Y1] --out FILE | all [--jobs 4]');
}

module.exports = { runYears, CACHE };
