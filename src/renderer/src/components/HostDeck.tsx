import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  HostCommand,
  HostSnapshot,
  LyricsCandidate,
  LyricsQuery,
  Settings,
  SonosDeviceInfo,
  TvScreenMode,
  VisualQuality,
  VisualStyleProfile
} from '@shared/types'
import { useLyrics } from '../hooks/useLyrics'
import { fmtTime, usePosition } from '../hooks/usePosition'
import { findLineIndices, withLineEnds } from '../hooks/lyricLines'
import { AUTO_SCENES, SCENE_CATEGORIES, resolveAutoPool } from '../visuals/autoDirector'
import { sceneDisplayName } from '../visuals/scenes'
import { HubOverlay } from './HubOverlay'
import { HostPinModal } from './HostPinModal'
import {
  IconChevronRight,
  IconClose,
  IconDevices,
  IconHome,
  IconMic,
  IconMusic,
  IconNext,
  IconPause,
  IconPlay,
  IconQueue,
  IconRefresh,
  IconShuffle,
  IconSliders,
  IconVolume,
  IconVisuals,
  SpotifyMark
} from './Icons'

/**
 * Host-Steuerfenster (DJ-Deck / Zweitbildschirm).
 *
 * Läuft im selben Renderer-Bundle wie das TV-Display (?role=host),
 * besitzt aber keine eigenen Services: Alle Daten kommen als
 * HostSnapshot aus dem Main-Prozess (Single Source of Truth), alle
 * Aktionen gehen als validierte HostCommands zurück an den Main.
 * Es gibt bewusst keine Play/Pause/Prev-Buttons – die Soloist-
 * Anbindung ist read-only (Player-Bar zeigt nur den Status).
 *
 * Oberfläche: Spotify-Shell (Sidebar mit Seiten, Topbar, Player-Bar
 * unten) + Stream-Deck-Pads (quadratische Aktionskacheln mit Zustand)
 * pro Seite: Deck / Display / Visuals / Karaoke / Audio.
 */

const SCREEN_BUTTONS: Array<{ screen: TvScreenMode; label: string; icon: (size: number) => ReactNode }> = [
  { screen: 'auto', label: 'Auto', icon: (s) => <IconShuffle width={s} height={s} /> },
  { screen: 'now-playing', label: 'Now Playing', icon: (s) => <IconMusic width={s} height={s} /> },
  { screen: 'idle-qr', label: 'Idle / Jam-QR', icon: (s) => <IconQueue width={s} height={s} /> },
  { screen: 'karaoke', label: 'Karaoke', icon: (s) => <IconMic width={s} height={s} /> }
]

const SOURCE_LABELS: Record<string, string> = {
  pipewire: 'PipeWire',
  'wasapi-loopback': 'WASAPI',
  ambient: 'Ambient'
}

type DeckPage = 'deck' | 'display' | 'visuals' | 'karaoke' | 'audio'

const PAGE_TITLES: Record<DeckPage, string> = {
  deck: 'Deck',
  display: 'Display & Regie',
  visuals: 'Visuals',
  karaoke: 'Karaoke & Lyrics',
  audio: 'Audio-Hub'
}

const SCENE_DOT_COLORS = ['#1ed760', '#e13300', '#8d67ab', '#509bf5', '#e1118a', '#d84000', '#b49bc8', '#e5c07b']

function sceneDotColor(key: string): string {
  const category = SCENE_CATEGORIES[key] ?? key
  let sum = 0
  for (const ch of category) sum += ch.charCodeAt(0)
  return SCENE_DOT_COLORS[sum % SCENE_DOT_COLORS.length]
}

/** Stream-Deck-Pad: quadratische Aktionskachel mit Icon, Label, Status-Untertitel. */
function Pad(props: {
  icon?: ReactNode
  label: string
  sub?: string
  active?: boolean
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  title?: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={`hd-pad${props.active ? ' is-active' : ''}${props.primary ? ' is-primary' : ''}${props.danger ? ' is-danger' : ''}`}
      disabled={props.disabled}
      title={props.title}
      aria-pressed={props.active}
      onClick={props.onClick}
    >
      {props.icon ? <span className="hd-pad-icon">{props.icon}</span> : null}
      <span className="hd-pad-label">{props.label}</span>
      {props.sub ? <span className="hd-pad-sub">{props.sub}</span> : null}
    </button>
  )
}

