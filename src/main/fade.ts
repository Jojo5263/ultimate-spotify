import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { BridgeState } from '../shared/types'

/**
 * Automatischer Fade zwischen Songs (Fade-out → Next → Fade-in).
 *
 * Ein echter Overlap-Crossfade ist mit einer einzelnen Spotify-Instanz
 * nicht möglich; dieser Service fährt die Lautstärke des Soloist-Streams
 * (pactl) am Trackende weich herunter, triggert den nächsten Song und
 * blendet ihn wieder ein. Bei Pause, Skip, Seek oder manueller
 * Lautstärkeänderung wird der Fade sofort abgebrochen und der Pegel
 * wiederhergestellt. Alle Rampen laufen auf der performance.now()-Skala
 * des Main-Prozesses; die Position wird aus dem Bridge-Anker geschätzt.
 */

const execFileAsync = promisify(execFile)

const TICK_MS = 50
const DIVERGENCE_CHECK_MS = 250
const NEXT_FALLBACK_MS = 2500

export function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** Zielfraction (0..1 relativ zum Basispegel) während des Fades. Pure (testbar). */
export function fadeFraction(progress: number, direction: 'out' | 'in'): number {
  const s = smoothstep(progress)
  return direction === 'out' ? 1 - s : s
}

type Phase = 'idle' | 'fading-out' | 'fading-in'

export class FadeService {
  private enabled = false
  private fadeMs = 4000
  private timer: NodeJS.Timeout | null = null
  private busy = false

  private phase: Phase = 'idle'
  private fadeTrackUri = ''
  private fadeStartPos = 0
  private firedNext = false
  private firedNextAt = 0
  private firedFallback = false
  private fadeInStartAt = 0
  private baseFraction = 1
  private expectedFraction = 1
  private streamId: number | null = null
  private lastDivergenceCheck = 0

  private readonly getState: () => BridgeState | null
  private readonly sendNext: () => void
  private readonly sendSkipNext: () => void

  constructor(deps: {
    getState: () => BridgeState | null
    sendNext: () => void
    sendSkipNext: () => void
  }) {
    this.getState = deps.getState
    this.sendNext = deps.sendNext
    this.sendSkipNext = deps.sendSkipNext
  }

  configure(enabled: boolean, fadeSec: number): void {
    this.enabled = enabled
    this.fadeMs = Math.max(1000, Math.min(8000, Math.round(fadeSec * 1000)))
    if (enabled) this.startLoop()
    else this.stopLoop()
  }

