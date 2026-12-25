//! Lyrics-Pipeline (Rust-Port der Kernlogik aus `src/main/lyrics/` +
//! `src/main/amll.ts`): LRCLIB (exakt per `get` + Suche) und AMLL
//! (TTML wortgenau per Spotify-ID/Suche) laufen parallel mit Early-Exit,
//! danach Plain-Fallback über lyrics.ovh. Treffer werden per
//! Titel-/Künstler-/Dauer-Gates bewertet; ein JSON-Cache im
//! Config-Verzeichnis hält positive Treffer 30 Tage und negative
//! Ergebnisse 24 h (wie im Original).
//!
//! Die parsen/auswertenden Funktionen sind pur und unit-getestet.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

// ── Datenmodell ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricWord {
    pub start_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricLine {
    /// `None` bei ungetakteten (Plain-)Texten.
    pub start_ms: Option<i64>,
    pub text: String,
    #[serde(default)]
    pub words: Vec<LyricWord>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LyricsStatus {
    Idle,
    Loading,
    Ready,
    Instrumental,
    NotFound,
    Error,
}

impl LyricsStatus {
    pub fn label(&self) -> &'static str {
        match self {
            LyricsStatus::Idle => "",
            LyricsStatus::Loading => "loading",
            LyricsStatus::Ready => "ready",
            LyricsStatus::Instrumental => "instrumental",
            LyricsStatus::NotFound => "notfound",
            LyricsStatus::Error => "error",
        }
    }
}

#[derive(Debug, Clone)]
pub struct LyricsState {
    pub key: String,
    pub status: LyricsStatus,
    pub lines: Vec<LyricLine>,
    pub source: String,
    pub synced: bool,
}

