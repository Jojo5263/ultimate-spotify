import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  CoverTileWave,
  RingBuffer,
  clampGrayScott,
  coverFallbackPixels,
  ensureGrayScottVariance,
  extractTypoWord,
  grayScottVariance,
  paletteCacheKey,
  pickContrasting,
  seedGrayScott,
  spectrumCentroid,
  stepGrayScott,
  terrainDetail,
  terrainRow,
  terrainScrollSpeed,
  waveDirectionForBar,
  xyMonoPoint,
  xyStereoPoint
} from '../src/renderer/src/visuals/viz13Logic.ts'
import { AutoDirector, AUTO_SCENES, SCENE_CATEGORIES, resolveAutoPool } from '../src/renderer/src/visuals/autoDirector.ts'
import { DrosteScene, GravitationalLensScene, LiquidChromeScene, MoireScene, RorschachScene } from '../src/renderer/src/visuals/shaderScenes.ts'
import {
  CoverTileWaveScene,
  FftTerrainScene,
  GrayScottScene,
  HalftoneScene,
  RuttEtraScene,
  SlitScanScene,
  TypoEchoScene,
  XyOscilloscopeScene
} from '../src/renderer/src/visuals/canvas13Scenes.ts'

describe('RingBuffer (Slit-Scan/Terrain)', () => {
  test('Wrap-Logik exakt: neueste zuerst, Kapazität fix', () => {
    const ring = new RingBuffer(4)
    for (const v of [1, 2, 3, 4, 5, 6]) ring.push(v)
    assert.equal(ring.length, 4)
    assert.equal(ring.capacity, 4)
    assert.deepEqual(ring.toArrayNewestFirst(), [6, 5, 4, 3])
    assert.equal(ring.getFromNewest(0), 6)
    assert.equal(ring.getFromNewest(3), 3)
    assert.equal(ring.getFromNewest(4), undefined)
    ring.push(7)
    assert.deepEqual(ring.toArrayNewestFirst(), [7, 6, 5, 4])
    ring.clear()
    assert.equal(ring.length, 0)
    assert.equal(ring.newest(), undefined)
  })
})

describe('Gray-Scott Stabilitäts-Wächter', () => {
  test('(F,k) bleibt strikt in stabilen Turing-Grenzen', () => {
    for (const [F, k] of [[999, -5], [0, 0], [0.2, 0.2], [-1, 99], [0.03, 0.06]]) {
      const c = clampGrayScott(F, k)
      assert.ok(c.F >= 0.008 && c.F <= 0.055, `F außerhalb: ${c.F}`)
      assert.ok(c.k >= 0.045 && c.k <= 0.068, `k außerhalb: ${c.k}`)
      const sum = c.F + c.k
      assert.ok(sum >= 0.054 && sum <= 0.121, `Summe instabil: ${sum}`)
    }
  })

  test('Simulation entwickelt Varianz und Reseed greift bei Kollaps', () => {
    const size = 48
    const { u, v } = seedGrayScott(size, 'symmetric')
    let nu = new Float32Array(u)
    let nv = new Float32Array(v)
    for (let i = 0; i < 60; i += 1) {
      const ou = new Float32Array(size * size).fill(1)
      const ov = new Float32Array(size * size)
      stepGrayScott(u, v, ou, ov, size, { F: 0.029, k: 0.057 }, 1)
      u.set(ou)
      v.set(ov)
      nu = ou
      nv = ov
    }
    void nu
    void nv
    assert.ok(grayScottVariance(v) > 1e-4, 'Muster sollte Varianz haben')
    assert.ok(v.every((x) => x >= 0 && x <= 1), 'Werte geklemmt')
    // Kollaps simulieren: alles auf 0 → Wächter sät neu.
    v.fill(0)
    assert.equal(ensureGrayScottVariance(u, v, size), true)
    assert.ok(grayScottVariance(v) > 1e-4)
    assert.equal(ensureGrayScottVariance(u, v, size), false, 'kein Reseed bei gesunder Varianz')
  })
})

describe('Typo-Echo Wortwahl', () => {
  test('längstes Nicht-Stoppwort gewinnt, Gleichstand → erstes', () => {
    assert.equal(extractTypoWord('the quick brown fox jumps', 'Song Title'), 'quick')
    assert.equal(extractTypoWord('die Stadt schläft und Neonlichter flackern', ''), 'Neonlichter')
  })

  test('Stoppwörter/kurze Wörter fallen raus, Fallback-Kette greift', () => {
    assert.equal(extractTypoWord('the and of to in', 'My Song'), 'Song')
    assert.equal(extractTypoWord('', 'Ein Titel'), 'Titel')
    assert.equal(extractTypoWord('   ', ''), 'KARAOKE')
    assert.equal(extractTypoWord('a an the', 'x y'), 'KARAOKE')
  })
})

