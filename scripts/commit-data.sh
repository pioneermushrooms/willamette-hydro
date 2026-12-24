#!/usr/bin/env bash
# Commit generated data to the data branch (docs/data-branch.md). Run from the repository root in a workflow whose
# job checked the data branch out at data/ (actions/checkout with ref: data, path: data).
#   bash scripts/commit-data.sh "<commit message>" data/<path> [data/<path> …]
# On main the commit goes to the branch `data`; on any other ref (a test run) to `data-<ref>`, so tests never touch the
# live data. Newer generated files win a rebase conflict. Exits 0 when nothing changed.
set -u
msg="$1"; shift
target=data
if [ "${GITHUB_REF_NAME:-main}" != "main" ]; then target="data-$(echo "${GITHUB_REF_NAME}" | tr '/' '-')"; fi
cd data || { echo "commit-data: no data/ checkout" >&2; exit 1; }
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
paths=()
for p in "$@"; do p="${p#data/}"; if [ -e "$p" ] || git ls-files --error-unmatch -- "$p" >/dev/null 2>&1; then paths+=("$p"); fi; done
if [ ${#paths[@]} -eq 0 ]; then echo "commit-data: nothing to commit"; exit 0; fi
git add -A -- "${paths[@]}"
if git diff --cached --quiet; then echo "commit-data: no changes"; exit 0; fi
git commit -q -m "$msg"
for i in 1 2 3 4; do
  if [ "$target" = data ] || git ls-remote --exit-code --heads origin "$target" >/dev/null 2>&1; then
    git pull -q --rebase -X theirs origin "$target" && git push -q origin "HEAD:refs/heads/$target" && { echo "commit-data: pushed to $target"; exit 0; }
  else
    git push -q origin "HEAD:refs/heads/$target" && { echo "commit-data: pushed to new $target"; exit 0; }
  fi
  sleep $((5 * i))
done
echo "commit-data: push to $target failed" >&2
exit 1
