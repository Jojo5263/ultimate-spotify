import type { AudioState } from './audioEngine'
import { FractalScene } from './fractalScene'
import { SpriteArena } from './spriteArena'
import type { SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * Mix-Modus: gedimmter Fraktal-Hintergrund + springende Figuren davor.
 * Komposition zweier Szenen im selben Slot.
 */
export class MixScene implements VisualScene {
  readonly id = 'mix'
  readonly name = 'Mix · Fraktal + Figuren'
  readonly category = 'mix' as const

  private readonly fractal = new FractalScene('julia', { dimmed: true, idSuffix: ':mix' })
  private readonly arena = new SpriteArena()

  init(ctx: SceneContext): void {
    this.fractal.init(ctx)
    this.arena.init(ctx)
  }

  update(dt: number, audio: AudioState, fx: SceneFx): void {
    this.fractal.update(dt, audio, fx)
    this.arena.update(dt, audio, fx)
  }

  render(): void {
    this.fractal.render()
    this.arena.render()
  }

  resize(width: number, height: number, scale: number): void {
    this.fractal.resize(width, height, scale)
    this.arena.resize(width, height, scale)
  }

  dispose(): void {
    this.fractal.dispose()
    this.arena.dispose()
  }
}
