import type { AudioState } from './audioEngine'
import { clamp01 } from './config'
import { cssColor } from './palette'
import type { SceneContext, SceneFx, VisualScene } from './scenes'

/**
 * Fraktal-Szene (Hintergrund): WebGL-Shader (WebGL2/WebGL, GLSL ES 1.00)
 * mit drei Presets – morphendes Julia-Fraktal, Kaleidoskop-Tunnel und
 * rekursive Geometrie-Wellen. Ohne WebGL (oder nach Context-Loss) greift
 * ein Canvas-2D-Kaleidoskop-Fallback, damit nie ein schwarzer Screen bleibt.
 *
 * Musik-Mapping: Bass → Zoom/Pulse, Mitten → Symmetrie/Julia-Konstante,
 * Höhen → Glow/Farbverschiebung, Beat → gedämpfter Impuls (Flash-Deckel
 * kommt aus `fx.pulseCap`, gesetzt von den Sanfte-Dynamik-Einstellungen).
 */

export type FractalPreset = 'julia' | 'kaleido' | 'waves'

const PRESET_INDEX: Record<FractalPreset, number> = { julia: 0, kaleido: 1, waves: 2 }

const VERT = `
attribute vec2 aPos;
varying vec2 vPos;
void main() {
  vPos = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const FRAG = `
precision highp float;
varying vec2 vPos;
uniform vec2 uRes;
uniform float uTime;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uBeat;
uniform float uEnergy;
uniform float uPreset;
uniform float uDim;
uniform float uFlashCap;
uniform float uLyric;
uniform float uConcert;
uniform float uBeamScale;
uniform float uBeatPhase;
uniform float uBeatFloat;
uniform float uDrop;
uniform float uDropShock;
uniform float uSnare;
uniform float uDownbeat;
uniform float uHoldTension;
uniform float uHoldPitch;
uniform float uHoldVibrato;
uniform float uHoldRelease;
uniform float uReleaseAge;
uniform float uBassHold;
uniform float uLeadHold;
uniform float uPadHold;
uniform float uLyricHold;
uniform float uHoldScale;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;

vec3 palette(float t) {
  t = fract(t + uHoldPitch * 0.3 * uLeadHold * uHoldScale);
  vec3 col = mix(uColA, uColB, smoothstep(0.0, 0.45, t));
  col = mix(col, uColC, smoothstep(0.45, 0.75, t));
  col = mix(col, uColA, smoothstep(0.75, 1.0, t));
  return col;
}

vec3 julia(vec2 uv) {
  float phasePunch = 1.0 - uBeatPhase;
  phasePunch *= phasePunch;
  // Kick: sanfter Zoom-Punch (kein Farbwechsel). Bass/808 atmet langsam.
  float zoom = 1.15 + uBass * 0.5 + uBassHold * 0.12 + uBeat * 0.1
    + uConcert * (phasePunch * 0.12 + uDrop * 0.16 + uDropShock * 0.12);
  vec2 z = uv * zoom;
  vec2 c = vec2(-0.8, 0.18)
    + 0.22 * vec2(sin(uTime * 0.13 + uMid * 3.0), cos(uTime * 0.1 - uMid * 2.0))
    + uConcert * 0.08 * vec2(sin(uBeatFloat * 0.7), cos(uBeatFloat * 0.5));
  float n = 0.0;
  float esc = 0.0;
  for (int i = 0; i < 90; i++) {
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    if (dot(z, z) > 256.0) { esc = 1.0; break; }
    n += 1.0;
  }
  float m = n / 90.0;
  float om = clamp(1.0 - m, 0.0, 1.0);
  float bands = 0.5 + 0.5 * sin(om * 36.0 - uTime * 0.6);
  // Bewusst kein pow(): pow(0, 1.6) ist in GLSL undefiniert (NaN → schwarze Fläche).
  float om2 = om * om;
  float glow = om2 * (0.35 + 0.65 * om);
  float om6 = om2 * om2 * om2;
  vec3 col = palette(m * 1.15 + bands * 0.1 + length(uv) * 0.18 + uTime * 0.015);
  col *= 0.3 + glow * 1.25 + bands * 0.18 * glow;
  col += uColC * om6 * 0.45;
  // Innenbereich: tiefer Farbverlauf statt flacher Schwarzfläche.
  vec3 interior = palette(0.08 + length(uv) * 0.3) * (0.55 + 0.5 * exp(-length(uv) * 0.9));
  col = mix(interior, col, esc);
  col *= 1.0 + uConcert * (0.4 * uDrop + 0.25 * uDownbeat);
  return col;
}

