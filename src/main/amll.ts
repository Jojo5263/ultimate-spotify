import type { LyricLine, LyricWord, LyricsQuery } from '../shared/types'
import { artistSimilarity, normalizeQuery, spotifyIdFromUri, titleSimilarity } from './lyrics/normalize.ts'
import { combinedSignal } from './lyrics/http.ts'
import type { NormalizedQuery, RawLyricsCandidate } from './lyrics/types.ts'

/**
 * AMLL TTML-Datenbank (https://api.amll.dev) – keylose API, wortgenaue
 * TTML-Songtexte. Treffer wahlweise exakt über die Spotify-ID (kein
 * Fuzzy-Risiko) oder per Suche mit denselben Gates wie bei LRCLIB.
 */

const AMLL_BASE = 'https://api.amll.dev'
const USER_AGENT = 'UltimateSpotify/1.0 (local TV display client)'

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const combined = combinedSignal(signal, 5000)
  try {
    const res = await fetch(url, {
      signal: combined.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    combined.cleanup()
  }
}

/** "mm:ss.mmm" / "hh:mm:ss.mmm" / "123.456s" / "12.345" (Sekunden) → Millisekunden. Pure Funktion. */
export function parseTtmlTime(value: string): number {
  const v = value.trim()
  const plainSec = v.match(/^([\d.]+)s?$/)
  if (plainSec && !v.includes(':')) return Math.round(Number(plainSec[1]) * 1000)
  const parts = v.split(':')
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map((p) => Number(p))
    if (nums.some((n) => !Number.isFinite(n))) return 0
    if (parts.length === 2) return Math.round((nums[0] * 60 + nums[1]) * 1000)
    return Math.round(((nums[0] * 60 + nums[1]) * 60 + nums[2]) * 1000)
  }
  return 0
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function attrValue(attrs: string, name: string): string | null {
  const match = attrs.match(new RegExp(`${name}="([^"]*)"`))
  return match ? match[1] : null
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ''))
}

/**
 * Parst AMLL-TTML in unsere Zeilen (inkl. Wort-Zeiten aus den <span>s).
 * Reine Funktion (testbar).
 */
export function parseTtml(ttml: string): { lines: LyricLine[]; hasWordSync: boolean } {
  const lines: LyricLine[] = []
  let hasWordSync = false
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/g
  let pMatch: RegExpExecArray | null
  while ((pMatch = pRe.exec(ttml)) !== null) {
    const pAttrs = pMatch[1]
    const inner = pMatch[2]
    // Komplette Übersetzungs-Zeilen überspringen.
    if (pAttrs.includes('x-translation')) continue
    const beginRaw = attrValue(pAttrs, 'begin')
    if (beginRaw === null) continue
    const lineTime = parseTtmlTime(beginRaw)

    type WordTmp = LyricWord & { spaceBefore: boolean }
    const wordTmps: WordTmp[] = []
    const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/g
    let spanMatch: RegExpExecArray | null
    let lastEnd = 0
    while ((spanMatch = spanRe.exec(inner)) !== null) {
      const between = inner.slice(lastEnd, spanMatch.index)
      lastEnd = spanMatch.index + spanMatch[0].length
      // Übersetzungs-Spans (z. B. xml:lang="zh-CN") nicht in den Originaltext mischen.
      if (spanMatch[1].includes('x-translation')) continue
      const segText = stripTags(spanMatch[2]).replace(/\s+/g, ' ').trim()
      if (!segText) continue
      const spanBegin = attrValue(spanMatch[1], 'begin')
      const spaceBefore = /\s/.test(between)
      const timeMs = spanBegin !== null ? parseTtmlTime(spanBegin) : lineTime
      const prevWord = wordTmps[wordTmps.length - 1]
      if (prevWord && !spaceBefore) {
        // Silben-Span direkt anschließend = selbes Wort, ohne Leerzeichen anhängen.
        prevWord.text += segText
      } else {
        wordTmps.push({ timeMs, text: segText, spaceBefore })
      }
    }
    const looseText = stripTags(inner.slice(lastEnd)).replace(/\s+/g, ' ').trim()

    let cleanText: string
    let words: LyricWord[] | undefined
    if (wordTmps.length > 0) {
      words = wordTmps.map(({ spaceBefore, ...word }) => word)
      cleanText = wordTmps
        .map((w, i) => (i === 0 || !w.spaceBefore ? w.text : ` ${w.text}`))
        .join('')
    } else {
      cleanText = looseText
    }
    if (!cleanText) continue

    if (words && words.length >= 2) {
      hasWordSync = true
      lines.push({ timeMs: lineTime, text: cleanText, words })
    } else {
      lines.push({ timeMs: lineTime, text: cleanText })
    }
  }
  lines.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
  return { lines, hasWordSync }
}

export { spotifyIdFromUri }

type AmllItem = {
  id?: number
  musicNames?: string[]
  artistNames?: string[]
  albumNames?: string[]
  spotifyIds?: string[]
}

