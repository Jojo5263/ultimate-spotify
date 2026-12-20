import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { AudioReactiveEngine, frameCapturePerfTime } from '../src/renderer/src/visuals/audioEngine.ts'
import { computeKickLevel } from '../src/main/visualizer.ts'
import { AutoDirector } from '../src/renderer/src/visuals/autoDirector.ts'
import {
  clampBandGain,
  clampBeatDivision,
  clampFixedBpm,
  clampVisualSpeed,
  concertDimBonus,
  effectiveIntensity,
  gentlePulseCap,
  isConcertProfile
} from '../src/renderer/src/visuals/config.ts'

function bandsWith(subLevel, bassLevel, midLevel = 0, highLevel = 0) {
  const bands = new Array(24).fill(0)
  for (let i = 0; i < 5; i += 1) bands[i] = Math.max(subLevel, bassLevel)
  for (let i = 5; i < 8; i += 1) bands[i] = bassLevel
  for (let i = 8; i < 18; i += 1) bands[i] = midLevel
  for (let i = 18; i < 24; i += 1) bands[i] = highLevel
  return bands
}

const LOW = () => bandsWith(0, 0.05)
const SPIKE = () => bandsWith(0.9, 0.95, 0.6, 0.3)

describe('AudioReactiveEngine beat grid (techno)', () => {
  test('bar counter cycles 0..3, downbeat fires on beats 1 and 5', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(LOW(), 0.05, 0)
    const seen = []
    // Realistische Frame-Dichte: 20 FPS, Kick-Transiente nur alle 500 ms.
    for (const t of [1000, 1500, 2000, 2500, 3000]) {
      for (let f = t - 450; f < t; f += 50) engine.pushFrame(LOW(), 0.05, f)
      engine.pushFrame(SPIKE(), 0.5, t)
      const state = engine.update(t + 10)
      seen.push({ barBeat: state.barBeat, isDownbeat: state.isDownbeat, beat: state.beat })
    }
    assert.deepEqual(seen.map((s) => s.barBeat), [0, 1, 2, 3, 0])
    assert.deepEqual(seen.map((s) => s.isDownbeat), [true, false, false, false, true])
    assert.ok(seen.every((s) => s.beat))
  })

  test('beatPhase predicts the position between beats (500 ms grid)', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(LOW(), 0.05, 0)
    for (const t of [1000, 1500, 2000, 2500, 3000]) {
      for (let f = t - 450; f < t; f += 50) engine.pushFrame(LOW(), 0.05, f)
      engine.pushFrame(SPIKE(), 0.5, t)
      engine.update(t + 10)
    }
    const mid = engine.update(3250)
    assert.ok(mid.beatPhase > 0.35 && mid.beatPhase < 0.65, `phase ${mid.beatPhase}`)
    // beatFloat schließt den Schritt innerhalb der ersten 35 % des Beats ab.
    assert.ok(mid.beatFloat >= 4.9 && mid.beatFloat <= 5.001, `beatFloat ${mid.beatFloat}`)
    assert.ok(mid.bpm !== null && mid.bpm > 105 && mid.bpm < 135)
  })

  test('impact is strong on a hard kick and decays quickly', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(LOW(), 0.05, 0)
    engine.pushFrame(SPIKE(), 0.5, 1000)
    const hot = engine.update(1010)
    assert.ok(hot.impact > 0.5, `impact ${hot.impact}`)
    assert.ok(hot.impactPulse > 0.4)
    const cold = engine.update(1400)
    assert.ok(cold.impactPulse < hot.impactPulse * 0.3, `decayed ${cold.impactPulse} vs ${hot.impactPulse}`)
  })

  test('sub-bass-only kick spikes register beats', () => {
    const engine = new AudioReactiveEngine()
    const subOnly = () => {
      const bands = new Array(24).fill(0.05)
      for (let i = 0; i < 5; i += 1) bands[i] = 0.95
      return bands
    }
    engine.pushFrame(new Array(24).fill(0.02), 0.03, 0)
    for (const t of [1000, 1500, 2000, 2500]) {
      for (let f = t - 450; f < t; f += 50) engine.pushFrame(new Array(24).fill(0.02), 0.03, f)
      engine.pushFrame(subOnly(), 0.12, t)
    }
    assert.ok(engine.beatTotal >= 3, `beatTotal ${engine.beatTotal}`)
  })
})

