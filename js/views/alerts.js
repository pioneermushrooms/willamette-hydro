/*
 * Alert settings (#/alerts): phone-alert thresholds per project, rain basin and flood gauge, over shared defaults.
 * Reads data/alerts/config.json (+ state.json for the last alerts, backtest.json for "~N/mo" when present).
 * Saving commits config.json through the GitHub contents API with a fine-grained token the owner pastes once; the
 * token stays in this browser's localStorage and is sent only to api.github.com. "Copy settings" is the fallback.
 */
(function (root) {
  'use strict';
  var H = root.HYDRO = root.HYDRO || {};
  H.views = H.views || {};
  var A = H.alertsConfig;
  var REPO = 'pioneermushrooms/willamette-hydro', FILE = 'data/alerts/config.json', API = 'https://api.github.com/repos/' + REPO + '/contents/' + FILE;
  var TOKEN_KEY = 'wvhd:gh-token', MSG = 'Alert settings (from setup page)';
  var GROUPS = [['Willamette', ['HCR', 'LOP', 'DEX', 'FAL', 'COT', 'DOR', 'CGR', 'BLU', 'FRN']], ['Santiam', ['DET', 'BCL', 'GPR', 'FOS']]];
  var st = { el: null, base: null, cfg: null, sha: null, src: '', state: null, bt: null, busy: false, msg: '', msgCls: '' };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { if (n == null || !isFinite(n)) return '—'; return (+n).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  var fT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function proj(code) { return H.projects.filter(function (p) { return p.code === code; })[0]; }
  function station(id) { return H.stations.filter(function (s) { return s.id === id; })[0]; }
  function gauges() { return Object.keys((H.nwps && H.nwps.LIDS) || {}).filter(function (id) { return H.nwps.LIDS[id]; }); }
  function basins() { return Object.keys((st.cfg && st.cfg.rain && st.cfg.rain.basins) || {}); }
  function known() { return { projects: H.projects.map(function (p) { return p.code; }), rain: basins(), flood: gauges() }; }

  // ---- Token (this browser only) ---------------------------------------------------------------------------
  function token() { try { return root.localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) { try { if (t) root.localStorage.setItem(TOKEN_KEY, t); else root.localStorage.removeItem(TOKEN_KEY); } catch (e) { /* storage blocked */ } }
  function gh(method, body) {
    var opt = { method: method, cache: 'no-store', headers: { Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(API + (method === 'GET' ? '?ref=main' : ''), opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.message || 'HTTP ' + r.status); e.status = r.status; throw e; } return j; });
    });
  }
  function b64enc(s) { return root.btoa(unescape(encodeURIComponent(s))); }
  function b64dec(s) { return decodeURIComponent(escape(root.atob(String(s).replace(/\s/g, '')))); }
  function ghError(e) {
    if (e.status === 401) return 'GitHub refused the token (expired or wrong).';
    if (e.status === 403 || e.status === 404) return 'The token can’t write this repo: it needs Contents: Read and write on ' + REPO + '.';
    return 'GitHub: ' + e.message;
  }

  // ---- Loading ----------------------------------------------------------------------------------------------
  function getJSON(path) { return fetch(path, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }); }
  // The file from GitHub (newest, with its sha) when a token is set, else the site's copy.
  function loadConfig() {
    if (token()) return gh('GET').then(function (j) { return { cfg: JSON.parse(b64dec(j.content)), sha: j.sha, src: 'GitHub' }; }, function (e) { st.msg = ghError(e); st.msgCls = 'bad'; return siteConfig(); });
    return siteConfig();
  }
  function siteConfig() { return getJSON(FILE).then(function (c) { return { cfg: c, sha: null, src: 'the site' }; }); }
  function load() {
    st.busy = true; paint();
    Promise.all([loadConfig(), getJSON('data/alerts/state.json').catch(function () { return null; }), getJSON('data/alerts/backtest.json').catch(function () { return null; }),
      getJSON('data/alerts/forecast-backtest.json').catch(function () { return null; }), getJSON('data/alerts/ramp-backtest.json').catch(function () { return null; })]).then(function (r) {
      st.base = A.normalize(r[0].cfg); st.cfg = A.normalize(r[0].cfg); st.sha = r[0].sha; st.src = r[0].src; st.state = r[1]; st.bt = r[2]; st.fbt = r[3]; st.rbt = r[4]; st.busy = false;
      render();
    }, function (e) { st.busy = false; st.msg = 'Couldn’t load the settings: ' + e.message; st.msgCls = 'bad'; render(); });
  }

  // ---- Saving -----------------------------------------------------------------------------------------------
  function save() {
    var errs = A.validate(st.cfg, known());
    if (errs.length) { st.msg = 'Not saved: ' + errs.join('; '); st.msgCls = 'bad'; paint(); return; }
    if (!token()) { st.msg = 'Add a GitHub token first (below), or use Copy settings.'; st.msgCls = 'bad'; paint(); var i = st.el.querySelector('[data-al-token-in]'); if (i) i.focus(); return; }
    st.busy = true; st.msg = 'Saving…'; st.msgCls = ''; paint();
    // Newest file first: when it differs from what this page loaded, re-apply the edits to it and ask again.
    gh('GET').then(function (j) {
      var remote = A.normalize(JSON.parse(b64dec(j.content)));
      if (JSON.stringify(remote) !== JSON.stringify(st.base)) return conflict(remote, j.sha);
      return gh('PUT', { message: MSG, content: b64enc(A.serialize(st.cfg)), sha: j.sha, branch: 'main' }).then(function (r) {
        st.base = JSON.parse(JSON.stringify(st.cfg)); st.sha = r.content && r.content.sha; st.src = 'GitHub';
        var c = r.commit || {};
        st.msg = 'Saved · <a href="' + esc(c.html_url || '#') + '" target="_blank" rel="noopener">commit ' + esc(String(c.sha || '').slice(0, 7)) + '</a> · the alerts use it from the next run (≤ 15 min).'; st.msgCls = 'ok';
      }, function (e) {
        if (e.status === 409 || (e.status === 422 && /sha/i.test(e.message))) return gh('GET').then(function (j2) { return conflict(A.normalize(JSON.parse(b64dec(j2.content))), j2.sha); });
        throw e;
      });
    }).catch(function (e) { st.msg = ghError(e); st.msgCls = 'bad'; }).then(function () { st.busy = false; render(); });
  }
  function conflict(remote, sha) {
    var ch = A.changes(st.base, st.cfg);
    st.base = remote; st.cfg = A.applyChanges(remote, ch); st.sha = sha;
    st.msg = 'The file changed on GitHub meanwhile. Your edits are applied to the newer version: check them and save again.'; st.msgCls = 'warn';
  }
  function copy() {
    var txt = A.serialize(st.cfg), done = function () { st.msg = 'Settings copied. Paste them into ' + FILE + ' on GitHub.'; st.msgCls = 'ok'; paint(); };
    if (root.navigator && navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, fallback);
    else fallback();
    function fallback() {
      var ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { st.msg = 'Copy failed: select the text in the file instead.'; st.msgCls = 'bad'; paint(); }
      document.body.removeChild(ta);
    }
  }

  // ---- Table ------------------------------------------------------------------------------------------------
  // Cell id: group|key|type|field (key "*" = defaults).
  function inputHTML(group, key, type, field) {
    var spec = A.SPEC[group === 'project' ? type : group][field], id = [group, key, type, field].join('|');
    if (spec.kind === 'bool') return '<input type="checkbox" data-al="' + id + '" aria-label="' + esc(field) + '">';
    if (spec.kind === 'choice') return '<select data-al="' + id + '" title="' + esc(CHOICE_TIP[field] || '') + '">' + spec.values.map(function (v) { return '<option value="' + v + '">' + v + '</option>'; }).join('') + '</select>';
    if (spec.kind === 'cat') return '<select data-al="' + id + '">' + A.CATS.map(function (c) { return '<option value="' + c + '">' + (H.nwps ? H.nwps.LABEL[c] : c) + '</option>'; }).join('') + '</select>';
    var lim = PCT[field] ? [spec.min * 100, spec.max * 100] : [spec.min, spec.max];
    return '<input type="number" inputmode="decimal" data-al="' + id + '" min="' + lim[0] + '" max="' + lim[1] + '" step="' + (spec.kind === 'int' ? 1 : 0.1) + '" data-lim="' + lim[0] + '–' + fmt(lim[1]) + '" title="' + lim[0] + '–' + fmt(lim[1]) + '">';
  }
  function rateHTML(group, key, type) { return A.hasRates(st.bt, group) ? '<td class="al-rate mono" data-al-rate="' + [group, key, type].join('|') + '"></td>' : ''; }
  var PCT = { pct: 1, frac: 1 };   // fractions shown as %
  var COLS = { release: ['on', 'pct', 'cfs', 'meanHours'], surge: ['on', 'cfs', 'frac', 'quietHours', 'rainIn'], gage: ['on', 'negCfs', 'flatHours', 'gapHours'], net: ['on', 'cfs', 'holdHours', 'meanHours'], netAccel: ['on', 'cfsPerHour', 'hours', 'meanHours'], diverge: ['on', 'cfsPerHour', 'ratio', 'hours', 'direction'], netFlip: ['on', 'minCfs', 'pct', 'meanHours'], poolfc: ['on', 'hours', 'confidence'], ramp: ['on'] };
  var CHOICE_TIP = { confidence: 'line: the forecast line passes the target · band: its whole band does', direction: 'fill: inflow pulling away from outflow · draft: outflow pulling away · both' };
  var HEAD = { confidence: 'when', on: 'On', pct: '%', frac: '%', quietHours: 'calm h', rainIn: 'rain in', negCfs: '< −cfs', flatHours: 'flat h', gapHours: 'gap h', cfs: 'cfs', meanHours: 'avg h', holdHours: 'hold h', cfsPerHour: 'cfs/h', hours: 'over h', minCfs: '± cfs', ratio: '× prev', direction: 'way' };
  var HTIP = { frac: 'And this share above the recent baseline', quietHours: 'Baseline: inflow steady for these hours before', rainIn: 'With less basin rain than this over 12 h it is sent as a suspect gage', negCfs: 'Inflow below −this is impossible', flatHours: 'Reading unchanged this long', gapHours: 'No reading this long', meanHours: 'Compare averages over these hours (24 smooths hourly peaking)', holdHours: 'Hours it must last', hours: 'Hours the change is measured over', minCfs: 'Net at least this (and this % of the release) for 2 h', ratio: 'And this many times the rate in the window before' };
  var TYPE_HEAD = { release: ['Release change', 'Alert when the release changes by both this % and these cfs'], net: ['Net flow', 'Alert when inflow − outflow stays past ± this'],
    netAccel: ['Net flow change', 'Alert when net flow changes this fast'], diverge: ['Divergence accelerating', 'Alert when inflow and outflow pull apart faster and faster'], netFlip: ['Fill ↔ draft', 'Alert when a filling pool starts drafting, or the reverse'], surge: ['Inflow surge', 'Alert when inflow jumps this much above its recent baseline'], gage: ['Gage check', 'Alert on impossible, stuck or missing readings'], poolfc: ['Pool forecast', 'Alert when the pool forecast passes the target within these hours'],
    ramp: ['Ramp limit', 'Alert when the release changes faster than the published ramp limit (confirmed by the USGS gage, held 2 h)'] };
  var FC_TH = '<th title="Alerts a month and share of false alarms at this setting, last year">~/mo · false</th>';
  // Forecast-alert rate cell (painted from data/alerts/forecast-backtest.json).
  function fcRateHTML(key) { return st.fbt ? '<td class="al-rate mono" data-al-fc="' + key + '"></td>' : ''; }
  var RATE_TH = '<th title="Alerts a month at this setting, last year">~/mo</th>';
  // Ramp-alert rate cell (data/alerts/ramp-backtest.json, scripts/alerts-ramp-backtest.js).
  function rampRateHTML(code) { var p = st.rbt && code && st.rbt.projects && st.rbt.projects[code]; return st.rbt ? '<td class="al-rate mono"' + (p ? ' title="' + p.alerts + ' alerts in the backtest year">~' + fmt(p.perMonth, 1) : '>') + '</td>' : ''; }
  // Net flow / net-flow change are superseded by surge / gage: shown only on request (remembered) or when a project uses them.
  var NET_KEY = 'wvhd:alerts-net';
  function netShown() {
    try { if (localStorage.getItem(NET_KEY) === '1') return true; } catch (e) { /* default */ }
    var c = st.cfg; if (!c) return false;
    return ['net', 'netAccel'].some(function (t) { return (c.defaults[t] && c.defaults[t].on) || Object.keys(c.projects || {}).some(function (k) { return c.projects[k][t] && c.projects[k][t].on; }); });
  }
  function shownTypes() { var n = netShown(); return A.PROJECT_TYPES.filter(function (t) { return COLS[t] && (n || (t !== 'net' && t !== 'netAccel')); }); }
  function projRow(code) {
    var p = code === '*' ? null : proj(code), cells = '';
    shownTypes().forEach(function (t) {
      if (t === 'ramp') {
        if (p && A.RAMP_DAMS.indexOf(code) < 0) { cells += '<td colspan="' + (1 + (st.rbt ? 1 : 0)) + '" class="al-na" title="' + (code === 'LOP' ? 'No ramp limit: releases into Dexter Lake' : 'Not covered by the ramp alert') + '">—</td>'; return; }
        cells += '<td>' + inputHTML('project', code, t, 'on') + '</td>' + rampRateHTML(p ? code : null); return;
      }
      if (t === 'poolfc' && p && A.NO_POOLFC.indexOf(code) >= 0) { cells += '<td colspan="' + (COLS[t].length + (st.fbt ? 1 : 0)) + '" class="al-na" title="Power pool: no forecast alert">—</td>'; return; }
      COLS[t].forEach(function (f) { cells += '<td>' + inputHTML('project', code, t, f) + '</td>'; });
      cells += t === 'poolfc' ? fcRateHTML(p ? code : '*') : rateHTML('project', p ? code : '*', t);
    });
    return '<tr class="' + (p ? '' : 'al-def') + '"><th scope="row">' + (p ? '<b>' + code + '</b> <span class="al-nm">' + esc(p.name) + '</span>' : '<b>Defaults</b>') +
      (p ? '<button type="button" class="al-reset" data-al-reset="project|' + code + '" title="Use the defaults">↺</button>' : '') + '</th>' + cells + '</tr>';
  }
  function simpleRow(group, key, label) {
    var cells = '';
    Object.keys(A.SPEC[group]).forEach(function (f) { cells += '<td>' + inputHTML(group, key, group, f) + '</td>'; });
    return '<tr class="' + (key === '*' ? 'al-def' : '') + '"><th scope="row">' + (key === '*' ? '<b>Defaults</b>' : esc(label)) +
      (key === '*' ? '' : '<button type="button" class="al-reset" data-al-reset="' + group + '|' + esc(key) + '" title="Use the defaults">↺</button>') + '</th>' + cells + rateHTML(group, key, group) + '</tr>';
  }
  function tables() {
    var pr = A.hasRates(st.bt, 'project'), ncol = 1;
    var nets = netShown(), h = '<h3 class="al-h">Dams <button type="button" class="al-netsw" data-al-net aria-pressed="' + nets + '" title="Net flow and net-flow change (replaced by Inflow surge and Gage check)">' + (nets ? 'hide' : 'show') + ' net-flow columns</button></h3><div class="al-scroll"><table class="al-tbl"><thead><tr><th rowspan="2" class="al-site">Project</th>', h2 = '<tr>';
    shownTypes().forEach(function (t) {
      var fc = t === 'poolfc', rp = t === 'ramp', n = COLS[t].length + ((fc ? st.fbt : rp ? st.rbt : pr) ? 1 : 0); ncol += n;
      h += '<th colspan="' + n + '" title="' + TYPE_HEAD[t][1] + '">' + TYPE_HEAD[t][0] + '</th>';
      h2 += COLS[t].map(function (f) { return '<th' + (HTIP[f] && !fc ? ' title="' + HTIP[f] + '"' : fc && f === 'hours' ? ' title="Forecast hours ahead"' : '') + '>' + (t === 'net' && f === 'cfs' ? '± cfs' : fc && f === 'hours' ? 'within h' : HEAD[f]) + '</th>'; }).join('') + (fc ? (st.fbt ? FC_TH : '') : rp ? (st.rbt ? RATE_TH : '') : pr ? RATE_TH : '');
    });
    h += '</tr>' + h2 + '</tr></thead><tbody>' + projRow('*');
    GROUPS.forEach(function (g) {
      h += '<tr class="al-grp"><th colspan="' + ncol + '"><span>' + g[0] + '</span></th></tr>' + g[1].filter(proj).map(projRow).join('');
    });
    h += '</tbody></table></div>';
    h += '<div class="al-two"><div><h3 class="al-h">Heavy rain (basin average)</h3><div class="al-scroll"><table class="al-tbl"><thead><tr><th class="al-site">Basin</th><th>On</th><th title="Rain in the next 24 h, in">24 h in</th><th title="Rain in the next 72 h, in">72 h in</th>' + (A.hasRates(st.bt, 'rain') ? RATE_TH : '') + '</tr></thead><tbody>' +
      simpleRow('rain', '*') + basins().map(function (b) { return simpleRow('rain', b, b); }).join('') + '</tbody></table></div>' +
      '<div class="al-brief al-ms" data-al-rise-row><span class="al-bi" title="While a rain alert is active, alert again when its forecast rises by both">Again if the forecast rises</span>' +
      '<label class="al-bi">≥ <input type="number" inputmode="decimal" min="0.01" max="20" step="0.1" data-al-rise="rain|riseIn"> in</label>' +
      '<label class="al-bi">and ≥ <input type="number" inputmode="numeric" min="5" max="1000" step="5" data-al-rise="rain|riseFrac"> %</label>' +
      '<label class="al-bi" title="A note when an active rain alert clears because the forecast eased"><input type="checkbox" data-al-rise="rain|downgrade"> note when it eases</label></div></div>';
    h += '<div><h3 class="al-h">Flood forecasts (NWS)</h3><div class="al-scroll"><table class="al-tbl"><thead><tr><th class="al-site">Gauge</th><th>On</th><th title="Lowest NWS flood category that alerts">From</th>' + (A.hasRates(st.bt, 'flood') ? RATE_TH : '') + '</tr></thead><tbody>' +
      simpleRow('flood', '*') + gauges().map(function (id) { var s = station(id); return simpleRow('flood', id, s ? s.name : id); }).join('') + '</tbody></table></div>' +
      '<div class="al-brief al-ms" data-al-rise-row><label class="al-bi" title="While a flood alert is active, alert again when the forecast crest rises this much">Again if the crest rises ≥ <input type="number" inputmode="decimal" min="0.05" max="20" step="0.1" data-al-rise="flood|riseFt"> ft</label></div>' +
      '<div class="al-brief al-ms" data-al-ms-row><label class="al-bi" title="NWS flow forecast at Salem / Albany below the minimum"><input type="checkbox" data-al-ms="on"> Salem / Albany forecast below their minimum</label>' +
      '<label class="al-bi">within <input type="number" inputmode="numeric" min="1" max="10" step="1" data-al-ms="days"> days</label></div></div></div>';
    return h;
  }

  // ---- Last alerts (state.json) -----------------------------------------------------------------------------
  function lastAlerts() {
    var s = st.state || {}, items = Object.keys(s).filter(function (k) { return s[k] && s[k].at; }).map(function (k) { return { k: k, v: s[k] }; })
      .sort(function (a, b) { return b.v.at - a.v.at; }).slice(0, 20);
    if (!items.length) return '<p class="na">No alerts sent yet.</p>';
    return '<ul class="al-last">' + items.map(function (it) {
      var i = it.k.indexOf(':'), type = it.k.slice(0, i), key = it.k.slice(i + 1), v = it.v, p = proj(key), nm = p ? p.name : station(key) ? station(key).name : key, txt;
      if (type === 'release') txt = nm + ' release ' + fmt(v.from) + ' → ' + fmt(v.to) + ' cfs';
      else if (type === 'rain') txt = 'Heavy rain ahead: ' + nm + (v.next24 != null ? ' · ' + fmt(v.next24, 1) + ' in 24 h · ' + fmt(v.next72, 1) + ' in 72 h' : '');
      else if (type === 'flood') txt = 'Flood forecast: ' + nm + (v.cat ? ' · ' + (H.nwps ? H.nwps.LABEL[v.cat] : v.cat) + (v.stage != null ? ', ' + fmt(v.stage, 1) + ' ft' : '') : ' · cleared');
      else if (type === 'net') txt = nm + ' net flow ' + (v.net != null ? (v.net > 0 ? '+' : '−') + fmt(Math.abs(v.net)) + ' cfs' : '');
      else if (type === 'diverge') txt = nm + ' divergence accelerating' + (v.rates ? ' (' + v.rates.map(function (r) { return (r > 0 ? '+' : '−') + fmt(Math.abs(r)); }).join(' → ') + ' cfs/h)' : '');
      else if (type === 'netFlip') txt = nm + ' now ' + (v.sign > 0 ? 'filling' : 'drafting') + (v.net != null ? ' (net ' + (v.net > 0 ? '+' : '−') + fmt(Math.abs(v.net)) + ' cfs)' : '');
      else if (type === 'ramp') txt = nm + ' ramp limit' + (v.last ? ': ' + v.last : '');
      else if (type === 'netAccel') txt = nm + ' net flow changing ' + (v.rate != null ? fmt(v.rate) + ' cfs/h' : '');
      else txt = it.k;
      return '<li><time class="mono">' + fT.format(new Date(v.at)) + '</time> ' + esc(txt) + '</li>';
    }).join('') + '</ul>';
  }

  // ---- Page -------------------------------------------------------------------------------------------------
  // ---- Forecast alerts: rates (pool forecast) and the mainstem row ----
  function fcText(r) { return r ? (r.approx ? '≈' : '~') + fmt(r.perMonth, 1) + (r.falseAlarm != null ? ' · ' + Math.round(r.falseAlarm * 100) + '%' : '') : ''; }
  function paintFc(c) {
    if (!st.el || !c) return;
    st.el.querySelectorAll('[data-al-fc]').forEach(function (td) {
      var key = td.getAttribute('data-al-fc'), r = key === '*' ? null : A.fcRate(st.fbt, key, A.effective(c, 'project', key, 'poolfc'));
      td.textContent = fcText(r);
      td.title = r ? '~' + fmt(r.perMonth, 1) + ' alerts a month' + (r.falseAlarm != null ? ', ' + Math.round(r.falseAlarm * 100) + '% false alarms' : '') + '; warned of ' + r.warned + ' of ' + r.realCrossings + ' crossings (' + r.hours + ' h, ' + r.confidence + (r.approx ? ', nearest run' : '') + ')' : '';
    });
    paintRise(c);
    var row = st.el.querySelector('[data-al-ms-row]'), m = c.mainstemFc;
    if (!row || !m) return;
    row.querySelectorAll('[data-al-ms]').forEach(function (i) {
      if (document.activeElement === i) return;
      if (i.type === 'checkbox') i.checked = !!m.on; else { i.value = String(m.days); i.disabled = !m.on; }
    });
  }
  // Forecast-rise settings (top-level rain / flood): riseFrac shown as %.
  function paintRise(c) {
    if (!st.el || !c) return;
    st.el.querySelectorAll('[data-al-rise]').forEach(function (i) {
      if (document.activeElement === i) return;
      var p = i.getAttribute('data-al-rise').split('|'), v = c[p[0]] ? c[p[0]][p[1]] : null;
      if (i.type === 'checkbox') i.checked = !!v; else i.value = v == null ? '' : String(p[1] === 'riseFrac' ? Math.round(v * 100) : v);
      i.disabled = !(c[p[0]] && c[p[0]].on);
    });
  }
  function onRise(inp) {
    var p = inp.getAttribute('data-al-rise').split('|'), g = st.cfg && st.cfg[p[0]], spec = A.RISE[p[0]][p[1]], v;
    if (!g) return;
    if (spec.kind === 'bool') v = inp.checked;
    else {
      v = parseFloat(inp.value); if (p[1] === 'riseFrac') v = Math.round(v) / 100;
      var ok = isFinite(v) && v >= spec.min && v <= spec.max; inp.classList.toggle('bad', !ok); if (!ok) return;
    }
    g[p[1]] = v;
    paint();
  }
  function onMs(inp) {
    var m = st.cfg && st.cfg.mainstemFc, k = inp.getAttribute('data-al-ms');
    if (!m) return;
    if (k === 'on') m.on = inp.checked;
    else { var v = Math.round(+inp.value), ok = v >= 1 && v <= 10; inp.classList.toggle('bad', !ok); if (!ok) return; m.days = v; }
    paint();
  }

  // ---- Morning brief (one message a day; scripts/brief.js) ----
  var BRIEF_LAB = { releases: ['Releases', 'Overnight release changes'], pools: ['Pools', 'Pools far from target or moving fast'], rain: ['Rain', 'Basin rain, past and next 24 h'],
    crests: ['Crests', 'NWS crests at or above action stage'], mainstem: ['Mainstem', 'Salem and Albany vs their minimum'], alerts: ['Alerts', 'Alerts still active or sent in the last 24 h'] };
  // ---- Site events (the bell's feed, sent to the phone once; scripts/alerts-events.js) ----
  var EV_LAB = { rain: 'Rain', wind: 'Wind', fire: 'Fire', alert: 'Alerts', power: 'Power', forecast: 'Forecasts' };
  function eventsHTML() {
    if (!A.EVENT_KINDS) return '';
    return '<h3 class="al-h">Site events</h3><div class="al-brief" data-al-ev-row>' +
      '<label class="al-bi"><input type="checkbox" data-al-ev="on"> On</label>' +
      '<label class="al-bi" title="Red events in the bell"><input type="checkbox" data-al-ev="alert"> Critical (red)</label>' +
      '<label class="al-bi" title="Amber events in the bell"><input type="checkbox" data-al-ev="watch"> Watch (amber)</label>' +
      '<span class="al-bs" role="group" aria-label="Kinds">' + A.EVENT_KINDS.map(function (k) { return '<label class="al-bi"><input type="checkbox" data-al-ev="kind|' + k + '"> ' + (EV_LAB[k] || k) + '</label>'; }).join('') + '</span>' +
      '<span class="hint">Same events as the bell, sent once.</span>' + lastEvent() + '</div>';
  }
  // The newest site event sent to the phone (state.json 'event:<id>').
  function lastEvent() {
    var s = st.state || {}, best = null;
    Object.keys(s).forEach(function (k) { if (/^event:/.test(k) && s[k] && s[k].at && (!best || s[k].at > best.at)) best = s[k]; });
    return best ? ' <span class="hint">last sent ' + esc(fT.format(new Date(best.at))) + ' (' + esc(EV_LAB[best.kind] || best.kind || '') + ')</span>' : '';
  }
  function paintEvents(c) {
    var row = st.el.querySelector('[data-al-ev-row]'), e = c && c.events;
    if (!row || !e || typeof e !== 'object') return;
    row.querySelectorAll('[data-al-ev]').forEach(function (i) {
      var k = i.getAttribute('data-al-ev'), p = k.split('|');
      i.checked = p[0] === 'kind' ? !!(e.kinds && e.kinds[p[1]]) : !!e[k];
      if (k !== 'on') i.disabled = !e.on || (p[0] === 'kind' && !e.alert && !e.watch);
    });
  }
  function onEv(inp) {
    var e = st.cfg && st.cfg.events, p = inp.getAttribute('data-al-ev').split('|');
    if (!e || typeof e !== 'object') return;
    if (p[0] === 'kind') { e.kinds = e.kinds || {}; e.kinds[p[1]] = inp.checked; } else e[p[0]] = inp.checked;
    paint();
  }
  function briefHTML() {
    var hrs = ''; for (var h = 0; h < 18; h++) hrs += '<option value="' + h + '">' + (h < 10 ? '0' : '') + h + ':00</option>';
    return '<h3 class="al-h">Morning brief</h3><div class="al-brief" data-al-brief-row>' +
      '<label class="al-bi"><input type="checkbox" data-al-brief="on"> On</label>' +
      '<label class="al-bi">at <select data-al-brief="hour" aria-label="Hour (Pacific)">' + hrs + '</select></label>' +
      '<span class="al-bs" role="group" aria-label="Lines, in order">' + A.BRIEF_SECTIONS.map(function (k) { return '<button type="button" class="chip small" data-al-brief-sec="' + k + '" aria-pressed="false" title="' + esc(BRIEF_LAB[k][1]) + '">' + BRIEF_LAB[k][0] + '</button>'; }).join('') + '</span>' +
      '<label class="al-bi" title="List a pool this far from its target">pools off target &gt; <input type="number" inputmode="decimal" min="0.1" max="199" step="0.5" data-al-brief="offFt"> ft</label>' +
      '<label class="al-bi" title="…or moving this fast">or moving &gt; <input type="number" inputmode="decimal" min="0.1" max="199" step="0.1" data-al-brief="fastFt"> ft/day</label></div>';
  }
  function paintBrief(c) {
    var row = st.el.querySelector('[data-al-brief-row]'), b = c && c.brief;
    if (!row || !b) return;
    row.querySelectorAll('[data-al-brief]').forEach(function (i) {
      var k = i.getAttribute('data-al-brief');
      if (document.activeElement === i) return;
      if (i.type === 'checkbox') i.checked = !!b.on; else i.value = b[k] == null ? '' : String(b[k]);
      if (k !== 'on') i.disabled = !b.on;
    });
    var ord = b.sections || [];
    row.querySelectorAll('[data-al-brief-sec]').forEach(function (x) {
      var k = x.getAttribute('data-al-brief-sec'), n = ord.indexOf(k);
      x.setAttribute('aria-pressed', String(n >= 0)); x.disabled = !b.on;
      x.textContent = BRIEF_LAB[k][0] + (n >= 0 && ord.length > 1 ? ' ' + (n + 1) : '');
    });
  }
  // Toggling a line on adds it at the end (sections order = line order); off removes it.
  function onBrief(inp) {
    var b = st.cfg && st.cfg.brief, k = inp.getAttribute('data-al-brief'), v;
    if (!b) return;
    if (k === 'on') v = inp.checked;
    else if (k === 'hour') v = parseInt(inp.value, 10);
    else { v = parseFloat(inp.value); var ok = isFinite(v) && v > 0 && v < 200; inp.classList.toggle('bad', !ok); if (!ok) return; }
    b[k] = v;
    paint();
  }
  function toggleSec(k) {
    var b = st.cfg && st.cfg.brief;
    if (!b) return;
    var s = (b.sections || []).slice(), i = s.indexOf(k);
    if (i >= 0) s.splice(i, 1); else s.push(k);
    b.sections = s;
    paint();
  }

  function render() {
    if (!st.el) return;
    var body = st.el.querySelector('.view-body'), tk = token();
    body.innerHTML = '<div class="al-bar"><div class="al-acts">' +
      '<button type="button" class="chip" data-al-save title="Commit the settings to the repo">Save to GitHub</button>' +
      '<button type="button" class="chip small" data-al-copy title="Copy the settings file (JSON)">Copy settings</button>' +
      '<button type="button" class="chip small" data-al-undo title="Back to the loaded settings">Undo changes</button>' +
      '<a class="al-link" href="https://github.com/' + REPO + '/edit/main/' + FILE + '" target="_blank" rel="noopener">Edit file on GitHub ↗</a></div>' +
      '<span class="al-status" data-al-status></span></div>' +
      '<p class="al-msg" data-al-msg role="status"></p>' +
      '<details class="al-token"' + (tk ? '' : ' open') + '><summary>GitHub token <span data-al-tk-state>' + (tk ? '· set in this browser' : '· not set') + '</span></summary>' +
      '<p class="hint">Fine-grained token for ' + REPO + ' only, with Contents: Read and write. Kept only in this browser; sent only to GitHub.</p>' +
      '<div class="al-tk-row"><input type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…" data-al-token-in aria-label="GitHub token">' +
      '<button type="button" class="chip small" data-al-token-set>Use token</button><button type="button" class="chip small" data-al-token-forget' + (tk ? '' : ' disabled') + '>Forget token</button></div></details>' +
      (st.cfg ? tables() : '<p class="na">' + (st.busy ? 'Loading…' : 'No settings loaded.') + '</p>') +
      briefHTML() + eventsHTML() + '<h3 class="al-h">Last alerts</h3>' + lastAlerts();
    paint();
  }
  // Values, inherited (grey) vs set, rates, reset buttons, status: updated in place.
  function paint() {
    if (!st.el) return;
    var c = st.cfg;
    paintBrief(c); paintEvents(c);
    paintFc(c);
    if (c) {
      st.el.querySelectorAll('[data-al]').forEach(function (inp) {
        var p = inp.getAttribute('data-al').split('|'), key = p[1] === '*' ? null : p[1], eff = A.effective(c, p[0], key, p[2]), v = eff[p[3]];
        var inh = key != null && !A.isOverridden(c, p[0], key, p[2], p[3]);
        if (inp.type === 'checkbox') inp.checked = !!v;
        else if (document.activeElement !== inp) inp.value = PCT[p[3]] ? String(Math.round(v * 1000) / 10) : String(v);
        inp.classList.toggle('inh', inh);
        // Hint: the backtest's suggested value for this field (lowest threshold at <= 2 alerts a month).
        var sg = key != null && p[0] === 'project' ? A.suggested(st.bt, key, p[2]) : null, hint = sg && sg[p[3]] != null ? 'Suggested: ' + (PCT[p[3]] ? fmt(sg[p[3]] * 100) + ' %' : fmt(sg[p[3]])) : '';
        if (inp.type !== 'checkbox') {
          if (inp.getAttribute('data-hint') !== hint) { inp.setAttribute('data-hint', hint); inp.title = hint || inp.getAttribute('data-lim') || ''; }
        }
        var td = inp.parentNode; if (td) td.classList.toggle('al-off', !eff.on && p[3] !== 'on');
      });
      st.el.querySelectorAll('[data-al-rate]').forEach(function (td) {
        var p = td.getAttribute('data-al-rate').split('|'), key = p[1] === '*' ? null : p[1];
        var r = key == null ? null : A.rateFor(st.bt, p[0], key, p[2], A.effective(c, p[0], key, p[2]));
        var eff = key == null ? null : A.effective(c, p[0], key, p[2]), sg = key == null || p[0] !== 'project' ? null : A.suggested(st.bt, key, p[2]);
        var same = sg && Object.keys(sg).every(function (f) { return eff[f] === sg[f] || (sg[f] == null && eff[f] === A.SPEC[p[2]][f].def); });
        var html = r ? (r.approx ? '≈' : '') + fmt(r.n, r.n < 10 ? 1 : 0) : '';
        if (sg && !same) html += ' <button type="button" class="al-sug" data-al-sug="' + key + '|' + p[2] + '" title="Use the suggested setting: ' + esc(sugText(p[2], sg)) + ' (≤ 2 alerts a month last year)">≤2</button>';
        if (td.__h !== html) { td.innerHTML = html; td.__h = html; }
        td.title = r && r.row && r.row.transient != null ? Math.round(r.row.transient * 100) + ' % of these faded within 3 h' : '';
      });
      st.el.querySelectorAll('[data-al-reset]').forEach(function (b) {
        var p = b.getAttribute('data-al-reset').split('|'), has = p[0] === 'project' ? !!c.projects[p[1]] : !!c[p[0]].overrides[p[1]];
        b.hidden = !has;
      });
    }
    var n = c && st.base ? A.changes(st.base, c).length : 0, s = st.el.querySelector('[data-al-status]'), m = st.el.querySelector('[data-al-msg]');
    if (s) s.textContent = st.busy ? 'Working…' : c ? 'Loaded from ' + st.src + (n ? ' · ' + n + ' unsaved change' + (n > 1 ? 's' : '') : ' · no changes') : '';
    if (m) { m.innerHTML = st.msg; m.className = 'al-msg ' + st.msgCls; }
    var sv = st.el.querySelector('[data-al-save]'); if (sv) { sv.disabled = st.busy || !n; sv.classList.toggle('on', !!n); }
    var un = st.el.querySelector('[data-al-undo]'); if (un) un.disabled = !n;
  }
  function sugText(type, sg) {
    return Object.keys(sg).map(function (f) { var v = sg[f]; return f === 'pct' ? fmt(v * 100) + ' %' : f === 'meanHours' ? v + '-h mean' : f === 'holdHours' ? 'held ' + v + ' h' : f === 'hours' ? 'over ' + v + ' h' : fmt(v) + (f === 'cfsPerHour' ? ' cfs/h' : ' cfs'); }).join(', ');
  }
  function onInput(inp) {
    var p = inp.getAttribute('data-al').split('|'), key = p[1] === '*' ? null : p[1], spec = A.SPEC[p[0] === 'project' ? p[2] : p[0]][p[3]], v;
    if (spec.kind === 'bool') v = inp.checked;
    else if (spec.kind === 'cat' || spec.kind === 'choice') v = inp.value;
    else {
      v = parseFloat(inp.value);
      if (PCT[p[3]]) v = Math.round(v * 10) / 1000;
      if (spec.kind === 'int') v = Math.round(v);
      var ok = isFinite(v) && v >= spec.min && v <= spec.max;
      inp.classList.toggle('bad', !ok);
      if (!ok) return;
    }
    A.setValue(st.cfg, p[0], key, p[2], p[3], v);
    if (st.msgCls !== 'warn') st.msg = '';
    paint();
  }
  function bind() {
    st.el.addEventListener('change', function (e) { if (e.target.hasAttribute && e.target.hasAttribute('data-al')) onInput(e.target); else if (e.target.hasAttribute && e.target.hasAttribute('data-al-brief')) onBrief(e.target); else if (e.target.hasAttribute && e.target.hasAttribute('data-al-ms')) onMs(e.target); else if (e.target.hasAttribute && e.target.hasAttribute('data-al-rise')) onRise(e.target); else if (e.target.hasAttribute && e.target.hasAttribute('data-al-ev')) onEv(e.target); });
    st.el.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('button') : null;
      if (!t || t.disabled) return;
      if (t.hasAttribute('data-al-net')) { try { localStorage.setItem(NET_KEY, t.getAttribute('aria-pressed') === 'true' ? '0' : '1'); } catch (er) { /* not remembered */ } render(); return; }
      if (t.hasAttribute('data-al-brief-sec')) toggleSec(t.getAttribute('data-al-brief-sec'));
      else if (t.hasAttribute('data-al-save')) save();
      else if (t.hasAttribute('data-al-copy')) copy();
      else if (t.hasAttribute('data-al-undo')) { st.cfg = JSON.parse(JSON.stringify(st.base)); st.msg = ''; paint(); st.el.querySelectorAll('.bad').forEach(function (x) { x.classList.remove('bad'); }); }
      else if (t.hasAttribute('data-al-sug')) {
        var q = t.getAttribute('data-al-sug').split('|'), sg = A.suggested(st.bt, q[0], q[1]);
        if (sg) { Object.keys(sg).forEach(function (f) { A.setValue(st.cfg, 'project', q[0], q[1], f, sg[f]); }); A.setValue(st.cfg, 'project', q[0], q[1], 'on', true); paint(); }
      }
      else if (t.hasAttribute('data-al-reset')) { var p = t.getAttribute('data-al-reset').split('|'); A.resetSite(st.cfg, p[0], p[1]); paint(); }
      else if (t.hasAttribute('data-al-token-set')) {
        var i = st.el.querySelector('[data-al-token-in]'), v = i ? i.value.trim() : '';
        if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(v)) { st.msg = 'That doesn’t look like a GitHub token.'; st.msgCls = 'bad'; paint(); return; }
        setToken(v); i.value = ''; st.msg = 'Token kept in this browser.'; st.msgCls = 'ok';
        if (st.base && A.changes(st.base, st.cfg).length) render(); else load();
      } else if (t.hasAttribute('data-al-token-forget')) { setToken(''); st.msg = 'Token removed from this browser.'; st.msgCls = 'ok'; render(); }
    });
  }

  H.views.alerts = { title: 'Alert settings', render: function (el) { st.el = el; bind(); render(); load(); }, _st: st };
})(typeof self !== 'undefined' ? self : this);
