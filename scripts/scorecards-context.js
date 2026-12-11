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
const RA = require('../js/ramps.js');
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

// Storage at an elevation, clamped to the elevation–storage table.
function st(rt, e) { const lo = rt.elev(rt.storMin), hi = rt.elev(rt.storMax); return rt.stor(Math.max(lo, Math.min(hi, e))); }
// Mean release over one day ramping from q0 toward the extreme (dir 'up': to cap; 'down': to floor) as fast as the
// hourly limits in force allow (js/ramps.js; no published limit = immediate).
function rampMean(code, q0, dir, t0, cap, floor, stage) {
  let q = q0, s = 0;
  for (let h = 0; h < 24; h++) {
    const L = RA.ruleAt(code, t0) ? RA.limit(code, q, dir, t0 + h * HOUR, stage) : { cfs: null };
    const step = L.cfs == null ? Infinity : L.cfs;
    q = dir === 'up' ? Math.min(cap, q + step) : Math.max(floor, q - step);
    s += q;
  }
  return s / 24;
}

/*
 * Upper bounds (actual ≤ bound by construction: a day the actual met counts as feasible too; such days the bound model
 * missed are reported as `outside`):
 *   minimum  days the minimum could be released at all: storage above the bottom of the elevation–storage table (plus,
 *            for a re-regulating dam, the upstream project's) and the day's inflow cover a day of the minimum;
 *   pool     "reachable": days whose band (at 00:00) could be reached from the previous day's actual pool with one day of
 *            releases between the slowest and fastest the hourly ramp limits allow from the previous release, within
 *            0 … the outlet capacity (highest hourly release 2015–2026) and the minimum — per day, ignoring path dependence;
 *   refill   the highest 15-May pool reachable releasing only the minimum from 1 Feb; score = actual storage gain since
 *            1 Feb ÷ the bound's gain toward min(that pool, the rule curve), ≤ 1;
 *   Salem / Albany  days the gauged flow plus what the projects above could have added in a day (ramp-limited, from
 *            storage above the bottom of their tables) reaches the mainstem minimum.
 * The engine replay with hindsight inflow is kept as `modelPlan` (a benchmark, not a ceiling).
 */
