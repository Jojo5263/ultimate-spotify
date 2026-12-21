import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AudioReactiveEngine,
  estimateTempoFromIntervals,
  estimateTempoGrid
} from '../src/renderer/src/visuals/audioEngine.ts'

function bandsWith(subLevel, bassLevel, midLevel = 0, highLevel = 0) {
  const bands = new Array(24).fill(0)
  for (let i = 0; i < 5; i += 1) bands[i] = Math.max(subLevel, bassLevel)
  for (let i = 5; i < 8; i += 1) bands[i] = bassLevel
  for (let i = 8; i < 18; i += 1) bands[i] = midLevel
  for (let i = 18; i < 24; i += 1) bands[i] = highLevel
  return bands
}

const LOW = () => bandsWith(0.03, 0.04, 0.05, 0.04)
const KICK = () => bandsWith(0.9, 0.95, 0.04, 0.02)

const snap10 = (t) => Math.round(t / 10) * 10

function runPattern(kickTimes, durationMs) {
  const engine = new AudioReactiveEngine()
  const kicks = new Set(kickTimes.map(snap10))
  let state = null
  for (let t = 0; t <= durationMs; t += 10) {
    const isKick = kicks.has(t)
    engine.pushFrame(isKick ? KICK() : LOW(), isKick ? 0.5 : 0.05, t, isKick ? 0.85 : 0.02)
    state = engine.update(t)
  }
  return state
}

/** Synkopation bei 120 BPM: Kicks bei 0 / 0,75 / 1,0 / 1,75 s je 2-s-Zyklus. */
function syncopatedTimes(cycles, start = 1000) {
  const times = []
  for (let c = 0; c < cycles; c += 1) {
    const base = start + c * 2000
    times.push(base, base + 750, base + 1000, base + 1750)
  }
  return times
}

describe('estimateTempoGrid (pure)', () => {
  test('syncopation locks onto the true tempo where interval lengths mislead', () => {
    const times = syncopatedTimes(10)
    const grid = estimateTempoGrid(times)
    assert.ok(grid, 'grid estimate vorhanden')
    assert.ok(grid.bpm >= 116 && grid.bpm <= 124, `grid bpm ${grid.bpm}`)
    assert.ok(grid.confidence > 0.25, `grid confidence ${grid.confidence}`)
    // Die reinen Intervall-Längen (0,75/0,25) führen den Phase-2-
    // Schätzer in die Irre – der Grid-Fit muss klarer sein.
    const intervals = times.slice(1).map((t, i) => (t - times[i]) / 1000)
    const intervalEst = estimateTempoFromIntervals(intervals)
    assert.ok(
      grid.confidence > intervalEst.confidence,
      `grid ${grid.confidence} sollte interval ${intervalEst.confidence} schlagen`
    )
  })

  test('phase invariance: shifting all kicks by +230 ms keeps the tempo', () => {
    const base = estimateTempoGrid(syncopatedTimes(10))
    const shifted = estimateTempoGrid(syncopatedTimes(10).map((t) => t + 230))
    assert.ok(Math.abs(shifted.bpm - base.bpm) <= 2, `bpm ${base.bpm} -> ${shifted.bpm}`)
  })

  test('perfect 4-floor grid: full confidence at the true tempo', () => {
    const times = Array.from({ length: 16 }, (_, i) => 500 + i * 500)
    const est = estimateTempoGrid(times)
    assert.ok(Math.abs(est.bpm - 120) <= 2, `bpm ${est.bpm}`)
    assert.ok(est.confidence >= 0.85, `confidence ${est.confidence}`)
  })

  test('half-time rock (every 1 s) stays confidently at 60 BPM', () => {
    const times = Array.from({ length: 14 }, (_, i) => 1000 + i * 1000)
    const est = estimateTempoGrid(times)
    assert.ok(est.bpm >= 57 && est.bpm <= 63, `bpm ${est.bpm}`)
    assert.ok(est.confidence > 0.7, `confidence ${est.confidence}`)
  })

  test('swing eighths: tempo near 120, gate stays shut (< 0.7)', () => {
    const times = [1000]
    let t = 1000
    for (let i = 0; i < 23; i += 1) {
      t += i % 2 === 0 ? 600 : 400
      times.push(t)
    }
    const est = estimateTempoGrid(times)
    assert.ok(est.bpm >= 114 && est.bpm <= 126, `bpm ${est.bpm}`)
    assert.ok(est.confidence < 0.7, `confidence ${est.confidence} darf das Gate nicht öffnen`)
  })

  test('dropouts (every 5th kick missing) still lock', () => {
    const times = Array.from({ length: 40 }, (_, i) => 1000 + i * 500).filter((_, i) => i % 5 !== 4)
    const est = estimateTempoGrid(times)
    assert.ok(Math.abs(est.bpm - 120) <= 3, `bpm ${est.bpm}`)
    assert.ok(est.confidence > 0.7, `confidence ${est.confidence}`)
  })

  test('fewer than 4 kicks give no estimate', () => {
    assert.equal(estimateTempoGrid([0, 500, 1000]), null)
    assert.equal(estimateTempoGrid([]), null)
  })
})

describe('engine hybrid (phase 3)', () => {
  test('syncopated pattern: engine tempo near 90 via grid takeover', () => {
    // 90-BPM-Synkopation: Kicks bei 0 / 1000 / 2000 ms je 2667-ms-Takt.
    // (Das 120-BPM-Pattern mit 250-ms-Abständen überlebt die
    // Kick-Refractory der Detektion nicht – Estimator-Grenze, kein
    // Schätzer-Problem; als reine Zeitstempel bleibt es oben getestet.)
    const kicks = []
    for (let c = 0; c < 8; c += 1) {
      const base = 1000 + c * 2667
      kicks.push(base, base + 1000, base + 2000)
    }
    const state = runPattern(kicks, 22000)
    assert.ok(state.bpm !== null, 'bpm erkannt')
    assert.ok(state.bpm >= 82 && state.bpm <= 96, `bpm ${state.bpm}`)
    assert.ok(state.bpmConfidence > 0.35, `confidence ${state.bpmConfidence}`)
  })

  test('perfect grid unchanged: interval path still locks confidently', () => {
    const kicks = Array.from({ length: 40 }, (_, i) => 1000 + i * 500)
    const state = runPattern(kicks, 21000)
    assert.ok(state.bpm >= 118 && state.bpm <= 122, `bpm ${state.bpm}`)
    assert.ok(state.bpmConfidenceRaw > 0.85, `raw ${state.bpmConfidenceRaw}`)
  })

  test('reset clears kick history (no stale tempo after track change)', () => {
    const engine = new AudioReactiveEngine()
    const kicks = new Set(Array.from({ length: 12 }, (_, i) => 1000 + i * 500))
    for (let t = 0; t <= 7000; t += 10) {
      const isKick = kicks.has(t)
      engine.pushFrame(isKick ? KICK() : LOW(), isKick ? 0.5 : 0.05, t, isKick ? 0.85 : 0.02)
      engine.update(t)
    }
    engine.reset()
    let state = null
    for (let t = 7010; t <= 9000; t += 10) {
      engine.pushFrame(LOW(), 0.05, t, 0.02)
      state = engine.update(t)
    }
    assert.equal(state.bpm, null)
    assert.equal(state.bpmConfidence, 0)
  })
})
