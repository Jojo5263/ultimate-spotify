import { AnimatePresence, motion } from 'framer-motion'
import type { QueueEntry, TrackInfo } from '@shared/types'
import { MainTopbar, initials } from '../components/SpotifyShell'
import { IconMic } from '../components/Icons'
import { useVideo } from '../hooks/useVideo'

type Props = {
  track: TrackInfo
  contextName?: string
  queue: { previous: QueueEntry[]; upcoming: QueueEntry[] }
  deviceName: string
  videoEnabled: boolean
  onKaraoke: () => void
}

export function NowPlaying({ track, contextName, deviceName, videoEnabled, onKaraoke }: Props): React.JSX.Element {
  const { video, failed, markFailed } = useVideo(track, videoEnabled)
  const showVideo = video !== null && !failed

  return (
    <div className="sp-now">
      {showVideo && video ? (
        <div className="sp-now-bg sp-now-bg--video" aria-hidden>
          <iframe
            key={video.videoId}
            className="sp-now-video"
            src={`https://www.youtube-nocookie.com/embed/${video.videoId}?autoplay=1&mute=1&controls=0&loop=1&playlist=${video.videoId}&rel=0&playsinline=1`}
            title={video.title}
            allow="autoplay; encrypted-media; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            onError={markFailed}
          />
        </div>
      ) : (
        <div className="sp-now-bg" aria-hidden />
      )}
      <MainTopbar deviceName={deviceName} />

      <section className="sp-hero">
        <AnimatePresence mode="wait">
          <motion.div
            key={track.uri || track.name}
            className="sp-hero-inner"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="sp-cover-wrap">
              {track.cover ? (
                <img className="sp-cover" src={track.cover} alt="" draggable={false} />
              ) : (
                <div className="sp-cover sp-cover-fallback">{initials(track.name) || '♪'}</div>
              )}
            </div>

            <div className="sp-hero-info">
              <div className="sp-hero-label">
                <span className="sp-eq" aria-hidden>
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
                <span>Jetzt läuft</span>
                {contextName ? (
                  <>
                    <span className="sp-dot">·</span>
                    <span className="sp-hero-context">{contextName}</span>
                  </>
                ) : null}
              </div>

              <h1 className="sp-hero-title">{track.name}</h1>
              <div className="sp-hero-artist">{track.artists.join(', ') || 'Unbekannter Artist'}</div>
              <div className="sp-hero-subline">
                {track.album ? <span className="sp-hero-album">{track.album}</span> : null}
                {track.album ? <span className="sp-dot">·</span> : null}
                <span className="sp-hero-year">{new Date().getFullYear()}</span>
                {track.explicit ? <span className="sp-explicit">E</span> : null}
              </div>

              <div className="sp-hero-actions">
                <button type="button" className="sp-karaoke-btn" onClick={onKaraoke}>
                  <IconMic className="sp-ico" />
                  <span>Karaoke</span>
                  <kbd>K</kbd>
                </button>
                {showVideo && video ? (
                  <span className="sp-chip sp-chip--green">
                    <span className="sp-chip-dot" />
                    {video.kind === 'official'
                      ? 'Musikvideo'
                      : video.kind === 'topic'
                        ? 'Topic-Video'
                        : video.kind === 'lyric'
                          ? 'Lyric Video'
                          : 'Video'}
                  </span>
                ) : null}
                <span className="sp-chip sp-chip--green">
                  <span className="sp-chip-dot" />
                  Spotify Jam
                </span>
                <span className="sp-chip">
                  {track.explicit ? 'Explicit' : 'Musik'}
                </span>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </section>
    </div>
  )
}
