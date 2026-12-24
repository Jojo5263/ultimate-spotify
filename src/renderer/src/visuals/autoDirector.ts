import { pickContrasting } from './viz13Logic.ts'

/**
 * Auto-Regie: wechselt im Modus `auto` zwischen den Szenen-Presets.
 * Rein zeitbasiert (Fake-Clock-testbar): Songwechsel-Reset, Mindest-
 * Verweildauer gegen Schnellwechsel, weiche Crossfade-Dauer, Energie-
 * Präferenz (ruhige Passage → Fraktal, Druck → Figuren/Mix).
 */

export const AUTO_SCENES = [
  'fractal:julia',
  'figures',
  'mix',
  'illuminati',
  'mlg',
  'fractal:kaleido',
  'fractal:waves',
  'moire-interference',
  'droste-cover-zoom',
  'gravitational-lens',
  'liquid-chrome-metaballs',
  'rorschach-ink',
  'gray-scott-rd',
  'xy-oscilloscope',
  'rutt-etra-relief',
  'halftone-popart',
  'slit-scan',
  'cover-tile-wave',
  'fft-terrain-flyover',
  'typo-echo'
] as const

/** Stil-Kategorie je Szenen-Schlüssel (für Kontrast-Rotation + UI-Gruppen). */
export const SCENE_CATEGORIES: Record<string, string> = {
  'fractal:julia': 'fractal',
  'fractal:kaleido': 'fractal',
  'fractal:waves': 'fractal',
  figures: 'figures',
  mix: 'mix',
  illuminati: 'illuminati',
  mlg: 'mlg',
  'moire-interference': 'hypnotic',
  'droste-cover-zoom': 'hypnotic',
  'gravitational-lens': 'hypnotic',
  'liquid-chrome-metaballs': 'organic',
  'rorschach-ink': 'organic',
  'gray-scott-rd': 'organic',
  'xy-oscilloscope': 'analog',
  'rutt-etra-relief': 'analog',
  'halftone-popart': 'analog',
  'slit-scan': 'cover-media',
  'cover-tile-wave': 'cover-media',
  'fft-terrain-flyover': 'generative-world',
  'typo-echo': 'typo'
}

/**
 * Effektiv aktivierte Auto-Szenen aus der Nutzer-Auswahl auflösen:
 * Reihenfolge immer AUTO_SCENES, unbekannte Schlüssel ignoriert,
 * undefined/leer/alles deaktiviert → volle Standard-Rotation
 * (nie ein leerer Pool). Pure Funktion (testbar).
 */
export function resolveAutoPool(enabled?: string[] | null): string[] {
  if (!enabled || enabled.length === 0) return [...AUTO_SCENES]
  const wanted = new Set(enabled)
  const filtered = AUTO_SCENES.filter((key) => wanted.has(key))
  return filtered.length > 0 ? [...filtered] : [...AUTO_SCENES]
}

export type AutoDirectorConfig = {
  rotateSec: number
  minDwellSec: number
  crossfadeMs: number
}

export const DEFAULT_DIRECTOR_CONFIG: AutoDirectorConfig = {
  rotateSec: 45,
  minDwellSec: 12,
  crossfadeMs: 1500
}

export type DirectorDecision = {
  active: string
  /** Neue Szene gestartet (Crossfade läuft), sonst null. */
  changedTo: string | null
  transitioning: boolean
}

export type DirectorUpdateOptions = {
  /** Abklingender Drop-Impuls der Engine (0..1). */
  dropPulse?: number
  /** Breakdown-/Ruhe-Signal der Engine (0..1). */
  calm?: number
  /** Techno-Konzert-Profil: Drop-Wechsel mit kurzem Crossfade erlauben. */
  concert?: boolean
  /** Phrasen-/Taktindex aus der zentralen FrameAudioState (bevorzugt). */
  phraseIndex?: number
  barIndex?: number
  beatPhase?: number
  macroEnergy?: number
  songState?: string
  /** BPM-Lock der Engine (dbBpm/fest + Phase gesichert). */
  bpmLocked?: boolean
  /** Phasen-Confidence der Engine (0..1). */
  phaseConfidence?: number
  /** In diesem Frame fiel ein Downbeat (Beat 1 des Takts). */
  isDownbeat?: boolean
  /** Beat-Position im Takt (0 = Downbeat). */
  barBeat?: number
  /** Viertelnoten-Dauer in ms (für die Downbeat-Wartezeit). */
  beatPeriodMs?: number
}

