/*
 * Citations as links, and click/tap "i" popovers that can hold them (title tooltips cannot).
 *   H.cite.link(label, url)  -> '<a class="cite" href target=_blank rel=noopener>label ↗</a>', or the escaped label without a url
 *   H.cite.links(list)       -> '·'-separated links for srcLinks [{ text, url }] (js/minflows.js, js/ramps.js, js/wateryear.js,
 *                               js/temptargets.js); '' for none
 *   H.cite.of(rec, label)    -> the record's srcLinks, or one link from { url | srcUrl | source.url, cite | src } labelled
 *                               label (or the record's own text)
 *   H.cite.info(html, label) -> an "i" button with a popover holding html (links work); one open at a time; Esc / outside closes
 * Browser: window.HYDRO.cite. Node: module.exports (check.js).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.HYDRO = root.HYDRO || {}; root.HYDRO.cite = api; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function okUrl(u) { return typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u); }

  function link(label, url) {
    return okUrl(url) ? '<a class="cite" href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(label) + ' ↗</a>' : esc(label);
  }
  function links(list) {
    return (list || []).filter(function (l) { return l && l.text; }).map(function (l) { return link(l.text, l.url); }).join(' · ');
  }
  function hasLinks(rec) { return !!(rec && rec.srcLinks && rec.srcLinks.length); }
  function urlOf(rec) { return rec ? rec.url || rec.srcUrl || (rec.source && rec.source.url) || (hasLinks(rec) ? rec.srcLinks[0].url : null) || null : null; }
  function of(rec, label) {
    if (!rec) return '';
    if (hasLinks(rec)) return links(rec.srcLinks);
    return link(label || rec.cite || rec.src || '', urlOf(rec));
  }

  // Short label and period for a js/minflows.js minimum: "2024 BiOp Table 2.3-5" and "from Nov 15".
  function minLabel(m) {
    var src = (m && m.src) || '', t = /Table ([0-9.\-]+)/.exec(src), y = /(19|20)\d\d/.exec(src), row = /row from ([A-Z][a-z]{2} \d+)/.exec(src);
    return { label: /Biological Opinion|BiOp/.test(src) ? (y ? y[0] + ' ' : '') + 'BiOp' + (t ? ' Table ' + t[1] : '') : src.replace(/ \(.*$/, ''), period: row ? 'from ' + row[1] : '' };
  }

  var n = 0;
  function info(html, label) {
    var id = 'pop' + (++n);
    return '<span class="pop-wrap"><button type="button" class="tl-i" data-pop="' + id + '" aria-expanded="false" aria-controls="' + id + '" aria-label="' + esc(label || 'About this') + '">i</button>' +
      '<span class="pop" id="' + id + '" role="note" hidden>' + html + '</span></span>';
  }

  // One document-level handler: open / close popovers.
  var bound = false;
  function bind(doc) {
    if (bound || !doc) return;
    bound = true;
    var close = function (except) {
      doc.querySelectorAll('[data-pop][aria-expanded="true"]').forEach(function (b) {
        if (b === except) return;
        b.setAttribute('aria-expanded', 'false');
        var p = doc.getElementById(b.getAttribute('data-pop')); if (p) p.hidden = true;
      });
    };
    doc.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-pop]');
      if (b) {
        var p = doc.getElementById(b.getAttribute('data-pop')), open = b.getAttribute('aria-expanded') !== 'true';
        close(b);
        b.setAttribute('aria-expanded', String(open));
        if (p) p.hidden = !open;
        e.preventDefault();
        return;
      }
      if (!(e.target.closest && e.target.closest('.pop'))) close(null);
    });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(null); });
  }
  if (typeof document !== 'undefined') bind(document);

  return { link: link, links: links, of: of, urlOf: urlOf, info: info, esc: esc, minLabel: minLabel };
});
