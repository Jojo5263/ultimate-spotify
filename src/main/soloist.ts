import { EventEmitter } from 'events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type {
  BridgeState,
  HistoryOrigin,
  PlaybackSnapshot,
  PlaybackStatus,
  QueueEntry,
  TrackHistoryEntry,
  TrackInfo
} from '../shared/types'

type AnyRecord = Record<string, any>

function normalizeTrack(entity: AnyRecord | null | undefined): TrackInfo | null {
  if (!entity || typeof entity !== 'object') return null
  const deco: AnyRecord = entity.decorations ?? {}
  const name: string =
    deco.identity?.name || entity.name || 'Unbekannter Titel'

  const creators: AnyRecord[] = Array.isArray(deco.creators) ? deco.creators : []
  const artists = creators
    .map((c) => c?.entity?.decorations?.identity?.name ?? c?.decorations?.identity?.name ?? c?.name ?? c?.entity?.name)
    .filter((n: unknown): n is string => typeof n === 'string' && n.length > 0)

  const covers: AnyRecord[] = Array.isArray(deco.visual_identity?.cover)
    ? deco.visual_identity.cover
    : []
  let cover: string | undefined
  for (const size of ['xlarge', 'large', 'default', 'small']) {
    const hit = covers.find((c) => c?.size === size && typeof c?.url === 'string')
    if (hit) {
      cover = hit.url
      break
    }
  }
  if (!cover) cover = covers.find((c) => typeof c?.url === 'string')?.url

  const album: string | undefined = deco.parent?.entity?.decorations?.identity?.name
  const durationMs: number | undefined =
    typeof deco.playback?.duration_ms === 'number'
      ? deco.playback.duration_ms
      : typeof entity.duration_ms === 'number'
        ? entity.duration_ms
        : undefined

  let explicit = false
  const ratings = deco.playback?.content_ratings
  if (Array.isArray(ratings)) {
    explicit = ratings.some((r: AnyRecord | string) => {
      if (typeof r === 'string') return r.toLowerCase().includes('explicit')
      return JSON.stringify(r ?? '').toLowerCase().includes('explicit')
    })
  }

  return {
    uri: typeof entity.uri === 'string' ? entity.uri : '',
    name,
    artists,
    album,
    cover,
    durationMs,
    explicit
  }
}

function normalizeQueueEntry(entry: AnyRecord): QueueEntry | null {
  const track = normalizeTrack(entry?.item)
  if (!track) return null
  return {
    uid: String(entry.uid ?? track.uri),
    source: String(entry.source ?? 'context'),
    track
  }
}

function normalizeQueue(raw: AnyRecord | undefined): { previous: QueueEntry[]; upcoming: QueueEntry[] } {
  const prev = Array.isArray(raw?.previous) ? raw!.previous : []
  const next = Array.isArray(raw?.upcoming) ? raw!.upcoming : []
  return {
    previous: prev.map(normalizeQueueEntry).filter(Boolean) as QueueEntry[],
    upcoming: next.map(normalizeQueueEntry).filter(Boolean) as QueueEntry[]
  }
}

function normalizeStatus(status: unknown): PlaybackStatus {
  if (status === 'playing' || status === 'paused' || status === 'buffering' || status === 'idle') {
    return status
  }
  return 'idle'
}

function normalizePlayback(raw: AnyRecord): PlaybackSnapshot {
  const pos = raw.position ?? {}
  const status = normalizeStatus(raw.status)
  const reportedSpeed =
    typeof pos.speed === 'number' && Number.isFinite(pos.speed)
      ? Math.max(0, pos.speed)
      : status === 'playing'
        ? 1
        : 0
  const speed = status === 'playing' ? (reportedSpeed > 0 ? reportedSpeed : 1) : 0
  return {
    status,
    track: normalizeTrack(raw.item),
    contextName: raw.context?.decorations?.identity?.name,
    contextUri: typeof raw.context?.uri === 'string' ? raw.context.uri : undefined,
    positionMs: typeof pos.position_ms === 'number' ? pos.position_ms : 0,
    timestampMs: typeof pos.timestamp_ms === 'number' ? pos.timestamp_ms : Date.now(),
    speed,
    volume: typeof raw.volume === 'number' ? raw.volume : undefined,
    isActive: typeof raw.is_active === 'boolean' ? raw.is_active : undefined,
    shuffle: raw.options?.shuffle,
    repeat: raw.options?.repeat
  }
}

