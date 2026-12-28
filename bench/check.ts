// Consistency checks of the fast search core against the rules engine on random positions.
import { applyMove, initialState, isTerminal, legalMoves, playerDistance, type GameState, type Move } from '../src/engine'
import { Searcher } from '../src/ai/search'
import { Position, encodeMove, decodeMove } from '../src/ai/position'

let seed = 42
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const s = new Searcher()
const any = s as any
let checked = 0
for (let g = 0; g < 300; g++) {
  let st: GameState = initialState()
  const pos = new Position()
  pos.load(st)
  for (let i = 0; i < 80 && !isTerminal(st); i++) {
    const ref = legalMoves(st).map(encodeMove).sort((a, b) => a - b)
    const got = s.legalMoves(st).sort((a, b) => a - b)
    if (ref.join() !== got.join()) {
      console.log('MISMATCH game', g, 'ply', i, JSON.stringify(st.history.map(encodeMove)))
      console.log('missing', ref.filter((m) => !got.includes(m)), 'extra', got.filter((m) => !ref.includes(m)))
      process.exit(1)
    }
    // fields vs engine distance
    for (const [p, name] of [[0, 'white'], [1, 'black']] as const) {
      const d = any.fields[p][st.positions[name].y * 9 + st.positions[name].x]
      const e = playerDistance(name, st.positions[name], st.walls)
      if (d !== e) { console.log('DIST mismatch', d, e); process.exit(1) }
    }
    // biased random move: 60% wall while available
    const ms = legalMoves(st)
    const walls = ms.filter((m) => m.type === 'wall')
    const pawns = ms.filter((m) => m.type === 'pawn')
    const pool = walls.length && rnd() < 0.6 ? walls : pawns
    const m: Move = pool[Math.floor(rnd() * pool.length)]
    const code = encodeMove(m)
    // hash: incremental vs full, and make/unmake round trip
    const h0 = [pos.hashHi, pos.hashLo]
    const from = pos.make(code)
    pos.unmake(code, from)
    if (pos.hashHi !== h0[0] || pos.hashLo !== h0[1]) { console.log('UNMAKE hash'); process.exit(1) }
    pos.make(code)
    const inc = [pos.hashHi, pos.hashLo]
    st = applyMove(st, m)
    if (isTerminal(st)) break
    const fresh = new Position()
    fresh.load(st)
    if (fresh.hashHi !== inc[0] || fresh.hashLo !== inc[1]) { console.log('HASH mismatch'); process.exit(1) }
    if (fresh.blocked.join() !== pos.blocked.join()) { console.log('BLOCKED mismatch'); process.exit(1) }
    const back = decodeMove(code, m.player)
    if (JSON.stringify(back) !== JSON.stringify(m)) { console.log('CODEC mismatch'); process.exit(1) }
    checked++
  }
}
console.log('ok, positions checked:', checked)
