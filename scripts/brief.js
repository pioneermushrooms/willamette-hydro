#!/usr/bin/env node
/*
 * Morning brief: one ntfy message a day (default 06:00 Pacific), sent by scripts/alerts.js on the first run at or after
 * `brief.hour` that day (state key "brief" = the day sent). Config: data/alerts/config.json
 *   brief: { on, hour (0–23, Pacific), sections: [releases, pools, rain, crests, mainstem, alerts], offFt, fastFt }
 * Lines (each only when there is something to say, except rain / mainstem):
 *   releases  overnight release changes (18:00 → now) that pass the project's release thresholds (24-h-mean projects: the
 *             last 12 h mean against the 12 h before)
 *   pools     pools more than offFt from the governing target (the issued schedule's target) or moving faster than fastFt / day
 *   rain      basin rain, past 24 h / next 24 h (Open-Meteo, area-weighted)
 *   crests    NWS forecast crests within 5 days at or above action stage ("none" otherwise)
 *   mainstem  Salem and Albany now against their minimum (water-supply tier from the issued schedule)
 *   alerts    alerts still active (rain events, flood forecasts, net flow) and release alerts in the last 24 h
 */
'use strict';

const HOUR = 3600e3, DAY = 24 * HOUR;
const SECTIONS = ['releases', 'pools', 'rain', 'crests', 'mainstem', 'alerts'];
const BRIEF_DEFAULTS = { on: true, hour: 6, sections: SECTIONS.slice(), offFt: 5, fastFt: 1.5 };
const SHORT_BASIN = { 'Middle Fork Willamette': 'MF', 'Coast Fork / Row River': 'CF', McKenzie: 'McK', 'Long Tom': 'LT', 'North Santiam': 'NS', 'South Santiam': 'SS' };
const ALL_DAMS = ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN', 'DET', 'BCL', 'GPR', 'FOS'];

const fmt = (v) => Math.round(v).toLocaleString('en-US');
const pac = (t, o) => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'America/Los_Angeles' }, o)).format(t);
const pacDay = (t) => pac(t, { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/(\d+)\/(\d+)\/(\d+)/, '$3-$1-$2');
const pacHour = (t) => +pac(t, { hour: 'numeric', hourCycle: 'h23' });
const sgn = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d == null ? 1 : d);

// Validated brief config (fields of `raw` that pass; warnings for the rest). Pure.
function normalizeBrief(raw, warns) {
  const b = Object.assign({}, BRIEF_DEFAULTS, { sections: SECTIONS.slice() });
  if (raw == null) return b;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warns.push('brief: not an object'); return b; }
  if (raw.on !== undefined) { if (typeof raw.on === 'boolean') b.on = raw.on; else warns.push('brief.on: not true / false'); }
  if (raw.hour !== undefined) { if (Number.isInteger(raw.hour) && raw.hour >= 0 && raw.hour <= 23) b.hour = raw.hour; else warns.push('brief.hour: 0–23'); }
  ['offFt', 'fastFt'].forEach((k) => { if (raw[k] !== undefined) { if (typeof raw[k] === 'number' && raw[k] > 0 && raw[k] < 200) b[k] = raw[k]; else warns.push('brief.' + k + ': not a positive number'); } });
  if (raw.sections !== undefined) {
    if (Array.isArray(raw.sections) && raw.sections.every((s) => SECTIONS.indexOf(s) >= 0)) b.sections = raw.sections.slice();
    else warns.push('brief.sections: list of ' + SECTIONS.join(', '));
  }
  return b;
}

// Is the brief due at `now`? (on, at or after the hour, not yet sent today; never after 18:00 so a late run does not
// send a stale "morning" brief). Pure.
function due(b, state, now) {
  if (!b.on) return false;
  const h = pacHour(now), day = pacDay(now);
  return h >= b.hour && h < 18 && !(state && state.brief && state.brief.day === day);
}

