#!/usr/bin/env node
/*
 * Weather page data (data/weather/), every 6 h from weather.yml. Open-Meteo (free non-commercial API, CC BY 4.0:
 * "Weather data by Open-Meteo.com"), at the two points per project basin of js/weather.js (basin value = their mean).
 *
 *   node scripts/weather-fetch.js [models|ensemble|ar|verify|snotel|all]   (default all)
 *
 *   models.json    six deterministic models: per basin the hourly multi-model median precipitation and freezing level,
 *                  each model's 24 / 72 / 168 h totals, and their agreement.
 *   ensemble.json  four ensembles pooled (ECMWF ENS, ICON-EPS, GEM, GEFS): per basin the p10 / p50 / p90 of the
 *                  cumulative precipitation hour by hour, of the 24 / 72 / 168 h totals, and of the freezing level.
 *   ar.json        atmospheric-river proxy at the coast (Newport): water vapour (IWV) × 850 hPa wind, onshore part only,
 *                  per 6 h (deterministic and the ECMWF-ensemble share of members ≥ 250).
 *   verify.json    how well the basin rain forecast did over the past year (data/poolfc/rain-fixture.json.gz: the
 *                  forecast as issued 1–4 days before vs ERA5).
 *   snotel.json    SNOTEL snow water equivalent (cached copy, retried; the NRCS service is often down).
 * Pure helpers exported for check.js.
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const W = require('../js/weather.js');
let DIR = path.join(__dirname, '..', 'data', 'weather');
const HOUR = 3600e3;
// The basin whose rain areas are fetched: the Willamette's (js/weather.js) or, with --basin <id>, js/basins/<id>.js rain
// (models only) -> data/<id>/weather/.
let BAS = { id: null, CODES: W.CODES, BASINS: W.BASINS };
const FC = 'https://api.open-meteo.com/v1/forecast', ENS = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const MODELS = ['ecmwf_ifs025', 'gfs_seamless', 'icon_seamless', 'gem_seamless', 'ncep_nbm_conus', 'ncep_hrrr_conus'];
const MODEL_LABEL = { ecmwf_ifs025: 'ECMWF', gfs_seamless: 'GFS', icon_seamless: 'ICON', gem_seamless: 'GEM', ncep_nbm_conus: 'NBM', ncep_hrrr_conus: 'HRRR' };
const ENSEMBLES = ['ecmwf_ifs025', 'icon_seamless', 'gem_global', 'ncep_gefs025'];
const ENS_LABEL = { ecmwf_ifs025: 'ECMWF ENS', icon_seamless: 'ICON-EPS', gem_global: 'GEM', ncep_gefs025: 'GEFS' };
// Open-Meteo model metadata (/data/<domain>/static/meta.json): the run each model's data comes from. Seamless models
// are read from their global component.
const META_DOMAIN = { ecmwf_ifs025: 'ecmwf_ifs025', gfs_seamless: 'ncep_gfs013', icon_seamless: 'dwd_icon', gem_seamless: 'cmc_gem_gdps', ncep_nbm_conus: 'ncep_nbm_conus', ncep_hrrr_conus: 'ncep_hrrr_conus' };
const ENS_META = { ecmwf_ifs025: 'ecmwf_ifs025_ensemble', icon_seamless: 'dwd_icon_eps', gem_global: 'cmc_gem_geps', ncep_gefs025: 'ncep_gefs025' };
const BLOCK = 6 * HOUR, NBLOCK = 64;   // 16 days of 6-h blocks
const AR_ENS = 'ecmwf_ifs025';   // the ensemble for the AR-proxy member share (it carries water vapour + 850 hPa wind)
const COAST = [44.62, -124.06];   // Newport: where storms come ashore for the Willamette
const HOURS = 384, SRC = 'Weather data by Open-Meteo.com (CC BY 4.0)';
const r2 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100), r0 = (v) => (v == null || !isFinite(v) ? null : Math.round(v));

// ---- pure helpers ------------------------------------------------------------------------------------------------------
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = (sorted.length - 1) * q, a = Math.floor(i), b = Math.ceil(i);
  return sorted[a] + (sorted[b] - sorted[a]) * (i - a);
}
function median(a) { const s = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return s.length ? quantile(s, 0.5) : null; }
function mean(a) { const s = a.filter((x) => x != null && isFinite(x)); return s.length ? s.reduce((t, v) => t + v, 0) / s.length : null; }
function sum(a, n) { let t = 0, any = false; for (let i = 0; i < Math.min(n, a.length); i++) if (a[i] != null) { t += a[i]; any = true; } return any ? t : null; }
// Hourly values from t0 (the current hour) for HOURS hours, from an Open-Meteo { time: [...], key: [...] } block.
function fromNow(hourly, key, t0) {
  const out = new Array(HOURS).fill(null), times = hourly.time || [], v = hourly[key];
  if (!v) return null;
  times.forEach((s, i) => { const k = Math.round((Date.parse(s + (s.length <= 16 ? ':00Z' : '')) - t0) / HOUR); if (k >= 0 && k < HOURS) out[k] = v[i]; });
  return out.some((x) => x != null) ? out : null;
}
// Requests are metric (mm, m): with precipitation_unit=inch Open-Meteo also returns heights in feet, a silent unit
// switch (it made the freezing level 3.3 × too high). Converted here: precipitation mm -> in, heights m -> ft.
const MM_IN = 1 / 25.4, M_FT = 3.281;
const scale = (a, f) => (a ? a.map((v) => (v == null ? null : v * f)) : null);
// Factor to the wanted unit from the response's own hourly_units (never trust the request): 'in' or 'ft' wanted.
function unitFactor(units, key, want) {
  const u = String((units || {})[key] || '').toLowerCase();
  if (want === 'in') return u === 'mm' ? MM_IN : u === 'inch' || u === 'in' ? 1 : u === 'cm' ? 1 / 2.54 : null;
  if (want === 'ft') return u === 'm' ? M_FT : u === 'ft' ? 1 : null;
  if (want === 'm/s') return u === 'm/s' || u === 'ms' ? 1 : u === 'km/h' ? 1 / 3.6 : u === 'mph' ? 0.44704 : u === 'kn' ? 0.514444 : null;
  if (want === 'kg/m²') return u === 'kg/m²' || u === 'kg/m2' || u === 'mm' ? 1 : null;
  return null;
}
// fromNow converted to a unit; an unknown unit drops the series (rather than guess).
function fromNowIn(block, key, t0, want, units) {
  const f = unitFactor(units, key, want);
  if (f == null) { if (units && units[key] && units[key] !== 'undefined') console.log('::warning::unexpected unit for ' + key + ': ' + units[key]); return null; }
  return scale(fromNow(block, key, t0), f);
}

// Agreement of the models' 72 h totals: spread relative to the median.
function agreement(totals) {
  const v = totals.filter((x) => x != null), med = median(v);
  if (v.length < 3 || med == null) return null;
  const lo = Math.min.apply(null, v), hi = Math.max.apply(null, v), spread = med > 0.05 ? (hi - lo) / med : 0;
  return { n: v.length, min: r2(lo), max: r2(hi), median: r2(med), spread: r2(spread), label: med < 0.1 ? 'dry' : spread <= 0.5 ? 'agree' : spread <= 1 ? 'differ' : 'split' };
}
// IVT proxy (kg m⁻¹ s⁻¹) from water vapour (kg/m²) and the 850 hPa wind (m/s, from-direction °): only the onshore part
// (wind from the south through west, 180–315°, projected on 247.5°). A rough stand-in for vapour transport.
function ivtProxy(iwv, speed, dir) {
  if (iwv == null || speed == null || dir == null) return null;
  const onshore = Math.cos((dir - 247.5) * Math.PI / 180);
  return dir >= 180 && dir <= 315 ? Math.max(0, iwv * speed * onshore) : 0;
}
// CW3E-style magnitude bands on the proxy (labelled as a proxy on the page).
function arLevel(v) { return v == null ? null : v >= 750 ? 'strong' : v >= 500 ? 'moderate' : v >= 250 ? 'weak' : 'none'; }

// 6-h block totals (UTC 00/06/12/18) of an hourly array starting at t0: { start, v: [NBLOCK] } — only whole blocks.
// Last index with a value (the model's horizon in hours from t0, exclusive end = +1), or null. Pure.
function lastHour(a) { for (let k = (a || []).length - 1; k >= 0; k--) if (a[k] != null) return k + 1; return null; }
function blocksOf(p, t0) {
  const start = Math.ceil(t0 / BLOCK) * BLOCK, off = Math.round((start - t0) / HOUR), v = [];
  for (let b = 0; b < NBLOCK; b++) { let t = 0, n = 0; for (let h = 0; h < 6; h++) { const x = p[off + b * 6 + h]; if (x != null) { t += x; n++; } } v.push(n === 6 ? r2(t) : null); }
  return { start, v };
}
// Median over the models of each model's total for [a, b) from per-model 6-h blocks ({ start, models: { m: [..] } }).
// Only blocks wholly inside the window count, and a model needs all of them. Pure; the page uses the same rule.
function medianWindow(bl, a, b) {
  if (!bl || !bl.models) return null;
  const tots = Object.keys(bl.models).map((m) => {
    const v = bl.models[m]; let t = 0, n = 0, need = 0;
    for (let k = 0; k < v.length; k++) { const s0 = bl.start + k * BLOCK; if (s0 >= a && s0 + BLOCK <= b) { need++; if (v[k] != null) { t += v[k]; n++; } } }
    return need && n === need ? t : null;
  });
  return r2(median(tots));
}

// ---- fetching ----------------------------------------------------------------------------------------------------------
async function get(url) {
  for (let k = 0; ; k++) {
    try { const r = await fetch(url, { headers: { 'User-Agent': 'willamette-hydro (non-commercial)' } }); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160)); return await r.json(); }
    catch (e) { if (k >= 3) { if (e.cause) e.message += ' (' + (e.cause.code || e.cause.message || e.cause) + ')'; throw e; } await new Promise((s) => setTimeout(s, 4000 * (k + 1))); }
  }
}
// Query points, each location once (LOP and DEX share theirs): Open-Meteo counts every location of a request against
// the free daily quota, which GitHub's shared runner IPs can exhaust (HTTP 429 seen 2026-12-11).
const pts = () => {
  const lat = [], lon = [], who = [], seen = {};
  BAS.CODES.forEach((c) => BAS.BASINS[c].pts.forEach((p) => { const k = p.join(','); if (seen[k] == null) { seen[k] = lat.length; lat.push(p[0]); lon.push(p[1]); who.push([c]); } else who[seen[k]].push(c); }));
  return { q: 'latitude=' + lat.join(',') + '&longitude=' + lon.join(','), who, of: (c) => who.map((w, i) => (w.indexOf(c) >= 0 ? i : -1)).filter((i) => i >= 0) };
};
const write = (f, o) => { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(path.join(DIR, f), JSON.stringify(Object.assign({ src: SRC }, o)) + '\n'); console.log('wrote ' + path.relative(path.join(__dirname, '..'), path.join(DIR, f)) + ' (' + Math.round(fs.statSync(path.join(DIR, f)).size / 1024) + ' KB)'); };
const t0Now = () => Math.floor(Date.now() / HOUR) * HOUR;

async function runTimes(map) {
  const out = {};
  for (const m of Object.keys(map)) {
    try {
      const j = await get('https://api.open-meteo.com/data/' + map[m] + '/static/meta.json');
      const init = +j.last_run_initialisation_time, avail = +j.last_run_availability_time;
      out[m] = { domain: map[m], init: init > 0 ? init * 1000 : null, available: avail > 0 ? avail * 1000 : null };
    } catch (e) { out[m] = { domain: map[m], init: null, available: null, error: e.message.slice(0, 80) }; }
  }
  return out;
}
const latestOf = (runs) => { const v = Object.values(runs).map((r) => r.init).filter((x) => x); return v.length ? Math.max.apply(null, v) : null; };

async function models() {
  const P = pts(), t0 = t0Now(), runs = await runTimes(META_DOMAIN);
  const j = await get(FC + '?' + P.q + '&hourly=precipitation,freezing_level_height&models=' + MODELS.join(',') + '&forecast_days=16&timezone=GMT');
  const locs = Array.isArray(j) ? j : [j], basins = {};
  BAS.CODES.forEach((c) => {
    const idx = P.of(c), per = {};
    MODELS.forEach((m) => {
      const ser = idx.map((i) => fromNowIn(locs[i].hourly, 'precipitation_' + m, t0, 'in', locs[i].hourly_units)).filter(Boolean);
      if (!ser.length) return;
      const p = new Array(HOURS).fill(null).map((_, k) => mean(ser.map((s) => s[k])));
      const fz = idx.map((i) => fromNowIn(locs[i].hourly, 'freezing_level_height_' + m, t0, 'ft', locs[i].hourly_units)).filter(Boolean);
      per[m] = { p, fz: fz.length ? new Array(HOURS).fill(null).map((_, k) => mean(fz.map((s) => s[k]))) : null, hours: p.filter((x) => x != null).length };
    });
    const ms = Object.keys(per), tot = (m, n) => (per[m].hours >= n ? r2(sum(per[m].p, n)) : null);
    basins[c] = {
      // hourly bars: the models' mean (keeps their totals; an hour-by-hour median shrinks rain the models time differently)
      precip: new Array(HOURS).fill(null).map((_, k) => r2(mean(ms.map((m) => per[m].p[k])))),
      // freezing level, ft (median of the models that give it)
      freezingFt: new Array(HOURS).fill(null).map((_, k) => r0(median(ms.map((m) => per[m].fz && per[m].fz[k] != null ? per[m].fz[k] : null)))),
      models: ms.reduce((o, m) => { o[m] = { label: MODEL_LABEL[m], t24: tot(m, 24), t72: tot(m, 72), t168: tot(m, 168), t240: tot(m, 240), t336: tot(m, 336), hours: per[m].hours, endHour: lastHour(per[m].p) }; return o; }, {}),
      agree72: agreement(ms.map((m) => tot(m, 72))), agree24: agreement(ms.map((m) => tot(m, 24)))
    };
    // headline totals: the median of the models' own totals
    basins[c].t24 = r2(median(ms.map((m) => tot(m, 24)))); basins[c].t72 = r2(median(ms.map((m) => tot(m, 72)))); basins[c].t168 = r2(median(ms.map((m) => tot(m, 168)))); basins[c].t240 = r2(median(ms.map((m) => tot(m, 240)))); basins[c].t336 = r2(median(ms.map((m) => tot(m, 336))));
    // per-model 6-h blocks (UTC-aligned) for like-for-like comparisons with earlier runs (forecast-archive/models.json)
    const bk = {}; let bstart = null;
    ms.forEach((m) => { const b = blocksOf(per[m].p, t0); bstart = b.start; bk[m] = b.v; });
    basins[c].blocks = { start: bstart, models: bk };
  });
  const latestRun = latestOf(runs);
  const modelEnds = {}; MODELS.forEach((m) => { const e = Object.values(basins).map((b) => b.models[m] && b.models[m].endHour).filter((x) => x != null); modelEnds[m] = e.length ? Math.max.apply(null, e) : null; });
  write('models.json', { generated: new Date().toISOString(), t0, hours: HOURS, modelEnds, runs, latestRun, note: 'runs: each model\'s run (init / available, ms) from Open-Meteo model metadata; latestRun: the newest init; blocks: per-model 6-h totals (UTC 00/06/12/18) for like-for-like comparisons; precip: in per hour (mean of the models, basin mean); t24 / t72 / t168 / t240 / t336: median of the models\' totals (in; a model counts only for windows it covers); modelEnds / models[m].endHour: the last hour (from t0) a model has rain for — each model runs to its own horizon and its later hours are null, so precip beyond ~10 days is the mean of the long-range models only; freezingFt: ft (median of the models that give it); models: each model\'s totals (in); agree: spread of the models\' totals relative to their median (agree ≤ 0.5, differ ≤ 1, split > 1; dry below 0.1 in).', modelLabels: MODEL_LABEL, basins });
  if (!BAS.id) archiveModels(basins, t0, latestRun);   // the forecast archive is the Willamette's only
}

/*
 * data/forecast-archive/models.json: each run's per-model 6-h blocks per basin (about 2.5 days kept: the "was" for
 * the same hours, median of the models like "now"), and a 14-day history of each run's own 24 / 72 h totals.
 *   { issues: [{ at, t0, latestRun, basins: { CODE: { start, models: { m: [28] } } } }], history: [{ at, latestRun, t: { CODE: [t24, t72] } }] }
 * A run already stored (same latestRun) is not stored twice.
 */
