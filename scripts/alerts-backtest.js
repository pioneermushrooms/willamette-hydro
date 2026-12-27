#!/usr/bin/env node
/*
 * Alert backtest: replays a year of hourly USACE values (data/alerts/year-fixture.json.gz, scripts/alerts-fixture.js)
 * through scripts/alerts.js evaluate() — the same rules the workflow runs — once an hour, for several thresholds.
 *
 *   node scripts/alerts-backtest.js                     write data/alerts/backtest.json and print a summary
 *   node scripts/alerts-backtest.js --config <file>     also print how often that config (default data/alerts/config.json)
 *                                                       would have alerted, per project and month
 *
 * backtest.json (read by the setup page, #/alerts):
 *   { generated, from, to, months,
 *     projects: { CODE: { release: [{ pct, cfs, perMonth }], net: [{ cfs, perMonth, transient }], surge: [{ cfs, perMonth }], gage: [{ negCfs, perMonth }],
 *                         netAccel: [{ cfsPerHour, hours, perMonth, withRelease }], diverge: [{ cfsPerHour, ratio, hours, direction, perMonth, withRelease }], netFlip: [{ minCfs, pct, holdHours, meanHours, perMonth, withRelease }], suggested: { net: { cfs }, netAccel: { cfsPerHour, hours } } } } }
 *   perMonth = alerts in the year / months covered. transient (net) = share of alerts after which |net| fell below
 *   half the threshold within 3 h (likely noise in USACE's computed inflow). withRelease = share of alerts with a release
 *   change (≥ 10 % and ≥ 100 cfs, hourly) from 3 h before to 1 h after. suggested = the lowest threshold that
 *   alerted ≤ 2 times a month on average (surge ≤ 1, gage ≤ 0.5). Rain and flood are not replayed (no archive of past
 *   forecasts); surges are replayed without the basin rain (all count as surges, none as suspect gage).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const A = require('./alerts.js'), S = require('./alerts-sudden.js');

const HOUR = 3600e3;
const DIR = path.join(__dirname, '..', 'data', 'alerts');
const GRID = {
  release: [{ pct: 0.1, cfs: 100 }, { pct: 0.2, cfs: 200 }, { pct: 0.2, cfs: 500 }, { pct: 0.3, cfs: 300 }, { pct: 0.5, cfs: 1000 },
    { pct: 0.2, cfs: 200, meanHours: 24 }, { pct: 0.2, cfs: 500, meanHours: 24 }, { pct: 0.3, cfs: 500, meanHours: 24 }],
  net: [50, 100, 200, 300, 500, 1000, 2000, 3000, 5000].map((c) => ({ cfs: c, holdHours: 2, meanHours: 1 }))
    .concat([100, 200, 500, 1000, 2000].map((c) => ({ cfs: c, holdHours: 2, meanHours: 24 }))),
  netAccel: [25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000].map((c) => ({ cfsPerHour: c, hours: 3 })),
  diverge: [[50, 2, 3], [75, 2, 3], [100, 1.5, 3], [100, 2, 3], [150, 1.5, 3], [150, 2, 3], [200, 2, 3], [100, 2, 2]].map((x) => ({ cfsPerHour: x[0], ratio: x[1], hours: x[2], direction: 'both' }))
    .concat([[75, 2, 3], [100, 1.5, 3], [100, 2, 3], [150, 2, 3], [200, 2, 3]].map((x) => ({ cfsPerHour: x[0], ratio: x[1], hours: x[2], direction: 'fill' }))),
  netFlip: [[100, 0], [150, 0], [150, 0.1], [200, 0.1], [300, 0.1], [500, 0.1], [300, 0.2]].map((x) => ({ minCfs: x[0], pct: x[1], holdHours: 2, meanHours: 1 }))
    .concat([[150, 0.1], [300, 0.1]].map((x) => ({ minCfs: x[0], pct: x[1], holdHours: 2, meanHours: 24 }))),
  surge: [200, 300, 500, 750, 1000, 1500, 2000].map((c) => ({ cfs: c })),
  gage: [100, 200, 500].map((c) => ({ negCfs: c }))
};
const TARGET = 2;   // alerts a month: the suggested threshold is the lowest at or under this

function loadFixture(file) { return JSON.parse(zlib.gunzipSync(fs.readFileSync(file || path.join(DIR, 'year-fixture.json.gz'))).toString()); }

// {t, v} of hourly slots [i0, i1] (nulls left out).
function slice(arr, t0, i0, i1) {
  const s = { t: [], v: [] };
  for (let i = Math.max(0, i0); i <= i1; i++) if (arr[i] != null) { s.t.push(t0 + i * HOUR); s.v.push(arr[i]); }
  return s;
}

/*
 * Replays one project with one config (normalized) hour by hour. Returns [{ key, t, message, state }] of alerts sent.
 * Pure apart from reading `p` (one fixture project). check.js uses it on a small series.
 */
