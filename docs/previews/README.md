# Previews

## Calculator: what-if pool level at a time (branch `claude/ui-calc-whatif`, for review)

Mocked data: Lookout Point at 830.4 ft, 1,900 cfs inflow, falling rule curve.

| Desktop (1280 px) | Phone (390 px) |
|---|---|
| ![](calc-whatif-desktop.png) | ![](calc-whatif-phone.png) |

Two inflows with the ramp option ticked (Lookout Point has no ramp limit of its own, so a step change is used, and
the page says so):

![](calc-whatif-desktop-two-inflows.png)

- Panel 3 on the Calculator page. It plans no schedule: each outflow is held, from now to the chosen time.
- Inputs:
  - start pool and start time (filled from current conditions);
  - a time, or a duration;
  - outflows and inflows as lists ("1500, 2000, 2500").
- Optional:
  - ramp from the current outflow at the dam's published limits (js/ramps.js);
  - inflow moving to the NWRFC forecast over 12 h.
- Output:
  - the answer line first;
  - then one table row per outflow × inflow: elevation, change, distance from the governing target (lower of
    rule curve and injunction / IRRM target), and when it crosses it (↑ / ↓);
  - one chart with a line per scenario and the target.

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
