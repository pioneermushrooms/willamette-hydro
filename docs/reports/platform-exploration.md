# Willamette Hydro as an API / MCP platform, and where it could expand

*Strategy research, December 2026. Research only: nothing on the site changed. Facts about other services come from
public sources, listed at the end. Effort figures are rough guesses, not measurements.*

---

## Headline answers

**1. Is it a valuable API / MCP platform today?** Partly. The value is in a few specific places, and most of the
obvious "water data API" ideas are already covered by someone else.

- **Already covered elsewhere, so not valuable here:** raw gauge and reservoir readings. USGS has a modern OGC API
  (the legacy WaterServices shuts down on 22 Feb 2027). USACE publishes the CWMS Data API with official Python and JS
  clients. NOAA runs the NWPS API, including an experimental HEFS API that serves *historical* ensemble forecasts.
  Reclamation has RISE. The Western Water Data Hub (Reclamation / Internet of Water) already re-serves USACE Access2Water
  and RISE reservoir data through one OGC-EDR interface. At least five MCP servers already wrap USGS gauges.
  Another thin wrapper adds nothing.
- **Unique, and worth exposing:** the *interpretive layer* on top of the readings. Nobody else publishes these as an
  API, nationally or for the Willamette:
  - the **governing target**: the lower of rule curve and injunction / IRRM target;
  - each dam's position **versus that target**;
  - **routing** a release change to downstream gauges, with travel times;
  - **quirk-corrected** series: dead CBT feeds detected, empty series swapped, USGS lake gauges used when USACE lags;
  - **alerts** that know USACE's normal posting lag;
  - a **forecast archive as issued**: NWPS control points and NWRFC inflow since Dec 2026, which is not public anywhere else;
  - an **outcome scorecard** against the operator.
- **Verdict:** an MCP server over the existing JSON is cheap (about a week) and gives AI agents something no other
  server gives them: *"what is this dam doing compared with its plan, why, and what reaches Salem, and when."* Expect
  its value to be reputational and civic, not commercial. The Willamette audience is hundreds of people, not
  thousands, and the few who could pay (utilities, litigants, power traders) want analysis or contracts, not an API key.

**2. Where could it expand?** The defensible national product is **"reservoir operations explained" for every
public CWMS project**:

- status against the published plan (CWMS location levels);
- release-to-gauge routing;
- posting-lag-aware alerts;
- an as-issued forecast archive.

The Willamette-specific rules (injunction, BiOp minimums, WFOP ramping, deep drawdowns, the schedule engine) do
**not** generalize, so treat them as a premium "deep basin" module. Ranked candidates for a second basin:

1. **ACF / Lake Lanier** (Mobile District, SAM): decades of water-rights litigation, heavy recreation, tri-state press attention.
2. **Missouri River mainstem** (Omaha, NWO): six huge dams, the Master Manual, navigation, tribes, flood years 2011 and 2019.
3. **The rest of Portland District** (Rogue: Lost Creek, Applegate): the same office and the cheapest step, but low demand.
4. **Cumberland** (Nashville, LRN): flood history and lake recreation.
5. **Sacramento District** (SPK): high value, but California's CDEC and CNRFC already serve it well.

Columbia FCRPS, the Colorado (RISE) and TVA are each lower on feasibility or more crowded. Rankings and reasons are
in §5.

**What makes it worth sharing at all** is credibility, more than features:

- the honest as-issued backtest that already exists;
- the **winter 2026–27 shadow season**, scored live with no hindsight;
- documented methods;
- neutral framing.

The litigation around these dams is live (NEDC v. USACE; Salem and Marion County v. USACE, with a Ninth Circuit appeal
in progress). That makes a neutral, reproducible data source genuinely useful to all sides. It also makes "our
schedule beats USACE" framing a liability.

### Recommendations in one table

| # | Recommendation | Value | Effort | Do it? |
|---|---|---|---|---|
| 1 | Freeze the existing JSON as a documented **v0 public API** (schemas, versioning, provenance fields) | High: everything else builds on it | 3–5 days | **Yes, first** |
| 2 | **MCP server, 7 tools**, stateless, reading the static JSON (Cloudflare Worker + npm stdio package) | Medium: showcase plus own use | 4–7 days | **Yes** |
| 3 | Finish and publish the **shadow-season scorecard** before any outreach | High: credibility | already under way | **Yes, top priority** |
| 4 | Move generated data out of git commits on `main` into object storage (R2) or a data branch | Needed before scaling | 1–2 weeks | Before phase 3 |
| 5 | Probe which **CWMS offices publish public data** (one probe workflow) | Decides the expansion map | 1 day | Yes, with the owner's OK |
| 6 | Second basin, generic tier only (status, targets, routing, alerts, archive) | Medium | 6–12 weeks | After the shadow season |
| 7 | National framework | Speculative | 6–12 months | Only with a partner or grant |
| 8 | Paid tier / API keys | Low revenue | — | **Not now** |
| 9 | Suggested release schedule exposed as operational advice | Negative: liability | — | **No.** Label it a simulation |