function replay(p, code, cfg, names, up) {
  const types = ['release', 'net', 'netAccel', 'diverge', 'netFlip'], M = Math.max.apply(null, types.map((t) => cfg.defaults[t].meanHours || 1).concat(
    Object.keys(cfg.projects).map((c) => Math.max.apply(null, types.map((t) => (cfg.projects[c][t] && cfg.projects[c][t].meanHours) || 1)))));
  const n = p.out.length, out = [], sudden = A.eff(cfg, 'surge', code).on || A.eff(cfg, 'gage', code).on, span = Math.max(2 * M + 12, sudden ? 27 : 0);
  let state = {};
  for (let i = span; i < n; i++) {
    const now = p.t0 + i * HOUR + 60e3;   // a run just after the hour
    const inputs = { release: {}, inflow: {}, elev: {}, upstream: {} };
    inputs.release[code] = slice(p.out, p.t0, i - span, i);
    inputs.inflow[code] = slice(p.in, p.t0, i - span, i);
    if (up && S.UPSTREAM[code]) inputs.upstream[code] = slice(up.out, up.t0, i - span - 6, i);   // the feeding dam's release
    inputs.elev[code] = slice(p.elev, p.t0, i - 4, i);
    const r = A.evaluate(inputs, state, cfg, now, names || {});
    r.msgs.forEach((m) => out.push({ key: m.key, kind: m.kind, t: now, message: m.message, state: r.state[m.key] }));
    state = r.state;
  }
  return out;
}

// A normalized config with only one alert type on, at the given thresholds.
function only(type, th) {
  const raw = { defaults: { release: { on: false }, net: { on: false }, netAccel: { on: false }, diverge: { on: false }, netFlip: { on: false }, surge: { on: false }, gage: { on: false } }, rain: { basins: {} } };
  raw.defaults[type] = Object.assign({ on: true }, th);
  return A.normalize(raw).cfg;
}

// Share of net alerts after which |net| fell below half the threshold within 3 h.
function transientShare(p, alerts, cfs) {
  if (!alerts.length) return null;
  let k = 0;
  alerts.forEach((a) => {
    const i = Math.round((a.state.t - p.t0) / HOUR);
    for (let j = i + 1; j <= i + 3 && j < p.out.length; j++) if (p.in[j] != null && p.out[j] != null && Math.abs(p.in[j] - p.out[j]) < cfs / 2) { k++; break; }
  });
  return Math.round(k / alerts.length * 100) / 100;
}

// Share of alerts with a release change (≥ 10 % and ≥ 100 cfs between hourly values) in the 3 h before to 1 h after.
function withRelease(p, alerts) {
  if (!alerts.length) return null;
  let k = 0;
  alerts.forEach((a) => {
    const i = Math.round((a.state.t - p.t0) / HOUR);
    for (let j = i - 3; j <= i + 1 && j < p.out.length; j++) {
      const x = p.out[j], y = p.out[j - 1];
      if (x != null && y != null && Math.abs(x - y) >= Math.max(100, 0.1 * y)) { k++; break; }
    }
  });
  return Math.round(k / alerts.length * 100) / 100;
}

