import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  AudioReactiveEngine,
  applyDebugFilter,
  frameCapturePerfTime
} from '../src/renderer/src/visuals/audioEngine.ts'
import {
  INPUT_AUTO_GAIN,
  InputAutoGain,
  binForHz,
  computeBandsAndKick,
  computePeak,
  computePercussionLevels,
  computeRms,
  computeSustainFeatures
} from '../src/main/visualizer.ts'
import { springStep, expApproach } from '../src/renderer/src/visuals/physics.ts'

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
const BASS = () => bandsWith(0.95, 0.95, 0.05, 0.02)
const HAT = () => bandsWith(0.04, 0.05, 0.08, 0.88)
const SNARE = () => bandsWith(0.05, 0.06, 0.95, 0.12)

const HOLD_SINE = {
  bass: { energy: 0.02, flatness: 1, crest: 0 },
  lead: { energy: 0.6, flatness: 0.08, crest: 8, peakFreq: 440 },
  pad: { energy: 0.02, flatness: 1, crest: 0 }
}
const HOLD_SILENCE = {
  bass: { energy: 0.01, flatness: 1, crest: 0 },
  lead: { energy: 0.01, flatness: 1, crest: 0 },
  pad: { energy: 0.01, flatness: 1, crest: 0 }
}

function sineFrame(freq, sampleRate, amp = 0.9) {
  const samples = new Float32Array(2048)
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate)
  }
  return samples
}

