import { useEffect, useRef, useState } from 'react'
import type { AiLyricsResult, LyricsQuery, LyricsResult, TrackInfo } from '@shared/types'

type AiState =
  | { phase: 'idle' }
  | { phase: 'generating' }
  | { phase: 'transcribing'; result: AiLyricsResult | null }
  | { phase: 'done'; result: AiLyricsResult }

function toQuery(track: TrackInfo): LyricsQuery {
  return {
    uri: track.uri || undefined,
    trackName: track.name,
    artists: track.artists,
    albumName: track.album || undefined,
    durationMs: track.durationMs || undefined
  }
}

/**
 * KI-Songtext-Automatik fürs Karaoke-Overlay:
 * - Plain-Text vorhanden → Audio-Taktung starten (align)
 * - Kein Text → zuerst generieren lassen, bei not-found/error Live-Transkription
 * - Bereits synchronisiert → nichts tun
 * Läuft nur bei geöffnetem Karaoke, mit hinterlegtem Gemini-Key, ohne Demo.
 * Ergebnis wird als LyricsResult-artiges Objekt (synced) zurückgegeben.
 */
export function useAiLyrics({
  track,
  karaokeOpen,
  lyrics,
  lyricsLoading,
  enabled,
  demo
}: {
  track: TrackInfo | null
  karaokeOpen: boolean
  lyrics: LyricsResult | null
  lyricsLoading: boolean
  enabled: boolean
  demo: boolean
}): {
  aiLyrics: LyricsResult | null
  busy: boolean
  transcribing: boolean
  generating: boolean
} {
  const [state, setState] = useState<AiState>({ phase: 'idle' })
  const [keyOk, setKeyOk] = useState(false)
  const startedForRef = useRef('')
  const hasResultRef = useRef(false)

  const trackKey = track ? track.uri || `${track.name}|${track.artists.join(',')}` : ''

  useEffect(() => {
    if (!karaokeOpen) return
    let alive = true
    void window.partyfy
      .getGeminiKeyStatus()
      .then((status) => {
        if (alive) setKeyOk(status.configured)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [karaokeOpen])

  // Live-Zeilen aus der Transkription entgegennehmen.
  useEffect(() => {
    const off = window.partyfy.onAiLines((event) => {
      if (track && event.uri && track.uri && event.uri !== track.uri) return
      if (event.complete && event.lines.length === 0) {
        // Session ohne Ergebnis beendet (z. B. Aufnahme fehlgeschlagen)
        setState({ phase: 'idle' })
        return
      }
      setState({
        phase: 'transcribing',
        result: { source: event.source, lines: event.lines }
      })
      if (event.lines.length > 0) hasResultRef.current = true
    })
    return off
  }, [track])

  // Trackwechsel: Ergebnis/Busy des vorherigen Songs verwerfen.
  const prevTrackKeyRef = useRef(trackKey)
  useEffect(() => {
    if (prevTrackKeyRef.current !== trackKey) {
      prevTrackKeyRef.current = trackKey
      hasResultRef.current = false
      setState({ phase: 'idle' })
    }
  }, [trackKey])

  // Watchdog: Kommt trotz laufender Session kein einziges Ergebnis,
  // nicht ewig im Ladezustand hängen bleiben.
  const transcribingResult = state.phase === 'transcribing' ? state.result : null
  useEffect(() => {
    if (state.phase !== 'transcribing' || transcribingResult) return
    const id = window.setTimeout(() => {
      void window.partyfy.stopAiTranscription()
      setState({ phase: 'idle' })
    }, 90000)
    return () => window.clearTimeout(id)
  }, [state.phase, transcribingResult])

  useEffect(() => {
    if (!karaokeOpen || !track || demo || !enabled || !keyOk) {
      setState({ phase: 'idle' })
      return
    }
    if (lyricsLoading || !lyrics) return
    if (lyrics.status === 'found' && lyrics.synced) {
      // Vorhandener synchronisierter Text hat immer Vorrang – Session stoppen
      // und Busy-Zustand eines vorherigen Songs zurücksetzen.
      startedForRef.current = trackKey
      setState({ phase: 'idle' })
      void window.partyfy.stopAiTranscription()
      return
    }
    if (startedForRef.current === trackKey) return
    startedForRef.current = trackKey

    let cancelled = false
    const query = toQuery(track)

    // Harte Deadline: Nach 60 s ohne jegliches Ergebnis aufgeben und den
    // normalen (Nicht-Gefunden-)Zustand zeigen statt ewig zu laden.
    const deadline = window.setTimeout(() => {
      if (!cancelled && !hasResultRef.current) {
        void window.partyfy.stopAiTranscription()
        setState({ phase: 'idle' })
      }
    }, 60000)

    const run = async (): Promise<void> => {
      if (lyrics.status === 'found' && !lyrics.synced) {
        // Plain-Text: echte Zeilen auf dem Audio timen.
        setState({ phase: 'transcribing', result: null })
        const plainLines = lyrics.lines.filter((line) => line.text).map((line) => line.text)
        await window.partyfy.startAiTranscription({ query, mode: 'align', plainLines })
        return
      }
      // Kein Text: erst generieren, dann ggf. transkribieren.
      setState({ phase: 'generating' })
      const generated = await window.partyfy.generateAiLyrics(query)
      if (cancelled) return
      if (generated.state === 'found' && generated.lyrics) {
        setState({ phase: 'done', result: generated.lyrics })
        return
      }
      if (generated.state === 'not-found') {
        setState({ phase: 'transcribing', result: null })
        await window.partyfy.startAiTranscription({ query, mode: 'transcribe' })
      } else {
        setState({ phase: 'idle' })
      }
    }

    void run()
    return () => {
      cancelled = true
      window.clearTimeout(deadline)
      void window.partyfy.stopAiTranscription()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [karaokeOpen, trackKey, enabled, demo, keyOk, lyricsLoading, lyrics?.status, lyrics?.synced])

  // Session beenden, wenn das Overlay zugeht.
  useEffect(() => {
    if (!karaokeOpen) {
      void window.partyfy.stopAiTranscription()
      startedForRef.current = ''
      hasResultRef.current = false
      setState({ phase: 'idle' })
    }
  }, [karaokeOpen])

  const result = state.phase === 'done' || state.phase === 'transcribing' ? state.result : null
  const aiLyrics: LyricsResult | null = result
    ? { status: 'found', synced: true, source: result.source, lines: result.lines }
    : null

  return {
    aiLyrics,
    busy: state.phase === 'generating' || (state.phase === 'transcribing' && !result),
    transcribing: state.phase === 'transcribing',
    generating: state.phase === 'generating'
  }
}
