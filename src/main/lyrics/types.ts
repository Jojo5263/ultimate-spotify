import type {
  LyricLine,
  LyricsQuery,
  LyricsSource,
  LyricsSyncType
} from '../../shared/types.ts'

/** Versions-Flags, die aus Titel/Album gelesen werden (für Scoring-Konsistenz). */
export type TitleFlags = {
  isLive: boolean
  isRemix: boolean
  isAcoustic: boolean
  isInstrumental: boolean
  isSpedUp: boolean
  isSlowed: boolean
  isRemaster: boolean
}

/** Vollständig normalisierte Abfrage – Eingabe für Provider und Scoring. */
export type NormalizedQuery = {
  original: LyricsQuery
  trackId: string
  title: string
  cleanTitle: string
  flags: TitleFlags
  featuredArtists: string[]
  primaryArtist: string
  artists: string[]
  albumName?: string
  cleanAlbum: string
  durationMs?: number
  /** Suchvarianten (bereinigt, Umlaut-Ausgeschrieben, Artist-Kombinationen), dedupliziert. */
  titleVariants: string[]
  artistVariants: string[]
}

/**
 * Roh-Kandidat eines Providers (noch unbewertet). Die Orchestrierung scoriert,
 * filtert Garbage und wählt – Provider liefern nur Material + Metadaten.
 */
export type RawLyricsCandidate = {
  providerId: string
  source: LyricsSource
  title: string
  artists: string[]
  album?: string
  durationMs?: number | null
  syncType: LyricsSyncType
  lines: LyricLine[]
  /** Ungetaktete Alternative desselben Treffers (für Downgrade bei Dauer-Mismatch). */
  plainLines?: LyricLine[]
  hasWordSync?: boolean
  /** Offset aus dem LRC-Header der Quelle, in ms. */
  lrcOffsetMs?: number
  externalId?: string
  isInstrumental?: boolean
  /** Provider hat serverseitig exakt geprüft (z. B. LRCLIB /get mit Album+Dauer, AMLL per Spotify-ID). */
  exact?: boolean
}

export type LyricsProvider = {
  id: string
  name: string
  /** Niedriger = früher/bevorzugt. */
  priority: number
  /** Tier: 1 = schnell/zuverlässig (synced), 2 = optionale Synced-Quellen, 3 = Plain-Fallbacks. */
  tier: 1 | 2 | 3
  supportsSynced: boolean
  supportsWordSync: boolean
  /** true, wenn ohne Konfiguration (Env/Key) nicht nutzbar. */
  requiresConfig: boolean
  timeoutMs: number
  search: (query: NormalizedQuery, signal: AbortSignal) => Promise<RawLyricsCandidate[]>
}

export type SearchStep = {
  trackName: string
  artistName?: string
  albumName?: string
  durationSec?: number
  label: string
}
