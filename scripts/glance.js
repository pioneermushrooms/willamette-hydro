/*
 * data/glance.json: a compact live snapshot for the phone widget and the #/glance page, written by scripts/alerts.js
 * on every run from the data it already gathers (plus one USGS request for the gauges). Stable keys, ≤ 15 KB:
 *   generated  ISO time of the run;  newest  ISO time of the newest reading in the file
 *   dams       [{ code, name, pool, (…) inflow (USACE computed inflow when ≤ 3 h old, else the pool + outflow estimate),
 *              inflowSrc ('usace' | 'est' | null), inflowT (ISO time of USACE's last computed inflow), outflow,
 *              outflowT (ISO; USACE's CBT release for LOP / GPR / DET stalls with the inflow), net (null when either is > 3 h old), ftHr (pool ft/hr, the board's 6-h slope; null with too few readings), target, vsTarget (ft), inflow, outflow, net (cfs), netTypical (cfs: median daily
 *              inflow 2015–, data/geo/flowrange.json p50), t (ISO reading time), muted (every alert off) }] × 13
 *   gauges     [{ id, name, cfs, stageFt, level (none | action | minor | moderate | major: NWS stage thresholds;
 *              p99: flow above its 1-in-100-days level), t }]: the board gauges + Salem, Albany, Jefferson, Mehama
 *   rain       { basin: { next24, next72 } } in inches (Open-Meteo, area-weighted); when this run's rain fetch failed, the
 *              previous file's rain block is kept (never an empty one)
 *   rainAt     ISO hour the rain block is from (this run's hour, or the kept block's own time); null when there is none
 *   alerts     { active (alerts now in effect), latest: [{ title, at }] up to 5, newest first }
 *   schedule   today's (Pacific) issued release changes [{ code, from, to (cfs), at (ISO) }]
 *   nws        active NWS alerts for the basin (js/hazards.js): every wind product and every warning, most severe then
 *              newest first, ≤ 6: [{ event, severity, areas (zone / county names in the basin), until (ISO), url }]
 *   provenance { version: 'v0', schema, generator, sources[] } and disclaimer (text): the v0 data contract (docs/api.md)
 *   wetdry     wet or dry year so far (data/wetdry/latest.json, js/wetdry.js), basin-wide: { verdict (dry | below normal |
 *              normal | wet), pct (% of normal), precipPct, runoffPct, swePct (null early in the season), wsfPct (Jan–Jun),
 *              through (YYYY-MM-DD), subs: { MF | CF | MCK | LT | SAN: { verdict, pct } } }; null when the file is missing
 * Order: dams as js/data.js lists the projects; gauges upstream → downstream (GAUGE_ORDER).
 * build() is pure (check.js).
 */
'use strict';

const EXTRA = [['14191000', 'Willamette at Salem'], ['14174000', 'Willamette at Albany'], ['14189000', 'Santiam at Jefferson'], ['14183000', 'North Santiam at Mehama'], ['14166000', 'Willamette at Harrisburg']];
const CATS = ['major', 'moderate', 'minor', 'action'];
const IN_STALE_H = 3;   // USACE computed inflow older than this: shown as the mass-balance estimate instead
// Gauges upstream → downstream: Middle / Coast Fork, Eugene, the McKenzie, the mainstem to Albany, the Santiam, Salem.
const GAUGE_ORDER = ['14152000', '14157500', '14158050', '14162500', '14163150', '14165500', '14166000', '14170000', '14174000', '14183000', '14189000', '14191000'];
// NWS alerts for the widget: every wind product, and every warning (js/hazards.js keeps those naming the basin's areas).
const NWS_KEEP = /wind|warning/i, SEV = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 }, AREA_RE = /\b(Lane|Linn|Douglas|Marion)\b|Willamette|Cascade|Eugene|Springfield|Oakridge|McKenzie|Cottage Grove|Santiam|Coast Range/i;
// Active NWS alerts -> [{ event, severity, areas, until, url }], most severe then newest first, ≤ 6. Pure.
function nwsList(alerts, areaRe) {
  const AREA = areaRe || AREA_RE;
  const rank = (a) => (SEV[a.severity] || 0) * 10 + (/warning/i.test(a.event) ? 3 : /watch/i.test(a.event) ? 2 : 1);
  const seen = {};
  return (alerts || []).filter((a) => a && NWS_KEEP.test(a.event || '') && !/cancel/i.test(a.event || ''))
    .sort((a, b) => rank(b) - rank(a) || (b.onset || 0) - (a.onset || 0))
    .filter((a) => { const k = a.event + '|' + a.area; if (seen[k]) return false; seen[k] = 1; return true; })
    .slice(0, 6)
    .map((a) => {
      const parts = String(a.area || '').split(/;\s*/).map((x) => x.trim()).filter(Boolean), near = parts.filter((x) => AREA.test(x));
      return { event: a.event, severity: a.severity || null, areas: (near.length ? near : parts).slice(0, 4), until: a.ends ? new Date(a.ends).toISOString() : null, url: a.url || null };
    });
}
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
 *   basinRain(codes) -> { next24, next72 }, state, sent: [{ title }], prev (the last glance.json), sched (issued schedule),
 *   wetdry (data/wetdry/latest.json); other basins also: extra ([[site, name]], default the Willamette mainstem gauges),
 *   gaugeOrder ([site], default GAUGE_ORDER), areaRe (NWS area names to show) }
 */
