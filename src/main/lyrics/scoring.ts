import type { LyricsQuery } from '../../shared/types.ts'
import {
  analyzeTitle,
  artistSimilarity,
  normalizeQuery,
  normalizeText,
  titleSimilarity
} from './normalize.ts'
import { stripLeadingCreditLines } from './lrcParser.ts'
import type { NormalizedQuery, RawLyricsCandidate, TitleFlags } from './types.ts'

/**
 * Match-Scoring & Qualitätsfilter. Score immer 0..1 (nachvollziehbar gewichtet):
 *   Titel 0.34 · Artist 0.26 · Album 0.08 · Dauer 0.22 · Sync-Qualität 0.10
 * Gates (Titel/Artist-Mindestwerte, Versionskonsistenz, Dauer für Synced,
 * Garbage) entscheiden zusätzlich über Annahme/Ablehnung.
 */

export type ScoreBreakdown = {
  score: number
  titleScore: number
  artistScore: number
  albumScore: number
  durationScore: number
  syncBonus: number
  durationDiffMs: number | null
  accepted: boolean
  rejectionReason?: string
}

const DUMMY_RE =
  /\b(lyrics?\s*(not\s+available|unavailable|n\/a)|no lyrics|kein songtext|songtext nicht verf(?:u|ü)gbar|this song is an instrumental|暂无歌词|无歌词)\b/i
const CREDIT_RE =
  /^(lyrics?\s*(by|written by)|compo(sed|ser)|produced by|music by|arranged by|written by|mixed by|mastered by|recorded by|published by|copyright|©|℗|all rights reserved|作词|作曲|编曲|制作人?)\b/i

export function isGarbageText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 20) return true
  const replacementChars = (trimmed.match(/�/g) ?? []).length
  if (replacementChars / Math.max(1, trimmed.length) > 0.03) return true
  return /^(lyrics not available|no lyrics found|kein songtext)[^\n]*$/i.test(trimmed)
}

/** Linienbasierte Garbage-Erkennung: leer, Dummy-Meldungen, reine Credits, kaputte Kodierung. */
export function detectGarbageLines(
  lines: Array<{ text: string }>,
  instrumental = false
): string | null {
  const sung = lines.map((l) => l.text.trim()).filter(Boolean)
  if (sung.length === 0) return instrumental ? null : 'empty'
  if (instrumental) return null

  const totalChars = sung.reduce((sum, l) => sum + l.length, 0)
  const fullText = sung.join('\n')
  if (totalChars < 20) return 'too-short'

  const replacementChars = (fullText.match(/�/g) ?? []).length
  if (replacementChars / Math.max(1, totalChars) > 0.03) return 'mojibake'

  const dummyCount = sung.filter((l) => DUMMY_RE.test(l)).length
  if (dummyCount / sung.length > 0.5) return 'dummy-message'
  if (sung.length <= 2 && dummyCount > 0) return 'dummy-message'

  const creditCount = sung.filter((l) => CREDIT_RE.test(l)).length
  if (creditCount / sung.length > 0.6) return 'credits-only'

  return null
}

function durationScoreFor(diffMs: number | null): number {
  if (diffMs === null) return 0.35 // unbekannt: neutral-niedrig
  const s = diffMs / 1000
  if (s <= 2) return 1
  if (s <= 3.5) return 0.9
  if (s <= 5) return 0.75
  if (s <= 10) return 0.45
  if (s <= 20) return 0.2
  if (s <= 30) return 0.08
  return 0
}

function versionPenalty(queryFlags: TitleFlags, candidateTitle: string, candidateAlbum?: string): { penalty: number; reason?: string } {
  const cand = analyzeTitle(`${candidateTitle} ${candidateAlbum ?? ''}`)
  const cf = cand.flags
  const pairs: Array<[keyof TitleFlags, string]> = [
    ['isLive', 'live'],
    ['isRemix', 'remix'],
    ['isAcoustic', 'acoustic'],
    ['isSpedUp', 'sped-up'],
    ['isSlowed', 'slowed']
  ]
  for (const [flag, label] of pairs) {
    if (queryFlags[flag] !== cf[flag]) {
      return {
        penalty: 0.22,
        reason: `version-mismatch:${label} (query=${queryFlags[flag]}, candidate=${cf[flag]})`
      }
    }
  }
  return { penalty: 0 }
}

export function albumScoreFor(query: NormalizedQuery, candidateAlbum?: string): number {
  if (!query.albumName && !candidateAlbum) return 0.5
  if (!query.albumName || !candidateAlbum) return 0.4
  const q = normalizeText(query.cleanAlbum || query.albumName)
  const c = normalizeText(candidateAlbum)
  if (!q || !c) return 0.4
  if (q === c) return 1
  if (q.includes(c) || c.includes(q)) return 0.85
  return Math.max(0, titleSimilarity(query.cleanAlbum || query.albumName, candidateAlbum) - 0.2)
}

