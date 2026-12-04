#!/usr/bin/env node
/*
 * Phone alerts through ntfy (https://ntfy.sh): run every 15 min by .github/workflows/alerts.yml.
 *
 *   node scripts/alerts.js                     evaluate live data; post to ntfy when NTFY_TOPIC is set, else print (dry run)
 *   node scripts/alerts.js --dry-run           print, never post, never save state
 *   node scripts/alerts.js --fixture <file>    evaluate a saved input file instead of live data (implies --dry-run)
 *   node scripts/alerts.js --now <ISO time>    evaluate as of that time
 *
 * Alerts (thresholds in data/alerts/config.json):
 *   release  USACE reported outflow at a project changes by ≥ pct (of the earlier value) and ≥ cfs between hourly
 *            values. Steps within `lookbackHours` not yet alerted are joined into one message (first → last value);
 *            after an alert the project stays quiet for `quietHours`.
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

// Steps between consecutive hourly values that pass both thresholds, newer than `after`. Pure.
function releaseSteps(s, cfg, now, after) {
  const pts = hourly(s, now - (cfg.lookbackHours + 1) * HOUR, now), out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = Math.abs(b.v - a.v);
    if (b.t - a.t !== HOUR || b.t <= (after || 0) || b.t < now - cfg.lookbackHours * HOUR) continue;
    if (d >= cfg.cfs && d >= cfg.pct * Math.abs(a.v)) out.push({ t: b.t, from: a.v, to: b.v });
  }
  return out;
}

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
 * The alerts due now. inputs: { release: { CODE: {t, v} }, rain: { CODE: { next24, next72 } },
 *   flood: { stationId: { name, units, peak: { t, stage, category } | null } } }.
 * names: { CODE or stationId: { name, id } }. Returns { msgs: [{ key, title, message, click, tags, priority }], state }.
 * Pure (check.js): state is copied, never changed in place.
 */
