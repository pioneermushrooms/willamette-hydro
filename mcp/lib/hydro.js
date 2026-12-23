'use strict';
/*
 * Shared helpers for the MCP tools: the repo's own modules (js/*.js, Node-requirable) wired together, plus the
 * published data read through lib/source.js. Nothing here re-implements the site's maths: storage, drawdown,
 * governing targets, rule curves and routing all come from js/.
 */
const H = require('../../js/data.js');
// layers.targetFor reads H.levels at call time; set it only if the host has not (check.js shares this H).
H.levels = H.levels || require('../../js/cwms-levels.js');
const LAYERS = require('../../js/layers.js');
const REF = require('../../js/ref.js');
const R = require('../../js/ratings.js');
const D = require('../../js/drawdown.js');
const SC = require('../../js/schedule-core.js');
const ROUTING = require('../../js/routing.js');

const HOUR = 3600e3;
const DAY = 864e5;
const PROVISIONAL = 'Provisional data and planning-aid calculations from public sources via Willamette Hydro; not official, not affiliated with USACE, USGS or NOAA. Not for safety, flood or operating decisions.';
const SITE = 'https://pioneermushrooms.github.io/willamette-hydro/';
// Same thresholds the site uses: pool / release stale after 3 h, the CBT inflow (6-hour averages) after 8 h.
const STALE_H = { pool: 3, outflow: 3, inflow: 8 };

const fmtPTx = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
function fmtPT(t) { return t == null || !isFinite(t) ? null : fmtPTx.format(new Date(t)); }
function ms(x) { if (x == null) return null; if (typeof x === 'number') return x; const t = Date.parse(x); return isFinite(t) ? t : null; }
function iso(t) { return t == null || !isFinite(t) ? null : new Date(t).toISOString(); }
function round(v, d) { if (v == null || !isFinite(v)) return null; const f = Math.pow(10, d || 0); return Math.round(v * f) / f; }
function ageH(t, now) { t = ms(t); return t == null ? null : round((now - t) / HOUR, 1); }
// { t (ISO), pt (Pacific), ageHours, stale }
function stamp(t, now, staleAfterH) {
  t = ms(t);
  if (t == null) return { t: null, pt: null, ageHours: null, stale: true };
  const a = (now - t) / HOUR;
  return { t: iso(t), pt: fmtPT(t), ageHours: round(a, 1), stale: staleAfterH != null ? a > staleAfterH : undefined };
}

// Midnight Pacific at the start of a calendar date (y, m 1–12, d) -> ms.
function ptMidnight(y, m, d) {
  let t = Date.UTC(y, m - 1, d, 8);   // PST guess
  for (let i = 0; i < 3; i++) {
    const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      .formatToParts(new Date(t)).forEach((x) => { p[x.type] = +x.value; });
    const off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Date.UTC(y, m - 1, d, 0, 0);
    if (!off) break;
    t -= off;
  }
  return t;
}
function ptToday(now) {
  const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date(now)).forEach((x) => { p[x.type] = +x.value; });
  return p;
}
/*
 * A deadline: an ISO date-time (with offset or Z), a bare date YYYY-MM-DD (= the END of that day, 24:00 Pacific),
 * "today" / "tomorrow" (end of that day), or a number of hours from now. -> { t, label } or throws.
 */
function parseWhen(when, hours, now) {
  if (hours != null && hours !== '') {
    const h = +hours;
    if (!isFinite(h) || h <= 0) throw new Error('hours must be a positive number.');
    return { t: now + h * HOUR, label: h + ' h from now' };
  }
  if (when == null || when === '') throw new Error('Give a deadline: by (ISO date-time, YYYY-MM-DD, today, tomorrow) or hours.');
  const s = String(when).trim().toLowerCase();
  if (s === 'today' || s === 'tomorrow') {
    const p = ptToday(now), t = ptMidnight(p.year, p.month, p.day) + (s === 'today' ? 1 : 2) * DAY;
    return { t: t, label: 'end of ' + s + ' (24:00 Pacific)' };
  }
  const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (md) { const t = ptMidnight(+md[1], +md[2], +md[3]) + DAY; return { t: t, label: 'end of ' + when + ' (24:00 Pacific)' }; }
  const t = Date.parse(when);
  if (!isFinite(t)) throw new Error('Could not read the deadline "' + when + '". Use ISO (2026-12-24T16:00-08:00), YYYY-MM-DD, today, tomorrow or hours.');
  return { t: t, label: fmtPT(t) };
}

