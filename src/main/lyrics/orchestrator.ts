import { createHash } from 'node:crypto'
import type {
  LyricLine,
  LyricsCandidate,
  LyricsDiagnostics,
  LyricsProviderAttempt,
  LyricsQuery,
  LyricsResult,
  LyricsSyncType
} from '../../shared/types.ts'
import { LyricsStore, type CachedLyrics } from './cache.ts'
import { isAbortError, isRateLimitedError } from './http.ts'
import { stripLeadingCreditLines } from './lrcParser.ts'
import { normalizeQuery, normalizeTrackId } from './normalize.ts'
import { detectGarbageLines, looksIncomplete, scoreCandidate, type ScoreBreakdown } from './scoring.ts'
import type { LyricsProvider, NormalizedQuery, RawLyricsCandidate } from './types.ts'

export type LyricsServiceOptions = {
  providers: LyricsProvider[]
  store?: LyricsStore
  /** ms, nach denen Tier-Abfragen abgebrochen werden (Early-Exit-Fenster). */
  tierTimeoutMs?: number
  circuitThreshold?: number
  circuitCooldownMs?: number
  rateLimitCooldownMs?: number
  now?: () => number
}

type Scored = {
  candidate: RawLyricsCandidate
  breakdown: ScoreBreakdown
}

type CircuitState = {
  failures: number
  openUntil: number
}

const HIGH_CONFIDENCE_SCORE = 0.85
const CANDIDATE_LIMIT = 12

function makePreview(lines: LyricLine[]): string {
  const sung = lines.filter((l) => l.text).slice(0, 3).map((l) => l.text)
  return sung.join(' · ') || '(instrumental)'
}

