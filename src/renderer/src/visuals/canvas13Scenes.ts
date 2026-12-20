import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import { cssColor, lerpRgb, type Rgb } from './palette.ts'
import { Spring, beatSpringParams, expApproach } from './physics.ts'
import type { SceneContext, SceneFx, VisualScene } from './scenes'
import {
  CoverTileWave,
  GRAY_SCOTT_PRESETS,
  RingBuffer,
  clamp01 as clampLogic,
  coverFallbackPixels,
  ensureGrayScottVariance,
  extractTypoWord,
  grayScottVariance,
  hash01,
  lerpGrayScott,
  paletteCacheKey,
  seedGrayScott,
  seedGrayScottRing,
  spectrumCentroid,
  stepGrayScott,
  terrainDetail,
  terrainRow,
  terrainScrollSpeed,
  waveDirectionForBar,
  xyMonoPoint
} from './viz13Logic.ts'

/**
 * Canvas-2D-Szenen der 13er-Sammlung (organic/analog/cover-media/
 * generative-world/typo). Alle lesen ausschließlich den
 * FrameAudioState aus update() – kein eigenes Audio-Polling.
 * Quellen (Cover) kommen als CORS-sicheres Canvas aus dem
 * SceneContext oder werden intern prozedural erzeugt.
 */

export abstract class CanvasSceneBase implements VisualScene {
  readonly id: string
  readonly name: string
  readonly category: VisualScene['category']

  protected canvas: HTMLCanvasElement | null = null
  private ownCanvas = false
  protected coverCanvas: HTMLCanvasElement | null = null
  protected logicalW = 2
  protected logicalH = 2
  protected scaleF = 1
  /** Interne Auflösung relativ zur Stage (schwere Szenen < 1). */
  protected renderScaleFactor = 1
  protected time = 0
  protected lastAudio: AudioState | null = null
  protected lastFx: SceneFx | null = null
  /** Volle Hintergrundszene (deckt jeden Pixel): kein Clear pro Frame nötig. */
  protected clearEachFrame = true
  private needsClear = true
  private ctx2d: CanvasRenderingContext2D | null = null
  private internalSource: HTMLCanvasElement | null = null
  private internalVersion = 0
  private sourceCacheAt = -1

  protected constructor(id: string, name: string, category: VisualScene['category']) {
    this.id = id
    this.name = name
    this.category = category
  }

  init(ctx: SceneContext): void {
    this.ctx2d = null
    this.needsClear = true
    this.coverCanvas = ctx.coverCanvas ?? null
    // Eigenes Canvas im bgHost: liegt UNTER dem Kontrast-Scrim (das
    // figuresCanvas ist für SpriteArena/Figuren oberhalb des Scrims).
    // Zusätzlich kann keine vorherige 2D/GL-Nutzung des geteilten Canvas stören.
    const host = ctx.bgHost
    if (host && typeof document !== 'undefined' && typeof host.appendChild === 'function') {
      const c = document.createElement('canvas')
      c.className = 'sp-visual-bg-canvas'
      c.setAttribute('aria-hidden', 'true')
      host.appendChild(c)
      this.canvas = c
      this.ownCanvas = true
    } else {
      this.canvas = ctx.figuresCanvas
      this.ownCanvas = false
    }
  }

  resize(width: number, height: number, scale = 1): void {
    this.logicalW = Math.max(2, width)
    this.logicalH = Math.max(2, height)
    this.scaleF = Math.max(0.2, scale)
    if (this.canvas) {
      this.canvas.width = Math.max(2, Math.round(width * this.scaleF * this.renderScaleFactor))
      this.canvas.height = Math.max(2, Math.round(height * this.scaleF * this.renderScaleFactor))
    }
    this.needsClear = true
  }

  update(dt: number, audio: AudioState, fx: SceneFx): void {
    this.lastAudio = audio
    this.lastFx = fx
    const dtSec = Math.max(0, Math.min(0.05, dt))
    this.time += dtSec * (fx.reducedMotion ? 0.25 : fx.speed)
  }

  protected abstract draw(ctx: CanvasRenderingContext2D, w: number, h: number): void

  render(): void {
    const canvas = this.canvas
    if (!canvas || !this.lastFx || !this.lastAudio) return
    const ctx = this.ctx2d ?? canvas.getContext('2d')
    if (!ctx) return
    this.ctx2d = ctx
    const dpr = canvas.width / Math.max(1, this.logicalW)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (this.clearEachFrame || this.needsClear) {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      this.needsClear = false
    }
    ctx.scale(dpr, dpr)
    this.draw(ctx, this.logicalW, this.logicalH)
  }

  /** Externes Cover-Canvas oder intern erzeugte Bewegt-Grafik als Quelle. */
  protected sourceCanvas(fx: SceneFx): HTMLCanvasElement | null {
    if (this.coverCanvas && this.coverCanvas.width > 0) return this.coverCanvas
    if (typeof document === 'undefined') return null
    if (!this.internalSource) {
      this.internalSource = document.createElement('canvas')
      this.internalSource.width = 320
      this.internalSource.height = 180
    }
    const c = this.internalSource
    const ictx = c.getContext('2d')
    if (!ictx) return c
    const t = this.time
    // Interne Bewegt-Grafik höchstens 12×/s neu zeichnen (3 Szenen nutzen sie).
    if (this.sourceCacheAt >= 0 && Math.abs(t - this.sourceCacheAt) < 1 / 12) return c
    this.sourceCacheAt = t
    this.internalVersion += 1
    try {
      c.dataset.version = 'internal:' + this.internalVersion
    } catch {
      // dataset optional
    }
    const grad = ictx.createLinearGradient(0, 0, 320, 180)
    grad.addColorStop(0, cssColor(fx.palette.primary))
    grad.addColorStop(0.6, cssColor(fx.palette.secondary))
    grad.addColorStop(1, cssColor(fx.palette.accent))
    ictx.fillStyle = grad
    ictx.fillRect(0, 0, 320, 180)
    const audio = this.lastAudio
    for (let i = 0; i < 5; i += 1) {
      const bx = ((hash01(i * 7.7) * 320 + t * (12 + i * 5)) % 340) - 10
      const by = 30 + hash01(i * 13.1) * 120 + Math.sin(t * 0.9 + i) * 8
      ictx.beginPath()
      ictx.arc(bx, by, 12 + hash01(i * 3.3) * 22, 0, Math.PI * 2)
      ictx.fillStyle = 'rgba(255,255,255,' + (0.14 + (audio ? clamp01(audio.energy ?? 0) : 0) * 0.2) + ')'
      ictx.fill()
    }
    ictx.fillStyle = 'rgba(0,0,0,0.25)'
    for (let i = 0; i < 8; i += 1) {
      ictx.fillRect(i * 40, 150 + Math.sin(t * 2 + i) * 4, 26, 30)
    }
    return c
  }