function archiveModels(basins, t0, latestRun) {
  const f = path.join(__dirname, '..', 'data', 'forecast-archive', 'models.json'), now = Date.now();
  let a = { issues: [], history: [] };
  try { a = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* first run */ }
  const key = latestRun || t0;
  if (!(a.issues || []).some((x) => (x.latestRun || x.t0) === key)) {
    const b = {}, t = {};
    Object.keys(basins).forEach((c) => { b[c] = basins[c].blocks; t[c] = [basins[c].t24, basins[c].t72]; });
    a.issues = (a.issues || []).concat([{ at: now, t0, latestRun, basins: b }]);
    a.history = (a.history || []).concat([{ at: now, latestRun, t }]);
  }
  a.issues = a.issues.filter((x) => now - x.at <= 60 * HOUR);
  a.history = a.history.filter((x) => now - x.at <= 14 * 864e5);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ src: SRC + '; six-model blocks per run (scripts/weather-fetch.js)', updated: new Date(now).toISOString(), issues: a.issues, history: a.history }) + '\n');
  console.log('archived models: ' + a.issues.length + ' runs with blocks, ' + a.history.length + ' in history');
}

async function ensemble() {
  const P = pts(), t0 = t0Now(), members = {}, fz = {}, runs = await runTimes(ENS_META), ensEnd = {};
  W.CODES.forEach((c) => { members[c] = []; fz[c] = []; });
  const used = {};
  for (const m of ENSEMBLES) {
    let j;
    try { j = await get(ENS + '?' + P.q + '&hourly=precipitation,freezing_level_height&models=' + m + '&forecast_days=16&timezone=GMT'); }
    catch (e) { console.log('ensemble', m, 'failed', e.message); continue; }
    const locs = Array.isArray(j) ? j : [j], keys = Object.keys(locs[0].hourly).filter((k) => /^precipitation(_member\d+)?($|_)/.test(k));
    used[m] = keys.length;
    W.CODES.forEach((c) => {
      const idx = P.of(c);
      keys.forEach((k) => {
        const ser = idx.map((i) => fromNowIn(locs[i].hourly, k, t0, 'in', locs[i].hourly_units)).filter(Boolean);
        if (ser.length) { const mem = new Array(HOURS).fill(null).map((_, h) => mean(ser.map((s) => s[h]))); members[c].push(mem); ensEnd[m] = Math.max(ensEnd[m] || 0, lastHour(mem) || 0); }
        const fk = k.replace('precipitation', 'freezing_level_height'), fs2 = idx.map((i) => fromNowIn(locs[i].hourly, fk, t0, 'ft', locs[i].hourly_units)).filter(Boolean);
        if (fs2.length) fz[c].push(new Array(HOURS).fill(null).map((_, h) => mean(fs2.map((s) => s[h]))));
      });
    });
  }
  const basins = {};
  W.CODES.forEach((c) => {
    const M = members[c], cum = M.map((s) => { let t = 0; return s.map((v) => (v == null ? null : (t += v))); });
    const qAt = (arr, k, q) => { const v = arr.map((s) => s[k]).filter((x) => x != null).sort((a, b) => a - b); return v.length >= 5 ? quantile(v, q) : null; };
    const tot = (n) => { const v = M.filter((s) => (lastHour(s) || 0) >= n).map((s) => sum(s, n)).filter((x) => x != null).sort((a, b) => a - b); return v.length >= 5 ? { p10: r2(quantile(v, 0.1)), p50: r2(quantile(v, 0.5)), p90: r2(quantile(v, 0.9)), pOver1in: r2(v.filter((x) => x >= 1).length / v.length) } : null; };
    basins[c] = {
      members: M.length,
      cum: { p10: cum.length ? new Array(HOURS).fill(null).map((_, k) => r2(qAt(cum, k, 0.1))) : null, p50: cum.length ? new Array(HOURS).fill(null).map((_, k) => r2(qAt(cum, k, 0.5))) : null, p90: cum.length ? new Array(HOURS).fill(null).map((_, k) => r2(qAt(cum, k, 0.9))) : null },
      t24: tot(24), t72: tot(72), t168: tot(168), t240: tot(240), t336: tot(336),
      freezingFt: fz[c].length >= 5 ? { p10: new Array(HOURS).fill(null).map((_, k) => r0(qAt(fz[c], k, 0.1))), p50: new Array(HOURS).fill(null).map((_, k) => r0(qAt(fz[c], k, 0.5))), p90: new Array(HOURS).fill(null).map((_, k) => r0(qAt(fz[c], k, 0.9))) } : null
    };
  });
  write('ensemble.json', { generated: new Date().toISOString(), t0, hours: HOURS, runs, latestRun: latestOf(runs), ensembles: Object.keys(used).reduce((o, m) => { o[m] = { label: ENS_LABEL[m], members: used[m], endHour: ensEnd[m] || null }; return o; }, {}), note: 'All members pooled. cum: cumulative basin precipitation (in) from t0, percentiles hour by hour; t24/t72/t168/t240/t336: percentiles of the totals over the members that cover the window, and the share ≥ 1 in; ensembles[m].endHour: where that ensemble ends (members past it drop out of later hours); freezingFt: ft (null: the ensembles return no freezing level; use models.json).', basins });
}

