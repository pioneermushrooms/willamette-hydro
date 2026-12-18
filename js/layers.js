/*
 * Chart layers for the Trend Recorder: what can be switched on, and where each comes from.
 *
 * On the main (elevation) chart, reservoirs only:
 *   rule curve, 30-yr statistics bands, published target    (drawn by js/app.js)
 *   level lines: CWMS location levels <P>.Elev.Inst.0.<Top of Dam | Top of Max Flood | Top of Flood |
 *                Top of Conservation | Spillway Crest | Bottom of Conservation | Top/Bottom of Power>
 * Strips under the chart (each its own small chart and axis, sharing the time axis):
 *   reservoirs  inflow / outflow    USACE CWMS <P>.Flow-In / <P>.Flow-Out (same series as the cards)
 *               water temp, turbidity below the dam   USGS 00010 / 63680 at the downstream gage
 *                                   (HCR 14145500, DEX 14150000, CGR 14159500; others not configured)
 *               TDG below the dam   USACE CWMS DEXO / CGRO %-Saturation-TDG (js/tdg.js)
 *   rivers      whichever of flow, stage, water temp, turbidity is not on the main chart (USGS IV/DV)
 * Series that a site does not publish show "not reported" in their strip rather than failing.
 * Reservoirs on 24 H / 7 D / 30 D: the time axis runs past "now" into a forecast zone; basin rain
 * shows the model's forecast hours there (faded) and inflow / outflow the NWRFC inflow forecast
 * (dashed, data/inflow-fcst.json via js/inflowfc.js) where NWRFC publishes one.
 *
 * Long windows use reduced data: CWMS as 6-hour means beyond 35 days, USGS daily values beyond
 * 120 days (the IV service limit): daily means, turbidity daily medians (USGS publishes no daily mean
 * for it); where a site has no daily values (gage height), daily means of its instantaneous values.
 * Results are cached for 10 minutes per point, layer and window.
 * Toggle choices are remembered per browser (localStorage; the page works without it).
 *
 * Browser: window.HYDRO.layers. Node: module.exports (for check.js).
 */
