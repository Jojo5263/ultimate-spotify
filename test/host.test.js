import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  boundsOnAnyDisplay,
  isDisplayCommand,
  mergeTelemetry,
  pickHostDisplayIndex,
  sanitizeHostBounds,
  telemetryFromFrame,
  TelemetryThrottler,
  validateHostCommand
} from '../src/main/hostLogic.ts'
import { AutoDirector, AUTO_SCENES } from '../src/renderer/src/visuals/autoDirector.ts'

const DISPLAYS = [
  { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 1024 } }
]
const FALLBACK = { x: 100, y: 100, width: 1180, height: 760 }

describe('Host-Fenster: Display-Auswahl', () => {
  test('ein Monitor: einziges Display', () => {
    assert.equal(pickHostDisplayIndex([DISPLAYS[0]], 1, null), 0)
  })

  test('zwei Monitore: anderes Display als das TV-Display', () => {
    assert.equal(pickHostDisplayIndex(DISPLAYS, 1, null), 1)
    assert.equal(pickHostDisplayIndex(DISPLAYS, 2, null), 0)
  })

  test('explizites --host-display gewinnt', () => {
    assert.equal(pickHostDisplayIndex(DISPLAYS, 1, 0), 0)
    assert.equal(pickHostDisplayIndex(DISPLAYS, 1, 1), 1)
  })

  test('ungültiger Index fällt auf die Automatik zurück', () => {
    assert.equal(pickHostDisplayIndex(DISPLAYS, 1, 99), 1)
    assert.equal(pickHostDisplayIndex(DISPLAYS, 1, -1), 1)
    assert.equal(pickHostDisplayIndex(DISPLAYS, 1, Number.NaN), 1)
  })

  test('kein TV-Display bekannt: erstes Display', () => {
    assert.equal(pickHostDisplayIndex(DISPLAYS, null, null), 0)
  })
})

describe('Host-Fenster: Bounds-Prüfung', () => {
  test('Fenster auf angeschlossenem Monitor bleibt erhalten', () => {
    const saved = { x: 2000, y: 60, width: 1180, height: 760 }
    assert.equal(boundsOnAnyDisplay(saved, DISPLAYS), true)
    assert.deepEqual(sanitizeHostBounds(saved, DISPLAYS, FALLBACK), saved)
  })

  test('Fenster auf getrenntem Monitor wird verworfen', () => {
    const saved = { x: 5000, y: 5000, width: 1180, height: 760 }
    assert.equal(boundsOnAnyDisplay(saved, DISPLAYS), false)
    assert.deepEqual(sanitizeHostBounds(saved, DISPLAYS, FALLBACK), FALLBACK)
  })

  test('kaputte gespeicherte Bounds fallen auf den Fallback zurück', () => {
    assert.deepEqual(sanitizeHostBounds(null, DISPLAYS, FALLBACK), FALLBACK)
    assert.deepEqual(sanitizeHostBounds(undefined, DISPLAYS, FALLBACK), FALLBACK)
    assert.deepEqual(
      sanitizeHostBounds({ x: Number.NaN, y: 0, width: 800, height: 600 }, DISPLAYS, FALLBACK),
      FALLBACK
    )
  })
})

describe('Host-Fenster: HostCommand-Allowlist', () => {
  test('gültige Befehle werden akzeptiert', () => {
    assert.deepEqual(validateHostCommand({ type: 'set-screen', screen: 'karaoke' }), {
      ok: true,
      command: { type: 'set-screen', screen: 'karaoke' }
    })
    assert.equal(validateHostCommand({ type: 'nudge-half-beat' }).ok, true)
    assert.equal(validateHostCommand({ type: 'force-scene', scene: 'fractal:julia' }).ok, true)
    assert.equal(validateHostCommand({ type: 'banner-show', text: 'Pause!', durationSec: 15 }).ok, true)
    assert.equal(validateHostCommand({ type: 'fade-mute', muted: true }).ok, true)
  })

  test('Banner und Offsets werden geklemmt', () => {
    const banner = validateHostCommand({ type: 'banner-show', text: '  Hallo Welt  ', durationSec: 9999 })
    assert.equal(banner.ok, true)
    assert.equal(banner.command.text, 'Hallo Welt')
    assert.equal(banner.command.durationSec, 120)
    const offset = validateHostCommand({ type: 'lyrics-offset', scope: 'global', offsetMs: 12345.6 })
    assert.equal(offset.ok, true)
    assert.equal(offset.command.offsetMs, 3000)
  })

  test('Visual-Patch: nur erlaubte Felder, Werte geklemmt', () => {
    const ok = validateHostCommand({
      type: 'visual-settings',
      patch: { visualOffsetMs: 9999, visualSensitivity: 1.4, visualStyle: 'concert' }
    })
    assert.equal(ok.ok, true)
    assert.deepEqual(ok.command.patch, { visualOffsetMs: 500, visualSensitivity: 1.4, visualStyle: 'concert' })
  })

  test('ungültige Payloads werden abgewiesen', () => {
    const invalid = [
      null,
      'set-screen',
      [],
      {},
      { type: 'unknown-thing' },
      { type: 'set-screen', screen: 'nope' },
      { type: 'set-screen' },
      { type: 'force-scene', scene: 'BAD SCENE!!' },
      { type: 'force-scene', scene: 42 },
      { type: 'set-auto-scenes', scenes: 'figures' },
      { type: 'set-auto-scenes', scenes: ['figures', 7] },
      { type: 'visual-settings', patch: { evilKey: 1 } },
      { type: 'visual-settings', patch: { visualOffsetMs: 'fast' } },
      { type: 'visual-settings', patch: { visualStyle: 'laser' } },
      { type: 'visual-settings', patch: {} },
      { type: 'lyrics-offset', scope: 'global', offsetMs: 'x' },
      { type: 'lyrics-offset', scope: 'song', offsetMs: 10 },
      { type: 'fade-mute', muted: 'yes' },
      { type: 'banner-show', text: '   ', durationSec: 5 },
      { type: 'banner-show', text: 12, durationSec: 5 },
      // Keine Fake-Playback-Befehle in der Allowlist:
      { type: 'play-pause' },
      { type: 'skip-prev' }
    ]
    for (const payload of invalid) {
      const result = validateHostCommand(payload)
      assert.equal(result.ok, false, `Payload ${JSON.stringify(payload)} muss abgewiesen werden`)
    }
  })

  test('Routing: Display-Befehle vs. Main-Befehle (inkl. Banner/Nudge)', () => {
    assert.equal(isDisplayCommand({ type: 'nudge-half-beat' }), true)
    assert.equal(isDisplayCommand({ type: 'next-scene' }), true)
    assert.equal(isDisplayCommand({ type: 'set-screen', screen: 'auto' }), true)
    assert.equal(isDisplayCommand({ type: 'banner-show', text: 'x', durationSec: 5 }), false)
    assert.equal(isDisplayCommand({ type: 'host-skip' }), false)
    assert.equal(isDisplayCommand({ type: 'force-scene', scene: 'figures' }), false)
  })
})

