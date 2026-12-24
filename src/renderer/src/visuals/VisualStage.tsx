import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DisplayTelemetryReport, Settings } from '@shared/types'
import type { Palette } from '../hooks/useCoverPalette'
import { mergeFigures, useCustomFigures } from '../hooks/useFigureAssets'
import {
  AudioReactiveEngine,
  applyDebugFilter,
  frameCapturePerfTime,
  type DebugFilter,
  type FrameAudioState
} from './audioEngine'
import { AutoDirector, resolveAutoPool } from './autoDirector'
import {
  clamp01,
  clampBandGain,
  clampBeamScale,
  clampBeatDivision,
  clampFixedBpm,
  clampReactionsPerBeat,
  clampJumpScale,
  clampHalftoneStrength,
  clampMaxFigures,
  clampTypoEchoOpacity,
  clampVisualDim,
  clampVisualOffsetMs,
  clampVisualHoldScale,
  clampVisualIntensity,
  clampVisualPunch,
  clampVisualSensitivity,
  clampVisualSpeed,
  concertDimBonus,
  effectiveIntensity,
  gentlePulseCap,
  isConcertProfile
} from './config'
import { clonePalette, lerpPalette, paletteFromHslStrings, phrasePalette, presetPalette, type PaletteRgb } from './palette'
import { QualityScaler, resolveVisualTargetFps } from './quality'
import { createScene, type SceneContext, type SceneFx, type VisualScene } from './scenes'
import { drawHalftonePost, drawTypoEcho } from './canvas13Scenes'
import { coverFallbackPixels, extractTypoWord } from './viz13Logic'
import { expApproach } from './physics'
import { readLatestVisualFrame } from './visualFrameFeed'
import {
  TEST_PATTERN_OPTIONS,
  TEST_PULSE_MS,
  testFrameAt,
  testPatternCycle,
  type TestPatternId
} from './testPatterns'

export type VisualStageHandle = {
  /** Dezenten Impuls bei einem Lyrics-Zeilenwechsel auslösen. */
  pulseLyrics: () => void
  /** Lang gezogene Zeile/Pause als sanftes Zusatzsignal melden. */
  setLyricHold: (active: boolean) => void
  /** Beat-Phase um eine halbe Viertelnote verschieben (Host-Deck). */
  nudgeHalfBeat: () => void
  /** Einzelner Drop-Impuls für die Szenen (Host-Deck „Drop-Flash“). */
  dropFlash: () => void
  /** Auto-Regie: sofort zur nächsten Szene wechseln (Host-Deck). */
  advanceScene: () => void
}

