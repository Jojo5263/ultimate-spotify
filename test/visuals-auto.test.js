import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { AutoDirector, AUTO_SCENES, resolveAutoPool } from '../src/renderer/src/visuals/autoDirector.ts'
import { IlluminatiScene } from '../src/renderer/src/visuals/illuminatiScene.ts'
import { MlgScene, randomStartOffset } from '../src/renderer/src/visuals/mlgScene.ts'
import { QualityScaler } from '../src/renderer/src/visuals/quality.ts'

describe('AutoDirector', () => {
  test('song reset is deterministic and stable per song', () => {
    const director = new AutoDirector()
    const first = director.reset('spotify:track:aaa', 0)
    assert.ok(AUTO_SCENES.includes(first))
    assert.equal(director.reset('spotify:track:aaa', 5000), first)
    const other = director.reset('spotify:track:bbb', 6000)
    assert.ok(AUTO_SCENES.includes(other))
  })

  test('no switch before rotation time; crossfade progress is soft', () => {
    const director = new AutoDirector({ rotateSec: 10, minDwellSec: 2, crossfadeMs: 1000 })
    const start = director.reset('song-1', 0)
    assert.equal(director.update(9999, 0.5).changedTo, null)
    const decision = director.update(10000, 0.5)
    assert.ok(decision.changedTo !== null)
    assert.notEqual(decision.changedTo, start)
    assert.equal(director.transitionProgress(10000), 0)
    assert.equal(director.transitionProgress(10500), 0.5)
    // Während des Crossfades keine weitere Entscheidung.
    assert.equal(director.update(10400, 0.5).transitioning, true)
    assert.equal(director.update(10400, 0.5).changedTo, null)
  })

  test('minimum dwell prevents rapid switching even when rotation elapsed', () => {
    const director = new AutoDirector({ rotateSec: 1, minDwellSec: 12, crossfadeMs: 500 })
    director.reset('song-x', 0)
    let changes = 0
    for (let t = 1000; t <= 13000; t += 1000) {
      if (director.update(t, 0.5).changedTo) changes += 1
    }
    // Erster Wechsel bei der Mindest-Verweildauer (12 s), danach Ruhephase.
    assert.equal(changes, 1)
  })

  test('energy biases the next scene category', () => {
    const calm = new AutoDirector({ rotateSec: 10, minDwellSec: 0, crossfadeMs: 100 }, ['figures', 'fractal:julia', 'mix'])
    assert.equal(calm.current, 'figures')
    assert.equal(calm.update(10001, 0.1).changedTo, 'fractal:julia')

    const driven = new AutoDirector({ rotateSec: 10, minDwellSec: 0, crossfadeMs: 100 }, ['fractal:julia', 'mix', 'figures'])
    assert.equal(driven.current, 'fractal:julia')
    assert.equal(driven.update(10001, 0.9).changedTo, 'mix')
  })

  test('single-scene pool never switches', () => {
    const director = new AutoDirector({ rotateSec: 1, minDwellSec: 0 }, ['figures'])
    director.reset('song', 0)
    assert.equal(director.update(99999, 0.9).changedTo, null)
    assert.equal(director.current, 'figures')
  })
})

describe('resolveAutoPool (Auto-Szenen-Toggles aus den Einstellungen)', () => {
  test('undefined/leer = volle Standard-Rotation inkl. Illuminati & MLG', () => {
    assert.deepEqual(resolveAutoPool(undefined), [...AUTO_SCENES])
    assert.deepEqual(resolveAutoPool(null), [...AUTO_SCENES])
    assert.deepEqual(resolveAutoPool([]), [...AUTO_SCENES])
    assert.ok(AUTO_SCENES.includes('illuminati'))
    assert.ok(AUTO_SCENES.includes('mlg'))
  })

  test('Auswahl filtert in AUTO_SCENES-Reihenfolge, Unbekanntes wird ignoriert', () => {
    assert.deepEqual(resolveAutoPool(['mlg', 'figures', 'quatsch']), ['figures', 'mlg'])
    assert.deepEqual(resolveAutoPool(['fractal:waves']), ['fractal:waves'])
  })

  test('alles deaktiviert oder nur Müll = volle Rotation (nie leer)', () => {
    assert.deepEqual(resolveAutoPool(['gibts-nicht']), [...AUTO_SCENES])
  })

  test('Rotation erreicht im Auto-Modus auch Illuminati und MLG', () => {
    const director = new AutoDirector({ rotateSec: 1, minDwellSec: 0, crossfadeMs: 100 })
    const visited = new Set([director.reset('tour-song', 0)])
    for (let t = 1500; t <= 70000 && visited.size < AUTO_SCENES.length; t += 1500) {
      const d = director.update(t, 0.5)
      if (d.changedTo) visited.add(d.changedTo)
    }
    // Kontrast-Rotation darf bei mittlerer Energie einzelne Szenen
    // auslassen – Illuminati & MLG müssen aber drankommen.
    assert.ok(visited.has('illuminati'))
    assert.ok(visited.has('mlg'))
    assert.ok(visited.size >= 10, `Zu wenige Szenen besucht: ${visited.size}`)
  })

  test('setPool entfernt aktive Szene und wechselt zur ersten erlaubten', () => {
    const director = new AutoDirector({}, ['figures', 'mix'])
    director.reset('song-pool', 0)
    director.setPool(['mlg', 'figures'])
    assert.equal(director.current, 'mlg')
    director.setPool(['mlg', 'figures'])
    assert.equal(director.current, 'mlg')
  })
})

