import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import type { DisplayInfo, HubStatus, Settings, VisualFormation, VisualMode, VisualQuality } from '@shared/types'
import { IconClose } from '../components/Icons'
import { FigureManager } from '../visuals/FigureManager'
import {
  clampBandGain,
  clampBeamScale,
  clampBeatDivision,
  clampFixedBpm,
  clampReactionsPerBeat,
  clampJumpScale,
  clampVisualDim,
  clampVisualHoldScale,
  clampVisualIntensity,
  RECOMMENDED_VISUAL_SETTINGS,
  TECHNO_VISUAL_SETTINGS,
  CALM_VISUAL_SETTINGS,
  clampVisualOffsetMs,
  clampVisualPunch,
  clampVisualSensitivity,
  clampVisualSpeed,
  clampHalftoneStrength,
  clampMaxFigures,
  clampTypoEchoOpacity
} from '../visuals/config'
import { PRESET_PALETTES } from '../visuals/palette'
import { subscribeVisualFrames } from '../visuals/visualFrameFeed'
import { AUTO_SCENES, SCENE_CATEGORIES, resolveAutoPool } from '../visuals/autoDirector'
import { sceneDisplayName } from '../visuals/scenes'
import { resolveVisualTargetFps } from '../visuals/quality'

const SCENE_CATEGORY_LABELS: Record<string, string> = {
  fractal: 'Fraktal',
  figures: 'Figuren',
  mix: 'Mix',
  illuminati: 'Illuminati',
  mlg: 'MLG',
  hypnotic: 'Hypnotisch',
  organic: 'Organisch & flüssig',
  analog: 'Analog & Pop-Art',
  'cover-media': 'Cover & Medien',
  'generative-world': 'Generative Welt',
  typo: 'Typo'
}

const SCENE_CATEGORY_ORDER = [
  'fractal',
  'figures',
  'mix',
  'illuminati',
  'mlg',
  'hypnotic',
  'organic',
  'analog',
  'cover-media',
  'generative-world',
  'typo'
]

/**
 * Zeigt transparent, ob die Karaoke-Visuals gerade echtes Live-Audio
 * (Loopback-Pegel aus dem Main-Prozess) oder den ruhigen Ambient-Fallback
 * nutzen. Teilt sich den einzigen Frame-Feed (kein zweiter IPC-Listener,
 * kein setInterval).
 */
function VisualSourceStatus(): React.JSX.Element {
  const [live, setLive] = useState(false)
  const lastLiveRef = useRef(0)
  const idleTimerRef = useRef<number | null>(null)

  useEffect(() => {
    let alive = true
    const publish = (now: number): void => {
      lastLiveRef.current = now
      if (alive) setLive(true)
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current)
      idleTimerRef.current = window.setTimeout(() => {
        idleTimerRef.current = null
        if (alive) setLive(false)
      }, 2500)
    }
    const off = subscribeVisualFrames(() => {
      // Jeder eintreffende Frame bedeutet: Loopback-Capture läuft. Auch
      // leise Passagen/Stille sind Live-Audio, kein Ambient-Fallback.
      publish(performance.now())
    })
    return () => {
      alive = false
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
      off()
    }
  }, [])

  return (
    <div className={`sp-visual-source${live ? ' is-live' : ''}`}>
      <span className="sp-visual-source-dot" aria-hidden />
      {live ? 'Live-Audio aktiv' : 'Ambient-Fallback (kein Live-Signal)'}
    </div>
  )
}

type Props = {
  settings: Settings
  onClose: () => void
  onOpenHub?: () => void
  onOpenHostWindow?: () => void
}

