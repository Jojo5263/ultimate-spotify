import type { LyricsQuery } from '../../shared/types.ts'
import type { NormalizedQuery, SearchStep, TitleFlags } from './types.ts'

/**
 * Metadaten-Normalisierung für Lyrics-Suche und -Scoring.
 * Reine Funktionen (kein I/O) – direkt unit-testbar.
 */

const FEATURE_RE = /\((?:feat\.?|ft\.?|featuring|with)\s+([^)]+)\)/gi
const FEATURE_TAIL_RE = /\s+(?:feat\.?|ft\.?|featuring)\s+([^\-[(\]]+)$/i

function detectFlags(raw: string): TitleFlags {
  const t = raw.toLowerCase()
  return {
    // "live" nur als Klammer-/Suffixzusatz oder "Live at/from/in …", nicht in Titeln wie "Live Forever"
    isLive:
      /(?:[\(\[]|-\s*)(?:live|konzert)\b/.test(t) || /\blive\s+(?:at|from|in|on)\b/.test(t),
    isRemix: /\b(remix|remixed|rework|bootleg)\b/.test(t),
    isAcoustic: /\b(acoustic|akustik|unplugged)\b/.test(t),
    isInstrumental: /\b(instrumental)\b/.test(t),
    isSpedUp: /\b(sped[- ]?up|nightcore)\b/.test(t),
    isSlowed: /\b(slowed|slowed \+ reverb)\b/.test(t),
    isRemaster: /\bremaster(ed)?\b/.test(t)
  }
}

/** Extrahiert Featured Artists und bereinigt den Titel um Versions-/Feature-Zusätze. */
export function analyzeTitle(rawTitle: string): {
  clean: string
  featuredArtists: string[]
  flags: TitleFlags
} {
  const featuredArtists: string[] = []
  let title = rawTitle ?? ''

  for (const match of title.matchAll(FEATURE_RE)) {
    for (const name of splitArtistList(match[1])) featuredArtists.push(name)
  }
  const tail = title.match(FEATURE_TAIL_RE)
  if (tail) {
    for (const name of splitArtistList(tail[1])) featuredArtists.push(name)
  }

  const cleaned = title
    .replace(FEATURE_RE, ' ')
    .replace(FEATURE_TAIL_RE, ' ')
    .replace(/\s*\[prod\.? by[^\]]*\]\s*/gi, ' ')
    .replace(/\s*[([{]\s*(feat\.?|ft\.?|with|from|remaster(ed)?|live|radio edit|edit|mix|version|mono|stereo|deluxe|bonus|explicit|clean|soundtrack|original|acoustic|instrumental|karaoke|sped[- ]?up|slowed|nightcore)[^)\]}]*[)\]}]\s*/gi, ' ')
    .replace(/\s+-\s+(remaster(ed)?\b.*|live\b.*|radio edit\b.*|single version\b.*|album version\b.*|mono\b.*|stereo\b.*|acoustic\b.*|instrumental\b.*|deluxe\b.*|bonus track\b.*|explicit\b.*|clean version\b.*|karaoke version\b.*)$/i, '')
    .replace(/\s*\((explicit|clean|bonus track)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-–—\s]+|[-–—\s]+$/g, '')

  return {
    clean: cleaned || (rawTitle ?? '').trim(),
    featuredArtists: [...new Set(featuredArtists)],
    flags: detectFlags(rawTitle ?? '')
  }
}

export function stripDecorations(input: string): string {
  return analyzeTitle(input).clean
}

