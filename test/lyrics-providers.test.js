import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { lrclibTrackToCandidate } from '../src/main/lyrics/providers/lrclib.ts'
import { parseQqSearch } from '../src/main/lyrics/providers/qq.ts'
import { parseNeteaseSearch, neteaseLyricToCandidate } from '../src/main/lyrics/providers/netease.ts'
import { parseKugouSearch, decodeKugouContent } from '../src/main/lyrics/providers/kugou.ts'
import { parseMusixmatchTracks } from '../src/main/lyrics/providers/musixmatch.ts'
import { extractGeniusLyricsHtml } from '../src/main/lyrics/providers/genius.ts'
import { normalizeQuery } from '../src/main/lyrics/normalize.ts'

describe('lrclibTrackToCandidate', () => {
  test('synced with word sync', () => {
    const c = lrclibTrackToCandidate({
      id: 1,
      trackName: 'Hello',
      artistName: 'Adele',
      albumName: '25',
      duration: 296,
      instrumental: false,
      syncedLyrics: '[00:01.00]<00:01.00>Hello <00:01.50>world\n[00:05.00]Second line here',
      plainLyrics: 'Hello world\nSecond line here'
    })
    assert.equal(c.syncType, 'word')
    assert.equal(c.durationMs, 296000)
    assert.ok(c.lines[0].words)
  })

  test('instrumental flag', () => {
    const c = lrclibTrackToCandidate({ trackName: 'X', artistName: 'Y', duration: 100, instrumental: true })
    assert.equal(c.syncType, 'instrumental')
    assert.deepEqual(c.lines, [])
  })

  test('plain only', () => {
    const c = lrclibTrackToCandidate({
      trackName: 'X',
      artistName: 'Y',
      duration: 100,
      plainLyrics: 'Line one\nLine two'
    })
    assert.equal(c.syncType, 'plain')
  })
})

describe('search response parsers', () => {
  test('qq', () => {
    const songs = parseQqSearch({ data: { song: { list: [{ songmid: 'abc', songname: 'Hello', interval: 295, singer: [{ name: 'Adele' }] }] } } })
    assert.equal(songs[0].songmid, 'abc')
    assert.deepEqual(parseQqSearch({}), [])
    assert.deepEqual(parseQqSearch(null), [])
  })

  test('netease search + lyric candidates (lrc and yrc)', () => {
    const songs = parseNeteaseSearch({ result: { songs: [{ id: 7, name: 'Hello', duration: 295502, artists: [{ name: 'Adele' }], album: { name: '25' } }] } })
    assert.equal(songs[0].id, 7)
    const q = normalizeQuery({ trackName: 'Hello', artists: ['Adele'], durationMs: 295502 })
    const fromLrc = neteaseLyricToCandidate(songs[0], { lrc: { lyric: '[00:01.00]Hello\n[00:03.00]World' } }, q)
    assert.equal(fromLrc.syncType, 'line')
    const fromYrc = neteaseLyricToCandidate(
      songs[0],
      { yrc: { lyric: '[1000,1000](1000,400,0)Hello (1400,400,0)world' }, lrc: { lyric: '[00:01.00]Hello' } },
      q
    )
    assert.equal(fromYrc.syncType, 'word')
    assert.ok(fromYrc.lines[0].words)
    assert.equal(neteaseLyricToCandidate(songs[0], { lrc: { lyric: '' } }, q), null)
  })

  test('kugou search + base64 content decode', () => {
    const items = parseKugouSearch({ candidates: [{ id: '1', accesskey: 'k', singer: 'Adele', song: 'Hello', duration: 295549 }] })
    assert.equal(items[0].duration, 295549)
    assert.deepEqual(parseKugouSearch({}), [])
    const encoded = Buffer.from('[00:01.00]Hello', 'utf8').toString('base64')
    assert.equal(decodeKugouContent(encoded), '[00:01.00]Hello')
  })

  test('musixmatch track list unwrap', () => {
    const tracks = parseMusixmatchTracks({
      message: {
        header: { status_code: 200 },
        body: { track_list: [{ track: { track_id: 123, track_name: 'Hello', track_length: 296 } }] }
      }
    })
    assert.equal(tracks[0].track_id, 123)
    assert.throws(
      () => parseMusixmatchTracks({ message: { header: { status_code: 401 }, body: {} } }),
      /401/
    )
  })
})

describe('extractGeniusLyricsHtml', () => {
  test('nested div containers balanced', () => {
    const html = `<div data-lyrics-container="true" class="Lyrics__Container"><div><span>Hello</span> <a href="#">world</a></div><br>Second line</div><div data-lyrics-container="true"><div>Third</div></div>`
    const text = extractGeniusLyricsHtml(html)
    assert.ok(text.includes('Hello world'))
    assert.ok(text.includes('Second line'))
    assert.ok(text.includes('Third'))
  })

  test('no container -> empty', () => {
    assert.equal(extractGeniusLyricsHtml('<p>nope</p>'), '')
  })
})
