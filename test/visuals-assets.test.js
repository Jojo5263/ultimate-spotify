import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  CustomAssetManager,
  MemoryAssetStore,
  classifyFigureMime,
  removeCornerBackground,
  scaledSize,
  seedDefaultFiguresIfEmpty,
  sniffAnimated,
  validateFigureFile
} from '../src/renderer/src/visuals/customAssets.ts'
import {
  clampMaxFigures,
  clampVisualDim,
  clampVisualIntensity,
  clampVisualOffsetMs,
  effectiveIntensity,
  gentlePulseCap
} from '../src/renderer/src/visuals/config.ts'
import { lerpPalette, parseHslColor, presetPalette } from '../src/renderer/src/visuals/palette.ts'

function pngBlob() {
  return new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
}

describe('validateFigureFile', () => {
  test('accepts supported types', () => {
    assert.equal(validateFigureFile({ type: 'image/png', size: 1000, name: 'a.png' }), null)
    assert.equal(validateFigureFile({ type: 'image/gif', size: 1000, name: 'a.gif' }), null)
    assert.equal(validateFigureFile({ type: 'image/svg+xml', size: 1000, name: 'a.svg' }), null)
  })

  test('rejects unsupported types, empty and oversized files', () => {
    assert.match(validateFigureFile({ type: 'text/plain', size: 10, name: 'x.txt' }), /nicht unterstützt/)
    assert.match(validateFigureFile({ type: 'image/png', size: 0, name: 'x.png' }), /leer/)
    assert.match(validateFigureFile({ type: 'image/png', size: 99 * 1024 * 1024, name: 'x.png' }), /zu groß/)
  })
})

describe('sniffAnimated', () => {
  test('detects multi-frame GIFs via Graphic Control Extensions', () => {
    const header = new TextEncoder().encode('GIF89a')
    const gce = new Uint8Array([0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00])
    const single = new Uint8Array([...header, ...gce, 0x3b])
    const multi = new Uint8Array([...header, ...gce, 0x2c, ...gce, 0x3b])
    assert.equal(sniffAnimated(single, 'image/gif'), false)
    assert.equal(sniffAnimated(multi, 'image/gif'), true)
  })

  test('detects animated WebP via ANIM chunk', () => {
    const enc = new TextEncoder()
    const animated = new Uint8Array([...enc.encode('RIFF'), 0, 0, 0, 0, ...enc.encode('WEBP'), ...enc.encode('ANIM')])
    const still = new Uint8Array([...enc.encode('RIFF'), 0, 0, 0, 0, ...enc.encode('WEBP'), ...enc.encode('VP8 ')])
    assert.equal(sniffAnimated(animated, 'image/webp'), true)
    assert.equal(sniffAnimated(still, 'image/webp'), false)
  })

  test('classifies mime handling paths (SVG always rasterized, never inline)', () => {
    assert.equal(classifyFigureMime('image/gif'), 'animated-candidate')
    assert.equal(classifyFigureMime('image/webp'), 'animated-candidate')
    assert.equal(classifyFigureMime('image/svg+xml'), 'svg-raster')
    assert.equal(classifyFigureMime('image/png'), 'static')
  })
})

describe('scaledSize', () => {
  test('caps at 512 proportionally and never upscales', () => {
    assert.deepEqual(scaledSize(1024, 512), { width: 512, height: 256, scale: 0.5 })
    assert.deepEqual(scaledSize(256, 128), { width: 256, height: 128, scale: 1 })
    const tall = scaledSize(100, 1000)
    assert.equal(tall.height, 512)
    assert.equal(tall.width, 51)
  })
})

describe('removeCornerBackground', () => {
  test('floods the uniform corner color but keeps the motif', () => {
    const w = 4
    const h = 3
    const data = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i += 1) data.set([255, 255, 255, 255], i * 4)
    const red = 5 // x=1,y=1
    const red2 = 6 // x=2,y=1
    data.set([220, 30, 30, 255], red * 4)
    data.set([220, 30, 30, 255], red2 * 4)
    const removed = removeCornerBackground(data, w, h, 16)
    assert.equal(removed, w * h - 2)
    assert.equal(data[red * 4 + 3], 255)
    assert.equal(data[0], 255)
    assert.equal(data[3], 0)
  })

  test('refuses to erase a near-uniform image', () => {
    const data = new Uint8ClampedArray(4 * 4 * 4).fill(255)
    const removed = removeCornerBackground(data, 4, 4, 32)
    assert.equal(removed, 0)
    assert.equal(data[3], 255)
  })
})

describe('CustomAssetManager (memory store)', () => {
  test('CRUD, clamping and active-set filtering', async () => {
    const manager = new CustomAssetManager(new MemoryAssetStore())
    const added = await manager.add({
      name: 'Tänzer',
      collection: 'Party',
      enabled: true,
      scale: 1,
      motionStyle: 'bounce',
      jumpStrength: 1,
      flipX: false,
      mask: 'original',
      animated: true,
      width: 120,
      height: 120,
      blob: new Blob([new Uint8Array([71, 73, 70, 56])], { type: 'image/gif' })
    })
    assert.ok(added.id)
    assert.equal((await manager.list()).length, 1)
    assert.deepEqual(await manager.collections(), ['Party'])
    assert.equal((await manager.activeFigures('Party')).length, 1)
    assert.equal((await manager.activeFigures('Standard')).length, 0)

    const updated = await manager.update(added.id, { enabled: false, scale: 99, jumpStrength: -5 })
    assert.equal(updated.enabled, false)
    assert.equal(updated.scale, 2)
    assert.equal(updated.jumpStrength, 0)
    assert.equal((await manager.activeFigures('')).length, 0)

    assert.equal(await manager.remove(added.id), true)
    assert.equal((await manager.list()).length, 0)
    assert.equal(await manager.remove('nope'), false)
    assert.equal(await manager.update('nope', { name: 'x' }), null)
  })

  test('rejects invalid blobs on add', async () => {
    const manager = new CustomAssetManager(new MemoryAssetStore())
    await assert.rejects(
      manager.add({
        name: 'Böse',
        collection: 'Standard',
        enabled: true,
        scale: 1,
        motionStyle: 'bounce',
        jumpStrength: 1,
        flipX: false,
        mask: 'original',
        animated: false,
        width: 10,
        height: 10,
        blob: new Blob(['x'], { type: 'text/html' })
      }),
      /nicht unterstützt/
    )
  })
})

