#!/bin/bash
# Temporary probe: page numbers of the cited tables in each source PDF.
set -u
W=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/final
declare -A U=(
  [biop24]="https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf"
  [seisA]="https://www.bpa.gov/-/media/Aep/efw/nepa/active/willamette-valley-system-eis/final-supp/WVS_Final_SEIS_Appendix-A.pdf"
  [wbr]="https://www.oregon.gov/owrd/WRDReports/report%20(final%20Dec%202019).pdf"
  [wfop1]="$W/2025%20WFOP%20Chapter%201%20Overview.pdf"
  [wfopNS]="$W/2025%20WFOP%20Chapter%202%20North%20Santiam.pdf"
  [wfopSS]="$W/2025%20WFOP%20Chapter%203%20South%20Santiam.pdf"
  [wfopMCK]="$W/2025%20WFOP%20Chapter%204%20McKenzie.pdf"
  [wfopMFW]="$W/2025%20WFOP%20Chapter%205%20MF%20Willamette.pdf"
)
for k in "${!U[@]}"; do
  code=$(curl -sL -A 'Mozilla/5.0' -o /tmp/$k.pdf -w '%{http_code} %{content_type}' "${U[$k]}")
  n=$(pdfinfo /tmp/$k.pdf 2>/dev/null | awk '/^Pages/{print $2}')
  echo "DOC $k $code pages=$n"
  for ((p=1; p<=${n:-0}; p++)); do
    pdftotext -f $p -l $p -layout /tmp/$k.pdf - 2>/dev/null | grep -oE "Table (2\.3-[0-9]+|2-1[0-9]|MFW-[0-9]|MCK-[0-9]|SS-[0-9]|NS-[0-9]|[A-Z]+-[0-9]+)[^a-z]{0,3}[A-Za-z ,()–-]{0,60}" | sed "s/^/  p$p: /" | head -6
  done | grep -E "2\.3-3|2\.3-5|2\.3-[0-9]|2-1[2-7]|MFW-[2-4]|MCK-[23]|SS-3|NS-3|navigation|House Doc" | head -60
done
pdftotext -layout /tmp/wbr.pdf - | grep -n -i "house document 531\|navigation" | head -8
