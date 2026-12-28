import { initialState, applyMove, type GameState } from '../src/engine'
import { Searcher } from '../src/ai/search'
import { decodeMove } from '../src/ai/position'
import { moveToNotation } from '../src/engine'
const s = new Searcher()
let st: GameState = initialState()
for (const d of [2, 4, 6, 8]) {
  const t = performance.now()
  const r = s.think(st, { maxDepth: d, timeMs: Infinity, randomize: false })
  console.log('start depth', d, moveToNotation(decodeMove(r.move, st.turn)), 'score', r.score, 'nodes', r.nodes, (performance.now() - t).toFixed(0) + 'ms')
}
// self-play a game at 300ms to see depths
const p = new Searcher()
let n = 0
while (st.status === 'playing' && n < 200) {
  const r = p.think(st, { maxDepth: 32, timeMs: 300 })
  const m = decodeMove(r.move, st.turn)
  process.stdout.write(`${moveToNotation(m)}(${r.depth}/${r.score}) `)
  st = applyMove(st, m)
  n++
}
console.log('\n', st.status, n, 'plies')
