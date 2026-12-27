/*
 * DAX measures for the Power BI demo, defined once: scripts/demo-export.js writes them to measures.dax (to paste by hand)
 * and into the TMDL model (tmdl/). Each: name, home table, display folder, format string, a plain comment, the DAX.
 * Sources (dim_source[source_id]): usace = recorded; engine_operable = our schedule, operable mode, forecasts as issued
 * (prototype, simulated); hindsight = same with perfect forecasts (upper bound, not achievable).
 */
'use strict';

var M = [];
function m(folder, table, name, format, doc, expr) { M.push({ folder: folder, table: table, name: name, format: format, doc: doc, expr: expr }); }

// ---- Schedule vs USACE: pool vs governing target (daily replay) ----------------------------------------------------
m('Schedule vs USACE', 'fact_pool_target_daily', 'Band Tolerance (ft)', '0.0',
  'How close (ft) to the governing target counts as "within band". 2 ft = the widest pool band the live grading uses.\nChange the number here to test sensitivity.',
  '2');
m('Schedule vs USACE', 'fact_pool_target_daily', 'Pool Days', '#,0',
  'Dam-days with a pool and a governing target (the denominator of the band measures).',
  'COUNTROWS ( FILTER ( fact_pool_target_daily, NOT ISBLANK ( fact_pool_target_daily[miss_ft] ) ) )');
m('Schedule vs USACE', 'fact_pool_target_daily', '% Days Within Target Band', '0.0%',
  'Share of dam-days whose pool (00:00) was within the tolerance of the governing target\n(lower of rule curve and injunction / IRRM target; Dexter and Big Cliff: inside their power pool).\nFollows whatever source is in the filter context: use a source slicer, or the two measures below.',
  'VAR tol = [Band Tolerance (ft)]\nRETURN\n    DIVIDE (\n        COUNTROWS ( FILTER ( fact_pool_target_daily, fact_pool_target_daily[miss_ft] <= tol ) ),\n        [Pool Days]\n    )');
m('Schedule vs USACE', 'fact_pool_target_daily', '% Within Band (USACE)', '0.0%',
  'Recorded operation.',
  'CALCULATE ( [% Days Within Target Band], dim_source[source_id] = "usace" )');
m('Schedule vs USACE', 'fact_pool_target_daily', '% Within Band (Schedule)', '0.0%',
  'Our schedule, operable mode, forecasts as issued. PROTOTYPE, SIMULATED pools.',
  'CALCULATE ( [% Days Within Target Band], dim_source[source_id] = "engine_operable" )');
m('Schedule vs USACE', 'fact_pool_target_daily', 'Within Band Difference (pts)', '+0.0%;-0.0%;0.0%',
  'Schedule minus USACE, in percentage points. Positive = the simulation stayed near the target more often.\nA finding to check with operators, not a judgement of USACE (they balance constraints the model lacks).',
  '[% Within Band (Schedule)] - [% Within Band (USACE)]');
m('Schedule vs USACE', 'fact_pool_target_daily', 'Mean Distance From Target (ft)', '0.0',
  'Average feet between the pool and the governing target (0 inside a band).',
  'AVERAGE ( fact_pool_target_daily[miss_ft] )');
m('Schedule vs USACE', 'fact_pool_target_daily', 'Days Above Target in Drawdown Season', '#,0',
  'Dam-days, Oct–Jan, with the pool above the target by more than the tolerance (deep drawdown not reached).',
  'VAR tol = [Band Tolerance (ft)]\nRETURN\n    CALCULATE (\n        COUNTROWS ( fact_pool_target_daily ),\n        fact_pool_target_daily[above_target] = 1,\n        fact_pool_target_daily[miss_ft] > tol,\n        dim_date[season_order] = 1\n    )');

// ---- Minimum flows (daily replay) ----------------------------------------------------------------------------------
m('Minimum flows', 'fact_schedule_daily', 'Min Flow Days', '#,0',
  'Dam-days with a BiOp minimum above zero at the dam (NMFS 2024 BiOp tables applied to every year).',
  'CALCULATE ( COUNTROWS ( fact_schedule_daily ), fact_schedule_daily[min_applies] = 1 )');
