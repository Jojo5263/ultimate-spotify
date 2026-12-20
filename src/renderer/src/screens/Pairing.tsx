import { MainTopbar } from '../components/SpotifyShell'
import { SpotifyMark } from '../components/Icons'

type Props = {
  deviceName: string
  soloistUrl: string
  onOpenHowTo: () => void
}

export function Pairing({ deviceName, soloistUrl, onOpenHowTo }: Props): React.JSX.Element {
  const device = deviceName || 'Party Screen'
  return (
    <div className="sp-center">
      <div className="sp-center-bg" aria-hidden />
      <MainTopbar deviceName={device} onOpenHowTo={onOpenHowTo} />

      <div className="sp-center-inner">
        <SpotifyMark size={72} />
        <div className="sp-center-kicker">Spotify Connect</div>
        <h1 className="sp-center-title">Mit Spotify verbinden</h1>
        <p className="sp-center-lead">
          Öffne die Spotify-App, tippe auf das Geräte-Symbol und wähle <b>{device}</b> aus. Danach startet die
          Wiedergabe hier automatisch.
        </p>

        <div className="sp-steps">
          <div className="sp-step">
            <span className="sp-step-num">1</span>
            <span>Spotify-App öffnen</span>
          </div>
          <div className="sp-step">
            <span className="sp-step-num">2</span>
            <span>Geräte-Symbol antippen</span>
          </div>
          <div className="sp-step">
            <span className="sp-step-num">3</span>
            <span>
              <b>{device}</b> wählen
            </span>
          </div>
        </div>

        <div className="sp-connect-pill">
          <span className="sp-connecting-dot" />
          Warte auf Wiedergabe …
        </div>
      </div>

      <div className="sp-center-foot">Soloist · {soloistUrl.replace(/^wss?:\/\//, '')}</div>
    </div>
  )
}
