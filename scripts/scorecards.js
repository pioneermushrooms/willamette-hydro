#!/usr/bin/env node
/*
 * Yearly scorecards: how USACE operations met the published rules, per project and for the basin, by calendar year
 * (1 Jan – 31 Dec, Pacific days). -> data/scorecards/YYYY.json + index.json. Needs CWMS and USGS: GitHub Actions
 * (schedule-backtest.yml: the current year monthly; past years on demand).
 *
 *   node scripts/scorecards.js 2015 2016 …     build these years
 *   node scripts/scorecards.js current         this year (and last year during January; a year with no ended day is skipped)
 *   --cache DIR                                keep / reuse the fetched hourly inputs there (YYYY.json.gz)
 *
 * Per project and year (each metric with its n; days without data are counted as gaps):
 *   pool     daily mean pool vs the governing target (js/schedule-core.js governing: lower of rule curve and the
 *            published target in force that day; Dexter / Big Cliff: their power pool; Cougar's summer refill to the
 *            temperature tower's level): % of days within the pool band (js/schedule-score.js bands), median / max ft
 *            off; days above the rule curve outside flood events;
 *   refill   pool on 15 May vs the rule curve and the governing target; the highest pool 1 Feb – 31 Jul vs the top
 *            of the rule curve;
 *   minimum  % of days whose mean release met the minimum in force (js/minflows.js projectMin: WFOP 2026 tables from
 *            23 Feb 2026, else the NMFS 2024 BiOp tables; high / low level from the pool vs 90 % of the rule curve);
 *   ramps    hourly release changes beyond the hourly limit in force (js/ramps.js limit: WFOP 2026 / 2025 tables,
 *            flood-season rates above each project's threshold, day / night by the clock);
 *   temp     % of in-season days meeting the rule (agency band, else the 2024–25 TMDL surrogate) as in
 *            scripts/schedule-score.js;
 *   peaks    highest daily mean and hourly release, highest pool, with dates.
 * Basin: Salem / Albany daily flow vs the mainstem minimum of the year's water-supply tier; the designation
 * (data/schedule/wateryear.json); system storage on 15 May.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const H = require('../js/data.js');
H.ratings = require('../js/ratings.js');
H.levels = require('../js/cwms-levels.js');
H.layers = require('../js/layers.js');
H.history = require('../js/history.js');
const MF = require('../js/minflows.js');
const C = require('../js/schedule-core.js');
const EN = require('../js/schedule-engine.js');
const D = require('../js/drawdown.js');
const RA = require('../js/ramps.js');
const WY = require('../js/wateryear.js');
const SS = require('../js/schedule-score.js');
const TT = require('../js/temptargets.js');
const BT = require('./schedule-backtest.js');
const { pacificMidnight } = require('./schedule.js');

const HOUR = 3600e3, DAY = 24 * HOUR;
const DIR = path.join(__dirname, '..', 'data', 'scorecards');
const byCode = {};
H.projects.forEach((p) => { byCode[p.code] = p; });

// Tolerances (labelled in the notes).
const RAMP_SLACK = 1.1, RAMP_MIN_CFS = 10;   // a breach: |hourly change| > 1.1 × the limit + 10 cfs
const MIN_SLACK = (cfs) => Math.max(10, 0.02 * cfs);   // daily mean ≥ minimum − max(10 cfs, 2 %)
const ABOVE_RULE_FT = 0.5, FLOOD_PCT = 0.95, FLOOD_DAYS = 7;
const REFILL_MD = '05-15', CONS = ['02-01', '07-31'];

const r1 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const r0 = (x) => (x == null || !isFinite(x) ? null : Math.round(x));
const pct = (a, b) => (b ? Math.round(1000 * a / b) / 10 : null);
function median(a) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }
function quant(a, q) { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(q * b.length))]; }
function yearStart(y) { return pacificMidnight(Date.UTC(y, 0, 1, 20)); }
function dayKey(t) { return new Date(t + 12 * HOUR - 8 * HOUR).toISOString().slice(0, 10); }   // Pacific date of a day start

// ---- Fetch (GitHub Actions) -----------------------------------------------------------------------------------
async function retry(fn, n) { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= (n || 3)) throw e; await new Promise((r) => setTimeout(r, 3000 * (i + 1))); } } }
// A long CWMS window in 31-day requests, reduced to hourly means.
async function cwmsHourly(spec, a, b) {
  const chunks = [];
  for (let s = a; s < b; s += 31 * DAY) chunks.push([s, Math.min(b, s + 31 * DAY)]);
  const parts = [];
  for (let i = 0; i < chunks.length; i++) parts[i] = await retry(() => H.fetchCwms(spec, chunks[i][0], chunks[i][1]), 3).catch(() => ({ t: [], v: [] }));
  return H.history.joinChunks(parts, chunks, HOUR);
}
// Series { t, v } of hourly means -> array of n hourly values from a (null = gap).
function toHours(s, a, n) {
  const o = new Array(n).fill(null);
  if (!s || !s.t) return o;
  for (let i = 0; i < s.t.length; i++) { const k = Math.floor((s.t[i] - a) / HOUR); if (k >= 0 && k < n && isFinite(s.v[i])) o[k] = Math.round(s.v[i] * 100) / 100; }
  return o;
}
async function usgsDaily(sites, code, stat, a, b) {
  const by = {};
  const j = await retry(() => H.usgsFetch({ sites, codes: [code], daily: true, stat, start: a, end: b }, 120000), 3).catch(() => null);
  ((j && j.value && j.value.timeSeries) || []).forEach((ts) => {
    const site = ts.sourceInfo.siteCode[0].value, s = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)[code];
    if (!s) return;
    const o = by[site] = by[site] || {};
    s.t.forEach((t, i) => { o[new Date(t - 8 * HOUR + 12 * HOUR).toISOString().slice(0, 10)] = s.v[i]; });
  });
  return by;
}

async function fetchYear(y, now) {
  const a = yearStart(y), end = Math.min(yearStart(y + 1), pacificMidnight(now)), n = Math.round((end - a) / HOUR);
  const raw = { year: y, start: a, end, hours: n, projects: {}, gages: {}, ms: {}, temp: {} };
  for (const code of EN.ORDER) {
    const p = byCode[code];
    const [E, Q, I] = [await cwmsHourly(p.series.elev, a, end), await cwmsHourly(p.series.out, a, end), await cwmsHourly(p.series.inflow, a, end)];
    const rule = await H.fetchCwms(p.series.rule, a - 2 * DAY, end + 2 * DAY).catch(() => ({ t: [], v: [] }));
    const rating = await H.ratings.load(H.ratings.cwmsDefs('storage', code)[0]).then((e) => e.data.kind === '1d' ? { xs: e.data.xs, ys: e.data.ys } : null).catch(() => null);
    const lv = await H.levels.fetchProjectLevels(code).catch(() => null);
    raw.projects[code] = { E: toHours(E, a, n), Q: toHours(Q, a, n), I: toHours(I, a, n), rule: { t: rule.t, v: rule.v }, rating, lv };
    console.log(y + ' ' + code + ': elev ' + raw.projects[code].E.filter((v) => v != null).length + ' h, out ' + raw.projects[code].Q.filter((v) => v != null).length + ' h, inflow ' + raw.projects[code].I.filter((v) => v != null).length + ' h, rule ' + rule.t.length + (rating ? '' : ', NO RATING'));
  }
  for (const code of Object.keys(RA.RULES)) {
    const site = RA.RULES[code].gage;
    if (!site || raw.gages[site]) continue;
    try { const e = await H.ratings.load(H.ratings.usgsDef(site)); raw.gages[site] = { xs: e.data.xs, ys: e.data.ys }; } catch (e) { console.log('gage rating ' + site + ' failed: ' + e.message); }
  }
  // Fallback: the USGS stage–discharge ratings stored with the schedule fixture (fetched for the backtest).
  try { const g = require('./schedule-fixture.js').load().gages || {}; Object.keys(g).forEach((site) => { if (!raw.gages[site] && g[site]) { raw.gages[site] = { xs: g[site].xs, ys: g[site].ys }; raw.gagesFrom = 'schedule fixture'; } }); } catch (e) { /* ft limits not graded */ }
  const ms = await usgsDaily(['14191000', '14174000'], '00060', '00003', a - 8 * DAY, end);
  raw.ms = { salem: ms['14191000'] || {}, albany: ms['14174000'] || {} };
  // Temperature: daily mean at the gauges below the dams; surrogate: daily max and mean flow at release / upstream gauges.
  const tsites = Array.from(new Set(Object.keys(TT.DAMS).map((c) => TT.DAMS[c].gauge)));
  const ssites = []; Object.keys(TT.SURROGATE || {}).forEach((c) => { const g = TT.SURROGATE[c]; [g.release].concat(g.up.map((u) => u.site)).forEach((x) => { if (ssites.indexOf(x) < 0) ssites.push(x); }); });
  raw.temp = { mean: await usgsDaily(tsites, '00010', '00003', a - 9 * DAY, end), tmax: await usgsDaily(ssites, '00010', '00001', a - 9 * DAY, end), q: await usgsDaily(ssites, '00060', '00003', a - 9 * DAY, end),
    levels: await TT.load().catch(() => ({})) };
  return raw;
}