m('Minimum flows', 'fact_schedule_daily', '% Min Flow Met', '0.0%',
  'Share of those days whose daily mean release met the minimum (1 cfs tolerance).',
  'DIVIDE ( CALCULATE ( COUNTROWS ( fact_schedule_daily ), fact_schedule_daily[min_met] = 1 ), [Min Flow Days] )');
m('Minimum flows', 'fact_schedule_daily', '% Min Flow Met (USACE)', '0.0%',
  'Recorded operation. Note: USACE operated to the 2008 BiOp and the injunction, not the 2024 tables used here.',
  'CALCULATE ( [% Min Flow Met], dim_source[source_id] = "usace" )');
m('Minimum flows', 'fact_schedule_daily', '% Min Flow Met (Schedule)', '0.0%',
  'Our schedule, operable mode, forecasts as issued. PROTOTYPE, SIMULATED.',
  'CALCULATE ( [% Min Flow Met], dim_source[source_id] = "engine_operable" )');
m('Minimum flows', 'fact_schedule_daily', 'Min Flow Shortfall (acre-ft)', '#,0',
  'Water missing below the minimum, summed: cfs-days × 1.9835 acre-ft.',
  'SUM ( fact_schedule_daily[shortfall_cfs] ) * 1.9835');

// ---- Scorecard (12-year aggregates; same numbers as docs/reports/schedule-vs-usace.html) ----------------------------
m('Scorecard', 'fact_scorecard', 'Scorecard Value', '#,0.0##',
  'The value of the metric(s) in context. Counts (days, hours) add up across dams; shares and feet are averaged\n(unweighted across dams). Put dim_metric[metric_name] and dim_source[source_name] on a matrix.',
  'VAR u = SELECTEDVALUE ( dim_metric[unit] )\nRETURN\n    IF (\n        u IN { "days", "hours" },\n        SUM ( fact_scorecard[value] ),\n        AVERAGE ( fact_scorecard[value] )\n    )');
m('Scorecard', 'fact_scorecard', 'Scorecard USACE', '#,0.0##', 'Recorded operation.', 'CALCULATE ( [Scorecard Value], dim_source[source_id] = "usace" )');
m('Scorecard', 'fact_scorecard', 'Scorecard Schedule', '#,0.0##', 'Our schedule, operable mode, forecasts as issued. PROTOTYPE, SIMULATED.', 'CALCULATE ( [Scorecard Value], dim_source[source_id] = "engine_operable" )');
m('Scorecard', 'fact_scorecard', 'Scorecard Hindsight', '#,0.0##', 'Perfect-forecast upper bound. NOT ACHIEVABLE: shows the ceiling better forecasts could reach.', 'CALCULATE ( [Scorecard Value], dim_source[source_id] = "hindsight" )');
m('Scorecard', 'fact_scorecard', 'Who Scored Better', null,
  'Per metric: which side the numbers favour, using dim_metric[better]. Shows both directions on purpose.\n"context" metrics (e.g. release changes) are not graded.',
  'VAR b = SELECTEDVALUE ( dim_metric[better] )\nVAR us = [Scorecard USACE]\nVAR sc = [Scorecard Schedule]\nRETURN\n    SWITCH (\n        TRUE (),\n        ISBLANK ( us ) || ISBLANK ( sc ), BLANK (),\n        b = "higher" && sc > us, "Schedule (simulated)",\n        b = "higher" && sc < us, "USACE",\n        b = "lower" && sc < us, "Schedule (simulated)",\n        b = "lower" && sc > us, "USACE",\n        b = "context", "not graded",\n        "tie"\n    )');
m('Scorecard', 'fact_scorecard', 'Drawdown Days Held (Schedule vs USACE)', '+#,0;-#,0;0',
  'Deep-drawdown days held, schedule minus USACE, WY2015–2026 (Oct–Jan, published deep-drawdown targets).',
  'CALCULATE ( SUM ( fact_scorecard[value] ), dim_metric[metric_id] = "drawdown_days_held", dim_source[source_id] = "engine_operable", fact_scorecard[window] = "WY2015-2026" )\n    - CALCULATE ( SUM ( fact_scorecard[value] ), dim_metric[metric_id] = "drawdown_days_held", dim_source[source_id] = "usace", fact_scorecard[window] = "WY2015-2026" )');