function at(s, t) {   // last value at or before t (≤ 2 h old)
  if (!s || !s.t) return null;
  for (let i = s.t.length - 1; i >= 0; i--) if (s.t[i] <= t) return t - s.t[i] <= 2 * HOUR && s.v[i] != null ? s.v[i] : null;
  return null;
}
function meanIn(s, a, b) {
  if (!s || !s.t) return null;
  let sum = 0, n = 0;
  for (let i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b && s.v[i] != null) { sum += s.v[i]; n++; }
  return n ? sum / n : null;
}

/*
 * The brief message. d = { out: { CODE: {t, v} }, elev: { CODE: {t, v} }, targets: { CODE: ft }, rain: { CODE: { past24,
 * next24 } }, crests: [{ id, name, stage, units, t, category }], mainstem: { salem: { now, min }, albany: { now, min } },
 * state } (state.json). cfg: normalized alert config (release thresholds, rain basins, site). Pure (check.js).
 */
function build(d, cfg, now, names, A) {
  // Phone layout (scripts/ntfy-format.js): a short header per section, then one item per line.
  const b = cfg.brief, lines = [], items = [], has = (s) => b.sections.indexOf(s) >= 0;
  // items[]: the same content, structured (data/brief/latest.json, MCP get_morning_brief): { section, head, lines[] }.
  const put = (section, head, rest) => { lines.push(head, ...(rest || [])); items.push({ section, head, lines: (rest || []).slice() }); };
  if (has('releases')) {
    const ch = [], since = now - 12 * HOUR;
    ALL_DAMS.forEach((c) => {
      const s = d.out && d.out[c], e = A.eff(cfg, 'release', c);
      if (!s || !e.on) return;
      const a = e.meanHours > 1 ? meanIn(s, since - 12 * HOUR, since) : at(s, since), z = e.meanHours > 1 ? meanIn(s, since, now) : at(s, now);
      if (a == null || z == null) return;
      const dd = Math.abs(z - a);
      if (dd >= e.cfs && dd >= e.pct * Math.abs(a)) ch.push(c + (e.meanHours > 1 ? ' mean ' : ' ') + fmt(a) + ' → ' + fmt(z) + ' cfs');
    });
    const anyOut = ALL_DAMS.some((c) => d.out && d.out[c] && d.out[c].t && d.out[c].t.length);
    if (ch.length) put('releases', 'Releases overnight', ch); else put('releases', anyOut ? 'Releases: no big changes' : 'Releases: no USACE data');   // feed down: say so, not "no changes"
  }
  if (has('pools')) {
    const off = [];
    ALL_DAMS.forEach((c) => {
      const s = d.elev && d.elev[c], p = at(s, now), p24 = at(s, now - DAY), tg = d.targets && d.targets[c];
      if (p == null) return;
      const rate = p24 == null ? null : p - p24, dv = tg == null ? null : p - tg;
      if ((dv != null && Math.abs(dv) > b.offFt) || (rate != null && Math.abs(rate) > b.fastFt)) {
        off.push(c + ' ' + (dv != null ? sgn(dv) + ' ft vs tgt' : p.toFixed(1) + ' ft') + (rate != null ? ', ' + sgn(rate) + ' ft/d' : ''));
      }
    });
    if (off.length) put('pools', 'Pools', off);
  }
  if (has('rain')) {
    const parts = Object.keys(cfg.rain.basins).map((bn) => {
      let w = 0, p = 0, n = 0;
      cfg.rain.basins[bn].forEach((c) => { const r = d.rain && d.rain[c]; if (!r || r.past24 == null) return; const k = A.localArea ? A.localArea(c) : 1; w += k; p += k * r.past24; n += k * r.next24; });
      // the next 24 h vs the forecast issued 24 h ago for the same hours (js/fcstvintage.js), when it moved ≥ 0.1 in
      const ch = d.rainChange && d.rainChange[bn] && d.rainChange[bn].h24, dd = ch && ch.dDay != null && Math.abs(ch.dDay) >= 0.1 ? ' · fcst ' + (ch.dDay > 0 ? '+' : '−') + Math.abs(ch.dDay).toFixed(1) : '';
      return w ? (SHORT_BASIN[bn] || bn) + ' ' + (p / w).toFixed(1) + ' / ' + (n / w).toFixed(1) + dd : null;
    }).filter(Boolean);
    if (parts.length) put('rain', 'Rain past / next 24h, in', parts);
  }
  if (has('crests')) {
    const c = (d.crests || []).filter((x) => x.category && x.category !== 'none');
    // the previous NWS issuance's crest (js/fcstvintage.js) when it differs by ≥ 0.1 ft
    const was = (x) => { const p = d.crestPrev && d.crestPrev[x.id]; return p && p.prevStage != null && Math.abs(x.stage - p.prevStage) >= 0.1 ? ' · was ' + p.prevStage.toFixed(1) : ''; };
    const short = (n) => String(n || '').replace(/^Willamette (River )?at /, '').replace(/ near .*$/, '').replace(/ River/, '');
    if (c.length) put('crests', 'Crests ≥ action, 5 days', c.map((x) => short(x.name) + ' ' + x.stage.toFixed(1) + ' ' + (x.units || 'ft') + ' ' + pac(x.t, { weekday: 'short' }) + ' ' + x.category + was(x)));
    else put('crests', 'Crests ≥ action: none');
  }
  if (has('mainstem') && d.mainstem) {
    ['salem', 'albany'].forEach((k) => {
      const x = d.mainstem[k];
      if (!x || x.now == null) return;
      put('mainstem', (k === 'salem' ? 'Salem ' : 'Albany ') + fmt(x.now) + ' cfs' + (x.min ? (x.now < x.min ? ', BELOW min ' : ' · min ') + fmt(x.min) : ''));
    });
  }
  if (has('alerts')) {
    const st = d.state || {}, act = [], wet = [];
    Object.keys(st).sort().forEach((k) => {
      const x = st[k], [type, id] = k.split(':');
      if (type === 'rain' && x.active) wet.push(SHORT_BASIN[id] || id);
      else if (type === 'flood' && x.cat) act.push(id.replace(/-/g, ' ') + ' ' + x.cat);
      else if (type === 'net' && x.active) act.push(id + ' net ' + sgn(x.net, 0));
      else if (type === 'netAccel' && x.active) act.push(id + ' net changing ' + sgn(x.rate, 0) + '/h');
      else if (type === 'surge' && x.at > now - DAY && x.v != null) act.push(id + ' surge ' + fmt(x.base) + ' → ' + fmt(x.v));
      else if (type === 'gage' && ((x.inflow && x.inflow.active) || (x.release && x.release.active) || x.flat)) act.push(id + ' gage suspect');
      else if (type === 'gap' && x.codes && x.codes.length) act.push('No inflow: ' + (x.codes.length >= 3 ? x.codes.length + ' dams' : x.codes.join(', ')));
      else if (type === 'release' && x.at > now - DAY) act.push(id + ' release ' + fmt(x.from) + ' → ' + fmt(x.to));
      else if (type === 'ramp' && x.at > now - DAY) act.push(id + ' ramp limit' + (x.last ? ' (' + x.last.split(' (')[0].toLowerCase() + ')' : ''));
      else if (type === 'poolfc' && x.active) act.push(id + ' pool fcst ' + x.dir + ' tgt');
      else if (type === 'mainstemFc' && x.active) act.push((id === 'salem' ? 'Salem' : 'Albany') + ' fcst below min');
    });
    if (wet.length) act.unshift('Heavy rain ' + wet.join(', '));
    if (act.length) put('alerts', 'Alerts', act);
  }
  return {
    key: 'brief', title: 'Willamette · brief ' + pac(now, { weekday: 'short', month: 'short', day: 'numeric' }), message: lines.join('\n'),
    click: (cfg.site || '') + '#/compare?s=' + ALL_DAMS.join(',') + '&r=3d', tags: ['sunrise'], priority: 2, items
  };
}

