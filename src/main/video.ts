import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { VideoInfo, VideoKind, VideoQuery } from '../shared/types'

/**
 * Musikvideo-Suche über die YouTube Data API v3.
 *
 * Quoten-Schutz (Free Tier): höchstens eine Suche pro Song (search.list
 * kostet 100 Einheiten), danach persistenter Cache im userData-Ordner –
 * auch Negativ-Ergebnisse, damit nie doppelt gesucht wird. Der API-Key
 * liegt in einer separaten Datei (0600) im userData-Ordner und wird
 * niemals ins Repo oder in die normalen Settings geschrieben.
 */

const USER_AGENT = 'UltimateSpotify/1.0 (local TV display client)'
const SEARCH_BASE = 'https://www.googleapis.com/youtube/v3/search'
const VIDEOS_BASE = 'https://www.googleapis.com/youtube/v3/videos'

let userDataDir = ''
let cache: Record<string, VideoInfo | null> | null = null

export function configureVideo(dir: string): void {
  userDataDir = dir
  cache = null
}

function keyFilePath(): string {
  return join(userDataDir, 'youtube_api_key')
}

function cacheFilePath(): string {
  return join(userDataDir, 'video-cache.json')
}

function resolveApiKey(): string | null {
  const fromEnv = process.env['YOUTUBE_API_KEY']?.trim()
  if (fromEnv) return fromEnv
  if (!userDataDir) return null
  try {
    const path = keyFilePath()
    if (!existsSync(path)) return null
    const value = readFileSync(path, 'utf8').trim()
    return value || null
  } catch {
    return null
  }
}

export function hasYouTubeApiKey(): boolean {
  return resolveApiKey() !== null
}

/** Speichert den Key in einer Datei mit Rechten 0600 im userData-Ordner. */
export function setYouTubeApiKey(key: string): boolean {
  const trimmed = key.trim()
  if (!trimmed || !userDataDir) return hasYouTubeApiKey()
  const path = keyFilePath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, trimmed + '\n', { mode: 0o600 })
  return true
}

async function loadCache(): Promise<Record<string, VideoInfo | null>> {
  if (cache) return cache
  cache = {}
  if (!userDataDir) return cache
  try {
    const path = cacheFilePath()
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object') {
        cache = parsed as Record<string, VideoInfo | null>
      }
    }
  } catch {
    cache = {}
  }
  return cache
}

function saveCache(): void {
  if (!userDataDir || !cache) return
  try {
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(cacheFilePath(), JSON.stringify(cache, null, 2), 'utf8')
  } catch {
    // Cache-Schreibfehler sind nicht kritisch.
  }
}

export function videoCacheKey(query: VideoQuery): string {
  // v3: Ranking-/Filter-Änderungen invalidieren ältere (ggf. falsche) Einträge.
  if (query.uri) return `v3:${query.uri}`
  const artists = query.artists.map((a) => normalizeText(a)).join('|')
  const dur = query.durationMs ? Math.round(query.durationMs / 1000) : 0
  return `v3:${normalizeText(query.trackName)}::${artists}::${dur}`
}

function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(a.split(' ').filter(Boolean))
  const tb = new Set(b.split(' ').filter(Boolean))
  if (ta.size === 0 || tb.size === 0) return 0
  let hits = 0
  for (const token of ta) if (tb.has(token)) hits += 1
  return hits / Math.max(ta.size, tb.size)
}

/** ISO-8601-Dauer (PT#H#M#S) in Millisekunden. Pure Funktion (testbar). */
export function parseIsoDuration(iso: string): number {
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/)
  if (!match) return 0
  const hours = Number(match[1] ?? 0)
  const minutes = Number(match[2] ?? 0)
  const seconds = Number(match[3] ?? 0)
  return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000)
}

export type VideoCandidate = {
  videoId: string
  title: string
  channelTitle: string
  durationMs: number
  embeddable: boolean
  /** true, wenn die Region DE in contentRestriction ausgeschlossen ist */
  blockedInRegion: boolean
}

type ScoredCandidate = { candidate: VideoCandidate; score: number; titleScore: number }

function scoreCandidate(candidate: VideoCandidate, query: VideoQuery): ScoredCandidate {
  const trackNorm = normalizeText(query.trackName)
  const titleNorm = normalizeText(candidate.title)
  const titleScore = tokenOverlap(trackNorm, titleNorm)

  let score = titleScore * 6

  const channelNorm = normalizeText(candidate.channelTitle)
  const artistNorms = query.artists.map(normalizeText).filter(Boolean)
  const channelIsArtist = artistNorms.some(
    (artist) => artist && (channelNorm === artist || channelNorm.includes(artist) || artist.includes(channelNorm))
  )
  if (channelIsArtist) score += 6
  if (channelNorm.includes('vevo')) score += 5
  // Topic-Videos sind oft statisch oder regional blockiert – nur als Fallback.
  if (candidate.channelTitle.toLowerCase().includes('- topic')) score -= 4

  // Künstlername im Titel (z. B. "Kilian437 x Jonzon104 - Rodeo") ist ein starkes Signal.
  const titleHasArtist = artistNorms.some((artist) => artist.length >= 3 && titleNorm.includes(artist))
  if (titleHasArtist) score += 3

  const titleLower = candidate.title.toLowerCase()
  if (titleLower.includes('official video') || titleLower.includes('official music video')) score += 6
  else if (titleLower.includes('official')) score += 3
  if (titleLower.includes('lyric')) score += 2
  if (titleLower.includes('official audio') || /\baudio\b/.test(titleLower)) score -= 3

  const queryDuration = query.durationMs ?? 0
  if (queryDuration > 0 && candidate.durationMs > 0) {
    const diffSec = Math.abs(candidate.durationMs - queryDuration) / 1000
    score -= Math.min(diffSec, 60) * 0.35
    if (diffSec <= 5) score += 8
    else if (diffSec <= 15) score += 3
    else if (diffSec > 45) score -= 6
  }

  return { candidate, score, titleScore }
}

