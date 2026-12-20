import type { AudioState } from './audioEngine'
import { clamp01 } from './config.ts'
import { expApproach, Spring, beatSpringParams } from './physics.ts'
import { GlShaderScene, type GlSceneConfig, type UniformValue } from './glScene.ts'
import type { SceneFx } from './scenes'

/**
 * Shader-Szenen (Wave 2): hypnotische/optische, Cover- & organische
 * Effekte als Fragment-Shader auf der GlShaderScene-Basis. Alle
 * Uniforms kommen aus dem FrameAudioState (kein eigenes Polling),
 * Cover-Texturen mit prozeduralem Paletten-Fallback im Shader.
 */

const COMMON = `
precision highp float;
varying vec2 vUv;
uniform vec2 uResolution;
uniform float uTime;
uniform vec3 uPaletteA;
uniform vec3 uPaletteB;
uniform vec3 uPaletteC;
uniform float uSub, uBass, uMid, uHigh, uEnergy;
uniform float uKick, uHat, uSnare, uAccent, uDrop;
uniform float uBeatPhase, uBarPhase;
uniform vec2 uFlow;
uniform vec3 uHolds;
uniform float uPitch, uTension, uVibrato, uRelease, uMacro;
uniform float uGentle, uConcert, uUseTex;
uniform sampler2D uTex;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i); float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0)); float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0; float amp = 0.5;
  for (int i = 0; i < 4; i++) { v += amp * vnoise(p); p *= 2.03; amp *= 0.5; }
  return v;
}
vec2 centeredUv() { vec2 uv = vUv; uv.x *= uResolution.x / max(1.0, uResolution.y); return uv; }
float aspectOf() { return uResolution.x / max(1.0, uResolution.y); }
vec3 procPattern(vec2 uv) {
  vec3 col = mix(uPaletteA, uPaletteB, uv.y);
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    vec2 c = vec2(hash12(vec2(fi * 3.1, 7.7)), hash12(vec2(fi * 5.3, 2.9)));
    float d = length(uv - c);
    float r = 0.12 + hash12(vec2(fi * 9.7, 4.3)) * 0.25;
    col = mix(col, uPaletteC, (1.0 - smoothstep(r * 0.3, r, d)) * 0.7);
  }
  return col;
}
vec3 sampleSource(vec2 uv) {
  return uUseTex > 0.5 ? texture2D(uTex, clamp(uv, 0.001, 0.999)).rgb : procPattern(uv);
}
`

function shaderScene(config: Omit<GlSceneConfig, 'fragment'>, body: string): GlSceneConfig {
  return { ...config, fragment: COMMON + body }
}

/* ---------------- 1. Moiré-Interferenz (hypnotic) ---------------- */

const MOIRE_FRAG = `
void main() {
  vec2 uv = centeredUv();
  float asp = aspectOf();
  vec2 drift = uFlow * 0.035 + vec2(sin(uTime * 0.11), cos(uTime * 0.09)) * 0.02;
  vec2 c1 = vec2(0.5 * asp, 0.52) + drift + vec2(uHolds.x * 0.09, 0.0);
  vec2 c2 = vec2(0.5 * asp, 0.52) - drift + vec2(-uHolds.x * 0.09, uHolds.x * 0.04);
  float rot = uBarPhase * 6.28318 + uTime * 0.05 + uMid * 0.7;
  mat2 R = mat2(cos(rot), -sin(rot), sin(rot), cos(rot));
  vec2 p1 = uv - c1;
  vec2 p2 = R * (uv - c2);
  float breathe = 1.0 + 0.16 * uKick;
  float r1 = sin(length(p1) * 95.0 * breathe + uTime * 0.35);
  float ring1 = smoothstep(-0.55, 0.55, r1);
  float stripes = sin(dot(p2, vec2(1.0, 0.0)) * 72.0 + uTime * 0.25);
  float stripeMask = smoothstep(-0.4, 0.9, stripes);
  float ang = atan(p1.y, p1.x);
  float spokes = 0.5 + 0.5 * sin(ang * 14.0 + uTime * 0.2);
  float hatRings = max(sin(length(p1) * 180.0 - uTime * 2.0), 0.0) * uHat;
  float beatPulseRing = smoothstep(0.09, 0.0, abs(length(p1) - fract(uBeatPhase) * 1.15)) * (1.0 - uBeatPhase) * uKick;
  vec3 col = mix(uPaletteA * 0.3, uPaletteB * 0.45, vUv.y);
  col = mix(col, uPaletteC, ring1 * 0.38);
  col = mix(col, uPaletteB, stripeMask * 0.32);
  col += uPaletteC * spokes * 0.1;
  col += uPaletteC * hatRings * 0.55;
  col += uPaletteA * beatPulseRing * 0.8;
  float vig = 1.0 - smoothstep(0.55, 1.2, length(uv - vec2(0.5 * asp, 0.52)));
  col *= mix(0.45, 1.0, vig);
  gl_FragColor = vec4(col, 1.0);
}
`

