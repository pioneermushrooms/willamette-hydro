# Willamette Hydro — notes for Claude sessions

A static GitHub Pages dashboard (https://pioneermushrooms.github.io/willamette-hydro/) for the USACE Willamette
Valley reservoirs and the USGS gauges below them. No build step and no framework: plain HTML/CSS and ES5 scripts.

**Start every session by reading docs/BACKLOG.md** — it is the shared memory of ideas and open items between sessions.

## Before every commit
0. Generated data lives on the branch `data` (docs/data-branch.md): run `scripts/data-checkout.sh` once per session, so `data/` exists for the tests and scripts.
1. `node scripts/stamp-version.js` — rewrites the `?v=` cache-busting stamps in index.html (hash of js/ and css/). Run it after **any** change to js/ or css/.
2. `node check.js` — offline test suite (~820 checks, must end `N passed, 0 failed`; it also fails on stale stamps). `node check.js --live` hits the real APIs.
3. Add or update checks in check.js for what you change. Many tests assert counts (13 projects, tabs, map nodes…) — update them deliberately.

CI (.github/workflows/check.yml) runs check.js on every push and pull request.

## Code conventions
- Every module in js/ is an ES5 IIFE attached to `window.HYDRO` (aliased `H`) that also exports via `module.exports`, so check.js and scripts/ can `require` it in Node. Keep it ES5: `var`, `function`, no arrow functions, `let`/`const`, template strings or modules.
- Times are epoch ms; display in America/Los_Angeles.
- Hover texts and on-page descriptions: short and plain — one or two brief lines, no sources, caveats or method notes (those go in the docs page). Every value needs a clear label saying what it is.
- The UI is dense and at-a-glance. The owner dislikes duplicated or tiny decorative widgets: add information only where it is not already on screen, and make big changes stand out.

## Architecture
| Area | Files |
|---|---|
| Projects, series names, map, status vs rule / governing target, pool rate | js/data.js |
| Board, trend card, basin balance, rain impact scale | js/app.js, css/style.css, index.html |
| Published targets (injunction / IRRM location levels) | js/cwms-levels.js, js/layers.js |
| Elevation–storage tables (CWMS ratings) | js/ratings.js |
| Drawdown / fill calculator | js/views/calc.js, js/drawdown.js |
| Suggested release schedule | js/schedule-engine.js, js/schedule-core.js, js/schedule-inputs.js, js/views/schedule.js, scripts/schedule.js |
| Schedule backtest | scripts/schedule-backtest.js → data/schedule/backtest.json |
| Schedule accuracy (bands, noon check, daily grades) | js/schedule-score.js, scripts/schedule-score.js → data/schedule/scores.json |
| Pool-elevation forecast (trend recorder) | js/poolfc.js, scripts/poolfc-skill.js → data/poolfc/skill.json |
| Minimum flows (BiOp) | js/minflows.js |
| Ramping limits below the dams (WFOP / SEIS / BiOp) | js/ramps.js |
| Weather / basin rain outlook | js/weather.js (Open-Meteo) |
| Forecasts | js/inflowfc.js, scripts/fetch-inflow-fcst.js (NWRFC), js/nwps.js |
| Alerts | js/notify.js, js/hazards.js, js/events.js |
| MCP server (stdio) and its shared tools | mcp/tools.js (shared), mcp/lib/, mcp/server.js |
| Front-page chat backend (Cloudflare Worker, OpenAI tool calling over the MCP tools) | worker/src/, worker/README.md, SECURITY.md |

### The 13 projects
Middle Fork: HCR → LOP → DEX (re-regulating). FAL. Coast Fork / Row: COT, DOR. McKenzie: CGR, BLU. Long Tom: FRN.
Santiam: DET → BCL (re-regulating); GPR → FOS. Schedule pass-through: `FEEDS = { DEX: 'LOP', BCL: 'DET', FOS: 'GPR' }`.

## Data sources and verified quirks
- CWMS Data API (`cwms-data.usace.army.mil`, office NWDP), USGS Water Data API (`api.waterdata.usgs.gov`), NWRFC, NWPS, Open-Meteo, BPA.
- DET 15-min computed inflow is empty: use `DET.Flow-In.Ave.1Hour.6Hours.CBT-COMPUTED-REV`.
- BCL storage series is empty (BCL is `noStorage`, power pool 1182–1206 ft).
- USGS lake gages carry pools when USACE lags: Detroit 14180500, Foster 14186600.
- NWPS action flows: Mehama 16,500 cfs, Jefferson 42,000 cfs.
- USACE runs far from the published rule curves. The governing target is the lower of rule curve and injunction/IRRM target.

## Reaching blocked APIs from a cloud session
The sandbox proxy may block cwms-data.usace.army.mil and api.waterdata.usgs.gov. Workaround: a throwaway
`.github/workflows/probe.yml` on the dev branch, triggered on push of that file, runs a Node script against the real
APIs; read the output with `gh api repos/pioneermushrooms/willamette-hydro/actions/jobs/<id>/logs`. Delete the probe files afterwards.

For UI checks, serve the repo (`python3 -m http.server 8765`) and drive it with Playwright, routing the APIs to mocks
(CWMS timeseries/ratings/levels, USGS JSON/CSV, Open-Meteo). Screenshot and inspect before claiming a UI change works.

## Automated workflows (they commit to the branch `data`, via scripts/commit-data.sh)
- schedule.yml — issues the day's schedule at 00:00 Pacific and checks it at 12:00.
- schedule-backtest.yml — monthly backtest; also re-scores NWRFC inflow forecasts for the pool forecast (data/poolfc/skill.json).
- update-bpa.yml — BPA data every ~30 min.
- check.yml — tests on push / PR.
- pages.yml — publishes the site: main's code + the branch `data` at data/ (Pages source: GitHub Actions).
- data-squash.yml — weekly, squashes the data branch's history.

Main holds code only; `data/` is ignored there. Generated files never conflict in code merges.

## Branches, merging and sessions
- One branch + pull request per feature where practical. Merge to `main` only when the owner says so.
- Session roles when work is split: **coordinator** (backlog, merges, directs the others), **ui** (board, cards,
  calculator, CSS), **schedule** (engine, backtest, minimum flows), **data** (feeds, ratings, alerts, workflows).
  Stay inside your area; put cross-area needs in the backlog.
- No model names in commits or code. No secrets. No PRs unless asked. Never skip or delete tests to get green.
