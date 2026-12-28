// Render a position after a notation move list. usage: vite-node bench/show.ts -- "e2 e8 d3h ..." [n]
import { applyMove, initialState, playerDistance, type GameState, type Move } from '../src/engine'
export function parse(tok: string, player: 'white' | 'black'): Move {
  const t = tok.replace(/\(.*\)/, '')
  const x = t.charCodeAt(0) - 97, y = Number(t[1]) - 1
  if (t.length === 2) return { type: 'pawn', player, to: { x, y } }
  return { type: 'wall', player, x, y, orientation: t[2] === 'h' ? 'H' : 'V' }
}
export function fromMoves(str: string, n = 1e9): GameState {
  let s = initialState()
  for (const tok of str.split(/\s+/).filter((t) => t && t !== '|').slice(0, n)) s = applyMove(s, parse(tok, s.turn))
  return s
}
export function render(s: GameState): string {
  const out: string[] = []
  for (let y = 8; y >= 0; y--) {
    let row = `${y + 1} `
    for (let x = 0; x < 9; x++) {
      const w = s.positions.white.x === x && s.positions.white.y === y
      const b = s.positions.black.x === x && s.positions.black.y === y
      row += w ? 'W' : b ? 'B' : '.'
      const v = x < 8 && ((y < 8 && s.walls.vertical[x][y]) || (y > 0 && s.walls.vertical[x][y - 1]))
      row += v ? '|' : ' '
    }
    out.push(row)
    if (y > 0) {
      let sep = '  '
      for (let x = 0; x < 9; x++) {
        const h = (x < 8 && s.walls.horizontal[x][y - 1]) || (x > 0 && s.walls.horizontal[x - 1][y - 1])
        sep += h ? '-' : ' '
        sep += x < 8 && (s.walls.horizontal[x][y - 1]) ? '-' : x < 8 && s.walls.vertical[x][y - 1] ? '|' : ' '
      }
      out.push(sep)
    }
  }
  out.push('  a b c d e f g h i')
  out.push(`turn ${s.turn}  walls W${s.wallsLeft.white} B${s.wallsLeft.black}  dist W${playerDistance('white', s.positions.white, s.walls)} B${playerDistance('black', s.positions.black, s.walls)}`)
  return out.join('\n')
}
if (process.env.SHOW) {
  const args = process.argv.slice(2).filter((a) => a !== '--')
  console.log(render(fromMoves(args[0], args[1] ? Number(args[1]) : 1e9)))
}