const CONCERT_DROP_CROSSFADE_MS = 600

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

export class AutoDirector {
  private pool: string[]
  private readonly config: AutoDirectorConfig
  private active: string
  private songKey: string | null = null
  private sceneStartedAt = 0
  private lastSwitchAt = -Infinity
  private transition: { from: string; to: string; at: number; dur: number } | null = null
  private everStarted = false
  private lastPhraseIndex: number | null = null
  private lastBarIndex: number | null = null
  private phraseSwitches: number[] = []
  /** Seit wann ein regulärer Wechsel im BPM-Lock auf den Downbeat wartet. */
  private pendingRotationSince: number | null = null

  constructor(config: Partial<AutoDirectorConfig> = {}, pool: string[] = [...AUTO_SCENES]) {
    this.config = { ...DEFAULT_DIRECTOR_CONFIG, ...config }
    this.pool = pool.length > 0 ? pool : [...AUTO_SCENES]
    this.active = this.pool[0]
  }

  get current(): string {
    return this.active
  }

  get crossfadeMs(): number {
    return this.config.crossfadeMs
  }

  /** Dauer des zuletzt gestarteten Crossfades (z. B. 600 ms bei Drop im Konzert-Profil). */
  get lastTransitionDur(): number {
    return this.transition?.dur ?? this.config.crossfadeMs
  }

  setPool(pool: string[]): void {
    if (pool.length === 0) return
    this.pool = pool
    if (!pool.includes(this.active)) {
      // Aktive Szene entfernt: gleich zur ersten Pool-Szene überblenden.
      this.transition = { from: this.active, to: pool[0], at: this.sceneStartedAt, dur: this.config.crossfadeMs }
      this.active = pool[0]
    }
  }

  /**
   * Songwechsel: Startszene deterministisch aus dem Song-Key wählen
   * (Hash), damit jeder Song frisch beginnt. Gleicher Key = kein Reset.
   */
  reset(songKey: string, nowMs: number): string {
    if (this.songKey === songKey && this.everStarted) return this.active
    this.songKey = songKey
    const pick = this.pool[hashString(songKey) % this.pool.length]
    this.active = pick
    this.sceneStartedAt = nowMs
    this.lastSwitchAt = nowMs
    this.transition = null
    this.everStarted = true
    this.lastPhraseIndex = null
    this.lastBarIndex = null
    this.phraseSwitches = []
    this.pendingRotationSince = null
    return pick
  }

  /** Crossfade-Fortschritt 0..1 oder null, wenn gerade kein Übergang läuft. */
  transitionProgress(nowMs: number): number | null {
    if (!this.transition) return null
    const p = (nowMs - this.transition.at) / Math.max(1, this.transition.dur)
    return Math.max(0, Math.min(1, p))
  }

  private categoryOf(key: string): string {
    return SCENE_CATEGORIES[key] ?? 'fractal'
  }

