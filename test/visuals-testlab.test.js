import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AudioReactiveEngine } from '../src/renderer/src/visuals/audioEngine.ts'
import {
  TEST_PULSE_MS,
  cycleExpectedCounts,
  testFrameAt,
  testPatternCycle
} from '../src/renderer/src/visuals/testPatterns.ts'

describe('test pattern schedules', () => {
  test('simultaneous hits fire kick+snare / kick+hat / all at the same instant', () => {
    const ks = testPatternCycle('kick-snare', 120)
    assert.equal(ks.events.length, 1)
    assert.deepEqual(
      { kick: ks.events[0].kick, snare: ks.events[0].snare, hat: ks.events[0].hat },
      { kick: true, snare: true, hat: false }
    )
    const kh = testPatternCycle('kick-hat', 120)
    assert.deepEqual(
      { kick: kh.events[0].kick, snare: kh.events[0].snare, hat: kh.events[0].hat },
      { kick: true, snare: false, hat: true }
    )
    const all = testPatternCycle('all', 120)
    assert.deepEqual(cycleExpectedCounts(all.events), { kick: 1, snare: 1, hat: 1 })
    assert.equal(all.events[0].atMs, 0)
  })

  test('double kick is exactly 250 ms apart with a quiet rest of the cycle', () => {
    const cycle = testPatternCycle('double-kick', 120)
    assert.equal(cycle.events.length, 2)
    assert.equal(cycle.events[1].atMs - cycle.events[0].atMs, 250)
    assert.ok(cycle.cycleMs >= 2000, `cycle ${cycle.cycleMs}`)
    assert.deepEqual(cycleExpectedCounts(cycle.events), { kick: 2, snare: 0, hat: 0 })
  })

  test('salve: four kicks 125 ms apart', () => {
    const cycle = testPatternCycle('salve', 120)
    assert.deepEqual(cycle.events.map((e) => e.atMs), [0, 125, 250, 375])
    assert.ok(cycle.events.every((e) => e.kick))
  })

  test('tempo loop follows the bpm raster', () => {
    const cycle = testPatternCycle('tempo-loop', 120)
    assert.deepEqual(cycle.events.map((e) => e.atMs), [0, 500, 1000, 1500])
    assert.equal(cycle.cycleMs, 2000)
    const slow = testPatternCycle('tempo-loop', 60)
    assert.deepEqual(slow.events.map((e) => e.atMs), [0, 1000, 2000, 3000])
  })

  test('single patterns respect a minimum cycle (no machine-gun loops)', () => {
    for (const id of ['kick', 'kick-snare', 'kick-hat', 'all']) {
      assert.ok(testPatternCycle(id, 240).cycleMs >= 800, id)
    }
    assert.ok(TEST_PULSE_MS >= 30 && TEST_PULSE_MS <= 60)
  })
})

describe('test frame builder', () => {
  test('inactive frame is quiet on every channel', () => {
    const f = testFrameAt({ kick: false, snare: false, hat: false }, 1)
    assert.equal(f.kickLevel, 0.02)
    assert.equal(f.snareEnv, 0)
    assert.equal(f.hatEnv, 0)
    assert.ok(Math.max(...f.bands) < 0.1)
  })

  test('kick frame carries kick envelope + sub/bass bands only', () => {
    const f = testFrameAt({ kick: true, snare: false, hat: false }, 1)
    assert.ok(f.kickLevel > 0.7)
    assert.equal(f.snareEnv, 0)
    assert.ok(f.bands[0] > 0.8 && f.bands[5] > 0.8, 'sub/bass bands hot')
    assert.ok(f.bands[23] < 0.1, 'high band stays quiet')
  })

  test('amplitude scales soft vs hard hits (sensitivity threshold probe)', () => {
    const soft = testFrameAt({ kick: true, snare: false, hat: false }, 0.3)
    const hard = testFrameAt({ kick: true, snare: false, hat: false }, 1)
    assert.ok(soft.kickLevel < hard.kickLevel)
    assert.ok(soft.bands[0] < hard.bands[0])
    assert.ok(soft.kickLevel > 0.15, 'soft kick still above silence')
  })

  test('snare+hat frame raises mid/high bands and envelopes', () => {
    const f = testFrameAt({ kick: false, snare: true, hat: true }, 1)
    assert.ok(f.snareEnv > 0.7 && f.hatEnv > 0.7)
    assert.ok(f.bands[10] > 0.8, 'mid band (snare) hot')
    assert.ok(f.bands[23] > 0.8, 'high band (hat) hot')
    assert.equal(f.kickLevel, 0.02)
  })
})

describe('engine integration: simultaneous hits stay separated', () => {
  function runPatternFrames(patternId, bpm, durationMs) {
    const engine = new AudioReactiveEngine()
    const cycle = testPatternCycle(patternId, bpm)
    let state = null
    for (let t = 0; t <= durationMs; t += 10) {
      const pos = t % cycle.cycleMs
      const flags = { kick: false, snare: false, hat: false }
      for (const e of cycle.events) {
        if (pos >= e.atMs && pos < e.atMs + TEST_PULSE_MS) {
          flags.kick ||= e.kick
          flags.snare ||= e.snare
          flags.hat ||= e.hat
        }
      }
      const f = testFrameAt(flags, 1)
      engine.pushFrame(f.bands, f.rms, t, f.kickLevel, undefined, {
        snare: f.snareEnv,
        hat: f.hatEnv,
        synthetic: true
      })
      state = engine.update(t)
    }
    return state
  }

  test('kick+snare simultaneous: kick and snare counts track each other, no extra kicks', () => {
    const state = runPatternFrames('kick-snare', 120, 10000)
    assert.ok(state.kickCount >= 8, `kickCount ${state.kickCount}`)
    assert.ok(state.snareCount >= 8, `snareCount ${state.snareCount}`)
    assert.ok(
      Math.abs(state.kickCount - state.snareCount) <= 1,
      `counts diverge: kick ${state.kickCount} vs snare ${state.snareCount}`
    )
  })

  test('everything simultaneous: hat count tracks too', () => {
    const state = runPatternFrames('all', 120, 8000)
    assert.ok(state.hatCount >= 6, `hatCount ${state.hatCount}`)
    assert.ok(Math.abs(state.kickCount - state.hatCount) <= 2, `kick ${state.kickCount} vs hat ${state.hatCount}`)
  })

  test('tempo loop: estimator locks onto the pattern tempo', () => {
    const state = runPatternFrames('tempo-loop', 120, 16000)
    assert.ok(state.bpm !== null && state.bpm >= 116 && state.bpm <= 124, `bpm ${state.bpm}`)
  })
})

describe('debug overlay clickability (portal)', () => {
  // Regression: Das Panel lag in der VisualStage (Stacking-Kontext
  // z0) unter der Karaoke-Bühne (z2) – sichtbar, aber nicht klickbar.
  test('panel is portaled to the body and fixed above karaoke layers', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const stage = readFileSync(join(root, 'src/renderer/src/visuals/VisualStage.tsx'), 'utf8')
    const css = readFileSync(join(root, 'src/renderer/src/styles.css'), 'utf8')
    assert.match(stage, /createPortal\(/)
    assert.match(stage, /document\.body/)
    assert.match(css, /\.sp-sync-debug \{[^}]*position: fixed/)
    assert.match(css, /\.sp-sync-debug \{[^}]*z-index: 999/)
    assert.match(css, /\.sp-sync-debug \{[^}]*pointer-events: auto/)
  })
})
