/*
 * Ramping limits below the Willamette dams: how fast each project's release may rise or fall.
 *
 * Sources (verified 2026-12-03):
 *   - NMFS 2024 Willamette Valley System Biological Opinion (WCRO-2023-00324), RPA 2.2: "The USACE will continue
 *     to abide by the ramping rates at all WVS projects as outlined under the 2008 Opinion RPA (RPA measure 2.6,
 *     Tables 9.2-3 and 9.2-4) and current Willamette Fisheries Operations Plans."
 *   - 2025 Willamette Fish Operations Plan (WFOP), tables "Flow Rates and Ramp Rate Requirements for … Dam":
 *     NS-3 Big Cliff, SS-3 Foster, MCK-2 Cougar, MCK-3 Blue River, MFW-2 Hills Creek, MFW-3 Fall Creek,
 *     MFW-4 Dexter (public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/final/).
 *   - WVS O&M Final SEIS (2025) Appendix A, Table 2-15 (project outflow below which the down-ramping limits
 *     apply) and Tables 2-16 / 2-17 (cfs decrements that give 0.1 / 0.2 ft/hr; the same tables as the 2008
 *     BiOp Table 2-11): "The goal is for down ramping rates not to exceed 0.1 ft/hour during nighttime hours
 *     and 0.2 ft/hour during daytime hours"; "Avoid a flow volume reduction of more than 50% per hour or the
 *     lesser of 1 foot or 50% per 24 hours"; NMFS prefers 0.1 ft/hr at all hours 1 Jan – 31 Mar.
 *   All of them allow faster changes during flood-risk operations and emergencies; these limits are for
 *   normal operation.
 *
 * Each rule: threshold (cfs) — at or above it the "high" (flood-season) limits apply, below it the "low"
 * (fish-protection) limits; per direction a list of [from cfs, value, unit] bands chosen by the current release,
 * unit 'cfs' (cfs/hr), 'ft' (ft/hr of gage height at the gage below the dam, converted through its USGS
 * stage–discharge rating) or 'frac' (share of the release per hour); daily limits in ft or share per 24 h.
 * upFtApprox: a cfs/hr up limit expressed at the gage (USGS rating 2026: Foster 300 cfs/hr ≈ 0.25 ft/hr at
 * FOSO near 1,000–1,500 cfs; Fall Creek 200 cfs/hr ≈ 0.4 ft/hr at FALO near 500 cfs), only for get() defaults.
 * A missing direction means no published limit (the caller's default applies). unrestricted: the release goes
 * into a re-regulating reservoir and the limits apply below the next dam.
 * Day/night: sunrise to sunset over the basin (44.5° N, 122.5° W); the sources do not define the hours.
 *
 * Browser: window.HYDRO.ramps. Node: module.exports.
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory();
  if (node) module.exports = api;
  else root.HYDRO.ramps = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600e3;
  var WFOP = '2026 Willamette Fish Operations Plan', WFOP_2025 = '2025 Willamette Fish Operations Plan', SEIS = 'WVS Final SEIS (2025) App. A Tables 2-15–2-17';
  // Source documents (verified 2026-12-05), with the page of each table: srcLinks beside src. The WFOP edition
  // follows the date (2026 from 23 Feb 2026, see EFF_2026).
  var WFOP_DIR = 'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/', BIOP_URL = 'https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf';
  var L_SEIS = { text: 'SEIS App. A Tables 2-15–2-17', url: 'https://www.bpa.gov/-/media/Aep/efw/nepa/active/willamette-valley-system-eis/final-supp/WVS_Final_SEIS_Appendix-A.pdf#page=55' }, L_BIOP = { text: 'NMFS 2024 BiOp', url: BIOP_URL };
  var CH = { OVE: '1%20Overview', NS: '2%20North%20Santiam', SS: '3%20South%20Santiam', MCK: '4%20McKenzie', MFW: '5%20MF%20Willamette' };
  function wfopUrl(year, ch, page) { return WFOP_DIR + year + '/final/' + year + '%20WFOP%20Chapter%20' + CH[ch] + '.pdf' + (page ? '#page=' + page : ''); }
  // pages: table -> page in that year's chapter PDF.
  function linkSet(year, pg) {
    var wf = function (table, ch) { return { text: 'WFOP ' + year + ' ' + (table ? 'Table ' + table : { MFW: 'Middle Fork', SS: 'South Santiam', NS: 'North Santiam' }[ch] + ' chapter'), url: wfopUrl(year, ch, table ? pg[table] : null) }; };
    return {
      HCR: [wf('MFW-2', 'MFW'), L_SEIS], LOP: [wf(null, 'MFW')], DEX: [wf('MFW-4', 'MFW'), L_SEIS, L_BIOP], FAL: [wf('MFW-3', 'MFW'), L_SEIS],
      COT: [L_SEIS], DOR: [L_SEIS], FRN: [L_SEIS], CGR: [wf('MCK-2', 'MCK'), L_SEIS], BLU: [wf('MCK-3', 'MCK'), L_SEIS],
      GPR: [wf(null, 'SS')], FOS: [wf('SS-3', 'SS'), L_SEIS, L_BIOP], DET: [wf(null, 'NS')], BCL: [wf('NS-3', 'NS'), L_SEIS, L_BIOP]
    };
  }
  var LINKS = linkSet(2026, { 'MFW-2': 11, 'MFW-3': 13, 'MFW-4': 13, 'MCK-2': 9, 'MCK-3': 9, 'SS-3': 8, 'NS-3': 9 });
  var LINKS_2025 = linkSet(2025, { 'MFW-2': 11, 'MFW-3': 13, 'MFW-4': 13, 'MCK-2': 9, 'MCK-3': 9, 'SS-3': 8, 'NS-3': 8 });
  var LOW_FT = { downNight: [[0, 0.1, 'ft']], downDay: [[0, 0.2, 'ft']] };
  var HIGH_UP = [[0, 500, 'cfs'], [1000, 1000, 'cfs'], [3000, 1500, 'cfs']];

  var RULES = {
    HCR: { cite: 'WFOP 2026 MFW-2; SEIS 2-15', gage: '14145500', gageName: 'HCRO · MF Willamette abv Salt Crk nr Oakridge', threshold: 2000,
      high: { up: [[0, 300, 'cfs'], [1000, 500, 'cfs'], [5000, 800, 'cfs'], [8000, 1500, 'cfs']], down: [[0, 0.2, 'frac']] },
      low: { up: [[0, 200, 'cfs']], downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 1.0 },
      src: WFOP + ' Table MFW-2; ' + SEIS, note: 'high / low flow split at 2,000 cfs (WFOP Table MFW-2); the SEIS’s 1,500 cfs is not used' },
    LOP: { unrestricted: true, below: 'DEX', src: WFOP + ' (Middle Fork, 3.1.1)', note: 'Lookout Point peaks into Dexter Reservoir (0–8,100 cfs); its outflows are referenced at Dexter' },
    DEX: { cite: 'WFOP 2026 MFW-4', gage: '14150000', gageName: 'DEXO · MF Willamette nr Dexter', threshold: 3000,
      high: { up: [[0, 500, 'cfs'], [1000, 1000, 'cfs'], [4000, 1500, 'cfs'], [15000, 2500, 'cfs']], down: [[0, 700, 'cfs'], [2000, 1500, 'cfs'], [5000, 2500, 'cfs'], [10000, 5000, 'cfs']] },
      low: { up: [[0, 0.2, 'ft']], upDayFt: 0.5, downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 0.5 },
      src: WFOP + ' Table MFW-4; ' + SEIS + '; NMFS 2024 BiOp' },
    FAL: { cite: 'WFOP 2026 MFW-3', gage: '14151000', gageName: 'FALO · Fall Creek blw Winberry Crk', threshold: 700,
      high: { up: [[0, 300, 'cfs'], [1000, 500, 'cfs'], [4000, 800, 'cfs']], down: [[0, 0.2, 'frac']] },
      low: { up: [[0, 200, 'cfs']], upFtApprox: 0.4, downNight: [[0, 50, 'cfs'], [500, 0.1, 'ft']], downDay: [[0, 50, 'cfs'], [300, 0.2, 'ft']], downDayFt: 1.0, downDayFrac: 0.5 },
      src: WFOP + ' Table MFW-3; ' + SEIS },
    COT: { cite: 'SEIS App. A 2-15–2-17', gage: '14153500', gageName: 'COTO · Coast Fork blw Cottage Grove Dam', threshold: 800,
      low: { downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 1.0, downDayFrac: 0.5 },
      src: SEIS, note: 'no WFOP chapter; no published up-ramp limit' },
    DOR: { cite: 'SEIS App. A 2-15–2-17', gage: '14155500', gageName: 'DORO · Row River nr Cottage Grove', threshold: 1000,
      low: { downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 1.0, downDayFrac: 0.5 },
      src: SEIS, note: 'no WFOP chapter; no published up-ramp limit' },
    CGR: { cite: 'WFOP 2026 MCK-2', gage: '14159500', gageName: 'CGRO · SF McKenzie nr Rainbow', threshold: 1200,
      high: { up: [[0, 250, 'cfs'], [500, 500, 'cfs'], [6500, 750, 'cfs']], down: [[0, 500, 'cfs']] },
      low: { up: [[0, 200, 'cfs']], downNight: [[0, 150, 'cfs'], [2400, 0.1, 'ft']], downDay: LOW_FT.downDay, downDayFt: 1.0, downDayFrac: 0.5 },
      src: WFOP + ' Table MCK-2; ' + SEIS },
    BLU: { cite: 'WFOP 2026 MCK-3', gage: '14162200', gageName: 'BLUO · Blue River blw Blue River Dam', threshold: 700,
      high: { up: [[0, 50, 'cfs'], [100, 100, 'cfs'], [500, 200, 'cfs'], [1000, 400, 'cfs'], [2000, 600, 'cfs']], down: [[0, 0.2, 'frac']] },
      low: { up: [[0, 200, 'cfs']], downNight: [[0, 100, 'cfs'], [2300, 0.1, 'ft']], downDay: LOW_FT.downDay, downDayFt: 1.0, downDayFrac: 0.5 },
      src: WFOP + ' Table MCK-3; ' + SEIS },
    // Fern Ridge: no gage rating below the dam; the SEIS cfs decrements for 0.1 / 0.2 ft/hr (Tables 2-16 / 2-17).
    FRN: { cite: 'SEIS App. A 2-15–2-17', gage: null, threshold: 300,
      low: { downNight: [[0, 20, 'cfs'], [150, 30, 'cfs'], [300, 40, 'cfs']], downDay: [[0, 40, 'cfs'], [150, 60, 'cfs'], [300, 80, 'cfs']], downDayFrac: 0.5 },
      src: SEIS, note: 'no WFOP chapter; no published up-ramp limit; cfs decrements from the SEIS tables (no gage rating below the dam)' },
    GPR: { unrestricted: true, below: 'FOS', src: WFOP + ' (South Santiam, 3.1.2)', note: '“Ramping rates below Green Peter are unrestricted” (it peaks into Foster Reservoir)' },
    FOS: { cite: 'WFOP 2026 SS-3', gage: '14187200', gageName: 'FOSO · South Santiam at Foster', threshold: 2000,
      high: { up: HIGH_UP, down: [[0, 0.2, 'frac']] },
      low: { up: [[0, 300, 'cfs']], upFtApprox: 0.25, downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 1.0, downDayFrac: 0.5 },
      src: WFOP + ' Table SS-3; ' + SEIS + '; NMFS 2024 BiOp' },
    DET: { unrestricted: true, below: 'BCL', src: WFOP + ' (North Santiam, 3.1)', note: 'Detroit releases into Big Cliff, which re-regulates them; the limits apply below Big Cliff' },
    BCL: { cite: 'WFOP 2026 NS-3', gage: '14181500', gageName: 'NIAO · North Santiam at Niagara', threshold: 2000,
      high: { up: HIGH_UP.concat([[17000, 2000, 'cfs']]), down: [[0, 0.2, 'frac']] },
      low: { up: [[0, 0.3, 'ft']], upDayFt: 0.5, downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 1.0 },
      src: WFOP + ' Table NS-3; ' + SEIS + '; NMFS 2024 BiOp' }
  };
  // Before the 2026 WFOP took effect (23 Feb 2026, change forms approved by WFPOM): the 2025 tables. Hills Creek's
  // 2025 Table MFW-2 repeated Big Cliff's NS-3 (up 500 / 1,000 / 1,500 cfs/hr, max 2,000; low-flow up 0.3 ft/hr and
  // 0.5 ft/day); Cougar's high-flow down-ramp was 20% of the flow per hour (MCK-2).
  var EFF_2026 = Date.UTC(2026, 1, 23, 8);
  var RULES_2025 = {};
  Object.keys(RULES).forEach(function (c) {
    var r = RULES[c], o = {};
    Object.keys(r).forEach(function (k) { o[k] = r[k]; });
    if (o.cite) o.cite = o.cite.replace('WFOP 2026', 'WFOP 2025');
    if (o.src) o.src = o.src.replace(WFOP, WFOP_2025);
    RULES_2025[c] = o;
  });
  RULES_2025.HCR.high = { up: HIGH_UP.concat([[17000, 2000, 'cfs']]), down: [[0, 0.2, 'frac']] };
  RULES_2025.HCR.low = { up: [[0, 0.3, 'ft']], upDayFt: 0.5, downNight: LOW_FT.downNight, downDay: LOW_FT.downDay, downDayFt: 1.0 };
  RULES_2025.HCR.note = 'WFOP 2025 Table MFW-2 repeats Big Cliff’s Table NS-3 (its high/low split is 2,000 cfs, used here; the SEIS’s 1,500 cfs is not)';
  RULES_2025.CGR.high = { up: RULES.CGR.high.up, down: [[0, 0.2, 'frac']] };
  // The rules in force at time t (ms; null = now: the 2026 tables).
  /*
   * What the 2026 WFOP changed (effective 23 Feb 2026), for the site to show: { code, table, item, from, to, eff,
   * url, affects } — affects: true where a number this site uses changed (ramp limits here; minimums and seasonal
   * maximums in js/minflows.js); false: informational.
   */
  var W26 = function (ch, page) { return wfopUrl(2026, ch, page); }, EFF = '2026-02-23';
  var CHANGES = [
    { code: 'HCR', table: 'MFW-2', item: 'Up-ramp, high flow (> 2,000 cfs)', from: '500 / 1,000 / 1,500 cfs/hr (bands from 100 / 1,000 / 3,000 cfs), max 2,000', to: '300 / 500 / 800 cfs/hr (bands from 100 / 1,000 / 5,000 cfs), max 1,500', affects: true, url: W26('MFW', 11) },
    { code: 'HCR', table: 'MFW-2', item: 'Up-ramp, low flow', from: '0.3 ft/hr and 0.5 ft/day', to: '200 cfs/hr', affects: true, url: W26('MFW', 11) },
    { code: 'CGR', table: 'MCK-2', item: 'Down-ramp, high flow (> 1,200 cfs)', from: '20% of the flow per hour', to: '500 cfs/hr', affects: true, url: W26('MCK', 9) },
    { code: 'FOS', table: 'SS-3', item: 'Maximum flow (new)', from: 'none', to: '3,000 cfs 16 Mar – 15 May; 3,000 cfs through 30 Sep when possible', affects: true, url: W26('SS', 8) },
    { code: 'CGR', table: 'MCK-2', item: 'Maximum flow (new)', from: 'none', to: '580 cfs 1 – 30 Sep when possible', affects: true, url: W26('MCK', 9) },
    { code: 'BCL', table: 'NS-3', item: 'Minimum flow (the site now follows the WFOP)', from: 'NMFS 2024 BiOp: 1,050 – 1,600 cfs by half-month and pool level', to: '1,000 Feb 1 · 1,500 Mar 16 · 1,200 Jun 1 · 1,000 Jul 16 · 1,500 Sep 1 · 1,200 Oct 16 (dates moved from 2025: rearing to Aug 31, spawning Sep 1 – Oct 15)', affects: true, url: W26('NS', 9) },
    { code: 'FOS', table: 'SS-3', item: 'Minimum flow (the site now follows the WFOP)', from: 'NMFS 2024 BiOp: 700 – 1,600 cfs by half-month and pool level', to: '800 Feb 1 · 1,500 Mar 16 · 1,100 May 16 · 800 Jul 1 · 1,500 Sep 1 · 1,100 Oct 16', affects: true, url: W26('SS', 8) },
    { code: 'CGR', table: 'MCK-2', item: 'Minimum flow (the site now follows the WFOP)', from: 'NMFS 2024 BiOp: 250 – 480 cfs by half-month and pool level', to: '300 cfs; 400 cfs in June', affects: true, url: W26('MCK', 9) },
    { code: 'DEX', table: 'MFW-4', item: 'Minimum flow (the site now follows the WFOP)', from: 'NMFS 2024 BiOp 1,000 – 1,920 cfs, at least the 1,350 cfs operating minimum (high-flow table: 500 cfs)', to: '1,200 cfs year-round', affects: true, url: W26('MFW', 13) },
    { code: 'LOP', table: 'MFW-4', item: 'Minimum flow', from: '1,350 cfs operating minimum (BiOp table note)', to: 'none of its own; Dexter’s 1,200 cfs applies below it', affects: true, url: W26('MFW', 13) },
    { code: 'DEX', table: 'OVE-3', item: 'Maximum flow (new)', from: 'none', to: '3,500 cfs through Sep 30, when possible', affects: true, url: W26('OVE', 7) },
    { code: 'FAL', table: 'OVE-3', item: 'Maximum flow (new)', from: 'none', to: '400 cfs through Sep 30, when possible', affects: true, url: W26('OVE', 7) },
    { code: 'HCR', table: 'MFW-2', item: 'Minimum flow', from: '1,000 – 1,500 cfs by season (Big Cliff’s table)', to: '400 cfs all year (as the NMFS 2024 BiOp; no change on the site)', affects: false, url: W26('MFW', 11) },
    { code: 'HCR', table: 'MFW-2', item: 'Flood evacuation', from: '17,000 cfs', to: '6,000 cfs normal, 8,000 cfs maximum', affects: false, url: W26('MFW', 11) },
    { code: 'FOS', table: 'SS-3', item: 'Flood evacuation', from: '18,000 cfs', to: '12,000 – 15,000 cfs normal, 18,000 cfs maximum', affects: false, url: W26('SS', 8) }
  ].map(function (c) { c.eff = EFF; return c; });

  function linksAt(code, t) { return t != null && t < EFF_2026 ? LINKS_2025[code] : LINKS[code]; }
  function ruleAt(code, t) { return t != null && t < EFF_2026 && RULES_2025[code] ? RULES_2025[code] : RULES[code]; }

  var UNRESTRICTED = 10000;   // cfs/hr used where no limit applies (re-regulated peaking releases)

  // ---- Day and night ---------------------------------------------------------------
  // Sunrise / sunset (ms) around t over the basin, from the solar declination and the equation of time
  // (within a few minutes). Daytime = sunrise to sunset.
  var LAT = 44.5 * Math.PI / 180, LON = -122.5;
  function sun(t) {
    var local = new Date(t - 8 * HOUR), day0 = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
    var N = Math.round((day0 - Date.UTC(local.getUTCFullYear(), 0, 1)) / 864e5) + 1, B = 2 * Math.PI * (N - 81) / 364;
    var decl = 23.44 * Math.PI / 180 * Math.sin(2 * Math.PI * (284 + N) / 365);
    var eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);   // minutes
    var noon = day0 + (12 - LON / 15 - eot / 60) * HOUR;   // solar noon, UTC ms (~20:10 UTC)
    var h0 = Math.acos(Math.max(-1, Math.min(1, (Math.sin(-0.833 * Math.PI / 180) - Math.sin(LAT) * Math.sin(decl)) / (Math.cos(LAT) * Math.cos(decl)))));
    var half = h0 * 180 / Math.PI / 15 * HOUR;
    return { rise: noon - half, set: noon + half };
  }
  function isDay(t) { var s = sun(t); return t >= s.rise && t < s.set; }
  // NMFS prefers the night rate at all hours 1 Jan – 31 Mar (fry present); applied here.
  function frySeason(t) { var m = new Date(t - 8 * HOUR).getUTCMonth(); return m <= 2; }

  // ---- Limits ----------------------------------------------------------------------
  function band(list, q) { var b = null; for (var i = 0; i < list.length; i++) if (q >= list[i][0] || !b) b = list[i]; return b; }
  // Flow change (cfs, >= 0) that moves gage height by ft at release q (up or down), or null without a rating.
  // Flow change (cfs, >= 0) that moves gage height by ft at release q (up or down), or null without a rating.
  function ftToCfs(stage, q, ft, dir) {
    if (!stage) return null;
    var q2 = stage.flow(stage.stage(q) + (dir === 'up' ? ft : -ft));
    return Math.max(0, dir === 'up' ? q2 - q : q - q2);
  }

  /*
   * Gage height <-> release through a USGS stage–discharge rating { xs: gage height ft, ys: flow cfs }, linear
   * between points and extended linearly past both ends (low summer releases often sit below a rating's lowest
   * point). other: flow at the gage that is not the release (tributaries between dam and gage).
   */
  function stageModel(rating, other) {
    if (!rating || !rating.xs || rating.xs.length < 2) return null;
    var xs = [], ys = [], o = other || 0;
    for (var i = 0; i < rating.xs.length; i++) if (isFinite(rating.xs[i]) && isFinite(rating.ys[i]) && (!ys.length || rating.ys[i] > ys[ys.length - 1])) { xs.push(rating.xs[i]); ys.push(rating.ys[i]); }
    if (xs.length < 2) return null;
    var n = xs.length;
    var seg = function (arr, v) { if (v <= arr[0]) return 0; if (v >= arr[n - 1]) return n - 2; var lo = 0, hi = n - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (arr[m] <= v) lo = m; else hi = m; } return lo; };
    return {
      qMin: 0, qMax: ys[n - 1] - o, other: o,
      stage: function (q) { var y = q + o, k = seg(ys, y); return xs[k] + (xs[k + 1] - xs[k]) * (y - ys[k]) / (ys[k + 1] - ys[k]); },
      flow: function (h) { var k = seg(xs, h); return Math.max(0, ys[k] + (ys[k + 1] - ys[k]) * (h - xs[k]) / (xs[k + 1] - xs[k]) - o); }
    };
  }
  function toCfs(b, q, stage, dir) {
    if (!b) return null;
    return b[2] === 'cfs' ? b[1] : b[2] === 'frac' ? b[1] * q : ftToCfs(stage, q, b[1], dir);
  }

  /*
   * Hourly limit (cfs/hr) for changing the release from q in direction dir ('up' | 'down') at time t.
   * stage: js/drawdown.js stageFromRating() model of the gage below the dam (null: ft limits cannot be converted).
   * opts.night: use the night rate whatever the hour (the planning model). -> { cfs, regime, band, unit, value } |
   * { cfs: null } (no published limit) | { cfs: UNRESTRICTED, unrestricted: true }.
   */
  function limit(code, q, dir, t, stage, opts) {
    var r = ruleAt(code, opts && opts.at != null ? opts.at : t);
    if (!r) return { cfs: null };
    if (r.unrestricted) return { cfs: UNRESTRICTED, unrestricted: true };
    var hi = opts && opts.period ? opts.period === 'high' : q >= r.threshold;   // the high / low flow period (period()), else the release
    var regime = hi && r.high ? 'high' : 'low', set = r[regime] || {};
    var night = (opts && opts.night) || t == null || frySeason(t) || !isDay(t);
    var list = dir === 'up' ? set.up : night ? set.downNight || set.down : set.downDay || set.down;
    if (!list) return { cfs: null, regime: regime };
    var b = band(list, q), cfs = toCfs(b, q, stage, dir);
    if (cfs == null) return { cfs: null, regime: regime, band: b, unit: b[2], value: b[1], noRating: b[2] === 'ft' };
    if (dir === 'down') cfs = Math.min(cfs, 0.5 * q);   // never more than 50% of the flow in an hour
    return { cfs: cfs, regime: regime, band: b, unit: b[2], value: b[1], night: night };
  }

  /*
   * Hourly release profile from Q0 toward `target` (then held), n + 1 values from t0, within the limits each
   * hour (day/night by the clock) and the daily limits (rolling 24 h: gage height may fall at most downDayFt /
   * rise at most upDayFt, the release may fall at most downDayFrac of its 24-h high). def: cfs/hr where no
   * limit is published.
   */
  function profile(code, Q0, target, t0, n, stage, def, period) {
    var r = ruleAt(code, t0) || {}, o = [Q0], q = Q0, hs = [stage ? stage.stage(Q0) : null];
    for (var h = 1; h <= n; h++) {
      if (q !== target) {
        var dir = target > q ? 'up' : 'down', lim = limit(code, q, dir, t0 + (h - 1) * HOUR, stage, period ? { period: period } : null), d = lim.cfs == null ? def : lim.cfs;
        var nq = dir === 'up' ? Math.min(target, q + d) : Math.max(target, q - d);
        var low = !r.unrestricted && (period ? period === 'low' : q < r.threshold), set = r.low || {};
        if (low) {
          var from = Math.max(0, h - 24), win = o.slice(from, h), hwin = hs.slice(from, h);
          if (dir === 'down') {
            // The daily limit only slows a fall; it never lifts the release above where it is.
            if (set.downDayFrac) nq = Math.max(nq, Math.min(q, set.downDayFrac * Math.max.apply(null, win)));
            if (set.downDayFt && stage) nq = Math.max(nq, Math.min(q, stage.flow(Math.max.apply(null, hwin) - set.downDayFt)));
          } else if (set.upDayFt && stage) {
            nq = Math.min(nq, Math.max(q, stage.flow(Math.min.apply(null, hwin) + set.upDayFt)));
          }
        }
        q = nq;
      }
      o.push(q); hs.push(stage ? stage.stage(q) : null);
    }
    return o;
  }

  /*
   * Time-aware ramp model for js/drawdown.js plan() / whatIf() (opts.rampModel), bound to the plan's start t0 (ms):
   * the hourly limit by the clock (day / night, the all-night rate 1 Jan – 31 Mar), the daily limits (rolling 24 h)
   * and the rules in force on the date, as profile() applies them. { linear: false, timed: true, time(f, t, h),
   * along(f, t, tau, h), stage }, h = hours after t0 when the ramp starts (default 0). def: cfs/hr where no limit is
   * published.
   */
  function timed(code, stage, def, t0, qMax) {
    qMax = qMax || 40000;
    var memo = {}, n0 = 0;
    var run = function (f, t, h, n) {
      var k = f + '|' + t + '|' + h, m = memo[k];
      if (m && m.length > n) return m;
      if (++n0 > 5000) { memo = {}; n0 = 0; }
      return (memo[k] = profile(code, f, t, t0 + (h || 0) * HOUR, n, stage, def));
    };
    var time = function (f, t, h) {
      if (Math.abs(t - f) < 1e-9) return 0;
      for (var n = 48; n <= 24 * 120; n *= 2) {
        var p = run(f, t, h, n), i = p.indexOf(t);
        if (i < 0) continue;
        var prev = p[i - 1], lim = limit(code, prev, t > f ? 'up' : 'down', t0 + ((h || 0) + i - 1) * HOUR, stage), full = lim.cfs == null ? def : lim.cfs;
        return i - 1 + Math.min(1, full > 0 ? Math.abs(t - prev) / full : 1);
      }
      return Infinity;
    };
    var along = function (f, t, tau, h) {
      if (tau <= 0) return f;
      var p = run(f, t, h, Math.ceil(tau) + 1), k = Math.floor(tau), w = tau - k;
      if (k >= p.length - 1) return p[p.length - 1];
      return p[k] + (p[k + 1] - p[k]) * w;
    };
    return { linear: false, timed: true, code: code, t0: t0, stage: { qMin: 0, qMax: qMax }, time: time, along: along };
  }

  /*
   * Time-invariant ramp model for js/drawdown.js plan() (opts.rampModel): flow-dependent limits at the night
   * (slower) rate, without the daily limits — conservative for planning. { linear: false, time(f, t), along(f, t,
   * tau), stage: { qMin, qMax } }. Built on a flow grid: U(q) = hours to ramp from 0 to q (up) / down from qMax.
   */
  function model(code, stage, def, qMax, at) {
    qMax = qMax || 40000;
    var g = [], q = 0;
    while (q < qMax) { g.push(q); q += q < 3000 ? 5 : q < 10000 ? 20 : 100; }
    g.push(qMax);
    var Uu = [0], Ud = [0];
    for (var i = 1; i < g.length; i++) {
      var dq = g[i] - g[i - 1];
      var lu = limit(code, g[i - 1], 'up', null, stage, { night: true, at: at }).cfs, ld = limit(code, g[i], 'down', null, stage, { night: true, at: at }).cfs;
      Uu.push(Uu[i - 1] + dq / Math.max(1, lu == null ? def : lu));
      Ud.push(Ud[i - 1] + dq / Math.max(1, ld == null ? def : ld));
    }
    var at = function (U, x) {   // U at flow x (linear on the grid)
      if (x <= 0) return 0; if (x >= qMax) return U[U.length - 1];
      var lo = 0, hi = g.length - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (g[m] <= x) lo = m; else hi = m; }
      return U[lo] + (U[hi] - U[lo]) * (x - g[lo]) / (g[hi] - g[lo]);
    };
    var inv = function (U, u) {   // flow where U = u
      if (u <= 0) return 0; if (u >= U[U.length - 1]) return qMax;
      var lo = 0, hi = U.length - 1; while (hi - lo > 1) { var m = (lo + hi) >> 1; if (U[m] <= u) lo = m; else hi = m; }
      return g[lo] + (g[hi] - g[lo]) * (u - U[lo]) / ((U[hi] - U[lo]) || 1);
    };
    return {
      linear: false, code: code, stage: { qMin: 0, qMax: qMax },
      time: function (f, t) { return t >= f ? at(Uu, t) - at(Uu, f) : at(Ud, f) - at(Ud, t); },
      along: function (f, t, tau) {
        if (t >= f) { var x = inv(Uu, at(Uu, f) + tau); return Math.min(t, x); }
        var y = inv(Ud, at(Ud, f) - tau); return Math.max(t, y);
      }
    };
  }

  /*
   * High / low flow period at a dam (working interpretation; the WFOP / SEIS do not define it exactly). High if any:
   * (1) release >= the dam's threshold; (2) inflow, 6-h mean, >= the threshold; (3) 1 Nov – 30 Apr and the pool more
   * than 1 ft over the governing target (Dexter: Lookout Point's pool and target, POOL_OF). Otherwise low. Missing
   * inputs: decided on what is there, unsure = true when that leaves it low.
   * i: { release, inflow6h, pool, target, t } (cfs, ft, ms). -> { period, why: 'release' | 'inflow' | 'pool' | null,
   * unsure, threshold, over } (over: the amount past the trigger: cfs or ft) | null (no rule / re-regulated dam).
   */
  var POOL_OF = { DEX: 'LOP' };
  function floodSeason(t) { var m = new Date(t - 8 * HOUR).getUTCMonth(); return m >= 10 || m <= 3; }
  function period(code, i) {
    var r = ruleAt(code, i && i.t), t = i && i.t != null ? i.t : Date.now(), ok = function (v) { return v != null && isFinite(v); };
    if (!r || r.unrestricted) return null;
    var thr = r.threshold, missing = false, out = function (p, why, over) { return { period: p, why: why, unsure: p === 'low' && missing, threshold: thr, over: over == null ? null : over }; };
    if (ok(i.release)) { if (i.release >= thr) return out('high', 'release', i.release); } else missing = true;
    if (ok(i.inflow6h)) { if (i.inflow6h >= thr) return out('high', 'inflow', i.inflow6h); } else missing = true;
    if (floodSeason(t)) {
      if (ok(i.pool) && ok(i.target)) { if (i.pool > i.target + 1) return out('high', 'pool', i.pool - i.target); } else missing = true;
    }
    return out('low', null, null);
  }

  // Plain description of the limits at release q (for the schedule view): e.g.
  // "down ≤ 0.1 ft/hr night (≈ 95 cfs/hr), 0.2 ft/hr day (≈ 190) · up ≤ 0.3 ft/hr (≈ 290) at NIAO".
  function describe(code, q, stage, t) {
    var r = ruleAt(code, t);
    if (!r) return null;
    if (r.unrestricted) return { text: 'no limit at the dam (' + (r.note || 're-regulated below') + ')', src: r.src, srcLinks: linksAt(code, t), unrestricted: true };
    var f = function (dir, night) {
      var l = limit(code, q, dir, night ? null : Date.UTC(2026, 6, 1, 20), stage, { night: night, at: t });
      if (!l.band) return dir === 'up' ? 'not published' : 'none';
      var v = l.unit === 'ft' ? l.value + ' ft/hr' : l.unit === 'frac' ? Math.round(l.value * 100) + '%/hr' : Math.round(l.value).toLocaleString('en-US') + ' cfs/hr';
      return v + (l.unit !== 'cfs' && l.cfs != null ? ' (≈ ' + Math.round(l.cfs).toLocaleString('en-US') + ' cfs/hr)' : '');
    };
    var regime = q >= r.threshold && r.high ? 'flood season (≥ ' + r.threshold.toLocaleString('en-US') + ' cfs)' : 'below ' + r.threshold.toLocaleString('en-US') + ' cfs';
    var dn = f('down', true), dd = f('down', false);
    return { text: 'down ' + (dn === dd ? dn : dn + ' night, ' + dd + ' day') + ' · up ' + f('up', true) + ' — ' + regime + (r.gage ? ' at ' + r.gageName.split(' · ')[0] : ''),
      src: r.src, srcLinks: linksAt(code, t), note: r.note || null, gage: r.gage || null, isDayNow: t != null ? isDay(t) : null };
  }

  /*
   * Default ramp limits for the Calculator: get(code[, t]) -> { up, down, unit: 'cfs' | 'ft', src, srcLinks: [{ text, url }] } or null.
   * The normal-operation (fish-protection) limits just below the project's threshold flow; down = the night
   * rate (the binding one for a ramp that runs through a night), downDay the daytime rate. unit 'ft' where the
   * rule is in gage height at the gage below the dam (the Calculator's RAMP_GAGE sites); cfs otherwise. Where
   * up is published in cfs but down in ft (Foster, Fall Creek) up is the approximate ft equivalent and src says
   * so. up null: no up limit published (Cottage Grove, Dorena, Fern Ridge). src: short citation. Extra fields:
   * downDay, threshold, gage, daily { downFt, downFrac, upFt }, upCfs, note. null for an unknown code and for the
   * peaking dams (Lookout Point, Green Peter, Detroit): no limit of their own; the schedule plans them at the
   * re-regulating dam's limits (Dexter, Foster, Big Cliff). t is accepted for later seasonal rules.
   */
  function get(code, t) {
    var r = ruleAt(code, t);
    if (!r || r.unrestricted) return null;
    var q = r.threshold - 1, low = r.low || {};
    var dn = low.downNight ? band(low.downNight, q) : null, dd = low.downDay ? band(low.downDay, q) : null, u = low.up ? band(low.up, q) : null;
    if (!dn) return null;
    var unit = dn[2] === 'ft' && r.gage ? 'ft' : 'cfs', up = null, upNote = '';
    if (u && (u[2] === 'ft') === (unit === 'ft')) up = u[1];
    else if (u && unit === 'ft' && low.upFtApprox) { up = low.upFtApprox; upNote = '; up ' + u[1] + ' cfs/hr ≈ ' + low.upFtApprox + ' ft/hr'; }
    else if (u && u[2] === 'cfs') upNote = '; up ' + u[1] + ' cfs/hr (no ft equivalent)';
    var downDay = dd && (dd[2] === 'ft') === (unit === 'ft') ? dd[1] : null;
    return { up: up, down: dn[1], unit: unit, src: r.cite + (unit === 'ft' ? ' · night rate at ' + r.gageName.split(' · ')[0] : ' · night rate') + upNote + (up == null && !upNote ? '; no published up limit' : ''), srcLinks: linksAt(code, t),
      downDay: downDay, threshold: r.threshold, gage: r.gage || null, upCfs: u && u[2] === 'cfs' ? u[1] : null,
      daily: { downFt: low.downDayFt || null, downFrac: low.downDayFrac || null, upFt: low.upDayFt || null }, note: r.note || null };
  }

  return { period: period, POOL_OF: POOL_OF, floodSeason: floodSeason, RULES: RULES, RULES_2025: RULES_2025, EFF_2026: EFF_2026, ruleAt: ruleAt, linksAt: linksAt, CHANGES: CHANGES, LINKS: LINKS, LINKS_2025: LINKS_2025, UNRESTRICTED: UNRESTRICTED, sun: sun, isDay: isDay, frySeason: frySeason, limit: limit, profile: profile, model: model, timed: timed, describe: describe, get: get,
    stage: stageModel };
});
