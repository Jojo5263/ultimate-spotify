# Ultimate Spotify

Spotify-Desktop-inspiriertes Partydisplay für **Spotify Soloist** und **Spotify Jam** – plus integrierter **Audio-Hub**, der eine Quelle synchron auf alle Ausgänge (USB, HDMI, Bluetooth) ausgibt. Ein Electron-Vollbildschirm (TV / Monitor) im Look der Spotify-App – Sidebar, Warteschlange rechts, Player-Bar unten –, der zeigt, was läuft und was als Nächstes kommt, inklusive großem Jam-QR-Code auf dem Idle-Screen und **Karaoke-Modus mit synchronisierten Songtexten**.

Die App ist **read-only**: Sie beobachtet den lokalen Soloist-Player über dessen WebSocket-API und schaltet nichts an der Musik um. Gäste joinen den Jam wie gewohnt über die Spotify-App.

```
Spotify-App / Handy ──► Spotify Jam ──► Spotify Soloist ("Party Screen", lokal)
                                                │  ws://127.0.0.1:9090
                                                ▼
                                        Partyfy Display (Electron, Vollbild)
```

## Was schon eingerichtet ist

| Komponente | Ort / Status |
| --- | --- |
| Soloist 2.0.0 (x86_64) | `~/.local/share/soloist/soloist` |
| Soloist-API-Key | per `soloist setup-api-key` gespeichert (`~/.local/share/soloist/credentials/`, Rechte `600`, nicht im Projekt) |
| Soloist-Service | `~/.config/systemd/user/soloist.service`, **enabled + läuft**, Gerätename **„Party Screen"**, WS auf `127.0.0.1:9090` |
| Display-App | `~/partyfy-display` (gebaut nach `out/`) |
| Einstellungen der App | `~/.config/partyfy-display/settings.json` |

## Einmalig: Gerät in Spotify auswählen

Soloist wartet noch auf die Connect-Anmeldung:

1. Spotify-App öffnen (Handy oder Desktop).
2. Unten auf das **Geräte-Symbol** tippen.
3. **Party Screen** auswählen.
4. Einen Song oder einen **Jam** starten – der Schirm wechselt automatisch von „Schließe dein Gerät an" zu „Now Playing".

Die Anmeldung bleibt gespeichert, auch nach Neustarts.

## Starten

```bash
cd ~/partyfy-display

./scripts/start-display.sh            # Vollbild auf dem gewählten Bildschirm
./scripts/start-display.sh --windowed # zum Testen im Fenster (mit Rahmen, F11 = Vollbild)
./scripts/start-display.sh --demo     # Demo-Modus mit Mock-Tracks, ohne Spotify
./scripts/start-display.sh --demo --preview=idle   # nur den Jam-/QR-Screen ansehen
```

Weitere Flags: `--preview=idle|paused|pairing|offline|settings|karaoke`, `--display=<Index>` (0, 1, …), `--jam=<URL>`, `--soloist=ws://…`, `--screenshot=<pfad>` (schreibt ein PNG und beendet sich).

Nach Änderungen am Code: `npm run build`.

## Bedienung (Tastatur, Maus ist ausgeblendet)

| Taste | Funktion |
| --- | --- |
| `K` | Karaoke-Ansicht öffnen/schließen |
| `,` / `.` | Lyrics-Zeitversatz −/+ 50 ms (mit `Shift` 250 ms; `0` setzt zurück) |
| `F1` oder `S` | Einstellungen öffnen/schließen |
| `Esc` | Einstellungen / Karaoke schließen |
| `F11` | Vollbild umschalten |
| `Strg` + `Shift` + `Q` | App beenden |

Der Karaoke-Button sitzt im Now-Playing-Screen neben dem Jam-Chip und lässt sich auch anklicken.

## Jam-Link setzen (für den QR-Code)

Spotify hat **keine Jam-API** – der Beitrittslink muss einmal aus der Spotify-App kopiert werden:

1. In der Spotify-App einen Jam starten → **Jam teilen** → Link kopieren.
2. Im Display `F1` drücken, Link unter **Spotify-Jam-Link** einfügen, speichern.
3. Sobald nichts läuft (oder pausiert ist), erscheint der Screen **„JOIN THE JAM"** mit QR-Code. Gäste scannen ihn mit der Handykamera und landen im Jam.

## Screens