// ---- Score (pure) ---------------------------------------------------------------------------------------------
function dayMean(arr, d) { let s = 0, k = 0; for (let h = d * 24; h < d * 24 + 24 && h < arr.length; h++) if (arr[h] != null) { s += arr[h]; k++; } return k >= 12 ? s / k : null; }
function dayMax(arr, d) { let m = null, mh = null; for (let h = d * 24; h < d * 24 + 24 && h < arr.length; h++) if (arr[h] != null && (m == null || arr[h] > m)) { m = arr[h]; mh = h; } return { v: m, h: mh }; }

function scoreProject(code, x, raw, ctx) {
  const a = raw.start, nD = Math.floor(raw.hours / 24), out = { n: { days: nD } };
  let rt = null; try { rt = x.rating ? D.makeRating(x.rating.xs, x.rating.ys) : null; } catch (e) { rt = null; }
  const pdata = BT.withPub(byCode[code], { elev: { t: [], v: [] }, out: { t: [], v: [] }, inflow: { t: [], v: [] }, rule: x.rule, lv: x.lv });
  const ruleAt = (t) => BT.at(pdata.rule, t), pubAt = (t) => (pdata.pub ? pdata.pub.at(t) : null);
  const pool = [], q = [], inf = [];
  for (let d = 0; d < nD; d++) { pool.push(dayMean(x.E, d)); q.push(dayMean(x.Q, d)); inf.push(dayMean(x.I, d)); }
  out.n.pool = pool.filter((v) => v != null).length; out.n.release = q.filter((v) => v != null).length;
  // Flood events: a day with inflow at or above the year's 95th percentile daily inflow, and the 7 days after it.
  const thr = quant(inf.filter((v) => v != null), FLOOD_PCT), flood = new Array(nD).fill(false);
  for (let d = 0; d < nD; d++) if (thr != null && inf[d] != null && inf[d] >= thr) for (let k = d; k <= d + FLOOD_DAYS && k < nD; k++) flood[k] = true;
  // 1. Pool vs governing target.
  const power = !!C.POWER_POOL[code], misses = [], devs = [];
  let aboveT = 0, belowT = 0, within = 0, above = 0, aboveFlood = 0, aboveN = 0, worst = null;
  for (let d = 0; d < nD; d++) {
    const t = a + d * DAY + 12 * HOUR, e = pool[d];
    if (e == null) continue;
    const rule = ruleAt(t), g = C.governing(code, t, rule, pubAt(t), 'limit', e);
    if (!g) continue;
    const m = C.missFrom(g, e), b = SS.bands(code, { rt, pool: e, release: q[d] }), tol = b.kind === 'power' ? 0 : b.pool;
    misses.push(m); if (m <= tol + 1e-9) within++; else if (e > (g.band ? g.band[1] : g.v)) aboveT++; else belowT++;
    devs.push(e - (g.band ? Math.max(g.band[0], Math.min(g.band[1], e)) : g.v));
    if (!worst || m > worst.ft) worst = { ft: r2(m), date: dayKey(a + d * DAY), pool: r2(e), target: r2(g.band ? (e < g.band[0] ? g.band[0] : g.band[1]) : g.v) };
    if (!power && rule != null) { aboveN++; if (e > rule + ABOVE_RULE_FT) { if (flood[d]) aboveFlood++; else above++; } }
  }
  out.pool = { n: misses.length, withinBand: pct(within, misses.length), aboveBand: pct(aboveT, misses.length), belowBand: pct(belowT, misses.length), medianOff: r2(median(misses)), medianDev: r2(median(devs)), maxOff: worst,
    aboveRule: power ? null : { days: above, floodDays: aboveFlood, n: aboveN } };
  // 2. Refill.
  const di = (md) => { for (let d = 0; d < nD; d++) if (dayKey(a + d * DAY).slice(5) === md) return d; return null; };
  const dR = di(REFILL_MD);
  if (!power && dR != null) {
    const t = a + dR * DAY + 12 * HOUR, e = pool[dR], rule = ruleAt(t), g = e != null ? C.governing(code, t, rule, pubAt(t), 'limit', e) : null;
    let top = null; for (let d = 0; d < nD; d++) { const v = ruleAt(a + d * DAY + 12 * HOUR); if (v != null && (top == null || v > top)) top = v; }
    const c0 = di(CONS[0]), c1 = di(CONS[1]);
    let mx = null; if (c0 != null) for (let d = c0; d <= (c1 == null ? nD - 1 : c1); d++) { const m = dayMax(x.E, d); if (m.v != null && (!mx || m.v > mx.v)) mx = { v: m.v, date: dayKey(a + d * DAY) }; }
    out.refill = { date: dayKey(a + dR * DAY), pool: r2(e), rule: r2(rule), target: g ? r2(g.band ? g.band[0] : g.v) : null, belowRule: e != null && rule != null ? r2(rule - e) : null,
      maxPool: mx ? { ft: r2(mx.v), date: mx.date } : null, ruleTop: r2(top), maxBelowTop: mx && top != null ? r2(top - mx.v) : null };
  } else out.refill = null;
  // 3. Minimum flows.
  const up = EN.FEEDS[code] && raw.projects[EN.FEEDS[code]], upRt = (() => { try { return up && up.rating ? D.makeRating(up.rating.xs, up.rating.ys) : null; } catch (e) { return null; } })();
  const upRule = up ? BT.withPub(byCode[EN.FEEDS[code]], { elev: { t: [], v: [] }, out: { t: [], v: [] }, inflow: { t: [], v: [] }, rule: up.rule, lv: null }).rule : null;
  let mN = 0, mMet = 0, mWorst = null; const srcs = {};
  for (let d = 0; d < nD; d++) {
    const t = a + d * DAY + 12 * HOUR;
    if (q[d] == null) continue;
    let high = null;
    const hp = up ? dayMean(up.E, d) : pool[d], hr = up ? BT.at(upRule, t) : ruleAt(t), hrt = up ? upRt : rt;
    if (hp != null && hr != null && hrt) { try { high = hrt.stor(hp) >= 0.9 * hrt.stor(hr); } catch (e) { high = null; } }
    const mf = MF.projectMin(code, t, high);
    if (!mf || !(mf.cfs > 0)) continue;
    mN++; const set = t >= RA.EFF_2026 ? 'WFOP 2026' : 'NMFS 2024 BiOp'; srcs[set] = (srcs[set] || 0) + 1;
    if (q[d] >= mf.cfs - MIN_SLACK(mf.cfs)) mMet++;
    else if (!mWorst || mf.cfs - q[d] > mWorst.short) mWorst = { short: r0(mf.cfs - q[d]), date: dayKey(a + d * DAY), release: r0(q[d]), minimum: mf.cfs };
  }
  out.minimum = mN ? { n: mN, met: pct(mMet, mN), worst: mWorst, rules: srcs } : null;
  // 4. Ramping limits (hourly).
  const rr = RA.RULES[code];
  if (rr && !rr.unrestricted) {
    const gr = rr.gage ? raw.gages[rr.gage] : null;
    let stage = null; try { stage = gr ? D.stageFromRating(gr.xs, gr.ys, 0, rr.gage, 'USGS') : null; } catch (e) { stage = null; }
    let n = 0, br = 0, bUp = 0, bDn = 0, noLim = 0, wst = null; const days = {};
    for (let h = 1; h < x.Q.length; h++) {
      const q0 = x.Q[h - 1], q1 = x.Q[h];
      if (q0 == null || q1 == null) continue;
      n++;
      const dq = q1 - q0;
      if (Math.abs(dq) < RAMP_MIN_CFS) continue;
      const t = a + h * HOUR, L = RA.limit(code, q0, dq > 0 ? 'up' : 'down', t, stage);
      if (L.cfs == null || L.unrestricted) { noLim++; continue; }
      if (Math.abs(dq) > RAMP_SLACK * L.cfs + RAMP_MIN_CFS) {
        br++; if (dq > 0) bUp++; else bDn++; days[dayKey(a + Math.floor(h / 24) * DAY)] = 1;
        const ratio = Math.abs(dq) / Math.max(1, L.cfs);
        if (!wst || ratio > wst.ratio) wst = { ratio: r1(ratio), date: dayKey(a + Math.floor(h / 24) * DAY), hour: new Date(t - 8 * HOUR).toISOString().slice(11, 16) + ' PST', from: r0(q0), to: r0(q1), limit: r0(L.cfs), regime: L.regime };
      }
    }
    out.ramps = { hours: n, breaches: br, up: bUp, down: bDn, days: Object.keys(days).length, noLimitHours: noLim, worst: wst, rules: a + raw.hours * HOUR <= RA.EFF_2026 ? 'WFOP 2025 tables' : a >= RA.EFF_2026 ? 'WFOP 2026 tables' : 'WFOP 2025 to 22 Feb, 2026 from 23 Feb' };
  } else out.ramps = rr ? { unrestricted: true, note: rr.note || null } : null;
  // 5. Temperature.
  if (TT.DAMS[code] && ctx.temp) {
    const c = { hit: 0, close: 0, miss: 0 }; const kinds = {};
    for (let d = 0; d < nD; d++) { const g = ctx.temp(code, dayKey(a + d * DAY)); if (!g || !g.g) continue; c[g.g]++; kinds[g.k] = (kinds[g.k] || 0) + 1; }
    const nT = c.hit + c.close + c.miss;
    out.temp = nT ? { n: nT, met: pct(c.hit, nT), close: pct(c.close, nT), miss: pct(c.miss, nT), kinds } : null;
  } else out.temp = null;
  // 6. Peaks.
  let pq = null, ph = null, pe = null;
  for (let d = 0; d < nD; d++) if (q[d] != null && (!pq || q[d] > pq.cfs)) pq = { cfs: r0(q[d]), date: dayKey(a + d * DAY) };
  for (let h = 0; h < x.Q.length; h++) if (x.Q[h] != null && (!ph || x.Q[h] > ph.cfs)) ph = { cfs: r0(x.Q[h]), date: dayKey(a + Math.floor(h / 24) * DAY) };
  for (let h = 0; h < x.E.length; h++) if (x.E[h] != null && (!pe || x.E[h] > pe.ft)) pe = { ft: r2(x.E[h]), date: dayKey(a + Math.floor(h / 24) * DAY) };
  out.peaks = { releaseDay: pq, releaseHour: ph, pool: pe };
  out._pool15May = dR != null ? pool[dR] : null; out._rt = rt;
  return out;
}

