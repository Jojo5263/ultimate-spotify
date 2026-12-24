import type {
  AudioSourceKind,
  DisplayTelemetryReport,
  HostCommand,
  HostTelemetry,
  Settings,
  TvScreenMode,
  VisualizerFrame
} from '../shared/types'

/**
 * Reine Logik des Host-Steuerfensters (DJ-Deck): Display-Auswahl,
 * Fenster-Bounds, HostCommand-Allowlist und Telemetrie-Drosselung.
 * Bewusst ohne Electron-Import, damit die Funktionen im Node-Tests
 * (test/host.test.js) direkt importiert werden können – der
 * Fenster-Manager selbst lebt in hostWindow.ts.
 */

// ---------------------------------------------------------------------------
// Display-Auswahl
// ---------------------------------------------------------------------------

export type DisplayLike = {
  id: number
  bounds: { x: number; y: number; width: number; height: number }
}

export type WindowBoundsLike = { x: number; y: number; width: number; height: number }

/**
 * Index des Displays fürs Host-Fenster in `displays` bestimmen:
 * explizit per --host-display gewähltes Display zuerst, sonst bei
 * >= 2 Displays das erste Display, das NICHT das TV-Display ist,
 * sonst das erste (bzw. einzige) Display.
 */
export function pickHostDisplayIndex(
  displays: DisplayLike[],
  tvDisplayId: number | null,
  requestedIndex: number | null
): number {
  if (displays.length === 0) return 0
  if (
    requestedIndex !== null &&
    Number.isFinite(requestedIndex) &&
    requestedIndex >= 0 &&
    requestedIndex < displays.length
  ) {
    return Math.floor(requestedIndex)
  }
  if (displays.length >= 2 && tvDisplayId !== null) {
    const other = displays.findIndex((d) => d.id !== tvDisplayId)
    if (other >= 0) return other
  }
  return 0
}

/** Liegt der Fenster-Mittelpunkt auf einem der Displays? (Sonst „verschwunden“.) */
export function boundsOnAnyDisplay(bounds: WindowBoundsLike, displays: DisplayLike[]): boolean {
  if (!bounds || displays.length === 0) return false
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every((n) => Number.isFinite(n))) return false
  if (bounds.width <= 0 || bounds.height <= 0) return false
  const cx = bounds.x + bounds.width / 2
  const cy = bounds.y + bounds.height / 2
  return displays.some(
    (d) => cx >= d.bounds.x && cx < d.bounds.x + d.bounds.width && cy >= d.bounds.y && cy < d.bounds.y + d.bounds.height
  )
}

/**
 * Gespeicherte Fenster-Bounds gegen die aktuellen Displays prüfen.
 * Nur behalten, wenn das Fenster auf einem angeschlossenen Monitor
 * landet – sonst (z. B. Monitor abgezogen) greift der Fallback.
 */
export function sanitizeHostBounds(
  saved: WindowBoundsLike | null | undefined,
  displays: DisplayLike[],
  fallback: WindowBoundsLike
): WindowBoundsLike {
  if (saved && boundsOnAnyDisplay(saved, displays)) {
    return {
      x: Math.round(saved.x),
      y: Math.round(saved.y),
      width: Math.max(320, Math.round(saved.width)),
      height: Math.max(240, Math.round(saved.height))
    }
  }
  return fallback
}

// ---------------------------------------------------------------------------
// HostCommand-Allowlist
// ---------------------------------------------------------------------------

const SCENE_KEY_PATTERN = /^[a-z][a-z0-9:\-]*$/
const TV_SCREEN_MODES: TvScreenMode[] = ['auto', 'now-playing', 'idle-qr', 'karaoke']

export const VISUAL_PATCH_KEYS = [
  'visualOffsetMs',
  'visualSensitivity',
  'visualFixedBpm',
  'visualIntensity',
  'visualSpeed',
  'visualPunch',
  'visualBassGain',
  'visualMidGain',
  'visualHighGain',
  'visualDim',
  'visualStyle',
  'visualQuality'
] as const

const NUMERIC_PATCH_RANGES: Partial<Record<(typeof VISUAL_PATCH_KEYS)[number], [number, number]>> = {
  visualOffsetMs: [-500, 500],
  visualSensitivity: [0.5, 2],
  visualFixedBpm: [0, 180],
  visualIntensity: [0, 2.5],
  visualSpeed: [0.5, 2],
  visualPunch: [0, 4],
  visualBassGain: [0, 2],
  visualMidGain: [0, 2],
  visualHighGain: [0, 2],
  visualDim: [0, 80]
}

