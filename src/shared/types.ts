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
  /** Aktuelle Lyrics-Zeile direkt im Now-Playing-Hauptbildschirm anzeigen. */
  mainLyricsEnabled?: boolean
  /** Automatischer Fade zwischen Songs (Fade-out → nächster Song → Fade-in). */
  autoFadeEnabled?: boolean
  /** Fade-Dauer in Sekunden (Ausblenden am Trackende). */
  autoFadeSec?: number
  /** Vote-Skip aktiviert (reguläre Skips laufen über Abstimmung). */
  voteSkipEnabled?: boolean
  /** 'fixed' = feste Stimmenzahl, 'ratio' = Anteil aktiver Nutzer. */
  voteMode?: 'fixed' | 'ratio'
  voteFixedThreshold?: number
  voteRatio?: number
  voteMinVotes?: number
  voteAllowWithdraw?: boolean
  /** Host-Sofortskip aktiviert (eigener, autorisierter Pfad). */
  hostSkipEnabled?: boolean
  hostProtection?: 'none' | 'pin'
  hostSkipShortcut?: string
  /** Entsperr-Dauer in Minuten (0 = für die Session). */
  hostUnlockTtlMin?: number
  /** 'soft' = sanftes Aus-/Einblenden; 'dj' = langes Outro + harter Cut-in. */
  autoFadeMode?: AutoFadeMode
}

export type AutoFadeMode = 'soft' | 'dj'

export type VoteSnapshot = {
  playbackInstanceId: string | null
  trackId: string | null
  voters: number
  needed: number
  status: 'voting' | 'skipping' | 'skipped'
  skipReason?: 'vote' | 'host'
  triggeredAt?: number
  youVoted: boolean
  lastError?: string
}

export type VoteActionResult = {
  ok: boolean
  error?: string
  snapshot: VoteSnapshot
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

export type LyricsSource = 'demo' | 'lrclib' | 'lyrics.ovh' | 'amll'

export type LyricsStatus = 'found' | 'instrumental' | 'not-found' | 'error'

export type LyricsResult = {
  status: LyricsStatus
  synced: boolean
  source: LyricsSource | null
  lines: LyricLine[]
  hasWordSync?: boolean
  error?: string
}

export type LyricsQuery = {
  uri?: string
  trackName: string
  artists: string[]
  albumName?: string
  durationMs?: number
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
}

export type PartyfyApi = {
  getState: () => Promise<BridgeState>
  getFlags: () => Promise<RuntimeFlags>
  onState: (cb: (state: BridgeState) => void) => () => void
  getSettings: () => Promise<Settings>
  setSettings: (patch: Partial<Settings>) => Promise<Settings>
  onSettings: (cb: (settings: Settings) => void) => () => void
  getDisplays: () => Promise<DisplayInfo[]>
  setWindowMode: (mode: WindowMode) => Promise<void>
  toggleFullscreen: () => Promise<boolean>
  getLyrics: (query: LyricsQuery) => Promise<LyricsResult>
  getSoloistKeyStatus: () => Promise<{ configured: boolean }>
  setSoloistKey: (key: string) => Promise<{ configured: boolean }>
  restartSoloist: () => Promise<{ ok: boolean; error?: string }>
  getHubStatus: () => Promise<HubStatus>
  hubStart: () => Promise<HubStatus>
  hubStop: () => Promise<HubStatus>
  hubSetEnabled: (sink: string, enabled: boolean) => Promise<HubStatus>
  hubSetDelay: (sink: string, ms: number) => Promise<HubStatus>
  hubSetDefault: (on: boolean) => Promise<HubStatus>
  onHubChanged: (cb: (status: HubStatus) => void) => () => void
  onVisualizerLevels: (cb: (levels: number[]) => void) => () => void
  getVoteSnapshot: (uuid?: string) => Promise<VoteSnapshot>
  castVote: (payload: { uuid: string; playbackInstanceId: string }) => Promise<VoteActionResult>
  withdrawVote: (payload: { uuid: string; playbackInstanceId: string }) => Promise<VoteActionResult>
  hostSkip: (payload: { playbackInstanceId: string }) => Promise<VoteActionResult>
  hostUnlock: (pin: string) => Promise<{ ok: boolean }>
  hostSetPin: (pin: string) => Promise<{ ok: boolean }>
  getHostStatus: () => Promise<{ hasPin: boolean; unlocked: boolean }>
  onVoteChanged: (cb: (snapshot: VoteSnapshot) => void) => () => void
  quit: () => void
}