  dispose(): void {
    const canvas = this.canvas
    if (canvas) {
      try {
        const ctx = canvas.getContext('2d')
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
      } catch {
        // ignored
      }
    }
    if (this.ownCanvas && canvas && canvas.parentElement) canvas.remove()
    this.ownCanvas = false
    this.canvas = null
    this.ctx2d = null
    this.coverCanvas = null
    this.internalSource = null
    this.internalVersion = 0
    this.sourceCacheAt = -1
    this.lastFx = null
    this.lastAudio = null
  }
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/* ---------------- 6. Gray-Scott Reaktion-Diffusion (organic) ---------------- */

export class GrayScottScene extends CanvasSceneBase {
  private readonly size = 160
  private u = new Float32Array(160 * 160).fill(1)
  private v = new Float32Array(160 * 160)
  private nextU = new Float32Array(160 * 160).fill(1)
  private nextV = new Float32Array(160 * 160)
  private offscreen: HTMLCanvasElement | null = null
  private offCtx: CanvasRenderingContext2D | null = null
  private imageData: ImageData | null = null
  private lastBeatCount = -1
  private wasReleased = false

  constructor() {
    super('gray-scott-rd', 'Gray-Scott · Reaktion-Diffusion', 'organic')
    this.clearEachFrame = false
    const seeded = seedGrayScott(this.size, 'symmetric')
    this.u.set(seeded.u)
    this.v.set(seeded.v)
    this.nextU.set(seeded.u)
    this.nextV.set(seeded.v)
  }

  override init(ctx: SceneContext): void {
    super.init(ctx)
    if (typeof document !== 'undefined') {
      this.offscreen = makeCanvas(this.size, this.size)
      this.offCtx = this.offscreen?.getContext('2d') ?? null
      if (this.offCtx) {
        try {
          this.imageData = this.offCtx.createImageData(this.size, this.size)
        } catch {
          this.imageData = null
        }
      }
    }
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const hold = fx.holdScale
    let params = GRAY_SCOTT_PRESETS.points
    if (GRAY_SCOTT_PRESETS.labyrinth) params = lerpGrayScott(params, GRAY_SCOTT_PRESETS.labyrinth, clamp01(audio.leadHold ?? 0) * hold)
    if (GRAY_SCOTT_PRESETS.coral) params = lerpGrayScott(params, GRAY_SCOTT_PRESETS.coral, clamp01(audio.padHold ?? 0) * hold * 0.7)
    // Weniger Teilschritte bei reduzierter Qualität/Reduced Motion (Stabilität bleibt).
    const substeps = fx.reducedMotion ? 1 : this.scaleF < 0.75 ? 2 : 4
    for (let s = 0; s < substeps; s += 1) {
      stepGrayScott(this.u, this.v, this.nextU, this.nextV, this.size, params, 1)
      const tmpU = this.u; this.u = this.nextU; this.nextU = tmpU
      const tmpV = this.v; this.v = this.nextV; this.nextV = tmpV
    }
    // Stabilitäts-Wächter: Kollaps erkennen und symmetrisch neu säen.
    ensureGrayScottVariance(this.u, this.v, this.size)
    // Kick impft einen Ring nahe der Ränder (nur bei neuem Beat-Zähler).
    if (audio.beat && audio.beatCount !== this.lastBeatCount) {
      this.lastBeatCount = audio.beatCount
      if (clamp01(audio.kickPulse ?? 0) > 0.35) seedGrayScottRing(this.v, this.size, 0.42)
    }
    // Hold-Release stößt eine Zellteilung in der Mitte an.
    const released = clamp01(audio.holdReleasePulse ?? 0)
    if (released > 0.4 && !this.wasReleased) {
      const c = this.size / 2
      const r = Math.max(2, this.size * 0.04)
      for (let y = 0; y < this.size; y += 1) {
        for (let x = 0; x < this.size; x += 1) {
          if (Math.hypot(x - c, y - c) <= r) this.v[y * this.size + x] = 0.3
        }
      }
    }
    this.wasReleased = released > 0.4
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    if (!fx) return
    const offCtx = this.offCtx
    const img = this.imageData
    if (!offCtx || !img) {
      ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.6))
      ctx.fillRect(0, 0, w, h)
      return
    }
    const data = img.data
    const dark = lerpRgb(fx.palette.primary, [0, 0, 0], 0.55)
    for (let i = 0; i < this.size * this.size; i += 1) {
      const val = clampLogic(this.v[i] ?? 0)
      let col: Rgb
      if (val < 0.33) col = lerpRgb(dark, fx.palette.secondary, val / 0.33)
      else if (val < 0.72) col = lerpRgb(fx.palette.secondary, fx.palette.accent, (val - 0.33) / 0.39)
      else col = lerpRgb(fx.palette.accent, [1, 1, 1], (val - 0.72) / 0.28)
      const o = i * 4
      data[o] = Math.round(clamp01(col[0]) * 255)
      data[o + 1] = Math.round(clamp01(col[1]) * 255)
      data[o + 2] = Math.round(clamp01(col[2]) * 255)
      data[o + 3] = 255
    }
    try {
      offCtx.putImageData(img, 0, 0)
    } catch {
      return
    }
    ctx.imageSmoothingEnabled = true
    ctx.fillStyle = cssColor(dark)
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(offCtx.canvas, 0, 0, w, h)
  }
}

