export type TrackInfo = {
  uri: string
  name: string
  artists: string[]
  album?: string
  cover?: string
  durationMs?: number
  explicit?: boolean
}

export type PlaybackStatus = 'idle' | 'playing' | 'paused' | 'buffering'

export type QueueEntry = {
  uid: string
  source: 'context' | 'queue' | 'autoplay' | string
  track: TrackInfo
}

export type PlaybackSnapshot = {
  status: PlaybackStatus
  track: TrackInfo | null
  contextName?: string
  contextUri?: string
  positionMs: number
  timestampMs: number
  speed: number
  volume?: number
  isActive?: boolean
  shuffle?: boolean
  repeat?: string
}

export type HistoryOrigin = 'jam' | 'playlist' | 'unknown'

export type TrackHistoryEntry = {
  uri: string
  name: string
  artists: string[]
  cover?: string
  durationMs?: number
  /** Epoch-ms: Wiedergabestart / -ende */
  startedAt: number
  endedAt: number
  playedMs: number
  /** Vorzeitig übersprungen (nicht natürlich zu Ende gespielt). */
  skipped: boolean
  /** Durch Rollback (externer Skip) wiederhergestellt. */
  reverted?: boolean
  origin: HistoryOrigin
  /** Epoch-ms, wann der Song (beobachtet) in die Queue kam – falls bekannt. */
  queuedAt?: number
}

export type BridgeState = {
  connected: boolean
  error?: string
  soloistUrl: string
  auth: {
    loggedIn: boolean
    isActive: boolean
    deviceName: string
  }
  playback: PlaybackSnapshot | null
  queue: {
    previous: QueueEntry[]
    upcoming: QueueEntry[]
  }
  /** Eigene Wiedergabe-Historie (neueste zuerst), inkl. Skip-Erkennung. */
  history: TrackHistoryEntry[]
}

export type KaraokeMode = 'precise' | 'line'

/** Modus der musiksynchronen Karaoke-Visuals (Fraktale/Figuren/Mix/Auto-Regie). */
export type VisualMode =
  | 'off'
  | 'fractal'
  | 'figures'
  | 'mix'
  | 'illuminati'
  | 'mlg'
  | 'moire-interference'
  | 'droste-cover-zoom'
  | 'gravitational-lens'
  | 'liquid-chrome-metaballs'
  | 'rorschach-ink'
  | 'gray-scott-rd'
  | 'xy-oscilloscope'
  | 'rutt-etra-relief'
  | 'halftone-popart'
  | 'slit-scan'
  | 'cover-tile-wave'
  | 'fft-terrain-flyover'
  | 'typo-echo'
  | 'auto'

/** Aufstellung der Figuren im Karaoke-Bild. */
export type VisualFormation =
  | 'stage'
  | 'orbit'
  | 'weightless'
  | 'mirror'
  | 'screensaver'
  | 'perimeter'
  | 'flyby'

/** Render-Qualitätsstufe der Visuals (Auto = FPS-adaptiv). */
export type VisualQuality = 'auto' | 'low' | 'medium' | 'high'

/** Farbquelle der Visuals: Albumcover oder kuratierte Preset-Palette. */
export type VisualColorSource = 'cover' | 'preset'

/**
 * Stil-Profil der Karaoke-Visuals:
 * 'balanced' = bisheriges, augenschonendes Verhalten (Sanfte-Dynamik-Deckel aktiv),
 * 'concert'  = Techno-Konzert: wirklich flashy, harte Beat-Pulse ohne Deckel
 *              (Reduced Motion überschreibt das Profil weiterhin).
 */
export type VisualStyleProfile = 'balanced' | 'concert'

/** Sustain-Regionen eines Audio-Frames (für haltende Töne). */
export type SustainRegionData = {
  /** Normalisierte Energie 0..1 (RMS-Magnitude der Region). */
  energy: number
  /** Spectral Flatness 0..1 (1 = rauschig/breitbandig, ~0 = tonal). */
  flatness: number
  /** Spectral Crest Factor (Peak/Mittel, tonal hoch, Rauschen niedrig). */
  crest: number
  /** Dominante Peak-Frequenz in Hz (parabolisch interpoliert), nur Bass/Lead. */
  peakFreq?: number
}

