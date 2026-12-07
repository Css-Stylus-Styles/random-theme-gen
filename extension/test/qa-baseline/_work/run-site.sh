#!/bin/bash
set -e
TAB=$1; NAME=$2; cd /home/bi/Code/archive/random-theme-gen/extension/test/qa-baseline/_work
for f in p1 p2 p3 p4; do /home/bi/.local/bin/browse execute --tab $TAB --code "$(cat $f.js)" --timeoutMs 180000 > /dev/null 2>&1 || echo "stage $f failed"; done
/home/bi/.local/bin/browse execute --tab $TAB --code "$(cat p5.js)" --timeoutMs 180000 > out-$NAME.json 2>&1 || true
echo "saved out-$NAME.json ($(wc -c < out-$NAME.json) bytes)"