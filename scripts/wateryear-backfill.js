#!/usr/bin/env node
/*
 * Past conservation-season (water-year) designations -> data/schedule/wateryear.json.
 *
 *   node scripts/wateryear-backfill.js POOLS.jsonl
 *     POOLS.jsonl  one line per year { y, CODE: { v: [pool ft at 12:00 PST, 10..20 May] } } for the 11 storage
 *                  reservoirs (CWMS <CODE>.Elev-Forebay.Inst.0.0.MIXED-REV, fetched through a temporary probe workflow;
 *                  each value is the mean of the readings within ±12 h).
 *
 * Each year: js/wateryear.js system storage (today's elevation–storage tables and rule-curve ranges, from the
 * backtest fixture) averaged over 10–20 May, then designated (deficit / insufficient / adequate / abundant). Years with
 * fewer than 10 reservoirs on record are left out (CWMS has all 11 from 1975; Blue River is missing in 1981).
 * The designation system itself dates from the 2008 BiOp: earlier years are what the same rule would have said.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const WY = require('../js/wateryear.js');
const D = require('../js/drawdown.js');
const BT = require('./schedule-backtest.js');
const FX = require('./schedule-fixture.js');

const OUT = path.join(__dirname, '..', 'data', 'schedule', 'wateryear.json');

function ratings() {
  const inp = BT.fromDoc(FX.load()), rt = {};
  Object.keys(WY.RULE_RANGE).forEach((c) => { const r = inp.data[c].rating; rt[c] = D.makeRating(r.xs, r.ys); });
  return rt;
}

// rows: [{ y, CODE: { v[] } }] -> { YEAR: { designation, af, n } }
function backfill(rows, rt) {
  const years = {};
  rows.forEach((r) => {
    let sum = 0, k = 0, nMin = Infinity;
    for (let i = 0; i < 11; i++) {
      const p = {};
      Object.keys(WY.RULE_RANGE).forEach((c) => { const v = r[c] && r[c].v && r[c].v[i]; if (v != null) p[c] = { rt: rt[c], pool: v }; });
      const s = WY.systemStorage(p);
      if (!s.n) continue;
      sum += s.af; k++; nMin = Math.min(nMin, s.n);
    }
    if (!k || nMin < 10) return;
    const af = sum / k;
    years[r.y] = { designation: WY.designate(af), af: Math.round(af), n: nMin };
  });
  return years;
}

if (require.main === module) {
  const rows = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const years = backfill(rows, ratings());
  const doc = { updated: new Date().toISOString().slice(0, 10), src: WY.SRC,
    method: 'Mean system storage 10–20 May from the CWMS forebay elevations of the 11 storage reservoirs, through today’s elevation–storage tables; years with all 11 reservoirs (1981: 10, Blue River missing). The designation system dates from the 2008 BiOp; earlier years apply the same thresholds retrospectively.',
    years };
  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + '\n');
  const ys = Object.keys(years), cnt = {};
  ys.forEach((y) => { cnt[years[y].designation] = (cnt[years[y].designation] || 0) + 1; });
  console.log('wrote ' + OUT + ': ' + ys[0] + '–' + ys[ys.length - 1] + ' ' + JSON.stringify(cnt));
}
module.exports = { backfill, ratings, OUT };
