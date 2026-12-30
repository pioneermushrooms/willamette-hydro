# Palantir Foundry as an internal home for Willamette Hydro — evaluation

*Evaluation session, 2026-12-30. Research only: no site code was changed. Sources are public Palantir, Microsoft,
Esri and Army pages, read on this date. Nothing here was tried on a real Foundry enrollment. Claims that the public
docs do not confirm are marked **(unverified)**.*

## Verdict in one paragraph

**Conditional.** Foundry can host every part of this project: ingestion, scheduled jobs, the data products, alerts,
a dashboard, an LLM assistant, an MCP endpoint and Power BI access. It is a good fit for the data side: datasets
replace the data branch, the Ontology suits dams, gauges and forecasts, Automate covers alerts, and the Power BI
connector is native. It is a poor fit for running the site **as it is**. The hand-built ES5 front end calls ten public
APIs straight from the browser. On a Foundry-hosted app those calls are blocked by default, and Palantir says
website hosting "may appear to be disabled" on IL5 and FedRAMP enrollments, the class Army Vantage belongs to. So in
practice this is a **re-platforming project (roughly 30–55 person-weeks for near parity)**, not a lift-and-shift.
Pursue it only if (1) the agency already licenses Foundry, so this adds usage and not a new contract, (2) its admins
will approve egress to about ten public hosts, and (3) they either enable website hosting or accept a Workshop rebuild
of a subset of the board. If any of these fails, an internal static web host plus a scheduled runner delivers the
whole site with far less effort (2–6 person-weeks).

---

## 1. What the project actually needs

| Need | Today | Where in the repo |
|---|---|---|
| **Live pulls, browser side** | The page itself calls USACE CWMS (timeseries, ratings, levels), the USGS Water Data API, NOAA NWPS, NWS alerts and Open-Meteo, relying on their CORS headers. A circuit breaker and retries sit in `fetchJson`. | `js/data.js:39,341,376` (CWMS, USGS), `js/ratings.js:29`, `js/nwps.js:22`, `js/hazards.js:24`, `js/weather.js`, `js/schedule-inputs.js:21` |
| **Live pulls, server side** | Node and Python scripts fetch CWMS, USGS, NWRFC text pages (no CORS), BPA, NRCS SNOTEL, ODFW, NOAA GEFS on S3 and the NWM. | `scripts/` (~10,700 lines across the `.js` and `.py` files), e.g. `scripts/fetch-inflow-fcst.js`, `scripts/fetch-bpa.js`, `scripts/fcst-history-rain.py` |
| **Scheduled jobs** | 14 GitHub Actions workflows on cron: alerts every 15 min, BPA every ~15 min (two slots of `7,37` and `22,52`), weather every 6 h, schedule at 00:05 and 12:05 Pacific, daily (fish, wet/dry, forecast log), weekly (reference data, forecast history, data squash, Power BI demo) and monthly (backtest, routing refit). | `.github/workflows/*.yml` |
| **Data products** | The branch `data`: 371 files, ~40 MB of JSON, CSV and `.json.gz`. Six of them have v0 JSON Schema contracts. Workflows commit to it through `scripts/commit-data.sh`. | `docs/data-branch.md`, `docs/api.md`, `api/v0/` |
| **Front end** | A static ES5 single-page app: about 22,900 lines of JS in `js/`, with hand-drawn SVG charts, schematic and geographic maps, calculators, a schedule view, scorecards and a PWA service worker. There is no build step. | `index.html`, `js/`, `css/`, `sw.js`, `manifest.webmanifest` |
| **Alerts** | `scripts/alerts.js` evaluates the live data every 15 min and posts to ntfy.sh. The topic is a secret, and `NTFY_SERVER` can point it at a self-hosted server. There are also in-browser toasts and desktop notifications. | `scripts/alerts.js:3,42,557`, `.github/workflows/alerts.yml`, `js/notify.js`, `js/events.js` |
| **Chat assistant** | A Cloudflare Worker runs OpenAI or OpenRouter chat completions with tool calling over the read-only MCP tools. It adds Turnstile, HMAC session tokens and Durable Object rate limits. | `worker/src/llm.js`, `worker/src/tools.js`, `worker/README.md`, `SECURITY.md` |
| **MCP** | A stdio MCP server (`mcp/server.js`, 12+ tools shared through `mcp/tools.js`) and a remote MCP endpoint on the Worker at `/mcp`. Both read the data files over HTTPS. | `mcp/`, `worker/src/mcp.js`, `worker/src/index.js:30` |
| **Power BI demo** | CSV tables built weekly by `scripts/demo-export.js`, plus Power Query M, DAX measures and TMDL, read from the public Pages URLs. | `demo/powerbi/`, `.github/workflows/demo-export.yml` |
| **Tests** | `check.js` (~820 offline checks) and smoke tests in CI. | `check.js`, `.github/workflows/check.yml` |