describe('XY-Oszilloskop Fallback-Koordinaten', () => {
  test('Mono-Phase liefert gültige Punkte in [-1,1]', () => {
    for (let i = 0; i <= 40; i += 1) {
      const pt = xyMonoPoint((i / 40) * Math.PI * 2, 3, 2, 0.6)
      assert.ok(Number.isFinite(pt.x) && Math.abs(pt.x) <= 1)
      assert.ok(Number.isFinite(pt.y) && Math.abs(pt.y) <= 1)
    }
    const stereo = xyStereoPoint(2, -3)
    assert.deepEqual(stereo, { x: 1.3, y: -1.3 })
  })
})

describe('Cover-Ersatztextur (CORS-Fallback)', () => {
  test('deterministisch bytegleich bei gleichen Eingaben', () => {
    const a = coverFallbackPixels(32, [0.9, 0.1, 0.2], [0.1, 0.5, 0.9], [1, 0.85, 0.2], 'track-1')
    const b = coverFallbackPixels(32, [0.9, 0.1, 0.2], [0.1, 0.5, 0.9], [1, 0.85, 0.2], 'track-1')
    assert.deepEqual(a, b)
    assert.equal(a.length, 32 * 32 * 4)
    const c = coverFallbackPixels(32, [0.1, 0.9, 0.2], [0.1, 0.5, 0.9], [1, 0.85, 0.2], 'track-1')
    assert.notDeepEqual(a, c)
    assert.ok(a.every((byte, i) => (i + 1) % 4 !== 0 || byte === 255), 'Alpha überall 255')
  })
})

describe('Spektrum-Helfer', () => {
  test('Centroid: tief=0, hoch=1, Stille=0.5', () => {
    assert.equal(spectrumCentroid([]), 0.5)
    assert.equal(spectrumCentroid(new Array(24).fill(0)), 0.5)
    const low = new Array(24).fill(0); low[0] = 1
    const high = new Array(24).fill(0); high[23] = 1
    assert.ok(spectrumCentroid(low) < 0.05)
    assert.ok(spectrumCentroid(high) > 0.95)
  })

  test('Terrain-Zeile log-gebinnnt, Länge + Bereich', () => {
    const spec = Array.from({ length: 24 }, (_, i) => i / 23)
    const row = terrainRow(spec, 48)
    assert.equal(row.length, 48)
    assert.ok(row.every((v) => v >= 0 && v <= 1))
    assert.ok((row[47] ?? 0) > (row[0] ?? 0), 'hohe Bänder rechts höher')
  })
})

describe('FFT-Terrain Scroll-Geschwindigkeit', () => {
  test('BPM/Makro skalieren, QUIET + Reduced Motion bremsen', () => {
    const base = terrainScrollSpeed(120, 0.5, false, false, 1)
    assert.ok(base > 0)
    assert.ok(terrainScrollSpeed(60, 0.5, false, false, 1) < base, 'halbes Tempo = langsamer')
    assert.ok(terrainScrollSpeed(120, 1, false, false, 1) > terrainScrollSpeed(120, 0, false, false, 1), 'mehr Energie = schneller')
    assert.ok(terrainScrollSpeed(120, 0.5, true, false, 1) < base, 'QUIET bremst')
    assert.ok(terrainScrollSpeed(120, 0.5, false, true, 1) < base, 'Reduced Motion bremst')
    assert.ok(terrainScrollSpeed(null, 0.5, false, false, 1) > 0, 'Fallback-BPM 120')
  })
})

