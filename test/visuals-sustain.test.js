import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AudioReactiveEngine,
  SustainTracker,
  HOLD_CRITERIA
} from '../src/renderer/src/visuals/audioEngine.ts'
import { clampVisualHoldScale } from '../src/renderer/src/visuals/config.ts'
import { computeSustainFeatures } from '../src/main/visualizer.ts'

const STEP = 25

function regions({ leadEnergy = 0, leadFreq = 440, bassEnergy = 0, bassFreq = 55, padEnergy = 0 } = {}) {
  return {
    bass: { energy: bassEnergy, flatness: bassEnergy > 0.1 ? 0.08 : 1, crest: bassEnergy > 0.1 ? 6 : 0, peakFreq: bassFreq },
    lead: { energy: leadEnergy, flatness: leadEnergy > 0.1 ? 0.08 : 1, crest: leadEnergy > 0.1 ? 8 : 0, peakFreq: leadFreq },
    pad: { energy: padEnergy, flatness: padEnergy > 0.1 ? 0.1 : 1, crest: padEnergy > 0.1 ? 6 : 0 }
  }
}

function feed(tracker, fromMs, toMs, makeRegions) {
  for (let t = fromMs; t <= toMs; t += STEP) tracker.push(makeRegions(t), t)
}

describe('SustainTracker', () => {
  test('stable tone holds only after minHoldStartMs; tension grows monotonically toward 1', () => {
    const tracker = new SustainTracker()
    feed(tracker, 0, 2000, () => regions({ leadEnergy: 0.6 }))
    assert.equal(tracker.sample(200, 0).isHolding, false)
    assert.equal(tracker.sample(200 + HOLD_CRITERIA.minHoldStartMs, 0).isHolding, true)
    const t1 = tracker.sample(500, 0).tension
    const t2 = tracker.sample(1000, 0).tension
    const t3 = tracker.sample(1800, 0).tension
    assert.ok(t1 < t2 && t2 < t3 && t3 < 1, `tensions ${t1} ${t2} ${t3}`)
  })

  test('short transients never trigger a hold', () => {
    const tracker = new SustainTracker()
    let everHolding = false
    for (let t = 0; t <= 2000; t += STEP) {
      const burst = t % 300 < 50
      tracker.push(
        burst
          ? { bass: { energy: 0.2, flatness: 0.3, crest: 4 }, lead: { energy: 0.9, flatness: 0.3, crest: 4, peakFreq: 440 }, pad: { energy: 0.1, flatness: 0.5, crest: 3 } }
          : { bass: { energy: 0.02, flatness: 0.9, crest: 1 }, lead: { energy: 0.02, flatness: 0.9, crest: 1, peakFreq: 440 }, pad: { energy: 0.02, flatness: 0.9, crest: 1 } },
        t
      )
      if (t % 100 === 0 && tracker.sample(t, 0).isHolding) everHolding = true
    }
    assert.equal(everHolding, false)
  })

  test('broadband noise never counts as tonal hold', () => {
    const tracker = new SustainTracker()
    const noise = {
      bass: { energy: 0.5, flatness: 0.87, crest: 2.8, peakFreq: 60 },
      lead: { energy: 0.5, flatness: 0.87, crest: 2.8, peakFreq: 900 },
      pad: { energy: 0.5, flatness: 0.85, crest: 2.8 }
    }
    feed(tracker, 0, 2000, () => noise)
    const snap = tracker.sample(2000, 0)
    assert.equal(snap.isHolding, false)
    assert.equal(snap.lead, 0)
    assert.equal(snap.bass, 0)
  })

  test('short dip within grace does not break a hold; longer drop ends it', () => {
    const tracker = new SustainTracker()
    const sine = () => regions({ leadEnergy: 0.6 })
    const dip = () => regions({ leadEnergy: 0.02 })
    feed(tracker, 0, 775, sine)
    feed(tracker, 800, 850, dip) // 75 ms Dip < grace
    feed(tracker, 875, 1175, sine)
    assert.equal(tracker.sample(1175, 0).isHolding, true)
    feed(tracker, 1200, 1450, dip)
    assert.equal(tracker.sample(1300, 0).isHolding, true) // noch in der Grace-Zeit
    assert.equal(tracker.sample(1450, 0).isHolding, false)
  })

  test('long tone emits exactly one release after ending', () => {
    const tracker = new SustainTracker()
    feed(tracker, 0, 1500, () => regions({ leadEnergy: 0.6 }))
    feed(tracker, 1525, 2200, () => regions({ leadEnergy: 0.02 }))
    const a = tracker.sample(1900, 0)
    const b = tracker.sample(2200, 0)
    assert.equal(a.releaseSeq, 1)
    assert.equal(b.releaseSeq, 1)
    assert.ok(a.tail > 0, 'release tail should still be audible right after ending')
    assert.ok(b.tail < a.tail)
  })

  test('pitch norm rises with frequency (220 Hz vs 880 Hz)', () => {
    const low = new SustainTracker()
    feed(low, 0, 1000, () => regions({ leadEnergy: 0.6, leadFreq: 220 }))
    const high = new SustainTracker()
    feed(high, 0, 1000, () => regions({ leadEnergy: 0.6, leadFreq: 880 }))
    const lo = low.sample(1000, 0).pitchNorm
    const hi = high.sample(1000, 0).pitchNorm
    assert.ok(hi > lo + 0.15, `220Hz=${lo} 880Hz=${hi}`)
  })

  test('frequency modulation increases vibrato vs a steady tone', () => {
    const stable = new SustainTracker()
    feed(stable, 0, 2500, () => regions({ leadEnergy: 0.6, leadFreq: 440 }))
    const modulated = new SustainTracker()
    feed(modulated, 0, 2500, (t) =>
      regions({ leadEnergy: 0.6, leadFreq: 440 * (1 + 0.03 * Math.sin((2 * Math.PI * 5.5 * t) / 1000)) })
    )
    const vibStable = stable.sample(2500, 0).vibrato
    const vibMod = modulated.sample(2500, 0).vibrato
    assert.ok(vibMod > vibStable + 0.06, `stable=${vibStable} modulated=${vibMod}`)
  })
})

