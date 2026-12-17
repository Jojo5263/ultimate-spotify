import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseTtml, parseTtmlTime } from '../src/main/amll.ts'

describe('parseTtmlTime', () => {
  test('parses mm:ss.mmm and hh:mm:ss.mmm', () => {
    assert.equal(parseTtmlTime('00:04.000'), 4000)
    assert.equal(parseTtmlTime('01:23.456'), 83456)
    assert.equal(parseTtmlTime('1:02:03.5'), 3723500)
    assert.equal(parseTtmlTime('garbage'), 0)
  })
})

describe('parseTtml', () => {
  const ttml = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml"><body><div>
<p begin="00:04.000" end="00:07.000"><span begin="00:04.000">Hello</span> <span begin="00:04.600">world</span></p>
<p begin="00:08.500" end="00:11.000"><span begin="00:08.500">Second</span> <span begin="00:09.100">line &amp; more</span></p>
<p begin="00:12.000" end="00:13.000"><span begin="00:12.000">Solo</span></p>
</div></body></tt>`

  test('extracts lines with word timings', () => {
    const { lines, hasWordSync } = parseTtml(ttml)
    assert.equal(hasWordSync, true)
    assert.equal(lines.length, 3)
    assert.deepEqual(lines[0], {
      timeMs: 4000,
      text: 'Hello world',
      words: [
        { timeMs: 4000, text: 'Hello' },
        { timeMs: 4600, text: 'world' }
      ]
    })
    assert.equal(lines[1].text, 'Second line & more')
    assert.equal(lines[1].timeMs, 8500)
    assert.equal(lines[2].words, undefined)
  })

  test('empty input yields no lines', () => {
    assert.deepEqual(parseTtml('').lines, [])
  })

  test('plain-seconds times, syllable merging and translation spans', () => {
    const ttml = `<tt><body><div><p begin="0.115" end="2.813"><span begin="0.115">ne</span><span begin="0.300">ver</span> <span begin="0.500">found</span><span ttm:role="x-translation" xml:lang="zh-CN">Übersetzung</span></p></div></body></tt>`
    const { lines } = parseTtml(ttml)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].timeMs, 115)
    assert.equal(lines[0].text, 'never found')
    assert.deepEqual(lines[0].words, [
      { timeMs: 115, text: 'never' },
      { timeMs: 500, text: 'found' }
    ])
  })
})

