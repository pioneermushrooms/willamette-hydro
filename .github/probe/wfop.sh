#!/bin/bash
# Temporary probe: 2025 vs 2026 WFOP tables (text), change logs, and BiOp temperature-table captions.
B=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP
for y in 2025 2026; do
  for ch in "1%20Overview" "2%20North%20Santiam" "3%20South%20Santiam" "4%20McKenzie" "5%20MF%20Willamette"; do
    f=/tmp/w$y-${ch:0:1}.pdf; curl -sL -A 'Mozilla/5.0' -o $f "$B/$y/final/$y%20WFOP%20Chapter%20$ch.pdf"
    pdftotext -layout $f /tmp/w$y-${ch:0:1}.txt
  done
done
for k in 1 2 3 4 5; do
  echo "=== CH$k DIFF 2025->2026"; diff <(sed 's/  */ /g' /tmp/w2025-$k.txt) <(sed 's/  */ /g' /tmp/w2026-$k.txt) | head -400
done
echo "=== CHANGES PAGE"; curl -sL -A 'Mozilla/5.0' "$B/2026/changes/2026wfop.html" | sed 's/<[^>]*>/ /g' | tr -s ' \n' | head -c 6000
echo; echo "=== BIOP"
curl -sL -A 'Mozilla/5.0' -o /tmp/b.pdf "https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf"
pdftotext -layout /tmp/b.pdf /tmp/b.txt
grep -n -E "Table [0-9.]+-[0-9]+\. .*([Tt]emperature|°)" /tmp/b.txt | head -40
grep -n -E "4\.1-2" /tmp/b.txt | head
