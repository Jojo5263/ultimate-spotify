import type { BpmGridStrength, SustainFrameData, VisualStyleProfile } from '@shared/types'
import {
  bpmGridStrengthRank,
  clamp01,
  clampVisualOffsetMs,
  clampFixedBpm,
  clampBpmGridStrength,
  clampReactionsPerBeat,
  clampVisualSensitivity
} from './config.ts'
import { expApproach } from './physics.ts'

/**
 * AudioReactiveEngine – UI-entkoppelte Analyse-Schicht über den 24
 * Pegelbändern des Main-Prozesses (PipeWire-Monitor-FFT, ~20 FPS).
 *
 * Eingabe:  pushFrame(bands, rms, nowMs) – Rohdaten aus `visualizer:frame`.
 * Ausgabe:  update(nowMs) → normalisierte Signale 0..1 für alle Szenen:
 *           Sub-Bass/Bass/Mitten/Höhen/Energie (Attack/Release-gehüllt),
 *           Beat (adaptiver Onset + Cooldown), BPM-Schätzung, Lyrics-Impuls.
 *
 * Sync-Offset: positives `offsetMs` verzögert Features, Onset-Fälligkeit
 * und Beat-Grid-Clock über denselben Ringpuffer (Ausgleich für Audio-
 * Latenz, z. B. Bluetooth). Negative Werte schieben die visuelle Uhr/
 * Fälligkeit entsprechend vor (Feature-Sampling nutzt dann den neuesten
 * Frame, mehr Zukunft ist nicht darstellbar).
 *
 * Fallback: Nur wenn überhaupt keine Live-Frames ankommen, läuft eine
 * sanfte Ambient-Bewegung im geschätzten Tempo. Stille bei aktiver
 * Live-Quelle bleibt live/leise (kein erfundener Beat in Intros/Pausen).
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
  /** Beat in diesem Update ausgelöst (Live-Kick oder Ambient-Takt). */
  beat: boolean
  /** Ausgelieferte Beat-Zählung (erst bei Fälligkeit inkl. Sync-Offset). */
  beatCount: number
  /** Abklingender Beat-Impuls 0..1 (1 = gerade Beat). */
  beatPulse: number
  /** Kontinuierliche Phase im aktuellen Beat: 0 = gerade Beat, →1 = nächster Beat. */
  beatPhase: number
  /** Beat-Zähler mit weichem Übergang (springt im ersten Drittel des Beats aufs nächste Viertel) – für taktstarr synchronisierte Animationen (Shader-Rotation pro Beat). */
  beatFloat: number
  /** Position des letzten Beats im 4/4-Takt (0 = Downbeat). */
  barBeat: number
  /** Kontinuierlicher Taktfortschritt im 4/4-Takt 0..1 (0 = Downbeat). */
  barPhase: number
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
  /** Abklingende Drop-Intensität 0..1 (tau ≈900 ms) – für Regie/Farbakzent. */
  dropPulse: number
  /** Kurzer Drop-Schockimpuls 0..1 (max. ~300 ms, ein aggressiver Hero-Effekt). */
  dropShockPulse: number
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
  /** Sicherheit der BPM-Schätzung aus Kick-Intervallen 0..1 (geglättete Anzeige). */
  bpmConfidence: number
  /** Roher Schätzwert vor der Glättung – steuert das Sub-Beat-Gate (≥0,7). */
  bpmConfidenceRaw: number
  /** Bekanntes Tempo (dbBpm ohne Drift-Fallback oder festes BPM) ist phasengelockt. */
  bpmLocked: boolean
  /** Dieser Beat ist ein synthetischer Grid-/Ghost-Beat (kein echter Kick). */
  isGridBeat: boolean
  /** Getrennte Onset-Detektoren (Kick/Snare/Hat) mit eigenen Cooldowns. */
  kick: boolean
  kickCount: number
  kickPulse: number
  snare: boolean
  snareCount: number
  snarePulse: number
  /** Seltener Top-Snare-Akzent (Cooldown ≥1,2 s, nie parallel zum Drop-Hero). */
  snareAccentPulse: number
  hat: boolean
  hatCount: number
  hatPulse: number
  /** Makro-Energie (langsamer Verlauf) und Phrasen-Fortschritt 0..1. */
  macroEnergy: number
  buildProgress: number
  songState: 'quiet' | 'verse' | 'build' | 'drop'
  barIndex: number
  phraseIndex: number
  phraseProgress: number
  /** Deterministischer globaler Bewegungsvektor (pro Taktphrase). */
  flowAngle: number
  flowX: number
  flowY: number
  /** True solange ein aggressiver Hero-Effekt (Drop-Schock/Snare-Akzent) läuft. */
  heroActive: boolean
  /** Diagnose: zuletzt empfangener Live-Frame (Quelle/Rate/RMS/Peak). */
  inputRms: number
  inputPeak: number
  inputClipped: boolean
  sampleRate: number
  /** Geglättete 24-Band-Spektrum-Hüllkurven (Terrain/Rutt-Etra). */
  spectrum: number[]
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

/**
 * Fallback-Rauschheueristik, wenn ein Frame keine Sustain-Regionen mit
 * Spectral Flatness/Crest enthält: breitbandig gefüllte Bänder (Sub/Bass/
 * Mitten/Höhen ähnlich hoch) gelten als Rauschen, nicht als Onset.
 */
function featuresLookBroadbandNoise(f: BandFeatures): boolean {
  if (f.energy < 0.2) return false
  const values = [f.sub, f.bass, f.mid, f.high]
  const min = Math.min(...values)
  const max = Math.max(...values)
  if (max < 0.12 || min / max < 0.5) return false
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const geo = Math.pow(values.reduce((a, b) => a * Math.max(b, 1e-6), 1), 1 / values.length)
  return geo / mean > 0.78
}

export const SILENCE_ENERGY = 0.02
const HISTORY_MS = 2500
const FLUX_WINDOW = 90
/** Pulse werden um einen Frame vorgezogen, damit ihr Peak auf dem Display
 *  zum (sync-verschobenen) Beat-Zeitpunkt landet statt danach. */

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

/**
 * Synthetisches 24-Band-Spektrum aus den aggregierten Hüllkurven –
 * nur für den Ambient-/Demo-Fallback, wenn keine echten Bänder
 * ankommen (envBands bleiben sonst 0). Deterministische Gauß-Formen.
 */
export function syntheticSpectrum(env: BandFeatures): number[] {
  const out: number[] = []
  for (let i = 0; i < 24; i += 1) {
    const gauss = (center: number, width: number, amp: number): number => {
      const d = i - center
      return amp * Math.exp(-(d * d) / (2 * width * width))
    }
    out.push(
      clamp01(
        gauss(2, 3, env.sub) +
          gauss(8, 4, env.bass) +
          gauss(14, 4, env.mid) +
          gauss(21, 3, env.high)
      )
    )
  }
  return out
}

export function emptyFeatures(): BandFeatures {
  return { sub: 0, bass: 0, mid: 0, high: 0, energy: 0, rms: 0 }
}

type HistoryEntry = { t: number; f: BandFeatures; bands?: number[] }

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
      this.pitchVar += (dev * dev - this.pitchVar) * (1 - Math.exp(-dtSec / 0.5))
      if (this.ampSlow === 0) this.ampSlow = intensity
      this.ampSlow += (intensity - this.ampSlow) * (1 - Math.exp(-dtSec / 0.8))
      const ampDev = Math.abs(intensity - this.ampSlow) / (this.ampSlow + 0.15)
      const target = clamp01(Math.max(Math.sqrt(this.pitchVar) * 36, ampDev * 1.1))
      this.vibrato += (target - this.vibrato) * (1 - Math.exp(-dtSec / 0.25))
    } else {
      this.vibrato *= Math.exp(-dtSec / 0.3)
      this.pitchSlow = rawNorm
      this.pitchVar = 0
      this.ampSlow = intensity
    }

    // Nachhall nur nach dem Loslassen (während des Holds trägt die
    // Hold-Energie selbst; kein doppeltes Anheben).
    const tail =
      !isHolding && this.lastReleaseAt > -1e8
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
    const target = nowMs - offsetMs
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
  bassGain?: number
  midGain?: number
  highGain?: number
  punch?: number
  speed?: number
  beamScale?: number
  jumpScale?: number
  holdScale?: number
  gentle?: boolean
  style?: VisualStyleProfile
  reducedMotion?: boolean
  dbBpmEnabled?: boolean
}

export type FrameMeta = {
  sampleRate?: number
  peak?: number
  clipped?: boolean
  /** Dedizierte Percussion-Hüllkurven 0..1 aus dem Main-Prozess. */
  snare?: number
  hat?: number
  /** Synthetischer Test-Frame (Testlabor): bekanntes Signal, Breitband-Sperre überspringen. */
  synthetic?: boolean
}

export type DebugFilter = 'all' | 'kick' | 'sustain' | 'beat-grid'

/**
 * Schwellen/Hysterese der getrennten Onset-Detektoren (exportiert für
 * Debug/Report/Tests). Jeder Detektor braucht positiven Flux über dem
 * lokalen Mittel + Hard-Floor und hält seine Refractory-Period ein.
 */
export const ONSET_CONFIG = {
  kick: { refractoryMs: 240, fastTempoFraction: 0.55, fluxFloor: 0.11, levelFloor: 0.14 },
  snare: {
    refractoryMs: 200,
    /** Fallback über die logarithmisch komprimierten Bandmittel. */
    fluxFloor: 0.15,
    levelFloor: 0.14,
    /** Dedizierte lineare Percussion-Hüllkurve aus dem Main-Prozess. */
    envelopeFluxFloor: 0.045,
    envelopeLevelFloor: 0.12,
    /** Mindest-Sprung relativ zum gleitenden Pegelmittel (gegen Rausch-Flusen). */
    envelopeRelativeFloor: 0.12
  },
  hat: {
    refractoryMs: 75,
    fluxFloor: 0.1,
    levelFloor: 0.12,
    envelopeFluxFloor: 0.04,
    envelopeLevelFloor: 0.12,
    envelopeRelativeFloor: 0.12
  },
  subGridConfidence: 0.7,
  snareAccentCooldownMs: 1200,
  snareAccentMaxMs: 300,
  dropShockMs: 300
} as const

const DEFAULT_ANALYSIS_SAMPLE_RATE = 22050

type PendingBeat = {
  t: number
  barBeat: number
  impact: number
  gated: boolean
  periodMs: number
}

