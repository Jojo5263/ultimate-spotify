import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import { cssColor, lerpRgb, type Rgb } from './palette.ts'
import { expApproach } from './physics.ts'
import type { SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * Pyramide mit all-sehendem Auge – gemeinsame Basis der Szenen
 * „Illuminati“ (ernst, gold/dunkel) und „MLG“ (Neon-Glitch, s. mlgScene.ts).
 * Rein prozedural gezeichnet, deterministisch (Hash-Seeds statt Zufall),
 * Audio-Mapping „1 Signal = 1 Job“: Kick/Bass → Pulsieren/Atmen,
 * Snare-Akzent → Glitch-Slices (nur MLG), Hat → RGB-Jitter,
 * Drop → Dreh-Impuls (+ Sonnenbrille nur MLG), Holds → Aura ums Auge.
 * Flash-Schutz über fx.pulseCap/gentle, Reduced Motion drosselt alles.
 */

export type TriangleEyeStyle = {
  id: string
  name: string
  category: VisualScene['category']
  /** RGB-Split-Stärke (Illuminati dezent, MLG voll). */
  splitStrength: number
  /** Horizontale Glitch-Slices beim Snare-Akzent (nur MLG). */
  glitchSlices: boolean
  /** Sonnenbrille auf dem Auge beim Drop (nur MLG). */
  shades: boolean
  /** Gebündeltes Pyramiden-Bild (Meme-Vorlage) statt prozeduraler Pyramide. */
  texture?: boolean
  /** Synthwave-Umgebung: Sonnenuntergangs-Himmel, gestreifte Sonne, Neon-Gitterboden. */
  synthwave?: boolean
  /** Hintergrund-Partikel: ruhiger Staub oder MLG-Blasen. */
  particles: 'dust' | 'bubbles'
  sparkleCount: number
  sparkleNeon: boolean
  /** Gold-Anteil im Pyramidenkörper (Illuminati höher = goldener). */
  goldMix: number
  rayAlpha: number
  ringSpeed: number
  glyphNeon: boolean
  label: {
    text: string
    sub?: string
    weight: string
    family: string
    sizeFactor: number
    rgbCopies: boolean
    letterSpacing?: string
    position?: 'bottom' | 'top-left'
    color?: 'accent' | 'white'
  }
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

const BUBBLE_COUNT = 26
const DUST_COUNT = 42
const GLYPH_COUNT = 12
const NEON = [
  (a: number) => 'rgba(255,45,120,' + a + ')',
  (a: number) => 'rgba(0,255,170,' + a + ')',
  (a: number) => 'rgba(40,160,255,' + a + ')',
  (a: number) => 'rgba(255,230,0,' + a + ')'
]

export class TriangleEyeScene implements VisualScene {
  readonly id: string
  readonly name: string
  readonly category: VisualScene['category']
  protected readonly style: TriangleEyeStyle

  private canvas: HTMLCanvasElement | null = null
  private logicalW = 2
  private logicalH = 2
  private time = 0
  private shades = 0
  private lastFx: SceneFx | null = null
  private lastAudio: AudioState | null = null
  private pyramidImg: HTMLImageElement | null = null
  private pyramidLoadStarted = false

  /** Meme-Pyramide einmalig laden (nur Browser; Node-Tests überspringen den Import). */
  private ensurePyramidImage(): void {
    if (!this.style.texture || this.pyramidImg || this.pyramidLoadStarted) return
    if (typeof Image === 'undefined') return
    this.pyramidLoadStarted = true
    void import('./assets/illuminati-pyramid.png')
      .then((mod) => {
        const url = (mod as { default: string }).default
        const img = new Image()
        img.onload = () => {
          this.pyramidImg = img
        }
        img.src = url
      })
      .catch(() => {})
  }

  constructor(style: TriangleEyeStyle) {
    this.style = style
    this.id = style.id
    this.name = style.name
    this.category = style.category
  }

  init(ctx: SceneContext): void {
    this.canvas = ctx.figuresCanvas
  }

  resize(width: number, height: number, _scale = 1): void {
    void _scale
    this.logicalW = Math.max(2, width)
    this.logicalH = Math.max(2, height)
  }

  update(dt: number, audio: AudioState, fx: SceneFx): void {
    this.lastAudio = audio
    this.lastFx = fx
    const dtSec = Math.max(0, Math.min(0.1, dt))
    const speedScale = fx.reducedMotion ? 0.25 : fx.speed
    this.time += dtSec * speedScale
    // Sonnenbrille: beim Drop (und kurz beim Snare-Akzent) setzt sie auf.
    const shadesTarget = this.style.shades
      ? clamp01((audio.dropPulse ?? 0) * 1.5 + (audio.snareAccentPulse ?? 0))
      : 0
    this.shades = expApproach(this.shades, shadesTarget, dtSec, 0.12)
  }

  render(): void {
    const canvas = this.canvas
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!canvas || !fx || !audio) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const st = this.style
    const dpr = canvas.width / Math.max(1, this.logicalW)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.scale(dpr, dpr)
    this.ensurePyramidImage()
    const texImg =
      st.texture && this.pyramidImg && this.pyramidImg.complete && this.pyramidImg.naturalWidth > 0
        ? this.pyramidImg
        : null

    const w = this.logicalW
    const h = this.logicalH
    const cx = w / 2
    const cy = st.synthwave ? h * 0.575 : h * 0.52
    const accentCol: Rgb = st.synthwave ? [1, 0.18, 0.53] : fx.palette.accent
    const secondaryCol: Rgb = st.synthwave ? [0.1, 0.85, 1] : fx.palette.secondary
    const t = this.time
    const gentle = fx.gentle || fx.reducedMotion
    const cap = fx.pulseCap
    const concertBoost = fx.concert ? 1.5 : 1

    const kick = clamp01(audio.kickPulse ?? 0) * cap
    const bassEnv = clamp01(audio.bass ?? 0)
    const hat = clamp01(audio.hatPulse ?? 0)
    const drop = clamp01(audio.dropPulse ?? 0)
    const holdAmt = (audio.isHolding ? clamp01(audio.holdIntensity ?? 0) : 0) * fx.holdScale

    const drift = fx.reducedMotion ? 0.25 : 1
    if (st.synthwave) {
      // ===== Synthwave-Umgebung: Himmel, Streifen-Sonne, Berge, Gitterboden =====
      const horizonY = h * 0.64
      const sky = ctx.createLinearGradient(0, 0, 0, horizonY)
      sky.addColorStop(0, '#05001a')
      sky.addColorStop(0.45, '#2b0754')
      sky.addColorStop(0.8, '#711c91')
      sky.addColorStop(1, '#ff2e88')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, w, horizonY)
      ctx.fillStyle = '#0d0221'
      ctx.fillRect(0, horizonY, w, h - horizonY)
      // Sterne im oberen Himmel (deterministisch funkelnd)
      for (let i = 0; i < 70; i += 1) {
        const sx = hash01(i * 17.3) * w
        const sy = hash01(i * 23.7) * horizonY * 0.55
        const tw = 0.5 + 0.5 * Math.sin(t * (1 + hash01(i * 3)) + i * 1.61)
        ctx.fillStyle = 'rgba(255,255,255,' + (0.25 + 0.55 * tw).toFixed(3) + ')'
        ctx.fillRect(sx, sy, 2, 2)
      }
      // Synthwave-Sonne: zeilenweise gezeichnet, untere Hälfte gestreift
      const sunR = Math.min(w, h) * 0.34 * (1 + 0.03 * bassEnv + 0.04 * kick * fx.punchScale)
      const sunTop: Rgb = [1, 0.85, 0.1]
      const sunBot: Rgb = [1, 0.18, 0.46]
      const sunRows = 90
      const rowH = (sunR * 2) / sunRows
      for (let row = 0; row < sunRows; row += 1) {
        const f = row / (sunRows - 1)
        const ry = horizonY - sunR + f * sunR * 2
        const dy = ry - horizonY
        if (Math.abs(dy) >= sunR) continue
        if (dy > 0) {
          const band = Math.floor((dy / sunR) * 7)
          const frac = ((dy / sunR) * 7) % 1
          if (frac < 0.22 + band * 0.09) continue
        }
        const chord = Math.sqrt(Math.max(0, sunR * sunR - dy * dy))
        ctx.fillStyle = cssColor(lerpRgb(sunTop, sunBot, f), 0.95)
        ctx.fillRect(cx - chord, ry, chord * 2, rowH + 1)
      }
      // Horizont-Glühen
      const horizonGlow = ctx.createLinearGradient(0, horizonY - 26, 0, horizonY + 26)
      horizonGlow.addColorStop(0, 'rgba(255,46,136,0)')
      horizonGlow.addColorStop(0.5, 'rgba(255,150,80,0.35)')
      horizonGlow.addColorStop(1, 'rgba(0,229,255,0)')
      ctx.fillStyle = horizonGlow
      ctx.fillRect(0, horizonY - 26, w, 52)
      // Berg-Silhouetten links/rechts (deterministische Gipfel)
      ctx.fillStyle = 'rgba(10,2,32,0.92)'
      const ridge = (fromX: number, toX: number, seedOff: number): void => {
        ctx.beginPath()
        ctx.moveTo(fromX, horizonY)
        const peaks = 9
        for (let i = 0; i <= peaks; i += 1) {
          const rx = fromX + ((toX - fromX) * i) / peaks
          const ph = hash01(seedOff + i * 7.7) * sunR * 0.42
          ctx.lineTo(rx, horizonY - ph)
        }
        ctx.lineTo(toX, horizonY)
        ctx.closePath()
        ctx.fill()
      }
      ridge(0, cx - sunR * 0.55, 31)
      ridge(cx + sunR * 0.55, w, 47)
      // Neon-Gitterboden: Längslinien zum Fluchtpunkt + zum Betrachter laufende Querlinien
      ctx.lineWidth = 1.5
      for (let i = -11; i <= 11; i += 1) {
        ctx.beginPath()
        ctx.moveTo(cx, horizonY)
        ctx.lineTo(cx + i * w * 0.16, h)
        ctx.strokeStyle = 'rgba(255,46,136,0.4)'
        ctx.stroke()
      }
      const gridPhase = (t * 0.22 * drift) % 1
      for (let k = 0; k < 13; k += 1) {
        const pp = (k + gridPhase) / 13
        const gy = horizonY + (h - horizonY) * pp * pp
        ctx.beginPath()
        ctx.moveTo(0, gy)
        ctx.lineTo(w, gy)
        ctx.strokeStyle = cssColor(k % 2 === 0 ? secondaryCol : accentCol, 0.15 + 0.65 * pp)
        ctx.lineWidth = 1 + 2 * pp
        ctx.stroke()
      }
    } else {
    // --- Hintergrund: dunkler Grund + pulsierendes Zentrumsglühen ---
    const bg = cssColor(lerpRgb(fx.palette.primary, [0.01, 0.005, 0.03], 0.82))
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, w, h)
    const glowR = Math.max(w, h) * (0.55 + 0.08 * bassEnv + 0.05 * kick * fx.punchScale)
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowR)
    glow.addColorStop(0, cssColor(accentCol, 0.32 * fx.intensity))
    glow.addColorStop(0.55, cssColor(secondaryCol, 0.12 * fx.intensity))
    glow.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = glow
    ctx.fillRect(0, 0, w, h)

    // --- Rotierende Sonnenstrahlen ---
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(t * (fx.reducedMotion ? 0.008 : 0.045) * st.ringSpeed)
    const rays = 18
    for (let i = 0; i < rays; i += 1) {
      if (i % 2 === 0) continue
      const a0 = (i / rays) * Math.PI * 2
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(Math.cos(a0) * glowR * 1.4, Math.sin(a0) * glowR * 1.4)
      ctx.lineTo(Math.cos(a0 + 0.09) * glowR * 1.4, Math.sin(a0 + 0.09) * glowR * 1.4)
      ctx.closePath()
      ctx.fillStyle = cssColor(i % 4 === 0 ? accentCol : secondaryCol, st.rayAlpha * fx.intensity)
      ctx.fill()
    }
    ctx.restore()

    // --- Hintergrund-Partikel: MLG-Blasen oder ruhiger Staub ---
    if (st.particles === 'bubbles') {
      for (let i = 0; i < BUBBLE_COUNT; i += 1) {
        const s1 = hash01(i * 3 + 1)
        const s2 = hash01(i * 7 + 2)
        const s3 = hash01(i * 13 + 5)
        const speed = (0.02 + s3 * 0.045) * drift
        const y = h - ((s1 * h + t * h * speed) % h)
        const x = s2 * w + Math.sin(t * (0.6 + s3) + i * 1.7) * 14
        const r = 4 + s3 * 16
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.strokeStyle = cssColor(i % 3 === 0 ? accentCol : [1, 1, 1], 0.28)
        ctx.lineWidth = 1.4
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.18, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(255,255,255,0.35)'
        ctx.fill()
      }
    } else {
      for (let i = 0; i < DUST_COUNT; i += 1) {
        const s1 = hash01(i * 3 + 11)
        const s2 = hash01(i * 7 + 12)
        const s3 = hash01(i * 13 + 15)
        const speed = (0.006 + s3 * 0.02) * drift
        const y = h - ((s1 * h + t * h * speed) % h)
        const x = s2 * w + Math.sin(t * 0.5 * drift + i * 2.3) * 8
        const tw = 0.5 + 0.5 * Math.sin(t * (0.8 + s3) + i * 1.9)
        ctx.beginPath()
        ctx.arc(x, y, 1 + s3 * 1.8, 0, Math.PI * 2)
        ctx.fillStyle = cssColor(accentCol, 0.1 + 0.3 * tw * fx.intensity)
        ctx.fill()
      }
    }

    }

    // --- Pyramide mit Auge ---
    const baseR = Math.min(w, h) * (st.synthwave ? 0.44 : 0.36)
    const breathe = 1 + 0.045 * bassEnv + 0.07 * kick * fx.punchScale + 0.1 * drop * cap
    const R = baseR * breathe
    const rot = Math.sin(t * 0.35) * 0.05 + drop * 0.12
    // RGB-Split: bei Hat kurz feiner Jitter (deterministisch quantisiert).
    const jitterStep = Math.floor(t * 13)
    const hatJitter = gentle
      ? 0
      : hat * (hash01(jitterStep * 3.3) - 0.5) * 14 * fx.beamScale * concertBoost * st.splitStrength
    const split = (1.5 + hat * 7) * (gentle ? 0.4 : 1) * concertBoost * st.splitStrength
    const eyeY = cy - R * 0.18

    // Äußere Geometrie-Ringe hinter der Pyramide.
    ctx.save()
    ctx.translate(cx, cy)
    ctx.setLineDash([12, 16])
    ctx.lineDashOffset = -t * 24 * drift * st.ringSpeed
    ctx.beginPath()
    ctx.arc(0, 0, R * 1.28, 0, Math.PI * 2)
    ctx.strokeStyle = cssColor(accentCol, 0.5 * fx.intensity)
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.setLineDash([3, 10])
    ctx.lineDashOffset = t * 18 * drift * st.ringSpeed
    ctx.beginPath()
    ctx.arc(0, 0, R * 1.48, 0, Math.PI * 2)
    ctx.strokeStyle = cssColor(secondaryCol, 0.4 * fx.intensity)
    ctx.stroke()
    ctx.setLineDash([])
    // Ring-Glyphen: kleine Dreiecke/Rauten auf der Umlaufbahn.
    for (let i = 0; i < GLYPH_COUNT; i += 1) {
      const a = (i / GLYPH_COUNT) * Math.PI * 2 + t * 0.12 * drift * st.ringSpeed
      const gx = Math.cos(a) * R * 1.38
      const gy = Math.sin(a) * R * 1.38
      ctx.save()
      ctx.translate(gx, gy)
      ctx.rotate(a + Math.PI / 2)
      ctx.beginPath()
      const gs = 5 + hash01(i * 9.1) * 5
      if (i % 2 === 0) {
        ctx.moveTo(0, -gs)
        ctx.lineTo(gs, gs)
        ctx.lineTo(-gs, gs)
      } else {
        ctx.moveTo(0, -gs)
        ctx.lineTo(gs, 0)
        ctx.lineTo(0, gs)
        ctx.lineTo(-gs, 0)
      }
      ctx.closePath()
      ctx.fillStyle = st.glyphNeon ? NEON[i % NEON.length](0.8) : cssColor(i % 3 === 0 ? accentCol : fx.palette.primary, 0.75)
      ctx.fill()
      ctx.restore()
    }
    ctx.restore()

    // Pyramidenkörper (gefüllt, dunkel mit Farbverlauf) + RGB-Kanten.
    const tri = (scale: number, dx: number, dy: number): void => {
      ctx.beginPath()
      ctx.moveTo(cx + dx, cy - R * scale + dy)
      ctx.lineTo(cx - R * 0.92 * scale + dx, cy + R * 0.78 * scale + dy)
      ctx.lineTo(cx + R * 0.92 * scale + dx, cy + R * 0.78 * scale + dy)
      ctx.closePath()
    }
    if (texImg) {
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(rot)
      ctx.translate(-cx, -cy)
      const imgH = R * 1.78
      const imgW = imgH * (texImg.naturalWidth / Math.max(1, texImg.naturalHeight))
      if (st.synthwave) {
        ctx.shadowColor = 'rgba(255,46,136,0.85)'
        ctx.shadowBlur = 36 * cap * (1 + drop)
      }
      ctx.drawImage(texImg, cx - imgW / 2 + hatJitter, cy - R * 0.11 - imgH / 2, imgW, imgH)
      ctx.shadowBlur = 0
      if (st.synthwave) {
        tri(1, hatJitter, 0)
        ctx.strokeStyle = 'rgba(255,46,136,0.85)'
        ctx.lineWidth = 3
        ctx.stroke()
        tri(1, hatJitter + split, 0)
        ctx.strokeStyle = 'rgba(0,229,255,0.45)'
        ctx.stroke()
      }
      ctx.restore()
    } else {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(rot)
    ctx.translate(-cx, -cy)
    const bodyGrad = ctx.createLinearGradient(cx, cy - R, cx, cy + R)
    bodyGrad.addColorStop(0, cssColor(lerpRgb(secondaryCol, [1, 0.8, 0.25], st.goldMix), 0.55))
    bodyGrad.addColorStop(1, cssColor(lerpRgb(fx.palette.primary, [0, 0, 0], 0.55), 0.85))
    tri(1, hatJitter, 0)
    ctx.fillStyle = bodyGrad
    ctx.fill()
    // Innere konzentrische Dreiecke (heilige Geometrie).
    ctx.lineWidth = 1.6
    for (const s of [0.78, 0.55]) {
      tri(s, hatJitter, 0)
      ctx.strokeStyle = cssColor(accentCol, 0.35 * fx.intensity)
      ctx.stroke()
    }
    // RGB-Split-Kanten (MLG-Glitch): drei versetzte Farbumrisse.
    const splits: Array<[number, number, string]> = [
      [-split, 0, 'rgba(255,45,120,0.75)'],
      [split, 0, 'rgba(0,255,170,0.75)'],
      [0, split * 0.6, 'rgba(40,160,255,0.75)']
    ]
    ctx.lineWidth = 3
    for (const entry of splits) {
      tri(1, entry[0] + hatJitter, entry[1])
      ctx.strokeStyle = entry[2]
      ctx.stroke()
    }
    ctx.restore()
    }

    // Basis-Pedestal: leuchtende Linie + Bodenschatten.
    ctx.beginPath()
    ctx.ellipse(cx, cy + R * 0.86, R * 1.05, R * 0.1, 0, 0, Math.PI * 2)
    ctx.fillStyle = cssColor(accentCol, 0.16 * fx.intensity + 0.1 * kick)
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(cx - R * 1.02, cy + R * 0.78)
    ctx.lineTo(cx + R * 1.02, cy + R * 0.78)
    ctx.strokeStyle = cssColor(accentCol, 0.8)
    ctx.lineWidth = 2.5
    ctx.stroke()

    // --- Das all-sehende Auge ---
    const eyeW = R * 0.52
    const eyeH = eyeW * 0.52
    // Blinzeln: deterministisch alle ~3,7 s kurz (bei Reduced Motion aus).
    let blinkScale = 1
    if (!fx.reducedMotion) {
      const phase = (t / 3.7) % 1
      if (phase < 0.035) blinkScale = 0.15 + (phase / 0.035) * 0.85
      else if (phase < 0.07) blinkScale = 1 - ((phase - 0.035) / 0.035) * 0.85
    }
    // Hold-Aura (Pitch-Farbtemperatur wie bei den Figuren).
    if (holdAmt > 0.02) {
      const auraCol = lerpRgb(accentCol, fx.palette.primary, clamp01((audio.holdPitchNorm ?? 0) * 0.6))
      const auraR = eyeW * (0.9 + 0.35 * holdAmt) * (1 + 0.05 * Math.sin(t * 9))
      const aura = ctx.createRadialGradient(cx, eyeY, 0, cx, eyeY, auraR)
      aura.addColorStop(0, cssColor(auraCol, 0.4 * holdAmt))
      aura.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = aura
      ctx.beginPath()
      ctx.arc(cx, eyeY, auraR, 0, Math.PI * 2)
      ctx.fill()
    }
    if (!texImg) {
    ctx.save()
    ctx.translate(cx, eyeY)
    ctx.scale(1, Math.max(0.12, blinkScale))
    // Augenform (Mandel).
    ctx.beginPath()
    ctx.moveTo(-eyeW / 2, 0)
    ctx.quadraticCurveTo(0, -eyeH, eyeW / 2, 0)
    ctx.quadraticCurveTo(0, eyeH, -eyeW / 2, 0)
    ctx.closePath()
    ctx.fillStyle = 'rgba(255,255,255,0.92)'
    ctx.fill()
    ctx.strokeStyle = cssColor(accentCol, 0.9)
    ctx.lineWidth = 2.5
    ctx.stroke()
    // Iris + Pupille: Pupille folgt langsamem Blick-Wander + Beat-Puls.
    const lookX = Math.sin(t * 0.45) * eyeW * 0.1
    const lookY = Math.cos(t * 0.3) * eyeH * 0.14
    const irisR = eyeH * 0.42 * (1 + 0.1 * bassEnv)
    ctx.beginPath()
    ctx.arc(lookX, lookY, irisR, 0, Math.PI * 2)
    ctx.fillStyle = cssColor(accentCol)
    ctx.fill()
    const pupilR = irisR * (0.42 + 0.3 * kick * fx.punchScale)
    ctx.beginPath()
    ctx.arc(lookX, lookY, pupilR, 0, Math.PI * 2)
    ctx.fillStyle = '#050508'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(lookX - pupilR * 0.35, lookY - pupilR * 0.35, pupilR * 0.32, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fill()
    ctx.restore()
    }

    // Sonnenbrille (nur MLG-Szene) – fährt bei Drop/Snare-Akzent herunter.
    if (st.shades && this.shades > 0.02) {
      const dropIn = (1 - this.shades) * eyeH * 0.9
      ctx.save()
      ctx.globalAlpha = clamp01(this.shades)
      ctx.translate(cx, eyeY - dropIn)
      ctx.fillStyle = '#0a0a0c'
      const shadeW = eyeW * 0.62
      const shadeH = eyeH * 0.62
      for (const side of [-1, 1]) {
        const gx = side * shadeW * 0.55
        ctx.beginPath()
        ctx.moveTo(gx - shadeW / 2, -shadeH * 0.4)
        ctx.lineTo(gx + shadeW / 2, -shadeH * 0.4)
        ctx.lineTo(gx + shadeW * 0.38, shadeH * 0.55)
        ctx.lineTo(gx - shadeW * 0.38, shadeH * 0.55)
        ctx.closePath()
        ctx.fill()
        ctx.fillRect(gx + side * shadeW * 0.5, -shadeH * 0.32, side * eyeW * 0.42, shadeH * 0.16)
      }
      ctx.fillRect(-shadeW * 0.16, -shadeH * 0.28, shadeW * 0.32, shadeH * 0.18)
      ctx.fillStyle = 'rgba(255,255,255,0.28)'
      ctx.fillRect(-eyeW * 0.36, -shadeH * 0.34, shadeW * 0.16, shadeH * 0.2)
      ctx.fillRect(eyeW * 0.08, -shadeH * 0.34, shadeW * 0.16, shadeH * 0.2)
      ctx.restore()
    }

    // --- Glitch-Slices beim Snare-Akzent (nur MLG; gentle/reduced aus) ---
    const accentPulse = clamp01(audio.snareAccentPulse ?? 0)
    if (st.glitchSlices && !gentle && accentPulse > 0.35) {
      const step = Math.floor(t * 24)
      for (let i = 0; i < 3; i += 1) {
        const gy = hash01(step * 7 + i * 31) * h
        const gh = 4 + hash01(step + i * 17) * 14
        const gx = (hash01(step * 3 + i * 41) - 0.5) * 46 * cap
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,45,120,0.16)' : 'rgba(0,255,170,0.16)'
        ctx.fillRect(gx, gy, w, gh)
      }
    }

    // --- Funkel-Sterne (deterministisch platziert, Hat-Puls) ---
    for (let i = 0; i < st.sparkleCount; i += 1) {
      const sx = hash01(i * 21 + 3) * w
      const sy = hash01(i * 29 + 8) * h * 0.85
      const tw = 0.5 + 0.5 * Math.sin(t * (1.5 + hash01(i * 5)) + i * 2.1)
      const sr = (4 + tw * 7) * (1 + hat * 0.6 * fx.beamScale)
      ctx.save()
      ctx.translate(sx, sy)
      ctx.beginPath()
      ctx.moveTo(0, -sr * 1.8)
      ctx.quadraticCurveTo(0, 0, sr * 1.8, 0)
      ctx.quadraticCurveTo(0, 0, 0, sr * 1.8)
      ctx.quadraticCurveTo(0, 0, -sr * 1.8, 0)
      ctx.quadraticCurveTo(0, 0, 0, -sr * 1.8)
      ctx.fillStyle = st.sparkleNeon
        ? NEON[i % NEON.length](0.35 + 0.4 * tw)
        : cssColor(i % 3 === 0 ? accentCol : [1, 1, 1], 0.35 + 0.4 * tw)
      ctx.fill()
      ctx.restore()
    }

    // --- Schriftzug unten (Illuminati ruhig, MLG groß mit RGB-Kopien) ---
    const labelSize = Math.max(16, Math.min(w, h) * 0.052 * st.label.sizeFactor)
    ctx.save()
    ctx.font = st.label.weight + ' ' + labelSize + 'px ' + st.label.family
    const topLeft = st.label.position === 'top-left'
    ctx.textAlign = topLeft ? 'left' : 'center'
    ctx.textBaseline = 'middle'
    const canvas2d = ctx as unknown as { letterSpacing?: string }
    if (st.label.letterSpacing) canvas2d.letterSpacing = st.label.letterSpacing
    const labelX = topLeft ? Math.max(16, w * 0.02) : cx
    const labelY = topLeft ? Math.max(118, h * 0.115) : st.label.sub ? h * 0.885 : h * 0.93
    const labelAlpha = (0.5 + 0.3 * fx.intensity) * (gentle ? 0.7 : 1)
    if (st.label.rgbCopies) {
      const copies: Array<[number, string]> = [
        [-split * 0.7, 'rgba(255,45,120,0.55)'],
        [split * 0.7, 'rgba(0,255,170,0.55)']
      ]
      for (const pair of copies) {
        ctx.fillStyle = pair[1]
        ctx.globalAlpha = labelAlpha
        ctx.fillText(st.label.text, labelX + pair[0] + hatJitter * 0.5, labelY)
      }
      ctx.globalAlpha = 1
    }
    ctx.fillStyle =
      st.label.color === 'white'
        ? 'rgba(255,255,255,' + labelAlpha + ')'
        : cssColor(accentCol, labelAlpha)
    ctx.fillText(st.label.text, labelX + hatJitter * 0.5, labelY)
    if (st.label.sub) {
      ctx.font = '800 ' + Math.max(11, labelSize * 0.38) + 'px system-ui, sans-serif'
      ctx.fillStyle = cssColor(secondaryCol, labelAlpha * 0.9)
      ctx.fillText(st.label.sub, labelX, labelY + labelSize * 0.72)
    }
    if (st.label.letterSpacing) canvas2d.letterSpacing = '0px'
    ctx.restore()
  }

  dispose(): void {
    const canvas = this.canvas
    if (canvas) {
      const ctx = canvas.getContext('2d')
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
    }
    this.canvas = null
    this.lastFx = null
    this.lastAudio = null
  }
}

/**
 * Illuminati-Szene: ruhig, gold/dunkel, heilige Geometrie, Staub statt
 * Blasen, kein Glitch, keine Sonnenbrille. Im Auto-Modus die ruhige
 * Alternative (Breakdown) und als Einzelscreen „Illuminati“ wählbar.
 */
export class IlluminatiScene extends TriangleEyeScene {
  constructor() {
    super({
      id: 'illuminati',
      name: 'Illuminati · Synthwave',
      category: 'illuminati',
      splitStrength: 0.35,
      glitchSlices: false,
      shades: false,
      texture: true,
      synthwave: true,
      particles: 'dust',
      sparkleCount: 6,
      sparkleNeon: false,
      goldMix: 0.55,
      rayAlpha: 0.035,
      ringSpeed: 0.7,
      glyphNeon: false,
      label: {
        text: 'Everyone is illuminati!',
        weight: '700',
        family: 'monospace',
        sizeFactor: 0.72,
        rgbCopies: false,
        position: 'top-left',
        color: 'white'
      }
    })
  }
}
