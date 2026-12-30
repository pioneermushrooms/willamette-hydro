#!/usr/bin/env node
/*
 * Phone alerts through ntfy (https://ntfy.sh): run every 15 min by .github/workflows/alerts.yml.
 *
 *   node scripts/alerts.js                     evaluate live data; post to ntfy when NTFY_TOPIC is set, else print (dry run)
 *   node scripts/alerts.js --dry-run           print, never post, never save state
 *   node scripts/alerts.js --fixture <file>    evaluate a saved input file instead of live data (implies --dry-run)
 *   node scripts/alerts.js --now <ISO time>    evaluate as of that time
 *
 * Alerts (data/alerts/config.json; per-project settings = `defaults` with `projects[CODE]` laid over them, field by
 * field; rain and flood: top-level values with `overrides[basin | station id]` laid over them; see normalize()):
 *   release  USACE reported outflow at a project changes by ≥ pct (of the earlier value) and ≥ cfs between hourly
 *            values. Steps within `lookbackHours` not yet alerted are joined into one message (first → last value);
 *            after an alert the project stays quiet for `quietHours`. meanHours > 1 compares means over that many hours
 *            (the hydropower plants LOP / GPR / DET change their release hourly: 24-h means are used there).
 *   net      inflow − outflow (hourly: mean of USACE computed inflow over the hour − the release at the hour) beyond
 *            ±cfs for `holdHours` consecutive hours. Again only when the sign changes; re-armed when |net| < cfs / 2.
 *   netAccel the net changed by ≥ cfsPerHour per hour over the last `hours` (|net(now) − net(now − hours)| / hours).
 *            Once per event; re-armed when the rate falls below half (or flips sign). (net / netAccel: off since
 *            2026-12-11, replaced by surge / gage.)
 *   diverge  the inflow / outflow divergence is accelerating: over consecutive `hours` windows the net's rate of
 *            change keeps its sign, is ≥ cfsPerHour now, ≥ ratio × the window before, and that one was ≥ cfsPerHour / 4
 *            (a step from rest is a surge, not an acceleration). direction: fill (net rising: inflow pulling away from
 *            outflow; default) | draft | both. Once per event; re-armed when the rate stops growing.
 *            Off by default (backtest: ~1.3 a month per free-running dam at 100 cfs/h, 3 h, 2×).
 *   netFlip  the net changes sign: a filling reservoir starts drafting, or the reverse. The new sign must hold for
 *            `holdHours` hourly (meanHours) means, each with |net| ≥ max(minCfs, pct × outflow), after the old sign
 *            had been held the same way. Once per flip; a flip within `quietHours` of the last alert is not sent.
 *            Muted dams (every other type off) stay muted; DEX / BCL (re-regulating) are skipped; meanHours is at
 *            least the release alert's (24 h at the peaking plants).
 *   surge    inflow jumps above its recent baseline; gage: impossible readings (negative where positive, stuck) and
 *            missing data. Once per event (scripts/alerts-sudden.js).
 *   ramp     the release changed faster than the published ramp limit (js/ramps.js), confirmed by the USGS gage below
 *            the dam and held for 2 h, outside flood-risk periods; once per event (scripts/alerts-ramp.js). On by default
 *            at HCR DEX FAL COT DOR CGR BLU FRN; a muted dam stays muted.
 *   rain     Open-Meteo basin rain outlook (js/weather.js, area-weighted over the basin's projects) of ≥ in24 inches
 *            in the next 24 h or ≥ in72 in the next 72 h. Once per event: re-armed when both fall below rearmFrac
 *            of their thresholds.
 *   flood    NWPS forecast peak (js/nwps.js) at a gauge reaching `category` (action) or higher within `days`.
 *            Sent again only if the forecast category rises; re-armed when the forecast drops below it.
 * State (what was sent, per key) lives in data/alerts/state.json, committed by the workflow.
 * NTFY_TOPIC is a repository secret (never committed). NTFY_SERVER overrides https://ntfy.sh.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'data', 'alerts', 'config.json');
const STATE = path.join(ROOT, 'data', 'alerts', 'state.json');
const HOUR = 3600e3;
const RANK = { none: 0, action: 1, minor: 2, moderate: 3, major: 4 };
const CAT_LABEL = { action: 'Action stage', minor: 'Minor flood', moderate: 'Moderate flood', major: 'Major flood' };

const F = require('./ntfy-format.js');
const fmtNum = (v) => Math.round(v).toLocaleString('en-US');
const pacific = (t, opts) => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'America/Los_Angeles', hourCycle: 'h23' }, opts)).format(t);
const hhmm = (t) => pacific(t, { hour: '2-digit', minute: '2-digit' });
const dayHhmm = (t) => pacific(t, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

// Hourly samples of a {t, v} series: at each whole hour in [from, to], the last reading at or before it
// (no older than 75 min). Pure.
function hourly(s, from, to) {
  const out = [];
  if (!s || !s.t || !s.t.length) return out;
  let k = 0;
  for (let h = Math.ceil(from / HOUR) * HOUR; h <= to; h += HOUR) {
    while (k + 1 < s.t.length && s.t[k + 1] <= h) k++;
    if (s.t[k] <= h && h - s.t[k] <= 75 * 60e3 && s.v[k] != null && isFinite(s.v[k])) out.push({ t: h, v: s.v[k] });
  }
  return out;
}

// Mean of the last m values of pts ending at index i (null when fewer than 80 % of the hours have a value).
function meanBack(pts, i, m) {
  if (i - m + 1 < 0) return null;
  let sum = 0, n = 0;
  for (let j = i - m + 1; j <= i; j++) if (pts[j] && pts[j].v != null) { sum += pts[j].v; n++; }
  return n >= Math.ceil(0.8 * m) ? sum / n : null;
}
// Hourly grid [from, to]: { t, v } per whole hour, v null where there is no reading. Pure.
function grid(s, from, to) {
  const h = hourly(s, from, to), by = {}, out = [];
  h.forEach((x) => { by[x.t] = x.v; });
  for (let t = Math.ceil(from / HOUR) * HOUR; t <= to; t += HOUR) out.push({ t, v: by[t] != null ? by[t] : null });
  return out;
}
/*
 * Steps that pass both thresholds, newer than `after`. meanHours = 1: between consecutive hourly values. meanHours = M:
 * the mean of the last M hours against the mean of the M hours before (peaking plants change their release every hour;
 * their daily mean is what matters). Pure.
 */
function releaseSteps(s, cfg, now, after) {
  const M = cfg.meanHours || 1;
  if (M > 1) {
    const g = grid(s, now - (cfg.lookbackHours + 2 * M + 1) * HOUR, now), out = [];
    for (let i = 2 * M; i < g.length; i++) {
      const b = g[i];
      if (b.t <= (after || 0) || b.t < now - cfg.lookbackHours * HOUR) continue;
      const m1 = meanBack(g, i, M), m0 = meanBack(g, i - M, M);
      if (m1 == null || m0 == null) continue;
      const d = Math.abs(m1 - m0);
      if (d >= cfg.cfs && d >= cfg.pct * Math.abs(m0)) out.push({ t: b.t, from: m0, to: m1, meanHours: M });
    }
    return out;
  }
  const pts = hourly(s, now - (cfg.lookbackHours + 1) * HOUR, now), out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = Math.abs(b.v - a.v);
    if (b.t - a.t !== HOUR || b.t <= (after || 0) || b.t < now - cfg.lookbackHours * HOUR) continue;
    if (d >= cfg.cfs && d >= cfg.pct * Math.abs(a.v)) out.push({ t: b.t, from: a.v, to: b.v });
  }
  return out;
}

