import { useCallback, useEffect, useState } from 'react'
import type { TrackInfo, VideoInfo } from '@shared/types'

const DEMO_VIDEO: VideoInfo = {
  videoId: 'dQw4w9WgXcQ',
  title: 'Demo Music Video',
  channel: 'Demo',
  kind: 'official',
  durationMs: 213000
}

/**
 * Sucht zum aktuellen Track ein Musikvideo (Main-Prozess, gecacht).
 * Im Demo-Modus wird eine Fixture verwendet (kein Netzwerk nötig).
 */
export function useVideo(
  track: TrackInfo | null,
  enabled: boolean
): { video: VideoInfo | null; failed: boolean; markFailed: () => void } {
  const [video, setVideo] = useState<VideoInfo | null>(null)
  const [failed, setFailed] = useState(false)

  const uri = track?.uri ?? ''
  const name = track?.name ?? ''
  const artistsKey = track?.artists.join('\u0001') ?? ''
  const durationMs = track?.durationMs ?? 0

  useEffect(() => {
    setFailed(false)
    if (!enabled || !name) {
      setVideo(null)
      return
    }
    if (uri.startsWith('demo:')) {
      setVideo(DEMO_VIDEO)
      return
    }

    let alive = true
    setVideo(null)
    window.partyfy
      .getVideo({
        uri: uri || undefined,
        trackName: name,
        artists: artistsKey ? artistsKey.split('\u0001') : [],
        durationMs: durationMs || undefined
      })
      .then((result) => {
        if (alive) setVideo(result)
      })
      .catch(() => {
        if (alive) setVideo(null)
      })

    return () => {
      alive = false
    }
  }, [enabled, uri, name, artistsKey, durationMs])

  const markFailed = useCallback(() => setFailed(true), [])

  return { video, failed, markFailed }
}
