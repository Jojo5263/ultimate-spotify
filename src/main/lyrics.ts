import type { LyricLine, LyricsQuery, LyricsResult, LyricWord } from '../shared/types'
import { fetchAmllLyrics } from './amll.ts'
import { fetchYouTubeCaptionLyrics } from './captions.ts'

/**
 * Songtext-Beschaffung für das Karaoke-Overlay.
 *
 * Spotify Soloist (und die öffentliche Spotify Web API) stellen keine Lyrics bereit.
 * Deshalb läuft die Kette (synchronisierte Quellen zuerst):
 *   1. LRCLIB – synchronisierte LRC-Zeilen (inkl. wortgenauer Zeitmarker)
 *   2. AMLL TTML-Datenbank – exakt per Spotify-ID, sonst per Suche (wortgenau)
 *   3. YouTube-Untertitel zum gefundenen Musikvideo (Innertube, ohne Key)
 *   4. LRCLIB Plain-Text, dann Lyrics.ovh als ungetaktete Fallbacks
 * Ergänzungen (KI-Generierung/-Transkription) greifen erst danach im Renderer.
 */

const USER_AGENT = 'PartyfyDisplay/1.0 (local Spotify display client)'
const LRCLIB_BASE = 'https://lrclib.net/api'
const OVH_BASE = 'https://api.lyrics.ovh/v1'

const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const CACHE_MAX = 120

type CacheEntry = { at: number; result: LyricsResult }
const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<LyricsResult>>()

type LrclibTrack = {
  id?: number
  trackName?: string
  artistName?: string
  albumName?: string
  duration?: number
  instrumental?: boolean
  plainLyrics?: string | null
  syncedLyrics?: string | null
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json'
      }
    })
  } finally {
    clearTimeout(timer)
  }
}

function cacheKey(query: LyricsQuery): string {
  return [
    query.uri ?? '',
    normalizeText(query.trackName),
    query.artists.map(normalizeText).join('|'),
    query.albumName ? normalizeText(query.albumName) : '',
    query.durationMs ? Math.round(query.durationMs / 1000) : ''
  ].join('::')
}

function storeCache(key: string, result: LyricsResult): void {
  if (result.status !== 'found' && result.status !== 'instrumental') return
  cache.set(key, { at: Date.now(), result })
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

export function clearLyricsCache(): void {
  cache.clear()
}

/* ------------------------------------------------------------------ */
/* Normalisierung / Matching                                          */
/* ------------------------------------------------------------------ */

export function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[’'`]/g, '')
    .replace(/\b(feat\.?|ft\.?|featuring)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function stripDecorations(input: string): string {
  const stripped = input
    .replace(
      /\s*[([{]\s*(feat\.?|ft\.?|with|from|remaster(ed)?|live|radio edit|edit|mix|version|mono|stereo|deluxe|bonus|explicit|soundtrack|original|acoustic|instrumental)[^)\]}]*[)\]}]\s*/gi,
      ' '
    )
    .replace(
      /\s+-\s+(remaster(ed)?\b.*|live\b.*|radio edit\b.*|single version\b.*|album version\b.*|mono\b.*|stereo\b.*|acoustic\b.*|instrumental\b.*)$/i,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim()
  return stripped || input.trim()
}

function bigrams(input: string): string[] {
  if (input.length < 2) return [input]
  const out: string[] = []
  for (let i = 0; i < input.length - 1; i += 1) out.push(input.slice(i, i + 2))
  return out
}

function diceCoefficient(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const left = bigrams(a)
  const right = [...bigrams(b)]
  let hits = 0
  for (const gram of left) {
    const idx = right.indexOf(gram)
    if (idx >= 0) {
      hits += 1
      right.splice(idx, 1)
    }
  }
  return (2 * hits) / (left.length + right.length)
}

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(a.split(' ').filter(Boolean))
  const tb = new Set(b.split(' ').filter(Boolean))
  if (ta.size === 0 || tb.size === 0) return 0
  let hits = 0
  for (const token of ta) if (tb.has(token)) hits += 1
  return hits / Math.max(ta.size, tb.size)
}