export function SettingsOverlay({ settings, onClose, onOpenHub, onOpenHostWindow }: Props): React.JSX.Element {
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
  const [recommendedMsg, setRecommendedMsg] = useState<string | null>(null)
  const [systemReducedMotion] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )

  useEffect(() => {
    if (!window.partyfy) return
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

  const platform = window.partyfy?.platform
  const hubLine = !hubStatus
    ? 'Status wird geladen …'
    : hubStatus.supported === false
      ? (hubStatus.unsupportedReason ?? 'Audio-Hub auf dieser Plattform nicht verfügbar (nur Linux/PipeWire).')
      : `${hubStatus.running ? 'Läuft' : 'Gestoppt'} · ${hubStatus.outputs.filter((o) => o.enabled).length} Ausgang/Ausgänge aktiv · Standard: ${hubStatus.defaultSink ?? '—'}`

  const save = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      if (soloistKeyDraft.trim()) {
        try {
          const status = await window.partyfy.setSoloistKey(soloistKeyDraft.trim())
          setSoloistKeyConfigured(status.configured)
          setSoloistKeyDraft('')
        } catch (err) {
          setRestartMsg(
            `API-Key konnte nicht gespeichert werden: ${err instanceof Error ? err.message : String(err)}`
          )
          return
        }
      }
      const next = await window.partyfy.setSettings({
        ...draft,
        soloistUrl: draft.soloistUrl.trim() || 'ws://127.0.0.1:9090',
        jamUrl: draft.jamUrl.trim(),
        tickerText: draft.tickerText.trim(),
        blur: Math.max(0, Math.min(100, draft.blur)),
        lyricOffsetMs: Math.max(-10000, Math.min(10000, Math.round(draft.lyricOffsetMs ?? 0))),
        karaokeMode: draft.karaokeMode === 'line' ? 'line' : 'precise',
        visualIntensity: clampVisualIntensity(draft.visualIntensity),
        visualOffsetMs: clampVisualOffsetMs(draft.visualOffsetMs),
        visualDim: clampVisualDim(draft.visualDim),
        visualMaxFigures: clampMaxFigures(draft.visualMaxFigures),
        visualReactionsPerBeat: clampReactionsPerBeat(
          draft.visualReactionsPerBeat ??
            (draft.visualBeatDivision ? 1 / clampBeatDivision(draft.visualBeatDivision) : undefined)
        ),
        visualSpeed: clampVisualSpeed(draft.visualSpeed),
        visualSensitivity: clampVisualSensitivity(draft.visualSensitivity),
        visualPunch: clampVisualPunch(draft.visualPunch),
        visualBassGain: clampBandGain(draft.visualBassGain),
        visualMidGain: clampBandGain(draft.visualMidGain),
        visualHighGain: clampBandGain(draft.visualHighGain),
        visualFixedBpm: clampFixedBpm(draft.visualFixedBpm),
        visualBeamScale: clampBeamScale(draft.visualBeamScale),
        visualJumpScale: clampJumpScale(draft.visualJumpScale),
        visualHoldScale: clampVisualHoldScale(draft.visualHoldScale),
        visualPresetPalette: draft.visualPresetPalette ?? 'neon',
        visualFigureSet: draft.visualFigureSet ?? '',
        visualAutoScenes: resolveAutoPool(draft.visualAutoScenes),
        visualTypoEchoEnabled: draft.visualTypoEchoEnabled === true,
        visualTypoEchoOpacity: clampTypoEchoOpacity(draft.visualTypoEchoOpacity),
        visualHalftonePostEnabled: draft.visualHalftonePostEnabled === true,
        visualHalftoneStrength: clampHalftoneStrength(draft.visualHalftoneStrength),
        visualDrosteDirection: draft.visualDrosteDirection === 'out' ? 'out' : 'in'
      })
      if ((next.displayId ?? null) !== (settings.displayId ?? null)) {
        await window.partyfy.setWindowMode({ displayId: next.displayId })
      }
      onClose()
    } finally {
      setSaving(false)
    }
  }

  /** Visual-Preset sofort speichern (ein Klick) und im Entwurf spiegeln. */
  const applyVisualPreset = async (preset: Partial<Settings>, message: string): Promise<void> => {
    try {
      await window.partyfy.setSettings({ ...preset })
      setDraft((d) => ({ ...d, ...preset }))
      setRecommendedMsg(message)
    } catch {
      setRecommendedMsg('Konnte nicht gespeichert werden.')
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
            <label>Karaoke-Visuals</label>
            <VisualSourceStatus />
            <div className="sp-field-hint">
              Musiksynchrone Visuals im Karaoke-Modus (Taste <kbd>V</kbd> schaltet direkt um). Der Text bleibt dank
              Abdunklung immer gut lesbar.
            </div>
            <div className="sp-settings-row-actions">
              <button
                type="button"
                className="sp-btn sp-btn--ghost"
                onClick={() => void applyVisualPreset(RECOMMENDED_VISUAL_SETTINGS, 'Party-Preset aktiv: maximales Beat-Gefühl.')}
              >
                Preset: Party/Konzert (max. Gefühl)
              </button>
              <button
                type="button"
                className="sp-btn sp-btn--ghost"
                onClick={() => void applyVisualPreset(TECHNO_VISUAL_SETTINGS, 'Techno-Preset aktiv: deine abgestimmten Sync-Werte.')}
              >
                Preset: Techno (Sync-Werte)
              </button>
              <button
                type="button"
                className="sp-btn sp-btn--ghost"
                onClick={() => void applyVisualPreset(CALM_VISUAL_SETTINGS, 'Wohnzimmer-Preset aktiv: ruhig und gut lesbar.')}
              >
                Preset: Wohnzimmer/Karaoke (ruhig)
              </button>
              {recommendedMsg ? <span className="sp-field-hint">{recommendedMsg}</span> : null}
            </div>
            <label className="sp-checkbox-row">
              <input
                type="checkbox"
                checked={draft.karaokeVisualsEnabled ?? true}
                onChange={(e) => update('karaokeVisualsEnabled', e.target.checked)}
              />
              <span>
                <b>Visuals aktiviert</b>
                <span className="sp-field-hint">Master-Schalter für Fraktale &amp; Figuren im Karaoke-Bild.</span>
              </span>
            </label>
            <div className="sp-mode-toggle" role="radiogroup" aria-label="Visual-Modus" style={{ marginTop: 10 }}>
              {(
                [
                  ['off', 'Aus'],
                  ['fractal', 'Fraktale'],
                  ['figures', 'Figuren'],
                  ['mix', 'Mix'],
                  ['illuminati', 'Illuminati'],
                  ['mlg', 'MLG'],
                  ['auto', 'Auto']
                ] as Array<[VisualMode, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={(draft.visualMode ?? 'auto') === value}
                  className={(draft.visualMode ?? 'auto') === value ? 'is-active' : ''}
                  onClick={() => update('visualMode', value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="sp-field-hint">
              Auto wechselt weich zwischen den Szenen (Songwechsel, Zeitspanne, Energie). Mix: Fraktal im Hintergrund,
              Figuren davor. Illuminati und MLG laufen auch als Einzelscreen.
            </div>
            <div style={{ marginTop: 10 }}>
              <label>Auto-Szenen</label>
              <div className="sp-field-hint">
                <b>So funktioniert's:</b> Szenennamen antippen = Szene läuft sofort (Einzelscreen).
                Der Schalter <b>Auto: An/Aus</b> rechts legt fest, ob die Szene im Auto-Modus vorkommen darf.
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                <span className="sp-field-hint" style={{ margin: 0 }}>
                  Im Auto-Modus aktiv: <b>{resolveAutoPool(draft.visualAutoScenes).length} von {AUTO_SCENES.length}</b> Szenen
                </span>
                <div className="sp-mode-toggle" role="group" aria-label="Auto-Szenen Schnellwahl" style={{ marginTop: 0 }}>
                  <button type="button" onClick={() => update('visualAutoScenes', [...AUTO_SCENES])}>
                    Alle an
                  </button>
                  <button
                    type="button"
                    onClick={() => update('visualAutoScenes', undefined)}
                    title="Auto-Auswahl auf den Standard zurücksetzen (alle Szenen)"
                  >
                    Zurücksetzen
                  </button>
                </div>
              </div>
              {SCENE_CATEGORY_ORDER.map((cat) => {
                const keys = AUTO_SCENES.filter((k) => SCENE_CATEGORIES[k] === cat)
                if (keys.length === 0) return null
                const enabledSet = new Set(resolveAutoPool(draft.visualAutoScenes))
                const applyPool = (next: Set<string>) => {
                  if (next.size === 0) return
                  update('visualAutoScenes', AUTO_SCENES.filter((k) => next.has(k)))
                }
                return (
                  <div key={cat} style={{ marginTop: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                      <span className="sp-field-hint" style={{ margin: 0 }}>
                        <b>{SCENE_CATEGORY_LABELS[cat] ?? cat}</b>
                      </span>
                      <span>
                        <button
                          type="button"
                          className="sp-scene-text-button"
                          onClick={() => {
                            const next = new Set(enabledSet)
                            keys.forEach((k) => next.add(k))
                            applyPool(next)
                          }}
                        >
                          Alle
                        </button>
                        <button
                          type="button"
                          className="sp-scene-text-button"
                          onClick={() => {
                            const next = new Set(enabledSet)
                            keys.forEach((k) => next.delete(k))
                            applyPool(next)
                          }}
                        >
                          Keine
                        </button>
                      </span>
                    </div>
                    {keys.map((key) => {
                      const enabled = enabledSet.has(key)
                      const isMode = (draft.visualMode ?? 'auto') === key
                      return (
                        <div key={key} className="sp-scene-choice-row">
                          <button
                            type="button"
                            className={'scene-name-button' + (isMode ? ' is-active' : '')}
                            aria-pressed={isMode}
                            title="Szene sofort anzeigen (Einzelscreen)"
                            onClick={() => update('visualMode', key as VisualMode)}
                          >
                            {sceneDisplayName(key)}
                            {isMode ? ' ● läuft' : ''}
                          </button>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={enabled}
                            aria-label={sceneDisplayName(key) + ' im Auto-Modus'}
                            className={'auto-toggle-button' + (enabled ? ' is-active' : '')}
                            title="Im Auto-Modus vorkommen lassen"
                            onClick={() => {
                              const next = new Set(enabledSet)
                              if (enabled) next.delete(key)
                              else next.add(key)
                              applyPool(next)
                            }}
                          >
                            {enabled ? 'Auto: An ✓' : 'Auto: Aus'}
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )
              })}
              <div className="sp-field-hint">
                Die Schalter gelten nur für den Auto-Modus. Einzelscreen-Modi laufen unabhängig davon.
                Mindestens eine Szene muss im Auto-Modus bleiben.
              </div>
            </div>

            <div style={{ marginTop: 10 }}>
              <label>Zusatz-Layer</label>
              <div className="sp-mode-toggle" role="group" aria-label="Zusatz-Layer" style={{ marginTop: 6 }}>
                <button
                  type="button"
                  aria-pressed={draft.visualTypoEchoEnabled === true}
                  className={draft.visualTypoEchoEnabled ? 'is-active' : ''}
                  onClick={() => update('visualTypoEchoEnabled', draft.visualTypoEchoEnabled !== true)}
                >
                  Typo-Echo
                </button>
                <button
                  type="button"
                  aria-pressed={draft.visualHalftonePostEnabled === true}
                  className={draft.visualHalftonePostEnabled ? 'is-active' : ''}
                  onClick={() => update('visualHalftonePostEnabled', draft.visualHalftonePostEnabled !== true)}
                >
                  Halftone Post-Pass
                </button>
                <button
                  type="button"
                  aria-pressed={(draft.visualDrosteDirection ?? 'in') === 'in'}
                  className={(draft.visualDrosteDirection ?? 'in') === 'in' ? 'is-active' : ''}
                  onClick={() => update('visualDrosteDirection', 'in')}
                >
                  Droste: hinein
                </button>
                <button
                  type="button"
                  aria-pressed={(draft.visualDrosteDirection ?? 'in') === 'out'}
                  className={(draft.visualDrosteDirection ?? 'in') === 'out' ? 'is-active' : ''}
                  onClick={() => update('visualDrosteDirection', 'out')}
                >
                  Droste: hinaus
                </button>
              </div>
              <label style={{ marginTop: 8 }}>
                Typo-Deckkraft · {Math.round((draft.visualTypoEchoOpacity ?? 0.35) * 100)}%
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={draft.visualTypoEchoOpacity ?? 0.35}
                disabled={draft.visualTypoEchoEnabled !== true}
                onChange={(e) => update('visualTypoEchoOpacity', Number(e.target.value))}
              />
              <label style={{ marginTop: 8 }}>
                Halftone-Stärke · {Math.round((draft.visualHalftoneStrength ?? 0.5) * 100)}%
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={draft.visualHalftoneStrength ?? 0.5}
                disabled={draft.visualHalftonePostEnabled !== true}
                onChange={(e) => update('visualHalftoneStrength', Number(e.target.value))}
              />
              <div className="sp-field-hint">
                Halftone wirkt auf interne Visuals &amp; Cover, nicht auf Video-Szenen (z. B. MLG).
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <label>Stil-Profil</label>
              <div className="sp-mode-toggle" role="radiogroup" aria-label="Stil-Profil">
                <button
                  type="button"
                  role="radio"
                  aria-checked={(draft.visualStyle ?? 'balanced') === 'balanced'}
                  className={(draft.visualStyle ?? 'balanced') === 'balanced' ? 'is-active' : ''}
                  onClick={() => update('visualStyle', 'balanced')}
                >
                  Ausgeglichen
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.visualStyle === 'concert'}
                  className={draft.visualStyle === 'concert' ? 'is-active' : ''}
                  onClick={() => update('visualStyle', 'concert')}
                >
                  Techno-Konzert
                </button>
              </div>
              {draft.visualStyle === 'concert' ? (
                <div className="sp-visual-style-warning">
                  Wirklich flashy: harte Beat-Lichtimpulse ohne Sanfte-Deckel (strobo-artig, Laser-Beams,
                  Drop-Bursts). Nur mit Bedacht nutzen – „Ruhige Bewegung“ unten überschreibt das Profil.
                </div>
              ) : (
                <div className="sp-field-hint">
                  Ausgeglichen: Die Sanfte-Dynamik-Deckel greifen, Visuals reagieren dezent auf den Takt.
                </div>
              )}
            </div>

            <div className="sp-mode-toggle" role="radiogroup" aria-label="Figuren-Formation" style={{ marginTop: 8 }}>
              {(
                [
                  ['stage', 'Bühne'],
                  ['orbit', 'Kreis'],
                  ['weightless', 'Schwerelos'],
                  ['mirror', 'Spiegel-Duo'],
                  ['screensaver', 'Bildschirmschoner'],
                  ['perimeter', 'Randflug'],
                  ['flyby', 'Vorbeiflug']
                ] as Array<[VisualFormation, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={(draft.visualFormation ?? 'stage') === value}
                  className={(draft.visualFormation ?? 'stage') === value ? 'is-active' : ''}
                  onClick={() => update('visualFormation', value)}
                >
                  {label}
                </button>
              ))}
            </div>

            <label style={{ display: 'block', marginTop: 12 }}>
              Reaktionsstärke · {Math.round(clampVisualIntensity(draft.visualIntensity) * 100)} %
              <input
                type="range"
                min={0}
                max={2.5}
                step={0.05}
                value={clampVisualIntensity(draft.visualIntensity)}
                onChange={(e) => update('visualIntensity', Number(e.target.value))}
                style={{ width: '100%' }}
              />
            </label>

            <label style={{ display: 'block', marginTop: 10 }}>
              Reaktionen pro Beat · {clampReactionsPerBeat(draft.visualReactionsPerBeat).toFixed(2).replace(/\.?0+$/, '')}×
              {' · '}
              {clampReactionsPerBeat(draft.visualReactionsPerBeat) <= 0.25
                ? 'Nur Takt (Downbeat)'
                : clampReactionsPerBeat(draft.visualReactionsPerBeat) <= 0.5
                  ? 'Jeder 2. Beat'
                  : clampReactionsPerBeat(draft.visualReactionsPerBeat) < 1
                    ? 'Fast jeder Beat'
                    : clampReactionsPerBeat(draft.visualReactionsPerBeat) === 1
                      ? 'Jeder Beat'
                      : clampReactionsPerBeat(draft.visualReactionsPerBeat) < 4
                        ? 'Auch Halbe (1/8)'
                        : 'Auch Viertel (1/16)'}
              <input
                type="range"
                min={0.25}
                max={4}
                step={0.25}
                value={clampReactionsPerBeat(draft.visualReactionsPerBeat)}
                onChange={(e) => update('visualReactionsPerBeat', Number(e.target.value))}
                style={{ width: '100%' }}
              />
              <span className="sp-field-hint">
                Frei einstellbar statt fest verdrahtet: 0,25× = nur Downbeat am Taktanfang, 1× = jeder Kick,
                2×/4× = zusätzliche Impulse auf Halben/Vierteln (1/8, 1/16), aus der vorhergesagten Phase geplant.
              </span>
            </label>

            <div style={{ marginTop: 10 }}>
              <label>Tempo</label>
              <div className="sp-mode-toggle" role="radiogroup" aria-label="Tempo-Quelle">
                <button
                  type="button"
                  role="radio"
                  aria-checked={clampFixedBpm(draft.visualFixedBpm) === 0}
                  className={clampFixedBpm(draft.visualFixedBpm) === 0 ? 'is-active' : ''}
                  onClick={() => update('visualFixedBpm', 0)}
                >
                  Auto (erkennen)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={clampFixedBpm(draft.visualFixedBpm) > 0}
                  className={clampFixedBpm(draft.visualFixedBpm) > 0 ? 'is-active' : ''}
                  onClick={() => update('visualFixedBpm', clampFixedBpm(draft.visualFixedBpm) || 128)}
                >
                  Festes BPM
                </button>
              </div>
              {clampFixedBpm(draft.visualFixedBpm) > 0 ? (
                <label style={{ display: 'block', marginTop: 8 }}>
                  Tempo · {clampFixedBpm(draft.visualFixedBpm)} BPM
                  <input
                    type="range"
                    min={80}
                    max={160}
                    step={1}
                    value={clampFixedBpm(draft.visualFixedBpm)}
                    onChange={(e) => update('visualFixedBpm', Number(e.target.value))}
                    style={{ width: '100%' }}
                  />
                  <span className="sp-field-hint">Überschreibt die erkannte Geschwindigkeit für Beat-Phase und Rotation.</span>
                </label>
              ) : null}
            </div>

            <label style={{ display: 'block', marginTop: 10 }}>
              Geschwindigkeit · {clampVisualSpeed(draft.visualSpeed).toFixed(1)}×
              <input type="range" min={0.5} max={2} step={0.1} value={clampVisualSpeed(draft.visualSpeed)} onChange={(e) => update('visualSpeed', Number(e.target.value))} style={{ width: '100%' }} />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Beat-Empfindlichkeit · {clampVisualSensitivity(draft.visualSensitivity).toFixed(1)}×
              <input type="range" min={0.5} max={2} step={0.1} value={clampVisualSensitivity(draft.visualSensitivity)} onChange={(e) => update('visualSensitivity', Number(e.target.value))} style={{ width: '100%' }} />
              <span className="sp-field-hint">Niedrig = nur klare Kicks, hoch = reagiert auf jeden leisen Impuls.</span>
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Beat-Wucht · {clampVisualPunch(draft.visualPunch).toFixed(1)}×
              <input type="range" min={0} max={4} step={0.1} value={clampVisualPunch(draft.visualPunch)} onChange={(e) => update('visualPunch', Number(e.target.value))} style={{ width: '100%' }} />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Bass-Reaktion · {clampBandGain(draft.visualBassGain).toFixed(1)}×
              <input type="range" min={0} max={2} step={0.1} value={clampBandGain(draft.visualBassGain)} onChange={(e) => update('visualBassGain', Number(e.target.value))} style={{ width: '100%' }} />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Mitten-Reaktion · {clampBandGain(draft.visualMidGain).toFixed(1)}×
              <input type="range" min={0} max={2} step={0.1} value={clampBandGain(draft.visualMidGain)} onChange={(e) => update('visualMidGain', Number(e.target.value))} style={{ width: '100%' }} />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Höhen-Reaktion · {clampBandGain(draft.visualHighGain).toFixed(1)}×
              <input type="range" min={0} max={2} step={0.1} value={clampBandGain(draft.visualHighGain)} onChange={(e) => update('visualHighGain', Number(e.target.value))} style={{ width: '100%' }} />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Laser-Stärke · {clampBeamScale(draft.visualBeamScale).toFixed(1)}×
              <input type="range" min={0} max={2} step={0.1} value={clampBeamScale(draft.visualBeamScale)} onChange={(e) => update('visualBeamScale', Number(e.target.value))} style={{ width: '100%' }} />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Figuren-Sprungstärke · {clampJumpScale(draft.visualJumpScale).toFixed(1)}×
              <input type="range" min={0} max={2} step={0.1} value={clampJumpScale(draft.visualJumpScale)} onChange={(e) => update('visualJumpScale', Number(e.target.value))} style={{ width: '100%' }} />
            </label>

            <label style={{ display: 'block', marginTop: 8 }}>
              Gehaltene Töne · {Math.round(clampVisualHoldScale(draft.visualHoldScale) * 100)} %
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={clampVisualHoldScale(draft.visualHoldScale)}
                onChange={(e) => update('visualHoldScale', Number(e.target.value))}
                style={{ width: '100%' }}
              />
              <span className="sp-field-hint">
                Wie stark lange Töne (Gesang, Gitarre, Pads, 808s) Ribbon-Licht, Spannungs-Zoom und schwebende
                Figuren steuern. 0 % = aus.
              </span>
            </label>
            <label className="sp-checkbox-row" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={draft.visualSyncDebug === true}
                onChange={(e) => update('visualSyncDebug', e.target.checked)}
              />
              <span>
                <b>Sync-Debug-Overlay im Karaoke-Bild</b>
                <span className="sp-field-hint">
                  Zeigt Quelle (LIVE/FALLBACK), Sample-Rate, RMS/Peak, BPM + Confidence, Song-Zustand
                  (QUIET/VERSE/BUILD/DROP), Offset und Trigger-LEDs. Enthält −20/+20 ms, ½-Beat-Flip und den
                  Isolationsfilter (Alles / Nur Kick / Nur Sustain / Nur Beat-Grid) und das Testlabor mit
                  synthetischen Kick/Snare/Hat-Mustern zum Feinjustieren bei laufendem Bild. Standard: aus.
                </span>
              </span>
            </label>

            <label style={{ display: 'block', marginTop: 8 }}>
              Sync-Offset · {draft.visualOffsetMs && draft.visualOffsetMs > 0 ? '+' : ''}
              {clampVisualOffsetMs(draft.visualOffsetMs)} ms
              <input
                type="range"
                min={-500}
                max={500}
                step={10}
                value={clampVisualOffsetMs(draft.visualOffsetMs)}
                onChange={(e) => update('visualOffsetMs', Number(e.target.value))}
                style={{ width: '100%' }}
              />
              <span className="sp-field-hint">
                Gleicht die Verzögerung der Wiedergabe aus: + = Visuals später, damit sie zum verzögerten Ton
                passen. Richtwerte: verkabelt ≈ 0 ms · Bluetooth ≈ +150…300 ms · TV/Soundbar ≈ +40…120 ms.
                Feinjustieren: Sync-Debug-Overlay unten einschalten, dort BPM + Confidence prüfen und den Offset mit
                den ±20-ms-Buttons gegen den hörbaren Kick abgleichen.
              </span>
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Hintergrund-Dimming (Lyrics-Kontrast) · {clampVisualDim(draft.visualDim)} %
              <input
                type="range"
                min={0}
                max={80}
                step={5}
                value={clampVisualDim(draft.visualDim)}
                onChange={(e) => update('visualDim', Number(e.target.value))}
                style={{ width: '100%' }}
              />
            </label>
            <label style={{ display: 'block', marginTop: 8 }}>
              Max. Figuren · {clampMaxFigures(draft.visualMaxFigures)}
              <input
                type="range"
                min={1}
                max={12}
                step={1}
                value={clampMaxFigures(draft.visualMaxFigures)}
                onChange={(e) => update('visualMaxFigures', Number(e.target.value))}
                style={{ width: '100%' }}
              />
            </label>

            <div className="sp-mode-toggle" role="radiogroup" aria-label="Qualität" style={{ marginTop: 10 }}>
              {(
                [
                  ['auto', 'Qualität Auto'],
                  ['low', 'Niedrig'],
                  ['medium', 'Mittel'],
                  ['high', 'Hoch']
                ] as Array<[VisualQuality, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={(draft.visualQuality ?? 'auto') === value}
                  className={(draft.visualQuality ?? 'auto') === value ? 'is-active' : ''}
                  onClick={() => update('visualQuality', value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="sp-field-hint">Auto senkt die interne Auflösung, wenn die Bildrate unter ~45 FPS fällt.</div>

            <div className="sp-mode-toggle" role="radiogroup" aria-label="Ziel-Bildrate" style={{ marginTop: 10 }}>
              {(
                [
                  [0, 'Anzeige-Takt'],
                  [30, '30 FPS'],
                  [60, '60 FPS']
                ] as Array<[number, string]>
              ).map(([value, label]) => {
                const active = resolveVisualTargetFps(draft.visualTargetFps ?? 60) === value
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={active ? 'is-active' : ''}
                    onClick={() => update('visualTargetFps', value)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            <div className="sp-field-hint">
              Bildrate begrenzt die GPU-Last: 30 FPS halbiert die Rechenmenge, „Anzeige-Takt“ folgt dem
              Bildschirm (z. B. 120 Hz – spürbar mehr Akku-/Wärmebedarf).
            </div>

            <div style={{ marginTop: 10 }}>
              <label>Farbquelle</label>
              <div className="sp-mode-toggle" role="radiogroup" aria-label="Farbquelle">
                <button
                  type="button"
                  role="radio"
                  aria-checked={(draft.visualColorSource ?? 'cover') === 'cover'}
                  className={(draft.visualColorSource ?? 'cover') === 'cover' ? 'is-active' : ''}
                  onClick={() => update('visualColorSource', 'cover')}
                >
                  Cover-Farben
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={draft.visualColorSource === 'preset'}
                  className={draft.visualColorSource === 'preset' ? 'is-active' : ''}
                  onClick={() => update('visualColorSource', 'preset')}
                >
                  Preset-Palette
                </button>
              </div>
              {draft.visualColorSource === 'preset' ? (
                <label style={{ display: 'block', marginTop: 8 }}>
                  Palette
                  <select
                    value={draft.visualPresetPalette ?? 'neon'}
                    onChange={(e) => update('visualPresetPalette', e.target.value)}
                    style={{ width: '100%', marginTop: 6 }}
                  >
                    {Object.entries(PRESET_PALETTES).map(([id, def]) => (
                      <option key={id} value={id}>
                        {def.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>

            <label className="sp-checkbox-row" style={{ marginTop: 10 }}>
              <input
                type="checkbox"
                checked={draft.visualGentle ?? true}
                onChange={(e) => update('visualGentle', e.target.checked)}
              />
              <span>
                <b>Sanfte Dynamik / Flash-Schutz</b>
                <span className="sp-field-hint">Begrenzt Helligkeitssprünge und Beat-Impulse (kein Stroboskop).</span>
              </span>
            </label>
            <label className="sp-checkbox-row">
              <input
                type="checkbox"
                checked={draft.visualReducedMotion ?? systemReducedMotion}
                onChange={(e) => update('visualReducedMotion', e.target.checked)}
              />
              <span>
                <b>Ruhige Bewegung</b>
                <span className="sp-field-hint">
                  Wie „prefers-reduced-motion“ – langsame, dezente Visuals. Standard folgt der Systemeinstellung.
                </span>
              </span>
            </label>
            <FigureManager
              activeSet={draft.visualFigureSet ?? ''}
              onActiveSetChange={(set) => update('visualFigureSet', set)}
            />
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
              {platform === 'win32' ? (
                <>
                  Wird lokal unter <code>%LOCALAPPDATA%\soloist\data\credentials\api_key</code> gespeichert, nie im
                  Repo. Beim Speichern lädt die App den offiziellen Soloist-Windows-Build (soloist.exe) nach{' '}
                  <code>%LOCALAPPDATA%\soloist</code> und startet ihn über „Soloist neu starten“. Builds laufen 90
                  Tage – danach hier erneut neu starten (lädt dann neu). Für WSL2/Remote-Soloist oben einfach die
                  WebSocket-Adresse (<code>ws://&lt;host&gt;:9090</code>) eintragen.
                </>
              ) : (
                <>
                  Wird lokal in <code>~/.local/share/soloist/credentials/api_key</code> gespeichert (0600), nie im
                  Repo. Nach dem Ändern Soloist neu starten.
                </>
              )}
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

          <div className="sp-field">
            <label>Host-Steuerfenster (DJ-Deck)</label>
            <div className="sp-field-hint">
              Zweites Fenster für Laptop/Zweitbildschirm: steuert TV-Screen, Visuals, Lyrics und Audio-Hub –
              das TV-Fenster bleibt ein sauberes Vollbild-Display.
            </div>
            {onOpenHostWindow ? (
              <div className="sp-settings-row-actions">
                <button type="button" className="sp-btn sp-btn--ghost" onClick={onOpenHostWindow}>
                  Host-Steuerfenster öffnen (Strg+Shift+D)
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
              <span className="sp-field-hint">
                Pulsierende Balken als Hintergrund passend zur Musik (Now Playing und Idle). Liefert auch die
                Live-Daten für die Karaoke-Visuals.
                {platform === 'win32'
                  ? ' Unter Windows wird das System-Audio per WASAPI-Loopback aufgenommen (kein Treiber nötig); ohne Gerät greift der Ambient-Fallback.'
                  : ''}
              </span>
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
              {platform !== 'linux' ? (
                <>
                  {' '}
                  <b>Unter Windows/macOS ist der Fade deaktiviert</b> (die Lautstärke-Steuerung nutzt
                  PipeWire/pactl) – es wird hart zum nächsten Song gesprungen.
                </>
              ) : null}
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
            <label>Host-Skip</label>
            <div className="sp-field-hint">
              Der Skip-Button überspringt sofort (kein Voting mehr). Der Host-Skip ist der zusätzliche,
              ggf. PIN-geschützte Sofort-Skip per Shortcut oder Shift+Klick.
            </div>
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
              <kbd>V</kbd> Visuals-Modus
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