// ---- Config ---------------------------------------------------------------------------------------------------
// Each field: [type, min, max]. A wrong type or an out-of-range value is ignored (the default stays) with a warning.
const SPEC = {
  release: { on: ['b'], pct: ['n', 0.01, 5], cfs: ['n', 1, 1e6], meanHours: ['i', 1, 48] },
  net: { on: ['b'], cfs: ['n', 1, 1e6], holdHours: ['i', 1, 48], meanHours: ['i', 1, 48] },
  netAccel: { on: ['b'], cfsPerHour: ['n', 1, 1e6], hours: ['i', 1, 24], meanHours: ['i', 1, 48] },
  diverge: { on: ['b'], cfsPerHour: ['n', 1, 1e6], ratio: ['n', 1, 10], hours: ['i', 1, 12], meanHours: ['i', 1, 48], direction: ['c', ['fill', 'draft', 'both']] },
  netFlip: { on: ['b'], minCfs: ['n', 1, 1e6], pct: ['n', 0, 1], holdHours: ['i', 1, 48], meanHours: ['i', 1, 48], quietHours: ['i', 0, 72] },
  surge: { on: ['b'], cfs: ['n', 1, 1e6], frac: ['n', 0, 5], quietHours: ['i', 0, 72], rainIn: ['n', 0, 5], steep: ['b'], releaseFilter: ['b'] },
  gage: { on: ['b'], negCfs: ['n', 1, 1e6], flatHours: ['i', 2, 72], gapHours: ['i', 1, 48], gapHoursHourly: ['i', 1, 48] },
  poolfc: { on: ['b'], hours: ['i', 6, 120], confidence: ['c', ['line', 'band']] },
  ramp: { on: ['b'] },
  mainstemFc: { on: ['b'], days: ['i', 1, 10] },
  rain: { on: ['b'], in24: ['n', 0.01, 50], in72: ['n', 0.01, 100] },
  flood: { on: ['b'], category: ['c', ['action', 'minor', 'moderate', 'major']] }
};
const NO_FLIP = ['DEX', 'BCL'];   // re-regulating pools: no netFlip unless set on there
const PTYPES = ['release', 'net', 'netAccel', 'diverge', 'netFlip', 'surge', 'gage', 'poolfc', 'ramp'];   // per-project alert types
const AUTO = ['netFlip', 'ramp'];   // on by default but following a dam's mute (every other type off)
const DEFAULTS = {
  site: 'https://pioneermushrooms.github.io/willamette-hydro/', maxPerRun: 8,
  release: { lookbackHours: 3, quietHours: 3 },
  defaults: { release: { on: true, pct: 0.20, cfs: 200, meanHours: 1 }, net: { on: false, cfs: 2000, holdHours: 2, meanHours: 1 }, netAccel: { on: false, cfsPerHour: 300, hours: 3, meanHours: 1 },
    diverge: { on: false, cfsPerHour: 100, ratio: 2, hours: 3, meanHours: 1, direction: 'fill' },
    netFlip: { on: true, minCfs: 200, pct: 0.1, holdHours: 2, meanHours: 1, quietHours: 6 },
    surge: { on: false, cfs: 500, frac: 0.2, quietHours: 6, rainIn: 0.05, steep: false, releaseFilter: false }, gage: { on: false, negCfs: 100, flatHours: 12, gapHours: 4, gapHoursHourly: 6 },
    poolfc: { on: false, hours: 36, confidence: 'line' }, ramp: { on: true } },
  projects: {},
  rain: { on: true, in24: 1.0, in72: 2.0, rearmFrac: 0.5, riseFrac: 0.5, riseIn: 0.5, downgrade: true, overrides: {},
    basins: { 'Middle Fork Willamette': ['HCR', 'LOP', 'FAL'], 'Coast Fork / Row River': ['COT', 'DOR'], McKenzie: ['CGR', 'BLU'], 'Long Tom': ['FRN'], 'North Santiam': ['DET'], 'South Santiam': ['GPR', 'FOS'] } },
  flood: { on: true, category: 'action', days: 5, riseFt: 0.5, overrides: {} }
};
function okField(spec, v) {
  if (spec[0] === 'b') return typeof v === 'boolean';
  if (spec[0] === 'c') return spec[1].indexOf(v) >= 0;
  if (spec[0] === 'i') return typeof v === 'number' && Math.floor(v) === v && v >= spec[1] && v <= spec[2];
  return typeof v === 'number' && isFinite(v) && v >= spec[1] && v <= spec[2];
}
// Fields of `src` that pass SPEC[type] (others are reported in warns). Pure.
function pick(type, src, where, warns) {
  const out = {};
  if (src == null) return out;
  if (typeof src !== 'object' || Array.isArray(src)) { warns.push(where + ': not an object'); return out; }
  Object.keys(src).forEach((k) => {
    const sp = SPEC[type][k];
    if (!sp) { warns.push(where + '.' + k + ': unknown field'); return; }
    if (okField(sp, src[k])) out[k] = src[k]; else warns.push(where + '.' + k + ': ' + JSON.stringify(src[k]) + ' is not valid, default kept');
  });
  return out;
}
const num = (v, lo, hi, d) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : d);
/*
 * A complete, validated config from whatever is in config.json (old flat files too: top-level release.pct / cfs are
 * read as defaults.release). Never throws. Returns { cfg, warnings }. Pure (check.js).
 */