export function titleSimilarity(queryTitle: string, candidateTitle: string): number {
  const a = normalizeText(queryTitle)
  const b = normalizeText(candidateTitle)
  if (!a || !b) return 0
  if (a === b) return 1

  const sa = normalizeText(stripDecorations(queryTitle))
  const sb = normalizeText(stripDecorations(candidateTitle))
  if (sa && sb && sa === sb) return 0.97
  if (sa && sb && (sa.includes(sb) || sb.includes(sa))) return 0.9

  return Math.max(tokenOverlap(a, b) * 0.95, diceCoefficient(sa.replace(/\s+/g, ''), sb.replace(/\s+/g, '')))
}

function splitCandidateArtists(raw: string): string[] {
  const chunks = raw
    .split(/\s*(?:,|;|\/|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)
  const expanded = new Set<string>(chunks)
  for (const chunk of chunks) {
    if (/\s&\s/.test(chunk)) {
      for (const sub of chunk.split(/\s*&\s*/)) {
        if (sub.trim()) expanded.add(sub.trim())
      }
    }
  }
  return [...expanded]
}

export function artistSimilarity(queryArtists: string[], candidateArtistRaw: string): number {
  const candidateArtists = splitCandidateArtists(candidateArtistRaw)
  let best = 0
  for (const rawQuery of queryArtists) {
    const qn = normalizeText(rawQuery)
    if (!qn) continue
    for (const rawCandidate of candidateArtists) {
      const cn = normalizeText(rawCandidate)
      if (!cn) continue
      if (qn === cn) return 1
      if (qn.includes(cn) || cn.includes(qn)) best = Math.max(best, 0.88)
      else best = Math.max(best, tokenOverlap(qn, cn) * 0.8)
    }
  }
  return best
}

type ScoredCandidate = {
  track: LrclibTrack
  titleScore: number
  artistScore: number
  durationDiff: number | null
  score: number
}

function scoreCandidate(
  candidate: LrclibTrack,
  query: LyricsQuery,
  queryDurationSec: number,
  allowArtistMismatch = false
): ScoredCandidate | null {
  if (!candidate || typeof candidate.trackName !== 'string') return null
  const titleScore = titleSimilarity(query.trackName, candidate.trackName)
  const candidateArtists = typeof candidate.artistName === 'string' ? candidate.artistName : ''
  const artistScore = artistSimilarity(query.artists, candidateArtists)
  const durationDiff =
    queryDurationSec > 0 && typeof candidate.duration === 'number' && candidate.duration > 0
      ? Math.abs(candidate.duration - queryDurationSec)
      : null
  const durationScore = durationDiff === null ? 0.35 : Math.max(0, 1 - durationDiff / 18)

  if (titleScore < 0.8) return null
  // Kein Match bei komplett anderem Künstler (Gleichnamige Songs fremder
  // Interpreten sind der häufigste Fehlgriff). Einzige Ausnahme: der exakte
  // /api/get-Treffer (Album + Dauer serverseitig geprüft) via allowArtistMismatch.
  if (!allowArtistMismatch && artistScore < 0.45) return null

  let score = titleScore * 5 + artistScore * 3 + durationScore * 2
  const hasSynced = typeof candidate.syncedLyrics === 'string' && candidate.syncedLyrics.trim().length > 0
  if (hasSynced) {
    score += 1.4
    // Zeitmarken eines Rips mit abweichender Dauer laufen systematisch daneben.
    // Kandidaten, deren Dauer exakt zum Spotify-Track passt, bekommen den Vorzug.
    if (durationDiff !== null) score -= Math.min(durationDiff, 20) * 0.45
  }
  if (candidate.instrumental) score += 0.1
  if (typeof candidate.plainLyrics === 'string' && candidate.plainLyrics.trim().length > 0) score += 0.2

  return { track: candidate, titleScore, artistScore, durationDiff, score }
}

/* ------------------------------------------------------------------ */
/* LRC- / Plain-Parser                                                */
/* ------------------------------------------------------------------ */

const LINE_TIME_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const WORD_TIME_RE = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g

function parseTimestampParts(minutes: string, seconds: string, fraction?: string): number {
  const mins = Number(minutes) || 0
  const secs = Number(seconds) || 0
  const frac = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0
  return mins * 60000 + secs * 1000 + frac
}

function parseWordTimestamps(rawText: string, fallbackTime: number): { text: string; words?: LyricWord[] } {
  const text = rawText.replace(/\s+/g, ' ').trim()
  if (!text.includes('<')) return { text }

  const words: LyricWord[] = []
  const matches = [...text.matchAll(WORD_TIME_RE)]
  if (matches.length > 0) {
    const first = matches[0]
    const prefix = text.slice(0, first.index).trim()
    if (prefix) words.push({ timeMs: fallbackTime, text: prefix })
    for (let i = 0; i < matches.length; i += 1) {
      const match = matches[i]
      const start = (match.index ?? 0) + match[0].length
      const end = i + 1 < matches.length ? matches[i + 1].index ?? text.length : text.length
      const segment = text.slice(start, end).replace(WORD_TIME_RE, '').replace(/\s+/g, ' ').trim()
      if (!segment) continue
      words.push({
        timeMs: parseTimestampParts(match[1], match[2], match[3]),
        text: segment
      })
    }
  }

  const plain = text.replace(WORD_TIME_RE, '').replace(/\s+/g, ' ').trim()
  if (words.length === 0) return { text: plain }
  return { text: words.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim(), words }
}

export function parseLrc(raw: string): { lines: LyricLine[]; hasWordSync: boolean } {
  const source = raw.replace(/\r\n?/g, '\n')
  let offsetMs = 0
  const offsetMatch = source.match(/\[offset:\s*([+-]?\d+)\s*\]/i)
  if (offsetMatch) offsetMs = Number(offsetMatch[1]) || 0

  const entries: LyricLine[] = []
  let hasWordSync = false

  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue

    const times: number[] = []
    LINE_TIME_RE.lastIndex = 0
    let match: RegExpExecArray | null
    let lastEnd = 0
    while ((match = LINE_TIME_RE.exec(line)) !== null) {
      // Zeitmarken müssen am Zeilenanfang stehen (mehrere hintereinander möglich,
      // auch durch Leerzeichen getrennt, z. B. "[00:10.00] [00:20.00]Text").
      const gap = line.slice(lastEnd, match.index)
      if (times.length === 0 ? match.index !== 0 : !/^\s*$/.test(gap)) break
      times.push(parseTimestampParts(match[1], match[2], match[3]))
      lastEnd = match.index + match[0].length
    }
    if (times.length === 0) continue

    const remainder = line.slice(lastEnd).trim()
    if (!remainder) {
      // Leere Zeitmarken markieren Pausen (z. B. Instrumental) — behalten, damit
      // die vorherige Zeile dort endet, statt bis zur nächsten Zeile durchzulaufen.
      for (const rawTime of times) {
        entries.push({ timeMs: rawTime - offsetMs, text: '' })
      }
      continue
    }

    const base = parseWordTimestamps(remainder, times[0])
    for (const rawTime of times) {
      const delta = rawTime - times[0]
      const timeMs = rawTime - offsetMs
      const { text } = base
      if (!text) continue
      if (base.words && base.words.length > 0) {
        const adjustedWords = base.words.map((w) => ({ timeMs: w.timeMs + delta - offsetMs, text: w.text }))
        hasWordSync = true
        entries.push({ timeMs, text, words: adjustedWords })
      } else {
        entries.push({ timeMs, text })
      }
    }
  }

  entries.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
  // Externe LRC-Dateien enthalten gelegentlich doppelte Zeitmarken.
  const deduped: LyricLine[] = []
  for (const entry of entries) {
    const prev = deduped[deduped.length - 1]
    if (prev && prev.timeMs === entry.timeMs && prev.text === entry.text) continue
    deduped.push(entry)
  }
  return { lines: deduped, hasWordSync }
}

