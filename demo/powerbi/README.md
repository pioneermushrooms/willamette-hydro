# Willamette Hydro: Power BI demo

A proof-of-concept dataset that shows, with honest numbers, how the Willamette Hydro schedule, forecasts and
alerts compare with the current workflow. **Prototype, not validated.** Every number comes from this project's own
backtests and hindcasts, not from USACE. Comparisons with USACE are **findings to check with operators, not a
judgement of USACE**: their record reflects constraints and information the model does not have.

No Power BI handy? Open `../index.html` in a browser. It is a one-page summary with the same numbers.

## What is in the folder

| File | What it is |
|---|---|
| `dim_date.csv` | Calendar 2014-10-01 to 2026-12-31: year, month, water year, operating season, wet/dry season, storage-year designation |
| `dim_location.csv` | 13 dams, 8 NWS flood control points, 2 mainstem minimum-flow gauges (Salem, Albany) |
| `dim_source.csv` | Who produced each number, with an **honesty label**: Recorded · Prototype (simulated) · Hindsight (upper bound, not achievable) · Baseline · External |
| `dim_metric.csv` | Every scorecard metric: unit, which direction is better, the evidence file, the period, the caveat |
| `fact_scorecard.csv` | 12-year aggregates per dam / point / gauge × metric × source (the same numbers as `docs/reports/schedule-vs-usace.html`) |
| `fact_pool_target_daily.csv` | Daily pool vs governing target, per dam, USACE vs schedule, WY2015–2026 (~111k rows) |
| `fact_schedule_daily.csv` | Daily release vs BiOp minimum flow, per dam, USACE vs schedule, WY2015–2026 (~111k rows) |
| `fact_flood_days_yearly.csv` | Days above NWS action / minor-flood flow per control point and year: USACE, schedule (operable), schedule (unconstrained), perfect forecast |
| `fact_forecast_skill.csv` | Forecast error by lead time: our pool forecast vs persistence, trend and perfect rain; external NWRFC / NWS / weather-model verification |
| `fact_alert_events.csv` | Each pool-forecast alert the rule would have sent in one year: confirmed or not, lead time |
| `fact_pool_crossings.csv` | Each time a recorded pool crossed its target: warned or not, lead time |
| `measures.dax` | 37 commented DAX measures (generated from `measures.js`) |
| `tmdl/` | The same model as a text-based Power BI semantic model (TMDL). **Untested**: see the end of this page |
| `summary.json` | The headline numbers the HTML one-pager shows |

All CSVs are UTF-8 with a header row. Dates are `yyyy-mm-dd`. Times (`issued_pt`, `crossed_pt`) are Pacific
standard time. Flags (`min_met`, `confirmed`, `warned`, …) are 1 / 0. Shares are fractions (0.925 = 92.5 %).

## The evidence, and how far to trust it