function tempAccessor(T) {
  if (!T) return null;
  const sur = {}; Object.keys(T.tmax || {}).forEach((s) => { sur[s] = { tmax: T.tmax[s], q: (T.q || {})[s] || {} }; });
  return (code, key) => {
    const d = TT.DAMS[code];
    if (!d) return null;
    const tg = TT.get(code, Date.parse(key + 'T20:00:00Z'), T.levels || {});
    if (tg && tg.kind === 'agency') { const m = T.mean && T.mean[d.gauge] ? T.mean[d.gauge][key] : null; return SS.gradeTemp(tg, m); }
    if (TT.SURROGATE && TT.SURROGATE[code]) return SS.gradeSurrogate(TT.surrogate(code, key, sur));
    return null;
  };
}

function scoreYear(raw, wy, built) {
  const y = raw.year, a = raw.start, nD = Math.floor(raw.hours / 24), temp = tempAccessor(raw.temp), projects = {}, p15 = {};
  EN.ORDER.forEach((c) => {
    const x = raw.projects[c];
    if (!x) return;
    const s = scoreProject(c, x, raw, { temp });
    if (s._rt && s._pool15May != null && WY.RULE_RANGE[c]) p15[c] = { rt: s._rt, pool: s._pool15May };
    delete s._rt; delete s._pool15May;
    projects[c] = s;
  });
  // Basin.
  const des = wy && wy.years && wy.years[y] ? wy.years[y] : null, tier = des ? WY.tier(des.designation) : 'mid';
  const sal = raw.ms.salem || {}, alb = raw.ms.albany || {};
  const m = { salem: { n: 0, met: 0 }, salem7: { n: 0, met: 0 }, albany: { n: 0, met: 0 } };
  for (let d = 0; d < nD; d++) {
    const t = a + d * DAY + 12 * HOUR, k = dayKey(a + d * DAY), mm = MF.mainstemMin(t, tier);
    if (sal[k] != null && mm.salemInst != null) { m.salem.n++; if (sal[k] >= mm.salemInst) m.salem.met++; }
    if (mm.salem7 != null) { let s = 0, j = 0; for (let i = 0; i < 7; i++) { const v = sal[dayKey(a + (d - i) * DAY)]; if (v != null) { s += v; j++; } } if (j === 7) { m.salem7.n++; if (s / 7 >= mm.salem7) m.salem7.met++; } }
    if (alb[k] != null && mm.albany != null) { m.albany.n++; if (alb[k] >= mm.albany) m.albany.met++; }
  }
  const ss = WY.systemStorage(p15);
  const basin = { salem: { n: m.salem.n, met: pct(m.salem.met, m.salem.n) }, salem7: { n: m.salem7.n, met: pct(m.salem7.met, m.salem7.n) }, albany: { n: m.albany.n, met: pct(m.albany.met, m.albany.n) },
    designation: des ? des.designation : null, tier, storage15May: ss.n ? { af: r0(ss.af), n: ss.n } : null, storageMay10to20: des ? des.af : null };
  const old = y < 2024;
  return { year: y, kind: 'calendar year (Pacific days)', built: built || null, period: dayKey(a) + ' to ' + dayKey(a + (nD - 1) * DAY), days: nD, projects, basin,
    notes: [
      'Days: Pacific calendar days; a day counts only with ≥ 12 hourly values (else a gap, counted in n).',
      'Pool: medianDev = median of (pool − target), + above; daily mean vs the governing target in force that day (lower of the rule curve and the published injunction / IRRM target from its effective date; none before); band as the daily grades (max(0.5 ft, one day of the flow band over the pool area), ≤ 2 ft; power pools: inside). Above rule: > ' + ABOVE_RULE_FT + ' ft above the rule curve; flood days = daily inflow ≥ the year’s ' + Math.round(FLOOD_PCT * 100) + 'th percentile and the ' + FLOOD_DAYS + ' days after (an assumption, not a USACE flood definition).',
      'Rule curves: CWMS CENWP-CALC series for the year (today’s curves where CWMS has none for older years). Elevation–storage tables: today’s.',
      'Minimum flows: daily mean release ≥ the minimum − max(10 cfs, 2 %). WFOP 2026 tables from 23 Feb 2026, NMFS 2024 BiOp tables before' + (old ? ' — this year is graded against the 2024 BiOp (the 2008 BiOp tables in force then are not encoded)' : '') + '. High / low level: pool ≥ 90 % of the rule-curve storage.',
      'Ramps: hourly mean release (CWMS) change vs the hourly limit in force (js/ramps.js; WFOP 2025 tables applied before 23 Feb 2026' + (y < 2025 ? ', i.e. also to this year: older limits not encoded' : '') + '; ft/hr limits through today’s USGS stage–discharge rating); breach = change > ' + RAMP_SLACK + ' × limit + ' + RAMP_MIN_CFS + ' cfs. Daily limits (ft/day, % per day) not graded.',
      'Gage ratings (ft/hr limits): ' + (raw.gagesFrom ? 'the current USGS stage–discharge ratings stored with the schedule fixture (the USGS rating service refused the fetch)' : 'current USGS stage–discharge ratings') + '; ramps with no published up limit (Cottage Grove, Dorena, Fern Ridge) count those hours in noLimitHours.',
      'Temperature: agency band where published, else the 2024–25 ODEQ TMDL surrogate in its season' + (old ? ' — graded against the current rule (adopted later)' : '') + '.',
      'Basin: Salem / Albany USGS daily mean vs the mainstem minimum of the year’s water-supply tier (designation from data/schedule/wateryear.json; instantaneous minimums compared with daily means). Storage 15 May: system storage of the storage reservoirs on record that day.'
    ] };
}

