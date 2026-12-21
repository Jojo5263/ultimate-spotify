import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AudioReactiveEngine,
  estimateTempoFromIntervals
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

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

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

describe('estimateTempoFromIntervals (candidate scorer)', () => {
  test('perfect 120 BPM grid: bpm exact, confidence high', () => {
    const est = estimateTempoFromIntervals(Array(10).fill(0.5))
    assert.ok(est, 'estimate vorhanden')
    assert.ok(Math.abs(est.bpm - 120) <= 2, `bpm ${est.bpm}`)
    assert.ok(est.confidence >= 0.85, `confidence ${est.confidence}`)
  })

  test('dropouts (2x intervals) still read the true tempo', () => {
    const intervals = []
    for (let i = 0; i < 15; i += 1) intervals.push(i % 5 === 4 ? 1.0 : 0.5)
    const est = estimateTempoFromIntervals(intervals)
    assert.ok(Math.abs(est.bpm - 120) <= 3, `bpm ${est.bpm}`)
    assert.ok(est.confidence > 0.7, `confidence ${est.confidence}`)
  })

  test('half-time rock pattern (kick on 1 & 3) locks confidently at half tempo', () => {
    // Kick nur auf Zählzeit 1 und 3 bei 120 BPM -> Intervalle 1,0 s.
    // Fundamental-Periode ist 1,0 s (60 BPM) – konsistent und sicher.
    const est = estimateTempoFromIntervals(Array(10).fill(1.0))
    assert.ok(Math.abs(est.bpm - 60) <= 3, `bpm ${est.bpm}`)
    assert.ok(est.confidence > 0.7, `confidence ${est.confidence}`)
  })

  test('swing (alternating 0.6/0.4 at 120 BPM) stays near the true tempo', () => {
    const intervals = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? 0.6 : 0.4))
    const est = estimateTempoFromIntervals(intervals)
    assert.ok(est.bpm >= 114 && est.bpm <= 126, `bpm ${est.bpm} von 120 weg gedriftet`)
    // Swing ist als Periode mehrdeutig (100/120/150 erklären die
    // Intervalle ähnlich gut) – niedrige Confidence ist ehrlich, das
    // Tempo selbst kommt über die Mittelperiode trotzdem richtig raus.
    assert.ok(est.confidence > 0.05, `confidence ${est.confidence}`)
    assert.ok(est.confidence < 0.7, `swing darf das Gate nicht öffnen: ${est.confidence}`)
  })

  test('jittered intervals land within ±4 BPM with solid confidence', () => {
    const rng = mulberry32(99)
    const intervals = Array.from({ length: 14 }, () => 0.5 + (rng() * 0.08 - 0.04))
    const est = estimateTempoFromIntervals(intervals)
    assert.ok(Math.abs(est.bpm - 120) <= 4, `bpm ${est.bpm}`)
    assert.ok(est.confidence > 0.6, `confidence ${est.confidence}`)
  })

  test('erratic intervals stay low-confidence; empty input gives null', () => {
    const rng = mulberry32(7)
    const intervals = Array.from({ length: 14 }, () => 0.3 + rng() * 0.8)
    const est = estimateTempoFromIntervals(intervals)
    assert.ok(est.confidence < 0.5, `confidence ${est.confidence}`)
    assert.equal(estimateTempoFromIntervals([]), null)
  })

  test('few intervals cannot reach high confidence (sample factor)', () => {
    const est = estimateTempoFromIntervals([0.5, 0.5])
    assert.ok(est.confidence < 0.5, `confidence ${est.confidence}`)
  })
})

describe('engine with phase-2 estimator', () => {
  test('rock pattern (kick every 1 s): half-time bpm, confident', () => {
    const kicks = Array.from({ length: 20 }, (_, i) => 1000 + i * 1000)
    const state = runPattern(kicks, 21000)
    assert.ok(state.bpm >= 57 && state.bpm <= 63, `bpm ${state.bpm}`)
    assert.ok(state.bpmConfidence > 0.6, `confidence ${state.bpmConfidence}`)
    assert.ok(state.bpmConfidenceRaw > 0.7, `raw ${state.bpmConfidenceRaw}`)
  })

  test('swing pattern: tempo near 120, moderate confidence, gate stays shut', () => {
    const kicks = [1000]
    let t = 1000
    for (let i = 0; i < 38; i += 1) {
      t += i % 2 === 0 ? 600 : 400
      kicks.push(t)
    }
    const state = runPattern(kicks, 21000)
    assert.ok(state.bpm >= 112 && state.bpm <= 128, `bpm ${state.bpm}`)
    assert.ok(state.bpmConfidence > 0.08, `confidence ${state.bpmConfidence}`)
    assert.ok(state.bpmConfidenceRaw < 0.7, `gate raw ${state.bpmConfidenceRaw} sollte unter 0,7 bleiben`)
  })
})
