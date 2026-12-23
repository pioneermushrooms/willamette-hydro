#!/usr/bin/env node
/*
 * Snapshot of the slowly-changing reference data into data/ref/ (read by js/ref.js when the live APIs are down).
 *
 *   node scripts/snapshot-ref.js            fetch everything, write only items that pass the sanity check and changed
 *   node scripts/snapshot-ref.js --list     print the inventory (keys, sources), fetch nothing
 *
 * Items (see js/ref.js for the file shapes):
 *   ratings  every rating in js/ratings.js allDefs(): CWMS elevation–storage, elevation–area, spillway / outlet (1-D, 2-D);
 *            USGS stage–discharge (exsa) for the gauges listed there (used by the ramps)
 *   levels   CWMS location levels for the 13 projects and the temperature-target locations (js/temptargets.js)
 *   rule     each project's rule curve (<P>.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC), daily, ~13 months back to ~13 ahead
 * Not bundled: live data (pools, flows), forecasts (NWRFC, NWPS, Open-Meteo: they go stale within hours) and
 * constants already in the code (js/data.js projects, js/minflows.js, js/ramps.js rules).
 * An item is replaced only when its fetch succeeds, passes check(), and differs from the saved copy, so an outage or
 * an empty answer never overwrites good data. Run weekly by .github/workflows/refresh-ref.yml (needs CWMS and USGS).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'data', 'ref');
const DAY = 864e5;

const H = require('../js/data.js');
const R = require('../js/ratings.js');
const L = require('../js/cwms-levels.js');
const REF = require('../js/ref.js');

// The inventory: [{ key, kind, id, file, fetch: () => Promise<{ src, data }> }].
function inventory() {
  const items = [];
  R.allDefs().forEach((d) => {
    const id = d.source === 'usgs' ? 'USGS-' + d.site : d.id;
    items.push({ key: 'rating:' + id, kind: 'rating', id: d.id || id, file: REF.ratingFile(d.id || id), def: d });
  });
  const TT = require('../js/temptargets.js'), locs = [];
  H.projects.forEach((p) => locs.push(p.code));
  Object.keys(TT.DAMS).forEach((c) => TT.locations(c).forEach((l) => { if (locs.indexOf(l) < 0) locs.push(l); }));
  locs.forEach((l) => items.push({ key: 'levels:' + l, kind: 'levels', id: l, file: REF.levelsFile(l) }));
  H.projects.forEach((p) => items.push({ key: 'rule:' + p.code, kind: 'rule', id: p.series.rule.name, code: p.code, file: REF.ruleFile(p.code) }));
  // Other basins (js/basins/*.js): each project's elevation–storage rating, location levels and rule curve.
  require('../js/basins/rogue.js').projects.forEach((p) => {
    const rid = p.code + '.Elev-Forebay;Stor.Standard.CENWP';
    items.push({ key: 'rating:' + rid, kind: 'rating', id: rid, file: REF.ratingFile(rid), def: { source: 'cwms', id: rid, group: 'storage', code: p.code } });
    items.push({ key: 'levels:' + p.code, kind: 'levels', id: p.code, file: REF.levelsFile(p.code) });
    items.push({ key: 'rule:' + p.code, kind: 'rule', id: p.series.rule.name, code: p.code, file: REF.ruleFile(p.code) });
  });
  return items;
}

async function fetchText(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

async function fetchItem(it, now) {
  if (it.kind === 'rating') {
    const d = it.def;
    if (d.source === 'usgs') { const url = R.usgsUrl(d.site); return { src: url, data: R.parseUsgsRdb(await fetchText(url)) }; }
    const url = R.cwmsUrl(d.id);
    return { src: url, data: R.parseCwms(await H.http.fetchJson(url, { headers: { Accept: H.http.cwmsAccept } }, 60000, 3)) };
  }
  if (it.kind === 'levels') {
    const d = await L.fetchProjectLevels(it.id, { force: true });
    if (d.saved) throw new Error('live fetch failed');
    return { src: H.http.cwmsBase + 'levels?office=NWDP&level-id-mask=' + encodeURIComponent(it.id + '.*'), data: { code: d.code, levels: d.levels } };
  }
  const s = await H.fetchCwms({ name: it.id, unit: 'ft' }, now - 400 * DAY, now + 400 * DAY);
  if (s.saved) throw new Error('live fetch failed');
  // Daily: the last value of each UTC day, days counted from the first.
  const t0 = Math.floor(s.t[0] / DAY) * DAY, by = {};
  s.t.forEach((t, i) => { by[Math.round((Math.floor(t / DAY) * DAY - t0) / DAY)] = Math.round(s.v[i] * 100) / 100; });
  const ks = Object.keys(by).map(Number).sort((a, b) => a - b);
  return { src: H.cwmsUrl(it.id, 'ft', now - 400 * DAY, now + 400 * DAY), data: { t0, t: ks, v: ks.map((k) => by[k]) } };
}

// Sanity check before an item may replace the saved copy. Pure (check.js). Returns null when fine, else the reason.
function check(kind, data) {
  if (!data) return 'empty';
  if (kind === 'rating') {
    // 2-D: the widest openings may have one point only (HCR spillway gates at 23 ft).
    if (data.kind === '2d') return data.others && data.others.length >= 2 && data.curves.length === data.others.length && data.curves.every((c) => c.xs.length >= 1 && c.ys.every(isFinite)) &&
      data.curves.filter((c) => c.xs.length >= 2).length >= 2 ? null : '2-D rating too small';
    return data.xs && data.xs.length >= 5 && data.xs.length === data.ys.length && data.ys.every(isFinite) && data.xs.every((x, i) => i === 0 || x >= data.xs[i - 1]) ? null : 'rating too small or unsorted';
  }
  if (kind === 'levels') return data.levels && Object.keys(data.levels).length >= 1 ? null : 'no levels';
  if (kind === 'rule') return data.t && data.t.length >= 300 && data.v.every((v) => isFinite(v) && v > 0) ? null : 'rule curve too short';
  return 'unknown kind';
}

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }

async function main() {
  const items = inventory(), now = Date.now();
  if (process.argv.includes('--list')) { items.forEach((it) => console.log(it.key + '  ' + it.file)); console.log(items.length + ' items'); return; }
  const idxFile = path.join(DIR, 'index.json'), idx = readJson(idxFile) || { items: {} };
  let changed = 0, kept = 0, failed = 0;
  for (const it of items) {
    const file = path.join(DIR, it.file), old = readJson(file);
    let got = null, why = null;
    try { got = await fetchItem(it, now); why = check(it.kind, got.data); } catch (e) { why = e.message; }
    if (why) { failed++; console.log('kept ' + it.key + ' (' + why + ')' + (old ? '' : ' — NO saved copy')); continue; }
    const body = JSON.stringify(got.data);
    if (old && JSON.stringify(old.data) === body) { kept++; continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ id: it.id, src: got.src, fetchedAt: now, data: got.data }) + '\n');
    changed++;
    console.log((old ? 'updated ' : 'added ') + it.key);
  }
  // Index: every saved file, with its size (raw and gzipped).
  const out = { note: 'Saved reference data (scripts/snapshot-ref.js); used by js/ref.js only when the live API and the browser cache fail.', items: {} };
  items.forEach((it) => {
    const f = path.join(DIR, it.file), j = readJson(f);
    if (!j) return;
    const raw = fs.readFileSync(f);
    out.items[it.key] = { kind: it.kind, id: j.id, src: j.src, fetchedAt: j.fetchedAt, file: it.file, bytes: raw.length, gz: zlib.gzipSync(raw).length };
  });
  if (changed || JSON.stringify(Object.keys(out.items)) !== JSON.stringify(Object.keys(idx.items || {}))) fs.writeFileSync(idxFile, JSON.stringify(out, null, 1) + '\n');
  const sum = (k) => Object.keys(out.items).filter((x) => x.indexOf(k) === 0).reduce((a, x) => [a[0] + out.items[x].bytes, a[1] + out.items[x].gz, a[2] + 1], [0, 0, 0]);
  ['rating:', 'levels:', 'rule:'].forEach((k) => { const s = sum(k); console.log(k + ' ' + s[2] + ' files, ' + (s[0] / 1024).toFixed(0) + ' KB (' + (s[1] / 1024).toFixed(0) + ' KB gzipped)'); });
  console.log(changed + ' changed, ' + kept + ' unchanged, ' + failed + ' not refreshed');
}

if (require.main === module) main().catch((e) => { console.log('snapshot failed: ' + e.message); process.exitCode = 1; });
module.exports = { inventory, check };