/** Übersprungen = deutlich vor dem Ende verlassen (<90 % gespielt, >8 s Rest). */
export function isSkippedPlay(playedMs: number, durationMs: number): boolean {
  if (!durationMs || durationMs <= 0) return false
  return playedMs < durationMs * 0.9 && durationMs - playedMs > 8000
}

export class SoloistBridge extends EventEmitter {
  private ws: WebSocket | null = null
  private url: string
  private reconnectTimer: NodeJS.Timeout | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private reconnectDelay = 1000
  private lastEmitAt = 0
  private closed = false

  private readonly historyPath?: string
  private history: TrackHistoryEntry[] = []
  private readonly queuedAtByUid = new Map<string, number>()
  private currentPlay: {
    uri: string
    startedAt: number
    origin: HistoryOrigin
    queuedAt?: number
  } | null = null

  public state: BridgeState

  constructor(url: string, opts?: { historyPath?: string }) {
    super()
    this.url = url
    this.historyPath = opts?.historyPath
    this.history = this.loadHistory()
    this.state = this.emptyState(url)
  }

  private loadHistory(): TrackHistoryEntry[] {
    if (!this.historyPath) return []
    try {
      if (!existsSync(this.historyPath)) return []
      const parsed = JSON.parse(readFileSync(this.historyPath, 'utf8')) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter(
        (e): e is TrackHistoryEntry =>
          !!e && typeof e === 'object' && typeof (e as TrackHistoryEntry).uri === 'string'
      ).slice(0, 50)
    } catch {
      return []
    }
  }

  private saveHistory(): void {
    if (!this.historyPath) return
    try {
      mkdirSync(dirname(this.historyPath), { recursive: true })
      writeFileSync(this.historyPath, JSON.stringify(this.history.slice(0, 50)), 'utf8')
    } catch {
      // Persistenz ist optional – In-Memory-History bleibt bestehen.
    }
  }

  private registerQueueTimestamps(queue: BridgeState['queue']): void {
    const now = Date.now()
    for (const entry of [...queue.upcoming, ...queue.previous]) {
      if (!this.queuedAtByUid.has(entry.uid)) this.queuedAtByUid.set(entry.uid, now)
    }
  }

  private originForUri(uri: string): { origin: HistoryOrigin; queuedAt?: number } {
    const entries = [...this.state.queue.upcoming, ...this.state.queue.previous]
    const entry = entries.find((e) => e.track.uri === uri)
    if (!entry) return { origin: 'unknown' }
    return {
      origin: entry.source === 'queue' ? 'jam' : entry.source === 'context' ? 'playlist' : 'unknown',
      queuedAt: this.queuedAtByUid.get(entry.uid)
    }
  }

  private beginPlay(track: TrackInfo, positionMs: number, speed: number): void {
    const { origin, queuedAt } = this.originForUri(track.uri)
    const startedAt = speed > 0 ? Date.now() - positionMs / speed : Date.now()
    this.currentPlay = { uri: track.uri, startedAt, origin, queuedAt }
  }

  private finalizeCurrentPlay(endedAt: number): void {
    const cur = this.currentPlay
    const pb = this.state.playback
    this.currentPlay = null
    if (!cur || !pb?.track || pb.track.uri !== cur.uri) return
    const durationMs = pb.track.durationMs ?? 0
    const rawPlayed = this.estimatedPosition(endedAt)
    const playedMs = durationMs > 0 ? Math.min(rawPlayed, durationMs) : Math.max(0, rawPlayed)
    if (playedMs < 3000) return
    const entry: TrackHistoryEntry = {
      uri: pb.track.uri,
      name: pb.track.name,
      artists: pb.track.artists,
      cover: pb.track.cover,
      durationMs: durationMs > 0 ? durationMs : undefined,
      startedAt: cur.startedAt,
      endedAt,
      playedMs: Math.round(playedMs),
      skipped: isSkippedPlay(playedMs, durationMs),
      origin: cur.origin,
      queuedAt: cur.queuedAt
    }
    this.history = [entry, ...this.history].slice(0, 50)
    this.saveHistory()
  }

  private emptyState(url: string, error?: string): BridgeState {
    return {
      connected: false,
      error,
      soloistUrl: url,
      auth: { loggedIn: false, isActive: false, deviceName: '' },
      playback: null,
      queue: { previous: [], upcoming: [] },
      history: this.history
    }
  }

