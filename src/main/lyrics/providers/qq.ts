import { parseLrc } from '../lrcParser.ts'
import { fetchJson } from '../http.ts'
import type { LyricsProvider, RawLyricsCandidate } from '../types.ts'

/**
 * QQ Music (optional, kein Key). Endpunkte (live verifiziert, 2026):
 * - Suche: GET https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=…&format=json
 * - Lyrik: GET https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=…&format=json&nobase64=1
 */

const SEARCH_URL = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp'
const LYRIC_URL = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) UltimateSpotify/1.0',
  Referer: 'https://y.qq.com/',
  Accept: 'application/json'
} as const

export type QqSong = {
  songmid?: string
  songname?: string
  interval?: number
  albumname?: string
  singer?: Array<{ name?: string }>
}

export function parseQqSearch(body: unknown): QqSong[] {
  const list = (body as { data?: { song?: { list?: QqSong[] } } })?.data?.song?.list
  return Array.isArray(list) ? list : []
}

export function createQqProvider(timeoutMs = 4500): LyricsProvider {
  return {
    id: 'qq',
    name: 'QQ Music',
    priority: 50,
    tier: 2,
    supportsSynced: true,
    supportsWordSync: true,
    requiresConfig: false,
    timeoutMs,
    async search(query, signal) {
      const candidates: RawLyricsCandidate[] = []
      let songs: QqSong[] = []
      try {
        const params = new URLSearchParams({
          aggr: '1',
          cr: '1',
          flag_qc: '0',
          p: '1',
          n: '8',
          w: `${query.cleanTitle} ${query.primaryArtist}`.trim(),
          format: 'json',
          inCharset: 'utf8',
          outCharset: 'utf-8'
        })
        const body = await fetchJson<unknown>(`${SEARCH_URL}?${params.toString()}`, {
          headers: HEADERS,
          signal,
          timeoutMs
        })
        songs = parseQqSearch(body)
      } catch (err) {
        if (signal.aborted) throw err
        return []
      }

      const fetchOne = async (song: QqSong): Promise<void> => {
        const songmid = song.songmid
        if (!songmid || typeof song.songname !== 'string') return
        try {
          const params = new URLSearchParams({
            songmid,
            format: 'json',
            nobase64: '1',
            g_tk: '5381'
          })
          const body = await fetchJson<{ lyric?: string }>(`${LYRIC_URL}?${params.toString()}`, {
            headers: HEADERS,
            signal,
            timeoutMs
          })
          const lrc = typeof body.lyric === 'string' ? body.lyric : ''
          if (!lrc.trim()) return
          const parsed = parseLrc(lrc)
          if (parsed.lines.length === 0) return
          candidates.push({
            providerId: 'qq',
            source: 'qq',
            title: song.songname,
            artists: (song.singer ?? []).map((s) => s.name ?? '').filter(Boolean),
            album: song.albumname || undefined,
            durationMs:
              typeof song.interval === 'number' && song.interval > 0 ? song.interval * 1000 : null,
            syncType: parsed.hasWordSync ? 'word' : 'line',
            lines: parsed.lines,
            hasWordSync: parsed.hasWordSync || undefined,
            lrcOffsetMs: parsed.offsetMs || undefined,
            externalId: songmid
          })
        } catch (err) {
          if (signal.aborted) throw err
        }
      }
      await Promise.all(songs.slice(0, 3).map(fetchOne))
      return candidates
    }
  }
}
