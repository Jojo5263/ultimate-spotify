import { parseLrc, parsePlainLyrics } from '../lrcParser.ts'
import { buildSearchWaterfall, normalizeText } from '../normalize.ts'
import { DEFAULT_HEADERS, fetchJson } from '../http.ts'
import type { LyricsProvider, NormalizedQuery, RawLyricsCandidate } from '../types.ts'

const LRCLIB_BASE = 'https://lrclib.net/api'

export type LrclibTrack = {
  id?: number
  trackName?: string
  artistName?: string
  albumName?: string
  duration?: number
  instrumental?: boolean
  plainLyrics?: string | null
  syncedLyrics?: string | null
}

async function lrclibGet(
  query: NormalizedQuery,
  signal: AbortSignal,
  timeoutMs: number
): Promise<LrclibTrack | null> {
  if (!query.albumName || !query.durationMs) return null
  const params = new URLSearchParams({
    track_name: query.title,
    artist_name: query.artists.join(', '),
    album_name: query.albumName,
    duration: String(Math.round(query.durationMs / 1000))
  })
  try {
    return await fetchJson<LrclibTrack>(`${LRCLIB_BASE}/get?${params.toString()}`, {
      headers: DEFAULT_HEADERS,
      signal,
      timeoutMs
    })
  } catch (err) {
    if (signal.aborted) throw err
    return null
  }
}

async function lrclibSearch(
  params: Record<string, string>,
  signal: AbortSignal,
  timeoutMs: number
): Promise<LrclibTrack[]> {
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value) qs.set(key, value)
  }
  const body = await fetchJson<unknown>(`${LRCLIB_BASE}/search?${qs.toString()}`, {
    headers: DEFAULT_HEADERS,
    signal,
    timeoutMs
  })
  return Array.isArray(body) ? (body as LrclibTrack[]) : []
}

export function lrclibTrackToCandidate(track: LrclibTrack, exact = false): RawLyricsCandidate | null {
  if (!track || typeof track.trackName !== 'string') return null
  const artists = (track.artistName ?? '').split(/\s*(?:,|;|\/)\s*/).filter(Boolean)
  const base = {
    providerId: 'lrclib',
    source: 'lrclib' as const,
    title: track.trackName,
    artists,
    album: track.albumName || undefined,
    durationMs:
      typeof track.duration === 'number' && track.duration > 0 ? Math.round(track.duration * 1000) : null,
    externalId: track.id !== undefined ? String(track.id) : undefined,
    exact
  }

  if (track.instrumental) {
    return { ...base, syncType: 'instrumental', lines: [], isInstrumental: true }
  }

  const syncedRaw = typeof track.syncedLyrics === 'string' ? track.syncedLyrics.trim() : ''
  const plainRaw = typeof track.plainLyrics === 'string' ? track.plainLyrics.trim() : ''
  const plainLines = plainRaw ? parsePlainLyrics(plainRaw) : undefined

  if (syncedRaw) {
    const parsed = parseLrc(syncedRaw)
    if (parsed.lines.length > 0) {
      return {
        ...base,
        syncType: parsed.hasWordSync ? 'word' : 'line',
        lines: parsed.lines,
        plainLines,
        hasWordSync: parsed.hasWordSync || undefined,
        lrcOffsetMs: parsed.offsetMs || undefined
      }
    }
  }
  if (plainLines && plainLines.length > 0) {
    return { ...base, syncType: 'plain', lines: plainLines }
  }
  return null
}

export function createLrclibProvider(timeoutMs = 6000): LyricsProvider {
  return {
    id: 'lrclib',
    name: 'LRCLIB',
    priority: 10,
    tier: 1,
    supportsSynced: true,
    supportsWordSync: true,
    requiresConfig: false,
    timeoutMs,
    async search(query, signal) {
      const byKey = new Map<string, { track: LrclibTrack; exact: boolean }>()
      const add = (items: LrclibTrack[] | LrclibTrack | null, exact = false): void => {
        if (!items) return
        for (const item of Array.isArray(items) ? items : [items]) {
          if (!item || typeof item !== 'object') continue
          const key =
            item.id !== undefined
              ? `id:${item.id}`
              : `${normalizeText(item.trackName ?? '')}|${normalizeText(item.artistName ?? '')}|${item.duration ?? ''}`
          const existing = byKey.get(key)
          if (!existing || (exact && !existing.exact)) byKey.set(key, { track: item, exact })
        }
      }

      const run = async (task: Promise<LrclibTrack[] | LrclibTrack | null>, exact = false): Promise<void> => {
        try {
          add(await task, exact)
        } catch (err) {
          if (signal.aborted) throw err
          console.warn('[partyfy] LRCLIB request failed:', err instanceof Error ? err.message : err)
        }
      }

      const waterfall = buildSearchWaterfall(query)
      // Stufe 1 (exakt) + erste bereinigte Suche parallel starten.
      const jobs: Array<Promise<void>> = []
      jobs.push(run(lrclibGet(query, signal, timeoutMs), true))
      const firstSearch = waterfall.find((s) => s.label === 'clean+primary+duration') ?? waterfall[0]
      if (firstSearch) {
        jobs.push(
          run(
            lrclibSearch(
              { track_name: firstSearch.trackName, artist_name: firstSearch.artistName ?? '' },
              signal,
              timeoutMs
            )
          )
        )
      }
      await Promise.all(jobs)

      // Weitere Wasserfall-Stufen nur, wenn noch nichts (Verwertbares) gefunden wurde
      // oder der exakte Treffer fehlt – spart Requests bei klaren Treffern.
      const hasUsable = [...byKey.values()].some(
        ({ track }) =>
          (typeof track.syncedLyrics === 'string' && track.syncedLyrics.trim()) ||
          (typeof track.plainLyrics === 'string' && track.plainLyrics.trim()) ||
          track.instrumental
      )
      if (!hasUsable) {
        const extraSteps = waterfall
          .filter((s) => s !== firstSearch && s.label !== 'exact')
          .slice(0, 4)
        await Promise.all(
          extraSteps.map((step) =>
            run(
              step.artistName
                ? lrclibSearch({ track_name: step.trackName, artist_name: step.artistName }, signal, timeoutMs)
                : lrclibSearch({ q: `${step.trackName}` }, signal, timeoutMs)
            )
          )
        )
      }

      const candidates: RawLyricsCandidate[] = []
      for (const { track, exact } of byKey.values()) {
        const candidate = lrclibTrackToCandidate(track, exact)
        if (candidate) candidates.push(candidate)
      }
      return candidates
    }
  }
}
