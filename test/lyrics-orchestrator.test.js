import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { LyricsService } from '../src/main/lyrics/orchestrator.ts'
import { LyricsStore } from '../src/main/lyrics/cache.ts'
import { HttpError } from '../src/main/lyrics/http.ts'

function abortError() {
  return Object.assign(new Error('aborted'), { name: 'AbortError' })
}

function goodCandidate(overrides = {}) {
  return {
    providerId: 'fake',
    source: 'lrclib',
    title: 'Hello',
    artists: ['Adele'],
    album: '25',
    durationMs: 296000,
    syncType: 'line',
    lines: [
      { timeMs: 1000, text: "Hello, it's me" },
      { timeMs: 5000, text: 'I was wondering if after all these years' },
      { timeMs: 9000, text: "you'd like to meet" }
    ],
    ...overrides
  }
}

function fakeProvider(id, tier, search, extra = {}) {
  return {
    id,
    name: id,
    priority: 10,
    tier,
    supportsSynced: true,
    supportsWordSync: false,
    requiresConfig: false,
    timeoutMs: 1000,
    search,
    ...extra
  }
}

const QUERY = {
  uri: 'spotify:track:AAAAAAAAAAAAAAAAAAAAAA',
  trackName: 'Hello',
  artists: ['Adele'],
  albumName: '25',
  durationMs: 296000
}

describe('orchestrator: timeout isolation', () => {
  test('hanging provider times out, healthy provider still delivers', async () => {
    const hanging = fakeProvider('hang', 1, (_q, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(abortError()), { once: true })
      }), { timeoutMs: 30 })
    const healthy = fakeProvider('healthy', 1, async () => [goodCandidate({ providerId: 'healthy' })])
    const service = new LyricsService({ providers: [hanging, healthy], store: new LyricsStore() })
    const result = await service.getBestLyrics(QUERY)
    assert.equal(result.status, 'found')
    assert.equal(result.providerId, 'healthy')
    const hangAttempt = result.diagnostics.attempts.find((a) => a.providerId === 'hang')
    assert.equal(hangAttempt.status, 'timeout')
  })
})

describe('orchestrator: circuit breaker on 429', () => {
  test('provider paused after rate limit, not called again', async () => {
    let calls = 0
    const provider = fakeProvider('limited', 1, async () => {
      calls += 1
      throw new HttpError(429, 'HTTP 429')
    })
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })

    const first = await service.getBestLyrics(QUERY)
    assert.equal(first.status, 'error')
    assert.equal(calls, 1)

    const second = await service.getBestLyrics({ ...QUERY, trackName: 'Other Song', forceRefresh: true })
    assert.equal(calls, 1, 'circuit-open provider must not be called')
    const attempt = second.diagnostics.attempts.find((a) => a.providerId === 'limited')
    assert.equal(attempt.status, 'circuit-open')
  })
})

describe('orchestrator: early exit', () => {
  test('tier 2 not queried after high-confidence tier 1 hit', async () => {
    let tier2Calls = 0
    const tier1 = fakeProvider('t1', 1, async () => [goodCandidate({ providerId: 't1' })])
    const tier2 = fakeProvider('t2', 2, async () => {
      tier2Calls += 1
      return [goodCandidate({ providerId: 't2' })]
    })
    const service = new LyricsService({ providers: [tier1, tier2], store: new LyricsStore() })
    const result = await service.getBestLyrics(QUERY)
    assert.equal(result.status, 'found')
    assert.equal(result.providerId, 't1')
    assert.equal(tier2Calls, 0)
  })
})

describe('orchestrator: race condition', () => {
  test('newer request aborts older slow request', async () => {
    let aborted = false
    const slow = fakeProvider('slow', 1, (q, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve([goodCandidate({ title: q.cleanTitle })]), q.cleanTitle === 'Slow Song' ? 120 : 1)
        signal.addEventListener('abort', () => {
          aborted = true
          clearTimeout(timer)
          reject(abortError())
        }, { once: true })
      }), { timeoutMs: 5000 })
    const service = new LyricsService({
      providers: [slow],
      store: new LyricsStore(),
      tierTimeoutMs: 5000
    })

    const slowPromise = service.getBestLyrics({ ...QUERY, trackName: 'Slow Song' })
    const slowAssertion = assert.rejects(slowPromise, /abort/i)
    const fastPromise = service.getBestLyrics(QUERY)
    const fast = await fastPromise
    assert.equal(fast.status, 'found')
    await slowAssertion
    assert.equal(aborted, true)
  })
})