---

## 1. What already exists, and where this adds value

### 1.1 The landscape

| Offering | What it gives | Overlap with Willamette Hydro |
|---|---|---|
| **USGS Water Data APIs** (api.waterdata.usgs.gov, OGC API Features v1) | Gauge readings and stats for the whole country. Legacy WaterServices to be decommissioned on **22 Feb 2027**; NWISWeb retired Nov 2026 – Feb 2027 | Raw gauge data: fully covered. The site already uses the new API, an advantage over tools still on the legacy one |
| **CWMS Data API** (cwms-data.usace.army.mil) plus official `cwms-python` and JS clients | USACE time series, locations, ratings, location levels (rule curves) by district office. Public read, no key | Raw reservoir data: covered. But series IDs are cryptic, some are empty or stale (DET 15-min inflow, BCL storage, DEX storage), and nothing says which series to trust |
| **Access2Water / Western Water Data Hub** (Reclamation + Internet of Water + Western States Water Council; OGC API-EDR, pygeoapi) | USACE storage and outflow plus Reclamation RISE through one standard interface for the West | **The closest thing to a competitor** for "joined reservoir data". It is a raw-data normalizer: no targets, no routing, no alerts, no forecasts, no quirk handling |
| **Reclamation RISE** (data.usbr.gov) | Reclamation reservoir data and an API | Not relevant to the Willamette (USACE-run); relevant to expansion |
| **NOAA NWPS API**; **HEFS API** (experimental, real-time *and historical* ensembles); NWM retrospective and operational archives on AWS | Official river forecasts, flood categories, NWM output | Forecast access: covered. **HEFS history weakens the claim that our forecast archive is unique** for NWPS points that have HEFS. Our deterministic NWPS archive (15-min, since 17 Dec 2026) and the NWRFC *reservoir-inflow* archive are still not public elsewhere |
| **NWD Dataquery 2 / CROHMS**; **Columbia Basin DART** (Univ. of Washington) | Columbia system hydrology and fish passage, daily data back to 1878 | Covers the FCRPS mainstem well. The Willamette is thin there |
| **CUAHSI HydroShare / HIS** | Research data sharing and WaterOneFlow services | A place to *deposit* datasets (the as-issued archive, the backtest) for citation. Not a competitor |
| **Commercial**: Upstream Tech HydroForecast (ML inflow forecasts; Reclamation contract incl. Columbia–Pacific NW; ENGIE, Brookfield) and energy-market data vendors | Paid inflow forecasts and dashboards for hydropower and water managers | They sell *better forecasts* to operators. Willamette Hydro is not a forecasting company and should not try to compete on forecast skill |
| **Existing water MCP servers**: `usgs-mcp`, `@cyanheads/usgs-water-mcp-server`, `@pondlog/mcp-usgs`, River Level MCP, GageLink (USGS + NOAA + Hub'Eau + UK EA + SWOT), NHDPlus MCP | Agents can already ask "what is the flow at gauge X" | **No MCP server for reservoir operations, CWMS, targets or routing was found** |
| **Academic**: CW3E FIRO program (a **Willamette Valley System FIRO steering committee has met since Sept 2025**); CIROH NextGen research (reservoir simulation is a stated research priority) | Forecast-informed operations research, steered with USACE | Willamette Hydro's backtest and shadow season are FIRO-like evidence built from public data. These groups are **partners, not competitors** |

### 1.2 Where Willamette Hydro adds value (honest list)

**Strong, and unique:**
1. **The governing target and position versus it.** CWMS has rule curves as location levels. The injunction / IRRM
   targets come from court orders and IRRM documents, and the "lower of the two" logic lives only here. For a
   journalist or an angler, "Detroit is 25 ft below where it is supposed to be today" is the whole story.
2. **Quirk knowledge, encoded and tested**:
   - which CWMS series are empty or stale;
   - USACE posting lag (median 46 min, p99 3.8 h for LOP hourly inflow);
   - the LOP release running ~100 cfs below mass balance;
   - USGS lake gauges standing in when USACE lags.

   This is months of verified work that every newcomer to CWMS would otherwise repeat.
3. **The as-issued forecast archive** (NWPS deterministic control points and NWRFC inflow, since Dec 2026). Small
   today, and its value grows every month it runs. The CLAUDE.md notes that USACE keeps NWRFC archives but they are not public.
4. **The outcome scorecard against the operator, with forecasts as issued.** No public body publishes anything like
   it. It is also the most sensitive product (§6).
5. **Routing / travel time** from each dam to each control point (fitted lag + k), as a callable function.

**Real, but reproducible by others:**

- **Alerts.** Good engineering, but USGS WaterAlert and NWS products cover the basics.
- **The reconstructed GEFS (2014–) and NWM (2018–) forecast history.** A convenience: the raw archives are public
  (GEFS reforecast, NWM on AWS). Worth publishing as a *dataset* for citation, but not a moat.
- **Elevation–storage ratings.** Already in CWMS.

**Not valuable to re-serve:**

- raw USGS readings;
- raw CWMS series;
- weather (Open-Meteo and NWS already serve it; see the licensing note in §6);
- BPA data.

---

## 2. A concrete API / MCP design

### 2.1 Principles
- **Snapshot, not proxy.** Never call CWMS or USGS per user request. Serve files that the GitHub Actions already
  build, from a CDN. This keeps it free, fast and polite to agency servers, and keeps it working when an agency API is
  down or blocked.
- **Every value carries provenance**: source agency, source series ID, observed time, fetched time, any quirk fix
  applied, and status (`provisional`).
- **Two products, clearly separated:**
  - **Facts**: observations, published targets, issued forecasts;
  - **Simulations**: our routing, pool forecast, schedule and scorecard.

  Simulations are labelled in every response.

### 2.2 Data model (minimal)

```
Basin        { id, name, projects[], gauges[], controlPoints[] }
Project      { code, name, river, operator, office, storage: bool, feeds: code?, pools: {min, power, full}, location }
Series       { id, project|gauge, kind: pool|inflow|outflow|stage|flow, unit, source: {agency, seriesId, url},
               quirks: [ "cbt-stale-swap", "usgs-lake-fallback", ... ] }
Observation  { t, v, series, observedAt, fetchedAt, status: provisional|approved, estimated: bool }
Target       { project, t, elevation, kind: rule_curve|injunction|irrm|deep_drawdown|governing,
               governingOf?: [kinds], source: {doc, url, effective} }
ForecastIssue{ issuer: NWPS|NWRFC|GEFS|NWM|ours, location, issuedAt, archivedAt, t[], values[], kind: stage|flow|inflow|rain }
Alert        { id, kind: release|surge|gage|stall|nws|forecast_rise, project|gauge, at, text, severity, state }
RouteResult  { from, to, deltaCfs, startAt, arrival: {t, peakDelta}, lagH, kH, model: params-version }
ScheduleIssue{ issuedAt, horizonDays, projects: {code: {release[], pool[], target, why}}, label: "simulation" }
Score        { scope: project|controlPoint|basin, period, metric, operator, engine, engineHindsight, method }
```

### 2.3 Tools an agent would actually use (MVP = the first 7)

| Tool | Inputs | Returns | Backed by |
|---|---|---|---|
| `list_projects` | basin? | dams, codes, rivers, pools, what feeds what | js/data.js (exported to JSON) |
| `get_reservoir_status` | project | pool, ft/h, inflow, outflow, net, data age, quirk notes, vs governing target | data/glance.json |
| `get_governing_target` | project, date? | rule curve, injunction / IRRM, deep-drawdown window, the governing one and why | data/ref/levels, data/ref/rule |
| `get_river_conditions` | gauge or "control points" | flow, stage, NWS category, latest NWS forecast peak and time | glance.json, data/forecast/controlpoints.json |
| `route_release_to_gauge` | project, delta cfs, start time, gauge | arrival time and attenuated change at each downstream gauge | data/routing/params.json + js routing |
| `check_alerts` | since?, project? | active and recent alerts with plain text | data/alerts |
| `get_issued_forecast_at` | location, issuer, as-of time | the forecast that was current at that moment (no hindsight) | data/forecast-archive (+ history/) |
| `forecast_inflow` | project | NWRFC inflow forecast plus our pool forecast, labelled | data/inflow-fcst.json, data/poolfc |
| `get_schedule` | date? | the issued simulation schedule, labelled *not an operating instruction* | data/schedule |
| `scorecard_vs_operator` | project or point, years | outcome metrics: USACE / engine as issued / engine with hindsight, with method notes | data/schedule/scorecard-asissued.json |
| `get_history` | series, from, to | hourly control-point history and archived observations | data/usgs-hourly |
| `explain` | topic (e.g. "deep drawdown", "BiOp minimum") | short plain definitions with links to the docs page | docs |

Also expose **MCP resources** (`hydro://glance`, `hydro://projects`, `hydro://methods`) so clients can pin context
without a tool call, and one **prompt** ("morning briefing for the Santiam").

### 2.4 Hosting (cheap)

| Option | Cost | Notes |
|---|---|---|
| **A. Static JSON on GitHub Pages as the API** (exists now) | $0 | Add `/api/v0/*.json` aliases, JSON Schemas, CORS (Pages allows it), an index. Limits: soft bandwidth caps, no custom headers, and data commits bloat the repo (24 MB of data/ already, with bot commits every 15–30 min) |
| **B. Cloudflare Worker MCP server reading A** | Free tier: 100k requests/day, 10 ms CPU/request; paid overage ~$0.30 per million | Stateless streamable-HTTP MCP. The tools are file reads plus small computations (routing), which fit within 10 ms. Cache with the Workers cache |
| **C. R2 object storage for data** | Zero egress; ~free at this size | Moves generated data out of git; keeps history cheaply; needed for a second basin |
| **D. npm package `willamette-hydro-mcp` (stdio)** | $0 | For Claude Desktop / Code users; fetches from A or C |

Recommendation: **A + B + D now, C before a second basin.** No database is needed until there is a national
footprint, and then perhaps not even then: per-basin, per-day files on R2 scale fine.

### 2.5 Auth, rate limits, terms
- **No key for read access.** Per-IP rate limit on the Worker (e.g. 60 requests/min); upstream agencies are never hit
  per request.
- An optional free key later, only to contact heavy users. No paid tier now (§6).
- **Every response includes** `disclaimer: "Provisional data and simulations from public sources. Not affiliated with
  or endorsed by USACE, USGS or NOAA. Not for safety, flood or operational decisions — see the operating agency and NWS."`
  plus `sources[]`.
- **License:** code is already MIT. Use **CC BY 4.0 for derived data** (and it must carry the Open-Meteo attribution
  where Open-Meteo data is in it).

---

## 3. Who would use it, and why

Willingness to pay is my estimate, not a survey.

| Segment | Pain today | What they would rely on | Would they pay? |
|---|---|---|---|
| **Reservoir recreation**: marinas at Detroit, Green Peter, Foster, Fern Ridge; boat-ramp users; anglers below the dams | USACE teacup charts and CWMS IDs are opaque; refill timing after drawdowns decides the season; anglers need release changes and flows | Glance page, "when will the ramp be usable", release-change alerts | Individuals: no (maybe donations). Marinas: little. A big audience of free users, so good for reach |
| **Water utilities**: Salem (Geren Island slow-sand filters, 27 mi below Detroit), Stayton | Drawdown turbidity, release changes, refill risk; Salem considered an emergency declaration in 2025 and sued in 2026 | Fast release / turbidity-risk alerts, routed arrival times at the intake, the as-issued forecast record | Possibly a small contract, but they have consultants and direct USACE coordination. Neutrality matters more to them than price |
| **Irrigators** (Willamette stored-water contracts via Reclamation / OWRD) | Summer pool shortfalls; the water-year designation (our 65% vs USACE's 53%, Apr 2026) changes allocations | Water-year tracking, summer refill outlook | Low |
| **Flood-plain cities, county emergency managers** | NWS covers forecasts, but not *why* the river will rise (dam releases versus local runoff) | Release-to-gauge routing, NWS forecast archive, alerts | No. They will use NWS as authority; we are context only |
| **Tribes and fish agencies** (Grand Ronde, Siletz, ODFW, NMFS) | Compliance with BiOp minimum flows, deep-drawdown holds and ramping is hard to check from raw data | Daily compliance views: minimum met, drawdown held, ramp rates | Grants or partnership, not fees. Strong fit with the 2024 BiOp RPA monitoring |
| **NGOs and litigants**: NEDC, WildEarth Guardians, Native Fish Society; on the other side Salem, Marion County, Stayton | Building records of what operations did versus the injunction; Ninth Circuit appeal 26-7451 pending | Reproducible history, governing-target compliance, the as-issued archive (it shows what was *knowable* when) | Would pay for expert analysis, not an API. **Neutrality risk** (§6) |
| **Journalists** (OPB, Statesman Journal, KATU, Courthouse News all covered the 2026 drawdown) | Need one plain number and a chart, fast | Glance, "vs target", a shareable chart, explainers | No. But they are the best channel for reach |
| **Researchers** (OSU, UO, CIROH, CW3E FIRO) | Assembling as-issued forecasts and quirk-free operations data takes months | Citable datasets (HydroShare DOI), backtest code, the shadow-season results | Grants and co-authorship |
| **AI agents / developers** | Existing water MCPs stop at gauges | The 7 MVP tools | No money, but visibility; the MCP registry listing is free |
| **Hydropower traders** (BPA system) | The Willamette is a small part of BPA; they buy commercial feeds | Little | Not a market |

**Bottom line:** the users who depend on it most (fish agencies, utilities, litigants, journalists) would pay with
trust, citations and partnerships rather than money. Plan funding accordingly.

---

## 4. What generalizes nationally and what does not

| Component | Generalizes? | Notes |
|---|---|---|
| CWMS client, series discovery, staleness and posting-lag detection | **Yes**: CDA is national, same API for every office | Which offices publish public data is *unverified*: this sandbox could not reach CDA. Run the probe (§7) |
| Rule curves / guide curves | **Mostly**: CWMS location levels where the office publishes them | Quality and naming vary by district |
| Elevation–storage ratings | **Yes** (CWMS ratings) | Some offices do not publish them |
| USGS gauges, NWPS control points, NWS flood categories | **Yes**: national | |
| Routing fit (lag + k from gauge pairs) | **Yes**: an automatic fit from USGS history | Needs a river network: NLDI / NHDPlus, already used for rivers.json |
| Alerts engine | **Yes**, with per-basin thresholds | |
| As-issued archive collectors (NWPS, HEFS, NWM) | **Yes** | NWRFC inflow is NW-specific; other RFCs publish differently |
| Injunction / IRRM targets, BiOp minimums, WFOP ramping, deep drawdowns | **No**: Willamette-only | A "deep basin" module, hand-built per basin |
| Schedule engine, scorecard | **Framework yes, rules no** | Every basin has its own water-control manual |
| Fish counts | No (DART already covers the Columbia) | |
| Code architecture (ES5, static, a monorepo committing data) | **No** at national scale | Needs a per-basin config and object storage |

---

## 5. Expansion candidates, ranked

Scored 1–5 on **value** (stakes, audience, gap left by existing tools) and **feasibility** (public CWMS data, system
complexity, similarity to the Willamette). Scores are judgment calls from the sources below.

| Rank | Candidate | Value | Feasibility | Why |
|---|---|---|---|---|
| 1 | **ACF basin: Lanier, West Point, Walter F. George** (Mobile District, SAM) | 5 | 4 | Decades of tri-state litigation (GA / AL / FL); Lake Lanier is one of the most visited USACE lakes; drought.gov already lists a SAM ACF data page, so data is likely public; a few big storage projects. The closest analogue to the Willamette's "litigants plus recreation plus utilities" mix (Atlanta's water supply) |
| 2 | **Missouri River mainstem** (Omaha District, NWO; Missouri River Basin Water Management) | 5 | 3 | Six of the largest USACE reservoirs; Master Manual, navigation season, endangered species (pallid sturgeon, terns, plovers), tribes, floods in 2011 and 2019. USACE already publishes much in reports, but not as an explainer API. Big system: start with the release-to-gauge and status tiers |
| 3 | **Rest of Portland District** (Rogue: Lost Creek, Applegate; Willow Creek) | 2 | 5 | Same office, same API, same code; a quick "multi-basin" proof. Small audience |
| 4 | **Cumberland** (Nashville District, LRN: Wolf Creek / Lake Cumberland, Center Hill, Old Hickory) | 4 | 3 | 2010 Nashville flood; huge lake recreation; power marketed by SEPA. TVA's neighbouring system has no public API, so LRN can stand alone |
| 5 | **Seattle District: Howard Hanson, Mud Mountain** (NWS) | 3 | 4 | FIRO interest at Howard Hanson; Tacoma water supply; small |
| 6 | **Sacramento District** (SPK: Folsom, New Hogan, Pine Flat…) | 4 | 3 | High stakes, but CDEC, CNRFC HEFS and many California dashboards already serve it: crowded |
| 7 | **Tulsa / Fort Worth** (SWT / SWF) | 3 | 3 | Many lakes and water-supply contracts; Texas already has Water Data for Texas (TWDB): partly crowded |
| 8 | **Columbia FCRPS** (NWD, BPA) | 5 | 2 | The most important system in the NW, but DART, NWD Dataquery, BPA and many consultants already cover it, and the operations (spill, BiOp, power) are far more complex |
| 9 | **Reclamation: Colorado River (RISE)** | 5 | 2 | Very high attention, but a different data model (RISE, not CWMS), a crowded field, and the Western Water Data Hub already normalizes RISE |
| 10 | **TVA** | 3 | 1 | No public API; lake-level pages and an app only. Scraping is fragile and against the spirit of the project |

**Recommendation:** use the cheapest step (Rogue, rank 3) to prove that the code is truly multi-basin, then go to a
high-value basin (ACF or the Missouri) with a partner. Only offer the generic tiers there. Do not hand-build
legal-rule modules for a basin without a local partner who knows them.

---

## 6. What would make it worth sharing, and the risks

### Worth sharing
- **Validation first.**
  - The as-issued backtest (WY2015–2026) is honest, and it already admits a loss on floods (312 vs 177 flood days).
  - The **shadow season** (winter 2026–27, NWPS archived since 17 Dec 2026) is the real test.
  - Publish it whatever the result. A tool that publishes its own losses earns trust.
- **Documented methods**: one methods page per derived product (governing target, routing, staleness rules, scoring),
  versioned, with check.js as the executable specification.
- **Reliability**:
  - a public status JSON (`generated`, newest observation, age per feed);
  - an uptime target stated honestly ("best effort; GitHub Actions schedule can slip 5–30 min");
  - no SLA promises.
- **Citable datasets**: deposit the as-issued archive and the backtest on HydroShare or Zenodo with a DOI.
- **Partnerships** (each only with the owner's approval):
  - CW3E FIRO's Willamette steering committee: the shadow season is directly relevant evidence; WRDA 2024 §1162 asks
    USACE to use FIRO in manual updates;
  - OSU / UO water resources groups and CIROH;
  - watershed councils (North Santiam, McKenzie);
  - the Western Water Data Hub team, as a possible *upstream* for raw data or a consumer of the derived layer.
- **Funding paths** (better than paid tiers):
  - Reclamation WaterSMART Applied Science (it funded the Western Water Data Hub);
  - CIROH;
  - Oregon OWEB / OWRD;
  - Lincoln Institute / Internet of Water;
  - small foundation grants for civic data.
- **Running costs** stay near zero through phase 2 (Pages + a free Worker tier + Actions minutes in a public repo).

### Risks
| Risk | Severity | Mitigation |
|---|---|---|
| **Liability for "operational advice"**: someone acts on the suggested schedule or a routed arrival time during a flood | High | Label schedule and routing as *simulations*; tell users to defer to NWS and USACE in every response; do not expose the schedule as a "recommended release" tool; no flood-safety alerts marketed as warnings |
| **Taking sides in live litigation** (NEDC injunction; Salem / Marion County v. USACE; Ninth Circuit appeal) | High | Neutral vocabulary ("vs published target", "simulation scorecard") rather than "beats USACE"; publish the method and code; serve both sides equally; never offer the scorecard as expert evidence without the owner deciding |
| **Agency relationships**: the owner does not want USACE contacted without approval | Medium | No outreach to USACE or NWRFC by any session; the NWRFC archive request in the existing report stays the owner's call |
| **Data terms** | Medium | Federal data (USGS, USACE, NOAA) is public domain. **Open-Meteo's free API is non-commercial only** (CC BY 4.0 data, attribution required); any paid tier means switching to NWS / GEFS / HRRR or buying an Open-Meteo plan |
| **Upstream changes**: USGS legacy shutdown (Feb 2027), CWMS series renames, CBT feed stalls | Medium | Already on the new USGS API; check.js live mode; staleness flags in every response |
| **Single maintainer / bus factor** | Medium | Open-source, methods docs, CONTRIBUTING.md, the check suite |
| **Repo growth from data commits** | Medium (rising) | Move to R2 or a data branch (recommendation 4) |
| **Over-reach**: national ambitions dilute the Willamette product | Medium | Gate each phase on the previous one's usage and validation |

---

## 7. Phased roadmap

Efforts assume Claude sessions directed by the owner. They are calendar estimates for one part-time owner plus
sessions, not staffing plans.

### Phase 0: groundwork (1 week)
1. `docs/api.md`: list the public JSON files as **v0 contracts** (glance.json, forecast/controlpoints.json,
   schedule/latest.json, alerts state, routing/params.json, ref/levels), with a JSON Schema for each, plus schema
   checks in check.js.
2. Add `provenance` and `disclaimer` keys to glance.json, and a `/api/v0/index.json`.
3. **CWMS office probe** (one throwaway workflow, as described in CLAUDE.md):
   - list `/offices`;
   - for each office, count locations and time series with data in the last 7 days;
   - check whether location levels and ratings exist.

   This turns §5 from judgment into evidence. Owner approves the run.
4. Decide the framing: "simulation scorecard", disclaimers.

### Phase 1: MCP MVP (1–2 weeks)
- `mcp/` package with 7 tools:
  - `list_projects`
  - `get_reservoir_status`
  - `get_governing_target`
  - `get_river_conditions`
  - `route_release_to_gauge`
  - `check_alerts`
  - `get_issued_forecast_at`
- Reuse js/ modules (they already export to Node).
- Ship as an npm stdio package plus a Cloudflare Worker (stateless).
- Tests in check.js against fixtures.
- List it in the MCP registry. A short "ask Claude about the Willamette" demo page.
- **Success metric**: the owner uses it daily, plus a handful of outside users.

### Phase 2: Willamette-complete (4–8 weeks, overlapping the shadow season)
- Add the remaining tools:
  - `forecast_inflow`
  - `get_schedule` (labelled)
  - `scorecard_vs_operator`
  - `get_history`
  - `explain`
- Methods pages for each product, and a public status endpoint.
- Publish the **shadow-season results** (spring 2027) and deposit the datasets with a DOI.
- Move the data to R2 or a data branch.
- Optional, owner-approved: share with CW3E FIRO, OSU and a watershed council.

### Phase 3: second basin, generic tier (6–12 weeks)
- Refactor: move the project tables out of js/data.js into per-basin JSON configs. The schedule stays Willamette-only.
- Generic tier, starting with the Rogue as the proof:
  - status;
  - CWMS-level targets;
  - ratings;
  - auto-fitted routing;
  - alerts;
  - NWPS / HEFS archive.
- Then ACF or the Missouri, ideally with a local partner.

### Phase 4: national framework (6–12 months; only with a grant or partner)
- The generic tier for every public CWMS office.
- Per-office quirk registries (staleness, empty series), learned automatically from probes.
- A national "reservoirs vs plan" map.
- Deep-basin modules only where a partner maintains the rules.

### First concrete steps (next two weeks)
1. Owner: approve the framing and the CWMS office probe.
2. Data session: v0 schemas and provenance keys; run the probe and save the results.
3. Data or ui session: scaffold `mcp/` with the first three tools over glance.json; deploy the Worker.
4. Coordinator: add these items to docs/BACKLOG.md; keep the shadow season the top priority.

---

## 8. What is NOT worth doing
- Re-serving raw USGS, CWMS, NWS or weather data as "our API". Others do it better, and some at agency scale.
- Competing on inflow forecast skill with NWRFC / HEFS or commercial ML vendors.
- Paid tiers or API keys before there are users: the revenue would be tiny, and it would add terms-of-use work
  (Open-Meteo) and liability.
- Scraping TVA or other systems without public APIs.
- Hand-encoding legal operating rules for basins nobody local helps maintain.
- Marketing the schedule as better than USACE before the shadow season says so, and then only for the parts that win.

---

## Sources
- USGS WaterServices decommission and new APIs: [waterdata.usgs.gov/blog/api-waterservices-decom](https://waterdata.usgs.gov/blog/api-waterservices-decom),
  [usgs.gov/tools/usgs-water-data-apis](https://www.usgs.gov/tools/usgs-water-data-apis), [api v1 release](https://waterdata.usgs.gov/blog/api-v1-release/)
- CWMS Data API and clients: [cwms-data-api.readthedocs.io (Python)](https://cwms-data-api.readthedocs.io/prod/libraries/python.html), [cwms-python on PyPI](https://pypi.org/project/cwms-python),
  [CWMS naming (office codes)](https://cwms-database.readthedocs.io/en/latest/naming.html), [HEC JS client](https://github.com/HydrologicEngineeringCenter/cwms-data-api-client-javascript)
- Western Water Data Hub / Access2Water: [api.wwdh.internetofwater.app](https://api.wwdh.internetofwater.app/), [usace-edr collection](https://api.wwdh.internetofwater.app/collections/usace-edr?f=html),
  [FOSS4G-NA 2025 talk](https://talks.osgeo.org/foss4g-na-2025/talk/KHG9XZ/), [Duke Nicholas Institute: data service for USACE reservoirs](https://nicholasinstitute.duke.edu/content/creating-data-service-us-army-corps-engineers-reservoirs)
- Reclamation RISE: [data.usbr.gov](https://data.usbr.gov/), [RISE API](https://data.usbr.gov/rise-api)
- NOAA: [NWPS / OWP data services](https://water.noaa.gov/about/api), [HEFS API notice](https://www.weather.gov/media/notification/pdf_2025/pns24-77_updated_exp_hefs_api.pdf), [HEFS](https://water.noaa.gov/about/hefs),
  [NWM retrospective on AWS](https://registry.opendata.aws/nwm-archive/), [National Water Model](https://water.noaa.gov/about/nwm)
- Columbia: [DART](https://www.cbr.washington.edu/dart), [DART metadata (CROHMS DQ2 source)](https://www.cbr.washington.edu/node/2101), [CROHMS water control data](https://crohms.olav.com/WaterControlData.html)
- Commercial: [Upstream Tech HydroForecast](https://upstream.tech/hydroforecast), [Reclamation and HydroForecast](https://upstream.tech/posts/usbr-and-hydroforecast-pioneering-ai-in-water-and-hydropower-management)
- Water MCP servers: [usgs-mcp](https://pypi.org/project/usgs-mcp), [@cyanheads/usgs-water-mcp-server](https://www.jsdelivr.com/package/npm/@cyanheads/usgs-water-mcp-server),
  [@pondlog/mcp-usgs](https://socket.dev/npm/package/@pondlog/mcp-usgs), [River Level MCP](https://mcpservers.org/servers/theluckystrike/river-level-mcp), [GageLink](https://socket.dev/pypi/package/gagelink)
- CUAHSI: [HydroShare](https://cuahsi.org/data-services/hydroshare), [WaterOneFlow](https://his.cuahsi.org/wofws.html)
- FIRO and CIROH: [CW3E FIRO](https://cw3e.ucsd.edu/firo/), [FIRO Willamette Valley System](https://cw3e.ucsd.edu/firo_willamette), [FIRO screening process](https://cw3e.ucsd.edu/firo_screening_process),
  [FIRO 2026 WSWC update](https://westernstateswater.org/wp-content/uploads/2026/06/FIRO-2026-7-WSWC-Update.pdf), [CIROH FY25 research priorities](https://www.uvm.edu/d10-files/documents/2026-04/CIROH-FY25-Research-Priorities.pdf)
- Willamette litigation and BiOp: [NEDC v. USACE order (Justia)](https://law.justia.com/cases/federal/district-courts/oregon/ordce/3:2018cv00437/135786/212/),
  [OPB 2021 injunction](https://opb.org/article/2021/09/02/salmon-steelhead-willamette-endangered-spill-drawdown), [Columbia Basin Bulletin: final order](https://columbiabasinbulletin.org/judge-issue-final-order-for-operations-at-corps-willamette-valley-dams-to-aid-esa-salmon-steelhead-deep-drawdowns-spill/),
  [NMFS 2024 Willamette Valley System BiOp](https://www.fisheries.noaa.gov/s3//2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf), [NOAA Willamette BiOp page](https://www.fisheries.noaa.gov/west-coast/endangered-species-conservation/willamette-river-biological-opinion)
- Salem / Marion County v. USACE (2026): [KPTV](https://www.kptv.com/2026/07/09/city-salem-sues-pause-army-corps-plan-drain-detroit-lake/), [OPB 5 Nov 2026](https://www.opb.org/article/2026/11/05/detroit-lake-drawdown-move-forward/),
  [OPB 18 Dec 2026](https://opb.org/article/2026/12/18/detroit-reservoir-drawdown-ends), [Ninth Circuit docket 26-7451](https://dockets.justia.com/docket/circuit-courts/ca9/26-7451), [Clearinghouse case](https://clearinghouse.net/case/48355/),
  [Salem drawdown page](https://www.cityofsalem.net/community/household/water-utilities/salem-s-drinking-water/special-projects-upcoming-improvements), [Stayton drawdown page](https://www.staytonoregon.gov/page/resources_drawdown),
  [OPB 2025 Salem emergency](https://www.opb.org/article/2025/07/26/salem-drinking-water-emergency-drawdown/)
- TVA: [TVA lake levels](https://www.tva.com/Environment/Lake-Levels), [TVA Lake Info app](https://tva.com/environment/lake-levels/tva-lake-info-app)
- Hosting and terms: [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Cloudflare remote MCP](https://blog.cloudflare.com/building-ai-agents-with-mcp-authn-authz-and-durable-objects/),
  [Open-Meteo terms](https://open-meteo.com/en/terms), [Open-Meteo pricing](https://open-meteo.com/en/pricing)
- ACF data: [drought.gov: USACE ACF River Basin Data](https://drought.gov/data-maps-tools/us-army-corps-engineers-acf-river-basin-data); Kansas reservoirs (NWK / SWT): [waterhub.ku.edu](https://waterhub.ku.edu/reservoirs)
- Internal: docs/reports/schedule-vs-usace.html, docs/BACKLOG.md, CLAUDE.md in this repository.

**Not verified here:** which CWMS offices publish public data (CDA was blocked from this sandbox; see the Phase 0
probe); the exact Missouri and ACF series coverage; Cloudflare's paid-plan base price.