m('Scorecard', 'fact_scorecard', 'Refill Gap 15 May (ft, Schedule vs USACE)', '+0.0;-0.0;0.0',
  'Feet below the rule curve on 15 May, schedule minus USACE, averaged over the dams in context. Negative = fuller in spring.',
  'CALCULATE ( AVERAGE ( fact_scorecard[value] ), dim_metric[metric_id] = "may15_below_rule_ft", dim_source[source_id] = "engine_operable", fact_scorecard[window] = "WY2015-2026" )\n    - CALCULATE ( AVERAGE ( fact_scorecard[value] ), dim_metric[metric_id] = "may15_below_rule_ft", dim_source[source_id] = "usace", fact_scorecard[window] = "WY2015-2026" )');

// ---- Floods (where USACE does better) --------------------------------------------------------------------------------
m('Floods', 'fact_flood_days_yearly', 'Flood Action Days', '#,0',
  'Days at or above the NWS action flow at the control points in context.',
  'SUM ( fact_flood_days_yearly[action_days] )');
m('Floods', 'fact_flood_days_yearly', 'Flood Action Days (USACE)', '#,0', 'Recorded.', 'CALCULATE ( [Flood Action Days], dim_source[source_id] = "usace" )');
m('Floods', 'fact_flood_days_yearly', 'Flood Action Days (Schedule)', '#,0',
  'Simulated, operable mode. The schedule had NO river forecast at the control points (USACE did): this is where USACE does better.',
  'CALCULATE ( [Flood Action Days], dim_source[source_id] = "engine_operable" )');
m('Floods', 'fact_flood_days_yearly', 'Flood Action Days (Hindsight)', '#,0',
  'Same logic with a perfect river forecast: upper bound, not achievable. Shows what a real forecast archive could unlock.',
  'CALCULATE ( [Flood Action Days], dim_source[source_id] = "hindsight" )');
m('Floods', 'fact_flood_days_yearly', 'Extra Flood Days vs USACE', '+#,0;-#,0;0',
  'Schedule minus USACE. Positive = worse than the record.',
  '[Flood Action Days (Schedule)] - [Flood Action Days (USACE)]');

// ---- Forecast skill ------------------------------------------------------------------------------------------------
m('Forecast skill', 'fact_forecast_skill', 'Forecast MAE', '#,0.00',
  'Mean absolute error, weighted by the number of forecasts (n). Units follow fact_forecast_skill[forecast_of]:\nalways filter to one forecast_of (e.g. "Pool elevation (ft)").',
  'DIVIDE (\n    SUMX ( FILTER ( fact_forecast_skill, NOT ISBLANK ( fact_forecast_skill[mae] ) ), fact_forecast_skill[n] * fact_forecast_skill[mae] ),\n    SUMX ( FILTER ( fact_forecast_skill, NOT ISBLANK ( fact_forecast_skill[mae] ) ), fact_forecast_skill[n] )\n)');
m('Forecast skill', 'fact_forecast_skill', 'MAE Ours', '#,0.00', 'Our pool forecast as drawn on the site (hindcast, rain as forecast at the time).', 'CALCULATE ( [Forecast MAE], dim_source[source_id] = "fc_pool" )');
m('Forecast skill', 'fact_forecast_skill', 'MAE Persistence', '#,0.00', 'Baseline: assume no change.', 'CALCULATE ( [Forecast MAE], dim_source[source_id] = "fc_persistence" )');
m('Forecast skill', 'fact_forecast_skill', 'Skill vs Persistence', '0%',
  '1 − MAE ours ÷ MAE persistence. 0% = no better than assuming no change; 50% = half the error. Negative = worse.',
  'VAR p = [MAE Persistence]\nRETURN IF ( NOT ISBLANK ( p ) && p > 0, 1 - DIVIDE ( [MAE Ours], p ) )');
