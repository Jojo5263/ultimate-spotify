# Ultimate Spotify — native (Slint/Rust)

> **Archiviert (Dezember 2026):** Diese Fassung wird nicht mehr
> weiterentwickelt. Die aktive App ist die Electron-Fassung im Repo-Root.
> Siehe [`../README.md`](../README.md). Der folgende Text beschreibt den
> letzten Stand des aufgegebenen Rust-Ports.

Native Neufassung der Electron-App. Die Electron-Fassung im Repo-Root
bleibt unverändert funktionsfähig, bis die Rust-Fassung Parität erreicht.

## Stand (Slice 1)

- [x] Fenster/Kiosk, Now-Playing-Layout (Sidebar, Cover, Queue, Player-Bar)
- [x] Soloist-Bridge (WebSocket, Normalisierung, 5-s-Herzschlag, Reconnect)
      — Protokoll identisch zu `src/main/soloist.ts`
- [x] FFT-Visualizer: ffmpeg-PipeWire-Capture + rustfft, 2048/Hop 512,
      24 logarithmische Bänder (identische Formel wie TS-Original);
      Prozess wird bei deaktiviertem Visualizer beendet
- [x] Cover-Download + Skalierung (Hintergrund-Thread), Fortschritt
      interpoliert, Ziel-FPS-Gate (30/60/Anzeige) wie in der Electron-Fassung
- [x] Einstellungen (Soloist-URL, Jam-Link, Visualizer, Ziel-FPS) persistiert
- [x] Demo-Modus `--demo` (ohne Soloist), `--windowed`, `--settings`
- [x] 6 Unit-Tests (Settings, Soloist-Normalisierung, FFT)

## Stand (Slice 2: Karaoke & Lyrics)

- [x] Lyrics-Pipeline in Rust (`src/lyrics.rs`): LRCLIB (exakt + Suche) und
      AMLL (TTML wortgenau, Spotify-ID/Suche) parallel mit Early-Exit,
      lyrics.ovh-Plain-Fallback, Dauer-/Ähnlichkeits-Gates, JSON-Cache
      (positiv 30 d, negativ 24 h), „Erneut suchen“ umgeht den Cache
- [x] Parser: LRC (Mehrfach-Zeiten, Wort-Tags, Offset), Plain, AMLL-TTML
      (wortgenau, Übersetzungen raus) — 6 neue Unit-Tests (12 gesamt)
- [x] Karaoke-Overlay (`K`): vorgeblurter Cover-Hintergrund, vorherige/
      aktuelle/nächste Zeile mit wortgewichteter Füllung, Zeilenliste mit
      aktiver Zeile, Pausen-Zustand, Instrumental-/Nicht-gefunden-Anzeige
- [x] Lyrics-Versatz per `,`/`.` (±50 ms, Shift ±250 ms, `0` setzt zurück),
      persistiert als `lyricOffsetMs`; Abruf startet automatisch bei
      Trackwechsel, veraltete Ergebnisse werden verworfen
- [x] `--karaoke` startet direkt im Karaoke-Modus (Demo zeigt Fixture-Zeilen)

## Stand (Slice 3: Visuals & Idle)

- [x] Visual-Szenen als CPU-Renderer (`src/visuals.rs`, 480×270, rayon):
      Julia-Fraktal, Kaleidoskop, Wellen, Moiré und Droste-Cover-Zoom —
      Formeln aus den GLSL-Shadern portiert; Parameter aus den FFT-Bändern
      (Bass/Mitten/Höhen + Kick/Snare/Hat-Onsets mit Refractory)
- [x] Auto-Regie: Szenenwechsel alle 12 s mit 1,5-s-Crossfade; Modi in F1
      (Auto/Fraktal/Moiré/Droste/Aus) werden sofort übernommen + persistiert
- [x] Palette aus der dominanten Cover-Farbe; Droste sampled das Cover
- [x] Idle-Screen mit Jam-QR-Code (eigene Modul-Matrix-Rasterung, kein
      `image`-Feature nötig), wenn kein Track spielt und ein Jam-Link
      hinterlegt ist; „Zuletzt gespielt“ scrollt jetzt in der Sidebar
- [x] 5 neue Unit-Tests (17 gesamt)

## Stand (Slice 4: Audio-Hub & Sonos)

- [x] Audio-Hub in Rust (`src/hub.rs`): `UltimateMaster`-Senke per
      module-null-sink, `pw-loopback` pro aktiviertem Ausgang mit
      Delay-Kompensation (langsamster Ausgang gibt das Tempo vor),
      Start/Stop, An/Aus + Latenz pro Ausgang, „als Standard nutzen“,
      Doctor-Infos. Config/State-Dateien schema-identisch zur JS-Fassung
- [x] Sonos in Rust (`src/sonos.rs`): SSDP-Discovery, Gerätebeschreibung,
      SOAP (Play/Pause/Stop/Volume/Transport/JoinGroup), ZoneGroupTopology,
      Gruppen-Linking mit Koordinator-Wahl, Live-MP3-Streamserver
      (ffmpeg Pulse→MP3, Token-URL) inkl. „Hub-Musik auf Sonos spielen“
- [x] Hub-Panel (`H` oder Button): Ausgänge mit Latenz-±10-ms-Reglern,
      Sonos-Geräte mit An/Aus, Play/Pause, Volume ±5, Suche + IP-Add;
      Status wird im Hintergrund alle 3 s aufgefrischt (pactl/UPnP
      blockiert nie den UI-Thread)
- [x] `--hub` startet direkt mit geöffnetem Panel; 10 neue Unit-Tests
      (27 gesamt)
- [x] Responsive Layouts: Sidebar/Queue/Cover skalieren mit der
      Fenstergröße, Player-Bar-Progress ist explizit linksbündig
      (Slint zentriert Rectangle-Kinder ohne `x/y`), Karaoke-Zeilen
      bündig an einer Kante; Fenster startet mit 1600×900 bzw. per
      Fullscreen-Geometrie
- [x] UI im Spotify-Desktop-Stil nachgebaut (Vorlage: Electron-Screenshots):
      Shell mit 8-px-Padding auf Schwarz, Panels #121212/Radius 8,
      Sidebar mit Logo, Nav, Geräte-/Jam-Karten; Hero mit Cover links +
      Titel-Info rechts auf Cover-Gradient, Queue mit Dauern + JAM-Badges,
      Player-Bar mit weißen Controls/Fortschritt + Knob; Idle-Screen mit
      „Mach mit beim Jam.“ + QR-Karte; Karaoke als Volltext-Liste mit
      Füllstand; Hub-/Settings-Panels im Electron-Stil (Karten, Schalter,
      Pill-Buttons in Spotify-Grün)

## Nächste Slices (nach diesem Stand)

1. **Host-Deck** als zweites Fenster bzw. Overlay, Skip-Guard + Fade,
   Play-History
2. **Sichtbarkeits-/Power-Gating** wie in Electron Phase 1
   (Capture aus bei minimiertem Fenster)

## Bauen & starten

```bash
cd native
cargo test            # Unit-Tests
cargo build           # Debug (~17 s, wenn Abhängigkeiten gecacht sind;
                      #  Erst-Compilat aller Slint-Deps dauert einige Minuten)
cargo build --release # ohne LTO (schnell genug, siehe Cargo.toml)
./target/debug/ultimate-spotify-native --demo --windowed
./target/debug/ultimate-spotify-native            # Vollbild, Soloist ws://127.0.0.1:9090
```

Einstellungen: `~/.config/ultimate-spotify-native/settings.json`
(`XDG_CONFIG_HOME` wird respektiert), Feldnamen wie in der Electron-Fassung.
