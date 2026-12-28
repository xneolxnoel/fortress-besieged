# AI match tooling

Not part of the app or the build. Everything runs with `vite-node` from the repo root.

## Tools

    bench/run.sh <specA> <specB> <pairs-per-proc> <procs>     # parallel match, prints totals
    printf '%s\n' "specA|specB|pairs" ... | bench/batch.sh    # several matches → bench/results.log
    bench/verbose.sh <outdir> <specA> <specB> <pairs> <firstSeed> <procs>   # full move logs
    node_modules/.bin/vite-node bench/analyze.ts -- "<moves>" <n> <depth>   # score root moves
    SHOW=1 node_modules/.bin/vite-node bench/show.ts -- "<moves>" [n]       # draw the board
    node_modules/.bin/vite-node bench/check.ts                # generator/hash vs rules engine
    node_modules/.bin/vite-node bench/speed.ts                # depth/timing + one self-play game

A bot spec is `ai:` followed by any of
`ms=300,depth=32,fw=99,def=1,thr=2,lmr=3,wait=2,w1=250,w10=100,tempo=50`
(`w1`/`w10` = value of the first/tenth wall in hand, `wait` = `maxWaits`, -1 turns that rule off).
Example: `bench/run.sh ai:ms=100 ai:ms=100,w1=200,w10=120 6 8`.

Each opening is 2 or 4 random plies and is played twice with colours swapped. Bots are timed, so
do not run more processes than cores, and expect ±5 games per 100 of noise between runs.

**Self-play alone is not enough to tune the evaluation** (see the results below). The AI that
this engine replaced — a shallow search that held on to its walls — exposed a weakness that no
match between versions of the new engine showed. It is no longer in the tree; it is `src/ai/` at
commit `1a9bb61` if a sparring partner of a different style is needed again.

## Results (10-core arm64, Dec 2026)

New engine vs the previous AI (previous AI at 300 ms/move with its Hard settings, new engine at
150 ms/move):

| New engine | Score |
| --- | --- |
| first version (walls 150→80), equal 300 ms | 37–11 |
| + walls that slow both sides (false forced-win fix) | 92–14, 66–22 (two runs) |
| + no-marking-time rule | 73–17, 70–20 |
| walls 250→150 | 88–2 |
| walls 200→200 | 86–4 |
| walls 200→120 | 85–5 |
| **walls 250→100 (shipped)** | **85–5** |
| walls 300→50 | 81–9 |
| walls 300→250 | 82–8 |

Head-to-head between wall settings at 100 ms/move (108 games each): 150→80 beat 200→200 72–36 and
250→150 69–39 and 300→50 60–48; 250→100 beat 150→80 60–48, 250→150 67–41 and 200→120 57–51.
So 150→80 looked best in self-play while being clearly the worst against the old AI.

Levels as shipped vs the old levels at their real settings:

| Match | Score |
| --- | --- |
| new Easy (depth 2) vs old Easy | 52–56 |
| new Normal (depth 4, ~6 ms/move) vs old Normal (2 s/move) | 28–8 |
| new Normal vs old Hard (4 s/move) | 19–17 |
| new Hard (3 s/move, used ~1.5 s) vs old Hard (4 s/move) | 14–4 (18 games only) |
