/*
 * Which USACE (CWMS) series are behind, per dam, and what the page shows instead.
 *   scan(): for each dam, its pool / inflow / outflow / storage series with no reading, or none newer than the stale
 *   limit, and the stand-in: the USGS lake gauge for pool and the gauge below the dam for outflow where js/app.js
 *   continued the series with it (d.pool / d.outNow .usgsFrom); inflow and storage have none.
 * Used by the outage banner (a "which series" list) and the value markers on the Overview board and Compare.
 * Browser: HYDRO.feedHealth; Node (check.js): module.exports.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  var HOUR = 3600e3;
  var KEYS = [['elev', 'pool'], ['inflow', 'inflow'], ['out', 'outflow'], ['stor', 'storage']];

  // -> [{ code, id, name, items: [{ key, what, last (ms | null), sub (text | null) }] }], dams in the given order
  function scan(projects, snapProjects, now, staleH) {
    var out = [];
    (projects || []).forEach(function (p) {
      var d = snapProjects && snapProjects[p.id];
      if (!d) return;
      var items = [];
      KEYS.forEach(function (kk) {
        var key = kk[0];
        if (!p.series || !p.series[key]) return;
        var s = d[key], last = s && s.t && s.t.length ? s.t[s.t.length - 1] : null;
        if (last != null && now - last <= staleH * HOUR) return;
        var fill = key === 'elev' ? d.pool : key === 'out' ? d.outNow : null, sub = null;
        if (fill && fill.usgsFrom) sub = key === 'elev' ? 'USGS lake gauge ' + p.lake : 'USGS gauge ' + (p.gage ? p.gage.site : '');
        items.push({ key: key, what: kk[1], last: last, sub: sub });
      });
      if (items.length) out.push({ code: p.code, id: p.id, name: p.name, items: items });
    });
    return out;
  }
  function find(rows, code, key) {
    for (var i = 0; i < (rows || []).length; i++) if (rows[i].code === code) for (var j = 0; j < rows[i].items.length; j++) if (rows[i].items[j].key === key) return rows[i].items[j];
    return null;
  }
  function count(rows) { return (rows || []).reduce(function (n, r) { return n + r.items.length; }, 0); }
  // "pool: USGS lake gauge 14180500" / "inflow: none, last 07:00" / "storage: none, no data"
  function itemText(it, fmtT) { return it.what + ': ' + (it.sub ? it.sub : 'none, ' + (it.last != null ? 'last ' + fmtT(it.last) : 'no data')); }
  // A marker's hover text: "USACE feed down since 07:00, showing USGS lake gauge 14180500"
  function tip(it, fmtT) {
    if (!it) return '';
    return 'USACE ' + it.what + ' feed ' + (it.last != null ? 'down since ' + fmtT(it.last) : 'not answering') + (it.sub ? ', showing ' + it.sub : '; no stand-in');
  }
  // The banner list, one line per dam: "<b>DET</b> pool: USGS lake gauge 14180500 · inflow: none, last 07:00"
  function listHTML(rows, fmtT, esc) {
    return '<ul class="fh-list">' + rows.map(function (r) {
      return '<li><b title="' + esc(r.name) + '">' + esc(r.code) + '</b> ' + r.items.map(function (it) { return '<span class="' + (it.sub ? 'fh-sub' : 'fh-none') + '">' + esc(itemText(it, fmtT)) + '</span>'; }).join(' · ') + '</li>';
    }).join('') + '</ul>';
  }

  var api = { KEYS: KEYS, scan: scan, find: find, count: count, itemText: itemText, tip: tip, listHTML: listHTML };
  H.feedHealth = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