export function parsePlainLyrics(raw: string): LyricLine[] {
  const cleaned = raw.replace(/\r\n?/g, '\n')
  const rawLines = cleaned.split('\n').map((line) => line.replace(/\s+$/g, '').trim())
  const lines: LyricLine[] = []
  let previousBlank = false
  for (const line of rawLines) {
    if (/^(paroles de la chanson|lyrics? by|songtext von)\b/i.test(line) && lines.length === 0) continue
    if (!line) {
      if (lines.length > 0 && !previousBlank) {
        lines.push({ timeMs: null, text: '' })
        previousBlank = true
      }
      continue
    }
    lines.push({ timeMs: null, text: line })
    previousBlank = false
  }
  while (lines.length > 0 && lines[lines.length - 1].text === '') lines.pop()
  return lines
}

/* ------------------------------------------------------------------ */
/* LRCLIB                                                             */
/* ------------------------------------------------------------------ */

async function lrclibGet(query: LyricsQuery, durationSec: number): Promise<LrclibTrack | null> {
  if (!query.albumName || durationSec <= 0) return null
  const params = new URLSearchParams({
    track_name: query.trackName.trim(),
    artist_name: query.artists.join(', ').trim(),
    album_name: query.albumName.trim(),
    duration: String(durationSec)
  })
  const res = await fetchWithTimeout(`${LRCLIB_BASE}/get?${params.toString()}`, 7000)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`LRCLIB get HTTP ${res.status}`)
  return (await res.json()) as LrclibTrack
}