/* ---------------- 7. XY-Oszilloskop (analog) ---------------- */

export class XyOscilloscopeScene extends CanvasSceneBase {
  /** Aktive Datenquelle (es gibt keine Stereo-Analyser im Renderer → Mono-Phase). */
  readonly sourceMode = 'MONO_FALLBACK' as const
  private phase = 0

  constructor() {
    super('xy-oscilloscope', 'XY-Oszilloskop · Lissajous', 'analog')
    // Phosphor-Trail: kein Clear pro Frame (Canvas-Clear würde das Nachleuchten löschen).
    this.clearEachFrame = false
  }

  override resize(width: number, height: number, scale = 1): void {
    super.resize(width, height, scale)
    this.everDrawn = false
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const dtSec = Math.max(0, Math.min(0.05, dt))
    const bpm = audio.bpm && audio.bpm > 0 ? audio.bpm : 120
    this.phase += dtSec * (fx.reducedMotion ? 0.25 : fx.speed) * (bpm / 60) * Math.PI * 2
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    const gentle = fx.gentle || fx.reducedMotion
    // Phosphor-Nachleuchten: Alpha-Decay statt Voll-Clear.
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillStyle = gentle ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.16)'
    ctx.fillRect(0, 0, w, h)
    ctx.globalCompositeOperation = 'source-over'
    if (!this.everDrawn) {
      ctx.fillStyle = '#04060a'
      ctx.fillRect(0, 0, w, h)
      this.everDrawn = true
    }
    const mid = clamp01(audio.mid ?? 0)
    const sideProxy = clamp01(mid * 0.6 + (audio.hatPulse ?? 0) * 0.4)
    const focusR = Math.min(w, h) * (0.3 + 0.06 * mid)
    const vib = clamp01(audio.holdVibrato ?? 0) * fx.holdScale
    const phaseOffset = 0.6 + Math.sin(this.time * 0.4) * 0.9 + vib * Math.sin(this.time * 26) * 0.15
    const morph = 0.5 + 0.5 * Math.sin((audio.barPhase ?? 0) * Math.PI * 2)
    const ratioA = 3 + morph * 2
    const ratioB = 2 + morph * 1
    ctx.save()
    ctx.translate(w / 2, h / 2)
    ctx.shadowColor = cssColor(fx.palette.accent, 0.9)
    ctx.shadowBlur = gentle ? 4 : 16 * fx.pulseCap
    ctx.lineJoin = 'round'
    const points = 260
    ctx.beginPath()
    for (let i = 0; i <= points; i += 1) {
      const ph = this.phase + (i / points) * Math.PI * 2
      const pt = xyMonoPoint(ph, ratioA, ratioB, phaseOffset)
      const px = pt.x * focusR * (0.72 + sideProxy * 0.5)
      const py = pt.y * focusR
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.strokeStyle = cssColor(fx.palette.accent, 0.28)
    ctx.lineWidth = 6
    ctx.stroke()
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.restore()
    ctx.save()
    ctx.font = '600 ' + Math.max(10, Math.min(w, h) * 0.022) + 'px ui-monospace, monospace'
    ctx.textAlign = 'left'
    ctx.fillStyle = 'rgba(255,255,255,0.55)'
    ctx.fillText(this.sourceMode + ' · L(t) × L(t−Δ)', 12, h - 12)
    ctx.restore()
  }

  private everDrawn = false
}

/* ---------------- 8. Rutt-Etra Liniengebirge (analog) ---------------- */

export class RuttEtraScene extends CanvasSceneBase {
  private sampleCanvas: HTMLCanvasElement | null = null
  private luminance: Float32Array | null = null
  private lumSource: HTMLCanvasElement | null = null
  private lumVersion = ''
  private sampleW = 128
  private sampleH = 72
  private kickSpring = new Spring(0)

  constructor() {
    super('rutt-etra-relief', 'Rutt-Etra · Liniengebirge', 'analog')
    this.clearEachFrame = false
  }

  override init(ctx: SceneContext): void {
    super.init(ctx)
    this.sampleCanvas = makeCanvas(this.sampleW, this.sampleH)
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const quarter = audio.bpm && audio.bpm > 0 ? 60000 / audio.bpm : 500
    this.kickSpring.step(clamp01(audio.kickPulse ?? 0) * fx.pulseCap * fx.punchScale, Math.max(0, Math.min(0.05, dt)), beatSpringParams(quarter, 0.8))
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    const gentle = fx.gentle || fx.reducedMotion
    ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.72))
    ctx.fillRect(0, 0, w, h)

    // Luminanz der Quelle (Cover oder interne Bewegt-Grafik) nur bei
    // Quellwechsel/neuer Version auslesen: getImageData kostet ~5 ms/Frame,
    // das statische Cover bleibt so praktisch kostenlos.
    const sampleCanvas = this.sampleCanvas
    if (sampleCanvas) {
      const sctx = sampleCanvas.getContext('2d')
      const source = this.sourceCanvas(fx)
      const version = source?.dataset?.version ?? ''
      const stale = source !== this.lumSource || version !== this.lumVersion
      if (sctx && source && stale) {
        try {
          sctx.drawImage(source, 0, 0, this.sampleW, this.sampleH)
          const img = sctx.getImageData(0, 0, this.sampleW, this.sampleH)
          // Puffer wiederverwenden (keine 36-KB-Allokation pro Frame).
          if (!this.luminance) this.luminance = new Float32Array(this.sampleW * this.sampleH)
          const lumOut = this.luminance
          for (let i = 0; i < lumOut.length; i += 1) {
            const o = i * 4
            lumOut[i] = ((img.data[o] ?? 0) * 0.299 + (img.data[o + 1] ?? 0) * 0.587 + (img.data[o + 2] ?? 0) * 0.114) / 255
          }
          this.lumSource = source
          this.lumVersion = version
        } catch {
          // Quelle nicht lesbar (CORS) → vorhandene Luminanz weiter nutzen.
        }
      }
    }
    const lum = this.luminance

    const centroid = spectrumCentroid(audio.spectrum ?? [])
    // Gitterdichte an der echten Canvas-Auflösung (Qualitätsregler) statt an
    // den logischen CSS-Maßen → niedrige Qualität spart spürbar Linien.
    const physW = this.canvas?.width ?? w
    const physH = this.canvas?.height ?? h
    const rows = Math.max(28, Math.min(84, Math.round(physH / 12)))
    const segs = Math.max(22, Math.min(96, Math.round(physW / 14)))
    const ampBase = Math.min(w, h) * 0.17 * (gentle ? 0.45 : 1)
    const amp = ampBase * (1 + clamp01(this.kickSpring.value) * 0.9)
    const bassHold = clamp01(audio.bassHold ?? 0)
    const topY = h * 0.16
    const spanY = h * 0.74
    ctx.lineJoin = 'round'
    for (let rI = 0; rI < rows; rI += 1) {
      const fv = rows === 1 ? 0 : rI / (rows - 1)
      const y0 = topY + fv * spanY
      ctx.beginPath()
      for (let sI = 0; sI < segs; sI += 1) {
        const fu = segs === 1 ? 0 : sI / (segs - 1)
        let bright = 0.35 + 0.3 * Math.sin(fu * 9 + this.time * 0.7 + fv * 5) * (0.4 + bassHold)
        if (lum) {
          const sx = Math.min(this.sampleW - 1, Math.max(0, Math.floor(fu * this.sampleW)))
          const sy = Math.min(this.sampleH - 1, Math.max(0, Math.floor(fv * this.sampleH)))
          bright = lum[sy * this.sampleW + sx] ?? bright
        }
        const wave = 1 + 0.22 * bassHold * Math.sin(fu * 14 - this.time * 2.2)
        const z = clamp01(bright) * wave
        const px = fu * w + z * (centroid - 0.5) * w * 0.08
        const py = y0 - z * amp * (0.35 + 0.65 * fv)
        if (sI === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.strokeStyle = cssColor(lerpRgb(fx.palette.secondary, fx.palette.accent, fv), 0.16 + 0.6 * fv * fx.intensity)
      ctx.lineWidth = 1 + fv * 1.4
      ctx.stroke()
    }
  }
}

