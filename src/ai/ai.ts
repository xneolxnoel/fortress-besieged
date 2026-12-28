// Top-level AI entry point. Maps a difficulty level to a search configuration.

import type { GameState, Move } from '../engine'
import { NO_MOVE, decodeMove } from './position'
import { Searcher, type SearchLimits } from './search'

export type Difficulty = 'easy' | 'normal' | 'hard'

export interface AiRequest {
  state: GameState
  level: Difficulty
  id: number
}

export interface AiResponse {
  id: number
  move?: Move
  error?: string
}

/**
 * Every level runs the same engine; they differ only in how far it is allowed to look.
 *   - easy:   2 plies (its move and your reply). Sound moves, no foresight. Instant.
 *   - normal: 4 plies. Sees simple wall combinations. Still instant.
 *   - hard:   as deep as it gets in ~3 seconds — usually 10 plies or more.
 * The time limits on easy and normal are only a safety net for very slow devices.
 */
export const LEVELS: Record<Difficulty, SearchLimits> = {
  easy: { maxDepth: 2, timeMs: 1000 },
  normal: { maxDepth: 4, timeMs: 1500 },
  hard: { maxDepth: 32, timeMs: 3000 },
}

// One searcher for the lifetime of the worker: its transposition table carries over from move to
// move, so work done on the previous turn is not thrown away.
let searcher: Searcher | undefined

/** Choose a move for the player to move in `state`. */
export function chooseMove(state: GameState, level: Difficulty): Move {
  searcher ??= new Searcher()
  const result = searcher.think(state, LEVELS[level] ?? LEVELS.easy)
  if (result.move === NO_MOVE) throw new Error('No legal move available')
  return decodeMove(result.move, state.turn)
}
