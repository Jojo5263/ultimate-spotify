import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import type { Settings, SustainFrameData, SustainRegionData } from '../shared/types'

/**
 * Audio-Visualizer-Datenquelle: nimmt den Monitor der Standard-Senke
 * (PipeWire/Pulse) als PCM auf, rechnet im Main-Prozess eine kleine FFT
 * und sendet 24 logarithmische Pegelbänder ~40×/s an den Renderer.
 * Jeder Frame trägt Sequenznummer und Aufnahme-Zeitstempel (Fensterzentrum
 * im PCM-Strom), damit der Renderer Onsets auf der Audio-Zeitskala
 * verankern kann statt auf der (jitterbehafteten) Empfangszeit.
 * Bewusst ohne Dependencies (eigene FFT-Implementierung).
 */

const execFileAsync = promisify(execFile)

const SAMPLE_RATE = 22050
const FFT_SIZE = 2048
const HOP_SIZE = 512
const BAND_COUNT = 24
const SEND_INTERVAL_MS = 25

/** Iterativer Cooley-Tukey-FFT (radix-2), In-place auf Real/Imag-Paaren. */
function fftMagnitudes(samples: Float32Array): Float32Array {
  const n = samples.length
  const re = new Float32Array(samples)
  const im = new Float32Array(n)

  // Bit-Reversal-Permutation
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tmpRe = re[i]
      re[i] = re[j]
      re[j] = tmpRe
      const tmpIm = im[i]
      im[i] = im[j]
      im[j] = tmpIm
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wLenRe = Math.cos(ang)
    const wLenIm = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wRe = 1
      let wIm = 0
      for (let k = 0; k < len / 2; k += 1) {
        const uRe = re[i + k]
        const uIm = im[i + k]
        const vRe = re[i + k + len / 2] * wRe - im[i + k + len / 2] * wIm
        const vIm = re[i + k + len / 2] * wIm + im[i + k + len / 2] * wRe
        re[i + k] = uRe + vRe
        im[i + k] = uIm + vIm
        re[i + k + len / 2] = uRe - vRe
        im[i + k + len / 2] = uIm - vIm
        const nextWRe = wRe * wLenRe - wIm * wLenIm
        wIm = wRe * wLenIm + wIm * wLenRe
        wRe = nextWRe
      }
    }
  }

  const magnitudes = new Float32Array(n / 2)
  for (let i = 0; i < n / 2; i += 1) {
    magnitudes[i] = Math.hypot(re[i], im[i]) / (n / 2)
  }
  return magnitudes
}

// Hann-Fenster (einmalig vorberechnet)
const WINDOW = new Float32Array(FFT_SIZE)
for (let i = 0; i < FFT_SIZE; i += 1) {
  WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)))
}

/**
 * Pegelbänder + Kick-Hüllkurve aus PCM-Samples berechnen (eine FFT).
 * Pure Funktion (testbar). Die Kick-Hüllkurve mittelt die linearen
 * Magnituden der tiefsten Bins (~20–120 Hz) – sie reagiert auf den
 * Sub-Bass-Impuls einer Kickdrum deutlich zeitnäher als die
 * logarithmisch komprimierten Anzeige-Bänder.
 */
export function computeBandsAndKick(samples: Float32Array, bandCount = BAND_COUNT): { bands: number[]; kick: number } {
  const framed = new Float32Array(FFT_SIZE)
  const limit = Math.min(samples.length, FFT_SIZE)
  for (let i = 0; i < limit; i += 1) framed[i] = samples[i] * WINDOW[i]

  const magnitudes = fftMagnitudes(framed)
  const bands: number[] = []
  const minBin = 2
  const maxBin = magnitudes.length
  for (let b = 0; b < bandCount; b += 1) {
    const start = Math.floor(minBin * Math.pow(maxBin / minBin, b / bandCount))
    const end = Math.max(start + 1, Math.floor(minBin * Math.pow(maxBin / minBin, (b + 1) / bandCount)))
    let peak = 0
    for (let i = start; i < Math.min(end, maxBin); i += 1) {
      if (magnitudes[i] > peak) peak = magnitudes[i]
    }
    // Kompression für Anzeige: logarithmisch, Pegel ~0..1
    const level = Math.log1p(peak * 60) / Math.log1p(60)
    bands.push(Math.max(0, Math.min(1, level)))
  }

  // Kick-Hüllkurve: mittlere Magnitude der Bins 2..11 (~21–118 Hz).
  let kickSum = 0
  const kickBins = 10
  for (let i = 0; i < kickBins; i += 1) kickSum += magnitudes[minBin + i] ?? 0
  const kickMean = kickSum / kickBins
  const kick = Math.max(0, Math.min(1, kickMean * 28))
  return { bands, kick }
}

