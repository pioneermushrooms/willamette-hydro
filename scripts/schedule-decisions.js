/*
 * Decision log of the live schedule (data/schedule/decisions.json, rolling KEEP_DAYS): for each issue and revision, per
 * project, the inputs that drove the release decision, and after the fact how they turned out.
 *
 *   record(kind, sched, inp, now, codes)   kind 'issue' | 'revision'; codes: the projects revised (all for an issue)
 *   score(snap, H, now)                     scores entries whose 72-h window has passed, from the live snapshot's inflow
 *
 * An entry (one project, one issue / revision):
 *   { id, kind, date, at (ISO), t0, code, name,
 *     decision: { Q0, release24, change24, release72 (mean planned release, first 72 h), target, targetWhy, pool, reasons[≤3] },
 *     inflow:   { src (what the plan assumed), nwrfcIssued (ISO | null), cycle (nwrfcIssued in ms = Date.parse of the archive issue time i; join key with data/fcst-log), mean72 (cfs), vol72af },
 *     rain:     { src, fetchedAt (ISO), cycle (data/weather/models.json latestRun, ms), next72in (basin rain forecast, in) } | null,
 *     score:    null | { at, actual72 (cfs), error72 (assumed − actual, cfs), errorPct, hindsightRelease72, releaseDelta72,
 *                        overForecast, releasedForRainThatDidNotCome, underForecast } }
 * hindsightRelease72: the mean release over the same 72 h that would have ended at the planned pool with the inflow that
 * came (release72 + actual − assumed, never under the minimum): a mass-balance hindsight, not a full re-plan.
 * releasedForRainThatDidNotCome: the plan raised the release over 72 h (release72 > Q0 by the flow band) on an inflow
 * forecast that ran high (assumed > actual by max(15 %, 200 cfs)).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'schedule', 'decisions.json');
const HOUR = 3600e3, DAY = 24 * HOUR, KEEP_DAYS = 120, AF = 3600 / 43560;

function load(file) { try { return JSON.parse(fs.readFileSync(file || FILE, 'utf8')); } catch (e) { return { note: NOTE, entries: [] }; } }
function save(doc, file) {
  const cut = Date.now() - KEEP_DAYS * DAY;
  doc.entries = doc.entries.filter((e) => e.t0 >= cut);
  doc.note = NOTE; doc.updated = new Date().toISOString();
  fs.writeFileSync(file || FILE, JSON.stringify(doc, null, 1) + '\n');
}
const NOTE = 'Decision log of the live schedule (scripts/schedule-decisions.js): per issue / revision and project, what drove the release decision (inflow assumed and its source, rain forecast) and, once 72 h have passed, how the assumed inflow compared with what came and the release that would have ended at the planned pool with it (mass balance, not a re-plan). Rolling ' + KEEP_DAYS + ' days.';

// Join key with data/fcst-log/rain (claude/data-fcst-log): the newest weather-model init in data/weather/models.json
// (`latestRun`, ms) when the decision was recorded.
const MODELS = path.join(__dirname, '..', 'data', 'weather', 'models.json');
function rainCycle() { try { const m = JSON.parse(fs.readFileSync(MODELS, 'utf8')); return m.latestRun != null ? m.latestRun : null; } catch (e) { return null; } }

const iso = (t) => (t == null || !isFinite(t) ? null : new Date(t).toISOString());

function record(kind, sched, inp, now, codes, file) {
  const doc = load(file), date = new Date(now - 8 * HOUR).toISOString().slice(0, 10), cycle = rainCycle();
  (sched.projects || []).forEach((p) => {
    if (p.error || p.stale || (codes && codes.indexOf(p.code) < 0)) return;
    const ip = (inp && inp.projects && inp.projects[p.code]) || {}, t0 = p.t0 != null ? p.t0 : sched.t0;
    const id = date + ':' + kind + ':' + p.code + ':' + t0;
    if (doc.entries.some((e) => e.id === id)) return;
    doc.entries.push({
      id, kind, date, at: iso(now), t0, code: p.code, name: p.name,
      decision: { Q0: p.Q0 != null ? Math.round(p.Q0) : null, release24: p.release24, change24: p.Q0 != null && p.release24 != null ? Math.round(p.release24 - p.Q0) : null, release72: p.release72 != null ? p.release72 : null,
        target: p.target != null ? Math.round(p.target * 10) / 10 : null, targetWhy: p.targetWhy || null, pool: p.pool != null ? Math.round(p.pool * 10) / 10 : null, reasons: (p.reasons || []).slice(0, 3) },
      inflow: { src: p.inflowSrc || null, nwrfcIssued: ip.fc && ip.fc.issued ? iso(ip.fc.issued) : null, cycle: ip.fc && ip.fc.issued ? +new Date(ip.fc.issued) : null, mean72: p.inflow72 != null ? p.inflow72 : null, vol72af: p.inflow72 != null ? Math.round(p.inflow72 * 72 * AF) : null },
      rain: ip.rainInfo ? { src: ip.rainInfo.src, fetchedAt: iso(ip.rainInfo.fetchedAt), cycle: cycle, next72in: ip.rainInfo.next72in } : null,
      score: null
    });
  });
  save(doc, file);
  return doc;
}

// Mean of a { t, v } series over [a, b) (at least 60 % of the hours present), or null.
function meanOver(s, a, b) {
  if (!s || !s.t) return null;
  let sum = 0, n = 0;
  for (let i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] < b && s.v[i] != null && isFinite(s.v[i])) { sum += s.v[i]; n++; }
  const span = (b - a) / HOUR, step = s.t.length > 1 ? Math.max(0.25, (s.t[s.t.length - 1] - s.t[0]) / (s.t.length - 1) / HOUR) : 1;
  return n && n * step >= 0.6 * span ? sum / n : null;
}

function scoreEntry(e, actual, minFloor) {
  if (actual == null || e.inflow.mean72 == null) return null;
  const err = e.inflow.mean72 - actual, d = e.decision, band = Math.max(200, 0.15 * Math.max(d.Q0 || 0, d.release72 || 0));
  const over = err > Math.max(200, 0.15 * actual), under = -err > Math.max(200, 0.15 * actual);
  const hind = d.release72 != null ? Math.max(minFloor || 0, Math.round(d.release72 + actual - e.inflow.mean72)) : null;
  return { at: new Date().toISOString(), actual72: Math.round(actual), error72: Math.round(err), errorPct: actual > 0 ? Math.round(err / actual * 100) : null,
    hindsightRelease72: hind, releaseDelta72: hind != null && d.release72 != null ? hind - d.release72 : null,
    overForecast: over, underForecast: under, releasedForRainThatDidNotCome: over && d.release72 != null && d.Q0 != null && d.release72 - d.Q0 > band };
}

function score(snap, H, now) {
  const doc = load(), byCode = {};
  (H.projects || []).forEach((p) => { byCode[p.code] = p; });
  let n = 0;
  doc.entries.forEach((e) => {
    if (e.score || e.t0 + 72 * HOUR > now) return;
    const p = byCode[e.code], d = p && snap.projects[p.id];
    if (!d) return;
    const actual = meanOver(d.inflow, e.t0, e.t0 + 72 * HOUR);
    const s = scoreEntry(e, actual, null);
    if (s) { e.score = s; n++; }
  });
  if (n) save(doc);
  return n;
}

module.exports = { record, score, scoreEntry, meanOver, load, FILE, KEEP_DAYS };