export class MoireScene extends GlShaderScene {
  constructor() {
    super(shaderScene({
      id: 'moire-interference', name: 'Moiré-Interferenz', category: 'hypnotic', renderScale: 1
    }, MOIRE_FRAG))
  }
  protected buildUniforms(): Record<string, UniformValue> {
    return {}
  }
}

/* ---------------- 2. Droste Cover-Zoom (hypnotic) ---------------- */

const DROSTE_FRAG = `
uniform float uZoomPhase;
uniform float uTwist;
uniform float uLeadTint;
void main() {
  float asp = aspectOf();
  vec2 uv = centeredUv();
  vec2 q = uv - vec2(0.5 * asp, 0.52);
  float r = length(q);
  float a = atan(q.y, q.x);
  float scale = 2.4;
  float lr = log(max(r, 0.0001)) / log(scale) - uZoomPhase;
  float rn = floor(lr);
  float rf = fract(lr);
  float ang = a + rn * uTwist + rf * uTwist * 0.35;
  float rad = exp((rf - 1.0) * log(scale)) * 0.5;
  vec2 samp = vec2(cos(ang), sin(ang)) * rad;
  samp += vec2(0.5 * asp, 0.52);
  vec2 tuv = vec2(samp.x / asp, samp.y);
  vec3 col = sampleSource(tuv);
  col = mix(col, mix(uPaletteC, uPaletteB, uPitch), uLeadTint * (1.0 - rf) * 0.4);
  float centerFade = smoothstep(0.0, 0.06, r);
  float outerFade = 1.0 - smoothstep(0.72, 1.05, r);
  vec3 bg = uPaletteA * 0.22;
  col = mix(bg, col, centerFade * outerFade);
  gl_FragColor = vec4(col, 1.0);
}
`

export class DrosteScene extends GlShaderScene {
  private zoomPhase = 0

  constructor() {
    super(shaderScene({
      id: 'droste-cover-zoom', name: 'Droste · Cover-Zoom', category: 'hypnotic',
      renderScale: 0.75, useCover: true
    }, DROSTE_FRAG))
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const dtSec = Math.max(0, Math.min(0.05, dt))
    const speedScale = fx.reducedMotion ? 0.25 : fx.speed
    const bpm = audio.bpm && audio.bpm > 0 ? audio.bpm : 120
    let rate = 0.14 * (bpm / 120) * (0.35 + 0.65 * clamp01(audio.macroEnergy ?? 0))
    if (audio.songState === 'quiet') rate *= 0.25
    if (fx.gentle || fx.reducedMotion) rate *= 0.45
    const dir = fx.drosteDirection === 'out' ? -1 : 1
    this.zoomPhase += dtSec * speedScale * rate * dir * 10
  }

  protected buildUniforms(audio: AudioState, fx: SceneFx): Record<string, UniformValue> {
    return {
      uZoomPhase: this.zoomPhase,
      uTwist: 0.12 + clamp01(audio.bassHold ?? 0) * 0.35,
      uLeadTint: clamp01(audio.leadHold ?? 0) * fx.holdScale
    }
  }
}

/* ---------------- 3. Gravitationslinse (hypnotic) ---------------- */

