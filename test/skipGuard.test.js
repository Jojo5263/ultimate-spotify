import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { SkipService } from '../src/main/skipGuard.ts'

function makeService() {
  const clock = { now: 1_000_000 }
  const service = new SkipService(() => clock.now)
  service.beginInstance('track-a')
  return { service, clock }
}

describe('SkipService Jam-guard (external skip rollback)', () => {
  test('external early skip yields rollback instruction to previous position', () => {
    const { service } = makeService()
    const rollback = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 60000,
      prevDurationMs: 200000,
      prevPositionMs: 60000
    })
    assert.deepEqual(rollback, { trackId: 'track-a', positionMs: 60000, fromTrackId: 'track-b' })
  })

  test('natural end does not roll back', () => {
    const { service } = makeService()
    const rollback = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 199000,
      prevDurationMs: 200000,
      prevPositionMs: 199000
    })
    assert.equal(rollback, null)
  })

  test('guard disabled accepts external skips', () => {
    const { service } = makeService()
    service.configure({ jamSkipGuardEnabled: false })
    const rollback = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 60000,
      prevDurationMs: 200000,
      prevPositionMs: 60000
    })
    assert.equal(rollback, null)
  })

  test('internal skip never rolls back and is consumed once', () => {
    const { service } = makeService()
    service.markInternalSkip('track-a')
    const first = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 60000,
      prevDurationMs: 200000,
      prevPositionMs: 60000
    })
    assert.equal(first, null)
    // Marker verbraucht: ein danach externer Early-Skip von track-b rollt zurück.
    const second = service.handleTrackChange({
      newTrackId: 'track-c',
      prevTrackId: 'track-b',
      prevPlayedMs: 60000,
      prevDurationMs: 200000,
      prevPositionMs: 60000
    })
    assert.ok(second)
    assert.equal(second.trackId, 'track-b')
  })

  test('expired internal marker no longer protects external skips', () => {
    const { service, clock } = makeService()
    service.markInternalSkip('track-a')
    clock.now += 9000
    const rollback = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 60000,
      prevDurationMs: 200000,
      prevPositionMs: 60000
    })
    assert.ok(rollback)
  })

  test('seek-back within same track never rolls back', () => {
    const { service } = makeService()
    const rollback = service.handleTrackChange({
      newTrackId: 'track-a',
      prevTrackId: 'track-a',
      prevPlayedMs: 90000,
      prevDurationMs: 200000,
      prevPositionMs: 90000
    })
    assert.equal(rollback, null)
  })

  test('restored track skipped again within guard window is accepted (no ping-pong)', () => {
    const { service } = makeService()
    const first = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 60000,
      prevDurationMs: 200000,
      prevPositionMs: 60000
    })
    assert.ok(first)
    const restored = service.handleTrackChange({
      newTrackId: 'track-a',
      prevTrackId: 'track-b',
      prevPlayedMs: 1000,
      prevDurationMs: 180000,
      prevPositionMs: 1000
    })
    assert.equal(restored, null)
    const second = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 65000,
      prevDurationMs: 200000,
      prevPositionMs: 65000
    })
    assert.equal(second, null)
  })

  test('very short plays never roll back', () => {
    const { service } = makeService()
    const rollback = service.handleTrackChange({
      newTrackId: 'track-b',
      prevTrackId: 'track-a',
      prevPlayedMs: 1000,
      prevDurationMs: 200000,
      prevPositionMs: 1000
    })
    assert.equal(rollback, null)
  })
})

describe('SkipService host gate', () => {
  test('host skip allowed by default, blocked when disabled', () => {
    const { service } = makeService()
    assert.deepEqual(service.canHostSkip(), { ok: true })
    service.configure({ hostSkipEnabled: false })
    assert.deepEqual(service.canHostSkip(), { ok: false, error: 'host-disabled' })
  })

  test('PIN protection requires unlock and expires', () => {
    const { service, clock } = makeService()
    service.configure({ hostProtection: 'pin' })
    assert.deepEqual(service.canHostSkip(), { ok: false, error: 'pin-required' })
    service.setHostUnlocked(clock.now + 60000)
    assert.deepEqual(service.canHostSkip(), { ok: true })
    clock.now += 61000
    assert.deepEqual(service.canHostSkip(), { ok: false, error: 'pin-required' })
  })
})