m('Forecast skill', 'fact_forecast_skill', 'MAE Perfect Rain', '#,0.00', 'Our model with the rain that fell: upper bound, not achievable.', 'CALCULATE ( [Forecast MAE], dim_source[source_id] = "fc_perfect_rain" )');
m('Forecast skill', 'fact_forecast_skill', 'External MAPE', '0%',
  'Mean absolute % error of external forecasts (NWRFC inflow, NWS river flow) verified by this project, weighted by n. One month only.',
  'DIVIDE (\n    SUMX ( FILTER ( fact_forecast_skill, NOT ISBLANK ( fact_forecast_skill[mape] ) ), fact_forecast_skill[n] * fact_forecast_skill[mape] ),\n    SUMX ( FILTER ( fact_forecast_skill, NOT ISBLANK ( fact_forecast_skill[mape] ) ), fact_forecast_skill[n] )\n)');

// ---- Alerts --------------------------------------------------------------------------------------------------------
m('Alerts', 'fact_alert_events', 'Alerts Issued', '#,0', 'Pool-forecast alerts the rule would have sent (hindcast, one year).', 'COUNTROWS ( fact_alert_events )');
m('Alerts', 'fact_alert_events', '% Alerts Confirmed', '0%', 'The pool really crossed the target within the alert window + 12 h.', 'DIVIDE ( CALCULATE ( COUNTROWS ( fact_alert_events ), fact_alert_events[confirmed] = 1 ), [Alerts Issued] )');
m('Alerts', 'fact_alert_events', 'False Alarm Rate', '0%', 'Alerts with no crossing.', '1 - [% Alerts Confirmed]');
m('Alerts', 'fact_pool_crossings', 'Target Crossings', '#,0', 'Times the recorded pool moved across its governing target and stayed there at least 12 h.', 'COUNTROWS ( fact_pool_crossings )');
m('Alerts', 'fact_pool_crossings', '% Crossings Warned', '0%', 'Crossings with an alert at least 6 h before.', 'DIVIDE ( CALCULATE ( COUNTROWS ( fact_pool_crossings ), fact_pool_crossings[warned] = 1 ), [Target Crossings] )');
m('Alerts', 'fact_pool_crossings', 'Median Alert Lead (h)', '0',
  'Median hours between the first alert and the crossing, warned crossings only.\nToday there is no automatic alert: the baseline is noticing it on the day.',
  'MEDIANX ( FILTER ( fact_pool_crossings, fact_pool_crossings[warned] = 1 ), fact_pool_crossings[lead_h] )');

// ---- Features (what the dashboard does for daily operations) -------------------------------------------------------
m('Features', 'dim_feature', 'Features', '#,0', 'Dashboard features in the catalogue (one row each in dim_feature).', 'COUNTROWS ( dim_feature )');
m('Features', 'dim_feature', 'Features With Outcome Evidence', '#,0',
  'Features with at least one backtest, hindcast, validation or live metric (the others have counts only, and say so).',
  'CALCULATE ( COUNTROWS ( dim_feature ), dim_feature[has_outcome_metric] = 1 )');
m('Features', 'fact_feature_metrics', 'Feature Value', '#,0.0##',
  'The metric value for the feature in context (shares are fractions: 0.93 = 93 %). Use with one metric per row.',
  'SUM ( fact_feature_metrics[value] )');
m('Features', 'fact_feature_metrics', 'Feature Baseline', '#,0.0##',
  'What it is compared with: USACE recorded, persistence (assume no change), or "no automatic alert". Blank = no baseline.',
  'SUM ( fact_feature_metrics[baseline] )');
m('Features', 'fact_feature_metrics', 'Improvement vs Baseline', '+#,0.0##;-#,0.0##;0',
  'Positive = better than the baseline, whichever direction "better" is for the metric (fact_feature_metrics[better]).\nNegative values are shown, not hidden: e.g. flood days.',
  'VAR b = SELECTEDVALUE ( fact_feature_metrics[better] )\nVAR v = [Feature Value]\nVAR base = [Feature Baseline]\nRETURN\n    IF (\n        ISBLANK ( base ) || ISBLANK ( v ),\n        BLANK (),\n        SWITCH ( b, "higher", v - base, "lower", base - v, BLANK () )\n    )');
m('Features', 'fact_alert_noise', 'Alerts per Month (Today\'s Settings)', '#,0.0',
  'How many phone alerts a month the current settings would have sent in the backtest year, for the dams / types in context.\nThe point: few enough that every one gets read.',
  'CALCULATE ( SUM ( fact_alert_noise[per_month] ), fact_alert_noise[current_setting] = 1 )');

module.exports = M;