/*
 * The brief as a file (data/brief/latest.json, one copy a day in data/brief/archive/YYYY-MM-DD.json, 30 days kept),
 * read by the MCP tool get_morning_brief. Contract: { generatedAt (ISO), day (YYYY-MM-DD Pacific), title, text (the
 * phone message), items: [{ section, head, lines[] }], link }. Pure.
 */
function record(m, now) {
  return { generatedAt: new Date(now).toISOString(), day: pacDay(now), title: m.title, text: m.message, items: m.items || [], link: m.click };
}
// Writes latest.json and the day's archive copy; drops archive copies older than keepDays. Returns the paths written.
function save(dir, rec, now, keepDays) {
  const fs = require('fs'), path = require('path'), arc = path.join(dir, 'archive'), body = JSON.stringify(rec, null, 1) + '\n';
  fs.mkdirSync(arc, { recursive: true });
  fs.writeFileSync(path.join(dir, 'latest.json'), body);
  fs.writeFileSync(path.join(arc, rec.day + '.json'), body);
  const cut = pacDay(now - (keepDays || 30) * DAY);
  fs.readdirSync(arc).forEach((f) => { const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(f); if (m && m[1] < cut) fs.unlinkSync(path.join(arc, f)); });
  return [path.join(dir, 'latest.json'), path.join(arc, rec.day + '.json')];
}

