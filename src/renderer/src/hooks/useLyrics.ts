import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LyricsQuery, LyricsResult, TrackInfo } from '@shared/types'
import { getDemoLyrics } from '../demoLyrics'

type LyricsState = {
  lyrics: LyricsResult | null
  loading: boolean
  retry: () => void
}

/**
 * Lädt Songtext + Zeitmarker für den aktuellen Track, sobald `enabled` true ist
 * (also wenn das Karaoke-Overlay offen ist). Im Demo-Modus kommen lokale Fixtures.
 */
export function useLyrics(track: TrackInfo | null, enabled: boolean, demo: boolean): LyricsState {
  const [lyrics, setLyrics] = useState<LyricsResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [nonce, setNonce] = useState(0)
  const forceNextRef = useRef(false)

  const uri = track?.uri ?? ''
  const name = track?.name ?? ''
  const artistsKey = track?.artists.join('\u0001') ?? ''
  const album = track?.album ?? ''
  const durationMs = track?.durationMs ?? 0

  const query = useMemo<LyricsQuery | null>(() => {
    if (!name) return null
    return {
      uri: uri || undefined,
      trackName: name,
      artists: artistsKey ? artistsKey.split('\u0001') : [],
      albumName: album || undefined,
      durationMs: durationMs || undefined
    }
  }, [uri, name, artistsKey, album, durationMs])

  useEffect(() => {
    if (!enabled || !query) return

    const demoResult = demo ? getDemoLyrics(query.uri) : null
    if (demoResult) {
      setLoading(false)
      setLyrics(demoResult)
      return
    }

    let alive = true
    setLoading(true)
    setLyrics(null)

    const forceRefresh = forceNextRef.current
    forceNextRef.current = false

    if (!window.partyfy) {
      setLyrics({
        status: 'error',
        synced: false,
        source: null,
        lines: [],
        error: 'Electron-Bridge (Preload) nicht verfügbar'
      })
      setLoading(false)
      return
    }

    window.partyfy
      .getLyrics(query, { forceRefresh })
      .then((result) => {
        if (!alive) return
        setLyrics(result)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!alive) return
        setLyrics({
          status: 'error',
          synced: false,
          source: null,
          lines: [],
          error: err instanceof Error ? err.message : 'Unbekannter Fehler'
        })
        setLoading(false)
      })

    return () => {
      alive = false
    }
  }, [enabled, query, demo, nonce])

  /** Erneut suchen – umgeht den Cache (frische Suche über alle Quellen). */
  const retry = useCallback(() => {
    forceNextRef.current = true
    setNonce((value) => value + 1)
  }, [])

  return { lyrics, loading, retry }
}