async function ar() {
  const t0 = t0Now(), q = 'latitude=' + COAST[0] + '&longitude=' + COAST[1] + '&hourly=total_column_integrated_water_vapour,wind_speed_850hPa,wind_direction_850hPa&wind_speed_unit=ms&forecast_days=16&timezone=GMT';
  const det = await get(FC + '?' + q + '&models=ecmwf_ifs025,gfs_seamless'), h = det.hourly;
  const U = det.hourly_units, series = (m) => { const iwv = fromNowIn(h, 'total_column_integrated_water_vapour_' + m, t0, 'kg/m²', U), sp = fromNowIn(h, 'wind_speed_850hPa_' + m, t0, 'm/s', U), dr = fromNow(h, 'wind_direction_850hPa_' + m, t0); return iwv && sp && dr ? iwv.map((v, k) => ivtProxy(v, sp[k], dr[k])) : null; };
  const ivt = { ecmwf: series('ecmwf_ifs025'), gfs: series('gfs_seamless') };
  // Ensemble members: the share at or above 250 per 6 h. ECMWF's ensemble (51 members, ~15 days): Open-Meteo's GEFS
  // returns no water vapour or 850 hPa wind (every member null, unit "undefined"; checked 2026-12-24), so it cannot be used.
  let share = null;
  try {
    const e = await get(ENS + '?' + q.replace('forecast_days=16', 'forecast_days=15') + '&models=' + AR_ENS), eh = e.hourly, ks = Object.keys(eh).filter((k) => /^total_column_integrated_water_vapour(_member\d+)?$/.test(k));
    const EU = e.hourly_units, mem = ks.map((k) => { const sfx = k.replace('total_column_integrated_water_vapour', ''), iwv = fromNowIn(eh, k, t0, 'kg/m²', EU), sp = fromNowIn(eh, 'wind_speed_850hPa' + sfx, t0, 'm/s', EU), dr = fromNow(eh, 'wind_direction_850hPa' + sfx, t0); return iwv && sp && dr ? iwv.map((v, i) => ivtProxy(v, sp[i], dr[i])) : null; }).filter(Boolean);
    if (mem.length >= 5) share = { model: AR_ENS, members: mem.length, byHour: new Array(HOURS).fill(null).map((_, k) => r2(mem.filter((s) => s[k] != null && s[k] >= 250).length / mem.length)) };
    else console.log('::warning::AR proxy: ' + AR_ENS + ' gave ' + mem.length + ' usable members (of ' + ks.length + ')');
  } catch (err) { console.log('::warning::AR proxy ensemble fetch failed: ' + err.message); }
  const blocks = [];
  for (let k = 0; k < HOURS; k += 6) {
    const mx = (s) => (s ? Math.max.apply(null, s.slice(k, k + 6).map((v) => (v == null ? 0 : v))) : null), e = mx(ivt.ecmwf), g = mx(ivt.gfs), best = Math.max(e || 0, g || 0);
    blocks.push({ t: t0 + k * HOUR, ecmwf: r0(e), gfs: r0(g), level: arLevel(e == null && g == null ? null : best), ensShare: share ? Math.max.apply(null, share.byHour.slice(k, k + 6).map((v) => v || 0)) : null });
  }
  write('ar.json', { generated: new Date().toISOString(), t0, point: { name: 'Newport (coast)', lat: COAST[0], lon: COAST[1] }, note: 'Atmospheric-river PROXY, not CW3E IVT: water vapour (kg/m²) × onshore 850 hPa wind (m/s) ≈ vapour transport (kg m⁻¹ s⁻¹). Levels on the proxy: weak ≥ 250, moderate ≥ 500, strong ≥ 750. blocks: 6-h maxima; ensShare: share of the ensemble members (ens.model) ≥ 250.', ens: share ? { model: share.model, members: share.members } : null, blocks, hourly: { ecmwf: ivt.ecmwf && ivt.ecmwf.map(r0), gfs: ivt.gfs && ivt.gfs.map(r0) } });
}

