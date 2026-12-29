/*
 * Test data for the checks that read the live snapshot (data/glance.json, data/rogue/glance.json): the live copy when it
 * has USACE flows, else a pinned healthy copy (test/fixtures/, taken 2026-12-29 05:08 UTC, before that day's CWMS outage).
 * The same assertions run either way; only the input changes, so CI stays meaningful while USACE is down.
 *   readLocal(rel)  drop-in for mcp/lib/source.js createSource({ readLocal }): JSON of data/<rel>, glance files swapped
 *   glance(rel)     the snapshot to use for rel ('data/glance.json' | 'data/rogue/glance.json')
 *   usedFixture()   which files fell back (for the check log)
 */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const FIX = { 'data/glance.json': 'test/fixtures/glance.json', 'data/rogue/glance.json': 'test/fixtures/rogue-glance.json' };
const used = new Set();
// A snapshot is usable when at least one dam has both inflow and outflow (no USACE feed: every dam null).
function healthy(g) { return !!(g && Array.isArray(g.dams) && g.dams.some((d) => d.inflow != null && d.outflow != null)); }
function readJson(rel) { return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')); }
function glance(rel) {
  let live = null;
  try { live = readJson(rel); } catch (e) { live = null; }
  if (healthy(live) || !FIX[rel]) return live;
  used.add(rel);
  return readJson(FIX[rel]);
}
function readLocal(rel) { return FIX[rel] ? glance(rel) : readJson(rel); }
module.exports = { glance, readLocal, healthy, usedFixture: () => Array.from(used), FIX };
