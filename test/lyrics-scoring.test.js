import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { normalizeQuery } from '../src/main/lyrics/normalize.ts'
import { detectGarbageLines, scoreCandidate } from '../src/main/lyrics/scoring.ts'

const query = normalizeQuery({
  trackName: 'Hello',
  artists: ['Adele'],
  albumName: '25',
  durationMs: 296000
})

function candidate(overrides = {}) {
  return {
    providerId: 'test',
    source: 'lrclib',
    title: 'Hello',
    artists: ['Adele'],
    album: '25',
    durationMs: 296000,
    syncType: 'line',
    lines: [
      { timeMs: 1000, text: "Hello, it's me" },
      { timeMs: 5000, text: 'I was wondering if after all these years' }
    ],
    ...overrides
  }
}

describe('scoreCandidate', () => {
  test('exact duration + title + artist accepted with high score', () => {
    const result = scoreCandidate(candidate(), query)
    assert.equal(result.accepted, true)
    assert.ok(result.score >= 0.85, `score=${result.score}`)
    assert.equal(result.durationDiffMs, 0)
  })

  test('radio edit (90s shorter) synced candidate rejected, exact one wins', () => {
    const exact = scoreCandidate(candidate(), query)
    const radio = scoreCandidate(candidate({ durationMs: 206000, title: 'Hello (Radio Edit)' }), query)
    assert.equal(radio.accepted, false)
    assert.equal(radio.rejectionReason, 'duration-mismatch-synced')
    assert.ok(exact.score > radio.score)
  })

  test('plain candidate with exact duration accepted (lower sync bonus)', () => {
    const plain = scoreCandidate(
      candidate({ syncType: 'plain', lines: [{ timeMs: null, text: "Hello, it's me\nI was wondering" }] }),
      query
    )
    assert.equal(plain.accepted, true)
    const synced = scoreCandidate(candidate(), query)
    assert.ok(synced.score > plain.score)
  })

  test('primary artist outweighs featured-only artist', () => {
    const q = normalizeQuery({
      trackName: 'Song',
      artists: ['Main Artist', 'Guest'],
      albumName: 'Album',
      durationMs: 200000
    })
    const primary = scoreCandidate(
      candidate({ title: 'Song', artists: ['Main Artist'], album: 'Album', durationMs: 200000 }),
      q
    )
    const guestOnly = scoreCandidate(
      candidate({ title: 'Song', artists: ['Guest'], album: 'Album', durationMs: 200000 }),
      q
    )
    assert.ok(primary.score > guestOnly.score, `${primary.score} vs ${guestOnly.score}`)
    assert.ok(primary.artistScore > guestOnly.artistScore)
  })

  test('wrong artist rejected', () => {
    const result = scoreCandidate(candidate({ artists: ['A Completely Different Person'] }), query)
    assert.equal(result.accepted, false)
    assert.equal(result.rejectionReason, 'artist-score-low')
  })

  test('version mismatch: live candidate for studio query rejected', () => {
    const live = scoreCandidate(candidate({ title: 'Hello (Live)' }), query)
    assert.equal(live.accepted, false)
    assert.ok(live.rejectionReason.startsWith('version-mismatch'))
  })

  test('matching live query accepts live candidate', () => {
    const q = normalizeQuery({
      trackName: 'Hello (Live)',
      artists: ['Adele'],
      albumName: '25',
      durationMs: 296000
    })
    const live = scoreCandidate(candidate({ title: 'Hello (Live)' }), q)
    assert.equal(live.accepted, true)
  })

  test('garbage: dummy message and credits-only rejected', () => {
    const dummy = scoreCandidate(
      candidate({ syncType: 'plain', lines: [{ timeMs: null, text: 'Lyrics not available for this song yet today' }] }),
      query
    )
    assert.equal(dummy.accepted, false)
    assert.ok(dummy.rejectionReason.startsWith('garbage'))

    const credits = scoreCandidate(
      candidate({
        syncType: 'line',
        lines: [
          { timeMs: 0, text: 'Lyrics by: Someone' },
          { timeMs: 1000, text: 'Composed by: Someone else here' },
          { timeMs: 2000, text: 'Produced by: Another Person' }
        ]
      }),
      query
    )
    assert.equal(credits.accepted, false)
  })

  test('instrumental candidate accepted', () => {
    const inst = scoreCandidate(
      candidate({ syncType: 'instrumental', lines: [], isInstrumental: true }),
      query
    )
    assert.equal(inst.accepted, true)
  })

  test('detectGarbageLines basics', () => {
    assert.equal(detectGarbageLines([{ text: '' }]), 'empty')
    assert.equal(detectGarbageLines([{ text: 'short' }]), 'too-short')
    assert.equal(detectGarbageLines([{ text: 'A perfectly fine lyric line here now' }]), null)
    assert.equal(detectGarbageLines([], true), null)
  })
})