function normalize(raw) {
  const w = [], r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : (w.push('config is not an object: defaults used'), {});
  const D = JSON.parse(JSON.stringify(DEFAULTS)), rel = r.release && typeof r.release === 'object' ? r.release : {};
  const cfg = { site: typeof r.site === 'string' ? r.site : D.site, maxPerRun: num(r.maxPerRun, 1, 50, D.maxPerRun),
    release: { lookbackHours: num(rel.lookbackHours, 1, 24, D.release.lookbackHours), quietHours: num(rel.quietHours, 0, 72, D.release.quietHours) }, defaults: {}, projects: {} };
  const rd = r.defaults && typeof r.defaults === 'object' ? r.defaults : {};
  // Old flat files: release.pct / release.cfs are the release defaults.
  const legacy = {}; ['pct', 'cfs'].forEach((k) => { if (rel[k] !== undefined) legacy[k] = rel[k]; });
  PTYPES.forEach((t) => {
    cfg.defaults[t] = Object.assign({}, D.defaults[t], t === 'release' ? pick('release', legacy, 'release', w) : {}, pick(t, rd[t], 'defaults.' + t, w));
  });
  Object.keys(r.projects && typeof r.projects === 'object' ? r.projects : {}).forEach((code) => {
    if (!/^[A-Z]{3}$/.test(code)) { w.push('projects.' + code + ': not a project code'); return; }
    const o = {}, src = r.projects[code] || {};
    Object.keys(src).forEach((t) => { if (SPEC[t] && PTYPES.indexOf(t) >= 0) o[t] = pick(t, src[t], 'projects.' + code + '.' + t, w); else w.push('projects.' + code + '.' + t + ': unknown alert type'); });
    cfg.projects[code] = o;
  });
  const rr = r.rain && typeof r.rain === 'object' ? r.rain : {}, ff = r.flood && typeof r.flood === 'object' ? r.flood : {};
  const only = (o, keys) => { const x = {}; keys.forEach((k) => { if (o[k] !== undefined) x[k] = o[k]; }); return x; };
  cfg.rain = Object.assign({ on: D.rain.on, in24: D.rain.in24, in72: D.rain.in72 }, pick('rain', only(rr, ['on', 'in24', 'in72']), 'rain', w),
    { rearmFrac: num(rr.rearmFrac, 0.05, 1, D.rain.rearmFrac), basins: {}, overrides: {},
      // an active event re-alerts when its forecast rises by riseFrac AND riseIn; a 'forecast eased' note when it re-arms
      riseFrac: num(rr.riseFrac, 0.05, 10, D.rain.riseFrac), riseIn: num(rr.riseIn, 0.01, 20, D.rain.riseIn),
      downgrade: typeof rr.downgrade === 'boolean' ? rr.downgrade : (rr.downgrade !== undefined && w.push('rain.downgrade: not true/false'), D.rain.downgrade) });
  Object.keys(rr.basins && typeof rr.basins === 'object' ? rr.basins : D.rain.basins).forEach((b) => { const src = rr.basins && typeof rr.basins === 'object' ? rr.basins : D.rain.basins; const c = src[b]; if (Array.isArray(c) && c.every((x) => /^[A-Z]{3}$/.test(x))) cfg.rain.basins[b] = c; else w.push('rain.basins.' + b + ': not a list of project codes'); });
  Object.keys(rr.overrides && typeof rr.overrides === 'object' ? rr.overrides : {}).forEach((b) => { cfg.rain.overrides[b] = pick('rain', rr.overrides[b], 'rain.overrides.' + b, w); });
  cfg.flood = Object.assign({ on: D.flood.on, category: D.flood.category }, pick('flood', only(ff, ['on', 'category']), 'flood', w),
    { days: num(ff.days, 1, 10, D.flood.days), riseFt: num(ff.riseFt, 0.05, 20, D.flood.riseFt), overrides: {} });   // an active flood forecast re-alerts when the crest rises riseFt
  Object.keys(ff.overrides && typeof ff.overrides === 'object' ? ff.overrides : {}).forEach((id) => { cfg.flood.overrides[id] = pick('flood', ff.overrides[id], 'flood.overrides.' + id, w); });
  cfg.brief = require('./brief.js').normalizeBrief(r.brief, w);
  cfg.events = require('./alerts-events.js').normalizeEvents(r.events, w);
  cfg.mainstemFc = Object.assign({ on: false, days: 5 }, pick('mainstemFc', r.mainstemFc, 'mainstemFc', w));
  cfg._normalized = true;
  return { cfg, warnings: w };
}
// Effective settings. Pure.
function eff(cfg, type, code) {
  const e = Object.assign({}, cfg.defaults[type], cfg.projects[code] && cfg.projects[code][type]);
  if (type === 'netFlip') {
    const pc = cfg.projects[code], own = (pc && pc.netFlip) || {};
    // On by default, but a muted dam (its own settings leave every other type off) stays muted, and the re-regulating
    // pools (NO_FLIP: their net follows the parent's peaking) are skipped, unless set on there.
    if (e.on && own.on !== true && (NO_FLIP.indexOf(code) >= 0 || (pc && PTYPES.every((t) => AUTO.indexOf(t) >= 0 || !eff(cfg, t, code).on)))) e.on = false;
    // Never averaged over fewer hours than the release alert (24-h means at the peaking plants).
    if (own.meanHours == null) e.meanHours = Math.max(e.meanHours || 1, eff(cfg, 'release', code).meanHours || 1);
  }
  if (type === 'ramp') {
    // The ramp dams only (scripts/alerts-ramp.js DAMS); on by default there, but a muted dam stays muted.
    const pc = cfg.projects[code], own = (pc && pc.ramp) || {}, dams = require('./alerts-ramp.js').DAMS;
    if (dams.indexOf(code) < 0 || (e.on && own.on !== true && pc && PTYPES.every((t) => AUTO.indexOf(t) >= 0 || !eff(cfg, t, code).on))) e.on = false;
  }
  return e;
}
function effRain(cfg, basin) { return Object.assign({ on: cfg.rain.on, in24: cfg.rain.in24, in72: cfg.rain.in72 }, cfg.rain.overrides[basin]); }
function effFlood(cfg, id) { return Object.assign({ on: cfg.flood.on, category: cfg.flood.category }, cfg.flood.overrides[id]); }

// ---- Net flow --------------------------------------------------------------------------------------------------
// Hourly net = mean computed inflow over (h − 1 h, h] − release at h, for whole hours in [from, to]. Pure.
function netSeries(outS, inS, from, to) {
  const outs = hourly(outS, from, to), res = [];
  if (!inS || !inS.t) return res;
  let k = 0;
  outs.forEach((o) => {
    while (k < inS.t.length && inS.t[k] <= o.t - HOUR) k++;
    let sum = 0, m = 0;
    for (let j = k; j < inS.t.length && inS.t[j] <= o.t; j++) if (inS.v[j] != null && isFinite(inS.v[j])) { sum += inS.v[j]; m++; }
    if (m) res.push({ t: o.t, in: sum / m, out: o.v, net: sum / m - o.v });
  });
  return res;
}
// Rolling means of a net series over m consecutive hours (points with fewer than 80 % of the hours are left out). Pure.
function rolling(ns, m) {
  if (m <= 1) return ns;
  const out = [];
  for (let i = 0; i < ns.length; i++) {
    const win = ns.filter((x) => x.t > ns[i].t - m * HOUR && x.t <= ns[i].t);
    if (win.length < Math.ceil(0.8 * m)) continue;
    const avg = (k) => win.reduce((a, x) => a + x[k], 0) / win.length;
    out.push({ t: ns[i].t, in: avg('in'), out: avg('out'), net: avg('net') });
  }
  return out;
}
/*
 * diverge: the net's rate over the last `hours` (s0) vs the window before (s1), from rolling means ns (hourly, whole
 * hours). Returns null without the three points, else { hit, rearm, nets: [n(−2W), n(−W), n(0)], rates: [s1, s0] }. Pure.
 */
function divergeStep(ns, e) {
  const W = e.hours, last = ns[ns.length - 1];
  if (!last) return null;
  const at = (t) => ns.find((x) => x.t === t), b = at(last.t - W * HOUR), c = at(last.t - 2 * W * HOUR);
  if (!b || !c) return null;
  const s0 = (last.net - b.net) / W, s1 = (b.net - c.net) / W, same = s0 * s1 > 0, d = e.direction || 'both';
  const way = d === 'both' || (d === 'fill' ? s0 > 0 : s0 < 0);   // fill: inflow pulling away from outflow (net rising)
  return { hit: same && way && Math.abs(s0) >= e.cfsPerHour && Math.abs(s1) >= e.cfsPerHour / 4 && Math.abs(s0) >= e.ratio * Math.abs(s1),
    rearm: !same || Math.abs(s0) < Math.abs(s1) || Math.abs(s0) < e.cfsPerHour / 2, nets: [c.net, b.net, last.net], rates: [s1, s0], t: last.t };
}
/*
 * netFlip: the sign of the (rolling-mean) net changed. st = { sign, t, net, at } (the established sign, the time and
 * value of its last held reading, the last alert). The new sign counts once the last holdHours hourly means all have it
 * with |net| ≥ max(minCfs, pct × outflow); the first held sign (or one after a 48-h gap) is taken silently. A flip
 * within quietHours of the last alert is taken silently too. Returns { flip: { from, last } | null, state }. Pure.
 */
