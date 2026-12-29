#!/usr/bin/env node
/*
 * Backtest of the Automatic Schedule over the past year (GitHub Actions; Node 20+, no dependencies).
 *
 *   node scripts/schedule-backtest.js [--days 365] [--stdout]   -> data/schedule/backtest.json
 *     --cache FILE   read the fetched inputs from FILE (gzipped JSON) if it exists, else fetch and write it there
 *     --out FILE     write the result to FILE instead of data/schedule/backtest.json
 *     --debug CODES  weekly trace lines for these projects (comma separated)
 *     --ramps flat   one 100 cfs/hr ramp for all projects instead of the published limits (js/ramps.js)
 *
 * No look-ahead: each day at 00:00 Pacific the engine (js/schedule-engine.js) is given only what was known
 * then — the pool, the latest outflow, the mean inflow of the previous 24 h (inflow forecasts issued at the
 * time were not archived, so persistence stands in), the rule curve and published targets (known in advance),
 * the published minimum flows, and Salem/Albany flows of the previous day. Then it is scored with what
 * happened afterwards:
 *   release   suggested release for the day vs USACE's actual mean release that day (MAE, bias, within 15%);
 *   tracking  "if followed": the pool is simulated hour by hour with the suggested releases and the inflow that
 *             actually came, re-planned every day from the simulated pool (Dexter's inflow = Lookout Point's
 *             simulated release + local inflow); scored as mean |pool − operating target| vs the actual pool's;
 *   minimums  share of days whose release met the published minimum (suggested vs actual), and Salem/Albany:
 *             actual daily flow + (suggested − actual releases above them), same day, no travel time.
 * PLANNING AID evaluation — read the notes in the output.
 */
'use strict';

const fs = require('fs');
const path = require('path');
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
const PF = require('../js/poolfc.js');
const rainFor = (...a) => require('./poolfc-skill.js').rainFor(...a);   // lazy: poolfc-skill requires this module
const { pacificMidnight } = require('./schedule.js');

const HOUR = 3600e3, DAY = 24 * HOUR, AF = 3600 / 43560;
const OUT = (() => { const i = process.argv.indexOf('--out'); return i > 0 ? process.argv[i + 1] : path.join(__dirname, '..', 'data', 'schedule', 'backtest.json'); })();
const argDays = (() => { const i = process.argv.indexOf('--days'); return i > 0 ? +process.argv[i + 1] : 365; })();
const byCode = {};
H.projects.forEach((p) => { byCode[p.code] = p; });

// Value of a series at t: linear between points (6-hour means); null outside.
function at(s, t) { return s && s.t && s.t.length ? H.interpolate(s, t) : null; }
function meanOver(s, a, b) { if (!s || !s.t) return null; let sum = 0, k = 0; for (let i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b) { sum += s.v[i]; k++; } return k ? sum / k : null; }
function hourly(s, t0, n) { const o = []; for (let h = 0; h <= n; h++) { const v = at(s, t0 + h * HOUR); o.push(v == null ? null : Math.max(0, v)); } return o; }
// One value per time: the chunked CWMS fetch repeats the reading at each chunk boundary (keep the later one).
function dedupe(s) {
  if (!s || !s.t || !s.t.length) return s;
  const t = [], v = [];
  for (let i = 0; i < s.t.length; i++) { if (t.length && s.t[i] === t[t.length - 1]) { v[v.length - 1] = s.v[i]; continue; } t.push(s.t[i]); v.push(s.v[i]); }
  return Object.assign({}, s, { t, v });
}

const DEBUG = (() => { const i = process.argv.indexOf('--debug'); return i > 0 ? process.argv[i + 1].split(',') : []; })();
async function retry(fn, n) { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= (n || 3)) throw e; await new Promise((r) => setTimeout(r, 3000 * (i + 1))); } } }
// Inputs for one project from the raw fetch: series without repeated times, and the published target. The target
// at time t is the location-level version in force at t (e.g. Detroit's 1,425 ft fall target took effect 1 Aug 2026
// and must not be applied to Dec 2025); none before the first version. `asOf` is kept for callers (unused).
function withPub(p, raw, asOf) {
  const lv = raw.lv, tg = lv ? H.layers.targetFor(p.code, lv) : null;
  return Object.assign({}, raw, { elev: dedupe(raw.elev), out: dedupe(raw.out), inflow: dedupe(raw.inflow), rule: dedupe(raw.rule),
    pub: tg ? { label: tg.label, id: tg.id, at: (t) => { const e = H.levels.pick(lv, tg.id, t); return e ? H.levels.evalSeasonal(e, t) : null; }, inForce: (t) => !!H.levels.pick(lv, tg.id, t) } : null });
}
async function seriesRaw(p, start, end) {
  const get = (spec) => spec ? retry(() => H.history.cwmsChunks(spec, start, end).then((s) => { if (!s.t.length) throw new Error('empty ' + spec.name); return s; }), 3).catch((e) => { console.log('  ' + p.code + ' fetch failed: ' + e.message); return { t: [], v: [] }; }) : Promise.resolve({ t: [], v: [] });
  const [elev, out, inflow, rule, rt, lv] = await Promise.all([get(p.series.elev), get(p.series.out), get(p.series.inflow),
    H.fetchCwms(p.series.rule, start, end + 10 * DAY).catch(() => ({ t: [], v: [] })),
    H.ratings.load(H.ratings.cwmsDefs('storage', p.code)[0]).then((e) => e.data.kind === '1d' ? { xs: e.data.xs, ys: e.data.ys } : null).catch(() => null),
    H.levels.fetchProjectLevels(p.code).catch(() => null)]);
  return { elev, out, inflow, rule, rating: rt, lv };
}

// Inputs from a cache / fixture document { today, raw: { CODE: raw }, ms }.
function fromDoc(c) {
  const data = {};
  EN.ORDER.forEach((code) => { if (c.raw[code]) data[code] = withPub(byCode[code], c.raw[code], c.today); });
  const ms = { salem: dedupe(c.ms && c.ms.salem), albany: dedupe(c.ms && c.ms.albany) };
  return { today: c.today, data, ms, gages: c.gages || {} };
}

// --cache FILE (gzipped JSON): read the fetched inputs from FILE when it exists, else fetch and write it.
// Lets the engine be tuned offline against one fixed year of data.
const CACHE = (() => { const i = process.argv.indexOf('--cache'); return i > 0 ? process.argv[i + 1] : null; })();
async function loadInputs(today) {
  const zlib = require('zlib');
  if (CACHE && fs.existsSync(CACHE)) {
    const c = JSON.parse(zlib.gunzipSync(fs.readFileSync(CACHE)).toString());
    console.log('inputs from cache ' + CACHE + ' (fetched ' + new Date(c.fetchedAt).toISOString() + ')');
    return fromDoc(c);
  }
  const dEnd = today - 8 * DAY, dStart = dEnd - (argDays - 1) * DAY, fetchStart = dStart - 3 * DAY, fetchEnd = dEnd + 9 * DAY;
  console.log('fetching ' + new Date(fetchStart).toISOString().slice(0, 10) + ' .. ' + new Date(fetchEnd).toISOString().slice(0, 10) + '…');
  const raw = {};
  for (const code of EN.ORDER) raw[code] = await seriesRaw(byCode[code], fetchStart, fetchEnd);
  const ms = await mainstem(fetchStart, fetchEnd).catch(() => ({ salem: null, albany: null }));
  const gages = await gageRatings();
  const doc = { fetchedAt: Date.now(), today, days: argDays, raw, ms, gages };
  if (CACHE) { fs.writeFileSync(CACHE, zlib.gzipSync(JSON.stringify(doc))); console.log('wrote cache ' + CACHE); }
  return fromDoc(doc);
}

