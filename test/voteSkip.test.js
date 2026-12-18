import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { VoteSkipManager } from '../src/main/voteSkip.ts'

function makeManager({ failSkips = false } = {}) {
  const clock = { now: 1_000_000 }
  const calls = { count: 0 }
  const manager = new VoteSkipManager({
    now: () => clock.now,
    skipToNext: async () => {
      calls.count += 1
      if (failSkips) throw new Error('spotify unreachable')
    }
  })
  manager.onTrackStarted('track-a')
  const instanceId = manager.getSnapshot().playbackInstanceId
  return { manager, calls, clock, instanceId }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('VoteSkipManager voting', () => {
  test('same UUID counts only once (idempotent)', () => {
    const { manager, instanceId } = makeManager()
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    const again = manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    assert.equal(again.snapshot.voters, 1)
  })

  test('fixed threshold triggers exactly one skip', async () => {
    const { manager, calls, instanceId, clock } = makeManager()
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    clock.now += 1000
    manager.vote({ uuid: 'u2', playbackInstanceId: instanceId })
    clock.now += 1000
    const third = manager.vote({ uuid: 'u3', playbackInstanceId: instanceId })
    assert.equal(third.ok, true)
    await tick()
    assert.equal(calls.count, 1)
    assert.equal(manager.getSnapshot().status, 'skipped')
    assert.equal(manager.getSnapshot().skipReason, 'vote')
  })

  test('withdraw toggles the vote when allowed', () => {
    const { manager, instanceId, clock } = makeManager()
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    clock.now += 1000
    const withdrawn = manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    assert.equal(withdrawn.snapshot.voters, 0)
    assert.equal(withdrawn.snapshot.youVoted, false)
  })

  test('withdraw is rejected when allowWithdraw=false', () => {
    const { manager, instanceId, clock } = makeManager()
    manager.configure({ allowWithdraw: false })
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    clock.now += 1000
    const result = manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'withdraw-disabled')
    assert.equal(result.snapshot.voters, 1)
  })

  test('stale playbackInstanceId is rejected', () => {
    const { manager, calls } = makeManager()
    const result = manager.vote({ uuid: 'u1', playbackInstanceId: 'track-a:999:99' })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'stale-instance')
    assert.equal(result.snapshot.voters, 0)
    assert.equal(calls.count, 0)
  })

  test('track change and repeat restart votes from zero', () => {
    const { manager, instanceId } = makeManager()
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    manager.onTrackStarted('track-b')
    assert.equal(manager.getSnapshot().voters, 0)
    manager.vote({ uuid: 'u2', playbackInstanceId: manager.getSnapshot().playbackInstanceId })
    // Repeat desselben Songs = neue Instanz, wieder bei 0.
    manager.onTrackStarted('track-b')
    const snap = manager.getSnapshot()
    assert.equal(snap.voters, 0)
    assert.notEqual(snap.playbackInstanceId, instanceId)
  })

  test('failed skip reverts to voting and keeps votes', async () => {
    const { manager, calls, instanceId, clock } = makeManager({ failSkips: true })
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    clock.now += 1000
    manager.vote({ uuid: 'u2', playbackInstanceId: instanceId })
    clock.now += 1000
    manager.vote({ uuid: 'u3', playbackInstanceId: instanceId })
    await tick()
    await tick()
    assert.equal(calls.count, 1)
    const snap = manager.getSnapshot()
    assert.equal(snap.status, 'voting')
    assert.equal(snap.voters, 3)
    assert.ok(snap.lastError)
  })
})

describe('ratio mode', () => {
  test('threshold derives from active users with TTL and minimum', () => {
    const { manager, clock } = makeManager()
    manager.configure({ mode: 'ratio', ratio: 0.5, minVotes: 2, activeUserTtlMs: 60000 })
    for (const uuid of ['a', 'b', 'c', 'd']) manager.heartbeat(uuid)
    // 4 aktive Nutzer × 0,5 = 2
    assert.equal(manager.getSnapshot().needed, 2)
    // Alle veralten lassen → nur noch minVotes
    clock.now += 120000
    assert.equal(manager.getSnapshot().needed, 2)
    manager.configure({ minVotes: 1 })
    assert.equal(manager.getSnapshot().needed, 1)
  })

  test('votes from stale users expire for the ratio computation', () => {
    const { manager, clock } = makeManager()
    manager.configure({ mode: 'ratio', ratio: 1, minVotes: 1, activeUserTtlMs: 1000 })
    manager.heartbeat('old')
    clock.now += 5000
    manager.heartbeat('fresh')
    assert.equal(manager.getSnapshot().needed, 1)
  })
})

describe('host skip', () => {
  test('skips immediately at 0 votes and marks reason', async () => {
    const { manager, calls, instanceId } = makeManager()
    const result = manager.forceSkipByHost({ playbackInstanceId: instanceId })
    assert.equal(result.ok, true)
    await tick()
    assert.equal(calls.count, 1)
    assert.equal(manager.getSnapshot().skipReason, 'host')
  })

  test('host-disabled rejects and keeps vote state untouched', () => {
    const { manager, calls, instanceId } = makeManager()
    manager.configure({ hostSkipEnabled: false })
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    const result = manager.forceSkipByHost({ playbackInstanceId: instanceId })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'host-disabled')
    assert.equal(manager.getSnapshot().voters, 1)
    assert.equal(calls.count, 0)
  })

  test('pin protection rejects without valid unlock, allows after unlock', async () => {
    const { manager, calls, instanceId, clock } = makeManager()
    manager.configure({ hostProtection: 'pin' })
    const locked = manager.forceSkipByHost({ playbackInstanceId: instanceId })
    assert.equal(locked.ok, false)
    assert.equal(locked.error, 'pin-required')
    assert.equal(calls.count, 0)
    assert.equal(manager.getSnapshot().status, 'voting')

    manager.setHostUnlocked(clock.now + 30 * 60 * 1000)
    const unlocked = manager.forceSkipByHost({ playbackInstanceId: instanceId })
    assert.equal(unlocked.ok, true)
    await tick()
    assert.equal(calls.count, 1)
    assert.equal(manager.getSnapshot().skipReason, 'host')
  })

  test('stale host skip is rejected (no accidental next-track skip)', () => {
    const { manager, calls } = makeManager()
    const result = manager.forceSkipByHost({ playbackInstanceId: 'track-a:1:999' })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'stale-instance')
    assert.equal(calls.count, 0)
  })
})

describe('race protection', () => {
  test('final vote + host skip in same tick trigger skipToNext exactly once', async () => {
    const { manager, calls, instanceId, clock } = makeManager()
    manager.vote({ uuid: 'u1', playbackInstanceId: instanceId })
    clock.now += 1000
    manager.vote({ uuid: 'u2', playbackInstanceId: instanceId })
    clock.now += 1000
    // Gleicher Tick: dritter Vote und Host-Skip direkt hintereinander.
    manager.vote({ uuid: 'u3', playbackInstanceId: instanceId })
    manager.forceSkipByHost({ playbackInstanceId: instanceId })
    manager.forceSkipByHost({ playbackInstanceId: instanceId })
    await tick()
    await tick()
    assert.equal(calls.count, 1)
  })

  test('advanceNatural shares the same guard', async () => {
    const { manager, calls, instanceId } = makeManager()
    const [a, b] = await Promise.all([manager.advanceNatural(), manager.advanceNatural()])
    assert.equal(calls.count, 1)
    assert.ok(a || b)
    assert.equal(manager.getSnapshot().status, 'skipped')
    void instanceId
  })
})
