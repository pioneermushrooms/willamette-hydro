#!/usr/bin/env node
/*
 * Hindcast skill of the pool forecast (js/poolfc.js) on the real-data year (data/schedule/fixtures) ->
 * data/poolfc/skill.json: per project, lead (6, 24, 72, 120 h) and season (wet Nov–Mar, dry Apr–Oct):
 * n; MAE of the line drawn (mae), of the water-balance model (model), of "pool stays where it is" (flat), of "the
 * last-24-h ft/hr continues" (trend) and of the model with the rain that fell (perfect); the 10th / 90th percentiles of
 * the drawn line's error (forecast − actual, ft) as the band; wet / dry: use = 'model' | 'trend' (the trend is drawn
 * where it beat the model in that season and lead). Horizon (per season) = the longest lead up to which the drawn line
 * does not lose to flat at any lead. Forecasts issued every 6 h with the rain forecast at the time (rain fixture).
 *
 * Also the schedule's inflow fit per season (inflowFit) and, with --pick-inflow, its switch against persistence from
 * the schedule backtest (inflow; see pickInflow).
 *
 *   node scripts/poolfc-skill.js [--fixture FILE] [--stdout]
 *   node scripts/poolfc-skill.js --pick-inflow        (after the hindcast; ~3 min)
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

// Rain input for an issue time t0 from the rain fixture (scripts/poolfc-rain.js): steps ending by t0 from the observed
// series (ERA5 where fetched, else the 1-day-ahead forecast — the previous-runs lead-0 value is too low to use); later steps
// as forecast N days before (N = ceil(lead / 24 h), 1–4). perfect: observed rain throughout (calibration / upper bound).
function rainFor(R, c, t0, hours, perfect) {
  const d = R && R[c];
  if (!d) return null;
  const k0 = Math.max(0, Math.floor((t0 - 240 * HOUR - d.t0) / d.step)), k1 = Math.min(d.p1.length - 1, Math.ceil((t0 + hours * HOUR - d.t0) / d.step));
  if (k1 <= k0 || d.t0 + k1 * d.step < t0) return null;
  const o = { t: [], p: [], fz: [], temp: [] };
  for (let k = k0; k <= k1; k++) {
    const te = d.t0 + (k + 1) * d.step, obs = d.era5 && d.era5[k] != null ? d.era5[k] : d.p1[k];
    let p = obs;
    if (!perfect && te > t0) { const N = Math.min(4, Math.max(1, Math.ceil((te - t0) / DAY))), v = d['p' + N] && d['p' + N][k]; p = v != null ? v : d.p1[k]; }
    o.t.push(te); o.p.push(p == null ? 0 : p); o.fz.push(d.fz ? d.fz[k] : null); o.temp.push(d.temp ? d.temp[k] : null);
  }
  return o;
}
function rainTotal(R, c, a, b) { const d = R && R[c]; if (!d) return null; let s = 0; for (let k = 0; k < d.p1.length; k++) { const te = d.t0 + (k + 1) * d.step; if (te > a && te <= b) { const v = d.era5 && d.era5[k] != null ? d.era5[k] : d.p1[k]; s += v || 0; } } return s; }

const WET_HOLD_H = 72, IN_C = [0, 0.1, 0.2, 0.3, 0.5, 0.7], IN_K = [96, 168, 336];
// Schedule inflow fit, per season (daily issues, rain as forecast at the time): c and the base recession time constant k
// that minimise the error of the next-72-h mean inflow; null where persistence (last-24-h mean) does as well (within 3 %).
function inflowFit(c, x, R, tm, dStart, dEnd) {
  const out = {}, stats = {};
  for (const sKey of ['wet', 'dry']) {
    const issues = [];
    for (let t0 = dStart; t0 <= dEnd; t0 += DAY) {
      if (PF.season(t0) !== sKey) continue;
      const A = BT.meanOver(x.inflow, t0, t0 + 72 * HOUR), P = BT.meanOver(x.inflow, t0 - DAY, t0);
      if (A != null && P != null) issues.push({ t0, A, P, rain: rainFor(R, c, t0, 96, false) });
    }
    if (issues.length < 20) continue;
    const pers = issues.reduce((s, i) => s + Math.abs(i.P - i.A), 0) / issues.length;
    let best = null;
    for (const cc of IN_C) for (const k of IN_K) {
      let e = 0, n = 0;
      for (const i of issues) {
        const f = PF.inflowSeries(c, { inflow: x.inflow, rain: i.rain, skill: { inflow: { wet: { c: cc, k }, dry: { c: cc, k } }, rain: { c: cc, tm } } }, i.t0, 72);
        if (!f) continue;
        let m = 0; for (let h = 1; h <= 72; h++) m += f.v[h]; e += Math.abs(m / 72 - i.A); n++;
      }
      if (n && (!best || e / n < best.err)) best = { c: cc, k, err: e / n };
    }
    const use = best && best.err < pers * 0.97;
    // Wet season: hold the value reached at 72 h (the storm-to-storm recession beyond it did worse in the schedule backtest).
    out[sKey] = use ? Object.assign({ c: best.c, k: best.k }, sKey === 'wet' ? { hold: WET_HOLD_H } : {}) : null;
    stats[sKey] = { model: best ? Math.round(best.err) : null, persistence: Math.round(pers), n: issues.length };
  }
  return { fit: out, mae72: stats };
}

const C_GRID = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], TM_GRID = [6, 12, 24, 36, 48, 72];

function hindcast(fixtureFile, opts) {
  opts = opts || {};
  const doc = FX.load(fixtureFile), inp = BT.fromDoc(doc), at = BT.at;
  let R = null; try { R = require('./poolfc-rain.js').load(opts.rain); } catch (e) { R = null; }
  const dEnd = opts.end || doc.today - 8 * DAY, dStart = opts.start || dEnd - 364 * DAY, every = (opts.every || 6) * HOUR;
  const projects = {};
  for (const c of EN.ORDER) {
    const x = inp.data[c], base = { rating: x.rating, out: x.out, inflow: x.inflow, fc: null };
    const run = (t0, prm, hours, perfect) => { const e0 = at(x.elev, t0); if (e0 == null) return null; return PF.project(c, t0, Object.assign({}, base, { pool: { t: t0, v: e0 }, horizon: hours, skill: { rain: prm }, rain: R ? rainFor(R, c, t0, hours, perfect) : null })); };
    // 1. Calibrate c and Tm on the wet season (daily issues, perfect rain): mean of the 24-h and 72-h pool MAE.
    let rain = null, calib = null;
    if (R && R[c] && !PF.HOLD[c]) {
      let best = null;
      for (const cc of C_GRID) for (const tm of TM_GRID) {
        let s = 0, n = 0;
        for (let t0 = dStart; t0 <= dEnd; t0 += DAY) {
          if (PF.season(t0) !== 'wet') continue;
          const f = run(t0, { c: cc, tm }, 72, true);
          if (!f) continue;
          [24, 72].forEach((L) => { const a = at(x.elev, t0 + L * HOUR); if (a != null) { s += Math.abs(f.v[L] - a); n++; } });
        }
        if (n && (!best || s / n < best.err)) best = { c: cc, tm, err: s / n, n };
      }
      if (best) { rain = { c: best.c, tm: best.tm }; calib = { err: r2(best.err), n: best.n }; }
    }
    const inf = R && R[c] && !PF.HOLD[c] ? inflowFit(c, x, R, (rain || PF.DEFAULT_RAIN).tm, dStart, dEnd) : null;
    // 2. Hindcast every 6 h with the rain as it was forecast at the time.
    // Each issue keeps its errors (forecast − actual, ft) for the model, flat, trend and perfect-rain lines.
    const rows = {};
    PF.LEADS.forEach((L) => { rows[L] = []; });
    for (let t0 = dStart; t0 <= dEnd; t0 += every) {
      const e0 = at(x.elev, t0), eM = at(x.elev, t0 - DAY);
      if (e0 == null) continue;
      const fc = run(t0, rain || PF.DEFAULT_RAIN, 120, false), fp = rain ? run(t0, rain, 120, true) : null;
      if (!fc) continue;
      const sKey = PF.season(t0), storm = sKey === 'wet' && (rainTotal(R, c, t0, t0 + 72 * HOUR) || 0) >= 1;
      PF.LEADS.forEach((L) => {
        const a = at(x.elev, t0 + L * HOUR);
        if (a == null || fc.v[L] == null) return;
        rows[L].push({ s: sKey, storm, e: fc.v[L] - a, fl: e0 - a, tr: eM != null ? e0 + (e0 - eM) / 24 * L - a : null, pf: fp && fp.v[L] != null ? fp.v[L] - a : null });
      });
    }
    const { leads, horizon } = summarize(c, rows);
    projects[c] = { horizon, rain, calib, inflow: inf ? inf.fit : null, inflowFit: inf ? inf.fit : null, inflowMae72: inf ? inf.mae72 : null, model: PF.HOLD[c] ? 'held (power pool)' : 'water balance, release held; inflow = base recession + rain runoff (forecast rain)', leads };
  }
  const obs = R && Object.keys(R).some((c) => R[c].era5) ? 'ERA5 reanalysis' : 'the 1-day-ahead forecast (no ERA5 fetched)';
  return { generatedAt: new Date().toISOString(), period: new Date(dStart).toISOString().slice(0, 10) + ' to ' + new Date(dEnd).toISOString().slice(0, 10), every: (opts.every || 6) + ' h',
    note: 'Hindcast on the real-data fixture (CWMS 6-hour means). Errors are forecast − actual pool (ft); mae / band (p10..p90) are of the line drawn: the model, or the last-24-h trend where use = trend; with the rain as forecast at the time (Open-Meteo previous-runs: 1–4 days ahead); "perfect" = with the rain that fell (' + obs + '), an upper bound. Rain parameters calibrated on the wet season with that rain (in-sample). storm = wet-season issues with ≥ 1 in of basin rain in the next 72 h. NWRFC: projects[c].nwrfc (live archive since 2026-11-27, re-scored monthly with --nwrfc; used only where on[season]).',
    leads: PF.LEADS, projects };
}

/*
 * NWRFC inflow forecasts (live archive data/inflowfc-archive, since 2026-11-27; no older forecasts can be had) scored
 * against the pool record of a backtest input cache (node scripts/schedule-backtest.js --cache FILE). Every 6 h the
 * latest forecast issued within 36 h drives the water balance (release held). Errors vs flat and trend per season and
 * lead as in the rain hindcast; storm = wet-season issue whose inflow peaks at ≥ 2× its last-24-h mean within 72 h.
 * The NWRFC case is switched on per season (on.wet / on.dry) once it covers ≥ NW_MIN_DAYS days of issues, ≥ NW_MIN_STORM
 * storm issues in the wet season, and its line beats the rain model's drawn line at 24 h and 72 h.
 * -> { CODE: { from, to, n, days, storms, on: { wet, dry }, horizon, leads } } for the projects in the archive.
 */