/* ---------------- 9. Halftone / Pop-Art (analog) ---------------- */

/** Gemeinsame Halftone-Zeichnung: 3 gedrehte Raster (15°/45°/75°), Radius ∝ Kanal-Umkehr. */
export function drawHalftoneLayers(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sampler: (u: number, v: number) => [number, number, number] | null,
  opts: { cell: number; pump: number; alpha: number; colors: [Rgb, Rgb, Rgb] }
): void {
  const layers = [
    { angle: (15 * Math.PI) / 180, channel: 0, color: opts.colors[0] },
    { angle: (45 * Math.PI) / 180, channel: 1, color: opts.colors[1] },
    { angle: (75 * Math.PI) / 180, channel: 2, color: opts.colors[2] }
  ]
  const diag = Math.hypot(w, h)
  for (const layer of layers) {
    const cos = Math.cos(layer.angle)
    const sin = Math.sin(layer.angle)
    ctx.fillStyle = cssColor(layer.color, opts.alpha)
    // Alle Punkte einer Farbe in EINEM Pfad sammeln und einmal füllen:
    // statt ~20.000 fill()-Aufrufen pro Frame nur noch 3 (große Ersparnis).
    ctx.beginPath()
    for (let gy = -diag / 2; gy < diag / 2; gy += opts.cell) {
      for (let gx = -diag / 2; gx < diag / 2; gx += opts.cell) {
        const rx = gx * cos - gy * sin + w / 2
        const ry = gx * sin + gy * cos + h / 2
        if (rx < -opts.cell || ry < -opts.cell || rx > w + opts.cell || ry > h + opts.cell) continue
        const sample = sampler(rx / w, ry / h)
        if (!sample) continue
        const ink = 1 - clamp01(sample[layer.channel] ?? 0)
        const radius = ink * opts.cell * 0.62 * opts.pump
        if (radius < 0.5) continue
        const cx = rx + (layer.channel - 1) * opts.cell * 0.12
        ctx.moveTo(cx + radius, ry)
        ctx.arc(cx, ry, radius, 0, Math.PI * 2)
      }
    }
    ctx.fill()
  }
}

type ColorSampler = (u: number, v: number) => [number, number, number] | null

/**
 * Wiederverwendbare Pixel-Abtastung einer Canvas-Quelle. `getImageData`
 * ist teuer (GPU-Readback, ~5 ms pro Aufruf) – deshalb wird nur neu
 * gelesen, wenn sich die Quelle/Version ändert (Cover statisch, interne
 * Grafik max. 12×/s) und optional nur jedes n-te Frame (Post-Pass).
 */
class SampledImage {
  private canvas: HTMLCanvasElement | null = null
  private data: Uint8ClampedArray | null = null
  private sampler: ColorSampler | null = null
  private source: HTMLCanvasElement | null = null
  private version = ''
  private frame = 0

  private readonly w: number
  private readonly h: number
  private readonly refreshEvery: number

  constructor(w: number, h: number, refreshEvery = 1) {
    this.w = w
    this.h = h
    this.refreshEvery = refreshEvery
  }

  get(source: HTMLCanvasElement): ColorSampler | null {
    if (typeof document === 'undefined') return null
    const version = source.dataset?.version ?? ''
    this.frame += 1
    const same = source === this.source && version === this.version
    const due = !this.data || !same || (this.refreshEvery > 1 && this.frame % this.refreshEvery === 0)
    if (due) {
      try {
        if (!this.canvas) {
          this.canvas = document.createElement('canvas')
          this.canvas.width = this.w
          this.canvas.height = this.h
        }
        const ctx = this.canvas.getContext('2d')
        if (!ctx) return null
        ctx.drawImage(source, 0, 0, this.w, this.h)
        this.data = ctx.getImageData(0, 0, this.w, this.h).data
        this.source = source
        this.version = version
        this.sampler = null
      } catch {
        // CORS/nicht lesbar → alte Daten behalten (oder null).
        if (!this.data) return null
      }
    }
    if (!this.sampler && this.data) {
      const data = this.data
      const { w, h } = this
      const out: [number, number, number] = [0, 0, 0]
      this.sampler = (u, v) => {
        const sx = Math.min(w - 1, Math.max(0, Math.floor(clamp01(u) * w)))
        const sy = Math.min(h - 1, Math.max(0, Math.floor(clamp01(v) * h)))
        const o = (sy * w + sx) * 4
        out[0] = (data[o] ?? 0) / 255
        out[1] = (data[o + 1] ?? 0) / 255
        out[2] = (data[o + 2] ?? 0) / 255
        return out
      }
    }
    return this.sampler
  }
}

