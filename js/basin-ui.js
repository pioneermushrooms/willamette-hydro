/*
 * The basin this page shows (js/basin-pick.js chose it; js/data.js built its tables as H.basin): what applies there
 * (H.basinHas), the header switch, and the geographic map's hand-placed labels per basin (H.basinGeo).
 * The Willamette has everything; another basin lists what it has in H.basin.has (absent or false = hidden).
 * Browser: window.HYDRO.basinHas / basinGeo / basinId. Node: module.exports.
 */
(function (root, factory) {
  var H = typeof module === 'object' && module.exports ? require('./data.js') : root.HYDRO;
  var api = factory(H, typeof module === 'object' && module.exports ? null : root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { H.basinHas = api.has; H.basinId = api.id; H.basinGeo = api.geo; H.basinName = api.name; H.basinRouteOn = api.routeOn; H.basinDir = function () { var c = api.cfg(); return c && c.dataDir ? c.dataDir : 'data/'; }; }
})(typeof self !== 'undefined' ? self : this, function (H, root) {
  'use strict';

  var picked = (root && root.HYDRO_BASIN) || 'willamette';
  function id() { return picked; }
  function cfg() { return id() !== 'willamette' && H && H.basins ? H.basins[id()] || null : null; }
  function name() { var c = cfg(); return c && c.name ? c.name : id() === 'willamette' ? 'Willamette' : id().charAt(0).toUpperCase() + id().slice(1); }
  // Features: schedule (Schedule + Scorecard pages, schedule lines), fish, biop (minimum flows), tdg, bpa, cbt, ramps,
  // tempTargets, levels (published targets), inflowFcst (NWRFC), oest (outflow estimates).
  function has(f) {
    if (id() === 'willamette') return true;
    var c = cfg(), h = c && (c.has || defaults(c));
    return !!(h && h[f]);
  }
  // What another basin has when its config does not say: its own reference data and forecasts; ramps / routing where
  // published; nothing Willamette-specific (schedule, fish counts, BiOp flows, TDG, BPA, CBT, outflow estimates).
  function defaults(c) { return { levels: true, ramps: !!c.ramping, routing: !!c.routing, controlPoints: !!c.controlPoints, wetdry: !!c.wetdry }; }
  // Pages that need a feature.
  var ROUTE_NEEDS = { schedule: 'schedule', scorecard: 'schedule', fish: 'fish' };
  function routeOn(r) { return !ROUTE_NEEDS[r] || has(ROUTE_NEEDS[r]); }

  // Geographic map labels and the gauges it draws beyond the board, per basin (the Willamette's stay in js/app.js).
  //   ll: dam / gauge [lat, lon]; lbl: [dx, dy, anchor]; ds: extra gauges { site: [name, lat, lon, tributary?] };
  //   lid: NWS location ids of gauges with flood stages; hw: headwater river names by rivers.json id;
  //   rname: river names [label, lat, lon, angle°]; river: stem ids -> name.
  var GEO = {
    rogue: {
      // dams: the dam itself (approximate; it snaps to the river line); gauges come with their USGS coordinates
      ll: { LOS: [42.672, -122.676], APP: [42.056, -123.116] },
      lbl: {},
      ds: {}, lid: {}, hw: {},
      rname: [['ROGUE', 42.50, -123.80, 12], ['APPLEGATE', 42.22, -123.215, -62], ['ELK CR.', 42.80, -122.625, -72]],
      river: { rogue: 'ROGUE', applegate: 'APPLEGATE', elk: 'ELK CREEK' }
    }
  };
  function geo() { return GEO[id()] || null; }

  // Another basin's tables copied IN PLACE into the Willamette's (H.projects, H.stations, H.basinMap, the weather
  // basins), so every module keeps its references; js/data.js built and decorated them (js/basins/<id>.js).
  function refill(arr, from) { arr.length = 0; Array.prototype.push.apply(arr, from); }
  function reobj(obj, from) { Object.keys(obj).forEach(function (k) { delete obj[k]; }); Object.keys(from).forEach(function (k) { obj[k] = from[k]; }); }
  function apply(H, W) {
    var c = cfg();
    if (!c) { if (id() !== 'willamette') picked = 'willamette'; return false; }   // config missing: stay on the Willamette
    if (c.projects && H.projects) refill(H.projects, c.projects);
    if (c.stations && H.stations) refill(H.stations, c.stations);
    if (c.basinMap && H.basinMap) reobj(H.basinMap, c.basinMap);
    if (c.rain && W && W.BASINS) { reobj(W.BASINS, c.rain); if (W.CODES) refill(W.CODES, Object.keys(c.rain)); }
    if (H.nwps && H.nwps.LIDS) {   // NWS gauges: the stations' own ids
      var L = {}; (c.stations || []).forEach(function (st) { if (st.nwps) L[st.id] = st.nwps; });
      reobj(H.nwps.LIDS, L);
    }
    H.basinCfg = c;
    return true;
  }
  if (root && H) apply(H, H.weather);

  // Header: the basin switch (keeps the page and its hash), the subtitle.
  function header(doc, loc) {
    var sw = doc.querySelector('.basin-sw'), B = root && root.HydroBasin;
    if (sw) Array.prototype.forEach.call(sw.querySelectorAll('a[data-basin]'), function (a) {
      var b = a.getAttribute('data-basin');
      if (B) a.setAttribute('href', B.href(b));
      if (b === id()) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
      a.onclick = function (ev) { if (B && b !== id()) { ev.preventDefault(); B.go(b); } else if (b === id()) ev.preventDefault(); };
    });
    if (id() !== 'willamette') {
      var h1 = doc.querySelector('.brand h1'), sub = doc.querySelector('.brand .sub');
      if (h1) h1.textContent = name() + ' Hydro Dispatch';
      if (sub) sub.textContent = name() + ' Basin · Reservoir & River Operations Console';
      doc.title = doc.title.replace(/Willamette( Valley)?/, name());
    }
    doc.body.setAttribute('data-basin', id());
    doc.body.classList.toggle('no-tdg', !has('tdg'));   // the board's TDG column (css)
    Array.prototype.forEach.call(doc.querySelectorAll('.routes a[data-route]'), function (a) { a.hidden = !routeOn(a.getAttribute('data-route')); });
    if (loc) {
      var keep = function () { Array.prototype.forEach.call(doc.querySelectorAll('.basin-sw a[data-basin]'), function (a) { if (B) a.setAttribute('href', B.href(a.getAttribute('data-basin'))); }); };
      root.addEventListener('hashchange', keep);
    }
  }
  if (root && root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', function () { header(root.document, root.location); });
    else header(root.document, root.location);
  }

  return { id: id, cfg: cfg, apply: apply, defaults: defaults, name: name, has: has, routeOn: routeOn, ROUTE_NEEDS: ROUTE_NEEDS, geo: geo, GEO: GEO, header: header };
});