const NW_MIN_DAYS = 90, NW_MIN_STORM = 20;
// inp: BT.fromDoc(cache); lines: archive lines (default: all of data/inflowfc-archive).
function archiveLines() {
  const AR = require('./archive-inflow-fcst.js');
  const files = fs.existsSync(AR.DIR) ? fs.readdirSync(AR.DIR).filter((f) => /^\d{4}-\d\d\.jsonl\.gz$/.test(f)).sort() : [];
  return [].concat(...files.map((f) => AR.readLines(path.join(AR.DIR, f))));
}
function nwrfcSkill(inp, skillDoc, lines) {
  const AR = require('./archive-inflow-fcst.js'), at = BT.at, byCode = {};
  (lines || archiveLines()).forEach((l) => { const d = AR.decode(l); (byCode[d.code] = byCode[d.code] || []).push(d); });
  const out = {};
  Object.keys(byCode).forEach((c) => {
    const x = inp.data[c]; if (!x || PF.HOLD[c]) return;
    const fcs = byCode[c].sort((a, b) => a.issued - b.issued), rows = {}, days = {};
    PF.LEADS.forEach((L) => { rows[L] = []; });
    const last = x.elev && x.elev.t && x.elev.t.length ? x.elev.t[x.elev.t.length - 1] : 0;
    let t0 = Math.ceil(fcs[0].issued / (6 * HOUR)) * 6 * HOUR, j = 0, storms = 0, lastT = null;
    for (; t0 <= last - 6 * HOUR; t0 += 6 * HOUR) {
      while (j + 1 < fcs.length && fcs[j + 1].issued <= t0) j++;
      const f = fcs[j]; if (f.issued > t0 || t0 - f.issued > PF.FC_FRESH_H * HOUR) continue;
      const e0 = at(x.elev, t0), eM = at(x.elev, t0 - DAY); if (e0 == null) continue;
      const r = PF.project(c, t0, { rating: x.rating, out: x.out, inflow: x.inflow, pool: { t: t0, v: e0 }, horizon: 120, skill: { rain: (skillDoc.projects[c] || {}).rain },
        fc: { t: f.fcst.map((p) => p[0]), v: f.fcst.map((p) => p[1]) }, fcIssued: f.issued });
      if (!r || r.basis.inflowSrc !== 'nwrfc') continue;
      const sKey = PF.season(t0), q24 = BT.meanOver(x.inflow, t0 - DAY, t0 + 1);
      let peak = null; for (let h = 6; h <= 72; h += 6) { const q = at(x.inflow, t0 + h * HOUR); if (q != null && (peak == null || q > peak)) peak = q; }
      const storm = sKey === 'wet' && q24 > 0 && peak != null && peak >= 2 * q24; if (storm) storms++;
      days[Math.floor(t0 / DAY)] = 1; lastT = t0;
      PF.LEADS.forEach((L) => { const a = at(x.elev, t0 + L * HOUR); if (a == null || r.v[L] == null) return; rows[L].push({ s: sKey, storm, e: r.v[L] - a, fl: e0 - a, tr: eM != null ? e0 + (e0 - eM) / 24 * L - a : null }); });
    }
    const n = rows[24].length; if (!n) return;
    const sum = summarize(c, rows), cur = skillDoc.projects[c], nd = Object.keys(days).length, on = {};
    ['wet', 'dry'].forEach((k) => { on[k] = nd >= NW_MIN_DAYS && (k === 'dry' || storms >= NW_MIN_STORM) && !!cur && [24, 72].every((L) => sum.leads[L][k].n > 0 && sum.leads[L][k].mae < cur.leads[L][k].mae); });
    out[c] = { from: new Date(fcs[0].issued).toISOString().slice(0, 10), to: new Date(lastT).toISOString().slice(0, 10), n, days: nd, storms, on, horizon: sum.horizon, leads: sum.leads };
  });
  return out;
}

