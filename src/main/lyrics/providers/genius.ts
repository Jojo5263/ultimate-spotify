import { decodeHtmlEntities, parsePlainLyrics } from '../lrcParser.ts'
import { fetchJson, fetchText } from '../http.ts'
import type { LyricsProvider } from '../types.ts'

/**
 * Genius Plain-Fallback (optional, NUR mit Token GENIUS_ACCESS_TOKEN – ohne Token deaktiviert).
 * Die offizielle API liefert keine Lyrics-Bodies; der Text steht auf der Songseite in
 * `data-lyrics-container`-Elementen. Das ist als letztes Fallback bewusst isoliert
 * implementiert: jeder Fehler → leere Liste, Rest der Pipeline unberührt.
 * https://genius.com/developers
 */

const API_BASE = 'https://api.genius.com'

type GeniusHit = {
  result?: {
    id?: number
    title?: string
    primary_artist?: { name?: string }
    url?: string
  }
}

/** Extrahiert den Lyrics-Text aus Genius-HTML (Balancing der verschachtelten <div>s). Reine Funktion. */
export function extractGeniusLyricsHtml(html: string): string {
  const chunks: string[] = []
  const marker = 'data-lyrics-container="true"'
  let searchFrom = 0
  while (searchFrom < html.length) {
    const markerIndex = html.indexOf(marker, searchFrom)
    if (markerIndex < 0) break
    const tagEnd = html.indexOf('>', markerIndex)
    if (tagEnd < 0) break
    // Ab dem Ende des öffnenden Tags Div-Verschachtelung balancieren.
    let depth = 1
    let pos = tagEnd + 1
    const contentStart = pos
    while (pos < html.length && depth > 0) {
      const nextOpen = html.indexOf('<div', pos)
      const nextClose = html.indexOf('</div>', pos)
      if (nextClose < 0) {
        pos = html.length
        break
      }
      if (nextOpen >= 0 && nextOpen < nextClose) {
        depth += 1
        pos = nextOpen + 4
      } else {
        depth -= 1
        pos = nextClose + 6
        if (depth === 0) {
          chunks.push(html.slice(contentStart, nextClose))
          searchFrom = pos
        }
      }
    }
    if (depth > 0) break
  }
  if (chunks.length === 0) return ''
  const text = chunks
    .map((chunk) =>
      chunk
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]*>/g, '')
    )
    .join('\n')
  return decodeHtmlEntities(text)
}

export function createGeniusProvider(accessToken: string, timeoutMs = 6000): LyricsProvider {
  return {
    id: 'genius',
    name: 'Genius',
    priority: 95,
    tier: 3,
    supportsSynced: false,
    supportsWordSync: false,
    requiresConfig: true,
    timeoutMs,
    async search(query, signal) {
      if (!accessToken) return []
      const headers = {
        'User-Agent': 'UltimateSpotify/1.0',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`
      }
      let hits: GeniusHit[] = []
      try {
        const params = new URLSearchParams({
          q: `${query.cleanTitle} ${query.primaryArtist}`.trim()
        })
        const body = await fetchJson<{ response?: { hits?: GeniusHit[] } }>(
          `${API_BASE}/search?${params.toString()}`,
          { headers, signal, timeoutMs }
        )
        hits = body.response?.hits ?? []
      } catch (err) {
        if (signal.aborted) throw err
        return []
      }

      for (const hit of hits.slice(0, 2)) {
        if (signal.aborted) break
        const result = hit.result
        if (!result || typeof result.id !== 'number') continue
        try {
          const pageUrl = result.url ?? `https://genius.com/songs/${result.id}`
          const html = await fetchText(pageUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) UltimateSpotify/1.0', Accept: 'text/html' },
            signal,
            timeoutMs
          })
          const text = extractGeniusLyricsHtml(html)
            .split('\n')
            .map((line) => line.trim())
            .filter((line, index, arr) => !(line === '' && (index === 0 || arr[index - 1] === '')))
            .join('\n')
            .trim()
          if (!text || text.length < 40) continue
          const lines = parsePlainLyrics(text)
          if (lines.length === 0) continue
          return [
            {
              providerId: 'genius',
              source: 'genius' as const,
              title: result.title ?? query.cleanTitle,
              artists: result.primary_artist?.name ? [result.primary_artist.name] : query.artists,
              durationMs: query.durationMs ?? null,
              syncType: 'plain' as const,
              lines,
              externalId: String(result.id)
            }
          ]
        } catch (err) {
          if (signal.aborted) throw err
        }
      }
      return []
    }
  }
}