function build(fx, names) {
  const months = (fx.to - fx.from) / (HOUR * 24 * 365.25 / 12), res = { generated: Date.now(), from: fx.from, to: fx.to, months: Math.round(months * 10) / 10, projects: {} };
  Object.keys(fx.projects).forEach((code) => {
    const p = fx.projects[code], up = fx.projects[S.UPSTREAM[code]], o = { release: [], net: [], netAccel: [], diverge: [], netFlip: [], surge: [], gage: [] };
    GRID.release.forEach((th) => { o.release.push(Object.assign({}, th, { perMonth: +(replay(p, code, only('release', th), names).length / months).toFixed(1) })); });
    GRID.net.forEach((th) => { const al = replay(p, code, only('net', th), names); o.net.push({ cfs: th.cfs, holdHours: th.holdHours, meanHours: th.meanHours, perMonth: +(al.length / months).toFixed(1), transient: th.meanHours > 1 ? null : transientShare(p, al, th.cfs) }); });
    GRID.netAccel.forEach((th) => { const al = replay(p, code, only('netAccel', th), names); o.netAccel.push(Object.assign({}, th, { perMonth: +(al.length / months).toFixed(1), withRelease: withRelease(p, al) })); });
    GRID.diverge.forEach((th) => { const al = replay(p, code, only('diverge', th), names); o.diverge.push(Object.assign({}, th, { perMonth: +(al.length / months).toFixed(1), withRelease: withRelease(p, al) })); });
    GRID.netFlip.forEach((th) => { const al = replay(p, code, only('netFlip', th), names); o.netFlip.push(Object.assign({}, th, { perMonth: +(al.length / months).toFixed(1), withRelease: withRelease(p, al) })); });
    // sudden changes (scripts/alerts-sudden.js); gage = negative / stuck readings (missing data is counted over all projects, not here)
    GRID.surge.forEach((th) => { o.surge.push(Object.assign({}, th, { perMonth: +(replay(p, code, only('surge', th), names, up).length / months).toFixed(1) })); });
    GRID.gage.forEach((th) => { o.gage.push(Object.assign({}, th, { perMonth: +(replay(p, code, only('gage', th), names, up).filter((a) => a.key !== 'gap').length / months).toFixed(1) })); });
    const low = (list, f) => { const r = list.find((x) => x.perMonth <= TARGET); return r ? f(r) : null; };
    // Hourly first; where no hourly threshold is quiet enough (peaking plants), the 24-h means.
    const n1 = o.net.filter((x) => x.meanHours === 1), n24 = o.net.filter((x) => x.meanHours === 24);
    const pickNet = (r) => ({ cfs: r.cfs, holdHours: r.holdHours, meanHours: r.meanHours });
    o.suggested = { surge: low(o.surge.filter((x) => x.perMonth <= 1), (r) => ({ cfs: r.cfs })), gage: low(o.gage.filter((x) => x.perMonth <= 0.5), (r) => ({ negCfs: r.negCfs })), net: low(n1.filter((x) => x.cfs <= 1000), pickNet) || low(n24, pickNet), netAccel: low(o.netAccel, (r) => ({ cfsPerHour: r.cfsPerHour, hours: r.hours })),
      release: o.release.find((x) => x.pct === 0.2 && x.cfs === 200 && !x.meanHours).perMonth <= 10 ? { pct: 0.2, cfs: 200, meanHours: 1 } : { pct: 0.2, cfs: 200, meanHours: 24 } };
    res.projects[code] = o;
  });
  return res;
}

function main() {
  const H = require('../js/data.js'), names = A.namesFrom(H), fx = loadFixture();
  const argv = process.argv.slice(2), ci = argv.indexOf('--config');
  const t = Date.now(), res = build(fx, names);
  fs.writeFileSync(path.join(DIR, 'backtest.json'), JSON.stringify(res) + '\n');
  console.log('backtest ' + new Date(fx.from).toISOString().slice(0, 10) + ' – ' + new Date(fx.to).toISOString().slice(0, 10) + ' (' + res.months + ' months, ' + ((Date.now() - t) / 1000).toFixed(0) + ' s)');
  console.log('code  release 20%/200 (1 h / 24 h)  net 1 h: cfs→/mo (transient)   suggested net / netAccel (≤ ' + TARGET + '/mo, 3 h)');
  Object.keys(res.projects).forEach((c) => {
    const o = res.projects[c], r1 = o.release.find((x) => x.pct === 0.2 && x.cfs === 200 && !x.meanHours), r24 = o.release.find((x) => x.pct === 0.2 && x.cfs === 200 && x.meanHours === 24);
    console.log(c + '   ' + (r1.perMonth + ' / ' + r24.perMonth).padStart(12) + '/mo          ' + o.net.filter((x) => x.meanHours === 1 && [100, 500, 2000].indexOf(x.cfs) >= 0).map((x) => x.cfs + '→' + x.perMonth + (x.transient != null ? ' (' + Math.round(x.transient * 100) + '%)' : '')).join('  ').padEnd(36) +
      (o.suggested.net ? o.suggested.net.cfs + (o.suggested.net.meanHours > 1 ? ' (24-h)' : '') : '—') + ' cfs / ' + (o.suggested.netAccel ? o.suggested.netAccel.cfsPerHour + ' cfs/h' : '—'));
  });
  if (ci >= 0) {
    const raw = JSON.parse(fs.readFileSync(argv[ci + 1] || path.join(DIR, 'config.json'), 'utf8')), cfg = A.normalize(raw).cfg;
    console.log('\nwith ' + (argv[ci + 1] || 'data/alerts/config.json') + ': alerts per month by project and type');
    Object.keys(fx.projects).forEach((c) => {
      const al = replay(fx.projects[c], c, cfg, names, fx.projects[S.UPSTREAM[c]]), by = {};
      al.forEach((a) => { const k = a.key.split(':')[0]; by[k] = (by[k] || 0) + 1; });
      console.log(c + '  ' + Object.keys(by).map((k) => k + ' ' + (by[k] / res.months).toFixed(1)).join(' · '));
    });
  }
}

if (require.main === module) main();
module.exports = { replay, only, build, loadFixture, transientShare, withRelease, GRID, TARGET };
