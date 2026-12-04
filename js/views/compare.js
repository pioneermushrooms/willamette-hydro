/*
 * Compare view (#/compare): small multiples of up to 8 sites on one time axis, all live.
 *   Reservoir panel: pool elevation (rule curve, or its value at the edge when out of range; pool forecast dashed),
 *     inflow / outflow, basin rain (forecast faded).
 *   River-gauge panel: flow (NWS action flow at the edge when out of range), gage height, no rain strip.
 * One shared legend, range buttons, and a shared crosshair (mouse, touch, or ← → keys). Sites in the URL
 * (#/compare?s=DET,LOP,JASPER) and in localStorage.
 * Data: 24 h / 3 d / 7 d from what the Overview already loads (HYDRO.live: snapshot, weather, NWPS); 30 d is fetched per
 * site (js/history.js pool + rule, CWMS inflow / outflow, Open-Meteo rain), only for panels on screen, and cached.
 * Panels are drawn at their own pixel width, and only when on screen (IntersectionObserver).
 * Browser only: window.HYDRO.views.compare.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO;
  H.views = H.views || {};
  var HOUR = 3600e3, DAY = 24 * HOUR, KEY = 'wvhd:compare', MAX = 8;
  var RANGES = [['24h', '24 h', 24], ['3d', '3 d', 72], ['7d', '7 d', 168], ['30d', '30 d', 720]];
  var DEFAULT = ['DET', 'GPR', 'LOP', 'CGR'];
  var SITES = {};   // key -> { key, kind, e }
  H.projects.forEach(function (p) { SITES[p.code] = { key: p.code, kind: 'res', e: p }; });
  H.stations.forEach(function (s) { SITES[s.short] = { key: s.short, kind: 'riv', e: s }; });
  var st = { el: null, sites: null, range: '3d', t: null, win: null, long: {}, io: null, drawn: {} };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function signed(n, d) { return n == null || !isFinite(n) ? '—' : (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }
  var fT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  var fParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });
  function rangeH() { return RANGES.filter(function (r) { return r[0] === st.range; })[0][2]; }

  // ---- Site selection: URL ?s=, else localStorage, else a default -----------------------------------------
  function parseList(str) { return (str || '').split(',').map(function (x) { return x.trim().toUpperCase(); }).filter(function (k, i, a) { return SITES[k] && a.indexOf(k) === i; }).slice(0, MAX); }
  function readSites(hash, stored) {
    var m = /[?&]s=([A-Za-z,]+)/.exec(hash || ''), list = m ? parseList(m[1]) : [];
    if (!list.length && stored) { try { list = parseList((JSON.parse(stored) || []).join(',')); } catch (e) { list = []; } }
    return list.length ? list : DEFAULT.slice();
  }
  function saveSites() {
    try { localStorage.setItem(KEY, JSON.stringify(st.sites)); } catch (e) { /* storage blocked */ }
    var h = '#/compare?s=' + st.sites.join(',');
    if (location.hash !== h && history.replaceState) history.replaceState(null, '', h);
  }

  // ---- Series for a site over [a, b] ---------------------------------------------------------------------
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
  // 30 d: one fetch set per site, cached 30 min; returns the cached result or null (loading).
  function longFor(site) {
    var c = st.long[site.key], now = Date.now();
    if (c && (c.loading || now - c.at < 30 * 60000)) return c.loading ? null : c;
    var start = now - 31 * DAY, e = site.e, out = { at: now };
    st.long[site.key] = { loading: true };
    var jobs = [];
    if (site.kind === 'res') {
      jobs.push(H.history.load(e, '30d', null).then(function (r) { out.pool = r.pool; out.rule = r.rule; }, function () { /* panel says no data */ }));
      jobs.push(H.fetchCwms(e.series.inflow, start, now).then(function (s) { out.inflow = s; }, function () {}));
      jobs.push(H.fetchCwms(e.series.out, start, now).then(function (s) { out.out = s; }, function () {}));
      if (H.weather && H.weather.BASINS[e.code]) jobs.push(H.weather.loadRange(e.code, start, now + DAY).then(function (r) { out.rain = r.s; }, function () {}));
    } else {
      jobs.push(H.history.load(e, '30d', null).then(function (r) { out.flow = r.flow; out.stage = r.stage; }, function () {}));
    }
    Promise.all(jobs).then(function () { st.long[site.key] = out; drawAll(true); });
    return null;
  }
  // -> { main, ref, refLabel, refUnit, fc, sub, subUnit, rain, unit, mainDec, loading }
  function seriesFor(site, a, b, now) {
    var L = live(), longR = st.range === '30d' ? longFor(site) : null;
    if (st.range === '30d' && !longR) return { loading: true };
    if (site.kind === 'res') {
      var d = L.snap && L.snap.projects ? L.snap.projects[site.e.id] : null;
      var src = longR || { pool: d && (d.poolNow || d.pool), rule: d && d.rule, inflow: d && d.inflow, out: d && (d.outNow || d.out), rain: L.wx && L.wx.basins ? L.wx.basins[site.e.code] : null };
      var fc = st.range !== '30d' && H.trend && H.trend.poolForecast ? H.trend.poolForecast(site.e.id, b) : null;
      return { main: slice(src.pool, a, now), ref: slice(src.rule, a, b), refLabel: 'RULE', unit: 'ft', mainDec: 1, fc: fc,
        flowsIn: slice(src.inflow, a, now), flowsOut: slice(src.out, a, now), rain: rainSeries(src.rain, a, b) };
    }
    var g = L.snap && L.snap.stations ? L.snap.stations[site.e.id] : null, src2 = longR || g || {};
    var flow = slice(src2.flow, a, now), stage = slice(src2.stage, a, now);
    var nw = L.nwps && L.nwps[site.e.id] && L.nwps[site.e.id].gauge, th = nw && nw.thresholds && nw.thresholds.action;
    return flow ? { main: flow, unit: 'cfs', mainDec: 0, refVal: th && th.flow, refLabel: 'ACTION', sub: stage, subUnit: 'ft' }
      : { main: stage, unit: 'ft', mainDec: 2, refVal: th && th.stage, refLabel: 'ACTION' };
  }
  function valAt(s, t, tol) {
    if (!s || !s.t.length) return null;
    var lo = 0, hi = s.t.length - 1;
    while (hi - lo > 1) { var m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
    var i = Math.abs(s.t[lo] - t) <= Math.abs(s.t[hi] - t) ? lo : hi;
    return Math.abs(s.t[i] - t) <= (tol || 3 * HOUR) ? s.v[i] : null;
  }
  function sumOver(s, a, b) { if (!s) return null; var x = 0, n = 0; s.t.forEach(function (t, i) { if (t > a && t <= b) { x += s.v[i]; n++; } }); return n ? x : null; }

  // ---- Drawing --------------------------------------------------------------------------------------------
  var ML = 44, MR = 8, PH = 96, G = 8, FH = 38, RH = 26, XH = 14;
  function pathOf(s, x, y) { var d = ''; for (var i = 0; i < s.t.length; i++) d += (i ? 'L' : 'M') + x(s.t[i]).toFixed(1) + ' ' + y(s.v[i]).toFixed(1); return d; }
  function ticks(a, b) {
    var out = [], span = (b - a) / HOUR, step = span <= 30 ? 6 : span <= 100 ? 24 : span <= 200 ? 24 : 24 * 7;
    for (var t = Math.ceil(a / HOUR) * HOUR; t <= b; t += HOUR) {
      var p = {}; fParts.formatToParts(new Date(t)).forEach(function (q) { p[q.type] = q.value; });
      var h = +p.hour % 24;
      if (step === 6 ? h % 6 === 0 : h === 0 && (step === 24 || p.weekday === 'Mon')) out.push({ t: t, lab: step === 6 ? (h === 0 ? p.weekday : h + ':00') : step === 24 && span > 100 ? p.day : p.weekday + ' ' + p.day });
    }
    return out;
  }
  // Pool / flow range: the data (and forecast) first; the reference only if the range stays within 3× (as the trend chart).
  function scale(vals, refVals, minSpan) {
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi - lo < minSpan) { var c = (lo + hi) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
    var inRef = false;
    if (refVals.length) { var a = Math.min(lo, Math.min.apply(null, refVals)), b = Math.max(hi, Math.max.apply(null, refVals)); if (b - a <= 3 * (hi - lo)) { lo = a; hi = b; inRef = true; } }
    var pad = (hi - lo) * 0.08;
    return { lo: lo - pad, hi: hi + pad, inRef: inRef };
  }
  // A strip's top value at the left margin with its unit under it (clear of the pool axis and of the data).
  function axLab(y0, v, unit) { return '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (y0 + 8) + '" text-anchor="end">' + v + '</text><text class="cp-ax cp-unit" x="' + (ML - 4) + '" y="' + (y0 + 17) + '" text-anchor="end">' + unit + '</text>'; }
  function draw(key) {
    var el = st.el.querySelector('[data-cp-plot="' + key + '"]');
    if (!el) return;
    var site = SITES[key], W = Math.max(240, Math.round(el.clientWidth || 480)), now = Date.now(), a = st.win[0], b = st.win[1];
    var S = seriesFor(site, a, b, now), res = site.kind === 'res';
    var hasMid = res ? !!(S.flowsIn || S.flowsOut) : !!S.sub, hasRain = res && !!S.rain;
    var top = 4, my0 = top + PH + G, ry0 = my0 + (hasMid ? FH + G : 0), bottom = ry0 + (hasRain ? RH : 0) - (hasRain ? 0 : G);
    var Ht = bottom + XH, x = function (t) { return ML + (t - a) / (b - a) * (W - ML - MR); };
    var svg = '<svg class="cp-svg" width="' + W + '" height="' + Ht + '" viewBox="0 0 ' + W + ' ' + Ht + '">';
    ticks(a, b).forEach(function (k) { var xx = x(k.t).toFixed(1); svg += '<line class="cp-gl" x1="' + xx + '" x2="' + xx + '" y1="' + top + '" y2="' + bottom + '"/><text class="cp-ax" x="' + xx + '" y="' + (Ht - 3) + '" text-anchor="middle">' + k.lab + '</text>'; });
    if (S.loading) svg += '<text class="cp-na" x="' + (W / 2) + '" y="' + (top + PH / 2) + '" text-anchor="middle">loading 30 days…</text>';
    else if (S.main) {
      var fcv = S.fc ? S.fc.v : [], refVals = S.ref ? S.ref.v : S.refVal != null ? [S.refVal] : [];
      var sc = scale(S.main.v.concat(fcv), refVals, res ? 1 : S.unit === 'cfs' ? Math.max(50, 0.1 * Math.max.apply(null, S.main.v)) : 0.5);
      var y = function (v) { return top + (1 - (v - sc.lo) / (sc.hi - sc.lo)) * PH; };
      svg += '<text class="cp-ax" x="' + (ML - 4) + '" y="' + (top + 8) + '" text-anchor="end">' + fmt(sc.hi, S.mainDec) + '</text><text class="cp-ax" x="' + (ML - 4) + '" y="' + (top + PH) + '" text-anchor="end">' + fmt(sc.lo, S.mainDec) + '</text>';
      if (sc.inRef && S.ref) svg += '<path class="cp-rule" d="' + pathOf(S.ref, x, y) + '"/>';
      else if (sc.inRef && S.refVal != null) svg += '<line class="cp-rule" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + y(S.refVal).toFixed(1) + '" y2="' + y(S.refVal).toFixed(1) + '"/>';
      else if (refVals.length) {
        var rv = S.ref ? S.ref.v[S.ref.v.length - 1] : S.refVal, up = rv > sc.hi;
        svg += '<text class="cp-edge" x="' + (W - MR - 2) + '" y="' + (up ? top + 9 : top + PH - 3) + '" text-anchor="end">' + S.refLabel + ' ' + fmt(rv, S.mainDec) + ' ' + S.unit + ' ' + (up ? '↑' : '↓') + '</text>';
      }
      if (S.fc && S.fc.t.length > 1) {
        var band = 'M' + S.fc.t.map(function (t, i) { return x(t).toFixed(1) + ' ' + y(S.fc.hi[i]).toFixed(1); }).join('L') + 'L' + S.fc.t.slice().reverse().map(function (t, i) { var k = S.fc.t.length - 1 - i; return x(t).toFixed(1) + ' ' + y(S.fc.lo[k]).toFixed(1); }).join('L') + 'Z';
        svg += '<clipPath id="cpc-' + key + '"><rect x="' + ML + '" y="' + top + '" width="' + (W - ML - MR) + '" height="' + PH + '"/></clipPath><g clip-path="url(#cpc-' + key + ')"><path class="cp-fcband" d="' + band + '"/><path class="cp-fc" d="' + pathOf(S.fc, x, y) + '"/></g>';
      }
      svg += '<path class="cp-main' + (res ? '' : ' riv') + '" d="' + pathOf(S.main, x, y) + '"/>';
    } else svg += '<text class="cp-na" x="' + (W / 2) + '" y="' + (top + PH / 2) + '" text-anchor="middle">no data</text>';
    // Middle strip: inflow / outflow (reservoirs) or gage height (gauges); its top value labelled at the right edge.
    if (hasMid && !S.loading) {
      var mv = res ? [].concat(S.flowsIn ? S.flowsIn.v : [], S.flowsOut ? S.flowsOut.v : []) : S.sub.v;
      var mlo = res ? Math.min(0, Math.min.apply(null, mv)) : Math.min.apply(null, mv), mhi = Math.max.apply(null, mv);
      if (mhi - mlo < (res ? 1 : 0.2)) mhi = mlo + (res ? 1 : 0.2);
      mhi += (mhi - mlo) * 0.1;
      var my = function (v) { return my0 + (1 - (v - mlo) / (mhi - mlo)) * FH; };
      svg += '<line class="cp-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (my0 + FH) + '" y2="' + (my0 + FH) + '"/>';
      if (res) { if (S.flowsIn) svg += '<path class="cp-in" d="' + pathOf(S.flowsIn, x, my) + '"/>'; if (S.flowsOut) svg += '<path class="cp-out" d="' + pathOf(S.flowsOut, x, my) + '"/>'; }
      else svg += '<path class="cp-sub" d="' + pathOf(S.sub, x, my) + '"/>';
      svg += axLab(my0, fmt(mhi, res ? 0 : 1), res ? 'cfs' : 'ft');
    }
    // Rain strip (hourly, past solid, forecast faded); its top value labelled once with its unit.
    if (hasRain && !S.loading) {
      var rmax = Math.max(0.05, Math.max.apply(null, S.rain.v)), bw = Math.max(1, (W - ML - MR) * HOUR / (b - a) - 0.4);
      S.rain.t.forEach(function (t, i) { if (!(S.rain.v[i] > 0)) return; var h = S.rain.v[i] / rmax * RH; svg += '<rect class="cp-rain' + (t > now ? ' fc' : '') + '" x="' + (x(t) - bw).toFixed(1) + '" y="' + (ry0 + RH - h).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '"/>'; });
      svg += '<line class="cp-base" x1="' + ML + '" x2="' + (W - MR) + '" y1="' + (ry0 + RH) + '" y2="' + (ry0 + RH) + '"/>' + axLab(ry0, fmt(rmax, 2), 'in/h');
    }
    if (now < b) svg += '<line class="cp-now" x1="' + x(now).toFixed(1) + '" x2="' + x(now).toFixed(1) + '" y1="' + top + '" y2="' + bottom + '"/>';
    svg += '<line class="cp-cross" x1="0" x2="0" y1="' + top + '" y2="' + bottom + '" style="display:none"/></svg>';
    el.innerHTML = svg;
    st.drawn[key] = { S: S, W: W };
    setVals(key, null);
    if (st.t != null) cross(st.t);
  }
  function drawAll(force) {
    st.sites.forEach(function (k) {
      var el = st.el.querySelector('[data-cp-plot="' + k + '"]');
      if (el && (el.getAttribute('data-vis') === '1' || !st.io) && (force || !st.drawn[k])) draw(k);
    });
  }

  // Header values: the latest (t null) or at the crosshair time. Each value labelled.
  function setVals(key, t) {
    var box = st.el.querySelector('[data-cp-vals="' + key + '"]'), D = st.drawn[key];
    if (!box || !D || !D.S || D.S.loading) return;
    var S = D.S, now = Date.now(), at = function (s) { return s ? (t == null ? s.v[s.v.length - 1] : valAt(s, t, st.range === '30d' ? 12 * HOUR : 3 * HOUR)) : null; };
    var h = '';
    if (SITES[key].kind === 'res') {
      var fut = t != null && t > now, pv = fut && S.fc ? valAt(S.fc, t, 2 * HOUR) : at(S.main), rv = S.ref ? valAt(S.ref, t == null ? now : t, 24 * HOUR) : null;
      h += '<span><i>' + (fut ? 'Forecast' : 'Pool') + '</i> <b>' + fmt(pv, 1) + '</b> ft</span><span><i>vs rule</i> ' + signed(pv != null && rv != null ? pv - rv : null, 1) + '</span>';
      if (!fut) h += '<span><i>In</i> ' + fmt(at(S.flowsIn), 0) + '</span><span><i>Out</i> ' + fmt(at(S.flowsOut), 0) + ' cfs</span>';
      var tt = t == null ? now : t;
      h += '<span><i>Rain</i> ' + (t == null ? fmt(sumOver(S.rain, now - DAY, now), 2) + ' → ' + fmt(sumOver(S.rain, now, now + DAY), 2) + ' in' : fmt(valAt(S.rain, tt, HOUR), 2) + ' in/h') + '</span>';
    } else {
      h += '<span><i>' + (S.unit === 'cfs' ? 'Flow' : 'Stage') + '</i> <b>' + fmt(at(S.main), S.mainDec) + '</b> ' + S.unit + '</span>' + (S.sub ? '<span><i>Stage</i> ' + fmt(at(S.sub), 2) + ' ft</span>' : '');
    }
    box.innerHTML = h;
  }

  // Shared crosshair: one time for every panel.
  function cross(t) {
    st.t = t;
    st.sites.forEach(function (k) {
      var el = st.el.querySelector('[data-cp-plot="' + k + '"]'), ln = el && el.querySelector('.cp-cross'), D = st.drawn[k];
      if (!ln || !D) return;
      if (t == null) { ln.style.display = 'none'; setVals(k, null); return; }
      var xx = ML + (t - st.win[0]) / (st.win[1] - st.win[0]) * (D.W - ML - MR);
      ln.setAttribute('x1', xx); ln.setAttribute('x2', xx); ln.style.display = '';
      setVals(k, t);
    });
    var tt = st.el.querySelector('[data-cp-time]');
    if (tt) tt.textContent = t == null ? '' : fT.format(new Date(t));
  }

  // ---- Page -----------------------------------------------------------------------------------------------
  function render() {
    if (!st.el) return;
    var now = Date.now();
    st.win = [now - rangeH() * HOUR, st.range === '30d' ? now + 2 * HOUR : now + DAY];
    st.drawn = {};
    var chip = function (k, label, title) { var on = st.sites.indexOf(k) >= 0; return '<button type="button" class="chip small" data-cp-site="' + k + '" aria-pressed="' + on + '" title="' + esc(title) + '"' + (!on && st.sites.length >= MAX ? ' disabled' : '') + '>' + esc(label) + '</button>'; };
    var h = '<div class="cp-bar"><div class="cp-sites" role="group" aria-label="Sites">' +
      H.projects.map(function (p) { return chip(p.code, p.code, p.name); }).join('') + '<span class="cp-sep"></span>' +
      H.stations.map(function (s) { return chip(s.short, s.short.charAt(0) + s.short.slice(1).toLowerCase(), s.name); }).join('') +
      '</div><div class="cp-range" role="group" aria-label="Range">' + RANGES.map(function (r) { return '<button type="button" class="chip small" data-cp-range="' + r[0] + '" aria-pressed="' + (r[0] === st.range) + '">' + r[1] + '</button>'; }).join('') + '</div></div>' +
      '<p class="cp-legend"><span><i class="lg-pool"></i>Pool ft</span><span><i class="lg-fc"></i>Forecast</span><span><i class="lg-rule"></i>Rule curve</span><span><i class="lg-in"></i>Inflow</span><span><i class="lg-out"></i>Outflow</span><span><i class="lg-rain"></i>Rain (faded: forecast)</span><span><i class="lg-riv"></i>River flow</span><span class="cp-time mono" data-cp-time></span></p>' +
      '<div class="cp-grid">' + st.sites.map(function (k) {
        var s = SITES[k];
        return '<article class="cp-panel" data-cp-panel="' + k + '"><header><h3><a href="#/overview" data-cp-open="' + esc(s.e.id) + '" title="Open in the trend recorder">' + esc(s.e.name) + '</a></h3><div class="cp-vals mono" data-cp-vals="' + k + '"></div></header>' +
          '<div class="cp-plot" data-cp-plot="' + k + '" tabindex="0" aria-label="' + esc(s.e.name) + ' chart; arrow keys move the time"></div></article>';
      }).join('') + '</div>';
    st.el.querySelector('.view-body').innerHTML = h;
    observe();
    drawAll(true);
  }
  function observe() {
    if (st.io) st.io.disconnect();
    if (typeof IntersectionObserver === 'undefined') { st.io = null; return; }
    st.io = new IntersectionObserver(function (ents) {
      ents.forEach(function (en) { if (en.isIntersecting) { en.target.setAttribute('data-vis', '1'); var k = en.target.getAttribute('data-cp-plot'); if (!st.drawn[k]) draw(k); } });
    }, { rootMargin: '200px' });
    st.el.querySelectorAll('[data-cp-plot]').forEach(function (el) { st.io.observe(el); });
  }

  function timeAt(el, clientX) {
    var D = st.drawn[el.getAttribute('data-cp-plot')], bb = el.getBoundingClientRect();
    if (!D) return null;
    var fx = clientX - bb.left;
    if (fx < ML || fx > D.W - MR) return null;
    return st.win[0] + (fx - ML) / (D.W - ML - MR) * (st.win[1] - st.win[0]);
  }
  function bind() {
    st.el.addEventListener('click', function (e) {
      var s = e.target.closest('[data-cp-site]'), r = e.target.closest('[data-cp-range]'), o = e.target.closest('[data-cp-open]');
      if (s) {
        var k = s.getAttribute('data-cp-site'), i = st.sites.indexOf(k);
        if (i >= 0) { if (st.sites.length > 1) st.sites.splice(i, 1); } else if (st.sites.length < MAX) st.sites.push(k);
        saveSites(); render();
      } else if (r) { st.range = r.getAttribute('data-cp-range'); st.t = null; render(); }
      else if (o && H.trend) { e.preventDefault(); H.trend.open(o.getAttribute('data-cp-open'), st.range === '30d' ? '30d' : st.range === '24h' ? '24h' : '7d'); }
    });
    var move = function (e, cx) { var p = e.target.closest && e.target.closest('[data-cp-plot]'); if (!p) return; var t = timeAt(p, cx); if (t != null) cross(t); };
    st.el.addEventListener('mousemove', function (e) { move(e, e.clientX); });
    st.el.addEventListener('touchmove', function (e) { if (e.touches[0]) move(e, e.touches[0].clientX); }, { passive: true });
    st.el.addEventListener('mouseleave', function () { cross(null); });
    st.el.addEventListener('keydown', function (e) {
      if (!e.target.closest || !e.target.closest('[data-cp-plot]') || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape')) return;
      e.preventDefault();
      if (e.key === 'Escape') { cross(null); return; }
      var step = rangeH() * HOUR / 48, t = st.t == null ? Date.now() : st.t + (e.key === 'ArrowRight' ? step : -step);
      cross(Math.max(st.win[0], Math.min(st.win[1], t)));
    });
    var redraw = function () { if (!st.el.hidden && st.win) { var t = st.t; render(); if (t != null) cross(t); } };
    document.addEventListener('hydro:data', redraw);
    document.addEventListener('hydro:poolfc', function () { if (!st.el.hidden) drawAll(true); });
    var rt = null;
    window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (!st.el.hidden) drawAll(true); }, 150); });
    document.addEventListener('hydro:route', function (e) { if (e.detail && e.detail.route === 'compare' && st.win) { st.sites = readSites(location.hash, lsGet()); render(); } });
  }
  function lsGet() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }

  H.views.compare = { title: 'Compare', render: function (el) { st.el = el; st.sites = readSites(location.hash, lsGet()); saveSites(); bind(); render(); },
    _readSites: readSites, _parseList: parseList, _scale: scale, _ticks: ticks, SITES: SITES };
})(typeof self !== 'undefined' ? self : this);