describe('Illuminati- und MLG-Szene (separat)', () => {
  const fakeAudio = {
    kickPulse: 0.8,
    snareAccentPulse: 0.5,
    hatPulse: 0.6,
    dropPulse: 0.9,
    bass: 0.7,
    isHolding: true,
    holdIntensity: 0.6,
    holdPitchNorm: 0.4
  }
  const fakeFx = {
    palette: { primary: [0.2, 0.8, 0.35], secondary: [0.85, 0.3, 0.75], accent: [1, 0.85, 0.25] },
    intensity: 1,
    pulseCap: 1,
    gentle: false,
    concert: true,
    reducedMotion: false,
    speed: 1,
    punchScale: 1.2,
    beamScale: 1,
    holdScale: 1
  }
  function fakeSceneRender(scene) {
    let calls = 0
    const gradient = { addColorStop: () => {} }
    const ctx = new Proxy({}, {
      get(_t, prop) {
        if (typeof prop === 'symbol') return undefined
        if (prop === 'createRadialGradient' || prop === 'createLinearGradient') return () => gradient
        return () => { calls += 1 }
      },
      set: () => true
    })
    const canvas = { width: 800, height: 450, getContext: () => ctx }
    scene.init({ figuresCanvas: canvas, bgHost: {}, animatedLayer: {} })
    scene.resize(800, 450, 1)
    for (let i = 0; i < 30; i += 1) {
      scene.update(0.016, fakeAudio, fakeFx)
      scene.render()
    }
    scene.dispose()
    return calls
  }

  test('Illuminati: eigene Szene, zeichnet Pyramide/Auge, KEINE Sonnenbrille', () => {
    const scene = new IlluminatiScene()
    assert.equal(scene.id, 'illuminati')
    assert.equal(scene.category, 'illuminati')
    assert.equal(scene.style.texture, true)
    assert.equal(scene.style.synthwave, true)
    const calls = fakeSceneRender(scene)
    assert.ok(calls > 40, `Render-Aufrufe zu wenige: ${calls}`)
    assert.equal(scene.shades, 0)
  })

  test('MLG: komplett eigene Szene (Montage-Look), Drop-Slam reagiert', () => {
    const scene = new MlgScene()
    assert.equal(scene.id, 'mlg')
    assert.equal(scene.category, 'mlg')
    const calls = fakeSceneRender(scene)
    assert.ok(calls > 40, `Render-Aufrufe zu wenige: ${calls}`)
    assert.ok(scene.dropSlam > 0.5, `Drop-Slam nicht aktiv: ${scene.dropSlam}`)
  })

  test('MLG: zufälliger Video-Startpunkt bei jedem Szenen-Eintritt', () => {
    assert.equal(randomStartOffset(30, () => 0), 0)
    assert.equal(randomStartOffset(30, () => 1), 28.5)
    assert.equal(randomStartOffset(30, () => 0.5), 14.25)
    assert.equal(randomStartOffset(NaN), 0)
    assert.equal(randomStartOffset(0), 0)
    for (const r of [0.13, 0.42, 0.97]) {
      const v = randomStartOffset(29.96, () => r)
      assert.ok(v >= 0 && v < 29.96, `Offset außerhalb: ${v}`)
    }
  })

  test('MLG: Spiegel-Chaos nur ohne Gentle/Reduced-Motion', () => {
    const scene = new MlgScene()
    const gentleFx = { ...fakeFx, gentle: true }
    for (let i = 0; i < 40; i += 1) {
      scene.update(0.1, fakeAudio, gentleFx)
      assert.equal(scene.chaosFlip, false)
    }
  })
})

describe('QualityScaler', () => {
  test('fixed levels cap DPR and resolution', () => {
    const low = new QualityScaler('low')
    assert.equal(low.dprCap, 1)
    assert.equal(low.multiplier, 0.55)
    assert.deepEqual(low.resolve(1000, 500, 3), { width: 550, height: 275 })

    const high = new QualityScaler('high')
    assert.equal(high.dprCap, 2)
    assert.deepEqual(high.resolve(1000, 500, 3), { width: 2000, height: 1000 })
  })

  test('auto steps down below 45 FPS and back up with headroom', () => {
    const scaler = new QualityScaler('auto')
    assert.equal(scaler.multiplier, 1)
    scaler.observeFps(30, 1)
    scaler.observeFps(30, 1)
    assert.equal(scaler.multiplier, 0.85)
    scaler.observeFps(30, 1)
    scaler.observeFps(30, 1)
    assert.equal(scaler.multiplier, 0.7)

    for (let i = 0; i < 5; i += 1) scaler.observeFps(60, 1)
    assert.equal(scaler.multiplier, 0.85)

    scaler.reset()
    assert.equal(scaler.multiplier, 1)
  })

  test('global DPR cap of 2 is never exceeded', () => {
    const scaler = new QualityScaler('high')
    assert.ok(scaler.effectiveDpr(4) <= 2)
  })
})
