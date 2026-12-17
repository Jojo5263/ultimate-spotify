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
  /** Musikvideo als stummer Hintergrund im Now-Playing-Screen anzeigen. */
  videoEnabled?: boolean
  /** KI-Songtext (Gemini): generieren/transkribieren, wenn kein Text vorhanden ist. */
  geminiEnabled?: boolean
}

export type VideoKind = 'official' | 'topic' | 'lyric' | 'other'

export type VideoInfo = {
  videoId: string
  title: string
  channel: string
  kind: VideoKind
  durationMs: number
}

export type VideoQuery = {
  uri?: string
  trackName: string
  artists: string[]
  durationMs?: number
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
  | 'youtube'
  | 'gemini-generated'
  | 'gemini-transcribed'
  | 'gemini-timestamped'

export type AiLyricsSource = 'gemini-generated' | 'gemini-transcribed' | 'gemini-timestamped'

export type AiLyricsResult = {
  source: AiLyricsSource
  lines: LyricLine[]
  language?: string
}

export type AiGenerateResult = {
  state: 'found' | 'not-found' | 'error'
  lyrics?: AiLyricsResult
}

export type AiLinesEvent = {
  uri: string
  source: AiLyricsSource
  lines: LyricLine[]
  complete: boolean
}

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
  getVideo: (query: VideoQuery) => Promise<VideoInfo | null>
  getVideoKeyStatus: () => Promise<{ configured: boolean }>
  setVideoKey: (key: string) => Promise<{ configured: boolean }>
  getSoloistKeyStatus: () => Promise<{ configured: boolean }>
  setSoloistKey: (key: string) => Promise<{ configured: boolean }>
  restartSoloist: () => Promise<{ ok: boolean; error?: string }>
  getGeminiKeyStatus: () => Promise<{ configured: boolean }>
  setGeminiKey: (key: string) => Promise<{ configured: boolean }>
  generateAiLyrics: (query: LyricsQuery) => Promise<AiGenerateResult>
  startAiTranscription: (payload: {
    query: LyricsQuery
    mode: 'transcribe' | 'align'
    plainLines?: string[]
  }) => Promise<{ ok: boolean; error?: string }>
  stopAiTranscription: () => Promise<void>
  onAiLines: (cb: (event: AiLinesEvent) => void) => () => void
  getHubStatus: () => Promise<HubStatus>
  hubStart: () => Promise<HubStatus>
  hubStop: () => Promise<HubStatus>
  hubSetEnabled: (sink: string, enabled: boolean) => Promise<HubStatus>
  hubSetDelay: (sink: string, ms: number) => Promise<HubStatus>
  hubSetDefault: (on: boolean) => Promise<HubStatus>
  onHubChanged: (cb: (status: HubStatus) => void) => () => void
  quit: () => void
}
