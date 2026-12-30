# Ramp-rate audit, Dec 2025 – Dec 2026: findings to check

**What this is.** A screen of the hourly record for hours when a dam's release changed faster than the published ramp
limits (`js/ramps.js`: the 2025 WFOP tables before 23 Feb 2026, the 2026 tables after, and SEIS App. A Tables 2-15 – 2-17).
These are **findings to check, not determinations**. The limits apply to normal operation; flood-risk operations and
emergencies allow faster changes. The data are provisional, and hourly values hide the exact timing of a gate change.
Dams: HCR, DEX, FAL, COT, DOR, CGR, BLU, FRN (Santiam excluded at the owner's request; LOP is unrestricted into Dexter).

**Data.**
- Release and inflow: USACE CWMS hourly values, 2025-12-01 – 2026-12-01 (`data/alerts/year-fixture.json.gz`).
- Gage height: USGS hourly means of the 15-minute values at each rule's gage (`data/usgs-hourly/ramp-<year>.json.gz`).
- Fern Ridge has no rated gage below the dam, so the SEIS cfs decrements are used.

**Method.**
- **cfs/hr and %/hr limits:** tested on the hourly release. Exceeded when the change > limit × 1.10 + 10 cfs.
- **ft/hr limits:** tested on the gage height. Exceeded when the change > limit + 0.02 ft, and only when the release itself
  moved the same way (≥ 5 % and ≥ 20 cfs over 2 h). A tributary rise below the dam is not counted against the dam.
- **Daily caps (low-flow regime):**
  - a gage fall > the cap + 0.05 ft (lesser of 1 ft or 50 %; Dexter 0.5 ft);
  - a release fall > 55 % in 24 h;
  - the up-caps where published (Dexter 0.5 ft / day; Hills Creek 0.5 ft / day under the 2025 WFOP).
- **Day / night:** by sunrise / sunset. From 1 January to 31 March the night rate applies all day; these hours are
  labelled "day (night rate, 1 Jan – 31 Mar)".
- **Glitches:** one-hour spikes that jump away and back are dropped.
- **Events:** consecutive exceeding hours of the same test and direction; daily caps count once per Pacific day.
- **Flood risk, labelled and kept apart:**
  - *storm*: release and inflow both at or above the rule's high-flow threshold within the previous 24 h;
  - *evacuation*: pool more than 1 ft above its rule curve (Dexter: Lookout Point's pool and curve).

## Summary (events outside flood-risk periods)

| Dam | Hourly events | Hours | Up / down | Daily-cap days | Storm (excluded) | Evacuation (excluded) |
|---|---|---|---|---|---|---|
| HCR | 14 | 18 | 1 / 13 | 2 | 3 | 7 |
| DEX | 11 | 13 | 7 / 4 | 4 | 0 | 1 |
| FAL | 4 | 4 | 0 / 4 | 8 | 6 | 3 |
| COT | 3 | 3 | 0 / 3 | 1 | 4 | 5 |
| DOR | 0 | 0 | 0 / 0 | 3 | 8 | 7 |
| CGR | 3 | 3 | 1 / 2 | 0 | 0 | 1 |
| BLU | 5 | 9 | 0 / 5 | 10 | 11 | 1 |
| FRN | 16 | 18 | 0 / 16 | 10 | 22 | 2 |

## Largest cases (outside flood-risk periods; times PT)

| Dam | When | Change | Rate vs limit | Basis |
|---|---|---|---|---|
| HCR | 2025-12-06 18:00 | release 877 → 529 cfs | 0.37 vs 0.1 ft/hr (3.7×) | night, low flow, WFOP 2025 MFW-2 / SEIS |
| HCR | 2026-02-27 13:00 | 814 → 498 cfs | 0.33 vs 0.1 ft/hr (3.3×) | day under the Jan–Mar night rate, WFOP 2026 MFW-2 |
| DEX | 2026-08-14 02:00 | 1,908 → 1,614 cfs | 0.22 vs 0.1 ft/hr (2.2×) | night, low flow, WFOP 2026 MFW-4 |
| FAL | 2026-01-31 06:00 | 160 → 78 cfs | 82 vs 50 cfs/hr (1.6×) | night, low flow, WFOP 2025 MFW-3 |
| COT | 2026-01-11 13:00 | 526 → 378 cfs | 0.27 vs 0.1 ft/hr (2.7×) | Jan–Mar night rate, SEIS |
| CGR | 2026-09-29 16:00 | 584 → 370 cfs | 0.35 vs 0.2 ft/hr (1.75×) | day, low flow, WFOP 2026 MCK-2 |
| BLU | 2026-06-24 09:00 | 88 → 11 cfs | 0.44 vs 0.2 ft/hr (2.2×) | day, low flow, WFOP 2026 MCK-3 (check the 11 cfs reading) |
| FRN | 2026-01-31 05:00 | 131 → 38 cfs | 51 vs 20 cfs/hr (2.6×) | night, SEIS decrements |
| FRN | 2026-10-13 09:00 | 222 → 82 cfs | 140 vs 60 cfs/hr (2.3×) | day, SEIS decrements |

## Caveats

- **Step-like reporting.** Hourly CWMS release values are the last report at or before the hour. A change spread over
  2 hours can appear as one step, so some single-hour cfs/hr findings may be reporting artifacts. Check them against the
  15-minute gage record.
- **Gage tests come from hourly means** of 15-minute data; peaks within the hour are smoothed.
- **Flood-risk labels are approximate.** NWPS flood categories were not archived for the whole year. Releases above the
  high-flow threshold also have their own, faster limits; those are tested in their regime.
- **Daily caps** count days; a long drawdown can repeat on consecutive days.

All events, including the flood-risk ones: `data/analysis/ramp-violations-2026.csv` (columns dam, test, direction,
start / end / worst time PT, from / to cfs, worst rate, limit, unit, ratio, day / night, regime, flood_risk, rule).
Reproduce with `node scripts/ramp-audit.js`.
