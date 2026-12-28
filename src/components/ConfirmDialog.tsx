import { useEffect, useRef } from 'react'

interface ConfirmDialogProps {
  title: string
  body: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}

/** Modal yes/no question. Native <dialog>: Esc cancels, focus is trapped and then restored. */
export function ConfirmDialog({ title, body, confirmLabel, onConfirm, onCancel }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-body"
      onCancel={(e) => {
        e.preventDefault() // let React unmount it, so state and DOM can't disagree
        onCancel()
      }}
      onClick={(e) => {
        if (e.target === ref.current) onCancel() // the backdrop; the content sits in its own box
      }}
    >
      <div className="confirm-box">
        <h2 id="confirm-title">{title}</h2>
        <p id="confirm-body">{body}</p>
        <div className="confirm-actions">
          {/* First in order, so it takes initial focus: a stray Enter keeps the game. */}
          <button type="button" onClick={onCancel}>
            Keep playing
          </button>
          <button type="button" className="danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  )
}
