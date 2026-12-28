// Score every pawn move and the best walls in a position. usage: analyze.ts -- "<moves>" <n> <depth>
import { applyMove, legalMoves, moveToNotation } from '../src/engine'
import { Searcher } from '../src/ai/search'
import { makeEvalParams } from '../src/ai/heuristic'
import { fromMoves, render } from './show'
const args = process.argv.slice(2).filter((a) => a !== '--')
const st = fromMoves(args[0], args[1] ? Number(args[1]) : 1e9)
const depth = Number(args[2] ?? 8)
console.log(render(st))
const mk = () => new Searcher({ eval: makeEvalParams(250, 100, 50) })
const s = mk()
const rows: [string, number][] = []
for (const m of legalMoves(st)) {
  const next = applyMove(st, m)
  if (next.status !== 'playing') { rows.push([moveToNotation(m), 99999]); continue }
  // cheap prefilter for walls: shallow score first
  const r = s.think(next, { maxDepth: m.type === 'pawn' ? depth - 1 : 3, timeMs: Infinity, randomize: false })
  rows.push([moveToNotation(m) + (m.type === 'wall' ? '~' : ''), -r.score])
}
rows.sort((a, b) => b[1] - a[1])
const top = rows.filter((r) => r[0].endsWith('~')).slice(0, 6)
for (const t of top) {
  const name = t[0].slice(0, -1)
  const m = legalMoves(st).find((x) => moveToNotation(x) === name)!
  const r = s.think(applyMove(st, m), { maxDepth: depth - 1, timeMs: Infinity, randomize: false })
  t[0] = name; t[1] = -r.score
}
const out = rows.filter((r) => !r[0].endsWith('~')).sort((a, b) => b[1] - a[1])
console.log(out.map((r) => `${r[0]}:${r[1]}`).join('  '))