function netFlipStep(ns, st0, e, now) {
  const st = st0 || {}, hold = ns.slice(-e.holdHours), last = hold[hold.length - 1];
  if (!last || hold.length < e.holdHours) return { flip: null, state: st0 };
  const sign = last.net > 0 ? 1 : -1, thr = (x) => Math.max(e.minCfs, (e.pct || 0) * Math.abs(x.out));
  const held = hold.every((x, i) => (x.net > 0 ? 1 : -1) === sign && Math.abs(x.net) >= thr(x) && (i === 0 || x.t - hold[i - 1].t === HOUR));
  if (!held) return { flip: null, state: st0 };
  const next = { sign, t: last.t, net: Math.round(last.net), at: st.at };
  if (!st.sign || last.t - st.t > 48 * HOUR || st.sign === sign) return { flip: null, state: next };
  if (st.at && now - st.at < e.quietHours * HOUR) return { flip: null, state: next };
  next.at = now;
  return { flip: { from: st.net, last }, state: next };
}
// Pool trend, ft/hr, from the last readings over ~3 h (null when too few). Pure.
function poolRate(s, now) {
  if (!s || !s.t || s.t.length < 2) return null;
  let i = s.t.length - 1;
  while (i > 0 && s.t[i] > now) i--;
  let j = i; while (j > 0 && s.t[i] - s.t[j - 1] <= 3 * HOUR) j--;
  return s.t[i] - s.t[j] >= HOUR ? (s.v[i] - s.v[j]) / ((s.t[i] - s.t[j]) / HOUR) : null;
}
const signed = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + fmtNum(Math.abs(v));

// Area-weighted rain outlook for a basin from per-project summaries { next24, next72 }. Pure.
function basinRain(codes, rain, area) {
  let w = 0, a = 0, b = 0;
  codes.forEach((c) => {
    const r = rain && rain[c];
    if (!r || r.next24 == null) return;
    const k = area ? area(c) : 1;
    w += k; a += k * r.next24; b += k * r.next72;
  });
  return w ? { next24: a / w, next72: b / w } : null;
}

/*
 * The alerts due now. cfg: normalize(...).cfg. inputs: { release: { CODE: {t, v} }, inflow: { CODE: {t, v} } (USACE
 *   computed inflow), elev: { CODE: {t, v} } (forebay, for the pool trend), rain: { CODE: { next24, next72 } },
 *   flood: { stationId: { name, units, peak: { t, stage, category } | null } } }.
 * names: { CODE or stationId: { name, id } }. Returns { msgs: [{ key, title, message, click, tags, priority }], state }.
 * Pure (check.js): state is copied, never changed in place.
 */