impl Default for LyricsState {
    fn default() -> Self {
        Self {
            key: String::new(),
            status: LyricsStatus::Idle,
            lines: Vec::new(),
            source: String::new(),
            synced: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LyricsQuery {
    pub uri: String,
    pub title: String,
    pub artists: Vec<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
}

impl LyricsQuery {
    pub fn cache_key(&self) -> String {
        if let Some(id) = spotify_id_from_uri(&self.uri) {
            return format!("spotify:{id}");
        }
        format!(
            "{}|{}|{}",
            self.title.to_lowercase(),
            self.artists.join(",").to_lowercase(),
            self.duration_ms.unwrap_or(0)
        )
    }
    pub fn primary_artist(&self) -> String {
        self.artists.first().cloned().unwrap_or_default()
    }
    pub fn artists_joined(&self) -> String {
        if self.artists.is_empty() {
            String::new()
        } else {
            self.artists.join(", ")
        }
    }
}

pub fn spotify_id_from_uri(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("spotify:track:")?;
    let id: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    if id.len() >= 10 {
        Some(id)
    } else {
        None
    }
}

// ── Zeit-/Text-Parser (Porte aus lrcParser.ts / amll.ts) ────────────────

/// `mm:ss.xx` / `mm:ss:xx` / `hh:mm:ss.xxx` → ms (wie `tokenToMs` im TS-Code).
pub fn token_to_ms(token: &str) -> i64 {
    let parts: Vec<&str> = token.split(':').collect();
    if parts.is_empty() {
        return 0;
    }
    let last = parts[parts.len() - 1];
    let has_frac = last.contains('.');
    if has_frac {
        let mut it = last.splitn(2, '.');
        let sec: i64 = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
        let frac_raw = it.next().unwrap_or("");
        let mut frac_s = frac_raw.to_string();
        while frac_s.len() < 3 {
            frac_s.push('0');
        }
        let frac: i64 = frac_s[..3].parse().unwrap_or(0);
        if parts.len() == 3 {
            let h: i64 = parts[0].parse().unwrap_or(0);
            let m: i64 = parts[1].parse().unwrap_or(0);
            return ((h * 60 + m) * 60 + sec) * 1000 + frac;
        }
        let m: i64 = parts[0].parse().unwrap_or(0);
        return (m * 60 + sec) * 1000 + frac;
    }
    if parts.len() == 3 {
        let m: i64 = parts[0].parse().unwrap_or(0);
        let s: i64 = parts[1].parse().unwrap_or(0);
        let mut hs = parts[2].to_string();
        while hs.len() < 3 {
            hs.push('0');
        }
        // Wie im TS-Original: Feld auf 3 Stellen auffüllen = Millisekunden
        // ("5"→500 ms, "50"→500 ms, "500"→500 ms).
        let frac: i64 = hs[..3].parse().unwrap_or(0);
        return (m * 60 + s) * 1000 + frac;
    }
    let m: i64 = parts[0].parse().unwrap_or(0);
    let s: i64 = parts.get(1).and_then(|p| p.parse().ok()).unwrap_or(0);
    (m * 60 + s) * 1000
}

pub fn decode_entities(text: &str) -> String {
    // Numerische Entities zuerst.
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos + 1..];
        let Some(semi) = tail.find(';') else {
            out.push('&');
            rest = tail;
            continue;
        };
        let ent = &tail[..semi];
        let replacement: Option<String> = if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X")) {
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32).map(|c| c.to_string())
        } else if let Some(dec) = ent.strip_prefix('#') {
            dec.parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string())
        } else {
            match ent {
                "amp" => Some("&".into()),
                "lt" => Some("<".into()),
                "gt" => Some(">".into()),
                "quot" => Some("\"".into()),
                "apos" | "#39" => Some("'".into()),
                "nbsp" => Some(" ".into()),
                "auml" => Some("ä".into()),
                "ouml" => Some("ö".into()),
                "uuml" => Some("ü".into()),
                "Auml" => Some("Ä".into()),
                "Ouml" => Some("Ö".into()),
                "Uuml" => Some("Ü".into()),
                "szlig" => Some("ß".into()),
                "rsquo" => Some("’".into()),
                "ldquo" => Some("“".into()),
                "rdquo" => Some("”".into()),
                "hellip" => Some("…".into()),
                "mdash" => Some("—".into()),
                "ndash" => Some("–".into()),
                _ => None,
            }
        };
        match replacement {
            Some(r) => {
                out.push_str(&r);
                rest = &tail[semi + 1..];
            }
            None => {
                out.push('&');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_time_token(s: &str) -> bool {
    // (?:\d+:){1,2}\d+(?:[.:]\d+)?
    let mut parts = s.split(':');
    let mut count = 0usize;
    let first = parts.next().unwrap_or("");
    // Mindestens ein Doppelpunkt, Felder numerisch (letztes darf .: enthalten).
    let all: Vec<&str> = s.split(':').collect();
    if !(2..=3).contains(&all.len()) {
        return false;
    }
    for (i, p) in all.iter().enumerate() {
        if i + 1 == all.len() {
            // letztes Feld: Zahl mit optionaler Fraktion
            let core = p.split(['.', ',']).next().unwrap_or("");
            if core.is_empty() || !core.chars().all(|c| c.is_ascii_digit()) {
                return false;
            }
            if p.contains('.') {
                let frac = p.split('.').nth(1).unwrap_or("");
                if frac.is_empty() || !frac.chars().all(|c| c.is_ascii_digit()) {
                    return false;
                }
            }
        } else if p.is_empty() || !p.chars().all(|c| c.is_ascii_digit()) {
            return false;
        }
        count += 1;
    }
    let _ = first;
    let _ = parts;
    count >= 2
}

fn parse_word_timestamps(raw_text: &str, fallback: i64) -> (String, Vec<LyricWord>) {
    let text = collapse_ws(raw_text);
    if !text.contains('<') {
        return (decode_entities(&text), Vec::new());
    }
    // Marker finden: `<token>` oder `<token,ms>`
    let mut markers: Vec<(usize, usize, i64)> = Vec::new(); // (start, end_exclusive, ms)
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            if let Some(rel_end) = text[i..].find('>') {
                let inner = &text[i + 1..i + rel_end];
                let token = inner.split(',').next().unwrap_or("");
                if is_time_token(token) {
                    markers.push((i, i + rel_end + 1, token_to_ms(token)));
                    i += rel_end + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    if markers.is_empty() {
        return (decode_entities(&text), Vec::new());
    }
    let mut words: Vec<LyricWord> = Vec::new();
    let prefix = collapse_ws(&text[..markers[0].0]);
    if !prefix.is_empty() {
        words.push(LyricWord {
            start_ms: fallback,
            text: decode_entities(&prefix),
        });
    }
    for (idx, (mstart, mend, ms)) in markers.iter().enumerate() {
        let seg_end = if idx + 1 < markers.len() {
            markers[idx + 1].0
        } else {
            text.len()
        };
        let _ = mstart;
        let segment = collapse_ws(&decode_entities(&text[*mend..seg_end]));
        if !segment.is_empty() {
            words.push(LyricWord {
                start_ms: *ms,
                text: segment,
            });
        }
    }
    if words.is_empty() {
        return (decode_entities(&collapse_ws(&strip_word_tags(&text))), Vec::new());
    }
    let plain = words
        .iter()
        .map(|w| w.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    (collapse_ws(&plain), words)
}

fn strip_word_tags(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(pos) = rest.find('<') {
        out.push_str(&rest[..pos]);
        match rest[pos..].find('>') {
            Some(rel) => rest = &rest[pos + rel + 1..],
            None => break,
        }
    }
    out.push_str(rest);
    out
}

/// LRC parsen (Zeilen- + Wort-Zeitmarken, `[offset:]`, Mehrfach-Zeiten).
/// Gibt (Zeilen, hatWortSync) zurück.
pub fn parse_lrc(raw: &str) -> (Vec<LyricLine>, bool) {
    let source = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut offset_ms: i64 = 0;
    if let Some(start) = source.to_lowercase().find("[offset:") {
        let tail = &source[start + 8..];
        if let Some(end) = tail.find(']') {
            let v: String = tail[..end].trim().to_string();
            offset_ms = v.parse().unwrap_or(0);
        }
    }

    let mut entries: Vec<LyricLine> = Vec::new();
    let mut has_word_sync = false;
    for raw_line in source.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        // Meta-Tags ([ar:], [ti:], …) beginnen mit einem Buchstaben.
        if line.starts_with('[') && line[1..].chars().next().is_some_and(|c| c.is_ascii_alphabetic()) {
            continue;
        }
        // Führende [mm:ss.xx]-Tags einsammeln.
        let mut times: Vec<i64> = Vec::new();
        let mut idx = 0usize;
        let bytes = line.as_bytes();
        while idx < bytes.len() && bytes[idx] == b'[' {
            let Some(rel_end) = line[idx..].find(']') else { break };
            let inner = &line[idx + 1..idx + rel_end];
            if !is_time_token(inner) {
                break;
            }
            // Zwischen zwei Tags darf nur Leerraum stehen.
            times.push(token_to_ms(inner));
            idx += rel_end + 1;
            while idx < bytes.len() && bytes[idx] == b' ' {
                idx += 1;
            }
        }
        if times.is_empty() {
            continue;
        }
        let remainder = line[idx..].trim();
        if remainder.is_empty() {
            for t in &times {
                entries.push(LyricLine {
                    start_ms: Some((t - offset_ms).max(0)),
                    text: String::new(),
                    words: Vec::new(),
                });
            }
            continue;
        }
        let (text, words) = parse_word_timestamps(remainder, times[0]);
        if text.is_empty() {
            continue;
        }
        for raw_time in &times {
            let delta = raw_time - times[0];
            let start = (raw_time - offset_ms).max(0);
            if !words.is_empty() {
                let adjusted: Vec<LyricWord> = words
                    .iter()
                    .map(|w| LyricWord {
                        start_ms: (w.start_ms + delta - offset_ms).max(0),
                        text: w.text.clone(),
                    })
                    .collect();
                has_word_sync = true;
                entries.push(LyricLine {
                    start_ms: Some(start),
                    text: text.clone(),
                    words: adjusted,
                });
            } else {
                entries.push(LyricLine {
                    start_ms: Some(start),
                    text: text.clone(),
                    words: Vec::new(),
                });
            }
        }
    }
    entries.sort_by_key(|l| l.start_ms.unwrap_or(0));
    let mut deduped: Vec<LyricLine> = Vec::new();
    for e in entries {
        if let Some(prev) = deduped.last() {
            if prev.start_ms == e.start_ms && prev.text == e.text {
                continue;
            }
        }
        deduped.push(e);
    }
    (deduped, has_word_sync)
}

pub fn parse_plain_lyrics(raw: &str) -> Vec<LyricLine> {
    let cleaned = decode_entities(&raw.replace("\r\n", "\n").replace('\r', "\n"));
    let mut lines: Vec<LyricLine> = Vec::new();
    let mut prev_blank = false;
    for raw in cleaned.lines() {
        let line = raw.trim();
        if line.is_empty() {
            if !lines.is_empty() && !prev_blank {
                lines.push(LyricLine {
                    start_ms: None,
                    text: String::new(),
                    words: Vec::new(),
                });
                prev_blank = true;
            }
            continue;
        }
        prev_blank = false;
        lines.push(LyricLine {
            start_ms: None,
            text: line.to_string(),
            words: Vec::new(),
        });
    }
    while matches!(lines.last(), Some(l) if l.text.is_empty()) {
        lines.pop();
    }
    lines
}

/// "mm:ss.mmm" / "hh:mm:ss.mmm" / "123.456s" → ms (wie `parseTtmlTime`).
pub fn parse_ttml_time(value: &str) -> i64 {
    let v = value.trim().trim_end_matches('s');
    if !v.contains(':') {
        return v.parse::<f64>().map(|s| (s * 1000.0).round() as i64).unwrap_or(0);
    }
    let parts: Vec<&str> = v.split(':').collect();
    let nums: Vec<f64> = parts.iter().map(|p| p.parse().unwrap_or(f64::NAN)).collect();
    if nums.iter().any(|n| !n.is_finite()) {
        return 0;
    }
    match parts.len() {
        2 => ((nums[0] * 60.0 + nums[1]) * 1000.0).round() as i64,
        3 => (((nums[0] * 60.0 + nums[1]) * 60.0 + nums[2]) * 1000.0).round() as i64,
        _ => 0,
    }
}

fn attr_value(attrs: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let pos = attrs.find(&needle)?;
    let rest = &attrs[pos + needle.len()..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(pos) = rest.find('<') {
        out.push_str(&rest[..pos]);
        match rest[pos..].find('>') {
            Some(rel) => rest = &rest[pos + rel + 1..],
            None => break,
        }
    }
    out.push_str(rest);
    decode_entities(&out)
}

/// AMLL-TTML parsen (Port von `parseTtml`): `<p begin>`-Zeilen mit
/// wortgenauen `<span begin>`-Kindern; Übersetzungen (`x-translation`) raus.
pub fn parse_ttml(ttml: &str) -> (Vec<LyricLine>, bool) {
    let mut lines: Vec<LyricLine> = Vec::new();
    let mut has_word_sync = false;
    let mut cursor = 0usize;
    while let Some(rel) = ttml[cursor..].find("<p") {
        let p_start = cursor + rel;
        let Some(gt_rel) = ttml[p_start..].find('>') else { break };
        let p_attrs = &ttml[p_start + 2..p_start + gt_rel];
        let inner_start = p_start + gt_rel + 1;
        let Some(close_rel) = ttml[inner_start..].find("</p>") else { break };
        let inner = &ttml[inner_start..inner_start + close_rel];
        cursor = inner_start + close_rel + 4;

        if p_attrs.contains("x-translation") {
            continue;
        }
        let Some(begin_raw) = attr_value(p_attrs, "begin") else {
            continue;
        };
        let line_time = parse_ttml_time(&begin_raw);

        // Spans in der Zeile einsammeln.
        #[derive(Clone)]
        struct TmpWord {
            start_ms: i64,
            text: String,
            space_before: bool,
        }
        let mut tmp: Vec<TmpWord> = Vec::new();
        let mut scursor = 0usize;
        let mut last_end = 0usize;
        while let Some(srel) = inner[scursor..].find("<span") {
            let s_start = scursor + srel;
            let Some(sgt) = inner[s_start..].find('>') else { break };
            let s_attrs = &inner[s_start + 5..s_start + sgt];
            let s_inner_start = s_start + sgt + 1;
            let Some(sclose) = inner[s_inner_start..].find("</span>") else { break };
            let between = &inner[last_end..s_start];
            last_end = s_inner_start + sclose + 7;
            scursor = last_end;
            if s_attrs.contains("x-translation") {
                continue;
            }
            let seg = collapse_ws(&strip_tags(&inner[s_inner_start..s_inner_start + sclose]));
            if seg.is_empty() {
                continue;
            }
            let space_before = between.chars().any(|c| c.is_whitespace());
            let start = attr_value(s_attrs, "begin")
                .map(|b| parse_ttml_time(&b))
                .unwrap_or(line_time);
            if let Some(prev) = tmp.last_mut() {
                if !space_before {
                    prev.text.push_str(&seg);
                    continue;
                }
            }
            tmp.push(TmpWord {
                start_ms: start,
                text: seg,
                space_before,
            });
        }
        let loose = collapse_ws(&strip_tags(&inner[last_end..]));
        let (text, words): (String, Vec<LyricWord>) = if !tmp.is_empty() {
            let mut t = String::new();
            for (i, w) in tmp.iter().enumerate() {
                if i > 0 && w.space_before {
                    t.push(' ');
                }
                t.push_str(&w.text);
            }
            (
                t,
                tmp.iter()
                    .map(|w| LyricWord {
                        start_ms: w.start_ms,
                        text: w.text.clone(),
                    })
                    .collect(),
            )
        } else {
            (loose, Vec::new())
        };
        if text.trim().is_empty() {
            continue;
        }
        if words.len() >= 2 {
            has_word_sync = true;
            lines.push(LyricLine {
                start_ms: Some(line_time),
                text,
                words,
            });
        } else {
            lines.push(LyricLine {
                start_ms: Some(line_time),
                text,
                words: Vec::new(),
            });
        }
    }
    lines.sort_by_key(|l| l.start_ms.unwrap_or(0));
    (lines, has_word_sync)
}

// ── Zeitliche Auswertung (Füllstand, aktuelle Zeile) ─────────────────────

fn clamp_f64(v: f64, lo: f64, hi: f64) -> f64 {
    v.clamp(lo, hi)
}

/// Endzeiten schätzen wie `withLineEnds` im Electron-Original: das
/// gesungene Ende folgt dem Zeilen-Tempo (ms/Zeichen, Median der
/// Nachbarzeilen) bzw. den Wortzeiten und wird auf den nächsten
/// Zeilenstart gedeckelt. So bleibt zwischen gesungener Zeile und
/// nächster Zeile eine echte Pause statt dass die Füllung bis zum
/// nächsten Start „ausläuft“. Leere Pausenmarker enden sofort.
pub fn line_ends(lines: &[LyricLine], duration_ms: i64) -> Vec<i64> {
    // Gesangs-Tempo aus Zeilen mit normalem Abstand (Median, geklemmt).
    let mut paces: Vec<f64> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if line.text.is_empty() {
            continue;
        }
        if let (Some(start), Some(next)) = (
            line.start_ms,
            lines.get(i + 1).and_then(|n| n.start_ms),
        ) {
            let gap = next - start;
            if gap > 0 && gap <= 12_000 {
                let chars = line.text.chars().count().max(1) as f64;
                paces.push(gap as f64 / chars);
            }
        }
    }
    let pace = if paces.is_empty() {
        85.0
    } else {
        paces.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mid = paces.len() / 2;
        let median = if paces.len() % 2 == 1 {
            paces[mid]
        } else {
            (paces[mid - 1] + paces[mid]) / 2.0
        };
        clamp_f64(median, 45.0, 220.0)
    };

    let mut ends = Vec::with_capacity(lines.len());
    for (i, line) in lines.iter().enumerate() {
        let start = line.start_ms.unwrap_or(0);
        if line.text.is_empty() {
            ends.push(start);
            continue;
        }
        let ceiling = lines
            .get(i + 1)
            .and_then(|n| n.start_ms)
            .unwrap_or(if duration_ms > start {
                duration_ms
            } else {
                start + 8000
            });
        let estimated = if line.words.is_empty() {
            let chars = line.text.chars().count().max(1) as f64;
            start + clamp_f64(chars * pace, 1200.0, 10_000.0) as i64
        } else {
            let first = line.words[0].start_ms;
            let last = line.words[line.words.len() - 1].start_ms;
            let avg_step = if line.words.len() > 1 {
                (last - first) as f64 / (line.words.len() - 1) as f64
            } else {
                450.0
            };
            last + clamp_f64(avg_step, 300.0, 1500.0) as i64
        };
        ends.push(ceiling.min((start + 300).max(estimated)));
    }
    ends
}

/// Zeitmarker für ungetaktete (Plain-)Zeilen schätzen: gleichmäßig
/// nach Textlänge über die Songdauer verteilt (Leerzeilen als
/// kurze Pause gewichtet). Synced Zeilen bleiben unverändert – so
/// laufen Plain-Texte proportional zur Wiedergabe durch (wie der
/// PlainLyrics-Modus im Electron-Original), statt dass die
/// Auswertung ohne Zeiten sofort auf der letzten Zeile landet.
pub fn with_estimated_times(lines: &[LyricLine], duration_ms: i64) -> Vec<LyricLine> {
    if duration_ms <= 0
        || lines.is_empty()
        || lines.iter().any(|l| l.start_ms.is_some())
    {
        return lines.to_vec();
    }
    let weight = |l: &LyricLine| -> f64 {
        if l.text.is_empty() {
            16.0
        } else {
            l.text.chars().count() as f64 + 1.0
        }
    };
    let total: f64 = lines.iter().map(weight).sum();
    if total <= 0.0 {
        return lines.to_vec();
    }
    let mut cursor = 0f64;
    lines
        .iter()
        .map(|l| {
            let start = (duration_ms as f64 * cursor / total).round() as i64;
            cursor += weight(l);
            let mut line = l.clone();
            line.start_ms = Some(start);
            line
        })
        .collect()
}

/// Wort-Zeiträume: echte Wortzeiten, sonst (wie im Original) gleichmäßig
/// nach Zeichenlänge über die Zeile verteilt geschätzt.
pub fn effective_word_ranges(line: &LyricLine, end_ms: i64) -> Vec<(i64, i64, String)> {
    let start = line.start_ms.unwrap_or(0);
    let mut ranges = Vec::new();
    if !line.words.is_empty() {
        for (i, w) in line.words.iter().enumerate() {
            let w_end = line
                .words
                .get(i + 1)
                .map(|n| n.start_ms)
                .unwrap_or(end_ms)
                .max(w.start_ms);
            ranges.push((w.start_ms, w_end, w.text.clone()));
        }
        return ranges;
    }
    let words: Vec<&str> = line.text.split_whitespace().collect();
    if words.is_empty() || end_ms <= start {
        return ranges;
    }
    let total: usize = words.iter().map(|w| w.len() + 1).sum();
    let span = (end_ms - start) as f64;
    let mut cursor = start as f64;
    for w in &words {
        let share = (*w).len() as f64 + 1.0;
        let w_start = cursor.round() as i64;
        cursor += span * ((share as f64) / total.max(1) as f64);
        let w_end = cursor.round() as i64;
        ranges.push((w_start, w_end.max(w_start), w.to_string()));
    }
    ranges
}

/// Füllstand 0..=1 der Zeile aus Wort-Fortschritt (zeichen gewichtet).
pub fn fill_fraction(line: &LyricLine, end_ms: i64, pos_ms: i64) -> f32 {
    let start = line.start_ms.unwrap_or(0);
    if pos_ms <= start {
        return 0.0;
    }
    let ranges = effective_word_ranges(line, end_ms);
    if ranges.is_empty() {
        if end_ms <= start {
            return 1.0;
        }
        return (((pos_ms - start) as f32) / ((end_ms - start) as f32)).clamp(0.0, 1.0);
    }
    let mut total_w = 0f64;
    let mut sung_w = 0f64;
    for (ws, we, text) in &ranges {
        let weight = (text.chars().count() + 1) as f64;
        total_w += weight;
        if pos_ms >= *we {
            sung_w += weight;
        } else if pos_ms > *ws && we > ws {
            sung_w += weight * ((pos_ms - ws) as f64 / (we - ws) as f64);
        }
    }
    if total_w <= 0.0 {
        0.0
    } else {
        (sung_w / total_w).clamp(0.0, 1.0) as f32
    }
}

/// (aktuelle Zeile, Füllstand, Pause/Instrumental?) – `None` ≠ Fehler:
/// vor der ersten Zeile oder im Pausenloch nach Zeilenende.
pub fn current_line(
    lines: &[LyricLine],
    ends: &[i64],
    pos_ms: i64,
) -> (Option<usize>, f32, bool) {
    let mut active: Option<usize> = None;
    for (i, line) in lines.iter().enumerate() {
        let start = line.start_ms.unwrap_or(0);
        if start <= pos_ms {
            active = Some(i);
        }
    }
    match active {
        None => (None, 0.0, false),
        Some(i) => {
            let end = ends.get(i).copied().unwrap_or(pos_ms);
            if pos_ms >= end {
                (Some(i), 1.0, true)
            } else {
                let fill = fill_fraction(&lines[i], end, pos_ms);
                (Some(i), fill, false)
            }
        }
    }
}

// ── HTTP + Provider ──────────────────────────────────────────────────────

const USER_AGENT: &str = "UltimateSpotifyNative/0.1 (local TV display client)";

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn get_text(url: &str) -> Option<String> {
    let resp = ureq::get(url).header("User-Agent", USER_AGENT).call().ok()?;
    let mut body = resp.into_body();
    use std::io::Read;
    let mut s = String::new();
    body.as_reader().read_to_string(&mut s).ok()?;
    Some(s)
}

fn get_json(url: &str) -> Option<Value> {
    let text = get_text(url)?;
    serde_json::from_str(&text).ok()
}

#[derive(Debug, Clone)]
struct Candidate {
    source: String,
    lines: Vec<LyricLine>,
    synced: bool,
    instrumental: bool,
    exact: bool,
    title: String,
    artists: Vec<String>,
    duration_ms: Option<i64>,
}

fn norm_tokens(s: &str) -> HashSet<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.len() > 1)
        .map(str::to_string)
        .collect()
}

fn similarity(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let inter = a.intersection(b).count() as f64;
    let union = a.union(b).count() as f64;
    inter / union
}

fn artist_tokens(artists: &[String]) -> HashSet<String> {
    let mut set = HashSet::new();
    for a in artists {
        set.extend(norm_tokens(a));
    }
    set
}

/// Toleranz-Gate + Score (vereinfachte, aber gleich gerichtete Variante
/// des TS-Scorings): >12 s Dauerabweichung verwirft synchronisierte
/// Nicht-Exakt-Treffer.
fn score_candidate(q: &LyricsQuery, c: &Candidate) -> Option<f64> {
    if c.instrumental {
        return Some(0.1);
    }
    if !c.exact {
        if let (Some(qd), Some(cd)) = (q.duration_ms, c.duration_ms) {
            if c.synced && (qd - cd).abs() > 12_000 {
                return None;
            }
        }
    }
    let title_sim = similarity(&norm_tokens(&q.title), &norm_tokens(&c.title));
    let artist_sim = similarity(&artist_tokens(&q.artists), &artist_tokens(&c.artists));
    if !c.exact && title_sim < 0.35 {
        return None;
    }
    let dur_score = match (q.duration_ms, c.duration_ms) {
        (Some(qd), Some(cd)) => (1.0 - ((qd - cd).abs() as f64 / 30_000.0)).clamp(0.0, 1.0),
        _ => 0.5,
    };
    let sync_bonus = if c.synced { 0.10 } else { 0.0 };
    Some(title_sim * 0.34 + artist_sim * 0.26 + dur_score * 0.22 + sync_bonus + if c.exact { 0.08 } else { 0.0 })
}

fn lrclib_candidate(track: &Value, exact: bool) -> Option<Candidate> {
    let title = track.get("trackName")?.as_str()?.to_string();
    let artist_name = track.get("artistName").and_then(Value::as_str).unwrap_or("");
    let artists: Vec<String> = artist_name
        .split([',', ';', '/'])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let duration_ms = track
        .get("duration")
        .and_then(Value::as_f64)
        .filter(|d| *d > 0.0)
        .map(|d| (d * 1000.0).round() as i64);
    let base = Candidate {
        source: "lrclib".to_string(),
        lines: Vec::new(),
        synced: false,
        instrumental: false,
        exact,
        title,
        artists,
        duration_ms,
    };
    if track.get("instrumental").and_then(Value::as_bool).unwrap_or(false) {
        return Some(Candidate {
            instrumental: true,
            ..base
        });
    }
    let synced_raw = track
        .get("syncedLyrics")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if !synced_raw.is_empty() {
        let (lines, word_sync) = parse_lrc(synced_raw);
        if !lines.is_empty() {
            return Some(Candidate {
                lines,
                synced: true,
                ..base
            });
        }
        let _ = word_sync;
    }
    let plain_raw = track
        .get("plainLyrics")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if !plain_raw.is_empty() {
        let lines = parse_plain_lyrics(plain_raw);
        if !lines.is_empty() {
            return Some(Candidate { lines, ..base });
        }
    }
    None
}

fn fetch_lrclib(q: &LyricsQuery) -> Option<Candidate> {
    let artist = q.artists_joined();
    let mut candidates: Vec<Candidate> = Vec::new();
    // Exakt: get mit Album + Dauer (nur wenn beide vorhanden).
    if let (Some(album), Some(dur)) = (&q.album, q.duration_ms) {
        let url = format!(
            "https://lrclib.net/api/get?track_name={}&artist_name={}&album_name={}&duration={}",
            url_encode(&q.title),
            url_encode(&artist),
            url_encode(album),
            (dur as f64 / 1000.0).round() as i64
        );
        if let Some(v) = get_json(&url) {
            if let Some(c) = lrclib_candidate(&v, true) {
                candidates.push(c);
            }
        }
    }
    // Suche (erste bereinigte Stufe) als Ergänzung.
    let url = format!(
        "https://lrclib.net/api/search?track_name={}&artist_name={}",
        url_encode(&q.title),
        url_encode(&q.primary_artist())
    );
    if let Some(Value::Array(items)) = get_json(&url) {
        for item in items.iter().take(5) {
            if let Some(c) = lrclib_candidate(item, false) {
                candidates.push(c);
            }
        }
    }
    best_candidate(q, candidates)
}

fn fetch_amll(q: &LyricsQuery) -> Option<Candidate> {
    const BASE: &str = "https://api.amll.dev";
    let make = |lines: Vec<LyricLine>, exact: bool| Candidate {
        source: "amll".to_string(),
        lines,
        synced: true,
        instrumental: false,
        exact,
        title: q.title.clone(),
        artists: q.artists.clone(),
        duration_ms: q.duration_ms,
    };
    // 1) Exakt per Spotify-ID.
    if let Some(sid) = spotify_id_from_uri(&q.uri) {
        if let Some(v) = get_json(&format!("{BASE}/v1/lyrics/get?spotifyId={sid}")) {
            let ttml = v
                .get("data")
                .and_then(|d| d.get("lyrics"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if !ttml.is_empty() {
                let (lines, _ws) = parse_ttml(ttml);
                if lines.len() >= 4 {
                    return Some(make(lines, true));
                }
            }
        }
    }
    // 2) Suche, bestes Item per Titel-/Künstler-Ähnlichkeit holen.
    let mut params = String::from("pageSize=10");
    params.push_str(&format!("&musicName={}", url_encode(&q.title)));
    if !q.primary_artist().is_empty() {
        params.push_str(&format!("&artistName={}", url_encode(&q.primary_artist())));
    }
    if let Some(album) = &q.album {
        if !album.is_empty() {
            params.push_str(&format!("&albumName={}", url_encode(album)));
        }
    }
    let v = get_json(&format!("{BASE}/v1/lyrics/search?{params}"))?;
    let v_items = v
        .get("data")
        .and_then(|d| d.get("items"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let q_title = norm_tokens(&q.title);
    let q_artist = artist_tokens(&q.artists);
    let sid = spotify_id_from_uri(&q.uri);
    let mut best: Option<(f64, i64)> = None;
    for item in &v_items {
        let Some(id) = item.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let names: Vec<String> = item
            .get("musicNames")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let anames: Vec<String> = item
            .get("artistNames")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let id_exact = sid.is_some()
            && item
                .get("spotifyIds")
                .and_then(Value::as_array)
                .map(|ids| ids.iter().any(|v| v.as_str() == sid.as_deref()))
                .unwrap_or(false);
        let t_sim = names
            .iter()
            .map(|n| similarity(&q_title, &norm_tokens(n)))
            .fold(0.0f64, f64::max);
        let a_sim = anames
            .iter()
            .map(|n| similarity(&q_artist, &norm_tokens(n)))
            .fold(0.0f64, f64::max);
        if !id_exact && (t_sim < 0.8 || a_sim < 0.45) {
            continue;
        }
        let score = t_sim * 5.0 + a_sim * 3.0 + if id_exact { 8.0 } else { 0.0 };
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, id));
        }
    }
    let (_, id) = best?;
    let detail = get_json(&format!("{BASE}/v1/lyrics/get?id={id}"))?;
    let ttml = detail
        .get("data")
        .and_then(|d| d.get("lyrics"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let (lines, _ws) = parse_ttml(ttml);
    if lines.len() >= 4 {
        Some(make(lines, false))
    } else {
        None
    }
}

fn fetch_plain_ovh(q: &LyricsQuery) -> Option<Candidate> {
    let url = format!(
        "https://api.lyrics.ovh/v1/{}/{}",
        url_encode(&q.primary_artist()),
        url_encode(&q.title)
    );
    let v = get_json(&url)?;
    let text = v.get("lyrics")?.as_str()?;
    let lines = parse_plain_lyrics(text);
    if lines.is_empty() {
        return None;
    }
    Some(Candidate {
        source: "lyrics.ovh".to_string(),
        lines,
        synced: false,
        instrumental: false,
        exact: false,
        title: q.title.clone(),
        artists: q.artists.clone(),
        duration_ms: q.duration_ms,
    })
}

fn best_candidate(q: &LyricsQuery, candidates: Vec<Candidate>) -> Option<Candidate> {
    let mut best: Option<(f64, Candidate)> = None;
    for c in candidates {
        let Some(score) = score_candidate(q, &c) else {
            continue;
        };
        let better = match &best {
            None => true,
            Some((bs, _)) => score > *bs,
        };
        if better {
            best = Some((score, c));
        }
    }
    best.map(|(_, c)| c)
}

// ── Cache ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheEntry {
    status: String,
    source: String,
    lines: Vec<LyricLine>,
    fetched_at: i64,
}

fn cache_path() -> PathBuf {
    settings_dir().join("lyrics-cache.json")
}

pub fn settings_dir() -> PathBuf {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(|| PathBuf::from(".config"));
    base.join("ultimate-spotify-native")
}

fn load_cache() -> HashMap<String, CacheEntry> {
    match std::fs::read_to_string(cache_path()) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => HashMap::new(),
    }
}

fn save_cache(cache: &HashMap<String, CacheEntry>) {
    let path = cache_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(cache) {
        let _ = std::fs::write(&path, text);
    }
}

fn now_epoch() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn cached_state(key: &str) -> Option<LyricsState> {
    let cache = load_cache();
    let e = cache.get(key)?;
    let age = now_epoch() - e.fetched_at;
    let max_age = if e.status == "ready" || e.status == "instrumental" {
        30 * 24 * 3600
    } else {
        24 * 3600
    };
    if age < 0 || age > max_age {
        return None;
    }
    let status = match e.status.as_str() {
        "ready" => LyricsStatus::Ready,
        "instrumental" => LyricsStatus::Instrumental,
        _ => LyricsStatus::NotFound,
    };
    Some(LyricsState {
        key: key.to_string(),
        status,
        lines: e.lines.clone(),
        source: e.source.clone(),
        synced: e.lines.first().and_then(|l| l.start_ms).is_some(),
    })
}

fn store_cache(state: &LyricsState) {
    if state.key.is_empty() {
        return;
    }
    let mut cache = load_cache();
    cache.insert(
        state.key.clone(),
        CacheEntry {
            status: state.status.label().to_string(),
            source: state.source.clone(),
            lines: state.lines.clone(),
            fetched_at: now_epoch(),
        },
    );
    save_cache(&cache);
}

// ── Orchestrierung ───────────────────────────────────────────────────────

/// Kompletten Abruf ausführen (blockierend, für Hintergrund-Threads):
/// Cache → LRCLIB + AMLL parallel (Early-Exit auf exakten synchronisierten
/// Treffer) → Plain-Fallback.
pub fn fetch_lyrics(q: &LyricsQuery, force: bool) -> LyricsState {
    let key = q.cache_key();
    if !force {
        if let Some(s) = cached_state(&key) {
            return s;
        }
    }

    let (tx, rx) = mpsc::channel::<Option<Candidate>>();
    let q1 = q.clone();
    let tx1 = tx.clone();
    std::thread::spawn(move || {
        let _ = tx1.send(fetch_lrclib(&q1));
    });
    let q2 = q.clone();
    std::thread::spawn(move || {
        let _ = tx.send(fetch_amll(&q2));
    });

    let deadline = std::time::Instant::now() + Duration::from_millis(4500);
    let mut found: Vec<Candidate> = Vec::new();
    let mut received = 0;
    while received < 2 {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match rx.recv_timeout(remaining) {
            Ok(Some(c)) => {
                received += 1;
                let exact_synced = c.exact && c.synced;
                let instrumental = c.instrumental;
                found.push(c);
                if exact_synced || instrumental {
                    break;
                }
            }
            Ok(None) => received += 1,
            Err(_) => break,
        }
    }

    let best = best_candidate(q, found);
    let state = match best {
        Some(c) if c.instrumental => LyricsState {
            key: key.clone(),
            status: LyricsStatus::Instrumental,
            lines: Vec::new(),
            source: c.source,
            synced: false,
        },
        Some(c) => LyricsState {
            key: key.clone(),
            status: LyricsStatus::Ready,
            lines: c.lines,
            source: c.source,
            synced: c.synced,
        },
        None => {
            // Plain-Fallback mit eigener Zeitgrenze: ein hängender
            // Request darf den Karaoke-Screen nicht auf „Lädt …“
            // festhalten (der Thread läuft im Hintergrund weiter).
            let (ptx, prx) = mpsc::channel::<Option<Candidate>>();
            let q_plain = q.clone();
            std::thread::spawn(move || {
                let _ = ptx.send(fetch_plain_ovh(&q_plain));
            });
            match prx.recv_timeout(Duration::from_millis(4000)) {
                Ok(Some(c)) => LyricsState {
                    key: key.clone(),
                    status: LyricsStatus::Ready,
                    lines: c.lines,
                    source: c.source,
                    synced: false,
                },
                _ => LyricsState {
                    key: key.clone(),
                    status: LyricsStatus::NotFound,
                    lines: Vec::new(),
                    source: String::new(),
                    synced: false,
                },
            }
        }
    };
    store_cache(&state);
    state
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_formats_parse() {
        assert_eq!(token_to_ms("01:30.50"), 90_500);
        assert_eq!(token_to_ms("01:30"), 90_000);
        assert_eq!(token_to_ms("01:30:50"), 90_500);
        assert_eq!(token_to_ms("1:02:03.5"), ((60 + 2) * 60 + 3) * 1000 + 500);
    }

    #[test]
    fn lrc_line_and_word_sync_and_offset() {
        let raw = "[offset:-200]\n[00:10.00]<00:10.00>Hello <00:10.50>world\n[00:15.00]Next line";
        let (lines, word_sync) = parse_lrc(raw);
        assert!(word_sync);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].start_ms, Some(10_200));
        assert_eq!(lines[0].text, "Hello world");
        assert_eq!(lines[0].words.len(), 2);
        assert_eq!(lines[0].words[1].text, "world");
        assert_eq!(lines[1].start_ms, Some(15_200));
    }

    #[test]
    fn lrc_multiple_timestamps_and_meta_skip() {
        let raw = "[ti:Song]\n[ar:Someone]\n[00:05.00][00:20.00]Chorus";
        let (lines, _) = parse_lrc(raw);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].start_ms, Some(5_000));
        assert_eq!(lines[1].start_ms, Some(20_000));
    }

    #[test]
    fn ttml_word_sync_parses() {
        let raw = r#"<tt><body><div>
<p begin="00:10.000" end="00:14.000"><span begin="00:10.000">Hello</span> <span begin="00:10.500">world</span></p>
<p begin="00:15.000" end="00:18.000" ttm:role="x-translation"><span begin="00:15.000">翻译</span></p>
<p begin="00:20.000" end="00:24.000">Plain line here</p>
</div></body></tt>"#;
        let (lines, ws) = parse_ttml(raw);
        assert!(ws);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].text, "Hello world");
        assert_eq!(lines[0].words.len(), 2);
        assert_eq!(lines[1].text, "Plain line here");
    }

    #[test]
    fn fill_progresses_with_words() {
        let line = LyricLine {
            start_ms: Some(10_000),
            text: "one two three four".to_string(),
            words: vec![
                LyricWord { start_ms: 10_000, text: "one".into() },
                LyricWord { start_ms: 11_000, text: "two".into() },
                LyricWord { start_ms: 12_000, text: "three".into() },
                LyricWord { start_ms: 13_000, text: "four".into() },
            ],
        };
        assert_eq!(fill_fraction(&line, 14_000, 9_000), 0.0);
        let mid = fill_fraction(&line, 14_000, 12_500);
        assert!(mid > 0.4 && mid < 0.75, "mid={mid}");
        assert_eq!(fill_fraction(&line, 14_000, 14_000), 1.0);
    }

    #[test]
    fn current_line_detects_pause_gap() {
        let lines = vec![
            LyricLine { start_ms: Some(0), text: "a".into(), words: vec![] },
            LyricLine { start_ms: Some(10_000), text: "b".into(), words: vec![] },
        ];
        let ends = line_ends(&lines, 20_000);
        // Ein-Zeichen-Zeile: geschätztes Ende bei 1200ms (Mindestlänge),
        // danach Pause bis zur nächsten Zeile (Electron-Semantik).
        assert_eq!(ends[0], 1_200);
        let (idx, _fill, pause) = current_line(&lines, &ends, 500);
        assert_eq!(idx, Some(0));
        assert!(!pause);
        let (idx, _fill, pause) = current_line(&lines, &ends, 5_000);
        assert_eq!(idx, Some(0));
        assert!(pause);
        let (idx, _fill, pause) = current_line(&lines, &ends, 29_000);
        assert_eq!(idx, Some(1));
        assert!(pause);
    }

    #[test]
    fn estimated_times_distribute_plain_lines_over_duration() {
        let plain = vec![
            LyricLine { start_ms: None, text: "eins zwei".into(), words: vec![] },
            LyricLine { start_ms: None, text: String::new(), words: vec![] },
            LyricLine { start_ms: None, text: "drei vier fuenf".into(), words: vec![] },
        ];
        let timed = with_estimated_times(&plain, 9_000);
        assert_eq!(timed[0].start_ms, Some(0));
        let s1 = timed[1].start_ms.unwrap();
        let s2 = timed[2].start_ms.unwrap();
        assert!(s1 > 0 && s1 < s2 && s2 < 9_000, "starts {s1} {s2}");
        // Synced Zeilen bleiben unverändert, ohne Dauer auch nicht angefasst.
        let synced = vec![LyricLine { start_ms: Some(42), text: "x".into(), words: vec![] }];
        assert_eq!(with_estimated_times(&synced, 9_000)[0].start_ms, Some(42));
        assert_eq!(with_estimated_times(&plain, 0)[0].start_ms, None);
        // Mit geschätzten Zeiten landet die Auswertung nicht auf der letzten Zeile.
        let ends = line_ends(&timed, 9_000);
        let (idx, _, _) = current_line(&timed, &ends, 100);
        assert_eq!(idx, Some(0));
    }
}