// USGS stage–discharge ratings of the gages below the dams (ramp limits in ft/hr, js/ramps.js), current ones.
async function gageRatings() {
  const out = {};
  for (const code of Object.keys(RA.RULES)) {
    const site = RA.RULES[code].gage;
    if (!site || out[site]) continue;
    try { const e = await H.ratings.load(H.ratings.usgsDef(site)); out[site] = { xs: e.data.xs, ys: e.data.ys, ratingId: e.data.ratingId || null }; }
    catch (e) { console.log('  gage rating ' + site + ' failed: ' + e.message); }
  }
  return out;
}

async function mainstem(start, end) {
  const j = await H.usgsFetch({ sites: ['14191000', '14174000'], codes: ['00060'], daily: true, stat: '00003', start, end }, 90000);
  const by = {};
  ((j && j.value && j.value.timeSeries) || []).forEach((ts) => { by[ts.sourceInfo.siteCode[0].value] = H.history.parseUsgs({ value: { timeSeries: [ts] } }, true)['00060']; });
  return { salem: by['14191000'] || null, albany: by['14174000'] || null };
}

/*
 * Replays the schedule day by day over each window [dStart, dEnd] (Pacific midnights; the simulated pools start
 * from the actual pools at each window's start). inputs: { data, ms, gages } from fromDoc(). opts: { windows, debug, log,
 * ramps ('rules' (default): each dam's published ramping limits | 'flat': 100 cfs/hr everywhere), fromActual (plan each
 * day from the actual pool and release, as the live job does, instead of the simulated "if followed" pool),
 * onDay(t0, schedule, inp) (called with each day's schedule), tier (force a mainstem tier; default: the
 * conservation-season designation computed from the recorded pools, js/wateryear.js) }.
 * -> { projects, basin, diag } — projects/basin as in backtest.json; diag per project (regression checks):
 *    pinnedHours   hours the simulated pool sat at an end of its elevation–storage table (water appears or
 *                  vanishes there, so the simulation is no longer a water balance);
 *    inflowAF      inflow into the simulated pool (ac-ft); localAF the local part above a re-regulating dam;
 *                  phantomAF water the simulation adds that is not in the record (days whose recorded inflow was
 *                  below the upstream release, local clipped to zero);
 *    belowFloor    days the suggested daily mean release was below the engine's own floor, not counting days
 *                  that start below it (the release is still ramping up to it); rampDays those flagged days;
 *    days, minLocal (lowest daily local inflow before clipping, cfs).
 */
// Temperature-tower levels: Cougar's tower works above 1,571 ft (WFOP; js/schedule-core.js). No other tower level is encoded.
const TOWER = { CGR: 1571 };
// Full pool (top of conservation) per dam: the engine's table, or the same values for an engine without one (scoring only).
const FULL_POOL = EN.FULL || { HCR: 1541, LOP: 926, FAL: 830, COT: 790, DOR: 832, CGR: 1690, BLU: 1350, FRN: 373.5, GPR: 1010, DET: 1563.5, FOS: 637 };
// Control points (data/schedule/control-points.json.gz): NWS action / flood flows and USGS daily mean / daily max, 2014–2026.
// As-issued forecast history (data/forecast-archive/history): GEFS basin rain and NWM medium-range, per year.
const FH = {};
function fcHist(kind, y) {
  const k = kind + y;
  if (FH[k] === undefined) { try { FH[k] = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'forecast-archive', 'history', kind + '-' + y + '.json.gz')))); } catch (e) { FH[k] = null; } }
  return FH[k];
}
function fcIssue(kind, day) { const d = fcHist(kind, +day.slice(0, 4)); return d && d.issues ? { doc: d, iss: d.issues[day] || null } : null; }
// GEFS rain as known at t0 (00:00 Pacific of local day L): the 00Z issue of L (out by ~22:00 the evening before) for the
// future, and each earlier day's own issue (its first 24 h) for the 10 days before -> the inflow model's rain { t, p }.
function gefsRain(c, t0) {
  const L = new Date(t0 + 12 * HOUR - 8 * HOUR).toISOString().slice(0, 10), z0 = Date.parse(L + 'T00:00:00Z'), o = { t: [], p: [], fz: [], temp: [] };
  for (let d = 10; d >= 1; d--) {
    const day = new Date(z0 - d * DAY).toISOString().slice(0, 10), f = fcIssue('rain', day), v = f && f.iss && f.iss[c];
    for (let k = 0; k < 4; k++) { o.t.push(z0 - d * DAY + (k + 1) * 6 * HOUR); o.p.push(v ? v[k] || 0 : 0); o.fz.push(null); o.temp.push(null); }
  }
  const f = fcIssue('rain', L), v = f && f.iss && f.iss[c];
  if (!v) return null;
  f.doc.leads_h.forEach((lh, k) => { o.t.push(z0 + lh * HOUR); o.p.push(v[k] || 0); o.fz.push(null); o.temp.push(null); });
  return o;
}
/*
 * Simulated forecast (trend model, js/trendfc.js) for opts.fcHist 'trend': as of t0, from the hourly computed inflow and
 * the basin rain fallen up to t0 (data/trendfc/hist-<year>.json.gz; no rain forecast), with the coefficients fitted on
 * 2014–2022 only (coefTrain), up to the dam's validated horizon; after it the engine's no-forecast rule from the
 * horizon value (held, or a recession toward the 7-day base in a storm). null where no horizon (FAL / DET / GPR:
 * persistence then). TRENDFC_DIR overrides the directory.
 */