function candidateIdFor(candidate: RawLyricsCandidate): string {
  const raw = [
    candidate.providerId,
    candidate.externalId ?? '',
    candidate.title,
    candidate.artists.join(','),
    candidate.durationMs ?? '',
    candidate.syncType
  ].join('|')
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

export class LyricsService {
  private providers: LyricsProvider[]
  private store: LyricsStore
  private tierTimeoutMs: number
  private circuitThreshold: number
  private circuitCooldownMs: number
  private rateLimitCooldownMs: number
  private now: () => number
  private circuits = new Map<string, CircuitState>()
  private requestSeq = 0
  private activeController: AbortController | null = null
  /** Zuletzt ermittelte Kandidaten (für Pinning per candidateId). */
  private candidateRegistry = new Map<string, { candidate: RawLyricsCandidate; breakdown: ScoreBreakdown }>()

  constructor(options: LyricsServiceOptions) {
    this.providers = [...options.providers].sort((a, b) => a.priority - b.priority)
    this.store = options.store ?? new LyricsStore()
    this.tierTimeoutMs = options.tierTimeoutMs ?? 6000
    this.circuitThreshold = options.circuitThreshold ?? 3
    this.circuitCooldownMs = options.circuitCooldownMs ?? 2 * 60 * 1000
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? 5 * 60 * 1000
    this.now = options.now ?? (() => Date.now())
  }

  getStore(): LyricsStore {
    return this.store
  }

  /** Aktive `getBestLyrics`-Abfrage abbrechen (z. B. beim Skippen). */
  cancelCurrent(): void {
    this.activeController?.abort()
    this.activeController = null
  }

  isCircuitOpen(providerId: string): boolean {
    const state = this.circuits.get(providerId)
    return !!state && this.now() < state.openUntil
  }

  private recordSuccess(providerId: string): void {
    this.circuits.delete(providerId)
  }

  private recordFailure(providerId: string, err: unknown): void {
    const state = this.circuits.get(providerId) ?? { failures: 0, openUntil: 0 }
    state.failures += 1
    if (isRateLimitedError(err)) {
      state.openUntil = this.now() + this.rateLimitCooldownMs
    } else if (state.failures >= this.circuitThreshold) {
      state.openUntil = this.now() + this.circuitCooldownMs
      state.failures = 0
    }
    this.circuits.set(providerId, state)
  }

  private async runProvider(
    provider: LyricsProvider,
    query: NormalizedQuery,
    signal: AbortSignal
  ): Promise<{ candidates: RawLyricsCandidate[]; attempt: LyricsProviderAttempt }> {
    const startedAt = this.now()
    if (this.isCircuitOpen(provider.id)) {
      return {
        candidates: [],
        attempt: { providerId: provider.id, status: 'circuit-open', count: 0, durationMs: 0 }
      }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(provider.timeoutMs, this.tierTimeoutMs))
    const onAbort = (): void => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const candidates = await provider.search(query, controller.signal)
      this.recordSuccess(provider.id)
      return {
        candidates,
        attempt: {
          providerId: provider.id,
          status: 'ok',
          count: candidates.length,
          durationMs: this.now() - startedAt
        }
      }
    } catch (err) {
      const timedOut = controller.signal.aborted && !signal.aborted
      if (!isAbortError(err) || timedOut) this.recordFailure(provider.id, err)
      return {
        candidates: [],
        attempt: {
          providerId: provider.id,
          status: timedOut ? 'timeout' : isAbortError(err) ? 'error' : 'error',
          count: 0,
          durationMs: this.now() - startedAt,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Bereinigt Kandidat (Credit-Zeilen) und wendet Downgrade-Regeln an (Dauer/Incomplete → Plain). */
  private prepareCandidate(candidate: RawLyricsCandidate, query: NormalizedQuery): RawLyricsCandidate {
    const lines = stripLeadingCreditLines(candidate.lines, {
      title: candidate.title,
      artists: candidate.artists
    })
    let prepared: RawLyricsCandidate = { ...candidate, lines }

    // Abgeschnittener Sync-Text → Plain desselben Treffers zeigen.
    if (
      (prepared.syncType === 'line' || prepared.syncType === 'word') &&
      prepared.plainLines &&
      prepared.plainLines.length > 0 &&
      looksIncomplete(query.durationMs, prepared.lines, prepared.plainLines.filter((l) => l.text).length)
    ) {
      prepared = { ...prepared, syncType: 'plain', lines: prepared.plainLines, plainLines: undefined }
    }
    return prepared
  }

  private scoreAll(candidates: RawLyricsCandidate[], query: NormalizedQuery): Scored[] {
    return candidates
      .map((candidate) => this.prepareCandidate(candidate, query))
      .map((candidate) => ({ candidate, breakdown: scoreCandidate(candidate, query) }))
  }

  private isHighConfidence(entry: Scored): boolean {
    const b = entry.breakdown
    if (!b.accepted) return false
    const synced = entry.candidate.syncType === 'word' || entry.candidate.syncType === 'line'
    if (!synced) return false
    if (b.durationDiffMs !== null && b.durationDiffMs <= 2000 && b.score >= HIGH_CONFIDENCE_SCORE) return true
    if (entry.candidate.syncType === 'word' && b.durationDiffMs !== null && b.durationDiffMs <= 5000 && b.score >= 0.9) return true
    return false
  }

  private toResult(
    entry: Scored,
    query: NormalizedQuery,
    diagnostics: LyricsDiagnostics
  ): LyricsResult {
    const c = entry.candidate
    const instrumental = c.syncType === 'instrumental' || c.isInstrumental === true
    const synced = c.syncType === 'word' || c.syncType === 'line'
    return {
      status: instrumental ? 'instrumental' : 'found',
      synced,
      source: instrumental && c.lines.length === 0 ? c.source : c.source,
      lines: instrumental ? [] : c.lines,
      hasWordSync: c.syncType === 'word' ? true : undefined,
      providerId: c.providerId,
      syncType: c.syncType as LyricsSyncType,
      score: entry.breakdown.score,
      durationDiffMs: entry.breakdown.durationDiffMs,
      offsetMs: this.store.getOffset(query.trackId),
      isInstrumental: instrumental || undefined,
      diagnostics: {
        ...diagnostics,
        providerId: c.providerId,
        syncType: c.syncType,
        score: entry.breakdown.score,
        titleScore: entry.breakdown.titleScore,
        artistScore: entry.breakdown.artistScore,
        durationDiffMs: entry.breakdown.durationDiffMs,
        lrcOffsetMs: c.lrcOffsetMs,
        pinned: diagnostics.pinned,
        fromCache: diagnostics.fromCache
      }
    }
  }

  private cachedToResult(entry: CachedLyrics, query: NormalizedQuery, pinned: boolean): LyricsResult {
    const instrumental = entry.syncType === 'instrumental' || entry.isInstrumental === true
    return {
      status: instrumental ? 'instrumental' : 'found',
      synced: entry.syncType === 'word' || entry.syncType === 'line',
      source: (entry.source as LyricsResult['source']) ?? null,
      lines: entry.lines,
      hasWordSync: entry.hasWordSync,
      providerId: entry.providerId,
      syncType: entry.syncType,
      score: entry.score,
      durationDiffMs: entry.durationDiffMs ?? null,
      offsetMs: this.store.getOffset(query.trackId),
      isInstrumental: instrumental || undefined,
      diagnostics: {
        providerId: entry.providerId,
        syncType: entry.syncType,
        score: entry.score,
        durationDiffMs: entry.durationDiffMs ?? null,
        lrcOffsetMs: entry.offsetMs || undefined,
        fromCache: true,
        pinned: pinned || undefined,
        attempts: [{ providerId: pinned ? 'manual' : 'cache', status: 'cache', count: 1 }]
      }
    }
  }

  private storeCandidate(query: NormalizedQuery, entry: Scored): void {
    const c = entry.candidate
    this.store.setPositive({
      trackId: query.trackId,
      providerId: c.providerId,
      source: c.source,
      syncType: c.syncType,
      lines: c.lines,
      hasWordSync: c.hasWordSync,
      score: entry.breakdown.score,
      durationDiffMs: entry.breakdown.durationDiffMs,
      offsetMs: c.lrcOffsetMs ?? 0,
      fetchedAt: this.now(),
      title: c.title,
      artists: c.artists,
      album: c.album,
      durationMs: c.durationMs ?? null,
      externalId: c.externalId,
      isInstrumental: c.isInstrumental
    })
  }

  /**
   * Tierweise parallel suchen. `collectAll=true` (Kandidaten-API) durchläuft alle Tiers,
   * sonst Early-Exit nach Tier 1/2 bei High-Confidence-Treffer.
   */
  private async collect(
    query: NormalizedQuery,
    signal: AbortSignal,
    collectAll: boolean
  ): Promise<{ scored: Scored[]; attempts: LyricsProviderAttempt[]; rejected: Array<{ providerId: string; reason: string }> }> {
    const attempts: LyricsProviderAttempt[] = []
    const rejected: Array<{ providerId: string; reason: string }> = []
    let allScored: Scored[] = []

    for (const tier of [1, 2, 3] as const) {
      const tierProviders = this.providers.filter((p) => p.tier === tier)
      if (tierProviders.length === 0) continue

      const results = await Promise.all(
        tierProviders.map((provider) => this.runProvider(provider, query, signal))
      )
      for (const result of results) attempts.push(result.attempt)

      const tierCandidates = results.flatMap((r) => r.candidates)
      const tierScored = this.scoreAll(tierCandidates, query)
      // Downgrade auf Plain (mit korrektem Query-Kontext)
      const downgraded: Scored[] = []
      for (const entry of tierScored) {
        if (
          !entry.breakdown.accepted &&
          entry.breakdown.rejectionReason === 'duration-mismatch-synced' &&
          entry.candidate.plainLines &&
          entry.candidate.plainLines.length > 0 &&
          !detectGarbageLines(entry.candidate.plainLines)
        ) {
          const plain: RawLyricsCandidate = {
            ...entry.candidate,
            syncType: 'plain',
            lines: entry.candidate.plainLines,
            plainLines: undefined
          }
          downgraded.push({ candidate: plain, breakdown: scoreCandidate(plain, query) })
        } else {
          downgraded.push(entry)
        }
      }
      allScored = [...allScored, ...downgraded]
      for (const entry of downgraded) {
        if (!entry.breakdown.accepted && entry.breakdown.rejectionReason) {
          rejected.push({ providerId: entry.candidate.providerId, reason: entry.breakdown.rejectionReason })
        }
      }

      if (!collectAll) {
        const best = [...allScored].filter((e) => e.breakdown.accepted).sort((a, b) => b.breakdown.score - a.breakdown.score)[0]
        if (best && this.isHighConfidence(best)) break
      }
    }

    return { scored: allScored, attempts, rejected }
  }

  async getBestLyrics(
    queryInput: LyricsQuery,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<LyricsResult> {
    const query = normalizeQuery(queryInput)
    const forceRefresh = options.forceRefresh ?? queryInput.forceRefresh ?? false

    // Race-Schutz: eine neuere Best-Suche bricht die vorherige ab.
    this.cancelCurrent()
    const seq = ++this.requestSeq
    const controller = new AbortController()
    this.activeController = controller
    const externalSignal = options.signal
    const onExternalAbort = (): void => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }

    try {
      if (!query.title || !query.primaryArtist) {
        return { status: 'not-found', synced: false, source: null, lines: [] }
      }

      const diagnosticsBase: LyricsDiagnostics = { attempts: [] }

      // Tier 0: manueller Pin (höchste Priorität, auch bei forceRefresh)
      const pinned = this.store.getPinned(query.trackId)
      if (pinned) {
        return this.cachedToResult(pinned, query, true)
      }

      if (!forceRefresh) {
        const cached = this.store.getPositive(query.trackId, this.now())
        if (cached) return this.cachedToResult(cached, query, false)
        if (this.store.isNegative(query.trackId, this.now())) {
          return {
            status: 'not-found',
            synced: false,
            source: null,
            lines: [],
            offsetMs: this.store.getOffset(query.trackId),
            diagnostics: {
              ...diagnosticsBase,
              fromCache: true,
              attempts: [{ providerId: 'cache', status: 'cache', count: 0 }]
            }
          }
        }
      }

      const { scored, attempts, rejected } = await this.collect(query, controller.signal, false)
      if (seq !== this.requestSeq || controller.signal.aborted) {
        // Neuere Anfrage hat übernommen – Ergebnis verwerfen statt veralteten Lyrics zu liefern.
        if (externalSignal?.aborted || controller.signal.aborted) {
          throw Object.assign(new Error('Lyrics request aborted'), { name: 'AbortError' })
        }
      }

      const accepted = scored
        .filter((e) => e.breakdown.accepted)
        .sort((a, b) => b.breakdown.score - a.breakdown.score)
      const best = accepted[0]

      const diagnostics: LyricsDiagnostics = { attempts, rejected }

      if (best) {
        this.storeCandidate(query, best)
        return this.toResult(best, query, diagnostics)
      }

      const anyReachable = attempts.some((a) => a.status === 'ok')
      if (!anyReachable) {
        return {
          status: 'error',
          synced: false,
          source: null,
          lines: [],
          error: 'Songtext-Dienste sind nicht erreichbar.',
          diagnostics
        }
      }

      this.store.setNegative(query.trackId, this.now())
      return {
        status: 'not-found',
        synced: false,
        source: null,
        lines: [],
        offsetMs: this.store.getOffset(query.trackId),
        diagnostics
      }
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort)
      if (this.activeController === controller) this.activeController = null
    }
  }

  async getLyricsCandidates(
    queryInput: LyricsQuery,
    options: { forceRefresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ candidates: LyricsCandidate[]; diagnostics: LyricsDiagnostics }> {
    const query = normalizeQuery(queryInput)
    const controller = new AbortController()
    const externalSignal = options.signal
    const onExternalAbort = (): void => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }

    try {
      const forceRefresh = options.forceRefresh ?? queryInput.forceRefresh ?? false
      const attempts: LyricsProviderAttempt[] = []
      const rejected: Array<{ providerId: string; reason: string }> = []

      const pinned = this.store.getPinned(query.trackId)
      const pinnedCandidate = pinned ? this.cachedCandidateToDto(pinned, query) : null

      if (!forceRefresh && pinnedCandidate) {
        return {
          candidates: [pinnedCandidate],
          diagnostics: { attempts: [{ providerId: 'manual', status: 'cache', count: 1 }], pinned: true }
        }
      }

      const collected = await this.collect(query, controller.signal, true)
      attempts.push(...collected.attempts)
      rejected.push(...collected.rejected)

      const sorted = [...collected.scored].sort((a, b) => b.breakdown.score - a.breakdown.score)
      this.candidateRegistry.clear()
      const candidates: LyricsCandidate[] = []
      if (pinnedCandidate) candidates.push(pinnedCandidate)

      const seenPreviews = new Set<string>()
      for (const entry of sorted) {
        const dto = this.toCandidateDto(entry)
        // Nahe Treffer für manuelle Auswahl mitliefern, offensichtlichen Müll filtern.
        if (!dto.accepted && dto.titleScore < 0.55 && dto.artistScore < 0.35) continue
        if (dto.rejectionReason?.startsWith('garbage')) continue
        // Duplikate desselben Providers mit identischem Textanfang zusammenfassen.
        const previewKey = `${dto.providerId}|${dto.preview.toLowerCase().replace(/\s+/g, ' ').slice(0, 120)}`
        if (seenPreviews.has(previewKey)) continue
        seenPreviews.add(previewKey)
        this.candidateRegistry.set(dto.candidateId, entry)
        candidates.push(dto)
        if (candidates.length >= CANDIDATE_LIMIT) break
      }

      return { candidates, diagnostics: { attempts, rejected } }
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
  }

  private toCandidateDto(entry: Scored): LyricsCandidate {
    const c = entry.candidate
    const b = entry.breakdown
    return {
      candidateId: candidateIdFor(c),
      providerId: c.providerId,
      source: c.source,
      syncType: c.syncType,
      title: c.title,
      artists: c.artists,
      album: c.album,
      durationMs: c.durationMs ?? null,
      score: b.score,
      titleScore: b.titleScore,
      artistScore: b.artistScore,
      durationDiffMs: b.durationDiffMs,
      preview: makePreview(c.lines),
      lines: c.lines,
      hasWordSync: c.hasWordSync,
      offsetMs: c.lrcOffsetMs ?? 0,
      externalId: c.externalId,
      isInstrumental: c.syncType === 'instrumental' || c.isInstrumental || undefined,
      accepted: b.accepted,
      rejectionReason: b.rejectionReason
    }
  }

  private cachedCandidateToDto(entry: CachedLyrics, query: NormalizedQuery): LyricsCandidate {
    return {
      candidateId: candidateIdFor({
        providerId: entry.providerId,
        source: entry.source as RawLyricsCandidate['source'],
        title: entry.title,
        artists: entry.artists,
        durationMs: entry.durationMs ?? null,
        syncType: entry.syncType,
        lines: entry.lines,
        externalId: entry.externalId
      }),
      providerId: entry.providerId,
      source: entry.source as LyricsCandidate['source'],
      syncType: entry.syncType,
      title: entry.title,
      artists: entry.artists,
      album: entry.album,
      durationMs: entry.durationMs ?? null,
      score: entry.score ?? 1,
      titleScore: 1,
      artistScore: 1,
      durationDiffMs: entry.durationDiffMs ?? null,
      preview: makePreview(entry.lines),
      lines: entry.lines,
      hasWordSync: entry.hasWordSync,
      offsetMs: entry.offsetMs,
      externalId: entry.externalId,
      isInstrumental: entry.isInstrumental,
      accepted: true
    }
    void query
  }

  /**
   * Speichert eine manuelle Auswahl dauerhaft für diesen Track (höchste Priorität).
   * `candidate` darf ein DTO aus getLyricsCandidates oder dessen candidateId sein.
   */
  async pinLyricsCandidate(
    trackId: string,
    candidate: LyricsCandidate | string,
    queryHint?: LyricsQuery
  ): Promise<LyricsResult> {
    const key = normalizeTrackId(trackId)
    let dto: LyricsCandidate | undefined

    if (typeof candidate === 'string') {
      const registered = this.candidateRegistry.get(candidate)
      if (registered) dto = this.toCandidateDto(registered)
    } else if (candidate && typeof candidate === 'object' && Array.isArray(candidate.lines)) {
      dto = candidate
    }
    if (!dto) {
      throw new Error('Lyrics-Kandidat nicht gefunden (unbekannte candidateId oder fehlende Zeilen).')
    }

    const entry: CachedLyrics = {
      trackId: key,
      providerId: dto.providerId,
      source: dto.source,
      syncType: dto.syncType,
      lines: dto.lines,
      hasWordSync: dto.hasWordSync,
      score: dto.score,
      durationDiffMs: dto.durationDiffMs ?? null,
      offsetMs: dto.offsetMs ?? this.store.getOffset(key),
      fetchedAt: this.now(),
      title: dto.title,
      artists: dto.artists,
      album: dto.album,
      durationMs: dto.durationMs ?? null,
      externalId: dto.externalId,
      isInstrumental: dto.isInstrumental
    }
    this.store.setPinned(key, entry)
    this.store.setOffset(key, dto.offsetMs ?? this.store.getOffset(key))

    const query = queryHint
      ? normalizeQuery(queryHint)
      : normalizeQuery({
          uri: key.startsWith('spotify:') ? `spotify:track:${key.slice('spotify:'.length)}` : key,
          trackName: dto.title,
          artists: dto.artists,
          albumName: dto.album,
          durationMs: dto.durationMs ?? undefined
        })
    const instrumental = dto.syncType === 'instrumental'
    return {
      status: instrumental ? 'instrumental' : 'found',
      synced: dto.syncType === 'word' || dto.syncType === 'line',
      source: dto.source,
      lines: dto.lines,
      hasWordSync: dto.hasWordSync,
      providerId: dto.providerId,
      syncType: dto.syncType,
      score: dto.score,
      durationDiffMs: dto.durationDiffMs ?? null,
      offsetMs: this.store.getOffset(query.trackId),
      isInstrumental: instrumental || undefined,
      diagnostics: {
        providerId: dto.providerId,
        syncType: dto.syncType,
        score: dto.score,
        durationDiffMs: dto.durationDiffMs ?? null,
        pinned: true,
        attempts: [{ providerId: 'manual', status: 'ok', count: 1 }]
      }
    }
  }

  async clearPinnedLyrics(trackId: string): Promise<boolean> {
    const key = normalizeTrackId(trackId)
    const had = this.store.clearPinned(key)
    this.store.clearNegative(key)
    return had
  }

  getLyricsOffsetMs(trackId: string): number {
    return this.store.getOffset(normalizeTrackId(trackId))
  }

  setLyricsOffsetMs(trackId: string, offsetMs: number): number {
    return this.store.setOffset(normalizeTrackId(trackId), offsetMs)
  }

  clearCache(): void {
    this.store.clearSearchCache()
    this.candidateRegistry.clear()
  }
}