function benchmarkYear(y, inputs, card, caps) {
  const fx = FX.load(inputs), inp = BT.fromDoc(fx), a = SC.yearStart(y), end = fx.packed.end || fx.today;
  const dEnd = Math.min(end - 8 * DAY, SC.yearStart(y + 1) - DAY);
  const r = BT.replay(inp, { windows: [[a, dEnd]], perfectInflow: true, trace: true });
  const sum = { projects: {}, basin: {} }, perDay = {}, extra = {};   // extra[t0][code]: cfs a project could have added that day
  const rts = {};
  EN.ORDER.forEach((c) => { const x = inp.data[c]; try { rts[c] = x && x.rating ? D.makeRating(x.rating.xs, x.rating.ys) : null; } catch (e) { rts[c] = null; } });
  const avail = (c, t) => { const x = inp.data[c], rt = rts[c], e = x ? BT.at(x.elev, t) : null; if (!rt || e == null) return 0; try { return Math.max(0, st(rt, e) - rt.storMin); } catch (er) { return 0; } };
  EN.ORDER.forEach((c) => {
    const tr = r.trace && r.trace[c], x = inp.data[c], cp = card.projects[c], rt = rts[c];
    if (!tr || !tr.length || !x || !cp) return;
    const band = inBandFn(c, x), power = !!C.POWER_POOL[c], cap = caps[c] || Infinity;
    const rr = RA.RULES[c], gr = rr && rr.gage ? fx.gages[rr.gage] : null;
    let stage = null; try { stage = gr ? D.stageFromRating(gr.xs, gr.ys, 0, rr.gage, 'USGS') : null; } catch (e) { stage = null; }
    let n = 0, act = 0, mp = 0, bnd = 0, outP = 0, mN = 0, mAct = 0, mMp = 0, mB = 0, outM = 0; const missA = [], missM = [];
    tr.forEach((d, i) => {
      const t = d.t0 + 12 * HOUR, A = band(t, d.actPool, d.actQ), M = band(t, d.pool, d.q);
      // Pool: reachable from yesterday's actual pool in one day?
      if (A && i > 0 && rt) {
        const p0 = tr[i - 1], e0 = p0.actPool, q0 = BT.at(x.out, p0.t0), I = BT.meanOver(x.inflow, p0.t0, p0.t0 + DAY);
        if (e0 != null && q0 != null && I != null) {
          n++; if (A.inBand) act++; if (M && M.inBand) mp++; missA.push(A.miss); if (M) missM.push(M.miss);
          const fl = floorAt(c, p0.t0 + 12 * HOUR), S0 = st(rt, e0), canMin = S0 - rt.storMin + I * 24 * AF >= fl * 24 * AF;
          const qHi = rampMean(c, q0, 'up', p0.t0, Math.max(cap, q0), 0, stage), qLo = rampMean(c, q0, 'down', p0.t0, cap, canMin ? Math.min(fl, q0) : 0, stage);
          const eLo = rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, S0 + (I - qHi) * 24 * AF))), eHi = rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, S0 + (I - qLo) * 24 * AF)));
          const g = C.governing(c, t, BT.at(x.rule, t), x.pub ? x.pub.at(t) : null, 'limit', d.actPool), bb = SS.bands(c, { rt, pool: d.actPool, release: d.actQ }), tol = bb.kind === 'power' ? 0 : bb.pool;
          const lo = (g.band ? g.band[0] : g.v) - tol, hi = (g.band ? g.band[1] : g.v) + tol;
          const ok = hi >= eLo - 1e-6 && lo <= eHi + 1e-6;
          if (ok || A.inBand) bnd++; if (A.inBand && !ok) outP++;
          const k = d.t0; (perDay[k] = perDay[k] || { n: 0, act: 0, bnd: 0 }); if (!power) { perDay[k].n++; if (A.inBand) perDay[k].act++; if (ok || A.inBand) perDay[k].bnd++; }
          // What this project could have added to the river that day (for Salem / Albany).
          (extra[p0.t0] = extra[p0.t0] || {})[c] = Math.max(0, Math.min(qHi - q0, (S0 - rt.storMin) / (24 * AF) + I - q0));
        }
      }
      // Minimum: could it be released at all?
      const mf = MF.projectMin(c, t, true);
      if (mf && mf.cfs > 0 && d.actQ != null) {
        mN++; const sl = Math.max(10, 0.02 * mf.cfs), met = d.actQ >= mf.cfs - sl;
        const I = BT.meanOver(x.inflow, d.t0, d.t0 + DAY) || 0, up = EN.FEEDS[c] ? avail(EN.FEEDS[c], d.t0) : 0;
        const can = avail(c, d.t0) + up + I * 24 * AF >= mf.cfs * 24 * AF;
        if (met) mAct++; if (d.q >= mf.cfs - sl) mMp++; if (can || met) mB++; if (met && !can) outM++;
      }
    });
    // Out-of-reach days (kept): highest pool reachable releasing only the minimum since 1 Jan.
    let reach = null;
    if (!power && rt) {
      try {
        let S = tr[0].actPool != null ? st(rt, tr[0].actPool) : null, out = 0, okN = 0, inOk = 0;
        tr.forEach((d) => {
          if (S == null) return;
          const t = d.t0 + 12 * HOUR, eMax = rt.elev(Math.min(rt.storMax, S)), g = C.governing(c, t, BT.at(x.rule, t), x.pub ? x.pub.at(t) : null, 'limit', d.actPool);
          if (g && d.actPool != null) { const lo = g.band ? g.band[0] : g.v, A = band(t, d.actPool, d.actQ); if (lo > eMax + 0.5) out++; else { okN++; if (A && A.inBand) inOk++; } }
          const I = BT.meanOver(x.inflow, d.t0, d.t0 + DAY);
          S = Math.max(rt.storMin, S + ((I == null ? 0 : I) - floorAt(c, t)) * 24 * AF);
        });
        reach = { daysOutOfReach: out, n: out + okN, inBandOnReachable: pct(inOk, okN) };
      } catch (e) { reach = null; }
    }
    // Refill bound: from 1 Feb, minimum releases only, to 15 May.
    let refill = null;
    const f1 = tr.find((d) => SC.dayKey(d.t0).slice(5) === '02-01'), may = tr.find((d) => SC.dayKey(d.t0).slice(5) === '05-15');
    if (!power && rt && f1 && may && f1.actPool != null && may.actPool != null) {
      try {
        let S = st(rt, f1.actPool);
        tr.filter((d) => d.t0 >= f1.t0 && d.t0 < may.t0).forEach((d) => { const I = BT.meanOver(x.inflow, d.t0, d.t0 + DAY) || 0; S = Math.max(rt.storMin, Math.min(rt.storMax, S + (I - floorAt(c, d.t0 + 12 * HOUR)) * 24 * AF)); });
        const s0 = st(rt, f1.actPool), sA = st(rt, may.actPool), rule = BT.at(x.rule, may.t0), sB = Math.max(S, sA);
        // Goal: the governing target on 15 May (its lower edge for a band, e.g. Cougar's delayed refill to 1,571 ft).
        const g = C.governing(c, may.t0 + 12 * HOUR, rule, x.pub ? x.pub.at(may.t0 + 12 * HOUR) : null, 'limit', may.actPool), tg = g ? (g.band ? g.band[0] : g.v) : rule;
        const goal = Math.min(sB, tg != null ? st(rt, tg) : sB);
        refill = { feb1: r2(f1.actPool), actual: r2(may.actPool), bound: r2(rt.elev(sB)), rule: r2(rule), target: r2(tg), modelPlan: r2(may.pool),
          score: goal > s0 + 1000 ? r2(clamp01((sA - s0) / (goal - s0))) : (sA >= goal - 1000 ? 1 : null) };
      } catch (e) { refill = null; }
    }
    const sc = {
      pool: bnd ? r2(act / bnd) : null,
      refill: refill ? refill.score : null,
      minimum: mB ? r2(mAct / mB) : null,
      ramps: cp.ramps && !cp.ramps.unrestricted && cp.ramps.days != null ? r2(clamp01(1 - cp.ramps.days / RAMP_ZERO_DAYS)) : null,
      temp: cp.temp && cp.temp.met != null ? r2(cp.temp.met / 100) : null
    };
    let w = 0, s = 0; Object.keys(WEIGHTS).forEach((k) => { if (sc[k] != null) { w += WEIGHTS[k]; s += WEIGHTS[k] * sc[k]; } });
    sum.projects[c] = {
      pool: { n, actual: pct(act, n), bound: pct(bnd, n), modelPlan: pct(mp, n), outside: outP, medianMissActual: r2(median(missA)), medianMissModelPlan: r2(median(missM)) },
      reach, refill, minimum: mN ? { n: mN, actual: pct(mAct, mN), bound: pct(mB, mN), modelPlan: pct(mMp, mN), outside: outM } : null, scores: sc, composite: w ? Math.round(100 * s / w) : null };
  });
  // Basin: all storage projects in band / reachable the same day; Salem / Albany bound.
  const days = Object.keys(perDay).map((k) => perDay[k]).filter((d) => d.n >= 9);
  const comps = Object.keys(sum.projects).map((c) => sum.projects[c].composite).filter((v) => v != null);
  const tier = card.basin.tier || 'mid', main = {};
  ['salem', 'albany'].forEach((id) => {
    const pt = EN.POINTS.filter((p) => p.id === id)[0], srs = inp.ms[id];
    let n = 0, met = 0, b = 0, out = 0;
    Object.keys(extra).map(Number).sort((u, v) => u - v).forEach((t0) => {
      const mm = MF.mainstemMin(t0 + 12 * HOUR, tier), min = id === 'salem' ? mm.salemInst : mm.albany, q = srs ? BT.meanOver(srs, t0, t0 + DAY) : null;
      if (min == null || q == null) return;
      const add = pt.codes.reduce((acc, c) => acc + (extra[t0][EN.FEEDS[c] && extra[t0][EN.FEEDS[c]] != null ? EN.FEEDS[c] : c] || 0), 0);
      n++; const ok = q >= min, can = q + add >= min; if (ok) met++; if (ok || can) b++; if (ok && !can) out++;
    });
    main[id] = { n, actual: pct(met, n), bound: pct(b, n), modelPlan: r.basin[id].days ? r1(r.basin[id].suggested * 100) : null };
  });
  sum.basin = { days: days.length, allInBandActual: pct(days.filter((d) => d.act === d.n).length, days.length), allReachable: pct(days.filter((d) => d.bnd === d.n).length, days.length),
    meanInBandActual: days.length ? r1(days.reduce((q, d) => q + d.act / d.n, 0) / days.length * 100) : null, meanReachable: days.length ? r1(days.reduce((q, d) => q + d.bnd / d.n, 0) / days.length * 100) : null,
    salem: main.salem, albany: main.albany,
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
  // Outlet capacity stand-in: each project's highest hourly release 2015–2026.
  const caps = {};
  Object.keys(cards).forEach((y) => Object.keys(cards[y].projects).forEach((c) => { const ph = cards[y].projects[c].peaks && cards[y].projects[c].peaks.releaseHour; if (ph && ph.cfs != null) caps[c] = Math.max(caps[c] || 0, ph.cfs); }));
  years.filter((y) => cards[y]).forEach((y) => {
    const b = benchmarkYear(y, path.join(DIR, 'inputs', y + '.json.gz'), cards[y], caps);
    Object.keys(b.projects).forEach((c) => { cards[y].projects[c].benchmark = b.projects[c]; });
    cards[y].basin.benchmark = b.basin;
    console.log(y + ' basin ' + b.basin.composite + ', all in band ' + b.basin.allInBandActual + '% (all reachable ' + b.basin.allReachable + '%) Salem ' + b.basin.salem.actual + '/' + b.basin.salem.bound + ' Albany ' + b.basin.albany.actual + '/' + b.basin.albany.bound + ' | ' + Object.keys(b.projects).map((c) => c + ' ' + b.projects[c].composite + ' (' + b.projects[c].pool.actual + '/' + b.projects[c].pool.bound + ')').join(' '));
  });
  supplyContext(cards);
  Object.keys(cards).forEach((y) => {
    const d = cards[y];
    d.notes = (d.notes || []).filter((n) => !/^Benchmark|^Bounds|^Model plan|^Composite|^Supply|^reach/.test(n)).concat([
      'Bounds (upper limits; actual ≤ bound always — a day the actual met counts as feasible, and `outside` counts those days the bound model itself missed): minimum = days the minimum could be released at all (storage above the bottom of the elevation–storage table, plus the upstream project’s for a re-regulating dam, plus the day’s inflow); pool “reachable” = days whose band at 00:00 could be reached from the previous day’s actual pool with one day of releases between the slowest and fastest the hourly ramp limits allow from the previous release (0 to the outlet capacity, taken as the highest hourly release 2015–2026; not below the minimum where it could be released) — per day, ignoring path dependence, so generous; refill bound = the highest 15-May pool reachable releasing only the minimum from 1 Feb; Salem / Albany = days the gauged flow plus what the projects above could have added within a day (ramp limits, storage) reaches the minimum. 6-hour means; to 8 days before the year’s end.',
      'reach: the highest pool reachable each day releasing only the minimum (for Lookout Point, Detroit, Green Peter: the minimum of the dam below) since 1 Jan with the inflow that came; daysOutOfReach = days the target (its lower edge) was more than 0.5 ft above it — out of reach whatever the operation.',
      'Model plan (benchmark, not a ceiling): the schedule engine replayed each day with the inflow that actually came over the next 7 days, today’s rules, from the actual pools on 1 Jan, its releases followed. USACE can do better than it.',
      'Composite 0–100: weights pool ' + WEIGHTS.pool + ', refill ' + WEIGHTS.refill + ', minimum ' + WEIGHTS.minimum + ', ramps ' + WEIGHTS.ramps + ', temperature ' + WEIGHTS.temp + ' (missing ones dropped). pool = days in band ÷ reachable days; refill = actual storage gain 1 Feb – 15 May ÷ the bound’s gain toward min(bound, the governing target on 15 May), ≤ 1; minimum = days met ÷ days it could be met; ramps = 1 − breach days ÷ ' + RAMP_ZERO_DAYS + '; temperature = share of days met.',
      'Supply: the composite vs the other years of the same water-supply class (mean, rank) and vs a least-squares line on 15-May system storage across the years on file (expected; 12 years, a rough guide).'
    ]);
    fs.writeFileSync(path.join(DIR, y + '.json'), JSON.stringify(d) + '\n');
  });
  // index.json: add the composite to each summary row.
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
    Object.keys(idx.summary).forEach((y) => { const d = cards[y]; if (!d) return; idx.summary[y].composite = d.basin.benchmark ? d.basin.benchmark.composite : null; Object.keys(idx.summary[y].projects).forEach((c) => { const b = d.projects[c] && d.projects[c].benchmark; idx.summary[y].projects[c].composite = b ? b.composite : null; idx.summary[y].projects[c].poolBound = b ? b.pool.bound : null; delete idx.summary[y].projects[c].poolAchievable; }); });
    fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(idx) + '\n');
  } catch (e) { /* no index */ }
  const proto = curvePrototype(have, ['DET', 'LOP', 'GPR', 'CGR', 'HCR', 'BLU']);
  fs.writeFileSync(path.join(DIR, 'curve-prototype.json'), JSON.stringify({ built: new Date().toISOString().slice(0, 10), note: 'Prototype (not shown on the site). See scripts/scorecards-context.js curvePrototype.', years: proto }) + '\n');
}

if (require.main === module) main();
module.exports = { benchmarkYear, supplyContext, curvePrototype, WEIGHTS };
