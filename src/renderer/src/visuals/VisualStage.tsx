import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import type { Settings } from '@shared/types'
import type { Palette } from '../hooks/useCoverPalette'
import { mergeFigures, useCustomFigures } from '../hooks/useFigureAssets'
import { AudioReactiveEngine, frameCapturePerfTime, type AudioState } from './audioEngine'
import { AutoDirector } from './autoDirector'
import {
  clamp01,
  clampBandGain,
  clampBeamScale,
  clampBeatDivision,
  clampFixedBpm,
  clampReactionsPerBeat,
  clampJumpScale,
  clampMaxFigures,
  clampVisualDim,
  clampVisualOffsetMs,
  clampVisualHoldScale,
  clampVisualPunch,
  clampVisualSensitivity,
  clampVisualSpeed,
  concertDimBonus,
  effectiveIntensity,
  gentlePulseCap,
  isConcertProfile
} from './config'
import { clonePalette, lerpPalette, paletteFromHslStrings, presetPalette, type PaletteRgb } from './palette'
import { QualityScaler } from './quality'
import { createScene, type SceneContext, type SceneFx, type VisualScene } from './scenes'

export type VisualStageHandle = {
  /** Dezenten Impuls bei einem Lyrics-Zeilenwechsel auslösen. */
  pulseLyrics: () => void
  /** Lang gezogene Zeile/Pause als sanftes Zusatzsignal melden. */
  setLyricHold: (active: boolean) => void
}

type Props = {
  settings: Settings
  palette: Palette
  trackKey: string
}

const FRACTAL_PRESETS = ['fractal:julia', 'fractal:kaleido', 'fractal:waves']

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function fractalKeyForSong(trackKey: string): string {
  return FRACTAL_PRESETS[hashString(trackKey) % FRACTAL_PRESETS.length]
}

function smoothstep01(t: number): number {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}

/**
 * Bühne der Karaoke-Visuals: zwei Slots (Crossfade), rAF-Loop komplett
 * über Refs (kein React-State pro Frame). Liefert Hintergrund-Szene +
 * Figuren-Layer; der Lyrics-Scrim sitzt je Slot zwischen beiden Ebenen.
 * Wird nur gemountet, wenn Visuals aktiv sind.
 */
