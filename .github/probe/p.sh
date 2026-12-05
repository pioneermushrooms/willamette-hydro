#!/bin/bash
B=https://public.crohms.org/tmt/documents/FPOM/2010/Willamette_Coordination/WFOP/2026/final
for ch in "2%20North%20Santiam" "3%20South%20Santiam" "4%20McKenzie" "5%20MF%20Willamette" "1%20Overview"; do
  curl -sL -A 'Mozilla/5.0' -o /tmp/c.pdf "$B/2026%20WFOP%20Chapter%20$ch.pdf"; pdftotext /tmp/c.pdf /tmp/c.txt
  echo "######## $ch"
  grep -n -i -E "minimum flow|insufficient|deficit|abundant|adequate|water year|BiOp flow|flow objective|tributary minimum|Table 2\.3-5|90%|rule curve storage" /tmp/c.txt | cut -c1-220 | head -40
done
