import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { fadeFraction, smoothstep } from '../src/main/fade.ts'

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