| Evidence | What it measures | Period | Kind | Main caveats |
|---|---|---|---|---|
| Schedule scorecard, operable mode (`data/schedule/scorecard-operable.json`) → `fact_scorecard`, `engine_operable` | Our schedule replayed each day with only that morning's forecasts, release changes limited to what operators can carry out; outcomes vs the record | WY2015–2026 and 2019–2026 | **Prototype, simulated, forecasts as issued** | Simulated pools drift from USACE's. Today's rules (2024 BiOp, current targets) applied to every year. No hydropower, maintenance or dam-safety constraints. No river forecast, so floods are worse |
| Schedule scorecard, as issued (`scorecard-asissued.json`) → `engine_asissued`, `hindsight` | Same without the operability limits, plus a perfect-forecast run | WY2015–2026 | Prototype; **hindsight = upper bound, not achievable** | Unconstrained schedules change gates at night and exceed the largest recorded releases (see operability) |
| Operability (`operability.json`) | Reversals, night changes, short holds, ramp breaches, over-capacity hours | 2023–2026 | Prototype vs record | USACE graded on hourly gauged flow below each dam. Turbine units and gate increments are not modelled |
| Daily replay (`scripts/demo-daily.js`) → `fact_pool_target_daily`, `fact_schedule_daily`, operable flood days per year | The operable replay kept day by day | WY2015–2026 | Prototype, simulated | Reproduces the scorecard (flood days 177 / 289 exactly; minimum-flow shares within 0.3 points). "Within band" uses a 2 ft tolerance (adjustable measure) |
| Schedule backtest, 1 year (`backtest.json`) | Older evaluation: persistence inflow, daily re-plan, unconstrained | Nov 2025 – Nov 2026 | Prototype | Superseded by the 12-year scorecard. Not exported |
| Live grading (`scores.json`) → `fact_scorecard`, `engine_live` | Issued schedule vs what happened, graded each day | Last 30 days | **Live**, short record | Only a few weeks; agreement with USACE is reported, not graded |
| Pool-forecast hindcast (`data/poolfc/skill.json`) → `fact_forecast_skill` | Pool elevation error at 6 / 24 / 72 / 120 h vs persistence, trend and perfect rain; inflow 72 h vs persistence | Nov 2025 – Nov 2026, every 6 h | Prototype hindcast, rain as forecast at the time | Rain parameters calibrated in-sample on the wet season. The "as drawn" line picks model or trend per season, so it can beat the perfect-rain model at some leads |
| External forecast verification (`data/fcst-log/verify.json`) | NWRFC inflow, NWS river flow, weather-model rain: bias and % error by lead | Last 30 days | External forecasts, verified by this project | One month only. The NWRFC / NWS archive started in Nov–Dec 2026 |
| Alert hindcast (replay of `scripts/alerts-forecast-backtest.js`) → `fact_alert_events`, `fact_pool_crossings` | Phone alert when the pool forecast crosses the target within 36 h | Nov 2025 – Nov 2026 | Prototype hindcast | Reproduces `data/alerts/forecast-backtest.json` (97 alerts, 131 crossings, 58 warned). 29 % false alarms; most crossings at Foster were missed |
| Wet / dry indices (`data/wetdry`, `data/schedule/wateryear.json`) → `dim_date[storage_year_designation]` | Mid-May storage designation of each year (abundant … deficit) | 1975–2026 | Record | For slicing only |
| Rain-driven trend forecast (branch `claude/data-trend-fcst`) | — | — | **Upcoming** | Its backtest has not landed, so it is not in this dataset |

**Where USACE does better** (shown on purpose, see page 2):
- Flood days at the control points: 289 (schedule) vs 177 (USACE) action-flow days over 12 years. The schedule had no river forecast; USACE does. With a perfect forecast the same logic had 96, which is what a forecast archive could unlock.
- Pools more than 1 ft over full at Dorena, Foster, Lookout Point, Cottage Grove and others.
- Lower summer pools at Green Peter, Detroit, Dorena, Fern Ridge and Cottage Grove.
- The re-regulating dams (Dexter, Big Cliff) and Cottage Grove, Dorena and Fern Ridge stay near target less often in the daily replay.
- No hydropower peaking is modelled: steadier releases partly mean giving up power value.

## Step by step

### 1. Load the CSVs
1. Power BI Desktop → **Get data → Text/CSV**. Load all 11 CSV files (or **Get data → Folder**, choose this folder, then **Combine & Transform** off and load each file separately).
2. In Power Query, check the types: `date` columns = **Date**, numeric columns = **Decimal number**, `*_id` and text = **Text**. If dates come in as text, set the column type to Date with **Using locale → English (United States)**.
3. **Close & Apply.**
4. Select `dim_date` → **Table tools → Mark as date table** → column `date`.
5. Select `dim_date[month_name]` → **Column tools → Sort by column** → `month`.

### 2. Relationships (Model view)
All single direction, many-to-one, from the fact (many) to the dimension (one):

| From (many) | To (one) |
|---|---|
| `fact_pool_target_daily[date]`, `fact_schedule_daily[date]`, `fact_alert_events[date]`, `fact_pool_crossings[date]` | `dim_date[date]` |
| `location_id` of every fact table | `dim_location[location_id]` |
| `source_id` of every fact table that has one (all but `fact_pool_crossings`) | `dim_source[source_id]` |
| `fact_scorecard[metric_id]` | `dim_metric[metric_id]` |

Power BI usually detects most of these by name. Delete any it creates between two fact tables.
`fact_flood_days_yearly` and `fact_scorecard` have no date column (yearly / 12-year windows): filter them by their own
`year` or `window` column.

### 3. Measures
Open `measures.dax`. Each measure has a header saying which table to put it on. For each one: select that table →
**New measure** → paste the line `Name =` and the expression below it. Formats are in the header
(for example `0.0%`). Start with these:

- `% Within Band (USACE)`, `% Within Band (Schedule)`, `Within Band Difference (pts)`
- `% Min Flow Met (USACE)`, `% Min Flow Met (Schedule)`
- `Flood Action Days (USACE)`, `Flood Action Days (Schedule)`, `Flood Action Days (Hindsight)`
- `MAE Ours`, `MAE Persistence`, `Skill vs Persistence`
- `% Crossings Warned`, `Median Alert Lead (h)`, `False Alarm Rate`
- `Scorecard USACE`, `Scorecard Schedule`, `Who Scored Better`