async function fetchAmllBySpotifyId(
  spotifyId: string,
  signal?: AbortSignal
): Promise<{ lines: LyricLine[]; hasWordSync: boolean } | null> {
  const url = `${AMLL_BASE}/v1/lyrics/get?${new URLSearchParams({ spotifyId }).toString()}`
  let json: { data?: { lyrics?: string | null } }
  try {
    json = (await fetchJson(url, signal)) as { data?: { lyrics?: string | null } }
  } catch {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    return null
  }
  const ttml = json.data?.lyrics
  if (!ttml) return null
  const parsed = parseTtml(ttml)
  return parsed.lines.length >= 4 ? parsed : null
}

async function fetchAmllBySearch(
  query: LyricsQuery | NormalizedQuery,
  signal?: AbortSignal
): Promise<{ lines: LyricLine[]; hasWordSync: boolean } | null> {
  const normalized: NormalizedQuery =
    'cleanTitle' in query ? (query as NormalizedQuery) : normalizeQuery(query as LyricsQuery)
  const params = new URLSearchParams({ pageSize: '10' })
  if (normalized.title.trim()) params.set('musicName', normalized.title.trim())
  if (normalized.primaryArtist.trim()) params.set('artistName', normalized.primaryArtist.trim())
  if (normalized.albumName?.trim()) params.set('albumName', normalized.albumName.trim())

  let json: { data?: { items?: AmllItem[] } }
  try {
    json = (await fetchJson(`${AMLL_BASE}/v1/lyrics/search?${params.toString()}`, signal)) as {
      data?: { items?: AmllItem[] }
    }
  } catch {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    return null
  }

  const items = json.data?.items ?? []
  const spotifyId = spotifyIdFromUri(normalized.original.uri)
  type Scored = { item: AmllItem; score: number }
  const scored: Scored[] = []
  for (const item of items) {
    if (typeof item.id !== 'number') continue
    const titleScore = Math.max(
      0,
      ...(item.musicNames ?? []).map((name) => titleSimilarity(normalized.title, name))
    )
    const artistScore = Math.max(
      0,
      ...(item.artistNames ?? []).map((name) => artistSimilarity(normalized.artists, name))
    )
    const idExact = Boolean(spotifyId && (item.spotifyIds ?? []).includes(spotifyId))
    if (!idExact && (titleScore < 0.8 || artistScore < 0.45)) continue
    scored.push({ item, score: titleScore * 5 + artistScore * 3 + (idExact ? 8 : 0) })
  }
  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  if (!best) return null

  try {
    const url = `${AMLL_BASE}/v1/lyrics/get?${new URLSearchParams({
      id: String(best.item.id)
    }).toString()}`
    const detail = (await fetchJson(url, signal)) as { data?: { lyrics?: string | null } }
    const ttml = detail.data?.lyrics
    if (!ttml) return null
    const parsed = parseTtml(ttml)
    return parsed.lines.length >= 4 ? parsed : null
  } catch {
    return null
  }
}

/** AMLL-Songtext: erst exakt per Spotify-ID, dann per Suche. (Abwärtskompatibel.) */
export async function fetchAmllLyrics(
  query: LyricsQuery | NormalizedQuery,
  signal?: AbortSignal
): Promise<{ lines: LyricLine[]; hasWordSync: boolean } | null> {
  const normalized: NormalizedQuery =
    'cleanTitle' in query ? (query as NormalizedQuery) : normalizeQuery(query as LyricsQuery)
  const spotifyId = spotifyIdFromUri(normalized.original.uri)
  if (spotifyId) {
    const byId = await fetchAmllBySpotifyId(spotifyId, signal)
    if (byId) return byId
  }
  return fetchAmllBySearch(normalized, signal)
}

/**
 * AMLL als Provider-Kandidaten (für die Orchestrierung): exakte Spotify-ID zuerst,
 * dann Suche. Metadaten kommen aus den Item-Namen (keine verlässliche Dauer in der API
 * → durationMs bleibt null, Scoring gewichtet Dauer dann neutral).
 */
export async function fetchAmllCandidates(
  normalized: NormalizedQuery,
  signal?: AbortSignal
): Promise<RawLyricsCandidate[]> {
  const spotifyId = spotifyIdFromUri(normalized.original.uri)
  if (spotifyId) {
    try {
      const byId = await fetchAmllBySpotifyId(spotifyId, signal)
      if (byId && byId.lines.length >= 2) {
        return [
          {
            providerId: 'amll',
            source: 'amll',
            title: normalized.title,
            artists: normalized.artists,
            album: normalized.albumName,
            durationMs: normalized.durationMs ?? null,
            syncType: byId.hasWordSync ? 'word' : 'line',
            lines: byId.lines,
            hasWordSync: byId.hasWordSync || undefined,
            exact: true,
            externalId: spotifyId
          }
        ]
      }
    } catch (err) {
      if (signal?.aborted) throw err
    }
  }

  const found = await fetchAmllBySearch(normalized, signal)
  if (!found || found.lines.length < 2) return []
  return [
    {
      providerId: 'amll',
      source: 'amll',
      title: normalized.title,
      artists: normalized.artists,
      album: normalized.albumName,
      durationMs: normalized.durationMs ?? null,
      syncType: found.hasWordSync ? 'word' : 'line',
      lines: found.lines,
      hasWordSync: found.hasWordSync || undefined
    }
  ]
}
