import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import type { Settings, SustainFrameData, SustainRegionData } from '../shared/types'

/**
 * Audio-Visualizer-Datenquelle: nimmt System-Audio als PCM auf
 * (Linux: Monitor der Standard-Senke via PipeWire/Pulse + ffmpeg;
 * Windows: WASAPI-Loopback aus dem Renderer per IPC), rechnet im
 * Main-Prozess eine kleine FFT und sendet 24 logarithmische
 * Pegelbänder ~40×/s an den Renderer.
 * Jeder Frame trägt Sequenznummer und Aufnahme-Zeitstempel (Fensterzentrum
 * im PCM-Strom), damit der Renderer Onsets auf der Audio-Zeitskala
 * verankern kann statt auf der (jitterbehafteten) Empfangszeit.
 * Bewusst ohne Dependencies (eigene FFT-Implementierung).
 */

const execFileAsync = promisify(execFile)

/**
 * Automatische Eingangsverstärkung für den Loopback-Monitor. Der Monitor
 * liegt bei niedriger Abhörlautstärke (Spotify-/Systempegel) oft bei
 * RMS ≈0,01 und würde sonst dauerhaft als "leise/Quiet" gelten, obwohl
 * Musik läuft. Die Regelung verstärkt nur leise Signale (nie >1, also
 * keine Absenkung lauter Quellen), lässt echte Stille/Background-Noise
 * unterhalb des Gates unangetastet und begrenzt die Spitze auf
 * `targetPeak`, damit der Boost selbst kein Clipping erzeugt.
 */
export const INPUT_AUTO_GAIN = {
  /** Unterhalb dieses Roh-RMS gilt der Frame als Stille (kein Boost). */
  gateRms: 0.0015,
  /** Ziel-RMS des Analyse-Signals (0,16 ≙ −16 dBFS). */
  targetRms: 0.16,
  /** Spitzenbegrenzung des verstärkten Signals. */
  targetPeak: 0.75,
  /** Maximaler Boost (Faktor); danach reicht die Floating-Point-Auflösung. */
  maxGain: 16,
  /** Boost steigt zügig an, fällt bei lauter Passage träge zurück. */
  attackSec: 0.25,
  releaseSec: 1.8
} as const

export class InputAutoGain {
  private gain = 1

  reset(): void {
    this.gain = 1
  }

  get currentGain(): number {
    return this.gain
  }

  /**
   * Gain für den aktuellen Frame fortschreiben und den anzuwendenden
   * (spitzenbegrenzten) Faktor zurückgeben. `dtMs` ist die Framedauer.
   */
  update(rawRms: number, rawPeak: number, dtMs: number): number {
    const cfg = INPUT_AUTO_GAIN
    const validRms = Number.isFinite(rawRms) && rawRms > 0 ? rawRms : 0
    const validPeak = Number.isFinite(rawPeak) && rawPeak > 0 ? rawPeak : 0

    let target = 1
    if (validRms >= cfg.gateRms && validPeak > 0) {
      target = Math.min(cfg.maxGain, cfg.targetRms / validRms, cfg.targetPeak / validPeak)
      target = Math.max(1, target)
    }
    const tauSec = target > this.gain ? cfg.attackSec : cfg.releaseSec
    const dtSec = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0) / 1000
    const k = 1 - Math.exp(-dtSec / tauSec)
    this.gain += (target - this.gain) * k

    if (this.gain <= 1) return 1
    if (validPeak > 0) {
      // Aktuellen Frame hart unter targetPeak halten; nie unter 1 absenken.
      return Math.max(1, Math.min(this.gain, cfg.targetPeak / validPeak))
    }
    return this.gain
  }
}

export const DEFAULT_SAMPLE_RATE = 22050
const FFT_SIZE = 2048
const LOG_BAND_MIN_HZ = 21.5
const LOG_BAND_MAX_HZ = 11025
const KICK_BAND_FROM_HZ = 40
const KICK_BAND_TO_HZ = 110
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
 * Exakte Bin-Position einer Frequenz: bin = round(freqHz * fftSize / sampleRate).
 * Nie mit hartkodierter Rate rechnen – 44,1 kHz und 48 kHz müssen dieselbe
 * Frequenz auf ihren jeweiligen Bin abbilden. Pure Funktion (testbar).
 */
