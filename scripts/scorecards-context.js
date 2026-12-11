#!/usr/bin/env node
/*
 * Context for the yearly scorecards (offline, from data/scorecards/inputs/YYYY.json.gz written by
 * scripts/scorecards.js): adds to each data/scorecards/YYYY.json
 *   benchmark  what was achievable that year: the schedule engine replayed day by day with the inflow that actually
 *              came (hindsight, 7 days ahead), today's rules (minimums, ramps, Salem / Albany balance), from the actual
 *              pools on 1 Jan, followed "if followed" (scripts/schedule-backtest.js replay, perfectInflow). Per project:
 *              days in band achievable vs actual (USACE is scored only on the days the replay could reach the band),
 *              refill on 15 May vs the achievable refill, minimum met vs achievable; ramps and temperature absolute.
 *              composite 0–100 = weighted mean of the metric scores (WEIGHTS; missing metrics dropped).
 *              Basin: days on which every storage project was in band — achievable vs actual — and the mean composite.
 *   supply     each project's composite against the years of the same water-supply class (mean, rank) and against a
 *              least-squares line on 15-May system storage (expected, residual).
 * and writes data/scorecards/curve-prototype.json: the "realistic target curve" prototype (see curvePrototype).
 *
 *   node scripts/scorecards-context.js [YEARS…]     default: every year with inputs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const C = require('../js/schedule-core.js');
const EN = require('../js/schedule-engine.js');
const D = require('../js/drawdown.js');
const MF = require('../js/minflows.js');
const SS = require('../js/schedule-score.js');
const WY = require('../js/wateryear.js');
const BT = require('./schedule-backtest.js');
const FX = require('./schedule-fixture.js');
const SC = require('./scorecards.js');

const HOUR = 3600e3, DAY = 24 * HOUR, AF = 3600 / 43560;
const DIR = path.join(__dirname, '..', 'data', 'scorecards');
// Composite weights (stated in the notes); a metric that does not apply is dropped and the rest renormalised.
const WEIGHTS = { pool: 35, refill: 20, minimum: 25, ramps: 10, temp: 10 };
const RAMP_ZERO_DAYS = 36.5;   // ramps score = 1 − breach days / 36.5 (a breach on 10 % of days scores 0)
const r1 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const pct = (a, b) => (b ? Math.round(1000 * a / b) / 10 : null);
const clamp01 = (x) => Math.max(0, Math.min(1, x));

// (t, pool, release) -> { inBand, miss ft } vs the governing target that day, or null.
function inBandFn(code, x) {
  let rt = null; try { rt = x.rating ? D.makeRating(x.rating.xs, x.rating.ys) : null; } catch (e) { rt = null; }
  return function (t, pool, q) {
    if (pool == null) return null;
    const g = C.governing(code, t, BT.at(x.rule, t), x.pub ? x.pub.at(t) : null, 'limit', pool);
    if (!g) return null;
    const b = SS.bands(code, { rt, pool, release: q }), tol = b.kind === 'power' ? 0 : b.pool, m = C.missFrom(g, pool);
    return { inBand: m <= tol + 1e-9, miss: m };
  };
}
// Release floor at a project: its own minimum, or the dam below's where it releases into a re-regulating pool.
function floorAt(code, t) {
  const own = MF.projectMin(code, t, true), dn = EN.FEEDS_INTO[code] ? MF.projectMin(EN.FEEDS_INTO[code], t, true) : null;
  return Math.max(own ? own.cfs : 0, dn ? dn.cfs : 0);
}
function median(a) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y), k = b.length >> 1; return b.length % 2 ? b[k] : (b[k - 1] + b[k]) / 2; }

function benchmarkYear(y, inputs, card) {
  const fx = FX.load(inputs), inp = BT.fromDoc(fx), a = SC.yearStart(y), end = fx.packed.end || fx.today;
  const dEnd = Math.min(end - 8 * DAY, SC.yearStart(y + 1) - DAY);
  const r = BT.replay(inp, { windows: [[a, dEnd]], perfectInflow: true, trace: true });
  const sum = { projects: {}, basin: {} }, perDay = {};
  EN.ORDER.forEach((c) => {
    const tr = r.trace && r.trace[c], x = inp.data[c], cp = card.projects[c];
    if (!tr || !tr.length || !x || !cp) return;
    const band = inBandFn(c, x), power = !!C.POWER_POOL[c];
    let n = 0, act = 0, ach = 0, both = 0, mN = 0, mAct = 0, mAch = 0; const missA = [], missS = [];
    tr.forEach((d) => {
      const t = d.t0 + 12 * HOUR, S = band(t, d.pool, d.q), A = band(t, d.actPool, d.actQ);
      if (S && A) {
        const bs = S.inBand, ba = A.inBand;
        n++; if (ba) act++; if (bs) ach++; if (ba && bs) both++; missA.push(A.miss); missS.push(S.miss);
        const k = d.t0; (perDay[k] = perDay[k] || { n: 0, sim: 0, act: 0 }); if (!power) { perDay[k].n++; if (bs) perDay[k].sim++; if (ba) perDay[k].act++; }
      }
      const mf = MF.projectMin(c, t, true);
      if (mf && mf.cfs > 0 && d.actQ != null) { mN++; const s = Math.max(10, 0.02 * mf.cfs); if (d.actQ >= mf.cfs - s) mAct++; if (d.q >= mf.cfs - s) mAch++; }
    });
    // Physical bound: the highest pool reachable each day releasing only the minimum since 1 Jan with the inflow
    // that came (no cap). A target above it was out of reach whatever the operation.
    let reach = null;
    if (!power && x.rating) {
      try {
        const rt = D.makeRating(x.rating.xs, x.rating.ys), e0 = tr[0].actPool;
        let S = e0 != null ? rt.stor(e0) : null, out = 0, okN = 0, inOk = 0;
        tr.forEach((d) => {
          if (S == null) return;
          const t = d.t0 + 12 * HOUR, eMax = rt.elev(Math.min(rt.storMax, S)), g = C.governing(c, t, BT.at(x.rule, t), x.pub ? x.pub.at(t) : null, 'limit', d.actPool);
          if (g && d.actPool != null) {
            const lo = g.band ? g.band[0] : g.v, A = band(t, d.actPool, d.actQ);
            if (lo > eMax + 0.5) out++; else { okN++; if (A && A.inBand) inOk++; }
          }
          const I = BT.meanOver(x.inflow, d.t0, d.t0 + DAY);
          S = Math.max(rt.storMin, S + ((I == null ? 0 : I) - floorAt(c, t)) * 24 * AF);
        });
        reach = { daysOutOfReach: out, n: out + okN, inBandOnReachable: pct(inOk, okN) };
      } catch (e) { reach = null; }
    }
    // Refill: storage on 15 May, actual vs the replay, above the year's lowest rule-curve storage.
    let refill = null;
    const may = tr.find((d) => SC.dayKey(d.t0).slice(5) === '05-15');
    if (!power && may && x.rating && may.actPool != null) {
      try {
        const rt = D.makeRating(x.rating.xs, x.rating.ys);
        let lo = Infinity; tr.forEach((d) => { const v = BT.at(x.rule, d.t0); if (v != null) lo = Math.min(lo, v); });
        const s0 = rt.stor(lo), sA = rt.stor(may.actPool), sS = rt.stor(may.pool);
        refill = { actual: r2(may.actPool), achievable: r2(may.pool), score: sS > s0 + 1000 ? r2(clamp01((sA - s0) / (sS - s0))) : null };
      } catch (e) { refill = null; }
    }
    // Pool score: how close to the target the pool stayed, vs the replay — (median miss achievable + 1 ft) ÷ (actual + 1 ft), ≤ 1.
    const medA = median(missA), medS = median(missS);
    const sc = {
      pool: medA != null && medS != null ? r2(clamp01((medS + 1) / (medA + 1))) : null,
      refill: refill ? refill.score : null,
      minimum: mN && mAch ? r2(Math.min(1, mAct / mAch)) : null,
      ramps: cp.ramps && !cp.ramps.unrestricted && cp.ramps.days != null ? r2(clamp01(1 - cp.ramps.days / RAMP_ZERO_DAYS)) : null,
      temp: cp.temp && cp.temp.met != null ? r2(cp.temp.met / 100) : null
    };
    let w = 0, s = 0; Object.keys(WEIGHTS).forEach((k) => { if (sc[k] != null) { w += WEIGHTS[k]; s += WEIGHTS[k] * sc[k]; } });
    sum.projects[c] = { pool: { n, actual: pct(act, n), achievable: pct(ach, n), onAchievableDays: ach >= 10 ? pct(both, ach) : null, medianMissActual: r2(medA), medianMissAchievable: r2(medS) },
      reach, refill, minimum: mN ? { n: mN, actual: pct(mAct, mN), achievable: pct(mAch, mN) } : null, scores: sc, composite: w ? Math.round(100 * s / w) : null };
  });
  // Basin: days with every storage project in band (power pools excluded).
  const days = Object.keys(perDay).map((k) => perDay[k]).filter((d) => d.n >= 9);
  const comps = Object.keys(sum.projects).map((c) => sum.projects[c].composite).filter((v) => v != null);
  sum.basin = { days: days.length, allInBandActual: pct(days.filter((d) => d.act === d.n).length, days.length), allInBandAchievable: pct(days.filter((d) => d.sim === d.n).length, days.length),
    meanInBandActual: days.length ? r1(days.reduce((q, d) => q + d.act / d.n, 0) / days.length * 100) : null, meanInBandAchievable: days.length ? r1(days.reduce((q, d) => q + d.sim / d.n, 0) / days.length * 100) : null,
    salemAchievable: r.basin.salem.days ? r1(r.basin.salem.suggested * 100) : null, albanyAchievable: r.basin.albany.days ? r1(r.basin.albany.suggested * 100) : null,
    composite: comps.length ? Math.round(comps.reduce((q, v) => q + v, 0) / comps.length) : null, period: SC.dayKey(a) + ' to ' + SC.dayKey(dEnd) };
  return sum;
}

// Least squares y = a + b x.
function fit(xs, ys) {
  const n = xs.length; if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0, sxy = 0; for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) * (xs[i] - mx); sxy += (xs[i] - mx) * (ys[i] - my); }
  if (!sxx) return null;
  const b = sxy / sxx; return { a: my - b * mx, b };
}
function supplyContext(cards) {
  const years = Object.keys(cards).map(Number).sort();
  const codes = EN.ORDER.concat(['basin']);
  codes.forEach((c) => {
    const pts = years.map((y) => ({ y, cls: cards[y].basin.designation, st: cards[y].basin.storage15May ? cards[y].basin.storage15May.af : null, v: c === 'basin' ? cards[y].basin.benchmark && cards[y].basin.benchmark.composite : cards[y].projects[c] && cards[y].projects[c].benchmark && cards[y].projects[c].benchmark.composite })).filter((p) => p.v != null);
    const reg = fit(pts.filter((p) => p.st != null).map((p) => p.st / 1e6), pts.filter((p) => p.st != null).map((p) => p.v));
    pts.forEach((p) => {
      const same = pts.filter((q) => q.cls === p.cls), others = same.filter((q) => q.y !== p.y);
      const rank = same.slice().sort((u, w) => w.v - u.v).findIndex((q) => q.y === p.y) + 1;
      const o = { class: p.cls, classYears: same.map((q) => q.y), classMean: others.length ? Math.round(others.reduce((s, q) => s + q.v, 0) / others.length) : null,
        rank: rank + ' of ' + same.length, expected: reg && p.st != null ? Math.round(reg.a + reg.b * p.st / 1e6) : null };
      o.vsClass = o.classMean == null ? null : p.v - o.classMean; o.vsExpected = o.expected == null ? null : p.v - o.expected;
      if (c === 'basin') cards[p.y].basin.supply = o; else cards[p.y].projects[c].supply = o;
    });
  });
}

/*
 * "Realistic target curve" prototype. From the 1st of each month Feb–Jul of a year, for a storage project: start from
 * the actual storage that day; for each other year on record, take its daily inflow from that date to 31 Jul (scaled
 * by the square root of this year's / that year's inflow volume since 1 Jan — a crude analog for the snowpack and
 * soil moisture to date), release only the minimum in force, never above the rule curve (the excess passes). The
 * median of those paths is the best realistic refill from that date; p10–p90 its spread. Output: the 15-May pool the
 * curve expected at each issue date vs the actual 15-May pool and the rule curve.
 */
