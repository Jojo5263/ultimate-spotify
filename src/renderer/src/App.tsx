import { useCallback, useEffect, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { BridgeState, HubStatus, PlaybackSnapshot, QueueEntry, Settings, TrackInfo } from '@shared/types'
import { usePartyfy } from './hooks/usePartyfy'
import { useDemoState } from './hooks/useDemoState'
import { useCoverPalette } from './hooks/useCoverPalette'
import { useLyrics } from './hooks/useLyrics'
import { useAiLyrics } from './hooks/useAiLyrics'
import { SpotifyShell, type ShellMode } from './components/SpotifyShell'
import { SpotifyMark } from './components/Icons'
import { KaraokeOverlay } from './components/KaraokeOverlay'
import { HubOverlay } from './components/HubOverlay'
import { NowPlaying } from './screens/NowPlaying'
import { IdleJam } from './screens/IdleJam'
import { Pairing } from './screens/Pairing'
import { SoloistOffline } from './screens/SoloistOffline'
import { SettingsOverlay } from './screens/SettingsOverlay'

const DEMO_JAM_URL = 'https://spotify.link/partyfy-demo-jam'

const EMPTY_QUEUE: { previous: QueueEntry[]; upcoming: QueueEntry[] } = { previous: [], upcoming: [] }

export default function App(): React.JSX.Element {
  const { state, settings } = usePartyfy()
  const [showSettings, setShowSettings] = useState(false)
  const [karaokeOpen, setKaraokeOpen] = useState(false)
  const [hubOpen, setHubOpen] = useState(false)
  const [hubStatus, setHubStatus] = useState<HubStatus | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.partyfy.getFlags().then((f) => {
      if (!alive) return
      setPreview(f.preview)
      if (f.preview === 'settings') setShowSettings(true)
      if (f.preview === 'karaoke') setKaraokeOpen(true)
      if (f.preview === 'hub') setHubOpen(true)
    })
    return () => {
      alive = false
    }
  }, [])

  const demoActive = Boolean(settings?.demo)
  const demo = useDemoState(demoActive)
  const active: BridgeState | null = demoActive ? demo : state
  const playback = active?.playback ?? null
  const track = playback?.track ?? null

  const loggedIn = Boolean(active?.connected && active.auth.loggedIn)
  const playing = Boolean(loggedIn && playback && playback.status === 'playing' && track)
  const paused = Boolean(loggedIn && playback && playback.status === 'paused' && track)

  const paletteSeed = track ? track.uri || track.name : 'partyfy-idle'
  const palette = useCoverPalette(track?.cover, paletteSeed)
  const lyricsState = useLyrics(track, karaokeOpen && Boolean(track), demoActive)
  const aiLyrics = useAiLyrics({
    track,
    karaokeOpen,
    lyrics: lyricsState.lyrics,
    lyricsLoading: lyricsState.loading,
    enabled: settings?.geminiEnabled ?? true,
    demo: demoActive
  })
  const existing = lyricsState.lyrics
  const existingSynced = existing?.status === 'found' && existing.synced ? existing : null
  const existingPlain = existing?.status === 'found' && !existing.synced ? existing : null
  const aiResult = aiLyrics.aiLyrics
  // Vorrang: vorhandener synchronisierter Text > getakteter Bestandstext >
  // vorhandener Plain-Text > rein ergänzter Text. Laden zeigt nur, solange
  // es noch gar keinen Text gibt.
  const effectiveLyrics =
    existingSynced ??
    (aiResult?.source === 'gemini-timestamped' ? aiResult : null) ??
    existingPlain ??
    aiResult ??
    existing
  const hasAnyText = Boolean(existingSynced || existingPlain || aiResult)
  const effectiveLyricsLoading = lyricsState.loading || (aiLyrics.busy && !hasAnyText)

  const handleLyricOffsetChange = useCallback((ms: number) => {
    void window.partyfy.setSettings({ lyricOffsetMs: ms })
  }, [])

  const refreshHub = useCallback(async () => {
    try {
      setHubStatus(await window.partyfy.getHubStatus())
    } catch {
      // Statusabfrage ist nicht kritisch; das Overlay zeigt dann den Ladezustand.
    }
  }, [])

  useEffect(() => window.partyfy.onHubChanged((s) => setHubStatus(s)), [])

  useEffect(() => {
    if (hubOpen) void refreshHub()
  }, [hubOpen, refreshHub])

  const hubAction = async (fn: () => Promise<HubStatus>): Promise<void> => {
    try {
      setHubStatus(await fn())
    } catch (err) {
      console.warn('[partyfy] hub action failed', err)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const typing = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      )
      if (e.key === 'F1') {
        e.preventDefault()
        setShowSettings((s) => !s)
        return
      }
      if (e.key === 'F11') {
        e.preventDefault()
        void window.partyfy.toggleFullscreen()
        return
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'q') {
        e.preventDefault()
        window.partyfy.quit()
        return
      }
      if (e.key === 'Escape') {
        if (showSettings) {
          e.preventDefault()
          setShowSettings(false)
          return
        }
        if (karaokeOpen) {
          e.preventDefault()
          setKaraokeOpen(false)
          return
        }
        if (hubOpen) {
          e.preventDefault()
          setHubOpen(false)
          return
        }
      }
      if (typing || showSettings || e.ctrlKey || e.metaKey || e.altKey) return

      const key = e.key.toLowerCase()
      if (key === 'k' && (karaokeOpen || track)) {
        e.preventDefault()
        setKaraokeOpen((open) => !open)
        return
      }
      if (key === 'h') {
        e.preventDefault()
        setHubOpen((open) => !open)
        return
      }
      if (key === 's') {
        setShowSettings(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showSettings, karaokeOpen, hubOpen, track])

  const style = {
    '--p1': palette.primary,
    '--p2': palette.secondary,
    '--p3': palette.accent
  } as CSSProperties

  if (!settings) {
    return (
      <div className="app sp-boot" style={style}>
        <SpotifyMark size={56} />
        <div className="sp-boot-text">Spotify</div>
      </div>
    )
  }

  let mode: ShellMode = 'idle'
  let screenKey = 'idle'
  let content: ReactNode = null
  let deviceName = active?.auth.deviceName || 'Party Screen'
  let queue: { previous: QueueEntry[]; upcoming: QueueEntry[] } = active?.queue ?? EMPTY_QUEUE
  let shellPlayback: PlaybackSnapshot | null = null
  let shellSettings: Settings = settings
  let pausedTrack: TrackInfo | null = null
  let pausedArtist = ''

  const pausedPreview: PlaybackSnapshot | null = demo.playback
    ? { ...demo.playback, status: 'paused', speed: 0, positionMs: 96000 }
    : null

  if (preview === 'idle' || preview === 'paused') {
    const isPausedPreview = preview === 'paused'
    mode = 'idle'
    screenKey = 'idle'
    deviceName = settings.demo ? demo.auth.deviceName : state?.auth.deviceName || 'Party Screen'
    queue = demo.queue
    shellSettings = { ...settings, jamUrl: settings.jamUrl || DEMO_JAM_URL }
    pausedTrack = isPausedPreview ? pausedPreview?.track ?? null : null
    pausedArtist = pausedTrack?.artists.join(', ') ?? ''
    shellPlayback = isPausedPreview ? pausedPreview : null
    content = (
      <IdleJam
        queue={queue}
        settings={shellSettings}
        deviceName={deviceName}
       
        pausedTrack={pausedTrack}
        pausedArtist={pausedArtist}
      />
    )
  } else if (preview === 'pairing') {
    mode = 'pairing'
    screenKey = 'pairing'
    queue = EMPTY_QUEUE
    content = (
      <Pairing
        deviceName={state?.auth.deviceName || 'Party Screen'}
        soloistUrl={settings.soloistUrl}
       
      />
    )
  } else if (preview === 'offline') {
    mode = 'offline'
    screenKey = 'offline'
    queue = EMPTY_QUEUE
    content = (
      <SoloistOffline soloistUrl={settings.soloistUrl} error="Verbindung abgelehnt (ECONNREFUSED)" />
    )
  } else if (demoActive) {
    deviceName = demo.auth.deviceName
    queue = demo.queue
    pausedTrack = paused ? track : null
    pausedArtist = pausedTrack?.artists.join(', ') ?? ''
    if (playing && playback && track) {
      mode = 'now'
      screenKey = 'now'
      shellPlayback = playback
      content = (
        <NowPlaying
          track={track}
          contextName={playback.contextName}
          queue={queue}
          deviceName={deviceName}
         
          videoEnabled={settings.videoEnabled ?? true} onKaraoke={() => setKaraokeOpen(true)}
        />
      )
    } else {
      mode = 'idle'
      screenKey = 'idle'
      shellPlayback = paused ? playback : null
      content = (
        <IdleJam
          queue={queue}
          settings={settings}
          deviceName={deviceName}
         
          pausedTrack={pausedTrack}
          pausedArtist={pausedArtist}
        />
      )
    }
  } else if (!state) {
    mode = 'idle'
    screenKey = 'boot'
    content = null
  } else if (!state.connected) {
    mode = 'offline'
    screenKey = 'offline'
    queue = EMPTY_QUEUE
    content = <SoloistOffline soloistUrl={state.soloistUrl || settings.soloistUrl} error={state.error} />
  } else if (!state.auth.loggedIn) {
    mode = 'pairing'
    screenKey = 'pairing'
    queue = EMPTY_QUEUE
    content = <Pairing deviceName={state.auth.deviceName} soloistUrl={state.soloistUrl} />
  } else {
    deviceName = state.auth.deviceName || 'Party Screen'
    queue = state.queue
    if (playing && playback && track) {
      mode = 'now'
      screenKey = 'now'
      shellPlayback = playback
      content = (
        <NowPlaying
          track={track}
          contextName={playback.contextName}
          queue={queue}
          deviceName={deviceName}
         
          videoEnabled={settings.videoEnabled ?? true} onKaraoke={() => setKaraokeOpen(true)}
        />
      )
    } else {
      mode = 'idle'
      screenKey = 'idle'
      shellPlayback = paused ? playback : null
      pausedTrack = paused ? track : null
      pausedArtist = pausedTrack?.artists.join(', ') ?? ''
      content = (
        <IdleJam
          queue={queue}
          settings={settings}
          deviceName={deviceName}
         
          pausedTrack={pausedTrack}
          pausedArtist={pausedArtist}
        />
      )
    }
  }

  return (
    <div className="app" style={style}>
      <SpotifyShell
        mode={mode}
        playback={shellPlayback}
        queue={queue}
        settings={shellSettings}
        deviceName={deviceName}
        isPlaying={shellPlayback?.status === 'playing'}
       
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={screenKey}
            className="sp-screen"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
          >
            {content}
          </motion.div>
        </AnimatePresence>
      </SpotifyShell>

      <AnimatePresence>
        {karaokeOpen && track && playback ? (
          <KaraokeOverlay
            key="karaoke"
            playback={playback}
            track={track}
            lyrics={effectiveLyrics}
            loading={effectiveLyricsLoading}
            globalOffsetMs={settings.lyricOffsetMs ?? 0}
            mode={settings.karaokeMode ?? 'precise'}
            onGlobalOffsetChange={handleLyricOffsetChange}
            onClose={() => setKaraokeOpen(false)}
            onRetry={lyricsState.retry}
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {hubOpen ? (
          <HubOverlay
            key="hub"
            status={hubStatus}
            onClose={() => setHubOpen(false)}
            onStart={() => void hubAction(() => window.partyfy.hubStart())}
            onStop={() => void hubAction(() => window.partyfy.hubStop())}
            onToggle={(sink, enabled) => void hubAction(() => window.partyfy.hubSetEnabled(sink, enabled))}
            onDelay={(sink, ms) => void hubAction(() => window.partyfy.hubSetDelay(sink, ms))}
            onDefault={(on) => void hubAction(() => window.partyfy.hubSetDefault(on))}
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {showSettings ? (
          <SettingsOverlay
            key="settings"
            settings={settings}
            onClose={() => setShowSettings(false)}
            onOpenHub={() => {
              setShowSettings(false)
              setHubOpen(true)
            }}
          />
        ) : null}
      </AnimatePresence>
    </div>
  )
}
