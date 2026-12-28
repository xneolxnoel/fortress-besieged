// Compact, mutable board used only by the AI search.
//
// The rules engine (src/engine) is immutable and object-based, which is right for the UI but far
// too slow to search with: every node cloned two 8x8 wall grids and re-ran closure-based BFSs. This
// file mirrors the same rules on flat typed arrays with make/unmake, so the search can visit a few
// hundred thousand positions per second instead of a few thousand.
//
// Layout
//   - Cell index  c = y * 9 + x        (0..80; y = 0 is White's home row, y = 8 is Black's)
//   - Wall anchor a = y * 8 + x        (0..63)
//   - Wall index  w = a for horizontal, 64 + a for vertical   (0..127)
//   - Move code   m = destination cell for a pawn move (0..80), or 81 + w for a wall (81..208)
//   - blocked[c] is a 4-bit mask of the edges leaving cell c that cannot be crossed. Board borders
//     are pre-blocked, so no bounds checks are needed while walking the board.

import { BOARD_SIZE, WALL_FIELDS, type GameState, type Move, type Player } from '../engine'

export const CELLS = BOARD_SIZE * BOARD_SIZE // 81
export const ANCHORS = WALL_FIELDS * WALL_FIELDS // 64
export const WALLS = ANCHORS * 2 // 128
export const WALL_BASE = CELLS // first wall move code
export const MOVE_CODES = CELLS + WALLS // 209
export const NO_MOVE = 255

export const NORTH = 1 // y + 1
export const SOUTH = 2 // y - 1
export const EAST = 4 // x + 1
export const WEST = 8 // x - 1

/** Distance value meaning "no path". */
export const UNREACHABLE = 127

export const WHITE = 0
export const BLACK = 1

// ─── Wall geometry tables ───────────────────────────────────────────────────────
// Each wall blocks two edges; each edge is recorded from both of its cells, giving 4 (cell, bit)
// pairs per wall. Pairs 0 and 1 are the two distinct edges seen from their south / west cells
// (their neighbours across the edge are in WALL_FAR); pairs 2 and 3 are the same edges seen from
// the other side.

export const WALL_CELL = new Uint8Array(WALLS * 4)
export const WALL_BIT = new Uint8Array(WALLS * 4)
export const WALL_FAR = new Uint8Array(WALLS * 2)

for (let a = 0; a < ANCHORS; a++) {
  const x = a & 7
  const y = a >> 3
  const c = y * 9 + x
  // Horizontal wall: lies on the top edge of cells (x, y) and (x + 1, y).
  let k = a * 4
  WALL_CELL[k] = c
  WALL_BIT[k] = NORTH
  WALL_CELL[k + 1] = c + 1
  WALL_BIT[k + 1] = NORTH
  WALL_CELL[k + 2] = c + 9
  WALL_BIT[k + 2] = SOUTH
  WALL_CELL[k + 3] = c + 10
  WALL_BIT[k + 3] = SOUTH
  WALL_FAR[a * 2] = c + 9
  WALL_FAR[a * 2 + 1] = c + 10
  // Vertical wall: lies on the right edge of cells (x, y) and (x, y + 1).
  k = (ANCHORS + a) * 4
  WALL_CELL[k] = c
  WALL_BIT[k] = EAST
  WALL_CELL[k + 1] = c + 9
  WALL_BIT[k + 1] = EAST
  WALL_CELL[k + 2] = c + 1
  WALL_BIT[k + 2] = WEST
  WALL_CELL[k + 3] = c + 10
  WALL_BIT[k + 3] = WEST
  WALL_FAR[(ANCHORS + a) * 2] = c + 1
  WALL_FAR[(ANCHORS + a) * 2 + 1] = c + 10
}

// ─── Zobrist keys ───────────────────────────────────────────────────────────────
// 64-bit keys held as two int32 halves (JS bitwise ops are 32-bit).

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) | 0
  }
}

const rand = mulberry32(0x9e3779b9)
const table = (n: number): Int32Array => Int32Array.from({ length: n }, rand)