export function binForHz(freqHz: number, fftSize = FFT_SIZE, sampleRate = DEFAULT_SAMPLE_RATE): number {
  if (!Number.isFinite(freqHz) || !Number.isFinite(sampleRate) || sampleRate <= 0) return 0
  return Math.round((freqHz * fftSize) / sampleRate)
}

/**
 * Pegelbänder + Kick-Hüllkurve aus PCM-Samples berechnen (eine FFT).
 * Pure Funktion (testbar). Die Kick-Hüllkurve mittelt die linearen
 * Magnituden der tiefsten Bins (~20–120 Hz) – sie reagiert auf den
 * Sub-Bass-Impuls einer Kickdrum deutlich zeitnäher als die
 * logarithmisch komprimierten Anzeige-Bänder.
 */
export function computeBandsAndKick(
  samples: Float32Array,
  bandCount = BAND_COUNT,
  sampleRate = DEFAULT_SAMPLE_RATE
): { bands: number[]; kick: number } {
  const framed = new Float32Array(FFT_SIZE)
  const limit = Math.min(samples.length, FFT_SIZE)
  for (let i = 0; i < limit; i += 1) framed[i] = samples[i] * WINDOW[i]

  const magnitudes = fftMagnitudes(framed)
  const bands: number[] = []
  const nyquist = sampleRate / 2
  const maxFreq = Math.min(LOG_BAND_MAX_HZ, nyquist)
  const minBin = Math.max(1, binForHz(LOG_BAND_MIN_HZ, FFT_SIZE, sampleRate))
  const maxBin = Math.max(minBin + 1, Math.min(magnitudes.length, binForHz(maxFreq, FFT_SIZE, sampleRate)))
  for (let b = 0; b < bandCount; b += 1) {
    const f0 = LOG_BAND_MIN_HZ * Math.pow(maxFreq / LOG_BAND_MIN_HZ, b / bandCount)
    const f1 = LOG_BAND_MIN_HZ * Math.pow(maxFreq / LOG_BAND_MIN_HZ, (b + 1) / bandCount)
    const start = Math.max(minBin, Math.min(maxBin - 1, binForHz(f0, FFT_SIZE, sampleRate)))
    let end = binForHz(f1, FFT_SIZE, sampleRate)
    if (end <= start) end = Math.min(maxBin, start + 1)
    end = Math.min(maxBin, end)
    let peak = 0
    for (let i = start; i < end; i += 1) {
      if (magnitudes[i] > peak) peak = magnitudes[i]
    }
    // Kompression für Anzeige: logarithmisch, Pegel ~0..1
    const level = Math.log1p(peak * 60) / Math.log1p(60)
    bands.push(Math.max(0, Math.min(1, level)))
  }

  // Kick-Hüllkurve: mittlere Magnitude der Bins für 40–110 Hz (exakt über
  // die tatsächliche Sample-Rate berechnet, nie hartkodiert).
  const kickFrom = Math.max(1, Math.min(magnitudes.length - 1, binForHz(KICK_BAND_FROM_HZ, FFT_SIZE, sampleRate)))
  const kickTo = Math.max(
    kickFrom + 1,
    Math.min(magnitudes.length, binForHz(KICK_BAND_TO_HZ, FFT_SIZE, sampleRate))
  )
  let kickSum = 0
  let kickCount = 0
  for (let i = kickFrom; i < kickTo; i += 1) {
    kickSum += magnitudes[i] ?? 0
    kickCount += 1
  }
  const kickMean = kickCount > 0 ? kickSum / kickCount : 0
  const kick = Math.max(0, Math.min(1, kickMean * 28))
  return { bands, kick }
}

/** Pegelbänder aus PCM-Samples berechnen (24 logarithmische Bänder, 0..1). */
export function computeBands(
  samples: Float32Array,
  bandCount = BAND_COUNT,
  sampleRate = DEFAULT_SAMPLE_RATE
): number[] {
  return computeBandsAndKick(samples, bandCount, sampleRate).bands
}

