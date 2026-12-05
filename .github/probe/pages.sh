#!/bin/bash
W=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2025/final
get() { curl -sL -A 'Mozilla/5.0' -o /tmp/$1.pdf "$2"; n=$(pdfinfo /tmp/$1.pdf | awk '/^Pages/{print $2}'); for ((p=1;p<=n;p++)); do pdftotext -f $p -l $p -layout /tmp/$1.pdf - | grep -E "$3" | sed "s/^ */  $1 p$p: /" | cut -c1-110 | head -3; done; }
get biop24 "https://www.fisheries.noaa.gov/s3/2025-05/wcro-2023-00324-willamette-valley-system-20241226.pdf" "Table 4\.1-2\."
get wfopMCK "$W/2025%20WFOP%20Chapter%204%20McKenzie.pdf" "Table MCK-4\."
get wfopNS "$W/2025%20WFOP%20Chapter%202%20North%20Santiam.pdf" "Table NS-4\."
get wbr "https://www.oregon.gov/owrd/WRDReports/report%20(final%20Dec%202019).pdf" "^ *2\.10 +Navigation$|House Document 531|6,000 cfs at Salem|6,500"
