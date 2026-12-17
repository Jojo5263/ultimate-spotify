import type { LyricLine, LyricsQuery } from '../shared/types'
import { getCachedVideo } from './video.ts'

/**
 * YouTube-Untertitel als Lyrics-Quelle (Innertube-API, kein Key nötig).
 *
 * Ablauf: Player-Antwort (ANDROID-Client) → Caption-Spur wählen →
 * timedtext als json3 → Segmente zu Zeilen rekonstruieren (Rolling-ASR-
 * Duplikate werden über Wort-Überlappung entfernt). Die Video-ID kommt
 * aus der gecachten YouTube-Suche des Video-Features – keine Extrakosten.
 * Die InnerTube-API ist undokumentiert und kann brechen; Fehler fallen
 * lautlos auf die nächste Quelle zurück.
 */

const PLAYER_URL = 'https://youtube.com/youtubei/v1/player?prettyPrint=false'
const USER_AGENT = 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) 14'

export type CaptionEvent = {
  tStartMs?: number
  dDurationMs?: number
  segs?: Array<{ utf8?: string }>
}

type Word = { text: string; startMs: number; endMs: number }

function eventWords(event: CaptionEvent): string[] {
  const text = (event.segs ?? [])
    .map((seg) => seg.utf8 ?? '')
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  return text ? text.split(' ').filter(Boolean) : []
}

/**
 * Baut aus json3-Caption-Events Lyrics-Zeilen. Rolling Auto-Captions
 * wiederholen Wortfolgen – die Überlappung wird wortgenau entfernt.
 * Reine Funktion (testbar).
 */
export function json3ToLines(events: CaptionEvent[]): LyricLine[] {
  const words: Word[] = []
  for (const event of events) {
    const evWords = eventWords(event)
    if (evWords.length === 0) continue
    const startMs = typeof event.tStartMs === 'number' ? event.tStartMs : 0
    const durationMs = typeof event.dDurationMs === 'number' && event.dDurationMs > 0 ? event.dDurationMs : 2000
    const perWord = durationMs / evWords.length

    // Größte Überlappung: Suffix der gesammelten Wörter == Präfix dieses Events.
    let overlap = 0
    const maxOverlap = Math.min(words.length, evWords.length)
    outer: for (let k = maxOverlap; k > 0; k -= 1) {
      for (let i = 0; i < k; i += 1) {
        const assembled = words[words.length - k + i]?.text.toLowerCase()
        if (assembled !== evWords[i].toLowerCase()) continue outer
      }
      overlap = k
      break
    }

    for (let i = overlap; i < evWords.length; i += 1) {
      words.push({
        text: evWords[i],
        startMs: Math.round(startMs + i * perWord),
        endMs: Math.round(startMs + (i + 1) * perWord)
      })
    }
  }

  const lines: LyricLine[] = []
  let current: Word[] = []
  const flush = (): void => {
    if (current.length === 0) return
    lines.push({
      timeMs: current[0].startMs,
      text: current.map((w) => w.text).join(' ')
    })
    current = []
  }
  for (const word of words) {
    if (current.length > 0) {
      const prev = current[current.length - 1]
      const gap = word.startMs - prev.endMs
      const chars = current.reduce((sum, w) => sum + w.text.length + 1, 0)
      const sentenceEnd = /[.!?]$/.test(prev.text)
      if (gap > 800 || (sentenceEnd && gap > 300) || (chars > 84 && gap > 250)) flush()
    }
    current.push(word)
  }
  flush()
  return lines
}

type CaptionTrack = {
  baseUrl?: string
  languageCode?: string
  kind?: string
}

type PlayerResponse = {
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } }
  videoDetails?: { lengthSeconds?: string }
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function chooseCaptionTrack(tracks: CaptionTrack[]): CaptionTrack | null {
  const langRank = (code: string): number => {
    const lang = code.toLowerCase()
    if (lang.startsWith('de')) return 0
    if (lang.startsWith('en')) return 1
    if (lang.startsWith('fr') || lang.startsWith('es') || lang.startsWith('it')) return 2
    return 3
  }
  const usable = tracks.filter((track) => typeof track.baseUrl === 'string' && track.baseUrl.length > 0)
  usable.sort((a, b) => {
    const aRank = a.kind === 'asr' ? 10 : 0
    const bRank = b.kind === 'asr' ? 10 : 0
    return aRank + langRank(a.languageCode ?? '') - (bRank + langRank(b.languageCode ?? ''))
  })
  return usable[0] ?? null
}

async function fetchPlayer(videoId: string, clientName: string, clientVersion: string): Promise<PlayerResponse> {
  return (await fetchJson(PLAYER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT
    },
    body: JSON.stringify({
      context: {
        client: { clientName, clientVersion, hl: 'en', gl: 'DE' }
      },
      videoId,
      playbackContext: { contentPlaybackContext: { vis: 0 } }
    })
  })) as PlayerResponse
}

async function fetchCaptionLines(
  videoId: string,
  spotifyDurationMs?: number
): Promise<LyricLine[] | null> {
  let player: PlayerResponse | null = null
  const clients: Array<[string, string]> = [
    ['ANDROID', '20.10.38'],
    ['IOS', '20.10.38']
  ]
  for (const [name, version] of clients) {
    try {
      const response = await fetchPlayer(videoId, name, version)
      const tracks = response.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
      if (tracks.length > 0) {
        player = response
        break
      }
    } catch {
      // nächster Client
    }
  }
  if (!player) return null

  const track = chooseCaptionTrack(
    player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
  )
  if (!track?.baseUrl) return null

  const separator = track.baseUrl.includes('?') ? '&' : '?'
  let json3: { events?: CaptionEvent[] }
  try {
    json3 = (await fetchJson(`${track.baseUrl}${separator}fmt=json3`, {
      headers: { 'User-Agent': USER_AGENT }
    })) as { events?: CaptionEvent[] }
  } catch {
    return null
  }

  const lines = json3ToLines(json3.events ?? [])
  if (lines.length < 4) return null

  // Intro-/Outro-Differenz zwischen Video und Spotify-Version grob ausgleichen.
  const videoDurationMs = Number(player.videoDetails?.lengthSeconds ?? 0) * 1000
  if (spotifyDurationMs && spotifyDurationMs > 0 && videoDurationMs > 0) {
    const shift = Math.max(-5000, Math.min(5000, Math.round((videoDurationMs - spotifyDurationMs) / 2)))
    if (shift !== 0) {
      for (const line of lines) {
        line.timeMs = Math.max(0, (line.timeMs ?? 0) + shift)
      }
    }
  }
  return lines
}

/** Lyrics aus YouTube-Untertiteln zum bereits bekannten (gecachten) Musikvideo.
 *  Bewusst ohne eigene Suche: keine zusätzliche Quota, Best-Effort-Fallback. */
export async function fetchYouTubeCaptionLyrics(query: LyricsQuery): Promise<LyricLine[] | null> {
  const video = await getCachedVideo({
    uri: query.uri,
    trackName: query.trackName,
    artists: query.artists,
    durationMs: query.durationMs
  })
  if (!video) return null
  return fetchCaptionLines(video.videoId, query.durationMs)
}
