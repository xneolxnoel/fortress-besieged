// Head-to-head match runner.  usage: vite-node bench/match.ts -- <specA> <specB> <pairs> <seed>
//   spec: ai:ms=300,depth=32,fw=99,def=1,thr=2,lmr=3,wait=2,w1=250,w10=100,tempo=50
//         (every key optional; "ai:" alone is the shipped engine at 300 ms/move)
// Each opening (a few random plies) is played twice with colours swapped.
import { applyMove, initialState, isTerminal, legalMoves, winner, type GameState, type Move } from '../src/engine'
import { Searcher } from '../src/ai/search'
import { decodeMove } from '../src/ai/position'
import { makeEvalParams } from '../src/ai/heuristic'

let lastInfo = ''
const V = !!process.env.VERBOSE
import { moveToNotation } from '../src/engine'
type Bot = { name: string; move: (s: GameState) => Move; depthSum: number; moves: number; timeSum: number }

function makeBot(spec: string): Bot {
  const [kind, rest = ''] = spec.split(':')
  const kv: Record<string, number> = {}
  for (const part of rest.split(',')) {
    const [k, v] = part.split('=')
    if (v !== undefined) kv[k] = Number(v)
  }
  const bot: Bot = { name: spec, move: () => { throw new Error('x') }, depthSum: 0, moves: 0, timeSum: 0 }
  if (kind !== 'ai') throw new Error(`unknown bot "${spec}" (expected ai:...)`)
  {
    const searcher = new Searcher({
      fullWidthDepth: kv.fw ?? 99,
      defensive: (kv.def ?? 1) !== 0,
      threatMin: kv.thr ?? 2,
      lmrFrom: kv.lmr ?? 3,
      maxWaits: kv.wait ?? 2,
      eval: makeEvalParams(kv.w1 ?? 250, kv.w10 ?? 100, kv.tempo ?? 50),
    })
    bot.move = (s) => {
      const r = searcher.think(s, { maxDepth: kv.depth ?? 32, timeMs: kv.ms ?? 300 })
      bot.depthSum += r.depth
      lastInfo = `${r.depth}/${r.score}`
      return decodeMove(r.move, s.turn)
    }
  }
  const inner = bot.move
  bot.move = (s) => {
    const t = performance.now()
    const m = inner(s)
    bot.timeSum += performance.now() - t
    bot.moves++
    return m
  }
  return bot
}

const [specA, specB, pairsArg, seedArg] = process.argv.slice(2).filter((a) => a !== '--')
let seed = Number(seedArg ?? 1) * 7919 + 13
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const A = makeBot(specA)
const B = makeBot(specB)
const key = (m: Move) => (m.type === 'pawn' ? `p${m.to.x},${m.to.y}` : `w${m.x},${m.y},${m.orientation}`)

function opening(): GameState {
  let s = initialState()
  const plies = 2 + 2 * Math.floor(rnd() * 2) // 2 or 4 random plies
  for (let i = 0; i < plies; i++) {
    const ms = legalMoves(s)
    const pawns = ms.filter((m) => m.type === 'pawn')
    const walls = ms.filter((m) => m.type === 'wall')
    const pool = rnd() < 0.5 ? pawns : walls
    s = applyMove(s, pool[Math.floor(rnd() * pool.length)])
  }
  return s
}

function play(start: GameState, white: Bot, black: Bot): 'white' | 'black' | null {
  let s = start
  let n = 0
  const log: string[] = start.history.map(moveToNotation)
  log.push('|')
  while (!isTerminal(s) && n < 300) {
    const bot = s.turn === 'white' ? white : black
    lastInfo = ''
    const m = bot.move(s)
    if (V) log.push(moveToNotation(m) + (lastInfo ? `(${lastInfo})` : ''))
    if (!new Set(legalMoves(s).map(key)).has(key(m))) throw new Error(`illegal move by ${bot.name}: ${key(m)}`)
    s = applyMove(s, m)
    n++
  }
  if (V) console.log(`GAME white=${white.name} black=${black.name} winner=${winner(s)} plies=${n}\n  ${log.join(' ')}`)
  return winner(s)
}

let a = 0, b = 0, d = 0
for (let p = 0; p < Number(pairsArg ?? 5); p++) {
  const start = opening()
  const r1 = play(start, A, B)
  if (r1 === 'white') a++; else if (r1 === 'black') b++; else d++
  const r2 = play(start, B, A)
  if (r2 === 'white') b++; else if (r2 === 'black') a++; else d++
}
const avg = (x: Bot) => `${(x.timeSum / Math.max(1, x.moves)).toFixed(0)}ms/move` + (x.depthSum ? ` depth ${(x.depthSum / x.moves).toFixed(1)}` : '')
console.log(`RESULT ${a} ${b} ${d} | A=${specA} (${avg(A)}) B=${specB} (${avg(B)})`)