export class HalftoneScene extends CanvasSceneBase {
  private samplerCache = new SampledImage(176, 99)
  private kickSpring = new Spring(0)
  private snapSpring = new Spring(0)

  constructor() {
    super('halftone-popart', 'Halftone · Pop-Art', 'analog')
    this.clearEachFrame = false
    // Rasterpunkte vertragen leichte Kantenglättung: 0.75× entlastet die Füllrate.
    this.renderScaleFactor = 0.75
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const quarter = audio.bpm && audio.bpm > 0 ? 60000 / audio.bpm : 500
    const params = beatSpringParams(quarter, 0.5)
    const dtSec = Math.max(0, Math.min(0.05, dt))
    this.kickSpring.step(clamp01(audio.kickPulse ?? 0) * fx.pulseCap * fx.punchScale, dtSec, params)
    const accentTarget =
      clamp01(audio.snareAccentPulse ?? 0) * fx.pulseCap * (fx.gentle || fx.reducedMotion ? 0.15 : 1)
    this.snapSpring.step(accentTarget, dtSec, { stiffness: 160, damping: 12 })
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0.08, 0.08, 0.1], 0.65))
    ctx.fillRect(0, 0, w, h)
    const source = this.sourceCanvas(fx)
    if (!source) return
    const sampler = this.samplerCache.get(source)
    if (!sampler) return
    // Effektive Pixelskala (Qualität × Szenen-Renderfaktor): bei niedriger
    // Qualität größere Rasterpunkte → konstant wenige Punkte pro Frame.
    const effScale = this.scaleF * this.renderScaleFactor
    const cellBase = Math.max(7, Math.min(18, Math.min(w, h) / 64))
    const cell = cellBase * (effScale < 0.55 ? 1.55 : effScale < 0.7 ? 1.3 : 1)
    const pump = 1 + clamp01(this.kickSpring.value) * 0.45 + clamp01(audio.hatPulse ?? 0) * 0.12
    const shift = clamp01(this.snapSpring.value) * cell * 0.35
    ctx.save()
    ctx.translate(shift, shift * 0.4)
    drawHalftoneLayers(ctx, w, h, sampler, {
      cell,
      pump,
      alpha: 0.88 * fx.intensity,
      colors: [fx.palette.primary, fx.palette.accent, fx.palette.secondary]
    })
    ctx.restore()
  }
}

/**
 * Halftone-Post-Pass für die Stage-Overlays: zeichnet die
 * Rasterpunkte einer Quell-Canvas (interne Szene/Cover) mit
 * einstellbarer Stärke über das Bild. Rein Browser-seitig.
 */
// Post-Pass: Abtastung nur alle 4 Frames neu lesen (getImageData ist teuer,
// 100 ms Latenz der Rasterpunkte sind visuell unsichtbar).
let postSamplerCache: SampledImage | null = null

export function drawHalftonePost(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  w: number,
  h: number,
  strength: number,
  colors: [Rgb, Rgb, Rgb]
): void {
  if (typeof document === 'undefined') return
  if (!postSamplerCache) postSamplerCache = new SampledImage(160, 90, 4)
  const sampler = postSamplerCache.get(source)
  if (!sampler) return
  const cell = Math.max(8, Math.min(18, Math.min(w, h) / 60))
  drawHalftoneLayers(ctx, w, h, sampler, { cell, pump: 1, alpha: clamp01(strength) * 0.9, colors })
}

/* ---------------- 10. Slit-Scan Zeitverzerrung (cover-media) ---------------- */

const SLIT_SLOTS = 20

export class SlitScanScene extends CanvasSceneBase {
  private slots: HTMLCanvasElement[] = []
  private ring = new RingBuffer<number>(SLIT_SLOTS)
  private writeSlot = 0
  private slotW = 176
  private slotH = 99
  private orientation: 'vertical' | 'horizontal' = 'vertical'
  private lastBarIndex = -1
  private captureFrame = 0

  constructor() {
    super('slit-scan', 'Slit-Scan · Zeitverzerrung', 'cover-media')
    this.clearEachFrame = false
    this.renderScaleFactor = 0.75
  }

