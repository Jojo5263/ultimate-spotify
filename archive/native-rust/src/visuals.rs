//! Karaoke-Visuals als CPU-gerenderte RGBA-Bilder (480×270, rayon).
//!
//! Die Mathematik der Szenen ist aus den GLSL-Shadern der Electron-Fassung
//! portiert (`fractalScene.ts`: Julia/Kaleido/Waves, `shaderScenes.ts`:
//! Moiré/Droste), die Parameter kommen aus den 24 FFT-Bändern:
//! Bass → Zoom/Atem, Mitten → Julia-Konstante/Symmetrie, Höhen → Glow,
//! Onsets (Kick/Snare/Hat, vereinfachte Flux-Erkennung mit Refractory)
//! → Pulse. Die Auto-Regie wechselt alle 12 s mit 1,5-s-Crossfade.
//! Alles bewusst in niedriger Auflösung – auf Laptop-iGPUs/CPUs
//! um ein Vielfaches günstiger als Fullscreen-WebGL pro Vsync.
//! Slice D ergänzt zustandsbehaftete Szenen (Gray-Scott, Slit-Scan) im
//! Renderer-Thread, Illuminati als Vektor-Szene und den Typo-Echo-Hintergrund
//! (das Wort selbst rendert ein Slint-Text-Overlay in main.rs, s. dort).

use crate::visualizer::BAND_COUNT;
use rayon::prelude::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

pub const VIS_W: u32 = 480;
pub const VIS_H: u32 = 270;
/// Größte Renderstufe (Qualität „high“) – Puffer werden in dieser
/// Größe alloziert, unabhängig von der aktuellen Stufe.
pub const MAX_VIS_W: u32 = 640;
pub const MAX_VIS_H: u32 = 360;
/// Qualitätsstufen für `visualQuality: "auto"` (Index 0 = beste Stufe).
/// Start ist Stufe 1 (480×270); 640×360 wird erst freigeschaltet, wenn
/// der gemessene Frame über 240 Frames unter 9 ms bleibt (siehe
/// `spawn_renderer`), und bei >26 ms EMA wieder abgestuft.
const QUALITY_LEVELS: [(u32, u32); 3] = [(640, 360), (480, 270), (320, 180)];

/// Wiederverwendbare Frame-Puffer: Die UI legt den Puffer nach dem Kopieren
/// ins Slint-Bild hier zurück, der Renderer nimmt ihn für den nächsten
/// Frame wieder heraus (kein `to_vec()` pro Frame im Steady State).
pub type FramePool = Arc<Mutex<Vec<Vec<u8>>>>;

/// Frame, den der UI-Thread als Slint-Bild übernimmt.
pub type SharedFrame = Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>;

/// Cover-Pixel (≤640²) für die Droste-Szene + Cover-Palette (A/B/C).
pub type SharedCover = Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>;
pub type SharedCoverColor = Arc<Mutex<[[f32; 3]; 3]>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneId {
    Julia,
    Kaleido,
    Waves,
    Moire,
    Droste,
    GravitationalLens,
    LiquidChrome,
    Rorschach,
    XyOscilloscope,
    Halftone,
    CoverTileWave,
    FftTerrain,
    RuttEtra,
    GrayScott,
    SlitScan,
    TypoEcho,
    Illuminati,
}

impl SceneId {
    /// Auto-Pool in Rotationsreihenfolge (alle aktuell portierten Szenen).
    pub const AUTO_POOL: [SceneId; 17] = [
        SceneId::Julia,
        SceneId::Moire,
        SceneId::GravitationalLens,
        SceneId::Kaleido,
        SceneId::LiquidChrome,
        SceneId::Droste,
        SceneId::Illuminati,
        SceneId::XyOscilloscope,
        SceneId::Waves,
        SceneId::Rorschach,
        SceneId::GrayScott,
        SceneId::Halftone,
        SceneId::CoverTileWave,
        SceneId::SlitScan,
        SceneId::FftTerrain,
        SceneId::RuttEtra,
        SceneId::TypoEcho,
    ];

