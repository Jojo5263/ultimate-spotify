//! Audio-Hub (Rust-Port von `hub/controller.js` + `hub/pipewire.js` +
//! `hub/config.js`): Eine virtuelle Senke `UltimateMaster`
//! (module-null-sink) wird per `pw-loopback` auf alle aktivierten
//! Ausgänge kopiert; der langsamste Ausgang gibt das Tempo vor, alle
//! anderen werden um die Differenz verzögert (Delay-Kompensation).
//!
//! Config-State-Dateien haben exakt das JS-Schema
//! (`hub.config.json` / `.hub-state.json`), beide Apps können sie teilen.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Command;

pub const MASTER_SINK: &str = "UltimateMaster";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutputCfg {
    pub enabled: bool,
    #[serde(default)]
    pub latencyMs: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SonosDeviceStored {
    pub name: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub descriptionUrl: String,
    #[serde(default)]
    pub services: BTreeMap<String, SonosServiceStored>,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SonosServiceStored {
    #[serde(rename = "type", default)]
    pub service_type: String,
    #[serde(rename = "controlUrl", default)]
    pub control_url: String,
}

#[allow(non_snake_case)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HubConfig {
    pub masterSink: String,
    #[serde(default)]
    pub outputs: BTreeMap<String, OutputCfg>,
    #[serde(default)]
    pub sonos: BTreeMap<String, SonosDeviceStored>,
}

impl Default for HubConfig {
    fn default() -> Self {
        Self {
            masterSink: MASTER_SINK.to_string(),
            outputs: BTreeMap::new(),
            sonos: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct HubState {
    #[serde(default)]
    masterSink: String,
    #[serde(default)]
    masterModuleIndex: Option<i64>,
    #[serde(default)]
    previousDefaultSink: Option<String>,
    #[serde(default)]
    loopbacks: Vec<LoopbackState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LoopbackState {
    sink: String,
    pid: u32,
    #[serde(default)]
    delayMs: i64,
}

pub fn config_path() -> PathBuf {
    crate::lyrics::settings_dir().join("hub.config.json")
}
fn state_path() -> PathBuf {
    crate::lyrics::settings_dir().join(".hub-state.json")
}

pub fn load_config() -> HubConfig {
    match std::fs::read_to_string(config_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => HubConfig::default(),
    }
}

pub fn save_config(cfg: &HubConfig) {
    let path = config_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(&path, format!("{text}\n"));
    }
}

fn load_state() -> Option<HubState> {
    let text = std::fs::read_to_string(state_path()).ok()?;
    serde_json::from_str(&text).ok()
}

fn save_state(state: &HubState) {
    let path = state_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(state) {
        let _ = std::fs::write(&path, format!("{text}\n"));
    }
}

/// Grobe eingebaute Latenz-Schätzung für neue Ausgänge (Bluetooth ≈ 220 ms).
pub fn default_latency_for_sink(name: &str) -> i64 {
    if name.to_lowercase().contains("bluez") {
        220
    } else {
        0
    }
}

/// Delay-Kompensation: jeder aktivierte Ausgang wird so verzögert, dass
/// alle auf den langsamsten (höchste eingebaute Latenz) ausgerichtet sind.
pub fn compute_delays(outputs: &BTreeMap<String, OutputCfg>) -> BTreeMap<String, i64> {
    let enabled: Vec<(&String, &OutputCfg)> =
        outputs.iter().filter(|(_, c)| c.enabled).collect();
    if enabled.is_empty() {
        return BTreeMap::new();
    }
    let max_latency = enabled
        .iter()
        .map(|(_, c)| c.latencyMs.max(0))
        .max()
        .unwrap_or(0);
    enabled
        .into_iter()
        .map(|(sink, c)| (sink.clone(), max_latency - c.latencyMs.max(0)))
        .collect()
}

/// `pactl list sinks short` parsen (tab-getrennt). Pure Funktion.
pub fn parse_sinks_short(text: &str) -> Vec<SinkInfo> {
    let mut sinks = Vec::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 2 || !parts[0].chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        sinks.push(SinkInfo {
            index: parts[0].parse().unwrap_or(0),
            name: parts[1].to_string(),
            driver: parts.get(2).unwrap_or(&"").to_string(),
            state: parts.last().unwrap_or(&"").to_string(),
        });
    }
    sinks
}

#[derive(Debug, Clone)]
pub struct SinkInfo {
    pub index: i32,
    pub name: String,
    pub driver: String,
    pub state: String,
}

#[derive(Debug, Clone)]
pub struct HubOutputStatus {
    pub name: String,
    pub enabled: bool,
    pub latency_ms: i64,
    pub compensation_ms: Option<i64>,
    pub running: bool,
}

#[derive(Debug, Clone)]
pub struct HubStatus {
    pub running: bool,
    pub master_sink: String,
    pub master_present: bool,
    pub default_sink: Option<String>,
    pub outputs: Vec<HubOutputStatus>,
    pub supported: bool,
    pub unsupported_reason: Option<String>,
}

fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(cmd).args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub fn list_sinks() -> Option<Vec<SinkInfo>> {
    run("pactl", &["list", "sinks", "short"]).map(|t| parse_sinks_short(&t))
}

fn list_sources() -> Option<Vec<SinkInfo>> {
    run("pactl", &["list", "sources", "short"]).map(|t| parse_sinks_short(&t))
}

fn get_default_sink() -> Option<String> {
    run("pactl", &["get-default-sink"]).filter(|s| !s.is_empty())
}

fn set_default_sink(name: &str) {
    let _ = run("pactl", &["set-default-sink", name]);
}

fn load_null_sink(sink_name: &str) -> Option<i64> {
    let out = run(
        "pactl",
        &[
            "load-module",
            "module-null-sink",
            &format!("sink_name={sink_name}"),
            &format!("sink_properties=device.description={sink_name}"),
        ],
    )?;
    out.parse().ok()
}

fn unload_module(index: i64) {
    let _ = run("pactl", &["unload-module", &index.to_string()]);
}

fn loopback_name(sink: &str) -> String {
    let cleaned: String = sink
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("ultimate-{}", &cleaned[..cleaned.len().min(44)])
}

fn spawn_loopback(capture: &str, playback: &str, delay_sec: f64, name: &str) -> Option<u32> {
    let mut args = vec![
        "--name".to_string(),
        name.to_string(),
        "--capture".to_string(),
        capture.to_string(),
        "--playback".to_string(),
        playback.to_string(),
    ];
    if delay_sec > 0.0 {
        args.push("--delay".to_string());
        args.push(format!("{delay_sec:.3}"));
    }
    let child = Command::new("pw-loopback")
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let pid = child.id();
    // Kind absichtlich vergessen: Prozess läuft detached weiter wie im JS (unref).
    std::mem::forget(child);
    Some(pid)
}

fn kill_pid(pid: u32) -> bool {
    Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn pid_alive(pid: u32) -> bool {
    Command::new("kill")
        .args(["-0", &pid.to_string()])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn pipewire_version() -> Option<String> {
    run("pw-loopback", &["--version"]).map(|t| t.lines().next().unwrap_or("").to_string())
}

/// Tragfähigkeit prüfen (Linux + pw-loopback + pactl antwortet).
/// Ergebnis wird einmal pro Prozess gecacht.
pub fn pipewire_available() -> bool {
    use std::sync::OnceLock;
    static CACHE: OnceLock<bool> = OnceLock::new();
    *CACHE.get_or_init(|| {
        if !cfg!(target_os = "linux") {
            return false;
        }
        if pipewire_version().is_none() {
            return false;
        }
        list_sinks().is_some()
    })
}

pub fn unsupported_reason() -> String {
    if cfg!(target_os = "linux") {
        "PipeWire/pactl hier nicht verfügbar (z. B. ChromeOS-Container oder fehlende Installation).".to_string()
    } else {
        "Der Audio-Hub braucht PipeWire (pactl, pw-loopback) und ist nur unter Linux verfügbar.".to_string()
    }
}

fn unsupported_status() -> HubStatus {
    HubStatus {
        running: false,
        master_sink: MASTER_SINK.to_string(),
        master_present: false,
        default_sink: None,
        outputs: Vec::new(),
        supported: false,
        unsupported_reason: Some(unsupported_reason()),
    }
}

fn ensure_output_entries(sinks: &[SinkInfo], cfg: &mut HubConfig) {
    let mut changed = false;
    for sink in sinks {
        if sink.name == cfg.masterSink {
            continue;
        }
        if !cfg.outputs.contains_key(&sink.name) {
            cfg.outputs.insert(
                sink.name.clone(),
                OutputCfg {
                    enabled: true,
                    latencyMs: default_latency_for_sink(&sink.name),
                },
            );
            changed = true;
        }
    }
    if changed {
        save_config(cfg);
    }
}

fn kill_state_loopbacks(state: &HubState) {
    for lb in &state.loopbacks {
        kill_pid(lb.pid);
    }
}

fn start_all_loopbacks(cfg: &HubConfig) -> Vec<LoopbackState> {
    let delays = compute_delays(&cfg.outputs);
    delays
        .iter()
        .filter_map(|(sink, delay_ms)| {
            let pid = spawn_loopback(
                &format!("{}.monitor", cfg.masterSink),
                sink,
                *delay_ms as f64 / 1000.0,
                &loopback_name(sink),
            )?;
            Some(LoopbackState {
                sink: sink.clone(),
                pid,
                delayMs: *delay_ms,
            })
        })
        .collect()
}

fn restart_loopbacks_if_running(cfg: &HubConfig) -> bool {
    let Some(mut state) = load_state() else {
        return false;
    };
    if state.loopbacks.is_empty() {
        return false;
    }
    kill_state_loopbacks(&state);
    std::thread::sleep(std::time::Duration::from_millis(250));
    state.loopbacks = start_all_loopbacks(cfg);
    save_state(&state);
    true
}

pub fn get_status() -> HubStatus {
    if !pipewire_available() {
        return unsupported_status();
    }
    let mut cfg = load_config();
    let Some(sinks) = list_sinks() else {
        return unsupported_status();
    };
    ensure_output_entries(&sinks, &mut cfg);
    let state = load_state();
    let running: std::collections::HashSet<String> = state
        .as_ref()
        .map(|s| {
            s.loopbacks
                .iter()
                .filter(|lb| pid_alive(lb.pid))
                .map(|lb| lb.sink.clone())
                .collect()
        })
        .unwrap_or_default();
    let delays = compute_delays(&cfg.outputs);
    HubStatus {
        running: !running.is_empty(),
        master_sink: cfg.masterSink.clone(),
        master_present: sinks.iter().any(|s| s.name == cfg.masterSink),
        default_sink: get_default_sink(),
        outputs: sinks
            .iter()
            .filter(|s| s.name != cfg.masterSink)
            .map(|s| {
                let ocfg = cfg.outputs.get(&s.name);
                HubOutputStatus {
                    name: s.name.clone(),
                    enabled: ocfg.map(|c| c.enabled).unwrap_or(false),
                    latency_ms: ocfg.map(|c| c.latencyMs.max(0)).unwrap_or(0),
                    compensation_ms: delays.get(&s.name).copied(),
                    running: running.contains(&s.name),
                }
            })
            .collect(),
        supported: true,
        unsupported_reason: None,
    }
}

pub fn start() -> Result<(), String> {
    if !pipewire_available() {
        return Err(unsupported_reason());
    }
    let mut cfg = load_config();
    let mut sinks = list_sinks().ok_or_else(|| "pactl antwortet nicht".to_string())?;
    ensure_output_entries(&sinks, &mut cfg);

    let previous = load_state();
    let previous_default = previous
        .as_ref()
        .and_then(|p| p.previousDefaultSink.clone())
        .or_else(get_default_sink);
    if let Some(prev) = &previous {
        kill_state_loopbacks(prev);
        if let Some(idx) = prev.masterModuleIndex {
            unload_module(idx);
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
        sinks = list_sinks().unwrap_or_default();
    }

    let mut module_index: Option<i64> = None;
    if !sinks.iter().any(|s| s.name == cfg.masterSink) {
        module_index = load_null_sink(&cfg.masterSink);
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
    let loopbacks = start_all_loopbacks(&cfg);
    save_state(&HubState {
        masterSink: cfg.masterSink.clone(),
        masterModuleIndex: module_index,
        previousDefaultSink: previous_default,
        loopbacks,
    });
    Ok(())
}

pub fn stop() {
    if !pipewire_available() {
        return;
    }
    let Some(state) = load_state() else { return };
    kill_state_loopbacks(&state);
    if let Some(idx) = state.masterModuleIndex {
        unload_module(idx);
    }
    let _ = std::fs::remove_file(state_path());
}

pub fn set_enabled(sink: &str, enabled: bool) -> Result<(), String> {
    if !pipewire_available() {
        return Err(unsupported_reason());
    }
    let mut cfg = load_config();
    let entry = cfg
        .outputs
        .entry(sink.to_string())
        .or_insert_with(|| OutputCfg {
            enabled: true,
            latencyMs: default_latency_for_sink(sink),
        });
    entry.enabled = enabled;
    save_config(&cfg);
    restart_loopbacks_if_running(&cfg);
    Ok(())
}

pub fn set_delay(sink: &str, ms: i64) -> Result<(), String> {
    if !(0..=5000).contains(&ms) {
        return Err("Latenz muss zwischen 0 und 5000 ms liegen".to_string());
    }
    if !pipewire_available() {
        return Err(unsupported_reason());
    }
    let mut cfg = load_config();
    let entry = cfg
        .outputs
        .entry(sink.to_string())
        .or_insert_with(|| OutputCfg {
            enabled: true,
            latencyMs: default_latency_for_sink(sink),
        });
    entry.latencyMs = ms;
    save_config(&cfg);
    restart_loopbacks_if_running(&cfg);
    Ok(())
}

pub fn set_default(on: bool) -> Result<(), String> {
    if !pipewire_available() {
        return Err(unsupported_reason());
    }
    let cfg = load_config();
    if on {
        let mut state = load_state().unwrap_or(HubState {
            masterSink: cfg.masterSink.clone(),
            masterModuleIndex: None,
            previousDefaultSink: None,
            loopbacks: Vec::new(),
        });
        state.previousDefaultSink = get_default_sink();
        save_state(&state);
        set_default_sink(&cfg.masterSink);
    } else if let Some(prev) = load_state().and_then(|s| s.previousDefaultSink) {
        set_default_sink(&prev);
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct DoctorInfo {
    pub supported: bool,
    pub pipewire: String,
    pub sinks: Vec<SinkInfo>,
    pub sources: Vec<SinkInfo>,
    pub default_sink: Option<String>,
    pub bluetooth_powered: bool,
}

pub fn doctor() -> DoctorInfo {
    if !pipewire_available() {
        return DoctorInfo {
            supported: false,
            pipewire: "nicht verfügbar".to_string(),
            sinks: Vec::new(),
            sources: Vec::new(),
            default_sink: None,
            bluetooth_powered: false,
        };
    }
    let bt = run("bluetoothctl", &["show"])
        .map(|t| t.to_lowercase().contains("powered: yes"))
        .unwrap_or(false);
    DoctorInfo {
        supported: true,
        pipewire: pipewire_version().unwrap_or_else(|| "unknown".to_string()),
        sinks: list_sinks().unwrap_or_default(),
        sources: list_sources().unwrap_or_default(),
        default_sink: get_default_sink(),
        bluetooth_powered: bt,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sinks_short() {
        let text = "0\talsa_output.test\tPipeWire\tRUNNING\n1\tUltimateMaster\tmodule-null-sink\tIDLE\nbad line\n";
        let sinks = parse_sinks_short(text);
        assert_eq!(sinks.len(), 2);
        assert_eq!(sinks[0].name, "alsa_output.test");
        assert_eq!(sinks[1].state, "IDLE");
    }

    #[test]
    fn delays_align_to_slowest() {
        let mut outputs = BTreeMap::new();
        outputs.insert("bt".into(), OutputCfg { enabled: true, latencyMs: 220 });
        outputs.insert("usb".into(), OutputCfg { enabled: true, latencyMs: 10 });
        outputs.insert("off".into(), OutputCfg { enabled: false, latencyMs: 0 });
        let delays = compute_delays(&outputs);
        assert_eq!(delays.get("bt"), Some(&0));
        assert_eq!(delays.get("usb"), Some(&210));
        assert!(!delays.contains_key("off"));
    }

    #[test]
    fn bluetooth_default_latency_guess() {
        assert_eq!(default_latency_for_sink("bluez_output.XX"), 220);
        assert_eq!(default_latency_for_sink("alsa_output.usb"), 0);
    }

    #[test]
    fn loopback_name_is_sanitized_and_capped() {
        let name = loopback_name("a/b:c.d e");
        assert_eq!(name, "ultimate-a-b-c-d-e");
        assert!(loopback_name(&"x".repeat(100)).len() <= 9 + 44);
    }
}
