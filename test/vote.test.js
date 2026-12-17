import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { VoteTracker, pickLanAddress } from '../src/main/voteServer.ts'

describe('VoteTracker', () => {
  test('reaches threshold and triggers skip exactly once per track', () => {
    const tracker = new VoteTracker(3)
    tracker.onTrackChange('spotify:track:a')
    assert.equal(tracker.vote('t1').shouldSkip, false)
    assert.equal(tracker.vote('t2').shouldSkip, false)
    const third = tracker.vote('t3')
    assert.equal(third.shouldSkip, true)
    assert.equal(third.votes, 3)
  })

  test('same token cannot vote twice', () => {
    const tracker = new VoteTracker(2)
    tracker.onTrackChange('spotify:track:a')
    tracker.vote('same')
    const again = tracker.vote('same')
    assert.equal(again.votes, 1)
    assert.equal(again.shouldSkip, false)
  })

  test('track change resets votes', () => {
    const tracker = new VoteTracker(2)
    tracker.onTrackChange('spotify:track:a')
    tracker.vote('t1')
    tracker.onTrackChange('spotify:track:b')
    assert.equal(tracker.count, 0)
    assert.equal(tracker.vote('t1').shouldSkip, false)
  })

  test('needed can be adjusted', () => {
    const tracker = new VoteTracker(5)
    tracker.setNeeded(1)
    tracker.onTrackChange('x')
    assert.equal(tracker.vote('t').shouldSkip, true)
  })
})

describe('pickLanAddress', () => {
  test('prefers private LAN addresses, skips internal', () => {
    const result = pickLanAddress({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      eth0: [{ address: '192.168.1.42', family: 'IPv4', internal: false }]
    })
    assert.equal(result, '192.168.1.42')
  })

  test('returns null without interfaces', () => {
    assert.equal(pickLanAddress({}), null)
    assert.equal(pickLanAddress({ lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }] }), null)
  })
})
