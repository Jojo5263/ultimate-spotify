import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import type { DisplayTelemetryReport, KaraokeMode, LyricLine, LyricsResult, PlaybackSnapshot, Settings, TrackInfo, VisualMode } from '@shared/types'
import { fmtTime, positionFromAnchor, usePlaybackAnchor, type PlaybackAnchor } from '../hooks/usePosition'
import { findLineIndices, withLineEnds, type TimedLine } from '../hooks/lyricLines'
import type { Palette } from '../hooks/useCoverPalette'
import { VisualStage, type VisualStageHandle } from '../visuals/VisualStage'
import { clampVisualOffsetMs } from '../visuals/config'
import { IconClose, IconMic, IconMusic, IconRefresh, IconVisuals } from './Icons'
import { TrackArt } from './SpotifyShell'

type Props = {
  playback: PlaybackSnapshot
  track: TrackInfo
  lyrics: LyricsResult | null
  loading: boolean
  /** Globaler Offset aus den Einstellungen – gilt für alle Songs und bleibt beim Songwechsel stehen. */
  globalOffsetMs: number
  /** 'precise' = Füllung folgt der exakten Position; 'line' = nur aktuelle Zeile markieren. */
  mode: KaraokeMode
  onGlobalOffsetChange: (ms: number) => void
  onClose: () => void
  onRetry: () => void
  /** Settings-Slice für die musiksynchronen Karaoke-Visuals (F1 → Karaoke-Visuals). */
  settings?: Settings
  /** Cover-Palette für die Visuals (aus dem aktuellen Albumcover). */
  palette?: Palette
  /** Persistente Visual-Einstellung schreiben (Quick-Toggle im Karaoke-Modus). */
  onVisualsChange?: (patch: Partial<Settings>) => void
  /** Host-Deck-Regieimpuls für die Bühne (Nudge/Drop-Flash/Nächste Szene). */
  hostStageSignal?: { kind: 'nudge-half-beat' | 'drop-flash' | 'next-scene'; nonce: number } | null
  /** Laufende Visual-Szene melden (Host-Deck-State). */
  onSceneChange?: (scene: string) => void
  /** Kompakte Engine-Telemetrie melden (Host-Deck). */
  onVisualTelemetry?: (report: DisplayTelemetryReport) => void
}

const VISUAL_MODE_CYCLE: VisualMode[] = ['auto', 'fractal', 'figures', 'mix', 'illuminati', 'mlg', 'off']
const VISUAL_MODE_LABELS: Record<VisualMode, string> = {
  off: 'Visuals aus',
  auto: 'Auto',
  fractal: 'Fraktale',
  figures: 'Figuren',
  mix: 'Mix',
  illuminati: 'Illuminati',
  mlg: 'MLG',
  'moire-interference': 'Moiré',
  'droste-cover-zoom': 'Droste',
  'gravitational-lens': 'Gravitation',
  'liquid-chrome-metaballs': 'Liquid Chrome',
  'rorschach-ink': 'Rorschach',
  'gray-scott-rd': 'Gray-Scott',
  'xy-oscilloscope': 'Oszilloskop',
  'rutt-etra-relief': 'Rutt-Etra',
  'halftone-popart': 'Halftone',
  'slit-scan': 'Slit-Scan',
  'cover-tile-wave': 'Kachel-Welle',
  'fft-terrain-flyover': 'FFT-Terrain',
  'typo-echo': 'Typo-Echo'
}

function sourceLabel(source: LyricsResult['source']): string {
  switch (source) {
    case 'lrclib':
      return 'LRCLIB'
    case 'lyrics.ovh':
      return 'Lyrics.ovh'
    case 'amll':
      return 'AMLL'
    case 'netease':
      return 'NetEase'
    case 'kugou':
      return 'Kugou'
    case 'qq':
      return 'QQ Music'
    case 'musixmatch':
      return 'Musixmatch'
    case 'genius':
      return 'Genius'
    case 'cache':
      return 'Cache'
    case 'manual':
      return 'Manuell gewählt'
    case 'demo':
      return 'Demo'
    default:
      return source ? String(source) : ''
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function fmtOffset(ms: number): string {
  if (ms === 0) return '0.00s'
  const sign = ms > 0 ? '+' : '−'
  return `${sign}${(Math.abs(ms) / 1000).toFixed(2)}s`
}

/* ------------------------------------------------------------------ */
/* Globaler Lyrics-Offset (in den Einstellungen gespeichert)           */
/* Positiv = Zeilen erscheinen früher, negativ = später.               */
/* Bleibt beim Songwechsel immer auf derselben Position.               */
/* ------------------------------------------------------------------ */

const OFFSET_LIMIT_MS = 15000

function clampOffset(ms: number): number {
  return Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, Math.round(ms)))
}