let TREND = null;
function trendData() {
  if (TREND) return TREND;
  const zlib = require('zlib'), dir = process.env.TRENDFC_DIR || path.join(__dirname, '..', 'data', 'trendfc');
  TREND = { params: null, years: {} };
  try {
    const P = JSON.parse(fs.readFileSync(path.join(dir, 'params.json'), 'utf8'));
    Object.keys(P.projects).forEach((c) => { Object.keys(P.projects[c].leads).forEach((L) => { const l = P.projects[c].leads[L]; if (l.coefTrain) { l.coef = l.coefTrain; l.lim = l.limTrain || l.lim; } }); });
    TREND.params = P;
    fs.readdirSync(dir).filter((f) => /^hist-\d{4}\.json\.gz$/.test(f)).forEach((f) => { const d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f)))); TREND.years[new Date(d.from).getUTCFullYear()] = d; });
  } catch (e) { TREND.params = null; }
  return TREND;
}
function trendSeries(c, t0, inflowRec, only) {
  const TF = require('../js/trendfc.js'), T = trendData();
  if (!T.params) return null;
  const inflow = { t: [], v: [] }, rain = { t: [], p: [] };
  for (let h = -70; h <= 0; h++) {
    const t = Math.floor(t0 / HOUR) * HOUR + h * HOUR, d = T.years[new Date(t).getUTCFullYear()];
    if (!d || !d.inflow[c]) continue;
    const k = Math.round((t - d.from) / HOUR);
    if (k < 0 || k >= d.hours) continue;
    if (d.inflow[c][k] != null) { inflow.t.push(t); inflow.v.push(d.inflow[c][k]); }
    if (d.rain[c] && d.rain[c][k] != null) { rain.t.push(t); rain.p.push(d.rain[c][k]); }
  }
  const f = TF.forecast(T.params, c, inflow, rain, t0);
  if (!f) return null;
  if (only) return { t: f.t.slice(), v: f.v.slice(), src: 'trend' };   // the trend line alone, to its horizon
  const base = C.inflowBase(inflowRec, t0), vH = f.v[f.v.length - 1], tH = f.t[f.t.length - 1], t = f.t.slice(), v = f.v.slice();
  const recede = base != null && vH > 2 * base;
  for (let h = 1; tH + h * HOUR <= t0 + 168 * HOUR; h++) { t.push(tH + h * HOUR); v.push(recede ? base + (vH - base) * Math.exp(-(h + 0.5) / 120) : vH); }
  return { t, v, src: 'trend' };
}
// Blend (opts.fcHist 'trendgefs'): the trend line to its horizon, then the GEFS-rain inflow model, joined over 12 h
// (linear from the trend's last value to the model). Either alone where the other is missing.
function blendSeries(tr, gf) {
  if (!tr) return gf;
  if (!gf || !gf.t || gf.t.length < 2) return tr;
  const tH = tr.t[tr.t.length - 1], vH = tr.v[tr.v.length - 1], t = tr.t.slice(), v = tr.v.slice(), J = 12 * HOUR;
  const g = (x) => { if (x <= gf.t[0]) return gf.v[0]; for (let i = 1; i < gf.t.length; i++) if (gf.t[i] >= x) return gf.v[i - 1] + (gf.v[i] - gf.v[i - 1]) * (x - gf.t[i - 1]) / (gf.t[i] - gf.t[i - 1]); return gf.v[gf.v.length - 1]; };
  for (let x = tH + HOUR; x <= gf.t[gf.t.length - 1]; x += HOUR) { const w = Math.min(1, (x - tH) / J); t.push(x); v.push((1 - w) * vH + w * g(x)); }
  return { t, v, src: 'trend+gefs' };
}
// NWM medium-range series (reservoir inflow by project code, or control-point flow by USGS site) as issued for local day L.
function nwmSeries(key, t0) {
  const L = new Date(t0 + 12 * HOUR - 8 * HOUR).toISOString().slice(0, 10), z0 = Date.parse(L + 'T00:00:00Z'), f = fcIssue('nwm', L), v = f && f.iss && f.iss[key];
  if (!v || !v.some((x) => x != null)) return null;
  const t = [], q = [];
  f.doc.leads_h.forEach((lh, k) => { if (v[k] != null) { t.push(z0 + lh * HOUR); q.push(Math.max(0, v[k])); } });
  return t.length > 1 ? { t, q, issued: z0 } : null;
}
let SKILL_DOC;
function poolSkill() { if (SKILL_DOC === undefined) { try { SKILL_DOC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'skill.json'), 'utf8')); } catch (e) { SKILL_DOC = null; } } return SKILL_DOC; }
let CP_DOC;
function controlPoints() {
  if (CP_DOC !== undefined) return CP_DOC;
  try { CP_DOC = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'schedule', 'control-points.json.gz')))); } catch (e) { CP_DOC = null; }
  return CP_DOC;
}
const dayKeyP = (t) => new Date(t - 8 * HOUR).toISOString().slice(0, 10);   // Pacific standard day of t
const CHANGE_MIN = 10;   // cfs: a smaller hour-to-hour difference is not counted as a release change
function replay(inputs, opts) {
  // opts.routed: the mainstem balance through js/routing.js (data/routing/params.json) instead of fixed lags.
  if (opts && opts.routed) { const RO = require('../js/routing.js'); if (!RO.getParams()) RO.setParams(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'routing', 'params.json'), 'utf8'))); }
  const data = inputs.data, ms = inputs.ms, log = (opts && opts.log) || (() => {}), debug = (opts && opts.debug) || [];
  const rts = {};
  EN.ORDER.forEach((c) => { if (data[c] && data[c].rating) rts[c] = D.makeRating(data[c].rating.xs, data[c].rating.ys); });
  const stat = {}, diag = {};
  EN.ORDER.forEach((c) => {
    stat[c] = { chDays: 0, changes: 0, events: 0, chMax: 0, days: 0, absErr: 0, err: 0, within: 0, simMiss: 0, actMiss: 0, missN: 0, minOk: 0, actMinOk: 0, minN: 0, monthly: {} };
    diag[c] = { days: 0, pinnedHours: 0, inflowAF: 0, localAF: 0, phantomAF: 0, minLocal: null, belowFloor: 0, rampDays: 0 };
  });
  const basin = { salem: { n: 0, act: 0, sug: 0 }, albany: { n: 0, act: 0, sug: 0 } };
  // Conservation-season designation (js/wateryear.js) from the recorded pools: system storage at a time, and the
  // share of capacity the rule curves hold then (for the provisional projection before 20 May).
  const sysAt = (t, rule) => { const pr = {}; Object.keys(WY.RULE_RANGE).forEach((c) => { if (rts[c] && data[c]) pr[c] = { rt: rts[c], pool: at(rule ? data[c].rule : data[c].elev, t) }; }); return WY.systemStorage(pr); };
  const wyCache = {};
  const waterYear = (t) => {
    const k = Math.floor(t / DAY);
    if (!wyCache[k]) wyCache[k] = WY.season(t, (a) => { const s = sysAt(a, false); return s.n >= 9 ? s.af : null; }, (a) => { const s = sysAt(a, true); return s.n >= 9 && s.cap ? s.af / s.cap : null; });
    return wyCache[k];
  };
  // opts.cadence { days: [Pacific weekdays, 0 = Sun], reissue: true }: schedules issued on those days only and followed
  // hour by hour in between; each other day the re-issue rule (EN.reissueCheck) replaces a project's issued schedule
  // (with its pass-through partner) where keeping it would miss.
  const trace = opts.trace ? {} : null;   // opts.trace: per project, each day's simulated pool (00:00) and suggested mean release
  const cad = opts.cadence || null, reissues = { issues: 0, days: 0, projects: {} };
  // Outcomes: the dams' simulated hourly releases and daily pools (for the control points, refill, drawdown and dam safety).
  const cpd = opts.controlPoints === false ? null : (opts.controlPoints || controlPoints());
  const simH = {}, days = {}, skill = {};
  opts.windows.forEach(([dStart, dEnd]) => {
  const sim = {};   // simulated state per project: { S, Q }
  let prevPlan = null;   // yesterday's planned release for today (dead band)
  let issued = null;     // cadence: per project { t0, profile, E }
  let sinceIssue = 0;    // re-issues since the last regular issue (opts.cadence.maxReissue)
  for (let d = dStart; d <= dEnd; d += DAY) {
    const t0 = pacificMidnight(d + 12 * HOUR), month = new Date(t0 + 12 * HOUR).toISOString().slice(0, 7);
    const wy = opts.tier ? null : waterYear(t0);
    const inp = { t0, hours: 168, mode: 'limit', ramps: opts.ramps || 'rules', ramp: 100, tier: opts.tier || wy.tier, waterYear: wy, bounds: 'none', projects: {}, gauges: {}, prev: prevPlan, deadband: opts.deadband || 100, basinExp: opts.basinExp || null, routed: !!opts.routed, basinBudget: opts.basinBudget || null, basinAlloc: opts.basinAlloc || null, mainstemPriority: opts.mainstemPriority || null, protectMode: opts.protectMode || null, operable: !!opts.operable, floodCaps: opts.floodCaps === undefined ? true : opts.floodCaps, drawdownFlood: opts.drawdownFlood || 0, fosterMargin: opts.fosterMargin !== false, ddUrgent: opts.ddUrgent !== false, lookAhead: opts.lookAhead };
    EN.ORDER.forEach((c) => {
      const x = data[c], rt = rts[c];
      if (!rt) return;
      const actPool = at(x.elev, t0), actQ = at(x.out, t0);
      if (actPool == null || actQ == null) return;
      if (!sim[c] || opts.fromActual) { try { sim[c] = Object.assign({}, sim[c], { S: rt.stor(actPool), Q: actQ }); } catch (e) { return; } }
      let simPool; try { simPool = rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, sim[c].S))); } catch (e) { return; }
      const hpE = x.pub ? C.heldPublished(x.pub.at, t0 + 168 * HOUR, at(x.rule, t0 + 168 * HOUR), simPool) : null, pubEnd = hpE ? hpE.v : null;
      // opts.rainInflow { R (data/poolfc rain fixture), skill (data/poolfc/skill.json) }: the pool forecast's inflow model
      // with the rain as forecast at the time (Open-Meteo previous runs) instead of persistence; storage projects only.
      // opts.fcHist 'gefs' | 'nwm' | 'both' (GEFS-driven inflow, NWM control points): inflow forecasts as issued (no hindsight) — our inflow model on that day's GEFS rain, or
      // NWM's reservoir inflow; storage projects only.
      let fcH = null;
      if ((opts.fcHist === 'gefs' || opts.fcHist === 'both' || opts.fcHist === 'trendgefs') && !EN.FEEDS[c]) { const rn = gefsRain(c, t0); const sk = poolSkill() && poolSkill().projects && poolSkill().projects[c]; fcH = rn ? PF.inflowSeries(c, { inflow: x.inflow, rain: rn, skill: sk && sk.rain ? { rain: sk.rain } : null }, t0, 168) : null; if (fcH) fcH.src = 'gefs'; }
      if (opts.fcHist === 'trend' && !EN.FEEDS[c]) fcH = trendSeries(c, t0, x.inflow);
      if (opts.fcHist === 'trendgefs' && !EN.FEEDS[c]) fcH = blendSeries(trendSeries(c, t0, x.inflow, true), fcH);
      if (opts.fcHist === 'nwm' && !EN.FEEDS[c]) { const nw = nwmSeries(c, t0); fcH = nw ? { t: nw.t, v: nw.q, src: 'nwm' } : null; }
      const ri = opts && opts.rainInflow;
      let fcRain = ri && !EN.FEEDS[c] ? PF.inflowSeries(c, { inflow: x.inflow, rain: rainFor(ri.R, c, t0, 168, false), skill: ri.skill }, t0, 168) : null;
      // opts.perfectInflow: the inflow that actually came (hindsight benchmark), as far as the record goes.
      // Hindsight local inflow below a feeding dam (Foster / Dexter / Big Cliff): the inflow that came less the upstream release then.
      let localFc = null;
      if (opts && opts.perfectInflow && EN.FEEDS[c] && data[EN.FEEDS[c]]) { localFc = []; for (let h = 0; h <= 168; h++) { const t = t0 + h * HOUR, a = at(x.inflow, t), u = at(data[EN.FEEDS[c]].out, t); if (a == null || u == null) { localFc = null; break; } localFc.push(Math.max(0, a - u)); } }
      if (fcH) fcRain = fcH;
      if (opts && opts.perfectInflow && !EN.FEEDS[c]) { const ft = [], fv = []; for (let h = 0; h <= 168; h++) { const v = at(x.inflow, t0 + h * HOUR); if (v != null) { ft.push(t0 + h * HOUR); fv.push(Math.max(0, v)); } } fcRain = ft.length >= 2 ? { t: ft, v: fv, src: 'actual' } : null; }
      inp.projects[c] = { name: EN.NAMES[c], rating: x.rating, consBottom: byCode[c].cons && byCode[c].cons.storBottom != null ? byCode[c].cons.storBottom : null, pool: { v: simPool, t: t0 }, Q0: sim[c].Q, outHist: x.out, fullPool: FULL_POOL[c] != null ? FULL_POOL[c] : null, localFc: c === 'FOS' ? localFc : null, inflowMean: Math.max(0, meanOver(x.inflow, t0 - DAY, t0) || 0), inflowBase: opts.recede === false || !C.inflowBase ? null : C.inflowBase(x.inflow, t0), fc: null, fcRain: fcRain ? { t: fcRain.t, v: fcRain.v, src: fcRain.src } : null,
        drawdownProgram: !!(x.pub && x.pub.inForce(t0)),
        poolLow: (() => { let m = null; for (let i = 0; i < x.elev.t.length; i++) if (x.elev.t[i] >= t0 - 60 * DAY && x.elev.t[i] <= t0 && (m == null || x.elev.v[i] < m)) m = x.elev.v[i]; return m; })(),
        ruleNow: at(x.rule, t0), ruleEnd: at(x.rule, t0 + 168 * HOUR), ruleAhead: opts.refillAhead === false ? null : at(x.rule, t0 + 168 * HOUR + (EN.REFILL_AHEAD_D || 21) * DAY), pubEnd: pubEnd, pubHeldFrom: hpE ? hpE.heldFrom : null, pubLabel: x.pub ? x.pub.label : null, hist: null,
        gage: RA.RULES[c] && RA.RULES[c].gage && inputs.gages ? inputs.gages[RA.RULES[c].gage] || null : null };
      // Inflow forecast skill (what the plan uses): next-72-h mean, forecast vs what came; storm = more than 2× the 7-day low.
      { const pc = inp.projects[c], fs = C.hourlyInflow(pc.fcRain || pc.fc, pc.inflowMean, t0, 72, pc.inflowBase).series, fm = fs.reduce((a, b) => a + (b || 0), 0) / fs.length, am = meanOver(x.inflow, t0, t0 + 72 * HOUR);
        if (am != null && !EN.FEEDS[c]) { const k = skill[c] || (skill[c] = { n: 0, ae: 0, e: 0, sn: 0, sae: 0, se: 0 }), storm = pc.inflowBase != null && am > 2 * pc.inflowBase; k.n++; k.ae += Math.abs(fm - am); k.e += fm - am; if (storm) { k.sn++; k.sae += Math.abs(fm - am); k.se += fm - am; } } }
      // Governing target on the coming 1 Nov (conservation season, Apr–Oct): the season budget's floor.
      { const dt = new Date(t0 - 8 * HOUR), m = dt.getUTCMonth(); if (m >= 3 && m <= 9) { const tN = Date.UTC(dt.getUTCFullYear(), 10, 1, 20), gN = C.governing(c, tN, at(x.rule, tN), x.pub ? x.pub.at(tN) : null, 'limit', null); inp.projects[c].seasonEnd = gN ? (gN.band ? gN.band[0] : gN.v) : null; } }
    });
    const prevDay = (s) => s ? meanOver(s, t0 - DAY - 12 * HOUR, t0 - 12 * HOUR + 1) : null;   // daily values are stamped at the day
    inp.gauges.salem = { name: 'Salem', now: prevDay(ms.salem), action: null };
    inp.gauges.albany = { name: 'Albany', now: prevDay(ms.albany), action: null };
    // Control points: yesterday's daily mean (what is known at 00:00) and the NWS action flow.
    // River state at the control points (yesterday's mean, action flow) for the drawdown-return gate (engine cpState).
    if (cpd) { inp.cpState = {}; EN.POINTS.forEach((pt) => { const o = cpd.sites[pt.id]; if (o && o.cats && o.cats.action) inp.cpState[pt.id] = { now: o.mean[dayKeyP(t0 - 12 * HOUR)], action: o.cats.action.flow }; }); }
    // Only where the flood caps can act (a river forecast in this run, or caps from the reading alone): otherwise the
    // replay keeps main's gauges (Salem / Albany, no action flows) — the caps are off without a fresh forecast.
    // opts.actionGauges: action flows at the points with the caps off — the basin step's own action-flow cut (as live
    // without a fresh forecast).
    const cpOn = opts.actionGauges || (inp.floodCaps !== false && (opts.perfectInflow || opts.fcHist === 'nwm' || opts.fcHist === 'both' || inp.floodCaps === 'all'));
    if (cpd && cpOn) EN.POINTS.forEach((pt) => { const o = cpd.sites[pt.id]; if (!o || !o.cats || !o.cats.action) return; const v = o.mean[dayKeyP(t0 - 12 * HOUR)], g0 = inp.gauges[pt.id]; inp.gauges[pt.id] = { name: pt.name, now: g0 && g0.now != null ? g0.now : v == null ? null : v, action: o.cats.action.flow, minor: o.cats.minor ? o.cats.minor.flow : null, daily: true };
      // Hindsight (opts.perfectInflow): the uncontrolled flow that came, hourly = the day's max less the dams' releases then.
      if (opts.fcHist === 'nwm' || opts.fcHist === 'both') { const nw = nwmSeries(o.site, t0); if (nw) inp.gauges[pt.id].fc = nw; }
      if (opts.perfectInflow) { const nf = []; for (let h = 0; h <= 168 + 48; h++) { const t = t0 + h * HOUR, mx = o.max[dayKeyP(t)]; if (mx == null) break; let rel = 0; pt.codes.forEach((c) => { const v = at(data[c].out, t - ((pt.lag && pt.lag[c]) || 0) * HOUR); if (v != null) rel += v; }); nf.push(Math.max(0, mx - rel)); } if (nf.length) inp.gauges[pt.id].natFc = nf; } });
    const wd = new Date(t0 + 12 * HOUR).getUTCDay(), isIssue = cad && (!issued || cad.days.indexOf(wd) >= 0);
    const offOf = (c) => issued && issued[c] ? Math.round((t0 - issued[c].t0) / HOUR) : null;
    const fromNow = (c) => { const o = offOf(c); return o == null || o + 24 >= issued[c].profile.length ? null : issued[c].profile.slice(o); };
    let keepH = 24;
    if (cad) { inp.expectHours = 168; for (let k = 1; k <= 7; k++) if (cad.days.indexOf((wd + k) % 7) >= 0) { keepH = 24 * k; break; } inp.keepHours = keepH; }
    if (cad && issued) {
      inp.prev = {}; inp.holdProfile = {};
      Object.keys(issued).forEach((c) => { const f = fromNow(c); if (f) { inp.prev[c] = f[Math.min(24, f.length - 1)]; if (!isIssue) inp.holdProfile[c] = f; } });
    }
    // Operable mode: each project's last release change before now (time, direction), from the releases followed.
    if (opts.operable) { inp.lastChange = {}; Object.keys(simH).forEach((c) => { const ks = Object.keys(simH[c]).map(Number).filter((k) => k < t0).sort((a, b) => b - a).slice(0, 3); let found = null; for (const k of ks) { const d = simH[c][k]; for (let h = d.length - 1; h > 0 && !found; h--) { const dq = d[h] - d[h - 1]; if (Math.abs(dq) >= Math.max(50, 0.05 * Math.max(d[h], d[h - 1]))) found = { t: k + h * HOUR, dir: Math.sign(dq) }; } if (found) break; } if (found) inp.lastChange[c] = found; }); }
    let s;
    try { s = EN.build(inp); } catch (e) { log('day ' + new Date(t0).toISOString().slice(0, 10) + ' failed: ' + e.message); continue; }
    prevPlan = {};
    s.projects.forEach((p) => { if (p.profile && p.profile.length > 48) prevPlan[p.code] = p.profile[48]; });
    if (cad) {
      const take = {};
      if (isIssue) { s.projects.forEach((p) => { if (!p.error && p.profile) take[p.code] = true; }); reissues.issues++; issued = issued || {}; sinceIssue = 0; }
      else if (cad.reissue !== false && !(cad.maxReissue != null && sinceIssue >= cad.maxReissue)) {
        s.projects.forEach((p) => { if (p.error || !p.profile) return; const f = fromNow(p.code); const o = offOf(p.code), ex = issued[p.code] && issued[p.code].E ? issued[p.code].E[o + keepH] : null; const rc = f ? EN.reissueCheck(f, p, ex, { flowBand: cad.flowBand }) : { need: true, why: 'issue ran out' }; if (rc.need) { take[p.code] = true; if (opts.onReissue) opts.onReissue(t0, p.code, rc); } });
        Object.keys(take).forEach((c) => { if (EN.FEEDS[c]) take[EN.FEEDS[c]] = true; if (EN.FEEDS_INTO[c]) take[EN.FEEDS_INTO[c]] = true; });
        const k = Object.keys(take).filter((c) => fromNow(c));
        if (k.length) { reissues.days++; sinceIssue++; k.forEach((c) => { reissues.projects[c] = (reissues.projects[c] || 0) + 1; }); }
      } else s.projects.forEach((p) => { if (!p.error && p.profile && !fromNow(p.code)) take[p.code] = true; });
      s.projects.forEach((p) => { if (take[p.code] && !p.error && p.profile) issued[p.code] = { t0, profile: p.profile, E: p.expect.E }; });
      // The day follows the schedule in force.
      s = Object.assign({}, s, { projects: s.projects.map((p) => { const f = fromNow(p.code); return f && !p.error ? Object.assign({}, p, { profile: f }) : p; }) });
    }
    if (opts.onDay) opts.onDay(t0, s, inp);
    const sug = {}, act = {};
    s.projects.forEach((p) => {
      if (p.error || !p.profile) return;
      const c = p.code, x = data[c], rt = rts[c], st = stat[c], dg = diag[c];
      const q24 = p.profile.slice(0, 24), sugMean = q24.reduce((a, b) => a + b, 0) / 24, actMean = meanOver(x.out, t0, t0 + DAY);
      sug[c] = sugMean; act[c] = actMean;
      // advance the simulated pool one day, hour by hour, with the inflow that actually came
      const uc = EN.FEEDS[c];
      let inH;
      if (uc && sim[uc] && sim[uc].day && data[uc]) {   // a re-regulating dam's real inflow = upstream release + local; use the simulated upstream release
        // Local inflow = the day's (inflow − upstream release), clipped at zero only as a daily total: clipping hour
        // by hour adds a false surplus wherever the two records are out of phase (lag, peaking), which a
        // re-regulating pool (Big Cliff: ~115 ac-ft per ft) turns into feet of drift.
        const raw = (meanOver(x.inflow, t0, t0 + DAY) || 0) - (meanOver(data[uc].out, t0, t0 + DAY) || 0), local = Math.max(0, raw);
        dg.localAF += local * 24 * AF; dg.phantomAF += (local - raw) * 24 * AF;
        if (dg.minLocal == null || raw < dg.minLocal) dg.minLocal = raw;
        inH = q24.map((q, h) => (sim[uc].day[h] || 0) + local);
      } else { const ih = hourly(x.inflow, t0, 24); inH = q24.map((q, h) => ih[h] || 0); }
      // Release changes this day: hours whose release differs from the hour before by ≥ CHANGE_MIN cfs (each hourly step of a
      // ramp is one); events = runs of consecutive changing hours (one ramp).
      { let prevQ = sim[c].Q, ch = 0, ev = 0, run = false;
        q24.forEach((q) => { const c1 = Math.abs(q - prevQ) >= CHANGE_MIN; if (c1) { ch++; if (!run) ev++; } run = c1; prevQ = q; });
        st.chDays++; st.changes += ch; st.events += ev; if (ch > st.chMax) st.chMax = ch;
        // Release changes at 6-h resolution, engine and USACE alike (the release record is 6-hourly): 6-h steps whose mean
        // differs from the step before by ≥ max(50 cfs, 5 %).
        const big = (a, b) => Math.abs(a - b) >= Math.max(50, 0.05 * Math.max(a, b));
        const s6 = [0, 1, 2, 3].map((k) => q24.slice(6 * k, 6 * k + 6).reduce((a, b) => a + b, 0) / 6), a6 = [0, 1, 2, 3].map((k) => meanOver(x.out, t0 + 6 * k * HOUR, t0 + 6 * (k + 1) * HOUR));
        if (st.prev6s != null) { let n = 0, p = st.prev6s; s6.forEach((v) => { if (big(v, p)) n++; p = v; }); st.ch6n = (st.ch6n || 0) + 1; st.ch6s = (st.ch6s || 0) + n; }
        if (st.prev6a != null && a6.every((v) => v != null)) { let n = 0, p = st.prev6a; a6.forEach((v) => { if (big(v, p)) n++; p = v; }); st.ch6an = (st.ch6an || 0) + 1; st.ch6a = (st.ch6a || 0) + n; }
        st.prev6s = s6[3]; st.prev6a = a6[3]; }
      let S = sim[c].S;
      dg.inflowAF += inH.reduce((a, b) => a + b, 0) * AF;
      for (let h = 0; h < 24; h++) {
        S += (inH[h] - q24[h]) * AF;
        if (S <= rt.storMin || S >= rt.storMax) { dg.pinnedHours++; S = Math.max(rt.storMin, Math.min(rt.storMax, S)); }
      }
      sim[c] = { S, Q: q24[23], day: q24 };
      // 15 May pool (simulated / actual / rule) and days below a temperature tower's level (Jun–Oct).
      { const md = new Date(t0 + 12 * HOUR - 8 * HOUR).toISOString().slice(5, 10), sp = inp.projects[c].pool.v;
        if (md === '05-15') st.may15 = { sim: sp, act: at(x.elev, t0), rule: at(x.rule, t0) };
        if (TOWER[c] && md >= '06-01' && md <= '10-31') { st.towerN = (st.towerN || 0) + 1; if (sp < TOWER[c]) st.towerSim = (st.towerSim || 0) + 1; const ap = at(x.elev, t0); if (ap != null && ap < TOWER[c]) st.towerAct = (st.towerAct || 0) + 1; } }
      if (trace) (trace[c] = trace[c] || []).push({ t0, pool: inp.projects[c].pool.v, q: sugMean, actPool: at(x.elev, t0), actQ: actMean, floor: p.floor });
      (simH[c] = simH[c] || {})[t0] = q24;
      (days[c] = days[c] || []).push({ t0, sp: inp.projects[c].pool.v, ap: at(x.elev, t0), rule: at(x.rule, t0), pub: x.pub && x.pub.inForce(t0) ? x.pub.at(t0) : null });
      dg.days++;
      if (sugMean < p.floor - 1) { if (inp.projects[c].Q0 < p.floor - 1) dg.rampDays++; else dg.belowFloor++; }
      // scores
      const m = st.monthly[month] || (st.monthly[month] = { n: 0, absErr: 0, simMiss: 0, actMiss: 0 });
      if (actMean != null) { st.days++; st.absErr += Math.abs(sugMean - actMean); st.err += sugMean - actMean; if (Math.abs(sugMean - actMean) <= 0.15 * Math.max(actMean, 100)) st.within++; m.n++; m.absErr += Math.abs(sugMean - actMean); }
      // Scored against the same target the engine plans to: a held published target, or the drawdown hold (the pool at 00:00).
      const ruleT = at(x.rule, t0), hpT = x.pub ? C.heldPublished(x.pub.at, t0, ruleT, at(x.elev, t0)) : null, pubT = hpT ? hpT.v : null;
      const lowT = (() => { let m = null; for (let i = 0; i < x.elev.t.length; i++) if (x.elev.t[i] >= t0 - 60 * DAY && x.elev.t[i] <= t0 && (m == null || x.elev.v[i] < m)) m = x.elev.v[i]; return m; })();
      const holdT = opts.drawdownScore !== false && x.pub && x.pub.inForce(t0) ? C.drawdownHold(c, t0, ruleT, pubT, at(x.elev, t0), lowT) : null;
      const actPool = at(x.elev, t0), tgtNow = C.governing(c, t0, ruleT, holdT ? holdT.v : pubT, 'limit', null);
      if (tgtNow && actPool != null) {
        const sp = inp.projects[c].pool.v, ms = C.missFrom(tgtNow, sp), ma = C.missFrom(tgtNow, actPool);   // simulated pool at 00:00 (before this day's releases)
        st.simMiss += ms; st.actMiss += ma; st.missN++; m.simMiss += ms; m.actMiss += ma;
      }
      if (debug.indexOf(c) >= 0 && ((t0 - dStart) / DAY) % 7 < 1) log('DBG ' + c + ' ' + new Date(t0).toISOString().slice(0, 10) + ' actPool ' + (actPool == null ? '-' : actPool.toFixed(1)) + ' simPool ' + inp.projects[c].pool.v.toFixed(1) + ' rule ' + (at(x.rule, t0) || 0).toFixed(1) + ' pub ' + (x.pub ? (x.pub.at(t0) || 0).toFixed(1) : '-') + ' tgt7 ' + (p.target || 0).toFixed(1) + ' Q0 ' + Math.round(inp.projects[c].Q0) + ' sug ' + Math.round(sugMean) + ' act ' + Math.round(actMean || 0) + ' inPers ' + Math.round(inp.projects[c].inflowMean) + ' inAct ' + Math.round(meanOver(x.inflow, t0, t0 + DAY) || 0) + ' floor ' + p.floor + ' status ' + p.status + ' ' + (p.reasons || []).join(' | '));
      const mf = MF.projectMin(c, t0, null);
      if (mf && actMean != null) { st.minN++; if (sugMean >= mf.cfs - 1) st.minOk++; if (actMean >= mf.cfs - 1) st.actMinOk++; }
    });
    const mm = MF.mainstemMin(t0, inp.tier);
    [['salem', ms.salem, mm.salemInst, EN.POINTS.filter((x) => x.id === 'salem')[0].codes], ['albany', ms.albany, mm.albany, EN.POINTS.filter((x) => x.id === 'albany')[0].codes]].forEach(([k, srs, min, codes]) => {
      const actQ = srs ? meanOver(srs, t0 - 12 * HOUR, t0 + 12 * HOUR + 1) : null;
      if (actQ == null || min == null) return;
      let delta = 0; codes.forEach((c) => { if (sug[c] != null && act[c] != null) delta += sug[c] - act[c]; });
      basin[k].n++; if (actQ >= min) basin[k].act++; if (actQ + delta >= min) basin[k].sug++;
      if (process.env.BT_DBG_MAIN && actQ >= min && actQ + delta < min) log('MAINMISS ' + k + ' ' + new Date(t0).toISOString().slice(0, 10) + ' act ' + Math.round(actQ) + ' delta ' + Math.round(delta) + ' min ' + min + ' ' + codes.map((c) => c + ':' + Math.round((sug[c] || 0) - (act[c] || 0))).join(' '));
      basin[k].shortAct = (basin[k].shortAct || 0) + Math.max(0, min - actQ); basin[k].shortSug = (basin[k].shortSug || 0) + Math.max(0, min - actQ - delta);
    });
    if ((t0 - dStart) % (30 * DAY) < DAY) log(new Date(t0).toISOString().slice(0, 10) + ' done');
  }
  });

  const outcomes = scoreOutcomes(data, simH, days, cpd, opts.windows);
  const projects = EN.ORDER.map((c) => {
    const st = stat[c];
    return { code: c, name: EN.NAMES[c], may15: st.may15 || null, tower: st.towerN ? { level: TOWER[c], n: st.towerN, sim: st.towerSim || 0, act: st.towerAct || 0 } : null, changes6PerDay: st.ch6n ? st.ch6s / st.ch6n : null, actChanges6PerDay: st.ch6an ? st.ch6a / st.ch6an : null, changesPerDay: st.chDays ? st.changes / st.chDays : null, eventsPerDay: st.chDays ? st.events / st.chDays : null, changesMaxDay: st.chMax, days: st.days, releaseMAE: st.days ? st.absErr / st.days : null, releaseBias: st.days ? st.err / st.days : null, within15: st.days ? st.within / st.days : null,
      simTargetErr: st.missN ? st.simMiss / st.missN : null, actTargetErr: st.missN ? st.actMiss / st.missN : null, minMet: st.minN ? st.minOk / st.minN : null, actMinMet: st.minN ? st.actMinOk / st.minN : null,
      monthly: Object.keys(st.monthly).sort().map((k) => { const m = st.monthly[k]; return { month: k, n: m.n, releaseMAE: m.n ? m.absErr / m.n : null, simTargetErr: m.n ? m.simMiss / m.n : null, actTargetErr: m.n ? m.actMiss / m.n : null }; }) };
  });
  // opts.keepHourly: the engine's hourly releases as followed, per project { t: [], q: [] } (operability scoring).
  let hourlyOut = null;
  if (opts.keepHourly) { hourlyOut = {}; Object.keys(simH).forEach((c) => { const ks = Object.keys(simH[c]).map(Number).sort((a, b) => a - b), t = [], q = []; ks.forEach((k) => simH[c][k].forEach((v, h) => { t.push(k + h * HOUR); q.push(v); })); hourlyOut[c] = { t, q }; }); }
  const inflowSkill = {}; Object.keys(skill).forEach((c) => { const k = skill[c]; inflowSkill[c] = { n: k.n, mae: k.n ? k.ae / k.n : null, bias: k.n ? k.e / k.n : null, stormN: k.sn, stormMae: k.sn ? k.sae / k.sn : null, stormBias: k.sn ? k.se / k.sn : null }; });
  return { projects, diag, trace, outcomes, inflowSkill, hourlyOut, reissues: cad ? reissues : null,
    basin: { salem: { days: basin.salem.n, actual: basin.salem.n ? basin.salem.act / basin.salem.n : null, suggested: basin.salem.n ? basin.salem.sug / basin.salem.n : null, shortAct: basin.salem.shortAct || 0, shortSug: basin.salem.shortSug || 0 },
      albany: { days: basin.albany.n, actual: basin.albany.n ? basin.albany.act / basin.albany.n : null, suggested: basin.albany.n ? basin.albany.sug / basin.albany.n : null, shortAct: basin.albany.shortAct || 0, shortSug: basin.albany.shortSug || 0 } } };
}