The front end is the hardest part to move. **It assumes the browser can reach public federal and commercial APIs
directly.** The precomputed files (`glance.json`, schedule, weather and so on) cover only part of what the page
draws. Trend charts, ratings and history are fetched live.

## 2. Mapping each need to Foundry

| Need | Foundry capability | Fit | Notes and sources |
|---|---|---|---|
| Reach public APIs from inside | **Data Connection REST API sources**, imported into code as **external transforms** or **external functions**. Each needs a **network egress policy**, created by admins in Control Panel. | ✅ technically, ⚠️ subject to policy | Code calls to outside hosts must be bound to an egress policy. A REST source holds one domain, so we need ~10 sources. On restricted networks, egress goes through an agent proxy or needs Palantir Support. Functions cannot call external APIs by default. [External transforms](https://www.palantir.com/docs/foundry/data-connection/external-transforms), [Configure network egress](https://palantir.com/docs/foundry/administration/configure-egress/), [REST APIs](https://www.palantir.com/docs/foundry/available-connectors/rest-apis/), [API calls from functions](https://www.palantir.com/docs/foundry/functions/api-calls/), [TS fetch with sources](https://palantir.com/docs/foundry/functions/typescript-direct-source-egress) |
| Scheduled jobs | **Schedules** on builds, triggered by time, upstream updates or a mix, with retries. Incremental pipelines "can often be made performant down to minute-level" latency. **Streaming** is available but costliest and needs Palantir involvement. | ✅ hourly and daily jobs; ⚠️ 15-min cadence | I found no documented minimum schedule interval **(unverified)**. Each 15-min build spends compute-seconds. [Scheduling overview](https://palantir.com/docs/foundry/building-pipelines/scheduling-overview/), [Best practices](https://palantir.com/docs/foundry/building-pipelines/scheduling-best-practices/), [Pipeline types](https://palantir.com/docs/foundry/building-pipelines/pipeline-types/) |
| Port our Node scripts | **Code Repositories** (Python and TypeScript transforms and functions) or **Compute Modules**, which run a Docker image in pipeline mode or function mode and can use sources for egress. | ⚠️ rewrite, or containerize | Compute Modules could run our Node code largely as is, since `scripts/` and `js/` modules already run in Node. Whether that works on a given enrollment, and with egress in pipeline mode, is **(unverified)**. [Compute modules](https://palantir.com/docs/foundry/compute-modules/overview/), [Execution modes](https://palantir.com/docs/foundry/compute-modules/execution-modes/) |
| Data branch | **Datasets**, versioned, with lineage and transactions. | ✅ good | 40 MB is tiny for Foundry. JSON products become tables or files in datasets. The v0 schemas map to dataset schemas. |
| Domain model | **Ontology**: object types (Dam, Gauge, ControlPoint, ForecastRun, ScheduleDay, Alert), links (Dam → downstream Gauge, `FEEDS` pass-through) and **time series properties** backed by time series syncs. | ✅ good | [Time series properties](https://palantir.com/docs/foundry/time-series/time-series-properties/), [Time series](https://palantir.com/docs/foundry/time-series/time-series-overview/) |
| Dashboard, no-code | **Workshop** (object tables, charts, maps, metric cards, the Time Series Analysis widget) and **Quiver** (time-series analysis, embeddable). | ⚠️ partial parity | Board, status chips, trend charts and alert lists map well. Calculators, the schedule simulation UI, our schematic and geographic maps and the dense custom SVG charts do not port without custom code. [Workshop time series widget](https://palantir.com/docs/foundry/workshop-widgets/time-series-analysis/), [Quiver time series](https://palantir.com/docs/foundry/quiver/timeseries-overview/) |
| Dashboard, custom code | **Slate** (HTML, CSS and JS, but no `fetch`: requests must go through Queries), **custom widgets** in Workshop, the **iframe widget** with `@osdk/workshop-iframe-custom-widget`, and **OSDK React apps** hosted through **Developer Console website hosting**. | ⚠️ conditional | Hosting serves frontend-only SPAs under the enrollment's domain. A **restrictive default CSP blocks non-Foundry URIs**. The docs say hosting "may appear to be disabled" on **IL5 and FedRAMP** enrollments, and air-gapped ones may lack wildcard DNS. Palantir recommends at most one iframe widget per screen. [Host an OSDK app](https://palantir.com/docs/foundry/ontology-sdk/deploy-osdk-application-on-foundry/), [OSDK React apps](https://www.palantir.com/docs/foundry/ontology-sdk-react-applications/overview), [Custom widgets](https://palantir.com/docs/foundry/custom-widgets/overview/), [Iframe widget](https://palantir.com/docs/foundry/workshop/widgets-iframe/), [Slate advanced widgets](https://palantir.com/docs/foundry/slate/widgets-advanced/) |
| Alerts | **Automate**: conditions on object sets, datasets or time, evaluated live or on a schedule. Effects: in-platform and email notifications, Actions, and webhook-backed Actions. | ✅ for in-platform and email; ⚠️ for phone push | Phone push via ntfy.sh would need egress to ntfy.sh or an internal ntfy server, plus a webhook. Whether the Foundry mobile app pushes notifications on a given enrollment is **(unverified)**. Some instances redact custom email content. [Automate](https://www.palantir.com/docs/foundry/automate/overview/), [Notification effect](https://palantir.com/docs/foundry/automate/effect-notification/), [Evaluation frequency](https://palantir.com/docs/foundry/automate/evaluation-frequency/) |
| Chat assistant | **AIP Chatbot Studio** (formerly Agent Studio), with tools as Actions, Functions or object queries, in native or prompted tool-calling mode. **AIP Logic** for no-code LLM functions. **Bring-your-own-model** registration. | ✅ replaces the Worker | The Worker's tools become Foundry Functions over the Ontology. Turnstile, sessions and rate limits come from Foundry auth. Models are whatever the enrollment has approved. Whether a BYOM OpenAI model gets native tool calling is **(unverified)**. [Chatbot Studio](https://palantir.com/docs/foundry/agent-studio), [Tools](https://palantir.com/docs/foundry/agent-studio/tools), [BYOM](https://palantir.com/docs/foundry/aip/bring-your-own-model/), [Supported LLMs](https://www.palantir.com/docs/foundry/aip/supported-llms/) |
| MCP | **Ontology MCP** (beta): a Developer Console app exposes its Ontology objects, actions and queries as MCP tools to external clients, over the app's OAuth. **Palantir MCP** is a separate tool for building in Foundry. | ✅ beta | Palantir warns that using it with LLMs outside AIP makes data available to an external client, so it needs a governance review. [Ontology MCP](https://palantir.com/docs/foundry/ontology-mcp/overview/), [OMCP auth](https://palantir.com/docs/foundry/ontology-mcp/authentication-and-authorization/), [Palantir MCP](https://www.palantir.com/docs/foundry/palantir-mcp/overview) |
| Power BI | **Certified Power BI connector** (Import or DirectQuery) with the Foundry ODBC driver (Windows 64-bit), a REST connector fallback, and JDBC. | ✅ good | This improves on today's CSV-over-HTTPS setup: `demo/powerbi/power-query.m` would point at datasets. [Microsoft Learn: Foundry connector](https://learn.microsoft.com/en-us/power-query/connectors/palantir-foundry-datasets), [Palantir SQL & BI](https://palantir.com/docs/foundry/analytics-connectivity/overview/), [ODBC/JDBC](https://palantir.com/docs/foundry/analytics-connectivity/odbc-jdbc-drivers/) |
| Auth, RBAC, compliance | Foundry projects, markings and roles. OAuth clients for OSDK apps. Palantir holds **FedRAMP High** and **DoD IL5 / IL6** authorizations. | ✅ strong | [FedRAMP High press release (Dec 2024)](https://www.nasdaq.com/press-release/palantir-granted-fedramp-high-baseline-authorization-2024-12-03). A given enrollment's IL and enabled features are set per deployment. |
| Cost | Usage is metered in **compute-seconds** (builds, Ontology queries, time-series queries, AIP tokens, compute modules). There is no public list price: contracts are negotiated. | ⚠️ opaque | [Usage types](https://palantir.com/docs/foundry/resource-management/usage-types/), [Time-series query usage](https://palantir.com/docs/foundry/time-series/compute-usage/), [AIP compute usage](https://www.palantir.com/docs/foundry/aip/aip-compute-usage), [Compute module usage](https://palantir.com/docs/foundry/compute-modules/usage/) |

### Vantage context
Army Vantage is a Foundry deployment. In December 2024 Palantir got a $618.9M ceiling extension for Vantage in support
of the **Army Data Platform**, and Vantage work is to transition to ADP
([Business Wire](https://www.businesswire.com/news/home/20241218946739/en/Palantir-Expands-Army-Vantage-Partnership-with-618.9M-Contract),
[Defense One](https://www.defenseone.com/defense-systems/2024/12/army-eyes-data-platform-upgrade-2025/401870/)). In
July 2025 the Army signed a 10-year Palantir **Enterprise Agreement** worth up to $10B, consolidating 75 contracts
([army.mil](https://www.army.mil/article/287506/)). For an Army organization, the license question is therefore
likely already settled at the enterprise level. How it is charged back to a unit, and whether USACE district users
have ADP / Vantage accounts, is **(unverified)**.

USACE runs CWMS, so inside the Army network a CWMS feed might be reachable without public egress at all **(unverified;
ask the USACE district's water management IT)**.

## 3. Effort and approach

### What ports as is
- **The computation**: the schedule engine, pool forecast, ramps, minimum flows, ratings arithmetic and alert rules.
  They are plain ES5 modules that already run in Node (`module.exports`). They could run unchanged in a Compute Module
  (Docker + Node) or a TypeScript v2 function. Python transforms would mean rewriting them.
- **The data contracts**: `api/v0/schemas` turn into dataset schemas, and the JSON layout stays the same.
- **Power BI**: repoint the queries to the Foundry connector.

### What must be rewritten
- **GitHub Actions → Foundry schedules.** Each workflow becomes a scheduled build: an external transform that fetches,
  then a transform that computes. `commit-data.sh` and the data branch disappear, replaced by datasets.
- **The browser data layer.** About ten direct-fetch hosts in `js/data.js`, `js/ratings.js`, `js/nwps.js`,
  `js/hazards.js`, `js/weather.js` and `js/schedule-inputs.js` must read Foundry instead: OSDK object and time-series
  queries, or dataset-backed functions. The other option is to ask admins to add every public host to the hosted app's
  CSP, and Army networks are unlikely to allow that. OSDK is an npm / TypeScript client, so the ES5 no-build app
  would need a small bundled shim (a contained break from the "no build step" rule).
- **Worker → AIP.** Chatbot Studio plus Functions replace `worker/src/` (the LLM loop, Turnstile, rate limits). The
  12 MCP tools become Foundry Functions or Ontology queries, and Ontology MCP exposes them.
- **ntfy → Automate.** Notifications go in-platform and by email. Phone push needs a decision (see the risks).
- **Tests.** `check.js` assumes local files. The tests need a Foundry-side equivalent, or must run in CI against
  exported fixtures.

### Rough effort (one experienced developer new to Foundry)

| Work package | Person-weeks |
|---|---|
| Access, egress approvals, project setup, ATO paperwork (elapsed time is often much longer) | 2–4 |
| Ingestion: ~10 REST sources and external transforms | 3–5 |
| Jobs: port `scripts/` as Compute Modules or TS functions (reuse js/) **or** rewrite in Python | 4–7 **or** 8–14 |
| Datasets for the data products, and backfill of archives | 2–3 |
| Ontology: object types, links, time-series syncs | 2–4 |
| Front end A: host the existing SPA (if hosting is enabled) and rewrite its data layer to OSDK | 4–8 |
| Front end B: Workshop / Quiver rebuild of the board, trends, alerts and gauges (calculators and schedule UI dropped or rebuilt as custom widgets) | 8–16 |
| Alerts in Automate, and a phone-push decision | 1–2 |
| Chat in AIP Chatbot Studio, tools as Functions, Ontology MCP | 3–5 |
| Power BI repoint | ~1 |
| Tests and validation against the public site | 2–4 |
| **Total** | **~30–55** (front end A with Node reuse at the low end; front end B with Python rewrite at the high end) |

### Risks
1. **Egress approvals.** Every public host needs a source and an egress policy. Army networks may refuse commercial
   hosts (Open-Meteo, ntfy.sh, OpenAI / OpenRouter) or route them through an agent proxy. Without Open-Meteo, the
   rain outlook, wet/dry year and parts of the schedule inputs go dark. Possible substitutes are NOAA NBM or GEFS from
   federal hosts **(not evaluated)**.
2. **Website hosting on IL5 / FedRAMP enrollments** may be disabled (Palantir docs). That forces front end B, the
   costly and lossy path.
3. **15-minute cadence cost.** Alerts and BPA rebuild 96+ times a day. Compute-seconds are metered, and no prices
   are public.
4. **Vendor lock-in.** Transforms, Ontology, Workshop and AIP configurations do not export to other platforms. Keeping
   the logic in the existing `js/` modules (run in Compute Modules) and the v0 file contracts limits this.
5. **The public site would fork.** An internal copy drifts from the GitHub version unless one codebase feeds both
   (ES5 modules plus a thin Foundry adapter).
6. **Governance of provisional content.** The schedule is a simulation, and every page says "not official". Inside an
   agency platform, next to authoritative data, labeling and markings must keep it from being read as official
   guidance.
7. **Skills.** Foundry work needs Foundry-trained developers. The no-build ES5 conventions in `CLAUDE.md` don't carry
   over.

## 4. Simpler internal options

| Option | What it takes | Effort | Pros | Cons |
|---|---|---|---|---|
| **Internal static web host + scheduled runner** (IIS or nginx, plus cron, a CI runner such as GitLab or Jenkins, or Azure DevOps) | Serve the repo as is. Run the same `scripts/` on cron and write to `data/` on disk. Point `NTFY_SERVER` at an internal ntfy or swap in email. The browser still needs egress to the public APIs, or a small same-origin proxy. | **2–6 pw** | Near-zero code change, keeps parity with the public site, cheapest | You own patching and uptime. Same egress approvals. The chat needs an approved LLM endpoint. |
| **Azure Government / AWS GovCloud** | Static site (Azure Static Web Apps or S3 + CloudFront), scheduled Functions or Lambda for `scripts/`, blob or S3 for `data/`, Azure OpenAI in Government for the chat (availability per region **unverified**) | 4–10 pw | FedRAMP High / IL5 services, managed, the code ports almost unchanged, Power BI is native on Azure | Needs a cloud account and ATO. Cost is small at this scale. |
| **Power BI only** | Power Query scheduled refresh straight from the public APIs or the CSV products, with report pages as in `demo/powerbi/` | 3–6 pw for a useful subset | Most agencies already have it, and the demo exists | Refresh limits (8 a day on Pro, 48 on Premium), no calculators or schedule simulation, no phone alerts, and the computed products still need a runner |
| **Esri ArcGIS Dashboards** (ArcGIS Online is FedRAMP Moderate; Dashboards is on Esri's authorized list) | Hosted feature layers fed by a scheduled Python or Notebook job, map and gauge widgets, alerts with ArcGIS Workflow or Notebooks | 4–8 pw for the map, board and alerts subset | Agencies often have it, maps are first-class, USACE uses Esri widely | Weak for custom calculators and schedule logic, and ArcGIS Enterprise on-premises is outside FedRAMP. [ArcGIS FedRAMP](https://trust.arcgis.com/en/compliance/fedramp.htm), [Authorized services](https://downloads.esri.com/resources/enterprisegis/esri_fedramp_authorized_services.pdf) |
| **Foundry** | See above | 30–55 pw for parity (6–10 for a pilot) | Governance, lineage, RBAC, Ontology, AIP and MCP, Power BI and alerts all in one place, already authorized | Most effort, opaque cost, front-end hosting uncertain on IL5, lock-in |

## 5. Recommendation

**Conditional validate.** Foundry is worth it **only where it already exists and its admins will open egress**. Its
value is less the dashboard than putting this data into an Ontology next to the agency's other data (e.g. reservoirs
linked to installations, logistics or emergency management), with governed AIP Q&A on top. If the goal is just "the
same dashboard, internal", **an internal static host plus a scheduled runner is the better choice**, and Foundry is
invalid on effort grounds.

### Conditions
1. The agency already has a Foundry enrollment (Vantage / ADP or other) with AIP, and a sponsor who covers
   compute-seconds.
2. Egress policies are approved for at least the CWMS, USGS, NWPS / NWS and NWRFC hosts, and ideally Open-Meteo and
   BPA. Or an internal CWMS feed is available.
3. Developer Console website hosting is enabled on the enrollment, or the owner accepts a Workshop subset in place of
   the full board.
4. A data-governance decision on showing the simulated schedule and provisional forecasts, and on Ontology MCP with
   any LLM outside AIP.

### Pilot scope (6–10 person-weeks, one basin: the Santiam, DET → BCL and GPR → FOS)
1. **Ingestion**: CWMS (pool, inflow, outflow) for the 4 projects and USGS for Mehama and Jefferson, through REST
   sources and an hourly external transform. Then try a 15-min schedule and measure compute-seconds.
2. **Ontology**: Dam and Gauge object types, a Dam → Gauge link, time-series properties for pool, inflow, outflow and
   stage, plus a governing-target property computed by our `js/data.js` logic in a Compute Module or TS function.
3. **One Workshop board**: the Santiam board (pool vs target, net cfs, gauges vs NWPS action flows of 16,500 and
   42,000 cfs) with a Time Series Analysis widget. In parallel, test whether website hosting can serve the existing
   `index.html` with a stubbed OSDK data layer.
4. **Alerts**: one Automate rule (Mehama above action flow, or a dam over target), sent in-platform and by email.
5. **Exit criteria**: data latency ≤ 30 min, monthly compute cost measured, the hosting answer known, and the egress
   list approved. Then decide whether to go full scope or move to the static-host option.

### Questions for the agency's Foundry admins
1. What is the enrollment's IL / FedRAMP level, and is **Developer Console website hosting** supported? Check with the
   enrollment subdomain API or the hosting support status utility the docs mention.
2. Can you create **network egress policies** to public hosts, and do they go direct or through an agent proxy?
   Which of these would be approved: `cwms-data.usace.army.mil`, `api.waterdata.usgs.gov`, `api.water.noaa.gov`,
   `api.weather.gov`, `www.nwrfc.noaa.gov`, `api.open-meteo.com`, `transmission.bpa.gov`, `wcc.sc.egov.usda.gov`,
   `noaa-gefs-pds.s3.amazonaws.com`, `ntfy.sh`?
3. Is there an internal CWMS or USACE water-management feed already in Foundry or on the network?
4. Are **Compute Modules** enabled, can they run a Node container, and can pipeline mode use egress sources?
5. What is the **minimum practical schedule interval**, and how are compute-seconds charged back to our org?
6. Is **AIP** enabled? Which models are approved, do they support native tool calling in Chatbot Studio, and is BYOM
   allowed?
7. Is **Ontology MCP** (beta) enabled, and what governance review does it need?
8. Can **Automate** send to mobile push or to an internal webhook (e.g. a self-hosted ntfy), or only in-platform and
   email?
9. Is the **Power BI connector and ODBC driver** approved on agency workstations?
10. What markings and labels are required for provisional or simulated content, and who signs off on publishing it
    to users?
11. Who owns the code: can a Code Repository mirror an external Git repo (Developer Console allows repositories hosted
    outside Foundry), so the public and internal versions share one codebase?

### Not confirmed in public docs
- A minimum schedule interval, and real cost per build.
- Whether website hosting is on for any specific Army enrollment.
- Compute Module egress in pipeline mode on a specific enrollment.
- Native tool calling for BYOM models in Chatbot Studio.
- Mobile push from Automate.
- USACE users' access to Vantage / ADP.
- An internal CWMS route.
- Azure OpenAI availability in Azure Government regions.
- Any Army-wide Esri licence.