### 4. Suggested report (4 pages)

Use gray for USACE and blue for the schedule throughout, and put `dim_source[honesty_label]` in tooltips so
every simulated number says so.

**Page 1 · Overview KPIs**
- Title text box: "Prototype, not validated: simulated backtest, WY2015–2026".
- Five cards: `% Min Flow Met (Schedule)` with `% Min Flow Met (USACE)` as the reference label; Albany mainstem minimum (`Scorecard Schedule` filtered to metric `mainstem_min_met`, location `ALBANY_MAIN`); `Skill vs Persistence` (filter `forecast_of` = Pool elevation, `lead_h` = 24, conditions = all); `% Crossings Warned`; and **`Flood Action Days (Schedule)` vs `(USACE)` in a red-bordered card**: the con sits next to the pros.
- Slicer: `dim_location[subbasin]`.

**Page 2 · Schedule vs USACE**
- Matrix: rows `dim_location[name]` (filter `location_type` = dam), columns none, values `Scorecard USACE`, `Scorecard Schedule`, `Scorecard Hindsight`, `Who Scored Better`; a slicer on `dim_metric[metric_name]`; filter `fact_scorecard[window]` = WY2015-2026.
- Clustered bar: `dim_location[name]` × `% Within Band (USACE)` and `% Within Band (Schedule)`. Add a what-if note that `Band Tolerance (ft)` can be changed.
- Line chart: `dim_date[year_month]` × `% Min Flow Met (USACE)` / `(Schedule)`, slicer on dam.
- **"Where USACE did better"** clustered bar: `fact_flood_days_yearly[location_id]` (or `dim_location[name]`) × the three flood measures, plus a table of `over_full_days`.

**Page 3 · Forecast skill**
- Line chart: `fact_forecast_skill[lead_h]` × `MAE Ours`, `MAE Persistence`, `MAE Perfect Rain`; filter `forecast_of` = "Pool elevation (ft)"; slicer `conditions` (all / wet / dry / storm).
- Matrix: dam × lead with `Skill vs Persistence` and conditional formatting.
- Table of external forecasts: `source_id` in (nwrfc, nwps), `lead_h`, `External MAPE`, labelled "last 30 days only".

**Page 4 · Alerts**
- Cards: `Target Crossings`, `% Crossings Warned`, `Median Alert Lead (h)`, `Alerts Issued`, `False Alarm Rate`.
- Bar: `dim_location[name]` × `% Crossings Warned` (Foster stands out as poorly warned).
- Histogram-style column: `fact_pool_crossings[lead_h]` (binned) × count.
- Table: `fact_alert_events` (date, dam, direction, confirmed, lead_h).
- Text: "There is no automatic alert today; the baseline is noticing on the day."

## Refreshing the data
The CSVs are generated, never edited by hand:

```
scripts/data-checkout.sh                  # once: the project's data branch at data/
node scripts/demo-export.js --replay      # re-runs the 12-year daily replay (~8 min on 4 cores), then everything
node scripts/demo-export.js               # rebuild from the replay cache (.cache/demo) in a few seconds
```
In Power BI: **Refresh** (the file paths stay the same).

## Text-based model (PBIP / TMDL): status
`tmdl/WillametteDemo.SemanticModel/` holds the whole model as TMDL: 11 tables with typed columns, Power Query
partitions that read the CSVs from a folder parameter (`CsvFolder`, in `expressions.tmdl`), the 18
relationships and the 37 measures. It is generated from the same definitions as `measures.dax`, so it cannot drift
from it.

**It is not verified.** Power BI Desktop runs on Windows only and could not be run where this was built, so the
files have never been opened. A Power BI Project (`.pbip`) also needs a report folder in Microsoft's PBIR format,
which is not generated: hand-writing it without Desktop to test against is not reliable. To try the model:
- Tabular Editor 2 or 3 → **File → Open → From folder** → `tmdl/WillametteDemo.SemanticModel/definition`, set
  `CsvFolder` to this folder's path (ending in `\`), then deploy or save. Or
- In Desktop with the TMDL view enabled (Options → Preview features), save an empty report as a `.pbip`, close it,
  replace its `*.SemanticModel/definition` folder with this one, and reopen.

If either fails, use the manual steps above: they are the supported path for the demo.