vec3 kaleido(vec2 uv) {
  float r = max(length(uv), 0.0001);
  float a = atan(uv.y, uv.x) + uBeatFloat * (0.18 + uConcert * 0.3);
  float seg = 10.0 + uMid * 8.0;
  float sector = 6.2831853 / seg;
  a = mod(a, sector);
  a = abs(a - sector * 0.5);
  float travel = uTime * (0.35 + uBass * 0.6 + uBassHold * 0.35) + uBeatFloat * (0.08 + uConcert * 0.22);
  float depth = 1.0 / r;
  float petals = sin(a * 3.0 + depth * 1.5 - travel * 2.0);
  float rings = sin(depth * 2.2 - travel * 3.0 + petals * 1.2);
  vec3 col = palette(depth * 0.08 - travel * 0.03);
  float v = 0.35 + 0.5 * (0.5 + 0.5 * rings) + 0.25 * (0.5 + 0.5 * petals);
  col *= v * (0.55 + uEnergy * 0.6);
  col *= exp(-r * 0.55);
  return col;
}

vec3 waves(vec2 uv) {
  vec2 p = uv * (1.6 + uBass * 0.7);
  float t = uTime * 0.16;
  for (int i = 0; i < 3; i++) {
    p += 0.32 * vec2(
      sin(p.y * 1.6 - t * 2.0 + uMid * 2.5),
      cos(p.x * 1.6 + t * 1.7 - uMid * 2.0));
  }
  float d = abs(sin(p.x * 1.4) * cos(p.y * 1.4));
  float lineBase = clamp(1.0 - d, 0.0, 1.0);
  float line = lineBase * lineBase * lineBase;
  float glow = line * line * (0.6 + uEnergy * 0.35 + uConcert * uDrop * 0.9);
  vec3 col = palette(0.15 + length(p) * 0.12 - uTime * 0.02 + uLyric * 0.08);
  vec3 bg = mix(vec3(0.015, 0.015, 0.03), uColA * 0.08, 0.5 + 0.5 * sin(uTime * 0.2));
  return bg + col * glow * 1.6;
}

vec3 beams(vec2 uv) {
  float sweep = sin(uBeatFloat * 0.85 + uTime * 0.3);
  vec3 col = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    float sideSign = i == 0 ? -1.25 : 1.25;
    vec2 origin = vec2(sideSign, 1.25);
    vec2 dir = normalize(vec2(sweep * 0.85, -1.0));
    vec2 rel = uv - origin;
    float along = dot(rel, dir);
    float perp = abs(dir.x * rel.y - dir.y * rel.x);
    float wdt = 0.16 + 0.3 * max(along, 0.0);
    float beam = exp(-(perp * perp) / (wdt * wdt)) * exp(-max(along, 0.0) * 0.35) * step(0.0, along);
    float coreW = wdt * 0.38;
    float core = exp(-(perp * perp) / (coreW * coreW)) * exp(-max(along, 0.0) * 0.3) * step(0.0, along);
    col += palette(0.35 + max(along, 0.0) * 0.22 + float(i) * 0.2) * (beam + core * 1.6);
  }
  // Seitliche Strobe-Balken, die pro Beat links/rechts alternieren.
  float barPulse = 0.5 + 0.5 * sin(uBeatFloat * 3.14159);
  float edgeL = smoothstep(0.85, 1.3, -uv.x) * barPulse;
  float edgeR = smoothstep(0.85, 1.3, uv.x) * (1.0 - barPulse);
  col += uColC * (edgeL + edgeR) * 0.9;
  return col * uConcert * uBeamScale * (0.55 + 0.35 * uBass + uDrop * 1.0 + uDropShock * 0.6);
}

