import type { BpmGridStrength, Settings } from '@shared/types'

/**
 * Zentrale Klemm-/Grenzwerte der Karaoke-Visuals. Eine Stelle, damit
 * Einstellungen, Quick-Toggle und Sync-Engine dieselben Limits nutzen.
 */

export const MAX_DEVICE_PIXEL_RATIO = 2
export const MAX_FIGURES_LIMIT = 12
export const VISUAL_OFFSET_LIMIT_MS = 500
export const VISUAL_DIM_LIMIT = 80

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

export function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || Number.isNaN(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

/** Reaktionsstärke 0..2.5 (Standard 1). */
export function clampVisualIntensity(value: number | undefined): number {
  return clampNumber(value, 0, 2.5, 1)
}

/** Sync-Offset -500..+500 ms (Standard 0). */
export function clampVisualOffsetMs(value: number | undefined): number {
  return Math.round(clampNumber(value, -VISUAL_OFFSET_LIMIT_MS, VISUAL_OFFSET_LIMIT_MS, 0))
}

/** Abdunklung hinter dem Text 0..80 % (Standard 45). */
export function clampVisualDim(value: number | undefined): number {
  return Math.round(clampNumber(value, 0, VISUAL_DIM_LIMIT, 45))
}

/** Maximal gleichzeitige Figuren 1..12 (Standard 8). */
export function clampMaxFigures(value: number | undefined): number {
  return Math.round(clampNumber(value, 1, MAX_FIGURES_LIMIT, 8))
}

/** Skalierung einer Einzelfigur 0.3..2 (Standard 1). */
export function clampFigureScale(value: number | undefined): number {
  return clampNumber(value, 0.3, 2, 1)
}

/** Sprungstärke einer Einzelfigur 0..2 (Standard 1). */
export function clampJumpStrength(value: number | undefined): number {
  return clampNumber(value, 0, 2, 1)
}

/**
 * Effektive Intensität am Rad: Flash-Schutz begrenzt die Dynamik hart,
 * Reduced Motion drosselt sie zusätzlich. (Reine Funktion, testbar.)
 */
export function effectiveIntensity(settings: Pick<Settings, 'visualIntensity' | 'visualGentle' | 'visualReducedMotion' | 'visualStyle'> | null | undefined): number {
  let v = clampVisualIntensity(settings?.visualIntensity)
  if (settings?.visualReducedMotion) {
    // Reduced Motion überschreibt jedes Profil – auch Techno-Konzert.
    return Math.min(v, 0.45)
  }
  if (settings?.visualStyle === 'concert') {
    // Wirklich flashy: Sanfte-Deckel entfällt, Intensität wird angehoben.
    return Math.min(3.5, v * 1.45)
  }
  if (settings?.visualGentle !== false) v = Math.min(v, 1.6)
  return v
}

/**
 * Dynamik-Limit für Beat-Impulse/Helligkeit (Flash-Schutz).
 * Techno-Konzert hebt den Deckel bewusst auf (>1 = harte, gesättigte Pulse);
 * Reduced Motion bleibt davon ausgenommen.
 */
export function gentlePulseCap(settings: Pick<Settings, 'visualGentle' | 'visualReducedMotion' | 'visualStyle'> | null | undefined): number {
  if (settings?.visualReducedMotion) return 0.25
  if (settings?.visualStyle === 'concert') return 2.4
  if (settings?.visualGentle !== false) return 1.0
  return 1.6
}

/** Ist das Techno-Konzert-Profil aktiv (Reduced Motion hat Vorrang)? */
export function isConcertProfile(settings: Pick<Settings, 'visualStyle' | 'visualReducedMotion'> | null | undefined): boolean {
  return settings?.visualStyle === 'concert' && !settings?.visualReducedMotion
}

/** Taktteilung auf die erlaubten Stufen 1/2/4 klemmen (Standard 1). */
export function clampBeatDivision(value: number | undefined): number {
  if (value === 2 || value === 4) return value
  if (typeof value === 'number' && value > 3) return 4
  if (typeof value === 'number' && value > 1.5) return 2
  return 1
}

/** Globale Animations-Geschwindigkeit 0.5–2 (Standard 1). */
export function clampVisualSpeed(value: number | undefined): number {
  return clampNumber(value, 0.5, 2, 1)
}

/** Onset-Empfindlichkeit 0.5–2 (Standard 1). */
export function clampVisualSensitivity(value: number | undefined): number {
  return clampNumber(value, 0.5, 2, 1)
}

/** Beat-Wucht 0–4 (Standard 1) – keine harte Obergrenze mehr im üblichen Bereich. */
export function clampVisualPunch(value: number | undefined): number {
  return clampNumber(value, 0, 4, 1)
}

/** Reaktionen pro Beat 0.25–4 (Standard 1 = jeder Beat). */
export function clampReactionsPerBeat(value: number | undefined): number {
  return clampNumber(value, 0.25, 4, 1)
}

/** Band-Verstärkung (Bass/Mitten/Höhen) 0–2 (Standard 1). */
export function clampBandGain(value: number | undefined): number {
  return clampNumber(value, 0, 2, 1)
}

/** Deckkraft des Typo-Echo-Overlays 0..1 (Standard 0.35). */
export function clampTypoEchoOpacity(value: number | undefined): number {
  return clampNumber(value, 0, 1, 0.35)
}

/** Stärke des Halftone-Post-Passes 0..1 (Standard 0.5). */
export function clampHalftoneStrength(value: number | undefined): number {
  return clampNumber(value, 0, 1, 0.5)
}

/** Festes Tempo: 0 = Auto, sonst 60–180 BPM geklemmt (UI-Slider: 80–160). */
export function clampFixedBpm(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value) || value <= 0) return 0
  return Math.round(clampNumber(value, 60, 180, 0))
}

