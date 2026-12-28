// Position evaluation, from the perspective of the player to move (negamax convention).
//
// Scores are integers in "centi-steps": 100 = one step of race advantage. The evaluation is a pure
// function of four numbers — both shortest-path lengths and both wall counts — which lets the
// search score a leaf without touching the board again.

import { opponent, playerDistance, type GameState } from '../engine'

/** Score of a win at the root; a win found `ply` moves deep scores `MATE - ply`. */
export const MATE = 30000
/** Scores beyond this magnitude are forced wins/losses (mate distances), not evaluations. */
export const MATE_THRESHOLD = 29000
/** Base score of a race that walls can no longer change (see `evalRace`). */
export const DECIDED = 10000

export interface EvalParams {
  /** wallValue[n] = worth of holding n walls. Marginal value falls as the stock grows. */
  wallValue: readonly number[]
  /** Worth of having the move in an otherwise level race. */
  tempo: number
}

function wallTable(first: number, last: number): number[] {
  // Cumulative table from a linearly falling marginal value: the first wall in hand is worth
  // `first`, the tenth `last`.
  const out = [0]
  for (let n = 1; n <= 10; n++) out.push(Math.round(out[n - 1] + first + ((last - first) * (n - 1)) / 9))
  return out
}

// Wall values were set by match play, not by feel. The last walls in hand are worth far more than
// the first: a side with no walls cannot answer anything, and late in the game the board is so
// built up that one wall often adds many steps. Valued lower (150 → 80), the engine dumped its
// walls early for a big race lead and was then walled in at leisure — it lost about one game in
// five to a much shallower opponent that simply kept its walls. Valued flat and high it hoards.
export const DEFAULT_EVAL: EvalParams = {
  wallValue: wallTable(250, 100),
  tempo: 50,
}

export function makeEvalParams(firstWall: number, tenthWall: number, tempo: number): EvalParams {
  return { wallValue: wallTable(firstWall, tenthWall), tempo }
}

/**
 * Evaluate for the side to move.
 * @param dMe  my shortest path to my goal edge
 * @param dOpp the opponent's shortest path
 * @param wMe  my walls in hand
 * @param wOpp the opponent's walls in hand
 */
export function evalRace(dMe: number, dOpp: number, wMe: number, wOpp: number, p: EvalParams): number {
  // Once a side is out of walls it can no longer slow the other down, so the race is settled by
  // counting. I move first, so I arrive first when dMe <= dOpp; the extra step of margin covers
  // the one tempo a pawn jump can gain when the two paths meet.
  if (wOpp === 0 && dMe < dOpp) return DECIDED + 100 * (dOpp - dMe) - dMe
  if (wMe === 0 && dOpp < dMe - 1) return -(DECIDED + 100 * (dMe - dOpp) - dOpp)
  return 100 * (dOpp - dMe) + p.tempo + p.wallValue[wMe] - p.wallValue[wOpp]
}

/** Static evaluation of a rules-engine state (used by tests and for debugging). */
export function evaluate(state: GameState, params: EvalParams = DEFAULT_EVAL): number {
  const me = state.turn
  const opp = opponent(me)
  const dMe = playerDistance(me, state.positions[me], state.walls)
  const dOpp = playerDistance(opp, state.positions[opp], state.walls)
  // Enclosure can't arise in legal play, but guard anyway.
  if (!Number.isFinite(dMe)) return -MATE
  if (!Number.isFinite(dOpp)) return MATE
  return evalRace(dMe, dOpp, state.wallsLeft[me], state.wallsLeft[opp], params)
}