// Verification of the basin rain forecast: daily (4 × 6 h) basin totals as forecast 1–4 days before vs ERA5.
function verifyFrom(R) {
  const codes = Object.keys(R), out = { leads: {} };
  let from = Infinity, to = 0;
  [1, 2, 3, 4].forEach((lead) => {
    const e = []; let bias = 0, n = 0, hit = 0, miss = 0, fa = 0;
    codes.forEach((c) => {
      const d = R[c], f = d['p' + lead], o = d.era5;
      if (!f || !o) return;
      for (let i = 0; i + 4 <= f.length; i += 4) {
        let fs2 = 0, os = 0, ok = true;
        for (let j = 0; j < 4; j++) { if (f[i + j] == null || o[i + j] == null) ok = false; fs2 += f[i + j] || 0; os += o[i + j] || 0; }
        if (!ok) continue;
        from = Math.min(from, d.t0 + i * d.step); to = Math.max(to, d.t0 + (i + 4) * d.step);
        e.push(Math.abs(fs2 - os)); bias += fs2 - os; n++;
        if (os >= 1) { if (fs2 >= 1) hit++; else miss++; } else if (fs2 >= 1) fa++;
      }
    });
    out.leads[lead] = { basinDays: n, mae: r2(mean(e)), bias: r2(n ? bias / n : null), heavyDays: hit + miss, caught: hit, missed: miss, falseAlarms: fa, hitRate: hit + miss ? r2(hit / (hit + miss)) : null };
  });
  out.from = isFinite(from) ? new Date(from).toISOString().slice(0, 10) : null; out.to = to ? new Date(to).toISOString().slice(0, 10) : null; out.basins = codes.length;
  return out;
}
function verify() {
  const R = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'rain-fixture.json.gz'))));
  const v = verifyFrom(R), l1 = v.leads[1], l2 = v.leads[2];
  write('verify.json', Object.assign({ generated: new Date().toISOString(), note: 'Open-Meteo basin rain as forecast 1–4 days before (previous-runs API) vs ERA5 reanalysis (not rain gauges), daily basin totals; heavy = ≥ 1 in basin average.',
    line: 'Heavy-rain days called 1 day ahead: ' + Math.round(100 * l1.hitRate) + ' % (' + Math.round(100 * l2.hitRate) + ' % at 2 days)' }, v));
}

