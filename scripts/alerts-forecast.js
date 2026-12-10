#!/usr/bin/env node
/*
 * Forecast-based alerts (off by default; data/alerts/config.json), run by scripts/alerts.js:
 *   poolfc     the pool forecast (js/poolfc.js: release held, forecast rain / NWRFC inflow) passes the project's governing
 *              target (js/schedule-core.js governing: the lower of rule curve and published target) within `hours`.
 *              confidence 'line': the forecast line crosses; 'band': its whole 10–90 % band does. Once per event; re-armed
 *              when the forecast no longer crosses. Re-regulating pools (DEX, BCL) have no target crossing.
 *              Config: defaults.poolfc / projects[CODE].poolfc = { on, hours, confidence }.
 *   mainstemFc NWS flow forecast (NWPS stageflow, Salem SLMO3 / Albany ALBO3) below the mainstem minimum (js/minflows.js)
 *              within `days`. Once per event; re-armed when the forecast stays above. Config: mainstemFc = { on, days }.
 *   (NWS forecast crossing action stage: the `flood` alert, unchanged.)
 * Backtest of the pool alert: scripts/alerts-forecast-backtest.js.
 */
'use strict';

const HOUR = 3600e3, DAY = 24 * HOUR;
const pac = (t, o) => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'America/Los_Angeles' }, o)).format(t);
const fmt = (v) => Math.round(v).toLocaleString('en-US');
const NO_TARGET = { DEX: true, BCL: true };   // held in their power pools

/*
 * First time the forecast passes the target. f = { t0 (issue, ms), v, lo, hi (hourly from t0) }; tgt(t) -> ft | null.
 * -> { t, dir: 'above' | 'below', target, lead (h), band: true when the whole band passed too } | null. Pure.
 */
function crossing(f, tgt, hours, confidence) {
  if (!f || !f.v || !f.v.length) return null;
  const g0 = tgt(f.t0);
  if (g0 == null || f.v[0] == null) return null;
  const s0 = f.v[0] >= g0 ? 1 : -1;
  for (let h = 1; h <= Math.min(hours, f.v.length - 1); h++) {
    const g = tgt(f.t0 + h * HOUR), v = f.v[h];
    if (g == null || v == null) continue;
    if ((v >= g ? 1 : -1) !== s0) {
      const dir = s0 > 0 ? 'below' : 'above';
      const band = dir === 'below' ? f.hi && f.hi[h] != null && f.hi[h] < g : f.lo && f.lo[h] != null && f.lo[h] > g;
      if (confidence === 'band' && !band) continue;
      return { t: f.t0 + h * HOUR, dir, target: g, lead: h, band: !!band, from: f.v[0], rate: (v - f.v[0]) / h };
    }
  }
  return null;
}

// First forecast point below `min` within `days`. fc = { t[], flow[] }. -> { t, flow, min } | null. Pure.
function belowMin(fc, min, now, days) {
  if (!fc || !fc.t || min == null) return null;
  for (let i = 0; i < fc.t.length; i++) if (fc.t[i] > now && fc.t[i] <= now + days * DAY && fc.flow[i] != null && fc.flow[i] < min) return { t: fc.t[i], flow: fc.flow[i], min };
  return null;
}

/*
 * Alerts due. inputs.poolfc = { CODE: { f, tgt: function (t) } }, inputs.mainstem = { salem: { fc, min }, albany: … }.
 * cfg: normalized (cfg.defaults.poolfc, cfg.projects, cfg.mainstemFc). Returns { msgs, state }. Pure.
 */
function evaluate(inputs, state0, cfg, now, names, eff) {
  const state = JSON.parse(JSON.stringify(state0 || {})), msgs = [], site = cfg.site || '';
  const nm = (c) => (names[c] && names[c].name) || c, link = (c) => site + '#/overview' + (names[c] && names[c].id ? '/' + names[c].id : '');
  Object.keys((inputs && inputs.poolfc) || {}).sort().forEach((code) => {
    const e = eff(cfg, 'poolfc', code), key = 'poolfc:' + code, st = state[key] || {};
    if (!e.on || NO_TARGET[code]) return;
    const x = inputs.poolfc[code], c = crossing(x.f, x.tgt, e.hours, e.confidence);
    if (c && (!st.active || st.dir !== c.dir)) {
      const when = c.lead <= 30 ? 'in ~' + c.lead + ' h' : pac(c.t, { weekday: 'short', hour: 'numeric' });
      msgs.push({ key, title: nm(code) + ' forecast ' + (c.dir === 'below' ? 'below' : 'above') + ' target', click: link(code), tags: ['crystal_ball'], priority: 3,
        message: nm(code) + ' forecast to ' + (c.dir === 'below' ? 'fall below' : 'rise above') + ' its target (' + c.target.toFixed(1) + ' ft) ' + when + ' · ' + (c.rate >= 0 ? '+' : '−') + Math.abs(c.rate * 24).toFixed(1) + ' ft/day' + (c.band ? ' · whole forecast band' : ' · forecast line (band straddles)') });
      state[key] = { active: true, dir: c.dir, t: c.t, at: now, target: +c.target.toFixed(2), lead: c.lead, band: c.band };
    } else if (!c && st.active) state[key] = Object.assign({}, st, { active: false });
  });
  const mc = cfg.mainstemFc;
  if (mc && mc.on) {
    ['salem', 'albany'].forEach((id) => {
      const x = inputs && inputs.mainstem && inputs.mainstem[id], key = 'mainstemFc:' + id, st = state[key] || {};
      if (!x) return;
      const b = belowMin(x.fc, x.min, now, mc.days), N = id === 'salem' ? 'Salem' : 'Albany';
      if (b && !st.active) {
        msgs.push({ key, title: N + ' forecast below minimum', click: site + '#/schedule', tags: ['droplet'], priority: 3,
          message: 'Willamette at ' + N + ' forecast ' + fmt(b.flow) + ' cfs ' + pac(b.t, { weekday: 'short', hour: 'numeric' }) + ', below its ' + fmt(b.min) + ' cfs minimum (NWS forecast)' });
        state[key] = { active: true, t: b.t, at: now, flow: Math.round(b.flow), min: b.min };
      } else if (!b && st.active) state[key] = Object.assign({}, st, { active: false });
    });
  }
  return { msgs, state };
}

