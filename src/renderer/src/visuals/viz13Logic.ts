import type { Rgb } from './palette.ts'

/**
 * Reine Logik-Helfer für die 13er-Szenensammlung (Wave 1+2):
 * deterministische Hashes, Ringbuffer, Gray-Scott-Simulation mit
 * Stabilitäts-Wächter, Typo-Wortwahl, XY-Fallback, Kachel-Wellen-
 * Physik und prozedurale Cover-Ersatztextur. Keine DOM-/GPU-Zugriffe,
 * keine Zufälligkeit (alles hash-/seed-basiert) – unit-testbar.
 */

export function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

export function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/* ---------------- Ringbuffer (Slit-Scan / Terrain) ---------------- */

/** Fester Ringpuffer: Überschreiben des Ältesten, Index 0 = neuestes Element. */
export class RingBuffer<T> {
  private readonly items: T[]
  private head = 0
  private count = 0

  constructor(capacity: number) {
    this.items = new Array(Math.max(1, Math.floor(capacity)))
  }

  get capacity(): number {
    return this.items.length
  }

  get length(): number {
    return this.count
  }

  push(value: T): void {
    this.items[this.head] = value
    this.head = (this.head + 1) % this.items.length
    if (this.count < this.items.length) this.count += 1
  }

  /** Element nach Alter: 0 = neueste, length-1 = älteste. */
  getFromNewest(index: number): T | undefined {
    if (index < 0 || index >= this.count) return undefined
    const pos = (this.head - 1 - index + this.items.length * 2) % this.items.length
    return this.items[pos]
  }

  newest(): T | undefined {
    return this.getFromNewest(0)
  }

  clear(): void {
    this.head = 0
    this.count = 0
  }

  /** Neueste zuerst. */
  toArrayNewestFirst(): T[] {
    const out: T[] = []
    for (let i = 0; i < this.count; i += 1) out.push(this.getFromNewest(i) as T)
    return out
  }
}

/* ---------------- Spektrum-Helfer ---------------- */

/** Schwerpunkt des Spektrums 0..1 (0 = nur tiefe Bänder), Stille → 0.5. */
export function spectrumCentroid(spectrum: readonly number[]): number {
  if (spectrum.length === 0) return 0.5
  let sum = 0
  let weighted = 0
  for (let i = 0; i < spectrum.length; i += 1) {
    const v = clamp01(spectrum[i] ?? 0)
    sum += v
    weighted += v * i
  }
  if (sum <= 1e-6) return 0.5
  return clamp01(weighted / sum / Math.max(1, spectrum.length - 1))
}

/** Log-gebinnte Terrain-Zeile: cols Höhen 0..1 aus dem Spektrum. */
export function terrainRow(spectrum: readonly number[], cols: number): number[] {
  const out: number[] = []
  const n = Math.max(1, cols)
  const len = Math.max(1, spectrum.length)
  for (let c = 0; c < n; c += 1) {
    const t = n === 1 ? 0 : c / (n - 1)
    const bin = Math.floor(Math.exp(Math.log(1 + t * (len - 1))) - 1)
    const idx = Math.min(len - 1, Math.max(0, bin))
    const a = clamp01(spectrum[idx] ?? 0)
    const b = clamp01(spectrum[Math.min(len - 1, idx + 1)] ?? 0)
    const cc = clamp01(spectrum[Math.max(0, idx - 1)] ?? 0)
    out.push(clamp01((a + b + cc) / 3))
  }
  return out
}

/**
 * Scroll-Geschwindigkeit des FFT-Terrains in Zeilen/s: 2 Zeilen pro
 * Beat als Basis (BPM-gekoppelt), macroEnergy beschleunigt weich,
 * QUIET und Reduced Motion bremsen. Pure Funktion (testbar).
 */
export function terrainScrollSpeed(
  bpm: number | null | undefined,
  macroEnergy: number,
  quiet: boolean,
  reducedMotion: boolean,
  speed: number
): number {
  const safeBpm = bpm && bpm > 0 ? bpm : 120
  const base = (safeBpm / 60) * 2
  return (
    base *
    (0.45 + 0.85 * clamp01(macroEnergy)) *
    (quiet ? 0.45 : 1) *
    (reducedMotion ? 0.3 : 1) *
    Math.max(0.1, speed)
  )
}