/*
 * Outcome scorecard, engine (sim) vs USACE (act), over the replayed days.
 *   points:  per control point, days whose daily max is above the NWS action / minor-flood flow, and the peak.
 *            Engine flow = actual daily max + the largest hourly change the engine's releases make there that day
 *            (sim − actual release of each dam above it, moved by its travel time).
 *   pools:   per dam — days more than 1 ft above full pool and the most above it (dam safety); deep-drawdown days (a published target in force more than
 *            5 ft below the rule curve, Oct–Jan) with the pool within 2 ft of it; summer (Jun–Sep) mean shortfall
 *            below the rule curve.
 */
function scoreOutcomes(data, simH, days, cpd, windows) {
  const out = { points: {}, pools: {} };
  const pm = {}, mid = (t) => { const k = Math.floor(t / HOUR); return pm[k] != null ? pm[k] : (pm[k] = pacificMidnight(t)); };
  const relSim = (c, t) => { const k = mid(t), d = simH[c] && simH[c][k]; return d ? d[Math.min(23, Math.floor((t - k) / HOUR))] : null; };
  if (cpd) EN.POINTS.forEach((pt) => {
    const o = cpd.sites[pt.id]; if (!o || !o.cats || !o.cats.action) return;
    const act = o.cats.action.flow, minor = o.cats.minor ? o.cats.minor.flow : null, r = { action: act, minor, n: 0, actDays: 0, simDays: 0, actMinor: 0, simMinor: 0, actPeak: 0, simPeak: 0 };
    windows.forEach(([a, b]) => {
      for (let d = a; d <= b; d += DAY) {
        const t0 = pacificMidnight(d + 12 * HOUR), mx = o.max[dayKeyP(t0 + 12 * HOUR)];
        if (mx == null) continue;
        let dmax = -Infinity;
        for (let h = 0; h < 24; h++) {
          let dq = 0;
          pt.codes.forEach((c) => { const lag = (pt.lag && pt.lag[c]) || 0, t = t0 + h * HOUR - lag * HOUR, s = relSim(c, t), av = at(data[c].out, t); if (s != null && av != null) dq += s - av; });
          if (dq > dmax) dmax = dq;
        }
        const sm = Math.max(0, mx + (isFinite(dmax) ? dmax : 0));
        (r.daily = r.daily || []).push([dayKeyP(t0 + 12 * HOUR), Math.round(mx), Math.round(sm)]);
        r.n++; if (mx >= act) r.actDays++; if (sm >= act) r.simDays++; if (minor && mx >= minor) r.actMinor++; if (minor && sm >= minor) r.simMinor++;
        r.actPeak = Math.max(r.actPeak, mx); r.simPeak = Math.max(r.simPeak, sm);
      }
    });
    out.points[pt.id] = r;
  });
  Object.keys(days).forEach((c) => {
    const full = FULL_POOL[c], r = { n: 0, actFull: 0, simFull: 0, ddN: 0, ddAct: 0, ddSim: 0, sumN: 0, sumAct: 0, sumSim: 0 };
    days[c].forEach((x) => {
      if (x.ap == null) return;
      r.n++;
      if (full != null) { if (x.sp > full + 1) r.simFull++; if (x.ap > full + 1) r.actFull++; r.simOver = Math.max(r.simOver || 0, x.sp - full); r.actOver = Math.max(r.actOver || 0, x.ap - full); }
      const m = new Date(x.t0 + 12 * HOUR).getUTCMonth();
      if (x.pub != null && x.rule != null && x.pub < x.rule - 5 && (m >= 9 || m === 0)) { r.ddN++; if (x.ap <= x.pub + 2) r.ddAct++; if (x.sp <= x.pub + 2) r.ddSim++; }
      if (x.rule != null && m >= 5 && m <= 8) { r.sumN++; r.sumAct += Math.max(0, x.rule - x.ap); r.sumSim += Math.max(0, x.rule - x.sp); }
    });
    out.pools[c] = r;
  });
  return out;
}