const LENS_FRAG = `
uniform float uLensStrength;
uniform float uEventR;
uniform float uFlare;
mat2 rot2(float a) { float c = cos(a); float s = sin(a); return mat2(c, -s, s, c); }
void main() {
  float asp = aspectOf();
  vec2 uv = centeredUv();
  vec2 center = vec2(0.5 * asp, 0.52);
  vec2 q = uv - center;
  float r = length(q);
  float bend = uLensStrength * 0.22 / (r + 0.05);
  float swirl = uLensStrength * 1.3 * exp(-r * 3.0);
  vec2 bent = rot2(swirl) * q * (1.0 + bend * 0.32);
  vec2 sampUv = vec2((bent.x + center.x) / asp, bent.y + center.y);
  vec3 col = sampleSource(sampUv) * 0.85;
  // Sternenfeld im gebogenen Raum (deterministischer Hash-Gitter-Funkel)
  vec2 cell = floor(bent * 160.0);
  float hcell = hash12(cell);
  float star = step(0.997, hcell) * (0.5 + 0.5 * sin(uTime * 2.0 + hcell * 40.0));
  col += vec3(0.9, 0.95, 1.0) * star * smoothstep(uEventR * 1.2, uEventR * 2.2, r);
  // Akkretionsring (glühend, Farbtemperatur per Pitch)
  vec3 ringCol = mix(uPaletteC, uPaletteB, uPitch);
  float ringD = abs(r - uEventR * 1.35);
  float ring = exp(-ringD * ringD * 900.0) * (0.7 + 0.3 * sin(atan(q.y, q.x) * 3.0 + uTime * 1.7));
  col += ringCol * ring * 1.1;
  col += ringCol * uFlare * exp(-r * 5.0) * 1.4;
  // Ereignishorizont: schwarz (ruhiger Kontrast unter den Zeilen)
  float horizon = 1.0 - smoothstep(uEventR * 0.88, uEventR * 1.02, r);
  col = mix(col, vec3(0.0), horizon);
  float vig = 1.0 - smoothstep(0.6, 1.25, r);
  col *= mix(0.5, 1.05, vig);
  gl_FragColor = vec4(col, 1.0);
}
`

export class GravitationalLensScene extends GlShaderScene {
  private flareSpring = new Spring(0)

  constructor() {
    super(shaderScene({
      id: 'gravitational-lens', name: 'Gravitationslinse', category: 'hypnotic',
      renderScale: 0.75, useCover: true
    }, LENS_FRAG))
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const target = clamp01(audio.dropPulse ?? 0) * fx.pulseCap * (fx.gentle || fx.reducedMotion ? 0.15 : 1)
    this.flareSpring.step(target, Math.max(0, Math.min(0.05, dt)), { stiffness: 90, damping: 9 })
  }

  protected buildUniforms(audio: AudioState, fx: SceneFx): Record<string, UniformValue> {
    void fx
    const bassHold = clamp01(audio.bassHold ?? 0)
    return {
      uLensStrength: 0.45 + bassHold * 0.95,
      uEventR: 0.055 + bassHold * 0.12,
      uFlare: clamp01(this.flareSpring.value)
    }
  }
}

/* ---------------- 4. Liquid Chrome Metaballs (organic) ---------------- */

const METABALLS_FRAG = `
uniform float uKickPush;
uniform float uCore;
uniform float uMelt;
vec2 blobCenter(int i) {
  float fi = float(i);
  float speed = (0.22 + hash12(vec2(fi * 3.7, 1.7)) * 0.55) * (1.0 - uMelt * 0.55);
  float rad = (0.1 + hash12(vec2(fi * 7.1, 9.3)) * 0.27) * (1.0 + uKickPush * 0.4) * (1.0 - uMelt * 0.45);
  float ph = hash12(vec2(fi * 5.3, 4.1)) * 6.28318;
  float dir = mod(fi, 2.0) < 1.0 ? 1.0 : -1.0;
  return vec2(cos(ph + uTime * speed * dir), sin(ph + uTime * speed * 0.83 * dir)) * rad;
}
float metaballField(vec2 p) {
  float f = 0.0;
  for (int i = 0; i < 7; i++) {
    float fi = float(i);
    float w = 0.55 + hash12(vec2(fi * 3.3, 8.8)) * 0.9;
    float sigma = 0.11 + hash12(vec2(fi * 6.1, 2.2)) * 0.1 + uMelt * 0.05;
    vec2 d = p - blobCenter(i);
    f += w * exp(-dot(d, d) / (2.0 * sigma * sigma));
  }
  f += sin(length(p) * 46.0 - uTime * 26.0) * 0.02 * uVibrato;
  return f;
}
void main() {
  float asp = aspectOf();
  vec2 uv = centeredUv();
  vec2 p = (uv - vec2(0.5 * asp, 0.52)) * vec2(1.0, 1.35);
  float thr = 0.62 - uCore * 0.3;
  float f = metaballField(p);
  float eps = 0.012;
  float fx1 = metaballField(p + vec2(eps, 0.0)) - metaballField(p - vec2(eps, 0.0));
  float fy1 = metaballField(p + vec2(0.0, eps)) - metaballField(p - vec2(0.0, eps));
  vec3 N = normalize(vec3(-fx1 * 6.0, -fy1 * 6.0, 1.0));
  vec3 L = normalize(vec3(0.45, 0.65, 0.8));
  vec3 V = vec3(0.0, 0.0, 1.0);
  float diff = clamp(dot(N, L), 0.0, 1.0);
  vec3 H = normalize(L + V);
  float spec = pow(clamp(dot(N, H), 0.0, 1.0), 42.0);
  float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
  vec3 env = mix(uPaletteB, uPaletteC, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 chrome = env * (0.22 + 0.85 * diff) + spec * vec3(1.0) + fres * uPaletteC * 0.75;
  vec3 bg = mix(uPaletteA * 0.35, uPaletteA * 0.12, vUv.y);
  float mask = smoothstep(thr, thr + 0.07, f);
  vec3 col = mix(bg, chrome, mask);
  col += uPaletteC * (1.0 - smoothstep(thr, thr + 0.3, f)) * 0.12;
  gl_FragColor = vec4(col, 1.0);
}
`