const Z_PAWN_HI = table(2 * CELLS)
const Z_PAWN_LO = table(2 * CELLS)
const Z_WALL_HI = table(WALLS)
const Z_WALL_LO = table(WALLS)
// Walls in hand are part of the key: the same board can arise with a different split of spent
// walls, which changes both the evaluation and what each side can still do.
const Z_LEFT_HI = table(2 * 11)
const Z_LEFT_LO = table(2 * 11)
const Z_SIDE_HI = rand()
const Z_SIDE_LO = rand()

export class Position {
  readonly blocked = new Uint8Array(CELLS)
  /** placed[w] is 1 when wall w is on the board. */
  readonly placed = new Uint8Array(WALLS)
  readonly pawn = new Int32Array(2)
  readonly left = new Int32Array(2)
  turn = WHITE
  hashHi = 0
  hashLo = 0

  constructor() {
    this.reset()
  }

  private reset(): void {
    this.blocked.fill(0)
    this.placed.fill(0)
    for (let i = 0; i < BOARD_SIZE; i++) {
      this.blocked[i] |= SOUTH
      this.blocked[CELLS - 1 - i] |= NORTH
      this.blocked[i * 9] |= WEST
      this.blocked[i * 9 + 8] |= EAST
    }
  }

  /** Load a rules-engine state. */
  load(state: GameState): void {
    this.reset()
    for (let x = 0; x < WALL_FIELDS; x++) {
      for (let y = 0; y < WALL_FIELDS; y++) {
        const a = y * 8 + x
        if (state.walls.horizontal[x][y]) {
          this.placed[a] = 1
          this.toggleEdges(a)
        }
        if (state.walls.vertical[x][y]) {
          this.placed[ANCHORS + a] = 1
          this.toggleEdges(ANCHORS + a)
        }
      }
    }
    this.pawn[WHITE] = state.positions.white.y * 9 + state.positions.white.x
    this.pawn[BLACK] = state.positions.black.y * 9 + state.positions.black.x
    this.left[WHITE] = state.wallsLeft.white
    this.left[BLACK] = state.wallsLeft.black
    this.turn = state.turn === 'white' ? WHITE : BLACK
    this.rehash()
  }

  /** Recompute the hash from scratch (the search keeps it up to date incrementally). */
  rehash(): void {
    let hi = Z_PAWN_HI[this.pawn[WHITE]] ^ Z_PAWN_HI[CELLS + this.pawn[BLACK]]
    let lo = Z_PAWN_LO[this.pawn[WHITE]] ^ Z_PAWN_LO[CELLS + this.pawn[BLACK]]
    for (let w = 0; w < WALLS; w++) {
      if (this.placed[w]) {
        hi ^= Z_WALL_HI[w]
        lo ^= Z_WALL_LO[w]
      }
    }
    hi ^= Z_LEFT_HI[this.left[WHITE]] ^ Z_LEFT_HI[11 + this.left[BLACK]]
    lo ^= Z_LEFT_LO[this.left[WHITE]] ^ Z_LEFT_LO[11 + this.left[BLACK]]
    if (this.turn === BLACK) {
      hi ^= Z_SIDE_HI
      lo ^= Z_SIDE_LO
    }
    this.hashHi = hi
    this.hashLo = lo
  }

  /** Flip the four edge bits of wall w. Legal walls never share an edge, so XOR is exact. */
  toggleEdges(w: number): void {
    const k = w << 2
    const b = this.blocked
    b[WALL_CELL[k]] ^= WALL_BIT[k]
    b[WALL_CELL[k + 1]] ^= WALL_BIT[k + 1]
    b[WALL_CELL[k + 2]] ^= WALL_BIT[k + 2]
    b[WALL_CELL[k + 3]] ^= WALL_BIT[k + 3]
  }

  /** Geometric legality only: on the board, not overlapping and not crossing another wall. */
  canPlace(w: number): boolean {
    const p = this.placed
    if (w < ANCHORS) {
      if (p[w] || p[w + ANCHORS]) return false
      const x = w & 7
      return !(x > 0 && p[w - 1]) && !(x < 7 && p[w + 1])
    }
    if (p[w] || p[w - ANCHORS]) return false
    const y = (w - ANCHORS) >> 3
    return !(y > 0 && p[w - 8]) && !(y < 7 && p[w + 8])
  }

