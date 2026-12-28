import { describe, it, expect } from 'vitest'
import { chooseMove } from './ai'
import { evalRace, evaluate, DEFAULT_EVAL, DECIDED, MATE_THRESHOLD } from './heuristic'
import { Position, decodeMove, encodeMove } from './position'
import { Searcher } from './search'
import { applyMove, createWalls, initialState, isTerminal, legalMoves, playerDistance, stateFromHistory } from '../engine'
import type { GameState, Move } from '../engine'

const moveKey = (m: Move): string =>
  m.type === 'pawn' ? `p${m.to.x},${m.to.y}` : `w${m.x},${m.y},${m.orientation}`

function isLegal(state: GameState, move: Move): boolean {
  return new Set(legalMoves(state).map(moveKey)).has(moveKey(move))
}

function fresh(white: [number, number], black: [number, number]): GameState {
  return {
    positions: { white: { x: white[0], y: white[1] }, black: { x: black[0], y: black[1] } },
    wallsLeft: { white: 10, black: 10 },
    walls: createWalls(),
    turn: 'white',
    history: [],
    status: 'playing',
  }
}

/** Build a state from a move list in the app's notation ("e2", "d3h", "c4v"). */
function fromNotation(moves: string): GameState {
  const list: Move[] = []
  moves.split(/\s+/).forEach((tok, i) => {
    const player = i % 2 === 0 ? 'white' : 'black'
    const x = tok.charCodeAt(0) - 97
    const y = Number(tok[1]) - 1
    if (tok.length === 2) list.push({ type: 'pawn', player, to: { x, y } })
    else list.push({ type: 'wall', player, x, y, orientation: tok[2] === 'h' ? 'H' : 'V' })
  })
  return stateFromHistory(list)
}

/** Deterministic pseudo-random stream so failures reproduce. */
function lcg(seed: number): () => number {
  let s = seed
  return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
}

