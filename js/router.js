/*
 * Hash router: #/overview (default), #/compare, #/weather, #/forecasts, #/tools, #/schedule, #/scorecard, #/fish, #/alerts, #/sources, #/docs, #/glance (phone app), #/install (add to phone). The old #/teacup lands
 * on Overview; #/tables and #/calc land on Tools.
 * Plain in-page anchors (#trends, #reservoirs, ...) keep the Overview view and scroll as usual.
 * Views register in HYDRO.views[name] = { title, render(el) } and render once, lazily, on first visit.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO;
  var ROUTES = ['overview', 'compare', 'weather', 'forecasts', 'tools', 'schedule', 'scorecard', 'fish', 'alerts', 'sources', 'docs', 'glance', 'install'];
  // Retired pages that now live in Tools.
  var ALIAS = { tables: 'tools', calc: 'tools' };   // #/teacup (retired) falls back to Overview
  // Unlinked diagnostic views: rendered only for their exact hash, never listed in a menu.
  var HIDDEN = { '#/x-outflow': 'x-outflow' };
  var TITLES = { overview: 'Overview', compare: 'Compare', weather: 'Weather', forecasts: 'Forecast vs reality', tools: 'Tools', schedule: 'Automatic Schedule', scorecard: 'Scorecard', fish: 'Fish counts', alerts: 'Alert settings', sources: 'Derivation & Sources', docs: 'Docs', glance: 'At a glance', install: 'Add to phone' };
  var BASE_TITLE = document.title;
  var rendered = {};
  var last = null;

  H.views = H.views || {};

  function current() {
    if (HIDDEN.hasOwnProperty(location.hash)) return HIDDEN[location.hash];
    var m = /^#\/([a-z]+)/.exec(location.hash);
    if (m && ALIAS[m[1]]) { if (history.replaceState) history.replaceState(null, '', '#/' + ALIAS[m[1]]); return ALIAS[m[1]]; }
    // a page that does not apply to this basin (js/basin-ui.js) lands on Overview
    return m && ROUTES.indexOf(m[1]) >= 0 && (!H.basinRouteOn || H.basinRouteOn(m[1])) ? m[1] : 'overview';
  }

  function apply() {
    var r = current();
    // #/glance is a one-screen phone page: no site header, tabs or footer
    if (document.body) document.body.classList.toggle('glance-mode', r === 'glance');
    document.querySelectorAll('[data-view]').forEach(function (el) { el.hidden = el.getAttribute('data-view') !== r; });
    document.querySelectorAll('.routes a[data-route]').forEach(function (a) {
      if (a.getAttribute('data-route') === r) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = (r === 'overview' ? '' : (TITLES[r] || (H.views[r] && H.views[r].title) || r) + ' · ') + BASE_TITLE;
    var v = H.views[r], el = document.querySelector('[data-view="' + r + '"]');
    if (v && el && !rendered[r]) {
      rendered[r] = true;
      try { v.render(el); } catch (e) { el.insertAdjacentHTML('beforeend', '<p class="na">This view failed to load.</p>'); throw e; }
    }
    if (last !== null && r !== last && /^#\//.test(location.hash)) window.scrollTo(0, 0);
    last = r;
    document.dispatchEvent(new CustomEvent('hydro:route', { detail: { route: r } }));
  }

  window.addEventListener('hashchange', apply);
  H.router = { ROUTES: ROUTES, current: current, apply: apply, go: function (r) { location.hash = '#/' + r; } };
  apply();
})(typeof self !== 'undefined' ? self : this);
