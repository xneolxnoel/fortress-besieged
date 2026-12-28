#!/bin/bash
# usage: bench/run.sh <specA> <specB> <pairs-per-proc> <procs>
A=$1; B=$2; PAIRS=${3:-5}; PROCS=${4:-8}
cd "$(dirname "$0")/.."
S0=${SEED0:-0}
for i in $(seq $((S0+1)) $((S0+PROCS))); do
  npx --no vite-node bench/match.ts -- "$A" "$B" $PAIRS $i 2>&1 | grep -E "RESULT|rror" &
done | awk '/RESULT/{a+=$2;b+=$3;d+=$4; last=$0} /rror/{print} END{sub(/RESULT [0-9]+ [0-9]+ [0-9]+ \| /,"",last); printf "A %d - B %d (draws %d)  [%s]\n",a,b,d,last}'
wait
