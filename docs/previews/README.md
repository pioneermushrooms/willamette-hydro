# Previews

## Calculator redesign + "Level at a time" (branch `claude/ui-calc-whatif`, for review)

Mocked data: Lookout Point at 830.4 ft, 2,400 cfs out, 1,900 cfs in, falling rule curve.

### Before → after (the planner)

| | Desktop (1280 px) | Phone (390 px) |
|---|---|---|
| Before | ![](calc-before-planner-desktop.png) | ![](calc-before-planner-phone.png) |
| After | ![](calc-after-planner-desktop.png) | ![](calc-after-planner-phone.png) |

### After: the other two calculators

| | Desktop | Phone |
|---|---|---|
| Level at a time (what-if, with the question picker) | ![](calc-after-whatif-desktop.png) | ![](calc-after-whatif-phone.png) |
| Volume / flow / time | ![](calc-after-volume-desktop.png) | ![](calc-after-volume-phone.png) |

- **Question picker:** "Level at a time" · "Hit a target by a time" · "Volume / flow / time". One calculator is shown
  at a time, and the page remembers your choice.
- **Grouped rows:** fields are laid out as Start · Target / At · Flows / Inflow · Limits. Inputs are sized to what
  goes in them (about 9 characters for cfs and ft, wider for date-times). On a phone they stack two per row,
  42 px tall, with no sideways scroll.
- **More options:** ramp mode and gage, ending outflow, time step, rounding and gates are behind a collapsed
  "More options".
- **Answer first:** every result opens with one line.
  - Planner: "FEASIBLE Pool reaches 829.00 ft by Sat 11:00 · plateau 2,498 cfs", or "NOT REACHABLE … · earliest …".
  - What-if: "At Sat 11:00: 1,500 out → 831.4 ft · 2,000 → 830.2 · 2,500 → 828.9".
  - Volume / flow / time: "Takes 17.29 hr → ends Fri 04:02 · pool 830.40 → 829.78 ft".
- **Label contrast:** labels everywhere (calculator and board) now use #8a918a, 5.2:1 on the panel (WCAG AA;
  was 3.8:1).
- **Level at a time:**
  - Inputs: a start pool and time; a target time or a duration; lists of outflows and inflows.
  - Options: ramp at the published limits; inflow moving to the NWRFC forecast.
  - Output: a table of elevation, change, distance from the governing target and the crossing time; one chart.

## Expected runoff from rain and snowpack (branch `claude/ui-snow-runoff`, prototype for review, revision 2)

Mock forecasts (Playwright with mocked Open-Meteo / SNOTEL / CWMS). The pool rises use rough placeholder
ratings, so judge the look, not the numbers.

### Desktop (1280 px)

| Forecast | Basin balance (rain column) | Snow card |
|---|---|---|
| Rain-on-snow: ~2.5 in in 72 h, freezing level ~6,700 ft, snowpack on the ground | ![](snow-runoff-rain-on-snow-desktop-balance.png) | ![](snow-runoff-rain-on-snow-desktop-snowcard.png) |
| Cold and snowy: ~1.4 in, freezing level ~2,000 ft | ![](snow-runoff-cold-snowy-desktop-balance.png) | ![](snow-runoff-cold-snowy-desktop-snowcard.png) |
| Dry | ![](snow-runoff-dry-desktop-balance.png) | ![](snow-runoff-dry-desktop-snowcard.png) |

### Phone (390 px)

| Forecast | Basin balance | Snow card |
|---|---|---|
| Rain-on-snow | ![](snow-runoff-rain-on-snow-phone-balance.png) | ![](snow-runoff-rain-on-snow-phone-snowcard.png) |
| Cold and snowy | ![](snow-runoff-cold-snowy-phone-balance.png) | ![](snow-runoff-cold-snowy-phone-snowcard.png) |
| Dry | ![](snow-runoff-dry-phone-balance.png) | ![](snow-runoff-dry-phone-snowcard.png) |

- **Basin rain column:** one added line that never wraps.
  - "❄ 167k → +17 ft LOP": expected runoff in acre-feet, then the largest pool rise. ❄ means rain on snow adds melt.
  - "❄ 220k held · 5.6k": snow held · runoff, when most of it falls as snow.
  - Nothing when dry.
  - One accent colour, on the pool rise only. The tooltip has the units and every reservoir.
- **Snow card:** the badge stays the past-week trend, coloured only for "Melting". One muted line looks ahead, e.g.
  "Next 72 h · rain on snow: +1.4 in melt ≈ 3,200 af", with only the key number coloured.
- **Melt:** the USACE rain-on-snow equation, less the pack's liquid-water holding (5% of SWE). The late-Nov
  McKenzie case gives 0.85 in (observed 0.7–0.9 in).
