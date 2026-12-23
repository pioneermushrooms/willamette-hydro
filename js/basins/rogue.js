/*
 * Rogue basin (USACE Rogue River Basin Project, Portland District, office NWDP): the first basin besides the
 * Willamette. Registered with js/data.js (H.basin('rogue')); load with H.loadAll({ basin: 'rogue' }).
 *
 * Verified against the live APIs 2026-12-23 (probe workflow):
 *   CWMS (public): pool <P>.Elev-Forebay.Inst.0.0.MIXED-REV, inflow <P>.Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV,
 *     outflow <P>.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV, storage <P>.Stor.Inst.0.0.MIXED-COMPUTED-REV, rule curve
 *     <P>.Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC (LOS 1812 ft winter → 1872 ft May–Aug; APP 1889 → 1987 ft).
 *     Publicly empty: every CBT series, water temperature (LOS.Temp-Water, the LOS_S1 string), the CWMS copies of the
 *     river gauges; no TDG series. Temperature comes from the USGS gauges below the dams.
 *   Conservation pool (CWMS location levels "Bottom / Top of Conservation"): LOS 1751–1872 ft, APP 1854–1987 ft.
 *   Lake gauges (USGS 62614): Lost Creek Lake 14335040, Applegate Lake 14361900.
 *   Below the dams: Applegate nr Copper (14362000) equals APP's outflow; at Lost Creek the Cole Rivers hatchery gauge
 *     (14335072) reads below the outflow (hatchery diversion) and McLeod (14337600) adds Big Butte Creek, so LOS has no
 *     outflow-equal gauge: the hatchery gauge gives the release temperature.
 * Minimum releases: only from old USACE news releases (2008: "usual" 900 cfs at Lost Creek, 170 cfs at Applegate,
 * temporarily lowered to 700 / 100). Ramping limits: not found in public documents (the Rogue water control manual is not
 * online). Travel times: not fitted yet.
 * Browser: window.HYDRO.basins.rogue (after js/data.js). Node: module.exports (the registered config).
 */