  override init(ctx: SceneContext): void {
    super.init(ctx)
    if (typeof document !== 'undefined') {
      this.slots = []
      for (let i = 0; i < SLIT_SLOTS; i += 1) {
        const c = makeCanvas(this.slotW, this.slotH)
        if (c) this.slots.push(c)
      }
    }
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    // Ausrichtung darf nur an Taktgrenzen (BAR-1) umschalten.
    if (audio.isDownbeat && audio.barIndex !== this.lastBarIndex) {
      this.lastBarIndex = audio.barIndex
      if ((audio.snarePulse ?? 0) > 0.35 || (audio.snareAccentPulse ?? 0) > 0.25) {
        this.orientation = this.orientation === 'vertical' ? 'horizontal' : 'vertical'
      }
    }
    // Ringbuffer füllen (bei verstecktem Tab pausiert die Stage ohnehin).
    const hidden = typeof document !== 'undefined' && document.hidden
    if (!hidden && this.slots.length > 0) {
      this.captureFrame += 1
      if (this.captureFrame % 2 === 0) {
        const source = this.sourceCanvas(fx)
        const slot = this.slots[this.writeSlot]
        const sctx = slot?.getContext('2d')
        if (source && slot && sctx) {
          try {
            sctx.drawImage(source, 0, 0, this.slotW, this.slotH)
            this.ring.push(this.writeSlot)
            this.writeSlot = (this.writeSlot + 1) % this.slots.length
          } catch {
            // Quelle nicht lesbar (CORS) – interne Quelle greift in sourceCanvas.
          }
        }
      }
    }
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.7))
    ctx.fillRect(0, 0, w, h)
    const beatPhase = audio.beatPhase ?? 0
    const macro = clamp01(audio.macroEnergy ?? 0)
    const kick = clamp01(audio.kickPulse ?? 0) * fx.pulseCap
    const n = SLIT_SLOTS
    for (let i = 0; i < n; i += 1) {
      const slotIdx = this.ring.getFromNewest(i)
      const slot = slotIdx !== undefined ? this.slots[slotIdx] : undefined
      if (!slot) continue
      const wave = Math.sin(i * 0.7 - beatPhase * Math.PI * 4) * (3 + 9 * macro) + Math.sin(i * 0.45 - beatPhase * 9) * 7 * kick
      if (this.orientation === 'vertical') {
        const srcW = this.slotW / n
        const destX = (i * w) / n + wave * 0.4
        ctx.drawImage(slot, i * srcW, 0, srcW, this.slotH, destX, 0, w / n + 1.5, h)
      } else {
        const srcH = this.slotH / n
        const destY = (i * h) / n + wave * 0.4
        ctx.drawImage(slot, 0, i * srcH, this.slotW, srcH, 0, destY, w, h / n + 1.5)
      }
    }
    // Nahtstellen-Glühen an den Streifengrenzen (dezente Linien).
    ctx.fillStyle = 'rgba(255,255,255,0.05)'
    if (this.orientation === 'vertical') {
      for (let i = 1; i < n; i += 1) ctx.fillRect((i * w) / n, 0, 1, h)
    } else {
      for (let i = 1; i < n; i += 1) ctx.fillRect(0, (i * h) / n, w, 1)
    }
  }
}

/* ---------------- 11. Cover-Kachel-Welle (cover-media) ---------------- */

export class CoverTileWaveScene extends CanvasSceneBase {
  private wave: CoverTileWave | null = null
  private cols = 12
  private rows = 7
  private lastBeatCount = -1

  constructor() {
    super('cover-tile-wave', 'Cover-Kachel-Welle', 'cover-media')
    this.clearEachFrame = false
  }

  override resize(width: number, height: number, scale = 1): void {
    super.resize(width, height, scale)
    const cols = Math.max(8, Math.min(16, Math.round(width / 120)))
    const rows = Math.max(5, Math.min(9, Math.round(height / 120)))
    if (cols !== this.cols || rows !== this.rows || !this.wave) {
      this.cols = cols
      this.rows = rows
      this.wave = new CoverTileWave(cols, rows)
    }
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    if (!this.wave) this.wave = new CoverTileWave(this.cols, this.rows)
    const gentle = fx.gentle || fx.reducedMotion ? 0.35 : 1
    if (audio.beat && audio.beatCount !== this.lastBeatCount) {
      this.lastBeatCount = audio.beatCount
      const strength = (0.55 + clamp01(audio.impactPulse ?? audio.impact ?? 0)) * fx.punchScale * gentle
      this.wave.kickFromDirection(waveDirectionForBar(audio.barIndex ?? 0), strength)
    }
    const dtSec = Math.max(0, Math.min(0.05, dt))
    this.wave.step(dtSec / 2)
    this.wave.step(dtSec / 2)
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio || !this.wave) return
    const wave = this.wave
    ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.65))
    ctx.fillRect(0, 0, w, h)
    const source = this.sourceCanvas(fx)
    const tw = w / this.cols
    const th = h / this.rows
    const bassHold = clamp01(audio.bassHold ?? 0)
    const hat = clamp01(audio.hatPulse ?? 0)
    const quad = (x: number, y: number, lift: number, skew: number): void => {
      ctx.beginPath()
      ctx.moveTo(x + skew, y + lift)
      ctx.lineTo(x + tw + skew, y + lift)
      ctx.lineTo(x + tw, y + th)
      ctx.lineTo(x, y + th)
      ctx.closePath()
    }
    // Schlagschatten-Pass.
    ctx.fillStyle = 'rgba(0,0,0,0.28)'
    for (let rI = 0; rI < this.rows; rI += 1) {
      for (let cI = 0; cI < this.cols; cI += 1) {
        const lift = -wave.heightAt(cI, rI) * th * 0.42 - bassHold * th * 0.1
        quad(cI * tw, rI * th + th * 0.1, lift, wave.velocityAt(cI, rI) * tw * 0.06)
        ctx.fill()
      }
    }
    for (let rI = 0; rI < this.rows; rI += 1) {
      for (let cI = 0; cI < this.cols; cI += 1) {
        const x = cI * tw
        const y = rI * th
        const hgt = wave.heightAt(cI, rI)
        const vel = wave.velocityAt(cI, rI)
        const lift = -hgt * th * 0.42 - bassHold * th * 0.1
        const skew = vel * tw * 0.08
        ctx.save()
        quad(x, y, lift, skew)
        ctx.clip()
        if (source && source.width > 0) {
          const sx = (x / w) * source.width
          const sy = (y / h) * source.height
          const sw = source.width / this.cols
          const sh = source.height / this.rows
          ctx.drawImage(source, sx, sy, sw, sh, x + skew, y + lift, tw, th)
        } else {
          ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, fx.palette.accent, hash01(cI * 3.1 + rI * 7.7)))
          ctx.fillRect(x + skew, y + lift, tw, th)
        }
        ctx.restore()
        ctx.beginPath()
        ctx.moveTo(x + skew, y + lift)
        ctx.lineTo(x + tw + skew, y + lift)
        ctx.lineTo(x + tw, y + th)
        ctx.lineTo(x, y + th)
        ctx.closePath()
        ctx.strokeStyle = 'rgba(255,255,255,0.13)'
        ctx.lineWidth = 1
        ctx.stroke()
        if (hat > 0.35 && Math.abs(vel) > 0.55) {
          ctx.beginPath()
          ctx.moveTo(x + skew, y + lift)
          ctx.lineTo(x + tw + skew, y + lift)
          ctx.strokeStyle = 'rgba(255,255,255,' + (0.55 * hat * fx.pulseCap).toFixed(3) + ')'
          ctx.lineWidth = 2
          ctx.stroke()
        }
      }
    }
  }
}