/** Pegelbänder aus PCM-Samples berechnen (24 logarithmische Bänder, 0..1). */
export function computeBands(samples: Float32Array, bandCount = BAND_COUNT): number[] {
  return computeBandsAndKick(samples, bandCount).bands
}

/** Dedizierte Kick-/Sub-Bass-Hüllkurve 0..1 aus PCM-Samples. */
export function computeKickLevel(samples: Float32Array): number {
  return computeBandsAndKick(samples).kick
}

const BIN_WIDTH_HZ = SAMPLE_RATE / FFT_SIZE
// Sustain-Regionen als Bin-Bereiche (2048er-FFT, Binbreite ≈10,8 Hz).
// Energie-Skalen pro Region empirisch kalibriert (Sinus .4/.9 vs. Rauschen):
// breite Regionen verdünnen die RMS-Magnitude tonaler Peaks entsprechend.
const SUSTAIN_REGIONS = {
  bass: { fromHz: 30, toHz: 120, energyScale: 8 },
  lead: { fromHz: 180, toHz: 2500, energyScale: 55 },
  pad: { fromHz: 2000, toHz: 8000, energyScale: 80 }
} as const

/**
 * Sustain-Features je Region aus denselben FFT-Magnituden wie die Bänder:
 * Energie (RMS-Magnitude), Spectral Flatness (geometrisches/arithmetisches
 * Mittel), Crest Factor (Peak/Mittel) und Peak-Frequenz mit parabolischer
 * Interpolation. Pure Funktion (testbar, Skalierung empirisch kalibriert).
 */
export function computeSustainFeatures(samples: Float32Array): SustainFrameData {
  const framed = new Float32Array(FFT_SIZE)
  const limit = Math.min(samples.length, FFT_SIZE)
  for (let i = 0; i < limit; i += 1) framed[i] = samples[i] * WINDOW[i]
  const magnitudes = fftMagnitudes(framed)

  const region = (name: keyof typeof SUSTAIN_REGIONS, withPeak: boolean): SustainRegionData => {
    const cfg = SUSTAIN_REGIONS[name]
    const from = Math.max(1, Math.floor(cfg.fromHz / BIN_WIDTH_HZ))
    const to = Math.min(magnitudes.length - 1, Math.ceil(cfg.toHz / BIN_WIDTH_HZ))
    let sum = 0
    let sumSq = 0
    let logSum = 0
    let peak = 0
    let peakBin = from
    for (let i = from; i <= to; i += 1) {
      const m = magnitudes[i]
      sum += m
      sumSq += m * m
      logSum += Math.log(m + 1e-9)
      if (m > peak) {
        peak = m
        peakBin = i
      }
    }
    const count = Math.max(1, to - from + 1)
    const mean = sum / count
    const rms = Math.sqrt(sumSq / count)
    const geoMean = Math.exp(logSum / count)
    const flatness = mean > 0 ? Math.min(1, geoMean / mean) : 1
    const crest = mean > 0 ? peak / mean : 0
    const energy = Math.max(0, Math.min(1, rms * cfg.energyScale))
    let peakFreq: number | undefined
    if (withPeak) {
      const a = magnitudes[Math.max(0, peakBin - 1)] ?? 0
      const b = magnitudes[peakBin] ?? 0
      const c = magnitudes[Math.min(magnitudes.length - 1, peakBin + 1)] ?? 0
      const denom = a - 2 * b + c
      const offset = Math.abs(denom) > 1e-12 ? Math.max(-1, Math.min(1, (0.5 * (a - c)) / denom)) : 0
      peakFreq = (peakBin + offset) * BIN_WIDTH_HZ
    }
    return withPeak ? { energy, flatness, crest, peakFreq } : { energy, flatness, crest }
  }

  return {
    bass: region('bass', true),
    lead: region('lead', true),
    pad: region('pad', false)
  }
}

/**
 * RMS-Pegel (0..~1) aus PCM-Samples. Pure Funktion (testbar).
 * Dient der Karaoke-Sync-Engine als Gesamtenergie neben den 24 Bändern.
 */
export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

export type VisualizerFrameData = {
  bands: number[]
  rms: number
  kick: number
  sustain: SustainFrameData
  seq: number
  /** Wall-Clock (Date.now) des Fensterzentrums im PCM-Strom. */
  captureTsMs: number
  /** Wall-Clock (Date.now) beim Senden (wird im Sendetimer gesetzt). */
  sentAtMs: number
}

