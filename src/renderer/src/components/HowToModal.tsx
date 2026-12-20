import { motion } from 'framer-motion'
import { IconClose, IconHelp, IconMusic, IconDevices, IconSliders, IconQueue } from './Icons'

type Props = {
  onClose: () => void
}

export function HowToModal({ onClose }: Props): React.JSX.Element {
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
              <h2>Schnelleinstieg &amp; How-To</h2>
              <p className="sp-modal-sub">So richtest du Ultimate Spotify ein und bedienst den Party-Screen</p>
            </div>
          </div>
          <button className="sp-modal-close" onClick={onClose} aria-label="Schließen">
            <IconClose className="sp-ico" />
          </button>
        </div>

        <div className="sp-modal-body sp-howto-body">
          <div className="sp-howto-grid">
            <div className="sp-howto-card">
              <div className="sp-howto-num">1</div>
              <div className="sp-howto-content">
                <h3>Spotify Soloist einrichten</h3>
                <p>
                  Ultimate Spotify zeigt den Player im Read-only-Modus an. Stelle sicher, dass der lokale Soloist-Dienst läuft (Standard: <code>ws://127.0.0.1:9090</code>) und dein Spotify-Account verbunden ist.
                </p>
              </div>
            </div>

            <div className="sp-howto-card">
              <div className="sp-howto-num">2</div>
              <div className="sp-howto-content">
                <h3>Spotify Jam &amp; QR-Code</h3>
                <p>
                  Hinterlege deinen Spotify-Jam-Link in den Einstellungen (Taste <b>F1</b>). Auf dem Hauptbildschirm erscheint sofort ein großer QR-Code, den Gäste mit dem Handy scannen können, um Songs zur Warteschlange hinzuzufügen.
                </p>
              </div>
            </div>

            <div className="sp-howto-card">
              <div className="sp-howto-num">3</div>
              <div className="sp-howto-content">
                <h3>Karaoke &amp; Songtexte</h3>
                <p>
                  Drücke <b>K</b> oder tippe auf das Cover/Lyrics, um das bildschirmfüllende Karaoke-Overlay mit Echtzeit-Synchro zu öffnen. Mit den Tasten <code>,</code> und <code>.</code> passt du den Text-Offset (ms) stufenlos an.
                </p>
              </div>
            </div>

            <div className="sp-howto-card">
              <div className="sp-howto-num">4</div>
              <div className="sp-howto-content">
                <h3>Wichtige Tastenkombinationen</h3>
                <div className="sp-howto-shortcuts">
                  <div className="sp-shortcut-row"><kbd>F1</kbd><span>Einstellungen &amp; Visuals öffnen</span></div>
                  <div className="sp-shortcut-row"><kbd>K</kbd><span>Karaoke-Vollbild ein / aus</span></div>
                  <div className="sp-shortcut-row"><kbd>H</kbd><span>Audio-Hub (Multiroom) öffnen</span></div>
                  <div className="sp-shortcut-row"><kbd>F11</kbd><span>Vollbild umschalten</span></div>
                  <div className="sp-shortcut-row"><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>N</kbd><span>Host-Skip (erzwingen)</span></div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="sp-modal-footer">
          <button className="sp-btn sp-btn--primary" onClick={onClose}>
            Alles klar, los geht's!
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
