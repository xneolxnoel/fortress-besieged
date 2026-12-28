import { useState } from 'react'
import { opponent, type Player } from '../engine'
import type { Difficulty, Settings } from '../types'
import { DIFFICULTY_LABELS } from '../types'

interface StartMenuProps {
  initial: Settings
  onStart: (s: Settings) => void
}

const DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard']

export function StartMenu({ initial, onStart }: StartMenuProps) {
  const [mode, setMode] = useState<Settings['mode']>(initial.mode)
  const [difficulty, setDifficulty] = useState<Difficulty>(initial.difficulty)
  // White always moves first, so choosing a colour is choosing who starts; "Random" draws it.
  const [side, setSide] = useState<Player | 'random'>(
    initial.randomSide ? 'random' : opponent(initial.aiSide),
  )

  const start = () => {
    const settings: Settings =
      mode === 'ai'
        ? side === 'random'
          ? { mode, difficulty, aiSide: initial.aiSide, randomSide: true } // drawn in newGame
          : { mode, difficulty, aiSide: opponent(side), randomSide: false }
        : { mode, difficulty, aiSide: 'black' }
    onStart(settings)
  }

  return (
    <div className="menu">
      <header className="menu-head">
        <h1 className="title">Fortress Besieged</h1>
        <p className="subtitle">Race your pawn to the far edge, wall by wall.</p>
      </header>

      <section className="menu-block">
        <h2>1 · Mode</h2>
        <div className="choice-row">
          <Choice on={mode === 'hotseat'} onClick={() => setMode('hotseat')} title="Two players" />
          <Choice on={mode === 'ai'} onClick={() => setMode('ai')} title="Play the computer" />
        </div>
      </section>

      {mode === 'ai' && (
        <>
          <section className="menu-block">
            <h2>2 · Difficulty</h2>
            <div className="choice-row three">
              {DIFFICULTIES.map((d) => (
                <Choice
                  key={d}
                  on={difficulty === d}
                  onClick={() => setDifficulty(d)}
                  title={DIFFICULTY_LABELS[d]}
                />
              ))}
            </div>
          </section>

          <section className="menu-block">
            <h2>3 · Your colour</h2>
            <div className="choice-row three">
              <Choice on={side === 'white'} onClick={() => setSide('white')} title="White" sub="moves first" />
              <Choice on={side === 'black'} onClick={() => setSide('black')} title="Black" sub="moves second" />
              <Choice on={side === 'random'} onClick={() => setSide('random')} title="Random" sub="drawn each game" />
            </div>
          </section>
        </>
      )}

      <button type="button" className="start-btn" onClick={start}>
        Start game →
      </button>
    </div>
  )
}

function Choice({
  on,
  onClick,
  title,
  sub,
}: {
  on: boolean
  onClick: () => void
  title: string
  sub?: string
}) {
  return (
    <button type="button" className={`choice ${on ? 'on' : ''}`} onClick={onClick} aria-pressed={on}>
      <span className="choice-title">{title}</span>
      {sub && <span className="choice-sub">{sub}</span>}
    </button>
  )
}
