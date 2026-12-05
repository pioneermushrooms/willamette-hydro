#!/bin/bash
B=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final
curl -sL -A 'Mozilla/5.0' -o /tmp/c.pdf "$B/2026%20WFOP%20Chapter%201%20Overview.pdf"; pdftotext -layout /tmp/c.pdf /tmp/c.txt
n=$(grep -n "1.3.2" /tmp/c.txt | head -1 | cut -d: -f1); sed -n "$((n-5)),$((n+330))p" /tmp/c.txt | sed 's/  */ /g' | grep -v "^ *$"
for p in 1 2 3 4 5 6 7 8 9 10 11 12 13; do pdftotext -f $p -l $p /tmp/c.pdf - | grep -q "Table OVE-3" && echo "OVE-3 page $p"; done