async function lrclibSearch(params: Record<string, string>): Promise<LrclibTrack[]> {
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value) qs.set(key, value)
  }
  const res = await fetchWithTimeout(`${LRCLIB_BASE}/search?${qs.toString()}`, 7000)
  if (!res.ok) throw new Error(`LRCLIB search HTTP ${res.status}`)
  const body = (await res.json()) as unknown
  return Array.isArray(body) ? (body as LrclibTrack[]) : []
}

async function collectLrclibCandidates(query: LyricsQuery): Promise<{
  candidates: LrclibTrack[]
  reachable: boolean
  exactTrack: LrclibTrack | null
}> {
  const title = query.trackName.trim()
  const primaryArtist = query.artists[0]?.trim() ?? ''
  const cleanTitle = stripDecorations(title)
  const durationSec = query.durationMs && query.durationMs > 0 ? Math.round(query.durationMs / 1000) : 0

  const byId = new Map<string, LrclibTrack>()
  let hadSuccess = false
  let exactTrack: LrclibTrack | null = null

  const add = (items: LrclibTrack[] | LrclibTrack | null): void => {
    if (!items) return
    for (const item of Array.isArray(items) ? items : [items]) {
      if (!item || typeof item !== 'object') continue
      const key =
        item.id !== undefined ? String(item.id) : `${item.trackName ?? ''}|${item.artistName ?? ''}|${item.duration ?? ''}`
      if (!byId.has(key)) byId.set(key, item)
    }
  }

  const run = async (task: Promise<LrclibTrack[] | LrclibTrack | null>): Promise<void> => {
    try {
      const result = await task
      hadSuccess = true
      add(result)
    } catch (err) {
      console.warn('[partyfy] LRCLIB request failed:', err instanceof Error ? err.message : err)
    }
  }

  await Promise.all([
    run(
      lrclibGet(query, durationSec).then((track) => {
        exactTrack = track
        return track
      })
    ),
    run(lrclibSearch({ track_name: title, artist_name: primaryArtist }))
  ])

  if (cleanTitle && normalizeText(cleanTitle) !== normalizeText(title)) {
    await Promise.all([
      run(lrclibSearch({ track_name: cleanTitle, artist_name: primaryArtist })),
      run(lrclibSearch({ q: `${cleanTitle} ${primaryArtist}` }))
    ])
  }

  if (byId.size === 0) {
    await Promise.all([
      run(lrclibSearch({ track_name: title })),
      run(lrclibSearch({ q: `${title} ${primaryArtist}` }))
    ])
  }

  return { candidates: [...byId.values()], reachable: hadSuccess, exactTrack }
}

