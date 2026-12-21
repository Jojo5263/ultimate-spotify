import { motion } from 'framer-motion'
import { IconClose, IconHelp } from './Icons'
import { WelcomeContent } from './WelcomeContent'

type Props = {
  /** Schließen ohne Bestätigung (Esc, Klick daneben, X). Zählt beim Welcome-Bildschirm nicht als „gesehen“. */
  onClose: () => void
  /** „Los geht's“ – bestätigt die Anleitung (wird dann nicht mehr automatisch gezeigt). */
  onConfirm: () => void
  /** welcome = Erstart-Dialog mit „Später ansehen“; howto = normaler Hilfe-Aufruf über den ?-Button. */
  variant?: 'welcome' | 'howto'
}

export function HowToModal({ onClose, onConfirm, variant = 'howto' }: Props): React.JSX.Element {
  const isWelcome = variant === 'welcome'
  return (
    <motion.div
      className="sp-modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onClick={onClose}
    >
      <motion.div
        className="sp-modal sp-howto-modal"
        initial={{ opacity: 0, scale: 0.95, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 16 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sp-modal-header">
          <div className="sp-modal-title-wrap">
            <div className="sp-modal-icon">
              <IconHelp className="sp-ico" />
            </div>
            <div>
              <h2>{isWelcome ? 'Willkommen bei Ultimate Spotify' : 'Anleitung & Schnelleinstieg'}</h2>
              <p className="sp-modal-sub">
                {isWelcome
                  ? 'Alles Wichtige, einfach erklärt – in wenigen Schritten startklar'
                  : 'Alles Wichtige zur Bedienung – jederzeit hier nachlesen'}
              </p>
            </div>
          </div>
          <button className="sp-modal-close" onClick={onClose} aria-label="Schließen">
            <IconClose className="sp-ico" />
          </button>
        </div>

        <div className="sp-modal-body sp-howto-body">
          <WelcomeContent />
        </div>

        <div className="sp-modal-footer">
          {isWelcome ? (
            <button className="sp-btn sp-btn--ghost" onClick={onClose}>
              Später ansehen
            </button>
          ) : null}
          <button className="sp-btn sp-btn--primary" onClick={onConfirm} autoFocus>
            {isWelcome ? "Los geht's!" : "Alles klar, los geht's!"}
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
