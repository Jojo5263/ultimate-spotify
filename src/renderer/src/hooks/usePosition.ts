import { useEffect, useMemo, useState } from 'react'
import type { PlaybackSnapshot } from '@shared/types'

/**
 * Positions-Anker für die Interpolation zwischen zwei Bridge-Updates.
 *
 * Die Bridge liefert einen Referenzpunkt (Position + Wanduhr-Zeitstempel).
 * Daraus erzeugen wir einmalig einen Anker auf der `performance.now()`-Skala
 * des Renderers; zwischen den Updates läuft die Anzeige damit im
 * requestAnimationFrame-Loop flüssig weiter, ohne von Wanduhr-Sprüngen
 * (NTP-Korrekturen etc.) beeinflusst zu werden.
 */
export type PlaybackAnchor = {
  positionMs: number
  /** performance.now()-Zeitpunkt, zu dem `positionMs` galt */
  perfMs: number
  speed: number
  durationMs: number
  playing: boolean
}

function anchorFromSnapshot(playback: PlaybackSnapshot | null): PlaybackAnchor {
  if (!playback) {
    return { positionMs: 0, perfMs: performance.now(), speed: 0, durationMs: 0, playing: false }
  }
  const playing = playback.status === 'playing'
  const speed = playing && playback.speed > 0 ? playback.speed : 0
  // Transit-Alter des Anchors (Snapshot-Erzeugung → Renderer) gegenrechnen.
  const ageMs = Math.max(0, Date.now() - playback.timestampMs)
  return {
    positionMs: playback.positionMs,
    perfMs: performance.now() - ageMs,
    speed,
    durationMs: playback.track?.durationMs ?? 0,
    playing
  }
}

export function positionFromAnchor(anchor: PlaybackAnchor, perfNow = performance.now()): number {
  const elapsed = Math.max(0, perfNow - anchor.perfMs)
  const pos = Math.max(0, anchor.positionMs + elapsed * anchor.speed)
  return anchor.durationMs > 0 ? Math.min(pos, anchor.durationMs) : pos
}

/** Stabiler Anker pro Snapshot (neu nur bei echtem Positions-/Statuswechsel). */
export function usePlaybackAnchor(playback: PlaybackSnapshot | null): PlaybackAnchor {
  const key = playback
    ? `${playback.timestampMs}:${playback.positionMs}:${playback.speed}:${playback.status}:${playback.track?.uri ?? ''}`
    : ''
  // `playback` ändert sich genau dann, wenn sich `key` ändert.
  return useMemo(() => anchorFromSnapshot(playback), [key]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Flüssige Wiedergabeposition in ms: Interpolation per requestAnimationFrame
 * auf Basis von performance.now(). Bei Pause/Standby läuft keine Schleife.
 */
export function usePosition(playback: PlaybackSnapshot | null): number {
  const anchor = usePlaybackAnchor(playback)
  const [perfNow, setPerfNow] = useState(() => performance.now())

  useEffect(() => {
    setPerfNow(performance.now())
    if (!anchor.playing || anchor.speed <= 0) return
    let raf = 0
    const tick = (): void => {
      setPerfNow(performance.now())
      raf = window.requestAnimationFrame(tick)
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [anchor])

  if (!playback) return 0
  return positionFromAnchor(anchor, anchor.playing ? Math.max(perfNow, anchor.perfMs) : performance.now())
}

export function fmtTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}
