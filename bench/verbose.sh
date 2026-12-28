#!/bin/bash
# usage: bench/verbose.sh <outdir> <specA> <specB> <pairs> <firstSeed> <procs>   (writes <outdir>/done when finished)
cd "$(dirname "$0")/.."
OUT=$1; mkdir -p "$OUT"; rm -f "$OUT"/*
for i in $(seq $5 $(($5 + $6 - 1))); do
  VERBOSE=1 node_modules/.bin/vite-node bench/match.ts -- "$2" "$3" $4 $i > "$OUT/$i.txt" 2>&1 &
done
wait
touch "$OUT/done"