/** Dedizierte Kick-/Sub-Bass-Hüllkurve 0..1 aus PCM-Samples. */
export function computeKickLevel(samples: Float32Array, sampleRate = DEFAULT_SAMPLE_RATE): number {
  return computeBandsAndKick(samples, BAND_COUNT, sampleRate).kick
}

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
export function computeSustainFeatures(
  samples: Float32Array,
  sampleRate = DEFAULT_SAMPLE_RATE
): SustainFrameData {
  const framed = new Float32Array(FFT_SIZE)
  const limit = Math.min(samples.length, FFT_SIZE)
  for (let i = 0; i < limit; i += 1) framed[i] = samples[i] * WINDOW[i]
  const magnitudes = fftMagnitudes(framed)
  const binWidthHz = sampleRate / FFT_SIZE

  const region = (name: keyof typeof SUSTAIN_REGIONS, withPeak: boolean): SustainRegionData => {
    const cfg = SUSTAIN_REGIONS[name]
    const from = Math.max(1, Math.min(magnitudes.length - 2, binForHz(cfg.fromHz, FFT_SIZE, sampleRate)))
    const to = Math.min(
      magnitudes.length - 1,
      Math.max(from, binForHz(cfg.toHz, FFT_SIZE, sampleRate))
    )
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
      peakFreq = (peakBin + offset) * binWidthHz
    }
    return withPeak ? { energy, flatness, crest, peakFreq } : { energy, flatness, crest }
  }

  return {
    bass: region('bass', true),
    lead: region('lead', true),
    pad: region('pad', false)
  }
}

export const PERCUSSION_REGIONS = {
  /** Snare/Clap: 1–3 kHz RMS-Magnitude (Hats liegen fast nur darüber). */
  snare: { fromHz: 1000, toHz: 3000, scale: 140 },
  /** Hi-Hat/Cymbal: 6,5–11 kHz RMS-Magnitude. */
  hat: { fromHz: 6500, toHz: 11000, scale: 150 }
} as const

/**
 * Dedizierte Percussion-Hüllkurven (Snare/Clap & Hat) aus demselben
 * Analysefenster wie Bänder/Kick. Lineare Pegel statt log-komprimierter
 * Bandmittel, damit positive Spectral-Flux-Onsets im Renderer echte
 * Transienten sehen statt an der Bandkompression zu ersticken.
 */
