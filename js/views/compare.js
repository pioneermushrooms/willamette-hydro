/*
 * Compare view (#/compare): small multiples of any number of sites on one time axis, for live monitoring.
 *   Reservoir panel: pool elevation with the governing target (injunction / IRRM target or rule curve; its value at the
 *     edge when out of range), pool forecast dashed, a dot and value at the latest reading; inflow / outflow with
 *     ticks where the release changed; basin rain (forecast faded).
 *   River-gauge panel: flow (NWS action flow at the edge when out of range) and gage height.
 *   Header: the name in the board's status colour and the age of the latest reading, then one fixed row of values
 *     (pool, vs target, ft/hr, net, out, in, +24 h, rain) that never wraps; narrow panels drop the later cells.
 * Scales: every pool panel fits its own data ("same span", one height in feet for all, was removed at the owner's
 *   request; _scale still takes a span for tests). Rain shares one scale; each flow strip has its own.
 * Grid: 1–8 sites in 2 columns, 9 or more in 3, phone 1. Sites in the URL (#/compare?s=DET,LOP,JASPER) and in
 *   localStorage; "All dams" / "All gauges". Charts always fill the window; ⛶ shows the charts only. A dam's NWRFC inflow
 *   forecast continues its inflow line, faint and dashed, tagged "NWRFC" (not on 30 d).
 * Data: 24 h – 7 d from what the Overview already loads (HYDRO.live); 30 d per site on screen, cached. Panels draw only
 *   on screen (IntersectionObserver) and update in place on the 3-min poll (no re-layout).
 * What-if (js/whatif.js, js/routing.js): on a modelled dam a small "What if" opens one control row (release ± or = cfs,
 *   from an hour, ramped at the published limit); the river panels below get one faint dashed line (flow + the routed
 *   change) and one note "+500 cfs · +0.31 ft by 16:00". ✕ closes it. Not remembered.
 * Browser only: window.HYDRO.views.compare (pure helpers exposed with a leading underscore for check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO;
  H.views = H.views || {};
  var HOUR = 3600e3, DAY = 24 * HOUR, KEY = 'wvhd:compare', KEY_OPT = 'wvhd:compare-opt';
  var RANGES = [['24h', '24 h', 24], ['3d', '3 d', 72], ['7d', '7 d', 168], ['30d', '30 d', 720]];
  var SITES = {}, DAMS = [], GAUGES = [];
  H.projects.forEach(function (p) { SITES[p.code] = { key: p.code, kind: 'res', e: p }; DAMS.push(p.code); });
  // Santiam gauges sit with the Santiam dams; the rest under Rivers.
  var SAN_G = [];
  H.stations.forEach(function (s) { SITES[s.short] = { key: s.short, kind: 'riv', e: s }; (/Santiam/.test(s.river) ? SAN_G : GAUGES).push(s.short); });
  var DEFAULT = DAMS.slice(); // first visit: all 13 dams, no river gauges
  // Panels and chips in three groups, each in basin order (upstream first).
  var GROUPS = [{ key: 'wil', label: 'Willamette', sites: ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN'] },
    { key: 'san', label: 'Santiam', sites: ['DET', 'BCL', 'GPR', 'FOS'].concat(SAN_G) }, { key: 'riv', label: 'Rivers', sites: GAUGES }];
  GROUPS.forEach(function (g) { g.sites = g.sites.filter(function (k) { return SITES[k]; }); });
  DAMS.forEach(function (k) { if (!GROUPS.some(function (g) { return g.sites.indexOf(k) >= 0; })) GROUPS[0].sites.push(k); });
  // The chip grid: one row per basin × kind, then the two global ALL buttons. ALL keys: a GROUPS key, or one of these.
  var SAN_D = ['DET', 'BCL', 'GPR', 'FOS'].filter(function (k) { return SITES[k]; });
  var CHIP_ROWS = [{ lab: 'Willamette', sub: 'dams', sites: GROUPS[0].sites, all: 'wil', dam: true }, { lab: 'Santiam', sub: 'dams', sites: SAN_D, all: 'sand', dam: true },
    { lab: 'Willamette', sub: 'rivers', sites: GAUGES, all: 'riv' }, { lab: 'Santiam', sub: 'rivers', sites: SAN_G, all: 'sanr' }];
  var ALL_SETS = { dams: DAMS, gauges: GAUGES.concat(SAN_G), sand: SAN_D, sanr: SAN_G };
  var ORDER = GROUPS.reduce(function (a, g) { return a.concat(g.sites); }, []);
  function ordered(list) { return ORDER.filter(function (k) { return list.indexOf(k) >= 0; }); }
  function sections(list) { return GROUPS.map(function (g) { return { key: g.key, label: g.label, sites: g.sites.filter(function (k) { return list.indexOf(k) >= 0; }) }; }).filter(function (g) { return g.sites.length; }); }
  var st = { wi: null, wiR: null, wiStg: {}, el: null, sites: null, range: '3d', t: null, win: null, long: {}, io: null, drawn: {}, ser: {}, scale: 'fit', flowShared: false, fit: true, kiosk: false, lay: null, g: null };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { if (n == null || !isFinite(n)) return '—'; var r = Math.pow(10, d || 0), x = Math.round(n * r) / r; if (x === 0) x = 0; return x.toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n, d) { if (n == null || !isFinite(n)) return '—'; var r = Math.pow(10, d || 0); return Math.round(n * r) === 0 ? '±' + fmt(0, d) : (n > 0 ? '+' : '−') + fmt(Math.abs(n), d); }
  var fT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fFH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fHM = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });
  function rangeH() { return RANGES.filter(function (r) { return r[0] === st.range; })[0][2]; }

  // ---- Sites and options: the URL first (each window keeps its own view and can be bookmarked), then this tab's
  // sessionStorage, then localStorage, then defaults. URL: #/compare?s=LOP,DET&r=3d&sc=same&cfs=0&fit=1[&k=1]
  function readOpts(hash, stored) {
    var o = { range: '3d', scale: 'fit', flowShared: false, fit: true, kiosk: false, fcIn: false }, q = {};
    try { var j = JSON.parse(stored || '{}') || {}; ['range', 'scale', 'flowShared', 'fit', 'fcIn'].forEach(function (k) { if (j[k] != null) o[k] = j[k]; }); } catch (e) { /* bad JSON */ }
    (/\?(.*)$/.exec(hash || '') || ['', ''])[1].split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    if (q.r) o.range = q.r;
    if (q.sc) o.scale = q.sc;
    if (q.cfs) o.flowShared = q.cfs === '1';
    if (q.fit) o.fit = q.fit !== '0';
    if (q.fi) o.fcIn = q.fi === '1';
    o.kiosk = q.k === '1';
    if (!RANGES.some(function (r) { return r[0] === o.range; })) o.range = '3d';
    o.scale = 'fit';   // the only pool scale (old links / saved options with sc=same land here)
    // fixed now (old links and saved options may still carry them): charts always fit the window, flow strips each have
    // their own scale, and a dam's NWRFC inflow forecast always continues its inflow line
    o.fit = true; o.flowShared = false; o.fcIn = true;
    return o;
  }
  var STORES = [function () { return root.sessionStorage; }, function () { return root.localStorage; }];
  function stateHash() {
    return '#/compare?s=' + st.sites.join(',') + '&r=' + st.range + '&sc=' + st.scale + (st.kiosk ? '&k=1' : '');
  }
  function saveOpt() { saveSites(); }

  function parseList(str) { return (str || '').split(',').map(function (x) { return x.trim().toUpperCase(); }).filter(function (k, i, a) { return SITES[k] && a.indexOf(k) === i; }); }
  function readSites(hash, stored) {
    var m = /[?&]s=([A-Za-z,]+)/.exec(hash || ''), list = m ? parseList(m[1]) : [];
    if (!list.length && stored) { try { list = parseList((JSON.parse(stored) || []).join(',')); } catch (e) { list = []; } }
    return ordered(list.length ? list : DEFAULT);
  }
  function saveSites() {
    var o = JSON.stringify({ scale: st.scale, range: st.range });
    STORES.forEach(function (sto) { try { var S0 = sto && sto(); if (S0) { S0.setItem(KEY, JSON.stringify(st.sites)); S0.setItem(KEY_OPT, o); } } catch (e) { /* storage blocked */ } });
    var h = stateHash();
    if (location.hash !== h && history.replaceState) history.replaceState(null, '', h);
  }
  // Columns for n panels: 1–8 in 2 columns, 9 or more in 3 (the phone layout is one column, in CSS).
  function columns(n) { return n >= 9 ? 3 : 2; }
  // Fit to window: columns × rows for the sections in an aw × ah area. Each section starts a new row under a compact
  // heading ("rows"), unless running the panels on together is clearly bigger ("flow": the section name goes on its first
  // panel). Score = the usable size of a ~2:1 chart. -> { cols, rows, pw, ph, flow } or null (below the minimum height).
  var FIT = { gap: 8, head: 18, minH: 220, aspect: 2, flowGain: 1.15 };
  function fitLayout(counts, aw, ah) {
    var n = counts.reduce(function (a, c) { return a + c; }, 0), best = null;
    if (!n || aw <= 0 || ah <= 0) return null;
    [false, true].forEach(function (flow) {
      if (flow && counts.length < 2) return;
      for (var c = 1; c <= n; c++) {
        var rows = flow ? Math.ceil(n / c) : counts.reduce(function (a, k) { return a + Math.ceil(k / c); }, 0);
        var heads = flow ? 0 : counts.length, lines = rows + heads;
        var ph = (ah - heads * FIT.head - (lines - 1) * FIT.gap) / rows, pw = (aw - (c - 1) * FIT.gap) / c;
        var score = Math.min(pw, FIT.aspect * ph) / (flow ? FIT.flowGain : 1);
        if (ph > 0 && (!best || score > best.score + 0.5)) best = { cols: c, rows: rows, pw: Math.floor(pw), ph: Math.floor(ph), flow: flow, score: score };
      }
    });
    return best && best.ph >= FIT.minH ? best : null;
  }
  // Text and margins grow modestly with the panel (1 to 1.6).
  function sizeK(pw, ph) { return Math.max(1, Math.min(1.6, pw / 560, ph / 320)); }

  // ---- Series for a site over the window ------------------------------------------------------------------
  function live() { return H.live || {}; }
  function slice(s, a, b) {
    if (!s || !s.t) return null;
    var t = [], v = [];
    for (var i = 0; i < s.t.length; i++) if (s.t[i] >= a && s.t[i] <= b && s.v[i] != null && isFinite(s.v[i])) { t.push(s.t[i]); v.push(s.v[i]); }
    return t.length ? { t: t, v: v } : null;
  }
  function rainSeries(s, a, b) {
    if (!s || !s.t) return null;
    var t = [], v = [];
    for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b) { t.push(s.t[i]); v.push(s.p ? s.p[i] || 0 : s.v[i] || 0); }
    return t.length ? { t: t, v: v } : null;
  }
  function longFor(site) {
    var c = st.long[site.key], now = Date.now();
    if (c && (c.loading || now - c.at < 30 * 60000)) return c.loading ? null : c;
    var start = now - 31 * DAY, e = site.e, out = { at: now }, jobs = [];
    st.long[site.key] = { loading: true };
    if (site.kind === 'res') {
      jobs.push(H.history.load(e, '30d', null).then(function (r) { out.pool = r.pool; out.rule = r.rule; }, function () {}));
      jobs.push(H.fetchCwms(e.series.inflow, start, now).then(function (s) { out.inflow = s; }, function () {}));
      jobs.push(H.fetchCwms(e.series.out, start, now).then(function (s) { out.out = s; }, function () {}));
      if (H.weather && H.weather.BASINS[e.code]) jobs.push(H.weather.loadRange(e.code, start, now + DAY).then(function (r) { out.rain = r.s; }, function () {}));
    } else jobs.push(H.history.load(e, '30d', null).then(function (r) { out.flow = r.flow; out.stage = r.stage; }, function () {}));
    Promise.all(jobs).then(function () { st.long[site.key] = out; update(); });
    return null;
  }
  // Release changes on an outflow series: the alert rule (≥ 50 cfs and ≥ 20 % vs ~30 min earlier, js/events.js), one tick
  // per change (consecutive steps the same way within 2 h are one change). -> [{ t, v0, v1 }]
  function releaseSteps(s, T) {
    T = T || { releaseCfs: 50, releasePct: 0.2, releaseLag: 30 * 60000 };
    var out = [];
    if (!s || !s.t || s.t.length < 2) return out;
    for (var i = 1; i < s.t.length; i++) {
      var j = i - 1;
      while (j > 0 && s.t[j] > s.t[i] - T.releaseLag + 2 * 60000) j--;
      var v0 = s.v[j], v1 = s.v[i], d = v1 - v0;
      if (v0 == null || v1 == null || !(Math.abs(d) >= T.releaseCfs && Math.abs(d) >= T.releasePct * Math.max(Math.abs(v0), 1))) continue;
      var last = out[out.length - 1];
      if (last && s.t[i] - last.t <= 2 * HOUR && (last.v1 - last.v0 > 0) === (d > 0)) { last.v1 = v1; last.t = s.t[i]; continue; }
      out.push({ t: s.t[i], v0: v0, v1: v1 });
    }
    return out;
  }
  // Typical |rate| (ft/hr) over the window: median of 6-h slopes. A rate well above it stands out.
  function typicalRate(s) {
    if (!s || s.t.length < 4) return null;
    var r = [];
    for (var a = s.t[0]; a + 6 * HOUR <= s.t[s.t.length - 1]; a += 6 * HOUR) {
      var w = slice(s, a, a + 6 * HOUR);
      if (w && w.t.length >= 3) r.push(Math.abs((w.v[w.v.length - 1] - w.v[0]) / ((w.t[w.t.length - 1] - w.t[0]) / HOUR || 1)));
    }
    if (!r.length) return null;
    r.sort(function (x, y) { return x - y; });
    return r[r.length >> 1];
  }
  // NWRFC inflow forecast for a dam (js/inflowfc.js), from the last observed inflow to the window's end; null if none.
  function fcInflow(code, obs, now, b) {
    if (!st.ifc && !st.ifcBusy && H.inflowFc) { st.ifcBusy = true; H.inflowFc.load().then(function (r) { st.ifc = r || {}; st.ser = {}; render(); }, function () { st.ifc = {}; }); }
    var pf = st.ifc && st.ifc.projects && st.ifc.projects[code];
    if (!pf || !pf.t || !pf.t.length) return null;
    var l = obs && obs.t.length ? { t: obs.t[obs.t.length - 1], v: obs.v[obs.v.length - 1] } : null, t = [], v = [];
    if (l) { t.push(l.t); v.push(l.v); }
    pf.t.forEach(function (tt, i) { if (tt > (l ? l.t : now) && tt <= b && pf.v[i] != null) { t.push(tt); v.push(pf.v[i]); } });
    return t.length > 1 ? { t: t, v: v, issued: pf.issued } : null;
  }
  // The trend inflow started at this panel's own latest inflow point (eased out over the horizon; js/app.js trendAnchor).
  function tfOn(f, obs) { var l = null; if (obs && obs.t) for (var i = obs.t.length - 1; i >= 0 && !l; i--) if (obs.v[i] != null) l = { t: obs.t[i], v: obs.v[i] }; return f && l && H.trend.trendAnchor ? H.trend.trendAnchor(f.raw || f, l) : f; }
  // The NWS river forecast (js/nwps.js, NOAA NWPS) from the latest reading to `b`, in the card's unit: { t, v, issued }
  // joined to the last observed point, or null (no forecast).
  function riverFc(g, key, obs, b) {
    var f = g && g.forecast, lp = last(obs);
    if (!f || !f.t || !lp) return null;
    var vs = key === 'flow' ? f.flow : f.stage, o = { t: [lp.t], v: [lp.v], issued: f.issued };
    for (var i = 0; i < f.t.length; i++) { if (f.t[i] <= lp.t || vs[i] == null) continue; o.t.push(f.t[i]); o.v.push(vs[i]); if (f.t[i] > b) break; }
    return o.t.length > 1 ? o : null;
  }
  // "Fcst crest 14,200 cfs Fri 4 PM · action 16,500" (the NWS forecast's 7-day peak; flow where the card shows flow), or ''.
  var fCr = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric' });
  function crestText(site) {
    var L = live(), nw = L.nwps && L.nwps[site.e.id] && L.nwps[site.e.id].gauge, pk = nw && H.nwps && H.nwps.forecastPeak ? H.nwps.forecastPeak(nw, Date.now(), 7) : null;
    if (!pk) return '';
    var g = L.snap && L.snap.stations ? L.snap.stations[site.e.id] : null, useFlow = g && g.flow && g.flow.t && g.flow.t.length && pk.flow != null;
    var th = nw.thresholds && nw.thresholds.action, inCfs = useFlow && th && th.flow != null, thv = th ? (inCfs ? th.flow : th.stage) : null;
    return 'Fcst crest ' + (useFlow ? fmt(pk.flow) + ' cfs' : fmt(pk.stage, 1) + ' ft') + ' ' + fCr.format(new Date(pk.t)) + (thv != null ? ' · action ' + (inCfs ? fmt(thv) : fmt(thv, 1) + ' ft') : '');
  }
  function seriesFor(site, a, b, now) {
    var L = live(), longR = st.range === '30d' ? longFor(site) : null;
    if (st.range === '30d' && !longR) return { loading: true };
    if (site.kind === 'res') {
      var d = L.snap && L.snap.projects ? L.snap.projects[site.e.id] : null;
      var src = longR || { pool: d && (d.poolNow || d.pool), inflow: d && d.inflow, out: d && (d.outNow || d.out), rain: L.wx && L.wx.basins ? L.wx.basins[site.e.code] : null };
      var gov = H.trend && H.trend.govSeries ? H.trend.govSeries(site.e.id, a, b) : null;
      var fc = st.range !== '30d' && H.trend && H.trend.poolForecast ? H.trend.poolForecast(site.e.id, now + FC_FAR) : null;
      var pool = slice(src.pool, a, now), out = slice(src.out, a, now);
      // USACE history missing at the start of the window while CWMS is failing (only a short saved copy): say so.
      var cwf = L.snap && L.snap.sources && L.snap.sources.cwms && L.snap.sources.cwms.failed > 0, el0 = d && d.elev && d.elev.t && d.elev.t.length ? d.elev.t[0] : null;
      var gapTo = !longR && cwf && (el0 == null || el0 > a + 2 * HOUR) ? (el0 != null ? el0 : now) : null;
      return { gapTo: gapTo, main: pool, ref: gov ? slice(gov, a, b) : null, gov: gov, unit: 'ft', mainDec: 2, fc: fc,
        flowsIn: slice(src.inflow, a, now), flowsOut: out, flowsFc: st.fcIn && st.range !== '30d' ? fcInflow(site.e.code, slice(src.inflow, a, now), now, b) : null, flowsTf: st.range !== '30d' && H.trend && H.trend.trendForecast ? tfOn(H.trend.trendForecast(site.e.id), slice(src.inflow, a, now)) : null, rain: rainSeries(src.rain, a, b), rainGhost: H.fcstGhost ? H.fcstGhost.rainGhost(site.e.code, now, b, now) : null,
        rainD: H.fcstGhost && src.rain ? H.fcstGhost.rainDelta([site.e.code], (function () { var o = {}; o[site.e.code] = src.rain; return o; })(), 24, null, now) : null, steps: releaseSteps(out, H.events && H.events.T),
        rate: pool && H.poolRate ? H.poolRate(pool) : null, typ: typicalRate(pool) };
    }
    var g = L.snap && L.snap.stations ? L.snap.stations[site.e.id] : null, src2 = longR || g || {};
    var flow = slice(src2.flow, a, now), stage = slice(src2.stage, a, now);
    var nw = L.nwps && L.nwps[site.e.id] && L.nwps[site.e.id].gauge, th = nw && nw.thresholds && nw.thresholds.action;
    var rf = riverFc(nw, flow ? 'flow' : 'stage', flow || stage, b);
    return flow ? { main: flow, unit: 'cfs', mainDec: 0, refVal: th && th.flow, refLabel: 'ACTION', sub: stage, subUnit: 'ft', rfc: rf }
      : { main: stage, unit: 'ft', mainDec: 2, refVal: th && th.stage, refLabel: 'ACTION', rfc: rf };
  }
  function valAt(s, t, tol) {
    if (!s || !s.t.length) return null;
    var lo = 0, hi = s.t.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
    var i = Math.abs(s.t[lo] - t) <= Math.abs(s.t[hi] - t) ? lo : hi;
    return Math.abs(s.t[i] - t) <= (tol || 3 * HOUR) ? s.v[i] : null;
  }
  function interpAt(s, t) {
    if (!s || !s.t.length || t < s.t[0] || t > s.t[s.t.length - 1]) return null;
    for (var i = 1; i < s.t.length; i++) if (s.t[i] >= t) return s.v[i - 1] + (s.v[i] - s.v[i - 1]) * (t - s.t[i - 1]) / ((s.t[i] - s.t[i - 1]) || 1);
    return s.v[s.v.length - 1];
  }
  function sumOver(s, a, b) { if (!s) return null; var x = 0, n = 0; s.t.forEach(function (t, i) { if (t > a && t <= b) { x += s.v[i]; n++; } }); return n ? x : null; }
  function last(s) { return s && s.t.length ? { t: s.t[s.t.length - 1], v: s.v[s.v.length - 1] } : null; }

  // ---- Shared scales ------------------------------------------------------------------------------------------
  // Pool "same span": the largest span any shown pool panel needs (its data and forecast, at least 1 ft), so every pool
  // panel shows the same number of feet. Flows: one cfs top for all panels when shared. Rain: one in/h top for all.
  function globalScales(keys) {
    var span = 1, fmax = 0, rmax = 0.05;
    keys.forEach(function (k) {
      var S = st.ser[k];
      if (!S || S.loading) return;
      if (SITES[k].kind === 'res') {
        if (S.main) { var v = S.main.v.concat(S.fc ? S.fc.v : []); span = Math.max(span, Math.max.apply(null, v) - Math.min.apply(null, v)); }
        [S.flowsIn, S.flowsOut].forEach(function (q) { if (q) fmax = Math.max(fmax, Math.max.apply(null, q.v)); });
        if (S.rain) rmax = Math.max(rmax, Math.max.apply(null, S.rain.v));
        if (S.rain && S.rainGhost) rmax = Math.max(rmax, Math.max.apply(null, S.rainGhost.v));
      }
    });
    return { span: span, fmax: fmax, rmax: rmax };
  }
  // Range of a main chart. same: the shared span, centred on this panel's data; the reference joins only if it fits.
  // fit: the data first, the reference only within 3× (as the trend chart).
  function scale(vals, refVals, minSpan, span) {
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), inRef = false;
    if (span) { var c = (lo + hi) / 2; lo = c - span / 2; hi = c + span / 2; }
    else if (hi - lo < minSpan) { var c2 = (lo + hi) / 2; lo = c2 - minSpan / 2; hi = c2 + minSpan / 2; }
    if (refVals.length) {
      var a = Math.min.apply(null, refVals), b = Math.max.apply(null, refVals);
      if (span) inRef = a >= lo && b <= hi;
      else { var a2 = Math.min(lo, a), b2 = Math.max(hi, b); if (b2 - a2 <= 3 * (hi - lo)) { lo = a2; hi = b2; inRef = true; } }
    }
    var pad = (hi - lo) * 0.08;
    return { lo: lo - pad, hi: hi + pad, inRef: inRef };
  }

  // Flow axis (dam inflow / outflow panel, river flow charts): tight to the OBSERVED flow in the chosen past window (and a
  // dam's short trend line), 10 % padding, at least max(100 cfs, 10 % of the mean) tall; never forced to 0. Forecasts
  // (NWRFC inflow, the NWS river forecast), pool, rain, thresholds and the trend band do not widen it: a forecast that
  // leaves the range is clipped at the edge with "↑ 5,800" / "↓ 900" where it leaves (clipMarks). -> { lo, hi }
  var FLOW_PAD = 0.10;
  // A river's flow chart: the flow range; the action / flood line only when it falls inside (else the edge label says where).
  function flowSc(vals, refVals) {
    var r = flowRange(vals), inRef = refVals.length > 0 && refVals.every(function (q) { return q >= r.lo && q <= r.hi; });
    return { lo: r.lo, hi: r.hi, inRef: inRef };
  }
  function flowRange(vals) {
    var v = (vals || []).filter(function (q) { return q != null && isFinite(q); });
    if (!v.length) return { lo: 0, hi: 100 };
    var lo = Math.min.apply(null, v), hi = Math.max.apply(null, v), mean = v.reduce(function (s0, q) { return s0 + q; }, 0) / v.length;
    var minSpan = Math.max(100, 0.1 * Math.abs(mean));
    if (hi - lo < minSpan) { var c = (lo + hi) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
    var pad = (hi - lo) * FLOW_PAD;
    return { lo: lo - pad, hi: hi + pad };
  }

  // Where a series leaves [lo, hi]: { up: { t, v: its max } | null, dn: { t, v: its min } | null } (t = first time out).
  function outOfRange(s, lo, hi) {
    var o = { up: null, dn: null };
    if (!s || !s.t) return o;
    s.t.forEach(function (t, i) {
      var v = s.v[i];
      if (v == null) return;
      if (v > hi) { if (!o.up) o.up = { t: t, v: v }; else if (v > o.up.v) o.up.v = v; }
      if (v < lo) { if (!o.dn) o.dn = { t: t, v: v }; else if (v < o.dn.v) o.dn.v = v; }
    });
    return o;
  }
  // The clip labels for a forecast: "↑ 5,800" at the top edge, "↓ 900" at the bottom, where it leaves the range.
  function clipMarks(s, lo, hi, x, y0, h, cls) {
    var o = outOfRange(s, lo, hi), out = '';
    if (o.up) out += '<text class="cp-clip ' + cls + '" x="' + (x(o.up.t) + 3 * K).toFixed(1) + '" y="' + (y0 + 9 * K).toFixed(1) + '">↑ ' + fmt(o.up.v) + '</text>';
    if (o.dn) out += '<text class="cp-clip ' + cls + '" x="' + (x(o.dn.t) + 3 * K).toFixed(1) + '" y="' + (y0 + h - 3 * K).toFixed(1) + '">↓ ' + fmt(o.dn.v) + '</text>';
    return out;
  }

  // ---- Drawing --------------------------------------------------------------------------------------------
  // Chart sizes at scale 1 (set per panel by dims()).
  var ML = 44, MR = 46, PH = 96, G = 8, FH = 38, RH = 24, XH = 14, K = 1;
  // Fit mode: the plot's height comes from the panel; the pool chart takes most of the extra, the strips a little.
  function dims(el, W, res) {
    // a dam's flow chart takes ~40 % of the plot (in / out readable), the pool the upper part; a river's stage strip stays thin
    var ph0 = res ? 80 : 96, fh0 = res ? 64 : 38, fk = res ? 0.38 : 0.12;
    var k = st.lay ? sizeK(W, st.lay.ph) : 1, d = { k: k, ML: Math.round(44 * k), MR: Math.round(46 * k), XH: Math.round(14 * k), FH: fh0, RH: 24, PH: ph0 };
    if (!st.lay) return d;
    var avail = Math.max(120, el.clientHeight || 0) - 4 - d.XH - 2 * G, base = (ph0 + fh0 + (res ? 24 : 0)) * k, extra = Math.max(0, avail - base);
    d.FH = Math.round(fh0 * k + fk * extra); d.RH = res ? Math.round(24 * k + 0.05 * extra) : 0;
    d.PH = Math.max(60, Math.round(avail - d.FH - d.RH - (res ? 0 : -G)));
    return d;
  }
  function pathOf(s, x, y) { var d = ''; for (var i = 0; i < s.t.length; i++) d += (i ? 'L' : 'M') + x(s.t[i]).toFixed(1) + ' ' + y(s.v[i]).toFixed(1); return d; }
  function ticks(a, b) {
    var out = [], span = (b - a) / HOUR, step = span <= 30 ? 6 : span <= 400 ? 24 : 24 * 7;   // daily up to ~16 d (7 d back + a 7-day forecast)
    for (var t = Math.ceil(a / HOUR) * HOUR; t <= b; t += HOUR) {
      var p = {}; fParts.formatToParts(new Date(t)).forEach(function (q) { p[q.type] = q.value; });
      var h = +p.hour % 24;
      if (step === 6 ? h % 6 === 0 : h === 0 && (step === 24 || p.weekday === 'Mon')) out.push({ t: t, lab: step === 6 ? (h === 0 ? p.weekday : h + ':00') : step === 24 && span > 100 ? p.day : p.weekday + ' ' + p.day });
    }
    return out;
  }
  function axLab(y0, v, unit) { return '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (y0 + 8 * K) + '" text-anchor="end">' + v + '</text><text class="cp-ax cp-unit" x="' + (ML - 4) + '" y="' + (y0 + 17 * K) + '" text-anchor="end">' + unit + '</text>'; }
  function endLab(x, y, txt, cls) { return '<text class="cp-end ' + cls + '" x="' + (x + 4 * K).toFixed(1) + '" y="' + (y + 3 * K).toFixed(1) + '">' + txt + '</text>'; }
  function draw(key) {
    var el = st.el.querySelector('[data-cp-plot="' + key + '"]');
    if (!el) return;
    var site = SITES[key], W = Math.max(240, Math.round(el.clientWidth || 480)), now = Date.now(), a = st.win[0], b = st.win[1];
    var dm = dims(el, W, site.kind === 'res'); K = dm.k; ML = dm.ML; MR = dm.MR; PH = dm.PH; FH = dm.FH; RH = dm.RH; XH = dm.XH;
    var S = st.ser[key] || seriesFor(site, a, b, now), res = site.kind === 'res', g = st.g || globalScales(st.sites);
    var hasMid = res ? !!(S.flowsIn || S.flowsOut) : !!S.sub, hasRain = res && !!S.rain;
    var top = 4, my0 = top + PH + G, ry0 = my0 + (hasMid ? FH + G : 0), bottom = ry0 + (hasRain ? RH : 0) - (hasRain ? 0 : G);
    var D = { W: W, ML: ML, MR: MR, K: K, top: top, PH: PH, my0: my0, FH: FH, ry0: ry0, RH: RH, res: res };
    var Ht = bottom + XH, x = function (t) { return ML + (t - a) / (b - a) * (W - ML - MR); };
    var svg = '<svg class="cp-svg" width="' + W + '" height="' + Ht + '" viewBox="0 0 ' + W + ' ' + Ht + '">';
    ticks(a, b).forEach(function (k) { var xx = x(k.t).toFixed(1); svg += '<line class="cp-gl" x1="' + xx + '" x2="' + xx + '" y1="' + top + '" y2="' + bottom + '"/><text class="cp-ax" x="' + xx + '" y="' + (Ht - 3) + '" text-anchor="middle">' + k.lab + '</text>'; });
    if (now < b) svg += '<rect class="cp-future" x="' + x(now).toFixed(1) + '" y="' + top + '" width="' + (W - MR - x(now)).toFixed(1) + '" height="' + (bottom - top) + '"/>';
    if (S.gapTo && S.gapTo > a) {
      var gx = x(Math.min(S.gapTo, now)) - ML;
      svg += '<g class="cp-gap"><title>USACE history unavailable before ' + esc(fT.format(new Date(S.gapTo))) + ' (USACE not responding)' + (S.main && S.main.usgsUntil ? '; pool from the USGS lake gage' : '') + '</title><rect x="' + ML + '" y="' + top + '" width="' + Math.max(0, gx).toFixed(1) + '" height="' + (bottom - top) + '"/>' +
        (gx > 110 * K ? '<text x="' + (ML + 4 * K).toFixed(1) + '" y="' + (top + PH - 4 * K).toFixed(1) + '">USACE history unavailable</text>' : '') + '</g>';
    }
    if (S.loading) svg += '<text class="cp-na" x="' + (W / 2) + '" y="' + (top + PH / 2) + '" text-anchor="middle">loading 30 days…</text>';
    else if (S.main) {
      var wl = !res && st.wiR ? wiLineFor(site, S) : null;
      var fcv = (S.fc ? S.fc.v : []).concat(wl ? wl.v : [], S.rfc ? S.rfc.v : []), refVals = S.ref ? S.ref.v : S.refVal != null ? [S.refVal] : [];
      // a river's flow: the observed flow alone sets the range; its forecast is clipped with a label (clipMarks)
      var rivQ = !res && S.unit === 'cfs', sc = rivQ ? flowSc(S.main.v, refVals) : scale(S.main.v.concat(fcv), refVals, res ? 1 : 0.5, res && st.scale === 'same' ? g.span : 0);
      var y = function (v) { return top + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * D.PH; };   // D: this panel's sizes (the globals change per panel)
      D.y = y; D.inRef = sc.inRef;
      svg += '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (top + 8 * K) + '" text-anchor="end">' + fmt(sc.hi, S.mainDec > 0 ? 1 : 0) + '</text><text class="cp-ax" x="' + (ML - 4) + '" y="' + (top + PH) + '" text-anchor="end">' + fmt(sc.lo, S.mainDec > 0 ? 1 : 0) + '</text>';
      svg += '<clipPath id="cpc-' + key + '"><rect x="' + ML + '" y="' + top + '" width="' + (W - ML - MR) + '" height="' + PH + '"/></clipPath><g clip-path="url(#cpc-' + key + ')">';
      if (sc.inRef && S.ref) svg += '<path class="cp-rule" d="' + pathOf(S.ref, x, y) + '"/>';
      else if (sc.inRef && S.refVal != null) svg += '<line class="cp-rule" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + y(S.refVal).toFixed(1) + '" y2="' + y(S.refVal).toFixed(1) + '"/>';
      if (S.fc && S.fc.t.length > 1) {
        var band = 'M' + S.fc.t.map(function (t, i) { return x(t).toFixed(1) + ' ' + y(S.fc.hi[i]).toFixed(1); }).join('L') + 'L' + S.fc.t.slice().reverse().map(function (t, i) { var k = S.fc.t.length - 1 - i; return x(t).toFixed(1) + ' ' + y(S.fc.lo[k]).toFixed(1); }).join('L') + 'Z';
        svg += '<path class="cp-fcband" d="' + band + '"/><path class="cp-fc" d="' + pathOf(S.fc, x, y) + '"/>';
      }
      if (S.rfc) {
        svg += '<path class="cp-rfc" d="' + pathOf(S.rfc, x, y) + '"><title>NWS forecast, issued ' + esc(fHM.format(new Date(S.rfc.issued))) + '</title></path>';
        var pk = 1; for (var pi = 2; pi < S.rfc.v.length; pi++) if (S.rfc.v[pi] > S.rfc.v[pk]) pk = pi;   // the crest (after the joined reading)
        if (S.rfc.v[pk] > S.rfc.v[0]) svg += '<circle class="cp-rfc-pk" cx="' + x(S.rfc.t[pk]).toFixed(1) + '" cy="' + y(S.rfc.v[pk]).toFixed(1) + '" r="' + (2.6 * K).toFixed(1) + '"><title>Forecast crest ' + fmt(S.rfc.v[pk], S.mainDec) + ' ' + S.unit + ', ' + esc(fCr.format(new Date(S.rfc.t[pk]))) + '</title></circle>';
      }
      svg += '<path class="cp-main' + (res ? '' : ' riv') + '" d="' + pathOf(S.main, x, y) + '"/>' + (wl ? '<path class="cp-wi" d="' + pathOf(wl, x, y) + '"/>' : '') + '</g>';
      if (rivQ) svg += clipMarks(S.rfc, sc.lo, sc.hi, x, top, D.PH, 'cp-clip-rfc') + clipMarks(wl, sc.lo, sc.hi, x, top, D.PH, 'cp-clip-wi');
      if (!sc.inRef && refVals.length) {
        var rv = S.ref ? S.ref.v[S.ref.v.length - 1] : S.refVal, up = rv > sc.hi, rl = res ? (S.gov && S.gov.kind === 'target' ? 'TARGET' : 'RULE') : S.refLabel;
        svg += '<text class="cp-edge" x="' + (W - MR - 2) + '" y="' + (up ? top + 9 * K : top + PH - 3) + '" text-anchor="end">' + rl + ' ' + fmt(rv, res ? 1 : S.mainDec) + ' ' + S.unit + ' ' + (up ? '↑' : '↓') + '</text>';
      }
      var lp = last(S.main);
      if (lp && lp.t >= a) svg += '<circle class="cp-dot' + (res ? '' : ' riv') + '" cx="' + x(lp.t).toFixed(1) + '" cy="' + y(lp.v).toFixed(1) + '" r="' + (3.2 * K).toFixed(1) + '"/>' + endLab(W - MR, y(lp.v), fmt(lp.v, res ? 1 : S.mainDec), 'cp-end-main');
    } else svg += '<text class="cp-na" x="' + (W / 2) + '" y="' + (top + PH / 2) + '" text-anchor="middle">no data</text>';
    // Inflow / outflow (reservoirs) or gage height (gauges); release-change ticks on the outflow; latest values at the ends.
    if (hasMid && !S.loading) {
      var mv = res ? [].concat(S.flowsIn ? S.flowsIn.v : [], S.flowsOut ? S.flowsOut.v : [], S.flowsTf ? S.flowsTf.v : []) : S.sub.v;
      var mr = res ? flowRange(mv) : null, mlo = res ? mr.lo : Math.min.apply(null, mv), mhi = res ? mr.hi : Math.max.apply(null, mv);
      if (!res) { if (mhi - mlo < 0.2) mhi = mlo + 0.2; mhi += (mhi - mlo) * 0.1; }
      // clamped to the panel: the trend band (not part of the range) and any stray value stay inside it
      var my = function (v) { return my0 + Math.max(0, Math.min(1, 1 - (v - mlo) / (mhi - mlo))) * D.FH; };
      D.my = my;
      svg += '<line class="cp-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (my0 + FH) + '" y2="' + (my0 + FH) + '"/>';
      if (res) {
        (S.steps || []).forEach(function (sp) {
          if (sp.t < a) return;
          var xx = x(sp.t).toFixed(1), upw = sp.v1 > sp.v0;
          svg += '<path class="cp-step' + (upw ? ' up' : ' dn') + '" d="M' + xx + ' ' + my0 + 'v' + FH + '"><title>Release ' + fmt(sp.v0) + ' → ' + fmt(sp.v1) + ' cfs, ' + fHM.format(new Date(sp.t)) + '</title></path>' +
            '<text class="cp-stepg' + (upw ? ' up' : ' dn') + '" x="' + xx + '" y="' + (my0 + 7 * K) + '" text-anchor="middle">' + (upw ? '▲' : '▼') + '</text>';
        });
        var li = last(S.flowsIn), lo2 = last(S.flowsOut), yi = li ? my(li.v) : null, yo = lo2 ? my(lo2.v) : null;
        if (yi != null && yo != null && Math.abs(yi - yo) < 11 * K) { var mid2 = (yi + yo) / 2, up2 = yi <= yo, hs = 5.5 * K; yi = mid2 + (up2 ? -hs : hs); yo = mid2 + (up2 ? hs : -hs); }
        if (S.flowsIn) svg += '<path class="cp-in" d="' + pathOf(S.flowsIn, x, my) + '"/>' + endLab(W - MR, yi, fmt(li.v), 'cp-end-in');
        // NWRFC inflow forecast: a faint dashed continuation of the inflow line, a tiny "NWRFC" at its end (the join holds
        // the end labels); the issue time
        // and the mean in its hover title
        if (S.flowsFc) {
          var f7 = S.flowsFc.v.slice(1), m7 = f7.reduce(function (s0, q) { return s0 + q; }, 0) / Math.max(1, f7.length), nf = S.flowsFc.t.length - 1, fj = x(S.flowsFc.t[nf]), fy = my(S.flowsFc.v[nf]);
          svg += '<g class="cp-fcg"><title>NWRFC inflow forecast, issued ' + fHM.format(new Date(S.flowsFc.issued)) + ' · mean ' + fmt(m7) + ' cfs</title><path class="cp-fcin" d="' + pathOf(S.flowsFc, x, my) + '"/>' +
            '<text class="cp-fcl" x="' + (fj - 2 * K).toFixed(1) + '" y="' + Math.max(my0 + 8 * K, fy - 5 * K).toFixed(1) + '" text-anchor="end">NWRFC</text>' + clipMarks(S.flowsFc, mlo, mhi, x, my0, D.FH, 'cp-clip-fc') + '</g>';
        }
        // the trend inflow (js/trendfc.js, via the trend card): short dashes and its band, to the dam's tested horizon
        if (S.flowsTf && S.flowsTf.t.length > 1) {
          var T = S.flowsTf, tb = '', tr = '', tn = T.t.length - 1;
          for (var ti = 0; ti <= tn; ti++) tb += (ti ? 'L' : 'M') + x(T.t[ti]).toFixed(1) + ' ' + my(T.hi[ti]).toFixed(1);
          for (ti = tn; ti >= 0; ti--) tr += 'L' + x(T.t[ti]).toFixed(1) + ' ' + my(T.lo[ti]).toFixed(1);
          svg += '<g class="cp-tf"><title>Trend inflow (recent rise + rain fallen), to +' + T.horizon + ' h; rain + slope model, tested 2023–26</title><path class="tf-band" d="' + tb + tr + 'Z"/><path class="tf-line" d="' + pathOf(T, x, my) + '"/>' +
            '<text class="tf-tag" x="' + (x(T.t[tn]) + 3 * K).toFixed(1) + '" y="' + (my(T.v[tn]) + 3 * K).toFixed(1) + '">trend</text></g>';
        }
        if (S.flowsOut) svg += '<path class="cp-out" d="' + pathOf(S.flowsOut, x, my) + '"/>' + endLab(W - MR, yo, fmt(lo2.v), 'cp-end-out');
      } else { var ls = last(S.sub); svg += '<path class="cp-sub" d="' + pathOf(S.sub, x, my) + '"/>' + endLab(W - MR, my(ls.v), fmt(ls.v, 2), 'cp-end-sub'); }
      svg += axLab(my0, fmt(mhi, res ? 0 : 1), res ? 'cfs' : 'ft');
    }
    // Rain (hourly, past solid, forecast faded), on one in/h scale for all panels.
    if (hasRain && !S.loading) {
      var rmax = g.rmax, bw = Math.max(1, (W - ML - MR) * HOUR / (b - a) - 0.4);
      D.rmax = rmax; D.bw = bw;
      // Yesterday's rain forecast for the same hours: faint bars behind (js/fcstghost.js).
      if (S.rainGhost) S.rainGhost.t.forEach(function (t, i) { if (!(S.rainGhost.v[i] > 0)) return; var h = Math.min(RH, S.rainGhost.v[i] / rmax * RH); svg += '<rect class="cp-rain-gh" x="' + (x(t) - bw).toFixed(1) + '" y="' + (ry0 + RH - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; });
      S.rain.t.forEach(function (t, i) { if (!(S.rain.v[i] > 0)) return; var h = Math.min(RH, S.rain.v[i] / rmax * RH); svg += '<rect class="cp-rain' + (t > now ? ' fc' : '') + '" x="' + (x(t) - bw).toFixed(1) + '" y="' + (ry0 + RH - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; });
      svg += '<line class="cp-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (ry0 + RH) + '" y2="' + (ry0 + RH) + '"/>' + axLab(ry0, fmt(rmax, 2), 'in/h');
    }
    if (now < b) svg += '<line class="cp-now" x1="' + x(now).toFixed(1) + '" x2="' + x(now).toFixed(1) + '" y1="' + top + '" y2="' + bottom + '"/>';
    svg += '<line class="cp-cross" x1="0" x2="0" y1="' + top + '" y2="' + bottom + '" style="display:none"/><g class="cp-dots"></g>' +
      '<g class="cp-ct" style="display:none"><rect class="cp-ct-bg" y="' + (Ht - 3 - 10.5 * K).toFixed(1) + '" height="' + (14 * K).toFixed(1) + '" rx="2"/><text class="cp-ct-txt" y="' + (Ht - 3).toFixed(1) + '" text-anchor="middle"></text></g></svg>';
    el.innerHTML = svg;
    st.drawn[key] = D;
    crossOne(key, st.t);
  }

  // ---- Header: name (status colour), age, and one fixed row of values ----------------------------------------
  // Cells by priority: 1 always; 2 / 3 / 4 drop out on narrower panels (CSS container queries on the panel width, set from
  // the widest values each cell holds), so the row never wraps and nothing moves as values change.
  var CELLS = {
    res: [['pool', 'Pool', 1], ['tgt', 'vs tgt', 1], ['rate', 'ft/hr', 1], ['net', 'Net', 2], ['out', 'Out', 2], ['in', 'In', 3], ['fc', '+24 h', 3], ['rain', 'Rain 24 h', 4]],
    riv: [['flow', 'Flow', 1], ['d24', 'Δ 24 h', 1], ['stage', 'Stage', 2], ['act', 'vs action', 3]]
  };
  var TIPS = { pool: 'Pool elevation, ft', tgt: 'Pool minus the governing target (injunction / IRRM target or rule curve), ft', rate: 'Pool rate of change, last 6 h, ft/hr',
    net: 'Inflow − outflow, cfs (+ filling)', out: 'Outflow, cfs', 'in': 'Inflow, cfs', fc: 'Pool forecast 24 h ahead, ft', rain: 'Basin rain, past 24 h → next 24 h, in',
    flow: 'Flow, cfs', d24: 'Flow change over 24 h, cfs', stage: 'Gage height, ft', act: 'Flow minus the NWS action flow, cfs' };
  function cellsHTML(k) {
    return CELLS[SITES[k].kind].map(function (c) { return '<span class="cv cv-' + c[0] + ' ' + (SITES[k].kind === 'res' ? 'r' : 'g') + c[2] + '" title="' + esc(TIPS[c[0]]) + '"><i>' + c[1] + '</i><b data-cv="' + c[0] + '">—</b></span>'; }).join('');
  }
  function ageText(ms) { var m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? m + ' min' : m < 48 * 60 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d'; }
  // The "vs tgt" colour, as the board: red when the pool crossed the target in the last 24 h, amber when it is more than
  // `above` ft over or `below` ft under it. -> { cls, tip }
  function tgtLevel(dev, crossed, above, below) {
    if (crossed) return { cls: 'crit', tip: 'Crossed the target in the last 24 h' };
    if (dev != null && dev > above) return { cls: 'warn', tip: 'More than ' + above + ' ft above the target' };
    if (dev != null && dev < -below) return { cls: 'warn', tip: 'More than ' + below + ' ft below the target' };
    return { cls: '', tip: '' };
  }
  // -> { [cell]: { text, cls, tip } } at time t (null: the latest).
  function headerValues(k, t) {
    var S = st.ser[k], site = SITES[k], now = Date.now(), o = {};
    if (!S || S.loading) return o;
    var at = function (s) { return s ? (t == null ? (last(s) || {}).v : valAt(s, t, st.range === '30d' ? 12 * HOUR : 3 * HOUR)) : null; };
    if (site.kind === 'res') {
      var fut = t != null && t > now, pv = fut ? (S.fc ? interpAt(S.fc, t) : null) : at(S.main), tv = S.gov ? interpAt(S.gov, t == null ? now : t) : null;
      if (tv == null && S.gov) tv = S.gov.now;
      var dev = pv != null && tv != null ? pv - tv : null, SET = H.SETTINGS || {}, above = SET.ruleAboveFt != null ? SET.ruleAboveFt : 2, below = SET.ruleBelowFt != null ? SET.ruleBelowFt : 10;
      // Crossed the target in the last 24 h: red; off it by the board's thresholds (above / below differ): amber.
      var crossed = false;
      if (S.main && S.gov && t == null) { var p0 = valAt(S.main, now - DAY, 3 * HOUR), t0 = interpAt(S.gov, now - DAY); if (p0 != null && t0 != null && dev != null && (p0 - t0) * dev < 0) crossed = true; }
      o.pool = { text: fmt(pv, 2) };
      // USACE series behind (js/feedhealth.js, set by the Overview's feed check): the stale colour and "feed down since …"
      var FH = H.feedHealth, fmtT = function (x) { return fFH.format(x); }, fhIt = function (key) { return t == null && FH && FH.rows ? FH.find(FH.rows, site.e.code, key) : null; };
      if (fhIt('elev')) o.pool = { text: o.pool.text, cls: 'fh-mk', tip: FH.tip(fhIt('elev'), fmtT) };
      var off = tgtLevel(dev, crossed, above, below);
      o.tgt = { text: signed(dev, 1), cls: off.cls, tip: off.tip };
      var rate = t == null && S.rate ? S.rate.v : null, hot = rate != null && Math.abs(rate) >= 0.02 && S.typ != null && Math.abs(rate) > Math.max(2 * S.typ, 0.02);
      o.rate = { text: t == null ? signed(rate, 2) : '', cls: hot ? 'warn' : '' };
      var vi = fut ? null : at(S.flowsIn), vo = fut ? null : at(S.flowsOut);
      o['in'] = { text: fmt(vi) }; o.out = { text: fmt(vo) };
      if (fhIt('inflow')) o['in'] = { text: o['in'].text, cls: 'fh-mk', tip: FH.tip(fhIt('inflow'), fmtT) };
      if (fhIt('out')) o.out = { text: o.out.text, cls: 'fh-mk', tip: FH.tip(fhIt('out'), fmtT) }; o.net = { text: vi != null && vo != null ? signed(vi - vo, 0) : '—', cls: vi != null && vo != null ? (vi - vo > 0 ? 'up' : vi - vo < 0 ? 'dn' : '') : '' };
      var f24 = S.fc && S.fc.t.length > 24 ? S.fc.v[24] : null;
      o.fc = { text: fmt(f24, 1) };
      var rtag = t == null && H.fcstGhost ? H.fcstGhost.rainTag(S.rainD, 'short') : '';
      o.rain = { text: t == null ? fmt(sumOver(S.rain, now - DAY, now), 2) + '→' + fmt(sumOver(S.rain, now, now + DAY), 2) + (rtag ? ' (' + rtag + ')' : '') : fmt(valAt(S.rain, t, HOUR), 2) + '/h', cls: rtag ? 'vt' : '' };
    } else {
      var fv = at(S.main), f0 = S.main ? valAt(S.main, (t == null ? now : t) - DAY, 3 * HOUR) : null;
      o.flow = { text: fmt(fv, S.mainDec) }; o.d24 = { text: fv != null && f0 != null ? signed(fv - f0, S.mainDec) : '—' };
      o.stage = { text: S.sub ? fmt(at(S.sub), 2) : '—' };
      o.act = { text: S.refVal != null && fv != null ? signed(fv - S.refVal, 0) : '—', cls: S.refVal != null && fv != null && fv > S.refVal ? 'crit' : '' };
    }
    return o;
  }
  // Name tooltip: the status in a few words (the name colour is the map light).
  function nameTip(level, S, ageMs) {
    var ago = ageMs != null ? ': last reading ' + ageText(ageMs) + ' ago' : '';
    if (level === 'pending' || !level) return 'Loading';
    if (level === 'low') return 'No data' + ago;
    if (level === 'stale') return 'Stale data' + ago;
    var lp = S && last(S.main), g = S && S.gov;
    if (!lp || !g || g.now == null) return level === 'watch' ? 'Off rule curve' : 'OK';
    var dev = lp.v - g.now, what = g.kind === 'rule' ? 'rule curve' : 'target', d = fmt(Math.abs(dev), 1) + ' ft ' + (dev >= 0 ? 'above' : 'below');
    return level === 'watch' ? 'Off ' + what + ': ' + d : 'OK: ' + d + ' ' + what;
  }
  function setHeader(k, t) {
    var p = st.el.querySelector('[data-cp-panel="' + k + '"]');
    if (!p) return;
    var v = headerValues(k, t);
    p.querySelectorAll('[data-cv]').forEach(function (b) {
      var c = v[b.getAttribute('data-cv')] || { text: '—' };
      if (b.textContent !== c.text) b.textContent = c.text;
      b.className = c.cls || '';
      if (c.tip) b.title = c.tip; else b.removeAttribute('title');   // why the value is coloured
    });
    p.classList.toggle('at-cursor', t != null);
    if (t == null) {
      var S = st.ser[k], lp = S && last(S.main), age = p.querySelector('[data-cp-age]'), nm = p.querySelector('[data-cp-name]');
      var stt = H.trend && H.trend.status ? H.trend.status(SITES[k].e.id) : null, stale = lp && H.freshness ? H.freshness(lp.t) : null;
      if (age) { age.textContent = lp ? ageText(Date.now() - lp.t) : 'no data'; age.className = 'cp-age' + (!lp ? ' none' : stale === 'stale' || stale === 'very-stale' ? ' stale' : ''); }
      if (nm) { nm.className = 'cp-name s-' + (stt ? stt.level : 'pending'); nm.title = nameTip(stt && stt.level, S, lp ? Date.now() - lp.t : null); }
      var cr = p.querySelector('[data-cp-crest]');
      if (cr) { var ct = crestText(SITES[k]); cr.hidden = !ct; if (cr.textContent !== ct) cr.textContent = ct; }
    }
  }

  // ---- Update in place: recompute the series, shared scales, visible panels and headers (no re-layout) ----------
  // ---- River forecasts: one compact table of the gauges with a fresh NWS forecast (issued in the last 24 h), sorted
  // closest to action first, each with a small 7-day stage forecast line against action (amber) and minor flood (red);
  // collapsed to one line ("3 rising · none to action ▸") until opened. Hidden when no gauge has a fresh forecast. ----
  var RF_FRESH = 24 * HOUR, RF_KEY = 'wvhd:compare-rf-open';
  function rfTrend(f, now) {
    var v0 = null, hi = -Infinity, lo = Infinity;
    for (var i = 0; i < f.t.length; i++) {
      if (f.t[i] < now - 3 * HOUR || f.t[i] > now + 7 * DAY || f.stage[i] == null) continue;
      if (v0 == null) v0 = f.stage[i];
      hi = Math.max(hi, f.stage[i]); lo = Math.min(lo, f.stage[i]);
    }
    if (v0 == null) return 'steady';
    return hi - v0 >= 0.5 ? 'rising' : v0 - lo >= 0.5 ? 'falling' : 'steady';
  }
  function rfRows(now) {
    var L = live(), rows = [];
    H.stations.forEach(function (s) {
      var g = L.nwps && L.nwps[s.id] && L.nwps[s.id].gauge, f = g && g.forecast;
      if (!f || !(f.issued > now - RF_FRESH) || !H.nwps || !H.nwps.forecastPeak) return;
      var pk = H.nwps.forecastPeak(g, now, 7); if (!pk) return;
      var d = L.snap && L.snap.stations ? L.snap.stations[s.id] : null, lf = d && last(d.flow), th = g.thresholds || {};
      var act = th.action && th.action.stage != null ? th.action.stage : null, minor = th.minor && th.minor.stage != null ? th.minor.stage : null;
      var ser = { t: [], v: [] };
      for (var i = 0; i < f.t.length; i++) if (f.t[i] >= now - 3 * HOUR && f.t[i] <= now + 7 * DAY && f.stage[i] != null) { ser.t.push(f.t[i]); ser.v.push(f.stage[i]); }
      rows.push({ key: s.short, name: s.name, reg: /Santiam/.test(s.river || '') ? 'san' : 'wil', now: lf ? lf.v : null, crest: pk.flow, t: pk.t, stage: pk.stage, action: act, minor: minor, ser: ser, trend: rfTrend(f, now),
        pct: act ? pk.stage / act : 0, level: minor != null && pk.stage >= minor ? 'flood' : act != null && pk.stage >= act ? 'act' : '' });
    });
    return rows.sort(function (x, y) { return y.pct - x.pct; });
  }
  // The 7-day stage forecast as a small line: gray below action, amber from action, red from minor flood; dashed action /
  // flood lines labeled at the right; day ticks.
  function rfSpark(r, now) {
    var W = 236, Hh = 30, ML = 2, MR = 48, top = 3, bot = Hh - 10, t0 = now, t1 = now + 7 * DAY;
    // scaled to this forecast's own range; a threshold line only when it is inside it or within ~20 % above its top,
    // else just an edge label ("act 12 ↑" = above the chart). Each level is faint gray until the peak reaches 80 % of it.
    var sMin = Math.min.apply(null, r.ser.v), sMax = Math.max.apply(null, r.ser.v), lo = sMin, hi = sMax;
    var ths = [[r.action, 'act', r.action != null && r.stage >= 0.8 * r.action ? 'act' : 'dim'], [r.minor, 'fld', r.minor != null && r.stage >= 0.8 * r.minor ? 'flood' : 'dim']].filter(function (q) { return q[0] != null; });
    ths.forEach(function (q) { q.push(q[0] >= sMin && q[0] <= sMax * 1.2); if (q[3]) hi = Math.max(hi, q[0]); });
    if (hi - lo < 0.5) { var c0 = (hi + lo) / 2; lo = c0 - 0.25; hi = c0 + 0.25; }
    var pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
    var x = function (t) { return ML + (Math.max(t0, Math.min(t1, t)) - t0) / (t1 - t0) * (W - ML - MR); }, y = function (v) { return top + (1 - (v - lo) / (hi - lo)) * (bot - top); };
    var f1 = function (v) { return v.toFixed(1); }, s = '<svg class="cp-rf-sp" viewBox="0 0 ' + W + ' ' + Hh + '" width="' + W + '" height="' + Hh + '" aria-hidden="true">';
    var dayF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }), fP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
    for (var t = Math.ceil(t0 / HOUR) * HOUR; t < t1; t += HOUR) if (+fP.format(t) === 0) s += '<line class="cp-rf-tk" x1="' + f1(x(t)) + '" x2="' + f1(x(t)) + '" y1="' + top + '" y2="' + bot + '"/><text class="cp-rf-dl" x="' + f1(x(t) + 2) + '" y="' + (Hh - 1) + '">' + dayF.format(t).charAt(0) + dayF.format(t).slice(1, 2) + '</text>';
    var lastY = -99, edge = 0;
    ths.forEach(function (q) {
      var lab = q[1] + ' ' + fmt(q[0], q[0] % 1 ? 1 : 0), ly;
      if (q[3]) { ly = y(q[0]); s += '<line class="cp-rf-th cp-rf-' + q[2] + '" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + f1(ly) + '" y2="' + f1(ly) + '"/>'; ly += 3; }
      else { lab += q[0] > sMax ? ' ↑' : ' ↓'; ly = q[0] > sMax ? top + 6 + 8 * edge++ : bot - 8 * edge++; }
      if (Math.abs(ly - lastY) < 8) ly = lastY - 8;
      s += '<text class="cp-rf-tl cp-rf-' + q[2] + '" x="' + (W - MR + 3) + '" y="' + f1(ly) + '">' + lab + '</text>'; lastY = ly;
    });
    // the line, split where it crosses a threshold, each piece classed by the band it is in
    var cls = function (v) { return r.minor != null && v >= r.minor ? 'flood' : r.action != null && v >= r.action ? 'act' : ''; }, seg = {}, add = function (c, d) { seg[c] = (seg[c] || '') + d; };
    for (var i = 1; i < r.ser.t.length; i++) {
      var ta = r.ser.t[i - 1], tb = r.ser.t[i], va = r.ser.v[i - 1], vb = r.ser.v[i], cuts = [[0, va]];
      [r.action, r.minor].forEach(function (th) { if (th != null && (va - th) * (vb - th) < 0) { var k = (th - va) / (vb - va); cuts.push([k, th]); } });
      cuts.push([1, vb]); cuts.sort(function (p, q) { return p[0] - q[0]; });
      for (var j = 1; j < cuts.length; j++) {
        var pa = cuts[j - 1], pb = cuts[j], mid = (pa[1] + pb[1]) / 2;
        add(cls(mid), 'M' + f1(x(ta + (tb - ta) * pa[0])) + ' ' + f1(y(pa[1])) + 'L' + f1(x(ta + (tb - ta) * pb[0])) + ' ' + f1(y(pb[1])));
      }
    }
    Object.keys(seg).forEach(function (c) { s += '<path class="cp-rf-ln' + (c ? ' cp-rf-' + (c === 'act' ? 'act' : 'flood') : '') + '" d="' + seg[c] + '"/>'; });
    return s + '</svg>';
  }
  function rfBlock(rows, open, now, title, reg) {
    if (!rows.length) return '';
    var rising = rows.filter(function (r) { return r.trend === 'rising'; }).length, nAct = rows.filter(function (r) { return r.level; }).length, nFl = rows.filter(function (r) { return r.level === 'flood'; }).length;
    var sum = (rising ? rising + ' rising' : 'none rising') + ' · ' + (nFl ? '<b class="rf-flood">' + nFl + ' to flood</b>' : nAct ? '<b class="rf-act">' + nAct + ' to action</b>' : 'none to action');
    var h = '<button type="button" class="cp-rf-head" data-cp-rf-toggle="' + reg + '" aria-expanded="' + !!open + '"><b>' + title + '</b> <span>' + sum + '</span> <i aria-hidden="true">' + (open ? '▾' : '▸') + '</i></button>';
    if (!open) return h;
    var tr = { rising: '↑', falling: '↓', steady: '→' };
    return h + '<div class="cp-rf-tab"><div class="cp-rf-hr"><span>Gauge</span><span>Now</span><span>Forecast peak (next 7 d)</span><span>When</span><span>Forecast vs flood levels</span></div>' + rows.map(function (r) {
      var dl = r.now != null && r.crest != null ? Math.round(r.crest - r.now) : null;
      return '<button type="button" class="cp-rf-row" data-cp-rf-row="' + esc(r.key) + '" title="' + esc(r.name + ': show its card') + '">' +
        '<span class="cp-rf-g">' + esc(r.key.charAt(0) + r.key.slice(1).toLowerCase()) + '</span><span>' + (r.now != null ? fmt(r.now) + ' cfs' : '—') + '</span>' +
        '<span class="' + (r.level ? 'rf-' + r.level : '') + '">' + (r.crest != null ? fmt(r.crest) + ' cfs' : fmt(r.stage, 1) + ' ft') + (dl != null ? ' <i class="cp-rf-dv">(' + (dl >= 0 ? '+' : '−') + fmt(Math.abs(dl)) + ')</i>' : '') + ' <i class="cp-rf-tr" title="' + r.trend + '">' + tr[r.trend] + '<span> ' + r.trend + '</span></i></span>' +
        '<span>' + esc(fCr.format(new Date(r.t))) + '</span>' + rfSpark(r, now) + '</button>';
    }).join('') + '</div>';
  }
  // The two regions, each its own block (dropped when it has no fresh forecast): Willamette, then Santiam.
  var RF_REG = [['wil', 'Willamette'], ['san', 'Santiam']];
  function rfHTML(rows, openOf, now) {
    var body = RF_REG.map(function (g) {
      var rr = rows.filter(function (r) { return r.reg === g[0]; });
      return rr.length ? '<div class="cp-rf-blk" data-cp-rf-reg="' + g[0] + '">' + rfBlock(rr, openOf(g[0], rr), now, g[1], g[0]) + '</div>' : '';
    }).join('');
    return body ? '<h3 class="cp-rf-t">River forecasts</h3>' + body : '';
  }
  // Open / closed as last set here (this browser); by default open only when a gauge's forecast reaches action.
  function rfOpen(reg, rows) { var v = null; try { v = root.localStorage.getItem(RF_KEY + ':' + reg); } catch (e) { v = null; } return v === '1' ? true : v === '0' ? false : rows.some(function (r) { return r.level; }); }
  function rfPaint() {
    var el = st.el && st.el.querySelector('[data-cp-rf]'); if (!el) return;
    var now = Date.now(), html = rfHTML(rfRows(now), rfOpen, now);
    el.hidden = !html;
    if (el.__h !== html) { el.innerHTML = html; el.__h = html; }
  }
  // The newest forecast time among the shown sites: a river's NWS forecast (every range), a dam's pool forecast (not on
  // 30 d), capped at 16 d. One right edge for every card on the page (st.win); each line still
  // stops where its data ends. -> ms | null
  var FC_FAR = 16 * DAY;
  function fcEnd(now) {
    var L = live(), end = null;
    st.sites.forEach(function (k) {
      var site = SITES[k], t = null;
      if (site.kind === 'riv') { var g = L.nwps && L.nwps[site.e.id] && L.nwps[site.e.id].gauge, f = g && g.forecast; t = f && f.t && f.t.length ? f.t[f.t.length - 1] : null; }
      // a dam: its pool forecast. The NWRFC inflow forecast (~9 days) does not set the edge: it would squeeze the past
      // into a quarter of every card; its line stops at the common edge.
      else if (st.range !== '30d' && H.trend && H.trend.poolForecast) { var pf = H.trend.poolForecast(site.e.id, now + FC_FAR); t = pf && pf.t && pf.t.length ? pf.t[pf.t.length - 1] : null; }
      if (t != null && t > now && (end == null || t > end)) end = Math.min(t, now + FC_FAR);
    });
    return end;
  }
  function compute() {
    var now = Date.now(), fe = fcEnd(now);
    // past: the chosen range; ahead: the range's usual look-ahead, or to the end of the forecasts when they go further
    st.win = [now - rangeH() * HOUR, Math.max(st.range === '30d' ? now + 2 * HOUR : now + DAY, fe || 0)];
    st.ser = {};
    st.sites.forEach(function (k) { st.ser[k] = seriesFor(SITES[k], st.win[0], st.win[1], now); });
    st.g = globalScales(st.sites);
    rfPaint();
  }
  function update() {
    if (!st.el || st.el.hidden || !st.sites) return;
    compute();
    st.sites.forEach(function (k) {
      var el = st.el.querySelector('[data-cp-plot="' + k + '"]');
      if (el && (!st.io || el.getAttribute('data-vis') === '1')) draw(k); else st.drawn[k] = null;
      setHeader(k, st.t);
    });
  }

  // ---- Page -----------------------------------------------------------------------------------------------
  // The dock calculator for a dam's card (js/assistant.js openCalc), where the calculator offers the site.
  function calcBtn(s) {
    var A = H.assistant;
    if (s.kind !== 'res' || !A || !A.openCalc || !A.calcSites || A.calcSites().indexOf(s.e.code) < 0) return '';
    return '<button type="button" class="cp-calc" data-cp-calc="' + esc(s.e.code) + '" aria-label="Gate calculator for ' + esc(s.e.name) + '" title="Gate calculator">' + (A.CALC_ICON || '') + '</button>';
  }
  function render() {
    if (!st.el) return;
    // What-if needs the routing tables; without them it is not offered.
    if (H.routing && !st.wiNo && !st.wiLoad) st.wiLoad = H.routing.load().then(null, function () { st.wiNo = true; st.wi = null; st.wiR = null; render(); });
    st.drawn = {};
    var chip = function (k, label, title) { var on = st.sites.indexOf(k) >= 0; return '<button type="button" class="chip small" data-cp-site="' + k + '" aria-pressed="' + on + '" title="' + esc(title) + '">' + esc(label) + '</button>'; };
    var seg = function (attr, val, label, on, title) { return '<button type="button" ' + attr + '="' + val + '" aria-pressed="' + on + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + label + '</button>'; };
    var n = st.sites.length;
    // aligned grid: a fixed label column, chips from one x, uniform chip widths (dams / rivers / ALL)
    var row = function (r) {
      if (!r.sites.length) return '';
      return '<span class="cp-glab">' + r.lab + '<i>' + r.sub + '</i></span><span class="cp-chips' + (r.dam ? ' cp-dams' : ' cp-rivs') + '" role="group" aria-label="' + r.lab + ' ' + r.sub + '">' +
        r.sites.map(function (k) { var e = SITES[k].e; return SITES[k].kind === 'res' ? chip(k, k, e.name) : chip(k, k.charAt(0) + k.slice(1).toLowerCase(), e.name); }).join('') +
        '<button type="button" class="chip small cp-all" data-cp-all="' + r.all + '" title="All ' + r.lab + ' ' + r.sub + '">All</button></span>';
    };
    var h = '<div class="cp-top"><div class="cp-top-l"><div class="cp-bar cp-cgrid">' + CHIP_ROWS.map(row).join('') +
      '<span class="cp-glab">All</span><span class="cp-chips"><button type="button" class="chip small cp-all cp-all2" data-cp-all="dams" title="All ' + DAMS.length + ' dams">All dams</button>' +
      '<button type="button" class="chip small cp-all cp-all2" data-cp-all="gauges" title="All river gauges">All gauges</button></span>' +
      '<span class="cp-glab">Range</span><span class="cp-chips"><span class="seg" role="group" aria-label="Range">' + RANGES.map(function (r) { return seg('data-cp-range', r[0], r[1], r[0] === st.range); }).join('') + '</span></span>' +
      '</div>' +
      '<p class="cp-legend"><span><i class="lg-pool"></i>Pool</span><span><i class="lg-fc"></i>Forecast</span><span><i class="lg-rule"></i>Target / rule</span><span><i class="lg-in"></i>Inflow</span><span><i class="lg-out"></i>Outflow</span><span class="lg-step">▲▼ release change</span><span><i class="lg-rain"></i>Rain</span>' + (H.fcstGhost ? '<span><i class="lg-rain-gh"></i>yesterday’s rain forecast</span>' : '') + '<span><i class="lg-riv"></i>River flow</span>' +
      '<span class="cp-lights" title="Name colour = the map light">Name: <span><i class="light normal"></i>OK</span><span><i class="light watch"></i>Off rule curve</span><span><i class="light stale"></i>Stale data</span><span><i class="light low"></i>No data</span></span>' +
      '<span class="cp-time mono" data-cp-time></span>' +
      '<button type="button" class="cp-kiosk-btn" data-cp-kiosk aria-pressed="' + st.kiosk + '" title="' + (st.kiosk ? 'Show the controls (Esc)' : 'Full screen, charts only (F11 also works)') + '">⛶</button></p></div>' +
      '<div class="cp-top-r"><div class="cp-rf" data-cp-rf hidden></div></div></div>' +
      '<div class="cp-grid cols-' + columns(n) + '" data-cp-grid></div>';
    st.el.querySelector('.view-body').innerHTML = h;
    setBodyMode();
    compute();
    layout();
  }
  // Panels into the grid: fitted to the window (always) when the sites fit at the minimum height,
  // else the scrolling grid (2 columns, 3 from 9 sites).
  function gridHTML(flow) {
    return sections(st.sites).map(function (sec) {
      return (flow ? '' : '<h2 class="cp-sec">' + sec.label + '</h2>') + sec.sites.map(function (k, i) { return panelHTML(k, flow && i === 0 ? sec.label : ''); }).join('');
    }).join('');
  }
  function measureLayout(trim) {
    var grid = st.el.querySelector('[data-cp-grid]');
    if (!st.fit || !grid) return null;
    var top = grid.getBoundingClientRect().top + (root.pageYOffset || 0), ah = (root.innerHeight || 800) - top - 12 - (trim || 0);
    return fitLayout(sections(st.sites).map(function (g) { return g.sites.length; }), grid.clientWidth, ah);
  }
  function layout() {
    var grid = st.el.querySelector('[data-cp-grid]');
    if (!grid) return;
    st.drawn = {};
    var lay = measureLayout(0);
    applyLayout(grid, lay);
    if (lay) {
      var de = document.documentElement, over = de.scrollHeight - (root.innerHeight || de.clientHeight);
      if (over > 0) { lay = measureLayout(over); applyLayout(grid, lay); }
    }
    observe();
    st.sites.forEach(function (k) { setHeader(k, null); if (!st.io || st.lay) draw(k); });
    if (st.lay) st.sites.forEach(function (k) { fitCells(k); });
  }
  function applyLayout(grid, lay) {
    var flow = !!(lay && lay.flow), n = st.sites.length;
    if (grid.getAttribute('data-flow') !== String(flow) || grid.children.length === 0) { grid.innerHTML = gridHTML(flow); grid.setAttribute('data-flow', String(flow)); }
    st.lay = lay;
    grid.className = 'cp-grid ' + (lay ? 'fitted' : 'cols-' + columns(n));
    grid.style.gridTemplateColumns = lay ? 'repeat(' + lay.cols + ', minmax(0, 1fr))' : '';
    document.body.classList.toggle('cp-fit', !!lay);
    grid.querySelectorAll('.cp-panel').forEach(function (p) {
      p.style.height = lay ? lay.ph + 'px' : '';
      p.style.setProperty('--k', lay ? sizeK(lay.pw, lay.ph).toFixed(2) : '1');
    });
  }
  // Larger text needs more room: drop the lowest-priority header cells until the row fits (fit mode only).
  function fitCells(k) {
    var p = st.el.querySelector('[data-cp-panel="' + k + '"]'), row = p && p.querySelector('.cp-vals');
    if (!row) return;
    var cells = [].slice.call(row.querySelectorAll('.cv'));
    cells.forEach(function (c) { c.classList.remove('cv-off'); });
    for (var i = cells.length - 1; i > 0 && row.scrollWidth > row.clientWidth + 1; i--) cells[i].classList.add('cv-off');
  }
  function panelHTML(k, tag) {
        var s = SITES[k], wiOk = s.kind === 'res' && H.whatIf && H.routing && !st.wiNo && (k in H.whatIf.OK), on = st.wi && st.wi.code === k;
        return '<article class="cp-panel" data-cp-panel="' + k + '"><header class="cp-head">' + (tag ? '<span class="cp-tag">' + tag + '</span>' : '') + '<h3 class="cp-name s-pending" data-cp-name><a href="#/overview" data-cp-open="' + esc(s.e.id) + '" title="Open in the trend recorder">' + esc(s.e.name) + '</a></h3><span class="cp-age" data-cp-age></span>' +
          (wiOk ? '<button type="button" class="wi-btn" data-cp-wi="' + k + '" aria-pressed="' + !!on + '" title="What if the release changes: its effect downstream">What if</button>' : '') + calcBtn(s) +
          (s.kind === 'riv' ? '<span class="wi-note mono" data-cp-winote="' + k + '"></span>' : '') + '</header>' + (on ? wiBarHTML(k) : '') +
          '<div class="cp-vals mono">' + cellsHTML(k) + '</div>' + (s.kind === 'riv' ? '<div class="cp-crest mono" data-cp-crest="' + k + '" hidden></div>' : '') +
          '<div class="cp-plot" data-cp-plot="' + k + '" tabindex="0" aria-label="' + esc(s.e.name) + ' chart; arrow keys move the time"></div></article>';
  }
  function observe() {
    if (st.io) st.io.disconnect();
    if (typeof IntersectionObserver === 'undefined') { st.io = null; return; }
    st.io = new IntersectionObserver(function (ents) {
      ents.forEach(function (en) { var k = en.target.getAttribute('data-cp-plot'); if (en.isIntersecting) { en.target.setAttribute('data-vis', '1'); if (!st.drawn[k]) draw(k); } else en.target.setAttribute('data-vis', '0'); });
    }, { rootMargin: '300px' });
    st.el.querySelectorAll('[data-cp-plot]').forEach(function (el) { st.io.observe(el); });
  }

  // t null: the panel rests at its own latest reading ("now"), with a dimmer line.
  function restT(k) { var S = st.ser[k], lp = S && !S.loading && last(S.main); return lp && lp.t >= st.win[0] ? lp.t : null; }
  function crossOne(k, t) {
    var el = st.el.querySelector('[data-cp-plot="' + k + '"]'), ln = el && el.querySelector('.cp-cross'), D = st.drawn[k], dg = el && el.querySelector('.cp-dots');
    var rest = t == null, tt = rest ? restT(k) : t;
    if (ln && D) {
      if (tt == null) ln.style.display = 'none';
      else { var xx = D.ML + (tt - st.win[0]) / (st.win[1] - st.win[0]) * (D.W - D.ML - D.MR); ln.setAttribute('x1', xx); ln.setAttribute('x2', xx); ln.style.display = ''; }
      ln.classList.toggle('rest', rest);
      el.classList.toggle('resting', rest && tt != null);   // at rest the dots carry the latest values: the edge values would repeat them
    }
    if (dg && D) { var h = tt == null ? '' : dotsSVG(k, tt, D); if (dg.__h !== h) { dg.innerHTML = h; dg.__h = h; } }
    var ct = el && el.querySelector('.cp-ct');
    if (ct && D) placeCt(ct, D, tt, rest);
  }
  // Time tag on the panel's time axis at the crosshair ("Thu 14:15"); dimmer at rest; kept inside the panel.
  var fDH = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function ctLabel(t) { var p = {}; fDH.formatToParts(new Date(t)).forEach(function (q) { p[q.type] = q.value; }); return p.weekday + ' ' + p.hour.replace(/^24/, '00') + ':' + p.minute; }
  function placeCt(ct, D, t, rest) {
    if (t == null) { ct.style.display = 'none'; return; }
    var lab = ctLabel(t), K0 = D.K || 1, w = lab.length * 6.4 * K0 + 10, x = D.ML + (t - st.win[0]) / (st.win[1] - st.win[0]) * (D.W - D.ML - D.MR);
    var cx = Math.max(w / 2 + 1, Math.min(D.W - w / 2 - 1, x)), tx = ct.querySelector('text'), bg = ct.querySelector('rect');
    if (tx.textContent !== lab) tx.textContent = lab;
    tx.setAttribute('x', cx.toFixed(1)); bg.setAttribute('x', (cx - w / 2).toFixed(1)); bg.setAttribute('width', w.toFixed(1));
    ct.classList.toggle('rest', !!rest);
    ct.style.display = '';
  }
  // Hover dots: at the cursor time, a dot on every line with its value beside it in the line's colour. Readings snap
  // to the nearest one (as the header values); the forecast and the target interpolate. Labels in a strip never overlap.
  function nearest(s, t, tol) {
    if (!s || !s.t.length || t < s.t[0] - tol || t > s.t[s.t.length - 1] + tol) return null;
    var lo = 0, hi = s.t.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
    var i = Math.abs(s.t[lo] - t) <= Math.abs(s.t[hi] - t) ? lo : hi;
    return Math.abs(s.t[i] - t) <= tol ? { t: s.t[i], v: s.v[i] } : null;
  }
  function hoverDots(k, t) {
    var S = st.ser[k], now = Date.now(), tol = st.range === '30d' ? 12 * HOUR : 3 * HOUR, out = [], add = function (grp, cls, p, txt) { if (p && p.v != null && isFinite(p.v)) out.push({ grp: grp, cls: cls, t: p.t, v: p.v, txt: txt(p.v) }); };
    if (!S || S.loading || !S.main) return out;
    var it = function (s) { var v = interpAt(s, t); return v == null ? null : { t: t, v: v }; };
    if (SITES[k].kind === 'res') {
      var pool = t > now && S.fc ? it(S.fc) : nearest(S.main, t, tol);
      add('main', t > now && S.fc ? 'fc' : 'main', pool, function (v) { return fmt(v, 1) + ' ft'; });
      add('main', 'rule', S.gov ? it(S.gov) : null, function (v) { return fmt(v, 1); });
      var pin = nearest(S.flowsIn, t, tol), pout = nearest(S.flowsOut, t, tol);
      add('mid', 'in', pin, function (v) { return fmt(v) + ' cfs in'; });
      add('mid', 'out', pout, function (v) { return fmt(v) + ' cfs out'; });
      if (S.rain) { var rp = null; S.rain.t.forEach(function (rt, i) { if (rt - HOUR < t && t <= rt) rp = { t: rt, v: S.rain.v[i] }; }); if (rp && rp.v > 0) add('rain', 'rain', rp, function (v) { return fmt(v, 2) + ' in/h'; }); }
    } else {
      add('main', 'riv', nearest(S.main, t, tol), function (v) { return fmt(v, S.mainDec) + ' ' + S.unit; });
      add('main', 'rule', S.refVal != null ? { t: t, v: S.refVal } : null, function (v) { return fmt(v, S.mainDec); });
      add('mid', 'sub', nearest(S.sub, t, tol), function (v) { return fmt(v, 2) + ' ft'; });
    }
    return out;
  }
  function dotsSVG(k, t, D) {
    var a = st.win[0], b = st.win[1], x = function (tt) { return D.ML + (tt - a) / (b - a) * (D.W - D.ML - D.MR); }, h = '', K0 = D.K || 1;
    var groups = { main: { y: D.y, lo: D.top + 8 * K0, hi: D.top + D.PH, ok: D.y }, mid: { y: D.my, lo: D.my0 + 8 * K0, hi: D.my0 + D.FH + 2, ok: D.my }, rain: { lo: D.ry0 + 8 * K0, hi: D.ry0 + D.RH, ok: D.rmax } };
    var ds = hoverDots(k, t).filter(function (d) { return groups[d.grp].ok && !(d.cls === 'rule' && !D.inRef); });
    ['main', 'mid', 'rain'].forEach(function (gk) {
      var G2 = groups[gk], items = ds.filter(function (d) { return d.grp === gk; });
      if (!items.length) return;
      items.forEach(function (d) {
        d.x = x(d.t);
        if (gk === 'rain') { var hh = Math.min(D.RH, d.v / D.rmax * D.RH); d.y = D.ry0 + D.RH - hh; h += '<rect class="cp-rain-hi" x="' + (d.x - D.bw).toFixed(1) + '" y="' + d.y.toFixed(1) + '" width="' + D.bw.toFixed(1) + '" height="' + Math.max(1, hh).toFixed(1) + '"/>'; }
        else d.y = Math.max(D.top - 2, Math.min(gk === 'main' ? D.top + D.PH : D.my0 + D.FH, G2.y(d.v)));
      });
      items.forEach(function (d) { d.ly = d.y + 3.5 * K0; });
      if (H.teacupCore) H.teacupCore.spreadLabels(items.map(function (d) { return { y: d.ly, d: d }; }), 11 * K0, G2.lo, G2.hi).forEach(function (it) { it.d.ly = it.ly; });
      var ly = items.map(function (d) { return d.ly; });
      items.forEach(function (d, i) {
        var w = d.txt.length * 6.1 * K0, left = d.x + 7 * K0 + w > D.W - D.MR;
        if (gk !== 'rain') h += '<circle class="cp-hd ' + d.cls + '" cx="' + d.x.toFixed(1) + '" cy="' + d.y.toFixed(1) + '" r="' + (3 * K0).toFixed(1) + '"/>';
        h += '<text class="cp-hl ' + d.cls + '" x="' + (left ? d.x - 7 * K0 : d.x + 7 * K0).toFixed(1) + '" y="' + ly[i].toFixed(1) + '"' + (left ? ' text-anchor="end"' : '') + '>' + esc(d.txt) + '</text>';
      });
    });
    return h;
  }
  function cross(t) {
    st.t = t;
    st.sites.forEach(function (k) { crossOne(k, t); setHeader(k, t); });
    var tt = st.el.querySelector('[data-cp-time]');
    if (tt) tt.textContent = t == null ? '' : fT.format(new Date(t));
  }
  function timeAt(el, clientX) {
    var D = st.drawn[el.getAttribute('data-cp-plot')], bb = el.getBoundingClientRect();
    if (!D) return null;
    var fx = clientX - bb.left;
    if (fx < D.ML || fx > D.W - D.MR) return null;
    return st.win[0] + (fx - D.ML) / (D.W - D.ML - D.MR) * (st.win[1] - st.win[0]);
  }
  // ---- What-if ----
  function hmT(t) { return fHM.format(new Date(t)).replace(/^24/, '00'); }
  function liveOut(code) { var p = SITES[code] && SITES[code].e, d = H.live && H.live.snap && p && H.live.snap.projects[p.id], o = d && (d.outNow || d.out); return o && o.t.length ? o.v[o.v.length - 1] : null; }
  function liveFlow(site) { var s = H.stations.filter(function (x) { return x.site === site; })[0], d = s && H.live && H.live.snap && H.live.snap.stations[s.id], f = d && d.flow; return f && f.t.length ? f.v[f.v.length - 1] : null; }
  function wiStarts() { var t0 = Math.ceil(Date.now() / HOUR) * HOUR, o = []; for (var i = 0; i < 24; i++) o.push(t0 + i * HOUR); return o; }
  function wiBarHTML(k) {
    var w = st.wi, r = st.wiR, nm = SITES[k].e.name, shown = {}, extra = [];
    st.sites.forEach(function (x) { if (SITES[x].kind === 'riv') shown[SITES[x].e.site] = true; });
    // Gauges off screen, short: "Albany +0.15 ft by 09:00" (cfs where no stage table).
    if (r) Object.keys(r.sites).forEach(function (s) {
      var x = r.sites[s]; if (shown[s] || !x.final) return;
      extra.push(x.name.replace(/^.* (at|near) /, '') + ' ' + (x.finalFt != null && Math.abs(x.finalFt) >= 0.005 ? (x.finalFt > 0 ? '+' : '−') + fmt(Math.abs(x.finalFt), 2) + ' ft' : (x.final > 0 ? '+' : '−') + fmt(Math.abs(x.final)) + ' cfs') + (x.by ? ' by ' + hmT(x.by) : ''));
    });
    var sum = !r ? '<span class="hint">routing…</span>' : r.dq === 0 ? '<span class="hint">no change</span>' :
      '<span class="hint">→ ' + fmt(r.q1) + ' cfs' + (r.rampH ? ', ramped over ' + r.rampH + ' h' : '') + (r.rough ? ' · rough' : '') + (extra.length ? ' · off screen: ' + esc(extra.join(', ')) : '') + '</span>';
    return '<div class="wi-bar" data-cp-wibar>What if ' + esc(nm) + ' releases <span class="wi-seg" role="group"><button type="button" data-cp-wi-mode="±" aria-pressed="' + (w.mode === '±') + '" title="Change by">±</button><button type="button" data-cp-wi-mode="=" aria-pressed="' + (w.mode === '=') + '" title="New release">=</button></span>' +
      '<input class="wi-v" data-cp-wi-v inputmode="decimal" value="' + esc(w.mode === '±' ? (w.v > 0 ? '+' : '') + w.v : w.v) + '" aria-label="cfs"> cfs from <select data-cp-wi-t aria-label="Start">' +
      wiStarts().map(function (t) { return '<option value="' + t + '"' + (t === w.start ? ' selected' : '') + '>' + hmT(t) + (t - Date.now() > 20 * HOUR ? ' tomorrow' : '') + '</option>'; }).join('') + '</select> ' + sum +
      (H.travelMap ? ' <a class="wi-tt" href="#/tools" data-cp-tt title="Hours to each gauge below the dams">travel times ↗</a>' : '') +
      '<button type="button" class="wi-x" data-cp-wi-x aria-label="Close what-if" title="Close">✕</button></div>';
  }
  // The dashed line for a river panel: its latest flow plus the routed change, from the change's start.
  function wiLineFor(site, S) {
    var lp = last(S.main), r = st.wiR;
    return lp && r ? H.whatIf.line(r, site.e.site, lp.v, S.unit === 'ft') : null;   // stage-only gauges: Δ stage
  }
  // Stage model of the gauge below the dam (USGS rating), for ft/hr ramp limits. -> Promise (model | null).
  function wiStage(code) {
    var R = H.ramps && H.ramps.RULES[H.whatIf.rampCode(code)], g = R && R.gage;
    if (!g || !H.ratings) return Promise.resolve(null);
    if (st.wiStg[g] !== undefined) return Promise.resolve(st.wiStg[g]);
    return H.ratings.load(H.ratings.usgsDef(g)).then(function (e) { st.wiStg[g] = e && e.data && e.data.xs ? H.ramps.stage({ xs: e.data.xs, ys: e.data.ys }) : null; return st.wiStg[g]; }, function () { st.wiStg[g] = null; return null; });
  }
  function wiRun() {
    var w = st.wi;
    if (!w) return;
    var q0 = liveOut(w.code), base = {};
    st.sites.forEach(function (x) { var e = SITES[x].e; if (SITES[x].kind === 'riv') { var f = liveFlow(e.site); if (f != null) base[e.site] = f; } });
    Promise.all([H.routing.load(), wiStage(w.code)]).then(function (r) {
      if (st.wi !== w) return;
      st.wiR = H.whatIf.plan(w.code, q0, w.mode, w.v, w.start, r[1], { base: base });
      wiPaint();
    }).then(null, function () { st.wiR = null; wiPaint(); });
  }
  // Bar text, the notes and the dashed lines, in place.
  function wiPaint() {
    var bar = st.el.querySelector('[data-cp-wibar]');
    if (bar && st.wi) { var tmp = document.createElement('div'); tmp.innerHTML = wiBarHTML(st.wi.code); bar.replaceWith(tmp.firstChild); }
    st.el.querySelectorAll('[data-cp-winote]').forEach(function (n) {
      var k = n.getAttribute('data-cp-winote'), s = st.wiR && st.wiR.sites[SITES[k].e.site];
      n.textContent = s && st.wiR.dq ? 'what-if ' + H.whatIf.note(s, hmT) + (st.wiR.rough ? ' · rough' : '') : '';
      n.title = n.textContent ? n.textContent + ' (' + st.wiR.code + ' ' + (st.wiR.dq > 0 ? '+' : '−') + fmt(Math.abs(st.wiR.dq)) + ' cfs from ' + hmT(st.wiR.start) + ')' : '';
    });
    st.drawn = {}; st.sites.forEach(function (k) { draw(k); });
  }
  function wiOpen(k) {
    st.wi = st.wi && st.wi.code === k ? null : { code: k, mode: '±', v: 500, start: wiStarts()[0] };
    st.wiR = null;
    var grid = st.el.querySelector('[data-cp-grid]'); if (grid) grid.innerHTML = '';
    layout();
    if (st.wi) wiRun(); else wiPaint();
  }

  function bind() {
    st.el.addEventListener('click', function (e) {
      var rtg = e.target.closest('[data-cp-rf-toggle]');
      if (rtg) { var rg = rtg.getAttribute('data-cp-rf-toggle'), ro = rfOpen(rg, rfRows(Date.now()).filter(function (r) { return r.reg === rg; })); try { root.localStorage.setItem(RF_KEY + ':' + rg, ro ? '0' : '1'); } catch (er) { /* not remembered */ } rfPaint(); return; }
      var rfr = e.target.closest('[data-cp-rf-row]');
      if (rfr) {   // a forecast row: that gauge's card (added when it is not shown), scrolled into view
        var rk = rfr.getAttribute('data-cp-rf-row');
        if (st.sites.indexOf(rk) < 0) { st.sites = ordered(st.sites.concat(rk)); saveSites(); render(); }
        var pn = st.el.querySelector('[data-cp-panel="' + rk + '"]'); if (pn && pn.scrollIntoView) pn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      var cb = e.target.closest('[data-cp-calc]');
      if (cb && H.assistant && H.assistant.openCalc) { e.preventDefault(); H.assistant.openCalc(cb.getAttribute('data-cp-calc')); return; }
      var s = e.target.closest('[data-cp-site]'), r = e.target.closest('[data-cp-range]'), o = e.target.closest('[data-cp-open]'), all = e.target.closest('[data-cp-all]');
      if (e.target.closest('[data-cp-tt]')) { try { root.sessionStorage.setItem('wvhd:tools-tt-go', '1'); } catch (er) { /* opens without the jump */ } return; }
      var wb = e.target.closest('[data-cp-wi]'), wm = e.target.closest('[data-cp-wi-mode]'), wx = e.target.closest('[data-cp-wi-x]');
      if (wb) { wiOpen(wb.getAttribute('data-cp-wi')); return; }
      if (wx) { wiOpen(st.wi.code); return; }
      if (wm && st.wi) { var md = wm.getAttribute('data-cp-wi-mode'); if (md !== st.wi.mode) { var q0w = liveOut(st.wi.code); st.wi.v = md === '=' ? Math.round((q0w || 0) + st.wi.v) : Math.round(st.wi.v - (q0w || 0)); st.wi.mode = md; } st.wiR = null; wiPaint(); wiRun(); return; }
      var ki = e.target.closest('[data-cp-kiosk]');
      if (s) {
        var k = s.getAttribute('data-cp-site'), i = st.sites.indexOf(k);
        if (i >= 0) { if (st.sites.length > 1) st.sites.splice(i, 1); } else st.sites = ordered(st.sites.concat(k));
        saveSites(); render();
      } else if (all) {
        var ak = all.getAttribute('data-cp-all'), set = ALL_SETS[ak] || GROUPS.filter(function (g) { return g.key === ak; })[0].sites, has = set.every(function (k2) { return st.sites.indexOf(k2) >= 0; });
        st.sites = has ? st.sites.filter(function (k2) { return set.indexOf(k2) < 0; }) : ordered(st.sites.concat(set));
        if (!st.sites.length) st.sites = [set[0]]; // never empty: keep the first of the cleared group
        saveSites(); render();
      } else if (r) { st.range = r.getAttribute('data-cp-range'); st.t = null; saveOpt(); render(); }
      else if (ki) kiosk(!st.kiosk, true);
      else if (o && H.trend) { e.preventDefault(); H.trend.open(o.getAttribute('data-cp-open'), st.range === '30d' ? '30d' : st.range === '24h' ? '24h' : '7d'); }
    });
    // Off a chart's plot area (or when the touch ends), the crosshair clears and the headers show the latest values.
    var clear = function () { if (st.t != null) cross(null); };
    var move = function (e, cx) { var p = e.target.closest && e.target.closest('[data-cp-plot]'), t = p ? timeAt(p, cx) : null; if (t != null) cross(t); else clear(); };
    st.el.addEventListener('mousemove', function (e) { move(e, e.clientX); });
    var touch = function (e) { if (e.touches[0]) move(e, e.touches[0].clientX); };
    st.el.addEventListener('touchstart', touch, { passive: true });
    st.el.addEventListener('touchmove', touch, { passive: true });
    st.el.addEventListener('touchend', clear, { passive: true });
    st.el.addEventListener('touchcancel', clear, { passive: true });
    st.el.addEventListener('mouseleave', clear);
    st.el.addEventListener('focusout', function (e) { if (e.target.closest && e.target.closest('[data-cp-plot]')) clear(); });
    st.el.addEventListener('keydown', function (e) {
      if (!e.target.closest || !e.target.closest('[data-cp-plot]') || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape')) return;
      e.preventDefault();
      if (e.key === 'Escape') { cross(null); return; }
      var step = rangeH() * HOUR / 48, t = st.t == null ? Date.now() : st.t + (e.key === 'ArrowRight' ? step : -step);
      cross(Math.max(st.win[0], Math.min(st.win[1], t)));
    });
    st.el.addEventListener('change', function (e) {
      if (!st.wi) return;
      if (e.target.hasAttribute('data-cp-wi-v')) { var v = +String(e.target.value).replace(/[,+\s]/g, ''); if (!isFinite(v)) return; st.wi.v = v; st.wiR = null; wiRun(); }
      else if (e.target.hasAttribute('data-cp-wi-t')) { st.wi.start = +e.target.value; st.wiR = null; wiRun(); }
    });
    document.addEventListener('hydro:data', update);
    document.addEventListener('hydro:poolfc', update);
    document.addEventListener('hydro:vintage', update);
    var rt = null, relayout = function () { clearTimeout(rt); rt = setTimeout(function () { if (!onPage()) return; if (st.fit) layout(); else update(); }, 150); };
    window.addEventListener('resize', relayout);
    document.addEventListener('fullscreenchange', function () {
      if (!document.fullscreenElement && st.kiosk && st.fsOurs) { st.fsOurs = false; kiosk(false, false); } else relayout();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && st.kiosk && onPage() && !document.fullscreenElement) kiosk(false, false); });
    document.addEventListener('hydro:route', function (e) {
      if (e.detail && e.detail.route === 'compare') { if (st.win) { loadState(); render(); } } else { document.body.classList.remove('cp-kiosk', 'cp-fit'); }
    });
  }
  function onPage() { return st.el && !st.el.hidden; }
  function setBodyMode() { document.body.classList.toggle('cp-kiosk', st.kiosk); }
  // Kiosk: charts and one legend line only, in browser full screen when allowed. Esc or ⛶ brings the controls back.
  function kiosk(on, user) {
    st.kiosk = on;
    var de = document.documentElement;
    if (on && user && !document.fullscreenElement && de.requestFullscreen) {
      st.fsOurs = true;
      try { var pr = de.requestFullscreen(); if (pr && pr.catch) pr.catch(function () { st.fsOurs = false; }); } catch (e) { st.fsOurs = false; }
    } else if (!on && document.fullscreenElement && document.exitFullscreen) { st.fsOurs = false; try { var px = document.exitFullscreen(); if (px && px.catch) px.catch(function () {}); } catch (e) { /* not in full screen */ } }
    saveSites();
    render();
  }
  // This tab's copy first, so a second window does not change this one.
  function lsGet(key) {
    var v = null;
    STORES.forEach(function (sto) { if (v == null) { try { var S0 = sto && sto(); v = S0 ? S0.getItem(key || KEY) : null; } catch (e) { v = null; } } });
    return v;
  }
  function loadState() {
    st.sites = readSites(location.hash, lsGet(KEY));
    var o = readOpts(location.hash, lsGet(KEY_OPT));
    st.range = o.range; st.scale = o.scale; st.flowShared = o.flowShared; st.fit = o.fit; st.kiosk = o.kiosk; st.fcIn = o.fcIn;
  }

  H.views.compare = { title: 'Compare', render: function (el) { st.el = el; loadState(); saveSites(); bind(); render(); },
    _st: st, _readSites: readSites, _parseList: parseList, _scale: scale, _ticks: ticks, _columns: columns, _releaseSteps: releaseSteps, _typicalRate: typicalRate, _headerValues: headerValues, _hoverDots: hoverDots, _readOpts: readOpts, _fitLayout: fitLayout, _sizeK: sizeK, _sections: sections, _fcEnd: fcEnd, _flowRange: flowRange, _flowSc: flowSc, _outOfRange: outOfRange, _rfRows: rfRows, _rfHTML: rfHTML, _rfBlock: rfBlock, _rfTrend: rfTrend, _rfSpark: rfSpark, _nameTip: nameTip, _st: st, SITES: SITES };
})(typeof self !== 'undefined' ? self : this);