export const VisualStage = forwardRef<VisualStageHandle, Props>(function VisualStage({ settings, palette, trackKey }, ref) {
  const rootRef = useRef<HTMLDivElement>(null)
  const slotRefs = useRef<Array<HTMLDivElement | null>>([])
  const bgHostRefs = useRef<Array<HTMLDivElement | null>>([])
  const figuresCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([])
  const animatedRefs = useRef<Array<HTMLDivElement | null>>([])
  const scrimRefs = useRef<Array<HTMLDivElement | null>>([])

  const engineRef = useRef<AudioReactiveEngine | null>(null)
  if (!engineRef.current) engineRef.current = new AudioReactiveEngine()
  const directorRef = useRef<AutoDirector | null>(null)
  if (!directorRef.current) directorRef.current = new AutoDirector()

  const systemReducedRef = useRef<boolean>(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )

  const { figures: customFigures } = useCustomFigures(settings.visualFigureSet ?? '')

  const liveRef = useRef({ settings, palette, trackKey, customFigures })
  liveRef.current = { settings, palette, trackKey, customFigures }

  useImperativeHandle(ref, () => ({
    pulseLyrics: () => {
      engineRef.current?.pulseLyrics(performance.now())
    },
    setLyricHold: (active: boolean) => {
      engineRef.current?.setLyricHold(active)
    }
  }))

  useEffect(() => {
    const engine = engineRef.current as AudioReactiveEngine
    const director = directorRef.current as AutoDirector
    const scenes: Array<VisualScene | null> = [null, null]
    const sceneKeys: Array<string | null> = [null, null]
    let activeSlot = 0
    let transition: { fromSlot: number; toSlot: number; toKey: string; startedAt: number; dur: number } | null = null
    let qualitySetting = liveRef.current.settings.visualQuality ?? 'auto'
    let quality = new QualityScaler(qualitySetting)
    let lastCssW = 0
    let lastCssH = 0
    let lastScale = 0
    let lastDim = -1
    let lastTrackKey: string | null = null
    let paletteCurrent: PaletteRgb | null = null

    let latestFrame: {
      bands: number[]
      rms?: number
      kick?: number
      sustain?: import('@shared/types').SustainFrameData
      at: number
      seq: number
    } | null = null
    let frameSeq = 0
    let pushedSeq = 0
    let lastPushAtPerf = -Infinity

    const api = (typeof window !== 'undefined' ? window.partyfy : undefined) as
      | {
          onVisualizerFrame?: (
            cb: (f: {
              bands: number[]
              rms: number
              kick?: number
              sustain?: import('@shared/types').SustainFrameData
              captureTsMs?: number
            }) => void
          ) => () => void
          onVisualizerLevels?: (cb: (levels: number[]) => void) => () => void
        }
      | undefined
    let unsubscribe: (() => void) | undefined
    if (api && typeof api.onVisualizerFrame === 'function') {
      unsubscribe = api.onVisualizerFrame((f) => {
        frameSeq += 1
        // Aufnahmezeit (Fensterzentrum) auf die Performance-Zeitskala
        // zurückrechnen, statt die Empfangszeit zu verwenden.
        const at = frameCapturePerfTime(f, performance.now(), Date.now())
        latestFrame = { bands: f.bands, rms: f.rms, kick: f.kick, sustain: f.sustain, at, seq: frameSeq }
      })
    } else if (api && typeof api.onVisualizerLevels === 'function') {
      unsubscribe = api.onVisualizerLevels((bands) => {
        frameSeq += 1
        latestFrame = { bands, at: performance.now(), seq: frameSeq }
      })
    }

    const slotEl = (i: number): HTMLDivElement | null => slotRefs.current[i] ?? null
    const slotCtx = (i: number): SceneContext => ({
      bgHost: bgHostRefs.current[i] as HTMLDivElement,
      figuresCanvas: figuresCanvasRefs.current[i] as HTMLCanvasElement,
      animatedLayer: animatedRefs.current[i] as HTMLDivElement
    })

    const applySizes = (cssW: number, cssH: number, scale: number): void => {
      for (let i = 0; i < 2; i += 1) {
        const canvas = figuresCanvasRefs.current[i]
        if (canvas) {
          canvas.width = Math.max(2, Math.round(cssW * scale))
          canvas.height = Math.max(2, Math.round(cssH * scale))
        }
        scenes[i]?.resize(cssW, cssH, scale)
      }
    }

    const finishTransition = (): void => {
      if (!transition) return
      const from = transition.fromSlot
      const to = transition.toSlot
      scenes[from]?.dispose()
      scenes[from] = null
      sceneKeys[from] = null
      const fromEl = slotEl(from)
      const toEl = slotEl(to)
      if (fromEl) {
        fromEl.style.opacity = '0'
        fromEl.style.zIndex = '1'
      }
      if (toEl) {
        toEl.style.opacity = '1'
        toEl.style.zIndex = '1'
      }
      activeSlot = to
      transition = null
    }

    const startTransition = (key: string, nowMs: number, cssW: number, cssH: number, scale: number): void => {
      if (sceneKeys[activeSlot] === null && !transition) {
        const scene = createScene(key)
        scene.init(slotCtx(0))
        scenes[0] = scene
        sceneKeys[0] = key
        scene.resize(cssW, cssH, scale)
        const el = slotEl(0)
        if (el) el.style.opacity = '1'
        activeSlot = 0
        return
      }
      if (transition) finishTransition()
      if (sceneKeys[activeSlot] === key) return
      const fromSlot = activeSlot
      const toSlot = 1 - fromSlot
      const scene = createScene(key)
      scene.init(slotCtx(toSlot))
      scenes[toSlot] = scene
      sceneKeys[toSlot] = key
      scene.resize(cssW, cssH, scale)
      const toEl = slotEl(toSlot)
      const fromEl = slotEl(fromSlot)
      if (toEl) {
        toEl.style.zIndex = '2'
        toEl.style.opacity = '0'
      }
      if (fromEl) fromEl.style.zIndex = '1'
      transition = { fromSlot, toSlot, toKey: key, startedAt: nowMs, dur: director.lastTransitionDur }
    }

    let raf = 0
    let lastTs: number | null = null

    const tick = (nowMs: number): void => {
      raf = window.requestAnimationFrame(tick)
      const root = rootRef.current
      if (!root || document.hidden) {
        lastTs = null
        return
      }
      if (lastTs === null) lastTs = nowMs
      const dtMs = Math.max(0, Math.min(100, nowMs - lastTs))
      lastTs = nowMs
      const dt = Math.max(0.001, dtMs / 1000)

      const live = liveRef.current
      const st = live.settings

      const wantedQuality = st.visualQuality ?? 'auto'
      if (wantedQuality !== qualitySetting) {
        qualitySetting = wantedQuality
        quality = new QualityScaler(wantedQuality)
        lastCssW = 0
      }
      if (dtMs > 0) quality.observeFps(Math.min(240, 1000 / Math.max(1, dtMs)), dt)

      const cssW = root.clientWidth
      const cssH = root.clientHeight
      if (cssW < 2 || cssH < 2) return
      const resolved = quality.resolve(cssW, cssH, window.devicePixelRatio || 1)
      const scale = resolved.width / cssW
      if (Math.abs(cssW - lastCssW) > 1 || Math.abs(cssH - lastCssH) > 1 || Math.abs(scale - lastScale) > 0.01) {
        lastCssW = cssW
        lastCssH = cssH
        lastScale = scale
        applySizes(cssW, cssH, scale)
      }

      const reduced = st.visualReducedMotion ?? systemReducedRef.current
      const effSettings = { ...st, visualReducedMotion: reduced }
      const concert = isConcertProfile(effSettings)

      // Konzert-Profil: etwas stärkere Abdunklung, damit der Text auch bei
      // den harten Lichtimpulsen scharf bleibt.
      const dim = Math.min(90, clampVisualDim(st.visualDim) + concertDimBonus(effSettings))
      if (dim !== lastDim) {
        lastDim = dim
        for (const scrim of scrimRefs.current) {
          if (scrim) scrim.style.opacity = String(dim / 100)
        }
      }

      engine.setOffsetMs(clampVisualOffsetMs(st.visualOffsetMs))
      engine.setReactionsPerBeat(
        st.visualReactionsPerBeat !== undefined
          ? clampReactionsPerBeat(st.visualReactionsPerBeat)
          : 1 / clampBeatDivision(st.visualBeatDivision)
      )
      engine.setSensitivity(clampVisualSensitivity(st.visualSensitivity))
      engine.setFixedBpm(clampFixedBpm(st.visualFixedBpm))

      if (latestFrame && latestFrame.seq !== pushedSeq) {
        pushedSeq = latestFrame.seq
        // Monoton klemmen (IPC-Jitter kann Zeitstempel minimal vertauschen).
        const pushAt = Math.max(latestFrame.at, lastPushAtPerf)
        lastPushAtPerf = pushAt
        engine.pushFrame(latestFrame.bands, latestFrame.rms, pushAt, latestFrame.kick, latestFrame.sustain)
      }
      const audio: AudioState = engine.update(nowMs)

      // Band-Verstärkungen (Bass/Mitten/Höhen) wirken auf die Szenen-Signale,
      // nicht auf Erkennung (Drop/Calm/BPM bleiben am echten Signal).
      const bassGain = clampBandGain(st.visualBassGain)
      const midGain = clampBandGain(st.visualMidGain)
      const highGain = clampBandGain(st.visualHighGain)
      const sceneAudio: AudioState =
        bassGain === 1 && midGain === 1 && highGain === 1
          ? audio
          : {
              ...audio,
              sub: clamp01(audio.sub * bassGain),
              bass: clamp01(audio.bass * bassGain),
              mid: clamp01(audio.mid * midGain),
              high: clamp01(audio.high * highGain)
            }

      // Songwechsel: Regie + Engine zurücksetzen (Palette läuft weich weiter).
      const trackNow = live.trackKey
      if (lastTrackKey !== null && trackNow !== lastTrackKey) {
        director.reset(trackNow, nowMs)
        engine.reset()
      }
      if (lastTrackKey === null) {
        director.reset(trackNow, nowMs)
      }
      lastTrackKey = trackNow

      const mode = st.visualMode ?? 'auto'
      let desired: string | null = null
      if (mode === 'fractal') desired = fractalKeyForSong(trackNow)
      else if (mode === 'figures') desired = 'figures'
      else if (mode === 'mix') desired = 'mix'
      else if (mode === 'auto')
        desired = director.update(nowMs, audio.energy, {
          dropPulse: audio.dropPulse,
          calm: audio.calm,
          concert
        }).active

      if (desired && desired !== (transition ? transition.toKey : sceneKeys[activeSlot])) {
        startTransition(desired, nowMs, cssW, cssH, scale)
      }

      if (transition) {
        const p = smoothstep01((nowMs - transition.startedAt) / Math.max(1, transition.dur))
        const toEl = slotEl(transition.toSlot)
        const fromEl = slotEl(transition.fromSlot)
        if (toEl) toEl.style.opacity = String(p)
        if (fromEl) fromEl.style.opacity = String(1 - p)
        if (p >= 1) finishTransition()
      }

      // Palette: Cover-Ziel oder Preset, weich zwischen Songs gleitend.
      const paletteTarget =
        st.visualColorSource === 'preset'
          ? presetPalette(st.visualPresetPalette)
          : paletteFromHslStrings(live.palette)
      if (!paletteCurrent) paletteCurrent = clonePalette(paletteTarget)
      else paletteCurrent = lerpPalette(paletteCurrent, paletteTarget, 1 - Math.exp(-dt / 0.9))

      const fx: SceneFx = {
        timeSec: nowMs / 1000,
        palette: paletteCurrent,
        paletteTarget,
        intensity: effectiveIntensity(effSettings) * (reduced ? 0.6 : 1),
        pulseCap: gentlePulseCap(effSettings),
        gentle: st.visualGentle !== false,
        concert,
        reducedMotion: reduced,
        speed: clampVisualSpeed(st.visualSpeed),
        punchScale: clampVisualPunch(st.visualPunch),
        jumpScale: clampJumpScale(st.visualJumpScale),
        beamScale: clampBeamScale(st.visualBeamScale),
        holdScale: clampVisualHoldScale(st.visualHoldScale),
        formation: st.visualFormation ?? 'stage',
        figures: mergeFigures(live.customFigures, st, clampMaxFigures(st.visualMaxFigures)),
        maxFigures: clampMaxFigures(st.visualMaxFigures),
        viewport: { width: cssW, height: cssH }
      }

      for (let i = 0; i < 2; i += 1) {
        const scene = scenes[i]
        if (!scene) continue
        if (i !== activeSlot && (!transition || transition.toSlot !== i)) continue
        scene.update(dt, sceneAudio, fx)
        scene.render()
      }
    }
    raf = window.requestAnimationFrame(tick)

    const onVisibility = (): void => {
      lastTs = null
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibility)
      unsubscribe?.()
      for (const scene of scenes) scene?.dispose()
    }
    // Engine/Director sind_ref-basiert; der Loop liest alles Weitere live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div ref={rootRef} className="sp-visual-stage" aria-hidden>
      {[0, 1].map((slot) => (
        <div
          key={slot}
          ref={(el) => {
            slotRefs.current[slot] = el
          }}
          className="sp-visual-slot"
          style={{ opacity: slot === 0 ? 1 : 0, zIndex: 1 }}
        >
          <div
            ref={(el) => {
              bgHostRefs.current[slot] = el
            }}
            className="sp-visual-bg-host"
          />
          <div
            ref={(el) => {
              scrimRefs.current[slot] = el
            }}
            className="sp-visual-scrim"
          />
          <canvas
            ref={(el) => {
              figuresCanvasRefs.current[slot] = el
            }}
            className="sp-visual-figures-canvas"
          />
          <div
            ref={(el) => {
              animatedRefs.current[slot] = el
            }}
            className="sp-visual-animated-layer"
          />
        </div>
      ))}
    </div>
  )
})
