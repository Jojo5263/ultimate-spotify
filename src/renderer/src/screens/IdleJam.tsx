import type { QueueEntry, Settings, TrackInfo } from '@shared/types'
import { MainTopbar, TrackArt } from '../components/SpotifyShell'
import { QrPanel } from '../components/QrPanel'
import { IconDevices, IconMusic } from '../components/Icons'
import { fmtTime } from '../hooks/usePosition'
import { sourceIsJam } from '../components/SpotifyShell'
import { VisualizerBackground } from '../components/Visualizer'

type Props = {
  queue: { previous: QueueEntry[]; upcoming: QueueEntry[] }
  settings: Settings
  deviceName: string
  voteUrl?: string | null
  pausedTrack?: TrackInfo | null
  pausedArtist?: string
}

export function IdleJam({ queue, settings, deviceName, voteUrl, pausedTrack, pausedArtist }: Props): React.JSX.Element {
  const jamUrl = settings.jamUrl.trim()
  const qrUrl = voteUrl ?? jamUrl
  const upcomingMode = queue.upcoming.length > 0
  const entries = (upcomingMode ? queue.upcoming : queue.previous).slice(0, 5)

  return (
    <div className="sp-idle">
      <div className="sp-idle-bg" aria-hidden>
        <VisualizerBackground />
      </div>
      <MainTopbar deviceName={deviceName} />

      <div className="sp-idle-scroll">
        <section className="sp-idle-hero">
          <div className="sp-idle-copy">
            <div className="sp-idle-kicker">
              <span className="sp-chip-dot" />
              Spotify Jam
            </div>
            <h1 className="sp-idle-title">Mach mit beim Jam.</h1>
            <p className="sp-idle-text">
              Scanne den QR-Code mit deinem Handy und füge deine Lieblingssongs zur Warteschlange hinzu.
            </p>
            {pausedTrack ? (
              <div className="sp-paused-note">
                <span className="sp-pause-badge">Pausiert</span>
                <span className="sp-paused-title">{pausedTrack.name}</span>
                <span className="sp-paused-artist">{pausedArtist}</span>
              </div>
            ) : null}
            <div className="sp-idle-meta">
              <span className="sp-chip">
                <IconDevices className="sp-ico" />
                {deviceName || 'Party Screen'}
              </span>
              <span className="sp-idle-keyhint">
                <kbd>F1</kbd> Einstellungen
              </span>
            </div>
          </div>

          <div className="sp-idle-qr-wrap">
            {qrUrl ? (
              <div className="sp-idle-qr-card">
                <QrPanel url={qrUrl} size={640} className="sp-qr-img sp-qr-img--big" />
                <div className="sp-idle-qr-caption">
                  {voteUrl ? 'Scannen & mitspielen + Song voten' : 'Scannen & mitspielen'}
                </div>
              </div>
            ) : (
              <div className="sp-idle-qr-card sp-idle-qr-card--empty">
                <div className="sp-empty-circle sp-empty-circle--big">
                  <IconMusic className="sp-ico" />
                </div>
                <div className="sp-empty-title">Jam-Link fehlt</div>
                <div className="sp-empty-text">
                  Drücke <b>F1</b> und füge deinen Spotify-Jam-Link ein. Daraus wird hier automatisch ein QR-Code.
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="sp-section">
          <div className="sp-section-head">
            <h2>{upcomingMode ? 'Als Nächstes' : 'Zuletzt gespielt'}</h2>
            <span className="sp-section-sub">{upcomingMode ? 'Warteschlange' : 'Verlauf'}</span>
          </div>

          {entries.length === 0 ? (
            <div className="sp-list-empty">
              Noch keine Songs – starte einen Jam auf <b>{deviceName || 'Party Screen'}</b>.
            </div>
          ) : (
            <ul className="sp-tracklist">
              {entries.map((entry, index) => (
                <li className="sp-track-row" key={entry.uid}>
                  <span className="sp-track-idx">{index + 1}</span>
                  <TrackArt track={entry.track} className="sp-track-art" />
                  <div className="sp-track-main">
                    <div className="sp-track-title">
                      <span className="sp-track-title-text">{entry.track.name}</span>
                      {sourceIsJam(entry.source) ? <span className="sp-src-jam">JAM</span> : null}
                    </div>
                    <div className="sp-track-artist">{entry.track.artists.join(', ') || 'Unbekannter Artist'}</div>
                  </div>
                  <span className="sp-track-album">{entry.track.album || ''}</span>
                  <span className="sp-track-dur">{entry.track.durationMs ? fmtTime(entry.track.durationMs) : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
