import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import type { SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * Minimale WebGL-Basis für die Shader-Szenen (Wave 2):
 * Fullscreen-Dreieck, lazy Kompilierung beim ersten Render,
 * Cover-Textur-Upload mit CORS-Catch (Fallback flag uUseTex=0 →
 * Shader zeichnet prozedural aus der Palette), einheitliche
 * Uniforms aus dem FrameAudioState, kontextverlust-sicheres
 * Verhalten und vollständiges Dispose (Programm/Textur/Buffer).
 * Ohne WebGL (oder in Node-Tests) rendert ein 2D-Fallback.
 */

export type UniformValue = number | [number, number] | [number, number, number] | [number, number, number, number]

export type GlSceneConfig = {
  id: string
  name: string
  category: VisualScene['category']
  fragment: string
  /** Interne Auflösung relativ zur Stage-Qualität (默认 1, schwere Szenen 0.75). */
  renderScale?: number
  /** Albumcover-Textur als uTex binden (mit Fallback). */
  useCover?: boolean
}

const VERT = `
attribute vec2 p;
varying vec2 vUv;
void main() {
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`

type Gl = WebGLRenderingContext | WebGL2RenderingContext

export abstract class GlShaderScene implements VisualScene {
  readonly id: string
  readonly name: string
  readonly category: VisualScene['category']
  protected readonly config: GlSceneConfig

  private canvas: HTMLCanvasElement | null = null
  private ownCanvas = false
  private coverCanvas: HTMLCanvasElement | null = null
  private gl: Gl | null = null
  private program: WebGLProgram | null = null
  private buffer: WebGLBuffer | null = null
  private texture: WebGLTexture | null = null
  private textureSource: HTMLCanvasElement | null = null
  private textureVersion = ''
  private textureOk = false
  private usable = false
  private lost = false
  private compiled = false
  private uniforms = new Map<string, WebGLUniformLocation | null>()
  private logicalW = 2
  private logicalH = 2
  private time = 0
  private lastAudio: AudioState | null = null
  private lastFx: SceneFx | null = null

  private onContextLost = (e: Event): void => {
    e.preventDefault()
    this.lost = true
  }

  private onContextRestored = (): void => {
    this.lost = false
    this.compiled = false
    this.usable = false
    this.textureSource = null
  }

  constructor(config: GlSceneConfig) {
    this.config = config
    this.id = config.id
    this.name = config.name
    this.category = config.category
  }

  /** Szenen-spezifische Uniforms (zusätzlich zu den Basis-Uniforms). */
  protected abstract buildUniforms(audio: AudioState, fx: SceneFx, timeS: number): Record<string, UniformValue>

  init(ctx: SceneContext): void {
    this.coverCanvas = ctx.coverCanvas ?? null
    // Eigenes WebGL-Canvas im bgHost (wie FractalScene): Das geteilte
    // figuresCanvas wird durch 2D-Szenen (SpriteArena & Co.) auf einen
    // 2D-Kontext festgelegt – WebGL darauf wäre für immer gesperrt
    // (Szenen zeigten dann nur noch den Fallback-Text).
    let canvas: HTMLCanvasElement | null = null
    const host = ctx.bgHost
    if (host && typeof document !== 'undefined' && typeof host.appendChild === 'function') {
      canvas = document.createElement('canvas')
      canvas.className = 'sp-visual-bg-canvas'
      canvas.setAttribute('aria-hidden', 'true')
      host.appendChild(canvas)
      this.ownCanvas = true
    } else {
      canvas = ctx.figuresCanvas
      this.ownCanvas = false
    }
    this.canvas = canvas
    if (this.canvas && typeof this.canvas.addEventListener === 'function') {
      this.canvas.addEventListener('webglcontextlost', this.onContextLost)
      this.canvas.addEventListener('webglcontextrestored', this.onContextRestored)
    }
  }

  resize(width: number, height: number, scale = 1): void {
    this.logicalW = Math.max(2, width)
    this.logicalH = Math.max(2, height)
    const factor = (this.config.renderScale ?? 1) * Math.max(0.1, scale)
    if (this.canvas) {
      this.canvas.width = Math.max(2, Math.round(width * factor))
      this.canvas.height = Math.max(2, Math.round(height * factor))
    }
  }

  update(dt: number, audio: AudioState, fx: SceneFx): void {
    this.lastAudio = audio
    this.lastFx = fx
    const dtSec = Math.max(0, Math.min(0.05, dt))
    this.time += dtSec * (fx.reducedMotion ? 0.25 : fx.speed)
  }

  private compile(gl: Gl): boolean {
    const makeShader = (type: number, src: string): WebGLShader | null => {
      const shader = gl.createShader(type)
      if (!shader) return null
      gl.shaderSource(shader, src)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        try {
          console.warn('[glScene] shader compile failed:', gl.getShaderInfoLog(shader))
        } catch {
          // ignore
        }
        gl.deleteShader(shader)
        return null
      }
      return shader
    }
    try {
      const vs = makeShader(gl.VERTEX_SHADER, VERT)
      const fs = makeShader(gl.FRAGMENT_SHADER, this.config.fragment)
      if (!vs || !fs) return false
      const program = gl.createProgram()
      if (!program) return false
      gl.attachShader(program, vs)
      gl.attachShader(program, fs)
      gl.linkProgram(program)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        try {
          console.warn('[glScene] program link failed:', gl.getProgramInfoLog(program))
        } catch {
          // ignore
        }
        gl.deleteProgram(program)
        return false
      }
      this.program = program
      const buffer = gl.createBuffer()
      if (!buffer) return false
      this.buffer = buffer
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
      const loc = gl.getAttribLocation(program, 'p')
      if (loc >= 0) {
        gl.enableVertexAttribArray(loc)
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
      }
      this.uniforms.clear()
      return true
    } catch {
      return false
    }
  }

  private ensureGL(): boolean {
    if (this.lost) return false
    if (this.usable && this.compiled) return true
    const canvas = this.canvas
    if (!canvas || typeof canvas.getContext !== 'function') return false
    if (!this.gl) {
      let gl: Gl | null = null
      try {
        gl = (canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false }) ||
          canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false })) as Gl | null
      } catch {
        gl = null
      }
      if (!gl || typeof gl.createShader !== 'function' || typeof gl.getShaderParameter !== 'function') return false
      this.gl = gl
    }
    if (!this.compiled) {
      this.compiled = true
      this.usable = this.compile(this.gl)
      if (!this.usable) {
        this.gl = null
        return false
      }
    }
    return this.usable
  }

  private uploadCover(gl: Gl): void {
    const source = this.coverCanvas
    if (!source) return
    const version = source.dataset?.version ?? ''
    if (source === this.textureSource && version === this.textureVersion) return
    this.textureSource = source
    this.textureVersion = version
    this.textureOk = false
    try {
      if (!this.texture) this.texture = gl.createTexture()
      if (!this.texture) return
      gl.bindTexture(gl.TEXTURE_2D, this.texture)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
      this.textureOk = true
    } catch {
      this.textureOk = false
    }
  }

  private setUniform(gl: Gl, name: string, value: UniformValue): void {
    let loc = this.uniforms.get(name)
    if (loc === undefined) {
      loc = gl.getUniformLocation(this.program as WebGLProgram, name)
      this.uniforms.set(name, loc)
    }
    if (!loc) return
    if (typeof value === 'number') gl.uniform1f(loc, value)
    else if (value.length === 2) gl.uniform2f(loc, value[0], value[1])
    else if (value.length === 3) gl.uniform3f(loc, value[0], value[1], value[2])
    else gl.uniform4f(loc, value[0], value[1], value[2], value[3])
  }

  render(): void {
    const canvas = this.canvas
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!canvas || !fx || !audio) return
    if (!this.ensureGL() || !this.gl || !this.program) {
      this.drawFallback2d(canvas, fx)
      return
    }
    const gl = this.gl
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.useProgram(this.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    const pLoc = gl.getAttribLocation(this.program, 'p')
    if (pLoc >= 0) {
      gl.enableVertexAttribArray(pLoc)
      gl.vertexAttribPointer(pLoc, 2, gl.FLOAT, false, 0, 0)
    }
    const cap = fx.pulseCap
    const common: Record<string, UniformValue> = {
      uResolution: [Math.max(1, canvas.width), Math.max(1, canvas.height)],
      uTime: this.time,
      uPaletteA: fx.palette.primary,
      uPaletteB: fx.palette.secondary,
      uPaletteC: fx.palette.accent,
      uSub: clamp01(audio.sub ?? 0),
      uBass: clamp01(audio.bass ?? 0),
      uMid: clamp01(audio.mid ?? 0),
      uHigh: clamp01(audio.high ?? 0),
      uEnergy: clamp01(audio.energy ?? 0),
      uKick: clamp01(audio.kickPulse ?? 0) * cap,
      uHat: clamp01(audio.hatPulse ?? 0) * cap,
      uSnare: clamp01(audio.snarePulse ?? 0) * cap,
      uAccent: clamp01(audio.snareAccentPulse ?? 0) * cap,
      uDrop: clamp01(audio.dropPulse ?? 0) * cap,
      uBeatPhase: audio.beatPhase ?? 0,
      uBarPhase: audio.barPhase ?? 0,
      uFlow: [audio.flowX ?? 1, audio.flowY ?? 0],
      uHolds: [clamp01(audio.bassHold ?? 0), clamp01(audio.leadHold ?? 0) * fx.holdScale, clamp01(audio.padHold ?? 0) * fx.holdScale],
      uPitch: clamp01(audio.holdPitchNorm ?? 0),
      uTension: clamp01(audio.holdTension ?? 0),
      uVibrato: clamp01(audio.holdVibrato ?? 0),
      uRelease: clamp01(audio.holdReleasePulse ?? 0),
      uMacro: clamp01(audio.macroEnergy ?? 0),
      uGentle: fx.gentle || fx.reducedMotion ? 1 : 0,
      uConcert: fx.concert ? 1 : 0
    }
    const extra = this.buildUniforms(audio, fx, this.time)
    for (const key of Object.keys(common)) this.setUniform(gl, key, common[key])
    for (const key of Object.keys(extra)) this.setUniform(gl, key, extra[key])
    if (this.config.useCover) {
      this.uploadCover(gl)
      gl.activeTexture(gl.TEXTURE0)
      if (this.texture) gl.bindTexture(gl.TEXTURE_2D, this.texture)
      this.setUniform(gl, 'uUseTex', this.textureOk ? 1 : 0)
      const texLoc = gl.getUniformLocation(this.program as WebGLProgram, 'uTex')
      if (texLoc) gl.uniform1i(texLoc, 0)
    } else {
      this.setUniform(gl, 'uUseTex', 0)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** 2D-Platzhalter, wenn WebGL nicht verfügbar ist (nie Fehler werfen). */
  private drawFallback2d(canvas: HTMLCanvasElement, fx: SceneFx): void {
    try {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const grad = ctx.createLinearGradient(0, 0, 0, canvas.height)
      grad.addColorStop(0, '#0a0514')
      grad.addColorStop(1, '#160a2e')
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.strokeStyle = 'rgba(255,255,255,0.16)'
      ctx.lineWidth = 1.5
      for (let i = 1; i < 14; i += 1) {
        ctx.beginPath()
        ctx.arc(canvas.width / 2, canvas.height / 2, i * canvas.height * 0.045, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.font = '700 ' + Math.max(12, canvas.height * 0.028) + 'px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillStyle = 'rgba(255,255,255,0.5)'
      ctx.fillText(this.name, canvas.width / 2, canvas.height * 0.93)
      void fx
    } catch {
      // Fallback ist optional – nie crashen.
    }
  }

  dispose(): void {
    const canvas = this.canvas
    if (canvas && typeof canvas.removeEventListener === 'function') {
      canvas.removeEventListener('webglcontextlost', this.onContextLost)
      canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    }
    if (this.gl) {
      try {
        if (this.texture) this.gl.deleteTexture(this.texture)
        if (this.buffer) this.gl.deleteBuffer(this.buffer)
        if (this.program) this.gl.deleteProgram(this.program)
      } catch {
        // Kontext evtl. schon weg – nichts zu tun.
      }
    }
    this.texture = null
    this.buffer = null
    this.program = null
    this.gl = null
    this.usable = false
    this.compiled = false
    this.textureSource = null
    this.textureVersion = ''
    this.textureOk = false
    this.uniforms.clear()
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
    this.coverCanvas = null
    this.lastFx = null
    this.lastAudio = null
  }
}
