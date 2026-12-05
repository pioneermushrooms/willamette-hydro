/*
 * Water-temperature targets below the 13 USACE Willamette dams, and status of the gauge below each dam.
 *
 * Published sources, in order of precedence (documents read 2026-12-03):
 *   1. Resource-agency targets, monthly minimum/maximum of the DAILY AVERAGE temperature, °F: 2024 NMFS Willamette
 *      Valley System BiOp, Table 4.1-2 ("Daily average target temperatures originally developed by the resource
 *      agencies (NMFS, USFWS, ODFW) for the McKenzie River below Cougar Dam, and modified for the North and South
 *      Santiam River and Fall Creek"). The 2025 / 2026 WFOP repeat two of them: Table NS-4 (North Santiam below Big Cliff,
 *      verified at USGS 14181500 Niagara) and Table MCK-4 (South Fork McKenzie below Cougar).
 *      USACE publishes the same values as CWMS location levels (equal to the tables, month by month):
 *        BCLO.Temp-Water.{Max,Min}.1Day.COORD_Fisheries_Target (2017 version)  — Detroit / Big Cliff
 *        CGRO.Temp-Water.{Max,Min}.1Day.NMFS_USFWS_ODFW_Target               — Cougar
 *        FALO.Temp-Water.{Max,Min}.1Day.USACE_Temporary_Target                — Fall Creek
 *        SSFO.Temp-Water.{Max,Min}.1Day.USACE_Temporary_Target                — Foster (South Santiam)
 *      For Fall Creek and Foster the BiOp gives only "< 50 °F" in October–November; CWMS stores 50 / 41 °F, so the
 *      minimum is not applied in those months.
 *      The 2025 WFOP: Hills Creek, Lookout Point, Green Peter and Foster are not operated for downstream temperature;
 *      Fall Creek matches its inflow temperature.
 *   2. ODEQ 2006 Willamette Basin TMDL dam targets, monthly, April–October only, °C, as published by USACE in CWMS
 *      (superseded by the 2024 / 2025 temperature TMDLs, which publish no monthly dam targets; see TMDL below):
 *        <P>.Temp-Water.Inst.0.ODEQ-2006TMDL-Target for every project. Metric: 7-day average of daily maxima (7DADM).
 *   Nothing else is applied: outside a target's season the answer is "no published target".
 *   Reference only (shown, not judged): USACE "Biological Reference" / "Temporary Target" bands at HCRO, DEXO, FALO,
 *   GPRO, SSFO, and older "Fisheries Max/Min Target" levels at DEX/DEXO/FOS (not in the 2025 WFOP).
 *
 *   The BiOp: "No resource agency targets were developed for the Middle Fork Willamette below Dexter Dam; only ODEQ TMDL
 *   temperature targets (7 day average) are used in that location" (its Dexter column equals the CWMS TMDL level).
 * Metric: agency bands are judged on the daily mean (BiOp: daily average), TMDL targets on the 7DADM.
 *
 * Browser: window.HYDRO.tempTargets. Node: module.exports. Values are °C internally; the board converts.
 */
