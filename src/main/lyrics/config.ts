/**
 * Zentrale Lyrics-Konfiguration über Environment-Variablen (keine Secrets im Code).
 * Gelesen im Main-Prozess – alle Provider laufen dort (kein CORS-Problem im Renderer).
 *
 * Variablen:
 * - PARTYFY_LYRICS_DISABLE=netease,qq,...        Provider deaktivieren (kommagetrennt)
 * - PARTYFY_LYRICS_ENABLE_ONLY=lrclib,amll,...   nur diese Provider aktivieren
 * - PARTYFY_LYRICS_TIMEOUT_MS=4500               Default-Timeout pro Provider
 * - MUSIXMATCH_API_KEY=...                        aktiviert den Musixmatch-Adapter
 * - GENIUS_ACCESS_TOKEN=...                       aktiviert den Genius-Plain-Fallback
 */

export type LyricsConfig = {
  disabled: Set<string>
  only: Set<string> | null
  defaultTimeoutMs: number
  musixmatchApiKey?: string
  geniusAccessToken?: string
}

function parseList(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
  )
}

export function loadLyricsConfig(env: Record<string, string | undefined> = process.env): LyricsConfig {
  const onlyRaw = parseList(env.PARTYFY_LYRICS_ENABLE_ONLY)
  const timeout = Number(env.PARTYFY_LYRICS_TIMEOUT_MS)
  return {
    disabled: parseList(env.PARTYFY_LYRICS_DISABLE),
    only: onlyRaw.size > 0 ? onlyRaw : null,
    defaultTimeoutMs: Number.isFinite(timeout) && timeout >= 500 && timeout <= 30000 ? timeout : 4500,
    musixmatchApiKey: env.MUSIXMATCH_API_KEY?.trim() || env.MUSIXMATCH_TOKEN?.trim() || undefined,
    geniusAccessToken: env.GENIUS_ACCESS_TOKEN?.trim() || env.GENIUS_API_TOKEN?.trim() || undefined
  }
}

export function providerEnabled(config: LyricsConfig, providerId: string): boolean {
  const id = providerId.toLowerCase()
  if (config.only) return config.only.has(id)
  return !config.disabled.has(id)
}
