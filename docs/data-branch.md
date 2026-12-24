# Generated data lives on the branch `data`

Since the data-branch change, `main` holds code only. Everything the workflows generate lives on the branch `data`:
schedules, archives, glance snapshots, forecasts, ratings, scorecards and logs. Main's history no longer grows with
every bot run; before the change, that was ~800 bot commits a week.

## How it fits together
- **Workflows** check out `main`, then the branch `data` at `data/` (`actions/checkout` with `ref: data, path: data`).
  Their scripts read and write `data/…` exactly as before. They commit through `scripts/commit-data.sh "<message>"
  data/<path> …`, which pushes to `data`. A run on any ref other than main pushes to `data-<ref>` instead, so test runs
  never touch the live data.
- **The site** is published by `.github/workflows/pages.yml`: the code from main plus `data` at `data/`, so every URL
  (`/data/glance.json` …) stays the same. It runs on every push to main and after every workflow that writes data.
  **It requires Settings → Pages → Source: "GitHub Actions"** (set once by the owner).
- **History**: `.github/workflows/data-squash.yml` replaces the data branch's history with one snapshot commit weekly.
  The files (archives, logs) stay; only their git history goes.
- **CI**: `check.yml` (tests, smoke) and `deploy-worker.yml` check out `data` at `data/` too.

## Working locally (every session)
```
scripts/data-checkout.sh        # data/ = a git worktree of the branch data (run again to refresh it)
node check.js                   # needs data/
```
`data/` is in `.gitignore` on main. To change a data file by hand (e.g. data/alerts/config.json), commit inside
`data/` and push to the branch `data`: `git -C data add … && git -C data commit … && git -C data push origin HEAD:data`.
Code branches no longer carry data, so merges no longer conflict on generated files.

## Cutover (done 2026-12-24)
- The owner switched Pages to GitHub Actions. The coordinator merged the change into main (0657660).
- A one-time sync copied main's newest generated files into `data` (f6dc413); its workflow was then removed.
- Open branches: merge main in and drop their `data/` changes (git rm -r --cached data). Commit any new data file to
  the branch `data` instead.

Main's past history (about 155 MB of old data commits) is not rewritten. Rewriting it would need a force-push to main
and a re-clone by every session.
