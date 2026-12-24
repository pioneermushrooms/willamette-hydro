# Public data files (v0 contracts)

The site's JSON files are public at `https://pioneermushrooms.github.io/willamette-hydro/<path>`. The files below are
**v0 contracts**: each has a JSON Schema in `api/v0/schemas/`, and `check.js` validates the committed files against
it. The machine-readable list is [`api/v0/index.json`](../api/v0/index.json).

**Stability.** In v0, the required keys and their types are stable. New keys may appear at any time, so ignore keys you
don't know. A breaking change (a key removed or retyped) gets a new version, `api/v1`.

**Not official.** Everything here is provisional data from USACE, USGS, NWS, NRCS and Open-Meteo, compiled
automatically. It is not an agency product and is not affiliated with any agency. The schedule is a simulation, not
USACE operations. Weather data by Open-Meteo.com (CC BY 4.0).

**Conventions.** Times are ISO 8601 UTC strings or epoch milliseconds, as each schema says. Flows are cfs, stages and
pools are ft, rain is in, volumes are kaf or ac-ft. A missing value is `null`. Dams use their 3-letter USACE codes,
and gauges use their USGS site numbers.

| id | What | Willamette | Rogue | Refresh | Schema |
|---|---|---|---|---|---|
| glance | Live snapshot: dams, gauges, rain next 24 / 72 h, alerts, today's release changes, NWS alerts, wet or dry year | `data/glance.json` | `data/rogue/glance.json` | ~15 min when something changed | `glance.schema.json` |
| controlpoints | NWS river forecasts (stage, flow) and flood thresholds | `data/forecast/controlpoints.json` | `data/rogue/forecast/controlpoints.json` | ~15 min when an issuance changes | `controlpoints.schema.json` |
| wetdry | Wet or dry year vs the WY1991–2020 normal | `data/wetdry/latest.json` | `data/rogue/wetdry/latest.json` | daily | `wetdry.schema.json` |
| models | Basin rain forecast, six models | `data/weather/models.json` | `data/rogue/weather/models.json` | every 6 h | `models.schema.json` |
| schedule | Suggested release schedule (simulation) | `data/schedule/latest.json` | — | daily, checked at noon | `schedule.schema.json` |
| routing | Travel times per river reach | `data/routing/params.json` | — | on refit | `routing.schema.json` |

## glance

One object:
- `generated`, `newest` (ISO): the run time and the newest reading in the file.
- `dams[]`: `{ code, name, pool, ftHr, target, vsTarget, inflow, inflowSrc ('usace' | 'est' | null), inflowT, outflow, outflowT, net, netTypical, t, muted }`.
- `gauges[]`: `{ id (USGS site), name, cfs, stageFt, level ('none' | 'action' | 'minor' | 'moderate' | 'major' | 'p99' | null), t }`.
- `rain`: `{ <area>: { next24, next72 } }`, plus `rainAt`, the hour the rain is from.
- `alerts { active, latest[] }`, `schedule[]` (today's release changes), `nws[]` (wind products and warnings), `wetdry` (basin verdict).
- `provenance { version: 'v0', schema, generator, sources[] }` and `disclaimer`.
- The Rogue file adds `basin: 'rogue'`. Its dam target is today's rule curve, and its alerts and schedule are empty.

## controlpoints

`{ src, fetched, ids: { <short id>: <USGS site> }, points: { <USGS site>: { id, name, lid, issued (ms), units,
thresholds { action | minor | moderate | major: { stage, flow } } | null, t[] (ms), stage[], flow[], error? } } }`.
A point that failed this run keeps its last good forecast and carries `error`.

## wetdry

`{ generated, wy, today, normals, thresholds { dry, below, wet }, basin, subs[] }`. Each area is `{ code, name, pct,
verdict ('dry' | 'below normal' | 'normal' | 'wet' | null), precip, runoff, swe, wsf }`, and any part may be null. The
verdict averages the parts that are available. Snow counts only once its median is ≥ 2 in.

## models

`{ src, generated, t0 (ms), hours (384 = 16 days), modelEnds { <model>: last hour }, runs, latestRun (ms), basins:
{ <area>: { precip[] (in/h), t24, t72, t168, t240, t336, models { <model>: { t24 … t336, hours, endHour } }, agree24,
agree72, freezingFt[], blocks { start (ms), models { <model>: [64 × 6-h totals] } } } } }`.
Each model runs to its own horizon. After `endHour`, its hours are `null`, never 0. Roughly: HRRR 2 days, ICON 7, GEM
10, NBM 11, ECMWF 14, GFS 16. Beyond ~10 days, `precip` is the mean of the long-range models only. A total (t240,
t336) counts only the models that cover its whole window. The same holds for `data/weather/ensemble.json`
(`ensembles[m].endHour`; GEFS 0.25° ends at 10 days, ECMWF-ens at ~14, GEM at ~16).

## schedule

Contract: `{ date, issuedAt, schedule: { t0, t1, hours, projects[]: { code, name, pool, target, changes[]: { from, q0, q1 } } } }`.
The engine writes many more fields. They may change and are not part of v0.

## routing

`{ generated, reaches: { '<from site>><to site>': { lag, n, k, g, travelH, … } } }`.

## Other files

Other files under `data/` are public but have no contract yet and may change without notice. They include the
forecast archives, the forecast-vs-reality log (`data/fcst-log/`), the geo layers (`data/geo/`, `data/rogue/geo/`),
reference ratings and levels (`data/ref/`), scorecards and the schedule backtest.
