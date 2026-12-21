import { IconDevices, IconHelp, IconMic, IconMusic, IconQueue, IconSliders } from './Icons'

/**
 * Der eine Anleitungstext der App – in Alltagssprache, ohne
 * IT-Fachbegriffe. Wird identisch im Welcome-Bildschirm (erster
 * Start) und im How-To-Fenster (über den ?-Button) gezeigt.
 */
export function WelcomeContent(): React.JSX.Element {
  return (
    <>
      <p className="sp-welcome-intro">
        Schön, dass du da bist! Diese App macht aus deinem Bildschirm eine Party-Anzeige: Sie zeigt den aktuellen
        Song, den Songtext zum Mitsingen und die Musikwünsche deiner Gäste. Gesteuert wird alles mit der Tastatur –
        hier ist alles Wichtige in wenigen Schritten erklärt:
      </p>
      <div className="sp-howto-grid">
        <div className="sp-howto-card">
          <div className="sp-howto-num">
            <IconMusic width={18} height={18} />
          </div>
          <div className="sp-howto-content">
            <h3>Schritt 1: Musik verbinden</h3>
            <p>
              Die App zeigt zuerst einen Verbindungs-Bildschirm – das ist normal. Öffne jetzt Spotify auf dem Handy
              oder Computer, tippe auf das Geräte-Symbol (kleiner Lautsprecher/Bildschirm) und wähle diesen
              Bildschirm aus. Er heißt <b>„Party Screen“</b>. Die Musik startet dann von allein hier. Zum Abspielen
              brauchst du ein Spotify-Konto auf dem Gerät, von dem du abspielst.
            </p>
          </div>
        </div>

        <div className="sp-howto-card">
          <div className="sp-howto-num">
            <IconQueue width={18} height={18} />
          </div>
          <div className="sp-howto-content">
            <h3>Schritt 2: Gäste einladen</h3>
            <p>
              Auf dem Hauptbildschirm siehst du einen großen QR-Code. Deine Gäste scannen ihn einfach mit der
              Handy-Kamera – sie kommen dann in eure gemeinsame Musik-Runde (Jam) und können Songs zur Warteschlange
              hinzufügen. Deine Gäste müssen dafür nichts installieren. Tipp: Den Einladungs-Link zu eurer Runde
              kannst du in den Einstellungen (<kbd>F1</kbd>) hinterlegen, falls der Code einmal nicht klappt.
            </p>
          </div>
        </div>

        <div className="sp-howto-card">
          <div className="sp-howto-num">
            <IconMic width={18} height={18} />
          </div>
          <div className="sp-howto-content">
            <h3>Schritt 3: Karaoke – mitsingen</h3>
            <p>
              Drücke <kbd>K</kbd> oder tippe auf das Cover: Der Songtext erscheint groß auf dem ganzen Bildschirm und
              läuft im Takt mit. Kommt der Text zu früh oder zu spät, verschiebst du ihn mit den Tasten{' '}
              <code>,</code> und <code>.</code> fein nach – mit <code>0</code> stellst du ihn wieder zurück.
            </p>
          </div>
        </div>

        <div className="sp-howto-card">
          <div className="sp-howto-num">
            <IconDevices width={18} height={18} />
          </div>
          <div className="sp-howto-content">
            <h3>Schritt 4: Musik überall hören</h3>
            <p>
              Mit der Taste <kbd>H</kbd> öffnet sich die Lautsprecher-Auswahl. Dort schaltest du ein, auf welchen
              Lautsprechern die Musik gleichzeitig spielen soll – zum Beispiel auf deinem Bluetooth-Lautsprecher.
              Auch Sonos-Lautsprecher kannst du dort suchen und zu einer Gruppe verbinden, damit die Musik auf
              mehreren Geräten gleichzeitig läuft. Handy, Computer und Lautsprecher müssen dafür im selben WLAN
              sein.
            </p>
          </div>
        </div>

        <div className="sp-howto-card">
          <div className="sp-howto-num">
            <IconSliders width={18} height={18} />
          </div>
          <div className="sp-howto-content">
            <h3>Deine Fernbedienung: die Tastatur</h3>
            <div className="sp-howto-shortcuts">
              <div className="sp-shortcut-row"><kbd>F1</kbd><span>Einstellungen öffnen und schließen</span></div>
              <div className="sp-shortcut-row"><kbd>K</kbd><span>Karaoke ein- und ausschalten</span></div>
              <div className="sp-shortcut-row"><kbd>H</kbd><span>Lautsprecher-Auswahl öffnen</span></div>
              <div className="sp-shortcut-row"><kbd>F11</kbd><span>Vollbild ein- und ausschalten</span></div>
              <div className="sp-shortcut-row"><kbd>Esc</kbd><span>Fenster schließen</span></div>
              <div className="sp-shortcut-row"><kbd>Strg</kbd>+<kbd>Umschalt</kbd>+<kbd>N</kbd><span>Aktuellen Song sofort überspringen (wenn aktiviert)</span></div>
              <div className="sp-shortcut-row"><kbd>Strg</kbd>+<kbd>Umschalt</kbd>+<kbd>Q</kbd><span>App beenden</span></div>
            </div>
          </div>
        </div>

        <div className="sp-howto-card">
          <div className="sp-howto-num">
            <IconHelp width={18} height={18} />
          </div>
          <div className="sp-howto-content">
            <h3>Wenn etwas nicht geht</h3>
            <ul className="sp-welcome-help">
              <li>
                <b>Kein Ton?</b> Öffne die Lautsprecher-Auswahl mit <kbd>H</kbd> und prüfe, welcher Lautsprecher
                eingeschaltet ist. Stelle außerdem sicher, dass am Computer der richtige Lautsprecher eingestellt
                ist.
              </li>
              <li>
                <b>Musik startet nicht?</b> Wiederhole Schritt 1. Lies dir die Hinweise auf dem
                Verbindungs-Bildschirm durch – dort steht auch der Name, den du in Spotify auswählen musst.
              </li>
              <li>
                <b>QR-Code funktioniert nicht?</b> Hinterlege den Einladungs-Link in den Einstellungen (<kbd>F1</kbd>).
                Deine Gäste brauchen ihre Handy-Kamera oder die Spotify-App.
              </li>
              <li>
                <b>Songtext läuft falsch?</b> Mit <code>,</code> und <code>.</code> verschiebst du den Text, mit{' '}
                <code>0</code> setzt du alles zurück.
              </li>
              <li>
                <b>Sonos-Lautsprecher werden nicht gefunden?</b> Alle Geräte müssen im selben WLAN sein. In der
                Sonos-App muss außerdem die lokale Steuerung eingeschaltet sein (Einstellungen → Datenschutz &amp;
                Sicherheit → UPnP). Danach in der Lautsprecher-Auswahl (<kbd>H</kbd>) auf „Geräte suchen“ tippen.
              </li>
              <li>
                <b>Bildschirm nicht im Vollbild?</b> Drücke <kbd>F11</kbd>.
              </li>
            </ul>
            <p className="sp-welcome-note">
              Diese Anleitung findest du jederzeit wieder über das <b>?</b> oben rechts auf dem Bildschirm.
            </p>
          </div>
        </div>
      </div>
    </>
  )
}
