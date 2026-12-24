#!/usr/bin/env bash
# One-time, when the data-branch change lands on main (.github/workflows/data-sync.yml): copy the newest generated
# files from main's last first-parent commit that still had data/ into the data/ checkout of the branch `data`, for
# every file the data branch has not changed since it was created (so newer bot writes there win). Then commit.
set -eu
src=""
for c in $(git rev-list --first-parent HEAD); do if git cat-file -e "$c:data/glance.json" 2>/dev/null; then src=$c; break; fi; done
[ -n "$src" ] || { echo "no commit with data/ on main"; exit 1; }
base=$(git -C data rev-list --max-parents=0 HEAD | tail -1)
echo "main snapshot $src, data branch base $base"
git ls-tree -r --name-only "$src" -- data | while read -r f; do
  rel=${f#data/}
  cur=$(git -C data rev-parse -q --verify "HEAD:$rel" 2>/dev/null || echo none)
  was=$(git -C data rev-parse -q --verify "$base:$rel" 2>/dev/null || echo none)
  new=$(git rev-parse "$src:$f")
  if [ "$cur" = "$was" ] && [ "$cur" != "$new" ]; then mkdir -p "data/$(dirname "$rel")"; git show "$src:$f" > "data/$rel"; echo "sync $rel"; fi
done
bash scripts/commit-data.sh "Data cutover - newest files from main" data/.