export function computePercussionLevels(
  samples: Float32Array,
  sampleRate = DEFAULT_SAMPLE_RATE
): { snare: number; hat: number } {
  const framed = new Float32Array(FFT_SIZE)
  const limit = Math.min(samples.length, FFT_SIZE)
  for (let i = 0; i < limit; i += 1) framed[i] = samples[i] * WINDOW[i]
  const magnitudes = fftMagnitudes(framed)
  const nyquist = sampleRate / 2

  const regionRms = (cfg: { fromHz: number; toHz: number; scale: number }): number => {
    const toHz = Math.min(cfg.toHz, nyquist)
    if (!(toHz > cfg.fromHz)) return 0
    const from = Math.max(1, Math.min(magnitudes.length - 1, binForHz(cfg.fromHz, FFT_SIZE, sampleRate)))
    const to = Math.min(
      magnitudes.length,
      Math.max(from + 1, binForHz(toHz, FFT_SIZE, sampleRate))
    )
    let sumSq = 0
    for (let i = from; i < to; i += 1) {
      const m = magnitudes[i] ?? 0
      sumSq += m * m
    }
    const rms = Math.sqrt(sumSq / Math.max(1, to - from))
    return Math.max(0, Math.min(1, rms * cfg.scale))
  }

  return {
    snare: regionRms(PERCUSSION_REGIONS.snare),
    hat: regionRms(PERCUSSION_REGIONS.hat)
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

/** Spitzenpegel 0..~1+ aus PCM-Samples (Diagnose für Clipping/Headroom). */
export function computePeak(samples: Float32Array): number {
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) {
    const a = Math.abs(samples[i])
    if (a > peak) peak = a
  }
  return peak
}

export type VisualizerFrameData = {
  bands: number[]
  rms: number
  peak: number
  clipped: boolean
  sampleRate: number
  kick: number
  /** Dedizierte Percussion-Hüllkurven (Snare/Clap, Hi-Hat) 0..1. */
  snare: number
  hat: number
  sustain: SustainFrameData
  seq: number
  /** Wall-Clock (Date.now) des Fensterzentrums im PCM-Strom. */
  captureTsMs: number
  /** Wall-Clock (Date.now) beim Senden (wird im Sendetimer gesetzt). */
  sentAtMs: number
  /** Capture-Quelle: 'pipewire' (Linux ffmpeg) oder 'wasapi-loopback' (Windows IPC). */
  source?: 'pipewire' | 'wasapi-loopback'
}

export class VisualizerService {
  private proc: ChildProcess | null = null
  private buffer: Buffer = Buffer.alloc(0)
  private sendTimer: NodeJS.Timeout | null = null
  private retryTimer: NodeJS.Timeout | null = null
  private latestFrame: VisualizerFrameData | null = null
  private stopped = true
  private starting = false
  /** Windows: PCM kommt per IPC aus dem Renderer (WASAPI-Loopback) statt von ffmpeg. */
  private ipcCapture = false
  private readonly onFrame: (frame: VisualizerFrameData) => void
  private readonly platform: NodeJS.Platform
  /** Absolute Position von buffer[0] im PCM-Strom (Samples). */
  private bufferStartSample = 0
  private totalBytesRead = 0
  private frameSeq = 0
  private readonly autoGain = new InputAutoGain()

  constructor(
    onFrame: (frame: VisualizerFrameData) => void,
    platform: NodeJS.Platform = process.platform
  ) {
    this.onFrame = onFrame
    this.platform = platform
  }

  get running(): boolean {
    return this.proc !== null || this.ipcCapture
  }

  async start(): Promise<void> {
    if (this.proc || this.starting) return
    this.starting = true
    try {
      await this.startInternal()
    } finally {
      this.starting = false
    }
  }

  private resetCaptureState(): void {
    this.buffer = Buffer.alloc(0)
    this.bufferStartSample = 0
    this.totalBytesRead = 0
    this.frameSeq = 0
    this.latestFrame = null
    this.autoGain.reset()
  }

  /** Sendet den neuesten Frame ~40×/s; `token` unterscheidet ffmpeg-Prozess (Linux) von IPC-Capture (Windows). */
  private ensureSendTimer(token: ChildProcess | null): void {
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }
    this.sendTimer = setInterval(() => {
      const active = token === null ? this.ipcCapture : this.proc === token
      if (active && this.latestFrame && !this.stopped) {
        this.onFrame({ ...this.latestFrame, sentAtMs: Date.now() })
      }
    }, SEND_INTERVAL_MS)
  }

  /**
   * Fenster/FFT aus einem PCM-Chunk (Float32-Bytes, mono @DEFAULT_SAMPLE_RATE).
   * Gemeinsamer Pfad für Linux (`ffmpeg`-stdout) und Windows (Renderer-IPC).
   */
  private pushChunk(chunk: Buffer, source: 'pipewire' | 'wasapi-loopback'): void {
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
      // RMS über dasselbe Analysefenster wie Bänder/FFT (nicht nur die
      // ersten 512 Samples): sonst hinkt die Energie-Schwelle dem
      // Onset um bis zu ~46 ms hinterher und blockt Kick/Snare/Hat.
      const rawRms = computeRms(samples)
      const rawPeak = computePeak(samples)
      const gain = this.autoGain.update(rawRms, rawPeak, (HOP_SIZE / DEFAULT_SAMPLE_RATE) * 1000)
      if (gain !== 1) {
        for (let i = 0; i < FFT_SIZE; i += 1) samples[i] *= gain
      }
      const { bands, kick } = computeBandsAndKick(samples, BAND_COUNT, DEFAULT_SAMPLE_RATE)
      const percussion = computePercussionLevels(samples, DEFAULT_SAMPLE_RATE)
      const sustain = computeSustainFeatures(samples, DEFAULT_SAMPLE_RATE)
      const peak = computePeak(samples)
      // Aufnahmezeit des Fensterzentrums: Alles, was nach dem Zentrum
      // schon gelesen wurde, ist genau so alt.
      const centerSample = this.bufferStartSample + FFT_SIZE / 2
      const ageMs = Math.max(0, (this.totalBytesRead / 4 - centerSample) / DEFAULT_SAMPLE_RATE) * 1000
      this.frameSeq += 1
      this.latestFrame = {
        bands,
        rms: computeRms(samples),
        peak,
        clipped: rawPeak >= 0.98,
        sampleRate: DEFAULT_SAMPLE_RATE,
        kick,
        snare: percussion.snare,
        hat: percussion.hat,
        sustain,
        seq: this.frameSeq,
        captureTsMs: Date.now() - ageMs,
        sentAtMs: 0,
        source
      }
      this.buffer = this.buffer.subarray(hopBytes)
      this.bufferStartSample += HOP_SIZE
    }
  }

  /**
   * Windows: PCM-Chunks aus dem WASAPI-Loopback des Renderers einspeisen.
   * Wird ignoriert, solange `start()` nicht lief (`stopped`) – der
   * Renderer startet die Aufnahme nur, wenn Capture aktiviert ist.
   */
  ingestPcm(data: Uint8Array): void {
    if (this.stopped || data.length === 0 || data.length > 1024 * 1024) return
    this.ipcCapture = true
    if (!this.sendTimer) this.ensureSendTimer(null)
    this.pushChunk(Buffer.from(data), 'wasapi-loopback')
  }

  private async startInternal(): Promise<void> {
    // Windows: Kein ffmpeg/pactl – der Renderer captured das System-Audio
    // per Electron-Loopback (WASAPI) und schickt PCM über IPC an
    // `ingestPcm()`. Hier nur Zustand + Sendetimer vorbereiten; kommt
    // kein PCM an, bleibt der Renderer im Ambient-Fallback.
    if (this.platform === 'win32') {
      this.stopped = false
      if (this.retryTimer) {
        clearTimeout(this.retryTimer)
        this.retryTimer = null
      }
      this.resetCaptureState()
      this.ensureSendTimer(null)
      return
    }
    // Live-Capture braucht PipeWire/Pulse (`pactl` + `ffmpeg -f pulse`) –
    // auf anderen Plattformen schlicht nicht versuchen.
    if (this.platform !== 'linux') {
      this.stopped = true
      return
    }
    this.stopped = false
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    let monitor: string
    try {
      const sink = (await execFileAsync('pactl', ['get-default-sink'])).stdout.trim()
      if (!sink) return
      monitor = `${sink}.monitor`
    } catch {
      return
    }
    // stop() kann während des async pactl-Aufrufs gerufen worden sein.
    if (this.stopped || this.proc) return
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }

    this.resetCaptureState()
    const proc = spawn(
      'ffmpeg',
      ['-f', 'pulse', '-i', monitor, '-ac', '1', '-ar', String(DEFAULT_SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    this.proc = proc

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.proc !== proc) return
      this.pushChunk(chunk, 'pipewire')
    })
    proc.on('error', () => this.handleExit(proc))
    proc.on('exit', () => this.handleExit(proc))

    this.ensureSendTimer(proc)
  }

  private handleExit(proc: ChildProcess): void {
    // Veralteter Prozess (z. B. nach restart/stop): nur ignorieren, damit
    // dessen spätes 'exit' nie den neuen Capture-Job abräumt.
    if (this.proc !== proc) return
    this.proc = null
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }
    if (this.stopped) return
    // Einmalig Stille melden, damit der Renderer die Balken absenkt.
    const now = Date.now()
    this.frameSeq += 1
    this.onFrame({
      bands: new Array(BAND_COUNT).fill(0),
      rms: 0,
      peak: 0,
      clipped: false,
      sampleRate: DEFAULT_SAMPLE_RATE,
      kick: 0,
      snare: 0,
      hat: 0,
      sustain: {
        bass: { energy: 0, flatness: 1, crest: 0, peakFreq: 0 },
        lead: { energy: 0, flatness: 1, crest: 0, peakFreq: 0 },
        pad: { energy: 0, flatness: 1, crest: 0 }
      },
      seq: this.frameSeq,
      captureTsMs: now,
      sentAtMs: now,
      source: 'pipewire'
    })
    // Unerwarteter ffmpeg-Abbruch (z. B. Sink-Wechsel): nach kurzer Pause
    // automatisch neu verbinden, statt dauerhaft im Ambient-Fallback zu bleiben.
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.stopped && !this.proc) void this.start()
    }, 3000)
  }

  stop(): void {
    this.stopped = true
    this.ipcCapture = false
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.sendTimer) {
      clearInterval(this.sendTimer)
      this.sendTimer = null
    }
    const proc = this.proc
    this.proc = null
    try {
      proc?.kill('SIGTERM')
    } catch {
      // bereits beendet
    }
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
 * sobald eines der beiden Features aktiv ist. Linux nutzt PipeWire/Pulse
 * (`ffmpeg -f pulse`), Windows WASAPI-Loopback über den Renderer
 * (Electron `getDisplayMedia` mit `audio: 'loopback'`). Auf anderen
 * Plattformen bleibt der Ambient-Fallback des Renderers aktiv.
 */
export function captureNeeded(
  settings: Pick<Settings, 'visualizerEnabled' | 'karaokeVisualsEnabled' | 'visualMode'>,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (platform !== 'linux' && platform !== 'win32') return false
  if (settings.visualizerEnabled !== false) return true
  return settings.karaokeVisualsEnabled !== false && Boolean(settings.visualMode) && settings.visualMode !== 'off'
}