describe('AI', () => {
  it('always returns a legal move from the starting position', () => {
    const start = initialState()
    for (const level of ['easy', 'normal', 'hard'] as const) {
      expect(isLegal(start, chooseMove(start, level))).toBe(true)
    }
  }, 15000)

  it('every level takes an immediate win, without thinking it over', () => {
    const s = fresh([4, 7], [4, 1]) // white one step from the goal
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const t = Date.now()
      const move = chooseMove(s, level)
      expect(move).toEqual({ type: 'pawn', player: 'white', to: { x: 4, y: 8 } })
      expect(Date.now() - t).toBeLessThan(500)
    }
  })

  it('hard stays within its time budget', () => {
    const s = fresh([4, 4], [4, 1])
    const start = Date.now()
    const move = chooseMove(s, 'hard')
    expect(isLegal(s, move)).toBe(true)
    expect(Date.now() - start).toBeLessThan(5000)
  }, 15000)

  it('blocks with a wall when the opponent is one step from winning', () => {
    // Black is one step from its goal edge and it is White's move: every pawn move loses on the
    // spot, so the only moves that do not lose immediately are walls across Black's last step.
    const s = fresh([4, 0], [4, 1])
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const move = chooseMove(s, level)
      expect(move.type).toBe('wall')
      const after = applyMove(s, move)
      // The wall must actually stop the step: Black can no longer reach row 0 in one move.
      const blackWinsNow = legalMoves(after).some((m) => m.type === 'pawn' && m.to.y === 0)
      expect(blackWinsNow).toBe(false)
    }
  }, 15000)

  it('sees a wall that slows both sides when nothing better stops the opponent', () => {
    // From a real game. Black (no walls left) is two steps from home; White is twelve away with
    // six walls. The wall that holds Black up here (b2h) also lengthens White's own path by as
    // much, so it "gains" nothing — and an earlier version of the search skipped such walls. It
    // then announced a forced win for Black that did not exist, and lost.
    const line =
      'f1 f9 e1 c8v e2 f8 e3 f7 e4 f6 e5 f5 e6 f4 e7 d7h f7 f7h g7 h7h f7 e6v f6 f5h g6 g5v g7 f3 ' +
      'h7 f2 f1h g4h h6 f3v i6 e2 d1h d2 c2v d3 i5 d4 c4v d5 i4 d6 i3 c6 i2 c6v h2 c5 h1 c4 g1'
    const blackToMove = fromNotation(line)
    const whiteToMove = fromNotation(line + ' c3')
    expect(playerDistance('black', whiteToMove.positions.black, whiteToMove.walls)).toBe(2)
    expect(whiteToMove.wallsLeft).toEqual({ white: 6, black: 0 })

    const forBlack = new Searcher().think(blackToMove, { maxDepth: 8, timeMs: Infinity, randomize: false })
    expect(forBlack.score).toBeLessThan(MATE_THRESHOLD) // no forced win here

    const forWhite = new Searcher().think(whiteToMove, { maxDepth: 6, timeMs: Infinity, randomize: false })
    expect(forWhite.score).toBeGreaterThan(-MATE_THRESHOLD) // and White is not lost
    const reply = decodeMove(forWhite.move, 'white')
    expect(reply.type).toBe('wall')
    const after = applyMove(whiteToMove, reply)
    expect(playerDistance('black', after.positions.black, after.walls)).toBeGreaterThan(2)
  }, 30000)

  it('does not mark time: no stepping back, and no third move that makes no progress', () => {
    // No wall has been placed, so nothing on the board has changed since White set off. White
    // has drifted sideways twice (e2 → d2 → c2) while Black walked. It may not go back to d2, and
    // having already spent two moves without getting closer, its next pawn move must advance.
    const s = fromNotation('e2 e8 d2 e7 c2 e6')
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const move = chooseMove(s, level)
      if (move.type === 'pawn') expect(move.to).toEqual({ x: 2, y: 2 }) // c3, the only step forward
    }
    // After one sideways move it may still turn towards another route, but not retrace its steps.
    const once = fromNotation('e2 e8 d2 e7')
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const move = chooseMove(once, level)
      if (move.type === 'pawn') expect(move.to).not.toEqual({ x: 4, y: 1 })
    }
  }, 30000)

  it('evaluation: walls in hand are worth something, and a wall-less race is decided by counting', () => {
    const p = DEFAULT_EVAL
    // Same race, more walls in hand → better.
    expect(evalRace(5, 5, 6, 3, p)).toBeGreaterThan(evalRace(5, 5, 3, 3, p))
    expect(evalRace(5, 5, 3, 6, p)).toBeLessThan(evalRace(5, 5, 3, 3, p))
    // The opponent is out of walls and I am clearly ahead on the move: a decided win, however
    // many walls I have left.
    expect(evalRace(4, 6, 0, 0, p)).toBeGreaterThan(DECIDED)
    // I am out of walls and clearly behind: a decided loss, even though the opponent's wall
    // count would otherwise only be worth a few steps.
    expect(evalRace(8, 4, 0, 1, p)).toBeLessThan(-DECIDED)
    // The start position is level apart from the first-move advantage.
    expect(evaluate(initialState())).toBe(p.tempo)
  })

  it('search core agrees with the rules engine: legal moves, hashing, make/unmake', () => {
    // The search runs on its own compact board (position.ts) and only tests the walls that cross
    // a shortest path for legality. If that shortcut, the incremental hash, or the jump rules ever
    // drift from the rules engine, the AI would play illegal moves or mix up positions.
    const rnd = lcg(42)
    const searcher = new Searcher()
    for (let g = 0; g < 25; g++) {
      let s = initialState()
      const pos = new Position()
      pos.load(s)
      for (let i = 0; i < 80 && !isTerminal(s); i++) {
        const legal = legalMoves(s)
        const want = legal.map(encodeMove).sort((a, b) => a - b)
        const got = searcher.legalMoves(s).sort((a, b) => a - b)
        expect(got).toEqual(want)

        // Wall-heavy random play, so the board fills up and enclosure cases actually occur.
        const walls = legal.filter((m) => m.type === 'wall')
        const pawns = legal.filter((m) => m.type === 'pawn')
        const pool = walls.length > 0 && rnd() < 0.6 ? walls : pawns
        const m = pool[Math.floor(rnd() * pool.length)]
        const code = encodeMove(m)
        expect(decodeMove(code, m.player)).toEqual(m)

        const before = [pos.hashHi, pos.hashLo]
        pos.unmake(code, pos.make(code))
        expect([pos.hashHi, pos.hashLo]).toEqual(before)

        pos.make(code)
        s = applyMove(s, m)
        if (isTerminal(s)) break // the rules engine does not pass the turn after a win
        const reloaded = new Position()
        reloaded.load(s)
        expect([pos.hashHi, pos.hashLo]).toEqual([reloaded.hashHi, reloaded.hashLo])
        expect(Array.from(pos.blocked)).toEqual(Array.from(reloaded.blocked))
      }
    }
  }, 30000)
})