// Years to build from the arguments: listed years, and 'current' = this Pacific year (and last year during January).
// A year whose first Pacific day has not ended yet has nothing to score: left out (on 1 Jan, 'current' is last year). Pure.
function yearsToBuild(args, now) {
  const years = args.filter((x, i) => /^\d{4}$/.test(x) && args[i - 1] !== '--cache').map(Number);
  if (args.indexOf('current') >= 0) { const y = new Date(now - 8 * HOUR).getUTCFullYear(); years.push(y); if (new Date(now - 8 * HOUR).getUTCMonth() === 0) years.push(y - 1); }
  return Array.from(new Set(years)).filter((y) => yearStart(y) + DAY <= now).sort();
}

function writeYear(doc) {
  if (!(doc.days >= 1)) throw new Error('scorecard ' + doc.year + ': no complete day to score');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, doc.year + '.json'), JSON.stringify(doc) + '\n');
  writeIndex();
}
// A year file with no scored day (left by an earlier run on 1 Jan) is removed, with its inputs. Returns true if removed.
function dropEmpty(y) {
  const f = path.join(DIR, y + '.json');
  let d = null; try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return false; }
  if (d.days >= 1) return false;
  fs.unlinkSync(f);
  try { fs.unlinkSync(path.join(DIR, 'inputs', y + '.json.gz')); } catch (e) { /* none */ }
  writeIndex();
  return true;
}
function writeIndex() {
  const years = fs.readdirSync(DIR).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => +f.slice(0, 4)).sort();
  const idx = { updated: new Date().toISOString().slice(0, 10), years, summary: {} };
  years.forEach((y) => {
    const d = JSON.parse(fs.readFileSync(path.join(DIR, y + '.json'), 'utf8')), s = {};
    Object.keys(d.projects).forEach((c) => { const p = d.projects[c]; s[c] = { pool: p.pool.withinBand, min: p.minimum ? p.minimum.met : null, ramps: p.ramps && !p.ramps.unrestricted ? p.ramps.breaches : null, temp: p.temp ? p.temp.met : null }; });
    idx.summary[y] = { days: d.days, designation: d.basin.designation, salem: d.basin.salem.met, albany: d.basin.albany.met, projects: s };
  });
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify(idx) + '\n');
}