describe('Host-Fenster: Telemetrie-Drosselung', () => {
  test('Throttler lässt nur alle ~80 ms durch', () => {
    const throttler = new TelemetryThrottler(80)
    assert.equal(throttler.shouldEmit(1000), true)
    assert.equal(throttler.shouldEmit(1040), false)
    assert.equal(throttler.shouldEmit(1079), false)
    assert.equal(throttler.shouldEmit(1080), true)
    throttler.reset()
    assert.equal(throttler.shouldEmit(1081), true)
  })

  test('telemetryFromFrame baut kompakte Telemetrie ohne Bänder', () => {
    const telemetry = telemetryFromFrame({
      bands: [0.1, 0.2],
      rms: 0.42,
      peak: 0.99,
      clipped: true,
      kick: 0.8,
      snare: 0.05,
      hat: 0.5,
      source: 'pipewire'
    })
    assert.equal(telemetry.source, 'pipewire')
    assert.equal(telemetry.inputRms, 0.42)
    assert.equal(telemetry.inputClipped, true)
    assert.equal(telemetry.kick, true)
    assert.equal(telemetry.snare, false)
    assert.equal('bands' in telemetry, false)
  })

  test('mergeTelemetry: frische Engine-Daten gewinnen, alte verfallen', () => {
    const frame = telemetryFromFrame({
      bands: [],
      rms: 0.1,
      peak: 0.2,
      kick: 0.9,
      snare: 0,
      hat: 0,
      source: 'wasapi-loopback'
    })
    const merged = mergeTelemetry(frame, { bpm: 128, bpmConfidence: 0.9, songState: 'drop', hold: true }, 1000, 1200)
    assert.equal(merged.bpm, 128)
    assert.equal(merged.songState, 'drop')
    assert.equal(merged.hold, true)
    assert.equal(merged.source, 'wasapi-loopback')

    const stale = mergeTelemetry(frame, { bpm: 128, songState: 'drop' }, 1000, 10000)
    assert.equal(stale.bpm, null)
    assert.equal(stale.songState, null)
    assert.equal(stale.hold, false)
    assert.equal(stale.kick, true)
  })

  test('ohne Host-Fenster keine Telemetrie-Weitergabe (Throttler bei geschlossenem Fenster)', () => {
    // Der Main-Prozess ruft shouldEmit nur auf, wenn das Host-Fenster
    // offen ist (hostManager.isOpen-Guard) – hier wird die Zusammensetzung
    // mit Idle-Telemetrie geprüft, die bei geschlossenem Deck anfällt.
    const merged = mergeTelemetry(null, null, null, 5000)
    assert.equal(merged.source, 'ambient')
    assert.equal(merged.bpm, null)
    assert.equal(merged.kick, false)
  })
})

describe('Host-Fenster: AutoDirector.forceNext (Nächste Szene)', () => {
  test('wechselt sofort zur nächsten Pool-Szene', () => {
    const director = new AutoDirector({ rotateSec: 45, minDwellSec: 12, crossfadeMs: 1000 })
    const start = director.reset('song-1', 0)
    const next = director.forceNext(1000)
    assert.notEqual(next, start)
    assert.ok(AUTO_SCENES.includes(next))
    assert.equal(director.current, next)
    assert.equal(director.update(1100, 0.5).transitioning, true)
  })

  test('Pool mit einer Szene bleibt stabil', () => {
    const director = new AutoDirector({}, ['figures'])
    director.reset('song-1', 0)
    assert.equal(director.forceNext(1000), 'figures')
  })
})
