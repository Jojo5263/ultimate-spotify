import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { isSkippedPlay } from '../src/main/soloist.ts'

describe('isSkippedPlay', () => {
  test('natural end is not a skip', () => {
    assert.equal(isSkippedPlay(200000, 200000), false)
    assert.equal(isSkippedPlay(195000, 200000), false)
  })

  test('mid-song skip is detected', () => {
    assert.equal(isSkippedPlay(60000, 200000), true)
    assert.equal(isSkippedPlay(170000, 200000), true)
  })

  test('within 8s of the end counts as played out (e.g. auto-fade)', () => {
    assert.equal(isSkippedPlay(193000, 200000), false)
    assert.equal(isSkippedPlay(5000, 12000), false)
  })

  test('unknown/zero duration never counts as skip', () => {
    assert.equal(isSkippedPlay(5000, 0), false)
    assert.equal(isSkippedPlay(0, 0), false)
  })
})