/*
 * The year's inputs as 6-hour means in the schedule-fixture format (data/scorecards/inputs/YYYY.json.gz, ~0.3 MB):
 * pool, release, inflow, rule curve, elevation–storage table, the published target level, Salem / Albany daily, gage
 * ratings — what scripts/scorecards-context.js replays offline (achievable benchmark, supply context).
 */
function writeInputs(raw) {
  const FX = require('./schedule-fixture.js'), a = raw.start;
  const ser = (arr) => H.history.bucketMean({ t: arr.map((v, h) => a + h * HOUR + HOUR / 2).filter((t, h) => arr[h] != null), v: arr.filter((v) => v != null) }, 6 * HOUR);
  const daily = (m) => { const ks = Object.keys(m || {}).sort(); return { t: ks.map((k) => Date.parse(k + 'T20:00:00Z')), v: ks.map((k) => m[k]) }; };
  const cache = { fetchedAt: Date.now(), today: raw.end, days: Math.floor(raw.hours / 24), raw: {}, gages: raw.gages || {}, ms: { salem: daily(raw.ms.salem), albany: daily(raw.ms.albany) } };
  Object.keys(raw.projects).forEach((c) => { const x = raw.projects[c]; cache.raw[c] = { elev: ser(x.E), out: ser(x.Q), inflow: ser(x.I), rule: x.rule, rating: x.rating, lv: x.lv }; });
  const doc = FX.build(cache); doc.year = raw.year; doc.start = raw.start; doc.end = raw.end;
  fs.mkdirSync(path.join(DIR, 'inputs'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'inputs', raw.year + '.json.gz'), zlib.gzipSync(JSON.stringify(doc), { level: 9 }));
}