export type SustainFrameData = {
  bass: SustainRegionData
  lead: SustainRegionData
  pad: SustainRegionData
}

/** Ein Audio-Feature-Frame aus dem Main-Prozess (24 Pegelbänder + RMS + Kick-Hüllkurve). */
export type VisualizerFrame = {
  bands: number[]
  rms: number
  /** Spitzenpegel des Analysefensters (Clipping-Diagnose). */
  peak?: number
  clipped?: boolean
  /** Tatsächliche Analyse-Sample-Rate des Main-Prozesses (Hz). */
  sampleRate?: number
  /** Dedizierte Sub-Bass-Kick-Hüllkurve 0..1 (für präzise Onsets). */
  kick?: number
  /** Dedizierte Percussion-Hüllkurven 0..1 (Snare/Clap, Hi-Hat). */
  snare?: number
  hat?: number
  /** Sustain-/Tonalitäts-Features (haltende Töne, Vibrato, Pitch). */
  sustain?: SustainFrameData
  /** Laufende Frame-Nummer aus dem Main-Prozess. */
  seq?: number
  /** Wall-Clock (Date.now) des Fensterzentrums im PCM-Strom. */
  captureTsMs?: number
  /** Wall-Clock (Date.now) beim Senden. */
  sentAtMs?: number
  /** Capture-Quelle: PipeWire/Pulse-Monitor (Linux) oder WASAPI-Loopback (Windows). */
  source?: 'pipewire' | 'wasapi-loopback'
}

