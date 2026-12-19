import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { bounceStep, perimeterPoint } from '../src/renderer/src/visuals/spriteArena.ts'
import { mergeFigures } from '../src/renderer/src/hooks/useFigureAssets.ts'

describe('bounceStep (screensaver formation)', () => {
  const bounds = { minX: 0, maxX: 100, minY: 0, maxY: 50 }

  test('free flight inside bounds keeps velocity', () => {
    const r = bounceStep({ x: 10, y: 10 }, { x: 20, y: 5 }, 0.5, bounds)
    assert.deepEqual(r.pos, { x: 20, y: 12.5 })
    assert.deepEqual(r.vel, { x: 20, y: 5 })
    assert.equal(r.hitX, false)
    assert.equal(r.hitY, false)
  })

  test('right wall reflects x velocity and clamps position', () => {
    const r = bounceStep({ x: 95, y: 10 }, { x: 40, y: 0 }, 0.5, bounds)
    assert.equal(r.pos.x, 100)
    assert.equal(r.vel.x, -40)
    assert.equal(r.hitX, true)
  })

  test('corner reflects both axes', () => {
    const r = bounceStep({ x: 98, y: 48 }, { x: 30, y: 30 }, 0.5, bounds)
    assert.deepEqual(r.pos, { x: 100, y: 50 })
    assert.deepEqual(r.vel, { x: -30, y: -30 })
    assert.equal(r.hitX, true)
    assert.equal(r.hitY, true)
  })

  test('left/top walls reflect positively', () => {
    const r = bounceStep({ x: 2, y: 2 }, { x: -30, y: -30 }, 0.5, bounds)
    assert.deepEqual(r.pos, { x: 0, y: 0 })
    assert.deepEqual(r.vel, { x: 30, y: 30 })
  })
})

describe('perimeterPoint (edge flight formation)', () => {
  test('walks the rounded-rectangle loop clockwise from top-left', () => {
    const at = (u) => perimeterPoint(u, 1000, 1000, 100)
    assert.deepEqual(at(0), { x: 100, y: 100, angle: 0 })
    assert.deepEqual(at(0.25), { x: 900, y: 100, angle: Math.PI / 2 })
    assert.deepEqual(at(0.5), { x: 900, y: 900, angle: Math.PI })
    assert.deepEqual(at(0.75), { x: 100, y: 900, angle: -Math.PI / 2 })
  })

  test('wraps around and handles non-square screens', () => {
    const a = perimeterPoint(1.25, 1000, 1000, 100)
    const b = perimeterPoint(0.25, 1000, 1000, 100)
    assert.deepEqual(a, b)
    const wide = perimeterPoint(0.5, 1920, 1080, 108)
    assert.ok(wide.x > 900 && wide.x < 1920 - 108 + 1, `wide mid ${wide.x}`)
    assert.equal(wide.y, 1080 - 108)
  })
})

describe('mergeFigures (custom figures only)', () => {
  const fig = (id) => ({ id, animated: false, width: 10, height: 10, name: id, scale: 1, motionStyle: 'bounce', jumpStrength: 1, flipX: false, mask: 'original' })

  test('slices to the limit and never fills with placeholders', () => {
    const customs = [fig('a'), fig('b'), fig('c')]
    assert.deepEqual(mergeFigures(customs, 2).map((f) => f.id), ['a', 'b'])
    assert.deepEqual(mergeFigures(customs, 12).map((f) => f.id), ['a', 'b', 'c'])
    assert.deepEqual(mergeFigures([], 8), [])
  })
})
