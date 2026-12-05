/*
 * PAST YEARS view of the Trend Recorder: up to six calendar years of pool elevation on one
 * Jan–Dec axis (each with its own rule curve, dashed), the 30-yr statistics bands, optional
 * level lines, a hover readout, zoom (drag, month names, buttons, presets) and a year summary
 * table. Data: js/history.js loadYear (USGS daily lake elevation, else CWMS 6-hour means).
 *
 *   HYDRO.pastYears.render(box, { p, code, lv, levels, stats }, rerender)
 *     box: container element; p: project; lv: its CWMS levels (or null);
 *     levels: [{ key, label, v }] lines to draw; stats: false hides the 30-yr bands;
 *     rerender(): called when data arrives or the user changes years / zoom.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO, T = H.teacupCore, LV = H.levels;
  var byCode = {};
  H.projects.forEach(function (p) { byCode[p.code] = p; });
  var MNAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var ps = { years: null, yearData: {}, zoom: null, code: null, rerender: null, band: 'usace', derived: {}, extras: false, exData: {} };
  // Optional strip groups under the pool chart, each a chip (off by default, remembered per browser).
  var GROUPS = ['wq', 'turb', 'oest', 'swe'];
  try {
    ps.extras = localStorage.getItem('wvhd:py-extras') === '1';
    GROUPS.forEach(function (g) { ps[g] = localStorage.getItem('wvhd:py-' + g) === '1'; });
  } catch (e) { /* storage blocked */ }
  function rerender() { if (ps.rerender) ps.rerender(); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { var x = Number(n), r = Math.pow(10, d || 0); if (Math.round(x * r) === 0) x = 0; return x.toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }

  // ---- Past years overlaid on one Jan–Dec axis -------------------------------------

  var MAX_YEARS = 6;          // six validated colours; each year keeps the colour (year mod 6)
  var YEARS_BACK = 20;        // year chips offered: this year and the 19 before
  var fShort = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

  var fYear = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric' });
  function thisYear() { return +fYear.format(new Date()); }
  function selectedYears() {
    if (!ps.years) { var y = thisYear(); ps.years = [y, y - 1, y - 2]; }
    return ps.years.slice().sort(function (a, b) { return b - a; });
  }
  function toggleYear(y) {
    var cur = selectedYears(), i = cur.indexOf(y);
    if (i >= 0) { if (cur.length > 1) cur.splice(i, 1); }
    else if (cur.length < MAX_YEARS) cur.push(y);
    ps.years = cur;
    rerender();
  }
  // Each selected year keeps its colour while selected; a newly selected year takes the first free one,
  // so no two selected years share a colour.
  var slots = {};
  function yearSlot(y) {
    var sel = selectedYears();
    Object.keys(slots).forEach(function (k) { if (sel.indexOf(+k) < 0) delete slots[k]; });
    if (slots[y] == null) {
      var used = Object.keys(slots).map(function (k) { return slots[k]; });
      for (var i = 0; i < MAX_YEARS; i++) if (used.indexOf(i) < 0) { slots[y] = i; break; }
      if (slots[y] == null) slots[y] = ((y % MAX_YEARS) + MAX_YEARS) % MAX_YEARS;
    }
    return slots[y];
  }

  function yearFor(code, y) {
    var key = code + ':' + y, v = ps.yearData[key];
    if (v) return v;
    ps.yearData[key] = { loading: true };
    H.history.loadYear(byCode[code], y).then(function (r) {
      ps.yearData[key] = r;
      if (code === ps.code) rerender();
    });
    return ps.yearData[key];
  }

  function extrasFor(code, y) {
    var key = code + ':' + y, v = ps.exData[key];
    if (v) return v;
    ps.exData[key] = { loading: true };
    H.history.loadYearExtras(byCode[code], y).then(function (r) {
      ps.exData[key] = r;
      if (code === ps.code) rerender();
    });
    return ps.exData[key];
  }
  // Water temperature (°C -> °F) and gage height below the dam for a year: USGS daily means (one request per year).
  // Temperature gauge: the one js/temptargets.js judges; gage height: the below-dam discharge gage.
  var wqData = {};
  function wqFor(code, y) {
    var key = code + ':' + y, v = wqData[key];
    if (v) return v;
    var p = byCode[code], TT = H.tempTargets, tg = TT && TT.DAMS[code] ? TT.DAMS[code].gauge : null, gh = p && p.gage ? p.gage.site : null, out = { errors: [] };
    if (!tg && !gh) return (wqData[key] = out);
    wqData[key] = { loading: true };
    var req = function (site, codes) {
      return H.usgsFetch({ sites: [site], codes: codes, daily: true, stat: '00003', start: Date.UTC(y, 0, 1, 12), end: Date.UTC(y, 11, 31, 12) }, 30000)
        .then(function (j) { return H.history.parseUsgs(j, true); });
    };
    var jobs = tg && tg === gh ? [req(tg, ['00010', '00065']).then(function (r) { return [r, r]; })]
      : [Promise.all([tg ? req(tg, ['00010']) : null, gh ? req(gh, ['00065']) : null])];
    jobs[0].then(function (r) {
      var t = r[0] && r[0]['00010'], g = r[1] && r[1]['00065'];
      if (t && t.t.length) out.temp = { t: t.t, v: t.v.map(function (c) { return c * 9 / 5 + 32; }) };
      if (g && g.t.length) out.gageht = g;
    }, function (err) { out.errors.push('USGS: ' + err.message); }).then(function () { wqData[key] = out; if (code === ps.code) rerender(); });
    return wqData[key];
  }
  // Flows / rain and water quality for one year, merged; loading while either is.
  function exFor(code, y) {
    var parts = [ps.extras ? extrasFor(code, y) : null].concat(GROUPS.map(function (g) { return groupOn(g, code) ? LOADERS[g](code, y) : null; })).filter(Boolean);
    if (parts.some(function (q) { return q.loading; })) return { loading: true };
    var o = { errors: [] };
    parts.forEach(function (q) { Object.keys(q).forEach(function (k) { if (k === 'errors') o.errors = o.errors.concat(q.errors || []); else o[k] = q[k]; }); });
    return o;
  }
  // Turbidity below the dam (USGS daily median 63680; only HCR, DEX, CGR have a turbidity gauge).
  var turbData = {};
  function turbFor(code, y) {
    var key = code + ':' + y, v = turbData[key], bd = H.layers && H.layers.BELOW_DAM[code];
    if (v) return v;
    if (!bd) return (turbData[key] = { errors: [] });
    turbData[key] = { loading: true };
    var out = { errors: [] };
    H.usgsFetch({ sites: [bd.site], codes: ['63680'], daily: true, stat: '00008', start: Date.UTC(y, 0, 1, 12), end: Date.UTC(y, 11, 31, 12) }, 30000)
      .then(function (j) { var r = H.history.parseUsgs(j, true)['63680']; if (r && r.t.length) out.turb = r; }, function (err) { out.errors.push('turbidity: ' + err.message); })
      .then(function () { turbData[key] = out; if (code === ps.code) rerender(); });
    return turbData[key];
  }
  // Day keys 'YYYY-MM-DD' -> noon Pacific of that day (ms).
  function dayT(d) { var m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(d); return m ? H.history.pacificMidnight(+m[1], +m[2], +m[3]) + 12 * 3600e3 : NaN; }
  function daySeries(days, v) { var t = [], o = []; (days || []).forEach(function (d, i) { if (v[i] != null && isFinite(v[i])) { t.push(dayT(d)); o.push(v[i]); } }); return t.length ? { t: t, v: o } : null; }
  // Lookout Point release / Dexter inflow, estimate vs USACE (data/outflowest/YYYY.json, daily).
  var oestData = {};
  function oestFor(code, y) {
    var key = String(y), v = oestData[key];
    if (!v) {
      oestData[key] = v = { loading: true };
      fetch('data/outflowest/' + y + '.json?t=' + Math.floor(Date.now() / 3600e3), { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('no estimate file for ' + y); return r.json(); })
        .then(function (j) { oestData[key] = { lopDiff: daySeries(j.days, j.lopDiff), dexInDiff: daySeries(j.days, j.dexInDiff), errors: [] }; },
          function (err) { oestData[key] = { errors: [err.message] }; })
        .then(function () { if (ps.code === 'LOP' || ps.code === 'DEX') rerender(); });
    }
    return oestData[key];
  }
  // Snowpack: basin-mean SWE of the SNOTEL stations standing for this basin (js/snowmelt.js PACK_BASIN).
  var sweData = {};
  function sweFor(code, y) {
    var basin = H.snowmelt && H.snowmelt.PACK_BASIN[code], key = basin + ':' + y, v = sweData[key];
    if (!basin || !H.snotel || !H.snotel.loadRange) return { errors: [] };
    if (v) return v;
    sweData[key] = { loading: true };
    H.snotel.loadRange(Date.UTC(y, 0, 1, 12), Math.min(Date.now(), Date.UTC(y, 11, 31, 12))).then(function (r) {
      var b = r && r.stations ? H.snotel.basinMean(r.stations, basin) : null;
      sweData[key] = { swe: b ? daySeries(b.dates, b.v) : null, errors: r && r.error ? ['snowpack: ' + r.error] : [] };
      if (code === ps.code) rerender();
    });
    return sweData[key];
  }
  var LOADERS = { wq: wqFor, turb: turbFor, oest: oestFor, swe: sweFor };
  // A group is offered for this dam: turbidity where there is a turbidity gauge, the estimates at LOP / DEX, snowpack
  // where a SNOTEL basin stands for it.
  function groupFor(g, code) {
    return g === 'turb' ? !!(H.layers && H.layers.BELOW_DAM[code]) : g === 'oest' ? code === 'LOP' || code === 'DEX' : g === 'swe' ? !!(H.snowmelt && H.snowmelt.PACK_BASIN[code] && H.snotel && H.snotel.loadRange) : true;
  }
  function groupOn(g, code) { return ps[g] && groupFor(g, code); }

  // Water-supply class per year (data/schedule/wateryear.json, 1975 on), loaded once: { 2026: { designation, af, n } }.
  var wyYears = null;
  function wyLoad() {
    if (wyYears) return;
    wyYears = {};
    fetch('data/schedule/wateryear.json?t=' + Math.floor(Date.now() / 3600e3), { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (j) { wyYears = (j && j.years) || {}; rerender(); }, function () { /* no labels */ });
  }
  // Water-temperature target (°F) on the reference year's calendar, one value per day: [{ f, lo, hi }].
  function tempBand(code, cy) {
    var TT = H.tempTargets, out = [];
    if (!TT || !TT.get) return out;
    for (var d = 0; d < 366; d++) {
      var t = H.history.pacificMidnight(cy, 1, 1) + d * 864e5 + 12 * 3600e3, f = H.history.yearFrac(t, cy);
      if (f >= 1) break;
      var g = TT.get(code, t);
      if (g && g.kind !== 'agency') g = null;   // only the agency bands: the 2006 TMDL targets are superseded
      out.push({ f: f, lo: g && g.lo != null ? g.lo * 9 / 5 + 32 : null, hi: g && g.hi != null ? g.hi * 9 / 5 + 32 : null });
    }
    return out;
  }

  // ---- Inflow / outflow / rain for the selected years ---------------------------------------
  // Each is a strip under the pool chart, or (pushed up) drawn on the pool chart itself: rain as bars
  // along the bottom, flows as thin lines on a right-hand cfs scale. Same calendar axis, zoom, colours.
  var STRIPS = [
    { key: 'inflow', label: 'Inflow', unit: 'cfs', dec: 0, kind: 'line', note: 'USACE computed, daily mean', dash: '' },
    { key: 'outflow', label: 'Outflow', unit: 'cfs', dec: 0, kind: 'line', note: '', dash: '5 3' },
    { key: 'rain', label: 'Basin precipitation', unit: 'in', dec: 2, kind: 'bars', note: 'model (ERA5), basin mean' },
    { key: 'temp', label: 'Water temp below dam', unit: '°F', dec: 1, kind: 'line', note: 'daily mean · dashed: target', group: 'wq', fixed: true },
    { key: 'gageht', label: 'Gage height below dam', unit: 'ft', dec: 2, kind: 'line', note: 'daily mean', group: 'wq', fixed: true },
    { key: 'turb', label: 'Turbidity below dam', unit: 'FNU', dec: 1, kind: 'line', note: 'daily median', group: 'turb', fixed: true },
    { key: 'lopDiff', label: 'LOP release: Est − USACE', unit: 'cfs', dec: 0, kind: 'line', signed: true, note: 'daily mean', group: 'oest', only: 'LOP', fixed: true },
    { key: 'dexInDiff', label: 'DEX inflow: Est − USACE', unit: 'cfs', dec: 0, kind: 'line', signed: true, note: 'daily mean', group: 'oest', only: 'DEX', fixed: true },
    { key: 'swe', label: 'Snowpack (SWE)', unit: 'in', dec: 1, kind: 'line', note: 'SNOTEL basin mean', group: 'swe', fixed: true }
  ];
  function stripOn(st) { return st.group ? groupOn(st.group, ps.code) && (!st.only || st.only === ps.code) : ps.extras; }
  var DAYS_IN = 365.25;
  try { ps.overlay = JSON.parse(localStorage.getItem('wvhd:py-overlay') || '{}') || {}; } catch (e) { ps.overlay = {}; }
  function setOverlay(key, on) { ps.overlay[key] = on; try { localStorage.setItem('wvhd:py-overlay', JSON.stringify(ps.overlay)); } catch (e) { /* storage blocked */ } rerender(); }
  // Rain bins: the smallest of 1/2/3/5/7/14/30 days that keeps each year's bar ≥ 3 px wide.
  function binDays(spanDays, pw, nYears) {
    var c = [1, 2, 3, 5, 7, 14, 30];
    for (var i = 0; i < c.length; i++) if (pw / (spanDays / c[i]) * 0.86 / Math.max(1, nYears) >= 3) return c[i];
    return 30;
  }
  function binName(bd) { return bd === 1 ? 'daily totals' : bd === 7 ? 'weekly totals' : bd === 30 ? '30-day totals' : bd + '-day totals'; }
  // Daily rain of year y -> { binIndex: total } (each daily sum is stamped at the end of its day).
  function rainBins(daily, y, bd) {
    var out = {};
    if (!daily) return out;
    daily.t.forEach(function (t, i) {
      var f = H.history.yearFrac(t - 12 * 3600e3, y);
      if (f < 0 || f >= 1) return;
      var k = Math.floor(f * DAYS_IN / bd);
      out[k] = (out[k] || 0) + (daily.v[i] || 0);
    });
    return out;
  }
  function seriesOf(st, ex) { return ex[st.key]; }
  function niceStep3(span) { var raw = span / 3, mag = Math.pow(10, Math.floor(Math.log10(raw || 1))), nr = raw / mag; return (nr < 1.5 ? 1 : nr < 3 ? 2 : nr < 7 ? 5 : 10) * mag; }

  // Builds the strips and the pool-chart overlay. geo: { W, ml, pw, x, z0, z1, mt, ph } of the pool chart.
  function buildExtras(m, shown, geo) {
    var frac = H.history.yearFrac, rows = shown.map(function (d) { return { y: d.y, ex: exFor(m.code, d.y) }; });
    var loading = rows.filter(function (r) { return r.ex.loading; }).map(function (r) { return r.y; });
    var ready = rows.filter(function (r) { return !r.ex.loading; });
    var W = geo.W, ml = geo.ml, pw = geo.pw, x = geo.x, z0 = geo.z0, z1 = geo.z1, margin = 3 / 365;
    var spanDays = (z1 - z0) * DAYS_IN, bd = binDays(spanDays, pw, ready.length || 1);
    var series = {}, out = [], ov = '', ovAxis = '', ovKeys = [], vis = {};
    STRIPS.forEach(function (st) {
      if (!stripOn(st)) return;
      var lines = ready.map(function (r) { return { y: r.y, s: seriesOf(st, r.ex) }; }).filter(function (l) { return l.s && l.s.t.length; });
      if (st.pair) series[st.pair] = ready.map(function (r) { return { y: r.y, s: r.ex[st.pair] }; }).filter(function (l) { return l.s && l.s.t.length; });
      if (st.kind === 'bars') lines.forEach(function (l) { l.bins = rainBins(l.s, l.y, bd); });
      series[st.key] = lines;
      var vals = [];
      if (st.kind === 'bars') {
        var k0 = Math.floor(z0 * DAYS_IN / bd), k1 = Math.ceil(z1 * DAYS_IN / bd);
        lines.forEach(function (l) { for (var k = k0; k <= k1; k++) if (l.bins[k] != null) vals.push(l.bins[k]); });
      } else lines.concat(st.pair ? series[st.pair] : []).forEach(function (l) { l.s.t.forEach(function (t, i) { var f = frac(t, l.y); if (f >= z0 && f <= z1) vals.push(l.s.v[i]); }); });
      vis[st.key] = vals;
    });
    // Bars for rain: one group per bin, one bar per year (year colours), standing on baseY.
    function bars(lines, y, baseY) {
      var k0 = Math.floor(z0 * DAYS_IN / bd), k1 = Math.ceil(z1 * DAYS_IN / bd), n = lines.length, h = '';
      for (var k = k0; k <= k1; k++) {
        var xa = x(k * bd / DAYS_IN), xb = x((k + 1) * bd / DAYS_IN), gw = (xb - xa) * 0.86, w = Math.max(1, gw / n - (n > 1 ? 0.6 : 0));
        lines.forEach(function (l, i) {
          var v = l.bins[k];
          if (!v) return;
          var yy = y(v);
          h += '<rect class="py-bar yr-c' + yearSlot(l.y) + '" x="' + (xa + (xb - xa) * 0.07 + i * gw / n).toFixed(1) + '" y="' + yy.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + Math.max(0.5, baseY - yy).toFixed(1) + '"/>';
        });
      }
      return h;
    }
    function lines(ls, y, dash) {
      var h = '';
      ls.forEach(function (l) {
        var p = '', pen = false;
        l.s.t.forEach(function (t, i) { var f = frac(t, l.y); if (f < z0 - margin || f > z1 + margin) { pen = false; return; } p += (pen ? 'L' : 'M') + x(f).toFixed(1) + ' ' + y(l.s.v[i]).toFixed(1); pen = true; });
        h += '<path class="py-line yr-c' + yearSlot(l.y) + '" d="' + p + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : '') + '/>';
      });
      return h;
    }
    function endLabels(ls, y, top, bottom) {
      var items = [];
      ls.forEach(function (l) {
        for (var n = l.s.t.length - 1; n >= 0; n--) { var f = frac(l.s.t[n], l.y); if (f <= z1 && f >= z0) { items.push({ y: y(l.s.v[n]), xe: x(Math.min(1, f)), yr: l.y }); break; } }
      });
      return T.spreadLabels(items, 11, top + 5, bottom - 2).map(function (it) {
        var lx = Math.min(it.xe + 4, ml + pw + 4);
        return '<line class="yr-lead yr-c' + yearSlot(it.yr) + '" x1="' + it.xe.toFixed(1) + '" x2="' + (lx + 2).toFixed(1) + '" y1="' + it.y.toFixed(1) + '" y2="' + it.ly.toFixed(1) + '"/>' +
          '<text class="yr-lab" x="' + (lx + 4).toFixed(1) + '" y="' + (it.ly + 3.5).toFixed(1) + '">' + it.yr + '</text>';
      }).join('');
    }

    // Overlays on the pool chart.
    var gmt = geo.mt, gph = geo.ph, gb = gmt + gph;
    if (ps.extras && ps.overlay.rain && vis.rain && vis.rain.length) {
      var rmax = Math.max.apply(null, vis.rain) || 1, rh = gph * 0.34;
      ov += '<g class="py-ov-rain">' + bars(series.rain, function (v) { return gb - (v / rmax) * rh; }, gb) + '</g>';
      ovAxis += '<text class="py-ax-r" x="' + (ml + pw - 4) + '" y="' + (gb - rh - 3).toFixed(1) + '" text-anchor="end">rain ' + binName(bd).replace(' totals', '') + ', top ' + fmt(rmax, rmax < 1 ? 2 : 1) + ' in</text>';
      ovKeys.push('rain');
    }
    var fk = ['inflow', 'outflow'].filter(function (k) { return ps.extras && ps.overlay[k] && vis[k] && vis[k].length; });
    if (fk.length) {
      var fv = [].concat.apply([], fk.map(function (k) { return vis[k]; })), flo = 0, fhi = Math.max.apply(null, fv) * 1.08 || 1;
      var fy = function (v) { return gmt + (1 - (v - flo) / (fhi - flo)) * gph; }, fstep = niceStep3(fhi - flo);
      for (var v = fstep; v < fhi; v += fstep) ovAxis += '<text class="py-ax-r" x="' + (ml + pw - 4) + '" y="' + (fy(v) - 3).toFixed(1) + '" text-anchor="end">' + fmt(v) + ' cfs</text>';
      fk.forEach(function (k) { var st = STRIPS.filter(function (q) { return q.key === k; })[0]; ov += '<g class="py-ov-flow">' + lines(series[k], fy, st.dash || '2 2') + '</g>'; ovKeys.push(k); });
    }

    // Strips that are not on the pool chart.
    var Hs = 96, mt = 6, mb = 8, ph = Hs - mt - mb;
    var band = groupOn('wq', m.code) ? tempBand(m.code, geo.cy).filter(function (q) { return q.f >= z0 - margin && q.f <= z1 + margin; }) : [];
    STRIPS.forEach(function (st) {
      if (!stripOn(st) || (ps.overlay[st.key] && !st.fixed)) return;
      var ls = series[st.key], vals = vis[st.key].slice();
      if (st.key === 'temp' && vals.length) band.forEach(function (q) { if (q.hi != null) vals.push(q.hi); if (q.lo != null) vals.push(q.lo); });
      var note = st.key === 'outflow' ? (ready[0] && ready[0].ex.outSrc ? ready[0].ex.outSrc + ', daily mean' : '') : st.kind === 'bars' ? binName(bd) + ' · ' + st.note : st.note;
      var head = '<div class="st-head"><b>' + esc(st.label) + '</b> <span class="st-unit">' + st.unit + '</span>' + (note ? '<span class="st-unit">' + esc(note) + '</span>' : '') +
        (st.fixed ? '' : '<button type="button" class="py-move" data-pyup="' + st.key + '" title="Draw ' + esc(st.label.toLowerCase()) + ' on the pool chart">⤒ onto pool chart</button>') + '</div>';
      if (!vals.length) { out.push('<div class="strip py-strip" data-pystrip="' + st.key + '">' + head + '<p class="na st-msg' + (loading.length ? ' loading' : '') + '">' + (st.key === 'gageht' && !(byCode[m.code] && byCode[m.code].gage) ? 'No gage below ' + esc(byCode[m.code].name) + ' (it releases into a pool)' : loading.length ? 'loading ' + loading.join(', ') + '…' : 'no data for these years') + '</p></div>'); return; }
      var lo = st.kind === 'bars' ? 0 : Math.max(st.signed ? -Infinity : 0, Math.min.apply(null, vals)), hi = Math.max.apply(null, vals);
      if (st.signed) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }   // differences: keep the zero line in view
      if (st.kind !== 'bars') lo = st.signed ? lo - (hi - lo) * 0.08 : Math.max(0, lo - (hi - lo) * 0.08);
      hi += (hi - lo) * 0.08 || 1;
      var y = function (v) { return mt + (1 - (v - lo) / (hi - lo)) * ph; }, step = niceStep3(hi - lo), d = step < 0.1 ? 2 : step < 1 ? 1 : 0;
      var svg = '<svg class="st-svg py-svg" viewBox="0 0 ' + W + ' ' + Hs + '" width="100%" height="' + Hs + '" aria-hidden="true"><defs><clipPath id="py-clip-' + st.key + '"><rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '"/></clipPath></defs><g class="axis">';
      for (var v2 = Math.ceil(lo / step) * step; v2 <= hi + 1e-9; v2 += step) svg += '<line x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + y(v2).toFixed(1) + '" y2="' + y(v2).toFixed(1) + '"/><text x="' + (ml - 6) + '" y="' + (y(v2) + 3.5).toFixed(1) + '" text-anchor="end">' + fmt(v2, d) + '</text>';
      var bandSvg = '';
      if (st.key === 'temp') ['lo', 'hi'].forEach(function (k) { var d2 = '', pen = false; band.forEach(function (q) { if (q[k] == null) { pen = false; return; } d2 += (pen ? 'L' : 'M') + x(q.f).toFixed(1) + ' ' + y(q[k]).toFixed(1); pen = true; }); if (d2) bandSvg += '<path class="py-tband" d="' + d2 + '"/>'; });
      svg += '</g><g clip-path="url(#py-clip-' + st.key + ')">' + bandSvg + (st.signed ? '<line class="py-zero" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + y(0).toFixed(1) + '" y2="' + y(0).toFixed(1) + '"/>' : '') + (st.kind === 'bars' ? bars(ls, y, mt + ph) : lines(ls, y, '')) + '</g>' +
        (st.kind === 'bars' ? '' : endLabels(ls, y, mt, mt + ph)) +
        '<line class="st-cursor py-cursor" y1="' + mt + '" y2="' + (mt + ph) + '" style="display:none"/></svg>';
      out.push('<div class="strip py-strip" data-pystrip="' + st.key + '">' + head + svg + '<div class="st-read mono py-read"></div></div>');
    });
    var errs = ready.filter(function (r) { return r.ex.errors && r.ex.errors.length; }).map(function (r) { return r.y + ': ' + r.ex.errors.join('; '); });
    return { html: '<div class="strips py-strips">' + out.join('') + '</div>' + (errs.length ? '<p class="hint yr-notes">' + esc(errs.join(' · ')) + '</p>' : ''),
      series: series, bd: bd, overlay: ov, overlayAxis: ovAxis, ovKeys: ovKeys, loading: loading };
  }
  // Readout value of an extras series at year-fraction f: a flow reading, or the rain bin's total.
  function extraAt(st, l, f, bd) {
    if (st.kind === 'bars') { var v = l.bins && l.bins[Math.floor(f * DAYS_IN / bd)]; return v == null ? null : v; }
    return valueAtFrac(l.s, l.y, f);
  }

  // Value of series s at year-fraction f of year y (nearest reading within 2 days), or null.
  function valueAtFrac(s, y, f) {
    if (!s || !s.t || !s.t.length) return null;
    var a = H.history.pacificMidnight(y, 1, 1), b = H.history.pacificMidnight(y + 1, 1, 1), t = a + f * (b - a);
    var lo = 0, hi = s.t.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (s.t[mid] <= t) lo = mid; else hi = mid; }
    var k = Math.abs(s.t[lo] - t) <= Math.abs(s.t[hi] - t) ? lo : hi;
    return Math.abs(s.t[k] - t) <= 2 * 24 * 3600 * 1000 ? s.v[k] : null;
  }

  // Zoom presets (Pacific calendar months of the reference year; month 13 = next Jan 1).
  var ZOOM_PRESETS = [['all', 'Full year', 1, 13], ['fall', 'Fall drawdown · Oct–Dec', 10, 13], ['refill', 'Refill · Jan–May', 1, 6], ['summer', 'Summer · Jun–Sep', 6, 10]];
  function monthFrac(cy, mo) { return mo >= 13 ? 1 : H.history.yearFrac(H.history.pacificMidnight(cy, mo, 1), cy); }
  function zoomWindow() { if (!ps.zoom) ps.zoom = [0, 1]; return ps.zoom; }
  function setZoom(z) { ps.zoom = T.clampZoom(z[0], z[1]); rerender(); }
  function zoomAction(a) {
    var z = zoomWindow(), cy = thisYear();
    var pre = ZOOM_PRESETS.filter(function (p) { return p[0] === a; })[0];
    if (pre) return setZoom([monthFrac(cy, pre[2]), monthFrac(cy, pre[3])]);
    if (a === 'in') return setZoom(T.zoomBy(z, 0.5));
    if (a === 'out') return setZoom(T.zoomBy(z, 2));
    if (a === 'left') return setZoom(T.panBy(z, -1));
    if (a === 'right') return setZoom(T.panBy(z, 1));
  }
  // "Oct 1 – Dec 31" for a window of the reference year.
  function windowLabel(z, cy) {
    var a = H.history.pacificMidnight(cy, 1, 1), b = H.history.pacificMidnight(cy + 1, 1, 1);
    var d = function (f) { var t = a + f * (b - a); return fShort.format(new Date(t + H.history.pacificOffset(t))); };
    return z[0] <= 0 && z[1] >= 1 ? 'Jan 1 – Dec 31' : d(z[0]) + ' – ' + d(Math.max(z[0], z[1] - 1e-6));
  }

  function renderYears(box, m) {
    var years = selectedYears(), cy = thisYear(), now = Date.now(), z = zoomWindow(), z0 = z[0], z1 = z[1];
    var spanDays = (z1 - z0) * 365, zoomed = z0 > 0 || z1 < 1;
    var W = Math.max(280, Math.floor(box.clientWidth || 600)), Ht = W < 520 ? 260 : 320;
    var chips = '';
    for (var y = cy; y > cy - YEARS_BACK; y--) {
      var on = years.indexOf(y) >= 0, full = !on && years.length >= MAX_YEARS;
      chips += '<button type="button" class="chip small yr-chip" data-tcyear="' + y + '" aria-pressed="' + on + '"' +
        (full ? ' disabled title="Up to ' + MAX_YEARS + ' years at once; deselect one first"' : '') + '>' +
        (on ? '<i class="yr-sw yr-c' + yearSlot(y) + '" aria-hidden="true"></i>' : '') + y + '</button>';
    }
    var head = '<h4 class="tc-h4 py-title">Past years, ' + esc(m.p.name) + ' <span class="hint">pool elevation by calendar year; pick up to ' + MAX_YEARS + '</span></h4>' +
      '<div class="tc-chips yr-chips" role="group" aria-label="Years to compare (up to ' + MAX_YEARS + ')">' + chips + '</div>';
    var zbtn = function (a, label, title, dis) { return '<button type="button" class="btn yr-zb" data-tczoom="' + a + '" title="' + title + '" aria-label="' + title + '"' + (dis ? ' disabled' : '') + '>' + label + '</button>'; };
    var bandChips = '<div class="tc-chips py-band" role="group" aria-label="Grey band source"><span class="tl-h">Grey band</span>' +
      '<button type="button" class="chip small" data-pyband="usace" aria-pressed="' + (ps.band === 'usace') + '" title="USACE published daily statistics, 30 years thru 2023">USACE 30-yr (published)</button>' +
      '<button type="button" class="chip small" data-pyband="record" aria-pressed="' + (ps.band === 'record') + '" title="Percentiles from this lake’s daily record, ' + (cy - YEARS_BACK + 1) + '–' + (cy - 1) + ', pooling ±7 days">Lake record ' + (cy - YEARS_BACK + 1) + '–' + (cy - 1) + ' (derived)</button></div>';
    head += bandChips;
    head += '<div class="tc-chips py-band" role="group" aria-label="Below the chart"><span class="tl-h">Below chart</span>' +
      '<button type="button" class="chip small" data-pyextras aria-pressed="' + ps.extras + '" title="Inflow, outflow and basin rain for the same years">Inflow · outflow · rain</button>' +
      '<button type="button" class="chip small" data-pygroup="wq" aria-pressed="' + ps.wq + '" title="Water temperature (with its target) and gage height below the dam">Water temp · gage height</button>' +
      (groupFor('turb', m.code) ? '<button type="button" class="chip small" data-pygroup="turb" aria-pressed="' + ps.turb + '" title="Turbidity below the dam, daily median">Turbidity</button>' : '') +
      (groupFor('oest', m.code) ? '<button type="button" class="chip small" data-pygroup="oest" aria-pressed="' + ps.oest + '" title="' + (m.code === 'LOP' ? 'Release: USACE vs estimate' : 'Inflow: USACE vs estimate') + '">' + (m.code === 'LOP' ? 'Release est.' : 'Inflow est.') + '</button>' : '') +
      (groupFor('swe', m.code) ? '<button type="button" class="chip small" data-pygroup="swe" aria-pressed="' + ps.swe + '" title="Snow water equivalent, SNOTEL basin mean">Snowpack</button>' : '') + '</div>';
    var zoomBar = '<div class="yr-zoom" role="group" aria-label="Zoom the chart">' +
      zbtn('out', '−', 'Zoom out', !zoomed) + zbtn('in', '+', 'Zoom in', z1 - z0 <= T.MIN_SPAN + 1e-9) + zbtn('left', '◀', 'Earlier', z0 <= 0) + zbtn('right', '▶', 'Later', z1 >= 1) +
      '<span class="yr-presets">' + ZOOM_PRESETS.map(function (p) {
        var pz = [monthFrac(cy, p[2]), monthFrac(cy, p[3])], cur = Math.abs(pz[0] - z0) < 1e-6 && Math.abs(pz[1] - z1) < 1e-6;
        return '<button type="button" class="chip small" data-tczoom="' + p[0] + '" aria-pressed="' + cur + '">' + p[1] + '</button>';
      }).join('') + '</span>' +
      '<span class="yr-window mono">' + windowLabel(z, cy) + '</span></div>';

    var data = years.map(function (y) { return { y: y, r: yearFor(m.code, y) }; });
    var loading = data.filter(function (d) { return d.r.loading; }).map(function (d) { return d.y; });
    var shown = data.filter(function (d) { return !d.r.loading && d.r.pool && d.r.pool.t.length; });
    if (!shown.length) {
      box.innerHTML = head + '<p class="na' + (loading.length ? ' loading' : '') + '">' + (loading.length ? 'Loading ' + loading.join(', ') + '…' : 'No pool history returned for the selected years.') + '</p>' + yearErrors(data);
      return;
    }

    var frac = H.history.yearFrac, margin = 3 / 365;
    var inWin = function (f) { return f >= z0 - margin && f <= z1 + margin; };
    // Reference context: the 30-yr statistics bands for this calendar year (DERIVED, published CWMS levels).
    var lv = m.lv, ser = {};
    ['statsMin', 'statsP05', 'statsP25', 'statsAve', 'statsP75', 'statsP95', 'statsMax'].forEach(function (k) {
      ser[k] = (lv ? T.annualSeries(LV.pick(lv, LV.IDS[k], now), cy) : []).filter(function (p) { return p[1] != null; }).map(function (p) { return [frac(p[0], cy), p[1]]; });
    });
    // Band source: USACE published 30-yr statistics, or percentiles derived from this lake's own
    // daily record for the years offered here (smooth, ±7-day pooling; DERIVED).
    var recFrom = cy - YEARS_BACK + 1, recTo = cy - 1, recNote = '';
    if (ps.band === 'record') {
      var rec = ps.derived[m.code];
      if (!rec) {
        var got = [], pending = 0;
        for (var ry = recFrom; ry <= recTo; ry++) {
          var rd = yearFor(m.code, ry);
          if (rd.loading) pending++;
          else if (rd.pool && rd.pool.t.length) got.push(rd);
        }
        if (!pending) {
          rec = ps.derived[m.code] = {
            n: got.length, src: got.length ? got[got.length - 1].src : '',
            ser: T.derivedBands(got.map(function (r) { return r.pool.t.map(function (t, i) { return [frac(t, r.year), r.pool.v[i]]; }); }), 7, 5)
          };
        } else recNote = 'loading lake record ' + (recTo - recFrom + 1 - pending) + '/' + (recTo - recFrom + 1) + '…';
      }
      ser = rec ? rec.ser : { statsMin: [], statsP05: [], statsP25: [], statsAve: [], statsP75: [], statsP95: [], statsMax: [] };
    }
    var bandName = ps.band === 'record' ? 'Lake record ' + recFrom + '–' + recTo : '30-yr';
    var hasStats = ser.statsAve.length > 0 && m.stats !== false;
    // Check: where the selected years' daily readings fall against the published 30-yr band.
    var checks = {}, allPts = [];
    if (ser.statsP05.length && ser.statsP95.length) shown.forEach(function (d) {
      var pts = d.r.pool.t.map(function (t, i) { return [frac(t, d.y), d.r.pool.v[i]]; }).filter(function (p) { return p[0] >= 0 && p[0] <= 1; });
      checks[d.y] = T.bandCheck(pts, ser.statsP05, ser.statsP95, ser.statsAve);
      allPts = allPts.concat(pts);
    });
    var allCheck = allPts.length ? T.bandCheck(allPts, ser.statsP05, ser.statsP95, ser.statsAve) : null;
    var pct = function (x) { return x == null ? '—' : Math.round(x * 100) + '%'; };

    // Elevation axis fits only what is inside the zoom window.
    var vals = [];
    shown.forEach(function (d) {
      d.r.pool.t.forEach(function (t, i) { var f = frac(t, d.y); if (f >= z0 && f <= z1) vals.push(d.r.pool.v[i]); });
      if (d.r.rule) d.r.rule.t.forEach(function (t, i) { var f = frac(t, d.y); if (f >= z0 && f < 1 && f <= z1) vals.push(d.r.rule.v[i]); });
    });
    var poolVals = vals.length;
    // Bands do not stretch the axis (their extremes can be decided by one unusual year); they are clipped.
    var lvls = m.levels || [];
    lvls.forEach(function (l) { vals.push(l.v); });
    if (!vals.length) vals = [0, 1];
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), pad = (hi - lo) * 0.08 || 0.5;
    lo -= pad; hi += pad;
    var ml = 54, mr = W < 520 ? 40 : 52, mt = 10, mb = 24, pw = W - ml - mr, ph = Ht - mt - mb;
    var x = function (f) { return ml + ((f - z0) / (z1 - z0)) * pw; }, yv = function (v) { return mt + (1 - (v - lo) / (hi - lo)) * ph; };
    var ex = ps.extras || GROUPS.some(function (g) { return groupOn(g, m.code); }) ? buildExtras(m, shown, { W: W, ml: ml, pw: pw, x: x, z0: z0, z1: z1, mt: mt, ph: ph, cy: cy }) : null;
    // Pool readings at 24:00 Dec 31 sit at f = 1 and belong to that year; a rule-curve value stamped
    // at the next Jan 1 midnight does not, so rule curves stop before f = 1.
    var path = function (s, yr, isRule) {
      var d = '', pen = false, prev = null;
      s.t.forEach(function (t, i) {
        var f = frac(t, yr);
        if (f < 0 || f > 1 || (isRule && f >= 1) || !inWin(f)) { pen = false; return; }
        if (prev != null && t - prev > 3 * 24 * 3600 * 1000) pen = false;   // gap in record
        d += (pen ? 'L' : 'M') + x(f).toFixed(1) + ' ' + yv(s.v[i]).toFixed(1); pen = true; prev = t;
      });
      return d;
    };
    var band = function (a, b) {
      var top = a.filter(function (p) { return inWin(p[0]); }), bot = b.filter(function (p) { return inWin(p[0]); }).reverse();
      if (!top.length || !bot.length) return '';
      return 'M' + top.map(function (p) { return x(p[0]).toFixed(1) + ' ' + yv(p[1]).toFixed(1); }).join('L') + 'L' + bot.map(function (p) { return x(p[0]).toFixed(1) + ' ' + yv(p[1]).toFixed(1); }).join('L') + 'Z';
    };

    var s = '<svg class="annual yr-svg" viewBox="0 0 ' + W + ' ' + Ht + '" width="100%" height="' + Ht + '" role="img" aria-label="' + esc(m.p.name + ' pool elevation for ' + years.join(', ') + ', ' + windowLabel(z, cy)) + '">';
    s += '<defs><clipPath id="yr-clip"><rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '"/></clipPath></defs>';
    var step = T.niceStep(hi - lo), dec = step < 0.1 ? 2 : step < 1 ? 1 : 0;
    for (var v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      s += '<line class="an-grid" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + yv(v).toFixed(1) + '" y2="' + yv(v).toFixed(1) + '"/>' +
        '<text class="an-lab" x="' + (ml - 6) + '" y="' + (yv(v) + 3.5).toFixed(1) + '" text-anchor="end">' + fmt(v, dec) + '</text>';
    }
    if (spanDays > 120) {
      // Month columns; each month name zooms to that month.
      for (var mo = 1; mo <= 12; mo++) {
        var f0 = monthFrac(cy, mo), f1 = monthFrac(cy, mo + 1);
        if (f1 <= z0 || f0 >= z1) continue;
        if (f0 >= z0) s += '<line class="an-grid" x1="' + x(f0).toFixed(1) + '" x2="' + x(f0).toFixed(1) + '" y1="' + mt + '" y2="' + (mt + ph) + '"/>';
        var cx = x((Math.max(f0, z0) + Math.min(f1, z1)) / 2);
        s += '<text class="an-lab yr-mlab" data-tcmonth="' + mo + '" x="' + cx.toFixed(1) + '" y="' + (Ht - 7) + '" text-anchor="middle"><title>Zoom to ' + MNAMES[mo - 1] + '</title>' + (W < 520 && spanDays > 250 ? 'JFMAMJJASOND'[mo - 1] : MNAMES[mo - 1]) + '</text>';
      }
    } else {
      var dstep = T.dayTickStep(spanDays, pw, W < 520 ? 52 : 46);
      for (var k = 0; k < 367; k++) {
        var tk = H.history.pacificMidnight(cy, 1, 1 + k), fk = frac(tk, cy);
        if (fk > z1) break;
        if (fk < z0) continue;
        var dt = new Date(Date.UTC(cy, 0, 1 + k, 12)), dom = dt.getUTCDate(), first = dom === 1;
        if (!first && (dstep >= 7 ? (dom - 1) % dstep !== 0 || dom > 29 : (dom - 1) % dstep !== 0)) continue;
        s += '<line class="an-grid" x1="' + x(fk).toFixed(1) + '" x2="' + x(fk).toFixed(1) + '" y1="' + mt + '" y2="' + (mt + ph) + '"' + (first ? '' : ' style="opacity:.45"') + '/>' +
          '<text class="an-lab' + (first ? ' yr-mlab' : '') + '"' + (first ? ' data-tcmonth="' + (dt.getUTCMonth() + 1) + '"' : '') + ' x="' + x(fk).toFixed(1) + '" y="' + (Ht - 7) + '" text-anchor="middle">' + fShort.format(dt) + '</text>';
      }
    }
    s += '<g clip-path="url(#yr-clip)">';
    if (hasStats) {
      s += '<path class="an-p95" d="' + band(ser.statsP95, ser.statsP05) + '"/><path class="an-p75" d="' + band(ser.statsP75, ser.statsP25) + '"/>';
      // Lowest / highest on record for each day (published with the stats): shows where p05/p95 sit relative to the extremes.
      var line = function (arr) { var d = '', pen = false; arr.forEach(function (p) { if (!inWin(p[0])) { pen = false; return; } d += (pen ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + yv(p[1]).toFixed(1); pen = true; }); return d; };
      if (ser.statsMin && ser.statsMin.length) s += '<path class="an-minmax" d="' + line(ser.statsMin) + '"/>';
      if (ser.statsMax && ser.statsMax.length) s += '<path class="an-minmax" d="' + line(ser.statsMax) + '"/>';
    }
    lvls.forEach(function (l) { s += '<line class="lvl-line lvl-' + l.key + '" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + yv(l.v).toFixed(1) + '" y2="' + yv(l.v).toFixed(1) + '"/><text class="lvl-lab" x="' + (ml + 4) + '" y="' + (yv(l.v) - 3).toFixed(1) + '">' + esc(l.label) + ' ' + fmt(l.v, 1) + '</text>'; });
    if (ex && ex.overlay) s += ex.overlay;
    shown.forEach(function (d) { if (d.r.rule && d.r.rule.t.length) s += '<path class="yr-rule yr-c' + yearSlot(d.y) + '" d="' + path(d.r.rule, d.y, true) + '"/>'; });
    shown.forEach(function (d) { s += '<path class="yr-pool yr-c' + yearSlot(d.y) + '" d="' + path(d.r.pool, d.y) + '"/>'; });
    if (spanDays <= 60) {
      // Zoomed in: mark each reading so individual daily values are visible.
      shown.forEach(function (d) {
        var dots = '';
        d.r.pool.t.forEach(function (t, i) { var f = frac(t, d.y); if (f >= z0 && f <= z1) dots += '<circle cx="' + x(f).toFixed(1) + '" cy="' + yv(d.r.pool.v[i]).toFixed(1) + '" r="3"/>'; });
        s += '<g class="yr-dots yr-c' + yearSlot(d.y) + '">' + dots + '</g>';
      });
    }
    s += '</g>';
    if (ex && ex.overlayAxis) s += ex.overlayAxis;
    // Direct labels at each line's last reading inside the window, spread so they never overlap.
    var items = [];
    shown.forEach(function (d) {
      for (var n = d.r.pool.t.length - 1; n >= 0; n--) {
        var f = frac(d.r.pool.t[n], d.y);
        if (f <= z1 && f >= z0) { items.push({ y: yv(d.r.pool.v[n]), xe: x(Math.min(1, f)), yr: d.y }); break; }
      }
    });
    T.spreadLabels(items, 12, mt + 6, mt + ph - 2).forEach(function (it) {
      var lx = Math.min(it.xe + 4, ml + pw + 4);
      s += '<line class="yr-lead yr-c' + yearSlot(it.yr) + '" x1="' + it.xe.toFixed(1) + '" x2="' + (lx + 2).toFixed(1) + '" y1="' + it.y.toFixed(1) + '" y2="' + it.ly.toFixed(1) + '"/>' +
        '<text class="yr-lab" x="' + (lx + 4).toFixed(1) + '" y="' + (it.ly + 3.5).toFixed(1) + '">' + it.yr + '</text>';
    });
    if (!poolVals) s += '<text class="an-lab" x="' + (ml + pw / 2) + '" y="' + (mt + ph / 2) + '" text-anchor="middle">No readings in this window for the selected years</text>';
    s += '<g class="yr-cross" style="display:none"><line class="yr-cross-line" y1="' + mt + '" y2="' + (mt + ph) + '"/></g>';
    s += '<rect class="yr-sel" x="0" y="' + mt + '" width="0" height="' + ph + '" style="display:none"/>';
    s += '<rect class="yr-hit" x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '" fill="transparent"/>';
    s += '</svg>';

    wyLoad();
    var wyOf = function (y) { var w = wyYears && wyYears[y]; return w && w.designation ? ' · <span class="py-wy' + (w.designation === 'insufficient' || w.designation === 'deficit' ? ' dry' : '') + '" title="Water supply ' + y + ' (mid-May storage, approx.)">' + esc(w.designation) + '</span>' : ''; };
    var leg = shown.map(function (d) { return '<span><i class="yr-key yr-c' + yearSlot(d.y) + '"></i>' + d.y + wyOf(d.y) + '</span>'; });
    leg.push('<span><i class="yr-key-rule"></i>dashed: that year’s rule curve</span>');
    if (hasStats) leg.push('<span><i class="lg-p95"></i>' + bandName + ' p05–p95</span><span><i class="lg-p75"></i>p25–p75</span>' + (ser.statsMin && ser.statsMin.length ? '<span><i class="lg-minmax"></i>min / max on record</span>' : ''));
    if (recNote) leg.push('<span class="na loading">' + recNote + '</span>');
    if (lvls.length) leg.push('<span><i class="lg-lvl"></i>level lines (CWMS)</span>');
    if (loading.length) leg.push('<span class="na loading">loading ' + loading.join(', ') + '…</span>');

    var rows = data.map(function (d) {
      if (d.r.loading) return '<tr><td>' + d.y + '</td><td colspan="4" class="na">loading…</td></tr>';
      var sm = H.history.yearSummary(d.r.pool, d.y);
      if (!sm) return '<tr><td>' + d.y + '</td><td colspan="4" class="na">' + esc(d.r.error || 'no pool data') + '</td></tr>';
      var day = function (t) { return fShort.format(new Date(t - 12 * 3600 * 1000 + (H.history.pacificOffset(t)))); };
      return '<tr><td><i class="yr-key yr-c' + yearSlot(d.y) + '"></i> ' + d.y + (d.y === cy ? ' (to date)' : '') + '</td><td>' + fmt(sm.min, 2) + ' · ' + day(sm.minT) + '</td><td>' + fmt(sm.max, 2) + ' · ' + day(sm.maxT) + '</td>' +
        '<td>' + (sm.fallMean == null ? '—' : fmt(sm.fallMean, 2)) + '</td>' +
        '<td>' + (checks[d.y] && checks[d.y].n ? pct(checks[d.y].inside) + ' · ' + pct(checks[d.y].below) + ' · ' + pct(checks[d.y].above) + (checks[d.y].medianVsMean == null ? '' : ' · ' + (checks[d.y].medianVsMean >= 0 ? '+' : '−') + fmt(Math.abs(checks[d.y].medianVsMean), 1) + ' ft') : '—') + '</td>' +
        '<td class="yr-src">' + (H.linkSources ? H.linkSources(d.r.src || '') : esc(d.r.src || '')) + '</td></tr>';
    }).join('');
    var checkLine = allCheck && allCheck.n ? '<p class="py-check">Selected years vs the ' + (ps.band === 'record' ? 'lake-record' : '30-yr') + ' band (' + fmt(allCheck.n) + ' daily readings): ' +
      '<b>' + pct(allCheck.inside) + '</b> inside p05–p95 · ' + pct(allCheck.below) + ' below · ' + pct(allCheck.above) + ' above' +
      (allCheck.medianVsMean == null ? '' : ' · median ' + (allCheck.medianVsMean >= 0 ? '+' : '−') + fmt(Math.abs(allCheck.medianVsMean), 1) + ' ft vs the ' + (ps.band === 'record' ? 'band' : '30-yr') + ' mean') +
      '.</p>' : '';
    var table = '<details class="table-view"><summary>Year summary table</summary><div class="table-scroll"><table><thead><tr><th>Year</th><th>Lowest pool (ft) · date</th><th>Highest pool (ft) · date</th><th>Mean Nov 15–Dec 15 (ft)</th><th title="Share of that year’s daily readings inside / below / above the USACE 30-yr p05–p95 band, and the median difference from the 30-yr mean">vs 30-yr band: inside · below · above · median vs mean</th><th>Source</th></tr></thead><tbody>' + rows + '</tbody></table></div></details>';

    var ovChips = ex ? ex.ovKeys.map(function (k) { var st = STRIPS.filter(function (q) { return q.key === k; })[0]; return '<span class="py-ovkey"><i class="py-ovi py-ovi-' + k + '"></i>' + esc(st.label) + ' <button type="button" class="py-move" data-pydown="' + k + '" title="Move ' + esc(st.label.toLowerCase()) + ' back to its own chart below">⤓ detach</button></span>'; }).join('') : '';
    var poolHead = '<div class="st-head py-head"><b>Pool elevation</b> <span class="st-unit">ft</span>' + ovChips + '</div>';
    box.innerHTML = head + zoomBar + '<div class="yr-wrap">' + poolHead + s + '<div class="tooltip mono yr-tip" hidden></div></div>' + (ex ? ex.html : '') +
      '<p class="hint yr-howto">Drag across the chart to zoom in · tap a month name to zoom to that month · double-click to zoom out.</p>' +
      '<div class="an-legend">' + leg.join('') + '</div>' + checkLine + table +
      '<p class="hint">Each year is drawn on the same calendar axis. Pool: USGS daily lake elevation (24:00) at the project’s lake gage where one exists, otherwise USACE CWMS as 6-hour means. Rule curve: CWMS ' + esc(m.p.series.rule.name) + ' for that year, where published. Grey band: ' + (ps.band === 'record' ? 'percentiles DERIVED by this site from the lake record ' + (cy - YEARS_BACK + 1) + '–' + (cy - 1) + ' (each day pools ±7 days of every year, so it is smooth)' : 'USACE published 30-yr daily statistics thru 2023 (each day ranked on its own, so its edges follow the one or two most extreme years and can look jagged)') + '; bands are clipped to the chart, the axis follows the lines. ' + 'Provisional data. Hover or tap the chart for values.</p>' + yearErrors(data);
    bindYearChart(box, shown, { ml: ml, pw: pw, W: W, cy: cy, z0: z0, z1: z1, ser: hasStats ? ser : null, bandName: bandName, ex: ex ? ex.series : null, bd: ex ? ex.bd : 1 });
  }

  function yearErrors(data) {
    var notes = data.filter(function (d) { return !d.r.loading && (d.r.note || d.r.ruleError || d.r.error); }).map(function (d) {
      return d.y + ': ' + [d.r.error, d.r.note, d.r.ruleError ? 'rule curve unavailable (' + d.r.ruleError + ')' : null].filter(Boolean).join(' ');
    });
    return notes.length ? '<p class="hint yr-notes">' + esc(notes.join(' · ')) + '</p>' : '';
  }

  // Hover/tap readout, drag-to-zoom (horizontal drags; vertical swipes still scroll the page), double-click to zoom out.
  function bindYearChart(box, shown, g) {
    var svg = box.querySelector('.yr-svg'), tip = box.querySelector('.yr-tip'), cross = box.querySelector('.yr-cross'), line = box.querySelector('.yr-cross-line'), sel = box.querySelector('.yr-sel');
    if (!svg) return;
    var a = H.history.pacificMidnight(g.cy, 1, 1), b = H.history.pacificMidnight(g.cy + 1, 1, 1);
    var pxOf = function (ev) { var r = svg.getBoundingClientRect(); return (ev.clientX - r.left) * (g.W / r.width); };
    var fOf = function (px) { return g.z0 + ((px - g.ml) / g.pw) * (g.z1 - g.z0); };
    var drag = null;
    var strips = box.querySelectorAll('.py-strip');
    var syncStrips = function (px, f) {
      strips.forEach(function (el) {
        var cur = el.querySelector('.py-cursor'), rd = el.querySelector('.py-read'), key = el.getAttribute('data-pystrip');
        if (!cur || !rd) return;
        if (px == null) { cur.style.display = 'none'; rd.innerHTML = ''; return; }
        cur.setAttribute('x1', px.toFixed(1)); cur.setAttribute('x2', px.toFixed(1)); cur.style.display = '';
        var st = STRIPS.filter(function (q) { return q.key === key; })[0], lines = (g.ex && g.ex[key]) || [];
        rd.innerHTML = lines.map(function (l) { var v = extraAt(st, l, f, g.bd); return '<span><i class="yr-key yr-c' + yearSlot(l.y) + '"></i><span class="rd-lab">' + l.y + '</span> <b class="rd-v">' + (v == null ? '—' : fmt(v, st.dec) + ' ' + st.unit) + '</b></span>'; }).join('<br>');
        var sv = el.querySelector('svg'), sr = sv.getBoundingClientRect(), er = el.getBoundingClientRect(), k = sr.width / g.W, x0 = (sr.left - er.left) + px * k;
        rd.style.top = Math.round(sr.top - er.top + 2) + 'px'; rd.style.right = 'auto';
        var w = rd.offsetWidth, left = x0 + 12; if (left + w > er.width - 4) left = x0 - w - 12;
        rd.style.left = Math.max(4, Math.round(left)) + 'px';
      });
    };
    var hide = function () { cross.style.display = 'none'; tip.hidden = true; syncStrips(null); };
    var show = function (ev) {
      var px = pxOf(ev), f = fOf(px);
      if (px < g.ml || px > g.ml + g.pw) { hide(); return; }
      syncStrips(px, f);
      line.setAttribute('x1', px.toFixed(1)); line.setAttribute('x2', px.toFixed(1)); cross.style.display = '';
      var refT = a + f * (b - a);
      var lines = shown.map(function (d) {
        var v = valueAtFrac(d.r.pool, d.y, f), rv = valueAtFrac(d.r.rule, d.y, f);
        var ovx = '';
        if (g.ex) STRIPS.forEach(function (st) {
          if (!ps.overlay[st.key] || st.fixed || !stripOn(st)) return;
          var l = (g.ex[st.key] || []).filter(function (q) { return q.y === d.y; })[0], xv = l ? extraAt(st, l, f, g.bd) : null;
          ovx += ' · <span class="rd-lab">' + (st.key === 'rain' ? 'rain' : st.key === 'inflow' ? 'in' : 'out') + '</span> ' + (xv == null ? '—' : fmt(xv, st.dec) + (st.key === 'rain' ? ' in' : ''));
        });
        return '<span><i class="yr-key yr-c' + yearSlot(d.y) + '"></i>' + d.y + ': <b>' + (v == null ? '—' : fmt(v, 2) + ' ft') + '</b>' + (rv == null ? '' : ' · <span class="rd-lab">rule</span> ' + fmt(rv, 2)) + ovx + '</span>';
      });
      var bv = function (k) { var arr = g.ser && g.ser[k]; if (!arr || !arr.length) return null; var best = arr[0]; arr.forEach(function (p) { if (Math.abs(p[0] - f) < Math.abs(best[0] - f)) best = p; }); return Math.abs(best[0] - f) <= 1.5 / 365 ? best[1] : null; };
      if (g.ser && bv('statsP05') != null) {
        var parts = [['min', 'statsMin'], ['p05', 'statsP05'], ['mean', 'statsAve'], ['p95', 'statsP95'], ['max', 'statsMax']].filter(function (q) { return bv(q[1]) != null; })
          .map(function (q) { return q[0] + ' ' + fmt(bv(q[1]), 1); });
        lines.push('<span class="yr-tip-band">' + esc(g.bandName) + ': ' + parts.join(' · ') + '</span>');
      }
      tip.innerHTML = '<b>' + fShort.format(new Date(refT + H.history.pacificOffset(refT))) + '</b><br>' + lines.join('<br>');
      tip.hidden = false;
      var bx = box.querySelector('.yr-wrap').getBoundingClientRect(), left = ev.clientX - bx.left + 12;
      if (left + tip.offsetWidth > bx.width) left = ev.clientX - bx.left - tip.offsetWidth - 12;
      tip.style.left = Math.max(0, left) + 'px'; tip.style.top = '30px';
    };
    svg.addEventListener('pointerdown', function (ev) {
      var px = pxOf(ev);
      if (px < g.ml || px > g.ml + g.pw) return;
      drag = { x0: px, id: ev.pointerId, moved: false };
      show(ev);
    });
    svg.addEventListener('pointermove', function (ev) {
      show(ev);
      if (!drag || ev.pointerId !== drag.id) return;
      var px = Math.max(g.ml, Math.min(g.ml + g.pw, pxOf(ev)));
      if (!drag.moved && Math.abs(px - drag.x0) > 8) { drag.moved = true; try { svg.setPointerCapture(drag.id); } catch (e) { /* ignore */ } }
      if (drag.moved) { sel.setAttribute('x', Math.min(px, drag.x0).toFixed(1)); sel.setAttribute('width', Math.abs(px - drag.x0).toFixed(1)); sel.style.display = ''; }
    });
    var end = function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var d = drag; drag = null; sel.style.display = 'none';
      if (!d.moved) return;
      var px = Math.max(g.ml, Math.min(g.ml + g.pw, pxOf(ev)));
      setZoom([fOf(Math.min(px, d.x0)), fOf(Math.max(px, d.x0))]);
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', function () { drag = null; sel.style.display = 'none'; hide(); });
    svg.addEventListener('pointerleave', function () { if (!drag) hide(); });
    svg.addEventListener('dblclick', function (ev) { ev.preventDefault(); setZoom(T.zoomBy([g.z0, g.z1], 2.5, fOf(pxOf(ev)))); });
    // Hovering a strip moves the same cursor (no drag-zoom there, so the page still scrolls on phones).
    strips.forEach(function (el) {
      var sv = el.querySelector('svg');
      if (!sv) return;
      var spx = function (ev) { var r = sv.getBoundingClientRect(); return (ev.clientX - r.left) * (g.W / r.width); };
      sv.addEventListener('pointermove', function (ev) { var px = spx(ev); if (px < g.ml || px > g.ml + g.pw) { hide(); return; } line.setAttribute('x1', px.toFixed(1)); line.setAttribute('x2', px.toFixed(1)); cross.style.display = ''; syncStrips(px, fOf(px)); });
      sv.addEventListener('pointerleave', hide);
    });
  }

  function bind(box) {
    if (box._pyBound) return;
    box._pyBound = true;
    box.addEventListener('click', function (ev) {
      var zb = ev.target.closest('[data-tczoom]');
      if (zb && !zb.disabled) { zoomAction(zb.getAttribute('data-tczoom')); return; }
      var mb = ev.target.closest('[data-tcmonth]');
      if (mb) { var mo = +mb.getAttribute('data-tcmonth'), cyy = thisYear(); setZoom([monthFrac(cyy, mo), monthFrac(cyy, mo + 1)]); return; }
      var yb = ev.target.closest('[data-tcyear]');
      if (yb && !yb.disabled) { toggleYear(+yb.getAttribute('data-tcyear')); return; }
      var ub = ev.target.closest('[data-pyup]');
      if (ub) { setOverlay(ub.getAttribute('data-pyup'), true); return; }
      var db = ev.target.closest('[data-pydown]');
      if (db) { setOverlay(db.getAttribute('data-pydown'), false); return; }
      var xb = ev.target.closest('[data-pyextras]');
      if (xb) { ps.extras = !ps.extras; try { localStorage.setItem('wvhd:py-extras', ps.extras ? '1' : '0'); } catch (e) { /* storage blocked */ } rerender(); return; }
      var wb = ev.target.closest('[data-pygroup]');
      if (wb) { var g = wb.getAttribute('data-pygroup'); ps[g] = !ps[g]; try { localStorage.setItem('wvhd:py-' + g, ps[g] ? '1' : '0'); } catch (e) { /* storage blocked */ } rerender(); return; }
      var bb = ev.target.closest('[data-pyband]');
      if (bb) { ps.band = bb.getAttribute('data-pyband'); rerender(); }
    });
  }

  H.pastYears = {
    MAX_YEARS: MAX_YEARS,
    render: function (box, m, again) { ps.code = m.code; ps.rerender = again; bind(box); renderYears(box, m); }
  };
})(typeof self !== 'undefined' ? self : this);