async function main() {
  const inputs = await loadInputs(pacificMidnight(Date.now())), today = inputs.today, data = inputs.data;
  const dEnd = today - 8 * DAY, dStart = dEnd - (argDays - 1) * DAY;
  console.log('backtest ' + new Date(dStart).toISOString().slice(0, 10) + ' .. ' + new Date(dEnd).toISOString().slice(0, 10));
  for (const code of EN.ORDER) console.log(code + ': elev ' + data[code].elev.t.length + ', out ' + data[code].out.t.length + ', inflow ' + data[code].inflow.t.length + ', rule ' + data[code].rule.t.length + (data[code].rating ? '' : ' NO RATING') + (data[code].pub ? ', target ' + data[code].pub.label : ''));
  const RAMPS = (() => { const i = process.argv.indexOf('--ramps'); return i > 0 ? process.argv[i + 1] : 'rules'; })();
  const r = replay(inputs, { windows: [[dStart, dEnd]], debug: DEBUG, log: console.log, ramps: RAMPS });
  const projects = r.projects;
  const doc = {
    generatedAt: new Date().toISOString(),
    period: new Date(dStart).toISOString().slice(0, 10) + ' to ' + new Date(dEnd).toISOString().slice(0, 10) + ' (' + argDays + ' days)',
    projects,
    basin: r.basin,
    notes: [
      'Inflow at plan time is the mean of the previous 24 h (persistence); the live schedule uses NWRFC forecasts instead, which were not archived for the past year.',
      'Targets use today’s published IRRM / injunction definitions and the current rule curves; minimum flows use the NMFS 2024 BiOp tables (the season was operated under the 2008 BiOp and the injunction). Mainstem minimums use the 80–100% water-supply tier.',
      '“Target miss if followed” simulates the pools with the suggested releases and the inflow that actually came, re-planning every day from the simulated pool; it ignores operating constraints the schedule does not know (flood rules, maintenance, power).',
      'Salem/Albany “with the suggested releases” = actual daily flow + (suggested − actual releases above them), same day, no travel time.'
    ]
  };
  if (process.argv.includes('--stdout')) { console.log(JSON.stringify(doc, null, 1).slice(0, 6000)); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(doc) + '\n');
  console.log('wrote ' + OUT);
  projects.forEach((p) => console.log(p.code.padEnd(4) + ' days ' + p.days + ' · release MAE ' + Math.round(p.releaseMAE) + ' bias ' + Math.round(p.releaseBias) + ' · within15 ' + Math.round(p.within15 * 100) + '% · target miss sim ' + (p.simTargetErr || 0).toFixed(1) + ' ft vs actual ' + (p.actTargetErr || 0).toFixed(1) + ' ft · min met ' + Math.round((p.minMet || 0) * 100) + '% vs ' + Math.round((p.actMinMet || 0) * 100) + '%'));
  console.log('Salem min met: actual ' + Math.round(doc.basin.salem.actual * 100) + '% · suggested ' + Math.round(doc.basin.salem.suggested * 100) + '%; Albany: ' + Math.round(doc.basin.albany.actual * 100) + '% · ' + Math.round(doc.basin.albany.suggested * 100) + '%');
  const dg = r.diag;
  console.log('diag: ' + EN.ORDER.map((c) => c + ' pinned ' + dg[c].pinnedHours + 'h belowFloor ' + dg[c].belowFloor + ' (+' + dg[c].rampDays + ' ramping)' + (dg[c].localAF ? ' phantom ' + (100 * dg[c].phantomAF / dg[c].inflowAF).toFixed(2) + '% of inflow' : '')).join('; '));
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { replay, fromDoc, dedupe, withPub, at, meanOver, hourly, HOUR, DAY, _gefsRain: gefsRain, _nwmSeries: nwmSeries };
