/*
 * Citations as links, and click/tap "i" popovers that can hold them (title tooltips cannot).
 *   H.cite.link(label, url)  -> '<a class="cite" href target=_blank rel=noopener>label ↗</a>', or the escaped label without a url
 *   H.cite.links(list)       -> '·'-separated links for srcLinks [{ text, url }] (js/minflows.js, js/ramps.js, js/wateryear.js,
 *                               js/temptargets.js); '' for none
 *   H.cite.of(rec, label)    -> the record's srcLinks, or one link from { url | srcUrl | source.url, cite | src } labelled
 *                               label (or the record's own text)
 *   H.cite.info(html, label) -> an "i" button with a popover holding html (links work); one open at a time; Esc / outside closes
 *   H.cite.changeTag(changes, code) -> a small "2026" tag where a project's rules changed (js/ramps.js CHANGES); hover / tap
 *                               shows what changed, from -> to, with links; '' where nothing changed
 *   H.cite.linksTagged(list, tag) -> links(list) with tag right after the WFOP table link
 *   H.cite.dateText('2026-02-23') -> '23 Feb 2026'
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
  // links(list) with tag placed right after the WFOP table link (else at the end).
  function linksTagged(list, tag) {
    var ls = (list || []).filter(function (l) { return l && l.text; }), i = -1;
    if (!tag) return links(ls);
    for (var k = 0; k < ls.length && i < 0; k++) if (/^WFOP/.test(ls[k].text)) i = k;
    if (i < 0) return links(ls) + tag;
    return ls.map(function (l, k) { return link(l.text, l.url) + (k === i ? tag : ''); }).join(' · ');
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

  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dateText(d) { var m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d || ''); return m ? +m[3] + ' ' + MON[+m[2] - 1] + ' ' + m[1] : String(d || ''); }
  // Changes of one project, the ones that change numbers used here first.
  function changesOf(list, code) {
    var cs = (list || []).filter(function (c) { return c && c.code === code; });
    return cs.filter(function (c) { return c.affects; }).concat(cs.filter(function (c) { return !c.affects; }));
  }
  function changeTag(list, code) {
    var cs = changesOf(list, code);
    if (!cs.length) return '';
    var yr = (cs[0].eff || '').slice(0, 4), id = 'pop' + (++n), used = cs.filter(function (c) { return c.affects; }), other = cs.filter(function (c) { return !c.affects; });
    var row = function (c) { return '<br>' + esc(c.item) + ': ' + esc(c.from) + ' → <b>' + esc(c.to) + '</b>'; };
    var seen = {}, links = cs.filter(function (c) { var k = (c.url || '').replace(/#.*$/, '') + c.table; if (!c.url || seen[k]) return false; seen[k] = 1; return true; })
      .map(function (c) { return link('WFOP ' + yr + ' Table ' + c.table, c.url); });
    var html = '<b>Changed ' + esc(dateText(cs[0].eff)) + '</b> (' + esc(yr) + ' WFOP)' + used.map(row).join('') +
      (other.length ? '<br><span class="pop-sub">Not used here:</span>' + other.map(row).join('') : '') +
      '<br>' + links.join(' · ') + ' · <a href="#/docs/changes">All rule changes</a>';
    return '<span class="pop-wrap rc-wrap"><button type="button" class="rc-tag' + (used.length ? '' : ' rc-info') + '" data-pop="' + id + '" aria-expanded="false" aria-controls="' + id + '" aria-label="What changed in ' + esc(yr) + '">' + esc(yr) + '</button>' +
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

  return { link: link, links: links, linksTagged: linksTagged, changeTag: changeTag, changesOf: changesOf, dateText: dateText, of: of, urlOf: urlOf, info: info, esc: esc, minLabel: minLabel };
});
