mod hub;
mod lyrics;
mod settings;
mod soloist;
mod sonos;
mod visualizer;
mod visuals;

use lyrics::{LyricsQuery, LyricsState, LyricsStatus};
use settings::AppSettings;
use soloist::{BridgeState, CommandQueue, QueueEntry, SharedState, TrackInfo};
use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

slint::include_modules!();

fn fmt_time(ms: i64) -> String {
    let total = (ms.max(0) / 1000) as u64;
    format!("{}:{:02}", total / 60, total % 60)
}

fn queue_rows(entries: &[QueueEntry]) -> Vec<QueueRow> {
    entries
        .iter()
        .map(|e| QueueRow {
            title: e.track.name.clone().into(),
            artist: e.track.artists.join(", ").into(),
            source: e.source.clone().into(),
            duration_label: e
                .track
                .duration_ms
                .map(|d| fmt_time(d as i64))
                .unwrap_or_default()
                .into(),
        })
        .collect()
}

fn queue_signature(entries: &[QueueEntry]) -> String {
    entries
        .iter()
        .map(|e| format!("{}|{:?}", e.track.uri, e.source))
        .collect::<Vec<_>>()
        .join(";")
}

/// Cover-Bild in einem Hintergrund-Thread laden + auf ≤640 px skalieren.
/// Ergebnis als rohe RGBA-Daten ablegen (der UI-Thread baut daraus das
/// Slint-Bild – `slint::Image` selbst ist nicht `Send`). Zusätzlich wird
/// eine kleine, vorgeblurte Variante für den Karaoke-Hintergrund erzeugt
/// (128×72 statt Vollbild-CSS-Blur – wie in der Electron-Fassung).
fn spawn_cover_fetch(
    url: String,
    sink: Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>,
    bg_sink: Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>,
    pixels_sink: visuals::SharedCover,
    color_sink: visuals::SharedCoverColor,
) {
    std::thread::spawn(move || {
        let Ok(resp) = ureq::get(&url).call() else { return };
        let mut body = resp.into_body();
        let mut bytes = Vec::new();
        use std::io::Read;
        if body.as_reader().read_to_end(&mut bytes).is_err() {
            return;
        }
        let Ok(img) = image::load_from_memory(&bytes) else { return };
        let thumb = img.thumbnail(640, 640).to_rgba8();
        let (w, h) = (thumb.width(), thumb.height());
        let raw = thumb.as_raw().to_vec();
        if let Ok(mut g) = sink.lock() {
            *g = Some((w, h, raw.clone()));
        }
        // Droste-Szene + dominante Farbe für die Visual-Palette liefern.
        if let Ok(mut g) = pixels_sink.lock() {
            *g = Some((w, h, raw.clone()));
        }
        {
            let mut acc = [0u64; 3];
            let mut n = 0u64;
            for px in raw.chunks(4).step_by(17) {
                if px.len() == 4 && px[3] > 10 {
                    acc[0] += px[0] as u64;
                    acc[1] += px[1] as u64;
                    acc[2] += px[2] as u64;
                    n += 1;
                }
            }
            if n > 0 {
                if let Ok(mut g) = color_sink.lock() {
                    *g = [
                        acc[0] as f32 / n as f32 / 255.0,
                        acc[1] as f32 / n as f32 / 255.0,
                        acc[2] as f32 / n as f32 / 255.0,
                    ];
                }
            }
        }
        // Karaoke-Hintergrund: klein vorblurren, wird auf Bildschirmgröße gestreckt.
        let small = img.thumbnail(160, 90).blur(2.5).thumbnail(128, 72).to_rgba8();
        let (bw, bh) = (small.width(), small.height());
        let braw = small.as_raw().to_vec();
        if let Ok(mut g) = bg_sink.lock() {
            *g = Some((bw, bh, braw));
        }
    });
}

/// Jam-QR-Code im Hintergrund erzeugen (schwarz auf weiß, 512²).
fn spawn_qr(url: String, sink: Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>) {
    if url.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        use qrcode::QrCode;
        let Ok(code) = QrCode::new(url.as_bytes()) else { return };
        // Modul-Matrix selbst zu RGBA rendern (512², 4 Module Ruhezone).
        let modules = code.width();
        let values = code.to_vec();
        let quiet = 4usize;
        let total = modules + quiet * 2;
        let size = 512u32;
        let scale = (size as usize / total).max(1);
        let dim = (total * scale) as u32;
        let mut raw = vec![255u8; (dim * dim * 4) as usize];
        for my in 0..modules {
            for mx in 0..modules {
                if values[my * modules + mx] {
                    let x0 = (mx + quiet) * scale;
                    let y0 = (my + quiet) * scale;
                    for dy in 0..scale {
                        for dx in 0..scale {
                            let idx = (((y0 + dy) * dim as usize + (x0 + dx)) * 4) as usize;
                            raw[idx] = 0;
                            raw[idx + 1] = 0;
                            raw[idx + 2] = 0;
                            raw[idx + 3] = 255;
                        }
                    }
                }
            }
        }
        if let Ok(mut g) = sink.lock() {
            *g = Some((dim, dim, raw));
        }
    });
}

