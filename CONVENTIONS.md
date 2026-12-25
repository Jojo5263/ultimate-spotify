# Projektübersicht: Ultimate Spotify (`partyfy-display`)

Cross-Platform Electron-Client & Party-Visualizer für Spotify mit audio-reaktiven Visualisierungen, synchronisierten Karaoke-Lyrics, Host-Controls auf Zweitbildschirmen, Vote-Skipping und Multi-Output-Audio-Routing (Linux, Windows, ChromeOS).

Das Projekt enthält neben der bestehenden Electron-App einen laufenden **Rust-Port im Ordner `native/`**, der die Funktionalität der Electron-App nativ in Rust nachbilden bzw. ablösen soll.

## Architektur & Struktur
- **Electron-App (Bestand / Referenz):** Aktuelle Haupt-UI, Visualizer-Szenen, Lyrics-Synchronisation, Host/Client-Steuerung und Audio-Routing. Dient als funktionale Referenz für das erwartete Verhalten beim Portieren.
- **`native/` (Rust-Port, `v0.1.0`):** Geplanter nativer Port der Electron-App in Rust.
  - Einstiegspunkt: `native/Cargo.toml`, `native/src/`
  - Baue & prüfe Änderungen im Rust-Port immer zuerst mit `cargo check` / `cargo test` in `native/`.

## Arbeitsregeln für Aider
- **Repo-Struktur respektieren:** Halte Änderungen minimal und gezielt im jeweiligen Teil (`native/` für den Rust-Port, Electron-App nur, wenn ausdrücklich angefragt). Keine unnötigen Refaktorierungen außerhalb des angefragten Bereichs.
- **Port-Prinzip beachten:** Wenn ein Feature in `native/` umgesetzt oder erweitert wird, orientiere dich am Verhalten und der Logik der bestehenden Electron-App, statt Anforderungen neu zu erfinden. Abweichungen nur nach Rücksprache bzw. wenn explizit gewünscht.
- **Rust-Konventionen (`native/`):**
  - Idiomatisches Rust mit klarem Error-Handling (`Result`/`Option`, keine unnötigen `unwrap()` in produktivem Code).
  - Keine neuen Crates hinzufügen, außer wenn es zwingend nötig ist und vorher kurz begründet wird.
  - Nach Edits in `native/` kurz angeben, ob `cargo check` oder `cargo test` laufen soll.
- **Kommunikation & Edits:**
  - Erst kurz planen (Architect-Modus), dann gezielt nur die betroffenen Dateien ändern.
  - Beim Portieren bestehende Verhalten, Formate und Konfigurationen der Electron-App berücksichtigen und nicht stillschweigend brechen.
