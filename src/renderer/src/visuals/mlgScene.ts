import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import { expApproach } from './physics.ts'
import type { SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * MLG-Szene: das Trickshot-Video selbst als Loop-Vollbild (gebündelte
 * Datei assets/mlg-trickshot.mp4, ohne Tonspur, stumm abgespielt –
 * der Ton kommt wie immer aus Spotify/Soloist). Die Szene reagiert
 * über CSS-Transform/Filter auf das Audio („1 Signal = 1 Job“):
 * Kick → Zoom-Punch, Bass → Sättigung, Snare-Akzent → Invert-Blitz,
 * Hat → feiner Jitter, Drop → Zoom-Slam + Helligkeitsblitz,
 * manche Segmente laufen gespiegelt (Killcam-Mirror wie im Video).
 * Gentle/Reduced-Motion: kein Spiegeln/Invertieren, Video pausiert
 * bei Reduced Motion (dafür gezeichneter MLG-Fallback). Bei jedem
 * Eintritt in die Stage startet das Video an einer zufälligen Stelle. Solange das
 * Video lädt (oder in Node-Tests), zeichnet die Szene einen eigenen
 * MLG-Fallback (Gradient, Blasen, MLG-Schriftzug) auf das Canvas.
 */

/** Zufälliger Startpunkt fürs Video (mit Abstand zum Loop-Ende). */
export function randomStartOffset(duration: number, rand: () => number = Math.random): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0
  const span = Math.max(0, duration - 1.5)
  const offset = rand() * span
  return Math.min(Math.max(0, offset), Math.max(0, duration - 0.25))
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

export class MlgScene implements VisualScene {
  readonly id = 'mlg'
  readonly name = 'MLG · Trickshot-Video'
  readonly category = 'mlg' as const

  private canvas: HTMLCanvasElement | null = null
  private animatedLayer: HTMLElement | null = null
  private video: HTMLVideoElement | null = null
  private videoLoadStarted = false
  private lastVideoStyle = ''
  private logicalW = 2
  private logicalH = 2
  private time = 0
  /** Drop-Slam 0..1 (geglättet) – Video-Zoom beim Drop. */
  dropSlam = 0
  /** Invert-Blitz-Stärke aus dem letzten Update (Snare-Akzent). */
  chaosFlash = 0
  /** Aktuelles Segment gespiegelt? (Killcam-Mirror-Chaos) */
  chaosFlip = false
  /** Zufälliger Video-Startpunkt dieses Szenen-Eintritts (s). */
  startOffset: number | null = null
  private lastFx: SceneFx | null = null
  private lastAudio: AudioState | null = null

  init(ctx: SceneContext): void {
    this.canvas = ctx.figuresCanvas
    this.animatedLayer = ctx.animatedLayer
    this.ensureVideo()
  }

  resize(width: number, height: number, _scale = 1): void {
    void _scale
    this.logicalW = Math.max(2, width)
    this.logicalH = Math.max(2, height)
  }

  private ensureVideo(): void {
    if (typeof document === 'undefined') return
    if (this.video || this.videoLoadStarted) return
    this.videoLoadStarted = true
    void import('./assets/mlg-trickshot.mp4')
      .then((mod) => {
        if (!this.animatedLayer) return
        const video = document.createElement('video')
        video.className = 'sp-mlg-video'
        video.src = (mod as { default: string }).default
        video.loop = true
        video.muted = true
        video.playsInline = true
        video.autoplay = true
        video.setAttribute('aria-hidden', 'true')
        this.animatedLayer.appendChild(video)
        this.video = video
        // Bei jedem Eintritt in die Stage an zufälliger Stelle starten.
        const applyRandomStart = (): void => {
          if (this.video !== video) return
          const offset = randomStartOffset(video.duration)
          this.startOffset = offset
          try {
            video.currentTime = offset
          } catch {
            // Metadaten noch nicht bereit – der Listener unten greift dann.
          }
        }
        if (video.readyState >= 1) applyRandomStart()
        else video.addEventListener('loadedmetadata', applyRandomStart, { once: true })
        void video.play().catch(() => {})
      })
      .catch(() => {})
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
    const video = this.video
    if (video) {
      if (fx.reducedMotion) {
        if (!video.paused) video.pause()
      } else if (video.paused && this.videoLoadStarted) {
        void video.play().catch(() => {})
      }
    }
  }

  /** Transform/Filter des Videos aus den Audio-Pulsen (gecacht). */
  private applyVideoStyle(fx: SceneFx, kick: number, bass: number, hat: number): void {
    const video = this.video
    if (!video) return
    const gentle = fx.gentle || fx.reducedMotion
    const punch = 1 + 0.05 * kick * fx.punchScale * (gentle ? 0.3 : 1) + 0.14 * this.dropSlam * fx.pulseCap
    const jitterX = gentle ? 0 : (hash01(Math.floor(this.time * 13) * 3.3) - 0.5) * hat * 7 * fx.beamScale
    const flip = this.chaosFlip ? ' scaleX(-1)' : ''
    const invert = !gentle && this.chaosFlash > 0.5
    const filter =
      'saturate(' + (1.12 + 0.4 * bass).toFixed(2) + ') contrast(1.06)' +
      ' brightness(' + (1 + 0.35 * this.dropSlam * fx.pulseCap).toFixed(2) + ')' +
      (invert ? ' invert(0.85) hue-rotate(90deg)' : '')
    const transform = 'translateX(' + jitterX.toFixed(1) + 'px) scale(' + punch.toFixed(3) + ')' + flip
    const styleKey = transform + '|' + filter
    if (styleKey === this.lastVideoStyle) return
    this.lastVideoStyle = styleKey
    video.style.transform = transform
    video.style.filter = filter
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

    const kick = clamp01(audio.kickPulse ?? 0) * fx.pulseCap
    const bass = clamp01(audio.bass ?? 0)
    const hat = clamp01(audio.hatPulse ?? 0)
    const videoReady = !!this.video && this.video.readyState >= 2 && !fx.reducedMotion
    if (videoReady) {
      this.applyVideoStyle(fx, kick, bass, hat)
      return
    }
    if (this.video) this.applyVideoStyle(fx, kick, bass, hat)
    this.drawFallback(ctx, kick, bass, hat, fx)
  }

  /** Gezeichneter MLG-Fallback, solange das Video lädt/nicht verfügbar ist. */
  private drawFallback(ctx: CanvasRenderingContext2D, kick: number, bass: number, hat: number, fx: SceneFx): void {
    const w = this.logicalW
    const h = this.logicalH
    const t = this.time
    const grad = ctx.createLinearGradient(0, 0, w, h)
    grad.addColorStop(0, '#160a2e')
    grad.addColorStop(0.55, '#3b0f55')
    grad.addColorStop(1, '#0a0514')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)

    const drift = fx.reducedMotion ? 0.25 : 1
    for (let i = 0; i < 18; i += 1) {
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

    const minDim = Math.min(w, h)
    const size = minDim * 0.24 * (1 + 0.16 * this.dropSlam * fx.pulseCap + 0.05 * kick * fx.punchScale)
    const gentle = fx.gentle || fx.reducedMotion
    const split = (2 + hat * 8) * (gentle ? 0.35 : 1) * (fx.concert ? 1.4 : 1)
    ctx.save()
    ctx.translate(w * 0.5, h * 0.44)
    ctx.rotate(-0.045)
    ctx.font = 'italic 900 ' + size + 'px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    for (const pair of [
      [-split, 'rgba(255,45,120,0.85)'],
      [split, 'rgba(0,229,255,0.85)']
    ] as Array<[number, string]>) {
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

    ctx.save()
    ctx.font = '800 ' + Math.max(12, minDim * 0.03) + 'px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.fillStyle = 'rgba(255,255,255,' + (0.55 + 0.3 * bass).toFixed(3) + ')'
    ctx.fillText('I L L U M I N A T I   C O N F I R M E D', w / 2, h * 0.62)
    ctx.restore()
  }

  dispose(): void {
    if (this.video) {
      const video = this.video
      video.pause()
      video.removeAttribute('src')
      video.load()
      video.remove()
      this.video = null
    }
    this.videoLoadStarted = false
    this.lastVideoStyle = ''
    this.animatedLayer = null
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
