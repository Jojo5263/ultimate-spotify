import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import type { DisplayInfo, HubStatus, Settings } from '@shared/types'
import { IconClose } from '../components/Icons'

type Props = {
  settings: Settings
  onClose: () => void
  onOpenHub?: () => void
}

export function SettingsOverlay({ settings, onClose, onOpenHub }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<Settings>(settings)
  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  const [saving, setSaving] = useState(false)
  const [soloistKeyDraft, setSoloistKeyDraft] = useState('')
  const [pinDraft, setPinDraft] = useState('')
  const [hasPin, setHasPin] = useState(false)
  const [pinMsg, setPinMsg] = useState('')
  const [soloistKeyConfigured, setSoloistKeyConfigured] = useState(false)
  const [hubStatus, setHubStatus] = useState<HubStatus | null>(null)
  const [restarting, setRestarting] = useState(false)
  const [restartMsg, setRestartMsg] = useState('')

  useEffect(() => {
    let alive = true
    void window.partyfy
      .getDisplays()
      .then((list) => {
        if (alive) setDisplays(list)
      })
      .catch(() => undefined)
    void window.partyfy
      .getSoloistKeyStatus()
      .then((status) => {
        if (alive) setSoloistKeyConfigured(status.configured)
      })
      .catch(() => undefined)
    void window.partyfy
      .getHostStatus()
      .then((status) => {
        if (alive) setHasPin(status.hasPin)
      })
      .catch(() => undefined)
    void window.partyfy
      .getHubStatus()
      .then((status) => {
        if (alive) setHubStatus(status)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const update = <K extends keyof Settings>(key: K, value: Settings[K]): void => {
    setDraft((d) => ({ ...d, [key]: value }))
  }

  const restartSoloist = async (): Promise<void> => {
    setRestarting(true)
    setRestartMsg('')
    try {
      const result = await window.partyfy.restartSoloist()
      setRestartMsg(result.ok ? 'Soloist wurde neu gestartet.' : `Fehler: ${result.error ?? 'unbekannt'}`)
    } catch (err) {
      setRestartMsg(`Fehler: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRestarting(false)
    }
  }

  const hubLine = !hubStatus
    ? 'Status wird geladen …'
    : `${hubStatus.running ? 'Läuft' : 'Gestoppt'} · ${hubStatus.outputs.filter((o) => o.enabled).length} Ausgang/Ausgänge aktiv · Standard: ${hubStatus.defaultSink ?? '—'}`

  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      if (soloistKeyDraft.trim()) {
        await window.partyfy.setSoloistKey(soloistKeyDraft.trim())
      }
      const next = await window.partyfy.setSettings({
        ...draft,
        soloistUrl: draft.soloistUrl.trim() || 'ws://127.0.0.1:9090',
        jamUrl: draft.jamUrl.trim(),
        tickerText: draft.tickerText.trim(),
        blur: Math.max(0, Math.min(100, draft.blur)),
        lyricOffsetMs: Math.max(-10000, Math.min(10000, Math.round(draft.lyricOffsetMs ?? 0))),
        karaokeMode: draft.karaokeMode === 'line' ? 'line' : 'precise'
      })
      if ((next.displayId ?? null) !== (settings.displayId ?? null)) {
        await window.partyfy.setWindowMode({ displayId: next.displayId })
      }
      onClose()
    } finally {
      setSaving(false)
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
    >
      <motion.form
        className="sp-settings-panel"
        initial={{ y: 16, scale: 0.98, opacity: 0 }}
        animate={{ y: 0, scale: 1, opacity: 1 }}
        exit={{ y: 12, scale: 0.985, opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="sp-settings-head">
          <h2>Einstellungen</h2>
          <button type="button" className="sp-icon-btn" onClick={onClose} aria-label="Schließen">
            <IconClose width={22} height={22} />
          </button>
        </div>

        <div className="sp-settings-grid">
          <div className="sp-field">
            <label htmlFor="jamUrl">Spotify-Jam-Link</label>
            <input
              id="jamUrl"
              type="text"
              autoFocus
              spellCheck={false}
              placeholder="https://spotify.link/… (aus Spotify → Jam teilen)"
              value={draft.jamUrl}
              onChange={(e) => update('jamUrl', e.target.value)}
            />
            <div className="sp-field-hint">
              Wird auf dem Startbildschirm als QR-Code angezeigt. Gäste scannen ihn und landen direkt im Jam.
            </div>
          </div>

          <div className="sp-field">
            <label htmlFor="tickerText">Ticker</label>
            <input
              id="tickerText"
              type="text"
              placeholder="z. B. Willkommen bei Joshuas Geburtstag"
              value={draft.tickerText}
              onChange={(e) => update('tickerText', e.target.value)}
            />
            <div className="sp-field-hint">Kurzer Begrüßungstext, der im Hintergrund hinterlegt wird. Leer lassen = aus.</div>
          </div>

          <div className="sp-field-row">
            <div className="sp-field sp-field--grow">
              <label htmlFor="soloistUrl">Soloist WebSocket</label>
              <input
                id="soloistUrl"
                type="text"
                spellCheck={false}
                placeholder="ws://127.0.0.1:9090"
                value={draft.soloistUrl}
                onChange={(e) => update('soloistUrl', e.target.value)}
              />
            </div>
            <div className="sp-field sp-field--display">
              <label htmlFor="displayId">Bildschirm</label>
              <select
                id="displayId"
                value={draft.displayId === null ? '' : String(draft.displayId)}
                onChange={(e) => update('displayId', e.target.value === '' ? null : Number(e.target.value))}
              >
                <option value="">Automatisch (Haupt)</option>
                {displays.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="sp-field">
            <label htmlFor="blur">Hintergrund-Blur · {Math.round(draft.blur)} px</label>
            <input
              id="blur"
              type="range"
              min={0}
              max={100}
              step={1}
              value={draft.blur}
              onChange={(e) => update('blur', Number(e.target.value))}
            />
          </div>

          <div className="sp-field">
            <label htmlFor="lyricOffsetMs">
              Karaoke-Zeitversatz (global) · {draft.lyricOffsetMs && draft.lyricOffsetMs > 0 ? '+' : ''}
              {((draft.lyricOffsetMs ?? 0) / 1000).toFixed(2)} s
            </label>
            <input
              id="lyricOffsetMs"
              type="range"
              min={-10000}
              max={10000}
              step={50}
              value={draft.lyricOffsetMs ?? 0}
              onChange={(e) => update('lyricOffsetMs', Number(e.target.value))}
            />
            <div className="sp-field-hint">
              Gleicht Verzögerungen durch TV-Bildverarbeitung, Bluetooth oder Soundbar aus (+ = Text früher, − = später).
              Bleibt beim Songwechsel immer auf demselben Wert; im Karaoke-Modus per Slider oder ,/. feinjustierbar.
            </div>
          </div>

          <div className="sp-field">
            <label>Karaoke-Modus</label>
            <div className="sp-mode-toggle" role="radiogroup" aria-label="Karaoke-Modus">
              <button
                type="button"
                role="radio"
                aria-checked={(draft.karaokeMode ?? 'precise') === 'precise'}
                className={(draft.karaokeMode ?? 'precise') === 'precise' ? 'is-active' : ''}
                onClick={() => update('karaokeMode', 'precise')}
              >
                Genau
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={draft.karaokeMode === 'line'}
                className={draft.karaokeMode === 'line' ? 'is-active' : ''}
                onClick={() => update('karaokeMode', 'line')}
              >
                Nur Zeile
              </button>
            </div>
            <div className="sp-field-hint">
              Genau: Die Füllung folgt der exakten Position (Wort für Wort). Zeilenmodus: Es wird einfach nur die
              aktuelle Zeile komplett markiert.
            </div>
          </div>

          <div className="sp-field">
            <label htmlFor="soloistKey">Soloist API-Key{soloistKeyConfigured ? ' · hinterlegt' : ''}</label>
            <input
              id="soloistKey"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={soloistKeyConfigured ? '•••••••• (neu eingeben zum Ersetzen)' : 'Key eingeben'}
              value={soloistKeyDraft}
              onChange={(e) => setSoloistKeyDraft(e.target.value)}
            />
            <div className="sp-field-hint">
              Wird lokal in <code>~/.local/share/soloist/credentials/api_key</code> gespeichert (0600), nie im Repo.
              Nach dem Ändern Soloist neu starten.
            </div>
            <div className="sp-settings-row-actions">
              <button type="button" className="sp-btn sp-btn--ghost" onClick={() => void restartSoloist()} disabled={restarting}>
                {restarting ? 'Startet …' : 'Soloist neu starten'}
              </button>
              {restartMsg ? <span className="sp-field-hint">{restartMsg}</span> : null}
            </div>
          </div>

          <div className="sp-field">
            <label>Audio-Hub</label>
            <div className="sp-field-hint">{hubLine}</div>
            {onOpenHub ? (
              <div className="sp-settings-row-actions">
                <button type="button" className="sp-btn sp-btn--ghost" onClick={onOpenHub}>
                  Audio-Hub öffnen (H)
                </button>
              </div>
            ) : null}
          </div>

          <label className="sp-checkbox-row">
            <input
              type="checkbox"
              checked={draft.visualizerEnabled ?? true}
              onChange={(e) => update('visualizerEnabled', e.target.checked)}
            />
            <span>
              <b>Audio-Visualizer</b>
              <span className="sp-field-hint">Pulsierende Balken als Hintergrund passend zur Musik (Now Playing und Idle).</span>
            </span>
          </label>

          <label className="sp-checkbox-row">
            <input
              type="checkbox"
              checked={draft.mainLyricsEnabled ?? true}
              onChange={(e) => update('mainLyricsEnabled', e.target.checked)}
            />
            <span>
              <b>Lyrics im Hauptbildschirm</b>
              <span className="sp-field-hint">Aktuelle Zeile direkt im Now-Playing-Bildschirm anzeigen (zusätzlich zum Karaoke-Modus mit K).</span>
            </span>
          </label>

          <div className="sp-field">
            <label>Fade zwischen Songs</label>
            <div className="sp-mode-toggle" role="radiogroup" aria-label="Fade-Modus">
              <button
                type="button"
                role="radio"
                aria-checked={!(draft.autoFadeEnabled ?? true)}
                className={!(draft.autoFadeEnabled ?? true) ? 'is-active' : ''}
                onClick={() => update('autoFadeEnabled', false)}
              >
                Aus
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={(draft.autoFadeEnabled ?? true) && (draft.autoFadeMode ?? 'soft') === 'soft'}
                className={(draft.autoFadeEnabled ?? true) && (draft.autoFadeMode ?? 'soft') === 'soft' ? 'is-active' : ''}
                onClick={() => {
                  update('autoFadeEnabled', true)
                  update('autoFadeMode', 'soft')
                }}
              >
                Sanft
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={(draft.autoFadeEnabled ?? true) && draft.autoFadeMode === 'dj'}
                className={(draft.autoFadeEnabled ?? true) && draft.autoFadeMode === 'dj' ? 'is-active' : ''}
                onClick={() => {
                  update('autoFadeEnabled', true)
                  update('autoFadeMode', 'dj')
                }}
              >
                DJ-Blend
              </button>
            </div>
            <div className="sp-field-hint">
              Sanft: weich aus- und einblenden. DJ-Blend: Outro bleibt lange präsent, harter Cut in den nächsten Song.
            </div>
          </div>

          <div className="sp-field">
            <label htmlFor="autoFadeSec">Fade-Dauer · {draft.autoFadeSec ?? 4} s</label>
            <input
              id="autoFadeSec"
              type="range"
              min={2}
              max={8}
              step={1}
              value={draft.autoFadeSec ?? 4}
              onChange={(e) => update('autoFadeSec', Number(e.target.value))}
            />
          </div>

          <div className="sp-field">
            <label>Vote-Skip &amp; Host-Skip</label>
            <label className="sp-checkbox-row">
              <input
                type="checkbox"
                checked={draft.voteSkipEnabled ?? true}
                onChange={(e) => update('voteSkipEnabled', e.target.checked)}
              />
              <span>
                <b>Vote-Skip aktiv</b>
                <span className="sp-field-hint">Reguläre Skip-Klicks zählen als Stimme; der Song wechselt erst ab der Schwelle.</span>
              </span>
            </label>
            <div className="sp-mode-toggle" role="radiogroup" aria-label="Vote-Modus" style={{ marginTop: 8 }}>
              <button
                type="button"
                role="radio"
                aria-checked={(draft.voteMode ?? 'fixed') === 'fixed'}
                className={(draft.voteMode ?? 'fixed') === 'fixed' ? 'is-active' : ''}
                onClick={() => update('voteMode', 'fixed')}
              >
                Fest
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={draft.voteMode === 'ratio'}
                className={draft.voteMode === 'ratio' ? 'is-active' : ''}
                onClick={() => update('voteMode', 'ratio')}
              >
                Prozent
              </button>
            </div>
            <label style={{ display: 'block', marginTop: 12 }}>
              Stimmen (fest) · {draft.voteFixedThreshold ?? 3}
              <input
                type="range"
                min={1}
                max={10}
                step={1}
                value={draft.voteFixedThreshold ?? 3}
                onChange={(e) => update('voteFixedThreshold', Number(e.target.value))}
                style={{ width: '100%' }}
              />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Anteil aktiver Nutzer · {Math.round((draft.voteRatio ?? 0.5) * 100)} %
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.1}
                value={draft.voteRatio ?? 0.5}
                onChange={(e) => update('voteRatio', Number(e.target.value))}
                style={{ width: '100%' }}
              />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Mindeststimmen · {draft.voteMinVotes ?? 1}
              <input
                type="range"
                min={1}
                max={5}
                step={1}
                value={draft.voteMinVotes ?? 1}
                onChange={(e) => update('voteMinVotes', Number(e.target.value))}
                style={{ width: '100%' }}
              />
            </label>
            <label className="sp-checkbox-row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.voteAllowWithdraw ?? true}
                onChange={(e) => update('voteAllowWithdraw', e.target.checked)}
              />
              <span>
                <b>Stimme zurückziehen erlaubt</b>
                <span className="sp-field-hint">Erneuter Klick auf den Skip-Button zieht die eigene Stimme zurück.</span>
              </span>
            </label>
            <label className="sp-checkbox-row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.hostSkipEnabled ?? true}
                onChange={(e) => update('hostSkipEnabled', e.target.checked)}
              />
              <span>
                <b>Host-Skip aktiviert</b>
                <span className="sp-field-hint">Sofort überspringen per Shortcut (Standard Ctrl+Shift+N) oder Shift+Klick auf den Skip-Button.</span>
              </span>
            </label>
            <label className="sp-checkbox-row" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={draft.jamSkipGuardEnabled ?? true}
                onChange={(e) => update('jamSkipGuardEnabled', e.target.checked)}
              />
              <span>
                <b>Externe Skips zurückrollen</b>
                <span className="sp-field-hint">
                  Wird ein Song von außen übersprungen (z. B. aus Spotify Jam), spielt die App ihn ab der
                  Skip-Position weiter. Host-Skips über diese App sind davon ausgenommen.
                </span>
              </span>
            </label>
            <div className="sp-mode-toggle" role="radiogroup" aria-label="Host-Schutz" style={{ marginTop: 10 }}>
              <button
                type="button"
                role="radio"
                aria-checked={(draft.hostProtection ?? 'none') === 'none'}
                className={(draft.hostProtection ?? 'none') === 'none' ? 'is-active' : ''}
                onClick={() => update('hostProtection', 'none')}
              >
                Kein Schutz
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={draft.hostProtection === 'pin'}
                className={draft.hostProtection === 'pin' ? 'is-active' : ''}
                onClick={() => update('hostProtection', 'pin')}
              >
                PIN
              </button>
            </div>
            <label style={{ display: 'block', marginTop: 12 }}>
              Host-Shortcut
              <input
                type="text"
                value={draft.hostSkipShortcut ?? 'Ctrl+Shift+N'}
                onChange={(e) => update('hostSkipShortcut', e.target.value)}
                placeholder="Ctrl+Shift+N"
                spellCheck={false}
                style={{ width: '100%', marginTop: 6 }}
              />
            </label>
            <label style={{ display: 'block', marginTop: 10 }}>
              Entsperr-Dauer (PIN)
              <select
                value={String(draft.hostUnlockTtlMin ?? 30)}
                onChange={(e) => update('hostUnlockTtlMin', Number(e.target.value))}
                style={{ width: '100%', marginTop: 6 }}
              >
                <option value="30">30 Minuten</option>
                <option value="120">2 Stunden</option>
                <option value="0">Für die Session</option>
              </select>
            </label>
            <div style={{ marginTop: 12 }}>
              <label htmlFor="hostPinSet">Host-PIN {hasPin ? '· hinterlegt' : '· nicht gesetzt'}</label>
              <input
                id="hostPinSet"
                type="password"
                autoComplete="off"
                placeholder="Neue PIN eingeben"
                value={pinDraft}
                onChange={(e) => setPinDraft(e.target.value)}
                style={{ width: '100%', marginTop: 6 }}
              />
              <div className="sp-settings-row-actions">
                <button
                  type="button"
                  className="sp-btn sp-btn--ghost"
                  onClick={async () => {
                    if (!pinDraft) return
                    const result = await window.partyfy.hostSetPin(pinDraft)
                    setHasPin(result.ok)
                    setPinMsg(result.ok ? 'PIN gespeichert.' : 'PIN konnte nicht gespeichert werden.')
                    if (result.ok) setPinDraft('')
                  }}
                >
                  PIN speichern
                </button>
                {pinMsg ? <span className="sp-field-hint">{pinMsg}</span> : null}
              </div>
            </div>
          </div>

          <label className="sp-checkbox-row">
            <input type="checkbox" checked={draft.demo} onChange={(e) => update('demo', e.target.checked)} />
            <span>
              <b>Demo-Modus</b>
              <span className="sp-field-hint">Simulierte Wiedergabe mit Beispiel-Tracks – zeigt den Look ohne Spotify-Gerät.</span>
            </span>
          </label>
        </div>

        <div className="sp-settings-actions">
          <div className="sp-settings-shortcuts">
            <span>
              <kbd>K</kbd> Karaoke
            </span>
            <span>
              <kbd>H</kbd> Audio-Hub
            </span>
            <span>
              <kbd>,</kbd> <kbd>.</kbd> Lyrics-Offset
            </span>
            <span>
              <kbd>F1</kbd> Einstellungen
            </span>
            <span>
              <kbd>F11</kbd> Vollbild
            </span>
            <span>
              <kbd>Strg</kbd> + <kbd>Shift</kbd> + <kbd>Q</kbd> Beenden
            </span>
          </div>
          <div className="sp-settings-buttons">
            <button type="button" className="sp-btn sp-btn--ghost" onClick={onClose}>
              Abbrechen
            </button>
            <button type="submit" className="sp-btn sp-btn--primary" disabled={saving}>
              {saving ? 'Speichert …' : 'Speichern'}
            </button>
          </div>
        </div>
      </motion.form>
    </motion.div>
  )
}
