import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { computeBands } from '../src/main/visualizer.ts'

describe('computeBands', () => {
  test('silence yields zero levels', () => {
    const bands = computeBands(new Float32Array(2048))
    assert.equal(bands.length, 24)
    assert.ok(bands.every((level) => level === 0))
  })

  test('440Hz sine peaks in the expected band region', () => {
    const sampleRate = 22050
    const samples = new Float32Array(2048)
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = 0.9 * Math.sin((2 * Math.PI * 440 * i) / sampleRate)
    }
    const bands = computeBands(samples)
    const peakIndex = bands.indexOf(Math.max(...bands))
    assert.ok(bands[peakIndex] > 0.3, `peak level too low: ${bands[peakIndex]}`)
    assert.ok(peakIndex >= 8 && peakIndex <= 15, `unexpected peak band ${peakIndex}`)
  })

  test('short input is zero-padded gracefully', () => {
    const bands = computeBands(new Float32Array([0.5, -0.5, 0.25]))
    assert.equal(bands.length, 24)
    assert.ok(bands.every((level) => level >= 0 && level <= 1))
  })
})