    /// Electron-Szenenschlüssel (für `visualAutoScenes` + Modusnamen).
    pub fn key(&self) -> &'static str {
        match self {
            SceneId::Julia => "fractal:julia",
            SceneId::Kaleido => "fractal:kaleido",
            SceneId::Waves => "fractal:waves",
            SceneId::Moire => "moire-interference",
            SceneId::Droste => "droste-cover-zoom",
            SceneId::GravitationalLens => "gravitational-lens",
            SceneId::LiquidChrome => "liquid-chrome-metaballs",
            SceneId::Rorschach => "rorschach-ink",
            SceneId::XyOscilloscope => "xy-oscilloscope",
            SceneId::Halftone => "halftone-popart",
            SceneId::CoverTileWave => "cover-tile-wave",
            SceneId::FftTerrain => "fft-terrain-flyover",
            SceneId::RuttEtra => "rutt-etra-relief",
            SceneId::GrayScott => "gray-scott-rd",
            SceneId::SlitScan => "slit-scan",
            SceneId::TypoEcho => "typo-echo",
            SceneId::Illuminati => "illuminati",
        }
    }

    pub fn from_mode(mode: &str) -> Option<SceneId> {
        match mode {
            "off" => None,
            "fractal" => Some(SceneId::Julia),
            "moire-interference" => Some(SceneId::Moire),
            "droste-cover-zoom" => Some(SceneId::Droste),
            "kaleido" => Some(SceneId::Kaleido),
            "waves" => Some(SceneId::Waves),
            "gravitational-lens" => Some(SceneId::GravitationalLens),
            "liquid-chrome-metaballs" => Some(SceneId::LiquidChrome),
            "rorschach-ink" => Some(SceneId::Rorschach),
            "xy-oscilloscope" => Some(SceneId::XyOscilloscope),
            "halftone-popart" => Some(SceneId::Halftone),
            "cover-tile-wave" => Some(SceneId::CoverTileWave),
            "fft-terrain-flyover" => Some(SceneId::FftTerrain),
            "rutt-etra-relief" => Some(SceneId::RuttEtra),
            "gray-scott-rd" => Some(SceneId::GrayScott),
            "slit-scan" => Some(SceneId::SlitScan),
            "typo-echo" => Some(SceneId::TypoEcho),
            "illuminati" => Some(SceneId::Illuminati),
            _ => Some(SceneId::Julia), // "auto" startet mit Julia
        }
    }

    /// Effektiver Auto-Pool: Whitelist filtern (leer = alle Szenen).
    pub fn auto_pool(whitelist: &[String]) -> Vec<SceneId> {
        if whitelist.is_empty() {
            return SceneId::AUTO_POOL.to_vec();
        }
        let filtered: Vec<SceneId> = SceneId::AUTO_POOL
            .iter()
            .copied()
            .filter(|s| whitelist.iter().any(|k| k == s.key()))
            .collect();
        if filtered.is_empty() {
            SceneId::AUTO_POOL.to_vec()
        } else {
            filtered
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SceneParams {
    pub time: f32,
    pub bass: f32,
    pub mid: f32,
    pub high: f32,
    pub kick: f32,
    pub snare: f32,
    pub hat: f32,
    pub energy: f32,
    pub intensity: f32,
    /// Geglättete FFT-Bänder (für XY-Oszilloskop/Terrain/Rutt-Etra).
    pub bands: [f32; BAND_COUNT],
    /// Gehaltene Energie (langsames Envelope, Electron-Sustain-Näherung).
    pub bass_hold: f32,
    pub lead_hold: f32,
    /// Beat-Phase 0..1 auf dem (geschätzten/gelockten) Grid.
    pub beat_phase: f32,
    /// Effektives Tempo (geschätzt oder bekannt), 0 = unbekannt.
    pub bpm: f32,
    /// Sicherheit der BPM-Schätzung 0..1.
    pub confidence: f32,
    /// Laser-/Figuren-Skalen (Figuren-Szenen in Slice E).
    pub beam: f32,
    pub jump: f32,
    pub hold_scale: f32,
}

impl Default for SceneParams {
    fn default() -> Self {
        Self {
            time: 0.0,
            bass: 0.0,
            mid: 0.0,
            high: 0.0,
            kick: 0.0,
            snare: 0.0,
            hat: 0.0,
            energy: 0.0,
            intensity: 1.0,
            bands: [0.0; BAND_COUNT],
            bass_hold: 0.0,
            lead_hold: 0.0,
            beat_phase: 0.0,
            bpm: 0.0,
            confidence: 0.0,
            beam: 1.0,
            jump: 1.0,
            hold_scale: 1.0,
        }
    }
}

fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn mix3(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// Drei-Stopp-Farbpalette wie `palette()` im GLSL-Original.
fn palette(t: f32, a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
    let t = t.fract();
    let t = if t < 0.0 { t + 1.0 } else { t };
    let mut col = mix3(a, b, smoothstep(0.0, 0.45, t));
    col = mix3(col, c, smoothstep(0.45, 0.75, t));
    col = mix3(col, a, smoothstep(0.75, 1.0, t));
    col
}

/// 1024-Einträge-LUT für `palette()`: Die Palette ist pro Frame konstant,
/// daher wird sie einmal pro Frame aufgebaut statt pro Pixel drei
/// `smoothstep`-Auswertungen zu rechnen. Schrittweite 1/1024 in t liegt
/// unter der 8-Bit-Quantisierung der Ausgabe (kein sichtbares Banding).
type PaletteLut = [[f32; 3]; 1024];

fn build_palette_lut(pal: [[f32; 3]; 3]) -> PaletteLut {
    let mut lut = [[0.0f32; 3]; 1024];
    for (i, e) in lut.iter_mut().enumerate() {
        *e = palette(i as f32 / 1024.0, pal[0], pal[1], pal[2]);
    }
    lut
}

#[inline]
fn lut_at(lut: &PaletteLut, t: f32) -> [f32; 3] {
    let mut t = t.fract();
    if t < 0.0 {
        t += 1.0;
    }
    lut[(t * 1023.99) as usize]
}

/// Einmal pro Frame berechnete Konstanten der Formel-Szenen (Julia-Parameter,
/// Kaleido-Segmente, Moiré-Rotation, Metaball-Positionen …). Früher wurden
/// `sin`/`cos`/`hash12` dieser Werte pro Pixel (bis zu 130 000× pro Frame)
/// neu gerechnet.
struct FrameCtx {
    lut: PaletteLut,
    julia_c: (f32, f32),
    julia_zoom: f32,
    kaleido_sector: f32,
    kaleido_travel: f32,
    waves_t: f32,
    waves_bgv: f32,
    moire_c1: (f32, f32),
    moire_c2: (f32, f32),
    moire_sr: f32,
    moire_cr: f32,
    moire_breathe: f32,
    droste_ln_scale: f32,
    balls: [Metaball; 7],
}

impl FrameCtx {
    fn new(p: &SceneParams, pal: [[f32; 3]; 3]) -> Self {
        let melt = (p.lead_hold * p.hold_scale).clamp(0.0, 1.0);
        let drift_x = (p.mid * 0.035) + (p.time * 0.11).sin() * 0.02;
        let drift_y = (p.time * 0.09).cos() * 0.02;
        let rot = p.time * 0.05 + p.mid * 0.7;
        let (sr, cr) = rot.sin_cos();
        Self {
            lut: build_palette_lut(pal),
            julia_c: (
                -0.8 + 0.22 * (p.time * 0.13 + p.mid * 3.0).sin(),
                0.18 + 0.22 * (p.time * 0.1 - p.mid * 2.0).cos(),
            ),
            julia_zoom: 1.15 + p.bass * 0.5 + p.kick * 0.12,
            kaleido_sector: std::f32::consts::TAU / (10.0 + p.mid * 8.0),
            kaleido_travel: p.time * (0.35 + p.bass * 0.6),
            waves_t: p.time * 0.16,
            waves_bgv: 0.5 + 0.5 * (p.time * 0.2).sin(),
            moire_c1: (drift_x + p.high * 0.06, drift_y),
            moire_c2: (-drift_x - p.high * 0.06, -drift_y + p.high * 0.03),
            moire_sr: sr,
            moire_cr: cr,
            moire_breathe: 1.0 + 0.16 * p.kick,
            droste_ln_scale: 2.4f32.ln(),
            balls: metaball_balls(p.time, p.kick, melt),
        }
    }
}

fn put(out: &mut [u8], col: [f32; 3]) {
    // +0.5 = Runden statt Abschneiden (kein systematischer Dunkel-Bias).
    out[0] = (col[0] * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    out[1] = (col[1] * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    out[2] = (col[2] * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    out[3] = 255;
}

// ── Szenen (Port der GLSL-Formeln, uv in [-asp,asp]×[-1,1] um die Mitte) ─

fn render_julia(p: &SceneParams, pal: [[f32; 3]; 3], ctx: &FrameCtx, x: f32, y: f32) -> [f32; 3] {
    let (cx, cy) = ctx.julia_c;
    let (mut zx, mut zy) = (x * ctx.julia_zoom, y * ctx.julia_zoom);
    let mut n = 0f32;
    let mut esc = 0f32;
    for _ in 0..64 {
        let nx = zx * zx - zy * zy + cx;
        zy = 2.0 * zx * zy + cy;
        zx = nx;
        if zx * zx + zy * zy > 256.0 {
            esc = 1.0;
            break;
        }
        n += 1.0;
    }
    let m = n / 64.0;
    let om = (1.0 - m).clamp(0.0, 1.0);
    let bands = 0.5 + 0.5 * (om * 36.0 - p.time * 0.6).sin();
    let glow = om * om * (0.35 + 0.65 * om);
    let r = (x * x + y * y).sqrt();
    let mut col = lut_at(&ctx.lut, m * 1.15 + bands * 0.1 + r * 0.18 + p.time * 0.015);
    for v in col.iter_mut() {
        *v *= 0.3 + glow * 1.25 + bands * 0.18 * glow;
    }
    let om2 = om * om;
    let om6 = om2 * om2 * om2;
    for i in 0..3 {
        col[i] += pal[2][i] * om6 * 0.45;
    }
    let mut interior = lut_at(&ctx.lut, 0.08 + r * 0.3);
    let f = 0.55 + 0.5 * (-r * 0.9).exp();
    for v in interior.iter_mut() {
        *v *= f;
    }
    mix3(interior, col, esc)
}

fn render_kaleido(p: &SceneParams, ctx: &FrameCtx, x: f32, y: f32) -> [f32; 3] {
    let r = (x * x + y * y).sqrt().max(0.0001);
    let a0 = y.atan2(x) + p.time * 0.08;
    let sector = ctx.kaleido_sector;
    let mut a = a0 % sector;
    if a < 0.0 {
        a += sector;
    }
    a = (a - sector * 0.5).abs();
    let travel = ctx.kaleido_travel;
    let depth = 1.0 / r;
    let petals = (a * 3.0 + depth * 1.5 - travel * 2.0).sin();
    let rings = (depth * 2.2 - travel * 3.0 + petals * 1.2).sin();
    let mut col = lut_at(&ctx.lut, depth * 0.08 - travel * 0.03);
    let v = 0.35 + 0.5 * (0.5 + 0.5 * rings) + 0.25 * (0.5 + 0.5 * petals);
    for c in col.iter_mut() {
        *c *= v * (0.55 + p.energy * 0.6) * (-r * 0.55).exp();
    }
    col
}

fn render_waves(p: &SceneParams, pal: [[f32; 3]; 3], ctx: &FrameCtx, x: f32, y: f32) -> [f32; 3] {
    let s = 1.6 + p.bass * 0.7;
    let (mut px, mut py) = (x * s, y * s);
    let t = ctx.waves_t;
    for _ in 0..3 {
        let nx = px + 0.32 * (py * 1.6 - t * 2.0 + p.mid * 2.5).sin();
        let ny = py + 0.32 * (px * 1.6 + t * 1.7 - p.mid * 2.0).cos();
        px = nx;
        py = ny;
    }
    let d = ((px * 1.4).sin() * (py * 1.4).cos()).abs();
    let line_base = (1.0 - d).clamp(0.0, 1.0);
    let line = line_base * line_base * line_base;
    let glow = line * line * (0.6 + p.energy * 0.35);
    let mut col = lut_at(&ctx.lut, 0.15 + (px * px + py * py).sqrt() * 0.12 - p.time * 0.02);
    let bgv = ctx.waves_bgv;
    let mut out = [0.015 + pal[0][0] * 0.08 * bgv, 0.015 + pal[0][1] * 0.08 * bgv, 0.03 + pal[0][2] * 0.08 * bgv];
    for i in 0..3 {
        out[i] += col[i] * glow * 1.6 * p.intensity;
        col[i] *= 1.0;
    }
    out
}

fn render_moire(p: &SceneParams, pal: [[f32; 3]; 3], ctx: &FrameCtx, x: f32, y: f32, asp: f32) -> [f32; 3] {
    // uv hier: (x,y) mit y in [-1,1]; GLSL nutzt 0..1-Koordinaten – wir
    // rechnen direkt im zentrierten Raum mit entsprechendem Zentrum.
    // Drift/Rotation/Atmung sind pro Frame konstant (FrameCtx).
    let (c1x, c1y) = ctx.moire_c1;
    let (c2x, c2y) = ctx.moire_c2;
    let (sr, cr) = (ctx.moire_sr, ctx.moire_cr);
    let (dx2, dy2) = (x - c2x, y - c2y);
    let (rx, _ry) = (cr * dx2 - sr * dy2, sr * dx2 + cr * dy2);
    let (dx1, dy1) = (x - c1x, y - c1y);
    let r1len = (dx1 * dx1 + dy1 * dy1).sqrt();
    let breathe = ctx.moire_breathe;
    let ring1 = smoothstep(-0.55, 0.55, (r1len * 95.0 * breathe + p.time * 0.35).sin());
    let stripes = (rx * 72.0 + p.time * 0.25).sin();
    let stripe_mask = smoothstep(-0.4, 0.9, stripes);
    let ang = dy1.atan2(dx1);
    let spokes = 0.5 + 0.5 * (ang * 14.0 + p.time * 0.2).sin();
    let hat_rings = (r1len * 180.0 - p.time * 2.0).sin().max(0.0) * p.hat;
    let mut col = mix3(scale3(pal[0], 0.3), scale3(pal[1], 0.45), (y + 1.0) * 0.5);
    col = mix3(col, pal[2], ring1 * 0.38);
    col = mix3(col, pal[1], stripe_mask * 0.32);
    for i in 0..3 {
        col[i] += pal[2][i] * (spokes * 0.1 + hat_rings * 0.55);
    }
    let vig = 1.0 - smoothstep(0.55, 1.2, ((x - 0.0).powi(2) + (y - 0.02).powi(2)).sqrt() / asp.max(0.1) * 2.0);
    let vf = 0.45 + 0.55 * vig;
    scale3(col, vf)
}

fn scale3(c: [f32; 3], s: f32) -> [f32; 3] {
    [c[0] * s, c[1] * s, c[2] * s]
}

fn sample_cover(cover: &(u32, u32, Vec<u8>), u: f32, v: f32) -> [f32; 3] {
    let (cw, ch, px) = (&cover.0, &cover.1, &cover.2);
    if *cw == 0 || *ch == 0 || px.is_empty() {
        return [0.05, 0.05, 0.1];
    }
    let x = (u.clamp(0.0, 0.999) * *cw as f32) as u32;
    let y = (v.clamp(0.0, 0.999) * *ch as f32) as u32;
    let idx = ((y * *cw + x) * 4) as usize;
    if idx + 2 >= px.len() {
        return [0.05, 0.05, 0.1];
    }
    // Multiplikation mit 1/255 statt Division (≤1 ulp Unterschied,
    // nach der u8-Quantisierung unsichtbar, aber deutlich billiger).
    [
        px[idx] as f32 * (1.0 / 255.0),
        px[idx + 1] as f32 * (1.0 / 255.0),
        px[idx + 2] as f32 * (1.0 / 255.0),
    ]
}

/// Bilinear-Sampling für Zoom-Szenen (Droste/Linse): Bei starker
/// Vergrößerung/Verkleinerung wirkt Nearest-Neighbor blockig und flackert;
/// vier Taps sind hier den ruhigeren Verlauf wert.
fn sample_cover_bilinear(cover: &(u32, u32, Vec<u8>), u: f32, v: f32) -> [f32; 3] {
    let (cw, ch, px) = (cover.0.max(1), cover.1.max(1), &cover.2);
    if px.is_empty() {
        return [0.05, 0.05, 0.1];
    }
    let gx = (u.clamp(0.0, 1.0) * (cw - 1) as f32).max(0.0);
    let gy = (v.clamp(0.0, 1.0) * (ch - 1) as f32).max(0.0);
    let x0 = gx.floor() as u32;
    let y0 = gy.floor() as u32;
    let x1 = (x0 + 1).min(cw - 1);
    let y1 = (y0 + 1).min(ch - 1);
    let tx = gx - x0 as f32;
    let ty = gy - y0 as f32;
    // Taps roh (u8) lassen und erst das Endergebnis durch 255 teilen:
    // 3 Multiplikationen statt 12 Divisionen pro Pixel.
    let tap = |xx: u32, yy: u32| -> [f32; 3] {
        let idx = ((yy * cw + xx) * 4) as usize;
        if idx + 2 >= px.len() {
            return [13.0, 13.0, 26.0];
        }
        [px[idx] as f32, px[idx + 1] as f32, px[idx + 2] as f32]
    };
    let c00 = tap(x0, y0);
    let c10 = tap(x1, y0);
    let c01 = tap(x0, y1);
    let c11 = tap(x1, y1);
    let mut out = [0.0f32; 3];
    for i in 0..3 {
        let top = c00[i] + (c10[i] - c00[i]) * tx;
        let bot = c01[i] + (c11[i] - c01[i]) * tx;
        out[i] = (top + (bot - top) * ty) * (1.0 / 255.0);
    }
    out
}

fn render_droste(
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    ctx: &FrameCtx,
    x: f32,
    y: f32,
    asp: f32,
    cover: Option<&(u32, u32, Vec<u8>)>,
) -> [f32; 3] {
    let scale_ln = ctx.droste_ln_scale;
    let twist = 0.35 + p.mid * 0.2;
    let zoom_phase = (p.time * 0.045 * (1.0 + p.bass * 0.4)).fract();
    let r = (x * x + y * y).sqrt();
    let a = y.atan2(x);
    let lr = (r.max(0.0001)).ln() / scale_ln - zoom_phase;
    let rn = lr.floor();
    let rf = lr - rn;
    let ang = a + rn * twist + rf * twist * 0.35;
    let rad = ((rf - 1.0) * scale_ln).exp() * 0.5;
    let (sin_a, cos_a) = ang.sin_cos();
    let sx = cos_a * rad;
    let sy = sin_a * rad;
    let tuv_u = (sx / asp.max(0.1)) * 0.5 + 0.5;
    let tuv_v = sy * 0.5 + 0.5;
    let col = match cover {
        Some(c) => sample_cover_bilinear(c, tuv_u, tuv_v),
        None => scale3(pal[0], 0.22),
    };
    let _ = p.kick;
    let center_fade = smoothstep(0.0, 0.06, r);
    let outer_fade = 1.0 - smoothstep(0.72, 1.05, r);
    let bg = scale3(pal[0], 0.22);
    mix3(bg, col, (center_fade * outer_fade).clamp(0.0, 1.0))
}

// ── Hash/Noise (Port der GLSL-Helfer aus shaderScenes.ts COMMON) ────────

fn hash12(x: f32, y: f32) -> f32 {
    let mut p = [(x * 0.1031).fract(), (y * 0.1031).fract(), (x * 0.1031).fract()];
    let d = p[0] * (p[1] + 33.33) + p[1] * (p[2] + 33.33) + p[2] * (p[0] + 33.33);
    let q0 = p[0] + d;
    let q1 = p[1] + d;
    let q2 = p[2] + d;
    ((q0 + q1) * q2).fract()
}

fn vnoise(x: f32, y: f32) -> f32 {
    let ix = x.floor();
    let iy = y.floor();
    let fx = x - ix;
    let fy = y - iy;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uy = fy * fy * (3.0 - 2.0 * fy);
    let a = hash12(ix, iy);
    let b = hash12(ix + 1.0, iy);
    let c = hash12(ix, iy + 1.0);
    let d = hash12(ix + 1.0, iy + 1.0);
    a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

fn fbm2(x: f32, y: f32) -> f32 {
    fbm2_n(x, y, 4)
}

fn fbm2_n(x: f32, y: f32, octaves: usize) -> f32 {
    let mut v = 0.0f32;
    let mut amp = 0.5f32;
    let (mut px, mut py) = (x, y);
    for _ in 0..octaves {
        v += amp * vnoise(px, py);
        px *= 2.03;
        py *= 2.03;
        amp *= 0.5;
    }
    v
}

/// Prozedurales Fallback-Muster (Electron `procPattern`, uv im
/// [0,asp]×[0,1]-Raum) für Szenen ohne Cover. Die Blob-Mittelpunkte/Radien
/// sind deterministische Konstanten → einmalig als Tabelle, statt pro
/// Pixel 15× `hash12` zu rechnen.
fn proc_blobs() -> &'static [(f32, f32, f32); 5] {
    static BLOBS: std::sync::OnceLock<[(f32, f32, f32); 5]> = std::sync::OnceLock::new();
    BLOBS.get_or_init(|| {
        let mut out = [(0.0f32, 0.0f32, 0.0f32); 5];
        for (i, e) in out.iter_mut().enumerate() {
            let fi = i as f32;
            *e = (
                hash12(fi * 3.1, 7.7),
                hash12(fi * 5.3, 2.9),
                0.12 + hash12(fi * 9.7, 4.3) * 0.25,
            );
        }
        out
    })
}

fn proc_pattern(ex: f32, ey: f32, pal: [[f32; 3]; 3]) -> [f32; 3] {
    let mut col = mix3(pal[0], pal[1], ey.clamp(0.0, 1.0));
    for &(cx, cy, r) in proc_blobs().iter() {
        let d = ((ex - cx).powi(2) + (ey - cy).powi(2)).sqrt();
        let m = (1.0 - smoothstep(r * 0.3, r, d)) * 0.7;
        col = mix3(col, pal[2], m);
    }
    col
}

fn sample_or_proc(
    cover: Option<&(u32, u32, Vec<u8>)>,
    u: f32,
    v: f32,
    ex: f32,
    ey: f32,
    pal: [[f32; 3]; 3],
) -> [f32; 3] {
    match cover {
        Some(c) => sample_cover_bilinear(c, u, v),
        None => proc_pattern(ex, ey, pal),
    }
}

fn rot2(a: f32, x: f32, y: f32) -> (f32, f32) {
    // GLSL mat2(c,-s,s,c) * v (spaltenmajor) = (c*x + s*y, -s*x + c*y)
    let (s, c) = a.sin_cos();
    (c * x + s * y, -s * x + c * y)
}

// ── Neue Formel-Szenen (Port shaderScenes.ts: Linse/Metaballs/Rorschach) ─
// Koordinaten: x∈[-asp,asp], y∈[-1,1] (wie die bisherigen Szenen);
// ex/ey rechnen in den Electron-uv-Raum [0,asp]×[0,1] um.

fn render_lens(
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    x: f32,
    y: f32,
    asp: f32,
    cover: Option<&(u32, u32, Vec<u8>)>,
) -> [f32; 3] {
    let ex = x * 0.5 + 0.5 * asp;
    let ey = y * 0.5 + 0.5;
    let (cx, cy) = (0.5 * asp, 0.52f32);
    let (qx, qy) = (ex - cx, ey - cy);
    let r = (qx * qx + qy * qy).sqrt();
    let lens_strength = 0.45 + p.bass_hold * 0.95;
    let event_r = 0.055 + p.bass_hold * 0.12;
    let bend = lens_strength * 0.22 / (r + 0.05);
    let swirl = lens_strength * 1.3 * (-r * 3.0).exp();
    let (bx0, by0) = rot2(swirl, qx, qy);
    let k = 1.0 + bend * 0.32;
    let (bx, by) = (bx0 * k, by0 * k);
    let samp_u = (bx + cx) / asp.max(0.1);
    let samp_v = by + cy;
    let mut col = sample_or_proc(cover, samp_u, samp_v, samp_u * asp, samp_v, pal);
    for v in col.iter_mut() {
        *v *= 0.85;
    }
    // Sternenfeld im gebogenen Raum
    let cellx = (bx * 160.0).floor();
    let celly = (by * 160.0).floor();
    let hcell = hash12(cellx, celly);
    if hcell >= 0.997 {
        let star = 0.5 + 0.5 * (p.time * 2.0 + hcell * 40.0).sin();
        let m = star * smoothstep(event_r * 1.2, event_r * 2.2, r);
        col[0] += 0.9 * m;
        col[1] += 0.95 * m;
        col[2] += 1.0 * m;
    }
    // Akkretionsring + Flare (Pitch ≈ Mitten, Flare ≈ Kick)
    let ring_col = mix3(pal[2], pal[1], p.mid.clamp(0.0, 1.0));
    let ring_d = (r - event_r * 1.35).abs();
    let ring = (-ring_d * ring_d * 900.0).exp()
        * (0.7 + 0.3 * (qy.atan2(qx) * 3.0 + p.time * 1.7).sin());
    let flare = p.kick * (-r * 5.0).exp() * 1.4;
    for i in 0..3 {
        col[i] += ring_col[i] * (ring * 1.1 + flare);
    }
    // Ereignishorizont schwarz
    let horizon = 1.0 - smoothstep(event_r * 0.88, event_r * 1.02, r);
    col = mix3(col, [0.0, 0.0, 0.0], horizon);
    let vig = 1.0 - smoothstep(0.6, 1.25, r);
    scale3(col, 0.5 + 0.55 * vig)
}

/// Ein Metaball mit pro Frame vorab berechneten Parametern (Position,
/// Gewicht, `1/σ²` und Abschneide-Radius²). Vorher liefen pro Pixel fünf
/// Finite-Differenz-Auswertungen mit je sieben `hash12`-Aufrufen.
#[derive(Debug, Clone, Copy)]
struct Metaball {
    bx: f32,
    by: f32,
    w: f32,
    inv_s2: f32,
    cutoff2: f32,
}

fn metaball_balls(time: f32, kick_push: f32, melt: f32) -> [Metaball; 7] {
    let mut out = [Metaball { bx: 0.0, by: 0.0, w: 0.0, inv_s2: 0.0, cutoff2: 0.0 }; 7];
    for (i, b) in out.iter_mut().enumerate() {
        let fi = i as f32;
        let speed = (0.22 + hash12(fi * 3.7, 1.7) * 0.55) * (1.0 - melt * 0.55);
        let rad = (0.1 + hash12(fi * 7.1, 9.3) * 0.27) * (1.0 + kick_push * 0.4) * (1.0 - melt * 0.45);
        let ph = hash12(fi * 5.3, 4.1) * std::f32::consts::TAU;
        let dir = if (fi % 2.0) < 1.0 { 1.0 } else { -1.0 };
        let bx = (ph + time * speed * dir).cos() * rad;
        let by = (ph + time * speed * 0.83 * dir).sin() * rad;
        let w = 0.55 + hash12(fi * 3.3, 8.8) * 0.9;
        let sigma = 0.11 + hash12(fi * 6.1, 2.2) * 0.1 + melt * 0.05;
        *b = Metaball {
            bx,
            by,
            w,
            inv_s2: 1.0 / (sigma * sigma),
            // exp(-9) ≈ 1e-4 jenseits von 4,24σ: Beitrag gegenüber der
            // Schwelle (0,3..0,6) vernachlässigbar, spart aber exp() in
            // den bildfernen Bereichen.
            cutoff2: 18.0 * sigma * sigma,
        };
    }
    out
}

/// Feld + analytischer Gradient in einem Pass (Gauß-Ableitung +
/// Ripple-Ableitung), statt vier zusätzlicher Finite-Differenz-Felder.
fn metaball_field_grad(balls: &[Metaball; 7], px: f32, py: f32, time: f32, vibrato: f32) -> (f32, f32, f32) {
    let (mut f, mut gx, mut gy) = (0.0f32, 0.0f32, 0.0f32);
    for b in balls.iter() {
        let dx = px - b.bx;
        let dy = py - b.by;
        let d2 = dx * dx + dy * dy;
        if d2 > b.cutoff2 {
            continue;
        }
        let e = b.w * (-d2 * b.inv_s2 * 0.5).exp();
        f += e;
        gx += e * (-dx * b.inv_s2);
        gy += e * (-dy * b.inv_s2);
    }
    let r = (px * px + py * py).sqrt();
    let ph = r * 46.0 - time * 26.0;
    let (sin_p, cos_p) = ph.sin_cos();
    f += sin_p * 0.02 * vibrato;
    let dc = cos_p * 0.02 * vibrato * 46.0 / r.max(1e-4);
    gx += dc * px;
    gy += dc * py;
    (f, gx, gy)
}

fn render_metaballs(p: &SceneParams, pal: [[f32; 3]; 3], ctx: &FrameCtx, x: f32, y: f32, asp: f32) -> [f32; 3] {
    let ex = x * 0.5 + 0.5 * asp;
    let ey = y * 0.5 + 0.5;
    let px = ex - 0.5 * asp;
    let py = (ey - 0.52) * 1.35;
    let core = p.bass_hold.clamp(0.0, 1.0);
    let thr = 0.62 - core * 0.3;
    let (f, fx1, fy1) = metaball_field_grad(&ctx.balls, px, py, p.time, 0.3 + 0.7 * p.hat);
    let mut n = [-fx1 * 6.0, -fy1 * 6.0, 1.0f32];
    let nl = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(0.0001);
    for v in n.iter_mut() {
        *v /= nl;
    }
    let l = [0.45f32, 0.65, 0.8];
    let ll = (l[0] * l[0] + l[1] * l[1] + l[2] * l[2]).sqrt();
    let ln = [l[0] / ll, l[1] / ll, l[2] / ll];
    let diff = (n[0] * ln[0] + n[1] * ln[1] + n[2] * ln[2]).clamp(0.0, 1.0);
    let mut hv = [ln[0], ln[1], ln[2] + 1.0];
    let hl = (hv[0] * hv[0] + hv[1] * hv[1] + hv[2] * hv[2]).sqrt().max(0.0001);
    for v in hv.iter_mut() {
        *v /= hl;
    }
    let spec = (n[0] * hv[0] + n[1] * hv[1] + n[2] * hv[2]).clamp(0.0, 1.0).powi(42);
    let fres = (1.0 - n[2].clamp(0.0, 1.0)).powi(3);
    let env = mix3(pal[1], pal[2], (n[1] * 0.5 + 0.5).clamp(0.0, 1.0));
    let mut chrome = scale3(env, 0.22 + 0.85 * diff);
    for i in 0..3 {
        chrome[i] += spec + fres * pal[2][i] * 0.75;
    }
    let bg = mix3(scale3(pal[0], 0.35), scale3(pal[0], 0.12), ey.clamp(0.0, 1.0));
    let mask = smoothstep(thr, thr + 0.07, f);
    let mut col = mix3(bg, chrome, mask);
    let glow = (1.0 - smoothstep(thr, thr + 0.3, f)) * 0.12;
    for i in 0..3 {
        col[i] += pal[2][i] * glow;
    }
    col
}

fn render_rorschach(p: &SceneParams, pal: [[f32; 3]; 3], x: f32, y: f32, asp: f32) -> [f32; 3] {
    let ex = x * 0.5 + 0.5 * asp;
    let ey = y * 0.5 + 0.5;
    let px0 = (ex - 0.5 * asp).abs();
    let py0 = ey - 0.52;
    let expand = (p.mid * 0.65 + p.energy * 0.35 + p.hat * 0.15).clamp(0.0, 1.0);
    let scale = 3.4 + (1.55 - 3.4) * expand;
    let (qx0, qy0) = (px0 * scale, py0 * scale);
    // Warp-Felder mit 3 statt 4 Oktaven (visuell praktisch gleich,
    // ~25 % der Warp-Kosten). Der Snare-Term ist nur bei Snare > 0 aktiv.
    let warp_x = fbm2_n(qx0 + p.time * 0.03, qy0 - p.time * 0.021, 3);
    let warp_y = fbm2_n(qx0 + 5.2 - p.time * 0.017, qy0 + 1.3 - p.time * 0.026, 3);
    let k = 0.55 + 0.5 * p.mid.clamp(0.0, 1.0);
    let qx = qx0 + (warp_x - 0.5) * k;
    let qy = qy0 + (warp_y - 0.5) * k;
    let v = fbm2(qx * 1.4, qy * 1.4);
    let density = p.bass_hold.clamp(0.0, 1.0);
    let mut ink = smoothstep(0.62 - density * 0.22, 0.78, v + (warp_x - 0.5) * 0.35);
    if p.snare > 0.02 {
        ink += p.snare * smoothstep(0.55, 0.9, fbm2(qx * 4.0 - p.time * 0.5, qy * 4.0 - p.time * 0.5)) * 0.3;
    }
    ink = ink.clamp(0.0, 1.0);
    let bg = mix3(scale3(pal[0], 0.3), scale3(pal[0], 0.55), ey.clamp(0.0, 1.0));
    // Tintenfarbe aus der Dichte statt eines vierten fbm-Feldes.
    let ink_col = mix3(scale3(pal[1], 0.55), scale3(pal[2], 0.7), v);
    let mut col = mix3(bg, ink_col, ink);
    let r = (px0 * px0 + py0 * py0).sqrt();
    let vig = 1.0 - smoothstep(0.6, 1.3, r);
    col = scale3(col, 0.55 + 0.45 * vig);
    let _ = &mut col;
    col
}

// ── Vektor-Szenen (Canvas-Ports als Rasterizer in den RGBA-Puffer) ───────

fn blend_px(out: &mut [u8], w: u32, h: u32, x: i32, y: i32, col: [f32; 3], alpha: f32) {
    if alpha <= 0.0 {
        return;
    }
    if x < 0 || y < 0 || x as u32 >= w || y as u32 >= h {
        return;
    }
    let idx = ((y as u32 * w + x as u32) * 4) as usize;
    if idx + 2 >= out.len() {
        return;
    }
    // Fast-Path deckend (Sky-Fills, Kachel-Pass, Sonne …): direkt schreiben
    // statt Float-Blend mit Runden pro Kanal.
    if alpha >= 1.0 {
        put(&mut out[idx..idx + 4], col);
        return;
    }
    let a = alpha.clamp(0.0, 1.0);
    for i in 0..3 {
        out[idx + i] = (out[idx + i] as f32 * (1.0 - a) + col[i].clamp(0.0, 1.0) * 255.0 * a).round() as u8;
    }
    out[idx + 3] = 255;
}

fn stamp_disc(out: &mut [u8], w: u32, h: u32, cx: f32, cy: f32, r: f32, col: [f32; 3], alpha: f32) {
    if alpha <= 0.0 || r <= 0.0 {
        return;
    }
    let ri = r.ceil() as i32;
    let cxr = cx.round() as i32;
    let cyr = cy.round() as i32;
    let r2 = r * r;
    // Zeilen-Spannen statt Quadrat-Schleife: nur Pixel im Kreis werden
    // besucht, Bounds-Checks laufen einmal pro Zeile.
    let cr = (col[0].clamp(0.0, 1.0) * 255.0, col[1].clamp(0.0, 1.0) * 255.0, col[2].clamp(0.0, 1.0) * 255.0);
    for dy in -ri..=ri {
        let py = cyr + dy;
        if py < 0 || py as u32 >= h {
            continue;
        }
        let rem = r2 - (dy * dy) as f32;
        if rem < 0.0 {
            continue;
        }
        let dx_max = rem.sqrt().floor() as i32;
        let x0 = (cxr - dx_max).max(0);
        let x1 = (cxr + dx_max).min(w as i32 - 1);
        if x1 < x0 {
            continue;
        }
        let row_off = (py as u32 * w) as usize * 4;
        for px in x0..=x1 {
            let dx = px - cxr;
            let d2 = (dx * dx + dy * dy) as f32;
            if d2 > r2 {
                continue;
            }
            let fall = 1.0 - d2 / r2;
            let a = (alpha * (0.35 + 0.65 * fall)).clamp(0.0, 1.0);
            let idx = row_off + (px as usize) * 4;
            if idx + 2 >= out.len() {
                continue;
            }
            if a >= 1.0 {
                put(&mut out[idx..idx + 4], col);
            } else {
                out[idx] = (out[idx] as f32 * (1.0 - a) + cr.0 * a).round() as u8;
                out[idx + 1] = (out[idx + 1] as f32 * (1.0 - a) + cr.1 * a).round() as u8;
                out[idx + 2] = (out[idx + 2] as f32 * (1.0 - a) + cr.2 * a).round() as u8;
                out[idx + 3] = 255;
            }
        }
    }
}

fn stamp_line(
    out: &mut [u8],
    w: u32,
    h: u32,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    col: [f32; 3],
    alpha: f32,
    width: f32,
) {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len = (dx * dx + dy * dy).sqrt();
    let r = width * 0.5;
    // Schrittweite an den Radius koppeln: Bei 0,7 px stempeln dicke Linien
    // jeden Punkt vielfach übereinander (Alpha-Akkumulation sättigt
    // ohnehin). r*0,35 hält die Überdeckung glatt und spart ~1/3 Stempel.
    let step = (r * 0.35).max(0.7);
    let steps = ((len / step).ceil() as i32).max(1);
    for s in 0..=steps {
        let t = s as f32 / steps as f32;
        stamp_disc(out, w, h, x0 + dx * t, y0 + dy * t, r, col, alpha);
    }
}

fn fill_all(out: &mut [u8], col: [f32; 3]) {
    for px in out.chunks_mut(4) {
        put(px, col);
    }
}

/// Eine komplette Zeile deckend mit einer Farbe füllen (direkter Slice-
/// Zugriff statt `blend_px` pro Pixel).
fn fill_row(out: &mut [u8], w: u32, y: u32, col: [f32; 3]) {
    let start = (y * w * 4) as usize;
    let end = start + (w * 4) as usize;
    if end > out.len() {
        return;
    }
    for px in out[start..end].chunks_mut(4) {
        put(px, col);
    }
}

/// XY-Oszilloskop: Lissajous-Kurve (Mono-Phase, wie Electron xyMonoPoint)
/// mit Phosphor-Glow – als gestempelte Punkte direkt gerastert.
fn render_xy(out: &mut [u8], w: u32, h: u32, p: &SceneParams, pal: [[f32; 3]; 3]) {
    fill_all(out, [0.016, 0.024, 0.04]);
    let (wf, hf) = (w as f32, h as f32);
    let phase = p.time * std::f32::consts::TAU * 2.0; // ~120 BPM
    let morph = 0.5 + 0.5 * (p.time * std::f32::consts::TAU / 8.0).sin();
    let ratio_a = 3.0 + morph * 2.0;
    let ratio_b = 2.0 + morph;
    let phase_off = 0.6 + (p.time * 0.4).sin() * 0.9;
    let focus_r = hf.min(wf) * (0.3 + 0.06 * p.mid);
    let side = (p.mid * 0.6 + p.hat * 0.4).clamp(0.0, 1.0);
    let (cx, cy) = (wf / 2.0, hf / 2.0);
    let points = 260;
    let mut pts: Vec<(f32, f32)> = Vec::with_capacity(points + 1);
    for i in 0..=points {
        let ph = phase + (i as f32 / points as f32) * std::f32::consts::TAU;
        let px = (ratio_a * ph + phase_off).sin().clamp(-1.0, 1.0) * focus_r * (0.72 + side * 0.5);
        let py = (ratio_b * ph).sin().clamp(-1.0, 1.0) * focus_r;
        pts.push((cx + px, cy + py));
    }
    for seg in pts.windows(2) {
        stamp_line(out, w, h, seg[0].0, seg[0].1, seg[1].0, seg[1].1, pal[2], 0.28, 6.0);
    }
    for seg in pts.windows(2) {
        stamp_line(out, w, h, seg[0].0, seg[0].1, seg[1].0, seg[1].1, [1.0, 1.0, 1.0], 0.9, 2.0);
    }
}

/// Halftone/Pop-Art: drei gedrehte Punktraster (15°/45°/75°) über dem Cover.
fn render_halftone(
    out: &mut [u8],
    w: u32,
    h: u32,
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    cover: Option<&(u32, u32, Vec<u8>)>,
) {
    let bg = mix3(pal[0], [0.08, 0.08, 0.1], 0.65);
    fill_all(out, bg);
    let (wf, hf) = (w as f32, h as f32);
    let asp = wf / hf.max(1.0);
    let cell = (hf.min(wf) / 64.0).clamp(7.0, 18.0);
    let pump = 1.0 + p.kick * 0.45 + p.hat * 0.12;
    let shift = p.snare * cell * 0.35;
    let layers: [(f32, usize, [f32; 3]); 3] = [
        (15.0f32.to_radians(), 0, pal[0]),
        (45.0f32.to_radians(), 1, pal[2]),
        (75.0f32.to_radians(), 2, pal[1]),
    ];
    let diag = (wf * wf + hf * hf).sqrt();
    let alpha = (0.88 * p.intensity).clamp(0.0, 1.0);
    for (angle, channel, color) in layers {
        let (cos_a, sin_a) = (angle.cos(), angle.sin());
        let mut gy = -diag / 2.0;
        while gy < diag / 2.0 {
            let mut gx = -diag / 2.0;
            while gx < diag / 2.0 {
                let rx = gx * cos_a - gy * sin_a + wf / 2.0 + shift;
                let ry = gx * sin_a + gy * cos_a + hf / 2.0 + shift * 0.4;
                if rx >= -cell && ry >= -cell && rx <= wf + cell && ry <= hf + cell {
                    let sample = sample_or_proc(cover, rx / wf, ry / hf, (rx / wf) * asp, ry / hf, pal);
                    let ink = 1.0 - sample[channel].clamp(0.0, 1.0);
                    let radius = ink * cell * 0.62 * pump;
                    if radius >= 0.5 {
                        let cx = rx + (channel as f32 - 1.0) * cell * 0.12;
                        stamp_disc(out, w, h, cx, ry, radius, color, alpha);
                    }
                }
                gx += cell;
            }
            gy += cell;
        }
    }
}

/// Quadrat-Helfer für die Kachel-Welle: füllt ein Kachel-Quad (Top-Kante
/// um `lift` angehoben und um `skew` versetzt) per Callback.
fn fill_tile<F: FnMut(f32, f32, i32, i32)>(
    w: u32,
    tx: f32,
    ty: f32,
    tw: f32,
    th: f32,
    lift: f32,
    skew: f32,
    mut f: F,
) {
    let x_min = (tx.min(tx + skew).floor() as i32 - 1).max(0);
    let x_max = (tx + tw).max(tx + tw + skew).ceil() as i32 + 1;
    let y_min = ((ty + lift).floor() as i32 - 1).max(0);
    let y_max = (ty + th).ceil() as i32 + 1;
    let inv_th = 1.0 / (th - lift).max(0.001);
    let inv_tw = 1.0 / tw.max(0.001);
    for py in y_min..=y_max {
        let v = (py as f32 - (ty + lift)) * inv_th;
        if !(0.0..=1.0).contains(&v) {
            continue;
        }
        let left_x = tx + skew * (1.0 - v);
        for px in x_min..=x_max {
            let u = (px as f32 - left_x) * inv_tw;
            if (0.0..=1.0).contains(&u) {
                f(u, v, px, py);
            }
        }
    }
    let _ = w;
}

/// Cover-Kachel-Welle: Kacheln heben/scheren wellenförmig über der Zeit,
/// mit Kick-Ringpuls (zustandsfreie Näherung der Electron-Wave-Simulation).
fn render_tilewave(
    out: &mut [u8],
    w: u32,
    h: u32,
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    cover: Option<&(u32, u32, Vec<u8>)>,
) {
    let bg = mix3(pal[0], [0.0, 0.0, 0.0], 0.65);
    fill_all(out, bg);
    let (wf, hf) = (w as f32, h as f32);
    let cols = ((wf / 120.0).round() as i32).clamp(8, 16) as usize;
    let rows = ((hf / 120.0).round() as i32).clamp(5, 9) as usize;
    let tw = wf / cols as f32;
    let th = hf / rows as f32;
    let tile_hvel = |c: usize, r: usize, time: f32, bass: f32, kick: f32| -> (f32, f32) {
        let phase = (c as f32 * 0.85 + r as f32 * 0.6) - time * (1.6 + bass * 2.2);
        let mut hgt = 0.5 + 0.5 * phase.sin();
        let dc = (((c as f32 - cols as f32 / 2.0) / cols as f32).powi(2)
            + ((r as f32 - rows as f32 / 2.0) / rows as f32).powi(2))
        .sqrt();
        let ring_phase = (time * 0.45).fract();
        let ring = kick * (-((dc - ring_phase * 0.9).powi(2)) * 30.0).exp() * 0.9;
        hgt = (hgt + ring).clamp(0.0, 1.3);
        let vel = phase.cos() * 1.2;
        (hgt, vel)
    };
    // Schlagschatten-Pass
    for r in 0..rows {
        for c in 0..cols {
            let (hgt, vel) = tile_hvel(c, r, p.time, p.bass, p.kick);
            let lift = -hgt * th * 0.42 - p.bass * th * 0.1 + th * 0.1;
            let skew = vel * tw * 0.06;
            fill_tile(w, c as f32 * tw, r as f32 * th, tw, th, lift, skew, |_, _, px, py| {
                blend_px(out, w, h, px, py, [0.0, 0.0, 0.0], 0.28);
            });
        }
    }
    for r in 0..rows {
        for c in 0..cols {
            let (hgt, vel) = tile_hvel(c, r, p.time, p.bass, p.kick);
            let lift = -hgt * th * 0.42 - p.bass * th * 0.1;
            let skew = vel * tw * 0.08;
            let shade = 0.72 + 0.5 * hgt;
            fill_tile(w, c as f32 * tw, r as f32 * th, tw, th, lift, skew, |u, v, px, py| {
                let sample = match cover {
                    Some(cv) => sample_cover(cv, (c as f32 + u) / cols as f32, (r as f32 + v) / rows as f32),
                    None => {
                        let t = hash12(c as f32 * 3.1, r as f32 * 7.7);
                        mix3(pal[0], pal[2], t)
                    }
                };
                let glow = p.hat * vel.abs() * 0.25;
                let mut col = scale3(sample, shade);
                if u < 0.03 || v < 0.03 {
                    for i in 0..3 {
                        col[i] += 0.13;
                    }
                }
                if (v < 0.04) && vel.abs() > 0.55 && p.hat > 0.35 {
                    for i in 0..3 {
                        col[i] += glow;
                    }
                }
                blend_px(out, w, h, px, py, col, 1.0);
                let _ = (px, py);
            });
        }
    }
}

fn band_at(bands: &[f32; BAND_COUNT], t: f32) -> f32 {
    let pos = (t.clamp(0.0, 1.0) * (BAND_COUNT as f32 - 1.0)).max(0.0);
    let i = (pos.floor() as usize).min(BAND_COUNT - 1);
    let j = (i + 1).min(BAND_COUNT - 1);
    let fr = pos - i as f32;
    bands[i] * (1.0 - fr) + bands[j] * fr
}

/// FFT-Terrain-Überflug: Synthwave-Himmel/Sonne + perspektivische
/// Linien aus den Bändern (zustandsfreie Näherung mit Scroll-Wellen).
fn render_terrain(out: &mut [u8], w: u32, h: u32, p: &SceneParams, pal: [[f32; 3]; 3]) {
    let (wf, hf) = (w as f32, h as f32);
    let horizon = hf * 0.62;
    let sky_top = scale3(pal[0], 0.55);
    let sky_mid = scale3(pal[1], 0.85);
    let sky_low = scale3(pal[2], 0.95);
    // Himmel + Boden sind zeilenweise konstant → parallel pro Zeile füllen
    // statt 130k `blend_px`-Aufrufe (Vektor-Szenen waren ein-threadig).
    let row_bytes = (w * 4) as usize;
    out.par_chunks_mut(row_bytes).enumerate().for_each(|(row, bytes)| {
        let y = row as f32;
        let col = if y < horizon {
            let t = y / horizon.max(1.0);
            if t < 0.7 {
                mix3(sky_top, sky_mid, t / 0.7)
            } else {
                mix3(sky_mid, sky_low, (t - 0.7) / 0.3)
            }
        } else {
            scale3(pal[0], 0.38)
        };
        for px in bytes.chunks_mut(4).take(w as usize) {
            put(px, col);
        }
    });
    // Sonne mit Horizont-Schlitzen
    let sun_r = hf.min(wf) * 0.24;
    let (sx, sy) = (wf / 2.0, horizon);
    let x0 = ((sx - sun_r).floor() as i32).max(0);
    let x1 = (sx + sun_r).ceil() as i32;
    let y0 = ((sy - sun_r).floor() as i32).max(0);
    let y1 = (sy + sun_r).ceil() as i32;
    let dark = scale3(pal[0], 0.55);
    for py in y0..=y1 {
        for px in x0..=x1 {
            let dx = px as f32 - sx;
            let dy = py as f32 - sy;
            if dx * dx + dy * dy <= sun_r * sun_r {
                let mut slat = false;
                for i in 0..3 {
                    let band_y = sy + sun_r * (0.25 + i as f32 * 0.22);
                    let thick = 3.0 + i as f32 * 4.0;
                    if (py as f32) > band_y && (py as f32) < band_y + thick {
                        slat = true;
                    }
                }
                if slat {
                    blend_px(out, w, h, px, py, dark, 0.9);
                } else {
                    let t = ((sy + sun_r - py as f32) / (2.0 * sun_r.max(1.0))).clamp(0.0, 1.0);
                    blend_px(out, w, h, px, py, mix3(pal[2], pal[1], 1.0 - t), 1.0);
                }
            }
        }
    }
    // Terrain-Linien (fern → nah für korrekte Überdeckung)
    let rows = 40usize;
    let cols = 48usize;
    for ri in 0..rows {
        let fr = ri as f32 / (rows - 1) as f32; // 0 fern, 1 nah
        if fr < 0.3 && ri % 2 == 1 {
            continue;
        }
        let y_base = horizon + (hf - horizon) * fr.powf(1.75);
        let spread = 0.3 + 0.85 * fr;
        let max_h = (hf - horizon) * (0.14 + 0.5 * fr);
        let col = mix3(pal[1], pal[2], fr);
        let alpha = 0.34 + 0.66 * fr;
        let width = 1.2 + 2.2 * fr;
        let mut prev: Option<(f32, f32)> = None;
        for ci in (0..cols).step_by(2) {
            let u = ci as f32 / (cols - 1) as f32;
            let mut v = band_at(&p.bands, u);
            if u < 0.25 {
                v *= 1.0 + p.bass * 0.7;
            }
            v *= 0.65 + 0.35 * (fr * 28.0 - p.time * 7.0).sin();
            v += 0.10 * (u * 30.0 - p.time * 3.0 + fr * 12.0).sin();
            v = v.clamp(0.0, 1.0);
            let px = wf / 2.0 + (u - 0.5) * wf * spread * 1.2;
            let py = y_base - v * max_h * (0.35 + 0.65 * fr);
            if let Some((qx, qy)) = prev {
                stamp_line(out, w, h, qx, qy, px, py, col, alpha, width);
            }
            prev = Some((px, py));
        }
    }
}

/// Rutt-Etra-Liniengebirge: Scanlines, deren Höhe aus der
/// Cover-Luminanz (bzw. einer Sin-Welle) kommt.
fn render_rutetra(
    out: &mut [u8],
    w: u32,
    h: u32,
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    cover: Option<&(u32, u32, Vec<u8>)>,
) {
    fill_all(out, scale3(pal[0], 0.28));
    let (wf, hf) = (w as f32, h as f32);
    let rows = ((hf / 12.0).round() as usize).clamp(28, 84);
    let segs = ((wf / 14.0).round() as usize).clamp(22, 96);
    let amp = hf.min(wf) * 0.17 * (1.0 + p.kick * 0.9);
    // Spektraler Schwerpunkt aus den Bändern
    let (mut sum, mut weighted) = (0.0f32, 0.0f32);
    for (i, b) in p.bands.iter().enumerate() {
        let v = b.clamp(0.0, 1.0);
        sum += v;
        weighted += v * i as f32;
    }
    let centroid = if sum <= 1e-6 {
        0.5
    } else {
        (weighted / sum / (BAND_COUNT as f32 - 1.0)).clamp(0.0, 1.0)
    };
    let top_y = hf * 0.16;
    let span_y = hf * 0.74;
    for ri in 0..rows {
        let fv = if rows == 1 { 0.0 } else { ri as f32 / (rows - 1) as f32 };
        let y0 = top_y + fv * span_y;
        let col = mix3(pal[1], pal[2], fv);
        let alpha = (0.16 + 0.6 * fv * p.intensity).clamp(0.0, 1.0);
        let width = 1.0 + fv * 1.4;
        let mut prev: Option<(f32, f32)> = None;
        for si in 0..segs {
            let fu = if segs == 1 { 0.0 } else { si as f32 / (segs - 1) as f32 };
            let bright = match cover {
                Some(cv) => {
                    let s = sample_cover(cv, fu, fv);
                    s[0] * 0.299 + s[1] * 0.587 + s[2] * 0.114
                }
                None => 0.35 + 0.3 * (fu * 9.0 + p.time * 0.7 + fv * 5.0).sin() * (0.4 + p.bass),
            };
            let wave = 1.0 + 0.22 * p.bass * (fu * 14.0 - p.time * 2.2).sin();
            let z = bright.clamp(0.0, 1.0) * wave;
            let px = fu * wf + z * (centroid - 0.5) * wf * 0.08;
            let py = y0 - z * amp * (0.35 + 0.65 * fv);
            if let Some((qx, qy)) = prev {
                stamp_line(out, w, h, qx, qy, px, py, col, alpha, width);
            }
            prev = Some((px, py));
        }
    }
}

// ── Slice D: zustandsbehaftete Szenen + Typo-Wortwahl ────────────────────
// Port der reinen Logik aus `viz13Logic.ts` (Ringbuffer, Gray-Scott,
// Typo-Wort) und der Canvas-Szenen aus `canvas13Scenes.ts`/`illuminatiScene.ts`.
// Gray-Scott und Slit-Scan halten ihren Zustand im Renderer-Thread
// (`StatefulScenes`); `render_scene_into` bleibt für sie mit einem
// statischen Fallback nutzbar (Tests).

/// JS-`hash01` aus viz13Logic.ts: fract(sin(n·127.1+311.7)·43758.5453123).
fn hash01_js(n: f32) -> f32 {
    let x = (n * 127.1 + 311.7).sin() * 43758.5453123;
    x - x.floor()
}

/// Fester Ringpuffer (Electron `RingBuffer`): Ältestes wird überschrieben,
/// Index 0 in `get_from_newest` = neuestes Element.
#[derive(Debug)]
pub struct RingBuffer<T: Copy> {
    items: Vec<Option<T>>,
    head: usize,
    count: usize,
}

impl<T: Copy> RingBuffer<T> {
    pub fn new(capacity: usize) -> Self {
        Self {
            items: vec![None; capacity.max(1)],
            head: 0,
            count: 0,
        }
    }
    pub fn capacity(&self) -> usize {
        self.items.len()
    }
    pub fn len(&self) -> usize {
        self.count
    }
    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
    pub fn push(&mut self, value: T) {
        self.items[self.head] = Some(value);
        self.head = (self.head + 1) % self.items.len();
        if self.count < self.items.len() {
            self.count += 1;
        }
    }
    pub fn get_from_newest(&self, index: usize) -> Option<T> {
        if index >= self.count {
            return None;
        }
        let cap = self.items.len();
        let pos = (self.head + cap - 1 - index) % cap;
        self.items[pos]
    }
    pub fn newest(&self) -> Option<T> {
        self.get_from_newest(0)
    }
    pub fn clear(&mut self) {
        self.head = 0;
        self.count = 0;
        self.items.iter_mut().for_each(|i| *i = None);
    }
    /// Neueste zuerst.
    pub fn to_array_newest_first(&self) -> Vec<T> {
        (0..self.count)
            .filter_map(|i| self.get_from_newest(i))
            .collect()
    }
}

// ── Gray-Scott (Reaktion-Diffusion, Port viz13Logic.ts) ──────────────────

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GrayScottParams {
    pub f: f32,
    pub k: f32,
}

pub const GS_POINTS: GrayScottParams = GrayScottParams { f: 0.01, k: 0.05 };
pub const GS_LABYRINTH: GrayScottParams = GrayScottParams { f: 0.029, k: 0.057 };
pub const GS_CORAL: GrayScottParams = GrayScottParams { f: 0.0545, k: 0.062 };

/// Stabilitäts-Wächter: (F,k) in Turing-Bereiche klemmen, Summe auf
/// [0.055, 0.12] begrenzen (Electron `clampGrayScott`).
pub fn clamp_gray_scott(f: f32, k: f32) -> GrayScottParams {
    let mut f = if f.is_finite() { f } else { 0.03 }.clamp(0.008, 0.055);
    let mut k = if k.is_finite() { k } else { 0.058 }.clamp(0.045, 0.068);
    let sum = f + k;
    if sum > 0.12 {
        let s = 0.12 / sum;
        f *= s;
        k *= s;
    } else if sum < 0.055 {
        let s = 0.055 / sum.max(1e-6);
        f = (f * s).min(0.055);
        k = (k * s).min(0.068);
    }
    GrayScottParams { f, k }
}

pub fn lerp_gray_scott(a: GrayScottParams, b: GrayScottParams, t: f32) -> GrayScottParams {
    let t = t.clamp(0.0, 1.0);
    clamp_gray_scott(a.f + (b.f - a.f) * t, a.k + (b.k - a.k) * t)
}



/// Ein Gray-Scott-Schritt (toroidisch, Du=0.2097, Dv=0.105).
/// Innenzellen ohne Modulo-Arithmetik (früher 8× `% size` pro Zelle und
/// Feld); nur die Ränder wickeln per Index weiter.
pub fn step_gray_scott(
    u: &[f32],
    v: &[f32],
    out_u: &mut [f32],
    out_v: &mut [f32],
    size: usize,
    params: GrayScottParams,
) {
    let GrayScottParams { f, k } = clamp_gray_scott(params.f, params.k);
    const DU: f32 = 0.2097;
    const DV: f32 = 0.105;
    if size < 3 {
        return;
    }
    for y in 0..size {
        let ym = if y == 0 { size - 1 } else { y - 1 };
        let yp = if y + 1 >= size { 0 } else { y + 1 };
        let (row_m, row, row_p) = (ym * size, y * size, yp * size);
        // Linker + rechter Rand (toroidisch gewickelt).
        for x in [0usize, size - 1] {
            let xm = if x == 0 { size - 1 } else { x - 1 };
            let xp = if x + 1 >= size { 0 } else { x + 1 };
            let i = row + x;
            let lap_u = u[row + xm] + u[row + xp] + u[row_m + x] + u[row_p + x] - 4.0 * u[i];
            let lap_v = v[row + xm] + v[row + xp] + v[row_m + x] + v[row_p + x] - 4.0 * v[i];
            let uvv = u[i] * v[i] * v[i];
            out_u[i] = (u[i] + DU * lap_u - uvv + f * (1.0 - u[i])).clamp(0.0, 1.0);
            out_v[i] = (v[i] + DV * lap_v + uvv - (f + k) * v[i]).clamp(0.0, 1.0);
        }
        // Innenbereich ohne jede Modulo-/Wrap-Prüfung.
        for x in 1..size - 1 {
            let i = row + x;
            let lap_u = u[i - 1] + u[i + 1] + u[row_m + x] + u[row_p + x] - 4.0 * u[i];
            let lap_v = v[i - 1] + v[i + 1] + v[row_m + x] + v[row_p + x] - 4.0 * v[i];
            let uvv = u[i] * v[i] * v[i];
            out_u[i] = (u[i] + DU * lap_u - uvv + f * (1.0 - u[i])).clamp(0.0, 1.0);
            out_v[i] = (v[i] + DV * lap_v + uvv - (f + k) * v[i]).clamp(0.0, 1.0);
        }
    }
}

/// Populationsvarianz von v – Kollaps → ~0.
pub fn gray_scott_variance(v: &[f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let mean = v.iter().sum::<f32>() / v.len() as f32;
    v.iter().map(|x| (x - mean) * (x - mean)).sum::<f32>() / v.len() as f32
}

fn gs_stamp(v: &mut [f32], size: usize, cx: f32, cy: f32, r: f32) {
    for y in 0..size {
        for x in 0..size {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            if dx * dx + dy * dy <= r * r {
                v[y * size + x] = 0.3;
            }
        }
    }
}

/// Deterministischer Startzustand: U=1, V-Punkte (symmetrisch gespiegelt).
pub fn seed_gray_scott(size: usize) -> (Vec<f32>, Vec<f32>) {
    let u = vec![1.0f32; size * size];
    let mut v = vec![0.0f32; size * size];
    let c = size as f32 / 2.0;
    gs_stamp(&mut v, size, c, c, (size as f32 * 0.05).max(2.0));
    for i in 0..4 {
        let fi = i as f32;
        let ox = (hash01_js(fi * 7.3) - 0.5) * size as f32 * 0.55;
        let oy = (hash01_js(fi * 11.1) - 0.5) * size as f32 * 0.55;
        let r = (size as f32 * (0.015 + hash01_js(fi * 3.7) * 0.02)).max(1.5);
        gs_stamp(&mut v, size, c + ox, c + oy, r);
        gs_stamp(&mut v, size, c - ox, c + oy, r);
        gs_stamp(&mut v, size, c + ox, c - oy, r);
        gs_stamp(&mut v, size, c - ox, c - oy, r);
    }
    (u, v)
}

/// Seed-Ring nahe den Rändern impfen (Kick-Impuls, deterministisch).
pub fn seed_gray_scott_ring(v: &mut [f32], size: usize, radius: f32) {
    let c = size as f32 / 2.0;
    for y in 0..size {
        for x in 0..size {
            let d = ((x as f32 - c).powi(2) + (y as f32 - c).powi(2)).sqrt();
            if (d - size as f32 * radius).abs() < 1.4 {
                let i = y * size + x;
                v[i] = v[i].max(0.3);
            }
        }
    }
}

/// Zustandsbehaftete Gray-Scott-Simulation (160²-Gitter wie Electron).
pub struct GrayScottSim {
    size: usize,
    u: Vec<f32>,
    v: Vec<f32>,
    next_u: Vec<f32>,
    next_v: Vec<f32>,
    prev_kick: f32,
    holding: bool,
}

impl GrayScottSim {
    pub fn new() -> Self {
        Self::with_size(160)
    }
    pub fn with_size(size: usize) -> Self {
        let (u, v) = seed_gray_scott(size);
        Self {
            size,
            next_u: u.clone(),
            next_v: v.clone(),
            u,
            v,
            prev_kick: 0.0,
            holding: false,
        }
    }
    pub fn variance(&self) -> f32 {
        gray_scott_variance(&self.v)
    }
    fn step_params(&mut self, params: GrayScottParams, substeps: usize) {
        for _ in 0..substeps.max(1) {
            step_gray_scott(&self.u, &self.v, &mut self.next_u, &mut self.next_v, self.size, params);
            std::mem::swap(&mut self.u, &mut self.next_u);
            std::mem::swap(&mut self.v, &mut self.next_v);
        }
    }
    /// Ein Frame weiterschalten: Parameter-Mix aus den Holds, Teilschritte
    /// nach Reduced-Motion/Qualität, Varianz-Wächter, Kick-Ring-Impfung
    /// und Hold-Release-Zellteilung in der Mitte (Electron-Näherung:
    /// fallende `lead_hold`-Flanke statt dediziertem Release-Puls).
    pub fn step(&mut self, p: &SceneParams, reduced_motion: bool, low_quality: bool) {
        let hold = p.hold_scale.max(0.0);
        let mut params = GS_POINTS;
        params = lerp_gray_scott(params, GS_LABYRINTH, (p.lead_hold.clamp(0.0, 1.0) * hold).clamp(0.0, 1.0));
        // `padHold` der Electron-Engine ≈ gehaltene tiefe Energie.
        params = lerp_gray_scott(params, GS_CORAL, (p.bass_hold.clamp(0.0, 1.0) * hold * 0.7).clamp(0.0, 1.0));
        let substeps = if reduced_motion { 1 } else if low_quality { 2 } else { 4 };
        self.step_params(params, substeps);
        if gray_scott_variance(&self.v) < 1e-4 {
            let (u, v) = seed_gray_scott(self.size);
            self.u = u;
            self.v = v;
        }
        if p.kick > 0.35 && self.prev_kick <= 0.35 {
            seed_gray_scott_ring(&mut self.v, self.size, 0.42);
        }
        self.prev_kick = p.kick;
        if self.holding && p.lead_hold < 0.3 {
            let c = self.size as f32 / 2.0;
            gs_stamp(&mut self.v, self.size, c, c, (self.size as f32 * 0.04).max(2.0));
            self.holding = false;
        } else if p.lead_hold > 0.55 {
            self.holding = true;
        }
    }
    fn sample_v(&self, gx: f32, gy: f32) -> f32 {
        let x0 = gx.floor();
        let y0 = gy.floor();
        let (fx, fy) = (gx - x0, gy - y0);
        let xi = x0 as i32;
        let yi = y0 as i32;
        let wrap = |i: i32| i.rem_euclid(self.size as i32) as usize;
        let (x0u, x1u, y0u, y1u) = (wrap(xi), wrap(xi + 1), wrap(yi), wrap(yi + 1));
        let a = self.v[y0u * self.size + x0u];
        let b = self.v[y0u * self.size + x1u];
        let c = self.v[y1u * self.size + x0u];
        let d = self.v[y1u * self.size + x1u];
        a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
    }
    /// Gitter auf die Ausgabegröße hochrechnen (bilinear, Farbverlauf wie
    /// Electron: dunkel → sekundär → Akzent → weiß).
    pub fn render_into(&self, out: &mut [u8], w: u32, h: u32, pal: [[f32; 3]; 3]) {
        let dark = scale3(pal[0], 0.45);
        let row_bytes = (w * 4) as usize;
        out.par_chunks_mut(row_bytes).enumerate().for_each(|(row, bytes)| {
            let gy = (row as f32 + 0.5) / h.max(1) as f32 * self.size as f32 - 0.5;
            for (col, px) in bytes.chunks_mut(4).enumerate().take(w as usize) {
                let gx = (col as f32 + 0.5) / w.max(1) as f32 * self.size as f32 - 0.5;
                let val = self.sample_v(gx, gy).clamp(0.0, 1.0);
                let colr = if val < 0.33 {
                    mix3(dark, pal[1], val / 0.33)
                } else if val < 0.72 {
                    mix3(pal[1], pal[2], (val - 0.33) / 0.39)
                } else {
                    mix3(pal[2], [1.0, 1.0, 1.0], (val - 0.72) / 0.28)
                };
                put(px, colr);
            }
        });
    }
}

impl Default for GrayScottSim {
    fn default() -> Self {
        Self::new()
    }
}

// ── Typo-Echo: Wortwahl + Fade-Zustand (Port viz13Logic.ts) ──────────────

fn typo_is_stopword(lower: &str) -> bool {
    matches!(
        lower,
        "der" | "die" | "das" | "den" | "dem" | "des" | "ein" | "eine" | "einen" | "einem"
            | "einer" | "eines" | "und" | "oder" | "aber" | "ist" | "sind" | "war" | "waren"
            | "wird" | "werden" | "wurde" | "wurden" | "über" | "unter" | "durch" | "dass"
            | "damit" | "wenn" | "als" | "auch" | "nicht" | "sich" | "mit" | "the" | "and"
            | "but" | "are" | "was" | "were" | "been" | "being" | "that" | "this" | "with"
            | "from" | "have" | "has" | "had" | "will" | "your" | "yours" | "they" | "them"
            | "then" | "than" | "into" | "over" | "a" | "an" | "in" | "on" | "at" | "to"
            | "of" | "for" | "by" | "is"
    )
}

fn typo_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "ÄÖÜäöüß".contains(c)
}

fn typo_candidates(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for c in text.chars() {
        // '-'/'\'' nur innerhalb eines Wortes (Electron-Regex-Verhalten).
        let cont = typo_word_char(c) || ((c == '\'' || c == '-') && !cur.is_empty());
        if cont {
            cur.push(c);
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out.retain(|w| w.chars().count() >= 4 && !typo_is_stopword(&w.to_lowercase()));
    out
}

/// Prägnatestes Wort aus der (Lyrics-)Zeile: längstes Nicht-Stoppwort
/// (Gleichstand → erstes). Fallback über Titel/Artist, sonst 'KARAOKE'.
pub fn extract_typo_word(line_text: &str, fallback_text: &str) -> String {
    for source in [line_text, fallback_text] {
        let candidates = typo_candidates(source);
        if candidates.is_empty() {
            continue;
        }
        let mut best = candidates[0].clone();
        for w in &candidates[1..] {
            if w.chars().count() > best.chars().count() {
                best = w.clone();
            }
        }
        return best;
    }
    "KARAOKE".to_string()
}

/// Fade-Zustand des Typo-Echo-Overlays (Wortwechsel → Fade von 0, sonst
/// exponentielle Annäherung an 1, τ=0.18 s; Reduced Motion langsamer).
#[derive(Debug, Default)]
pub struct TypoEcho {
    pub word: String,
    pub fade: f32,
}

impl TypoEcho {
    pub fn new() -> Self {
        Self::default()
    }
    /// Gibt `true` zurück, wenn das Wort gewechselt hat.
    pub fn update(&mut self, desired: &str, dt: f32, reduced_motion: bool) -> bool {
        let changed = desired != self.word;
        if changed {
            self.word = desired.to_string();
            self.fade = 0.0;
        }
        // 0.1 s statt Electron-0.05: der UI-Timer taktet mit 100 ms.
        let dt = dt.clamp(0.0, 0.1) * if reduced_motion { 0.4 } else { 1.0 };
        self.fade += (1.0 - self.fade) * (1.0 - (-dt / 0.18).exp());
        changed
    }
}

/// Effektive Deckkraft des Typo-Overlays (Electron `clampTypoEchoOpacity`
/// plus Fade/Intensität/Gentle aus `drawTypoEcho`).
pub fn typo_echo_alpha(base_opacity: f32, fade: f32, intensity: f32, gentle: bool) -> f32 {
    let a = base_opacity.clamp(0.0, 1.0)
        * fade.clamp(0.0, 1.0)
        * (0.35 + 0.65 * intensity.clamp(0.0, 2.5));
    let a = if gentle { a * 0.7 } else { a };
    (0.55 * a).clamp(0.0, 1.0)
}

// ── Slit-Scan: Ringpuffer aus Quell-Frames (Port canvas13Scenes.ts) ──────

pub const SLIT_SLOTS: usize = 20;
pub const SLIT_W: u32 = 176;
pub const SLIT_H: u32 = 99;

/// Quelle für Slit-Scan-Slots: Cover gestreckt, sonst die interne
/// Bewegt-Grafik der Electron-Fassung (Gradient + treibende Kreise +
/// Balken unten, auf die Slot-Größe skaliert).
fn render_slit_source(
    out: &mut [u8],
    w: u32,
    h: u32,
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    cover: Option<&(u32, u32, Vec<u8>)>,
) {
    if let Some(c) = cover {
        for y in 0..h {
            for x in 0..w {
                let col = sample_cover(c, x as f32 / w.max(1) as f32, y as f32 / h.max(1) as f32);
                let idx = ((y * w + x) * 4) as usize;
                if idx + 3 < out.len() {
                    put(&mut out[idx..idx + 4], col);
                }
            }
        }
        return;
    }
    let t = p.time;
    let (wf, hf) = (w as f32, h as f32);
    for y in 0..h {
        let v = y as f32 / hf.max(1.0);
        let col = if v < 0.6 {
            mix3(pal[0], pal[1], v / 0.6)
        } else {
            mix3(pal[1], pal[2], (v - 0.6) / 0.4)
        };
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            if idx + 3 < out.len() {
                put(&mut out[idx..idx + 4], col);
            }
        }
    }
    let sx = wf / 320.0;
    let sy = hf / 180.0;
    let alpha = 0.14 + 0.2 * p.energy.clamp(0.0, 1.0);
    for i in 0..5 {
        let fi = i as f32;
        let bx = ((hash01_js(fi * 7.7) * 320.0 + t * (12.0 + fi * 5.0)) % 340.0 - 10.0) * sx;
        let by = (30.0 + hash01_js(fi * 13.1) * 120.0 + (t * 0.9 + fi).sin() * 8.0) * sy;
        let r = (12.0 + hash01_js(fi * 3.3) * 22.0) * sy.max(0.1);
        stamp_disc(out, w, h, bx, by, r, [1.0, 1.0, 1.0], alpha);
    }
    for i in 0..8 {
        let fi = i as f32;
        let x0 = fi * 40.0 * sx;
        let y0 = (150.0 + (t * 2.0 + fi).sin() * 4.0) * sy;
        let bw = (26.0 * sx).ceil() as i32;
        let bh = (30.0 * sy).ceil() as i32;
        for dy in 0..bh {
            for dx in 0..bw {
                blend_px(out, w, h, x0 as i32 + dx, y0 as i32 + dy, [0.0, 0.0, 0.0], 0.25);
            }
        }
    }
}

/// Zustandsbehafteter Slit-Scan: 20 Slots à 176×99, alle 2 Frames ein
/// neuer Quell-Frame; Ausrichtung kippt an Taktgrenzen bei Snare-Schwerpunkt.
pub struct SlitScanState {
    slots: Vec<Vec<u8>>,
    ring: RingBuffer<usize>,
    write_slot: usize,
    capture_counter: u32,
    vertical: bool,
    prev_beat_phase: f32,
    beat_wraps: u32,
}

impl SlitScanState {
    pub fn new() -> Self {
        Self {
            slots: vec![vec![0u8; (SLIT_W * SLIT_H * 4) as usize]; SLIT_SLOTS],
            ring: RingBuffer::new(SLIT_SLOTS),
            write_slot: 0,
            capture_counter: 0,
            vertical: true,
            prev_beat_phase: 0.0,
            beat_wraps: 0,
        }
    }
    pub fn len(&self) -> usize {
        self.ring.len()
    }
    pub fn is_vertical(&self) -> bool {
        self.vertical
    }
    /// Richtungswechsel nur an Taktgrenzen (Electron: Downbeat + Snare).
    pub fn update_orientation(&mut self, p: &SceneParams) {
        if p.bpm > 0.0 && p.beat_phase < self.prev_beat_phase {
            self.beat_wraps += 1;
            if self.beat_wraps % 4 == 0 && p.snare > 0.35 {
                self.vertical = !self.vertical;
            }
        }
        self.prev_beat_phase = p.beat_phase;
    }
    /// Alle 2 Frames einen Quell-Frame in den nächsten Slot schreiben.
    pub fn capture(&mut self, p: &SceneParams, pal: [[f32; 3]; 3], cover: Option<&(u32, u32, Vec<u8>)>) {
        self.update_orientation(p);
        self.capture_counter += 1;
        if self.capture_counter % 2 != 0 {
            return;
        }
        let slot = self.write_slot;
        render_slit_source(&mut self.slots[slot], SLIT_W, SLIT_H, p, pal, cover);
        self.ring.push(slot);
        self.write_slot = (self.write_slot + 1) % SLIT_SLOTS;
    }
    fn sample_slot(&self, slot: usize, sx: i32, sy: i32) -> [f32; 3] {
        let x = sx.clamp(0, SLIT_W as i32 - 1) as u32;
        let y = sy.clamp(0, SLIT_H as i32 - 1) as u32;
        let idx = ((y * SLIT_W + x) * 4) as usize;
        let buf = &self.slots[slot];
        if idx + 2 >= buf.len() {
            return [0.0, 0.0, 0.0];
        }
        [
            buf[idx] as f32 / 255.0,
            buf[idx + 1] as f32 / 255.0,
            buf[idx + 2] as f32 / 255.0,
        ]
    }
    /// Streifen-Komposit: Streifen i zeigt die i-älteste Aufnahme, mit
    /// Beat-Wellenoffset und Nahtglühen (Electron `draw`).
    pub fn composite(&self, out: &mut [u8], w: u32, h: u32, p: &SceneParams, pal: [[f32; 3]; 3]) {
        let n = SLIT_SLOTS as f32;
        let macro_e = p.energy.clamp(0.0, 1.0);
        let kick = p.kick.clamp(0.0, 1.0);
        let waves: Vec<f32> = (0..SLIT_SLOTS)
            .map(|i| {
                let fi = i as f32;
                ((fi * 0.7 - p.beat_phase * std::f32::consts::PI * 4.0).sin() * (3.0 + 9.0 * macro_e)
                    + (fi * 0.45 - p.beat_phase * 9.0).sin() * 7.0 * kick)
                    * 0.4
                    * (w.max(h) as f32 / 480.0)
            })
            .collect();
        let bg = scale3(pal[0], 0.3);
        let vertical = self.vertical;
        let row_bytes = (w * 4) as usize;
        out.par_chunks_mut(row_bytes).enumerate().for_each(|(row, bytes)| {
            let y = row as i32;
            for (col, px) in bytes.chunks_mut(4).enumerate().take(w as usize) {
                let x = col as i32;
                let mut colr;
                let seam = if vertical {
                    let strip = ((x as f32 / w.max(1) as f32) * n).floor().min(n - 1.0) as usize;
                    let dest_x = strip as f32 * w as f32 / n + waves[strip];
                    let frac = ((x as f32 - dest_x) / (w as f32 / n)).clamp(0.0, 1.0);
                    let src_x = (strip as f32 + frac) * SLIT_W as f32 / n;
                    let src_y = y as f32 * SLIT_H as f32 / h.max(1) as f32;
                    match self.ring.get_from_newest(strip) {
                        Some(slot) => self.sample_slot(slot, src_x as i32, src_y as i32),
                        None => bg,
                    }
                } else {
                    let strip = ((y as f32 / h.max(1) as f32) * n).floor().min(n - 1.0) as usize;
                    let dest_y = strip as f32 * h as f32 / n + waves[strip];
                    let frac = ((y as f32 - dest_y) / (h as f32 / n)).clamp(0.0, 1.0);
                    let src_y = (strip as f32 + frac) * SLIT_H as f32 / n;
                    let src_x = x as f32 * SLIT_W as f32 / w.max(1) as f32;
                    match self.ring.get_from_newest(strip) {
                        Some(slot) => self.sample_slot(slot, src_x as i32, src_y as i32),
                        None => bg,
                    }
                };
                colr = seam;
                // Nahtstellen-Glühen an den Streifengrenzen.
                let coord = if vertical { x as f32 } else { y as f32 };
                let span = if vertical { w as f32 } else { h as f32 } / n;
                let fr = (coord / span.max(0.001)).fract();
                if fr < 0.08 || fr > 0.96 {
                    for v in colr.iter_mut() {
                        *v = (*v).clamp(0.0, 1.0) * 0.95 + 0.05;
                    }
                }
                put(px, colr);
            }
        });
    }
}

impl Default for SlitScanState {
    fn default() -> Self {
        Self::new()
    }
}

// ── Illuminati: Synthwave-Näherung als Vektor-Rasterizer ─────────────────
// Port der Synthwave-Umgebung aus `illuminatiScene.ts` (Himmel, gestreifte
// Sonne, Bergsilhouetten, Neon-Gitterboden) plus Pyramide mit all-sehendem
// Auge als gestempelte Geometrie. Der Schriftzug aus dem Original entfällt
// im Pixel-Puffer (keine Schrift im CPU-Bild, wie bei Typo-Echo).

fn render_illuminati(out: &mut [u8], w: u32, h: u32, p: &SceneParams, pal: [[f32; 3]; 3]) {
    let (wf, hf) = (w as f32, h as f32);
    let cx = wf / 2.0;
    let horizon = hf * 0.64;
    let cy = hf * 0.575;
    let t = p.time;
    let gold_top: [f32; 3] = [1.0, 0.85, 0.1];
    // Himmel + Boden als Zeilenverlauf.
    for y in 0..h {
        let yf = y as f32;
        let col = if yf < horizon {
            let v = (yf / horizon.max(1.0)).clamp(0.0, 1.0);
            if v < 0.45 {
                mix3(scale3(pal[0], 0.1), scale3(pal[1], 0.35), v / 0.45)
            } else if v < 0.8 {
                mix3(scale3(pal[1], 0.35), scale3(pal[2], 0.7), (v - 0.45) / 0.35)
            } else {
                mix3(scale3(pal[2], 0.7), mix3(gold_top, pal[2], 0.4), (v - 0.8) / 0.2)
            }
        } else {
            scale3(pal[0], 0.12)
        };
        fill_row(out, w, y, col);
    }
    // Sterne im oberen Himmel (deterministisch funkelnd).
    for i in 0..70 {
        let fi = i as f32;
        let sx = hash01_js(fi * 17.3) * wf;
        let sy = hash01_js(fi * 23.7) * horizon * 0.55;
        let tw = 0.5 + 0.5 * (t * (1.0 + hash01_js(fi * 3.0)) + fi * 1.61).sin();
        stamp_disc(out, w, h, sx, sy, (hf / 270.0).max(0.8), [1.0, 1.0, 1.0], 0.25 + 0.55 * tw);
    }
    // Gestreifte Sonne am Horizont (Bass/Kick-Pumpen).
    let sun_r = hf.min(wf) * 0.34 * (1.0 + 0.03 * p.bass + 0.04 * p.kick);
    let sun_bot = mix3(gold_top, pal[2], 0.65);
    let y0 = ((horizon - sun_r).floor() as i32).max(0);
    let y1 = (horizon + sun_r).ceil() as i32;
    for py in y0..=y1 {
        let dy = py as f32 - horizon;
        if dy.abs() >= sun_r {
            continue;
        }
        let f = ((dy + sun_r) / (2.0 * sun_r.max(1.0))).clamp(0.0, 1.0);
        let mut slat = false;
        if dy > 0.0 {
            let frac = ((dy / sun_r) * 7.0) % 1.0;
            let band = (dy / sun_r * 7.0).floor();
            slat = frac < 0.22 + band * 0.09;
        }
        let chord = (sun_r * sun_r - dy * dy).sqrt();
        let x0 = ((cx - chord).floor() as i32).max(0);
        let x1 = (cx + chord).ceil() as i32;
        let col = mix3(gold_top, sun_bot, f);
        for px in x0..=x1 {
            if slat {
                blend_px(out, w, h, px, py, scale3(pal[0], 0.15), 0.9);
            } else {
                blend_px(out, w, h, px, py, col, 0.95);
            }
        }
    }
    // Horizont-Glühen.
    let glow_h = hf * 0.05;
    let gy0 = ((horizon - glow_h).floor() as i32).max(0);
    let gy1 = (horizon + glow_h).ceil() as i32;
    for py in gy0..=gy1 {
        let d = ((py as f32 - horizon) / glow_h.max(1.0)).abs();
        let col = mix3(pal[2], pal[1], d);
        for px in 0..w as i32 {
            blend_px(out, w, h, px, py, col, (1.0 - d) * 0.35);
        }
    }
    // Bergsilhouetten links/rechts (deterministische Gipfel).
    let ridge_col = [0.04, 0.01, 0.12];
    for (x_start, x_end, seed) in [(0.0, cx - sun_r * 0.55, 31.0f32), (cx + sun_r * 0.55, wf, 47.0f32)] {
        let peaks = 9usize;
        let mut pts: Vec<(f32, f32)> = Vec::with_capacity(peaks + 1);
        for i in 0..=peaks {
            let rx = x_start + (x_end - x_start) * i as f32 / peaks as f32;
            let ph = hash01_js(seed + i as f32 * 7.7) * sun_r * 0.42;
            pts.push((rx, horizon - ph));
        }
        for px in 0..w as i32 {
            let fx = px as f32;
            if fx < x_start || fx > x_end {
                continue;
            }
            let seg = ((fx - x_start) / (x_end - x_start).max(1.0) * peaks as f32) as usize;
            let seg = seg.min(peaks - 1);
            let (ax, ay) = pts[seg];
            let (bx, by) = pts[seg + 1];
            let ty = ay + (by - ay) * ((fx - ax) / (bx - ax).max(0.001));
            for py in ty.ceil() as i32..=horizon as i32 {
                blend_px(out, w, h, px, py, ridge_col, 0.92);
            }
        }
    }
    // Neon-Gitterboden: Längslinien zum Fluchtpunkt + laufende Querlinien.
    for i in -11..=11 {
        stamp_line(out, w, h, cx, horizon, cx + i as f32 * wf * 0.16, hf, pal[2], 0.4, 1.5);
    }
    let grid_phase = (t * 0.22) % 1.0;
    for kk in 0..13 {
        let pp = (kk as f32 + grid_phase) / 13.0;
        let gy = horizon + (hf - horizon) * pp * pp;
        let col = if kk % 2 == 0 { pal[1] } else { pal[2] };
        stamp_line(out, w, h, 0.0, gy, wf, gy, col, 0.15 + 0.65 * pp, 1.0 + 2.0 * pp);
    }

    // ── Pyramide mit Auge ──
    let base_r = hf.min(wf) * 0.44;
    let breathe = 1.0 + 0.045 * p.bass + 0.07 * p.kick;
    let r = base_r * breathe;
    let gold_mix_col = mix3(pal[1], [1.0, 0.8, 0.25], 0.45);
    let body_bot = scale3(pal[0], 0.25);
    // Körper: zeilenweise Dreiecksfüllung (Spitze → Basis).
    let top_y = (cy - r).ceil() as i32;
    let bot_y = (cy + r * 0.78).floor() as i32;
    for py in top_y..=bot_y {
        let v = ((py as f32 - (cy - r)) / (r * 1.78).max(1.0)).clamp(0.0, 1.0);
        let half = 0.92 * r * v;
        let col = mix3(gold_mix_col, body_bot, v);
        let x0 = ((cx - half).ceil() as i32).max(0);
        let x1 = (cx + half).floor() as i32;
        for px in x0..=x1 {
            blend_px(out, w, h, px, py, col, 0.82);
        }
    }
    let tri_pts = |s: f32| -> [(f32, f32); 3] {
        [
            (cx, cy - r * s),
            (cx - r * 0.92 * s, cy + r * 0.78 * s),
            (cx + r * 0.92 * s, cy + r * 0.78 * s),
        ]
    };
    for s in [0.78f32, 0.55] {
        let pts = tri_pts(s);
        for seg in [(0usize, 1usize), (1, 2), (2, 0)] {
            stamp_line(out, w, h, pts[seg.0].0, pts[seg.0].1, pts[seg.1].0, pts[seg.1].1, pal[2], 0.5, 1.6);
        }
    }
    let pts = tri_pts(1.0);
    for seg in [(0usize, 1usize), (1, 2), (2, 0)] {
        stamp_line(out, w, h, pts[seg.0].0, pts[seg.0].1, pts[seg.1].0, pts[seg.1].1, gold_top, 0.9, 2.5);
    }
    // Äußere Dashed-Ringe + Glyphen auf der Umlaufbahn.
    for (rr, col, alpha, step_mod) in [(r * 1.28, pal[2], 0.55f32, 14usize), (r * 1.48, pal[1], 0.4, 9)] {
        let steps = 90usize;
        for i in 0..steps {
            if i % step_mod >= step_mod / 2 {
                continue;
            }
            let a = i as f32 / steps as f32 * std::f32::consts::TAU;
            stamp_disc(out, w, h, cx + a.cos() * rr, cy + a.sin() * rr, (hf / 270.0 * 1.6).max(1.0), col, alpha);
        }
    }
    for i in 0..12 {
        let a = i as f32 / 12.0 * std::f32::consts::TAU + t * 0.12 * 0.7;
        let gr = (3.0 + hash01_js(i as f32 * 9.1) * 3.0) * (hf / 270.0).max(0.5);
        let col = if i % 3 == 0 { pal[2] } else { pal[0] };
        stamp_disc(out, w, h, cx + a.cos() * r * 1.38, cy + a.sin() * r * 1.38, gr.max(1.2), col, 0.75);
    }
    // Pedestal: Bodenschatten + leuchtende Basislinie.
    let ped_y = cy + r * 0.86;
    for px in ((cx - r * 1.05).ceil() as i32)..=((cx + r * 1.05).floor() as i32) {
        let dx = (px as f32 - cx) / (r * 1.05).max(1.0);
        let hh = (1.0 - dx * dx).max(0.0).sqrt() * r * 0.1;
        for py in ((ped_y - hh).ceil() as i32)..=((ped_y + hh).floor() as i32) {
            blend_px(out, w, h, px, py, pal[2], (0.16 + 0.1 * p.kick).clamp(0.0, 1.0));
        }
    }
    stamp_line(out, w, h, cx - r * 1.02, cy + r * 0.78, cx + r * 1.02, cy + r * 0.78, pal[2], 0.8, 2.5);
    // Das all-sehende Auge (Mandel als Ellipse, Blinzeln wie Electron).
    let eye_w = r * 0.52;
    let eye_h_full = eye_w * 0.52;
    let eye_y = cy - r * 0.18;
    let blink = {
        let phase = (t / 3.7) % 1.0;
        if phase < 0.035 {
            0.15 + (phase / 0.035) * 0.85
        } else if phase < 0.07 {
            1.0 - ((phase - 0.035) / 0.035) * 0.85
        } else {
            1.0
        }
    };
    let eye_h = (eye_h_full * blink.max(0.12)).max(1.0);
    let ex0 = ((cx - eye_w / 2.0).floor() as i32).max(0);
    let ex1 = (cx + eye_w / 2.0).ceil() as i32;
    let ey0 = ((eye_y - eye_h).floor() as i32).max(0);
    let ey1 = (eye_y + eye_h).ceil() as i32;
    for py in ey0..=ey1 {
        for px in ex0..=ex1 {
            let dx = (px as f32 - cx) / (eye_w / 2.0).max(1.0);
            let dy = (py as f32 - eye_y) / eye_h.max(0.5);
            let d2 = dx * dx + dy * dy;
            if d2 <= 1.0 {
                let col = if d2 > 0.85 { pal[2] } else { [0.92, 0.92, 0.92] };
                blend_px(out, w, h, px, py, col, 0.95);
            }
        }
    }
    let look_x = (t * 0.45).sin() * eye_w * 0.1;
    let look_y = (t * 0.3).cos() * eye_h_full * 0.14;
    let iris_r = eye_h_full * 0.34 * (1.0 + 0.1 * p.bass);
    stamp_disc(out, w, h, cx + look_x, eye_y + look_y, iris_r.max(1.0), pal[2], 0.95);
    let pupil_r = iris_r * (0.42 + 0.3 * p.kick.clamp(0.0, 1.0));
    stamp_disc(out, w, h, cx + look_x, eye_y + look_y, pupil_r.max(0.8), [0.02, 0.02, 0.03], 1.0);
    stamp_disc(out, w, h, cx + look_x - pupil_r * 0.35, eye_y + look_y - pupil_r * 0.35, (pupil_r * 0.32).max(0.6), [1.0, 1.0, 1.0], 0.9);
    // Funkel-Sterne (Hat-Puls).
    for i in 0..6 {
        let fi = i as f32;
        let sxp = hash01_js(fi * 21.0 + 3.0) * wf;
        let syp = hash01_js(fi * 29.0 + 8.0) * hf * 0.85;
        let tw = 0.5 + 0.5 * (t * (1.5 + hash01_js(fi * 5.0)) + fi * 2.1).sin();
        let sr = (2.5 + tw * 4.0) * (1.0 + p.hat * 0.6) * (hf / 270.0).max(0.4);
        let col = if i % 3 == 0 { pal[2] } else { [1.0, 1.0, 1.0] };
        stamp_line(out, w, h, sxp, syp - sr * 1.8, sxp, syp + sr * 1.8, col, 0.35 + 0.4 * tw, 1.4);
        stamp_line(out, w, h, sxp - sr * 1.8, syp, sxp + sr * 1.8, syp, col, 0.35 + 0.4 * tw, 1.4);
    }
}

/// Typo-Echo-Hintergrund (Electron `TypoEchoScene.draw` ohne Wort – das
/// Wort selbst kommt als Slint-Text-Overlay, s. main.rs/main.slint).
fn render_typo_bg(p: &SceneParams, pal: [[f32; 3]; 3], x: f32, y: f32, asp: f32) -> [f32; 3] {
    let t = ((y + 1.0) * 0.5).clamp(0.0, 1.0);
    let mut col = mix3(scale3(pal[0], 0.28), scale3(pal[1], 0.22), t);
    let d = ((x / asp.max(0.1)).powi(2) + (y - 0.08).powi(2)).sqrt();
    let glow = (1.0 - smoothstep(0.2, 0.92, d)) * (0.05 + 0.05 * p.energy.clamp(0.0, 1.0));
    for i in 0..3 {
        col[i] += pal[2][i] * glow;
    }
    col
}

/// Zustandsbehaftete Szenen für den Renderer-Thread: Gray-Scott wird pro
/// Frame weitergeschaltet, Slit-Scan fängt Quell-Frames in seinen Ring.
pub struct StatefulScenes {
    gray: GrayScottSim,
    slit: SlitScanState,
}

impl StatefulScenes {
    pub fn new() -> Self {
        Self {
            gray: GrayScottSim::new(),
            slit: SlitScanState::new(),
        }
    }
    pub fn step_gray(&mut self, p: &SceneParams, reduced_motion: bool, low_quality: bool) {
        self.gray.step(p, reduced_motion, low_quality);
    }
    pub fn capture_slit(&mut self, p: &SceneParams, pal: [[f32; 3]; 3], cover: Option<&(u32, u32, Vec<u8>)>) {
        self.slit.capture(p, pal, cover);
    }
    pub fn slit_is_vertical(&self) -> bool {
        self.slit.is_vertical()
    }
    pub fn render(
        &mut self,
        scene: SceneId,
        p: &SceneParams,
        pal: [[f32; 3]; 3],
        cover: Option<&(u32, u32, Vec<u8>)>,
        w: u32,
        h: u32,
        out: &mut [u8],
    ) {
        match scene {
            SceneId::GrayScott => self.gray.render_into(out, w, h, pal),
            SceneId::SlitScan => self.slit.composite(out, w, h, p, pal),
            _ => render_scene_into(scene, p, pal, cover, w, h, out),
        }
    }
}

impl Default for StatefulScenes {
    fn default() -> Self {
        Self::new()
    }
}

/// Szene in einen RGBA-Puffer rendern (rayon über Zeilen).
pub fn render_scene_into(
    scene: SceneId,
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    cover: Option<&(u32, u32, Vec<u8>)>,
    w: u32,
    h: u32,
    out: &mut [u8],
) {
    let asp = w as f32 / h as f32;
    // Vektor-Szenen werden direkt in den Puffer gerastert.
    match scene {
        SceneId::XyOscilloscope => {
            render_xy(out, w, h, p, pal);
            return;
        }
        SceneId::Halftone => {
            render_halftone(out, w, h, p, pal, cover);
            return;
        }
        SceneId::CoverTileWave => {
            render_tilewave(out, w, h, p, pal, cover);
            return;
        }
        SceneId::FftTerrain => {
            render_terrain(out, w, h, p, pal);
            return;
        }
        SceneId::RuttEtra => {
            render_rutetra(out, w, h, p, pal, cover);
            return;
        }
        SceneId::Illuminati => {
            render_illuminati(out, w, h, p, pal);
            return;
        }
        // Zustandsbehaftete Szenen ohne `StatefulScenes` (Tests/Pfade):
        // Gray-Scott kurz frisch vorwärtsrechnen, Slit-Scan aus einem
        // einmalig befüllten Ring komponieren.
        SceneId::GrayScott => {
            let mut sim = GrayScottSim::new();
            sim.step_params(GS_LABYRINTH, 24);
            sim.render_into(out, w, h, pal);
            return;
        }
        SceneId::SlitScan => {
            let mut slit = SlitScanState::new();
            slit.capture(p, pal, cover);
            slit.capture(p, pal, cover);
            slit.composite(out, w, h, p, pal);
            return;
        }
        _ => {}
    }
    // Frame-Konstanten (LUT, Julia-Parameter, Metabälle …) einmal bauen.
    let ctx = FrameCtx::new(p, pal);
    let row_bytes = (w * 4) as usize;
    out.par_chunks_mut(row_bytes).enumerate().for_each(|(row, bytes)| {
        let y = ((row as f32 + 0.5) / h as f32) * 2.0 - 1.0;
        for (col, px) in bytes.chunks_mut(4).enumerate().take(w as usize) {
            let x = (((col as f32 + 0.5) / w as f32) * 2.0 - 1.0) * asp;
            let colr = match scene {
                SceneId::Julia => render_julia(p, pal, &ctx, x, y),
                SceneId::Kaleido => render_kaleido(p, &ctx, x, y),
                SceneId::Waves => render_waves(p, pal, &ctx, x, y),
                SceneId::Moire => render_moire(p, pal, &ctx, x, y, asp),
                SceneId::Droste => render_droste(p, pal, &ctx, x, y, asp, cover),
                SceneId::GravitationalLens => render_lens(p, pal, x, y, asp, cover),
                SceneId::LiquidChrome => render_metaballs(p, pal, &ctx, x, y, asp),
                SceneId::Rorschach => render_rorschach(p, pal, x, y, asp),
                SceneId::TypoEcho => render_typo_bg(p, pal, x, y, asp),
                SceneId::XyOscilloscope
                | SceneId::Halftone
                | SceneId::CoverTileWave
                | SceneId::FftTerrain
                | SceneId::RuttEtra
                | SceneId::Illuminati
                | SceneId::GrayScott
                | SceneId::SlitScan => [0.0, 0.0, 0.0],
            };
            put(px, colr);
        }
    });
}

fn blend_into(a: &[u8], b: &[u8], t: f32, out: &mut [u8]) {
    out.par_chunks_mut(4)
        .zip(a.par_chunks(4))
        .zip(b.par_chunks(4))
        .for_each(|((o, pa), pb)| {
            for i in 0..3 {
                o[i] = (pa[i] as f32 * (1.0 - t) + pb[i] as f32 * t).round() as u8;
            }
            o[3] = 255;
        });
}

pub fn hsl_to_rgb(h: f32, s: f32, l: f32) -> [f32; 3] {
    let hue = h.rem_euclid(360.0);
    let sat = s.clamp(0.0, 1.0);
    let lig = l.clamp(0.0, 1.0);
    let c = (1.0 - (2.0 * lig - 1.0).abs()) * sat;
    let x = c * (1.0 - ((hue / 60.0) % 2.0 - 1.0).abs());
    let m = lig - c / 2.0;
    let (r, g, b) = if hue < 60.0 {
        (c, x, 0.0)
    } else if hue < 120.0 {
        (x, c, 0.0)
    } else if hue < 180.0 {
        (0.0, c, x)
    } else if hue < 240.0 {
        (0.0, x, c)
    } else if hue < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    [r + m, g + m, b + m]
}

fn rgb_to_hs(r: f32, g: f32, b: f32) -> (f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    if max == min {
        return (0.0, 0.0);
    }
    let d = max - min;
    let s = if max == 0.0 {
        0.0
    } else {
        d / max
    };
    let mut h = if max == r {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    h *= 60.0;
    (h, s)
}

/// Kuratierte Preset-Paletten (Electron `PRESET_PALETTES`, RGB 0..1).
pub const PRESET_PALETTES: [(&str, &str, [[f32; 3]; 3]); 4] = [
    ("neon", "Neon Party", [[1.0, 0.25, 0.65], [0.45, 0.3, 1.0], [0.2, 0.95, 0.9]]),
    ("sunset", "Sonnenuntergang", [[1.0, 0.55, 0.2], [0.95, 0.25, 0.45], [1.0, 0.85, 0.35]]),
    ("ocean", "Ozean", [[0.15, 0.6, 1.0], [0.1, 0.9, 0.75], [0.55, 0.4, 1.0]]),
    ("mono", "Monochrom", [[0.92, 0.92, 0.95], [0.55, 0.55, 0.6], [0.3, 0.3, 0.9]]),
];

pub fn preset_palette(id: &str) -> [[f32; 3]; 3] {
    PRESET_PALETTES
        .iter()
        .find(|(pid, _, _)| *pid == id)
        .map(|(_, _, pal)| *pal)
        .unwrap_or(PRESET_PALETTES[0].2)
}

fn hash_string_seed(input: &str) -> u32 {
    // FNV-1a mit JS-Math.abs-Semantik (Electron fallbackPalette).
    let mut h: i32 = 2166136261u32 as i32;
    for code in input.chars() {
        h = (h ^ code as i32).wrapping_mul(16777619);
    }
    (h as i64).unsigned_abs() as u32
}

/// Hash-Fallback-Palette ohne Cover (Electron `fallbackPalette`).
pub fn fallback_palette(seed: &str) -> [[f32; 3]; 3] {
    if seed.is_empty() || seed == "partyfy-idle" {
        return [
            hsl_to_rgb(314.0, 1.0, 0.60),
            hsl_to_rgb(258.0, 0.92, 0.58),
            hsl_to_rgb(183.0, 1.0, 0.58),
        ];
    }
    let h = hash_string_seed(seed);
    let hue1 = (h % 360) as f32;
    let hue2 = (hue1 + 70.0 + (h % 90) as f32) % 360.0;
    [
        hsl_to_rgb(hue1, 0.92, 0.58),
        hsl_to_rgb(hue2, 0.90, 0.48),
        hsl_to_rgb((hue1 + 180.0) % 360.0, 0.95, 0.64),
    ]
}

#[derive(Default)]
struct PalBucket {
    w: f64,
    r: f64,
    g: f64,
    b: f64,
    sat: f32,
}

/// Cover-Palette aus den Pixeln ableiten (Electron `extractPalette`):
/// Buckets über quantisierte RGB-Werte, gewichtet nach Sättigung und
/// mittlerer Helligkeit; die drei Slots bekommen feste S/L-Werte der
/// gefundenen Hues (daher die satten Electron-Farben). Samplet bis
/// ~1300 Pixel aus dem (≤640²) Cover.
pub fn palette_from_cover(raw: &[u8], w: u32, h: u32) -> [[f32; 3]; 3] {
    if w == 0 || h == 0 || raw.len() < 4 {
        return fallback_palette("");
    }
    let total_px = (w * h) as usize;
    let step = (total_px / 1296).max(1);
    let mut buckets: std::collections::HashMap<u32, PalBucket> = std::collections::HashMap::new();
    let mut px = 0usize;
    while px < total_px {
        let idx = px * 4;
        if idx + 3 < raw.len() {
            let (r, g, b, a) = (raw[idx], raw[idx + 1], raw[idx + 2], raw[idx + 3]);
            if a >= 200 {
                let (rf, gf, bf) = (r as f32, g as f32, b as f32);
                let max = rf.max(gf).max(bf);
                let min = rf.min(gf).min(bf);
                let sat = if max == 0.0 { 0.0 } else { (max - min) / max };
                let lum = (max + min) / 510.0;
                let weight = 0.05 + sat * sat * 1.6 + (1.0 - (lum - 0.5).abs() * 1.5) * 0.25;
                let key = (((r >> 4) as u32) << 8) | (((g >> 4) as u32) << 4) | ((b >> 4) as u32);
                let bk = buckets.entry(key).or_default();
                bk.w += weight as f64;
                bk.r += rf as f64 * weight as f64;
                bk.g += gf as f64 * weight as f64;
                bk.b += bf as f64 * weight as f64;
                if sat > bk.sat {
                    bk.sat = sat;
                }
            }
        }
        px += step;
    }
    if buckets.is_empty() {
        return fallback_palette("");
    }
    let mut ranked: Vec<(f32, f64)> = buckets
        .values()
        .map(|bk| {
            let (r, g, b) = (
                (bk.r / bk.w.max(1e-9)) as f32 / 255.0,
                (bk.g / bk.w.max(1e-9)) as f32 / 255.0,
                (bk.b / bk.w.max(1e-9)) as f32 / 255.0,
            );
            let (hue, _sat) = rgb_to_hs(r, g, b);
            (hue, bk.w * (0.35 + bk.sat as f64))
        })
        .collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let hue_dist = |a: f32, b: f32| -> f32 {
        let d = (a - b).abs() % 360.0;
        if d > 180.0 { 360.0 - d } else { d }
    };
    let mut picked: Vec<f32> = Vec::new();
    for (hue, _) in &ranked {
        if picked.iter().all(|p| hue_dist(*p, *hue) > 38.0) {
            picked.push(*hue);
        }
        if picked.len() >= 3 {
            break;
        }
    }
    if picked.is_empty() {
        return fallback_palette("");
    }
    let hue1 = picked[0];
    let hue2 = picked.get(1).copied().unwrap_or((hue1 + 70.0) % 360.0);
    let accent = picked.get(2).copied().unwrap_or((hue1 + 150.0) % 360.0);
    [
        hsl_to_rgb(hue1, 0.92, 0.57),
        hsl_to_rgb(hue2, 0.88, 0.48),
        hsl_to_rgb(accent, 0.95, 0.64),
    ]
}

// ── Audio-Engine-Konfiguration (Electron-Parität, Slice C) ──────────────

use crate::settings::AppSettings;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GridStrength {
    Subtle,
    Balanced,
    Strict,
}

impl GridStrength {
    pub fn from_str(s: &str) -> Self {
        match s {
            "subtle" => GridStrength::Subtle,
            "strict" => GridStrength::Strict,
            _ => GridStrength::Balanced,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            GridStrength::Subtle => "subtle",
            GridStrength::Balanced => "balanced",
            GridStrength::Strict => "strict",
        }
    }
    fn rank(&self) -> i32 {
        match self {
            GridStrength::Subtle => 0,
            GridStrength::Balanced => 1,
            GridStrength::Strict => 2,
        }
    }
    /// Electron `effectiveGridStrength`: bei bestätigtem Tempo mind. balanced.
    fn effective(&self, known_agreed: bool) -> GridStrength {
        if known_agreed && self.rank() < 1 {
            GridStrength::Balanced
        } else {
            *self
        }
    }
}

/// Engine-Parameter (Spiegel der Electron-Settings, alle geclamped wie
/// die `clamp*`-Helfer in config.ts). `db_bpm_raw` ist Laufzeitwert aus
/// dem aktuellen Track (falls der Anbieter BPM liefert).
#[derive(Debug, Clone, Copy)]
pub struct EngineConfig {
    pub sensitivity: f32,
    pub bass_gain: f32,
    pub mid_gain: f32,
    pub high_gain: f32,
    pub punch: f32,
    pub speed: f32,
    pub reactions_per_beat: f32,
    pub fixed_bpm: f32,
    pub db_enabled: bool,
    pub db_bpm_raw: f32,
    pub grid_strength: GridStrength,
    pub beam_scale: f32,
    pub jump_scale: f32,
    pub hold_scale: f32,
    pub gentle: bool,
    pub concert: bool,
    pub reduced_motion: bool,
    pub use_preset_color: bool,
    pub preset_index: u8,
}

impl Default for EngineConfig {
    fn default() -> Self {
        Self {
            sensitivity: 1.0,
            bass_gain: 1.0,
            mid_gain: 1.0,
            high_gain: 1.0,
            punch: 1.0,
            speed: 1.0,
            reactions_per_beat: 1.0,
            fixed_bpm: 0.0,
            db_enabled: false,
            db_bpm_raw: 0.0,
            grid_strength: GridStrength::Balanced,
            beam_scale: 1.0,
            jump_scale: 1.0,
            hold_scale: 1.0,
            gentle: true,
            concert: false,
            reduced_motion: false,
            use_preset_color: false,
            preset_index: 0,
        }
    }
}

fn clampf(v: f32, lo: f32, hi: f32, fallback: f32) -> f32 {
    if v.is_nan() {
        fallback
    } else {
        v.clamp(lo, hi)
    }
}

impl EngineConfig {
    pub fn from_settings(s: &AppSettings) -> Self {
        let preset_index = PRESET_PALETTES
            .iter()
            .position(|(id, _, _)| *id == s.visualPresetPalette)
            .unwrap_or(0) as u8;
        Self {
            sensitivity: clampf(s.visualSensitivity as f32, 0.5, 2.0, 1.0),
            bass_gain: clampf(s.visualBassGain as f32, 0.0, 2.0, 1.0),
            mid_gain: clampf(s.visualMidGain as f32, 0.0, 2.0, 1.0),
            high_gain: clampf(s.visualHighGain as f32, 0.0, 2.0, 1.0),
            punch: clampf(s.visualPunch as f32, 0.0, 4.0, 1.0),
            speed: clampf(s.visualSpeed as f32, 0.5, 2.0, 1.0),
            reactions_per_beat: clampf(s.visualReactionsPerBeat as f32, 0.25, 4.0, 1.0),
            fixed_bpm: if s.visualFixedBpm <= 0 {
                0.0
            } else {
                clampf(s.visualFixedBpm as f32, 60.0, 180.0, 0.0)
            },
            db_enabled: s.visualDbBpmEnabled,
            db_bpm_raw: 0.0,
            grid_strength: GridStrength::from_str(&s.bpmGridStrength),
            beam_scale: clampf(s.visualBeamScale as f32, 0.0, 2.0, 1.0),
            jump_scale: clampf(s.visualJumpScale as f32, 0.0, 2.0, 1.0),
            hold_scale: clampf(s.visualHoldScale as f32, 0.0, 1.0, 1.0),
            gentle: s.visualGentle,
            concert: s.visualStyle == "concert" && !s.visualReducedMotion,
            reduced_motion: s.visualReducedMotion,
            use_preset_color: s.visualColorSource == "preset",
            preset_index,
        }
    }

    /// Flash-Deckel für Beat-Impulse (Electron `gentlePulseCap`).
    pub fn pulse_cap(&self) -> f32 {
        if self.reduced_motion {
            0.25
        } else if self.concert {
            2.4
        } else if self.gentle {
            1.0
        } else {
            1.6
        }
    }

    /// Effektive Intensität (Electron `effectiveIntensity`).
    pub fn effective_intensity(&self, base: f32) -> f32 {
        let v = clampf(base, 0.0, 2.5, 1.0);
        if self.reduced_motion {
            v.min(0.45)
        } else if self.concert {
            (v * 1.45).min(3.5)
        } else if self.gentle {
            v.min(1.6)
        } else {
            v
        }
    }

    fn threshold_factor(&self) -> f32 {
        let s = self.sensitivity;
        let f = if s >= 1.0 {
            1.0 - (s - 1.0) * 0.45
        } else {
            1.0 + (1.0 - s) * 0.9
        };
        f.clamp(0.45, 1.6)
    }
}

fn median_f32(values: &[f32]) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    // Obere Median-Semantik wie `sorted[len/2]`, aber per
    // `select_nth_unstable` in O(n) auf dem Stack statt Sortieren mit
    // Allokation (lief 6× pro Frame über die Flux-Fenster).
    if values.len() <= 128 {
        let mut buf = [0.0f32; 128];
        buf[..values.len()].copy_from_slice(values);
        let mid = values.len() / 2;
        buf[..values.len()].select_nth_unstable_by(mid, |a, b| {
            a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal)
        });
        buf[mid]
    } else {
        let mut sorted = values.to_vec();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        sorted[sorted.len() / 2]
    }
}

/// Adaptiver Onset-Schwellenwert (Electron `adaptiveThreshold`):
/// Median + 1.15 × 1.4826 × MAD über dem Flux-Fenster.
fn adaptive_threshold(window: &[f32]) -> f32 {
    if window.len() < 6 {
        return 0.08;
    }
    let med = median_f32(window);
    if window.len() <= 128 {
        let mut devs = [0.0f32; 128];
        for (d, w) in devs.iter_mut().zip(window.iter()) {
            *d = (w - med).abs();
        }
        let mad = median_f32(&devs[..window.len()]);
        (med + 1.15 * 1.4826 * mad).max(0.03)
    } else {
        let devs: Vec<f32> = window.iter().map(|v| (v - med).abs()).collect();
        let mad = median_f32(&devs);
        (med + 1.15 * 1.4826 * mad).max(0.03)
    }
}

/// Kick-Intervalle auf die Kandidaten-Periode falten (Electron
/// `foldBeatIntervals`, zwei Pässe).
fn fold_beat_intervals(intervals: &[f32]) -> Vec<f32> {
    let mut current = intervals.to_vec();
    for _ in 0..2 {
        let med = median_f32(&current);
        if med <= 0.0 {
            break;
        }
        current = current
            .iter()
            .map(|&iv| {
                let ratio = iv / med;
                if ratio >= 1.5 {
                    iv / (ratio.round().max(1.0))
                } else if ratio <= 0.66 {
                    iv * 2.0
                } else {
                    iv
                }
            })
            .collect();
    }
    current
}

fn circ_dist_ms(t: f64, phase: f64, period: f64) -> f64 {
    if period <= 0.0 || !period.is_finite() {
        return f64::INFINITY;
    }
    let r = (t - phase).rem_euclid(period);
    r.min(period - r)
}

/// Phase-fittender Grid-Schätzer (Electron Phase 3, `estimateTempoGrid`):
/// bewertet BPM-Kandidaten 55–190 gegen ein gemeinsames Zeitgitter.
fn estimate_tempo_grid(kick_times_ms: &[f64]) -> Option<(f32, f32, f64, f64)> {
    let n = kick_times_ms.len();
    if n < 4 {
        return None;
    }
    let intervals: Vec<f32> = kick_times_ms
        .windows(2)
        .map(|w| ((w[1] - w[0]) / 1000.0) as f32)
        .filter(|iv| *iv > 0.0)
        .collect();
    let folded = fold_beat_intervals(&intervals);
    let mean_folded = if folded.is_empty() {
        0.0
    } else {
        folded.iter().sum::<f32>() / folded.len() as f32
    };
    let reference_bpm = if mean_folded > 0.0 {
        (60.0 / mean_folded).clamp(50.0, 190.0)
    } else {
        120.0
    };
    let weights: Vec<f64> = (0..n).map(|i| 0.94f64.powi((n - 1 - i) as i32)).collect();
    let weight_sum: f64 = weights.iter().sum();
    let circ_mean_phase = |period_ms: f64, kernel_phase: Option<f64>| -> f64 {
        let (mut sx, mut sy) = (0.0f64, 0.0f64);
        for i in 0..n {
            let residue = kick_times_ms[i].rem_euclid(period_ms) / period_ms;
            let angle = residue * std::f64::consts::TAU;
            let mut w = weights[i];
            if let Some(kp) = kernel_phase {
                let d = circ_dist_ms(kick_times_ms[i], kp, period_ms);
                w *= (-0.5 * (d / 50.0).powi(2)).exp();
            }
            sx += w * angle.cos();
            sy += w * angle.sin();
        }
        let mut phase = (sy.atan2(sx) / std::f64::consts::TAU) * period_ms;
        if phase < 0.0 {
            phase += period_ms;
        }
        phase
    };
    let mut candidates: Vec<(i32, f64, f64, f64)> = Vec::new();
    for bpm in 55..=190 {
        let period_ms = 60000.0 / bpm as f64;
        let mut phase = circ_mean_phase(period_ms, None);
        phase = circ_mean_phase(period_ms, Some(phase));
        phase = circ_mean_phase(period_ms, Some(phase));
        let mut sum = 0.0f64;
        for i in 0..n {
            let d = circ_dist_ms(kick_times_ms[i], phase, period_ms);
            sum += weights[i] * (-0.5 * (d / 50.0).powi(2)).exp();
        }
        candidates.push((bpm, sum / weight_sum, phase, period_ms));
    }
    let mut chosen = candidates[0];
    let mut chosen_adj = f64::NEG_INFINITY;
    for cand in &candidates {
        let adj = cand.1 - 0.7 * (cand.0 as f64 / reference_bpm as f64).ln().abs();
        if adj > chosen_adj {
            chosen_adj = adj;
            chosen = *cand;
        }
    }
    let mut rival_score = 0.0f64;
    for cand in &candidates {
        let ratio = cand.0 as f64 / chosen.0 as f64;
        if (ratio.log2().abs()) < 1.06f64.log2() {
            continue;
        }
        let harmonic = [1.0 / 3.0, 0.5, 2.0 / 3.0, 1.5, 2.0, 3.0]
            .iter()
            .any(|h| (ratio - h).abs() / h < 0.08);
        if !harmonic {
            rival_score = rival_score.max(cand.1);
        }
    }
    let margin = (1.0 - (rival_score - chosen.1).max(0.0) / 0.3).clamp(0.0, 1.0);
    let near_rival_penalty = if rival_score > chosen.1 - 0.1 { 0.9 } else { 1.0 };
    let mut scores: Vec<f64> = candidates.iter().map(|c| c.1).collect();
    scores.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let baseline = scores[scores.len() / 2];
    let evidence = ((chosen.1 - baseline) / (1.0 - baseline).max(0.05)).clamp(0.0, 1.0);
    let combined = 0.65 * evidence + 0.35 * chosen.1;
    let sample = (n as f64 / 10.0).min(1.0);
    let confidence = (combined * (0.35 + 0.65 * margin) * near_rival_penalty * sample).clamp(0.0, 1.0);
    Some((chosen.0 as f32, confidence as f32, chosen.2, chosen.3))
}

/// Phasen-Fit für ein vorgegebenes Tempo (Electron `estimatePhaseForBpm`).
fn estimate_phase_for_bpm(kick_times_ms: &[f64], bpm: f32) -> Option<(f64, f64, f32)> {
    let n = kick_times_ms.len();
    if n < 3 || bpm <= 0.0 || !bpm.is_finite() {
        return None;
    }
    let period_ms = 60000.0 / bpm as f64;
    if period_ms <= 0.0 || !period_ms.is_finite() {
        return None;
    }
    let weights: Vec<f64> = (0..n).map(|i| 0.94f64.powi((n - 1 - i) as i32)).collect();
    let weight_sum: f64 = weights.iter().sum();
    let circ_mean = |kernel_phase: Option<f64>| -> f64 {
        let (mut sx, mut sy) = (0.0f64, 0.0f64);
        for i in 0..n {
            let residue = kick_times_ms[i].rem_euclid(period_ms) / period_ms;
            let angle = residue * std::f64::consts::TAU;
            let mut w = weights[i];
            if let Some(kp) = kernel_phase {
                let d = circ_dist_ms(kick_times_ms[i], kp, period_ms);
                w *= (-0.5 * (d / 45.0).powi(2)).exp();
            }
            sx += w * angle.cos();
            sy += w * angle.sin();
        }
        let mut phase = (sy.atan2(sx) / std::f64::consts::TAU) * period_ms;
        if phase < 0.0 {
            phase += period_ms;
        }
        phase
    };
    let mut phase = circ_mean(None);
    phase = circ_mean(Some(phase));
    phase = circ_mean(Some(phase));
    let mut sum = 0.0f64;
    for i in 0..n {
        let d = circ_dist_ms(kick_times_ms[i], phase, period_ms);
        sum += weights[i] * (-0.5 * (d / 45.0).powi(2)).exp();
    }
    let score = if weight_sum > 0.0 { sum / weight_sum } else { 0.0 };
    let score = score.clamp(0.0, 1.0);
    let sample = (n as f64 / 4.0).min(1.0);
    Some((phase, period_ms, (score * sample) as f32))
}

// ── Feature-Ableitung aus den 24 Bändern ─────────────────────────────────

#[derive(Debug)]
struct FeatureTracker {
    prev_sub: f32,
    prev_bass: f32,
    prev_mid: f32,
    prev_high: f32,
    smooth: [f32; BAND_COUNT],
    kick_window: Vec<f32>,
    snare_window: Vec<f32>,
    hat_window: Vec<f32>,
    kick_env: f32,
    snare_env: f32,
    hat_env: f32,
    /// Akkumulierte Engine-Zeit in ms (Kick-Zeitstempel/Zeitbasis).
    t_ms: f64,
    last_kick_ms: f64,
    last_snare_ms: f64,
    last_hat_ms: f64,
    kick_times: Vec<f64>,
    beat_intervals: Vec<f32>,
    bpm_smooth: Option<f32>,
    bpm_conf: f32,
    bpm_conf_target: f32,
    grid_anchor_ms: Option<f64>,
    grid_period_ms: f32,
    gated_acc: f32,
    last_sub_idx: i64,
    bass_hold_env: f32,
    lead_hold_env: f32,
}

impl Default for FeatureTracker {
    fn default() -> Self {
        // Refractories starten aus der Vergangenheit (t_ms beginnt bei 0),
        // damit der erste echte Beat sofort als Onset durchgeht.
        Self {
            prev_sub: 0.0,
            prev_bass: 0.0,
            prev_mid: 0.0,
            prev_high: 0.0,
            smooth: [0.0; BAND_COUNT],
            kick_window: Vec::new(),
            snare_window: Vec::new(),
            hat_window: Vec::new(),
            kick_env: 0.0,
            snare_env: 0.0,
            hat_env: 0.0,
            t_ms: 0.0,
            last_kick_ms: -10_000.0,
            last_snare_ms: -10_000.0,
            last_hat_ms: -10_000.0,
            kick_times: Vec::new(),
            beat_intervals: Vec::new(),
            bpm_smooth: None,
            bpm_conf: 0.0,
            bpm_conf_target: 0.0,
            grid_anchor_ms: None,
            grid_period_ms: 500.0,
            gated_acc: 0.0,
            last_sub_idx: -1,
            bass_hold_env: 0.0,
            lead_hold_env: 0.0,
        }
    }
}

const FLUX_WINDOW: usize = 90;

impl FeatureTracker {
    /// Bekanntes Tempo (fest oder DB mit Oktav-Auflösung, Electron
    /// `knownTempoBpm` + `resolveDbBpm` vereinfacht).
    fn known_bpm(&self, cfg: &EngineConfig) -> Option<f32> {
        if cfg.fixed_bpm > 0.0 {
            return Some(cfg.fixed_bpm);
        }
        if cfg.db_enabled && cfg.db_bpm_raw >= 30.0 {
            match self.bpm_smooth {
                None => Some(cfg.db_bpm_raw),
                Some(live) => {
                    let mut best: Option<(f32, f32)> = None;
                    for factor in [0.5f32, 1.0, 2.0] {
                        let rel = (live / (cfg.db_bpm_raw * factor) - 1.0).abs();
                        if best.map(|(_, br)| rel < br).unwrap_or(true) {
                            best = Some((cfg.db_bpm_raw * factor, rel));
                        }
                    }
                    match best {
                        Some((eff, rel)) if rel <= 0.08 => Some(eff),
                        _ => None, // Drift-Fallback: DB ignorieren
                    }
                }
            }
        } else {
            None
        }
    }

    fn known_agreed(&self, cfg: &EngineConfig) -> bool {
        if cfg.fixed_bpm > 0.0 {
            return true;
        }
        // DB gilt als bestätigt, wenn sie gegen die Live-Schätzung passt.
        if cfg.db_enabled && cfg.db_bpm_raw >= 30.0 {
            if let Some(live) = self.bpm_smooth {
                if let Some(eff) = self.known_bpm(cfg) {
                    return (live / eff - 1.0).abs() <= 0.08;
                }
            }
        }
        false
    }

    fn recompute_tempo(&mut self, cfg: &EngineConfig) {
        let known = self.known_bpm(cfg);
        if let Some(kbpm) = known {
            if self.kick_times.len() >= 3 {
                if let Some((phase, period, _conf)) = estimate_phase_for_bpm(&self.kick_times, kbpm) {
                    self.grid_anchor_ms = Some(phase);
                    self.grid_period_ms = period as f32;
                }
            }
            if cfg.fixed_bpm > 0.0 {
                self.bpm_smooth = Some(kbpm);
                self.bpm_conf_target = 1.0;
                return;
            }
        }
        if let Some((bpm, conf, phase, period)) = estimate_tempo_grid(&self.kick_times) {
            self.bpm_smooth = Some(match self.bpm_smooth {
                None => bpm,
                Some(s) => s + (bpm - s) * 0.35,
            });
            self.bpm_conf_target = conf;
            if known.is_none() {
                let last_kick = *self.kick_times.last().unwrap_or(&0.0);
                let k = ((last_kick - phase) / period).floor();
                self.grid_anchor_ms = Some(phase + k * period);
                self.grid_period_ms = period as f32;
            }
        } else if known.is_none() {
            self.bpm_conf_target = 0.0;
        }
    }

    fn update(&mut self, bands: &[f32; BAND_COUNT], dt: f32, cfg: &EngineConfig) -> SceneParams {
        self.t_ms += dt as f64 * 1000.0;
        let t = self.t_ms;
        let known_prev = self.known_bpm(cfg);
        let eff_bpm_tau = known_prev.or(self.bpm_smooth).unwrap_or(116.0);
        let quarter_ms = 60000.0 / eff_bpm_tau.max(1.0);
        // Puls-Abklingen tempo-skaliert (Electron tempoScaledTaus-Näherung).
        let kick_tau = ((quarter_ms * 0.3).clamp(60.0, 200.0) / 1000.0) as f32;
        let snare_tau = ((quarter_ms * 0.25).clamp(60.0, 180.0) / 1000.0) as f32;
        let hat_tau = ((quarter_ms * 0.12).clamp(35.0, 85.0) / 1000.0) as f32;
        self.kick_env *= (-dt / kick_tau).exp();
        self.snare_env *= (-dt / snare_tau).exp();
        self.hat_env *= (-dt / hat_tau).exp();

        // Band-Hüllkurven mit Gains; Angriff 25 ms / Abfall 220 ms
        // (Electron-VisualStage-Werte attackSec/releaseSec).
        for i in 0..BAND_COUNT {
            let gain = if i < 4 {
                cfg.bass_gain
            } else if (8..16).contains(&i) {
                cfg.mid_gain
            } else if i >= 18 {
                cfg.high_gain
            } else {
                1.0
            };
            let target = (bands[i] * gain).clamp(0.0, 1.0);
            let tau = if target > self.smooth[i] { 0.025 } else { 0.22 };
            let coeff = 1.0 - (-dt / tau).exp();
            self.smooth[i] += (target - self.smooth[i]) * coeff;
        }
        let avg = |range: std::ops::Range<usize>| -> f32 {
            range.clone().map(|i| self.smooth[i]).sum::<f32>() / (range.len() as f32)
        };
        let sub = avg(0..2);
        let bass = avg(0..4);
        let mid = avg(8..16);
        let high = avg(18..24);
        let energy = avg(0..24);
        let t_factor = cfg.threshold_factor();

        // ── Kick: Sub-/Bass-Flux + adaptive Schwelle + Grid-Gate ──
        let kick_rise = (sub - self.prev_sub).max(0.0) + 0.5 * (bass - self.prev_bass).max(0.0);
        let mut kick_threshold = adaptive_threshold(&self.kick_window) * t_factor;
        self.kick_window.push(kick_rise);
        if self.kick_window.len() > FLUX_WINDOW {
            self.kick_window.remove(0);
        }
        let mut kick_flux_floor = 0.11 * t_factor;
        let known_bpm_now = self.known_bpm(cfg);
        if let (Some(kbpm), Some(anchor)) = (known_bpm_now, self.grid_anchor_ms) {
            let period = 60000.0 / kbpm as f64;
            let dist_norm = circ_dist_ms(t, anchor, period) / period;
            let strength = cfg.grid_strength.effective(self.known_agreed(cfg));
            let on_window = if strength == GridStrength::Strict { 0.15 } else { 0.18 };
            let gate_scale = if dist_norm <= on_window {
                match strength {
                    GridStrength::Strict => 0.78,
                    GridStrength::Balanced => 0.85,
                    GridStrength::Subtle => 0.92,
                }
            } else if dist_norm > 0.22 {
                match strength {
                    GridStrength::Strict => 1.4,
                    GridStrength::Balanced => 1.25,
                    GridStrength::Subtle => 1.1,
                }
            } else {
                1.0
            };
            kick_threshold *= gate_scale;
            kick_flux_floor *= gate_scale;
        }
        let kick_strong = sub > 0.16 && sub > mid * 1.05;
        let quarter_known = known_bpm_now
            .or(self.bpm_smooth)
            .map(|b| 60000.0 / b as f64)
            .unwrap_or(0.0);
        let kick_cooldown = if quarter_known > 0.0 {
            (quarter_known * 0.48).clamp(150.0, 280.0)
        } else {
            240.0
        };
        if kick_rise > kick_threshold
            && kick_rise > kick_flux_floor
            && energy > 0.06
            && kick_strong
            && t - self.last_kick_ms >= kick_cooldown
        {
            let interval_sec = ((t - self.last_kick_ms) / 1000.0) as f32;
            if self.last_kick_ms > -1.0e8 && (0.24..=1.6).contains(&interval_sec) {
                self.beat_intervals.push(interval_sec);
                if self.beat_intervals.len() > 16 {
                    self.beat_intervals.remove(0);
                }
            }
            self.last_kick_ms = t;
            self.kick_times.push(t);
            if self.kick_times.len() > 32 {
                self.kick_times.remove(0);
            }
            self.recompute_tempo(cfg);
            // Reaktionen-pro-beat-Gating für <1 (Electron gatedAcc).
            let gated = if cfg.reactions_per_beat >= 1.0 {
                true
            } else {
                self.gated_acc += cfg.reactions_per_beat;
                let g = self.gated_acc >= 1.0 - 1e-9;
                if g {
                    self.gated_acc -= 1.0;
                }
                g
            };
            if gated {
                self.kick_env = 1.0;
            }
        }

        // ── Snare (Mitten-Flux, Fallback ohne dedizierte Hüllkurve) ──
        let snare_rise = (mid - self.prev_mid).max(0.0);
        let snare_threshold = adaptive_threshold(&self.snare_window) * t_factor;
        self.snare_window.push(snare_rise);
        if self.snare_window.len() > FLUX_WINDOW {
            self.snare_window.remove(0);
        }
        if energy > 0.08
            && mid > 0.14
            && snare_rise > snare_threshold
            && snare_rise > 0.15
            && t - self.last_snare_ms >= 200.0
        {
            self.last_snare_ms = t;
            self.snare_env = 1.0;
        }

        // ── Hi-Hat (Höhen-Flux) ──
        let hat_rise = (high - self.prev_high).max(0.0);
        let hat_threshold = adaptive_threshold(&self.hat_window) * t_factor;
        self.hat_window.push(hat_rise);
        if self.hat_window.len() > FLUX_WINDOW {
            self.hat_window.remove(0);
        }
        if energy > 0.05
            && high > 0.12
            && hat_rise > hat_threshold
            && hat_rise > 0.10
            && t - self.last_hat_ms >= 75.0
        {
            self.last_hat_ms = t;
            self.hat_env = 1.0;
        }
        self.prev_sub = sub;
        self.prev_bass = bass;
        self.prev_mid = mid;
        self.prev_high = high;

        // ── Sub-Beat-Synthpulse (>1 Reaktion/Beat, Confidence-Gate) ──
        let known_now = self.known_bpm(cfg);
        let eff_bpm = known_now.or(self.bpm_smooth);
        if cfg.reactions_per_beat > 1.0 {
            if let Some(bpm) = eff_bpm {
                if known_now.is_some() || self.bpm_conf >= 0.7 {
                    let period = 60000.0 / bpm as f64;
                    let anchor = self.grid_anchor_ms.unwrap_or(self.last_kick_ms);
                    let rel = (t - anchor) / period;
                    let sub_idx = (rel * cfg.reactions_per_beat as f64).floor() as i64;
                    if sub_idx > self.last_sub_idx {
                        self.last_sub_idx = sub_idx;
                        if rel.fract() > 0.02 {
                            let strength = match cfg.grid_strength {
                                GridStrength::Subtle => 0.35,
                                GridStrength::Balanced => 0.6,
                                GridStrength::Strict => 0.85,
                            };
                            let conf = if known_now.is_some() { 1.0 } else { self.bpm_conf };
                            self.kick_env = self.kick_env.max(strength * conf);
                        }
                    }
                }
            }
        }

        // ── BPM-Confidence-Glättung + Stale-Zerfall ──
        if cfg.fixed_bpm > 0.0 {
            self.bpm_conf = 1.0;
            self.bpm_conf_target = 1.0;
        } else {
            if self.last_kick_ms < -1.0e8 {
                self.bpm_conf_target = 0.0;
            } else {
                let period = self.grid_period_ms as f64;
                let timeout = (period * 6.0).max(4000.0);
                if t - self.last_kick_ms > timeout {
                    self.bpm_conf_target *= (-dt / 2.5).exp();
                    if self.bpm_conf_target < 0.005 {
                        self.bpm_conf_target = 0.0;
                    }
                }
            }
            let tau_conf = if self.bpm_conf_target > self.bpm_conf { 0.4 } else { 1.8 };
            self.bpm_conf += (self.bpm_conf_target - self.bpm_conf) * (1.0 - (-dt / tau_conf).exp());
            if (self.bpm_conf_target - self.bpm_conf).abs() < 0.005 {
                self.bpm_conf = self.bpm_conf_target;
            }
            self.bpm_conf = self.bpm_conf.clamp(0.0, 1.0);
        }

        // ── Holds (langsames Sustain-Envelope, Näherung) ──
        let hold_track = |env: &mut f32, level: f32, dt: f32| {
            let tau = if level > *env { 0.08 } else { 1.4 };
            *env += (level - *env) * (1.0 - (-dt / tau).exp());
        };
        hold_track(&mut self.bass_hold_env, bass, dt);
        hold_track(&mut self.lead_hold_env, mid, dt);
        let bass_hold = ((self.bass_hold_env - 0.12) / 0.55).clamp(0.0, 1.0);
        let lead_hold = ((self.lead_hold_env - 0.12) / 0.55).clamp(0.0, 1.0);

        // ── Beat-Phase auf dem Grid ──
        let eff_bpm_out = known_now.or(self.bpm_smooth).unwrap_or(0.0);
        let beat_phase = if eff_bpm_out > 0.0 {
            let period = 60000.0 / eff_bpm_out as f64;
            let anchor = self.grid_anchor_ms.unwrap_or(self.last_kick_ms);
            (((t - anchor) / period).rem_euclid(1.0)) as f32
        } else {
            0.0
        };

        let cap = cfg.pulse_cap();
        SceneParams {
            bass,
            mid,
            high,
            kick: (self.kick_env * cfg.punch).min(cap),
            snare: self.snare_env.min(cap),
            hat: self.hat_env.min(cap),
            energy,
            bands: self.smooth,
            bass_hold,
            lead_hold,
            beat_phase,
            bpm: eff_bpm_out,
            confidence: self.bpm_conf,
            beam: cfg.beam_scale,
            jump: cfg.jump_scale,
            hold_scale: cfg.hold_scale,
            ..Default::default()
        }
    }
}

/// Demo-Bänder (gleiche Synthese wie der Balken-Visualizer im Demo-Modus).
fn demo_bands(t: f32) -> [f32; BAND_COUNT] {
    let mut out = [0f32; BAND_COUNT];
    for (i, v) in out.iter_mut().enumerate() {
        let env = 0.45 + 0.35 * (t * 2.1 + i as f32 * 0.7).sin().max(0.0);
        let beat = if (t * 2.0).fract() < 0.12 { 1.0 } else { 0.4 };
        *v = (env * beat).clamp(0.0, 1.0);
    }
    out
}

/// Render-Thread: Auto-Regie (12 s, 1,5 s Crossfade), Ziel-FPS-Pacing,
/// neueste Frame-Ablage für den UI-Thread. Stoppt sauber per `running`.
pub fn spawn_renderer(
    running: Arc<AtomicBool>,
    demo: bool,
    levels: crate::visualizer::SharedLevels,
    cover_sink: SharedCover,
    cover_color: SharedCoverColor,
    frame_sink: SharedFrame,
    mode: Arc<Mutex<String>>,
    intensity: Arc<Mutex<f64>>,
    target_fps: Arc<Mutex<i32>>,
    visuals_enabled: Arc<AtomicBool>,
    visual_offset_ms: Arc<Mutex<i64>>,
    auto_scenes: Arc<Mutex<Vec<String>>>,
    quality: Arc<Mutex<String>>,
    engine: Arc<Mutex<EngineConfig>>,
    karaoke_visible: Arc<AtomicBool>,
    frame_pool: FramePool,
) {
    std::thread::spawn(move || {
        let started = Instant::now();
        let mut tracker = FeatureTracker::default();
        let mut scene_time = 0.0f32;
        let mut last_tick = Instant::now();
        let mut cover: Option<(u32, u32, Vec<u8>)> = None;
        let mut current = SceneId::Julia;
        let mut scene_started = Instant::now();
        let mut transition: Option<(SceneId, Instant)> = None;
        let mut quality_level: usize = 1; // Auto startet auf Mittelstufe (480×270)
        let mut render_ema_ms = 16.0f32;
        let mut slow_frames = 0u32;
        let mut fast_frames = 0u32;
        let max_len = (MAX_VIS_W * MAX_VIS_H * 4) as usize;
        let mut buf_cur = vec![0u8; max_len];
        let mut buf_next = vec![0u8; max_len];
        let mut buf_out = vec![0u8; max_len];
        let mut buf_pub = vec![0u8; max_len];
        // Auto-Pool-Cache: Whitelist nur bei Änderung neu filtern statt
        // pro Frame `Vec<String>` zu klonen und zu allozieren.
        let mut cached_whitelist: Vec<String> = Vec::new();
        let mut cached_pool: Vec<SceneId> = SceneId::AUTO_POOL.to_vec();
        let mut pool_primed = false;
        // Zustandsbehaftete Szenen (Slice D) leben hier im Render-Thread.
        let mut stateful = StatefulScenes::new();

        while running.load(Ordering::Relaxed) {
            let enabled = visuals_enabled.load(Ordering::Relaxed);
            let mode_str = mode.lock().map(|g| g.clone()).unwrap_or_else(|_| "auto".into());
            let fixed = SceneId::from_mode(&mode_str);
            if !enabled || fixed.is_none() {
                // Alten Frame verwerfen, damit beim Ausschalten kein
                // Standbild im Karaoke-Bild stehen bleibt.
                if let Ok(mut g) = frame_sink.lock() {
                    *g = None;
                }
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            if !karaoke_visible.load(Ordering::Relaxed) {
                // Das Visual-Bild wird nur im Karaoke-Overlay gezeigt –
                // ohne Karaoke rendert der Thread sonst mit voller FPS
                // ins Leere (Frame wird nie abgeholt). Sink leeren und
                // schlafen; `last_tick` zurücksetzen, damit `dt` beim
                // Wiedereinschalten nicht springt.
                if let Ok(mut g) = frame_sink.lock() {
                    if let Some((_, _, old)) = g.take() {
                        if let Ok(mut pg) = frame_pool.lock() {
                            if pg.len() < 2 {
                                pg.push(old);
                            }
                        }
                    }
                }
                last_tick = Instant::now();
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            if let Ok(mut g) = cover_sink.lock() {
                if g.is_some() {
                    cover = g.take();
                }
            }
            let now = Instant::now();
            let dt = now.duration_since(last_tick).as_secs_f32().min(0.1).max(0.001);
            last_tick = now;
            let bands = if demo {
                demo_bands(now.duration_since(started).as_secs_f32())
            } else {
                levels.lock().map(|g| *g).unwrap_or([0.0; BAND_COUNT])
            };
            let cfg = engine.lock().map(|g| *g).unwrap_or_default();
            let mut params = tracker.update(&bands, dt, &cfg);
            // Szenenzeit läuft mit visualSpeed (Engine-Zeitbasis bleibt echt).
            scene_time += dt * cfg.speed;
            // Sync-Versatz: Szene läuft um visualOffsetMs versetzt
            // (Ausgleich für Bluetooth-/TV-Verzögerung der Visuals).
            let offset_s = visual_offset_ms.lock().map(|g| *g).unwrap_or(0) as f32 / 1000.0;
            params.time = scene_time + offset_s;
            let base_intensity = intensity.lock().map(|g| *g as f32).unwrap_or(1.0).clamp(0.0, 2.5);
            params.intensity = cfg.effective_intensity(base_intensity);
            let cover_pal = cover_color
                .lock()
                .map(|g| *g)
                .unwrap_or_else(|_| fallback_palette(""));
            let pal = if cfg.use_preset_color {
                PRESET_PALETTES[(cfg.preset_index as usize) % PRESET_PALETTES.len()].2
            } else {
                cover_pal
            };
            let cover_ref = cover.as_ref();

            // Ziel-Szene bestimmen (Auto-Regie oder fixer Modus).
            if let Ok(g) = auto_scenes.lock() {
                if !pool_primed || *g != cached_whitelist {
                    cached_whitelist = g.clone();
                    cached_pool = SceneId::auto_pool(&cached_whitelist);
                    pool_primed = true;
                }
            }
            let auto_pool = &cached_pool;
            let wanted = if mode_str == "auto" {
                if transition.is_none()
                    && now.duration_since(scene_started) > Duration::from_secs(12)
                {
                    let next = match auto_pool.iter().position(|s| *s == current) {
                        Some(pos) => auto_pool[(pos + 1) % auto_pool.len()],
                        None => auto_pool[0],
                    };
                    transition = Some((next, now));
                }
                match transition {
                    Some((next, t0)) => {
                        let t = now.duration_since(t0).as_secs_f32() / 1.5;
                        if t >= 1.0 {
                            current = next;
                            scene_started = now;
                            transition = None;
                            current
                        } else {
                            next
                        }
                    }
                    None => current,
                }
            } else {
                fixed.unwrap_or(SceneId::Julia)
            };

            // Renderauflösung nach Qualitätsstufe (Auto = adaptiv über
            // die gemessene Frame-Zeit, wie Electron QualityScaler).
            let quality_str = quality.lock().map(|g| g.clone()).unwrap_or_else(|_| "auto".into());
            let is_auto_quality = !matches!(quality_str.as_str(), "low" | "medium" | "high");
            let (vw, vh) = match quality_str.as_str() {
                "low" => (320, 180),
                "medium" => (480, 270),
                "high" => (640, 360),
                _ => QUALITY_LEVELS[quality_level],
            };
            let frame_len = (vw * vh * 4) as usize;
            // Zustandsbehaftete Szenen einmal pro Frame weiterschalten
            // (auch während eines Crossfades, wenn sie auf einer Seite aktiv sind).
            let gray_active = wanted == SceneId::GrayScott
                || (transition.is_some() && current == SceneId::GrayScott);
            let slit_active = wanted == SceneId::SlitScan
                || (transition.is_some() && current == SceneId::SlitScan);
            if gray_active {
                stateful.step_gray(&params, cfg.reduced_motion, vw < 480);
            }
            if slit_active {
                stateful.capture_slit(&params, pal, cover_ref);
            }
            let render_started = Instant::now();
            if let Some((next, t0)) = transition {
                let t = (now.duration_since(t0).as_secs_f32() / 1.5).clamp(0.0, 1.0);
                stateful.render(current, &params, pal, cover_ref, vw, vh, &mut buf_cur[..frame_len]);
                stateful.render(next, &params, pal, cover_ref, vw, vh, &mut buf_next[..frame_len]);
                blend_into(&buf_cur[..frame_len], &buf_next[..frame_len], t, &mut buf_out[..frame_len]);
                std::mem::swap(&mut buf_out, &mut buf_pub);
            } else {
                stateful.render(wanted, &params, pal, cover_ref, vw, vh, &mut buf_cur[..frame_len]);
                std::mem::swap(&mut buf_cur, &mut buf_pub);
            }
            // Frame ohne Kopie veröffentlichen: Der Puffer wandert in die
            // Sink (Länge `max_len`, die UI kopiert nur `vw*vh*4` Bytes),
            // ein noch nicht abgeholtter Vorgänger geht in den Pool zurück.
            // Der neue Pub-Puffer kommt aus dem Pool – im Steady State
            // keine Allokation pro Frame mehr.
            let frame_vec = std::mem::take(&mut buf_pub);
            if let Ok(mut g) = frame_sink.lock() {
                if let Some((_, _, old)) = g.replace((vw, vh, frame_vec)) {
                    if let Ok(mut pg) = frame_pool.lock() {
                        if pg.len() < 2 {
                            pg.push(old);
                        }
                    }
                }
            }
            buf_pub = frame_pool
                .lock()
                .ok()
                .and_then(|mut pg| pg.pop())
                .unwrap_or_default();
            if buf_pub.len() < max_len {
                buf_pub.resize(max_len, 0);
            }
            if is_auto_quality {
                let render_ms = render_started.elapsed().as_secs_f32() * 1000.0;
                render_ema_ms = render_ema_ms * 0.9 + render_ms * 0.1;
                if render_ema_ms > 26.0 {
                    slow_frames += 1;
                    fast_frames = 0;
                } else if render_ema_ms < 9.0 {
                    fast_frames += 1;
                    slow_frames = 0;
                } else {
                    slow_frames = 0;
                    fast_frames = 0;
                }
                if slow_frames >= 30 {
                    quality_level = (quality_level + 1).min(QUALITY_LEVELS.len() - 1);
                    slow_frames = 0;
                } else if fast_frames >= 240 {
                    quality_level = quality_level.saturating_sub(1);
                    fast_frames = 0;
                }
            }
            let fps = target_fps.lock().map(|g| *g).unwrap_or(0);
            let interval = if fps > 0 {
                Duration::from_secs_f32((1.0 / fps as f32).max(0.001))
            } else {
                Duration::from_millis(33)
            };
            let elapsed = now.elapsed();
            if elapsed < interval {
                std::thread::sleep(interval - elapsed);
            }
        }
    });
}

pub fn visuals_should_run(mode: &str, enabled_setting: bool) -> bool {
    enabled_setting && mode != "off"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn julia_frame_is_not_blank_and_varies() {
        let mut buf = vec![0u8; (64 * 36 * 4) as usize];
        let p = SceneParams { time: 3.0, bass: 0.6, mid: 0.3, ..Default::default() };
        render_scene_into(SceneId::Julia, &p, preset_palette("neon"), None, 64, 36, &mut buf);
        let mut distinct = std::collections::HashSet::new();
        for px in buf.chunks(4) {
            distinct.insert((px[0], px[1], px[2]));
        }
        assert!(distinct.len() > 20, "distinct={}", distinct.len());
        assert!(buf.chunks(4).all(|px| px[3] == 255));
    }

    #[test]
    fn all_scenes_render_without_panic() {
        let p = SceneParams { time: 1.5, bass: 0.4, mid: 0.5, high: 0.3, kick: 0.8, hat: 0.5, energy: 0.5, ..Default::default() };
        let pal = preset_palette("sunset");
        for scene in SceneId::AUTO_POOL {
            let mut buf = vec![0u8; (48 * 27 * 4) as usize];
            render_scene_into(scene, &p, pal, None, 48, 27, &mut buf);
            assert!(buf.chunks(4).all(|px| px[3] == 255), "{scene:?}");
        }
    }

    #[test]
    fn droste_with_cover_samples_cover_colors() {
        // 32×32-Cover mit vier Farb-Quadranten (rot/grün/blau/gelb) –
        // groß genug, dass auch das bilineare Sampling im Quadranten-
        // Inneren die reinen Cover-Farben trifft.
        let n = 32u32;
        let mut px = vec![0u8; (n * n * 4) as usize];
        for y in 0..n {
            for x in 0..n {
                let c: [u8; 3] = match (x >= n / 2, y >= n / 2) {
                    (false, false) => [255, 0, 0],
                    (true, false) => [0, 255, 0],
                    (false, true) => [0, 0, 255],
                    (true, true) => [255, 255, 0],
                };
                let i = ((y * n + x) * 4) as usize;
                px[i..i + 3].copy_from_slice(&c);
                px[i + 3] = 255;
            }
        }
        let cover = (n, n, px);
        let p = SceneParams { time: 0.7, ..Default::default() };
        let mut buf = vec![0u8; (32 * 18 * 4) as usize];
        render_scene_into(SceneId::Droste, &p, preset_palette("mono"), Some(&cover), 32, 18, &mut buf);
        let saturated = buf.chunks(4).filter(|px| {
            let mx = *px.iter().take(3).max().unwrap() as i32;
            let mn = *px.iter().take(3).min().unwrap() as i32;
            mx - mn > 120
        }).count();
        assert!(saturated > 10, "saturated={saturated}");
    }

    #[test]
    fn tracker_kick_decays() {
        let mut tr = FeatureTracker::default();
        let mut bands = [0f32; BAND_COUNT];
        bands[0..4].fill(0.9);
        let cfg = EngineConfig::default();
        let p1 = tr.update(&bands, 0.016, &cfg);
        let p2 = tr.update(&[0.0; BAND_COUNT], 0.5, &cfg);
        assert!(p1.kick > 0.5);
        assert!(p2.kick < p1.kick * 0.1);
    }

    #[test]
    fn new_formula_scenes_are_not_blank() {
        let p = SceneParams { time: 2.5, bass: 0.6, mid: 0.5, high: 0.3, kick: 0.7, snare: 0.4, hat: 0.5, energy: 0.5, bands: [0.5; BAND_COUNT], ..Default::default() };
        let pal = preset_palette("neon");
        for scene in [SceneId::GravitationalLens, SceneId::LiquidChrome, SceneId::Rorschach] {
            let mut buf = vec![0u8; (64 * 36 * 4) as usize];
            render_scene_into(scene, &p, pal, None, 64, 36, &mut buf);
            let mut distinct = std::collections::HashSet::new();
            for px in buf.chunks(4) {
                distinct.insert((px[0], px[1], px[2]));
            }
            assert!(distinct.len() > 15, "{scene:?} distinct={}", distinct.len());
            assert!(buf.chunks(4).all(|px| px[3] == 255), "{scene:?}");
        }
    }

    #[test]
    fn vector_scenes_render_with_and_without_cover() {
        let mut p = SceneParams { time: 3.0, bass: 0.6, mid: 0.5, high: 0.4, kick: 0.8, snare: 0.3, hat: 0.6, energy: 0.55, ..Default::default() };
        for i in 0..BAND_COUNT {
            p.bands[i] = 0.3 + 0.5 * (i as f32 / BAND_COUNT as f32);
        }
        let pal = preset_palette("ocean");
        let cover = (2u32, 2u32, vec![
            255, 80, 40, 255, 40, 220, 90, 255,
            60, 90, 255, 255, 230, 60, 255, 255,
        ]);
        for scene in [
            SceneId::XyOscilloscope,
            SceneId::Halftone,
            SceneId::CoverTileWave,
            SceneId::FftTerrain,
            SceneId::RuttEtra,
        ] {
            for cov in [None, Some(&cover)] {
                let mut buf = vec![0u8; (96 * 54 * 4) as usize];
                render_scene_into(scene, &p, pal, cov, 96, 54, &mut buf);
                assert!(buf.chunks(4).all(|px| px[3] == 255), "{scene:?}");
                let mut distinct = std::collections::HashSet::new();
                let mut bright = 0usize;
                for px in buf.chunks(4) {
                    distinct.insert((px[0], px[1], px[2]));
                    if px.iter().take(3).max().copied().unwrap_or(0) > 90 {
                        bright += 1;
                    }
                }
                assert!(distinct.len() > 8, "{scene:?} distinct={}", distinct.len());
                assert!(bright > 20, "{scene:?} bright={bright}");
            }
        }
    }

    #[test]
    fn tracker_carries_bands_into_params() {
        let mut tr = FeatureTracker::default();
        let mut bands = [0f32; BAND_COUNT];
        bands[3] = 0.8;
        bands[20] = 0.4;
        let p = tr.update(&bands, 0.016, &EngineConfig::default());
        assert!(p.bands[3] > 0.3, "bands[3]={}", p.bands[3]);
        assert!(p.bands[20] > 0.1, "bands[20]={}", p.bands[20]);
    }

    #[test]
    fn mode_off_parses_to_none() {
        assert_eq!(SceneId::from_mode("off"), None);
        assert_eq!(SceneId::from_mode("fractal"), Some(SceneId::Julia));
        assert_eq!(SceneId::from_mode("gravitational-lens"), Some(SceneId::GravitationalLens));
        assert_eq!(SceneId::from_mode("liquid-chrome-metaballs"), Some(SceneId::LiquidChrome));
        assert_eq!(SceneId::from_mode("rorschach-ink"), Some(SceneId::Rorschach));
        assert_eq!(SceneId::from_mode("xy-oscilloscope"), Some(SceneId::XyOscilloscope));
        assert_eq!(SceneId::from_mode("halftone-popart"), Some(SceneId::Halftone));
        assert_eq!(SceneId::from_mode("cover-tile-wave"), Some(SceneId::CoverTileWave));
        assert_eq!(SceneId::from_mode("fft-terrain-flyover"), Some(SceneId::FftTerrain));
        assert_eq!(SceneId::from_mode("rutt-etra-relief"), Some(SceneId::RuttEtra));
        assert_eq!(SceneId::from_mode("gray-scott-rd"), Some(SceneId::GrayScott));
        assert_eq!(SceneId::from_mode("slit-scan"), Some(SceneId::SlitScan));
        assert_eq!(SceneId::from_mode("typo-echo"), Some(SceneId::TypoEcho));
        assert_eq!(SceneId::from_mode("illuminati"), Some(SceneId::Illuminati));
        assert_eq!(SceneId::GrayScott.key(), "gray-scott-rd");
        assert_eq!(SceneId::SlitScan.key(), "slit-scan");
        assert_eq!(SceneId::TypoEcho.key(), "typo-echo");
        assert_eq!(SceneId::Illuminati.key(), "illuminati");
        assert!(!visuals_should_run("off", true));
        assert!(visuals_should_run("auto", true));
        // Auto-Pool-Whitelist: leer = alle, Teilmenge filtert, Unsinn = alle.
        assert_eq!(SceneId::auto_pool(&[]).len(), SceneId::AUTO_POOL.len());
        let filtered = SceneId::auto_pool(&["droste-cover-zoom".to_string()]);
        assert_eq!(filtered, vec![SceneId::Droste]);
        assert_eq!(SceneId::auto_pool(&["nope".to_string()]).len(), SceneId::AUTO_POOL.len());
        let filtered_d = SceneId::auto_pool(&["gray-scott-rd".to_string(), "typo-echo".to_string()]);
        assert_eq!(filtered_d, vec![SceneId::GrayScott, SceneId::TypoEcho]);
    }

    #[test]
    fn ring_buffer_wrap_semantics() {
        // Exakte Electron-Semantik (visuals-13.test.js).
        let mut ring: RingBuffer<i32> = RingBuffer::new(4);
        for v in [1, 2, 3, 4, 5, 6] {
            ring.push(v);
        }
        assert_eq!(ring.len(), 4);
        assert_eq!(ring.capacity(), 4);
        assert_eq!(ring.to_array_newest_first(), vec![6, 5, 4, 3]);
        assert_eq!(ring.get_from_newest(0), Some(6));
        assert_eq!(ring.get_from_newest(3), Some(3));
        assert_eq!(ring.get_from_newest(4), None);
        ring.push(7);
        assert_eq!(ring.to_array_newest_first(), vec![7, 6, 5, 4]);
        ring.clear();
        assert_eq!(ring.len(), 0);
        assert_eq!(ring.newest(), None);
    }

    #[test]
    fn gray_scott_clamp_stays_turing_stable() {
        for (f, k) in [(999.0, -5.0), (0.0, 0.0), (0.2, 0.2), (-1.0, 99.0), (0.03, 0.06)] {
            let c = clamp_gray_scott(f, k);
            assert!((0.008..=0.055).contains(&c.f), "F außerhalb: {}", c.f);
            assert!((0.045..=0.068).contains(&c.k), "k außerhalb: {}", c.k);
            let sum = c.f + c.k;
            assert!((0.054..=0.121).contains(&sum), "Summe instabil: {sum}");
        }
        assert!(clamp_gray_scott(f32::NAN, f32::INFINITY).f.is_finite());
    }

    #[test]
    fn gray_scott_develops_variance_and_reseeds_on_collapse() {
        let size = 48;
        let (mut u, mut v) = seed_gray_scott(size);
        let mut ou = vec![1.0f32; size * size];
        let mut ov = vec![0.0f32; size * size];
        for _ in 0..60 {
            step_gray_scott(&u, &v, &mut ou, &mut ov, size, GS_LABYRINTH);
            std::mem::swap(&mut u, &mut ou);
            std::mem::swap(&mut v, &mut ov);
        }
        assert!(gray_scott_variance(&v) > 1e-4, "Muster sollte Varianz haben");
        assert!(v.iter().all(|x| (0.0..=1.0).contains(x)), "Werte geklemmt");
        // Kollaps → Sim sät im nächsten Schritt neu (Varianz-Wächter).
        v.iter_mut().for_each(|x| *x = 0.0);
        let mut sim = GrayScottSim::with_size(size);
        sim.v = v;
        sim.u = u.clone();
        sim.step(&SceneParams::default(), false, false);
        assert!(sim.variance() > 1e-4, "Wächter muss neu gesät haben");
        // Ring-Impfung setzt Zellen auf v=0.3.
        let mut rv = vec![0.0f32; size * size];
        seed_gray_scott_ring(&mut rv, size, 0.42);
        assert!(rv.iter().any(|x| *x == 0.3));
        // Lerp: Endpunkte und Klemmung.
        assert_eq!(lerp_gray_scott(GS_POINTS, GS_LABYRINTH, 0.0), GS_POINTS);
        assert_eq!(lerp_gray_scott(GS_POINTS, GS_LABYRINTH, 1.0), GS_LABYRINTH);
    }

    #[test]
    fn gray_scott_sim_step_changes_pattern() {
        let mut sim = GrayScottSim::with_size(48);
        let p = SceneParams { kick: 0.9, lead_hold: 0.8, bass_hold: 0.5, ..Default::default() };
        let mut a = vec![0u8; (48 * 27 * 4) as usize];
        sim.render_into(&mut a, 48, 27, preset_palette("neon"));
        for _ in 0..10 {
            sim.step(&p, false, false);
        }
        let mut b = vec![0u8; (48 * 27 * 4) as usize];
        sim.render_into(&mut b, 48, 27, preset_palette("neon"));
        assert_ne!(a, b, "Simulation muss sich entwickeln");
        assert!(b.chunks(4).all(|px| px[3] == 255));
        let distinct: std::collections::HashSet<_> = b.chunks(4).map(|px| (px[0], px[1], px[2])).collect();
        assert!(distinct.len() > 10, "distinct={}", distinct.len());
    }

    #[test]
    fn typo_word_extraction_matches_electron() {
        assert_eq!(extract_typo_word("the quick brown fox jumps", "Song Title"), "quick");
        assert_eq!(extract_typo_word("die Stadt schläft und Neonlichter flackern", ""), "Neonlichter");
        assert_eq!(extract_typo_word("the and of to in", "My Song"), "Song");
        assert_eq!(extract_typo_word("", "Ein Titel"), "Titel");
        assert_eq!(extract_typo_word("   ", ""), "KARAOKE");
        assert_eq!(extract_typo_word("a an the", "x y"), "KARAOKE");
    }

    #[test]
    fn typo_echo_fade_and_alpha() {
        let mut te = TypoEcho::new();
        assert!(te.update("Neon", 0.016, false));
        assert!(te.fade > 0.0 && te.fade < 0.2);
        for _ in 0..200 {
            te.update("Neon", 0.05, false);
        }
        assert!(te.fade > 0.99);
        assert!(!te.update("Neon", 0.016, false), "gleiches Wort = kein Wechsel");
        assert!(te.update("Stadt", 0.016, false));
        assert!(te.fade < 0.2);
        // Alpha: Null bei Fade 0, gedeckelt durch Opacity, Gentle dämpft.
        assert_eq!(typo_echo_alpha(0.35, 0.0, 1.0, false), 0.0);
        let full = typo_echo_alpha(1.0, 1.0, 1.0, false);
        assert!((full - 0.55).abs() < 1e-6);
        let gentle = typo_echo_alpha(1.0, 1.0, 1.0, true);
        assert!(gentle < full);
        assert!(typo_echo_alpha(5.0, 1.0, 1.0, false) <= 1.0);
    }

    #[test]
    fn slit_scan_captures_and_composites() {
        let pal = preset_palette("ocean");
        let p = SceneParams { time: 1.0, energy: 0.6, beat_phase: 0.3, bpm: 120.0, ..Default::default() };
        let mut slit = SlitScanState::new();
        assert_eq!(slit.len(), 0);
        // Capture-Kadenz: jeder 2. Aufruf schreibt einen Slot.
        slit.capture(&p, pal, None);
        assert_eq!(slit.len(), 0);
        slit.capture(&p, pal, None);
        assert_eq!(slit.len(), 1);
        for i in 0..50 {
            let mut pp = p;
            pp.time = 1.0 + i as f32 * 0.1;
            slit.capture(&pp, pal, None);
        }
        assert_eq!(slit.len(), SLIT_SLOTS);
        let mut buf = vec![0u8; (64 * 36 * 4) as usize];
        slit.composite(&mut buf, 64, 36, &p, pal);
        assert!(buf.chunks(4).all(|px| px[3] == 255));
        let distinct: std::collections::HashSet<_> = buf.chunks(4).map(|px| (px[0], px[1], px[2])).collect();
        assert!(distinct.len() > 10, "distinct={}", distinct.len());
        // Mit Cover als Quelle ebenfalls nicht leer.
        let cover = (2u32, 2u32, vec![
            255, 80, 40, 255, 40, 220, 90, 255,
            60, 90, 255, 255, 230, 60, 255, 255,
        ]);
        let mut slit2 = SlitScanState::new();
        for _ in 0..10 {
            slit2.capture(&p, pal, Some(&cover));
        }
        let mut buf2 = vec![0u8; (64 * 36 * 4) as usize];
        slit2.composite(&mut buf2, 64, 36, &p, pal);
        let distinct2: std::collections::HashSet<_> = buf2.chunks(4).map(|px| (px[0], px[1], px[2])).collect();
        assert!(distinct2.len() > 5, "distinct={}", distinct2.len());
    }

    #[test]
    fn slit_orientation_flips_at_bar_with_snare() {
        let mut slit = SlitScanState::new();
        assert!(slit.is_vertical());
        // 4 Beat-Wraps lang mit starkem Snare am Wrap → Flip an der 4. Grenze.
        for _bar in 0..4 {
            let mut p = SceneParams { bpm: 120.0, beat_phase: 0.9, snare: 0.9, ..Default::default() };
            slit.update_orientation(&p);
            p.beat_phase = 0.1;
            slit.update_orientation(&p);
        }
        assert!(!slit.is_vertical());
        // Ohne Snare kein Flip.
        for _bar in 0..8 {
            let mut p = SceneParams { bpm: 120.0, beat_phase: 0.9, snare: 0.0, ..Default::default() };
            slit.update_orientation(&p);
            p.beat_phase = 0.05;
            slit.update_orientation(&p);
        }
        assert!(!slit.is_vertical());
    }

    #[test]
    fn illuminati_and_typo_bg_render_not_blank() {
        let p = SceneParams { time: 2.0, bass: 0.6, kick: 0.8, hat: 0.5, energy: 0.5, ..Default::default() };
        let pal = preset_palette("sunset");
        for scene in [SceneId::Illuminati, SceneId::TypoEcho, SceneId::GrayScott, SceneId::SlitScan] {
            let mut buf = vec![0u8; (96 * 54 * 4) as usize];
            render_scene_into(scene, &p, pal, None, 96, 54, &mut buf);
            assert!(buf.chunks(4).all(|px| px[3] == 255), "{scene:?}");
            let distinct: std::collections::HashSet<_> = buf.chunks(4).map(|px| (px[0], px[1], px[2])).collect();
            assert!(distinct.len() > 12, "{scene:?} distinct={}", distinct.len());
        }
        // StatefulScenes-Pfad (Gray weiterentwickeln + Slit aus Ring).
        let mut st = StatefulScenes::new();
        for i in 0..6 {
            let pp = SceneParams { time: i as f32 * 0.2, kick: 0.9, ..Default::default() };
            st.step_gray(&pp, false, false);
            st.capture_slit(&pp, pal, None);
            st.capture_slit(&pp, pal, None);
        }
        for scene in [SceneId::GrayScott, SceneId::SlitScan] {
            let mut buf = vec![0u8; (64 * 36 * 4) as usize];
            st.render(scene, &p, pal, None, 64, 36, &mut buf);
            assert!(buf.chunks(4).all(|px| px[3] == 255), "{scene:?}");
        }
    }
}
