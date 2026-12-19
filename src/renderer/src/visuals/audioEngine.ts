import { clamp01, clampVisualOffsetMs, clampBeatDivision, clampFixedBpm, clampVisualSensitivity } from './config.ts'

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

  // Nutzer-Variablen: Taktteilung, Empfindlichkeit, Fest-Tempo.
  private beatDivision = 1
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

  /** Taktteilung: 1 = jeder Beat, 2 = jeder 2. Beat, 4 = nur Downbeat. */
  setBeatDivision(division: number): void {
    this.beatDivision = clampBeatDivision(division)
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
    this.lastBeatDueAt = -Infinity
    this.phaseAnchorAt = -Infinity
    this.gatedAnchorAt = -Infinity
    this.phaseConfidence = 0
    this.kickWindow = []
    this.prevKick = null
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

  /**
   * Neuen Audio-Frame einspeisen. Beat-Erkennung läuft hier auf der
   * (undelayed) Rohsequenz; der erkannte Beat wird um den Sync-Offset
   * verschoben in die Warteschlange gelegt.
   */
  pushFrame(bands: number[] | undefined | null, rms: number | undefined, nowMs: number, kickLevel?: number): void {
    const features = bandsToFeatures(bands, rms)
    this.lastPushAt = nowMs
    this.history.push({ t: nowMs, f: features })
    this.pruneHistory(nowMs)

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
    const gated = this.barBeatCount % Math.max(1, this.beatDivision) === 0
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
  private advanceAnchors(dueAt: number, gated: boolean, periodMs: number): void {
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
    if (gated) {
      const gatedPeriod = periodMs * Math.max(1, this.beatDivision)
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
      this.advanceAnchors(due.t, due.gated, periodMs)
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
      this.advanceAnchors(nowMs, before % Math.max(1, this.beatDivision) === 0, periodMs)
      isDownbeat = before % 4 === 0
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

    // Getaktete Phase über die Taktteilung hinweg (für TriggerFloat/Pulse).
    const divisor = Math.max(1, this.beatDivision)
    let gatedPhase = beatPhase
    if (this.gatedAnchorAt !== -Infinity) {
      const elapsedBeats = (nowMs - this.gatedAnchorAt) / periodMs
      gatedPhase = (elapsedBeats / divisor) % 1
    } else if (this.lastTriggerAt !== -Infinity) {
      const elapsedBeats = ((nowMs - this.lastTriggerAt) / 1000) * (bpmNow / 60)
      gatedPhase = (elapsedBeats / divisor) % 1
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
      bpm: this.fixedBpm > 0 ? this.fixedBpm : this.bpmSmooth,
      source: w > 0.5 ? 'live' : 'ambient',
      lyricPulse: clamp01(lyricPulse),
      timeSec: nowMs / 1000
    }
  }
}
