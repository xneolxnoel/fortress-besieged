// Iterative-deepening principal-variation search over the compact board in position.ts.
//
// What makes it strong for this game:
//   - Speed. Make/unmake on typed arrays, incremental Zobrist hashing, and distance fields that are
//     recomputed only when a wall actually changes them (a pawn move never does).
//   - Wall selection by effect, not by proximity. For each side the search builds the set of edges
//     that lie on *some* shortest path (a DAG). Only a wall crossing that set can lengthen a path,
//     so those are the walls worth searching, wherever on the board they are — and only those need
//     a path search to prove they are legal. At the root every legal wall is considered.
//   - Leaves are scored inline from numbers the move generator already produced.
//   - A transposition table with best moves, killer + history ordering, late-move reductions.

import type { GameState } from '../engine'
import { evalRace, DEFAULT_EVAL, MATE, MATE_THRESHOLD, type EvalParams } from './heuristic'
import {
  ANCHORS,
  BLACK,
  CELLS,
  EAST,
  MOVE_CODES,
  NORTH,
  NO_MOVE,
  Position,
  SOUTH,
  UNREACHABLE,
  WALLS,
  WALL_BASE,
  WALL_BIT,
  WALL_CELL,
  WALL_FAR,
  WEST,
  WHITE,
  encodeMove,
  playerIndex,
} from './position'

const INF = 32000
const MAX_PLY = 40
const STRIDE = 144 // room for every move at one node: up to 5 pawn moves + 128 walls

// Move-ordering classes. Walls are ranked by how many steps they net (`gain`); a plain step
// forward ranks just above a one-step wall because it costs nothing to play.
const ORDER_STEP = 1000 // per step of progress / per step of wall gain
const ORDER_PAWN = 300
const ORDER_DEFENCE = -100 // wall that takes away a strong enemy wall
const ORDER_SETUP = -200 // wall on a shortest path that does not lengthen it yet
const ORDER_QUIET = -500 // any other wall
const ORDER_TT = 1_000_000
const ORDER_KILLER = 600
const HISTORY_CAP = 300

const FLAG_EXACT = 0
const FLAG_LOWER = 1
const FLAG_UPPER = 2

const TT_BITS = 20
const TT_SIZE = 1 << TT_BITS
const TT_MASK = TT_SIZE - 1

export interface SearchOptions {
  eval: EvalParams
  /** Nodes with at least this much depth left consider every legal wall, not just path-cutters. */
  fullWidthDepth: number
  /** Also consider walls that take away the opponent's most damaging wall placements. */
  defensive: boolean
  /** An enemy wall must net at least this many steps to be worth pre-empting. */
  threatMin: number
  /** Move index from which late-move reductions start. */
  lmrFrom: number
  /**
   * How many pawn moves that bring the mover no closer to its goal the engine may play between
   * two wall placements (see `barredPawnMoves`). Negative switches the rule off.
   */
  maxWaits: number
}

export const DEFAULT_OPTIONS: SearchOptions = {
  eval: DEFAULT_EVAL,
  fullWidthDepth: 99,
  defensive: true,
  threatMin: 2,
  lmrFrom: 3,
  maxWaits: 2,
}

export interface SearchLimits {
  maxDepth: number
  /** Hard time limit in ms; `Infinity` for a pure fixed-depth search. */
  timeMs: number
  /** Break ties between equally-ranked root moves at random (default true). */
  randomize?: boolean
}