/** BPM-Grid-Treue gültig machen (Standard 'balanced', alte settings.json-kompatibel). */
export function clampBpmGridStrength(value: unknown): BpmGridStrength {
  return value === 'subtle' || value === 'strict' ? value : 'balanced'
}

/** Rang der Grid-Treue (subtle < balanced < strict) für Mindest-Stufen-Vergleiche. */
export function bpmGridStrengthRank(value: unknown): number {
  const mode = clampBpmGridStrength(value)
  return mode === 'strict' ? 2 : mode === 'balanced' ? 1 : 0
}

/** Laser-Stärke 0–2 (Standard 1). */
export function clampBeamScale(value: number | undefined): number {
  return clampNumber(value, 0, 2, 1)
}

/** Globale Figuren-Sprungstärke 0–2 (Standard 1). */
export function clampJumpScale(value: number | undefined): number {
  return clampNumber(value, 0, 2, 1)
}

/** Reaktion auf gehaltene Töne 0–1 (Standard 1 = voll, 0 = aus). */
export function clampVisualHoldScale(value: number | undefined): number {
  return clampNumber(value, 0, 1, 1)
}

/**
 * Party-Preset „maximales Gefühl“ (per Button in den Einstellungen
 * jederzeit wiederherstellbar): Konzert-Profil mit angehobenen
 * Puls-Deckeln, exakt 1 Reaktion pro Beat bei Auto-Tempo (der
 * Hybrid-Schätzer hält das Tempo), leicht erhöhte Empfindlichkeit,
 * Wucht und Bass für klare Kick-Treffer, Höhen etwas gedämpft gegen
 * Hat-Flackern. Den Sync-Offset danach an die Wiedergabekette
 * anpassen (Bluetooth/TV s. Slider-Hinweis) – das ist der Regler,
 * der über „fühlt sich richtig an“ vs. „daneben“ entscheidet.
 */
export const RECOMMENDED_VISUAL_SETTINGS: Partial<Settings> = {
  visualMode: 'auto',
  visualStyle: 'concert',
  visualFormation: 'stage',
  visualIntensity: 1,
  visualOffsetMs: 0,
  visualDim: 40,
  visualGentle: true,
  visualReactionsPerBeat: 1,
  visualSpeed: 1,
  visualSensitivity: 1.25,
  visualPunch: 1.35,
  visualBassGain: 1.3,
  visualMidGain: 1,
  visualHighGain: 0.85,
  visualFixedBpm: 0,
  visualBeamScale: 1,
  visualJumpScale: 1,
  visualHoldScale: 1,
  visualQuality: 'auto',
  visualMaxFigures: 8,
  visualColorSource: 'cover'
}

/**
 * Techno-Preset: die mit Sync-Debug/Testlabor abgestimmten Werte
 * (Snapshot der aktuellen Einstellung) – Konzert-Profil mit
 * Figuren-Modus, 4 Reaktionen pro Beat (16tel-Feeling, durch das
 * Confidence-Gate geschützt), neutraler Wucht/Empfindlichkeit und
 * dem persönlich kalibrierten Sync-Offset der Wiedergabekette.
 * Persönliche Umgebung (Figuren-Set, Szenen-Pool, Sync-Debug,
 * Lyrics-Versatz) bleibt unangetastet.
 */
export const TECHNO_VISUAL_SETTINGS: Partial<Settings> = {
  visualMode: 'figures',
  visualStyle: 'concert',
  visualFormation: 'stage',
  visualIntensity: 1,
  visualOffsetMs: -110,
  visualDim: 40,
  visualGentle: true,
  visualReactionsPerBeat: 4,
  visualSpeed: 1,
  visualSensitivity: 1.2,
  visualPunch: 1,
  visualBassGain: 1,
  visualMidGain: 1,
  visualHighGain: 1,
  visualFixedBpm: 0,
  visualBeamScale: 1,
  visualJumpScale: 1,
  visualHoldScale: 1,
  visualQuality: 'auto',
  visualMaxFigures: 8,
  visualColorSource: 'cover'
}

/**
 * Wohnzimmer-Preset „ruhig & lesbar“: ausgewogenes Profil mit
 * Flash-Schutz-Deckel, sanftere Wucht/Intensität und stärkerer
 * Abdunklung hinter dem Karaoke-Text. Tempo/Offset wie beim
 * Party-Preset (Auto-Tempo, Offset an die Kette anpassen).
 */
export const CALM_VISUAL_SETTINGS: Partial<Settings> = {
  visualMode: 'auto',
  visualStyle: 'balanced',
  visualFormation: 'stage',
  visualIntensity: 0.9,
  visualOffsetMs: 0,
  visualDim: 50,
  visualGentle: true,
  visualReactionsPerBeat: 1,
  visualSpeed: 1,
  visualSensitivity: 1.15,
  visualPunch: 1.05,
  visualBassGain: 1.15,
  visualMidGain: 1,
  visualHighGain: 0.9,
  visualFixedBpm: 0,
  visualBeamScale: 1,
  visualJumpScale: 1,
  visualHoldScale: 1,
  visualQuality: 'auto',
  visualMaxFigures: 8,
  visualColorSource: 'cover'
}

/** Zusätzliche Abdunklung für Lyrics-Kontrast im Konzert-Profil (Prozentpunkte). */
export function concertDimBonus(settings: Pick<Settings, 'visualStyle' | 'visualReducedMotion'> | null | undefined): number {
  return isConcertProfile(settings) ? 12 : 0
}
