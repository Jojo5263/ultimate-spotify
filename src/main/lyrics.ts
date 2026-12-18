import type { LyricsQuery, LyricsResult } from '../shared/types'
import { LyricsStore } from './lyrics/cache.ts'
import { loadLyricsConfig, providerEnabled, type LyricsConfig } from './lyrics/config.ts'
import { LyricsService } from './lyrics/orchestrator.ts'
import { createAmllProvider } from './lyrics/providers/amll.ts'
import { createGeniusProvider } from './lyrics/providers/genius.ts'
import { createKugouProvider } from './lyrics/providers/kugou.ts'
import { createLrclibProvider } from './lyrics/providers/lrclib.ts'
import { createLyricsOvhProvider } from './lyrics/providers/lyricsOvh.ts'
import { createMusixmatchProvider } from './lyrics/providers/musixmatch.ts'
import { createNeteaseProvider } from './lyrics/providers/netease.ts'
import { createQqProvider } from './lyrics/providers/qq.ts'
import type { LyricsProvider } from './lyrics/types.ts'

/**
 * Songtext-Beschaffung für das Karaoke-Overlay (Fassade der Multi-Source-Pipeline
 * in ./lyrics/). Der Main-Prozess ist das Backend/Proxy-Layer: Der Renderer ruft
 * nur per IPC hierher auf – keine CORS-/Header-Probleme im Browser.
 *
 * Pipeline:
 *   Tier 0: manueller Pin / persistenter Cache (höchste Priorität)
 *   Tier 1: LRCLIB (LRC/Wortgenau) + AMLL (TTML wortgenau) – parallel, Early-Exit
 *   Tier 2: NetEase, Kugou, QQ Music (optional, kein Key) + Musixmatch (nur mit API-Key)
 *   Tier 3: Lyrics.ovh (Plain) + Genius (Plain, nur mit Access-Token)
 *
 * Aktivierung über Env (siehe lyrics/config.ts):
 *   PARTYFY_LYRICS_DISABLE=netease,qq · MUSIXMATCH_API_KEY=… · GENIUS_ACCESS_TOKEN=…
 */

export { normalizeText, titleSimilarity, artistSimilarity, stripDecorations } from './lyrics/normalize.ts'
export { parseLrc, parsePlainLyrics, parseYrc, decodeHtmlEntities } from './lyrics/lrcParser.ts'
export { LyricsService } from './lyrics/orchestrator.ts'
export { LyricsStore } from './lyrics/cache.ts'
export type { LyricsProvider, RawLyricsCandidate, NormalizedQuery } from './lyrics/types.ts'

function buildProviders(config: LyricsConfig): LyricsProvider[] {
  const t = config.defaultTimeoutMs
  const providers: LyricsProvider[] = [
    createLrclibProvider(Math.max(t, 6000)),
    createAmllProvider(5000)
  ]
  if (providerEnabled(config, 'netease')) providers.push(createNeteaseProvider(Math.max(t, 6000)))
  if (providerEnabled(config, 'kugou')) providers.push(createKugouProvider(Math.max(t, 6000)))
  if (providerEnabled(config, 'qq')) providers.push(createQqProvider(Math.max(t, 7000)))
  if (config.musixmatchApiKey && providerEnabled(config, 'musixmatch')) {
    providers.push(createMusixmatchProvider(config.musixmatchApiKey, 5000))
  }
  if (providerEnabled(config, 'lyrics.ovh')) providers.push(createLyricsOvhProvider(5000))
  if (config.geniusAccessToken && providerEnabled(config, 'genius')) {
    providers.push(createGeniusProvider(config.geniusAccessToken, 6000))
  }
  return providers.filter((p) => providerEnabled(config, p.id))
}

const defaultStore = new LyricsStore()
let defaultService: LyricsService | null = null

export function getLyricsService(): LyricsService {
  if (!defaultService) {
    defaultService = new LyricsService({
      providers: buildProviders(loadLyricsConfig()),
      store: defaultStore,
      tierTimeoutMs: 9000
    })
  }
  return defaultService
}

/** Persistenz aktivieren (vom Main-Prozess mit userData-Pfad aufgerufen). */
export function configureLyricsPersistence(filePath: string): void {
  defaultStore.configurePath(filePath)
}

export function getBestLyrics(
  query: LyricsQuery,
  options?: { forceRefresh?: boolean; signal?: AbortSignal }
): Promise<LyricsResult> {
  return getLyricsService().getBestLyrics(query, options)
}

/** Abwärtskompatibel: bisherige öffentliche API (`lyrics:get`-IPC, Renderer-Hook). */
export function getLyrics(
  query: LyricsQuery,
  options?: { forceRefresh?: boolean }
): Promise<LyricsResult> {
  return getLyricsService().getBestLyrics(query, options)
}

export function getLyricsCandidates(query: LyricsQuery, options?: { forceRefresh?: boolean }) {
  return getLyricsService().getLyricsCandidates(query, options)
}

export function pinLyricsCandidate(
  trackId: string,
  candidate: Parameters<LyricsService['pinLyricsCandidate']>[1],
  queryHint?: LyricsQuery
): Promise<LyricsResult> {
  return getLyricsService().pinLyricsCandidate(trackId, candidate, queryHint)
}

export function clearPinnedLyrics(trackId: string): Promise<boolean> {
  return getLyricsService().clearPinnedLyrics(trackId)
}

export function getLyricsOffsetMs(trackId: string): number {
  return getLyricsService().getLyricsOffsetMs(trackId)
}

export function setLyricsOffsetMs(trackId: string, offsetMs: number): number {
  return getLyricsService().setLyricsOffsetMs(trackId, offsetMs)
}

export function clearLyricsCache(): void {
  getLyricsService().clearCache()
}
