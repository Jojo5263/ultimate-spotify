import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mergeChunkLines, validateTimedLines } from '../src/main/gemini.ts'

describe('validateTimedLines', () => {
  test('sorts, clamps to duration and drops invalid entries', () => {
    const out = validateTimedLines(
      [
        { t: 12.5, text: '  Zweite   Zeile ' },
        { t: 4, text: 'Erste Zeile' },
        { t: 999, text: 'Zu spät' },
        { t: 'x', text: 'Kaputt' },
        { t: 20, text: '' }
      ],
      60000
    )
    assert.deepEqual(out, [
      { startSec: 4, text: 'Erste Zeile' },
      { startSec: 12.5, text: 'Zweite Zeile' },
      { startSec: 60, text: 'Zu spät' }
    ])
  })

  test('non-array input yields empty list', () => {
    assert.deepEqual(validateTimedLines(null, 1000), [])
    assert.deepEqual(validateTimedLines({ t: 1 }, 1000), [])
  })

  test('strictly increasing timestamps, adjacent duplicates removed', () => {
    const out = validateTimedLines(
      [
        { t: 5, text: 'A' },
        { t: 5, text: 'B' },
        { t: 6, text: 'A' }
      ],
      0
    )
    assert.deepEqual(out, [{ startSec: 5, text: 'A' }])
  })
})

describe('mergeChunkLines', () => {
  test('appends new lines and converts seconds to ms', () => {
    const merged = mergeChunkLines([{ timeMs: 1000, text: 'Alt' }], [
      { startSec: 46, text: 'Neu' },
      { startSec: 49.5, text: 'Neuer' }
    ])
    assert.deepEqual(merged, [
      { timeMs: 1000, text: 'Alt' },
      { timeMs: 46000, text: 'Neu' },
      { timeMs: 49500, text: 'Neuer' }
    ])
  })

  test('deduplicates overlap repeats at chunk boundaries', () => {
    const existing = [{ timeMs: 44000, text: 'Letzte Zeile' }]
    const merged = mergeChunkLines(existing, [
      { startSec: 44, text: 'Letzte Zeile' },
      { startSec: 47, text: 'Nächste' }
    ])
    assert.equal(merged.length, 2)
    assert.equal(merged[1].text, 'Nächste')
  })
})