  startLoop(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), TICK_MS)
  }

  stopLoop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.phase !== 'idle') void this.abort(true)
  }

  /** Beim Appende: laufenden Fade mit Wiederherstellung abbrechen. */
  shutdown(): void {
    this.stopLoop()
  }

  private estimatedPosition(state: BridgeState): number {
    const pb = state.playback
    if (!pb) return 0
    const speed = pb.status === 'playing' ? pb.speed : 0
    return pb.positionMs + Math.max(0, Date.now() - pb.timestampMs) * speed
  }

  private async findSoloistStream(): Promise<number | null> {
    try {
      const out = (await execFileAsync('pactl', ['list', 'sink-inputs'])).stdout
      for (const block of out.split(/\n(?=Sink Input #)/)) {
        const id = block.match(/^Sink Input #(\d+)/)?.[1]
        if (!id) continue
        if (/node\.name = "spotify"/.test(block) || /application\.name = "Spotify"/.test(block)) {
          return Number(id)
        }
      }
    } catch {
      // pactl nicht verfügbar – Fade einfach nicht auslösen
    }
    return null
  }

  private async getStreamFraction(streamId: number): Promise<number | null> {
    try {
      const out = (await execFileAsync('pactl', ['list', 'sink-inputs'])).stdout
      for (const block of out.split(/\n(?=Sink Input #)/)) {
        const id = block.match(/^Sink Input #(\d+)/)?.[1]
        if (Number(id) !== streamId) continue
        const match = block.match(/Volume:.*?(\d+)\s*\//s)
        if (!match) return null
        return Number(match[1]) / 65536
      }
      return null
    } catch {
      return null
    }
  }

  private async applyVolume(fraction: number): Promise<void> {
    if (this.streamId === null) return
    this.expectedFraction = fraction
    const raw = Math.max(0, Math.min(65536, Math.round(65536 * fraction)))
    try {
      await execFileAsync('pactl', ['set-sink-input-volume', String(this.streamId), String(raw)])
    } catch {
      // Stream kann zwischenzeitlich verschwunden sein – nächster Tick entscheidet.
    }
  }

  /** Manueller Eingriff des Nutzers erkennen (Pegel != Sollpegel). */
  private async userIntervened(now: number): Promise<boolean> {
    if (now - this.lastDivergenceCheck < DIVERGENCE_CHECK_MS) return false
    this.lastDivergenceCheck = now
    if (this.streamId === null) return false
    const current = await this.getStreamFraction(this.streamId)
    if (current === null) return false
    return Math.abs(current - this.expectedFraction) > 0.06
  }

  private async abort(restore: boolean): Promise<void> {
    if (this.phase !== 'idle' && restore && this.streamId !== null) {
      await this.applyVolume(this.baseFraction)
    }
    this.phase = 'idle'
    this.firedNext = false
    this.firedFallback = false
  }

  private beginFadeIn(): void {
    this.phase = 'fading-in'
    this.fadeInStartAt = performance.now()
    this.firedNext = false
    this.firedFallback = false
  }

  private async tick(): Promise<void> {
    if (this.busy || !this.enabled) return
    this.busy = true
    try {
      const state = this.getState()
      if (!state?.playback) {
        if (this.phase !== 'idle') await this.abort(true)
        return
      }
      const pb = state.playback
      const pos = this.estimatedPosition(state)
      const duration = pb.track?.durationMs ?? 0
      const uri = pb.track?.uri ?? ''

      if (this.phase === 'idle') {
        await this.tryStart(state, pos, duration, uri)
        return
      }

      if (pb.status === 'paused' || pb.status === 'idle') {
        await this.abort(true)
        return
      }
      if (await this.userIntervened(performance.now())) {
        // Nutzer hat selbst geregelt – nicht überschreiben.
        this.phase = 'idle'
        this.firedNext = false
        this.firedFallback = false
        return
      }

      if (this.phase === 'fading-out') {
        await this.stepFadeOut(state, pos, duration, uri)
      } else if (this.phase === 'fading-in') {
        await this.stepFadeIn(state, uri)
      }
    } finally {
      this.busy = false
    }
  }

  private async tryStart(state: BridgeState, pos: number, duration: number, uri: string): Promise<void> {
    const pb = state.playback
    if (!pb || pb.status !== 'playing' || !uri || duration <= 0) return
    if (duration < this.fadeMs * 3) return
    if (pos < duration - this.fadeMs) return
    const hasNext =
      (state.queue?.upcoming.length ?? 0) > 0 || pb.repeat === 'context' || pb.repeat === 'track'
    if (!hasNext) return

    const streamId = await this.findSoloistStream()
    if (streamId === null) return
    const current = await this.getStreamFraction(streamId)
    if (current === null) return

    this.streamId = streamId
    this.baseFraction = Math.max(0.02, Math.min(1, current))
    this.expectedFraction = this.baseFraction
    this.fadeTrackUri = uri
    this.fadeStartPos = pos
    this.firedNext = false
    this.firedFallback = false
    this.phase = 'fading-out'
    this.lastDivergenceCheck = 0
  }

  private async stepFadeOut(state: BridgeState, pos: number, duration: number, uri: string): Promise<void> {
    // Manueller Skip während des Fades → direkt einblenden statt „next“ zu feuern.
    if (uri !== this.fadeTrackUri && !this.firedNext) {
      this.beginFadeIn()
      return
    }
    // Repeat-Restart erkannt (gleicher Track, Position zurückgesprungen)?
    const restarted =
      this.firedNext && uri === this.fadeTrackUri && pos < this.fadeStartPos - 2000 && pos < duration / 2
    if (restarted || (this.firedNext && uri !== this.fadeTrackUri)) {
      this.beginFadeIn()
      return
    }

    const fadeStart = duration - this.fadeMs
    const progress = Math.max(0, Math.min(1, (pos - fadeStart) / this.fadeMs))

    if (progress >= 1 && !this.firedNext) {
      this.firedNext = true
      this.firedNextAt = performance.now()
      this.sendNext()
    }
    // Fallback-Befehl, falls „next“ vom Gerät ignoriert wurde.
    if (
      this.firedNext &&
      !this.firedFallback &&
      performance.now() - this.firedNextAt > NEXT_FALLBACK_MS &&
      uri === this.fadeTrackUri
    ) {
      this.firedFallback = true
      this.sendSkipNext()
    }

    await this.applyVolume(this.baseFraction * fadeFraction(progress, 'out'))
  }

  private async stepFadeIn(state: BridgeState, uri: string): Promise<void> {
    void state
    // Erneut geskippt → Einblendung von vorn starten.
    if (uri !== this.fadeTrackUri) {
      this.fadeTrackUri = uri
      this.fadeInStartAt = performance.now()
    }
    const fadeInMs = Math.max(1000, Math.round(this.fadeMs * 0.6))
    const progress = Math.max(0, Math.min(1, (performance.now() - this.fadeInStartAt) / fadeInMs))
    await this.applyVolume(this.baseFraction * fadeFraction(progress, 'in'))
    if (progress >= 1) {
      this.phase = 'idle'
    }
  }
}
