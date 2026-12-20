import { useMemo, type CSSProperties } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { KaraokeMode, LyricsResult, PlaybackSnapshot, QueueEntry, TrackInfo } from '@shared/types'
import { MainTopbar, initials } from '../components/SpotifyShell'
import { IconMic } from '../components/Icons'
import { VisualizerBackground } from '../components/Visualizer'
import { usePosition } from '../hooks/usePosition'
import { findLineIndices, withLineEnds } from '../hooks/lyricLines'

type Props = {
  track: TrackInfo
  contextName?: string
  queue: { previous: QueueEntry[]; upcoming: QueueEntry[] }
  deviceName: string
  playback: PlaybackSnapshot | null
  lyrics: LyricsResult | null
  mainLyricsEnabled: boolean
  lyricOffsetMs: number
  mode: KaraokeMode
  onKaraoke: () => void
  onOpenHowTo: () => void
}

/**
 * Aktuelle Zeile (plus Vorgänger/Nachfolger) direkt im Hauptbildschirm –
 * dieselbe Zeilenberechnung wie im Karaoke-Overlay, nur kompakter.
 */
function LyricsPreview({
  playback,
  lyrics,
  durationMs,
  lyricOffsetMs,
  mode
}: {
  playback: PlaybackSnapshot | null
  lyrics: LyricsResult | null
  durationMs: number
  lyricOffsetMs: number
  mode: KaraokeMode
}): React.JSX.Element | null {
  const rawPosition = usePosition(playback)
  const position = Math.max(0, rawPosition + lyricOffsetMs)

  const timed = useMemo(() => {
    if (!lyrics || lyrics.status !== 'found' || !lyrics.synced) return []
    const raw = lyrics.lines.filter(
      (line): line is typeof line & { timeMs: number } =>
        typeof line.timeMs === 'number' && Boolean(line.text)
    )
    return withLineEnds(raw, durationMs)
  }, [lyrics, durationMs])

  if (timed.length === 0) return null

  const { currentIndex, highlightIndex } = findLineIndices(timed, position)
  const current = currentIndex >= 0 ? currentIndex : 0
  const cur = timed[current]
  const prev = current > 0 ? timed[current - 1] : undefined
  const next = timed[current + 1]
  const isActive = highlightIndex === current && currentIndex >= 0

  const fillPct =
    isActive && mode === 'precise' && cur
      ? Math.round(
          Math.max(0, Math.min(1, (position - cur.timeMs) / Math.max(800, cur.endMs - cur.timeMs))) * 100
        )
      : 100

  return (
    <motion.div
      key={current}
      className="sp-hero-lyrics"
      initial={{ opacity: 0.4, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      aria-live="off"
    >
      {prev ? <div className="sp-hero-lyric-prev">{prev.text}</div> : <div className="sp-hero-lyric-prev">&nbsp;</div>}
      <div className={`sp-hero-lyric-current${isActive ? '' : ' is-dim'}`}>
        {isActive && mode === 'precise' ? (
          <span className="sp-lyric-fill" style={{ '--karaoke-fill': `${fillPct}%` } as CSSProperties}>
            {cur.text}
          </span>
        ) : (
          cur.text
        )}
      </div>
      {next ? <div className="sp-hero-lyric-next">{next.text}</div> : <div className="sp-hero-lyric-next">&nbsp;</div>}
    </motion.div>
  )
}

export function NowPlaying({
  track,
  contextName,
  deviceName,
  playback,
  lyrics,
  mainLyricsEnabled,
  lyricOffsetMs,
  mode,
  onKaraoke,
  onOpenHowTo
}: Props): React.JSX.Element {
  return (
    <div className="sp-now">
      <div className="sp-now-bg" aria-hidden>
        <VisualizerBackground />
      </div>
      <MainTopbar deviceName={deviceName} onOpenHowTo={onOpenHowTo} />

      <section className="sp-hero">
        <AnimatePresence mode="wait">
          <motion.div
            key={track.uri || track.name}
            className="sp-hero-inner"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="sp-cover-wrap">
              {track.cover ? (
                <img className="sp-cover" src={track.cover} alt="" draggable={false} />
              ) : (
                <div className="sp-cover sp-cover-fallback">{initials(track.name) || '♪'}</div>
              )}
            </div>

            <div className="sp-hero-info">
              <div className="sp-hero-label">
                <span className="sp-eq" aria-hidden>
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span>Jetzt läuft</span>
                {contextName ? (
                  <>
                    <span className="sp-dot">·</span>
                    <span className="sp-hero-context">{contextName}</span>
                  </>
                ) : null}
              </div>

              <h1 className="sp-hero-title">{track.name}</h1>
              <div className="sp-hero-artist">{track.artists.join(', ') || 'Unbekannter Artist'}</div>
              <div className="sp-hero-subline">
                {track.album ? <span className="sp-hero-album">{track.album}</span> : null}
                {track.album ? <span className="sp-dot">·</span> : null}
                <span className="sp-hero-year">{new Date().getFullYear()}</span>
                {track.explicit ? <span className="sp-explicit">E</span> : null}
              </div>

              {mainLyricsEnabled ? (
                <LyricsPreview
                  playback={playback}
                  lyrics={lyrics}
                  durationMs={track.durationMs ?? 0}
                  lyricOffsetMs={lyricOffsetMs}
                  mode={mode}
                />
              ) : null}

              <div className="sp-hero-actions">
                <button type="button" className="sp-karaoke-btn" onClick={onKaraoke}>
                  <IconMic className="sp-ico" />
                  <span>Karaoke</span>
                  <kbd>K</kbd>
                </button>
                <span className="sp-chip sp-chip--green">
                  <span className="sp-chip-dot" />
                  Spotify Jam
                </span>
                <span className="sp-chip">
                  {track.explicit ? 'Explicit' : 'Musik'}
                </span>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </section>
    </div>
  )
}
