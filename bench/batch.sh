#!/bin/bash
# Run a list of matches one after another, appending totals to bench/results.log.
cd "$(dirname "$0")/.."
while IFS='|' read -r A B PAIRS; do
  [ -z "$A" ] && continue
  echo "$(date +%H:%M) $(bench/run.sh "$A" "$B" "$PAIRS" 9 | tail -1)" >> bench/results.log
done