/**
 * Detailstufe des Terrain-Drahtgitters nach interner Render-Skalierung:
 * niedrige Qualität → jede zweite Spalte und jede zweite Ferne-Zeile
 * (halbiert die Stroke-Arbeit, ohne die Silhouette zu verlieren).
 * Pure Funktion (testbar).
 */
export function terrainDetail(scale: number): { colStep: number; rowSkip: number } {
  const s = Number.isFinite(scale) ? Math.max(0.2, Math.min(1, scale)) : 1
  if (s >= 0.8) return { colStep: 1, rowSkip: 0 }
  if (s >= 0.6) return { colStep: 1, rowSkip: 1 }
  return { colStep: 2, rowSkip: 1 }
}

/** Stabile Cache-Kennung einer Palette (2 Nachkommastellen reichen visuell). */
export function paletteCacheKey(palette: { primary: Rgb; secondary: Rgb; accent: Rgb }): string {
  const q = (v: number): number => Math.round((Number.isFinite(v) ? v : 0) * 100)
  return [palette.primary, palette.secondary, palette.accent]
    .map((rgb) => rgb.map(q).join(','))
    .join('|')
}

/**
 * Erste Szene aus `order`, die im Pool liegt, nicht aktiv ist und einer
 * anderen Stil-Kategorie angehört; sonst die erste andere Pool-Szene.
 * Wird von den ruhigen/energischen Regie-Präferenzen genutzt, damit auch
 * diese Pfade den Kategorien-Kontrast respektieren. Pure Funktion.
 */
export function pickContrasting(
  order: readonly string[],
  active: string,
  pool: readonly string[],
  categories: Record<string, string>
): string | null {
  const inPool = new Set(pool)
  const activeCat = categories[active]
  let fallback: string | null = null
  for (const cand of order) {
    if (cand === active || !inPool.has(cand)) continue
    if (fallback === null) fallback = cand
    if (activeCat === undefined || categories[cand] !== activeCat) return cand
  }
  return fallback
}

/* ---------------- Gray-Scott (Reaktion-Diffusion) ---------------- */

export type GrayScottParams = { F: number; k: number }

export const GRAY_SCOTT_PRESETS: Record<string, GrayScottParams> = {
  points: { F: 0.01, k: 0.05 },
  labyrinth: { F: 0.029, k: 0.057 },
  mitosis: { F: 0.0367, k: 0.0649 },
  coral: { F: 0.0545, k: 0.062 }
}

/**
 * Stabilitäts-Wächter: (F,k) strikt in Turing-Bereiche klemmen und die
 * Summe F+k auf [0.055, 0.12] begrenzen (dort entstehen Korallen-,
 * Labyrinth- und Mitose-Muster; außerhalb stirbt die Simulation oder
 * flutet sie vollflächig).
 */
export function clampGrayScott(F: number, k: number): GrayScottParams {
  let f = clamp(Number.isFinite(F) ? F : 0.03, 0.008, 0.055)
  let kk = clamp(Number.isFinite(k) ? k : 0.058, 0.045, 0.068)
  const sum = f + kk
  if (sum > 0.12) {
    const scale = 0.12 / sum
    f *= scale
    kk *= scale
  } else if (sum < 0.055) {
    const scale = 0.055 / Math.max(1e-6, sum)
    f = Math.min(0.055, f * scale)
    kk = Math.min(0.068, kk * scale)
  }
  return { F: f, k: kk }
}

export function lerpGrayScott(a: GrayScottParams, b: GrayScottParams, t: number): GrayScottParams {
  const tt = clamp01(t)
  return clampGrayScott(a.F + (b.F - a.F) * tt, a.k + (b.k - a.k) * tt)
}

function laplacian(field: Float32Array, size: number, x: number, y: number): number {
  const xm = (x - 1 + size) % size
  const xp = (x + 1) % size
  const ym = (y - 1 + size) % size
  const yp = (y + 1) % size
  const c = field[y * size + x] ?? 0
  return (
    (field[y * size + xm] ?? 0) +
    (field[y * size + xp] ?? 0) +
    (field[ym * size + x] ?? 0) +
    (field[yp * size + x] ?? 0) -
    4 * c
  )
}

