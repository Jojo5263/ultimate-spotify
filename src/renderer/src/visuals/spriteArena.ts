import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import { cssColor, lerpRgb } from './palette.ts'
import { Spring, springStep } from './physics.ts'
import type { ResolvedFigure, SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * Hüpfende Figuren (Canvas 2D + DOM-Layer für animierte GIFs).
 *
 * Physik pro Figur: Sprung-Impuls bei Beats (mit Phasen-Staffelung),
 * Schwerkraft, Squash & Stretch (Feder), seitliches Wippen auf Mitten,
 * Rotation/Scale-Pop auf Höhen, Schatten/Glow in der Cover-Farbe.
 * Bewegungsstile (Hüpfen/Wippen/Schweben/Pulsieren/Drehen) und die
 * Formationen (Bühne, Orbit, Schwerelos, Spiegel-Duo, Bildschirmschoner,
 * Randflug, Vorbeiflug) kommen aus der Konfiguration der jeweiligen
 * Figur bzw. der Szene. Gezeichnet werden ausschließlich eigene,
 * hochgeladene Figuren (statisch per Canvas, animierte GIFs per <img>).
 *
 * Animierte GIF-/WebP-Figuren laufen als echte, browser-animierte
 * <img>-Elemente im Animated-Layer (das GIF bewegt sich selbst), die
 * Physik-Transformation wird per Style darübergelegt.
 */

type Instance = {
  figure: ResolvedFigure
  /** Aktuelle/zuletzt berechnete Zeichenposition (CSS-Pixel, Anker = Mitte). */
  x: number
  y: number
  vx: number
  vy: number
  grounded: boolean
  squashY: number
  squashVY: number
  rot: number
  scalePop: number
  phase: number
  randA: number
  randB: number
  /** Nächster geplanter Sprung (Szenenzeit in s) oder -1. */
  jumpAt: number
  anchorX: number
  anchorY: number
  mirrorFlip: boolean
  /** Basis-Fluggeschwindigkeit (Bildschirmschoner), px/s. */
  speedBase: number
  /** Flug-Lehne aus der Bewegungsrichtung (Anzeige-Rotation). */
  lean: number
}

type Particle = {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  maxLife: number
  slot: number
  size: number
  rot: number
}

function hashCode(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return x - Math.floor(x)
}

/**
 * Ein Bounce-Schritt für die Bildschirmschoner-Formation: Position mit
 * Velocity integrieren und an den Rändern reflektieren. Pure Funktion.
 */
export function bounceStep(
  pos: { x: number; y: number },
  vel: { x: number; y: number },
  dtSec: number,
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
): { pos: { x: number; y: number }; vel: { x: number; y: number }; hitX: boolean; hitY: boolean } {
  let { x, y } = pos
  let { x: vx, y: vy } = vel
  let hitX = false
  let hitY = false
  x += vx * dtSec
  y += vy * dtSec
  if (x < bounds.minX) {
    x = bounds.minX
    vx = Math.abs(vx)
    hitX = true
  } else if (x > bounds.maxX) {
    x = bounds.maxX
    vx = -Math.abs(vx)
    hitX = true
  }
  if (y < bounds.minY) {
    y = bounds.minY
    vy = Math.abs(vy)
    hitY = true
  } else if (y > bounds.maxY) {
    y = bounds.maxY
    vy = -Math.abs(vy)
    hitY = true
  }
  return { pos: { x, y }, vel: { x: vx, y: vy }, hitX, hitY }
}

/**
 * Punkt auf der abgerundeten Rechteck-Bahn (Randflug) bei Umlauf-Anteil
 * `u` (0..1, startet oben links, läuft im Uhrzeigersinn). Pure Funktion.
 */
export function perimeterPoint(
  u: number,
  width: number,
  height: number,
  inset: number
): { x: number; y: number; angle: number } {
  const x0 = inset
  const y0 = inset
  const x1 = Math.max(x0 + 1, width - inset)
  const y1 = Math.max(y0 + 1, height - inset)
  const rw = x1 - x0
  const rh = y1 - y0
  const per = 2 * (rw + rh)
  const d = (((u % 1) + 1) % 1) * per
  if (d < rw) return { x: x0 + d, y: y0, angle: 0 }
  if (d < rw + rh) return { x: x1, y: y0 + (d - rw), angle: Math.PI / 2 }
  if (d < 2 * rw + rh) return { x: x1 - (d - rw - rh), y: y1, angle: Math.PI }
  return { x: x0, y: y1 - (d - 2 * rw - rh), angle: -Math.PI / 2 }
}

function seeded(text: string): { a: number; b: number; phase: number } {
  const h = hashCode(text)
  return { a: ((h * 9301 + 49297) % 233280) / 233280, b: ((h * 9301 + 233280) % 233280) / 233280, phase: (h % 1000) / 1000 }
}

export class SpriteArena implements VisualScene {
  readonly id = 'figures'
  readonly name = 'Hüpfende Figuren'
  readonly category = 'figures' as const

  private canvas: HTMLCanvasElement | null = null
  private animatedLayer: HTMLElement | null = null
  private instances = new Map<string, Instance>()
  private order: string[] = []
  private animatedEls = new Map<string, HTMLImageElement>()
  private lastBeatCount = -1
  private time = 0
  private logicalW = 2
  private logicalH = 2
  private lastFx: SceneFx | null = null
  private lastAudio: AudioState | null = null
  private lastGlowKey = ''
  private particles: Particle[] = []
  private prevHigh = 0
  private particleSeq = 0
  private lastHatCount = -1
  private lastSnareCount = -1
  private readonly holdLiftSpring = new Spring(0)
  /** Echtzeit-Uhr für Sprung-Physik (unskaliert, damit Speed das Beat-Timing nicht verschiebt). */
  private physTime = 0

  init(ctx: SceneContext): void {
    this.canvas = ctx.figuresCanvas
    this.animatedLayer = ctx.animatedLayer
  }

  resize(width: number, height: number, _scale = 1): void {
    void _scale
    this.logicalW = Math.max(2, width)
    this.logicalH = Math.max(2, height)
  }

  private syncInstances(fx: SceneFx): Instance[] {
    const wanted = fx.figures.slice(0, Math.max(1, fx.maxFigures))
    const wantedIds = new Set(wanted.map((f) => f.id))
    for (const [id, inst] of [...this.instances.entries()]) {
      if (!wantedIds.has(id)) {
        this.instances.delete(id)
        const el = this.animatedEls.get(id)
        if (el) {
          el.remove()
          this.animatedEls.delete(id)
        }
      } else {
        inst.figure = wanted.find((f) => f.id === id) as ResolvedFigure
      }
    }
    const list: Instance[] = []
    wanted.forEach((figure, index) => {
      let inst = this.instances.get(figure.id)
      if (!inst) {
        const seed = seeded(figure.id)
        inst = {
          figure,
          x: this.logicalW / 2,
          y: this.logicalH * 0.9,
          vx: 0,
          vy: 0,
          grounded: true,
          squashY: 1,
          squashVY: 0,
          rot: 0,
          scalePop: 0,
          phase: seed.phase,
          randA: seed.a,
          randB: seed.b,
          jumpAt: -1,
          anchorX: 0,
          anchorY: 0,
          mirrorFlip: false,
          speedBase: 0,
          lean: 0
        }
        this.instances.set(figure.id, inst)
      }
      void index
      list.push(inst)
    })
    this.order = wanted.map((f) => f.id)
    this.syncAnimatedPool(list, fx)
    return list
  }

  private syncAnimatedPool(list: Instance[], fx: SceneFx): void {
    const layer = this.animatedLayer
    if (!layer) return
    const glowKey = fx.gentle ? '' : cssColor(fx.palette.accent, 0.4)
    for (const inst of list) {
      const fig = inst.figure
      if (!fig.animated || !fig.animatedUrl) continue
      let el = this.animatedEls.get(fig.id)
      if (!el) {
        el = document.createElement('img')
        el.className = `sp-visual-sprite-img sp-visual-sprite-img--${fig.mask}`
        el.draggable = false
        el.alt = ''
        el.setAttribute('aria-hidden', 'true')
        layer.appendChild(el)
        this.animatedEls.set(fig.id, el)
      }
      if (el.dataset.src !== fig.animatedUrl) {
        el.src = fig.animatedUrl
        el.dataset.src = fig.animatedUrl
      }
      const desiredClass = `sp-visual-sprite-img sp-visual-sprite-img--${fig.mask}`
      if (el.className !== desiredClass) el.className = desiredClass
      if (glowKey !== this.lastGlowKey) {
        el.style.filter = glowKey ? `drop-shadow(0 8px 16px ${glowKey})` : ''
      }
    }
    if (glowKey !== this.lastGlowKey) this.lastGlowKey = glowKey
  }

  update(dtRaw: number, audio: AudioState, fx: SceneFx): void {
    this.lastAudio = audio
    this.lastFx = fx
    // Kosmetische Uhr skaliert mit Speed; die Sprung-Physik läuft auf der
    // Echtzeit-Uhr (physTime), damit Speed das Beat-Timing nicht verschiebt.
    const dt = dtRaw * (fx.speed || 1)
    this.time += dt
    this.physTime += dtRaw
    const t = this.time
    const pt = this.physTime
    const w = Math.max(2, fx.viewport.width)
    const h = Math.max(2, fx.viewport.height)
    this.logicalW = w
    this.logicalH = h
    const list = this.syncInstances(fx)
    const n = list.length
    const intensity = fx.intensity
    const reduced = fx.reducedMotion
    const gravity = (h * 2.6) * Math.max(0.4, intensity)

    // Nur echte Kicks lösen Figuren-Sprünge aus – 1/8- oder 1/16-Grid-Impulse
    // und Hi-Hat-Texturen bewegen nie die globale Figur-Position.
    const triggerKey = audio.kickCount
    if (triggerKey !== this.lastBeatCount) {
      const fresh = this.lastBeatCount !== -1
      this.lastBeatCount = triggerKey
      if (fresh && !reduced) {
        for (const inst of list) {
          if (inst.figure.motionStyle === 'sway' || inst.figure.motionStyle === 'float') continue
          inst.jumpAt = fx.concert ? pt : pt + inst.phase * 0.16
          if (fx.concert && inst.figure.motionStyle === 'bounce') inst.scalePop = Math.max(1, fx.punchScale ?? 1)
          // Bildschirmschoner: Tempo-Stoß auf den Trigger (normalisiert sich danach wieder).
          if (fx.formation === 'screensaver') {
            inst.vx *= 1.12
            inst.vy *= 1.12
          }
        }
      }
    }

    // Hi-Hat: reine Mikro-Textur, nur bei echtem High-Band + Hat-Erkennung.
    // Muster deterministisch aus Hat-Zähler (kein Zufall).
    this.prevHigh = audio.high
    if (
      fx.concert &&
      audio.hat &&
      audio.hatCount !== this.lastHatCount &&
      audio.high > 0.1 &&
      !reduced &&
      this.particles.length < 130
    ) {
      const hatch = audio.hatCount
      this.lastHatCount = hatch
      const count = 6
      for (let k = 0; k < count; k += 1) {
        const s = hatch * 13 + k * 7
        const life = 0.45 + hash01(s + 1) * 0.45
        this.particles.push({
          x: w * (0.08 + hash01(s + 2) * 0.84),
          y: h * (0.12 + hash01(s + 3) * 0.36),
          vx: (hash01(s + 4) - 0.5) * 70,
          vy: 24 + hash01(s + 5) * 54,
          life,
          maxLife: life,
          slot: Math.floor(hash01(s + 6) * 3),
          size: 2 + hash01(s + 7) * 3,
          rot: hash01(s + 8) * Math.PI
        })
        this.particleSeq += 1
      }
    } else if (audio.hat && audio.hatCount !== this.lastHatCount) {
      this.lastHatCount = audio.hatCount
    }
    if (this.particles.length > 0) {
      const grav = h * 0.85
      this.particles = this.particles.filter((p) => {
        p.life -= dt
        if (p.life <= 0) return false
        p.vy += grav * dt
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.rot += dt * 3
        return p.y < h * 1.05
      })
    }

    const groundY = h * 0.9
    const holdTarget = clamp01(
      Math.max(audio.leadHold ?? 0, audio.padHold ?? 0) * (fx.holdScale ?? 1) *
        (0.35 + 0.65 * clamp01(audio.holdTension ?? 0)) +
        clamp01(audio.holdTail ?? 0) * (fx.holdScale ?? 1) * 0.5
    )
    // Levitation/Float folgt einer weichen Feder (kein harter Sprung beim Hold).
    this.holdLiftSpring.step(holdTarget, Math.min(0.05, dtRaw), { stiffness: 34, damping: 10 })

    list.forEach((inst, i) => {
      const fig = inst.figure
      let pairPhase = inst.phase
      if (fx.formation === 'mirror') pairPhase = seeded(list[Math.floor(i / 2)]?.figure.id ?? fig.id).phase

      // --- Ziel-Anker je Formation ---
      let ax = w / 2
      let ay = groundY
      inst.lean = 0
      if (fx.formation === 'stage' || fx.formation === 'mirror') {
        if (fx.formation === 'stage') {
          const pad = 0.07
          const frac = n > 1 ? pad + (i / (n - 1)) * (1 - pad * 2) : 0.5
          ax = w * frac
        } else {
          const pairs = Math.max(1, Math.ceil(n / 2))
          const pairIdx = Math.floor(i / 2)
          const left = i % 2 === 0
          const span = pairs > 1 ? pairIdx / (pairs - 1) : 0.5
          const lx = w * (0.08 + span * 0.34)
          ax = left ? lx : w - lx
          inst.mirrorFlip = !left
        }
        ay = groundY
      } else if (fx.formation === 'orbit') {
        const angle = inst.phase * Math.PI * 2 + t * (0.1 + 0.22 * audio.mid) * (reduced ? 0.4 : 1)
        const radius = Math.min(w, h) * (0.3 + 0.045 * Math.sin(t * 0.7 + inst.phase * 6.28)) * (1 + clamp01(audio.kickPulse) * fx.pulseCap * 0.07)
        ax = w / 2 + Math.cos(angle) * radius * 1.25
        ay = h * 0.54 + Math.sin(angle) * radius
      } else if (fx.formation === 'screensaver') {
        // Freier Flug mit Zusammenstoß-Reflexion (eigene Physik unten);
        // Anker = aktuelle Position (kein Feder-Ziel).
        ax = inst.x
        ay = inst.y
        inst.lean = Math.sin(Math.atan2(inst.vy, inst.vx)) * 0.3
      } else if (fx.formation === 'perimeter') {
        const u =
          (inst.phase + t * (0.015 + 0.02 * audio.mid + 0.015 * audio.bass) * (reduced ? 0.4 : 1)) % 1
        const pt = perimeterPoint(u, w, h, Math.min(w, h) * 0.1)
        ax = pt.x
        ay = pt.y
        inst.lean = Math.sin(pt.angle) * 0.3
      } else if (fx.formation === 'flyby') {
        ax = inst.x
        ay = h * (0.18 + inst.randB * 0.6)
      } else {
        // weightless: Pseudo-Zufallsanker + langsame Driftfelder
        ax = w * (0.1 + inst.randA * 0.8) + Math.sin(t * (0.3 + inst.randB * 0.3) + inst.phase * 9) * w * 0.015
        ay = h * (0.22 + inst.randB * 0.55) + Math.cos(t * (0.25 + inst.randA * 0.3) + inst.phase * 7) * h * 0.03
      }
      inst.anchorX = ax
      inst.anchorY = ay

      // --- Physik / Bewegung je Stil ---
      const jumpPower =
        (0.24 + 0.2 * intensity) *
        fig.jumpStrength *
        (fx.jumpScale ?? 1) *
        (fx.punchScale ?? 1) *
        h *
        (reduced ? 0 : 1)
      const hasJumpStyles = fig.motionStyle === 'bounce' || fig.motionStyle === 'pulse' || fig.motionStyle === 'spin'

      if (inst.jumpAt >= 0 && pt >= inst.jumpAt) {
        inst.jumpAt = -1
        if (inst.grounded && hasJumpStyles && (fx.formation === 'stage' || fx.formation === 'mirror')) {
          const p = fig.motionStyle === 'pulse' ? 0.35 : 1
          // Konzert: nahezu einheitliche Sprunghöhe (Crowd springt im Takt),
          // Downbeat gibt noch einen Extra-Stoß obendrauf.
          const uniformity = fx.concert ? 0.95 + inst.randA * 0.1 : 0.75 + inst.randA * 0.5
          inst.vy = -(jumpPower * p * uniformity * (fx.concert && audio.isDownbeat ? 1.35 : 1))
          inst.grounded = false
          inst.squashY = fx.concert ? 1.38 : 1.22
          inst.squashVY = 0
          if (fig.motionStyle === 'spin') inst.rot += (inst.randB > 0.5 ? 1 : -1) * Math.PI * 2
        } else if (fig.motionStyle === 'bounce' || fig.motionStyle === 'spin') {
          inst.scalePop = 1
        }
      }

      if (fx.formation === 'screensaver') {
        const sz = this.figureSize(fig, fx, n)
        if (inst.speedBase === 0) {
          inst.speedBase = Math.min(w, h) * (0.13 + inst.randB * 0.17)
          const ang = inst.phase * Math.PI * 2
          inst.vx = Math.cos(ang) * inst.speedBase
          inst.vy = Math.sin(ang) * inst.speedBase * 0.7
          inst.x = w * (0.15 + inst.randA * 0.7)
          inst.y = h * (0.15 + inst.randB * 0.7)
        }
        // Tempo Richtung Zielwert ziehen (Bass treibt, Reduced Motion bremst).
        const targetSpeed = inst.speedBase * (reduced ? 0.35 : 1) * (0.8 + 0.45 * audio.bass)
        const curSpeed = Math.hypot(inst.vx, inst.vy)
        if (curSpeed > 0.01) {
          const k = targetSpeed / curSpeed
          const mix = 1 - Math.exp(-dtRaw * 1.5)
          inst.vx += (inst.vx * k - inst.vx) * mix
          inst.vy += (inst.vy * k - inst.vy) * mix
        }
        const stepped = bounceStep({ x: inst.x, y: inst.y }, { x: inst.vx, y: inst.vy }, dtRaw, {
          minX: sz.w * 0.3,
          maxX: w - sz.w * 0.3,
          minY: sz.h * 0.3,
          maxY: h - sz.h * 0.3
        })
        inst.x = stepped.pos.x
        inst.y = stepped.pos.y
        inst.vx = stepped.vel.x
        inst.vy = stepped.vel.y
        if (stepped.hitX || stepped.hitY) inst.scalePop = Math.max(inst.scalePop, 0.5)
      } else if (fx.formation === 'flyby') {
        const sz = this.figureSize(fig, fx, n)
        const dir = inst.randB > 0.5 ? 1 : -1
        const spd = w * (0.3 + 0.35 * inst.randA) * (reduced ? 0.35 : 1) * (0.7 + 0.5 * audio.energy)
        inst.x += dir * spd * dtRaw
        if (dir > 0 && inst.x > w + sz.w * 0.6) inst.x = -sz.w * 0.6
        if (dir < 0 && inst.x < -sz.w * 0.6) inst.x = w + sz.w * 0.6
        inst.y = h * (0.18 + inst.randB * 0.6) + Math.sin(t * (0.9 + inst.randA) + inst.phase * 6.28) * h * 0.03
        inst.mirrorFlip = dir < 0
      } else if ((fx.formation === 'stage' || fx.formation === 'mirror') && hasJumpStyles) {
        if (!inst.grounded) {
          // Echtzeit-Physik: Sprungdauer bleibt beat-getaktet, unabhängig von Speed.
          inst.vy += gravity * dtRaw
          inst.y += inst.vy * dtRaw
          if (inst.y >= ay) {
            inst.y = ay
            inst.vy = 0
            inst.grounded = true
            inst.squashY = fx.concert ? 0.58 : 0.68
            inst.squashVY = 0
          }
        } else {
          inst.y = ay
        }
        // Mitten-Wippen seitlich
        inst.x = ax + Math.sin(t * 1.9 + pairPhase * 6.28) * (3 + 10 * audio.mid) * Math.min(1.5, intensity)
      } else if (fig.motionStyle === 'float' || fx.formation === 'weightless' || fx.formation === 'orbit') {
        // Sanfte Feder-Anker (zweite Ordnung, framerate-unabhängig).
        const nx = springStep({ value: inst.x, vel: inst.vx }, ax, dtRaw, 36, 11)
        const ny = springStep({ value: inst.y, vel: inst.vy }, ay, dtRaw, 36, 11)
        inst.x = nx.value
        inst.vx = nx.vel
        inst.y = ny.value
        inst.vy = ny.vel
        if (inst.jumpAt === -2) inst.jumpAt = -1
        if (audio.kick && fig.motionStyle === 'bounce' && !reduced) {
          inst.vy -= h * 0.05 * fig.jumpStrength
          inst.scalePop = Math.max(inst.scalePop, 0.7)
        }
      } else {
        // sway/pulse ohne Bühne: am Anker kleben, nur Display-Animation
        inst.x += (ax - inst.x) * Math.min(1, dtRaw * 6)
        inst.y += (ay - inst.y) * Math.min(1, dtRaw * 6)
      }

      // Stil-Extra-Animation (reine Anzeige, kein State-Chaos)
      let displayRot = 0
      if (fig.motionStyle === 'spin' && !inst.grounded) {
        displayRot = inst.rot * 0 // Rotation läuft über squash/phase, Kreisel-Effekt s.u.
      }
      displayRot += Math.sin(t * 2.2 + inst.phase * 6.28) * 0.05 * (0.4 + audio.mid)
      displayRot += Math.sin(t * 3.1 + inst.phase * 4) * 0.03 * audio.high * fx.pulseCap
      if (fx.formation === 'orbit') displayRot += Math.sin(t * 0.8 + inst.phase * 6.28) * 0.12
      displayRot += inst.lean
      // Top-Snare-Akzent: einmaliger, deterministischer Rotationsrichtungs-
      // Impuls (Richtung aus Snare-Zähler, gedeckelt durch Engine-Cooldown).
      if (audio.snare && audio.snareCount !== this.lastSnareCount) {
        this.lastSnareCount = audio.snareCount
      }
      if ((audio.snarePulse ?? 0) > 0.01 || (audio.snareAccentPulse ?? 0) > 0.01) {
        // Jede Snare: dezenter Richtungsimpuls; Top-Snare-Akzent (max. 1/1,2 s)
        // einmalig stärker – nie parallel zum Drop-Hero.
        const dir = audio.snareCount % 2 === 0 ? 1 : -1
        displayRot += dir * ((audio.snarePulse ?? 0) * 0.035 + (audio.snareAccentPulse ?? 0) * 0.09)
      }
      if (fig.motionStyle === 'spin') {
        displayRot += Math.sin(t * 1.4 + inst.phase * 6.28) * 0.35 * (inst.grounded ? 0.3 : 1)
      }
      inst.rot = displayRot

      // Squash-&-Stretch-Feder (zweite Ordnung, framerate-unabhängig)
      const sq = springStep({ value: inst.squashY, vel: inst.squashVY }, 1, dt, 120, 11)
      inst.squashY = Math.max(0.55, Math.min(1.45, sq.value))
      inst.squashVY = sq.vel

      inst.scalePop *= Math.exp(-dt * 7)
      if (fig.motionStyle === 'pulse') {
        inst.scalePop = Math.max(inst.scalePop, clamp01(audio.bass - 0.25) * 0.7 * fx.pulseCap)
      }
    })
  }

  private figureSize(fig: ResolvedFigure, fx: SceneFx, count = 1): { w: number; h: number } {
    const base = Math.max(52, Math.min(210, Math.min(this.logicalW, this.logicalH) * 0.155))
    const sizeScale = (0.72 + 0.28 * Math.min(1.2, fx.intensity)) * fig.scale
    const aspect = fig.width > 0 && fig.height > 0 ? fig.width / fig.height : 1
    let w: number
    let h: number
    if (aspect >= 1) {
      w = base * sizeScale * Math.min(1.6, aspect)
      h = base * sizeScale
    } else {
      w = base * sizeScale
      h = (base * sizeScale) / Math.max(0.2, aspect)
    }
    // Auf der Bühne darf die Reihe nicht über die Breite hinauswachsen.
    if (fx.formation === 'stage' || fx.formation === 'mirror') {
      const maxW = ((this.logicalW * 0.92) / Math.max(1, count)) * 1.15
      if (w > maxW) {
        const k = maxW / w
        w *= k
        h *= k
      }
    }
    return { w, h }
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

    const list = this.order.map((id) => this.instances.get(id)).filter((v): v is Instance => Boolean(v))
    const groundY = this.logicalH * 0.9
    // Langsame Hold-Pitch-Farbtemperatur (nur während Hold, kein Beat-Flackern).
    const holdAmt = clamp01(this.holdLiftSpring.value)
    const auraCol = lerpRgb(fx.palette.accent, fx.palette.primary, clamp01((audio.holdPitchNorm ?? 0) * holdAmt * 0.55))

    for (const inst of list) {
      const fig = inst.figure
      const { w: fw, h: fh } = this.figureSize(fig, fx, list.length)
      const pop = 1 + Math.min(1.6, inst.scalePop) * 0.14 * fx.pulseCap
      const squashX = 1 / Math.max(0.6, inst.squashY)
      const flip = (fig.flipX ? -1 : 1) * (inst.mirrorFlip ? -1 : 1)
      // Finale Deformation sanity-klemmen (Pop × Squash darf nicht ausarten),
      // die eigentliche Reaktionsstärke (Sprung/Zoom) bleibt unbegrenzt per Slider.
      const scaleX = Math.max(-1.6, Math.min(1.6, flip * squashX * pop))
      // Gehaltener Ton: Figuren schweben statt zu hüpfen – Aufstieg mit der
      // Tonhöhe, dezente Streckung, feines Vibrato-Wackeln. Reiner
      // Render-Offset: Die Sprung-Physik (Echtzeit-Uhr) bleibt unberührt,
      // beim Zurücksetzen des Tons fallen die Figuren nahtlos in den Takt.
      const holdStrength = clamp01(Math.max(audio.leadHold ?? 0, audio.padHold ?? 0) * (fx.holdScale ?? 1))
      const holdLiftAmt = clamp01(this.holdLiftSpring.value)
      const liftPx = holdLiftAmt * fh * (0.25 + 0.55 * clamp01(audio.holdPitchNorm ?? 0)) * fig.jumpStrength
      const wobble = Math.sin(this.time * 34 + inst.phase * 6.28) * 2.5 * clamp01(audio.holdVibrato ?? 0) * holdLiftAmt
      const scaleY = Math.max(0.45, Math.min(1.5, inst.squashY * pop * (1 + 0.1 * holdLiftAmt)))
      const bob = fig.motionStyle === 'float' ? Math.sin(this.time * 1.3 + inst.phase * 6.28) * fh * 0.04 : 0
      // Auf der Bühne steht die Figur mit den „Füßen“ auf der Linie (Anker = Mitte → hochsetzen).
      const groundOffset =
        fx.formation === 'stage' || fx.formation === 'mirror' ? fh * 0.42 : 0
      const drawY = inst.y + bob - groundOffset - liftPx
      const drawX = inst.x + wobble

      // Schatten auf der Bühnenlinie (Bühne/Spiegel)
      if (fx.formation === 'stage' || fx.formation === 'mirror') {
        const above = Math.max(0, groundY - drawY)
        const shadowScale = clamp01(1 - above / (this.logicalH * 0.45))
        ctx.save()
        ctx.fillStyle = cssColor(auraCol, 0.16 + 0.2 * shadowScale)
        ctx.beginPath()
        ctx.ellipse(drawX, groundY + fh * 0.06, fw * 0.34 * (0.6 + 0.4 * shadowScale), fh * 0.05, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      if (fig.animated && fig.animatedUrl) {
        const el = this.animatedEls.get(fig.id)
        if (el) {
          el.style.width = `${fw}px`
          el.style.height = `${fh}px`
          el.style.transform = `translate3d(${drawX - fw / 2}px, ${drawY - fh / 2}px, 0) rotate(${inst.rot}rad) scale(${scaleX.toFixed(3)}, ${scaleY.toFixed(3)})`
          el.style.opacity = '1'
          // Aura beim Schweben: Cover-Farb-Wurfschatten wächst mit dem Hold.
          if (holdLiftAmt > 0.05) {
            el.style.filter = `drop-shadow(0 10px 18px ${cssColor(auraCol, 0.25 + 0.4 * holdLiftAmt)})`
          } else if (!fx.gentle || fx.concert) {
            el.style.filter = `drop-shadow(0 8px 16px ${cssColor(fx.palette.accent, 0.4)})`
          } else {
            el.style.filter = ''
          }
        }
        continue
      }

      ctx.save()
      ctx.translate(drawX, drawY)
      ctx.rotate(inst.rot)
      ctx.scale(scaleX, scaleY)
      if (!fx.gentle || fx.concert || holdLiftAmt > 0.25) {
        ctx.shadowColor = cssColor(auraCol, 0.45)
        ctx.shadowBlur =
          holdLiftAmt > 0.25 ? Math.min(36, fw * (0.12 + 0.2 * holdLiftAmt)) : Math.min(30, fw * 0.14)
      }
      if (fig.img && fig.img.naturalWidth > 0) {
        if (fig.mask !== 'original') {
          ctx.beginPath()
          if (fig.mask === 'circle') {
            ctx.arc(0, 0, Math.min(fw, fh) / 2, 0, Math.PI * 2)
          } else {
            ctx.roundRect(-fw / 2, -fh / 2, fw, fh, Math.min(fw, fh) * 0.22)
          }
          ctx.clip()
        }
        ctx.drawImage(fig.img, -fw / 2, -fh / 2, fw, fh)
      }
      ctx.restore()
    }

    // Konfetti-Partikel (Konzert-Profil, Hi-Hat-Transienten)
    if (this.particles.length > 0) {
      const colors = [fx.palette.primary, fx.palette.secondary, fx.palette.accent]
      for (const p of this.particles) {
        const alpha = clamp01(p.life / p.maxLife) * 0.9
        ctx.save()
        ctx.translate(p.x, p.y)
        ctx.rotate(p.rot)
        ctx.fillStyle = cssColor(colors[p.slot] ?? fx.palette.accent, alpha)
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2)
        ctx.restore()
      }
    }
  }

  dispose(): void {
    for (const el of this.animatedEls.values()) el.remove()
    this.animatedEls.clear()
    // Figures-Canvas leeren: Die naechste Szene im Slot (z. B. GL/Fraktal
    // im bgHost) malt selbst nicht aufs figuresCanvas - ein stehen
    // gelassener Frame wuerde sonst als Ueberlagerung sichtbar bleiben.
    if (this.canvas) {
      try {
        this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height)
      } catch {
        // Canvas ohne 2D-Kontext - nichts zu leeren.
      }
    }
    this.particles = []
    this.instances.clear()
    this.order = []
    this.canvas = null
    this.animatedLayer = null
    this.holdLiftSpring.reset(0)
    this.particleSeq = 0
    this.lastHatCount = -1
    this.lastSnareCount = -1
  }
}
