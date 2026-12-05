#!/bin/bash
B=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP
for y in 2025 2026; do
  for ch in "2%20North%20Santiam" "3%20South%20Santiam" "4%20McKenzie" "5%20MF%20Willamette"; do
    f=/tmp/w$y-${ch:0:1}.pdf; curl -sL -A 'Mozilla/5.0' -o $f "$B/$y/final/$y%20WFOP%20Chapter%20$ch.pdf"; pdftotext -layout $f /tmp/w$y-${ch:0:1}.txt
  done
done
show() { for y in 2025 2026; do echo "##### $y $2"; awk -v pat="$2" 'index($0,pat){on=1} on{print; n++} n>=60{exit}' /tmp/w$y-$1.txt | sed 's/  */ /g' | grep -v '^ *$'; done; }
show 2 "Table NS-3. Flow"; show 2 "Table NS-4. Monthly"
show 3 "Table SS-3. Flow"
show 4 "Table MCK-2. Flow"; show 4 "Table MCK-3. Flow"; show 4 "Table MCK-4. Monthly"
show 5 "Table MFW-2. Flow Rates"; show 5 "Table MFW-3. Flow Rates"; show 5 "Table MFW-4. Flow Rates"
curl -sL -A 'Mozilla/5.0' -o /tmp/b.pdf "https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf"
n=$(pdfinfo /tmp/b.pdf | awk '/^Pages/{print $2}'); for ((p=300;p<=n;p++)); do pdftotext -f $p -l $p /tmp/b.pdf - | grep -q "^Table 4.1-2 Downstream" && echo "BIOP 4.1-2 page $p"; done