/** Basis-Normalisierung: Kleinschreibung, Diakritika weg, `&`→`and`, Satzzeichen weg. */
export function normalizeText(input: string): string {
  return (input ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/&/g, ' and ')
    .replace(/[’'`´]/g, '')
    .replace(/\b(?:feat|ft|featuring)\b\.?/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/**
 * Umlaute ausgeschrieben (ä→ae, ö→oe, ü→ue, ß→ss) – Suchvariante für Quellen,
 * die die Transkription statt der diakritika-bereinigten Form führen
 * (häufig bei Deutschrap/Nischen-Tracks).
 */
export function expandUmlauts(input: string): string {
  return (input ?? '')
    .replace(/ä/g, 'ae').replace(/Ä/g, 'Ae')
    .replace(/ö/g, 'oe').replace(/Ö/g, 'Oe')
    .replace(/ü/g, 'ue').replace(/Ü/g, 'Ue')
    .replace(/ß/g, 'ss')
}

function hasUmlaut(text: string): boolean {
  return /[äöüÄÖÜß]/.test(text)
}

/** Textvarianten für eine Suchanfrage: original, bereinigt, Umlaut-variiert, diakritika-arm. */
export function searchVariants(text: string): string[] {
  const out: string[] = []
  const push = (value: string): void => {
    const v = value.trim().replace(/\s+/g, ' ')
    if (v && !out.some((existing) => normalizeText(existing) === normalizeText(v))) out.push(v)
  }
  push(text)
  if (hasUmlaut(text)) push(expandUmlauts(text))
  return out
}

export function splitArtistList(raw: string): string[] {
  const cleaned = (raw ?? '').replace(/\b(?:feat\.?|ft\.?|featuring)\s+/gi, ', ')
  const chunks = cleaned
    .split(/\s*(?:,|;|\/|\burnd\b|\band\b)\s*/i)
    .map((part) => part.trim().replace(/&/g, ' & ').trim())
    .filter(Boolean)
  const expanded = new Set<string>()
  for (const chunk of chunks) {
    if (/\s&\s/.test(chunk)) {
      for (const sub of chunk.split(/\s*&\s*/)) {
        if (sub.trim()) expanded.add(sub.trim())
      }
    } else {
      expanded.add(chunk)
    }
  }
  return [...expanded]
}

export function splitCandidateArtists(raw: string): string[] {
  return splitArtistList(raw)
}

function bigrams(input: string): string[] {
  if (input.length < 2) return [input]
  const out: string[] = []
  for (let i = 0; i < input.length - 1; i += 1) out.push(input.slice(i, i + 2))
  return out
}

export function diceCoefficient(a: string, b: string): number {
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

export function tokenOverlap(a: string, b: string): number {
  const ta = new Set(a.split(' ').filter(Boolean))
  const tb = new Set(b.split(' ').filter(Boolean))
  if (ta.size === 0 || tb.size === 0) return 0
  let hits = 0
  for (const token of ta) if (tb.has(token)) hits += 1
  return hits / Math.max(ta.size, tb.size)
}

export function titleSimilarity(queryTitle: string, candidateTitle: string): number {
  // Umlaut-Variante mitvergleichen (candidate "Mädchen" vs query "Maedchen")
  const variants = (value: string): string[] => {
    const base = normalizeText(value)
    const expanded = normalizeText(expandUmlauts(value))
    return [...new Set([base, expanded].filter(Boolean))]
  }
  const qa = variants(queryTitle)
  const qb = variants(candidateTitle)
  let best = 0
  for (const a of qa) {
    for (const b of qb) {
      if (a === b) return 1
      const sa = normalizeText(stripDecorations(a === qa[0] ? queryTitle : expandUmlauts(queryTitle)))
      const sb = normalizeText(stripDecorations(b === qb[0] ? candidateTitle : expandUmlauts(candidateTitle)))
      if (sa && sb && sa === sb) best = Math.max(best, 0.97)
      else if (sa && sb && (sa.includes(sb) || sb.includes(sa))) best = Math.max(best, 0.9)
      else {
        best = Math.max(
          best,
          tokenOverlap(a, b) * 0.95,
          diceCoefficient(sa.replace(/\s+/g, ''), sb.replace(/\s+/g, ''))
        )
      }
    }
  }
  return Math.min(1, best)
}

/** Artist-Ähnlichkeit: Primary Artist wird vom Aufrufer separat gewichtet; hier Max über alle Paare. */
export function artistSimilarity(queryArtists: string[], candidateArtistRaw: string): number {
  const candidateArtists = splitCandidateArtists(candidateArtistRaw)
  let best = 0
  for (const rawQuery of queryArtists) {
    for (const queryVariant of [rawQuery, expandUmlauts(rawQuery)]) {
      const qn = normalizeText(queryVariant)
      if (!qn) continue
      for (const rawCandidate of candidateArtists) {
        for (const candVariant of [rawCandidate, expandUmlauts(rawCandidate)]) {
          const cn = normalizeText(candVariant)
          if (!cn) continue
          if (qn === cn) return 1
          if (qn.includes(cn) || cn.includes(qn)) best = Math.max(best, 0.88)
          else best = Math.max(best, tokenOverlap(qn, cn) * 0.8)
        }
      }
    }
  }
  return best
}

export function spotifyIdFromUri(uri?: string): string | null {
  if (!uri) return null
  const match = uri.match(/^spotify:track:([A-Za-z0-9]+)$/)
  return match ? match[1] : null
}

/** Stabile Track-ID für Cache/Pinning/Offsets: Spotify-ID bevorzugt, sonst normalisierter Composite-Key. */
export function trackIdForQuery(query: LyricsQuery): string {
  const spotifyId = spotifyIdFromUri(query.uri)
  if (spotifyId) return `spotify:${spotifyId}`
  if (query.uri?.trim()) return query.uri.trim()
  const durationSec = query.durationMs && query.durationMs > 0 ? Math.round(query.durationMs / 1000) : 0
  return [
    'q',
    normalizeText(query.trackName),
    query.artists.map(normalizeText).filter(Boolean).join('|'),
    query.albumName ? normalizeText(query.albumName) : '',
    durationSec || ''
  ].join('::')
}

/** Normalisiert einen rohen Track-ID-String (URI, reine Spotify-ID oder Composite). */
export function normalizeTrackId(trackId: string): string {
  const trimmed = (trackId ?? '').trim()
  const spotifyId = spotifyIdFromUri(trimmed)
  if (spotifyId) return `spotify:${spotifyId}`
  if (/^[A-Za-z0-9]{22}$/.test(trimmed)) return `spotify:${trimmed}`
  return trimmed
}

export function normalizeQuery(query: LyricsQuery): NormalizedQuery {
  const analyzed = analyzeTitle(query.trackName)
  const primaryArtist = query.artists.find((a) => a && a.trim())?.trim() ?? ''
  const albumFlags = query.albumName ? detectFlags(query.albumName) : null
  const flags: TitleFlags = {
    isLive: analyzed.flags.isLive || (albumFlags?.isLive ?? false),
    isRemix: analyzed.flags.isRemix,
    isAcoustic: analyzed.flags.isAcoustic,
    isInstrumental: analyzed.flags.isInstrumental || (albumFlags?.isInstrumental ?? false),
    isSpedUp: analyzed.flags.isSpedUp,
    isSlowed: analyzed.flags.isSlowed,
    isRemaster: analyzed.flags.isRemaster
  }

  const titleVariants = [
    ...new Set(
      [
        analyzed.clean,
        ...searchVariants(analyzed.clean),
        ...searchVariants(query.trackName.trim())
      ].filter(Boolean)
    )
  ]
  const artistVariants = [
    ...new Set(
      [
        primaryArtist,
        ...query.artists.map((a) => a.trim()).filter(Boolean),
        query.artists.filter(Boolean).join(', '),
        query.artists.filter(Boolean).join(' & '),
        ...analyzed.featuredArtists,
        ...searchVariants(primaryArtist),
        ...query.artists.flatMap((a) => searchVariants(a))
      ].filter(Boolean)
    )
  ]

  return {
    original: query,
    trackId: trackIdForQuery(query),
    title: query.trackName.trim(),
    cleanTitle: analyzed.clean,
    flags,
    featuredArtists: analyzed.featuredArtists,
    primaryArtist,
    artists: query.artists.map((a) => a.trim()).filter(Boolean),
    albumName: query.albumName?.trim() || undefined,
    cleanAlbum: query.albumName ? stripDecorations(query.albumName) : '',
    durationMs: query.durationMs && query.durationMs > 0 ? query.durationMs : undefined,
    titleVariants,
    artistVariants
  }
}

/**
 * Query-Wasserfall (4 Stufen, dedupliziert):
 * 1) exakt Titel+Primary+Album+Dauer  2) bereinigt+Primary+Dauer
 * 3) bereinigt+alternativer Artist    4) breite Textsuche ohne Album-Zwang
 */
export function buildSearchWaterfall(query: NormalizedQuery): SearchStep[] {
  const durationSec =
    query.durationMs && query.durationMs > 0 ? Math.round(query.durationMs / 1000) : undefined
  const steps: SearchStep[] = []
  const seen = new Set<string>()
  const push = (step: SearchStep): void => {
    const key = [step.trackName, step.artistName ?? '', step.albumName ?? '', step.durationSec ?? ''].join('|')
    if (!step.trackName || seen.has(key)) return
    seen.add(key)
    steps.push(step)
  }

  // 1) Exakt
  if (query.albumName && durationSec) {
    push({ trackName: query.title, artistName: query.primaryArtist, albumName: query.albumName, durationSec, label: 'exact' })
  }
  // 2) Bereinigt + Primary + Dauer (inkl. Umlaut-Varianten)
  for (const variant of query.titleVariants) {
    push({ trackName: variant, artistName: query.primaryArtist, durationSec, label: 'clean+primary+duration' })
  }
  // 3) Alternative Artist-Strings (alle Artists, Featured, Kombinationen)
  for (const artist of query.artistVariants) {
    if (normalizeText(artist) === normalizeText(query.primaryArtist)) continue
    push({ trackName: query.cleanTitle, artistName: artist, label: 'clean+alt-artist' })
  }
  if (query.artists.length > 1) {
    push({ trackName: query.cleanTitle, artistName: query.artists.join(', '), label: 'clean+all-artists' })
  }
  // 4) Breite Textsuche
  push({ trackName: query.cleanTitle, label: 'broad-title' })
  push({ trackName: query.cleanTitle, artistName: undefined, label: 'broad-q' })

  return steps
}

export function broadQueryText(query: NormalizedQuery): string {
  return `${query.cleanTitle} ${query.primaryArtist}`.trim()
}
