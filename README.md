# Fortress Besieged

A web app for playing **Fortress Besieged** — a 2-player abstract wall-and-race game — hot-seat for
two humans, or human vs. computer with three difficulty levels. 100% client-side: no backend,
deployable as a static site.

## Play

```bash
npm install
npm run dev      # http://localhost:5170
```

Build a static bundle:

```bash
npm run build    # outputs to dist/
npm run preview  # serve the production build locally
```

### Deploy

This is a static site with no backend; `base: './'` is set so the build works at any path.

- **GitHub Pages (automated):** push to `main` — the included workflow
  `.github/workflows/deploy.yml` builds and deploys. In repo Settings → Pages, set Source to "GitHub Actions".
- **Any static host** (Netlify, Vercel, Cloudflare Pages, S3, …): run `npm run build`, then serve the `dist/` folder.

## Rules

Two players, a 9×9 board, ten walls each. Pawns start in the middle of opposite edges; the first
to reach any square of the far edge wins.

- **A turn** is one pawn move or one wall. A player with no walls left must move.
- **Pawns** move one square up, down, left or right — never diagonally, never through a wall.
- **Walls** are two squares long and sit in the grooves between squares. They may not overlap or
  cross another wall, and may never close off a pawn's last route to its goal edge — either
  pawn's, including your own.
- **Face to face:** when the pawns stand on neighbouring squares with no wall between them, the
  player to move may jump over the other pawn to the square straight behind it. If a wall or the
  board edge is behind that pawn, the jump goes to its left or right instead (where no wall is in
  the way). This is the only diagonal move in the game.
- **Who starts:** White moves first. Against the computer you pick White or Black, or choose
  *Random* to have the colours drawn for each game.

## Modes

| Mode | Description |
| --- | --- |
| **Hot-seat** | Two humans share one device. |
| **vs Computer — Easy** | Looks 2 moves ahead (its move and your reply). Plays sensibly but has no foresight — a relaxed casual game. Answers instantly. |
| **vs Computer — Normal** | Looks 4 moves ahead, enough to see simple wall combinations and to stop yours. Answers instantly. |
| **vs Computer — Hard** | Thinks for about 3 seconds and looks as far as it can in that time — usually 10 moves or more. Plans walls anywhere on the board, keeps walls in reserve for the endgame, and counts out races exactly. |

All three levels run the same engine and differ only in how far it may look ahead. It runs in a
**Web Worker**, so the UI stays responsive while it thinks.

## Architecture

The app is layered so the rules engine and AI are pure, reusable, and fully unit-tested —
independent of React or the DOM.

```
src/
  engine/        Pure rules engine (TypeScript, zero deps)
    types.ts       Board/cell/wall/move types + constants
    board.ts       Wall & edge model, geometric legality (overlap/crossing)
    pathfind.ts    BFS shortest-path + reachability (drives wall legality)
    moves.ts       Pawn move generation (jump + diagonal sidestep), wall path-legality
    game.ts        State lifecycle: init / applyMove / win detection / replay
    notation.ts    Algebraic move notation for the move list
  ai/            Bot
    position.ts     Compact mutable board for the search: typed arrays, make/unmake, hashing
    search.ts       Iterative-deepening search, wall selection, move ordering, time control
    heuristic.ts    Evaluation: race difference, tempo, value of walls in hand
    ai.ts           Difficulty levels (easy / normal / hard)
    worker.ts       Web Worker entry
  components/    React UI (SVG board, sidebar, start menu, game screen)
  hooks/useGame.ts  State, AI worker glue, undo, localStorage persistence
```

### How the AI works

- **Its own board.** The rules engine is immutable, which suits the UI but is far too slow to
  search with. The AI mirrors the same rules on flat typed arrays with make/unmake and an
  incrementally updated hash; a test checks its move generator against the rules engine on
  thousands of random positions.
- **Walls chosen by effect, not by distance from a pawn.** Only a wall that crosses a square-to-
  square step lying on some shortest path can lengthen that path, so those are the walls the
  search looks at — anywhere on the board — and the only ones that need a path search to prove
  they are legal. At the root every legal wall is considered.
- **Search.** Iterative-deepening principal-variation search with a transposition table, killer
  and history move ordering, and late-move reductions. Positions one move from the horizon are
  scored directly from numbers the move generator already produced.
- **Evaluation.** Difference in shortest paths, a bonus for having the move, and the value of
  walls still in hand — the last few walls count for much more than the first. Once a side has
  no walls left the race is simply counted out.
- **No marking time.** Between two wall placements the engine will not step back onto a square
  it has already stood on, and may make at most two pawn moves that bring it no closer to its
  goal. Without this a deep search hovers in front of a passage it fears will be walled.

### Key engine guarantees

- **Wall legality** = geometric placement (no overlap, no crossing) **and** a BFS connectivity
  check confirming every player still has a path to their goal edge.
- **Pawn movement** correctly handles straight jumps and diagonal side-steps at blocked/edge cells.
- All state transitions are **immutable**; `applyMove` clones before mutating.

## Testing

```bash
npm test         # unit + integration tests
```

The suite covers the rule edge cases (jump, diagonal sidestep, enclosure rejection, geometry,
win/notation), checks the AI's fast board against the rules engine, and plays **full games of AI
self-play** to prove the engine+bot loop only ever emits legal moves and always reaches a terminal
state.

A headless browser smoke test (`scripts/smoke.mjs`, `scripts/verify-clicks.mjs`) drives the real UI
in Chrome via `puppeteer-core` — handy for catching UI/worker regressions:

```bash
npm run dev   # in one terminal
node scripts/verify-clicks.mjs
```

## Tech

TypeScript · React 18 · Vite 5 · Vitest · SVG board · Web Workers. No runtime backend.