(function (root, factory) {
  var H = typeof module === 'object' && module.exports ? require('./data.js') : root.HYDRO;
  var api = factory(H);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.layers = api;
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';

  var HOUR = 3600 * 1000, DAY = 24 * HOUR;
  var TTL = 10 * 60 * 1000;

  // Structural level lines (keys of HYDRO.levels.IDS), top to bottom.
  var LEVELS = [
    { key: 'topDam', label: 'Top of dam' },
    { key: 'topMaxFlood', label: 'Top of max flood' },
    { key: 'topFlood', label: 'Top of flood' },
    { key: 'topCons', label: 'Top of conservation' },
    { key: 'spillwayCrest', label: 'Spillway crest' },
    { key: 'topPower', label: 'Top of power pool' },
    { key: 'bottomPower', label: 'Bottom of power pool' },
    { key: 'bottomCons', label: 'Bottom of conservation' }
  ];

  // Known published elevation targets per project; others are found in their CWMS levels (targetFor).
  var TARGETS = {
    LOP: { idKey: 'injunctionTarget', label: 'Injunction target' },
    GPR: { idKey: 'injunctionTarget', label: 'Injunction target' },
    CGR: { idKey: 'injunctionTarget', label: 'Injunction target' },
    HCR: { idKey: 'interimRisk', label: 'IRRM' }   // Interim Risk Reduction Measure
  };

  // USGS gage just below each dam (water temperature, turbidity).
  var BELOW_DAM = { HCR: { site: '14145500', name: 'MF Willamette abv Salt Crk (HCRO)' }, DEX: { site: '14150000', name: 'MF Willamette nr Dexter (DEXO)' }, CGR: { site: '14159500', name: 'SF McKenzie nr Rainbow (CGRO)' } };
  var TDG = { DEX: 'DEXO.%-Saturation-TDG.Inst.0.0.MIXED-REV', CGR: 'CGRO.%-Saturation-TDG.Inst.0.0.MIXED-REV' };
  var PCODE = { flow: '00060', stage: '00065', temp: '00010', turb: '63680' };

  // Toggleable items per kind; `on` = default.
  var CHART_TOGGLES = [
    { key: 'rule', label: 'Rule curve', on: true },
    { key: 'stats', label: '30-yr bands', on: false },
    { key: 'target', label: 'Published target', on: true }
  ].concat(LEVELS.map(function (l) { return { key: 'lvl:' + l.key, label: l.label, on: false, level: l.key }; }));

  var STRIPS = {
    reservoir: [
      { key: 'flows', label: 'Inflow / outflow', unit: 'cfs', dec: 0, on: true },
      { key: 'gageht', label: 'Gage height below dam', unit: 'ft', dec: 2, on: true },
      { key: 'temp', label: 'Water temp below dam', unit: '°F', dec: 1, on: false },
      { key: 'turb', label: 'Turbidity below dam', unit: 'FNU', dec: 1, on: false },
      { key: 'tdg', label: 'TDG below dam', unit: '% sat', dec: 0, on: false, ref: 110, refLabel: '110% (Oregon/EPA standard, reference)' },
      { key: 'precip', label: 'Basin precipitation', unit: 'in', dec: 2, on: true }
    ],
    river: [
      { key: 'flow', label: 'Discharge', unit: 'cfs', dec: 0, on: false },
      { key: 'stage', label: 'Gage height', unit: 'ft', dec: 2, on: false },
      { key: 'temp', label: 'Water temp', unit: '°F', dec: 1, on: false },
      { key: 'turb', label: 'Turbidity', unit: 'FNU', dec: 1, on: false }
    ]
  };

  // ---- Toggle state (per browser) ---------------------------------------------

  var KEY = 'wvhd:layers:v1';
  var saved = (function () { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })();
  function isOn(item) { return item.key in saved ? !!saved[item.key] : !!item.on; }
  function setOn(key, v) { saved[key] = !!v; try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* memory only */ } }

  // ---- Level values -----------------------------------------------------------

  // [{ key, label, v }] for the levels this project publishes (current version), top to bottom.
  function levelValues(lv, now) {
    var LV = H.levels;
    if (!lv || !LV) return [];
    return LEVELS.map(function (l) { return { key: l.key, label: l.label, v: LV.constantAt(lv, LV.IDS[l.key], now || Date.now()) }; })
      .filter(function (l) { return l.v != null; });
  }

  /*
   * Published elevation target (injunction / interim operations) for a project: the level named in
   * TARGETS, otherwise one found in its CWMS location levels (lv, from js/cwms-levels.js) whose id is
   * an elevation level mentioning Injunction, Interim or Target (Injunction preferred). Returns
   * { id: level id suffix, label, discovered } or null. Storage-only targets are not elevation curves.
   */
  function targetFor(code, lv) {
    var t = TARGETS[code], LV = H.levels;
    if (t && LV) return { id: LV.IDS[t.idKey], label: t.label };
    if (!lv || !lv.levels) return null;
    var keys = Object.keys(lv.levels).filter(function (k) {
      return /^Elev[^.;]*\.Inst\.0\./.test(k) && /injunction|interim|target/i.test(k) && !/temp|odeq/i.test(k);
    });
    if (!keys.length) return null;
    keys.sort(function (a, b) { return (/injunction/i.test(b) ? 1 : 0) - (/injunction/i.test(a) ? 1 : 0) || a.localeCompare(b); });
    var name = keys[0].split('.Inst.0.')[1].replace(/[-_]+/g, ' ').replace(/interim risk reduction measures?/i, 'IRRM');
    return { id: keys[0], label: name.charAt(0).toUpperCase() + name.slice(1), discovered: true };
  }

  // ---- Strip data ---------------------------------------------------------------

  var cache = {};

  // Daily statistic asked for per parameter: turbidity has no daily mean, only median / max / min (checked
  // 2026-12-04 at 14150000, 14159500, 14162500, 14152000). Gage height has daily means at few sites (14158050);
  // where a site has none, its instantaneous values are reduced to daily means (ivDaily).
  var DV_STAT = { flow: '00003', temp: '00003', turb: '00008', stage: '00003' };
  var DV_HOW = { '00003': 'USGS daily means', '00008': 'USGS daily medians' };
  var IV_CHUNK = 60 * DAY;

  function ivFetch(site, param, start, end) {
    return H.usgsFetch({ sites: [site], codes: [PCODE[param]], daily: false, stat: null, start: start, end: end }, 45000)
      .then(function (j) { return H.history.parseUsgs(j, false)[PCODE[param]] || null; });
  }

  // Daily means (Pacific days, stamped at noon) of an instantaneous series. Pure (check.js).
  function dailyMeans(s) {
    var out = { t: [], v: [] }, key = null, sum = 0, n = 0, PST = 8 * HOUR;
    for (var i = 0; i <= s.t.length; i++) {
      var k = i < s.t.length ? Math.floor((s.t[i] - PST) / DAY) : null;
      if (k !== key && n) { out.t.push(key * DAY + PST + DAY / 2); out.v.push(sum / n); sum = 0; n = 0; }
      if (k == null) break;
      key = k; sum += s.v[i]; n++;
    }
    return out;
  }

  // Long window without daily values: instantaneous values in 60-day requests, reduced to daily means.
  function ivDaily(site, param, start, end) {
    var parts = [];
    for (var b = start; b < end; b += IV_CHUNK) parts.push([b, Math.min(end, b + IV_CHUNK)]);
    return Promise.all(parts.map(function (c) { return ivFetch(site, param, c[0], c[1]).catch(function () { return null; }); })).then(function (rs) {
      var all = { t: [], v: [] }, last = -Infinity;
      rs.forEach(function (r) { if (r) for (var i = 0; i < r.t.length; i++) if (r.t[i] > last) { all.t.push(r.t[i]); all.v.push(r.v[i]); last = r.t[i]; } });
      return { s: all.t.length ? dailyMeans(all) : null, how: 'daily means of USGS instantaneous values' };
    });
  }

  function usgs(site, param, start, end) {
    var p;
    if (end - start <= 120 * DAY) p = ivFetch(site, param, start, end).then(function (s) { return { s: s, how: 'USGS instantaneous' }; });
    else {
      var stat = DV_STAT[param];
      p = (stat ? H.usgsFetch({ sites: [site], codes: [PCODE[param]], daily: true, stat: stat, start: start, end: end }, 45000)
        .then(function (j) { return { s: H.history.parseUsgs(j, true)[PCODE[param]] || null, how: DV_HOW[stat] }; }, function () { return null; }) : Promise.resolve(null))
        .then(function (r) { return r && r.s && r.s.t.length ? r : ivDaily(site, param, start, end); });
    }
    return p.then(function (r) {
      // Impossible readings (below 0 °C or above 35 °C, USGS sentinels; js/temptargets.js okTemp) become gaps.
      var okT = H.tempTargets && H.tempTargets.okTemp;
      if (r.s && param === 'temp') r.s = { t: r.s.t, v: r.s.v.map(function (c) { return okT && !okT(c) ? null : H.cToF(c); }) };
      return r;
    });
  }

  function cwms(spec, start, end) {
    return (end - start > 35 * DAY ? H.history.cwmsChunks(spec, start, end) : H.fetchCwms(spec, start, end))
      .then(function (s) { return { s: s, how: end - start > 35 * DAY ? '6-hour means' : 'as reported' }; });
  }

  // Live 7-day series covers [start, end]?
  function liveCovers(s, start) { return s && s.t && s.t.length && s.t[0] <= start + 2 * HOUR; }

  /*
   * Data for one strip over [start, end]. Resolves { lines: [{ label, t, v, cls, fc, bars, issued }], src, note, empty }.
   * e: project or station; key: strip key; live: the entity's live 7-day data (snapshot) or null;
   * until: end of the forecast zone right of "now" (reservoirs), or null. With it the precipitation strip
   * also returns the forecast hours (a second line, fc: true) and inflow / outflow adds the NWRFC inflow
   * forecast (js/inflowfc.js; dashed, fc: true) or a note that there is none for this project.
   */
  function load(e, key, start, end, live, until) {
    var fcTo = until && until > Date.now() ? until : null;
    var ck = e.id + '|' + key + '|' + Math.round(start / (5 * 60000)) + '|' + Math.round(end / (5 * 60000)) + (fcTo ? '|f' + Math.round(fcTo / HOUR) : ''), c = cache[ck];
    if (c && Date.now() - c.at < TTL) return c.p;
    var p, res = e.kind === 'reservoir';
    var one = function (r, label, cls, src) { return { lines: r.s && r.s.t.length ? [{ label: label, t: r.s.t, v: r.s.v, cls: cls }] : [], src: src + (r.how ? ' (' + r.how + ')' : '') }; };
    if (res && key === 'flows') {
      var useLive = live && liveCovers(live.out, start) && liveCovers(live.inflow, start);
      p = (useLive ? Promise.resolve([{ s: live.out }, { s: live.inflow }]) : Promise.all([cwms(e.series.out, start, end), cwms(e.series.inflow, start, end)]))
        .then(function (r) {
          var lines = [], gageNote = '';
          // USACE outflow continued with the below-dam USGS gage (its outflow equals that gage reading for
          // reading) when USACE is behind, so a release change the gage shows is on the chart too.
          var outS = r[0].s;
          if (e.gage && live && live.gage && H.continueWith) {
            var c = H.continueWith(outS, live.gage);
            if (c !== outS && c.usgsFrom) { gageNote = '; outflow after ' + new Date(c.usgsFrom).toISOString().slice(11, 16) + ' UTC from USGS ' + e.gage.site + ' (USACE behind)'; outS = c; }
          }
          if (outS && outS.t.length) lines.push({ label: 'Outflow', t: outS.t, v: outS.v, cls: 'st-out', usgsFrom: outS.usgsFrom || null, cwmsLast: outS.cwmsLast || null });
          if (r[1].s && r[1].s.t.length) lines.push({ label: 'Computed inflow', t: r[1].s.t, v: r[1].s.v, cls: 'st-in' });
          // (The below-dam USGS gage is not drawn here: USACE's outflow is that gage reading, so the two lines
          // coincide; the gage is in the project header, where it shows a release change sooner.)
          return { lines: lines, src: 'USACE CWMS ' + e.series.out.name + ', ' + e.series.inflow.name + (useLive ? '' : ' (' + (r[0].how || '') + ')') + gageNote };
        });
      if (fcTo && H.inflowFc) p = p.then(function (r) { return H.inflowFc.load().then(function (f) { return withInflowFc(e, r, f, start, fcTo); }); });
    } else if (res && key === 'gageht') {
      // USGS gage height just below the dam; LOP / GPR: the tailwater pool (Dexter / Foster forebay).
      if (e.gage) {
        p = (live && liveCovers(live.gageHt, start) ? Promise.resolve({ s: live.gageHt }) : usgs(e.gage.site, 'stage', start, end))
          .then(function (r) { return one(r, 'Gage height', 'st-gh', 'USGS ' + e.gage.site + ' ' + e.gage.name + ', 00065'); });
      } else if (e.tail) {
        p = (live && liveCovers(live.tail, start) ? Promise.resolve({ s: live.tail }) : cwms({ name: e.tail.series, unit: 'ft' }, start, end))
          .then(function (r) { var o = one(r, 'Tailwater (' + e.tail.name + ')', 'st-gh', 'USACE CWMS ' + e.tail.series + ' (' + e.name + ' releases into ' + e.tail.name + ')'); return o; });
      } else p = Promise.resolve({ lines: [], src: 'No public gage height below ' + e.name + '.' });
    } else if (res && (key === 'temp' || key === 'turb')) {
      var bd = belowSite(e.code, key), sgr = key === 'temp' && tmdlOnly(e.code) ? H.tempTargets.SURROGATE[e.code] : null;
      if (sgr) {
        // TMDL-only dams: the release gauge, and the inflow 7DADM + allowance as the dashed target.
        p = Promise.all([usgs(sgr.release, key, start, end), surSites(e.code, start, end)]).then(function (x) {
          var o = one(x[0], 'Water temp', 'st-a', 'USGS ' + sgr.release + ' (release), ' + PCODE[key]), b = H.tempSurrogate.band(e.code, x[1], start, end);
          if (b) { o.band = b; o.src += '; dashed: target (7DADM), ' + b.src; }
          return o;
        });
      } else p = bd ? usgs(bd.site, key, start, end).then(function (r) { return withBand(one(r, key === 'temp' ? 'Water temp' : 'Turbidity', 'st-a', 'USGS ' + bd.site + ' ' + bd.name + ', ' + PCODE[key]), key, e.code, start, end); })
        : Promise.resolve({ lines: [], src: 'No USGS gage below ' + e.name + ' is configured on this site.' });
    } else if (res && key === 'tdg') {
      p = TDG[e.code] ? cwms({ name: TDG[e.code], unit: '%' }, start, end).then(function (r) { return one(r, 'TDG', 'st-a', 'USACE CWMS ' + TDG[e.code]); })
        : Promise.resolve({ lines: [], src: 'No public TDG series below ' + e.name + ' (published for Dexter and Cougar only).' });
    } else if (res && key === 'precip') {
      p = H.weather.loadRange(e.code, start, fcTo || end).then(function (r) {
        var s = r.s, now = Date.now(), lines = [];
        if (s) {
          // Past hours solid; forecast hours (only with a forecast zone) as their own, faded line.
          var k = 0; while (k < s.t.length && s.t[k] <= now) k++;
          var m = k; if (fcTo) while (m < s.t.length && s.t[m] <= fcTo) m++;
          if (k) lines.push({ label: r.hourly ? 'Rain per hour (model)' : 'Rain per day (model)', t: s.t.slice(0, k), v: s.p.slice(0, k), cls: 'st-a', bars: true });
          if (m > k) lines.push({ label: 'Forecast (model)', t: s.t.slice(k, m), v: s.p.slice(k, m), cls: 'st-a st-pfc', bars: true, fc: true });
        }
        return { lines: lines, src: r.src + (fcTo && s && s.t.length ? '; faded: forecast hours of the same model' : '') };
      });
    } else if (!res && PCODE[key]) {
      var lbl = { flow: 'Discharge', stage: 'Gage height', temp: 'Water temp', turb: 'Turbidity' }[key];
      p = usgs(e.site, key, start, end).then(function (r) { return withBand(one(r, lbl, 'st-a', 'USGS ' + e.site + ', ' + PCODE[key]), key, e.id, start, end); });
    } else p = Promise.resolve({ lines: [], src: 'unknown layer' });
    p = p.then(function (r) { r.empty = !r.lines.length; return r; }, function (err) { delete cache[ck]; return { lines: [], src: '', empty: true, error: err.message || 'failed' }; });
    cache[ck] = { at: Date.now(), p: p };
    return p;
  }

  /*
   * Water temperature target band (°F) over [start, end] from js/temptargets.js (get(key, t) -> { kind, lo, hi, metric,
   * src } in °C, or null): one value per Pacific day, runs of equal days merged. TMDL targets have hi only (lo is
   * drawn for agency bands only).
   * -> { segs: [{ t0, t1, lo, hi }], metric, src, srcLinks } or null (no module, or no target in the window).
   */
  function tempBand(code, start, end) {
    var TT = H.tempTargets;
    if (!TT || !TT.get || !code || !(end > start)) return null;
    var segs = [], src = '', links = null, metric = '', PST = 8 * HOUR;
    for (var d = Math.floor((start - PST) / DAY) * DAY + PST; d < end; d += DAY) {
      var g = TT.get(code, d + DAY / 2);
      if (!g || g.kind === 'tmdl' || (g.lo == null && g.hi == null)) continue;   // the 2006 TMDL targets are superseded: not shown
      var lo = g.lo == null || g.kind === 'tmdl' ? null : H.cToF(g.lo), hi = g.hi == null ? null : H.cToF(g.hi);
      var a = Math.max(d, start), b = Math.min(d + DAY, end), last = segs[segs.length - 1];
      if (last && last.t1 === a && last.lo === lo && last.hi === hi) last.t1 = b;
      else segs.push({ t0: a, t1: b, lo: lo, hi: hi });
      src = g.src || src; links = g.srcLinks || links; metric = g.metric || metric;
    }
    return segs.length ? { segs: segs, metric: metric, src: src, srcLinks: links } : null;
  }

  function tmdlOnly(code) { return !!(H.tempSurrogate && H.tempSurrogate.TMDL_ONLY.indexOf(code) >= 0 && H.tempTargets && H.tempTargets.SURROGATE); }
  /*
   * TMDL-only dams (js/tempsurrogate.js): daily max water temperature at the release and inflow gauges over
   * [start − 8 d, end] (USGS daily values; mean flow too where several gauges feed the reservoir), with the live
   * snapshot's days on top. Resolves { site: { tmax, q } }.
   */
  function surSites(code, start, end) {
    var TS = H.tempSurrogate, sg = H.tempTargets.SURROGATE[code], sites = TS.sitesOf(code), multi = sg.up.length > 1, from = start - 8 * DAY;
    var dv = function (site, pc, stat) {
      return H.usgsFetch({ sites: [site], codes: [pc], daily: true, stat: stat, start: from, end: end }, 45000)
        .then(function (j) { return H.history.parseUsgs(j, true)[pc] || null; }, function () { return null; });
    };
    return Promise.all(sites.map(function (s) { return Promise.all([dv(s, '00010', '00001'), multi && s !== sg.release ? dv(s, '00060', '00003') : null]); }))
      .then(function (rs) {
        var out = {};
        rs.forEach(function (r, i) {
          var o = out[sites[i]] = { tmax: {}, q: {} };
          [[r[0], 'tmax'], [r[1], 'q']].forEach(function (x) { if (x[0]) x[0].t.forEach(function (t, k) { o[x[1]][TS.dayKey(t - HOUR)] = x[0].v[k]; }); });
        });
        return TS.mergeSites(out, TS.liveSites());
      });
  }

  // Water temperature strips: the target band (drawn dashed) where one applies.
  function withBand(r, key, code, start, end) {
    var b = key === 'temp' ? tempBand(code, start, end) : null;
    if (b) { r.band = b; r.src += '; dashed: target' + (b.metric ? ' (' + b.metric + ')' : '') + (b.src ? ', ' + b.src : ''); }
    return r;
  }

  // Adds the NWRFC inflow forecast (f: js/inflowfc.js result) to an inflow / outflow strip result.
  function withInflowFc(e, r, f, start, until) {
    var pf = f && f.projects && f.projects[e.code];
    if (!pf) {
      r.note = 'No NWRFC inflow forecast for ' + e.name + (f && f.error ? ' (forecast file unavailable: ' + f.error + ')' : '') + '.';
      return r;
    }
    var t = [], v = [];
    // Forecast points in the window, plus one either side so the line reaches the edges.
    pf.t.forEach(function (ft, i) { if ((ft >= start && ft <= until) || (pf.t[i + 1] >= start && ft < start) || (pf.t[i - 1] <= until && ft > until)) { t.push(ft); v.push(pf.v[i]); } });
    if (t.length < 2) { r.note = 'NWRFC inflow forecast for ' + e.name + ' does not cover this window.'; return r; }
    // Drawn as the continuation of the observed inflow: from its last reading on, forecast points after it.
    var ob = r.lines.filter(function (l) { return !l.fc && /(^|\s)st-in(\s|$)/.test(l.cls || ''); })[0], oi = ob ? ob.t.length - 1 : -1;
    while (oi >= 0 && ob.v[oi] == null) oi--;
    if (oi >= 0 && ob.t[oi] < t[t.length - 1]) {
      var t2 = [ob.t[oi]], v2 = [ob.v[oi]];
      t.forEach(function (ft, i) { if (ft > ob.t[oi]) { t2.push(ft); v2.push(v[i]); } });
      if (t2.length >= 2) { t = t2; v = v2; }
    }
    r.lines = r.lines.concat([{ label: 'Inflow forecast (NWRFC)', t: t, v: v, cls: 'st-in st-fcl', fc: true, issued: pf.issued, page: pf.page }]);
    r.src += '; dashed: NWRFC inflow forecast ' + (pf.lid || '') + ' (NW River Forecast Center, copied to this site every 30 min)';
    return r;
  }

  // USGS gauge below a dam for a strip: BELOW_DAM, or for water temperature the gauge js/temptargets.js judges (all 13
  // dams; Lookout Point and Detroit share Dexter's and Big Cliff's).
  function belowSite(code, key) {
    if (BELOW_DAM[code]) return BELOW_DAM[code];
    var d = key === 'temp' && H.tempTargets && H.tempTargets.DAMS[code];
    return d ? { site: d.gauge, name: d.gaugeName } : null;
  }

  // Why a strip cannot have data for this entity (known without fetching), or null.
  function unavailable(e, key) {
    if (e.kind === 'reservoir') {
      if (key === 'precip' && !(H.weather && H.weather.BASINS[e.code])) return 'No basin weather points configured for ' + e.name + '.';
      if ((key === 'temp' || key === 'turb') && !belowSite(e.code, key)) return 'No USGS gage below ' + e.name + ' is configured for water temperature or turbidity.';
      if (key === 'gageht' && !e.gage && !e.tail) return 'No public gage height or tailwater series below ' + e.name + '.';
      if (key === 'tdg' && !TDG[e.code]) return 'No public TDG series below ' + e.name + ' (published for Dexter and Cougar only).';
    }
    return null;
  }

  // Strips offered for an entity (rivers: not the parameter already on the main chart).
  function stripsFor(e, mainParam) {
    if (e.kind === 'reservoir') return STRIPS.reservoir;
    return STRIPS.river.filter(function (s) { return s.key !== mainParam && (s.key !== 'flow' || e.params.indexOf('flow') >= 0); });
  }

  return {
    LEVELS: LEVELS, TARGETS: TARGETS, BELOW_DAM: BELOW_DAM, TDG: TDG, PCODE: PCODE,
    CHART_TOGGLES: CHART_TOGGLES, STRIPS: STRIPS, _clear: function () { Object.keys(cache).forEach(function (k) { delete cache[k]; }); },
    isOn: isOn, setOn: setOn, levelValues: levelValues, targetFor: targetFor, unavailable: unavailable, stripsFor: stripsFor, load: load, withInflowFc: withInflowFc, tempBand: tempBand, _cache: cache,
    DV_STAT: DV_STAT, dailyMeans: dailyMeans, usgs: usgs
  };
});
