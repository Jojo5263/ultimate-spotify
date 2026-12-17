import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  parseIsoDuration,
  pickBestVideo,
  scoreVideoCandidate,
  videoCacheKey
} from '../src/main/video.ts'

const QUERY = { trackName: 'Midnight City', artists: ['M83'], durationMs: 244000 }

describe('parseIsoDuration', () => {
  test('parses common durations', () => {
    assert.equal(parseIsoDuration('PT3M33S'), 213000)
    assert.equal(parseIsoDuration('PT1H2M3S'), 3723000)
    assert.equal(parseIsoDuration('PT45S'), 45000)
    assert.equal(parseIsoDuration('PT4M4.5S'), 244500)
  })

  test('invalid input -> 0', () => {
    assert.equal(parseIsoDuration(''), 0)
    assert.equal(parseIsoDuration('garbage'), 0)
  })
})

describe('scoreVideoCandidate / pickBestVideo', () => {
  const official = {
    videoId: 'aaa',
    title: 'M83 - Midnight City (Official Video)',
    channelTitle: 'M83VEVO',
    durationMs: 243000,
    embeddable: true
  }
  const topic = {
    videoId: 'bbb',
    title: 'Midnight City',
    channelTitle: 'M83 - Topic',
    durationMs: 244000,
    embeddable: true
  }
  const wrongSong = {
    videoId: 'ccc',
    title: 'Midnight City Lights (Cover)',
    channelTitle: 'Random Covers',
    durationMs: 180000,
    embeddable: true
  }

  test('official video with matching duration wins over topic', () => {
    const best = pickBestVideo([topic, wrongSong, official], QUERY)
    assert.equal(best?.videoId, 'aaa')
    assert.equal(best?.kind, 'official')
    assert.ok(scoreVideoCandidate(official, QUERY) > scoreVideoCandidate(topic, QUERY))
  })

  test('non-embeddable candidates are excluded', () => {
    const blocked = { ...official, embeddable: false }
    const best = pickBestVideo([blocked, topic], QUERY)
    assert.equal(best?.videoId, 'bbb')
    assert.equal(best?.kind, 'topic')
  })

  test('unrelated titles yield null instead of a wrong video', () => {
    const best = pickBestVideo([wrongSong], QUERY)
    assert.equal(best, null)
  })
})

describe('videoCacheKey', () => {
  test('prefers track uri', () => {
    assert.equal(
      videoCacheKey({ uri: 'spotify:track:x', trackName: 'A B', artists: ['C'], durationMs: 1000 }),
      'v3:spotify:track:x'
    )
  })

  test('falls back to normalized title/artist/duration', () => {
    const key = videoCacheKey({ trackName: 'Midnight City!', artists: ['M83'], durationMs: 244400 })
    assert.equal(key, 'v3:midnight city::m83::244')
  })
})
