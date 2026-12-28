# Fortress Besieged — project notes

Web app for the 2-player wall-and-race game (hot-seat or vs AI). TypeScript · React 18 · Vite 5 ·
Vitest · SVG board · Web Worker AI. Never use the name "Quoridor" anywhere (code, docs, files).

## Session work (committed as 3e7042d, pushed to main)

1. **Fake-3D board** (`src/components/Board.tsx`, `src/styles.css`): SVG `<defs>` gradients
   (beveled tiles, wood frame/groove, wall + pawn gradients), `feDropShadow` on walls, ground-shadow
   ellipses under pawns. Flat fills were removed from CSS — tiles/walls/pawns use `fill="url(#…)"`
   attributes; keep it that way (CSS class fills would override the attributes).

2. **Difficulty remap** — superseded by the AI rewrite below (keys are still `easy|normal|hard`).

3. **Mobile fixes**:
   - Header (`GameScreen.tsx`, `styles.css`): one line always — `nowrap`, buttons `flex:none`, headline
     ellipsizes in `.turn-text`. Previously wrapped and pushed the board down on AI turns.
   - Touch wall placement (`Board.tsx`): first tap previews, then a `.touch-actions` bar
     (Flip / Place wall / ✕) confirms; two-tap confirm also still works. `.dot-hit` invisible r=0.4
     tap targets around move dots on coarse pointers.
   - Touch `pointerdown` is attached as a **native svg listener** via `pointerDownRef`
     (`handlePointerDown`) — React's delegated synthetic events intermittently dropped a tap arriving
     right after a worker (AI) commit. Don't move it back to a React `onPointerDown` prop.
   - `onPointerLeave` ignores leaves while `awaitConfirm` is set — a stray mouse pointerleave (parked
     cursor + layout shift) used to wipe touch previews.

## AI (rewritten; `src/ai/`)

- `position.ts` — the search's own compact, mutable board (typed arrays, make/unmake, Zobrist
  hash). It duplicates the rules in `src/engine`; the test "search core agrees with the rules
  engine" compares the two on random positions. Any rule change must be made in both places.
- `search.ts` — `Searcher`: iterative-deepening PVS, TT, killers/history, LMR. Walls are picked by
  effect: only walls crossing an edge on some shortest path (the DAG) can change a distance, so
  those are searched and only those need a path search for legality; the root tries every legal
  wall. Walls that slow the opponent are listed even when they cost the mover as much — leaving
  them out produced false "forced win" scores.
- `heuristic.ts` — `evalRace(dMe, dOpp, wMe, wOpp)`: path difference + tempo + walls in hand
  (250 centi-steps for the last wall down to 100 for the tenth), and a decided-race score once a
  side has no walls.
- `ai.ts` — levels are just limits: Easy depth 2, Normal depth 4, Hard 3 s. Measured against the
  previous AI: Easy is level with old Easy, Normal is level with old Hard (and instant), Hard
  beat old Hard 14–4 at full thinking time (18 games).
- Root-only "no marking time" rule (`barredPawnMoves`): between wall placements the engine never
  steps back onto a visited square and makes at most two non-progress pawn moves.

Lessons that cost time — read before tuning:
- **Do not tune the evaluation by self-play alone.** Results are not transitive: a low wall value
  (150→80) beat every higher setting head-to-head yet lost ~1 game in 5 to the previous, much
  shallower AI, which simply kept its walls. Test candidates against an opponent of a different
  style too (the previous AI is `src/ai/` at commit `1a9bb61`).
- Match results swing by ±5 games per 100 between runs; don't read anything into less.
- Tried and dropped (both measured worse): a "path fragility" eval term (distance if the opponent
  gets one perfectly timed wall), and re-searching waiting moves two plies deeper.
- `bench/` holds the match tooling and the measurements; see `bench/README.md`.

## Rules

Checked against the published rulebook of the original board game: board, walls, pawn moves,
jump and sidestep, wall legality and the win condition all match. The rulebook is silent on a
jump towards the board edge; like most implementations we treat the edge as a wall (sidestep
allowed). The rulebook has the first move drawn by lot — the start menu's "Random" colour does
that (`Settings.randomSide`, resolved in `useGame.newGame`).

## Layout and motion

- The board is sized from the window height (`--board` = `--vh` − `--chrome` in `styles.css`), so
  the whole board shows without scrolling. **Anything added above or below the board must be added
  to `--chrome`**. Messages belong in Board's `note` line, which replaces the step counts instead
  of taking new space; the touch confirm bar replaces that line too.
- Pawns are positioned with a CSS transform on `.pawn-group` (viewBox units as px) so moves slide;
  `.wall` animates on mount only. Both take 0.24s — keep them under `MIN_AI_THINK_MS` (300).
  `prefers-reduced-motion` turns them off.
- New game and Menu ask first (`ConfirmDialog`) when a game is in progress.
- Menu choices have titles only, no sub-text (`scripts/verify-ui.mjs` checks this).

## Verification

- `npm test`, `npm run build` — must stay green.
- Headless UI scripts (need `npm run dev -- --port 5180 --strictPort --host 127.0.0.1` running;
  `--host 127.0.0.1` required because scripts hit 127.0.0.1 and Vite may bind IPv6-only otherwise):
  `scripts/verify-mobile.mjs` (mobile header stability + touch wall bar — expect 6/6 OK),
  `scripts/verify-touch-highlight.mjs`, `scripts/screenshot.mjs`, `scripts/verify-colors.mjs`.
- LAN access for real devices: `npm run dev -- --host`.