function hasSyncedLyrics(track: LrclibTrack): boolean {
  return typeof track.syncedLyrics === 'string' && track.syncedLyrics.trim().length > 0
}

async function findLrclibMatch(
  query: LyricsQuery
): Promise<{ track: LrclibTrack | null; reachable: boolean }> {
  const { candidates, reachable, exactTrack } = await collectLrclibCandidates(query)
  const queryDurationSec = query.durationMs && query.durationMs > 0 ? query.durationMs / 1000 : 0

  // /api/get trifft nur bei exakter Dauer + Album → Zeitmarken stammen dann
  // mit hoher Wahrscheinlichkeit von derselben Master-Version wie auf Spotify.
  if (exactTrack && hasSyncedLyrics(exactTrack) && scoreCandidate(exactTrack, query, queryDurationSec, true)) {
    return { track: exactTrack, reachable }
  }

  if (candidates.length === 0) return { track: null, reachable }
  const scored = candidates
    .map((candidate) => scoreCandidate(candidate, query, queryDurationSec))
    .filter((entry): entry is ScoredCandidate => entry !== null)
    .sort((a, b) => b.score - a.score)
  return { track: scored[0]?.track ?? null, reachable }
}

/* ------------------------------------------------------------------ */
/* Lyrics.ovh Fallback                                                */
/* ------------------------------------------------------------------ */

async function fetchLyricsOvh(query: LyricsQuery): Promise<{ lines: LyricLine[]; reachable: boolean }> {
  const artist = query.artists[0]?.trim() ?? ''
  if (!artist || !query.trackName.trim()) return { lines: [], reachable: false }
  const title = stripDecorations(query.trackName)
  const url = `${OVH_BASE}/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`
  try {
    const res = await fetchWithTimeout(url, 7000)
    if (res.status === 404) return { lines: [], reachable: true }
    if (!res.ok) return { lines: [], reachable: false }
    const body = (await res.json()) as { lyrics?: string }
    if (typeof body?.lyrics !== 'string') return { lines: [], reachable: true }
    const cleaned = body.lyrics.replace(/\r\n?/g, '\n')
    const withoutHeader = cleaned.replace(/^\s*Paroles de la chanson[^\n]*\n+/i, '')
    return { lines: parsePlainLyrics(withoutHeader), reachable: true }
  } catch (err) {
    console.warn('[partyfy] Lyrics.ovh request failed:', err instanceof Error ? err.message : err)
    return { lines: [], reachable: false }
  }
}

/**
 * Erkennt abgeschnittene Sync-Texte: deutlich weniger Zeilen als der
 * Plain-Text und die letzte Zeitmarke weit vor dem Trackende. Solche
 * Dateien werden verworfen; stattdessen zeigt der vollständige Plain-Text.
 */
function looksIncomplete(
  query: LyricsQuery,
  syncedLines: LyricLine[],
  plainLyricsRaw: string | null | undefined
): boolean {
  if (!plainLyricsRaw || !query.durationMs || query.durationMs <= 0) return false
  const sungCount = syncedLines.filter((line) => line.text).length
  if (sungCount === 0) return false
  const plainCount = plainLyricsRaw.split('\n').filter((line) => line.trim()).length
  if (plainCount <= sungCount * 1.5 + 4) return false
  const timed = syncedLines.filter((line) => typeof line.timeMs === 'number')
  const lastTime = timed[timed.length - 1]?.timeMs ?? 0
  return lastTime < query.durationMs * 0.72
}

