/*
 * Which basin the page shows, chosen once at load (before js/data.js reads it): ?basin=<id> in the URL, else the last
 * choice (localStorage 'hydro.basin'), else the Willamette. Switching basins reloads the page with ?basin=<id>.
 * Browser: self.HYDRO_BASIN (the id) and self.HydroBasin (list, href, go). Node: module.exports (pick only).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    var store = null;
    try { store = root.localStorage; } catch (e) { store = null; }
    var id = api.pick(root.location ? root.location.search : '', store);
    try { if (store && /[?&]basin=/.test(root.location.search)) store.setItem(api.KEY, id); } catch (e) { /* private mode */ }
    root.HYDRO_BASIN = id;
    root.HydroBasin = { id: id, list: api.LIST, KEY: api.KEY, href: function (to) { return api.href(to, root.location); }, go: function (to) { api.go(to, root.location, store); } };
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KEY = 'hydro.basin', DEFAULT = 'willamette';
  var LIST = [{ id: 'willamette', name: 'Willamette' }, { id: 'rogue', name: 'Rogue' }];
  function known(id) { return LIST.some(function (b) { return b.id === id; }); }

  // search: location.search ('?basin=rogue&x=1'); store: localStorage or null.
  function pick(search, store) {
    var m = /[?&]basin=([a-z]+)/.exec(search || '');
    if (m && known(m[1])) return m[1];
    var s = null;
    try { s = store && store.getItem(KEY); } catch (e) { s = null; }
    return s && known(s) ? s : DEFAULT;
  }
  // The URL of the same page in basin `to` (the hash route is kept; other query parameters too).
  function href(to, loc) {
    var q = (loc.search || '').replace(/^\?/, '').split('&').filter(function (p) { return p && !/^basin=/.test(p); });
    q.push('basin=' + to);
    return loc.pathname + '?' + q.join('&') + (loc.hash || '');
  }
  function go(to, loc, store) {
    if (!known(to)) return;
    try { if (store) store.setItem(KEY, to); } catch (e) { /* private mode */ }
    loc.href = href(to, loc);
  }

  return { KEY: KEY, DEFAULT: DEFAULT, LIST: LIST, pick: pick, href: href, go: go };
});
