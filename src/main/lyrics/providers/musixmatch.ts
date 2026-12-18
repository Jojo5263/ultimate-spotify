import { parseLrc, parsePlainLyrics } from '../lrcParser.ts'
import { fetchJson, HttpError } from '../http.ts'
import type { LyricsProvider } from '../types.ts'

/**
 * Musixmatch (optional, NUR mit API-Key über MUSIXMATCH_API_KEY – ohne Key deaktiviert).
 * Offizielle API-Dokumentation: https://developer.musixmatch.com/
 * - track.search, dann track.subtitle.get (LRC, falls lizenziert) sonst track.lyrics.get (Plain).
 * Ohne gültigen Key antwortet die API mit 401 → Provider bleibt leer/isoliert.
 */

const BASE = 'https://api.musixmatch.com/ws/1.1'

type MusixmatchTrack = {
  track_id?: number
  track_name?: string
  artist_name?: string
  album_name?: string
  track_length?: number
  instrumental?: boolean
}

function unwrap(body: unknown): unknown {
  const b = body as { message?: { header?: { status_code?: number }; body?: unknown } }
  const status = b?.message?.header?.status_code
  if (status !== undefined && status !== 200) throw new HttpError(status, `Musixmatch HTTP ${status}`)
  return b?.message?.body
}

export function parseMusixmatchTracks(body: unknown): MusixmatchTrack[] {
  const tracks = (unwrap(body) as { track_list?: Array<{ track?: MusixmatchTrack }> })?.track_list
  if (!Array.isArray(tracks)) return []
  return tracks.map((entry) => entry.track ?? {}).filter((t) => typeof t.track_id === 'number')
}

export function createMusixmatchProvider(apiKey: string, timeoutMs = 5000): LyricsProvider {
  return {
    id: 'musixmatch',
    name: 'Musixmatch',
    priority: 35,
    tier: 2,
    supportsSynced: true,
    supportsWordSync: false,
    requiresConfig: true,
    timeoutMs,
    async search(query, signal) {
      if (!apiKey) return []
      const headers = { 'User-Agent': 'UltimateSpotify/1.0', Accept: 'application/json' }
      let tracks: MusixmatchTrack[] = []
      try {
        const params = new URLSearchParams({
          q_track: query.cleanTitle,
          q_artist: query.primaryArtist,
          page_size: '5',
          apikey: apiKey
        })
        const body = await fetchJson<unknown>(`${BASE}/track.search?${params.toString()}`, {
          headers,
          signal,
          timeoutMs
        })
        tracks = parseMusixmatchTracks(body)
      } catch (err) {
        if (signal.aborted) throw err
        return []
      }

      const candidates = []
      for (const track of tracks.slice(0, 3)) {
        if (signal.aborted) break
        const base = {
          providerId: 'musixmatch',
          source: 'musixmatch' as const,
          title: track.track_name ?? query.cleanTitle,
          artists: track.artist_name ? [track.artist_name] : query.artists,
          album: track.album_name || undefined,
          durationMs:
            typeof track.track_length === 'number' && track.track_length > 0
              ? track.track_length * 1000
              : null,
          externalId: track.track_id !== undefined ? String(track.track_id) : undefined,
          isInstrumental: track.instrumental || undefined
        }
        // 1) Synchronisierte Untertitel (LRC), falls verfügbar.
        let syncedDone = false
        try {
          const params = new URLSearchParams({
            track_id: String(track.track_id),
            subtitle_format: 'lrc',
            apikey: apiKey
          })
          const body = await fetchJson<unknown>(`${BASE}/track.subtitle.get?${params.toString()}`, {
            headers,
            signal,
            timeoutMs
          })
          const subtitle = (unwrap(body) as { subtitle?: { subtitle_body?: string } })?.subtitle
          const lrcText = typeof subtitle?.subtitle_body === 'string' ? subtitle.subtitle_body : ''
          if (lrcText.trim()) {
            const parsed = parseLrc(lrcText)
            if (parsed.lines.length > 0) {
              candidates.push({
                ...base,
                syncType: parsed.hasWordSync ? ('word' as const) : ('line' as const),
                lines: parsed.lines,
                hasWordSync: parsed.hasWordSync || undefined,
                lrcOffsetMs: parsed.offsetMs || undefined
              })
              syncedDone = true
            }
          }
        } catch {
          // Kein Subtitle verfügbar → Plain-Fallback unten.
        }
        if (syncedDone) continue
        // 2) Plain-Lyrics.
        try {
          const params = new URLSearchParams({ track_id: String(track.track_id), apikey: apiKey })
          const body = await fetchJson<unknown>(`${BASE}/track.lyrics.get?${params.toString()}`, {
            headers,
            signal,
            timeoutMs
          })
          const lyrics = (unwrap(body) as { lyrics?: { lyrics_body?: string } })?.lyrics
          const plainText = typeof lyrics?.lyrics_body === 'string' ? lyrics.lyrics_body : ''
          const text = plainText.replace(/\*{5,}.*$/s, '').trim() // Musixmatch-Footer/Disclaimer abschneiden
          if (text) {
            const lines = parsePlainLyrics(text)
            if (lines.length > 0) {
              candidates.push({ ...base, syncType: 'plain' as const, lines })
            }
          }
        } catch (err) {
          if (signal.aborted) throw err
        }
      }
      return candidates
    }
  }
}