describe('seedDefaultFiguresIfEmpty (gebündelte Standard-Figuren)', () => {
  const gifBlob = () => new Blob([new Uint8Array([71, 73, 70, 56])], { type: 'image/gif' })
  const seed = (name, enabled = true) => ({
    name,
    collection: 'Animals',
    enabled,
    scale: 1,
    motionStyle: 'bounce',
    jumpStrength: 1,
    flipX: false,
    mask: 'original',
    animated: true,
    width: 96,
    height: 96
  })
  const makeFlags = () => {
    let seeded = false
    return {
      hasSeeded: () => seeded,
      markSeeded: () => {
        seeded = true
      },
      get value() {
        return seeded
      }
    }
  }

  test('leere Bibliothek: alle Standard-Figuren werden mit ihren Flags übernommen', async () => {
    const manager = new CustomAssetManager(new MemoryAssetStore())
    const flags = makeFlags()
    const count = await seedDefaultFiguresIfEmpty(
      manager,
      [seed('cat-a'), seed('cat-b', false)],
      async () => gifBlob(),
      flags
    )
    assert.equal(count, 2)
    assert.equal(flags.value, true)
    const list = await manager.list()
    assert.equal(list.length, 2)
    assert.deepEqual(await manager.collections(), ['Animals'])
    // Aktiviert-Status aus dem Manifest bleibt erhalten.
    assert.equal((await manager.activeFigures('Animals')).length, 1)
    assert.equal(list.find((f) => f.name === 'cat-b').enabled, false)
  })

  test('nur einmal: zweiter Aufruf mit gesetztem Flag fügt nichts hinzu', async () => {
    const manager = new CustomAssetManager(new MemoryAssetStore())
    const flags = makeFlags()
    await seedDefaultFiguresIfEmpty(manager, [seed('cat-a')], async () => gifBlob(), flags)
    const again = await seedDefaultFiguresIfEmpty(
      manager,
      [seed('cat-a')],
      async () => gifBlob(),
      flags
    )
    assert.equal(again, 0)
    assert.equal((await manager.list()).length, 1)
  })

  test('bereits gefüllte Bibliothek wird nie verändert (keine Duplikate)', async () => {
    const manager = new CustomAssetManager(new MemoryAssetStore())
    await manager.add({ ...seed('eigen'), blob: gifBlob() })
    const flags = makeFlags()
    const count = await seedDefaultFiguresIfEmpty(
      manager,
      [seed('cat-a'), seed('cat-b')],
      async () => gifBlob(),
      flags
    )
    assert.equal(count, 0)
    assert.equal(flags.value, true, 'Flag wird auch bei gefüllter Bibliothek gesetzt')
    const names = (await manager.list()).map((f) => f.name)
    assert.deepEqual(names, ['eigen'])
  })
})

describe('visual config clamps', () => {
  test('settings ranges are enforced', () => {
    assert.equal(clampVisualOffsetMs(9999), 500)
    assert.equal(clampVisualOffsetMs(-9999), -500)
    assert.equal(clampVisualOffsetMs(undefined), 0)
    assert.equal(clampVisualIntensity(undefined), 1)
    assert.equal(clampVisualIntensity(9), 2.5)
    assert.equal(clampVisualIntensity(-1), 0)
    assert.equal(clampVisualDim(999), 80)
    assert.equal(clampVisualDim(undefined), 45)
    assert.equal(clampMaxFigures(99), 12)
    assert.equal(clampMaxFigures(0), 1)
    assert.equal(clampMaxFigures(2.6), 3)
  })

  test('flash protection and reduced motion caps', () => {
    assert.equal(gentlePulseCap({ visualGentle: true }), 1.0)
    assert.equal(gentlePulseCap({ visualGentle: false }), 1.6)
    assert.equal(gentlePulseCap({ visualReducedMotion: true }), 0.25)
    assert.equal(gentlePulseCap({ visualGentle: false, visualReducedMotion: true }), 0.25)
    assert.equal(effectiveIntensity({ visualIntensity: 1.5, visualGentle: true }), 1.5)
    assert.equal(effectiveIntensity({ visualIntensity: 1.5, visualGentle: false }), 1.5)
    assert.ok(effectiveIntensity({ visualIntensity: 1.5, visualReducedMotion: true }) <= 0.45)
  })
})

describe('palette helpers', () => {
  test('HSL parsing and smooth palette blending', () => {
    assert.deepEqual(parseHslColor('hsl(120 100% 50%)'), [0, 1, 0])
    const a = presetPalette('neon')
    const b = presetPalette('ocean')
    const mid = lerpPalette(a, b, 0.5)
    assert.ok(Math.abs(mid.primary[0] - (a.primary[0] + b.primary[0]) / 2) < 1e-9)
    assert.deepEqual(presetPalette('gibt-es-nicht').primary, presetPalette('neon').primary)
  })
})