export interface SearchResult {
  /** Move code (see position.ts), or NO_MOVE if the side to move has no legal move at all. */
  move: number
  /** Score for the side to move, in centi-steps (or a mate distance). */
  score: number
  /** Deepest fully completed iteration. */
  depth: number
  nodes: number
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export class Searcher {
  readonly pos = new Position()
  private readonly opt: SearchOptions
  private readonly ev: EvalParams

  // Distance fields: fields[ply * 2 + player][cell] = steps from cell to that player's goal edge.
  // slot[ply * 2 + player] says which buffer is current at that ply, so positions that share a
  // field (every pawn move, most wall moves) share the buffer instead of recomputing it.
  private readonly fields: Int8Array[] = []
  private readonly slot = new Int32Array((MAX_PLY + 2) * 2)

  // Per-ply move lists.
  private readonly moves = new Int16Array((MAX_PLY + 1) * STRIDE)
  private readonly scores = new Int32Array((MAX_PLY + 1) * STRIDE)
  private readonly newMe = new Int8Array((MAX_PLY + 1) * STRIDE) // mover's distance after a wall
  private readonly newOpp = new Int8Array((MAX_PLY + 1) * STRIDE) // opponent's distance after it

  // Scratch for path searches and move generation (never live across a recursive call).
  private readonly queue = new Uint8Array(CELLS)
  private readonly seen = new Int32Array(CELLS)
  private stamp = 0
  private readonly dagMe = new Uint8Array(CELLS)
  private readonly dagOpp = new Uint8Array(CELLS)
  private readonly listed = new Int32Array(WALLS) // stamp: wall already in the current move list
  private listStamp = 0
  private readonly threats = new Int16Array(WALLS * 2)

  // Ordering memory.
  private readonly killers = new Int16Array((MAX_PLY + 1) * 2).fill(NO_MOVE)
  private readonly history = new Int32Array(2 * MOVE_CODES)

  // Transposition table (always-replace).
  private readonly ttHi = new Int32Array(TT_SIZE)
  private readonly ttLo = new Int32Array(TT_SIZE)
  private readonly ttValue = new Int16Array(TT_SIZE)
  private readonly ttDepth = new Int8Array(TT_SIZE)
  private readonly ttFlag = new Uint8Array(TT_SIZE)
  private readonly ttMove = new Uint8Array(TT_SIZE).fill(NO_MOVE)

  // Earlier positions of this game that could recur (same walls), for repetition detection.
  private readonly repHi: number[] = []
  private readonly repLo: number[] = []

  private deadline = Infinity
  private stop = false
  nodes = 0

  constructor(options: Partial<SearchOptions> = {}) {
    this.opt = { ...DEFAULT_OPTIONS, ...options }
    this.ev = this.opt.eval
    for (let i = 0; i < (MAX_PLY + 2) * 2; i++) this.fields.push(new Int8Array(CELLS))
  }

  /** Forget everything learned from earlier searches. */
  clear(): void {
    this.ttDepth.fill(0)
    this.ttMove.fill(NO_MOVE)
    this.ttHi.fill(0)
    this.ttLo.fill(0)
    this.history.fill(0)
    this.killers.fill(NO_MOVE)
  }

  // ─── Path search ──────────────────────────────────────────────────────────────

  /** Fill `out` with every cell's distance to `player`'s goal edge (BFS outward from the edge). */
  private fillField(player: number, out: Int8Array): void {
    const b = this.pos.blocked
    const q = this.queue
    out.fill(UNREACHABLE)
    const row = player === WHITE ? 72 : 0
    let head = 0
    let tail = 0
    for (let x = 0; x < 9; x++) {
      out[row + x] = 0
      q[tail++] = row + x
    }
    while (head < tail) {
      const c = q[head++]
      const d = out[c] + 1
      const e = b[c]
      if (!(e & NORTH) && out[c + 9] === UNREACHABLE) {
        out[c + 9] = d
        q[tail++] = c + 9
      }
      if (!(e & SOUTH) && out[c - 9] === UNREACHABLE) {
        out[c - 9] = d
        q[tail++] = c - 9
      }
      if (!(e & EAST) && out[c + 1] === UNREACHABLE) {
        out[c + 1] = d
        q[tail++] = c + 1
      }
      if (!(e & WEST) && out[c - 1] === UNREACHABLE) {
        out[c - 1] = d
        q[tail++] = c - 1
      }
    }
  }

  /** Shortest distance from `start` to `player`'s goal edge on the current walls. */
  private distance(start: number, player: number): number {
    const lo = player === WHITE ? 72 : 0
    const hi = lo + 8
    if (start >= lo && start <= hi) return 0
    const b = this.pos.blocked
    const q = this.queue
    const seen = this.seen
    const stamp = ++this.stamp
    let head = 0
    let tail = 1
    let levelEnd = 1
    let d = 1
    q[0] = start
    seen[start] = stamp
    while (head < tail) {
      const c = q[head++]
      const e = b[c]
      let n: number
      if (!(e & NORTH) && seen[(n = c + 9)] !== stamp) {
        if (n >= lo && n <= hi) return d
        seen[n] = stamp
        q[tail++] = n
      }
      if (!(e & SOUTH) && seen[(n = c - 9)] !== stamp) {
        if (n >= lo && n <= hi) return d
        seen[n] = stamp
        q[tail++] = n
      }
      if (!(e & EAST) && seen[(n = c + 1)] !== stamp) {
        if (n >= lo && n <= hi) return d
        seen[n] = stamp
        q[tail++] = n
      }
      if (!(e & WEST) && seen[(n = c - 1)] !== stamp) {
        if (n >= lo && n <= hi) return d
        seen[n] = stamp
        q[tail++] = n
      }
      if (head === levelEnd) {
        d++
        levelEnd = tail
      }
    }
    return UNREACHABLE
  }

  /**
   * Mark every edge that lies on a shortest path from `start` to the goal described by `field`.
   * dag[c] gets the direction bit of each such edge at c (set on both of the edge's cells). A wall
   * that crosses none of these edges cannot lengthen the path or cut it off.
   */
  private markDag(start: number, field: Int8Array, dag: Uint8Array): void {
    dag.fill(0)
    const b = this.pos.blocked
    const q = this.queue
    const seen = this.seen
    const stamp = ++this.stamp
    let head = 0
    let tail = 1
    q[0] = start
    seen[start] = stamp
    while (head < tail) {
      const c = q[head++]
      const d = field[c] - 1
      if (d < 0) continue
      const e = b[c]
      if (!(e & NORTH) && field[c + 9] === d) {
        dag[c] |= NORTH
        dag[c + 9] |= SOUTH
        if (seen[c + 9] !== stamp) {
          seen[c + 9] = stamp
          q[tail++] = c + 9
        }
      }
      if (!(e & SOUTH) && field[c - 9] === d) {
        dag[c] |= SOUTH
        dag[c - 9] |= NORTH
        if (seen[c - 9] !== stamp) {
          seen[c - 9] = stamp
          q[tail++] = c - 9
        }
      }
      if (!(e & EAST) && field[c + 1] === d) {
        dag[c] |= EAST
        dag[c + 1] |= WEST
        if (seen[c + 1] !== stamp) {
          seen[c + 1] = stamp
          q[tail++] = c + 1
        }
      }
      if (!(e & WEST) && field[c - 1] === d) {
        dag[c] |= WEST
        dag[c - 1] |= EAST
        if (seen[c - 1] !== stamp) {
          seen[c - 1] = stamp
          q[tail++] = c - 1
        }
      }
    }
  }

  // ─── Make / unmake with distance-field bookkeeping ────────────────────────────

  private makeMove(m: number, ply: number): number {
    const slot = this.slot
    const s = ply * 2
    if (m < WALL_BASE) {
      slot[s + 2] = slot[s]
      slot[s + 3] = slot[s + 1]
      return this.pos.make(m)
    }
    const from = this.pos.make(m)
    const w = m - WALL_BASE
    const c0 = WALL_CELL[w * 4]
    const c1 = WALL_CELL[w * 4 + 1]
    const f0 = WALL_FAR[w * 2]
    const f1 = WALL_FAR[w * 2 + 1]
    for (let p = 0; p < 2; p++) {
      const f = this.fields[slot[s + p]]
      // The field only changes if the wall separates two cells at different distances.
      if (f[c0] !== f[f0] || f[c1] !== f[f1]) {
        slot[s + 2 + p] = s + 2 + p
        this.fillField(p, this.fields[s + 2 + p])
      } else {
        slot[s + 2 + p] = slot[s + p]
      }
    }
    return from
  }

  // ─── Move generation ──────────────────────────────────────────────────────────

  /**
   * Append wall moves for the side to move to the list at `ply`, starting at index `n`; returns
   * the new length. Each entry records an ordering score and both players' distances after the
   * wall, so a leaf can be scored without making the move.
   *
   *   full      — every legal wall, except those that only lengthen the mover's own path.
   *   otherwise — walls that lengthen the opponent's path, plus (if asked) `setups`: walls across an
   *               enemy shortest path that has an equally short alternative, and `defensive`:
   *               walls occupying the spot of a strong enemy wall.
   *   harmful   — with `full`, also list legal walls that cost the mover more than they gain
   *               (never searched; lets `legalMoves` enumerate everything).
   */
  private genWalls(
    ply: number,
    n: number,
    full: boolean,
    setups: boolean,
    defensive: boolean,
    harmful = false,
  ): number {
    const pos = this.pos
    const me = pos.turn
    const opp = me ^ 1
    const slot = this.slot
    const fMe = this.fields[slot[ply * 2 + me]]
    const fOpp = this.fields[slot[ply * 2 + opp]]
    const pMe = pos.pawn[me]
    const pOpp = pos.pawn[opp]
    const dMe = fMe[pMe]
    const dOpp = fOpp[pOpp]
    const dagMe = this.dagMe
    const dagOpp = this.dagOpp
    this.markDag(pMe, fMe, dagMe)
    this.markDag(pOpp, fOpp, dagOpp)

    const base = ply * STRIDE
    const moves = this.moves
    const scores = this.scores
    const newMe = this.newMe
    const newOpp = this.newOpp
    const listed = this.listed
    const listStamp = ++this.listStamp
    const threats = this.threats
    const threatMin = this.opt.threatMin
    let nThreats = 0

    for (let w = 0; w < WALLS; w++) {
      if (!pos.canPlace(w)) continue
      const k = w * 4
      const cutOpp = (dagOpp[WALL_CELL[k]] & WALL_BIT[k]) | (dagOpp[WALL_CELL[k + 1]] & WALL_BIT[k + 1])
      const cutMe = (dagMe[WALL_CELL[k]] & WALL_BIT[k]) | (dagMe[WALL_CELL[k + 1]] & WALL_BIT[k + 1])
      if (!cutOpp && !cutMe) {
        // Touches neither side's shortest paths: always legal, changes neither distance.
        if (full) {
          const i = base + n++
          moves[i] = WALL_BASE + w
          scores[i] = ORDER_QUIET
          newMe[i] = dMe
          newOpp[i] = dOpp
          listed[w] = listStamp
        }
        continue
      }
      if (!cutOpp && !full && !defensive) continue // only lengthens my own path
      pos.toggleEdges(w)
      let nOpp = dOpp
      let nMe = dMe
      if (cutOpp) nOpp = this.distance(pOpp, opp)
      if (cutMe && nOpp !== UNREACHABLE) nMe = this.distance(pMe, me)
      pos.toggleEdges(w)
      if (nOpp === UNREACHABLE || nMe === UNREACHABLE) continue // would seal a pawn in: illegal
      const gain = nOpp - dOpp - (nMe - dMe)
      // Bad for me on balance — which makes it a wall the opponent would like to place.
      if (gain < 0 && defensive && -gain >= threatMin) {
        threats[nThreats * 2] = w
        threats[nThreats * 2 + 1] = -gain
        nThreats++
      }
      let score: number
      if (gain > 0) score = ORDER_STEP * gain
      else if (nOpp > dOpp) {
        // Slows the opponent but costs me at least as much. Usually poor, but when the opponent
        // is about to arrive it can be the only move that does not lose, so it must be seen.
        score = ORDER_SETUP + ORDER_STEP * gain
      } else if (gain < 0) {
        if (!harmful) continue // only lengthens my own path
        score = ORDER_QUIET + ORDER_STEP * gain
      } else if (cutOpp && !cutMe) {
        if (!full && !setups) continue
        score = ORDER_SETUP
      } else {
        if (!full) continue
        score = ORDER_QUIET
      }
      const i = base + n++
      moves[i] = WALL_BASE + w
      scores[i] = score
      newMe[i] = nMe
      newOpp[i] = nOpp
      listed[w] = listStamp
    }

    // Defence: a wall that crosses or overlaps a damaging enemy wall makes that wall unplayable.
    for (let t = 0; t < nThreats; t++) {
      const w = threats[t * 2]
      const bonus = 50 * threats[t * 2 + 1]
      const a = w < ANCHORS ? w : w - ANCHORS
      for (let j = 0; j < 3; j++) {
        let c: number
        if (j === 0) c = w < ANCHORS ? w + ANCHORS : w - ANCHORS // crossing wall, same anchor
        else if (w < ANCHORS) {
          const x = a & 7
          if (j === 1 ? x === 0 : x === 7) continue
          c = j === 1 ? w - 1 : w + 1
        } else {
          const y = a >> 3
          if (j === 1 ? y === 0 : y === 7) continue
          c = j === 1 ? w - 8 : w + 8
        }
        if (listed[c] === listStamp) {
          if (!full) continue
          // Already listed as a quiet wall: promote it.
          for (let i = base; i < base + n; i++) {
            if (moves[i] === WALL_BASE + c) {
              if (scores[i] < ORDER_DEFENCE + bonus) scores[i] = ORDER_DEFENCE + bonus
              break
            }
          }
          continue
        }
        if (full || !pos.canPlace(c)) continue
        const k = c * 4
        // Only walls that leave both shortest-path sets alone: free to place, harmless to me.
        if ((dagOpp[WALL_CELL[k]] & WALL_BIT[k]) | (dagOpp[WALL_CELL[k + 1]] & WALL_BIT[k + 1])) continue
        if ((dagMe[WALL_CELL[k]] & WALL_BIT[k]) | (dagMe[WALL_CELL[k + 1]] & WALL_BIT[k + 1])) continue
        const i = base + n++
        moves[i] = WALL_BASE + c
        scores[i] = ORDER_DEFENCE + bonus
        newMe[i] = dMe
        newOpp[i] = dOpp
        listed[c] = listStamp
      }
    }
    return n
  }

  // ─── Search ───────────────────────────────────────────────────────────────────

  private isRepeat(): boolean {
    const hi = this.pos.hashHi
    const lo = this.pos.hashLo
    const repLo = this.repLo
    for (let i = 0; i < repLo.length; i++) {
      if (repLo[i] === lo && this.repHi[i] === hi) return true
    }
    return false
  }

  private store(depth: number, value: number, flag: number, move: number, ply: number): void {
    const idx = this.pos.hashLo & TT_MASK
    // Mate scores are relative to the root; store them relative to this node instead.
    if (value > MATE_THRESHOLD) value += ply
    else if (value < -MATE_THRESHOLD) value -= ply
    this.ttHi[idx] = this.pos.hashHi
    this.ttLo[idx] = this.pos.hashLo
    this.ttValue[idx] = value
    this.ttDepth[idx] = depth
    this.ttFlag[idx] = flag
    this.ttMove[idx] = move
  }

  /**
   * Negamax value of the current position for the side to move.
   * `rep` is true while no wall has been placed since the root — only then can the position be
   * one that already occurred in the game.
   */
  private search(depth: number, alpha: number, beta: number, ply: number, rep: boolean): number {
    const pos = this.pos
    const me = pos.turn
    const opp = me ^ 1
    const slot = this.slot
    const fMe = this.fields[slot[ply * 2 + me]]
    const fOpp = this.fields[slot[ply * 2 + opp]]
    const dMe = fMe[pos.pawn[me]]
    const dOpp = fOpp[pos.pawn[opp]]
    const base = ply * STRIDE
    const moves = this.moves
    const goalLo = me === WHITE ? 72 : 0

    // A pawn move onto the goal edge wins on the spot. Only possible from one step away, or two
    // with a jump.
    let nPawn = -1
    if (dMe <= 2) {
      nPawn = pos.pawnMoves(moves, base)
      for (let i = 0; i < nPawn; i++) {
        const c = moves[base + i]
        if (c >= goalLo && c <= goalLo + 8) return MATE - ply - 1
      }
    }

    const wMe = pos.left[me]
    const wOpp = pos.left[opp]
    if (depth <= 0 || ply >= MAX_PLY) return evalRace(dMe, dOpp, wMe, wOpp, this.ev)

    if ((++this.nodes & 255) === 0 && now() > this.deadline) {
      this.stop = true
      return 0
    }

    // Returning to a position already seen in this game scores as level, so the side that is
    // ahead keeps making progress instead of shuffling.
    if (rep && this.repLo.length > 0 && this.isRepeat()) return 0

    const alphaOrig = alpha
    const idx = pos.hashLo & TT_MASK
    let ttMove = NO_MOVE
    if (this.ttHi[idx] === pos.hashHi && this.ttLo[idx] === pos.hashLo && this.ttDepth[idx] > 0) {
      ttMove = this.ttMove[idx]
      if (this.ttDepth[idx] >= depth) {
        let v = this.ttValue[idx]
        if (v > MATE_THRESHOLD) v -= ply
        else if (v < -MATE_THRESHOLD) v += ply
        const f = this.ttFlag[idx]
        if (f === FLAG_EXACT) return v
        if (f === FLAG_LOWER && v >= beta) return v
        if (f === FLAG_UPPER && v <= alpha) return v
      }
    }

    if (nPawn < 0) nPawn = pos.pawnMoves(moves, base)
    let best = -INF
    let bestMove = NO_MOVE

    // ── Frontier: the children are leaves, so score them straight from the generator's numbers.
    if (depth === 1) {
      const ev = this.ev
      for (let i = 0; i < nPawn; i++) {
        const c = moves[base + i]
        let v: number
        if (dOpp <= 2) {
          // The opponent may be able to finish at once; look properly.
          const from = this.makeMove(c, ply)
          v = -this.search(0, -beta, -alpha, ply + 1, rep)
          pos.unmake(c, from)
        } else {
          v = -evalRace(dOpp, fMe[c], wOpp, wMe, ev)
        }
        if (v > best) {
          best = v
          bestMove = c
          if (v > alpha) alpha = v
        }
      }
      if (best < beta && wMe > 0) {
        const n = this.genWalls(ply, nPawn, false, false, false)
        const newMe = this.newMe
        const newOpp = this.newOpp
        for (let i = nPawn; i < n; i++) {
          const m = moves[base + i]
          let v: number
          if (newOpp[base + i] <= 2) {
            const from = this.makeMove(m, ply)
            v = -this.search(0, -beta, -alpha, ply + 1, false)
            pos.unmake(m, from)
          } else {
            v = -evalRace(newOpp[base + i], newMe[base + i], wOpp, wMe - 1, ev)
          }
          if (v > best) {
            best = v
            bestMove = m
            if (v > alpha) alpha = v
            if (v >= beta) break
          }
        }
      }
      if (bestMove === NO_MOVE) return evalRace(dMe, dOpp, wMe, wOpp, ev) // no legal move at all
      this.store(1, best, best <= alphaOrig ? FLAG_UPPER : best >= beta ? FLAG_LOWER : FLAG_EXACT, bestMove, ply)
      return best
    }

    // ── Interior node.
    const scores = this.scores
    for (let i = 0; i < nPawn; i++) {
      scores[base + i] = ORDER_STEP * (dMe - fMe[moves[base + i]]) + ORDER_PAWN
    }
    let n = nPawn
    if (wMe > 0) {
      n = this.genWalls(ply, n, depth >= this.opt.fullWidthDepth, depth >= 3, this.opt.defensive && wOpp > 0)
    }
    if (n === 0) return evalRace(dMe, dOpp, wMe, wOpp, this.ev) // boxed in by the other pawn, no walls

    const k1 = this.killers[ply * 2]
    const k2 = this.killers[ply * 2 + 1]
    const hist = this.history
    const hBase = me * MOVE_CODES
    let ttListed = ttMove === NO_MOVE
    for (let i = 0; i < n; i++) {
      const m = moves[base + i]
      if (m === ttMove) {
        scores[base + i] += ORDER_TT
        ttListed = true
        continue
      }
      const h = hist[hBase + m]
      scores[base + i] += (m === k1 || m === k2 ? ORDER_KILLER : 0) + (h > HISTORY_CAP ? HISTORY_CAP : h)
    }
    if (!ttListed) {
      // Found by a wider generator at another depth; it is legal in this position, so try it.
      moves[base + n] = ttMove
      scores[base + n] = ORDER_TT
      n++
    }

    const lmrFrom = this.opt.lmrFrom
    for (let i = 0; i < n; i++) {
      // Selection sort step: bring the best remaining move to position i.
      let bi = i
      let bs = scores[base + i]
      for (let j = i + 1; j < n; j++) {
        if (scores[base + j] > bs) {
          bs = scores[base + j]
          bi = j
        }
      }
      const m = moves[base + bi]
      if (bi !== i) {
        moves[base + bi] = moves[base + i]
        scores[base + bi] = scores[base + i]
        moves[base + i] = m
        scores[base + i] = bs
      }

      const childRep = rep && m < WALL_BASE
      const from = this.makeMove(m, ply)
      let v: number
      if (i === 0) {
        v = -this.search(depth - 1, -beta, -alpha, ply + 1, childRep)
      } else {
        // Late moves get a reduced, null-window look first; anything that beats alpha is redone
        // properly.
        let r = 0
        if (depth >= 3 && i >= lmrFrom) {
          r = 1
          if (i >= 12) r++
          if (bs < 0) r++ // a wall that gains nothing by itself
        }
        v = -this.search(depth - 1 - r, -alpha - 1, -alpha, ply + 1, childRep)
        if (r > 0 && v > alpha && !this.stop) {
          v = -this.search(depth - 1, -alpha - 1, -alpha, ply + 1, childRep)
        }
        if (v > alpha && v < beta && !this.stop) {
          v = -this.search(depth - 1, -beta, -alpha, ply + 1, childRep)
        }
      }
      pos.unmake(m, from)
      if (this.stop) return 0

      if (v > best) {
        best = v
        bestMove = m
        if (v > alpha) {
          alpha = v
          if (v >= beta) {
            if (m !== k1) {
              this.killers[ply * 2 + 1] = k1
              this.killers[ply * 2] = m
            }
            hist[hBase + m] += depth * depth
            break
          }
        }
      }
    }

    this.store(depth, best, best <= alphaOrig ? FLAG_UPPER : best >= beta ? FLAG_LOWER : FLAG_EXACT, bestMove, ply)
    return best
  }

  // ─── Root ─────────────────────────────────────────────────────────────────────

  /** Record the positions since the last wall was placed; only those can recur. */
  private loadRepetitions(state: GameState): void {
    this.repHi.length = 0
    this.repLo.length = 0
    const pos = this.pos
    const rootW = pos.pawn[WHITE]
    const rootB = pos.pawn[BLACK]
    const rootTurn = pos.turn
    const h = state.history
    this.repHi.push(pos.hashHi)
    this.repLo.push(pos.hashLo)
    for (let i = h.length - 1; i >= 0 && this.repLo.length < 64; i--) {
      const m = h[i]
      if (m.type !== 'pawn') break
      const p = playerIndex(m.player)
      // The history must agree with the board: the last mover's pawn stands where it moved to.
      if (p !== (pos.turn ^ 1) || pos.pawn[p] !== encodeMove(m)) break
      let prev = p === WHITE ? 4 : 76
      for (let j = i - 1; j >= 0; j--) {
        const e = h[j]
        if (e.type === 'pawn' && e.player === m.player) {
          prev = encodeMove(e)
          break
        }
      }
      pos.pawn[p] = prev
      pos.turn = p
      pos.rehash()
      this.repHi.push(pos.hashHi)
      this.repLo.push(pos.hashLo)
    }
    pos.pawn[WHITE] = rootW
    pos.pawn[BLACK] = rootB
    pos.turn = rootTurn
    pos.rehash()
  }

  /**
   * Every legal move code for the side to move in `state`, produced by the search's own
   * generator. Exists so tests can check that generator against the rules engine.
   */
  legalMoves(state: GameState): number[] {
    const pos = this.pos
    pos.load(state)
    this.slot[0] = 0
    this.slot[1] = 1
    this.fillField(WHITE, this.fields[0])
    this.fillField(BLACK, this.fields[1])
    let n = pos.pawnMoves(this.moves, 0)
    if (pos.left[pos.turn] > 0) n = this.genWalls(0, n, true, true, false, true)
    return Array.from(this.moves.subarray(0, n))
  }

  /**
   * Pawn moves the engine will not play at the root because they only mark time.
   *
   * A search that sees a wall coming if it enters a passage tends to hover outside instead: each
   * waiting move pushes the bad news past its horizon, so waiting looks better than committing
   * even though it loses a tempo every turn and the wall stays just as available. Left alone, the
   * engine can shuffle for ten moves while the opponent simply walks home.
   *
   * Nothing changes on the board between two wall placements except the pawns, so in that window:
   *   - going back to a cell the pawn already stood on is never allowed, and
   *   - at most `maxWaits` moves may fail to bring the pawn closer to its goal — enough to
   *     turn towards a longer but safer route, not enough to dither.
   * The rule applies only to the engine's own move; inside the search both sides move freely.
   */
  private barredPawnMoves(state: GameState, fMe: Int8Array): Set<number> {
    const barred = new Set<number>()
    if (this.opt.maxWaits < 0) return barred // rule switched off
    const pos = this.pos
    const me = state.turn
    const h = state.history
    let cell = pos.pawn[pos.turn]
    let waits = 0
    for (let i = h.length - 1; i >= 0; i--) {
      const m = h[i]
      if (m.type !== 'pawn') break // a wall changed the board: earlier moves no longer count
      if (m.player !== me) continue
      if (encodeMove(m) !== cell) break // history does not match the board; don't guess
      let prev = me === 'white' ? 4 : 76
      for (let j = i - 1; j >= 0; j--) {
        const e = h[j]
        if (e.type === 'pawn' && e.player === me) {
          prev = encodeMove(e)
          break
        }
      }
      barred.add(prev)
      if (fMe[cell] >= fMe[prev]) waits++
      cell = prev
    }
    if (waits >= this.opt.maxWaits) {
      const here = pos.pawn[pos.turn]
      const n = pos.pawnMoves(this.moves, MAX_PLY * STRIDE)
      for (let i = 0; i < n; i++) {
        const c = this.moves[MAX_PLY * STRIDE + i]
        if (fMe[c] >= fMe[here]) barred.add(c)
      }
    }
    return barred
  }

  /** Search `state` for the side to move and return the best move found within `limits`. */
  think(state: GameState, limits: SearchLimits): SearchResult {
    const pos = this.pos
    pos.load(state)
    this.loadRepetitions(state)
    this.nodes = 0
    this.stop = false
    this.killers.fill(NO_MOVE)
    // Halve history scores so ordering knowledge carries over between moves but stays fresh.
    for (let i = 0; i < this.history.length; i++) this.history[i] >>= 1
    const start = now()
    this.deadline = start + limits.timeMs

    const me = pos.turn
    this.slot[0] = 0
    this.slot[1] = 1
    this.fillField(WHITE, this.fields[0])
    this.fillField(BLACK, this.fields[1])
    const fMe = this.fields[me]
    const dMe = fMe[pos.pawn[me]]

    // Root move list: every pawn move and every legal wall.
    const moves = this.moves
    const scores = this.scores
    const nPawn = pos.pawnMoves(moves, 0)
    const goalLo = me === WHITE ? 72 : 0
    for (let i = 0; i < nPawn; i++) {
      const c = moves[i]
      if (c >= goalLo && c <= goalLo + 8) return { move: c, score: MATE - 1, depth: 1, nodes: 0 }
      scores[i] = ORDER_STEP * (dMe - fMe[c]) + ORDER_PAWN
    }
    let n = nPawn
    if (pos.left[me] > 0) n = this.genWalls(0, n, true, true, this.opt.defensive && pos.left[me ^ 1] > 0)
    if (n === 0) return { move: NO_MOVE, score: 0, depth: 0, nodes: 0 }

    // Order by generator score; a little noise shuffles moves of equal rank so games vary.
    const noise = limits.randomize === false ? 0 : 1
    const barred = this.barredPawnMoves(state, fMe)
    let root: { m: number; s: number; key: number }[] = []
    for (let i = 0; i < n; i++) root.push({ m: moves[i], s: scores[i], key: scores[i] + noise * Math.random() * 50 })
    if (barred.size > 0) {
      const kept = root.filter((r) => !barred.has(r.m))
      if (kept.length > 0) root = kept
    }
    root.sort((a, b) => b.key - a.key)

    let bestMove = root[0].m
    let bestScore = 0
    let completed = 0
    for (let depth = 1; depth <= limits.maxDepth; depth++) {
      let alpha = -INF
      let iterBest = NO_MOVE
      for (let i = 0; i < root.length; i++) {
        const { m, s } = root[i]
        const childRep = m < WALL_BASE
        const from = this.makeMove(m, 0)
        let v: number
        if (i === 0) {
          v = -this.search(depth - 1, -INF, -alpha, 1, childRep)
        } else {
          let r = 0
          if (depth >= 3 && i >= this.opt.lmrFrom) {
            r = 1
            if (i >= 12) r++
            if (s < 0) r++
          }
          v = -this.search(depth - 1 - r, -alpha - 1, -alpha, 1, childRep)
          if (r > 0 && v > alpha && !this.stop) v = -this.search(depth - 1, -alpha - 1, -alpha, 1, childRep)
          if (v > alpha && !this.stop) v = -this.search(depth - 1, -INF, -alpha, 1, childRep)
        }
        pos.unmake(m, from)
        if (this.stop) break
        if (v > alpha) {
          alpha = v
          iterBest = m
          // Keep the principal move first for the next iteration; the rest keep their order.
          const entry = root[i]
          root.splice(i, 1)
          root.unshift(entry)
        }
      }
      // An interrupted iteration still counts if it got past the previous best move: anything it
      // then preferred was searched to the full new depth and beat it.
      if (iterBest !== NO_MOVE) {
        bestMove = iterBest
        bestScore = alpha
      }
      if (this.stop) break
      completed = depth
      if (alpha > MATE_THRESHOLD) break // forced win found; deeper won't improve on it
      // The next iteration costs several times this one; don't start what can't finish.
      if (now() - start > limits.timeMs * 0.5) break
    }
    return { move: bestMove, score: bestScore, depth: completed, nodes: this.nodes }
  }
}