/// Gemeinsamer Stand von Hub- und Sonos-Status für die UI (Version zählt
/// jede Aktualisierung, damit der UI-Timer nur bei Änderungen setzt).
struct HubSnapshot {
    hub: Option<hub::HubStatus>,
    sonos_devices: Vec<sonos::SonosDeviceStatus>,
    stream_running: bool,
    version: u64,
}

type SharedHubSnapshot = Arc<Mutex<HubSnapshot>>;
type SharedStreamServer = Arc<Mutex<Option<sonos::SonosStreamServer>>>;

fn refresh_hub_snapshot(snap: &SharedHubSnapshot, stream: &SharedStreamServer) {
    let h = hub::get_status();
    let s = sonos::get_status();
    let running = stream.lock().map(|g| g.is_some()).unwrap_or(false);
    if let Ok(mut g) = snap.lock() {
        g.hub = Some(h);
        g.sonos_devices = s.devices;
        g.stream_running = running;
        g.version += 1;
    }
}

/// Blocking Hub-/Sonos-Aktion im Hintergrund ausführen, danach Status
/// auffrischen. `busy` verhindert überlappende (potenziell langsame)
/// Netzwerk-/pactl-Aufrufe.
fn spawn_hub_op<F>(
    busy: Arc<AtomicBool>,
    snap: SharedHubSnapshot,
    stream: SharedStreamServer,
    op: F,
) where
    F: FnOnce() + Send + 'static,
{
    if busy.swap(true, Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(move || {
        op();
        refresh_hub_snapshot(&snap, &stream);
        busy.store(false, Ordering::Relaxed);
    });
}

fn query_from_track(t: &TrackInfo) -> LyricsQuery {
    LyricsQuery {
        uri: t.uri.clone(),
        title: t.name.clone(),
        artists: t.artists.clone(),
        album: t.album.clone(),
        duration_ms: t.duration_ms.map(|d| d as i64),
    }
}

/// Lyrics-Abruf im Hintergrund starten; ersetzt den Zustand nur, wenn der
/// angefragte Track noch der aktuelle ist (keine veralteten Texte).
fn spawn_lyrics_fetch(query: LyricsQuery, force: bool, shared: Arc<Mutex<LyricsState>>) {
    let key = query.cache_key();
    {
        if let Ok(mut g) = shared.lock() {
            *g = LyricsState {
                key: key.clone(),
                status: LyricsStatus::Loading,
                lines: Vec::new(),
                source: String::new(),
                synced: false,
            };
        }
    }
    std::thread::spawn(move || {
        let result = lyrics::fetch_lyrics(&query, force);
        if let Ok(mut g) = shared.lock() {
            if g.key == key {
                *g = result;
            }
        }
    });
}

fn demo_lyrics_state() -> LyricsState {
    let texts = [
        "Midnight Neon, Stadt im Licht",
        "Wir tanzen durch die Nacht",
        "Kein Telefon, kein Termin",
        "Nur Bass und diese Stadt",
        "Lichter kreisen überm Dach",
        "Und der Himmel ist aus Samt",
    ];
    let lines: Vec<lyrics::LyricLine> = texts
        .iter()
        .enumerate()
        .map(|(i, t)| lyrics::LyricLine {
            start_ms: Some(i as i64 * 8_000),
            text: t.to_string(),
            words: t
                .split_whitespace()
                .enumerate()
                .map(|(j, w)| lyrics::LyricWord {
                    start_ms: i as i64 * 8_000 + j as i64 * 1_200,
                    text: w.to_string(),
                })
                .collect(),
        })
        .collect();
    let key = LyricsQuery {
        uri: "spotify:track:demo".to_string(),
        title: "Midnight Neon".to_string(),
        artists: vec!["Aurora Drive".to_string()],
        album: Some("Demo-Album".to_string()),
        duration_ms: Some(214_000),
    }
    .cache_key();
    LyricsState {
        key,
        status: LyricsStatus::Ready,
        lines,
        source: "demo".to_string(),
        synced: true,
    }
}

fn demo_state() -> BridgeState {
    let track = |uri: &str, name: &str, artist: &str, dur: u64| TrackInfo {
        uri: uri.to_string(),
        name: name.to_string(),
        artists: vec![artist.to_string()],
        album: Some("Demo-Album".to_string()),
        cover: None,
        duration_ms: Some(dur),
    };
    let mk = |name: &str, artist: &str, dur: u64| QueueEntry {
        uid: name.to_string(),
        source: "queue".to_string(),
        track: track(&format!("spotify:track:{name}"), name, artist, dur),
    };
    BridgeState {
        connected: true,
        logged_in: true,
        is_active: true,
        device_name: "Party Screen (Demo)".to_string(),
        playback: Some(soloist::Playback {
            status: "playing".to_string(),
            track: Some(track("spotify:track:demo", "Midnight Neon", "Aurora Drive", 214_000)),
            position_ms: 13_000,
            timestamp_ms: 0, // wird unten auf "jetzt" gesetzt
            speed: 1.0,
            volume: Some(0.8),
            is_active: Some(true),
        }),
        previous: vec![mk("Tanzfläche", "Synthese, Lio", 190_000)],
        upcoming: vec![
            mk("Bassline Fever", "Klangwerk, Mira Sol", 205_000),
            mk("Disco Fieber", "Nova & Schmidt", 198_000),
            mk("Rooftop Sunrise", "Elektra", 221_000),
        ],
        ..Default::default()
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let windowed = args.iter().any(|a| a == "--windowed");
    let demo = args.iter().any(|a| a == "--demo");

    let mut settings = AppSettings::load();
    let settings_shared = Arc::new(Mutex::new(settings.clone()));
    let target_fps = Arc::new(Mutex::new(settings.normalized_target_fps()));
    let viz_enabled = Arc::new(AtomicBool::new(settings.visualizerEnabled));

    // ── Gemeinsame Zustände ──────────────────────────────────────────────
    let bridge_state: SharedState = Arc::new(Mutex::new(if demo {
        let mut s = demo_state();
        if let Some(pb) = s.playback.as_mut() {
            pb.timestamp_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
        }
        s
    } else {
        BridgeState::default()
    }));
    let soloist_url = Arc::new(Mutex::new(settings.soloistUrl.clone()));
    let command_queue: CommandQueue = Arc::new(Mutex::new(VecDeque::new()));

    if !demo {
        let (s, u, c) = (
            bridge_state.clone(),
            soloist_url.clone(),
            command_queue.clone(),
        );
        std::thread::spawn(move || soloist::run_bridge(u, s, c));
    }

    let levels: visualizer::SharedLevels = Arc::new(Mutex::new([0f32; visualizer::BAND_COUNT]));
    if !demo && visualizer::capture_supported() {
        visualizer::spawn_capture(levels.clone(), viz_enabled.clone());
    }
    let pending_cover: Arc<Mutex<Option<(u32, u32, Vec<u8>)>>> = Arc::new(Mutex::new(None));
    let pending_karaoke_bg: Arc<Mutex<Option<(u32, u32, Vec<u8>)>>> = Arc::new(Mutex::new(None));
    let pending_qr: Arc<Mutex<Option<(u32, u32, Vec<u8>)>>> = Arc::new(Mutex::new(None));
    if !settings.jamUrl.is_empty() {
        spawn_qr(settings.jamUrl.clone(), pending_qr.clone());
    }
    let pending_visual: visuals::SharedFrame = Arc::new(Mutex::new(None));
    let visual_cover: visuals::SharedCover = Arc::new(Mutex::new(None));
    let visual_cover_color: visuals::SharedCoverColor =
        Arc::new(Mutex::new([0.12, 0.84, 0.38]));
    let visual_mode_str = Arc::new(Mutex::new(settings.visualMode.clone()));
    let visual_intensity = Arc::new(Mutex::new(settings.visualIntensity));
    let visuals_enabled = Arc::new(AtomicBool::new(settings.karaokeVisualsEnabled));
    visuals::spawn_renderer(
        Arc::new(AtomicBool::new(true)),
        demo,
        levels.clone(),
        visual_cover.clone(),
        visual_cover_color.clone(),
        pending_visual.clone(),
        visual_mode_str.clone(),
        visual_intensity.clone(),
        target_fps.clone(),
        visuals_enabled.clone(),
    );
    let lyrics_shared: Arc<Mutex<LyricsState>> = Arc::new(Mutex::new(if demo {
        demo_lyrics_state()
    } else {
        LyricsState::default()
    }));
    let hub_snapshot: SharedHubSnapshot = Arc::new(Mutex::new(HubSnapshot {
        hub: None,
        sonos_devices: Vec::new(),
        stream_running: false,
        version: 0,
    }));
    let hub_busy = Arc::new(AtomicBool::new(false));
    let sonos_stream: SharedStreamServer = Arc::new(Mutex::new(None));
    // Anfangsstand einmal im Hintergrund laden (pactl/UPnP kann dauern).
    spawn_hub_op(
        hub_busy.clone(),
        hub_snapshot.clone(),
        sonos_stream.clone(),
        || {},
    );

    // ── Fenster ──────────────────────────────────────────────────────────
    let ui = MainWindow::new().expect("Hauptfenster konnte nicht erstellt werden");
    ui.set_soloist_url(settings.soloistUrl.clone().into());
    ui.set_jam_url(settings.jamUrl.clone().into());
    ui.set_target_fps(settings.normalized_target_fps());
    ui.set_visualizer_enabled(settings.visualizerEnabled);
    ui.set_visual_mode(settings.visualMode.clone().into());
    if !windowed {
        // Keine feste 1920×1080-Größe vorgeben: Fullscreen übernimmt
        // die Größe des Ausgabegeräts (auf dem 1280×1024-Monitor wäre
        // ein 1920×1080-Fenster überstehend/abgeschnitten). Der Retry
        // im State-Timer stellt Fullscreen nach dem Mapping erneut
        // sicher, falls die WM den Aufruf vor dem Sichtbarwerden
        // ignoriert.
        ui.window().set_fullscreen(true);
    } else {
        ui.window()
            .set_size(slint::WindowSize::Logical(slint::LogicalSize::new(1600.0, 900.0)));
    }
    if args.iter().any(|a| a == "--settings") {
        ui.set_show_settings(true);
    }
    if args.iter().any(|a| a == "--karaoke") {
        ui.set_karaoke_open(true);
    }
    if args.iter().any(|a| a == "--hub") {
        ui.set_show_hub(true);
    }

    // Skip-Button → Soloist-Kommando einreihen.
    {
        let commands = command_queue.clone();
        ui.on_skip_next(move || {
            if let Ok(mut q) = commands.lock() {
                q.push_back(
                    serde_json::json!({ "type": "command", "command": "next" }).to_string(),
                );
            }
        });
    }
    {
        let commands = command_queue.clone();
        ui.on_prev_track(move || {
            if let Ok(mut q) = commands.lock() {
                q.push_back(
                    serde_json::json!({ "type": "command", "command": "prev" }).to_string(),
                );
            }
        });
    }
    {
        let commands = command_queue.clone();
        let state = bridge_state.clone();
        ui.on_toggle_play(move || {
            let playing = state
                .lock()
                .ok()
                .and_then(|s| s.playback.as_ref().map(|p| p.status == "playing"))
                .unwrap_or(false);
            let cmd = if playing { "pause" } else { "play" };
            if let Ok(mut q) = commands.lock() {
                q.push_back(serde_json::json!({ "type": "command", "command": cmd }).to_string());
            }
        });
    }
    // FPS-Auswahl im Overlay (wird beim Speichern persistiert).
    {
        let ui_weak = ui.as_weak();
        let fps = target_fps.clone();
        ui.on_set_target_fps(move |value| {
            if let Ok(mut g) = fps.lock() {
                *g = value;
            }
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_target_fps(value);
            }
        });
    }
    // Speichern: Datei + laufende Threads aktualisieren.
    {
        let ui_weak = ui.as_weak();
        let url = soloist_url.clone();
        let viz = viz_enabled.clone();
        let fps = target_fps.clone();
        let shared = settings_shared.clone();
        let mode_str = visual_mode_str.clone();
        let qr_sink = pending_qr.clone();
        ui.on_save_settings(move |soloist, jam, fps_value, enabled| {
            settings.soloistUrl = soloist.to_string();
            settings.jamUrl = jam.to_string();
            settings.visualTargetFps = fps_value;
            settings.visualizerEnabled = enabled;
            // Visual-Modus nicht mit dem (möglicherweise älteren) Snapshot überschreiben.
            if let Ok(m) = mode_str.lock() {
                settings.visualMode = m.clone();
            }
            settings.save();
            spawn_qr(jam.to_string(), qr_sink.clone());
            if let Ok(mut g) = shared.lock() {
                *g = settings.clone();
            }
            if let Ok(mut g) = url.lock() {
                *g = soloist.to_string();
            }
            viz.store(enabled, Ordering::Relaxed);
            if let Ok(mut g) = fps.lock() {
                *g = settings.normalized_target_fps();
            }
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_soloist_url(soloist);
                ui.set_jam_url(jam);
                ui.set_visualizer_enabled(enabled);
                ui.set_target_fps(settings.normalized_target_fps());
            }
        });
    }

    // Visual-Modus wechselt sofort (persistiert, Renderer-Thread folgt mit).
    {
        let ui_weak = ui.as_weak();
        let mode_str = visual_mode_str.clone();
        let shared = settings_shared.clone();
        ui.on_set_visual_mode(move |value| {
            if let Ok(mut g) = mode_str.lock() {
                *g = value.to_string();
            }
            if let Ok(mut g) = shared.lock() {
                g.visualMode = value.to_string();
                g.save();
            }
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_visual_mode(value);
            }
        });
    }

    // Karaoke: „Erneut suchen“ (Cache umgehen) + Lyrics-Versatz (,/.).
    {
        let state = bridge_state.clone();
        let lyrics = lyrics_shared.clone();
        ui.on_retry_lyrics(move || {
            if demo {
                return;
            }
            let track = state
                .lock()
                .ok()
                .and_then(|s| s.playback.as_ref().and_then(|p| p.track.clone()));
            if let Some(t) = track {
                spawn_lyrics_fetch(query_from_track(&t), true, lyrics.clone());
            }
        });
    }
    {
        let shared = settings_shared.clone();
        ui.on_lyric_offset_delta(move |delta| {
            if let Ok(mut g) = shared.lock() {
                let next = if delta == 0 {
                    0
                } else {
                    (g.lyricOffsetMs + delta as i64).clamp(-5000, 5000)
                };
                g.lyricOffsetMs = next;
                g.save();
            }
        });
    }

    // ── Audio-Hub & Sonos: Aktionen laufen im Hintergrund ────────────────
    {
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_hub_start(move || spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), || { let _ = hub::start(); }));
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_hub_stop(move || spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), hub::stop));
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_hub_toggle_sink(move |name: slint::SharedString, enabled: bool| {
            let name = name.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = hub::set_enabled(&name, enabled);
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_hub_set_delay(move |name: slint::SharedString, ms: i32| {
            let name = name.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = hub::set_delay(&name, ms as i64);
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_hub_use_default(move |on: bool| {
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = hub::set_default(on);
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_discover(move || spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), || { let _ = sonos::discover_and_store(); }));
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_add(move |addr: slint::SharedString| {
            let addr = addr.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = sonos::add_by_address(&addr);
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_toggle(move |uuid: slint::SharedString, enabled: bool| {
            let uuid = uuid.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = sonos::set_enabled(&uuid, enabled);
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_volume(move |uuid: slint::SharedString, volume: i32| {
            let uuid = uuid.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = sonos::set_volume(&uuid, volume);
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_play(move |uuid: slint::SharedString| {
            let uuid = uuid.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = sonos::play(Some(&uuid));
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_pause(move |uuid: slint::SharedString| {
            let uuid = uuid.to_string();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                let _ = sonos::pause(Some(&uuid));
            });
        });
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        ui.on_sonos_group(move || spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), || { let _ = sonos::group(); }));
        let snap_u = hub_snapshot.clone();
        let busy_u = hub_busy.clone();
        let stream_u = sonos_stream.clone();
        let bridge_for_title = bridge_state.clone();
        ui.on_sonos_stream_toggle(move |start_stream: bool| {
            let stream = stream_u.clone();
            let bridge_state = bridge_for_title.clone();
            spawn_hub_op(busy_u.clone(), snap_u.clone(), stream_u.clone(), move || {
                if start_stream {
                    if !hub::get_status().running {
                        let _ = hub::start();
                    }
                    let title = bridge_state
                        .lock()
                        .ok()
                        .and_then(|s| s.playback.as_ref().and_then(|p| p.track.as_ref().map(|t| t.name.clone())))
                        .unwrap_or_else(|| "Ultimate Spotify".to_string());
                    let mut guard = stream.lock().expect("stream lock");
                    if guard.is_none() {
                        match sonos::SonosStreamServer::start(hub::MASTER_SINK) {
                            Ok(server) => {
                                let target = sonos::first_enabled_address();
                                let ip = sonos::local_ip_toward(&target);
                                let url = server.url_for(&ip);
                                *guard = Some(server);
                                drop(guard);
                                let _ = sonos::play_stream(&url, &title);
                                return;
                            }
                            Err(_) => return,
                        }
                    }
                    drop(guard);
                } else {
                    let _ = sonos::stop(None);
                    if let Ok(mut g) = stream.lock() {
                        if let Some(mut server) = g.take() {
                            server.stop();
                        }
                    }
                }
            });
        });
    }

    // ── State-Timer (100 ms): Soloist-Zustand → Properties ───────────────
    let mut last_track_key = String::new();
    let mut last_prev_sig = String::new();
    let mut last_next_sig = String::new();
    let mut last_cover_url = String::new();
    let mut last_lyrics_sig = String::new();
    let mut last_lyric_idx: i64 = -999;
    let mut last_hub_version: u64 = 0;
    let mut hub_poll_counter: u32 = 0;
    let mut fullscreen_retry_done = windowed;
    let state_timer = slint::Timer::default();
    {
        let ui_weak = ui.as_weak();
        let state = bridge_state.clone();
        let cover_sink = pending_cover.clone();
        let karaoke_bg_sink = pending_karaoke_bg.clone();
        let lyrics = lyrics_shared.clone();
        let settings_for_lyrics = settings_shared.clone();
        let visual_sink = pending_visual.clone();
        let qr_sink = pending_qr.clone();
        let visual_cover_t = visual_cover.clone();
        let visual_color_t = visual_cover_color.clone();
        state_timer.start(
            slint::TimerMode::Repeated,
            Duration::from_millis(100),
            move || {
                let Some(ui) = ui_weak.upgrade() else { return };
                // Fullscreen nach dem ersten Mapping erneut anstoßen:
                // manche WMs ignorieren den Aufruf vor dem Sichtbarwerden.
                if !fullscreen_retry_done {
                    fullscreen_retry_done = true;
                    ui.window().set_fullscreen(true);
                }
                hub_poll_counter += 1;
                // Frisch geladenes Cover übernehmen (Bild im UI-Thread bauen).
                if let Ok(mut g) = cover_sink.lock() {
                    if let Some((w, h, raw)) = g.take() {
                        let mut buffer: slint::SharedPixelBuffer<slint::Rgba8Pixel> =
                            slint::SharedPixelBuffer::new(w, h);
                        buffer.make_mut_bytes().copy_from_slice(&raw);
                        ui.set_cover(slint::Image::from_rgba8(buffer));
                    }
                }
                if let Ok(mut g) = karaoke_bg_sink.lock() {
                    if let Some((w, h, raw)) = g.take() {
                        let mut buffer: slint::SharedPixelBuffer<slint::Rgba8Pixel> =
                            slint::SharedPixelBuffer::new(w, h);
                        buffer.make_mut_bytes().copy_from_slice(&raw);
                        ui.set_karaoke_bg(slint::Image::from_rgba8(buffer));
                    }
                }
                // Gerendertes Visual-Frame + Jam-QR übernehmen.
                if let Ok(mut g) = visual_sink.lock() {
                    if let Some((w, h, raw)) = g.take() {
                        let mut buffer: slint::SharedPixelBuffer<slint::Rgba8Pixel> =
                            slint::SharedPixelBuffer::new(w, h);
                        buffer.make_mut_bytes().copy_from_slice(&raw);
                        ui.set_visual_image(slint::Image::from_rgba8(buffer));
                    }
                }
                if let Ok(mut g) = qr_sink.lock() {
                    if let Some((w, h, raw)) = g.take() {
                        let mut buffer: slint::SharedPixelBuffer<slint::Rgba8Pixel> =
                            slint::SharedPixelBuffer::new(w, h);
                        buffer.make_mut_bytes().copy_from_slice(&raw);
                        ui.set_jam_qr(slint::Image::from_rgba8(buffer));
                    }
                }
                // Hub- & Sonos-Status in die UI übernehmen (nur bei neuer Version).
                hub_poll_counter += 1;
                if hub_poll_counter >= 30 {
                    hub_poll_counter = 0;
                    if ui.get_show_hub() {
                        spawn_hub_op(hub_busy.clone(), hub_snapshot.clone(), sonos_stream.clone(), || {});
                    }
                }
                if let Ok(hsnap) = hub_snapshot.lock() {
                    if hsnap.version != last_hub_version {
                        last_hub_version = hsnap.version;
                        if let Some(h) = &hsnap.hub {
                            ui.set_hub_running(h.running);
                            ui.set_hub_supported(h.supported);
                            let def_master = h.default_sink.as_deref() == Some(&h.master_sink);
                            ui.set_hub_default_is_master(def_master);
                            let status_text = if !h.supported {
                                h.unsupported_reason.clone().unwrap_or_default()
                            } else if h.running {
                                format!("Master-Senke „{}“ aktiv – Synchrone Ausgabe auf {} Ausgänge.", h.master_sink, h.outputs.iter().filter(|o| o.enabled && o.running).count())
                            } else {
                                format!("Audio-Hub bereit (Master-Senke „{}“).", h.master_sink)
                            };
                            ui.set_hub_status_label(status_text.into());
                            let rows: Vec<HubRow> = h.outputs.iter().map(|o| {
                                let low = o.name.to_lowercase();
                                let label = if low.contains("hdmi") {
                                    "HDMI-Ausgang"
                                } else if low.contains("bluez") {
                                    "Bluetooth"
                                } else if low.contains("usb") {
                                    "USB-Audio"
                                } else {
                                    "Audio-Ausgang"
                                };
                                let status_word = if o.enabled && o.compensation_ms == Some(0) {
                                    "Tempo"
                                } else {
                                    "—"
                                };
                                HubRow {
                                    name: o.name.clone().into(),
                                    label: label.into(),
                                    detail: o.name.clone().into(),
                                    status_word: status_word.into(),
                                    enabled: o.enabled,
                                    latency_ms: o.latency_ms as i32,
                                    running: o.running,
                                }
                            }).collect();
                            ui.set_hub_outputs(slint::ModelRc::new(slint::VecModel::from(rows)));
                        }
                        ui.set_sonos_stream_running(hsnap.stream_running);
                        let sdevs = &hsnap.sonos_devices;
                        let s_text = if sdevs.is_empty() {
                            "Keine Sonos-Geräte gefunden. Gleiches Subnetz wie der Speaker? UPnP in der Sonos-App aktiviert (Account → Privacy & Security)? Alternativ unten die IP-Adresse eintragen.".to_string()
                        } else {
                            format!("{} bekannte Sonos-Geräte im LAN", sdevs.len())
                        };
                        ui.set_sonos_status_label(s_text.into());
                        let s_rows: Vec<SonosRow> = sdevs.iter().map(|d| {
                            let state_str = d.state.clone().unwrap_or_else(|| "STOPPED".into());
                            let group_str = d.group_name.clone().unwrap_or_else(|| "Einzeln".into());
                            let detail = format!("{} · Vol: {}% · {}", state_str, d.volume.unwrap_or(0), group_str);
                            SonosRow {
                                uuid: d.uuid.clone().into(),
                                name: d.name.clone().into(),
                                detail: detail.into(),
                                enabled: d.enabled,
                                volume: d.volume.unwrap_or(0),
                            }
                        }).collect();
                        ui.set_sonos_devices(slint::ModelRc::new(slint::VecModel::from(s_rows)));
                    }
                }
                let snap = match state.lock() {
                    Ok(g) => g.clone(),
                    Err(_) => return,
                };
                let device = if snap.connected {
                    if snap.device_name.is_empty() {
                        "Party Screen".to_string()
                    } else {
                        snap.device_name.clone()
                    }
                } else {
                    "Soloist nicht verbunden".to_string()
                };
                ui.set_device_label(device.into());

                let status = snap
                    .playback
                    .as_ref()
                    .map(|p| p.status.clone())
                    .unwrap_or_else(|| snap.status_text().to_string());
                ui.set_status_label(status.into());

                let track = snap.playback.as_ref().and_then(|p| p.track.clone());
                let key = track
                    .as_ref()
                    .map(|t| t.uri.clone())
                    .unwrap_or_default();
                ui.set_has_track(track.is_some());
                ui.set_clock_label(chrono::Local::now().format("%H:%M").to_string().into());
                if key != last_track_key {
                    last_track_key = key;
                    if let Some(t) = &track {
                        ui.set_track_title(t.name.clone().into());
                        ui.set_track_artists(t.artists.join(", ").into());
                        ui.set_track_album(t.album.clone().unwrap_or_default().into());
                        // Songtext-Abruf für den neuen Track anstoßen.
                        if !demo {
                            spawn_lyrics_fetch(query_from_track(t), false, lyrics.clone());
                        }
                    }
                }
                let mut pos_est: i64 = 0;
                let mut dur_ms: i64 = 0;
                if let Some(pb) = &snap.playback {
                    let dur = pb.track.as_ref().and_then(|t| t.duration_ms).unwrap_or(0) as i64;
                    dur_ms = dur;
                    let pos = soloist::estimated_position_ms(&snap).min(if dur > 0 { dur } else { i64::MAX });
                    pos_est = pos;
                    let frac = if dur > 0 {
                        (pos as f32 / dur as f32).clamp(0.0, 1.0)
                    } else {
                        0.0
                    };
                    ui.set_position_frac(frac);
                    ui.set_position_label(fmt_time(pos).into());
                    ui.set_duration_label(fmt_time(dur).into());
                    ui.set_playing(pb.status == "playing");
                    if let Some(v) = pb.volume {
                        let frac = if v <= 1.0 { v } else { v / 100.0 };
                        ui.set_volume_frac(frac.clamp(0.0, 1.0) as f32);
                    }
                } else {
                    ui.set_position_frac(0.0);
                    ui.set_position_label("0:00".into());
                    ui.set_duration_label("0:00".into());
                    ui.set_playing(false);
                }
                // Cover nachladen (nur bei neuer URL)
                if let Some(url) = track.as_ref().and_then(|t| t.cover.clone()) {
                    if url != last_cover_url {
                        last_cover_url = url.clone();
                        spawn_cover_fetch(
                            url,
                            cover_sink.clone(),
                            karaoke_bg_sink.clone(),
                            visual_cover_t.clone(),
                            visual_color_t.clone(),
                        );
                    }
                }
                let prev_sig = queue_signature(&snap.previous);
                if prev_sig != last_prev_sig {
                    last_prev_sig = prev_sig;
                    ui.set_queue_previous(slint::ModelRc::new(slint::VecModel::from(
                        queue_rows(&snap.previous),
                    )));
                }
                let next_sig = queue_signature(&snap.upcoming);
                if next_sig != last_next_sig {
                    last_next_sig = next_sig;
                    ui.set_queue_upcoming(slint::ModelRc::new(slint::VecModel::from(
                        queue_rows(&snap.upcoming),
                    )));
                }

                // ── Karaoke: Lyrics-Zustand → Overlay-Properties ──────────
                let lyric_snap = match lyrics.lock() {
                    Ok(g) => g.clone(),
                    Err(_) => lyrics::LyricsState::default(),
                };
                ui.set_lyric_status(lyric_snap.status.label().into());
                ui.set_lyric_source(lyric_snap.source.clone().into());
                let lyric_sig = format!(
                    "{}|{}|{}",
                    lyric_snap.key,
                    lyric_snap.status.label(),
                    lyric_snap.lines.len()
                );
                if lyric_sig != last_lyrics_sig {
                    last_lyrics_sig = lyric_sig.clone();
                    last_lyric_idx = -999;
                }
                if lyric_snap.status == LyricsStatus::Ready && !lyric_snap.lines.is_empty() {
                    let offset = settings_for_lyrics
                        .lock()
                        .map(|g| g.lyricOffsetMs)
                        .unwrap_or(0);
                    let pos_for_lyrics = pos_est - offset;
                    let ends = lyrics::line_ends(&lyric_snap.lines, dur_ms);
                    let (idx, fill, pause) =
                        lyrics::current_line(&lyric_snap.lines, &ends, pos_for_lyrics);
                    ui.set_lyric_fill(fill);
                    ui.set_lyric_pause(pause);
                    ui.set_lyric_offset_label(format!("{:.2}s", offset as f32 / 1000.0).into());
                    ui.set_lyric_index_label(
                        match idx {
                            Some(i) => format!("Zeile {} / {}", i + 1, lyric_snap.lines.len()),
                            None => format!("Zeile – / {}", lyric_snap.lines.len()),
                        }
                        .into(),
                    );
                    let cur_text = idx
                        .map(|i| lyric_snap.lines[i].text.clone())
                        .unwrap_or_default();
                    ui.set_lyric_current(cur_text.into());
                    let prev_text = idx
                        .and_then(|i| if i > 0 { lyric_snap.lines.get(i - 1) } else { None })
                        .map(|l| l.text.clone())
                        .unwrap_or_default();
                    ui.set_lyric_prev(prev_text.into());
                    let next_text = idx
                        .and_then(|i| lyric_snap.lines.get(i + 1))
                        .map(|l| l.text.clone())
                        .unwrap_or_default();
                    ui.set_lyric_next(next_text.into());
                    let idx_key = idx.map(|i| i as i64).unwrap_or(-1);
                    if idx_key != last_lyric_idx {
                        last_lyric_idx = idx_key;
                        let rows: Vec<LyricRow> = lyric_snap
                            .lines
                            .iter()
                            .enumerate()
                            .map(|(i, l)| LyricRow {
                                text: l.text.clone().into(),
                                active: idx == Some(i),
                            })
                            .collect();
                        ui.set_lyric_lines(slint::ModelRc::new(slint::VecModel::from(rows)));
                    }
                } else {
                    ui.set_lyric_fill(0.0);
                    ui.set_lyric_pause(false);
                    ui.set_lyric_current("".into());
                    ui.set_lyric_prev("".into());
                    ui.set_lyric_next("".into());
                    if last_lyric_idx != -998 {
                        last_lyric_idx = -998;
                        ui.set_lyric_lines(slint::ModelRc::new(slint::VecModel::from(
                            Vec::<LyricRow>::new(),
                        )));
                    }
                }
            },
        );
    }

    // ── Visualizer-Timer: 16-ms-Takt, Ziel-FPS-Gate wie im Electron-Stage ─
    let viz_timer = slint::Timer::default();
    {
        let ui_weak = ui.as_weak();
        let levels = levels.clone();
        let fps = target_fps.clone();
        let viz = viz_enabled.clone();
        let started = Instant::now();
        let mut last_emit = Instant::now();
        viz_timer.start(
            slint::TimerMode::Repeated,
            Duration::from_millis(16),
            move || {
                let Some(ui) = ui_weak.upgrade() else { return };
                let target = fps.lock().map(|g| *g).unwrap_or(0);
                let min_interval = if target > 0 {
                    Duration::from_millis((1000.0 / target as f64) as u64)
                } else {
                    Duration::from_millis(0)
                };
                if last_emit.elapsed() < min_interval {
                    return;
                }
                last_emit = Instant::now();
                let values: Vec<f32> = if demo {
                    let t = started.elapsed().as_secs_f32();
                    (0..visualizer::BAND_COUNT)
                        .map(|i| {
                            let env = 0.45 + 0.35 * (t * 2.1 + i as f32 * 0.7).sin().max(0.0);
                            let beat = if (t * 2.0).fract() < 0.12 { 1.0 } else { 0.4 };
                            (env * beat).clamp(0.0, 1.0)
                        })
                        .collect()
                } else if viz.load(Ordering::Relaxed) {
                    levels.lock().map(|g| g.to_vec()).unwrap_or_default()
                } else {
                    vec![0.0; visualizer::BAND_COUNT]
                };
                ui.set_levels(slint::ModelRc::new(slint::VecModel::from(values)));
            },
        );
    }
    // Timer müssen bis zum Fenster-Ende am Leben bleiben.
    std::mem::forget(state_timer);
    std::mem::forget(viz_timer);

    ui.run().expect("Slint-Event-Loop beendet sich mit Fehler");
}

trait StatusText {
    fn status_text(&self) -> &str;
}

impl StatusText for BridgeState {
    fn status_text(&self) -> &str {
        if !self.connected {
            "Soloist offline – Verbindung wird gesucht …"
        } else if !self.logged_in {
            "Bitte in Spotify „Party Screen“ als Gerät auswählen."
        } else {
            "Bereit für den nächsten Song."
        }
    }
}