describe('AudioReactiveEngine drop & calm', () => {
  test('quiet passage -> calm rises; sudden loud passage -> drop fires', () => {
    const engine = new AudioReactiveEngine()
    let state
    for (let t = 0; t <= 3000; t += 100) {
      engine.pushFrame(bandsWith(0, 0.05), 0.06, t)
      state = engine.update(t)
    }
    assert.ok(state.calm > 0.45, `calm after quiet passage: ${state.calm}`)

    let sawDrop = false
    let maxDropPulse = 0
    for (let t = 3100; t <= 4200; t += 100) {
      engine.pushFrame(bandsWith(0.9, 0.9, 0.8, 0.4), 0.45, t)
      state = engine.update(t)
      if (state.drop) sawDrop = true
      maxDropPulse = Math.max(maxDropPulse, state.dropPulse)
    }
    assert.ok(sawDrop, 'drop never fired')
    assert.ok(maxDropPulse > 0.35, `maxDropPulse ${maxDropPulse}`)
  })

  test('no drop during the first seconds (engine start guard)', () => {
    const engine = new AudioReactiveEngine()
    let sawDrop = false
    for (let t = 0; t <= 1500; t += 100) {
      engine.pushFrame(bandsWith(0.9, 0.9), 0.45, t)
      if (engine.update(t).drop) sawDrop = true
    }
    assert.equal(sawDrop, false)
  })
})

describe('AutoDirector concert behaviour', () => {
  test('drop in concert mode switches to the energetic scene with 600 ms crossfade', () => {
    const director = new AutoDirector({ rotateSec: 999, minDwellSec: 5, crossfadeMs: 1500 }, ['fractal:julia', 'figures', 'mix'])
    assert.equal(director.current, 'fractal:julia')
    const decision = director.update(6000, 0.3, { dropPulse: 0.9, concert: true })
    assert.equal(decision.changedTo, 'mix')
    assert.equal(director.lastTransitionDur, 600)
  })

  test('drop is ignored without concert profile', () => {
    const director = new AutoDirector({ rotateSec: 999, minDwellSec: 5, crossfadeMs: 1500 }, ['fractal:julia', 'figures', 'mix'])
    const decision = director.update(6000, 0.3, { dropPulse: 0.9 })
    assert.equal(decision.changedTo, null)
    assert.equal(director.current, 'fractal:julia')
  })

  test('breakdown (calm) prefers a calm fractal scene', () => {
    const director = new AutoDirector({ rotateSec: 999, minDwellSec: 5 }, ['figures', 'fractal:julia', 'mix'])
    const decision = director.update(6000, 0.8, { calm: 0.9 })
    assert.equal(decision.changedTo, 'fractal:julia')
  })
})

