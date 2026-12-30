# Ramp-rate audit, Dec 2025 – Dec 2026 (v2): findings to check

**What this is.** A screen of the 15-minute record for times when a dam's release changed faster than the published ramp
limits (`js/ramps.js`: the 2025 WFOP tables before 23 Feb 2026, the 2026 tables after, and SEIS App. A Tables 2-15 – 2-17).
These are **findings to check, not determinations**. The limits apply to normal operation; flood-risk operations and
emergencies allow faster changes, and the data are provisional.
Dams: HCR, DEX, FAL, COT, DOR, CGR, BLU, FRN (Santiam excluded; LOP is unrestricted into Dexter). Private for now.

## What was wrong in v1

- **FRN October was a data artifact.** From 9 to 19 October 2026, USGS published no data for Long Tom nr Alvadore
  (14169000). FRN's CWMS outflow is that gage's reading, and CWMS kept posting values. Those values dip by about
  150–250 cfs every morning and recover within hours. v1 had no cross-check, so it counted the dips. v2 marks them
  *unverified: no USGS data* or *excluded: rebound*. (USGS also published nothing for that gage from 25 Sep to 1 Oct and
  from 19 to 23 Nov.)
- **Hourly "last report" values.** v1 took the last reported release at each hour mark. v2 uses every 15-minute value,
  with a 3-point median, and the change over any 60-minute window.
- **No persistence rule.** v1 counted a change that bounced back. v2 excludes a change that returns, within 2 h, to
  within 25 % of the excursion from where it started.
- **Times one hour off in summer.** v1 printed every time as UTC−8. v2 uses America/Los_Angeles, with daylight time.
- **Day / night label.** Daytime hours from 1 Jan to 31 Mar were labelled "day". They are now labelled "day (night rate)",
  which is the rate that applied. The limits used were already right.
- **Series.** v1 and v2 use the same release series the site plots: CWMS `<code>.Flow-Out.Inst.0.0.MIXED-COMPUTED-REV`.
  The trend recorder shows it as reported for spans up to 35 days and as 6-hour means beyond that. Short dips vanish in
  6-hour means.

## Data and method (v2)

- **Release:** the CWMS series above, every 15-minute value (`scripts/ramp-raw.js` → `data/analysis/ramp-raw.json.gz`).
- **Cross-check:** USGS flow (00060) and gage height (00065) at each dam's below-dam gage, as published by USGS.
  USACE's outflow is that gage reading. On the same timestamps, the median difference is 0 %, and 95 % of readings are
  within about 13 % (USGS provisional shifts).
- **Rates:** both series on a 15-minute grid with a 3-point median. The rate is the change over any 60-minute window.
- **cfs/hr and %/hr limits:** exceeded when the change > limit × 1.10 + 10 cfs.
- **ft/hr limits:** USGS gage height. Exceeded when the change > limit + 0.02 ft, and only when the release itself moved
  the same way by ≥ 5 % and ≥ 20 cfs in that hour.
- **Daily caps (low-flow regime):** hourly means 24 h apart. Exceeded on a gage fall > cap + 0.05 ft (lesser of 1 ft or
  50 %; Dexter 0.5 ft), a release fall > 55 %, or a rise above the published up-caps.
- **Status:**
  - *verified*: CWMS and USGS both exceed the limit, and the change held.
  - *unverified*: USGS published no data then, or shows a slower change.
  - *excluded*: the change bounced back within 2 h.
- **Not independent.** CWMS and USGS share one sensor, so "verified" means USGS published the same readings without
  removing them. It does not prove the gate moved.
