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
    // Warm-up wie im echten 20-ms-Frame-Loop (Live-Gewicht liegt an).
    for (let t = 800; t <= 980; t += 20) {
      engine.pushFrame(bandsWith(0, 0.04), 0.04, t)
      engine.update(t)
    }
    engine.pushFrame(bandsWith(0.9, 0.9, 0.7, 0.4), 0.45, 1000)
    let state
    for (let t = 1000; t <= 1130; t += 16) state = engine.update(t)
    assert.ok(state.energy > 0.5, `attack too slow: ${state.energy}`)

    engine.pushFrame(bandsWith(0, 0), 0, 1146)
    for (let t = 1146; t <= 1700; t += 16) {
      if (t === 1280) engine.pushFrame(bandsWith(0, 0), 0, t)
      state = engine.update(t)
    }
    assert.ok(state.energy < 0.35, `release too slow: ${state.energy}`)
  })
})

describe('AudioReactiveEngine beat detection', () => {
  test('kick refractory prevents double triggers (<240 ms)', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 0)
    engine.pushFrame(bandsWith(0.9, 0.95), 0.5, 100) // Beat 1
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 150)
    engine.pushFrame(bandsWith(0.9, 0.95), 0.5, 250) // nur 150 ms später: Refractory
    engine.pushFrame(bandsWith(0, 0.05), 0.05, 300)
    engine.pushFrame(bandsWith(0.9, 0.95), 0.5, 450) // 350 ms nach Beat 1: Beat 2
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
    let at1060 = 0
    let at1360 = 0
    // Realistischer 50-Hz-Loop: Frames rein, pro Tick ein Snapshot.
    for (let t = 500; t <= 1500; t += 20) {
      const spike = t === 1000
      engine.pushFrame(spike ? bandsWith(0.9, 0.9, 0.8, 0.3) : bandsWith(0, 0.04), spike ? 0.45 : 0.04, t)
      const state = engine.update(t)
      if (t === 1060) at1060 = state.energy
      if (t === 1360) at1360 = state.energy
    }
    return { at1060, at1360 }
  }

  test('positive offset delays the visual reaction', () => {
    const now = energiesAt(0)
    const delayed = energiesAt(300)
    assert.ok(now.at1060 > delayed.at1060 + 0.04, `immediate ${now.at1060} vs delayed ${delayed.at1060}`)
    assert.ok(delayed.at1360 > now.at1360, `delayed still reacting: ${delayed.at1360} vs ${now.at1360}`)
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

  test('live silence stays live and quiet (never invents ambient beats)', () => {
    const engine = new AudioReactiveEngine()
    let state
    for (let t = 900; t <= 4500; t += 25) {
      engine.pushFrame(bandsWith(0, 0), 0, t)
      state = engine.update(t)
    }
    assert.equal(state.source, 'live')
    assert.ok(state.energy < 0.12, `live silence energy ${state.energy}`)
    assert.equal(state.beatCount, 0)
    assert.equal(state.kickCount, 0)
    assert.equal(state.bpm, null)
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
    assert.equal(captureNeeded({ visualizerEnabled: true }, 'linux'), true)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: false, visualMode: 'auto' }, 'linux'), false)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'off' }, 'linux'), false)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'fractal' }, 'linux'), true)
  })

  test('captureNeeded also runs on win32 (WASAPI loopback), never on darwin', () => {
    assert.equal(captureNeeded({ visualizerEnabled: true }, 'win32'), true)
    assert.equal(captureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'auto' }, 'win32'), true)
    assert.equal(captureNeeded({ visualizerEnabled: true }, 'darwin'), false)
  })
})
