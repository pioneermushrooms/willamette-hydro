#!/usr/bin/env node
/*
 * Backtest of the mass-balance calibration (js/massbal.js) on the 12-year schedule inputs (data/scorecards/inputs/
 * <year>.json.gz: pool, release and computed inflow as 6-hour means, the CWMS elevation–storage rating) -> stdout
 * and data/massbal/backtest.json.
 *
 * Each day at 00:00 UTC, per storage dam: the pool L days ahead (1 / 3 / 7) projected
 *   held   at "current flows" (the last 24-h mean reported inflow − outflow held, as time_to_target does), raw and with
 *          the calibration offset of the last 3 / 7 / 14 days;
 *   came   with the reported flows that actually came (isolates the bias of the reported flows), raw and calibrated;
 *   recess inflow receding from the last 24-h mean toward the 7-day low (time constant 48 / 96 / 168 h), outflow held;
 * scored as the mean absolute error of the pool (ft) against the pool that came.
 *
 *   node scripts/massbal-backtest.js [--years 2015-2026] [--stdout]
 */
'use strict';
const fs = require('fs'), path = require('path');
const MB = require('../js/massbal.js'), BT = require('./schedule-backtest.js'), FX = require('./schedule-fixture.js'), D = require('../js/drawdown.js');
const HOUR = 3600e3, DAY = 24 * HOUR, AF = 3600 / 43560;
const DAMS = ['HCR', 'LOP', 'FAL', 'CGR', 'BLU', 'FRN', 'COT', 'DOR', 'DET', 'GPR', 'FOS'];
const LEADS = [1, 3, 7], WINDOWS = [3, 7, 14], RECESS = [48, 96, 168];
const argv = process.argv.slice(2), yi = argv.indexOf('--years'), [Y0, Y1] = (yi >= 0 ? argv[yi + 1] : '2015-2026').split('-').map(Number);

function main() {
  const acc = {};   // code -> lead -> key -> [abs err ft]
  const add = (c, L, k, e) => { const a = acc[c] || (acc[c] = {}), b = a[L] || (a[L] = {}); (b[k] = b[k] || []).push(Math.abs(e)); };
  for (let y = Y0; y <= Y1; y++) {
    const f = path.join(__dirname, '..', 'data', 'scorecards', 'inputs', y + '.json.gz');
    if (!fs.existsSync(f)) continue;
    const inp = BT.fromDoc(FX.load(f));
    DAMS.forEach((c) => {
      const x = inp.data[c];
      if (!x || !x.rating || !x.elev || !x.elev.t.length) return;
      const rt = D.makeRating(x.rating.xs, x.rating.ys), stor = (e) => rt.stor(e), elev = (s) => rt.elev(Math.max(rt.storMin, Math.min(rt.storMax, s)));
      const t0s = x.elev.t[0], t1s = x.elev.t[x.elev.t.length - 1];
      for (let t0 = Math.ceil((t0s + 15 * DAY) / DAY) * DAY; t0 + 7 * DAY <= t1s; t0 += DAY) {
        const E0 = MB.at(x.elev, t0), qi = MB.meanOver(x.inflow, t0 - DAY, t0), qo = MB.meanOver(x.out, t0 - DAY, t0);
        if (E0 == null || qi == null || qo == null) continue;
        let S0; try { S0 = stor(E0); } catch (e) { continue; }
        const cal = {}; WINDOWS.forEach((w) => { cal[w] = MB.calibrate({ pool: x.elev, inflow: x.inflow, outflow: x.out, stor, now: t0, days: w }); });
        LEADS.forEach((L) => {
          const E1 = MB.at(x.elev, t0 + L * DAY);
          if (E1 == null) return;
          const proj = (net) => { try { return elev(S0 + net * L * 24 * AF); } catch (e) { return null; } };
          const ci = MB.meanOver(x.inflow, t0, t0 + L * DAY), co = MB.meanOver(x.out, t0, t0 + L * DAY);
          const eh = proj(qi - qo); if (eh == null) return;
          add(c, L, 'heldRaw', eh - E1);
          if (ci != null && co != null) add(c, L, 'cameRaw', proj(ci - co) - E1);
          // inflow receding toward the 7-day low (base) with time constant K h, outflow held: mean inflow over the L days
          const base = (() => { let lo = null; for (let d = 1; d <= 7; d++) { const m = MB.meanOver(x.inflow, t0 - d * DAY, t0 - (d - 1) * DAY); if (m != null && (lo == null || m < lo)) lo = m; } return lo; })();
          if (base != null) RECESS.forEach((K) => { const Th = L * 24, mi = qi > base ? base + (qi - base) * K / Th * (1 - Math.exp(-Th / K)) : qi; add(c, L, 'recess' + K, proj(mi - qo) - E1); if (qi > 2 * base) add(c, L, 'stormRecess' + K, proj(mi - qo) - E1); });
          if (base != null && qi > 2 * base) { add(c, L, 'stormHeld', eh - E1); if (cal[7]) add(c, L, 'stormCal7', proj(MB.apply(qi - qo, cal[7])) - E1); }   // after a storm (inflow > 2 x the 7-day low)
          WINDOWS.forEach((w) => {
            if (!cal[w]) return;
            add(c, L, 'held' + w, proj(MB.apply(qi - qo, cal[w])) - E1);
            if (ci != null && co != null) add(c, L, 'came' + w, proj(MB.apply(ci - co, cal[w])) - E1);
          });
        });
      }
    });
  }
  const mean = (a) => (a && a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length * 100) / 100 : null);
  const out = { generated: new Date().toISOString(), years: Y0 + '-' + Y1, leads: LEADS, windows: WINDOWS, note: 'Pool MAE (ft) L days ahead: held = last-24-h reported net held (time_to_target), came = reported flows that came; raw vs calibrated with the last w days (js/massbal.js).', projects: {} };
  DAMS.forEach((c) => {
    if (!acc[c]) return;
    out.projects[c] = {};
    LEADS.forEach((L) => { const b = acc[c][L] || {}, r = { n: (b.heldRaw || []).length }; Object.keys(b).forEach((k) => { r[k] = mean(b[k]); }); out.projects[c][L] = r; });
    console.log(c.padEnd(4) + LEADS.map((L) => { const r = out.projects[c][L], b = acc[c][L] || {}; return L + 'd STORM n' + ((b.stormHeld || []).length) + ' held ' + r.stormHeld + ' cal7 ' + r.stormCal7 + ' recess ' + RECESS.map((K) => r['stormRecess' + K]).join('/'); }).join(' | '));
  });
  if (argv.indexOf('--stdout') < 0) { const d = path.join(__dirname, '..', 'data', 'massbal'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'backtest.json'), JSON.stringify(out) + '\n'); }
}
if (require.main === module) main();