(function (root, factory) {
  var H = typeof module === 'object' && module.exports ? require('../data.js') : root.HYDRO;
  var cfg = factory(H);
  if (typeof module === 'object' && module.exports) module.exports = cfg;
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';
  if (H.basins.rogue) return H.basins.rogue;   // loaded twice (Node require cache across paths)

  // ll: [lat, lon] (USGS site coordinates; dams at the dam), for the geomap.
  var LL = {'14335072': [42.6658, -122.6864], '14337600': [42.6554, -122.715], '14338000': [42.6787, -122.742], '14339000': [42.5248, -122.8428], '14359000': [42.4373, -122.9873], '14361500': [42.4304, -123.3178], '14362000': [42.0637, -123.1114], '14366000': [42.2415, -123.14], '14369500': [42.354, -123.4067], '14372300': [42.5928, -124.062]};
  var st = function (id, site, name, short, river, params, map, lid) {
    return { id: id, site: site, name: name, short: short, river: river, params: params, primary: params[0] === 'stage' ? 'stage' : 'flow', map: map, nwps: lid || null, ll: LL[site] };
  };
  var ALL = ['flow', 'stage', 'tempC'];
  // Listed upstream → downstream. map: schematic position (viewBox 0 0 440 290, from lat / lon, north up).
  var stations = [
    st('rogue-hatchery', '14335072', 'Rogue at Cole Rivers Hatchery', 'HATCHERY', 'Rogue', ALL, { x: 373, y: 78, lx: 10, ly: 12, anchor: 'start' }),
    st('rogue-mcleod', '14337600', 'Rogue near McLeod', 'McLEOD', 'Rogue', ALL, { x: 362, y: 82, lx: -10, ly: 14, anchor: 'end' }),
    st('elk-trail', '14338000', 'Elk Creek near Trail', 'ELK CR', 'Elk Creek', ALL, { x: 360, y: 60, lx: -10, ly: -4, anchor: 'end' }, 'ELKO3'),
    st('rogue-dodge', '14339000', 'Rogue at Dodge Bridge', 'DODGE BR', 'Rogue', ALL, { x: 341, y: 109, lx: 10, ly: 4, anchor: 'start' }, 'EGLO3'),
    st('rogue-raygold', '14359000', 'Rogue at Raygold (Gold Ray)', 'GOLD RAY', 'Rogue', ALL, { x: 313, y: 133, lx: 10, ly: 12, anchor: 'start' }, 'RYGO3'),
    st('rogue-grants-pass', '14361500', 'Rogue at Grants Pass', 'GRANTS PASS', 'Rogue', ALL, { x: 246, y: 135, lx: 0, ly: -12, anchor: 'middle' }, 'GRAO3'),
    st('applegate-copper', '14362000', 'Applegate near Copper', 'COPPER', 'Applegate', ALL, { x: 288, y: 228, lx: 10, ly: 4, anchor: 'start' }),
    st('applegate-applegate', '14366000', 'Applegate near Applegate', 'APPLEGATE', 'Applegate', ALL, { x: 282, y: 186, lx: 10, ly: 4, anchor: 'start' }, 'APRO3'),
    st('applegate-wilderville', '14369500', 'Applegate near Wilderville', 'WILDERVILLE', 'Applegate', ALL, { x: 229, y: 156, lx: -10, ly: 12, anchor: 'end' }, 'ARWO3'),
    st('rogue-agness', '14372300', 'Rogue near Agness', 'AGNESS', 'Rogue', ALL, { x: 98, y: 90, lx: 0, ly: -12, anchor: 'middle' }, 'AGNO3')
  ];

  var projects = [
    { id: 'lost-creek', code: 'LOS', name: 'Lost Creek', longName: 'Lost Creek Lake (William L. Jess Dam)', river: 'Rogue',
      purpose: 'Flood control · Hydropower · Irrigation · Fish', hydro: true,
      cons: { elevBottom: 1751.0, elevTop: 1872.0, storBottom: 144234, storTop: 450837 },   // storage: the CWMS elevation–storage rating at the limits
      lake: '14335040', nwps: 'LOSO3', gage: null,
      tempGage: { site: '14335072', short: 'HATCHERY', name: 'Rogue at Cole M. Rivers Hatchery' },
      minRelease: { cfs: 900, approx: true, src: 'USACE Portland District news release 2008 ("usual" minimum)' },
      ll: [42.6710, -122.6748], map: { x: 375, y: 69, lx: 12, ly: -4, anchor: 'start' } },
    { id: 'applegate', code: 'APP', name: 'Applegate', longName: 'Applegate Lake', river: 'Applegate',
      purpose: 'Flood control · Irrigation · Fish', hydro: false,
      cons: { elevBottom: 1854.0, elevTop: 1987.0, storBottom: 5147, storTop: 75862 },
      lake: '14361900', nwps: 'APLO3',
      gage: { site: '14362000', short: 'COPPER', name: 'Applegate River near Copper' },
      minRelease: { cfs: 170, approx: true, src: 'USACE Portland District news release 2008 ("usual" minimum)' },
      ll: [42.0568, -123.1095], map: { x: 288, y: 240, lx: 12, ly: 4, anchor: 'start' } }
  ];

  var basinMap = {
    viewBox: [0, 0, 440, 290],
    rivers: [
      { id: 'rogue', label: 'ROGUE', main: true,
        points: [[420, 34], [375, 69], [373, 70], [367, 73], [362, 80], [341, 109], [313, 133], [280, 137], [246, 135], [216, 135], [160, 118], [98, 90], [60, 110], [26, 138]],
        labelAt: [150, 108], labelRotate: 15 },
      { id: 'elk', label: 'ELK CR.', points: [[354, 25], [360, 60], [362, 80]], labelAt: [346, 30], labelRotate: 80 },
      { id: 'applegate', label: 'APPLEGATE', points: [[300, 261], [288, 240], [288, 228], [282, 186], [229, 156], [216, 135]], labelAt: [262, 205], labelRotate: -60 }
    ],
    places: [
      { label: 'MEDFORD', x: 336, y: 162, anchor: 'start' },
      { label: 'GRANTS PASS', x: 236, y: 120, anchor: 'end' },
      { label: 'TO GOLD BEACH ←', x: 30, y: 152, anchor: 'start' }
    ]
  };

  // Basin rain (js/weather.js shape): two points per drainage, area in sq mi (USGS drainage areas).
  var rain = {
    LOS: { name: 'Upper Rogue (above Lost Creek)', area: 674, pts: [[42.67, -122.67], [42.85, -122.35]] },
    APP: { name: 'Applegate (above the dam)', area: 223, pts: [[42.06, -123.11], [42.00, -123.20]] },
    MID: { name: 'Rogue valley (Dodge Bridge – Grants Pass)', area: 1550, pts: [[42.44, -122.99], [42.43, -123.32]] }
  };

  // Wet or dry year (js/wetdry.js parts). runoff: unregulated gauges (USGS daily means); snotel: Rogue-HUC stations;
  // wsf: NRCS forecast points. The upper Rogue has no SNOTEL station of its own: Fish Lake (Little Butte Creek) stands in.
  // fill 'dry': an intermittent creek (Star Gulch reports nothing while dry in early autumn): a missing day counts as 0.
  var wetdry = {
    name: 'Rogue above Grants Pass',
    subs: [
      { code: 'UPR', name: 'Upper Rogue', area: 674, pts: rain.LOS.pts,
        runoff: [{ id: '14338000', src: 'usgs', name: 'Elk Creek near Trail' }, { id: '14337500', src: 'usgs', name: 'Big Butte Creek near McLeod' }],
        snotel: ['479:OR:SNTL'], wsf: ['14335001:OR:USGS'] },
      { code: 'APP', name: 'Applegate', area: 223, pts: rain.APP.pts,
        runoff: [{ id: '14362250', src: 'usgs', name: 'Star Gulch near Ruch', fill: 'dry' }], snotel: ['341:OR:SNTL', '343:OR:SNTL'], wsf: ['14362000:OR:USGS'] },
      { code: 'MID', name: 'Rogue valley', area: 1550, pts: rain.MID.pts, runoff: [], snotel: [], wsf: [] }
    ],
    allWsf: ['14361500:OR:USGS']
  };

  return H.registerBasin({
    id: 'rogue', name: 'Rogue', office: 'NWDP', stations: stations, projects: projects, basinMap: basinMap,
    BOARD_ORDER: ['LOS', 'APP'], tempSites: [], rain: rain, wetdry: wetdry,
    // NWPS forecast points (scripts/controlpoints.js): [USGS site, name, NWS id, short id]. Flood categories from NWPS.
    controlPoints: [
      ['14339000', 'Rogue at Dodge Bridge', 'EGLO3', 'dodge'], ['14359000', 'Rogue below Gold Ray', 'RYGO3', 'goldray'],
      ['14361500', 'Rogue at Grants Pass', 'GRAO3', 'grantspass'], ['14372300', 'Rogue near Agness', 'AGNO3', 'agness'],
      ['14366000', 'Applegate near Applegate', 'APRO3', 'applegate'], ['14369500', 'Applegate near Wilderville', 'ARWO3', 'wilderville'],
      ['14338000', 'Elk Creek near Trail', 'ELKO3', 'elk'], ['14335040', 'Lost Creek Lake', 'LOSO3', 'lostcreek'], ['14361900', 'Applegate Lake', 'APLO3', 'applegatelake']
    ],
    ramping: null,   // not published (see the header)
    routing: null,   // travel times not fitted yet
    meta: { title: 'Rogue Hydro Dispatch', notice: 'Live data from USGS and USACE; provisional, not official.' }
  });
});