function build(o) {
  const R = (o.flowrange && o.flowrange.ranges) || {}, inp = o.inputs || {}, times = [];
  const dams = o.projects.map((p) => {
    const pool = last(inp.elev && inp.elev[p.code]), qr = last(inp.inflow && inp.inflow[p.code]), qo = last(inp.release && inp.release[p.code]);
    // USACE's computed inflow when it is current; when its computation stalls (it did for LOP / GPR / DET overnight
    // 2026-12-16), the estimate from the pool's storage change + the outflow (js/inflowsmooth.js massBalance, 6 h).
    const fresh = qr && o.now - qr.t <= IN_STALE_H * 3600e3, rt = o.ratings && o.ratings[p.code];
    const est = !fresh && rt ? require('../js/inflowsmooth.js').massBalance(inp.release && inp.release[p.code], inp.elev && inp.elev[p.code], rt, o.now, 6) : null;
    const qi = fresh ? qr : est != null ? { t: o.now, v: est } : null, inflowSrc = fresh ? 'usace' : est != null ? 'est' : null;
    const tg = o.targets && o.targets[p.code] != null ? o.targets[p.code] : null, ri = R['in:' + p.code];
    const t = Math.max.apply(null, [pool, qr, qo].filter(Boolean).map((x) => x.t).concat([0]));
    if (t) times.push(t);
    const pr = require('../js/data.js').poolRate(inp.elev && inp.elev[p.code]);   // the board's ft/hr: slope of the last 6 h
    return { code: p.code, name: p.name, pool: pool ? r2(pool.v) : null, ftHr: pr ? r2(pr.v) : null, target: r2(tg), vsTarget: pool && tg != null ? r2(pool.v - tg) : null,
      inflow: qi ? r0(qi.v) : null, inflowSrc, inflowT: qr ? iso(qr.t) : null, outflow: qo ? r0(qo.v) : null, outflowT: qo ? iso(qo.t) : null, net: qi && qo && o.now - qo.t <= IN_STALE_H * 3600e3 ? r0(qi.v - qo.v) : null,
      netTypical: o.flowrange && o.flowrange.p50 && o.flowrange.p50['in:' + p.code] != null ? o.flowrange.p50['in:' + p.code] : ri ? r0(Math.sqrt(ri[0] * ri[1])) : null, t: t ? iso(t) : null, muted: !!(o.muted && o.muted[p.code]) };
  });
  const seen = {}, list = [];
  (o.stations || []).forEach((s) => { if (!seen[s.site]) { seen[s.site] = 1; list.push([s.site, s.name, s.id]); } });
  // Other basins (scripts/basin-glance.js) pass their own extra gauges and order (o.extra, o.gaugeOrder).
  const extra = o.extra || EXTRA, order = o.gaugeOrder || GAUGE_ORDER;
  extra.forEach((x) => { if (!seen[x[0]]) { seen[x[0]] = 1; list.push([x[0], x[1], null]); } });
  list.sort((a, b) => { const i = order.indexOf(a[0]), j = order.indexOf(b[0]); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
  const gauges = list.map(([site, name]) => {
    const u = (o.usgs && o.usgs[site]) || {}, q = last(u.flow), h = last(u.stage), th = o.thresholds && o.thresholds[site], rg = R[site];
    let level = 'none';
    if (h && th) { const c = CATS.find((k) => th[k] && th[k].stage != null && h.v >= th[k].stage); if (c) level = c; }
    if (level === 'none' && q && rg && q.v >= rg[1]) level = 'p99';
    const t = Math.max(q ? q.t : 0, h ? h.t : 0);
    if (t) times.push(t);
    return { id: site, name, cfs: q ? r0(q.v) : null, stageFt: h ? r2(h.v) : null, level: q || h ? level : null, t: t ? iso(t) : null };
  });
  const fresh = {};
  Object.keys(o.basins || {}).forEach((b) => { const x = o.basinRain(o.basins[b]); if (x) fresh[b] = { next24: r1(x.next24), next72: r1(x.next72) }; });
  const kr = keepRain(fresh, o.prev, o.now), rain = kr.rain;
  const now = iso(o.now), prev = (o.prev && o.prev.alerts && o.prev.alerts.latest) || [];
  const latest = (o.sent || []).filter((m) => m.key !== 'brief').map((m) => ({ title: m.title, at: now })).concat(prev).slice(0, 5);
  const today = pacDay(o.now), schedule = [];
  ((o.sched && o.sched.projects) || []).forEach((p) => (p.changes || []).forEach((c) => { if (pacDay(c.from) === today) schedule.push({ code: p.code, from: r0(c.q0), to: r0(c.q1), at: iso(c.from) }); }));
  schedule.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { generated: now, newest: times.length ? iso(Math.max.apply(null, times)) : null, dams, gauges, rain, rainAt: kr.rainAt, alerts: { active: activeCount(o.state), latest }, schedule, nws: nwsList(o.nws, o.areaRe), wetdry: wetdryBrief(o.wetdry),
    provenance: provenance(o.generator), disclaimer: DISCLAIMER };
}
// This run's rain block, or (when it is empty: the weather fetch failed) the previous file's, with the time it is from:
// { rain, rainAt }. A fresh block is stamped with the run's hour, so the file does not change every run for it. Pure.
function keepRain(fresh, prev, now) {
  if (fresh && Object.keys(fresh).length) return { rain: fresh, rainAt: new Date(Math.floor(now / 3600e3) * 3600e3).toISOString() };
  if (prev && prev.rain && Object.keys(prev.rain).length) return { rain: prev.rain, rainAt: prev.rainAt || prev.generated || null };
  return { rain: {}, rainAt: null };
}
// v0 data contract (docs/api.md, api/v0/schemas/glance.schema.json): where the numbers come from, and that they are not official.
const DISCLAIMER = 'Provisional data from USACE, USGS, NWS, NRCS and Open-Meteo, compiled automatically; not an official agency product, not affiliated with any agency. Check official sources before acting.';
const SOURCES = ['USACE CWMS Data API (reservoirs)', 'USGS Water Data (river gauges)', 'NWS NWPS (flood thresholds) and api.weather.gov (alerts)', 'Open-Meteo (rain forecast, CC BY 4.0)', 'NRCS AWDB (snowpack, water supply forecast)'];
function provenance(generator) { return { version: 'v0', schema: 'api/v0/schemas/glance.schema.json', generator: generator || 'scripts/glance.js', sources: SOURCES }; }
// data/wetdry/latest.json -> the compact basin-wide verdict for the widget. Pure.
function wetdryBrief(w) {
  if (!w || !w.basin) return null;
  const b = w.basin, p = (x) => (x && x.pct != null ? x.pct : null), subs = {};
  (w.subs || []).forEach((s) => { subs[s.code] = { verdict: s.verdict, pct: s.pct }; });
  const through = [b.precip && b.precip.through, b.runoff && b.runoff.through].filter(Boolean).sort()[0] || null;
  return { verdict: b.verdict, pct: b.pct, precipPct: p(b.precip), runoffPct: p(b.runoff), swePct: b.swe && b.swe.counted ? p(b.swe) : null, wsfPct: p(b.wsf), through, subs };
}
// Same content apart from the run time (the workflow commits only a real change). Pure.
function same(a, b) {
  if (!a || !b) return false;
  const x = Object.assign({}, a, { generated: null }), y = Object.assign({}, b, { generated: null });
  return JSON.stringify(x) === JSON.stringify(y);
}

module.exports = { IN_STALE_H, EXTRA, GAUGE_ORDER, build, same, activeCount, nwsList, wetdryBrief, keepRain, provenance, DISCLAIMER };