  private pickNext(energy: number): string {
    const calm = [
      'fractal:julia',
      'illuminati',
      'rorschach-ink',
      'gravitational-lens',
      'droste-cover-zoom',
      'typo-echo',
      'mix',
      'fractal:waves'
    ]
    const driven = [
      'figures',
      'mlg',
      'mix',
      'liquid-chrome-metaballs',
      'fft-terrain-flyover',
      'cover-tile-wave',
      'halftone-popart',
      'moire-interference',
      'fractal:kaleido'
    ]
    const preferred = energy < 0.22 ? calm : energy > 0.55 ? driven : null
    const idx = this.pool.indexOf(this.active)
    const currentCat = this.categoryOf(this.active)
    const scan = (requirePreferred: boolean, requireContrast: boolean): string | null => {
      for (let step = 1; step <= this.pool.length; step += 1) {
        const cand = this.pool[(idx + step) % this.pool.length]
        if (!cand || cand === this.active) continue
        if (requirePreferred && preferred && !preferred.includes(cand)) continue
        if (requireContrast && this.categoryOf(cand) === currentCat) continue
        return cand
      }
      return null
    }
    return (
      scan(true, true) ??
      scan(true, false) ??
      scan(false, true) ??
      this.pool[(idx + 1) % this.pool.length]
    )
  }

  /** Energischste Szene aus dem Pool (Mix vor Figuren) – für Drop-Wechsel. */
  private pickEnergetic(): string | null {
    return pickContrasting(
      ['mix', 'mlg', 'liquid-chrome-metaballs', 'fft-terrain-flyover', 'cover-tile-wave', 'figures', 'halftone-popart', 'fractal:kaleido'],
      this.active,
      this.pool,
      SCENE_CATEGORIES
    )
  }

  private pickCalm(): string | null {
    return pickContrasting(
      ['fractal:julia', 'illuminati', 'rorschach-ink', 'gravitational-lens', 'droste-cover-zoom', 'typo-echo', 'fractal:waves', 'mix'],
      this.active,
      this.pool,
      SCENE_CATEGORIES
    )
  }

  /**
   * Manueller Szenenwechsel durch die Regie (Host-Deck „Nächste Szene“):
   * überspringt die Mindest-Verweildauer und startet sofort den
   * Crossfade zur nächsten Pool-Szene. Gibt die neue Szene zurück.
   */
  forceNext(nowMs: number, energy = 0.5): string {
    this.everStarted = true
    this.pendingRotationSince = null
    if (this.pool.length < 2) return this.active
    // Laufenden Crossfade sofort als abgeschlossen betrachten.
    this.transition = null
    const next = this.pickNext(energy)
    this.transition = { from: this.active, to: next, at: nowMs, dur: this.config.crossfadeMs }
    this.active = next
    this.sceneStartedAt = nowMs
    this.lastSwitchAt = nowMs
    this.phraseSwitches.push(nowMs)
    return next
  }