/* ------------------------------------------------------------------ */
/* Öffentliche API                                                    */
/* ------------------------------------------------------------------ */

async function resolveLyrics(query: LyricsQuery): Promise<LyricsResult> {
  const primaryArtist = query.artists[0]?.trim() ?? ''
  if (!query.trackName.trim() || !primaryArtist) {
    return { status: 'not-found', synced: false, source: null, lines: [] }
  }

  // Alle Quellen parallel anfragen (LRCLIB, AMLL, Captions) – die Kette
  // wartet nur auf die langsamste, statt sie seriell zu durchlaufen.
  let lrclibReachable = false
  const [lrclibFound, amll, captionLines] = await Promise.all([
    findLrclibMatch(query)
      .then((found) => {
        lrclibReachable = found.reachable
        return found.track
      })
      .catch((err) => {
        console.warn('[partyfy] LRCLIB lookup failed:', err instanceof Error ? err.message : err)
        return null
      }),
    fetchAmllLyrics(query).catch((err) => {
      console.warn('[partyfy] AMLL lookup failed:', err instanceof Error ? err.message : err)
      return null
    }),
    fetchYouTubeCaptionLyrics(query).catch((err) => {
      console.warn('[partyfy] YouTube captions lookup failed:', err instanceof Error ? err.message : err)
      return null
    })
  ])
  const lrclibMatch = lrclibFound

  if (typeof lrclibMatch?.syncedLyrics === 'string' && lrclibMatch.syncedLyrics.trim()) {
    const parsed = parseLrc(lrclibMatch.syncedLyrics)
    if (parsed.lines.length > 0 && !looksIncomplete(query, parsed.lines, lrclibMatch.plainLyrics)) {
      // Zeitmarken bleiben unverändert – eine automatische Verschiebung anhand
      // der Dauer-Differenz hat sich als unzuverlässig erwiesen (die Differenz
      // stammt oft von Master/Outro/Metadaten, nicht von Intro-Padding).
      // Das Feintuning übernimmt der manuelle globale Offset im Overlay.
      return {
        status: 'found',
        synced: true,
        source: 'lrclib',
        lines: parsed.lines,
        hasWordSync: parsed.hasWordSync || undefined
      }
    }
  }

  if (amll) {
    return {
      status: 'found',
      synced: true,
      source: 'amll',
      lines: amll.lines,
      hasWordSync: amll.hasWordSync || undefined
    }
  }

  if (lrclibMatch?.instrumental) {
    return { status: 'instrumental', synced: false, source: 'lrclib', lines: [] }
  }

  if (captionLines && captionLines.length > 0) {
    return { status: 'found', synced: true, source: 'youtube', lines: captionLines }
  }

  if (typeof lrclibMatch?.plainLyrics === 'string' && lrclibMatch.plainLyrics.trim()) {
    const plain = parsePlainLyrics(lrclibMatch.plainLyrics)
    if (plain.length > 0) {
      return { status: 'found', synced: false, source: 'lrclib', lines: plain }
    }
  }

  const fallback = await fetchLyricsOvh(query)
  if (fallback.lines.length > 0) {
    return { status: 'found', synced: false, source: 'lyrics.ovh', lines: fallback.lines }
  }

  if (!lrclibReachable && !fallback.reachable) {
    return {
      status: 'error',
      synced: false,
      source: null,
      lines: [],
      error: 'Songtext-Dienste sind nicht erreichbar.'
    }
  }

  return { status: 'not-found', synced: false, source: null, lines: [] }
}

export async function getLyrics(query: LyricsQuery): Promise<LyricsResult> {
  const key = cacheKey(query)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.result

  const pending = inflight.get(key)
  if (pending) return pending

  const job = resolveLyrics(query)
    .then((result) => {
      storeCache(key, result)
      return result
    })
    .finally(() => {
      inflight.delete(key)
    })

  inflight.set(key, job)
  return job
}
