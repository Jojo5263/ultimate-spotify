import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { BridgeState, HubStatus, PlaybackSnapshot, QueueEntry, Settings, SonosStatus, TrackInfo } from '@shared/types'
import { usePartyfy } from './hooks/usePartyfy'
import { useDemoState } from './hooks/useDemoState'
import { useCoverPalette } from './hooks/useCoverPalette'
import { useLyrics } from './hooks/useLyrics'
import { SpotifyShell, type ShellMode } from './components/SpotifyShell'
import { SpotifyMark } from './components/Icons'
import { KaraokeOverlay } from './components/KaraokeOverlay'
import { HubOverlay } from './components/HubOverlay'
import { HostPinModal } from './components/HostPinModal'
import { NowPlaying } from './screens/NowPlaying'
import { IdleJam } from './screens/IdleJam'
import { Pairing } from './screens/Pairing'
import { SoloistOffline } from './screens/SoloistOffline'
import { SettingsOverlay } from './screens/SettingsOverlay'
import { HowToModal } from './components/HowToModal'
import {
  ensureSystemAudioCapture,
  stopSystemAudioCapture,
  systemAudioCaptureNeeded
} from './visuals/systemAudioCapture'

const DEMO_JAM_URL = 'https://spotify.link/partyfy-demo-jam'

function matchesChord(e: KeyboardEvent, chord: string): boolean {
  const parts = chord.toLowerCase().split('+').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return false
  const mods = new Set(parts.slice(0, -1))
  if (mods.has('ctrl') !== e.ctrlKey) return false
  if (mods.has('shift') !== e.shiftKey) return false
  if (mods.has('alt') !== e.altKey) return false
  if (mods.has('meta') !== e.metaKey) return false
  const keyPart = parts[parts.length - 1]
  const wanted = keyPart === 'space' ? ' ' : keyPart
  return e.key.toLowerCase() === wanted
}

const EMPTY_QUEUE: { previous: QueueEntry[]; upcoming: QueueEntry[] } = { previous: [], upcoming: [] }

// Windows: System-Audio (WASAPI-Loopback) für den Visualizer aufnehmen,
// solange Visualizer/Karaoke-Visuals aktiv sind. Fehler (kein Gerät)
// bedeuten nur Ambient-Fallback im Renderer – kein Crash.
function useWindowsSystemAudioCapture(settings: Settings | null): void {
  useEffect(() => {
    if (window.partyfy?.platform !== 'win32') return
    if (systemAudioCaptureNeeded(settings)) {
      void ensureSystemAudioCapture().catch((err) => {
        console.warn('[partyfy] WASAPI-Loopback nicht verfügbar – Ambient-Fallback', err)
      })
    } else {
      stopSystemAudioCapture()
    }
  }, [settings])
}