describe('Visuals Sync Overhaul – synthetische Signale', () => {
  test('120 BPM 4/4 pure kick: genau 1 Kick / 500 ms, keine Doppel-Trigger, barBeat 0..3', () => {
    const engine = new AudioReactiveEngine()
    const beatMs = 60000 / 120
    let prev = {}
    const kickTimes = []
    const barBeats = []

    for (let t = 0; t < 1000; t += 20) {
      engine.pushFrame(LOW(), 0.05, t, 0.02)
      engine.update(t)
    }

    for (let t = 1000; t <= 3000; t += 10) {
      const isKick = Math.abs((t - 1000) % beatMs) < 5 || Math.abs(((t - 1000) % beatMs) - beatMs) < 5
      engine.pushFrame(isKick ? KICK() : LOW(), isKick ? 0.5 : 0.05, t, isKick ? 0.85 : 0.02)
      const s = engine.update(t)
      if (s.kick && !prev.kick) {
        kickTimes.push(Math.round(t))
        barBeats.push(s.barBeat)
      }
      prev = s
    }

    assert.ok(kickTimes.length >= 4, `Erwartet ≥4 Kicks, erhalten ${kickTimes.length}`)
    for (let i = 1; i < kickTimes.length; i += 1) {
      const diff = kickTimes[i] - kickTimes[i - 1]
      assert.ok(Math.abs(diff - 500) <= 25, `Kick-Intervall ${diff} ms statt ~500 ms`)
    }
    assert.deepEqual(barBeats.slice(0, 4), [0, 1, 2, 3])
  })

  test('90 BPM Bassline + 1/16-Hats: Hats korrumpieren weder BPM noch Kick, Confidence ≥ 0.7', () => {
    const beatMs = 60000 / 90
    const hatMs = beatMs / 4
    const engine = new AudioReactiveEngine()
    let prev = {}
    let kicks = 0
    let hats = 0

    for (let t = 0; t < 1000; t += 20) {
      engine.pushFrame(LOW(), 0.05, t, 0.02)
      engine.update(t)
    }

    for (let t = 1000; t <= 7000; t += 10) {
      const nearestKick = Math.abs((t - 1000) / beatMs - Math.round((t - 1000) / beatMs)) * beatMs < 5
      const nearestHat = Math.abs((t - 1000) / hatMs - Math.round((t - 1000) / hatMs)) * hatMs < 5
      let bands = LOW()
      let rms = 0.05
      let kickLevel = 0.02
      if (nearestKick) {
        bands = KICK()
        rms = 0.45
        kickLevel = 0.85
      } else if (nearestHat) {
        bands = HAT()
        rms = 0.3
        kickLevel = 0.03
      }
      engine.pushFrame(bands, rms, t, kickLevel)
      const s = engine.update(t)
      if (s.kick && !prev.kick) kicks += 1
      if (s.hat && !prev.hat) hats += 1
      prev = s
    }

    const finalState = engine.update(7010)
    assert.ok(kicks >= 8 && kicks <= 10, `Erwartet ~9 Kicks, erhalten ${kicks}`)
    assert.ok(hats > 25, `Erwartet viele Hats, erhalten ${hats}`)
    assert.ok(finalState.bpm !== null && Math.abs(finalState.bpm - 90) < 3, `BPM-Schätzung ${finalState.bpm}`)
    assert.ok(finalState.bpmConfidence >= 0.7, `BPM-Confidence zu niedrig: ${finalState.bpmConfidence}`)
  })

  test('Rauschen + Stille: 0 Kick/Hold/Drop-Trigger über mehrere Seeds', () => {
    for (const seed of [1, 12345, 99999]) {
      const engine = new AudioReactiveEngine()
      let st = seed
      const rnd = () => {
        st = (st * 1664525 + 1013904223) >>> 0
        return st / 4294967296
      }
      const triggers = { kick: 0, snare: 0, hat: 0, drop: 0, hold: 0 }
      let prev = {}
      for (let t = 0; t <= 5000; t += 25) {
        const active = t < 2000 || (t >= 3000 && t < 4000)
        const bands = active ? Array.from({ length: 24 }, () => 0.2 + rnd() * 0.6) : new Array(24).fill(0.01)
        const rms = active ? 0.35 : 0.01
        engine.pushFrame(
          bands,
          rms,
          t,
          active ? 0.2 : 0.01,
          active
            ? {
                bass: { energy: 0.5, flatness: 0.88, crest: 2.2 },
                lead: { energy: 0.5, flatness: 0.88, crest: 2.2 },
                pad: { energy: 0.5, flatness: 0.88, crest: 2.2 }
              }
            : undefined
        )
        const s = engine.update(t)
        if (s.kick && !prev.kick) triggers.kick += 1
        if (s.snare && !prev.snare) triggers.snare += 1
        if (s.hat && !prev.hat) triggers.hat += 1
        if (s.drop) triggers.drop += 1
        if (s.isHolding) triggers.hold += 1
        prev = s
      }
      assert.equal(triggers.kick, 0, `Seed ${seed}: unerwartete Kicks`)
      assert.equal(triggers.snare, 0, `Seed ${seed}: unerwartete Snares`)
      assert.equal(triggers.hat, 0, `Seed ${seed}: unerwartete Hats`)
      assert.equal(triggers.drop, 0, `Seed ${seed}: unerwartete Drops`)
      assert.equal(triggers.hold, 0, `Seed ${seed}: unerwarteter Hold`)
    }
  })

  test('Langer leadHold + Pause: sauberer Anstieg, stabiler Hold, genau ein weicher Release', () => {
    const engine = new AudioReactiveEngine()
    let releases = 0
    let sawTail = false
    let holdSeen = false
    for (let t = 0; t <= 3000; t += 25) {
      const isHold = t >= 200 && t <= 1800
      engine.pushFrame(
        new Array(24).fill(isHold ? 0.5 : 0.05),
        isHold ? 0.35 : 0.05,
        t,
        0.02,
        isHold ? HOLD_SINE : HOLD_SILENCE
      )
      const s = engine.update(t)
      if (s.isHolding) holdSeen = true
      if (s.holdReleased) releases += 1
      if (s.holdTail > 0.05) sawTail = true
    }
    assert.ok(holdSeen, 'Hold wurde nie erkannt')
    assert.equal(releases, 1, `Erwartet genau 1 Release, erhalten ${releases}`)
    assert.ok(sawTail, 'holdTail sollte nach dem Release kurz nachklingen')
  })
})

