/*
 * What-if on Compare: a release change at one dam, ramped at its published limit, routed to the gauges below it
 * (js/routing.js delta). Pure helpers; js/views/compare.js draws the control and the dashed lines.
 *   OK[code]                 '' (modelled) | 'rough' (Coast Fork, McKenzie, Santiam) — dams the control is offered for; Hills
 *                            Creek reaches the river through Lookout Point / Dexter
 *   plan(code, q0, mode, v, start, stage, opts)
 *        mode '±' (change by v cfs) | '=' (new release v cfs); stage: js/ramps.js stage model of the gauge below
 *        -> { code, q0, q1, dq, start, rampH, sites: { site: { name, t, dq, dstage, lagH, by, final, finalFt } } } | null
 *   line(r, site, base, ft)  dashed what-if { t, v } = base + Δflow (or + Δstage with ft) from the change on
 *   note(n, hm)              "+500 cfs · +0.31 ft by 16:00"
 * Browser: window.HYDRO.whatIf. Node: module.exports (check.js).
 */
(function (root, factory) {
  var node = typeof module === 'object' && module.exports;
  var api = factory(node ? require('./routing.js') : null, node ? require('./gate-context.js') : null);
  if (node) module.exports = api;
  else root.HYDRO.whatIf = api;
})(typeof self !== 'undefined' ? self : this, function (RTN, GCN) {
  'use strict';
  var HOUR = 3600e3;
  function RT() { return RTN || (typeof self !== 'undefined' && self.HYDRO && self.HYDRO.routing); }
  function GC() { return GCN || (typeof self !== 'undefined' && self.HYDRO && self.HYDRO.gateContext); }
  // How well each path is fitted (held-out year): Dexter / Fall Creek good; Coast Fork (few events), McKenzie and the
  // Santiam (mainstem reaches on distance bounds) rough.
  var OK = { DEX: '', LOP: '', FAL: '', COT: 'rough', DOR: 'rough', CGR: 'rough', BLU: 'rough', BCL: 'rough', DET: 'rough', FOS: 'rough', GPR: 'rough' };
  // Peaking dams pass a re-regulating one: their change is ramped (and routed) as Dexter's, Big Cliff's or Foster's.
  var VIA = { LOP: 'DEX', DET: 'BCL', GPR: 'FOS' };
  function rampCode(code) { return VIA[code] || code; }

  function plan(code, q0, mode, v, start, stage, opts) {
    var R = RT(), o = opts || {};
    if (!R || !(code in OK) || q0 == null || v == null || !isFinite(v)) return null;
    var q1 = Math.max(0, mode === '=' ? v : q0 + v), dq = q1 - q0;
    if (Math.abs(dq) < 1) return { code: code, q0: q0, q1: q1, dq: 0, start: start, rampH: 0, sites: {} };
    var g = GC(), rt = g ? g.rampTime(rampCode(code), q0, q1, start, stage, 96) : null;
    var rampH = rt && isFinite(rt.hours) ? Math.ceil(rt.hours) : rt && !isFinite(rt.hours) ? 96 : 0;   // null: no published limit (a step)
    // 96 h at least (the far mainstem gauges take ~1.5 days to half-way), plus the ramp.
    var d = R.delta(code, dq, start, rampH, { base: o.base || {}, hours: o.hours || Math.max(96, rampH + 72), params: o.params, ratings: o.ratings }) || {}, sites = {};
    Object.keys(d).forEach(function (s) {
      var x = d[s], n = x.dq.length, fin = x.dq[n - 1], by = null;
      for (var i = 0; i < n && by == null; i++) if (fin && Math.abs(x.dq[i]) >= 0.95 * Math.abs(fin)) by = x.t[i];
      var fs = null; for (var j = n - 1; j >= 0 && fs == null; j--) if (x.dstage[j] != null) fs = x.dstage[j];
      sites[s] = { name: x.name, t: x.t, dq: x.dq, dstage: x.dstage, lagH: x.lagH, by: by, final: fin, finalFt: fs };
    });
    return { code: code, q0: q0, q1: q1, dq: dq, start: start, rampH: rampH, rough: OK[code] === 'rough', sites: sites };
  }

  // The what-if flow at a gauge: its flow before the change (base) plus the routed change, hourly from the start.
  function line(r, site, baseQ, ft) {
    var s = r && r.sites[site], d = s && (ft ? s.dstage : s.dq);
    if (!s || baseQ == null || !d || d.every(function (x) { return x == null; })) return null;
    return { t: [r.start].concat(s.t), v: [baseQ].concat(d.map(function (x) { return x == null ? baseQ : baseQ + x; })) };
  }

  function sgn(v, d) { var r = Math.pow(10, d || 0), x = Math.round(Math.abs(v) * r) / r; return (v > 0 ? '+' : v < 0 ? '−' : '±') + x.toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function note(n, hm) {
    if (!n) return '';
    return sgn(n.final) + ' cfs' + (n.finalFt != null && Math.abs(n.finalFt) >= 0.005 ? ' · ' + sgn(n.finalFt, 2) + ' ft' : '') + (n.by ? ' by ' + hm(n.by) : '');
  }

  return { OK: OK, HOUR: HOUR, rampCode: rampCode, plan: plan, line: line, note: note };
});