function clampToRange(value: number, range: [number, number]): number {
  return Math.max(range[0], Math.min(range[1], value))
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validSceneKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 && SCENE_KEY_PATTERN.test(value)
}

function validateVisualPatch(raw: unknown): Partial<Settings> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(VISUAL_PATCH_KEYS as readonly string[]).includes(key)) return null
    if (key === 'visualStyle') {
      if (value !== 'balanced' && value !== 'concert') return null
      patch[key] = value
    } else if (key === 'visualQuality') {
      if (value !== 'auto' && value !== 'low' && value !== 'medium' && value !== 'high') return null
      patch[key] = value
    } else {
      if (!isFiniteNumber(value)) return null
      const range = NUMERIC_PATCH_RANGES[key as (typeof VISUAL_PATCH_KEYS)[number]]
      patch[key] = range ? clampToRange(value, range) : value
    }
  }
  return patch as Partial<Settings>
}

export type HostCommandValidation =
  | { ok: true; command: HostCommand }
  | { ok: false; error: string }

/**
 * Untrusted Host-Payload (vom Renderer) gegen die Allowlist prüfen.
 * Unbekannte Befehle/Felder, falsche Typen oder ungültige Enum-/Szenen-
 * Werte werden abgewiesen; numerische Werte werden auf die bekannten
 * UI-Grenzwerte geklemmt.
 */
export function validateHostCommand(raw: unknown): HostCommandValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'invalid-command' }
  }
  const cmd = raw as Record<string, unknown>
  const type = cmd.type
  if (typeof type !== 'string') return { ok: false, error: 'invalid-command' }

  switch (type) {
    case 'set-screen': {
      const screen = cmd.screen
      if (typeof screen !== 'string' || !(TV_SCREEN_MODES as string[]).includes(screen)) {
        return { ok: false, error: 'invalid-screen' }
      }
      return { ok: true, command: { type, screen: screen as TvScreenMode } }
    }
    case 'toggle-karaoke':
    case 'auto-director':
    case 'next-scene':
    case 'nudge-half-beat':
    case 'drop-flash':
    case 'lyrics-retry':
    case 'banner-hide':
    case 'toggle-tv-fullscreen':
    case 'close-tv-settings':
      return { ok: true, command: { type } as HostCommand }
    case 'force-scene': {
      if (!validSceneKey(cmd.scene)) return { ok: false, error: 'invalid-scene' }
      return { ok: true, command: { type, scene: cmd.scene } }
    }
    case 'set-auto-scenes': {
      const scenes = cmd.scenes
      if (!Array.isArray(scenes) || scenes.length > 64 || !scenes.every(validSceneKey)) {
        return { ok: false, error: 'invalid-scenes' }
      }
      return { ok: true, command: { type, scenes: [...new Set(scenes)] } }
    }
    case 'visual-settings': {
      const patch = validateVisualPatch(cmd.patch)
      if (!patch || Object.keys(patch).length === 0) return { ok: false, error: 'invalid-patch' }
      return { ok: true, command: { type, patch } }
    }
    case 'lyrics-offset': {
      if (cmd.scope !== 'global' && cmd.scope !== 'track') return { ok: false, error: 'invalid-scope' }
      if (!isFiniteNumber(cmd.offsetMs)) return { ok: false, error: 'invalid-offset' }
      return {
        ok: true,
        command: { type, scope: cmd.scope, offsetMs: Math.round(clampToRange(cmd.offsetMs, [-3000, 3000])) }
      }
    }
    case 'host-skip':
      return { ok: true, command: { type } }
    case 'fade-mute': {
      if (typeof cmd.muted !== 'boolean') return { ok: false, error: 'invalid-muted' }
      return { ok: true, command: { type, muted: cmd.muted } }
    }
    case 'banner-show': {
      if (typeof cmd.text !== 'string') return { ok: false, error: 'invalid-text' }
      const text = cmd.text.trim().slice(0, 200)
      if (!text) return { ok: false, error: 'invalid-text' }
      const durationSec = isFiniteNumber(cmd.durationSec) ? clampToRange(cmd.durationSec, [1, 120]) : 10
      return { ok: true, command: { type, text, durationSec: Math.round(durationSec) } }
    }
    default:
      return { ok: false, error: 'unknown-command' }
  }
}

/**
 * Befehle, die der TV-Renderer selbst ausführen muss (lokale Engine/
 * Overlay-Zustände), werden vom Main-Prozess ans Display-Fenster
 * weitergereicht. Alles andere erledigt der Main-Prozess direkt
 * (Settings, Skip-Guard, Fade, Banner-Verwaltung …).
 */
