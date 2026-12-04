#!/usr/bin/env node
/*
 * Archive of the NWRFC reservoir inflow forecasts, so the pool forecast can be scored later.
 *
 *   node scripts/archive-inflow-fcst.js              append new issuances from data/inflow-fcst.json
 *   node scripts/archive-inflow-fcst.js --from-git   backfill from every committed version of data/inflow-fcst.json
 *                                                    (git history of origin/main; the bot commits it every ~30 min)
 *
 * Runs after scripts/fetch-inflow-fcst.js in update-bpa.yml (every ~30 min). NWRFC issues a forecast a few times a day;
 * only a new `issued` time per project is stored, once:
 *   data/inflowfc-archive/YYYY-MM.jsonl.gz   one JSON line per issuance (month of the issue time, UTC):
 *        { "c": "LOP", "lid": "LOPO3", "i": "2026-12-03T18:36:00Z", "f": [[hours after issue, cfs], ...] }
 *        f holds the forecast pairs as NWRFC gives them (~6-hourly), cfs rounded to whole numbers.
 *   data/inflowfc-archive/index.json         { "<code>": "<last archived issue time>" } — what is already stored.
 * The month file is rewritten whole each time (it stays small: ~13 projects × ~4 issuances a day × ~40 pairs).
 * NWRFC publishes no archive of past forecast series (checked 2026-12-04: textPlot.cgi and xml.cgi return only the
 * current issuance; the downloads page has no forecast archive). Its per-station verification table,
 * https://www.nwrfc.noaa.gov/verification/verify_table.cgi?id=<LID>&type=DISCHARGE&sdate=YYYY-MM-DD&edate=YYYY-MM-DD,
 * serves past months (~2.5 min a request) but cannot rebuild the forecasts (checked 2026-12-04 against this archive):
 * its cells do not line up with the lead-time columns (half are 0 or a repeated −observed, the rest shifted), so
 * forecast = observed + error does not reproduce the copied forecasts. The archive therefore starts 2026-11-27.
 * The archive was seeded with --from-git from the copies committed since 2026-11-27.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'data', 'inflow-fcst.json');
const DIR = path.join(ROOT, 'data', 'inflowfc-archive');
const HOUR = 3600e3;

function iso(t) { return new Date(t).toISOString().replace('.000Z', 'Z'); }

// One archive line for a project's forecast, or null when it has no issue time or no forecast.
function line(code, p) {
  if (!p || !p.issued || !Array.isArray(p.fcst) || !p.fcst.length) return null;
  const i = Date.parse(p.issued);
  if (!isFinite(i)) return null;
  return { c: code, lid: p.lid || null, i: iso(i), f: p.fcst.filter((x) => isFinite(x[0]) && isFinite(x[1])).map((x) => [Math.round((x[0] - i) / HOUR * 100) / 100, Math.round(x[1])]) };
}

// New lines for the current forecast file, given the index of what is stored. Pure (check.js).
// Returns { lines, index } with the updated index; an issue time not newer than the stored one is skipped.
function newLines(fc, index) {
  const out = [], idx = Object.assign({}, index || {});
  Object.keys((fc && fc.projects) || {}).sort().forEach((code) => {
    const l = line(code, fc.projects[code]);
    if (!l) return;
    if (idx[code] && Date.parse(idx[code]) >= Date.parse(l.i)) return;
    out.push(l); idx[code] = l.i;
  });
  return { lines: out, index: idx };
}

// Decode an archive line back to { code, lid, issued (ms), fcst: [[t ms, cfs], ...] } (for scoring).
function decode(l) {
  const i = Date.parse(l.i);
  return { code: l.c, lid: l.lid, issued: i, fcst: l.f.map((x) => [i + Math.round(x[0] * HOUR), x[1]]) };
}

function monthFile(isoTime) { return path.join(DIR, isoTime.slice(0, 7) + '.jsonl.gz'); }

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n').filter(Boolean).map((s) => JSON.parse(s));
}

function main() {
  const versions = [];
  if (process.argv.includes('--from-git')) {
    const cp = require('child_process'), ref = process.argv[process.argv.indexOf('--from-git') + 1] || 'origin/main';
    const revs = cp.execSync('git log --reverse --format=%H ' + (/^[\w\/.-]+$/.test(ref) ? ref : 'origin/main') + ' -- data/inflow-fcst.json', { cwd: ROOT }).toString().split('\n').filter(Boolean);
    revs.forEach((h) => { try { versions.push(JSON.parse(cp.execSync('git show ' + h + ':data/inflow-fcst.json', { cwd: ROOT, maxBuffer: 1 << 26 }).toString())); } catch (e) { /* skip */ } });
  } else if (fs.existsSync(SRC)) versions.push(JSON.parse(fs.readFileSync(SRC, 'utf8')));
  if (!versions.length) { console.log('no data/inflow-fcst.json'); return 0; }
  fs.mkdirSync(DIR, { recursive: true });
  const idxFile = path.join(DIR, 'index.json');
  let index = fs.existsSync(idxFile) ? JSON.parse(fs.readFileSync(idxFile, 'utf8')) : {}, lines = [];
  versions.forEach((fc) => { const x = newLines(fc, index); index = x.index; lines = lines.concat(x.lines); });
  const r = { lines: lines, index: index };
  if (!r.lines.length) { console.log('no new NWRFC issuance'); return 0; }
  const byMonth = {};
  r.lines.forEach((l) => { const f = monthFile(l.i); (byMonth[f] = byMonth[f] || []).push(l); });
  Object.keys(byMonth).forEach((f) => {
    const all = readLines(f).concat(byMonth[f]);
    fs.writeFileSync(f, zlib.gzipSync(all.map((l) => JSON.stringify(l)).join('\n') + '\n', { level: 9 }));
  });
  fs.writeFileSync(idxFile, JSON.stringify(r.index, null, 1) + '\n');
  console.log('archived ' + r.lines.length + ' issuance(s): ' + r.lines.map((l) => l.c + ' ' + l.i).join(', '));
  return r.lines.length;
}

if (require.main === module) main();
module.exports = { line, newLines, decode, readLines, monthFile, DIR };