  /** Play a move for the side to move. Returns the pawn's previous cell (needed to undo). */
  make(m: number): number {
    const me = this.turn
    let from = 0
    if (m < WALL_BASE) {
      from = this.pawn[me]
      this.pawn[me] = m
      const o = me * CELLS
      this.hashHi ^= Z_PAWN_HI[o + from] ^ Z_PAWN_HI[o + m]
      this.hashLo ^= Z_PAWN_LO[o + from] ^ Z_PAWN_LO[o + m]
    } else {
      const w = m - WALL_BASE
      this.placed[w] = 1
      this.toggleEdges(w)
      const n = this.left[me]
      this.left[me] = n - 1
      const o = me * 11 + n
      this.hashHi ^= Z_WALL_HI[w] ^ Z_LEFT_HI[o] ^ Z_LEFT_HI[o - 1]
      this.hashLo ^= Z_WALL_LO[w] ^ Z_LEFT_LO[o] ^ Z_LEFT_LO[o - 1]
    }
    this.turn = me ^ 1
    this.hashHi ^= Z_SIDE_HI
    this.hashLo ^= Z_SIDE_LO
    return from
  }

  /** Undo `make(m)`; `from` is the value `make` returned. */
  unmake(m: number, from: number): void {
    const me = this.turn ^ 1
    this.turn = me
    this.hashHi ^= Z_SIDE_HI
    this.hashLo ^= Z_SIDE_LO
    if (m < WALL_BASE) {
      this.pawn[me] = from
      const o = me * CELLS
      this.hashHi ^= Z_PAWN_HI[o + from] ^ Z_PAWN_HI[o + m]
      this.hashLo ^= Z_PAWN_LO[o + from] ^ Z_PAWN_LO[o + m]
    } else {
      const w = m - WALL_BASE
      this.placed[w] = 0
      this.toggleEdges(w)
      const n = this.left[me] + 1
      this.left[me] = n
      const o = me * 11 + n
      this.hashHi ^= Z_WALL_HI[w] ^ Z_LEFT_HI[o] ^ Z_LEFT_HI[o - 1]
      this.hashLo ^= Z_WALL_LO[w] ^ Z_LEFT_LO[o] ^ Z_LEFT_LO[o - 1]
    }
  }

  /**
   * Legal pawn destinations for the side to move, written to `out` from index `at`. Returns the
   * number written. Handles the straight jump and the diagonal sidestep exactly as the rules
   * engine does (a border counts as a blocked edge).
   */
  pawnMoves(out: Int16Array, at: number): number {
    const b = this.blocked
    const me = this.pawn[this.turn]
    const opp = this.pawn[this.turn ^ 1]
    const here = b[me]
    let n = at
    for (let d = 0; d < 4; d++) {
      const bit = 1 << d
      if (here & bit) continue
      const step = DELTA[d]
      const nb = me + step
      if (nb !== opp) {
        out[n++] = nb
        continue
      }
      const there = b[nb]
      if (!(there & bit)) {
        out[n++] = nb + step // straight jump
        continue
      }
      // The square behind the opponent is closed: sidestep to either side of them.
      if (d < 2) {
        if (!(there & EAST)) out[n++] = nb + 1
        if (!(there & WEST)) out[n++] = nb - 1
      } else {
        if (!(there & NORTH)) out[n++] = nb + 9
        if (!(there & SOUTH)) out[n++] = nb - 9
      }
    }
    return n - at
  }
}

/** Cell-index step for each direction bit, in bit order N, S, E, W. */
export const DELTA = [9, -9, 1, -1]

export function playerIndex(p: Player): number {
  return p === 'white' ? WHITE : BLACK
}

/** Convert a move code back to a rules-engine move for `player`. */
export function decodeMove(m: number, player: Player): Move {
  if (m < WALL_BASE) return { type: 'pawn', player, to: { x: m % 9, y: (m / 9) | 0 } }
  const w = m - WALL_BASE
  const a = w < ANCHORS ? w : w - ANCHORS
  return { type: 'wall', player, x: a & 7, y: a >> 3, orientation: w < ANCHORS ? 'H' : 'V' }
}

export function encodeMove(move: Move): number {
  if (move.type === 'pawn') return move.to.y * 9 + move.to.x
  return WALL_BASE + (move.orientation === 'H' ? 0 : ANCHORS) + move.y * 8 + move.x
}