// Live data for the brief (only fetched when it is due). Never rejects; failures in errors.
async function gather(H, cfg, now, state, inputs) {
  const fs = require('fs'), path = require('path'), W = require('../js/weather.js'), M = require('../js/minflows.js');
  const d = { out: {}, elev: {}, targets: {}, rain: {}, crests: [], mainstem: null, state }, errors = [];
  for (const p of H.projects) {
    for (const [k, spec, hrs] of [['out', p.series.out, 26], ['elev', p.series.elev, 26]]) {
      try { const s = await H.fetchCwms(spec, now - hrs * HOUR, now); d[k][p.code] = { t: s.t, v: s.v }; } catch (e) { errors.push('brief ' + k + ' ' + p.code + ': ' + e.message); }
    }
  }
  let sched = null;
  try { sched = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'schedule', 'latest.json'), 'utf8')).schedule; } catch (e) { errors.push('brief: no issued schedule'); }
  if (sched) sched.projects.forEach((p) => { if (p.target != null) d.targets[p.code] = p.target; });
  try {
    const w = await W.load();
    Object.keys(w.basins || {}).forEach((c) => { const r = W.summarize(w.basins[c], now); if (r) d.rain[c] = { past24: r.past24, next24: r.next24 }; });
  } catch (e) { errors.push('brief rain: ' + e.message); }
  Object.keys((inputs && inputs.flood) || {}).forEach((id) => { const g = inputs.flood[id]; if (g.peak) d.crests.push({ id, name: g.name, stage: g.peak.stage, units: g.units, t: g.peak.t, category: g.peak.category }); });
  try {
    const j = await H.usgsFetch({ sites: ['14191000', '14174000'], codes: ['00060'], period: 'PT6H' }, 45000), u = H.parseUsgs(j);
    const mm = M.mainstemMin(now, sched && sched.tier ? sched.tier : null), last = (s) => (s && s.flow && s.flow.v.length ? s.flow.v[s.flow.v.length - 1] : null);
    d.mainstem = { salem: { now: last(u['14191000']), min: mm.salemInst }, albany: { now: last(u['14174000']), min: mm.albany } };
  } catch (e) { errors.push('brief mainstem: ' + e.message); }
  return { d, errors };
}

module.exports = { SECTIONS, BRIEF_DEFAULTS, ALL_DAMS, normalizeBrief, due, build, gather, pacDay, record, save };