describe('Qualitäts-Detailstufen + Regie-Kontrast', () => {
  test('Terrain-Gitter wird bei niedriger Qualität gröber, bei hoher fein', () => {
    assert.deepEqual(terrainDetail(1), { colStep: 1, rowSkip: 0 })
    assert.deepEqual(terrainDetail(0.8), { colStep: 1, rowSkip: 0 })
    assert.deepEqual(terrainDetail(0.7), { colStep: 1, rowSkip: 1 })
    assert.deepEqual(terrainDetail(0.4), { colStep: 2, rowSkip: 1 })
    assert.deepEqual(terrainDetail(Number.NaN), { colStep: 1, rowSkip: 0 })
  })

  test('Palette-Cache-Schlüssel ändert sich nur bei sichtbarer Farbänderung', () => {
    const p = { primary: [0.1, 0.2, 0.3], secondary: [0.4, 0.5, 0.6], accent: [0.7, 0.8, 0.9] }
    const same = { primary: [0.1004, 0.2, 0.3], secondary: [0.4, 0.5, 0.6], accent: [0.7, 0.8, 0.9] }
    const other = { ...p, accent: [0.71, 0.8, 0.9] }
    assert.equal(paletteCacheKey(p), paletteCacheKey(same))
    assert.notEqual(paletteCacheKey(p), paletteCacheKey(other))
  })

  test('pickContrasting meidet gleiche Kategorie, fällt aber auf andere Szene zurück', () => {
    const cats = { a: 'fractal', b: 'fractal', c: 'organic', d: 'analog' }
    assert.equal(pickContrasting(['a', 'c', 'd'], 'b', ['a', 'b', 'c', 'd'], cats), 'c')
    assert.equal(pickContrasting(['a', 'c'], 'b', ['a', 'b'], cats), 'a')
    assert.equal(pickContrasting(['a'], 'b', ['b'], cats), null)
  })

  test('ruhiger Auto-Wechsel (Calm) respektiert Kategorien-Kontrast', () => {
    const pool = ['fractal:julia', 'fractal:waves', 'rorschach-ink']
    const director = new AutoDirector({ minDwellSec: 0, crossfadeMs: 100 }, pool)
    let key = ''
    for (let i = 0; i < 200; i += 1) {
      director.reset('calm-song-' + i, 0)
      if (director.current === 'fractal:waves') { key = 'calm-song-' + i; break }
    }
    assert.ok(key.length > 0, 'Startwert fractal:waves nicht gefunden')
    director.update(100, 0.2, { phraseIndex: 0, barIndex: 0 })
    const d = director.update(200, 0.2, { calm: 0.9, phraseIndex: 1, barIndex: 4 })
    assert.equal(d.changedTo, 'rorschach-ink')
    assert.notEqual(SCENE_CATEGORIES[d.changedTo], SCENE_CATEGORIES['fractal:waves'])
  })
})

describe('Cover-Kachel-Welle', () => {
  test('Impuls breitet sich deterministisch aus, negativ geklemmt', () => {
    const wave = new CoverTileWave(7, 7)
    wave.kickFromDirection('center', 2)
    assert.ok((wave.velocityAt(3, 3) ?? 0) > 1, 'Zentrum bekommt Impuls')
    let maxCenter = -Infinity
    for (let i = 0; i < 30; i += 1) {
      wave.step(0.03)
      maxCenter = Math.max(maxCenter, wave.heightAt(3, 3))
    }
    assert.ok(maxCenter > 0.05, `Zentrum hebt sich im Verlauf: Max ${maxCenter}`)
    assert.ok(wave.heights.every((v) => v >= -1.4 && v <= 1.4))
    // Gleicher Start → gleiche Trajektorie (kein Zufall).
    const again = new CoverTileWave(7, 7)
    again.kickFromDirection('center', 2)
    for (let i = 0; i < 30; i += 1) again.step(0.03)
    assert.deepEqual([...again.heights], [...wave.heights])
  })

  test('Richtungswechsel nur alle 4 Takte', () => {
    assert.equal(waveDirectionForBar(0), 'center')
    assert.equal(waveDirectionForBar(3), 'center')
    assert.equal(waveDirectionForBar(4), 'left')
    assert.equal(waveDirectionForBar(8), 'right')
    assert.notEqual(waveDirectionForBar(0), waveDirectionForBar(4))
  })
})

describe('Auto-Regie: Kategorien-Kontrast + Toggle-Pools', () => {
  test('alle 20 Szenen haben Kategorien, Pool enthält die 13 neuen', () => {
    assert.equal(AUTO_SCENES.length, 20)
    for (const key of AUTO_SCENES) assert.ok(SCENE_CATEGORIES[key], `Kategorie fehlt: ${key}`)
    for (const key of ['moire-interference', 'droste-cover-zoom', 'gravitational-lens', 'liquid-chrome-metaballs', 'rorschach-ink', 'gray-scott-rd', 'xy-oscilloscope', 'rutt-etra-relief', 'halftone-popart', 'slit-scan', 'cover-tile-wave', 'fft-terrain-flyover', 'typo-echo']) {
      assert.ok(AUTO_SCENES.includes(key), `fehlt im Pool: ${key}`)
    }
  })

  test('keine zwei aufeinanderfolgenden Szenen gleicher Kategorie (Rotation)', () => {
    const director = new AutoDirector({ rotateSec: 1, minDwellSec: 0, crossfadeMs: 100 })
    const seq = [director.reset('kontrast-song', 0)]
    for (let t = 1500; t <= 60000 && seq.length < 22; t += 1500) {
      const d = director.update(t, 0.5)
      if (d.changedTo) seq.push(d.changedTo)
    }
    assert.ok(seq.length >= 12, `Zu wenige Wechsel: ${seq.length}`)
    for (let i = 1; i < seq.length; i += 1) {
      assert.notEqual(SCENE_CATEGORIES[seq[i]], SCENE_CATEGORIES[seq[i - 1]], `Kategorien-Clash: ${seq[i - 1]} -> ${seq[i]}`)
    }
    const cats = new Set(seq.map((k) => SCENE_CATEGORIES[k]))
    assert.ok(cats.size >= 4, `Zu wenig-stiliger Mix: ${[...cats].join(',')}`)
  })

  test('deaktivierte Szenen kommen im Pool nicht vor', () => {
    const enabled = AUTO_SCENES.filter((k) => k !== 'mlg' && k !== 'moire-interference')
    const pool = resolveAutoPool(enabled)
    assert.ok(!pool.includes('mlg'))
    assert.ok(!pool.includes('moire-interference'))
    const director = new AutoDirector({}, pool)
    const start = director.reset('ohne-mlg', 0)
    assert.notEqual(start, 'mlg')
    assert.notEqual(start, 'moire-interference')
  })
})

