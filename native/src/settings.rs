use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Persistierte Einstellungen der nativen Fassung. Das JSON-Schema ist eine
/// Untermenge der Electron-`settings.json` (gleiche Feldnamen), damit Werte
/// später 1:1 übernommen werden können.
#[allow(non_snake_case)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default = "default_soloist_url")]
    pub soloistUrl: String,
    #[serde(default)]
    pub jamUrl: String,
    /// Globaler Lyrics-Zeitversatz in ms (Tasten ,/. im Karaoke-Modus).
    #[serde(default)]
    pub lyricOffsetMs: i64,
    #[serde(default = "default_true")]
    pub visualizerEnabled: bool,
    /// Ziel-Bildrate der Visuals (0 = Anzeige-Takt, sonst 24/30/60/120).
    #[serde(default = "default_target_fps")]
    pub visualTargetFps: i32,
    #[serde(default = "default_true")]
    pub karaokeVisualsEnabled: bool,
    /// Visual-Modus: auto | fractal | moire-interference | droste-cover-zoom | off.
    #[serde(default = "default_visual_mode")]
    pub visualMode: String,
    #[serde(default = "default_visual_intensity")]
    pub visualIntensity: f64,
}

fn default_soloist_url() -> String {
    "ws://127.0.0.1:9090".to_string()
}
fn default_true() -> bool {
    true
}
fn default_target_fps() -> i32 {
    60
}
fn default_visual_mode() -> String {
    "auto".to_string()
}
fn default_visual_intensity() -> f64 {
    1.0
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            soloistUrl: default_soloist_url(),
            jamUrl: String::new(),
            lyricOffsetMs: 0,
            visualizerEnabled: true,
            visualTargetFps: default_target_fps(),
            karaokeVisualsEnabled: true,
            visualMode: default_visual_mode(),
            visualIntensity: default_visual_intensity(),
        }
    }
}

impl AppSettings {
    pub fn config_path() -> PathBuf {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
            .unwrap_or_else(|| PathBuf::from(".config"));
        base.join("ultimate-spotify-native").join("settings.json")
    }

    pub fn load() -> Self {
        let path = Self::config_path();
        match std::fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub fn save(&self) {
        let path = Self::config_path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(text) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(&path, text);
        }
    }

    /// Erlaubte Ziel-Bildraten; beliebige Werte werden auf die nächste Stufe gezogen.
    pub fn normalized_target_fps(&self) -> i32 {
        if self.visualTargetFps <= 0 {
            return 0;
        }
        let allowed = [24, 30, 60, 120];
        let mut best = allowed[0];
        for fps in allowed {
            if (fps - self.visualTargetFps).abs() < (best - self.visualTargetFps).abs() {
                best = fps;
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_electron_baseline() {
        let s = AppSettings::default();
        assert_eq!(s.soloistUrl, "ws://127.0.0.1:9090");
        assert_eq!(s.normalized_target_fps(), 60);
    }

    #[test]
    fn fps_is_snapped_to_allowed_steps() {
        let mut s = AppSettings::default();
        s.visualTargetFps = 50;
        assert_eq!(s.normalized_target_fps(), 60);
        s.visualTargetFps = 0;
        assert_eq!(s.normalized_target_fps(), 0);
    }
}
