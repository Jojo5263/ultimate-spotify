import type { SustainFrameData } from '@shared/types'

/**
 * Einziger IPC-Empfänger für Visualizer-Frames im Renderer.
 * VisualStage pollt hier pro rAF den neuesten Frame (kein doppelter
 * Listener), das Sync-Debug-Statusfeld abonniert nur diesen Feed.
 * Kein DOM-Zugriff beim Import – in Node-Tests importierbar.
 */
export type VisualFramePacket = {
  seq: number
  bands: number[]
  rms: number
  kick?: number
  snare?: number
  hat?: number
  sustain?: SustainFrameData
  peak?: number
  clipped?: boolean
  sampleRate?: number
  captureTsMs?: number
  /** performance.now() beim Empfang (Fallback ohne captureTsMs). */
  receivedAtPerf: number
  /** Date.now() beim Empfang. */
  receivedAtDate: number
  /** Capture-Quelle des Main-Prozesses ('pipewire' | 'wasapi-loopback'). */
  source?: 'pipewire' | 'wasapi-loopback'
}

type FrameListener = (frame: VisualFramePacket) => void

let latest: VisualFramePacket | null = null
let localSeq = 0
let attached = false
let detachIpc: (() => void) | undefined
const listeners = new Set<FrameListener>()

function publish(frame: VisualFramePacket): void {
  latest = frame
  for (const cb of listeners) cb(frame)
}

function ensureAttached(): void {
  if (attached || typeof window === 'undefined') return
  attached = true
  const api = (window as unknown as { partyfy?: typeof window.partyfy }).partyfy
  if (api && typeof api.onVisualizerFrame === 'function') {
    detachIpc = api.onVisualizerFrame((f) => {
      localSeq += 1
      publish({
        seq: localSeq,
        bands: f.bands,
        rms: f.rms,
        kick: f.kick,
        snare: f.snare,
        hat: f.hat,
        sustain: f.sustain,
        peak: f.peak,
        clipped: f.clipped,
        sampleRate: f.sampleRate,
        captureTsMs: f.captureTsMs,
        source: f.source,
        receivedAtPerf: performance.now(),
        receivedAtDate: Date.now()
      })
    })
  } else if (api && typeof api.onVisualizerLevels === 'function') {
    detachIpc = api.onVisualizerLevels((bands) => {
      localSeq += 1
      publish({
        seq: localSeq,
        bands,
        rms: bands.length > 0 ? (bands.reduce((a, b) => a + b, 0) / bands.length) * 0.5 : 0,
        receivedAtPerf: performance.now(),
        receivedAtDate: Date.now()
      })
    })
  }
}

/** Neuesten Roh-Frame lesen (oder null, bevor der erste Frame ankam). */
export function readLatestVisualFrame(): VisualFramePacket | null {
  ensureAttached()
  return latest
}

/** Statusabos (z. B. Quellenanzeige) teilen sich denselben IPC-Listener. */
export function subscribeVisualFrames(cb: FrameListener): () => void {
  ensureAttached()
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** Nur für Tests: Feed-Zustand zurücksetzen. */
export function resetVisualFrameFeedForTests(): void {
  latest = null
  localSeq = 0
  listeners.clear()
  detachIpc?.()
  detachIpc = undefined
  attached = false
}
