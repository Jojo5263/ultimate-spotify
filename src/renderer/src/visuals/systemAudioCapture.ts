import type { Settings } from '@shared/types'

/**
 * Windows-System-Audio-Capture für den Visualizer (WASAPI-Loopback).
 *
 * Electron ≥ 39 liefert das Loopback des Standard-Ausgabegeräts über
 * `getDisplayMedia` mit `audio: 'loopback'` (Main-seitig gesetzt) –
 * kein Native-Addon, kein Drittanbieter-Treiber nötig. Die
 * Video-Spur wird sofort verworfen, das Audio wird als Float32-Mono
 * mit 22050 Hz per IPC an den Main-Prozess geschickt, der daraus
 * wie unter Linux (PipeWire/ffmpeg) die 24 Visualizer-Bänder rechnet.
 *
 * Gelingt die Aufnahme nicht (kein Audio-Gerät, z. B. in CI), wirft
 * `ensureSystemAudioCapture()` – der Aufrufer bleibt dann einfach im
 * Ambient-Fallback des Renderers, statt abzustürzen.
 */

export const SYSTEM_AUDIO_SAMPLE_RATE = 22050

type CaptureSettings = Pick<Settings, 'visualizerEnabled' | 'karaokeVisualsEnabled' | 'visualMode'>

/** Renderer-Spiegel von `captureNeeded()` (Main) für die Windows-Aufnahme. Pure. */
export function systemAudioCaptureNeeded(settings: CaptureSettings | null | undefined): boolean {
  if (!settings) return false
  if (settings.visualizerEnabled !== false) return true
  return (
    settings.karaokeVisualsEnabled !== false &&
    Boolean(settings.visualMode) &&
    settings.visualMode !== 'off'
  )
}

/**
 * Lineares Resampling mit Zustand über Chunk-Grenzen hinweg.
 * Identische Raten geben die Eingabe unverändert zurück. Pure Logik.
 */
export class MonoResampler {
  private pending: Float32Array | null = null
  private offset = 0
  private readonly fromRate: number
  private readonly toRate: number

  constructor(fromRate: number, toRate: number) {
    this.fromRate = fromRate
    this.toRate = toRate
  }

  process(input: Float32Array): Float32Array {
    if (this.fromRate === this.toRate || !(this.fromRate > 0) || !(this.toRate > 0)) return input
    const ratio = this.fromRate / this.toRate
    let data = input
    if (this.pending && this.pending.length > 0) {
      data = new Float32Array(this.pending.length + input.length)
      data.set(this.pending, 0)
      data.set(input, this.pending.length)
    }
    const out: number[] = []
    let pos = this.offset
    while (pos + 1 < data.length) {
      const i = Math.floor(pos)
      const frac = pos - i
      out.push(data[i] * (1 - frac) + data[i + 1] * frac)
      pos += ratio
    }
    const consumed = Math.floor(pos)
    this.pending = data.slice(consumed)
    this.offset = pos - consumed
    return Float32Array.from(out)
  }
}

export type SystemAudioCaptureHandle = { stop: () => void }

let active: SystemAudioCaptureHandle | null = null
let starting: Promise<SystemAudioCaptureHandle | null> | null = null
let generation = 0

async function startCapture(): Promise<SystemAudioCaptureHandle | null> {
  const partyfy = window.partyfy
  if (!partyfy || typeof partyfy.sendVisualizerPcm !== 'function') return null
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) return null

  const attempts: DisplayMediaStreamOptions[] = [
    { video: true, audio: true },
    {
      video: { width: 1, height: 1 },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    }
  ]
  let stream: MediaStream | null = null
  let lastError: unknown = null
  for (const constraints of attempts) {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(constraints)
      break
    } catch (err) {
      lastError = err
      // Berechtigung/Quelle verweigert: weitere Versuche sind sinnlos.
      if (err instanceof DOMException && err.name === 'NotAllowedError') break
    }
  }
  if (!stream) throw lastError instanceof Error ? lastError : new Error('getDisplayMedia fehlgeschlagen')

  // Video zählt für die Loopback-Erlaubnis, wird aber nicht gebraucht.
  for (const track of stream.getVideoTracks()) track.stop()

  const audioTracks = stream.getAudioTracks()
  if (audioTracks.length === 0) {
    for (const track of stream.getTracks()) track.stop()
    throw new Error('Kein Loopback-Audio-Track (kein Standard-Ausgabegerät?)')
  }

  const AudioContextCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) throw new Error('Kein AudioContext verfügbar')
  const ctx = new AudioContextCtor({ sampleRate: SYSTEM_AUDIO_SAMPLE_RATE })
  await ctx.resume().catch(() => undefined)

  const source = ctx.createMediaStreamSource(stream)
  const channelCount = audioTracks[0].getSettings().channelCount ?? 2
  const processor = ctx.createScriptProcessor(4096, Math.max(1, channelCount), 1)
  // ScriptProcessor feuert nur mit Verbindung zum Ziel; Gain 0 verhindert,
  // dass das Loopback-Signal hörbar doppelt ausgegeben wird.
  const mute = ctx.createGain()
  mute.gain.value = 0
  const resampler = new MonoResampler(ctx.sampleRate, SYSTEM_AUDIO_SAMPLE_RATE)

  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer
    const ch0 = input.getChannelData(0)
    const ch1 = input.numberOfChannels > 1 ? input.getChannelData(1) : null
    let mono = ch0
    if (ch1) {
      mono = new Float32Array(ch0.length)
      for (let i = 0; i < ch0.length; i += 1) mono[i] = (ch0[i] + ch1[i]) * 0.5
    }
    const resampled = resampler.process(mono)
    if (resampled.length === 0) return
    const copy = new Float32Array(resampled)
    try {
      partyfy.sendVisualizerPcm(new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength))
    } catch {
      // IPC geschlossen (Fensterwechsel) – nächster Chunk versucht es erneut.
    }
  }

  source.connect(processor)
  processor.connect(mute)
  mute.connect(ctx.destination)

  let stopped = false
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      processor.onaudioprocess = null
      try {
        source.disconnect()
        processor.disconnect()
        mute.disconnect()
      } catch {
        // bereits getrennt
      }
      for (const track of stream.getTracks()) track.stop()
      void ctx.close().catch(() => undefined)
    }
  }
}

/** Aufnahme idempotent starten (Singleton). Wirft bei fehlendem Loopback-Gerät. */
export async function ensureSystemAudioCapture(): Promise<SystemAudioCaptureHandle | null> {
  if (active) return active
  if (!starting) {
    const gen = generation
    starting = startCapture()
      .then((handle) => {
        starting = null
        if (!handle) return null
        if (gen !== generation) {
          handle.stop()
          return null
        }
        active = handle
        return handle
      })
      .catch((err) => {
        starting = null
        throw err
      })
  }
  return starting
}

export function stopSystemAudioCapture(): void {
  generation += 1
  active?.stop()
  active = null
}

/** Nur für Tests: Singleton-Zustand zurücksetzen. */
export function resetSystemAudioCaptureForTests(): void {
  stopSystemAudioCapture()
  starting = null
}
