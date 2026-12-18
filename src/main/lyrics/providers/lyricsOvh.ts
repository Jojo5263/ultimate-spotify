import { parsePlainLyrics } from '../lrcParser.ts'
import { fetchText, HttpError } from '../http.ts'
import type { LyricsProvider, RawLyricsCandidate } from '../types.ts'

const OVH_BASE = 'https://api.lyrics.ovh/v1'

export function createLyricsOvhProvider(timeoutMs = 5000): LyricsProvider {
  return {
    id: 'lyrics.ovh',
    name: 'Lyrics.ovh',
    priority: 90,
    tier: 3,
    supportsSynced: false,
    supportsWordSync: false,
    requiresConfig: false,
    timeoutMs,
    async search(query, signal) {
      const artist = query.primaryArtist
      if (!artist || !query.cleanTitle) return []
      const candidates: RawLyricsCandidate[] = []
      const triedTitles = [...new Set([query.cleanTitle, query.title, ...query.titleVariants])]
      for (const title of triedTitles) {
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        const url = `${OVH_BASE}/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`
        try {
          const text = await fetchText(url, {
            headers: { 'User-Agent': 'UltimateSpotify/1.0', Accept: 'application/json' },
            signal,
            timeoutMs
          })
          const body = JSON.parse(text) as { lyrics?: string }
          if (typeof body?.lyrics !== 'string' || !body.lyrics.trim()) continue
          const withoutHeader = body.lyrics
            .replace(/\r\n?/g, '\n')
            .replace(/^\s*(Paroles de la chanson|Lyrics powered by[^\n]*|Songtext)[^\n]*\n+/i, '')
          const lines = parsePlainLyrics(withoutHeader)
          if (lines.length === 0) continue
          candidates.push({
            providerId: 'lyrics.ovh',
            source: 'lyrics.ovh',
            title: query.cleanTitle,
            artists: query.artists,
            album: query.albumName,
            durationMs: query.durationMs ?? null,
            syncType: 'plain',
            lines
          })
          break
        } catch (err) {
          if (err instanceof HttpError && err.status === 404) continue
          if (signal.aborted) throw err
          console.warn('[partyfy] Lyrics.ovh failed:', err instanceof Error ? err.message : err)
          break
        }
      }
      return candidates
    }
  }
}
