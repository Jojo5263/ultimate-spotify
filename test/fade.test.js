import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { djOutFraction, fadeFraction, smoothstep } from '../src/main/fade.ts'

describe('smoothstep', () => {
  test('endpoints and midpoint', () => {
    assert.equal(smoothstep(0), 0)
    assert.equal(smoothstep(1), 1)
    assert.equal(smoothstep(0.5), 0.5)
  })

  test('clamps outside range', () => {
    assert.equal(smoothstep(-1), 0)
    assert.equal(smoothstep(2), 1)
  })

  test('monotonic within range', () => {
    let prev = -1
    for (let i = 0; i <= 20; i += 1) {
      const v = smoothstep(i / 20)
      assert.ok(v >= prev, `not monotonic at ${i / 20}`)
      prev = v
    }
  })
})

describe('fadeFraction', () => {
  test('fade-out goes 1 -> 0', () => {
    assert.equal(fadeFraction(0, 'out'), 1)
    assert.equal(fadeFraction(1, 'out'), 0)
    assert.equal(fadeFraction(0.5, 'out'), 0.5)
  })

  test('fade-in goes 0 -> 1', () => {
    assert.equal(fadeFraction(0, 'in'), 0)
    assert.equal(fadeFraction(1, 'in'), 1)
    assert.equal(fadeFraction(0.5, 'in'), 0.5)
  })
})

describe('djOutFraction', () => {
  test('stays high for most of the outro, then drops steeply', () => {
    assert.equal(djOutFraction(0), 1)
    assert.equal(djOutFraction(1), 0)
    assert.ok(djOutFraction(0.5) > 0.8, `midpoint too low: ${djOutFraction(0.5)}`)
    assert.ok(Math.abs(djOutFraction(0.75) - 0.75) < 0.01)
    assert.ok(djOutFraction(0.9) < 0.4, `late drop missing: ${djOutFraction(0.9)}`)
  })

  test('monotonic decreasing and clamped', () => {
    assert.equal(djOutFraction(-1), 1)
    assert.equal(djOutFraction(2), 0)
    let prev = Infinity
    for (let i = 0; i <= 20; i += 1) {
      const v = djOutFraction(i / 20)
      assert.ok(v <= prev, `not monotonic at ${i / 20}`)
      prev = v
    }
  })
})
