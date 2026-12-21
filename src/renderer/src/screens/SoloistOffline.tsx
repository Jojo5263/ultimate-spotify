import { MainTopbar } from '../components/SpotifyShell'
import { IconWarning, SpotifyMark } from '../components/Icons'

type Props = {
  soloistUrl: string
  error?: string
  onOpenHowTo: () => void
}

export function SoloistOffline({ soloistUrl, error, onOpenHowTo }: Props): React.JSX.Element {
  const platform = window.partyfy?.platform
  const systemName = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : null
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
        {platform === 'win32' ? (
          <p className="sp-center-lead">
            Unter Windows richtet die App Soloist selbst ein: In den Einstellungen (F1) den API-Key
            hinterlegen – dann wird der offizielle Windows-Build nach <b>%LOCALAPPDATA%\soloist</b> geladen
            und über <b>„Soloist neu starten“</b> gestartet. Alternativ eine Soloist-Instanz in WSL2 oder auf
            einem anderen Rechner per <b>ws://&lt;host&gt;:9090</b> in F1 eintragen – oder zum Ausprobieren den{' '}
            <b>Demo-Modus</b> aktivieren.
          </p>
        ) : systemName ? (
          <p className="sp-center-lead">
            Unter {systemName} startet Soloist nicht per systemd: Bitte den Soloist-Build für {systemName} so
            starten, dass die WebSocket-API unter der oben genannten Adresse lauscht – oder zum Ausprobieren den{' '}
            <b>Demo-Modus</b> in den Einstellungen (F1) aktivieren.
          </p>
        ) : (
          <div className="sp-code-block">systemctl --user start soloist.service</div>
        )}
        {error ? <div className="sp-offline-error">{error}</div> : null}
      </div>

      <div className="sp-center-foot">F1 · Einstellungen</div>
    </div>
  )
}
