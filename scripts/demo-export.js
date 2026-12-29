#!/usr/bin/env node
/*
 * Power BI demo dataset (demo/powerbi/*.csv, star schema) and the HTML one-pager's numbers (demo/index.html), from the
 * evidence already on the branch `data` (scripts/data-checkout.sh):
 *
 *   node scripts/demo-export.js            rebuild the CSVs + summary.json in data/demo/ (served by Pages at
 *                                          https://pioneermushrooms.github.io/willamette-hydro/data/demo/), and the static
 *                                          files in demo/powerbi/ (measures.dax, power-query.m, the TMDL model)
 *   node scripts/demo-export.js --replay   first re-run the 12-year daily replay (scripts/demo-daily.js all, ~8 min)
 *   --out DIR                              write the CSVs + summary.json to DIR instead of data/demo
 *   --embed                                also copy summary.json into demo/index.html (its offline fallback; local runs only)
 *
 * Daily facts (fact_schedule_daily, fact_pool_target_daily, the operable flood days per year) come from the replay
 * cache .cache/demo/daily-YYYY.json (scripts/demo-daily.js). Without the cache those CSVs are left as they are in the
 * output folder (the weekly workflow refreshes everything else; the monthly one adds --replay).
 *
 * Every number is copied or recomputed from the files named in dim_metric.csv (evidence column); nothing is typed in.
 * Honesty labels travel with the data: dim_source.csv says for each source whether it is the record, a prototype
 * simulation with forecasts as issued, or a hindsight upper bound.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const argOut = process.argv.indexOf('--out') > 0 ? process.argv[process.argv.indexOf('--out') + 1] : null;
const OUT = path.resolve(ROOT, argOut || path.join('data', 'demo'));   // CSVs + summary.json (published)
const STATIC = path.join(ROOT, 'demo', 'powerbi');                       // measures.dax, power-query.m, tmdl/ (code)
const BASE_URL = 'https://pioneermushrooms.github.io/willamette-hydro/data/demo/';
const CACHE = path.join(ROOT, '.cache', 'demo');
const HOUR = 3600e3, DAY = 24 * HOUR;

const readJ = (p) => JSON.parse(fs.readFileSync(path.join(DATA, p), 'utf8'));
const has = (p) => fs.existsSync(path.join(DATA, p));
const r = (v, d) => (v == null || !isFinite(v) ? null : Math.round(v * Math.pow(10, d)) / Math.pow(10, d));

// ---- CSV ---------------------------------------------------------------------------------------------------------
function csvCell(v) {
  if (v == null) return '';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function writeCsv(name, cols, rows) {
  const lines = [cols.join(',')];
  rows.forEach((o) => lines.push(cols.map((c) => csvCell(o[c])).join(',')));
  fs.writeFileSync(path.join(OUT, name + '.csv'), lines.join('\n') + '\n');
  console.log('  ' + name + '.csv  ' + rows.length + ' rows');
  return rows.length;
}

// ---- Dimensions --------------------------------------------------------------------------------------------------
const DAMS = [
  ['HCR', 'Hills Creek', 'Middle Fork', 'storage', 1], ['LOP', 'Lookout Point', 'Middle Fork', 'storage', 2], ['DEX', 'Dexter', 'Middle Fork', 're-regulating', 3],
  ['FAL', 'Fall Creek', 'Middle Fork', 'storage', 4], ['COT', 'Cottage Grove', 'Coast Fork', 'storage', 5], ['DOR', 'Dorena', 'Coast Fork', 'storage', 6],
  ['CGR', 'Cougar', 'McKenzie', 'storage', 7], ['BLU', 'Blue River', 'McKenzie', 'storage', 8], ['FRN', 'Fern Ridge', 'Long Tom', 'storage', 9],
  ['GPR', 'Green Peter', 'Santiam', 'storage', 10], ['FOS', 'Foster', 'Santiam', 'storage', 11], ['DET', 'Detroit', 'Santiam', 'storage', 12], ['BCL', 'Big Cliff', 'Santiam', 're-regulating', 13]
];
const POINTS = [
  ['jasper', 'Jasper (Middle Fork)', 'Middle Fork', 14], ['goshen', 'Goshen (Coast Fork)', 'Coast Fork', 15], ['vida', 'Vida (McKenzie)', 'McKenzie', 16],
  ['harrisburg', 'Harrisburg (Willamette)', 'Mainstem', 17], ['albany', 'Albany (Willamette)', 'Mainstem', 18], ['mehama', 'Mehama (N. Santiam)', 'Santiam', 19],
  ['jefferson', 'Jefferson (Santiam)', 'Santiam', 20], ['salem', 'Salem (Willamette)', 'Mainstem', 21]
];

const SOURCES = [
  ['usace', 'USACE recorded', 'record', 'Recorded', 'What USACE actually did: recorded pools and releases (CWMS / USGS).'],
  ['engine_operable', 'Schedule (operable, forecasts as issued)', 'simulation', 'Prototype · simulated', 'Our schedule, replayed each day with only the forecasts known then, release changes limited to what operators can carry out (08:00 / 16:00, gate steps, 8 h holds). The default schedule.'],
  ['engine_asissued', 'Schedule (unconstrained, forecasts as issued)', 'simulation', 'Prototype · simulated', 'Same schedule without the operability limits. Kept to show what those limits cost.'],
  ['engine_trend', 'Schedule, simulated forecast (trend model)', 'simulation', 'Prototype · simulated', 'Same operable schedule, with inflow from the trend model as of each 00:00 decision (inflow and basin rain up to then, no rain forecast; persistence at Fall Creek, Detroit, Green Peter). No river forecast.'],
  ['engine_blend', 'Schedule, simulated forecast (blend: trend then GEFS model)', 'simulation', 'Prototype · simulated', 'Same operable schedule; inflow = the trend line for its 12–24 h horizon, joined to the GEFS-rain model for days 2–7 (GEFS model alone at Fall Creek, Detroit, Green Peter). No river forecast.'],
  ['engine_noforecast', 'Schedule, no inflow forecast', 'simulation', 'Prototype · simulated (baseline)', 'Same operable schedule with inflow held at its recent level (persistence / recession): what the schedule does with no forecast at all.'],
  ['hindsight', 'Schedule with perfect forecasts', 'hindsight', 'Hindsight · upper bound, not achievable', 'Same schedule given the inflow and river flows that actually came. No real forecast can reach this.'],
  ['engine_live', 'Schedule, live (issued daily)', 'live', 'Prototype · live, short record', 'The schedule as issued each day on the site since late November 2026, graded the next day.'],
  ['fc_pool', 'Our pool forecast (as drawn)', 'forecast', 'Prototype · hindcast', 'Pool forecast shown on the site: water balance with the rain forecast at the time, or the recent trend where that scored better.'],
  ['fc_pool_model', 'Our pool forecast (water-balance model)', 'forecast', 'Prototype · hindcast', 'The water-balance model alone, with the rain forecast at the time.'],
  ['fc_persistence', 'Persistence (no change)', 'baseline', 'Baseline', 'Assume nothing changes: pool stays where it is / inflow stays at the last 24 h mean. The usual no-forecast baseline.'],
  ['fc_trend', 'Recent trend', 'baseline', 'Baseline', 'Extend the last 24 h trend of the pool.'],
  ['fc_perfect_rain', 'Our model with the rain that fell', 'hindsight', 'Hindsight · upper bound, not achievable', 'Our pool model given the rain that actually fell (reanalysis).'],
  ['nwrfc', 'NWRFC inflow forecast', 'external', 'External forecast (verification)', 'NOAA Northwest River Forecast Center reservoir-inflow forecast, archived by this project.'],
  ['nwps', 'NWS river forecast (NWPS)', 'external', 'External forecast (verification)', 'National Water Prediction Service river-flow forecast at the control points, archived by this project.'],
  ['openmeteo', 'Weather-model rain (Open-Meteo)', 'external', 'External forecast (verification)', 'Median of six weather models, basin rain.'],
  ['fc_trendfc', 'Trend forecast (slope + rain fallen), no rain forecast', 'forecast', 'Validated prototype · live on the site since 2026-12-27', 'Short-range inflow forecast from the recent trend and the basin rain already fallen, without any rain forecast: the cautious bound of what it does live.'],
  ['fc_trendfc_sched', 'Trend forecast with our issued schedule upstream', 'forecast', 'Validated prototype · live on the site since 2026-12-27', "Re-regulating dams (Dexter, Big Cliff, Foster): the trend model with the upstream dam's release taken from our issued schedule. The schedule is our suggestion, not USACE's plan."],
  ['fc_trendfc_perfect', 'Trend forecast with the rain that fell', 'hindsight', 'Hindsight · upper bound, not achievable', 'Same model given the rain that actually fell in the coming hours (a perfect rain forecast).'],
  ['alert_poolfc', 'Pool-forecast alert', 'alert', 'Prototype · hindcast', 'Phone alert when the pool forecast crosses the governing target within 36 h (band confidence).']
];

// Metric dimension: id, name, unit, better, grain, evidence, period, caveat
const METRICS = [
  ['min_flow_met', 'BiOp minimum flow met', 'share of days', 'higher', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Days whose mean release met the NMFS 2024 BiOp minimum (applied to all years; USACE operated to the rules of each year).'],
  ['may15_below_rule_ft', 'Feet below the rule curve on 15 May', 'ft', 'lower', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Spring refill: mean over years. Simulated pools.'],
  ['summer_shortfall_ft', 'Summer shortfall below the rule curve (Jun–Sep)', 'ft', 'lower', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Mean ft below the rule curve, Jun–Sep.'],
  ['over_full_days', 'Days more than 1 ft over full pool', 'days', 'lower', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Dam-safety margin. The schedule did worse than the record here at several dams.'],
  ['over_full_max_ft', 'Largest excess over full pool', 'ft', 'lower', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', ''],
  ['release_changes_per_day', 'Release changes per day (6-hour steps)', 'changes/day', 'context', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'USACE record includes hydropower peaking, which the schedule does not model: steadier is not simply better.'],
  ['drawdown_days_held', 'Deep-drawdown days held', 'days', 'higher', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Days the pool stayed within 2 ft above a published deep-drawdown target (Oct–Jan). eligible_n = days with such a target in force.'],
  ['power_pool_dev_ft', 'Mean distance outside the power pool', 'ft', 'lower', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Re-regulating dams (Dexter, Big Cliff) only.'],
  ['revision_days', 'Days the issued schedule was revised', 'days', 'lower', 'dam', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Engine only.'],
  ['dam_min_met_all', 'BiOp minimum flow met, all dams pooled', 'share of days', 'higher', 'basin', 'data/schedule/trend-replay.json', 'WY2015–2026', 'Pooled over the dams with a minimum.'],
  ['mainstem_min_met', 'Mainstem minimum flow met', 'share of days', 'higher', 'mainstem', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Engine = USACE flow + (engine − USACE releases above), same day, no routing.'],
  ['flood_action_days', 'Days at or above NWS action flow', 'days', 'lower', 'control point', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'Engine had no river forecast (USACE did): the comparison favours USACE. Engine flows are estimated, not routed.'],
  ['flood_minor_days', 'Days at or above NWS minor-flood flow', 'days', 'lower', 'control point', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'As above.'],
  ['flood_peak_cfs', 'Highest daily peak flow', 'cfs', 'lower', 'control point', 'data/schedule/scorecard-*.json', 'WY2015–2026', 'As above.'],
  ['op_change_events_per_day', 'Release change events per day', 'events/day', 'context', 'dam', 'data/schedule/operability.json', '2023–2026', 'Hourly gaged release below the dam (USACE) vs the hourly releases the backtest followed.'],
  ['op_reversals_per_30d', 'Reversals within 24 h, per 30 days', 'count', 'lower', 'dam', 'data/schedule/operability.json', '2023–2026', 'Flip-flops: up then down (or down then up) within a day.'],
  ['op_off_hours_share', 'Changes starting outside 06:00–20:00', 'share', 'lower', 'dam', 'data/schedule/operability.json', '2023–2026', 'Night-time gate changes are harder to staff.'],
  ['op_short_hold_share', 'Levels held under 8 hours', 'share', 'lower', 'dam', 'data/schedule/operability.json', '2023–2026', ''],
  ['op_ramp_breach_share', 'Ramping hours above the published limit', 'share', 'lower', 'dam', 'data/schedule/operability.json', '2023–2026', 'Hours above 1.1 × the published hourly limit + 10 cfs.'],
  ['op_over_capacity_hours', 'Hours above the highest recorded release', 'hours', 'lower', 'dam', 'data/schedule/operability.json', '2023–2026', 'Unconstrained engine only can exceed it.'],
  ['live_pool_hit', 'Live: pool ended within band of the plan', 'share of days', 'higher', 'dam', 'data/schedule/scores.json', 'last 30 days', 'Live grading of the issued schedule; short record.'],
  ['live_release_agree', 'Live: suggested release agreed with USACE', 'share of days', 'context', 'dam', 'data/schedule/scores.json', 'last 30 days', 'Agreement, not correctness: reported, never graded as a miss.'],
  ['pool_target_miss_ft', 'Daily distance of the pool from the governing target', 'ft', 'lower', 'dam × day', 'replay (scripts/demo-daily.js)', 'WY2015–2026 daily', 'Governing target = lower of rule curve and published (injunction / IRRM) target; re-regulating dams: their power pool.'],
  ['fc_mae', 'Forecast mean absolute error', 'ft or cfs', 'lower', 'dam × lead', 'data/poolfc/skill.json', '2025-11-26 to 2026-11-25', 'Hindcast every 6 h; rain as forecast at the time. Calibrated in-sample on the wet season.'],
  ['fc_bias_ratio', 'Forecast bias (forecast ÷ observed)', 'ratio', 'closer to 1', 'site × lead', 'data/fcst-log/verify.json', 'last 30 days', 'External forecasts verified by this project; one month only.'],
  ['fc_mape', 'Forecast mean absolute % error', 'share', 'lower', 'site × lead', 'data/fcst-log/verify.json', 'last 30 days', 'External forecasts verified by this project; one month only.'],
  ['alert_lead_h', 'Alert lead time before the pool crossed its target', 'hours', 'higher', 'event', 'replay of scripts/alerts-forecast-backtest.js', '2025-11-26 to 2026-11-25', 'Today there is no automatic alert, so the comparison is against noticing it on the day.']
];

// Pacific calendar helpers (dates are local Pacific days already)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function season(m) { return m >= 10 || m === 1 ? 'Drawdown / flood season (Oct–Jan)' : m <= 5 ? 'Refill (Feb–May)' : 'Conservation (Jun–Sep)'; }

function dimDate() {
  const wy = has('schedule/wateryear.json') ? readJ('schedule/wateryear.json').years : {};
  const rows = [];
  for (let t = Date.UTC(2014, 9, 1); t <= Date.UTC(2026, 11, 31); t += DAY) {
    const d = new Date(t), y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
    rows.push({ date: d.toISOString().slice(0, 10), year: y, month: m, month_name: MONTHS[m - 1], year_month: d.toISOString().slice(0, 7),
      water_year: m >= 10 ? y + 1 : y, operating_season: season(m), season_order: m >= 10 || m === 1 ? 1 : m <= 5 ? 2 : 3,
      wet_season: m >= 11 || m <= 3 ? 'Wet (Nov–Mar)' : 'Dry (Apr–Oct)', storage_year_designation: wy[y] ? wy[y].designation : null });
  }
  return rows;
}

// ---- Scorecard (aggregates, honest headline numbers) -------------------------------------------------------------
function scorecardRows() {
  const rows = [];
  const add = (o) => { if (o.value != null && isFinite(o.value)) rows.push(o); };
  const A = has('schedule/scorecard-asissued.json') ? readJ('schedule/scorecard-asissued.json') : null;
  const O = has('schedule/scorecard-operable.json') ? readJ('schedule/scorecard-operable.json') : null;
  if (A && O) {
    Object.keys(A.windows).forEach((wk) => {
      const a = A.windows[wk], o = O.windows[wk]; if (!o) return;
      // usace / hindsight from as-issued; engine_asissued = its gefs column; engine_operable = the operable file's gefs column.
      const cols = (va, vo) => [['usace', va && va.usace], ['engine_asissued', va && va.gefs], ['engine_operable', vo && vo.gefs], ['hindsight', va && va.hindsight]];
      Object.keys(a.dams).forEach((c) => {
        const da = a.dams[c], dop = o.dams[c] || {};
        const put = (metric, va, vo, n) => cols(va, vo).forEach(([s, v]) => add({ window: wk, location_id: c, metric_id: metric, source_id: s, value: v, eligible_n: n == null ? null : n }));
        put('min_flow_met', da.minimumMet, dop.minimumMet);
        put('may15_below_rule_ft', da.may15BelowRuleFt, dop.may15BelowRuleFt, da.may15BelowRuleFt && da.may15BelowRuleFt.years);
        put('summer_shortfall_ft', da.summerShortfallFt, dop.summerShortfallFt);
        put('over_full_days', da.overFullPool && da.overFullPool.daysOver1ft, dop.overFullPool && dop.overFullPool.daysOver1ft);
        put('over_full_max_ft', da.overFullPool && da.overFullPool.maxFt, dop.overFullPool && dop.overFullPool.maxFt);
        put('release_changes_per_day', da.releaseChangesPerDay6h, dop.releaseChangesPerDay6h);
        if (da.deepDrawdownDaysHeld) put('drawdown_days_held', da.deepDrawdownDaysHeld, dop.deepDrawdownDaysHeld, da.deepDrawdownDaysHeld.eligible);
        if (da.powerPoolDeviationFt) put('power_pool_dev_ft', da.powerPoolDeviationFt, dop.powerPoolDeviationFt);
        put('revision_days', da.revisionDays, dop.revisionDays);
      });
      [['salemMinimumMet', 'SALEM_MAIN'], ['albanyMinimumMet', 'ALBANY_MAIN']].forEach(([k, id]) => cols(a.basin[k], o.basin[k]).forEach(([s, v]) => add({ window: wk, location_id: id, metric_id: 'mainstem_min_met', source_id: s, value: v })));
      Object.keys(a.points).forEach((p) => {
        const pa = a.points[p], po = o.points[p] || {};
        [['flood_action_days', 'actionDays'], ['flood_minor_days', 'minorDays'], ['flood_peak_cfs', 'peakCfs']].forEach(([m, k]) => cols(pa[k], po[k]).forEach(([s, v]) => add({ window: wk, location_id: p, metric_id: m, source_id: s, value: v, eligible_n: pa.days })));
      });
    });
  }
  // Trend-model replay (scripts/schedule-scorecard.js --variant trendop|gefsop|persop -> data/schedule/trend-replay.json):
  // basin-wide totals; gefsModel is the operable GEFS-driven schedule (= engine_operable).
  if (has('schedule/trend-replay.json')) {
    const TR = readJ('schedule/trend-replay.json'), MAP = { actionDays: ['flood_action_days', 'ALL_POINTS'], minorDays: ['flood_minor_days', 'ALL_POINTS'], damMinimumMet: ['dam_min_met_all', 'ALL_DAMS'], salemMinimumMet: ['mainstem_min_met', 'SALEM_MAIN'], albanyMinimumMet: ['mainstem_min_met', 'ALBANY_MAIN'], may15BelowRuleFt: ['may15_below_rule_ft', 'ALL_DAMS'], summerShortfallFt: ['summer_shortfall_ft', 'ALL_DAMS'], daysOver1ftAboveFull: ['over_full_days', 'ALL_DAMS'], releaseChangesPerDay6h: ['release_changes_per_day', 'ALL_DAMS'] };
    Object.keys(TR.windows || {}).forEach((wk) => Object.keys(TR.windows[wk]).forEach((k) => { const m = MAP[k], x = TR.windows[wk][k]; if (!m || !x) return;
      [['usace', x.usace], ['engine_trend', x.trend], ['engine_operable', x.gefsModel], ['engine_blend', x.blend], ['engine_noforecast', x.noForecast]].forEach(([src, v]) => add({ window: 'Trend replay ' + wk, location_id: m[1], metric_id: m[0], source_id: src, value: r(v, 3) })); }));
  }
  if (has('schedule/operability.json')) {
    const P = readJ('schedule/operability.json').operability;
    Object.keys(P).filter((k) => /^\d{4}-\d{4}$/.test(k)).forEach((wk) => {
      Object.keys(P[wk]).forEach((c) => {
        const x = P[wk][c];
        [['usace', x.usace], ['engine_asissued', x.engine], ['engine_operable', x.engineOperable]].forEach(([s, v]) => {
          if (!v) return;
          [['op_change_events_per_day', 'eventsPerDay'], ['op_reversals_per_30d', 'reversalsPer30d'], ['op_off_hours_share', 'offHoursShare'], ['op_short_hold_share', 'shortHoldShare'], ['op_ramp_breach_share', 'rampBreachShare'], ['op_over_capacity_hours', 'overCapHours']]
            .forEach(([m, k]) => add({ window: 'Operability ' + wk, location_id: c, metric_id: m, source_id: s, value: v[k], eligible_n: v.days }));
        });
      });
    });
  }
  if (has('schedule/scores.json')) {
    const S = readJ('schedule/scores.json').summary.d30;
    if (S) Object.keys(S.projects).forEach((c) => { const p = S.projects[c]; add({ window: 'Live ' + S.from + ' to ' + S.to, location_id: c, metric_id: 'live_pool_hit', source_id: 'engine_live', value: p.hit, eligible_n: p.n }); add({ window: 'Live ' + S.from + ' to ' + S.to, location_id: c, metric_id: 'live_release_agree', source_id: 'engine_live', value: p.agree, eligible_n: p.n }); });
  }
  return rows;
}

// ---- Forecast skill ----------------------------------------------------------------------------------------------
function forecastRows() {
  const rows = [];
  if (has('poolfc/skill.json')) {
    const S = readJ('poolfc/skill.json'), win = S.period;
    Object.keys(S.projects).forEach((c) => {
      const p = S.projects[c];
      Object.keys(p.leads || {}).forEach((lead) => Object.keys(p.leads[lead]).forEach((seas) => {
        const x = p.leads[lead][seas];
        [['fc_pool', x.mae], ['fc_pool_model', x.model], ['fc_persistence', x.flat], ['fc_trend', x.trend], ['fc_perfect_rain', x.perfect]].forEach(([s, v]) => {
          if (v != null) rows.push({ forecast_of: 'Pool elevation (ft)', location_id: c, lead_h: +lead, conditions: seas, source_id: s, n: x.n, mae: v, bias_ratio: null, mape: null, window: win });
        });
      }));
      ['wet', 'dry'].forEach((seas) => { const m = p.inflowMae72 && p.inflowMae72[seas]; if (!m) return;
        rows.push({ forecast_of: 'Reservoir inflow, next 72 h mean (cfs)', location_id: c, lead_h: 72, conditions: seas, source_id: 'fc_pool_model', n: m.n, mae: m.model, window: win });
        rows.push({ forecast_of: 'Reservoir inflow, next 72 h mean (cfs)', location_id: c, lead_h: 72, conditions: seas, source_id: 'fc_persistence', n: m.n, mae: m.persistence, window: win }); });
    });
  }
  // Trend forecast backtest (scripts/trendfc-fit.js -> data/trendfc/params.json): test years 2023– (fitted 2014–2022),
  // wet season; 3-h mean inflow; only the dams and leads where it is switched on (lead <= horizon).
  if (has('trendfc/params.json')) {
    const T = readJ('trendfc/params.json'), win = 'test ' + T.split.slice(0, 4) + '–' + T.period[1].slice(0, 4) + ', wet season';
    const REREG = { DEX: 1, BCL: 1, FOS: 1 };   // fed by an upstream dam: full = with our schedule upstream, fullNoFc = upstream release held
    Object.keys(T.projects).forEach((c) => { const p = T.projects[c];
      Object.keys(p.score || {}).forEach((l) => { if (+l > (p.horizon || 0)) return; const sc = p.score[l];
        [['all', sc.all], ['rising limb', sc.rising]].forEach(([cond, x]) => { if (!x) return;
          [['fc_persistence', x.persist], ['fc_trendfc', x.fullNoFc], [REREG[c] ? 'fc_trendfc_sched' : 'fc_trendfc_perfect', x.full]].forEach(([src, v]) => rows.push({ forecast_of: 'Reservoir inflow, trend forecast (cfs)', location_id: c, lead_h: +l, conditions: cond, source_id: src, n: x.n, mae: v, window: win })); });
        const x = sc.nwrfc; if (x && x.n) [['nwrfc', x.nwrfc], ['fc_persistence', x.persist], ['fc_trendfc', x.fullNoFc], [REREG[c] ? 'fc_trendfc_sched' : 'fc_trendfc_perfect', x.full]].forEach(([src, v]) => rows.push({ forecast_of: 'Reservoir inflow, trend forecast (cfs)', location_id: c, lead_h: +l, conditions: 'overlap with NWRFC archive', source_id: src, n: x.n, mae: v, window: 'Nov–Dec 2026' })); }); });
  }
  // Inflow the schedule replay planned with (data/schedule/trend-replay.json): next-72-h mean, 7 dams (HCR LOP CGR BLU FRN COT DOR).
  if (has('schedule/trend-replay.json')) {
    const TR = readJ('schedule/trend-replay.json');
    Object.keys(TR.windows || {}).forEach((wk) => [['inflowMae72', 'all'], ['inflowMae72Storm', 'storm']].forEach(([k, cond]) => { const x = TR.windows[wk][k]; if (!x) return;
      [['engine_trend', x.trend], ['engine_operable', x.gefsModel], ['engine_blend', x.blend], ['engine_noforecast', x.noForecast]].forEach(([src, v]) => { if (v != null) rows.push({ forecast_of: 'Reservoir inflow the schedule planned with, next 72 h mean (cfs)', location_id: 'ALL_DAMS', lead_h: 72, conditions: cond, source_id: src, n: null, mae: v, window: 'Trend replay ' + wk }); }); }));
  }
  if (has('fcst-log/verify.json')) {
    const V = readJ('fcst-log/verify.json'), win = V.window.from.slice(0, 10) + ' to ' + V.window.to.slice(0, 10);
    Object.keys(V.inflow || {}).forEach((c) => Object.keys(V.inflow[c]).forEach((l) => { const x = V.inflow[c][l]; rows.push({ forecast_of: 'Reservoir inflow (cfs)', location_id: c, lead_h: +l, conditions: 'all', source_id: 'nwrfc', n: x.n, bias_ratio: x.bias, mape: x.mape, window: win }); }));
    const SITE = { 14152000: 'jasper', 14157500: 'goshen', 14162500: 'vida', 14166000: 'harrisburg', 14174000: 'albany', 14183000: 'mehama', 14189000: 'jefferson', 14191000: 'salem' };
    Object.keys((V.flow && V.flow.willamette) || {}).forEach((s) => { if (!SITE[s]) return; Object.keys(V.flow.willamette[s]).forEach((l) => { const x = V.flow.willamette[s][l]; rows.push({ forecast_of: 'River flow at control point (cfs)', location_id: SITE[s], lead_h: +l, conditions: 'all', source_id: 'nwps', n: x.n, bias_ratio: x.bias, mape: x.mape, window: win }); }); });
    Object.keys((V.rain && V.rain.willamette) || {}).forEach((c) => Object.keys(V.rain.willamette[c].leads || {}).forEach((l) => { const x = V.rain.willamette[c].leads[l]; rows.push({ forecast_of: 'Basin rain (in)', location_id: c, lead_h: +l, conditions: 'all', source_id: 'openmeteo', n: x.n, mae: x.mae, bias_ratio: x.bias, window: win }); }));
  }
  return rows;
}

// ---- Alert events (replay of scripts/alerts-forecast-backtest.js, kept event by event) -----------------------------
// Same loop as that script's run() at the configured setting (36 h, band); it only aggregates, so the events are
// recomputed here rather than changing the alerts area.
function alertRows(hours, conf) {
  const need = ['schedule/fixtures/backtest-inputs.json.gz', 'poolfc/skill.json'];
  if (!need.every(has)) return null;
  const PF = require('../js/poolfc.js'), C = require('../js/schedule-core.js');
  const FX = require('./schedule-fixture.js'), BT = require('./schedule-backtest.js'), SK = require('./poolfc-skill.js'), AF = require('./alerts-forecast.js'), A = require('./alerts.js');
  const doc = FX.load(), inp = BT.fromDoc(doc), at = BT.at, R = require('./poolfc-rain.js').load();
  const skill = readJ('poolfc/skill.json');
  const dEnd = doc.today - 8 * DAY, dStart = dEnd - 364 * DAY;
  const cfg = A.normalize({ defaults: { release: { on: false }, poolfc: { on: true, hours, confidence: conf } }, rain: { basins: {} } }).cfg;
  const alerts = [], crossings = [];
  const iso = (t) => new Date(t - 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ');   // Pacific standard time
  const day = (t) => new Date(t - 8 * HOUR).toISOString().slice(0, 10);
  Object.keys(inp.data).forEach((c) => {
    if (AF.NO_TARGET[c]) return;
    const x = inp.data[c], tgt = (t) => { const g = C.governing(c, t, at(x.rule, t), x.pub ? x.pub.at(t) : null, 'limit', null); return g ? g.v : null; };
    let state = {}; const al = [];
    for (let t0 = dStart; t0 <= dEnd; t0 += 6 * HOUR) {
      const e0 = at(x.elev, t0); if (e0 == null) continue;
      const f = PF.project(c, t0, { rating: x.rating, out: x.out, inflow: x.inflow, pool: { t: t0, v: e0 }, poolHist: x.elev, horizon: hours + 6, skill: skill.projects[c], rain: R ? SK.rainFor(R, c, t0, hours + 6, false) : null });
      const inputs = { poolfc: {} };
      if (f) inputs.poolfc[c] = { f: { t0, v: f.v, lo: f.lo, hi: f.hi }, tgt };
      const res = AF.evaluate(inputs, state, cfg, t0, {}, A.eff);
      res.msgs.forEach(() => al.push(Object.assign({ issued: t0 }, res.state['poolfc:' + c])));
      state = res.state;
    }
    const side = (t) => { const e = at(x.elev, t), g = tgt(t); return e == null || g == null ? 0 : e >= g ? 1 : -1; }, real = [];
    let prev = 0;
    for (let t = dStart; t <= dEnd + hours * HOUR; t += HOUR) {
      const s = side(t); if (!s) continue;
      if (prev && s !== prev && side(t + 6 * HOUR) === s && side(t + 12 * HOUR) === s) real.push({ t, dir: s > 0 ? 'above' : 'below' });
      prev = s;
    }
    al.forEach((a, i) => {
      const hit = real.filter((q) => q.dir === a.dir && q.t > a.issued - 6 * HOUR && q.t <= a.issued + (hours + 12) * HOUR)[0];
      alerts.push({ alert_id: c + '-' + (i + 1), location_id: c, date: day(a.issued), issued_pt: iso(a.issued), direction: a.dir, confirmed: !!hit, crossed_pt: hit ? iso(hit.t) : null, lead_h: hit ? r((hit.t - a.issued) / HOUR, 1) : null, source_id: 'alert_poolfc' });
    });
    real.filter((q) => q.t <= dEnd).forEach((q, i) => {
      const w = al.filter((a) => a.dir === q.dir && a.issued <= q.t - 6 * HOUR && a.issued >= q.t - (hours + 12) * HOUR).sort((a, b) => a.issued - b.issued)[0];
      crossings.push({ crossing_id: c + '-x' + (i + 1), location_id: c, date: day(q.t), crossed_pt: iso(q.t), direction: q.dir, warned: !!w, lead_h: w ? r((q.t - w.issued) / HOUR, 1) : null });
    });
  });
  return { alerts, crossings, from: day(dStart), to: day(dEnd), hours, conf };
}

// ---- Daily replay facts --------------------------------------------------------------------------------------------
function dailyFacts() {
  if (!fs.existsSync(CACHE)) return null;
  const files = fs.readdirSync(CACHE).filter((f) => /^daily-\d{4}\.json$/.test(f)).sort();
  if (!files.length) return null;
  const sched = [], pool = [], flood = [];
  files.forEach((f) => {
    const y = JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8'));
    y.rows.forEach((x) => {
      const minApplies = x.min != null && x.min > 0;
      [['usace', x.aq], ['engine_operable', x.sq]].forEach(([s, q]) => {
        if (q == null) return;
        sched.push({ date: x.d, location_id: x.c, source_id: s, release_cfs: q, min_flow_cfs: x.min, min_applies: minApplies, min_met: minApplies ? q >= x.min - 1 : null, shortfall_cfs: minApplies ? Math.max(0, r(x.min - q, 0)) : null });
      });
      [['usace', x.ap, x.am], ['engine_operable', x.sp, x.sm]].forEach(([s, p, m]) => {
        if (p == null) return;
        pool.push({ date: x.d, location_id: x.c, source_id: s, pool_ft: p, target_ft: x.tgt, target_low_ft: x.lo, target_high_ft: x.hi, rule_curve_ft: x.rule, target_basis: x.why, miss_ft: m, above_target: x.tgt != null && m > 0 ? p > (x.hi != null ? x.hi : x.tgt) : null });
      });
    });
    Object.keys(y.points || {}).forEach((k) => { const o = y.points[k];
      flood.push({ year: y.year, location_id: k, source_id: 'usace', action_days: o.actDays, minor_days: o.actMinor, peak_cfs: o.actPeak, days: o.n });
      flood.push({ year: y.year, location_id: k, source_id: 'engine_operable', action_days: o.simDays, minor_days: o.simMinor, peak_cfs: o.simPeak, days: o.n }); });
  });
  return { sched, pool, flood, years: files.map((f) => +f.slice(6, 10)) };
}
// As-issued (unconstrained) and hindsight flood days per year, from the scorecard's perYear.
function floodYearsAsIssued() {
  if (!has('schedule/scorecard-asissued.json')) return [];
  const A = readJ('schedule/scorecard-asissued.json'), out = [];
  Object.keys(A.perYear).forEach((y) => Object.keys(A.perYear[y].points).forEach((k) => { const p = A.perYear[y].points[k];
    [['engine_asissued', 1], ['hindsight', 2]].forEach(([s, i]) => out.push({ year: +y, location_id: k, source_id: s, action_days: p.actionDays[i], minor_days: p.minorDays[i], peak_cfs: r(p.peakCfs[i], 0), days: null })); }));
  return out;
}

// ---- Measures (one definition -> measures.dax and the TMDL model) -------------------------------------------------
const MEASURES = require('../demo/powerbi/measures.js');

function writeDax() {
  const out = ['// Willamette Hydro demo: DAX measures', '// Generated by scripts/demo-export.js from demo/powerbi/measures.js. Paste each measure into the table named in',
    '// its header (Modeling > New measure). Measures reference tables by the CSV names; see README.md for the relationships.', ''];
  let folder = null;
  MEASURES.forEach((m) => {
    if (m.folder !== folder) { folder = m.folder; out.push('// ==== ' + folder + ' ' + '='.repeat(Math.max(0, 100 - folder.length))); out.push(''); }
    out.push('// ' + m.name + '  [home table: ' + m.table + ']' + (m.format ? '  [format: ' + m.format + ']' : ''));
    m.doc.split('\n').forEach((l) => out.push('// ' + l));
    out.push(m.name.replace(/[[\]]/g, '') + ' =');
    m.expr.trim().split('\n').forEach((l) => out.push('    ' + l));
    out.push('');
  });
  fs.writeFileSync(path.join(STATIC, 'measures.dax'), out.join('\n'));
  console.log('  measures.dax  ' + MEASURES.length + ' measures');
}

// ---- TMDL semantic model (text-based Power BI model) -----------------------------------------------------------
const TABLES = {
  dim_date: { date: 'date', year: 'int', month: 'int', month_name: 'text', year_month: 'text', water_year: 'int', operating_season: 'text', season_order: 'int', wet_season: 'text', storage_year_designation: 'text' },
  dim_location: { location_id: 'text', name: 'text', location_type: 'text', subbasin: 'text', role: 'text', action_cfs: 'num', minor_cfs: 'num', sort_order: 'int' },
  dim_source: { source_id: 'text', source_name: 'text', kind: 'text', honesty_label: 'text', description: 'text' },
  dim_metric: { metric_id: 'text', metric_name: 'text', unit: 'text', better: 'text', grain: 'text', evidence: 'text', period: 'text', caveat: 'text' },
  fact_scorecard: { window: 'text', location_id: 'text', metric_id: 'text', source_id: 'text', value: 'num', eligible_n: 'num' },
  fact_schedule_daily: { date: 'date', location_id: 'text', source_id: 'text', release_cfs: 'num', min_flow_cfs: 'num', min_applies: 'int', min_met: 'int', shortfall_cfs: 'num' },
  fact_pool_target_daily: { date: 'date', location_id: 'text', source_id: 'text', pool_ft: 'num', target_ft: 'num', target_low_ft: 'num', target_high_ft: 'num', rule_curve_ft: 'num', target_basis: 'text', miss_ft: 'num', above_target: 'int' },
  fact_flood_days_yearly: { year: 'int', location_id: 'text', source_id: 'text', action_days: 'num', minor_days: 'num', peak_cfs: 'num', days: 'num' },
  fact_forecast_skill: { forecast_of: 'text', location_id: 'text', lead_h: 'int', conditions: 'text', source_id: 'text', n: 'num', mae: 'num', bias_ratio: 'num', mape: 'num', window: 'text' },
  fact_alert_events: { alert_id: 'text', location_id: 'text', date: 'date', issued_pt: 'text', direction: 'text', confirmed: 'int', crossed_pt: 'text', lead_h: 'num', source_id: 'text' },
  fact_pool_crossings: { crossing_id: 'text', location_id: 'text', date: 'date', crossed_pt: 'text', direction: 'text', warned: 'int', lead_h: 'num' },
  dim_feature: { feature_id: 'text', feature: 'text', tab: 'text', url: 'text', question: 'text', benefit_type: 'text', replaces: 'text', has_outcome_metric: 'int', sort_order: 'int' },
  fact_feature_metrics: { feature_id: 'text', metric: 'text', value: 'num', baseline: 'num', baseline_label: 'text', unit: 'text', better: 'text', kind: 'text', period: 'text', evidence: 'text', note: 'text' },
  fact_alert_noise: { location_id: 'text', alert_type: 'text', threshold: 'text', per_month: 'num', current_setting: 'int', type_enabled: 'int' }
};
const RELS = [];
Object.keys(TABLES).filter((t) => /^fact_/.test(t)).forEach((t) => {
  const cols = TABLES[t];
  if (cols.date) RELS.push([t, 'date', 'dim_date', 'date']);
  if (cols.location_id) RELS.push([t, 'location_id', 'dim_location', 'location_id']);
  if (cols.source_id) RELS.push([t, 'source_id', 'dim_source', 'source_id']);
  if (cols.metric_id) RELS.push([t, 'metric_id', 'dim_metric', 'metric_id']);
  if (cols.feature_id) RELS.push([t, 'feature_id', 'dim_feature', 'feature_id']);
});

// M query that loads one table from the published CSVs (also used in power-query.m).
const DT = { date: ['dateTime', 'type date'], int: ['int64', 'Int64.Type'], num: ['double', 'type number'], text: ['string', 'type text'] };
function mQuery(t, urlExpr) {
  const cols = TABLES[t], types = Object.keys(cols).map((c) => '{"' + c + '", ' + DT[cols[c]][1] + '}').join(', ');
  return ['let',
    '    Source = Csv.Document(' + urlExpr + ', [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),',
    '    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),',
    '    Typed = Table.TransformColumnTypes(Promoted, {' + types + '}, "en-US")',
    'in', '    Typed'];
}
// One table in TMDL, indented by `ind` tabs.
function tableTmdl(t, ind) {
  const T = (n) => '\t'.repeat(ind + n), cols = TABLES[t], L = [T(0) + 'table ' + tq(t), ''];
  MEASURES.filter((m) => m.table === t).forEach((m) => {
    L.push(T(1) + 'measure ' + tq(m.name) + ' =');
    m.expr.trim().split('\n').forEach((l) => L.push(T(3) + l));
    if (m.format) L.push(T(2) + 'formatString: ' + m.format);
    L.push(T(2) + 'displayFolder: ' + m.folder, '');
  });
  Object.keys(cols).forEach((c) => {
    L.push(T(1) + 'column ' + tq(c), T(2) + 'dataType: ' + DT[cols[c]][0]);
    if (cols[c] === 'date') L.push(T(2) + 'formatString: yyyy-mm-dd');
    if (t === 'dim_date' && c === 'month_name') L.push(T(2) + 'sortByColumn: month');
    L.push(T(2) + 'sourceColumn: ' + c, T(2) + 'summarizeBy: none', '');
  });
  L.push(T(1) + 'partition ' + tq(t) + ' = m', T(2) + 'mode: import', T(2) + 'source =');
  mQuery(t, 'Web.Contents(BaseUrl, [RelativePath = "' + t + '.csv"])').forEach((l) => L.push(T(4) + l));
  L.push('');
  return L.join('\n');
}
function tq(n) { n = n.replace(/[[\]]/g, ''); return /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : "'" + n.replace(/'/g, "''") + "'"; }
const BASE_EXPR = 'expression BaseUrl = "' + BASE_URL + '" meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=true]';
const relTmdl = (ind) => RELS.map(([ft, fc, tt, tc], i) => '\t'.repeat(ind) + 'relationship rel_' + (i + 1) + '_' + ft + '_' + fc + '\n' + '\t'.repeat(ind + 1) + 'fromColumn: ' + ft + '.' + fc + '\n' + '\t'.repeat(ind + 1) + 'toColumn: ' + tt + '.' + tc + '\n').join('\n');

function writeTmdl() {
  // (a) Semantic-model folder (Tabular Editor / PBIP).
  const base = path.join(STATIC, 'tmdl', 'WillametteDemo.SemanticModel'), def = path.join(base, 'definition'), tdir = path.join(def, 'tables');
  fs.rmSync(path.join(STATIC, 'tmdl'), { recursive: true, force: true });
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(base, 'definition.pbism'), JSON.stringify({ version: '4.0', settings: {} }, null, 2) + '\n');
  fs.writeFileSync(path.join(def, 'database.tmdl'), 'database WillametteDemo\n\tcompatibilityLevel: 1567\n');
  fs.writeFileSync(path.join(def, 'model.tmdl'), ['model Model', '\tculture: en-US', '\tdefaultPowerBIDataSourceVersion: powerBI_V3', '\tsourceQueryCulture: en-US', '', ...Object.keys(TABLES).map((t) => 'ref table ' + t), ''].join('\n'));
  fs.writeFileSync(path.join(def, 'expressions.tmdl'), BASE_EXPR + '\n');
  Object.keys(TABLES).forEach((t) => fs.writeFileSync(path.join(tdir, t + '.tmdl'), tableTmdl(t, 0)));
  fs.writeFileSync(path.join(def, 'relationships.tmdl'), relTmdl(0));
  // (b) One script for Power BI Desktop's TMDL view (paste, Apply): creates everything in one step.
  // No comment lines: '///' is a description in TMDL. Generated by this script; see demo/powerbi/README.md.
  const S = ['createOrReplace', '', '\t' + BASE_EXPR, ''];
  Object.keys(TABLES).forEach((t) => S.push(tableTmdl(t, 1)));
  S.push(relTmdl(1));
  fs.writeFileSync(path.join(STATIC, 'model-tmdl-view.tmdl'), S.join('\n'));
  console.log('  tmdl/ + model-tmdl-view.tmdl  ' + Object.keys(TABLES).length + ' tables, ' + RELS.length + ' relationships');
}

// Power Query M: the BaseUrl parameter and one query per table, each headed by a '// <name>' line, so that the whole file
// can be pasted into the Queries pane in one go (the query names come from those lines) or block by block. No other
// comment lines: they would become query names. Guide: demo/powerbi/README.md.
const TABLE_DOC = {
  dim_date: 'Calendar 2014-10-01 to 2026-12-31: water year, operating season, storage-year designation',
  dim_location: '13 dams, 8 NWS flood control points, Salem / Albany mainstem gauges',
  dim_source: 'Who produced a number, with its honesty label',
  dim_metric: 'Scorecard metrics: unit, better direction, evidence file, period, caveat',
  dim_feature: 'Dashboard features: the question each answers, what it replaces, link',
  fact_feature_metrics: 'Evidence per feature: value vs baseline, kind (live / backtest / hindcast / count), period, file',
  fact_scorecard: '12-year schedule aggregates per dam / point / gauge, metric and source',
  fact_pool_target_daily: 'Daily pool vs governing target per dam, USACE vs schedule, WY2015-2026',
  fact_schedule_daily: 'Daily release vs BiOp minimum per dam, USACE vs schedule, WY2015-2026',
  fact_flood_days_yearly: 'Days above NWS action / minor-flood flow per control point and year',
  fact_forecast_skill: 'Forecast error by lead time and conditions: ours vs baselines, external forecasts',
  fact_alert_events: 'Each pool-forecast alert in the hindcast year: confirmed, lead time',
  fact_pool_crossings: 'Each recorded pool crossing of its target: warned, lead time',
  fact_alert_noise: 'Alerts a month per dam, type and threshold; current_setting = today'
};
function writePowerQuery() {
  const L = ['// BaseUrl', '"' + BASE_URL + '" meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=true]', ''];
  Object.keys(TABLES).forEach((t) => { L.push('// ' + t, ...mQuery(t, 'Web.Contents(BaseUrl, [RelativePath = "' + t + '.csv"])'), ''); });
  fs.writeFileSync(path.join(STATIC, 'power-query.m'), L.join('\n'));
  const D = ['table,column,type,table_description'];
  Object.keys(TABLES).forEach((t) => Object.keys(TABLES[t]).forEach((c) => D.push([t, c, { date: 'date', int: 'whole number', num: 'decimal number', text: 'text' }[TABLES[t][c]], TABLE_DOC[t]].map(csvCell).join(','))));
  fs.writeFileSync(path.join(STATIC, 'dictionary.csv'), D.join('\n') + '\n');
  console.log('  power-query.m  ' + Object.keys(TABLES).length + ' queries + BaseUrl; dictionary.csv');
}

// ---- Summary for the one-pager -------------------------------------------------------------------------------------
function summarize(sc, daily, fc, al) {
  const S = { generated: new Date().toISOString().slice(0, 10), trendForecast: has('trendfc/params.json') ? 'validated prototype, live on the site since 2026-12-27' : 'upcoming' };
  const pick = (w, loc, m, s) => { const x = sc.filter((o) => o.window === w && o.location_id === loc && o.metric_id === m && o.source_id === s)[0]; return x ? x.value : null; };
  const W = 'WY2015-2026', SRC = ['usace', 'engine_operable', 'hindsight'];
  const dams = DAMS.map((d) => d[0]);
  S.dams = dams.map((c) => { const o = { code: c, name: DAMS.filter((d) => d[0] === c)[0][1] };
    ['min_flow_met', 'may15_below_rule_ft', 'summer_shortfall_ft', 'over_full_days', 'drawdown_days_held', 'release_changes_per_day'].forEach((m) => { o[m] = SRC.map((s) => pick(W, c, m, s)); });
    o.drawdown_eligible = (sc.filter((x) => x.window === W && x.location_id === c && x.metric_id === 'drawdown_days_held')[0] || {}).eligible_n || null;
    return o; });
  S.mainstem = { albany: SRC.map((s) => pick(W, 'ALBANY_MAIN', 'mainstem_min_met', s)), salem: SRC.map((s) => pick(W, 'SALEM_MAIN', 'mainstem_min_met', s)) };
  S.flood = POINTS.map((p) => ({ id: p[0], name: p[1], action: ['usace', 'engine_operable', 'engine_asissued', 'hindsight'].map((s) => pick(W, p[0], 'flood_action_days', s)), minor: ['usace', 'engine_operable', 'engine_asissued', 'hindsight'].map((s) => pick(W, p[0], 'flood_minor_days', s)) }));
  const tot = (m, s) => S.flood.reduce((a, p) => a + (p[m][['usace', 'engine_operable', 'engine_asissued', 'hindsight'].indexOf(s)] || 0), 0);
  S.floodTotals = { action: ['usace', 'engine_operable', 'engine_asissued', 'hindsight'].map((s) => tot('action', s)), minor: ['usace', 'engine_operable', 'engine_asissued', 'hindsight'].map((s) => tot('minor', s)) };
  const ops = sc.filter((x) => /^Operability/.test(x.window));
  if (ops.length) { const range = (m, s) => { const v = ops.filter((x) => x.metric_id === m && x.source_id === s).map((x) => x.value); return v.length ? [Math.min.apply(null, v), Math.max.apply(null, v)] : null; };
    S.ops = { window: ops[0].window.replace('Operability ', ''), reversals: ['usace', 'engine_operable'].map((s) => range('op_reversals_per_30d', s)), offHours: ['usace', 'engine_operable'].map((s) => range('op_off_hours_share', s)), shortHold: ['usace', 'engine_operable'].map((s) => range('op_short_hold_share', s)) }; }
  if (daily) {
    const tol = 2, by = {};
    daily.pool.forEach((x) => { if (x.miss_ft == null) return; const k = x.source_id; const o = by[k] || (by[k] = { n: 0, ok: 0 }); o.n++; if (x.miss_ft <= tol) o.ok++; });
    const mm = {}; daily.sched.forEach((x) => { if (!x.min_applies) return; const o = mm[x.source_id] || (mm[x.source_id] = { n: 0, ok: 0, short: 0 }); o.n++; if (x.min_met) o.ok++; o.short += x.shortfall_cfs || 0; });
    S.daily = { years: daily.years[0] + '–' + daily.years[daily.years.length - 1], tolFt: tol,
      withinBand: { usace: r(by.usace.ok / by.usace.n, 3), engine_operable: r(by.engine_operable.ok / by.engine_operable.n, 3) },
      minMet: { usace: r(mm.usace.ok / mm.usace.n, 3), engine_operable: r(mm.engine_operable.ok / mm.engine_operable.n, 3) },
      rows: daily.pool.length + daily.sched.length };
    // per dam within band
    S.daily.perDam = dams.map((c) => { const f = (s) => { const v = daily.pool.filter((x) => x.location_id === c && x.source_id === s && x.miss_ft != null); return v.length ? r(v.filter((x) => x.miss_ft <= tol).length / v.length, 3) : null; }; return { code: c, usace: f('usace'), engine: f('engine_operable') }; });
  }
  if (fc.length) {
    const avg = (lead, s, cond) => { const v = fc.filter((x) => x.forecast_of === 'Pool elevation (ft)' && x.lead_h === lead && x.source_id === s && x.conditions === cond && x.mae != null); if (!v.length) return null; const n = v.reduce((a, x) => a + x.n, 0); return r(v.reduce((a, x) => a + x.mae * x.n, 0) / n, 2); };
    S.fc = [6, 24, 72, 120].map((l) => ({ lead: l, ours: avg(l, 'fc_pool', 'all'), persistence: avg(l, 'fc_persistence', 'all'), perfect: avg(l, 'fc_perfect_rain', 'all'), oursStorm: avg(l, 'fc_pool', 'storm'), persistenceStorm: avg(l, 'fc_persistence', 'storm') }));
    S.fcWindow = (fc.filter((x) => x.source_id === 'fc_pool')[0] || {}).window;
  }
  if (al) {
    const lead = al.crossings.filter((x) => x.warned).map((x) => x.lead_h).sort((a, b) => a - b);
    S.alerts = { window: al.from + ' to ' + al.to, hours: al.hours, alerts: al.alerts.length, confirmed: al.alerts.filter((x) => x.confirmed).length, crossings: al.crossings.length, warned: lead.length, medianLeadH: lead.length ? lead[Math.floor(lead.length / 2)] : null };
  }
  return S;
}

function writeOnePager(S) {
  const f = path.join(ROOT, 'demo', 'index.html');
  if (!fs.existsSync(f)) return;
  const h = fs.readFileSync(f, 'utf8'), a = '<script id="demo-data" type="application/json">', b = '</script>';
  const i = h.indexOf(a), j = h.indexOf(b, i);
  if (i < 0 || j < 0) return console.log('  demo/index.html: no data block');
  fs.writeFileSync(f, h.slice(0, i + a.length) + JSON.stringify(S).replace(/</g, '\\u003c') + h.slice(j));
  console.log('  demo/index.html data block updated');
}

// ---- Main ----------------------------------------------------------------------------------------------------------
async function main() {
  if (process.argv.includes('--replay')) {
    await new Promise((res, rej) => { const p = require('child_process').spawn(process.execPath, [path.join(__dirname, 'demo-daily.js'), 'all'], { stdio: 'inherit' }); p.on('exit', (c) => (c ? rej(new Error('replay failed')) : res())); });
  }
  if (!has('schedule/scorecard-asissued.json')) { console.error('data/ missing: run scripts/data-checkout.sh first'); process.exit(1); }
  fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(STATIC, { recursive: true });
  const prev = fs.existsSync(path.join(OUT, 'summary.json')) ? JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8')) : {};
  console.log(path.relative(ROOT, OUT) + '/:');
  writeCsv('dim_date', Object.keys(TABLES.dim_date), dimDate());
  const loc = DAMS.map((d) => ({ location_id: d[0], name: d[1], location_type: 'dam', subbasin: d[2], role: d[3], sort_order: d[4] }));
  let cp = {}; try { const A = readJ('schedule/scorecard-asissued.json').windows['WY2015-2026'].points; cp = A; } catch (e) { /* none */ }
  POINTS.forEach((p) => loc.push({ location_id: p[0], name: p[1], location_type: 'control point', subbasin: p[2], role: 'NWS flood control point', action_cfs: cp[p[0]] ? cp[p[0]].actionCfs : null, minor_cfs: cp[p[0]] ? cp[p[0]].minorCfs : null, sort_order: p[3] }));
  loc.push({ location_id: 'SALEM_MAIN', name: 'Salem mainstem minimum', location_type: 'mainstem gauge', subbasin: 'Mainstem', role: 'BiOp mainstem minimum flow', sort_order: 22 });
  loc.push({ location_id: 'ALBANY_MAIN', name: 'Albany mainstem minimum', location_type: 'mainstem gauge', subbasin: 'Mainstem', role: 'BiOp mainstem minimum flow', sort_order: 23 });
  loc.push({ location_id: 'ALL_DAMS', name: 'All 13 dams (basin total)', location_type: 'basin total', subbasin: 'All', role: 'basin-wide figure', sort_order: 24 });
  loc.push({ location_id: 'ALL_POINTS', name: 'All 8 control points (basin total)', location_type: 'basin total', subbasin: 'All', role: 'basin-wide figure', sort_order: 25 });
  writeCsv('dim_location', Object.keys(TABLES.dim_location), loc);
  writeCsv('dim_source', Object.keys(TABLES.dim_source), SOURCES.map((s) => ({ source_id: s[0], source_name: s[1], kind: s[2], honesty_label: s[3], description: s[4] })));
  writeCsv('dim_metric', Object.keys(TABLES.dim_metric), METRICS.map((m) => ({ metric_id: m[0], metric_name: m[1], unit: m[2], better: m[3], grain: m[4], evidence: m[5], period: m[6], caveat: m[7] })));
  const sc = scorecardRows();
  writeCsv('fact_scorecard', Object.keys(TABLES.fact_scorecard), sc);
  const fc = forecastRows();
  writeCsv('fact_forecast_skill', Object.keys(TABLES.fact_forecast_skill), fc);
  const cfgA = has('alerts/config.json') ? readJ('alerts/config.json').defaults.poolfc : { hours: 36, confidence: 'band' };
  const al = alertRows(cfgA.hours || 36, cfgA.confidence || 'band');
  if (al) { writeCsv('fact_alert_events', Object.keys(TABLES.fact_alert_events), al.alerts); writeCsv('fact_pool_crossings', Object.keys(TABLES.fact_pool_crossings), al.crossings); }
  const daily = dailyFacts();
  if (daily) {
    writeCsv('fact_schedule_daily', Object.keys(TABLES.fact_schedule_daily), daily.sched);
    writeCsv('fact_pool_target_daily', Object.keys(TABLES.fact_pool_target_daily), daily.pool);
    writeCsv('fact_flood_days_yearly', Object.keys(TABLES.fact_flood_days_yearly), daily.flood.concat(floodYearsAsIssued()));
  } else console.log('  (no replay cache in .cache/demo: daily CSVs left as they are; run with --replay)');
  const S = summarize(sc, daily, fc, al);
  if (!S.daily && prev.daily) S.daily = prev.daily;   // no replay this run: the daily CSVs (and their summary) stand
  const F = require('./demo-features.js').features({ readJ, has, ROOT, daily: S.daily, fc: S.fc, fcWindow: S.fcWindow, alerts: S.alerts, sc });
  writeCsv('dim_feature', Object.keys(TABLES.dim_feature), F.dim);
  writeCsv('fact_feature_metrics', Object.keys(TABLES.fact_feature_metrics), F.metrics);
  writeCsv('fact_alert_noise', Object.keys(TABLES.fact_alert_noise), F.noise);
  S.features = F.dim.map((d) => ({ id: d.feature_id, name: d.feature, tab: d.tab, url: d.url, question: d.question, benefit: d.benefit_type, replaces: d.replaces, metrics: F.metrics.filter((m) => m.feature_id === d.feature_id) }));
  S.baseUrl = BASE_URL;
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(S, null, 1) + '\n');
  console.log(path.relative(ROOT, STATIC) + '/:');
  writeDax();
  writeTmdl();
  writePowerQuery();
  if (process.argv.includes('--embed')) writeOnePager(S);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { TABLES, RELS, METRICS, SOURCES, scorecardRows, forecastRows };
