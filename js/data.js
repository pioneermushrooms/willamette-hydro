/*
 * Willamette Valley Hydro Dispatch — static configuration + live-data loader.
 *
 * LIVE sources (fetched from the browser, both send Access-Control-Allow-Origin: *):
 *   - USGS NWIS Instantaneous Values (river discharge, gage height, water temperature)
 *   - USACE CWMS Data API, office NWDP (reservoir elevation, storage, outflow,
 *     computed inflow, and the daily rule-curve / water-control-diagram elevation)
 * BPA-wide hydro generation is not CORS-enabled; a GitHub Action writes it to
 * data/bpa.json, which the page reads from the same origin.
 *
 * This file contains NO measured values. Every number shown on the page comes from
 * those sources at runtime, or is derived from them (and labelled as derived).
 * Data is provisional and this is not an official site.
 *
 * Works in the browser (window.HYDRO) and in Node 20+ (module.exports) for check.js.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600 * 1000;
  var DAY = 24 * HOUR;

  var SETTINGS = {
    pollMinutes: 3,
    historyDays: 7,
    staleHours: 3,        // older than this -> STALE (purple, --stale)
    veryStaleHours: 12,   // older than this -> red
    // Reservoir status thresholds used by THIS SITE (not an agency determination).
    ruleBelowFt: 10,      // pool more than 10 ft below rule curve -> "below rule curve"
    ruleAboveFt: 2,       // pool more than 2 ft above rule curve  -> "above rule curve"
    timeoutMs: 30000
  };

  var USGS_IV = 'https://waterservices.usgs.gov/nwis/iv/';
  var CWMS_TS = 'https://cwms-data.usace.army.mil/cwms-data/timeseries';
  var CWMS_ACCEPT = 'application/json;version=2';
  var USACE_PORTAL = 'https://water.sec.usace.army.mil/';

  // USGS parameter codes.
  var PARAM = { flow: '00060', stage: '00065', tempC: '00010', lake: '62614' };

  // ---- USGS river gauges ---------------------------------------------------

  var stations = [
    { id: 'willamette-eugene', site: '14158050', name: 'Willamette at Eugene', short: 'EUGENE',
      river: 'Willamette', usgsName: 'WILLAMETTE RIVER AT EUGENE, OR',
      // No discharge (00060) series is published for this site: chart stage instead.
      params: ['stage', 'tempC'], primary: 'stage',
      map: { x: 205, y: 305, lx: -12, ly: 4, anchor: 'end' } },
    { id: 'willamette-harrisburg', site: '14166000', name: 'Willamette at Harrisburg', short: 'HARRISBURG',
      river: 'Willamette', usgsName: 'WILLAMETTE RIVER AT HARRISBURG, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 195, y: 180, lx: -12, ly: 4, anchor: 'end' } },
    { id: 'mckenzie-vida', site: '14162500', name: 'McKenzie near Vida', short: 'VIDA',
      river: 'McKenzie', usgsName: 'MCKENZIE RIVER NEAR VIDA, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 290, y: 225, lx: 0, ly: -14, anchor: 'middle' } },
    { id: 'mckenzie-leaburg', site: '14163150', name: 'McKenzie below Leaburg Dam', short: 'LEABURG',
      river: 'McKenzie', usgsName: 'MCKENZIE RIVER BLW LEABURG DAM, NR LEABURG, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 272, y: 233, lx: 4, ly: 20, anchor: 'start' } },
    { id: 'mckenzie-coburg', site: '14165500', name: 'McKenzie near Coburg', short: 'COBURG',
      river: 'McKenzie', usgsName: 'MCKENZIE RIVER NEAR COBURG, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 235, y: 248, lx: 0, ly: -14, anchor: 'middle' } },
    { id: 'middle-fork-jasper', site: '14152000', name: 'Middle Fork Willamette at Jasper', short: 'JASPER',
      river: 'Middle Fork Willamette', usgsName: 'MIDDLE FORK WILLAMETTE RIVER AT JASPER, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 245, y: 360, lx: 8, ly: -9, anchor: 'start' } },
    { id: 'coast-fork-goshen', site: '14157500', name: 'Coast Fork Willamette near Goshen', short: 'GOSHEN',
      river: 'Coast Fork Willamette', usgsName: 'COAST FORK WILLAMETTE RIVER NEAR GOSHEN, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 208, y: 400, lx: 12, ly: 4, anchor: 'start' } },
    // Below Fern Ridge (its release plus the Long Tom tributaries); routing.js feeds it into Corvallis. No NWPS forecast.
    { id: 'longtom-monroe', site: '14170000', name: 'Long Tom River at Monroe', short: 'MONROE',
      river: 'Long Tom', usgsName: 'LONG TOM RIVER AT MONROE, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 135, y: 215, lx: -10, ly: 4, anchor: 'end' } },
    // Downstream points with NWS forecasts (NWPS): the mainstem at Albany and Salem, the Santiam action-flow gauges.
    { id: 'willamette-albany', site: '14174000', name: 'Willamette at Albany', short: 'ALBANY',
      river: 'Willamette', usgsName: 'WILLAMETTE RIVER AT ALBANY, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 186, y: 100, lx: -10, ly: 4, anchor: 'end' } },
    { id: 'willamette-salem', site: '14191000', name: 'Willamette at Salem', short: 'SALEM',
      river: 'Willamette', usgsName: 'WILLAMETTE RIVER AT SALEM, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 190, y: 35, lx: -10, ly: 4, anchor: 'end' } },
    { id: 'nsantiam-mehama', site: '14183000', name: 'North Santiam at Mehama', short: 'MEHAMA',
      river: 'North Santiam', usgsName: 'NORTH SANTIAM RIVER AT MEHAMA, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 310, y: 50, lx: 0, ly: -9, anchor: 'middle' } },
    { id: 'santiam-jefferson', site: '14189000', name: 'Santiam at Jefferson', short: 'JEFFERSON',
      river: 'Santiam', usgsName: 'SANTIAM RIVER AT JEFFERSON, OR',
      params: ['flow', 'stage', 'tempC'], primary: 'flow',
      map: { x: 211, y: 61, lx: 0, ly: 15, anchor: 'middle' } }
  ];

  stations.forEach(function (s) {
    s.kind = 'river';
    s.sourceUrl = 'https://waterdata.usgs.gov/monitoring-location/' + s.site + '/';
  });   // (decorateStation below does the same for other basins)

  // ---- USACE reservoirs ----------------------------------------------------
  // Conservation-pool limits are hardcoded from CWMS location levels effective
  // 2026-10-30: "<P>.Elev.Inst.0.Top of Conservation" / "<P>.Elev.Inst.0.Bottom of
  // Conservation" and "<P>.Stor.Inst.0.Top of Conservation" / "...Bottom of
  // Conservation". Dexter has no conservation pool (run-of-river re-regulating
  // dam); its band is "DEX.Elev.Inst.0.Bottom of Power" / "Top of Power".

  var projects = [
    { id: 'lookout-point', code: 'LOP', name: 'Lookout Point', river: 'Middle Fork Willamette',
      purpose: 'Flood control · Hydropower', hydro: true, cbt: true,
      cons: { elevBottom: 825.0, elevTop: 926.0, storBottom: 113619, storTop: 438179 },
      map: { x: 325, y: 430, lx: 12, ly: -6, anchor: 'start' } },
    { id: 'hills-creek', code: 'HCR', name: 'Hills Creek', river: 'Middle Fork Willamette',
      purpose: 'Flood control · Hydropower', hydro: true,
      cons: { elevBottom: 1448.0, elevTop: 1541.0, storBottom: 155400, storTop: 350000 },
      map: { x: 355, y: 455, lx: 12, ly: 4, anchor: 'start' } },
    { id: 'dexter', code: 'DEX', name: 'Dexter', river: 'Middle Fork Willamette',
      purpose: 'Re-regulating · Hydropower', hydro: true, noStorage: true,
      cons: null, powerPool: { elevBottom: 690.0, elevTop: 695.0 },
      map: { x: 295, y: 405, lx: 10, ly: -8, anchor: 'start' } },
    { id: 'green-peter', code: 'GPR', name: 'Green Peter', river: 'Middle Santiam',
      purpose: 'Flood control · Hydropower', hydro: true, cbt: true,
      cons: { elevBottom: 922.0, elevTop: 1010.0, storBottom: 165628, storTop: 424402 },
      map: { x: 330, y: 82, lx: 10, ly: 19, anchor: 'start' } },
    // Santiam projects (they reach the Willamette between Albany and Salem). Detroit releases into Big Cliff
    // (re-regulating, like Dexter below Lookout Point); Green Peter releases into Foster. Limits are CWMS
    // location levels checked 2026-12-03 (DET/FOS Elev and FOS Stor "Bottom/Top of Conservation", BCL
    // "Bottom of Power" / "Top of Operating"). Detroit's 15-min computed inflow series is publicly empty;
    // its hourly one is used.
    { id: 'detroit', code: 'DET', name: 'Detroit', river: 'North Santiam',
      purpose: 'Flood control · Hydropower', hydro: true, cbt: true, inflowSeries: 'DET.Flow-In.Ave.1Hour.6Hours.CBT-COMPUTED-REV',
      cons: { elevBottom: 1450.0, elevTop: 1563.5, storBottom: 148267, storTop: 428754 },
      map: { x: 382, y: 33, lx: -11, ly: -7, anchor: 'end' } },
    { id: 'big-cliff', code: 'BCL', name: 'Big Cliff', river: 'North Santiam',
      purpose: 'Re-regulating · Hydropower', hydro: true, noStorage: true,
      cons: null, powerPool: { elevBottom: 1182.0, elevTop: 1206.0 },
      map: { x: 352, y: 40, lx: -9, ly: 14, anchor: 'end' } },
    { id: 'foster', code: 'FOS', name: 'Foster', river: 'South Santiam',
      purpose: 'Flood control · Hydropower', hydro: true,
      cons: { elevBottom: 613.0, elevTop: 637.0, storBottom: 31100, storTop: 55901 },
      map: { x: 296, y: 74, lx: 0, ly: 17, anchor: 'middle' } },
    { id: 'cougar', code: 'CGR', name: 'Cougar', river: 'South Fork McKenzie',
      purpose: 'Flood control · Hydropower', hydro: true,
      cons: { elevBottom: 1532.0, elevTop: 1690.0, storBottom: 52200, storTop: 189000 },
      map: { x: 345, y: 262, lx: -12, ly: 4, anchor: 'end' } },
    { id: 'fern-ridge', code: 'FRN', name: 'Fern Ridge', river: 'Long Tom',
      purpose: 'Flood control · Irrigation', hydro: false,
      cons: { elevBottom: 353.0, elevTop: 373.5, storBottom: 2800, storTop: 97280 },
      map: { x: 110, y: 255, lx: -12, ly: 4, anchor: 'end' } },
    { id: 'cottage-grove', code: 'COT', name: 'Cottage Grove', river: 'Coast Fork Willamette',
      purpose: 'Flood control', hydro: false,
      cons: { elevBottom: 750.0, elevTop: 790.0, storBottom: 3140, storTop: 31780 },
      map: { x: 185, y: 465, lx: -12, ly: 4, anchor: 'end' } },
    { id: 'dorena', code: 'DOR', name: 'Dorena', river: 'Row River',
      purpose: 'Flood control', hydro: false,
      cons: { elevBottom: 770.5, elevTop: 832.0, storBottom: 7100, storTop: 72100 },
      map: { x: 245, y: 455, lx: 10, ly: 18, anchor: 'start' } },
    // Fall Creek and Blue River: conservation limits are read from CWMS location levels at
    // runtime (consFromLevels) instead of hardcoded; until then the gauge shows elevation only.
    { id: 'fall-creek', code: 'FAL', name: 'Fall Creek', river: 'Fall Creek',
      purpose: 'Flood control', hydro: false, cons: null, consFromLevels: true,
      map: { x: 318, y: 342, lx: 12, ly: 16, anchor: 'start' } },
    { id: 'blue-river', code: 'BLU', name: 'Blue River', river: 'Blue River',
      purpose: 'Flood control', hydro: false, cons: null, consFromLevels: true,
      map: { x: 352, y: 176, lx: -12, ly: 4, anchor: 'end' } }
  ];

  // Overview board rows and project tabs follow the owner's order (other pages keep the basin order above).
  var BOARD_ORDER = ['LOP', 'DEX', 'HCR', 'CGR', 'FAL', 'COT', 'DOR', 'BLU', 'FRN', 'GPR', 'DET', 'BCL', 'FOS'];
  function boardProjects() {
    var rank = function (p) { var i = BOARD_ORDER.indexOf(p.code); return i < 0 ? BOARD_ORDER.length : i; };
    return projects.slice().sort(function (a, b) { return rank(a) - rank(b); });
  }

  // USGS gage directly below each dam. Checked 2026-11-28 over 24 h: at every project listed, the USACE
  // CWMS outflow equals this gage's discharge reading for reading (median difference ≤ 0.2 %), but CWMS
  // posts each value ~15 min later than USGS. Site names verified against USGS. HCRO and FALO sit a
  // little downstream (Salt Creek area, Winberry Creek) but USACE reports them as the outflow.
  // Not listed: LOP (flows into Dexter; hourly CBT average), GPR (the nearest gage is below Foster).
  // Projects without a public below-dam gage height: their tailwater is the next reservoir's pool
  // (Lookout Point releases straight into Dexter Lake, Green Peter into Foster Lake). USACE's own
  // Elev-Tailwater series and the GPRO stage are catalogued but publicly empty (checked 2026-11-29).
  var TAILWATER = {
    LOP: { series: 'DEX.Elev-Forebay.Inst.0.0.MIXED-REV', name: 'Dexter pool', short: 'Dexter pool' },
    GPR: { series: 'FOS.Elev-Forebay.Inst.0.0.MIXED-REV', name: 'Foster pool', short: 'Foster pool' },
    DET: { series: 'BCL.Elev-Forebay.Inst.0.0.MIXED-REV', name: 'Big Cliff pool', short: 'Big Cliff pool' }
  };
  // USGS lake gage at each reservoir: water-surface elevation (62614, NGVD29, the datum of the CWMS
  // forebay series), every 15 min. Used to keep the pool current when USACE's public feed falls behind
  // (on 2026-11-29 every CWMS series stopped ~9.5 h while these stayed current). No gage at Blue River.
  var LAKE_GAGE = { HCR: '14145100', LOP: '14149000', DEX: '14149500', FAL: '14150900', GPR: '14186100',
    CGR: '14159400', FRN: '14168000', COT: '14153000', DOR: '14155000', DET: '14180500', FOS: '14186600' };
  var BELOW_GAGE = {
    HCR: { site: '14145500', short: 'HCRO', name: 'MF Willamette abv Salt Crk nr Oakridge' },
    DEX: { site: '14150000', short: 'DEXO', name: 'Middle Fork Willamette nr Dexter' },
    FAL: { site: '14151000', short: 'FALO', name: 'Fall Creek blw Winberry Creek' },
    COT: { site: '14153500', short: 'COTO', name: 'Coast Fork Willamette blw Cottage Grove Dam' },
    DOR: { site: '14155500', short: 'DORO', name: 'Row River nr Cottage Grove' },
    CGR: { site: '14159500', short: 'CGRO', name: 'South Fork McKenzie nr Rainbow' },
    BLU: { site: '14162200', short: 'BLUO', name: 'Blue River at Blue River' },
    FRN: { site: '14169000', short: 'Long Tom', name: 'Long Tom River nr Alvadore' },
    BCL: { site: '14181500', short: 'NIAO', name: 'North Santiam River at Niagara' },
    FOS: { site: '14187200', short: 'FOSO', name: 'South Santiam River nr Foster' }
  };

  // Measured inflow gauges above a pool (discharge, 00060), for the trend line (js/trendfc.js GAUGES): Fall Creek has
  // Winberry Creek near Lowell next to its lake gage.
  var INFLOW_GAGES = { FAL: ['14150800'] };

  // Water temperature only (00010) where the dam has no below-dam discharge gage in BELOW_GAGE: Green Peter releases
  // into Foster, and its outlet gauge reports temperature (js/temptargets.js DAMS.GPR.gauge).
  var TEMP_GAGE = { GPR: { site: '14186200', short: 'GPRO', name: 'Middle Santiam blw Green Peter Dam' } };
  // Gauges of the 2025 TMDL temperature comparison (release below each dam, inflow above it; js/temptargets.js
  // SURROGATE): water temperature and flow in the live batch, kept per site in snap.tempSites.
  var TEMP_SITES = ['14144790', '14144900', '14145500', '14148000', '14149011', '14150000', '14150250', '14150290', '14151000', '14152500',
    '14153500', '14154500', '14155500', '14159200', '14159500', '14161100', '14161500', '14162200', '14166500', '14169000', '14178000',
    '14179000', '14180520', '14181500', '14185000', '14185800', '14185900', '14186200', '14187200'];

  // Fills a project's derived fields (gauges, CWMS series names, links). o: { gage, tempGage, tail, lake, office } — the
  // basin's tables for this project (js/basins/*.js pass their own; the Willamette uses the tables above).
  function decorateProject(p, o) {
    var c = p.code, office = o.office || 'NWDP';
    p.kind = 'reservoir';
    p.office = office;
    p.gage = o.gage || null;
    p.tempGage = o.tempGage || p.gage;
    p.tail = o.tail || null;
    p.lake = o.lake || null;
    p.inGages = o.inGages || null;
    // Only series verified to return public data are listed.
    p.series = {
      elev: { name: c + '.Elev-Forebay.Inst.0.0.MIXED-REV', unit: 'ft' },
      stor: p.noStorage ? null : { name: c + '.Stor.Inst.0.0.MIXED-COMPUTED-REV', unit: 'ac-ft' },
      out: { name: p.cbt ? c + '.Flow-Out.Ave.1Hour.1Hour.CBT-REV' : c + '.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV', unit: 'cfs' },
      inflow: { name: p.inflowSeries || c + (p.cbt ? '.Flow-In.Ave.15Minutes.6Hours.CBT-COMPUTED-REV' : '.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV'), unit: 'cfs' },
      rule: { name: c + '.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC', unit: 'ft' },
      tail: p.tail ? { name: p.tail.series, unit: 'ft' } : null
    };
    p.sourceUrl = USACE_PORTAL;
    // Without begin/end CWMS returns the last 24 h; browsers receive XML, other clients JSON.
    p.apiUrl = CWMS_TS + '?office=' + office + '&name=' + encodeURIComponent(p.series.elev.name) + '&unit=ft';
    return p;
  }
  projects.forEach(function (p) {
    var c = p.code;
    decorateProject(p, { gage: BELOW_GAGE[c], tempGage: TEMP_GAGE[c], tail: TAILWATER[c], lake: LAKE_GAGE[c], inGages: INFLOW_GAGES[c] });
  });
  function decorateStation(s) {
    s.kind = 'river';
    s.sourceUrl = 'https://waterdata.usgs.gov/monitoring-location/' + s.site + '/';
    return s;
  }

  // ---- Schematic map geometry (viewBox 0 0 440 500, north up, not to scale) -

  var basinMap = {
    viewBox: [0, 0, 440, 500],
    // Listed upstream -> downstream so the flow animation runs downstream.
    rivers: [
      { id: 'willamette', label: 'WILLAMETTE', main: true,
        points: [[220, 335], [205, 305], [203, 275], [205, 250], [198, 215], [195, 180], [182, 140], [186, 100], [192, 60], [190, 35], [188, 10]],
        labelAt: [172, 112], labelRotate: -82 },
      { id: 'mckenzie', label: 'McKENZIE',
        points: [[425, 174], [360, 202], [330, 215], [290, 225], [272, 233], [260, 238], [235, 248], [205, 250]],
        labelAt: [372, 188], labelRotate: -18 },
      { id: 'blue', label: 'BLUE R.',
        points: [[368, 140], [358, 160], [352, 176], [348, 192], [345, 208]],
        labelAt: [372, 152], labelRotate: -70 },
      { id: 'sf-mckenzie', label: 'S.F. McKENZIE',
        points: [[352, 310], [348, 285], [345, 262], [338, 238], [330, 215]],
        labelAt: [366, 318], labelRotate: -80 },
      { id: 'middle-fork', label: 'MIDDLE FORK',
        points: [[425, 492], [355, 455], [325, 430], [295, 405], [268, 382], [245, 360], [220, 335]],
        labelAt: [314, 447], labelRotate: 40 },
      { id: 'fall-creek', label: 'FALL CR.',
        points: [[372, 318], [342, 330], [318, 342], [290, 360], [262, 377]],
        labelAt: [278, 380], labelRotate: -32 },
      { id: 'coast-fork', label: 'COAST FORK',
        points: [[178, 498], [185, 465], [195, 435], [208, 400], [215, 365], [220, 335]],
        labelAt: [178, 446], labelRotate: -72 },
      { id: 'row', label: 'ROW R.',
        points: [[285, 480], [245, 455], [215, 444], [195, 435]],
        labelAt: [278, 494], labelRotate: 0 },
      { id: 'long-tom', label: 'LONG TOM',
        points: [[40, 345], [70, 300], [110, 255], [135, 215], [160, 175], [182, 140]],
        labelAt: [68, 332], labelRotate: -52 },
      { id: 'n-santiam', label: 'N. SANTIAM',
        points: [[430, 26], [382, 33], [352, 40], [310, 50], [262, 58], [230, 63]],
        labelAt: [372, 16], labelRotate: -8 },
      { id: 'santiam', label: 'SANTIAM',
        points: [[428, 106], [360, 90], [330, 82], [296, 74], [280, 70], [230, 63], [211, 61], [192, 60]],
        labelAt: [214, 78], labelRotate: -8 }
    ],
    places: [
      { label: 'EUGENE · SPRINGFIELD', x: 228, y: 318, anchor: 'start' },
      { label: 'TO ALBANY / SALEM ↑', x: 196, y: 22, anchor: 'start' }
    ]
  };

  // ---- Basins ----------------------------------------------------------------
  // The Willamette is the default everywhere (H.projects, H.stations, H.basinMap are its tables, unchanged). Other
  // basins register a config of the same shape from js/basins/<id>.js: { id, name, office, stations, projects,
  // basinMap, BOARD_ORDER, tempSites, meta, … }. loadAll({ basin: id }) loads one.
  var WILL_STATIONS = stations, WILL_PROJECTS = projects, WILL_TEMP = TEMP_SITES;
  var basins = {
    willamette: { id: 'willamette', name: 'Willamette', office: 'NWDP', stations: stations, projects: projects, basinMap: basinMap,
      BOARD_ORDER: BOARD_ORDER, tempSites: TEMP_SITES, dataDir: 'data/', isDefault: true }
  };
  function basin(id) { return basins[id || 'willamette'] || null; }
  // Registers a basin config: decorates its stations and projects (projects carry their gauges as gage / tempGage /
  // lake / tail, like the Willamette tables). Returns the config.
  function registerBasin(cfg) {
    if (!cfg || !cfg.id || basins[cfg.id]) throw new Error('registerBasin: missing or duplicate id');
    cfg.stations.forEach(decorateStation);
    cfg.projects.forEach(function (p) { decorateProject(p, { gage: p.gage, tempGage: p.tempGage, tail: p.tail, lake: p.lake, office: cfg.office }); });
    cfg.dataDir = cfg.dataDir || 'data/' + cfg.id + '/';
    basins[cfg.id] = cfg;
    return cfg;
  }

  // ---- Fetch helpers -------------------------------------------------------

  /*
   * HTTP with timeouts and a per-host circuit breaker. createHttp(getFetch) builds one (check.js gets its own with a
   * fake fetch); the module's own uses the global fetch.
   *   fetchWithTimeout(url, opts, ms, read): read 'json' | 'text' reads the body inside the same timeout (a server that
   *     sends headers and then stalls must not hang the caller; on 2026-12-29 CWMS accepted connections and never answered).
   *   Breaker: after BREAK_AFTER consecutive timeouts / network errors / HTTP 5xx, requests to that host fail at once
   *     ('<host> not responding') for BREAK_MS, then one is let through again; a success closes it. An outage then costs
   *     one or two timeouts, not one per series (alerts run: 13 projects × 3 series × 2 tries × 30 s).
   *   fetchJson(url, opts, ms, tries): `tries` attempts (default 2), pausing 1.5 s, 3 s, … between them; retries network
   *     errors, timeouts and HTTP 5xx, never 4xx; fails at once while the host's breaker is open.
   */
  var BREAK_AFTER = 2, BREAK_MS = 10 * 60e3;
  function hostOf(url) { var m = /^https?:\/\/([^\/]+)/.exec(url || ''); return m ? m[1] : ''; }
  function createHttp(getFetch) {
    var breakers = {};
    function fetchWithTimeout(url, opts, ms, read) {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms || SETTINGS.timeoutMs) : null;
      var o = Object.assign({}, opts || {});
      if (ctrl) o.signal = ctrl.signal;
      return getFetch()(url, o).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return read ? res[read]() : res;
      }).then(null, function (err) {
        throw new Error(err && err.name === 'AbortError' ? 'timeout' : (err && err.message) || 'network error');
      }).finally(function () { if (timer) clearTimeout(timer); });
    }
    function hostDown(host) { var b = breakers[host]; return b && b.until && b.until > Date.now() ? b : null; }
    function noteResult(host, ok) {
      if (ok) { delete breakers[host]; return; }
      var b = breakers[host] || (breakers[host] = { fails: 0, since: Date.now() });
      b.fails++;
      if (b.fails >= BREAK_AFTER) b.until = Date.now() + BREAK_MS;
    }
    function fetchJson(url, opts, ms, tries) {
      var max = tries || 2, n = 0, host = hostOf(url);
      var attempt = function () {
        n++;
        if (hostDown(host)) return Promise.reject(new Error(host + ' not responding'));
        return fetchWithTimeout(url, opts, ms, 'json').then(function (j) { noteResult(host, true); return j; }, function (err) {
          if (/^HTTP 4/.test(err.message)) throw err;
          noteResult(host, false);
          if (n >= max || hostDown(host)) throw err;
          return new Promise(function (res) { setTimeout(res, 1500 * n); }).then(attempt);
        });
      };
      return attempt();
    }
    // { down, since (first failure of the current run of failures, ms), fails } for a host (default: CWMS).
    function status(host) { var h = host || 'cwms-data.usace.army.mil', b = breakers[h]; return { down: !!hostDown(h), since: b ? b.since : null, fails: b ? b.fails : 0 }; }
    return { fetchWithTimeout: fetchWithTimeout, fetchJson: fetchJson, status: status, reset: function () { breakers = {}; } };
  }
  var HTTP = createHttp(function () { return fetch; });
  var fetchWithTimeout = HTTP.fetchWithTimeout, fetchJson = HTTP.fetchJson;

  // Shared HTTP helper, also exported for the other modules (js/cwms-levels.js, js/nwps.js). Calls go through
  // http.fetchJson so one replacement (tests, an outage) covers every fetch.
  var http = { fetchJson: fetchJson, cwmsAccept: CWMS_ACCEPT, cwmsBase: 'https://cwms-data.usace.army.mil/cwms-data/', status: HTTP.status, hostOf: hostOf, create: createHttp };

  // ---- USGS: Water Data API (default) or the legacy WaterServices, one interface ---------------
  //
  // USGS retires waterservices.usgs.gov on 2027-02-22 (intentional slowdowns and outages from January 2027).
  // Its replacement is the Water Data API (api.waterdata.usgs.gov, OGC API; CORS *, no key needed;
  // continuous = instantaneous values, daily = daily values; ≤ 50,000 features per page, cursor paging).
  // usgsFetch(q) asks the chosen source and returns the legacy WaterServices JSON shape
  // ({ value: { timeSeries: [...] } }), so every parser stays the same. If the chosen source fails it
  // tries the other one once (until February). The choice is remembered per browser (localStorage).
  //   q: { sites: [site...], codes: [param...], period: 'PT3H'|'P7D'..., or start/end (ms),
  //        daily: bool, stat: '00003' (daily mean) | null, withLocations: bool (adds coordinates) }
  var USGS_API = 'https://api.waterdata.usgs.gov/ogcapi/v0/collections/';
  var USGS_DV = 'https://waterservices.usgs.gov/nwis/dv/';
  var USGS_SOURCES = { api: 'USGS Water Data API', legacy: 'USGS WaterServices (legacy)' };
  var usgsState = { source: 'api', lastUsed: null, fellBack: false, error: null };
  try { if (typeof localStorage !== 'undefined' && localStorage.getItem('wvhd:usgs-src') === 'legacy') usgsState.source = 'legacy'; } catch (e) { /* storage blocked */ }
  function setUsgsSource(src) {
    usgsState.source = src === 'legacy' ? 'legacy' : 'api';
    try { localStorage.setItem('wvhd:usgs-src', usgsState.source); } catch (e) { /* storage blocked */ }
  }
  var STAT_OPTION = { '00003': 'Mean', '32400': 'Observation at 24:00', '00001': 'Maximum', '00002': 'Minimum' };
  function isoDate(t) { return new Date(t).toISOString().slice(0, 10); }

  function legacyUrl(q) {
    var base = q.daily ? USGS_DV : USGS_IV;
    var when = q.period ? '&period=' + q.period
      : q.daily ? '&startDT=' + isoDate(q.start) + (q.end ? '&endDT=' + isoDate(q.end) : '')
        : '&startDT=' + new Date(q.start).toISOString().slice(0, 19) + 'Z' + (q.end ? '&endDT=' + new Date(q.end).toISOString().slice(0, 19) + 'Z' : '');
    return base + '?format=json&sites=' + q.sites.join(',') + '&parameterCd=' + q.codes.join(',') + (q.daily && q.stat ? '&statCd=' + q.stat : '') + when + '&siteStatus=all';
  }
  function apiUrl(q) {
    var when = q.period ? q.period : q.daily ? isoDate(q.start) + '/' + isoDate(q.end || Date.now())
      : new Date(q.start).toISOString().slice(0, 19) + 'Z/' + new Date(q.end || Date.now()).toISOString().slice(0, 19) + 'Z';
    return USGS_API + (q.daily ? 'daily' : 'continuous') + '/items?f=json&skipGeometry=true&limit=50000' +
      '&monitoring_location_id=' + q.sites.map(function (x) { return 'USGS-' + x; }).join(',') + '&parameter_code=' + q.codes.join(',') +
      (q.daily && q.stat ? '&statistic_id=' + q.stat : '') + '&time=' + encodeURIComponent(when) +
      '&properties=monitoring_location_id,parameter_code,statistic_id,time,value,unit_of_measure,approval_status,qualifier';
  }
  var locCache = {};
  function apiLocations(sites) {
    var need = sites.filter(function (x) { return !locCache[x]; });
    if (!need.length) return Promise.resolve(locCache);
    return http.fetchJson(USGS_API + 'monitoring-locations/items?f=json&limit=200&id=' + need.map(function (x) { return 'USGS-' + x; }).join(','), {}, 30000, 1).then(function (j) {
      ((j && j.features) || []).forEach(function (f) {
        var id = String((f.properties && (f.properties.monitoring_location_number || f.properties.id)) || f.id || '').replace(/^USGS-/, ''), c = f.geometry && f.geometry.coordinates;
        if (id) locCache[id] = { name: f.properties && f.properties.monitoring_location_name, lat: c ? +c[1] : null, lon: c ? +c[0] : null };
      });
      return locCache;
    }, function () { return locCache; });
  }
  // Water Data API features -> legacy JSON shape (one timeSeries per site × parameter × statistic).
  function apiToLegacy(features, q, locs) {
    var by = {};
    features.forEach(function (f) {
      var p = f.properties || {}, site = String(p.monitoring_location_id || '').replace(/^USGS-/, '');
      if (!site || p.value == null || p.value === '') return;
      var key = site + '|' + p.parameter_code + '|' + (p.statistic_id || '');
      var ts = by[key];
      if (!ts) {
        var lc = locs && locs[site];
        ts = by[key] = { sourceInfo: { siteName: lc && lc.name || site, siteCode: [{ value: site }], geoLocation: lc && lc.lat != null ? { geogLocation: { latitude: lc.lat, longitude: lc.lon } } : null },
          variable: { variableCode: [{ value: p.parameter_code }], noDataValue: -999999, unit: { unitCode: p.unit_of_measure || '' },
            options: { option: [{ value: STAT_OPTION[p.statistic_id] || p.statistic_id || '' }] } }, values: [{ value: [] }], _pts: [] };
      }
      var ql = [p.approval_status === 'Approved' ? 'A' : 'P'].concat(p.qualifier ? (Array.isArray(p.qualifier) ? p.qualifier : String(p.qualifier).split(/[,\s]+/)) : []).filter(Boolean);
      ts._pts.push({ value: String(p.value), dateTime: q.daily ? String(p.time).slice(0, 10) + 'T00:00:00.000' : p.time, qualifiers: ql, _t: Date.parse(p.time) });
    });
    return { value: { timeSeries: Object.keys(by).map(function (k) {
      var ts = by[k]; ts._pts.sort(function (a, b) { return a._t - b._t; });
      ts.values[0].value = ts._pts.map(function (x) { return { value: x.value, dateTime: x.dateTime, qualifiers: x.qualifiers }; });
      delete ts._pts; return ts;
    }) }, source: 'api' };
  }
  // CSV rows -> the same feature objects the JSON response has ({ properties }), for apiToLegacy.
  function csvFeatures(text) {
    var lines = String(text || '').split(/\r?\n/), head = null, out = [];
    var split = function (line) {
      var r = [], cur = '', q = false;
      for (var i = 0; i < line.length; i++) {
        var c = line[i];
        if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
        else if (c === '"') q = true; else if (c === ',') { r.push(cur); cur = ''; } else cur += c;
      }
      r.push(cur); return r;
    };
    lines.forEach(function (line) {
      if (!line) return;
      var f = split(line);
      if (!head) { head = f; return; }
      var p = {};
      head.forEach(function (h, i) { p[h] = f[i] === '' ? null : f[i]; });
      if (p.time) p.time = String(p.time).replace(' ', 'T');
      if (p.qualifier) p.qualifier = String(p.qualifier).replace(/[\[\]'"]/g, '');
      out.push({ properties: p });
    });
    return out;
  }
  var CSV_LIMIT = 50000;
  // JSON with cursor paging (the fallback when a CSV answer reaches the row limit).
  function fetchApiJson(q, ms) {
    var feats = [], pages = 0;
    var page = function (url) {
      return http.fetchJson(url, {}, ms || SETTINGS.timeoutMs, 2).then(function (j) {
        feats = feats.concat((j && j.features) || []);
        var next = ((j && j.links) || []).filter(function (l) { return l.rel === 'next'; })[0];
        if (next && next.href && ++pages < 20 && (j.features || []).length) return page(next.href);
      });
    };
    return page(apiUrl(q)).then(function () { return feats; });
  }
  // CSV is about a tenth of the JSON size (160 KB vs 1.4 MB gzipped for the 7-day load). Large queries are
  // split by site so each answer stays under the 50,000-row limit; one that reaches it is re-asked as JSON.
  function fetchApiCsv(q, ms) {
    return fetchWithTimeout(apiUrl(q).replace('f=json', 'f=csv'), {}, ms || SETTINGS.timeoutMs, 'text').then(function (t) {
      var f = csvFeatures(t);
      return f.length >= CSV_LIMIT ? fetchApiJson(q, ms) : f;
    });
  }
  function fetchApi(q, ms) {
    var long = !q.daily && (!q.period || !/^PT/.test(q.period)), chunk = long ? 8 : 40, groups = [];
    for (var i = 0; i < q.sites.length; i += chunk) groups.push(Object.assign({}, q, { sites: q.sites.slice(i, i + chunk) }));
    return Promise.all([Promise.all(groups.map(function (g) { return fetchApiCsv(g, ms); })), q.withLocations ? apiLocations(q.sites) : Promise.resolve(null)])
      .then(function (r) { return apiToLegacy([].concat.apply([], r[0]), q, r[1]); });
  }
  function fetchLegacy(q, ms) { return http.fetchJson(legacyUrl(q), {}, ms || SETTINGS.timeoutMs, 2).then(function (j) { if (j) j.source = 'legacy'; return j; }); }
  function usgsFetch(q, ms) {
    var first = usgsState.source, other = first === 'api' ? 'legacy' : 'api', go = function (src) { return src === 'api' ? fetchApi(q, ms) : fetchLegacy(q, ms); };
    return go(first).then(function (j) { usgsState.lastUsed = first; usgsState.fellBack = false; usgsState.error = null; return j; }, function (err) {
      usgsState.error = (USGS_SOURCES[first] || first) + ': ' + err.message;
      return go(other).then(function (j) { usgsState.lastUsed = other; usgsState.fellBack = true; return j; });
    });
  }

  // Runs promise-returning tasks with at most `n` in flight.
  function limit(n) {
    var active = 0, queue = [];
    function next() {
      if (active >= n || !queue.length) return;
      active++;
      var job = queue.shift();
      job.fn().then(job.resolve, job.reject).finally(function () { active--; next(); });
    }
    return function (fn) {
      return new Promise(function (resolve, reject) { queue.push({ fn: fn, resolve: resolve, reject: reject }); next(); });
    };
  }

  function emptySeries(meta) {
    return Object.assign({ t: [], v: [], q: null }, meta || {});
  }

  // ---- USGS ----------------------------------------------------------------

  // hours (optional): only the last N hours (incremental refresh).
  function usgsSites(b) {
    var sts = b ? b.stations : stations, prj = b ? b.projects : projects;
    var TEMP_SITES = b ? b.tempSites || [] : WILL_TEMP;   // the basin's temperature gauges (Willamette: the TMDL list)
    return sts.map(function (s) { return s.site; }).concat(prj.filter(function (p) { return p.gage; }).map(function (p) { return p.gage.site; }))
      .concat(prj.filter(function (p) { return p.tempGage && p.tempGage !== p.gage; }).map(function (p) { return p.tempGage.site; }))
      .concat(prj.filter(function (p) { return p.lake; }).map(function (p) { return p.lake; }))
      .concat(prj.reduce(function (a, p) { return a.concat(p.inGages || []); }, []))
      .reduce(function (a, s) { if (a.indexOf(s) < 0) a.push(s); return a; }, [])
      .concat(TEMP_SITES).reduce(function (a, s) { if (a.indexOf(s) < 0) a.push(s); return a; }, []);
  }
  // Legacy WaterServices URL for the live request (kept for the toggle, the tests and the Sources page).
  function usgsUrl(days, hours, b) {
    var sites = usgsSites(b).join(',');
    return USGS_IV + '?format=json&sites=' + sites + '&parameterCd=00060,00065,00010,62614&period=' + (hours ? 'PT' + Math.ceil(hours) + 'H' : 'P' + (days || SETTINGS.historyDays) + 'D');
  }

  /*
   * Incremental refresh: a series covering [a's start, now] from the stored series `a` and a short
   * fresh fetch `b`. Points of `a` at or after b's first stamp are replaced by b (revisions win);
   * points older than keepFrom are dropped. An empty or missing `b` keeps `a`.
   */
  /*
   * A USACE series continued with a USGS series' readings newer than USACE's last one (more than 20 min
   * newer), for when USACE's public feed falls behind. Returns the USACE series itself when USGS adds
   * nothing; otherwise a new series with .usgsFrom (first USGS time) and .cwmsLast (USACE's last time).
   */
  function continueWith(cwms, usgs) {
    if (!usgs || !usgs.t || !usgs.t.length) return cwms;
    var last = cwms && cwms.t && cwms.t.length ? cwms.t[cwms.t.length - 1] : -Infinity, i = 0;
    while (i < usgs.t.length && usgs.t[i] <= last + 20 * 60000) i++;
    if (i >= usgs.t.length) return cwms;
    var out = Object.assign({}, cwms || {}, { t: (cwms && cwms.t ? cwms.t : []).concat(usgs.t.slice(i)), v: (cwms && cwms.v ? cwms.v : []).concat(usgs.v.slice(i)), q: null });
    out.usgsFrom = usgs.t[i]; out.cwmsLast = isFinite(last) ? last : null;
    return out;
  }

  function spliceSeries(a, b, keepFrom) {
    if (!b || !b.t || !b.t.length) return a || b;
    if (!a || !a.t || !a.t.length) return b;
    var t0 = b.t[0], out = Object.assign({}, b, { t: [], v: [], q: a.q || b.q ? [] : null });
    for (var i = 0; i < a.t.length; i++) {
      if (a.t[i] >= t0) break;
      if (a.t[i] < keepFrom) continue;
      out.t.push(a.t[i]); out.v.push(a.v[i]); if (out.q) out.q.push(a.q ? a.q[i] : null);
    }
    for (i = 0; i < b.t.length; i++) { out.t.push(b.t[i]); out.v.push(b.v[i]); if (out.q) out.q.push(b.q ? b.q[i] : null); }
    return out;
  }

  // Returns { <site>: { flow: Series, stage: Series, tempC: Series } } (only series present in the response).
  function parseUsgs(json) {
    var byCode = {};
    Object.keys(PARAM).forEach(function (k) { byCode[PARAM[k]] = k; });
    var out = {};
    var list = (json && json.value && json.value.timeSeries) || [];
    list.forEach(function (ts) {
      var site = ts.sourceInfo && ts.sourceInfo.siteCode && ts.sourceInfo.siteCode[0] && ts.sourceInfo.siteCode[0].value;
      var code = ts.variable && ts.variable.variableCode && ts.variable.variableCode[0] && ts.variable.variableCode[0].value;
      var key = byCode[code];
      if (!site || !key) return;
      var noData = ts.variable.noDataValue;
      var s = emptySeries({ source: 'USGS', param: code, unit: ts.variable.unit && ts.variable.unit.unitCode, q: [] });
      (ts.values || []).forEach(function (block) {
        (block.value || []).forEach(function (pt) {
          var v = parseFloat(pt.value);
          var t = Date.parse(pt.dateTime);
          if (!isFinite(v) || !isFinite(t) || v === noData || v <= -999999) return;
          s.t.push(t); s.v.push(v); s.q.push((pt.qualifiers || []).join(','));
        });
      });
      sortSeries(s);
      out[site] = out[site] || {};
      out[site][key] = s;
    });
    return out;
  }

  // ---- USACE CWMS ----------------------------------------------------------

  // ---- Source links (one per displayed value) --------------------------------
  // A page a person can open to check a value: the raw CWMS series (last 24 h; browsers get XML)
  // or the USGS monitoring-location page for a site, opened on one parameter when given.
  function cwmsSeriesPage(name, unit) {
    return CWMS_TS + '?office=NWDP&name=' + encodeURIComponent(name) + '&unit=' + encodeURIComponent(unit || 'EN');
  }
  function usgsSitePage(site, pcode) {
    return 'https://waterdata.usgs.gov/monitoring-location/' + site + '/' + (pcode ? '#parameterCode=' + pcode + '&period=P7D' : '');
  }
  function escHtml(x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // Small "↗" link placed next to a value. src: { cwms: name, unit } or { usgs: site, param }.
  function srcLink(src) {
    if (!src) return '';
    var href = src.cwms ? cwmsSeriesPage(src.cwms, src.unit) : usgsSitePage(src.usgs, src.param);
    var title = src.cwms ? 'Source: USACE CWMS ' + src.cwms + ' (raw data, last 24 h)' : 'Source: USGS ' + src.usgs + (src.param ? ' parameter ' + src.param : '');
    return ' <a class="src-link" href="' + escHtml(href) + '" target="_blank" rel="noopener" title="' + escHtml(title) + '" aria-label="' + escHtml(title) + '">↗</a>';
  }
  // Escapes a plain-text source note and turns CWMS series names and USGS site numbers into links.
  var CWMS_NAME_RE = /\b[A-Z][A-Z0-9]{1,7}(?:-[A-Za-z0-9]+)?\.[A-Za-z0-9%-]+\.(?:Inst|Ave|Max|Min|Total|Const)\.[A-Za-z0-9~]+\.[A-Za-z0-9~]+\.[A-Za-z0-9-]*[A-Za-z0-9]/g;
  var USGS_SITE_RE = /\b14\d{6}(?:\d{7})?\b/g;
  function linkSources(text) {
    var t = String(text == null ? '' : text), out = '', last = 0, hits = [], m;
    CWMS_NAME_RE.lastIndex = 0; USGS_SITE_RE.lastIndex = 0;
    while ((m = CWMS_NAME_RE.exec(t))) hits.push({ i: m.index, s: m[0], cwms: true });
    while ((m = USGS_SITE_RE.exec(t))) if (!hits.some(function (h) { return m.index >= h.i && m.index < h.i + h.s.length; })) hits.push({ i: m.index, s: m[0] });
    hits.sort(function (a, b) { return a.i - b.i; }).forEach(function (h) {
      var href = h.cwms ? cwmsSeriesPage(h.s) : usgsSitePage(h.s);
      out += escHtml(t.slice(last, h.i)) + '<a href="' + escHtml(href) + '" target="_blank" rel="noopener">' + escHtml(h.s) + '</a>';
      last = h.i + h.s.length;
    });
    return out + escHtml(t.slice(last));
  }


  function cwmsUrl(name, unit, begin, end, page) {
    var q = 'office=NWDP&name=' + encodeURIComponent(name) + '&unit=' + encodeURIComponent(unit) +
      '&begin=' + new Date(begin).toISOString() + '&end=' + new Date(end).toISOString() + '&page-size=5000';
    if (page) q += '&page=' + encodeURIComponent(page);
    return CWMS_TS + '?' + q;
  }

  // Fetches one series, following pagination. Null values are dropped.
  function fetchCwms(spec, begin, end) {
    var s = emptySeries({ source: 'USACE CWMS', name: spec.name, unit: spec.unit });
    var guard = 0;
    function page(cursor) {
      return http.fetchJson(cwmsUrl(spec.name, spec.unit, begin, end, cursor), { headers: { Accept: CWMS_ACCEPT } }).then(function (j) {
        (j.values || []).forEach(function (row) {
          if (row && row[1] != null && isFinite(row[1])) { s.t.push(row[0]); s.v.push(row[1]); }
        });
        if (j['next-page'] && ++guard < 10) return page(j['next-page']);
        sortSeries(s);
        return s;
      });
    }
    // Rule curves are reference data: when CWMS fails, the copy bundled with the site (js/ref.js) stands in.
    return page(null).then(null, function (err) {
      var R = refModule(), code = R && R.ruleCode(spec.name);
      if (!code) throw err;
      return R.rule(code, begin, end).then(null, function () { throw err; });
    });
  }

  // js/ref.js once loaded (browser: HYDRO.ref; Node: set as require('./data.js').ref).
  function refModule() {
    if (typeof self !== 'undefined' && self.HYDRO && self.HYDRO.ref) return self.HYDRO.ref;
    return typeof module === 'object' && module.exports && module.exports.ref || null;
  }

  function sortSeries(s) {
    var idx = s.t.map(function (_, i) { return i; }).sort(function (a, b) { return s.t[a] - s.t[b]; });
    var sorted = idx.every(function (v, i) { return v === i; });
    if (sorted) return;
    s.t = idx.map(function (i) { return s.t[i]; });
    s.v = idx.map(function (i) { return s.v[i]; });
    if (s.q) { var q = s.q; s.q = idx.map(function (i) { return q[i]; }); }
  }

  // ---- Loader --------------------------------------------------------------

  /*
   * Loads everything. Never throws; failures are reported per source/series.
   * opts.bpaUrl: URL of data/bpa.json (browser) or null to skip.
   */
  // opts.basin: a basin id ('willamette' default, 'rogue', … see basins); its stations / projects / temperature gauges.
  function loadAll(opts) {
    opts = opts || {};
    var B = opts.basin ? basin(opts.basin) : null;
    if (opts.basin && !B) return Promise.reject(new Error('unknown basin ' + opts.basin));
    var stations = B ? B.stations : WILL_STATIONS, projects = B ? B.projects : WILL_PROJECTS, TEMP_SITES = B ? B.tempSites || [] : WILL_TEMP;
    var now = opts.now || Date.now();
    var begin = now - SETTINGS.historyDays * DAY;
    // opts.since: only fetch from this time on (the caller splices onto what it already has).
    if (opts.since) begin = Math.max(begin, opts.since);
    var snap = {
      startedAt: now, fetchedAt: null, since: opts.since || null,
      stations: {}, projects: {}, tempSites: {}, bpa: null,
      sources: {
        usgs: { ok: false, error: null, series: 0 },
        cwms: { ok: 0, failed: 0, empty: 0, errors: [] },
        bpa: { ok: false, error: null, skipped: !opts.bpaUrl }
      }
    };

    var usgsP = usgsFetch({ sites: usgsSites(B), codes: ['00060', '00065', '00010', '62614'], withLocations: true,
      period: opts.since ? 'PT' + Math.ceil((now - begin) / HOUR) + 'H' : 'P' + SETTINGS.historyDays + 'D' }, 45000).then(function (j) {
      snap.sources.usgs.via = j && j.source;
      var parsed = parseUsgs(j);
      // Gauge coordinates from the same response (used for each gauge's local weather).
      ((j && j.value && j.value.timeSeries) || []).forEach(function (ts) {
        var si = ts.sourceInfo || {}, code = si.siteCode && si.siteCode[0] && si.siteCode[0].value, gl = si.geoLocation && si.geoLocation.geogLocation;
        if (!code || !gl || !isFinite(gl.latitude) || !isFinite(gl.longitude)) return;
        stations.forEach(function (st) { if (st.site === code && st.lat == null) { st.lat = +gl.latitude; st.lon = +gl.longitude; } });
      });
      stations.forEach(function (st) {
        snap.stations[st.id] = parsed[st.site] || {};
        Object.keys(snap.stations[st.id]).forEach(function (k) { if (snap.stations[st.id][k].t.length) snap.sources.usgs.series++; });
      });
      // Below-dam gage discharge on each project (same request).
      projects.forEach(function (p) {
        if (p.lake && snap.projects[p.id]) snap.projects[p.id].lake = (parsed[p.lake] || {}).lake || null;   // USGS lake elevation
        if (p.inGages && snap.projects[p.id]) snap.projects[p.id].inGages = p.inGages.reduce(function (o, g) { o[g] = (parsed[g] || {}).flow || null; return o; }, {});   // inflow gauges (cfs)
        if (p.tempGage && snap.projects[p.id]) snap.projects[p.id].gageTempC = (parsed[p.tempGage.site] || {}).tempC || null;   // water temperature (°C)
        if (!p.gage || !snap.projects[p.id]) return;
        snap.projects[p.id].gage = (parsed[p.gage.site] || {}).flow || null;
        snap.projects[p.id].gageHt = (parsed[p.gage.site] || {}).stage || null;   // gage height (ft), same gage
      });
      // TMDL temperature gauges: water temperature and flow per site.
      TEMP_SITES.forEach(function (s) { var x = parsed[s] || {}; snap.tempSites[s] = { tempC: x.tempC || null, flow: x.flow || null }; });
      snap.sources.usgs.ok = true;
    }, function (err) {
      stations.forEach(function (st) { snap.stations[st.id] = {}; });
      snap.sources.usgs.error = err.message;
    });

    var jobs = [], run = limit(8);
    projects.forEach(function (p) {
      snap.projects[p.id] = {};
      Object.keys(p.series).forEach(function (key) {
        var spec = p.series[key];
        if (!spec) return;
        // Rule curve: daily values including the next several days.
        // Incremental polls: each series from just before its newest held reading (opts.cwmsSince), so a
        // USACE publishing delay longer than the poll window still picks up the backlog when it lands.
        var cs = opts.cwmsSince && key !== 'rule' ? opts.cwmsSince(p, key) : null;
        var b = key === 'rule' ? now - 8 * DAY : cs ? Math.max(now - SETTINGS.historyDays * DAY, Math.min(begin, cs)) : opts.cwmsSince ? now - SETTINGS.historyDays * DAY : begin;
        var e = key === 'rule' ? now + 8 * DAY : now;
        jobs.push(run(function () { return fetchCwms(spec, b, e); }).then(function (s) {
          snap.projects[p.id][key] = s;
          if (s.t.length) snap.sources.cwms.ok++;
          else if (cs) snap.sources.cwms.ok++;   // incremental: nothing newer published yet (the held series stays)
          else { snap.sources.cwms.empty++; snap.sources.cwms.errors.push(spec.name + ': empty'); }
        }, function (err) {
          snap.projects[p.id][key] = null;
          snap.sources.cwms.failed++;
          snap.sources.cwms.errors.push(spec.name + ': ' + err.message);
        }));
      });
    });

    var bpaP = !opts.bpaUrl ? Promise.resolve() : http.fetchJson(opts.bpaUrl + (opts.bpaUrl.indexOf('?') < 0 ? '?' : '&') + 't=' + now, { cache: 'no-store' }, 15000)
      .then(function (j) {
        if (!j || !j.latest || !isFinite(j.latest.hydroMW)) throw new Error('bad file');
        snap.bpa = j;
        snap.sources.bpa.ok = true;
      }, function (err) { snap.sources.bpa.error = err.message; });

    var settle = Promise.allSettled ? Promise.allSettled.bind(Promise) : function (ps) {
      return Promise.all(ps.map(function (p) { return p.then(function () {}, function () {}); }));
    };
    return settle([usgsP, bpaP].concat(jobs)).then(function () {
      snap.fetchedAt = Date.now();
      return snap;
    });
  }

  // ---- Derived values (pure) -----------------------------------------------

  function latest(s) {
    if (!s || !s.t || !s.t.length) return null;
    var i = s.t.length - 1;
    return { t: s.t[i], v: s.v[i], q: s.q ? s.q[i] : null };
  }

  /*
   * Rate of change of a pool (ft/hr): least-squares slope of the readings in the last `hours` (default 6) up to
   * the latest one. A fitted slope rather than last-minus-previous, because pool readings move in 0.01 ft steps
   * and single differences jump. Needs at least 3 readings spanning 1.5 h. Returns { v, hours, n, t } or null.
   */
  function poolRate(s, hours) {
    if (!s || !s.t || s.t.length < 3) return null;
    var n = s.t.length, tEnd = s.t[n - 1], t0 = tEnd - (hours || 6) * 3600e3, xs = [], ys = [];
    for (var i = n - 1; i >= 0 && s.t[i] >= t0; i--) if (s.v[i] != null && isFinite(s.v[i])) { xs.push((s.t[i] - tEnd) / 3600e3); ys.push(s.v[i]); }
    if (xs.length < 3 || -xs[xs.length - 1] < 1.5) return null;
    var mx = 0, my = 0, k;
    for (k = 0; k < xs.length; k++) { mx += xs[k]; my += ys[k]; }
    mx /= xs.length; my /= xs.length;
    var sxy = 0, sxx = 0;
    for (k = 0; k < xs.length; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) * (xs[k] - mx); }
    return sxx > 0 ? { v: sxy / sxx, hours: -xs[xs.length - 1], n: xs.length, t: tEnd } : null;
  }

  // Latest point with time <= t.
  function atOrBefore(s, t) {
    if (!s || !s.t || !s.t.length || s.t[0] > t) return null;
    var lo = 0, hi = s.t.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (s.t[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return { t: s.t[lo], v: s.v[lo], q: s.q ? s.q[lo] : null };
  }

  // Linear interpolation (used for the daily rule curve between midnights).
  function interpolate(s, t) {
    if (!s || !s.t || !s.t.length || t < s.t[0] || t > s.t[s.t.length - 1]) return null;
    var a = atOrBefore(s, t);
    var i = s.t.indexOf(a.t);
    if (a.t === t || i === s.t.length - 1) return a.v;
    var t1 = s.t[i + 1], v1 = s.v[i + 1];
    return a.v + ((v1 - a.v) * (t - a.t)) / (t1 - a.t);
  }

  function ageHours(t, now) { return t == null ? Infinity : ((now || Date.now()) - t) / HOUR; }

  // 'fresh' | 'stale' | 'very-stale' | 'none'
  function freshness(t, now) {
    if (t == null) return 'none';
    var h = ageHours(t, now);
    if (h > SETTINGS.veryStaleHours) return 'very-stale';
    if (h > SETTINGS.staleHours) return 'stale';
    return 'fresh';
  }

  // USACE "teacup" definition, from live storage. pct may be < 0 or > 100; clamp only for display.
  function percentFull(p, stor) {
    if (!p.cons || stor == null || p.cons.storBottom == null || p.cons.storTop == null) return null;
    var pct = ((stor - p.cons.storBottom) / (p.cons.storTop - p.cons.storBottom)) * 100;
    return { pct: pct, clamped: Math.max(0, Math.min(100, pct)), below: stor < p.cons.storBottom, above: stor > p.cons.storTop };
  }

  // Rule curve value for "today": latest daily point at or before now (Pacific midnight stamps).
  function ruleToday(rule, now) { return atOrBefore(rule, now || Date.now()); }

  // Status lights are derived by THIS SITE from data freshness and the USACE rule curve.
  // level: 'normal' (green) | 'watch' (amber) | 'low' (red) | 'pending' (grey)
  // gov (optional): the governing target when it is lower than the rule curve — a published injunction / IRRM
  // target { v, label } (deep drawdowns). Then the pool is judged against it instead of the rule curve.
  function reservoirStatus(p, d, now, gov) {
    if (!d) return { level: 'pending', label: 'LOADING' };
    var e = latest(d.pool || d.elev);   // pool: USACE continued with the USGS lake gage when USACE is behind
    var f = freshness(e && e.t, now);
    if (f === 'none') return { level: 'low', label: 'NO DATA', reason: 'No pool elevation reading returned.' };
    // Stale here means USACE has not published newer readings (a delay in its CWMS feed, often all
    // projects at once), not that the dam stopped reporting: the age says how far behind it is.
    var age = Math.round(ageHours(e.t, now) * 10) / 10;
    if (f === 'very-stale') return { level: 'low', label: 'STALE >12H', reason: 'USACE has published no pool reading for ' + age + ' h (feed delay at USACE; the last reading is shown).' };
    // Status levels: normal (green) · watch = off the rule curve / governing target (amber) · stale = data delayed (purple)
    // · low = no data or stale > 12 h (red). Stale wins over off-rule: the rule-curve judgement would rest on old data.
    if (f === 'stale') return { level: 'stale', label: 'STALE', reason: 'USACE has published no pool reading for ' + age + ' h (feed delay at USACE; the last reading is shown).' };
    var r = ruleToday(d.rule, now);
    if (!r) return { level: 'normal', label: 'REPORTING', reason: 'Rule curve unavailable; elevation reporting.' };
    if (gov && gov.kind === 'target' && gov.v != null && gov.v < r.v) {
      var dt = e.v - gov.v, L = gov.label.replace(/ target$/i, ' tgt').toUpperCase(), why = ' (published; it supersedes the rule curve, ' + (r.v - gov.v).toFixed(1) + ' ft above it)';
      if (dt < -SETTINGS.ruleBelowFt) return { level: 'watch', label: 'BELOW ' + L, reason: 'Pool is ' + Math.abs(dt).toFixed(1) + ' ft below the ' + gov.label + why + '.' };
      if (dt > SETTINGS.ruleAboveFt) return { level: 'watch', label: 'ABOVE ' + L, reason: 'Pool is ' + dt.toFixed(1) + ' ft above the ' + gov.label + why + '.' };
      return { level: 'normal', label: 'NEAR ' + L, reason: 'Pool within the site band of the ' + gov.label + why + '.' };
    }
    var dev = e.v - r.v;
    if (dev < -SETTINGS.ruleBelowFt) return { level: 'watch', label: 'BELOW RULE CURVE', reason: 'Pool is ' + Math.abs(dev).toFixed(1) + ' ft below the USACE rule curve (site threshold ' + SETTINGS.ruleBelowFt + ' ft).' };
    if (dev > SETTINGS.ruleAboveFt) return { level: 'watch', label: 'ABOVE RULE CURVE', reason: 'Pool is ' + dev.toFixed(1) + ' ft above the USACE rule curve (site threshold ' + SETTINGS.ruleAboveFt + ' ft).' };
    return { level: 'normal', label: 'NEAR RULE CURVE', reason: 'Pool within the site band of the USACE rule curve.' };
  }

  function stationPrimary(st, d) {
    if (!d) return null;
    return d[st.primary] && d[st.primary].t.length ? d[st.primary] : null;
  }

  function stationStatus(st, d, now) {
    if (!d) return { level: 'pending', label: 'LOADING' };
    var newest = null;
    st.params.forEach(function (k) { var l = latest(d[k]); if (l && (newest == null || l.t > newest)) newest = l.t; });
    var f = freshness(newest, now);
    if (f === 'none') return { level: 'low', label: 'NO DATA', reason: 'USGS returned no readings.' };
    if (f === 'very-stale') return { level: 'low', label: 'STALE >12H', reason: 'Latest reading is more than ' + SETTINGS.veryStaleHours + ' h old.' };
    if (f === 'stale') return { level: 'stale', label: 'STALE', reason: 'Latest reading is more than ' + SETTINGS.staleHours + ' h old.' };
    return { level: 'normal', label: 'REPORTING', reason: 'Fresh reading from USGS.' };
  }

  // Sum of (storage - bottom of conservation) clamped >= 0 over projects with storage,
  // divided by the sum of conservation capacities of those projects.
  function basinStorage(snap, now, b) {
    var num = 0, den = 0, n = 0, total = 0;
    (b ? b.projects : projects).forEach(function (p) {
      if (!p.cons || p.cons.storBottom == null || p.cons.storTop == null) return;
      total++;
      var d = snap && snap.projects[p.id];
      var s = d && latest(d.stor);
      if (!s || freshness(s.t, now) === 'none' || freshness(s.t, now) === 'very-stale') return;
      n++;
      num += Math.max(0, s.v - p.cons.storBottom);
      den += p.cons.storTop - p.cons.storBottom;
    });
    return { pct: n ? (num / den) * 100 : null, reporting: n, total: total };
  }

  // Sum of latest outflows from projects whose outflow reading is fresh (<= staleHours).
  function totalRelease(snap, now, b) {
    var sum = 0, n = 0, prj = b ? b.projects : projects;
    prj.forEach(function (p) {
      var d = snap && snap.projects[p.id];
      var o = d && latest(d.out);
      if (!o || freshness(o.t, now) !== 'fresh') return;
      n++;
      sum += o.v;
    });
    return { cfs: n ? sum : null, reporting: n, total: prj.length };
  }

  function cToF(c) { return c == null ? null : (c * 9) / 5 + 32; }

  return {
    meta: {
      title: 'Willamette Valley Hydro Dispatch',
      notice: 'Live data from USGS and USACE; provisional, not official.',
      disclaimer: 'Not an official agency site; not affiliated with USGS, USACE or BPA.'
    },
    SETTINGS: SETTINGS,
    TEMP_SITES: TEMP_SITES,
    http: http,
    PARAM: PARAM,
    endpoints: { usgs: USGS_IV, cwms: CWMS_TS, cwmsAccept: CWMS_ACCEPT, usacePortal: USACE_PORTAL },
    stations: stations,
    projects: projects,
    BOARD_ORDER: BOARD_ORDER,
    boardProjects: boardProjects,
    basinMap: basinMap,
    basins: basins, basin: basin, registerBasin: registerBasin, decorateProject: decorateProject, usgsSites: usgsSites,
    usgsUrl: usgsUrl,
    cwmsUrl: cwmsUrl,
    spliceSeries: spliceSeries, continueWith: continueWith, LAKE_GAGE: LAKE_GAGE, INFLOW_GAGES: INFLOW_GAGES,
    usgsFetch: usgsFetch, usgsState: usgsState, setUsgsSource: setUsgsSource, USGS_SOURCES: USGS_SOURCES, usgsApiUrl: apiUrl, usgsLegacyUrl: legacyUrl, usgsApiToLegacy: apiToLegacy, usgsCsvFeatures: csvFeatures,
    cwmsSeriesPage: cwmsSeriesPage,
    usgsSitePage: usgsSitePage,
    srcLink: srcLink,
    linkSources: linkSources,
    parseUsgs: parseUsgs,
    fetchCwms: fetchCwms,
    loadAll: loadAll,
    latest: latest, poolRate: poolRate,
    atOrBefore: atOrBefore,
    interpolate: interpolate,
    freshness: freshness,
    ageHours: ageHours,
    percentFull: percentFull,
    ruleToday: ruleToday,
    reservoirStatus: reservoirStatus,
    stationStatus: stationStatus,
    stationPrimary: stationPrimary,
    basinStorage: basinStorage,
    totalRelease: totalRelease,
    cToF: cToF
  };
});
