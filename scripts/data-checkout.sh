#!/usr/bin/env bash
# Put the generated data (branch `data`) at data/ for local work, tests (node check.js) and serving the site locally.
# A git worktree, so data/ is the data branch itself: running the script again refreshes it. Run from the repository root.
set -eu
if [ -e data/.git ]; then git -C data fetch -q origin data && git -C data checkout -q --detach origin/data && echo "data/ updated"; exit 0; fi
if [ -d data ] && [ -n "$(ls -A data 2>/dev/null)" ]; then echo "data/ exists and is not the data branch: move it away first" >&2; exit 1; fi
git fetch -q origin data
git worktree add -q --detach data origin/data
echo "data/ = branch data @ $(git -C data rev-parse --short HEAD)"
