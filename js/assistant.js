/*
 * Bottom-right dock on every page: the gate-height calculator (small button) above the chat assistant (a fish).
 *   Chat: a compact panel that posts to HYDRO.ASSIST.endpoint (js/assistant-config.js) and shows the reply as escaped
 *     text with a tiny markdown pass (bold, code, bullets, line breaks; never the model's HTML). History in
 *     sessionStorage only. States: not connected, thinking, rate-limited, offline.
 *   Calculator, laid out as the math: [gate ÷ flow now] × target flow = gate; the book gives the rating-table opening per
 *   structure with the fewest gates that pass the target (or a picked count, remembered per site).
 * Pure helpers (md, gate, request body) are exported for check.js. Browser: window.HYDRO.assistant.
 */
(function (root, factory) {
  var api = factory(typeof module === 'object' && module.exports ? null : root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (root.HYDRO = root.HYDRO || {}).assistant = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  var MAX = 500, KEEP = 10, HIST = 'hydro:chat', CALC = 'hydro:gatecalc', PER = 'hydro:rampperiod';
  var CHIPS = ['Net cfs at Detroit?', 'When will Lookout Point reach the rule curve?', 'Rain next 72 h McKenzie?'];

  // ---- pure helpers --------------------------------------------------------------------------------------------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  // Escaped text with a tiny markdown pass: **bold**, `code`, "- " / "• " bullets, line breaks. Nothing else gets through.
  function md(text) {
    var lines = esc(String(text || '').slice(0, 8000)).split(/\r?\n/), out = '', inList = false;
    var inline = function (s) { return s.replace(/`([^`]{1,200})`/g, '<code>$1</code>').replace(/\*\*([^*]{1,300})\*\*/g, '<b>$1</b>'); };
    lines.forEach(function (l) {
      var m = /^\s*(?:[-•*])\s+(.*)$/.exec(l);
      if (m) { if (!inList) { out += '<ul>'; inList = true; } out += '<li>' + inline(m[1]) + '</li>'; return; }
      if (inList) { out += '</ul>'; inList = false; }
      out += l.trim() ? '<p>' + inline(l) + '</p>' : '';
    });
    return out + (inList ? '</ul>' : '');
  }
  // Required gate height = current gate height ÷ current flow × desired flow; null unless all three are numbers and the
  // current flow is not zero.
  // The change in gate height (required − current, ft, 2 decimals) and, with a reading of the owner's own in the box, that
  // reading plus the change. -> { net, total } (null where it cannot be worked out)
  function netCalc(h, req, box) {
    var a = parseFloat(h), b = parseFloat(box), net = req == null || !isFinite(a) ? null : Math.round((req - a) * 100) / 100;
    return { net: net, total: net == null || !isFinite(b) ? null : Math.round((b + net) * 100) / 100 };
  }
  function gate(h, q, qd) {
    var a = parseFloat(h), b = parseFloat(q), c = parseFloat(qd);
    if (!isFinite(a) || !isFinite(b) || !isFinite(c) || b === 0) return null;
    return a / b * c;
  }
  // The request body: the last KEEP turns, each user turn cut to MAX characters.
  // Gate openings from the 2-D rating tables (CWMS Opening,Elev-Forebay;Flow; js/ratings.js) for flow q at pool E:
  // one line per gated structure of the dam -> [{ key, label, text, n }]. rts: { ratingId: rating data | null }.
  var SHORT = { spillwayGated: 'Spillway', ro: 'RO', roUpper: 'Upper RO', roBlu1: 'RO, 1 gate', roBlu2: 'ROs, both', roCgr: 'RO', ro1: 'RO, 1 gate', ro2: 'ROs, both', sluice: 'Sluice' };
  function gateDefs(Rt, code) { return Rt ? Rt.cwmsDefs('outlet', code).filter(function (d) { return d.key !== 'spillway'; }) : []; }
  // One row per physical structure. CWMS publishes the same regulating outlets more than once at some dams (CGR:
  // RegOutlets and RegulatingOutlets-1Gate per gate, -2Gates for both; BLU: RegOutlet per gate, RegulatingOutlets for
  // both): the per-gate rating with the openings menu, an all-gates rating only when no per-gate one loads. DET's upper
  // ROs are a structure of their own. -> [{ key, label, defs (in order of preference) }]
  var PHYS = { ro: 'ro', roCgr: 'ro', ro1: 'ro', roBlu1: 'ro', ro2: 'ro', roBlu2: 'ro', roUpper: 'roUpper', spillwayGated: 'spillwayGated', sluice: 'sluice' };
  var PREF = ['spillwayGated', 'ro', 'roCgr', 'ro1', 'roBlu1', 'ro2', 'roBlu2', 'roUpper', 'sluice'];
  var GLABEL = { spillwayGated: 'Spillway', ro: 'RO', roUpper: 'Upper RO', sluice: 'Sluice' };
  function gateGroups(Rt, code) {
    var out = [], at = {};
    gateDefs(Rt, code).slice().sort(function (a, b) { return PREF.indexOf(a.key) - PREF.indexOf(b.key); }).forEach(function (d) {
      var k = PHYS[d.key] || d.key;
      if (at[k] == null) { at[k] = out.length; out.push({ key: k, label: GLABEL[k] || SHORT[d.key] || d.label, defs: [] }); }
      out[at[k]].defs.push(d);
    });
    return out;
  }
  // The rating to use for a structure: the first that has not failed (undefined while it loads).
  function groupDef(g, rts) { for (var i = 0; i < g.defs.length; i++) if (rts[g.defs[i].id] !== null) return g.defs[i]; return null; }
  // The opening counts that can pass q cfs at pool E through a structure of N gates opened equally: k in 1…N with q / k
  // no more than one gate fully open and not below the smallest published opening. A rating that already covers every
  // gate (total) is one "gate". -> { opts: [k…], qMax (one gate, fully open), qMin } (opts [] when no count fits)
  function gateOpts(Rt, rt, E, q, N, total) {
    var out = { opts: [], qMax: null, qMin: null };
    if (!rt || rt.kind !== '2d' || E == null || !isFinite(E) || q == null || !isFinite(q) || q < 0) return out;
    var c = Rt.gateCalc(rt, E, 1, 'flow', null), ops = rt.others.filter(function (o) { return o > 0; }).sort(function (x, y) { return x - y; });
    out.qMax = c.qMaxAll; out.qMin = ops.length ? Rt.gateCalc(rt, E, 1, 'open', ops[0]).flow : 0;
    if (out.qMax == null) return out;
    for (var k = 1, top = total ? 1 : Math.max(1, N || 1); k <= top; k++) {
      var per = q / k;
      if (per <= out.qMax + 1e-9 && (q === 0 || out.qMin == null || per >= out.qMin - 1e-9)) out.opts.push(k);
    }
    return out;
  }
  // One line per gated structure for flow q at pool E -> [{ key, label, text, n, opts }]. The fewest openings that pass
  // q, unless pick[key] (a remembered count) is one of the possible ones. rts: { ratingId: rating data | null }.
  function gateLines(Rt, rts, code, E, q, pick) {
    return gateGroups(Rt, code).map(function (g) {
      var d = groupDef(g, rts) || g.defs[0], rt = groupDef(g, rts) ? rts[d.id] : null, gi = Rt.gateInfo(d.key, code), N = gi.total ? 1 : Math.max(1, gi.n || 1), lab = g.label, text, n = N, opts = [];
      if (rt === undefined) text = '…';
      else if (!rt || rt.kind !== '2d') text = 'no rating';
      else if (E == null || !isFinite(E)) text = 'no pool';
      else if (q == null || !isFinite(q) || q < 0) text = q < 0 ? '< min' : '—';
      else {
        var o = gateOpts(Rt, rt, E, q, N, gi.total), want = pick && pick[g.key];
        opts = o.opts;
        // no count within the table: one gate when it is below the smallest opening, all of them when too much
        n = opts.indexOf(want) >= 0 ? want : opts.length ? opts[0] : o.qMax != null && q <= o.qMax ? 1 : N;
        var r = Rt.gateCalc(rt, E, n, 'flow', q, gi.total);
        var lo = Math.min.apply(null, rt.curves.map(function (c) { return c.xs[0]; }));   // the pool below every curve: below the table
        text = r.out === 'above' ? '> max' : r.out === 'no-curve' ? (E < lo ? '< min' : '> max') : r.opening == null ? '—' : (Math.round(r.opening * 100) / 100).toFixed(2) + ' ' + (d.ou || 'ft') + (n > 1 ? ' ×' + n : '');
      }
      return { key: g.key, id: d.id, label: lab, text: text, n: n, opts: opts };
    });
  }

  // The request body (the explore session's Worker, worker/README.md "API"): the last KEEP turns (user turns cut to MAX
  // characters, the last one the user's), the basin, the page, the Turnstile token and the session from the last reply.
  function body(history, basin, page, token, session) {
    return { messages: history.slice(-KEEP).map(function (m) { return { role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, m.role === 'assistant' ? 4000 : MAX) }; }),
      basin: basin || 'willamette', page: /^#\/[\w\-\/.]{0,60}$/.test(page || '') ? page : '', turnstile: token || null, session: session || null };
  }
  // The Worker's config URL from the chat endpoint ('<URL>/chat' -> '<URL>/config').
  function configUrl(ep) { return ep ? String(ep).replace(/\/chat\/?$/, '') + '/config' : null; }
  // A response or failure -> { kind: 'reply' | 'verify' | 'passcode' | 'rate' | 'resting' | 'off' | 'offline' | 'error', … }
  // Errors are { error: { code, message, retryAfter? } }; error.message is plain text.
  function outcome(status, j) {
    if (status === 200 && j && typeof j.reply === 'string') return { kind: 'reply', text: j.reply, refused: !!j.refused, sources: Array.isArray(j.sources) ? j.sources : [], tools: Array.isArray(j.tools) ? j.tools : [], asOf: j.asOf || null, session: j.session || null };
    var e = j && j.error && typeof j.error === 'object' ? j.error : { code: j && j.error, message: j && j.message }, code = e.code || '';
    if (/^(turnstile_required|turnstile_failed|session_expired)$/.test(code)) return { kind: 'verify' };
    if (/^passcode_(required|wrong)$/.test(code)) return { kind: 'passcode', text: code === 'passcode_wrong' ? 'That passcode did not work.' : 'This assistant needs a passcode.' };
    if (status === 429 || code === 'rate_limited') return { kind: 'rate', retry: e.retryAfter };
    if (code === 'daily_cap') return { kind: 'resting' };
    if (code === 'disabled') return { kind: 'off' };
    if (!status || status >= 500) return { kind: 'offline', detail: e.detail ? String(e.detail).replace(/[^\w .=:-]/g, '').slice(0, 60) : !status ? 'no connection' : 'HTTP ' + status };
    return { kind: 'error', text: e.message ? String(e.message).slice(0, 300) : 'Something went wrong.' };
  }
  // A failed browser check -> a short note. v: token()'s answer, or none when the Worker refused the token itself.
  function verifyNote(v) {
    if (v && v.why === 'blocked') return 'Verification blocked by this browser or network';
    if (v && v.why === 'timeout') return 'Verification didn\'t finish';
    if (v && v.why === 'error') return 'Verification failed (' + String(v.code || 'error').slice(0, 24) + ')';
    return 'Verification failed';
  }
  var NOTE = { rate: 'Busy right now: try again in a few minutes.', resting: 'The assistant is resting until tomorrow.', off: 'The assistant is switched off right now.', offline: 'The assistant is offline. Try again later.' };

  // ---- avatars (flat, muted: concrete / slate, teal water, dull salmon or olive) -------------------------------------
  // Each fish: <g class="af-bob"> body … <g class="af-tail"> tail </g> … eye with <ellipse class="af-lid"> (the blink).
  var EYE = function (x, y, lid) { return '<circle cx="' + x + '" cy="' + y + '" r="3.1" fill="#1a1f23"/><circle cx="' + (x + 1) + '" cy="' + (y - 1.1) + '" r="1" fill="#e9eef1"/><ellipse class="af-lid" cx="' + x + '" cy="' + y + '" rx="3.4" ry="3.4" fill="' + (lid || '#c47c66') + '"/>'; };
  var AVATARS = {
    // 1. salmon in a concrete porthole
    1: '<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="26" fill="#7d858a"/><circle cx="28" cy="28" r="26" fill="none" stroke="#5d656a" stroke-width="1.5"/>' +
      [0, 60, 120, 180, 240, 300].map(function (a) { var r = a * Math.PI / 180; return '<circle cx="' + (28 + 22.5 * Math.cos(r)).toFixed(1) + '" cy="' + (28 + 22.5 * Math.sin(r)).toFixed(1) + '" r="1.2" fill="#5a6266"/>'; }).join('') +
      '<clipPath id="af-c1"><circle cx="28" cy="28" r="19"/></clipPath><g clip-path="url(#af-c1)"><circle cx="28" cy="28" r="19" fill="#25414c"/><path d="M9 33 Q18 30 28 33 T47 33 V47 H9 Z" fill="#2c5361" opacity="0.9"/>' +
      '<g class="af-bob"><g class="af-tail" style="transform-origin:16px 28px"><path d="M17 28 L8.5 22 Q10.5 28 8.5 34 Z" fill="#a8604f"/></g>' +
      '<path d="M16 28 Q24 18.5 36 21.5 Q44 24 45 28 Q44 32 36 34.5 Q24 37.5 16 28 Z" fill="#c47c66"/><path d="M16 28 Q24 18.5 36 21.5 Q44 24 45 28 Q35 25 16 28 Z" fill="#8c5446"/>' +
      '<path d="M27 32.5 Q29 37 32 34.5" fill="none" stroke="#8c5446" stroke-width="1.2"/><path d="M36.5 23 Q34.5 28 36.5 33" fill="none" stroke="#7b4a3e" stroke-width="0.9"/>' + EYE(39.5, 26.6) +
      '<path d="M43.5 29.6 Q42 30.6 40.5 30" fill="none" stroke="#5c3329" stroke-width="0.9" stroke-linecap="round"/></g></g>' +
      '<circle cx="28" cy="28" r="19" fill="none" stroke="#3e474c" stroke-width="2.2"/><path d="M15 17 Q20 12 27 11" fill="none" stroke="#c9d3d8" stroke-width="1.4" stroke-linecap="round" opacity="0.35"/></svg>',
    // 2. bull trout swimming at the surface, facing left (the default; drawn facing right, mirrored inside the clip): a round water vignette, the waterline across its back, the
    //    lower body seen through darker water, ripples where it breaks the surface
    2: '<svg viewBox="0 0 56 56" aria-hidden="true"><clipPath id="af-c2"><circle cx="28" cy="28" r="25"/></clipPath><g clip-path="url(#af-c2)"><g transform="translate(56 0) scale(-1 1)">' +
      '<rect width="56" height="56" fill="#36505a"/><path d="M3 10 Q18 6 30 9 T54 8" fill="none" stroke="#4a6670" stroke-width="1.2"/>' +
      '<rect y="29.5" width="56" height="27" fill="#2b7681"/>' +
      '<g class="af-bob"><g transform="translate(28.5 29) scale(0.8) translate(-28 -30)">' +
      '<g class="af-tail" style="transform-origin:13px 30px"><path d="M14 30 L4.5 23 Q7 30 4.5 37 Z" fill="#93976a"/></g>' +
      '<path d="M13 30 Q22 18 36 21 Q47 24 49 30 Q47 36 36 38.5 Q22 41 13 30 Z" fill="#bdb77c"/><path d="M13 30 Q22 18 36 21 Q47 24 49 30 Q37 26.5 13 30 Z" fill="#858d5f"/>' +
      '<path d="M13 30 Q24 35 49 30 Q47 36 36 38.5 Q22 41 13 30 Z" fill="#ecd9a6" opacity="0.55"/>' +
      [[20, 27], [25, 25], [29, 28], [33, 24.5], [23, 31], [18, 30]].map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="1.1" fill="#f6e8bd" opacity="0.85"/>'; }).join('') +
      '<path d="M30 21 Q32 15.5 36 18 L35 21.3 Z" fill="#858d5f"/><path d="M27 35 Q29 40 33 37" fill="none" stroke="#858d5f" stroke-width="1.2"/>' + EYE(42.5, 27.2, '#a9a876') +
      '<path d="M47.5 30.6 Q45.5 31.6 43.6 31" fill="none" stroke="#3c4033" stroke-width="0.9" stroke-linecap="round"/></g></g>' +
      // the water over the lower body (muted, a little see-through) and the surface line
      '<path d="M0 30.4 Q7 29.6 14 30.4 T28 30.4 T42 30.4 T56 30.4 V56 H0 Z" fill="#2a7f8c" opacity="0.5"/>' +
      '<path d="M0 30.4 Q7 29.6 14 30.4 T28 30.4 T42 30.4 T56 30.4" fill="none" stroke="#b4e2de" stroke-width="0.9" opacity="0.8"/>' +
      '<ellipse class="af-ring" cx="13" cy="30.6" rx="5.5" ry="1.3" fill="none" stroke="#c2ebe7" stroke-width="0.8" opacity="0.7"/>' +
      '<ellipse class="af-ring af-ring2" cx="44" cy="30.6" rx="4.5" ry="1.1" fill="none" stroke="#c2ebe7" stroke-width="0.8" opacity="0.7"/>' +
      '<path d="M8 40 Q14 39 20 40 M30 45 Q37 44 44 45" fill="none" stroke="#4b8f9c" stroke-width="0.8" opacity="0.8"/></g></g>' +
      '<circle cx="28" cy="28" r="25" fill="none" stroke="#8f9ca2" stroke-width="2.2"/><path d="M12 14 Q17 8 25 7" fill="none" stroke="#c9d3d8" stroke-width="1.2" stroke-linecap="round" opacity="0.25"/></svg>',
    // 3. salmon in the stilling basin below a concrete spillway gate (hazard stripe on the pier)
    3: '<svg viewBox="0 0 56 56" aria-hidden="true"><clipPath id="af-c3"><rect x="3" y="3" width="50" height="50" rx="9"/></clipPath><g clip-path="url(#af-c3)"><rect x="3" y="3" width="50" height="50" rx="9" fill="#2a3237"/><rect x="3" y="8" width="13" height="30" fill="#7d858a"/><rect x="40" y="8" width="13" height="30" fill="#7d858a"/>' +
      '<rect x="16" y="8" width="24" height="15" fill="#5d656a"/><path d="M16 12 H40 M16 16 H40 M16 20 H40" stroke="#4b5357" stroke-width="0.8"/>' +
      '<path d="M3 38 h13 M40 38 h13" stroke="#5a6266" stroke-width="1.2"/><path d="M41 31 l3 -3 M44 31 l3 -3 M47 31 l3 -3 M50 31 l3 -3" stroke="#b99a45" stroke-width="1.6"/>' +
      '<path d="M16 23 Q28 30 40 23 V38 H16 Z" fill="#3b6c78" opacity="0.65"/><path d="M3 38 Q12 35.5 20 38 T37 38 T53 38 V53 H3 Z" fill="#2c5361"/>' +
      '<g class="af-bob"><g class="af-tail" style="transform-origin:15px 41px"><path d="M16 41 L8 35.5 Q10 41 8 46.5 Z" fill="#a8604f"/></g>' +
      '<path d="M15 41 Q23 32 34 34.5 Q42 37 43 41 Q42 45 34 47.5 Q23 50 15 41 Z" fill="#c47c66"/><path d="M15 41 Q23 32 34 34.5 Q42 37 43 41 Q33 38 15 41 Z" fill="#8c5446"/>' + EYE(37.5, 39.6) +
      '<path d="M41.6 42.6 Q40.2 43.6 38.7 43" fill="none" stroke="#5c3329" stroke-width="0.9" stroke-linecap="round"/></g></g>' +
      '<rect x="3" y="3" width="50" height="50" rx="9" fill="none" stroke="#3e474c" stroke-width="2"/></svg>'
  };
  var BOOK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5Q4 4 5.5 4H11v15H5.5Q4 19 4 17.5Z M20 5.5Q20 4 18.5 4H13v15h5.5q1.5 0 1.5-1.5Z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6.5 8h2.5M6.5 11h2.5M15 8h2.5M15 11h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  var CALC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="2.5" width="16" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="7" y="5.5" width="10" height="4" rx="0.8" fill="currentColor" opacity="0.55"/>' +
    '<path d="M8 13h2M8 17h2M14 13h2M14 17h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  // The ramp rate in force now for a site and direction (js/ramps.js: BiOp / WFOP / SEIS) at the flow q, with its cfs
  // equivalent at the gage's current stage (stage: ramps.stage model of the USGS rating). -> null | { unrestricted, below }
  // | { none } (no published limit) | { needRating } | { text: '0.2 ft/hr', cfs, tip, unit }.
  function rampNowFor(RA, code, q, dir, t, stage, period) {
    var a = parseFloat(q);
    if (!RA || !code || !isFinite(a) || a < 0) return null;
    var r = RA.ruleAt(code, t);
    if (!r) return null;
    if (r.unrestricted) return { unrestricted: true, below: r.below || null, tip: r.note || '' };
    var l = RA.limit(code, a, dir, t, stage, period ? { period: period } : null);
    if (l.noRating) return { needRating: true };
    if (l.cfs == null) return { none: true, dir: dir };
    var text = l.unit === 'ft' ? l.value + ' ft/hr' : l.unit === 'frac' ? Math.round(l.value * 100) + '%/hr' : Math.round(l.value).toLocaleString('en-US') + ' cfs/hr';
    return { text: text, unit: l.unit, cfs: Math.round(l.cfs), dir: dir,
      tip: dir + (dir === 'down' ? (l.night ? ', night rate' : ', day rate') : '') + (l.regime === 'high' ? ', flood season' : '') + ' · ' + r.cite };
  }
  // ---- Day / night on the fish: the ramp-rate cutoffs (js/ramps.js sun: sunrise → sunset over the basin) ----
  // -> { day, start, end, frac (0..1 through this day or night), next: { kind: 'sunset' | 'sunrise', t }, mins (to it),
  //      soon (≤ 30 min), fry (1 Jan – 31 Mar: the night rate all day), night (the night rate applies now) }
  var SOON = 30;
  function sunState(RA, t) {
    if (!RA || !RA.sun) return null;
    var D = 864e5, s = RA.sun(t), day = t >= s.rise && t < s.set, a, b, nx;
    if (day) { a = s.rise; b = s.set; nx = { kind: 'sunset', t: s.set }; }
    else if (t < s.rise) { a = RA.sun(t - D).set; b = s.rise; nx = { kind: 'sunrise', t: s.rise }; }
    else { a = s.set; b = RA.sun(t + D).rise; nx = { kind: 'sunrise', t: b }; }
    var mins = Math.max(0, Math.ceil((nx.t - t) / 60000)), fry = !!(RA.frySeason && RA.frySeason(t));
    return { day: day, start: a, end: b, frac: Math.max(0, Math.min(1, (t - a) / (b - a))), next: nx, mins: mins, soon: mins <= SOON, fry: fry, night: fry || !day };
  }
  // The label by the fish: "Day · sunset 4:41 PM" / "Night · sunrise 7:47 AM"; "sunset in 18 min" within 30 min;
  // a second line "night rate all day (fry)" 1 Jan – 31 Mar. The hover text: the down-ramp limit in force now.
  // fmt(t) -> "4:41 PM". -> { line, line2, tip, cls }
  function sunText(ss, fmt) {
    if (!ss) return null;
    var k = ss.next.kind, line = ss.soon ? k + ' in ' + ss.mins + ' min' : (ss.day ? 'Day' : 'Night') + ' · ' + k + ' ' + fmt(ss.next.t);
    var rate = ss.night ? 'night rate, 0.1 ft/hr' : 'day rate, 0.2 ft/hr';
    var tip = (ss.day ? 'Day' : 'Night') + ' (' + k + ' ' + fmt(ss.next.t) + '). Down-ramp limit now: ' + rate + ' at most dams' +
      (ss.fry ? ' — 1 Jan to 31 Mar the night rate applies all day (fry)' : '') + '.';
    return { line: line, line2: ss.fry ? 'night rate all day (fry)' : '', tip: tip, cls: (ss.day ? 'is-day' : 'is-night') + (ss.soon ? ' is-soon' : '') };
  }
  // The ring around the fish: an arc over the top from rise (left) to set (right), the part gone lit, the sun or moon on it.
  function sunRing(ss) {
    if (!ss) return '';
    var R = 41, c = 44, ang = Math.PI * (1 - ss.frac), px = c + R * Math.cos(ang), py = c - R * Math.sin(ang), f = function (v) { return v.toFixed(1); };
    var glyph = ss.day ? '<circle class="as-sg" cx="' + f(px) + '" cy="' + f(py) + '" r="5.5"/>'
      : '<path class="as-mg" d="M' + f(px + 1.5) + ' ' + f(py - 5.5) + 'a5.5 5.5 0 1 0 4 9.5a4.4 4.4 0 1 1 -4 -9.5z"/>';
    return '<svg class="as-ring" viewBox="0 0 88 88" aria-hidden="true"><path class="as-arc" d="M' + (c - R) + ' ' + c + 'A' + R + ' ' + R + ' 0 0 1 ' + (c + R) + ' ' + c + '"/>' +
      '<path class="as-arc-on" d="M' + (c - R) + ' ' + c + 'A' + R + ' ' + R + ' 0 0 1 ' + f(px) + ' ' + f(py) + '"/>' + glyph + '</svg>';
  }

  // The period tag: "High-flow period · inflow 2,400 ≥ 2,000" / "· pool +3.1 ft over target" / "Low-flow period".
  // pe: ramps.period() result; manual: the period picked by hand (or null); poolName: whose pool (Dexter: Lookout Point).
  function periodText(pe, manual, poolName) {
    if (!pe && !manual) return '';
    var p = manual || pe.period, n = function (v) { return Math.round(v).toLocaleString('en-US'); };
    var t = (p === 'high' ? 'High' : 'Low') + '-flow period';
    if (manual) return t + ' · set by hand';
    if (pe.why === 'release') return t + ' · release ' + n(pe.over) + ' ≥ ' + n(pe.threshold);
    if (pe.why === 'inflow') return t + ' · inflow ' + n(pe.over) + ' ≥ ' + n(pe.threshold);
    if (pe.why === 'pool') return t + ' · ' + (poolName ? poolName + ' pool' : 'pool') + ' +' + pe.over.toFixed(1) + ' ft over target';
    return t + (pe.unsure ? ' ?' : '');
  }
  // "= inflow": the target that matches the inflow, or one allowed step toward it when it is farther (cfs: the hour's
  // down / up limit, null = none published, so no cap). -> null | { target, clamped, inflow }
  function matchInflow(q, inflow, cfsDown, cfsUp) {
    var a = parseFloat(q), f = parseFloat(inflow);
    if (!isFinite(a) || !isFinite(f) || f < 0) return null;
    var tgt = Math.round(f), dir = f < a ? 'down' : 'up', cap = dir === 'down' ? cfsDown : cfsUp, clamped = false;
    if (cap != null && Math.abs(f - a) > cap) { tgt = Math.round(dir === 'down' ? a - cap : a + cap); clamped = true; }
    return { target: Math.max(0, tgt), clamped: clamped, inflow: Math.round(f) };
  }
  // One auto-ramp step from q toward the desired flow qd (or down without one): q ∓ the hour's limit, not past qd.
  function rampStep(q, qd, cfs, dir) {
    var a = parseFloat(q), b = parseFloat(qd), n = dir === 'up' ? a + cfs : a - cfs;
    if (isFinite(b)) n = dir === 'up' ? Math.min(n, b) : Math.max(n, b);
    return Math.max(0, Math.round(n));
  }

  var api = { sunState: sunState, sunText: sunText, sunRing: sunRing, matchInflow: matchInflow, periodText: periodText, rampNowFor: rampNowFor, rampStep: rampStep, netCalc: netCalc, verifyNote: verifyNote, gateLines: gateLines, gateDefs: gateDefs, gateGroups: gateGroups, gateOpts: gateOpts, MAX: MAX, CHIPS: CHIPS, AVATARS: AVATARS, NOTE: NOTE, esc: esc, md: md, gate: gate, body: body, configUrl: configUrl, outcome: outcome };
  if (!root || !root.document) return api;

  // ---- browser ----------------------------------------------------------------------------------------------------
  var doc = root.document, H = root.HYDRO, cfg = function () { return (H && H.ASSIST) || {}; };
  var st = { open: null, busy: false, hist: [], ts: null, tsP: null, wid: null, conf: null, confP: null, note: null };
  var SESS = 'hydro:chat-session', PASS = 'hydro:chat-pass';
  function load(store, key, def) { try { var v = JSON.parse(root[store].getItem(key) || 'null'); return v == null ? def : v; } catch (e) { return def; } }
  function save(store, key, v) { try { root[store].setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  // Each copy gets its own clipPath id: the panel's copy sits in a hidden subtree, and a clip-path that points there
  // does not clip (the round window then showed as a square until the panel was opened).
  var uid = 0;
  function avatar() { var m = /[?&]fish=([123])/.exec(root.location.search + root.location.hash), n = ++uid; return (AVATARS[m ? m[1] : cfg().avatar || 1] || AVATARS[1]).replace(/af-c(\d)/g, 'af-c$1-' + n); }

  function el(html) { var d = doc.createElement('div'); d.innerHTML = html; return d.firstChild; }
  function build() {
    if (doc.getElementById('as-dock')) return;
    var dock = el('<div class="as-dock" id="as-dock"><button type="button" class="as-calc-btn" data-as="calc" aria-label="Gate height calculator" title="Gate height calculator">' + CALC_ICON + '</button>' +
      '<button type="button" class="as-fish" data-as="chat" aria-label="Ask about flows, pools, rain" title="Ask about flows, pools, rain">' + avatar() + '<span class="as-sun" data-as-sun></span></button>' +
      '<span class="as-sunl" data-as-sunl role="status"></span></div>');
    var calc = el('<div class="as-pop as-calc" id="as-calc" role="dialog" aria-label="Gate height calculator" hidden><button type="button" class="as-x" data-as="close" aria-label="Close">✕</button>' +
      // laid out as the math: gate ÷ flow (now) × target flow = gate
      '<div class="as-top"><select data-c="site" aria-label="Site"></select></div>' +
      '<div class="as-eq"><div class="as-frac"><i class="as-ml">now</i>' + inBox('h', 'ft', 'Current gate height') + '<span class="as-bar"></span>' + inBox('q', 'cfs', 'Current flow') + '</div>' +
        '<span class="as-op">×</span><div class="as-col as-tcol"><i class="as-ml">target</i>' + inBox('qd', 'cfs', 'Desired flow') + '<span class="as-rb" data-c="rbtn"></span></div>' +
        '<span class="as-op">=</span><div class="as-col as-res" title="Required gate height"><i class="as-ml">gate</i><span class="as-rv"><b class="mono" data-c="out">—</b><i class="as-u">ft</i></span></div></div>' +
      // right under the equation (the ramp buttons sit under TARGET): the ramp limits now and the high / low flow period
      '<div class="as-ramp" data-c="ramp" hidden></div>' +
      '<div class="as-per" data-c="per" hidden></div>' +
      // [ a reading of your own ] ± the change in gate height = that reading moved by the change
      '<div class="as-eq as-net"><div class="as-col"><i class="as-ml">&#8203;</i><span class="as-in as-in-b"><input type="number" inputmode="decimal" step="any" data-c="b" aria-label="Your gate reading" title="Your gate reading"></span></div>' +
        '<div class="as-col as-netv" title="Change in gate height"><i class="as-ml">net</i><b class="mono" data-c="net">—</b></div>' +
        '<span class="as-op">=</span><div class="as-col as-res as-tot" title="Your reading plus the change"><i class="as-ml">total</i><b class="mono" data-c="tot">—</b></div></div>' +
      // the gage below the dam: height ⇄ flow (USGS rating), the ramp rate in force now, one auto-ramp step per click
      '<div class="as-gq" data-c="gqrow" hidden><span class="as-in"><input type="number" inputmode="decimal" step="any" data-c="gh" aria-label="Gage height" title="Gage height"><i>ft</i></span>' +
        '<span class="as-op" aria-hidden="true">⇄</span><span class="as-in"><input type="number" inputmode="decimal" step="any" data-c="gq" aria-label="Flow at the gage" title="Flow at the gage"><i>cfs</i></span><i class="as-gn" data-c="gn"></i></div>' +
      // below the line: the book and its label as one button; open, the label gives way to dots, then the lines
      '<div class="as-rtw"><button type="button" class="as-book" data-c="book" aria-expanded="false" aria-label="Check the rating tables"><span class="as-bk-ic">' + BOOK_ICON + '</span><span class="as-bk-t">Check the rating tables</span></button>' +
      '<div class="as-rt mono" data-c="rt" hidden></div></div></div>');
    var chat = el('<div class="as-pop as-chat" id="as-chat" role="dialog" aria-label="Assistant" hidden><div class="as-head"><span class="as-mini">' + avatar() + '</span><b>Ask about flows, pools, rain</b><button type="button" class="as-x" data-as="close" aria-label="Close">✕</button></div>' +
      '<div class="as-msgs" aria-live="polite"></div><div class="as-chips"></div><div class="as-ts"></div>' +
      '<form class="as-form"><textarea rows="1" maxlength="' + MAX + '" placeholder="Ask a question…" aria-label="Your question"></textarea><button type="submit" aria-label="Send">➤</button></form>' +
      '<p class="as-foot">Provisional data · not official</p></div>');
    doc.body.appendChild(calc); doc.body.appendChild(chat); doc.body.appendChild(dock);
    paintSun(); setInterval(paintSun, 60000);
    dock.addEventListener('click', function (e) { var b = e.target.closest('[data-as]'); if (b) toggle(b.getAttribute('data-as')); });
    [calc, chat].forEach(function (p) { p.addEventListener('click', function (e) { if (e.target.closest('[data-as="close"]')) toggle(null); }); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && st.open) { toggle(null); } });
    // calculator: live, remembered
    var v = load('localStorage', CALC, {});
    Array.prototype.forEach.call(calc.querySelectorAll('input'), function (i) { var k = i.getAttribute('data-c'); if (v[k] != null) i.value = v[k]; i.addEventListener('input', function () { if (allEmpty()) bookOpen(false); calcNow(); }); });
    // Site: the board's dams (this basin); a new site clears the numbers and fills Current flow with its latest outflow
    var sel = calc.querySelector('[data-c="site"]'), prj = H && H.boardProjects ? H.boardProjects() : (H && H.projects) || [];
    sel.innerHTML = '<option value="">—</option>' + prj.map(function (p) { return '<option value="' + esc(p.code) + '">' + esc(p.name) + '</option>'; }).join('');
    if (v.site && prj.some(function (p) { return p.code === v.site; })) sel.value = v.site;
    // a new site: the old numbers are cleared and the tables close; Current flow gets the new site's latest outflow
    sel.addEventListener('change', function () {
      Array.prototype.forEach.call(calc.querySelectorAll('input'), function (i) { i.value = ''; });
      fillFlow(); bookOpen(false); calcNow();
    });
    // gage height ⇄ flow: typing either fills the other through the rating; auto ramp steps Current flow by the hour's limit
    calc.querySelector('[data-c="gh"]').addEventListener('input', function () { gqSync('gh'); });
    calc.querySelector('[data-c="gq"]').addEventListener('input', function () { gqSync('gq'); });
    calc.querySelector('[data-c="rbtn"]').addEventListener('click', function (e) {
      var b = e.target.closest('[data-c="auto"]'), m = e.target.closest('[data-c="match"]');
      if (b && !b.disabled) autoRamp(b.getAttribute('data-dir') === 'up' ? 'up' : 'down');
      else if (m && !m.disabled && m.getAttribute('data-t') !== '') { calc.querySelector('[data-c="qd"]').value = m.getAttribute('data-t'); calcNow(); }
    });
    // ⇄ flips the high / low flow period by hand (per site, this session); flipping back to the rule's own clears it
    st.perOv = load('sessionStorage', PER, {});
    calc.querySelector('[data-c="per"]').addEventListener('click', function (e) {
      if (!e.target.closest('[data-c="flip"]')) return;
      var code = sel.value, pe = periodNow(code), cur = st.perOv[code] || (pe && pe.period) || 'low', nx = cur === 'high' ? 'low' : 'high';
      if (pe && nx === pe.period) delete st.perOv[code]; else st.perOv[code] = nx;
      save('sessionStorage', PER, st.perOv); calcNow();
    });
    // the book opens the tables; with them showing it refreshes them (dots, then the lines), it does not close them
    calc.querySelector('[data-c="book"]').addEventListener('click', function () { bookOpen(true); calcNow(); });
    // openings per structure: the fewest that pass the flow, or the count picked here (remembered per site)
    st.pick = v.open && typeof v.open === 'object' ? v.open : {};
    calc.querySelector('[data-c="rt"]').addEventListener('change', function (e) {
      var o = e.target.closest('[data-open]'), code = sel.value; if (!o || !code) return;
      (st.pick[code] = st.pick[code] || {})[o.getAttribute('data-open')] = +o.value; calcNow();
    });
    doc.addEventListener('hydro:data', function () { if (st.open === 'calc' && st.book) calcNow(); });
    calcNow();
    // chat
    st.hist = load('sessionStorage', HIST, []);
    var form = chat.querySelector('form'), ta = form.querySelector('textarea');
    form.addEventListener('submit', function (e) { e.preventDefault(); send(ta.value); });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(ta.value); } });
    ta.addEventListener('input', function () { ta.style.height = 'auto'; ta.style.height = Math.min(96, ta.scrollHeight) + 'px'; });
    chat.querySelector('.as-chips').addEventListener('click', function (e) { var c = e.target.closest('[data-chip]'); if (c) send(c.getAttribute('data-chip')); });
    paint();
  }
  function inBox(k, unit, name) { return '<span class="as-in"><input type="number" inputmode="decimal" step="any" data-c="' + k + '" aria-label="' + name + '" title="' + name + '"><i>' + unit + '</i></span>'; }
  function liveOf(code) {
    var p = (H.projects || []).filter(function (x) { return x.code === code; })[0], d = p && H.live && H.live.snap && H.live.snap.projects[p.id];
    var pool = d && H.latest ? H.latest(d.elev || d.lake) : null, out = d && H.latest ? H.latest(d.out) : null;
    return { p: p, pool: pool ? pool.v : null, out: out ? out.v : null };
  }
  function fillFlow() {
    var p = doc.getElementById('as-calc'), code = p.querySelector('[data-c="site"]').value, L = code ? liveOf(code) : null;
    if (L && L.out != null) p.querySelector('[data-c="q"]').value = Math.round(L.out);
  }
  function allEmpty() { return !Array.prototype.some.call(doc.querySelectorAll('#as-calc input'), function (i) { return i.value !== ''; }); }
  // Open (or refresh) the rating-table lines, or put the label back. Open: a short moment of dots even when the tables
  // are cached (none with reduced motion), then the lines cascade in.
  function bookOpen(on) {
    var p = doc.getElementById('as-calc'), b = p.querySelector('[data-c="book"]');
    st.book = on; st.bookAt = on ? Date.now() : 0; st.cascade = on;
    b.setAttribute('aria-expanded', String(on)); b.setAttribute('aria-label', on ? 'Refresh the rating tables' : 'Check the rating tables');
    p.querySelector('.as-rtw').classList.toggle('open', on);
    p.querySelector('[data-c="rt"]').innerHTML = '';
    if (on && !REDUCED()) setTimeout(calcNow, DOTS_MS + 10);
  }
  // the rating tables for the chosen dam, loaded once each (js/ratings.js: CWMS, else the copy in data/ref)
  var rts = {};
  function loadRatings(code) {
    var Rt = H && H.ratings; if (!Rt) return;
    gateGroups(Rt, code).forEach(function (g) {
      var d = groupDef(g, rts);   // the structure's next rating to try (a failed one falls through to the next)
      if (!d || rts[d.id] !== undefined || rts[d.id + ':busy']) return;
      rts[d.id + ':busy'] = true;
      Rt.load(Object.assign({ source: 'cwms' }, d)).then(function (e) { rts[d.id] = e && e.data ? e.data : null; calcNow(); }, function () { rts[d.id] = null; calcNow(); });
    });
  }
  var DOTS_MS = 120;
  function REDUCED() { return !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function calcNow() {
    var p = doc.getElementById('as-calc'), get = function (k) { return p.querySelector('[data-c="' + k + '"]').value; };
    var r = gate(get('h'), get('q'), get('qd'));
    p.querySelector('[data-c="out"]').textContent = r == null ? '—' : (Math.round(r * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
    var nt = netCalc(get('h'), r, get('b'));
    p.querySelector('[data-c="net"]').textContent = nt.net == null ? '—' : (nt.net > 0 ? '+' : nt.net < 0 ? '−' : '±') + Math.abs(nt.net).toFixed(2);
    p.querySelector('[data-c="tot"]').textContent = nt.total == null ? '—' : nt.total.toFixed(2);
    rampLine(p, get('site'), get('q'), get('qd'));
    var box = p.querySelector('[data-c="rt"]'), code = get('site');
    box.hidden = !st.book;
    if (st.book) {
      if (code) loadRatings(code);
      var L = code ? liveOf(code) : null, qd = parseFloat(get('qd')), lines = code ? gateLines(H.ratings, rts, code, L.pool, isFinite(qd) ? qd : null, st.pick[code]) : [];
      var wait = code && (Date.now() - st.bookAt < DOTS_MS && !REDUCED() || lines.length && lines.every(function (l) { return l.text === '…'; }));
      if (wait) { if (!box.querySelector('.as-dots-big')) box.innerHTML = '<span class="as-dots as-dots-big" role="img" aria-label="loading"><i></i><i></i><i></i></span>'; }
      else {
        // the first lines after the dots cascade in; later updates (typing) just replace them
        box.classList.toggle('as-cascade', !!st.cascade); st.cascade = false;
        box.innerHTML = !code ? '<div>pick a site</div>' : lines.length ? lines.map(rtLine).join('') : '<div>no rating</div>';
      }
    }
    save('localStorage', CALC, { site: code, h: get('h'), q: get('q'), qd: get('qd'), b: get('b'), open: st.pick });
  }
  // The below-dam gage's stage model (USGS rating, js/ratings.js), loaded once per site; undefined while loading.
  var rstage = {};
  function gageOf(code) { var RA = H && H.ramps, r = RA && RA.ruleAt(code, Date.now()), p = (H.projects || []).filter(function (x) { return x.code === code; })[0]; return (r && r.gage) || (p && p.gage && p.gage.site) || null; }
  function rampStage(code) {
    var g = code && gageOf(code);
    if (!g || !H.ratings || !H.ramps) return null;
    if (rstage[code] === undefined) {
      rstage[code] = 'busy';
      H.ratings.load(H.ratings.usgsDef(g)).then(function (e) { rstage[code] = e && e.data && e.data.xs ? H.ramps.stage({ xs: e.data.xs, ys: e.data.ys }, 0) : null; calcNow(); }, function () { rstage[code] = null; calcNow(); });
    }
    return rstage[code] === 'busy' ? undefined : rstage[code];
  }
  function gqSync(from) {
    var p = doc.getElementById('as-calc'), sm = rampStage(p.querySelector('[data-c="site"]').value), a = p.querySelector('[data-c="gh"]'), b = p.querySelector('[data-c="gq"]');
    if (!sm) return;
    var v = parseFloat((from === 'gh' ? a : b).value);
    if (!isFinite(v)) { (from === 'gh' ? b : a).value = ''; return; }
    if (from === 'gh') b.value = Math.round(sm.flow(v)); else a.value = (Math.round(sm.stage(v) * 100) / 100).toFixed(2);
  }
  function rampDir(q, qd) { var a = parseFloat(q), b = parseFloat(qd); return isFinite(a) && isFinite(b) && b > a ? 'up' : 'down'; }
  function rampLine(p, code, q, qd) {
    var row = p.querySelector('[data-c="gqrow"]'), box = p.querySelector('[data-c="ramp"]'), RA = H && H.ramps;
    var g = code ? gageOf(code) : null, sm = code ? rampStage(code) : null;
    row.hidden = !g;
    // with the rating in: an empty gage row takes Current flow; a flow typed before the rating loaded gets its height
    if (sm) { var eh = p.querySelector('[data-c="gh"]'), eq = p.querySelector('[data-c="gq"]');
      if (eq.value === '' && eh.value === '' && q !== '' && isFinite(parseFloat(q))) eq.value = Math.round(parseFloat(q));
      if (eq.value !== '' && eh.value === '') gqSync('gq'); }
    if (g) { var gt = (H.projects || []).filter(function (x) { return x.code === code; })[0]; p.querySelector('[data-c="gn"]').textContent = gt && gt.gage && gt.gage.short ? gt.gage.short : g; }
    var pe = code && q !== '' ? periodNow(code, q) : null, man = code && st.perOv ? st.perOv[code] || null : null, per = man || (pe && pe.period) || null;
    var pb = p.querySelector('[data-c="per"]'), pn = RA && RA.POOL_OF[code] ? (function (c) { var x = (H.projects || []).filter(function (y) { return y.code === c; })[0]; return x ? x.name : c; })(RA.POOL_OF[code]) : null;
    pb.hidden = !pe && !man;
    pb.innerHTML = pb.hidden ? '' : '<span title="' + esc('Working interpretation; WFOP / SEIS don\'t define it exactly' + (pe && pe.unsure && !man ? ' (some inputs missing)' : '')) + '">' + esc(periodText(pe, man, pn)) + '</span>' +
      ' <button type="button" class="as-flip" data-c="flip" aria-label="Switch the high / low flow period" title="Switch high / low flow period">⇄</button>';
    // both directions: the down and up limits in force now (the chosen period, day / night), one button each
    var rd = RA && code && q !== '' ? rampNowFor(RA, code, q, 'down', Date.now(), sm || null, per) : null, ru = rd ? rampNowFor(RA, code, q, 'up', Date.now(), sm || null, per) : null;
    var rb = p.querySelector('[data-c="rbtn"]');
    box.hidden = !rd;
    if (!rd) { box.innerHTML = ''; rb.innerHTML = ''; return; }
    var name = function (c) { var x = (H.projects || []).filter(function (y) { return y.code === c; })[0]; return x ? x.name : c; };
    var part = function (r, arrow) {
      if (r.none) return arrow + ' none';
      if (r.needRating) return arrow + ' ' + (sm === undefined ? '<b class="as-dots" role="img" aria-label="loading"><i></i><i></i><i></i></b>' : '—');
      return '<span class="as-nw">' + arrow + ' <b>' + esc(r.text) + '</b>' + (r.unit !== 'cfs' ? ' ≈ ' + r.cfs.toLocaleString('en-US') : '') + '</span>';
    };
    var btn = function (r, dir) {
      var ok = r && r.cfs != null, nx = ok ? rampStep(q, '', r.cfs, dir) : null;
      var t = ok ? 'Set the target to one step: ' + nx.toLocaleString('en-US') + ' cfs' : r && r.needRating ? 'The gage rating did not load' : 'No published ' + dir + '-ramp limit';
      return '<button type="button" class="as-auto" data-c="auto" data-dir="' + dir + '" title="' + esc(t) + '" aria-label="' + (dir === 'up' ? 'Ramp up one step' : 'Ramp down one step') + '"' + (ok ? '' : ' disabled') + '>' + (dir === 'up' ? '+' : '−') + '</button>';
    };
    // = inflow: Desired flow = the inflow, or one allowed step toward it
    var noRt = rd.needRating || (ru && ru.needRating), mi = !rd.unrestricted && !noRt ? matchInflow(q, siteInflow(code), rd.cfs, ru ? ru.cfs : null) : null;
    var mt = noRt ? 'The gage rating did not load' : !mi ? 'No inflow' : mi.clamped ? 'Inflow ' + mi.inflow.toLocaleString('en-US') + ': one step max → ' + mi.target.toLocaleString('en-US') : 'Target = inflow ' + mi.inflow.toLocaleString('en-US');
    var mbtn = '<button type="button" class="as-auto" data-c="match" data-t="' + (mi ? mi.target : '') + '" title="' + esc(mt) + '"' + (mi ? '' : ' disabled') + ' aria-label="Target = inflow">=in</button>';
    var tip, h;
    if (rd.unrestricted) { h = 'Ramp set at ' + esc(name(rd.below)); tip = rd.tip; }
    else {
      // the fish's day / night, so the two agree; not in the flood-season (high-flow) regime, whose limits are the same day and night
      var sn = /flood season/.test(rd.tip || '') ? null : sunState(RA, Date.now());
      h = 'Ramp ' + part(rd, '↓') + ' · ' + part(ru, '↑') + (sn ? ' <i class="as-dn ' + (sn.night ? 'n' : 'd') + '">' + (sn.fry ? 'night rate (fry)' : sn.night ? 'night' : 'day') + '</i>' : '');
      tip = [rd.tip, ru.tip].filter(Boolean).join(' | ');
    }
    box.innerHTML = '<span title="' + esc(tip || '') + '">' + h + '</span>';
    rb.innerHTML = btn(rd.unrestricted ? null : rd, 'down') + btn(rd.unrestricted ? null : ru, 'up') + mbtn;
  }
  // − ramp / + ramp: Desired flow (the target) = Current flow − one down-step / + one up-step, so the gate result is for
  // that step; Current flow stays as entered. Always one step from Current flow (clicks do not stack).
  // The period now at a site (js/ramps.js period()): release = Current flow, the site's inflow (6-h mean), the pool and
  // governing target (Dexter: Lookout Point's). Whatever is missing (USACE down) is left out: unsure.
  // The site's inflow: the 6-h mean of the live computed inflow; else (unless meanOnly) its latest reading. null without.
  function siteInflow(code, meanOnly) {
    var p = (H.projects || []).filter(function (x) { return x.code === code; })[0], sn = H.live && H.live.snap && H.live.snap.projects, d = p && sn ? sn[p.id] : null, s = d && d.inflow, now = Date.now();
    if (!s || !s.t || !s.t.length) return null;
    var sum = 0, k = 0;
    for (var i = s.t.length - 1; i >= 0 && s.t[i] > now - 6 * 3600e3; i--) if (s.v[i] != null) { sum += s.v[i]; k++; }
    if (k) return sum / k;
    if (meanOnly) return null;
    var l = H.latest ? H.latest(s) : null; return l ? l.v : null;
  }
  function periodNow(code, q) {
    var RA = H && H.ramps; if (!RA || !RA.period || !code) return null;
    var now = Date.now(), byC = function (c) { return (H.projects || []).filter(function (x) { return x.code === c; })[0]; }, p = byC(code), pc = byC(RA.POOL_OF[code] || code);
    var sn = H.live && H.live.snap && H.live.snap.projects, d = p && sn ? sn[p.id] : null, dp = pc && sn ? sn[pc.id] : null;
    var inf = siteInflow(code, true);
    var pl = dp && H.latest ? H.latest(dp.pool || dp.elev) : null, g = pc && H.trend && H.trend.govSeries ? H.trend.govSeries(pc.id, now, now) : null;
    var rel = parseFloat(q);
    return RA.period(code, { release: isFinite(rel) ? rel : null, inflow6h: inf, pool: pl ? pl.v : null, target: g ? g.now : null, t: now });
  }
  function autoRamp(dir) {
    var p = doc.getElementById('as-calc'), get = function (k) { return p.querySelector('[data-c="' + k + '"]').value; }, code = get('site');
    var pe = periodNow(code, get('q')), per = (st.perOv && st.perOv[code]) || (pe && pe.period) || null;
    var r = rampNowFor(H.ramps, code, get('q'), dir, Date.now(), rampStage(code) || null, per);
    if (!r || r.cfs == null) return;
    p.querySelector('[data-c="qd"]').value = rampStep(get('q'), '', r.cfs, dir);
    calcNow();
  }
  // "RO 2.10 ft ×2": the ×n is a menu of the possible counts when there is a choice; loading shows moving dots
  function rtLine(l) {
    if (l.text === '…') return '<div><span>' + esc(l.label) + '</span> <b class="as-dots" role="img" aria-label="loading"><i></i><i></i><i></i></b></div>';
    var m = /^(.*?)( ×\d+)?$/.exec(l.text), tail = l.opts.length > 1 ? ' <select data-open="' + esc(l.key) + '" aria-label="' + esc(l.label) + ' openings">' +
      l.opts.map(function (k) { return '<option value="' + k + '"' + (k === l.n ? ' selected' : '') + '>×' + k + '</option>'; }).join('') + '</select>' : esc(m[2] || '');
    return '<div><span>' + esc(l.label) + '</span> <b>' + esc(m[1]) + '</b>' + tail + '</div>';
  }
  function toggle(which) {
    var next = which && which !== 'close' && st.open !== which ? which : null;
    st.open = next;
    doc.getElementById('as-calc').hidden = next !== 'calc';
    doc.getElementById('as-chat').hidden = next !== 'chat';
    Array.prototype.forEach.call(doc.querySelectorAll('#as-dock [data-as]'), function (b) { b.setAttribute('aria-expanded', String(b.getAttribute('data-as') === next)); });
    if (next === 'calc') doc.querySelector('#as-calc input').focus();
    if (next === 'chat') { paint(); conf(); var ta = doc.querySelector('#as-chat textarea'); if (ta && !ta.disabled) ta.focus(); }
  }
  function paint(note) {
    var c = doc.getElementById('as-chat'); if (!c) return;
    var on = !!cfg().endpoint && !(st.conf && st.conf.enabled === false), box = c.querySelector('.as-msgs');
    var h = st.hist.map(function (m) {
      var meta = [];
      if (m.tools && m.tools.length) meta.push('used: ' + m.tools.slice(0, 4).map(function (t) { return String(t).replace(/^get_/, '').replace(/_/g, ' '); }).join(', '));
      if (m.asOf && isFinite(Date.parse(m.asOf))) meta.push('data as of ' + new Date(Date.parse(m.asOf)).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }));
      return '<div class="as-m as-' + (m.role === 'assistant' ? 'a' : 'u') + (m.refused ? ' as-refused' : '') + '">' + (m.role === 'assistant' ? md(m.content) : '<p>' + esc(m.content) + '</p>') +
        (m.sources && m.sources.length ? '<div class="as-src">' + m.sources.filter(function (s) { return s && /^https:\/\//.test(s.url || ''); }).slice(0, 4).map(function (s) { return '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.label || s.what || 'source') + ' ↗</a>'; }).join(' · ') + '</div>' : '') +
        (meta.length ? '<div class="as-meta">' + esc(meta.join(' · ')) + '</div>' : '') + '</div>';
    }).join('');
    if (!cfg().endpoint) h += '<div class="as-note">Assistant not connected yet</div>';
    else if (!on) h += '<div class="as-note">' + esc(NOTE.off) + '</div>';
    if (on && st.conf && st.conf.passcodeRequired && !load('sessionStorage', PASS, '')) h += '<form class="as-pass"><input type="password" maxlength="64" placeholder="Passcode" aria-label="Passcode"><button type="submit">OK</button></form>';
    else if (st.busy) h += '<div class="as-m as-a as-think"><i></i><i></i><i></i></div>';
    if (note) h += '<div class="as-note' + (note.warn ? ' as-warn' : '') + '">' + esc(note.text) + (note.retry ? ' · <button type="button" class="as-retry" data-retry>Try again</button>' : '') + '</div>';
    if (!st.hist.length && on && !st.busy && !note) h = '<div class="as-hello">Ask about pools, releases, river gauges or rain. Answers use the same live data as this site.</div>' + h;
    box.innerHTML = h; box.scrollTop = box.scrollHeight;
    var rb = box.querySelector('[data-retry]'); if (rb) rb.addEventListener('click', retry);
    var pf = box.querySelector('.as-pass');
    if (pf) pf.addEventListener('submit', function (e) { e.preventDefault(); save('sessionStorage', PASS, pf.querySelector('input').value); paint(); });
    c.querySelector('.as-chips').innerHTML = st.hist.length ? '' : CHIPS.map(function (t) { return '<button type="button" class="as-chip" data-chip="' + esc(t) + '"' + (on ? '' : ' disabled') + '>' + esc(t) + '</button>'; }).join('');
    var ta = c.querySelector('textarea'), sb = c.querySelector('form button');
    ta.disabled = sb.disabled = !on || st.busy;
  }
  // The Worker's GET /config (once): { enabled, turnstileSiteKey, passcodeRequired, limits, disclaimer }.
  function conf() {
    if (st.confP) return st.confP;
    var u = configUrl(cfg().endpoint);
    st.confP = !u ? Promise.resolve(null) : fetch(u).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { st.conf = j; paint(); return j; }, function () { return null; });
    return st.confP;
  }
  function siteKey() { return (st.conf && st.conf.turnstileSiteKey) || cfg().turnstileSiteKey || null; }
  // ---- Cloudflare Turnstile (only with a site key): one widget in the panel, one check at a time ----------------------
  // token() -> { ok: true, t } | { ok: false, why: 'blocked' (the script did not load) | 'timeout' (it never asked or
  // answered) | 'error' (a Turnstile error or an expired challenge; code) }. A check the person is in the middle of is
  // never cut short or reset: the wait has no limit while the challenge shows.
  var TS_WAIT = 20000, TS_FRESH = 240000;
  function tsBox() { return doc.querySelector('#as-chat .as-ts'); }
  function tsShow(on) { var b = tsBox(); if (b) b.classList.toggle('as-ts-on', !!on); st.tsAsk = !!on; }
  function turnstile() {
    if (st.tsP) return st.tsP;
    st.tsP = new Promise(function (res) {
      if (root.turnstile) return res(true);
      var s = doc.createElement('script'); s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.async = true;
      s.onload = function () { res(!!root.turnstile); };
      s.onerror = function () { st.tsP = null; if (s.parentNode) s.parentNode.removeChild(s); res(false); };   // a later try loads it again
      doc.head.appendChild(s);
    });
    return st.tsP;
  }
  // The answer to the check in flight (from Turnstile's callbacks or the timer), once.
  function tsDone(v) { var f = st.tsDone; st.tsDone = null; clearTimeout(st.tsTimer); tsShow(false); if (f) f(v); else if (v.ok && v.t) { st.ts = v.t; st.tsAt = Date.now(); } }
  function tsTimer() {
    clearTimeout(st.tsTimer);
    st.tsTimer = setTimeout(function () { if (st.tsAsk) tsTimer(); else tsDone({ ok: false, why: 'timeout' }); }, TS_WAIT);
  }
  function token() {
    var key = siteKey();
    if (!key) return Promise.resolve({ ok: true, t: null });
    if (st.tsFlight) return st.tsFlight;
    if (st.ts && Date.now() - st.tsAt < TS_FRESH) { var t0 = st.ts; st.ts = null; return Promise.resolve({ ok: true, t: t0 }); }   // fresh and unused
    st.tsFlight = turnstile().then(function (ok) {
      if (!ok) return { ok: false, why: 'blocked' };
      return new Promise(function (res) {
        st.tsDone = res; tsTimer();
        try {
          if (st.wid == null) {
            st.wid = root.turnstile.render(tsBox(), { sitekey: key, size: 'flexible', appearance: 'interaction-only', execution: 'execute',
              'before-interactive-callback': function () { tsShow(true); },
              'after-interactive-callback': function () { tsShow(false); tsTimer(); },
              callback: function (t) { tsDone({ ok: true, t: t }); },
              'error-callback': function (code) { tsDone({ ok: false, why: 'error', code: String(code || 'error') }); return true; },
              'expired-callback': function () { tsDone({ ok: false, why: 'error', code: 'expired' }); },
              'timeout-callback': function () { tsDone({ ok: false, why: 'error', code: 'timeout' }); } });
          } else root.turnstile.reset(st.wid);   // no check is in flight here
          root.turnstile.execute(st.wid);
        } catch (e) { tsDone({ ok: false, why: 'error', code: 'widget' }); }
      });
    }).then(function (v) { st.tsFlight = null; return v; });
    return st.tsFlight;
  }
  function post(t) {
    var b = body(st.hist, H && H.basinId ? H.basinId() : 'willamette', root.location.hash, t, load('sessionStorage', SESS, null)), hd = { 'Content-Type': 'application/json' }, pc = load('sessionStorage', PASS, '');
    if (pc) hd['X-Chat-Passcode'] = pc;
    return fetch(cfg().endpoint, { method: 'POST', headers: hd, body: JSON.stringify(b) }).then(function (r) {
      return r.json().then(function (j) { return outcome(r.status, j); }, function () { return outcome(r.status, null); });
    }).then(null, function () { return outcome(0, null); });
  }
  function send(text) {
    text = String(text || '').trim().slice(0, MAX);
    if (!text || st.busy || !cfg().endpoint) return;
    var ta = doc.querySelector('#as-chat textarea'); ta.value = ''; ta.style.height = 'auto';
    st.hist.push({ role: 'user', content: text }); save('sessionStorage', HIST, st.hist.slice(-40));
    run();
  }
  // Ask for the last question in the history. No session yet: a Turnstile token first (when the Worker has a site key);
  // asked again by the Worker: one more token, once. A failed check says why, with "Try again".
  function run() {
    st.busy = true; paint();
    var ask = function () { return token().then(function (v) { return v.ok ? post(v.t) : { kind: 'verify', v: v }; }); };
    conf().then(function () { return load('sessionStorage', SESS, null) ? post(null) : ask(); }).then(function (o) {
      return o.kind === 'verify' && !o.v ? ask() : o;
    }).then(function (o) {
      st.busy = false;
      if (o.kind === 'reply') {
        if (o.session) save('sessionStorage', SESS, o.session);
        st.hist.push({ role: 'assistant', content: o.text, sources: o.sources, tools: o.tools, asOf: o.asOf, refused: o.refused }); save('sessionStorage', HIST, st.hist.slice(-40)); paint();
      } else {
        if (o.kind === 'verify') save('sessionStorage', SESS, null);
        if (o.kind === 'passcode') save('sessionStorage', PASS, '');
        paint({ warn: true, text: o.kind === 'verify' ? verifyNote(o.v) : (NOTE[o.kind] || o.text) + (o.detail ? ' (' + o.detail + ')' : ''), retry: o.kind === 'verify' || o.kind === 'offline' });
      }
    });
  }
  function retry() { var last = st.hist[st.hist.length - 1]; if (!st.busy && last && last.role === 'user') run(); }

  // The fish's day / night: the ring and the label, every minute.
  var fSun = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }) : null;
  function paintSun() {
    var dock = doc.getElementById('as-dock'), RA = H && H.ramps, ss = sunState(RA, Date.now()), tx = sunText(ss, function (t) { return fSun ? fSun.format(t) : ''; });
    if (!dock || !tx) return;
    var fish = dock.querySelector('.as-fish'), ring = dock.querySelector('[data-as-sun]'), lab = dock.querySelector('[data-as-sunl]');
    fish.classList.remove('is-day', 'is-night', 'is-soon'); tx.cls.split(' ').forEach(function (c) { if (c) fish.classList.add(c); });
    lab.className = 'as-sunl ' + tx.cls;
    ring.innerHTML = sunRing(ss);
    lab.innerHTML = '<b>' + esc(tx.line) + '</b>' + (tx.line2 ? '<i>' + esc(tx.line2) + '</i>' : '');
    lab.title = tx.tip; fish.title = 'Ask about flows, pools, rain · ' + tx.tip;
  }

  // Open the calculator on a site (Compare cards, the trend recorder): as picking it in the menu (Current flow filled).
  function openCalc(code) {
    if (!doc || !doc.body) return false;
    build();
    var p = doc.getElementById('as-calc'), sel = p && p.querySelector('[data-c="site"]');
    if (!sel || !Array.prototype.some.call(sel.options, function (o) { return o.value === code; })) return false;
    if (sel.value !== code) { sel.value = code; sel.dispatchEvent(new Event('change')); }
    if (st.open !== 'calc') toggle('calc');
    return true;
  }
  // Sites the calculator offers (the board's dams of this basin).
  function calcSites() { var prj = H && H.boardProjects ? H.boardProjects() : (H && H.projects) || []; return prj.map(function (p) { return p.code; }); }
  api.openCalc = openCalc; api.calcSites = calcSites; api.CALC_ICON = CALC_ICON;
  function start() { if (doc.body) build(); }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
  api.open = toggle; api.state = st;
  return api;
});