function SliderRow(props: {
  label: string
  display: string
  min: number
  max: number
  step: number
  value: number
  disabled?: boolean
  onCommit: (value: number) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(props.value))
  useEffect(() => {
    setDraft(String(props.value))
  }, [props.value])
  const commit = (): void => {
    const value = Number(draft)
    if (Number.isFinite(value)) props.onCommit(value)
    else setDraft(String(props.value))
  }
  return (
    <div className="hd-slider-row">
      <span className="hd-slider-label">{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={Number(draft) || 0}
        disabled={props.disabled}
        aria-label={props.label}
        onChange={(e) => setDraft(e.target.value)}
        onPointerUp={commit}
        onBlur={commit}
      />
      <span className="hd-slider-value">{props.display}</span>
    </div>
  )
}

function Led(props: { label: string; on: boolean; danger?: boolean }): React.JSX.Element {
  return (
    <span className="hd-led-wrap" title={props.label}>
      <span className={`hd-led${props.on ? ' is-on' : ''}${props.danger && props.on ? ' is-danger' : ''}`} />
      {props.label}
    </span>
  )
}

export function HostDeck(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<HostSnapshot | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pinOpen, setPinOpen] = useState(false)
  const [bannerText, setBannerText] = useState('')
  const [bannerDuration, setBannerDuration] = useState(10)
  const [offsetScope, setOffsetScope] = useState<'global' | 'track'>('global')
  const [trackOffsetFetched, setTrackOffsetFetched] = useState<number | null>(null)
  const [candidates, setCandidates] = useState<LyricsCandidate[] | null>(null)
  const [candidatesLoading, setCandidatesLoading] = useState(false)
  const [page, setPage] = useState<DeckPage>(() => {
    try {
      const saved = window.localStorage.getItem('hd-page')
      return saved === 'display' || saved === 'visuals' || saved === 'karaoke' || saved === 'audio' ? saved : 'deck'
    } catch {
      return 'deck'
    }
  })

  useEffect(() => {
    try {
      window.localStorage.setItem('hd-page', page)
    } catch {
      // Persistenz der Seite ist optional.
    }
  }, [page])

  const showNotice = useCallback((message: string) => {
    setNotice(message)
  }, [])

  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => setNotice(null), 4500)
    return () => window.clearTimeout(id)
  }, [notice])

  useEffect(() => {
    if (!window.partyfy) return undefined
    let alive = true
    void window.partyfy
      .getHostSnapshot()
      .then((s) => {
        if (alive) setSnapshot(s)
      })
      .catch(() => undefined)
    const off = window.partyfy.onHostSnapshot((s) => setSnapshot(s))
    return () => {
      alive = false
      off()
    }
  }, [])

  const send = useCallback(
    async (cmd: HostCommand): Promise<boolean> => {
      if (!window.partyfy) return false
      try {
        const result = await window.partyfy.sendHostCommand(cmd)
        if (!result.ok) {
          showNotice(
            result.error === 'pin-required'
              ? 'PIN erforderlich – bitte entsperren.'
              : result.error === 'host-disabled'
                ? 'Host-Skip ist in den Einstellungen deaktiviert.'
                : result.error === 'no-track'
                  ? 'Kein Track aktiv.'
                  : `Befehl abgelehnt (${result.error ?? 'Fehler'}).`
          )
          return false
        }
        return true
      } catch {
        showNotice('Befehl an den Main-Prozess fehlgeschlagen.')
        return false
      }
    },
    [showNotice]
  )

  const doHostSkip = useCallback(async (): Promise<void> => {
    if (snapshot?.hostStatus.hasPin && !snapshot.hostStatus.unlocked) {
      setPinOpen(true)
      return
    }
    const ok = await send({ type: 'host-skip' })
    if (!ok) {
      // PIN evtl. gerade abgelaufen o. Ä.: Dialog anbieten.
      if (snapshot?.hostStatus.hasPin) setPinOpen(true)
    }
  }, [send, snapshot?.hostStatus.hasPin, snapshot?.hostStatus.unlocked])

  const settings: Settings | null = snapshot?.settings ?? null
  const bridge = snapshot?.bridge ?? null
  const playback = bridge?.playback ?? null
  const track = playback?.track ?? null
  const demo = Boolean(settings?.demo)
  const positionMs = usePosition(playback)

  const lyricsState = useLyrics(track, Boolean(track), demo)
  const lyrics = lyricsState.lyrics

  const trackUri = track?.uri ?? ''
  useEffect(() => {
    setTrackOffsetFetched(null)
    setCandidates(null)
    if (!trackUri || !window.partyfy) return
    let alive = true
    void window.partyfy
      .getLyricsOffsetMs(trackUri)
      .then((ms) => {
        if (alive) setTrackOffsetFetched(ms)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [trackUri])

  const trackOffset = lyrics?.offsetMs ?? trackOffsetFetched ?? 0
  const globalOffset = settings?.lyricOffsetMs ?? 0
  const activeOffset = offsetScope === 'global' ? globalOffset : trackOffset

  const setOffsetAbsolute = useCallback(
    (ms: number): void => {
      const clamped = Math.max(-3000, Math.min(3000, Math.round(ms)))
      if (offsetScope === 'track') setTrackOffsetFetched(clamped)
      void send({ type: 'lyrics-offset', scope: offsetScope, offsetMs: clamped })
    },
    [offsetScope, send]
  )

  // Teleprompter-Vorschau (gleiche Berechnung wie im TV-Karaoke).
  const timedLines = useMemo(() => {
    if (!lyrics || lyrics.status !== 'found' || !lyrics.synced) return []
    const raw = lyrics.lines.filter(
      (line): line is typeof line & { timeMs: number } => typeof line.timeMs === 'number'
    )
    return withLineEnds(raw, track?.durationMs ?? 0)
  }, [lyrics, track?.durationMs])

  const lyricPreview = useMemo(() => {
    if (timedLines.length === 0) return null
    const { currentIndex } = findLineIndices(timedLines, positionMs + activeOffset)
    return {
      previous: currentIndex > 0 ? (timedLines[currentIndex - 1]?.text ?? null) : null,
      current: currentIndex >= 0 ? (timedLines[currentIndex]?.text ?? null) : null,
      next: currentIndex >= 0 && currentIndex + 1 < timedLines.length ? (timedLines[currentIndex + 1]?.text ?? null) : null
    }
  }, [timedLines, positionMs, activeOffset])

  const displayLyric =
    lyricPreview ??
    (snapshot?.display?.lyric
      ? {
          previous: snapshot.display.lyric.previous,
          current: snapshot.display.lyric.current,
          next: snapshot.display.lyric.next
        }
      : null)
  const lyricStatus = lyrics?.status ?? snapshot?.display?.lyric?.status ?? null
  const lyricStatusLabel = lyricsState.loading
    ? 'Lädt …'
    : lyricStatus === 'found'
      ? 'Geladen'
      : lyricStatus === 'instrumental'
        ? 'Instrumental'
        : lyricStatus === 'not-found'
          ? 'Nicht gefunden'
          : lyricStatus === 'error'
            ? 'Fehler'
            : '—'

  // Tastaturkürzel (nur außerhalb von Eingabefeldern).
  const keyActionsRef = useRef<{
    skip: () => void
    offsetDelta: (delta: number) => void
    offsetReset: () => void
  } | null>(null)
  keyActionsRef.current = {
    skip: () => void doHostSkip(),
    offsetDelta: (delta) => setOffsetAbsolute(activeOffset + delta),
    offsetReset: () => setOffsetAbsolute(0)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        keyActionsRef.current?.skip()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const key = e.key
      if (key === 'k' || key === 'K') {
        e.preventDefault()
        void send({ type: 'toggle-karaoke' })
      } else if (key >= '1' && key <= '4') {
        const screens: TvScreenMode[] = ['auto', 'now-playing', 'idle-qr', 'karaoke']
        e.preventDefault()
        void send({ type: 'set-screen', screen: screens[Number(key) - 1] })
      } else if (key === ',') {
        e.preventDefault()
        keyActionsRef.current?.offsetDelta(e.shiftKey ? -250 : -50)
      } else if (key === '.') {
        e.preventDefault()
        keyActionsRef.current?.offsetDelta(e.shiftKey ? 250 : 50)
      } else if (key === '0') {
        e.preventDefault()
        keyActionsRef.current?.offsetReset()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadCandidates = useCallback(async (): Promise<void> => {
    if (!track || !window.partyfy) return
    const query: LyricsQuery = {
      uri: track.uri || undefined,
      trackName: track.name,
      artists: track.artists,
      albumName: track.album,
      durationMs: track.durationMs
    }
    setCandidatesLoading(true)
    try {
      const result = await window.partyfy.getLyricsCandidates(query)
      setCandidates(result.candidates)
    } catch {
      showNotice('Kandidaten konnten nicht geladen werden.')
    } finally {
      setCandidatesLoading(false)
    }
  }, [track, showNotice])

  const pinCandidate = useCallback(
    async (candidate: LyricsCandidate): Promise<void> => {
      if (!track || !window.partyfy) return
      try {
        await window.partyfy.pinLyricsCandidate(track.uri || track.name, candidate)
        lyricsState.retry()
        void send({ type: 'lyrics-retry' })
        showNotice('Lyrics-Kandidat angepinnt – TV lädt ihn neu.')
      } catch {
        showNotice('Pinnen fehlgeschlagen.')
      }
    },
    [track, lyricsState.retry, send, showNotice]
  )

  const clearPin = useCallback(async (): Promise<void> => {
    if (!track || !window.partyfy) return
    try {
      await window.partyfy.clearPinnedLyrics(track.uri || track.name)
      lyricsState.retry()
      void send({ type: 'lyrics-retry' })
      showNotice('Pin gelöst – TV lädt die beste Übereinstimmung neu.')
    } catch {
      showNotice('Pin lösen fehlgeschlagen.')
    }
  }, [track, lyricsState.retry, send, showNotice])

  if (!snapshot || !settings || !bridge) {
    return (
      <div className="hd-root hd-loading">
        <div className="hd-loading-text">Host-Steuerfenster lädt …</div>
        <div className="hd-loading-hint">Verbinde mit dem Main-Prozess (State-Broker).</div>
      </div>
    )
  }

  const telemetry = snapshot.telemetry
  const connectionLabel = settings.demo ? 'Demo' : bridge.connected ? 'Soloist' : 'Offline'
  const connectionClass = bridge.connected || settings.demo ? 'is-ok' : 'is-off'
  const durationMs = track?.durationMs ?? 0
  const progress = durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0
  const autoPool = new Set(resolveAutoPool(settings.visualAutoScenes))
  const visualMode = settings.visualMode ?? 'auto'
  const fixedBpm = settings.visualFixedBpm ?? 0
  const effectiveScreen = snapshot.display?.screen ?? null
  const requestedScreen = snapshot.display?.requestedScreen ?? 'auto'
  const playing = playback?.status === 'playing'
  const karaokeActive = effectiveScreen === 'karaoke'

  const patchVisual = (patch: Partial<Settings>): void => {
    void send({ type: 'visual-settings', patch })
  }

  const toggleAutoScene = (key: string, enabled: boolean): void => {
    if (!enabled && autoPool.size <= 1) {
      showNotice('Mindestens eine Szene muss im Auto-Pool bleiben.')
      return
    }
    const next = AUTO_SCENES.filter((k) => (enabled ? autoPool.has(k) || k === key : autoPool.has(k) && k !== key))
    void send({ type: 'set-auto-scenes', scenes: next })
  }

  const hubAction = (fn: () => Promise<unknown>): void => {
    void fn().catch(() => showNotice('Audio-Hub-Aktion fehlgeschlagen.'))
  }

  const navItems: Array<{ id: DeckPage; label: string; icon: ReactNode }> = [
    { id: 'deck', label: 'Deck', icon: <IconHome width={22} height={22} /> },
    { id: 'display', label: 'Display', icon: <IconDevices width={22} height={22} /> },
    { id: 'visuals', label: 'Visuals', icon: <IconVisuals width={22} height={22} /> },
    { id: 'karaoke', label: 'Karaoke', icon: <IconMic width={22} height={22} /> },
    { id: 'audio', label: 'Audio-Hub', icon: <IconVolume width={22} height={22} /> }
  ]

  return (
    <div className="hd-root">
      <div className="hd-main">
        {/* ---------- Spotify-Sidebar: Seiten + Mini-Status ---------- */}
        <aside className="hd-side" aria-label="Deck-Seiten">
          <div className="hd-side-brand">
            <SpotifyMark size={34} />
            <div className="hd-side-brand-text">
              <span className="hd-side-brand-name">Ultimate Spotify</span>
              <span className="hd-side-brand-sub">DJ-Deck · Host</span>
            </div>
          </div>

          <nav className="hd-side-nav" aria-label="Seiten">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`hd-side-nav-item${page === item.id ? ' is-active' : ''}`}
                aria-pressed={page === item.id}
                onClick={() => setPage(item.id)}
              >
                <span className="hd-side-nav-icon">{item.icon}</span>
                <span className="hd-side-nav-label">{item.label}</span>
              </button>
            ))}
          </nav>

          <div className="hd-side-spacer" />

          <div className="hd-side-now" title={track ? `${track.name} – ${track.artists.join(', ')}` : 'Kein Track'}>
            {track?.cover ? (
              <img className="hd-side-cover" src={track.cover} alt="" />
            ) : (
              <div className="hd-side-cover hd-side-cover--empty">
                <IconMusic width={20} height={20} />
              </div>
            )}
            <div className="hd-side-now-meta">
              <span className="hd-side-now-name">{track?.name ?? 'Kein Track'}</span>
              <span className="hd-side-now-artist">{track?.artists.join(', ') ?? ''}</span>
            </div>
            <span className="hd-side-now-state" aria-hidden title="Status (Steuerung in Spotify)">
              {playing ? <IconPause width={16} height={16} /> : <IconPlay width={16} height={16} />}
            </span>
          </div>

          <div className="hd-side-leds" aria-label="Live-Diagnose">
            <Led label="KICK" on={telemetry.kick} />
            <Led label="SNARE" on={telemetry.snare} />
            <Led label="HAT" on={telemetry.hat} />
            <Led label="HOLD" on={telemetry.hold} />
            <Led label="CLIP" on={telemetry.inputClipped} danger />
          </div>
        </aside>

        {/* ---------- Inhalt mit Topbar + Seiten ---------- */}
        <main className="hd-content">
          <header className="hd-topbar">
            <h1 className="hd-topbar-title">{PAGE_TITLES[page]}</h1>
            <div className="hd-head-badges">
              <span className={`hd-badge ${connectionClass}`}>{connectionLabel}</span>
              <span className="hd-badge">{SOURCE_LABELS[telemetry.source] ?? telemetry.source}</span>
              <span className="hd-badge">
                {fixedBpm > 0 ? `${fixedBpm} BPM fest` : telemetry.bpm !== null ? `${telemetry.bpm.toFixed(0)} BPM` : '— BPM'} · Conf{' '}
                {Math.round(telemetry.bpmConfidence * 100)}%
              </span>
              <span className={`hd-badge${telemetry.inputClipped ? ' is-danger' : ''}`}>{telemetry.inputClipped ? 'CLIP' : 'OK'}</span>
              <span className="hd-badge">
                Skip-Guard:{' '}
                {settings.hostSkipEnabled === false
                  ? 'aus'
                  : snapshot.hostStatus.hasPin && !snapshot.hostStatus.unlocked
                    ? 'PIN nötig'
                    : 'bereit'}
              </span>
            </div>
            <div className="hd-head-actions">
              <button type="button" className="hd-btn" onClick={() => void send({ type: 'toggle-tv-fullscreen' })}>
                TV-Vollbild
              </button>
              <button
                type="button"
                className="hd-btn hd-btn--ghost"
                onClick={() => void window.partyfy?.minimizeHostWindow()}
                aria-label="Host-Fenster minimieren"
              >
                Minimieren
              </button>
              <button
                type="button"
                className="hd-btn hd-btn--ghost"
                onClick={() => void window.partyfy?.closeHostWindow()}
                aria-label="Host-Fenster schließen"
              >
                Schließen
              </button>
            </div>
          </header>

          {notice ? (
            <div className="hd-notice" role="status">
              {notice}
            </div>
          ) : null}

          <div className="hd-page">
            {page === 'deck' && (
              <>
                <section className="hd-card hd-nowcard" aria-label="Aktueller Track">
                  {track?.cover ? (
                    <img className="hd-nowcard-cover" src={track.cover} alt="" />
                  ) : (
                    <div className="hd-nowcard-cover hd-cover--empty">
                      <IconMusic width={44} height={44} />
                    </div>
                  )}
                  <div className="hd-nowcard-meta">
                    <div className="hd-track-name">{track?.name ?? 'Kein Track'}</div>
                    <div className="hd-track-artist">{track?.artists.join(', ') ?? ''}</div>
                    <div className="hd-track-album">{track?.album ?? ''}</div>
                    <div className="hd-track-badges">
                      <span className={`hd-badge${playing ? ' is-ok' : ''}`}>
                        {playback ? (playing ? 'Läuft' : playback.status === 'paused' ? 'Pausiert' : playback.status) : '—'}
                      </span>
                      <span className="hd-badge">{bridge.auth.deviceName || 'Kein Gerät'}</span>
                      <span className="hd-badge">
                        TV: {effectiveScreen ?? '—'}
                        {requestedScreen !== 'auto' ? ` (erzwungen: ${requestedScreen})` : ''}
                      </span>
                    </div>
                  </div>
                </section>

                <h2 className="hd-section-title">Schnellzugriff</h2>
                <div className="hd-pad-grid" role="group" aria-label="Schnellzugriff-Pads">
                  <Pad
                    primary
                    icon={<IconNext width={26} height={26} />}
                    label="Host-Skip"
                    sub="Strg+Shift+N"
                    disabled={settings.hostSkipEnabled === false}
                    title={
                      settings.hostSkipEnabled === false
                        ? 'Host-Skip ist in den Einstellungen deaktiviert'
                        : 'Autorisierter Host-Skip – respektiert den PIN-Schutz'
                    }
                    onClick={() => void doHostSkip()}
                  />
                  <Pad
                    icon={<IconMic width={26} height={26} />}
                    label={karaokeActive ? 'Karaoke aus' : 'Karaoke an'}
                    sub={karaokeActive ? 'aktiv auf TV' : 'Taste K'}
                    active={karaokeActive}
                    onClick={() => void send({ type: 'toggle-karaoke' })}
                  />
                  <Pad
                    icon={<IconShuffle width={26} height={26} />}
                    label="Auto-Director"
                    sub={visualMode === 'auto' ? 'aktiv' : sceneDisplayName(visualMode)}
                    active={visualMode === 'auto'}
                    onClick={() => void send({ type: 'auto-director' })}
                  />
                  <Pad
                    icon={<IconChevronRight width={26} height={26} />}
                    label="Nächste Szene"
                    sub={snapshot.display?.currentScene ? sceneDisplayName(snapshot.display.currentScene) : '—'}
                    onClick={() => void send({ type: 'next-scene' })}
                  />
                  <Pad
                    icon={<IconVisuals width={26} height={26} />}
                    label="Drop-Flash"
                    sub="Impuls"
                    onClick={() => void send({ type: 'drop-flash' })}
                  />
                  <Pad
                    icon={<IconSliders width={26} height={26} />}
                    label="½-Beat-Nudge"
                    sub="Phase flippen"
                    onClick={() => void send({ type: 'nudge-half-beat' })}
                  />
                  <Pad
                    icon={<IconVolume width={26} height={26} />}
                    label={snapshot.fade.muted ? 'Ton an' : 'Stumm'}
                    sub={snapshot.fade.supported ? (snapshot.fade.muted ? 'stumm geschaltet' : 'Stream-Pegel') : 'nur Linux'}
                    active={snapshot.fade.muted}
                    danger={snapshot.fade.muted}
                    disabled={!snapshot.fade.supported}
                    title={snapshot.fade.supported ? 'Spotify-Stream leise/unleise schalten (pactl)' : snapshot.fade.unsupportedReason}
                    onClick={() => void send({ type: 'fade-mute', muted: !snapshot.fade.muted })}
                  />
                  <Pad
                    icon={<IconSliders width={26} height={26} />}
                    label="Auto-Fade"
                    sub={settings.autoFadeEnabled ? 'an' : 'aus'}
                    active={Boolean(settings.autoFadeEnabled)}
                    title={
                      snapshot.fade.supported
                        ? 'Automatischer Fade zwischen Songs ein/aus'
                        : snapshot.fade.unsupportedReason ?? 'Fade wird auf dieser Plattform nicht unterstützt'
                    }
                    onClick={() => void window.partyfy.setSettings({ autoFadeEnabled: !(settings.autoFadeEnabled ?? false) })}
                  />
                  <Pad
                    icon={<IconDevices width={26} height={26} />}
                    label="TV-Vollbild"
                    sub="F11-Äquivalent"
                    onClick={() => void send({ type: 'toggle-tv-fullscreen' })}
                  />
                  <Pad
                    icon={<IconRefresh width={26} height={26} />}
                    label="Lyrics neu laden"
                    sub="Cache umgehen"
                    disabled={!track}
                    onClick={() => {
                      lyricsState.retry()
                      void send({ type: 'lyrics-retry' })
                    }}
                  />
                </div>
                {!snapshot.fade.supported ? <p className="hd-hint">{snapshot.fade.unsupportedReason}</p> : null}
                <p className="hd-hint">
                  Play/Pause gibt es hier bewusst nicht: Die Soloist-Anbindung ist read-only – gesteuert wird am Handy
                  oder in Spotify. Alle Regler & Einstellungen stehen auf den Unterseiten (Visuals, Karaoke, Audio).
                </p>

                <div className="hd-queue-grid">
                  <section className="hd-card" aria-label="Warteschlange">
                    <h3 className="hd-card-title">
                      <IconQueue width={18} height={18} /> Als Nächstes
                    </h3>
                    <ul className="hd-list">
                      {bridge.queue.upcoming.length === 0 ? (
                        <li className="hd-list-empty">Keine Warteschlange.</li>
                      ) : (
                        bridge.queue.upcoming.slice(0, 14).map((entry, idx) => (
                          <li key={entry.uid} className="hd-list-item">
                            <span className="hd-list-idx">{idx + 1}</span>
                            <span className="hd-list-texts">
                              <span className="hd-list-name">{entry.track.name}</span>
                              <span className="hd-list-artist">{entry.track.artists.join(', ')}</span>
                            </span>
                          </li>
                        ))
                      )}
                    </ul>
                  </section>
                  <section className="hd-card" aria-label="Zuletzt gespielt">
                    <h3 className="hd-card-title">
                      <IconQueue width={18} height={18} /> Zuletzt gespielt
                    </h3>
                    <ul className="hd-list">
                      {(bridge.history ?? []).length === 0 ? (
                        <li className="hd-list-empty">Noch keine Historie.</li>
                      ) : (
                        (bridge.history ?? []).slice(0, 8).map((entry, idx) => (
                          <li key={`${entry.uri}-${entry.startedAt}-${idx}`} className="hd-list-item">
                            <span className="hd-list-idx">{(bridge.history ?? []).length - idx}</span>
                            <span className="hd-list-texts">
                              <span className="hd-list-name">{entry.name}</span>
                              <span className="hd-list-artist">
                                {entry.artists.join(', ')}
                                {entry.skipped ? ' · übersprungen' : ''}
                              </span>
                            </span>
                          </li>
                        ))
                      )}
                    </ul>
                  </section>
                </div>
              </>
            )}

            {page === 'display' && (
              <>
                <h2 className="hd-section-title">TV-Screen</h2>
                <div className="hd-pad-grid hd-pad-grid--screens" role="group" aria-label="TV-Screen">
                  {SCREEN_BUTTONS.map((button) => (
                    <Pad
                      key={button.screen}
                      icon={button.icon(30)}
                      label={button.label}
                      sub={
                        effectiveScreen === button.screen
                          ? 'aktiv auf TV'
                          : requestedScreen === button.screen && requestedScreen !== 'auto'
                            ? 'erzwungen'
                            : `Taste ${SCREEN_BUTTONS.findIndex((b) => b.screen === button.screen) + 1}`
                      }
                      active={effectiveScreen === button.screen}
                      onClick={() => void send({ type: 'set-screen', screen: button.screen })}
                    />
                  ))}
                </div>
                <p className="hd-hint">
                  Aktiv auf TV: <b>{effectiveScreen ?? '—'}</b>
                  {requestedScreen !== 'auto' ? (
                    <>
                      {' '}
                      · vom Deck erzwungen: <b>{requestedScreen}</b>
                    </>
                  ) : (
                    <> · folgt der Wiedergabe</>
                  )}
                  {' · '}Tasten <kbd>1</kbd>–<kbd>4</kbd>, <kbd>K</kbd> Karaoke.
                </p>

                <section className="hd-card" aria-label="TV-Durchsage">
                  <h3 className="hd-card-title">
                    <IconMic width={18} height={18} /> Durchsage (Banner)
                  </h3>
                  {snapshot.banner ? (
                    <p className="hd-banner-live">
                      Aktiv auf TV: „{snapshot.banner.text}“ (noch{' '}
                      {Math.max(0, Math.round((snapshot.banner.expiresAtMs - Date.now()) / 1000))} s)
                    </p>
                  ) : null}
                  <div className="hd-banner-row">
                    <input
                      type="text"
                      className="hd-input hd-input--grow"
                      value={bannerText}
                      maxLength={200}
                      placeholder="Text fürs TV-Display …"
                      aria-label="Durchsage-Text"
                      onChange={(e) => setBannerText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && bannerText.trim()) {
                          void send({ type: 'banner-show', text: bannerText.trim(), durationSec: bannerDuration })
                        }
                      }}
                    />
                    <input
                      type="number"
                      className="hd-input hd-input--num"
                      min={1}
                      max={120}
                      value={bannerDuration}
                      aria-label="Dauer in Sekunden"
                      onChange={(e) => setBannerDuration(Math.max(1, Math.min(120, Number(e.target.value) || 10)))}
                    />
                    <span className="hd-hint-inline">s</span>
                    <button
                      type="button"
                      className="hd-btn hd-btn--primary"
                      disabled={!bannerText.trim()}
                      onClick={() => void send({ type: 'banner-show', text: bannerText.trim(), durationSec: bannerDuration })}
                    >
                      Auf TV zeigen
                    </button>
                    <button
                      type="button"
                      className="hd-btn"
                      disabled={!snapshot.banner}
                      onClick={() => void send({ type: 'banner-hide' })}
                    >
                      Sofort ausblenden
                    </button>
                  </div>
                </section>

                <section className="hd-card" aria-label="Live-Diagnose">
                  <h3 className="hd-card-title">
                    <IconVisuals width={18} height={18} /> Live-Diagnose
                  </h3>
                  <div className="hd-leds">
                    <Led label="KICK" on={telemetry.kick} />
                    <Led label="SNARE" on={telemetry.snare} />
                    <Led label="HAT" on={telemetry.hat} />
                    <Led label="HOLD" on={telemetry.hold} />
                    <Led label="CLIP" on={telemetry.inputClipped} danger />
                  </div>
                  <div className="hd-diag-grid">
                    {[
                      ['BPM', fixedBpm > 0 ? `${fixedBpm} (fest)` : telemetry.bpm !== null ? telemetry.bpm.toFixed(1) : '—'],
                      ['Confidence', `${Math.round(telemetry.bpmConfidence * 100)}%`],
                      ['Song-State', telemetry.songState ?? '—'],
                      ['Quelle', SOURCE_LABELS[telemetry.source] ?? telemetry.source],
                      ['RMS', telemetry.inputRms.toFixed(3)],
                      ['Peak', telemetry.inputPeak.toFixed(2)],
                      ['TV-Screen', effectiveScreen ?? '—'],
                      ['Szene', snapshot.display?.currentScene ? sceneDisplayName(snapshot.display.currentScene) : '—'],
                      ['Modus', sceneDisplayName(visualMode)]
                    ].map(([label, value]) => (
                      <div key={label} className="hd-diag-item">
                        <span className="hd-diag-label">{label}</span>
                        <span className="hd-diag-value">{value}</span>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}

            {page === 'visuals' && (
              <>
                <h2 className="hd-section-title">Regie</h2>
                <div className="hd-pad-grid" role="group" aria-label="Visual-Regie">
                  <Pad
                    icon={<IconShuffle width={26} height={26} />}
                    label="Auto-Director"
                    sub={visualMode === 'auto' ? 'aktiv' : sceneDisplayName(visualMode)}
                    active={visualMode === 'auto'}
                    onClick={() => void send({ type: 'auto-director' })}
                  />
                  <Pad
                    icon={<IconChevronRight width={26} height={26} />}
                    label="Nächste Szene"
                    sub={snapshot.display?.currentScene ? sceneDisplayName(snapshot.display.currentScene) : '—'}
                    onClick={() => void send({ type: 'next-scene' })}
                  />
                  <Pad
                    icon={<IconVisuals width={26} height={26} />}
                    label="Drop-Flash"
                    sub="Impuls"
                    onClick={() => void send({ type: 'drop-flash' })}
                  />
                  <Pad
                    icon={<IconSliders width={26} height={26} />}
                    label="½-Beat-Nudge"
                    sub="Phase flippen"
                    onClick={() => void send({ type: 'nudge-half-beat' })}
                  />
                </div>

                <h2 className="hd-section-title">Szenen</h2>
                <p className="hd-hint">
                  Pad antippen = Szene auf TV erzwingen. Chip <b>Auto</b> = Szene im Auto-Pool ein/aus. Laufend:{' '}
                  <b>{snapshot.display?.currentScene ? sceneDisplayName(snapshot.display.currentScene) : '—'}</b>
                </p>
                <div className="hd-scene-pad-grid">
                  {AUTO_SCENES.map((key) => {
                    const inPool = autoPool.has(key)
                    const isCurrent = snapshot.display?.currentScene === key
                    return (
                      <div
                        key={key}
                        className={`hd-scene-pad${isCurrent ? ' is-current' : ''}${inPool ? '' : ' is-off'}`}
                      >
                        <button
                          type="button"
                          className="hd-scene-pad-main"
                          onClick={() => void send({ type: 'force-scene', scene: key })}
                          title="Szene auf dem TV erzwingen"
                          aria-pressed={isCurrent}
                        >
                          <span className="hd-scene-dot" style={{ background: sceneDotColor(key) }} aria-hidden />
                          <span className="hd-scene-name">{sceneDisplayName(key)}</span>
                          <span className="hd-scene-sub">{isCurrent ? 'Läuft gerade' : inPool ? 'Auto-Pool' : 'Nicht im Auto'}</span>
                        </button>
                        <button
                          type="button"
                          className={`hd-scene-chip${inPool ? ' is-on' : ''}`}
                          onClick={() => toggleAutoScene(key, !inPool)}
                          title="Im Auto-Modus verwenden"
                          aria-pressed={inPool}
                          aria-label={`${sceneDisplayName(key)} im Auto-Modus ${inPool ? 'deaktivieren' : 'aktivieren'}`}
                        >
                          Auto
                        </button>
                      </div>
                    )
                  })}
                </div>

                <section className="hd-card" aria-label="Visual-Regler">
                  <h3 className="hd-card-title">
                    <IconSliders width={18} height={18} /> Live-Regler
                  </h3>
                  <SliderRow
                    label="Visual-Offset"
                    display={`${settings.visualOffsetMs ?? 0} ms`}
                    min={-500}
                    max={500}
                    step={10}
                    value={settings.visualOffsetMs ?? 0}
                    onCommit={(v) => patchVisual({ visualOffsetMs: v })}
                  />
                  <SliderRow
                    label="Empfindlichkeit"
                    display={`${(settings.visualSensitivity ?? 1).toFixed(2)}×`}
                    min={0.5}
                    max={2}
                    step={0.05}
                    value={settings.visualSensitivity ?? 1}
                    onCommit={(v) => patchVisual({ visualSensitivity: v })}
                  />
                  <SliderRow
                    label="Intensität"
                    display={`${(settings.visualIntensity ?? 1).toFixed(2)}×`}
                    min={0}
                    max={2.5}
                    step={0.05}
                    value={settings.visualIntensity ?? 1}
                    onCommit={(v) => patchVisual({ visualIntensity: v })}
                  />
                  <div className="hd-slider-row">
                    <span className="hd-slider-label">Tempo</span>
                    <button
                      type="button"
                      className={`hd-btn hd-btn--small${fixedBpm === 0 ? ' is-active' : ''}`}
                      onClick={() => patchVisual({ visualFixedBpm: 0 })}
                    >
                      Auto
                    </button>
                    <button
                      type="button"
                      className={`hd-btn hd-btn--small${fixedBpm > 0 ? ' is-active' : ''}`}
                      onClick={() => patchVisual({ visualFixedBpm: fixedBpm > 0 ? fixedBpm : 128 })}
                    >
                      Fest
                    </button>
                    <span className="hd-slider-value">{fixedBpm > 0 ? `${fixedBpm} BPM` : 'automatisch'}</span>
                  </div>
                  {fixedBpm > 0 ? (
                    <SliderRow
                      label="Festes BPM"
                      display={`${fixedBpm} BPM`}
                      min={80}
                      max={160}
                      step={1}
                      value={fixedBpm}
                      onCommit={(v) => patchVisual({ visualFixedBpm: v })}
                    />
                  ) : null}
                  <div className="hd-slider-row">
                    <span className="hd-slider-label">Stil</span>
                    <select
                      className="hd-select"
                      value={settings.visualStyle ?? 'balanced'}
                      aria-label="Visual-Stil"
                      onChange={(e) => patchVisual({ visualStyle: e.target.value as VisualStyleProfile })}
                    >
                      <option value="balanced">Balanced (ruhig)</option>
                      <option value="concert">Concert (Techno)</option>
                    </select>
                    <span className="hd-slider-label">Qualität</span>
                    <select
                      className="hd-select"
                      value={settings.visualQuality ?? 'auto'}
                      aria-label="Render-Qualität"
                      onChange={(e) => patchVisual({ visualQuality: e.target.value as VisualQuality })}
                    >
                      <option value="auto">Auto</option>
                      <option value="low">Niedrig</option>
                      <option value="medium">Mittel</option>
                      <option value="high">Hoch</option>
                    </select>
                  </div>
                </section>
              </>
            )}

            {page === 'karaoke' && (
              <>
                <section className="hd-card" aria-label="Teleprompter">
                  <h3 className="hd-card-title">
                    <IconMic width={18} height={18} /> Teleprompter
                    <span className={`hd-badge${lyricStatus === 'found' ? ' is-ok' : ''}`}>{lyricStatusLabel}</span>
                  </h3>
                  <div className="hd-teleprompter" aria-live="polite">
                    <div className="hd-tele-prev">{displayLyric?.previous ?? ' '}</div>
                    <div className="hd-tele-current">{displayLyric?.current ?? (track ? '—' : 'Kein Track')}</div>
                    <div className="hd-tele-next">{displayLyric?.next ?? ' '}</div>
                  </div>
                </section>

                <h2 className="hd-section-title">Lyrics-Offset</h2>
                <div className="hd-pad-grid hd-pad-grid--offset" role="group" aria-label="Lyrics-Offset">
                  <Pad
                    icon={<IconMusic width={24} height={24} />}
                    label="Global"
                    sub={`${globalOffset} ms`}
                    active={offsetScope === 'global'}
                    onClick={() => setOffsetScope('global')}
                  />
                  <Pad
                    icon={<IconMusic width={24} height={24} />}
                    label="Pro Track"
                    sub={`${trackOffset} ms`}
                    active={offsetScope === 'track'}
                    disabled={!track}
                    onClick={() => setOffsetScope('track')}
                  />
                  <Pad label="-250" sub="ms" onClick={() => setOffsetAbsolute(activeOffset - 250)} />
                  <Pad label="-50" sub="ms" onClick={() => setOffsetAbsolute(activeOffset - 50)} />
                  <Pad label="0" sub="Reset" onClick={() => setOffsetAbsolute(0)} />
                  <Pad label="+50" sub="ms" onClick={() => setOffsetAbsolute(activeOffset + 50)} />
                  <Pad label="+250" sub="ms" onClick={() => setOffsetAbsolute(activeOffset + 250)} />
                </div>
                <section className="hd-card" aria-label="Offset fein">
                  <SliderRow
                    label="Offset fein"
                    display={`${activeOffset > 0 ? '+' : ''}${activeOffset} ms`}
                    min={-2000}
                    max={2000}
                    step={10}
                    value={activeOffset}
                    disabled={!track}
                    onCommit={(v) => setOffsetAbsolute(v)}
                  />
                  <p className="hd-hint">
                    Aktiv: <b>{offsetScope === 'global' ? 'Global' : 'Pro Track'}</b> · Global {globalOffset} ms · dieser Track{' '}
                    {trackOffset} ms · Tasten <kbd>,</kbd>/<kbd>.</kbd> (±50, Shift ±250), <kbd>0</kbd> = Reset.
                  </p>
                </section>

                <h2 className="hd-section-title">Suche & Kandidaten</h2>
                <div className="hd-pad-grid" role="group" aria-label="Lyrics-Aktionen">
                  <Pad
                    icon={<IconRefresh width={26} height={26} />}
                    label="Erneut suchen"
                    sub="Cache umgehen"
                    disabled={!track}
                    onClick={() => {
                      lyricsState.retry()
                      void send({ type: 'lyrics-retry' })
                    }}
                  />
                  <Pad
                    icon={<IconQueue width={26} height={26} />}
                    label={candidatesLoading ? 'Lädt …' : 'Kandidaten laden'}
                    sub="Auswahl ansehen"
                    disabled={!track || candidatesLoading}
                    onClick={() => void loadCandidates()}
                  />
                  {lyrics?.diagnostics?.pinned ? (
                    <Pad
                      icon={<IconClose width={26} height={26} />}
                      label="Pin lösen"
                      sub="Kandidat angepinnt"
                      onClick={() => void clearPin()}
                    />
                  ) : null}
                </div>
                {candidates && candidates.length > 0 ? (
                  <ul className="hd-candidates">
                    {candidates.map((candidate) => (
                      <li key={candidate.candidateId} className="hd-candidate">
                        <div className="hd-candidate-head">
                          <span className="hd-candidate-title">
                            {candidate.title} · {candidate.artists.join(', ')}
                          </span>
                          <span className="hd-badge">Score {Math.round(candidate.score * 100)}%</span>
                          {candidate.accepted ? <span className="hd-badge is-ok">Treffer</span> : null}
                        </div>
                        <div className="hd-candidate-meta">
                          {candidate.providerId} ·{' '}
                          {candidate.durationDiffMs !== null
                            ? `Dauer Δ ${candidate.durationDiffMs > 0 ? '+' : ''}${Math.round(candidate.durationDiffMs / 1000)} s`
                            : 'Dauer unbekannt'}
                          {candidate.hasWordSync ? ' · wortgenau' : ''}
                        </div>
                        <div className="hd-candidate-preview">„{candidate.preview}“</div>
                        <button type="button" className="hd-btn hd-btn--small" onClick={() => void pinCandidate(candidate)}>
                          Pinnen
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : candidates ? (
                  <p className="hd-hint">Keine Kandidaten gefunden.</p>
                ) : null}
              </>
            )}

            {page === 'audio' && (
              <HubOverlay
                inline
                status={snapshot.hub}
                onStart={() => hubAction(() => window.partyfy.hubStart())}
                onStop={() => hubAction(() => window.partyfy.hubStop())}
                onToggle={(sink, enabled) => hubAction(() => window.partyfy.hubSetEnabled(sink, enabled))}
                onDelay={(sink, ms) => hubAction(() => window.partyfy.hubSetDelay(sink, ms))}
                onDefault={(on) => hubAction(() => window.partyfy.hubSetDefault(on))}
                sonos={snapshot.sonos}
                onSonosDiscover={() => hubAction(() => window.partyfy.sonosDiscover())}
                onSonosToggle={(uuid, enabled) => hubAction(() => window.partyfy.sonosSetEnabled(uuid, enabled))}
                onSonosVolume={(uuid, volume) => hubAction(() => window.partyfy.sonosSetVolume(uuid, volume))}
                onSonosPlayPause={(device: SonosDeviceInfo) =>
                  hubAction(() =>
                    device.state === 'PLAYING' ? window.partyfy.sonosPause(device.uuid) : window.partyfy.sonosPlay(device.uuid)
                  )
                }
                onSonosGroup={() => hubAction(() => window.partyfy.sonosGroup())}
                onSonosUngroup={(uuid) => hubAction(() => window.partyfy.sonosUngroup(uuid))}
                onSonosStreamStart={() => hubAction(() => window.partyfy.sonosStreamStart())}
                onSonosStreamStop={() => hubAction(() => window.partyfy.sonosStreamStop())}
                onSonosAdd={(address) => hubAction(() => window.partyfy.sonosAdd(address))}
              />
            )}
          </div>
        </main>
      </div>

      {/* ---------- Spotify-Player-Bar (nur Status/Anzeige) ---------- */}
      <footer className="hd-playerbar" aria-label="Now Playing Status">
        <div className="hd-player-left">
          {track?.cover ? (
            <img className="hd-player-cover" src={track.cover} alt="" />
          ) : (
            <div className="hd-player-cover hd-cover--empty">
              <IconMusic width={18} height={18} />
            </div>
          )}
          <div className="hd-player-meta">
            <span className="hd-player-name">{track?.name ?? 'Kein Track'}</span>
            <span className="hd-player-artist">{track?.artists.join(', ') ?? ''}</span>
          </div>
          <span className="hd-player-state" aria-hidden title="Status (Steuerung in Spotify)">
            {playing ? <IconPause width={18} height={18} /> : <IconPlay width={18} height={18} />}
          </span>
        </div>
        <div className="hd-player-center">
          <div className="hd-progress" aria-hidden>
            <div className="hd-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <div className="hd-progress-times">
            <span>{fmtTime(positionMs)}</span>
            <span className="hd-player-readonly">Nur Anzeige · Steuerung in Spotify</span>
            <span>{fmtTime(durationMs)}</span>
          </div>
        </div>
        <div className="hd-player-right">
          <span className="hd-player-device">{bridge.auth.deviceName || 'Kein Gerät'}</span>
          <span className="hd-badge">{SOURCE_LABELS[telemetry.source] ?? telemetry.source}</span>
          <span className="hd-badge">
            {fixedBpm > 0 ? `${fixedBpm} BPM fest` : telemetry.bpm !== null ? `${telemetry.bpm.toFixed(0)} BPM` : '— BPM'}
          </span>
        </div>
      </footer>

      {pinOpen ? (
        <HostPinModal
          key="hostdeck-pin"
          onClose={() => setPinOpen(false)}
          onUnlock={async (pin) => {
            const result = await window.partyfy.hostUnlock(pin)
            if (result.ok) {
              setPinOpen(false)
              void send({ type: 'host-skip' })
            }
            return result.ok
          }}
        />
      ) : null}
    </div>
  )
}