export class VisualizerService {
  private proc: ChildProcess | null = null
  private buffer: Buffer = Buffer.alloc(0)
  private sendTimer: NodeJS.Timeout | null = null
  private latestFrame: VisualizerFrameData | null = null
  private stopped = true
  private readonly onFrame: (frame: VisualizerFrameData) => void
  /** Absolute Position von buffer[0] im PCM-Strom (Samples). */
  private bufferStartSample = 0
  private totalBytesRead = 0
  private frameSeq = 0

  constructor(onFrame: (frame: VisualizerFrameData) => void) {
    this.onFrame = onFrame
  }

  get running(): boolean {
    return this.proc !== null
  }

  async start(): Promise<void> {
    if (this.proc) return
    let monitor: string
    try {
      const sink = (await execFileAsync('pactl', ['get-default-sink'])).stdout.trim()
      if (!sink) return
      monitor = `${sink}.monitor`
    } catch {
      return
    }

    this.stopped = false
    this.buffer = Buffer.alloc(0)
    this.bufferStartSample = 0
    this.totalBytesRead = 0
    this.frameSeq = 0
    this.latestFrame = null
    const proc = spawn(
      'ffmpeg',
      ['-f', 'pulse', '-i', monitor, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    this.proc = proc

    proc.stdout?.on('data', (chunk: Buffer) => {
      this.totalBytesRead += chunk.length
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
      const frameBytes = FFT_SIZE * 4
      const hopBytes = HOP_SIZE * 4
      while (this.buffer.length >= frameBytes) {
        const slice = this.buffer.subarray(0, frameBytes)
        const samples = new Float32Array(FFT_SIZE)
        for (let i = 0; i < FFT_SIZE; i += 1) {
          samples[i] = slice.readFloatLE(i * 4)
        }
        const frameSamples = samples.subarray(0, HOP_SIZE)
        const { bands, kick } = computeBandsAndKick(samples)
        const sustain = computeSustainFeatures(samples)
        // Aufnahmezeit des Fensterzentrums: Alles, was nach dem Zentrum
        // schon gelesen wurde, ist genau so alt.
        const centerSample = this.bufferStartSample + FFT_SIZE / 2
        const ageMs = Math.max(0, (this.totalBytesRead / 4 - centerSample) / SAMPLE_RATE) * 1000
        this.frameSeq += 1
        this.latestFrame = {
          bands,
          rms: computeRms(frameSamples),
          kick,
          sustain,
          seq: this.frameSeq,
          captureTsMs: Date.now() - ageMs,
          sentAtMs: 0
        }
        this.buffer = this.buffer.subarray(hopBytes)
        this.bufferStartSample += HOP_SIZE
      }
    })
    proc.on('error', () => this.handleExit())
    proc.on('exit', () => this.handleExit())

    this.sendTimer = setInterval(() => {
      if (this.latestFrame && !this.stopped) {
        this.onFrame({ ...this.latestFrame, sentAtMs: Date.now() })
      }
    }, SEND_INTERVAL_MS)
  }

  private handleExit(): void {
    if (this.stopped) return
    this.stopped = true
    this.proc = null
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }
    // Einmalig Stille melden, damit der Renderer die Balken absenkt.
    const now = Date.now()
    this.frameSeq += 1
    this.onFrame({
      bands: new Array(BAND_COUNT).fill(0),
      rms: 0,
      kick: 0,
      sustain: {
        bass: { energy: 0, flatness: 1, crest: 0, peakFreq: 0 },
        lead: { energy: 0, flatness: 1, crest: 0, peakFreq: 0 },
        pad: { energy: 0, flatness: 1, crest: 0 }
      },
      seq: this.frameSeq,
      captureTsMs: now,
      sentAtMs: now
    })
  }

  stop(): void {
    this.stopped = true
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }
    try {
      this.proc?.kill('SIGTERM')
    } catch {
      // bereits beendet
    }
    this.proc = null
    this.buffer = Buffer.alloc(0)
  }

  async restart(): Promise<void> {
    this.stop()
    await this.start()
  }
}

/**
 * Muss die Loopback-Aufzeichnung laufen? Sie versorgt sowohl den Balken-
 * Visualizer (Now Playing/Idle) als auch die Karaoke-Sync-Engine. Läuft,
 * sobald eines der beiden Features aktiv ist.
 */
export function captureNeeded(settings: Pick<Settings, 'visualizerEnabled' | 'karaokeVisualsEnabled' | 'visualMode'>): boolean {
  if (settings.visualizerEnabled !== false) return true
  return settings.karaokeVisualsEnabled !== false && Boolean(settings.visualMode) && settings.visualMode !== 'off'
}