export class LiquidChromeScene extends GlShaderScene {
  private kickSpring = new Spring(0)

  constructor() {
    super(shaderScene({
      id: 'liquid-chrome-metaballs', name: 'Liquid Chrome · Metaballs', category: 'organic',
      renderScale: 0.75
    }, METABALLS_FRAG))
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const params = beatSpringParams(audio.bpm && audio.bpm > 0 ? 60000 / audio.bpm : 500, 0.5)
    this.kickSpring.step(clamp01(audio.kickPulse ?? 0) * fx.pulseCap * fx.punchScale, Math.max(0, Math.min(0.05, dt)), params)
  }

  protected buildUniforms(audio: AudioState, fx: SceneFx): Record<string, UniformValue> {
    return {
      uKickPush: clamp01(this.kickSpring.value),
      uCore: clamp01(audio.bassHold ?? 0),
      uMelt: clamp01(audio.leadHold ?? 0) * fx.holdScale
    }
  }
}

/* ---------------- 5. Rorschach-Tinte (organic) ---------------- */

const RORSCHACH_FRAG = `
uniform float uExpand;
uniform float uDensity;
void main() {
  float asp = aspectOf();
  vec2 uv = centeredUv();
  vec2 p = uv - vec2(0.5 * asp, 0.52);
  p.x = abs(p.x);
  float scale = mix(3.4, 1.55, uExpand);
  vec2 q = p * scale;
  vec2 warp = vec2(
    fbm(q + vec2(uTime * 0.03, -uTime * 0.021)),
    fbm(q + vec2(5.2, 1.3) - vec2(uTime * 0.017, uTime * 0.026))
  );
  q += (warp - 0.5) * (0.55 + 0.5 * uTension);
  float v = fbm(q * 1.4);
  float inkAmt = smoothstep(0.62 - uDensity * 0.22, 0.78, v + (warp.x - 0.5) * 0.35);
  inkAmt += uRelease * smoothstep(0.55, 0.9, fbm(q * 4.0 - uTime * 0.5)) * 0.3;
  inkAmt = clamp(inkAmt, 0.0, 1.0);
  vec3 bg = mix(uPaletteA * 0.3, uPaletteA * 0.55, vUv.y);
  vec3 inkCol = mix(uPaletteB * 0.55, uPaletteC * 0.7, fbm(q * 0.7 + 9.1));
  vec3 col = mix(bg, inkCol, inkAmt);
  float vig = smoothstep(1.3, 0.6, length(p));
  col *= mix(0.55, 1.0, vig);
  gl_FragColor = vec4(col, 1.0);
}
`

export class RorschachScene extends GlShaderScene {
  private releaseSpring = 0

  constructor() {
    super(shaderScene({
      id: 'rorschach-ink', name: 'Rorschach · Tinte', category: 'organic', renderScale: 0.75
    }, RORSCHACH_FRAG))
  }

  override update(dt: number, audio: AudioState, fx: SceneFx): void {
    super.update(dt, audio, fx)
    const dtSec = Math.max(0, Math.min(0.05, dt))
    this.releaseSpring = expApproach(this.releaseSpring, clamp01(audio.holdReleasePulse ?? 0), dtSec, 0.45)
  }

  protected buildUniforms(audio: AudioState): Record<string, UniformValue> {
    const expand = clamp01((audio.mid ?? 0) * 0.65 + (audio.macroEnergy ?? 0) * 0.35 + (audio.hatPulse ?? 0) * 0.15)
    return {
      uExpand: expand,
      uDensity: clamp01(audio.bassHold ?? 0),
      uRelease: clamp01(this.releaseSpring)
    }
  }
}