/* ---------------- 12. FFT-Terrain-Überflug (generative-world) ---------------- */

const TERRAIN_COLS = 48
const TERRAIN_ROWS = 48

export class FftTerrainScene extends CanvasSceneBase {
  private ring = new RingBuffer<number[]>(TERRAIN_ROWS)
  /** Kontinuierliche Scroll-Position in Zeilen (für flüssige Bewegung). */
  private scrollPos = 0
  private lastPushed = 0
  private skyGrad: CanvasGradient | null = null
  private skyGradKey = ''
  private sunGrad: CanvasGradient | null = null
  private sunGradKey = ''

  constructor() {
    super('fft-terrain-flyover', 'FFT-Terrain · Überflug', 'generative-world')
    this.clearEachFrame = false
    this.renderScaleFactor = 0.78
    const flat = terrainRow([], TERRAIN_COLS)
    for (let i = 0; i < TERRAIN_ROWS; i += 1) this.ring.push([...flat])
  }

  private pushRow(audio: AudioState): void {
    const row = terrainRow(audio.spectrum ?? [], TERRAIN_COLS)
    const bassBoost = 1 + clamp01(audio.bassHold ?? 0) * 0.7
    const macro = clamp01(audio.macroEnergy ?? 0)
    for (let i = 0; i < row.length; i += 1) {
      let v = row[i] ?? 0
      if (i < 12) v *= bassBoost
      v += macro * 0.08 * Math.sin(i * 0.8 - (audio.barIndex ?? 0) * 1.3)
      row[i] = clamp01(v)
    }
    this.ring.push(row)
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const dtSec = Math.max(0, Math.min(0.05, dt))
    const rowsPerSec = terrainScrollSpeed(
      audio.bpm,
      audio.macroEnergy ?? 0,
      audio.songState === 'quiet',
      fx.reducedMotion,
      fx.speed
    )
    this.scrollPos += dtSec * rowsPerSec
    const whole = Math.floor(this.scrollPos)
    while (this.lastPushed < whole) {
      this.pushRow(audio)
      this.lastPushed += 1
    }
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    const horizonY = h * 0.62
    // Palette in den Cache-Schlüssel: Songwechsel färbt Himmel/Sonne neu.
    const palKey = paletteCacheKey(fx.palette)
    const skyKey = Math.round(horizonY) + '|' + palKey
    if (!this.skyGrad || this.skyGradKey !== skyKey) {
      this.skyGradKey = skyKey
      const sky = ctx.createLinearGradient(0, 0, 0, horizonY)
      sky.addColorStop(0, cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.45)))
      sky.addColorStop(0.7, cssColor(lerpRgb(fx.palette.secondary, [0, 0, 0], 0.15)))
      sky.addColorStop(1, cssColor(fx.palette.accent, 0.95))
      this.skyGrad = sky
    }
    ctx.fillStyle = this.skyGrad
    ctx.fillRect(0, 0, w, horizonY)
    ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.62))
    ctx.fillRect(0, horizonY, w, h - horizonY)

    // Sonne aus dem Cover-Gradienten hinter dem Horizont (gecacht).
    const sunR = Math.min(w, h) * 0.24
    const sunKey = Math.round(sunR) + '|' + Math.round(horizonY) + '|' + palKey
    if (!this.sunGrad || this.sunGradKey !== sunKey) {
      this.sunGradKey = sunKey
      const sunGrad = ctx.createLinearGradient(0, horizonY - sunR, 0, horizonY + sunR)
      sunGrad.addColorStop(0, cssColor(fx.palette.accent))
      sunGrad.addColorStop(1, cssColor(fx.palette.secondary))
      this.sunGrad = sunGrad
    }
    ctx.beginPath()
    ctx.arc(w / 2, horizonY, sunR, 0, Math.PI * 2)
    ctx.fillStyle = this.sunGrad
    ctx.fill()
    ctx.fillStyle = cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.45), 0.9)
    for (let i = 0; i < 3; i += 1) {
      ctx.fillRect(w / 2 - sunR, horizonY + sunR * (0.25 + i * 0.22), sunR * 2, 3 + i * 4)
    }

    const frac = this.scrollPos - Math.floor(this.scrollPos)
    const rowCount = this.ring.length
    const downbeatGlow = audio.isDownbeat ? clamp01(audio.downbeatPulse ?? 0) : 0
    // Qualitätsabhängige Gitterdichte (niedrige Stufe: gröbere Spalten/Zeilen).
    const detail = terrainDetail(this.scaleF)
    const cols: number[] = []
    for (let c = 0; c < TERRAIN_COLS; c += detail.colStep) cols.push(c)
    if (cols[cols.length - 1] !== TERRAIN_COLS - 1) cols.push(TERRAIN_COLS - 1)
    for (let idx = rowCount - 1; idx >= 0; idx -= 1) {
      const f = rowCount <= 1 ? 1 : 1 - idx / (rowCount - 1)
      // Ferne Zeilen ausdünnen (spart Strokes nahe dem Horizont).
      if (f < 0.3 && idx % 2 === 1) continue
      if (detail.rowSkip > 0 && f < 0.55 && idx % (detail.rowSkip + 1) === 1) continue
      const yBase = horizonY + (h - horizonY) * Math.pow(f, 1.75)
      const spread = 0.3 + 0.85 * f
      const maxH = (h - horizonY) * (0.14 + 0.5 * f)
      // Kontinuierlich zwischen zwei Ring-Zeilen interpolieren.
      const sampleIdx = idx + frac
      const rowA = this.ring.getFromNewest(Math.floor(sampleIdx))
      const rowB = this.ring.getFromNewest(Math.floor(sampleIdx) + 1) ?? rowA
      if (!rowA) continue
      ctx.beginPath()
      for (let ci = 0; ci < cols.length; ci += 1) {
        const c = cols[ci] ?? 0
        const va = rowA[c] ?? 0
        const vb = rowB ? (rowB[c] ?? 0) : va
        const hv = va + (vb - va) * frac
        const px = w / 2 + (c / (TERRAIN_COLS - 1) - 0.5) * w * spread * 1.2
        const py = yBase - hv * maxH * (0.35 + 0.65 * f)
        if (ci === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      const col = lerpRgb(fx.palette.secondary, fx.palette.accent, f)
      ctx.strokeStyle = cssColor(col, 0.34 + 0.66 * f)
      ctx.lineWidth = 1.2 + 2.2 * f
      ctx.stroke()
      if (idx < 4) {
        ctx.lineTo(w / 2 + w * 0.6 * spread, h)
        ctx.lineTo(w / 2 - w * 0.6 * spread, h)
        ctx.closePath()
        ctx.fillStyle = 'rgba(5,2,20,0.16)'
        ctx.fill()
      }
    }
    // BAR-1-Quermarkierung am Vordergrund.
    if (downbeatGlow > 0.05) {
      ctx.fillStyle = 'rgba(255,255,255,' + (0.4 * downbeatGlow).toFixed(3) + ')'
      ctx.fillRect(0, h * 0.97, w, 2)
    }
    // Lead-Hold wärmt den Horizont-Nebel.
    const leadHold = clamp01(audio.leadHold ?? 0) * fx.holdScale
    if (leadHold > 0.03) {
      const fog = ctx.createLinearGradient(0, horizonY - 8, 0, horizonY + 42)
      fog.addColorStop(0, 'rgba(0,0,0,0)')
      fog.addColorStop(0.5, cssColor(fx.palette.accent, 0.16 * leadHold + 0.06 * clamp01(audio.holdPitchNorm ?? 0) * leadHold))
      fog.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = fog
      ctx.fillRect(0, horizonY - 8, w, 50)
    }
  }
}

