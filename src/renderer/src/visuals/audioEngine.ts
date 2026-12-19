import type { SustainFrameData } from '@shared/types'
import { clamp01, clampVisualOffsetMs, clampFixedBpm, clampReactionsPerBeat, clampVisualSensitivity } from './config.ts'

/**
 * AudioReactiveEngine – UI-entkoppelte Analyse-Schicht über den 24
 * Pegelbändern des Main-Prozesses (PipeWire-Monitor-FFT, ~20 FPS).
 *
 * Eingabe:  pushFrame(bands, rms, nowMs) – Rohdaten aus `visualizer:frame`.
 * Ausgabe:  update(nowMs) → normalisierte Signale 0..1 für alle Szenen:
 *           Sub-Bass/Bass/Mitten/Höhen/Energie (Attack/Release-gehüllt),
 *           Beat (adaptiver Onset + Cooldown), BPM-Schätzung, Lyrics-Impuls.
 *
 * Sync-Offset: positives `offsetMs` verzögert die Visuals über einen
 * Ringpuffer (Ausgleich für Audio-Latenz, z. B. Bluetooth). Negativ wird
 * auf 0 geklemmt (Zukunft ist nicht darstellbar) – der Reglerbereich
 * bleibt trotzdem -500..+500 ms wie in den Einstellungen spezifiziert.
 *
 * Fallback: Kein/zu leises Live-Signal → sanfte Ambient-Bewegung im
 * geschätzten Tempo, weich übergeblendet (kein Einfrieren, kein Sprung).
 */

export type BandFeatures = {
  sub: number
  bass: number
  mid: number
  high: number
  energy: number
  rms: number
}

export type AudioState = BandFeatures & {
  /** Beat in diesem Update ausgelöst (Live-Onset oder Ambient-Takt). */
  beat: boolean
  /** Laufende Beat-Zählung (monoton) – Szenen triggern pro neuem Wert. */
  beatCount: number
  /** Abklingender Beat-Impuls 0..1 (1 = gerade Beat). */
  beatPulse: number
  /** Kontinuierliche Phase im aktuellen Beat: 0 = gerade Beat, →1 = nächster Beat. */
  beatPhase: number
  /** Beat-Zähler mit weichem Übergang (springt im ersten Drittel des Beats aufs nächste Viertel) – für taktstarr synchronisierte Animationen (Shader-Rotation pro Beat). */
  beatFloat: number
  /** Position des letzten Beats im 4/4-Takt (0 = Downbeat). */
  barBeat: number
  /** In diesem Update fiel ein Downbeat (Beat 1 des Takts). */
  isDownbeat: boolean
  /** Abklingender Downbeat-Impuls 0..1 (tau ≈260 ms). */
  downbeatPulse: number
  /** Stärke des letzten Onsets 0..1 (wie hart die Kick/Bass-Attack war). */
  impact: number
  /** Abklingender Impact-Impuls 0..1. */
  impactPulse: number
  /** Drop in diesem Update erkannt (Energie-Sprung nach ruhiger Passage). */
  drop: boolean
  /** Abklingende Drop-Intensität 0..1 (tau ≈900 ms) – für Bursts/Zoom-Explosionen. */
  dropPulse: number
  /** Ruhige Passage 0..1 (1 = Breakdown, langanhaltend wenig Energie). */
  calm: number
  /** Zähler der getakteten Auslöser (berücksichtigt die Taktteilung). */
  triggerCount: number
  /** Abklingender Puls des getakteten Auslösers 0..1 (Sync-verschoben). */
  triggerPulse: number
  /** Taktstarr fortschreitender Zähler der Auslöser (für Shader-Steps). */
  triggerFloat: number
  /** Sicherheit des Phase-Trackers 0..1 (1 = Beat-Anker sitzt exakt). */
  phaseConfidence: number
  /** Aktuell wird ein Ton gehalten (irgendeines der Sustain-Bänder). */
  isHolding: boolean
  /** Haltende Energie pro Band 0..1. */
  bassHold: number
  leadHold: number
  padHold: number
  /** Gesamtstärke des gehaltenen Tons 0..1. */
  holdIntensity: number
  /** Dauer des aktuellen Holds in ms (0 wenn kein Hold). */
  holdDurationMs: number
  /** Spannungssättigung 1−exp(−t/1,5s) 0..1 (nur während Hold). */
  holdTension: number
  /** Log-normierte Tonhöhe des dominanten Holds 0..1 (30 Hz–2,5 kHz). */
  holdPitchNorm: number
  /** Vibrato-Stärke 0..1 (~4–7-Hz-Schwankung während Hold). */
  holdVibrato: number
  /** Abklingender Puls nach dem Loslassen eines langen Tons (>700 ms). */
  holdReleasePulse: number
  /** Alter des letzten Release in ms (groß, wenn keines war). */
  holdReleaseAgeMs: number
  /** In diesem Update endete ein langer Ton genau einmal. */
  holdReleased: boolean
  /** Weicher Nachhall-Faktor nach Hold-Ende 0..1. */
  holdTail: number
  /** Karaoke-Zusatzsignal: lange Zeile/Pause läuft 0..1. */
  lyricHold: number
  /** Geschätztes Tempo (BPM) oder null vor der ersten stabilen Schätzung. */
  bpm: number | null
  /** Woher die Signale kommen. */
  source: 'live' | 'ambient'
  /** Abklingender Impuls aus einem Lyrics-Zeilenwechsel 0..1. */
  lyricPulse: number
  timeSec: number
}