type Props = {
  settings: Settings
  palette: Palette
  trackKey: string
  /** Albumcover-URL (CORS-sichere Texturquelle der 13er-Szenen). */
  coverUrl?: string
  /** Aktuelle Lyrics-Zeile fürs Typo-Echo. */
  lyricText?: string
  /** Songtitel + Artist als Typo-Fallback. */
  trackLabel?: string
  /** Track-BPM aus der Datenbank/Soloist (falls vorhanden) für den Grid-Lock. */
  trackBpm?: number
  /** Debug-Overlay: Offset direkt (±20 ms) ändern (persistiert der Aufrufer). */
  onVisualOffsetChange?: (ms: number) => void
  /** Testlabor-Slider: Visual-Einstellungen direkt patchen (persistiert der Aufrufer). */
  onVisualSettingsChange?: (patch: Partial<Settings>) => void
  /** Laufende Szene an den Aufrufer melden (Host-Deck-State). */
  onSceneChange?: (scene: string) => void
  /** Kompakte Engine-Telemetrie (~10 Hz) an den Aufrufer melden (Host-Deck). */
  onTelemetry?: (report: DisplayTelemetryReport) => void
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
export const VisualStage = forwardRef<VisualStageHandle, Props>(function VisualStage(
  { settings, palette, trackKey, coverUrl, lyricText, trackLabel, onVisualOffsetChange, onVisualSettingsChange, onSceneChange, onTelemetry },
  ref
) {
  const rootRef = useRef<HTMLDivElement>(null)
  const slotRefs = useRef<Array<HTMLDivElement | null>>([])
  const bgHostRefs = useRef<Array<HTMLDivElement | null>>([])
  const figuresCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([])
  const animatedRefs = useRef<Array<HTMLDivElement | null>>([])
  const typoCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([])
  const halftoneCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([])
  const coverCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const coverStatusRef = useRef<'COVER_CORS_OK' | 'PROCEDURAL_FALLBACK'>('PROCEDURAL_FALLBACK')
  const lastCoverKeyRef = useRef<string>('')
  const coverLoadTokenRef = useRef(0)
  const typoOverlayStateRef = useRef<{ word: string; fade: number }>({ word: '', fade: 0 })
  const scrimRefs = useRef<Array<HTMLDivElement | null>>([])
  const debugFilterRef = useRef<DebugFilter>('all')
  const debugSourceRef = useRef<HTMLSpanElement>(null)
  const debugRateRef = useRef<HTMLSpanElement>(null)
  const debugInputRef = useRef<HTMLSpanElement>(null)
  const debugBpmRef = useRef<HTMLSpanElement>(null)
  const debugStateRef = useRef<HTMLSpanElement>(null)
  const debugOffsetRef = useRef<HTMLSpanElement>(null)
  const debugFpsRef = useRef<HTMLSpanElement>(null)
  const debugLedsRef = useRef<Record<string, HTMLSpanElement | null>>({})
  const debugFilterBtnsRef = useRef<Record<string, HTMLButtonElement | null>>({})

  const engineRef = useRef<AudioReactiveEngine | null>(null)
  // Sehr reaktive Hüllkurven: kürzere Attack/Release als der Engine-Default
  // (45/280 ms) – Band-Energien schlagen schneller an und fallen zügiger ab.
  // Beat-/Trigger-Pulse sind ereignisgesteuert und davon unberührt.
  if (!engineRef.current) engineRef.current = new AudioReactiveEngine({ attackSec: 0.025, releaseSec: 0.22 })
  const directorRef = useRef<AutoDirector | null>(null)
  if (!directorRef.current) directorRef.current = new AutoDirector()
  const appliedAutoPoolRef = useRef<string>('')

  const systemReducedRef = useRef<boolean>(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )

  const { figures: customFigures } = useCustomFigures(settings.visualFigureSet ?? '')

  const liveRef = useRef({ settings, palette, trackKey, coverUrl, lyricText, trackLabel, customFigures, onVisualOffsetChange, onVisualSettingsChange, onSceneChange, onTelemetry })
  liveRef.current = { settings, palette, trackKey, coverUrl, lyricText, trackLabel, customFigures, onVisualOffsetChange, onVisualSettingsChange, onSceneChange, onTelemetry }
  const lastEnergyRef = useRef(0)
  const lastReportedSceneRef = useRef<string | null>(null)
  const lastTelemetryReportAtRef = useRef(-Infinity)

  // Testlabor (Sync-Debug): synthetische Muster statt Live-Frames.
  // Zustand für die Panel-UI; Spiegel-Ref für den rAF-Tick.
  const [testActive, setTestActive] = useState(false)
  const [testPattern, setTestPattern] = useState<TestPatternId>('kick-snare')
  const [testBpm, setTestBpm] = useState(120)
  const [testAmplitude, setTestAmplitude] = useState(1)
  const testRef = useRef({ active: false, pattern: 'kick-snare' as TestPatternId, bpm: 120, amplitude: 1 })
  testRef.current = { active: testActive, pattern: testPattern, bpm: testBpm, amplitude: testAmplitude }
  const testResetRef = useRef(false)
  const testCountsRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!settings.visualSyncDebug) setTestActive(false)
  }, [settings.visualSyncDebug])

  useImperativeHandle(ref, () => ({
    pulseLyrics: () => {
      engineRef.current?.pulseLyrics(performance.now())
    },
    setLyricHold: (active: boolean) => {
      engineRef.current?.setLyricHold(active)
    },
    nudgeHalfBeat: () => {
      engineRef.current?.nudgeHalfBeat()
    },
    dropFlash: () => {
      engineRef.current?.flashDrop(performance.now())
    },
    advanceScene: () => {
      directorRef.current?.forceNext(performance.now(), lastEnergyRef.current)
    }
  }))

  const ensureCoverCanvas = (): HTMLCanvasElement | null => {
    if (coverCanvasRef.current) return coverCanvasRef.current
    if (typeof document === 'undefined') return null
    const c = document.createElement('canvas')
    c.width = 256
    c.height = 256
    coverCanvasRef.current = c
    return c
  }

  const drawProceduralCover = (canvas: HTMLCanvasElement, pal: PaletteRgb, seedKey: string): void => {
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    coverStatusRef.current = 'PROCEDURAL_FALLBACK'
    try {
      const pixels = coverFallbackPixels(256, pal.primary, pal.secondary, pal.accent, seedKey)
      const imgData = ctx.createImageData(256, 256)
      imgData.data.set(pixels)
      ctx.putImageData(imgData, 0, 0)
      canvas.dataset.version = seedKey + '|PROCEDURAL_FALLBACK'
    } catch {
      // Prozeduraler Verlauf als letzte Stufe.
      ctx.fillStyle = '#160a2e'
      ctx.fillRect(0, 0, 256, 256)
    }
  }

  const loadCoverIntoCanvas = (url: string | undefined, seedKey: string): void => {
    const canvas = ensureCoverCanvas()
    if (!canvas) return
    // Laufende Nummer: ein spät eintreffendes altes Bild darf den neuen Song nicht überschreiben.
    const token = ++coverLoadTokenRef.current
    const pal = paletteFromHslStrings(liveRef.current.palette)
    if (!url) {
      drawProceduralCover(canvas, pal, seedKey)
      return
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (token !== coverLoadTokenRef.current) return
      try {
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('kein 2d-ctx')
        const iw = img.naturalWidth || 256
        const ih = img.naturalHeight || 256
        const side = Math.min(iw, ih)
        ctx.clearRect(0, 0, 256, 256)
        ctx.drawImage(img, (iw - side) / 2, (ih - side) / 2, side, side, 0, 0, 256, 256)
        coverStatusRef.current = 'COVER_CORS_OK'
        canvas.dataset.version = seedKey + '|COVER_CORS_OK'
      } catch {
        if (token === coverLoadTokenRef.current) drawProceduralCover(canvas, pal, seedKey)
      }
    }
    img.onerror = () => {
      if (token === coverLoadTokenRef.current) drawProceduralCover(canvas, pal, seedKey)
    }
    img.src = url
  }

  useEffect(() => {
    ensureCoverCanvas()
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

    let pushedSeq = 0
    let lastPushAtPerf = -Infinity
    let lastFrameSourceLabel = ''
    const debugText = (el: HTMLElement | null, text: string): void => {
      if (el && el.textContent !== text) el.textContent = text
    }
    const debugClass = (el: HTMLElement | null, className: string, on: boolean): void => {
      if (el) el.classList.toggle(className, on)
    }

    const slotEl = (i: number): HTMLDivElement | null => slotRefs.current[i] ?? null
    const slotCtx = (i: number): SceneContext => ({
      bgHost: bgHostRefs.current[i] as HTMLDivElement,
      figuresCanvas: figuresCanvasRefs.current[i] as HTMLCanvasElement,
      animatedLayer: animatedRefs.current[i] as HTMLDivElement,
      coverCanvas: coverCanvasRef.current
    })

    const applySizes = (cssW: number, cssH: number, scale: number): void => {
      for (let i = 0; i < 2; i += 1) {
        const canvas = figuresCanvasRefs.current[i]
        if (canvas) {
          canvas.width = Math.max(2, Math.round(cssW * scale))
          canvas.height = Math.max(2, Math.round(cssH * scale))
        }
        const typoCanvasEl = typoCanvasRefs.current[i]
        if (typoCanvasEl) {
          typoCanvasEl.width = Math.max(2, Math.round(cssW * scale))
          typoCanvasEl.height = Math.max(2, Math.round(cssH * scale))
        }
        const halftoneCanvasEl = halftoneCanvasRefs.current[i]
        if (halftoneCanvasEl) {
          halftoneCanvasEl.width = Math.max(2, Math.round(cssW * scale * 0.6))
          halftoneCanvasEl.height = Math.max(2, Math.round(cssH * scale * 0.6))
        }
        scenes[i]?.resize(cssW, cssH, scale)
      }
    }

    // Slot vor Wiederverwendung komplett leeren: Nicht jede Szene entfernt
    // ihre DOM-Elemente/Canvas-Inhalte im Dispose (z. B. lässt SpriteArena
    // das figuresCanvas stehen, MLG-Video kann asynchron nach dem Dispose
    // angehängt werden). Übrig gebliebene Elemente einer Vorgänger-Szene
    // würden sonst in der nächsten Szene sichtbar überlagern.
    const clearSlot = (i: number): void => {
      bgHostRefs.current[i]?.replaceChildren()
      animatedRefs.current[i]?.replaceChildren()
      for (const c of [figuresCanvasRefs.current[i], typoCanvasRefs.current[i], halftoneCanvasRefs.current[i]]) {
        if (!c || c.width === 0) continue
        try {
          c.getContext('2d')?.clearRect(0, 0, c.width, c.height)
        } catch {
          // WebGL-Canvas (kein 2D-Kontext) – nichts zu leeren.
        }
      }
    }

    const finishTransition = (): void => {
      if (!transition) return
      const from = transition.fromSlot
      const to = transition.toSlot
      scenes[from]?.dispose()
      scenes[from] = null
      sceneKeys[from] = null
      clearSlot(from)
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
        clearSlot(0)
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
      clearSlot(toSlot)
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
    // Leistungsmessung (Debug-Overlay + Konsole bei aktivem Sync-Debug).
    let perfFrames = 0
    let perfTotalMs = 0
    let perfWorstMs = 0
    let perfLogAt = 0
    let perfShownAt = 0
    let perfEmaMs = 16.7
    // Testlabor-Generatorzustand (lebt nur in diesem Effekt).
    const lab = {
      cycleStart: -Infinity,
      cyclePattern: '' as string,
      cycleBpm: 0,
      fired: new Set<number>(),
      soll: { kick: 0, snare: 0, hat: 0 },
      base: null as null | { kick: number; snare: number; hat: number },
      lastCounts: { kick: 0, snare: 0, hat: 0 }
    }

    const tick = (nowMs: number): void => {
      raf = window.requestAnimationFrame(tick)
      const root = rootRef.current
      if (!root || document.hidden) {
        lastTs = null
        return
      }
      // Ziel-Bildrate: Zwischenframes werden übersprungen, bevor irgendeine
      // Arbeit anfällt. lastTs bleibt dabei unangetastet, damit dt beim
      // nächsten gerenderten Frame die echte vergangene Zeit abbildet
      // (Animationen laufen weiter in Echtzeit, nur seltener gerendert).
      const targetFps = resolveVisualTargetFps(liveRef.current.settings.visualTargetFps)
      if (targetFps > 0 && lastTs !== null && nowMs - lastTs < 1000 / targetFps - 1) return
      if (lastTs === null) lastTs = nowMs
      const rawDtMs = Math.max(0.001, nowMs - lastTs)
      const dtMs = Math.max(0, Math.min(50, rawDtMs))
      lastTs = nowMs
      const dt = Math.max(0.001, dtMs / 1000)
      perfFrames += 1
      perfTotalMs += rawDtMs
      if (rawDtMs > perfWorstMs) perfWorstMs = rawDtMs
      perfEmaMs = perfEmaMs * 0.9 + rawDtMs * 0.1

      const live = liveRef.current
      const st = live.settings

      const wantedQuality = st.visualQuality ?? 'auto'
      if (wantedQuality !== qualitySetting) {
        qualitySetting = wantedQuality
        quality = new QualityScaler(wantedQuality)
        lastCssW = 0
      }
      quality.setTargetFps(targetFps)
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

      // Zentraler Frame-Ingest: genau ein Feed/IPC-Listener, ein Push pro
      // neuem Frame, eine FrameAudioState pro rAF (dt <= 50 ms).
      // Testlabor aktiv: synthetische Muster statt Live-Frames (gleiches
      // pushFrame-Verfahren – die Engine sieht eine echte Quelle).
      const labState = testRef.current
      if (labState.active) {
        const cycle = testPatternCycle(labState.pattern, labState.bpm)
        if (
          !Number.isFinite(lab.cycleStart) ||
          nowMs - lab.cycleStart >= cycle.cycleMs ||
          lab.cyclePattern !== labState.pattern ||
          lab.cycleBpm !== labState.bpm
        ) {
          lab.cycleStart = nowMs
          lab.cyclePattern = labState.pattern
          lab.cycleBpm = labState.bpm
          lab.fired = new Set<number>()
        }
        const pos = nowMs - lab.cycleStart
        const flags = { kick: false, snare: false, hat: false }
        cycle.events.forEach((event, idx) => {
          if (pos >= event.atMs && pos < event.atMs + TEST_PULSE_MS) {
            flags.kick ||= event.kick
            flags.snare ||= event.snare
            flags.hat ||= event.hat
          }
          if (pos >= event.atMs && !lab.fired.has(idx)) {
            lab.fired.add(idx)
            if (event.kick) lab.soll.kick += 1
            if (event.snare) lab.soll.snare += 1
            if (event.hat) lab.soll.hat += 1
          }
        })
        if (lab.base === null) lab.base = { ...lab.lastCounts }
        if (testResetRef.current) {
          testResetRef.current = false
          lab.soll = { kick: 0, snare: 0, hat: 0 }
          lab.base = { ...lab.lastCounts }
        }
        const frame = testFrameAt(flags, labState.amplitude)
        engine.pushFrame(frame.bands, frame.rms, nowMs, frame.kickLevel, undefined, {
          snare: frame.snareEnv,
          hat: frame.hatEnv,
          synthetic: true
        })
        lastFrameSourceLabel = 'TEST'
      } else {
        const incoming = readLatestVisualFrame()
        if (incoming && incoming.seq !== pushedSeq) {
          pushedSeq = incoming.seq
          lastFrameSourceLabel =
            incoming.source === 'wasapi-loopback'
              ? 'WASAPI'
              : incoming.source === 'pipewire'
                ? 'PIPEWIRE'
                : ''
          const at = frameCapturePerfTime(
            { captureTsMs: incoming.captureTsMs },
            incoming.receivedAtPerf,
            incoming.receivedAtDate
          )
          // Monoton klemmen (IPC-Jitter kann Zeitstempel minimal vertauschen).
          const pushAt = Math.max(at, lastPushAtPerf)
          lastPushAtPerf = pushAt
          engine.pushFrame(incoming.bands, incoming.rms, pushAt, incoming.kick, incoming.sustain, {
            sampleRate: incoming.sampleRate,
            peak: incoming.peak,
            clipped: incoming.clipped,
            snare: incoming.snare,
            hat: incoming.hat
          })
        }
      }
      const audio: FrameAudioState = engine.update(nowMs)
      lab.lastCounts = { kick: audio.kickCount, snare: audio.snareCount, hat: audio.hatCount }
      lastEnergyRef.current = audio.energy

      // Host-Deck-State: laufende Szene bei Wechsel melden, kompakte
      // Engine-Telemetrie gedrosselt (~10 Hz) weitermelden. Beides geht
      // an den Aufrufer (App → Main-State-Broker → Host-Fenster).
      {
        const shownScene = transition ? transition.toKey : sceneKeys[activeSlot]
        if (shownScene && shownScene !== lastReportedSceneRef.current) {
          lastReportedSceneRef.current = shownScene
          liveRef.current.onSceneChange?.(shownScene)
        }
        if (nowMs - lastTelemetryReportAtRef.current >= 100) {
          lastTelemetryReportAtRef.current = nowMs
          liveRef.current.onTelemetry?.({
            source: testRef.current.active
              ? 'ambient'
              : audio.source === 'live'
                ? lastFrameSourceLabel === 'WASAPI'
                  ? 'wasapi-loopback'
                  : 'pipewire'
                : 'ambient',
            bpm: audio.bpm,
            bpmConfidence: audio.bpmConfidence,
            inputRms: audio.inputRms,
            inputPeak: audio.inputPeak,
            inputClipped: audio.inputClipped,
            kick: audio.kick || audio.kickPulse > 0.12,
            snare: audio.snare || audio.snarePulse > 0.15 || audio.snareAccentPulse > 0.1,
            hat: audio.hat || audio.hatPulse > 0.12,
            hold: audio.isHolding,
            songState: audio.songState
          })
        }
      }

      // Band-Verstärkungen (Bass/Mitten/Höhen) wirken auf die Szenen-Signale,
      // nicht auf Erkennung (Drop/Calm/BPM bleiben am echten Signal).
      const bassGain = clampBandGain(st.visualBassGain)
      const midGain = clampBandGain(st.visualMidGain)
      const highGain = clampBandGain(st.visualHighGain)
      const gainedAudio: FrameAudioState =
        bassGain === 1 && midGain === 1 && highGain === 1
          ? audio
          : {
              ...audio,
              sub: clamp01(audio.sub * bassGain),
              bass: clamp01(audio.bass * bassGain),
              mid: clamp01(audio.mid * midGain),
              high: clamp01(audio.high * highGain)
            }
      // Debug-Isolationsfilter wirkt nur auf die Szenen, nie auf Erkennung/Clock.
      const sceneAudio = applyDebugFilter(gainedAudio, debugFilterRef.current)

      if (live.settings.visualSyncDebug) {
        const offsetNow = clampVisualOffsetMs(live.settings.visualOffsetMs)
        debugText(
          debugSourceRef.current,
          testRef.current.active
            ? 'TEST'
            : audio.source === 'live'
              ? `LIVE${lastFrameSourceLabel ? ` · ${lastFrameSourceLabel}` : ''}`
              : 'FALLBACK'
        )
        if (testRef.current.active && lab.base) {
          debugText(
            testCountsRef.current,
            `Soll K/S/H ${lab.soll.kick}/${lab.soll.snare}/${lab.soll.hat} · Ist ${lab.lastCounts.kick - lab.base.kick}/${lab.lastCounts.snare - lab.base.snare}/${lab.lastCounts.hat - lab.base.hat}`
          )
        }
        debugSourceRef.current?.classList.toggle('is-live', audio.source === 'live')
        debugText(debugRateRef.current, `${audio.sampleRate} Hz`)
        debugText(
          debugInputRef.current,
          `RMS ${audio.inputRms.toFixed(3)} · Peak ${audio.inputPeak.toFixed(2)}${audio.inputClipped ? ' · CLIP' : ''}`
        )
        debugText(
          debugBpmRef.current,
          `${audio.bpm !== null ? audio.bpm.toFixed(1) : '—'} BPM · Conf ${(audio.bpmConfidence * 100).toFixed(0)}%`
        )
        debugText(
          debugStateRef.current,
          `${audio.songState.toUpperCase()} · Takt ${audio.barIndex + 1} · Phrase ${Math.round(audio.phraseProgress * 100)}% · ${coverStatusRef.current}`
        )
        debugText(debugOffsetRef.current, `${offsetNow > 0 ? '+' : ''}${offsetNow} ms`)
        if (nowMs - perfShownAt >= 500) {
          perfShownAt = nowMs
          debugText(
            debugFpsRef.current,
            `${(1000 / Math.max(1, perfEmaMs)).toFixed(0)} FPS · ${perfEmaMs.toFixed(1)} ms · Q ${quality.multiplier.toFixed(2)}×`
          )
        }
        if (perfLogAt === 0) perfLogAt = nowMs
        if (nowMs - perfLogAt >= 2000) {
          const elapsed = Math.max(1, nowMs - perfLogAt)
          const fps = (perfFrames * 1000) / elapsed
          const avgMs = perfTotalMs / Math.max(1, perfFrames)
          const shownKey = transition ? transition.toKey : sceneKeys[activeSlot]
          const bgCanvas = bgHostRefs.current[activeSlot]?.querySelector('canvas') as HTMLCanvasElement | null
          const sizeCv = bgCanvas ?? figuresCanvasRefs.current[activeSlot]
          console.log(
            `[visual-perf] scene=${shownKey ?? 'none'} fps=${fps.toFixed(1)} avgMs=${avgMs.toFixed(2)} worstMs=${perfWorstMs.toFixed(1)}` +
              ` scale=${scale.toFixed(2)} size=${Math.round(cssW)}x${Math.round(cssH)}` +
              ` canvas=${sizeCv?.width ?? 0}x${sizeCv?.height ?? 0} q=${quality.multiplier.toFixed(2)}`
          )
          perfFrames = 0
          perfTotalMs = 0
          perfWorstMs = 0
          perfLogAt = nowMs
        }
        const leds: Record<string, boolean> = {
          kick: audio.kick || audio.kickPulse > 0.12,
          snare: audio.snare || audio.snarePulse > 0.15 || audio.snareAccentPulse > 0.1,
          hat: audio.hat || audio.hatPulse > 0.12,
          bass: audio.bassHold > 0.1,
          lead: audio.leadHold > 0.1,
          bar: audio.isDownbeat || audio.downbeatPulse > 0.18
        }
        for (const key of Object.keys(leds)) debugClass(debugLedsRef.current[key], 'is-on', leds[key])
        for (const key of Object.keys(debugFilterBtnsRef.current)) {
          debugClass(debugFilterBtnsRef.current[key], 'is-active', key === debugFilterRef.current)
        }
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

      const coverKey = (live.coverUrl ?? '') + '|' + trackNow
      if (coverKey !== lastCoverKeyRef.current) {
        lastCoverKeyRef.current = coverKey
        loadCoverIntoCanvas(live.coverUrl, trackNow)
      }

      const mode = st.visualMode ?? 'auto'
      let desired: string | null = null
      if (mode === 'fractal') desired = fractalKeyForSong(trackNow)
      else if (mode === 'figures') desired = 'figures'
      else if (mode === 'mix') desired = 'mix'
      else if (mode === 'illuminati') desired = 'illuminati'
      else if (mode === 'mlg') desired = 'mlg'
      else if (mode === 'auto') {
        // Nutzer-Auswahl der Auto-Szenen anwenden (Toggle in F1).
        const pool = resolveAutoPool(st.visualAutoScenes)
        const poolKey = pool.join('|')
        if (poolKey !== appliedAutoPoolRef.current) {
          appliedAutoPoolRef.current = poolKey
          director.setPool(pool)
        }
        desired = director.update(nowMs, audio.energy, {
          dropPulse: audio.dropPulse,
          calm: audio.calm,
          concert,
          phraseIndex: audio.phraseIndex,
          barIndex: audio.barIndex,
          beatPhase: audio.beatPhase,
          macroEnergy: audio.macroEnergy,
          songState: audio.songState
        }).active
      } else if (mode !== 'off') {
        // Alle übrigen Modi sind direkte Szenen-Schlüssel (13er-Sammlung).
        desired = mode
      }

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
      const basePaletteTarget =
        st.visualColorSource === 'preset'
          ? presetPalette(st.visualPresetPalette)
          : paletteFromHslStrings(live.palette)
      // Harmonische Palettenvariante nur pro Phrase (stabil, kein Beat-Farbwechsel).
      const paletteTarget = phrasePalette(basePaletteTarget, audio.phraseIndex, 0.28)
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
        figures: mergeFigures(live.customFigures, clampMaxFigures(st.visualMaxFigures)),
        maxFigures: clampMaxFigures(st.visualMaxFigures),
        viewport: { width: cssW, height: cssH },
        typoText: live.lyricText ?? '',
        trackLabel: live.trackLabel ?? '',
        drosteDirection: st.visualDrosteDirection ?? 'in'
      }

      for (let i = 0; i < 2; i += 1) {
        const scene = scenes[i]
        if (!scene) continue
        if (i !== activeSlot && (!transition || transition.toSlot !== i)) continue
        scene.update(dt, sceneAudio, fx)
        scene.render()
      }

      // Zusatz-Layer nur auf der aktiven Szene: Typo-Echo + Halftone-Post
      // (beide unter dem Lyrics-Scrim der Karaoke-Ebene, Deckkraft gedeckelt).
      {
        const typoCanvasEl = typoCanvasRefs.current[activeSlot]
        if (typoCanvasEl) {
          const tctx = typoCanvasEl.getContext('2d')
          if (tctx) {
            tctx.setTransform(1, 0, 0, 1, 0, 0)
            tctx.clearRect(0, 0, typoCanvasEl.width, typoCanvasEl.height)
            if (st.visualTypoEchoEnabled && sceneKeys[activeSlot] !== 'typo-echo') {
              const wantWord = extractTypoWord(fx.typoText ?? '', fx.trackLabel ?? '')
              const tstate = typoOverlayStateRef.current
              if (wantWord !== tstate.word) {
                tstate.word = wantWord
                tstate.fade = 0
              }
              tstate.fade = expApproach(tstate.fade, 1, dt, 0.18)
              tctx.scale(typoCanvasEl.width / Math.max(1, cssW), typoCanvasEl.height / Math.max(1, cssH))
              drawTypoEcho(tctx, cssW, cssH, tstate.word, tstate.fade, sceneAudio, fx, clampTypoEchoOpacity(st.visualTypoEchoOpacity))
            }
          }
        }
        const htCanvasEl = halftoneCanvasRefs.current[activeSlot]
        if (htCanvasEl) {
          const hctx = htCanvasEl.getContext('2d')
          if (hctx) {
            hctx.setTransform(1, 0, 0, 1, 0, 0)
            hctx.clearRect(0, 0, htCanvasEl.width, htCanvasEl.height)
            if (st.visualHalftonePostEnabled) {
              const bgHost = bgHostRefs.current[activeSlot]
              const fallbackEl = bgHost?.querySelector('.sp-visual-fallback-canvas') as HTMLCanvasElement | null
              const bgCanvasEl = (fallbackEl ?? bgHost?.querySelector('canvas')) as HTMLCanvasElement | null
              // Canvas-2D-Szenen (XY, Rutt-Etra, …) liegen auf dem Figures-Canvas,
              // GL-/Fraktal-Szenen im bgHost – beide sollen den Post-Pass bekommen.
              const source =
                bgCanvasEl && bgCanvasEl.width > 0
                  ? bgCanvasEl
                  : figuresCanvasRefs.current[activeSlot] ?? coverCanvasRef.current
              if (source) {
                hctx.scale(htCanvasEl.width / Math.max(1, cssW), htCanvasEl.height / Math.max(1, cssH))
                drawHalftonePost(hctx, source, cssW, cssH, clampHalftoneStrength(st.visualHalftoneStrength), [
                  fx.palette.primary,
                  fx.palette.accent,
                  fx.palette.secondary
                ])
              }
            }
          }
        }
      }
    }
    raf = window.requestAnimationFrame(tick)

    const onVisibility = (): void => {
      lastTs = null
      perfFrames = 0
      perfTotalMs = 0
      perfWorstMs = 0
      perfLogAt = 0
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibility)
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
          <canvas
            ref={(el) => {
              typoCanvasRefs.current[slot] = el
            }}
            className="sp-visual-overlay-canvas"
            aria-hidden
          />
          <canvas
            ref={(el) => {
              halftoneCanvasRefs.current[slot] = el
            }}
            className="sp-visual-overlay-canvas"
            aria-hidden
          />
        </div>
      ))}
      {/* Portal an den Body: Die VisualStage ist ein eigener
          Stacking-Kontext unter der Karaoke-Bühne – ohne Portal
          lägen Panel/Klicks unter der Lyrics-Ebene. */}
      {createPortal(
        <div
          className="sp-sync-debug"
          aria-label="Sync-Debug"
          aria-hidden={!settings.visualSyncDebug}
          style={{ display: settings.visualSyncDebug ? undefined : 'none' }}
        >
        <div className="sp-sync-debug-head">
          <b>Sync-Debug</b>
          <span ref={debugSourceRef} className="sp-sync-debug-source">
            LIVE/FALLBACK
          </span>
          <span ref={debugRateRef}>22050 Hz</span>
        </div>
        <div className="sp-sync-debug-grid">
          <span ref={debugInputRef}>RMS —</span>
          <span ref={debugBpmRef}>— BPM · Conf —</span>
          <span ref={debugStateRef}>—</span>
          <span ref={debugOffsetRef}>0 ms</span>
          <span ref={debugFpsRef}>— FPS</span>
        </div>
        <div className="sp-sync-debug-lights" aria-label="Trigger-LEDs">
          {(
            [
              ['kick', 'KICK'],
              ['snare', 'SNARE'],
              ['hat', 'HAT'],
              ['bass', 'BASS-HOLD'],
              ['lead', 'LEAD-HOLD'],
              ['bar', 'BAR-1']
            ] as Array<[string, string]>
          ).map(([key, label]) => (
            <span key={key} className="sp-sync-debug-led-wrap">
              <span
                ref={(el) => {
                  debugLedsRef.current[key] = el
                }}
                className="sp-sync-debug-led"
              />
              {label}
            </span>
          ))}
        </div>
        <div className="sp-sync-debug-actions">
          <button
            type="button"
            onClick={() => {
              const cur = clampVisualOffsetMs(liveRef.current.settings.visualOffsetMs)
              liveRef.current.onVisualOffsetChange?.(clampVisualOffsetMs(cur - 20))
            }}
          >
            −20 ms
          </button>
          <button
            type="button"
            onClick={() => {
              const cur = clampVisualOffsetMs(liveRef.current.settings.visualOffsetMs)
              liveRef.current.onVisualOffsetChange?.(clampVisualOffsetMs(cur + 20))
            }}
          >
            +20 ms
          </button>
          <button type="button" onClick={() => engineRef.current?.nudgeHalfBeat()}>
            ½-Beat-Flip
          </button>
        </div>
        <div className="sp-sync-debug-actions" aria-label="Signal-Isolation">
          {(
            [
              ['all', 'Alles'],
              ['kick', 'Nur Kick'],
              ['sustain', 'Nur Sustain'],
              ['beat-grid', 'Nur Beat-Grid']
            ] as Array<[DebugFilter, string]>
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              ref={(el) => {
                debugFilterBtnsRef.current[value] = el
              }}
              className={debugFilterRef.current === value ? 'is-active' : ''}
              onClick={() => {
                debugFilterRef.current = value
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="sp-sync-debug-actions" aria-label="Testlabor">
          <button
            type="button"
            className={testActive ? 'is-active' : ''}
            onClick={() => setTestActive((a) => !a)}
          >
            {testActive ? 'Testlabor AUS' : 'Testlabor AN'}
          </button>
          {testActive ? <span className="sp-testlab-badge">TEST – kein Live-Audio</span> : null}
        </div>
        {testActive ? (
          <>
            <div className="sp-sync-debug-actions" aria-label="Testmuster">
              {TEST_PATTERN_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={testPattern === option.id ? 'is-active' : ''}
                  onClick={() => setTestPattern(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {(
              [
                {
                  label: 'Tempo (Muster)',
                  display: `${testBpm} BPM`,
                  min: 60,
                  max: 180,
                  step: 1,
                  value: testBpm,
                  apply: (v: number) => setTestBpm(v)
                },
                {
                  label: 'Amplitude (weich↔hart)',
                  display: `${testAmplitude.toFixed(2)}×`,
                  min: 0.3,
                  max: 1.3,
                  step: 0.05,
                  value: testAmplitude,
                  apply: (v: number) => setTestAmplitude(v)
                },
                {
                  label: 'Empfindlichkeit (Erkennung)',
                  display: `${clampVisualSensitivity(settings.visualSensitivity).toFixed(2)}×`,
                  min: 0.5,
                  max: 2,
                  step: 0.05,
                  value: clampVisualSensitivity(settings.visualSensitivity),
                  apply: (v: number) => liveRef.current.onVisualSettingsChange?.({ visualSensitivity: v })
                },
                {
                  label: 'Wucht (Darstellung)',
                  display: `${clampVisualPunch(settings.visualPunch).toFixed(2)}×`,
                  min: 0,
                  max: 2.5,
                  step: 0.05,
                  value: clampVisualPunch(settings.visualPunch),
                  apply: (v: number) => liveRef.current.onVisualSettingsChange?.({ visualPunch: v })
                },
                {
                  label: 'Bass (Darstellung)',
                  display: `${clampBandGain(settings.visualBassGain).toFixed(2)}×`,
                  min: 0,
                  max: 2,
                  step: 0.05,
                  value: clampBandGain(settings.visualBassGain),
                  apply: (v: number) => liveRef.current.onVisualSettingsChange?.({ visualBassGain: v })
                },
                {
                  label: 'Mitten (Darstellung)',
                  display: `${clampBandGain(settings.visualMidGain).toFixed(2)}×`,
                  min: 0,
                  max: 2,
                  step: 0.05,
                  value: clampBandGain(settings.visualMidGain),
                  apply: (v: number) => liveRef.current.onVisualSettingsChange?.({ visualMidGain: v })
                },
                {
                  label: 'Höhen (Darstellung)',
                  display: `${clampBandGain(settings.visualHighGain).toFixed(2)}×`,
                  min: 0,
                  max: 2,
                  step: 0.05,
                  value: clampBandGain(settings.visualHighGain),
                  apply: (v: number) => liveRef.current.onVisualSettingsChange?.({ visualHighGain: v })
                },
                {
                  label: 'Intensität',
                  display: `${clampVisualIntensity(settings.visualIntensity).toFixed(2)}×`,
                  min: 0,
                  max: 2,
                  step: 0.05,
                  value: clampVisualIntensity(settings.visualIntensity),
                  apply: (v: number) => liveRef.current.onVisualSettingsChange?.({ visualIntensity: v })
                },
                {
                  label: 'Sync-Offset',
                  display: `${clampVisualOffsetMs(settings.visualOffsetMs)} ms`,
                  min: -500,
                  max: 500,
                  step: 10,
                  value: clampVisualOffsetMs(settings.visualOffsetMs),
                  apply: (v: number) => liveRef.current.onVisualOffsetChange?.(v)
                }
              ] as Array<{
                label: string
                display: string
                min: number
                max: number
                step: number
                value: number
                apply: (v: number) => void
              }>
            ).map((slider) => (
              <label key={slider.label} className="sp-testlab-slider">
                <span>
                  {slider.label}: {slider.display}
                </span>
                <input
                  type="range"
                  min={slider.min}
                  max={slider.max}
                  step={slider.step}
                  value={slider.value}
                  onChange={(e) => slider.apply(Number(e.target.value))}
                />
              </label>
            ))}
            <div className="sp-sync-debug-actions">
              <span ref={testCountsRef}>Soll/Ist —</span>
              <button
                type="button"
                onClick={() => {
                  testResetRef.current = true
                }}
              >
                Zähler zurücksetzen
              </button>
            </div>
            <div className="sp-field-hint">
              Soll ≈ Ist heißt: die Erkennung trifft das Muster sauber. Schlägt z. B. ein Snare als Extra-Kick durch,
              Empfindlichkeit senken; fehlen weiche Schläge, Empfindlichkeit erhöhen. Wucht/Gains formen danach nur
              die Darstellung.
            </div>
          </>
        ) : null}
        </div>,
        document.body
      )}
    </div>
  )
})
