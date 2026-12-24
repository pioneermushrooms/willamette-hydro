# Which USACE offices publish public CWMS data (probe, 2026-12-23)

Three throwaway probe workflows were run against the CWMS Data API (`cwms-data.usace.army.mil/cwms-data/`) on
2026-12-23. This saves the results for the expansion question in `docs/reports/platform-exploration.md` §5 and §7.

## Method
- `/offices?has-data=true`: 34 offices.
- Per office: the time-series catalog (up to 5,000 entries, with extents) and the location count. Do location
  levels and ratings exist?
- Then real value reads of three observed series per office (the freshest by catalog, the 10th and the 33rd
  percentile), over the last 10 days.

**Catalog extents are unreliable.** Many series show a "latest-time" of 2026-09-14 but return current data, and
some recent-looking ones return nothing. Only value reads tell whether a series is public.

## Results
- **Live values on 2026-12-22/23 from 32 of 34 offices.** None from **NWD** and **NWO**: Missouri basin data is
  published under **NWDM**.
- Catalog size (time series / locations):
  - large: NWDP 31.7k / 6.8k; SWT 12k / 3.5k; LRL 7.5k; NWDM 4.8k / 12.5k; MVS 4.3k; NAE 4.3k; LRD 3.8k; LRP 3.8k; SWL 3.2k;
  - small: SPK 1.3k; SPL 1.2k; SAM 1.9k; LRN 1.0k; MVK 1.3k.
- Location levels exist at every office except NWD. Ratings exist at every office except LRE and NWD.
- Examples of live reads:
  - SPK: Black Butte and Lake Sonoma hourly reservoir inflow.
  - SAM: Allatoona, Buford, Harris.
  - LRN: Barkley pool.
  - SWT: 15-min flows.
  - MVK: Enid Lake, Vicksburg.
  - LRH / LRL: lakes and 15-min flows.
  - SAS: Hartwell, Russell, Thurmond daily pool.
  - SAJ: Okeechobee, Kissimmee.
  - NWDM: STON inflow, MDNE stage.
- Several offices publish their own forecast series (NCRFC, OHRFC, MARFC). Some of these are readable, unlike
  NWDP's NWRFC `RFC-FCST` series, which are listed but return no values.

## The Rogue (NWDP), checked in detail
- **Public:**
  - Lost Creek (LOS) and Applegate (APP): pool `Elev-Forebay.Inst.0.0.MIXED-REV`, inflow
    `Flow-In.Ave.15Minutes.6Hours.MIXED-COMPUTED-REV`, outflow `Flow-Out.Inst.0.0.MIXED-COMPUTED-REV`, storage
    `Stor.Inst.0.0.MIXED-COMPUTED-REV`, rule curve `Elev-RuleCurve.Inst.~1Day.0.CENWP-CALC`.
  - Location levels and elevation–storage ratings.
- **Empty to the public:** every CBT series, dam water temperature, the CWMS copies of the river gauges, and the
  daily-inflow history. There is no TDG series.
- USGS (flow, stage, temperature) and NWPS (forecasts, flood categories) cover the river gauges. The Rogue was added
  as the second basin on this basis (`js/basins/rogue.js`).