- **Now Playing** – Spotify-Desktop-Layout: Cover mit weichem Farbverlauf aus dem Cover, Titel/Artist/Album, „Jetzt läuft"-Ansicht, großer Cover-Bereich, Karaoke-Button, Warteschlange rechts, Player-Bar unten mit interpoliertem Fortschritt und Geräteanzeige. Der optionale Ticker wird für Screenreader hinterlegt.
- **Karaoke** (`K` oder Button) – Vollbild-Overlay im Spotify-Look mit verschwommenem Cover-Hintergrund. Bei synchronisierten Texten wird die aktive Zeile groß hervorgehoben und füllt sich mit der Wiedergabe (bei wortgenauen LRC-Daten Wort für Wort). Die Timeline unten zeigt einen Marker pro Textzeile, den aktuellen Marker grün und den Fortschritts-Punkt. Bei ungetakteten Texten läuft der Text ohne Zeitmarker sanft mit; Laden, Instrumental, „nicht gefunden“ und Fehler haben eigene Zustände inklusive Retry. Die Zeitmarken bleiben unverändert; für den letzten Rest lässt sich der Text feinjustieren (`,`/`.` bzw. Slider/Buttons im Overlay; global gespeichert, bleibt beim Songwechsel erhalten). Da LRC nur Startzeiten kennt (Spotifys Musixmatch-Daten führen echte Endzeiten mit), wird das gesungene Ende jeder Zeile geschätzt – aus Wort-Zeitmarken oder aus Textlänge × Tempo der Nachbarzeilen, gedeckelt auf den nächsten Zeilenstart. In Pausen/Instrumental-Teilen dunkelt die letzte Zeile dann ab statt bis zur nächsten Zeile aktiv zu bleiben; der Footer zeigt „Pause“ mit animierten Punkten. Leere Zeitmarken im LRC (Pausenmarker) werden als solche respektiert. In den Einstellungen lässt sich zwischen **Positionsmodus** (genaue Füllung/Wort für Wort) und **Zeilenmodus** (einfach nur die aktuelle Zeile komplett markieren) umschalten.
- **Musikvideo** (optional, YouTube-Key nötig) – Zum laufenden Song wird automatisch das passende YouTube-Video gesucht (Dauer-/Kanal-Ranking, persistenter Cache inkl. Negativ-Ergebnissen, max. eine Suche pro Song) und stumm als Hintergrund im Now-Playing-Bildschirm gezeigt (Spotify bleibt die Tonspur). Ohne Treffer oder ohne Key bleibt es beim Cover-Design.
- **Idle / Jam** – Riesiger Jam-QR-Code, „Als Nächstes"/„Zuletzt"-Liste; bei Pause mit Hinweis auf den pausierten Track.
- **Pairing** – Anleitung, solange Soloist noch nicht mit Spotify verbunden ist.
- **Soloist offline** – wenn der Dienst nicht erreichbar ist; verbindet automatisch neu.
- **Einstellungen** (`F1`) – Jam-Link, Ticker-Text, Soloist-URL, Bildschirmauswahl, Hintergrund-Blur, Karaoke-Zeitversatz (global), Karaoke-Modus (Positionsgenau/Zeile), YouTube-API-Key, Soloist-API-Key (inkl. Dienst-Neustart), Audio-Hub-Status, Demo-Modus.

### Woher kommen die Songtexte?

Spotify Soloist (und die öffentliche Spotify Web API) liefern **keine Lyrics** – deshalb holt der Main-Prozess (`src/main/lyrics.ts`) die Texte über eine Fallback-Kette:

1. **LRCLIB** (`lrclib.net`): bevorzugt synchronisierte LRC-Zeilen inklusive optionaler wortgenauer Zeitmarker (`<mm:ss.xx>`).
2. **LRCLIB Plain-Text**: falls nur ungetakteter Text vorhanden ist (wird als „ohne Zeitmarker“ angezeigt).
3. **Lyrics.ovh**: letzter Fallback für ungetakteten Text.

Gematcht wird über Titel, Artist(s), Album und Dauer (mit Ähnlichkeitsprüfung, damit nicht versehentlich ein gleichnamiger Songtext geladen wird). Dabei zählt die Dauer besonders: Nur Kandidaten mit exakt passender Dauer stammen mit hoher Wahrscheinlichkeit von derselben Master-Version. Eine automatische Verschiebung der Zeitmarken anhand der Dauer-Differenz wird bewusst **nicht** vorgenommen – sie hat sich als unzuverlässig erwiesen (Differenzen stammen oft von Master/Outro/Metadaten, nicht von Intro-Padding); dafür gibt es den manuellen Offset. Für den letzten Rest lässt sich der Text mit `,`/`.` (50 ms, mit `Shift` 250 ms), dem Slider oder den Buttons im Karaoke-Footer verschieben; `0` setzt den Offset zurück. Der Wert ist global (Einstellungen → Karaoke-Zeitversatz), wird gespeichert und bleibt beim Songwechsel immer auf derselben Position. Ergebnisse werden im Main-Prozess 6 Stunden gecacht; im Demo-Modus kommen lokale Fixtures mit Wort-Zeitmarkern zum Einsatz. Für Karaoke wird eine Internetverbindung benötigt; Ladefehler und fehlende Texte werden im Overlay angezeigt und können per Button neu geladen werden.

Die Hintergrundfarbe des Now-Playing-Screens wird aus dem aktuellen Cover abgeleitet (Canvas, mit Hash-Fallback), bleibt aber dezent im Spotify-Grün/Schwarz-Rahmen. Der Bildschirm bleibt per `powerSaveBlocker` wach.

## Autostart (optional)

```bash
mkdir -p ~/.config/autostart
cp ~/partyfy-display/contrib/partyfy-display.desktop ~/.config/autostart/
```

