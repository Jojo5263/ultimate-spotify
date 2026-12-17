import { AnimatePresence, motion } from 'framer-motion'
import type { QueueEntry, TrackInfo } from '@shared/types'
import { MainTopbar, initials } from '../components/SpotifyShell'
import { IconMic } from '../components/Icons'
import { VisualizerBackground } from '../components/Visualizer'

type Props = {
  track: TrackInfo
  contextName?: string
  queue: { previous: QueueEntry[]; upcoming: QueueEntry[] }
  deviceName: string
  onKaraoke: () => void
}

export function NowPlaying({ track, contextName, deviceName, onKaraoke }: Props): React.JSX.Element {
  return (
    <div className="sp-now">
      <div className="sp-now-bg" aria-hidden>
        <VisualizerBackground />
      </div>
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