describe('13er-Szenen Lifecycle-Smoke (kein DOM/WebGL nötig)', () => {
  const fakeAudio = {
    kickPulse: 0.8, snareAccentPulse: 0.4, hatPulse: 0.5, dropPulse: 0.6,
    bass: 0.7, mid: 0.5, high: 0.4, sub: 0.6, energy: 0.6,
    bassHold: 0.5, leadHold: 0.5, padHold: 0.4, holdIntensity: 0.5,
    holdPitchNorm: 0.4, holdTension: 0.3, holdVibrato: 0.4, holdReleasePulse: 0.5,
    macroEnergy: 0.5, beatPhase: 0.3, barBeat: 1, barPhase: 0.25, barIndex: 4,
    beat: true, beatCount: 17, impactPulse: 0.7, isDownbeat: false,
    flowX: 0.8, flowY: 0.2, flowAngle: 0.2, bpm: 124, songState: 'verse',
    spectrum: Array.from({ length: 24 }, (_, i) => 0.2 + (i % 5) * 0.12)
  }
  const fakeFx = {
    palette: { primary: [0.2, 0.8, 0.35], secondary: [0.85, 0.3, 0.75], accent: [1, 0.85, 0.25] },
    paletteTarget: { primary: [0.2, 0.8, 0.35], secondary: [0.85, 0.3, 0.75], accent: [1, 0.85, 0.25] },
    intensity: 1, pulseCap: 1, gentle: false, concert: true, reducedMotion: false,
    speed: 1, punchScale: 1.2, jumpScale: 1, beamScale: 1, holdScale: 1,
    formation: 'stage', figures: [], maxFigures: 8,
    viewport: { width: 800, height: 450 },
    typoText: 'Neonlichter flackern über der Stadt', trackLabel: 'Midnight Neon Aurora Drive',
    drosteDirection: 'in'
  }
  function fakeCtx2d() {
    const gradient = { addColorStop: () => {} }
    return new Proxy({}, {
      get(_t, prop) {
        if (typeof prop === 'symbol') return undefined
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient
        if (prop === 'createImageData') return (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })
        if (prop === 'measureText') return () => ({ width: 10 })
        return () => {}
      },
      set: () => true
    })
  }
  function fakeCanvas() {
    const ctx = fakeCtx2d()
    return { width: 800, height: 450, getContext: () => ctx, addEventListener: () => {}, removeEventListener: () => {} }
  }

  const sceneClasses = [
    ['Moire', MoireScene],
    ['Droste', DrosteScene],
    ['GravitationalLens', GravitationalLensScene],
    ['LiquidChrome', LiquidChromeScene],
    ['Rorschach', RorschachScene],
    ['GrayScott', GrayScottScene],
    ['XyOscilloscope', XyOscilloscopeScene],
    ['RuttEtra', RuttEtraScene],
    ['Halftone', HalftoneScene],
    ['SlitScan', SlitScanScene],
    ['CoverTileWave', CoverTileWaveScene],
    ['FftTerrain', FftTerrainScene],
    ['TypoEcho', TypoEchoScene]
  ]

  for (const [label, SceneClass] of sceneClasses) {
    test(`${label}: init/update/render/dispose ohne DOM-GPU`, () => {
      const scene = new SceneClass()
      assert.ok(scene.id.length > 0)
      assert.ok(scene.category.length > 0)
      const ctx = {
        figuresCanvas: fakeCanvas(),
        bgHost: {},
        animatedLayer: {},
        coverCanvas: null
      }
      scene.init(ctx)
      scene.resize(800, 450, 0.75)
      for (let i = 0; i < 5; i += 1) {
        scene.update(0.016, fakeAudio, fakeFx)
        scene.render()
      }
      scene.dispose()
      scene.dispose()
    })
  }
})
