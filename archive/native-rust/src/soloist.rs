//! Soloist-Bridge: WebSocket zu `ws://127.0.0.1:9090`, gleiche
//! Kommando-/Event-Namen und Normalisierung wie `src/main/soloist.ts`.
//! Läuft in einem eigenen Thread und schreibt den normalisierten Zustand
//! in einen gemeinsam genutzten `BridgeState` (UI pollt ihn per Timer).

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Debug, Clone, Default)]
pub struct TrackInfo {
    pub uri: String,
    pub name: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub cover: Option<String>,
    pub duration_ms: Option<u64>,
    /// Datenbank-Tempo, falls vom Anbieter geliefert (Electron-Feld `bpm`).
    pub bpm: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct Playback {
    pub status: String, // idle | playing | paused | buffering
    pub track: Option<TrackInfo>,
    pub position_ms: i64,
    pub timestamp_ms: i64,
    pub speed: f64,
    pub volume: Option<f64>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct QueueEntry {
    pub uid: String,
    pub source: String,
    pub track: TrackInfo,
}

#[derive(Debug, Clone)]
pub struct BridgeState {
    pub connected: bool,
    pub error: Option<String>,
    pub logged_in: bool,
    pub is_active: bool,
    pub device_name: String,
    pub playback: Option<Playback>,
    pub previous: Vec<QueueEntry>,
    pub upcoming: Vec<QueueEntry>,
}

impl Default for BridgeState {
    fn default() -> Self {
        Self {
            connected: false,
            error: None,
            logged_in: false,
            is_active: false,
            device_name: String::new(),
            playback: None,
            previous: Vec::new(),
            upcoming: Vec::new(),
        }
    }
}

pub type SharedState = Arc<Mutex<BridgeState>>;
/// Ausgehende Kommandos (JSON-Strings), die UI→Thread einspeist (Skip etc.).
pub type CommandQueue = Arc<Mutex<VecDeque<String>>>;

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn str_field<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num_field(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

/// Port von `normalizeTrack` aus der TypeScript-Fassung.
pub fn normalize_track(entity: &Value) -> Option<TrackInfo> {
    if !entity.is_object() {
        return None;
    }
    let deco = entity.get("decorations").cloned().unwrap_or(Value::Null);
    let empty = Value::Object(Default::default());
    let deco = if deco.is_object() { &deco } else { &empty };
    let name = deco
        .get("identity")
        .and_then(|i| i.get("name"))
        .and_then(Value::as_str)
        .or_else(|| str_field(entity, "name"))
        .unwrap_or("Unbekannter Titel")
        .to_string();

    let mut artists = Vec::new();
    if let Some(creators) = deco.get("creators").and_then(Value::as_array) {
        for c in creators {
            let found = c
                .get("entity")
                .and_then(|e| e.get("decorations"))
                .and_then(|d| d.get("identity"))
                .and_then(|i| i.get("name"))
                .and_then(Value::as_str)
                .or_else(|| {
                    c.get("decorations")
                        .and_then(|d| d.get("identity"))
                        .and_then(|i| i.get("name"))
                        .and_then(Value::as_str)
                })
                .or_else(|| str_field(c, "name"))
                .or_else(|| c.get("entity").and_then(|e| str_field(e, "name")));
            if let Some(n) = found {
                if !n.is_empty() {
                    artists.push(n.to_string());
                }
            }
        }
    }

    let covers: Vec<Value> = deco
        .get("visual_identity")
        .and_then(|v| v.get("cover"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut cover: Option<String> = None;
    for size in ["xlarge", "large", "default", "small"] {
        if let Some(hit) = covers
            .iter()
            .find(|c| str_field(c, "size") == Some(size) && str_field(c, "url").is_some())
        {
            cover = str_field(hit, "url").map(str::to_string);
            break;
        }
    }
    if cover.is_none() {
        cover = covers
            .iter()
            .find_map(|c| str_field(c, "url"))
            .map(str::to_string);
    }

    let album = deco
        .get("parent")
        .and_then(|p| p.get("entity"))
        .and_then(|e| e.get("decorations"))
        .and_then(|d| d.get("identity"))
        .and_then(|i| i.get("name"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let duration_ms = deco
        .get("playback")
        .and_then(|p| p.get("duration_ms"))
        .and_then(Value::as_u64)
        .or_else(|| entity.get("duration_ms").and_then(Value::as_u64));

    let bpm = entity
        .get("bpm")
        .and_then(Value::as_f64)
        .filter(|b| *b >= 30.0 && *b <= 300.0);

    Some(TrackInfo {
        uri: str_field(entity, "uri").unwrap_or("").to_string(),
        name,
        artists,
        album,
        cover,
        duration_ms,
        bpm,
    })
}

fn normalize_queue_entry(entry: &Value) -> Option<QueueEntry> {
    let track = normalize_track(entry.get("item")?)?;
    Some(QueueEntry {
        uid: str_field(entry, "uid")
            .map(str::to_string)
            .unwrap_or_else(|| track.uri.clone()),
        source: str_field(entry, "source").unwrap_or("context").to_string(),
        track,
    })
}

fn normalize_queue(raw: &Value) -> (Vec<QueueEntry>, Vec<QueueEntry>) {
    let conv = |key: &str| -> Vec<QueueEntry> {
        raw.get(key)
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(normalize_queue_entry).collect())
            .unwrap_or_default()
    };
    (conv("previous"), conv("upcoming"))
}

fn normalize_status(v: Option<&str>) -> String {
    match v {
        Some("playing") | Some("paused") | Some("buffering") | Some("idle") => {
            v.unwrap().to_string()
        }
        _ => "idle".to_string(),
    }
}

fn normalize_playback(raw: &Value) -> Playback {
    let pos = raw.get("position").cloned().unwrap_or(Value::Null);
    let status = normalize_status(raw.get("status").and_then(Value::as_str));
    let reported_speed = num_field(&pos, "speed").map(|s| s.max(0.0));
    let speed = if status == "playing" {
        match reported_speed {
            Some(s) if s > 0.0 => s,
            _ => 1.0,
        }
    } else {
        0.0
    };
    Playback {
        status,
        track: raw.get("item").and_then(normalize_track),
        position_ms: num_field(&pos, "position_ms").map(|n| n as i64).unwrap_or(0),
        timestamp_ms: num_field(&pos, "timestamp_ms")
            .map(|n| n as i64)
            .unwrap_or_else(now_ms),
        speed,
        volume: num_field(raw, "volume"),
        is_active: raw.get("is_active").and_then(Value::as_bool),
    }
}

fn command(name: &str) -> String {
    json!({ "type": "command", "command": name }).to_string()
}

fn command_with(name: &str, extra: Value) -> String {
    let mut obj = json!({ "type": "command", "command": name });
    if let (Some(m), Value::Object(fields)) = (obj.as_object_mut(), extra) {
        for (k, v) in fields {
            m.insert(k, v);
        }
    }
    obj.to_string()
}

/// Thread-Schleife: verbinden, Herzschlag (5 s `get_state`, alle 20 s
/// `get_queue`), eingehende Nachrichten normalisieren, bei Abbruch mit
/// wachsendem Backoff (1 s → 8 s) neu verbinden – wie im TS-Original.
pub fn run_bridge(url: Arc<Mutex<String>>, state: SharedState, commands: CommandQueue) {
    let mut backoff_ms: u64 = 1000;
    loop {
        let url_snapshot = url.lock().map(|g| g.clone()).unwrap_or_default();
        match connect_once(&url_snapshot, &state, &commands) {
            Ok(()) => backoff_ms = 1000,
            Err(_) => {
                if let Ok(mut s) = state.lock() {
                    s.connected = false;
                    s.error = Some("Verbindung zu Soloist verloren".to_string());
                    s.logged_in = false;
                    s.is_active = false;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(backoff_ms));
        backoff_ms = (backoff_ms * 16 / 10).min(8000);
    }
}

fn connect_once(
    url: &str,
    state: &SharedState,
    commands: &CommandQueue,
) -> Result<(), Box<dyn std::error::Error>> {
    use tungstenite::{Message, WebSocket};
    let (mut socket, _): (WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>, _) =
        tungstenite::connect(url)?;
    // Read-Timeout auf dem zugrunde liegenden TCP-Stream (Plain-Variante),
    // damit die Schleife zwischen Herzschlag/Kommandos nicht blockiert.
    if let tungstenite::stream::MaybeTlsStream::Plain(tcp) = socket.get_mut() {
        let _ = tcp.set_read_timeout(Some(Duration::from_millis(200)));
    }
    {
        let mut s = state
            .lock()
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
        *s = BridgeState {
            connected: true,
            ..BridgeState::default()
        };
    }
    socket.send(Message::Text(command("get_auth_state").into()))?;
    socket.send(Message::Text(command("get_state").into()))?;
    socket.send(Message::Text(command_with("get_queue", json!({ "limit": 0 })).into()))?;

    let mut poll: u32 = 0;
    let mut last_heartbeat = std::time::Instant::now();
    loop {
        // UI-Kommandos (Skip …) zuerst abarbeiten.
        if let Ok(mut queue) = commands.lock() {
            while let Some(cmd) = queue.pop_front() {
                let _ = socket.send(Message::Text(cmd.into()));
            }
        }
        if last_heartbeat.elapsed() >= Duration::from_secs(5) {
            poll += 1;
            let _ = socket.send(Message::Text(command("get_state").into()));
            if poll % 4 == 0 {
                let _ = socket.send(Message::Text(command_with("get_queue", json!({ "limit": 0 })).into()));
            }
            last_heartbeat = std::time::Instant::now();
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                    handle_message(&msg, state, commands);
                }
            }
            Ok(Message::Ping(data)) => {
                let _ = socket.send(Message::Pong(data));
            }
            Ok(Message::Close(_)) => return Ok(()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                // Read-Timeout: einfach weiter (Herzschlag/Kommandos oben).
            }
            Err(e) => return Err(Box::new(e)),
        }
    }
}

fn handle_message(msg: &Value, state: &SharedState, commands: &CommandQueue) {
    let ty = str_field(msg, "type").unwrap_or("");
    let mut s = match state.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    match ty {
        "auth_state" => {
            let was_logged_in = s.logged_in;
            s.logged_in = msg.get("logged_in").and_then(Value::as_bool).unwrap_or(false);
            s.is_active = msg.get("is_active").and_then(Value::as_bool).unwrap_or(false);
            if let Some(name) = str_field(msg, "device_name") {
                s.device_name = name.to_string();
            }
            if s.logged_in && !was_logged_in {
                if let Ok(mut q) = commands.lock() {
                    q.push_back(command("get_state"));
                    q.push_back(command_with("get_queue", json!({ "limit": 0 })));
                }
            }
            if !s.logged_in {
                s.playback = None;
                s.previous.clear();
                s.upcoming.clear();
            }
        }
        "playback_state" => {
            let pb = normalize_playback(msg);
            if let Some(active) = msg.get("is_active").and_then(Value::as_bool) {
                s.is_active = active;
            }
            s.connected = true;
            s.playback = Some(pb);
        }
        "track_changed" => {
            if let Some(track) = msg.get("item").and_then(normalize_track) {
                let prev_status = s
                    .playback
                    .as_ref()
                    .map(|p| p.status.clone())
                    .unwrap_or_else(|| "playing".to_string());
                s.playback = Some(Playback {
                    status: prev_status.clone(),
                    track: Some(track),
                    position_ms: 0,
                    timestamp_ms: now_ms(),
                    speed: if prev_status == "paused" { 0.0 } else { 1.0 },
                    volume: s.playback.as_ref().and_then(|p| p.volume),
                    is_active: s.playback.as_ref().and_then(|p| p.is_active),
                });
                if let Ok(mut q) = commands.lock() {
                    q.push_back(command("get_state"));
                }
            }
        }
        "playback_changed" => {
            let status = normalize_status(msg.get("status").and_then(Value::as_str));
            if let Some(pb) = s.playback.as_mut() {
                pb.speed = if status == "playing" { 1.0 } else { 0.0 };
                pb.status = status;
                pb.timestamp_ms = now_ms();
            }
        }
        "position_sync" => {
            if let Some(pb) = s.playback.as_mut() {
                if let Some(pos) = msg.get("position") {
                    if let Some(p) = num_field(pos, "position_ms") {
                        pb.position_ms = p as i64;
                    }
                    if let Some(t) = num_field(pos, "timestamp_ms") {
                        pb.timestamp_ms = t as i64;
                    }
                    if pb.status == "playing" {
                        if let Some(sp) = num_field(pos, "speed") {
                            pb.speed = sp.max(0.0);
                        }
                    }
                }
            }
        }
        "queue_changed" => {
            let (prev, next) = normalize_queue(msg);
            s.previous = prev;
            s.upcoming = next;
        }
        "device_changed" => {
            s.is_active = msg.get("is_active").and_then(Value::as_bool).unwrap_or(false);
            if let Some(name) = str_field(msg, "device_name") {
                s.device_name = name.to_string();
            }
        }
        "volume_changed" => {
            if let (Some(pb), Some(v)) = (s.playback.as_mut(), num_field(msg, "volume")) {
                pb.volume = Some(v);
            }
        }
        _ => {}
    }
}

/// Extrapolierte Position in ms (Anker + verstrichene Zeit × Tempo).
pub fn estimated_position_ms(snap: &BridgeState) -> i64 {
    match &snap.playback {
        Some(pb) => {
            let elapsed = (now_ms() - pb.timestamp_ms).max(0) as f64;
            pb.position_ms + (elapsed * pb.speed) as i64
        }
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_track_reads_identity_and_cover() {
        let raw = json!({
            "uri": "spotify:track:1",
            "decorations": {
                "identity": { "name": "Song A" },
                "creators": [
                    { "entity": { "decorations": { "identity": { "name": "Artist B" } } } }
                ],
                "visual_identity": { "cover": [
                    { "size": "small", "url": "https://img/small" },
                    { "size": "xlarge", "url": "https://img/xl" }
                ] },
                "parent": { "entity": { "decorations": { "identity": { "name": "Album C" } } } },
                "playback": { "duration_ms": 213000 }
            }
        });
        let t = normalize_track(&raw).expect("track");
        assert_eq!(t.name, "Song A");
        assert_eq!(t.artists, vec!["Artist B".to_string()]);
        assert_eq!(t.cover.as_deref(), Some("https://img/xl"));
        assert_eq!(t.album.as_deref(), Some("Album C"));
        assert_eq!(t.duration_ms, Some(213_000));
    }

    #[test]
    fn queue_normalization_skips_broken_entries() {
        let raw = json!({
            "previous": [
                { "uid": "u1", "source": "context", "item": { "uri": "spotify:track:9", "name": "Alt" } },
                { "uid": "bad" }
            ],
            "upcoming": []
        });
        let (prev, next) = normalize_queue(&raw);
        assert_eq!(prev.len(), 1);
        assert_eq!(prev[0].uid, "u1");
        assert!(next.is_empty());
    }
}