  start(): void {
    this.closed = false
    this.connect()
  }

  stop(): void {
    this.closed = true
    this.clearTimers()
    if (this.ws) {
      this.ws.onclose = null
      this.ws.onerror = null
      this.ws.onmessage = null
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }

  setUrl(url: string): void {
    if (url === this.url) return
    this.url = url
    this.stop()
    this.state = this.emptyState(url)
    this.emitState()
    this.start()
  }

  /** Nächsten Song anfordern (Auto-Fade). Gibt false zurück, wenn die WebSocket-Verbindung gerade nicht offen war (Befehl wäre sonst still verloren gegangen). */
  next(): boolean {
    return this.send('next')
  }

  /** Vorigen Song anfordern (Rollback externer Skips). */
  prev(): boolean {
    return this.send('prev')
  }

  /** An eine bestimmte Position springen (position_ms). */
  seek(positionMs: number): boolean {
    return this.send('seek', { position_ms: Math.max(0, Math.round(positionMs)) })
  }

  /** Konkreten Track spielen (Rollback-Fallback, falls prev abweicht). */
  playUri(uri: string): boolean {
    return this.send('play', { uri })
  }

  /** Zuletzt abgeschlossenen History-Eintrag nach erfolgreichem Rollback korrigieren. */
  markLastHistoryReverted(uri: string): void {
    const first = this.history[0]
    if (!first || first.uri !== uri || !first.skipped) return
    this.history = [{ ...first, skipped: false, reverted: true }, ...this.history.slice(1)]
    this.saveHistory()
    this.patch({ history: this.history })
  }

  /** Fallback, falls „next“ vom Gerät ignoriert wurde. */
  skipNext(): boolean {
    return this.send('skip_next')
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.reconnectTimer = null
    this.heartbeatTimer = null
  }

  private emitState(): void {
    this.emit('state', this.state as BridgeState)
  }

  private patch(partial: Partial<BridgeState>): void {
    const prev = this.state
    this.state = { ...this.state, ...partial }
    if (this.shouldEmit(prev, this.state)) {
      this.lastEmitAt = Date.now()
      this.emitState()
    }
  }

  /**
   * Steady-State-Polls (gleicher Track/Status, Position nur interpoliert)
   * lösen kein Full-Render im Renderer aus. Echte Änderungen (Track, Status,
   * Seek ≥250 ms, Queue, Auth, Volume …) werden sofort emittiert; dazu ein
   * Heartbeat alle 10 s, damit der Anker frisch bleibt.
   */
  private shouldEmit(prev: BridgeState, next: BridgeState): boolean {
    if (prev.connected !== next.connected || prev.error !== next.error) return true
    if (prev.soloistUrl !== next.soloistUrl) return true
    const aa = prev.auth
    const ab = next.auth
    if (aa.loggedIn !== ab.loggedIn || aa.isActive !== ab.isActive || aa.deviceName !== ab.deviceName) return true
    if (prev.queue !== next.queue && JSON.stringify(prev.queue) !== JSON.stringify(next.queue)) return true
    if (prev.history !== next.history) return true

    const pla = prev.playback
    const plb = next.playback
    if (pla === plb) return Date.now() - this.lastEmitAt > 10000
    if (!pla || !plb) return true
    if (pla.status !== plb.status || pla.track?.uri !== plb.track?.uri) return true
    if (
      pla.volume !== plb.volume ||
      pla.shuffle !== plb.shuffle ||
      pla.repeat !== plb.repeat ||
      pla.contextName !== plb.contextName ||
      pla.contextUri !== plb.contextUri ||
      pla.isActive !== plb.isActive
    ) {
      return true
    }
    const prevSpeed = pla.status === 'playing' ? pla.speed : 0
    const extrapolated = pla.positionMs + Math.max(0, plb.timestampMs - pla.timestampMs) * prevSpeed
    if (Math.abs(plb.positionMs - extrapolated) >= 250) return true
    return Date.now() - this.lastEmitAt > 10000
  }

  private send(command: string, fields: AnyRecord = {}): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    try {
      this.ws.send(JSON.stringify({ type: 'command', command, ...fields }))
      return true
    } catch {
      // ignore send errors; close handler will reconnect
      return false
    }
  }

