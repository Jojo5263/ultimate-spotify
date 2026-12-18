import { parseLrc, parseYrc } from '../lrcParser.ts'
import { fetchJson } from '../http.ts'
import type { LyricsProvider, NormalizedQuery, RawLyricsCandidate } from '../types.ts'

/**
 * NetEase Cloud Music (optional, kein Key). Endpunkte (live verifiziert, 2026):
 * - Suche:  GET https://music.163.com/api/search/get?s=…&type=1
 * - Lyrik:  GET https://music.163.com/api/song/lyric?id=…&lv=1&tv=1  → { lrc: { lyric } }
 * Wortgenaue YRC-Lyrik, falls vorhanden ({ yrc: { lyric } }), wird als Word-Sync geparst.
 * Vollständig isoliert: jeder Fehler → leere Liste, stört andere Provider nie.
 */

const BASE = 'https://music.163.com'
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) UltimateSpotify/1.0',
  Referer: 'https://music.163.com/',
  Accept: 'application/json'
} as const

export type NeteaseSong = {
  id?: number
  name?: string
  duration?: number
  artists?: Array<{ name?: string }>
  album?: { name?: string }
}

export function parseNeteaseSearch(body: unknown): NeteaseSong[] {
  const songs = (body as { result?: { songs?: NeteaseSong[] } })?.result?.songs
  return Array.isArray(songs) ? songs : []
}

type NeteaseLyricBody = {
  lrc?: { lyric?: string }
  yrc?: { lyric?: string }
}

export function neteaseLyricToCandidate(
  song: NeteaseSong,
  body: NeteaseLyricBody,
  query: NormalizedQuery
): RawLyricsCandidate | null {
  if (typeof song.id !== 'number' || typeof song.name !== 'string') return null
  const base = {
    providerId: 'netease',
    source: 'netease' as const,
    title: song.name,
    artists: (song.artists ?? []).map((a) => a.name ?? '').filter(Boolean),
    album: song.album?.name || undefined,
    durationMs: typeof song.duration === 'number' && song.duration > 0 ? song.duration : null,
    externalId: String(song.id)
  }
  // YRC (wortgenau) bevorzugen, sonst klassisches LRC.
  const yrc = typeof body.yrc?.lyric === 'string' ? body.yrc.lyric : ''
  if (yrc.trim()) {
    const parsed = parseYrc(yrc)
    if (parsed.lines.length > 0) {
      return {
        ...base,
        syncType: parsed.hasWordSync ? 'word' : 'line',
        lines: parsed.lines,
        hasWordSync: parsed.hasWordSync || undefined
      }
    }
  }
  const lrc = typeof body.lrc?.lyric === 'string' ? body.lrc.lyric : ''
  if (lrc.trim()) {
    const parsed = parseLrc(lrc)
    if (parsed.lines.length > 0) {
      return {
        ...base,
        syncType: parsed.hasWordSync ? 'word' : 'line',
        lines: parsed.lines,
        hasWordSync: parsed.hasWordSync || undefined,
        lrcOffsetMs: parsed.offsetMs || undefined
      }
    }
  }
  void query
  return null
}

export function createNeteaseProvider(timeoutMs = 4500): LyricsProvider {
  return {
    id: 'netease',
    name: 'NetEase',
    priority: 40,
    tier: 2,
    supportsSynced: true,
    supportsWordSync: true,
    requiresConfig: false,
    timeoutMs,
    async search(query, signal) {
      const keywords = [...new Set([`${query.cleanTitle} ${query.primaryArtist}`, query.cleanTitle])].filter(
        (k) => k.trim()
      )
      const songs: NeteaseSong[] = []
      const seenSongIds = new Set<number>()
      for (const keyword of keywords.slice(0, 2)) {
        try {
          const params = new URLSearchParams({ s: keyword, type: '1', limit: '8', offset: '0' })
          const body = await fetchJson<unknown>(`${BASE}/api/search/get?${params.toString()}`, {
            headers: HEADERS,
            signal,
            timeoutMs
          })
          for (const song of parseNeteaseSearch(body)) {
            if (typeof song.id === 'number' && !seenSongIds.has(song.id)) {
              seenSongIds.add(song.id)
              songs.push(song)
            }
          }
        } catch (err) {
          if (signal.aborted) throw err
        }
        if (songs.length >= 6) break
      }

      const candidates: RawLyricsCandidate[] = []
      const fetchOne = async (song: NeteaseSong): Promise<void> => {
        try {
          const params = new URLSearchParams({ id: String(song.id), lv: '1', tv: '1', yrc: '1', kv: '1' })
          const body = await fetchJson<NeteaseLyricBody>(`${BASE}/api/song/lyric?${params.toString()}`, {
            headers: HEADERS,
            signal,
            timeoutMs
          })
          const candidate = neteaseLyricToCandidate(song, body, query)
          if (candidate) candidates.push(candidate)
        } catch (err) {
          if (signal.aborted) throw err
          // einzelner Song ohne Lyrik/Copyright → weiter zum nächsten
        }
      }
      await Promise.all(songs.slice(0, 4).map(fetchOne))
      return candidates
    }
  }
}
