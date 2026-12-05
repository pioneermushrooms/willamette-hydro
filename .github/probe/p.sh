#!/bin/bash
B=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final
for ch in "2%20North%20Santiam" "3%20South%20Santiam" "4%20McKenzie" "5%20MF%20Willamette"; do
  f=/tmp/c.pdf; echo "CH $ch $(curl -sL -A 'Mozilla/5.0' -o $f -w '%{http_code} %{content_type}' "$B/2026%20WFOP%20Chapter%20$ch.pdf")"
  n=$(pdfinfo $f | awk '/^Pages/{print $2}'); for ((p=1;p<=n;p++)); do pdftotext -f $p -l $p -layout $f - | grep -oE "^ *Table (NS|SS|MCK|MFW)-[0-9]+\. (Flow Rates|Monthly)" | sed "s/^ */  p$p /"; done
done
curl -sL -A 'Mozilla/5.0' -o /tmp/b.pdf "https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf"
n=$(pdfinfo /tmp/b.pdf | awk '/^Pages/{print $2}'); for ((p=100;p<=n;p++)); do pdftotext -f $p -l $p -layout /tmp/b.pdf - | grep -qE "^ *Table 4\.1-2 +Downstream" && echo "BIOP 4.1-2 p$p"; done
