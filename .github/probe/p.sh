#!/bin/bash
B=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final
curl -sL -A 'Mozilla/5.0' -o /tmp/c.pdf "$B/2026%20WFOP%20Chapter%201%20Overview.pdf"
for p in 6 7 8; do echo "==== page $p"; pdftotext -f $p -l $p -layout /tmp/c.pdf - | sed 's/  */ /g' | grep -v "^ *$" | head -90; done
