import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import { cssColor, lerpRgb } from './palette.ts'
import { expApproach } from './physics.ts'
import type { SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * MLG-Szene (komplett neu, eigenständig – getrennt von Illuminati):
 * Nachbau des MLG-Montage-Looks als Audio-Visual, rein prozedural
 * gezeichnet (keine Video-Frames/Bilder übernommen):
 * - Chaos-Schnitte zwischen dunkler Smoke-Bühne und heller
 *   „Final-Killcam“-Gameplay-Welt (deterministische Segment-Hashes)
 * - riesiges MLG-Graffiti mit RGB-Versatz, Scope-Fadenkreuz,
 *   Thermal-Frosch (Grün→Gelb→Rot), schwebende Sticker-Figuren,
 *   Seifenblasen, Fake-HUD-Boxen, gespiegelte Segmente (Killcam-
 *   Mirroring wie im Video) und Invert-Blitz auf Snare-Akzente.
 * Audio-Mapping „1 Signal = 1 Job“: Kick → Scope-/Text-Punch,
 * Bass → Thermal-Glühen + Wolken-Drift, Snare-Akzent → Invert/
 * Schnitt-Impuls, Hat → Funkeln/Jitter, Drop → MLG-Text-Slam,
 * Holds → Thermal-Frosch-Aura. Spiegelung/Invertierung nur ohne
 * Gentle/Reduced-Motion; Deckel über fx.pulseCap. Kein Zufall.
 */

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

type PersonStyle = {
  shirt: string
  pants: string
  skin: string
  hair?: string
  cap?: boolean
  hoodie?: boolean
  pointing?: boolean
  flip?: boolean
}

export class MlgScene implements VisualScene {
  readonly id = 'mlg'
  readonly name = 'MLG · Trickshot'
  readonly category = 'mlg' as const

  private canvas: HTMLCanvasElement | null = null
  private logicalW = 2
  private logicalH = 2
  private time = 0
  /** Drop-Slam 0..1 (geglättet) – Text schlägt beim Drop groß auf. */
  dropSlam = 0
  /** Invert-Blitz-Stärke aus dem letzten Update (Snare-Akzent). */
  chaosFlash = 0
  /** Aktuelles Segment gespiegelt? (Killcam-Mirror-Chaos) */
  chaosFlip = false
  private lastFx: SceneFx | null = null
  private lastAudio: AudioState | null = null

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
    this.dropSlam = expApproach(this.dropSlam, clamp01(audio.dropPulse ?? 0), dtSec, 0.09)
    this.chaosFlash = clamp01(audio.snareAccentPulse ?? 0)
    const gentle = fx.gentle || fx.reducedMotion
    this.chaosFlip = !gentle && hash01(Math.floor(this.time / 1.7) * 3.7) > 0.72
  }

  render(): void {
    const canvas = this.canvas
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!canvas || !fx || !audio) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = canvas.width / Math.max(1, this.logicalW)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.scale(dpr, dpr)

    const w = this.logicalW
    const h = this.logicalH
    const cx = w / 2
    const cy = h * 0.5
    const t = this.time
    const gentle = fx.gentle || fx.reducedMotion
    const cap = fx.pulseCap
    const kick = clamp01(audio.kickPulse ?? 0) * cap
    const bassEnv = clamp01(audio.bass ?? 0)
    const hat = clamp01(audio.hatPulse ?? 0)
    const holdAmt = (audio.isHolding ? clamp01(audio.holdIntensity ?? 0) : 0) * fx.holdScale
    const gameplay = hash01(Math.floor(t / 2.5) * 7.13) > 0.42

    // Killcam-Mirroring: manche Segmente komplett gespiegelt (wie im Video).
    if (this.chaosFlip) {
      ctx.translate(w, 0)
      ctx.scale(-1, 1)
    }

    if (gameplay) {
      this.drawGameplay(ctx, w, h, cx, t, bassEnv, kick, holdAmt, fx)
    } else {
      this.drawDarkStage(ctx, w, h, cx, cy, t, bassEnv, kick, fx)
    }

    this.drawBubbles(ctx, w, h, t, fx)
    this.drawSparkles(ctx, w, h, t, hat, fx)
    this.drawMlgText(ctx, w, h, gameplay, t, kick, hat, fx)

    // Invert-Blitz auf Snare-Akzent (MLG-Chaos, nur unruhig).
    if (!gentle && this.chaosFlash > 0.4) {
      ctx.save()
      ctx.globalCompositeOperation = 'difference'
      ctx.fillStyle = 'rgba(255,0,255,' + (0.28 * this.chaosFlash * cap).toFixed(3) + ')'
      ctx.fillRect(0, 0, w, h)
      ctx.restore()
    }
    // Drop-Slam: kurzer Weißblitz über allem.
    if (this.dropSlam > 0.25) {
      ctx.fillStyle = 'rgba(255,255,255,' + (0.14 * this.dropSlam * cap).toFixed(3) + ')'
      ctx.fillRect(0, 0, w, h)
    }
  }

  /* ---------------- Dunkle Smoke-Bühne ---------------- */

  private drawDarkStage(
    ctx: CanvasRenderingContext2D, w: number, h: number, cx: number, cy: number,
    t: number, bassEnv: number, kick: number, fx: SceneFx
  ): void {
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h)
    bgGrad.addColorStop(0, '#0a0514')
    bgGrad.addColorStop(0.6, '#160a2e')
    bgGrad.addColorStop(1, '#050210')
    ctx.fillStyle = bgGrad
    ctx.fillRect(0, 0, w, h)
    // Wandernde Rauch-Wolken (weiche Radialverläufe).
    for (let i = 0; i < 5; i += 1) {
      const bx = (hash01(i * 19.3) * w + Math.sin(t * (0.11 + hash01(i * 3) * 0.1) + i * 2.4) * 60) % w
      const by = hash01(i * 23.9) * h
      const br = Math.min(w, h) * (0.25 + hash01(i * 7.1) * 0.3)
      const smoke = ctx.createRadialGradient(bx, by, 0, bx, by, br)
      smoke.addColorStop(0, 'rgba(190,170,255,' + (0.1 + 0.08 * bassEnv) + ')')
      smoke.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = smoke
      ctx.fillRect(bx - br, by - br, br * 2, br * 2)
    }
    // Cox… Scope unten mittig (Thumbnail-Anmutung) mit Totenkopf-Punkt als Display.
    this.drawScope(ctx, cx, h * 0.8, Math.min(w, h) * 0.17, t, kick, fx, true)
    // Rot-Jacken-Figur links (zeigt nach rechts), Gelb-Figur oben rechts rotiert.
    this.drawPerson(ctx, w * 0.16, h * 0.72, Math.min(w, h) * 0.34, t, 0, {
      shirt: '#e01e2b', pants: '#141414', skin: '#c98d5f', hair: '#1c1410', pointing: true
    })
    const flipSeg = hash01(Math.floor(t / 3.1) * 5.3) > 0.5
    this.drawPerson(ctx, w * 0.93, h * 0.3, Math.min(w, h) * 0.42, t, 1, {
      shirt: '#ffd23f', pants: '#2b2b2b', skin: '#8a5a3b', hair: '#120d08', flip: flipSeg, hoodie: true
    })
    void cy
  }

  /* ---------------- Helle „Final-Killcam“-Welt ---------------- */

  private drawGameplay(
    ctx: CanvasRenderingContext2D, w: number, h: number, cx: number,
    t: number, bassEnv: number, kick: number, holdAmt: number, fx: SceneFx
  ): void {
    const horizonY = h * 0.66
    const sky = ctx.createLinearGradient(0, 0, 0, horizonY)
    sky.addColorStop(0, '#e8e2d2')
    sky.addColorStop(1, '#b7ae9c')
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, w, horizonY)
    // Ferne Blöcke.
    ctx.fillStyle = 'rgba(120,112,96,0.55)'
    for (let i = 0; i < 6; i += 1) {
      const bx = hash01(i * 13.7) * w
      const bw = 60 + hash01(i * 7.3) * 160
      const bh = 40 + hash01(i * 17.9) * 90
      ctx.fillRect(bx, horizonY - bh, bw, bh)
    }
    // Mauer mit Bögen (Map-Anmutung).
    ctx.fillStyle = '#ddd6c6'
    ctx.fillRect(0, horizonY - h * 0.2, w, h * 0.2)
    ctx.fillStyle = 'rgba(74,68,56,0.85)'
    for (let i = 0; i < 4; i += 1) {
      const ax = w * (0.14 + i * 0.24)
      const aw = Math.min(w, h) * 0.09
      const ay = horizonY - h * 0.2
      const ah = h * 0.13
      ctx.beginPath()
      ctx.moveTo(ax - aw / 2, horizonY)
      ctx.lineTo(ax - aw / 2, ay + aw / 2)
      ctx.arc(ax, ay + aw / 2, aw / 2, Math.PI, 0)
      ctx.lineTo(ax + aw / 2, horizonY)
      ctx.closePath()
      ctx.fill()
    }
    // Boden.
    const ground = ctx.createLinearGradient(0, horizonY, 0, h)
    ground.addColorStop(0, '#9a9484')
    ground.addColorStop(1, '#6f6a5e')
    ctx.fillStyle = ground
    ctx.fillRect(0, horizonY, w, h - horizonY)
    ctx.strokeStyle = 'rgba(60,55,45,0.35)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(0, horizonY)
    ctx.lineTo(w, horizonY)
    ctx.stroke()

    // Thermal-Frosch vorne links (Glow bei Hold).
    this.drawThermalFrog(ctx, w * 0.24, h * 0.97, Math.min(w, h) * 0.52, t, bassEnv, holdAmt)

    // Schwarze Hoodie-Figur rechts-mittig.
    this.drawPerson(ctx, w * 0.68, h * 0.78, Math.min(w, h) * 0.3, t, 2, {
      shirt: '#151515', pants: '#1d1d1d', skin: '#a06a42', cap: true, hoodie: true
    })

    // Waffe unten rechts (abstraktes Gewehr, dunkel).
    this.drawWeapon(ctx, w * 0.97, h * 0.94, Math.min(w, h) * 0.5, kick, fx)

    // Scope groß, mittig-rechts über allem (Zielfernrohr-Ansicht).
    this.drawScope(ctx, cx + w * 0.1, h * 0.46, Math.min(w, h) * (0.3 + 0.02 * kick * fx.punchScale), t, kick, fx, false)

    // Fake-HUD-Boxen in den Ecken (Killcam-UI-Anmutung).
    this.drawHudBox(ctx, w * 0.02, h * 0.86, Math.min(w, h) * 0.22, Math.min(w, h) * 0.1, 3)
    this.drawHudBox(ctx, w * 0.98 - Math.min(w, h) * 0.22, h * 0.86, Math.min(w, h) * 0.22, Math.min(w, h) * 0.1, 11)

    // FINAL KILLCAM (wird in Spiegel-Segmenten automatisch mitgespiegelt).
    ctx.save()
    ctx.font = '800 ' + Math.max(13, Math.min(w, h) * 0.034) + 'px system-ui, sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = 'rgba(255,255,255,0.92)'
    ctx.fillText('FINAL KILLCAM', w - 18, 36)
    ctx.restore()
  }

  /* ---------------- Einzel-Elemente ---------------- */

  private drawScope(
    ctx: CanvasRenderingContext2D, sx: number, sy: number, r: number,
    t: number, kick: number, fx: SceneFx, skull: boolean
  ): void {
    const punch = 1 + 0.05 * kick * fx.punchScale
    ctx.save()
    ctx.translate(sx, sy)
    ctx.scale(punch, punch)
    // Glas-Innenfläche (leicht invertiert wirkend via Magenta-Tönung).
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, Math.PI * 2)
    ctx.fillStyle = '#0a0f1e'
    ctx.fill()
    ctx.save()
    ctx.clip()
    ctx.fillStyle = 'rgba(255,45,120,0.13)'
    ctx.fillRect(-r, -r, r * 2, r * 2)
    if (skull) {
      // Totenkopf-Punkt im Scope (weiche Scheibe + zwei Augen wie im Thumbnail).
      ctx.fillStyle = 'rgba(230,230,230,0.85)'
      ctx.beginPath()
      ctx.ellipse(0, -r * 0.08, r * 0.3, r * 0.36, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#0a0f1e'
      ctx.beginPath()
      ctx.arc(-r * 0.12, -r * 0.12, r * 0.09, 0, Math.PI * 2)
      ctx.arc(r * 0.12, -r * 0.12, r * 0.09, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillRect(-r * 0.05, r * 0.14, r * 0.1, r * 0.16)
    }
    ctx.beginPath()
    ctx.arc(-r * 0.4, -r * 0.45, r * 0.55, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,0.07)'
    ctx.fill()
    ctx.restore()
    // Fadenkreuz + Mil-Dots.
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'
    ctx.lineWidth = Math.max(1.4, r * 0.012)
    ctx.beginPath()
    ctx.moveTo(-r, 0)
    ctx.lineTo(r, 0)
    ctx.moveTo(0, -r)
    ctx.lineTo(0, r)
    ctx.stroke()
    ctx.fillStyle = 'rgba(255,255,255,0.8)'
    for (const d of [-0.62, -0.38, 0.38, 0.62]) {
      ctx.beginPath()
      ctx.arc(d * r, 0, r * 0.03, 0, Math.PI * 2)
      ctx.arc(0, d * r, r * 0.03, 0, Math.PI * 2)
      ctx.fill()
    }
    // Außenring + Glasreflex.
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, Math.PI * 2)
    ctx.strokeStyle = '#111116'
    ctx.lineWidth = r * 0.16
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.93, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(0,229,255,0.4)'
    ctx.lineWidth = Math.max(1.5, r * 0.02)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0, 0, r * 0.8, Math.PI * 1.05, Math.PI * 1.45)
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'
    ctx.lineWidth = r * 0.07
    ctx.stroke()
    void t
    ctx.restore()
  }

  private drawThermalFrog(
    ctx: CanvasRenderingContext2D, fxCenter: number, baseY: number, size: number,
    t: number, bassEnv: number, holdAmt: number
  ): void {
    const S = size
    const bob = Math.sin(t * 2.1) * S * 0.012 * (0.5 + bassEnv)
    ctx.save()
    ctx.translate(fxCenter, baseY + bob)
    if (holdAmt > 0.03) {
      ctx.shadowColor = 'rgba(255,140,0,0.8)'
      ctx.shadowBlur = 40 * holdAmt
    }
    ctx.beginPath()
    ctx.moveTo(-0.42 * S, 0)
    ctx.bezierCurveTo(-0.5 * S, -0.35 * S, -0.38 * S, -0.6 * S, -0.25 * S, -0.71 * S)
    ctx.quadraticCurveTo(-0.2 * S, -0.87 * S, -0.09 * S, -0.74 * S)
    ctx.quadraticCurveTo(0, -0.665 * S, 0.09 * S, -0.74 * S)
    ctx.quadraticCurveTo(0.2 * S, -0.87 * S, 0.25 * S, -0.71 * S)
    ctx.bezierCurveTo(0.38 * S, -0.6 * S, 0.5 * S, -0.35 * S, 0.42 * S, 0)
    ctx.closePath()
    const thermal = ctx.createLinearGradient(0, -0.87 * S, 0, 0)
    thermal.addColorStop(0, '#39ff14')
    thermal.addColorStop(0.45, '#ffe600')
    thermal.addColorStop(0.75, '#ff6a00')
    thermal.addColorStop(1, '#d40000')
    ctx.fillStyle = thermal
    ctx.fill()
    ctx.shadowBlur = 0
    // Augen auf den beiden Höckern + Mundlinie.
    for (const side of [-1, 1]) {
      ctx.beginPath()
      ctx.arc(side * 0.155 * S, -0.725 * S, 0.038 * S, 0, Math.PI * 2)
      ctx.fillStyle = '#101408'
      ctx.fill()
      ctx.beginPath()
      ctx.arc(side * 0.155 * S, -0.725 * S, 0.018 * S, 0, Math.PI * 2)
      ctx.fillStyle = '#ff2e2e'
      ctx.fill()
    }
    ctx.beginPath()
    ctx.arc(0, -0.52 * S, 0.24 * S, Math.PI * 0.15, Math.PI * 0.85)
    ctx.strokeStyle = 'rgba(20,30,10,0.55)'
    ctx.lineWidth = Math.max(1.5, S * 0.012)
    ctx.stroke()
    ctx.restore()
  }

  private drawWeapon(
    ctx: CanvasRenderingContext2D, gx: number, gy: number, len: number, kick: number, fx: SceneFx
  ): void {
    ctx.save()
    ctx.translate(gx, gy)
    ctx.rotate(-0.32 - 0.02 * kick * fx.punchScale)
    ctx.scale(-1, 1) // Lauf zeigt nach links oben
    const u = len / 100
    ctx.fillStyle = '#151517'
    // Lauf
    ctx.fillRect(0, -2.2 * u, 62 * u, 4.4 * u)
    // Korpus
    ctx.beginPath()
    ctx.moveTo(-6 * u, -5 * u)
    ctx.lineTo(26 * u, -5 * u)
    ctx.lineTo(30 * u, 3 * u)
    ctx.lineTo(24 * u, 9 * u)
    ctx.lineTo(-2 * u, 9 * u)
    ctx.lineTo(-8 * u, 2 * u)
    ctx.closePath()
    ctx.fill()
    // Zielfernrohr oben
    ctx.fillRect(2 * u, -10 * u, 20 * u, 5 * u)
    ctx.fillRect(8 * u, -13 * u, 4 * u, 3 * u)
    // Magazin + Griff
    ctx.beginPath()
    ctx.moveTo(10 * u, 9 * u)
    ctx.lineTo(19 * u, 9 * u)
    ctx.lineTo(21 * u, 20 * u)
    ctx.lineTo(12 * u, 20 * u)
    ctx.closePath()
    ctx.fill()
    ctx.fillRect(24 * u, 8 * u, 5 * u, 12 * u)
    // Highlights
    ctx.fillStyle = 'rgba(200,205,215,0.35)'
    ctx.fillRect(0, -2.2 * u, 62 * u, 1.4 * u)
    ctx.fillRect(-4 * u, -5 * u, 28 * u, 1.6 * u)
    ctx.restore()
  }

  private drawHudBox(
    ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, seedOff: number
  ): void {
    ctx.save()
    ctx.fillStyle = 'rgba(10,12,16,0.78)'
    ctx.fillRect(x, y, w, h)
    ctx.strokeStyle = 'rgba(255,255,255,0.55)'
    ctx.lineWidth = 1.5
    ctx.strokeRect(x, y, w, h)
    const rows = ['#ff2e88', '#00e5ff', '#ffffff']
    for (let i = 0; i < 3; i += 1) {
      const bw = w * (0.35 + hash01(seedOff + i * 3.3) * 0.5)
      ctx.fillStyle = rows[i]
      ctx.globalAlpha = 0.8
      ctx.fillRect(x + w * 0.08, y + h * (0.18 + i * 0.26), bw, Math.max(3, h * 0.12))
    }
    ctx.restore()
  }

  private drawPerson(
    ctx: CanvasRenderingContext2D, x: number, y: number, heightPx: number,
    t: number, bobSeeds: number, style: PersonStyle
  ): void {
    const H = heightPx
    const bob = Math.sin(t * 2 + bobSeeds * 1.7) * H * 0.012
    ctx.save()
    ctx.translate(x, y + bob)
    if (style.flip) ctx.scale(-1, 1)
    // Sticker-Outline über Schatten.
    ctx.shadowColor = 'rgba(255,255,255,0.95)'
    ctx.shadowBlur = 14
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    // Beine (dicke Linien).
    ctx.strokeStyle = style.pants
    ctx.lineWidth = H * 0.11
    ctx.beginPath()
    ctx.moveTo(-H * 0.07, -H * 0.5)
    ctx.lineTo(-H * 0.09, -H * 0.03)
    ctx.moveTo(H * 0.07, -H * 0.5)
    ctx.lineTo(H * 0.1, -H * 0.03)
    ctx.stroke()
    // Schuhe.
    ctx.fillStyle = '#101010'
    ctx.fillRect(-H * 0.16, -H * 0.045, H * 0.16, H * 0.045)
    ctx.fillRect(H * 0.03, -H * 0.045, H * 0.16, H * 0.045)
    // Torso (Jacke/Hoodie als Trapez).
    ctx.beginPath()
    ctx.moveTo(-H * 0.2, -H * 0.8)
    ctx.lineTo(H * 0.2, -H * 0.8)
    ctx.lineTo(H * 0.16, -H * 0.47)
    ctx.lineTo(-H * 0.16, -H * 0.47)
    ctx.closePath()
    ctx.fillStyle = style.shirt
    ctx.fill()
    if (style.hoodie) {
      ctx.beginPath()
      ctx.arc(0, -H * 0.82, H * 0.16, Math.PI, 0)
      ctx.fill()
    }
    // Arme: einer zeigt (horizontal), der andere hängt.
    ctx.strokeStyle = style.shirt
    ctx.lineWidth = H * 0.09
    ctx.beginPath()
    ctx.moveTo(H * 0.19, -H * 0.76)
    if (style.pointing) ctx.lineTo(H * 0.42, -H * 0.72)
    else ctx.lineTo(H * 0.3, -H * 0.52)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-H * 0.19, -H * 0.76)
    ctx.lineTo(-H * 0.28, -H * 0.53)
    ctx.stroke()
    // Hände.
    ctx.fillStyle = style.skin
    ctx.beginPath()
    ctx.arc(style.pointing ? H * 0.44 : H * 0.31, style.pointing ? -H * 0.72 : -H * 0.5, H * 0.045, 0, Math.PI * 2)
    ctx.arc(-H * 0.29, -H * 0.51, H * 0.045, 0, Math.PI * 2)
    ctx.fill()
    // Kopf.
    ctx.beginPath()
    ctx.arc(0, -H * 0.9, H * 0.105, 0, Math.PI * 2)
    ctx.fillStyle = style.skin
    ctx.fill()
    if (style.cap) {
      ctx.fillStyle = '#0c0c0e'
      ctx.beginPath()
      ctx.arc(0, -H * 0.92, H * 0.11, Math.PI, 0)
      ctx.fill()
      ctx.fillRect(H * 0.04, -H * 0.94, H * 0.16, H * 0.035)
    } else if (style.hair) {
      ctx.fillStyle = style.hair
      ctx.beginPath()
      ctx.arc(0, -H * 0.92, H * 0.105, Math.PI * 1.02, Math.PI * 1.98)
      ctx.fill()
    }
    ctx.restore()
  }

  private drawBubbles(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, fx: SceneFx): void {
    const drift = fx.reducedMotion ? 0.25 : 1
    for (let i = 0; i < 22; i += 1) {
      const s1 = hash01(i * 3 + 31)
      const s2 = hash01(i * 7 + 32)
      const s3 = hash01(i * 13 + 35)
      const speed = (0.02 + s3 * 0.04) * drift
      const y = h - ((s1 * h + t * h * speed) % h)
      const x = s2 * w + Math.sin(t * (0.6 + s3) + i * 1.7) * 14
      const r = 4 + s3 * 15
      ctx.beginPath()
      ctx.arc(x, y, r, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'
      ctx.lineWidth = 1.4
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.18, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(255,255,255,0.4)'
      ctx.fill()
    }
  }

  private drawSparkles(
    ctx: CanvasRenderingContext2D, w: number, h: number, t: number, hat: number, fx: SceneFx
  ): void {
    const cols = ['rgba(255,45,120,', 'rgba(0,255,170,', 'rgba(40,160,255,', 'rgba(255,230,0,']
    for (let i = 0; i < 12; i += 1) {
      const sx = hash01(i * 21 + 43) * w
      const sy = hash01(i * 29 + 48) * h * 0.85
      const tw = 0.5 + 0.5 * Math.sin(t * (1.5 + hash01(i * 5)) + i * 2.1)
      const sr = (4 + tw * 8) * (1 + hat * 0.7 * fx.beamScale)
      ctx.save()
      ctx.translate(sx, sy)
      ctx.beginPath()
      ctx.moveTo(0, -sr * 1.9)
      ctx.quadraticCurveTo(0, 0, sr * 1.9, 0)
      ctx.quadraticCurveTo(0, 0, 0, sr * 1.9)
      ctx.quadraticCurveTo(0, 0, -sr * 1.9, 0)
      ctx.quadraticCurveTo(0, 0, 0, -sr * 1.9)
      ctx.fillStyle = cols[i % cols.length] + (0.4 + 0.45 * tw).toFixed(3) + ')'
      ctx.fill()
      ctx.restore()
    }
  }

  private drawMlgText(
    ctx: CanvasRenderingContext2D, w: number, h: number, gameplay: boolean,
    t: number, kick: number, hat: number, fx: SceneFx
  ): void {
    const minDim = Math.min(w, h)
    const size = minDim * (gameplay ? 0.15 : 0.24) * (1 + 0.16 * this.dropSlam * fx.pulseCap + 0.05 * kick * fx.punchScale)
    const gentle = fx.gentle || fx.reducedMotion
    const split = (2 + hat * 8) * (gentle ? 0.35 : 1) * (fx.concert ? 1.4 : 1)
    const x = gameplay ? w * 0.07 : w * 0.3
    const y = gameplay ? h * 0.24 : h * 0.46
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(-0.045 + Math.sin(t * 0.8) * 0.008)
    ctx.font = 'italic 900 ' + size + 'px system-ui, sans-serif'
    ctx.textAlign = gameplay ? 'left' : 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    const copies: Array<[number, string]> = [
      [-split, 'rgba(255,45,120,0.85)'],
      [split, 'rgba(0,229,255,0.85)']
    ]
    for (const pair of copies) {
      ctx.strokeStyle = pair[1]
      ctx.lineWidth = size * 0.14
      ctx.strokeText('MLG', pair[0], 0)
    }
    ctx.strokeStyle = '#050508'
    ctx.lineWidth = size * 0.16
    ctx.strokeText('MLG', 0, 0)
    ctx.fillStyle = '#ffffff'
    ctx.fillText('MLG', 0, 0)
    ctx.restore()

    if (!gameplay) {
      ctx.save()
      ctx.font = '800 ' + Math.max(12, minDim * 0.032) + 'px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillStyle = cssColor(fx.palette.accent, 0.85)
      ctx.fillText('I L L U M I N A T I   C O N F I R M E D', cxSafe(w), h * 0.56)
      ctx.restore()
    }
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

function cxSafe(w: number): number {
  return w / 2
}
