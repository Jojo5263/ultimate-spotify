# Sicherheit

## Secrets — was niemals ins Repo gehört

Im Repository befinden sich **keine echten Secrets** (keine API-Keys, Tokens
oder Passwörter im Code). Folgende Werte sind maschinenlokal und dürfen
niemals committed werden:

| Secret / Datei | Ablageort | Wie gesetzt |
| --- | --- | --- |
| Soloist-API-Key | `~/.local/share/soloist/credentials/api_key` (Dateirechte `600`) | `soloist setup-api-key` oder in der App unter `F1` |
| Musixmatch-API-Key | nur Umgebungsvariable `MUSIXMATCH_API_KEY` | Shell-Export / systemd `Environment=` (siehe `.env.example`) |
| Genius-Access-Token | nur Umgebungsvariable `GENIUS_ACCESS_TOKEN` | Shell-Export / systemd `Environment=` |
| Host-PIN (Skip-Schutz) | `host-pin.json` im Electron-`userData` (nur Salt + scrypt-Hash, nie die PIN selbst) | App-Einstellungen (`F1`) |
| Jam-Link | `settings.json` im Electron-`userData` | App-Einstellungen (`F1`) |
| Sink-Geräte-IDs des Audio-Hubs | `hub.config.json` (Electron-`userData` bzw. `~/.config/ultimate-spotify/`) | automatisch beim ersten Start / per `H`-Panel |

Die `.gitignore` deckt diese Dateien ab (`.env*`, `hub.config.json`,
`settings.json`, `host-pin.json`, `credentials/` u. a.). Prüfe vor jedem
Commit mit `git status`, dass keine Laufzeitdatei auftaucht.

**Falls ein Key jemals geteilt oder committed wurde:** sofort im jeweiligen
Anbieter-Dashboard widerrufen/neu erzeugen (Soloist-Key: Spotify for
Developers). Ein entfernter Wert bleibt in der Git-Historie sichtbar, bis
die Historie bereinigt wird — Rotation ist zwingend, Löschen allein reicht
nicht.

GitHub bietet zusätzlich Secret Scanning inklusive Push Protection —
diese Einstellung für das Repository aktiviert lassen.

## Schwachstellen melden

Bitte keine Sicherheitslücken öffentlich im Issue-Tracker melden. Öffne
stattdessen ein privates Security Advisory im GitHub-Repository
(**Security → Advisories → Report a vulnerability**) oder kontaktiere den
Maintainer direkt. Beschreibe möglichst: betroffene Komponente, Schritte
zur Reproduktion und mögliche Auswirkung. Du erhältst eine Rückmeldung;
nach dem Fix wird die Meldung (falls gewünscht) veröffentlicht.