  update(nowMs: number, energy: number, options: DirectorUpdateOptions = {}): DirectorDecision {
    this.everStarted = true
    if (this.transition) {
      if (nowMs - this.transition.at >= this.transition.dur) {
        this.transition = null
      } else {
        return { active: this.active, changedTo: null, transitioning: true }
      }
    }

    const dwellMs = nowMs - this.lastSwitchAt
    const sceneAgeMs = nowMs - this.sceneStartedAt
    if (this.pool.length < 2) {
      this.lastPhraseIndex = options.phraseIndex ?? this.lastPhraseIndex
      this.lastBarIndex = options.barIndex ?? this.lastBarIndex
      return { active: this.active, changedTo: null, transitioning: false }
    }

    // Phrasen-/Taktkopplung: Sobald die Engine Taktinformation liefert, sind
    // Szenenwechsel ausschließlich an Phrasengrenzen (nicht mitten in der
    // Phrase, nicht per Timer) erlaubt. Ohne Taktinfo bleibt der bisherige
    // zeitbasierte Fallback für reine UI-/Alt-Tests erhalten.
    const tempoKnown = options.phraseIndex !== undefined || options.barIndex !== undefined
    const phraseChanged =
      options.phraseIndex !== undefined &&
      this.lastPhraseIndex !== null &&
      options.phraseIndex !== this.lastPhraseIndex
    const barChanged =
      options.barIndex !== undefined &&
      this.lastBarIndex !== null &&
      options.barIndex !== this.lastBarIndex
    // Takt-/Phrasenindex wechselt nur an der jeweiligen Grenze; gleiche
    // Indizes (mitten in Takt/Phrase) erlauben nie einen Wechsel.
    const barBoundary = tempoKnown ? phraseChanged || barChanged : true
    if (options.phraseIndex !== undefined) this.lastPhraseIndex = options.phraseIndex
    if (options.barIndex !== undefined) this.lastBarIndex = options.barIndex

    const commitable = barBoundary

    // Techno-Drop: am echten Drop (an der Takt-/Phrasengrenze) auf die
    // energischste Szene mit kurzem Crossfade statt breitem 1,5-s-Blend.
    if (
      commitable &&
      options.concert &&
      (options.dropPulse ?? 0) > 0.55 &&
      dwellMs >= this.config.minDwellSec * 500
    ) {
      const next = this.pickEnergetic()
      if (next) {
        this.transition = { from: this.active, to: next, at: nowMs, dur: CONCERT_DROP_CROSSFADE_MS }
        this.active = next
        this.sceneStartedAt = nowMs
        this.lastSwitchAt = nowMs
        this.phraseSwitches.push(nowMs)
        return { active: next, changedTo: next, transitioning: true }
      }
    }

    if (dwellMs < this.config.minDwellSec * 1000) {
      return { active: this.active, changedTo: null, transitioning: false }
    }

    // Breakdown (ruhige Passage): bevorzugt ruhige Fraktal-Szene an der
    // nächsten Phrasengrenze, mit normalem Crossfade.
    if (commitable && (options.calm ?? 0) > 0.75) {
      const calmNext = this.pickCalm()
      if (calmNext && calmNext !== this.active) {
        this.transition = { from: this.active, to: calmNext, at: nowMs, dur: this.config.crossfadeMs }
        this.active = calmNext
        this.sceneStartedAt = nowMs
        this.lastSwitchAt = nowMs
        this.phraseSwitches.push(nowMs)
        return { active: calmNext, changedTo: calmNext, transitioning: true }
      }
    }

    // Timer nur als Fallback ohne Taktinfo; mit Taktinfo zählt der
    // Phrasenfortschritt als Rotationsuhr (deterministisch, nie mid-phrase).
    const rotationDue = tempoKnown
      ? commitable && sceneAgeMs >= this.config.minDwellSec * 1000
      : sceneAgeMs >= this.config.rotateSec * 1000
    if (tempoKnown && !commitable) {
      return { active: this.active, changedTo: null, transitioning: false }
    }
    if (!rotationDue) {
      return { active: this.active, changedTo: null, transitioning: false }
    }

    // BPM-Lock: reguläre (Timer-)Wechsel auf die nächste Downbeat-Grenze
    // planen – maximal ~2 Takte Wartezeit, danach Fallback-Wechsel.
    // Manuelle Wechsel (forceNext) und Drop-Cuts sind davon unberührt.
    const lockActive =
      options.bpmLocked === true && (options.phaseConfidence ?? 0) >= 0.5 && energy >= 0.08
    if (lockActive) {
      const downbeatNow = options.isDownbeat === true || options.barBeat === 0
      if (!downbeatNow) {
        if (this.pendingRotationSince === null) this.pendingRotationSince = nowMs
        const maxWaitMs =
          options.beatPeriodMs && options.beatPeriodMs > 0
            ? Math.max(1500, Math.min(9000, options.beatPeriodMs * 2))
            : 6000
        if (nowMs - this.pendingRotationSince < maxWaitMs) {
          return { active: this.active, changedTo: null, transitioning: false }
        }
      }
    }
    this.pendingRotationSince = null

    const next = this.pickNext(energy)
    this.transition = { from: this.active, to: next, at: nowMs, dur: this.config.crossfadeMs }
    this.active = next
    this.sceneStartedAt = nowMs
    this.lastSwitchAt = nowMs
    this.phraseSwitches.push(nowMs)
    return { active: next, changedTo: next, transitioning: true }
  }
}