function evaluate(inputs, state0, cfg0, now, names, area) {
  const cfg = cfg0 && cfg0._normalized ? cfg0 : normalize(cfg0).cfg;
  const state = JSON.parse(JSON.stringify(state0 || {})), msgs = [], site = cfg.site || '';
  const link = (k) => site + '#/overview' + (names[k] && names[k].id ? '/' + names[k].id : '');
  const nm = (k) => (names[k] && names[k].name) || k;

  Object.keys((inputs && inputs.release) || {}).sort().forEach((code) => {
    const key = 'release:' + code, st = state[key] || {}, e = eff(cfg, 'release', code);
    if (!e.on) return;
    const steps = releaseSteps(inputs.release[code], { pct: e.pct, cfs: e.cfs, meanHours: e.meanHours, lookbackHours: cfg.release.lookbackHours }, now, st.t);
    if (!steps.length) return;
    if (st.at && now - st.at < Math.max(cfg.release.quietHours, e.meanHours || 1) * HOUR) return;
    const first = steps[0], last = steps[steps.length - 1], up = last.to > first.from;
    msgs.push({ key, title: F.title(nm(code), 'release ' + (up ? 'up' : 'down')),
      message: F.body([(e.meanHours === 24 ? 'Daily mean ' : e.meanHours > 1 ? e.meanHours + '-h mean ' : 'Out ') + F.fmt(first.from) + ' → ' + F.fmt(last.to) + ' cfs', F.signed(last.to - first.from) + ' cfs'].concat(F.context(inputs, code, { noOut: true, noRain: true }), [F.time(last.t)])),
      click: link(code), tags: [up ? 'arrow_up' : 'arrow_down'], priority: 3 });
    state[key] = { t: last.t, at: now, from: Math.round(first.from), to: Math.round(last.to) };
  });

  // Sudden changes: inflow surges and impossible / missing readings (scripts/alerts-sudden.js).
  msgs.push(...require('./alerts-sudden.js').evaluate(inputs || {}, state, now, (t, c) => eff(cfg, t, c), nm, link, hhmm));

  // Ramp-limit exceedances, confirmed and sustained (scripts/alerts-ramp.js).
  const ramp = require('./alerts-ramp.js').evaluate(inputs || {}, state, now, (t, c) => eff(cfg, t, c), nm, link);
  msgs.push(...ramp.msgs); Object.assign(state, ramp.state);

  Object.keys((inputs && inputs.release) || {}).sort().forEach((code) => {
    const en = eff(cfg, 'net', code), ea = eff(cfg, 'netAccel', code);
    if ((!en.on && !ea.on) || !inputs.inflow || !inputs.inflow[code]) return;
    const Mn = en.on ? en.meanHours || 1 : 1, Ma = ea.on ? ea.meanHours || 1 : 1;
    const span = Math.max(en.on ? en.holdHours + Mn : 0, ea.on ? ea.hours + Ma : 0) + 1;
    const raw = netSeries(inputs.release[code], inputs.inflow[code], now - span * HOUR, now);
    if (!raw.length || now - raw[raw.length - 1].t > 2 * HOUR) return;
    const rate = poolRate(inputs.elev && inputs.elev[code], now);
    if (en.on) {
      const ns = rolling(raw, Mn), last = ns[ns.length - 1];
      if (!last) return;
      const key = 'net:' + code, st = state[key] || {}, hold = ns.slice(-en.holdHours), sign = last.net > 0 ? 1 : -1;
      const hit = hold.length === en.holdHours && hold.every((x, i) => Math.abs(x.net) >= en.cfs && (x.net > 0 ? 1 : -1) === sign && (i === 0 || x.t - hold[i - 1].t === HOUR));
      if (hit && (!st.active || st.sign !== sign)) {
        msgs.push({ key, title: F.title(nm(code), 'net ' + F.signed(last.net) + ' cfs'), message: F.body(['Net ' + F.signed(last.net) + ' cfs', 'In ' + F.fmt(last.in) + ' · out ' + F.fmt(last.out) + ' cfs', rate == null ? null : (rate < 0 ? 'Drafting ' : 'Filling ') + Math.abs(rate).toFixed(2) + ' ft/h', F.time(last.t)]),
          click: link(code), tags: [sign > 0 ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'], priority: 3 });
        state[key] = { active: true, sign, t: last.t, at: now, net: Math.round(last.net), in: Math.round(last.in), out: Math.round(last.out) };
      } else if (st.active && Math.abs(last.net) < en.cfs / 2) state[key] = Object.assign({}, st, { active: false });
    }
    if (ea.on) {
      const ns = rolling(raw, Ma), last = ns[ns.length - 1];
      const key = 'netAccel:' + code, st = state[key] || {}, past = last && ns.find((x) => x.t === last.t - ea.hours * HOUR);
      if (!past) return;
      const r = (last.net - past.net) / ea.hours, sign = r > 0 ? 1 : -1;
      if (Math.abs(r) >= ea.cfsPerHour && (!st.active || st.sign !== sign)) {
        const din = last.in - past.in, dout = last.out - past.out;
        const why = Math.abs(din) >= Math.abs(dout) ? (din < 0 ? 'inflow dropping' : 'inflow rising') : (dout > 0 ? 'release up' : 'release down');
        msgs.push({ key, title: F.title(nm(code), 'net ' + (sign < 0 ? 'falling' : 'rising') + ' fast'), message: F.body(['Net ' + F.signed(past.net) + ' → ' + F.signed(last.net) + ' cfs', 'In ' + ea.hours + ' h', why[0].toUpperCase() + why.slice(1), F.time(last.t)]),
          click: link(code), tags: ['zap'], priority: 3 });
        state[key] = { active: true, sign, t: last.t, at: now, from: Math.round(past.net), to: Math.round(last.net), hours: ea.hours, rate: Math.round(r) };
      } else if (st.active && (Math.abs(r) < ea.cfsPerHour / 2 || sign !== st.sign)) state[key] = Object.assign({}, st, { active: false });
    }
  });

  // diverge: inflow / outflow divergence accelerating.
  Object.keys((inputs && inputs.release) || {}).sort().forEach((code) => {
    const e = eff(cfg, 'diverge', code), M = e.meanHours || 1;
    if (!e.on || !inputs.inflow || !inputs.inflow[code]) return;
    const raw = netSeries(inputs.release[code], inputs.inflow[code], now - (2 * e.hours + M + 1) * HOUR, now);
    if (!raw.length || now - raw[raw.length - 1].t > 2 * HOUR) return;
    const key = 'diverge:' + code, st = state[key] || {}, r = divergeStep(rolling(raw, M), e);
    if (!r) return;
    if (r.hit && !st.active) {
      msgs.push({ key, title: F.title(nm(code), 'divergence accelerating'),
        message: F.body(['Net ' + r.nets.map(F.signed).join(' → ') + ' cfs', 'Rate ' + r.rates.map(F.signed).join(' → ') + ' cfs/h', 'In ' + F.fmt(raw[raw.length - 1].in) + ' · out ' + F.fmt(raw[raw.length - 1].out) + ' cfs']
          .concat(F.context(inputs, code, { noOut: true, noRain: true }), [F.time(r.t)])),
        click: link(code), tags: ['zap'], priority: 3 });
      state[key] = { active: true, t: r.t, at: now, nets: r.nets.map(Math.round), rates: r.rates.map(Math.round) };
    } else if (st.active && r.rearm) state[key] = Object.assign({}, st, { active: false });
  });

  // netFlip: a filling reservoir starts drafting, or the reverse.
  Object.keys((inputs && inputs.release) || {}).sort().forEach((code) => {
    const e = eff(cfg, 'netFlip', code), M = e.meanHours || 1;
    if (!e.on || !inputs.inflow || !inputs.inflow[code]) return;
    const raw = netSeries(inputs.release[code], inputs.inflow[code], now - (e.holdHours + M + 1) * HOUR, now);
    if (!raw.length || now - raw[raw.length - 1].t > 2 * HOUR) return;
    const key = 'netFlip:' + code, r = netFlipStep(rolling(raw, M), state[key], e, now);
    if (r.state) state[key] = r.state;
    if (!r.flip) return;
    const x = r.flip.last, fill = x.net > 0, lead = M === 24 ? 'Daily mean out ' : M > 1 ? M + '-h mean out ' : 'Out ';
    msgs.push({ key, title: F.title(nm(code), 'now ' + (fill ? 'filling' : 'drafting')),
      message: F.body([lead + F.fmt(x.out) + (fill ? ' < in ' : ' > in ') + F.fmt(x.in) + ' cfs', 'Net ' + F.signed(x.net) + ' cfs · was ' + (fill ? 'drafting ' : 'filling ') + F.signed(r.flip.from)]
        .concat(F.context(inputs, code, { noOut: true, noRain: true }), [F.time(x.t)])),
      click: link(code), tags: [fill ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'], priority: 3 });
  });

  const rc = cfg.rain;
  Object.keys(rc.basins).forEach((basin) => {
    const key = 'rain:' + basin, st = state[key] || {}, r = basinRain(rc.basins[basin], inputs && inputs.rain, area), er = effRain(cfg, basin);
    if (!r || !er.on) return;
    const hit = r.next24 >= er.in24 || r.next72 >= er.in72;
    // change vs the forecast issued 24 h ago (js/fcstvintage.js), when the archive has it
    const ch = inputs.rainChange && inputs.rainChange[basin], dd = ch && ch.h72 && ch.h72.dDay != null && Math.abs(ch.h72.dDay) >= 0.1 ? F.sft(ch.h72.dDay) + ' in vs yesterday' : null;
    const rose = (x, was) => was != null && x - was >= rc.riseIn && x >= was * (1 + rc.riseFrac);
    if (hit && !st.active) {
      msgs.push({ key, title: F.title(basin, 'heavy rain ahead'), message: F.body(['Next 24h ' + r.next24.toFixed(1) + ' in', 'Next 72h ' + r.next72.toFixed(1) + ' in', dd, F.time(now)]),
        click: link(rc.basins[basin][0]), tags: ['cloud_with_rain'], priority: 3 });
      state[key] = { active: true, at: now, next24: +r.next24.toFixed(2), next72: +r.next72.toFixed(2) };
    } else if (st.active && (rose(r.next72, st.next72) || rose(r.next24, st.next24))) {
      const by72 = rose(r.next72, st.next72);
      msgs.push({ key, title: F.title(basin, 'rain forecast up'), message: F.body([by72 ? 'Next 72h ' + st.next72.toFixed(1) + ' → ' + r.next72.toFixed(1) + ' in' : 'Next 24h ' + st.next24.toFixed(1) + ' → ' + r.next24.toFixed(1) + ' in', 'Since last alert', dd, F.time(now)]),
        click: link(rc.basins[basin][0]), tags: ['cloud_with_rain'], priority: 3 });
      state[key] = { active: true, at: st.at, upAt: now, next24: +r.next24.toFixed(2), next72: +r.next72.toFixed(2) };
    } else if (st.active && r.next24 < er.in24 * rc.rearmFrac && r.next72 < er.in72 * rc.rearmFrac) {
      if (rc.downgrade && st.next72 != null) msgs.push({ key, title: F.title(basin, 'rain forecast eased'), message: F.body(['Next 72h ' + st.next72.toFixed(1) + ' → ' + r.next72.toFixed(1) + ' in', F.time(now)]),
        click: link(rc.basins[basin][0]), tags: ['white_sun_rain_cloud'], priority: 2 });
      state[key] = { active: false, at: st.at };
    }
  });

  Object.keys((inputs && inputs.flood) || {}).sort().forEach((id) => {
    const ef = effFlood(cfg, id), min = RANK[ef.category] || 1;
    if (!ef.on) return;
    const key = 'flood:' + id, st = state[key] || {}, g = inputs.flood[id], p = g && g.peak;
    const rank = p && p.category ? RANK[p.category] || 0 : 0;
    // the previous NWS issuance's crest (js/fcstvintage.js), when the archive has it
    const pv = inputs.crestPrev && inputs.crestPrev[id], was = pv && pv.prevStage != null && Math.abs(pv.stage - pv.prevStage) >= 0.1 ? 'Prior forecast ' + pv.prevStage.toFixed(1) + ' ' + (g.units || 'ft') : null;
    const site = (g.name || nm(id)).replace(/^Willamette (River )?at /, '').replace(/ near .*$/, '');
    if (rank >= min && rank > (RANK[st.cat] || 0)) {
      msgs.push({ key, title: F.title(site, CAT_LABEL[p.category].toLowerCase() + ' forecast'), message: F.body(['Crest ' + p.stage.toFixed(1) + ' ' + (g.units || 'ft'), F.dayTime(p.t), was, F.time(now)]),
        click: link(id), tags: ['warning'], priority: rank >= 2 ? 4 : 3 });
      state[key] = { cat: p.category, at: now, stage: p.stage };
    } else if (st.cat && rank >= min && st.stage != null && p.stage - st.stage >= cfg.flood.riseFt) {
      msgs.push({ key, title: F.title(site, 'flood crest up'), message: F.body(['Crest ' + st.stage.toFixed(1) + ' → ' + p.stage.toFixed(1) + ' ' + (g.units || 'ft'), F.dayTime(p.t), CAT_LABEL[p.category], F.time(now)]),
        click: link(id), tags: ['warning'], priority: rank >= 2 ? 4 : 3 });
      state[key] = Object.assign({}, st, { cat: rank > (RANK[st.cat] || 0) ? p.category : st.cat, stage: p.stage, upAt: now });
    } else if (st.cat && rank < min) {
      state[key] = { cat: null, at: st.at };
    }
  });

  return { msgs: msgs.slice(0, cfg.maxPerRun || 8), state };
}

// Names and ids for projects and gauges (from js/data.js).
function namesFrom(H) {
  const n = {};
  H.projects.forEach((p) => { n[p.code] = { name: p.name, id: p.id }; });
  H.stations.forEach((s) => { n[s.id] = { name: s.name, id: s.id }; });
  return n;
}

// Live inputs. Never rejects; failures are listed in errors.
async function gather(H, cfg, now) {
  const W = require('../js/weather.js'), N = require('../js/nwps.js');
  const inputs = { release: {}, rain: {}, flood: {} }, errors = [];
  // One request at a time (13 at once are refused now and then), one more try after a pause.
  const one = async (what, code, spec, hours) => {
    for (let k = 0; k < 2; k++) {
      try { const s = await H.fetchCwms(spec, now - hours * HOUR, now); inputs[what][code] = { t: s.t, v: s.v }; return; }
      catch (e) { if (k || H.http.status().down) { errors.push(what + ' ' + code + ': ' + e.message); return; } await new Promise((r) => setTimeout(r, 3000)); }   // CWMS breaker open: no second try
    }
  };
  inputs.inflow = {}; inputs.elev = {}; inputs.upstream = {};
  const S = require('./alerts-sudden.js');
  for (const p of H.projects) {
    const en = eff(cfg, 'net', p.code), ea = eff(cfg, 'netAccel', p.code), ef = eff(cfg, 'netFlip', p.code), ed = eff(cfg, 'diverge', p.code), er = eff(cfg, 'release', p.code), sudden = eff(cfg, 'surge', p.code).on || eff(cfg, 'gage', p.code).on,
      span = Math.max(cfg.release.lookbackHours + 2 * (er.meanHours || 1), en.on ? en.holdHours + (en.meanHours || 1) : 0, ea.on ? ea.hours + (ea.meanHours || 1) : 0, ef.on ? ef.holdHours + (ef.meanHours || 1) : 0, ed.on ? 2 * ed.hours + (ed.meanHours || 1) : 0, sudden ? 27 : 0, eff(cfg, 'ramp', p.code).on ? require('./alerts-ramp.js').SPAN_H : 0) + 3;
    await one('release', p.code, p.series.out, span);
    if (en.on || ea.on || ef.on || ed.on || sudden) { await one('inflow', p.code, p.series.inflow, span); await one('elev', p.code, p.series.elev, 7); }   // elev: the pool line in messages, glance ft/hr (6 h)
  }
  // data/glance.json shows every dam: inflow and pool also where no alert needs them (muted dams).
  for (const p of H.projects) {
    if (!inputs.inflow[p.code]) await one('inflow', p.code, p.series.inflow, 30);   // 30 h: the last value and its time even when USACE's computation stalls
    if (!inputs.elev[p.code]) await one('elev', p.code, p.series.elev, 7);
  }
  // Ramp alert: the USGS gages below the dams and the rule curves (scripts/alerts-ramp.js).
  { const g = await require('./alerts-ramp.js').gather(H, cfg, eff); Object.assign(inputs, g.inputs); errors.push(...g.errors); }
  // The feeding dam's release, for the local inflow below it (scripts/alerts-sudden.js UPSTREAM).
  Object.keys(S.UPSTREAM).forEach((c) => { if (inputs.release[S.UPSTREAM[c]]) inputs.upstream[c] = inputs.release[S.UPSTREAM[c]]; });
  try {
    const w = await W.load({ force: true });
    if (w.error) errors.push('rain: ' + w.error);
    Object.keys(w.basins || {}).forEach((c) => { const r = W.summarize(w.basins[c], now); if (r) inputs.rain[c] = { next24: r.next24, next72: r.next72 }; });
    // basin rain over the last 12 h (a surge with none is sent as a suspect gage)
    inputs.rainPast = {};
    Object.keys(w.basins || {}).forEach((c) => { const b = w.basins[c]; let a = 0, n = 0; (b.t || []).forEach((x, i) => { if (x > now - 12 * HOUR && x <= now && b.p[i] != null) { a += b.p[i]; n++; } }); if (n >= 6) inputs.rainPast[c] = a; });
    // hourly series from now on, for the forecast archive and the change vs earlier issuances (js/fcstvintage.js)
    inputs.rainSeries = {};
    Object.keys(w.basins || {}).forEach((c) => { const b = w.basins[c], t = [], p = []; (b.t || []).forEach((x, i) => { if (x > now - HOUR) { t.push(x); p.push(b.p[i]); } }); inputs.rainSeries[c] = { t, p }; });
  } catch (e) { errors.push('rain: ' + e.message); }
  try {
    const all = await N.loadAll({ force: true });
    Object.keys(all).forEach((id) => {
      const x = all[id];
      if (x.error) errors.push('flood ' + id + ': ' + x.error);
      if (!x.gauge) return;
      inputs.flood[id] = { name: x.gauge.name || id, units: x.gauge.stageUnits, peak: N.forecastPeak(x.gauge, now, cfg.flood.days), issued: x.gauge.forecast ? x.gauge.forecast.issued : null, thresholds: x.gauge.thresholds };
    });
  } catch (e) { errors.push('flood: ' + e.message); }
  // Pools USACE did not deliver (feed down or late): the USGS lake gage at the dam (62614, the CWMS datum; no gage at BLU).
  const lake = H.projects.filter((p) => H.LAKE_GAGE[p.code] && !(inputs.elev[p.code] && inputs.elev[p.code].t && inputs.elev[p.code].t.length));
  if (lake.length) {
    try {
      const u = H.parseUsgs(await H.usgsFetch({ sites: lake.map((p) => H.LAKE_GAGE[p.code]), codes: ['62614'], period: 'PT8H' }, 45000));
      inputs.elevSrc = {};
      lake.forEach((p) => { const s = u[H.LAKE_GAGE[p.code]] && u[H.LAKE_GAGE[p.code]].lake; if (s && s.t.length) { inputs.elev[p.code] = { t: s.t, v: s.v }; inputs.elevSrc[p.code] = 'usgs'; } });
    } catch (e) { errors.push('lake gages: ' + e.message); }
  }
  return { inputs, errors };
}

/*
 * USACE feed status for the phone: one note when CWMS stops answering, one when it is back. st0 = state['feed:cwms'].
 *   since = the newest USACE reading we had when it went down, kept until 'back' (never moves forward).
 *   'back' only after BACK_RUNS healthy runs in a row (CWMS flapped on 2026-12-29: one good run at 15:45 UTC between
 *   hangs); a failure again within RESUME_H of a 'back' resumes that outage (same since, no new note).
 * Returns { msg | null, state }. Pure (check.js).
 */
const BACK_RUNS = 2, RESUME_H = 6;
function cwmsFeed(st0, down, now, since, site) {
  const st = st0 || {};
  if (down) {
    if (st.down) return { msg: null, state: st.ok ? Object.assign({}, st, { ok: 0 }) : st };
    if (st.wasSince && st.at && now - st.at < RESUME_H * HOUR) return { msg: null, state: { down: true, since: st.wasSince, at: now } };
    const s = since || now;
    return { msg: { key: 'feed:cwms', title: 'USACE data · feed down', message: F.body(['USACE data feed down since ' + F.time(s), 'River gauges (USGS) still live', 'Dam alerts paused until it returns', F.time(now)]), click: site || '', tags: ['warning'], priority: 3 },
      state: { down: true, since: s, at: now } };
  }
  if (st.down) {
    const ok = (st.ok || 0) + 1;
    if (ok < BACK_RUNS) return { msg: null, state: Object.assign({}, st, { ok: ok }) };
    return { msg: { key: 'feed:cwms', title: 'USACE data · back', message: F.body(['USACE data back', 'Down ' + F.dur(now - (st.since || st.at || now)), F.time(now)]), click: site || '', tags: ['white_check_mark'], priority: 2 },
      state: { down: false, at: now, wasSince: st.since || null } };
  }
  return { msg: null, state: st0 ? st : undefined };
}

// The gauges of data/glance.json (USGS flow + stage, last 6 h) in one request; null when it fails.
async function gatherGauges(H) {
  const G = require('./glance.js'), sites = Array.from(new Set(H.stations.map((s) => s.site).concat(G.EXTRA.map((x) => x[0]))));
  try { return H.parseUsgs(await H.usgsFetch({ sites, codes: ['00060', '00065'], period: 'PT6H' }, 45000)); } catch (e) { return { error: e.message }; }
}

async function post(m, topic) {
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
  const r = await fetch(server + '/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ topic, title: m.title, message: m.message, click: m.click, tags: m.tags, priority: m.priority }) });
  if (!r.ok) throw new Error('ntfy HTTP ' + r.status);
}

async function main() {
  const argv = process.argv.slice(2), opt = (k) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : null);
  const fixture = opt('--fixture'), nowArg = opt('--now'), topic = process.env.NTFY_TOPIC || '';
  const dry = argv.includes('--dry-run') || !!fixture || !topic;
  const now = nowArg ? Date.parse(nowArg) : Date.now();
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch (e) { console.log('warning: config.json unreadable (' + e.message + '): defaults used'); }
  const norm = normalize(raw), cfg = norm.cfg;
  norm.warnings.forEach((x) => console.log('warning: config ' + x));
  if (!Object.keys(cfg.rain.basins).length) console.log('warning: config has no rain basins: no rain alerts');
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
  const H = require('../js/data.js'), W = require('../js/weather.js');
  let inputs, errors = [];
  if (fixture) inputs = JSON.parse(fs.readFileSync(fixture, 'utf8')).inputs;
  else ({ inputs, errors } = await gather(H, cfg, now));
  errors.forEach((e) => console.log('warning: ' + e));
  const cnt = (o) => Object.keys(o || {}).length;
  console.log('inputs: release ' + cnt(inputs.release) + ' projects, inflow ' + cnt(inputs.inflow) + ', rain ' + cnt(inputs.rain) + ' projects, flood ' + cnt(inputs.flood) + ' gauges');
  // Forecast vintages: compare with earlier issuances, then store this one (data/forecast-archive/).
  const FV = require('../js/fcstvintage.js'), ARC = path.join(ROOT, 'data', 'forecast-archive'), rd = (f) => { try { return JSON.parse(fs.readFileSync(path.join(ARC, f), 'utf8')); } catch (e) { return null; } };
  let rainArc = rd('rain.json'), crestArc = rd('crests.json');
  if (inputs.rainSeries) {
    inputs.rainChange = {};
    Object.keys(cfg.rain.basins).forEach((b) => { const codes = cfg.rain.basins[b]; inputs.rainChange[b] = { h24: FV.rainChange(rainArc, inputs.rainSeries, codes, now, 24, W.localArea), h72: FV.rainChange(rainArc, inputs.rainSeries, codes, now, 72, W.localArea) }; });
  }
  inputs.crestPrev = {};
  let crestNew = false, rainNew = false;
  Object.keys(inputs.flood || {}).forEach((id) => { const g = inputs.flood[id]; if (g.peak && g.issued) { const a = FV.addCrest(crestArc, id, g.issued, g.peak); crestArc = a.arc; crestNew = crestNew || a.added; } const c = FV.crestChange(crestArc, id); if (c) inputs.crestPrev[id] = c; });
  if (inputs.rainSeries) { const n0 = rainArc && rainArc.issues ? rainArc.issues.length : 0, a = FV.addRain(rainArc, now, inputs.rainSeries); rainArc = a.arc; rainNew = a.added || rainArc.issues.length !== n0; }
  if (!fixture && !argv.includes('--dry-run')) {
    fs.mkdirSync(ARC, { recursive: true });
    const put = (f, o) => { const out = JSON.stringify(Object.assign({ src: f === 'rain.json' ? 'Open-Meteo basin rain (js/weather.js), one issuance per 6-h model cycle, hourly next 168 h per project basin, ~2 days kept' : 'NWS / NWRFC forecast crest (js/nwps.js) per issuance and gauge, last 8 kept', updated: new Date(now).toISOString() }, o)) + '\n'; fs.writeFileSync(path.join(ARC, f), out); };
    // written only when an issuance was added or dropped (the workflow commits what changed)
    if (rainArc && rainNew) put('rain.json', { issues: rainArc.issues });
    if (crestArc && crestNew) put('crests.json', { gauges: crestArc.gauges });
  }
  const r = evaluate(inputs, state, cfg, now, namesFrom(H), W.localArea);
  // USACE CWMS not answering (breaker open, or no release at all): one 'feed down' note, the per-dam gap alerts held
  // (their state kept, so no false 'data back'); one note when it returns.
  const cwDown = !fixture && (H.http.status().down || cnt(inputs.release) === 0);
  const prevG = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'glance.json'), 'utf8')); } catch (e) { return null; } })();
  // newest USACE reading in the last snapshot: release times only (pools may come from the USGS lake gages)
  const lastUsace = prevG && prevG.dams ? Math.max.apply(null, prevG.dams.map((d) => Date.parse(d.outflowT || '') || 0)) || null : null;
  const fd = cwmsFeed(state['feed:cwms'], cwDown, now, (state['feed:cwms'] && state['feed:cwms'].since) || lastUsace, cfg.site);
  if (fd.state) r.state['feed:cwms'] = fd.state;
  // Ramp alerts held too (their state kept as it was, so the event is judged again once USACE is back).
  if (cwDown) { r.msgs = r.msgs.filter((m) => !/^ramp:/.test(m.key)); Object.keys(r.state).forEach((k) => { if (/^ramp:/.test(k)) { if (state[k]) r.state[k] = state[k]; else delete r.state[k]; } }); }
  if (cwDown) { r.msgs = r.msgs.filter((m) => m.key !== 'gap' && m.key !== 'gapback'); if (state.gap) r.state.gap = state.gap; else delete r.state.gap; if (state.gapback) r.state.gapback = state.gapback; }
  if (fd.msg) r.msgs.unshift(fd.msg);
  if (cwDown) console.log('USACE CWMS not responding (since ' + new Date((r.state['feed:cwms'] || {}).since || now).toISOString() + ')');
  // Forecast alerts (off by default): pool forecast passing its target, NWS mainstem flow below the minimum.
  const AF = require('./alerts-forecast.js');
  if (!fixture && (cfg.mainstemFc.on || H.projects.some((p) => eff(cfg, 'poolfc', p.code).on))) {
    const g = await AF.gather(H, cfg, now, eff); g.errors.forEach((e) => console.log('warning: ' + e));
    const f = AF.evaluate(g.inputs, r.state, cfg, now, namesFrom(H), eff);
    console.log('forecast: pool forecast for ' + (Object.keys(g.inputs.poolfc).join(', ') || 'none') + (cfg.mainstemFc.on ? '; mainstem ' + Object.keys(g.inputs.mainstem).join(', ') : '') + ' → ' + f.msgs.length + ' alert(s)');
    r.msgs.push(...f.msgs); Object.assign(r.state, f.state);
  }
  // The site's event feed (js/events.js: NWS warnings, fires, outages, BPA trips, rain milestones, wind, river forecasts)
  // to the phone: level 'alert' (and 'watch' when enabled), deduplicated by event id (scripts/alerts-events.js).
  if (!fixture && cfg.events.on) {
    const AE = require('./alerts-events.js'), ev = await AE.run(cfg, r.state, now, cfg.site);
    ev.errors.forEach((e) => console.log('warning: events ' + e));
    const lv = (l) => ev.events.filter((e) => e.level === l).length;
    console.log('events: ' + (ev.seeded ? 'first snapshot (seeded, nothing sent)' : ev.events.length + ' new (' + lv('alert') + ' alert, ' + lv('watch') + ' watch) → ' + ev.msgs.length + ' to send' + (ev.muted && ev.muted.length ? ', ' + ev.muted.length + ' skipped (muted project)' : '')));
    r.msgs.push(...ev.msgs); Object.assign(r.state, ev.sentKeys);
  }
  // Morning brief: once a day, on the first run at or after brief.hour (Pacific). After the forecast alerts, so its
  // alerts line includes what this run found.
  const B = require('./brief.js');
  if (fixture ? argv.includes('--brief') : B.due(cfg.brief, state, now)) {
    let bd = fixture ? JSON.parse(fs.readFileSync(fixture, 'utf8')).brief : null;
    if (!bd) { const g = await B.gather(H, cfg, now, r.state, inputs); g.errors.forEach((e) => console.log('warning: ' + e)); bd = g.d; }
    if (inputs.rainChange && !bd.rainChange) bd.rainChange = inputs.rainChange;
    if (inputs.crestPrev && !bd.crestPrev) bd.crestPrev = inputs.crestPrev;
    const m = B.build(bd, cfg, now, namesFrom(H), { eff, localArea: W.localArea });
    r.msgs.push(m); r.state.brief = { day: B.pacDay(now), at: now };
    // The brief as a file for the MCP tool get_morning_brief (data/brief/latest.json + a 30-day daily archive).
    if (!dry) { try { B.save(path.join(ROOT, 'data', 'brief'), B.record(m, now), now, 30); } catch (e) { console.log('warning: brief file: ' + e.message); } }
  }
  // State of alert types now off (net / netAccel since 2026-12-11) is dropped, so a later switch-on starts fresh.
  Object.keys(r.state).forEach((k) => { const m = /^(net|netAccel|diverge|netFlip|surge|gage|ramp):([A-Z]{3})$/.exec(k); if ((m && !eff(cfg, m[1], m[2]).on) || k === 'seed:net') delete r.state[k]; });
  console.log((dry ? '[dry run] ' : '') + r.msgs.length + ' alert(s) at ' + new Date(now).toISOString());
  const sent = Object.assign({}, state);
  for (const m of r.msgs) {
    console.log('  ' + m.title + ' | ' + m.message.replace(/\n/g, ' ⏎ ') + ' | ' + m.click);
    if (dry) continue;
    try { await post(m, topic); sent[m.key] = r.state[m.key]; } catch (e) { console.log('warning: not sent (' + e.message + '): ' + m.key); }
  }
  // data/glance.json: the phone widget's live snapshot (scripts/glance.js); written only when its content changed.
  if (!fixture) {
    try {
      const G = require('./glance.js'), GF = path.join(ROOT, 'data', 'glance.json'), usgs = await gatherGauges(H);
      if (usgs.error) console.log('warning: glance gauges: ' + usgs.error);
      const rd = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } };
      const prev = rd(GF), sch = rd(path.join(ROOT, 'data', 'schedule', 'latest.json')), sched = sch && sch.schedule, targets = {}, thresholds = {}, muted = {};
      ((sched && sched.projects) || []).forEach((p) => { if (p.target != null) targets[p.code] = p.target; });
      H.stations.forEach((st) => { const f = inputs.flood && inputs.flood[st.id]; if (f && f.thresholds) thresholds[st.site] = f.thresholds; });
      H.projects.forEach((p) => { muted[p.code] = PTYPES.every((t) => !eff(cfg, t, p.code).on); });
      const ratings = {}; H.projects.forEach((p) => { try { ratings[p.code] = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'ref', require('../js/ref.js').ratingFile(p.code + '.Elev-Forebay;Stor.Standard.CENWP')), 'utf8')).data; } catch (e) { /* no storage rating: no estimate */ } });
      const g = G.build({ ratings, now, projects: H.projects, stations: H.stations, inputs, usgs: usgs.error ? {} : usgs, thresholds, flowrange: rd(path.join(ROOT, 'data', 'geo', 'flowrange.json')),
        nws: await require('../js/hazards.js').load().then((h) => h.alerts || [], () => []),   // cached from the events bridge's load this run
        targets, muted, basins: cfg.rain.basins, basinRain: (codes) => basinRain(codes, inputs.rain, W.localArea), state: r.state, sent: r.msgs, prev, sched, wetdry: rd(path.join(ROOT, 'data', 'wetdry', 'latest.json')) });
      const fst = r.state['feed:cwms'] || {};
      g.feeds = { usace: { ok: !fst.down, since: fst.down && fst.since ? new Date(fst.since).toISOString() : null, pools: inputs.elevSrc && Object.keys(inputs.elevSrc).length ? 'usgs lake gages' : 'usace' } };
      const out = JSON.stringify(g);
      console.log('glance: ' + (out.length / 1024).toFixed(1) + ' KB, newest ' + g.newest + (G.same(g, prev) ? ' (unchanged)' : ''));
      if (!dry && !G.same(g, prev)) fs.writeFileSync(GF, out + '\n');
      if (process.env.GLANCE_PRINT) console.log(out);
    } catch (e) { console.log('warning: glance: ' + e.message); }
  }
  if (dry) return;
  // Keep re-arm changes, and the state of alerts actually delivered (a failed post is retried next run).
  Object.keys(r.state).forEach((k) => { if (!r.msgs.some((m) => m.key === k)) sent[k] = r.state[k]; });
  Object.keys(sent).forEach((k) => { if (!(k in r.state)) delete sent[k]; });   // keys dropped above
  require('./alerts-events.js').prune(sent, now);   // sent-event ids older than 4 days
  const sorted = {}; Object.keys(sent).sort().forEach((k) => { sorted[k] = sent[k]; });
  const out = JSON.stringify(sorted, null, 1) + '\n';
  if (out !== JSON.stringify(state, null, 1) + '\n') fs.writeFileSync(STATE, out);
}

if (require.main === module) main().catch((e) => { console.log('alerts failed: ' + e.message); process.exitCode = 1; });
module.exports = { cwmsFeed, PTYPES, hourly, grid, meanBack, rolling, releaseSteps, basinRain, evaluate, namesFrom, gather, RANK, normalize, eff, effRain, effFlood, netSeries, netFlipStep, divergeStep, poolRate, DEFAULTS, SPEC };
