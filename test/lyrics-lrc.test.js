import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { parseLrc, parsePlainLyrics, parseYrc, decodeHtmlEntities } from '../src/main/lyrics/lrcParser.ts'

describe('parseLrc', () => {
  test('standard timestamps, ms and centisecond fractions', () => {
    const { lines } = parseLrc('[00:04.00]Hello world\n[01:23.456]Second line')
    assert.equal(lines.length, 2)
    assert.equal(lines[0].timeMs, 4000)
    assert.equal(lines[0].text, 'Hello world')
    assert.equal(lines[1].timeMs, 83456)
  })

  test('colon fraction [mm:ss:xx] and hours', () => {
    const { lines } = parseLrc('[00:10:50]Colon fraction\n[1:02:03.5]With hours')
    assert.equal(lines[0].timeMs, 10500)
    assert.equal(lines[1].timeMs, 3723500)
  })

  test('multiple timestamps per line', () => {
    const { lines } = parseLrc('[00:42.10][01:55.30]Refrain\n[00:05.00]Intro')
    const refrain = lines.filter((l) => l.text === 'Refrain')
    assert.equal(refrain.length, 2)
    assert.deepEqual(refrain.map((l) => l.timeMs), [42100, 115300])
    assert.equal(lines[0].text, 'Intro') // sorted by time
  })

  test('enhanced word-level LRC', () => {
    const { lines, hasWordSync } = parseLrc('[00:10.00]<00:10.00>Hello <00:10.50>world again')
    assert.equal(hasWordSync, true)
    assert.equal(lines[0].text, 'Hello world again')
    assert.deepEqual(lines[0].words, [
      { timeMs: 10000, text: 'Hello' },
      { timeMs: 10500, text: 'world again' }
    ])
  })

  test('KRC-style word markers with duration', () => {
    const { lines, hasWordSync } = parseLrc('[00:10.00]<00:10.00,480>Hello <00:10.50,300>world')
    assert.equal(hasWordSync, true)
    assert.equal(lines[0].words.length, 2)
  })

  test('offset header applied, metadata tags ignored', () => {
    const raw = '[ti:Hello]\n[ar:Adele]\n[al:25]\n[by:Someone]\n[length:03:00]\n[offset:-500]\n[00:10.00]Hello'
    const { lines, offsetMs } = parseLrc(raw)
    assert.equal(offsetMs, -500)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].timeMs, 10500)
    assert.equal(lines[0].text, 'Hello')
  })

  test('HTML entities decoded, broken lines ignored', () => {
    const raw = 'this line is broken\n[00:01.00]Fish &amp; Chips &#228;nd &quot;quoted&quot;\n[99:99.99]Bad time but parses\n[]empty brackets'
    const { lines } = parseLrc(raw)
    assert.equal(lines[0].text, 'Fish & Chips änd "quoted"')
    assert.equal(decodeHtmlEntities('&lt;a&gt; &amp; &#x41;'), '<a> & A')
    assert.ok(lines.length >= 1)
  })

  test('empty timestamps kept as pause markers, duplicates removed', () => {
    const { lines } = parseLrc('[00:01.00]One\n[00:02.00]\n[00:03.00]Two\n[00:03.00]Two')
    assert.equal(lines.length, 3)
    assert.equal(lines[1].text, '')
  })
})

describe('parseYrc (NetEase word sync)', () => {
  test('parses word timestamps', () => {
    const raw = '[1000,2000](1000,500,0)Hello (1500,500,0)world\n[4000,1000](4000,900,0)Again'
    const { lines, hasWordSync } = parseYrc(raw)
    assert.equal(hasWordSync, true)
    assert.equal(lines[0].timeMs, 1000)
    assert.equal(lines[0].text, 'Hello world')
    assert.deepEqual(lines[0].words, [
      { timeMs: 1000, text: 'Hello' },
      { timeMs: 1500, text: 'world' }
    ])
  })
})

describe('parsePlainLyrics', () => {
  test('collapses blank lines and strips headers', () => {
    const lines = parsePlainLyrics('Paroles de la chanson X par Y\n\n\nLine one\n\n\nLine two\n')
    assert.deepEqual(lines.filter((l) => l.text).map((l) => l.text), ['Line one', 'Line two'])
    assert.equal(lines.filter((l) => l.text === '').length, 1)
  })

  test('empty input', () => {
    assert.deepEqual(parsePlainLyrics(''), [])
    assert.deepEqual(parseLrc('').lines, [])
  })
})
