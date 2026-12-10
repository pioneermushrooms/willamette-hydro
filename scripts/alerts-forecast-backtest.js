#!/usr/bin/env node
/*
 * Backtest of the pool-forecast alert (scripts/alerts-forecast.js, type poolfc) on the real-data year
 * (data/schedule/fixtures/backtest-inputs.json.gz, rain as forecast at the time: data/poolfc/rain-fixture.json.gz).
 * Every 6 h: the pool forecast (js/poolfc.js, skill.json) and the alert rule, once per event with re-arm.
 *   confirmed     the actual pool crossed the target within the alert window + 12 h
 *   false alarm   it did not
 *   real crossings: the actual pool changes side of the target and stays there ≥ 12 h; warned = alerted ≥ 6 h before
 *   node scripts/alerts-forecast-backtest.js [--hours 36] [--confidence line|band]   -> data/alerts/forecast-backtest.json
 */
'use strict';
const fs = require('fs'), path = require('path');
const PF = require('../js/poolfc.js'), C = require('../js/schedule-core.js');
const FX = require('./schedule-fixture.js'), BT = require('./schedule-backtest.js'), SK = require('./poolfc-skill.js'), AF = require('./alerts-forecast.js'), A = require('./alerts.js');
const HOUR = 3600e3, DAY = 24 * HOUR;

function run(opts) {
  const doc = FX.load(), inp = BT.fromDoc(doc), at = BT.at, R = require('./poolfc-rain.js').load();
  const skill = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'skill.json'), 'utf8'));
  const dEnd = doc.today - 8 * DAY, dStart = dEnd - 364 * DAY, hours = opts.hours, conf = opts.confidence, res = { hours, confidence: conf, from: dStart, to: dEnd, projects: {} };
  const cfg = A.normalize({ defaults: { release: { on: false }, poolfc: { on: true, hours, confidence: conf } }, rain: { basins: {} } }).cfg;
  Object.keys(inp.data).forEach((c) => {
    if (AF.NO_TARGET[c]) return;
    const x = inp.data[c], tgt = (t) => { const g = C.governing(c, t, at(x.rule, t), x.pub ? x.pub.at(t) : null, 'limit', null); return g ? g.v : null; };
    let state = {}; const alerts = [];
    for (let t0 = dStart; t0 <= dEnd; t0 += 6 * HOUR) {
      const e0 = at(x.elev, t0); if (e0 == null) continue;
      const f = PF.project(c, t0, { rating: x.rating, out: x.out, inflow: x.inflow, pool: { t: t0, v: e0 }, poolHist: x.elev, horizon: hours + 6, skill: skill.projects[c], rain: R ? SK.rainFor(R, c, t0, hours + 6, false) : null });
      const inputs = { poolfc: {} };
      if (f) inputs.poolfc[c] = { f: { t0, v: f.v, lo: f.lo, hi: f.hi }, tgt };
      const r = AF.evaluate(inputs, state, cfg, t0, {}, A.eff);
      r.msgs.forEach(() => alerts.push(Object.assign({ issued: t0 }, r.state['poolfc:' + c])));
      state = r.state;
    }
    // Actual crossings (side changes held ≥ 12 h), hourly.
    const side = (t) => { const e = at(x.elev, t), g = tgt(t); return e == null || g == null ? 0 : e >= g ? 1 : -1; }, real = [];
    let prev = 0;
    for (let t = dStart; t <= dEnd + hours * HOUR; t += HOUR) {
      const s = side(t); if (!s) continue;
      if (prev && s !== prev && side(t + 6 * HOUR) === s && side(t + 12 * HOUR) === s) real.push({ t, dir: s > 0 ? 'above' : 'below' });
      prev = s;
    }
    let ok = 0;
    alerts.forEach((a) => { a.confirmed = real.some((r) => r.dir === a.dir && r.t > a.issued - 6 * HOUR && r.t <= a.issued + (hours + 12) * HOUR); if (a.confirmed) ok++; });
    const warned = real.filter((r) => r.t <= dEnd && alerts.some((a) => a.dir === r.dir && a.issued <= r.t - 6 * HOUR && a.issued >= r.t - (hours + 12) * HOUR)).length;
    const months = (dEnd - dStart) / (DAY * 365.25 / 12), realN = real.filter((r) => r.t <= dEnd).length;
    res.projects[c] = { alerts: alerts.length, perMonth: +(alerts.length / months).toFixed(1), confirmed: ok, falseAlarm: alerts.length ? +((alerts.length - ok) / alerts.length).toFixed(2) : null, realCrossings: realN, warned, hitRate: realN ? +(warned / realN).toFixed(2) : null };
  });
  return res;
}

if (require.main === module) {
  const argv = process.argv.slice(2), opt = (k, d) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : d);
  const out = { generated: Date.now(), runs: [] };
  const grid = argv.includes('--hours') ? [[+opt('--hours'), opt('--confidence', 'line')]] : [[24, 'line'], [36, 'line'], [36, 'band'], [72, 'line'], [72, 'band']];
  grid.forEach(([h, cf]) => {
    const r = run({ hours: h, confidence: cf }); out.runs.push(r);
    console.log('\nhours ' + h + ', ' + cf + ': code alerts/mo false% real warned');
    Object.keys(r.projects).forEach((c) => { const p = r.projects[c]; console.log('  ' + c + '  ' + String(p.perMonth).padStart(5) + '  ' + (p.falseAlarm == null ? '  —' : String(Math.round(p.falseAlarm * 100)).padStart(3) + '%') + '  ' + String(p.realCrossings).padStart(3) + '  ' + String(p.warned).padStart(3)); });
  });
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'alerts', 'forecast-backtest.json'), JSON.stringify(out) + '\n');
}
module.exports = { run };