type DueEvent = {
  t: number
  impact: number
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * Faltet Kick-Intervalle auf die Kandidaten-Periode: Intervalle, die
 * ein ganzzahliges Vielfaches des Medians sind (ausgelassene Kicks),
 * werden durch den besten Teiler geteilt; isolierte Halb-Intervalle
 * (Doppel-Trigger) werden verdoppelt. Zwei Pässe: Nach dem ersten
 * Falten wird der Median neu geschätzt und erneut gefaltet. Pure.
 */
export function foldBeatIntervals(intervals: number[]): number[] {
  let current = [...intervals]
  for (let pass = 0; pass < 2; pass += 1) {
    const med = median(current)
    if (med <= 0) break
    current = current.map((iv) => {
      const ratio = iv / med
      if (ratio >= 1.5) return iv / Math.max(1, Math.round(ratio))
      if (ratio <= 0.66) return iv * 2
      return iv
    })
  }
  return current
}

/**
 * Rohe (ungeglättete) BPM-Confidence aus bereits gefalteten
 * Intervallen: Gauß-Regularität über dem Variationskoeffizienten
 * (mittlere absolute Abweichung / Median) statt harter 12-%-Klippe,
 * mal Sample-Faktor (volle Punktzahl ab 6 Intervallen). Pure.
 * 5 % CV ≈ 0,94 · 12 % ≈ 0,69 · 20 % ≈ 0,36 · 30 % ≈ 0,10.
 */
export function bpmConfidenceForIntervals(foldedIntervals: number[]): number {
  const n = foldedIntervals.length
  if (n === 0) return 0
  const med = median(foldedIntervals)
  if (med <= 0) return 0
  const mad = foldedIntervals.reduce((a, v) => a + Math.abs(v - med), 0) / n
  const regularity = Math.exp(-0.5 * (mad / med / 0.14) ** 2)
  const sample = Math.min(1, n / 6)
  return clamp01(regularity * sample)
}

export interface TempoEstimate {
  /** Geschätztes Tempo (ganzzahliger BPM-Kandidat). */
  bpm: number
  /** Rohe Confidence 0..1: Score × Rivalen-Marge × Sample-Faktor. */
  confidence: number
  /** Score des gewählten Kandidaten 0..1. */
  score: number
}

/**
 * Kandidaten-Scoring-Schätzer (Phase 2): Für jeden BPM-Kandidaten
 * (55–190) wird bewertet, wie gut jedes Kick-Intervall zu einem
 * ganzzahligen Vielfachen der Kandidaten-Periode passt (k=1,2,3,
 * Log-Ratio-Gaußkern σ=0,18, Aktualitätsgewichtung; die Auswahl wird
 * zusätzlich per Prior an die gefaltete Mittel-Periode gebunden,
 * damit dichte schnelle Kandidaten Swing nicht "erklären"). Das behandelt
 * Aussetzer, Extra-Kicks, Swing und Halbzeit-Patterns, an denen ein
 * reiner Median scheitert. Bei nahezu gleichen Scores (z. B. 60 vs.
 * 120 BPM = Oktav-Ambiguität) entscheidet die Nähe zur gefalteten
 * Mittel-Periode. Die Confidence bestraft Rivalen außerhalb ±6 %
 * (Harmonische ½, ⅔, 3/2, 2, 3 ausgenommen). Pure.
 */
export function estimateTempoFromIntervals(intervals: number[]): TempoEstimate | null {
  const n = intervals.length
  if (n === 0) return null
  const folded = foldBeatIntervals(intervals)
  const meanFolded = folded.reduce((a, v) => a + v, 0) / Math.max(1, folded.length)
  const referenceBpm = Math.max(50, Math.min(190, 60 / meanFolded))

  const weights = intervals.map((_, i) => Math.pow(0.92, n - 1 - i))
  const weightSum = weights.reduce((a, w) => a + w, 0)
  const candidates: Array<{ bpm: number; score: number }> = []
  for (let bpm = 55; bpm <= 190; bpm += 1) {
    const period = 60 / bpm
    let sum = 0
    for (let i = 0; i < n; i += 1) {
      const iv = intervals[i]
      let best = 0
      for (let k = 1; k <= 3; k += 1) {
        const z = Math.log(iv / (k * period)) / 0.18
        const value = Math.exp(-0.5 * z * z)
        if (value > best) best = value
      }
      sum += weights[i] * best
    }
    candidates.push({ bpm, score: sum / weightSum })
  }

  // Auswahl mit Prior: Score minus Distanz zur Referenz (gefaltete
  // Mittel-Periode). Verhindert, dass schnelle Kandidaten mit dichten
  // Perioden-Vielfachen Swing/Jitter "erklären" (z. B. 180 statt 120
  // BPM) und löst Oktav-Ties zugunsten der Referenz auf.
  let chosen = candidates[0]
  let chosenAdjusted = -Infinity
  for (const cand of candidates) {
    const adjusted = cand.score - 0.7 * Math.abs(Math.log(cand.bpm / referenceBpm))
    if (adjusted > chosenAdjusted) {
      chosenAdjusted = adjusted
      chosen = cand
    }
  }

  let rivalScore = 0
  for (const cand of candidates) {
    const ratio = cand.bpm / chosen.bpm
    if (Math.abs(Math.log2(ratio)) < Math.log2(1.06)) continue
    const harmonic = [1 / 3, 0.5, 2 / 3, 1.5, 2, 3].some((h) => Math.abs(ratio - h) / h < 0.08)
    if (!harmonic) rivalScore = Math.max(rivalScore, cand.score)
  }
  const margin = clamp01(1 - Math.max(0, rivalScore - chosen.score) / 0.3)
  const nearRivalPenalty = rivalScore > chosen.score - 0.1 ? 0.9 : 1
  const sample = Math.min(1, n / 6)
  // Evidenz über der Baseline: Bei erratischen/Swing-Intervallen
  // erzielen fast alle Kandidaten hohe Scores (Vielfachen-Abdeckung) –
  // erst der Abstand zum Median-Score trennt echte Lock-ins (Jitter,
  // Aussetzer, saubere Grids) von Zufallsabdeckung.
  const sortedScores = candidates.map((c) => c.score).sort((a, b) => a - b)
  const baseline = sortedScores[Math.floor(sortedScores.length / 2)]
  const evidence = clamp01((chosen.score - baseline) / Math.max(0.05, 1 - baseline))
  const combined = 0.65 * evidence + 0.35 * chosen.score
  const confidence = clamp01(combined * (0.35 + 0.65 * margin) * nearRivalPenalty * sample)
  return { bpm: chosen.bpm, confidence, score: chosen.score }
}

export interface TempoGridEstimate extends TempoEstimate {
  /** Gefittete Grid-Phase in ms (modulo Periode, Roh-Zeitleiste der Kick-Zeitstempel). */
  phaseMs: number
  /** Periodendauer des gewählten Kandidaten in ms. */
  periodMs: number
}

/**
 * Phase-fittender Grid-Schätzer (Phase 3): Wertet BPM-Kandidaten
 * (55–190) danach, wie gut sich ALLE Kick-Zeitstempel gemeinsam auf
 * ein Gitter (Phase φ + k·Periode) legen lassen – statt nur die
 * Intervall-Längen. Die Phase wird pro Kandidat per zirkulärem
 * Mittel der Residuen (t mod P) bestimmt und zweimal kern-gewichtet
 * verfeinert; Score = gewichteter Gauß-Kern (σ=50 ms absolut, weil
 * Onset-Jitter absolut ist) gegen das Gitter. Auswahl per Prior zur
 * gefalteten Mittel-Periode (wie Phase 2), Confidence aus Baseline-
 * Evidenz × Rivalen-Marge × Sample-Faktor (ab 10 Kicks voll).
 * Erkennt Synkopation (Kicks als Grid-Teilmenge), wo reine
 * Intervall-Schätzer scheitern. Pure; gibt null bei <4 Zeitstempeln.
 */
export function estimateTempoGrid(kickTimesMs: number[]): TempoGridEstimate | null {
  const n = kickTimesMs.length
  if (n < 4) return null
  const intervals = kickTimesMs.slice(1).map((t, i) => (t - kickTimesMs[i]) / 1000)
  const folded = foldBeatIntervals(intervals.filter((iv) => iv > 0))
  const meanFolded = folded.length ? folded.reduce((a, v) => a + v, 0) / folded.length : 0
  const referenceBpm = meanFolded > 0 ? Math.max(50, Math.min(190, 60 / meanFolded)) : 120

  const weights = kickTimesMs.map((_, i) => Math.pow(0.94, n - 1 - i))
  const weightSum = weights.reduce((a, w) => a + w, 0)
  const circDist = (t: number, phase: number, periodMs: number): number => {
    const r = (((t - phase) % periodMs) + periodMs) % periodMs
    return Math.min(r, periodMs - r)
  }
  const circularMeanPhase = (periodMs: number, kernelPhase: number | null): number => {
    let sx = 0
    let sy = 0
    for (let i = 0; i < n; i += 1) {
      const residue = (((kickTimesMs[i] % periodMs) + periodMs) % periodMs) / periodMs
      const angle = residue * Math.PI * 2
      let w = weights[i]
      if (kernelPhase !== null) {
        const d = circDist(kickTimesMs[i], kernelPhase, periodMs)
        w *= Math.exp(-0.5 * (d / 50) ** 2)
      }
      sx += w * Math.cos(angle)
      sy += w * Math.sin(angle)
    }
    let phase = (Math.atan2(sy, sx) / (Math.PI * 2)) * periodMs
    if (phase < 0) phase += periodMs
    return phase
  }

  const candidates: Array<{ bpm: number; score: number; phaseMs: number; periodMs: number }> = []
  for (let bpm = 55; bpm <= 190; bpm += 1) {
    const periodMs = 60000 / bpm
    let phase = circularMeanPhase(periodMs, null)
    phase = circularMeanPhase(periodMs, phase)
    phase = circularMeanPhase(periodMs, phase)
    let sum = 0
    for (let i = 0; i < n; i += 1) {
      const d = circDist(kickTimesMs[i], phase, periodMs)
      sum += weights[i] * Math.exp(-0.5 * (d / 50) ** 2)
    }
    candidates.push({ bpm, score: sum / weightSum, phaseMs: phase, periodMs })
  }

  let chosen = candidates[0]
  let chosenAdjusted = -Infinity
  for (const cand of candidates) {
    const adjusted = cand.score - 0.7 * Math.abs(Math.log(cand.bpm / referenceBpm))
    if (adjusted > chosenAdjusted) {
      chosenAdjusted = adjusted
      chosen = cand
    }
  }

  let rivalScore = 0
  for (const cand of candidates) {
    const ratio = cand.bpm / chosen.bpm
    if (Math.abs(Math.log2(ratio)) < Math.log2(1.06)) continue
    const harmonic = [1 / 3, 0.5, 2 / 3, 1.5, 2, 3].some((h) => Math.abs(ratio - h) / h < 0.08)
    if (!harmonic) rivalScore = Math.max(rivalScore, cand.score)
  }
  const margin = clamp01(1 - Math.max(0, rivalScore - chosen.score) / 0.3)
  const nearRivalPenalty = rivalScore > chosen.score - 0.1 ? 0.9 : 1
  const sortedScores = candidates.map((c) => c.score).sort((a, b) => a - b)
  const baseline = sortedScores[Math.floor(sortedScores.length / 2)]
  const evidence = clamp01((chosen.score - baseline) / Math.max(0.05, 1 - baseline))
  const combined = 0.65 * evidence + 0.35 * chosen.score
  const sample = Math.min(1, n / 10)
  const confidence = clamp01(combined * (0.35 + 0.65 * margin) * nearRivalPenalty * sample)
  return { bpm: chosen.bpm, confidence, score: chosen.score, phaseMs: chosen.phaseMs, periodMs: chosen.periodMs }
}

/** Kürzester zirkulärer Abstand zweier Zeitpunkte auf einem Perioden-Gitter (ms). Pure. */
export function circDistMs(t: number, phase: number, periodMs: number): number {
  if (!Number.isFinite(periodMs) || periodMs <= 0) return Infinity
  const r = (((t - phase) % periodMs) + periodMs) % periodMs
  return Math.min(r, periodMs - r)
}

export interface PhaseFit {
  /** Gefittete Grid-Phase in ms (modulo Periode, Roh-Zeitleiste der Kick-Zeitstempel). */
  phaseMs: number
  /** Periodendauer des vorgegebenen Tempos in ms. */
  periodMs: number
  /** Confidence 0..1 (Score × Sample-Faktor). */
  confidence: number
  /** Gewichteter Gauß-Kern-Score gegen das Gitter (σ=45 ms). */
  score: number
}

/**
 * Bekannter-Periode-Phasen-Fit: Statt das Tempo zu suchen (55–190 BPM),
 * wird bei GEGENBENEM Tempo (dbBpm/fest) nur die Phase φ bestimmt, auf
 * der die Kick-Zeitstempel im Gitter φ + k·Periode liegen. Zirkuläres
 * Mittel der Residuen (t mod P) mit Aktualitätsgewichtung 0.94^(n-1-i),
 * danach 2 Gauß-Verfeinerungsschritte (σ=45 ms). Rastet ab 3 Kicks ein —
 * deutlich schneller als der volle Tempo-Scan. Pure; null bei <3 Kicks
 * oder ungültigem BPM.
 */
export function estimatePhaseForBpm(kickTimesMs: number[], bpm: number): PhaseFit | null {
  const n = kickTimesMs.length
  if (n < 3 || !Number.isFinite(bpm) || bpm <= 0) return null
  const periodMs = 60000 / bpm
  if (!Number.isFinite(periodMs) || periodMs <= 0) return null
  const weights = kickTimesMs.map((_, i) => Math.pow(0.94, n - 1 - i))
  const weightSum = weights.reduce((a, w) => a + w, 0)
  const SIGMA_MS = 45
  const circularMeanPhase = (kernelPhase: number | null): number => {
    let sx = 0
    let sy = 0
    for (let i = 0; i < n; i += 1) {
      const residue = (((kickTimesMs[i] % periodMs) + periodMs) % periodMs) / periodMs
      const angle = residue * Math.PI * 2
      let w = weights[i]
      if (kernelPhase !== null) {
        const d = circDistMs(kickTimesMs[i], kernelPhase, periodMs)
        w *= Math.exp(-0.5 * (d / SIGMA_MS) ** 2)
      }
      sx += w * Math.cos(angle)
      sy += w * Math.sin(angle)
    }
    let phase = (Math.atan2(sy, sx) / (Math.PI * 2)) * periodMs
    if (phase < 0) phase += periodMs
    return phase
  }
  let phase = circularMeanPhase(null)
  phase = circularMeanPhase(phase)
  phase = circularMeanPhase(phase)
  let sum = 0
  for (let i = 0; i < n; i += 1) {
    const d = circDistMs(kickTimesMs[i], phase, periodMs)
    sum += weights[i] * Math.exp(-0.5 * (d / SIGMA_MS) ** 2)
  }
  const score = clamp01(weightSum > 0 ? sum / weightSum : 0)
  const sample = Math.min(1, n / 4)
  return { phaseMs: phase, periodMs, confidence: clamp01(score * sample), score }
}

export interface TempoScaledTaus {
  snareTau: number
  hatTau: number
  triggerTau: number
  downbeatTau: number
  dropTauMs: number
  shortTauSec: number
  longTauSec: number
  dropCooldownMs: number
}

/**
 * Tempo-skalierte Zeitkonstanten für gelockte/feste Tempi: alle Pulse
 * und Energie-Zeitkonstanten hängen an der Viertelnote. Kalibriert,
 * sodass 128 BPM nahe an den bisherigen festen Defaults liegt
 * (Snare ≈120 ms, Hat ≈55 ms, Trigger ≈140 ms, Downbeat ≈260 ms,
 * Drop ≈900 ms, Short ≈0,45 s, Long ≈2,5 s, Cooldown ≈3,8 s). Pure.
 */
export function tempoScaledTaus(bpm: number): TempoScaledTaus {
  const quarterMs = 60000 / Math.max(1, bpm)
  const clampRange = (value: number, min: number, max: number): number =>
    Math.max(min, Math.min(max, value))
  return {
    snareTau: clampRange(quarterMs * 0.25, 60, 180),
    hatTau: clampRange(quarterMs * 0.12, 35, 85),
    triggerTau: clampRange(quarterMs * 0.3, 60, 200),
    downbeatTau: clampRange(quarterMs * 0.55, 140, 360),
    dropTauMs: clampRange(quarterMs * 2.0, 450, 1300),
    shortTauSec: clampRange((quarterMs / 1000) * 1.0, 0.25, 0.8),
    longTauSec: clampRange((quarterMs / 1000) * 5.5, 1.2, 4.0),
    dropCooldownMs: clampRange(quarterMs * 8, 2500, 6000)
  }
}

function mean(values: number[]): number {
  if (values.length === 0) return 0
  let sum = 0
  for (let i = 0; i < values.length; i += 1) sum += values[i]
  return sum / values.length
}

/**
 * Isolationsfilter für das Sync-Debug-Overlay: blendet im selben
 * Frame-Snapshot alles außer der gewählten Schicht aus (pure Funktion).
 */
export function applyDebugFilter(state: AudioState, filter: DebugFilter): AudioState {
  if (filter === 'all') return state
  const quietOnsets: Partial<AudioState> = {
    kick: false,
    snare: false,
    hat: false,
    kickPulse: 0,
    snarePulse: 0,
    snareAccentPulse: 0,
    hatPulse: 0,
    beat: false,
    beatPulse: 0,
    triggerPulse: 0,
    impactPulse: 0,
    downbeatPulse: 0,
    isDownbeat: false,
    isGridBeat: false,
    drop: false,
    dropPulse: 0,
    dropShockPulse: 0,
    heroActive: false
  }
  const quietHolds: Partial<AudioState> = {
    isHolding: false,
    bassHold: 0,
    leadHold: 0,
    padHold: 0,
    holdIntensity: 0,
    holdDurationMs: 0,
    holdTension: 0,
    holdVibrato: 0,
    holdReleasePulse: 0,
    holdReleased: false,
    holdTail: 0
  }
  if (filter === 'kick') {
    return {
      ...state,
      ...quietHolds,
      snare: false,
      snarePulse: 0,
      snareAccentPulse: 0,
      hat: false,
      hatPulse: 0,
      // Nur Kick: Beat-Grid-/Trigger-Pulse und Holds bleiben stumm.
      beat: false,
      beatPulse: 0,
      triggerPulse: 0,
      impactPulse: 0,
      downbeatPulse: 0,
      isDownbeat: false,
      isGridBeat: false,
      drop: false,
      dropPulse: 0,
      dropShockPulse: 0,
      heroActive: false
    }
  }
  if (filter === 'sustain') {
    return {
      ...state,
      ...quietOnsets,
      kick: false,
      kickPulse: 0,
      snare: false,
      snarePulse: 0,
      snareAccentPulse: 0,
      hat: false,
      hatPulse: 0,
      beat: false,
      beatPulse: 0,
      triggerPulse: 0
    }
  }
  // beat-grid: nur Clock/Beat-Raster, keinerlei Kick/Snare/Hat/Hold/Drop
  return {
    ...state,
    ...quietHolds,
    kick: false,
    kickPulse: 0,
    snare: false,
    snarePulse: 0,
    snareAccentPulse: 0,
    hat: false,
    hatPulse: 0,
    impactPulse: 0,
    isGridBeat: false,
    drop: false,
    dropPulse: 0,
    dropShockPulse: 0,
    heroActive: false
  }
}

export class AudioReactiveEngine {
  private offsetMs = 0
  private readonly attackSec: number
  private readonly releaseSec: number
  private readonly beatCooldownMs: number

  private history: HistoryEntry[] = []
  private env: BandFeatures = emptyFeatures()
  private envBands: number[] = new Array(24).fill(0)

  private lastPushAt = -Infinity
  private liveWeight = 0

  private prevRaw: BandFeatures | null = null
  private prevKick: number | null = null
  private prevSnareEnv: number | null = null
  private prevHatEnv: number | null = null
  private snareLevelWindow: number[] = []
  private hatLevelWindow: number[] = []
  private kickFluxWindow: number[] = []
  private snareFluxWindow: number[] = []
  private hatFluxWindow: number[] = []

  private lastKickRawAt = -Infinity
  private lastSnareRawAt = -Infinity
  private lastHatRawAt = -Infinity
  private rawKickCount = 0
  private kickCount = 0
  private rawBarBeatCount = 0
  private beatIntervals: number[] = []
  /** Rohe Kick-Zeitstempel (ms) für den Grid-Fit (Phase 3), neueste 32. */
  private kickTimesMs: number[] = []
  private bpmSmooth: number | null = null
  /** Geglättete Anzeige-Confidence (attack/release-gefilterter Zielwert). */
  private bpmConfidence = 0
  /** Roher Schätzwert aus den Intervallen – steuert das Sub-Grid-Gate (≥0,7). */
  private bpmConfidenceTarget = 0
  private pendingBeats: PendingBeat[] = []
  private pendingSnares: DueEvent[] = []
  private pendingHats: DueEvent[] = []

  // Nutzer-Variablen: Reaktionen pro Beat, Empfindlichkeit, Fest-Tempo.
  private reactionsPerBeat = 1
  private gatedAcc = 0
  private lastSubIdx = -1
  private lastSubBeatCount = -1
  /** Phasenanker der letzten Sub-Beat-Auswertung (Basis von lastSubIdx). */
  private lastSubAnchorAt = -Infinity
  private sensitivity = 1
  private fixedBpm = 0
  private bassGain = 1
  private midGain = 1
  private highGain = 1
  private punch = 1
  private speed = 1
  private beamScale = 1
  private jumpScale = 1
  private holdScale = 1
  private gentle = false
  private style: VisualStyleProfile = 'balanced'
  private reducedMotion = false
  private dbBpmEnabled = false
  // Bekanntes-Tempo-Lock (dbBpm/fixedBpm): Grid-Treue + aufgelöste DB-Periode.
  private bpmGridStrength: BpmGridStrength = 'balanced'
  private dbBpmRaw = 0
  private dbEffectiveBpm: number | null = null
  private dbAgreed = false
  private dbDriftFallback = false
  private pllOutlierStreak = 0
  private pllOutlierErr = 0
  private lastGhostGridAt = -Infinity
  private beatPulseScale = 1
  private downbeatPulseScale = 1
  private triggerCount = 0
  private lastTriggerDueAt = -Infinity
  private lastTriggerAt = -Infinity

  private beatCount = 0
  private lastBeatDueAt = -Infinity
  private lastKickDueAt = -Infinity
  private lastSnareDueAt = -Infinity
  private lastHatDueAt = -Infinity
  private lastSnareAccentAt = -Infinity
  private snareCount = 0
  private hatCount = 0
  private lastBarBeat = 0
  private lastImpact = 0
  private lastDownbeatAt = -Infinity
  private lastBeatVisualAt = -Infinity
  private lastKickVisualAt = -Infinity
  private lastSnareVisualAt = -Infinity
  private lastHatVisualAt = -Infinity
  private lastTriggerVisualAt = -Infinity
  private lastDownbeatVisualAt = -Infinity

  // PLL-Phasenanker (Audio-Zeitskala, bereits um den Offset verzögert).
  private phaseAnchorAt = -Infinity
  private gatedAnchorAt = -Infinity
  private phaseConfidence = 0
  // Vom Grid-Fit (Phase 3) vorgeschlagener Anker auf der verzögerten
  // Zeitleiste; wird nur zur Initialisierung eines frischen Ankers genutzt.
  private gridPhaseAt = -Infinity
  private gridPhaseConf = 0

  // Sustain-Tracking (haltende Töne) + Lyrics-Zusatzsignal.
  private readonly tracker = new SustainTracker()
  private consumedReleaseSeq = 0
  private lyricHoldTarget = false
  private lyricHoldSmooth = 0

  // Takt-/Techno-Erweiterungen: 4/4-Bar, Impact, Drop/Breakdown.
  private lastDownbeatAtRaw = -Infinity
  private shortEnergy = 0
  private longEnergy = 0
  private calmSmooth = 0
  private lastDropAt = -Infinity
  private dropStartedAt = -Infinity
  private dropStrength = 0
  private startedAtMs: number | null = null

  // Deterministischer globaler Flow (nur an Takt-/Phrasengrenzen gedreht).
  private flowX = 1
  private flowY = 0
  private flowAngle = 0
  private ambientBarBeat = 0

  // Diagnose des letzten Roh-Frames (für Sync-Debug-Overlay).
  private lastInputRms = 0
  private lastInputPeak = 0
  private lastInputClipped = false
  private sampleRate = DEFAULT_ANALYSIS_SAMPLE_RATE

  private lyricPulseAt = -Infinity
  private lastUpdateAt: number | null = null
  private lastAmbientBeatIdx = -1
  private lastExplicitNoise = false
  private broadbandNoiseStreak = 0
  /** Manueller 1/2-Beat-Nudge (0 oder 0.5) für die Beat-Grid-Phase. */
  private beatShiftBeats = 0

  constructor(options: AudioEngineOptions = {}) {
    this.offsetMs = clampVisualOffsetMs(options.offsetMs)
    this.attackSec = options.attackSec ?? 0.045
    this.releaseSec = options.releaseSec ?? 0.28
    this.beatCooldownMs = options.beatCooldownMs ?? ONSET_CONFIG.kick.refractoryMs
    this.bassGain = options.bassGain ?? 1
    this.midGain = options.midGain ?? 1
    this.highGain = options.highGain ?? 1
    this.punch = options.punch ?? 1
    this.speed = options.speed ?? 1
    this.beamScale = options.beamScale ?? 1
    this.jumpScale = options.jumpScale ?? 1
    this.holdScale = options.holdScale ?? 1
    this.gentle = options.gentle ?? false
    this.style = options.style ?? 'balanced'
    this.reducedMotion = options.reducedMotion ?? false
    this.dbBpmEnabled = options.dbBpmEnabled ?? false
  }

  setOffsetMs(ms: number): void {
    const next = clampVisualOffsetMs(ms)
    const delta = next - this.offsetMs
    if (delta === 0) return
    this.offsetMs = next
    // Laufende Fälligkeiten und Phasenanker verschieben, damit ein Regler-
    // Wechsel sofort auf derselben Audio-Zeitachse bleibt (kein Doppel-Beat).
    const shift = (events: Array<{ t: number }>): void => {
      for (const ev of events) ev.t += delta
      events.sort((a, b) => a.t - b.t)
    }
    shift(this.pendingBeats)
    shift(this.pendingSnares)
    shift(this.pendingHats)
    this.phaseAnchorAt += delta
    this.lastSubAnchorAt += delta
    this.gatedAnchorAt += delta
    this.lastBeatDueAt += delta
    this.lastKickDueAt += delta
    this.lastSnareDueAt += delta
    this.lastHatDueAt += delta
    this.lastTriggerDueAt += delta
    this.lastSnareAccentAt += delta
    this.lastDownbeatAt += delta
    this.lastDownbeatAtRaw += delta
    this.lastDropAt += delta
    this.dropStartedAt += delta
  }

  /**
   * Reaktionen pro Beat (0.25–4): 0.25 = nur Downbeat, 1 = jeder Beat,
   * 2/4 = zusätzliche Sub-Beat-Impulse aus dem Beat-Grid (nur bei
   * gesicherter BPM-Confidence ≥0.7 oder festem Tempo).
   */
  setReactionsPerBeat(value: number): void {
    this.reactionsPerBeat = clampReactionsPerBeat(value)
    this.gatedAcc = 1 - this.reactionsPerBeat
    this.lastSubIdx = -1
    this.lastSubBeatCount = -1
    // Resync über den beatCount-Zweig unten, nicht als Ankerwechsel werten.
    this.lastSubAnchorAt = this.phaseAnchorAt
  }

  /** Onset-Empfindlichkeit (0.5 = zurückhaltender, 2 = sehr reaktiv). */
  setSensitivity(value: number): void {
    this.sensitivity = clampVisualSensitivity(value)
  }
  setBassGain(v: number): void { this.bassGain = Math.max(0, Math.min(2, v)) }
  setMidGain(v: number): void { this.midGain = Math.max(0, Math.min(2, v)) }
  setHighGain(v: number): void { this.highGain = Math.max(0, Math.min(2, v)) }
  setPunch(v: number): void { this.punch = Math.max(0, Math.min(4, v)) }
  setSpeed(v: number): void { this.speed = Math.max(0.1, Math.min(2, v)) }
  setBeamScale(v: number): void { this.beamScale = Math.max(0, Math.min(2, v)) }
  setJumpScale(v: number): void { this.jumpScale = Math.max(0, Math.min(2, v)) }
  setHoldScale(v: number): void { this.holdScale = Math.max(0, Math.min(1, v)) }
  setGentle(v: boolean): void { this.gentle = !!v }
  setStyle(v: VisualStyleProfile): void { this.style = v }
  setReducedMotion(v: boolean): void { this.reducedMotion = !!v }
  setDbBpmEnabled(v: boolean): void { this.dbBpmEnabled = !!v; this.resolveDbBpm() }

  /** Festes Tempo in BPM (0 = automatisch erkennen). */
  setFixedBpm(bpm: number): void {
    this.fixedBpm = clampFixedBpm(bpm)
  }

  /** BPM-Grid-Treue bei bekanntem Tempo ('subtle'|'balanced'|'strict'). */
  setBpmGridStrength(mode: unknown): void {
    this.bpmGridStrength = clampBpmGridStrength(mode)
  }

  /**
   * Datenbank-Tempo des aktuellen Tracks (BPM) setzen (0/null = keine
   * DB-Angabe). Die Auflösung (Oktav-Faktor ×½/×1/×2 gegen die
   * Live-Schätzung, Drift-Fallback bei >8 % Abweichung) passiert in
   * resolveDbBpm() – bei Drift gilt wieder das reine Live-Verhalten.
   */
  setDbBpm(bpm: number | null | undefined): void {
    this.dbBpmRaw =
      typeof bpm === 'number' && Number.isFinite(bpm) && bpm >= 30 && bpm <= 300 ? bpm : 0
    this.resolveDbBpm()
  }

  /** Aktuell aufgelöstes DB-Tempo (mit Oktav-Faktor) oder null. */
  get dbBpm(): number | null {
    return this.dbDriftFallback ? null : this.dbEffectiveBpm
  }

  /**
   * DB-Tempo gegen die Live-Schätzung auflösen: Oktav-Faktor ½/1/2
   * wählen, der der Live-Schätzung am nächsten liegt; weicht sie um
   * >8 % ab, liegt ein Drift-Fallback vor (DB wird ignoriert). Ohne
   * Live-Schätzung gilt das rohe DB-Tempo provisorisch (nicht „agreed").
   */
  private resolveDbBpm(): void {
    this.dbEffectiveBpm = null
    if (!this.dbBpmEnabled) return
    this.dbAgreed = false
    this.dbDriftFallback = false
    if (this.fixedBpm > 0 || this.dbBpmRaw <= 0) return
    const live = this.bpmSmooth
    if (live === null || live <= 0 || !Number.isFinite(live)) {
      this.dbEffectiveBpm = this.dbBpmRaw
      return
    }
    let bestFactor = 1
    let bestRel = Infinity
    for (const factor of [0.5, 1, 2]) {
      const rel = Math.abs(live / (this.dbBpmRaw * factor) - 1)
      if (rel < bestRel) {
        bestRel = rel
        bestFactor = factor
      }
    }
    if (bestRel <= 0.08) {
      this.dbEffectiveBpm = this.dbBpmRaw * bestFactor
      this.dbAgreed = true
    } else {
      this.dbDriftFallback = true
    }
  }

  /** Bekanntes Tempo (fest oder DB ohne Drift-Fallback) in BPM, sonst null. */
  private knownTempoBpm(): number | null {
    if (this.fixedBpm > 0) return this.fixedBpm
    return this.dbDriftFallback || this.dbEffectiveBpm === null ? null : this.dbEffectiveBpm
  }

  /** Bekanntes Tempo ist gegen die Live-Schätzung bestätigt (oder fest vorgegeben). */
  private knownTempoAgreed(): boolean {
    return this.fixedBpm > 0 || this.dbAgreed
  }

  /** BPM-Lock aktiv: bestätigtes bekanntes Tempo + gesicherte Phase. */
  private isBpmLocked(): boolean {
    return this.knownTempoAgreed() && clamp01(this.phaseConfidence) >= 0.45
  }

  /** Effektive Grid-Treue: bei bekanntem Tempo mindestens 'balanced'. */
  private effectiveGridStrength(): BpmGridStrength {
    const chosen = clampBpmGridStrength(this.bpmGridStrength)
    if (!this.knownTempoAgreed()) return chosen
    return bpmGridStrengthRank(chosen) >= 1 ? chosen : 'balanced'
  }

  private thresholdFactor(): number {
    const s = this.sensitivity
    const f = s >= 1 ? 1 - (s - 1) * 0.45 : 1 + (1 - s) * 0.9
    return Math.max(0.45, Math.min(1.6, f))
  }

  private effectiveBpm(): number {
    const known = this.knownTempoBpm()
    if (known !== null) return known
    return this.bpmSmooth ?? 116
  }

  /** Aktuelle Viertelnote in ms (effektives Tempo). */
  private quarterMs(): number {
    return 60000 / Math.max(1, this.effectiveBpm())
  }

  get offset(): number {
    return this.offsetMs
  }

  /** Roh erkannte Kicks (für Kompatibilität/Diagnose). */
  get beatTotal(): number {
    return this.rawKickCount
  }

  get bpmConfidenceNow(): number {
    return this.fixedBpm > 0 ? 1 : clamp01(this.bpmConfidence)
  }

  reset(): void {
    this.history = []
    this.env = emptyFeatures()
    this.envBands.fill(0)
    this.lastPushAt = -Infinity
    // liveWeight bleibt erhalten: kein Ambient-Blip bei jedem Songwechsel.
    this.prevRaw = null
    this.prevKick = null
    this.prevSnareEnv = null
    this.prevHatEnv = null
    this.snareLevelWindow = []
    this.hatLevelWindow = []
    this.kickFluxWindow = []
    this.snareFluxWindow = []
    this.hatFluxWindow = []
    this.lastKickRawAt = -Infinity
    this.lastSnareRawAt = -Infinity
    this.lastHatRawAt = -Infinity
    this.rawKickCount = 0
    this.kickCount = 0
    this.rawBarBeatCount = 0
    this.beatIntervals = []
    this.kickTimesMs = []
    this.bpmSmooth = null
    this.bpmConfidence = 0
    this.bpmConfidenceTarget = 0
    this.pendingBeats = []
    this.pendingSnares = []
    this.pendingHats = []
    this.triggerCount = 0
    this.lastTriggerDueAt = -Infinity
    this.lastTriggerAt = -Infinity
    this.gatedAcc = 1 - this.reactionsPerBeat
    this.lastSubIdx = -1
    this.lastSubBeatCount = -1
    this.lastSubAnchorAt = -Infinity
    this.beatCount = 0
    this.lastBeatDueAt = -Infinity
    this.lastKickDueAt = -Infinity
    this.lastSnareDueAt = -Infinity
    this.lastHatDueAt = -Infinity
    this.lastSnareAccentAt = -Infinity
    this.snareCount = 0
    this.hatCount = 0
    this.lastBarBeat = 0
    this.lastImpact = 0
    this.lastDownbeatAt = -Infinity
    this.lastBeatVisualAt = -Infinity
    this.lastKickVisualAt = -Infinity
    this.lastSnareVisualAt = -Infinity
    this.lastHatVisualAt = -Infinity
    this.lastTriggerVisualAt = -Infinity
    this.lastDownbeatVisualAt = -Infinity
    this.phaseAnchorAt = -Infinity
    this.gatedAnchorAt = -Infinity
    this.phaseConfidence = 0
    this.gridPhaseAt = -Infinity
    this.gridPhaseConf = 0
    this.dbEffectiveBpm = null
    this.dbAgreed = false
    this.dbDriftFallback = false
    this.pllOutlierStreak = 0
    this.pllOutlierErr = 0
    this.lastGhostGridAt = -Infinity
    this.beatPulseScale = 1
    this.downbeatPulseScale = 1
    this.tracker.reset()
    this.consumedReleaseSeq = 0
    this.lyricHoldTarget = false
    this.lyricHoldSmooth = 0
    this.lastDownbeatAtRaw = -Infinity
    this.shortEnergy = 0
    this.longEnergy = 0
    this.calmSmooth = 0
    this.lastDropAt = -Infinity
    this.dropStartedAt = -Infinity
    this.dropStrength = 0
    this.flowX = 1
    this.flowY = 0
    this.flowAngle = 0
    this.ambientBarBeat = 0
    this.startedAtMs = null
    this.lyricPulseAt = -Infinity
    this.lastUpdateAt = null
    this.lastAmbientBeatIdx = -1
    this.lastExplicitNoise = false
    this.broadbandNoiseStreak = 0
    this.beatShiftBeats = 0
    this.lastInputRms = 0
    this.lastInputPeak = 0
    this.lastInputClipped = false
  }

  /**
   * Manueller Nudge um +1/2 Beat: verschiebt die Beat-Grid-Phase (und damit
   * Shader/Clock) dauerhaft um eine halbe Viertelnote, ohne Onset-/BPM-
   * Erkennung zu verändern. Erneuter Aufruf flip zurück (Modulo 1).
   */
  nudgeHalfBeat(): void {
    this.beatShiftBeats = (this.beatShiftBeats + 0.5) % 1
  }

  /** Aktueller Phasen-Nudge in Beats (0 oder 0.5). */
  get halfBeatNudge(): number {
    return this.beatShiftBeats
  }

  /** Lyrics-Zeilenwechsel als dezenten Impuls an die Szenen melden. */
  pulseLyrics(nowMs: number): void {
    this.lyricPulseAt = nowMs
  }

  /**
   * Einzelner Drop-Impuls auf Wunsch (Host-Deck „Drop-Flash“): setzt
   * Drop-Puls/Schock wie bei einer echten Drop-Erkennung, ohne die
   * Onset-/BPM-Erkennung zu verändern.
   */
  flashDrop(nowMs: number): void {
    this.lastDropAt = nowMs
    this.dropStartedAt = nowMs
    this.dropStrength = 1
    this.lastSnareAccentAt = -Infinity
  }

  /** Karaoke-Zusatzsignal: lange Zeile/Pause aktiv (sanftes Zusatzsignal). */
  setLyricHold(active: boolean): void {
    this.lyricHoldTarget = active
  }

  /**
   * Neuen Audio-Frame einspeisen. Onset-Erkennung läuft auf der Rohsequenz
   * (Aufnahmezeit), die Fälligkeit der Events wird um den Sync-Offset
   * verzögert in die Warteschlange gelegt. Features/Holds werden in
   * `update()` mit exakt demselben Offset gesampelt.
   */
  pushFrame(
    bands: number[] | undefined | null,
    rms: number | undefined,
    nowMs: number,
    kickLevel?: number,
    sustain?: SustainFrameData,
    meta?: FrameMeta
  ): void {
    const features = bandsToFeatures(bands, rms)
    this.lastPushAt = nowMs
    const normalizedBands =
      bands && bands.length > 0
        ? Array.from({ length: 24 }, (_, i) => clamp01(bands[i] ?? 0))
        : undefined
    this.lastInputRms = features.rms
    if (meta) {
      if (typeof meta.sampleRate === 'number' && Number.isFinite(meta.sampleRate) && meta.sampleRate > 0) {
        this.sampleRate = meta.sampleRate
      }
      if (typeof meta.peak === 'number' && Number.isFinite(meta.peak)) this.lastInputPeak = Math.max(0, meta.peak)
      this.lastInputClipped = Boolean(meta.clipped) || this.lastInputPeak >= 0.98
    } else {
      this.lastInputPeak = Math.max(this.lastInputPeak * 0.9, features.rms)
      if (this.lastInputPeak >= 0.98) this.lastInputClipped = true
    }

    this.history.push({ t: nowMs, f: features, bands: normalizedBands })
    this.pruneHistory(nowMs)
    this.tracker.push(
      sustain
        ? { bass: sustain.bass, lead: sustain.lead, pad: sustain.pad }
        : regionsFromBands(bands, features),
      nowMs
    )

    // Synthetische Test-Frames (Testlabor) sind bekannte Signale: die
    // Breitband-Sperre würde gleichzeitige volle Schläge fälschlich als
    // Rauschen unterdrücken – für sie wird sie übersprungen.
    const rawBroadbandNoise = meta?.synthetic
      ? false
      : sustain
        ? (() => {
            const regions = [sustain.bass, sustain.lead, sustain.pad]
            const minFlatness = Math.min(...regions.map((r) => r.flatness))
            const avgCrest = mean(regions.map((r) => r.crest))
            // Stationäres Breitbandrauschen: alle Regionen flach, niedriger Crest.
            return minFlatness > 0.75 && avgCrest < 2.9
          })()
        : featuresLookBroadbandNoise(features)
    this.broadbandNoiseStreak = rawBroadbandNoise ? this.broadbandNoiseStreak + 1 : 0
    // Trotz Streak-Zähler sofort sperren: sonst feuern die ersten
    // Rausch-Frames (v. a. der Sprung nach Stille) noch Onsets aus.
    const broadbandNoise = rawBroadbandNoise
    this.lastExplicitNoise = broadbandNoise
    const tFactor = this.thresholdFactor()
    // Signierter Offset: positiv = später (Ringpuffer), negativ = früher.
    const delay = this.offsetMs

    // Dedizierte Percussion-Hüllkurven (lineare FFT-Magnituden) aus dem
    // Main-Prozess: sie liefern echte Transienten statt der verdünnten
    // logarithmischen Bandmittel. Ohne sie greift der Band-Flux-Fallback.
    const snareEnvRaw = meta?.snare
    const snareEnv =
      typeof snareEnvRaw === 'number' && Number.isFinite(snareEnvRaw) ? clamp01(snareEnvRaw) : null
    const hatEnvRaw = meta?.hat
    const hatEnv =
      typeof hatEnvRaw === 'number' && Number.isFinite(hatEnvRaw) ? clamp01(hatEnvRaw) : null
    let snareEnvRise = 0
    if (snareEnv !== null) {
      if (this.prevSnareEnv !== null) snareEnvRise = Math.max(0, snareEnv - this.prevSnareEnv)
      this.prevSnareEnv = snareEnv
    } else {
      this.prevSnareEnv = null
    }
    let hatEnvRise = 0
    if (hatEnv !== null) {
      if (this.prevHatEnv !== null) hatEnvRise = Math.max(0, hatEnv - this.prevHatEnv)
      this.prevHatEnv = hatEnv
    } else {
      this.prevHatEnv = null
    }

    if (this.prevRaw) {
      // --- KICK (40–110 Hz): Sub-/Bass-Flux + dedizierte Kick-Hüllkurve ---
      const derivedKickRise =
        Math.max(0, features.sub - this.prevRaw.sub) + 0.5 * Math.max(0, features.bass - this.prevRaw.bass)
      let kickNow: number | null = null
      let kickEnvRise = 0
      if (kickLevel !== undefined && Number.isFinite(kickLevel)) {
        kickNow = clamp01(kickLevel)
        if (this.prevKick !== null) kickEnvRise = Math.max(0, kickNow - this.prevKick)
        this.prevKick = kickNow
      }
      const kickRise = Math.max(derivedKickRise, kickEnvRise * 1.25)
      let kickThreshold = this.adaptiveThreshold(this.kickFluxWindow, 1.15) * tFactor
      this.kickFluxWindow.push(kickRise)
      if (this.kickFluxWindow.length > FLUX_WINDOW) this.kickFluxWindow.shift()

      const kickLevelFloor = ONSET_CONFIG.kick.levelFloor * tFactor
      let kickFluxFloor = ONSET_CONFIG.kick.fluxFloor * tFactor

      // Beat-Window-Gating (nur bei gelocktem bekannten Tempo): Roh-Kicks
      // nahe der nächsten Grid-Position leichter durchlassen (echte leise
      // Kicks), Off-Beat-Swells zwischen den Schlägen schwerer machen.
      const gateBpm = this.knownTempoBpm()
      if (gateBpm !== null && this.isBpmLocked() && this.phaseAnchorAt !== -Infinity) {
        const gatePeriodMs = 60000 / gateBpm
        const gridRef = this.phaseAnchorAt + this.beatShiftBeats * gatePeriodMs
        const distNorm = circDistMs(nowMs + delay, gridRef, gatePeriodMs) / gatePeriodMs
        const strength = this.effectiveGridStrength()
        const onWindow = strength === 'strict' ? 0.15 : 0.18
        let gateScale = 1
        if (distNorm <= onWindow) {
          gateScale = strength === 'strict' ? 0.78 : strength === 'balanced' ? 0.85 : 0.92
        } else if (distNorm > 0.22) {
          gateScale = strength === 'strict' ? 1.4 : strength === 'balanced' ? 1.25 : 1.1
        }
        kickThreshold *= gateScale
        kickFluxFloor *= gateScale
      }
      const kickStrong =
        kickNow !== null
          ? kickNow > kickLevelFloor
          : features.sub > 0.16 && features.sub > features.mid * 1.05
      const kickFluxOk =
        !broadbandNoise &&
        kickRise > kickThreshold &&
        kickRise > kickFluxFloor &&
        features.energy > 0.06 &&
        kickStrong
      const knownBpmForKick = this.knownTempoBpm()
      const quarter =
        knownBpmForKick !== null
          ? 60000 / knownBpmForKick
          : this.bpmSmooth !== null
            ? 60000 / this.bpmSmooth
            : 0
      const kickCooldown = Math.max(
        150,
        Math.min(280, quarter > 0 ? quarter * 0.48 : this.beatCooldownMs)
      )
      if (kickFluxOk && nowMs - this.lastKickRawAt >= kickCooldown) {
        const impact = clamp01(Math.max(kickRise, derivedKickRise, kickEnvRise) * 1.35)
        this.registerRawKick(nowMs, impact, delay)
      }

      // --- SNARE / CLAP: positiver Flux über lokalem Mittel + Hard-Floor ---
      const hasSnareEnv = snareEnv !== null
      const snareSignal = hasSnareEnv ? (snareEnv as number) : features.mid
      const snareRise = hasSnareEnv ? snareEnvRise : Math.max(0, features.mid - this.prevRaw.mid)
      const snareThreshold = this.adaptiveThreshold(this.snareFluxWindow, 1.15) * tFactor
      this.snareFluxWindow.push(snareRise)
      if (this.snareFluxWindow.length > FLUX_WINDOW) this.snareFluxWindow.shift()
      const snareLevelFloor = hasSnareEnv
        ? ONSET_CONFIG.snare.envelopeLevelFloor * tFactor
        : ONSET_CONFIG.snare.levelFloor
      const snareFluxFloor = hasSnareEnv
        ? ONSET_CONFIG.snare.envelopeFluxFloor * tFactor
        : ONSET_CONFIG.snare.fluxFloor
      let snareRelativeOk = true
      if (hasSnareEnv) {
        this.snareLevelWindow.push(snareSignal)
        if (this.snareLevelWindow.length > FLUX_WINDOW) this.snareLevelWindow.shift()
        snareRelativeOk =
          snareRise > mean(this.snareLevelWindow) * ONSET_CONFIG.snare.envelopeRelativeFloor
      }
      if (
        !broadbandNoise &&
        features.energy > (hasSnareEnv ? 0.04 : 0.08) &&
        snareSignal > snareLevelFloor &&
        snareRise > snareThreshold &&
        snareRise > snareFluxFloor &&
        snareRelativeOk &&
        nowMs - this.lastSnareRawAt >= ONSET_CONFIG.snare.refractoryMs
      ) {
        this.lastSnareRawAt = nowMs
        this.pendingSnares.push({
          t: nowMs + delay,
          impact: clamp01(snareRise * (hasSnareEnv ? 8 : 1.8))
        })
      }

      // --- HI-HAT: nur echte Höhen-Transienten, kurze Refractory ---
      const hasHatEnv = hatEnv !== null
      const hatSignal = hasHatEnv ? (hatEnv as number) : features.high
      const hatRise = hasHatEnv ? hatEnvRise : Math.max(0, features.high - this.prevRaw.high)
      const hatThreshold = this.adaptiveThreshold(this.hatFluxWindow, 1.15) * tFactor
      this.hatFluxWindow.push(hatRise)
      if (this.hatFluxWindow.length > FLUX_WINDOW) this.hatFluxWindow.shift()
      const hatLevelFloor = hasHatEnv
        ? ONSET_CONFIG.hat.envelopeLevelFloor * tFactor
        : ONSET_CONFIG.hat.levelFloor
      const hatFluxFloor = hasHatEnv
        ? ONSET_CONFIG.hat.envelopeFluxFloor * tFactor
        : ONSET_CONFIG.hat.fluxFloor
      let hatRelativeOk = true
      if (hasHatEnv) {
        this.hatLevelWindow.push(hatSignal)
        if (this.hatLevelWindow.length > FLUX_WINDOW) this.hatLevelWindow.shift()
        hatRelativeOk = hatRise > mean(this.hatLevelWindow) * ONSET_CONFIG.hat.envelopeRelativeFloor
      }
      if (
        !broadbandNoise &&
        features.energy > (hasHatEnv ? 0.03 : 0.05) &&
        hatSignal > hatLevelFloor &&
        hatRise > hatThreshold &&
        hatRise > hatFluxFloor &&
        hatRelativeOk &&
        nowMs - this.lastHatRawAt >= ONSET_CONFIG.hat.refractoryMs
      ) {
        this.lastHatRawAt = nowMs
        this.pendingHats.push({
          t: nowMs + delay,
          impact: clamp01(hatRise * (hasHatEnv ? 4 : 1.6))
        })
      }
    } else if (kickLevel !== undefined && Number.isFinite(kickLevel)) {
      this.prevKick = clamp01(kickLevel)
    }
    this.prevRaw = features
  }

  private registerRawKick(nowMs: number, impact: number, delay: number): void {
    if (!Number.isFinite(this.lastKickRawAt) || this.lastKickRawAt === -Infinity) {
      // erster Kick: kein Intervall
    } else {
      const intervalSec = (nowMs - this.lastKickRawAt) / 1000
      if (intervalSec >= 0.24 && intervalSec <= 1.6) {
        this.beatIntervals.push(intervalSec)
        if (this.beatIntervals.length > 16) this.beatIntervals.shift()
        this.recomputeBpmConfidence()
      }
    }
    this.lastKickRawAt = nowMs
    this.kickTimesMs.push(nowMs)
    if (this.kickTimesMs.length > 32) this.kickTimesMs.shift()

    const barBeat = this.rawBarBeatCount % 4
    this.rawBarBeatCount += 1
    this.rawKickCount += 1
    let gated: boolean
    if (this.reactionsPerBeat >= 1) {
      gated = true
    } else {
      this.gatedAcc += this.reactionsPerBeat
      gated = this.gatedAcc >= 1 - 1e-9
      if (gated) this.gatedAcc -= 1
    }
    const knownBpm = this.knownTempoBpm()
    const periodMs = knownBpm !== null ? 60000 / knownBpm : (this.bpmSmooth !== null ? 60000 / this.bpmSmooth : 500)
    this.pendingBeats.push({ t: nowMs + delay, barBeat, impact, gated, periodMs })
  }

  private recomputeBpmConfidence(): void {
    // Bekannte Periode (dbBpm ohne Drift-Fallback oder festes BPM):
    // Phase direkt fitten statt Tempo-Scan – rastet ab 3 Kicks ein und
    // speist die PLL-Anker-Initialisierung (gridPhaseAt/gridPhaseConf).
    const knownBpm = this.knownTempoBpm()
    if (knownBpm !== null && this.kickTimesMs.length >= 3) {
      const fit = estimatePhaseForBpm(this.kickTimesMs, knownBpm)
      if (fit) {
        const lastKick = this.kickTimesMs[this.kickTimesMs.length - 1]
        const k = Math.floor((lastKick - fit.phaseMs) / fit.periodMs)
        const latestGridRaw = fit.phaseMs + k * fit.periodMs
        this.gridPhaseAt = latestGridRaw + this.offsetMs
        this.gridPhaseConf = fit.confidence
      }
    }
    if (this.fixedBpm > 0) {
      this.bpmConfidenceTarget = 1
      return
    }
    // Hybrid (Phase 3): Der Intervall-Schätzer (Phase 2) bleibt
    // maßgeblich, solange er sicher lockt (≥0,7). Darunter darf der
    // phasen-fittende Grid-Schätzer übernehmen (Synkopation/Swing),
    // wenn er die höhere Confidence liefert. Die Anzeige
    // (bpmConfidence) wird in update() attack/release-geglättet auf
    // den Zielwert gefiltert, das Gate nutzt ihn roh.
    let estimate: TempoEstimate | null = estimateTempoFromIntervals(this.beatIntervals)
    let grid: TempoGridEstimate | null = null
    if (!estimate || estimate.confidence < 0.7) {
      grid = estimateTempoGrid(this.kickTimesMs)
      if (grid && (!estimate || grid.confidence > estimate.confidence)) {
        estimate = grid
      }
    }
    if (!estimate) {
      this.bpmConfidenceTarget = 0
      return
    }
    const target = Math.max(50, Math.min(190, estimate.bpm))
    this.bpmSmooth = this.bpmSmooth === null ? target : this.bpmSmooth + (target - this.bpmSmooth) * 0.35
    this.bpmConfidenceTarget = estimate.confidence
    // DB-Auflösung mit der frisch geschätzten Live-Periode fortschreiben.
    this.resolveDbBpm()
    // Grid-Phase für die PLL-Anker-Initialisierung vormerken
    // (letzter gefitteter Grid-Punkt auf der verzögerten Zeitleiste).
    // Bei bekanntem Tempo hat der Phasen-Fit oben Vorrang.
    if (knownBpm === null && grid && estimate === grid && grid.confidence >= 0.7 && this.kickTimesMs.length > 0) {
      const lastKick = this.kickTimesMs[this.kickTimesMs.length - 1]
      const k = Math.floor((lastKick - grid.phaseMs) / grid.periodMs)
      const latestGridRaw = grid.phaseMs + k * grid.periodMs
      this.gridPhaseAt = latestGridRaw + this.offsetMs
      this.gridPhaseConf = grid.confidence
    }
  }

  private adaptiveThreshold(w: number[], multiplier = 1.15): number {
    if (w.length < 6) return 0.08
    const med = median(w)
    const mad = median(w.map((v) => Math.abs(v - med)))
    return Math.max(0.03, med + multiplier * 1.4826 * mad)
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

  /** Verzögerte 24-Band-Pegel zum Zeitpunkt t (linear interpoliert). */
  private sampleBandsAt(t: number): number[] | null {
    const entries = this.history.filter(
      (e): e is HistoryEntry & { bands: number[] } => Boolean(e.bands)
    )
    if (entries.length === 0) return null
    if (t <= entries[0].t) return entries[0].bands
    const last = entries[entries.length - 1]
    if (t >= last.t) return last.bands
    for (let i = entries.length - 1; i > 0; i -= 1) {
      const b = entries[i]
      const a = entries[i - 1]
      if (t >= a.t && t <= b.t) {
        const span = Math.max(1, b.t - a.t)
        const k = (t - a.t) / span
        const out = new Array<number>(24)
        for (let j = 0; j < 24; j += 1) {
          out[j] = a.bands[j] + (b.bands[j] - a.bands[j]) * k
        }
        return out
      }
    }
    return last.bands
  }

  /** Ruhige synthetische Bewegung, wenn kein Live-Signal anliegt. */
  private ambientFeatures(nowMs: number): BandFeatures {
    const t = nowMs / 1000
    const bpm = this.effectiveBpm()
    const beatPhase = ((t * bpm) / 60) % 1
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
   * PLL-artige Fortschreibung der Phasenanker (im verzögerten Audio-Zeit-
   * raum): Anker folgt dem vorhergesagten Beat plus alpha-Anteil des
   * Fehlers. Ohne Lock alpha=0,7 (wie bisher); bei gelocktem bekanntem
   * Tempo deutlich träger (subtle 0,45 / balanced 0,25 / strict 0,15),
   * große Ausreißer werden gedämpft, bis 4 konsistente Kicks sauber
   * neu einrasten lassen.
   */
  private advanceAnchors(dueAt: number, gated: boolean, periodMs: number, isBeat: boolean): void {
    if (isBeat) {
      if (this.phaseAnchorAt === -Infinity) {
        // Frischer Anker: vom Grid-Fit (Phase 3) vorgeschlagene Phase
        // übernehmen, wenn sie frisch und nah am aktuellen Beat liegt.
        const gridAge = dueAt - this.gridPhaseAt
        if (Number.isFinite(this.gridPhaseAt) && gridAge >= 0 && gridAge <= periodMs * 1.5) {
          this.phaseAnchorAt = this.gridPhaseAt
          this.phaseConfidence = Math.max(0.35, clamp01(this.gridPhaseConf) * 0.9)
        } else {
          this.phaseAnchorAt = dueAt
          this.phaseConfidence = 0.35
        }
      } else {
        const err = ((((dueAt - this.phaseAnchorAt) + periodMs / 2) % periodMs) + periodMs) % periodMs - periodMs / 2
        // Anker per Modulo fortschreiben (Pausen-Sprünge), Confidence aber
        // gegen den erwarteten nächsten Beat: übersprungene/erratische
        // Schläge dürfen nicht als perfekt phasentreu gelten.
        const predictedErr = Math.max(
          -periodMs / 2,
          Math.min(periodMs / 2, dueAt - (this.phaseAnchorAt + periodMs))
        )
        const locked = this.isBpmLocked()
        const strength = this.effectiveGridStrength()
        let alpha = 0.7
        if (locked) {
          alpha = strength === 'strict' ? 0.15 : strength === 'balanced' ? 0.25 : 0.45
        }
        let correction = err * (1 - alpha)
        if (locked && strength !== 'subtle' && Math.abs(err) > periodMs * 0.35) {
          // Großer Ausreißer: Korrektur dämpfen, außer 4 konsistente Kicks
          // in Folge mit ähnlicher Verschiebung zeigen echten Phasensprung.
          if (
            this.pllOutlierStreak > 0 &&
            Math.sign(err) === Math.sign(this.pllOutlierErr) &&
            Math.abs(err - this.pllOutlierErr) <= periodMs * 0.1
          ) {
            this.pllOutlierStreak += 1
          } else {
            this.pllOutlierStreak = 1
          }
          this.pllOutlierErr = err
          if (this.pllOutlierStreak >= 4) {
            this.pllOutlierStreak = 0
          } else {
            correction = Math.max(-periodMs * 0.12, Math.min(periodMs * 0.12, correction))
          }
        } else {
          this.pllOutlierStreak = 0
        }
        this.phaseAnchorAt = dueAt - correction
        const confTarget = clamp01(1 - Math.abs(predictedErr) / (periodMs * 0.5))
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

  /** Können freie Sub-Beat-Clock-Trigger sicher laufen? Nutzt den rohen Zielwert, nicht die geglättete Anzeige. */
  private canRunSubGrid(): boolean {
    return (
      this.fixedBpm > 0 ||
      this.isBpmLocked() ||
      clamp01(this.bpmConfidenceTarget) >= ONSET_CONFIG.subGridConfidence
    )
  }

  update(nowMs: number): AudioState {
    if (this.startedAtMs === null) this.startedAtMs = nowMs
    const dtMs = this.lastUpdateAt === null ? 16 : Math.max(0, nowMs - this.lastUpdateAt)
    this.lastUpdateAt = nowMs
    // Ein zentraler Snapshot pro rAF – dt hart auf 50 ms geklemmt.
    const dt = Math.max(0.001, Math.min(0.05, (dtMs / 1000) * this.speed))
    this.pruneHistory(nowMs)

    const delay = this.offsetMs
    const delayed = this.sampleAt(nowMs - delay)

    const recentFrame = nowMs - this.lastPushAt < 1500
    const liveTarget = recentFrame ? 1 : 0
    const blendStep = 1 - Math.exp(-dt / 0.8)
    this.liveWeight += (liveTarget - this.liveWeight) * blendStep
    if (this.liveWeight < 0.001) this.liveWeight = 0
    if (this.liveWeight > 0.999) this.liveWeight = 1

    const ambient = this.ambientFeatures(nowMs - delay)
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
    target.sub = clamp01(target.sub * this.bassGain)
    target.bass = clamp01(target.bass * this.bassGain)
    target.mid = clamp01(target.mid * this.midGain)
    target.high = clamp01(target.high * this.highGain)

    // Attack schnell; Release weich und an die Viertelnote (BPM) gekoppelt,
    // damit die Hüllkurve bei schnellem Tempo nicht über die nächste Kick
    // hinweg hängen bleibt und bei langsamem Tempo musikalisch ausklingt.
    const quarterForRelease = 60000 / Math.max(1, this.effectiveBpm())
    const bpmReleaseSec = Math.max(0.12, Math.min(0.6, this.releaseSec * (quarterForRelease / 500)))
    const keys: (keyof BandFeatures)[] = ['sub', 'bass', 'mid', 'high', 'energy', 'rms']
    for (const key of keys) {
      const tau = target[key] > this.env[key] ? this.attackSec : bpmReleaseSec
      const k = 1 - Math.exp(-dt / tau)
      this.env[key] = clamp01(this.env[key] + (target[key] - this.env[key]) * k)
    }
    const delayedBands = this.sampleBandsAt(nowMs - delay)
    const fallbackBands = syntheticSpectrum(ambient)
    for (let i = 0; i < 24; i += 1) {
      const liveBand = delayedBands ? delayedBands[i] : 0
      const targetBand = fallbackBands[i] + (liveBand - fallbackBands[i]) * w
      const currentBand = this.envBands[i] ?? 0
      const tauBand = targetBand > currentBand ? this.attackSec : bpmReleaseSec
      this.envBands[i] = clamp01(expApproach(currentBand, targetBand, dt, tauBand))
    }

    this.resolveDbBpm()
    const bpmNow = this.effectiveBpm()
    const periodMs = 60000 / bpmNow
    const bpmLocked = this.isBpmLocked()
    const scaledTaus = bpmLocked || this.fixedBpm > 0 ? tempoScaledTaus(Math.max(1, bpmNow)) : null

    // BPM-Confidence: Der Zielwert verfällt bei langer Kick-Stille nur
    // langsam (Timeout max(4 s, 6 Perioden), Zerfall τ≈2,5 s); die
    // Anzeige läuft mit Attack/Release darauf zu, statt zu springen.
    if (this.fixedBpm > 0) {
      this.bpmConfidence = 1
    } else {
      if (this.lastKickRawAt === -Infinity) {
        this.bpmConfidenceTarget = 0
      } else {
        const staleMs = nowMs - this.lastKickRawAt
        const timeoutMs = Math.max(4000, periodMs * 6)
        if (staleMs > timeoutMs) {
          this.bpmConfidenceTarget *= Math.exp(-dt / 2.5)
          if (this.bpmConfidenceTarget < 0.005) this.bpmConfidenceTarget = 0
        }
      }
      const tauConf = this.bpmConfidenceTarget > this.bpmConfidence ? 0.4 : 1.8
      this.bpmConfidence += (this.bpmConfidenceTarget - this.bpmConfidence) * (1 - Math.exp(-dt / tauConf))
      if (Math.abs(this.bpmConfidenceTarget - this.bpmConfidence) < 0.005) {
        this.bpmConfidence = this.bpmConfidenceTarget
      }
      this.bpmConfidence = clamp01(this.bpmConfidence)
    }

    // Hold-Snapshot in der verzögerten Audio-Zeitachse (gleicher Offset wie
    // Features/Clock). Wird auch genutzt, um Drop-Schocks während eines
    // gehaltenen Tons auszuschließen.
    const hold = this.tracker.sample(nowMs, delay)

    // Energie-Verläufe für Drop-/Breakdown-Erkennung. Bei gelocktem/festem
    // Tempo an die Viertelnote gekoppelt, sonst die bisherigen Festwerte.
    const shortK = 1 - Math.exp(-dt / (scaledTaus ? scaledTaus.shortTauSec : 0.45))
    const longK = 1 - Math.exp(-dt / (scaledTaus ? scaledTaus.longTauSec : 2.5))
    this.shortEnergy += (this.env.energy - this.shortEnergy) * shortK
    this.longEnergy += (this.env.energy - this.longEnergy) * longK
    let drop = false
    const engineAgeMs = nowMs - (this.startedAtMs ?? nowMs)
    const lowHeavy = this.env.bass - this.env.high > 0.12 || this.env.sub - this.env.high > 0.12
    if (
      recentFrame &&
      !this.lastExplicitNoise &&
      !hold.isHolding &&
      lowHeavy &&
      engineAgeMs > 2500 &&
      nowMs - this.lastDropAt > (scaledTaus ? scaledTaus.dropCooldownMs : 4000) &&
      this.shortEnergy > this.longEnergy * 1.45 + 0.08 &&
      this.shortEnergy > 0.45
    ) {
      drop = true
      this.lastDropAt = nowMs
      this.dropStartedAt = nowMs
      this.dropStrength = clamp01((this.shortEnergy - this.longEnergy) * 1.8)
      // Maximal ein aggressiver Hero-Effekt: Drop-Schock bricht Snare-Akzent ab.
      this.lastSnareAccentAt = -Infinity
    }
    const pulseCap = this.reducedMotion ? 0.25 : (this.style === 'concert' ? 2.4 : (this.gentle ? 1.0 : 1.6))
    const dropPulse =
      this.dropStartedAt === -Infinity
        ? 0
        : clamp01(this.dropStrength * Math.exp(-(nowMs - this.dropStartedAt) / (scaledTaus ? scaledTaus.dropTauMs : 900)) * pulseCap)
    const dropAgeMs = this.dropStartedAt === -Infinity ? Infinity : nowMs - this.dropStartedAt
    const dropShockPulse =
      dropAgeMs >= Infinity || dropAgeMs > ONSET_CONFIG.dropShockMs
        ? 0
        : Math.exp(-Math.max(0, dropAgeMs) / 110) * pulseCap
    const calmTarget = clamp01(1 - this.longEnergy / 0.35)
    this.calmSmooth += (calmTarget - this.calmSmooth) * (1 - Math.exp(-dt / 1.2))

    // --- Fällige Events (exakt um denselben Offset verzögert) ---
    let beat = false
    let kick = false
    let snare = false
    let hat = false
    let isDownbeat = false
    while (this.pendingBeats.length > 0 && this.pendingBeats[0].t <= nowMs) {
      const due = this.pendingBeats.shift() as PendingBeat
      beat = true
      kick = true
      const visualAt = Math.max(due.t, nowMs)
      // Echter Kick direkt auf einem gerade gefeuerten Ghost-Beat: Taktzähler
      // nicht doppelt hochzählen – nur PLL-Anker nachführen und den echten
      // Kick (kick/kickPulse/kickCount) ehrlich auslösen.
      const duePeriod = due.periodMs || periodMs
      const snappedToGhost =
        this.lastGhostGridAt !== -Infinity && Math.abs(due.t - this.lastGhostGridAt) <= duePeriod * 0.28
      this.lastBeatDueAt = due.t
      this.lastKickDueAt = due.t
      this.lastBeatVisualAt = visualAt
      this.lastKickVisualAt = visualAt
      this.lastImpact = clamp01(due.impact * this.punch)
      this.beatPulseScale = 1
      if (!snappedToGhost) {
        this.lastBarBeat = due.barBeat
        this.beatCount += 1
      } else {
        this.lastGhostGridAt = -Infinity
      }
      this.kickCount += 1
      this.advanceAnchors(due.t, due.gated, due.periodMs, true)
      if (due.barBeat === 0) {
        isDownbeat = true
        this.lastDownbeatAt = due.t
        this.lastDownbeatAtRaw = due.t
        this.lastDownbeatVisualAt = visualAt
        this.downbeatPulseScale = 1
      }
      if (due.gated) {
        this.triggerCount += 1
        this.lastTriggerAt = due.t
        this.lastTriggerDueAt = due.t
        this.lastTriggerVisualAt = visualAt
      }
    }
    while (this.pendingSnares.length > 0 && this.pendingSnares[0].t <= nowMs) {
      const due = this.pendingSnares.shift() as DueEvent
      snare = true
      this.lastSnareDueAt = due.t
      this.lastSnareVisualAt = Math.max(due.t, nowMs)
      this.snareCount += 1
      // Top-Snare-Akzent: max. 1×/1,2 s, nie parallel zu einem Drop-Hero.
      if (
        due.impact >= 0.72 &&
        due.t - this.lastSnareAccentAt >= ONSET_CONFIG.snareAccentCooldownMs &&
        nowMs - this.lastDropAt > 350 &&
        !drop &&
        !hold.isHolding
      ) {
        this.lastSnareAccentAt = due.t
      }
    }
    while (this.pendingHats.length > 0 && this.pendingHats[0].t <= nowMs) {
      const due = this.pendingHats[0]
      if (due.t <= nowMs) {
        this.pendingHats.shift()
        hat = true
        this.lastHatDueAt = due.t
        this.lastHatVisualAt = Math.max(due.t, nowMs)
        this.hatCount += 1
      } else break
    }

    // Ghost-Beats: Das Grid läuft im Breakdown (gefilterte/ausgesparte Kicks)
    // auf der vorhergesagten Position rhythmisch weiter – bei aktiver Musik
    // (recentFrame + Energie), niemals in Stille. Zählt beatCount/Takt/Phrase
    // weiter, erhöht aber weder rawKickCount noch kickCount/kickPulse.
    let isGridBeat = false
    if (
      bpmLocked &&
      this.phaseAnchorAt !== -Infinity &&
      clamp01(this.phaseConfidence) >= 0.5 &&
      recentFrame &&
      this.env.energy >= 0.08 &&
      this.lastBeatDueAt !== -Infinity &&
      nowMs - this.lastBeatDueAt >= periodMs * 1.12
    ) {
      const gridIndex = Math.max(1, Math.floor((nowMs - this.phaseAnchorAt) / periodMs))
      const gridAt = this.phaseAnchorAt + gridIndex * periodMs
      if (gridAt > this.lastGhostGridAt && gridAt <= nowMs + periodMs * 0.5) {
        const strength = this.effectiveGridStrength()
        const baseScale = strength === 'strict' ? 0.85 : strength === 'balanced' ? 0.65 : 0.35
        const scale = clamp01(baseScale * clamp01(this.env.energy / 0.25))
        beat = true
        isGridBeat = true
        this.beatCount += 1
        this.lastBarBeat = (this.lastBarBeat + 1) % 4
        this.lastBeatDueAt = gridAt
        this.lastBeatVisualAt = Math.max(gridAt, nowMs)
        this.beatPulseScale = scale
        this.lastGhostGridAt = gridAt
        if (this.lastBarBeat === 0) {
          isDownbeat = true
          this.lastDownbeatAt = gridAt
          this.lastDownbeatVisualAt = Math.max(gridAt, nowMs)
          this.downbeatPulseScale = scale
        }
      }
    }

    // Ambient-Fallback nur ohne Live-Frames – Live-Stille bleibt live/leise!
    if (!recentFrame && w < 0.5 && this.ambientBeatDue(nowMs - delay)) {
      beat = true
      kick = true
      const barBeat = this.ambientBarBeat % 4
      this.ambientBarBeat += 1
      this.lastBarBeat = barBeat
      this.lastImpact = clamp01(0.55 * this.punch)
      this.beatCount += 1
      this.triggerCount += 1
      this.lastBeatDueAt = nowMs
      this.lastKickDueAt = nowMs
      this.lastTriggerAt = nowMs
      this.lastTriggerDueAt = nowMs
      this.lastBeatVisualAt = nowMs
      this.lastKickVisualAt = nowMs
      this.lastTriggerVisualAt = nowMs
      this.beatPulseScale = 1
      this.rawKickCount += 1
      this.kickCount += 1
      if (barBeat === 0) {
        isDownbeat = true
        this.lastDownbeatAt = nowMs
        this.lastDownbeatAtRaw = nowMs
        this.lastDownbeatVisualAt = nowMs
        this.downbeatPulseScale = 1
      }
      this.advanceAnchors(nowMs, true, periodMs, true)
    }

    // Sub-Beat-Clock-Trigger: nur bei gesicherter BPM-Confidence (≥0.7)
    // oder festem Tempo. Vorher keine 1/16-/1/32-Fantasieimpulse.
    if (this.reactionsPerBeat > 1 && this.phaseAnchorAt !== -Infinity && this.canRunSubGrid()) {
      const elapsedBeats = (nowMs - this.phaseAnchorAt) / periodMs
      const idx = Math.floor(elapsedBeats * this.reactionsPerBeat)
      if (this.phaseAnchorAt !== this.lastSubAnchorAt) {
        // Echter Beat hat den Anker neu gesetzt (Pending-/Ambient-/
        // Snap-Kick): Slot k=0 ist bereits als Beat-Trigger gezählt,
        // Sub-Slots danach auf neuer Index-Basis zählen.
        this.lastSubBeatCount = this.beatCount
        this.lastSubIdx = 0
      } else if (this.lastSubBeatCount !== this.beatCount) {
        this.lastSubBeatCount = this.beatCount
        // Nur Ghost-Beat(s): Anker und Index-Basis bleiben gleich, also
        // lastSubIdx behalten und fällige Slots unten feuern statt sie
        // beim beatCount-Sync zu verschlucken. Einzige Ausnahme: der
        // Resync nach setReactionsPerBeat (lastSubIdx=-1) springt auf
        // idx, statt alte Slots gebündelt nachzuholen.
        if (this.lastSubIdx < 0) this.lastSubIdx = idx
      }
      this.lastSubAnchorAt = this.phaseAnchorAt
      if (idx > this.lastSubIdx) {
        for (let k = this.lastSubIdx + 1; k <= idx; k += 1) {
          const dueAt = this.phaseAnchorAt + (k * periodMs) / this.reactionsPerBeat
          if (dueAt > nowMs + 1) break
          this.triggerCount += 1
          this.lastTriggerAt = dueAt
          this.lastTriggerDueAt = dueAt
          this.lastTriggerVisualAt = Math.max(dueAt, nowMs)
          this.advanceAnchors(dueAt, true, periodMs, false)
        }
        this.lastSubIdx = idx
      }
    } else if (this.reactionsPerBeat > 1) {
      this.lastSubBeatCount = this.beatCount
    }

    // Beat-Phase aus PLL-Anker (verzögerte Audio-Zeitachse).
    let rawBeatPhase: number
    if (this.phaseAnchorAt !== -Infinity) {
      const elapsed = (nowMs - this.phaseAnchorAt) / periodMs
      rawBeatPhase = elapsed - Math.floor(elapsed)
    } else if (this.lastBeatDueAt !== -Infinity) {
      const elapsed = (nowMs - this.lastBeatDueAt) / periodMs
      rawBeatPhase = elapsed - Math.floor(elapsed)
    } else {
      rawBeatPhase = (((nowMs / 1000) * (bpmNow / 60)) % 1 + 1) % 1
    }
    const beatPhase = (((rawBeatPhase + this.beatShiftBeats) % 1) + 1) % 1
    const beatFloat =
      this.beatCount > 0 ? this.beatCount - 1 + smooth01(beatPhase / 0.35) : beatPhase

    let gatedPhase = beatPhase
    if (this.gatedAnchorAt !== -Infinity) {
      const elapsedBeats = (nowMs - this.gatedAnchorAt) / periodMs
      gatedPhase = ((((elapsedBeats * this.reactionsPerBeat + this.beatShiftBeats * this.reactionsPerBeat) % 1) + 1) % 1)
    } else if (this.lastTriggerAt !== -Infinity) {
      const elapsedBeats = ((nowMs - this.lastTriggerAt) / 1000) * (bpmNow / 60)
      gatedPhase = ((((elapsedBeats * this.reactionsPerBeat + this.beatShiftBeats * this.reactionsPerBeat) % 1) + 1) % 1)
    }
    const triggerFloat =
      this.triggerCount > 0 ? this.triggerCount - 1 + smooth01(gatedPhase / 0.35) : gatedPhase

    // Pulse starten beim Ausliefern auf 1.0 (Render-Zeitstempel >= nowMs).
    const quarterMs = 60000 / Math.max(1, bpmNow)
    const kickTau = Math.max(55, Math.min(220, quarterMs * 0.28))
    const pulseAge = (visualAt: number, tau: number): number =>
      visualAt === -Infinity ? 0 : Math.exp(-Math.max(0, nowMs - visualAt) / tau)
    const kickPulse = clamp01(pulseAge(this.lastKickVisualAt, kickTau) * pulseCap)
    const beatPulse = clamp01(pulseAge(this.lastBeatVisualAt, kickTau) * this.beatPulseScale * pulseCap)
    const snarePulse = clamp01(pulseAge(this.lastSnareVisualAt, scaledTaus ? scaledTaus.snareTau : 120) * pulseCap)
    const hatPulse = clamp01(pulseAge(this.lastHatVisualAt, scaledTaus ? scaledTaus.hatTau : 55) * pulseCap)
    const snareAccentAge = nowMs - this.lastSnareAccentAt
    const snareAccentPulse =
      snareAccentAge >= 0 && snareAccentAge <= ONSET_CONFIG.snareAccentMaxMs
        ? clamp01(Math.exp(-snareAccentAge / 110) * pulseCap)
        : 0
    const triggerPulse = clamp01(pulseAge(this.lastTriggerVisualAt, scaledTaus ? scaledTaus.triggerTau : 140) * pulseCap)
    const impactPulse = clamp01(this.lastImpact * kickPulse * pulseCap)
    const downbeatPulse = clamp01(
      pulseAge(this.lastDownbeatVisualAt, scaledTaus ? scaledTaus.downbeatTau : 260) * this.downbeatPulseScale * pulseCap
    )
    const lyricPulse = this.lyricPulseAt === -Infinity ? 0 : Math.exp(-(nowMs - this.lyricPulseAt) / 650)
    const heroActive = !hold.isHolding && (dropShockPulse > 0.05 || snareAccentPulse > 0.05)

    // Release-Erkennung des Hold-Snapshots (Offset gilt mit).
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

    // Deterministischer globaler Flow: Ziel nur an Taktgrenzen (4-Bar-Zyklus),
    // weich nachgeführt; keine Zufallsrichtung.
    const barIndex = this.beatCount > 0 ? Math.floor((this.beatCount - 1) / 4) : 0
    const phraseIndex = Math.floor(barIndex / 8)
    const phraseProgress = ((barIndex % 8) + clamp01(beatPhase)) / 8
    const flowAngles = [0, Math.PI / 2, Math.PI, -Math.PI / 2]
    const targetAngle = flowAngles[barIndex % flowAngles.length]
    const targetFlowX = Math.cos(targetAngle)
    const targetFlowY = Math.sin(targetAngle)
    this.flowX = expApproach(this.flowX, targetFlowX, dt, 1.4)
    this.flowY = expApproach(this.flowY, targetFlowY, dt, 1.4)
    this.flowAngle = Math.atan2(this.flowY, this.flowX)

    const songState: AudioState['songState'] =
      drop || dropAgeMs < 900
        ? 'drop'
        : this.calmSmooth > 0.6 || (this.env.energy < 0.12 && w > 0.5)
          ? 'quiet'
          : this.shortEnergy > this.longEnergy * 1.1 + 0.02 && nowMs - this.lastDropAt > 800
            ? 'build'
            : 'verse'
    const buildProgress = clamp01((this.shortEnergy - this.longEnergy) / (this.longEnergy + 0.25))
    const macroEnergy = clamp01(Math.max(this.longEnergy, this.env.energy * 0.35))

    return {
      ...this.env,
      beat,
      beatCount: this.beatCount,
      beatPulse,
      beatPhase: clamp01(beatPhase),
      beatFloat,
      barBeat: this.lastBarBeat,
      // Kontinuierliche Taktposition: Nudge (halber Beat) wird vor dem
      // 4-Beat-Modulo addiert, damit barPhase beim Wrap nicht rückwärts springt.
      barPhase: ((((this.lastBarBeat + rawBeatPhase + this.beatShiftBeats) % 4) + 4) % 4) / 4,
      isDownbeat,
      downbeatPulse,
      impact: this.lastImpact,
      impactPulse,
      drop,
      dropPulse: clamp01(dropPulse),
      dropShockPulse,
      calm: clamp01(this.calmSmooth),
      triggerCount: this.triggerCount,
      triggerPulse,
      triggerFloat,
      phaseConfidence: this.fixedBpm > 0 ? 1 : clamp01(this.phaseConfidence),
      bpmConfidence: this.fixedBpm > 0 ? 1 : clamp01(this.bpmConfidence),
      bpmConfidenceRaw: this.fixedBpm > 0 ? 1 : clamp01(this.bpmConfidenceTarget),
      bpmLocked,
      isGridBeat,
      kick,
      kickCount: this.kickCount,
      kickPulse,
      snare,
      snareCount: this.snareCount,
      snarePulse,
      snareAccentPulse,
      hat,
      hatCount: this.hatCount,
      hatPulse,
      macroEnergy,
      buildProgress,
      songState,
      barIndex,
      phraseIndex,
      phraseProgress,
      flowAngle: this.flowAngle,
      flowX: this.flowX,
      flowY: this.flowY,
      heroActive,
      spectrum: this.envBands.some((v) => v > 0.002) ? [...this.envBands] : syntheticSpectrum(this.env),
      inputRms: this.lastInputRms,
      inputPeak: this.lastInputPeak,
      inputClipped: this.lastInputClipped,
      sampleRate: this.sampleRate,
      isHolding: hold.isHolding,
      bassHold: clamp01(hold.bass),
      leadHold: clamp01(hold.lead),
      padHold: clamp01(hold.pad),
      holdIntensity: clamp01(hold.intensity * this.holdScale),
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

/** Zentraler, pro rAF einmal berechneter Audio-Snapshot (Alias für Verträge/Tests). */
export type FrameAudioState = AudioState
