/*
 * Bundled reference data (data/ref/, refreshed weekly by scripts/snapshot-ref.js): the last good copy of the
 * slowly-changing data the tools need, used only when the live API and the browser cache both fail.
 *   data/ref/index.json            { built, items: { <key>: { kind, id, src, fetchedAt, file, bytes } } }
 *   data/ref/ratings/<id>.json     { id, src, fetchedAt, data }    CWMS reservoir / outlet ratings, USGS stage–discharge
 *   data/ref/levels/<LOC>.json     { id, src, fetchedAt, data }    CWMS location levels (compact, as js/cwms-levels.js)
 *   data/ref/rule/<CODE>.json      { id, src, fetchedAt, data: { t0, t (days from t0), v } }   rule curve, daily
 * A value served from here (or from an expired browser cache) carries `saved: { src: 'bundled' | 'cache', at }`;
 * note(saved, what) gives the one-line notice, e.g. "Using saved rating (Dec 4)".
 *
 * Browser: window.HYDRO.ref. Node: module.exports (reads the files from disk).
 */
(function (root, factory) {
  var H = typeof module === 'object' && module.exports ? require('./data.js') : root.HYDRO;
  var api = factory(H, typeof module === 'object' && module.exports);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.ref = api;
})(typeof self !== 'undefined' ? self : this, function (H, isNode) {
  'use strict';

  var BASE = 'data/ref/';
  var DAY = 864e5;
  var memo = {};

  // Same file-name rule as scripts/snapshot-ref.js.
  function fileId(id) { return String(id).replace(/[^A-Za-z0-9.-]+/g, '_'); }
  function ratingFile(id) { return 'ratings/' + fileId(id) + '.json'; }
  function levelsFile(loc) { return 'levels/' + fileId(loc) + '.json'; }
  function ruleFile(code) { return 'rule/' + fileId(code) + '.json'; }

  function get(file) {
    if (memo[file]) return memo[file];
    var p;
    if (isNode) {
      p = new Promise(function (res, rej) {
        var fs = require('fs'), path = require('path');
        fs.readFile(path.join(__dirname, '..', BASE, file), 'utf8', function (err, s) { if (err) rej(err); else { try { res(JSON.parse(s)); } catch (e) { rej(e); } } });
      });
    } else p = H.http.fetchJson(BASE + file, {}, 20000, 1);
    memo[file] = p.then(null, function (err) { delete memo[file]; throw err; });
    return memo[file];
  }

  // -> Promise of { data, fetchedAt, url, saved } (the shape js/ratings.js load() resolves).
  function rating(id) {
    return get(ratingFile(id)).then(function (j) {
      if (!j || !j.data) throw new Error('no saved rating');
      return { data: j.data, fetchedAt: j.fetchedAt, url: j.src, saved: { src: 'bundled', at: j.fetchedAt } };
    });
  }

  // -> Promise of compact levels (js/cwms-levels.js shape) with saved set.
  function levels(loc) {
    return get(levelsFile(loc)).then(function (j) {
      if (!j || !j.data || !j.data.levels) throw new Error('no saved levels');
      var d = JSON.parse(JSON.stringify(j.data));
      d.saved = { src: 'bundled', at: j.fetchedAt };
      return d;
    });
  }

  /*
   * Rule curve over [a, b] from the saved daily curve. The curve repeats every year, so days outside the saved span
   * take the value of the same day a whole number of years earlier or later. Pure part: ruleWindow (check.js).
   */
  function ruleWindow(d, a, b) {
    var out = { t: [], v: [] };
    if (!d || !d.t || !d.t.length) return out;
    var first = d.t0 + d.t[0] * DAY, last = d.t0 + d.t[d.t.length - 1] * DAY, byDay = {};
    d.t.forEach(function (k, i) { byDay[k] = d.v[i]; });
    for (var t = Math.floor(a / DAY) * DAY; t <= b + DAY; t += DAY) {
      var u = t, guard = 0;
      while (u < first && guard++ < 100) u += 365 * DAY;
      while (u > last && guard++ < 200) u -= 365 * DAY;
      var k = Math.round((u - d.t0) / DAY), v = byDay[k];
      if (v == null) v = byDay[k + 1] != null ? byDay[k + 1] : byDay[k - 1];
      if (v != null) { out.t.push(t); out.v.push(v); }
    }
    return out;
  }
  function rule(code, a, b) {
    return get(ruleFile(code)).then(function (j) {
      if (!j || !j.data) throw new Error('no saved rule curve');
      var s = ruleWindow(j.data, a, b);
      s.source = 'USACE CWMS (saved copy)'; s.name = j.id; s.unit = 'ft'; s.saved = { src: 'bundled', at: j.fetchedAt };
      return s;
    });
  }

  // Rule-curve series name -> project code, or null.
  function ruleCode(name) { var m = /^([A-Z]{3})\.Elev-RuleCurve\./.exec(name || ''); return m ? m[1] : null; }

  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function shortDate(t) {
    var p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric' }).formatToParts(new Date(t)), o = {};
    p.forEach(function (x) { o[x.type] = x.value; });
    return MON[+o.month - 1] + ' ' + o.day;
  }
  // One-line notice for a saved copy, or '' when the value is live.
  function note(saved, what) { return saved && saved.at ? 'Using saved ' + (what || 'data') + ' (' + shortDate(saved.at) + ')' : ''; }
  // One line for several values: list = [[what, saved], …]; only the saved ones are named, with the oldest date.
  function notes(list) {
    var on = (list || []).filter(function (x) { return x && x[1] && x[1].at; });
    if (!on.length) return '';
    var names = on.map(function (x) { return x[0]; }).filter(function (w, i, a) { return a.indexOf(w) === i; });
    var oldest = Math.min.apply(null, on.map(function (x) { return x[1].at; }));
    return 'Using saved ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0]) + ' (' + shortDate(oldest) + ')';
  }

  return { BASE: BASE, fileId: fileId, ratingFile: ratingFile, levelsFile: levelsFile, ruleFile: ruleFile, rating: rating, levels: levels, rule: rule,
    ruleWindow: ruleWindow, ruleCode: ruleCode, note: note, notes: notes, shortDate: shortDate, _clear: function () { memo = {}; } };
});