describe('user variables: beat division & fixed tempo', () => {
  test('division 2 fires triggers only on every second beat', () => {
    const engine = new AudioReactiveEngine()
    engine.setReactionsPerBeat(0.5)
    engine.pushFrame(LOW(), 0.05, 0)
    const triggers = []
    let stateAfterSecond = null
    for (const t of [1000, 1500, 2000, 2500, 3000]) {
      for (let f = t - 450; f < t; f += 50) engine.pushFrame(LOW(), 0.05, f)
      engine.pushFrame(SPIKE(), 0.5, t)
      const state = engine.update(t + 10)
      triggers.push(state.triggerCount)
      if (t === 1500) stateAfterSecond = state
    }
    assert.deepEqual(triggers, [1, 1, 2, 2, 3])
    // Der ungetaktete Beat-Puls feuert auf jedem Beat, der Trigger-Puls nicht.
    assert.ok(stateAfterSecond.beatPulse > 0.5)
    assert.ok(stateAfterSecond.triggerPulse < 0.2, `triggerPulse ${stateAfterSecond.triggerPulse}`)
  })

  test('division 4 fires only on downbeats', () => {
    const engine = new AudioReactiveEngine()
    engine.setReactionsPerBeat(0.25)
    engine.pushFrame(LOW(), 0.05, 0)
    const triggers = []
    for (const t of [1000, 1500, 2000, 2500, 3000]) {
      for (let f = t - 450; f < t; f += 50) engine.pushFrame(LOW(), 0.05, f)
      engine.pushFrame(SPIKE(), 0.5, t)
      triggers.push(engine.update(t + 10).triggerCount)
    }
    assert.deepEqual(triggers, [1, 1, 1, 1, 2])
  })

  test('sub-beat grid triggers are gated by BPM confidence (>=0.7)', () => {
    const uncertain = new AudioReactiveEngine()
    uncertain.setReactionsPerBeat(2)
    uncertain.pushFrame(LOW(), 0.05, 0)
    for (let f = 550; f < 1000; f += 50) uncertain.pushFrame(LOW(), 0.05, f)
    uncertain.pushFrame(SPIKE(), 0.5, 1000)
    assert.equal(uncertain.update(1010).triggerCount, 1)
    for (let f = 1050; f < 1500; f += 50) uncertain.pushFrame(LOW(), 0.05, f)
    uncertain.pushFrame(SPIKE(), 0.5, 1500)
    const afterTwo = uncertain.update(1510)
    assert.equal(afterTwo.triggerCount, 2)
    assert.ok(afterTwo.bpmConfidence < 0.7, `confidence ${afterTwo.bpmConfidence}`)
    // Ohne gesicherte Confidence keine freien Sub-Beat-Trigger.
    assert.equal(uncertain.update(1800).triggerCount, 2)
    assert.equal(uncertain.update(2100).triggerCount, 2)

    const fixed = new AudioReactiveEngine()
    fixed.setReactionsPerBeat(2)
    fixed.setFixedBpm(120)
    fixed.pushFrame(LOW(), 0.05, 0)
    for (let f = 550; f < 1000; f += 50) fixed.pushFrame(LOW(), 0.05, f)
    fixed.pushFrame(SPIKE(), 0.5, 1000)
    assert.equal(fixed.update(1010).triggerCount, 1)
    for (let f = 1050; f < 1500; f += 50) fixed.pushFrame(LOW(), 0.05, f)
    fixed.pushFrame(SPIKE(), 0.5, 1500)
    assert.equal(fixed.update(1510).triggerCount, 2)
    assert.equal(fixed.update(1800).triggerCount, 3)
    assert.equal(fixed.update(2100).triggerCount, 4)
  })

  test('fixed BPM drives phase and reported bpm without any frames', () => {
    const engine = new AudioReactiveEngine()
    engine.setFixedBpm(60)
    const state = engine.update(1250)
    assert.equal(state.bpm, 60)
    assert.ok(Math.abs(state.beatPhase - 0.25) < 0.03, `phase ${state.beatPhase}`)

    engine.setFixedBpm(999)
    assert.equal(engine.update(1300).bpm, 180)
    engine.setFixedBpm(0)
    assert.equal(engine.update(1350).bpm, null)
  })

  test('variable clamps', () => {
    assert.equal(clampBeatDivision(1), 1)
    assert.equal(clampBeatDivision(2), 2)
    assert.equal(clampBeatDivision(4), 4)
    assert.equal(clampBeatDivision(3), 2)
    assert.equal(clampBeatDivision(undefined), 1)
    assert.equal(clampVisualSpeed(9), 2)
    assert.equal(clampVisualSpeed(0), 0.5)
    assert.equal(clampVisualSpeed(undefined), 1)
    assert.equal(clampBandGain(-1), 0)
    assert.equal(clampBandGain(5), 2)
    assert.equal(clampFixedBpm(0), 0)
    assert.equal(clampFixedBpm(100), 100)
    assert.equal(clampFixedBpm(999), 180)
  })
})

describe('recommended beat preset', () => {
  test('preset is a sane, clamp-stable precise-beat configuration', async () => {
    const cfg = await import('../src/renderer/src/visuals/config.ts')
    const p = cfg.RECOMMENDED_VISUAL_SETTINGS
    assert.equal(p.visualReactionsPerBeat, 1)
    assert.equal(p.visualSpeed, 1)
    assert.equal(p.visualOffsetMs, 0)
    assert.equal(p.visualFixedBpm, 0)
    assert.ok(p.visualSensitivity >= 1 && p.visualSensitivity <= 1.5)
    // Alle numerischen Preset-Werte sind clamp-stabil (kein Drift beim Save).
    assert.equal(cfg.clampReactionsPerBeat(p.visualReactionsPerBeat), p.visualReactionsPerBeat)
    assert.equal(cfg.clampVisualSpeed(p.visualSpeed), p.visualSpeed)
    assert.equal(cfg.clampVisualSensitivity(p.visualSensitivity), p.visualSensitivity)
    assert.equal(cfg.clampVisualPunch(p.visualPunch), p.visualPunch)
    assert.equal(cfg.clampVisualIntensity(p.visualIntensity), p.visualIntensity)
    assert.equal(cfg.clampVisualOffsetMs(p.visualOffsetMs), p.visualOffsetMs)
    assert.equal(cfg.clampBandGain(p.visualBassGain), p.visualBassGain)
  })
})

