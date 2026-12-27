# Willamette Hydro in Power BI: step-by-step guide

This guide builds a Power BI report that shows what the Willamette Hydro dashboard does for daily reservoir
operations, and the evidence for each part. It is written for someone who has never used Power BI. Allow about
45 minutes the first time. Nothing has to be downloaded except Power BI Desktop: the data is read straight from the
web and refreshes itself.

**Read this first.**
- The dashboard is a prototype. It has not been validated, and it is not official USACE data.
- Every number comes from the project's own backtests, hindcasts and live logs. Each one is labelled as such in the report.
- Comparisons with USACE are **findings to check with operators, not a judgement of USACE**. Their record reflects constraints and information the model does not have.
- Where USACE does better (floods above all), the report says so in the same size type.

No Power BI to hand? The same numbers are on one page at
https://pioneermushrooms.github.io/willamette-hydro/demo/

---

## 0. What you will get

Five report pages:

| Page | Shows |
|---|---|
| 1 · Overview | Five headline cards, including the flood result where USACE does better, and the list of features with the question each one answers |
| 2 · Features and evidence | Every feature with its metric, its value against the baseline, and what kind of evidence it is |
| 3 · Schedule vs USACE | The suggested schedule over 12 years: minimum flows, pool vs target, refill, drawdown, flood days |
| 4 · Forecasts | Pool, inflow, rain and river forecast errors by lead time, against "assume no change" |
| 5 · Alerts | How many phone alerts a month, how early they warn, and how many are false alarms |