function curvePrototype(years, codes) {
  const daily = {}, data = {};
  years.forEach((y) => {
    const f = path.join(DIR, 'inputs', y + '.json.gz');
    if (!fs.existsSync(f)) return;
    const inp = BT.fromDoc(FX.load(f)), a = SC.yearStart(y);
    data[y] = inp; daily[y] = {};
    codes.forEach((c) => { const x = inp.data[c]; if (!x) return; const o = []; for (let d = 0; d < 366; d++) o.push(BT.meanOver(x.inflow, a + d * DAY, a + (d + 1) * DAY)); daily[y][c] = o; });
  });
  const out = {};
  [2015, 2021, 2026].filter((y) => data[y]).forEach((y) => {
    out[y] = {};
    codes.forEach((c) => {
      const x = data[y].data[c]; if (!x || !x.rating) return;
      const rt = D.makeRating(x.rating.xs, x.rating.ys), a = SC.yearStart(y), dMay = Math.round((Date.UTC(y, 4, 15, 20) - a) / DAY), dJul = Math.round((Date.UTC(y, 6, 31, 20) - a) / DAY);
      const actMay = BT.at(x.elev, a + dMay * DAY + 12 * HOUR), ruleMay = BT.at(x.rule, a + dMay * DAY + 12 * HOUR), rows = [];
      [1, 2, 3, 4, 5, 6].forEach((m) => {
        const d0 = Math.round((Date.UTC(y, m, 1, 20) - a) / DAY), e0 = BT.at(x.elev, a + d0 * DAY + 12 * HOUR);
        if (e0 == null) return;
        const vol = (yy, k) => { let s = 0, ok = 0; for (let d = 0; d < k; d++) { const v = daily[yy] && daily[yy][c] && daily[yy][c][d]; if (v != null) { s += v; ok++; } } return ok > k * 0.8 ? s / ok : null; };
        const vY = vol(y, d0), atMay = [], atJul = [];
        years.filter((z) => z !== y && daily[z] && daily[z][c]).forEach((z) => {
          const vZ = vol(z, d0), k = vY && vZ ? Math.sqrt(vY / vZ) : 1;
          let S = rt.stor(e0), ok = true;
          for (let d = d0; d <= dJul; d++) {
            const t = a + d * DAY + 12 * HOUR, I = daily[z][c][d], rule = BT.at(x.rule, t);
            if (I == null || rule == null) { ok = false; break; }
            S = Math.max(rt.storMin, Math.min(rt.stor(rule), S + (I * k - floorAt(c, t)) * 24 * AF));
            if (d === dMay) atMay.push(rt.elev(S));
          }
          if (ok) atJul.push(rt.elev(S));
        });
        if (atMay.length < 5) return;
        const q = (arr, p) => { const b = arr.slice().sort((u, v) => u - v); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
        rows.push({ from: SC.dayKey(a + d0 * DAY), poolThen: r2(e0), may15: { p10: r2(q(atMay, 0.1)), median: r2(q(atMay, 0.5)), p90: r2(q(atMay, 0.9)), n: atMay.length } });
      });
      out[y][c] = { actualMay15: r2(actMay), ruleMay15: r2(ruleMay), byIssue: rows };
    });
  });
  return out;
}

function main() {
  let years = process.argv.slice(2).filter((x) => /^\d{4}$/.test(x)).map(Number);
  const have = fs.existsSync(path.join(DIR, 'inputs')) ? fs.readdirSync(path.join(DIR, 'inputs')).filter((f) => /^\d{4}\.json\.gz$/.test(f)).map((f) => +f.slice(0, 4)).sort() : [];
  if (!years.length) years = have;
  const cards = {};
  have.forEach((y) => { try { cards[y] = JSON.parse(fs.readFileSync(path.join(DIR, y + '.json'), 'utf8')); } catch (e) { /* no card */ } });
  years.filter((y) => cards[y]).forEach((y) => {
    const b = benchmarkYear(y, path.join(DIR, 'inputs', y + '.json.gz'), cards[y]);
    Object.keys(b.projects).forEach((c) => { cards[y].projects[c].benchmark = b.projects[c]; });
    cards[y].basin.benchmark = b.basin;
    console.log(y + ' basin composite ' + b.basin.composite + ', all in band ' + b.basin.allInBandActual + '% (achievable ' + b.basin.allInBandAchievable + '%) | ' + Object.keys(b.projects).map((c) => c + ' ' + b.projects[c].composite + ' (band ' + b.projects[c].pool.actual + '/' + b.projects[c].pool.achievable + ')').join(' '));
  });
  supplyContext(cards);
  Object.keys(cards).forEach((y) => {
    const d = cards[y];
    d.notes = (d.notes || []).filter((n) => !/^Benchmark|^Composite|^Supply|^reach/.test(n)).concat([
      'Benchmark (achievable): the schedule engine replayed each day with the inflow that actually came over the next 7 days (hindsight), today’s rules (minimums, ramps, Salem / Albany balance), from the actual pools on 1 Jan, its releases followed; 6-hour means; to 8 days before the year’s end. Not a true optimum: what a rule-following plan with perfect inflow foresight reaches. pool.onAchievableDays = share of the replay’s in-band days on which the actual pool was in band too (when the replay had ≥ 10 such days).',
      'reach (physical bound): the highest pool reachable each day releasing only the minimum (for Lookout Point, Detroit, Green Peter: the minimum of the dam below) since 1 Jan with the inflow that came; daysOutOfReach = days the target (its lower edge) was more than 0.5 ft above it — out of reach whatever the operation; inBandOnReachable = days in band ÷ the other days.',
      'Composite 0–100: weights pool ' + WEIGHTS.pool + ', refill ' + WEIGHTS.refill + ', minimum ' + WEIGHTS.minimum + ', ramps ' + WEIGHTS.ramps + ', temperature ' + WEIGHTS.temp + ' (missing ones dropped). pool = (median miss of the replay + 1 ft) ÷ (actual median miss + 1 ft), ≤ 1; refill = 15-May storage above the year’s lowest rule-curve storage, actual ÷ achievable (≤ 1); minimum = days met actual ÷ achievable (≤ 1); ramps = 1 − breach days ÷ ' + RAMP_ZERO_DAYS + '; temperature = share of days met.',
      'Supply: the composite vs the other years of the same water-supply class (mean, rank) and vs a least-squares line on 15-May system storage across the years on file (expected; 12 years, a rough guide).'
    ]);
    fs.writeFileSync(path.join(DIR, y + '.json'), JSON.stringify(d) + '\n');
  });
  // index.json: add the composite to each summary row.
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
    Object.keys(idx.summary).forEach((y) => { const d = cards[y]; if (!d) return; idx.summary[y].composite = d.basin.benchmark ? d.basin.benchmark.composite : null; Object.keys(idx.summary[y].projects).forEach((c) => { const b = d.projects[c] && d.projects[c].benchmark; idx.summary[y].projects[c].composite = b ? b.composite : null; idx.summary[y].projects[c].poolAchievable = b ? b.pool.achievable : null; }); });
    fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(idx) + '\n');
  } catch (e) { /* no index */ }
  const proto = curvePrototype(have, ['DET', 'LOP', 'GPR', 'CGR', 'HCR', 'BLU']);
  fs.writeFileSync(path.join(DIR, 'curve-prototype.json'), JSON.stringify({ built: new Date().toISOString().slice(0, 10), note: 'Prototype (not shown on the site). See scripts/scorecards-context.js curvePrototype.', years: proto }) + '\n');
}

if (require.main === module) main();
module.exports = { benchmarkYear, supplyContext, curvePrototype, WEIGHTS };
