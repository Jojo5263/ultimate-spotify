import { decodeHtmlEntities, parseLrc } from '../lrcParser.ts'
import { fetchJson } from '../http.ts'
import type { LyricsProvider, RawLyricsCandidate } from '../types.ts'

/**
 * Kugou (optional, kein Key). Endpunkte (live verifiziert, 2026):
 * - Suche: GET https://krcs.kugou.com/search?song=…&duration=…&keyword=Artist Title&hash=
 * - Lyrik: GET https://lyrics.kugou.com/download?ver=1&client=pc&id=…&accesskey=…&fmt=lrc&charset=utf8
 *   → { content: <base64-codiertes LRC> }
 * fmt=krc (wortgenau) wird bewusst nicht genutzt: das KRC-Format ist verschlüsselt/komprimiert
 * und brüchig. fmt=lrc liefert zuverlässig zeilensynchronisierte Lyrics.
 */

const SEARCH_URL = 'https://krcs.kugou.com/search'
const DOWNLOAD_URL = 'https://lyrics.kugou.com/download'
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) UltimateSpotify/1.0',
  Referer: 'https://www.kugou.com/',
  Accept: 'application/json'
} as const

export type KugouCandidate = {
  id?: string
  accesskey?: string
  singer?: string
  song?: string
  duration?: number
}

export function parseKugouSearch(body: unknown): KugouCandidate[] {
  const b = body as { candidates?: KugouCandidate[]; ugccandidates?: KugouCandidate[] }
  return [...(Array.isArray(b?.candidates) ? b.candidates : []), ...(Array.isArray(b?.ugccandidates) ? b.ugccandidates : [])]
}

/** Base64 → UTF-8-Text (Kugou-`content`-Feld). Reine Funktion. */
export function decodeKugouContent(content: string): string {
  try {
    return Buffer.from(content, 'base64').toString('utf8')
  } catch {
    return ''
  }
}

export function createKugouProvider(timeoutMs = 4500): LyricsProvider {
  return {
    id: 'kugou',
    name: 'Kugou',
    priority: 45,
    tier: 2,
    supportsSynced: true,
    supportsWordSync: false,
    requiresConfig: false,
    timeoutMs,
    async search(query, signal) {
      const candidates: RawLyricsCandidate[] = []
      let items: KugouCandidate[] = []
      try {
        const params = new URLSearchParams({
          song: query.cleanTitle,
          duration: query.durationMs ? String(query.durationMs) : '',
          keyword: `${query.primaryArtist} ${query.cleanTitle}`.trim(),
          hash: ''
        })
        const body = await fetchJson<unknown>(`${SEARCH_URL}?${params.toString()}`, {
          headers: HEADERS,
          signal,
          timeoutMs
        })
        items = parseKugouSearch(body)
      } catch (err) {
        if (signal.aborted) throw err
        return []
      }

      const fetchOne = async (item: KugouCandidate): Promise<void> => {
        if (!item.id || !item.accesskey) return
        try {
          const params = new URLSearchParams({
            ver: '1',
            client: 'pc',
            id: String(item.id),
            accesskey: item.accesskey,
            fmt: 'lrc',
            charset: 'utf8'
          })
          const body = await fetchJson<{ content?: string }>(`${DOWNLOAD_URL}?${params.toString()}`, {
            headers: HEADERS,
            signal,
            timeoutMs
          })
          const lrcText = body.content ? decodeHtmlEntities(decodeKugouContent(body.content)) : ''
          if (!lrcText.trim()) return
          const parsed = parseLrc(lrcText)
          if (parsed.lines.length === 0) return
          candidates.push({
            providerId: 'kugou',
            source: 'kugou',
            title: item.song ?? query.cleanTitle,
            artists: item.singer ? [item.singer] : query.artists,
            durationMs: typeof item.duration === 'number' && item.duration > 0 ? item.duration : null,
            syncType: parsed.hasWordSync ? 'word' : 'line',
            lines: parsed.lines,
            hasWordSync: parsed.hasWordSync || undefined,
            lrcOffsetMs: parsed.offsetMs || undefined,
            externalId: String(item.id)
          })
        } catch (err) {
          if (signal.aborted) throw err
        }
      }
      await Promise.all(items.slice(0, 3).map(fetchOne))
      return candidates
    }
  }
}