/** Ein Gray-Scott-Schritt (toroidisch, Du=0.2097, Dv=0.105 Klassiker). */
export function stepGrayScott(
  u: Float32Array,
  v: Float32Array,
  outU: Float32Array,
  outV: Float32Array,
  size: number,
  params: GrayScottParams,
  dt = 1
): void {
  const { F, k } = clampGrayScott(params.F, params.k)
  const Du = 0.2097
  const Dv = 0.105
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = y * size + x
      const uvv = (u[i] ?? 0) * (v[i] ?? 0) * (v[i] ?? 0)
      const lu = laplacian(u, size, x, y)
      const lv = laplacian(v, size, x, y)
      outU[i] = clamp01((u[i] ?? 0) + dt * (Du * lu - uvv + F * (1 - (u[i] ?? 0))))
      outV[i] = clamp01((v[i] ?? 0) + dt * (Dv * lv + uvv - (F + k) * (v[i] ?? 0)))
    }
  }
}

/** Populationsvarianz von v – Kollaps → ~0. */
export function grayScottVariance(v: Float32Array): number {
  if (v.length === 0) return 0
  let mean = 0
  for (let i = 0; i < v.length; i += 1) mean += v[i] ?? 0
  mean /= v.length
  let acc = 0
  for (let i = 0; i < v.length; i += 1) {
    const d = (v[i] ?? 0) - mean
    acc += d * d
  }
  return acc / v.length
}

/** Deterministischer Startzustand: U=1, V-Punkte (symmetrisch gespiegelt oder Ring). */
export function seedGrayScott(size: number, variant: 'symmetric' | 'ring' = 'symmetric'): { u: Float32Array; v: Float32Array } {
  const u = new Float32Array(size * size).fill(1)
  const v = new Float32Array(size * size)
  const stamp = (cx: number, cy: number, r: number): void => {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = x - cx
        const dy = y - cy
        if (dx * dx + dy * dy <= r * r) v[y * size + x] = 0.3
      }
    }
  }
  if (variant === 'ring') {
    const c = size / 2
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const d = Math.hypot(x - c, y - c)
        if (Math.abs(d - size * 0.34) < 1.6) v[y * size + x] = 0.3
      }
    }
    stamp(c, c, Math.max(2, size * 0.03))
  } else {
    stamp(size / 2, size / 2, Math.max(2, size * 0.05))
    for (let i = 0; i < 4; i += 1) {
      const ox = (hash01(i * 7.3) - 0.5) * size * 0.55
      const oy = (hash01(i * 11.1) - 0.5) * size * 0.55
      const r = Math.max(1.5, size * (0.015 + hash01(i * 3.7) * 0.02))
      stamp(size / 2 + ox, size / 2 + oy, r)
      stamp(size / 2 - ox, size / 2 + oy, r)
      stamp(size / 2 + ox, size / 2 - oy, r)
      stamp(size / 2 - ox, size / 2 - oy, r)
    }
  }
  return { u, v }
}

/** Varianz-Wächter: bei Kollaps deterministisch neu säen. Gibt zurück, ob gesät wurde. */
export function ensureGrayScottVariance(u: Float32Array, v: Float32Array, size: number, threshold = 1e-4): boolean {
  if (grayScottVariance(v) >= threshold) return false
  const seeded = seedGrayScott(size, 'symmetric')
  u.set(seeded.u)
  v.set(seeded.v)
  return true
}

/** Seed-Ring nahe den Rändern impfen (Kick-Impuls, deterministisch). */
export function seedGrayScottRing(v: Float32Array, size: number, radius = 0.42): void {
  const c = size / 2
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - c, y - c)
      if (Math.abs(d - size * radius) < 1.4) v[y * size + x] = Math.max(v[y * size + x] ?? 0, 0.3)
    }
  }
}

/* ---------------- Typo-Echo: Wortwahl ---------------- */

