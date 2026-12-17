import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import type { KaraokeMode, LyricLine, LyricsResult, PlaybackSnapshot, TrackInfo } from '@shared/types'
import { fmtTime, positionFromAnchor, usePlaybackAnchor, type PlaybackAnchor } from '../hooks/usePosition'
import { IconClose, IconMic, IconMusic, IconRefresh } from './Icons'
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
  loadingText?: string
  onGlobalOffsetChange: (ms: number) => void
  onClose: () => void
  onRetry: () => void
}

function sourceLabel(source: LyricsResult['source']): string {
  switch (source) {
    case 'lrclib':
      return 'LRCLIB'
    case 'lyrics.ovh':
      return 'Lyrics.ovh'
    case 'demo':
      return 'Demo'
    case 'gemini-generated':
      return 'KI-generiert'
    case 'gemini-transcribed':
      return 'KI-Transkription'
    case 'gemini-timestamped':
      return 'KI-Zeitmarken'
    default:
      return ''
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function findActiveIndex(lines: Array<LyricLine & { timeMs: number }>, position: number): number {
  let low = 0
  let high = lines.length - 1
  let answer = -1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (lines[mid].timeMs <= position) {
      answer = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return answer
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
/* Zeilenende schätzen                                                 */
/* LRC kennt nur Startzeiten. Spotify/Musixmatch führen echte         */
/* Endzeiten mit; bei LRCLIB schätzen wir das gesungene Ende:         */
/* Wort-Zeiten, falls vorhanden, sonst Textlänge × Tempo der          */
/* Nachbarzeilen (lyricflow-Ansatz), gedeckelt auf den nächsten       */
/* Zeilenstart. Danach gilt die Zeit als Pause ohne aktive Zeile.     */
/* ------------------------------------------------------------------ */

type TimedLine = LyricLine & { timeMs: number; endMs: number }

function clampNum(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function withLineEnds(
  lines: Array<LyricLine & { timeMs: number }>,
  durationMs: number
): TimedLine[] {
  // Gesangs-Tempo (ms pro Zeichen) aus Zeilen mit normalem Abstand ableiten.
  const paces: number[] = []
  lines.forEach((line, i) => {
    const next = lines[i + 1]
    if (!next || !line.text) return
    const gap = next.timeMs - line.timeMs
    if (gap > 0 && gap <= 12000) paces.push(gap / Math.max(1, line.text.length))
  })
  const paceMsPerChar = paces.length > 0 ? clampNum(median(paces), 45, 220) : 85

  return lines.map((line, i) => {
    const next = lines[i + 1]
    const ceiling = next ? next.timeMs : durationMs > line.timeMs ? durationMs : line.timeMs + 8000
    if (!line.text) return { ...line, endMs: line.timeMs }

    let estimatedEnd: number
    if (line.words && line.words.length > 0) {
      const first = line.words[0].timeMs
      const last = line.words[line.words.length - 1].timeMs
      const avgStep = line.words.length > 1 ? (last - first) / (line.words.length - 1) : 450
      estimatedEnd = last + clampNum(avgStep, 300, 1500)
    } else {
      estimatedEnd = line.timeMs + clampNum(line.text.length * paceMsPerChar, 1200, 10000)
    }
    return { ...line, endMs: Math.min(ceiling, Math.max(line.timeMs + 300, estimatedEnd)) }
  })
}

/** Index der zuletzt gestarteten Zeile und der gerade gesungenen Zeile (-1 = Pause). */
function findLineIndices(
  lines: TimedLine[],
  position: number
): { currentIndex: number; highlightIndex: number } {
  const currentIndex = findActiveIndex(lines, position)
  const highlightIndex =
    currentIndex >= 0 && lines[currentIndex].text && position < lines[currentIndex].endMs
      ? currentIndex
      : -1
  return { currentIndex, highlightIndex }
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

function LoadingState({ track, text }: { track: TrackInfo; text?: string }): React.JSX.Element {
  return (
    <div className="sp-karaoke-state">
      <div className="sp-karaoke-state-icon sp-karaoke-state-icon--pulse">
        <IconMic />
      </div>
      <h2 className="sp-karaoke-state-title">{text ?? 'Songtext wird geladen …'}</h2>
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
  loadingText,
  onGlobalOffsetChange,
  onClose,
  onRetry
}: Props): React.JSX.Element {
  const overlayRef = useRef<HTMLDivElement>(null)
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
      ? `${sourceLabel(lyrics.source)}${lyrics.source === 'demo' ? '' : ` · ${lyrics.hasWordSync ? 'wortgenau' : lyrics.synced ? 'synchronisiert' : 'ohne Zeitmarker'}`}`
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
      <div className="sp-karaoke-shade" aria-hidden />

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
          <button type="button" className="sp-karaoke-close" onClick={onClose} aria-label="Karaoke schließen">
            <IconClose width={24} height={24} />
          </button>
        </div>
      </header>

      <main className="sp-karaoke-stage">
        {loading || !lyrics ? (
          <LoadingState track={track} text={loadingText} />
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
            text={`Für „${track.name}“ von ${track.artists.join(', ') || 'Unbekannter Artist'} wurde weder bei LRCLIB noch bei Lyrics.ovh ein Text gefunden.`}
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
            <kbd>K</kbd> oder <kbd>Esc</kbd> zum Schließen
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