export type Settings = {
  soloistUrl: string
  jamUrl: string
  tickerText: string
  demo: boolean
  displayId: number | null
  blur: number
  /** Globaler Lyrics-/Audio-Offset in ms (Ausgleich für TV-/Soundbar-Verzögerung). */
  lyricOffsetMs?: number
  /** 'precise' = Füllung folgt exakt der Position; 'line' = nur aktuelle Zeile markieren. */
  karaokeMode?: KaraokeMode
  /** Audio-Visualizer als Hintergrund im Now-Playing- und Idle-Bildschirm. */
  visualizerEnabled?: boolean
  /** Karaoke-Visuals (Fraktale/Figuren) mastermäßig aktiviert. */
  karaokeVisualsEnabled?: boolean
  /** Welcher Visual-Modus im Karaoke-Bild läuft ('auto' = automatische Regie). */
  visualMode?: VisualMode
  /** Für den Auto-Modus aktivierte Szenen-Schlüssel (undefined/leer = alle). Mindestens eine bleibt aktiv. */
  visualAutoScenes?: string[]
  /** Typo-Echo-Overlay über dunklen Szenen einblenden. */
  visualTypoEchoEnabled?: boolean
  /** Deckkraft des Typo-Echo-Overlays 0..1. */
  visualTypoEchoOpacity?: number
  /** Halftone-Post-Pass über internen Visuals/Cover einblenden. */
  visualHalftonePostEnabled?: boolean
  /** Stärke des Halftone-Post-Passes 0..1. */
  visualHalftoneStrength?: number
  /** Droste-Zoom-Richtung: 'in' = hineinzoomen, 'out' = herauszoomen. */
  visualDrosteDirection?: 'in' | 'out'
  /** Aufstellung der Figuren (Bühne, Orbit, Schwerelos, Spiegel-Duo). */
  visualFormation?: VisualFormation
  /** Reaktionsstärke der Visuals (0..1.5, 1 = normal). */
  visualIntensity?: number
  /** Render-Qualitätsstufe ('auto' senkt die Auflösung bei niedrigen FPS). */
  visualQuality?: VisualQuality
  /** Sync-Verzögerung der Visuals in ms (-500..500, Ausgleich für Bluetooth/TV-Latenz). */
  visualOffsetMs?: number
  /** Hintergrund-Abdunklung hinter dem Text in Prozent (0..80, Lyrics-Kontrast). */
  visualDim?: number
  /** Sanfte Dynamik / Flash-Schutz: begrenzt Helligkeitssprünge und Beat-Impulse. */
  visualGentle?: boolean
  /** Stil-Profil: 'balanced' (Standard, sanft) oder 'concert' (Techno, wirklich flashy). */
  visualStyle?: VisualStyleProfile
  /** Taktteilung der Reaktionen: 1 = jeder Beat, 2 = jeder 2. Beat, 4 = nur Downbeat (Takt). @deprecated durch visualReactionsPerBeat ersetzt (wird nur noch zur Migration gelesen). */
  visualBeatDivision?: number
  /** Reaktionen pro Beat 0.25–4 (0.25 = nur Takt, 1 = jeder Beat, 2 = 1/8, 4 = 1/16). */
  visualReactionsPerBeat?: number
  /** Globale Animations-Geschwindigkeit (0.5–2, 1 = normal). */
  visualSpeed?: number
  /** Onset-Empfindlichkeit der Beat-Erkennung (0.5–2, 1 = normal). */
  visualSensitivity?: number
  /** Beat-Wucht: wie hart Kick-Pulse in Zoom/Sprünge durchschlagen (0–2). */
  visualPunch?: number
  /** Verstärkung Bass/Sub (0–2). */
  visualBassGain?: number
  /** Verstärkung Mitten (0–2). */
  visualMidGain?: number
  /** Verstärkung Höhen (0–2). */
  visualHighGain?: number
  /** Festes Tempo für Beat-Phase/Ambient (BPM 80–160); 0/undefined = automatisch erkennen. */
  visualFixedBpm?: number
  /** Laser-/Beam-Stärke (0–2). */
  visualBeamScale?: number
  /** Globale Sprungstärke der Figuren (0–2). */
  visualJumpScale?: number
  /** Reaktion auf gehaltene Töne (0–1, 0 = aus). */
  visualHoldScale?: number
  /** Farben aus dem Albumcover oder aus einer Preset-Palette. */
  visualColorSource?: VisualColorSource
  /** ID der Preset-Palette (nur bei visualColorSource='preset'). */
  visualPresetPalette?: string
  /** Maximal gleichzeitige Figuren (1..12). */
  visualMaxFigures?: number
  /** Ruhige Bewegung (wie prefers-reduced-motion); undefined = Systemeinstellung. */
  visualReducedMotion?: boolean
  /** Live-Sync-Diagnose-Overlay im Karaoke-Bild (F1 → Karaoke-Visuals). */
  visualSyncDebug?: boolean
  /** Aktives Figuren-Set ('' = alle Sets). */
  visualFigureSet?: string
  /** Aktuelle Lyrics-Zeile direkt im Now-Playing-Hauptbildschirm anzeigen. */
  mainLyricsEnabled?: boolean
  /** Automatischer Fade zwischen Songs (Fade-out → nächster Song → Fade-in). */
  autoFadeEnabled?: boolean
  /** Fade-Dauer in Sekunden (Ausblenden am Trackende). */
  autoFadeSec?: number
  /** Host-Sofortskip aktiviert (eigener, autorisierter Pfad). */
  hostSkipEnabled?: boolean
  hostProtection?: 'none' | 'pin'
  hostSkipShortcut?: string
  /** Entsperr-Dauer in Minuten (0 = für die Session). */
  hostUnlockTtlMin?: number
  /** 'soft' = sanftes Aus-/Einblenden; 'dj' = langes Outro + harter Cut-in. */
  autoFadeMode?: AutoFadeMode
  /** Externe Skips (z. B. aus Spotify Jam) automatisch zurückrollen. */
  jamSkipGuardEnabled?: boolean
  /** Welcome-/Anleitungsbildschirm wurde mit „Los geht's“ bestätigt. Solange nicht gesetzt, zeigt die App die Anleitung bei jedem Start (überspringen per Esc zählt nicht). */
  welcomeSeen?: boolean
}

export type AutoFadeMode = 'soft' | 'dj'

/** Ergebnis eines Skip-Befehls (Sofort-Skip ohne Voting). */
export type SkipResult = {
  ok: boolean
  error?: string
}


export type DisplayInfo = {
  id: number
  label: string
  width: number
  height: number
  x: number
  y: number
  primary: boolean
  scaleFactor: number
}

export type WindowMode = {
  fullscreen?: boolean
  displayId?: number | null
}

export type RuntimeFlags = {
  preview: string | null
}