export default function App(): React.JSX.Element {
  const { state, settings } = usePartyfy()
  useWindowsSystemAudioCapture(settings)
  const [showSettings, setShowSettings] = useState(false)
  const [showHowTo, setShowHowTo] = useState(false)
  const [karaokeOpen, setKaraokeOpen] = useState(false)
  const [hubOpen, setHubOpen] = useState(false)
  const [hubStatus, setHubStatus] = useState<HubStatus | null>(null)
  const [sonosStatus, setSonosStatus] = useState<SonosStatus | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.partyfy.getFlags().then((f) => {
      if (!alive) return
      setPreview(f.preview)
      if (f.preview === 'settings') setShowSettings(true)
      if (f.preview === 'karaoke') setKaraokeOpen(true)
      if (f.preview === 'hub') setHubOpen(true)
      if (f.preview === 'welcome') setShowHowTo(true)
      // Preview-Modi (Screenshots) bekommen keinen Auto-Welcome darüber.
      if (f.preview && f.preview !== 'welcome') setShowHowTo(false)
    })
    return () => {
      alive = false
    }
  }, [])

  // Welcome-Bildschirm: bei jedem Start zeigen, bis er mit
  // „Los geht's“ bestätigt wurde. Im Demo-/Preview-Modus nicht
  // automatisch öffnen (Screenshots/Testläufe bleiben ungestört).
  useEffect(() => {
    if (!settings || settings.welcomeSeen || settings.demo || preview) return
    setShowHowTo(true)
  }, [settings?.welcomeSeen, settings?.demo, preview])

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
  const lyricsState = useLyrics(track, (karaokeOpen || (settings?.mainLyricsEnabled ?? true)) && Boolean(track), demoActive)

  const handleLyricOffsetChange = useCallback((ms: number) => {
    void window.partyfy.setSettings({ lyricOffsetMs: ms })
  }, [])

  const handleVisualsChange = useCallback((patch: Partial<Settings>) => {
    void window.partyfy.setSettings(patch)
  }, [])

  // Anleitung schließen: nur „Los geht's“ (confirmed) merkt sich
  // welcomeSeen – Esc/Überspringen zeigt den Welcome-Bildschirm
  // beim nächsten Start erneut.
  const closeHowTo = useCallback((confirmed: boolean) => {
    setShowHowTo(false)
    if (confirmed) {
      void window.partyfy
        .setSettings({ welcomeSeen: true })
        .catch(() => undefined)
    }
  }, [])

  const [pinOpen, setPinOpen] = useState(false)
  const [skipNotice, setSkipNotice] = useState<string | null>(null)
  const skipNoticeTimerRef = useRef<number | null>(null)

  const showSkipNotice = useCallback((message: string) => {
    setSkipNotice(message)
    if (skipNoticeTimerRef.current !== null) window.clearTimeout(skipNoticeTimerRef.current)
    skipNoticeTimerRef.current = window.setTimeout(() => setSkipNotice(null), 4000)
  }, [])

  const skipErrorText = useCallback((error?: string): string => {
    switch (error) {
      case 'skip-in-progress':
        return 'Skip läuft bereits…'
      case 'bridge-offline':
        return 'Kein Gerät verbunden – Skip nicht möglich.'
      case 'skip-timeout':
        return 'Skip fehlgeschlagen – Gerät reagiert nicht.'
      case 'host-disabled':
        return 'Host-Skip ist deaktiviert.'
      default:
        return 'Skip fehlgeschlagen – bitte erneut versuchen.'
    }
  }, [])

  const normalSkipAction = useCallback(async () => {
    try {
      const result = await window.partyfy.skipNext()
      if (!result.ok) showSkipNotice(skipErrorText(result.error))
    } catch {
      showSkipNotice(skipErrorText())
    }
  }, [showSkipNotice, skipErrorText])

  const hostSkipAction = useCallback(async () => {
    try {
      const result = await window.partyfy.skipHost()
      if (!result.ok) {
        if (result.error === 'pin-required') {
          setPinOpen(true)
          return
        }
        showSkipNotice(skipErrorText(result.error))
      }
    } catch {
      showSkipNotice(skipErrorText())
    }
  }, [showSkipNotice, skipErrorText])

  const onSkipClick = useCallback(
    (e: { shiftKey: boolean }) => {
      if (e.shiftKey) void hostSkipAction()
      else void normalSkipAction()
    },
    [normalSkipAction, hostSkipAction]
  )


  const refreshHub = useCallback(async () => {
    try {
      setHubStatus(await window.partyfy.getHubStatus())
    } catch {
      // Statusabfrage ist nicht kritisch; das Overlay zeigt dann den Ladezustand.
    }
  }, [])

  useEffect(() => window.partyfy.onHubChanged((s) => setHubStatus(s)), [])

  const refreshSonos = useCallback(async () => {
    if (!window.partyfy) return
    try {
      setSonosStatus(await window.partyfy.getSonosStatus())
    } catch {
      // Statusabfrage ist nicht kritisch; die Sonos-Sektion zeigt dann den Ladezustand.
    }
  }, [])

  useEffect(() => {
    if (!window.partyfy) return undefined
    return window.partyfy.onSonosChanged((s) => setSonosStatus(s))
  }, [])

  useEffect(() => {
    if (hubOpen) {
      void refreshHub()
      void refreshSonos()
    }
  }, [hubOpen, refreshHub, refreshSonos])

  const hubAction = async (fn: () => Promise<HubStatus>): Promise<void> => {
    try {
      setHubStatus(await fn())
    } catch (err) {
      console.warn('[partyfy] hub action failed', err)
    }
  }

  const sonosAction = async (fn: () => Promise<SonosStatus>): Promise<void> => {
    try {
      setSonosStatus(await fn())
    } catch (err) {
      console.warn('[partyfy] sonos action failed', err)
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
        if (showHowTo) {
          e.preventDefault()
          closeHowTo(false)
          return
        }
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
      if (!typing && matchesChord(e, settings?.hostSkipShortcut ?? 'Ctrl+Shift+N')) {
        e.preventDefault()
        void hostSkipAction()
        return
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
  }, [showSettings, showHowTo, karaokeOpen, hubOpen, track, settings?.hostSkipShortcut, hostSkipAction, closeHowTo])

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
        onOpenHowTo={() => setShowHowTo(true)}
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
        onOpenHowTo={() => setShowHowTo(true)}
      />
    )
  } else if (preview === 'offline') {
    mode = 'offline'
    screenKey = 'offline'
    queue = EMPTY_QUEUE
    content = (
      <SoloistOffline soloistUrl={settings.soloistUrl} error="Verbindung abgelehnt (ECONNREFUSED)" onOpenHowTo={() => setShowHowTo(true)} />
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
          playback={playback} lyrics={lyricsState.lyrics} mainLyricsEnabled={settings.mainLyricsEnabled ?? true} lyricOffsetMs={settings.lyricOffsetMs ?? 0} mode={settings.karaokeMode ?? 'precise'} onKaraoke={() => setKaraokeOpen(true)}
          onOpenHowTo={() => setShowHowTo(true)}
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
          onOpenHowTo={() => setShowHowTo(true)}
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
    content = <SoloistOffline soloistUrl={state.soloistUrl || settings.soloistUrl} error={state.error} onOpenHowTo={() => setShowHowTo(true)} />
  } else if (!state.auth.loggedIn) {
    mode = 'pairing'
    screenKey = 'pairing'
    queue = EMPTY_QUEUE
    content = <Pairing deviceName={state.auth.deviceName} soloistUrl={state.soloistUrl} onOpenHowTo={() => setShowHowTo(true)} />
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
          playback={playback} lyrics={lyricsState.lyrics} mainLyricsEnabled={settings.mainLyricsEnabled ?? true} lyricOffsetMs={settings.lyricOffsetMs ?? 0} mode={settings.karaokeMode ?? 'precise'} onKaraoke={() => setKaraokeOpen(true)}
          onOpenHowTo={() => setShowHowTo(true)}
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
          onOpenHowTo={() => setShowHowTo(true)}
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
        history={active?.history ?? []}
        settings={shellSettings}
        deviceName={deviceName}
        isPlaying={shellPlayback?.status === 'playing'}
        onSkipClick={onSkipClick}
        skipNotice={skipNotice}
       
       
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
        {showHowTo ? (
          <HowToModal
            key="howto"
            variant={settings?.welcomeSeen ? 'howto' : 'welcome'}
            onClose={() => closeHowTo(false)}
            onConfirm={() => closeHowTo(true)}
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {karaokeOpen && track && playback ? (
          <KaraokeOverlay
            key="karaoke"
            playback={playback}
            track={track}
            lyrics={lyricsState.lyrics}
            loading={lyricsState.loading}
            globalOffsetMs={settings.lyricOffsetMs ?? 0}
            mode={settings.karaokeMode ?? 'precise'}
            onGlobalOffsetChange={handleLyricOffsetChange}
            onClose={() => setKaraokeOpen(false)}
            onRetry={lyricsState.retry}
            settings={settings}
            palette={palette}
            onVisualsChange={handleVisualsChange}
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
            sonos={sonosStatus}
            onSonosDiscover={() => void sonosAction(() => window.partyfy.sonosDiscover())}
            onSonosToggle={(uuid, enabled) => void sonosAction(() => window.partyfy.sonosSetEnabled(uuid, enabled))}
            onSonosVolume={(uuid, volume) => void sonosAction(() => window.partyfy.sonosSetVolume(uuid, volume))}
            onSonosPlayPause={(device) =>
              void sonosAction(() =>
                device.state === 'PLAYING' ? window.partyfy.sonosPause(device.uuid) : window.partyfy.sonosPlay(device.uuid)
              )
            }
            onSonosGroup={() => void sonosAction(() => window.partyfy.sonosGroup())}
            onSonosUngroup={(uuid) => void sonosAction(() => window.partyfy.sonosUngroup(uuid))}
            onSonosStreamStart={() => void sonosAction(() => window.partyfy.sonosStreamStart())}
            onSonosStreamStop={() => void sonosAction(() => window.partyfy.sonosStreamStop())}
            onSonosAdd={(address) => void sonosAction(() => window.partyfy.sonosAdd(address))}
          />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {pinOpen ? (
          <HostPinModal
            key="host-pin"
            onClose={() => setPinOpen(false)}
            onUnlock={async (pin) => {
              const result = await window.partyfy.hostUnlock(pin)
              if (result.ok) {
                setPinOpen(false)
                void hostSkipAction()
              }
              return result.ok
            }}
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
