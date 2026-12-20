import type { VisualFormation } from '@shared/types'
import type { AudioState } from './audioEngine'
import { FractalScene, type FractalPreset } from './fractalScene'
import { MixScene } from './mixScene'
import type { PaletteRgb } from './palette'
import { SpriteArena } from './spriteArena'
import { IlluminatiScene } from './illuminatiScene'
import { MlgScene } from './mlgScene'
import type { FigureMask, FigureMotionStyle } from './customAssets'

/**
 * Szenen-Plugin-Interface. Neue Szenen = Klasse mit diesem Interface +
 * Eintrag in `createScene`. Der AutoDirector und die Stage sprechen nur
 * über dieses Interface und die SceneFx-Daten.
 */

export type SceneContext = {
  /** Host für den Hintergrund-Canvas (Fraktal). */
  bgHost: HTMLElement
  /** Canvas-2D für statische/eingebaute Figuren. */
  figuresCanvas: HTMLCanvasElement
  /** DOM-Layer für animierte GIF/WebP-Figuren (<img>, nativ animiert). */
  animatedLayer: HTMLElement
}

export type ResolvedFigure = {
  id: string
  /** Nur bei statischen Custom-Bildern: geladenes Bitmap. */
  img?: HTMLImageElement | null
  /** Nur bei animierten GIF/WebP: Object-URL für das animierte <img>. */
  animatedUrl?: string
  animated: boolean
  width: number
  height: number
  name: string
  scale: number
  motionStyle: FigureMotionStyle
  jumpStrength: number
  flipX: boolean
  mask: FigureMask
}

export type SceneFx = {
  timeSec: number
  /** Aktuell angezeigte (weich interpolierte) Palette. */
  palette: PaletteRgb
  /** Ziel-Palette (Cover oder Preset). */
  paletteTarget: PaletteRgb
  /** Effektive Intensität (Sanfte Dynamik/Reduced Motion bereits angewandt). */
  intensity: number
  /** Deckel für Beat-Impulse/Helligkeit (Flash-Schutz). */
  pulseCap: number
  gentle: boolean
  /** Techno-Konzert-Profil aktiv (wirklich flashy, Deckel aufgehoben). */
  concert: boolean
  reducedMotion: boolean
  /** Globale Animations-Geschwindigkeit (0.5–2). */
  speed: number
  /** Beat-Wucht: Stärke der Kick-Pulse in Zoom/Sprüngen (0–2). */
  punchScale: number
  /** Globale Figuren-Sprungstärke (0–2). */
  jumpScale: number
  /** Laser-/Beam-Stärke (0–2). */
  beamScale: number
  /** Reaktion auf gehaltene Töne (0–1, 0 = aus). */
  holdScale: number
  formation: VisualFormation
  figures: ResolvedFigure[]
  maxFigures: number
  /** Zeichenfläche in CSS-Pixeln. */
  viewport: { width: number; height: number }
}

export interface VisualScene {
  id: string
  name: string
  category: 'fractal' | 'figures' | 'mix' | 'illuminati' | 'mlg'
  init(ctx: SceneContext): void
  update(dt: number, audio: AudioState, fx: SceneFx): void
  render(): void
  /** CSS-Maße + effektive Skalierung (DPR × Qualitätsfaktor). */
  resize(width: number, height: number, scale: number): void
  dispose(): void
}

export const SCENE_DISPLAY_NAMES: Record<string, string> = {
  'fractal:julia': 'Fraktal · Julia',
  'fractal:kaleido': 'Fraktal · Kaleidoskop',
  'fractal:waves': 'Fraktal · Wellen',
  figures: 'Figuren',
  mix: 'Mix',
  illuminati: 'Illuminati · Synthwave',
  mlg: 'MLG · Illuminati'
}

export function sceneDisplayName(key: string): string {
  return SCENE_DISPLAY_NAMES[key] ?? (key.startsWith('fractal:') ? 'Fraktal' : 'Visuals')
}

/** Szenen-Schlüssel → Instanz. 'mix' komponiert Fraktal-Hintergrund + Figuren. */
export function createScene(key: string): VisualScene {
  if (key === 'figures') return new SpriteArena()
  if (key === 'mix') return new MixScene()
  if (key === 'illuminati') return new IlluminatiScene()
  if (key === 'mlg') return new MlgScene()
  if (key.startsWith('fractal:')) {
    const preset = key.slice('fractal:'.length) as FractalPreset
    if (preset === 'kaleido' || preset === 'waves' || preset === 'julia') {
      return new FractalScene(preset)
    }
  }
  return new FractalScene('julia')
}
