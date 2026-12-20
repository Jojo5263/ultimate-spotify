import { MainTopbar } from '../components/SpotifyShell'
import { IconWarning, SpotifyMark } from '../components/Icons'

type Props = {
  soloistUrl: string
  error?: string
  onOpenHowTo: () => void
}

export function SoloistOffline({ soloistUrl, error, onOpenHowTo }: Props): React.JSX.Element {
  return (
    <div className="sp-center">
      <div className="sp-center-bg sp-center-bg--error" aria-hidden />
      <MainTopbar deviceName="Party Screen" onOpenHowTo={onOpenHowTo} />

      <div className="sp-center-inner">
        <div className="sp-logo-mark">
          <SpotifyMark size={72} />
        </div>
        <div className="sp-center-kicker sp-center-kicker--error">
          <IconWarning className="sp-ico" />
          Soloist offline
        </div>
        <h1 className="sp-center-title">Kein Player gefunden</h1>
        <p className="sp-center-lead">
          Der lokale Spotify-Soloist-Dienst unter <b>{soloistUrl}</b> ist nicht erreichbar. Der Schirm versucht es
          automatisch weiter, sobald der Dienst läuft.
        </p>
        <div className="sp-code-block">systemctl --user start soloist.service</div>
        {error ? <div className="sp-offline-error">{error}</div> : null}
      </div>

      <div className="sp-center-foot">F1 · Einstellungen</div>
    </div>
  )
}