/* ------------------------------------------------------------------ */
/* Synchronisierte Zeilen – Zeilenscroll + wortgenaue Markierung       */
/* Der Zeilen-Fortschritt läuft als CSS-Variable direkt im Overlay.    */
/* ------------------------------------------------------------------ */

function SyncedLyrics({
  lines,
  currentIndex,
  highlightIndex,
  anchor,
  offsetMs,
  precise
}: {
  lines: TimedLine[]
  currentIndex: number
  highlightIndex: number
  anchor: PlaybackAnchor
  offsetMs: number
  precise: boolean
}): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const [offsetY, setOffsetY] = useState(0)

  const highlightedLine = highlightIndex >= 0 ? lines[highlightIndex] : null
  // Im Zeilenmodus keine Wort-für-Wort-Markierung – die ganze Zeile gilt als gesungen.
  const activeWords = precise ? highlightedLine?.words ?? null : null
  const live = anchor.playing && anchor.speed > 0

  const [sungWords, setSungWords] = useState(0)

  useEffect(() => {
    if (!activeWords || activeWords.length === 0) {
      setSungWords(0)
      return
    }
    const countSung = (): number => {
      const pos = positionFromAnchor(anchor) + offsetMs
      let count = 0
      while (count < activeWords.length && activeWords[count].timeMs <= pos) count += 1
      return count
    }
    const initial = countSung()
    setSungWords(initial)
    if (!live) return
    let last = initial
    let raf = 0
    const tick = (): void => {
      const count = countSung()
      if (count !== last) {
        last = count
        setSungWords(count)
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [highlightIndex, activeWords, live, anchor, offsetMs])

  const measure = useCallback(() => {
    const viewport = viewportRef.current
    const track = trackRef.current
    if (!viewport || !track) return
    // Auf die zuletzt gestartete Zeile zentrieren — auch während einer Pause,
    // wenn keine Zeile aktiv hervorgehoben ist.
    const current = track.querySelector<HTMLElement>('[data-current="true"]')
    if (!current) {
      setOffsetY(0)
      return
    }
    const target = current.offsetTop + current.offsetHeight / 2 - viewport.clientHeight * 0.43
    const max = Math.max(0, track.scrollHeight - viewport.clientHeight)
    setOffsetY(Math.min(Math.max(0, target), max))
  }, [])

  useEffect(() => {
    measure()
    const viewport = viewportRef.current
    const track = trackRef.current
    const observer = new ResizeObserver(() => measure())
    if (viewport) observer.observe(viewport)
    if (track) observer.observe(track)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [measure, currentIndex, highlightIndex, lines])

  return (
    <div className="sp-lyrics-viewport" ref={viewportRef}>
      <div
        className="sp-lyrics-track"
        ref={trackRef}
        style={{ transform: `translate3d(0, ${-offsetY}px, 0)` }}
      >
        {lines.map((line, index) => {
          const isActive = index === highlightIndex
          const isCurrent = index === currentIndex
          const isPast = index < currentIndex || (isCurrent && !isActive)
          const stateClass = isActive ? 'is-active' : isPast ? 'is-past' : 'is-upcoming'
          const hasWords = Boolean(line.words && line.words.length > 0)

          if (!line.text) {
            // Pausenmarker aus dem LRC (leere Zeitmarke) als Abstand rendern.
            return (
              <div
                key={`${line.timeMs}-${index}`}
                className={`sp-lyric-line sp-lyric-gap-line ${stateClass}`}
                data-time={line.timeMs}
                data-current={isCurrent || undefined}
                aria-hidden
              />
            )
          }

          return (
            <div
              // Zeitmarken sind innerhalb eines Textes eindeutig; Index als Fallback.
              key={`${line.timeMs}-${index}`}
              className={`sp-lyric-line ${stateClass}`}
              data-time={line.timeMs}
              data-current={isCurrent || undefined}
            >
              {precise && hasWords && line.words ? (
                <span className="sp-lyric-text sp-lyric-text--words">
                  {line.words.map((word, wordIndex) => (
                    <span
                      key={`${word.timeMs}-${wordIndex}`}
                      className={`sp-karaoke-word${isActive && wordIndex < sungWords ? ' is-sung' : ''}`}
                    >
                      {wordIndex > 0 ? ' ' : ''}
                      {word.text}
                    </span>
                  ))}
                </span>
              ) : (
                <span className={`sp-lyric-text${isActive && precise ? ' sp-lyric-fill' : ''}`}>{line.text}</span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Ungetakteter Text – ruckelfrei proportional zur Wiedergabe gescrollt */
/* ------------------------------------------------------------------ */

function PlainLyrics({
  lines,
  anchor
}: {
  lines: LyricLine[]
  anchor: PlaybackAnchor
}): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const travelRef = useRef(0)
  const live = anchor.playing && anchor.speed > 0

  const measure = useCallback(() => {
    const viewport = viewportRef.current
    const inner = innerRef.current
    if (!viewport || !inner) return
    travelRef.current = Math.max(0, inner.scrollHeight - viewport.clientHeight * 0.55)
  }, [])

  useEffect(() => {
    measure()
    const viewport = viewportRef.current
    const inner = innerRef.current
    const observer = new ResizeObserver(() => measure())
    if (viewport) observer.observe(viewport)
    if (inner) observer.observe(inner)
    window.addEventListener('resize', measure)

    const apply = (): void => {
      const track = trackRef.current
      if (!track) return
      const position = positionFromAnchor(anchor)
      const duration = anchor.durationMs
      const progress = duration > 0 ? clamp01(position / duration) : 0
      track.style.transform = `translate3d(0, ${(-travelRef.current * progress).toFixed(2)}px, 0)`
    }

    apply()
    let raf = 0
    if (live) {
      const tick = (): void => {
        apply()
        raf = window.requestAnimationFrame(tick)
      }
      raf = window.requestAnimationFrame(tick)
    }
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [measure, live, anchor, lines])

  return (
    <div className="sp-lyrics-viewport sp-lyrics-viewport--plain" ref={viewportRef}>
      <div className="sp-plain-track" ref={trackRef}>
        <div className="sp-plain-inner" ref={innerRef}>
          {lines.map((line, index) =>
            line.text === '' ? (
              <div key={`gap-${index}`} className="sp-plain-gap" aria-hidden />
            ) : (
              <p key={`${index}-${line.text.slice(0, 12)}`} className="sp-plain-line">
                {line.text}
              </p>
            )
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Hintergrund: Cover einmal klein vorgerendert und weich hochskaliert */
/* (deutlich günstiger als ein 90-px-CSS-Blur über den ganzen Screen)  */
/* ------------------------------------------------------------------ */

function KaraokeBackdrop({ cover }: { cover?: string }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !cover) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      const w = canvas.width
      const h = canvas.height
      ctx.clearRect(0, 0, w, h)
      const scale = Math.max(w / img.width, h / img.height) * 1.25
      const dw = img.width * scale
      const dh = img.height * scale
      ctx.save()
      ctx.filter = 'blur(7px) saturate(1.45) brightness(0.62)'
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
      ctx.restore()
    }
    img.src = cover
    return () => {
      cancelled = true
      img.onload = null
    }
  }, [cover])

  return (
    <div className="sp-karaoke-bg" aria-hidden>
      <canvas ref={canvasRef} width={128} height={72} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Zustände: Laden / Instrumental / Nicht gefunden / Fehler           */
/* ------------------------------------------------------------------ */

function LoadingState({ track }: { track: TrackInfo }): React.JSX.Element {
  return (
    <div className="sp-karaoke-state">
      <div className="sp-karaoke-state-icon sp-karaoke-state-icon--pulse">
        <IconMic />
      </div>
      <h2 className="sp-karaoke-state-title">Songtext wird geladen …</h2>
      <p className="sp-karaoke-state-text">
        {track.name} · {track.artists.join(', ') || 'Unbekannter Artist'}
      </p>
      <div className="sp-karaoke-skeleton" aria-hidden>
        <span style={{ width: '62%' }} />
        <span style={{ width: '78%' }} />
        <span style={{ width: '46%' }} />
        <span style={{ width: '68%' }} />
      </div>
    </div>
  )
}

function MessageState({
  kind,
  title,
  text,
  onRetry
}: {
  kind: 'instrumental' | 'not-found' | 'error'
  title: string
  text: string
  onRetry?: () => void
}): React.JSX.Element {
  return (
    <div className="sp-karaoke-state">
      <div className={`sp-karaoke-state-icon${kind === 'error' ? ' is-error' : ''}`}>
        {kind === 'instrumental' ? <IconMusic /> : <IconMic />}
      </div>
      <h2 className="sp-karaoke-state-title">{title}</h2>
      <p className="sp-karaoke-state-text">{text}</p>
      {onRetry ? (
        <button type="button" className="sp-btn sp-karaoke-retry" onClick={onRetry}>
          <IconRefresh width={18} height={18} />
          Erneut suchen
        </button>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Overlay                                                             */
/* ------------------------------------------------------------------ */

export function KaraokeOverlay({
  playback,
  track,
  lyrics,
  loading,
  globalOffsetMs,
  mode,
  onGlobalOffsetChange,
  onClose,
  onRetry,
  settings,
  palette,
  onVisualsChange,
  hostStageSignal,
  onSceneChange,
  onVisualTelemetry
}: Props): React.JSX.Element {
  const overlayRef = useRef<HTMLDivElement>(null)
  const visualStageRef = useRef<VisualStageHandle>(null)

  // Host-Deck-Regieimpulse an die Visual-Bühne weiterreichen.
  useEffect(() => {
    if (!hostStageSignal || hostStageSignal.nonce === 0) return
    if (hostStageSignal.kind === 'nudge-half-beat') visualStageRef.current?.nudgeHalfBeat()
    else if (hostStageSignal.kind === 'drop-flash') visualStageRef.current?.dropFlash()
    else if (hostStageSignal.kind === 'next-scene') visualStageRef.current?.advanceScene()
  }, [hostStageSignal])

  // Visual-Sync-Offset direkt im Karaoke-Bildschirm feinjustierbar (Footer-Slider).
  // Lokal sofort wirksam (Stage), debounced in die Einstellungen persistiert.
  const initialVisualOffsetMs = clampVisualOffsetMs(settings?.visualOffsetMs)
  const [visualOffsetMsState, setVisualOffsetMsState] = useState<number>(initialVisualOffsetMs)
  const persistedVisualOffsetRef = useRef(initialVisualOffsetMs)

  // Musiksynchrone Visuals: Master-Schalter + Modus aus den Einstellungen.
  // Reduced Motion initial aus der Systemeinstellung, wenn nicht gesetzt.
  const systemReducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    []
  )
  const visualMode: VisualMode = settings?.visualMode ?? 'auto'
  const visualsOn = Boolean(settings) && settings?.karaokeVisualsEnabled !== false && visualMode !== 'off'
  const effectiveVisualSettings: Settings | undefined = settings
    ? {
        ...settings,
        visualReducedMotion: settings.visualReducedMotion ?? systemReducedMotion,
        visualOffsetMs: visualOffsetMsState
      }
    : undefined
  const fallbackPalette: Palette = { primary: 'hsl(314 100% 60%)', secondary: 'hsl(258 92% 58%)', accent: 'hsl(183 100% 58%)' }

  const cycleVisuals = useCallback((): void => {
    const current: VisualMode =
      settings?.karaokeVisualsEnabled === false || visualMode === 'off' ? 'off' : visualMode
    const next = VISUAL_MODE_CYCLE[(VISUAL_MODE_CYCLE.indexOf(current) + 1) % VISUAL_MODE_CYCLE.length]
    onVisualsChange?.({ karaokeVisualsEnabled: next !== 'off', visualMode: next })
  }, [settings?.karaokeVisualsEnabled, visualMode, onVisualsChange])
  const cycleVisualsRef = useRef(cycleVisuals)
  cycleVisualsRef.current = cycleVisuals
  const timeRef = useRef<HTMLSpanElement>(null)
  const barFillRef = useRef<HTMLDivElement>(null)
  const barHeadRef = useRef<HTMLSpanElement>(null)
  const barRef = useRef<HTMLDivElement>(null)

  const duration = track.durationMs ?? 0
  const anchor = usePlaybackAnchor(playback)
  const precise = mode === 'precise'
  const paused = playback.status !== 'playing'
  const live = playback.status === 'playing' && playback.speed > 0
  const playLabel =
    playback.status === 'playing'
      ? 'Läuft'
      : playback.status === 'paused'
        ? 'Pausiert'
        : playback.status === 'buffering'
          ? 'Puffert …'
          : 'Bereit'

  const timedLines = useMemo(() => {
    if (!lyrics || lyrics.status !== 'found' || !lyrics.synced) return []
    const raw = lyrics.lines.filter(
      (line): line is LyricLine & { timeMs: number } => typeof line.timeMs === 'number'
    )
    return withLineEnds(raw, duration)
  }, [lyrics, duration])

  const sungTotal = useMemo(() => timedLines.filter((line) => line.text).length, [timedLines])

  const found = lyrics?.status === 'found' && lyrics.lines.length > 0
  const synced = Boolean(found && lyrics?.synced && timedLines.length > 0)

  // Ein globaler Offset für alle Songs (Tasten ,/. ; Shift = 0,25 s; 0 = Reset).
  // Wird in den Einstellungen gespeichert und bleibt beim Songwechsel stehen.
  const [userOffsetMs, setUserOffsetMs] = useState<number>(globalOffsetMs)
  const persistedOffsetRef = useRef(globalOffsetMs)

  // Externe Änderungen (z. B. über die Einstellungen) übernehmen.
  useEffect(() => {
    if (globalOffsetMs !== persistedOffsetRef.current) {
      persistedOffsetRef.current = globalOffsetMs
      setUserOffsetMs(globalOffsetMs)
    }
  }, [globalOffsetMs])

  // Änderungen debounced in die Einstellungen schreiben.
  useEffect(() => {
    if (userOffsetMs === persistedOffsetRef.current) return
    const id = window.setTimeout(() => {
      persistedOffsetRef.current = userOffsetMs
      onGlobalOffsetChange(userOffsetMs)
    }, 250)
    return () => window.clearTimeout(id)
  }, [userOffsetMs, onGlobalOffsetChange])

  // Visual-Sync-Offset: externe Änderungen (z. B. F1-Slider) übernehmen,
  // eigene Änderungen debounced persistieren.
  useEffect(() => {
    const fromSettings = settings?.visualOffsetMs
    if (fromSettings !== undefined && clampVisualOffsetMs(fromSettings) !== persistedVisualOffsetRef.current) {
      persistedVisualOffsetRef.current = clampVisualOffsetMs(fromSettings)
      setVisualOffsetMsState(clampVisualOffsetMs(fromSettings))
    }
  }, [settings?.visualOffsetMs])

  useEffect(() => {
    if (visualOffsetMsState === persistedVisualOffsetRef.current) return
    const id = window.setTimeout(() => {
      persistedVisualOffsetRef.current = visualOffsetMsState
      onVisualsChange?.({ visualOffsetMs: visualOffsetMsState })
    }, 250)
    return () => window.clearTimeout(id)
  }, [visualOffsetMsState, onVisualsChange])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key.toLowerCase() === 'v') {
        e.preventDefault()
        cycleVisualsRef.current()
        return
      }
      const step = e.shiftKey ? 250 : 50
      if (e.key === ',') {
        e.preventDefault()
        setUserOffsetMs((v) => clampOffset(v - step))
      } else if (e.key === '.') {
        e.preventDefault()
        setUserOffsetMs((v) => clampOffset(v + step))
      } else if (e.key === '0') {
        setUserOffsetMs(0)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const initialIndices = (): { currentIndex: number; highlightIndex: number } =>
    synced
      ? findLineIndices(timedLines, positionFromAnchor(anchor) + userOffsetMs)
      : { currentIndex: -1, highlightIndex: -1 }
  const indicesRef = useRef(initialIndices())
  const [currentIndex, setCurrentIndex] = useState(indicesRef.current.currentIndex)
  const [highlightIndex, setHighlightIndex] = useState(indicesRef.current.highlightIndex)

  useEffect(() => {
    const overlay = overlayRef.current
    const initial = initialIndices()
    if (
      initial.currentIndex !== indicesRef.current.currentIndex ||
      initial.highlightIndex !== indicesRef.current.highlightIndex
    ) {
      indicesRef.current = initial
      setCurrentIndex(initial.currentIndex)
      setHighlightIndex(initial.highlightIndex)
    }

    const update = (): void => {
      const rawPosition = positionFromAnchor(anchor)
      // Effektive Position für die Zeilenlogik: interpolation + Offset
      // (Ausgleich für TV-/Audio-Verzögerung). Fortschrittsbalken/Zeit
      // zeigen dagegen die echte Wiedergabeposition.
      const position = Math.max(0, rawPosition + userOffsetMs)
      const progress = duration > 0 ? clamp01(rawPosition / duration) : 0

      if (synced) {
        const next = findLineIndices(timedLines, position)
        if (
          next.currentIndex !== indicesRef.current.currentIndex ||
          next.highlightIndex !== indicesRef.current.highlightIndex
        ) {
          if (next.highlightIndex !== indicesRef.current.highlightIndex) {
            visualStageRef.current?.pulseLyrics()
            // Lange Zeile als sanftes Zusatzsignal für Hold-Effekte (audio-getrieben bleibt primär).
            const actLine = next.highlightIndex >= 0 ? timedLines[next.highlightIndex] : null
            visualStageRef.current?.setLyricHold(
              Boolean(actLine?.text && actLine.endMs - actLine.timeMs > 6500)
            )
          }
          indicesRef.current = next
          setCurrentIndex(next.currentIndex)
          setHighlightIndex(next.highlightIndex)
        }
        if (overlay) {
          const line = next.highlightIndex >= 0 ? timedLines[next.highlightIndex] : null
          if (line) {
            // Positionsmodus: Füllung folgt der exakten Position über die
            // geschätzte Gesangsdauer. Zeilenmodus: Zeile ist sofort komplett markiert.
            const span = Math.max(800, line.endMs - line.timeMs)
            const fill = precise ? clamp01((position - line.timeMs) / span) * 100 : 100
            overlay.style.setProperty('--karaoke-fill', `${fill.toFixed(2)}%`)
          } else {
            overlay.style.setProperty('--karaoke-fill', '0%')
          }
        }
      }

      if (barFillRef.current) barFillRef.current.style.width = `${(progress * 100).toFixed(3)}%`
      if (barHeadRef.current) barHeadRef.current.style.left = `${(progress * 100).toFixed(3)}%`

      const timeEl = timeRef.current
      if (timeEl) {
        const text = fmtTime(rawPosition)
        if (timeEl.textContent !== text) timeEl.textContent = text
      }
      const bar = barRef.current
      if (bar) {
        const seconds = String(Math.round(rawPosition / 1000))
        if (bar.getAttribute('aria-valuenow') !== seconds) bar.setAttribute('aria-valuenow', seconds)
      }
    }

    update()
    if (!live) return
    let raf = 0
    const tick = (): void => {
      update()
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [live, anchor, duration, synced, timedLines, userOffsetMs, precise])

  const sourceInfo =
    found && lyrics
      ? [
          sourceLabel(lyrics.source),
          lyrics.source === 'demo'
            ? ''
            : lyrics.hasWordSync
              ? 'wortgenau'
              : lyrics.synced
                ? 'synchronisiert'
                : 'ohne Zeitmarker'
        ]
          .filter(Boolean)
          .join(' · ')
      : ''

  const inGap = synced && currentIndex >= 0 && highlightIndex === -1
  const sungCurrent =
    currentIndex >= 0 ? timedLines.slice(0, currentIndex + 1).filter((line) => line.text).length : 0

  const footerInfo = synced
    ? currentIndex < 0
      ? `Intro · ${sungTotal} Zeilen`
      : inGap
        ? `Pause · Zeile ${sungCurrent} / ${sungTotal}`
        : `Zeile ${sungCurrent} / ${sungTotal}`
    : found
      ? 'Text ohne Zeitmarker'
      : 'Karaoke'

  return (
    <motion.div
      ref={overlayRef}
      className="sp-karaoke"
      role="dialog"
      aria-label={`Karaoke – ${track.name}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: 'easeOut' }}
    >
      {track.cover ? (
        <KaraokeBackdrop cover={track.cover} />
      ) : (
        <div className="sp-karaoke-bg sp-karaoke-bg--fallback" aria-hidden />
      )}
      {visualsOn && effectiveVisualSettings ? (
        <VisualStage
          ref={visualStageRef}
          settings={effectiveVisualSettings}
          palette={palette ?? fallbackPalette}
          trackKey={track.uri || track.name}
          coverUrl={track.cover || undefined}
          lyricText={timedLines[highlightIndex]?.text ?? timedLines[currentIndex]?.text ?? ''}
          trackLabel={track.name + ' ' + (track.artists ?? []).join(' ')}
          onVisualOffsetChange={(ms) => setVisualOffsetMsState(clampVisualOffsetMs(ms))}
          onVisualSettingsChange={onVisualsChange}
          onSceneChange={onSceneChange}
          onTelemetry={onVisualTelemetry}
        />
      ) : null}
      {!visualsOn ? <div className="sp-karaoke-shade" aria-hidden /> : null}

      <header className="sp-karaoke-top">
        <div className="sp-karaoke-track">
          <TrackArt track={track} className="sp-karaoke-art" />
          <div className="sp-karaoke-meta">
            <div className="sp-karaoke-kicker">
              <IconMic className="sp-ico" />
              Karaoke
            </div>
            <div className="sp-karaoke-title">{track.name}</div>
            <div className="sp-karaoke-artist">
              {track.artists.join(', ') || 'Unbekannter Artist'}
              {track.album ? ` · ${track.album}` : ''}
            </div>
          </div>
        </div>

        <div className="sp-karaoke-top-right">
          {sourceInfo ? <span className="sp-karaoke-source">{sourceInfo}</span> : null}
          <span className={`sp-karaoke-playstate${paused ? ' is-paused' : ''}`}>
            <span className="sp-karaoke-dot" />
            {playLabel}
          </span>
          <button
            type="button"
            className={`sp-karaoke-visual-btn${visualsOn ? '' : ' is-off'}`}
            onClick={cycleVisuals}
            aria-pressed={visualsOn}
            title="Musik-Visuals durchschalten: Auto → Fraktale → Figuren → Mix → Aus (Taste V)"
          >
            <IconVisuals width={16} height={16} />
            {visualsOn ? VISUAL_MODE_LABELS[visualMode] : 'Visuals aus'}
          </button>
          <button type="button" className="sp-karaoke-close" onClick={onClose} aria-label="Karaoke schließen">
            <IconClose width={24} height={24} />
          </button>
        </div>
      </header>

      <main className="sp-karaoke-stage">
        {loading || !lyrics ? (
          <LoadingState track={track} />
        ) : lyrics.status === 'instrumental' ? (
          <MessageState
            kind="instrumental"
            title="Instrumental"
            text={`Für „${track.name}“ ist kein Songtext hinterlegt.`}
          />
        ) : lyrics.status === 'not-found' ? (
          <MessageState
            kind="not-found"
            title="Kein Songtext gefunden"
            text={`Für „${track.name}“ von ${track.artists.join(', ') || 'Unbekannter Artist'} wurde bei keinem Songtext-Dienst ein passender Text gefunden.`}
            onRetry={onRetry}
          />
        ) : lyrics.status === 'error' ? (
          <MessageState
            kind="error"
            title="Songtext konnte nicht geladen werden"
            text={lyrics.error || 'Die Songtext-Dienste sind gerade nicht erreichbar. Prüfe die Internetverbindung und versuche es erneut.'}
            onRetry={onRetry}
          />
        ) : found && synced ? (
          <SyncedLyrics
            lines={timedLines}
            currentIndex={currentIndex}
            highlightIndex={highlightIndex}
            anchor={anchor}
            offsetMs={userOffsetMs}
            precise={precise}
          />
        ) : (
          <PlainLyrics lines={lyrics.lines} anchor={anchor} />
        )}
      </main>

      <footer className="sp-karaoke-foot">
        <div className="sp-karaoke-lineinfo">
          <span className={`sp-karaoke-linecount${synced ? ' is-synced' : ''}`}>
            {synced && inGap ? (
              <span className="sp-karaoke-dots" aria-hidden><i /><i /><i /></span>
            ) : synced ? (
              <span className="sp-karaoke-eq" aria-hidden><i /><i /><i /></span>
            ) : null}
            {footerInfo}
          </span>
          <span className="sp-karaoke-closehint">
            <kbd>K</kbd> oder <kbd>Esc</kbd> zum Schließen · <kbd>V</kbd> Visuals
          </span>
          {synced ? (
            <span className="sp-karaoke-offset" role="group" aria-label="Lyrics-Zeitversatz">
              <button
                type="button"
                className="sp-karaoke-offset-btn"
                onClick={() => setUserOffsetMs((v) => clampOffset(v - 50))}
                aria-label="Text 0,05 Sekunden später"
                title="Text später (,)"
              >
                −
              </button>
              <span
                className="sp-karaoke-offset-value"
                title={`Offset ${fmtOffset(userOffsetMs)} (+ = Text früher). Tasten ,/. in 50-ms-Schritten (Shift = 0,25 s), 0 = zurücksetzen.`}
              >
                Offset {fmtOffset(userOffsetMs)}
              </span>
              <input
                type="range"
                className="sp-karaoke-offset-slider"
                min={-10000}
                max={10000}
                step={50}
                value={userOffsetMs}
                onChange={(e) => setUserOffsetMs(clampOffset(Number(e.target.value)))}
                aria-label="Lyrics-Zeitversatz in Millisekunden"
                title="Lyrics-Zeitversatz (Audio-Delay-Ausgleich)"
              />
              <button
                type="button"
                className="sp-karaoke-offset-btn"
                onClick={() => setUserOffsetMs((v) => clampOffset(v + 50))}
                aria-label="Text 0,05 Sekunden früher"
                title="Text früher (.)"
              >
                +
              </button>
              {userOffsetMs !== 0 ? (
                <button
                  type="button"
                  className="sp-karaoke-offset-btn"
                  onClick={() => setUserOffsetMs(0)}
                  aria-label="Offset zurücksetzen"
                  title="Offset zurücksetzen (0)"
                >
                  0
                </button>
              ) : null}
            </span>
          ) : null}
          {visualsOn ? (
            <span className="sp-karaoke-offset" role="group" aria-label="Visual Sync-Offset">
              <button
                type="button"
                className="sp-karaoke-offset-btn"
                onClick={() => setVisualOffsetMsState((v) => clampVisualOffsetMs(v - 10))}
                aria-label="Visuals 10 Millisekunden früher"
                title="Visuals 10 ms früher"
              >
                −
              </button>
              <span
                className="sp-karaoke-offset-value"
                title="Sync-Offset der Visuals (+ = Visuals später, z. B. bei Bluetooth-/TV-Verzögerung). Wird in den Einstellungen gespeichert."
              >
                Sync {visualOffsetMsState > 0 ? `+${visualOffsetMsState}` : visualOffsetMsState} ms
              </span>
              <input
                type="range"
                className="sp-karaoke-offset-slider"
                min={-500}
                max={500}
                step={5}
                value={visualOffsetMsState}
                onChange={(e) => setVisualOffsetMsState(clampVisualOffsetMs(Number(e.target.value)))}
                aria-label="Visual Sync-Offset in Millisekunden"
                title="Sync-Offset der Visuals (Bluetooth/TV ausgleichen)"
              />
              <button
                type="button"
                className="sp-karaoke-offset-btn"
                onClick={() => setVisualOffsetMsState((v) => clampVisualOffsetMs(v + 10))}
                aria-label="Visuals 10 Millisekunden später"
                title="Visuals 10 ms später"
              >
                +
              </button>
              {visualOffsetMsState !== 0 ? (
                <button
                  type="button"
                  className="sp-karaoke-offset-btn"
                  onClick={() => setVisualOffsetMsState(0)}
                  aria-label="Sync-Offset zurücksetzen"
                  title="Sync-Offset zurücksetzen"
                >
                  0
                </button>
              ) : null}
            </span>
          ) : null}
        </div>

        <div className="sp-karaoke-timeline">
          <span className="sp-karaoke-time" ref={timeRef}>{fmtTime(positionFromAnchor(anchor))}</span>
          <div
            className="sp-karaoke-bar"
            ref={barRef}
            role="progressbar"
            aria-label="Wiedergabeposition"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration / 1000)}
            aria-valuenow={Math.round(positionFromAnchor(anchor) / 1000)}
          >
            <div className="sp-karaoke-bar-fill" ref={barFillRef} />
            {synced && duration > 0
              ? timedLines.map((line, index) => {
                  if (!line.text) return null
                  const left = clamp01(line.timeMs / duration) * 100
                  const state =
                    index === highlightIndex
                      ? ' is-active'
                      : index < currentIndex || (index === currentIndex && highlightIndex === -1)
                        ? ' is-past'
                        : ''
                  return (
                    <span
                      key={`tick-${line.timeMs}-${index}`}
                      className={`sp-karaoke-tick${state}`}
                      style={{ left: `${left}%` }}
                      aria-hidden
                    />
                  )
                })
              : null}
            <span className="sp-karaoke-head" ref={barHeadRef} aria-hidden />
          </div>
          <span className="sp-karaoke-time sp-karaoke-time--total">{fmtTime(duration)}</span>
        </div>
      </footer>
    </motion.div>
  )
}
