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
    /// Begrüßungstext (Electron zeigt ihn nur für Screenreader an).
    #[serde(default)]
    pub tickerText: String,
    /// Stärke des Hintergrund-Blur (Cover) in px (0..=100, Electron-Default 42).
    #[serde(default = "default_blur")]
    pub blur: i32,
    /// Globaler Lyrics-Zeitversatz in ms (Tasten ,/. im Karaoke-Modus).
    #[serde(default)]
    pub lyricOffsetMs: i64,
    /// Hintergrund-Abdunklung hinter dem Karaoke-Text in Prozent (0..=80).
    #[serde(default = "default_visual_dim")]
    pub visualDim: i32,
    /// Sync-Verzögerung der Visuals in ms (-500..=500).
    #[serde(default)]
    pub visualOffsetMs: i32,
    /// Aktuelle Lyrics-Zeile auch im Now-Playing-Hauptbildschirm zeigen.
    #[serde(default = "default_true")]
    pub mainLyricsEnabled: bool,
    #[serde(default = "default_true")]
    pub visualizerEnabled: bool,
    /// Ziel-Bildrate der Visuals (0 = Anzeige-Takt, sonst 24/30/60/120).
    #[serde(default = "default_target_fps")]
    pub visualTargetFps: i32,
    #[serde(default = "default_true")]
    pub karaokeVisualsEnabled: bool,
    /// Visual-Modus: auto | fractal | moire-interference | droste-cover-zoom |
    /// gravitational-lens | liquid-chrome-metaballs | rorschach-ink |
    /// xy-oscilloscope | halftone-popart | cover-tile-wave |
    /// fft-terrain-flyover | rutt-etra-relief | gray-scott-rd | slit-scan |
    /// typo-echo | illuminati | off.
    #[serde(default = "default_visual_mode")]
    pub visualMode: String,
    /// Für den Auto-Modus aktivierte Szenen-Schlüssel (leer = alle).
    #[serde(default)]
    pub visualAutoScenes: Vec<String>,
    /// Render-Qualität: auto | low | medium | high.
    #[serde(default = "default_visual_quality")]
    pub visualQuality: String,
    // ── Audio-Engine / Visual-Stil (Electron-Defaults) ──────────────────
    #[serde(default = "default_one")]
    pub visualSensitivity: f64,
    #[serde(default = "default_one")]
    pub visualBassGain: f64,
    #[serde(default = "default_one")]
    pub visualMidGain: f64,
    #[serde(default = "default_one")]
    pub visualHighGain: f64,
    #[serde(default = "default_one")]
    pub visualPunch: f64,
    #[serde(default = "default_one")]
    pub visualSpeed: f64,
    #[serde(default = "default_one")]
    pub visualReactionsPerBeat: f64,
    /// Festes Tempo: 0 = Auto, sonst 60..=180 BPM.
    #[serde(default)]
    pub visualFixedBpm: i32,
    /// Datenbank-BPM des Tracks für den Grid-Lock verwenden.
    #[serde(default)]
    pub visualDbBpmEnabled: bool,
    /// Grid-Treue bei bekanntem Tempo: subtle | balanced | strict.
    #[serde(default = "default_grid_strength")]
    pub bpmGridStrength: String,
    #[serde(default = "default_one")]
    pub visualBeamScale: f64,
    #[serde(default = "default_one")]
    pub visualJumpScale: f64,
    #[serde(default = "default_one")]
    pub visualHoldScale: f64,
    /// Flash-Schutz-Deckel aktiv (Electron-Default true).
    #[serde(default = "default_true")]
    pub visualGentle: bool,
    /// Stil-Profil: balanced | concert.
    #[serde(default = "default_visual_style")]
    pub visualStyle: String,
    /// Ruhige Bewegung (wie prefers-reduced-motion).
    #[serde(default)]
    pub visualReducedMotion: bool,
    /// Farbquelle: cover | preset.
    #[serde(default = "default_color_source")]
    pub visualColorSource: String,
    /// ID der Preset-Palette (nur bei visualColorSource="preset").
    #[serde(default = "default_preset_palette")]
    pub visualPresetPalette: String,
    #[serde(default = "default_visual_intensity")]
    pub visualIntensity: f64,
    /// Typo-Echo-Overlay über dunklen Szenen einblenden (Electron-Default aus).
    #[serde(default)]
    pub visualTypoEchoEnabled: bool,
    /// Deckkraft des Typo-Echo-Overlays 0..1 (Standard 0.35).
    #[serde(default = "default_typo_opacity")]
    pub visualTypoEchoOpacity: f64,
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
fn default_blur() -> i32 {
    42
}
fn default_visual_dim() -> i32 {
    45
}
fn default_visual_quality() -> String {
    "auto".to_string()
}
fn default_one() -> f64 {
    1.0
}
fn default_grid_strength() -> String {
    "balanced".to_string()
}
fn default_visual_style() -> String {
    "balanced".to_string()
}
fn default_color_source() -> String {
    "cover".to_string()
}
fn default_preset_palette() -> String {
    "neon".to_string()
}
fn default_typo_opacity() -> f64 {
    0.35
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            soloistUrl: default_soloist_url(),
            jamUrl: String::new(),
            tickerText: String::new(),
            blur: default_blur(),
            lyricOffsetMs: 0,
            visualDim: default_visual_dim(),
            visualOffsetMs: 0,
            mainLyricsEnabled: true,
            visualizerEnabled: true,
            visualTargetFps: default_target_fps(),
            karaokeVisualsEnabled: true,
            visualMode: default_visual_mode(),
            visualAutoScenes: Vec::new(),
            visualQuality: default_visual_quality(),
            visualSensitivity: 1.0,
            visualBassGain: 1.0,
            visualMidGain: 1.0,
            visualHighGain: 1.0,
            visualPunch: 1.0,
            visualSpeed: 1.0,
            visualReactionsPerBeat: 1.0,
            visualFixedBpm: 0,
            visualDbBpmEnabled: false,
            bpmGridStrength: default_grid_strength(),
            visualBeamScale: 1.0,
            visualJumpScale: 1.0,
            visualHoldScale: 1.0,
            visualGentle: true,
            visualStyle: default_visual_style(),
            visualReducedMotion: false,
            visualColorSource: default_color_source(),
            visualPresetPalette: default_preset_palette(),
            visualIntensity: default_visual_intensity(),
            visualTypoEchoEnabled: false,
            visualTypoEchoOpacity: default_typo_opacity(),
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
        assert_eq!(s.blur, 42);
        assert_eq!(s.visualDim, 45);
        assert!(s.mainLyricsEnabled);
        assert!(s.karaokeVisualsEnabled);
        assert_eq!(s.visualSensitivity, 1.0);
        assert_eq!(s.visualStyle, "balanced");
        assert_eq!(s.bpmGridStrength, "balanced");
        assert_eq!(s.visualColorSource, "cover");
        assert_eq!(s.visualPresetPalette, "neon");
        assert!(s.visualGentle);
        assert!(!s.visualDbBpmEnabled);
        assert!(!s.visualTypoEchoEnabled);
        assert_eq!(s.visualTypoEchoOpacity, 0.35);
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
