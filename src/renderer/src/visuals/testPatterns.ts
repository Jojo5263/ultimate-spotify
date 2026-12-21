/**
 * Synthetische Test-Muster für das Visual-Testlabor im Sync-Debug-
 * Overlay: definiert, WELCHE Schläge (Kick/Snare/Hat) wann feuern,
 * und baut daraus Frames wie eine echte Quelle (24 Bänder +
 * dedizierte Kick-/Snare-/Hat-Hüllkurven). Rein und unit-testbar –
 * die Engine-Kette (Onset-Erkennung, BPM-Schätzer, Clock) läuft
 * unverändert darüber, damit sich Empfindlichkeit,
 * Refractory-Verhalten und Tempo-Erkennung an bekannten Signalen
 * feinjustieren lassen ("Kick+Snare gleichzeitig" muss z. B. exakt
 * gleiche Kick-/Snare-Zähler liefern).
 */

export type TestPatternId =
  | 'kick'
  | 'kick-snare'
  | 'kick-hat'
  | 'all'
  | 'double-kick'
  | 'salve'
  | 'tempo-loop'

export interface TestPatternEvent {
  /** Offset innerhalb des Zyklus in ms. */
  atMs: number
  kick: boolean
  snare: boolean
  hat: boolean
}

export interface TestPatternOption {
  id: TestPatternId
  label: string
}

export const TEST_PATTERN_OPTIONS: TestPatternOption[] = [
  { id: 'kick', label: 'Nur Kick' },
  { id: 'kick-snare', label: 'Kick+Snare' },
  { id: 'kick-hat', label: 'Kick+HiHat' },
  { id: 'all', label: 'Alles gleichz.' },
  { id: 'double-kick', label: 'Doppel-Kick' },
  { id: 'salve', label: 'Kick-Salve' },
  { id: 'tempo-loop', label: 'Tempo-Schleife' }
]

export interface TestPatternCycle {
  cycleMs: number
  events: TestPatternEvent[]
}

const ev = (atMs: number, flags: Partial<Omit<TestPatternEvent, 'atMs'>>): TestPatternEvent => ({
  atMs,
  kick: false,
  snare: false,
  hat: false,
  ...flags
})

/** Zeitplan eines Musters: Ereignisse je Zyklus + Zyklusdauer. */
export function testPatternCycle(pattern: TestPatternId, bpm: number): TestPatternCycle {
  const period = 60000 / Math.max(40, Math.min(240, bpm))
  switch (pattern) {
    case 'kick':
      return { cycleMs: Math.max(period, 800), events: [ev(0, { kick: true })] }
    case 'kick-snare':
      return { cycleMs: Math.max(period, 800), events: [ev(0, { kick: true, snare: true })] }
    case 'kick-hat':
      return { cycleMs: Math.max(period, 800), events: [ev(0, { kick: true, hat: true })] }
    case 'all':
      return {
        cycleMs: Math.max(period, 800),
        events: [ev(0, { kick: true, snare: true, hat: true })]
      }
    case 'double-kick':
      // Zwei Kicks 250 ms auseinander, dann Pause bis zum Zyklusende:
      // prüft Refractory-Verhalten und Tempo-Fehldeutung (Doppelzeit).
      return {
        cycleMs: Math.max(2000, period * 4),
        events: [ev(0, { kick: true }), ev(250, { kick: true })]
      }
    case 'salve':
      // Vier Kicks je 125 ms (16tel bei 120 BPM), dann Pause.
      return {
        cycleMs: Math.max(2000, period * 4),
        events: [0, 125, 250, 375].map((atMs) => ev(atMs, { kick: true }))
      }
    case 'tempo-loop':
      // Vier Kicks im Beat-Raster des gewählten Tempos (prüft den
      // BPM-Schätzer inkl. Confidence live im Debug-Overlay).
      return {
        cycleMs: period * 4,
        events: [0, 1, 2, 3].map((i) => ev(i * period, { kick: true }))
      }
  }
}

/** Soll-Zähler eines Zyklus (wie viele Schläge das Muster auslösen soll). */
export function cycleExpectedCounts(events: TestPatternEvent[]): { kick: number; snare: number; hat: number } {
  const counts = { kick: 0, snare: 0, hat: 0 }
  for (const e of events) {
    if (e.kick) counts.kick += 1
    if (e.snare) counts.snare += 1
    if (e.hat) counts.hat += 1
  }
  return counts
}

export interface TestFrameFlags {
  kick: boolean
  snare: boolean
  hat: boolean
}

export interface TestFrame {
  bands: number[]
  rms: number
  kickLevel: number
  snareEnv: number
  hatEnv: number
}

const LOW = { sub: 0.03, bass: 0.04, mid: 0.05, high: 0.04 }
const KICK_SHAPE = { sub: 0.9, bass: 0.95, mid: 0.04, high: 0.02 }
const SNARE_SHAPE = { sub: 0.05, bass: 0.06, mid: 0.95, high: 0.12 }
const HAT_SHAPE = { sub: 0.04, bass: 0.05, mid: 0.08, high: 0.88 }

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))

/**
 * Baut einen synthetischen Frame aus den aktiven Schlägen.
 * Amplitude skaliert Pegel/Hüllkurven (weich ↔ hart, um die
 * Empfindlichkeits-Schwelle zu finden). Band-Formen entsprechen
 * typischen Spektren, damit auch der Band-Fallback der Erkennung
 * realistisch mitläuft.
 */
export function testFrameAt(flags: TestFrameFlags, amplitude: number): TestFrame {
  const amp = Math.max(0.05, Math.min(1.5, amplitude))
  const shapes: Array<typeof LOW> = []
  if (flags.kick) shapes.push(KICK_SHAPE)
  if (flags.snare) shapes.push(SNARE_SHAPE)
  if (flags.hat) shapes.push(HAT_SHAPE)
  const mix = (key: keyof typeof LOW): number => {
    let v = LOW[key]
    for (const shape of shapes) {
      v = Math.max(v, LOW[key] + (shape[key] - LOW[key]) * amp)
    }
    return clamp01(v)
  }
  const anyHit = flags.kick || flags.snare || flags.hat
  return {
    bands: (() => {
      const sub = mix('sub')
      const bass = mix('bass')
      const mid = mix('mid')
      const high = mix('high')
      const bands = new Array(24).fill(0)
      for (let i = 0; i < 5; i += 1) bands[i] = Math.max(sub, bass)
      for (let i = 5; i < 8; i += 1) bands[i] = bass
      for (let i = 8; i < 18; i += 1) bands[i] = mid
      for (let i = 18; i < 24; i += 1) bands[i] = high
      return bands
    })(),
    rms: anyHit ? clamp01(0.05 + 0.4 * amp) : 0.05,
    kickLevel: flags.kick ? clamp01(0.85 * amp) : 0.02,
    snareEnv: flags.snare ? clamp01(0.9 * amp) : 0,
    hatEnv: flags.hat ? clamp01(0.9 * amp) : 0
  }
}

/** Pulsbreite eines synthetischen Schlags in ms (wenige Frames sichtbar). */
export const TEST_PULSE_MS = 40
