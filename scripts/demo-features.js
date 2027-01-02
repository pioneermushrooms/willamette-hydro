/*
 * Feature catalogue for the Power BI demo (scripts/demo-export.js): what each part of the dashboard does for daily
 * operations, and the evidence for it. Every value is read from a file on the branch `data` or counted from this
 * checkout at export time; a feature with no outcome evidence gets counts only and says so (kind 'count').
 *
 *   features(ctx) -> { dim: [dim_feature rows], metrics: [fact_feature_metrics rows], noise: [fact_alert_noise rows] }
 *   ctx: { readJ, has, ROOT, daily (summary.daily | null), fc (summary.fc), alerts (summary.alerts), sc (scorecard rows) }
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SITE = 'https://pioneermushrooms.github.io/willamette-hydro/';
const r = (v, d) => (v == null || !isFinite(v) ? null : Math.round(v * Math.pow(10, d)) / Math.pow(10, d));

// id, name, tab (route), operational question, benefit type, what it replaces / catches
const FEATURES = [
  ['F01', 'Live board', '#/overview', 'Where is every pool against its governing target right now, which way is it moving, and is the reading fresh?', 'faster answer', 'Opening CWMS and USGS series one dam at a time; working out the governing target (lower of rule curve and injunction / IRRM target) by hand.'],
  ['F02', 'Phone alerts', '#/alerts', 'Did a release change, an inflow surge, a stuck gage or a pool heading through its target happen while nobody was watching?', 'risk caught earlier', 'Watching screens all day; noticing a target crossing on the day it happens.'],
  ['F03', 'Suggested operable schedule', '#/schedule', 'What releases for the next 7 days keep every dam on its minimums, ramps and targets, in steps operators can carry out?', 'decision support', 'Hand release planning dam by dam. Prototype: a schedule to review, not an order.'],
  ['F04', 'Minimum flows, ramping limits, TDG', '#/tools', 'Is today\'s release above the BiOp / WFOP minimum, inside the hourly ramp limit, and is gas saturation safe below the dam?', 'risk caught earlier', 'Looking up BiOp / WFOP tables and checking hourly ramps by hand.'],
  ['F05', 'Pool forecast', '#/overview', 'Where will each pool be in 6 h to 5 days with the rain that is forecast?', 'faster answer', 'Extrapolating the pool by eye or assuming it stays put.'],
  ['F06', 'Rain map and 16-day outlook', '#/weather', 'How much rain is coming to which sub-basin, how sure are the models, and where is the snow line?', 'risk caught earlier', 'Checking several weather sites and translating point forecasts to basins.'],
  ['F07', 'Forecasts tab (forecast vs what happened)', '#/weather/history', 'How far can today\'s NWRFC inflow, NWS river and rain forecasts be trusted, based on their recent record?', 'faster answer', 'No routine verification of the forecasts being used.'],
  ['F08', 'Travel times and river routing', '#/tools', 'When and how high will a release change arrive at Jasper, Harrisburg, Albany or Salem?', 'faster answer', 'Rules of thumb for travel time.'],
  ['F09', 'Data-quality checks (inflow, release)', '#/tools', 'Is USACE\'s computed inflow or reported release trustworthy today?', 'risk caught earlier', 'Spotting noisy or biased computed inflow by eye.'],
  ['F10', 'Calculators and published ratings', '#/tools', 'What release gets the pool to target by a date? What gate opening gives this flow?', 'replaces manual work', 'Spreadsheet calculations with ratings looked up separately.'],
  ['F11', 'Yearly scorecards', '#/scorecard', 'How did each dam do last year on pool vs target, refill, minimums, ramps and temperature?', 'faster answer', 'Assembling year-end statistics by hand.'],
  ['F12', 'Compare view', '#/compare', 'How do several dams\' pools, flows and NWRFC inflow forecasts line up side by side?', 'faster answer', 'Several browser tabs.'],
  ['F13', 'Wet / dry year', '#/overview', 'Is this water year running wet or dry against normal, for rain, runoff and snowpack?', 'faster answer', 'Collecting NRCS / USGS / NOAA percentages by hand.'],
  ['F14', 'Fish counts and temperature targets', '#/fish', 'How are fish passage counts running, and are temperature targets being met below the dams?', 'faster answer', 'Separate ODFW / ODEQ lookups.'],
  ['F15', 'Chat assistant and MCP server', '#/overview', 'Ask in plain words: "how long until Lookout Point reaches target at this release?"', 'faster answer', 'Finding the right page and doing the arithmetic.'],
  ['F16', 'Data contracts / API, phone widget and PWA', '#/install', 'Can other tools, phones and home screens use the same live numbers?', 'reach', 'Copying numbers into other tools.'],
  ['F17', 'Rogue basin', '?basin=rogue', 'Does the same board work for another basin?', 'reach', '—'],
  ['F18', 'Reliability', '#/sources', 'Does the board keep working and stay honest when an agency feed lags or fails?', 'risk caught earlier', 'Silent stale numbers.'],
  ['F19', 'Rain-driven trend forecast', '#/overview', 'How fast will inflow rise in the next 3–24 h of a storm, from the recent trend and the rain already fallen?', 'risk caught earlier', 'Waiting for the next NWRFC issue, or extrapolating the rise by eye.']
];

// The newest inflow-check evaluation among file names (eval-YYYY.json), whatever the current year. -> name | null
function newestEval(names) {
  return (names || []).filter((f) => /^eval-\d{4}\.json$/.test(f)).sort().pop() || null;
}

function features(ctx) {
  const { readJ, has, ROOT } = ctx, M = [];
  // metric row: feature, metric, value, baseline, baseline label, unit, better, kind, period, evidence, note
  const add = (f, metric, value, baseline, blabel, unit, better, kind, period, evidence, note) => { if (value == null && kind !== 'upcoming') return; M.push({ feature_id: f, metric, value, baseline, baseline_label: blabel || null, unit, better, kind, period, evidence, note: note || null }); };
  const count = (f, metric, value, unit, evidence, note) => add(f, metric, value, null, null, unit, 'context', 'count', 'current', evidence, note);

  // F01 Live board
  if (has('glance.json')) { const g = readJ('glance.json'); count('F01', 'Dams on the board', (g.dams || []).length, 'dams', 'data/glance.json'); count('F01', 'River gauges on the board', (g.gauges || []).length, 'gauges', 'data/glance.json'); }
  count('F01', 'Refresh interval', 5, 'minutes', 'js/app.js', 'Full 7-day reload hourly.');
  count('F01', 'Reading marked STALE after', 3, 'hours', 'README.md (Status lights)', 'Red after 12 h. A failed feed keeps its last copy, which keeps ageing.');
  count('F01', 'Lakes with a USGS lake-gage fallback', 8, 'lakes', 'README.md (Data sources)', 'Carries the pool when the USACE feed lags.');

  // F02 Alerts: noise at today's settings, from the year replay of the alert rules.
  const noise = [];
  if (has('alerts/backtest.json') && has('alerts/config.json')) {
    const A = require('./alerts.js'), cfg = A.normalize(readJ('alerts/config.json')).cfg, B = readJ('alerts/backtest.json');
    const IGN = ['perMonth', 'transient', 'withRelease'], tot = {};
    Object.keys(B.projects).forEach((code) => ['release', 'surge', 'gage', 'netFlip', 'diverge', 'net', 'netAccel'].forEach((t) => {
      const rows = B.projects[code][t] || [], e = A.eff(cfg, t, code), on = !!(e && e.on);
      // A row without meanHours was replayed on hourly values (meanHours 1). The last matching row is today's setting.
      const keys = (row) => Object.keys(row).filter((k) => IGN.indexOf(k) < 0);
      const match = (row) => on && keys(row).every((k) => e[k] === row[k]) && (row.meanHours || 1) === (e.meanHours || 1);
      let curI = -1; rows.forEach((row, i) => { if (match(row)) curI = i; });
      rows.forEach((row, i) => {
        noise.push({ location_id: code, alert_type: t, threshold: keys(row).map((k) => k + '=' + row[k]).join(' '), per_month: row.perMonth, current_setting: i === curI, type_enabled: on });
        if (i === curI) tot[t] = (tot[t] || 0) + row.perMonth;
      });
    }));
    const months = B.months || 12, per = (B.from && B.to) ? new Date(B.from).toISOString().slice(0, 10) + ' to ' + new Date(B.to).toISOString().slice(0, 10) : months + ' months';
    const all = Object.keys(tot).reduce((a, k) => a + tot[k], 0);
    add('F02', 'Alerts per month at today\'s settings, all types and dams', r(all, 1), null, null, 'alerts/month', 'context', 'backtest', per, 'data/alerts/backtest.json + config.json', 'Low enough to read every one. GPR, DET, BCL and FOS are muted by choice.');
    Object.keys(tot).forEach((t) => add('F02', 'Alerts per month: ' + t, r(tot[t], 1), null, null, 'alerts/month', 'context', 'backtest', per, 'data/alerts/backtest.json + config.json'));
  }
  if (ctx.alerts) {
    const a = ctx.alerts;
    add('F02', 'Pool target crossings warned ≥ 6 h ahead', r(a.warned / a.crossings, 3), 0, 'no automatic alert today', 'share', 'higher', 'hindcast', a.window, 'replay of scripts/alerts-forecast-backtest.js', a.warned + ' of ' + a.crossings + ' crossings.');
    add('F02', 'Median warning lead before a crossing', a.medianLeadH, 0, 'noticed on the day', 'hours', 'higher', 'hindcast', a.window, 'replay of scripts/alerts-forecast-backtest.js');
    add('F02', 'Pool-forecast alerts that were false alarms', r(1 - a.confirmed / a.alerts, 3), null, null, 'share', 'lower', 'hindcast', a.window, 'replay of scripts/alerts-forecast-backtest.js', 'A cost: about 3 in 10 alerts do not come true.');
  }

  // F03 Schedule
  const scv = (loc, m, s, w) => { const x = (ctx.sc || []).filter((o) => o.window === (w || 'WY2015-2026') && o.location_id === loc && o.metric_id === m && o.source_id === s)[0]; return x ? x.value : null; };
  if (ctx.daily) {
    add('F03', 'BiOp minimum flow met, all dams, daily', ctx.daily.minMet.engine_operable, ctx.daily.minMet.usace, 'USACE recorded', 'share of days', 'higher', 'backtest (simulated)', 'WY2015–2026', 'replay (scripts/demo-daily.js)', 'Simulated pools; 2024 BiOp applied to every year.');
    add('F03', 'Pool within 2 ft of governing target, daily', ctx.daily.withinBand.engine_operable, ctx.daily.withinBand.usace, 'USACE recorded', 'share of days', 'higher', 'backtest (simulated)', 'WY2015–2026', 'replay (scripts/demo-daily.js)', 'Mixed: worse at Dexter, Big Cliff, Cottage Grove, Dorena, Fern Ridge.');
  }
  add('F03', 'Albany mainstem minimum met', scv('ALBANY_MAIN', 'mainstem_min_met', 'engine_operable'), scv('ALBANY_MAIN', 'mainstem_min_met', 'usace'), 'USACE recorded', 'share of days', 'higher', 'backtest (simulated)', 'WY2015–2026', 'data/schedule/scorecard-operable.json');
  const fl = (s) => ['jasper', 'goshen', 'vida', 'harrisburg', 'albany', 'mehama', 'jefferson', 'salem'].reduce((a, p) => a + (scv(p, 'flood_action_days', s) || 0), 0);
  add('F03', 'Days at or above NWS action flow, 8 control points', fl('engine_operable'), fl('usace'), 'USACE recorded', 'days', 'lower', 'backtest (simulated)', 'WY2015–2026', 'data/schedule/scorecard-operable.json', 'WORSE than USACE: no river forecast in the schedule. Perfect forecast: ' + fl('hindsight') + ' (hindsight, not achievable).');
  const dd = (s) => ['LOP', 'FAL', 'CGR', 'GPR', 'FOS', 'DET', 'HCR'].reduce((a, c) => a + (scv(c, 'drawdown_days_held', s) || 0), 0);
  add('F03', 'Deep-drawdown days held (Oct–Jan)', dd('engine_operable'), dd('usace'), 'USACE recorded', 'days', 'higher', 'backtest (simulated)', 'WY2015–2026', 'data/schedule/scorecard-operable.json');
  if (has('schedule/scores.json')) {
    const S = readJ('schedule/scores.json').summary.d30;
    if (S) { let n = 0, h = 0; Object.keys(S.projects).forEach((c) => { const p = S.projects[c]; if (p.n && p.hit != null) { n += p.n; h += p.hit * p.n; } });
      add('F03', 'Live: pool ended within band of the issued plan', n ? r(h / n, 3) : null, null, null, 'share of dam-days', 'higher', 'live', S.from + ' to ' + S.to, 'data/schedule/scores.json', n + ' graded dam-days; short record.'); }
  }

  // F04 Minimums, ramps, TDG
  if (has('scorecards/index.json')) {
    const yi = readJ('scorecards/index.json').years || [], yrs = (Array.isArray(yi) ? yi.map(String) : Object.keys(yi)).sort(), last = yrs.filter((y) => has('scorecards/' + y + '.json')).filter((y) => +y < new Date().getUTCFullYear()).pop();
    if (last) { const s = readJ('scorecards/' + last + '.json'); let b = 0, d = 0; Object.keys(s.projects).forEach((c) => { const x = s.projects[c].ramps; if (x && x.breaches != null) { b += x.breaches; d++; } });
      add('F04', 'Hours flagged above the published ramp limit in the record (' + last + ')', b, null, null, 'hours', 'context', 'record', last, 'data/scorecards/' + last + '.json', 'Across ' + d + ' dams. Hours to look at with operators, not violations: USACE may have had reasons.'); }
  }
  add('F04', 'Lookout Point minimum met: schedule vs record', scv('LOP', 'min_flow_met', 'engine_operable'), scv('LOP', 'min_flow_met', 'usace'), 'USACE recorded', 'share of days', 'higher', 'backtest (simulated)', 'WY2015–2026', 'data/schedule/scorecard-operable.json');
  add('F04', 'Foster minimum met: schedule vs record', scv('FOS', 'min_flow_met', 'engine_operable'), scv('FOS', 'min_flow_met', 'usace'), 'USACE recorded', 'share of days', 'higher', 'backtest (simulated)', 'WY2015–2026', 'data/schedule/scorecard-operable.json');
  count('F04', 'Dams with live TDG (% saturation)', 2, 'dams', 'README.md', 'Dexter and Cougar tailwater.');

  // F05 Pool forecast
  (ctx.fc || []).forEach((x) => { if (x.lead === 24 || x.lead === 72) add('F05', 'Pool error ' + x.lead + ' h ahead (13 dams)', x.ours, x.persistence, 'assume no change', 'ft (MAE)', 'lower', 'hindcast', ctx.fcWindow, 'data/poolfc/skill.json', 'In storms: ' + x.oursStorm + ' vs ' + x.persistenceStorm + ' ft.'); });
  if (has('poolfc/skill.json')) { const S = readJ('poolfc/skill.json'); let m = 0, p = 0, n = 0; Object.keys(S.projects).forEach((c) => { const w = S.projects[c].inflowMae72 && S.projects[c].inflowMae72.wet; if (w && w.n) { m += w.model * w.n; p += w.persistence * w.n; n += w.n; } });
    if (n) add('F05', 'Wet-season inflow error, next 72 h', r(m / n, 0), r(p / n, 0), 'persistence (last 24 h)', 'cfs (MAE)', 'lower', 'hindcast', S.period, 'data/poolfc/skill.json'); }

  // F06 Rain
  if (has('weather/verify.json')) { const V = readJ('weather/verify.json');
    [1, 2].forEach((l) => { const x = V.leads[l]; if (x) add('F06', 'Heavy-rain days (≥ 1 in) called ' + l + ' day' + (l > 1 ? 's' : '') + ' ahead', x.hitRate, null, null, 'share', 'higher', 'hindcast', V.from + ' to ' + V.to, 'data/weather/verify.json', x.caught + ' of ' + x.heavyDays + ' basin-days; ' + x.falseAlarms + ' false alarms.'); });
    const x = V.leads[1]; if (x) add('F06', 'Daily basin rain error, 1 day ahead', x.mae, null, null, 'in (MAE)', 'lower', 'hindcast', V.from + ' to ' + V.to, 'data/weather/verify.json', 'Against ERA5 reanalysis, not rain gauges.'); }

  // F07 Forecasts tab
  if (has('fcst-log/verify.json')) { const V = readJ('fcst-log/verify.json'), per = V.window.from.slice(0, 10) + ' to ' + V.window.to.slice(0, 10);
    const wavg = (obj, lead) => { let n = 0, s = 0; Object.keys(obj || {}).forEach((k) => { const x = obj[k][lead]; if (x && x.n && x.mape != null) { n += x.n; s += x.mape * x.n; } }); return n ? r(s / n, 3) : null; };
    add('F07', 'NWRFC inflow forecast error, 24 h ahead', wavg(V.inflow, '24'), null, null, 'mean abs. % error', 'lower', 'live verification', per, 'data/fcst-log/verify.json', 'External forecast, verified by this project. One month.');
    add('F07', 'NWS river forecast error at control points, 24 h ahead', wavg(V.flow && V.flow.willamette, '24'), null, null, 'mean abs. % error', 'lower', 'live verification', per, 'data/fcst-log/verify.json', 'External forecast, verified by this project. One month.'); }

  // F08 Routing
  if (has('routing/validation.json')) { const V = readJ('routing/validation.json'), m = V.forward && V.forward.model, p = V.forward && V.forward.persist;
    if (m && p && m['14174000'] && p['14174000']) add('F08', 'Albany flow error 24 h after a release change', m['14174000'].mae['24'], p['14174000'].mae['24'], 'persistence', 'cfs (MAE)', 'lower', 'held-out validation', 'from ' + V.span.testFrom.slice(0, 10), 'data/routing/validation.json');
    if (m && p) { const ks = Object.keys(m).filter((k) => p[k] && m[k].mae && p[k].mae && m[k].mae['24'] != null && p[k].mae['24'] != null); const a = ks.reduce((s, k) => s + m[k].mae['24'], 0) / ks.length, b = ks.reduce((s, k) => s + p[k].mae['24'], 0) / ks.length;
      add('F08', 'Flow error 24 h ahead, mean of ' + ks.length + ' gauges', r(a, 0), r(b, 0), 'persistence', 'cfs (MAE)', 'lower', 'held-out validation', 'from ' + V.span.testFrom.slice(0, 10), 'data/routing/validation.json'); }
    const e = V.events && V.events['14150000>14152000']; if (e && e.model) add('F08', 'Travel-time error, Dexter → Jasper', e.model.travelErrH.mae, null, null, 'hours (MAE)', 'lower', 'held-out validation', 'from ' + V.span.testFrom.slice(0, 10), 'data/routing/validation.json', 'Observed travel ' + e.model.obsTravelH.median + ' h.'); }

  // F09 Data-quality checks
  const icDir = path.join(ROOT, 'data', 'inflowcheck'), ic = newestEval(fs.existsSync(icDir) ? fs.readdirSync(icDir) : []);
  if (ic) { const I = readJ('inflowcheck/' + ic), rs = [], neg = []; Object.keys(I.projects).forEach((c) => { const m = I.projects[c].methods.current; if (m) { rs.push(m.r); neg.push([c, m.negHours]); } });
    rs.sort((a, b) => a - b); const worst = neg.sort((a, b) => b[1] - a[1])[0];
    add('F09', 'USACE computed inflow vs gauged inflow, correlation (median of ' + rs.length + ' dams)', rs[Math.floor(rs.length / 2)], null, null, 'r', 'higher', 'record check', 'one year', 'data/inflowcheck/' + ic, 'Range ' + rs[0] + '–' + rs[rs.length - 1] + '.');
    if (worst) add('F09', 'Hours of negative computed inflow, worst dam (' + worst[0] + ')', worst[1], null, null, 'share of hours', 'context', 'record check', 'one year', 'data/inflowcheck/' + ic, 'Noise the board smooths and flags instead of showing as real.'); }

  // F10 Calculators, ratings
  const refDir = path.join(ROOT, 'data', 'ref'); let nref = 0;
  if (fs.existsSync(refDir)) { const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { if (e.isDirectory()) walk(path.join(d, e.name)); else if (/\.json$/.test(e.name) && e.name !== 'index.json') nref++; }); walk(refDir); }
  count('F10', 'Published ratings, levels and rule curves saved for offline use', nref || null, 'tables', 'data/ref/');

  // F11 Scorecards
  if (has('scorecards/index.json')) count('F11', 'Years of per-dam scorecards', [].concat(readJ('scorecards/index.json').years || []).length || Object.keys(readJ('scorecards/index.json').years || {}).length, 'years', 'data/scorecards/index.json');
  count('F12', 'Dams comparable side by side', 13, 'dams', 'js/views/compare.js', 'No outcome metric.');
  // F13 Wet / dry
  if (has('wetdry/latest.json')) { const W = readJ('wetdry/latest.json'); add('F13', 'Water year ' + W.wy + ' basin index (% of normal)', W.basin.pct, 100, 'normal (' + W.normals + ')', '% of normal', 'context', 'live', 'as of ' + W.today, 'data/wetdry/latest.json', 'Verdict: ' + W.basin.verdict + '.'); }
  // F14 Fish
  const fd = path.join(ROOT, 'data', 'fish');
  if (fs.existsSync(fd)) { const n = fs.readdirSync(fd).filter((f) => /^wff-\d{4}\.json$/.test(f)).length; if (n) count('F14', 'Years of daily Willamette Falls counts on the site', n, 'years', 'data/fish/wff-YYYY.json', 'Annual totals go back further (data/fish/wf-annual.json).'); }
  // F15 Chat / MCP
  try { count('F15', 'Read-only tools the assistant can call', require('../mcp/tools.js').TOOLS.length, 'tools', 'mcp/tools.js', 'Same tools as the MCP server. No outcome metric.'); } catch (e) { /* mcp not loadable */ }
  // F16 API / PWA
  const sch = path.join(ROOT, 'api', 'v0', 'schemas'); if (fs.existsSync(sch)) count('F16', 'Published data contracts (JSON Schema)', fs.readdirSync(sch).filter((f) => /\.json$/.test(f)).length, 'contracts', 'api/v0/schemas', 'Checked by the test suite on every push.');
  // F17 Rogue
  if (has('rogue/glance.json')) { const G = readJ('rogue/glance.json'); count('F17', 'Rogue dams on the same board', (G.dams || []).length, 'dams', 'data/rogue/glance.json'); count('F17', 'Rogue gauges on the same board', (G.gauges || []).length, 'gauges', 'data/rogue/glance.json'); }
  // F18 Reliability
  const wf = path.join(ROOT, '.github', 'workflows'); if (fs.existsSync(wf)) count('F18', 'Automated workflows (data, alerts, tests)', fs.readdirSync(wf).filter((f) => /\.ya?ml$/.test(f)).length, 'workflows', '.github/workflows/');
  try { const ck = fs.readFileSync(path.join(ROOT, 'check.js'), 'utf8'); count('F18', 'Automated test assertions in the suite', (ck.match(/\bcheck\(/g) || []).length, 'assertions', 'check.js', 'Run on every push and pull request.'); } catch (e) { /* none */ }
  // F19 Trend forecast: validated prototype once data/trendfc/params.json exists (scripts/trendfc-fit.js), else upcoming.
  if (has('trendfc/params.json')) {
    const T = readJ('trendfc/params.json'), per = 'test ' + T.split.slice(0, 4) + '–' + T.period[1].slice(0, 4) + ', wet season', on = [], off = [];
    const REREG = { DEX: 1, BCL: 1, FOS: 1 }, rr = [];   // re-regulating dams: scored with the upstream release as an input
    Object.keys(T.projects).forEach((c) => { const p = T.projects[c], x = p.score && p.score['6']; if ((p.horizon || 0) >= 6 && x) (REREG[c] ? rr : on).push([c, x]); else off.push(c); });
    const w = (k, f) => { let n = 0, s = 0; on.forEach(([, x]) => { const y = x[k]; if (y && y.n && y[f] != null) { n += y.n; s += y[f] * y.n; } }); return n ? r(s / n, 0) : null; };
    add('F19', 'Rising-limb inflow error 6 h ahead, ' + on.length + ' dams, no rain forecast', w('rising', 'fullNoFc'), w('rising', 'persist'), 'persistence', 'cfs (MAE)', 'lower', 'backtest (validated prototype)', per, 'data/trendfc/params.json', 'Cautious bound: live, with a rain forecast, it sits between this and the perfect-rain figure.');
    add('F19', 'Same, with the rain that fell (perfect rain forecast)', w('rising', 'full'), w('rising', 'persist'), 'persistence', 'cfs (MAE)', 'lower', 'hindsight', per, 'data/trendfc/params.json', 'Upper bound, not achievable.');
    const cmp = on.filter(([, x]) => x.nwrfc && x.nwrfc.n), beat = cmp.filter(([, x]) => x.nwrfc.fullNoFc < x.nwrfc.nwrfc).length;
    add('F19', 'Dams where it beat the NWRFC forecast as issued, 6 h ahead (of ' + cmp.length + ')', beat, null, null, 'dams', 'context', 'backtest (validated prototype)', 'Nov–Dec 2026 overlap', 'data/trendfc/params.json', 'Short overlap (about ' + ((on[0] && on[0][1].nwrfc && on[0][1].nwrfc.n) || '?') + ' forecasts a dam). Live on the site since 2026-12-27.');
    if (off.length) count('F19', 'Dams where it is switched off (did not beat persistence)', off.length, 'dams', 'data/trendfc/params.json', off.join(', ') + '.');
    // Re-regulating dams: all hours, 6 h, with our issued schedule as the upstream input vs persistence (and with the upstream release held).
    rr.forEach(([c, x]) => { const a = x.all; if (!a) return; add('F19', 'Re-regulating dam ' + c + ': inflow error 6 h ahead, with our schedule upstream', a.full, a.persist, 'persistence', 'cfs (MAE)', 'lower', 'backtest (validated prototype)', per, 'data/trendfc/params.json', 'Upstream release held instead: ' + a.fullNoFc + " cfs. The schedule ahead is our suggestion, not USACE's plan."); });
  }
  // Schedule replayed with the trend model as its inflow forecast (data/schedule/trend-replay.json), against no forecast.
  if (has('schedule/trend-replay.json')) {
    const TR = readJ('schedule/trend-replay.json'), W = TR.windows || {}, a = W['2015-2026'], o = W['2023-2026 (out of sample)'];
    const row = (k, lab, unit, better, w, wl, mult) => { const x = w && w[k]; if (!x) return; cur = { unit }; add('F19', 'Schedule with the simulated forecast (trend model): ' + lab + (wl ? ', ' + wl : ''), r(x.trend * (mult || 1), 3), r(x.noForecast * (mult || 1), 3), 'no inflow forecast', unit, better, 'backtest (simulated)', wl ? '2023–2026, out of sample' : 'WY2015–2026', 'data/schedule/trend-replay.json', 'USACE ' + fm(x.usace) + ', GEFS-driven schedule ' + fm(x.gefsModel) + '.'); };
    const fm = (v) => (/share/.test(cur.unit) ? r(v * 100, 1) + ' %' : String(r(v, 1)));
    let cur = {};
    row('actionDays', 'flood action days', 'days', 'lower', a, null);
    row('actionDays', 'flood action days', 'days', 'lower', o, 'out of sample');
    row('damMinimumMet', 'dam minimum met', 'share of days', 'higher', a, null);
    row('may15BelowRuleFt', 'ft below rule curve on 15 May', 'ft', 'lower', a, null);
    row('daysOver1ftAboveFull', 'days > 1 ft over full', 'days', 'lower', a, null);
    // Blend (trend line, then the GEFS-rain model), when the replay has it.
    const brow = (k, lab, unit, better) => { const x = a && a[k]; if (!x || x.blend == null) return; cur = { unit }; add('F19', 'Schedule with the simulated forecast (blend: trend, then GEFS model): ' + lab, r(x.blend, 3), r(x.noForecast, 3), 'no inflow forecast', unit, better, 'backtest (simulated)', 'WY2015–2026', 'data/schedule/trend-replay.json', (x.usace != null ? 'USACE ' + fm(x.usace) + ', ' : '') + 'trend alone ' + fm(x.trend) + ', GEFS-driven ' + fm(x.gefsModel) + '.'); };
    brow('actionDays', 'flood action days', 'days', 'lower');
    brow('minorDays', 'minor-flood days', 'days', 'lower');
    brow('daysOver1ftAboveFull', 'days > 1 ft over full', 'days', 'lower');
    brow('inflowMae72Storm', 'inflow error in storms, next 72 h (7 dams)', 'cfs (MAE)', 'lower');
  }
  if (!has('trendfc/params.json')) add('F19', 'Backtest', null, null, null, null, 'context', 'upcoming', null, 'branch claude/data-trend-fcst', 'Listed only. Counted once its backtest is on the data branch.');

  const dim = FEATURES.map((f, i) => ({ feature_id: f[0], feature: f[1], tab: f[2], url: f[2].charAt(0) === '?' ? SITE + f[2] : SITE + f[2], question: f[3], benefit_type: f[4], replaces: f[5], has_outcome_metric: M.some((m) => m.feature_id === f[0] && m.kind !== 'count' && m.kind !== 'upcoming'), sort_order: i + 1 }));
  return { dim, metrics: M, noise };
}

module.exports = { features, FEATURES, newestEval };
