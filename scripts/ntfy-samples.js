#!/usr/bin/env node
/*
 * One sample phone notification of every type, built by the real rules from made-up inputs (check.js tests their layout;
 * `node scripts/ntfy-samples.js` prints them as they show on the phone). samples(root) can load the rules from another
 * checkout (root = its scripts/ directory) to compare layouts.
 */
'use strict';
const path = require('path');

function samples(root) {
  const R = (f) => require(path.join(root || __dirname, f));
  const AL = R('alerts.js'), AS = R('alerts-sudden.js'), AF = R('alerts-forecast.js'), AE = R('alerts-events.js'), B = R('brief.js');
  const H = require(path.join(root || __dirname, '..', 'js', 'data.js')), W = require(path.join(root || __dirname, '..', 'js', 'weather.js'));
  const HR = 3600e3, Q = 900e3, t0 = Date.UTC(2026, 11, 10, 15, 15), names = AL.namesFrom(H), out = [];
  const add = (type, m) => { if (m) out.push({ type, title: m.title, message: m.message, priority: m.priority }); };
  const ser = (n, f, step) => { const t = [], v = []; for (let i = n - 1; i >= 0; i--) { t.push(t0 - i * (step || Q)); v.push(f(n - 1 - i)); } return { t, v }; };
  const base = (o) => AL.normalize(Object.assign({ defaults: Object.assign({ release: { on: false } }, o), rain: { basins: {} } })).cfg;
  const N = 30 * 4, ev = (inp, cfg, st, t) => AL.evaluate(inp, st || {}, cfg, t || t0 + 60e3, names, W.localArea);

  // release: Lookout Point 1,300 → 2,400 cfs at the hour
  const hr0 = Math.floor(t0 / HR) * HR, rel = { t: [5, 4, 3, 2, 1, 0].map((k) => hr0 - k * HR), v: [1300, 1300, 1300, 1300, 1300, 2400] };
  add('release', ev({ release: { LOP: rel }, elev: { LOP: ser(4, () => 850.2) } }, AL.normalize({ rain: { basins: {} } }).cfg).msgs.find((m) => /^release/.test(m.key)));
  // surge: Cougar inflow 1,618 → 2,227 in the last hour, rain about
  const cg = { release: { CGR: ser(N, () => 1300) }, inflow: { CGR: ser(N, (i) => (i >= N - 4 ? 1618 + (2227 - 1618) * (i - N + 5) / 4 : 1618)) }, elev: { CGR: ser(4, () => 1506.3) },
    rainPast: { CGR: 0.4 }, rain: { CGR: { next24: 1.2, next72: 2.0 } } };
  add('surge', ev(cg, base({ surge: { on: true, cfs: 500 } })).msgs[0]);
  // steep: Blue River +400 cfs within the hour (below its 750 threshold over baseline, steep trigger on)
  const bl = { release: { BLU: ser(N, () => 300) }, inflow: { BLU: ser(N, (i) => (i >= N - 1 ? 700 : 300)) }, elev: { BLU: ser(4, () => 1305.6) }, rainPast: { BLU: 0.6 }, rain: { BLU: { next24: 1.4, next72: 2.2 } } };
  add('surge (steep)', ev(bl, base({ surge: { on: true, cfs: 750, steep: true } })).msgs[0]);
  // gage: the same jump with no rain; a negative reading
  add('gage (jump, no rain)', ev(Object.assign({}, cg, { rainPast: { CGR: 0 } }), base({ surge: { on: true, cfs: 500 } })).msgs[0]);
  add('gage (negative)', ev({ release: { HCR: ser(N, () => 400) }, inflow: { HCR: ser(N, (i) => (i >= N - 2 ? -100 : 450)) } }, base({ gage: { on: true } })).msgs[0]);
  // gap: four dams without inflow for 4+ h, two runs; then the data back
  const stale = ser(N - 17, (i) => 500 + (i % 5)), ins = {}, rels = {}; ['HCR', 'LOP', 'CGR', 'DOR'].forEach((c) => { ins[c] = { t: stale.t.map((x) => x - 17 * Q), v: stale.v }; rels[c] = { t: stale.t.map((x) => x - 17 * Q), v: stale.v.map(() => 400) }; });   // the whole feed stale
  const g0 = ev({ release: rels, inflow: ins }, base({ gage: { on: true } })), g1 = ev({ release: rels, inflow: ins }, base({ gage: { on: true } }), g0.state, t0 + Q + 60e3);
  add('gap', (g0.msgs.find((m) => m.key === 'gap')) || g1.msgs.find((m) => m.key === 'gap'));
  const lone = { LOP: { t: stale.t.map((x) => x - 17 * Q), v: stale.v } }, l0 = ev({ release: { LOP: rels.LOP }, inflow: lone }, base({ gage: { on: true, gapHoursHourly: 4 } }));
  const l1 = ev({ release: { LOP: rels.LOP }, inflow: lone }, base({ gage: { on: true, gapHoursHourly: 4 } }), l0.state, t0 + Q + 60e3);
  add('gap (one dam)', l0.msgs.find((m) => m.key === 'gap') || l1.msgs.find((m) => m.key === 'gap'));
  const freshIns = {}; Object.keys(ins).forEach((c) => { freshIns[c] = ser(N, (i) => 500 + (i % 5)); });
  const st1 = (g1.msgs.find((m) => m.key === 'gap') ? g1 : g0).state, g2 = ev({ release: rels, inflow: freshIns }, base({ gage: { on: true } }), st1, t0 + 3 * HR);
  add('gap back', g2.msgs.find((m) => m.key === 'gapback'));
  // pool forecast (Green Peter falling to its target) and the mainstem forecast below minimum (Albany)
  const v = [], lo = [], hi = []; for (let h = 0; h <= 80; h++) { v.push(782.7 - 0.15 * h); lo.push(v[h] - 1); hi.push(v[h] + 1); }
  const fcfg = AL.normalize({ projects: { GPR: { poolfc: { on: true, hours: 36, confidence: 'line' } } }, mainstemFc: { on: true, days: 5 }, rain: { basins: {} } }).cfg;
  const fa = AF.evaluate({ poolfc: { GPR: { f: { t0, v, lo, hi }, tgt: () => 780 } }, mainstem: { albany: { fc: { t: [t0 + 30 * HR, t0 + 60 * HR], flow: [5600, 4810] }, min: 5000 } } }, {}, fcfg, t0, names, AL.eff);
  add('poolfc', fa.msgs.find((m) => /^poolfc/.test(m.key))); add('mainstemFc', fa.msgs.find((m) => /^mainstemFc/.test(m.key)));
  // rain (new, up, eased) and flood (new, crest up)
  const rcfg = AL.normalize({}).cfg, rain = (a, b) => ({ CGR: { next24: a, next72: b }, BLU: { next24: a, next72: b } });
  add('rain', ev({ rain: rain(1.3, 2.4), rainChange: { McKenzie: { h72: { dDay: 0.4 } } } }, rcfg).msgs.find((m) => /^rain/.test(m.key)));
  add('rain up', ev({ rain: rain(1.2, 2.0) }, rcfg, { 'rain:McKenzie': { active: true, at: t0 - 6 * HR, next24: 1.1, next72: 1.2 } }).msgs.find((m) => /^rain/.test(m.key)));
  add('rain eased', ev({ rain: rain(0.2, 0.6) }, rcfg, { 'rain:McKenzie': { active: true, at: t0 - 6 * HR, next24: 1.1, next72: 2.3 } }).msgs.find((m) => /^rain/.test(m.key)));
  const fl = (stage, cat) => ({ 'willamette-harrisburg': { name: 'Willamette River at Harrisburg', units: 'ft', peak: { t: t0 + 40 * HR, stage, category: cat } } });
  add('flood', ev({ flood: fl(15.2, 'minor'), crestPrev: { 'willamette-harrisburg': { stage: 15.2, prevStage: 14.8 } } }, rcfg).msgs.find((m) => /^flood/.test(m.key)));
  add('flood crest up', ev({ flood: fl(14.1, 'action') }, rcfg, { 'flood:willamette-harrisburg': { cat: 'action', at: t0 - 12 * HR, stage: 13.2 } }).msgs.find((m) => /^flood/.test(m.key)));
  // the site's event feed (one NWS warning, one basin rain event)
  const stub = () => [{ id: 'nws:on:x', kind: 'alert', level: 'alert', title: 'Winter Storm Warning', detail: 'Cascades of Lane County · until Sat 4 PM · 8–14 in snow above 3,500 ft', time: t0 },
    { id: 'rain:p6:1:CGR:1', kind: 'rain', level: 'alert', title: 'Heavy rain: Cougar', detail: '1.1 in in 6 h · 2.3 in since it started', entityId: 'cougar', time: t0 }];
  const er = AE.evaluate({ at: t0 }, { at: t0 }, t0, { site: '', events: AE.normalizeEvents({}, []), defaults: rcfg.defaults, projects: {} }, {}, '', stub);
  er.msgs.forEach((m) => add('event', m));
  // morning brief
  const six = Date.UTC(2026, 11, 10, 14, 5), bcfg = AL.normalize({}).cfg;
  add('brief', B.build({ out: { FOS: ser(30, (i) => (i < 18 ? 1374 : 2082), HR) }, elev: { DET: ser(30, (i) => 1530 + i * 0.07, HR) }, targets: { DET: 1540 },
    rain: { CGR: { past24: 0.2, next24: 1.3 }, BLU: { past24: 0.2, next24: 1.3 }, HCR: { past24: 0.4, next24: 0.9 } }, rainChange: { McKenzie: { h24: { dDay: 0.4 } } },
    crests: [{ id: 'willamette-harrisburg', name: 'Willamette River at Harrisburg', stage: 12.4, units: 'ft', t: six + 60 * HR, category: 'action' }],
    mainstem: { salem: { now: 10300, min: 6500 }, albany: { now: 4840, min: 5000 } },
    state: { 'rain:McKenzie': { active: true }, 'surge:CGR': { at: six - 2 * HR, base: 1618, v: 2227 }, 'release:LOP': { at: six - 3 * HR, from: 2400, to: 1300 } } }, bcfg, six, names, { eff: AL.eff, localArea: W.localArea }));
  return out;
}

if (require.main === module) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : null;
  samples(root).forEach((s) => console.log('── ' + s.type + (s.priority != null ? ' (priority ' + s.priority + ')' : '') + '\n' + s.title + '\n' + s.message + '\n'));
}
module.exports = { samples };
