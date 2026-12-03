# Backlog

Shared list of ideas and open items, so they survive across Claude sessions. Read it at the start of a session;
update it when an item is done or a new idea comes up.
Format: `- [ ] item — context (area: ui | schedule | data)`. Move finished items to **Done** with the date.

## Open
- [ ] Phone notifications via ntfy for alerts (offered, not yet decided) — (area: data)
- [ ] Santiam modeling, remaining (BCL/FOS drift fixed on `claude/schedule-santiam`): DET release MAE still 658 cfs (3,445 in Dec: persistence inflow cannot see storms); DET's simulated pool runs ~10 ft below the actual pool in summer (draws for Salem) — (area: schedule)
- [ ] Backtest "min met" for DEX/BCL/FOS always uses the BiOp high level; score against the level in force (storage ≥ 90% of rule) instead — (area: schedule)
- [ ] Computed inflow is often negative in 6-h means for small or shallow pools (Fern Ridge 29% of periods, down to −538 cfs; Cottage Grove 15%; Big Cliff 9%). This comes from the source: USACE computes it from outflow + storage change, and at small pools noise in the storage change dominates. CWMS also publishes a daily series (`<P>.Flow-In.Ave.~1Day.1Day.MIXED-COMPUTED-REV`; BCL `…CBT-COMPUTED-REV`) that would smooth it for daily uses (schedule inputs, past-years inflow); the board already marks a negative value "negative as reported" — (area: schedule / data)
- [ ] Gaps in the CWMS record are at the source (probe 2026-12-03): no rows for any series 2026-06-12 21:00 → 06-14 09:00 and 06-15 07:00 → 06-16 18:00 UTC; computed inflow null 09-04 13:00 → 09-06 07:00; DOR outflow missing 11-04 → 11-09 (USGS 14155500 covers it); FRN outflow missing 09-25 → 10-01 (USGS 14169000 lacks those days too). The schedule inputs could fill CWMS outflow gaps from the below-dam USGS gage — (area: schedule)
- [ ] Delete the temporary branch `claude/schedule-santiam-cache` (backtest input cache; the session proxy cannot delete branches) — (area: coordinator)
- [ ] Confirm the 00:00 / 12:00 Pacific schedule runs keep landing on main — (area: data)
- [ ] Cloud environment that allows cwms-data.usace.army.mil and api.waterdata.usgs.gov, so sessions can test live APIs without the probe workflow (owner approves from the app) — (area: coordinator)
- [ ] Project permissions in .claude/settings.json (owner to add) — (area: coordinator)

## Done
- 2026-12-03 CWMS chunked fetch (`claude/data-cwms-chunks`): raw readings are joined (chunk ends exclusive) before the 6-hour means, so there are no repeated times (was 11 per series per year) and no 6-hour bucket split at a boundary. Affected: the 6 MO / 1 YR CWMS pool fallback, past-years inflow/outflow, runoff inflow and the schedule outflow inputs (worst day seen: LOP inflow daily mean off by 156 cfs, pool 0.08 ft). Pool rate and the live board never used it; the backtest already deduped.
- 2026-12-03 Santiam schedule fixes (`claude/schedule-santiam`, awaiting merge): local inflow above a re-regulating dam from matching 24-h periods; Green Peter covers Foster's refill; the backtest clips local inflow per day, not per hour. Backtest BCL drift 23.7 → 2.9 ft, FOS 17.0 → 2.2 ft (actual 5.1 / 2.6), DET MAE 930 → 658 cfs. Salem 75% → 64% suggested (actual 66%): the old 75% counted water the hourly clip created. `--cache FILE` / `--out FILE` replay one fetched year offline.
- 2026-12-03 Real-data schedule regression test: data/schedule/fixtures/backtest-inputs.json.gz (217 KB; one year, 13 projects, Salem/Albany; scripts/schedule-fixture.js builds it from a backtest cache), replayed in check.js over the Dec 2025 flood, May refill and Aug drawdown (~1.3 s), plus data-quality checks on the fixture.
- 2026-12-03 CI check workflow, CLAUDE.md, this backlog.
- 2026-12-03 Calculator auto-fills empty current conditions and waits for the storage table instead of failing.
- 2026-12-03 Basin-wide rain outlook column (24 h with icon, 72/96 h, past 24 h) in the basin balance card.
- 2026-12-03 Status judged against the governing (injunction/IRRM) target; rain impact scale on the board.
- 2026-12-03 Santiam projects (DET, BCL, FOS); pool ft/hr on board and trend card; "when is target reached" calculator.
