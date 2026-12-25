//! Audio-Analyse: `ffmpeg` liest den PipeWire/Pulse-Monitor der
//! Standard-Senke als Mono-PCM (22,05 kHz, f32le); hier läuft dieselbe
//! 2048er-FFT mit Hop 512 (~43 Frames/s) wie in `src/main/visualizer.ts`
//! und liefert 24 logarithmische Bänder (0..1). Nur Linux; auf anderen
//! Plattformen bleibt `latest` leer (die UI zeigt dann nichts an).
//!
//! Anders als die Electron-Fassung wird hier:
//! - der FFT-Puffer wiederverwendet (keine Allokation pro Frame),
//! - zwischen Frames nicht erst alles gerechnet und dann verworfen
//!   (Buffer wird gedrosselt gehalten),
//! - der Prozess bei `enabled = false` beendet (kein 43-Hz-FFT im Hintergrund).

use rustfft::{num_complex::Complex, FftPlanner};
use std::collections::VecDeque;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

pub const SAMPLE_RATE: u32 = 22_050;
const FFT_SIZE: usize = 2048;
const HOP_SIZE: usize = 512;
pub const BAND_COUNT: usize = 24;
const LOG_MIN_HZ: f64 = 21.5;
const LOG_MAX_HZ: f64 = 11_025.0;

pub type SharedLevels = Arc<Mutex<[f32; BAND_COUNT]>>;

fn bin_for_hz(freq: f64) -> usize {
    ((freq * FFT_SIZE as f64 / SAMPLE_RATE as f64).round() as i64).max(0) as usize
}

/// 24 logarithmische Bänder aus FFT-Magnituden – identische Formel wie im
/// TypeScript-Original: Spitzenwert je Band, `log1p(peak*60)/log1p(60)`.
pub fn bands_from_magnitudes(mags: &[f32], out: &mut [f32; BAND_COUNT]) {
    let nyquist = SAMPLE_RATE as f64 / 2.0;
    let max_freq = LOG_MAX_HZ.min(nyquist);
    let min_bin = bin_for_hz(LOG_MIN_HZ).max(1);
    let max_bin = (mags.len()).min(bin_for_hz(max_freq)).max(min_bin + 1);
    let ratio = max_freq / LOG_MIN_HZ;
    let denom = (60f64 + 1.0).ln();
    for (b, slot) in out.iter_mut().enumerate() {
        let f0 = LOG_MIN_HZ * ratio.powf(b as f64 / BAND_COUNT as f64);
        let f1 = LOG_MIN_HZ * ratio.powf((b + 1) as f64 / BAND_COUNT as f64);
        let start = bin_for_hz(f0).clamp(min_bin, (max_bin - 1).max(min_bin));
        let mut end = bin_for_hz(f1);
        if end <= start {
            end = (start + 1).min(max_bin);
        }
        let end = end.min(max_bin);
        let mut peak = 0f32;
        for m in &mags[start..end.max(start)] {
            if *m > peak {
                peak = *m;
            }
        }
        let level = ((peak as f64 * 60.0) + 1.0).ln() / denom;
        *slot = level.clamp(0.0, 1.0) as f32;
    }
}

/// Ein FFT-Frame: Hann-Fenster → Magnituden (halbes Spektrum) → Bänder.
struct Analyzer {
    planner: FftPlanner<f32>,
    window: Vec<f32>,
    buffer: Vec<Complex<f32>>,
}

impl Analyzer {
    fn new() -> Self {
        let window: Vec<f32> = (0..FFT_SIZE)
            .map(|i| {
                (0.5
                    * (1.0
                        - (2.0 * std::f64::consts::PI * i as f64 / (FFT_SIZE - 1) as f64).cos()))
                    as f32
            })
            .collect();
        Self {
            planner: FftPlanner::new(),
            window,
            buffer: vec![Complex::new(0.0, 0.0); FFT_SIZE],
        }
    }

    fn bands(&mut self, samples: &[f32], out: &mut [f32; BAND_COUNT]) {
        let limit = samples.len().min(FFT_SIZE);
        for i in 0..FFT_SIZE {
            let s = if i < limit { samples[i] } else { 0.0 };
            self.buffer[i] = Complex::new(s * self.window[i], 0.0);
        }
        let fft = self.planner.plan_fft_forward(FFT_SIZE);
        fft.process(&mut self.buffer);
        let half = FFT_SIZE / 2;
        let mut mags = vec![0f32; half];
        let scale = 2.0 / FFT_SIZE as f32;
        for i in 0..half {
            let c = self.buffer[i];
            mags[i] = (c.re * c.re + c.im * c.im).sqrt() * scale;
        }
        bands_from_magnitudes(&mags, out);
    }
}