export const DISPLAY_FORWARDED_COMMANDS = new Set([
  'set-screen',
  'toggle-karaoke',
  'next-scene',
  'nudge-half-beat',
  'drop-flash',
  'lyrics-retry',
  'close-tv-settings'
])

export function isDisplayCommand(cmd: HostCommand): boolean {
  return DISPLAY_FORWARDED_COMMANDS.has(cmd.type)
}

// ---------------------------------------------------------------------------
// Telemetrie (gedrosselt, nur bei offenem Host-Fenster)
// ---------------------------------------------------------------------------

/** Standard-Telemetrie, wenn noch keine Audio-Frames vorliegen. */
export const IDLE_TELEMETRY: HostTelemetry = {
  source: 'ambient',
  bpm: null,
  bpmConfidence: 0,
  inputRms: 0,
  inputPeak: 0,
  inputClipped: false,
  kick: false,
  snare: false,
  hat: false,
  hold: false,
  songState: null
}

/**
 * Einfache Zeit-Drossel: liefert höchstens alle `minIntervalMs`
 * true zurück (erste Abfrage immer). Der Main-Prozess nutzt sie,
 * um Host-Snapshots mit Live-Telemetrie auf ~12 Hz zu begrenzen.
 */
export class TelemetryThrottler {
  private lastEmitAt = -Infinity
  private readonly minIntervalMs: number

  constructor(minIntervalMs = 80) {
    this.minIntervalMs = Math.max(0, minIntervalMs)
  }

  shouldEmit(nowMs: number): boolean {
    if (nowMs - this.lastEmitAt >= this.minIntervalMs) {
      this.lastEmitAt = nowMs
      return true
    }
    return false
  }

  reset(): void {
    this.lastEmitAt = -Infinity
  }
}

function sourceFromFrame(source: VisualizerFrame['source']): AudioSourceKind {
  if (source === 'pipewire') return 'pipewire'
  if (source === 'wasapi-loopback') return 'wasapi-loopback'
  return 'ambient'
}

/** Kompakte Telemetrie aus einem Visualizer-Frame des Main-Prozesses ableiten. */
export function telemetryFromFrame(frame: VisualizerFrame): HostTelemetry {
  const level = (v: number | undefined): boolean => typeof v === 'number' && v > 0.25
  return {
    source: sourceFromFrame(frame.source),
    bpm: null,
    bpmConfidence: 0,
    inputRms: frame.rms ?? 0,
    inputPeak: frame.peak ?? 0,
    inputClipped: frame.clipped ?? false,
    kick: level(frame.kick),
    snare: level(frame.snare),
    hat: level(frame.hat),
    hold: false,
    songState: null
  }
}

/** Maximalalter der Engine-Telemetrie aus dem TV-Renderer, bevor Felder verfallen. */
export const ENGINE_TELEMETRY_MAX_AGE_MS = 2500

/**
 * Frame-Telemetrie (Main) mit frischer Engine-Telemetrie (TV-Renderer:
 * BPM, Song-State, Hold, Onset-Booleans) zu einem Snapshot verschmelzen.
 * Veraltete Engine-Felder werden verworfen (VisualStage nicht gemountet).
 */
export function mergeTelemetry(
  frameTelemetry: HostTelemetry | null,
  engineReport: DisplayTelemetryReport | null,
  engineReportAtMs: number | null,
  nowMs: number
): HostTelemetry {
  const base: HostTelemetry = { ...IDLE_TELEMETRY, ...(frameTelemetry ?? {}) }
  const fresh =
    engineReport !== null &&
    engineReportAtMs !== null &&
    nowMs - engineReportAtMs <= ENGINE_TELEMETRY_MAX_AGE_MS
  if (!fresh || !engineReport) {
    // Ohne frische Engine-Daten bleiben BPM/Song-State/Hold ehrlich leer.
    return { ...base, bpm: null, bpmConfidence: 0, songState: null, hold: false }
  }
  return {
    ...base,
    source: engineReport.source ?? base.source,
    bpm: engineReport.bpm ?? null,
    bpmConfidence: engineReport.bpmConfidence ?? 0,
    inputRms: engineReport.inputRms ?? base.inputRms,
    inputPeak: engineReport.inputPeak ?? base.inputPeak,
    inputClipped: engineReport.inputClipped ?? base.inputClipped,
    kick: engineReport.kick ?? base.kick,
    snare: engineReport.snare ?? base.snare,
    hat: engineReport.hat ?? base.hat,
    hold: engineReport.hold ?? false,
    songState: engineReport.songState ?? null
  }
}