describe('AudioReactiveEngine sustain integration', () => {
  test('visualOffsetMs delays hold signals; release fires exactly once', () => {
    const engine = new AudioReactiveEngine({ offsetMs: 300 })
    const flatBands = new Array(24).fill(0.05)
    const sine = regions({ leadEnergy: 0.6 })
    const drop = regions({ leadEnergy: 0.02 })
    let holdingAt250 = null
    let holdingAt700 = null
    for (let t = 0; t <= 1500; t += STEP) {
      engine.pushFrame(flatBands, 0.05, t, 0, sine)
      const state = engine.update(t)
      if (t === 250) holdingAt250 = state.isHolding
      if (t === 700) holdingAt700 = state.isHolding
    }
    assert.equal(holdingAt250, false)
    assert.equal(holdingAt700, true)

    let releases = 0
    let sawPulse = false
    for (let t = 1525; t <= 2600; t += STEP) {
      engine.pushFrame(flatBands, 0.05, t, 0, drop)
      const state = engine.update(t)
      if (state.holdReleased) releases += 1
      if (state.holdReleasePulse > 0.1) sawPulse = true
    }
    assert.equal(releases, 1)
    assert.ok(sawPulse)
  })

  test('clampVisualHoldScale', () => {
    assert.equal(clampVisualHoldScale(undefined), 1)
    assert.equal(clampVisualHoldScale(0), 0)
    assert.equal(clampVisualHoldScale(0.5), 0.5)
    assert.equal(clampVisualHoldScale(2), 1)
    assert.equal(clampVisualHoldScale(-1), 0)
  })
})

describe('computeSustainFeatures (main process)', () => {
  function sine(freq, amp = 0.9) {
    const s = new Float32Array(2048)
    for (let i = 0; i < s.length; i += 1) s[i] = amp * Math.sin((2 * Math.PI * freq * i) / 22050)
    return s
  }
  function noise() {
    let seed = 123456789
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 4294967296
    }
    const s = new Float32Array(2048)
    for (let i = 0; i < s.length; i += 1) s[i] = (rand() * 2 - 1) * 0.3
    return s
  }

  test('sine 220 Hz: tonal lead with accurate peak frequency', () => {
    const f = computeSustainFeatures(sine(220))
    assert.ok(f.lead.peakFreq > 214 && f.lead.peakFreq < 226, `peak ${f.lead.peakFreq}`)
    assert.ok(f.lead.flatness < 0.2, `flatness ${f.lead.flatness}`)
    assert.ok(f.lead.crest > 10, `crest ${f.lead.crest}`)
    assert.ok(f.lead.energy > 0.3, `energy ${f.lead.energy}`)
  })

  test('broadband noise: high flatness in all regions', () => {
    const f = computeSustainFeatures(noise())
    assert.ok(f.lead.flatness > 0.7, `lead flatness ${f.lead.flatness}`)
    assert.ok(f.bass.flatness > 0.7, `bass flatness ${f.bass.flatness}`)
  })

  test('sine 55 Hz lands in the bass region', () => {
    const f = computeSustainFeatures(sine(55))
    assert.ok(f.bass.energy > 0.4, `bass energy ${f.bass.energy}`)
    assert.ok(f.bass.peakFreq > 48 && f.bass.peakFreq < 62, `peak ${f.bass.peakFreq}`)
    assert.ok(f.bass.flatness < 0.35)
  })
})