function smooth01(x: number): number {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

export const SILENCE_ENERGY = 0.02
const HISTORY_MS = 2500
const FLUX_WINDOW = 90
/** Pulse werden um einen Frame vorgezogen, damit ihr Peak auf dem Display
 *  zum (sync-verschobenen) Beat-Zeitpunkt landet statt danach. */
const RENDER_LEAD_MS = 16

/**
 * Aufnahmezeit eines Frames auf die Renderer-Performance-Zeitskala
 * umrechnen: Der Main-Prozess stempelt das Fensterzentrum mit der
 * Wall-Clock (Date.now, gleiche Maschine) – die Differenz zum Empfang
 * ist die Pipeline-Alterung des Frames. Pure Funktion (testbar).
 */
export function frameCapturePerfTime(
  frame: { captureTsMs?: number },
  receiptPerfMs: number,
  receiptDateMs: number
): number {
  if (frame.captureTsMs === undefined || !Number.isFinite(frame.captureTsMs)) return receiptPerfMs
  const ageMs = Math.max(0, receiptDateMs - frame.captureTsMs)
  return receiptPerfMs - ageMs
}

// Bandindizes der 24 logarithmischen Bänder (Zentrum ~21 Hz × 1.297^i):
// 0..4 Sub (≈20–70 Hz), 0..7 Bass (≈20–160 Hz), 8..17 Mitten, 18..23 Höhen.
const SUB_RANGE: [number, number] = [0, 5]
const BASS_RANGE: [number, number] = [0, 8]
const MID_RANGE: [number, number] = [8, 18]
const HIGH_RANGE: [number, number] = [18, 24]

function rangeMean(bands: number[], range: [number, number]): number {
  const [from, to] = range
  let sum = 0
  let count = 0
  for (let i = from; i < Math.min(to, bands.length); i += 1) {
    sum += clamp01(bands[i] ?? 0)
    count += 1
  }
  return count > 0 ? sum / count : 0
}

/** Rohe Band-Features aus Pegelbändern (+ optionalem RMS). Pure Funktion. */
export function bandsToFeatures(bands: number[] | undefined | null, rms?: number): BandFeatures {
  const list = bands && bands.length > 0 ? bands : []
  const mean = list.length > 0 ? rangeMean(list, [0, list.length]) : 0
  const rawRms = rms !== undefined && Number.isFinite(rms) ? clamp01(rms) : null
  return {
    sub: rangeMean(list, SUB_RANGE),
    bass: rangeMean(list, BASS_RANGE),
    mid: rangeMean(list, MID_RANGE),
    high: rangeMean(list, HIGH_RANGE),
    energy: rawRms !== null ? clamp01(rawRms * 2) : clamp01(mean),
    rms: rawRms ?? mean * 0.5
  }
}

export function emptyFeatures(): BandFeatures {
  return { sub: 0, bass: 0, mid: 0, high: 0, energy: 0, rms: 0 }
}

type HistoryEntry = { t: number; f: BandFeatures }

/* ------------------------------------------------------------------ */
/* SustainTracker – haltende Töne (lange Noten) vs. kurze Transienten  */
/* ------------------------------------------------------------------ */

export type SustainRegionInput = {
  energy: number
  flatness: number
  crest: number
  peakFreq?: number
}

export type SustainRegions = {
  bass: SustainRegionInput
  lead: SustainRegionInput
  pad: SustainRegionInput
}

export type HoldSnapshot = {
  t: number
  isHolding: boolean
  bass: number
  lead: number
  pad: number
  intensity: number
  tension: number
  durationMs: number
  pitchNorm: number
  vibrato: number
  tail: number
  releaseAt: number
  releaseIntensity: number
  releaseSeq: number
}

/** Schwellen/Hysterese-Werte des Sustain-Trackers (exportiert für Debug/Tests). */
export const HOLD_CRITERIA = {
  minHoldStartMs: 260,
  holdGraceMs: 130,
  releaseMinDurationMs: 700,
  bands: {
    bass: { energyAbs: 0.16, flatMax: 0.35, crestMin: 2.6 },
    lead: { energyAbs: 0.14, flatMax: 0.45, crestMin: 3.2 },
    pad: { energyAbs: 0.2, flatMax: 0.65, crestMin: 2.0 }
  }
} as const

const PITCH_MIN_HZ = 30
const PITCH_MAX_HZ = 2500

/**
 * Sustain-Regionen näherungsweise aus den 24 Pegelbändern ableiten
 * (Fallback, wenn der Frame keine echten Sustain-Features trägt).
 * Tonalitäts-Proxy über die Bandverteilung der Region.
 */
export function regionsFromBands(
  bands: number[] | undefined | null,
  features: BandFeatures
): SustainRegions {
  const list = bands ?? []
  const region = (from: number, to: number, energy: number, peak: boolean): SustainRegionInput => {
    let sum = 0
    let logSum = 0
    let peakV = 0
    let peakI = from
    for (let i = from; i <= to; i += 1) {
      const v = clamp01(list[i] ?? 0) + 0.01
      sum += v
      logSum += Math.log(v)
      if (v > peakV) {
        peakV = v
        peakI = i
      }
    }
    const count = Math.max(1, to - from + 1)
    const mean = sum / count
    const geo = Math.exp(logSum / count)
    const flatness = mean > 0 ? Math.min(1, geo / mean) : 1
    const crest = mean > 0 ? peakV / mean : 0
    if (!peak) return { energy, flatness, crest }
    const peakFreq = 21.5 * Math.pow(11025 / 21.5, (peakI + 0.5) / 24)
    return { energy, flatness, crest, peakFreq }
  }
  return {
    bass: region(0, 7, features.bass, true),
    lead: region(8, 17, features.mid, true),
    pad: region(18, 23, features.high, false)
  }
}

export function pitchToNorm(freqHz: number): number {
  if (!freqHz || freqHz <= 0) return 0
  const f = Math.max(PITCH_MIN_HZ, Math.min(PITCH_MAX_HZ, freqHz))
  return Math.log(f / PITCH_MIN_HZ) / Math.log(PITCH_MAX_HZ / PITCH_MIN_HZ)
}

type BandName = 'bass' | 'lead' | 'pad'

type BandHoldState = {
  avgEnergy: number
  prevEnergy: number
  candidateSince: number | null
  holding: boolean
  holdStartAt: number
  belowSince: number | null
  intensity: number
}

function createBandState(): BandHoldState {
  return {
    avgEnergy: 0,
    prevEnergy: 0,
    candidateSince: null,
    holding: false,
    holdStartAt: 0,
    belowSince: null,
    intensity: 0
  }
}

const EMPTY_SNAPSHOT: HoldSnapshot = {
  t: 0,
  isHolding: false,
  bass: 0,
  lead: 0,
  pad: 0,
  intensity: 0,
  tension: 0,
  durationMs: 0,
  pitchNorm: 0,
  vibrato: 0,
  tail: 0,
  releaseAt: -1e9,
  releaseIntensity: 0,
  releaseSeq: 0
}

/**
 * Erkennt haltende Töne pro Band über drei gleichzeitige Kriterien:
 * ausreichende Energie (absolut + relativ zum Running-Average), niedriger
 * Level-Flux (Stabilität) und Tonalität (niedrige Spectral Flatness +
 * hoher Crest Factor). Hysterese: Start erst nach durchgehend erfüllten
 * Kriterien für `minHoldStartMs`, Ende erst nach `holdGraceMs` Unterschreitung.
 * Zusätzlich: dominante Pitch (log-normiert), Vibrato (4–7-Hz-Wackeln als
 * Abweichung von der langsamen Pitch-/Amplituden-Hüllkurve), Release-Impuls
 * und weicher Release-Tail.
 */
export class SustainTracker {
  private readonly bands: Record<BandName, BandHoldState> = {
    bass: createBandState(),
    lead: createBandState(),
    pad: createBandState()
  }
  private snapshots: HoldSnapshot[] = []
  private lastPushAt: number | null = null
  private releaseSeq = 0
  private lastReleaseAt = -1e9
  private lastReleaseIntensity = 0
  private pitchNormSmooth = 0
  private pitchSlow = 0
  private pitchVar = 0
  private ampSlow = 0
  private vibrato = 0

  reset(): void {
    this.bands.bass = createBandState()
    this.bands.lead = createBandState()
    this.bands.pad = createBandState()
    this.snapshots = []
    this.lastPushAt = null
    this.releaseSeq = 0
    this.lastReleaseAt = -1e9
    this.lastReleaseIntensity = 0
    this.pitchNormSmooth = 0
    this.pitchSlow = 0
    this.pitchVar = 0
    this.ampSlow = 0
    this.vibrato = 0
  }

  push(regions: SustainRegions, nowMs: number): void {
    const dtSec =
      this.lastPushAt === null ? 0.025 : Math.max(0.001, Math.min(0.25, (nowMs - this.lastPushAt) / 1000))
    this.lastPushAt = nowMs

    const names: BandName[] = ['bass', 'lead', 'pad']
    for (const name of names) {
      const r = regions[name]
      const cfg = HOLD_CRITERIA.bands[name]
      const st = this.bands[name]
      st.avgEnergy += (r.energy - st.avgEnergy) * (1 - Math.exp(-dtSec / 3))
      const flux = Math.abs(r.energy - st.prevEnergy) / (r.energy + st.prevEnergy + 0.05)
      st.prevEnergy = r.energy

      const tonal = r.flatness <= cfg.flatMax && r.crest >= cfg.crestMin
      const energyOk = r.energy >= cfg.energyAbs && r.energy >= st.avgEnergy * 0.8
      const stable = flux <= 0.5
      const criteria = tonal && energyOk && stable

      if (criteria) {
        if (st.candidateSince === null) st.candidateSince = nowMs
        st.belowSince = null
        if (!st.holding && nowMs - st.candidateSince >= HOLD_CRITERIA.minHoldStartMs) {
          st.holding = true
          st.holdStartAt = st.candidateSince
        }
      } else if (st.holding) {
        if (st.belowSince === null) st.belowSince = nowMs
        if (nowMs - st.belowSince > HOLD_CRITERIA.holdGraceMs) {
          const durationMs = nowMs - st.holdStartAt
          const endIntensity = this.overallIntensity()
          st.holding = false
          st.candidateSince = null
          st.belowSince = null
          if (durationMs > HOLD_CRITERIA.releaseMinDurationMs) {
            this.releaseSeq += 1
            this.lastReleaseAt = nowMs
            this.lastReleaseIntensity = endIntensity
          }
        }
      } else {
        st.candidateSince = null
      }

      const target = st.holding ? clamp01(r.energy * 1.15) : 0
      const tau = target > st.intensity ? 0.09 : 0.22
      st.intensity += (target - st.intensity) * (1 - Math.exp(-dtSec / tau))
    }

    this.domFreqs = {
      bass: regions.bass.peakFreq ?? 0,
      lead: regions.lead.peakFreq ?? 0
    }
    this.snapshots.push(this.buildSnapshot(nowMs, dtSec))
    while (this.snapshots.length > 2 && this.snapshots[0].t < nowMs - 3000) {
      this.snapshots.shift()
    }
  }

  private overallIntensity(): number {
    return Math.max(this.bands.bass.intensity, this.bands.lead.intensity, this.bands.pad.intensity)
  }

  private buildSnapshot(nowMs: number, dtSec: number): HoldSnapshot {
    const holdingBands = (['bass', 'lead', 'pad'] as BandName[]).filter((n) => this.bands[n].holding)
    const isHolding = holdingBands.length > 0
    const intensity = isHolding ? this.overallIntensity() : 0
    let durationMs = 0
    if (isHolding) {
      const start = Math.min(...holdingBands.map((n) => this.bands[n].holdStartAt))
      durationMs = Math.max(0, nowMs - start)
    }
    const tension = isHolding ? 1 - Math.exp(-(durationMs / 1000) / 1.5) : 0

    // Dominante Pitch: Lead bevorzugt, sonst Bass. Roh-Norm für Vibrato
    // (ungeglättet), geglättete Norm für die Ausgabe.
    const lead = this.bands.lead
    const bass = this.bands.bass
    const domFreq =
      lead.holding || lead.intensity >= bass.intensity
        ? this.domFreqOf('lead')
        : this.domFreqOf('bass')
    const rawNorm = domFreq > 0 ? pitchToNorm(domFreq) : this.pitchNormSmooth
    if (domFreq > 0) {
      this.pitchNormSmooth += (rawNorm - this.pitchNormSmooth) * (1 - Math.exp(-dtSec / 0.15))
    }

    // Vibrato: Abweichung der Roh-Pitch von der langsamen Hüllkurve
    // (plus Amplituden-Wackeln des Gesamtpegels).
    if (isHolding) {
      if (this.pitchSlow === 0) this.pitchSlow = rawNorm
      this.pitchSlow += (rawNorm - this.pitchSlow) * (1 - Math.exp(-dtSec / 0.8))
      const dev = rawNorm - this.pitchSlow
      this.pitchVar += (dev * dev - this.pitchVar) * 0.05
      if (this.ampSlow === 0) this.ampSlow = intensity
      this.ampSlow += (intensity - this.ampSlow) * (1 - Math.exp(-dtSec / 0.8))
      const ampDev = Math.abs(intensity - this.ampSlow) / (this.ampSlow + 0.15)
      const target = clamp01(Math.max(Math.sqrt(this.pitchVar) * 36, ampDev * 1.1))
      this.vibrato += (target - this.vibrato) * 0.08
    } else {
      this.vibrato *= Math.exp(-dtSec / 0.3)
      this.pitchSlow = rawNorm
      this.pitchVar = 0
      this.ampSlow = intensity
    }

    const tail = isHolding
      ? 1
      : this.lastReleaseAt > -1e8
        ? this.lastReleaseIntensity * Math.exp(-(nowMs - this.lastReleaseAt) / 500)
        : 0

    return {
      t: nowMs,
      isHolding,
      bass: bass.intensity,
      lead: lead.intensity,
      pad: this.bands.pad.intensity,
      intensity,
      tension,
      durationMs,
      pitchNorm: this.pitchNormSmooth,
      vibrato: clamp01(this.vibrato),
      tail: clamp01(tail),
      releaseAt: this.lastReleaseAt,
      releaseIntensity: this.lastReleaseIntensity,
      releaseSeq: this.releaseSeq
    }
  }

  private domFreqOf(name: 'bass' | 'lead'): number {
    return this.domFreqs[name]
  }
  private domFreqs = { bass: 0, lead: 0 }

  /** Hold-Signal zum Anzeigezeitpunkt (lookahead: Sample-Zeit = now − Offset). */
  sample(nowMs: number, offsetMs: number): HoldSnapshot {
    const snaps = this.snapshots
    if (snaps.length === 0) return { ...EMPTY_SNAPSHOT, t: nowMs }
    const target = nowMs - Math.max(0, offsetMs)
    let idx = snaps.length - 1
    while (idx > 0 && snaps[idx].t > target) idx -= 1
    const a = snaps[idx]
    if (idx >= snaps.length - 1 || a.t >= target) return a
    const b = snaps[idx + 1]
    const span = Math.max(1, b.t - a.t)
    const k = Math.max(0, Math.min(1, (target - a.t) / span))
    return {
      t: target,
      isHolding: a.isHolding,
      bass: a.bass + (b.bass - a.bass) * k,
      lead: a.lead + (b.lead - a.lead) * k,
      pad: a.pad + (b.pad - a.pad) * k,
      intensity: a.intensity + (b.intensity - a.intensity) * k,
      tension: a.tension + (b.tension - a.tension) * k,
      durationMs: a.durationMs + (b.durationMs - a.durationMs) * k,
      pitchNorm: a.pitchNorm + (b.pitchNorm - a.pitchNorm) * k,
      vibrato: a.vibrato + (b.vibrato - a.vibrato) * k,
      tail: a.tail + (b.tail - a.tail) * k,
      releaseAt: a.releaseAt,
      releaseIntensity: a.releaseIntensity,
      releaseSeq: a.releaseSeq
    }
  }

}

export type AudioEngineOptions = {
  offsetMs?: number
  attackSec?: number
  releaseSec?: number
  beatCooldownMs?: number
}

export class AudioReactiveEngine {
  private offsetMs = 0
  private readonly attackSec: number
  private readonly releaseSec: number
  private readonly beatCooldownMs: number

  private history: HistoryEntry[] = []
  private env: BandFeatures = emptyFeatures()

  private lastPushAt = -Infinity
  private silentSince: number | null = null
  private liveWeight = 0

  private prevRaw: BandFeatures | null = null
  private fluxWindow: number[] = []
  private subFluxWindow: number[] = []
  private lastBeatAt = -Infinity
  private beatCount = 0
  private beatIntervals: number[] = []
  private bpmSmooth: number | null = null
  private pendingBeats: Array<{ t: number; barBeat: number; impact: number; gated: boolean }> = []

  // Nutzer-Variablen: Reaktionen pro Beat, Empfindlichkeit, Fest-Tempo.
  private reactionsPerBeat = 1
  private gatedAcc = 0
  private lastSubIdx = -1
  private lastSubBeatCount = -1
  private sensitivity = 1
  private fixedBpm = 0
  private triggerCount = 0
  private lastTriggerAt = -Infinity
  private triggerDueAt = -Infinity

  // PLL-Phasenanker (Audio-Zeitskala) + dedizierte Kick-Hüllkurve.
  private lastBeatDueAt = -Infinity
  private phaseAnchorAt = -Infinity
  private gatedAnchorAt = -Infinity
  private phaseConfidence = 0
  private kickWindow: number[] = []
  private prevKick: number | null = null

  // Sustain-Tracking (haltende Töne) + Lyrics-Zusatzsignal.
  private readonly tracker = new SustainTracker()
  private consumedReleaseSeq = 0
  private lyricHoldTarget = false
  private lyricHoldSmooth = 0

  // Takt-/Techno-Erweiterungen: 4/4-Bar, Impact, Drop/Breakdown.
  private barBeatCount = 0
  private lastBarBeat = 0
  private lastImpact = 0
  private lastDownbeatAt = -Infinity
  private shortEnergy = 0
  private longEnergy = 0
  private calmSmooth = 0
  private lastDropAt = -Infinity
  private dropStartedAt = -Infinity
  private dropStrength = 0
  private startedAtMs: number | null = null

  private lyricPulseAt = -Infinity
  private lastUpdateAt: number | null = null
  private lastAmbientBeatIdx = -1

  constructor(options: AudioEngineOptions = {}) {
    this.offsetMs = clampVisualOffsetMs(options.offsetMs)
    this.attackSec = options.attackSec ?? 0.045
    this.releaseSec = options.releaseSec ?? 0.28
    this.beatCooldownMs = options.beatCooldownMs ?? 160
  }

  setOffsetMs(ms: number): void {
    this.offsetMs = clampVisualOffsetMs(ms)
  }

  /**
   * Reaktionen pro Beat (0.25–4): 0.25 = nur Downbeat, 1 = jeder Beat,
   * 2 = Halbe/1/8, 4 = 1/16. Sub-Beat-Trigger (>1) werden aus der
   * vorhergesagten Phase geplant, nicht auf Onsets gewartet.
   */
  setReactionsPerBeat(value: number): void {
    this.reactionsPerBeat = clampReactionsPerBeat(value)
    this.gatedAcc = 1 - this.reactionsPerBeat
    this.lastSubIdx = -1
    this.lastSubBeatCount = -1
  }

  /** Onset-Empfindlichkeit (0.5 = zurückhaltender, 2 = sehr reaktiv). */
  setSensitivity(value: number): void {
    this.sensitivity = clampVisualSensitivity(value)
  }

  /** Festes Tempo in BPM (0 = automatisch erkennen). */
  setFixedBpm(bpm: number): void {
    this.fixedBpm = clampFixedBpm(bpm)
  }

  private thresholdFactor(): number {
    const s = this.sensitivity
    const f = s >= 1 ? 1 - (s - 1) * 0.45 : 1 + (1 - s) * 0.9
    return Math.max(0.45, Math.min(1.6, f))
  }

  private effectiveBpm(): number {
    return this.fixedBpm > 0 ? this.fixedBpm : (this.bpmSmooth ?? 116)
  }

  get offset(): number {
    return this.offsetMs
  }

  get beatTotal(): number {
    return this.beatCount
  }

  reset(): void {
    this.history = []
    this.env = emptyFeatures()
    this.lastPushAt = -Infinity
    this.silentSince = null
    // liveWeight bleibt erhalten: kein Ambient-Blip bei jedem Songwechsel,
    // die Blendung bewegt sich danach aus den neuen Frames weiter.
    this.prevRaw = null
    this.fluxWindow = []
    this.subFluxWindow = []
    this.lastBeatAt = -Infinity
    this.beatCount = 0
    this.beatIntervals = []
    this.bpmSmooth = null
    this.pendingBeats = []
    this.triggerCount = 0
    this.lastTriggerAt = -Infinity
    this.triggerDueAt = -Infinity
    this.gatedAcc = 1 - this.reactionsPerBeat
    this.lastSubIdx = -1
    this.lastSubBeatCount = -1
    this.lastBeatDueAt = -Infinity
    this.phaseAnchorAt = -Infinity
    this.gatedAnchorAt = -Infinity
    this.phaseConfidence = 0
    this.kickWindow = []
    this.prevKick = null
    this.tracker.reset()
    this.consumedReleaseSeq = 0
    this.lyricHoldTarget = false
    this.lyricHoldSmooth = 0
    this.barBeatCount = 0
    this.lastBarBeat = 0
    this.lastImpact = 0
    this.lastDownbeatAt = -Infinity
    this.shortEnergy = 0
    this.longEnergy = 0
    this.calmSmooth = 0
    this.lastDropAt = -Infinity
    this.dropStartedAt = -Infinity
    this.dropStrength = 0
    this.startedAtMs = null
    this.lyricPulseAt = -Infinity
    this.lastUpdateAt = null
    this.lastAmbientBeatIdx = -1
  }

  /** Lyrics-Zeilenwechsel als dezenten Impuls an die Szenen melden. */
  pulseLyrics(nowMs: number): void {
    this.lyricPulseAt = nowMs
  }

  /** Karaoke-Zusatzsignal: lange Zeile/Pause aktiv (sanftes Zusatzsignal). */
  setLyricHold(active: boolean): void {
    this.lyricHoldTarget = active
  }

  /**
   * Neuen Audio-Frame einspeisen. Beat-Erkennung läuft hier auf der
   * (undelayed) Rohsequenz; der erkannte Beat wird um den Sync-Offset
   * verschoben in die Warteschlange gelegt.
   */
  pushFrame(
    bands: number[] | undefined | null,
    rms: number | undefined,
    nowMs: number,
    kickLevel?: number,
    sustain?: SustainFrameData
  ): void {
    const features = bandsToFeatures(bands, rms)
    this.lastPushAt = nowMs
    this.history.push({ t: nowMs, f: features })
    this.pruneHistory(nowMs)
    this.tracker.push(
      sustain
        ? { bass: sustain.bass, lead: sustain.lead, pad: sustain.pad }
        : regionsFromBands(bands, features),
      nowMs
    )

    if (features.energy > SILENCE_ENERGY) {
      this.silentSince = null
    } else if (this.silentSince === null) {
      this.silentSince = nowMs
    }

    if (this.prevRaw) {
      const flux =
        Math.max(0, features.bass - this.prevRaw.bass) +
        0.7 * Math.max(0, features.energy - this.prevRaw.energy)
      this.fluxWindow.push(flux)
      if (this.fluxWindow.length > FLUX_WINDOW) this.fluxWindow.shift()

      // Separater Kick-Kanal: nur Sub-Bass-Anstieg. Im Techno ist die
      // Kickdrum (20–70 Hz) das verlässlichste Takt-Signal – sie feuert
      // auch dann, wenn der gemischte Flux noch unter seiner Schwelle liegt.
      const subFlux =
        Math.max(0, features.sub - this.prevRaw.sub) +
        0.5 * Math.max(0, features.bass - this.prevRaw.bass)
      this.subFluxWindow.push(subFlux)
      if (this.subFluxWindow.length > FLUX_WINDOW) this.subFluxWindow.shift()

      const tFactor = this.thresholdFactor()
      const threshold = this.adaptiveThreshold(this.fluxWindow) * tFactor
      const kickThreshold = this.adaptiveThreshold(this.subFluxWindow, 0.9) * tFactor
      const generalHit = flux > threshold && flux > 0.035 && features.bass > 0.06
      const kickHit = subFlux > kickThreshold && subFlux > 0.04 && features.sub > 0.07

      // Dedizierte Kick-Hüllkurve (vom Main-Prozess pro Frame): eigener
      // Flux-Kanal, deutlich zeitnäher als die Band-Ableitung.
      let kickEnvHit = false
      let kickEnvFlux = 0
      if (kickLevel !== undefined && Number.isFinite(kickLevel)) {
        const kick = clamp01(kickLevel)
        if (this.prevKick !== null) {
          kickEnvFlux = Math.max(0, kick - this.prevKick)
          this.kickWindow.push(kickEnvFlux)
          if (this.kickWindow.length > FLUX_WINDOW) this.kickWindow.shift()
          const kickEnvThreshold = this.adaptiveThreshold(this.kickWindow, 0.9) * tFactor
          kickEnvHit = kickEnvFlux > kickEnvThreshold && kick > 0.15
        }
        this.prevKick = kick
      }

      const sinceBeat = nowMs - this.lastBeatAt
      if ((generalHit || kickHit || kickEnvHit) && sinceBeat >= this.beatCooldownMs) {
        const impact = clamp01(Math.max(flux, subFlux * 1.25, kickEnvFlux * 1.6) * 1.3)
        this.registerBeat(nowMs, true, impact, false)
      }
    }
    this.prevRaw = features
  }

  private registerBeat(nowMs: number, enqueueDelayed: boolean, impact: number, fromAmbient: boolean): void {
    if (!fromAmbient && this.lastBeatAt !== -Infinity) {
      const intervalSec = (nowMs - this.lastBeatAt) / 1000
      if (intervalSec >= 0.3 && intervalSec <= 1.6) {
        this.beatIntervals.push(intervalSec)
        if (this.beatIntervals.length > 8) this.beatIntervals.shift()
        const sorted = [...this.beatIntervals].sort((a, b) => a - b)
        const median = sorted[Math.floor(sorted.length / 2)]
        const target = Math.max(50, Math.min(190, 60 / median))
        this.bpmSmooth = this.bpmSmooth === null ? target : this.bpmSmooth + (target - this.bpmSmooth) * 0.35
      }
    }
    const barBeat = this.barBeatCount % 4
    // Fraktionale Taktteilung: Akkumulator feuert im Mittel `reactionsPerBeat`
    // mal pro Beat (bei ≥1 feuert jeder Beat; der Rest kommt aus Sub-Triggern).
    let gated: boolean
    if (this.reactionsPerBeat >= 1) {
      gated = true
    } else {
      this.gatedAcc += this.reactionsPerBeat
      gated = this.gatedAcc >= 1 - 1e-9
      if (gated) this.gatedAcc -= 1
    }
    this.barBeatCount += 1
    this.lastBarBeat = barBeat
    this.lastImpact = clamp01(impact)
    this.lastBeatAt = nowMs
    this.beatCount += 1
    if (enqueueDelayed) {
      this.pendingBeats.push({
        t: nowMs + Math.max(0, this.offsetMs),
        barBeat,
        impact: this.lastImpact,
        gated
      })
    } else {
      if (gated) {
        this.triggerCount += 1
        this.lastTriggerAt = nowMs
        this.triggerDueAt = nowMs
      }
      if (barBeat === 0) this.lastDownbeatAt = nowMs
    }
  }

  private adaptiveThreshold(w: number[], multiplier = 1.15): number {
    if (w.length < 6) return 0.08
    const mean = w.reduce((a, b) => a + b, 0) / w.length
    const variance = w.reduce((a, b) => a + (b - mean) * (b - mean), 0) / w.length
    const std = Math.sqrt(variance)
    return Math.max(0.03, mean + multiplier * std)
  }

  private pruneHistory(nowMs: number): void {
    while (this.history.length > 2 && this.history[0].t < nowMs - HISTORY_MS) {
      this.history.shift()
    }
  }

  /** Verzögerte Roh-Features zum Zeitpunkt t (linear interpoliert). */
  private sampleAt(t: number): BandFeatures | null {
    const h = this.history
    if (h.length === 0) return null
    if (t <= h[0].t) return h[0].f
    const last = h[h.length - 1]
    if (t >= last.t) return last.f
    for (let i = h.length - 1; i > 0; i -= 1) {
      const b = h[i]
      const a = h[i - 1]
      if (t >= a.t && t <= b.t) {
        const span = Math.max(1, b.t - a.t)
        const k = (t - a.t) / span
        return {
          sub: a.f.sub + (b.f.sub - a.f.sub) * k,
          bass: a.f.bass + (b.f.bass - a.f.bass) * k,
          mid: a.f.mid + (b.f.mid - a.f.mid) * k,
          high: a.f.high + (b.f.high - a.f.high) * k,
          energy: a.f.energy + (b.f.energy - a.f.energy) * k,
          rms: a.f.rms + (b.f.rms - a.f.rms) * k
        }
      }
    }
    return last.f
  }

  /** Ruhige synthetische Bewegung, wenn kein Live-Signal anliegt. */
  private ambientFeatures(nowMs: number): BandFeatures {
    const t = nowMs / 1000
    const bpm = this.effectiveBpm()
    const beatPhase = (t * bpm) / 60 % 1
    const pulse = Math.pow(1 - beatPhase, 2.4)
    const bass = 0.22 + 0.5 * pulse + 0.06 * Math.sin(t * 0.7)
    return {
      sub: bass * 0.8,
      bass: clamp01(bass),
      mid: clamp01(0.32 + 0.16 * Math.sin(t * 0.9 + 1.3) + 0.09 * Math.sin(t * 2.3)),
      high: clamp01(0.2 + 0.11 * Math.sin(t * 1.7 + 4) + 0.22 * Math.pow(pulse, 3)),
      energy: clamp01(0.3 + 0.35 * pulse),
      rms: clamp01(0.3 + 0.35 * pulse) * 0.4
    }
  }

  private ambientBeatDue(nowMs: number): boolean {
    const bpm = this.effectiveBpm()
    const idx = Math.floor((nowMs / 1000) * (bpm / 60))
    if (idx !== this.lastAmbientBeatIdx) {
      const first = this.lastAmbientBeatIdx === -1
      this.lastAmbientBeatIdx = idx
      return !first
    }
    return false
  }

  /**
   * PLL-artige Fortschreibung der Phasenanker: Der Anker folgt dem
   * vorhergesagten Beat plus 70 % des gemessenen Fehlers – Detektions-
   * jitter wird geglättet statt die Phase springen zu lassen. Die
   * Confidence spiegelt, wie exakt die Beats auf dem vorhergesagten
   * Raster lagen.
   */
  private advanceAnchors(dueAt: number, gated: boolean, periodMs: number, isBeat: boolean): void {
    if (isBeat) {
      if (this.phaseAnchorAt === -Infinity) {
        this.phaseAnchorAt = dueAt
        this.phaseConfidence = 0.35
      } else {
        const predicted = this.phaseAnchorAt + periodMs
        const err = Math.max(-periodMs / 2, Math.min(periodMs / 2, dueAt - predicted))
        this.phaseAnchorAt = predicted + err * 0.7
        const confTarget = clamp01(1 - Math.abs(err) / (periodMs * 0.5))
        this.phaseConfidence += (confTarget - this.phaseConfidence) * 0.35
      }
    }
    if (gated) {
      const gatedPeriod = periodMs / Math.max(0.05, this.reactionsPerBeat)
      if (this.gatedAnchorAt === -Infinity) {
        this.gatedAnchorAt = dueAt
      } else {
        const predictedG = this.gatedAnchorAt + gatedPeriod
        const errG = Math.max(-gatedPeriod / 2, Math.min(gatedPeriod / 2, dueAt - predictedG))
        this.gatedAnchorAt = predictedG + errG * 0.7
      }
    }
  }

  update(nowMs: number): AudioState {
    if (this.startedAtMs === null) this.startedAtMs = nowMs
    const dtMs = this.lastUpdateAt === null ? 16 : nowMs - this.lastUpdateAt
    this.lastUpdateAt = nowMs
    const dt = Math.max(0.001, Math.min(0.1, dtMs / 1000))
    this.pruneHistory(nowMs)

    const delay = Math.max(0, this.offsetMs)
    const delayed = this.sampleAt(nowMs - delay)

    const recentFrame = nowMs - this.lastPushAt < 1500
    const silentLong = this.silentSince !== null && nowMs - this.silentSince > 1500
    const liveTarget = recentFrame && delayed !== null && !silentLong ? 1 : 0
    const blendStep = Math.min(1, dt / 0.8)
    this.liveWeight += (liveTarget - this.liveWeight) * blendStep
    if (this.liveWeight < 0.001) this.liveWeight = 0
    if (this.liveWeight > 0.999) this.liveWeight = 1

    const ambient = this.ambientFeatures(nowMs)
    const live = delayed ?? emptyFeatures()
    const w = this.liveWeight
    const target: BandFeatures = {
      sub: ambient.sub + (live.sub - ambient.sub) * w,
      bass: ambient.bass + (live.bass - ambient.bass) * w,
      mid: ambient.mid + (live.mid - ambient.mid) * w,
      high: ambient.high + (live.high - ambient.high) * w,
      energy: ambient.energy + (live.energy - ambient.energy) * w,
      rms: ambient.rms + (live.rms - ambient.rms) * w
    }

    const keys: (keyof BandFeatures)[] = ['sub', 'bass', 'mid', 'high', 'energy', 'rms']
    for (const key of keys) {
      const tau = target[key] > this.env[key] ? this.attackSec : this.releaseSec
      const k = 1 - Math.exp(-dt / tau)
      this.env[key] = clamp01(this.env[key] + (target[key] - this.env[key]) * k)
    }

    const bpmNow = this.effectiveBpm()
    const periodMs = 60000 / bpmNow

    // Beats: Live-Beats aus der Warteschlange (sync-verschoben) …
    let beat = false
    let isDownbeat = false
    while (this.pendingBeats.length > 0 && this.pendingBeats[0].t <= nowMs) {
      const due = this.pendingBeats.shift() as { t: number; barBeat: number; impact: number; gated: boolean }
      beat = true
      this.lastBeatDueAt = due.t
      this.advanceAnchors(due.t, due.gated, periodMs, true)
      if (due.barBeat === 0) {
        isDownbeat = true
        this.lastDownbeatAt = due.t
      }
      if (due.gated) {
        this.triggerCount += 1
        this.lastTriggerAt = due.t
        this.triggerDueAt = due.t
      }
    }
    // … im Ambient-Betrieb erzeugt der synthetische Takt die Impulse.
    if (!beat && w < 0.5 && this.ambientBeatDue(nowMs)) {
      beat = true
      const before = this.barBeatCount
      this.registerBeat(nowMs, false, 0.55, true)
      this.lastBeatDueAt = nowMs
      // Ambient-Gating muss zum Akkumulator in registerBeat passen: der
      // Register-Pfad hat gated bereits über `triggerCount` verbucht; hier
      // nur den Anker nachführen (erster Beat zählt immer als gated).
      const gatedCounted = this.triggerCount > 0 && this.triggerDueAt === nowMs
      this.advanceAnchors(nowMs, gatedCounted, periodMs, true)
      isDownbeat = before % 4 === 0
    }

    // Sub-Beat-Trigger (>1 Reaktion pro Beat): aus der vorhergesagten Phase
    // geplant – die Auslöser feuern an den Unterteilungs-Grenzen, ohne auf
    // einen Onset zu warten (1/8, 1/16 …).
    if (this.reactionsPerBeat > 1 && this.phaseAnchorAt !== -Infinity) {
      const elapsedBeats = (nowMs - this.phaseAnchorAt) / periodMs
      const idx = Math.floor(elapsedBeats * this.reactionsPerBeat)
      if (this.lastSubBeatCount !== this.beatCount) {
        this.lastSubBeatCount = this.beatCount
        this.lastSubIdx = idx
      } else if (idx > this.lastSubIdx) {
        for (let k = this.lastSubIdx + 1; k <= idx; k += 1) {
          const dueAt = this.phaseAnchorAt + (k * periodMs) / this.reactionsPerBeat
          this.triggerCount += 1
          this.lastTriggerAt = dueAt
          this.triggerDueAt = dueAt
          this.advanceAnchors(dueAt, true, periodMs, false)
        }
        this.lastSubIdx = idx
      }
    }

    // Energie-Verläufe für Drop-/Breakdown-Erkennung: kurz (τ≈0,45 s)
    // gegen lang (τ≈2,5 s). Ein Drop ist ein klarer Sprung des kurzen
    // über den langen Verlauf nach einer ruhigen Passage.
    const shortK = 1 - Math.exp(-dt / 0.45)
    const longK = 1 - Math.exp(-dt / 2.5)
    this.shortEnergy += (this.env.energy - this.shortEnergy) * shortK
    this.longEnergy += (this.env.energy - this.longEnergy) * longK
    let drop = false
    const engineAgeMs = nowMs - (this.startedAtMs ?? nowMs)
    if (
      engineAgeMs > 2500 &&
      nowMs - this.lastDropAt > 4000 &&
      this.shortEnergy > this.longEnergy * 1.45 + 0.08 &&
      this.shortEnergy > 0.45
    ) {
      drop = true
      this.lastDropAt = nowMs
      this.dropStartedAt = nowMs
      this.dropStrength = clamp01((this.shortEnergy - this.longEnergy) * 1.8)
    }
    const dropPulse =
      this.dropStartedAt === -Infinity ? 0 : this.dropStrength * Math.exp(-(nowMs - this.dropStartedAt) / 900)
    const calmTarget = clamp01(1 - this.longEnergy / 0.35)
    this.calmSmooth += (calmTarget - this.calmSmooth) * (1 - Math.exp(-dt / 1.2))

    // Beat-Phase aus BPM-Schätzung + letztem Beat vorhersagen: 0 = gerade
    // ein Beat, →1 = nächster Beat steht bevor. Damit können Szenen
    // exakt auf den Takt „atmen“ statt nur auf Impulse zu reagieren.
    // Phase aus dem PLL-Anker (geglättete Beat-Zeitpunkte) statt aus dem
    // letzten Roh-Onset – das reduziert Jitter sichtbar in der Vorhersage.
    let beatPhase: number
    if (this.phaseAnchorAt !== -Infinity) {
      const elapsed = (nowMs - this.phaseAnchorAt) / periodMs
      beatPhase = elapsed - Math.floor(elapsed)
    } else if (this.lastBeatAt !== -Infinity) {
      const elapsed = ((nowMs - this.lastBeatAt) / 1000) * (bpmNow / 60)
      beatPhase = elapsed - Math.floor(elapsed)
    } else {
      beatPhase = ((nowMs / 1000) * (bpmNow / 60)) % 1
    }
    const beatFloat =
      this.beatCount > 0 ? this.beatCount - 1 + smooth01(beatPhase / 0.35) : beatPhase

    // Phase über die Reaktions-Unterteilung hinweg (für TriggerFloat/Pulse).
    let gatedPhase = beatPhase
    if (this.gatedAnchorAt !== -Infinity) {
      const elapsedBeats = (nowMs - this.gatedAnchorAt) / periodMs
      gatedPhase = (elapsedBeats * this.reactionsPerBeat) % 1
    } else if (this.lastTriggerAt !== -Infinity) {
      const elapsedBeats = ((nowMs - this.lastTriggerAt) / 1000) * (bpmNow / 60)
      gatedPhase = (elapsedBeats * this.reactionsPerBeat) % 1
    }
    const triggerFloat =
      this.triggerCount > 0 ? this.triggerCount - 1 + smooth01(gatedPhase / 0.35) : gatedPhase

    // Alle Pulse laufen jetzt über die Fälligkeitszeiten (sync-verschoben)
    // und werden um den Render-Lead vorgezogen, damit ihr Peak zeitgleich
    // mit dem Display-Refresh zum Beat landet.
    const leadNow = nowMs + RENDER_LEAD_MS
    const triggerPulse =
      this.triggerDueAt === -Infinity ? 0 : Math.exp(-(leadNow - this.triggerDueAt) / 140)
    const beatPulse = this.lastBeatDueAt === -Infinity ? 0 : Math.exp(-(leadNow - this.lastBeatDueAt) / 140)
    const impactPulse =
      this.lastBeatDueAt === -Infinity ? 0 : this.lastImpact * Math.exp(-(leadNow - this.lastBeatDueAt) / 140)
    const downbeatPulse =
      this.lastDownbeatAt === -Infinity ? 0 : Math.exp(-(leadNow - this.lastDownbeatAt) / 260)
    const lyricPulse = this.lyricPulseAt === -Infinity ? 0 : Math.exp(-(nowMs - this.lyricPulseAt) / 650)

    // Sustain-Signal (die Taktteilung/Offset-Verzögerung gilt mit).
    const hold = this.tracker.sample(nowMs, delay)
    let holdReleased = false
    if (hold.releaseSeq > this.consumedReleaseSeq) {
      this.consumedReleaseSeq = hold.releaseSeq
      holdReleased = true
    }
    const holdReleaseAgeMs =
      hold.releaseAt > -1e8 ? Math.max(0, nowMs - delay - hold.releaseAt) : 1e9
    const holdReleasePulse = clamp01(hold.releaseIntensity * Math.exp(-Math.min(holdReleaseAgeMs, 10000) / 600))
    this.lyricHoldSmooth +=
      ((this.lyricHoldTarget ? 1 : 0) - this.lyricHoldSmooth) * (1 - Math.exp(-dt / 0.4))

    return {
      ...this.env,
      beat,
      beatCount: this.beatCount,
      beatPulse: clamp01(beatPulse),
      beatPhase: clamp01(beatPhase),
      beatFloat,
      barBeat: this.lastBarBeat,
      isDownbeat,
      downbeatPulse: clamp01(downbeatPulse),
      impact: this.lastImpact,
      impactPulse: clamp01(impactPulse),
      drop,
      dropPulse: clamp01(dropPulse),
      calm: clamp01(this.calmSmooth),
      triggerCount: this.triggerCount,
      triggerPulse: clamp01(triggerPulse),
      triggerFloat,
      phaseConfidence: this.fixedBpm > 0 ? 1 : clamp01(this.phaseConfidence),
      isHolding: hold.isHolding,
      bassHold: clamp01(hold.bass),
      leadHold: clamp01(hold.lead),
      padHold: clamp01(hold.pad),
      holdIntensity: clamp01(hold.intensity),
      holdDurationMs: hold.durationMs,
      holdTension: clamp01(hold.tension),
      holdPitchNorm: clamp01(hold.pitchNorm),
      holdVibrato: clamp01(hold.vibrato),
      holdReleasePulse,
      holdReleaseAgeMs,
      holdReleased,
      holdTail: clamp01(hold.tail),
      lyricHold: clamp01(this.lyricHoldSmooth),
      bpm: this.fixedBpm > 0 ? this.fixedBpm : this.bpmSmooth,
      source: w > 0.5 ? 'live' : 'ambient',
      lyricPulse: clamp01(lyricPulse),
      timeSec: nowMs / 1000
    }
  }
}
