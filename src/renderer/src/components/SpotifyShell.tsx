import { useEffect, useRef, useState, type ReactNode } from 'react'
import QRCode from 'qrcode'
import type { PlaybackSnapshot, QueueEntry, Settings, TrackHistoryEntry, TrackInfo } from '@shared/types'
import {
  IconDevices,
  IconHeart,
  IconHelp,
  IconHome,
  IconLibrary,
  IconMusic,
  IconNext,
  IconPause,
  IconPlay,
  IconPlus,
  IconPrev,
  IconQueue,
  IconRepeat,
  IconSearch,
  IconShuffle,
  IconSliders,
  IconVolume,
  SpotifyMark
} from './Icons'
import { fmtTime, positionFromAnchor, usePlaybackAnchor } from '../hooks/usePosition'

function formatClock(date: Date): string {
  return date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
}

/**
 * Uhr als eigenständige Komponente: Ihr 1-s-Timer rendert nur diese eine
 * Zeile neu, statt (wie früher über einen State in App) die ganze UI.
 */
export function SpClock({ className }: { className?: string }): React.JSX.Element {
  const [text, setText] = useState(() => formatClock(new Date()))
  useEffect(() => {
    const id = window.setInterval(() => setText(formatClock(new Date())), 1000)
    return () => window.clearInterval(id)
  }, [])
  return <span className={className}>{text}</span>
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

export function TrackArt({ track, className }: { track: TrackInfo; className?: string }): React.JSX.Element {
  if (track.cover) {
    return <img className={className} src={track.cover} alt="" draggable={false} />
  }
  return <div className={`${className} sp-art-fallback`}>{initials(track.name) || '♪'}</div>
}

export function sourceIsJam(source: string): boolean {
  return source === 'queue'
}

export type ShellMode = 'now' | 'idle' | 'pairing' | 'offline'

type ShellProps = {
  mode: ShellMode
  playback: PlaybackSnapshot | null
  queue: { previous: QueueEntry[]; upcoming: QueueEntry[] }
  history: TrackHistoryEntry[]
  settings: Settings
  deviceName: string
  isPlaying: boolean
  onSkipClick: (event: { shiftKey: boolean }) => void
  /** Kurzer Fehlerhinweis direkt am Skip-Button (z. B. Gerät reagiert nicht). */
  skipNotice?: string | null
  children: ReactNode
}

export function SpotifyShell({
  mode,
  playback,
  queue,
  history,
  settings,
  deviceName,
  isPlaying,
  onSkipClick,
  skipNotice,
  children
}: ShellProps): React.JSX.Element {
  const jamUrl = settings.jamUrl.trim()
  const [qr, setQr] = useState('')

  useEffect(() => {
    let alive = true
    if (!jamUrl) {
      setQr('')
      return
    }
    QRCode.toDataURL(jamUrl, {
      width: 260,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' }
    })
      .then((value) => {
        if (alive) setQr(value)
      })
      .catch(() => {
        if (alive) setQr('')
      })
    return () => {
      alive = false
    }
  }, [jamUrl])

  return (
    <div className={`sp-shell${mode === 'now' ? ' sp-shell--queue' : ''}`}>
      <aside className="sp-sidebar">
        <div className="sp-logo">
          <SpotifyMark size={32} />
          <span className="sp-logo-text">Spotify</span>
        </div>

        <nav className="sp-nav" aria-label="Navigation">
          <div className="sp-nav-item is-active">
            <IconHome className="sp-ico" />
            <span>Start</span>
          </div>
          <div className="sp-nav-item">
            <IconSearch className="sp-ico" />
            <span>Suchen</span>
          </div>
        </nav>

        <div className="sp-library-head">
          <span className="sp-lib-title">
            <IconLibrary className="sp-ico" />
            <span>Deine Bibliothek</span>
          </span>
          <IconPlus className="sp-ico sp-plus" />
        </div>

        <div className="sp-library">
          <div className="sp-lib-item">
            <div className="sp-pinned-tile sp-pinned-tile--green">
              <IconMusic className="sp-ico" />
            </div>
            <div className="sp-lib-text">
              <div className="sp-lib-name">Party Screen</div>
              <div className="sp-lib-sub">Spotify Connect · Gerät</div>
            </div>
          </div>

          <div className="sp-lib-item">
            <div className="sp-pinned-tile">
              <IconQueue className="sp-ico" />
            </div>
            <div className="sp-lib-text">
              <div className="sp-lib-name">Warteschlange</div>
              <div className="sp-lib-sub">
                {queue.upcoming.length > 0 ? `${queue.upcoming.length} Songs als Nächstes` : 'Noch leer'}
              </div>
            </div>
          </div>

          {history.length > 0 || queue.previous.length > 0 ? (
            <>
              <div className="sp-lib-label">Zuletzt gespielt</div>
              {(history.length > 0
                ? history.slice(0, 4).map((h) => ({
                    key: `${h.uri}-${h.endedAt}`,
                    name: h.name,
                    artists: h.artists,
                    cover: h.cover,
                    skipped: h.skipped,
                    origin: h.origin
                  }))
                : queue.previous.slice(0, 4).map((entry) => ({
                    key: entry.uid,
                    name: entry.track.name,
                    artists: entry.track.artists,
                    cover: entry.track.cover,
                    skipped: false,
                    origin: sourceIsJam(entry.source) ? ('jam' as const) : ('playlist' as const)
                  }))
              ).map((item) => (
                <div className="sp-recent" key={item.key}>
                  <TrackArt
                    track={{ uri: '', name: item.name, artists: item.artists, cover: item.cover }}
                    className="sp-recent-art"
                  />
                  <div className="sp-lib-text">
                    <div className="sp-lib-name">
                      {item.name}
                      {item.skipped ? (
                        <span className="sp-recent-skip" title="Übersprungen" aria-label="Übersprungen">
                          <IconNext className="sp-ico" />
                        </span>
                      ) : null}
                    </div>
                    <div className="sp-lib-sub">
                      {item.artists.join(', ') || 'Unbekannter Artist'}
                      {item.origin === 'jam' ? ' · Jam' : item.origin === 'playlist' ? ' · Playlist' : ''}
                    </div>
                  </div>
                </div>
              ))}
            </>
          ) : null}
        </div>

        <div className="sp-sidebar-bottom">
          <div className="sp-jam-card">
            {jamUrl && qr ? (
              <>
                <img className="sp-jam-qr" src={qr} alt="Jam-QR-Code" draggable={false} />
                <div className="sp-jam-text-wrap">
                  <div className="sp-jam-title">Spotify Jam</div>
                  <div className="sp-jam-text">Scanne den Code und füge Songs hinzu.</div>
                </div>
              </>
            ) : (
              <>
                <div className="sp-jam-qr sp-jam-qr--empty">
                  <IconMusic className="sp-ico" />
                </div>
                <div className="sp-jam-text-wrap">
                  <div className="sp-jam-title">Spotify Jam</div>
                  <div className="sp-jam-text">
                    {jamUrl ? 'QR-Code wird erstellt …' : 'Jam-Link in den Einstellungen (F1) hinterlegen.'}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="sp-sidebar-foot">
            <span className="sp-foot-item">
              <IconSliders className="sp-ico" />
              <span>Einstellungen</span>
            </span>
            <kbd>F1</kbd>
          </div>
        </div>
      </aside>

      <main className="sp-main">{children}</main>

      {mode === 'now' ? <QueuePanel upcoming={queue.upcoming} /> : null}

      <PlayerBar playback={playback} isPlaying={isPlaying} deviceName={deviceName} onSkipClick={onSkipClick} skipNotice={skipNotice} />

      <div className="sp-sr-only" aria-live="polite">
        {settings.tickerText}
      </div>
    </div>
  )
}

export function MainTopbar({
  deviceName,
  onOpenHowTo
}: {
  deviceName: string
  onOpenHowTo: () => void
}): React.JSX.Element {
  return (
    <header className="sp-topbar">
      <div className="sp-topbar-left">
        <span className="sp-top-pill">
          <IconDevices className="sp-ico" />
          {deviceName || 'Party Screen'}
        </span>
      </div>
      <div className="sp-topbar-right">
        <button className="sp-howto-btn" onClick={onOpenHowTo} title="Kurzanleitung &amp; Schnelleinstieg">
          <IconHelp className="sp-ico" />
          <span>How-To / Hilfe</span>
        </button>
        <span className="sp-top-hint">F1 · Einstellungen</span>
        <SpClock className="sp-clock" />
        <span className="sp-avatar" aria-hidden>
          P
        </span>
      </div>
    </header>
  )
}

function QueuePanel({ upcoming }: { upcoming: QueueEntry[] }): React.JSX.Element {
  const items = upcoming.slice(0, 10)
  return (
    <aside className="sp-queue">
      <div className="sp-queue-head">Warteschlange</div>
      {items.length === 0 ? (
        <div className="sp-queue-empty">
          <div className="sp-empty-circle">
            <IconQueue className="sp-ico" />
          </div>
          <div className="sp-queue-empty-title">Die Warteschlange ist leer</div>
          <div className="sp-queue-empty-text">Gäste können über Spotify Jam Songs hinzufügen.</div>
        </div>
      ) : (
        <>
          <div className="sp-queue-sub">
            <span>Als Nächstes</span>
            <span className="sp-queue-count">{upcoming.length}</span>
          </div>
          <ul className="sp-queue-list">
            {items.map((entry, index) => (
              <li key={entry.uid} className={`sp-queue-item${index === 0 ? ' is-first' : ''}`}>
                <TrackArt track={entry.track} className="sp-queue-art" />
                <div className="sp-queue-text">
                  <div className="sp-queue-name">
                    <span className="sp-queue-name-text">{entry.track.name}</span>
                    {sourceIsJam(entry.source) ? <span className="sp-src-jam">JAM</span> : null}
                  </div>
                  <div className="sp-queue-artist">{entry.track.artists.join(', ') || 'Unbekannter Artist'}</div>
                </div>
                <span className="sp-queue-dur">
                  {entry.track.durationMs ? fmtTime(entry.track.durationMs) : ''}
                </span>
              </li>
            ))}
          </ul>
          <div className="sp-queue-foot">Songs hinzufügen über Spotify Jam</div>
        </>
      )}
    </aside>
  )
}

function PlayerProgress({
  playback,
  track
}: {
  playback: PlaybackSnapshot | null
  track: TrackInfo | null
}): React.JSX.Element {
  const anchor = usePlaybackAnchor(playback)
  const duration = track?.durationMs ?? 0
  const live = anchor.playing && anchor.speed > 0
  const timeRef = useRef<HTMLSpanElement>(null)
  const fillRef = useRef<HTMLDivElement>(null)
  const knobRef = useRef<HTMLSpanElement>(null)

  // Fortschritt direkt ins DOM schreiben (kein React-Render pro Frame).
  useEffect(() => {
    const apply = (): void => {
      const position = track ? positionFromAnchor(anchor) : 0
      const pct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0
      if (timeRef.current) {
        const text = fmtTime(position)
        if (timeRef.current.textContent !== text) timeRef.current.textContent = text
      }
      if (fillRef.current) fillRef.current.style.width = `${pct.toFixed(2)}%`
      if (knobRef.current) knobRef.current.style.left = `${pct.toFixed(2)}%`
    }
    apply()
    if (!live) return
    let raf = 0
    let lastApply = 0
    const tick = (now: number): void => {
      // 20 fps reicht für den schmalen Fortschrittsbalken und spart
      // zwei Drittel der Repaint-Arbeit gegenüber voller rAF-Rate.
      if (now - lastApply >= 50) {
        lastApply = now
        apply()
      }
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [anchor, live, track, duration])

  const initial = track ? positionFromAnchor(anchor) : 0
  const initialPct = duration > 0 ? Math.min(100, Math.max(0, (initial / duration) * 100)) : 0

  return (
    <div className="sp-player-progress">
      <span className="sp-time" ref={timeRef}>{fmtTime(track ? initial : 0)}</span>
      <div className="sp-progress">
        {track ? <div className="sp-progress-fill" ref={fillRef} style={{ width: `${initialPct}%` }} /> : null}
        {track ? <span className="sp-progress-knob" ref={knobRef} style={{ left: `${initialPct}%` }} /> : null}
      </div>
      <span className="sp-time">{fmtTime(duration)}</span>
    </div>
  )
}

function PlayerBar({
  playback,
  isPlaying,
  deviceName,
  onSkipClick,
  skipNotice
}: {
  playback: PlaybackSnapshot | null
  isPlaying: boolean
  deviceName: string
  onSkipClick: (event: { shiftKey: boolean }) => void
  skipNotice?: string | null
}): React.JSX.Element {
  const track = playback?.track ?? null
  const paused = Boolean(track) && !isPlaying

  const controlled = Boolean(track) && isPlaying

  return (
    <footer className="sp-player">
      <div className="sp-player-left">
        {track ? (
          <TrackArt track={track} className="sp-player-art" />
        ) : (
          <div className="sp-player-art sp-art-empty">
            <IconMusic className="sp-ico" />
          </div>
        )}
        <div className="sp-player-meta">
          <div className="sp-player-title">{track ? track.name : 'Nichts läuft'}</div>
          <div className="sp-player-artist">
            {track
              ? track.artists.join(', ') || 'Unbekannter Artist'
              : paused
                ? 'Pausiert'
                : 'Starte einen Jam auf Party Screen'}
          </div>
        </div>
        <IconHeart className="sp-ico sp-player-like" />
      </div>

      <div className="sp-player-center">
        <div className="sp-controls">
          <IconShuffle className="sp-ico sp-ctrl sp-ctrl--dim" />
          <IconPrev className="sp-ico sp-ctrl" />
          <span className={`sp-play${controlled ? '' : ' is-paused'}`}>
            {controlled ? <IconPause className="sp-play-ico" /> : <IconPlay className="sp-play-ico" />}
          </span>
          <button
            type="button"
            className="sp-ctrl-btn"
            onClick={onSkipClick}
            aria-label="Song überspringen"
            title="Song überspringen – Shift+Klick: Host-Skip"
          >
            <IconNext className="sp-ico sp-ctrl" />
          </button>
          {skipNotice ? (
            <span className="sp-skip-notice" role="status">
              {skipNotice}
            </span>
          ) : null}
          <IconRepeat className="sp-ico sp-ctrl sp-ctrl--dim" />
        </div>
        <PlayerProgress playback={playback} track={track} />
      </div>

      <div className="sp-player-right">
        <span className="sp-player-device">
          <IconDevices className="sp-ico" />
          <span>{deviceName || 'Party Screen'}</span>
        </span>
        <IconQueue className="sp-ico sp-player-ico" />
        <IconVolume className="sp-ico sp-player-ico" />
        <div className="sp-volume" aria-hidden>
          <div className="sp-volume-fill" style={{ width: '70%' }} />
        </div>
        <SpClock className="sp-clock sp-player-clock" />
      </div>
    </footer>
  )
}
