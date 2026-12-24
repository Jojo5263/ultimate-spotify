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

use crate::visualizer::BAND_COUNT;
use rayon::prelude::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

pub const VIS_W: u32 = 480;
pub const VIS_H: u32 = 270;

/// Frame, den der UI-Thread als Slint-Bild übernimmt.
pub type SharedFrame = Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>;

/// Cover-Pixel (≤640²) für die Droste-Szene + dominante Farbe (Palette A).
pub type SharedCover = Arc<Mutex<Option<(u32, u32, Vec<u8>)>>>;
pub type SharedCoverColor = Arc<Mutex<[f32; 3]>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SceneId {
    Julia,
    Kaleido,
    Waves,
    Moire,
    Droste,
}

impl SceneId {
    /// Auto-Pool in Rotationsreihenfolge.
    pub const AUTO_POOL: [SceneId; 5] = [
        SceneId::Julia,
        SceneId::Moire,
        SceneId::Droste,
        SceneId::Kaleido,
        SceneId::Waves,
    ];

    pub fn from_mode(mode: &str) -> Option<SceneId> {
        match mode {
            "off" => None,
            "fractal" => Some(SceneId::Julia),
            "moire-interference" => Some(SceneId::Moire),
            "droste-cover-zoom" => Some(SceneId::Droste),
            "kaleido" => Some(SceneId::Kaleido),
            "waves" => Some(SceneId::Waves),
            _ => Some(SceneId::Julia), // "auto" startet mit Julia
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

fn put(out: &mut [u8], col: [f32; 3]) {
    out[0] = (col[0].clamp(0.0, 1.0) * 255.0) as u8;
    out[1] = (col[1].clamp(0.0, 1.0) * 255.0) as u8;
    out[2] = (col[2].clamp(0.0, 1.0) * 255.0) as u8;
    out[3] = 255;
}

// ── Szenen (Port der GLSL-Formeln, uv in [-asp,asp]×[-1,1] um die Mitte) ─

fn render_julia(p: &SceneParams, pal: [[f32; 3]; 3], x: f32, y: f32) -> [f32; 3] {
    let zoom = 1.15 + p.bass * 0.5 + p.kick * 0.12;
    let (zx0, zy0) = (x * zoom, y * zoom);
    let cx = -0.8 + 0.22 * (p.time * 0.13 + p.mid * 3.0).sin();
    let cy = 0.18 + 0.22 * (p.time * 0.1 - p.mid * 2.0).cos();
    let (mut zx, mut zy) = (zx0, zy0);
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
    let mut col = palette(m * 1.15 + bands * 0.1 + r * 0.18 + p.time * 0.015, pal[0], pal[1], pal[2]);
    for v in col.iter_mut() {
        *v *= 0.3 + glow * 1.25 + bands * 0.18 * glow;
    }
    let om6 = om.powi(6);
    for i in 0..3 {
        col[i] += pal[2][i] * om6 * 0.45;
    }
    let mut interior = palette(0.08 + r * 0.3, pal[0], pal[1], pal[2]);
    let f = 0.55 + 0.5 * (-r * 0.9).exp();
    for v in interior.iter_mut() {
        *v *= f;
    }
    mix3(interior, col, esc)
}

fn render_kaleido(p: &SceneParams, pal: [[f32; 3]; 3], x: f32, y: f32) -> [f32; 3] {
    let r = (x * x + y * y).sqrt().max(0.0001);
    let a0 = y.atan2(x) + p.time * 0.08;
    let seg = 10.0 + p.mid * 8.0;
    let sector = std::f32::consts::TAU / seg;
    let mut a = a0 % sector;
    if a < 0.0 {
        a += sector;
    }
    a = (a - sector * 0.5).abs();
    let travel = p.time * (0.35 + p.bass * 0.6) ;
    let depth = 1.0 / r;
    let petals = (a * 3.0 + depth * 1.5 - travel * 2.0).sin();
    let rings = (depth * 2.2 - travel * 3.0 + petals * 1.2).sin();
    let mut col = palette(depth * 0.08 - travel * 0.03, pal[0], pal[1], pal[2]);
    let v = 0.35 + 0.5 * (0.5 + 0.5 * rings) + 0.25 * (0.5 + 0.5 * petals);
    for c in col.iter_mut() {
        *c *= v * (0.55 + p.energy * 0.6) * (-r * 0.55).exp();
    }
    col
}

fn render_waves(p: &SceneParams, pal: [[f32; 3]; 3], x: f32, y: f32) -> [f32; 3] {
    let s = 1.6 + p.bass * 0.7;
    let (mut px, mut py) = (x * s, y * s);
    let t = p.time * 0.16;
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
    let mut col = palette(0.15 + (px * px + py * py).sqrt() * 0.12 - p.time * 0.02, pal[0], pal[1], pal[2]);
    let bgv = 0.5 + 0.5 * (p.time * 0.2).sin();
    let mut out = [0.015 + pal[0][0] * 0.08 * bgv, 0.015 + pal[0][1] * 0.08 * bgv, 0.03 + pal[0][2] * 0.08 * bgv];
    for i in 0..3 {
        out[i] += col[i] * glow * 1.6 * p.intensity;
        col[i] *= 1.0;
    }
    out
}

fn render_moire(p: &SceneParams, pal: [[f32; 3]; 3], x: f32, y: f32, asp: f32) -> [f32; 3] {
    // uv hier: (x,y) mit y in [-1,1]; GLSL nutzt 0..1-Koordinaten – wir
    // rechnen direkt im zentrierten Raum mit entsprechendem Zentrum.
    let drift_x = (p.mid * 0.035) + (p.time * 0.11).sin() * 0.02;
    let drift_y = (p.time * 0.09).cos() * 0.02;
    let (c1x, c1y) = (drift_x + p.high * 0.06, drift_y);
    let (c2x, c2y) = (-drift_x - p.high * 0.06, -drift_y + p.high * 0.03);
    let rot = p.time * 0.05 + p.mid * 0.7;
    let (sr, cr) = rot.sin_cos();
    let (dx2, dy2) = (x - c2x, y - c2y);
    let (rx, _ry) = (cr * dx2 - sr * dy2, sr * dx2 + cr * dy2);
    let (dx1, dy1) = (x - c1x, y - c1y);
    let r1len = (dx1 * dx1 + dy1 * dy1).sqrt();
    let breathe = 1.0 + 0.16 * p.kick;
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
    [
        px[idx] as f32 / 255.0,
        px[idx + 1] as f32 / 255.0,
        px[idx + 2] as f32 / 255.0,
    ]
}

fn render_droste(
    p: &SceneParams,
    pal: [[f32; 3]; 3],
    x: f32,
    y: f32,
    asp: f32,
    cover: Option<&(u32, u32, Vec<u8>)>,
) -> [f32; 3] {
    let scale = 2.4f32;
    let twist = 0.35 + p.mid * 0.2;
    let zoom_phase = (p.time * 0.045 * (1.0 + p.bass * 0.4)).fract();
    let r = (x * x + y * y).sqrt();
    let a = y.atan2(x);
    let lr = (r.max(0.0001)).ln() / scale.ln() - zoom_phase;
    let rn = lr.floor();
    let rf = lr - rn;
    let ang = a + rn * twist + rf * twist * 0.35;
    let rad = ((rf - 1.0) * scale.ln()).exp() * 0.5;
    let sx = ang.cos() * rad;
    let sy = ang.sin() * rad;
    let tuv_u = (sx / asp.max(0.1)) * 0.5 + 0.5;
    let tuv_v = sy * 0.5 + 0.5;
    let col = match cover {
        Some(c) => sample_cover(c, tuv_u, tuv_v),
        None => scale3(pal[0], 0.22),
    };
    let _ = p.kick;
    let center_fade = smoothstep(0.0, 0.06, r);
    let outer_fade = 1.0 - smoothstep(0.72, 1.05, r);
    let bg = scale3(pal[0], 0.22);
    mix3(bg, col, (center_fade * outer_fade).clamp(0.0, 1.0))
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
    let row_bytes = (w * 4) as usize;
    out.par_chunks_mut(row_bytes).enumerate().for_each(|(row, bytes)| {
        let y = ((row as f32 + 0.5) / h as f32) * 2.0 - 1.0;
        for (col, px) in bytes.chunks_mut(4).enumerate().take(w as usize) {
            let x = (((col as f32 + 0.5) / w as f32) * 2.0 - 1.0) * asp;
            let colr = match scene {
                SceneId::Julia => render_julia(p, pal, x, y),
                SceneId::Kaleido => render_kaleido(p, pal, x, y),
                SceneId::Waves => render_waves(p, pal, x, y),
                SceneId::Moire => render_moire(p, pal, x, y, asp),
                SceneId::Droste => render_droste(p, pal, x, y, asp, cover),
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

/// Palette aus der dominanten Cover-Farbe ableiten (A = Cover, B = gedrehter
/// Farbton, C = aufgehelltes A) – vereinfachte Variante der TS-Palette.
pub fn palette_from_dominant(dom: [f32; 3]) -> [[f32; 3]; 3] {
    let shift = |c: [f32; 3], deg: f32| -> [f32; 3] {
        // Hue-Rotation um die Grauachse (YIQ/YUV-Näherung über RGB-Matrix).
        let rad = deg.to_radians();
        let (cs, sn) = (rad.cos(), rad.sin());
        const M: [[f32; 3]; 3] = [
            [0.299, 0.587, 0.114],
            [-0.14713, -0.28886, 0.436],
            [0.615, -0.51499, -0.10001],
        ];
        let y = M[0][0] * c[0] + M[0][1] * c[1] + M[0][2] * c[2];
        let i = M[1][0] * c[0] + M[1][1] * c[1] + M[1][2] * c[2];
        let q = M[2][0] * c[0] + M[2][1] * c[1] + M[2][2] * c[2];
        let (ni, nq) = (cs * i - sn * q, sn * i + cs * q);
        [
            (y + 0.956 * ni + 0.619 * nq).clamp(0.0, 1.0),
            (y - 0.272 * ni - 0.647 * nq).clamp(0.0, 1.0),
            (y - 1.106 * ni + 1.703 * nq).clamp(0.0, 1.0),
        ]
    };
    let a = dom;
    let b = shift(a, 140.0);
    let c = [
        (a[0] * 0.5 + 0.4).clamp(0.0, 1.0),
        (a[1] * 0.5 + 0.45).clamp(0.0, 1.0),
        (a[2] * 0.5 + 0.45).clamp(0.0, 1.0),
    ];
    [a, b, c]
}

// ── Feature-Ableitung aus den 24 Bändern ─────────────────────────────────

#[derive(Debug)]
struct FeatureTracker {
    prev_bass: f32,
    prev_snare: f32,
    prev_hat: f32,
    kick_env: f32,
    snare_env: f32,
    hat_env: f32,
    last_kick: Instant,
    last_snare: Instant,
    last_hat: Instant,
    smooth: [f32; BAND_COUNT],
}

impl Default for FeatureTracker {
    fn default() -> Self {
        let now = Instant::now();
        // Refractories starten „vor einer Sekunde“, damit der erste echte
        // Beat sofort als Onset durchgeht.
        let long_ago = now - Duration::from_secs(1);
        Self {
            prev_bass: 0.0,
            prev_snare: 0.0,
            prev_hat: 0.0,
            kick_env: 0.0,
            snare_env: 0.0,
            hat_env: 0.0,
            last_kick: long_ago,
            last_snare: long_ago,
            last_hat: long_ago,
            smooth: [0.0; BAND_COUNT],
        }
    }
}

impl FeatureTracker {
    fn update(&mut self, bands: &[f32; BAND_COUNT], dt: f32) -> SceneParams {
        for i in 0..BAND_COUNT {
            let cur = bands[i];
            // Schneller Angriff, langsamer Abfall.
            let coeff = if cur > self.smooth[i] {
                0.55
            } else {
                1.0 - (-dt * 6.0).exp()
            };
            self.smooth[i] += (cur - self.smooth[i]) * coeff;
        }
        let avg = |range: std::ops::Range<usize>| -> f32 {
            range.clone().map(|i| self.smooth[i]).sum::<f32>() / (range.len() as f32)
        };
        let bass = avg(0..4);
        let mid = avg(8..16);
        let high = avg(18..24);
        let energy = avg(0..24);
        let now = Instant::now();
        let decay = |env: &mut f32| {
            *env *= (-dt * 7.0).exp();
        };
        decay(&mut self.kick_env);
        decay(&mut self.snare_env);
        decay(&mut self.hat_env);
        // Onsets: positiver Fluss über lokalem Mittel + Refractory.
        if bass - self.prev_bass > 0.12 && bass > 0.25 && now.duration_since(self.last_kick) > Duration::from_millis(240) {
            self.kick_env = 1.0;
            self.last_kick = now;
        }
        let snare_band = avg(10..16);
        if snare_band - self.prev_snare > 0.14 && snare_band > 0.3 && now.duration_since(self.last_snare) > Duration::from_millis(200) {
            self.snare_env = 1.0;
            self.last_snare = now;
        }
        let hat_band = avg(20..24);
        if hat_band - self.prev_hat > 0.18 && hat_band > 0.35 && now.duration_since(self.last_hat) > Duration::from_millis(75) {
            self.hat_env = 1.0;
            self.last_hat = now;
        }
        self.prev_bass = bass;
        self.prev_snare = snare_band;
        self.prev_hat = hat_band;
        SceneParams {
            bass,
            mid,
            high,
            kick: self.kick_env,
            snare: self.snare_env,
            hat: self.hat_env,
            energy,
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
) {
    std::thread::spawn(move || {
        let started = Instant::now();
        let mut tracker = FeatureTracker::default();
        let mut last_tick = Instant::now();
        let mut cover: Option<(u32, u32, Vec<u8>)> = None;
        let mut current = SceneId::Julia;
        let mut pool_idx = 0usize;
        let mut scene_started = Instant::now();
        let mut transition: Option<(SceneId, Instant)> = None;
        let mut buf_cur = vec![0u8; (VIS_W * VIS_H * 4) as usize];
        let mut buf_next = vec![0u8; (VIS_W * VIS_H * 4) as usize];
        let mut buf_out = vec![0u8; (VIS_W * VIS_H * 4) as usize];

        while running.load(Ordering::Relaxed) {
            let enabled = visuals_enabled.load(Ordering::Relaxed);
            let mode_str = mode.lock().map(|g| g.clone()).unwrap_or_else(|_| "auto".into());
            let fixed = SceneId::from_mode(&mode_str);
            if !enabled || fixed.is_none() {
                std::thread::sleep(Duration::from_millis(200));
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
            let mut params = tracker.update(&bands, dt);
            params.time = now.duration_since(started).as_secs_f32();
            params.intensity = intensity.lock().map(|g| *g as f32).unwrap_or(1.0).clamp(0.0, 2.5);
            let dom = cover_color.lock().map(|g| *g).unwrap_or([0.12, 0.84, 0.38]);
            let pal = palette_from_dominant(dom);
            let cover_ref = cover.as_ref();

            // Ziel-Szene bestimmen (Auto-Regie oder fixer Modus).
            let wanted = if mode_str == "auto" {
                if transition.is_none()
                    && now.duration_since(scene_started) > Duration::from_secs(12)
                {
                    pool_idx = (pool_idx + 1) % SceneId::AUTO_POOL.len();
                    let next = SceneId::AUTO_POOL[pool_idx];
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

            if let Some((next, t0)) = transition {
                let t = (now.duration_since(t0).as_secs_f32() / 1.5).clamp(0.0, 1.0);
                render_scene_into(current, &params, pal, cover_ref, VIS_W, VIS_H, &mut buf_cur);
                render_scene_into(next, &params, pal, cover_ref, VIS_W, VIS_H, &mut buf_next);
                blend_into(&buf_cur, &buf_next, t, &mut buf_out);
            } else {
                render_scene_into(wanted, &params, pal, cover_ref, VIS_W, VIS_H, &mut buf_cur);
                buf_out.copy_from_slice(&buf_cur);
            }
            if let Ok(mut g) = frame_sink.lock() {
                *g = Some((VIS_W, VIS_H, buf_out.clone()));
            }
            let fps = target_fps.lock().map(|g| *g).unwrap_or(0);
            let interval = if fps > 0 {
                Duration::from_millis((1000.0 / fps as f64).max(1.0) as u64)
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
        render_scene_into(SceneId::Julia, &p, palette_from_dominant([0.12, 0.84, 0.38]), None, 64, 36, &mut buf);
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
        let pal = palette_from_dominant([0.9, 0.3, 0.2]);
        for scene in SceneId::AUTO_POOL {
            let mut buf = vec![0u8; (48 * 27 * 4) as usize];
            render_scene_into(scene, &p, pal, None, 48, 27, &mut buf);
            assert!(buf.chunks(4).all(|px| px[3] == 255), "{scene:?}");
        }
    }

    #[test]
    fn droste_with_cover_samples_cover_colors() {
        // 2×2-Cover: rot/grün/blau/gelb
        let cover = (2u32, 2u32, vec![
            255, 0, 0, 255, 0, 255, 0, 255,
            0, 0, 255, 255, 255, 255, 0, 255,
        ]);
        let p = SceneParams { time: 0.7, ..Default::default() };
        let mut buf = vec![0u8; (32 * 18 * 4) as usize];
        render_scene_into(SceneId::Droste, &p, palette_from_dominant([0.1, 0.1, 0.1]), Some(&cover), 32, 18, &mut buf);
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
        let p1 = tr.update(&bands, 0.016);
        let p2 = tr.update(&[0.0; BAND_COUNT], 0.5);
        assert!(p1.kick > 0.5);
        assert!(p2.kick < p1.kick * 0.1);
    }

    #[test]
    fn mode_off_parses_to_none() {
        assert_eq!(SceneId::from_mode("off"), None);
        assert_eq!(SceneId::from_mode("fractal"), Some(SceneId::Julia));
        assert!(!visuals_should_run("off", true));
        assert!(visuals_should_run("auto", true));
    }
}