// ---- Projects and gauges ---------------------------------------------------------

const ALIASES = { 'detroit lake': 'DET', 'foster lake': 'FOS', 'green peter lake': 'GPR', 'big cliff': 'BCL', 'fern ridge lake': 'FRN', 'lookout': 'LOP', 'hills creek lake': 'HCR', 'cougar lake': 'CGR', 'dexter lake': 'DEX', 'cottage grove lake': 'COT', 'dorena lake': 'DOR', 'fall creek lake': 'FAL', 'blue river lake': 'BLU' };
function norm(s) { return String(s || '').toLowerCase().replace(/\b(dam|reservoir|res\.?)\b/g, '').replace(/\s+/g, ' ').trim(); }
function project(q) {
  if (q == null || q === '') throw new Error('Give a project (code such as DET, or a name such as Detroit).');
  const s = norm(q), up = String(q).trim().toUpperCase();
  let p = H.projects.find((x) => x.code === up);
  if (!p && ALIASES[s]) p = H.projects.find((x) => x.code === ALIASES[s]);
  if (!p) p = H.projects.find((x) => norm(x.name) === s) || H.projects.find((x) => norm(x.name).indexOf(s) === 0) || H.projects.find((x) => s.indexOf(norm(x.name)) >= 0);
  if (!p) throw new Error('Unknown project "' + q + '". Projects: ' + H.projects.map((x) => x.code + ' ' + x.name).join(', ') + '.');
  return p;
}
const NO_STORAGE = { DEX: true, BCL: true };   // re-regulating pools, run in a power-pool band

// ---- Context: one per server (or per test) ---------------------------------------------