const STOPWORDS = new Set([
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'eines',
  'und', 'oder', 'aber', 'ist', 'sind', 'war', 'waren', 'wird', 'werden', 'wurde', ' wurden',
  'über', 'unter', 'durch', 'dass', 'damit', 'wenn', 'als', 'auch', 'nicht', 'sich', 'mit',
  'the', 'and', 'but', 'are', 'was', 'were', 'been', 'being', 'that', 'this', 'with', 'from',
  'have', 'has', 'had', 'will', 'your', 'yours', 'they', 'them', 'then', 'than', 'into', 'over',
  'a', 'an', 'in', 'on', 'at', 'to', 'of', 'for', 'by', 'is'
])

function typoCandidates(text: string): string[] {
  const matches = text.match(/[A-Za-zÄÖÜäöüß0-9][A-Za-zÄÖÜäöüß0-9'-]*/g) ?? []
  return matches.filter((w) => {
    const lower = w.toLowerCase()
    return w.length >= 4 && !STOPWORDS.has(lower)
  })
}

/**
 * Prägnatestes Wort aus der (Lyrics-)Zeile: längstes Nicht-Stoppwort
 * (Gleichstand → erstes). Fallback über Titel/Artist, sonst 'KARAOKE'.
 */
export function extractTypoWord(lineText: string, fallbackText: string): string {
  for (const source of [lineText, fallbackText]) {
    const candidates = typoCandidates(source ?? '')
    if (candidates.length === 0) continue
    let best = candidates[0]
    for (const w of candidates) {
      if (w.length > best.length) best = w
    }
    return best
  }
  return 'KARAOKE'
}

/* ---------------- XY-Oszilloskop: Mono-Fallback ---------------- */

/**
 * Phasen-Lissajous aus Mono: L(t) vs. L(t - Phase) als parametrische
 * Kurvenpunkte (x,y je in [-1,1]). Deterministisch testbar.
 */
export function xyMonoPoint(phase: number, ratioA = 3, ratioB = 2, phaseOffset = 0.6): { x: number; y: number } {
  return {
    x: clamp(Math.sin(ratioA * phase + phaseOffset), -1, 1),
    y: clamp(Math.sin(ratioB * phase), -1, 1)
  }
}

/** Stereo-Punkt (L auf X, R auf Y), geklemmt. */
export function xyStereoPoint(l: number, r: number): { x: number; y: number } {
  return { x: clamp(Number.isFinite(l) ? l : 0, -1.3, 1.3), y: clamp(Number.isFinite(r) ? r : 0, -1.3, 1.3) }
}

/* ---------------- Cover-Kachel-Welle ---------------- */

export type WaveDirection = 'center' | 'left' | 'right' | 'top' | 'bottom'

const WAVE_DIRS: WaveDirection[] = ['center', 'left', 'right', 'top', 'bottom']

/** Ausbreitungsrichtung wechselt deterministisch alle 4 Takte. */
export function waveDirectionForBar(barIndex: number): WaveDirection {
  const cycle = Math.floor(Math.max(0, barIndex) / 4) % WAVE_DIRS.length
  return WAVE_DIRS[cycle]
}

/**
 * Feder-Welle über einem Kachel-Gitter: Jede Kachel hat Höhe + Velocity;
 * Impulse laufen als Nachbarschafts-Kopplung durchs Feld (deterministisch,
 * ohne Zufall). Reine Simulation – das Rendern macht die Szene.
 */
export class CoverTileWave {
  readonly cols: number
  readonly rows: number
  heights: Float32Array
  velocities: Float32Array

  constructor(cols: number, rows: number) {
    this.cols = Math.max(1, Math.floor(cols))
    this.rows = Math.max(1, Math.floor(rows))
    this.heights = new Float32Array(this.cols * this.rows)
    this.velocities = new Float32Array(this.cols * this.rows)
  }

  index(col: number, row: number): number {
    return row * this.cols + col
  }

  heightAt(col: number, row: number): number {
    return this.heights[this.index(col, row)] ?? 0
  }

  velocityAt(col: number, row: number): number {
    return this.velocities[this.index(col, row)] ?? 0
  }

  /** Impuls an einer Stelle (Stärke auf Velocity addieren). */
  impulse(col: number, row: number, strength: number): void {
    const i = this.index(col, row)
    if (i >= 0 && i < this.velocities.length) this.velocities[i] = (this.velocities[i] ?? 0) + strength
  }

  /** Welle aus einer Richtung starten (Mitte/Ränder), deterministic. */
  kickFromDirection(dir: WaveDirection, strength: number): void {
    const { cols, rows } = this
    if (dir === 'center') {
      const cc = Math.floor(cols / 2)
      const cr = Math.floor(rows / 2)
      for (let y = 0; y < rows; y += 1) {
        for (let x = 0; x < cols; x += 1) {
          const d = Math.hypot(x - cc, y - cr)
          this.impulse(x, y, strength * Math.exp(-d * 0.45))
        }
      }
      return
    }
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        let t = 0
        if (dir === 'left') t = x / Math.max(1, cols - 1)
        else if (dir === 'right') t = 1 - x / Math.max(1, cols - 1)
        else if (dir === 'top') t = y / Math.max(1, rows - 1)
        else t = 1 - y / Math.max(1, rows - 1)
        this.impulse(x, y, strength * (1 - t * 0.75))
      }
    }
  }

  /** Feder-Schritt: Rückstellung + Nachbar-Kopplung, dt in s (≤0.05 empfohlen). */
  step(dtSec: number): void {
    const dt = Math.max(0, Math.min(0.05, dtSec))
    if (dt <= 0) return
    const { cols, rows, heights, velocities } = this
    const nextVel = new Float32Array(velocities.length)
    for (let y = 0; y < rows; y += 1) {
      for (let x = 0; x < cols; x += 1) {
        const i = y * cols + x
        const h = heights[i] ?? 0
        const left = heights[y * cols + Math.max(0, x - 1)] ?? h
        const right = heights[y * cols + Math.min(cols - 1, x + 1)] ?? h
        const up = heights[Math.max(0, y - 1) * cols + x] ?? h
        const down = heights[Math.min(rows - 1, y + 1) * cols + x] ?? h
        const neighborPull = (left + right + up + down - 4 * h) * 26
        const springBack = -h * 34
        const damping = -(velocities[i] ?? 0) * 5.2
        nextVel[i] = (velocities[i] ?? 0) + (springBack + neighborPull + damping) * dt
      }
    }
    velocities.set(nextVel)
    for (let i = 0; i < heights.length; i += 1) {
      heights[i] = Math.max(-1.4, Math.min(1.4, (heights[i] ?? 0) + (velocities[i] ?? 0) * dt))
    }
  }
}