// Live inputs for the projects / points that are on. Never rejects.
async function gather(H, cfg, now, eff) {
  const fs = require('fs'), path = require('path'), PF = require('../js/poolfc.js'), C = require('../js/schedule-core.js'), REF = require('../js/ref.js');
  const W = require('../js/weather.js'), L = require('../js/cwms-levels.js'), LY = require('../js/layers.js'), M = require('../js/minflows.js');
  H.history = H.history || require('../js/history.js'); H.levels = H.levels || L;
  const inputs = { poolfc: {}, mainstem: {} }, errors = [];
  let skill = null, ifc = null, sched = null;
  try { skill = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'poolfc', 'skill.json'), 'utf8')); } catch (e) { errors.push('poolfc: no skill.json'); }
  try { ifc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'inflow-fcst.json'), 'utf8')); } catch (e) { /* no NWRFC copy */ }
  try { sched = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'schedule', 'latest.json'), 'utf8')).schedule; } catch (e) { /* tier: mid */ }
  // CWMS refuses some requests in quick succession: one more try per project after a pause.
  const retry = async (fn) => { try { return await fn(); } catch (x) { await new Promise((r) => setTimeout(r, 4000)); return fn(); } };
  for (const p of H.projects) {
    const e = eff(cfg, 'poolfc', p.code);
    if (!e.on || NO_TARGET[p.code]) continue;
    try { await retry(async () => {
      const rt = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'ref', REF.ratingFile(p.code + '.Elev-Forebay;Stor.Standard.CENWP')), 'utf8')).data;
      const elev = await H.fetchCwms(p.series.elev, now - 30 * HOUR, now), out = await H.fetchCwms(p.series.out, now - 26 * HOUR, now);
      const inflow = await H.history.cwmsChunks(p.series.inflow, now - 31 * DAY, now), rule = await H.fetchCwms(p.series.rule, now - 2 * DAY, now + (e.hours + 48) * HOUR);
      let lv = null; try { lv = await L.fetchProjectLevels(p.code); } catch (x) { /* rule curve only */ }
      const tg = lv ? LY.targetFor(p.code, lv) : null;
      const w = await W.loadRange(p.code, now - 10 * DAY, now + 5 * DAY);
      const pool = elev.t.length ? { t: elev.t[elev.t.length - 1], v: elev.v[elev.v.length - 1] } : null;
      const q = ifc && ifc.projects && ifc.projects[p.code];
      const f = pool && PF.project(p.code, now, { rating: { xs: rt.xs, ys: rt.ys }, pool, poolHist: elev, out, inflow, rain: w && w.s ? { t: w.s.t, p: w.s.p, fz: w.s.fz, temp: w.s.temp } : null,
        fc: q && q.fcst ? { t: q.fcst.map((x) => x[0]), v: q.fcst.map((x) => x[1]) } : null, fcIssued: q && q.issued ? Date.parse(q.issued) : null, skill: skill && skill.projects[p.code], horizon: e.hours + 6 });
      if (!f) { errors.push('poolfc ' + p.code + ': no forecast (no skill this season or no inflow)'); return; }
      const at = (s, t) => { let v = null; for (let i = 0; i < s.t.length && s.t[i] <= t; i++) v = s.v[i]; return v; };
      const tgt = (t) => { const g = C.governing(p.code, t, at(rule, t), tg ? (() => { const x = L.pick(lv, tg.id, t); return x ? L.evalSeasonal(x, t) : null; })() : null, 'limit', null); return g ? g.v : null; };
      inputs.poolfc[p.code] = { f: { t0: f.t[0], v: f.v, lo: f.lo, hi: f.hi }, tgt };
    }); } catch (x) { errors.push('poolfc ' + p.code + ': ' + x.message); }
  }
  if (cfg.mainstemFc && cfg.mainstemFc.on) {
    const N = require('../js/nwps.js'), mm = M.mainstemMin(now, sched && sched.tier);
    for (const [id, lid, min] of [['salem', 'SLMO3', mm.salemInst], ['albany', 'ALBO3', mm.albany]]) {
      try { const j = await H.http.fetchJson(N.BASE + lid + '/stageflow/forecast', {}, 20000, 2), f = N.parseForecast(j); inputs.mainstem[id] = { fc: f ? { t: f.t, flow: f.flow } : null, min }; }
      catch (x) { errors.push('mainstemFc ' + id + ': ' + x.message); }
    }
  }
  return { inputs, errors };
}

module.exports = { crossing, belowMin, evaluate, gather, NO_TARGET };