/* ---------------- 13. Typo-Echo (typo) ---------------- */

export type TypoEchoState = { word: string; fade: number }

/**
 * Zeichnet das Echo-Wort (für Szene und Stage-Overlay gemeinsam).
 * Deckkraft wird vom Aufrufer gedeckelt (Settings) und hier zusätzlich
 * mit Intensität/Gentle skaliert – stets weit unter den echten Lyrics.
 */
export function drawTypoEcho(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  word: string,
  fade: number,
  audio: AudioState,
  fx: SceneFx,
  opacity: number
): void {
  if (!word) return
  const minDim = Math.min(w, h)
  const t = fx.timeSec
  const driftAmp = minDim * 0.1
  const driftX = (audio.flowX ?? 1) * Math.sin(t * 0.13) * driftAmp
  const driftY = (audio.flowY ?? 0) * Math.cos(t * 0.09) * driftAmp
  const leadHold = clamp01(audio.leadHold ?? 0) * fx.holdScale
  const kickScale = 1 + 0.03 * clamp01(audio.kickPulse ?? 0) * fx.pulseCap * fx.punchScale
  let size = minDim * 0.36 * kickScale
  ctx.save()
  ctx.translate(w / 2 + driftX, h * 0.54 + driftY)
  ctx.rotate((audio.flowAngle ?? 0) * 0.12 + Math.sin(t * 0.05) * 0.02)
  ctx.scale(kickScale, kickScale)
  ctx.font = '900 ' + size + 'px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  try {
    const measured = ctx.measureText(word).width
    if (measured > w * 1.25 && measured > 0) {
      size *= (w * 1.25) / measured
      ctx.font = '900 ' + size + 'px system-ui, sans-serif'
    }
  } catch {
    // measureText optional – Größe bleibt.
  }
  const canvas2d = ctx as unknown as { letterSpacing?: string }
  try {
    canvas2d.letterSpacing = (0.02 + leadHold * 0.16).toFixed(3) + 'em'
  } catch {
    // ignorieren
  }
  const alpha = clamp01(opacity) * clamp01(fade) * (0.35 + 0.65 * fx.intensity) * (fx.gentle ? 0.7 : 1)
  if (leadHold > 0.03) {
    ctx.shadowColor = cssColor(fx.palette.accent, 0.7)
    ctx.shadowBlur = 26 * leadHold * fx.pulseCap
  }
  ctx.fillStyle = cssColor(fx.palette.accent, 0.55 * alpha + 0.25 * leadHold * alpha)
  ctx.fillText(word, 0, 0)
  // Zweite, leicht versetzte Kontur gibt dem Wort Tiefe (ebenfalls gedeckelt).
  ctx.fillStyle = cssColor(fx.palette.secondary, 0.22 * alpha)
  ctx.fillText(word, size * 0.012, size * 0.012)
  ctx.shadowBlur = 0
  try {
    canvas2d.letterSpacing = '0px'
  } catch {
    // ignorieren
  }
  ctx.restore()
}

export class TypoEchoScene extends CanvasSceneBase {
  state: TypoEchoState = { word: '', fade: 0 }

  constructor() {
    super('typo-echo', 'Typo-Echo', 'typo')
    this.clearEachFrame = false
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const desired = extractTypoWord(fx.typoText ?? '', fx.trackLabel ?? '')
    if (desired !== this.state.word) {
      this.state.word = desired
      this.state.fade = 0
    }
    const dtSec = Math.max(0, Math.min(0.05, dt))
    this.state.fade = expApproach(this.state.fade, 1, dtSec * (fx.reducedMotion ? 0.4 : 1), 0.18)
  }

  protected draw(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    const grad = ctx.createLinearGradient(0, 0, 0, h)
    grad.addColorStop(0, cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.72)))
    grad.addColorStop(1, cssColor(lerpRgb(fx.palette.secondary, [0, 0, 0], 0.78)))
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = cssColor(fx.palette.accent, 0.05 + 0.05 * clamp01(audio.energy ?? 0))
    ctx.beginPath()
    ctx.arc(w / 2, h * 0.54, Math.min(w, h) * 0.46, 0, Math.PI * 2)
    ctx.fill()
    drawTypoEcho(ctx, w, h, this.state.word, this.state.fade, audio, fx, 0.8)
  }
}

export { clampLogic }