function createContext(source, opts) {
  opts = opts || {};
  const clock = opts.now ? (typeof opts.now === 'function' ? opts.now : () => opts.now) : () => Date.now();
  const used = [];
  function note(v, label) { if (v) used.push({ what: label, from: v.from, url: v.url, note: v.note }); return v; }

  async function glance() { return note(await source.get('data/glance.json'), 'Willamette Hydro live snapshot (data/glance.json, from USACE CWMS + USGS, every ~15 min)'); }
  async function schedule() { return note(await source.tryGet('data/schedule/latest.json'), 'Issued schedule (data/schedule/latest.json, planning aid)'); }

  const ratingMemo = {};
  async function rating(code) {
    if (ratingMemo[code]) return ratingMemo[code];
    const def = R.cwmsDefs('storage', code)[0];
    if (!def) throw new Error('No elevation–storage rating for ' + code + '.');
    const v = note(await source.get('data/ref/' + REF.ratingFile(def.id)), 'USACE CWMS elevation–storage rating ' + def.id);
    if (!v.data || !v.data.data || v.data.data.kind !== '1d') throw new Error('Elevation–storage rating for ' + code + ' is not a 1-D table.');
    return (ratingMemo[code] = { rt: D.makeRating(v.data.data.xs, v.data.data.ys), id: def.id, fetchedAt: v.data.fetchedAt });
  }
  async function ruleSeries(code, a, b) {
    const v = await source.tryGet('data/ref/' + REF.ruleFile(code));
    if (!v || !v.data || !v.data.data) return null;
    note(v, 'USACE rule curve ' + (v.data.id || code));
    return REF.ruleWindow(v.data.data, a, b);
  }
  async function levels(code) {
    const v = await source.tryGet('data/ref/' + REF.levelsFile(code));
    if (!v || !v.data || !v.data.data || !v.data.data.levels) return null;
    note(v, 'USACE CWMS location levels for ' + code + ' (published targets)');
    return v.data.data;
  }

  /*
   * Target functions over [a, b]: rule(t), published(t) ({ v, label } | null) and governing(t) — the site's rule:
   * the published injunction / IRRM target when it is lower than the rule curve, else the rule curve; Dexter and
   * Big Cliff: their power-pool band (js/schedule-core.js governing).
   */
  async function targets(code, a, b) {
    const rs = await ruleSeries(code, a - 2 * DAY, b + 2 * DAY);
    const lv = await levels(code);
    const tg = lv ? LAYERS.targetFor(code, lv) : null;
    const rule = (t) => { const p = rs && rs.t.length ? H.atOrBefore(rs, t) : null; return p ? p.v : null; };
    const published = (t) => {
      if (!tg) return null;
      const en = H.levels.pick(lv, tg.id, t), v = en ? H.levels.evalSeasonal(en, t) : null;
      return v == null || !isFinite(v) ? null : { v: v, label: tg.label };
    };
    const governing = (t, pool) => {
      const r = rule(t), p = published(t);
      if (SC.POWER_POOL[code]) { const g = SC.governing(code, t, r, p && p.v, 'limit', pool); return g ? { v: g.v, kind: 'power-pool', label: g.why, band: g.band } : null; }
      if (p && (r == null || p.v < r)) return { v: p.v, kind: 'published', label: p.label, why: 'published; lower than the rule curve, so it governs' };
      return r != null ? { v: r, kind: 'rule', label: 'USACE rule curve' } : null;
    };
    return { rule, published, governing, publishedLabel: tg ? tg.label : null };
  }

  // Dam row from glance.json (current pool / flows) -> object with stamps.
  async function dam(code) {
    const g = await glance(), now = clock();
    const d = (g.data.dams || []).find((x) => x.code === code);
    if (!d) return { code: code, missing: true, generated: g.data.generated };
    return {
      code: d.code, name: d.name, pool: d.pool, ftHr: d.ftHr, inflow: d.inflow, inflowSrc: d.inflowSrc, outflow: d.outflow, net: d.net,
      netTypical: d.netTypical, scheduleTarget: d.target, vsScheduleTarget: d.vsTarget, muted: d.muted,
      poolTime: stamp(d.t, now, STALE_H.pool), inflowTime: stamp(d.inflowT, now, STALE_H.inflow), outflowTime: stamp(d.outflowT, now, STALE_H.outflow),
      generated: g.data.generated
    };
  }

  function sources() {
    const seen = {}, out = [];
    used.forEach((u) => { const k = u.what + '|' + u.url; if (!seen[k]) { seen[k] = 1; out.push(u); } });
    used.length = 0;
    return out;
  }

  // Routing params / ratings for travel times (data/routing/).
  let routingReady = null;
  function routing() {
    if (routingReady) return routingReady.then((x) => { note(x.v, 'Willamette Hydro routing fit (data/routing/params.json, lag + linear reservoirs fitted to USGS gauges)'); return x; });
    routingReady = Promise.all([source.get('data/routing/params.json'), source.tryGet('data/routing/ratings.json')]).then((r) => {
      return { v: r[0], params: r[0].data, ratings: r[1] ? r[1].data : null };
    }, (e) => { routingReady = null; throw e; });
    return routingReady.then((x) => { note(x.v, 'Willamette Hydro routing fit (data/routing/params.json, lag + linear reservoirs fitted to USGS gauges)'); return x; });
  }

  return { now: clock, source, glance, schedule, rating, ruleSeries, levels, targets, dam, routing, sources, note };
}

module.exports = { H, R, D, SC, ROUTING, HOUR, DAY, PROVISIONAL, SITE, STALE_H, NO_STORAGE, fmtPT, ms, iso, round, ageH, stamp, ptMidnight, parseWhen, project, createContext };
