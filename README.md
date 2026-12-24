# Ultimate Spotify

Party-Display für den Fernseher, Karaoke-Screen mit Live-Visuals und
synchroner Multi-Raum-Audio-Hub — in einer Electron-App für Linux/PipeWire.

Ultimate Spotify zeigt auf einem TV oder Monitor im Spotify-Look, was gerade
läuft (Spotify Soloist / Spotify Jam), wer als Nächstes drankommt und wie
Gäste per QR-Code in den Jam einsteigen. Dazu kommen ein **Karaoke-Modus**
mit synchronisierten, zeilen- oder wortgenauen Songtexten und
**musikreaktiven Visuals** (Beat, Bass, Snare, Hat, gehaltene Töne), die
live aus dem Audiostrom berechnet werden. Der integrierte **Audio-Hub**
spielt eine Quelle gleichzeitig und synchron auf alle Ausgänge aus —
USB, HDMI, Onboard und Bluetooth werden per Latenz-Kompensation im Raum
ausgerichtet.

Die Display-App ist bewusst **read-only**: Sie beobachtet den lokalen
Soloist-Player über dessen WebSocket-API (`ws://127.0.0.1:9090`) und zeigt
den Zustand an. Musik wird über Spotify selbst gesteuert — Gäste joinen
den Jam wie gewohnt über die Spotify-App. (Einziger Ausnahme-Pfad: der
optionale, PIN-schützbare Host-Skip und der automatische Song-Fade, siehe
[Skip-Schutz & Fade](#skip-schutz--fade).)

```text
Spotify-App / Handy ──► Spotify Jam ──► Spotify Soloist („Party Screen", lokal)
                                                │  ws://127.0.0.1:9090
                                                ▼
                                     Ultimate Spotify (Electron)
                                     ├─ Display: Now Playing / Idle-QR / Karaoke
                                     ├─ Lyrics: Multi-Source-Pipeline (LRCLIB, AMLL, …)
                                     ├─ Visuals: FFT-Analyse des Monitor-Audios
                                     └─ Audio-Hub: 1 Quelle → alle Ausgänge synchron
```

## Inhaltsverzeichnis

- [Features im Überblick](#features-im-überblick)
- [Downloads](#downloads)
  - [Windows 10/11: was geht, was nicht](#windows-1011-was-geht-was-nicht)
- [Architektur](#architektur)
- [Voraussetzungen](#voraussetzungen)
- [Installation](#installation)
  - [Schnellstart (Ein Befehl)](#schnellstart-ein-befehl)
  - [Soloist einrichten](#soloist-einrichten)
  - [Gerät in Spotify auswählen](#gerät-in-spotify-auswählen)
  - [Manuell bauen & starten](#manuell-bauen--starten)
- [Startmodi & Kommandozeilen-Flags](#startmodi--kommandozeilen-flags)
- [Bedienung](#bedienung)
- [Bildschirme](#bildschirme)
- [Karaoke & Songtexte](#karaoke--songtexte)
- [Karaoke-Visuals & Audio-Analyse](#karaoke-visuals--audio-analyse)
- [Audio-Hub](#audio-hub)
- [Sonos](#sonos)
- [Skip-Schutz & Fade](#skip-schutz--fade)
- [Konfiguration, Dateien & Umgebungsvariablen](#konfiguration-dateien--umgebungsvariablen)
- [Sicherheit & Privatsphäre](#sicherheit--privatsphäre)
- [Entwicklung](#entwicklung)
- [Fehlerbehebung](#fehlerbehebung)
- [Grenzen & Roadmap](#grenzen--roadmap)
- [Lizenz & Hinweise](#lizenz--hinweise)

## Features im Überblick

| Bereich | Was es kann |
| --- | --- |
| **Now Playing** | Spotify-Desktop-Layout als Vollbild: Cover mit aus dem Bild abgeleiteter Farbpalette, Titel/Artist/Album, Fortschrittsbalken (interpoliert), Geräteanzeige, Warteschlange rechts, Player-Bar unten. Optional aktuelle Lyrics-Zeile direkt im Hauptbildschirm. |
| **Idle / Jam-QR** | Riesiger QR-Code zum Jam-Beitritt (Gäste scannen mit der Handykamera), „Als Nächstes“ / „Zuletzt“-Listen, eigener Screen bei Pause. |
| **Karaoke** | Vollbild-Overlay mit unscharfem Cover-Hintergrund, synchronisierten Zeilen (Positionsfüllung, optional wortgenau), Zeitmarker-Timeline, Pausen-/Instrumental-Zuständen, Fein-Offset per `,` / `.`. |
| **Lyrics-Pipeline** | Mehrstufige Anbieter-Kette (LRCLIB, AMLL, NetEase, Kugou, QQ, Lyrics.ovh, optional Musixmatch/Genius) mit Scoring, Qualitäts-Gates, Cache, manuellem Pinning und Circuit-Breakern — Details unter [Karaoke & Songtexte](#karaoke--songtexte). |
| **Karaoke-Visuals** | Fraktale, Figuren-Formationen und Mix-Szenen, Live-getrieben von Kick/Snare/Hat/Bass-Hold/Lead-Hold, Drop- und Phrasen-Erkennung, Beat-Grid-Clock mit BPM-Erkennung, vorzeichenbehaftetem Sync-Offset und Debug-Overlay (F1). |
| **Audio-Visualizer** | 24-Bänder-Echtzeitvisualisierung als Hintergrund im Now-Playing- und Idle-Screen (abschaltbar). |
| **Audio-Hub** | Virtuelle Senke `UltimateMaster`, per `pw-loopback` auf aktivierte Ausgänge kopiert; langsamster Ausgang (meist Bluetooth) gibt das Tempo vor, alle anderen werden verzögert. Bedienung per `H`-Panel oder CLI (`npm run hub`). |
| **Sonos** | Sonos-Speaker im LAN werden per UPnP (SSDP/SOAP, ohne Cloud-Login) entdeckt, zu einer Gruppe gelinkt und spielen die Hub-Master-Musik als HTTP-Stream synchron ab; Volume/Play/Pause pro Gerät im `H`-Panel. Steuerung auf allen Plattformen, Stream nur unter Linux (PipeWire) — Details unter [Sonos](#sonos). |
| **Skip-Schutz & Fade** | Externe (Jam-)Skips werden auf Wunsch automatisch zurückgerollt; autorisierter Host-Skip per Shortcut, optional PIN-geschützt; weicher Auto-Fade zwischen Songs (soft oder DJ-Modus). |
| **Demo-Modus** | Komplett ohne Spotify testbar: Mock-Tracks, lokale Lyrics-Fixtures, Preview-Screens und Screenshot-Export. |

## Downloads

Vorgefertigte Builds gibt es unter
[GitHub Releases](https://github.com/Jojo5263/ultimate-spotify/releases/latest)
(neueste Version direkt verlinkt) — Details stehen in den Release-Notizen:

| Plattform | Artefakte |
| --- | --- |
| Linux | AppImage (portabel, `chmod +x` genügt) und `.deb` (Debian/Ubuntu) |
| Windows | NSIS-Installer (`.exe`) und Portable-EXE (ohne Installation) |
| macOS (Apple Silicon) | DMG und ZIP |

Alle Builds sind unsigniert. Auf Windows zeigt deshalb SmartScreen beim
ersten Start ggf. „Windows hat den PC geschützt“ – einfach auf
**„Weitere Informationen“ → „Trotzdem ausführen“** klicken (alternativ:
Rechtsklick auf die EXE → Eigenschaften → „Zulassen“ anhaken). Das ist
kein Fehler, sondern die Folge des fehlenden Code-Signing-Zertifikats;
signierte Builds sind über die Umgebungsvariablen `WIN_CSC_LINK` /
`WIN_CSC_KEY_PASSWORD` in der CI möglich.

### Windows 10/11: was geht, was nicht

| Feature | Windows 10/11 | Begründung / Fallback |
| --- | --- | --- |
| Installer & Portable | ✅ nativ | NSIS-x64 (Installationsverzeichnis wählbar, Deinstaller, Desktop-/Startmenü-Verknüpfung) und Portable-EXE; CI-Smoke-Test installiert und deinstalliert bei jedem Build (der frühere headless App-Start per Screenshot wurde entfernt, weil sich Electron in der CI nicht zuverlässig beendet und den Workflow aufgehängt hat) |
| Anzeige, Karaoke, Lyrics, Demo | ✅ nativ | Soloist-WebSocket, Lyrics-Pipeline und alle Visuals wie unter Linux |
| Audio-Visualizer (24 Bänder) | ✅ WASAPI-Loopback | Electron-Loopback-Capture des Standard-Ausgabegeräts (kein Treiber nötig); Sync-Debug zeigt `LIVE · WASAPI`. Ohne Audio-Gerät greift der Ambient-Fallback |
| Song-Fade | ⚠️ deaktiviert | Die Fade-Rampen steuern die Stream-Lautstärke per PipeWire/`pactl` (nur Linux) – unter Windows harte Songwechsel, in F1 entsprechend beschriftet |
| Skip-Schutz | ✅ (ohne Stummschalten) | Guard-Logik ist plattformneutral; das stumme Rollback per `pactl` entfällt unter Windows, Navigation/Rollback selbst funktioniert |
| Audio-Hub (`H`) | ❌ nur Linux | Braucht PipeWire (`pw-loopback`); unter Windows wird Soloist direkt aufs Standard-Gerät geroutet. Synchroner Multi-Output-Betrieb wäre nur mit Drittanbieter-Treibern (VB-Cable/VoiceMeeter) möglich. `npm run hub -- doctor` meldet `NOT SUPPORTED` statt zu scheitern |
| Sonos | ✅ Steuerung / ⚠️ Stream nur Linux | Geräte werden per LAN-UPnP entdeckt und gesteuert (Play/Pause, Volume, Gruppen) — auch unter Windows. Der Hub-Master-Audiostream auf die Sonos-Gruppe braucht die PipeWire-Quelle (Linux) |
| Soloist | ✅ verwaltet | Offizieller Windows-x64-Build wird bei Bedarf von Spotifys CDN nach `%LOCALAPPDATA%\soloist` geladen und von der App gestartet (API-Key in F1 hinterlegen, nie per Kommandozeile). Builds laufen 90 Tage – nach Ablauf „Soloist neu starten“ lädt neu. Alternativ WSL2-/Remote-Soloist per `ws://<host>:9090` in F1 eintragen |

Auf macOS laufen Demo-Modus, Anzeige per Soloist-WebSocket und Lyrics;
Visualizer-Capture, Fade, Audio-Hub und die Soloist-Verwaltung sind
dort (noch) nicht verfügbar (Ambient-Fallback). Details siehe
[Installation](#installation), [Audio-Hub](#audio-hub) und
[Grenzen & Roadmap](#grenzen--roadmap)).

### ChromeOS (Linux-Container/Crostini)

ChromeOS hat kein natives Electron-Build-Target — die App läuft dort
über den **Linux-Container (Crostini)** und nutzt die Linux-Builds:

1. Linux-Container in ChromeOS aktivieren (Einstellungen → Erweitert →
   Linux-Entwicklungsumgebung).
2. Die zur Gerätearchitektur passende **`.deb`-Datei** aus den Releases
   herunterladen (x64 oder arm64 — fast alle Chromebooks sind arm64)
   und per Rechtsklick → „Install with Linux“ installieren (bzw. `sudo apt
   install ./UltimateSpotify-*.deb`). Die **AppImage**-Builds gehen im
   Container oft nicht (kein FUSE) — die `.deb` ist der empfohlene Weg.
3. App aus dem Linux-App-Menü starten.

Was geht: Anzeige, Karaoke/Lyrics, Demo-Modus und die **Sonos-Steuerung**
(Play/Volume/Gruppen per LAN-UPnP). Was geht nicht: der PipeWire-Audio-Hub,
der Song-Fade und der Sonos-Audio-Stream (im Container kein
PipeWire/pw-loopback — die App erkennt das per Probe und zeigt einen
ehrlichen Hinweis statt zu scheitern), der verwaltete Soloist-Neustart
(kein `systemd --user` im Container; Soloist ggf. manuell starten und
per `ws://127.0.0.1:9090` in den Einstellungen verbinden) sowie der
Pulse-Visualizer-Capture (Ambient-Fallback greift).

## Architektur

```text
┌─────────────────────────────── Electron Main Process ───────────────────────────────┐
│  SoloistBridge (WebSocket → normalisierter BridgeState)                              │
│  Lyrics-Pipeline (Provider, Scoring, Cache, Pinning)  ──► Lyrics-Zustand per IPC   │
│  VisualizerService (ffmpeg PipeWire-Monitor → FFT)    ──► VisualizerFrame ~40 FPS  │
│  HubController (hub/controller.js)                    ──► pw-loopback-Prozesse     │
│  FadeService / SkipService                            ──► pactl-Volume, Skip-Guard │
│  Settings (userData/settings.json), Host-PIN (scrypt), IPC-Handler                  │
└──────────────────────────────────────┬──────────────────────────────────────────────┘
                                       │  IPC (preload-Bridge, contextIsolation)
┌──────────────────────────────────────▼──────────────────────────────────────────────┐
│  Renderer (React + Framer Motion)                                                    │
│  Screens: NowPlaying · IdleJam · KaraokeOverlay · SettingsOverlay · HubOverlay      │
│  Visuals: AudioReactiveEngine (Onsets, BPM, Holds) → VisualStage (Canvas/WebGL)    │
│  Frame-Feed (visualFrameFeed.ts): genau ein IPC-Listener, Poll pro rAF              │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

- **`src/main/`** — Electron-Main: Fenster/Kiosk, Settings, IPC, SoloistBridge
  (WS + Normalisierung), Lyrics-Pipeline (`lyrics.ts` + `lyrics/`), FFT-Visualizer
  (`visualizer.ts`), Fade/SkipGuard. Alle Netzwerk- und Audio-Zugriffe laufen
  hier — der Renderer spricht ausschließlich per IPC mit dem Main-Prozess.
- **`src/preload/`** — schmale Bridge (`contextIsolation: true`,
  `nodeIntegration: false`): freigegebene API-Funktionen statt rohem Node im Renderer.
- **`src/renderer/`** — React-Oberfläche: Screens, Komponenten, Hooks,
  Spotify-Style-CSS und die komplette Visuals-Engine unter `visuals/`.
- **`src/shared/`** — Typen für Main/Preload/Renderer (u. a. `Settings`,
  `VisualizerFrame`, `SustainFrameData`).
- **`hub/`** — eigenständige Audio-Hub-Logik (Controller, PipeWire-Wrapper,
  CLI). Wird sowohl von der Electron-App als auch vom Standalone-CLI genutzt.
- **`scripts/`** — Installations- und Startskripte.
- **`contrib/`** — Vorlagen: systemd-User-Unit für Soloist, Desktop-Eintrag.

### Audio-Analyse-Pipeline (Visuals)

1. **Capture:** Der Main-Prozess liest den Monitor der Standard-Senke per
   `ffmpeg` (Pulse/PipeWire) als Mono-PCM bei 22,05 kHz.
2. **FFT:** Fenster 2048 Samples (Hann), Hop 512 (≈23 ms), Versand alle 25 ms
   (~40 FPS). Pro Frame: 24 logarithmische Bänder (≈21,5 Hz–11 kHz),
   Kick-Hüllkurve (40–110 Hz), dedizierte Snare- (1–3 kHz) und Hat-Hüllkurve
   (6,5–11 kHz) sowie Sustain-Features je Region (Energie, Flatness, Crest,
   Peak-Frequenz).
3. **Auto-Gain:** `InputAutoGain` hebt leise Loopback-Signale an (Ziel-RMS
   0,16, Ziel-Peak 0,75, Gate gegen Stille, Boost nur nach oben), damit Musik
   bei niedriger Abhörlautstärke nicht dauerhaft als Stille gilt. Das
   Clipping-Flag basiert immer auf dem unverstärkten Eingang.
4. **Engine:** `AudioReactiveEngine` im Renderer erkennt Onsets über
   positiver Spectral Flux über lokalem Mittel **plus** harten Pegel-Floors
   (Kick Refractory ≥240 ms, Snare ≥200 ms, Hat ≥75 ms), schätzt BPM aus
   Kick-Intervallen und schaltet Sub-Beat-Trigger erst ab Confidence ≥0,7
   frei. Der vorzeichenbehaftete `visualOffsetMs` verzögert/zieht Features,
   Events und Beat-Clock gemeinsam vor oder zurück.

## Voraussetzungen

| Voraussetzung | Hinweis |
| --- | --- |
| **Linux mit PipeWire** (oder PulseAudio-Kompatibilität) | Audio-Hub und Visualizer-Capture bauen auf PipeWire/Pulse auf (`pactl`, `pw-loopback`). |
| **Node.js ^20.19.0 \|\| >=22.12.0** + npm | Voraussetzung von electron-vite/Vite 8 (Rolldown); die CI nutzt Node 22.18.0 (s. `.nvmrc`). Wird vom Install-Skript geprüft. |
| **ffmpeg** | Für den Monitor-Capture des Visualizers. |
| **Spotify Soloist** | Erstellt das lokale Connect-Gerät („Party Screen“), dessen Zustand die App liest. Installation siehe unten; Soloist-Builds laufen nach 90 Tagen ab. |
| **Internetverbindung** | Für Soloist-Download, Lyrics-Provider und Cover-Bilder. Für Karaoke werden Lyrics online geladen. |

## Installation

### Schnellstart (Ein Befehl)

Auf dem Ziel-PC:

```bash
git clone https://github.com/Jojo5263/ultimate-spotify.git
cd ultimate-spotify
bash scripts/install.sh
```

Das Skript prüft die Voraussetzungen (Node ^20.19 || ≥22.12, PipeWire/`pactl`, ffmpeg,
Soloist), installiert die Dependencies (`npm install`, nur beim ersten Mal),
baut die App (`npm run build`) und installiert den Desktop-Eintrag samt Icon
ins Anwendungsmenü (`~/.local/share/applications/`). Danach ein einmaliges
Soloist-Setup (nächster Abschnitt), dann starten mit:

```bash
./scripts/start-display.sh
```

### Soloist einrichten

Soloist ist Spotifys Referenz-Player für Entwickler:innen und erscheint als
Connect-Gerät in der Spotify-App. Die App liest dessen WebSocket-API
lokal (`ws://127.0.0.1:9090`, Standard, in den Einstellungen änderbar).

```bash
# Installiert/aktualisiert Soloist + systemd-User-Service und startet ihn:
bash scripts/setup-soloist.sh            # --force = Binary neu laden, --no-start = nur installieren
```

Das Skript:

- lädt das Soloist-Binary nach `~/.local/share/soloist/soloist`
  (Architektur x86_64/arm64/arm32 wird erkannt),
- zeigt das Ablaufdatum des Builds an (Soloist-Builds sind 90 Tage gültig;
  danach das Skript einfach erneut ausführen),
- fragt — falls noch keiner hinterlegt ist — den **Spotify-API-Key** ab
  (zu erzeugen im [Spotify for Developers](https://developer.spotify.com/)-Bereich)
  und speichert ihn per `soloist setup-api-key` mit Rechten `600` in
  `~/.local/share/soloist/credentials/` — **niemals im Repo**,
- schreibt die User-Unit `~/.config/systemd/user/soloist.service`
  (Gerätename Standard „Party Screen“, per `SOLOIST_DEVICE_NAME` änderbar;
  WebSocket-Adresse per `SOLOIST_WS`, Standard `127.0.0.1:9090`),
  aktiviert und startet sie.

Nützliche Befehle:

```bash
systemctl --user status soloist.service
systemctl --user restart soloist.service
~/.local/share/soloist/soloist ctl status    # bzw. now / queue / trace
journalctl --user -u soloist -n 50           # Logs bei Problemen
```

Der API-Key kann alternativ zu jedem späteren Zeitpunkt in der App unter
`F1` (Einstellungen → Soloist-API-Key) eingegeben werden; er wird dann
lokal in dieselbe Datei (`0600`) geschrieben und der Dienst bei Bedarf neu
gestartet. Siehe [Sicherheit & Privatsphäre](#sicherheit--privatsphäre).

### Gerät in Spotify auswählen

1. Spotify-App öffnen (Handy oder Desktop).
2. Auf das **Geräte-Symbol** tippen.
3. **Party Screen** auswählen.
4. Einen Song oder einen **Jam** starten — der Schirm wechselt automatisch
   von „Schließe dein Gerät an“ zu „Now Playing“.

Die Anmeldung bleibt gespeichert, auch nach Neustarts.

Danach einmalig in der App (`F1`): **Jam-Link** setzen — Spotify hat keine
Jam-API, der Beitrittslink wird einmal aus der Spotify-App kopiert
(Jam starten → **Jam teilen** → Link kopieren → in den Einstellungen
einfügen). Sobald nichts läuft, zeigt der Idle-Screen den QR-Code dazu.

### Manuell bauen & starten

```bash
npm install
npm run build                                # produktiver Build nach out/
./scripts/start-display.sh --windowed        # zum Testen im Fenster
```

Das Startskript baut bei geänderten Quellen automatisch neu
(abschaltbar mit `PARTYFY_NO_AUTOBUILD=1` oder `--no-build`).

## Startmodi & Kommandozeilen-Flags

Alle Flags werden an Electron/Main durchgereicht:

| Flag | Wirkung |
| --- | --- |
| `--windowed` | Fenster statt Vollbild (F11 schaltet Vollbild um) |
| `--demo` | Demo-Modus mit Mock-Tracks, ohne Spotify/Soloist |
| `--preview=<name>` | Screen direkt öffnen: `idle`, `paused`, `pairing`, `offline`, `settings`, `karaoke`, `hub` |
| `--display=<index>` | Ziel-Bildschirm (0, 1, …) |
| `--jam=<URL>` | Jam-Link für diese Session überschreiben (wird nicht persistiert) |
| `--soloist=<ws-url>` | Soloist-WebSocket-URL für diese Session |
| `--screenshot=<pfad>` | PNG des Fensters schreiben und beenden |
| `--screenshot-delay=<ms>` | Wartezeit vor dem Screenshot (Standard 3500) |
| `--no-build` | Auto-Rebuild des Startskripts überspringen |

Beispiele:

```bash
./scripts/start-display.sh --demo --windowed
./scripts/start-display.sh --demo --preview=karaoke
./scripts/start-display.sh --demo --preview=karaoke --screenshot=/tmp/karaoke.png --screenshot-delay=7000
npm run app:demo        # Kurzform: Demo im Fenster
npm run app:windowed    # Kurzform: Fenster ohne Demo
```

## Bedienung

Die Maus ist im Vollbild ausgeblendet; gesteuert wird per Tastatur:

| Taste | Funktion |
| --- | --- |
| `K` | Karaoke-Ansicht öffnen/schließen |
| `,` / `.` | Lyrics-Zeitversatz −/+ 50 ms (mit `Shift` 250 ms; `0` setzt zurück) |
| `H` | Audio-Hub-Panel öffnen/schließen |
| `F1` oder `S` | Einstellungen öffnen/schließen |
| `Esc` | Einstellungen / Karaoke / Hub schließen |
| `F11` | Vollbild umschalten |
| Host-Skip-Shortcut (Standard `Strg+Shift+N`, einstellbar) | Autorisierter Sofort-Skip (optional PIN-geschützt) |
| `Strg` + `Shift` + `Q` | App beenden |

Die ausführliche Anleitung in Alltagssprache zeigt die App beim ersten
Start als Welcome-Bildschirm (bis sie mit „Los geht's“ bestätigt wird)
und jederzeit über den `?`-Button oben rechts auf dem Bildschirm.

In Eingabefeldern (z. B. in den Einstellungen / PIN-Dialog) werden
Buchstaben-Tasten nicht als Shortcuts interpretiert.

## Bildschirme

- **Now Playing** — Spotify-Desktop-Layout: Cover (Farbpalette wird aus dem
  Cover abgeleitet, bleibt dezent im Grün/Schwarz-Rahmen), Titel/Artist/Album,
  interpolierter Fortschritt, Karaoke-Button, Warteschlange rechts,
  Player-Bar unten mit Geräteanzeige. Die optionale Ticker-Zeile wird für
  Screenreader bereitgestellt. Mit „Lyrics im Hauptbildschirm“ erscheint
  zusätzlich die aktuelle (synchronisierte) Zeile inkl. Vorgänger/Nachfolger.
- **Karaoke** (`K` oder Button) — siehe nächster Abschnitt.
- **Idle / Jam** — riesiger Jam-QR-Code, „Als Nächstes“/„Zuletzt“-Listen;
  bei Pause Hinweis auf den pausierten Track. Fehlt der Jam-Link, erklärt
  der Screen, wo er in den Einstellungen einzutragen ist.
- **Pairing** — Anleitung, solange Soloist noch nicht mit Spotify verbunden ist.
- **Soloist offline** — wenn der Dienst nicht erreichbar ist; verbindet automatisch neu.
- **Einstellungen** (`F1`) — Jam-Link, Ticker-Text, Soloist-URL, Soloist-API-Key,
  Bildschirmauswahl, Hintergrund-Blur, Karaoke-Offset/-Modus, Audio-Hub-Status,
  Demo-Modus, Karaoke-Visuals (Stil, Intensität, Sync-Offset, Debug-Overlay),
  Host-Skip/PIN, Fade-Optionen.
- **Hub-Panel** (`H`) — Audio-Hub starten/stoppen, Ausgänge an/aus, Latenz
  pro Gerät einstellen, „Als Standard-Ausgang nutzen“.

## Karaoke & Songtexte

### Anzeige

- **Positionsmodus (Standard):** Die aktive Zeile füllt sich exakt mit der
  Wiedergabe — bei wortgenauen Daten Wort für Wort.
- **Zeilenmodus:** Nur die aktuelle Zeile wird komplett markiert.
- Die Timeline unten zeigt einen Marker pro Textzeile; der aktuelle ist
  grün markiert, ein Fortschritts-Punkt läuft mit.
- LRC kennt nur Startzeiten — das Zeilen**ende** wird aus Wort-Zeitmarken
  oder aus Textlänge × Tempo der Nachbarzeilen geschätzt (gedeckelt auf den
  nächsten Zeilenstart). In Instrumental-/Pausen-Teilen dunkelt die letzte
  Zeile ab („Pause“ mit animierten Punkten im Footer), statt aktiv zu bleiben.
  Leere Zeitmarken (Pausenmarker) werden respektiert.
- Lade-, Instrumental-, „nicht gefunden“- und Fehlerzustände haben eigene
  Anzeigen inklusive Retry. „Erneut suchen“ umgeht den Cache.
- Der globale Lyrics-Offset (`lyricOffsetMs`, per `,`/`.` oder Slider) bleibt
  über Songwechsel erhalten; zusätzlich gibt es einen Offset pro Track.
  Eine automatische Verschiebung anhand der Dauer-Differenz wird bewusst
  **nicht** vorgenommen.

### Woher kommen die Texte?

Spotify Soloist (und die öffentliche Spotify-Web-API) liefern keine Lyrics.
Der Main-Prozess holt die Texte deshalb über eine mehrstufige
Multi-Source-Pipeline (`src/main/lyrics/`, Fassade `src/main/lyrics.ts`):

| Tier | Provider | Format | Anmerkung |
| --- | --- | --- | --- |
| 0 | Manueller Pin / Cache | — | `lyrics-cache.json` im userData-Verzeichnis (30 Tage positiv, 24 h negativ) |
| 1 (parallel, Early-Exit) | **LRCLIB** | LRC + wortgenau | exakter Abruf `get` mit Album + Dauer |
| 1 (parallel, Early-Exit) | **AMLL** | TTML wortgenau | exakt per Spotify-ID oder Suche |
| 2 (optional, kein Key) | NetEase, Kugou, QQ Music | LRC / YRC | nur, wenn Tier 1 keinen hochwertigen Treffer liefert |
| 3 (Plain-Fallback) | Lyrics.ovh, Genius, Musixmatch | ungetaktet | Genius nur mit `GENIUS_ACCESS_TOKEN`, Musixmatch nur mit `MUSIXMATCH_API_KEY` (Tier 2) |

Gematcht wird mit einem nachvollziehbaren Score (0–1: Titel 0,34 ·
Artist 0,26 · Album 0,08 · Dauer 0,22 · Sync-Qualität 0,10) plus Gates:
synchronisierte Kandidaten mit >12 s Dauer-Abweichung, Versions-Mismatch
(Live/Remix/Acoustic/Sped-Up/Slowed vs. Studio), falscher Artist oder
Garbage-Text (Dummy-Meldungen, reine Credits, kaputte Kodierung) werden
verworfen — lieber sauberer Plain-Text als ein Fehltreffer. Davor werden
Metadaten normalisiert (Feat-/Remaster-/Radio-Edit-Zusätze entfernt, aber
als Flags behalten; Umlaut-Varianten `ä→ae` etc.; Multi-Artist-Splitting)
und in einem 4-stufigen Query-Wasserfall gesucht. Jeder Provider läuft mit
eigenem Timeout, Fehler-Isolation und Circuit-Breaker (pausiert nach
Fehlern/429). Beim Skippen bricht eine neue Anfrage die alte ab — es werden
nie Lyrics des vorherigen Songs gezeigt. Instrumentale Tracks liefern
explizit `status: 'instrumental'`.

Für manuelle Auswahl stehen über die IPC-API bereit:
`getLyricsCandidates(query)` (sortierte Kandidaten mit Score/Dauer-Diff/
Vorschau), `pinLyricsCandidate(trackId, candidateId)`,
`clearPinnedLyrics(trackId)`, dazu `getLyricsOffsetMs`/`setLyricsOffsetMs`
pro Track.

Optionale Umgebungsvariablen (Main-Prozess, siehe `.env.example`):
`PARTYFY_LYRICS_DISABLE=netease,qq,…`, `PARTYFY_LYRICS_ENABLE_ONLY=lrclib,amll`,
`PARTYFY_LYRICS_TIMEOUT_MS=4500`, `MUSIXMATCH_API_KEY=…`, `GENIUS_ACCESS_TOKEN=…`.
Ohne die beiden Keys sind Musixmatch/Genius einfach deaktiviert — alle
übrigen Provider brauchen keinen Key.

## Karaoke-Visuals & Audio-Analyse

Die Visuals reagieren deterministisch auf das laufende Audio (keine
Zufalls-Effekte): „1 Signal = 1 Job“.

| Signal | Wirkung |
| --- | --- |
| Kick (40–110 Hz) | Zoom-Punch der Kamera, radiale Welle |
| 808 / `bassHold` | langsames Atmen/Warp |
| Snare | einmaliger Symmetrie-/Rotations-Impuls (seltener Akzent mit ≥1,2 s Cooldown) |
| Hat | Mikro-Textur, nur bei echter Höhen-Transient-Energie |
| Gesang / `leadHold` / `padHold` | Float, Aura, Pitch-Farbtemperatur, sanftes Vibrato |
| Drop / Phrasen-Balken | Szenen-, Formations- und Palettenwechsel |

Weitere Eigenschaften:

- **Effektbudget:** höchstens ein aggressiver Hero-Effekt gleichzeitig;
  ein Drop-Schock unterbricht Snare-Akzente. Aggressive Cuts/Stutters sind
  standardmäßig aus, Flash-Schutz („Sanft“) begrenzt Helligkeitssprünge.
- **Beat-Clock:** Die Phase ist an echte Kicks gelockt; `½-Beat-Flip`
  korrigiert eine halbe Beat Verschiebung. Sub-Beat-Trigger (1/16, 1/32
  über „Reaktionen pro Beat“) laufen nur bei BPM-Confidence ≥0,7 oder
  festem Tempo.
- **Sync-Offset:** `visualOffsetMs` (Vorzeichen!) verzögert oder zieht
  Features, Events und Holds gemeinsam vor/zurück — Ausgleich für
  Bluetooth-/TV-Latenz.
- **Debug-Overlay** (Einstellungen `F1` → Karaoke-Visuals → `visualSyncDebug`):
  Quelle/Samplerate/RMS/Peak/CLIP, BPM + Confidence, Song-State, Offset,
  Trigger-LEDs (`KICK`, `SNARE`, `HAT`, `BASS-HOLD`, `LEAD-HOLD`, `BAR-1`),
  Schnell-Buttons `−20/+20 ms`, `½-Beat-Flip` und Signal-Isolation
  (`Alles`, `Nur Kick`, `Nur Sustain`, `Nur Beat-Grid`). Die Isolation
  wirkt nur auf die gerenderte Szene, nie auf Erkennung/Clock.
- **Szenen & Stile:** Modi `auto/fractal/figures/mix/illuminati/mlg`; Formationen (Bühne,
  Orbit, Schwerelosigkeit, Spiegel-Duo, Screensaver/Perimeter/Flyby);
  Profile `balanced` (sanft) und `concert` (Techno, flashy);
  Farbquellen Albumcover oder Preset-Palettes; eigene Figuren-Bilder sind
  per Drag & Drop importierbar. Als Standard-Figuren sind die animierten
  „Animals“-GIFs mitgeliefert: Beim ersten Start werden sie in eine leere
  Figurenbibliothek übernommen (Collection „Animals“, danach wie eigene
  Figuren verwaltbar – deaktivieren, anpassen oder löschen inklusive). Einstellungen für Intensität, Tempo,
  Empfindlichkeit, Punch, Band-Gains (Bass/Mitten/Höhen), Beam/Jump/Hold-
  Stärke, Reaktionen pro Beat (0,25–4), festes BPM (80–160) und
  „Ruhige Bewegung“ (wie `prefers-reduced-motion`, Standard: System) —
  plus Ein-Klick-„Empfohlenes Beat-Preset“ zum Wiederherstellen bewährter Werte. Illuminati (Synthwave-Szene: die grüne Meme-Pyramide als Hauptobjekt vor gestreifter Sonne, Neon-Gitterboden und Sternenhimmel) und MLG (das Trickshot-Video selbst als stummer Loop im Vollbild, mit Beat-Punch, Spiegel-Segmenten und Drop-Zoom; das Video ist Fremdmaterial — vor öffentlicher Weiterverbreitung die Rechte prüfen) laufen als eigene Einzelscreens und sind auch Teil der Auto-Rotation; im Auto-Modus lässt sich per F1 → „Auto-Szenen“ jede Szene einzeln ein- und ausschalten (mindestens eine bleibt aktiv). Dazu kommen 13 weitere Szenen: Moiré-Interferenz, Droste-Cover-Zoom, Gravitationslinse, Liquid-Chrome-Metaballs, Rorschach-Tinte, Gray-Scott-Reaktion-Diffusion, XY-Oszilloskop (Mono-Phasen-Lissajous), Rutt-Etra-Liniengebirge, Halftone-Pop-Art, Slit-Scan-Zeitverzerrung, Cover-Kachel-Welle, FFT-Terrain-Überflug und Typo-Echo (Riesenwort aus der aktuellen Zeile). Alle lesen nur den zentralen FrameAudioState, laufen lazy nur bei Aktivierung (max. 2 Szenen im Crossfade) und geben beim Verlassen sämtliche GPU-Ressourcen frei; schwere Simulationen laufen mit reduzierter interner Auflösung. Optional lassen sich in den Einstellungen ein Typo-Echo-Overlay (mit Deckkraft) und ein Halftone-Post-Pass (mit Stärke, nur für interne Visuals/Cover) über andere Szenen legen. Die Auto-Regie sorgt für Kontrast zwischen den Stil-Kategorien und respektiert die getaggelten Szenen.
- **Qualität:** Render-Auflösung `auto` senkt bei niedrigen FPS
  automatisch ab; zusätzlich begrenzt **Ziel-Bildrate**
  (`visualTargetFps`, F1 → Karaoke-Visuals: Anzeige-Takt / 60 / 30) die
  gerenderte FPS – auf Hochrate-Displays (120 Hz) halbiert 60 FPS die
  GPU-Last, 30 FPS nochmals. Capture, FFT und Display-Sperre laufen nur,
  solange das Fenster sichtbar ist (minimiertes Fenster gibt die CPU
  zurück und lässt den Laptop einschlafen).

## Audio-Hub

Ein Audio-Signal (Spotify/Soloist bzw. der System-Standardausgang) wird auf
**alle aktivierten Ausgänge gleichzeitig und synchron** ausgegeben —
verdrahtete Ausgänge (USB, HDMI, Onboard) ebenso wie Bluetooth-Lautsprecher.

- **Master-Senke:** Die App legt eine virtuelle Senke `UltimateMaster` an.
  Pro aktiviertem Ausgang kopiert ein `pw-loopback` den Master-Monitor dorthin.
- **Delay-Kompensation:** Der langsamste Ausgang (typischerweise Bluetooth,
  ~150–300 ms; unbe­kannte Bluetooth-Senken starten mit einer Schätzung von
  220 ms) gibt das Tempo vor; alle schnelleren Ausgänge werden um die
  Differenz verzögert, damit im Raum alles synchron klingt. Latenzen lassen
  sich pro Gerät im `H`-Panel oder per CLI feinjustieren (0–5000 ms).
- **Bedienung im TV-Client:** Taste `H` öffnet das Audio-Hub-Panel
  (Start/Stopp, Ausgänge an/aus, Latenz pro Gerät, „Als Standard-Ausgang nutzen“).
- **Solo-CLI:** `npm run hub -- doctor|start|stop|status|enable|disable|delay|default`
  nutzt denselben Code (`hub/controller.js`); die App übergibt nur andere Pfade.

```bash
npm run hub -- doctor                    # System-Inventar: PipeWire, Senken/Quellen, Bluetooth
npm run hub -- start                     # Master-Senke + synchronisierte Loopbacks starten
npm run hub -- status                    # Zustand und Delay-Kompensation pro Ausgang
npm run hub -- disable <sink-name>       # Ausgang abschalten (Rest startet automatisch neu)
npm run hub -- delay <sink-name> 180     # Inhärente Latenz des Ausgangs in ms setzen
npm run hub -- default on                # System-Standardausgang über UltimateMaster routen
npm run hub -- stop                      # alles stoppen, Master-Senke entfernen
```

## Sonos

Sonos-Speaker lassen sich **lokal per UPnP** steuern — dieselbe Schnittstelle,
die auch die offizielle Sonos-App nutzt (SSDP-Discovery auf UDP 1900,
SOAP-Aktionen auf TCP 1400). Kein Sonos-Cloud-Login nötig. Die Steuerung
läuft in `hub/sonos.js` (natives UPnP ohne neue Abhängigkeit) und funktioniert
auf **jeder Plattform**; nur das Streaming der Hub-Master-Musik auf die
Speaker braucht die PipeWire-Quelle und ist Linux vorbehalten.

**Ablauf:** Im Hub-Panel (`H`) Sonos-Sektion → „Geräte suchen“ → gewünschte
Geräte aktivieren → „Gruppe linken“ verbindet sie zu einer Sonos-Gruppe →
„Stream starten“ stellt die Master-Musik als HTTP-Stream bereit (ffmpeg
kodiert `UltimateMaster.monitor` live als MP3) und spielt sie auf dem
Gruppen-Koordinator ab; die Folgelautsprecher spielen Sonos-intern synchron
mit. Lautstärke lässt sich pro Gerät im Panel regeln.

**Voraussetzungen & Grenzen:**

- Speaker und Rechner im **selben Subnetz** (Discovery nutzt Multicast;
  bei getrennten VLANs ggf. die Gerät-IP im Panel manuell eintragen).
- **UPnP-Steuerung aktiviert**: In der Sonos-App unter *Account → Privacy &
  Security → UPnP* aktiviert sein — sonst antworten die Geräte mit Fehlern
  (403) und die Steuerung schlägt fehl.
- Der Stream ist ein HTTP-Live-Stream mit Netzwerkpufferung (Sekunden) —
  er ist **nicht** sample-genau mit den lokalen PipeWire-Ausgängen synchron;
  innerhalb der Sonos-Gruppe synchronisiert Sonos selbst.
- Spotify-Inhalte laufen weiterhin über Soloist auf dem Rechner; der
  Sonos-Stream transportiert das fertige Audiosignal (kein Cloud-URI-Play).

```bash
npm run hub -- sonos discover            # Speaker im LAN finden (SSDP)
npm run hub -- sonos add 192.168.1.50    # Speaker per IP hinzufügen
npm run hub -- sonos enable <gerät>      # Gerät für die Gruppe aktivieren
npm run hub -- sonos volume <gerät> 30   # Lautstärke setzen
npm run hub -- sonos group               # Aktivierte Geräte linken
npm run hub -- sonos stream-start        # Master-Musik auf die Gruppe spielen (Linux, Ctrl-C stoppt)
npm run hub -- sonos status              # Geräte, Volume, Gruppen anzeigen
```

Geräte-Cache (UUID, Name, IP) liegt machine-local in der Hub-Config
(`hub.config.json`, gitignored) — siehe
[Dateien & Umgebungsvariablen](#dateien--umgebungsvariablen).

## Skip-Schutz & Fade

- **Jam-Skip-Guard:** Externe Skips (z. B. jemand skippt im Jam) werden auf
  Wunsch automatisch zurückgerollt — ohne hörbaren Fehlstart des falschen
  Songs (stummes Rollback). In den Einstellungen abschaltbar.
- **Host-Skip:** Der autorisierte Sofort-Skip per Shortcut
  (Standard `Strg+Shift+N`, einstellbar) umgeht den Guard. Er lässt sich
  per **Host-PIN** schützen (PIN wird nur als Salt + scrypt-Hash lokal
  gespeichert, siehe Sicherheit); die Entsperrdauer ist einstellbar
  (Standard 30 min pro Session).
- **Auto-Fade:** Optionaler weicher Übergang zwischen Songs
  (Fade-out → nächster Song → Fade-in, Dauer Standard 4 s). Modi:
  `soft` (sanftes Aus-/Einblenden) und `dj` (langes Outro + harter Cut-in).

## Konfiguration, Dateien & Umgebungsvariablen

Alle Einstellungen werden in der App unter `F1` vorgenommen und lokal
gespeichert — nichts davon liegt im Repo:

| Datei | Ort | Inhalt |
| --- | --- | --- |
| `settings.json` | Electron-`userData` (Linux: `~/.config/partyfy-display/`) | Jam-Link, Soloist-URL, Display, Blur, Karaoke- und alle Visual-Optionen, Fade/Host-Skip |
| Soloist-API-Key | `~/.local/share/soloist/credentials/api_key` (Rechte `600`) | Soloist-Credential, gesetzt per `soloist setup-api-key` oder App-`F1` |
| `host-pin.json` | Electron-`userData` | nur Salt + scrypt-Hash der Host-PIN |
| `lyrics-cache.json` | Electron-`userData` | Lyrics-Cache (30 Tage positiv, 24 h negativ) und gepinnte Kandidaten |
| `play-history.json` | Electron-`userData` | Play-History mit Herkunft und Skip-Erkennung |
| `hub.config.json` / `.hub-state.json` | App: Electron-`userData`; CLI: `$XDG_CONFIG_HOME/ultimate-spotify/` bzw. `$XDG_STATE_HOME/ultimate-spotify/` | Sink-Geräte-IDs + Latenzen, laufende Loopback-PIDs. Das Schema zeigt `hub.config.example.json`. |

Umgebungsvariablen des Main-Prozesses (Platzhalter-Vorlage: `.env.example` —
die App lädt keine `.env`-Datei automatisch, Werte z. B. per `export` oder
systemd setzen):

| Variable | Wirkung |
| --- | --- |
| `MUSIXMATCH_API_KEY` (oder `MUSIXMATCH_TOKEN`) | Musixmatch-Provider aktivieren |
| `GENIUS_ACCESS_TOKEN` (oder `GENIUS_API_TOKEN`) | Genius-Plain-Fallback aktivieren |
| `PARTYFY_LYRICS_DISABLE` | Provider deaktivieren (kommagetrennt) |
| `PARTYFY_LYRICS_ENABLE_ONLY` | Nur diese Provider erlauben (kommagetrennt) |
| `PARTYFY_LYRICS_TIMEOUT_MS` | Timeout pro Provider in ms (500–30000, Default 4500) |
| `PARTYFY_NO_AUTOBUILD=1` | Auto-Rebuild im Startskript abschalten |
| `SOLOIST_DEVICE_NAME`, `SOLOIST_WS` | nur für `scripts/setup-soloist.sh` (Gerätename / WS-Adresse) |
| `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_DATA_HOME` | Standard-XDG-Pfade für Hub-CLI / Soloist-Ablage |

## Sicherheit & Privatsphäre

- Das Repository enthält **keine echten Secrets**: Keine API-Keys, Tokens
  oder Passwörter im Code — nur Umgebungsvariablen-*Namen* (siehe
  `.env.example`). Alle Zugangsdaten entstehen lokal auf der Maschine
  (Tabelle oben) und sind per `.gitignore` vom Commit ausgeschlossen.
- **Soloist-API-Key:** Wird nie im Repo gespeichert (Datei mit `600` unter
  `~/.local/share/soloist/credentials/`). Falls ein Key jemals geteilt
  wurde, im Spotify-for-Developers-Dashboard widerrufen und neu erzeugen —
  Löschen aus Git allein reicht nicht, weil die Historie den Wert behält.
  GitHub-Secret-Scanning mit Push Protection für das Repository aktiviert lassen.
- **Host-PIN:** Es wird nur ein Salt + scrypt-Hash (`host-pin.json`)
  gespeichert, nie die PIN selbst; Vergleich per `timingSafeEqual`.
- **Renderer-Sandboxing:** `contextIsolation: true`, `nodeIntegration: false`,
  schmale Preload-Bridge, Navigation und neue Fenster werden blockiert.
- **Audio-Daten:** Die Visual-Analyse liest den Monitor der Standard-Senke
  lokal im Main-Prozess (FFT). Audio wird nicht aufgezeichnet oder
  hochgeladen; nach außen gehen nur die für Lyrics/Cover nötigen
  Provider-Anfragen (Titel/Artist/Dauer) sowie der Soloist-WebSocket (lokal).
- Details und Meldeweg für Schwachstellen: [SECURITY.md](SECURITY.md).

## Entwicklung

```bash
npm install
npm run dev          # Vite-Hot-Reload + Electron (Fenster-Variante)
npm run build        # produktiver Build nach out/
npm run typecheck    # tsc --noEmit
npm test             # alle Tests (test/ + hub/test/)
npm run test:hub     # nur Audio-Hub-Tests
npm run app          # Display als installierte App starten (Auto-Build)
npm run hub -- doctor
```

Die Tests (`node --test`, TypeScript wird direkt importiert) decken u. a.
ab: Lyrics-Parser/Normalisierung/Scoring/Orchestrierung und Provider,
Audio-FFT und Onset-Engine (Kick/Snare/Hat, Auto-Gain, BPM-Confidence,
Offsets, Refractories), Sustain-Holds, Formationen/Auto-Director, Fade,
SkipGuard, Play-History und den Hub-Kern (Delay-Kompensation,
Sink-Parsing). Stand: **176 Tests, alle grün**.

Projektstruktur:

```text
src/main/            Main-Prozess: Fenster, Settings, IPC, Soloist-Bridge,
                     fade.ts (Song-Fades), skipGuard.ts, visualizer.ts (FFT),
                     lyrics.ts + lyrics/ (Provider, http, cache, scoring,
                     lrcParser, normalize, orchestrator)
src/preload/         IPC-Bridge (contextIsolation, kein Node im Renderer)
src/renderer/        React + Framer Motion
  src/screens/       NowPlaying, IdleJam, SettingsOverlay, Pairing, SoloistOffline
  src/components/    KaraokeOverlay, HubOverlay, QrPanel, SpotifyShell, HostPinModal, Visualizer
  src/hooks/         usePartyfy, useLyrics, usePosition, useCoverPalette, …
  src/visuals/       audioEngine, VisualStage, fractalScene, spriteArena,
                     FigureManager, autoDirector, palette, physics, config
  src/mock.ts        Demo-Tracks (fiktiv) für den Demo-Modus
src/shared/types.ts  Gemeinsame Typen (Settings, Frames, BridgeState)
hub/                 Audio-Hub: controller.js, pipewire.js, config.js, cli.js
scripts/             install.sh · setup-soloist.sh · start-display.sh
contrib/             soloist.service · ultimate-spotify.desktop (Vorlagen)
test/ · hub/test/    Node-Test-Suiten
```

## Fehlerbehebung

| Problem | Vorgehen |
| --- | --- |
| **„Soloist offline“ / kein Gerät in Spotify** | `systemctl --user status soloist.service`, `journalctl --user -u soloist -n 50`. Läuft der Dienst? WebSocket auf `127.0.0.1:9090` erreichbar (`ss -tlnp \| grep 9090`)? In Spotify **Party Screen** als Ausgabe wählen. Läuft der Build ab (90 Tage), `bash scripts/setup-soloist.sh --force` ausführen. **Windows:** In F1 API-Key hinterlegen und „Soloist neu starten“ drücken (lädt den offiziellen Build nach `%LOCALAPPDATA%\soloist`, nach 90 Tagen einfach erneut neu starten) – oder eine WSL2-/Remote-Adresse `ws://<host>:9090` in F1 eintragen. |
| **Windows: SmartScreen / „unbekannter Herausgeber“** | Build ist unsigniert: „Weitere Informationen“ → „Trotzdem ausführen“ (oder EXE-Eigenschaften → „Zulassen“). Kein Defekt der Datei. |
| **Visuals reagieren nicht / „QUIET“** | Debug-Overlay aktivieren (`F1` → Karaoke-Visuals → Sync-Debug): Kommt Audio an (RMS/Peak, Quelle `LIVE`)? Liegt der Monitor-Pegel nur sehr niedrig, greift der Auto-Gain — dann ggf. Sink-Lautstärke erhöhen. `CLIP` bedeutet Übersteuerung am Eingang (leiser stellen). Ohne Live-Frames läuft nur der Ambient-Fallback. |
| **Nur Kick, keine Snare/Hat** | Debug-LEDs `SNARE`/`HAT` im Overlay prüfen. Snare/Hat brauchen echte Transienten (siehe [Audio-Analyse](#karaoke-visuals--audio-analyse)); leise oder stark komprimierte Quellen zeigen weniger. Kein „Nur Beat-Grid“-Filter aktiv? |
| **Texte falsch oder fehlen** | Karaoke öffnen → „Erneut suchen“ (umgeht Cache). Passt der falsche Kandidat, manuell pinnen (Kandidaten existieren per IPC/API). Dauerhaft versetzt? Lyrics-Offset per `,`/`.` bzw. pro-Track-Offset. Provider-Ausfälle isoliert die Pipeline; Keys für Musixmatch/Genius sind optional (`.env.example`). |
| **Audio-Hub: ein Ausgang stumm oder asynchron** | `npm run hub -- doctor` (Sinks/Bluetooth sichtbar?), `status` (Ausgang aktiviert? läuft Loopback?). Latenz pro Gerät mit `delay` kalibrieren (Bluetooth typischerweise ~180–280 ms). „Als Standard nutzen“ nur aktivieren, wenn Soloist/Spotify über `UltimateMaster` spielen sollen. |
| **Falscher Bildschirm / kein Vollbild** | `--display=<index>` beim Start oder Display in `F1` wählen; `F11` schaltet Vollbild um. Im Fenstermodus Rahmen beachten. |
| **App startet nicht nach `git pull`** | Das Startskript baut selbsttätig neu; alternativ `npm install && npm run build`. Oder mit `--no-build` bewusst den alten Build weiterverwenden. |
| **Lyrics/Visuals bei langsamem Netz** | Provider-Timeouts sind einzeln gedeckelt (Standard 4,5 s, per `PARTYFY_LYRICS_TIMEOUT_MS` einstellbar); Tier-1 läuft parallel mit Early-Exit. |

## Grenzen & Roadmap

- **Plattform:** Linux (PipeWire/PulseAudio) ist die Referenzplattform
  (Audio-Hub, Fade), Builds für x64 **und arm64**. Der Windows-10/11-Build (x64) ist nativ lauffähig
  – Visualizer per WASAPI-Loopback, Soloist wird verwaltet installiert –
  mit den in der Windows-Matrix oben genannten Einschränkungen
  (kein Audio-Hub, kein Fade). macOS (x64 + arm64, unsigniert) bleibt
  Demo/Anzeige. ChromeOS läuft über den Linux-Container (Crostini) mit
  den arm64/x64-`.deb`-Builds — Anzeige, Karaoke, Demo und
  Sonos-Steuerung funktionieren, PipeWire-Features degradieren ehrlich
  (siehe [ChromeOS](#chromeos-linux-containercrostini)).
- **Spotify Jam ohne API:** Es gibt keine offizielle Jam-API — der
  QR-Code nutzt den einmalig in den Einstellungen hinterlegten Share-Link.
- **Soloist-Builds laufen nach 90 Tagen ab** (Exit-Code 10); das
  Setup-Skript zeigt das Ablaufdatum an und aktualisiert auf Wunsch.
- **Lyrics-Abhängigkeit:** Verfügbarkeit/Qualität hängt von externen
  Providern und deren Nutzungsbedingungen ab; wortgenaue Daten gibt es
  nur, wenn der passende Kandidat gefunden wird.
- **Roadmap (geplant, nicht enthalten):** Phase 2 Bluetooth-Pairing-
  Verwaltung und Latenz-Kalibrierhilfen, Phase 4 optionale Zusatz-Eingänge
  (AUX/USB/BT-Quelle) und verteilte Ausgänge über mehrere Rechner
  (Netzwerk-Audio).

## Lizenz & Hinweise

Dieses Projekt steht unter der [MIT-Lizenz](LICENSE).

Ultimate Spotify ist ein privates Fan-/Party-Projekt und steht in **keiner
Verbindung zu Spotify AB**; „Spotify“, „Spotify Jam“ und „Soloist“ sind
Marken bzw. Programme der jeweiligen Anbieter. Songtexte und Coverbilder
gehören ihren Rechteinhabern; die Lyrics-Provider werden unter deren
jeweiligen Bedingungen genutzt. Nutzung auf eigene Verantwortung — bitte
die Nutzungsbedingungen der Drittanbieter (Spotify, Lyrics-Provider)
beachten.

Beiträge sind willkommen: Issues und Pull Requests auf GitHub, bitte
`npm test` und `npm run typecheck` vor dem Absenden laufen lassen.
