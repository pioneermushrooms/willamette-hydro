/*
 * Travel-time map: dams and gauges at their real positions (north up, longitude scaled by cos(lat)), reaches drawn
 * straight between them in river colours, hours on each reach and path totals to Harrisburg / Albany / Salem.
 * Hours come live from the routing fit (data/routing/params.json): mean travel = lag + n·k. Miles from
 * data/routing/distances.json (tooltips). Placed in Tools › River.
 * Browser: window.HYDRO.travelMap; Node: module.exports (check.js).
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};

  // USGS site -> [lat, lon, name, kind ('dam' at its release gauge | 'g'), label side n/s/e/w].
  var NODES = {
    '14150000': [43.917, -122.810, 'Dexter', 'dam', 'w'], '14151000': [43.950, -122.756, 'Fall Creek', 'dam', 'e'],
    '14153500': [43.716, -123.054, 'Cottage Grove', 'dam', 'w'], '14155500': [43.787, -122.957, 'Dorena', 'dam', 'e'],
    '14159500': [44.128, -122.244, 'Cougar', 'dam', 's'], '14162200': [44.172, -122.330, 'Blue River', 'dam', 'n'],
    '14181500': [44.752, -122.285, 'Big Cliff', 'dam', 'n'], '14187200': [44.415, -122.672, 'Foster', 'dam', 's'],
    '14152000': [43.998, -122.906, 'Jasper', 'g', 'n'], '14157500': [43.978, -123.004, 'Goshen', 'g', 'w'],
    '14158050': [44.056, -123.087, 'Eugene', 'g', 'w'], '14162500': [44.125, -122.470, 'Vida', 'g', 's'],
    '14165500': [44.113, -123.047, 'Coburg', 'g', 'e'], '14166000': [44.270, -123.172, 'Harrisburg', 'g', 'w'],
    '14171600': [44.566, -123.258, 'Corvallis', 'g', 'w'], '14174000': [44.639, -123.106, 'Albany', 'g', 'w'],
    '14191000': [44.944, -123.042, 'Salem', 'g', 'w'], '14183000': [44.789, -122.618, 'Mehama', 'g', 'n'],
    '14187500': [44.497, -122.823, 'Waterloo', 'g', 's'], '14189000': [44.715, -123.012, 'Jefferson', 'g', 'e']
  };
  // Hills Creek (no gauge reach: it passes through Lookout Point's pool), drawn dashed to Dexter.
  var HCR = [43.712, -122.424, 'Hills Creek'];
  // The downstream reach of each station on the routing network, with its river; Eugene is a stage-only spur.
  var DOWN = {
    '14150000': ['14152000', 'mf'], '14151000': ['14152000', 'mf'], '14153500': ['14157500', 'cf'], '14155500': ['14157500', 'cf'],
    '14152000': ['14166000', 'main'], '14157500': ['14166000', 'main'],
    '14159500': ['14162500', 'mck'], '14162200': ['14162500', 'mck'], '14162500': ['14165500', 'mck'], '14165500': ['14166000', 'mck'],
    '14166000': ['14171600', 'main'], '14171600': ['14174000', 'main'], '14174000': ['14191000', 'main'],
    '14181500': ['14183000', 'san'], '14187200': ['14187500', 'san'], '14183000': ['14189000', 'san'], '14187500': ['14189000', 'san'],
    '14189000': ['14191000', 'san']
  };
  var SPURS = [['14152000', '14158050', 'mf'], ['14157500', '14158050', 'cf']];
  // Hour labels on the other side of the line where the default side collides.
  var SIDE = { '14157500': -1 };
  var PATHS = [['14150000', '14166000'], ['14150000', '14174000'], ['14150000', '14191000'], ['14151000', '14191000'], ['14153500', '14191000'],
    ['14159500', '14166000'], ['14159500', '14191000'], ['14181500', '14189000'], ['14181500', '14191000'], ['14187200', '14191000']];

  // Mean travel time of a reach: lag + n·k (hours), or null when the reach is not in the fit.
  function travelH(params, key) {
    var r = params && params.reaches && params.reaches[key];
    if (!r || r.lag == null) return null;
    return r.lag + (r.n || 0) * (r.k || 0);
  }
  // -> { edges: [{ a, b, h, mi, river, spur }], paths: [{ from, to, h }] }
  function build(params, dist) {
    var dm = (dist && dist.reaches) || {}, edges = [];
    Object.keys(DOWN).forEach(function (a) { var b = DOWN[a][0], k = a + '>' + b; edges.push({ a: a, b: b, h: travelH(params, k), mi: dm[k] == null ? null : dm[k], river: DOWN[a][1] }); });
    SPURS.forEach(function (s) { var k = s[0] + '>' + s[1]; edges.push({ a: s[0], b: s[1], h: travelH(params, k), mi: dm[k] == null ? null : dm[k], river: s[2], spur: true }); });
    var paths = PATHS.map(function (p) {
      var cur = p[0], h = 0, g = 0;
      while (cur !== p[1] && DOWN[cur] && g++ < 12) { var e = travelH(params, cur + '>' + DOWN[cur][0]); if (e == null) { h = null; break; } h += e; cur = DOWN[cur][0]; }
      return { from: p[0], to: p[1], h: cur === p[1] ? h : null };
    });
    return { edges: edges, paths: paths };
  }
  function hrs(h) { return h == null ? '—' : (Math.round(h * 2) / 2).toString().replace(/\.0$/, ''); }

  // SVG of the map (sized by its viewBox; CSS classes tm-*).
  function svg(model) {
    var lat0 = 44.3, kx = Math.cos(lat0 * Math.PI / 180), S = 560, pad = 40, ids = Object.keys(NODES);
    var lats = ids.map(function (k) { return NODES[k][0]; }).concat(HCR[0]), lons = ids.map(function (k) { return NODES[k][1]; }).concat(HCR[1]);
    var minLon = Math.min.apply(null, lons), maxLon = Math.max.apply(null, lons), minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    var W = Math.round((maxLon - minLon) * kx * S) + pad * 2 + 90, Hh = Math.round((maxLat - minLat) * S) + pad * 2;
    var P = function (lat, lon) { return [pad + 60 + (lon - minLon) * kx * S, pad + (maxLat - lat) * S]; }, at = function (k) { return P(NODES[k][0], NODES[k][1]); };
    var f = function (x) { return x.toFixed(1); }, h = '';
    var ph = P(HCR[0], HCR[1]), pd = at('14150000');
    h += '<line class="tm-r tm-mf tm-via" x1="' + f(ph[0]) + '" y1="' + f(ph[1]) + '" x2="' + f(pd[0]) + '" y2="' + f(pd[1]) + '"/>';
    // Jasper / Goshen -> Harrisburg are drawn through Eugene (they meet there); the Eugene -> Harrisburg segment is
    // labelled with the difference (Harrisburg time − Eugene time), the spurs with their own fitted hours.
    var tip = function (e) { return '<title>' + NODES[e.a][2] + ' → ' + NODES[e.b][2] + ': ' + hrs(e.h) + ' h' + (e.mi != null ? ' · ' + e.mi + ' mi' : '') + '</title>'; };
    var seg = function (cls, a, b, t) { return '<line class="tm-r ' + cls + '" x1="' + f(a[0]) + '" y1="' + f(a[1]) + '" x2="' + f(b[0]) + '" y2="' + f(b[1]) + '">' + (t || '') + '</line>'; };
    var lab = function (a, b, txt, side, small) {
      var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.sqrt(dx * dx + dy * dy) || 1, o = (small ? 9 : 11) * (side || 1);
      return '<text class="tm-h' + (small ? ' tm-hs' : '') + '" x="' + f((a[0] + b[0]) / 2 - dy / L * o) + '" y="' + f((a[1] + b[1]) / 2 + dx / L * o + 4) + '" text-anchor="middle">' + txt + '</text>';
    };
    var EUG = '14158050', HAR = '14166000', viaE = [], spurH = {}, labels = '';
    model.edges.forEach(function (e) { if (e.spur) spurH[e.a] = e.h; });
    model.edges.forEach(function (e) {
      var a = at(e.a), b = at(e.b);
      if (e.b === HAR && spurH[e.a] != null) { viaE.push(e); h += seg('tm-main', at(EUG), b, tip(e)); return; }
      h += seg('tm-' + e.river + (e.spur ? ' tm-spur' : ''), a, b, tip(e));
      if (e.h != null) labels += lab(a, b, hrs(e.h) + 'h', SIDE[e.a], e.spur);
    });
    if (viaE.length) {
      var ds = viaE.map(function (e) { return e.h != null && spurH[e.a] != null ? e.h - spurH[e.a] : null; }).filter(function (x) { return x != null; });
      if (ds.length) labels += lab(at(EUG), at(HAR), hrs(ds.reduce(function (x, y) { return x + y; }, 0) / ds.length) + 'h', -1);
    }
    h += labels;
    var off = { n: [0, -11, 'middle'], s: [0, 19, 'middle'], e: [10, 4, 'start'], w: [-10, 4, 'end'] };
    ids.forEach(function (k) {
      var p = at(k), n = NODES[k], o = off[n[4]];
      h += n[3] === 'dam' ? '<rect class="tm-dam" x="' + f(p[0] - 5.5) + '" y="' + f(p[1] - 5.5) + '" width="11" height="11" rx="1.5"/>' : '<circle class="tm-g" cx="' + f(p[0]) + '" cy="' + f(p[1]) + '" r="4.5"/>';
      h += '<text class="tm-l' + (n[3] === 'dam' ? ' tm-ld' : '') + '" x="' + f(p[0] + o[0]) + '" y="' + f(p[1] + o[1]) + '" text-anchor="' + o[2] + '">' + n[2] + '</text>';
    });
    h += '<rect class="tm-dam" x="' + f(ph[0] - 5.5) + '" y="' + f(ph[1] - 5.5) + '" width="11" height="11" rx="1.5"/><text class="tm-l tm-ld" x="' + f(ph[0] + 10) + '" y="' + f(ph[1] + 4) + '">Hills Creek</text>' +
      '<text class="tm-s" x="' + f(ph[0] + 10) + '" y="' + f(ph[1] + 16) + '">via Lookout Point</text>';
    h += '<text class="tm-s" x="' + (W - 8) + '" y="16" text-anchor="end">N ↑ · 10 mi</text><line class="tm-sc" x1="' + f(W - 8 - 10 / 69 * S) + '" x2="' + (W - 8) + '" y1="22" y2="22"/>';
    return '<svg class="tm-svg" viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Travel times from the dams to the gauges below">' + h + '</svg>';
  }
  function pathsHTML(model) {
    return '<table class="tm-paths"><tbody>' + model.paths.map(function (p) { return '<tr><td>' + NODES[p.from][2] + ' → ' + NODES[p.to][2] + '</td><td class="mono">' + (p.h == null ? '—' : Math.round(p.h) + ' h') + '</td></tr>'; }).join('') + '</tbody></table>';
  }
  var KEY = [['mf', 'Middle Fork'], ['cf', 'Coast Fork / Row'], ['mck', 'McKenzie'], ['san', 'Santiam'], ['main', 'Mainstem']];
  function html(params, dist) {
    var m = build(params, dist);
    return '<div class="tm-wrap"><div class="tm-map">' + svg(m) + '<div class="tm-key">' + KEY.map(function (k) { return '<span><i class="tm-' + k[0] + '"></i>' + k[1] + '</span>'; }).join('') + '</div></div>' +
      '<div class="tm-side"><p class="tm-cap">Hours for a release change to travel each reach (mean; about half-way a few hours sooner).</p>' + pathsHTML(m) +
      '<p class="tm-cap">Dry season (May–Oct) runs about 15 % slower.</p></div></div>';
  }

  var api = { NODES: NODES, DOWN: DOWN, SPURS: SPURS, PATHS: PATHS, travelH: travelH, build: build, svg: svg, html: html, hrs: hrs };
  H.travelMap = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
