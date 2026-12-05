/*
 * Willamette conservation-season (water-year) designation.
 *
 * Source: WVS O&M Final SEIS (2025) Appendix A, measure for 2008 BiOp RPA 2.3: "The USACE designates the conservation
 * season as abundant, adequate, insufficient, or deficit … based on the forecast system-wide storage for a 10-day
 * period in mid-May"; operational flow targets at Salem are set on April 1. Table 2-12 (system-wide storage):
 * < 0.90 MAF deficit, 0.90–1.19 insufficient, 1.20–1.48 adequate, > 1.48 abundant.
 *
 * USACE does not publish the designation as data, and the CWMS system series (Willamette.Stor-FilledCon…,
 * Willamette.%-FullConservation…) are catalogued but publicly empty (checked 2026-12-03). So it is computed here:
 * system storage = the sum over the 11 storage reservoirs of the storage between the rule curve's winter low and the
 * pool (capped at the rule-curve top). Their capacity is 1.60 MAF (authorized 1.59 MAF). Checked on the 2026 record:
 * late July 43% full (reported "less than 48%"); 21 Apr 65% (reported 53%) — an approximation; 10–20 May 2026 mean
 * 1.07 MAF → insufficient (press: "insufficient water year").
 *
 *   final        from 20 May: the mean storage 10–20 May;
 *   provisional  1 Apr – 19 May: storage now projected to mid-May as the same share of the rule-curve storage;
 *   none         1 Nov – 31 Mar (no conservation season: navigation minimums).
 * Mainstem tier for js/minflows.js: deficit / insufficient → 'low', adequate → 'mid', abundant → 'high' (an
 * approximation: the 2024 BiOp tiers are by water-supply forecast).
 *
 * Browser: window.HYDRO.waterYear. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.waterYear = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DAY = 864e5;
  var THRESH = [[1480000, 'abundant'], [1200000, 'adequate'], [900000, 'insufficient'], [0, 'deficit']];
  var TIER = { deficit: 'low', insufficient: 'low', adequate: 'mid', abundant: 'high' };
  // Rule-curve range (winter low – summer top, ft) of the storage reservoirs (CWMS rule curves 2025–26).
  var RULE_RANGE = { HCR: [1448, 1541], LOP: [825, 926], FAL: [728, 830], COT: [750, 790], DOR: [770.5, 832], CGR: [1532, 1690],
    BLU: [1180, 1350], FRN: [353, 373.5], GPR: [922, 1010], FOS: [613, 637], DET: [1450, 1563.5] };
  var SRC = 'WVS Final SEIS (2025) App. A Table 2-12 (2008 BiOp RPA 2.3): mid-May system storage < 0.90 MAF deficit, 0.90–1.19 insufficient, 1.20–1.48 adequate, > 1.48 abundant; storage summed here from the 11 storage reservoirs (USACE does not publish the designation as data)';

  var SRC_LINKS = [{ text: 'WVS Final SEIS (2025) App. A Table 2-12', url: 'https://www.bpa.gov/-/media/Aep/efw/nepa/active/willamette-valley-system-eis/final-supp/WVS_Final_SEIS_Appendix-A.pdf#page=52' }];   // verified 2026-12-05

  function designate(af) { if (af == null || !isFinite(af)) return null; for (var i = 0; i < THRESH.length; i++) if (af >= THRESH[i][0]) return THRESH[i][1]; return 'deficit'; }
  function tier(d) { return TIER[d] || 'mid'; }

  // Conservation storage of one reservoir at elevation e (ac-ft): above the rule-curve low, at most to its top.
  // rt: js/drawdown.js rating { stor(e) }.
  function projectStorage(code, rt, e) {
    var r = RULE_RANGE[code];
    if (!r || !rt || e == null || !isFinite(e)) return null;
    try { var lo = rt.stor(r[0]), cap = rt.stor(r[1]) - lo; return Math.max(0, Math.min(cap, rt.stor(e) - lo)); } catch (err) { return null; }
  }
  function capacity(code, rt) { var r = RULE_RANGE[code]; try { return r && rt ? rt.stor(r[1]) - rt.stor(r[0]) : null; } catch (e) { return null; } }

  /*
   * System storage (ac-ft) from { CODE: { rt, pool } } (or pool elevations given by a function poolAt(code)).
   * -> { af, cap, n (reservoirs counted), share } ; reservoirs without a pool count as missing (n < 11).
   */
  function systemStorage(projects) {
    var af = 0, cap = 0, n = 0;
    Object.keys(RULE_RANGE).forEach(function (c) {
      var p = projects[c]; if (!p || !p.rt) return;
      var s = projectStorage(c, p.rt, p.pool), k = capacity(c, p.rt);
      if (s == null || k == null) return;
      af += s; cap += k; n++;
    });
    return { af: af, cap: cap, n: n, share: cap ? af / cap : null };
  }

  function pdate(t) { var d = new Date(t - 8 * 3600e3); return { y: d.getUTCFullYear(), md: (d.getUTCMonth() + 1) * 100 + d.getUTCDate() }; }

  /*
   * Designation in force at t. storageAt(t) -> ac-ft (system storage at a time, or null); ruleShareAt(t) -> the
   * system storage the rule curves hold at t as a share of capacity (for the provisional projection; optional).
   * -> { designation, tier, af (mid-May storage, actual or projected), status: 'final' | 'provisional' | 'none', year, src, srcLinks }
   */
  function season(t, storageAt, ruleShareAt) {
    var p = pdate(t), y = p.y;
    if (p.md < 401 || p.md > 1031) return { designation: null, tier: 'mid', af: null, status: 'none', year: y, src: 'No conservation season (1 Nov – 31 Mar): navigation minimums apply.', srcLinks: SRC_LINKS };
    var mid = Date.UTC(y, 4, 10, 20), end = Date.UTC(y, 4, 20, 20);
    if (t >= end) {
      var s = 0, k = 0;
      for (var a = mid; a <= end; a += DAY) { var v = storageAt(a); if (v != null) { s += v; k++; } }
      var af = k ? s / k : null, d = designate(af);
      return { designation: d, tier: tier(d), af: af == null ? null : Math.round(af), status: d ? 'final' : 'none', year: y, src: SRC, srcLinks: SRC_LINKS };
    }
    var now = storageAt(t), share = ruleShareAt ? ruleShareAt(t) : null, capTot = 1600000;
    var proj = now == null ? null : share && share > 0.05 ? Math.min(capTot, now / share) : now;
    var dp = designate(proj);
    return { designation: dp, tier: tier(dp), af: proj == null ? null : Math.round(proj), status: dp ? 'provisional' : 'none', year: y, src: SRC + '; before 20 May projected from storage now as a share of the rule-curve storage', srcLinks: SRC_LINKS };
  }

  return { THRESH: THRESH, TIER: TIER, RULE_RANGE: RULE_RANGE, SRC: SRC, SRC_LINKS: SRC_LINKS, designate: designate, tier: tier, projectStorage: projectStorage, capacity: capacity, systemStorage: systemStorage, season: season };
});
