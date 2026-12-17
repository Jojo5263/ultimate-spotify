import { useEffect, useMemo, useState } from 'react'
import type { BridgeState, PlaybackSnapshot } from '@shared/types'
import { buildDemoQueue, DEMO_CONTEXT, DEMO_TRACKS } from '../mock'

type DemoClock = {
  index: number
  /** Position am Ankerpunkt in ms. */
  baseMs: number
  /** Wanduhr-Zeitstempel des Ankers. */
  anchorMs: number
}

const DEMO_START_MS = 42000

function buildDemoState({ index, baseMs, anchorMs }: DemoClock): BridgeState {
  const track = DEMO_TRACKS[index]
  const playback: PlaybackSnapshot = {
    status: 'playing',
    track,
    contextName: DEMO_CONTEXT,
    contextUri: 'demo:context',
    positionMs: baseMs,
    timestampMs: anchorMs,
    speed: 1,
    volume: 72,
    isActive: true,
    shuffle: false,
    repeat: 'off'
  }
  return {
    connected: true,
    soloistUrl: 'demo://partyfy',
    auth: { loggedIn: true, isActive: true, deviceName: 'Demo Party Screen' },
    playback,
    queue: buildDemoQueue(index),
    history: []
  }
}

/**
 * Local simulation of a playing Soloist device. Only active when demo mode is on.
 * Der Zustand enthält nur einen Anker; die Anzeige interpoliert selbst mit
 * `timestampMs`/`usePosition`, damit Demo-Tempo und Anzeige exakt synchron sind.
 */
export function useDemoState(enabled: boolean): BridgeState {
  const [clock, setClock] = useState<DemoClock>(() => ({
    index: 0,
    baseMs: DEMO_START_MS,
    anchorMs: Date.now()
  }))

  useEffect(() => {
    if (!enabled) return
    setClock({ index: 0, baseMs: DEMO_START_MS, anchorMs: Date.now() })
    const id = window.setInterval(() => {
      setClock((current) => {
        const now = Date.now()
        const duration = DEMO_TRACKS[current.index].durationMs ?? 200000
        if (current.baseMs + (now - current.anchorMs) >= duration) {
          return {
            index: (current.index + 1) % DEMO_TRACKS.length,
            baseMs: 0,
            anchorMs: now
          }
        }
        return current
      })
    }, 100)
    return () => window.clearInterval(id)
  }, [enabled])

  return useMemo(() => buildDemoState(clock), [clock])
}
