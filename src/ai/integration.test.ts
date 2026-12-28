// Full-game self-play: proves the engine + AI loop only ever emits legal moves and always
// reaches a terminal state (no illegal placements, no hangs).

import { describe, it, expect } from 'vitest'
import { chooseMove, type Difficulty } from './ai'
import { applyMove, initialState, isTerminal, legalMoves, winner, type GameState, type Move } from '../engine'

const moveKey = (m: Move): string =>
  m.type === 'pawn' ? `p${m.to.x},${m.to.y}` : `w${m.x},${m.y},${m.orientation}`

function assertLegal(state: GameState, move: Move, ply: number): void {
  const legalKeys = new Set(legalMoves(state).map(moveKey))
  if (!legalKeys.has(moveKey(move)) && state.status === 'playing') {
    throw new Error(`AI returned an illegal move on ply ${ply}: ${moveKey(move)}`)
  }
}

function play(levels: { white: Difficulty; black: Difficulty }, cap: number): GameState {
  let state = initialState()
  let n = 0
  while (!isTerminal(state) && n < cap) {
    const level = state.turn === 'white' ? levels.white : levels.black
    const move = chooseMove(state, level)
    assertLegal(state, move, n)
    state = applyMove(state, move)
    n++
  }
  return state
}

describe('AI self-play', () => {
  it('easy vs easy finishes a legal, complete game', () => {
    const final = play({ white: 'easy', black: 'easy' }, 400)
    expect(isTerminal(final)).toBe(true)
    expect(winner(final)).not.toBeNull()
  }, 30000)

  it('normal vs normal finishes a legal, complete game', () => {
    const final = play({ white: 'normal', black: 'normal' }, 400)
    expect(isTerminal(final)).toBe(true)
    expect(winner(final)).not.toBeNull()
  }, 60000)

  it('hard emits only legal moves (bounded probe)', () => {
    // Hard thinks for seconds per move, so a full game is too slow for a test. A few plies are
    // enough to exercise the timed search; the games above cover termination.
    const final = play({ white: 'hard', black: 'hard' }, 4)
    expect(final.history.length).toBe(4)
  }, 60000)
})