- **Flood risk, labelled and kept apart:**
  - *storm*: release and inflow both at or above the rule's high-flow threshold within the previous 24 h;
  - *evacuation*: pool more than 1 ft above its rule curve (Dexter: Lookout Point's pool and curve).

## Summary (events; "verified" columns exclude flood-labelled events)

| Dam | Verified hourly (up / down) | Verified daily-cap | Verified, flood-labelled | Unverified | Excluded (rebound ≤ 2 h) |
|---|---|---|---|---|---|
| HCR | 34 (4 / 30) | 1 | 17 | 0 | 2 |
| DEX | 22 (10 / 12) | 3 | 1 | 0 | 0 |
| FAL | 9 (0 / 9) | 7 | 7 | 0 | 0 |
| COT | 11 (0 / 11) | 0 | 9 | 0 | 0 |
| DOR | 0 (0 / 0) | 1 | 14 | 1 | 0 |
| CGR | 11 (5 / 6) | 0 | 1 | 1 | 1 |
| BLU | 10 (0 / 10) | 7 | 18 | 0 | 0 |
| FRN | 10 (0 / 10) | 5 | 28 | 17 | 2 |

HCR's count includes a run of similar evening cuts in Jan–Feb 2026: about 80–100 cfs at 17:15, which is 0.15–0.2 ft/hr
against the 0.1 night rate.

## Largest verified cases outside flood-risk periods (times PT)

Each of the cases below was checked against the 15-minute record. Each is a clean step that held, with CWMS and USGS
matching.

| Dam | When | Release | Rate vs limit | Day / night | Rule |
|---|---|---|---|---|---|
| HCR | 2025-12-06 16:15 – 18:15 | 884 → 534 cfs | 0.59 vs 0.1 ft/hr (5.9×) | night | WFOP 2025 MFW-2; SEIS 2-15 |
| HCR | 2026-02-27 11:15 – 13:30 | 814 → 502 cfs | 0.56 vs 0.1 ft/hr (5.6×) | day (night rate) | WFOP 2026 MFW-2 |
| HCR | 2026-03-17 11:30 – 14:15 | 1,208 → 776 cfs | 0.33 vs 0.1 ft/hr (3.3×) | day (night rate) | WFOP 2026 MFW-2 |
| FRN | 2026-01-31 04:00 – 06:00 | 129 → 38 cfs | 89 vs 20 cfs/hr (4.45×) | night | SEIS App. A |
| FRN | 2025-12-14 15:00 – 16:45 | 225 → 129 cfs | 96 vs 30 cfs/hr (3.2×) | night | SEIS App. A |
| FRN | 2026-03-19 14:00 – 15:45 | 107 → 50 cfs | 59 vs 20 cfs/hr (2.95×) | day (night rate) | SEIS App. A |
| BLU | 2026-06-24 08:15 – 10:15 | 86 → 11 cfs | 0.79 vs 0.2 ft/hr (3.95×) | day | WFOP 2026 MCK-3 |
| DEX | 2026-08-14 00:45 – 02:30 | 1,908 → 1,406 cfs | 0.36 vs 0.1 ft/hr (3.6×) | night | WFOP 2026 MFW-4 |
| DEX | 2026-01-19 06:45 – 08:45 | 2,909 → 2,534 cfs | 0.24 vs 0.1 ft/hr (2.4×) | day (night rate) | WFOP 2025 MFW-4 |
| COT | 2026-01-11 11:15 – 13:00 | 526 → 378 cfs | 0.36 vs 0.1 ft/hr (3.6×) | day (night rate) | SEIS App. A |
| CGR | 2026-05-07 08:15 – 09:45 | 496 → 331 cfs | 0.48 vs 0.2 ft/hr (2.4×) | day | WFOP 2026 MCK-2 |
| FAL | 2026-01-15 09:00 – 10:45 | 568 → 455 cfs | 0.23 vs 0.1 ft/hr (2.3×) | day (night rate) | WFOP 2025 MFW-3 |

Notes on individual cases:
- **DEX 08-14:** the flow came back to about 1,800 cfs within 3 h. That could be a unit trip, which counts as an
  emergency. It falls just outside the 2-hour bounce-back rule.
- **BLU 06-24:** the flow stayed at 8–11 cfs into the next day.

## Caveats

- **Not independent.** CWMS and USGS share one sensor (see Method).
- **Flood labels are heuristics.** NWPS flood categories were not archived for the year.
- **The bounce-back rule is a judgement call.** A real cut that is reversed within 2 h is excluded.
- **Coverage.** December 2026 is not covered. Blue River and Dorena have USGS gaps for part of the year.

All events with their status: `analysis/ramp-violations-2026.csv` on the side branch `data-claude-data-ramp-audit`.
Columns: dam, status, test, direction, start / end PT, from / to cfs, worst time, CWMS and USGS rates, limit, unit,
ratio, day / night, regime, flood risk, rule, series.
Reproduce with `node scripts/ramp-raw.js` (from Actions), then `node scripts/ramp-audit.js`.
