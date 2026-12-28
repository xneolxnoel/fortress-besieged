import { useState } from 'react'
import { Board } from './Board'
import { ConfirmDialog } from './ConfirmDialog'
import { Sidebar } from './Sidebar'
import { playerLabel, type GameState, type Player } from '../engine'
import type { UseGame } from '../hooks/useGame'

export function GameScreen({ game }: { game: UseGame }) {
  const { state, settings, thinking, paused, muted, canUndo, playMove, undo, newGame, goMenu, toggleMuted } =
    game

  const interactive =
    state.status === 'playing' &&
    !thinking &&
    (settings.mode === 'hotseat' || state.turn !== settings.aiSide)

  const headline = headlineFor(state, settings, thinking, paused)

  // Starting over and going to the menu both discard the game, so ask first while one is under
  // way. Nothing is lost before the first move or once the game is over.
  const [leaving, setLeaving] = useState<'new' | 'menu' | null>(null)
  const inProgress = state.status === 'playing' && state.history.length > 0
  const leave = (to: 'new' | 'menu') => {
    setLeaving(null)
    if (to === 'new') newGame(settings)
    else goMenu()
  }
  const requestLeave = (to: 'new' | 'menu') => (inProgress ? setLeaving(to) : leave(to))

  return (
    <div className={`game ${paused ? 'is-paused' : ''}`}>
      <header className="game-head">
        <button type="button" className="ghost small" onClick={() => requestLeave('menu')}>
          ‹ Menu
        </button>
        <div className={`turn-line turn-${state.turn}`}>
          <span className={`chip chip-${state.turn}`} />
          <span className="turn-text">{headline}</span>
        </div>
        <div className="head-right">
          <button
            type="button"
            className="ghost small icon-btn"
            onClick={toggleMuted}
            aria-pressed={muted}
            title={muted ? 'Sound off — click to enable' : 'Sound on — click to mute'}
          >
            {muted ? '🔇' : '🔊'}
          </button>
          <span className="mode-tag">{settings.mode === 'ai' ? 'vs Computer' : 'Hot-seat'}</span>
        </div>
      </header>

      <div className="play-area">
        <Board
          state={state}
          interactive={interactive}
          onMove={playMove}
          note={
            paused && state.status === 'playing' ? 'Paused — undo again, or make your move to resume.' : undefined
          }
        />
        <Sidebar
          state={state}
          settings={settings}
          thinking={thinking}
          canUndo={canUndo}
          onUndo={undo}
          onNewGame={() => requestLeave('new')}
          onMenu={() => requestLeave('menu')}
        />
      </div>

      {leaving && (
        <ConfirmDialog
          title={leaving === 'new' ? 'Start a new game?' : 'Leave this game?'}
          body="The game in progress will be lost."
          confirmLabel={leaving === 'new' ? 'New game' : 'Leave game'}
          onConfirm={() => leave(leaving)}
          onCancel={() => setLeaving(null)}
        />
      )}
    </div>
  )
}

function headlineFor(
  state: GameState,
  settings: UseGame['settings'],
  thinking: boolean,
  paused: boolean,
): string {
  if (state.status === 'white-wins') return `${playerLabel('white')} wins`
  if (state.status === 'black-wins') return `${playerLabel('black')} wins`
  if (paused) return 'Paused'
  if (thinking) return 'Computer is thinking…'
  if (settings.mode === 'ai') {
    return state.turn === settings.aiSide ? "Computer's move" : 'Your move'
  }
  return `${playerLabel(state.turn as Player)} to move`
}
