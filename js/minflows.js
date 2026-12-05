/*
 * Published minimum-flow requirements for the Willamette Valley System (WVS), as tables.
 *
 * Tributary (below each dam): NMFS 2024 Biological Opinion for the WVS (WCRO-2023-00324, 2024-12-26),
 *   Table 2.3-5 "Tributary Minimum Flow Thresholds for WVS Reservoirs", semi-monthly from Feb 1;
 *   the 15-Nov row applies until the next Feb 1. Two levels at Detroit, Green Peter/Foster, Cougar and
 *   Lookout Point/Dexter: pool at or above 90% of the rule curve ("high") or below ("low"); the BiOp
 *   chooses the level every two weeks Feb 1 – Jun 1 and keeps the Jun 1 choice for the rest of the
 *   season. This site evaluates it from current storage vs rule-curve storage.
 *   Table notes: project operating minimums apply where higher: 1,050 cfs Detroit/Big Cliff and
 *   1,350 cfs Lookout Point/Dexter. Green Peter's own minimum dam discharge is 50 cfs (Final PEIS
 *   Table 2.8-4 note); the Green Peter/Foster column applies to the Foster release.
 * Mainstem: NMFS 2024 BiOp Table 2.3-3 "Mainstem Minimum Flow Thresholds" (Apr–Oct): Salem 7-day
 *   average and instantaneous, and Albany, by the NWRFC April–September water-supply forecast as a
 *   percent of the 30-year average (<80%, 80–100%, >100%). Nov–Mar: the navigation minimums of House
 *   Document 531 (1950) as cited by Oregon WRD's Willamette Basin Review (2019): 5,000 cfs between
 *   Albany and the Santiam, 6,500 cfs downstream to Salem.
 * Planning aid: verify against the current operating orders and the USACE Reservoir Control Center.
 *
 * Browser: window.HYDRO.minflows. Node: module.exports.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.minflows = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SRC_TRIB = 'NMFS 2024 WVS Biological Opinion, Table 2.3-5';
  var SRC_MAIN = 'NMFS 2024 WVS Biological Opinion, Table 2.3-3';
  var SRC_NAV = 'House Document 531 navigation minimum (via Oregon WRD Willamette Basin Review, 2019)';
  // Source documents (verified 2026-12-05): [{ text, url }] beside each result's src text (srcLinks).
  var BIOP_URL = 'https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf';
  var LINK_TRIB = { text: 'NMFS 2024 BiOp Table 2.3-5', url: BIOP_URL + '#page=71' };
  var LINK_MAIN = { text: 'NMFS 2024 BiOp Table 2.3-3', url: BIOP_URL + '#page=67' };
  var LINK_NAV = { text: 'Willamette Basin Review (2019) §2.10 Navigation', url: 'https://www.oregon.gov/owrd/WRDReports/report%20(final%20Dec%202019).pdf#page=70' };

  // Start dates (month 1-12, day) of each row.
  var ROWS = [[2, 1], [2, 15], [3, 1], [3, 15], [4, 1], [4, 16], [5, 1], [5, 16], [6, 1], [6, 16], [7, 1], [7, 16], [8, 1], [8, 16], [9, 1], [9, 16], [10, 1], [10, 15], [11, 1], [11, 15]];
  // Columns of Table 2.3-5, one array per column, in ROWS order.
  var T = {
    DET_hi: [1050, 1050, 1050, 1050, 1200, 1500, 1550, 1600, 1550, 1500, 1400, 1250, 1250, 1250, 1250, 1200, 1200, 1200, 1200, 1200],
    DET_lo: [1050, 1050, 1050, 1050, 1050, 1050, 1050, 1050, 1050, 1120, 1200, 1280, 1050, 1050, 1050, 1050, 1050, 1050, 1050, 1050],
    GPF_hi: [1140, 1140, 1140, 1140, 1200, 1500, 1550, 1600, 1550, 1500, 1400, 1250, 1140, 1140, 1140, 1140, 1140, 1140, 1140, 1140],
    GPF_lo: [700, 700, 700, 700, 700, 700, 770, 840, 910, 980, 1140, 1140, 1140, 1140, 1140, 1140, 1140, 1140, 1140, 1140],
    BLU: [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50],
    CGR_hi: [300, 300, 300, 300, 360, 450, 465, 480, 465, 450, 420, 375, 375, 375, 375, 360, 360, 360, 360, 360],
    CGR_lo: [250, 250, 250, 250, 250, 250, 275, 300, 325, 350, 375, 400, 325, 300, 300, 300, 300, 300, 300, 300],
    FRN: [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    HCR: [400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400],
    LOPDEX_hi: [1200, 1200, 1200, 1200, 1440, 1800, 1860, 1920, 1860, 1800, 1680, 1500, 1500, 1500, 1500, 1440, 1440, 1440, 1440, 1440],
    LOPDEX_lo: [1000, 1000, 1000, 1000, 1000, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1300, 1200, 1200, 1200, 1200, 1200, 1200, 1200],
    FAL: [50, 50, 50, 50, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 200, 200, 200, 50, 50, 50],
    COT: [75, 75, 75, 75, 75, 75, 75, 75, 75, 75, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50],
    DOR: [190, 190, 190, 190, 190, 190, 190, 190, 190, 190, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100]
  };
  // Which column(s) each project's release is held to. 'op' = project operating minimum (table notes).
  var PROJECT = {
    HCR: { col: 'HCR' }, BLU: { col: 'BLU' }, FRN: { col: 'FRN' }, FAL: { col: 'FAL' }, COT: { col: 'COT' }, DOR: { col: 'DOR' },
    CGR: { hi: 'CGR_hi', lo: 'CGR_lo' },
    DEX: { hi: 'LOPDEX_hi', lo: 'LOPDEX_lo', op: 1350 },
    LOP: { op: 1350, note: 'Lookout Point releases into Dexter; the BiOp threshold applies to the Dexter release' },
    GPR: { op: 50, note: 'Green Peter minimum dam discharge; the Green Peter/Foster threshold applies to the Foster release' },
    FOS: { hi: 'GPF_hi', lo: 'GPF_lo' },
    BCL: { hi: 'DET_hi', lo: 'DET_lo' },
    DET: { note: 'Detroit releases into Big Cliff; the Detroit/Big Cliff threshold applies to the Big Cliff release' }
  };

  // Pacific calendar month/day of t (DST-independent enough for half-month rows).
  var fMD = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric' }) : null;
  function md(t) {
    if (fMD) { var o = {}; fMD.formatToParts(new Date(t)).forEach(function (p) { o[p.type] = +p.value; }); return [o.month, o.day]; }
    var d = new Date(t - 8 * 3600e3); return [d.getUTCMonth() + 1, d.getUTCDate()];
  }
  function rowIndex(t) {
    var m = md(t), k = m[0] * 100 + m[1], idx = ROWS.length - 1;   // before Feb 1: the 15-Nov row (previous season)
    for (var i = 0; i < ROWS.length; i++) if (k >= ROWS[i][0] * 100 + ROWS[i][1]) idx = i;
    return idx;
  }
  /*
   * Seasonal maximum release (2026 WFOP, in force from 23 Feb 2026; none before): Foster 3,000 cfs during winter
   * steelhead spawning (16 Mar – 15 May) and "3,000 cfs through Sep 30 when possible" in the Chinook spawning period
   * (1 – 30 Sep); Cougar 580 cfs 1 – 30 Sep "when possible"; Table OVE-3: Dexter 3,500 and Fall Creek 400 cfs
   * "through Sep 30, when possible". Soft: the WFOP allows higher outflows in flood events,
   * so the schedule keeps to them unless the pool would end above its governing target.
   * -> { cfs, soft: true, label, src, srcLinks } | null
   */
  var WFOP26 = 'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final/2026%20WFOP%20Chapter%20';
  var EFF_2026 = Date.UTC(2026, 1, 23, 8);
  var MAXES = {
    FOS: [[3, 16, 5, 15, 3000, 'winter steelhead spawning'], [9, 1, 9, 30, 3000, 'Chinook spawning, when possible']],
    CGR: [[9, 1, 9, 30, 580, 'when possible']],
    DEX: [[9, 1, 9, 30, 3500, 'Chinook spawning, when possible']],
    FAL: [[9, 1, 9, 30, 400, 'Chinook spawning, when possible']]
  };
  var OVE3 = { text: 'WFOP 2026 Table OVE-3', url: 'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final/2026%20WFOP%20Chapter%201%20Overview.pdf#page=7' };
  var MAX_LINK = { DEX: OVE3, FAL: OVE3, FOS: { text: 'WFOP 2026 Table SS-3', url: WFOP26 + '3%20South%20Santiam.pdf#page=8' }, CGR: { text: 'WFOP 2026 Table MCK-2', url: WFOP26 + '4%20McKenzie.pdf#page=9' } };
  function projectMax(code, t) {
    var list = MAXES[code];
    if (!list || t == null || t < EFF_2026) return null;
    var m = md(t), k = m[0] * 100 + m[1];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (k >= r[0] * 100 + r[1] && k <= r[2] * 100 + r[3]) return { cfs: r[4], soft: true, label: r[5],
        src: MAX_LINK[code].text.replace('WFOP 2026', '2026 WFOP') + ' maximum flow (' + r[5] + ')', srcLinks: [MAX_LINK[code]] };
    }
    return null;
  }

  /*
   * From 23 Feb 2026 the 2026 WFOP minimums govern where the WFOP publishes one (owner decision 2026-12-05: "use
   * the latest guidance, if it supersedes previous guidance"); elsewhere, and before that date, the BiOp table.
   * Low-flow minimums of the WFOP tables, unconditional (no BiOp high/low level, no water-year tier in the tables):
   * rows [month, day, cfs] from 1 Feb (the last row runs to the next 1 Feb). Not taken: Blue River (MCK-3 repeats
   * Cougar's 300 / 400 cfs, against 50 cfs in the BiOp and releases of 40–220 cfs in 2026 — likely a copy error).
   * Lookout Point: no minimum of its own (the BiOp table's 1,350 cfs operating minimum for Lookout Point/Dexter is
   * superseded by Dexter's 1,200 cfs "year-round"); Detroit and Green Peter as before.
   */
  var WFOP_MIN = {
    HCR: { table: 'MFW-2', url: WFOP26 + '5%20MF%20Willamette.pdf#page=11', rows: [[2, 1, 400]] },
    FAL: { table: 'MFW-3', url: WFOP26 + '5%20MF%20Willamette.pdf#page=13', rows: [[2, 1, 50], [4, 1, 80], [9, 1, 200], [10, 16, 50]] },
    DEX: { table: 'MFW-4', url: WFOP26 + '5%20MF%20Willamette.pdf#page=13', rows: [[2, 1, 1200]] },
    LOP: { table: 'MFW-4', url: WFOP26 + '5%20MF%20Willamette.pdf#page=13', rows: [[2, 1, 0]], note: 'Lookout Point releases into Dexter; Dexter’s WFOP minimum applies to the Dexter release' },
    CGR: { table: 'MCK-2', url: WFOP26 + '4%20McKenzie.pdf#page=9', rows: [[2, 1, 300], [6, 1, 400], [7, 1, 300]] },
    FOS: { table: 'SS-3', url: WFOP26 + '3%20South%20Santiam.pdf#page=8', rows: [[2, 1, 800], [3, 16, 1500], [5, 16, 1100], [7, 1, 800], [9, 1, 1500], [10, 16, 1100]] },
    BCL: { table: 'NS-3', url: WFOP26 + '2%20North%20Santiam.pdf#page=9', rows: [[2, 1, 1000], [3, 16, 1500], [6, 1, 1200], [7, 16, 1000], [9, 1, 1500], [10, 16, 1200]] }
  };
  var MON = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function wfopMin(code, t) {
    var w = WFOP_MIN[code];
    if (!w || t == null || t < EFF_2026) return null;
    var m = md(t), k = m[0] * 100 + m[1], r = w.rows[w.rows.length - 1];
    for (var i = 0; i < w.rows.length; i++) if (k >= w.rows[i][0] * 100 + w.rows[i][1]) r = w.rows[i];
    var link = { text: 'WFOP 2026 Table ' + w.table, url: w.url };
    if (!r[2]) return { cfs: 0, biop: null, op: null, level: null, wfop: true, src: 'no minimum at the dam itself (' + w.note + ')', srcLinks: [link], note: w.note };
    return { cfs: r[2], biop: null, op: null, level: null, wfop: true, src: '2026 WFOP Table ' + w.table + ' minimum (from ' + MON[r[0]] + ' ' + r[1] + ')', srcLinks: [link], note: PROJECT[code].note || null };
  }

  function rowLabel(i) { var r = ROWS[i]; return ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][r[0]] + ' ' + r[1]; }

  /*
   * Minimum release for a project at time t. high: pool at or above 90% of the rule curve (storage), or null
   * if unknown (then the higher level is used, the conservative choice for flow).
   * -> { cfs, biop: cfs|null, op: cfs|null, level: 'high'|'low'|null, src, srcLinks: [{ text, url }], note }
   */
  function projectMin(code, t, high) {
    var p = PROJECT[code];
    if (!p) return null;
    var w = wfopMin(code, t);
    if (w) return w;
    var i = rowIndex(t), col = p.col || (p.hi ? (high === false ? p.lo : p.hi) : null), biop = col ? T[col][i] : null;
    if (biop == null && !p.op) return { cfs: 0, biop: null, op: null, level: null, src: 'no minimum at the dam itself (' + p.note + ')', srcLinks: [LINK_TRIB], note: p.note || null };
    var cfs = Math.max(biop || 0, p.op || 0);
    return { cfs: cfs, biop: biop, op: p.op || null, level: p.hi ? (high === false ? 'low' : 'high') : null,
      src: biop != null ? SRC_TRIB + ' (row from ' + rowLabel(i) + (p.hi ? ', pool ' + (high === false ? '<' : '≥') + ' 90% of rule curve' : '') + ')' + (p.op && p.op > biop ? '; project operating minimum ' + p.op + ' cfs' : '') : 'Project operating minimum ' + p.op + ' cfs (' + SRC_TRIB + ' notes)',
      srcLinks: [LINK_TRIB], note: p.note || null };
  }

  // Mainstem thresholds (Table 2.3-3). tier: 'low' (<80%), 'mid' (80–100%), 'high' (>100%).
  var MAIN = [   // [month, dayFrom, dayTo, {low:[salem7, salemInst, albany], mid:[...], high:[...]}]
    [4, 1, 30, { low: [12000, 12000, null], mid: [15000, 13000, null], high: [17800, 14300, null] }],
    [5, 1, 31, { low: [10000, 8000, null], mid: [13000, 12000, null], high: [15000, 12000, null] }],
    [6, 1, 15, { low: [8000, 8000, 4500], mid: [10000, 10000, 4500], high: [13000, 10500, 4500] }],
    [6, 16, 30, { low: [5500, 5500, 4500], mid: [7000, 7000, 4500], high: [7000, 7000, 4500] }],
    [7, 1, 31, { low: [5000, 5000, 4500], mid: [6000, 5500, 4500], high: [6000, 5500, 4500] }],
    [8, 1, 31, { low: [5000, 5000, 4500], mid: [6500, 6000, 4500], high: [6500, 6000, 4500] }],
    [9, 1, 30, { low: [5000, 5000, 4500], mid: [7000, 6500, 4500], high: [7000, 6500, 4500] }],
    [10, 1, 31, { low: [7500, 6000, 4500], mid: [10000, 8000, 4500], high: [10000, 8000, 4500] }]
  ];
  /*
   * -> { salem7, salemInst, albany, src, srcLinks } (cfs). Nov–Mar: navigation minimums (Salem 6,500, Albany 5,000).
   */
  function mainstemMin(t, tier) {
    var m = md(t), tierK = tier === 'low' || tier === 'high' ? tier : 'mid';
    for (var i = 0; i < MAIN.length; i++) {
      var r = MAIN[i];
      if (m[0] === r[0] && m[1] >= r[1] && m[1] <= r[2]) {
        var v = r[3][tierK];
        return { salem7: v[0], salemInst: v[1], albany: v[2], src: SRC_MAIN + ' (' + (tierK === 'low' ? '<80%' : tierK === 'high' ? '>100%' : '80–100%') + ' water-supply forecast)', srcLinks: [LINK_MAIN] };
      }
    }
    return { salem7: null, salemInst: 6500, albany: 5000, src: SRC_NAV, srcLinks: [LINK_NAV] };
  }

  return { ROWS: ROWS, T: T, PROJECT: PROJECT, SRC_TRIB: SRC_TRIB, SRC_MAIN: SRC_MAIN, SRC_NAV: SRC_NAV, LINKS: { trib: LINK_TRIB, main: LINK_MAIN, nav: LINK_NAV }, rowIndex: rowIndex, projectMin: projectMin, projectMax: projectMax, MAXES: MAXES, WFOP_MIN: WFOP_MIN, wfopMin: wfopMin, mainstemMin: mainstemMin };
});
