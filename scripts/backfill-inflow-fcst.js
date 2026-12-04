#!/usr/bin/env node
/*
 * Backfill of past NWRFC reservoir inflow forecasts from NWRFC's verification tables.
 *
 *   node scripts/backfill-inflow-fcst.js <verify.json.gz>   merge reconstructed issuances into data/inflowfc-archive
 *
 * NWRFC keeps no archive of past forecast series, but its per-station verification table
 *   https://www.nwrfc.noaa.gov/verification/verify_table.cgi?id=<LID>&type=DISCHARGE&sdate=YYYY-MM-DD&edate=YYYY-MM-DD
 * lists every issuance ("Forecast Time (GMT)") with the forecast error (cfs) at lead times 6, 12, … 240 h. So
 *   forecast(issue + lead) = observed(issue + lead) + error(lead)
 * with "observed" = the inflow NWRFC verifies against. That is checked against the live archive below (see SIGN / OBS
 * in check.js): the reconstructed values match the forecasts copied live for the same issuances.
 * Observed inflow = USACE CWMS computed inflow (<P>.Flow-In…, 6-hour means centred on the lead time).
 *
 * Input file (fetched by a GitHub Actions job, since nwrfc.noaa.gov and CWMS have no CORS):
 *   { verify: { <code>: { lid, unit, leads: [6, 12, …], rows: [{ t: 'YYYY-MM-DD HH:MM:SS' (GMT), e: [cfs|null …] }] } },
 *     inflow: { <code>: { t0, t: [minutes from t0], v: [cfs] } } }
 * Output: the same line format as scripts/archive-inflow-fcst.js plus "src": "verify". A live copy of the same
 * issuance always wins: per project only issuances before the first live copy are added.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const AR = require('./archive-inflow-fcst.js');

const HOUR = 3600e3;

// 'YYYY-MM-DD HH:MM[:SS]' (GMT) -> ms
function gmt(s) { const m = /(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]) : null; }

// Value of a {t, v} series at t (linear between points no more than 7 h apart), or null.
function at(s, t) {
  if (!s || !s.t || !s.t.length || t < s.t[0] || t > s.t[s.t.length - 1]) return null;
  let lo = 0, hi = s.t.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
  if (s.t[lo] === t) return s.v[lo];
  if (s.t[hi] - s.t[lo] > 7 * HOUR) return null;
  return s.v[lo] + (s.v[hi] - s.v[lo]) * (t - s.t[lo]) / (s.t[hi] - s.t[lo]);
}

/*
 * Archive lines for one project. v = verify[code]; obs = observed inflow {t, v} (ms). sign: +1 when the table's error
 * is forecast − observed (NWRFC convention, checked), −1 otherwise. Leads without an observation or an error are
 * left out; an issuance needs at least `minLeads` points (default 10).
 */
function reconstruct(code, v, obs, sign, minLeads) {
  const out = [];
  (v.rows || []).forEach((r) => {
    const i = gmt(r.t);
    if (i == null) return;
    const f = [];
    v.leads.forEach((lead, k) => {
      const e = r.e[k], o = at(obs, i + lead * HOUR);
      if (e == null || o == null) return;
      f.push([lead, Math.max(0, Math.round(o + (sign || 1) * e))]);
    });
    if (f.length >= (minLeads || 10)) out.push({ c: code, lid: v.lid, i: new Date(i).toISOString().replace('.000Z', 'Z'), f, src: 'verify' });
  });
  return out;
}

// Merge reconstructed lines into the month files. The live copies win: per project, only issuances before the first
// live (copied, no src) issuance are added, and none that is already stored (same project and issue minute).
// Returns the number added.
function merge(lines, dir) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d\.jsonl\.gz$/.test(f)) : [], first = {}, have = {};
  files.forEach((f) => AR.readLines(path.join(dir, f)).forEach((l) => {
    have[l.c + ' ' + l.i.slice(0, 16)] = 1;
    if (!l.src && (!first[l.c] || l.i < first[l.c])) first[l.c] = l.i;
  }));
  const byMonth = {};
  lines.forEach((l) => {
    if ((first[l.c] && l.i >= first[l.c]) || have[l.c + ' ' + l.i.slice(0, 16)]) return;
    have[l.c + ' ' + l.i.slice(0, 16)] = 1;
    (byMonth[l.i.slice(0, 7)] = byMonth[l.i.slice(0, 7)] || []).push(l);
  });
  let added = 0;
  Object.keys(byMonth).sort().forEach((m) => {
    const file = path.join(dir, m + '.jsonl.gz');
    const all = AR.readLines(file).concat(byMonth[m]).sort((a, b) => (a.i < b.i ? -1 : a.i > b.i ? 1 : a.c < b.c ? -1 : 1));
    fs.writeFileSync(file, zlib.gzipSync(all.map((l) => JSON.stringify(l)).join('\n') + '\n', { level: 9 }));
    added += byMonth[m].length;
  });
  return added;
}

function main() {
  const src = process.argv[2];
  if (!src) { console.log('usage: node scripts/backfill-inflow-fcst.js <verify.json.gz>'); return; }
  const raw = fs.readFileSync(src), y = JSON.parse((/\.gz$/.test(src) ? zlib.gunzipSync(raw) : raw).toString());
  const lines = [];
  Object.keys(y.verify || {}).forEach((code) => {
    const io = y.inflow && y.inflow[code];
    if (!io) { console.log(code + ': no observed inflow, skipped'); return; }
    const obs = { t: io.t.map((m) => io.t0 + m * 60000), v: io.v };
    const ls = reconstruct(code, y.verify[code], obs, +1);
    console.log(code + ': ' + ls.length + ' issuances reconstructed');
    lines.push(...ls);
  });
  fs.mkdirSync(AR.DIR, { recursive: true });
  console.log('added ' + merge(lines, AR.DIR) + ' issuance(s) to ' + AR.DIR);
}

if (require.main === module) main();
module.exports = { gmt, at, reconstruct, merge };