  private connect(): void {
    if (this.closed) return
    this.clearTimers()
    let socket: WebSocket
    try {
      socket = new WebSocket(this.url)
    } catch (err) {
      this.patch({ connected: false, error: err instanceof Error ? err.message : String(err) })
      this.scheduleReconnect()
      return
    }
    this.ws = socket

    socket.onopen = () => {
      if (this.ws !== socket) return
      this.reconnectDelay = 1000
      this.state = {
        ...this.emptyState(this.url),
        connected: true
      }
      this.emitState()
      this.send('get_auth_state')
      this.send('get_state')
      this.send('get_queue', { limit: 0 })
      // Position wird lokal interpoliert; regelmäßiges Nachfragen korrigiert
      // Drift und verpasste Events, ohne die Anzeige ruckeln zu lassen.
      let poll = 0
      this.heartbeatTimer = setInterval(() => {
        poll += 1
        this.send('get_state')
        if (poll % 4 === 0) this.send('get_queue', { limit: 0 })
      }, 5000)
    }

    socket.onmessage = (event) => {
      if (this.ws !== socket) return
      let msg: AnyRecord
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (msg && typeof msg === 'object') this.handleMessage(msg)
    }

    socket.onerror = () => {
      // onclose always follows; nothing to do here
    }

    socket.onclose = () => {
      if (this.ws !== socket) return
      this.ws = null
      this.clearTimers()
      const previous = this.state
      this.state = {
        ...this.emptyState(this.url, 'Verbindung zu Soloist verloren'),
        // keep last known device name so the pairing/offline text can show it
        auth: { ...previous.auth, loggedIn: false, isActive: false }
      }
      this.emitState()
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return
    const delay = this.reconnectDelay
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 8000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  /**
   * Versöhnt einen neuen Positions-Anker mit dem bisherigen (Soft-Sync):
   * kleine Abweichungen (<150 ms) werden halb angenähert statt hart zu springen,
   * große Sprünge (Seek, Trackwechsel) setzen sofort hart auf den neuen Wert.
   */
  private reconcileAnchor(
    newPositionMs: number,
    newTimestampMs: number,
    newSpeed: number,
    hard = false
  ): { positionMs: number; timestampMs: number; speed: number } {
    const prev = this.state.playback
    const ts = Number.isFinite(newTimestampMs) ? newTimestampMs : Date.now()
    if (!prev || hard) return { positionMs: newPositionMs, timestampMs: ts, speed: newSpeed }

    const prevSpeed = prev.status === 'playing' ? prev.speed : 0
    const extrapolated = prev.positionMs + Math.max(0, ts - prev.timestampMs) * prevSpeed
    const diff = newPositionMs - extrapolated
    if (Math.abs(diff) < 150 && prev.status === 'playing') {
      return { positionMs: extrapolated + diff * 0.5, timestampMs: ts, speed: newSpeed }
    }
    return { positionMs: newPositionMs, timestampMs: ts, speed: newSpeed }
  }

  private handleMessage(msg: AnyRecord): void {
    switch (msg.type) {
      case 'auth_state': {
        const wasLoggedIn = this.state.auth.loggedIn
        const loggedIn = Boolean(msg.logged_in)
        this.patch({
          auth: {
            loggedIn,
            isActive: Boolean(msg.is_active),
            deviceName: String(msg.device_name ?? this.state.auth.deviceName ?? '')
          }
        })
        if (loggedIn && !wasLoggedIn) {
          this.send('get_state')
          this.send('get_queue', { limit: 0 })
        }
        if (!loggedIn) {
          this.patch({ playback: null, queue: { previous: [], upcoming: [] } })
        }
        break
      }
      case 'playback_state': {
        const normalized = normalizePlayback(msg)
        const prev = this.state.playback
        const trackChanged = (prev?.track?.uri ?? '') !== (normalized.track?.uri ?? '')
        const anchored = this.reconcileAnchor(
          normalized.positionMs,
          normalized.timestampMs,
          normalized.speed,
          trackChanged
        )
        const newTrack = normalized.track
        if (prev?.track && newTrack && prev.track.uri !== newTrack.uri) {
          this.finalizeCurrentPlay(normalized.timestampMs)
        } else if (prev?.track && newTrack && prev.track.uri === newTrack.uri && this.currentPlay) {
          const prevEst = this.estimatedPosition(normalized.timestampMs)
          if (prevEst - normalized.positionMs > 5000) this.finalizeCurrentPlay(normalized.timestampMs)
        }
        if (newTrack && this.currentPlay?.uri !== newTrack.uri) {
          this.beginPlay(newTrack, normalized.positionMs, normalized.speed)
        }
        this.patch({
          connected: true,
          history: this.history,
          playback: { ...normalized, ...anchored },
          auth: {
            ...this.state.auth,
            isActive: typeof msg.is_active === 'boolean' ? msg.is_active : this.state.auth.isActive
          }
        })
        break
      }
      case 'track_changed': {
        const track = normalizeTrack(msg.item)
        const prev = this.state.playback
        if (prev?.track && track && prev.track.uri !== track.uri) {
          this.finalizeCurrentPlay(Date.now())
        }
        if (track && this.currentPlay?.uri !== track.uri) {
          this.beginPlay(track, 0, 1)
        }
        this.patch({
          history: this.history,
          playback: {
            status: prev?.status ?? 'playing',
            track,
            contextName: prev?.contextName,
            contextUri: prev?.contextUri,
            positionMs: 0,
            timestampMs: Date.now(),
            speed: prev?.status === 'paused' ? 0 : 1,
            volume: prev?.volume,
            isActive: prev?.isActive,
            shuffle: prev?.shuffle,
            repeat: prev?.repeat
          }
        })
        // Direkt die autoritative Position/den Status des neuen Tracks holen.
        this.send('get_state')
        break
      }
      case 'playback_changed': {
        const status = normalizeStatus(msg.status)
        if (!this.state.playback) {
          this.send('get_state')
          break
        }
        const prev = this.state.playback
        const now = Date.now()
        // Anker von der aktuell geschätzten Position aus neu setzen, damit
        // Statuswechsel (z. B. buffering/paused) nicht auf eine alte Position
        // zurückspringen.
        const positionMs = this.estimatedPosition(now)
        this.patch({
          playback: {
            ...prev,
            status,
            speed: status === 'playing' ? 1 : 0,
            timestampMs: now,
            positionMs
          }
        })
        break
      }
      case 'position_sync': {
        if (!this.state.playback) break
        const prev = this.state.playback
        const pos = msg.position ?? {}
        const rawSpeed = typeof pos.speed === 'number' && Number.isFinite(pos.speed) ? Math.max(0, pos.speed) : null
        const speed = prev.status === 'playing' ? rawSpeed ?? prev.speed ?? 1 : 0
        // Kleine Abweichungen sanft angleichen, Seeks (>150 ms) hart setzen.
        const anchored = this.reconcileAnchor(
          typeof pos.position_ms === 'number' ? pos.position_ms : prev.positionMs,
          typeof pos.timestamp_ms === 'number' ? pos.timestamp_ms : Date.now(),
          speed
        )
        this.patch({
          playback: {
            ...prev,
            ...anchored
          }
        })
        break
      }
      case 'queue_changed': {
        const queue = normalizeQueue(msg)
        this.registerQueueTimestamps(queue)
        this.patch({ queue })
        break
      }
      case 'device_changed': {
        this.patch({
          auth: {
            ...this.state.auth,
            isActive: Boolean(msg.is_active),
            deviceName: String(msg.device_name ?? this.state.auth.deviceName ?? '')
          }
        })
        break
      }
      case 'volume_changed': {
        if (!this.state.playback) break
        this.patch({
          playback: {
            ...this.state.playback,
            volume: typeof msg.volume === 'number' ? msg.volume : this.state.playback.volume
          }
        })
        break
      }
      case 'options_changed': {
        if (!this.state.playback) break
        this.patch({
          playback: {
            ...this.state.playback,
            shuffle: msg.options?.shuffle,
            repeat: msg.options?.repeat
          }
        })
        break
      }
      case 'context_changed': {
        if (!this.state.playback) break
        this.patch({
          playback: {
            ...this.state.playback,
            contextName: msg.context?.decorations?.identity?.name,
            contextUri: msg.context?.uri
          }
        })
        break
      }
      default:
        // command_result / error / unknown events are intentionally ignored
        break
    }
  }

  /** Local estimate of position based on the last position anchor. */
  private estimatedPosition(now = Date.now()): number {
    const p = this.state.playback
    if (!p) return 0
    const speed = p.status === 'playing' ? p.speed : 0
    const elapsed = Math.max(0, now - p.timestampMs)
    const pos = p.positionMs + elapsed * speed
    const duration = p.track?.durationMs
    if (duration && duration > 0) return Math.min(Math.max(0, pos), duration)
    return Math.max(0, pos)
  }
}
