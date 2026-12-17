import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'

/**
 * Audio-Visualizer-Datenquelle: nimmt den Monitor der Standard-Senke
 * (PipeWire/Pulse) als PCM auf, rechnet im Main-Prozess eine kleine FFT
 * und sendet 24 logarithmische Pegelbänder ~20×/s an den Renderer.
 * Bewusst ohne Dependencies (eigene FFT-Implementierung).
 */

const execFileAsync = promisify(execFile)

const SAMPLE_RATE = 22050
const FFT_SIZE = 2048
const HOP_SIZE = 1024
const BAND_COUNT = 24
const SEND_INTERVAL_MS = 50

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
 * Pegelbänder aus PCM-Samples berechnen (24 logarithmische Bänder, 0..1).
 * Pure Funktion (testbar).
 */
export function computeBands(samples: Float32Array, bandCount = BAND_COUNT): number[] {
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
  return bands
}

export class VisualizerService {
  private proc: ChildProcess | null = null
  private buffer: Buffer = Buffer.alloc(0)
  private sendTimer: NodeJS.Timeout | null = null
  private latestLevels: number[] | null = null
  private stopped = true
  private readonly onLevels: (levels: number[]) => void

  constructor(onLevels: (levels: number[]) => void) {
    this.onLevels = onLevels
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
    const proc = spawn(
      'ffmpeg',
      ['-f', 'pulse', '-i', monitor, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    this.proc = proc

    proc.stdout?.on('data', (chunk: Buffer) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
      const frameBytes = FFT_SIZE * 4
      const hopBytes = HOP_SIZE * 4
      while (this.buffer.length >= frameBytes) {
        const slice = this.buffer.subarray(0, frameBytes)
        const samples = new Float32Array(FFT_SIZE)
        for (let i = 0; i < FFT_SIZE; i += 1) {
          samples[i] = slice.readFloatLE(i * 4)
        }
        this.latestLevels = computeBands(samples)
        this.buffer = this.buffer.subarray(hopBytes)
      }
    })
    proc.on('error', () => this.handleExit())
    proc.on('exit', () => this.handleExit())

    this.sendTimer = setInterval(() => {
      if (this.latestLevels && !this.stopped) this.onLevels(this.latestLevels)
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
    this.onLevels(new Array(BAND_COUNT).fill(0))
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