// Per lead and season: the line drawn (model, or the trend where it did better), its MAE / band, and the horizon.
function summarize(c, rows) {
  const use = { wet: {}, dry: {} };
  ['wet', 'dry'].forEach((k) => PF.LEADS.forEach((L) => {
    const r = rows[L].filter((x) => x.s === k && x.tr != null);
    use[k][L] = !PF.HOLD[c] && r.length && mae(r.map((x) => x.tr)) < mae(r.map((x) => x.e)) - 0.005 ? 'trend' : 'model';
  }));
  const pick = (x, L) => (use[x.s][L] === 'trend' && x.tr != null ? x.tr : x.e), leads = {};
  PF.LEADS.forEach((L) => {
    leads[L] = {};
    ['all', 'wet', 'dry', 'storm'].forEach((k) => {
      const r = rows[L].filter((x) => k === 'all' || (k === 'storm' ? x.storm : x.s === k)), d = r.map((x) => pick(x, L)), v = (f) => r.map(f).filter((y) => y != null);
      leads[L][k] = { n: r.length, mae: r2(mae(d)), model: r2(mae(v((x) => x.e))), flat: r2(mae(v((x) => x.fl))), trend: r2(mae(v((x) => x.tr))), perfect: r2(mae(v((x) => x.pf))), p10: r2(pct(d, 0.1)), p90: r2(pct(d, 0.9)) };
      if (k === 'wet' || k === 'dry') leads[L][k].use = use[k][L];
    });
  });
  const horizon = {};
  ['all', 'wet', 'dry'].forEach((k) => {
    if (PF.HOLD[c]) { horizon[k] = 24; return; }
    let h = 0;
    for (const L of PF.LEADS) { const b = leads[L][k]; if (b.n && b.mae <= b.flat + 0.005) h = L; else break; }
    horizon[k] = h;
  });
  return { leads, horizon };
}

