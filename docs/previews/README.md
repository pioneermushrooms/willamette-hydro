# Previews

## Expected runoff from rain and snowpack (branch `claude/ui-snow-runoff`, prototype for review)

Mock forecasts (Playwright, mocked Open-Meteo / SNOTEL / CWMS; the pool rises use rough placeholder ratings, so
read the shape, not the numbers).

| Forecast | Basin balance (rain column) | Snow card |
|---|---|---|
| Rain-on-snow: ~2.5 in in 72 h, freezing level ~6,700 ft, snowpack on the ground | ![](snow-runoff-rain-on-snow-balance.png) | ![](snow-runoff-rain-on-snow-snowcard.png) |
| Cold and snowy: ~1.4 in, freezing level ~2,000 ft | ![](snow-runoff-cold-snowy-balance.png) | ![](snow-runoff-cold-snowy-snowcard.png) |
| Dry | ![](snow-runoff-dry-balance.png) | ![](snow-runoff-dry-snowcard.png) |

- Basin rain column: one added line, "❄ rain-on-snow · ≈173k ac-ft · +18 ft LOP" (or "❄ 220k held · ≈5.6k ac-ft"
  when most precipitation is stored as snow); the tooltip lists every reservoir (runoff, pool rise, melt, snow held).
- Snow card: the basin badge looks ahead when the next 72 h matter ("Rain-on-snow" / "Storing"), with one line of
  numbers; otherwise it keeps the past-week badge.
- Method: Sources page, "Expected runoff, next 72 h"; code js/snowmelt.js.