(function (root, factory) {
  var H = typeof module === 'object' && module.exports ? { levels: require('./cwms-levels.js'), projects: require('./data.js').projects, stations: require('./data.js').stations } : root.HYDRO;
  var api = factory(H);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.tempTargets = api;
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';

  var DAY = 864e5, PST = 8 * 3600e3;
  var BIOP = '2024 NMFS BiOp Table 4.1-2 (daily average)';
  // The 2006 TMDL was replaced by the Willamette Subbasins (2024, amended May 2025) and Mainstem (2025) temperature
  // TMDLs. They set no monthly dam targets: each dam has a share of the 0.3 °C human use allowance (USACE hydropower
  // projects as NPDES sources, e.g. DET / GPR 0.10 °C, HCR / LOP 0.06 °C) and a surrogate measure just below the dam:
  // release 7DADM ≤ the 7DADM entering the reservoir (adjusted for no-dam warming; more allowed only where the river
  // downstream meets its criterion). The 2006 monthly targets stay the only published numbers (CWMS).
  var TMDL = 'ODEQ 2006 TMDL dam target (superseded 2024–25)';
  var TMDL_LINKS = [
    { label: 'DEQ: Willamette Subbasins temperature TMDL (2024)', url: 'https://www.oregon.gov/deq/wq/tmdls/Pages/tmdlRwillamette.aspx' },
    { label: 'DEQ: Willamette mainstem and major tributaries temperature TMDL (2025)', url: 'https://www.oregon.gov/deq/wq/tmdls/Pages/tmdlRwillmainstem.aspx' }
  ];
  // Source documents (verified 2026-12-05): srcLinks beside src. BiOp Table 4.1-2 is on p198; WFOP 2026 (in force from 23 Feb 2026; MCK-4 / NS-4 unchanged from 2025).
  var WF = 'https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final/2026%20WFOP%20Chapter%20';
  var L_BIOP = { text: '2024 NMFS BiOp Table 4.1-2', url: 'https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf#page=198' }, L_TMDL = { text: 'ODEQ 2006 Willamette Basin TMDL', url: 'https://www.oregon.gov/deq/wq/tmdls/Pages/willamette2006.aspx' };
  var L_TABLE = { 'SF McKenzie column; 2026 WFOP Table MCK-4': { text: 'WFOP 2026 Table MCK-4', url: WF + '4%20McKenzie.pdf#page=11' },
    'North Santiam column; 2026 WFOP Table NS-4': { text: 'WFOP 2026 Table NS-4', url: WF + '2%20North%20Santiam.pdf#page=11' } };

  // gauge: USGS site below the dam with water temperature (00010). band: { loc, max, min, table } (CWMS location + level
  // suffixes for the agency band); tmdl: CWMS location carrying the TMDL level; ref: reference bands (not judged).
  var DAMS = {
    HCR: { gauge: '14145500', gaugeName: 'MF Willamette abv Salt Crk (HCRO)', tmdl: 'HCR', ref: { loc: 'HCRO', max: 'Temp-Water.Max.1Day.USACE_Biological_Reference', min: 'Temp-Water.Min.1Day.USACE_Biological_Reference', label: 'USACE biological reference' },
      note: 'Not operated for downstream temperature (2025 WFOP ch. 5).' },
    LOP: { gauge: '14150000', gaugeName: 'MF Willamette nr Dexter (DEXO), below Dexter', tmdl: 'LOP', via: 'DEX', ref: { loc: 'DEXO', max: 'Temp-Water.Inst.0.Fisheries Max Target', min: 'Temp-Water.Inst.0.Fisheries Min Target', label: 'USACE fisheries band (older, not in the 2025 WFOP)' },
      note: 'Not operated for downstream temperature (2025 WFOP ch. 5); releases pass Dexter before the gauge.' },
    DEX: { gauge: '14150000', gaugeName: 'MF Willamette nr Dexter (DEXO)', tmdl: 'DEX', ref: { loc: 'DEXO', max: 'Temp-Water.Inst.0.Fisheries Max Target', min: 'Temp-Water.Inst.0.Fisheries Min Target', label: 'USACE fisheries band (older, not in the 2025 WFOP)' } },
    FAL: { gauge: '14151000', gaugeName: 'Fall Creek blw Winberry Creek (FALO)', tmdl: 'FAL',
      band: { loc: 'FALO', max: 'Temp-Water.Max.1Day.USACE_Temporary_Target', min: 'Temp-Water.Min.1Day.USACE_Temporary_Target', table: 'Fall Creek column', noLoMonths: [10, 11] },
      note: 'Operated to match its inflow temperature (2025 WFOP ch. 5).' },
    COT: { gauge: '14153500', gaugeName: 'Coast Fork blw Cottage Grove Dam (COTO)', tmdl: 'COT' },
    DOR: { gauge: '14155500', gaugeName: 'Row River nr Cottage Grove (DORO)', tmdl: 'DOR' },
    CGR: { gauge: '14159500', gaugeName: 'SF McKenzie nr Rainbow (CGRO)', tmdl: 'CGR',
      band: { loc: 'CGRO', max: 'Temp-Water.Max.1Day.NMFS_USFWS_ODFW_Target', min: 'Temp-Water.Min.1Day.NMFS_USFWS_ODFW_Target', table: 'SF McKenzie column; 2026 WFOP Table MCK-4' } },
    BLU: { gauge: '14162200', gaugeName: 'Blue River at Blue River (BLUO)', tmdl: 'BLU' },
    FRN: { gauge: '14169000', gaugeName: 'Long Tom River nr Alvadore', tmdl: 'FRN' },
    DET: { gauge: '14181500', gaugeName: 'North Santiam at Niagara (below Big Cliff)', tmdl: 'DET', via: 'BCL',
      band: { loc: 'BCLO', max: 'Temp-Water.Max.1Day.COORD_Fisheries_Target', min: 'Temp-Water.Min.1Day.COORD_Fisheries_Target', table: 'North Santiam column; 2026 WFOP Table NS-4' } },
    BCL: { gauge: '14181500', gaugeName: 'North Santiam at Niagara', tmdl: 'BCL',
      band: { loc: 'BCLO', max: 'Temp-Water.Max.1Day.COORD_Fisheries_Target', min: 'Temp-Water.Min.1Day.COORD_Fisheries_Target', table: 'North Santiam column; 2026 WFOP Table NS-4' } },
    GPR: { gauge: '14186200', gaugeName: 'Middle Santiam blw Green Peter Dam', tmdl: 'GPR', ref: { loc: 'GPRO', max: 'Temp-Water.Max.1Day.USACE_Biological_Reference', min: 'Temp-Water.Min.1Day.USACE_Biological_Reference', label: 'USACE biological reference' },
      note: 'Not operated for downstream temperature (2025 WFOP ch. 3).' },
    FOS: { gauge: '14187200', gaugeName: 'South Santiam nr Foster (FOSO)', tmdl: 'FOS',
      band: { loc: 'SSFO', max: 'Temp-Water.Max.1Day.USACE_Temporary_Target', min: 'Temp-Water.Min.1Day.USACE_Temporary_Target', table: 'South Santiam column', noLoMonths: [10, 11] },
      note: 'Not operated for downstream temperature (2025 WFOP ch. 3).' }
  };
  var TMDL_SUFFIX = 'Temp-Water.Inst.0.ODEQ-2006TMDL-Target';
  /*
   * 2025 TMDL surrogate measure (Willamette Subbasins TMDL, amended May 2025, §9.1.5.1): just below the dam the release
   * 7DADM should not exceed the 7DADM entering the reservoir (flow-weighted over the inflowing streams). Not modelled:
   * the warming or cooling the reach would have without the dam. Per dam:
   *   release  USGS gauge just below the dam (compliance point)
   *   up       USGS gauges above the reservoir [{ site, area (sq mi) }]; area weights when a flow is missing
   *   hua      the dam's assigned portion of the 0.3 °C human use allowance (USACE hydropower projects: NPDES wasteload
   *            allocations, TMDL Table 9-12; FAL / COT / DOR / FRN / BLU: the nonpoint "dam and reservoir operations"
   *            column of Tables 9-1–9-11, 0.00 °C in every row read)
   *   season   allocation period [MM-DD, MM-DD] (the WLA period; others the Table 5-1 critical period below the dam)
   */
  var SURROGATE = {
    HCR: { release: '14145500', up: [{ site: '14144790', area: 221 }, { site: '14144900', area: 52.7 }], hua: 0.06, season: ['05-01', '11-30'] },
    LOP: { release: '14149011', up: [{ site: '14148000', area: 924 }], hua: 0.06, season: ['05-01', '11-15'] },
    DEX: { release: '14150000', up: [{ site: '14149011', area: 991 }], hua: 0.001, season: ['04-01', '11-15'] },
    FAL: { release: '14151000', up: [{ site: '14150290', area: 110 }, { site: '14150250', area: 29.8 }], hua: 0, season: ['04-01', '11-15'] },
    COT: { release: '14153500', up: [{ site: '14152500', area: 72.1 }], hua: 0, season: ['04-01', '11-15'] },
    DOR: { release: '14155500', up: [{ site: '14154500', area: 211 }], hua: 0, season: ['04-01', '11-15'] },
    CGR: { release: '14159500', up: [{ site: '14159200', area: 160 }], hua: 0.01, season: ['05-01', '10-31'] },
    BLU: { release: '14162200', up: [{ site: '14161100', area: 45.8 }, { site: '14161500', area: 24.1 }], hua: 0, season: ['05-01', '11-15'] },
    FRN: { release: '14169000', up: [{ site: '14166500', area: 89.3 }], hua: 0, season: ['04-01', '11-15'] },
    DET: { release: '14180520', up: [{ site: '14178000', area: 216 }, { site: '14179000', area: 108 }], hua: 0.10, season: ['05-01', '10-31'] },
    BCL: { release: '14181500', up: [{ site: '14180520', area: 438 }], hua: 0.004, season: ['04-01', '11-15'] },
    GPR: { release: '14186200', up: [{ site: '14185800', area: 104 }, { site: '14185900', area: 99.2 }], hua: 0.10, season: ['05-01', '11-30'] },
    FOS: { release: '14187200', up: [{ site: '14185000', area: 174 }, { site: '14186200', area: 273 }], hua: 0.003, season: ['04-01', '11-15'] }
  };

  var WARN_C = 0.5;   // within 0.5 °C inside a limit -> 'warn'

  // CWMS locations whose levels get() needs for a project.
  function locations(code) {
    var d = DAMS[code]; if (!d) return [];
    var out = [d.tmdl];
    if (d.band) out.push(d.band.loc);
    if (d.ref && out.indexOf(d.ref.loc) < 0) out.push(d.ref.loc);
    return out;
  }

  // levels: { <loc>: compact levels (js/cwms-levels.js) }; defaults to whatever the levels module has cached.
  function lv(levels, loc) { return levels ? levels[loc] : H.levels.peekProjectLevels(loc); }
  function val(levels, loc, suffix, t) { var d = lv(levels, loc); return d ? H.levels.valueAt(d, suffix, t) : null; }

  /*
   * Target in force at time t for the water below `code`:
   *   { lo, hi, metric, src, table, gauge, gaugeName, kind: 'agency'|'tmdl'|'none', ref, note }
   * metric: 'daily mean' (agency band, both limits) or '7DADM' (TMDL, hi only).
   * lo/hi in °C (lo null for TMDL). kind 'none' with lo = hi = null when nothing is published for that date.
   * Returns null for an unknown key; { kind: 'unloaded' } when the needed levels are not loaded yet.
   */
  function info(key, t, levels) {
    var code = resolve(key), d = code && DAMS[code];
    if (!d) return null;
    t = t == null ? Date.now() : t;
    var base = { gauge: d.gauge, gaugeName: d.gaugeName, note: d.note || null, ref: null };
    var need = locations(code), missing = need.filter(function (l) { return !lv(levels, l); });
    if (missing.length === need.length) return Object.assign(base, { kind: 'unloaded', lo: null, hi: null, missing: missing });
    if (d.ref) {
      var rh = val(levels, d.ref.loc, d.ref.max, t), rl = val(levels, d.ref.loc, d.ref.min, t);
      if (rh != null || rl != null) base.ref = { lo: rl, hi: rh, label: d.ref.label, id: d.ref.loc + '.' + d.ref.max };
    }
    if (d.band) {
      var hi = val(levels, d.band.loc, d.band.max, t), lo = val(levels, d.band.loc, d.band.min, t);
      var month = new Date(t - PST).getUTCMonth() + 1;
      if (d.band.noLoMonths && d.band.noLoMonths.indexOf(month) >= 0) lo = null;
      if (hi != null || lo != null) return Object.assign(base, { kind: 'agency', lo: lo, hi: hi, metric: 'daily mean',
        src: BIOP + ', ' + d.band.table + ' (CWMS ' + d.band.loc + '.' + d.band.max + ')', srcLinks: L_TABLE[d.band.table] ? [L_BIOP, L_TABLE[d.band.table]] : [L_BIOP], table: d.band.table });
    }
    var th = val(levels, d.tmdl, TMDL_SUFFIX, t);
    if (th != null) return Object.assign(base, { kind: 'tmdl', lo: null, hi: th, metric: '7DADM', src: TMDL, id: d.tmdl + '.' + TMDL_SUFFIX, links: TMDL_LINKS, srcLinks: [L_TMDL] });
    return Object.assign(base, { kind: 'none', lo: null, hi: null, metric: null,
      src: 'No published temperature target for this date (the 2006 TMDL dam targets cover April–November' + (d.band ? '' : '; no resource-agency target for this reach') + ').', srcLinks: [L_TMDL] });
  }

  /*
   * Board interface. key: project code ('DEX'), project id ('dexter'), USGS site of a below-dam gauge ('14150000'),
   * or a river-gauge station id (those have no published target -> null).
   * get(): the target in force, or null when none is published for that date (or the levels are not loaded yet;
   * info() tells the two apart). Returns the info() object: { lo, hi, metric, src, gauge, kind, ref, note, ... }.
   */
  function get(key, t, levels) {
    var r = info(key, t, levels);
    return r && (r.kind === 'agency' || r.kind === 'tmdl') ? r : null;
  }

  // Project code for a key, or null. A gauge shared by two projects resolves to the downstream one (DEX, BCL).
  function resolve(key) {
    if (key == null) return null;
    if (DAMS[key]) return key;
    var p = (H.projects || []).filter(function (x) { return x.id === key; })[0];
    if (p && DAMS[p.code]) return p.code;
    var st = (H.stations || []).filter(function (x) { return x.id === key; })[0], site = st ? st.site : key;
    var hit = Object.keys(DAMS).filter(function (c) { return DAMS[c].gauge === site; });
    return hit.length ? (hit.indexOf('DEX') >= 0 ? 'DEX' : hit.indexOf('BCL') >= 0 ? 'BCL' : hit[0]) : null;
  }

  // ---- Daily statistics from a gauge series ------------------------------------------------------

  function dayKey(t) { return new Date(t - PST).toISOString().slice(0, 10); }   // USGS daily-value day (PST)

  // A plausible river temperature, °C. Below 0 or above 35 (USGS sentinels such as −999999, a stuck −0.1 at Fern Ridge
  // in Oct 2026) is treated as missing.
  var T_MIN = 0, T_MAX = 35;
  function okTemp(v) { return v != null && typeof v === 'number' && isFinite(v) && v >= T_MIN && v <= T_MAX; }
  // The daily mean of a daily-values day, or null: a day whose minimum is impossible mixes bad readings into the mean
  // (USGS 14169000, 1 and 15 Oct 2026: max 16.9 / 15.6 °C real, min −0.1, mean 7.2 / 8.9).
  function dayMean(d) { return d && okTemp(d.mean) && (d.min == null || okTemp(d.min)) ? d.mean : null; }
  // A daily-values day { max, min, mean } usable at all (a plausible max or mean).
  function okDay(d) { return !!d && (okTemp(d.max) || dayMean(d) != null); }

  // {t, v} (any interval, °C) -> { 'YYYY-MM-DD': { max, min, mean, n } }, days with ≥ 18 h of record (or ≥ 20 readings) only.
  function dailyStats(s) {
    var m = {};
    if (!s || !s.t) return m;
    for (var i = 0; i < s.t.length; i++) {
      if (!okTemp(s.v[i])) continue;
      var k = dayKey(s.t[i]), o = m[k] || (m[k] = { max: -Infinity, min: Infinity, sum: 0, n: 0, t0: s.t[i], t1: s.t[i] });
      o.max = Math.max(o.max, s.v[i]); o.min = Math.min(o.min, s.v[i]); o.sum += s.v[i]; o.n++; o.t1 = s.t[i];
    }
    var out = {};
    Object.keys(m).forEach(function (k) { var o = m[k]; if (o.t1 - o.t0 >= 18 * 3600e3 || o.n >= 20) out[k] = { max: o.max, min: o.min, mean: o.sum / o.n, n: o.n }; });
    return out;
  }

  // 7-day average of daily maxima ending on day `key` (all 7 days needed). days: { key: {max} }.
  function sevenDadm(days, key) {
    var t = Date.parse(key + 'T12:00:00Z'), sum = 0;
    for (var i = 0; i < 7; i++) { var d = days[new Date(t - i * DAY).toISOString().slice(0, 10)]; if (!d || !okTemp(d.max)) return null; sum += d.max; }
    return sum / 7;
  }

  /*
   * Status of the water below `code` on the day containing t (or the latest complete day before it):
   *   days: { 'YYYY-MM-DD': { max, min, mean } } (from dailyStats or USGS daily values), °C.
   * Returns { state: 'ok'|'warn'|'over'|'under'|'none'|'nodata', value, lowValue, target, day }.
   *   over  = the metric (daily mean or 7DADM) above hi;  under = the daily mean below lo (agency bands only);
   *   warn  = within 0.5 °C inside a limit;  none = no published target for that date;  nodata = no reading.
   */
  function statusDays(code, days, t, levels) {
    var tg = info(code, t, levels);
    if (!tg) return null;
    var key = dayKey(t == null ? Date.now() : t);
    if (!okDay(days[key])) { var keys = Object.keys(days).filter(function (k) { return k <= key && okDay(days[k]); }).sort(); key = keys[keys.length - 1]; }
    var d = key && days[key];
    if (!d) return { state: 'nodata', target: tg, day: null };
    if (tg.kind === 'none' || tg.kind === 'unloaded') return { state: tg.kind === 'none' ? 'none' : 'nodata', target: tg, day: key, value: d.max };
    var tgt = key === dayKey(t == null ? Date.now() : t) ? tg : info(code, Date.parse(key + 'T20:00:00Z'), levels);
    var mean = dayMean(d);
    var hiVal = tgt.metric === '7DADM' ? sevenDadm(days, key) : mean, loVal = tgt.lo != null ? mean : null;
    if (hiVal == null && loVal == null) return { state: 'nodata', target: tgt, day: key };
    var state = 'ok';
    if (tgt.hi != null && hiVal != null && hiVal > tgt.hi) state = 'over';
    else if (tgt.lo != null && loVal != null && loVal < tgt.lo) state = 'under';
    else if ((tgt.hi != null && hiVal != null && hiVal > tgt.hi - WARN_C) || (tgt.lo != null && loVal != null && loVal < tgt.lo + WARN_C)) state = 'warn';
    return { state: state, value: hiVal, lowValue: loVal, target: tgt, day: key };
  }

  /*
   * Board interface: status(key, series, t) with series = USGS readings {t, v} (°C, any interval) or a day map
   * { 'YYYY-MM-DD': {max, min, mean} }. Returns { state, sevenDadm, dailyMean, dailyMax, value, target, day } where
   * state is 'ok' | 'warn' | 'over' | 'under', or null when no target is published / no data (see `why`).
   * value is the number judged: the 7DADM for TMDL targets, the daily mean for agency bands.
   */
  function status(key, series, t, levels) {
    var code = resolve(key);
    if (!code) return { state: null, why: 'no published target at this gauge', target: null };
    var days = series && series.t && series.v ? dailyStats(series) : (series || {});
    var r = statusDays(code, days, t, levels), d = r.day ? days[r.day] : null;
    var judged = r.state === 'ok' || r.state === 'warn' || r.state === 'over' || r.state === 'under';
    return { state: judged ? r.state : null, why: judged ? null : r.state, sevenDadm: r.day ? sevenDadm(days, r.day) : null,
      dailyMean: d ? d.mean : null, dailyMax: d ? d.max : null, value: judged ? r.value : null, target: judged ? r.target : (r.target && r.target.kind !== 'none' && r.target.kind !== 'unloaded' ? r.target : null), day: r.day };
  }

  // Counts of status per day from day `a` to day `b` (inclusive keys): { days, judged, ok, warn, over, under, none, nodata, met }.
  // met = (ok + warn) / judged, the share of days with a target that stayed inside it.
  function summary(code, days, a, b, levels) {
    var c = { days: 0, judged: 0, ok: 0, warn: 0, over: 0, under: 0, none: 0, nodata: 0, met: null };
    for (var t = Date.parse(a + 'T20:00:00Z'); dayKey(t) <= b; t += DAY) {
      var k = dayKey(t), s = okDay(days[k]) ? statusDays(code, days, t, levels) : { state: info(code, t, levels).kind === 'none' ? 'none' : 'nodata' };
      c.days++; c[s.state]++;
      if (s.state === 'ok' || s.state === 'warn' || s.state === 'over' || s.state === 'under') c.judged++;
    }
    c.met = c.judged ? (c.ok + c.warn) / c.judged : null;
    return c;
  }

  // ---- State criteria and the 2025 surrogate (release no warmer than inflow) -------------------------------------

  // MM-DD inside [a, b] (inclusive; the range may wrap the new year).
  function inRange(r, mmdd) { return r[0] <= r[1] ? mmdd >= r[0] && mmdd <= r[1] : mmdd >= r[0] || mmdd <= r[1]; }

  /*
   * Applicable state criterion below a dam on the day containing t, from data/temptargets/criteria.json (crit):
   * { c (°C, null when narrative), kind: 'spawning' | 'year-round' | 'narrative', use, gauge } or null when unknown.
   */
  function criterion(code, t, crit) {
    var sg = SURROGATE[code], g = sg && crit && crit.gauges && crit.gauges[sg.release];
    if (!g) return null;
    var md = dayKey(t).slice(5);
    if (g.spawn && inRange(g.spawn, md)) return { c: crit.spawnC || 13, kind: 'spawning', use: g.use, gauge: sg.release };
    return g.c7dadm == null ? { c: null, kind: 'narrative', use: g.use, gauge: sg.release } : { c: g.c7dadm, kind: 'year-round', use: g.use, gauge: sg.release };
  }

  // 7DADM ending on day `key` from a { day: daily max °C } map (null unless all 7 days are there).
  function sevenOf(map, key) {
    if (!map) return null;
    var t = Date.parse(key + 'T12:00:00Z'), sum = 0;
    for (var i = 0; i < 7; i++) { var v = map[new Date(t - i * DAY).toISOString().slice(0, 10)]; if (!okTemp(v)) return null; sum += v; }
    return sum / 7;
  }
  function meanOf(map, key) {
    if (!map) return null;
    var t = Date.parse(key + 'T12:00:00Z'), sum = 0, n = 0;
    for (var i = 0; i < 7; i++) { var v = map[new Date(t - i * DAY).toISOString().slice(0, 10)]; if (v != null && isFinite(v)) { sum += v; n++; } }
    return n ? sum / n : null;
  }

  /*
   * The surrogate on day `key` (YYYY-MM-DD): sites = { site: { tmax: { day: °C }, q: { day: cfs } } } (USGS daily values).
   * inflow = 7DADM of each upstream gauge, weighted by its mean flow over the same 7 days (drainage area when a flow is
   * missing); release = 7DADM at the gauge below the dam. over = release > inflow + the dam's allowance (hua; 0 when
   * not published here). Outside the allocation season: { season: false }. null when a 7DADM is missing.
   */
  function surrogate(code, key, sites) {
    var sg = SURROGATE[code];
    if (!sg || !sites) return null;
    if (!inRange(sg.season, key.slice(5))) return { code: code, day: key, season: false };
    var rel = sevenOf(sites[sg.release] && sites[sg.release].tmax, key);
    if (rel == null) return null;
    var w = 0, sum = 0, byArea = false, ups = [];
    sg.up.forEach(function (u) {
      var x = sites[u.site], v = sevenOf(x && x.tmax, key);
      if (v == null) return;
      var q = meanOf(x && x.q, key);
      ups.push({ site: u.site, t7: v, q: q, area: u.area });
    });
    if (!ups.length) return null;
    if (ups.length > 1 && ups.some(function (u) { return u.q == null; })) byArea = true;
    ups.forEach(function (u) { var k = ups.length === 1 ? 1 : byArea ? u.area : u.q; w += k; sum += k * u.t7; });
    if (!(w > 0)) return null;
    var inflow = sum / w, hua = sg.hua || 0, excess = rel - (inflow + hua);
    return { code: code, day: key, season: true, release: rel, inflow: inflow, hua: sg.hua, excess: excess, over: excess > 0, weights: byArea ? 'area' : 'flow', up: ups };
  }

  // Days from `a` to `b` (YYYY-MM-DD, inclusive): { days (in season), judged, over, share, meanExcess (over days), maxExcess, byMonth: { MM: [judged, over] } }.
  function surrogateSummary(code, sites, a, b) {
    var o = { code: code, days: 0, judged: 0, over: 0, share: null, meanExcess: null, maxExcess: null, byMonth: {} }, ex = 0;
    for (var t = Date.parse(a + 'T12:00:00Z'); new Date(t).toISOString().slice(0, 10) <= b; t += DAY) {
      var k = new Date(t).toISOString().slice(0, 10), r = surrogate(code, k, sites);
      if (r && r.season === false) continue;
      o.days++;
      if (!r) continue;
      var m = o.byMonth[k.slice(5, 7)] || (o.byMonth[k.slice(5, 7)] = [0, 0]);
      o.judged++; m[0]++;
      if (r.over) { o.over++; m[1]++; ex += r.excess; o.maxExcess = o.maxExcess == null ? r.excess : Math.max(o.maxExcess, r.excess); }
    }
    o.share = o.judged ? o.over / o.judged : null;
    o.meanExcess = o.over ? ex / o.over : null;
    return o;
  }

  var critCache = null;
  // data/temptargets/criteria.json (browser: fetched once; Node: read from disk). Resolves the parsed file or null.
  function loadCriteria() {
    if (critCache) return critCache;
    if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
      try { critCache = Promise.resolve(JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'data', 'temptargets', 'criteria.json'), 'utf8'))); }
      catch (e) { critCache = Promise.resolve(null); }
      return critCache;
    }
    critCache = H.http.fetchJson('data/temptargets/criteria.json', {}, 15000, 2).then(null, function () { critCache = null; return null; });
    return critCache;
  }

  // Load the CWMS levels needed for these codes (all by default). Resolves { <loc>: compact }.
  function load(codes) {
    var locs = [];
    (codes || Object.keys(DAMS)).forEach(function (c) { locations(c).forEach(function (l) { if (locs.indexOf(l) < 0) locs.push(l); }); });
    var out = {};
    return Promise.all(locs.map(function (l) { return H.levels.fetchProjectLevels(l).then(function (d) { out[l] = d; }, function () { /* that location stays missing */ }); })).then(function () { return out; });
  }

  return { DAMS: DAMS, okTemp: okTemp, dayMean: dayMean, T_MIN: T_MIN, T_MAX: T_MAX, SURROGATE: SURROGATE, criterion: criterion, surrogate: surrogate, surrogateSummary: surrogateSummary, loadCriteria: loadCriteria, inRange: inRange, TMDL: TMDL, TMDL_LINKS: TMDL_LINKS, LINKS: { biop: L_BIOP, tmdl: L_TMDL, tables: L_TABLE }, TMDL_SUFFIX: TMDL_SUFFIX, WARN_C: WARN_C, locations: locations, get: get, info: info, resolve: resolve, status: status, statusDays: statusDays, summary: summary, dailyStats: dailyStats, sevenDadm: sevenDadm, dayKey: dayKey, load: load };
});