## 1. Install Power BI Desktop (Windows)
1. Open the Microsoft Store, search for **Power BI Desktop**, and click **Get** (or **Install**). It is free.
   (No Store? Download it from https://www.microsoft.com/power-bi/desktop and choose "Download".)
2. Start Power BI Desktop. If it asks you to sign in, you can close that box. Signing in is only needed in step 7.
3. On the start screen, click **Blank report**.

Power BI Desktop runs on Windows only. On a Mac, use the one-page summary linked above, or a Windows PC or VM.

## 2. Load the data: one paste (Power Query)
1. Open the loader file in a browser:
   https://raw.githubusercontent.com/pioneermushrooms/willamette-hydro/main/demo/powerbi/power-query.m
   (until the branch is merged: replace `main` with `claude/demo-poc`). Press **Ctrl+A**, then **Ctrl+C**.
2. In Power BI Desktop: **Home → Transform data**. The Power Query Editor window opens.
3. Click once in the empty **Queries** pane on the left of that window, then press **Ctrl+V**.
4. You should now see 15 queries on the left: `BaseUrl`, then `dim_date` … `fact_alert_noise`.
   Each `//` line in the file names the query below it.
5. If Power BI asks how to connect to `pioneermushrooms.github.io`: choose **Anonymous**, then **Connect**.
   If it asks about privacy levels: choose **Public** and click **Save**.
6. Click **Home → Close & Apply**. Loading takes about a minute: two tables have about 110,000 rows each.
7. Check: the **Data** pane on the right lists the 14 tables.

> **If step 4 gives one query called `Query1` with an error instead of 15 queries:** this paste-all trick works in current
> Power BI Desktop, but it could not be tried where this guide was written. Delete `Query1` and load block by block:
> - For each block of the file (it starts with a `// name` line): **Home → New Source → Blank Query**.
> - **Home → Advanced Editor**, select all, paste the block (without its `//` line), click **Done**.
> - In **Query Settings → Name** (right pane), type the name from the `//` line.
> - Do the `BaseUrl` block first.
>
> Another route is **Home → Get data → Web** with each URL from the table below. It guesses the column types, so check
> that `date` columns show a calendar icon.

| Table | URL |
|---|---|
| dim_date | https://pioneermushrooms.github.io/willamette-hydro/data/demo/dim_date.csv |
| dim_location | https://pioneermushrooms.github.io/willamette-hydro/data/demo/dim_location.csv |
| dim_source | https://pioneermushrooms.github.io/willamette-hydro/data/demo/dim_source.csv |
| dim_metric | https://pioneermushrooms.github.io/willamette-hydro/data/demo/dim_metric.csv |
| dim_feature | https://pioneermushrooms.github.io/willamette-hydro/data/demo/dim_feature.csv |
| fact_feature_metrics | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_feature_metrics.csv |
| fact_scorecard | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_scorecard.csv |
| fact_pool_target_daily | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_pool_target_daily.csv |
| fact_schedule_daily | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_schedule_daily.csv |
| fact_flood_days_yearly | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_flood_days_yearly.csv |
| fact_forecast_skill | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_forecast_skill.csv |
| fact_alert_events | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_alert_events.csv |
| fact_pool_crossings | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_pool_crossings.csv |
| fact_alert_noise | https://pioneermushrooms.github.io/willamette-hydro/data/demo/fact_alert_noise.csv |

Column meanings: `dictionary.csv` in the same folder as this guide.

### Experimental shortcut: tables, relationships and measures in one step (TMDL view)
`model-tmdl-view.tmdl` creates everything: steps 2, 3 and 4 at once. It is **experimental**. It was generated and
checked for structure, but not opened in Power BI Desktop. To try it, on a new blank report:
1. Copy https://raw.githubusercontent.com/pioneermushrooms/willamette-hydro/main/demo/powerbi/model-tmdl-view.tmdl (Ctrl+A, Ctrl+C).
2. Click the **TMDL view** icon on the far-left bar. If it is not there: **File → Options and settings → Options →
   Preview features → TMDL view**, then restart.
3. Paste into the editor and click **Apply**.
4. Go back to **Report view** and click **Home → Refresh**.

If **Apply** reports an error, close the file without saving, start a blank report, and use the steps in this guide instead.

## 3. Relationships

1. Click the **Model view** icon on the left bar (it looks like three connected boxes).
2. Power BI may already have drawn some lines between tables. Click each line and check that it matches the list
   below. Delete (select it, press **Delete**) any line that joins two `fact_` tables.
3. To add a missing relationship, drag the column in the fact table onto the same column in the dimension table.
   In the dialog check that **Cardinality** = Many to one (*:1) and **Cross filter direction** = Single, then click **OK**.

| Drag this column … | … onto |
|---|---|
| `date` in fact_pool_target_daily, fact_schedule_daily, fact_alert_events, fact_pool_crossings | `dim_date[date]` |
| `location_id` in fact_scorecard, fact_pool_target_daily, fact_schedule_daily, fact_flood_days_yearly, fact_forecast_skill, fact_alert_events, fact_pool_crossings, fact_alert_noise | `dim_location[location_id]` |
| `source_id` in fact_scorecard, fact_pool_target_daily, fact_schedule_daily, fact_flood_days_yearly, fact_forecast_skill, fact_alert_events | `dim_source[source_id]` |
| `metric_id` in fact_scorecard | `dim_metric[metric_id]` |
| `feature_id` in fact_feature_metrics | `dim_feature[feature_id]` |

That makes 20 lines in all.
4. Select the `dim_date` table → **Table tools → Mark as date table** → choose `date` → **OK**.
5. In the Data pane, select the column `dim_date[month_name]` → **Column tools → Sort by column → month**.

## 4. Measures
1. Open `measures.dax`:
   https://raw.githubusercontent.com/pioneermushrooms/willamette-hydro/main/demo/powerbi/measures.dax
2. Each measure starts with a comment line like
   `// % Within Band (Schedule)  [home table: fact_pool_target_daily]  [format: 0.0%]`.
   For each one:
   1. In the Data pane, click the home table named there.
   2. **Home → New measure**. A formula bar opens above the canvas.
   3. Copy the measure from its `Name =` line to the end of its expression (the lines up to the next blank line) and paste it.
   4. Press **Enter**.
   5. With the measure selected, set the format on the **Measure tools** ribbon: % for `0.0%`, or the number of decimals.
3. Add a measure before any measure that uses it, so keep the order of the file.
4. You only need the measures used on the pages you build. Step 7 names them.

## 5. Check the numbers (2 minutes)
Make a **Card** visual (step 7 shows how) for each of these and compare with the one-page summary:
- `% Min Flow Met (Schedule)`: about 92.9 %. `% Min Flow Met (USACE)`: about 84.8 %.
- `Flood Action Days (Schedule)`: 289. `Flood Action Days (USACE)`: 177.
- `Alerts per Month (Today's Settings)`: about 31.

The values move a little when the data is refreshed weekly.

## 6. Colours and labels (once)
- **View → Themes**: pick any light theme.
- Throughout, use **gray for USACE** and **blue for the schedule**. To set a series colour: select the visual →
  **Format** (paintbrush) → **Columns** (or **Bars**) → **Colors** → pick each series.
- Put `dim_source[honesty_label]` in each visual's **Tooltips** well, so that hovering shows "Prototype · simulated"
  or "Hindsight · upper bound, not achievable".

## 7. Build the pages
How to add a visual: click an empty spot on the canvas, click the visual's icon in the **Visualizations** pane, then
drag fields from the **Data** pane into its wells (Columns, Rows, Values, …). Rename a page by double-clicking its
tab at the bottom. Add a page with the **+** next to the tabs.

**Page 1 · Overview**
1. Text box (**Insert → Text box**): "Willamette Hydro: what it does for daily operations. Prototype, not validated:
   backtests, hindcasts and live logs."
2. Five **Card** visuals in a row:
   - `% Min Flow Met (Schedule)`. Title: "BiOp minimum flow met (schedule, simulated)".
   - `% Min Flow Met (USACE)`. Title: "… USACE recorded".
   - `MAE Ours`. In **Filters on this visual**, set `fact_forecast_skill[forecast_of]` = Pool elevation (ft),
     `lead_h` = 24, `conditions` = all. Title: "Pool forecast error 24 h (ft)". Next to it, a card with `MAE Persistence`
     and the same filters, titled "… assume no change".
   - `% Crossings Warned`. Title: "Target crossings warned ≥ 6 h ahead".
   - `Flood Action Days (Schedule)` next to `Flood Action Days (USACE)`. Title: "Flood action days, 12 yr: USACE did
     better". **Format → Effects → Visual border → On, red**, so the con stands out as much as the pros.
3. **Table** visual: `dim_feature[feature]`, `dim_feature[question]`, `dim_feature[replaces]`. Sort by
   `dim_feature[sort_order]`.

**Page 2 · Features and evidence**
1. **Slicer**: `dim_feature[feature]`.
2. **Table**: `dim_feature[feature]`, `fact_feature_metrics[metric]`, `Feature Value`, `Feature Baseline`,
   `fact_feature_metrics[baseline_label]`, `Improvement vs Baseline`, `fact_feature_metrics[kind]`,
   `fact_feature_metrics[period]`, `fact_feature_metrics[note]`.
   Conditional formatting: open the `Improvement vs Baseline` field menu in the Columns well → **Conditional formatting
   → Font color → Rules**: > 0 green, < 0 red.
3. **Card**: `Features With Outcome Evidence`, beside a card with `Features`. This shows honestly how many features have outcome evidence.

**Page 3 · Schedule vs USACE**
1. **Clustered bar chart**: Y-axis `dim_location[name]`; X-axis `% Min Flow Met (USACE)` and `% Min Flow Met (Schedule)`.
   Filter `dim_location[location_type]` = dam.
2. **Clustered bar chart**: Y-axis `dim_location[name]`; X-axis `% Within Band (USACE)` and `% Within Band (Schedule)`.
   It shows a mixed result: several dams are worse in the schedule.
3. **Matrix**: Rows `dim_metric[metric_name]`; Values `Scorecard USACE`, `Scorecard Schedule`, `Scorecard Hindsight`,
   `Who Scored Better`. Filters: `fact_scorecard[window]` = WY2015-2026. Add a **slicer** on `dim_location[name]`.
4. **Clustered column chart, "Where USACE did better"**: X-axis `dim_location[name]` (filter `location_type` =
   control point); Y-axis `Flood Action Days (USACE)`, `Flood Action Days (Schedule)`, `Flood Action Days (Hindsight)`.
   Subtitle: "No river forecast in the schedule; hindsight = perfect forecast, not achievable".
5. **Line chart**: X-axis `dim_date[year]`; Y-axis `% Min Flow Met (USACE)` and `% Min Flow Met (Schedule)`.

**Page 4 · Forecasts**
1. **Line chart**: X-axis `fact_forecast_skill[lead_h]`; Y-axis `MAE Ours`, `MAE Persistence`, `MAE Perfect Rain`.
   Filter `forecast_of` = Pool elevation (ft). Add a **slicer** on `fact_forecast_skill[conditions]` (all / wet / dry / storm).
2. **Matrix**: Rows `dim_location[name]`; Columns `fact_forecast_skill[lead_h]`; Values `Skill vs Persistence`, with
   the same filter. Conditional formatting background: green high, red low.
3. **Table**: `fact_forecast_skill[source_id]`, `forecast_of`, `lead_h`, `External MAPE`. Filter `source_id` = nwrfc,
   nwps. Title: "External forecasts, last 30 days only".

**Page 5 · Alerts**
1. **Cards**: `Alerts per Month (Today's Settings)`, `% Crossings Warned`, `Median Alert Lead (h)`, `False Alarm Rate`.
2. **Stacked bar**: Y-axis `dim_location[name]`; X-axis `Alerts per Month (Today's Settings)`; Legend
   `fact_alert_noise[alert_type]`.
3. **Clustered bar**: Y-axis `dim_location[name]`; X-axis `% Crossings Warned`. Foster stands out as poorly warned.
4. **Table**: `fact_alert_events[date]`, `dim_location[name]`, `direction`, `confirmed`, `lead_h`.
5. Text box: "Today there is no automatic alert for these; the baseline is noticing it on the day."

Save with **File → Save as**, for example as `Willamette demo.pbix`.

## 8. Keep it up to date
- The tables at the URLs above are rebuilt every Monday. The 12-year daily replay is redone on the 2nd of each month.
- In Desktop, click **Home → Refresh** to pull the latest numbers.

## 9. Optional: publish, with automatic refresh
1. **Home → Publish**. Sign in with a work account that has Power BI (a free account can publish to My workspace).
   Choose a workspace and click **Select**. When it finishes, click **Open '…pbix' in Power BI**.
2. In the Power BI web service (app.powerbi.com): open the workspace. Find the **semantic model** with the same name
   (the icon with stacked bars), click **⋯ → Settings**.
3. **Data source credentials → Edit credentials**: Authentication method **Anonymous**, Privacy level **Public**,
   then **Sign in**. No gateway is needed, because the data is on a public website.
4. **Refresh → Configure a refresh schedule → On**. Frequency: Weekly, Monday and Tuesday, a time after 09:00
   Pacific. Click **Apply**.
5. Share the report from its page with **Share**.

---

## Reference

### The tables
| Table | What it is |
|---|---|
| `dim_feature` | 19 dashboard features: the question each answers, what it replaces, a link to its tab |
| `fact_feature_metrics` | Evidence per feature: value, baseline, unit, better direction, kind (live / backtest / hindcast / held-out validation / record check / count / upcoming), period, file |
| `fact_alert_noise` | Alerts a month per dam, alert type and threshold, from the year replay; `current_setting` = today's settings |
| `dim_date` | Calendar 2014-10-01 to 2026-12-31, with water year, operating season and storage-year designation |
| `dim_location` | 13 dams, 8 NWS flood control points, Salem / Albany mainstem gauges |
| `dim_source` | Who produced a number, with its **honesty label** |
| `dim_metric` | Scorecard metrics: unit, better direction, evidence file, period, caveat |
| `fact_scorecard` | 12-year schedule aggregates (same numbers as `docs/reports/schedule-vs-usace.html`) |
| `fact_pool_target_daily` | Daily pool vs governing target per dam, USACE vs schedule, WY2015–2026 |
| `fact_schedule_daily` | Daily release vs BiOp minimum per dam, USACE vs schedule, WY2015–2026 |
| `fact_flood_days_yearly` | Days above NWS action / minor-flood flow per control point and year |
| `fact_forecast_skill` | Forecast error by lead: ours vs persistence, trend and perfect rain; external NWRFC / NWS / weather-model checks |
| `fact_alert_events` | Each pool-forecast alert in the hindcast year: confirmed or not, lead time |
| `fact_pool_crossings` | Each recorded target crossing: warned or not, lead time |

Shares are fractions (0.925 = 92.5 %). Flags are 1 / 0. Times are Pacific standard time.

### The evidence and how far to trust it
| Evidence | Period | Kind | Main caveats |
|---|---|---|---|
| Schedule scorecard, operable mode | WY2015–2026 | Prototype, simulated, forecasts as issued | Simulated pools drift from USACE's. Today's rules (2024 BiOp) applied to every year. No hydropower or maintenance constraints. No river forecast, so it is worse on floods |
| Hindsight run | WY2015–2026 | Upper bound, **not achievable** | Shows the ceiling better forecasts could reach |
| Daily replay (`scripts/demo-daily.js`) | WY2015–2026 | Prototype, simulated | Reproduces the scorecard exactly (flood days 177 / 289). "Within band" = 2 ft, adjustable (`Band Tolerance (ft)`) |
| Live schedule grading | last 30 days | Live | A few weeks only |
| Pool forecast hindcast | Nov 2025 – Nov 2026 | Hindcast | Rain parameters partly calibrated on the same season |
| Rain forecast check | Nov 2025 – Dec 2026 | Hindcast | Against ERA5 reanalysis, not rain gauges. Heavy-rain false alarms reported too |
| Routing validation | held-out year from Dec 2025 | Validation | Planned releases = observed releases in the test |
| External forecast verification | last 30 days | Live verification | One month. The archive only started in Nov–Dec 2026 |
| Alert replays | Dec 2025 – Dec 2026 | Backtest / hindcast | Rain and flood alerts cannot be replayed (no archive of past forecasts) |
| Schedule replayed with the simulated forecast (trend model) (`data/schedule/trend-replay.json`) | WY2015–2026 and 2023–2026 out of sample | Prototype, simulated | Compared with the same schedule with no inflow forecast and with the GEFS-driven one, in `fact_scorecard` (windows "Trend replay …"). Fewer flood days than no forecast (333 vs 351), but more than the GEFS-driven schedule (289) and USACE (177). Slightly more days over full than no forecast (76 vs 74). A fifth column, the blend (trend line for 12–24 h, then the GEFS model), has the fewest minor-flood days (39) but 293 action days (GEFS 289) and 98 days over full. No river forecast in any run |
| Data-quality checks | one year | Record check | Gauged inflow is itself an estimate (drainage-area scaling) |
| Counts (board, tools, API, PWA, Rogue, reliability) | current | Count | No outcome metric. Labelled as such |
| Rain-driven trend forecast | — | **Upcoming** | Its backtest has not landed, so it is not counted |

### Where USACE does better (kept on purpose)
- **Floods:** 289 days at or above action flow for the schedule vs 177 for USACE, over 12 years. With the trend model as its forecast, 333. The schedule had no river forecast; with a perfect one it had 96.
- **Over full pool:** pools more than 1 ft over full more often at Dorena, Foster, Lookout Point and Cottage Grove.
- **Summer pools:** lower at Green Peter, Detroit, Dorena, Fern Ridge and Cottage Grove.
- **Staying near target:** Dexter, Big Cliff, Cottage Grove, Dorena and Fern Ridge stay near target less often.
- **Hydropower:** not modelled. Steadier releases partly mean giving up power value.
- **Alert costs:** about 3 in 10 pool-forecast alerts are false alarms, and more than half of crossings get no warning.

### For maintainers
- Generated by `scripts/demo-export.js`, from the data branch (`scripts/data-checkout.sh`).
  `node scripts/demo-export.js --replay` re-runs the daily replay too.
- `.github/workflows/demo-export.yml` publishes to `data/demo/` on the branch `data`, and pages.yml serves it.
- The workflow must run once with **replay = true** (Actions → Power BI demo data → Run workflow) before the daily
  tables exist at the URLs.
- `scripts/demo-mockups.js` renders HTML mock-ups of the report (overview, 4 capabilities-tour pages, 4 evidence pages) and the first guide steps, using the same numbers, to `docs/previews/powerbi-*.png`. They are mock-ups, not Power BI output.
- The tour pages use live-site screenshots from `scripts/demo-tour.js`. It needs the real APIs, so it was run once from a temporary workflow; the images are on the branch `data-claude-demo-poc` under `demo-tour/`. Pass `--tour DIR` to point at them.
- `measures.js` is the single source of the measures: `measures.dax`, `model-tmdl-view.tmdl` and `tmdl/` are generated from it.
- `tmdl/WillametteDemo.SemanticModel/` is the same model as a semantic-model folder, for Tabular Editor
  (**File → Open → From folder**) or a Power BI Project (`.pbip`). It is experimental, like the TMDL-view script. No PBIR report pages are
  generated: they cannot be checked without Power BI Desktop.