## Soloist

```bash
systemctl --user status soloist.service
systemctl --user restart soloist.service
~/.local/share/soloist/soloist ctl status
~/.local/share/soloist/soloist ctl observe   # bzw. now / queue / trace
```

- Soloist-Builds **laufen nach 90 Tagen ab** (Exit-Code 10). Update: `soloist_release_x86_64.tar.gz` von <https://developer.spotify.com/documentation/soloist/reference/downloads-and-updates> nach `~/.local/share/soloist` entpacken, `systemctl --user restart soloist.service`.
- Der API-Key gehört zu deinem Spotify-Account und wurde hier im Chat geteilt. Er liegt nur lokal (`600`) und nicht im Projekt – trotzdem empfiehlt es sich, ihn im Developer-Dashboard bei Gelegenheit neu zu erzeugen.
- Laut Solistency ist der Queue-Quellwert `queue` das, was per „Add to Queue"/Jam hinzugefügt wurde → im UI als **JAM** markiert. Wer den Song hinzugefügt hat, liefert die API nicht.
- In der Jam-Queue kann Spotify die Reihenfolge anders halten als ein reiner Kontext-Player; der Schirm zeigt einfach das, was Soloist als `upcoming` meldet.

## Entwicklung

```bash
npm install
npm run typecheck
npm run build
npm run dev        # Vite-Hot-Reload + Electron
```

Aufbau:

```
src/main/        Electron main: Fenster/Kiosk, Settings, IPC, SoloistBridge (WS + Normalisierung), lyrics.ts (LRCLIB/Lyrics.ovh + LRC-Parser + Cache)
src/preload/     schmale Bridge (contextIsolation, kein Node im Renderer)
src/renderer/    React + Framer Motion: Screens, Komponenten, Hooks, Spotify-Style-CSS
src/shared/      Typen für Main/Preload/Renderer
scripts/         Startskript
contrib/         Autostart-.desktop
```

## Audio-Hub (Ultimate Spotify)

Ein Audio-Signal (Spotify/Soloist bzw. der System-Standardausgang) wird auf
**alle aktivierten Ausgänge gleichzeitig und synchron** ausgegeben – verdrahtete
Ausgänge (USB, HDMI, Onboard) ebenso wie Bluetooth-Lautsprecher.

- **Master-Senke:** Die App legt eine virtuelle Senke `UltimateMaster` an.
  Pro aktiviertem Ausgang kopiert ein `pw-loopback` den Master-Monitor dorthin.
- **Delay-Kompensation:** Der langsamste Ausgang (typischerweise Bluetooth,
  ~150–300 ms) gibt das Tempo vor; alle schnelleren Ausgänge werden um die
  Differenz verzögert, damit im Raum alles synchron klingt.
- **Bedienung im TV-Client:** Taste `H` öffnet das Audio-Hub-Panel
  (Start/Stopp, Ausgänge an/aus, Latenz pro Gerät, „Als Standard-Ausgang nutzen“).
- **Solo-CLI:** `npm run hub -- doctor|start|stop|status|enable|disable|delay|default`
  nutzt denselben Code (`hub/controller.js`); die App übergibt nur andere Pfade.
- **Dateien pro Maschine (gitignored):** App → `hub.config.json` /
  `.hub-state.json` im Electron-`userData`-Ordner; CLI →
  `$XDG_CONFIG_HOME/ultimate-spotify/` bzw. `$XDG_STATE_HOME/ultimate-spotify/`.
  Der PC nutzt verdrahtete Ausgänge, der Laptop die Bluetooth-Ausgänge – der
  Code ist identisch, nur die Gerätekonfiguration ist lokal.

Roadmap: Phase 2 Bluetooth-Pairing-Verwaltung + Latenz-Kalibrierhilfen,
Phase 4 optional zusätzliche Eingänge (AUX/USB/BT-Quelle) und verteilte
Ausgänge über mehrere Rechner (Netzwerk-Audio).

## KI-Songtexte (Gemini, optional)

Für Songs ohne synchronisierten Text hilft die Gemini-API (Key in den
Einstellungen hinterlegen, wird lokal als `0600`-Datei gespeichert):

1. **Generieren** – kennt Gemini den Songtext sicher, wird er inkl.
   Zeitstempeln übernommen (Badge „KI-generiert“); unbekannte Songs werden
   ehrlich als nicht gefunden gemeldet (found-Flag, keine Halluzinationen).
2. **Live-Transkription** – sonst nimmt die App den Audio-Monitor der
   Standard-Senke in 45-s-Häppchen auf und transkribiert sie mit Zeitstempeln
   (Badge „KI-Transkription“); für Plain-Text-Songs liefert Gemini nur die
   Zeitmarken („KI-Zeitmarken“), der Text bleibt unverändert.
3. Alles wird pro Track gecacht; Quoten-Schutz über Mindestabstand und
   Tageslimit im Main-Prozess. Audio/Text geht nur an Google, wenn das
   Karaoke-Overlay offen ist und ein Key hinterlegt wurde.
