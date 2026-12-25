# Archiv

## `native-rust/` — archiviert (Dezember 2026)

Die native Rust/Slint-Fassung (`native-rust/`, Crate `ultimate-spotify-native`)
wird **nicht mehr weiterentwickelt** und ist kein Teil der App mehr. Die aktive
und gepflegte Version ist die Electron-App im Repo-Root (`src/`).

Der Ordner bleibt nur als Referenz/Quellenschnappschuss im Repo: Stand sind die
Slices 1–4 (Now Playing, Soloist-Bridge, FFT-Visualizer, Karaoke/Lyrics, Visuals,
Idle/QR, Audio-Hub, Sonos) laut `native-rust/README.md`, inklusive der zuletzt
uncommitteten Änderungen und der Planungsnotiz `native-rust/tempBuildPlan`
(Slices C–F). Git-Historie des ursprünglichen `native/`-Ordners ist über
`git log --follow` nachvollziehbar.

Falls die Rust-Fassung je wiederbelebt werden soll:

```bash
cd archive/native-rust
cargo test
cargo build --release
./target/release/ultimate-spotify-native --demo --windowed
```

Details (Stand, Bauen, Einstellungen) stehen in `native-rust/README.md`.
Build-Artefakte (`archive/native-rust/target/`) sind gitignored und werden
nicht ins Repo aufgenommen.
