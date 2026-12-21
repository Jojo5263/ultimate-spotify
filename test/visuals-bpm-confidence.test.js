import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AudioReactiveEngine,
  bpmConfidenceForIntervals,
  foldBeatIntervals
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

/** Deterministischer PRNG (mulberry32), damit die Tests stabil sind. */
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

function snap10(t) {
  return Math.round(t / 10) * 10
}

/**
 * Fährt die Engine mit einem Kick-Zeitplan (Frames alle 10 ms, dedizierte
 * Kick-Hüllkurve wie im Live-Pfad). Liefert den Endzustand plus Snapshots
 * zu den gegebenen Zeitpunkten.
 */
function runPattern(kickTimes, durationMs, snapshotAt = []) {
  const engine = new AudioReactiveEngine()
  const kicks = new Set(kickTimes.map(snap10))
  const snapshots = new Map()
  let state = null
  for (let t = 0; t <= durationMs; t += 10) {
    const isKick = kicks.has(t)
    engine.pushFrame(isKick ? KICK() : LOW(), isKick ? 0.5 : 0.05, t, isKick ? 0.85 : 0.02)
    state = engine.update(t)
    if (snapshotAt.includes(t)) snapshots.set(t, state)
  }
  return { state, snapshots }
}

function gridBpm(bpm, count, start = 1000) {
  const period = 60000 / bpm
  return Array.from({ length: count }, (_, i) => start + i * period)
}

describe('BPM confidence on realistic kick patterns', () => {
  test('jittered kicks (±30 ms) keep BPM accuracy and confidence > 0.5', () => {
    const rng = mulberry32(42)
    const kicks = gridBpm(120, 40).map((t) => t + (rng() * 60 - 30))
    const { state } = runPattern(kicks, 21000)
    assert.ok(state.bpm !== null, 'bpm erkannt')
    assert.ok(state.bpm >= 116 && state.bpm <= 124, `BPM ${state.bpm} außerhalb ±4 um 120`)
    assert.ok(state.bpmConfidence > 0.5, `Confidence ${state.bpmConfidence} zu niedrig bei Jitter`)
  })

  test('missing kicks (every 5th) are folded, not read as half tempo', () => {
    const kicks = gridBpm(120, 45).filter((_, i) => i % 5 !== 4)
    const { state } = runPattern(kicks, 23000)
    assert.ok(state.bpm >= 116 && state.bpm <= 124, `BPM ${state.bpm} außerhalb ±4 um 120`)
    assert.ok(state.bpmConfidence > 0.5, `Confidence ${state.bpmConfidence} zu niedrig bei Aussetzern`)
  })

  test('isolated extra half-beat kicks do not drag the tempo', () => {
    const beats = gridBpm(120, 40)
    const extras = beats.filter((_, i) => i % 4 === 0).map((t) => t + 250)
    const { state } = runPattern([...beats, ...extras], 21000)
    assert.ok(state.bpm >= 114 && state.bpm <= 126, `BPM ${state.bpm} durch Extra-Kicks verzogen`)
    assert.ok(state.bpmConfidence > 0.4, `Confidence ${state.bpmConfidence} zu niedrig`)
  })

  test('confidence decays slowly in a break and reaches ~0 only after long silence', () => {
    const kicks = gridBpm(120, 29) // bis ~15 s, danach Pause
    const { state, snapshots } = runPattern(kicks, 40000, [23000, 40000])
    const locked = snapshots.get(23000)
    // 8 s nach dem letzten Kick (davon 4 s innerhalb der Timeout-Schonfrist)
    assert.ok(locked.bpmConfidence > 0.15, `Confidence nach Break: ${locked.bpmConfidence}`)
    assert.ok(locked.bpmConfidence < 0.85, `Confidence sollte im Break fallen: ${locked.bpmConfidence}`)
    assert.ok(state.bpmConfidence < 0.05, `Confidence nach 25 s Stille: ${state.bpmConfidence}`)
  })

  test('erratic kicks stay low-confidence', () => {
    const rng = mulberry32(7)
    const kicks = []
    let t = 1000
    while (t < 15000) {
      kicks.push(t)
      t += 300 + rng() * 800
    }
    const { state } = runPattern(kicks, 16000)
    assert.ok(state.bpmConfidence < 0.5, `Confidence bei erratischen Kicks: ${state.bpmConfidence}`)
  })
})

describe('folding + confidence helpers (pure)', () => {
  test('foldBeatIntervals normalizes multiples and halves to the period', () => {
    const folded = foldBeatIntervals([0.5, 0.5, 1.0, 0.5, 1.5, 0.25])
    assert.equal(folded.length, 6)
    for (const iv of folded) {
      assert.ok(Math.abs(iv - 0.5) < 1e-9, `Intervall ${iv} nicht auf 0.5 gefaltet`)
    }
  })

  test('bpmConfidenceForIntervals: perfect = 1, jitter high, erratic low', () => {
    assert.equal(bpmConfidenceForIntervals(Array(8).fill(0.5)), 1)
    const jittered = bpmConfidenceForIntervals([0.5, 0.53, 0.47, 0.51, 0.49, 0.5, 0.52, 0.48])
    assert.ok(jittered > 0.85, `jittered confidence ${jittered}`)
    const erratic = bpmConfidenceForIntervals([0.5, 0.95, 0.3, 1.2, 0.42, 0.8, 0.55, 1.0])
    assert.ok(erratic < 0.4, `erratic confidence ${erratic}`)
    assert.equal(bpmConfidenceForIntervals([]), 0)
  })

  test('few intervals alone cannot reach full confidence (sample factor)', () => {
    assert.ok(bpmConfidenceForIntervals([0.5, 0.5]) < 0.5)
    assert.ok(bpmConfidenceForIntervals(Array(6).fill(0.5)) >= 0.99)
  })
})