async function snotel() {
  const S = require('../js/snotel.js'), H = require('../js/data.js');
  let last = null;
  for (let k = 0; k < 4; k++) {
    try { const j = await H.http.fetchJson(S.url(14, Date.now()), {}, 60000, 1); const st = S.parse(j); if (Object.keys(st).length) { write('snotel.json', { src: 'NRCS SNOTEL (AWDB REST), cached copy', generated: new Date().toISOString(), stations: st, meta: S.STATIONS }); return; } last = new Error('no stations'); }
    catch (e) { last = e; }
    await new Promise((s) => setTimeout(s, 15000 * (k + 1)));
  }
  console.log('snotel: kept the previous copy (' + (last && last.message) + ')');
}

async function main(what) {
  const bi = process.argv.indexOf('--basin');
  if (bi > 0 && process.argv[bi + 1] !== 'willamette') {
    const id = process.argv[bi + 1], B = require('../js/basins/' + id + '.js');
    BAS = { id, CODES: Object.keys(B.rain), BASINS: B.rain };
    DIR = path.join(__dirname, '..', 'data', id, 'weather');
    if (what !== 'models') { console.log('weather: only models for ' + id); what = 'models'; }
  }
  // ar before ensemble: after the four large ensemble answers, the AR proxy's ensemble request failed in the same
  // process ("fetch failed", 2026-12-24) while it worked on its own.
  const jobs = { models, ar, ensemble, verify: async () => verify(), snotel };
  for (const k of (what === 'all' || !what ? Object.keys(jobs) : [what])) {
    try { await jobs[k](); } catch (e) { console.log('::warning::weather ' + k + ' failed: ' + e.message); }
  }
}
if (require.main === module) main(process.argv[2]);
module.exports = { lastHour, NBLOCK, pts, blocksOf, medianWindow, quantile, median, agreement, ivtProxy, arLevel, fromNow, fromNowIn, unitFactor, verifyFrom, MODELS, ENSEMBLES, HOURS };
