/*
 * data/glance.json: a compact live snapshot for the phone widget and the #/glance page, written by scripts/alerts.js
 * on every run from the data it already gathers (plus one USGS request for the gauges). Stable keys, ≤ 15 KB:
 *   generated  ISO time of the run;  newest  ISO time of the newest reading in the file
 *   dams       [{ code, name, pool, ftHr (pool ft/hr, the board's 6-h slope; null with too few readings), target, vsTarget (ft), inflow, outflow, net (cfs), netTypical (cfs: median daily
 *              inflow 2015–, data/geo/flowrange.json p50), t (ISO reading time), muted (every alert off) }] × 13
 *   gauges     [{ id, name, cfs, stageFt, level (none | action | minor | moderate | major: NWS stage thresholds;
 *              p99: flow above its 1-in-100-days level), t }]: the board gauges + Salem, Albany, Jefferson, Mehama
 *   rain       { basin: { next24, next72 } } in inches (Open-Meteo, area-weighted)
 *   alerts     { active (alerts now in effect), latest: [{ title, at }] up to 5, newest first }
 *   schedule   today's (Pacific) issued release changes [{ code, from, to (cfs), at (ISO) }]
 * build() is pure (check.js).
 */
'use strict';

const EXTRA = [['14191000', 'Willamette at Salem'], ['14174000', 'Willamette at Albany'], ['14189000', 'Santiam at Jefferson'], ['14183000', 'North Santiam at Mehama'], ['14166000', 'Willamette at Harrisburg']];
const CATS = ['major', 'moderate', 'minor', 'action'];
const r0 = (v) => (v == null || !isFinite(v) ? null : Math.round(v));
const r1 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 10) / 10);
const r2 = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
const iso = (t) => (t == null ? null : new Date(t).toISOString());
const last = (s) => (s && s.t && s.t.length ? { t: s.t[s.t.length - 1], v: s.v[s.v.length - 1] } : null);
const pacDay = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(t);

// Alerts in effect now, from the alert state (state.json). Pure.
function activeCount(state) {
  let n = 0;
  Object.keys(state || {}).forEach((k) => {
    const x = state[k] || {}, type = k.split(':')[0];
    if (['rain', 'poolfc', 'mainstemFc', 'surge', 'net', 'netAccel'].indexOf(type) >= 0 && x.active) n++;
    else if (type === 'flood' && x.cat) n++;
    else if (type === 'gage' && ((x.inflow && x.inflow.active) || (x.release && x.release.active) || x.flat)) n++;
    else if (k === 'gap' && x.codes && x.codes.length) n++;
  });
  return n;
}

/*
 * o = { now, projects: [{ code, name }], stations: [{ id, site, name }], inputs (alerts.js: release / inflow / elev / rain),
 *   usgs: { site: { flow: {t, v}, stage: {t, v} } }, thresholds: { site: { action|minor|moderate|major: { stage } } },
 *   flowrange (data/geo/flowrange.json), targets: { CODE: ft }, muted: { CODE: bool }, basins: { name: [CODE] },
 *   basinRain(codes) -> { next24, next72 }, state, sent: [{ title }], prev (the last glance.json), sched (issued schedule) }
 */
function build(o) {
  const R = (o.flowrange && o.flowrange.ranges) || {}, inp = o.inputs || {}, times = [];
  const dams = o.projects.map((p) => {
    const pool = last(inp.elev && inp.elev[p.code]), qi = last(inp.inflow && inp.inflow[p.code]), qo = last(inp.release && inp.release[p.code]);
    const tg = o.targets && o.targets[p.code] != null ? o.targets[p.code] : null, ri = R['in:' + p.code];
    const t = Math.max.apply(null, [pool, qi, qo].filter(Boolean).map((x) => x.t).concat([0]));
    if (t) times.push(t);
    const pr = require('../js/data.js').poolRate(inp.elev && inp.elev[p.code]);   // the board's ft/hr: slope of the last 6 h
    return { code: p.code, name: p.name, pool: pool ? r2(pool.v) : null, ftHr: pr ? r2(pr.v) : null, target: r2(tg), vsTarget: pool && tg != null ? r2(pool.v - tg) : null,
      inflow: qi ? r0(qi.v) : null, outflow: qo ? r0(qo.v) : null, net: qi && qo ? r0(qi.v - qo.v) : null,
      netTypical: o.flowrange && o.flowrange.p50 && o.flowrange.p50['in:' + p.code] != null ? o.flowrange.p50['in:' + p.code] : ri ? r0(Math.sqrt(ri[0] * ri[1])) : null, t: t ? iso(t) : null, muted: !!(o.muted && o.muted[p.code]) };
  });
  const seen = {}, list = [];
  (o.stations || []).forEach((s) => { if (!seen[s.site]) { seen[s.site] = 1; list.push([s.site, s.name, s.id]); } });
  EXTRA.forEach((x) => { if (!seen[x[0]]) { seen[x[0]] = 1; list.push([x[0], x[1], null]); } });
  const gauges = list.map(([site, name]) => {
    const u = (o.usgs && o.usgs[site]) || {}, q = last(u.flow), h = last(u.stage), th = o.thresholds && o.thresholds[site], rg = R[site];
    let level = 'none';
    if (h && th) { const c = CATS.find((k) => th[k] && th[k].stage != null && h.v >= th[k].stage); if (c) level = c; }
    if (level === 'none' && q && rg && q.v >= rg[1]) level = 'p99';
    const t = Math.max(q ? q.t : 0, h ? h.t : 0);
    if (t) times.push(t);
    return { id: site, name, cfs: q ? r0(q.v) : null, stageFt: h ? r2(h.v) : null, level: q || h ? level : null, t: t ? iso(t) : null };
  });
  const rain = {};
  Object.keys(o.basins || {}).forEach((b) => { const x = o.basinRain(o.basins[b]); if (x) rain[b] = { next24: r1(x.next24), next72: r1(x.next72) }; });
  const now = iso(o.now), prev = (o.prev && o.prev.alerts && o.prev.alerts.latest) || [];
  const latest = (o.sent || []).filter((m) => m.key !== 'brief').map((m) => ({ title: m.title, at: now })).concat(prev).slice(0, 5);
  const today = pacDay(o.now), schedule = [];
  ((o.sched && o.sched.projects) || []).forEach((p) => (p.changes || []).forEach((c) => { if (pacDay(c.from) === today) schedule.push({ code: p.code, from: r0(c.q0), to: r0(c.q1), at: iso(c.from) }); }));
  schedule.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { generated: now, newest: times.length ? iso(Math.max.apply(null, times)) : null, dams, gauges, rain, alerts: { active: activeCount(o.state), latest }, schedule };
}
// Same content apart from the run time (the workflow commits only a real change). Pure.
function same(a, b) {
  if (!a || !b) return false;
  const x = Object.assign({}, a, { generated: null }), y = Object.assign({}, b, { generated: null });
  return JSON.stringify(x) === JSON.stringify(y);
}

module.exports = { EXTRA, build, same, activeCount };
