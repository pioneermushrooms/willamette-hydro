/*
 * Page menu (the .routes nav in index.html): six tabs and a More list on desktop; on phone one button naming the
 * current page that opens the whole list. js/router.js marks the current link (aria-current); this keeps the
 * button labels in step ("More" shows the page when it is one of its items) and closes the menus on a pick,
 * a tap elsewhere or Escape.
 * Browser: HYDRO.nav = { update(), label(route) }; Node (check.js): { label, MAIN, MORE }.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  var MAIN = ['overview', 'compare', 'weather', 'schedule', 'tools', 'fish'];
  var MORE = ['scorecard', 'alerts', 'sources', 'docs', 'install'];
  var NAMES = { overview: 'Overview', compare: 'Compare', weather: 'Weather', schedule: 'Schedule', tools: 'Tools', fish: 'Fish', scorecard: 'Scorecard', alerts: 'Alerts', sources: 'Sources', docs: 'Docs', install: 'Add to phone', glance: 'At a glance' };
  // The More button's text for a route: the page's name when it lives under More, else "More".
  function label(r) { return MORE.indexOf(r) >= 0 ? NAMES[r] : 'More'; }
  var api = { MAIN: MAIN, MORE: MORE, NAMES: NAMES, label: label };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined' && module.exports) module.exports = api; return; }

  var nav = document.getElementById('nav'), menu = document.getElementById('nav-menu'), more = document.getElementById('nav-more'), moreB = document.getElementById('nav-more-b');
  if (!nav || !menu || !more || !moreB) return;
  function setOpen(el, btn, on) { el.classList.toggle('open', on); btn.setAttribute('aria-expanded', on ? 'true' : 'false'); }
  function closeAll() { setOpen(nav, menu, false); setOpen(more, moreB, false); }
  function update() {
    var r = H.router ? H.router.current() : 'overview';
    menu.querySelector('.nav-cur').textContent = NAMES[r] || 'Menu';
    moreB.textContent = label(r);
    more.classList.toggle('on', MORE.indexOf(r) >= 0);
  }
  menu.addEventListener('click', function (e) { e.stopPropagation(); setOpen(nav, menu, !nav.classList.contains('open')); });
  moreB.addEventListener('click', function (e) { e.stopPropagation(); setOpen(more, moreB, !more.classList.contains('open')); });
  nav.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('a[data-route]')) closeAll(); });
  document.addEventListener('click', function (e) { if (!nav.contains(e.target)) closeAll(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
  document.addEventListener('hydro:route', function () { closeAll(); update(); });
  update();
  api.update = update;
  H.nav = api;
})(typeof self !== 'undefined' ? self : this);
