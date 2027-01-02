/* Willamette Valley Hydro Dispatch — UI. Live data from USGS and USACE; provisional, not official. */
(function () {
  'use strict';

  var H = window.HYDRO;
  if (!H) return;

  var TZ = 'America/Los_Angeles';
  var HOUR = 3600 * 1000;
  var DAY = 24 * HOUR;
  var POLL_MS = H.SETTINGS.pollMinutes * 60 * 1000;
  var FULL_MS = 60 * 60 * 1000;   // full 7-day reload this often; incremental polls in between
  var BPA_URL = 'data/bpa.json';
  var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var ICON = { normal: '●', watch: '▲', stale: '◷', low: '✕', pending: '○' };
  var NA = '<span class="na">no data</span>';
  var LOADING = '<span class="na loading">loading…</span>';

  var all = H.projects.concat(H.stations);
  var byId = {};
  all.forEach(function (e) { byId[e.id] = e; });

  var trOv = {};
  try { trOv = JSON.parse(localStorage.getItem('wvhd:tr-overlay') || '{}') || {}; } catch (e) { trOv = {}; }
  function setTrOv(key, on) { trOv[key] = on; try { localStorage.setItem('wvhd:tr-overlay', JSON.stringify(trOv)); } catch (e) { /* storage blocked */ } hideCross(); renderStrips(); }
  var state = {
    snap: null,
    wx: null,             // { fetchedAt, basins, error } from js/weather.js (model rain, past + forecast)
    wxSno: null,
    wxSt: null,           // { fetchedAt, points: { stationId: series } } weather at each river gauge
    hz: null,             // { fetchedAt, fires, alerts, … } from js/hazards.js
    pw: null,             // { fetchedAt, utilities, bpa } from js/outages.js          // { fetchedAt, stations, error } SNOTEL hourly accumulated precipitation
    fetching: false,
    nextPollAt: null,
    pollTimer: 0,
    selectedId: H.projects[0].id,   // Lookout Point (the Willamette); another basin's first dam
    chartId: H.projects[0].id,
    range: '24h',         // '24h' | '7d' live series; '30d' | '6m' | '1y' long history (js/history.js)
    tzoom: [0, 1],        // Trend Recorder zoom window as fractions of the selected range (js/zoom.js)
    lv: {},               // project code -> { loading } | { data: CWMS levels } (level lines, 30-yr bands, target)
    strips: {},           // '<id>|<strip>|<range>' -> js/layers.js load result, or { loading: true }
    hist: {},             // '<id>:<range>' -> history result (or { loading: true })
    riverParam: 'flow',   // trend chart for river gauges: 'flow' | 'stage' (flood bands + NWS stage forecast)
    nwps: null,           // { <stationId>: { lid, gauge, error } } from js/nwps.js
    tdg: null,            // { DEX|CGR: { series, error } } from js/tdg.js
    snow: null,           // { fetchedAt, stations, error } from js/snotel.js
    angles: {},
    geom: null
  };

  // ---- Helpers -------------------------------------------------------------

  function $(sel) { return document.querySelector(sel); }
  /*
   * Update an element to new markup in place: unchanged nodes are left alone, changed text and
   * attributes are patched, and only nodes whose type changed are replaced. Periodic refreshes then
   * change just the numbers that moved, without rebuilding boxes, restarting animations or
   * flashing. Works for HTML and SVG (the markup is parsed in a shallow clone of the element).
   */
  function setHTML(el, html) {
    if (!el || el.__html === html) return;
    el.__html = html;
    if (!el.firstChild) { el.innerHTML = html; return; }
    var tmp = el.cloneNode(false);
    tmp.innerHTML = html;
    morphChildren(el, tmp);
  }
  function morphChildren(from, to) {
    var a = Array.prototype.slice.call(from.childNodes), b = Array.prototype.slice.call(to.childNodes);
    for (var i = 0; i < b.length; i++) {
      if (i < a.length) morphNode(a[i], b[i]);
      else from.appendChild(b[i]);
    }
    for (var k = a.length - 1; k >= b.length; k--) from.removeChild(a[k]);
  }
  function morphNode(f, t) {
    if (f.nodeType !== t.nodeType || f.nodeName !== t.nodeName) { f.parentNode.replaceChild(t, f); return; }
    if (f.nodeType === 3 || f.nodeType === 8) { if (f.nodeValue !== t.nodeValue) f.nodeValue = t.nodeValue; return; }
    if (f.nodeType !== 1) return;
    var i, at;
    for (i = f.attributes.length - 1; i >= 0; i--) { at = f.attributes[i].name; if (!t.hasAttribute(at) && at !== 'open') f.removeAttribute(at); }
    for (i = 0; i < t.attributes.length; i++) { at = t.attributes[i]; if (f.getAttribute(at.name) !== at.value) f.setAttribute(at.name, at.value); }
    morphChildren(f, t);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmt(n, d) {
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }

  function signed(n, d) { return (n > 0 ? '+' : n < 0 ? '−' : '±') + fmt(Math.abs(n), d); }

  var fmtClock = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  var fmtDate = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZoneName: 'short' });
  var fmtStamp = new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  var fmtShort = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  var fmtParts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  function parts(t) {
    var o = {};
    fmtParts.formatToParts(new Date(t)).forEach(function (p) { o[p.type] = p.value; });
    o.h = parseInt(o.hour, 10) % 24;
    o.m = parseInt(o.minute, 10);
    return o;
  }

  function dateLine(t) {
    var o = {};
    fmtDate.formatToParts(new Date(t)).forEach(function (p) { o[p.type] = p.value; });
    return o.weekday + ' ' + o.month + ' ' + o.day + ' ' + o.year + ' · ' + (o.timeZoneName || 'PT');
  }

  // "Oct 30, 4:45 PM PDT"
  function stamp(t) { return t == null ? '—' : fmtStamp.format(new Date(t)); }

  function ago(t) {
    if (t == null) return '';
    var min = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (min < 1) return 'just now';
    if (min < 60) return min + ' min ago';
    var h = Math.floor(min / 60);
    if (h < 48) return h + ' h ' + (min % 60) + ' min ago';
    return Math.floor(h / 24) + ' d ago';
  }

  // Age of a reading as a short amber/red chip ("10 h old") when it is past the stale threshold, else ''.
  function ageText(t) { var h = (Date.now() - t) / HOUR; return h >= 48 ? Math.round(h / 24) + ' d' : h >= 10 ? Math.round(h) + ' h' : (Math.round(h * 10) / 10) + ' h'; }
  function ageChip(t, short) {
    var f = t == null ? 'none' : H.freshness(t);
    if (f !== 'stale' && f !== 'very-stale') return '';
    return '<span class="age-chip' + (f === 'very-stale' ? ' red' : '') + '" title="Last reading ' + esc(stamp(t)) + ' — ' + ageText(t) + ' old (source has published nothing newer)">' + (short ? ageText(t) : ageText(t) + ' old') + '</span>';
  }
  function isStale(t) { var f = t == null ? 'none' : H.freshness(t); return f === 'stale' || f === 'very-stale'; }
  // Board rows: one age chip per row, after the name (the oldest stale reading among the given points); the stale
  // cells themselves stay purple and carry their own time in the tooltip.
  function rowAge(pts) {
    var t = null;
    pts.forEach(function (x) { if (x && isStale(x.t) && (t == null || x.t < t)) t = x.t; });
    return t == null ? '' : ageChip(t, true).replace('class="age-chip', 'class="age-chip row-age');
  }

  function staleTag(t) {
    var f = H.freshness(t);
    if (f === 'stale') return ' <span class="tag stale">STALE</span>';
    if (f === 'very-stale') return ' <span class="tag low">STALE &gt;12H</span>';
    return '';
  }

  function readingLine(t, label) {
    if (t == null) return '<p class="reading mono">' + (label || 'Last reading') + ': ' + NA + '</p>';
    return '<p class="reading mono">' + (label || 'Last reading') + ': <time datetime="' + new Date(t).toISOString() + '">' + stamp(t) +
      '</time> · ' + ago(t) + staleTag(t) + '</p>';
  }

  function statusPill(st) {
    return '<span class="status ' + st.level + '"' + (st.reason ? ' title="' + esc(st.reason) + '"' : '') + '><span class="icon" aria-hidden="true">' +
      ICON[st.level] + '</span>' + esc(st.label) + '</span>';
  }

  // A label/value cell. Secondary text (sub, and a "derived"/"model" hint in the label) goes in a
  // dd.sub; in the Overview header it floats as a popover on hover/focus instead of resizing the cell.
  function kv(label, value, unit, cls, sub) {
    var m = /\s*<span class="hint">([^<]*)<\/span>/.exec(label), hint = m ? m[1] : '';
    if (m) label = label.replace(m[0], '');
    var note = (hint ? '<span class="sub-kind">' + hint + '</span>' : '') + (sub || '');
    return '<div' + (note ? ' class="has-pop" tabindex="0"' : '') + '><dt>' + label + '</dt><dd' + (cls ? ' class="' + cls + '"' : '') + '>' + value +
      (unit ? '<span class="unit">' + unit + '</span>' : '') + '</dd>' + (note ? '<dd class="sub">' + note + '</dd>' : '') + '</div>';
  }

  // Value cell: "loading…" before the first fetch, "no data" when the series is absent.
  function val(point, d, unit, cls, sub) {
    if (!state.snap) return { html: LOADING, unit: '', cls: '', sub: '' };
    if (!point) return { html: NA, unit: '', cls: '', sub: sub || '' };
    var st = isStale(point.t);
    return { html: fmt(point.v, d) + (st ? ageChip(point.t) : ''), unit: unit, cls: (cls || '') + (st ? ' is-stale' : ''), sub: sub || '' };
  }

  function kvVal(label, v) { return kv(label, v.html, v.unit, v.cls, v.sub); }

  function isProvisional(q) { return q && /(^|,)P(,|$)/.test(q); }

  function qualText(q) {
    if (!q) return '';
    if (isProvisional(q)) return 'provisional';
    if (/(^|,)A(,|$)/.test(q)) return 'approved';
    return q;
  }

  function projData(p) { return state.snap ? state.snap.projects[p.id] || {} : null; }
  function stData(s) { return state.snap ? state.snap.stations[s.id] || {} : null; }

  function statusOf(e) {
    return e.kind === 'reservoir' ? H.reservoirStatus(e, projData(e), undefined, govTarget(e)) : H.stationStatus(e, stData(e));
  }
  // The board's status for a project code (same lights everywhere, e.g. the Schedule summary); null before data.
  H.boardStatus = function (code) {
    var e = H.projects.filter(function (p) { return p.code === code; })[0];
    return e && state.snap ? statusOf(e) : null;
  };

  // What the pool is judged against today: the published injunction / IRRM target when it is lower than the
  // rule curve (deep drawdowns at LOP, GPR, CGR, HCR, DET, ...: the published target supersedes), else the rule
  // curve. -> { v, label, kind: 'target'|'rule', rule: { t, v } | null } or null. Levels come from the cache
  // filled by loadConsLimits (all reservoirs, once per load).
  function govTarget(p) {
    var d = projData(p), r = d && H.ruleToday(d.rule), now = Date.now(), tv = null, tg = null;
    var lv = H.levels && H.layers ? H.levels.peekProjectLevels(p.code) : null;
    if (lv) { tg = H.layers.targetFor(p.code, lv); var en = tg ? H.levels.pick(lv, tg.id, now) : null; tv = en ? H.levels.evalSeasonal(en, now) : null; }
    if (tv != null && (!r || tv < r.v)) return { v: tv, label: tg.label, kind: 'target', rule: r || null };
    return r ? { v: r.v, label: 'rule curve', kind: 'rule', rule: r } : null;
  }
  // Board tooltip for the "vs target" cell. Any of the rule curve (r), the pool (el) or the target (gv) can be missing
  // while feeds load or are blocked.
  // The issued schedule's target for this dam, when it assumed one or holds an ended published target's last value
  // (data/schedule/latest.json: targetAssumed / targetWhy "… (last value, held since …)"): one more tooltip line.
  var SCHED = { doc: null, at: 0 };
  function schedProject(code) {
    if (H.http && Date.now() - SCHED.at > 30 * 60000) { SCHED.at = Date.now(); H.http.fetchJson('data/schedule/latest.json', {}, 15000, 1).then(function (j) { SCHED.doc = j; renderList(); }, function () { /* no line */ }); }
    var ps = SCHED.doc && SCHED.doc.schedule && SCHED.doc.schedule.projects;
    return ps && ps.filter(function (q) { return q.code === code; })[0];
  }
  function schedTarget(code) {
    var x = schedProject(code);
    if (!x || x.target == null) return '';
    if (x.targetAssumed) return ' · Schedule target ' + fmt(x.target, 1) + ' ft [assumed]: ' + String(x.targetWhy || '').replace(/^assumed:\s*/, '');
    if (/held since/.test(x.targetWhy || '')) return ' · Schedule target ' + fmt(x.target, 1) + ' ft: ' + x.targetWhy;
    return '';
  }
  function govTip(gv, r, el, code) {
    if (!gv) return '';
    var sx = code ? schedTarget(code) : '';
    if (sx) return govTip(gv, r, el) + sx;
    if (gv.kind === 'target') return 'Pool vs the published ' + gv.label + ' ' + fmt(gv.v, 1) + ' ft today (it supersedes the rule curve' + (r && el ? ', ' + fmt(r.v, 1) + ' ft; pool ' + signed(el.v - r.v, 1) + ' ft vs rule' : r ? ', ' + fmt(r.v, 1) + ' ft' : '') + ')';
    return 'Rule curve ' + fmt((r || gv).v, 1) + ' ft today';
  }
  function govShort(g) { return g.kind === 'rule' ? 'rule' : /^[A-Z]{3,}$/.test(g.label) ? g.label : g.label.replace(/ target$/i, ' tgt').toLowerCase();
  }

  function lastIndexBefore(t, arr) {
    var lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (arr[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }

  // ---- Clock + polling -----------------------------------------------------

  function tickClock() {
    var now = Date.now();
    $('#clock').textContent = fmtClock.format(now).replace(/^24/, '00');
    $('#clock-date').textContent = dateLine(now);
    var np = $('#next-poll');
    if (state.fetching) np.textContent = 'fetching…';
    else if (state.nextPollAt) {
      var left = Math.max(0, Math.round((state.nextPollAt - now) / 1000));
      np.textContent = 'next ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    }
  }

  // Keep the previous good series when a single series fails on a later poll;
  // its timestamp keeps ageing so it turns STALE honestly.
  // An incremental poll (next.since set) only holds the last few hours: splice it onto prev.
  // ---- Last good snapshot kept in the browser, so a page opened during an outage shows the last readings (marked
  // stale by their age) instead of an empty board. The full history window is kept (~0.5–1 MB), so the 7-day charts and
  // Compare still have it when USACE is down at the next visit; the last 24 h when that is too big for storage.
  var SNAP_KEY = 'wvhd:snap:v1', SNAP_KEEP = 24 * HOUR, SNAP_MAX_AGE = 7 * DAY;
  function trimSnap(o, from) {
    if (!o || typeof o !== 'object') return o;
    if (Array.isArray(o)) return o.map(function (x) { return trimSnap(x, from); });
    if (Array.isArray(o.t) && Array.isArray(o.v) && o.t.length === o.v.length) {
      var i = 0, n = o.t.length, c = {};
      while (i < n && o.t[i] < from) i++;
      Object.keys(o).forEach(function (k) { c[k] = Array.isArray(o[k]) && o[k].length === n ? o[k].slice(i) : o[k]; });
      return c;
    }
    var out = {};
    Object.keys(o).forEach(function (k) { out[k] = trimSnap(o[k], from); });
    return out;
  }
  function saveSnap(snap) {
    try {
      var s = JSON.stringify({ savedAt: Date.now(), snap: trimSnap(snap, Date.now() - H.SETTINGS.historyDays * DAY) });
      if (s.length >= 2e6) s = JSON.stringify({ savedAt: Date.now(), snap: trimSnap(snap, Date.now() - SNAP_KEEP) });
      if (s.length < 2e6) localStorage.setItem(SNAP_KEY, s);
    } catch (e) { /* storage full or blocked: the board just starts empty next time */ }
  }
  function savedSnap() {
    try {
      var j = JSON.parse(localStorage.getItem(SNAP_KEY) || 'null');
      return j && j.snap && j.snap.projects && Date.now() - j.savedAt < SNAP_MAX_AGE ? j.snap : null;
    } catch (e) { return null; }
  }

  function merge(prev, next) {
    if (!prev) return next;
    var keepFrom = Date.now() - H.SETTINGS.historyDays * DAY;
    H.projects.forEach(function (p) {
      var a = prev.projects[p.id] || {}, b = next.projects[p.id] || (next.projects[p.id] = {});
      Object.keys(p.series).forEach(function (k) {
        if (!p.series[k]) return;
        if (b[k] == null) { if (a[k]) b[k] = a[k]; }
        else if (next.since && k !== 'rule') b[k] = H.spliceSeries(a[k], b[k], keepFrom);
      });
    });
    H.projects.forEach(function (p) {
      if (!p.gage && !p.lake && !p.inGages) return;
      var a = prev.projects[p.id] || {}, b = next.projects[p.id] || (next.projects[p.id] = {});
      ['gage', 'gageHt', 'gageTempC', 'lake'].forEach(function (k) {
        if (!next.sources.usgs.ok || b[k] == null) { if (a[k]) b[k] = a[k]; }
        else if (next.since) b[k] = H.spliceSeries(a[k], b[k], keepFrom);
      });
      // inflow gauges above the pool (FAL: Winberry Creek), one series per site
      if (p.inGages) { var ai = a.inGages || {}, bi = b.inGages || (b.inGages = {});
        p.inGages.forEach(function (g) { if (!next.sources.usgs.ok || bi[g] == null) bi[g] = ai[g] || null; else if (next.since) bi[g] = H.spliceSeries(ai[g], bi[g], keepFrom); }); }
    });
    if (!next.sources.usgs.ok) next.stations = prev.stations;
    else if (next.since) H.stations.forEach(function (st) {
      var a = prev.stations[st.id] || {}, b = next.stations[st.id] || (next.stations[st.id] = {});
      Object.keys(a).forEach(function (k) { b[k] = H.spliceSeries(a[k], b[k], keepFrom); });
    });
    // TMDL temperature gauges (snap.tempSites): kept on a failed request, spliced on an incremental one.
    if (!next.sources.usgs.ok || !next.tempSites) next.tempSites = prev.tempSites || {};
    else if (next.since) Object.keys(prev.tempSites || {}).forEach(function (s) {
      var a = prev.tempSites[s] || {}, b = next.tempSites[s] || (next.tempSites[s] = {});
      ['tempC', 'flow'].forEach(function (k) { b[k] = b[k] ? H.spliceSeries(a[k], b[k], keepFrom) : a[k] || null; });
    });
    if (!next.sources.bpa.ok && prev.bpa) next.bpa = prev.bpa;
    return next;
  }

  // Pool and outflow kept current from USGS when USACE's feed is behind: d.pool = CWMS forebay continued
  // with the USGS lake gage; d.outNow = CWMS outflow continued with the below-dam gage (which USACE's
  // outflow equals reading for reading). The raw CWMS series stay in d.elev / d.out.
  // USGS readings older than the first USACE one (USACE history missing, e.g. only a short saved copy while CWMS is
  // down), put in front; .usgsUntil = the first USACE time.
  function usgsBefore(s, usgs) {
    if (!s || !s.t || !s.t.length || !usgs || !usgs.t || !usgs.t.length) return s;
    var first = s.t[0], n = 0;
    while (n < usgs.t.length && usgs.t[n] < first - 20 * 60000) n++;
    if (!n) return s;
    var out = Object.assign({}, s, { t: usgs.t.slice(0, n).concat(s.t), v: usgs.v.slice(0, n).concat(s.v), q: null });
    out.usgsUntil = first;
    return out;
  }
  function withUsgsFill(snap) {
    if (!snap) return snap;
    H.projects.forEach(function (p) {
      var d = snap.projects[p.id];
      if (!d) return;
      d.pool = usgsBefore(H.continueWith(d.elev, p.lake ? d.lake : null), p.lake ? d.lake : null);
      d.outNow = usgsBefore(H.continueWith(d.out, p.gage ? d.gage : null), p.gage ? d.gage : null);
    });
    return snap;
  }
  function poolOf(d) { return d && (d.pool || d.elev); }
  function outOf(d) { return d && (d.outNow || d.out); }

  // Keep the last good NWS gauge when a later request fails (its forecast keeps its issued time).
  function mergeNwps(prev, next) {
    if (!next) return prev || {};
    if (prev) Object.keys(next).forEach(function (id) {
      if (!next[id].gauge && prev[id] && prev[id].gauge) { next[id].gauge = prev[id].gauge; next[id].stale = true; }
    });
    return next;
  }

  // Keep the last good TDG series when a later request fails (it then ages into STALE).
  function mergeTdg(prev, next) {
    if (prev) Object.keys(next).forEach(function (k) { if (!next[k].series && prev[k] && prev[k].series) next[k] = prev[k]; });
    return next;
  }

  function poll() {
    if (state.fetching) return;
    state.fetching = true;
    clearTimeout(state.pollTimer);
    renderFeed();
    tickClock();
    var nwpsP = H.nwps ? H.nwps.loadAll().catch(function () { return null; }) : Promise.resolve(null);
    var tdgP = H.tdg && H.basinHas('tdg') ? H.tdg.loadAll().catch(function () { return null; }) : Promise.resolve(null);
    var snowP = H.snotel && H.basinHas('snotel') ? H.snotel.load().catch(function () { return null; }) : Promise.resolve(null);
    // Weather loads on its own so a slow forecast service never holds up the agency data.
    if (H.weather) {
      H.weather.load().then(function (r) {
        state.wxErr = r && r.error && state.wx && !state.wx.error ? r.error : null;   // a failed refresh keeps the last good weather, and says so
        if (r && (!r.error || !state.wx || state.wx.error)) state.wx = r;
        if (H.live) { H.live.wx = state.wx; try { document.dispatchEvent(new CustomEvent('hydro:data')); } catch (e) { /* old browsers */ } }
        renderWx(); renderFeed(); renderBalance(); trackEvents();
      });
      H.weather.loadSnotel().then(function (r) { if (r && (!r.error || !state.wxSno || state.wxSno.error)) state.wxSno = r; renderWx(); });
      loadGaugeWeather();
    }
    if (H.inflowFc) H.inflowFc.load().then(function (r) { state.ifc = r; renderBalance(); });
    if (H.fcstGhost) { document.addEventListener('hydro:vintage', function () { renderStrips(); renderBalance(); renderDetails(); }); H.fcstGhost.load(); }
    if (H.outages) H.outages.load().then(function (r) { state.pw = r; renderHazards(); renderMapHazards(); trackEvents(); });
    if (H.hazards) H.hazards.load().then(function (r) {
      // Keep the last good half when one source fails on a later poll.
      if (state.hz && r.firesError && !state.hz.firesError) { r.fires = state.hz.fires; r.firesError = null; r.firesStale = true; }
      if (state.hz && r.alertsError && !state.hz.alertsError) { r.alerts = state.hz.alerts; r.alertsError = null; }
      state.hz = r; renderHazards(); trackEvents();
    });
    // Full 7-day load at start and hourly (picks up agency revisions); otherwise only the last
    // 3 hours, spliced onto what is already loaded, so frequent polls stay light.
    var full = !state.snap || !state.fullAt || Date.now() - state.fullAt > FULL_MS;
    var started = Date.now();
    Promise.all([H.loadAll({ bpaUrl: H.basinHas('bpa') ? BPA_URL : null, basin: H.basinId() === 'willamette' ? null : H.basinId(), since: full ? null : started - 3 * HOUR,
      cwmsSince: full ? null : function (p, key) { var l = H.latest((projData(p) || {})[key]); return l ? l.t - 2 * HOUR : null; } }), nwpsP, tdgP, snowP]).then(function (res) {
      if (full && res[0].sources.cwms.ok) state.fullAt = started;
      if (res[2]) state.tdg = mergeTdg(state.tdg, res[2]);
      if (res[3]) state.snow = res[3].error && state.snow && !state.snow.error ? state.snow : res[3];
      var snap = res[0];
      state.snap = withUsgsFill(merge(state.snap, snap));
      if (snap.sources.cwms.ok || snap.sources.usgs.ok) saveSnap(state.snap);
      if (!state.wxSt) setTimeout(loadGaugeWeather, 0);
      // Strips drawn from the live series (inflow/outflow) must pick up the new points.
      Object.keys(state.strips).forEach(function (k) { if (/\|flows\|(24h|7d)$/.test(k) && state.strips[k] && !state.strips[k].loading) state.strips[k].at = 0; });
      state.nwps = mergeNwps(state.nwps, res[1]);
      // Share the live snapshot with other views (Teacup) — they must not refetch it.
      H.live = { snap: state.snap, nwps: state.nwps, tdg: state.tdg, wx: state.wx };
      try { document.dispatchEvent(new CustomEvent('hydro:data')); } catch (e) { /* old browsers */ }
      document.dispatchEvent(new CustomEvent('hydro:data'));
      loadConsLimits();
      state.fetching = false;
      state.nextPollAt = Date.now() + POLL_MS;
      state.pollTimer = setTimeout(poll, POLL_MS);
      renderAll(true);
      trackEvents();
    });
  }

  // Fall Creek / Blue River: conservation limits from CWMS location levels (once per page load).
  function loadConsLimits() {
    if (!H.levels || !H.teacupCore) return;
    H.projects.forEach(function (p) {
      if (p.consTried) return;   // every reservoir: published targets (govTarget); FAL/BLU: conservation limits
      p.consTried = 'loading';
      H.levels.fetchProjectLevels(p.code).then(function (lv) {
        if (!p.consFromLevels) return;
        var c = H.teacupCore.consLimits(lv, null, Date.now());
        if (c.elevBottom != null && c.elevTop != null && c.elevTop > c.elevBottom) p.cons = c;
      }, function () {}).then(function () { p.consTried = true; renderAll(false); });
    });
  }

  // ---- Feed status ---------------------------------------------------------

  // When USACE stopped answering: data/glance.json feeds.usace.since (the alerts run's record of the outage), else the
  // newest USACE reading this page holds, else null (no time shown). Never the browser's own first failure.
  var FEEDS = { doc: null, at: 0 };
  function outageSince(s) {
    if (H.http && Date.now() - FEEDS.at > 10 * 60000) { FEEDS.at = Date.now(); H.http.fetchJson(H.basinDir() + 'glance.json?t=' + Math.floor(Date.now() / 600000), {}, 15000, 1).then(function (j) { FEEDS.doc = j && j.feeds || null; renderFeed(); }, function () { /* no record */ }); }
    var u = FEEDS.doc && FEEDS.doc.usace, t = u && !u.ok && u.since ? Date.parse(u.since) : NaN;
    if (isFinite(t)) return t;
    var newest = null;
    if (s && s.projects) H.projects.forEach(function (p) {
      var d = s.projects[p.id] || {};
      Object.keys(p.series || {}).forEach(function (k) { if (k === 'rule' || !p.series[k]) return; var l = H.latest(d[k]); if (l && l.t <= Date.now() && (newest == null || l.t > newest)) newest = l.t; });
    });
    return newest;
  }

  function renderFeed() {
    var s = state.snap, dot = $('#live-dot'), label = $('#live-label'), btn = $('#refresh');
    btn.disabled = state.fetching;
    btn.textContent = '↻';
    btn.classList.toggle('spin', !!state.fetching);
    if (!s) {
      dot.className = 'live-dot pending';
      label.textContent = state.fetching ? 'CONNECTING' : 'OFFLINE';
      return;
    }
    var src = s.sources, cw = src.cwms, cwTotal = cw.ok + cw.failed + cw.empty;
    var bpaAge = s.bpa ? H.freshness(s.bpa.latest.epochMs) : 'none';
    var okCount = (src.usgs.ok ? 1 : 0) + (cw.ok > 0 ? 1 : 0);
    var full = src.usgs.ok && cw.ok === cwTotal;
    dot.className = 'live-dot ' + (full ? 'normal' : okCount ? 'watch' : 'low');
    label.textContent = state.fetching ? 'UPDATING' : full ? 'LIVE' : okCount ? 'PARTIAL' : 'OFFLINE';
    $('#last-fetch').textContent = fmtClock.format(s.fetchedAt).replace(/^24/, '00').slice(0, 5);

    var b = [];
    var us = H.usgsState || {}, via = src.usgs.via || us.lastUsed, viaName = via === 'legacy' ? 'legacy' : 'Water Data API';
    b.push(src.usgs.ok
      ? '<span class="badge ' + (us.fellBack ? 'warn' : 'ok') + '" title="' + esc((H.USGS_SOURCES || {})[via] || '') + (us.fellBack ? ' (the chosen source failed: ' + (us.error || '') + ')' : '') + '">USGS ✓ ' + src.usgs.series + ' series · ' + viaName + (us.fellBack ? ' (fallback)' : '') + '</span>'
      : '<span class="badge err" title="' + esc(src.usgs.error || '') + '">USGS ✕ ' + esc(src.usgs.error || 'failed') + '</span>');
    var sw = $('#usgs-src');
    if (sw) sw.querySelectorAll('[data-usgs-source]').forEach(function (bt) { bt.setAttribute('aria-pressed', bt.getAttribute('data-usgs-source') === (us.source || 'api') ? 'true' : 'false'); });
    // How far behind USACE's public feed is: newest forebay reading across the projects.
    var cwNew = null;
    H.projects.forEach(function (p) { var l = H.latest((s.projects[p.id] || {}).elev); if (l && (cwNew == null || l.t > cwNew)) cwNew = l.t; });
    var behind = cwNew != null ? (Date.now() - cwNew) / HOUR : null, lag = behind != null && behind > H.SETTINGS.staleHours;
    // USACE not answering (CWMS requests failing, or the circuit breaker in js/data.js open) and no forebay reading to age.
    var hs = H.http && H.http.status ? H.http.status() : null, down = cwNew == null && (cw.failed > 0 || !!(hs && hs.down));
    var bn = $('#stale-banner');
    // which series, per dam, and what stands in (js/feedhealth.js): a fold-out list under the banner line
    var FH = H.feedHealth, fh = FH ? FH.scan(H.projects, s.projects, Date.now(), H.SETTINGS.staleHours) : [], fhN = FH ? FH.count(fh) : 0;
    state.feedRows = fh; if (FH) FH.rows = fh;   // Compare reads it too
    var fhList = fhN ? '<details class="fh"><summary>' + fhN + ' USACE series behind at ' + fh.length + ' dam' + (fh.length > 1 ? 's' : '') + ' · which, and what is shown instead</summary>' + FH.listHTML(fh, stamp, esc) + '</details>' : '';
    if (bn && down) {
      var since = outageSince(s);
      bn.hidden = false;
      setHTML(bn, '<span class="sb-ic" aria-hidden="true">!</span><div><b>USACE data not responding' + (since != null ? ' since ' + esc(stamp(since)) : '') + '</b> — ' +
        'pool levels come from USGS lake gages (shown <u class="sb-u">dotted</u>); inflow, storage and % full are unavailable until USACE answers.' + fhList + '</div>');
    } else if (bn && !lag && fhN) {
      // some dams' series behind while the rest are current
      bn.hidden = false;
      setHTML(bn, '<span class="sb-ic" aria-hidden="true">!</span><div><b>Some USACE series are behind</b> — ' + fh.map(function (r) { return r.code; }).join(', ') + '; values marked <span class="age-chip">old</span> or <u class="sb-u">dotted</u>.' + fhList + '</div>');
    } else if (bn) {
      bn.hidden = !lag;
      if (lag) setHTML(bn, '<span class="sb-ic" aria-hidden="true">!</span><div><b>USACE data delayed ' + ageText(cwNew) + '</b> — USACE\'s public feed has published nothing since ' + esc(stamp(cwNew)) + '. ' +
        'Pool levels (and outflow where a gage is below the dam) are carried on from USGS gages and shown <u class="sb-u">dotted</u>; values marked <span class="age-chip">old</span> are USACE\'s last readings (inflow, storage, % full, Lookout Point and Green Peter outflow, Blue River pool).' + fhList + '</div>');
    }
    b.push('<span class="badge ' + (lag ? 'warn' : cw.ok === cwTotal ? 'ok' : cw.ok ? 'warn' : 'err') + '" title="' + esc((lag ? 'USACE has published nothing newer than ' + stamp(cwNew) + '; pool and outflow are carried on from the USGS lake and below-dam gages where they exist.\n' : '') + cw.errors.join('\n')) + '">USACE CWMS ' +
      (lag ? fmt(behind, 1) + ' h behind' : (cw.ok === cwTotal ? '✓ ' : '') + cw.ok + '/' + cwTotal + ' series') + '</span>');
    if (src.bpa.ok && bpaAge === 'fresh') b.push('<span class="badge ok">BPA file ✓ ' + ago(s.bpa.latest.epochMs) + '</span>');
    else if (s.bpa) b.push('<span class="badge warn">BPA file stale · ' + ago(s.bpa.latest.epochMs) + '</span>');
    else b.push('<span class="badge err" title="' + esc(src.bpa.error || '') + '">BPA file ✕ ' + esc(src.bpa.error || 'missing') + '</span>');
    if (state.nwps) {
      var lids = Object.keys(state.nwps).filter(function (id) { return state.nwps[id].lid; });
      var okN = lids.filter(function (id) { return state.nwps[id].gauge; }).length;
      b.push('<span class="badge ' + (okN === lids.length ? 'ok' : okN ? 'warn' : 'err') + '" title="NOAA NWPS flood categories + NWS/NWRFC forecasts">NOAA NWPS ' +
        (okN === lids.length ? '✓ ' : '') + okN + '/' + lids.length + ' gauges</span>');
    }
    if (state.tdg) {
      var tk = Object.keys(state.tdg), tok = tk.filter(function (k) { return state.tdg[k].series && state.tdg[k].series.t.length; }).length;
      b.push('<span class="badge ' + (tok === tk.length ? 'ok' : tok ? 'warn' : 'err') + '" title="CWMS TDG % saturation, Dexter + Cougar tailwater">CWMS TDG ' + (tok === tk.length ? '✓ ' : '') + tok + '/' + tk.length + '</span>');
    }
    // Weather model (Open-Meteo): rain, wind and the precipitation strips depend on it.
    if (state.wx) b.push(state.wx.error
      ? '<span class="badge err" title="' + esc(state.wx.error) + '">Weather ✕ ' + esc(String(state.wx.error).slice(0, 40)) + '</span>'
      : state.wxErr ? '<span class="badge warn" title="' + esc('Last refresh failed: ' + state.wxErr + ' — showing the weather from ' + stamp(state.wx.fetchedAt)) + '">Weather: refresh failed</span>'
        : '<span class="badge ok" title="Open-Meteo weather model: basin rain, wind, forecasts">Weather ✓</span>');
    if (state.snow) {
      var sn = H.snotel.STATIONS.length, sok = H.snotel.STATIONS.filter(function (x) { return state.snow.stations[x.triplet]; }).length;
      b.push('<span class="badge ' + (sok === sn ? 'ok' : sok ? 'warn' : 'err') + '" title="NRCS SNOTEL daily snowpack">SNOTEL ' + (sok === sn ? '✓ ' : '') + sok + '/' + sn + '</span>');
    }
    $('#data-pill').title = 'Data checked ' + stamp(s.fetchedAt) + ' · click for each source';
    setHTML($('#feed-badges'), b.join(''));
  }

  // ---- Totals --------------------------------------------------------------

  function sparkSVG(t, v, opts) {
    opts = opts || {};
    var w = 200, h = opts.h || 44, pad = 3;
    if (!t || t.length < 2) return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true"></svg>';
    var t0 = opts.t0 != null ? opts.t0 : t[0], t1 = opts.t1 != null ? opts.t1 : t[t.length - 1];
    var lo = Math.min.apply(null, v), hi = Math.max.apply(null, v), span = hi - lo || Math.abs(hi) * 0.01 || 1;
    lo -= span * 0.15; hi += span * 0.15;
    var x = function (tt) { return ((tt - t0) / (t1 - t0 || 1)) * w; };
    var y = function (vv) { return pad + (1 - (vv - lo) / (hi - lo)) * (h - 2 * pad); };
    var d = '';
    for (var i = 0; i < t.length; i++) d += (i ? 'L' : 'M') + x(t[i]).toFixed(1) + ' ' + y(v[i]).toFixed(1);
    return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<path class="area" d="' + d + 'L' + x(t[t.length - 1]).toFixed(1) + ' ' + h + 'L' + x(t[0]).toFixed(1) + ' ' + h + 'Z"/>' +
      '<path class="line" d="' + d + '"/></svg>';
  }

  // Last 24 h of a series (relative to now).
  function window24(s) {
    if (!s || !s.t.length) return null;
    var start = Date.now() - 24 * HOUR, i = lastIndexBefore(start, s.t) + 1;
    return { t: s.t.slice(i), v: s.v.slice(i), t0: start, t1: Date.now() };
  }

  function renderTotals() {
    var s = state.snap;

    var c = { normal: 0, watch: 0, low: 0 }, rep = 0, stale = 0, none = 0;
    all.forEach(function (e) {
      if (!s) return;
      var t = e.kind === 'reservoir' ? (H.latest(poolOf(projData(e))) || {}).t : newestStation(e);
      var f = H.freshness(t);
      if (f === 'fresh') rep++; else if (f === 'none') none++; else stale++;
    });
    // Sites reporting: part of the data pill in the top bar (detail line in its popover).
    var sb = $('#sites-badge'), sd = $('#sites-detail');
    if (sb && s) {
      sb.className = rep === all.length ? '' : 'dp-warn';
      sb.textContent = rep + '/' + all.length + ' sites';
      if (sd) sd.textContent = rep + ' of ' + all.length + ' reservoirs and gauges reported within ' + H.SETTINGS.staleHours + ' h' +
        (stale ? ' · ' + stale + ' stale' : '') + (none ? ' · ' + none + ' no data' : '') + '.';
    }
    // BPA-wide hydro (not Willamette-specific): one reference line in the data pill's popover.
    var bpa = s && s.bpa, bl = bpa && bpa.latest, bpl = $('#bpa-line');
    if (bpl) bpl.innerHTML = !bl ? '' : 'BPA-wide hydro <b class="mono">' + fmt(bl.hydroMW) + ' MW</b> at ' + esc(stamp(bl.epochMs)) +
      ' <span class="hint">(all hydro in BPA’s area, not Willamette-specific · <a href="' + esc(bpa.source) + '" target="_blank" rel="noopener">BPA ↗</a>)</span>';
    renderBalance();
  }

  // Basin balance: total inflow vs total release across the 10 reservoirs, the net (filling / drafting),
  // conservation storage with its 24 h change, and which projects move most. One compact card.
  function renderBalance() {
    var box = $('#totals'), s = state.snap;
    if (!box) return;
    if (!s) { setHTML(box, '<div class="bal"><p class="na loading">Loading…</p></div>'); return; }
    var now = Date.now(), inSum = 0, outSum = 0, n = 0, per = [];
    H.projects.forEach(function (p) {
      var d = projData(p), i = d && H.latest(d.inflow), o = d && H.latest(outOf(d));
      if (!i || !o || H.freshness(i.t) !== 'fresh' || H.freshness(o.t) !== 'fresh') return;
      n++; inSum += i.v; outSum += o.v; per.push({ p: p, net: i.v - o.v });
    });
    var net = inSum - outSum, afd = net * 1.9835;
    // NWRFC inflow forecast, next 24 h: mean of each project's forecast over the next 24 h (hourly samples);
    // projects without a forecast are held at their current inflow. Net if releases hold.
    var fc = state.ifc && state.ifc.projects, fIn = 0, fN = 0, fPeak = null;
    if (fc && n) per.forEach(function (x) {
      var f = fc[x.p.code], d = projData(x.p), cur = H.latest(d.inflow).v, sum = 0, k = 0;
      if (f && f.t.length && f.t[f.t.length - 1] >= now + 12 * HOUR) {
        for (var h = 1; h <= 24; h++) { var v = H.interpolate(f, now + h * HOUR); if (v != null) { sum += v; k++; } }
      }
      if (k) { fIn += sum / k; fN++; } else fIn += cur;
    });
    var fNet = fN ? fIn - outSum : null;
    // Conservation storage now and 24 h ago (same projects both times).
    var num = 0, num0 = 0, den = 0, sn = 0, stotal = 0, stNew = null;
    H.projects.forEach(function (p) {
      if (!p.cons || p.cons.storBottom == null || p.cons.storTop == null) return;
      stotal++;
      var d = projData(p), st = d && d.stor, l = st && H.latest(st);
      if (!l || H.freshness(l.t) === 'none' || H.freshness(l.t) === 'very-stale') return;
      var v0 = H.interpolate(st, l.t - DAY);
      if (v0 == null) return;
      sn++; den += p.cons.storTop - p.cons.storBottom;
      num += Math.max(0, l.v - p.cons.storBottom); num0 += Math.max(0, v0 - p.cons.storBottom);
      if (stNew == null || l.t > stNew) stNew = l.t;
    });
    var pct = den ? num / den * 100 : null, dPct = den ? (num - num0) / den * 100 : null;
    per.sort(function (a, b) { return b.net - a.net; });
    var chip = function (x) { return '<button type="button" class="bal-chip" data-sel="' + x.p.id + '" title="' + esc(x.p.name) + ': inflow − outflow">' + esc(x.p.code) + ' <b class="mono">' + signed(x.net, 0) + '</b></button>'; };
    var fill = per.filter(function (x) { return x.net > 50; }).slice(0, 2), draft = per.filter(function (x) { return x.net < -50; }).slice(-2).reverse();
    var state0 = Math.abs(net) < 100 ? { cls: 'steady', lab: 'Balanced' } : net > 0 ? { cls: 'fill', lab: 'Filling' } : { cls: 'draft', lab: 'Drafting' };
    var tip = 'Sum of the latest USACE computed inflow and outflow at the ' + n + ' of ' + H.projects.length + ' reservoirs reporting both. Net × 1.98 = acre-feet per day.';
    var bpa = s.bpa, bl = bpa && bpa.latest, bfr = bl ? H.freshness(bl.epochMs) : 'none';
    var movers = (fill.length ? '<span class="bal-mg"><span class="bal-ml">Filling most</span>' + fill.map(chip).join('') + '</span>' : '') + (draft.length ? '<span class="bal-mg"><span class="bal-ml">Drafting most</span>' + draft.map(chip).join('') + '</span>' : '');
    setHTML(box, '<div class="bal">' +
      '<div class="bal-head"><span class="bal-t">Basin balance</span>' + (n ? '<span class="bal-st ' + state0.cls + '">' + state0.lab + '</span>' : '<span class="age-chip" title="Needs current USACE computed inflow and outflow">USACE data delayed</span>') +
        '<span class="bal-n" title="' + esc(tip) + '">' + n + '/' + H.projects.length + ' reporting</span></div>' +
      // one dense strip: inflow, release, net, storage, runoff, BPA, water year (filling / drafting most beside it)
      '<div class="bal-row bal-grid' + (H.basinHas('bpa') ? '' : ' no-bpa') + '">' +
        '<div class="bal-k"><span class="bal-l">Inflow</span><div class="bal-v"><b class="mono">' + (n ? fmt(inSum) : NA) + '</b><i>cfs</i></div>' +
          (fN ? '<div class="bal-s" title="NWRFC inflow forecast, mean of the next 24 h, summed over ' + fN + ' forecast projects; the other ' + (n - fN) + ' held at their current inflow">next 24 h <b class="mono ' + (fIn > inSum * 1.05 ? 'up' : fIn < inSum * 0.95 ? 'dn' : '') + '">' + fmt(Math.round(fIn / 10) * 10) + '</b></div>' : '') + '</div>' +
        '<div class="bal-k" title="Total release of the ' + n + ' reservoirs reporting"><span class="bal-l">Release</span><div class="bal-v"><b class="mono">' + (n ? fmt(outSum) : NA) + '</b><i>cfs</i></div></div>' +
        '<div class="bal-k bal-net ' + state0.cls + '"><span class="bal-l">Net</span><div class="bal-v"><b class="mono">' + (n ? signed(net, 0) : NA) + '</b><i>cfs</i></div>' +
          (n ? '<div class="bal-s"><b class="mono">' + signed(afd, 0) + '</b> ac-ft/day</div>' : '') +
          (fNet != null ? '<div class="bal-s" title="Forecast inflow (next 24 h mean) minus today\'s release, if releases hold">next 24 h <b class="mono">' + signed(Math.round(fNet / 10) * 10, 0) + '</b></div>' : '') + '</div>' +
        '<div class="bal-k bal-stor" title="Basin conservation storage, USACE definition: ' + sn + ' of ' + stotal + ' projects with storage"><span class="bal-l">Storage</span><div class="bal-v"><b class="mono' + (stNew != null && isStale(stNew) ? ' is-stale' : '') + '">' + (pct != null ? fmt(pct, 1) : NA) + '</b><i>%</i>' + (stNew != null ? ageChip(stNew, true) : '') + '</div>' +
          (pct != null ? '<div class="bal-bar"><span style="width:' + Math.max(0, Math.min(100, pct)).toFixed(1) + '%"></span></div>' : '') +
          (dPct != null ? '<div class="bal-s"><b class="mono">' + signed(dPct, 1) + '</b> pts / 24 h</div>' : '') + '</div>' +
      runoffCell() +
        (H.basinHas('bpa') ? '<div class="bal-k bal-bpa" title="All hydro in BPA\'s balancing authority (Columbia basin, federal + other), not Willamette-specific. Source: BPA, copied every 30 min"><span class="bal-l">BPA hydro</span><div class="bal-v"><b class="mono">' + (bl && bfr !== 'very-stale' ? fmt(bl.hydroMW) : NA) + '</b><i>MW</i></div>' +
          (bl ? '<div class="bal-s">BPA-wide · ' + esc(fmtClock.format(bl.epochMs).replace(/^24/, '00').slice(0, 5)) + (bfr !== 'fresh' ? ' <span class="tag watch">STALE</span>' : '') + '</div>' : '') + '</div>' : '') + wyCell() + '</div>' +
      (movers ? '<div class="bal-movers">' + movers + '</div>' : '') +
      '</div>');
  }

  // ---- Water year so far vs normal (data/water-year/status.json, from the data session): one verdict, its three
  // measures, and the sub-basins on hover. A true read of whether the conservation targets can be met in a dry year. ----
  var WY = { doc: null, at: 0 }, WY_CLS = { dry: 'dry', 'below normal': 'below', normal: 'near', wet: 'wet' };
  function wyLoad() {
    if (!H.http || Date.now() - WY.at < 60 * 60000) return;
    WY.at = Date.now();
    H.http.fetchJson(H.basinDir() + 'wetdry/latest.json', {}, 15000, 1).then(function (j) { WY.doc = j; renderBalance(); }, function () { WY.doc = { missing: true }; renderBalance(); });
  }
  function pctTxt(v) { return v == null ? '—' : fmt(v, 0) + '%'; }
  function wyPart(x, k) { var o = x && x[k]; return o && (k !== 'swe' || o.counted !== false) ? o.pct : null; }
  function wyCap(v) { return v ? v.charAt(0).toUpperCase() + v.slice(1) : '—'; }
  function wyCell() {
    wyLoad();
    var d = WY.doc, b = d && d.basin, head = '<span class="bal-l">Water year' + (d && d.wy ? ' ' + esc(String(d.wy)) : '') + '</span>';
    if (!b) return '<div class="bal-k bal-wy">' + head + '<div class="bal-v"><b class="mono">' + (d ? NA : '…') + '</b></div>' + (d && d.missing ? '<div class="bal-s">not published yet</div>' : '') + '</div>';
    var parts = function (x) { return ['precip', 'runoff', 'swe', 'wsf'].map(function (k) { var v = wyPart(x, k); return v == null ? '' : ({ precip: 'precip', runoff: 'runoff', swe: 'snow', wsf: 'Apr–Sep fcst' })[k] + ' ' + pctTxt(v); }).filter(Boolean).join(' · '); };
    var subs = (d.subs || []).map(function (x) { return x.name + ': ' + wyCap(x.verdict) + ' ' + pctTxt(x.pct) + (parts(x) ? ' · ' + parts(x) : ''); });
    var tip = 'Water year to date vs normal (' + (d.normals || 'WY1991–2020') + '): ' + pctTxt(b.pct) + ', the mean of the parts shown.' + (subs.length ? '\n' + subs.join('\n') : '');
    var sw = wyPart(b, 'swe'), wsf = wyPart(b, 'wsf');
    return '<div class="bal-k bal-wy wy-' + (WY_CLS[b.verdict] || 'near') + '" title="' + esc(tip) + '">' + head +
      '<div class="bal-v"><b class="wy-v">' + esc(wyCap(b.verdict).toUpperCase()) + '</b><i class="mono">' + pctTxt(b.pct) + '</i></div>' +
      '<div class="bal-s">precip <b class="mono">' + pctTxt(wyPart(b, 'precip')) + '</b> · runoff <b class="mono">' + pctTxt(wyPart(b, 'runoff')) + '</b></div>' +
      '<div class="bal-s">' + (wsf != null ? 'Apr–Sep fcst <b class="mono">' + pctTxt(wsf) + '</b>' + (sw != null ? ' · ' : '') : '') + (sw != null ? 'snow <b class="mono">' + pctTxt(sw) + '</b>' : wsf == null ? 'snow <b class="mono">—</b>' : '') + ' of normal</div></div>';
  }
  // Expected runoff, next 72 h (a cell of the basin balance strip). Rain itself is on the rain chart and the board.
  function runoffCell() {
    return '<div class="bal-k bal-runoff"><span class="bal-l">Runoff · 72 h</span>' + (runoffLine() || '<div class="bal-v"><b class="mono">—</b></div><div class="bal-s">dry</div>') + '</div>';
  }

  // ---- Expected runoff, next 72 h (js/snowmelt.js): rain vs snow by freezing level, rain-on-snow melt ------------

  var RO_HOURS = 72, roRt = {};
  // Elevation–storage rating for the pool-rise figure (cached by js/ratings.js; re-render when it lands).
  function roRating(code) {
    var c = roRt[code];
    if (c || !H.ratings) return c || null;
    var def = H.ratings.cwmsDefs('storage', code)[0];
    if (!def) return (roRt[code] = { error: 'no rating' });
    roRt[code] = { loading: true };
    H.ratings.load(def).then(function (en) { roRt[code] = en.data && en.data.kind === '1d' ? { xs: en.data.xs, ys: en.data.ys } : { error: 'shape' }; },
      function () { roRt[code] = { error: 'failed' }; }).then(function () { renderBalance(); renderSnow(); if (H.inflowSmooth && H.inflowSmooth.BEST[code]) renderList(); });
    return roRt[code];
  }
  // { CODE: { code, area, o, pack } } for every basin with a weather series, or null.
  function runoffOutlook() {
    var SM = H.snowmelt, W = H.weather;
    if (!SM || !W || !state.wx || !state.wx.basins) return null;
    var now = Date.now(), out = {}, any = false;
    W.CODES.forEach(function (c) {
      var s = state.wx.basins[c];
      if (!s || !s.t || !s.t.length) return;
      var pb = SM.PACK_BASIN[c], sts = pb && H.snotel ? H.snotel.STATIONS.filter(function (x) { return x.basin === pb; }) : [];
      var pk = state.snow && state.snow.stations ? SM.pack(sts, state.snow.stations) : null;
      var rc = H.runoff && H.runoff._cache[c], ratio = rc && typeof rc.ratio === 'number' && !rc.fallback ? rc.ratio : null, area = W.localArea(c);
      out[c] = { code: c, area: area, pack: pk, o: SM.outlook(s, now, RO_HOURS, { code: c, area: area, ratio: ratio, pack: pk }) };
      any = true;
    });
    return any ? out : null;
  }
  // Pool rise from storing `acft` at the project's current pool (releases held), or null.
  function roRise(code, acft) {
    var p = H.projects.filter(function (x) { return x.code === code; })[0];
    if (!p || p.noStorage || code === 'DEX' || !(acft >= 100)) return null;
    var rt = roRating(code), el = H.latest(poolOf(projData(p) || {}));
    if (!rt || !rt.xs || !el) return null;
    var pr = H.runoff.poolRise(rt.xs, rt.ys, el.v, acft);
    return pr.error ? null : pr;
  }
  function acft(v) { return fmt(v < 1000 ? Math.round(v / 10) * 10 : Math.round(v / 100) * 100); }
  function kacft(v) { return v >= 9950 ? fmt(v / 1000, 0) + 'k' : v >= 1000 ? fmt(v / 1000, 1) + 'k' : fmt(Math.round(v / 10) * 10); }
  // One line under the basin rain: "≈ 4,200 ac-ft runoff 72 h · +1.1 ft CGR · ❄ melt". Details in its tooltip.
  function runoffLine() {
    var per = runoffOutlook(), SM = H.snowmelt;
    if (!per) return '';
    var list = Object.keys(per).map(function (k) { return per[k]; }), t = SM.total(list);
    if (t.kind === 'dry' || (t.runoffAcft < 50 && t.storedAcft < 50)) return '';   // dry: nothing to add
    var top = null;
    list.forEach(function (x) { var r = roRise(x.code, x.o.runoffAcft); if (r && r.dElev >= 0.05 && (!top || r.dElev > top.r.dElev)) top = { c: x.code, r: r }; });
    var rows = list.filter(function (x) { return x.o.runoffAcft >= 10 || x.o.storedAcft >= 10; }).sort(function (a, b) { return b.o.runoffAcft - a.o.runoffAcft; }).map(function (x) {
      var o = x.o, r = roRise(x.code, o.runoffAcft);
      return x.code + ' ' + acft(o.runoffAcft) + ' ac-ft' + (r ? ' (' + signed(r.dElev, 1) + ' ft)' : '') + (o.meltAcft >= 10 ? ' · melt ' + acft(o.meltAcft) : '') + (o.storedAcft >= 10 ? ' · snow held ' + acft(o.storedAcft) : '');
    });
    var tip = 'Expected runoff into the reservoirs, next 72 h, in acre-feet (af): ' + inch(t.rainIn) + ' in of rain and ' + inch(t.snowIn) + ' in of snow (basin mean)' +
      (t.meltAcft >= 10 ? '; rain on the snowpack adds about ' + fmt(t.meltIn, 1) + ' in of melt' : '') + '.\n' + rows.join('\n') +
      '\nVolumes in acre-feet (af). Snow above the snow level (1,000 ft below the model freezing level) is held, not runoff. Runoff = (rain + melt) × runoff ratio (0.4 unless derived), local drainage areas; pool rise with releases held. Rough estimate — see Sources.';
    // Most important first (one line, ellipsis): what the snow does, the runoff, the largest pool rise.
    // One line, one accent (the pool rise), volumes in acre-feet (unit in the tooltip): "❄ 173k → +18 ft LOP"
    // (❄ = rain on snow adds melt), or "❄ 220k held · 5.6k" (held · runoff) when most of it falls as snow.
    var rise = top ? ' → <b class="up">' + signed(top.r.dElev, top.r.dElev < 10 ? 1 : 0) + ' ft</b> ' + top.c : ' runoff';
    var body = t.kind === 'snow' ? '❄ <b>' + kacft(t.storedAcft) + '</b> held · ' + kacft(t.runoffAcft)
      : (t.kind === 'ros' ? '❄ ' : '') + '<b>' + kacft(t.runoffAcft) + '</b>' + (top ? '' : ' af') + rise;
    return '<div class="bal-s bal-ro" title="' + esc(tip) + '">' + body + '</div>';
  }
  // Forward line for a snow-card basin: { cls, lab, line, tip } when the next 72 h store snow or melt it, else null.
  function snowOutlook(codes, per) {
    if (!per || !H.snowmelt) return null;
    var t = H.snowmelt.total(codes.map(function (c) { return per[c]; }).filter(Boolean));
    if (t.kind === 'ros') return { cls: 'ros', html: 'Next 72 h · rain on snow: <b>+' + fmt(t.meltIn, 1) + ' in melt ≈ ' + acft(t.meltAcft) + ' af</b>',
      tip: 'Rain is forecast on the snowpack: about ' + fmt(t.meltIn, 1) + ' in of melt (USACE rain-on-snow equation, capped at the SWE) adds ≈ ' + acft(t.meltAcft) + ' ac-ft to ≈ ' + acft(t.runoffAcft) + ' ac-ft of runoff into ' + codes.join(', ') + '.' };
    if (t.kind === 'snow' && t.storedAcft >= 100) return { cls: 'snow', html: 'Next 72 h · new snow: <b>' + acft(t.storedAcft) + ' af held</b> (' + fmt(t.snowIn, 1) + ' in)',
      tip: 'Most of the forecast precipitation falls above the snow level: ≈ ' + acft(t.storedAcft) + ' ac-ft held as snow, not runoff now (runoff ≈ ' + acft(t.runoffAcft) + ' ac-ft into ' + codes.join(', ') + ').' };
    return null;
  }

  function newestStation(st) {
    var d = stData(st), n = null;
    st.params.forEach(function (k) { var l = H.latest(d[k]); if (l && (n == null || l.t > n)) n = l.t; });
    return n;
  }

  // ---- Gauge ---------------------------------------------------------------

  function polar(cx, cy, r, deg) {
    var a = (deg * Math.PI) / 180;
    return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  }

  function arc(cx, cy, r, a0, a1) {
    var p0 = polar(cx, cy, r, a0), p1 = polar(cx, cy, r, a1);
    return 'M' + p0[0].toFixed(2) + ' ' + p0[1].toFixed(2) + 'A' + r + ' ' + r + ' 0 ' + (a1 - a0 > 180 ? 1 : 0) + ' 1 ' + p1[0].toFixed(2) + ' ' + p1[1].toFixed(2);
  }

  function fracToDeg(f) { return -120 + 240 * Math.max(0, Math.min(1, f)); }

  /*
   * Elevation gauge. The arc spans the conservation pool (or Dexter's power-pool band)
   * in feet; the needle is the live pool elevation, the amber tick the USACE rule curve.
   */
  function gaugeSVG(key, o) {
    var cx = 60, cy = 56, R = 42, span = o.max - o.min;
    var frac = o.value == null ? null : (o.value - o.min) / span;
    var s = '<svg class="gauge" viewBox="0 0 120 112" role="img" aria-label="' + esc(o.aria) + '">';
    s += '<circle class="face" cx="' + cx + '" cy="' + cy + '" r="54"/>';
    s += '<path class="track" d="' + arc(cx, cy, R, -120, 120) + '"/>';
    if (frac != null && frac > 0.002) s += '<path class="fill" d="' + arc(cx, cy, R, -120, fracToDeg(frac)) + '"/>';
    for (var i = 0; i <= 10; i++) {
      var a = fracToDeg(i / 10), major = i % 5 === 0;
      var p0 = polar(cx, cy, major ? 30 : 33, a), p1 = polar(cx, cy, 37, a);
      s += '<line class="tick' + (major ? ' major' : '') + '" x1="' + p0[0].toFixed(2) + '" y1="' + p0[1].toFixed(2) + '" x2="' + p1[0].toFixed(2) + '" y2="' + p1[1].toFixed(2) + '"/>';
    }
    if (o.marker != null) {
      var ra = fracToDeg((o.marker - o.min) / span), q0 = polar(cx, cy, 36, ra), q1 = polar(cx, cy, 52, ra);
      s += '<line class="rule" x1="' + q0[0].toFixed(2) + '" y1="' + q0[1].toFixed(2) + '" x2="' + q1[0].toFixed(2) + '" y2="' + q1[1].toFixed(2) + '"><title>USACE rule curve ' + fmt(o.marker, 1) + ' ft</title></line>';
    }
    var l0 = polar(cx, cy, 30, -120), l1 = polar(cx, cy, 30, 120);
    s += '<text class="scale" x="' + (l0[0] - 6).toFixed(1) + '" y="' + (l0[1] + 10).toFixed(1) + '">' + fmt(o.min) + '</text>';
    s += '<text class="scale" x="' + (l1[0] + 6).toFixed(1) + '" y="' + (l1[1] + 10).toFixed(1) + '" text-anchor="end">' + fmt(o.max) + '</text>';
    if (frac != null) {
      var deg = fracToDeg(frac), from = state.angles[key] != null ? state.angles[key] : -120;
      s += '<line class="needle" x1="' + cx + '" y1="' + cy + '" x2="' + cx + '" y2="' + (cy - 38) + '" data-deg="' + deg.toFixed(1) +
        '" data-key="' + key + '" style="transform-origin:' + cx + 'px ' + cy + 'px;transform:rotate(' + from + 'deg)"/>';
    }
    s += '<circle class="hub" cx="' + cx + '" cy="' + cy + '" r="4"/>';
    s += '<text class="val' + (o.small ? ' small' : '') + '" x="' + cx + '" y="' + (cy + 40) + '">' + esc(o.center) + '</text>';
    s += '<text class="cap" x="' + cx + '" y="' + (cy + 50) + '">' + esc(o.caption) + '</text>';
    return s + '</svg>';
  }

  function sweepNeedles(root) {
    var needles = (root || document).querySelectorAll('.needle[data-deg]');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        needles.forEach(function (n) {
          n.style.transform = 'rotate(' + n.getAttribute('data-deg') + 'deg)';
          state.angles[n.getAttribute('data-key')] = +n.getAttribute('data-deg');
        });
      });
    });
  }

  function reservoirGauge(p, key) {
    var d = projData(p), e = d && H.latest(poolOf(d)), r = d && H.ruleToday(d.rule);
    if (!p.cons && !p.powerPool) {
      // Conservation limits not loaded yet (or not published): scale on recent pool and rule values.
      var vals = [];
      if (d && poolOf(d)) vals = vals.concat(poolOf(d).v);
      if (r) vals.push(r.v);
      var lo = vals.length ? Math.floor(Math.min.apply(null, vals) - 5) : 0, hi = vals.length ? Math.ceil(Math.max.apply(null, vals) + 5) : 1;
      return gaugeSVG(key, {
        min: lo, max: hi, value: e ? e.v : null, marker: r ? r.v : null,
        center: !d ? '…' : e ? fmt(e.v, 1) + ' ft' : '—', small: true, caption: p.consFromLevels && p.consTried !== true ? 'LIMITS LOADING' : '7-DAY RANGE',
        aria: p.name + ' pool elevation ' + (e ? fmt(e.v, 1) + ' ft' : 'no data')
      });
    }
    if (!p.cons) {
      var b = p.powerPool;
      return gaugeSVG(key, {
        min: b.elevBottom, max: b.elevTop, value: e ? e.v : null, marker: r ? r.v : null,
        center: !d ? '…' : e ? fmt(e.v, 1) + ' ft' : '—', small: true, caption: 'POWER POOL BAND',
        aria: p.name + ' pool elevation ' + (e ? fmt(e.v, 1) + ' ft' : 'no data') + ' within the ' + b.elevBottom + ' to ' + b.elevTop + ' ft power pool band'
      });
    }
    var st = d && H.latest(d.stor), pf = st ? H.percentFull(p, st.v) : null;
    return gaugeSVG(key, {
      min: p.cons.elevBottom, max: p.cons.elevTop, value: e ? e.v : null, marker: r ? r.v : null,
      center: !d ? '…' : !pf ? '—' : pf.below ? 'BELOW' : fmt(pf.clamped, 1) + '%',
      small: pf && pf.below, caption: !d ? 'LOADING' : !pf ? 'NO STORAGE' : pf.below ? 'CONS. POOL' : '% FULL · DERIVED',
      aria: p.name + ': ' + (pf ? (pf.below ? 'below conservation pool' : fmt(pf.clamped, 1) + ' percent full (derived)') : 'no storage data') +
        '; pool elevation ' + (e ? fmt(e.v, 1) + ' ft' : 'no data')
    });
  }

  // ---- Basin map -----------------------------------------------------------

  function smoothPath(pts) {
    var d = 'M' + pts[0][0] + ' ' + pts[0][1];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += 'C' + (p1[0] + (p2[0] - p0[0]) / 6).toFixed(1) + ' ' + (p1[1] + (p2[1] - p0[1]) / 6).toFixed(1) + ' ' +
        (p2[0] - (p3[0] - p1[0]) / 6).toFixed(1) + ' ' + (p2[1] - (p3[1] - p1[1]) / 6).toFixed(1) + ' ' + p2[0] + ' ' + p2[1];
    }
    return d;
  }

  // ---- Basin map, geographic (mockup, #/overview?map=geo): the schematic's dams and gauges and the rivers styled by
  // flow on real geography (data/geo/rivers.json, NHDPlus), the drainages above the dams shaded by 72 h rain underneath,
  // (the selected basin's rain chart is its own card above the board: rainCard()). Remembered; the heading button switches.
  // The geographic map is the default; 'wvhd:map2' holds only a choice made with the switch (the old key held the default).
  var GEO_KEY = 'wvhd:map2', geo = { rivers: null, basins: null, models: null, loading: false };
  // Dam and gauge positions (lat, lon); labels: [dx, dy, anchor] where the default (right) would collide.
  var GEO_LL = { HCR: [43.712, -122.424], LOP: [43.915, -122.755], DEX: [43.917, -122.810], FAL: [43.950, -122.756], COT: [43.716, -123.054], DOR: [43.787, -122.957],
    CGR: [44.128, -122.244], BLU: [44.172, -122.330], FRN: [44.117, -123.297], DET: [44.721, -122.250], BCL: [44.752, -122.285], GPR: [44.426, -122.550], FOS: [44.415, -122.672],
    '14158050': [44.056, -123.087], '14166000': [44.270, -123.172], '14162500': [44.125, -122.470], '14163150': [44.103, -122.681], '14165500': [44.113, -123.047], '14152000': [43.998, -122.906], '14157500': [43.978, -123.004], '14170000': [44.314, -123.297], '14174000': [44.639, -123.106], '14191000': [44.944, -123.042], '14183000': [44.789, -122.618], '14189000': [44.715, -123.012] };
  var GEO_LBL = { LOP: [8, 12, 'start'], DEX: [-9, -7, 'end'], FAL: [8, -6, 'start'], BCL: [-9, -6, 'end'], DET: [9, 10, 'start'], GPR: [8, -7, 'start'], FOS: [-9, 12, 'end'],
    '14152000': [0, -10, 'middle'], '14157500': [-9, 10, 'end'], '14158050': [-9, 3, 'end'], '14165500': [8, -6, 'start'], '14166000': [-9, 3, 'end'], '14162500': [0, 15, 'middle'], '14163150': [0, -9, 'middle'] };
  // Gauges the board does not list (mainstem / Santiam downstream points, then the tributary gauges the routing reads):
  // drawn small, with their latest flow (USGS, fetched for this map). Positions from data/geo/gauges.json once loaded.
  var GEO_DS = { '14171600': ['Corvallis', 44.566, -123.258], '14187500': ['Waterloo', 44.497, -122.823],
    '14165000': ['Mohawk', 44.093, -122.957, 1], '14182500': ['L. N. Santiam', 44.792, -122.578, 1], '14188750': ['Crabtree Cr.', 44.660, -122.900, 1], '14188800': ['Thomas Cr.', 44.712, -122.765, 1],
    '14171000': ['Marys', 44.526, -123.334, 1], '14173500': ['Calapooia', 44.621, -123.129, 1], '14190500': ['Luckiamute', 44.783, -123.234, 1], '14187600': ['Lebanon canal', 44.515, -122.865, 1] };
  // NWS location ids of the downstream gauges with NWPS flood stages (as in js/schedule-engine.js).
  var GEO_LID = { '14174000': 'ALBO3', '14183000': 'MEHO3', '14189000': 'JFFO3', '14191000': 'SLMO3' };
  // Names for the headwater-only rivers (positions from data/geo/rivers.json labels).
  var GEO_HWNAME = { blue: 'BLUE R.', breit: 'BREITENBUSH', quartz: 'QUARTZVILLE CR.' };
  // River names: [label, lat, lon, angle°]
  var GEO_RNAME = [['WILLAMETTE', 44.43, -123.29, -78], ['MIDDLE FORK', 43.79, -122.535, 38], ['COAST FORK', 43.86, -123.06, -76], ['McKENZIE', 44.165, -122.86, -4], ['LONG TOM', 44.20, -123.35, -70],
    ['N. SANTIAM', 44.825, -122.50, -4], ['S. SANTIAM', 44.50, -122.87, 52], ['SANTIAM', 44.735, -123.10, -30], ['ROW R.', 43.745, -122.99, -20], ['FALL CR.', 43.985, -122.72, -15], ['S.F. McK.', 44.00, -122.27, -80], ['M. SANTIAM', 44.475, -122.40, -15]];
  var GEO_RIVER = { mf: 'MIDDLE FORK', cf: 'COAST FORK', mck: 'McKENZIE', lt: 'LONG TOM', nsan: 'N. SANTIAM', ssan: 'S. SANTIAM', main: 'WILLAMETTE', san: 'SANTIAM', row: 'ROW R.', fall: 'FALL CR.', sfmck: 'S.F. McKENZIE', blue: 'BLUE R.', msan: 'M. SANTIAM' };
  // Another basin's labels and extra gauges (js/basin-ui.js); positions fall back to each gauge's lat / lon.
  (function () { var g = H.basinGeo && H.basinGeo(); if (!g) return; GEO_LL = g.ll || {}; GEO_LBL = g.lbl || {}; GEO_DS = g.ds || {}; GEO_LID = g.lid || {}; GEO_HWNAME = g.hw || {}; GEO_RNAME = g.rname || []; GEO_RIVER = g.river || {}; })();
  function geoDsLoad() {
    if (!H.usgsFetch || (geo.dsAt && Date.now() - geo.dsAt < 30 * 60000)) return;
    geo.dsAt = Date.now();
    var now = Date.now();
    H.usgsFetch({ sites: Object.keys(GEO_DS), codes: ['00060', '00065'], start: now - 6 * HOUR, end: now }, 30000).then(function (j) {
      var r = H.parseUsgs(j), out = {}, stg = {};
      Object.keys(GEO_DS).forEach(function (k) { var l = r[k] && r[k].flow && H.latest(r[k].flow), g = r[k] && r[k].stage && H.latest(r[k].stage); if (l) out[k] = l.v; if (g) stg[k] = g.v; });
      geo.ds = out; geo.dsStage = stg; geoDraw();
    }, function () { geo.ds = geo.ds || {}; });
    // NWS flood thresholds for the downstream gauges NWPS covers (the board gauges' come with the board)
    if (H.nwps && H.nwps.loadGauge && !geo.dsNwps) {
      geo.dsNwps = {};
      Object.keys(GEO_LID).forEach(function (k) { H.nwps.loadGauge(GEO_LID[k]).then(function (g) { geo.dsNwps[k] = g; }, function () { /* no thresholds */ }); });
    }
  }
  // Douglas–Peucker in screen units, then a Catmull–Rom curve through what is left (closed for outlines).
  function geoSimplify(pts, tol) {
    if (pts.length < 3) return pts;
    var keep = new Array(pts.length), stack = [[0, pts.length - 1]]; keep[0] = keep[pts.length - 1] = true;
    while (stack.length) {
      var se = stack.pop(), a = pts[se[0]], b = pts[se[1]], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.sqrt(dx * dx + dy * dy) || 1, md = -1, mi = -1;
      for (var i = se[0] + 1; i < se[1]; i++) { var d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + b[0] * a[1] - b[1] * a[0]) / L; if (d > md) { md = d; mi = i; } }
      if (md > tol) { keep[mi] = true; stack.push([se[0], mi], [mi, se[1]]); }
    }
    return pts.filter(function (p, i) { return keep[i]; });
  }
  // Closed ring (first point repeated at the end): split at the point farthest from the start and simplify each half.
  function geoSimplifyRing(pts, tol) {
    if (pts.length < 4) return pts;
    var a = pts[0], far = 1, fd = -1;
    for (var i = 1; i < pts.length - 1; i++) { var dx = pts[i][0] - a[0], dy = pts[i][1] - a[1], d = dx * dx + dy * dy; if (d > fd) { fd = d; far = i; } }
    var h1 = geoSimplify(pts.slice(0, far + 1), tol), h2 = geoSimplify(pts.slice(far), tol);
    return h1.concat(h2.slice(1, -1));
  }
  function geoSmooth(pts, closed) {
    var n = pts.length, f = function (v) { return v.toFixed(1); };
    if (n < 3) return 'M' + pts.map(function (p) { return f(p[0]) + ' ' + f(p[1]); }).join('L') + (closed ? 'Z' : '');
    var at = function (i) { return closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]; }, d = 'M' + f(pts[0][0]) + ' ' + f(pts[0][1]), last = closed ? n : n - 1;
    for (var i = 0; i < last; i++) {
      var p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
      d += 'C' + f(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + f(p1[1] + (p2[1] - p0[1]) / 6) + ' ' + f(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + f(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + f(p2[0]) + ' ' + f(p2[1]);
    }
    return d + (closed ? 'Z' : '');
  }
  function geoOn() {
    var m = /[?&]map=(geo|schematic)\b/.exec(location.hash);
    if (m) { try { localStorage.setItem(GEO_KEY, m[1]); } catch (e) { /* not remembered */ } return m[1] === 'geo'; }
    try { return localStorage.getItem(GEO_KEY) !== 'schematic'; } catch (e) { return true; }
  }
  function geoKey(e) { return e.kind === 'reservoir' ? e.code : e.site; }
  // Flow at a river-network node: a dam's release, a gauge's flow (else what reaches it), a confluence's inflows summed.
  function geoFlow(node, memo) {
    if (memo[node] !== undefined) return memo[node];
    memo[node] = null;
    var v = null, p = H.projects.filter(function (x) { return x.code === node; })[0], sn = H.stations.filter(function (x) { return x.site === node; })[0];
    if (p) { var l = H.latest(outOf(projData(p))); v = l ? l.v : null; }
    else if (sn) { var d = stData(sn), lf = d && H.latest(d.flow); v = lf ? lf.v : null; }
    else if (geo.ds && geo.ds[node] != null) v = geo.ds[node];
    if (v == null) {
      var ins = geo.rivers.features.filter(function (f) { return f.properties.to === node; }), sum = 0, any = false;
      ins.forEach(function (f) { var q = geoFlow(f.properties.from, memo); if (q != null) { sum += q; any = true; } });
      v = any ? sum : null;
    }
    return (memo[node] = v);
  }
  // ---- Another basin's map from plain river lines (js/basin-ui.js; e.g. data/rogue/geo/rivers.json, one LineString per
  // river, upstream → downstream): each dam and gauge snaps to the nearest point of its river (within ~8 km), and the
  // line is cut there into reaches { river, from, to } as the Willamette's file has them. Above a river's first dam: the
  // dam's inflow (a headwater stem); above a first gauge: that gauge's flow; below the last node: into the next river.
  function geoNodeLL(e) { var k = geoKey(e), ll = GEO_LL[k] || e.ll || (e.lat != null ? [e.lat, e.lon] : null); return ll; }
  function geoSplitBasin(raw) {
    var feats = [], hw = [], placed = 0, kx = Math.cos(43 * Math.PI / 180);
    raw.features.forEach(function (f) {
      var pr = f.properties || {}, cs = f.geometry.coordinates, nm = (pr.name || pr.river || '').toLowerCase(), hits = [];
      all.forEach(function (e) {
        if (String(e.river || '').toLowerCase() !== nm) return;
        var ll = geoNodeLL(e); if (!ll) return;
        var bi = -1, bd = Infinity;
        cs.forEach(function (c, i) { var dx = (c[0] - ll[1]) * kx, dy = c[1] - ll[0], d = dx * dx + dy * dy; if (d < bd) { bd = d; bi = i; } });
        if (Math.sqrt(bd) * 111 > 8) return;
        hits.push({ i: bi, k: geoKey(e), dam: e.kind === 'reservoir' }); placed++;
      });
      hits.sort(function (a, b) { return a.i - b.i; });
      var river = pr.river || nm, prev = null, from = 0;
      hits.forEach(function (h) {
        if (h.i > from) {
          var seg = cs.slice(from, h.i + 1);
          if (!prev && h.dam) hw.push({ type: 'Feature', properties: { river: river, name: pr.name, to: h.k, inflowOf: h.k }, geometry: { type: 'LineString', coordinates: seg } });
          else feats.push({ type: 'Feature', properties: { river: river, from: prev ? prev.k : h.k, to: h.k }, geometry: { type: 'LineString', coordinates: seg } });
        }
        prev = h; from = h.i;
      });
      if (from < cs.length - 1) feats.push({ type: 'Feature', properties: { river: river, from: prev ? prev.k : 'hw:' + river, to: 'c:' + river }, geometry: { type: 'LineString', coordinates: cs.slice(from) } });
    });
    return { rivers: { type: 'FeatureCollection', features: feats, labels: [], confluences: [] }, hw: { features: hw }, placed: placed };
  }
  // Rain for another basin's map shading and chart, from the page's own weather-model fetch at its rain points
  // (state.wx, js/weather.js load) in the shape of data/weather/models.json: hourly precipitation from this hour on,
  // the next 24 / 72 h totals, and ALL (the basin, area-weighted) for the outline.
  H.liveModels = function () {
    if (H.basinId() === 'willamette' || !state.wx || !state.wx.basins) return null;
    var W = H.weather, t0 = Math.floor(Date.now() / HOUR) * HOUR, basins = {}, wsum = 0, a24 = 0, a72 = 0;
    Object.keys(state.wx.basins).forEach(function (c) {
      var x = state.wx.basins[c], i0 = 0;
      while (i0 < x.t.length && x.t[i0] < t0) i0++;
      var p = x.p.slice(i0), sum = function (n) { var t = 0; for (var i = 0; i < Math.min(n, p.length); i++) t += p[i] || 0; return t; };
      basins[c] = { precip: p, freezingFt: x.fz.slice(i0), t24: sum(24), t72: sum(72) };
      var ar = W && W.BASINS[c] ? W.BASINS[c].area : 1; wsum += ar; a24 += ar * basins[c].t24; a72 += ar * basins[c].t72;
    });
    if (wsum) basins.ALL = { precip: [], t24: a24 / wsum, t72: a72 / wsum };
    return { t0: t0, basins: basins, live: true };
  };
  // ---- Reservoirs on the geographic map (data/geo/lakes.json, data/<basin>/geo/lakes.json: one water polygon per
  // project, properties.code): water over the drainage shading, deeper blue the fuller the conservation pool, a halo
  // in the dam's status colour, % full beside the dam's code; hover: pool, target, % full.
  var GEO_LAKE = [[0, '#1d3c55'], [25, '#1f5378'], [50, '#2470a0'], [75, '#2f8fc6'], [100, '#4fb6ea']];
  function geoLakeFill(pct) {
    if (pct == null) return '#2a4559';
    for (var i = GEO_LAKE.length - 1; i >= 0; i--) if (pct >= GEO_LAKE[i][0]) return GEO_LAKE[i][1];
    return GEO_LAKE[0][1];
  }
  function geoLakeNow(p) {
    var d = projData(p), el = d && H.latest(poolOf(d)), st = d && H.latest(d.stor), pf = p.cons && st ? H.percentFull(p, st.v) : null, gv = d && govTarget(p);
    return { el: el, pf: pf, gv: gv, dev: el && gv ? el.v - gv.v : null };
  }
  // % of conservation storage for a dam that has a lake on the map (its label carries it), else null
  function geoLakePct(p) {
    if (!geo.lakes || !geo.lakes.features || !geo.lakes.features.some(function (f) { return f.properties && f.properties.code === p.code; })) return null;
    var L = geoLakeNow(p);
    return L.pf ? (L.pf.below ? 0 : L.pf.clamped) : null;
  }
  function geoLakes(P, f1, tips) {
    if (!geo.lakes || !geo.lakes.features) return '';
    var out = '';
    geo.lakes.features.forEach(function (f) {
      var c = f.properties && f.properties.code, p = H.projects.filter(function (x) { return x.code === c; })[0];
      if (!p) return;
      var polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates, d = '';
      polys.forEach(function (rings) { rings.forEach(function (r) {
        d += 'M' + r.map(function (c2) { var a = P(c2[0], c2[1]); return f1(a[0]) + ' ' + f1(a[1]); }).join('L') + 'Z';
      }); });
      var L = geoLakeNow(p), pct = L.pf ? (L.pf.below ? 0 : L.pf.clamped) : null, st = statusOf(p), k = 'l:' + c;
      tips[k] = { title: (f.properties.name || p.name + ' Lake'), lines: [
        L.el ? 'Pool ' + fmt(L.el.v, 1) + ' ft' : 'Pool —'].concat(L.gv ? [(L.gv.kind === 'rule' ? 'Rule curve' : L.gv.label.charAt(0).toUpperCase() + L.gv.label.slice(1)) + ' ' + fmt(L.gv.v, 1) + ' ft' + (L.dev != null ? ' · ' + signed(L.dev, 1) + ' ft' : '')] : []).concat([
        L.pf ? (L.pf.below ? 'Below the conservation pool' : fmt(L.pf.clamped, 0) + ' % of conservation storage') : p.noStorage ? 'Re-regulating pool (no conservation storage)' : '% full —']) };
      // a reservoir is only a few px wide here: a halo in the dam's status colour, then the water drawn fat in its own colour
      var col = geoLakeFill(pct);
      out += '<path class="gm-lake-halo lk-' + st.level + '" d="' + d + '"/><path class="gm-lake" fill-rule="evenodd" data-gm-tip="' + k + '" data-gm-hot="' + k + '" style="fill:' + col + ';stroke:' + col + '" d="' + d + '"/>';
    });
    return out;
  }
  function geoDraw() {
    var box = document.getElementById('geo-map');
    if (!box || box.hidden || !geo.rivers) return;
    if (geo.raw) {   // another basin: cut its river lines at the dams and gauges placed so far
      var sp0 = geoSplitBasin(geo.raw);
      if (sp0.placed !== geo.rawPlaced) { geo.rawPlaced = sp0.placed; geo.rivers = sp0.rivers; geo.hw = sp0.hw; }
    }
    if (!geo.models && H.liveModels) { var lm = H.liveModels(); if (lm) geo.liveModels = lm; }
    var feats = geo.rivers.features, hw = (geo.hw && geo.hw.features ? geo.hw.features : []).concat(geo.trib && geo.trib.features ? geo.trib.features : []), pts = [];
    feats.concat(hw).forEach(function (f) { f.geometry.coordinates.forEach(function (c) { pts.push(c); }); });
    if (geo.basins) geo.basins.features.forEach(function (f) { (f.geometry.type === 'Polygon' ? f.geometry.coordinates : [].concat.apply([], f.geometry.coordinates)).forEach(function (r) { r.forEach(function (c) { pts.push(c); }); }); });
    var b = [Infinity, Infinity, -Infinity, -Infinity];
    pts.forEach(function (c) { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); });
    var px = (b[2] - b[0]) * 0.07, py = (b[3] - b[1]) * 0.03; b = [b[0] - px, b[1] - py, b[2] + px, b[3] + py];
    var kx = Math.cos((b[1] + b[3]) / 2 * Math.PI / 180), W = 440, sc = W / ((b[2] - b[0]) * kx), Hh = Math.round((b[3] - b[1]) * sc);
    var P = function (lon, lat) { return [(lon - b[0]) * kx * sc, (b[3] - lat) * sc]; }, f1 = function (v) { return v.toFixed(1); }, s = '';
    // drainages above the dams, shaded by 72 h rain (subtle)
    var t72 = geo.models && geo.models.basins ? geo.models.basins : geo.liveModels ? geo.liveModels.basins : {}, selP = byId[state.selectedId];
    // data/geo/basin-areas.json: each dam's own area on a shared border network (no overlaps; nested basins meet on one
    // line), the selected dam's whole drainage outlined on top. Falls back to the raw drainages if it is missing.
    var tips = geo.tips = {}, alabs = '', alab = [], rhit = '', ri = 0;
    var ringD = function (r) { return 'M' + r.map(function (c2) { var a = P(c2[0], c2[1]); return f1(a[0]) + ' ' + f1(a[1]); }).join('L') + 'Z'; };
    if (geo.areas && geo.areas.areas) {
      geo.areas.areas.forEach(function (ar) {
        var c = ar.code, v = t72[c] ? t72[c].t72 : null, pj = H.projects.filter(function (x) { return x.code === c; })[0];
        tips['a:' + c] = { title: (pj ? pj.name : c) + (c === 'LOP' ? ' / Dexter' : c === 'DET' ? ' / Big Cliff' : '') + ' drainage', lines: ['Rain, next 72 h: ' + (v == null ? '—' : fmt(v, 2) + ' in')] };
        s += '<path class="gm-basin gm-area" data-gm-tip="a:' + c + '" data-gm-hot="a:' + c + '" style="fill:' + geoShade(v) + '" d="' + ar.rings.map(ringD).join('') + '"/>';
        if (ar.label && v != null) alab.push({ a: P(ar.label[0], ar.label[1]), t: fmt(v, 2) + ' in' });
      });
      var ol = selP && selP.kind === 'reservoir' && geo.areas.outlines && geo.areas.outlines[selP.code];
      if (ol) s += '<path class="gm-basin-sel" d="' + ol.map(ringD).join('') + '"/>';
    } else if (geo.basins) geo.basins.features.slice().sort(function (x, y) { return geoArea(y) - geoArea(x); }).forEach(function (f) {
      var c = f.properties.code, v = t72[c] ? t72[c].t72 : null, on = selP && selP.code === c;
      var rings = f.geometry.type === 'Polygon' ? f.geometry.coordinates : [].concat.apply([], f.geometry.coordinates);
      s += '<path class="gm-basin' + (on ? ' on' : '') + '" fill-rule="evenodd" style="fill:' + geoShade(v) + '" d="' + rings.map(function (r) { return geoSmooth(geoSimplifyRing(r.map(function (c2) { return P(c2[0], c2[1]); }), GEO_TOL_BASIN), true); }).join('') + '"><title>' + esc(c) + ': ' + (v == null ? '—' : fmt(v, 2) + ' in') + ' of rain in the next 72 h</title></path>';
    });
    // above the dams: the rivers into each reservoir, styled by that dam's inflow (neutral where there is none)
    var qw = function (q) { return q == null ? 1 : Math.max(1.2, Math.min(7, 1.2 + 1.9 * Math.log10(Math.max(1, q / 150)))); };
    var qc = function (q) { return q == null ? 'x' : q >= 8000 ? 4 : q >= 3000 ? 3 : q >= 1000 ? 2 : 1; };
    var lmemo = {};
    hw.forEach(function (f) {
      // tributaries (data/geo/tributaries.json) carry their gauge's flow along the whole stem
      var pr = f.properties, p = pr.inflowOf && H.projects.filter(function (x) { return x.code === pr.inflowOf; })[0], d0 = p && projData(p), l = d0 && H.latest(d0.inflow), q = pr.gauge ? (geo.ds && geo.ds[pr.gauge] != null ? geo.ds[pr.gauge] : geoFlow(pr.gauge, {})) : l ? l.v : null;
      var d = geoSmooth(geoSimplify(f.geometry.coordinates.map(function (c2) { return P(c2[0], c2[1]); }), GEO_TOL_RIVER), false);
      var rk = 'r:' + (ri++), rw = q == null ? 1 : qw(q) * 0.8, HL = geoLevel(pr.gauge || 'in:' + pr.inflowOf, lmemo);
      tips[rk] = { title: pr.name || geoTitle(GEO_RIVER[pr.river] || GEO_HWNAME[pr.river] || pr.river), lines: [pr.gauge ? 'Through the ' + geoName(pr.gauge) + ' gauge to ' + geoName(pr.to) : 'Into ' + (p ? p.name : geoName(pr.to)), q != null ? fmt(q, 0) + ' cfs' + (pr.gauge ? '' : ' (inflow to ' + (p ? p.name : pr.to) + ')') : 'Flow not measured'].concat(HL.lv ? [HL.line] : []) };
      s += geoPulse(d, HL, rw) + '<path class="gm-river gm-hw ' + (q == null ? 'gm-hwx' : 'gm-q' + qc(q)) + '" data-gm-hot="' + rk + '" d="' + d + '" stroke-width="' + rw.toFixed(1) + '"/>' + geoAnt(d, q, geoRange(pr.gauge || 'in:' + pr.inflowOf, {}), rw);
      rhit += '<path class="gm-rhit" data-gm-tip="' + rk + '" d="' + d + '" stroke-width="' + Math.max(7, rw + 5).toFixed(1) + '"/>';
    });
    (geo.rivers.labels || []).forEach(function (lb) { if (!GEO_HWNAME[lb.river]) return; var a = P(lb.lon, lb.lat); s += '<text class="gm-rname" transform="translate(' + f1(a[0]) + ' ' + f1(a[1]) + ') rotate(' + lb.angle + ') translate(0 -4)" text-anchor="middle">' + GEO_HWNAME[lb.river] + '</text>'; });
    // gauge labels: each takes the first side (right, left, above, below, corners) clear of markers and labels placed so far
    var names = GEO_RNAME.map(function (r) { return [P(r[2], r[1]), r[3], r[0], 0]; });
    (geo.rivers.labels || []).forEach(function (lb) { if (GEO_HWNAME[lb.river]) names.push([P(lb.lon, lb.lat), lb.angle, GEO_HWNAME[lb.river], -4]); });
    var NP = geoNodePos(P), PL = geoPlace(NP, all, names);
    // rain on each drainage, nudged off markers, labels and river names
    alab.forEach(function (l) {
      var w = l.t.length * 4.6, best = null, bn = Infinity;
      [[0, 0], [0, -10], [0, 10], [-14, 0], [14, 0], [-12, -10], [12, -10], [-12, 10], [12, 10], [0, -20], [0, 20]].forEach(function (o, i) {
        var x = l.a[0] + o[0], y = l.a[1] + o[1], bx = [x - w / 2 - 1, y - 4, x + w / 2 + 1, y + 5], n = i * 0.1;
        PL.boxes.forEach(function (q) { if (bx[0] < q[2] && bx[2] > q[0] && bx[1] < q[3] && bx[3] > q[1]) n += q[4] || 10; });
        if (n < bn) { bn = n; best = [x, y, bx]; }
      });
      PL.boxes.push(best[2]);
      alabs += '<text class="gm-alab" x="' + f1(best[0]) + '" y="' + f1(best[1] + 3) + '" text-anchor="middle">' + l.t + '</text>';
    });
    // rivers, width and colour by flow (the numbers are in the gauges' tooltips)
    var memo = {}, rmemo = {};
    feats.forEach(function (f) {
      var pr = f.properties, q = geoFlow(pr.from, memo), w = q == null ? 1.2 : Math.max(1.4, qw(q));
      var sp = geoSimplify(f.geometry.coordinates.map(function (c2) { return P(c2[0], c2[1]); }), GEO_TOL_RIVER), d = geoSmooth(sp, false);
      // the river's name along its longest segment, reading left to right
      // warning level: the gauge (or dam release) the reach starts at, or the gauge it ends at, whichever is higher
      var rk = 'r:' + (ri++), RL = /^(\d{8}|[A-Z]{3})$/.test(pr.from) ? geoLevel(pr.from, lmemo) : { lv: 0 }, RT = /^\d{8}$/.test(pr.to) ? geoLevel(pr.to, lmemo) : { lv: 0 };
      if (RT.lv > RL.lv) RL = RT;
      tips[rk] = { title: geoTitle(GEO_RIVER[pr.river] || pr.river || 'River'), lines: [geoName(pr.from) + ' → ' + geoName(pr.to), q != null ? fmt(q, 0) + ' cfs' : 'Flow not known'].concat(RL.lv ? [RL.line] : []) };
      s += geoPulse(d, RL, w) + '<path class="gm-river gm-q' + qc(q) + '" data-gm-hot="' + rk + '" d="' + d + '" stroke-width="' + w.toFixed(1) + '"/>' + geoAnt(d, q, geoRange(pr.from, rmemo), w);
      rhit += '<path class="gm-rhit" data-gm-tip="' + rk + '" d="' + d + '" stroke-width="' + Math.max(7, w + 5).toFixed(1) + '"/>';
    });
    // river names at fixed spots beside the lines (as on the schematic)
    s += rhit + geoLakes(P, f1, tips) + alabs;
    GEO_RNAME.forEach(function (r) { var a = P(r[2], r[1]); s += '<text class="gm-rname" transform="translate(' + f1(a[0]) + ' ' + f1(a[1]) + ') rotate(' + r[3] + ')" text-anchor="middle">' + r[0] + '</text>'; });
    Object.keys(GEO_DS).forEach(function (k) {
      var g = GEO_DS[k], a = P(g[2], g[1]), q = geo.ds && geo.ds[k], o = PL.at[k] || [6, 3, 'start'];
      s += '<g class="gm-ds gm-g' + (g[3] ? ' trib' : '') + '" data-gm-g="' + k + '" data-gm-tip="g:' + k + '" data-gm-hot="g:' + k + '" tabindex="0" role="img" aria-label="' + esc(g[0] + (q != null ? ', ' + fmt(q, 0) + ' cfs' : '')) + '"><circle class="gm-hit" r="8" cx="' + f1(a[0]) + '" cy="' + f1(a[1]) + '"/>' + (geoLevel(k, lmemo).lv ? '<circle class="gm-lvring lv' + geoLevel(k, lmemo).lv + '" r="6" cx="' + f1(a[0]) + '" cy="' + f1(a[1]) + '"/>' : '') + '<circle r="' + (g[3] ? 2.4 : 3.2) + '" cx="' + f1(a[0]) + '" cy="' + f1(a[1]) + '"/><text class="gm-gname" x="' + f1(a[0] + o[0]) + '" y="' + f1(a[1] + o[1]) + '" text-anchor="' + o[2] + '">' + esc(g[0]) + '</text></g>';
    });
    (geo.rivers.confluences || []).forEach(function (cf) { var a = P(cf.lon, cf.lat); s += '<circle class="gm-conf" cx="' + f1(a[0]) + '" cy="' + f1(a[1]) + '" r="2.4"><title>' + esc(cf.name) + '</title></circle>'; });
    // the board's overlay markers (fires, power outages) at their real positions; any outside the map are left off
    s += geoHazards(P, b);
    // the schematic's dams and gauges (status, selection), placed geographically
    // markers pushed apart where they would overlap (DEX / LOP / FAL, BCL / DET, GPR / FOS), with a leader to the true spot
    all.forEach(function (e) {
      var n = NP[geoKey(e)]; if (!n || (Math.abs(n[0] - n[2]) < 1.5 && Math.abs(n[1] - n[3]) < 1.5)) return;
      s += '<g class="gm-lead"><line x1="' + f1(n[2]) + '" y1="' + f1(n[3]) + '" x2="' + f1(n[0]) + '" y2="' + f1(n[1]) + '"/><circle cx="' + f1(n[2]) + '" cy="' + f1(n[3]) + '" r="1.3"/></g>';
    });
    all.forEach(function (e) {
      var n = NP[geoKey(e)]; if (!n) return;
      var NL = geoLevel(geoKey(e), lmemo), a = [n[0], n[1]], dam = e.kind === 'reservoir', st = statusOf(e), sel = e.id === state.selectedId, lb = PL.at[geoKey(e)] || GEO_LBL[geoKey(e)] || [8, 3, 'start'];
      s += '<g class="node gm-node ' + (dam ? 'dam' : 'station gm-g') + (dam && /Re-regulating/.test(e.purpose || '') ? ' rereg' : '') + (sel ? ' selected' : '') + '" data-id="' + e.id + '"' + (dam ? ' data-gm-tip="d:' + e.code + '" data-gm-hot="d:' + e.code + '"' : ' data-gm-g="' + e.site + '" data-gm-tip="g:' + e.site + '" data-gm-hot="g:' + e.site + '"') + ' tabindex="0" role="button" aria-pressed="' + sel +
        '" aria-label="' + esc((dam ? 'Dam: ' : 'USGS gauge: ') + e.name + ', ' + st.label.toLowerCase()) + '" transform="translate(' + f1(a[0]) + ' ' + f1(a[1]) + ')">' +
        '<circle class="hit" r="11"/>' + (NL.lv ? '<circle class="gm-lvring lv' + NL.lv + '" r="' + (dam ? 9 : 7.5) + '"/>' : '') + '<circle class="halo ' + st.level + '" r="' + (dam ? 6 : 5) + '"/>' + (dam ? '<rect class="body" x="-5" y="-3.5" width="10" height="7" rx="1.2"/>' : '<circle class="body" r="4.2"/>') +
        '<circle class="core ' + st.level + '" r="' + (dam ? 2.6 : 2.1) + '"/><circle class="ring" r="' + (dam ? 10 : 8) + '"/>' +
        '<text class="node-label ' + (dam ? 'gm-label' : 'gm-gname') + '" x="' + lb[0] + '" y="' + lb[1] + '" text-anchor="' + lb[2] + '">' + esc(dam ? e.code : geoGName(e)) + (dam && geoLakePct(e) != null ? '<tspan class="gm-lakep" dx="2.5">' + fmt(geoLakePct(e), 0) + '%</tspan>' : '') + '</text></g>';
    });
    var key = '<div class="gm-key"><span>72 h rain</span>' + GEO_SCALE.map(function (g, i) { return '<i style="background:' + g[1] + '"></i>' + (i === 0 ? '&lt;0.1' : i === GEO_SCALE.length - 1 ? '3+' : GEO_SCALE[i - 1][0] + '–' + g[0]) ; }).join('') +
      '<span class="gm-ksep">rivers by flow, cfs</span><b class="gm-kq gm-q1"></b>&lt;1k <b class="gm-kq gm-q2"></b>1–3k <b class="gm-kq gm-q3"></b>3–8k <b class="gm-kq gm-q4"></b>8k+' +
      '<span class="gm-ksep">warning</span><b class="gm-kl lv1"></b>action <b class="gm-kl lv2"></b>minor <b class="gm-kl lv3"></b>moderate <b class="gm-kl lv4"></b>major' +
      (geo.lakes ? '<span class="gm-ksep">lakes, % of conservation storage</span>' + GEO_LAKE.map(function (g, i) { return '<i style="background:' + g[1] + '"></i>' + (i === GEO_LAKE.length - 1 ? '100' : i ? g[0] : '0'); }).join(' ') : '') + '</div>';
    var svg = '<svg class="gm-svg" viewBox="0 0 ' + W + ' ' + Hh + '" role="group" aria-label="Basin map on real geography. Select a dam or gauge.">' + s + '</svg>';
    var mapEl = box.querySelector('[data-gm-map]');
    // only when something changed: the minute refresh redraws the same map, and swapping it blinked and dropped hover
    if (mapEl && mapEl.__html !== svg + key) { mapEl.innerHTML = svg + key; mapEl.__html = svg + key; }
    geoTipRefresh();
    rainCard();
  }
  // The selected basin's rain chart, top of the right column above the board (js/views/weather.js embedChart):
  // the selected dam, else the last one shown. Drawn with either map; unchanged charts are left alone.
  function rainCard() {
    var el = document.querySelector('#ov-rain [data-gm-chart]'), p = byId[state.selectedId];
    if (!el || !H.views || !H.views.weather || !H.views.weather.embedChart) return;
    var code = p && p.kind === 'reservoir' ? p.code : geo.lastCode || (H.basinId() === 'willamette' ? 'CGR' : H.projects[0].code);
    geo.lastCode = code;
    H.views.weather.embedChart(el, code);
  }
  // Marching ants along a river in its flow direction. Speed: where the flow sits between the segment's historical
  // low and high (log scale; data/geo/flowrange.json, else a generic 100–100,000 cfs): a crawl at the low, fast at the
  // high. No flow, no ants (the line is dashed and still). prefers-reduced-motion stops them (css).
  var GEO_TOL_RIVER = 3.2, GEO_TOL_BASIN = 4.5, GEO_RANGE0 = [100, 100000];
  function geoRange(node, memo) {
    if (memo[node] !== undefined) return memo[node];
    memo[node] = null;
    var R = geo.range && geo.range.ranges, r = R && R[node] ? R[node] : null;
    if (!r && /^c:/.test(node) && geo.rivers) {
      var lo = 0, hi = 0, ok = true, ins = geo.rivers.features.filter(function (f) { return f.properties.to === node; });
      ins.forEach(function (f) { var x = geoRange(f.properties.from, memo); if (x) { lo += x[0]; hi += x[1]; } else ok = false; });
      if (ins.length && ok) r = [lo, hi];
    }
    return (memo[node] = r);
  }
  function geoAntFrac(q, r) {
    var lo = Math.max(1, (r || GEO_RANGE0)[0]), hi = Math.max(lo * 1.5, (r || GEO_RANGE0)[1]);
    return Math.max(0, Math.min(1, (Math.log(Math.max(1, q)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))));
  }
  function geoAnt(d, q, r, w) {
    if (q == null) return '';
    var f = geoAntFrac(q, r), dur = 8 * Math.pow(0.6 / 8, f);      // 8 s per cycle at the low → 0.6 s at the high
    return '<path class="gm-ant" d="' + d + '" stroke-width="' + Math.max(0.8, Math.min(2, w * 0.35)).toFixed(1) + '" style="animation-duration:' + dur.toFixed(2) + 's"/>';
  }
  // Fires and outages from the board's layers (state.mapLayers), projected geographically; tap / hover shows the tip.
  function geoHazards(P, b) {
    var ly = state.mapLayers || {}, s = '';
    geo.hz = [];
    HZ_ORDER.forEach(function (k) {
      (ly[k] || []).forEach(function (it) {
        if (it.lat == null || it.lon < b[0] || it.lon > b[2] || it.lat < b[1] || it.lat > b[3]) return;
        var a = P(it.lon, it.lat), r = Math.max(3, Math.min(7, (it.r || 6) * 0.6)), i = geo.hz.length;
        geo.hz.push(it);
        s += '<g class="hz-mk gm-hz hz-' + k + (it.cls ? ' ' + it.cls : '') + '" data-gm-hz="' + i + '" data-gm-tip="h:' + i + '" data-gm-hot="h:' + i + '" tabindex="0" role="img" aria-label="' + esc(it.title + '. ' + it.lines.join('. ')) + '" transform="translate(' + a[0].toFixed(1) + ' ' + a[1].toFixed(1) + ')">' + hzGlyph(k, r) + '</g>';
      });
    });
    return s;
  }
  // ---- Map tooltips (geo map): sticky, for an auto mouse-jiggler. Every target carries data-gm-tip="<kind>:<key>"
  // (g gauge, d dam, a drainage, r river segment, h fire / outage); data-gm-hot marks what lights up with it.
  // A tip stays at least GEO_TIP_HOLD ms after the pointer leaves and while the pointer stays within GEO_TIP_JIT px
  // of where it left; it moves to another target, closes on a click elsewhere or on Esc. Drainages are the backdrop:
  // a tip on anything else is not replaced by the drainage under it until it times out.
  var GEO_TIP_HOLD = 1000, GEO_TIP_JIT = 8, gt = { key: null, timer: null, lx: 0, ly: 0, px: 0, py: 0 };
  function geoTitle(n) { return String(n || '').toLowerCase().replace(/(^|[\s./-])([a-z])/g, function (m, a, c) { return a + c.toUpperCase(); }).replace(/^Mck/, 'McK').replace(/ Mck/, ' McK'); }
  // ---- Total dissolved gas below a dam (js/tdg.js; published for Dexter and Cougar tailwaters only) ----
  // tdgNow('DEX') -> { v, t, over, label } for the latest reading, or null; tdgAtSite(site) -> the dam whose
  // below-dam gauge it is, so the gauge's tooltip shows it too.
  function tdgNow(code) {
    var T = H.tdg, e = T && T.SERIES[code] && state.tdg && state.tdg[code], s = e && e.series;
    if (!s || !s.t.length) return null;
    var v = s.v[s.v.length - 1];
    return { v: v, t: s.t[s.t.length - 1], over: v > T.STANDARD, label: T.SERIES[code].label };
  }
  function tdgAtSite(site) {
    var p = H.projects.filter(function (x) { return x.gage && x.gage.site === site && H.tdg && H.tdg.SERIES[x.code]; })[0];
    return p ? p.code : null;
  }
  function tdgLine(code) { var x = tdgNow(code); return x ? 'TDG ' + fmt(x.v, 1) + '%' + (x.over ? ' · over 110%' : '') + ' · ' + fmtClock.format(x.t).replace(/^24/, '00').slice(0, 5) : null; }
  // Board column: the latest TDG %, amber above the 110% standard, the time on hover; "—" where not measured.
  function tdgCell(p) {
    var none = '<span class="na">—</span>';
    if (!H.tdg || !H.tdg.SERIES[p.code]) return cell(none, '', 'TDG not measured below this dam');
    var x = tdgNow(p.code);
    if (!x) return cell(state.tdg ? none : '…', '', 'TDG below dam: no recent reading');
    return cell(fmt(x.v, 1), (x.over ? 'tdg-hi' : '') + (isStale(x.t) ? ' is-stale' : ''), x.label + ' TDG ' + fmt(x.v, 1) + '% at ' + stamp(x.t) + (x.over ? ' · above the 110% standard' : ''));
  }
  function geoDamTip(code) {
    var p = H.projects.filter(function (x) { return x.code === code; })[0], d = p && projData(p), el = d && H.latest(poolOf(d)), i = d && H.latest(d.inflow), o = d && H.latest(outOf(d));
    var L = geoLevel(code);
    return { title: p ? p.name + ' Dam' : code, lines: [el ? 'Pool ' + fmt(el.v, 1) + ' ft' : 'Pool —', 'In ' + (i ? fmt(i.v, 0) : '—') + ' · out ' + (o ? fmt(o.v, 0) : '—') + ' cfs'].concat(L.lv ? ['Release ' + L.line] : []).concat(tdgLine(code) ? [tdgLine(code)] : []) };
  }
  function geoTipContent(key) {
    var k = key.slice(2), t = key.charAt(0);
    return t === 'g' ? geoGaugeTip(k) : t === 'd' ? geoDamTip(k) : t === 'h' ? geo.hz && geo.hz[+k] : geo.tips && geo.tips[key];
  }
  function geoTipEl(key) { var box = document.getElementById('geo-map'); return box && box.querySelector('[data-gm-tip="' + key + '"]'); }
  function geoTipShow(key) {
    clearTimeout(gt.timer); gt.timer = null; gt.away = false;
    var tip = $('#map-tip'), el = geoTipEl(key), it = el && geoTipContent(key);
    if (!tip || !it) { geoTipHide(); return; }
    gt.key = key;
    var html = '<b>' + esc(it.title) + '</b>' + it.lines.map(function (l) { return '<br>' + esc(l); }).join('') + (it.extra || '');
    if (tip.__html !== html) { tip.innerHTML = html; tip.__html = html; }
    tip.hidden = false;
    geoHot(key);
    var wrap = tip.parentNode.getBoundingClientRect(), r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
    // big targets (drainages, long river reaches): beside the pointer; small ones: beside the marker
    if (r.width > 60 || r.height > 60) r = { left: gt.px - 4, right: gt.px + 4, top: gt.py - 4, bottom: gt.py + 4, width: 8, height: 8 };
    var left = r.right - wrap.left + 8, top = r.top - wrap.top + r.height / 2 - th / 2;
    if (left + tw > wrap.width - 4) left = r.left - wrap.left - 8 - tw;
    if (left < 4) { left = r.left - wrap.left + r.width / 2 - tw / 2; top = r.bottom - wrap.top + 8; }
    tip.style.left = Math.max(4, Math.min(wrap.width - tw - 4, left)) + 'px';
    tip.style.top = Math.max(4, top) + 'px';
  }
  function geoTipHide() {
    clearTimeout(gt.timer); gt.timer = null; gt.key = null;
    var tip = $('#map-tip'); if (tip) tip.hidden = true;
    geoHot(null);
  }
  function geoHot(key) {
    var box = document.getElementById('geo-map'); if (!box) return;
    box.querySelectorAll('.gm-hot').forEach(function (x) { x.classList.remove('gm-hot'); });
    if (key) box.querySelectorAll('[data-gm-hot="' + key + '"]').forEach(function (x) { x.classList.add('gm-hot'); });
  }
  // Pointer left the tip's target: hold it, and keep holding while the pointer only jitters near where it left.
  function geoTipLeave() {
    if (!gt.key) return;
    // moved out of the jitter zone: the hold restarts from now and then closes
    if (gt.timer && !gt.away && Math.hypot(gt.px - gt.lx, gt.py - gt.ly) >= GEO_TIP_JIT) { gt.away = true; clearTimeout(gt.timer); gt.timer = setTimeout(geoTipHide, GEO_TIP_HOLD); return; }
    if (gt.timer) return;
    gt.away = false;
    gt.lx = gt.px; gt.ly = gt.py;
    var arm = function () { gt.timer = setTimeout(function () { gt.timer = null; if (Math.hypot(gt.px - gt.lx, gt.py - gt.ly) < GEO_TIP_JIT) arm(); else geoTipHide(); }, GEO_TIP_HOLD); };
    arm();
  }
  function geoTipMove(ev) {
    gt.px = ev.clientX; gt.py = ev.clientY;
    var t = ev.target.closest && ev.target.closest('[data-gm-tip]'), key = t && t.getAttribute('data-gm-tip');
    if (key && key === gt.key) { clearTimeout(gt.timer); gt.timer = null; gt.away = false; return; }
    // another target: take it, unless it is the drainage backdrop under a tip on something else (that waits for the hold)
    if (key && (!gt.key || key.charAt(0) !== 'a' || gt.key.charAt(0) === 'a') && (!gt.key || Math.hypot(gt.px - gt.lx, gt.py - gt.ly) >= GEO_TIP_JIT || !gt.timer)) { geoTipShow(key); return; }
    geoTipLeave();
  }
  // After a redraw: the same target again (new element), lit and placed; closed if it is gone.
  function geoTipRefresh() { if (gt.key) { if (geoTipEl(gt.key)) geoTipShow(gt.key); else geoTipHide(); } }
  // A board gauge's map name in plain case ("Vida", "Harrisburg").
  function geoGName(e) { var n = e.short || e.name; return n.charAt(0) + n.slice(1).toLowerCase(); }
  // ---- River forecasts at the control points (data/forecast/controlpoints.json: NWPS 6-hourly stage + flow, ~10 days,
  // with action / minor / moderate / major). Peak in the next days, its warning level, and a small hydrograph. ----
  var CP = { doc: null, at: 0 }, dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }), hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric' });
  function cpLoad() {
    if (!H.http || Date.now() - CP.at < 30 * 60000) return;
    CP.at = Date.now();
    H.http.fetchJson(H.basinDir() + 'forecast/controlpoints.json', {}, 15000, 1).then(function (j) { CP.doc = j; renderList(); if (geoOn()) geoDraw(); }, function () { /* no forecast column */ });
  }
  function cpFor(site) {
    cpLoad();
    var d = CP.doc;   // points keyed by USGS site (ids: point id -> site)
    return d && d.points ? d.points[site] || null : null;
  }
  // { q, h, t, lv } — highest forecast flow from now through `days`, the stage then, and the NWS level it reaches.
  function cpPeak(pt, days) {
    if (!pt || !pt.t || !pt.t.length) return null;
    var now = Date.now(), end = now + days * DAY, best = -1;
    pt.t.forEach(function (t, i) { if (t >= now - 3 * HOUR && t <= end && pt.flow && pt.flow[i] != null && (best < 0 || pt.flow[i] > pt.flow[best])) best = i; });
    if (best < 0) return null;
    var q = pt.flow[best], h = pt.stage ? pt.stage[best] : null, th = pt.thresholds || {}, lv = 0;
    ['action', 'minor', 'moderate', 'major'].forEach(function (c, k) { var x = th[c]; if (x && ((x.flow != null && q >= x.flow) || (x.flow == null && x.stage != null && h != null && h >= x.stage))) lv = k + 1; });
    return { q: q, h: h, t: pt.t[best], lv: lv, issued: pt.issued, action: th.action || null };
  }
  function cpK(q) { return q == null ? '—' : q >= 9950 ? fmt(q / 1000, q >= 99500 ? 0 : 1) + 'k' : fmt(q, 0); }
  function cpWhen(t) { var now = Date.now(); return t - now < 18 * HOUR && dayFmt.format(t) === dayFmt.format(now) ? 'today ' + hourFmt.format(t) : dayFmt.format(t) + ' ' + hourFmt.format(t); }
  // The forecast hydrograph (flow) over its ~10 days against the action flow, the peak marked; 170 × 40 px.
  function cpSpark(pt, pk) {
    if (!pt || !pt.flow || pt.t.length < 3) return '';
    var W = 170, Hh = 40, act = pt.thresholds && pt.thresholds.action && pt.thresholds.action.flow, mx = Math.max.apply(null, pt.flow.concat(act ? [act * 1.05] : [])), mn = 0;
    var x = function (i) { return (i / (pt.t.length - 1) * (W - 4) + 2).toFixed(1); }, y = function (v) { return (Hh - 3 - (v - mn) / (mx - mn || 1) * (Hh - 8)).toFixed(1); };
    var d = pt.flow.map(function (v, i) { return (i ? 'L' : 'M') + x(i) + ' ' + y(v); }).join(''), bi = pk ? pt.t.indexOf(pk.t) : -1;
    return '<svg class="cp-spark" viewBox="0 0 ' + W + ' ' + Hh + '" width="' + W + '" height="' + Hh + '" aria-hidden="true">' +
      (act ? '<line class="cp-act" x1="2" x2="' + (W - 2) + '" y1="' + y(act) + '" y2="' + y(act) + '"/><text class="cp-actl" x="' + (W - 3) + '" y="' + (+y(act) - 2).toFixed(1) + '" text-anchor="end">action ' + cpK(act) + '</text>' : '') +
      '<path class="cp-line" d="' + d + '"/>' + (bi >= 0 ? '<circle class="cp-pk lv' + pk.lv + '" cx="' + x(bi) + '" cy="' + y(pt.flow[bi]) + '" r="2.6"/>' : '') + '</svg>' +
      '<span class="cp-note">NWS forecast, ' + Math.round((pt.t[pt.t.length - 1] - pt.t[0]) / DAY) + ' d · issued ' + (pt.issued ? stamp(pt.issued) : '—') + '</span>';
  }
  // Tooltip for a gauge: name, flow, stage, and the NWS flood thresholds (action / flood / moderate / major) with how far below each.
  function geoGaugeTip(k) {
    var G = geoGaugeNow(k), e = G.e, g = GEO_DS[k], gg = geo.gauges && geo.gauges[k], q = G.q, h = G.h, th = G.th, L = geoLevel(k);
    var lines = [(q != null ? fmt(q, 0) + ' cfs' : 'flow —') + ' · ' + (h != null ? fmt(h, 2) + ' ft' : 'stage —')];
    if (L.lv) lines.push(L.line);
    if (th) {
      var lab = { action: 'Action', minor: 'Flood', moderate: 'Moderate', major: 'Major' };
      ['action', 'minor', 'moderate', 'major'].forEach(function (c) {
        var t = th[c]; if (!t) return;
        if (t.stage != null) lines.push(lab[c] + ' ' + fmt(t.stage, 1) + ' ft' + (h != null ? ' · ' + (h < t.stage ? fmt(t.stage - h, 1) + ' ft below' : fmt(h - t.stage, 1) + ' ft above') : ''));
        else if (t.flow != null) lines.push(lab[c] + ' ' + fmt(t.flow, 0) + ' cfs' + (q != null ? ' · ' + (q < t.flow ? fmt(t.flow - q, 0) + ' cfs below' : fmt(q - t.flow, 0) + ' cfs above') : ''));
      });
    }
    var tc = tdgAtSite(k);
    if (tc && tdgLine(tc)) lines.push(tdgLine(tc));
    var pk = cpPeak(cpFor(k), 5);
    if (pk) lines.push('Peak 5 d: ' + cpK(pk.q) + ' cfs ' + cpWhen(pk.t) + (pk.lv ? ' · ' + LV_NAME[pk.lv] : ''));
    return { title: e ? e.name : gg ? gg[2] : g ? g[0] : 'USGS ' + k, lines: lines, extra: cpSpark(cpFor(k), pk) };
  }
  // ---- Warning levels (NWS flood categories) -------------------------------------------------------------
  // 0 none · 1 action · 2 minor · 3 moderate · 4 major. Where NWS publishes no stages (Coburg, the tributaries, dam
  // releases and inflows) the site's p99 flow (data/geo/flowrange.json) stands in as an "action" level, amber only.
  var LV_CAT = { none: 0, action: 1, minor: 2, moderate: 3, major: 4 }, LV_NAME = ['', 'Action', 'Minor flood', 'Moderate flood', 'Major flood'];
  function lvOfCat(c) { return LV_CAT[c] || 0; }
  function geoGaugeNow(k) {
    var e = H.stations.filter(function (x) { return x.site === k; })[0], d = e && stData(e), lf = d && H.latest(d.flow), ls = d && H.latest(d.stage);
    var q = e ? (lf ? lf.v : null) : geo.ds && geo.ds[k] != null ? geo.ds[k] : null, h = e ? (ls ? ls.v : null) : geo.dsStage && geo.dsStage[k] != null ? geo.dsStage[k] : null;
    var nw = e ? (state.nwps && state.nwps[e.id] && state.nwps[e.id].gauge) : geo.dsNwps && geo.dsNwps[k];
    return { e: e, q: q, h: h, th: nw && nw.thresholds };
  }
  // { lv, line } for a gauge site, a dam code (its release) or 'in:CODE' (inflow); memoised per draw in `memo`.
  function geoLevel(key, memo) {
    if (memo && memo[key] !== undefined) return memo[key];
    if (key === '14187600') return { lv: 0, line: '' };      // Lebanon Santiam canal: a diversion, no flood level
    var out = { lv: 0, line: '' }, q = null, th = null, h = null, R = geo.range && geo.range.ranges;
    if (/^\d{8}$/.test(key)) {
      var g = geoGaugeNow(key); q = g.q; h = g.h; th = g.th;
      if (th) {
        var cs = ['action', 'minor', 'moderate', 'major'], useStage = cs.some(function (c) { return th[c] && th[c].stage != null; }), v = useStage ? h : q;
        if (v != null) cs.forEach(function (c, i) { var t = th[c] && (useStage ? th[c].stage : th[c].flow); if (t != null && v >= t) out = { lv: i + 1, line: LV_NAME[i + 1] + ' ' + (useStage ? fmt(t, 1) + ' ft · now ' + fmt(v, 1) + ' ft' : fmt(t, 0) + ' cfs · now ' + fmt(v, 0) + ' cfs') }; });
        if (memo) memo[key] = out;
        return out;
      }
    } else if (/^in:/.test(key)) {
      var p = H.projects.filter(function (x) { return x.code === key.slice(3); })[0], d = p && projData(p), li = d && H.latest(d.inflow); q = li ? li.v : null;
    } else if (/^[A-Z]{3}$/.test(key)) {
      var p2 = H.projects.filter(function (x) { return x.code === key; })[0], d2 = p2 && projData(p2), lo = d2 && H.latest(outOf(d2)); q = lo ? lo.v : null;
    }
    var p99 = R && R[key] && R[key][1];
    if (q != null && p99 && q >= p99) out = { lv: 1, line: '≈ action (99th pct) ' + fmt(p99, 0) + ' cfs · now ' + fmt(q, 0) + ' cfs', approx: true };
    if (memo) memo[key] = out;
    return out;
  }
  function geoPulse(d, L, w) { return L && L.lv ? '<path class="gm-pulse lv' + L.lv + '" d="' + d + '" stroke-width="' + (w + 5).toFixed(1) + '"/>' : ''; }
  // Greedy label placement for the gauges (dam labels stay as set in GEO_LBL). Text boxes are estimated from the
  // character count (monospace). Returns { at: key -> [dx, dy, anchor], boxes: every marker and label box }.
  function geoHit(boxes, r) { return boxes.some(function (q) { return r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]; }); }
  // Dam and gauge marker positions in map units: { key: [x, y, x0, y0] } (x0, y0 = true spot). Markers closer than
  // a marker's width are pushed apart symmetrically (a few relaxation passes); far ones stay put.
  function geoNodePos(P) {
    var out = {}, ks = [];
    all.forEach(function (e) { var k = geoKey(e), ll = GEO_LL[k] || e.ll || (e.lat != null ? [e.lat, e.lon] : null); if (!ll) return; var a = P(ll[1], ll[0]); out[k] = [a[0], a[1], a[0], a[1], e.kind === 'reservoir']; ks.push(k); });
    out.__P = P;
    for (var it = 0; it < 60; it++) {
      var moved = false;
      for (var i = 0; i < ks.length; i++) for (var j = i + 1; j < ks.length; j++) {
        var A = out[ks[i]], B = out[ks[j]], min = A[4] && B[4] ? 16 : A[4] || B[4] ? 14 : 12, dx = B[0] - A[0], dy = B[1] - A[1], d = Math.sqrt(dx * dx + dy * dy);
        if (d >= min) continue;
        if (d < 0.01) { dx = 1; dy = 0.3; d = Math.sqrt(1.09); }
        var push = (min - d) / 2 + 0.05;
        A[0] -= dx / d * push; A[1] -= dy / d * push; B[0] += dx / d * push; B[1] += dy / d * push; moved = true;
      }
      if (!moved) break;
    }
    return out;
  }
  function geoPlace(NP, all, names) {
    var boxes = [], at = {}, items = [], cw = { 9: 5.4, 8: 4.8, 7: 4.2 };
    // river names (rotated): small boxes every few px along the text
    (names || []).forEach(function (n) {
      var L = n[2].length * 5.6, th = n[1] * Math.PI / 180, ux = Math.cos(th), uy = Math.sin(th), cx = n[0][0] - uy * n[3] * -1, cy = n[0][1] + ux * n[3];
      for (var t = -L / 2; t <= L / 2; t += 5) boxes.push([cx + ux * t - 3, cy + uy * t - 5, cx + ux * t + 3, cy + uy * t + 1, 1]);
    });
    var box = function (x, y, dx, dy, anc, w) { var x0 = anc === 'start' ? x + dx : anc === 'end' ? x + dx - w : x + dx - w / 2; return [x0 - 1, y + dy - 7, x0 + w + 1, y + dy + 2]; };
    var dams = [];
    all.forEach(function (e) {
      var k = geoKey(e), n = NP[k]; if (!n) return;
      var a = [n[0], n[1]], r = e.kind === 'reservoir' ? 7 : 6; boxes.push([a[0] - r, a[1] - r, a[0] + r, a[1] + r]);
      if (e.kind === 'reservoir') dams.push({ k: k, a: a, w: e.code.length * 5.9 + (geoLakePct(e) != null ? 20 : 0), r: 8, pref: GEO_LBL[k] });
      else items.push({ k: k, a: a, w: geoGName(e).length * 4.6, r: 7 });
    });
    items = dams.concat(items);
    Object.keys(GEO_DS).forEach(function (k) {
      var g = GEO_DS[k], a = NP.__P(g[2], g[1]);
      boxes.push([a[0] - 3, a[1] - 3, a[0] + 3, a[1] + 3]);
      items.push({ k: k, a: a, w: g[0].length * (g[3] ? 4.0 : 4.6), r: g[3] ? 4 : 5 });
    });
    items.forEach(function (it) {
      var r = it.r, c = (it.pref ? [it.pref] : []).concat([[r, 3, 'start'], [-r, 3, 'end'], [0, -r - 1, 'middle'], [0, r + 8, 'middle'], [r - 2, -r, 'start'], [-r + 2, -r, 'end'], [r - 2, r + 7, 'start'], [-r + 2, r + 7, 'end'],
        [r, -7, 'start'], [-r, -7, 'end'], [r, 13, 'start'], [-r, 13, 'end'], [0, -r - 10, 'middle'], [0, r + 17, 'middle']]);
      var best = null, bn = Infinity;
      for (var i = 0; i < c.length; i++) {
        // cost: a clash with a label or marker counts far more than one with a river name; farther spots cost a little
        var bx = box(it.a[0], it.a[1], c[i][0], c[i][1], c[i][2], it.w), n = i >= 8 ? 0.5 : 0;
        boxes.forEach(function (q) { if (bx[0] < q[2] && bx[2] > q[0] && bx[1] < q[3] && bx[3] > q[1]) n += q[4] || 10; });
        if (n < bn) { bn = n; best = [c[i], bx]; } if (!n) break;
      }
      at[it.k] = best[0]; boxes.push(best[1]);
    });
    return { at: at, boxes: boxes };
  }
  var GEO_SCALE = [[0.1, '#182129'], [0.5, '#1b3346'], [1, '#1d4664'], [2, '#245d86'], [3, '#2f76a8'], [Infinity, '#4f93c4']];
  function geoShade(v) { if (v == null) return '#1a1f25'; for (var i = 0; i < GEO_SCALE.length; i++) if (v < GEO_SCALE[i][0]) return GEO_SCALE[i][1]; return GEO_SCALE[GEO_SCALE.length - 1][1]; }
  function geoArea(f) { var r = (f.geometry.type === 'Polygon' ? f.geometry.coordinates : [].concat.apply([], f.geometry.coordinates))[0] || [], a = 0; for (var i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); }
  function geoName(k) {
    var p = H.projects.filter(function (x) { return x.code === k; })[0], sn = H.stations.filter(function (x) { return x.site === k; })[0], cf = (geo.rivers.confluences || []).filter(function (x) { return x.id === k; })[0];
    var rv = /^(c|hw):(.+)$/.exec(k);   // another basin's river ends (geoSplitBasin): 'c:<river>' into the next river, 'hw:<river>' its source
    return p ? p.name : sn ? sn.name : cf ? cf.name : rv ? (rv[1] === 'c' ? 'the next river' : 'the headwaters') : /^mouth:/.test(k) ? 'the ocean' : 'USGS ' + k;
  }
  function geoMap() {
    var wrap = document.querySelector('#ws-map .map-wrap'), head = document.querySelector('#ws-map .ws-group-head'), on = geoOn();
    if (!wrap || !head) return;
    var tag = head.querySelector('.panel-tag'), sw = head.querySelector('[data-map-switch]');
    // one compact segmented toggle, right-aligned in the card header: Map (geographic) | Schematic
    if (!sw) {
      sw = document.createElement('div'); sw.className = 'map-seg'; sw.setAttribute('data-map-switch', ''); sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', 'Map view');
      sw.innerHTML = '<button type="button" data-map="geo">Map</button><button type="button" data-map="schematic">Schematic</button>';
      head.appendChild(sw);
      sw.addEventListener('click', function (ev) {
        var b = ev.target.closest && ev.target.closest('[data-map]'); if (!b) return;
        try { localStorage.setItem(GEO_KEY, b.getAttribute('data-map')); } catch (e) { /* not remembered */ }
        if (/[?&]map=/.test(location.hash) && history.replaceState) history.replaceState(null, '', location.hash.replace(/[?&]map=(geo|schematic)/, ''));
        geoMap();
      });
    }
    Array.prototype.forEach.call(sw.querySelectorAll('[data-map]'), function (b) { b.setAttribute('aria-pressed', String((b.getAttribute('data-map') === 'geo') === on)); });
    if (tag) tag.textContent = on ? '72 H RAIN' : 'NOT TO SCALE';
    var svg = $('#basin-map'), lg = document.querySelector('#ws-map .map-legend'), gm = document.getElementById('geo-map');
    if (svg) svg.style.display = on ? 'none' : '';
    if (lg) lg.style.display = on ? 'none' : '';
    wrap.classList.toggle('geo', on);
    if (wrap.__scan == null) wrap.__scan = wrap.classList.contains('scan');
    wrap.classList.toggle('scan', !on && wrap.__scan);
    if (!on) { if (gm) gm.hidden = true; rainCard(); return; }
    if (!gm) {
      gm = document.createElement('div'); gm.id = 'geo-map'; gm.className = 'geo-map'; gm.innerHTML = '<div data-gm-map><p class="na">Loading map…</p></div>'; wrap.appendChild(gm);
      // tips: tap / click shows (or closes, on empty map); hover is sticky (geoTipMove); Esc or a click elsewhere closes
      gm.addEventListener('click', function (ev) {
        gt.px = ev.clientX; gt.py = ev.clientY; gt.lx = gt.px; gt.ly = gt.py;
        var t = ev.target.closest && ev.target.closest('[data-gm-tip]'); if (t) geoTipShow(t.getAttribute('data-gm-tip')); else geoTipHide();
        var n = ev.target.closest && ev.target.closest('.gm-node'); if (n) select(n.getAttribute('data-id'), true, true);
      });
      gm.addEventListener('pointermove', function (ev) { if (ev.pointerType !== 'touch') geoTipMove(ev); });
      gm.addEventListener('pointerleave', function (ev) { if (ev.pointerType !== 'touch') { gt.px = ev.clientX; gt.py = ev.clientY; geoTipLeave(); } });
      gm.addEventListener('focusin', function (ev) { var t = ev.target.closest && ev.target.closest('[data-gm-tip]'); if (t) { var r = t.getBoundingClientRect(); gt.px = r.left + r.width / 2; gt.py = r.top + r.height / 2; geoTipShow(t.getAttribute('data-gm-tip')); } });
      gm.addEventListener('focusout', function () { geoTipHide(); });
      document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && gt.key) geoTipHide(); });
      document.addEventListener('pointerdown', function (ev) { if (gt.key && !gm.contains(ev.target)) geoTipHide(); });
      gm.addEventListener('keydown', function (ev) { var n = ev.target.closest && ev.target.closest('.gm-node'); if (n && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); select(n.getAttribute('data-id'), true, true); } });
    }
    gm.hidden = false;
    geoDsLoad();
    if (!geo.loading && H.weather && H.weather.pageData) {
      geo.loading = true;
      var get = function (u) { return H.http.fetchJson(u, {}, 15000, 1).then(null, function () { return null; }); };
      var GD = H.basinDir() + 'geo/';   // this basin's files (js/basin-ui.js); another basin may add its outline (basin.json)
      Promise.all([get(GD + 'rivers.json'), H.weather.pageData('project-basins'), H.weather.pageData('models'), get(GD + 'headwaters.json'), get(GD + 'tributaries.json'), get(GD + 'gauges.json'), get(GD + 'flowrange.json'), get(GD + 'basin-areas.json'), H.basinId() === 'willamette' ? null : get(GD + 'basin.json'), get(GD + 'lakes.json')]).then(function (r) {
        geo.rivers = r[0]; geo.basins = r[1] || r[8]; geo.lakes = r[9];
        // another basin's plain river lines (no from / to): cut at the dams and gauges in geoDraw; its outline shaded by
        // the basin-wide rain
        if (r[0] && r[0].features && r[0].features.length && !r[0].features[0].properties.from) { geo.raw = r[0]; geo.rawPlaced = -1; }
        // headwater stems inside the rivers file (another basin): drawn as the Willamette's headwaters are, by the dam's
        // inflow, or by the gauge they end at (pr.gauge)
        if (r[0] && r[0].features) {
          var hwIn = r[0].features.filter(function (f) { return /^hw:/.test(f.properties.from || ''); });
          if (hwIn.length) {
            r[0].features = r[0].features.filter(function (f) { return hwIn.indexOf(f) < 0; });
            hwIn.forEach(function (f) { if (!f.properties.inflowOf && /^\d{8}$/.test(f.properties.to)) f.properties.gauge = f.properties.to; });
            geo.hw = { features: ((r[3] && r[3].features) || []).concat(hwIn) };
          }
          if (H.basinId() !== 'willamette' && !GEO_RNAME.length && r[0].labels && r[0].labels.length) GEO_RNAME = r[0].labels.map(function (l) { return [String(l.name).toUpperCase(), l.lat, l.lon, l.angle]; });
        }
        if (!r[1] && r[8] && r[8].features) r[8].features.forEach(function (f) { f.properties = f.properties || {}; if (!f.properties.code) f.properties.code = 'ALL'; }); geo.models = r[2]; geo.hw = r[3]; geo.trib = r[4]; geo.range = r[6]; geo.areas = r[7];
        var gg = r[5] && r[5].gauges; geo.gauges = gg || null; if (gg) Object.keys(GEO_DS).forEach(function (k) { if (gg[k]) { GEO_DS[k][1] = gg[k][0]; GEO_DS[k][2] = gg[k][1]; } });
        geoDraw();
      });
    }
    geoDraw();
  }

  function renderMapBase() {
    var m = H.basinMap, svg = $('#basin-map'), s = '';
    svg.setAttribute('viewBox', m.viewBox.join(' '));
    m.rivers.forEach(function (rv) {
      var d = smoothPath(rv.points);
      s += '<path class="river-bed" d="' + d + '" stroke-width="' + (rv.main ? 7 : 4.5) + '"/>';
      s += '<path class="river-flow" d="' + d + '" stroke-width="' + (rv.main ? 2.4 : 1.6) + '" style="animation-duration:' + (rv.main ? 1.8 : 2.4) + 's"/>';
      s += '<text class="river-label" transform="translate(' + rv.labelAt[0] + ' ' + rv.labelAt[1] + ') rotate(' + rv.labelRotate + ')">' + esc(rv.label) + '</text>';
    });
    m.places.forEach(function (p) {
      s += '<text class="place-label" x="' + p.x + '" y="' + p.y + '" text-anchor="' + p.anchor + '">' + esc(p.label) + '</text>';
    });
    // Hazard markers (fires; later power outages) sit above the rivers and below the nodes.
    s += '<g id="map-hazards"></g><g id="map-nodes"></g>';
    svg.innerHTML = s;
    initMapHazards(svg);

    // Tap selects the nearest node within a generous radius, so small nodes stay easy to hit on phones.
    svg.addEventListener('click', function (ev) {
      if (hzPick(ev, true)) return;   // a tap on a hazard marker shows its details instead
      var g = ev.target.closest('.node'), best = g ? g.getAttribute('data-id') : null;
      var ctm = svg.getScreenCTM();
      if (ctm) {
        var pt = svg.createSVGPoint();
        pt.x = ev.clientX; pt.y = ev.clientY;
        var p = pt.matrixTransform(ctm.inverse()), bestD = 30;
        all.forEach(function (e) {
          var dd = Math.hypot(e.map.x - p.x, e.map.y - p.y);
          if (dd < bestD) { bestD = dd; best = e.id; }
        });
      }
      if (best) select(best, true, true);   // same as the board rows: brings the project panel into view
    });
    svg.addEventListener('keydown', function (ev) {
      var g = ev.target.closest && ev.target.closest('.node');
      if (g && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); select(g.getAttribute('data-id'), true, true); }
    });
  }

  // Direction of the river at a dam (degrees, from the nearest segment of the map's river polylines), so the dam wall
  // can be drawn across the flow. Cached per node.
  var damAngle = {};
  function riverAngle(x, y) {
    var best = null, bd = Infinity;
    H.basinMap.rivers.forEach(function (rv) {
      for (var i = 1; i < rv.points.length; i++) {
        var a = rv.points[i - 1], b = rv.points[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
        var u = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)), px = a[0] + u * dx - x, py = a[1] + u * dy - y, d = px * px + py * py;
        if (d < bd) { bd = d; best = Math.atan2(dy, dx) * 180 / Math.PI; }
      }
    });
    return best == null ? 0 : best;
  }
  // Dam glyph: a wall across the river (bar, long side across the flow), smaller for the re-regulating dams;
  // the status colour is the core. Gauges stay small circles.
  function damGlyph(e) {
    if (damAngle[e.id] == null) damAngle[e.id] = riverAngle(e.map.x, e.map.y);
    var rr = /Re-regulating/.test(e.purpose || ''), L = rr ? 16 : 22, T = rr ? 7 : 9;
    return '<g transform="rotate(' + (damAngle[e.id] + 90).toFixed(1) + ')"><rect class="body' + (rr ? ' rereg' : '') + '" x="' + (-L / 2) + '" y="' + (-T / 2) + '" width="' + L + '" height="' + T + '" rx="1.5"/></g>';
  }

  function renderMapNodes() {
    var s = '', focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('.node');
    var focusId = focused ? focused.getAttribute('data-id') : null;
    all.forEach(function (e) {
      var dam = e.kind === 'reservoir', st = statusOf(e), sel = e.id === state.selectedId;
      var label = (dam ? 'Dam: ' : 'USGS gauge: ') + e.name + ', ' + st.label.toLowerCase();
      s += '<g class="node ' + (dam ? 'dam' : 'station') + (dam && /Re-regulating/.test(e.purpose || '') ? ' rereg' : '') + (sel ? ' selected' : '') + '" data-id="' + e.id + '" tabindex="0" role="button" aria-pressed="' + sel +
        '" aria-label="' + esc(label) + '" transform="translate(' + e.map.x + ' ' + e.map.y + ')">';
      s += '<circle class="hit" r="22"/>';
      s += '<circle class="halo ' + st.level + '" r="' + (dam ? 7 : 6) + '"/>';
      s += dam ? damGlyph(e) : '<circle class="body" r="5.5"/>';
      s += '<circle class="core ' + st.level + '" r="' + (dam ? 3.4 : 2.7) + '"/>';
      s += '<circle class="ring" r="' + (dam ? 15 : 10) + '"/>';
      s += '<text class="node-label" x="' + e.map.lx + '" y="' + e.map.ly + '" text-anchor="' + e.map.anchor + '">' + esc(e.short || e.name.toUpperCase()) + '</text>';
      s += '</g>';
    });
    setHTML($('#map-nodes'), s);
    if (geoOn()) geoDraw(); else rainCard();
    if (focusId) { var n = document.querySelector('.node[data-id="' + focusId + '"]'); if (n) n.focus({ preventScroll: true }); }
  }

  // ---- Hazard markers on the Basin map (js/hazards.js) ----------------------
  /*
   * The schematic is not geographic: H.hazards.toSchematic() places a lat/lon by a least-squares
   * fit through the dams. Each layer is a kind plus a list of { lat, lon, title, lines[], cls, r }:
   *   drawHazardMarkers('fire', items)     flame, red (wildfire) or amber (cls 'prescribed')
   *   drawHazardMarkers('outage', items)   lightning bolt with a slash (power outage; not fed yet)
   * renderMapHazards() draws every layer in state.mapLayers (set state.mapLayers.outage to a list
   * and call it to add outages). Points beyond the schematic are clamped to its edge with a
   * chevron pointing outward. Hover, keyboard focus or a tap shows a tooltip (#map-tip); the
   * markers never take clicks from the nodes.
   */
  var HZ_INSET = 18, HZ_NODE_GAP = 15, HZ_ORDER = ['outage', 'fire'];
  var hzItems = {};          // kind -> items drawn, with their schematic x/y (for hit-testing and the tooltip)
  var hzTip = { key: null, pinned: false };

  function hzGlyph(kind, r) {
    var k = (r / 9).toFixed(3);
    if (kind === 'outage') {
      return '<circle class="hz-glow" r="' + (r * 1.15).toFixed(1) + '"/>' +
        '<path class="hz-glyph" vector-effect="non-scaling-stroke" transform="scale(' + k + ') translate(-11.5 -12)" d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>' +
        ['hz-slash-bg', 'hz-slash'].map(function (c) { return '<line class="' + c + '" x1="' + (-r).toFixed(1) + '" y1="' + (-r).toFixed(1) + '" x2="' + r.toFixed(1) + '" y2="' + r.toFixed(1) + '"/>'; }).join('');
    }
    return '<circle class="hz-glow" r="' + (r * 1.2).toFixed(1) + '"/>' +
      '<path class="hz-glyph" vector-effect="non-scaling-stroke" transform="scale(' + k + ') translate(-12 -13)" d="M12 22c4 0 7-2.7 7-6.6 0-3.2-2-5.4-3.5-7-.3 1.8-1.2 3-2.4 3.6.4-3.4-1.2-6.6-4.1-9 .2 3.4-1.5 5.4-3 7.2C4.6 11.9 5 13.6 5 15.4 5 19.3 8 22 12 22z"/>';
  }

  // Schematic position, clamped inside the viewBox (out = the direction it lies in, degrees, when
  // clamped) and nudged off any node it would sit under.
  function hzPlace(lat, lon) {
    var p = H.hazards && H.hazards.toSchematic(lat, lon);
    if (!p) return null;
    var vb = H.basinMap.viewBox;
    var x = Math.max(vb[0] + HZ_INSET, Math.min(vb[0] + vb[2] - HZ_INSET, p.x)), y = Math.max(vb[1] + HZ_INSET, Math.min(vb[1] + vb[3] - HZ_INSET, p.y));
    var out = x !== p.x || y !== p.y ? Math.atan2(p.y - y, p.x - x) * 180 / Math.PI : null;
    if (out == null) all.forEach(function (e) {
      var dx = x - e.map.x, dy = y - e.map.y, d = Math.hypot(dx, dy);
      if (d >= HZ_NODE_GAP) return;
      if (d < 0.01) { dx = 1; dy = -1; d = Math.SQRT2; }
      x = e.map.x + dx / d * HZ_NODE_GAP; y = e.map.y + dy / d * HZ_NODE_GAP;
    });
    return { x: x, y: y, out: out };
  }

  // items: [{ lat, lon, title, lines: [..], cls, r }] -> SVG markup for one layer.
  function drawHazardMarkers(kind, items) {
    var s = '', drawn = [];
    (items || []).forEach(function (it) {
      var p = hzPlace(it.lat, it.lon);
      if (!p) return;
      var r = Math.max(4, Math.min(11, it.r || 6));
      if (p.out != null) r = Math.min(r, 6.5);
      var key = kind + ':' + drawn.length;
      drawn.push(Object.assign({}, it, { x: p.x, y: p.y, rr: r }));
      s += '<g class="hz-mk hz-' + kind + (it.cls ? ' ' + it.cls : '') + (p.out != null ? ' hz-off' : '') + '" data-hz="' + key + '" tabindex="0" role="img" aria-label="' +
        esc(it.title + '. ' + it.lines.join('. ') + (p.out != null ? '. Beyond the edge of the map.' : '')) + '" transform="translate(' + p.x.toFixed(1) + ' ' + p.y.toFixed(1) + ')">';
      if (p.out != null) s += '<path class="hz-chev" transform="rotate(' + p.out.toFixed(0) + ') translate(' + (r + 7).toFixed(1) + ' 0)" d="M-2.5 -4L2 0L-2.5 4"/>';
      s += hzGlyph(kind, r) + '</g>';
    });
    hzItems[kind] = drawn;
    return s;
  }

  // Fires from js/hazards.js as marker items; sized by acres (log scale, clamped).
  function fireItems(fires) {
    return (fires || []).slice().sort(function (a, b) { return (+b.acres || 0) - (+a.acres || 0); }).map(function (f) {
      var ac = +f.acres || 0, rx = f.type === 'prescribed';
      var l1 = (rx ? 'Prescribed burn' : 'Wildfire') + ' · ' + (f.acres != null ? fmt(ac, 0) + ' ac' : 'size n/a') + (f.contained != null ? ' · ' + fmt(f.contained, 0) + '% contained' : '');
      var l2 = [f.cause ? 'Cause: ' + f.cause : null, f.discovered != null ? 'discovered ' + hzT(f.discovered) : null].filter(Boolean).join(' · ');
      return { lat: f.lat, lon: f.lon, title: f.name, cls: rx ? 'prescribed' : 'wildfire', r: 4.5 + 1.6 * Math.log10(Math.max(1, ac)),
        lines: [l1, l2, fmt(f.near.mi, 0) + ' mi ' + f.near.dir + ' of ' + f.near.name].filter(Boolean) };
    });
  }

  function renderMapHazards() {
    var el = $('#map-hazards');
    if (!el) return;
    var hz = state.hz, ly = state.mapLayers || (state.mapLayers = {});
    if (hz && (!hz.firesError || hz.firesStale)) ly.fire = fireItems(hz.fires);
    // Power outages: one crossed-bolt marker per outage of ≥ 2 customers (or with a cause), plus any reported
    // by a utility with a location; single-customer outages are left off the map to keep it readable.
    var pw = state.pw;
    if (pw) ly.outage = [].concat.apply([], pw.utilities.filter(function (u) { return !u.error; }).map(function (u) {
      return u.incidents.filter(function (x) { return x.lat != null && (x.n >= 2 || x.cause || x.comment); }).map(function (x) {
        return { lat: x.lat, lon: x.lon, r: 5 + 1.5 * Math.log10(Math.max(1, x.n)), title: u.name + ' outage · ' + fmt(x.n) + ' customer' + (x.n > 1 ? 's' : ''),
          lines: [x.area ? 'Area: ' + x.area : null, x.cause ? 'Cause: ' + x.cause : null, x.comment ? x.comment : null, x.start ? 'Since ' + pwT(x.start) : x.startText ? 'Since ' + x.startText : null,
            x.etr ? 'Est. restore ' + pwT(x.etr) : x.etrText ? 'Est. restore ' + x.etrText : null, x.planned ? 'Planned' : null].filter(Boolean) };
      });
    }));
    // Outages under fires; within a layer the biggest first, so small ones stay visible on top.
    setHTML(el, HZ_ORDER.map(function (k) { hzItems[k] = []; return ly[k] && ly[k].length ? drawHazardMarkers(k, ly[k]) : ''; }).join(''));
    if (hzTip.key) showHzTip(hzTip.key, hzTip.pinned);
    if (geoOn()) geoDraw();
  }

  function hzByKey(key) { var a = String(key).split(':'), list = hzItems[a[0]]; return list ? list[+a[1]] : null; }

  function showHzTip(key, pinned) {
    var it = hzByKey(key), tip = $('#map-tip'), svg = $('#basin-map');
    if (!it || !tip) { hideHzTip(true); return; }
    hzTip.key = key; hzTip.pinned = !!pinned;
    var html = '<b>' + esc(it.title) + '</b>' + it.lines.map(function (l) { return '<br>' + esc(l); }).join('');
    if (tip.__html !== html) { tip.innerHTML = html; tip.__html = html; }
    tip.hidden = false;
    var ctm = svg.getScreenCTM();
    if (!ctm) return;
    var wrap = svg.parentNode.getBoundingClientRect(), pt = svg.createSVGPoint();
    pt.x = it.x; pt.y = it.y;
    var c = pt.matrixTransform(ctm), cx = c.x - wrap.left, cy = c.y - wrap.top, off = it.rr * ctm.a + 8;
    var tw = tip.offsetWidth, th = tip.offsetHeight, left = cx + off, top = cy - th / 2;
    if (left + tw > wrap.width - 4) left = cx - off - tw;
    if (left < 4) { left = cx - tw / 2; top = cy + off; if (top + th > wrap.height - 4) top = cy - off - th; }   // narrow map: above/below
    tip.style.left = Math.max(4, Math.min(wrap.width - tw - 4, left)) + 'px';
    tip.style.top = Math.max(4, Math.min(wrap.height - th - 4, top)) + 'px';
    svg.querySelectorAll('.hz-mk').forEach(function (g) { g.classList.toggle('hz-active', g.getAttribute('data-hz') === key); });
  }
  function hideHzTip(force) {
    if (hzTip.pinned && !force) return;
    hzTip.key = null; hzTip.pinned = false;
    var tip = $('#map-tip');
    if (tip) tip.hidden = true;
    document.querySelectorAll('#basin-map .hz-active').forEach(function (g) { g.classList.remove('hz-active'); });
  }

  // Hover / tap on a marker (hit-tested by distance: the nodes' larger hit areas lie above the
  // markers, and a node nearer the pointer than the marker keeps the click). True if a marker was hit.
  function hzPick(ev, isClick) {
    var svg = $('#basin-map'), ctm = svg.getScreenCTM();
    if (!ctm) return false;
    var pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    var p = pt.matrixTransform(ctm.inverse()), best = null, bestD = Infinity, slack = isClick ? 6 : 3;
    Object.keys(hzItems).forEach(function (k) {
      hzItems[k].forEach(function (it, i) { var d = Math.hypot(it.x - p.x, it.y - p.y); if (d < Math.max(it.rr + slack, 8) && d < bestD) { bestD = d; best = k + ':' + i; } });
    });
    var nodeD = Infinity;
    all.forEach(function (e) { nodeD = Math.min(nodeD, Math.hypot(e.map.x - p.x, e.map.y - p.y)); });
    var hit = best && bestD < nodeD;
    svg.classList.toggle('hz-hover', !!hit);
    // a hover tip stays 1 s after the pointer leaves it (an auto mouse-jiggler must not close it); a click elsewhere closes it
    if (!hit) { if (isClick || !hzTip.key) hideHzTip(isClick); else if (!hzTip.hold) hzTip.hold = setTimeout(function () { hzTip.hold = null; hideHzTip(false); }, 1000); return false; }
    clearTimeout(hzTip.hold); hzTip.hold = null;
    if (isClick) { if (hzTip.pinned && hzTip.key === best) hideHzTip(true); else showHzTip(best, true); }
    else if (!hzTip.pinned || hzTip.key !== best) showHzTip(best, false);
    return true;
  }

  function initMapHazards(svg) {
    if (!$('#map-tip')) {
      var tip = document.createElement('div');
      tip.className = 'tooltip map-tip'; tip.id = 'map-tip'; tip.hidden = true; tip.setAttribute('role', 'tooltip');
      svg.parentNode.appendChild(tip);
    }
    svg.addEventListener('pointermove', function (ev) { if (ev.pointerType !== 'touch') hzPick(ev, false); });
    svg.addEventListener('pointerleave', function () { svg.classList.remove('hz-hover'); if (hzTip.key && !hzTip.hold) hzTip.hold = setTimeout(function () { hzTip.hold = null; hideHzTip(false); }, 1000); });
    svg.addEventListener('focusin', function (ev) { var g = ev.target.closest && ev.target.closest('.hz-mk'); if (g) showHzTip(g.getAttribute('data-hz'), false); });
    svg.addEventListener('focusout', function (ev) { if (ev.target.closest && ev.target.closest('.hz-mk')) hideHzTip(true); });
    svg.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') hideHzTip(true); });
    document.addEventListener('pointerdown', function (ev) { if (hzTip.pinned && !svg.contains(ev.target)) hideHzTip(true); });
    // Legend entries for the fire markers (an outage entry belongs with that layer).
    var lg = document.querySelector('#ws-map .map-legend .lg-st');
    if (lg && !lg.querySelector('.lg-hz')) {
      var ic = function (cls) { return '<svg class="lg-hz-ic hz-fire ' + cls + '" viewBox="-8 -8 16 16" aria-hidden="true">' + hzGlyph('fire', 6) + '</svg>'; };
      lg.insertAdjacentHTML('beforeend', '<li class="lg-hz">' + ic('wildfire') + 'Wildfire</li><li class="lg-hz">' + ic('prescribed') + 'Prescribed burn</li>');
    }
  }

  // ---- NWS flood categories + forecast (NOAA NWPS) --------------------------

  var N = H.nwps;
  var fmtDayUTC = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

  function nwpsGauge(s) { var o = state.nwps && state.nwps[s.id]; return o ? o.gauge : null; }

  function fcatBadge(cat, prefix) {
    return '<span class="fcat fcat-' + cat + '">' + prefix + esc((N.LABEL[cat] || cat).toUpperCase()) + '</span>';
  }

  function thresholdsLine(th) {
    return N.CATS.filter(function (c) { return th[c].stage != null; }).map(function (c) {
      return '<span class="fth fth-' + c + '">' + N.LABEL[c] + ' ' + fmt(th[c].stage, 1) + '</span>';
    }).join(' ') + ' <span class="hint">ft (NWS flood stages)</span>';
  }

  // Horizontal ruler: flood-category bands (live NWS thresholds), current stage, 7-day forecast peak.
  function floodRuler(th, stage, peak) {
    var w = 200, top = 0;
    N.CATS.forEach(function (c) { if (th[c].stage != null) top = Math.max(top, th[c].stage); });
    top = Math.max(top, stage || 0, (peak && peak.stage) || 0) * 1.1;
    var x = function (v) { return Math.max(0, Math.min(w, (v / top) * w)); };
    var s = '<svg class="flood-ruler" viewBox="0 0 ' + w + ' 26" preserveAspectRatio="none" aria-hidden="true">';
    s += '<rect class="fr-track" x="0" y="9" width="' + w + '" height="8"/>';
    var defined = N.CATS.filter(function (c) { return th[c].stage != null; });
    defined.forEach(function (c, i) {
      var a = x(th[c].stage), b = i < defined.length - 1 ? x(th[defined[i + 1]].stage) : w;
      s += '<rect class="fr-' + c + '" x="' + a.toFixed(1) + '" y="9" width="' + Math.max(0, b - a).toFixed(1) + '" height="8"/>';
    });
    if (peak) s += '<line class="fr-peak" x1="' + x(peak.stage).toFixed(1) + '" x2="' + x(peak.stage).toFixed(1) + '" y1="3" y2="23"/>';
    if (stage != null) s += '<path class="fr-now" d="M' + x(stage).toFixed(1) + ' 8 l-4 -6 h8 z M' + x(stage).toFixed(1) + ' 8 v10"/>';
    return s + '</svg>';
  }

  // Flood block for a river card (full=false) or the details panel (full=true).
  // " (forecast was 13.2 ft)" when the NWS crest moved ≥ 0.1 ft since the previous issuance (js/fcstghost.js), else ''.
  function crestWasHTML(s) {
    var G = H.fcstGhost, c = G ? G.crest(s.id) : null, w = G ? G.crestWas(c) : '';
    return w ? ' <span class="vt-tag" title="' + esc('Previous NWS forecast crest ' + fmt(c.prevStage, 2) + ' ft' + (c.prevT ? ' at ' + stamp(c.prevT) : '') + (c.prevIssued ? ', issued ' + stamp(c.prevIssued) : '')) + '">' + esc(w) + '</span>' : '';
  }
  function floodBlock(s, full) {
    if (!N) return '';
    var lid = N.LIDS[s.id];
    if (lid === null) return '<div class="flood"><p class="flood-note">No NWS flood stages published for this gauge.</p></div>';
    if (!state.nwps) return '<div class="flood"><p class="flood-note">' + LOADING + '</p></div>';
    var o = state.nwps[s.id], g = o && o.gauge;
    if (!g) return '<div class="flood"><p class="flood-note warntext">NWS data unavailable' + (o && o.error ? ' (' + esc(o.error) + ')' : '') + '.</p></div>';
    var th = g.thresholds, d = stData(s), us = d && H.latest(d.stage);
    var stage = us ? us.v : g.observed.stage;
    var nowCat = g.observed.category || N.categoryFor(stage, th);
    var peak = g.peak, fcCat = g.nwsForecastCategory || (peak && peak.category);
    var h = '<div class="flood"><div class="flood-badges">';
    h += nowCat ? fcatBadge(nowCat, 'NWS NOW: ') : '<span class="fcat">NWS: NO CATEGORY</span>';
    if (fcCat && fcCat !== nowCat) h += fcatBadge(fcCat, 'FORECAST: ');
    if (o.stale) h += '<span class="tag watch">CACHED</span>';
    h += '</div>';
    if (th) h += floodRuler(th, stage, peak) + '<p class="flood-note mono">' + thresholdsLine(th) + '</p>';
    else h += '<p class="flood-note">No NWS flood stages published for this gauge.</p>';
    h += peak
      ? '<p class="flood-note">Forecast peak (7 d): <b>' + fmt(peak.stage, 2) + ' ft</b>' + (peak.flow != null ? ' · ' + fmt(peak.flow) + ' cfs' : '') + ' · ' + stamp(peak.t) + crestWasHTML(s) + '</p>'
      : '<p class="flood-note">No current NWS forecast.</p>';
    if (full) {
      if (g.forecast) h += '<p class="flood-note hint">NWS/NWRFC forecast (via NOAA NWPS), issued ' + stamp(g.forecast.issued) + '.</p>';
      if (g.observed.stage != null) h += '<p class="flood-note hint">NWPS observed: ' + fmt(g.observed.stage, 2) + ' ft' +
        (g.observed.flow != null ? ' · ' + fmt(g.observed.flow) + ' cfs' : '') + (g.observed.t ? ' · ' + stamp(g.observed.t) : '') + '</p>';
      if (g.crests.length) h += '<p class="flood-note">Historic crests (NWS): ' + g.crests.map(function (c) {
        return '<b>' + fmt(c.stage, 1) + ' ft</b> ' + fmtDayUTC.format(new Date(c.t));
      }).join(' · ') + '</p>';
    }
    return h + '</div>';
  }

  // ---- TDG (Dexter / Cougar tailwater) --------------------------------------

  function tdgChip(p) {
    if (!H.tdg || !H.tdg.SERIES[p.code]) return '';
    return H.tdg.chipHTML(p.code, state.tdg ? state.tdg[p.code] : null, stamp);
  }

  // "lo–hi", "≤ hi" or "≥ lo" (°F values, one decimal).
  function bandText(lo, hi) { return lo != null && hi != null ? fmt(lo, 1) + '–' + fmt(hi, 1) : hi != null ? '≤ ' + fmt(hi, 1) : lo != null ? '≥ ' + fmt(lo, 1) : '—'; }

  // ---- Estimated Lookout Point release (js/outflowest.js on js/outflowcheck.js) ----------------------
  // Loaded lazily (30 days of USACE hourly outflow and Dexter forebay, 15-min USGS DEXO and the two upstream
  // gauges, the Dexter rating), refreshed every 30 min, never blocking the board. Shown only for Lookout Point.
  var oest = { at: 0, busy: false, r: null };
  function loadOest() {
    var E = H.outflowEst, OC = H.outflowCheck;
    if (!E || !OC || !H.ratings || !H.usgsFetch || oest.busy || Date.now() - oest.at < 30 * 60000) return;
    oest.busy = true;
    var now = Date.now(), start = now - (E.BACK_DAYS + 1) * DAY, C = OC.CONFIG, sites = [C.dexo.site, C.upstream[0].site, C.upstream[1].site];
    var cw = function (name, unit) { return H.fetchCwms({ name: name, unit: unit }, start, now); };
    var def = Object.assign({ group: 'storage', code: 'DEX', source: 'cwms' }, H.ratings.cwmsDefs('storage', 'DEX')[0]);
    var iv = H.usgsFetch({ sites: sites, codes: ['00060'], start: start, end: now }, 60000).then(function (j) { return H.parseUsgs(j); });
    var dexIn = cw(C.series.dexIn, 'cfs').then(null, function () { return null; });   // optional: only the Dexter pair needs it
    Promise.all([cw(C.series.reported, 'cfs'), cw(C.series.dexElev, 'ft'), iv, H.ratings.load(def), dexIn]).then(function (r) {
      var f = function (site) { return r[2] && r[2][site] && r[2][site].flow || null; };
      oest.r = E.latest({ reported: r[0], dexElev: r[1], dexo: f(sites[0]), mf: f(sites[1]), hc: f(sites[2]), dexRating: r[3].data, dexIn: r[4] }, Date.now());
    }, function () { oest.r = null; }).then(function () {
      oest.busy = false; oest.at = Date.now();
      renderList();
      var e = byId[state.selectedId];
      if (e && (e.code === 'LOP' || e.code === 'DEX')) renderDetails();
    });
  }
  function oestFor(p) { return p && p.code === 'LOP' && oest.r && oest.r.est != null ? oest.r : null; }
  // Dexter inflow estimate (same trailing windows): best LOP release + local inflow between the dams, vs USACE's computed DEX inflow.
  function oestDex(p) { return p && p.code === 'DEX' && oest.r && oest.r.dex && oest.r.dex.est != null ? oest.r.dex : null; }
  function oestDexTip(r) {
    var hm = function (t) { return fmtClock.format(t).replace(/^24/, '00').slice(0, 5); };
    return 'Est. inflow ' + fmt(r.est, 0) + (r.unc != null ? ' ±' + fmt(r.unc, 0) : '') + ' cfs · USACE ' + fmt(r.rep, 0) + ' · diff ' + signed(r.diff, 0) +
      '\n' + Math.round((r.t1 - r.t0) / 3600e3) + '-h trend to ' + hm(r.t1) + (r.usual != null ? ' · usual diff ' + signed(r.usual, 0) : '') + (r.abnormal ? ' · unusual' : '');
  }
  // Reported (latest USACE value) over the estimate, stacked; the estimate tinted by how far the two window means differ.
  // Board row (small): the column is narrow, so "≈" marks the estimate and the labels are in the row's tooltip.
  function oestPair(out, r, small) {
    var est = '<span class="oe-l oe-est' + (r.abnormal ? ' oe-bad' : '') + '" style="--oe:' + r.tint.toFixed(2) + '">';
    return small ? '<span class="oe-pair oe-sm"><span class="oe-l">' + fmt(out.v, 0) + '</span>' + est + '≈' + fmt(r.est, 0) + '</span></span>'
      : '<span class="oe-pair"><span class="oe-l">' + fmt(out.v, 0) + '<span class="unit">cfs</span>' + ageChip(out.t) + '<i>USACE</i></span>' + est + fmt(r.est, 0) + '<i>Est.</i></span></span>';
  }
  function oestTip(r) {
    var hm = function (t) { return fmtClock.format(t).replace(/^24/, '00').slice(0, 5); };
    return 'Est. release ' + fmt(r.est, 0) + (r.unc != null ? ' ±' + fmt(r.unc, 0) : '') + ' cfs · USACE ' + fmt(r.rep, 0) + ' · diff ' + signed(r.diff, 0) +
      '\n' + (r.changed != null ? 'changed ' + hm(r.changed) + ' · 3-h trend' : '3-h trend to ' + hm(r.t1)) + (r.usual != null ? ' · usual diff ' + signed(r.usual, 0) : '') + (r.abnormal ? ' · unusual' : '');
  }

  // ---- Readouts ------------------------------------------------------------

  function reservoirReadouts(p, full, extra) {
    var d = projData(p), L = function (k) { return d && H.latest(d[k]); };
    var e = d && H.latest(poolOf(d)), r = d && H.ruleToday(d.rule), st = L('stor'), out = d && H.latest(outOf(d)), inn = L('inflow');
    // Readings carried on from USGS while USACE is behind: say so under the value.
    var fromUsgs = function (s, pt, what) { return s && s.usgsFrom && pt && pt.t >= s.usgsFrom ? 'USGS ' + what + ' · USACE last ' + (s.cwmsLast ? fmtClock.format(s.cwmsLast).replace(/^24/, '00').slice(0, 5) : '—') : ''; };
    var poolNote = fromUsgs(d && d.pool, e, 'lake gage ' + (p.lake || '')), outNote = fromUsgs(d && d.outNow, out, 'gage ' + (p.gage ? p.gage.site : ''));
    var S = function (k) { return p.series[k] ? H.srcLink({ cwms: p.series[k].name, unit: p.series[k].unit }) : ''; };
    var h = kvVal('Pool elev' + S('elev'), val(e, 1, 'ft', 'hl', poolNote));
    var gv = d && govTarget(p), dev = e && gv ? e.v - gv.v : null, devR = e && r ? e.v - r.v : null;
    if (gv && gv.kind === 'target') {
      h += kv('vs ' + esc(govShort(gv)), signed(dev, 1), 'ft', dev < -H.SETTINGS.ruleBelowFt || dev > H.SETTINGS.ruleAboveFt ? 'watchtext' : '', 'Pool minus the published ' + esc(gv.label) + ' (' + fmt(gv.v, 1) + ' ft today); it supersedes the rule curve while lower than it' + (devR != null ? '. vs rule curve (' + fmt(r.v, 1) + ' ft): ' + signed(devR, 1) + ' ft' : ''));
    } else h += kv('vs rule' + S('rule'), !d ? LOADING : devR == null ? NA : signed(devR, 1), devR == null ? '' : 'ft', '', r ? 'Pool minus the USACE rule curve (' + fmt(r.v, 1) + ' ft today)' : '');
    var pr = d && H.poolRate(poolOf(d));
    h += kv('Pool rate', !d ? LOADING : pr ? rateText(pr) : NA, pr ? 'ft/hr' : '', pr ? (pr.v > 0.005 ? 'rate-up' : pr.v < -0.005 ? 'rate-dn' : '') + (isStale(pr.t) ? ' is-stale' : '') : '', pr ? rateTip(pr) : 'Not enough recent pool readings for a rate');
    if (p.cons) {
      var pf = st ? H.percentFull(p, st.v) : null;
      var stS = st && isStale(st.t);
      h += kv('% full <span class="hint">derived</span>', !d ? LOADING : !pf ? NA : (pf.below ? 'Below cons. pool' : fmt(pf.clamped, 1)) + (stS ? ageChip(st.t) : ''),
        pf && !pf.below ? '%' : '', (pf && pf.below ? 'watchtext' : '') + (stS ? ' is-stale' : ''), pf ? '(storage − bottom) ÷ conservation capacity' + (stS ? ' · from USACE storage, ' + ageText(st.t) + ' old' : '') : '');
    } else if (p.powerPool) {
      h += kv('% full', 'n/a', '', 'na', 'No conservation pool (run-of-river). Band ' + p.powerPool.elevBottom + '–' + p.powerPool.elevTop + ' ft');
    } else {
      h += kv('% full', p.consFromLevels && p.consTried !== true ? LOADING : NA, '', 'na', 'needs CWMS conservation limits');
    }
    var oe = oestFor(p);
    if (oe && out) h += kv('Outflow' + S('out'), oestPair(out, oe, false), '', isStale(out.t) ? 'is-stale' : '', esc(oestTip(oe)) + ' <a href="#/x-outflow">Outflow check ▸</a>');
    else h += kvVal('Outflow' + S('out'), val(out, 0, 'cfs', '', outNote || (p.cbt ? 'hourly average' : '')));
    var od = oestDex(p);
    if (od && inn) h += kv('<span title="Computed by USACE from outflow and the change in storage">Inflow</span>' + S('inflow'), oestPair(inn, od, false), '', isStale(inn.t) ? 'is-stale' : '', esc(oestDexTip(od)).replace(/\n/g, '<br>'));
    else h += kvVal('<span title="Computed by USACE from outflow and the change in storage">Inflow</span>' + S('inflow'), val(inn, 0, 'cfs', inn && inn.v < 0 ? 'neg' : '', inn && inn.v < 0 ? 'computed from storage change; negative as reported' : ''));
    if (full) {
      h += kvVal('Storage' + S('stor'), p.noStorage ? { html: 'n/a', unit: '', cls: 'na', sub: 'not published' } : val(st, 0, 'ac-ft'));
      if (p.cons) h += kv('Conservation pool', fmt(p.cons.elevBottom, 1) + '–' + fmt(p.cons.elevTop, 1), 'ft', '', 'CWMS bottom/top of conservation' + (p.consFromLevels ? ' (read at runtime)' : ''));
    }
    return '<dl class="kv">' + h + (extra || '') + '</dl>';
  }

  function stationReadouts(s, full, extra) {
    var d = stData(s), L = function (k) { return d && H.latest(d[k]); };
    var flow = L('flow'), stage = L('stage'), tc = L('tempC');
    var U = function (pc) { return H.srcLink({ usgs: s.site, param: pc }); };
    var h = s.params.indexOf('flow') < 0
      ? kv('Flow' + U('00060'), !d ? LOADING : NA, '', '', 'no discharge series published for this gauge')
      : kvVal('Flow' + U('00060'), val(flow, 0, 'cfs', s.primary === 'flow' ? 'hl' : '', flow && isProvisional(flow.q) ? 'provisional' : ''));
    h += kvVal('Stage' + U('00065'), val(stage, 2, 'ft', s.primary === 'stage' ? 'hl' : '', stage && isProvisional(stage.q) ? 'provisional' : ''));
    var tf = tc ? { v: H.cToF(tc.v) } : null;
    h += kvVal('Water temp' + U('00010'), val(tf, 1, '°F', '', tc ? fmt(tc.v, 1) + ' °C as reported' : ''));
    var prim = d && H.stationPrimary(s, d), w = window24(prim);
    var ch = w && w.v.length > 1 ? w.v[w.v.length - 1] - w.v[0] : null;
    var unit = s.primary === 'flow' ? 'cfs' : 'ft';
    h += kv('24 h change <span class="hint">derived</span>', !d ? LOADING : ch == null ? NA : signed(ch, s.primary === 'flow' ? 0 : 2), ch == null ? '' : unit, '', '');
    if (full) {
      h += kv('USGS site' + U(''), s.site, '', '', esc(s.usgsName));
    }
    return '<dl class="kv">' + h + (extra || '') + '</dl>';
  }



  // ---- Detail panel --------------------------------------------------------

  // ---- Workspace: selected project header + "More" ----------------------------

  // Folder tabs across the top of the project panel: one per reservoir (a selected river gauge gets
  // its own tab at the end). Active tab is bright and joins the panel; the others sit behind it.
  function renderTabs() {
    var box = $('#ws-tabs');
    if (!box) return;
    var sel = byId[state.selectedId], list = H.boardProjects();
    if (sel && sel.kind !== 'reservoir') list.push(sel);
    setHTML(box, list.map(function (e) {
      var on = e.id === state.selectedId, st = statusOf(e);
      return '<button type="button" class="ws-tab' + (on ? ' on' : '') + (e.kind !== 'reservoir' ? ' river' : '') + '" role="tab" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '" data-id="' + e.id + '" title="' + esc(e.name + ' · ' + st.label) + '">' +
        '<span class="light ' + st.level + '" aria-hidden="true"></span>' + (e.kind === 'reservoir' ? '<span class="ws-tab-code">' + esc(e.code) + '</span>' : esc(shortName(e))) + '</button>';
    }).join(''));
    var a = box.querySelector('.ws-tab.on');
    if (a && a.scrollIntoView && box.scrollWidth > box.clientWidth) {
      var l = a.offsetLeft - box.offsetLeft, r = l + a.offsetWidth;
      if (l < box.scrollLeft || r > box.scrollLeft + box.clientWidth) box.scrollLeft = l - 24;
    }
  }

  // The dock calculator for the dam shown (js/assistant.js openCalc), where the calculator offers it.
  function calcIcon(e) {
    var A = H.assistant;
    if (!e || e.kind !== 'reservoir' || !A || !A.openCalc || !A.calcSites || A.calcSites().indexOf(e.code) < 0) return '';
    return '<button type="button" class="ws-calc" data-calc-open="' + esc(e.code) + '" aria-label="Gate calculator for ' + esc(e.name) + '" title="Gate calculator">' + (A.CALC_ICON || '') + '</button>';
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-calc-open]') : null;
    if (b && H.assistant && H.assistant.openCalc) { ev.preventDefault(); H.assistant.openCalc(b.getAttribute('data-calc-open')); }
  });
  // Header: name, status and the handful of numbers that matter, above the chart.
  function renderDetails() {
    var e = byId[state.selectedId], st = statusOf(e), h;
    var isRes = e.kind === 'reservoir';
    var sub = isRes ? e.river + ' · ' + e.purpose : e.river + ' · USGS ' + e.site;
    h = '<div class="ws-title"><div>' +
      '<h2>' + esc(e.name) + calcIcon(e) + '</h2><p class="ws-sub">' + esc(sub) + '</p></div>' + statusPill(st) + '</div>';
    if (isRes) {
      var w = wxSummary(e), rain = !H.weather || !H.weather.BASINS[e.code] ? '' :
        kv('Rain 24 h <span class="hint">model · basin above the dam</span>', !state.wx ? LOADING : w ? inch(w.past24) : NA, w ? 'in' : '', '', w ? 'Past 24 h, mean of two model points for this basin (not a gauge). Next 24 h: ' + inch(w.next24) + ' in.' : '');
      var gd = projData(e), gl = gd && H.latest(gd.gage), co = gd && H.latest(gd.out);
      var bl = belowLevel(e);
      var gage = !e.gage ? (bl ? kv(esc(bl.label), fmt(bl.v, bl.dec), 'ft', '', 'Water level just below the dam: ' + esc(e.tail.name) + ' elevation (' + esc(bl.src) + ') at ' + esc(stamp(bl.t)) + '. ' + esc(e.name) + ' releases straight into it.') : '')
        : kv(esc(e.gage.short) + ' gage' + H.srcLink({ usgs: e.gage.site, param: '00060' }), !state.snap ? LOADING : gl ? fmt(gl.v, 0) + '<span class="unit">cfs</span>' + (bl ? ' <span class="kv-sep">·</span> ' + fmt(bl.v, bl.dec) : '') : NA, gl ? (bl ? 'ft' : 'cfs') : '', '',
        gl ? 'Measured by USGS ' + e.gage.site + ' (' + esc(e.gage.name) + ') at ' + esc(stamp(gl.t)) + (co ? '; USACE outflow last reported ' + esc(stamp(co.t)) : '') + '. USGS usually posts it sooner than the USACE outflow.' + (bl ? ' Gage height ' + fmt(bl.v, 2) + ' ft at ' + esc(stamp(bl.t)) + ' (USGS 00065).' : '') + (e.gage.note ? ' Note: ' + esc(e.gage.note) + '.' : '') : '');
      h += reservoirReadouts(e, false, gage + rain);
      if (w) h += '<p class="ws-wx">' + wxState(w) + '</p>' + (w.wind ? '<p class="ws-wx">' + windText(w, false) + '</p>' : '');
    } else {
      h += stationReadouts(e, false, floodKv(e));
    }
    setHTML($('#ws-head'), h);
    renderTabs();
    renderMore(e);
  }

  // NWS flood category now (and forecast, if different) as one header cell for river gauges.
  function floodKv(s) {
    if (!N) return '';
    var lid = N.LIDS[s.id];
    if (lid === null) return kv('NWS flood', '<span class="na">none published</span>', '', '', '');
    var o = state.nwps && state.nwps[s.id], g = o && o.gauge;
    if (!g) return kv('NWS flood', state.nwps ? NA : LOADING, '', '', '');
    var d = stData(s), us = d && H.latest(d.stage), stage = us ? us.v : g.observed.stage;
    var nowCat = g.observed.category || N.categoryFor(stage, g.thresholds), fcCat = g.nwsForecastCategory || (g.peak && g.peak.category);
    return kv('NWS flood', nowCat && nowCat !== 'none' ? fcatBadge(nowCat, '') : '<span class="na">below action</span>', '', '', fcCat && fcCat !== nowCat ? 'forecast: ' + esc(N.LABEL[fcCat] || fcCat) : '');
  }

  // "More about …": everything else for the selected point, collapsed by default (remembered).
  // "More about …": only what is not already above (header numbers, rain/wind lines, chart strips).
  function renderMore(e) {
    var isRes = e.kind === 'reservoir', h = '';
    $('#ws-more-sum').textContent = 'More about ' + e.name;
    if (isRes) {
      var d = projData(e);
      h += levelsSection(e);
      var stl = d && H.latest(d.stor), Ss = e.series.stor ? H.srcLink({ cwms: e.series.stor.name, unit: e.series.stor.unit }) : '';
      h += '<section class="ws-sec"><h3>Storage</h3><dl class="kv ws-kv-more">' +
        kvVal('Storage' + Ss, e.noStorage ? { html: 'n/a', unit: '', cls: 'na', sub: 'not published' } : val(stl, 0, 'ac-ft')) +
        (e.cons ? kv('Conservation pool', fmt(e.cons.elevBottom, 1) + '–' + fmt(e.cons.elevTop, 1), 'ft', '', 'CWMS bottom / top of conservation' + (e.consFromLevels ? ' (read at runtime)' : '')) : '') +
        (e.powerPool ? kv('Power pool band', fmt(e.powerPool.elevBottom, 1) + '–' + fmt(e.powerPool.elevTop, 1), 'ft', '', 'run-of-river') : '') + '</dl></section>';
      h += snowSection(e);
      var tdg = tdgChip(e);
      if (tdg) h += '<section class="ws-sec"><h3>Total dissolved gas below the dam</h3>' + tdg + '</section>';
    } else {
      h += '<section class="ws-sec"><h3>NWS flood stages and forecast</h3>' + floodBlock(e, true) + '</section>';
      // (The ODEQ temperature target is on the board's Temp °F column and the temperature trend; no separate line here.)
    }
    setHTML($('#ws-more-body'), h);
  }

  // Measured precipitation at the SNOTEL gauges in the basin, and the model freezing level (rain vs snow).
  function snowSection(e) {
    var W = H.weather, w = wxSummary(e), sts = W ? W.stationsFor(e.code) : [], sn = state.wxSno;
    if (!W || (!sts.length && (!w || w.fzNow == null))) return '';
    var h = '<section class="ws-sec"><h3>Snow level and measured precipitation</h3>';
    if (w && w.fzNow != null) h += '<p class="ws-line">Freezing level <b class="mono">' + fmt(Math.round(w.fzNow / 100) * 100) + ' ft</b>' + (w.tempNow != null ? ' · ' + fmt(w.tempNow, 0) + ' °F basin mean' : '') + ' <span class="hint">(model; rain below, snow above)</span></p>';
    if (sts.length) {
      h += !sn ? '<p class="na loading">loading SNOTEL…</p>' : '<table class="ws-table"><thead><tr><th>NRCS SNOTEL station</th><th>Elev ft</th><th>6 h in</th><th>24 h in</th></tr></thead><tbody>' + sts.map(function (st) {
        var a = sn.stations[st.triplet], d6 = W.accumDiff(a, Date.now(), 6), d24 = W.accumDiff(a, Date.now(), 24);
        return '<tr><th>' + esc(st.name) + ' <a class="src-link" href="https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=' + st.triplet.split(':')[0] + '" target="_blank" rel="noopener" title="NRCS SNOTEL ' + esc(st.name) + '">↗</a></th>' +
          '<td class="mono">' + fmt(st.elevFt) + '</td><td class="mono">' + (d6 ? fmt(d6.v, 1) : '—') + '</td><td class="mono">' + (d24 ? fmt(d24.v, 1) : '—') + '</td></tr>';
      }).join('') + '</tbody></table><p class="hint">Measured at high-elevation gauges in this basin (rain and snow water); they usually read wetter than the reservoir.</p>';
    }
    return h + '</section>';
  }

  // "Levels and targets" (folded in from the old Teacup page): published elevation target today and its
  // next changes, structural levels with the distance from the pool, and today's 30-yr statistics.
  var STOR_TARGETS = {
    HCR: [{ id: 'Stor.Inst.0.Interim_Operations', label: 'Interim operations (storage)' }, { id: 'Stor.Inst.0.Injunction-Target', label: 'Injunction target (storage)' }]
  };
  var fChg = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric' });
  function levelsSection(e) {
    var LVm = H.levels, T = H.teacupCore, lv = levelsFor(e), now = Date.now();
    var head = '<section class="ws-sec"><h3>Levels and targets <span class="hint">published CWMS location levels</span></h3>';
    if (!LVm || !L) return '';
    if (!lv) return head + '<p class="na loading">Loading levels…</p></section>';
    var d = projData(e), el = d && H.latest(poolOf(d)), h = head;
    var tgt = L.targetFor(e.code, lv), te = tgt && LVm.pick(lv, tgt.id, now), tv = te ? LVm.evalSeasonal(te, now) : null;
    h += '<dl class="ws-facts">';
    if (tgt && te) {
      var ch = T.nextTargetChanges(te, now, 3);
      h += '<div><dt>' + esc(tgt.label) + '</dt><dd>' + (tv == null ? '<span class="na">none today</span>' : '<b class="mono tgt-val">' + fmt(tv, 1) + ' ft</b> today' + (el ? ' · pool ' + signed(el.v - tv, 1) + ' ft' : '')) +
        (ch.length ? ' · next: ' + ch.map(function (c) { return fChg.format(new Date(c.t)) + ' ' + (c.v == null ? 'ends' : fmt(c.v, 1) + ' ft'); }).join(', ') : '') + '</dd></div>';
    } else h += '<div><dt>Published target</dt><dd><span class="na">no injunction or interim elevation target published</span></dd></div>';
    (STOR_TARGETS[e.code] || []).forEach(function (o) {
      var se = LVm.pick(lv, o.id, now); if (!se) return;
      var sv = LVm.evalSeasonal(se, now);
      h += '<div><dt>' + esc(o.label) + '</dt><dd>' + (sv == null ? '<span class="na">none today</span>' : '<span class="mono">' + fmt(sv) + ' ac-ft</span> today') + '</dd></div>';
    });
    var sp = function (k) { var x = LVm.pick(lv, LVm.IDS[k], now); return x ? LVm.evalSeasonal(x, now) : null; };
    if (sp('statsAve') != null) h += '<div><dt>30-yr today</dt><dd class="mono">p05 ' + fmt(sp('statsP05'), 1) + ' · mean ' + fmt(sp('statsAve'), 1) + ' · p95 ' + fmt(sp('statsP95'), 1) + ' ft</dd></div>';
    h += '</dl>';
    var lvls = L.levelValues(lv, now);
    if (lvls.length) h += '<table class="ws-table"><thead><tr><th>Level</th><th>Elev ft</th><th>Pool vs level</th></tr></thead><tbody>' + lvls.map(function (x) {
      return '<tr><th>' + esc(x.label) + '</th><td class="mono">' + fmt(x.v, 1) + '</td><td class="mono">' + (el ? signed(el.v - x.v, 1) + ' ft' : '—') + '</td></tr>';
    }).join('') + '</tbody></table>';
    return h + '<p class="hint">Published targets, not a statement of current operations. <a href="#/docs">Docs ▸</a></p></section>';
  }

  // ---- Project list (left column) ----------------------------------------------

  function cell(v, cls, title) { return '<span class="ws-v mono' + (cls ? ' ' + cls : '') + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + v + '</span>'; }

  // "Middle Fork Willamette at Jasper" -> "MF Willamette · Jasper" (full name in the tooltip).
  function shortName(e) {
    if (e.kind === 'reservoir') return e.name;
    return e.name.replace(/^Middle Fork /, 'MF ').replace(/^Coast Fork /, 'CF ').replace(/^South Fork /, 'SF ')
      .replace(/ (at|near) /, ' · ').replace(/ below /, ' · blw ');
  }

  // icon: mini teacup (reservoirs) or null for the status light; tip: extra tooltip; tag: badge after the name.
  function listRow(e, cols, icon, tip, tag) {
    var st = statusOf(e), sel = e.id === state.selectedId;
    return '<li class="ws-row ' + (e.kind === 'reservoir' ? 'ws-row-res' : 'ws-row-riv') + (sel ? ' selected' : '') + '" role="option" tabindex="0" aria-selected="' + sel + '" data-id="' + e.id + '" title="' + esc((tip || e.name) + ' · ' + st.label + (st.reason ? ' · ' + st.reason : '')) + '">' +
      (icon ? '<span class="ws-icon">' + icon + '<span class="light ' + st.level + '" aria-hidden="true"></span></span>' : '<span class="ws-icon"><span class="light ' + st.level + '" aria-hidden="true"></span></span>') +
      '<span class="ws-name">' + esc(shortName(e)) + (tag ? ' ' + tag : '') + '</span>' + cols + '</li>';
  }

  // Mini teacup for a list row: water level within the conservation pool (by elevation, like the old
  // Teacup page), coloured by rule-curve status, with the rule curve as a dashed line. Dexter (no
  // conservation pool) gets a tube for its power-pool band.
  function miniCup(p, el, r) {
    var T = H.teacupCore, rd = T.ruleDelta(el ? el.v : null, r ? r.v : null, H.SETTINGS.ruleBelowFt, H.SETTINGS.ruleAboveFt), cls = rd.status || 'none';
    var lim = p.noStorage ? p.powerPool : p.cons, top = 3, bot = 19, f = el && lim ? T.elevFraction(el.v, lim.elevBottom, lim.elevTop) : null;
    var y = function (fr) { return (bot - fr * (bot - top)).toFixed(1); };
    var s = '<svg class="mini-cup" viewBox="0 0 24 22" aria-hidden="true">';
    var shape = p.noStorage ? '<rect x="8" y="' + top + '" width="8" height="' + (bot - top) + '" rx="1.5"/>' : '<path d="M2 ' + top + ' L22 ' + top + ' L18.5 ' + bot + ' L5.5 ' + bot + ' Z"/>';
    var id = 'mc-' + p.code;
    s += '<defs><clipPath id="' + id + '">' + shape + '</clipPath></defs>';
    if (f != null && f > 0) s += '<rect class="cup-water ' + cls + '" clip-path="url(#' + id + ')" x="0" y="' + y(f) + '" width="24" height="' + (bot - y(f) + 1) + '"/>';
    s += shape.replace('<rect ', '<rect class="mini-cup-body" ').replace('<path ', '<path class="mini-cup-body" ');
    if (r && lim) { var rf = T.elevFraction(r.v, lim.elevBottom, lim.elevTop); s += '<line class="mini-cup-rule" x1="0" x2="24" y1="' + y(rf) + '" y2="' + y(rf) + '"/>'; }
    if (el && lim && el.v < lim.elevBottom) s += '<path class="mini-cup-below" d="M9 20 l3 2 l3 -2 z"/>';
    return s + '</svg>';
  }

  // Last 24 h as a tiny line for river rows.
  function miniSpark(s) {
    var w = window24(s);
    if (!w || w.v.length < 2) return '<span class="mini-spark na"></span>';
    var lo = Math.min.apply(null, w.v), hi = Math.max.apply(null, w.v), span = hi - lo || 1, W = 48, Hh = 16;
    var d = w.t.map(function (t, i) { return (i ? 'L' : 'M') + (((t - w.t0) / (w.t1 - w.t0)) * W).toFixed(1) + ' ' + (Hh - 2 - ((w.v[i] - lo) / span) * (Hh - 4)).toFixed(1); }).join('');
    return '<svg class="mini-spark" viewBox="0 0 ' + W + ' ' + Hh + '" preserveAspectRatio="none" aria-hidden="true"><path d="' + d + '"/></svg>';
  }

  // Weather cells for a list row: condition icon + rain past 24 h / next 24 h, and wind (arrow, speed, gusts).
  function wxCells(w) {
    if (!w) return '<span class="ws-wx"><span class="na">' + (state.wx ? '—' : '…') + '</span></span><span class="ws-wind"></span>';
    var c = H.weather.condition ? H.weather.condition(w) : null, x = w.wind;
    var ev = w.event, now = ev && !ev.end ? (c && c.wet ? c.label : 'Rain on and off') : c ? c.label : '';
    var tip = (now ? now + ' · ' : '') + 'rain past 24 h ' + inch(w.past24) + ' in, next 24 h ' + inch(w.next24) + ' in (model)' + (ev && !ev.end && !ev.openStart ? ' · since ' + wxT(ev.start) : ev && ev.end ? ' · dry since ' + wxT(ev.end) : '');
    var wet = w.past24 >= 0.01 || w.next24 >= 0.01;
    var jmp = rainJump(w.past24, w.next24);
    var cell = '<span class="ws-wx' + (jmp ? ' wx-' + jmp : '') + '" title="' + esc(tip) + '">' + wxIcon(c) + '<span class="mono' + (wet ? '' : ' dim') + '">' + rainAmt(w.past24) + rainArrow(w.past24, w.next24) + rainAmt(w.next24) + '</span></span>';
    var wind = !x ? '<span class="ws-wind"></span>' : '<span class="ws-wind wind-' + x.level + '" title="' + esc('Wind ' + x.from + ' ' + fmt(x.speed, 0) + ' mph, gusts ' + fmt(x.gust, 0) + (x.next24 ? '; next 24 h gusts to ' + fmt(x.next24.gust, 0) + ' mph ~' + wxT(x.next24.t) : '')) + '">' +
      windArrow(x.dir) + '<span class="mono">' + esc(x.from) + ' ' + fmt(x.speed, 0) + '<span class="ws-g">g' + fmt(x.gust, 0) + '</span></span></span>';
    return cell + wind;
  }
  function gaugeWx(s) {
    var ser = state.wxSt && state.wxSt.points[s.id];
    return ser && H.weather ? H.weather.summarize(ser, Date.now(), null) : null;
  }

  // Water level below a dam: the below-dam USGS gage height (ft), or the tailwater pool elevation (LOP, GPR).
  function belowLevel(p) {
    var d = projData(p);
    if (!d) return null;
    if (p.gage && d.gageHt) { var l = H.latest(d.gageHt); return l ? { v: l.v, t: l.t, kind: 'stage', dec: 2, s: d.gageHt, label: p.gage.short + ' gage height', src: 'USGS ' + p.gage.site + ' (00065)' } : null; }
    if (p.tail && d.tail) { var tl = H.latest(d.tail); return tl ? { v: tl.v, t: tl.t, kind: 'tail', dec: 1, s: d.tail, label: 'Tailwater (' + p.tail.name + ')', src: 'USACE CWMS ' + p.tail.series } : null; }
    return null;
  }

  // Steadier inflow where USACE's is noisy (js/inflowsmooth.js BEST: Big Cliff 12-h median, Dorena 6-h mass balance):
  // the latest smoothed value { t, v, note } for the board, or null (other dams, or the storage rating still loading).
  var smCache = {};
  function smoothInflow(p, d) {
    var S = H.inflowSmooth, m = S && S.BEST[p.code];
    if (!m || !d || !d.inflow) return null;
    var rt = null;
    if (m.method === 'massBalance') { rt = roRating(p.code); if (!rt || !rt.xs) return null; }   // the board redraws when the rating arrives
    var key = p.code + '|' + (state.snap && state.snap.fetchedAt), c = smCache[p.code];
    if (!c || c.key !== key) {
      var now = Date.now(), s = S.best(p.code, { inflow: d.inflow, out: outOf(d), elev: poolOf(d) }, rt, now - 6 * HOUR, now), l = s && H.latest(s);
      c = smCache[p.code] = { key: key, v: l ? { t: l.t, v: l.v, note: 'smoothed (' + m.hours + '-h ' + (m.method === 'median' ? 'median' : 'mass balance') + ')' } : null };
    }
    return c.v;
  }

  // Outage markers (js/feedhealth.js): the hover text for a dam's series that USACE has stopped sending, '' when current.
  function fhTip(p, key) { var it = H.feedHealth && H.feedHealth.find(state.feedRows, p.code, key); return it ? H.feedHealth.tip(it, stamp) : ''; }
  // Outflow shown from the USGS gauge below the dam (USACE behind)
  function outUsgs(d, out) { var o = outOf(d); return !!(o && o.usgsFrom && out && out.t >= o.usgsFrom); }
  function renderList() {
    var none = '<span class="na">—</span>';
    if (state.snap) { loadOest(); loadTempTargets(); }
    setHTML($('#res-list'), H.boardProjects().map(function (p) {
      var d = projData(p), el = d && H.latest(poolOf(d)), r = d && H.ruleToday(d.rule), out = d && H.latest(outOf(d)), inn0 = d && H.latest(d.inflow), sm = smoothInflow(p, d), inn = sm || inn0;
      var oi = flowOld(inn0, 'inflow'), oo = flowOld(out, 'outflow');
      var gv = d && govTarget(p), dev = el && gv ? el.v - gv.v : null, st = d && H.latest(d.stor), pf = p.cons && st ? H.percentFull(p, st.v) : null;
      var tip = p.name + (el ? ' · pool ' + fmt(el.v, 1) + ' ft' : '') + (pf ? ' · ' + (pf.below ? 'below conservation pool' : fmt(pf.clamped, 1) + ' % full') : '') + (r ? ' · rule curve ' + fmt(r.v, 1) + ' ft' : '');
      return listRow(p,
        cell(el ? fmt(el.v, 1) : none, 'hl' + (el && isStale(el.t) ? ' is-stale' : '') + (poolOf(d) && poolOf(d).usgsFrom && el && el.t >= poolOf(d).usgsFrom ? ' usgs-fill' : ''), poolOf(d) && poolOf(d).usgsFrom && el && el.t >= poolOf(d).usgsFrom ? 'USGS lake gage ' + p.lake + ' at ' + stamp(el.t) + ' (USACE feed behind; its last reading ' + stamp(poolOf(d).cwmsLast) + ')' : '') +
        cell(dev == null ? none : signed(dev, 1) + (gv.kind === 'target' ? '<span class="unit gov-t">' + esc(govShort(gv).replace(/ tgt$/, '').replace(/^injunction$/, 'INJ').toUpperCase()) + '</span>' : ''), dev == null ? '' : dev < -H.SETTINGS.ruleBelowFt || dev > H.SETTINGS.ruleAboveFt ? 'off' : '',
          govTip(gv, r, el, p.code)) +
        rateCell(d && poolOf(d)) +
        flowOldCell((oestDex(p) && inn ? cell(oestPair(inn, oestDex(p), true), inn && isStale(inn.t) ? 'is-stale' : '', 'Inflow: USACE (top) and ≈ estimate. ' + oestDexTip(oestDex(p))) :
          cell(inn ? fmt(inn.v, 0) : none, (inn && inn.v < 0 ? 'neg' : '') + (inn && isStale(inn.t) ? ' is-stale' : ''), 'Inflow (computed by USACE)' + (sm ? ', ' + sm.note + '; latest reading ' + fmt(inn0.v, 0) : '') + (inn && isStale(inn.t) ? ' — ' + (fhTip(p, 'inflow') || 'last reading ' + stamp(inn.t)) : ''))), oi) +
        flowOldCell((oestFor(p) && out ? cell(oestPair(out, oestFor(p), true), out && isStale(out.t) ? 'is-stale' : '', oestTip(oestFor(p))) :
          cell(out ? fmt(out.v, 0) : none, (out && isStale(out.t) ? 'is-stale' : '') + (outUsgs(d, out) ? ' usgs-fill' : ''), out && isStale(out.t) ? 'Outflow — last reading ' + stamp(out.t) : outUsgs(d, out) ? 'Outflow: ' + fhTip(p, 'out') : '')), oo) +
        netCell(inn, out, sm && sm.note, p.code, oi || oo) + belowCell(p) + tempCell(p.code, d && d.gageTempC, p.tempGage ? 'USGS ' + p.tempGage.site + ' ' + p.tempGage.short : '', tempVia(p)) + (H.basinHas('tdg') ? tdgCell(p) : '') + wxCells(wxSummary(p)), miniCup(p, el, gv || r), tip, rowAge([el, oi ? null : inn, oo ? null : out]));
    }).join(''));
    setHTML($('#riv-list'), H.stations.map(function (s) {
      var d = stData(s), prim = d && H.stationPrimary(s, d), l = prim && H.latest(prim), w = window24(prim);
      var flow = s.primary === 'flow', ch = w && w.v.length > 1 ? w.v[w.v.length - 1] - w.v[0] : null;
      var g = nwpsGauge(s), cat = g && (g.observed.category || (N && N.categoryFor(l && !flow ? l.v : g.observed.stage, g.thresholds)));
      return listRow(s,
        '<span class="ws-v">' + miniSpark(prim) + '</span>' +
        cell(l ? fmt(l.v, flow ? 0 : 2) + '<span class="unit">' + (flow ? 'cfs' : 'ft') + '</span>' : none, 'hl' + (l && isStale(l.t) ? ' is-stale' : '') + (!flow && l && lvOfCat(cat) ? ' st-lv' + lvOfCat(cat) : '')) +
        cell(ch == null ? none : signed(ch, flow ? 0 : 2), '', '24 h change') +
        (function () {   // NWS forecast peak, next 5 days, tinted by the warning level it reaches
          var pt = cpFor(s.site), pk = cpPeak(pt, 5);
          if (!pk) return cell(none, '', pt ? 'No forecast in the next 5 days' : 'No NWS forecast for this gauge');
          return cell(cpK(pk.q) + '<span class="unit">' + dayFmt.format(pk.t) + '</span>', pk.lv ? 'st-lv' + pk.lv : '',
            'NWS forecast peak, next 5 days: ' + fmt(pk.q, 0) + ' cfs' + (pk.h != null ? ' (' + fmt(pk.h, 1) + ' ft)' : '') + ' ' + cpWhen(pk.t) + (pk.lv ? ' · reaches ' + LV_NAME[pk.lv] : '') + (pk.action && pk.action.flow ? ' · action ' + fmt(pk.action.flow, 0) + ' cfs' : '') + (pk.issued ? ' · issued ' + stamp(pk.issued) : ''));
        })() +
        (function () { var sl = flow && d && H.latest(d.stage), lv = lvOfCat(cat); return cell(sl ? fmt(sl.v, 2) : none, sl && lv ? 'st-lv' + lv : '', sl ? 'Gage height (USGS 00065) at ' + stamp(sl.t) : (flow ? 'No gage height reported' : 'Gage height is the main reading for this gauge')); })() +
        tempCell(s.id, d && d.tempC, 'USGS ' + s.site) + wxCells(gaugeWx(s)), null, null, (cat && cat !== 'none' ? fcatBadge(cat, '') : '') + rowAge([l]));
    }).join(''));
  }

  // ---- Water temperature against its target (js/temptargets.js) ----------------------------------------
  // Levels for every dam's target are fetched once (CWMS location levels); the board and the trend redraw then.
  var ttLoad = { started: false, done: false }, ttCrit = null, tsCache = { at: null, sites: null };
  // Daily max temperature / mean flow per TMDL gauge from the live snapshot (js/tempsurrogate.js), once per fetch.
  function tsSites() {
    var sn = state.snap, TS = H.tempSurrogate;
    if (!sn || !sn.tempSites || !TS) return null;
    if (tsCache.at !== sn.fetchedAt) tsCache = { at: sn.fetchedAt, sites: TS.sitesFromSeries(sn.tempSites) };
    return tsCache.sites;
  }
  // Newest plausible water temperature (js/temptargets.js okTemp: 0–35 °C, no USGS sentinels), or null.
  function latestTemp(s) {
    var ok = H.tempTargets && H.tempTargets.okTemp;
    if (!s || !s.t || !ok) return s ? H.latest(s) : null;
    for (var i = s.t.length - 1; i >= 0; i--) if (ok(s.v[i])) return { t: s.t[i], v: s.v[i] };
    return null;
  }
  function tmdlOnly(code) { return !!(H.tempSurrogate && H.tempSurrogate.TMDL_ONLY.indexOf(code) >= 0); }
  if (H.tempSurrogate) H.tempSurrogate.setLive(tsSites);
  function loadTempTargets() {
    var TT = H.tempTargets;
    if (!TT || ttLoad.started) return;
    ttLoad.started = true;
    if (TT.loadCriteria) TT.loadCriteria().then(function (c) { ttCrit = c; if (c) renderList(); });
    TT.load().then(function () {
      ttLoad.done = true;
      if (L && L._clear) L._clear();
      state.strips = {};
      renderList();
      if (state.geom) renderChart(false);
    });
  }
  // Δ °C of the live reading outside the target: + above hi (warm), − below lo (cold; agency bands only), 0 inside.
  function tempDelta(tg, v) {
    if (!tg || v == null) return null;
    if (tg.hi != null && v > tg.hi) return v - tg.hi;
    if (tg.kind === 'agency' && tg.lo != null && v < tg.lo) return v - tg.lo;
    return 0;
  }
  // Tint weight 0..1: (|Δ| / 3 °C)², so ~1 °C off is barely tinted and 3 °C or more is full colour.
  function tempTint(d) { return d == null ? 0 : Math.min(1, Math.pow(Math.abs(d) / 3, 2)); }
  // Lookout Point / Detroit: their water reaches the gauge below Dexter / Big Cliff, shown on that row.
  function tempVia(p) { if (tmdlOnly(p.code)) return null; var TT = H.tempTargets, v = TT && TT.DAMS[p.code] && TT.DAMS[p.code].via; return v ? H.projects.filter(function (x) { return x.code === v; })[0] || null : null; }
  function tempRange(tg) { return bandText(tg.kind === 'agency' ? tg.lo : null, tg.hi) + ' °C'; }

  // Board cell: the live reading in °F, its text shaded by degrees off the target (amber warm, blue cold; red only when
  // an agency band is exceeded by more than 2 °C, Apr–Oct); purple when stale. Plain where no target applies. Two-line tooltip.
  // code: project code (dams) or station id (river gauges: no target). via: the dam whose gauge carries this one's water.
  // Red applies Apr–Oct only: the agency winter floors (5 °C at Cougar in December) sit below normal winter releases,
  // so out-of-range winter readings stay amber.
  function tempRedSeason(t) {
    var m = +new Date(t).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric' });
    return m >= 4 && m <= 10;
  }
  function tempCell(code, s, siteLabel, via) {
    var none = '<span class="na">—</span>';
    if (via) return cell(none, '', 'Same gauge as ' + via.name + ': see that row');
    if (tmdlOnly(code)) return tmdlCell(code, s);
    var l = latestTemp(s);
    if (!l) return cell(none, '', 'No water temperature reported');
    var now = Date.now(), TT = H.tempTargets, tg = TT ? TT.get(code, now) : null;
    if (tg && tg.kind === 'tmdl') tg = null;   // the 2006 TMDL targets are superseded: not shown
    var st = TT && tg ? TT.status(code, s, now) : null;
    var dF = function (c) { return fmt(H.cToF(c), 1) + ' °F'; }, d = tempDelta(tg, l.v), w = tempTint(d);
    var cls = (isStale(l.t) ? 'is-stale ' : '') + (d > 0 ? (tg.kind === 'agency' && d > 2 && tempRedSeason(now) ? 'tp-crit' : 'tp-warm') : d < 0 ? 'tp-cold' : '');
    var line1 = 'Now ' + dF(l.v) + ' · ' + (tg ? (d ? fmt(Math.abs(d), 1) + ' °C ' + (d > 0 ? 'above' : 'below') + ' target ' : 'within target ') + tempRange(tg)
      : TT && !ttLoad.done && TT.DAMS[code] ? 'target loading' : 'no target' + (TT && TT.DAMS[code] ? ' today' : ''));
    var line2 = [st && st.sevenDadm != null ? '7-day avg max ' + dF(st.sevenDadm) : '', st && st.dailyMean != null ? 'daily mean ' + dF(st.dailyMean) : ''].filter(Boolean).join(' · ');
    // Agency-band dams: the 2025 TMDL comparison and the reach criterion as extra lines (not judged here).
    var TS = H.tempSurrogate, sur = TS && TT && TT.SURROGATE && TT.SURROGATE[code] && tsSites() ? TS.latest(code, tsSites(), now) : null;
    if (sur && sur.season) line2 += (line2 ? '\n' : '') + TS.surText(sur);
    var cr = TS && TT && TT.criterion && ttCrit ? TS.critText(TT.criterion(code, now, ttCrit), ttCrit) : '';
    if (cr) line2 += (line2 ? '\n' : '') + cr;
    return '<span class="ws-v mono' + (cls ? ' ' + cls.trim() : '') + '"' + (w ? ' style="--tt:' + w.toFixed(2) + '"' : '') + ' title="' + esc(line1 + (line2 ? '\n' + line2 : '')) + '">' + fmt(H.cToF(l.v), 1) + '</span>';
  }

  // TMDL-only dams (2025 Oregon TMDL): the release 7DADM vs the inflow 7DADM + the dam's allowance, within its season.
  // Shaded by the excess (°C, same tint rule); plain out of season or without 7 days of data. Reading: the release gauge.
  function tmdlCell(code, s0) {
    var none = '<span class="na">—</span>', TT = H.tempTargets, TS = H.tempSurrogate, sg = TT.SURROGATE[code], sn = state.snap;
    var s = (sn && sn.tempSites && sn.tempSites[sg.release] && sn.tempSites[sg.release].tempC) || s0, l = latestTemp(s);
    if (!l) return cell(none, '', 'No water temperature reported (USGS ' + sg.release + ')');
    var now = Date.now(), sites = tsSites(), r = sites ? TS.latest(code, sites, now) : null, d = r && r.season ? Math.max(0, r.excess) : null;
    var w = tempTint(d), cls = (isStale(l.t) ? 'is-stale ' : '') + (d > 0 ? 'tp-warm' : '');
    var line1 = 'Now ' + fmt(H.cToF(l.v), 1) + ' °F · ' + (!r ? 'TMDL: fewer than 7 days of data' : r.season === false ? 'outside the TMDL season' : TS.surText(r));
    var cr = TT.criterion && ttCrit ? TS.critText(TT.criterion(code, now, ttCrit), ttCrit) : '';
    return '<span class="ws-v mono' + (cls ? ' ' + cls.trim() : '') + '"' + (w ? ' style="--tt:' + w.toFixed(2) + '"' : '') + ' title="' + esc(line1 + (cr ? '\n' + cr : '')) + '">' + fmt(H.cToF(l.v), 1) + '</span>';
  }

  function netLimit() { return H.events && H.events.netLimit ? H.events.netLimit() : 500; }
  // A USACE inflow / outflow reading more than 3 h old (its computation or feed stalled): the cell is greyed with its
  // age ("9h") and the tooltip says when it was last posted; Net is left blank. { h, text } or null.
  var FLOW_OLD_H = 3;
  function flowOld(l, what) {
    if (!l || l.t == null) return null;
    var h = (Date.now() - l.t) / HOUR;
    return h > FLOW_OLD_H ? { h: h, text: 'USACE ' + what + ' last posted ' + fmtHM(l.t) + ' (' + fmt(Math.floor(h), 0) + ' h ago)' } : null;
  }
  function fmtHM(t) { return fmtClock.format(t).replace(/^24/, '00').slice(0, 5); }
  // the cell's own markup, greyed, with the age badge and the "last posted" tooltip
  function flowOldCell(html, o) {
    if (!o) return html;
    return html.replace(/^<span class="ws-v mono([^"]*)"(?: title="[^"]*")?>/, function (m, c) { return '<span class="ws-v mono' + c.replace(/ ?is-stale/, '') + ' flow-old" title="' + esc(o.text) + '">'; })
      .replace(/<\/span>$/, '<span class="age-b">' + Math.floor(o.h) + 'h</span></span>');
  }
  // Net = inflow − outflow (+ filling, − drafting) on a chip graded by size: blue filling, red drafting, plain near zero.
  // Size is relative to the dam's typical inflow (geometric mean of its p1–p99, data/geo/flowrange.json), on a log
  // scale, so a small dam's big swing reads as strongly as a large dam's. Old readings stay plain.
  var NET_FR = { r: null, busy: false };
  function netScale(code) {
    if (!NET_FR.r && !NET_FR.busy && H.http) { NET_FR.busy = true; H.http.fetchJson(H.basinDir() + 'geo/flowrange.json', {}, 15000, 1).then(function (j) { NET_FR.r = (j && j.ranges) || {}; renderList(); }, function () { NET_FR.r = {}; }); }
    var r = NET_FR.r && NET_FR.r['in:' + code];
    return r && r[0] > 0 && r[1] > r[0] ? Math.sqrt(r[0] * r[1]) : 1000;
  }
  // 0 = plain, 1..5 = faint .. strong
  function netLevel(n, S) {
    var a = Math.abs(n);
    if (a < Math.max(25, 0.03 * S)) return 0;
    var f = Math.log(1 + a / (0.05 * S)) / Math.log(41);      // full strength at twice the typical inflow
    return f < 0.35 ? 1 : f < 0.5 ? 2 : f < 0.65 ? 3 : f < 0.8 ? 4 : 5;
  }
  function netCell(inn, out, note, code, old) {
    if (!inn || !out) return cell('<span class="na">—</span>');
    if (old) return cell('—', 'flow-old', 'No net: ' + old.text);
    var n = inn.v - out.v, old = isStale(inn.t) || isStale(out.t), lim = netLimit(), S = netScale(code), lv = old ? 0 : netLevel(n, S);
    var cls = old ? 'is-stale' : '';
    return cell(lv ? '<span class="net-chip ' + (n > 0 ? 'nf' : 'nd') + lv + '">' + signed(n, 0) + '</span>' : signed(n, 0), cls,
      'Inflow ' + fmt(inn.v, 0) + (note ? ', ' + note + ',' : '') + ' − outflow ' + fmt(out.v, 0) + ' = ' + signed(n, 0) + ' cfs (' + signed(n * 1.9835, 0) + ' ac-ft/day)' + (old ? ' · uses a reading from ' + stamp(Math.min(inn.t, out.t)) : '') + ' · ' + fmt(Math.abs(n) / S * 100, 0) + ' % of its typical inflow (' + fmt(S, 0) + ' cfs)' + ' · alert threshold ±' + fmt(lim) + ' cfs');
  }

  // Pool rate of change, ft/hr (fitted over the last 6 h; js/data.js poolRate).
  function rateText(pr) { return (pr.v > 0.005 ? '+' : pr.v < -0.005 ? '−' : '±') + fmt(Math.abs(pr.v), 2); }
  function rateTip(pr) {
    return 'Pool ' + (pr.v > 0.005 ? 'rising' : pr.v < -0.005 ? 'falling' : 'steady') + ' ' + fmt(Math.abs(pr.v), 3) + ' ft/hr (' + rateText({ v: pr.v * 24 }) + ' ft/day) · slope of ' + pr.n + ' readings over the last ' + fmt(pr.hours, 1) + ' h, to ' + stamp(pr.t);
  }
  function rateCell(s) {
    var pr = H.poolRate(s);
    if (!pr) return cell('<span class="na">—</span>', '', 'Not enough recent pool readings for a rate');
    return cell(rateText(pr), (pr.v > 0.005 ? 'rate-up' : pr.v < -0.005 ? 'rate-dn' : '') + (isStale(pr.t) ? ' is-stale' : ''), rateTip(pr));
  }

  function belowCell(p) {
    var b = belowLevel(p);
    if (!b) return cell('<span class="na">—</span>', '', p.gage || p.tail ? 'No reading yet' : 'No public gage height or tailwater below ' + p.name);
    return cell(fmt(b.v, b.dec) + (b.kind === 'tail' ? '<span class="unit">TW</span>' : ''), '', b.label + ': ' + fmt(b.v, b.dec) + ' ft at ' + stamp(b.t) + ' · ' + b.src);
  }

  function bindCards() {
    ['#res-list', '#riv-list'].forEach(function (sel) {
      var el = $(sel);
      el.addEventListener('click', function (ev) {
        var r = ev.target.closest('.ws-row');
        if (r) select(r.getAttribute('data-id'), true, true);
      });
      el.addEventListener('keydown', function (ev) {
        var r = ev.target.closest('.ws-row');
        if (!r) return;
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(r.getAttribute('data-id'), true, true); }
        else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          ev.preventDefault();
          var n = ev.key === 'ArrowDown' ? r.nextElementSibling : r.previousElementSibling;
          if (n) n.focus();
        }
      });
    });
    var tabs = $('#ws-tabs');
    if (tabs) {
      tabs.addEventListener('click', function (ev) { var t = ev.target.closest('.ws-tab'); if (t) select(t.getAttribute('data-id'), true); });
      tabs.addEventListener('keydown', function (ev) {
        var t = ev.target.closest('.ws-tab');
        if (!t || (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End')) return;
        ev.preventDefault();
        var all = Array.prototype.slice.call(tabs.querySelectorAll('.ws-tab')), i = all.indexOf(t);
        var n = ev.key === 'Home' ? all[0] : ev.key === 'End' ? all[all.length - 1] : all[(i + (ev.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
        select(n.getAttribute('data-id'), true);
        var f = tabs.querySelector('.ws-tab[data-id="' + n.getAttribute('data-id') + '"]'); if (f) f.focus();
      });
    }
    var more = $('#ws-more');
    try { more.open = localStorage.getItem('wvhd:more') === '1'; } catch (e) { /* default closed */ }
    more.addEventListener('toggle', function () { try { localStorage.setItem('wvhd:more', more.open ? '1' : '0'); } catch (e) { /* ignore */ } });
  }

  // ---- Basin precipitation (js/weather.js) ---------------------------------------

  var fWx = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric' });
  function wxT(t) { return fWx.format(new Date(t)); }
  function inch(v) { return v == null ? '—' : v < 0.005 ? '0' : fmt(v, 2); }

  // Rain impact scale and past-vs-next jump: shared with the Weather page (js/weather.js).
  function rainAmt(v) { return H.weather.rainAmt(v); }
  function rainJump(past, next) { return H.weather.rainJump(past, next); }
  function rainArrow(past, next) {
    var j = rainJump(past, next);
    return '<span class="ws-arr' + (j ? ' rj-' + j : '') + '"' + (j ? ' title="' + (j === 'dn' ? 'drying: next 24 h well below the past 24 h' : 'much wetter ahead: next 24 h ' + signed(next - past, 2) + ' in vs the past 24 h') + '"' : '') + '>' + (j === 'up' || j === 'up2' ? '▲' : j === 'dn' ? '▼' : '→') + '</span>';
  }

  function wxSummary(p) {
    var W = H.weather, s = state.wx && state.wx.basins[p.code], b = W && W.BASINS[p.code];
    return s && b ? W.summarize(s, Date.now(), b.area) : null;
  }

  // Small line icons for the current condition (stroke = currentColor; coloured by CSS).
  var WX_ICON = (function () {
    var sun = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
    var moon = '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>';
    var cloud = '<path d="M7 17h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 10.2 3.5 3.5 0 0 0 7 17z"/>';
    var cloudHi = '<path d="M7 14h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.1 7.2 3.5 3.5 0 0 0 7 14z"/>';
    return {
      clear: { d: sun, night: moon },
      partly: { d: '<path d="M8 3v1.5M3.5 8H2M4.2 4.2l1 1M12.8 4.2l-1 1"/><path d="M5.6 10.3A3.5 3.5 0 1 1 11.6 6.6"/>' + '<path d="M9 19h9a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 9 11.2 3 3 0 0 0 9 19z"/>',
        night: '<path d="M11 6.5A4.5 4.5 0 0 1 5 2.6a4.5 4.5 0 1 0 6 3.9z"/><path d="M9 19h9a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 9 11.2 3 3 0 0 0 9 19z"/>' },
      cloudy: { d: cloud },
      fog: { d: cloudHi + '<path d="M4 18h16M6 21h12"/>' },
      drizzle: { d: cloudHi + '<path d="M9 18v1M13 18v1M17 18v1M11 21v1M15 21v1"/>' },
      rain: { d: cloudHi + '<path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3"/>' },
      freezing: { d: cloudHi + '<path d="M8 17l-1 3M16 17l-1 3"/><path d="M12 17.5v4M10.3 18.5l3.4 2M13.7 18.5l-3.4 2"/>' },
      snow: { d: cloudHi + '<path d="M8 17.5v3M6.7 18.2l2.6 1.6M9.3 18.2l-2.6 1.6M16 17.5v3M14.7 18.2l2.6 1.6M17.3 18.2l-2.6 1.6M12 20v2"/>' },
      thunder: { d: cloudHi + '<path d="M12.5 14l-2.5 4h3l-2 4"/>' }
    };
  })();
  function wxIcon(c) {
    if (!c || !WX_ICON[c.key]) return '';
    var ic = WX_ICON[c.key], d = c.night && ic.night ? ic.night : ic.d;
    return '<svg class="wx-ic wx-ic-' + c.key + (c.night ? ' night' : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>';
  }

  // One-line state with an icon for the current condition: what it is doing now, since when, and the forecast.
  function wxState(w) {
    var ev = w.event, c = H.weather.condition ? H.weather.condition(w) : null;
    var fc = function (t) { return '<span class="wx-fc">' + t + '</span>'; };
    if (ev && !ev.end) {
      var since = ev.openStart ? ' for 3 days+' : ' since ' + wxT(ev.start), ends = fc(w.ends ? 'forecast to ease ~' + wxT(w.ends) : 'still going at the end of the forecast');
      var wetNow = c ? c.wet : w.raining;
      if (wetNow) {
        var WORD = { rain: 'Raining', drizzle: 'Drizzle', snow: 'Snowing', freezing: 'Freezing rain', thunder: 'Thunderstorms' };
        return '<span class="wx-now">' + wxIcon(c || { key: 'rain' }) + '<b class="wx-wet">' + (WORD[c && c.key] || 'Raining') + since + '</b>' + ends + '</span>';
      }
      // A break between showers: show what it is doing now, and that the event is still on.
      return '<span class="wx-now">' + wxIcon(c) + '<span class="wx-cond">' + esc(c ? c.label : '') + '</span><b class="wx-wet">Rain on and off' + since + '</b>' + ends + '</span>';
    }
    return '<span class="wx-now">' + wxIcon(c) + (c ? '<span class="wx-cond">' + esc(c.label) + '</span>' : '') + '<b class="wx-dry">' + (ev ? 'Dry since ' + wxT(ev.end) : 'Dry for 3 days+') + '</b>' +
      fc(w.nextStart ? 'next rain ~' + wxT(w.nextStart) : 'no rain in the 3-day forecast') + '</span>';
  }

  // Wind line: arrow (pointing where the wind blows to), direction, speed, gusts and the forecast peak.
  var WIND_LABEL = { calm: '', breezy: 'breezy', advisory: 'advisory-level', warning: 'warning-level' };
  function windArrow(dir) {
    if (dir == null) return '';
    return '<svg class="wind-arrow" viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(' + Math.round(dir) + ' 12 12)"><path d="M12 3v16M7 14l5 6 5-6"/></g></svg>';
  }
  function windText(w, full) {
    var x = w && w.wind;
    if (!x) return '';
    var gust = function (o) { return '<b class="mono">' + fmt(o.gust, 0) + ' mph</b>'; };
    var h = '<span class="wx-now wind-now wind-' + x.level + '">' +
      '<svg class="wx-ic wx-ic-wind" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h8"/></svg>' +
      '<span class="wx-cond">Wind</span>' + windArrow(x.dir) +
      '<b class="wind-v">' + esc(x.from) + ' ' + fmt(x.speed, 0) + ' mph' + (x.gust != null ? ', gusts ' + fmt(x.gust, 0) : '') + '</b>' +
      (WIND_LABEL[x.level] ? '<span class="wind-tag wind-' + x.level + '">' + WIND_LABEL[x.level] + '</span>' : '');
    if (x.next24) h += '<span class="wx-fc">next 24 h: gusts to ' + gust(x.next24) + ' ~' + wxT(x.next24.t) + (WIND_LABEL[x.next24.level] && x.next24.level !== x.level ? ' <span class="wind-tag wind-' + x.next24.level + '">' + WIND_LABEL[x.next24.level] + '</span>' : '') + '</span>';
    if (full && x.past24) h += '<span class="wx-fc">past 24 h peak ' + gust(x.past24) + ' ' + wxT(x.past24.t) + '</span>';
    if (full && x.next72) h += '<span class="wx-fc">3-day peak ' + gust(x.next72) + ' ~' + wxT(x.next72.t) + '</span>';
    return h + '</span>';
  }

  function wxLine(p) {
    if (!H.weather || !H.weather.BASINS[p.code]) return '';
    if (!state.wx) return '<p class="wx-line"><span class="wx-h">BASIN RAIN</span> <span class="na loading">loading…</span></p>';
    var w = wxSummary(p);
    if (!w) return '<p class="wx-line"><span class="wx-h">BASIN RAIN</span> <span class="na">unavailable' + (state.wx.error ? ' (' + esc(state.wx.error) + ')' : '') + '</span></p>';
    return '<p class="wx-line"><span class="wx-h">BASIN RAIN <span class="hint">model</span></span> past 24 h <b class="mono">' + inch(w.past24) + ' in</b> · next 24 h <b class="mono">' + inch(w.next24) + ' in</b><br>' + wxState(w) + '</p>';
  }



  // Weather at each river gauge (coordinates come with the USGS data, so this runs once they are known).
  function loadGaugeWeather() {
    if (!H.weather || !H.weather.loadPoints) return;
    var pts = H.stations.filter(function (s) { return s.lat != null; }).map(function (s) { return { id: s.id, lat: s.lat, lon: s.lon }; });
    if (!pts.length) return;
    H.weather.loadPoints(pts).then(function (r) { if (r && !r.error) { state.wxSt = r; renderList(); } });
  }

  function renderWx() {
    renderList();
    if (state.selectedId && byId[state.selectedId] && byId[state.selectedId].kind === 'reservoir') renderDetails();
  }

  // ---- Area status cards: wildfire, NWS alerts, power (js/hazards.js) ---------------

  var HZ_ICON = {
    fire: '<path d="M12 22c4 0 7-2.7 7-6.6 0-3.2-2-5.4-3.5-7-.3 1.8-1.2 3-2.4 3.6.4-3.4-1.2-6.6-4.1-9 .2 3.4-1.5 5.4-3 7.2C4.6 11.9 5 13.6 5 15.4 5 19.3 8 22 12 22z"/>',
    bell: '<path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4l2-2zM10 20a2 2 0 0 0 4 0"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
    boltOff: '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/><path d="M3 3l18 18"/>'
  };
  function hzIcon(k) { return '<svg class="sc-ic" viewBox="0 0 24 24" aria-hidden="true">' + HZ_ICON[k] + '</svg>'; }
  var fHz = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function hzT(t) { return t == null ? '—' : fHz.format(new Date(t)); }

  function card(key, level, icon, title, status, body) {
    return '<details class="sc sc-' + level + '" data-card="' + key + '"><summary>' + hzIcon(icon) +
      '<span class="sc-t">' + title + '</span><span class="sc-s">' + status + '</span><span class="sc-chev" aria-hidden="true"></span></summary>' +
      '<div class="sc-body">' + body + '</div></details>';
  }

  function fireRow(f) {
    return '<tr><th>' + esc(f.name) + (f.type === 'prescribed' ? ' <span class="sc-tag">prescribed</span>' : '') + '</th>' +
      '<td class="mono">' + (f.acres != null ? fmt(f.acres, 0) + ' ac' : '—') + '</td>' +
      '<td class="mono">' + (f.contained != null ? fmt(f.contained, 0) + '%' : '—') + '</td>' +
      '<td>' + fmt(f.near.mi, 0) + ' mi ' + esc(f.near.dir) + ' of ' + esc(f.near.name) + '</td>' +
      '<td>' + esc(f.cause || '—') + '</td><td class="mono">' + hzT(f.discovered) + '</td></tr>';
  }

  // Power card: live utility outages (EWEB, Lane Electric, EPUD, Blachly-Lane) + BPA transmission (js/outages.js).
  var fPw = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function pwT(t) { return t == null ? '—' : fPw.format(new Date(t)); }
  function powerCard() {
    var O = H.outages, pw = state.pw;
    if (!O) return '';
    if (!pw) return card('power', 'pending', 'bolt', 'Power', '<span class="na loading">checking…</span>', '');
    var ok = pw.utilities.filter(function (u) { return !u.error; }), bad = pw.utilities.filter(function (u) { return u.error; });
    var bpa = pw.bpa ? pw.bpa.items.filter(function (b) { return b.stillOut || (Date.now() - Date.parse(b.out)) < 48 * 3600e3; }) : [];
    var st = O.status(ok, bpa), w = st.worst;
    var where = function (x) { return x.area || (x.comment && x.comment.length < 40 ? x.comment : '') || ''; };
    var line = !ok.length ? '<span class="na">outage data unavailable</span>'
      : st.level === 'ok' ? 'No outages detected' + (st.out ? ' <span class="hint">· ' + fmt(st.out) + ' customer' + (st.out > 1 ? 's' : '') + ' in small outages</span>' : '')
        : '<b>' + fmt(st.out) + ' customers out</b>' + (w ? ' · largest ' + esc(w.utility) + ' ' + fmt(w.n) + (where(w) ? ' ' + esc(where(w)) : '') + (w.cause ? ' · ' + esc(w.cause) : '') : '');
    if (st.bpaTrip) line += ' · <b class="sc-alert-txt">BPA line tripped</b>';
    var body = '<div class="table-scroll"><table class="ws-table sc-table"><thead><tr><th>Utility</th><th>Customers out</th><th>Outages</th><th>Areas affected</th><th>Updated</th></tr></thead><tbody>' +
      pw.utilities.map(function (u) {
        return '<tr><th><a href="' + esc(u.map) + '" target="_blank" rel="noopener">' + esc(u.name) + ' ↗</a></th>' + (u.error ? '<td colspan="4" class="na">unavailable (' + esc(u.error) + ')</td>'
          : '<td class="mono">' + fmt(u.out) + (u.served ? ' <span class="hint">of ' + fmt(u.served) + '</span>' : '') + '</td><td class="mono">' + u.incidents.length + '</td>' +
            '<td>' + (u.regions.length ? u.regions.map(function (r) { return esc(r.name) + ' (' + r.out + ')'; }).join(', ') : u.incidents.filter(function (x) { return x.area; }).map(function (x) { return esc(x.area); }).join(', ') || '—') + '</td>' +
            '<td class="mono">' + pwT(u.updated) + '</td>') + '</tr>';
      }).join('') + '</tbody></table></div>';
    var big = st.incidents.filter(function (x) { return x.n >= 2 || x.cause || x.comment; }).slice(0, 12);
    if (big.length) body += '<h4 class="ws-h4">Outages</h4><div class="table-scroll"><table class="ws-table sc-table"><thead><tr><th>Utility</th><th>Customers</th><th>Area</th><th>Since</th><th>Cause / notes</th><th>Est. restore</th></tr></thead><tbody>' +
      big.map(function (x) {
        return '<tr><th>' + esc(x.utility) + (x.planned ? ' <span class="sc-tag">planned</span>' : '') + '</th><td class="mono">' + fmt(x.n) + '</td><td>' + esc(x.area || '—') + '</td>' +
          '<td class="mono">' + (x.start ? pwT(x.start) : esc(x.startText || '—')) + '</td><td>' + esc([x.cause, x.comment, x.status].filter(Boolean).join(' · ') || '—') + '</td>' +
          '<td class="mono">' + (x.etr ? pwT(x.etr) : esc(x.etrText || '—')) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    body += '<h4 class="ws-h4">BPA transmission near the projects (Eugene district and Willamette lines)</h4>' + (!pw.bpa ? '<p class="sc-none">BPA report not copied yet (' + esc(pw.bpaError || '') + ').</p>'
      : !bpa.length ? '<p class="sc-none">No local BPA line, feeder or transformer outages in the last 48 h or still out. Report copied ' + pwT(Date.parse(pw.bpa.fetchedAt)) + '.</p>'
        : '<div class="table-scroll"><table class="ws-table sc-table"><thead><tr><th>Line / equipment</th><th>kV</th><th>Type</th><th>Cause</th><th>Out</th><th>Back</th></tr></thead><tbody>' + bpa.map(function (b) {
          return '<tr><th>' + esc(b.name) + '</th><td class="mono">' + (b.kv || '—') + '</td><td>' + esc(/auto/i.test(b.type) ? 'Unplanned (auto)' : /plan/i.test(b.type) ? 'Planned' : b.type) + '</td><td>' + esc(b.cause || '—') + '</td>' +
            '<td class="mono">' + pwT(Date.parse(b.out)) + '</td><td class="mono">' + (b.stillOut ? '<b>still out</b>' : pwT(Date.parse(b.in))) + '</td></tr>';
        }).join('') + '</tbody></table></div><p class="hint">BPA Daily Interruptions Report, copied ' + pwT(Date.parse(pw.bpa.fetchedAt)) + ' (BPA updates it daily).</p>');
    body += '<p class="hint">Live from each utility’s public outage map, checked ' + pwT(pw.fetchedAt) + ' (every 2–5 min). Card turns amber when one outage affects ≥ ' + O.LEVEL.incidentWatch + ' customers or ≥ ' + O.LEVEL.totalWatch +
      ' are out, red at ≥ ' + O.LEVEL.incidentAlert + ' in one outage, ≥ ' + O.LEVEL.totalAlert + ' total, or an unplanned BPA line trip still out. ' +
      'Not covered: ' + O.UNAVAILABLE.map(function (u) { return '<a href="' + esc(u.map) + '" target="_blank" rel="noopener">' + esc(u.name) + ' ↗</a> (' + esc(u.why) + ')'; }).join(', ') +
      (bad.length ? '. Unavailable right now: ' + esc(bad.map(function (u) { return u.name; }).join(', ')) : '') + '.</p>';
    return card('power', ok.length ? st.level : 'unknown', st.level === 'ok' ? 'bolt' : 'boltOff', 'Power', line, body);
  }

  function renderHazards() {
    var box = $('#status-cards');
    if (!box || !H.hazards) return;
    var hz = state.hz, h = '';
    // Wildfire
    if (!hz) h += card('fire', 'pending', 'fire', 'Wildfire', '<span class="na loading">checking…</span>', '');
    else {
      var fs = H.hazards.fireStatus(hz.fires, hz.alerts), wf = fs.fires;
      var status = hz.firesError ? '<span class="na">fire data unavailable</span>'
        : !wf.length ? 'No active wildfires within ' + H.hazards.NEAR_MI + ' mi' + (fs.rx.length ? ' · ' + fs.rx.length + ' prescribed burn' + (fs.rx.length > 1 ? 's' : '') : '')
          : '<b>' + wf.length + ' active wildfire' + (wf.length > 1 ? 's' : '') + '</b> · nearest ' + esc(wf[0].name) + ', ' + fmt(wf[0].near.mi, 0) + ' mi ' + esc(wf[0].near.dir) + ' of ' + esc(wf[0].near.name);
      if (fs.fireAlerts.length) status += ' · <b class="sc-alert-txt">' + esc(fs.fireAlerts.map(function (a) { return a.event; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', ')) + '</b>';
      var level = hz.firesError ? 'unknown' : fs.level, body = '';
      if (fs.fireAlerts.length) body += '<ul class="sc-alerts">' + fs.fireAlerts.map(function (a) { return '<li><b>' + esc(a.event) + '</b> until ' + hzT(a.ends) + '<br><span class="hint">' + esc(a.area) + '</span></li>'; }).join('') + '</ul>';
      var all = wf.concat(fs.rx);
      body += all.length ? '<div class="table-scroll"><table class="ws-table sc-table"><thead><tr><th>Fire</th><th>Size</th><th>Contained</th><th>Where</th><th>Cause</th><th>Discovered</th></tr></thead><tbody>' + all.map(fireRow).join('') + '</tbody></table></div>'
        : '<p class="sc-none">No active fire incidents reported within ' + H.hazards.NEAR_MI + ' miles of any project.</p>';
      if (all.length) body += '<p class="hint sc-map-note">Fires are marked on the Basin map below (hover for details).</p>';
      body += '<p class="hint">NIFC WFIGS current incidents' + (hz.firesStale ? ' (last good update; latest request failed)' : '') + ' and NWS alerts, checked ' + hzT(hz.fetchedAt) + '. Incidents can lag the first reports by hours. ' +
        '<a href="https://app.watchduty.org/" target="_blank" rel="noopener">Watch Duty map ↗</a> · <a href="https://inciweb.wildfire.gov/state/oregon" target="_blank" rel="noopener">InciWeb Oregon ↗</a> · ' +
        '<a href="' + esc(H.hazards.fireUrl()) + '" target="_blank" rel="noopener">raw WFIGS data ↗</a></p>';
      h += card('fire', level, 'fire', 'Wildfire', status, body);
    }
    // NWS alerts (non-fire; fire alerts are on the wildfire card)
    // NWS alerts and power outages are filtered to the Willamette's counties and utilities (js/hazards.js, js/outages.js)
    if (!H.basinHas('nwsAlerts')) { /* not set up for this basin */ } else if (!hz) h += card('alerts', 'pending', 'bell', 'NWS alerts', '<span class="na loading">checking…</span>', '');
    else {
      var al = (hz.alerts || []).filter(function (a) { return !a.fire; });
      var ev = al.map(function (a) { return a.event; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
      var lvl = hz.alertsError ? 'unknown' : !al.length ? 'ok' : al.some(function (a) { return /warning/i.test(a.event); }) ? 'alert' : 'watch';
      h += card('alerts', lvl, 'bell', 'NWS alerts', hz.alertsError ? '<span class="na">alerts unavailable</span>' : al.length ? '<b>' + esc(ev.join(', ')) + '</b>' : 'No active warnings or advisories for the basin',
        (al.length ? '<ul class="sc-alerts">' + al.map(function (a) {
          return '<li><b>' + esc(a.event) + '</b> · ' + esc(a.severity || '') + ' · until ' + hzT(a.ends) + '<br>' + esc(a.headline) + '<br><span class="hint">' + esc(a.area) + '</span></li>';
        }).join('') + '</ul>' : '<p class="sc-none">No active NWS alerts name Lane, Linn or the Willamette/Cascade zones.</p>') +
        '<p class="hint">National Weather Service active alerts for Oregon, filtered to the basin’s counties and zones, checked ' + hzT(hz.fetchedAt) + '. <a href="https://www.weather.gov/pqr/" target="_blank" rel="noopener">NWS Portland ↗</a></p>');
    }
    if (H.basinHas('outages')) h += powerCard();
    setHTML(box, h);
    var open = box.querySelector('.sc[open]');
    if (open) placeCard(open);
    renderMapHazards();
  }

  // An open card's body floats over the page below (CSS .sc-body), right under its card and as wide
  // as the row of cards; nothing below moves. One open at a time; outside click or Escape closes it.
  function placeCard(d) {
    var box = $('#status-cards');
    if (box && d) box.style.setProperty('--sc-top', Math.round(d.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 6) + 'px');
  }
  function openCard(key) {
    var box = $('#status-cards'), d = box && box.querySelector('.sc[data-card="' + key + '"]');
    if (!d) return;
    box.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
    d.open = true;
  }
  function initStatusCards() {
    var box = $('#status-cards');
    if (!box) return;
    box.addEventListener('toggle', function (ev) {
      var d = ev.target;
      if (!d.classList || !d.classList.contains('sc') || !d.open) return;
      box.querySelectorAll('.sc[open]').forEach(function (o) { if (o !== d) o.open = false; });
      placeCard(d);
      // A card low on the screen (phones): bring its overlay into view.
      var body = d.querySelector('.sc-body');
      if (body && body.getBoundingClientRect().bottom > window.innerHeight) {
        window.scrollBy({ top: Math.min(body.getBoundingClientRect().bottom - window.innerHeight + 12, d.getBoundingClientRect().top - 72), behavior: REDUCED ? 'auto' : 'smooth' });
      }
    }, true);
    document.addEventListener('click', function (ev) {
      var o = box.querySelector('.sc[open]');
      if (o && !o.contains(ev.target)) o.open = false;
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      var o = box.querySelector('.sc[open]');
      if (!o) return;
      o.open = false;
      var sm = o.querySelector('summary');
      if (sm) sm.focus();
    });
    window.addEventListener('resize', function () { var o = box.querySelector('.sc[open]'); if (o) placeCard(o); });
  }

  // ---- Live event feed (js/events.js detect, js/notify.js toasts + bell panel) ---------------

  var evPrev = null;
  // Called after each data source lands: compares with the previous snapshot. The first snapshot
  // (and the first load of each source) only seeds; events.js skips sources missing in either.
  function trackEvents() {
    if (!H.events || !H.notify) return;
    var next = { at: Date.now(), wx: state.wx, hz: state.hz, pw: state.pw, nwps: state.nwps, snap: state.snap };
    var ev = evPrev ? H.events.detect(evPrev, next, next.at) : [];
    evPrev = next;
    if (ev.length) H.notify.push(ev);
  }
  // Toast / feed click: select the project or gauge, or open the matching status card.
  function openEvent(e) {
    var away = H.router && H.router.current() !== 'overview';
    if (away) H.router.go('overview');
    setTimeout(function () {
      if (e.entityId && byId[e.entityId]) {
        select(e.entityId, true);
        var ws = $('#workspace');
        if (ws) ws.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
      } else if (e.kind === 'power') openCard('power');
      else if (e.kind === 'fire' || e.fire) openCard('fire');
      else if (e.kind === 'alert') openCard('alerts');
    }, away ? 80 : 0);
  }

  // ---- Snowpack (NRCS SNOTEL) --------------------------------------------------

  var fSnowDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

  function snowSpark(o) {
    if (!o || o.swe.v.length < 2) return '';
    var v = o.swe.v.slice(-7), w = 120, h = 28, hi = Math.max(1, Math.max.apply(null, v));
    var d = v.map(function (x, i) { return (i ? 'L' : 'M') + ((i / (v.length - 1)) * w).toFixed(1) + ' ' + (h - 2 - (x / hi) * (h - 4)).toFixed(1); }).join('');
    return '<svg class="snow-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="' + w + '" y1="' + (h - 2) + '" y2="' + (h - 2) + '" class="snow-base"/><path d="' + d + '"/></svg>';
  }

  // Snowpack, grouped by the basin each station drains to, with the reservoirs it feeds. The 7-day change
  // in snow water equivalent is the actionable part: a falling SWE is melt water on its way to those pools.
  function sweDelta(o, days) {
    if (!o || o.swe.v.length < 2) return null;
    var v = o.swe.v, d = o.swe.dates, last = d[d.length - 1], cut = new Date(Date.parse(last + 'T00:00:00Z') - days * 864e5).toISOString().slice(0, 10), k = 0;
    for (var i = 0; i < d.length; i++) if (d[i] <= cut) k = i;
    return v[v.length - 1] - v[k];
  }
  function snowTrend(dl, swe) {
    if (dl == null) return { cls: '', txt: '—' };
    if (!swe && Math.abs(dl) < 0.05) return { cls: 'none', txt: 'no snow' };
    return dl <= -0.3 ? { cls: 'melt', txt: '▼ ' + fmt(-dl, 1) } : dl >= 0.3 ? { cls: 'build', txt: '▲ ' + fmt(dl, 1) } : { cls: 'steady', txt: (dl < 0 ? '−' : '+') + fmt(Math.abs(dl), 1) };
  }
  function renderSnow() {
    var box = $('#snow-grid');
    if ($('#snow')) $('#snow').hidden = !H.basinHas('snotel');
    if (!box || !H.snotel || !H.basinHas('snotel')) return;
    var sn = state.snow;
    if (!sn) { box.innerHTML = '<p class="na loading">Loading SNOTEL…</p>'; return; }
    if (sn.error && !Object.keys(sn.stations).length) { box.innerHTML = '<p class="warntext">SNOTEL data unavailable (' + esc(sn.error) + ').</p>'; return; }
    var B = H.weather ? H.weather.BASINS : {}, groups = [];
    H.snotel.STATIONS.forEach(function (st) {
      var g = groups.filter(function (x) { return x.basin === st.basin; })[0];
      if (!g) groups.push(g = { basin: st.basin, st: [] });
      g.st.push(st);
    });
    var per = runoffOutlook();
    setHTML(box, groups.map(function (g) {
      var feeds = H.projects.filter(function (p) { return B[p.code] && B[p.code].snotel === g.basin; });
      var fo = snowOutlook(feeds.map(function (p) { return p.code; }), per);
      var tot = 0, n = 0, dTot = 0, dn = 0;
      var rows = g.st.map(function (st) {
        var o = sn.stations[st.triplet], swe = o && o.swe.v.length ? o.swe.v[o.swe.v.length - 1] : null, dep = o && o.depth.v.length ? o.depth.v[o.depth.v.length - 1] : null;
        var dl = sweDelta(o, 7), tr = snowTrend(dl, swe);
        if (swe != null) { tot += swe; n++; } if (dl != null) { dTot += dl; dn++; }
        var tip = st.name + ' · ' + fmt(st.elevFt) + ' ft · ' + st.basin + (dep != null ? ' · depth ' + fmt(dep, 0) + ' in' : '') + (o && o.last ? ' · reported ' + fSnowDay.format(new Date(o.last + 'T12:00:00Z')) : '');
        return '<tr><th><a href="https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=' + st.triplet.split(':')[0] + '" target="_blank" rel="noopener" title="' + esc(tip) + '">' + esc(st.name) + '</a></th>' +
          '<td class="mono">' + (swe == null ? NA : fmt(swe, 1)) + '</td><td class="mono sn-d ' + tr.cls + '">' + tr.txt + '</td><td>' + (o ? snowSpark(o) : '') + '</td></tr>';
      }).join('');
      var mean = dn ? dTot / dn : null, any = n && tot > 0;
      // Basin status: one badge in the basin's header (the whole basin = the mean of its stations).
      var bs = !n ? null : !any ? { cls: 'none', lab: 'No snow', tip: 'No snow on the ground at these stations.' }
        : mean != null && mean <= -0.3 ? { cls: 'melt', lab: 'Melting', tip: 'Snowpack lost about ' + fmt(-mean, 1) + ' in of water per station this week: melt water adding to inflow at ' + feeds.map(function (p) { return p.code; }).join(', ') + '.' }
          : mean != null && mean >= 0.3 ? { cls: 'build', lab: 'Building', tip: 'Snowpack holds ' + fmt(mean, 1) + ' in more water per station than a week ago: stored, not yet inflow.' }
            : { cls: 'steady', lab: 'Steady', tip: 'Little melt or new snow this week (mean change ' + (mean == null ? '—' : fmt(mean, 1)) + ' in).' };
      var avg = mean == null || !any ? '' : '<span class="sn-avg">basin ' + (mean <= -0.05 ? '▼ ' + fmt(-mean, 1) : mean >= 0.05 ? '▲ ' + fmt(mean, 1) : '±0.0') + ' in / 7 d</span>';
      return '<div class="sn-basin sn-' + (bs ? bs.cls : 'x') + '"><div class="sn-head"><h3>' + esc(g.basin) + '</h3>' +
        (bs ? '<span class="sn-status ' + bs.cls + '" title="' + esc(bs.tip) + '">' + bs.lab + '</span>' : '') + '</div>' +
        '<div class="sn-sub">' + (feeds.length ? '<span class="sn-feeds">feeds ' + feeds.map(function (p) { return '<button type="button" class="sn-chip" data-sel="' + p.id + '" title="' + esc(p.name) + '">' + esc(p.code) + '</button>'; }).join('') + '</span>' : '') + avg + '</div>' +
        (fo && (any || fo.cls === 'snow') ? '<div class="sn-out ' + fo.cls + '" title="' + esc(fo.tip) + '">' + fo.html + '</div>' : '') +
        '<table class="snow-table"><thead><tr><th>Station</th><th>SWE in</th><th>7 d</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }).join(''));
  }

  // ---- Selection -----------------------------------------------------------

  // One selection drives the list, the map, the header, the chart and "More".
  // fromList: on narrow screens (chart below the list) bring the chart into view.
  function select(id, withChart, fromList) {
    if (!byId[id]) return;
    state.selectedId = id;
    if (geoOn()) geoDraw(); else rainCard();
    document.querySelectorAll('.node, .ws-row').forEach(function (n) {
      var on = n.getAttribute('data-id') === id;
      n.classList.toggle('selected', on);
      if (n.classList.contains('node')) n.setAttribute('aria-pressed', on ? 'true' : 'false');
      else n.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderDetails();
    setChart(id);
    if (fromList) {   // the project panel sits below the board: bring it up if it is out of view
      var t = $('#trends');
      if (t && t.getBoundingClientRect().top > window.innerHeight - 160) t.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
    }
  }

  // ---- Trend chart ---------------------------------------------------------

  function niceTicks(lo, hi, count) {
    var span = hi - lo || 1;
    var raw = span / count, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var norm = raw / mag;
    var step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
    var t = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) t.push(+v.toFixed(10));
    return { ticks: t, step: step };
  }

  var RANGE_H = { '24h': 24, '7d': 168, '30d': 30 * 24, '6m': 182 * 24, '1y': 365 * 24, year: 365 * 24, years: 365 * 24 };
  var RANGE_TAG = { '24h': 'LAST 24 H', '7d': 'LAST 7 D', '30d': 'LAST 30 D', '6m': 'LAST 6 MO', '1y': 'LAST 1 YR', year: 'CALENDAR YEAR', years: 'PAST YEARS' };
  function isLong(r) { return r === '30d' || r === '6m' || r === '1y' || r === 'year'; }
  // Reservoirs: the time axis continues this far past "now" (hours) as a hatched forecast zone, where the
  // strips show the model's rain forecast and the NWRFC inflow forecast (the pool itself has none).
  var FC_ZONE_H = { '24h': 72, '7d': 72, '30d': 168 };
  var fYearNum = new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric' });
  function curYear() { return +fYearNum.format(new Date()); }

  // ---- Chart layers (js/layers.js): level lines, 30-yr bands, target, strips ------------

  var L = H.layers;
  function chartItem(key) { return L ? L.CHART_TOGGLES.filter(function (x) { return x.key === key; })[0] : null; }
  function layerOn(key) { var it = chartItem(key); return !!(it && L.isOn(it)); }
  function stripItem(e, def) { return { key: 'strip:' + (e.kind === 'reservoir' ? 'res' : 'riv') + ':' + def.key, on: def.on }; }

  // CWMS location levels for a project (cached by js/cwms-levels.js); re-renders when they land.
  function levelsFor(e) {
    if (e.kind !== 'reservoir' || !H.levels) return null;
    var c = state.lv[e.code];
    if (c && !c.loading) return c.data;
    if (!c) {
      state.lv[e.code] = { loading: true };
      H.levels.fetchProjectLevels(e.code).then(function (lv) { state.lv[e.code] = { data: lv }; }, function () { state.lv[e.code] = { data: null }; })
        .then(function () { if (state.chartId === e.id) { renderChart(false); renderDetails(); } });
    }
    return null;
  }

  // Long-range history for the charted point (cached in js/history.js); re-renders when it lands.
  function histFor(e) {
    if (!isLong(state.range) || !H.history) return null;
    var key = e.id + ':' + state.range, hv = state.hist[key];
    // Fresh enough, or already refreshing in the background: draw what we have.
    if (hv && !hv.loading && (hv.refreshing || Date.now() - hv.at < 30 * 60 * 1000)) return hv;
    if (!hv || !hv.loading) {
      var prevH = hv && !hv.loading ? hv : null, first = !prevH;
      if (prevH) prevH.refreshing = true; else state.hist[key] = { loading: true };
      var d = e.kind === 'reservoir' ? projData(e) : null;
      // Calendar YEAR: reservoirs read the year's lake record (plus live readings); rivers use the 1-yr history.
      var pr = state.range !== 'year' ? H.history.load(e, state.range, poolOf(d))
        : e.kind === 'reservoir' ? H.history.loadYear(e, curYear()).then(function (r) { if (r.pool && poolOf(d)) r.pool = H.history.appendLive(r.pool, poolOf(d)); return r; })
          : H.history.load(e, '1y', null);
      pr.then(function (r) {
        // A failed background refresh keeps the history already on screen.
        if (prevH && (!r || r.error)) { prevH.refreshing = false; prevH.at = Date.now(); return; }
        r.at = Date.now();
        state.hist[key] = r;
        if (state.chartId === e.id && e.id + ':' + state.range === key) renderChart(first);
      });
    }
    return state.hist[key];
  }

  // Long-range history is cached; add the live readings that arrived since it loaded (hourly),
  // so 30 D … YEAR views keep moving with every poll.
  function withLive(h, live) {
    if (!h || !h.t || !h.t.length || !live || !H.history) return h;
    var r = H.history.appendLive(h, live);
    if (r.t.length === h.t.length) return h;
    r.liveFrom = h.liveFrom || r.liveFrom;
    return r;
  }

  // ---- Pool forecast (js/poolfc.js): where the pool goes if today's release is held, with the rain / snow forecast ----
  // Inputs gathered once per project and refreshed every 30 min (skill, elevation–storage rating, 10 days of rain plus the
  // forecast, NWRFC inflow); the projection is recomputed from the live pool, release and inflow when the chart draws.
  var pfIn = {}, pfMemo = {};
  function pfLoad(code) {
    var PF = H.poolFc, c = pfIn[code], now = Date.now();
    if (!PF || !H.ratings || !H.weather) return null;
    if (c && (c.busy || now - c.at < 30 * 60000)) return c.data;
    pfIn[code] = { busy: true, at: now, data: c ? c.data : null };
    var def = H.ratings.cwmsDefs('storage', code)[0];
    Promise.all([
      PF.load(),
      def ? H.ratings.load(def).then(function (en) { return en.data && en.data.kind === '1d' ? { xs: en.data.xs, ys: en.data.ys } : null; }, function () { return null; }) : null,
      H.weather.BASINS[code] ? H.weather.loadRange(code, now - 10 * DAY, now + 7 * DAY).then(function (r) { return r.s; }, function () { return null; }) : null,
      H.inflowFc ? H.inflowFc.load().then(null, function () { return null; }) : null
    ]).then(function (r) {
      var f = r[3] && r[3].projects && r[3].projects[code];
      pfIn[code] = { at: Date.now(), data: { at: Date.now(), skill: r[0], rating: r[1], rain: r[2], fc: f && f.t ? { t: f.t, v: f.v } : null, fcIssued: f ? f.issued : null } };
    }, function () { pfIn[code] = { at: Date.now(), data: null }; }).then(function () {
      if (state.geom && state.geom.M.e.code === code) renderChart(false);
      try { document.dispatchEvent(new CustomEvent('hydro:poolfc', { detail: { code: code } })); } catch (e) { /* old browsers */ }
    });
    return c ? c.data : null;
  }
  // Projection clipped to the forecast zone: { t, v, lo, hi, horizon, basis, parts } or null.
  function poolFcFor(p, d, until) {
    var inp = d && pfLoad(p.code), el = d && H.latest(poolOf(d));
    if (!inp || !inp.rating || !el) return null;
    var key = p.code + '|' + el.t + '|' + inp.at + '|' + Math.round(until / HOUR);
    if (pfMemo[key] !== undefined) return pfMemo[key];
    var SM = H.snowmelt, pb = SM && SM.PACK_BASIN[p.code], sts = pb && H.snotel ? H.snotel.STATIONS.filter(function (x) { return x.basin === pb; }) : [];
    var pack = SM && state.snow && state.snow.stations ? SM.pack(sts, state.snow.stations) : null, r = null;
    try {
      r = H.poolFc.project(p.code, Date.now(), { rating: inp.rating, pool: { t: el.t, v: el.v }, poolHist: poolOf(d), out: outOf(d), inflow: d.inflow, fc: inp.fc, fcIssued: inp.fcIssued, rain: inp.rain, pack: pack, skill: inp.skill });
    } catch (err) { r = null; }
    if (r && r.t.length > 1) {
      var k = 0; while (k < r.t.length && r.t[k] <= until) k++;
      r = Object.assign({}, r, { t: r.t.slice(0, k), v: r.v.slice(0, k), lo: r.lo.slice(0, k), hi: r.hi.slice(0, k) });
    } else r = null;
    pfMemo = {}; pfMemo[key] = r;
    return r;
  }
  // ---- Trend forecast (js/trendfc.js): the next 12–24 h of inflow from its recent slope and the rain already fallen, and
  // the pool that follows with the release held. Stops at each dam's tested horizon; none where the model is not validated.
  var TF = { p: undefined, memo: {} }, TF_TIP = 'rain + slope model, tested 2023–26';
  function tfParams() {
    if (TF.p === undefined && H.trendfc && H.http) {
      TF.p = null;
      H.http.fetchJson(H.basinDir() + 'trendfc/params.json?t=' + Math.floor(Date.now() / 600000), {}, 15000, 1).then(function (j) { TF.p = j; TF.memo = {}; renderChart(false); }, function () { TF.p = false; });
    }
    return TF.p || null;
  }
  // The model starts from its 3-h mean inflow, not the latest reading. Start the drawn line exactly at the latest plotted
  // reading (last { t, v }) and ease that offset out linearly to nothing at `ease` hours (default: the forecast's horizon;
  // on the 2025–26 hourly history this beat the model alone at 3 h at every dam and never lost at a longer lead). Band too.
  // -> a new forecast object (f.raw: the model's own).
  function tfAnchor(f, last, ease) {
    if (!f || !f.t || !f.t.length || !last || last.v == null || !isFinite(last.v)) return f;
    var E = (ease || f.horizon || 3) * HOUR, t0 = f.t[0], off = last.v - f.v[0], o = Object.assign({}, f, { t: f.t.slice(), v: [], lo: [], hi: [], raw: f.raw || f });
    if (last.t != null && last.t > t0 && (f.t.length < 2 || last.t < f.t[1])) o.t[0] = last.t;   // start where the reading is
    for (var k = 0; k < f.t.length; k++) {
      var w = Math.max(0, 1 - (f.t[k] - t0) / E), dv = off * w;
      o.v.push(Math.max(0, Math.round(f.v[k] + dv))); o.lo.push(Math.max(0, Math.round(f.lo[k] + dv))); o.hi.push(Math.max(0, Math.round(f.hi[k] + dv)));
    }
    o.v[0] = Math.round(last.v); o.lo[0] = o.hi[0] = o.v[0];
    return o;
  }
  // The release of the dam above (H.trendfc.UP: LOP <- HCR …): its outflow over the last 60 h, then the issued
  // schedule's hourly profile ahead (data/schedule/latest.json). Null when the module has no upstream input or no data.
  function tfUpstream(code) {
    var upc = H.trendfc && H.trendfc.UP && H.trendfc.UP[code], q = upc && H.projects.filter(function (x) { return x.code === upc; })[0];
    var o = q && outOf(projData(q)), now = Date.now(), t = [], v = [], i;
    if (!o || !o.t) return null;
    for (i = 0; i < o.t.length; i++) if (o.t[i] > now - 72 * HOUR && o.t[i] <= now && o.v[i] != null) { t.push(o.t[i]); v.push(o.v[i]); }
    if (!t.length) return null;
    var sc = SCHED.doc && SCHED.doc.schedule, x = schedProject(upc), last = t[t.length - 1];
    if (sc && x && x.profile) for (i = 0; i < x.profile.length; i++) { var ti = sc.t0 + i * HOUR; if (ti > last && x.profile[i] != null) { t.push(ti); v.push(x.profile[i]); } }
    return { t: t, v: v };
  }
  // The measured inflow gauges above the pool (data.js INFLOW_GAGES, FAL: Winberry Creek), summed on their shared
  // readings: opts.gauge for js/trendfc.js, which scales it to the basin. Null without them.
  function tfGauge(p, d) {
    var gs = p.inGages, m = d && d.inGages, out = { t: [], v: [] }, i, k;
    if (!gs || !gs.length || !m) return null;
    var first = m[gs[0]];
    if (!first || !first.t || !first.t.length) return null;
    for (i = 0; i < first.t.length; i++) {
      var t = first.t[i], sum = first.v[i];
      for (k = 1; k < gs.length && sum != null; k++) { var s2 = m[gs[k]], j = s2 && s2.t ? s2.t.indexOf(t) : -1; sum = j >= 0 && s2.v[j] != null ? sum + s2.v[j] : null; }
      if (sum != null) { out.t.push(t); out.v.push(sum); }
    }
    return out.t.length ? out : null;
  }
  function trendFor(p, d) {
    var pr = tfParams(), inp = d && pfLoad(p.code), li = d && d.inflow && H.latest(d.inflow);
    if (!pr || !inp || !inp.rain || !li) return null;
    var up = tfUpstream(p.code), gg = tfGauge(p, d);
    if (!up && /^(DEX|BCL|FOS)$/.test(p.code)) return null;   // re-regulating pools: a line only with the release above
    var key = p.code + '|' + li.t + '|' + inp.at + '|' + (up ? up.t.length + ':' + up.t[up.t.length - 1] : '') + '|' + (gg ? gg.t[gg.t.length - 1] : '');
    if (TF.memo[key] !== undefined) return TF.memo[key];
    var f = null;
    try { f = H.trendfc.forecast(pr, p.code, d.inflow, inp.rain, Date.now(), up || gg ? { upstream: up || undefined, gauge: gg || undefined } : undefined); } catch (e) { f = null; }
    if (f) f = tfAnchor(f, li);   // from the latest inflow reading (the pool line follows from it, no kink at now)
    // the pool line holds the release the pool forecast holds: the mean outflow of the last 24 h (js/poolfc.js)
    if (f) { var el = H.latest(poolOf(d)), o = outOf(d), now = Date.now(), sum = 0, k = 0;
      if (o && o.t) for (var j = 0; j < o.t.length; j++) if (o.t[j] > now - DAY && o.v[j] != null) { sum += o.v[j]; k++; }
      f.release = k ? sum / k : null;
      // re-regulating pools (DEX, BCL) are held in their power pool: the inflow trend only, no pool line
      f.pool = inp.rating && el && f.release != null && !/^(DEX|BCL)$/.test(p.code) ? H.trendfc.pool(inp.rating, el.v, f.release, f) : null; }
    TF.memo = {}; TF.memo[key] = f;
    return f;
  }
  // The trend line with its p10–p90 band and a tiny tag at the end, on a chart's x / y.
  // A line's newest non-null point { t, v }, or null.
  function lastPt(l) { if (!l || !l.t) return null; for (var i = l.t.length - 1; i >= 0; i--) if (l.v[i] != null) return { t: l.t[i], v: l.v[i] }; return null; }
  function tfPath(f, x, y, tag) {
    var d = '', b = '', r = '';
    for (var i = 0; i < f.t.length; i++) { var px = x(f.t[i]).toFixed(1); d += (i ? 'L' : 'M') + px + ' ' + y(f.v[i]).toFixed(1); b += (i ? 'L' : 'M') + px + ' ' + y(f.hi[i]).toFixed(1); }
    for (var j = f.t.length - 1; j >= 0; j--) r += 'L' + x(f.t[j]).toFixed(1) + ' ' + y(f.lo[j]).toFixed(1);
    var n = f.t.length - 1;
    return '<path class="tf-band" d="' + b + r + 'Z"/><path class="tf-line" d="' + d + '"/>' + (tag ? '<text class="tf-tag" x="' + (x(f.t[n]) + 3).toFixed(1) + '" y="' + (y(f.v[n]) + 3).toFixed(1) + '">' + tag + '</text>' : '');
  }
  // Legend text from the model's basis: "Pool forecast · current trend, then holds 1,300 cfs · rain outlook" (+ snowmelt).
  function pfLegend(f) {
    var t = f.basis && f.basis.text ? f.basis.text : 'held';
    var pt = f.parts && (f.parts.h || f.parts[72] || f.parts[24]), melt = f.basis && f.basis.inflowSrc !== 'nwrfc' && pt && Math.abs(pt.snow) >= 0.05;
    return 'Pool forecast · ' + t.charAt(0).toLowerCase() + t.slice(1) + (melt ? ' · snowmelt incl.' : '');
  }
  // Stats tooltip at a lead: the rain / snowmelt / base split in ft (rain model); NWRFC inflow says so; none for a trend line.
  function pfTip(f, h) {
    if (f.basis && f.basis.inflowSrc === 'nwrfc') return 'Inflow: NWRFC forecast';
    return f.parts ? pfSplit(f.parts[h]) : '';
  }
  // Crosshair readout right of now: the forecast pool and its range, or that there is none here.
  function pfRead(f, t) {
    if (!f || t > f.t[f.t.length - 1]) return '<br><span class="na">' + (f ? 'beyond the pool forecast' : 'no pool forecast') + '</span>';
    var v = H.interpolate({ t: f.t, v: f.v }, t), lo = H.interpolate({ t: f.t, v: f.lo }, t), hi = H.interpolate({ t: f.t, v: f.hi }, t);
    return v == null ? '' : '<br><span class="rd-lab">pool forecast</span> <b class="rd-v">' + fmt(v, 1) + ' ft</b> <span class="hint">' + fmt(lo, 1) + '–' + fmt(hi, 1) + '</span>';
  }
  // Split of the change at a lead, in ft: "Rain +0.8 ft · snowmelt +0.2 ft · base −0.3 ft".
  function pfSplit(pt) {
    if (!pt) return '';
    return [['Rain', pt.rain], ['snowmelt', pt.snow], ['base inflow', pt.base]].filter(function (x, i) { return i === 2 || Math.abs(x[1]) >= 0.05; })
      .map(function (x) { return x[0] + ' ' + signed(x[1], 1) + ' ft'; }).join(' · ').replace(/^base/, 'Base');
  }

  function chartModel() {
    var e = byId[state.chartId], res = e.kind === 'reservoir';
    var long = isLong(state.range), hist = long ? histFor(e) : null, hLoading = !!(hist && hist.loading);
    var now = Date.now(), end = now, start = now - RANGE_H[state.range] * HOUR;
    if (state.range === 'year') { start = H.history.pacificMidnight(curYear(), 1, 1); end = H.history.pacificMidnight(curYear() + 1, 1, 1); }
    var fz = res && FC_ZONE_H[state.range] ? { from: now, to: now + FC_ZONE_H[state.range] * HOUR, h: FC_ZONE_H[state.range] } : null;
    if (fz) end = fz.to;
    var s, ref = null, unit, dec, title, src, param = null, g = null;
    if (res) {
      var d = projData(e);
      s = long ? withLive(hist && hist.pool, poolOf(d)) : poolOf(d); ref = long ? hist && hist.rule : d && d.rule; unit = 'ft'; dec = 2;
      title = e.name + ' · pool elevation (ft)';
      src = long
        ? (hist && hist.src ? hist.src + (hist.pool && hist.pool.liveFrom ? stamp(hist.pool.liveFrom) + ' (hourly)' : '') : 'loading history…') +
          '; dashed: ' + e.series.rule.name + ' (USACE rule curve, daily, linearly joined).' + (hist && hist.note ? ' ' + hist.note : '')
        : 'USACE CWMS (NWDP) ' + e.series.elev.name + '; dashed: ' + e.series.rule.name + ' (USACE rule curve, daily, linearly joined).';
      if (fz) src += ' Hatched: the next ' + (fz.h % 24 ? fz.h + ' h' : fz.h / 24 + ' days') + ' (forecast zone). The pool has no published forecast; the strips below show the model rain forecast and, where NWRFC publishes one, its inflow forecast.';
    } else {
      var sd = stData(e);
      param = state.riverParam === 'temp' ? 'temp' : e.params.indexOf('flow') >= 0 && state.riverParam === 'flow' ? 'flow' : 'stage';
      if (param === 'temp') {
        // USGS reports °C; the site displays °F (°C kept in tooltips/details).
        var tsrc = long ? (state.range === '30d' ? withLive(hist && hist.tempC, sd && sd.tempC) : hist && hist.tempC) : sd && sd.tempC;
        var tc = tsrc && tsrc.t.length ? tsrc : null;
        s = tc ? { t: tc.t, v: tc.v.map(H.cToF), q: tc.q } : null;
        unit = '°F'; dec = 1;
        title = e.name + ' · water temperature (°F)';
        src = 'USGS NWIS site ' + e.site + ', parameter 00010 water temperature (reported in °C, shown in °F)' + (long && hist && hist.src ? ', ' + hist.src : '') + '. Values flagged P are provisional.';
      } else {
        var psrc = long ? (state.range === '30d' ? withLive(hist && hist[param], sd && sd[param]) : hist && hist[param]) : sd && sd[param];
        s = psrc && psrc.t.length ? psrc : null;
        unit = param === 'flow' ? 'cfs' : 'ft'; dec = param === 'flow' ? 0 : 2;
        title = e.name + (param === 'flow' ? ' · discharge (cfs)' : ' · gage height (ft)');
        src = 'USGS NWIS site ' + e.site + ', parameter ' + (param === 'flow' ? '00060 discharge' : '00065 gage height') + (long && hist && hist.src ? ', ' + hist.src : '') + '. Values flagged P are provisional.' +
          (e.params.indexOf('flow') < 0 ? ' This gauge has no discharge series, so stage is charted.' : '');
        g = nwpsGauge(e);
      }
    }
    var gBands = g;
    if (long) g = null; // NWS forecast extension only on the 24 H / 7 D views
    // NWS forecast as a dashed extension to the right of "now" (river gauges only).
    var fc = { t: [], v: [] }, issued = null, bands = [], fcNote = '';
    if (g && g.forecast && s && s.t.length) {
      var fv = param === 'flow' ? g.forecast.flow : g.forecast.stage, lastT = s.t[s.t.length - 1];
      var fcEnd = now + 16 * 24 * HOUR;   // the whole NWS forecast, whatever the range (it runs ~5–7 days)
      fc.t.push(lastT); fc.v.push(s.v[s.v.length - 1]);
      for (var f = 0; f < g.forecast.t.length; f++) {
        if (g.forecast.t[f] <= lastT || fv[f] == null) continue;
        fc.t.push(g.forecast.t[f]); fc.v.push(fv[f]);
        if (g.forecast.t[f] > fcEnd) break;
      }
      if (fc.t.length > 1) {
        issued = g.forecast.issued;
        end = Math.max(now, Math.min(fc.t[fc.t.length - 1], fcEnd));
        src += ' Dashed: NWS/NWRFC forecast (via NOAA NWPS), issued ' + stamp(issued) + '.';
      } else {
        fc = { t: [], v: [] };
        if (param === 'flow') fcNote = 'NWS forecast has no flow values for this gauge; switch to Stage.';
      }
    } else if (!long && !res && param !== 'temp' && N && N.LIDS[e.id] && state.nwps && !g) {
      fcNote = 'NWS data unavailable.';
    }
    // Zoom: narrow [start, end] to the visible window; everything below samples only inside it.
    var fullStart = start, fullEnd = end, zoomed = state.tzoom[0] > 0 || state.tzoom[1] < 1;
    if (zoomed) {
      start = fullStart + state.tzoom[0] * (fullEnd - fullStart);
      end = fullStart + state.tzoom[1] * (fullEnd - fullStart);
      if (fc.t.length) {
        var keep = { t: [], v: [] };
        fc.t.forEach(function (ft, k) { if (ft >= start && ft <= end || (fc.t[k + 1] >= start && ft < start) || (fc.t[k - 1] <= end && ft > end)) { keep.t.push(ft); keep.v.push(fc.v[k]); } });
        fc = keep.t.length > 1 ? keep : { t: [], v: [] };
      }
    }
    if (param === 'stage' && gBands && gBands.thresholds) {
      var defined = N.CATS.filter(function (c) { return gBands.thresholds[c].stage != null; });
      defined.forEach(function (c, i) {
        bands.push({ cat: c, lo: gBands.thresholds[c].stage, hi: i < defined.length - 1 ? gBands.thresholds[defined[i + 1]].stage : null });
      });
      if (bands.length) src += ' Bands: NWS flood categories (live from NOAA NWPS).';
    }
    var t = [], v = [], q = [];
    if (s && s.t.length) {
      // Points inside [start, end] (plus one either side when zoomed, so lines reach the edges), thinned to ~900.
      var i0 = lastIndexBefore(start, s.t) + (zoomed ? 0 : 1), i1 = s.t.length - 1;
      if (i0 < 0) i0 = 0;
      if (zoomed) { var ie = lastIndexBefore(end, s.t); i1 = Math.min(s.t.length - 1, ie + 1); }
      var n = i1 - i0 + 1, step = Math.max(1, Math.ceil(n / 900));
      for (var i = i0; i <= i1; i += step) { t.push(s.t[i]); v.push(s.v[i]); q.push(s.q ? s.q[i] : null); }
      if (n > 0 && t[t.length - 1] !== s.t[i1]) { t.push(s.t[i1]); v.push(s.v[i1]); q.push(s.q ? s.q[i1] : null); }
    }
    var rt = [], rv = [];
    if (res && !layerOn('rule')) ref = null;
    if (ref && ref.t.length) {
      var a = H.interpolate(ref, start); if (a != null) { rt.push(start); rv.push(a); }
      for (var k = 0; k < ref.t.length; k++) if (ref.t[k] > start && ref.t[k] < end) { rt.push(ref.t[k]); rv.push(ref.v[k]); }
      var b = H.interpolate(ref, end); if (b != null) { rt.push(end); rv.push(b); }
    }
    // Water temperature target band from js/temptargets.js (lo / hi dashed) where one applies. River gauges have none
    // today (targets are published for the water below the dams), so this draws nothing there.
    var tt = [], tv = [], tlv = [], tLabel = '', tLinks = null, tNote = '', tName = 'Target';
    if (param === 'temp') {
      var tb = L.tempBand(e.id, start, end);
      if (tb) {
        tb.segs.forEach(function (sg, k) {
          if (k && tb.segs[k - 1].t1 !== sg.t0) { tt.push(sg.t0); tv.push(null); tlv.push(null); }
          tt.push(sg.t0, sg.t1); tv.push(sg.hi, sg.hi); tlv.push(sg.lo, sg.lo);
        });
        tLabel = 'Temperature target' + (tb.metric ? ' (' + tb.metric + ')' : '') + (tb.src ? ': ' + tb.src : '');
        tLinks = tb.srcLinks && tb.srcLinks.length ? tb.srcLinks : null;
        src += ' Dashed: temperature target band' + (tb.src ? ' (' + tb.src + ')' : '') + '.';
      }
    }
    // Reservoir layers: 30-yr statistics bands, published target, level lines (CWMS location levels).
    var lv = res ? levelsFor(e) : null, LVm = H.levels, stats = null, target = null, tgtTip = null, levels = [];
    if (lv && LVm) {
      if (layerOn('stats')) {
        stats = {};
        ['statsP05', 'statsP25', 'statsAve', 'statsP75', 'statsP95'].forEach(function (k) { stats[k] = LVm.seasonalSeries(LVm.pick(lv, LVm.IDS[k], now), start - DAY, end + DAY).filter(function (p) { return p[1] != null; }); });
        if (!stats.statsAve.length) stats = null;
      }
      var tg = L && L.targetFor(e.code, lv), te = tg && LVm.pick(lv, tg.id, now);
      if (te) {
        var tpts = LVm.seasonalSeries(te, start - DAY, end + DAY).filter(function (p) { return p[1] != null; });
        tgtTip = { label: tg.label, t: tpts.map(function (p) { return p[0]; }), v: tpts.map(function (p) { return p[1]; }) };
        if (layerOn('target')) target = { label: tg.label, pts: tpts };
      }
      levels = L.levelValues(lv, now).filter(function (l) { return layerOn('lvl:' + l.key); });
    }
    return { e: e, res: res, start: start, end: end, now: now, t: t, v: v, q: q, rt: rt, rv: rv, unit: unit, dec: dec, title: title, src: src,
      lv: lv, stats: stats, target: target, tgtTip: tgtTip, levels: levels,
      tt: tt, tv: tv, tlv: tlv, tLabel: tLabel, tLinks: tLinks, tNote: tNote, tName: tName,
      param: param, fc: fc, issued: issued, bands: bands, fcNote: fcNote, peak: g && g.peak, long: long,
      fullStart: fullStart, fullEnd: fullEnd, zoomed: zoomed, fz: fz, pf: res && fz && !long ? poolFcFor(e, projData(e), fz.to) : null, tf: res && fz && !long ? trendFor(e, projData(e)) : null,
      loading: long ? hLoading : !state.snap, histError: long && hist && !hist.loading ? hist.error : null };
  }

  function renderChart(animate) {
    var yrBtn = document.querySelector('[data-range="years"]'), isRes = byId[state.chartId].kind === 'reservoir';
    if (yrBtn) { yrBtn.disabled = !isRes; yrBtn.title = isRes ? 'Compare up to six past calendar years' : 'PAST YEARS is for reservoirs'; }
    if (state.range === 'years' && !isRes) setRange('1y');
    setYearsMode(state.range === 'years');
    if (state.range === 'years') { renderYearsView(); return; }
    var M = chartModel();
    var wrap = $('#chart-wrap'), svg = $('#chart'), msg = $('#chart-msg');
    var W = Math.max(260, Math.floor(wrap.clientWidth)), H2 = W < 520 ? 230 : 300;
    var ps = $('#param-seg');
    ps.hidden = M.res;
    if (!M.res) {
      var noFlow = M.e.params.indexOf('flow') < 0;
      ps.querySelector('[data-param="flow"]').disabled = noFlow;
      ps.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-param') === M.param ? 'true' : 'false'); });
      ps.querySelector('[data-param="temp"]').disabled = M.e.params.indexOf('tempC') < 0;
    }
    setChartTitle(M.title);
    var tfl = $('#trend-fl');   // forecast vs reality for this dam (js/views/forecasts.js)
    if (tfl) { tfl.hidden = M.e.kind !== 'reservoir'; tfl.setAttribute('href', '#/weather/history?d=' + (M.e.code || '')); }
    $('#trend-tag').textContent = RANGE_TAG[state.range] + (M.fz ? ' + ' + (M.fz.h % 24 ? M.fz.h + ' H' : M.fz.h / 24 + ' D') + ' AHEAD' : '') + (M.long ? ' · HISTORY + LIVE' : ' · LIVE SERIES') +
      (state.snap && state.snap.fetchedAt ? ' · checked ' + fmtClock.format(state.snap.fetchedAt).replace(/^24/, '00').slice(0, 5) : '');
    setHTML($('#chart-src'), 'Source: ' + H.linkSources(M.src));
    $('#chart-title').title = 'Source: ' + M.src;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H2);
    svg.setAttribute('height', H2);
    state.geom = null;

    if (M.t.length < 2) {
      setHTML(svg, '');
      msg.hidden = false;
      msg.textContent = M.loading ? (M.long ? 'Loading ' + RANGE_TAG[state.range].toLowerCase() + ' of history…' : 'Loading live data…')
        : M.histError ? 'History unavailable (' + M.histError + ').' : 'No data returned for this series in the selected window.';
      $('#chart-legend').innerHTML = '';
      setHTML($('#chart-stats'), '');
      $('#chart-table').innerHTML = '';
      return;
    }
    msg.hidden = true;

    var inView = function (arr, ts) { return M.zoomed ? arr.filter(function (v, k) { return ts[k] >= M.start && ts[k] <= M.end; }) : arr; };
    // y range: the data and the forecast first; reference lines join only where they leave the data a fair share of
    // the height (trendScale). 30-yr bands never stretch the axis (their extremes can follow one unusual year).
    var vals = inView(M.v, M.t).concat(M.fc.v, M.pf ? M.pf.v : []);
    if (!vals.length) vals = M.v.slice();
    var inWin = function (p) { return p[0] >= M.start && p[0] <= M.end && p[1] != null; };
    var lastOf = function (a) { for (var k = a.length - 1; k >= 0; k--) if (a[k] != null) return a[k]; return null; };
    var refs = [];
    // The pool forecast's lo–hi band counts like a reference: kept unless it alone would squeeze the data (then clipped).
    if (M.pf) refs.push({ key: 'pfband', label: null, vals: M.pf.lo.concat(M.pf.hi), last: null, cls: '' });
    if (M.rv.length) refs.push({ key: 'rule', label: 'RULE CURVE', vals: M.rv, last: lastOf(M.rv), cls: 'el-rule' });
    if (M.target) { var tpv = M.target.pts.filter(inWin).map(function (p) { return p[1]; }); if (tpv.length) refs.push({ key: 'target', label: 'TARGET', vals: tpv, last: lastOf(tpv), cls: 'el-tgt' }); }
    if (M.tt.length) { var ttv = M.tv.concat(M.tlv); refs.push({ key: 'temp', label: M.tName.toUpperCase(), vals: ttv, last: lastOf(M.tv) != null ? lastOf(M.tv) : lastOf(M.tlv), cls: 'el-tgt' }); }
    M.levels.forEach(function (l) { refs.push({ key: 'lvl:' + l.key, label: l.label.toUpperCase(), vals: [l.v], last: l.v, cls: 'el-lvl' }); });
    if (M.bands.length) refs.push({ key: 'flood', label: N.LABEL[M.bands[0].cat].toUpperCase(), vals: [M.bands[0].lo], last: M.bands[0].lo, cls: 'el-f el-f-' + M.bands[0].cat });
    var sc = trendScale(vals, refs, minSpanFor(M, vals));
    var lo = sc.lo, hi = sc.hi;
    var pad = (hi - lo || Math.abs(hi) * 0.01 || 1) * 0.08;
    var nt = niceTicks(lo - pad, hi + pad, W < 520 ? 4 : 5);
    var yMin = Math.min(nt.ticks[0], lo - pad), yMax = Math.max(nt.ticks[nt.ticks.length - 1], hi + pad);
    var tickDec = nt.step < 1 ? (nt.step < 0.1 ? 2 : 1) : 0;
    var labels = nt.ticks.map(function (v) { return fmt(v, tickDec); });
    // One left margin for the chart and its strips (fits "10,000"), so every y axis lines up the same way.
    var ml = Math.max(12 + 6.6 * 6, 12 + 6.6 * Math.max.apply(null, labels.map(function (l) { return l.length; })));
    var mr = 14, mt = 14, mb = 28, pw = W - ml - mr, ph = H2 - mt - mb;
    var x = function (t) { return ml + ((t - M.start) / (M.end - M.start)) * pw; };
    var y = function (v) { return mt + (1 - (v - yMin) / (yMax - yMin)) * ph; };
    M.yMin = yMin; M.yMax = yMax;   // layerSVG draws only the level lines inside

    var s = '<defs><linearGradient id="chart-grad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#39d0e0" stop-opacity="0.22"/><stop offset="1" stop-color="#39d0e0" stop-opacity="0"/></linearGradient>' +
      '<clipPath id="plot-clip"><rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '"/></clipPath>' + fzHatch('fc-hatch') + '</defs>';

    s += '<g class="grid axis">';
    nt.ticks.forEach(function (v, k) {
      if (v < yMin || v > yMax) return;
      var yy = y(v).toFixed(1);
      s += '<line x1="' + ml + '" x2="' + (W - mr) + '" y1="' + yy + '" y2="' + yy + '"/>';
      s += '<text x="' + (ml - 8) + '" y="' + (+yy + 3.5) + '" text-anchor="end">' + labels[k] + '</text>';
    });
    // x ticks on Pacific-time boundaries (Pacific offsets are whole hours, so UTC hour starts align)
    // Tick style follows the visible span, so zooming in switches months -> days -> hours.
    var xl = [], xtext = function (xx, lab) { xl.push({ x: +xx, lab: lab }); return '<text x="' + xx + '" y="' + (H2 - 9) + '" text-anchor="middle">' + lab + '</text>'; };
    var spanH = (M.end - M.start) / HOUR, tickMode = spanH <= 48 ? 'hours' : spanH <= 240 ? 'days' : spanH <= 75 * 24 ? 'weeks' : 'months';
    if (tickMode === 'weeks' || tickMode === 'months') {
      // Weeks: faint daily lines, Mondays labelled. Months: month starts labelled (year on January).
      var MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      if (tickMode === 'weeks') {
        H.history.dayTicks(M.start, M.end, false).forEach(function (o) {
          var xx = x(o.t).toFixed(1), p2 = parts(o.t + HOUR);
          s += '<line x1="' + xx + '" x2="' + xx + '" y1="' + mt + '" y2="' + (mt + ph) + '" style="opacity:' + (o.dow === 1 ? '.6' : '.18') + '"/>';
          if (o.dow === 1) s += xtext(xx, pw < 420 ? p2.month + '/' + p2.day : 'Mon ' + p2.month + '/' + p2.day);
        });
      } else {
        var mt2 = H.history.monthTicks(M.start, M.end), skip = spanH > 200 * 24 && pw < 420 ? 2 : 1;
        mt2.forEach(function (o, i) {
          var xx = x(o.t).toFixed(1);
          s += '<line x1="' + xx + '" x2="' + xx + '" y1="' + mt + '" y2="' + (mt + ph) + '" style="opacity:.55"/>';
          if (i % skip === 0) s += xtext(xx, MN[o.m - 1] + (o.m === 1 ? " '" + String(o.y).slice(2) : ''));
        });
      }
    } else {
      var xt = [], hstep = spanH <= 8 ? 1 : spanH <= 16 ? 2 : spanH <= 30 ? 3 : 6;
      for (var tt = Math.ceil(M.start / HOUR) * HOUR; tt <= M.end; tt += HOUR) {
        var p = parts(tt);
        if (tickMode === 'hours' ? p.h % hstep === 0 : p.h === 0) xt.push({ t: tt, p: p });
      }
      var narrow = pw / Math.max(1, xt.length) < 52;
      var every = Math.max(1, Math.ceil(30 / (pw / Math.max(1, xt.length))));
      xt = xt.filter(function (o, i) { return i % every === 0; });
      xt.forEach(function (o) {
        var xx = x(o.t).toFixed(1), lab;
        if (tickMode === 'hours') lab = o.p.h === 0 ? o.p.weekday + ' ' + o.p.day : String(o.p.h).padStart(2, '0') + ':00';
        else lab = narrow ? o.p.day : o.p.weekday + ' ' + o.p.day;
        s += '<line x1="' + xx + '" x2="' + xx + '" y1="' + mt + '" y2="' + (mt + ph) + '" style="opacity:.55"/>';
        s += xtext(xx, lab);
      });
    }
    s += '</g>';

    var d = '';
    for (var i = 0; i < M.t.length; i++) d += (i ? 'L' : 'M') + x(M.t[i]).toFixed(1) + ' ' + y(M.v[i]).toFixed(1);
    var n = M.t.length;
    s += '<g clip-path="url(#plot-clip)">';
    M.bands.forEach(function (b) {
      var y1 = y(b.hi == null ? yMax : Math.min(b.hi, yMax)), y0 = y(b.lo);
      if (b.lo > yMax) return;
      s += '<rect class="fband fband-' + b.cat + '" x="' + ml + '" y="' + y1.toFixed(1) + '" width="' + pw + '" height="' + Math.max(0, y0 - y1).toFixed(1) + '"/>';
      s += '<line class="fline fline-' + b.cat + '" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + y0.toFixed(1) + '" y2="' + y0.toFixed(1) + '"/>';
      s += '<text class="fband-label" x="' + (ml + 6) + '" y="' + (y0 - 4).toFixed(1) + '">' + N.LABEL[b.cat].toUpperCase() + ' ' + fmt(b.lo, 1) + ' ft</text>';
    });
    if (M.end > M.now + HOUR) {
      var xn = x(M.now);
      s += '<rect class="future" x="' + xn.toFixed(1) + '" y="' + mt + '" width="' + (ml + pw - xn).toFixed(1) + '" height="' + ph + '"/>';
      if (M.fz) s += fzZone(xn, ml, pw, mt, ph, 'fc-hatch', true);
    }
    s += '<path class="area" d="' + d + 'L' + x(M.t[n - 1]).toFixed(1) + ' ' + (mt + ph) + 'L' + x(M.t[0]).toFixed(1) + ' ' + (mt + ph) + 'Z"/>';
    if (M.rt.length > 1) {
      var rd = '';
      for (var j = 0; j < M.rt.length; j++) rd += (j ? 'L' : 'M') + x(M.rt[j]).toFixed(1) + ' ' + y(M.rv[j]).toFixed(1);
      s += '<path class="ref-line" d="' + rd + '"/>';
      var ry = y(M.rv[M.rv.length - 1]), above = ry - mt > 18;
      s += '<text class="ref-label" x="' + (W - mr - 6) + '" y="' + (above ? ry - 6 : ry + 14).toFixed(1) + '" text-anchor="end">RULE CURVE ' + fmt(M.rv[M.rv.length - 1], 1) + ' ft</text>';
    }
    if (M.tt.length) {
      var tPath = function (vs) {
        var td = '', pen = false;
        for (var ti = 0; ti < M.tt.length; ti++) {
          if (vs[ti] == null) { pen = false; continue; }
          td += (pen ? 'L' : 'M') + x(M.tt[ti]).toFixed(1) + ' ' + y(vs[ti]).toFixed(1); pen = true;
        }
        return td ? '<path class="tgt-line" d="' + td + '"/>' : '';
      };
      s += tPath(M.tv) + tPath(M.tlv);
      var lastT = null, lastL = null;
      for (var tj = M.tt.length - 1; tj >= 0; tj--) if (M.tv[tj] != null || M.tlv[tj] != null) { lastT = M.tv[tj]; lastL = M.tlv[tj]; break; }
      if (lastT != null || lastL != null) {
        var tyy = y(lastT != null ? lastT : lastL), tAbove = tyy - mt > 18;
        s += '<text class="tgt-label" x="' + (W - mr - 6) + '" y="' + (tAbove ? tyy - 6 : tyy + 14).toFixed(1) + '" text-anchor="end">' + esc(M.tName.toUpperCase()) + ' ' + bandText(lastL, lastT) + ' °F</text>';
      }
    }
    s += layerSVG(M, x, y, ml, pw, mt, ph);
    // No new data: from the newest reading to now when it is stale (USACE delay with no USGS lake gage to carry on).
    var pLast = M.t[n - 1];
    if (pLast != null && isStale(pLast) && M.end > pLast) {
      var q0 = Math.max(ml, x(pLast)), q1 = Math.min(ml + pw, x(Math.min(Date.now(), M.end)));
      if (q1 - q0 > 4) s += '<g class="st-gap" clip-path="url(#plot-clip)"><rect x="' + q0.toFixed(1) + '" y="' + mt + '" width="' + (q1 - q0).toFixed(1) + '" height="' + ph + '"/>' +
        (q1 - q0 > 64 ? '<text x="' + ((q0 + q1) / 2).toFixed(1) + '" y="' + (mt + ph / 2 - 2).toFixed(1) + '" text-anchor="middle">no new data</text><text x="' + ((q0 + q1) / 2).toFixed(1) + '" y="' + (mt + ph / 2 + 11).toFixed(1) + '" text-anchor="middle">' + ageText(pLast) + '</text>' : '') + '</g>';
    }
    s += '<g id="chart-ov" clip-path="url(#plot-clip)"></g><g id="chart-ov-ax"></g>';   // strips pushed onto the chart (renderStrips fills these)
    if (M.pf) {
      var pfd = '', pfb = '', pfr = '';
      for (var pi = 0; pi < M.pf.t.length; pi++) {
        var px = x(M.pf.t[pi]).toFixed(1);
        pfd += (pi ? 'L' : 'M') + px + ' ' + y(M.pf.v[pi]).toFixed(1);
        pfb += (pi ? 'L' : 'M') + px + ' ' + y(M.pf.hi[pi]).toFixed(1);
      }
      for (var pj = M.pf.t.length - 1; pj >= 0; pj--) pfr += 'L' + x(M.pf.t[pj]).toFixed(1) + ' ' + y(M.pf.lo[pj]).toFixed(1);
      s += '<path class="pf-band" d="' + pfb + pfr + 'Z"/><path class="fc-line pf-line" d="' + pfd + '"/>';
    }
    if (M.tf && M.tf.pool && M.tf.pool.t.length > 1) s += tfPath(M.tf.pool, x, y, 'trend');
    s += '<path class="series' + (animate && !REDUCED ? ' draw' : '') + '" id="chart-line" d="' + d + '"/>';
    if (M.fc.t.length > 1) {
      var fd = '';
      for (var fi = 0; fi < M.fc.t.length; fi++) fd += (fi ? 'L' : 'M') + x(M.fc.t[fi]).toFixed(1) + ' ' + y(M.fc.v[fi]).toFixed(1);
      s += '<path class="fc-line" d="' + fd + '"/>';
    }
    s += '</g>';
    // References outside the range: named at the plot's top (above) or bottom (below) edge in their colour.
    var eu = 0, ed = 0;
    sc.out.forEach(function (r) {
      if (!r.label || r.v == null || (r.v >= yMin && r.v <= yMax)) return;
      var up = r.v > yMax, yy = up ? mt + 25 + 12 * eu++ : mt + ph - 18 - 12 * ed++;   // top: below the FORECAST label
      s += '<text class="edge-lab ' + r.cls + '" x="' + (W - mr - 6) + '" y="' + yy.toFixed(1) + '" text-anchor="end">' + esc(r.label) + ' ' + fmt(r.v, M.unit === 'cfs' ? 0 : 1) + ' ' + esc(M.unit) + ' ' + (up ? '↑' : '↓') + '</text>';
    });
    if (M.end > M.now + HOUR && x(M.now) >= ml) {
      var xnow = x(M.now).toFixed(1);
      s += '<line class="now-line" x1="' + xnow + '" x2="' + xnow + '" y1="' + mt + '" y2="' + (mt + ph) + '"/>';
      s += '<text class="now-label" x="' + (+xnow + 4) + '" y="' + (mt + ph - 6) + '">' + (M.fc.t.length > 1 ? 'NOW · NWS FORECAST →' : M.pf ? 'NOW · POOL FORECAST →' : M.fz ? 'NOW' : 'TODAY') + '</text>';
    }
    s += '<circle class="now" cx="' + x(M.t[n - 1]).toFixed(1) + '" cy="' + y(M.v[n - 1]).toFixed(1) + '" r="4.5"/>';
    s += '<g id="cross" style="display:none"><line class="cross" id="cross-line" y1="' + mt + '" y2="' + (mt + ph) + '"/><circle class="cross-dot" id="cross-dot" r="5"/><g id="cross-dots"></g>' +
      curTSVG('cross-t', H2 - 9) + '</g>';
    s += '<rect x="' + ml + '" y="0" width="' + pw + '" height="' + H2 + '" fill="transparent"/>';
    if (animate) { svg.innerHTML = s; svg.__html = s; } else setHTML(svg, s);
    if (animate && !REDUCED) {
      var line = $('#chart-line');
      line.style.setProperty('--len', Math.ceil(line.getTotalLength()));
    }
    state.geom = { M: M, x: x, y: y, ml: ml, pw: pw, W: W, H: H2, mt: mt, ph: ph, xl: xl };
    renderTrendZoom(M);
    renderLayerBar(M);
    renderStrips();

    $('#chart-legend').innerHTML = '<span><i></i>' + (M.res ? (M.long && /^USGS/.test(M.src) ? 'USGS daily + USACE live' : 'USACE') : 'USGS') + '</span>' +
      (M.tt.length ? '<span><i class="tgt"></i>' + (M.tLinks && H.cite ? '<span title="' + esc(M.tLabel) + '">' + esc(M.tLabel.replace(/: .*$/, '')) + '</span> · ' + H.cite.links(M.tLinks) : esc(M.tLabel)) + '</span>' : '') + (M.tNote ? '<span class="na">' + esc(M.tNote) + '</span>' : '') +
      (M.rt.length > 1 ? '<span><i class="ref"></i>USACE rule curve</span>' : M.res ? '<span class="na">Rule curve: no data</span>' : '') +
      (M.fc.t.length > 1 ? '<span><i class="fc"></i>NWS/NWRFC forecast (via NOAA NWPS), issued ' + stamp(M.issued) + '</span>' : '') +
      (M.pf ? '<span><i class="fc"></i>' + esc(pfLegend(M.pf)) + '</span>' : '') +
      (M.tf && M.tf.pool ? '<span title="' + esc('Trend: recent rise + rain fallen, to +' + M.tf.horizon + ' h; ' + TF_TIP) + '"><i class="lg-tf"></i>trend, to +' + M.tf.horizon + ' h</span>' : '') +
      (M.fz && M.end > M.now ? '<span><i class="lg-fz"></i>Forecast zone</span>' : '') +
      (M.bands.length ? '<span><i class="fb"></i>NWS flood categories</span>' : '') +
      (M.fcNote ? '<span class="na">' + esc(M.fcNote) + '</span>' : '') +
      (M.stats ? '<span><i class="lg-p95"></i>30-yr p05–p95</span><span><i class="lg-p75"></i>p25–p75</span><span><i class="lg-mean"></i>30-yr mean</span>' : '') +
      (M.target ? '<span><i class="lg-target"></i>' + esc(M.target.label) + ' (published)</span>' : '') +
      (M.levels.length ? '<span><i class="lg-lvl"></i>Level lines (CWMS)</span>' : '');

    var lo2 = Math.min.apply(null, M.v), hi2 = Math.max.apply(null, M.v), ch = M.v[n - 1] - M.v[0];
    var stats = '<div><dt>Latest</dt><dd>' + fmt(M.v[n - 1], M.dec) + ' ' + M.unit + '</dd></div>' +
      '<div><dt>Min</dt><dd>' + fmt(lo2, M.dec) + ' ' + M.unit + '</dd></div>' +
      '<div><dt>Max</dt><dd>' + fmt(hi2, M.dec) + ' ' + M.unit + '</dd></div>' +
      '<div><dt>Change in window</dt><dd>' + signed(ch, M.dec) + ' ' + M.unit + '</dd></div>';
    var mpr = M.res ? H.poolRate({ t: M.t, v: M.v }) : null;
    if (mpr) stats += '<div title="' + esc(rateTip(mpr)) + '"><dt>Pool rate (6 h)</dt><dd class="' + (mpr.v > 0.005 ? 'rate-up' : mpr.v < -0.005 ? 'rate-dn' : '') + '">' + rateText(mpr) + ' ft/hr</dd></div>';
    if (M.res && M.rt.length) {
      var rNow = H.interpolate({ t: M.rt, v: M.rv }, M.t[n - 1]);
      if (rNow != null) stats += '<div><dt>vs rule curve</dt><dd>' + signed(M.v[n - 1] - rNow, 1) + ' ft</dd></div>';
    }
    if (M.tt.length) {
      var tNow = null, lNow = null, vN = M.v[n - 1];
      for (var tk = 0; tk < M.tt.length; tk++) if (M.tt[tk] <= M.t[n - 1] && (M.tv[tk] != null || M.tlv[tk] != null)) { tNow = M.tv[tk]; lNow = M.tlv[tk]; }
      // Above the band: + over the top; below it: − under the bottom; inside: 'within'.
      var dv = tNow != null && vN > tNow ? vN - tNow : lNow != null && vN < lNow ? vN - lNow : null;
      if (tNow != null || lNow != null) stats += '<div><dt>vs ' + esc(M.tName.replace(/^Target$/, 'target')) + '</dt><dd>' + (dv == null ? (lNow != null ? 'within' : 'at or below') : signed(dv, 1) + ' °F') + '</dd></div>';
    }
    if (M.fc.t.length > 1) {
      var pk = 1;
      for (var pi = 1; pi < M.fc.v.length; pi++) if (M.fc.v[pi] > M.fc.v[pk]) pk = pi;
      stats += '<div><dt>Forecast peak (shown)</dt><dd>' + fmt(M.fc.v[pk], M.dec) + ' ' + M.unit + ' · ' + stamp(M.fc.t[pk]) + '</dd></div>';
    }
    if (M.pf) [24, 72].forEach(function (h) {
      var k = h < M.pf.t.length ? h : -1;
      if (k < 0 || M.pf.t[k] - M.pf.t[0] !== h * HOUR) return;
      var tip = pfTip(M.pf, h);
      stats += '<div' + (tip ? ' title="' + esc(tip) + '"' : '') + '><dt>Pool +' + h + ' h</dt><dd>' + fmt(M.pf.v[k], 1) + ' ft <span class="hint">' + fmt(M.pf.lo[k], 1) + '–' + fmt(M.pf.hi[k], 1) + '</span></dd></div>';
    });
    stats += '<div><dt>Latest reading</dt><dd>' + stamp(M.t[n - 1]) + '</dd></div>';
    setHTML($('#chart-stats'), stats);
    renderTable(M);
  }

  function renderTable(M) {
    var step = ({ '24h': 1, '7d': 6, '30d': 24, '6m': 7 * 24, '1y': 7 * 24, year: 7 * 24 })[state.range] * HOUR, rows = [], seen = {};
    for (var target = M.t[M.t.length - 1]; target >= M.start; target -= step) {
      var i = lastIndexBefore(target, M.t);
      if (i < 0 || seen[i]) continue;
      seen[i] = true;
      var r = M.res && M.rt.length ? H.interpolate({ t: M.rt, v: M.rv }, M.t[i]) : null;
      rows.push('<tr><td>' + stamp(M.t[i]) + '</td><td>' + fmt(M.v[i], M.dec) + '</td>' +
        (M.res ? '<td>' + (r == null ? '—' : fmt(r, 1)) + '</td>' : '<td>' + esc(qualText(M.q[i]) || '—') + '</td>') + '</tr>');
    }
    $('#chart-table').innerHTML = '<table><caption class="skip">' + esc(M.title) + '</caption><thead><tr><th>Time (PT)</th><th>' +
      (M.res ? 'Pool elev (ft)' : M.param === 'flow' ? 'Flow (cfs)' : M.param === 'temp' ? 'Temp (°F)' : 'Stage (ft)') + '</th><th>' + (M.res ? 'Rule curve (ft)' : 'Qualifier') + '</th></tr></thead><tbody>' +
      rows.join('') + '</tbody></table>';
  }

  // Synced crosshair: hovering the main chart or any strip puts the cursor (and a time label on
  // the x-axis) at the same moment in all of them. The time snaps to the main series' nearest
  // reading when there is one close by, so every cursor sits on the same instant.
  function onPointer(ev) {
    var g = state.geom;
    if (!g) return;
    var rect = $('#chart').getBoundingClientRect(), px = (ev.clientX - rect.left) * (g.W / rect.width);
    if (px < g.ml || px > g.ml + g.pw) { hideCross(); return; }
    crossAt(g.M.start + ((px - g.ml) / g.pw) * (g.M.end - g.M.start));
  }

  // Cursor time label, e.g. "Fri 27 03:00" (short: "Fri 03:00" on spans up to 3 days; months: "Fri 11/27").
  function curLabel(t, short) {
    var g = state.geom, span = g ? g.M.end - g.M.start : 7 * DAY, p = parts(t);
    var hm = String(p.h).padStart(2, '0') + ':' + String(p.m).padStart(2, '0');
    if (span > 75 * DAY) return p.weekday + ' ' + p.month + '/' + p.day;
    return p.weekday + (short && span <= 3 * DAY ? '' : ' ' + p.day) + ' ' + hm;
  }
  // A time label on an x-axis (boxed, so it reads over the tick labels); placed by placeCurT().
  function curTSVG(id, baseline) {
    return '<g class="cur-t"' + (id ? ' id="' + id + '"' : '') + ' style="display:none"><rect class="cur-t-bg" y="' + (baseline - 11) + '" height="15" rx="2"/>' +
      '<text class="cur-t-txt" y="' + baseline + '" text-anchor="middle"></text></g>';
  }
  function placeCurT(el, x, t) {
    var g = state.geom;
    if (!el || !g) return;
    if (t == null) { el.style.display = 'none'; return; }
    var lab = curLabel(t), w = lab.length * 6.4 + 10, cx = Math.max(g.ml + w / 2 - 6, Math.min(g.ml + g.pw - w / 2 + 6, x));
    var tx = el.querySelector('text'), bg = el.querySelector('rect');
    if (tx.textContent !== lab) tx.textContent = lab;
    tx.setAttribute('x', cx.toFixed(1));
    bg.setAttribute('x', (cx - w / 2).toFixed(1)); bg.setAttribute('width', w.toFixed(1));
    el.style.display = '';
  }

  // Published elevation target (e.g. injunction target) at time t, for the readout box.
  function tgtLine(M, t) {
    var g = M.tgtTip;
    if (!g || g.t.length < 1 || t < g.t[0] || t > g.t[g.t.length - 1]) return '';
    var v = H.interpolate(g, t);
    var lab = /^[A-Z]{3,}$/.test(g.label) ? g.label : g.label.replace(/ target$/i, ' tgt').toLowerCase();
    return v == null ? '' : '<br><span class="rd-lab">' + esc(lab) + '</span> <b class="rd-v">' + fmt(v, 1) + ' ft</b>';
  }

  function crossAt(t, rest) {
    var g = state.geom;
    if (!g) return;
    if (!rest) state.hover = true;
    var rect = $('#chart').getBoundingClientRect(), scale = g.W / rect.width;
    var tip = $('#tooltip'), extra = '', rest = '', cx, cy = null, tc = t, html;
    var lastObs = g.M.t[g.M.t.length - 1], fi = -1;
    if (g.M.fc.t.length > 1 && t > lastObs) {
      fi = lastIndexBefore(t, g.M.fc.t);
      if (fi < g.M.fc.t.length - 1 && Math.abs(g.M.fc.t[fi + 1] - t) < Math.abs(g.M.fc.t[fi] - t)) fi++;
    }
    // Hover dots: each line's value also sits right beside its dot (main, forecast, rule curve, target).
    var dots = [], dotAt = function (v, cls, txt) { if (v != null && isFinite(v)) dots.push({ v: v, cls: cls, txt: txt }); };
    var refDots = function (tt) {
      if (g.M.res && g.M.rt.length) dotAt(H.interpolate({ t: g.M.rt, v: g.M.rv }, tt), 'hd-rule', null);
      var tg = g.M.tgtTip;
      if (tg && tg.t.length && tt >= tg.t[0] && tt <= tg.t[tg.t.length - 1]) dotAt(H.interpolate(tg, tt), 'hd-tgt', null);
    };
    if (fi > 0) {
      tc = g.M.fc.t[fi]; cy = g.y(g.M.fc.v[fi]);
      dotAt(g.M.fc.v[fi], 'hd-main', fmt(g.M.fc.v[fi], g.M.dec) + ' ' + g.M.unit);
      html = '<b>' + fmt(g.M.fc.v[fi], g.M.dec) + ' ' + g.M.unit + '</b><br>NWS forecast';
    } else {
      var i = lastIndexBefore(t, g.M.t);
      if (i < 0) i = 0;
      if (i < g.M.t.length - 1 && Math.abs(g.M.t[i + 1] - t) < Math.abs(g.M.t[i] - t)) i++;
      var span = g.M.end - g.M.start;
      if (g.M.fz && t > g.M.now && Math.abs(g.M.t[i] - t) > Math.max(3 * HOUR, span / 60)) {
        // Forecast zone: no pool forecast; the rule curve where it is published (rain/inflow on the strips).
        refDots(t);
        var pfv = g.M.pf && t <= g.M.pf.t[g.M.pf.t.length - 1] ? H.interpolate({ t: g.M.pf.t, v: g.M.pf.v }, t) : null;
        dotAt(pfv, 'hd-pf', pfv != null ? fmt(pfv, 1) + ' ft' : '');
        var rf = g.M.rt.length ? H.interpolate({ t: g.M.rt, v: g.M.rv }, t) : null;
        html = '<span class="fz-tag">FORECAST</span> <span class="rd-lab">+' + fmt((t - g.M.now) / HOUR, 0) + ' h</span>' +
          (rf != null ? '<br><span class="rd-lab">rule curve</span> <b class="rd-v">' + fmt(rf, 1) + ' ft' + '</b>' : '') + tgtLine(g.M, t) + pfRead(g.M.pf, t);
      } else if (Math.abs(g.M.t[i] - t) > Math.max(3 * HOUR, span / 60)) {
        // No reading near the cursor (e.g. in the future part of the window): cursor only.
        html = '<span class="na">no reading</span>';
      } else {
        tc = g.M.t[i]; cy = g.y(g.M.v[i]);
        dotAt(g.M.v[i], 'hd-main', fmt(g.M.v[i], g.M.dec) + ' ' + g.M.unit);
        if (g.M.res) refDots(g.M.t[i]);
        if (g.M.res && g.M.rt.length) {
          var r = H.interpolate({ t: g.M.rt, v: g.M.rv }, g.M.t[i]);
          if (r != null) extra = '<br><span class="rd-lab">rule curve</span> <b class="rd-v">' + fmt(r, 1) + ' ft' + '</b>';
          extra += tgtLine(g.M, g.M.t[i]);
        } else if (g.M.res) extra = tgtLine(g.M, g.M.t[i]);
        else if (g.M.q[i]) extra = '<br>' + esc(qualText(g.M.q[i]));
        if (g.M.param === 'temp') {
          extra = '<br><b class="rd-v">' + fmt((g.M.v[i] - 32) * 5 / 9, 1) + ' °C</b>' + extra;
          if (g.M.tt.length) {
            var tvv = null, tlo = null;
            for (var q2 = 0; q2 < g.M.tt.length; q2++) if (g.M.tt[q2] <= g.M.t[i]) { tvv = g.M.tv[q2]; tlo = g.M.tlv[q2]; }
            if (tvv != null || tlo != null) extra += '<br><span class="rd-lab">' + esc(g.M.tName) + '</span> <b class="rd-v">' + bandText(tlo, tvv) + ' °F' + '</b>';
          }
        }
        html = '<b>' + fmt(g.M.v[i], g.M.dec) + ' ' + g.M.unit + '</b>' + extra;
        rest = extra;
      }
    }
    // The readout box: the levels are by their dots, so a pool shows its rate and net flow at the cursor; a gauge
    // keeps only what no dot shows (quality code, °C, temperature target).
    html = g.M.res ? resReadout(g.M, tc != null ? tc : t, g) : rest.replace(/^<br>/, '');
    // Strips pushed onto the chart: their values at the cursor, under the pool's.
    (state.ovView || []).forEach(function (v) {
      var tt = tc != null ? tc : t;
      stripVals(v, tt, g).forEach(function (q) { html += (html ? '<br>' : '') + '<span class="rd-lab">' + esc(q.lab || (v.def.key === 'precip' ? 'Rain' : v.def.label)) + '</span> <b class="rd-v">' + esc(q.val) + '</b>'; });
    });
    cx = g.x(tc);
    syncStrips(tc, rest);
    $('#cross').style.display = '';
    $('#cross').classList.toggle('rest', !!rest);
    $('#cross-line').setAttribute('x1', cx); $('#cross-line').setAttribute('x2', cx);
    var dot = $('#cross-dot');
    if (cy == null) dot.style.display = 'none';
    else { dot.style.display = ''; dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); }
    placeCurT($('#cross-t'), cx, tc);   // time tag on the axis; dimmer at rest (latest reading)
    $('#cross-t').classList.toggle('rest', !!rest);
    var side = crossDots(dots, cx, g);
    tip.hidden = !html;
    if (tip.__html !== html) { tip.innerHTML = html; tip.__html = html; }
    if (html) placeTip(tip, cx, cy != null ? cy : dots.length ? g.y(dots[0].v) : g.mt + g.ph / 2, side, g, rect);
  }
  // The rate / net box sits beside the pool dot, on the side away from the value labels, and stays inside the plot.
  function placeTip(tip, cx, cy, side, g, rect) {
    var k = rect.width / g.W, wrap = $('#chart-wrap').getBoundingClientRect(), ox = rect.left - wrap.left, oy = rect.top - wrap.top;
    var tw = tip.offsetWidth, th = tip.offsetHeight, x0 = g.ml * k, x1 = (g.ml + g.pw) * k, y0 = g.mt * k, y1 = (g.mt + g.ph) * k, px = cx * k, py = cy * k;
    var left = side.left ? px + 12 : px - 12 - tw, top = py - th / 2;
    if (left < x0 + 2 || left + tw > x1 - 2) {   // no room on that side: same side as the labels, below (or above) them
      left = side.left ? px - 12 - tw : px + 12;
      top = side.bottom * k + 6 + th <= y1 ? side.bottom * k + 6 : side.top * k - 6 - th;
    }
    left = Math.max(x0 + 2, Math.min(x1 - tw - 2, left));
    top = Math.max(y0 + 2, Math.min(y1 - th - 2, top));
    tip.style.left = Math.round(ox + left) + 'px';
    tip.style.top = Math.round(oy + top) + 'px';
  }

  // Pool readout at time t: rate (6-h slope of the readings, or of the pool forecast ahead) and net flow (in − out).
  function resReadout(M, t, g) {
    var rate = null, net = null, last = M.t[M.t.length - 1];
    if (t <= last + HOUR) {
      var j = lastIndexBefore(t, M.t), k = j;
      while (k > 0 && M.t[k - 1] >= M.t[j] - 6 * HOUR) k--;
      var r = j >= 0 ? H.poolRate({ t: M.t.slice(k, j + 1), v: M.v.slice(k, j + 1) }, 6) : null;
      rate = r ? r.v : null;
    } else if (M.pf && M.pf.t.length > 1 && t <= M.pf.t[M.pf.t.length - 1]) {
      var t0 = Math.max(M.pf.t[0], t - 3 * HOUR), pf = { t: M.pf.t, v: M.pf.v };
      if (t - t0 >= HOUR) rate = (H.interpolate(pf, t) - H.interpolate(pf, t0)) / ((t - t0) / HOUR);
    }
    var fv = (state.stripView || []).filter(function (v) { return v.def.key === 'flows'; })[0];
    if (fv) {
      var vals = stripVals(fv, t, g), pick = function (re) { var q = vals.filter(function (v) { return v.line && v.v != null && re.test(v.line.label); })[0]; return q ? q.v : null; };
      var vin = pick(/inflow/i), vout = pick(/outflow/i);
      if (vin != null && vout != null) net = vin - vout;
    }
    return (rate != null && isFinite(rate) ? '<span class="rd-lab">ft/hr</span> <b>' + signed(rate, 2) + '</b>' : '') +
      (net != null ? (rate != null ? '<br>' : '') + '<span class="rd-lab">net</span> <b>' + signed(net, 0) + ' cfs</b>' : '');
  }
  // Dots on the chart's lines at the cursor, each value beside it in the line's colour; labels never overlap and flip
  // to the left near the right edge. The main line's dot is the existing cross-dot.
  function crossDots(dots, cx, g) {
    var el = $('#cross-dots');
    if (!el) return;
    var items = dots.filter(function (d) { var yy = g.y(d.v); return yy >= g.mt - 1 && yy <= g.mt + g.ph + 1; }).map(function (d) {
      return { y: g.y(d.v) + 3.5, d: d, cy: g.y(d.v), txt: d.txt != null ? d.txt : fmt(d.v, 1) };
    });
    H.teacupCore.spreadLabels(items, 13, g.mt + 10, g.mt + g.ph - 2);
    var h = items.map(function (it) {
      var w = it.txt.length * 6.6, left = cx + 9 + w > g.ml + g.pw;
      return (it.d.cls === 'hd-main' ? '' : '<circle class="hd-dot ' + it.d.cls + '" cx="' + cx.toFixed(1) + '" cy="' + it.cy.toFixed(1) + '" r="4"/>') +
        '<text class="hd-lab ' + it.d.cls + '" x="' + (left ? cx - 9 : cx + 9).toFixed(1) + '" y="' + it.ly.toFixed(1) + '"' + (left ? ' text-anchor="end"' : '') + '>' + esc(it.txt) + '</text>';
    }).join('');
    if (el.__h !== h) { el.innerHTML = h; el.__h = h; }
    var lys = items.map(function (it) { return it.ly; });
    return { left: items.some(function (it) { return cx + 9 + it.txt.length * 6.6 > g.ml + g.pw; }), top: lys.length ? Math.min.apply(null, lys) - 11 : g.mt + g.ph / 2, bottom: lys.length ? Math.max.apply(null, lys) + 3 : g.mt + g.ph / 2 };
  }
  // Off the charts the cursor rests at the latest reading ("now"), slightly dimmer, with current values in place.
  function hideCross() {
    state.hover = false;
    var g = state.geom;
    if (g && g.M.t.length && $('#cross')) { crossAt(g.M.t[g.M.t.length - 1], true); return; }
    var c = $('#cross');
    if (c) c.style.display = 'none';
    syncStrips(null);
    $('#tooltip').hidden = true;
  }

  function setChart(id) {
    if (state.chartId !== id) state.tzoom = [0, 1];
    state.chartId = id;
    renderChart(true);
  }

  // Chart heading in the same form as the strips below it: "Pool elevation  ft  [legend keys]".
  function setChartTitle(title) {
    var m = /·\s*(.*?)\s*(?:\(([^)]*)\))?$/.exec(title || ''), lab = m ? m[1] : title || '';
    $('#chart-title').textContent = lab.charAt(0).toUpperCase() + lab.slice(1);
    $('#chart-unit').textContent = m && m[2] ? m[2] : '';
  }

  // Smallest zoom window: 2 h on 24 H, 6 h on 7 D, 1 day on 30 D, 7 days on 6 MO / 1 YR.
  function trendMinZoom() { return ({ '24h': 2, '7d': 6, '30d': 24, '6m': 168, '1y': 168, year: 72, years: 72 })[state.range] / RANGE_H[state.range]; }
  function setTrendZoom(z) { state.tzoom = H.zoom.clamp(z, trendMinZoom()); hideCross(); renderChart(false); }
  function renderTrendZoom(M) {
    var el = $('#trend-zoom');
    if (!el || !H.zoom) return;
    setHTML(el, H.zoom.bar(state.tzoom, 'tzoom', state.tzoom[0] > 0 || state.tzoom[1] < 1 ? esc(stamp(M.start) + ' – ' + stamp(M.end)) : ''));
  }

  function setRange(r) {
    state.range = r;
    state.tzoom = [0, 1];
    document.querySelectorAll('[data-range]').forEach(function (o) { o.setAttribute('aria-pressed', o.getAttribute('data-range') === r ? 'true' : 'false'); });
  }

  // PAST YEARS replaces the time chart, its strips, stats and table with js/pastyears.js.
  function setYearsMode(on) {
    ['#chart-wrap', '#trend-strips', '#chart-legend', '#chart-stats', '#trend-zoom', '#chart-src'].forEach(function (sel) { var el = $(sel); if (el) el.hidden = on; });
    var tv = $('#trends .table-view');
    if (tv) tv.hidden = on;
    $('#years-box').hidden = !on;
  }

  function renderYearsView() {
    var e = byId[state.chartId], box = $('#years-box');
    if (!H.pastYears || !box) return;
    $('#param-seg').hidden = true;
    setChartTitle(e.name + ' · pool elevation by calendar year (ft)');
    $('#trend-tag').textContent = 'PAST YEARS · HISTORY';
    var lv = levelsFor(e);
    renderLayerBar(null);
    var levels = lv && L ? L.levelValues(lv).filter(function (l) { return layerOn('lvl:' + l.key); }) : [];
    H.pastYears.render(box, { p: e, code: e.code, lv: lv, levels: levels, stats: layerOn('stats') }, function () { if (state.range === 'years') renderYearsView(); });
  }

  // Forecast zone right of "now" (reservoirs): a hatch pattern (one per SVG) and the zone itself.
  function fzHatch(id) {
    return '<pattern id="' + id + '" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="fz-hl" x1="0" y1="0" x2="0" y2="7"/></pattern>';
  }
  function fzZone(xn, ml, pw, mt, ph, id, label) {
    var x0 = Math.max(ml, xn), w = ml + pw - x0;
    if (w <= 0) return '';
    return '<rect class="fz-zone" x="' + x0.toFixed(1) + '" y="' + mt + '" width="' + w.toFixed(1) + '" height="' + ph + '" fill="url(#' + id + ')"/>' +
      (label && w > 80 ? '<text class="fz-label" x="' + (x0 + 5).toFixed(1) + '" y="' + (mt + 11) + '">FORECAST →</text>' : '');
  }

  // 30-yr bands, published target and level lines on the main chart (inside its clip group).
  /*
   * y range of the trend chart. data: the series and its forecast in view; refs: [{ key, label, vals, last, cls }] in
   * priority order (rule curve, governing target, temperature target, level lines, first flood band). The data come
   * first, spread to at least minSpan; a reference joins only if the range then stays within REF_SPAN × that span (the
   * data keep at least a third of the height), else it is left out -> { lo, hi, out: [{ key, label, v, cls }] }.
   */
  var REF_SPAN = 3;
  function trendScale(data, refs, minSpan) {
    var ok = function (v) { return v != null && isFinite(v); }, dv = data.filter(ok);
    if (!dv.length) refs.forEach(function (r) { dv = dv.concat(r.vals.filter(ok)); });
    if (!dv.length) return { lo: 0, hi: 1, out: [] };
    var lo = Math.min.apply(null, dv), hi = Math.max.apply(null, dv);
    if (hi - lo < (minSpan || 0)) { var c = (lo + hi) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
    var cap = REF_SPAN * (hi - lo), out = [];
    refs.forEach(function (r) {
      var v = r.vals.filter(ok);
      if (!v.length) return;
      var a = Math.min(lo, Math.min.apply(null, v)), b = Math.max(hi, Math.max.apply(null, v));
      if (b - a <= cap) { lo = a; hi = b; } else out.push({ key: r.key, label: r.label, v: r.last, cls: r.cls });
    });
    return { lo: lo, hi: hi, out: out };
  }
  // Smallest span the data are drawn over, so a flat 24 h does not turn noise into cliffs: pools 1 ft, stage 0.5 ft,
  // water temperature 2 °F, flow 10% of the level (at least 50 cfs).
  function minSpanFor(M, vals) {
    if (M.res) return 1;
    if (M.param === 'temp') return 2;
    if (M.param === 'flow') { var mx = Math.max.apply(null, vals.filter(function (v) { return v != null; }).concat([0])); return Math.max(50, 0.1 * mx); }
    return 0.5;
  }

  function layerSVG(M, x, y, ml, pw, mt, ph) {
    var out = '';
    var path = function (pts) {
      var d = '', pen = false;
      pts.forEach(function (p) { if (p[1] == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); pen = true; });
      return d;
    };
    var band = function (a, b) {
      if (!a.length || !b.length) return '';
      return 'M' + a.map(function (p) { return x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join('L') + 'L' +
        b.slice().reverse().map(function (p) { return x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join('L') + 'Z';
    };
    if (M.stats) {
      out += '<path class="an-p95" d="' + band(M.stats.statsP95, M.stats.statsP05) + '"/><path class="an-p75" d="' + band(M.stats.statsP75, M.stats.statsP25) + '"/>' +
        '<path class="an-mean" d="' + path(M.stats.statsAve) + '"/>';
    }
    if (M.target && M.target.pts.length) out += '<path class="an-target" d="' + path(M.target.pts) + '"/>';
    var lvIn = M.levels.filter(function (l) { return M.yMin == null || (l.v >= M.yMin && l.v <= M.yMax); });   // others: edge labels
    if (lvIn.length) {
      var items = lvIn.map(function (l) { return { y: y(l.v), l: l }; });
      lvIn.forEach(function (l) { out += '<line class="lvl-line lvl-' + l.key + '" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + y(l.v).toFixed(1) + '" y2="' + y(l.v).toFixed(1) + '"/>'; });
      H.teacupCore.spreadLabels(items, 12, mt + 10, mt + ph - 2).forEach(function (it) {
        out += '<text class="lvl-lab" x="' + (ml + 6) + '" y="' + (it.ly - 3).toFixed(1) + '">' + esc(it.l.label) + ' ' + fmt(it.l.v, 1) + '</text>';
      });
    }
    return out;
  }

  // Toggle chips: "On chart" (reservoirs) and "Below chart" (strips).
  function renderLayerBar(M) {
    var el = $('#trend-layers');
    if (!el || !L) return;
    var e = M ? M.e : byId[state.chartId], h = '';
    // off = reason the layer has no data here: shown greyed out and struck through, not clickable.
    var chip = function (it, label, off) {
      return '<button type="button" class="chip small tl-chip' + (off ? ' tl-na' : '') + '" data-layer="' + esc(it.key) + '" aria-pressed="' + (!off && L.isOn(it)) + '"' +
        (off ? ' disabled title="' + esc(off) + '" aria-label="' + esc(label + ': ' + off) + '"' : '') + '>' + esc(label) + '</button>';
    };
    if (e.kind === 'reservoir') {
      var lv = levelsFor(e), have = lv ? L.levelValues(lv).map(function (l) { return l.key; }) : null;
      // Every layer is listed; ones this dam does not publish are greyed out (known once its levels load).
      var items = L.CHART_TOGGLES.filter(function (it) { return state.range !== 'years' || (it.key !== 'rule' && it.key !== 'target'); });
      var offWhy = function (it) {
        if (!lv) return null;
        if (it.key === 'target') return (L.targetFor(e.code, lv) && H.levels.pick(lv, L.targetFor(e.code, lv).id, Date.now())) ? null : 'No injunction or interim-operations elevation target is published in CWMS for ' + e.name + '.';
        if (it.key === 'stats') return H.levels.pick(lv, H.levels.IDS.statsAve, Date.now()) ? null : 'No 30-yr statistics are published in CWMS for ' + e.name + '.';
        if (it.level) return have.indexOf(it.level) >= 0 ? null : it.label + ' is not published in CWMS for ' + e.name + '.';
        return null;
      };
      h += '<div class="tl-group" role="group" aria-label="Layers on the chart"><span class="tl-h">On chart</span>' +
        items.map(function (it) { return chip(it, it.label, offWhy(it)); }).join('') + (have ? '' : '<span class="na loading tl-note">loading level lines…</span>') + '</div>';
    }
    if (state.range !== 'years') {
      var defs = L.stripsFor(e, M ? M.param : null);
      h += '<div class="tl-group" role="group" aria-label="Charts below"><span class="tl-h">Below chart</span>' +
        defs.map(function (d) { var sd = M ? stripData(e, d, M) : null; return chip(stripItem(e, d), d.label, sd ? (sd.static || null) : L.unavailable(e, d.key)); }).join('') + '</div>';
    }
    setHTML(el, h);
  }

  // Strips: each enabled quantity as its own small chart on the main chart's time axis.
  // Strip data for the current point and range (cached; fetched once, re-rendered when it lands).
  // Fetched for every offered strip, on or off, so unavailable ones can be greyed out before a click.
  function stripData(e, def, M) {
    var ck = e.id + '|' + def.key + '|' + state.range, sd = state.strips[ck];
    if (L.unavailable(e, def.key)) return { empty: true, lines: [], static: L.unavailable(e, def.key) };
    if (!sd || (!sd.loading && !sd.refreshing && Date.now() - sd.at > 10 * 60 * 1000)) {
      // Refresh in the background: keep the current lines on screen until the new ones land.
      state.strips[ck] = sd = sd && !sd.error ? Object.assign({}, sd, { refreshing: true }) : { loading: true };
      L.load(e, def.key, M.fullStart, Math.min(M.fullEnd, Date.now()), e.kind === 'reservoir' ? projData(e) : null, M.fz ? M.fz.to : null).then(function (r) {
        r.at = Date.now(); state.strips[ck] = r;
        if (state.geom && state.geom.M.e === e) { renderLayerBar(state.geom.M); renderStrips(); }
      });
    }
    return sd;
  }
  // Reason a strip is unavailable now (known in advance, or fetched and empty), or null.
  function stripOff(sd) { return sd && !sd.loading && sd.empty ? sd.static || (sd.error ? 'Unavailable: ' + sd.error : 'Not reported for this window' + (sd.src ? ' (' + sd.src + ')' : '') + '.') : null; }

  function renderStrips() {
    var box = $('#trend-strips'), g = state.geom;
    if (!box || !L) return;
    if (state.range === 'years' || !g) { box.innerHTML = ''; return; }
    var M = g.M, e = M.e;
    // Strips known not to exist here are left out; one whose data failed or came back empty stays, with the reason.
    var defs = L.stripsFor(e, M.param).filter(function (d) { var sd = stripData(e, d, M); return L.isOn(stripItem(e, d)) && !(sd && sd.static); });
    state.stripView = []; state.ovView = [];
    if (!state.hover) setTimeout(function () { if (!state.hover) hideCross(); }, 0);   // the resting "now" cursor after a redraw
    setHTML(box, defs.filter(function (d) { return !trOv[d.key]; }).map(function (def) { return stripHTML(def, stripData(e, def, M), g); }).join(''));
    renderOverlays(defs.filter(function (d) { return trOv[d.key]; }), g);
  }

  // Strips pushed onto the main chart: bars along the bottom third on their own scale (rain), lines on a
  // right-hand scale (flows and the rest). Each keeps its strip colours; the chart heading lists them with "detach".
  function renderOverlays(defs, g) {
    var gv = $('#chart-ov'), ga = $('#chart-ov-ax'), keysEl = $('#chart-ovkeys'), M = g.M;
    var x = function (t) { return g.ml + ((t - M.start) / (M.end - M.start)) * g.pw; }, bottom = g.mt + g.ph, right = g.ml + g.pw - 4;
    var body = '', ax = '', keys = '', firstLine = true;
    defs.forEach(function (def) {
      var sd = stripData(M.e, def, M);
      keys += '<span class="ov-key"><b>' + esc(def.label) + '</b> <span class="st-unit">' + esc(def.unit) + '</span>' +
        (sd.lines && sd.lines.length ? sd.lines.filter(function (l) { return !l.fc; }).map(function (l) { return '<i class="' + l.cls + '" title="' + esc(l.label) + '"></i>'; }).join('') : '') +
        ' <button type="button" class="py-move" data-trdown="' + def.key + '" title="Move ' + esc(def.label.toLowerCase()) + ' back to its own strip">⤓ detach</button></span>';
      if (!sd.lines || sd.loading || sd.empty) return;
      state.ovView.push({ def: def, sd: sd });
      var vals = [];
      sd.lines.forEach(function (l) { l.t.forEach(function (t, i) { if (t >= M.start && t <= M.end) vals.push(l.v[i]); }); });
      if (!vals.length) return;
      var bars = sd.lines.some(function (l) { return l.bars; });
      if (bars) {
        var top = Math.max.apply(null, vals) || 0.01, bh = g.ph * 0.34, yb = function (v) { return bottom - (v / top) * bh; };
        sd.lines.forEach(function (l) {
          var i0 = Math.max(0, lastIndexBefore(M.start, l.t)), i1 = Math.min(l.t.length - 1, lastIndexBefore(M.end, l.t) + 1), d = '', bstep = l.t.length > 1 ? l.t[1] - l.t[0] : HOUR;
          for (var b = i0; b <= i1; b++) {
            if (!(l.v[b] > 0)) continue;
            var xa = x(l.t[b] - bstep), xb = x(l.t[b]), bw = Math.max(0.8, xb - xa - (xb - xa > 3 ? 1 : 0));
            d += 'M' + xa.toFixed(1) + ' ' + bottom.toFixed(1) + 'V' + Math.min(bottom - 0.8, yb(l.v[b])).toFixed(1) + 'h' + bw.toFixed(1) + 'V' + bottom.toFixed(1) + 'Z';
          }
          body += '<path class="st-bars ov-bars ' + l.cls + '" d="' + d + '"/>';
        });
        ax += '<text class="py-ax-r" x="' + (g.ml + 4) + '" y="' + (bottom - bh - 3).toFixed(1) + '" text-anchor="start">' + (def.key === 'precip' ? 'rain' : esc(def.label.toLowerCase())) + ', top ' + fmt(top, def.dec) + ' ' + esc(def.unit) + '</text>';
        return;
      }
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), pad = (hi - lo || Math.abs(hi) * 0.05 || 1) * 0.1;
      lo -= pad; hi += pad;
      var yl = function (v) { return g.mt + (1 - (v - lo) / (hi - lo)) * g.ph; };
      sd.lines.forEach(function (l) {
        var i0 = Math.max(0, lastIndexBefore(M.start, l.t)), i1 = Math.min(l.t.length - 1, lastIndexBefore(M.end, l.t) + 1), d = '', step = Math.max(1, Math.ceil((i1 - i0 + 1) / 700));
        for (var i = i0; i <= i1; i += step) d += (d ? 'L' : 'M') + x(l.t[i]).toFixed(1) + ' ' + yl(l.v[i]).toFixed(1);
        body += '<path class="st-line ov-line ' + l.cls + '" d="' + d + '"/>';
      });
      if (firstLine) {   // right-hand scale for the first line overlay; later ones state their range
        var nt = niceTicks(lo, hi, 4), dd = nt.step < 1 ? (nt.step < 0.1 ? 2 : 1) : 0;
        nt.ticks.forEach(function (v) { if (v > lo && v < hi) ax += '<text class="py-ax-r" x="' + right + '" y="' + (yl(v) - 3).toFixed(1) + '" text-anchor="end">' + fmt(v, dd) + ' ' + esc(def.unit) + '</text>'; });
        firstLine = false;
      } else ax += '<text class="py-ax-r" x="' + right + '" y="' + (g.mt + 12) + '" text-anchor="end">' + esc(def.label.toLowerCase()) + ' ' + fmt(lo + pad, def.dec) + '–' + fmt(hi - pad, def.dec) + ' ' + esc(def.unit) + '</text>';
    });
    if (gv) gv.innerHTML = body;
    if (ga) ga.innerHTML = ax;
    if (keysEl) keysEl.innerHTML = keys;
  }

  // One line under each strip with the numbers that matter now (the source is on the strip title's tooltip
  // and on the Sources page): latest inflow/outflow, or rain in the last 4 h / 24 h and the next 24 h.
  // How the forecast moved (js/fcstghost.js): yesterday's rain forecast as faint bars behind today's, and the previous
  // NWRFC inflow run dashed beside the current one; sd.vtag is the short tag for the strip's summary.
  function withVintage(def, sd, M) {
    var G = H.fcstGhost, e = M.e, now = Date.now();
    if (!G || !sd || !sd.lines || !sd.lines.length || e.kind !== 'reservoir' || !M.fz) return sd;
    if (def.key === 'precip') {
      var gh = G.rainGhost(e.code, Math.max(now, M.start), M.end, now);
      var cur = sd.lines.filter(function (l) { return l.bars && !l.ghost; }), ser = { t: [], p: [] };
      cur.forEach(function (l) { ser.t = ser.t.concat(l.t); ser.p = ser.p.concat(l.v); });
      var rd = G.rainDelta([e.code], (function () { var o = {}; o[e.code] = ser; return o; })(), 24, null, now), tag = G.rainTag(rd, 'was');
      if (!gh && !tag) return sd;
      return Object.assign({}, sd, { lines: (gh ? [{ label: 'Yesterday’s forecast', t: gh.t, v: gh.v, cls: 'st-a st-ghost', bars: true, fc: true, ghost: true }] : []).concat(sd.lines),
        vtag: tag, vtip: rd ? 'The rain forecast for the next 24 h changed: ' + fmt(rd.was, 2) + ' in in the forecast issued ' + stamp(rd.at) + ', ' + fmt(rd.now, 2) + ' in now. Faint bars: that earlier forecast.' : '' });
    }
    if (def.key === 'flows') {
      var nw = sd.lines.filter(function (l) { return l.fc && /NWRFC/.test(l.label); })[0], ip = nw ? G.inflowPrev(e.code) : null;
      if (!ip) return sd;
      var it = G.inflowTag(ip);
      return Object.assign({}, sd, { lines: sd.lines.concat([{ label: 'Previous run (NWRFC)', t: ip.prev.t, v: ip.prev.v, cls: 'st-in st-fcl st-ghostl', fc: true, ghost: true, issued: ip.prevIssued }]),
        vtag: it, vtip: it ? 'Peak over the hours both runs cover: ' + fmt(ip.prevPeak) + ' → ' + fmt(ip.prevPeak + ip.d) + ' cfs (issued ' + stamp(ip.prevIssued) + ' → ' + stamp(ip.issued) + ')' : '' });
    }
    return sd;
  }
  function stripSummary(def, sd) {
    if (!sd || !sd.lines || !sd.lines.length) return '';
    var now = Date.now(), obs = sd.lines.filter(function (l) { return !l.fc; }), fc = sd.lines.filter(function (l) { return l.fc && !l.ghost; });
    var sum = function (l, a, b) { var x = 0, n = 0; for (var i = 0; i < l.t.length; i++) if (l.t[i] > a && l.t[i] <= b) { x += l.v[i]; n++; } return n ? x : null; };
    var cell = function (lab, val) { return '<span class="st-sv"><span class="st-sl">' + esc(lab) + '</span> <b class="mono">' + val + '</b></span>'; };
    if (def.key === 'precip') {
      var p = obs[0], f = fc[0], out = [];
      if (p) { var s4 = sum(p, now - 4 * HOUR, now), s24 = sum(p, now - 24 * HOUR, now); out.push(cell('Last 4 h', s4 == null ? '—' : fmt(s4, 2) + ' in'), cell('Last 24 h', s24 == null ? '—' : fmt(s24, 2) + ' in')); }
      if (f) { var n24 = sum(f, now, now + 24 * HOUR); if (n24 != null) out.push(cell('Next 24 h', fmt(n24, 2) + ' in') + (sd.vtag ? ' <span class="vt-tag" title="' + esc(sd.vtip || '') + '">' + esc(sd.vtag) + '</span>' : '')); }
      return out.join('');
    }
    var cells = obs.map(function (l) {
      var i = l.t.length - 1;
      while (i >= 0 && l.v[i] == null) i--;   // a gap at the end (dropped readings): the last real value
      return i < 0 ? '' : cell(l.label.replace(/^Computed inflow$/, 'Inflow'), fmt(l.v[i], def.dec) + ' ' + esc(def.unit) + ' <span class="st-at">' + esc(fmtClock.format(l.t[i]).replace(/^24/, '00').slice(0, 5)) + '</span>' + ageChip(l.t[i]));
    }).join('');
    if (def.key === 'flows') {   // net = latest inflow − latest outflow (+ filling, − drafting)
      var lo = obs.filter(function (l) { return l.cls === 'st-out'; })[0], li = obs.filter(function (l) { return l.cls === 'st-in'; })[0];
      if (lo && li && lo.t.length && li.t.length) {
        var nt = li.v[li.v.length - 1] - lo.v[lo.v.length - 1];
        var oldest = Math.min(li.t[li.t.length - 1], lo.t[lo.t.length - 1]);
        cells += '<span class="st-sv st-net ' + (nt > 0 ? 'up' : nt < 0 ? 'dn' : '') + (isStale(oldest) ? ' is-stale' : '') + '" title="Latest inflow − latest outflow; × 1.98 = ac-ft/day"><span class="st-sl">Net</span> <b class="mono">' + signed(nt, 0) + ' cfs</b> <span class="st-at">' + signed(nt * 1.9835, 0) + ' ac-ft/d · ' + (nt > 0 ? 'filling' : nt < 0 ? 'drafting' : 'balanced') + '</span>' + ageChip(oldest) + '</span>';
      }
    }
    if (def.key === 'flows') {   // NWRFC inflow forecast: mean of the next 7 days (the forecast's own 6-hourly points)
      var ce = state.geom && state.geom.M && state.geom.M.e, pf = ce && state.ifc && state.ifc.projects && state.ifc.projects[ce.code];
      if (pf && pf.t && pf.t.length) {
        var now7 = Date.now(), s7 = 0, n7 = 0;
        pf.t.forEach(function (t, i) { if (t >= now7 && t <= now7 + 7 * DAY && pf.v[i] != null) { s7 += pf.v[i]; n7++; } });
        if (n7) cells += '<span class="st-sv st-fc7" title="' + esc('Mean of the NWRFC inflow forecast over the next 7 days (' + n7 + ' points), issued ' + stamp(pf.issued)) + '"><span class="st-sl">NWRFC 7 d mean</span> <b class="mono">' + fmt(Math.round(s7 / n7 / 10) * 10, 0) + ' cfs</b></span>';
      }
    }
    if (sd.vtag) cells += ' <span class="vt-tag" title="' + esc(sd.vtip || '') + '">' + esc(sd.vtag) + '</span>';
    return cells;
  }

  function stripHTML(def, sd, g) {
    var M = g.M, unit = esc(def.unit);
    sd = withVintage(def, sd, M);
    var tfs = def.key === 'flows' && M.tf && sd.lines ? tfAnchor(M.tf.raw || M.tf, lastPt(sd.lines.filter(function (l) { return l.cls === 'st-in' && !l.fc; })[0])) : null;
    if (tfs) sd = Object.assign({}, sd, { lines: sd.lines.concat([{ label: 'Trend inflow', t: tfs.t, v: tfs.v, lo: tfs.lo, hi: tfs.hi, cls: 'st-trend', fc: true, trend: true }]),
      src: (sd.src || '') + '; short dashes: trend inflow (recent rise + rain fallen), to +' + M.tf.horizon + ' h, ' + TF_TIP });
    if (def.key === 'flows' && M.long && sd.lines && M.e.kind === 'reservoir') {
      var dl = projData(M.e) || {};
      sd = Object.assign({}, sd, { lines: sd.lines.map(function (l) { if (l.fc) return l; var lv = l.cls === 'st-out' ? dl.out : dl.inflow, r = withLive(l, lv); return r === l ? l : Object.assign({}, l, { t: r.t, v: r.v }); }) });
    }
    // Each line's newest reading, so a series that reports later (hourly vs 15-min) is visible as such.
    var lastOf = function (l) { if (l.fc || !l.t.length) return ''; var li = l.t.length - 1; while (li > 0 && l.v[li] == null) li--; var lt = l.t[li];
      if (l.usgsFrom && lt >= l.usgsFrom) return ' <span class="st-last mono" title="USACE outflow stopped at ' + esc(stamp(l.cwmsLast)) + '; continued from the USGS gage below the dam">' + esc(fmtClock.format(lt).replace(/^24/, '00').slice(0, 5)) + ' · USGS gage</span>'; return ' <span class="st-last mono" title="Newest reading of this series">' + esc(fmtClock.format(lt).replace(/^24/, '00').slice(0, 5)) + '</span>' + ageChip(lt); };
    // Forecast lines name their issue time and link to the forecaster's page.
    var keyLabel = function (l) {
      if (!l.fc || !l.issued) return esc(l.label);
      if (/NWRFC/.test(l.label) && !l.ghost) return '<span title="' + esc('NW River Forecast Center inflow forecast, issued ' + stamp(l.issued)) + '">NWRFC forecast <span class="st-at">issued ' + esc(fmtClock.format(l.issued).replace(/^24/, '00').slice(0, 5)) + '</span></span>';
      return '<span title="' + esc(l.label.replace(/\)$/, ', issued ' + stamp(l.issued) + ')')) + '">' + esc(l.label.replace(/\s*\(.*\)\s*$/, '')) + '</span>';
    };
    var keys = sd.lines && sd.lines.length ? sd.lines.map(function (l) { return '<span class="st-key">' + (sd.lines.length > 1 ? '<i class="' + l.cls + '"></i>' + keyLabel(l) : '<span class="st-lab-1">latest</span>') + lastOf(l) + '</span>'; }).join('') : '';
    // Temperature target band (dashed): its key, linking the source documents (js/temptargets.js srcLinks).
    var tb = sd.band && sd.band.srcLinks && sd.band.srcLinks.length && H.cite ? sd.band : null;
    if (tb) keys += '<span class="st-key" title="' + esc(tb.src || '') + '"><i class="st-tgt"></i>target' + (tb.metric ? ' (' + esc(tb.metric) + ')' : '') + ' · ' + H.cite.links(tb.srcLinks) + '</span>';
    var note = sd.note ? '<span class="na st-note">' + esc(sd.note) + '</span>' : '';
    var hint = def.key === 'precip' && M.e.kind === 'reservoir' && H.runoff ? '<span class="st-hint">drag across the bars: rain total, volume, pool rise</span>' : '';
    var head = '<div class="st-head"><b' + (sd.src ? ' title="Source: ' + esc(sd.src) + '"' : '') + '>' + esc(def.label) + '</b> <span class="st-unit">' + unit + '</span>' + keys + note + hint + '<button type="button" class="py-move st-up" data-trup="' + def.key + '" title="Draw ' + esc(def.label.toLowerCase()) + ' on the chart above">⤒ onto chart</button><span class="st-read mono"></span></div>';
    var wrap = function (inner, src, extra) { var sm = stripSummary(def, sd); return '<div class="strip" data-strip="' + def.key + '">' + head + inner + (sm ? '<p class="st-sum">' + sm + '</p>' : '') + (extra || '') + '</div>'; };
    if (sd.loading) return wrap('<p class="na loading st-msg">loading…</p>');
    if (sd.empty) return wrap(sd.error
      ? '<p class="st-msg st-err">Couldn’t load ' + esc(def.label.toLowerCase()) + ': ' + esc(sd.error) + '. <button type="button" class="py-move" data-strip-retry="' + def.key + '">Retry</button></p>'
      : '<p class="na st-msg">not reported for this window</p>', sd.src);
    var vals = [];
    sd.lines.forEach(function (l) { l.t.forEach(function (t, i) { if (t >= M.start && t <= M.end && l.v[i] != null) vals.push(l.v[i]); }); });
    if (!vals.length) return wrap('<p class="na st-msg">no readings in this window</p>', sd.src);
    if (def.ref) vals.push(def.ref);
    var band = sd.band && sd.band.segs ? sd.band.segs.filter(function (b) { return b.t1 > M.start && b.t0 < M.end; }) : [];
    band.forEach(function (b) { if (b.lo != null) vals.push(b.lo); if (b.hi != null) vals.push(b.hi); });
    var bars = sd.lines.some(function (l) { return l.bars; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (bars) { lo = 0; hi = Math.max(hi, 0.02); }   // rain bars stand on zero
    var pad = (hi - lo || Math.abs(hi) * 0.05 || 1) * 0.12;
    var nt = niceTicks(bars ? 0 : lo - pad, hi + pad, 3), yMin = bars ? 0 : Math.min(nt.ticks[0], lo - pad), yMax = Math.max(nt.ticks[nt.ticks.length - 1], hi + pad);
    var Hs = 104, mt = 6, mb = 24, ph = Hs - mt - mb, W = g.W, ml = g.ml, pw = g.pw;
    var x = function (t) { return ml + ((t - M.start) / (M.end - M.start)) * pw; }, y = function (v) { return mt + (1 - (v - yMin) / (yMax - yMin)) * ph; };
    var dec = nt.step < 1 ? (nt.step < 0.1 ? 2 : 1) : 0;
    var svg = '<svg class="st-svg" viewBox="0 0 ' + W + ' ' + Hs + '" width="100%" height="' + Hs + '" aria-hidden="true"><defs><clipPath id="st-clip-' + def.key + '"><rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '"/></clipPath>' +
      (M.fz ? fzHatch('st-hatch-' + def.key) : '') + '</defs><g class="axis">';
    // The strip shares the main chart's left margin; labels too wide for it go just inside the plot.
    var inside = nt.ticks.some(function (v) { return 6.6 * fmt(v, dec).length + 12 > ml; });
    nt.ticks.forEach(function (v) {
      if (v < yMin || v > yMax) return;
      svg += '<line x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/>' + (inside
        ? (y(v) - mt < 11 ? '' : '<text class="st-yin" x="' + (ml + 4) + '" y="' + (y(v) - 3).toFixed(1) + '">' + fmt(v, dec) + '</text>')   // above its line; none at the very top
        : '<text x="' + (ml - 8) + '" y="' + (y(v) + 3.5).toFixed(1) + '" text-anchor="end">' + fmt(v, dec) + '</text>');
    });
    (g.xl || []).forEach(function (o) {
      if (o.x < ml || o.x > ml + pw) return;
      svg += '<line class="st-xg" x1="' + o.x + '" x2="' + o.x + '" y1="' + mt + '" y2="' + (mt + ph) + '"/><line class="st-xt" x1="' + o.x + '" x2="' + o.x + '" y1="' + (mt + ph) + '" y2="' + (mt + ph + 3) + '"/>' +
        '<text class="st-xl" x="' + o.x + '" y="' + (Hs - 7) + '" text-anchor="middle">' + o.lab + '</text>';
    });
    svg += '<line class="st-xaxis" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + (mt + ph) + '" y2="' + (mt + ph) + '"/>';
    svg += '</g><g clip-path="url(#st-clip-' + def.key + ')">';
    var xn = x(M.now), fzOn = M.fz && M.end > M.now;
    // Missing hours: from the newest observed reading to now, when it is stale — hatched amber with its age.
    var obsLast = null, staleNames = [];
    sd.lines.forEach(function (l) {
      if (l.fc || !l.t.length) return;
      var lt = l.t[l.t.length - 1];
      if (isStale(lt)) { staleNames.push(l.label.replace(/^Computed inflow$/, 'inflow').toLowerCase()); if (obsLast == null || lt < obsLast) obsLast = lt; }
    });
    if (obsLast != null && M.end > obsLast) {
      var g0 = Math.max(ml, x(obsLast)), g1 = Math.min(ml + pw, x(Math.min(Date.now(), M.end)));
      if (g1 - g0 > 4) svg += '<g class="st-gap"><rect x="' + g0.toFixed(1) + '" y="' + mt + '" width="' + (g1 - g0).toFixed(1) + '" height="' + ph + '"/>' +
        (g1 - g0 > 64 ? '<text x="' + ((g0 + g1) / 2).toFixed(1) + '" y="' + (mt + ph / 2 - 2).toFixed(1) + '" text-anchor="middle">no new ' + (staleNames.length && staleNames.length < sd.lines.filter(function (l) { return !l.fc; }).length ? esc(staleNames.join(', ')) : 'data') + '</text><text x="' + ((g0 + g1) / 2).toFixed(1) + '" y="' + (mt + ph / 2 + 11).toFixed(1) + '" text-anchor="middle">' + ageText(obsLast) + '</text>' : '') + '</g>';
    }
    if (fzOn) svg += fzZone(xn, ml, pw, mt, ph, 'st-hatch-' + def.key, false);
    if (def.ref) svg += '<line class="st-ref" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + y(def.ref).toFixed(1) + '" y2="' + y(def.ref).toFixed(1) + '"/><text class="st-ref-lab" x="' + (ml + pw - 4) + '" y="' + (y(def.ref) - mt < 12 ? y(def.ref) + 11 : y(def.ref) - 3).toFixed(1) + '" text-anchor="end">' + esc(def.refLabel) + '</text>';
    // Temperature target band: lo / hi dashed, one step per day (js/layers.js tempBand).
    band.forEach(function (b) {
      var xa = x(Math.max(b.t0, M.start)).toFixed(1), xb = x(Math.min(b.t1, M.end)).toFixed(1);
      [b.lo, b.hi].forEach(function (v) { if (v != null) svg += '<line class="st-tband" x1="' + xa + '" x2="' + xb + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '"/>'; });
    });
    sd.lines.forEach(function (l) {
      var i0 = Math.max(0, lastIndexBefore(M.start, l.t)), i1 = Math.min(l.t.length - 1, lastIndexBefore(M.end, l.t) + 1), d = '';
      if (l.bars) {
        // One bar per value, spanning the hour (or day) it totals: (t − step, t].
        var bstep = l.t.length > 1 ? l.t[1] - l.t[0] : HOUR, y0 = y(0);
        for (var b = i0; b <= i1; b++) {
          if (!(l.v[b] > 0)) continue;
          var xa = x(l.t[b] - bstep), xb = x(l.t[b]), bw = Math.max(0.8, xb - xa - (xb - xa > 3 ? 1 : 0));
          d += 'M' + xa.toFixed(1) + ' ' + y0.toFixed(1) + 'V' + Math.min(y0 - 0.8, y(l.v[b])).toFixed(1) + 'h' + bw.toFixed(1) + 'V' + y0.toFixed(1) + 'Z';
        }
        svg += '<path class="st-bars ' + l.cls + '" d="' + d + '"/>';
        return;
      }
      if (l.trend) { svg += tfPath(l, x, y, 'trend'); return; }
      var step = Math.max(1, Math.ceil((i1 - i0 + 1) / 700));
      // A null value (an impossible reading dropped by js/layers.js) breaks the line: a gap, not a dip.
      for (var i = i0, pen = false; i <= i1; i += step) { if (l.v[i] == null) { pen = false; continue; } d += (pen ? 'L' : 'M') + x(l.t[i]).toFixed(1) + ' ' + y(l.v[i]).toFixed(1); pen = true; }
      svg += '<path class="st-line ' + l.cls + '" d="' + d + '"/>';
    });
    var extra = '';
    if (def.key === 'precip' && M.e.kind === 'reservoir') {
      // Drag selection (rain total → volume → runoff → pool rise); kept across refreshes until cleared.
      var ps = prSel && prSel.id === M.e.id ? prSel : null, sa = ps ? Math.max(ml, x(ps.a)) : 0, sb = ps ? Math.min(ml + pw, x(ps.b)) : 0;
      svg += '<rect class="pr-sel" y="' + mt + '" height="' + ph + '" x="' + sa.toFixed(1) + '" width="' + Math.max(0, sb - sa).toFixed(1) + '"' + (ps && sb > sa ? '' : ' style="display:none"') + '/>';
      if (ps) extra = prSummaryHTML(M.e, sd, M, W, x);
    }
    svg += '</g>';
    if (fzOn && xn >= ml && xn <= ml + pw) svg += '<line class="st-now" x1="' + xn.toFixed(1) + '" x2="' + xn.toFixed(1) + '" y1="' + mt + '" y2="' + (mt + ph) + '"/>';
    svg += '<line class="st-cursor" y1="' + mt + '" y2="' + (mt + ph) + '" style="display:none"/><g class="st-dots"></g>' + curTSVG(null, Hs - 7) + '</svg>';
    state.stripView.push({ def: def, sd: sd, y: y, mt: mt, ph: ph });
    return wrap(svg, sd.src, extra);
  }

  // Cursor + "value at cursor" readout on every strip (t = null hides them). In the forecast zone
  // only the forecast lines are read out (and before "now" only the observed ones).
  // Values of a strip's lines at time t: [{ lab, val }]. Forecast lines ahead of now, observed ones before.
  function stripVals(view, t, g) {
    var tol = Math.max(2 * HOUR, (g.M.end - g.M.start) / 150), ahead = !!g.M.fz && t > g.M.now;
    var lines = view.sd.lines.filter(function (l) { return !l.ghost && (ahead ? l.fc : !l.fc); });
    if (!lines.length) return [{ lab: '', val: ahead ? 'no forecast' : '—' }];
    var bseg = view.sd.band && view.sd.band.segs ? view.sd.band.segs.filter(function (b) { return b.t0 <= t && t < b.t1; })[0] : null;
    var tgt = bseg ? [{ lab: 'Target', val: bandText(bseg.lo, bseg.hi) + ' ' + view.def.unit }] : [];
    return lines.map(function (l) {
      var v = null, vt = t;
      if (l.fc && !l.bars) v = H.interpolate(l, t);   // forecast lines (~6-hourly) read linearly between their points
      else {
        var i = lastIndexBefore(t, l.t);
        if (i < 0) i = 0;
        if (i < l.t.length - 1 && Math.abs(l.t[i + 1] - t) < Math.abs(l.t[i] - t)) i++;
        if (Math.abs(l.t[i] - t) <= Math.max(tol, 36 * HOUR * (l.t.length > 1 && l.t[1] - l.t[0] >= 20 * HOUR ? 1 : 0))) { v = l.v[i]; vt = l.t[i]; }
      }
      // Flows: short series name (Outflow / Inflow) as a muted label; precipitation: the value only.
      var lab = view.def.key === 'precip' ? '' : l.label.replace(/^Computed inflow/, 'Inflow').replace(/\s*forecast.*$/i, '').replace(/\s*\(.*\)\s*$/, '');
      return { lab: lab, val: v != null ? fmt(v, view.def.dec) + ' ' + view.def.unit : '—', line: l, v: v, t: vt };
    }).concat(tgt);
  }

  // Strip hover dots: one per line at the cursor (rain: the bar is outlined), its value beside it; the unit once.
  function stripDots(dg, view, vals, g) {
    var items = vals.filter(function (v) { return v.line && v.v != null; }).map(function (v) {
      var x = g.ml + ((v.t - g.M.start) / (g.M.end - g.M.start)) * g.pw, yy = view.y(v.line.bars ? Math.max(v.v, 0) : v.v);
      var io = view.def.key === 'flows' ? (/inflow/i.test(v.line.label) ? ' cfs in' : /outflow/i.test(v.line.label) ? ' cfs out' : '') : '';
      return { y: yy + 3.5, cy: yy, x: x, v: v, txt: fmt(v.v, view.def.dec) + io, io: !!io };
    }).filter(function (it) { return it.x >= g.ml - 1 && it.x <= g.ml + g.pw + 1 && !(it.v.line.bars && !(it.v.v > 0)); });
    var plain = items.filter(function (it) { return !it.io; });   // unit once, on the top label ("cfs in" / "cfs out" carry their own)
    if (plain.length) plain.slice().sort(function (a, b) { return a.cy - b.cy; })[0].txt += ' ' + view.def.unit;
    H.teacupCore.spreadLabels(items, 13, view.mt + 9, view.mt + view.ph + 2);
    var h = items.map(function (it) {
      var l = it.v.line, w = it.txt.length * 6.6, left = it.x + 9 + w > g.ml + g.pw, mark;
      if (l.bars) {
        var step = l.t.length > 1 ? l.t[1] - l.t[0] : HOUR, xa = g.ml + ((it.v.t - step - g.M.start) / (g.M.end - g.M.start)) * g.pw;
        mark = '<rect class="st-bar-hi ' + l.cls + '" x="' + xa.toFixed(1) + '" y="' + it.cy.toFixed(1) + '" width="' + Math.max(1.5, it.x - xa).toFixed(1) + '" height="' + Math.max(1, view.y(0) - it.cy).toFixed(1) + '"/>';
      } else mark = '<circle class="st-hd ' + l.cls + '" cx="' + it.x.toFixed(1) + '" cy="' + it.cy.toFixed(1) + '" r="3.5"/>';
      return mark + '<text class="st-hl ' + l.cls + '" x="' + (left ? it.x - 9 : it.x + 9).toFixed(1) + '" y="' + it.ly.toFixed(1) + '"' + (left ? ' text-anchor="end"' : '') + '>' + esc(it.txt) + '</text>';
    }).join('');
    if (dg.__h !== h) { dg.innerHTML = h; dg.__h = h; }
  }
  function syncStrips(t, rest) {
    var g = state.geom, box = $('#trend-strips');
    if (!box || !g || !state.stripView) return;
    var x = g.ml + ((t - g.M.start) / (g.M.end - g.M.start)) * g.pw;
    box.querySelectorAll('.strip').forEach(function (el) {
      var view = state.stripView.filter(function (v) { return v.def.key === el.getAttribute('data-strip'); })[0], cur = el.querySelector('.st-cursor'), rd = el.querySelector('.st-read');
      if (!view || !cur || !rd) return;
      var ct = el.querySelector('.cur-t'); if (ct) { ct.style.display = ''; placeCurT(ct, x, t); ct.classList.toggle('rest', !!rest); }   // cursor time on every chart's axis (dimmer at rest)
      cur.classList.toggle('rest', !!rest);
      var dg = el.querySelector('.st-dots');
      if (t == null) { cur.style.display = 'none'; rd.textContent = ''; if (dg) { dg.innerHTML = ''; dg.__h = ''; } return; }
      cur.setAttribute('x1', x.toFixed(1)); cur.setAttribute('x2', x.toFixed(1)); cur.style.display = '';
      var vals = stripVals(view, t, g);
      if (dg) stripDots(dg, view, vals, g);
      // The box only for what no dot shows (a temperature target band); values are by their dots, net is in the chart's box.
      rd.innerHTML = vals.filter(function (v) { return v.lab === 'Target'; }).map(function (v) { return (v.lab ? '<span class="rd-lab">' + esc(v.lab) + '</span> ' : '') + '<b>' + esc(v.val) + '</b>'; }).join('<br>');
      var sv = el.querySelector('.st-svg');   // a box beside the cursor at the top of the plot, like the main chart's
      if (sv) {
        var sr = sv.getBoundingClientRect(), er = el.getBoundingClientRect(), k = sr.width / g.W, px = (sr.left - er.left) + x * k;
        rd.style.top = Math.round(sr.top - er.top + 4) + 'px';
        rd.style.right = 'auto';
        var w = rd.offsetWidth, left = px - w - 12;   // left of the cursor: the dot labels sit on its right
        if (left < 4) left = px + 12;
        rd.style.left = Math.max(4, Math.round(left)) + 'px';
      }
    });
  }

  // ---- Basin rain selection: drag across the precipitation strip ---------------------------------
  // Shows the basin-mean rain in the span, its volume on the basin, the estimated runoff into the pool
  // (empirical runoff ratio, js/runoff.js) and the pool rise that would cause at today's pool.

  var prSel = null;                 // { id, a, b } (ms); survives the 3-minute refresh until cleared
  var prRatio = {}, prRating = {};  // per project code

  function prRatioFor(e) {
    var c = prRatio[e.code];
    if (!c || (!c.loading && Date.now() - c.at > 6 * HOUR)) {
      prRatio[e.code] = c = c && !c.loading ? c : { loading: true };
      H.runoff.loadRatio(e).then(function (r) { prRatio[e.code] = r; renderStrips(); });
    }
    return c;
  }

  function prRatingFor(e) {
    if (e.code === 'DEX') return { none: 'Dexter publishes no elevation–storage rating' };
    if (!H.ratings) return { none: 'ratings not loaded' };
    var c = prRating[e.code];
    if (c) return c;
    prRating[e.code] = c = { loading: true };
    var def = H.ratings.cwmsDefs('storage', e.code)[0];
    H.ratings.load(def).then(function (en) {
      var d = en.data;
      if (d.kind !== '1d') throw new Error('unexpected rating shape');
      prRating[e.code] = { xs: d.xs, ys: d.ys, id: def.id };
    }).catch(function (err) { prRating[e.code] = { error: err.message || 'failed', at: Date.now() }; }).then(renderStrips);
    return c;
  }

  function prSummaryHTML(e, sd, M, W, x) {
    var Rn = H.runoff, b = H.weather && H.weather.BASINS[e.code];
    if (!Rn || !b) return '';
    var r = Rn.spanRain(sd.lines, prSel.a, prSel.b, M.now), vol = Rn.rainVolume(r.total, b.area);
    var rr = prRatioFor(e), rt = prRatingFor(e), ratio = rr.loading ? null : rr.ratio, run = ratio == null ? null : vol * ratio;
    var hrs = Math.round((r.n * r.step) / HOUR), fcH = Math.round((r.nFc * r.step) / HOUR);
    var from = r.from != null ? r.from : prSel.a, to = r.to != null ? r.to : prSel.b;
    var dd = function (label, v, cls) { return '<div' + (cls ? ' class="' + cls + '"' : '') + '><dt>' + label + '</dt><dd>' + v + '</dd></div>'; };
    var rise;
    var el = H.latest(poolOf(projData(e) || {}));
    if (rt.none) rise = '<span class="na">n/a (' + esc(rt.none) + ')</span>';
    else if (rt.loading) rise = '<span class="na loading">loading rating…</span>';
    else if (rt.error) rise = '<span class="na">rating unavailable (' + esc(rt.error) + ')</span>';
    else if (!el) rise = '<span class="na">no current pool reading</span>';
    else if (run == null) rise = '<span class="na loading">…</span>';
    else {
      var pr = Rn.poolRise(rt.xs, rt.ys, el.v, run);
      rise = pr.error ? '<span class="na">' + esc(pr.error) + '</span>'
        : '≈ ' + signed(pr.dElev, Math.abs(pr.dElev) < 0.1 ? 2 : 1) + ' ft <span class="pr-sub">(' + fmt(el.v, 1) + ' → ' + fmt(pr.elev1, 1) + ' ft)</span>';
    }
    var ratioTxt = rr.loading ? '<span class="na loading">runoff ratio: deriving from the last ' + Rn.WINDOW_DAYS + ' days of rain and inflow…</span>'
      : rr.fallback ? 'runoff ratio ' + fmt(rr.ratio, 2) + ' (default: ' + esc(rr.reason || 'no usable record') + '; deriving one needs ≥ ' + Rn.MIN_RAIN_IN + ' in of event rain)'
        : 'runoff ratio ≈ ' + fmt(rr.ratio, 2) + ' (derived from last ' + rr.window + ' days: ' + fmt(rr.rainIn, 1) + ' in rain, ' + fmt(rr.runoffAcft, 0) + ' ac-ft runoff' +
          (rr.clamped ? '; raw ' + fmt(rr.raw, 2) + ', clamped to ' + Rn.CLAMP.join('–') : '') + ')';
    // Float beside the selection (left of it when it sits in the right half); full width on phones.
    var xa = x(prSel.a) / W * 100, xb = x(prSel.b) / W * 100, pos;
    if (W < 560) pos = 'left:6px;right:6px';
    else if ((xa + xb) / 2 > 50) pos = 'right:clamp(6px,' + (100 - xa).toFixed(1) + '%,calc(100% - 386px))';
    else pos = 'left:clamp(6px,' + xb.toFixed(1) + '%,calc(100% - 386px))';
    return '<div class="pr-sum' + (W < 560 ? ' pr-full' : '') + '" role="status" style="' + pos + '"><div class="pr-h"><b>Selected rain</b> <span class="mono pr-span">' + esc(curLabel(from, false)) + ' – ' + esc(curLabel(to, false)) + ' · ' + hrs + ' h' +
      (fcH ? ' (' + fcH + ' h forecast)' : '') + '</span><button type="button" class="btn pr-x" data-prsel="clear" title="Clear the selection (Esc)">Clear</button></div>' +
      '<dl class="pr-dl mono">' +
      dd('Basin-mean rain', fmt(r.total, 2) + ' in' + (r.nFc ? ' <span class="pr-fc">incl. ' + fmt(r.fcst, 2) + ' in forecast</span>' : '')) +
      dd('Rain on the basin', fmt(vol, 0) + ' ac-ft <span class="pr-sub">(' + fmt(b.area, 0) + ' sq mi × 53.33)</span>') +
      dd('Runoff into pool', run == null ? '<span class="na loading">…</span>' : '≈ ' + fmt(run, 0) + ' ac-ft') +
      dd('Pool rise', rise) + '</dl>' +
      '<p class="pr-note">' + ratioTxt + '. Pool rise: at the current pool, if outflow stays equal to the pre-event inflow (all storm runoff stored; USACE elevation–storage rating). ' +
      '<b>Rough estimate</b>: model rain, not gauges; soil moisture and snow change how much runs off. <a href="#/sources">How this is estimated ▸</a></p></div>';
  }

  function initPrecipSelect() {
    var box = $('#trend-strips'), drag = null;
    if (!box || !H.runoff) return;
    var tAt = function (sv, clientX) {
      var g = state.geom, r = sv.getBoundingClientRect();
      if (!g) return null;
      var px = Math.max(g.ml, Math.min(g.ml + g.pw, (clientX - r.left) * (g.W / r.width)));
      return g.M.start + ((px - g.ml) / g.pw) * (g.M.end - g.M.start);
    };
    var show = function (sv, a, b) {
      var g = state.geom, rc = sv.querySelector('.pr-sel');
      if (!g || !rc) return;
      var xa = g.ml + ((Math.min(a, b) - g.M.start) / (g.M.end - g.M.start)) * g.pw, xb = g.ml + ((Math.max(a, b) - g.M.start) / (g.M.end - g.M.start)) * g.pw;
      rc.setAttribute('x', xa.toFixed(1)); rc.setAttribute('width', Math.max(0, xb - xa).toFixed(1)); rc.style.display = '';
    };
    box.addEventListener('pointerdown', function (ev) {
      var sv = ev.target.closest && ev.target.closest('.strip[data-strip="precip"] svg.st-svg'), g = state.geom;
      if (!sv || !g || g.M.e.kind !== 'reservoir' || (ev.button != null && ev.button > 0)) return;
      var r = sv.getBoundingClientRect(), px = (ev.clientX - r.left) * (g.W / r.width);
      if (px < g.ml || px > g.ml + g.pw) return;
      drag = { sv: sv, id: ev.pointerId, x0: ev.clientX, t0: tAt(sv, ev.clientX), moved: false };
    });
    box.addEventListener('pointermove', function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      if (!drag.moved && Math.abs(ev.clientX - drag.x0) > 6) {
        drag.moved = true;
        try { drag.sv.setPointerCapture(drag.id); } catch (e) { /* ignore */ }
      }
      if (drag.moved) show(drag.sv, drag.t0, tAt(drag.sv, ev.clientX));
    });
    box.addEventListener('pointerup', function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var d = drag, t1 = tAt(d.sv, ev.clientX), g = state.geom;
      drag = null;
      if (!d.moved || !g) return;
      // Whole hours: a bar counts when its centre is inside the span.
      prSel = { id: g.M.e.id, a: Math.floor(Math.min(d.t0, t1) / HOUR) * HOUR, b: Math.ceil(Math.max(d.t0, t1) / HOUR) * HOUR };
      renderStrips();
    });
    box.addEventListener('pointercancel', function () { if (drag) { drag = null; renderStrips(); } });
    box.addEventListener('click', function (ev) {
      if (ev.target.closest && ev.target.closest('[data-prsel="clear"]')) { prSel = null; renderStrips(); }
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && prSel) { prSel = null; renderStrips(); }
    });
  }

  // Lets other pages open a point in the Trend Recorder.
  H.trend = {
    // For the Compare view: the board's status for a site (same light as the map / board), or null before data.
    status: function (id) { var e = byId[id]; return e && state.snap ? statusOf(e) : null; },
    // Governing target (injunction / IRRM target below the rule curve, else the rule curve) over [a, b]:
    // { t, v, label, short, kind } or null. A published target is drawn from its seasonal level.
    govSeries: function (id, a, b) {
      var p = byId[id];
      if (!p || p.kind !== 'reservoir') return null;
      var g = govTarget(p), d = projData(p);
      if (!g) return null;
      var out = { t: [], v: [], label: g.label, short: govShort(g), kind: g.kind, now: g.v };
      if (g.kind === 'rule') { var r = d && d.rule; if (r) r.t.forEach(function (t, i) { if (t >= a - DAY && t <= b + DAY && r.v[i] != null) { out.t.push(t); out.v.push(r.v[i]); } }); }
      else {
        var lv = H.levels.peekProjectLevels(p.code), tg = lv && H.layers.targetFor(p.code, lv), en = tg ? H.levels.pick(lv, tg.id, Date.now()) : null;
        if (en) H.levels.seasonalSeries(en, a - DAY, b + DAY).forEach(function (q) { if (q[1] != null) { out.t.push(q[0]); out.v.push(q[1]); } });
      }
      if (!out.t.length) { out.t = [a, b]; out.v = [g.v, g.v]; }
      return out;
    },
    // Pool forecast for the Compare view (same inputs and projection as the trend chart), clipped at `until`.
    poolForecast: function (id, until) { var p = byId[id]; return p && p.kind === 'reservoir' ? poolFcFor(p, projData(p), until) : null; },
    trendForecast: function (id) { var p = byId[id]; return p && p.kind === 'reservoir' ? trendFor(p, projData(p)) : null; },
    trendAnchor: tfAnchor,
    trendUpstream: tfUpstream,
    trendGauge: tfGauge,
    open: function (id, range) {
      if (!byId[id]) return;
      if (range) setRange(range);
      location.hash = '#/overview';
      setTimeout(function () { select(id, true); var t = $('#trends'); if (t) t.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth' }); }, 60);
    }
  };

  function initTrends() {
    document.querySelectorAll('[data-range]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.disabled) return;
        setRange(b.getAttribute('data-range'));
        renderChart(true);
      });
    });
    document.querySelectorAll('[data-param]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.disabled) return;
        state.riverParam = b.getAttribute('data-param');
        state.tzoom = [0, 1];
        renderChart(true);
      });
    });

    $('#trend-layers').addEventListener('click', function (ev) {
      var b = ev.target.closest('[data-layer]');
      if (!b || b.disabled || !L) return;
      L.setOn(b.getAttribute('data-layer'), b.getAttribute('aria-pressed') !== 'true');
      renderChart(false);
    });
    var stripT = function (ev) {
      var sv = ev.target.closest && ev.target.closest('svg.st-svg'), g = state.geom;
      if (!sv || !g) return null;
      var r = sv.getBoundingClientRect(), px = (ev.clientX - r.left) * (g.W / r.width);
      return px < g.ml || px > g.ml + g.pw ? null : g.M.start + ((px - g.ml) / g.pw) * (g.M.end - g.M.start);
    };
    // Hovering a strip moves the cursor on the main chart and every other strip too.
    var onStrip = function (ev) { var t = stripT(ev); if (t == null) hideCross(); else crossAt(t); };
    $('#trend-strips').addEventListener('pointermove', onStrip);
    $('#trend-strips').addEventListener('pointerdown', onStrip);
    $('#trend-strips').addEventListener('pointerleave', hideCross);
    var svg = $('#chart');
    if (H.zoom) {
      // Drag across the chart to zoom into that span; double-click to zoom out; toolbar above the chart.
      H.zoom.attach(svg, function () { return state.geom; }, function (fa, fb) {
        var z = state.tzoom, w = z[1] - z[0];
        setTrendZoom([z[0] + fa * w, z[0] + fb * w]);
      }, function (fc) {
        var z = state.tzoom;
        setTrendZoom(H.zoom.apply(z, 'out', trendMinZoom(), z[0] + fc * (z[1] - z[0])));
      });
      $('#trend-zoom').addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-tzoom]');
        if (b && !b.disabled) setTrendZoom(H.zoom.apply(state.tzoom, b.getAttribute('data-tzoom'), trendMinZoom()));
      });
    }
    svg.addEventListener('pointermove', onPointer);
    svg.addEventListener('pointerdown', onPointer);
    svg.addEventListener('pointerleave', hideCross);
    initPrecipSelect();

    var lastW = $('#chart-wrap').clientWidth, pending = 0;
    var onResize = function () {
      var w = $('#chart-wrap').clientWidth;
      if (w === lastW) return;
      lastW = w;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(function () { hideCross(); renderChart(false); });
    };
    if (window.ResizeObserver) new ResizeObserver(onResize).observe($('#chart-wrap'));
    else window.addEventListener('resize', onResize);
  }

  // ---- Boot ----------------------------------------------------------------

  // dataChanged: new fetch arrived (re-draw chart). Otherwise a periodic refresh of ages/status.
  function renderAll(dataChanged) {
    renderFeed();
    renderTotals();
    renderHazards();
    renderMapNodes();
    renderList();
    renderDetails();
    renderSnow();
    if (dataChanged) renderChart(false);   // background refresh: no draw-in animation
  }

  $('#refresh').addEventListener('click', poll);
  // USGS data source: Water Data API (default) or legacy WaterServices (until it is retired, Feb 2027).
  var usw = $('#usgs-src');
  if (usw && H.setUsgsSource) usw.addEventListener('click', function (e) {
    var bt = e.target.closest && e.target.closest('[data-usgs-source]');
    if (!bt) return;
    e.stopPropagation();
    H.setUsgsSource(bt.getAttribute('data-usgs-source'));
    state.strips = {}; state.hist = {}; state.fullAt = 0;   // reload everything from the chosen source
    if (H.history && H.history._cache) Object.keys(H.history._cache).forEach(function (k) { delete H.history._cache[k]; });
    renderFeed(); poll();
  });
  var tb = $('#totals');
  if (tb) tb.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-sel]');
    if (b) { select(b.getAttribute('data-sel'), true, false); var t = $('#trends'); if (t) t.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); }
  });
  $('#trend-strips').addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-trup]');
    if (b) { setTrOv(b.getAttribute('data-trup'), true); return; }
    var rt = e.target.closest && e.target.closest('[data-strip-retry]');
    if (rt && state.geom) { var ck = state.geom.M.e.id + '|' + rt.getAttribute('data-strip-retry') + '|' + state.range; delete state.strips[ck]; if (L && L._clear) L._clear(); renderStrips(); }
  });
  $('#chart-head').addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-trdown]'); if (b) setTrOv(b.getAttribute('data-trdown'), false); });
  var nl = $('#ev-net-limit');
  if (nl && H.events && H.events.netLimit) {
    nl.value = H.events.netLimit();
    nl.addEventListener('change', function () { H.events.setNetLimit(nl.value); nl.value = H.events.netLimit(); renderList(); });
  }
  var sg = $('#snow-grid');
  if (sg) sg.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-sel]');
    if (!b) return;
    select(b.getAttribute('data-sel'), true, false);
    var t = $('#trends'); if (t) t.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' });
  });
  (function () {   // data pill popover
    var pill = $('#data-pill'), pop = $('#data-pop');
    function show(on) { pop.hidden = !on; pill.setAttribute('aria-expanded', on ? 'true' : 'false'); }
    pill.addEventListener('click', function (e) { e.stopPropagation(); show(pop.hidden); });
    document.addEventListener('click', function (e) { if (!pop.hidden && !pop.contains(e.target)) show(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') show(false); });
  })();
  // Back on screen (tab shown, window focused, phone woken): refresh if the data is over 2 minutes old.
  // Hidden tabs have their timers throttled by the browser, so this is what keeps a returning view fresh.
  function wake() {
    if (document.hidden || state.fetching) return;
    if (!state.snap || Date.now() - (state.snap.fetchedAt || 0) > 2 * 60 * 1000 || (state.nextPollAt && Date.now() >= state.nextPollAt)) poll();
  }
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('focus', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('online', wake);

  tickClock();
  setInterval(tickClock, 1000);
  setInterval(function () { if (state.snap && !state.fetching) renderAll(false); }, 60000);
  renderMapBase();
  geoMap();
  bindCards();
  initStatusCards();
  if (H.notify) H.notify.init({ open: openEvent });
  initTrends();
  // Start from the last snapshot this browser saw (if any) while the first live load runs.
  var saved0 = savedSnap();
  if (saved0) { state.snap = withUsgsFill(saved0); H.live = { snap: state.snap, nwps: null, tdg: null, wx: null }; }
  renderAll(true);
  poll();
  // ---- At-a-glance model (#/glance, js/views/glance.js): the board's numbers, status and levels in one object ----
  // Gauges in the board's order (its River gauges list, flow gauges), then the downstream points down the valley.
  var GLANCE_DS = ['14174000', '14191000', '14189000', '14183000'];
  function glanceGauges() { return H.stations.filter(function (x) { return x.primary === 'flow' && x.site !== '14163150'; }).map(function (x) { return x.site; }).concat(GLANCE_DS); }
  // NWS zone list -> short text: "Cascades in Lane County; Cascades in Linn County; Lane" -> "Cascades of Lane, Linn · Lane"
  function glanceAreas(area) {
    var groups = [], by = {};
    String(area || '').split(';').forEach(function (x) {
      x = x.trim(); if (!x) return;
      var m = /^(.*?) in (.+?) County$/.exec(x), k = m ? m[1] : '', v = m ? m[2] : x.replace(/ County$/, '');
      if (!by[k]) { by[k] = []; groups.push(k); }
      if (by[k].indexOf(v) < 0) by[k].push(v);
    });
    var out = groups.map(function (k) { return (k ? k + ' of ' : '') + by[k].join(', '); });
    return out.slice(0, 2).join(' · ') + (out.length > 2 ? ' +' + (out.length - 2) : '');
  }
  // Active NWS wind products for the basin: [{ event, where, ends }] (Wind Advisory, High Wind Watch / Warning).
  function glanceWind() {
    var al = state.hz && state.hz.alerts ? state.hz.alerts : [], now = Date.now();
    return al.filter(function (a) { return /wind (advisory|watch|warning)/i.test(a.event || '') && (!a.ends || a.ends > now); }).map(function (a) {
      return { event: a.event, where: glanceAreas(a.area), ends: a.ends };
    });
  }
  function glanceModel() {
    var s = state.snap; if (!s) return null;
    geoDsLoad();
    if (!geo.range && !geo.rangeBusy && H.http) { geo.rangeBusy = true; H.http.fetchJson(H.basinDir() + 'geo/flowrange.json', {}, 15000, 1).then(function (j) { geo.range = j; document.dispatchEvent(new CustomEvent('hydro:data')); }, function () { /* no p99 stand-ins */ }); }
    var newest = 0, seen = function (l) { if (l && l.t > newest) newest = l.t; return l; }, lmemo = {};
    var dams = (H.boardProjects ? H.boardProjects() : H.projects).map(function (p) {
      var d = projData(p), el = seen(d && H.latest(poolOf(d))), gv = d && govTarget(p), out = seen(d && H.latest(outOf(d))), sm = d && smoothInflow(p, d), inn = sm || (d && H.latest(d.inflow));
      // USACE inflow over 3 h old: the 6-h mass-balance estimate (as data/glance.json); old outflow: no net at all
      var oi = flowOld(d && H.latest(d.inflow), 'inflow'), oo = flowOld(out, 'outflow'), est = null;
      if (oi && !oo && out && H.inflowSmooth && H.inflowSmooth.massBalance) { var rt = roRating(p.code); if (rt && rt.xs) est = H.inflowSmooth.massBalance(outOf(d), poolOf(d), rt, Date.now(), 6); }
      var net = oo ? null : oi ? (est != null ? est - out.v : null) : inn && out ? inn.v - out.v : null, st = statusOf(p), old = oo || oi;
      return { id: p.id, code: p.code, name: p.name, pool: el ? el.v : null, dev: el && gv ? el.v - gv.v : null, gov: gv ? (gv.kind === 'target' ? govShort(gv) : 'rule') : null,
        out: out ? out.v : null, net: net, netEst: !!(oi && est != null && !oo), netLv: net == null ? 0 : netLevel(net, netScale(p.code)), status: st.level, statusLabel: st.label, stale: !!(el && isStale(el.t)),
        old: old ? { h: Math.max(oi ? oi.h : 0, oo ? oo.h : 0), text: [oi && oi.text, oo && oo.text].filter(Boolean).join(' · ') } : null };
    });
    var gauges = glanceGauges().map(function (k) {
      var e = H.stations.filter(function (x) { return x.site === k; })[0], g = geoGaugeNow(k), L = geoLevel(k, lmemo);
      if (e) { var d = stData(e); seen(d && H.latest(d.flow)); seen(d && H.latest(d.stage)); }
      var nm = e ? geoGName(e) : GEO_DS[k] ? GEO_DS[k][0] : k;
      return { site: k, id: e ? e.id : null, name: nm, flow: g.q, stage: g.h, lv: L.lv, line: L.line, approx: !!L.approx };
    });
    var W = H.weather, o = W && state.wx && state.wx.basins ? W.basinOutlook(state.wx.basins, Date.now()) : null;
    var worst = { lv: 0, where: null };
    gauges.forEach(function (g) { if (g.lv > worst.lv) worst = { lv: g.lv, where: g.name, approx: g.approx }; });
    var alerts = state.hz && state.hz.alerts ? state.hz.alerts.length : null, unread = H.notify && H.notify._store ? (function () { var st0 = H.notify._store(); return st0.events.filter(function (e) { return e.time > st0.readAt && !(st0.read && st0.read[e.id]); }).length; })() : 0;
    return { fetchedAt: s.fetchedAt, newest: newest || null, fetching: !!state.fetching, dams: dams, gauges: gauges, worst: worst, levelNames: LV_NAME,
      rain: o ? { next24: o.next24, next72: o.next72, past24: o.past24, cond: o.cond ? o.cond.label : null } : null, nwsAlerts: alerts, unread: unread, wind: glanceWind() };
  }
  H.glanceModel = glanceModel;
  // Fetch now (the glance page's pull-to-refresh and 5-min timer); the regular poll carries on after it.
  H.refreshNow = function () { if (!state.fetching) { state.nextPollAt = 0; poll(); } };

  // Deep link #/overview/<project or gauge id> (phone alerts) opens that point in the Trend Recorder.
  function deepLink() {
    var m = /^#\/overview\/([a-z-]+)$/.exec(location.hash);
    if (m && byId[m[1]]) H.trend.open(m[1]);
  }
  window.addEventListener('hashchange', deepLink);
  deepLink();
})();
