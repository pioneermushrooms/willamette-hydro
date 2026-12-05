/*
 * Water temperature against the 2025 Oregon TMDL surrogate (js/temptargets.js SURROGATE / surrogate()): the release
 * 7DADM just below a dam vs the inflow 7DADM (upstream gauges) + the dam's allowance, within its season.
 *   TMDL_ONLY            dams whose only target is the TMDL (no BiOp / USACE band): HCR LOP DEX COT DOR BLU FRN GPR
 *   sitesFromSeries(m)   { site: { tempC, flow } } series -> { site: { tmax: { day: °C }, q: { day: cfs } } }
 *   mergeSites(a, b)     day maps of b over a
 *   latest(code, sites, t) the surrogate on the newest day (today or the day before) with all 7DADMs, or null
 *   band(code, sites, start, end) -> { segs: [{ t0, t1, lo: null, hi: °F }], metric, src } (inflow 7DADM + allowance)
 *   surText(r) / critText(c, crit, site) short tooltip lines
 * Browser: window.HYDRO.tempSurrogate. Node: module.exports (check.js).
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./temptargets.js') : null);
  if (node) module.exports = api;
  else root.HYDRO.tempSurrogate = api;
})(typeof self !== 'undefined' ? self : this, function (TTN) {
  'use strict';
  var DAY = 864e5, PST = 8 * 3600e3;
  function TT() { return TTN || (typeof self !== 'undefined' && self.HYDRO && self.HYDRO.tempTargets); }
  var TMDL_ONLY = ['HCR', 'LOP', 'DEX', 'COT', 'DOR', 'BLU', 'FRN', 'GPR'];
  var SRC = 'ODEQ 2025 TMDL';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function cToF(c) { return c * 9 / 5 + 32; }
  function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
  function signed(x) { return (x > 0.05 ? '+' : x < -0.05 ? '−' : '±') + f1(Math.abs(x)); }
  function mmdd(s) { var m = /^(\d\d)-(\d\d)$/.exec(s || ''); return m ? MON[+m[1] - 1] + ' ' + +m[2] : s; }
  function dayKey(t) { return new Date(t - PST).toISOString().slice(0, 10); }

  // Daily max temperature and mean flow per Pacific day from live series (full days as dailyStats; the newest day
  // counts with its readings so far, so the 7DADM is there from the start of the day).
  function sitesFromSeries(m) {
    var out = {}, tt = TT();
    Object.keys(m || {}).forEach(function (site) {
      var x = m[site] || {}, o = { tmax: {}, q: {} };
      var dt = tt.dailyStats(x.tempC), dq = tt.dailyStats(x.flow);
      Object.keys(dt).forEach(function (k) { o.tmax[k] = dt[k].max; });
      Object.keys(dq).forEach(function (k) { o.q[k] = dq[k].mean; });
      [[x.tempC, o.tmax, 'max'], [x.flow, o.q, 'mean']].forEach(function (a) {
        var s = a[0];
        if (!s || !s.t || !s.t.length) return;
        var k = dayKey(s.t[s.t.length - 1]), mx = -Infinity, sum = 0, n = 0;
        if (a[1][k] != null) return;
        for (var i = s.t.length - 1; i >= 0 && dayKey(s.t[i]) === k; i--) if (s.v[i] != null && isFinite(s.v[i])) { mx = Math.max(mx, s.v[i]); sum += s.v[i]; n++; }
        if (n) a[1][k] = a[2] === 'max' ? mx : sum / n;
      });
      out[site] = o;
    });
    return out;
  }
  function mergeSites(a, b) {
    var out = {};
    [a || {}, b || {}].forEach(function (src) {
      Object.keys(src).forEach(function (s) {
        var o = out[s] || (out[s] = { tmax: {}, q: {} });
        ['tmax', 'q'].forEach(function (k) { var m = src[s][k] || {}; Object.keys(m).forEach(function (d) { if (m[d] != null) o[k][d] = m[d]; }); });
      });
    });
    return out;
  }

  // Newest day (the day containing t, else the day before) with a result; { season: false } out of season.
  function latest(code, sites, t) {
    var tt = TT(), k0 = dayKey(t), k1 = dayKey(t - DAY), r = tt.surrogate(code, k0, sites);
    if (r && r.season === false) return r;
    return r || tt.surrogate(code, k1, sites);
  }

  // The dashed target line on the water-temperature strip: inflow 7DADM + allowance, one value per day, °F.
  function band(code, sites, start, end) {
    var tt = TT(), segs = [];
    for (var d = Math.floor((start - PST) / DAY) * DAY + PST; d < end; d += DAY) {
      var r = tt.surrogate(code, dayKey(d + DAY / 2), sites);
      if (!r || !r.season) continue;
      var hi = cToF(r.inflow + (r.hua || 0)), a = Math.max(d, start), b = Math.min(d + DAY, end), last = segs[segs.length - 1];
      if (last && last.t1 === a && Math.abs(last.hi - hi) < 1e-9) last.t1 = b;
      else segs.push({ t0: a, t1: b, lo: null, hi: hi });
    }
    var L = tt.TMDL_LINKS && tt.TMDL_LINKS[0];
    return segs.length ? { segs: segs, metric: '7DADM', src: SRC + ': inflow 7DADM + allowance', srcLinks: L ? [{ text: SRC, url: L.url }] : null } : null;
  }

  // "Release 7DADM 15.2 °C vs inflow 13.0 + 0.06 → +2.1 °C (ODEQ 2025 TMDL)"
  function surText(r) {
    if (!r) return '';
    if (r.season === false) return 'Out of the TMDL season (' + SRC + ')';
    return 'Release 7DADM ' + f1(r.release) + ' °C vs inflow ' + f1(r.inflow) + ' + ' + String(r.hua || 0) + ' → ' + signed(r.excess) + ' °C (' + SRC + ')';
  }
  // "Reach limit 13 °C (spawning to Jun 15)" | "Reach limit 16 °C" | "Reach limit: narrative (Cool Water Species)"
  function critText(c, crit, site) {
    if (!c) return '';
    if (c.kind === 'narrative') return 'Reach limit: narrative (' + (c.use || 'no number') + ')';
    var g = crit && crit.gauges && crit.gauges[site || c.gauge];
    return 'Reach limit ' + c.c + ' °C' + (c.kind === 'spawning' && g && g.spawn ? ' (spawning to ' + mmdd(g.spawn[1]) + ')' : '');
  }
  // Release / upstream gauges a dam's surrogate needs.
  function sitesOf(code) { var s = TT().SURROGATE[code]; return s ? [s.release].concat(s.up.map(function (u) { return u.site; })) : []; }

  // The live snapshot's sites (set by js/app.js) for the strip's most recent days.
  var liveFn = null;
  function setLive(fn) { liveFn = fn; }
  function liveSites() { return liveFn ? liveFn() : null; }

  return { setLive: setLive, liveSites: liveSites, TMDL_ONLY: TMDL_ONLY, SRC: SRC, sitesFromSeries: sitesFromSeries, mergeSites: mergeSites, latest: latest, band: band, surText: surText, critText: critText, sitesOf: sitesOf, dayKey: dayKey };
});