/*
 * Schedule switch (--pick-inflow): replay the schedule backtest (scripts/schedule-backtest.js, last 364 days) with
 * persistence and with the inflow fit, and keep the fit for a project and season only where the simulated pool's miss
 * of its target is no worse (+0.2 ft), the release error no more than 5 % worse, and the project's whole year too
 * (also within ±15 % no more than 2 points lower); else inflow[season] = null (persistence). The result goes to projects[c].inflow; the fit stays in inflowFit, the scores in inflowPick.
 */
function pickInflow(sk, fixtureFile) {
  const doc = FX.load(fixtureFile), inp = BT.fromDoc(doc), R = require('./poolfc-rain.js').load(), dEnd = doc.today - 8 * DAY;
  const run = (ri) => BT.replay(inp, { windows: [[dEnd - 364 * DAY, dEnd]], rainInflow: ri });
  const by = (res) => { const o = {}; res.projects.forEach((p) => { const s = { wet: { n: 0, sim: 0, mae: 0 }, dry: { n: 0, sim: 0, mae: 0 } };
    p.monthly.forEach((m) => { const k = PF.season(Date.UTC(+m.month.slice(0, 4), +m.month.slice(5, 7) - 1, 15)), a = s[k]; a.n += m.n; a.sim += (m.simTargetErr || 0) * m.n; a.mae += (m.releaseMAE || 0) * m.n; });
    ['wet', 'dry'].forEach((k) => { const a = s[k]; s[k] = a.n ? { sim: r2(a.sim / a.n), mae: Math.round(a.mae / a.n), n: a.n } : null; });
    s.year = { sim: r2(p.simTargetErr || 0), mae: Math.round(p.releaseMAE), w15: Math.round(p.within15 * 100) }; o[p.code] = s; }); return o; };
  const worse = (a, b) => !a || !b || b.sim > a.sim + 0.2 || b.mae > a.mae * 1.05 || (a.w15 != null && b.w15 < a.w15 - 2);
  const P = by(run(null)), codes = Object.keys(sk.projects).filter((c) => sk.projects[c].inflowFit && !EN.FEEDS[c]);
  // Start with every fit on; replay and switch off each project / season that does worse than persistence, until none
  // does (the projects share the main-stem balance, so one switch moves the others).
  const on = {}; codes.forEach((c) => { on[c] = { wet: !!sk.projects[c].inflowFit.wet, dry: !!sk.projects[c].inflowFit.dry }; });
  let M = null;
  for (let pass = 0; pass < 20; pass++) {
    const cfg = JSON.parse(JSON.stringify(sk));
    Object.keys(cfg.projects).forEach((c) => { const f = cfg.projects[c].inflowFit; cfg.projects[c].inflow = on[c] ? { wet: on[c].wet ? f.wet : null, dry: on[c].dry ? f.dry : null } : null; });
    M = by(run({ R, skill: cfg }));
    let changed = false;
    // A season that does worse, or a project's whole year (the pool carries over): one switch off per pass, the worst.
    const sev = (x, y) => Math.max(0, y.sim - x.sim) / Math.max(1, x.sim) + Math.max(0, y.mae / Math.max(1, x.mae) - 1) + (x.w15 != null ? Math.max(0, x.w15 - y.w15) / 100 : 0);
    let worst = null;
    codes.forEach((c) => ['wet', 'dry'].forEach((k) => {
      if (!on[c][k]) return;
      const bad = worse(P[c][k], M[c][k]) || worse(P[c].year, M[c].year);
      const v = sev(P[c][k], M[c][k]) + sev(P[c].year, M[c].year);
      if (bad && (!worst || v > worst.v)) worst = { c, k, v };
    }));
    if (worst) { on[worst.c][worst.k] = false; changed = true; }
    if (!changed) break;
  }
  Object.keys(sk.projects).forEach((c) => {
    const p = sk.projects[c], f = p.inflowFit;
    delete p.inflowPick;
    if (!on[c]) { p.inflow = null; return; }
    p.inflow = { wet: on[c].wet ? f.wet : null, dry: on[c].dry ? f.dry : null };
    p.inflowPick = { year: { persistence: P[c].year, final: M[c].year } };
    ['wet', 'dry'].forEach((k) => { p.inflowPick[k] = { persistence: P[c][k], final: M[c][k], use: on[c][k] ? 'model' : 'persistence' }; });
  });
  sk.inflowPickedAt = new Date().toISOString();
  return sk;
}

