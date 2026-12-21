import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import type { HubOutputInfo, HubStatus } from '@shared/types'
import { IconClose, IconDevices, IconPlay, IconPause } from './Icons'

type Props = {
  status: HubStatus | null
  onClose: () => void
  onStart: () => void
  onStop: () => void
  onToggle: (sink: string, enabled: boolean) => void
  onDelay: (sink: string, ms: number) => void
  onDefault: (on: boolean) => void
}

function prettyName(name: string): string {
  if (/bluez/i.test(name)) return 'Bluetooth-Ausgang'
  if (/hdmi/i.test(name)) return 'HDMI-Ausgang'
  if (/usb/i.test(name)) return 'USB-Audio'
  return 'Audio-Ausgang'
}

function OutputRow({
  output,
  onToggle,
  onDelay
}: {
  output: HubOutputInfo
  onToggle: (sink: string, enabled: boolean) => void
  onDelay: (sink: string, ms: number) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(output.latencyMs))

  useEffect(() => {
    setDraft(String(output.latencyMs))
  }, [output.name, output.latencyMs])

  const commit = (): void => {
    const value = Number(draft)
    if (Number.isFinite(value) && Math.round(value) !== output.latencyMs) {
      onDelay(output.name, Math.max(0, Math.min(5000, Math.round(value))))
    } else {
      setDraft(String(output.latencyMs))
    }
  }

  return (
    <li className={`sp-hub-output${output.enabled ? '' : ' is-off'}`}>
      <button
        type="button"
        role="switch"
        aria-checked={output.enabled}
        aria-label={`${prettyName(output.name)} ${output.enabled ? 'deaktivieren' : 'aktivieren'}`}
        className={`sp-hub-switch${output.enabled ? ' is-on' : ''}`}
        onClick={() => onToggle(output.name, !output.enabled)}
      >
        <span className="sp-hub-switch-knob" />
      </button>
      <div className="sp-hub-output-meta">
        <div className="sp-hub-output-name" title={output.name}>
          {prettyName(output.name)}
          {output.running ? <span className="sp-hub-running-dot" aria-label="läuft" /> : null}
        </div>
        <div className="sp-hub-output-sub" title={output.name}>
          {output.name}
        </div>
      </div>
      <label className="sp-hub-delay">
        <span>Latenz</span>
        <input
          type="number"
          min={0}
          max={5000}
          step={10}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
          aria-label={`Latenz von ${prettyName(output.name)} in Millisekunden`}
        />
        <span>ms</span>
      </label>
      <span className="sp-hub-comp">
        {output.compensationMs != null
          ? output.compensationMs > 0
            ? `Ausgleich +${output.compensationMs} ms`
            : 'Tempo'
          : '—'}
      </span>
    </li>
  )
}

export function HubOverlay({ status, onClose, onStart, onStop, onToggle, onDelay, onDefault }: Props): React.JSX.Element {
  const running = Boolean(status?.running)
  const isDefault = Boolean(status && status.defaultSink === status.masterSink)
  const unsupported = status?.supported === false

  return (
    <motion.div
      className="sp-hub-backdrop"
      role="dialog"
      aria-label="Audio-Hub"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <motion.div
        className="sp-hub-panel"
        initial={{ y: 16, scale: 0.98, opacity: 0 }}
        animate={{ y: 0, scale: 1, opacity: 1 }}
        exit={{ y: 12, scale: 0.985, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        <div className="sp-hub-head">
          <div className="sp-hub-title">
            <IconDevices className="sp-ico" />
            <div>
              <h2>Audio-Hub</h2>
              <p>Eine Quelle — synchron auf alle Ausgänge</p>
            </div>
          </div>
          <button type="button" className="sp-icon-btn" onClick={onClose} aria-label="Hub schließen">
            <IconClose width={22} height={22} />
          </button>
        </div>

        <div className="sp-hub-master">
          <span className={`sp-karaoke-playstate${running ? '' : ' is-paused'}`}>
            <span className="sp-karaoke-dot" />
            {status == null ? 'Lade…' : unsupported ? 'Nicht unterstützt' : running ? 'Läuft' : 'Gestoppt'}
          </span>
          {running ? (
            <button type="button" className="sp-btn sp-btn--ghost" onClick={onStop}>
              <IconPause width={16} height={16} /> Hub stoppen
            </button>
          ) : (
            <button
              type="button"
              className="sp-btn sp-hub-start"
              onClick={onStart}
              disabled={!status || unsupported}
            >
              <IconPlay width={16} height={16} /> Hub starten
            </button>
          )}
          <button
            type="button"
            className="sp-btn sp-btn--ghost"
            onClick={() => onDefault(!isDefault)}
            disabled={!status || unsupported}
            title="Leitet den System-Standardausgang (Soloist/Spotify) durch den Hub-Master"
          >
            {isDefault ? 'Standard-Ausgang: Hub-Master (an)' : 'Als Standard-Ausgang nutzen'}
          </button>
        </div>

        {unsupported ? (
          <p className="sp-hub-hint">
            {status?.unsupportedReason ??
              'Der Audio-Hub braucht PipeWire/PulseAudio und ist nur unter Linux verfügbar.'}
          </p>
        ) : (
          <p className="sp-hub-hint">
            Der langsamste Ausgang (meist Bluetooth) gibt das Tempo vor – alle anderen werden automatisch um die
            Differenz verzögert. Stelle die Latenz pro Gerät ein (Bluetooth typisch 150–300 ms).
          </p>
        )}

        {!status ? (
          <p className="sp-hub-empty">Ausgänge werden geladen …</p>
        ) : unsupported ? (
          <p className="sp-hub-empty">Kein Audio-Hub auf dieser Plattform – Soloist/Spotify spielt direkt über das Standard-Ausgabegerät.</p>
        ) : status.outputs.length === 0 ? (
          <p className="sp-hub-empty">Keine Audio-Ausgänge gefunden.</p>
        ) : (
          <ul className="sp-hub-outputs">
            {status.outputs.map((output) => (
              <OutputRow key={output.name} output={output} onToggle={onToggle} onDelay={onDelay} />
            ))}
          </ul>
        )}

        <div className="sp-settings-shortcuts sp-hub-foot">
          <span>
            <kbd>H</kbd> Audio-Hub
          </span>
          <span>
            <kbd>Esc</kbd> Schließen
          </span>
        </div>
      </motion.div>
    </motion.div>
  )
}