/** Reiner Score (für Tests exportiert). */
export function scoreVideoCandidate(candidate: VideoCandidate, query: VideoQuery): number {
  return scoreCandidate(candidate, query).score
}

function classifyKind(candidate: VideoCandidate): VideoKind {
  const channel = candidate.channelTitle.toLowerCase()
  const title = candidate.title.toLowerCase()
  if (channel.includes('- topic')) return 'topic'
  if (title.includes('lyric')) return 'lyric'
  if (channel.includes('vevo') || title.includes('official')) return 'official'
  return 'other'
}

/** Wählt das plausibelste Video; null, wenn kein Kandidat überzeugt. Pure Funktion. */
export function pickBestVideo(
  candidates: VideoCandidate[],
  query: VideoQuery
): VideoInfo | null {
  const scored = candidates
    .filter((candidate) => candidate.embeddable && !candidate.blockedInRegion)
    .map((candidate) => scoreCandidate(candidate, query))
    .sort((a, b) => b.score - a.score)
  const best = scored[0]
  if (!best) return null
  // Titel muss grob passen und der Gesamtscore positiv sein –
  // sonst lieber kein Video als ein falsches.
  if (best.titleScore < 0.4 || best.score < 2) return null
  const { candidate } = best
  return {
    videoId: candidate.videoId,
    title: candidate.title,
    channel: candidate.channelTitle,
    kind: classifyKind(candidate),
    durationMs: candidate.durationMs
  }
}

/** Nur Cache-Lookup ohne Suche (keine Quota-Kosten). */
export async function getCachedVideo(query: VideoQuery): Promise<VideoInfo | null> {
  const store = await loadCache()
  const key = videoCacheKey(query)
  return key in store ? store[key] : null
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 9000)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

type SearchItem = { id?: { videoId?: string } }
type ContentRestriction = { allowed?: string[]; blocked?: string[] }

type VideoDetailItem = {
  id?: string
  snippet?: { title?: string; channelTitle?: string }
  contentDetails?: { duration?: string; contentRestriction?: ContentRestriction[] }
  status?: { embeddable?: boolean }
}

function blockedInGermany(restr: ContentRestriction[] | undefined): boolean {
  if (!restr || restr.length === 0) return false
  for (const entry of restr) {
    if (Array.isArray(entry.allowed) && !entry.allowed.includes('DE')) return true
    if (Array.isArray(entry.blocked) && entry.blocked.includes('DE')) return true
  }
  return false
}

/**
 * Sucht das Musikvideo zu einem Track. Ergebnis wird gecacht (auch null).
 * Ohne API-Key oder bei Netzwerk-/API-Fehlern: null (nichts wird gecacht,
 * damit ein später hinterlegter Key sofort wirkt).
 */
export async function searchVideo(query: VideoQuery): Promise<VideoInfo | null> {
  const store = await loadCache()
  const key = videoCacheKey(query)
  if (key in store) return store[key]

  const apiKey = resolveApiKey()
  if (!apiKey) return null

  const artist = query.artists[0] ?? ''
  const q = `${artist} ${query.trackName}`.trim()
  if (!q) return null

  let searchJson: { items?: SearchItem[] }
  try {
    const url = `${SEARCH_BASE}?${new URLSearchParams({
      part: 'snippet',
      type: 'video',
      maxResults: '12',
      q,
      key: apiKey
    }).toString()}`
    searchJson = (await fetchJson(url)) as { items?: SearchItem[] }
  } catch (err) {
    console.warn('[partyfy] YouTube search failed:', err instanceof Error ? err.message : err)
    return null
  }

  const videoIds = (searchJson.items ?? [])
    .map((item) => item.id?.videoId)
    .filter((id): id is string => Boolean(id))

  if (videoIds.length === 0) {
    store[key] = null
    saveCache()
    return null
  }

  let candidates: VideoCandidate[]
  try {
    const url = `${VIDEOS_BASE}?${new URLSearchParams({
      part: 'snippet,contentDetails,status',
      id: videoIds.join(','),
      key: apiKey
    }).toString()}`
    const details = (await fetchJson(url)) as { items?: VideoDetailItem[] }
    candidates = (details.items ?? [])
      .filter((item) => typeof item.id === 'string')
      .map((item) => ({
        videoId: item.id as string,
        title: item.snippet?.title ?? '',
        channelTitle: item.snippet?.channelTitle ?? '',
        durationMs: parseIsoDuration(item.contentDetails?.duration ?? ''),
        embeddable: item.status?.embeddable !== false,
        blockedInRegion: blockedInGermany(item.contentDetails?.contentRestriction)
      }))
  } catch (err) {
    console.warn('[partyfy] YouTube video details failed:', err instanceof Error ? err.message : err)
    return null
  }

  const best = pickBestVideo(candidates, query)
  store[key] = best
  saveCache()
  return best
}