export type LyricWord = {
  timeMs: number
  text: string
}

export type LyricLine = {
  /** Startzeit in ms; null bei ungetakteten (Plain-)Texten. */
  timeMs: number | null
  text: string
  /** Optional wortgenaue Zeitmarker (Enhanced LRC). */
  words?: LyricWord[]
}

export type LyricsSource =
  | 'demo'
  | 'lrclib'
  | 'lyrics.ovh'
  | 'amll'
  | 'netease'
  | 'kugou'
  | 'qq'
  | 'musixmatch'
  | 'genius'
  | 'cache'
  | 'manual'

export type LyricsStatus = 'found' | 'instrumental' | 'not-found' | 'error'

export type LyricsSyncType = 'word' | 'line' | 'plain' | 'instrumental'

export type LyricsProviderAttempt = {
  providerId: string
  status: 'ok' | 'error' | 'timeout' | 'skipped' | 'circuit-open' | 'cache'
  count?: number
  durationMs?: number
  error?: string
}

export type LyricsDiagnostics = {
  providerId?: string
  syncType?: LyricsSyncType
  score?: number
  titleScore?: number
  artistScore?: number
  durationDiffMs?: number | null
  /** Offset aus dem LRC-Header `[offset:...]` der Quelle (bereits in die Zeiten eingerechnet). */
  lrcOffsetMs?: number
  fromCache?: boolean
  pinned?: boolean
  attempts: LyricsProviderAttempt[]
  rejected?: Array<{ providerId: string; reason: string }>
}

export type LyricsResult = {
  status: LyricsStatus
  synced: boolean
  source: LyricsSource | null
  lines: LyricLine[]
  hasWordSync?: boolean
  error?: string
  /** Erweiterte Diagnose-/Qualitätsmetadaten (additiv, abwärtskompatibel). */
  providerId?: string
  syncType?: LyricsSyncType
  score?: number
  durationDiffMs?: number | null
  /** Pro-Track gespeicherter manueller Offset in ms (0, wenn keiner gesetzt ist). */
  offsetMs?: number
  isInstrumental?: boolean
  diagnostics?: LyricsDiagnostics
}

export type LyricsQuery = {
  uri?: string
  trackName: string
  artists: string[]
  albumName?: string
  durationMs?: number
  /** Cache umgehen und frisch bei allen Quellen suchen (manuelle Neusuche). */
  forceRefresh?: boolean
}

/** Ein bewerteter Lyrics-Kandidat für die manuelle Auswahl (`getLyricsCandidates`). */
export type LyricsCandidate = {
  candidateId: string
  providerId: string
  source: LyricsSource
  syncType: LyricsSyncType
  title: string
  artists: string[]
  album?: string
  durationMs?: number | null
  score: number
  titleScore: number
  artistScore: number
  durationDiffMs: number | null
  preview: string
  lines: LyricLine[]
  hasWordSync?: boolean
  offsetMs?: number
  externalId?: string
  isInstrumental?: boolean
  accepted?: boolean
  rejectionReason?: string
}

export type LyricsCandidatesResult = {
  candidates: LyricsCandidate[]
  diagnostics: LyricsDiagnostics
}

export type HubOutputInfo = {
  name: string
  enabled: boolean
  latencyMs: number
  compensationMs: number | null
  running: boolean
}

export type HubStatus = {
  running: boolean
  masterSink: string
  masterPresent: boolean
  defaultSink: string | null
  outputs: HubOutputInfo[]
  /** false auf Windows/macOS: PipeWire-Hub dort nicht verfügbar (nur Linux). */
  supported?: boolean
  /** Grund, wenn `supported === false` – wird in der UI angezeigt. */
  unsupportedReason?: string
}

/** Ein bekannter Sonos-Speaker (LAN-UPnP, plattformunabhängig steuerbar). */
export type SonosDeviceInfo = {
  uuid: string
  name: string
  address: string
  enabled: boolean
  volume: number | null
  /** Transport-Zustand (PLAYING/PAUSED_PLAYBACK/STOPPED/…), null wenn unerreichbar. */
  state: string | null
  groupId: string | null
  isCoordinator: boolean
  coordinatorUuid: string | null
}

