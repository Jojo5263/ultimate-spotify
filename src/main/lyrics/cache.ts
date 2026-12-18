import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { LyricLine, LyricsSyncType } from '../../shared/types.ts'
import { normalizeTrackId } from './normalize.ts'

/**
 * Persistenter Lyrics-Cache (positiv, negativ, gepinnte Overrides, Offsets pro Track).
 * Standard: nur im Speicher (Tests). Mit `configurePath()` schreibt der Main-Prozess
 * nach userData/lyrics-cache.json.
 */

export type CachedLyrics = {
  trackId: string
  providerId: string
  source: string
  syncType: LyricsSyncType
  lines: LyricLine[]
  hasWordSync?: boolean
  score?: number
  durationDiffMs?: number | null
  offsetMs: number
  fetchedAt: number
  title: string
  artists: string[]
  album?: string
  durationMs?: number | null
  externalId?: string
  isInstrumental?: boolean
}

export type LyricsStoreData = {
  version: 1
  positive: Record<string, CachedLyrics>
  negative: Record<string, { at: number; expiresAt: number }>
  pinned: Record<string, CachedLyrics>
  offsets: Record<string, number>
}

const POSITIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000
const MAX_ENTRIES = 250

function emptyData(): LyricsStoreData {
  return { version: 1, positive: {}, negative: {}, pinned: {}, offsets: {} }
}

export class LyricsStore {
  private data: LyricsStoreData = emptyData()
  private filePath: string | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null

  configurePath(path: string): void {
    this.filePath = path
    this.load()
  }

  private load(): void {
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<LyricsStoreData>
      if (parsed && typeof parsed === 'object') {
        this.data = {
          version: 1,
          positive: parsed.positive ?? {},
          negative: parsed.negative ?? {},
          pinned: parsed.pinned ?? {},
          offsets: parsed.offsets ?? {}
        }
      }
    } catch {
      this.data = emptyData()
    }
  }

  private saveSoon(): void {
    if (!this.filePath) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.flush(), 250)
    this.saveTimer.unref?.()
  }

  flush(): void {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      writeFileSync(this.filePath, JSON.stringify(this.data), 'utf8')
    } catch {
      // Cache ist Best-Effort – niemals die Suche blockieren.
    }
  }

  private prune(record: Record<string, unknown>, max: number): void {
    const keys = Object.keys(record)
    if (keys.length <= max) return
    for (let i = 0; i < keys.length - max; i += 1) delete record[keys[i]]
  }

  getPinned(trackId: string): CachedLyrics | null {
    return this.data.pinned[normalizeTrackId(trackId)] ?? null
  }

  setPinned(trackId: string, entry: CachedLyrics): void {
    const key = normalizeTrackId(trackId)
    this.data.pinned[key] = { ...entry, trackId: key }
    this.data.positive[key] = this.data.pinned[key]
    this.saveSoon()
  }

  clearPinned(trackId: string): boolean {
    const key = normalizeTrackId(trackId)
    const had = key in this.data.pinned
    delete this.data.pinned[key]
    delete this.data.positive[key]
    if (had) this.saveSoon()
    return had
  }

  getPositive(trackId: string, now = Date.now()): CachedLyrics | null {
    const key = normalizeTrackId(trackId)
    const entry = this.data.positive[key]
    if (!entry) return null
    if (now - entry.fetchedAt > POSITIVE_TTL_MS) {
      delete this.data.positive[key]
      this.saveSoon()
      return null
    }
    return entry
  }

  setPositive(entry: CachedLyrics): void {
    const key = normalizeTrackId(entry.trackId)
    this.data.positive[key] = { ...entry, trackId: key }
    delete this.data.negative[key]
    this.prune(this.data.positive as Record<string, unknown>, MAX_ENTRIES)
    this.saveSoon()
  }

  isNegative(trackId: string, now = Date.now()): boolean {
    const key = normalizeTrackId(trackId)
    const entry = this.data.negative[key]
    if (!entry) return false
    if (now > entry.expiresAt) {
      delete this.data.negative[key]
      this.saveSoon()
      return false
    }
    return true
  }

  setNegative(trackId: string, now = Date.now()): void {
    const key = normalizeTrackId(trackId)
    this.data.negative[key] = { at: now, expiresAt: now + NEGATIVE_TTL_MS }
    this.prune(this.data.negative as Record<string, unknown>, MAX_ENTRIES)
    this.saveSoon()
  }

  clearNegative(trackId: string): void {
    delete this.data.negative[normalizeTrackId(trackId)]
    this.saveSoon()
  }

  getOffset(trackId: string): number {
    return this.data.offsets[normalizeTrackId(trackId)] ?? 0
  }

  setOffset(trackId: string, offsetMs: number): number {
    const key = normalizeTrackId(trackId)
    const clamped = Math.max(-15000, Math.min(15000, Math.round(offsetMs) || 0))
    if (clamped === 0) delete this.data.offsets[key]
    else this.data.offsets[key] = clamped
    this.saveSoon()
    return clamped
  }

  /** Positiven + negativen Cache leeren (Pins/Offsets bleiben – sie sind Nutzer-Entscheidungen). */
  clearSearchCache(): void {
    this.data.positive = {}
    this.data.negative = {}
    this.saveSoon()
  }

  clearAll(): void {
    this.data = emptyData()
    this.saveSoon()
  }
}

export const NEGATIVE_CACHE_TTL_MS = NEGATIVE_TTL_MS
export const POSITIVE_CACHE_TTL_MS = POSITIVE_TTL_MS