export function scoreCandidate(
  candidate: RawLyricsCandidate,
  query: NormalizedQuery | LyricsQuery
): ScoreBreakdown {
  const normalized: NormalizedQuery =
    'cleanTitle' in query && 'flags' in query
      ? (query as NormalizedQuery)
      : normalizeQuery(query as LyricsQuery)

  const titleScore = titleSimilarity(normalized.title, candidate.title)
  // Primary Artist stärker als Featured: Score über alle Query-Artists, Primary separat geboostet.
  const primaryScore = normalized.primaryArtist
    ? artistSimilarity([normalized.primaryArtist], candidate.artists.join(', '))
    : 0
  const anyArtistScore = artistSimilarity(normalized.artists, candidate.artists.join(', '))
  // Primary Artist zählt deutlich stärker als ein Gast-/Featured-Artist.
  const artistScore =
    normalized.artists.length > 0 ? primaryScore * 0.65 + anyArtistScore * 0.35 : anyArtistScore

  const albumScore = albumScoreFor(normalized, candidate.album)
  const durationDiffMs =
    normalized.durationMs && candidate.durationMs != null
      ? Math.abs(candidate.durationMs - normalized.durationMs)
      : null
  const durationScore = durationScoreFor(durationDiffMs)
  const syncBonus =
    candidate.syncType === 'word' ? 0.1 : candidate.syncType === 'line' ? 0.07 : candidate.syncType === 'instrumental' ? 0.05 : 0.02

  let score =
    titleScore * 0.34 + artistScore * 0.26 + albumScore * 0.08 + durationScore * 0.22 + syncBonus

  const instrumental =
    candidate.isInstrumental === true ||
    candidate.syncType === 'instrumental' ||
    normalized.flags.isInstrumental
  const version = versionPenalty(normalized.flags, candidate.title, candidate.album)
  score -= version.penalty

  // Synced-Kandidaten mit stark abweichender Dauer laufen zeitlich daneben:
  // harte Ablehnung für word/line ab >12 s (Plain-Downgrade macht die Orchestrierung).
  const synced = candidate.syncType === 'word' || candidate.syncType === 'line'
  const durationReject = synced && durationDiffMs !== null && durationDiffMs > 12000

  const garbage = detectGarbageLines(
    stripLeadingCreditLines(candidate.lines, { title: candidate.title, artists: candidate.artists }),
    instrumental
  )
  if (garbage) {
    return {
      score: Math.max(0, Math.min(1, score)),
      titleScore, artistScore, albumScore, durationScore, syncBonus,
      durationDiffMs, accepted: false, rejectionReason: `garbage:${garbage}`
    }
  }

  let rejectionReason: string | undefined
  if (instrumental && candidate.syncType === 'instrumental') {
    if (titleScore < 0.8) rejectionReason = 'title-score-low'
    else if (!candidate.exact && anyArtistScore < 0.45) rejectionReason = 'artist-score-low'
  } else if (titleScore < 0.8) {
    const rescued = titleScore >= 0.55 && anyArtistScore >= 0.88 && durationDiffMs !== null && durationDiffMs <= 2000
    if (!rescued) rejectionReason = 'title-score-low'
  }
  if (!rejectionReason && !candidate.exact && anyArtistScore < 0.45) {
    rejectionReason = 'artist-score-low'
  }
  if (!rejectionReason && version.penalty > 0 && synced) {
    rejectionReason = version.reason
  }
  if (!rejectionReason && durationReject) {
    rejectionReason = 'duration-mismatch-synced'
  }
  if (!rejectionReason && score < 0.55) {
    rejectionReason = 'score-low'
  }

  return {
    score: Math.max(0, Math.min(1, score)),
    titleScore,
    artistScore,
    albumScore,
    durationScore,
    syncBonus,
    durationDiffMs,
    accepted: rejectionReason === undefined,
    rejectionReason
  }
}

/** Abgeschnittene Sync-Texte erkennen (deutlich weniger Zeilen als Plain, letzte Zeitmarke weit vor Ende). */
export function looksIncomplete(
  durationMs: number | undefined,
  syncedLines: Array<{ text: string; timeMs: number | null }>,
  plainCount: number
): boolean {
  if (!durationMs || durationMs <= 0) return false
  const sungCount = syncedLines.filter((line) => line.text).length
  if (sungCount === 0 || plainCount <= sungCount * 1.5 + 4) return false
  const timed = syncedLines.filter((line) => typeof line.timeMs === 'number')
  const lastTime = timed[timed.length - 1]?.timeMs ?? 0
  return lastTime < durationMs * 0.72
}

