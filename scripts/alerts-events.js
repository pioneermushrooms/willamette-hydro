#!/usr/bin/env node
/*
 * The site's own event feed (js/events.js detect(): NWS warnings, fires near the dams, power outages and BPA trips,
 * past-6-h rain milestones, wind warnings, new NWS river forecasts) sent to the phone through ntfy by alerts.js.
 *
 * Each alerts run builds the same snapshot the page builds (weather, hazards, outages, NWS river forecasts), compares it
 * with the previous run's snapshot (kept in the Actions cache, .cache/events-snap.json, not committed) and pushes the new
 * events of level 'alert' (and 'watch' when enabled) for the enabled kinds. Event ids are the page's, so the phone and
 * the page's bell list the same events; ids already sent are kept in state.json ('event:<id>') for 4 days.
 * Kinds 'release' and 'net' need the full CWMS / USGS snapshot and are covered by alerts.js's own release / net alerts.
 *
 * Config (data/alerts/config.json): events: { on, alert, watch, kinds: { rain, wind, fire, alert, power, forecast } }.
 * Events tied to a project whose per-project alerts are all off (entityId; e.g. the muted GPR / DET / BCL / FOS) are
 * not sent.
 */
'use strict';
const F = require('./ntfy-format.js');
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), SNAP = path.join(ROOT, '.cache', 'events-snap.json'), KEEP = 4 * 864e5;
const KINDS = ['rain', 'wind', 'fire', 'alert', 'power', 'forecast'];
const DEFAULTS = { on: true, alert: true, watch: false, kinds: { rain: true, wind: true, fire: true, alert: true, power: true, forecast: true } };
const TAGS = { rain: 'cloud_with_rain', wind: 'dash', fire: 'fire', alert: 'warning', power: 'electric_plug', forecast: 'ocean' };

// Config, validated like the rest of alerts.js: a bad field keeps the default and adds a warning.
function normalizeEvents(raw, w) {
  const r = raw && typeof raw === 'object' ? raw : {}, out = JSON.parse(JSON.stringify(DEFAULTS));
  ['on', 'alert', 'watch'].forEach((k) => { if (r[k] === undefined) return; if (typeof r[k] === 'boolean') out[k] = r[k]; else w.push('events.' + k + ': not true/false'); });
  Object.keys(r.kinds && typeof r.kinds === 'object' ? r.kinds : {}).forEach((k) => {
    if (KINDS.indexOf(k) < 0) { w.push('events.kinds.' + k + ': unknown kind (' + KINDS.join(', ') + ')'); return; }
    if (typeof r.kinds[k] === 'boolean') out.kinds[k] = r.kinds[k]; else w.push('events.kinds.' + k + ': not true/false');
  });
  return out;
}

// The page's snapshot, built in Node. Never rejects; a failed source is left out (events.js then skips it).
async function snapshot(now) {
  const W = require('../js/weather.js'), HZ = require('../js/hazards.js'), OUT = require('../js/outages.js'), N = require('../js/nwps.js'), errors = [];
  const safe = (p, name) => p.then((x) => x, (e) => { errors.push(name + ': ' + e.message); return null; });
  const [wx, hz, pw, nwps] = await Promise.all([safe(W.load({ force: true }), 'weather'), safe(HZ.load({ force: true }), 'hazards'), safe(OUT.load({ force: true }), 'outages'), safe(N.loadAll({ force: true }), 'nwps')]);
  // BPA: the page reads data/bpa-outages.json over HTTP; here, from the checkout (update-bpa.yml keeps it current)
  if (pw && !pw.bpa) { try { const b = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'bpa-outages.json'), 'utf8')); if (b && b.items) { pw.bpa = b; pw.bpaError = null; } } catch (e) { errors.push('bpa file: ' + e.message); } }
  [['weather', wx && wx.error], ['fires (WFIGS)', hz && hz.firesError], ['NWS alerts', hz && hz.alertsError]].forEach(([n, e]) => { if (e) errors.push(n + ': ' + e); });
  ((pw && pw.utilities) || []).forEach((u) => { if (u && u.error) errors.push('outages ' + u.name + ': ' + u.error); });
  return { snap: { at: now, wx, hz, pw, nwps, snap: null }, errors };
}
function readSnap() { try { return JSON.parse(fs.readFileSync(SNAP, 'utf8')); } catch (e) { return null; } }
function writeSnap(s) { fs.mkdirSync(path.dirname(SNAP), { recursive: true }); fs.writeFileSync(SNAP, JSON.stringify(s)); }

/*
 * New events between two snapshots -> ntfy messages, given the config and the state (ids already sent). Pure (check.js).
 * Returns { msgs, events (all detected), sentKeys: { 'event:<id>': { at, level, kind } } }.
 */
// Page ids (js/data.js) of the projects with every per-project alert type off (owner-muted dams): their events — basin
// rain / wind, fires nearest them — are not sent. Pure.
function mutedIds(cfg) {
  if (!cfg || !cfg.defaults) return new Set();
  const A = require('./alerts.js'), H = require('../js/data.js');
  return new Set(H.projects.filter((p) => A.PTYPES.every((t) => !A.eff(cfg, t, p.code).on)).map((p) => p.id));
}
function evaluate(prev, next, now, cfg, state, site, detect) {
  const ec = cfg.events || DEFAULTS, out = { msgs: [], events: [], sentKeys: {}, muted: [] };
  if (!ec.on || !prev || !next) return out;
  const evs = (detect || require('../js/events.js').detect)(prev, next, now), muted = mutedIds(cfg);
  out.events = evs;
  evs.forEach((e) => {
    const want = (e.level === 'alert' && ec.alert) || (e.level === 'watch' && ec.watch);
    if (!want || !ec.kinds[e.kind] || state['event:' + e.id]) return;
    if (e.entityId && muted.has(e.entityId)) { out.muted.push(e.id); return; }
    const key = 'event:' + e.id;
    // the page's event, phone layout (scripts/ntfy-format.js): its detail one fact per line, then the time
    const lines = String(e.detail || '').split(/\s+·\s+|;\s+/).map((x) => x.trim()).filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1));
    // "Heavy rain: Cougar" -> "Cougar · heavy rain" (site first, as the other alerts); "Outage: 300 customers" stays
    const tm = /^([^:]{3,40}): (\D.*)$/.exec(e.title || ''), title = tm ? F.title(tm[2], tm[1][0].toLowerCase() + tm[1].slice(1)) : e.title;
    out.msgs.push({ key, title, message: F.body(lines.concat([F.time(e.time || now)])), click: (site || '') + '#/overview' + (e.entityId ? '/' + e.entityId : ''),
      tags: [TAGS[e.kind] || 'bell'], priority: e.level === 'alert' ? 5 : 3 });
    out.sentKeys[key] = { at: now, level: e.level, kind: e.kind };
  });
  return out;
}
// Drop sent-event ids older than KEEP from a state object (in place); returns the number dropped.
function prune(state, now) {
  let n = 0;
  Object.keys(state).forEach((k) => { if (/^event:/.test(k) && !(state[k] && now - state[k].at <= KEEP)) { delete state[k]; n++; } });
  return n;
}

async function run(cfg, state, now, site) {
  const prev = readSnap(), s = await snapshot(now);
  writeSnap(s.snap);
  const r = evaluate(prev, s.snap, now, cfg, state, site);
  return Object.assign(r, { errors: s.errors, seeded: !prev });
}

module.exports = { mutedIds, DEFAULTS, KINDS, normalizeEvents, snapshot, evaluate, prune, run, readSnap, writeSnap, SNAP };