describe('concert profile caps (config)', () => {
  test('concert lifts pulse cap and intensity; reduced motion still wins', () => {
    assert.equal(gentlePulseCap({ visualStyle: 'concert' }), 2.4)
    assert.equal(gentlePulseCap({ visualStyle: 'concert', visualReducedMotion: true }), 0.25)
    assert.equal(gentlePulseCap({ visualStyle: 'balanced', visualGentle: true }), 1.0)

    assert.ok(Math.abs(effectiveIntensity({ visualIntensity: 1, visualStyle: 'concert' }) - 1.45) < 1e-9)
    assert.ok(effectiveIntensity({ visualIntensity: 1.5, visualStyle: 'concert', visualReducedMotion: true }) <= 0.45)
    assert.equal(effectiveIntensity({ visualIntensity: 1.5, visualStyle: 'balanced', visualGentle: true }), 1.5)

    assert.equal(isConcertProfile({ visualStyle: 'concert' }), true)
    assert.equal(isConcertProfile({ visualStyle: 'concert', visualReducedMotion: true }), false)
    assert.equal(concertDimBonus({ visualStyle: 'concert' }), 12)
    assert.equal(concertDimBonus({ visualStyle: 'balanced' }), 0)
  })
})

describe('sync improvements: timestamps, kick envelope, PLL confidence', () => {
  test('frameCapturePerfTime converts wall-clock capture stamps to perf time', () => {
    // Frame captured 120 ms (wall clock) before receipt at perf=5000.
    assert.equal(frameCapturePerfTime({ captureTsMs: 1000 }, 5000, 1120), 4880)
    // No stamp -> receipt time passthrough; future stamps clamp to no negative age.
    assert.equal(frameCapturePerfTime({}, 5000, 1120), 5000)
    assert.equal(frameCapturePerfTime({ captureTsMs: 2000 }, 5000, 1120), 5000)
  })

  test('computeKickLevel reacts to sub-bass, barely to mid tones', () => {
    const sine = (freq, amp = 0.9) => {
      const samples = new Float32Array(2048)
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = amp * Math.sin((2 * Math.PI * freq * i) / 22050)
      }
      return samples
    }
    assert.equal(computeKickLevel(new Float32Array(2048)), 0)
    const kick55 = computeKickLevel(sine(55))
    const mid440 = computeKickLevel(sine(440))
    assert.ok(kick55 > 0.2, `55Hz kick level ${kick55}`)
    assert.ok(mid440 < kick55, `440Hz ${mid440} should be below 55Hz ${kick55}`)
  })

  test('dedicated kick envelope triggers beats even with flat bands', () => {
    const engine = new AudioReactiveEngine()
    const flat = bandsWith(0, 0.05)
    engine.pushFrame(flat, 0.05, 0, 0)
    for (const t of [1000, 1500, 2000, 2500]) {
      for (let f = t - 450; f < t; f += 50) engine.pushFrame(flat, 0.05, f, 0.02)
      engine.pushFrame(flat, 0.05, t, 0.85)
    }
    assert.ok(engine.beatTotal >= 4, `beatTotal ${engine.beatTotal}`)
  })

  test('phase confidence is high on a steady grid and low on erratic beats', () => {
    const steady = new AudioReactiveEngine()
    steady.pushFrame(LOW(), 0.05, 0)
    let steadyState
    for (const t of [1000, 1500, 2000, 2500, 3000, 3500]) {
      for (let f = t - 450; f < t; f += 50) steady.pushFrame(LOW(), 0.05, f)
      steady.pushFrame(SPIKE(), 0.5, t)
      steadyState = steady.update(t + 10)
    }
    assert.ok(steadyState.phaseConfidence > 0.6, `steady conf ${steadyState.phaseConfidence}`)

    const erratic = new AudioReactiveEngine()
    erratic.pushFrame(LOW(), 0.05, 0)
    let erraticState
    for (const t of [1000, 1300, 2000, 2300, 3000]) {
      for (let f = t - 450; f < t; f += 50) erratic.pushFrame(LOW(), 0.05, f)
      erratic.pushFrame(SPIKE(), 0.5, t)
      erraticState = erratic.update(t + 10)
    }
    assert.ok(erraticState.phaseConfidence < 0.5, `erratic conf ${erraticState.phaseConfidence}`)
  })
})
