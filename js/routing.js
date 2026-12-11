/*
 * Flow routing below the dams: Middle Fork, Coast Fork, McKenzie, Santiam and the mainstem to Salem.
 *
 * Each reach carries an upstream gauge's flow to a downstream gauge through a unit response: a pure lag followed by
 * a cascade of n equal linear reservoirs (time constant k hours) and a gain g, i.e. a lagged gamma response. The
 * parameters can depend on the upstream flow (flow classes). They are fitted from clean release steps by
 * scripts/routing-fit.js -> data/routing/params.json. A gauge's flow = sum of its routed inputs + local inflow
 * (observed − routed, persisted from the issue time when the observation is given).
 *
 *   kernel(p)                                  unit response u[0..] (hourly, sums to g)
 *   route(net, releases, t0, hours, opts)      -> { site: { t, q, stage } } hourly from t0
 *   delta(code, dq, tStart, ramp, opts)        -> { site: { t, dq, dstage } } change downstream of a release change
 *   stage(site, q)                             gage height from the site's rating (data/routing/ratings.json)
 * route(…, { rain }) adds rain-driven local inflow from basin rain (data/routing/rain.json).
 * Times epoch ms, flows cfs, stage ft.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HYDRO = root.HYDRO || {};
  root.HYDRO.routing = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var HOUR = 3600e3, MAXK = 96;

  // Release gauges below each dam, and the gauges they feed. LOP / HCR releases reach the river through Dexter, DET's
  // through Big Cliff, GPR's through Foster.
  var RELEASE = { DEX: '14150000', LOP: '14150000', FAL: '14151000', COT: '14153500', DOR: '14155500', CGR: '14159500', BLU: '14162200',
    BCL: '14181500', DET: '14181500', FOS: '14187200', GPR: '14187200' };
  var SITES = {
    '14150000': 'Middle Fork below Dexter', '14151000': 'Fall Creek below dam', '14153500': 'Coast Fork below Cottage Grove',
    '14155500': 'Row River near Dorena', '14159500': 'South Fork McKenzie near Rainbow', '14162200': 'Blue River at Blue River',
    '14152000': 'Middle Fork at Jasper', '14157500': 'Coast Fork near Goshen', '14158050': 'Willamette at Eugene',
    '14162500': 'McKenzie near Vida', '14165500': 'McKenzie near Coburg', '14166000': 'Willamette at Harrisburg',
    '14165000': 'Mohawk River near Springfield',
    '14181500': 'North Santiam at Niagara (below Big Cliff)', '14182500': 'Little North Santiam near Mehama', '14183000': 'North Santiam at Mehama',
    '14187200': 'South Santiam near Foster', '14187500': 'South Santiam at Waterloo', '14188750': 'Crabtree Creek near Scio', '14188800': 'Thomas Creek near Scio',
    '14189000': 'Santiam at Jefferson', '14187600': 'Lebanon Santiam canal (diversion)', '14170000': 'Long Tom at Monroe', '14171600': 'Willamette at Corvallis', '14171000': 'Marys River near Philomath',
    '14173500': 'Calapooia at Albany', '14174000': 'Willamette at Albany', '14190500': 'Luckiamute near Suver', '14191000': 'Willamette at Salem'
  };
  // Unregulated tributaries (and the Lebanon Santiam canal, a diversion) fed in as inputs: observed up to the issue time,
  // then held at the last value.
  var TRIBUTARIES = ['14187600', '14165000', '14182500', '14188750', '14188800', '14170000', '14171000', '14173500', '14190500'];
  // Downstream gauge -> its upstream inputs (reach id = from + '>' + to). Order: upstream first.
  var NETWORK = {
    nodes: [
      { site: '14152000', inputs: ['14150000', '14151000'] },
      { site: '14157500', inputs: ['14153500', '14155500'] },
      { site: '14162500', inputs: ['14159500', '14162200'] },
      { site: '14165500', inputs: ['14162500', '14165000'] },
      { site: '14158050', inputs: ['14152000', '14157500'], stageOnly: true },
      { site: '14166000', inputs: ['14152000', '14157500', '14165500'] },
      { site: '14183000', inputs: ['14181500', '14182500'] },
      { site: '14187500', inputs: ['14187200'] },
      { site: '14189000', inputs: ['14183000', '14187500', '14188750', '14188800', '14187600'], optional: ['14187600'] },   // 14187600: Lebanon Santiam canal, taken out (gain −1); without data its steady flow sits in the local inflow   // 14187600: Lebanon Santiam canal, taken out (gain −1)
      { site: '14171600', inputs: ['14166000', '14170000'] },
      { site: '14174000', inputs: ['14171600', '14171000', '14173500'] },
      { site: '14191000', inputs: ['14174000', '14189000', '14190500'] }
    ]
  };

  var params = null, ratings = null;
  function setParams(p) { params = p; }
  function setRatings(r) { ratings = r; }
  function getParams() { return params; }

  // Reach parameters for an upstream flow q: the flow class it falls in, else the reach's overall fit.
  // Wet season: November–April (Pacific); a reach fitted by season carries { seasons: { wet, dry } }.
  function isWet(t) { var m = new Date(t - 8 * HOUR).getUTCMonth() + 1; return m >= 11 || m <= 4; }
  function reachParams(id, q, P, t) {
    var r = (P || params || {}).reaches && (P || params).reaches[id];
    if (!r) return null;
    if (r.seasons && t != null) return r.seasons[isWet(t) ? 'wet' : 'dry'] || r;
    if (r.classes && r.classes.length && q != null) {
      for (var i = 0; i < r.classes.length; i++) if (q < r.classes[i].qMax || i === r.classes.length - 1) return r.classes[i];
    }
    return r;
  }

  // Unit response of a lag + n-reservoir cascade: u[j] = share of an hour's upstream flow that arrives in hour j.
  // Sub-stepped (6 min) so short time constants keep their shape; a fractional lag shifts by interpolation.
  function kernel(p) {
    var n = Math.max(0, Math.round(p.n || 0)), k = Math.max(0.05, p.k || 1), g = p.g == null ? 1 : p.g, lag = Math.max(0, p.lag || 0);
    var sub = 10, dt = 1 / sub, S = zeros(n), i, j, out = [], tot = 0, steps = MAXK * sub, e = Math.exp(-dt / k);
    var resp = zeros(MAXK);
    for (j = 0; j < steps; j++) {
      var vin = j < sub ? dt : 0;   // one unit of volume spread evenly over the first hour
      for (i = 0; i < n; i++) {
        // exact step of a linear reservoir with constant inflow rate vin/dt over the step
        var rate = vin / dt, s1 = S[i] * e + rate * k * (1 - e);
        vin = S[i] + vin - s1; S[i] = s1;
      }
      resp[Math.floor(j / sub)] += vin;
    }
    // Shift by the lag (fractional part split between two hours).
    var L = Math.floor(lag), f = lag - L;
    var sh = zeros(MAXK);
    for (j = 0; j < MAXK; j++) {
      if (j + L < MAXK) sh[j + L] += resp[j] * (1 - f);
      if (j + L + 1 < MAXK) sh[j + L + 1] += resp[j] * f;
    }
    for (j = 0; j < MAXK; j++) tot += sh[j];
    var last = 0;
    for (j = 0; j < MAXK; j++) { out.push(tot > 0 ? sh[j] / tot * g : 0); if (out[j] > 1e-5) last = j; }
    return out.slice(0, last + 1);
  }
  function zeros(n) { var a = []; for (var i = 0; i < n; i++) a.push(0); return a; }

  // Kernel cache keyed by the parameter values.
  var kcache = {};
  function kernelFor(p) {
    var key = [p.lag, p.n, p.k, p.g].join('|');
    return kcache[key] || (kcache[key] = kernel(p));
  }

  // Route an hourly input array x through reach `id` with one kernel: the flow class of qRef (default: the mean of x).
  // One kernel per run keeps the routed flow smooth (switching kernels hour by hour makes steps at class edges).
  function routeArray(id, x, P, qRef, t) {
    var y = zeros(x.length), i, j, sum = 0, c = 0;
    if (qRef == null) { for (i = 0; i < x.length; i++) if (x[i] != null) { sum += x[i]; c++; } qRef = c ? sum / c : null; }
    var p = reachParams(id, qRef, P, t);
    if (!p) return null;
    var u = kernelFor(p);
    for (i = 0; i < x.length; i++) {
      if (x[i] == null) continue;
      for (j = 0; j < u.length && i + j < x.length; j++) y[i + j] += u[j] * x[i];
    }
    return y;
  }

  // Hourly values of a {t, v} series on the grid start + k h (k = 0 … n−1): hourly mean of the points in the hour,
  // gaps filled with the last value before them.
  function hourly(s, start, n) {
    var sum = zeros(n), cnt = zeros(n), out = [], i, last = null;
    if (s && s.t) for (i = 0; i < s.t.length; i++) {
      var k = Math.floor((s.t[i] - start) / HOUR);
      if (s.v[i] == null || !isFinite(s.v[i])) continue;
      if (k < 0) { last = s.v[i]; continue; }
      if (k < n) { sum[k] += s.v[i]; cnt[k]++; }
    }
    for (i = 0; i < n; i++) { if (cnt[i]) last = sum[i] / cnt[i]; out.push(last); }
    // leading gap: first known value
    var first = null;
    for (i = 0; i < n && first == null; i++) first = out[i];
    for (i = 0; i < n && out[i] == null; i++) out[i] = first;
    return out;
  }

  function interp(xs, ys, x) {
    if (!xs || !xs.length || x == null || !isFinite(x)) return null;
    if (x <= xs[0]) return ys[0] + (xs.length > 1 ? (x - xs[0]) * (ys[1] - ys[0]) / (xs[1] - xs[0]) : 0);
    for (var i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + (x - xs[i - 1]) * (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]);
    var m = xs.length - 1;
    return ys[m] + (x - xs[m]) * (ys[m] - ys[m - 1]) / (xs[m] - xs[m - 1]);
  }
  // Gage height (ft) for a flow, from the site's rating (stage -> flow table, inverted). null without a rating.
  function stage(site, q, R) {
    var r = (R || ratings || {}).sites && (R || ratings).sites[site];
    if (!r || q == null) return null;
    var v = interp(r.q, r.h, Math.max(r.q[0], q));
    return v == null ? null : Math.round(v * 100) / 100;
  }

  // ---- Rain-scaled local inflow (data/routing/rain.json, scripts/routing-rain.js) ----
  // rain: hourly basin rain (in) for the hours t0 − 240 h … t0 + 47 h (index 240 = the hour from t0). The change in
  // rain-driven local flow between t0 and t0 + h through a 2-reservoir response of mean lag T.
  var RAIN_PAST = 240, ucache = {};
  function rainFeature(rain, h, T) {
    var u = ucache[T] || (ucache[T] = kernel({ lag: 0, n: 2, k: T / 2, g: 1 })), f = 0;
    for (var i = 0; i < rain.length; i++) {
      if (!rain[i]) continue;
      var tau = i - RAIN_PAST, a = h - 1 - tau, b = -1 - tau;
      f += rain[i] * ((a >= 0 && a < u.length ? u[a] : 0) - (b >= 0 && b < u.length ? u[b] : 0));
    }
    return f;
  }
  // Correction (cfs) at lead h for a site from its per-lead fits { lead: coef [fast, slow] }, lagH { lead: T }:
  // the two nearest fitted leads, blended linearly.
  function rainCorrection(rs, rain, h) {
    var leads = Object.keys(rs.coef).map(Number).sort(function (a, b) { return a - b; });
    if (!leads.length) return 0;
    var at = function (L) { var T = rs.lagH[L], c = rs.coef[L]; return c[0] * rainFeature(rain, h, T) + c[1] * rainFeature(rain, h, 4 * T); };
    if (h <= leads[0]) return at(leads[0]);
    for (var i = 1; i < leads.length; i++) if (h <= leads[i]) { var w = (h - leads[i - 1]) / (leads[i] - leads[i - 1]); return (1 - w) * at(leads[i - 1]) + w * at(leads[i]); }
    return at(leads[leads.length - 1]);
  }
  var rainParams = null;
  function setRain(r) { rainParams = r; }

  /*
   * Forward route. releases: { CODE or site: {t, v} } (the dams' planned releases, or observed release-gauge flow,
   * and the tributaries' observed flow — held at the last value beyond it), covering at least `memory` hours before t0. opts.observed: { site: {t, v} } observed flow at downstream gauges, used
   * to set each gauge's local inflow (observed − routed, mean of the 3 h before t0, persisted). opts.local: { site: cfs }
   * overrides it. opts.params / opts.ratings override the loaded ones. -> { site: { t, q, stage } } for t0 … t0 + hours.
   */
  function route(net, releases, t0, hours, opts) {
    opts = opts || {};
    net = net || NETWORK;
    var P = opts.params || params, mem = opts.memory || 72, start = Math.floor(t0 / HOUR) * HOUR - mem * HOUR, n = mem + hours;
    var flow = {}, out = {}, k;
    Object.keys(releases || {}).forEach(function (key) {
      var site = RELEASE[key] || key;
      var h = hourly(releases[key], start, n);
      if (h.some(function (v) { return v != null; })) flow[site] = h;   // an input with no data at all counts as unknown
    });
    net.nodes.forEach(function (node) {
      // a gauge is routed only when all its inputs are known (else its flow would miss a river)
      if (!node.inputs.every(function (f) { return flow[f] || (node.optional && node.optional.indexOf(f) >= 0); })) return;
      var sum = zeros(n), ok = false;
      node.inputs.forEach(function (from) {
        if (!flow[from]) return;
        var f = flow[from], qs = 0, qc = 0;
        for (var h = Math.max(0, mem - 24); h < mem; h++) if (f[h] != null) { qs += f[h]; qc++; }
        var y = routeArray(from + '>' + node.site, f, P, qc ? qs / qc : null, t0);   // flow class from the day before t0, season of t0
        if (!y) return;
        ok = true;
        for (var i = 0; i < n; i++) sum[i] += y[i];
      });
      if (!ok) return;
      var local = opts.local && opts.local[node.site] != null ? opts.local[node.site] : null;
      var obs = opts.observed && opts.observed[node.site] ? hourly(opts.observed[node.site], start, mem) : null;
      if (local == null && obs) {
        for (k = mem - 1; k >= mem - 6 && local == null; k--) if (obs[k] != null) local = obs[k] - sum[k];   // the last observed hour
      }
      if (local == null) local = 0;
      // Before t0 the gauge's observed flow (when given) feeds the gauges below it; from t0, routed + local inflow.
      var q = sum.map(function (v, i) { return obs && i < mem && obs[i] != null ? obs[i] : v + local; });
      // Rain: opts.rain { DAM CODE: {t, v} hourly basin rain, in } over the 10 days before t0 and the hours ahead.
      var RP = opts.rainParams || rainParams, rsite = RP && RP.sites && RP.sites[node.site], rained = false;
      if (opts.rain && rsite && rsite.coef && RP.basins[node.site]) {
        var t0h = Math.floor(t0 / HOUR) * HOUR, codes = RP.basins[node.site].filter(function (c) { return opts.rain[c]; });
        if (codes.length) {
          var rainH = zeros(RAIN_PAST + hours);
          codes.forEach(function (c) { var hr = hourly(opts.rain[c], t0h - RAIN_PAST * HOUR, RAIN_PAST + hours); for (var j = 0; j < hr.length; j++) rainH[j] += (hr[j] || 0) / codes.length; });
          for (k = mem; k < n; k++) q[k] += rainCorrection(rsite, rainH, k - mem + 1);
          rained = true;
        }
      }
      flow[node.site] = q;
      var res = { t: [], q: [], stage: [], local: Math.round(local), rain: rained };
      for (k = mem; k < n; k++) {
        res.t.push(start + k * HOUR);
        res.q.push(Math.round(q[k]));
        res.stage.push(stage(node.site, q[k], opts.ratings));
      }
      out[node.site] = res;
    });
    return out;
  }

  /*
   * Unit response (hourly, sums to the product of the gains) from a dam's release (code, or a release-gauge site) to a
   * downstream site: the reach kernels along the network path convolved (each reach's overall fit, or the flow class
   * of qRef). null when the site is not downstream. Cached per (start, site, qRef class).
   */
  var pcache = {};
  function pathTo(from, site, net) {
    if (from === site) return [];
    var nodes = (net || NETWORK).nodes;
    for (var i = 0; i < nodes.length; i++) if (nodes[i].inputs.indexOf(from) >= 0) { var rest = pathTo(nodes[i].site, site, net); if (rest) return [from + '>' + nodes[i].site].concat(rest); }
    return null;
  }
  function pathKernel(code, site, opts) {
    opts = opts || {};
    var P = opts.params || params, start = RELEASE[code] || code, path = pathTo(start, site, opts.net);
    if (!P || !path) return null;
    var key = start + '>' + site + '|' + (opts.qRef == null ? '' : opts.qRef) + '|' + (P.generated || '');
    if (pcache[key]) return pcache[key];
    var u = [1];
    for (var i = 0; i < path.length; i++) {
      var p = reachParams(path[i], opts.qRef, P);
      if (!p) return null;
      var k = kernelFor(p), o = zeros(u.length + k.length - 1);
      for (var a = 0; a < u.length; a++) for (var b = 0; b < k.length; b++) o[a + b] += u[a] * k[b];
      u = o;
    }
    return (pcache[key] = u);
  }

  // Downstream sites reached from a release gauge, in network order.
  function downstreamOf(site, net) {
    var reach = {}, list = [];
    reach[site] = true;
    (net || NETWORK).nodes.forEach(function (node) {
      if (node.inputs.some(function (s) { return reach[s]; })) { reach[node.site] = true; list.push(node.site); }
    });
    return list;
  }

  /*
   * Change downstream of a release change: dq cfs at dam `code` from tStart, reached over `ramp` hours (0 = a step).
   * opts.hours (default 48), opts.base { site: cfs } the flow before the change at each gauge, for Δstage (else the
   * reach's typical flow from params). -> { site: { name, t, dq, dstage, lagH } } with lagH the hours to half the change.
   */
  function delta(code, dq, tStart, ramp, opts) {
    opts = opts || {};
    var P = opts.params || params, rel = RELEASE[code] || code, hours = opts.hours || 48, net = opts.net || NETWORK;
    if (!P || !SITES[rel]) return null;
    var t0 = Math.floor(tStart / HOUR) * HOUR, x = zeros(hours), base = opts.base || {}, d = {}, out = {}, i;
    ramp = Math.max(0, ramp || 0);
    for (i = 0; i < hours; i++) x[i] = ramp ? dq * Math.min(1, (i + 1) / ramp) : dq;
    d[rel] = x;
    var baseOf = function (site) { return base[site] != null ? base[site] : (P.typical && P.typical[site]) || null; };
    net.nodes.forEach(function (node) {
      var sum = null;
      node.inputs.forEach(function (from) {
        if (!d[from]) return;
        // flow class from the upstream base flow (plus the change)
        var b = baseOf(from), p = reachParams(from + '>' + node.site, b != null ? b + dq / 2 : null, P, tStart);
        if (!p) return;
        var u = kernelFor(p), y = zeros(hours);
        for (var a = 0; a < hours; a++) for (var j = 0; j < u.length && a + j < hours; j++) y[a + j] += u[j] * (d[from][a] - (a ? d[from][a - 1] : 0));
        // y is the response to increments; integrate to the change in flow
        for (var c = 1; c < hours; c++) y[c] += y[c - 1];
        if (!sum) sum = zeros(hours);
        for (var m = 0; m < hours; m++) sum[m] += y[m];
      });
      if (!sum) return;
      d[node.site] = sum;
      var b0 = baseOf(node.site), s0 = b0 != null ? stage(node.site, b0, opts.ratings) : null, lagH = null, target = sum[hours - 1];
      for (i = 0; i < hours && lagH == null; i++) if (Math.abs(sum[i]) >= Math.abs(target) / 2 && target) lagH = i + 1;
      out[node.site] = {
        name: SITES[node.site], lagH: lagH,
        t: sum.map(function (_, j) { return t0 + (j + 1) * HOUR; }),
        dq: sum.map(function (v) { return Math.round(v); }),
        dstage: sum.map(function (v) { var s1 = s0 != null ? stage(node.site, b0 + v, opts.ratings) : null; return s1 != null ? Math.round((s1 - s0) * 100) / 100 : null; })
      };
    });
    return out;
  }

  // Loads data/routing/params.json and ratings.json (browser: over HTTP via HYDRO.http; Node: from disk). -> Promise.
  var loading = null;
  function load() {
    if (loading) return loading;
    var get;
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
      get = function (f) {
        return new Promise(function (res, rej) {
          require('fs').readFile(require('path').join(__dirname, '..', 'data', 'routing', f), 'utf8', function (e, s) { if (e) rej(e); else res(JSON.parse(s)); });
        });
      };
    } else {
      var H = (typeof self !== 'undefined' && self.HYDRO) || {};
      get = function (f) { return H.http.fetchJson('data/routing/' + f, {}, 20000, 2); };
    }
    loading = Promise.all([get('params.json'), get('ratings.json'), get('rain.json').then(null, function () { return null; })]).then(function (r) { setParams(r[0]); setRatings(r[1]); setRain(r[2]); return r[0]; },
      function (e) { loading = null; throw e; });
    return loading;
  }

  return {
    load: load,
    HOUR: HOUR, RELEASE: RELEASE, SITES: SITES, NETWORK: NETWORK, TRIBUTARIES: TRIBUTARIES,
    isWet: isWet, setParams: setParams, setRatings: setRatings, setRain: setRain, rainFeature: rainFeature, rainCorrection: rainCorrection, getParams: getParams, reachParams: reachParams,
    kernel: kernel, routeArray: routeArray, hourly: hourly, interp: interp, stage: stage,
    route: route, delta: delta, downstreamOf: downstreamOf, pathKernel: pathKernel, pathTo: pathTo
  };
});