async function main() {
  const args = process.argv.slice(2), now = Date.now(), ci = args.indexOf('--cache'), cache = ci >= 0 ? args[ci + 1] : null;
  const years = yearsToBuild(args, now);
  // empty stubs (no scored day) from an earlier run are removed
  fs.existsSync(DIR) && fs.readdirSync(DIR).filter((f) => /^\d{4}\.json$/.test(f)).forEach((f) => { if (dropEmpty(+f.slice(0, 4))) console.log('removed ' + f + ': no scored day'); });
  let wy = null; try { wy = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'schedule', 'wateryear.json'), 'utf8')); } catch (e) { wy = null; }
  for (const y of years) {
    const cf = cache ? path.join(cache, y + '.json.gz') : null;
    let raw;
    if (cf && fs.existsSync(cf)) raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(cf)).toString());
    else { raw = await fetchYear(y, now); if (cf) { fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(cf, zlib.gzipSync(JSON.stringify(raw))); } }
    const doc = scoreYear(raw, wy, new Date(now).toISOString().slice(0, 10));
    writeYear(doc);
    if (raw.projects && raw.projects[EN.ORDER[0]] && raw.projects[EN.ORDER[0]].E) writeInputs(raw);
    console.log('wrote ' + y + ': ' + Object.keys(doc.projects).map((c) => { const p = doc.projects[c]; return c + ' pool ' + p.pool.withinBand + '% min ' + (p.minimum ? p.minimum.met : '-') + '% ramps ' + (p.ramps && !p.ramps.unrestricted ? p.ramps.breaches : '-') + ' temp ' + (p.temp ? p.temp.met : '-'); }).join(' · ') + ' | Salem ' + doc.basin.salem.met + '% Albany ' + doc.basin.albany.met + '% ' + doc.basin.designation);
  }
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { scoreYear, scoreProject, fetchYear, toHours, yearStart, dayKey, writeYear, writeInputs, yearsToBuild, dropEmpty };