// Exported before the command-line part: the backtest's replay requires this module back for rainFor.
module.exports = { rainFor, hindcast, nwrfcSkill, pickInflow, summarize, NW_MIN_DAYS, NW_MIN_STORM };

if (require.main === module && process.argv.includes('--pick-inflow')) {
  const sk = pickInflow(JSON.parse(fs.readFileSync(OUT, 'utf8')));
  fs.writeFileSync(OUT, JSON.stringify(sk) + '\n');
  console.log('Schedule inflow per season (sim miss ft / release MAE cfs: all persistence → as picked; * = model used)');
  Object.keys(sk.projects).forEach((c) => { const q = sk.projects[c].inflowPick; if (q) console.log(c.padEnd(4) + ' year ' + q.year.persistence.sim + '/' + q.year.persistence.mae + '/' + q.year.persistence.w15 + '% → ' + q.year.final.sim + '/' + q.year.final.mae + '/' + q.year.final.w15 + '%  | ' + ['wet', 'dry'].map((k) => { const x = q[k]; return k + ' ' + (x.persistence ? x.persistence.sim + '/' + x.persistence.mae : '-') + ' → ' + (x.final ? x.final.sim + '/' + x.final.mae : '-') + (x.use === 'model' ? '*' : ' '); }).join('  |  ')); });
} else if (require.main === module && process.argv.includes('--nwrfc')) {
  // Monthly (schedule-backtest.yml): re-score NWRFC on the archive so far, keep the rain hindcast as it is.
  const i = process.argv.indexOf('--cache'), zl = require('zlib');
  const cache = JSON.parse(zl.gunzipSync(fs.readFileSync(process.argv[i + 1])).toString()), sk = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const nw = nwrfcSkill(BT.fromDoc(cache), sk);
  Object.keys(sk.projects).forEach((c) => { if (nw[c]) sk.projects[c].nwrfc = nw[c]; else delete sk.projects[c].nwrfc; });
  sk.nwrfcScoredAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(sk) + '\n');
  console.log('NWRFC inflow forecasts scored (on = used by the pool forecast): code days storms | 24h / 72h MAE nwrfc vs drawn line, wet | dry');
  Object.keys(nw).forEach((c) => { const p = nw[c], cur = sk.projects[c]; console.log(c.padEnd(4) + String(p.days).padStart(4) + String(p.storms).padStart(4) + ' | ' + ['wet', 'dry'].map((k) => [24, 72].map((L) => p.leads[L][k].mae + '/' + cur.leads[L][k].mae).join(' ') + (p.on[k] ? ' ON' : '')).join(' | ')); });
} else if (require.main === module) {
  const i = process.argv.indexOf('--fixture'), doc = hindcast(i > 0 ? process.argv[i + 1] : null);
  if (process.argv.includes('--stdout')) { console.log(JSON.stringify(doc, null, 1)); }
  else {
    // Keep the NWRFC scores of the monthly re-score (not recomputed here).
    let old = null; try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) { old = null; }
    // Keep the schedule switch too (a season off stays off until --pick-inflow is run again).
    if (old) {
      Object.keys(doc.projects).forEach((c) => {
        const o = old.projects[c], p = doc.projects[c]; if (!o) return;
        if (o.nwrfc) p.nwrfc = o.nwrfc;
        if (old.inflowPickedAt && !o.inflowPick) p.inflow = null;   // not picked (pass-through projects: no schedule inflow)
        else if (o.inflowPick && p.inflowFit) { p.inflowPick = o.inflowPick; p.inflow = { wet: o.inflow && o.inflow.wet ? p.inflowFit.wet : null, dry: o.inflow && o.inflow.dry ? p.inflowFit.dry : null }; }
      });
      ['nwrfcScoredAt', 'inflowPickedAt'].forEach((k) => { if (old[k]) doc[k] = old[k]; });
    }
    fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(doc) + '\n'); console.log('wrote ' + OUT); }
  console.log('code  c/Tm   horizon wet/dry | MAE ft line drawn / model / flat / trend / perfect-rain at 24, 72 h: wet | dry | storm  (* = trend drawn)');
  Object.keys(doc.projects).forEach((c) => { const p = doc.projects[c]; console.log(c.padEnd(4) + ' ' + (p.rain ? p.rain.c + '/' + p.rain.tm : '-').padEnd(7) + String(p.horizon.wet).padStart(4) + '/' + String(p.horizon.dry).padEnd(4) + ' | ' + ['wet', 'dry', 'storm'].map((k) => [24, 72].map((L) => { const a = p.leads[L][k]; return L + 'h ' + a.mae + (a.use === 'trend' ? '*' : '') + '/' + a.model + '/' + a.flat + '/' + a.trend + '/' + a.perfect + ' (' + a.n + ')'; }).join(' ')).join(' | ')); });
}
