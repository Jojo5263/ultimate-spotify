import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { AudioReactiveEngine, bandsToFeatures } from '../src/renderer/src/visuals/audioEngine.ts'
import { captureNeeded, computeRms } from '../src/main/visualizer.ts'

function bandsWith(subLevel, bassLevel, midLevel = 0, highLevel = 0) {
  const bands = new Array(24).fill(0)
  for (let i = 0; i < 5; i += 1) bands[i] = Math.max(subLevel, bassLevel)
  for (let i = 5; i < 8; i += 1) bands[i] = bassLevel
  for (let i = 8; i < 18; i += 1) bands[i] = midLevel
  for (let i = 18; i < 24; i += 1) bands[i] = highLevel
  return bands
}

describe('bandsToFeatures', () => {
  test('maps band ranges to sub/bass/mid/high', () => {
    const f = bandsToFeatures(bandsWith(1, 0, 0.5, 0.25))
    assert.equal(f.sub, 1)
    assert.ok(Math.abs(f.bass - 5 / 8) < 1e-9, `bass ${f.bass}`)
    assert.equal(f.mid, 0.5)
    assert.equal(f.high, 0.25)
  })

  test('empty input yields silence, rms feeds energy', () => {
    const silent = bandsToFeatures([])
    assert.deepEqual(silent, { sub: 0, bass: 0, mid: 0, high: 0, energy: 0, rms: 0 })
    const withRms = bandsToFeatures(bandsWith(0, 0), 0.25)
    assert.equal(withRms.energy, 0.5)
    assert.equal(withRms.rms, 0.25)
  })
})

describe('AudioReactiveEngine envelopes', () => {
  test('fast attack, soft release', () => {
    const engine = new AudioReactiveEngine()
    engine.update(900)
    engine.pushFrame(bandsWith(0.9, 0.9, 0.7, 0.4), 0.45, 1000)
    let state
    for (const t of [1000, 1033, 1066, 1099, 1132]) state = engine.update(t)
    assert.ok(state.energy > 0.5, `attack too slow: ${state.energy}`)

    engine.pushFrame(bandsWith(0, 0), 0, 1200)
    for (const t of [1250, 1400, 1550, 1700]) state = engine.update(t)
    assert.ok(state.energy < 0.35, `release too slow: ${state.energy}`)
  })
})

describe('AudioReactiveEngine beat detection', () => {
  test('cooldown prevents double triggers', () => {
    const engine = new AudioReactiveEngine({ beatCooldownMs: 200 })
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 0)
    engine.pushFrame(bandsWith(0.9, 0.95), 0.5, 100) // Beat 1
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 150)
    engine.pushFrame(bandsWith(0.9, 0.95), 0.5, 200) // 100 ms später: Cooldown
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 250)
    engine.pushFrame(bandsWith(0.9, 0.95), 0.5, 300) // 200 ms nach Beat 1: Beat 2
    assert.equal(engine.beatTotal, 2)
  })

  test('estimates BPM from steady beats', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 0)
    for (const t of [1000, 1500, 2000, 2500, 3000]) {
      engine.pushFrame(bandsWith(0.05, 0.1), 0.08, t - 250)
      engine.pushFrame(bandsWith(0.9, 0.95), 0.5, t)
    }
    const state = engine.update(3050)
    assert.ok(state.bpm !== null, 'bpm missing')
    assert.ok(state.bpm > 105 && state.bpm < 135, `bpm ${state.bpm}`)
  })
})

describe('AudioReactiveEngine sync offset', () => {
  function energiesAt(offsetMs) {
    const engine = new AudioReactiveEngine({ offsetMs })
    // Wie im echten Loop: Frames rein, pro Frame ein update().
    for (let t = 500; t <= 950; t += 50) {
      engine.pushFrame(bandsWith(0, 0.04), 0.04, t)
      engine.update(t)
    }
    engine.pushFrame(bandsWith(0.9, 0.9, 0.8, 0.3), 0.45, 1000)
    engine.update(1000)
    const at1050 = engine.update(1050).energy
    engine.pushFrame(bandsWith(0, 0), 0, 1100)
    engine.update(1100)
    const at1350 = engine.update(1350).energy
    return { at1050, at1350 }
  }

  test('positive offset delays the visual reaction', () => {
    const now = energiesAt(0)
    const delayed = energiesAt(300)
    assert.ok(now.at1050 > delayed.at1050 + 0.2, `immediate ${now.at1050} vs delayed ${delayed.at1050}`)
    assert.ok(delayed.at1350 > now.at1350, `delayed still reacting: ${delayed.at1350} vs ${now.at1350}`)
  })

  test('offset is clamped to +-500 ms', () => {
    const engine = new AudioReactiveEngine()
    engine.setOffsetMs(9999)
    assert.equal(engine.offset, 500)
    engine.setOffsetMs(-9999)
    assert.equal(engine.offset, -500)
  })
})

describe('AudioReactiveEngine fallback', () => {
  test('no frames at all -> ambient movement, nothing crashes', () => {
    const engine = new AudioReactiveEngine()
    engine.update(0)
    const state = engine.update(1000)
    assert.equal(state.source, 'ambient')
    assert.ok(state.energy > 0.15, `ambient energy ${state.energy}`)
    assert.ok(state.bass > 0)
  })

  test('sustained silence falls back to ambient', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(bandsWith(0.5, 0.5), 0.3, 1000)
    engine.update(1100)
    for (const t of [2000, 2500, 3000, 3500]) engine.pushFrame(bandsWith(0, 0), 0, t)
    let state
    for (let t = 3600; t <= 5000; t += 100) state = engine.update(t)
    assert.equal(state.source, 'ambient')
    assert.ok(state.energy > 0.1)
  })

  test('lyrics pulse rises and decays', () => {
    const engine = new AudioReactiveEngine()
    engine.pulseLyrics(1000)
    const hot = engine.update(1010)
    assert.ok(hot.lyricPulse > 0.9)
    const cold = engine.update(2500)
    assert.ok(cold.lyricPulse < 0.2)
  })
})

describe('main visualizer helpers', () => {
  test('computeRms: silence and sine', () => {
    assert.equal(computeRms(new Float32Array(16)), 0)
    const samples = new Float32Array(2048)
    for (let i = 0; i < samples.length; i += 1) samples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 22050)
    assert.ok(Math.abs(computeRms(samples) - 0.5 / Math.sqrt(2)) < 0.01)
  })

  test('captureNeeded gates the loopback on either visual feature', () => {
    assert.equal(captureNeeded({ visualizerEnabled: true }), true)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: false, visualMode: 'auto' }), false)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'off' }), false)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'fractal' }), true)
  })
})