vec3 ribbons(vec2 uv) {
  float flow = uTime * (0.6 + uHoldTension * 1.8);
  float wPrev = 0.5 + 0.5 * sin(uv.y * 16.0 - flow * 2.2 + sin(uv.x * 3.0 + uTime * 0.7) * 1.6);
  float band = wPrev * wPrev * wPrev;
  float wAccent = 0.5 + 0.5 * sin(uv.y * 5.0 - flow + uv.x * 2.0);
  float accent = wAccent * wAccent;
  float edge = smoothstep(1.25, 0.35, abs(uv.x)) * smoothstep(1.05, 0.55, abs(uv.y));
  vec3 col = palette(0.15 + uHoldPitch * 0.5) * band * 0.55 * edge;
  col += uColC * accent * 0.18 * edge;
  float amt = clamp(uLeadHold + uPadHold * 0.8, 0.0, 1.0) * uHoldScale;
  return col * amt * (0.35 + 0.65 * uHoldTension) * (1.0 + uHoldRelease * 0.7) * (1.0 + uLyricHold * 0.25);
}

void main() {
  vec2 uv = (2.0 * gl_FragCoord.xy - uRes) / min(uRes.x, uRes.y);
  uv.y = -uv.y;
  // Gehaltene Töne verformen den Raum: Bass = langsame Gravitationswelle,
  // Lead = kontinuierlicher Zoom tiefer ins Muster (mit der Spannung wachsend).
  vec2 huv = uv;
  float hr = max(length(uv), 0.001);
  // 808/BassHold: langsames Atmen/Warpen des Raums (kein Flackern).
  huv += (uv / hr) * uBassHold * uHoldScale * 0.1 * sin(uTime * 0.8 + hr * 4.0);
  huv *= 1.0 - uLeadHold * uHoldScale * uHoldTension * 0.18;
  huv *= 1.0 + 0.025 * uBass * sin(uTime * 1.1);
  vec3 col;
  if (uPreset < 0.5) col = julia(huv);
  else if (uPreset < 1.5) col = kaleido(huv);
  else col = waves(huv);
  col += beams(uv);
  col += ribbons(uv);

  // Kick: genau eine dezente radiale Welle pro Beat (Beat-Grid-Phase).
  float waveR = 0.18 + uBeatPhase * 1.05;
  float kickWave = exp(-abs(length(uv) - waveR) * 16.0) * uBeat * (1.0 - uBeatPhase);
  col += (uColA + uColC) * 0.5 * kickWave * 0.1;

  // Snare/Top-Akzent: einmaliger Rand-Akzent (Cooldown in der Engine).
  float snareEdge = smoothstep(0.85, 1.45, length(uv)) * uSnare;
  col += uColC * snareEdge * 0.12;

  // Hi-Hat: reine Mikro-Textur, an echte Hochfrequenz-Energie gekoppelt.
  float micro = (sin(uv.x * 71.0 + uTime * 23.0) * sin(uv.y * 59.0 - uTime * 19.0)) * 0.5 + 0.5;
  col += uColC * micro * uHigh * 0.045;

  // Drop-Schock nur als kurzer Impuls (max. ~300 ms), nie während eines Holds.
  float shockRing = exp(-abs(length(uv) - (0.25 + uDropShock * 0.9)) * 10.0) * uDropShock;
  col += (uColA + uColB) * 0.5 * shockRing * 0.18;
  // Vibrato-Shimmer: feines Flimmern synchron zur Stimmen-/Lead-Schwankung.
  col *= 1.0 + uHoldVibrato * uHoldScale * uHoldTension * 0.22 * sin(uTime * 34.0 + uv.x * 18.0);
  col *= 1.0 + uConcert * 0.35;
  col *= uDim;
  // Exhale-Ring beim Loslassen eines langen Tons: expandierende Welle.
  float ringR = uReleaseAge * 0.55;
  float ring = exp(-abs(length(uv) - ringR) * 7.0) * clamp(1.0 - uReleaseAge / 2.2, 0.0, 1.0);
  col += (uColA + uColC) * 0.5 * ring * uHoldRelease * 1.4 * uHoldScale;
  // Konzert: Sättigungs-Boost nur makro (Drop/Phrase), kein Beat-Farbwechsel.
  float lum0 = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(lum0), col, 1.0 + uConcert * 0.45 * uDrop);
  float pumpBase = 1.0 - uBeatPhase;
  col *= 1.0 - uConcert * 0.08 * pumpBase * pumpBase;
  // Flash-Schutz: Helligkeit weich deckeln statt harter Peaks.
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  float cap = 0.55 + 0.45 * uFlashCap;
  if (lum > cap) col *= mix(1.0, cap / max(lum, 0.0001), 0.7);
  gl_FragColor = vec4(col, 1.0);
}
`

export class FractalScene implements VisualScene {
  readonly id: string
  readonly name: string
  readonly category = 'fractal' as const

  private readonly preset: FractalPreset
  private readonly dim: number

  private canvas: HTMLCanvasElement | null = null
  private fallbackCanvas: HTMLCanvasElement | null = null
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null
  private program: WebGLProgram | null = null
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private glLost = false
  private useFallback = false

  private width = 2
  private height = 2
  private time = 0
  private lastAudio: AudioState | null = null
  private lastFx: SceneFx | null = null
  private onContextLost: (e: Event) => void
  private onContextRestored: () => void

  constructor(preset: FractalPreset, options: { dimmed?: boolean; idSuffix?: string } = {}) {
    this.preset = preset
    this.dim = options.dimmed ? 0.62 : 1
    this.id = `fractal:${preset}${options.idSuffix ?? ''}`
    this.name = preset === 'julia' ? 'Fraktal · Julia' : preset === 'kaleido' ? 'Fraktal · Kaleidoskop' : 'Fraktal · Wellen'
    this.onContextLost = (e: Event) => {
      e.preventDefault()
      this.glLost = true
      this.ensureFallback()
    }
    this.onContextRestored = () => {
      this.glLost = false
      if (this.canvas && this.fallbackCanvas) this.fallbackCanvas.style.display = 'none'
      if (this.canvas) this.canvas.style.display = 'block'
      this.initGlProgram()
    }
  }

  init(ctx: SceneContext): void {
    const canvas = document.createElement('canvas')
    canvas.className = 'sp-visual-bg-canvas'
    canvas.setAttribute('aria-hidden', 'true')
    ctx.bgHost.appendChild(canvas)
    this.canvas = canvas
    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)

    const gl = (canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false }) ||
      canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false })) as
      | WebGLRenderingContext
      | WebGL2RenderingContext
      | null
    this.gl = gl
    if (gl) {
      this.initGlProgram()
      if (!this.program) {
        this.useFallback = true
        this.ensureFallback()
      }
    } else {
      this.useFallback = true
      this.ensureFallback()
    }
    this.applySize()
  }

  private ensureFallback(): void {
    if (!this.canvas || this.fallbackCanvas) {
      if (this.fallbackCanvas && this.canvas) {
        this.fallbackCanvas.style.display = 'block'
        this.canvas.style.display = 'none'
      }
      return
    }
    const fb = document.createElement('canvas')
    fb.className = 'sp-visual-bg-canvas'
    fb.setAttribute('aria-hidden', 'true')
    this.canvas.parentElement?.appendChild(fb)
    this.fallbackCanvas = fb
    this.canvas.style.display = 'none'
    this.applySize()
  }

  private initGlProgram(): void {
    const gl = this.gl
    if (!gl) return
    const compile = (type: number, src: string): WebGLShader | null => {
      const shader = gl.createShader(type)
      if (!shader) return null
      gl.shaderSource(shader, src)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader)
        return null
      }
      return shader
    }
    const vs = compile(gl.VERTEX_SHADER, VERT)
    const fs = compile(gl.FRAGMENT_SHADER, FRAG)
    if (!vs || !fs) {
      this.program = null
      return
    }
    const program = gl.createProgram()
    if (!program) return
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      this.program = null
      return
    }
    this.program = program
    gl.useProgram(program)
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(program, 'aPos')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    const names = ['uRes', 'uTime', 'uBass', 'uMid', 'uHigh', 'uBeat', 'uEnergy', 'uPreset', 'uDim', 'uFlashCap', 'uLyric', 'uConcert', 'uBeamScale', 'uBeatPhase', 'uBeatFloat', 'uDrop', 'uDropShock', 'uSnare', 'uDownbeat', 'uHoldTension', 'uHoldPitch', 'uHoldVibrato', 'uHoldRelease', 'uReleaseAge', 'uBassHold', 'uLeadHold', 'uPadHold', 'uLyricHold', 'uHoldScale', 'uColA', 'uColB', 'uColC']
    this.uniforms = {}
    for (const name of names) this.uniforms[name] = gl.getUniformLocation(program, name)
  }

  private renderScale = 1

  private applySize(): void {
    const w = Math.max(2, Math.round(this.width * this.renderScale))
    const h = Math.max(2, Math.round(this.height * this.renderScale))
    if (this.canvas) {
      this.canvas.width = w
      this.canvas.height = h
      this.canvas.style.width = '100%'
      this.canvas.style.height = '100%'
    }
    if (this.fallbackCanvas) {
      this.fallbackCanvas.width = w
      this.fallbackCanvas.height = h
      this.fallbackCanvas.style.width = '100%'
      this.fallbackCanvas.style.height = '100%'
    }
  }

  resize(width: number, height: number, scale = 1): void {
    this.width = Math.max(2, Math.round(width))
    this.height = Math.max(2, Math.round(height))
    this.renderScale = scale > 0 ? scale : 1
    this.applySize()
  }

  update(dt: number, audio: AudioState, fx: SceneFx): void {
    this.lastAudio = audio
    this.lastFx = fx
    const speedScale = (fx.reducedMotion ? 0.3 : 0.65 + 0.35 * Math.min(1.5, fx.intensity)) * (fx.speed || 1)
    this.time += dt * speedScale
  }

  render(): void {
    const fx = this.lastFx
    const audio = this.lastAudio
    if (!fx || !audio) return
    if (this.gl && this.program && !this.glLost && !this.useFallback) {
      this.renderGl(audio, fx)
    } else {
      this.renderFallback(audio, fx)
    }
  }

  private renderGl(audio: AudioState, fx: SceneFx): void {
    const gl = this.gl as WebGLRenderingContext
    const cw = this.canvas?.width ?? Math.max(2, Math.round(this.width * this.renderScale))
    const ch = this.canvas?.height ?? Math.max(2, Math.round(this.height * this.renderScale))
    gl.viewport(0, 0, cw, ch)
    gl.useProgram(this.program)
    const u = this.uniforms
    if (u.uRes) gl.uniform2f(u.uRes, cw, ch)
    if (u.uTime) gl.uniform1f(u.uTime, this.time)
    // Keine zweite Glättung: die Engine-Hüllkurven (Attack/Release) sind
    // bereits das zentrale, offset-korrekte Signal.
    if (u.uBass) gl.uniform1f(u.uBass, clamp01(audio.bass))
    if (u.uMid) gl.uniform1f(u.uMid, clamp01(audio.mid))
    if (u.uHigh) gl.uniform1f(u.uHigh, clamp01(audio.high))
    if (u.uEnergy) gl.uniform1f(u.uEnergy, clamp01(audio.energy))
    // Kick -> Zoom-Punch (nie Free-Grid/TriggerPulse).
    if (u.uBeat) gl.uniform1f(u.uBeat, Math.max(0, clamp01(audio.kickPulse) * fx.pulseCap * (fx.punchScale ?? 1)))
    if (u.uPreset) gl.uniform1f(u.uPreset, PRESET_INDEX[this.preset])
    if (u.uDim) gl.uniform1f(u.uDim, this.dim)
    if (u.uFlashCap) gl.uniform1f(u.uFlashCap, fx.pulseCap)
    if (u.uLyric) gl.uniform1f(u.uLyric, clamp01(audio.lyricPulse))
    if (u.uConcert) gl.uniform1f(u.uConcert, fx.concert ? 1 : 0)
    if (u.uBeamScale) gl.uniform1f(u.uBeamScale, fx.beamScale ?? 1)
    if (u.uBeatPhase) gl.uniform1f(u.uBeatPhase, clamp01(audio.beatPhase))
    if (u.uBeatFloat) gl.uniform1f(u.uBeatFloat, audio.beatFloat)
    const holdBlock = audio.isHolding || (audio.leadHold ?? 0) > 0.25 || (audio.padHold ?? 0) > 0.25
    if (u.uDrop) gl.uniform1f(u.uDrop, holdBlock ? 0 : clamp01(audio.dropPulse * (fx.concert ? 1 : 0.3)))
    if (u.uDropShock) gl.uniform1f(u.uDropShock, holdBlock ? 0 : clamp01(audio.dropShockPulse))
    if (u.uSnare) {
      const snareSoft = clamp01(audio.snarePulse) * 0.28
      const snarePeak = clamp01(audio.snareAccentPulse) * (fx.concert ? 1 : 0.45)
      gl.uniform1f(u.uSnare, holdBlock ? snareSoft * 0.4 : snareSoft + snarePeak)
    }
    if (u.uDownbeat) gl.uniform1f(u.uDownbeat, 0)
    const hs = fx.holdScale ?? 1
    if (u.uHoldScale) gl.uniform1f(u.uHoldScale, hs)
    if (u.uHoldTension) gl.uniform1f(u.uHoldTension, clamp01(audio.holdTension) * hs)
    if (u.uHoldPitch) gl.uniform1f(u.uHoldPitch, clamp01(audio.holdPitchNorm))
    if (u.uHoldVibrato) gl.uniform1f(u.uHoldVibrato, clamp01(audio.holdVibrato) * hs)
    if (u.uHoldRelease) gl.uniform1f(u.uHoldRelease, clamp01(audio.holdReleasePulse) * hs)
    if (u.uReleaseAge) gl.uniform1f(u.uReleaseAge, Math.min(10, (audio.holdReleaseAgeMs ?? 1e9) / 1000))
    if (u.uBassHold) gl.uniform1f(u.uBassHold, clamp01(audio.bassHold ?? 0))
    if (u.uLeadHold) gl.uniform1f(u.uLeadHold, clamp01(audio.leadHold ?? 0))
    if (u.uPadHold) gl.uniform1f(u.uPadHold, clamp01(audio.padHold ?? 0))
    if (u.uLyricHold) gl.uniform1f(u.uLyricHold, clamp01(audio.lyricHold ?? 0))
    if (u.uColA) gl.uniform3f(u.uColA, fx.palette.primary[0], fx.palette.primary[1], fx.palette.primary[2])
    if (u.uColB) gl.uniform3f(u.uColB, fx.palette.secondary[0], fx.palette.secondary[1], fx.palette.secondary[2])
    if (u.uColC) gl.uniform3f(u.uColC, fx.palette.accent[0], fx.palette.accent[1], fx.palette.accent[2])
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** Canvas-2D-Ersatz: rotierendes Kaleidoskop-Netz in Cover-Farben. */
  private renderFallback(audio: AudioState, fx: SceneFx): void {
    this.ensureFallback()
    const canvas = this.fallbackCanvas
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = canvas.width
    const h = canvas.height
    if (!w || !h) return
    const bass = clamp01(audio.bass)
    const mid = clamp01(audio.mid)
    const high = clamp01(audio.high)
    const grad = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.7)
    grad.addColorStop(0, cssColor(fx.palette.secondary, 0.5))
    grad.addColorStop(0.55, cssColor(fx.palette.primary, 0.32))
    grad.addColorStop(1, 'rgba(4,4,10,1)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)

    const cx = w / 2
    const cy = h / 2
    const seg = Math.round(8 + mid * 10)
    const baseR = Math.min(w, h) * (0.24 + bass * 0.12 + clamp01(audio.kickPulse) * fx.pulseCap * 0.04)
    ctx.save()
    ctx.translate(cx, cy)
    // Langsame Beat-Grid-Rotation; Hi-Hat/Hoch nur Mikro-Textur, kein Zittern.
    ctx.rotate(this.time * 0.04 + audio.beatFloat * 0.22)
    for (let ring = 0; ring < 6; ring += 1) {
      const r = baseR * (0.35 + ring * 0.28)
      ctx.beginPath()
      for (let i = 0; i <= seg; i += 1) {
        const a = (i / seg) * Math.PI * 2 + ring * 0.16
        const rr = r * (1 + 0.18 * Math.sin(a * 3 + this.time * 1.4))
        const x = Math.cos(a) * rr
        const y = Math.sin(a) * rr
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.closePath()
      const col = ring % 3 === 0 ? fx.palette.primary : ring % 3 === 1 ? fx.palette.secondary : fx.palette.accent
      ctx.strokeStyle = cssColor(col, 0.28 + high * 0.12)
      ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.004)
      ctx.stroke()
    }
    ctx.restore()

    // Gehaltene Töne im 2D-Fallback: fließende Lichtbänder über den Hintergrund.
    const holdAmt =
      Math.min(1, Math.max(audio.leadHold ?? 0, (audio.padHold ?? 0) * 0.8)) *
      (fx.holdScale ?? 1) *
      (0.35 + 0.65 * clamp01(audio.holdTension ?? 0))
    if (holdAmt > 0.02) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, w, h)
      ctx.clip()
      for (let b = 0; b < 3; b += 1) {
        ctx.beginPath()
        for (let x = 0; x <= w; x += 16) {
          const y =
            h * (0.3 + b * 0.2) +
            Math.sin((x / w) * 9 - this.time * (1.2 + b * 0.4) + b * 1.7) * h * 0.03
          if (x === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        const colr = b === 0 ? fx.palette.primary : b === 1 ? fx.palette.accent : fx.palette.secondary
        ctx.strokeStyle = cssColor(colr, 0.3 * holdAmt)
        ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.012)
        ctx.stroke()
      }
      ctx.restore()
    }

    // Konzert-Beams auch im 2D-Fallback: zwei keulenförmige Strahlen von oben,
    // deren Winkel taktstarr über `beatFloat` springt/sweept.
    if (fx.concert) {
      const sweep = Math.sin(audio.beatFloat * 0.85 + this.time * 0.3)
      const beamAlpha =
        (0.08 + 0.12 * clamp01(audio.bass) + 0.25 * clamp01(audio.dropPulse)) *
        (fx.beamScale ?? 1) *
        (audio.isHolding ? 0.6 : 1)
      for (let i = 0; i < 2; i += 1) {
        const ox = i === 0 ? w * 0.06 : w * 0.94
        const dirX = sweep * 0.5 * w
        const spread = w * 0.09
        const gradBeam = ctx.createLinearGradient(ox, 0, ox + dirX, h)
        gradBeam.addColorStop(0, cssColor(i === 0 ? fx.palette.accent : fx.palette.primary, beamAlpha))
        gradBeam.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.fillStyle = gradBeam
        ctx.beginPath()
        ctx.moveTo(ox - spread * 0.3, 0)
        ctx.lineTo(ox + spread * 0.3, 0)
        ctx.lineTo(ox + dirX + spread, h)
        ctx.lineTo(ox + dirX - spread, h)
        ctx.closePath()
        ctx.fill()
      }
    }
  }

  dispose(): void {
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.onContextLost)
      this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
      const lose = (this.gl as WebGLRenderingContext | null)?.getExtension?.('WEBGL_lose_context')
      try {
        lose?.loseContext()
      } catch {
        // Kontext bereits weg – unkritisch.
      }
      this.canvas.remove()
    }
    this.fallbackCanvas?.remove()
    this.canvas = null
    this.fallbackCanvas = null
    this.gl = null
    this.program = null
  }
}