export type SonosGroupInfo = {
  id: string
  name: string
  coordinatorUuid: string
  members: string[]
}

export type SonosStatus = {
  supported: boolean
  /** true nur unter Linux (Stream braucht die PipeWire-Master-Quelle). */
  streamingSupported: boolean
  streamRunning: boolean
  devices: SonosDeviceInfo[]
  groups: SonosGroupInfo[]
  lastError?: string | null
}

export type PartyfyApi = {
  /** `process.platform` des Main-Prozesses ('linux' | 'darwin' | 'win32' | …). */
  platform: string
  getState: () => Promise<BridgeState>
  getFlags: () => Promise<RuntimeFlags>
  onState: (cb: (state: BridgeState) => void) => () => void
  getSettings: () => Promise<Settings>
  setSettings: (patch: Partial<Settings>) => Promise<Settings>
  onSettings: (cb: (settings: Settings) => void) => () => void
  getDisplays: () => Promise<DisplayInfo[]>
  setWindowMode: (mode: WindowMode) => Promise<void>
  toggleFullscreen: () => Promise<boolean>
  getLyrics: (query: LyricsQuery, options?: { forceRefresh?: boolean }) => Promise<LyricsResult>
  getLyricsCandidates: (query: LyricsQuery) => Promise<LyricsCandidatesResult>
  pinLyricsCandidate: (
    trackId: string,
    candidate: LyricsCandidate | string
  ) => Promise<LyricsResult>
  clearPinnedLyrics: (trackId: string) => Promise<boolean>
  getLyricsOffsetMs: (trackId: string) => Promise<number>
  setLyricsOffsetMs: (trackId: string, offsetMs: number) => Promise<number>
  getSoloistKeyStatus: () => Promise<{ configured: boolean; path: string }>
  setSoloistKey: (key: string) => Promise<{ configured: boolean; path: string }>
  restartSoloist: () => Promise<{ ok: boolean; error?: string }>
  getHubStatus: () => Promise<HubStatus>
  hubStart: () => Promise<HubStatus>
  hubStop: () => Promise<HubStatus>
  hubSetEnabled: (sink: string, enabled: boolean) => Promise<HubStatus>
  hubSetDelay: (sink: string, ms: number) => Promise<HubStatus>
  hubSetDefault: (on: boolean) => Promise<HubStatus>
  onHubChanged: (cb: (status: HubStatus) => void) => () => void
  getSonosStatus: () => Promise<SonosStatus>
  sonosDiscover: () => Promise<SonosStatus>
  sonosAdd: (address: string) => Promise<SonosStatus>
  sonosSetEnabled: (uuid: string, enabled: boolean) => Promise<SonosStatus>
  sonosSetVolume: (uuid: string, volume: number) => Promise<SonosStatus>
  sonosPlay: (uuid?: string) => Promise<SonosStatus>
  sonosPause: (uuid?: string) => Promise<SonosStatus>
  sonosStop: (uuid?: string) => Promise<SonosStatus>
  sonosGroup: () => Promise<SonosStatus>
  sonosUngroup: (uuid: string) => Promise<SonosStatus>
  sonosStreamStart: () => Promise<SonosStatus>
  sonosStreamStop: () => Promise<SonosStatus>
  onSonosChanged: (cb: (status: SonosStatus) => void) => () => void
  onVisualizerLevels: (cb: (levels: number[]) => void) => () => void
  /** Windows: PCM-Chunks (Float32 mono @22050 Hz) aus dem WASAPI-Loopback an den Main-Prozess senden. */
  sendVisualizerPcm: (data: Uint8Array) => void
  onVisualizerFrame: (cb: (frame: VisualizerFrame) => void) => () => void
  /** Sofort-Skip ohne Voting (Button-Klick). */
  skipNext: () => Promise<SkipResult>
  /** Host-Sofortskip (Shift+Klick/Shortcut, ggf. PIN-geschützt). */
  skipHost: () => Promise<SkipResult>
  hostUnlock: (pin: string) => Promise<{ ok: boolean }>
  hostSetPin: (pin: string) => Promise<{ ok: boolean }>
  getHostStatus: () => Promise<{ hasPin: boolean; unlocked: boolean }>
  quit: () => void
}
