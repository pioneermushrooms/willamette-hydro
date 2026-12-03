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