fn default_sink_monitor() -> Option<String> {
    let out = Command::new("pactl")
        .args(["get-default-sink"])
        .output()
        .ok()?;
    let sink = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if sink.is_empty() {
        None
    } else {
        Some(format!("{sink}.monitor"))
    }
}

/// Capture-Thread starten. `enabled` wird laufend geprüft: AUS beendet
/// ffmpeg sofort und spart die komplette FFT-Last.
pub fn spawn_capture(latest: SharedLevels, enabled: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut analyzer = Analyzer::new();
        let mut lines = [0f32; BAND_COUNT];
        let mut samples: VecDeque<f32> = VecDeque::with_capacity(FFT_SIZE * 2);
        let mut leftover: Vec<u8> = Vec::new();

        while enabled.load(Ordering::Relaxed) {
            let Some(monitor) = default_sink_monitor() else {
                std::thread::sleep(std::time::Duration::from_secs(3));
                continue;
            };
            let mut child = match Command::new("ffmpeg")
                .args([
                    "-fflags", "nobuffer",
                    "-flags", "low_delay",
                    "-f", "pulse",
                    "-fragment_size", "1024",
                    "-i", &monitor,
                    "-ac", "1",
                    "-ar", &SAMPLE_RATE.to_string(),
                    "-f", "f32le",
                    "pipe:1",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(c) => c,
                Err(_) => {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    continue;
                }
            };
            let mut stdout = child.stdout.take().expect("stdout gepiped");
            let mut chunk = [0u8; 8192];
            'capture: loop {
                if !enabled.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    break 'capture;
                }
                match stdout.read(&mut chunk) {
                    Ok(0) => break 'capture, // ffmpeg beendet
                    Ok(n) => {
                        let mut bytes = std::mem::take(&mut leftover);
                        bytes.extend_from_slice(&chunk[..n]);
                        let usable = bytes.len() - (bytes.len() % 4);
                        samples.extend(
                            bytes[..usable]
                                .chunks_exact(4)
                                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
                        );
                        leftover = bytes[usable..].to_vec();
                        // Buffer begrenzen: lieber alte Samples verwerfen als Rückstau rechnen.
                        while samples.len() > FFT_SIZE * 4 {
                            samples.drain(..HOP_SIZE);
                        }
                        while samples.len() >= FFT_SIZE {
                            let slice: Vec<f32> = samples.iter().copied().take(FFT_SIZE).collect();
                            analyzer.bands(&slice, &mut lines);
                            if let Ok(mut g) = latest.lock() {
                                *g = lines;
                            }
                            samples.drain(..HOP_SIZE);
                        }
                    }
                    Err(_) => break 'capture,
                }
            }
            let _ = child.wait();
            if enabled.load(Ordering::Relaxed) {
                std::thread::sleep(std::time::Duration::from_secs(3));
            }
        }
        if let Ok(mut g) = latest.lock() {
            *g = [0.0; BAND_COUNT];
        }
    });
}

pub fn capture_supported() -> bool {
    cfg!(target_os = "linux")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_produces_zero_bands() {
        let mut an = Analyzer::new();
        let mut out = [9f32; BAND_COUNT];
        an.bands(&vec![0f32; FFT_SIZE], &mut out);
        assert!(out.iter().all(|v| *v == 0.0));
    }

    #[test]
    fn low_tone_lights_low_bands_more_than_high() {
        // 55 Hz (A1) mit Amplitude 0.8
        let samples: Vec<f32> = (0..FFT_SIZE)
            .map(|i| {
                (2.0 * std::f64::consts::PI * 55.0 * i as f64 / SAMPLE_RATE as f64).sin() as f32
                    * 0.8
            })
            .collect();
        let mut an = Analyzer::new();
        let mut out = [0f32; BAND_COUNT];
        an.bands(&samples, &mut out);
        let low = out[..4].iter().sum::<f32>() / 4.0;
        let high = out[20..].iter().sum::<f32>() / 4.0;
        assert!(low > high + 0.1, "low={low} high={high}");
        assert!(out.iter().all(|v| (0.0..=1.0).contains(v)));
    }
}