describe('orchestrator: caching', () => {
  test('positive cache, forceRefresh bypass', async () => {
    let calls = 0
    const provider = fakeProvider('counter', 1, async () => {
      calls += 1
      return [goodCandidate({ providerId: 'counter' })]
    })
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })

    const first = await service.getBestLyrics(QUERY)
    assert.equal(first.providerId, 'counter')
    const second = await service.getBestLyrics(QUERY)
    assert.equal(calls, 1)
    assert.equal(second.diagnostics.fromCache, true)

    await service.getBestLyrics(QUERY, { forceRefresh: true })
    assert.equal(calls, 2)
  })

  test('negative cache for 24h', async () => {
    let calls = 0
    const provider = fakeProvider('empty', 3, async () => {
      calls += 1
      return []
    })
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })

    const first = await service.getBestLyrics(QUERY)
    assert.equal(first.status, 'not-found')
    const second = await service.getBestLyrics(QUERY)
    assert.equal(second.status, 'not-found')
    assert.equal(second.diagnostics.fromCache, true)
    assert.equal(calls, 1)

    await service.getBestLyrics(QUERY, { forceRefresh: true })
    assert.equal(calls, 2)
  })

  test('error does not poison negative cache', async () => {
    let calls = 0
    const provider = fakeProvider('broken', 1, async () => {
      calls += 1
      throw new Error('network down')
    })
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })
    const first = await service.getBestLyrics(QUERY)
    assert.equal(first.status, 'error')
    await service.getBestLyrics({ ...QUERY, trackName: 'Hello Again' })
    assert.equal(calls, 2) // kein Negative-Cache nach Fehler
  })
})

describe('orchestrator: candidates, pinning, offsets', () => {
  test('candidates sorted by score, pin wins over fresh search', async () => {
    const exact = goodCandidate({ providerId: 'exact', externalId: 'e1' })
    const offDuration = goodCandidate({
      providerId: 'off',
      externalId: 'o1',
      durationMs: 250000, // 46s off → synced rejected, but listed for manual choice
      lines: [
        { timeMs: 1000, text: 'Different take on the opening line here' },
        { timeMs: 5000, text: 'And another line of alternative text' }
      ]
    })
    let mode = 'both'
    const provider = fakeProvider('multi', 1, async () => (mode === 'both' ? [offDuration, exact] : [goodCandidate({ providerId: 'multi' })]))
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })

    const { candidates } = await service.getLyricsCandidates(QUERY, { forceRefresh: true })
    assert.ok(candidates.length >= 2)
    assert.ok(candidates[0].score >= candidates[1].score)
    assert.equal(candidates[0].providerId, 'exact')

    const trackId = 'spotify:AAAAAAAAAAAAAAAAAAAAAA'
    const pinnedResult = await service.pinLyricsCandidate(trackId, candidates[0].candidateId)
    assert.equal(pinnedResult.providerId, 'exact')
    assert.equal(pinnedResult.diagnostics.pinned, true)

    mode = 'fresh'
    const afterPin = await service.getBestLyrics(QUERY, { forceRefresh: true })
    assert.equal(afterPin.providerId, 'exact', 'pinned candidate has highest priority')

    const cleared = await service.clearPinnedLyrics(trackId)
    assert.equal(cleared, true)
    const afterClear = await service.getBestLyrics(QUERY, { forceRefresh: true })
    assert.equal(afterClear.providerId, 'multi')
  })

  test('per-track offset stored and returned', async () => {
    const provider = fakeProvider('p', 1, async () => [goodCandidate({ providerId: 'p' })])
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })
    const trackId = 'spotify:AAAAAAAAAAAAAAAAAAAAAA'
    assert.equal(service.setLyricsOffsetMs(trackId, 250), 250)
    assert.equal(service.getLyricsOffsetMs(trackId), 250)
    const result = await service.getBestLyrics(QUERY)
    assert.equal(result.offsetMs, 250)
  })

  test('instrumental result', async () => {
    const provider = fakeProvider('inst', 1, async () => [
      goodCandidate({ providerId: 'inst', syncType: 'instrumental', lines: [], isInstrumental: true })
    ])
    const service = new LyricsService({ providers: [provider], store: new LyricsStore() })
    const result = await service.getBestLyrics(QUERY)
    assert.equal(result.status, 'instrumental')
    assert.equal(result.isInstrumental, true)
  })
})
