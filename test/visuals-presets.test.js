import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CALM_VISUAL_SETTINGS,
  RECOMMENDED_VISUAL_SETTINGS,
  TECHNO_VISUAL_SETTINGS,
  clampBandGain,
  clampFixedBpm,
  clampReactionsPerBeat,
  clampVisualDim,
  clampVisualIntensity,
  clampVisualOffsetMs,
  clampVisualPunch,
  clampVisualSensitivity,
  clampVisualSpeed,
  effectiveIntensity,
  gentlePulseCap
} from '../src/renderer/src/visuals/config.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const settingsOverlay = readFileSync(join(root, 'src/renderer/src/screens/SettingsOverlay.tsx'), 'utf8')

function assertClampStable(preset, label) {
  assert.equal(clampReactionsPerBeat(preset.visualReactionsPerBeat), preset.visualReactionsPerBeat, label)
  assert.equal(clampVisualSpeed(preset.visualSpeed), preset.visualSpeed, label)
  assert.equal(clampVisualSensitivity(preset.visualSensitivity), preset.visualSensitivity, label)
  assert.equal(clampVisualPunch(preset.visualPunch), preset.visualPunch, label)
  assert.equal(clampVisualIntensity(preset.visualIntensity), preset.visualIntensity, label)
  assert.equal(clampVisualOffsetMs(preset.visualOffsetMs), preset.visualOffsetMs, label)
  assert.equal(clampVisualDim(preset.visualDim), preset.visualDim, label)
  assert.equal(clampBandGain(preset.visualBassGain), preset.visualBassGain, label)
  assert.equal(clampBandGain(preset.visualMidGain), preset.visualMidGain, label)
  assert.equal(clampBandGain(preset.visualHighGain), preset.visualHighGain, label)
  assert.equal(clampFixedBpm(preset.visualFixedBpm), preset.visualFixedBpm, label)
}

describe('visual presets: party (max feeling)', () => {
  const p = RECOMMENDED_VISUAL_SETTINGS

  test('tuned for maximum beat feel', () => {
    assert.equal(p.visualStyle, 'concert')
    assert.equal(p.visualMode, 'auto')
    assert.equal(p.visualSensitivity, 1.25)
    assert.equal(p.visualPunch, 1.35)
    assert.equal(p.visualBassGain, 1.3)
    assert.equal(p.visualMidGain, 1)
    assert.equal(p.visualHighGain, 0.85)
    assert.equal(p.visualDim, 40)
    // Timing stays honest: auto tempo, one reaction per beat, neutral speed.
    assert.equal(p.visualFixedBpm, 0)
    assert.equal(p.visualReactionsPerBeat, 1)
    assert.equal(p.visualSpeed, 1)
    assert.equal(p.visualOffsetMs, 0)
  })

  test('all values clamp-stable and caps lifted by the concert profile', () => {
    assertClampStable(p, 'party preset drift')
    assert.equal(gentlePulseCap(p), 2.4)
    assert.ok(effectiveIntensity(p) > effectiveIntensity(CALM_VISUAL_SETTINGS))
  })
})

describe('visual presets: living room (calm)', () => {
  const p = CALM_VISUAL_SETTINGS

  test('tuned for calm readability', () => {
    assert.equal(p.visualStyle, 'balanced')
    assert.equal(p.visualMode, 'auto')
    assert.equal(p.visualSensitivity, 1.15)
    assert.equal(p.visualPunch, 1.05)
    assert.equal(p.visualBassGain, 1.15)
    assert.equal(p.visualHighGain, 0.9)
    assert.equal(p.visualIntensity, 0.9)
    assert.equal(p.visualDim, 50)
    assert.equal(p.visualFixedBpm, 0)
    assert.equal(p.visualReactionsPerBeat, 1)
    assert.equal(p.visualSpeed, 1)
  })

  test('all values clamp-stable and pulse cap stays gentle', () => {
    assertClampStable(p, 'calm preset drift')
    assert.equal(gentlePulseCap(p), 1.0)
  })
})

describe('visual presets: techno (sync-tuned snapshot)', () => {
  const p = TECHNO_VISUAL_SETTINGS

  test('captures the current sync-tuned settings exactly', () => {
    assert.equal(p.visualMode, 'figures')
    assert.equal(p.visualStyle, 'concert')
    assert.equal(p.visualFormation, 'stage')
    assert.equal(p.visualIntensity, 1)
    assert.equal(p.visualOffsetMs, -110)
    assert.equal(p.visualDim, 40)
    assert.equal(p.visualGentle, true)
    assert.equal(p.visualReactionsPerBeat, 4)
    assert.equal(p.visualSpeed, 1)
    assert.equal(p.visualSensitivity, 1.2)
    assert.equal(p.visualPunch, 1)
    assert.equal(p.visualBassGain, 1)
    assert.equal(p.visualMidGain, 1)
    assert.equal(p.visualHighGain, 1)
    assert.equal(p.visualFixedBpm, 0)
    assert.equal(p.visualBeamScale, 1)
    assert.equal(p.visualJumpScale, 1)
    assert.equal(p.visualHoldScale, 1)
    assert.equal(p.visualQuality, 'auto')
    assert.equal(p.visualMaxFigures, 8)
    assert.equal(p.visualColorSource, 'cover')
  })

  test('all values clamp-stable; concert caps apply', () => {
    assertClampStable(p, 'techno preset drift')
    assert.equal(gentlePulseCap(p), 2.4)
  })

  test('personal environment stays out of the preset', () => {
    assert.equal(p.visualSyncDebug, undefined)
    assert.equal(p.visualFigureSet, undefined)
    assert.equal(p.lyricOffsetMs, undefined)
  })
})

describe('settings UI exposes both presets + offset guidance', () => {
  test('two preset buttons wired to the constants', () => {
    assert.match(settingsOverlay, /CALM_VISUAL_SETTINGS/)
    assert.match(settingsOverlay, /TECHNO_VISUAL_SETTINGS/)
    assert.match(settingsOverlay, /Preset: Party\/Konzert/)
    assert.match(settingsOverlay, /Preset: Techno/)
    assert.match(settingsOverlay, /Preset: Wohnzimmer\/Karaoke/)
    assert.match(settingsOverlay, /applyVisualPreset\(RECOMMENDED_VISUAL_SETTINGS/)
    assert.match(settingsOverlay, /applyVisualPreset\(TECHNO_VISUAL_SETTINGS/)
    assert.match(settingsOverlay, /applyVisualPreset\(CALM_VISUAL_SETTINGS/)
  })

  test('offset slider documents per-chain reference values and debug tuning', () => {
    assert.match(settingsOverlay, /Bluetooth ≈ \+150…300 ms/)
    assert.match(settingsOverlay, /TV\/Soundbar ≈ \+40…120 ms/)
    assert.match(settingsOverlay, /Sync-Debug-Overlay/)
  })
})