function evaluate(inputs, state0, cfg, now, names, area) {
  const state = JSON.parse(JSON.stringify(state0 || {})), msgs = [], site = cfg.site || '';
  const link = (k) => site + '#/overview' + (names[k] && names[k].id ? '/' + names[k].id : '');
  const nm = (k) => (names[k] && names[k].name) || k;

  Object.keys((inputs && inputs.release) || {}).sort().forEach((code) => {
    const key = 'release:' + code, st = state[key] || {};
    const steps = releaseSteps(inputs.release[code], cfg.release, now, st.t);
    if (!steps.length) return;
    if (st.at && now - st.at < cfg.release.quietHours * HOUR) return;
    const first = steps[0], last = steps[steps.length - 1], up = last.to > first.from;
    msgs.push({ key, title: nm(code) + ' release ' + (up ? 'up' : 'down'), message: nm(code) + ' release ' + fmtNum(first.from) + ' → ' + fmtNum(last.to) + ' cfs (' + hhmm(last.t) + ')',
      click: link(code), tags: [up ? 'arrow_up' : 'arrow_down'], priority: 3 });
    state[key] = { t: last.t, at: now, from: Math.round(first.from), to: Math.round(last.to) };
  });

  const rc = cfg.rain;
  Object.keys(rc.basins).forEach((basin) => {
    const key = 'rain:' + basin, st = state[key] || {}, r = basinRain(rc.basins[basin], inputs && inputs.rain, area);
    if (!r) return;
    const hit = r.next24 >= rc.in24 || r.next72 >= rc.in72;
    if (hit && !st.active) {
      msgs.push({ key, title: 'Heavy rain ahead: ' + basin, message: r.next24.toFixed(1) + ' in next 24 h · ' + r.next72.toFixed(1) + ' in next 72 h (basin average)',
        click: link(rc.basins[basin][0]), tags: ['cloud_with_rain'], priority: 3 });
      state[key] = { active: true, at: now, next24: +r.next24.toFixed(2), next72: +r.next72.toFixed(2) };
    } else if (st.active && r.next24 < rc.in24 * rc.rearmFrac && r.next72 < rc.in72 * rc.rearmFrac) {
      state[key] = { active: false, at: st.at };
    }
  });

  const min = RANK[cfg.flood.category] || 1;
  Object.keys((inputs && inputs.flood) || {}).sort().forEach((id) => {
    const key = 'flood:' + id, st = state[key] || {}, g = inputs.flood[id], p = g && g.peak;
    const rank = p && p.category ? RANK[p.category] || 0 : 0;
    if (rank >= min && rank > (RANK[st.cat] || 0)) {
      msgs.push({ key, title: 'Flood forecast: ' + (g.name || nm(id)), message: CAT_LABEL[p.category] + ' forecast, ' + p.stage.toFixed(1) + ' ' + (g.units || 'ft') + ' crest ' + dayHhmm(p.t),
        click: link(id), tags: ['warning'], priority: rank >= 2 ? 4 : 3 });
      state[key] = { cat: p.category, at: now, stage: p.stage };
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
  // One project at a time (13 requests at once are refused now and then), one more try after a pause.
  for (const p of H.projects) {
    for (let k = 0; k < 2; k++) {
      try { const s = await H.fetchCwms(p.series.out, now - (cfg.release.lookbackHours + 2) * HOUR, now); inputs.release[p.code] = { t: s.t, v: s.v }; break; }
      catch (e) { if (k) errors.push('release ' + p.code + ': ' + e.message); else await new Promise((r) => setTimeout(r, 3000)); }
    }
  }
  try {
    const w = await W.load({ force: true });
    if (w.error) errors.push('rain: ' + w.error);
    Object.keys(w.basins || {}).forEach((c) => { const r = W.summarize(w.basins[c], now); if (r) inputs.rain[c] = { next24: r.next24, next72: r.next72 }; });
  } catch (e) { errors.push('rain: ' + e.message); }
  try {
    const all = await N.loadAll({ force: true });
    Object.keys(all).forEach((id) => {
      const x = all[id];
      if (x.error) errors.push('flood ' + id + ': ' + x.error);
      if (!x.gauge) return;
      inputs.flood[id] = { name: x.gauge.name || id, units: x.gauge.stageUnits, peak: N.forecastPeak(x.gauge, now, cfg.flood.days) };
    });
  } catch (e) { errors.push('flood: ' + e.message); }
  return { inputs, errors };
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
  const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
  const H = require('../js/data.js'), W = require('../js/weather.js');
  let inputs, errors = [];
  if (fixture) inputs = JSON.parse(fs.readFileSync(fixture, 'utf8')).inputs;
  else ({ inputs, errors } = await gather(H, cfg, now));
  errors.forEach((e) => console.log('warning: ' + e));
  const cnt = (o) => Object.keys(o || {}).length;
  console.log('inputs: release ' + cnt(inputs.release) + ' projects, rain ' + cnt(inputs.rain) + ' projects, flood ' + cnt(inputs.flood) + ' gauges');
  const r = evaluate(inputs, state, cfg, now, namesFrom(H), W.localArea);
  console.log((dry ? '[dry run] ' : '') + r.msgs.length + ' alert(s) at ' + new Date(now).toISOString());
  const sent = Object.assign({}, state);
  for (const m of r.msgs) {
    console.log('  ' + m.title + ' | ' + m.message + ' | ' + m.click);
    if (dry) continue;
    try { await post(m, topic); sent[m.key] = r.state[m.key]; } catch (e) { console.log('warning: not sent (' + e.message + '): ' + m.key); }
  }
  if (dry) return;
  // Keep re-arm changes, and the state of alerts actually delivered (a failed post is retried next run).
  Object.keys(r.state).forEach((k) => { if (!r.msgs.some((m) => m.key === k)) sent[k] = r.state[k]; });
  const sorted = {}; Object.keys(sent).sort().forEach((k) => { sorted[k] = sent[k]; });
  const out = JSON.stringify(sorted, null, 1) + '\n';
  if (out !== JSON.stringify(state, null, 1) + '\n') fs.writeFileSync(STATE, out);
}

if (require.main === module) main().catch((e) => { console.log('alerts failed: ' + e.message); process.exitCode = 1; });
module.exports = { hourly, releaseSteps, basinRain, evaluate, namesFrom, gather, RANK };
