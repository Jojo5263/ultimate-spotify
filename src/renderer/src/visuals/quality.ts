import { MAX_DEVICE_PIXEL_RATIO } from './config.ts'

/**
 * Adaptive Render-Qualität: Deckel für devicePixelRatio je Stufe und
 * FPS-Wächter im Auto-Modus (senkt die interne Auflösung schrittweise,
 * wenn die FPS länger unter ~45 fallen; hebt sie bei Reserve wieder an).
 */

export type QualityLevel = 'auto' | 'low' | 'medium' | 'high'

const AUTO_MULTIPLIERS = [1, 0.85, 0.7, 0.55, 0.45]
const LOW_FPS = 45
const HIGH_FPS = 57
const STEP_DOWN_AFTER_SEC = 2
const STEP_UP_AFTER_SEC = 5

/**
 * Eingestellte Ziel-Bildrate normalisieren: `0`/unset = Anzeige-Takt
 * (unbegrenzt), sonst die erlaubten Stufen. Werte außerhalb werden auf
 * die nächstliegende Stufe gezogen.
 */
export function resolveVisualTargetFps(value: number | undefined | null): number {
  if (value === undefined || value === null || !Number.isFinite(value) || value <= 0) return 0
  const allowed = [24, 30, 60, 120]
  let best = allowed[0]
  for (const fps of allowed) {
    if (Math.abs(fps - value) < Math.abs(best - value)) best = fps
  }
  return best
}

export class QualityScaler {
  private readonly level: QualityLevel
  private autoIndex = 0
  private lowTime = 0
  private highTime = 0
  /** 0 = Anzeige-Takt (unbegrenzt); sonst unterhalb dieser Rate nachlassen. */
  private targetFps = 0

  constructor(level: QualityLevel) {
    this.level = level
  }

  /** Ziel-Bildrate setzen (beeinflusst die FPS-Schwellen des Auto-Modus). */
  setTargetFps(fps: number): void {
    this.targetFps = resolveVisualTargetFps(fps)
  }

  /** FPS unterhalb dessen die Auflösung abgesenkt wird. */
  private get lowFpsThreshold(): number {
    return this.targetFps > 0 ? Math.min(LOW_FPS, this.targetFps * 0.75) : LOW_FPS
  }

  /** FPS oberhalb dessen die Auflösung wieder angehoben wird. */
  private get highFpsThreshold(): number {
    return this.targetFps > 0 ? Math.min(HIGH_FPS, this.targetFps * 0.95) : HIGH_FPS
  }

  get multiplier(): number {
    if (this.level === 'low') return 0.55
    if (this.level === 'medium') return 0.8
    if (this.level === 'high') return 1
    return AUTO_MULTIPLIERS[this.autoIndex]
  }

  get dprCap(): number {
    if (this.level === 'low') return 1
    if (this.level === 'medium') return 1.25
    if (this.level === 'high') return 2
    return 1.5
  }

  /** Effektive Pixel-Ratio für ein CSS-Maß (nie über dem globalen Deckel). */
  effectiveDpr(devicePixelRatio: number): number {
    const raw = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
    return Math.min(raw, this.dprCap, MAX_DEVICE_PIXEL_RATIO) * this.multiplier
  }

  /** Interne Canvas-Maße aus CSS-Maßen ableiten (mindestens 2×2). */
  resolve(cssWidth: number, cssHeight: number, devicePixelRatio: number): { width: number; height: number } {
    const dpr = this.effectiveDpr(devicePixelRatio)
    return {
      width: Math.max(2, Math.round(cssWidth * dpr)),
      height: Math.max(2, Math.round(cssHeight * dpr))
    }
  }

  /** Mit gemessener FPS füttern; passt im Auto-Modus die Stufe an. */
  observeFps(fps: number, dtSec: number): void {
    if (this.level !== 'auto' || !Number.isFinite(fps) || fps <= 0) return
    if (fps < this.lowFpsThreshold) {
      this.lowTime += dtSec
      this.highTime = 0
      if (this.lowTime >= STEP_DOWN_AFTER_SEC && this.autoIndex < AUTO_MULTIPLIERS.length - 1) {
        this.autoIndex += 1
        this.lowTime = 0
      }
    } else if (fps > this.highFpsThreshold) {
      this.highTime += dtSec
      this.lowTime = 0
      if (this.highTime >= STEP_UP_AFTER_SEC && this.autoIndex > 0) {
        this.autoIndex -= 1
        this.highTime = 0
      }
    } else {
      this.lowTime = 0
      this.highTime = 0
    }
  }

  reset(): void {
    this.autoIndex = 0
    this.lowTime = 0
    this.highTime = 0
  }
}
