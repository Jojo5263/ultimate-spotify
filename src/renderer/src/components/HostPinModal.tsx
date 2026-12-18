import { useState } from 'react'
import { motion } from 'framer-motion'
import { IconClose } from './Icons'

type Props = {
  onClose: () => void
  onUnlock: (pin: string) => Promise<boolean>
}

/** Schlanke PIN-Abfrage für den Host-Skip (PIN-Schutz aktiv). */
export function HostPinModal({ onClose, onUnlock }: Props): React.JSX.Element {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || !pin) return
    setBusy(true)
    setError('')
    try {
      const ok = await onUnlock(pin)
      if (!ok) {
        setError('Falsche PIN')
        setPin('')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <motion.div
      className="sp-settings-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      style={{ zIndex: 60 }}
    >
      <motion.form
        className="sp-settings-panel sp-pin-panel"
        initial={{ y: 16, scale: 0.98, opacity: 0 }}
        animate={{ y: 0, scale: 1, opacity: 1 }}
        exit={{ y: 12, scale: 0.985, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        onSubmit={(e) => void submit(e)}
      >
        <div className="sp-settings-head">
          <h2>Host-Modus</h2>
          <button type="button" className="sp-icon-btn" onClick={onClose} aria-label="Schließen">
            <IconClose width={22} height={22} />
          </button>
        </div>
        <div className="sp-field">
          <label htmlFor="hostPin">PIN eingeben, um den Host-Skip freizuschalten</label>
          <input
            id="hostPin"
            type="password"
            autoComplete="off"
            autoFocus
            spellCheck={false}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="••••"
          />
          {error ? <div className="sp-pin-error">{error}</div> : null}
        </div>
        <div className="sp-settings-actions">
          <div />
          <div className="sp-settings-buttons">
            <button type="button" className="sp-btn sp-btn--ghost" onClick={onClose}>
              Abbrechen
            </button>
            <button type="submit" className="sp-btn sp-btn--primary" disabled={busy || !pin}>
              {busy ? 'Prüfe …' : 'Entsperren'}
            </button>
          </div>
        </div>
      </motion.form>
    </motion.div>
  )
}