describe('Visuals Sync Overhaul – Sample-Rate, Physik, Offset, Debug', () => {
  test('48 kHz und 44.1 kHz bilden dieselbe Frequenz auf ihren jeweiligen Bin ab', () => {
    for (const freq of [55, 440, 2000]) {
      for (const sampleRate of [44100, 48000]) {
        const bin = binForHz(freq, 2048, sampleRate)
        const reconstructed = (bin * sampleRate) / 2048
        const halfBin = sampleRate / 2048 / 2
        assert.ok(
          Math.abs(reconstructed - freq) <= halfBin + 1e-9,
          `${sampleRate} Hz / ${freq} Hz: Bin ${bin} → ${reconstructed} Hz (Toleranz ${halfBin})`
        )
      }
    }
  })

  test('48 kHz und 44.1 kHz liefern dieselben Sustain-Features für Sinustöne', () => {
    for (const freq of [55, 440, 2000]) {
      const f44 = computeSustainFeatures(sineFrame(freq, 44100), 44100)
      const f48 = computeSustainFeatures(sineFrame(freq, 48000), 48000)
      const region = freq < 120 ? 'bass' : 'lead'
      assert.ok(Math.abs(f44[region].peakFreq - freq) < 6, `${freq} Hz @44.1k: Peak ${f44[region].peakFreq}`)
      assert.ok(Math.abs(f48[region].peakFreq - freq) < 6, `${freq} Hz @48k: Peak ${f48[region].peakFreq}`)
      assert.ok(Math.abs(f44[region].energy - f48[region].energy) < 0.15, `${freq} Hz: Energie-Differenz zu groß`)
    }
  })

  test('Feder- und Exp-Glättung: identische 1-s-Kurve bei 60 Hz und 120 Hz', () => {
    const params = { stiffness: 120, damping: 11 }
    const traceSpring = (fps) => {
      let st = { value: 0, vel: 0 }
      const dt = 1 / fps
      for (let i = 1; i <= fps; i += 1) st = springStep(st, 1, dt, params.stiffness, params.damping)
      return st.value
    }
    const s60 = traceSpring(60)
    const s120 = traceSpring(120)
    assert.ok(Math.abs(s60 - s120) < 1e-4, `Feder-Divergenz: 60 Hz=${s60}, 120 Hz=${s120}`)

    const traceExp = (fps) => {
      let v = 0
      const dt = 1 / fps
      for (let i = 1; i <= fps; i += 1) v = expApproach(v, 1, dt, 0.3)
      return v
    }
    const e60 = traceExp(60)
    const e120 = traceExp(120)
    assert.ok(Math.abs(e60 - e120) < 1e-4, `Exp-Divergenz: 60 Hz=${e60}, 120 Hz=${e120}`)
  })

  test('Signierter Offset: positiv verzögert, negativ zieht vor; Reglerwechsel verschiebt Pending-Events', () => {
    const delayed = new AudioReactiveEngine({ offsetMs: 300 })
    delayed.pushFrame(LOW(), 0.05, 0, 0.02)
    delayed.pushFrame(KICK(), 0.5, 1000, 0.85)
    assert.equal(delayed.update(1000).kick, false)
    delayed.setOffsetMs(100)
    assert.equal(delayed.update(1090).kick, false)
    const due = delayed.update(1100)
    assert.equal(due.kick, true)
    assert.equal(due.kickCount, 1)

    const advanced = new AudioReactiveEngine({ offsetMs: -300 })
    advanced.pushFrame(LOW(), 0.05, 0, 0.02)
    advanced.pushFrame(KICK(), 0.5, 1000, 0.85)
    const early = advanced.update(800)
    assert.equal(early.kick, true, 'Negativer Offset sollte den Kick vorziehen')
  })

  test('½-Beat-Nudge verschiebt beatPhase um +0.5 und flippt beim zweiten Aufruf zurück', () => {
    const engine = new AudioReactiveEngine()
    engine.pushFrame(LOW(), 0.05, 0, 0.02)
    const p0 = engine.update(500).beatPhase
    engine.nudgeHalfBeat()
    const p1 = engine.update(500).beatPhase
    const p2bar = engine.update(500).barPhase
    const p0bar = p0 / 4
    assert.ok(Math.abs(((p1 - p0 + 1) % 1) - 0.5) < 1e-6, `Nudge: p0=${p0}, p1=${p1}`)
    assert.ok(Math.abs(((p2bar - p0bar + 1) % 1) - 0.125) < 1e-6, `barPhase-Nudge: ${p0bar} → ${p2bar}`)
    engine.nudgeHalfBeat()
    const p2 = engine.update(500).beatPhase
    assert.ok(Math.abs(p2 - p0) < 1e-6, `Nudge-Flip: p0=${p0}, p2=${p2}`)
  })

  test('Debug-Isolationsfilter trennt Kick, Sustain und Beat-Grid', () => {
    const base = {
      ...new AudioReactiveEngine().update(0),
      kick: true,
      kickPulse: 0.8,
      snare: true,
      snarePulse: 0.7,
      hat: true,
      hatPulse: 0.6,
      beat: true,
      beatPulse: 0.5,
      beatPhase: 0.25,
      triggerPulse: 0.4,
      impactPulse: 0.3,
      isHolding: true,
      leadHold: 0.7,
      bassHold: 0.4,
      padHold: 0.3,
      holdTail: 0.2,
      drop: true,
      dropPulse: 0.6,
      dropShockPulse: 0.5,
      snareAccentPulse: 0.9,
      heroActive: true
    }

    assert.equal(applyDebugFilter(base, 'all'), base)

    const kick = applyDebugFilter(base, 'kick')
    assert.equal(kick.kick, true)
    assert.equal(kick.kickPulse, 0.8)
    assert.equal(kick.snare, false)
    assert.equal(kick.hat, false)
    assert.equal(kick.beat, false)
    assert.equal(kick.triggerPulse, 0)
    assert.equal(kick.isHolding, false)
    assert.equal(kick.drop, false)
    assert.equal(kick.heroActive, false)

    const sustain = applyDebugFilter(base, 'sustain')
    assert.equal(sustain.kick, false)
    assert.equal(sustain.snare, false)
    assert.equal(sustain.hat, false)
    assert.equal(sustain.beat, false)
    assert.equal(sustain.isHolding, true)
    assert.equal(sustain.leadHold, 0.7)

    const grid = applyDebugFilter(base, 'beat-grid')
    assert.equal(grid.kick, false)
    assert.equal(grid.snare, false)
    assert.equal(grid.hat, false)
    assert.equal(grid.isHolding, false)
    assert.equal(grid.beat, true)
    assert.equal(grid.beatPulse, 0.5)
    assert.equal(grid.beatPhase, 0.25)
  })

  test('BPM-Confidence-Gate: keine freien Sub-Beat-Trigger vor Confidence ≥ 0.7', () => {
    const engine = new AudioReactiveEngine()
    engine.setReactionsPerBeat(4)
    let prev = {}
    const events = []
    for (let t = 0; t <= 4200; t += 20) {
      const on = t >= 1000 && t <= 4000 && (t - 1000) % 500 === 0
      engine.pushFrame(on ? BASS() : LOW(), on ? 0.5 : 0.05, t, on ? 0.85 : 0.02)
      const s = engine.update(t)
      if (s.triggerCount !== prev.triggerCount) {
        events.push({ t, kick: s.kick, conf: s.bpmConfidenceRaw, count: s.triggerCount })
      }
      prev = s
    }
    const early = events.filter((e) => e.t >= 1000 && e.t < 2500)
    assert.ok(early.length > 0, 'Kick-Trigger fehlen')
    assert.ok(early.every((e) => e.kick), `Sub-Beat-Trigger ohne Confidence: ${JSON.stringify(early)}`)
    const late = events.filter((e) => e.t >= 2600 && !e.kick)
    assert.ok(late.length > 0, 'Nach Confidence ≥ 0.7 sollten Sub-Beat-Trigger laufen')
    assert.ok(late.every((e) => e.conf >= 0.7), 'Sub-Beat-Trigger unter Confidence-Schwelle')
  })

  test('Onset-Refractory: Kick 240 ms, Snare 200 ms, Hat 75 ms', () => {
    const engine = new AudioReactiveEngine()
    let kicks = 0
    let snares = 0
    let hats = 0
    let prev = {}
    const feed = (t, bands, rms, kickLevel = 0.02) => {
      engine.pushFrame(bands, rms, t, kickLevel)
      const s = engine.update(t)
      if (s.kick && !prev.kick) kicks += 1
      if (s.snare && !prev.snare) snares += 1
      if (s.hat && !prev.hat) hats += 1
      prev = s
    }
    for (let t = 0; t < 1000; t += 20) feed(t, LOW(), 0.05)
    // Kicks 100 ms auseinander → nur einer
    feed(1000, KICK(), 0.5, 0.85)
    feed(1020, LOW(), 0.05)
    feed(1100, KICK(), 0.5, 0.85)
    assert.equal(kicks, 1, `Kick-Refractory verletzt: ${kicks}`)
    // Snares 100 ms auseinander → nur einer
    feed(2000, SNARE(), 0.4)
    feed(2020, LOW(), 0.05)
    feed(2100, SNARE(), 0.4)
    assert.equal(snares, 1, `Snare-Refractory verletzt: ${snares}`)
    // Hats 40 ms auseinander → nur einer
    feed(3000, HAT(), 0.35)
    feed(3020, LOW(), 0.05)
    feed(3040, HAT(), 0.35)
    assert.equal(hats, 1, `Hat-Refractory verletzt: ${hats}`)
  })

  test('Hero-Exklusivität: Drop-Schock bricht laufenden Snare-Akzent ab', () => {
    const engine = new AudioReactiveEngine()
    let accentBeforeDrop = false
    let dropShock = 0
    let accentAtDrop = 1
    let heroAtDrop = false
    for (let t = 0; t <= 3500; t += 20) {
      let bands = LOW()
      let rms = 0.05
      let kick = 0.02
      if (t >= 3000) {
        bands = BASS()
        rms = 0.55
        kick = 0.8
      }
      if (t === 3100 || t === 3200) {
        bands = SNARE()
        rms = 0.4
        kick = 0.05
      }
      engine.pushFrame(bands, rms, t, kick)
      const s = engine.update(t)
      if (t === 3100 && s.snareAccentPulse > 0.5) accentBeforeDrop = true
      if (s.drop) {
        dropShock = s.dropShockPulse
        accentAtDrop = s.snareAccentPulse
        heroAtDrop = s.heroActive
      }
    }
    assert.ok(accentBeforeDrop, 'Snare-Akzent vor dem Drop fehlt')
    assert.ok(dropShock > 0.5, `Drop-Schock zu schwach: ${dropShock}`)
    assert.equal(accentAtDrop, 0, 'Snare-Akzent muss beim Drop abgebrochen werden')
    assert.equal(heroAtDrop, true, 'Drop-Schock muss als Hero aktiv sein')
  })

  test('InputAutoGain: hebt leisen Monitor an, lässt Stille aus und begrenzt Spitzen', () => {
    // Reine Stille / Grundrauschen unter dem Gate: kein Boost.
    const silent = new InputAutoGain()
    let silentGain = 1
    for (let i = 0; i < 100; i += 1) silentGain = silent.update(0.0004, 0.0012, 23.2)
    assert.equal(silentGain, 1, 'Stille darf nicht verstärkt werden')

    // Leiser Monitor (RMS 0.01, Peak 0.04): Boost bis nahe targetRms, ohne targetPeak zu reißen.
    const quiet = new InputAutoGain()
    let gain = 1
    for (let i = 0; i < 120; i += 1) gain = quiet.update(0.01, 0.04, 23.2)
    assert.ok(gain > 8 && gain <= INPUT_AUTO_GAIN.maxGain, `Boost zu klein: ${gain}`)
    assert.ok(0.04 * gain <= INPUT_AUTO_GAIN.targetPeak + 1e-9, `Peak überschritten: ${0.04 * gain}`)

    // Plötzlicher lauter Transient bei hohem Boost wird auf targetPeak begrenzt.
    const limited = quiet.update(0.02, 0.2, 23.2)
    assert.ok(limited <= INPUT_AUTO_GAIN.targetPeak / 0.2 + 1e-9, `Limiter griff nicht: ${limited}`)

    // Laute Quelle: Gain bleibt 1 (keine Absenkung).
    const loud = new InputAutoGain()
    assert.equal(loud.update(0.25, 0.6, 23.2), 1)
  })

  test('Auto-Gain: leiser 120-BPM-Loopback-Kick wird als Live-Musik erkannt statt dauerhaft quiet', () => {
    const sr = 22050
    const fft = 2048
    const hop = 512
    const hopMs = (hop / sr) * 1000
    // Sehr leiser 120-BPM-Kick (Rohpeak ≈ 0,04 wie bei niedriger Spotify-Lautstärke).
    const total = sr * 5
    const pcm = new Float32Array(total + fft)
    for (let i = 0; i < total; i += 1) {
      const t = i / sr
      const phase = (t % 0.5) / 0.5
      const kick = phase < 0.18 ? Math.exp(-phase * 18) * 0.035 * Math.sin((2 * Math.PI * 62 * i) / sr) : 0
      const bed = 0.003 * Math.sin((2 * Math.PI * 110 * i) / sr)
      pcm[i] = kick + bed
    }

    const run = (useAgc) => {
      const agc = new InputAutoGain()
      const engine = new AudioReactiveEngine()
      const states = {}
      let kicks = 0
      let prevKick = false
      let maxRms = 0
      let maxPeak = 0
      let frames = 0
      for (let pos = 0; pos + fft <= pcm.length; pos += hop) {
        const raw = pcm.subarray(pos, pos + fft)
        const rawRms = computeRms(raw.subarray(0, hop))
        const rawPeak = computePeak(raw)
        const gain = useAgc ? agc.update(rawRms, rawPeak, hopMs) : 1
        const win = new Float32Array(fft)
        for (let i = 0; i < fft; i += 1) win[i] = raw[i] * gain
        const { bands, kick } = computeBandsAndKick(win, 24, sr)
        const rms = computeRms(win.subarray(0, hop))
        const peak = computePeak(win)
        maxRms = Math.max(maxRms, rms)
        maxPeak = Math.max(maxPeak, peak)
        const t = 1000 + frames * hopMs
        engine.pushFrame(bands, rms, t, kick, computeSustainFeatures(win, sr), {
          sampleRate: sr,
          peak,
          clipped: rawPeak >= 0.98
        })
        const s = engine.update(t)
        states[s.songState] = (states[s.songState] ?? 0) + 1
        if (s.kick && !prevKick) kicks += 1
        prevKick = s.kick
        frames += 1
      }
      const last = engine.update(1000 + frames * hopMs)
      return { states, kicks, maxRms, maxPeak, last }
    }

    const raw = run(false)
    assert.ok(raw.maxRms < 0.04, `Testsignal zu laut: ${raw.maxRms}`)
    assert.equal(raw.kicks, 0, 'Ohne Auto-Gain wird der leise Kick nicht erkannt')
    assert.equal(raw.last.bpm, null, 'Ohne Auto-Gain darf kein Tempo erkannt werden')
    assert.ok((raw.states.quiet ?? 0) > 0)

    const boosted = run(true)
    const totalFrames = Object.values(boosted.states).reduce((a, b) => a + b, 0)
    assert.ok(boosted.maxRms > 0.1, `AGC-Boost zu schwach: RMS ${boosted.maxRms}`)
    assert.ok(boosted.maxPeak <= INPUT_AUTO_GAIN.targetPeak + 0.05, `AGC-Peak zu hoch: ${boosted.maxPeak}`)
    assert.ok(boosted.kicks >= 6, `Kicks fehlen trotz AGC: ${boosted.kicks}`)
    assert.ok((boosted.states.quiet ?? 0) < 0.25 * totalFrames, `Zustand bleibt quiet: ${JSON.stringify(boosted.states)}`)
    assert.ok(boosted.last.bpm !== null && Math.abs(boosted.last.bpm - 120) < 8, `BPM unplausibel: ${boosted.last.bpm}`)
    assert.ok(boosted.last.bpmConfidence >= 0.7, `Confidence zu niedrig: ${boosted.last.bpmConfidence}`)
    assert.equal(boosted.last.source, 'live')
  })

  test('computePercussionLevels trennt Snare- und Hat-Frequenzbereiche bei 44,1/48 kHz', () => {
    const tone = (freq, sampleRate) => {
      const samples = new Float32Array(2048)
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] = 0.12 * Math.sin((2 * Math.PI * freq * i) / sampleRate)
      }
      return samples
    }
    const byRate = {}
    for (const sr of [44100, 48000]) {
      const snareTone = computePercussionLevels(tone(2000, sr), sr)
      const hatTone = computePercussionLevels(tone(8500, sr), sr)
      assert.ok(snareTone.snare > 0.12, `${sr} Hz: Snare-Ton zu schwach (${snareTone.snare})`)
      assert.ok(snareTone.hat < 0.08, `${sr} Hz: Snare-Ton leckt in Hat (${snareTone.hat})`)
      assert.ok(hatTone.hat > 0.12, `${sr} Hz: Hat-Ton zu schwach (${hatTone.hat})`)
      assert.ok(hatTone.snare < 0.08, `${sr} Hz: Hat-Ton leckt in Snare (${hatTone.snare})`)
      byRate[sr] = { snare: snareTone.snare, hat: hatTone.hat }
    }
    assert.ok(Math.abs(byRate[44100].snare - byRate[48000].snare) < 0.1, 'Snare-Level sample-rate-abhängig')
    assert.ok(Math.abs(byRate[44100].hat - byRate[48000].hat) < 0.1, 'Hat-Level sample-rate-abhängig')
  })

  test('Auto-Gain + Main-Features: Snare und Hat werden im leisen 120-BPM-Mix erkannt', () => {
    const sr = 22050
    const fft = 2048
    const hop = 512
    const hopMs = (hop / sr) * 1000
    const beat = 0.5
    const total = sr * 8
    let state = 1234567
    const rnd = () => {
      state = (state * 1664525 + 1013904223) >>> 0
      return (state / 4294967296) * 2 - 1
    }
    const pcm = new Float32Array(total)
    let expectedSnares = 0
    let expectedHats = 0
    const add = (type, startSec, amp) => {
      const start = Math.floor(startSec * sr)
      if (start < 0 || start >= total) return
      if (type === 'kick') {
        for (let i = 0; i < Math.floor(sr * 0.25) && start + i < total; i += 1) {
          const t = i / sr
          pcm[start + i] += amp * Math.exp(-t * 18) * Math.sin((2 * Math.PI * 58 * i) / sr)
        }
      } else if (type === 'snare') {
        expectedSnares += 1
        let prev = 0
        for (let i = 0; i < Math.floor(sr * 0.18) && start + i < total; i += 1) {
          const t = i / sr
          const n = rnd()
          const hp = n - prev * 0.7
          prev = n
          pcm[start + i] +=
            amp *
            Math.exp(-t * 28) *
            (0.55 * n + 0.35 * hp + 0.25 * Math.sin((2 * Math.PI * 190 * i) / sr))
        }
      } else {
        expectedHats += 1
        let p1 = 0
        let p2 = 0
        for (let i = 0; i < Math.floor(sr * 0.07) && start + i < total; i += 1) {
          const t = i / sr
          const n = rnd()
          const hp = n - 2 * p1 + p2
          p2 = p1
          p1 = n
          pcm[start + i] += amp * Math.exp(-t * 75) * hp * 0.8
        }
      }
    }
    for (let bar = 0; bar < 16; bar += 1) {
      const t = bar * beat
      add('kick', t, bar % 2 === 0 ? 0.32 : 0.28)
      if (bar % 2 === 1) add('snare', t, 0.22)
      add('hat', t, 0.12)
      add('hat', t + beat / 2, 0.08)
    }
    // Leiser Loopback-Pegel wie im echten Monitor (AGC muss greifen).
    for (let i = 0; i < pcm.length; i += 1) pcm[i] *= 0.2

    const agc = new InputAutoGain()
    const engine = new AudioReactiveEngine()
    let frames = 0
    let prev = {}
    let snares = 0
    let hats = 0
    for (let pos = 0; pos + fft <= pcm.length; pos += hop) {
      const raw = pcm.subarray(pos, pos + fft)
      const rawRms = computeRms(raw)
      const rawPeak = computePeak(raw)
      const gain = agc.update(rawRms, rawPeak, hopMs)
      const win = new Float32Array(fft)
      for (let i = 0; i < fft; i += 1) win[i] = raw[i] * gain
      const { bands, kick } = computeBandsAndKick(win, 24, sr)
      const percussion = computePercussionLevels(win, sr)
      const rms = computeRms(win)
      const peak = computePeak(win)
      const sustain = computeSustainFeatures(win, sr)
      const t = 1000 + frames * hopMs
      engine.pushFrame(bands, rms, t, kick, sustain, {
        sampleRate: sr,
        peak,
        clipped: rawPeak >= 0.98,
        snare: percussion.snare,
        hat: percussion.hat
      })
      const s = engine.update(t)
      if (s.snare && !prev.snare) snares += 1
      if (s.hat && !prev.hat) hats += 1
      prev = s
      frames += 1
    }
    assert.ok(snares >= expectedSnares - 1, `Snare fehlt: ${snares}/${expectedSnares}`)
    assert.ok(snares <= expectedSnares, `Zu viele Snares: ${snares}/${expectedSnares}`)
    assert.ok(hats >= expectedHats - 5, `Hats fehlen: ${hats}/${expectedHats}`)
    assert.ok(hats <= expectedHats, `Zu viele Hats: ${hats}/${expectedHats}`)
  })

  test('Breitbandrauschen (PCM) löst keine Snare-/Hat-Fehltreffer aus', () => {
    const sr = 22050
    const fft = 2048
    const hop = 512
    const hopMs = (hop / sr) * 1000
    for (const seed of [1, 123, 999]) {
      let state = seed
      const pcm = new Float32Array(sr * 4)
      for (let i = 0; i < pcm.length; i += 1) {
        state = (state * 1664525 + 1013904223) >>> 0
        pcm[i] = ((state / 4294967296) * 2 - 1) * 0.1
      }
      const agc = new InputAutoGain()
      const engine = new AudioReactiveEngine()
      let frames = 0
      let snares = 0
      let hats = 0
      let prev = {}
      for (let pos = 0; pos + fft <= pcm.length; pos += hop) {
        const raw = pcm.subarray(pos, pos + fft)
        const rawRms = computeRms(raw)
        const rawPeak = computePeak(raw)
        const gain = agc.update(rawRms, rawPeak, hopMs)
        const win = new Float32Array(fft)
        for (let i = 0; i < fft; i += 1) win[i] = raw[i] * gain
        const { bands, kick } = computeBandsAndKick(win, 24, sr)
        const percussion = computePercussionLevels(win, sr)
        const rms = computeRms(win)
        const peak = computePeak(win)
        const sustain = computeSustainFeatures(win, sr)
        const t = 1000 + frames * hopMs
        engine.pushFrame(bands, rms, t, kick, sustain, {
          sampleRate: sr,
          peak,
          clipped: rawPeak >= 0.98,
          snare: percussion.snare,
          hat: percussion.hat
        })
        const s = engine.update(t)
        if (s.snare && !prev.snare) snares += 1
        if (s.hat && !prev.hat) hats += 1
        prev = s
        frames += 1
      }
      assert.equal(snares, 0, `Seed ${seed}: unerwartete Snare bei Rauschen`)
      assert.equal(hats, 0, `Seed ${seed}: unerwartete Hat bei Rauschen`)
    }
  })

  test('frameCapturePerfTime rechnet Aufnahme-Wallclock auf die Renderer-Zeitachse um', () => {
    const perfTime = frameCapturePerfTime({ captureTsMs: 1000 }, 5000, 1150)
    assert.equal(perfTime, 4850)
    assert.equal(frameCapturePerfTime({}, 5000, 1150), 5000)
  })
})