/* ---------------- Prozedurale Cover-Ersatztextur ---------------- */

/**
 * Deterministische Ersatz-Cover-Pixel (RGBA) aus der Farbpalette:
 * Diagonal-Gradient + Hash-Kreise + Balken-Streifen. Gleiche Eingaben
 * → gleiche Bytes (für CORS-Fallback-Texturen in GL-/Canvas-Szenen).
 */
export function coverFallbackPixels(
  size: number,
  colorA: Rgb,
  colorB: Rgb,
  colorC: Rgb,
  seed: string
): Uint8Array {
  const n = Math.max(8, Math.floor(size))
  const out = new Uint8Array(n * n * 4)
  let seedHash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    seedHash ^= seed.charCodeAt(i)
    seedHash = Math.imul(seedHash, 16777619)
  }
  const circles: Array<{ x: number; y: number; r: number }> = []
  for (let i = 0; i < 7; i += 1) {
    circles.push({
      x: hash01(seedHash % 997 + i * 3.1),
      y: hash01(seedHash % 613 + i * 7.7),
      r: 0.08 + hash01(i * 13.3 + (seedHash % 89)) * 0.22
    })
  }
  const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ]
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const i = (y * n + x) * 4
      const t = (x + y) / Math.max(1, 2 * (n - 1))
      let col = mix3(colorA, colorB, t)
      const nx = x / n
      const ny = y / n
      for (const c of circles) {
        const d = Math.hypot(nx - c.x, ny - c.y)
        if (d < c.r) {
          const m = 0.65 * (1 - d / c.r) + 0.2
          col = mix3(col, colorC, Math.min(0.85, m))
        }
      }
      if ((ny * 7) % 1 < 0.1) col = mix3(col, [0, 0, 0], 0.35)
      out[i] = Math.round(clamp01(col[0]) * 255)
      out[i + 1] = Math.round(clamp01(col[1]) * 255)
      out[i + 2] = Math.round(clamp01(col[2]) * 255)
      out[i + 3] = 255
    }
  }
  return out
}
