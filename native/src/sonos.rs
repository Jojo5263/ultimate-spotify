//! Sonos-Steuerung über lokales UPnP (Rust-Port von `hub/sonos.js`,
//! `hub/sonosController.js` und `hub/sonosStream.js`): SSDP-Discovery,
//! Gerätebeschreibung, SOAP (AVTransport/RenderingControl/ZoneManagement)
//! und der ffmpeg-MP3-Live-Stream der Hub-Mastersenke für die Gruppe.
//! Kein Cloud-Login; Speaker und Rechner müssen im selben Subnetz sein.

use crate::hub::{self, HubConfig, SonosDeviceStored, SonosServiceStored};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};
use std::time::Duration;

pub const SONOS_PORT: u16 = 1400;
const SSDP_HOST: &str = "239.255.255.250";
const SSDP_PORT: u16 = 1900;
const DEVICE_TYPE: &str = "urn:schemas-upnp-org:device:ZonePlayer:1";
const SERVICE_KEYS: [(&str, &str); 4] = [
    ("avTransport", "AVTransport"),
    ("renderingControl", "RenderingControl"),
    ("zoneGroupTopology", "ZoneGroupTopology"),
    ("zoneManagement", "ZoneManagement"),
];

// ── Pure Parser / Builder ────────────────────────────────────────────────

pub fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn tag_text(block: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let Some(s) = block.find(&open) else { return String::new() };
    let rest = &block[s + open.len()..];
    let Some(e) = rest.find(&close) else { return String::new() };
    rest[..e].trim().to_string()
}

fn attr_value(attrs: &str, name: &str) -> String {
    let needle = format!("{name}=\"");
    let Some(pos) = attrs.find(&needle) else { return String::new() };
    let rest = &attrs[pos + needle.len()..];
    let end = rest.find('"').unwrap_or(rest.len());
    rest[..end].to_string()
}

/// SSDP-Paket → Header-Map (lowercase keys). Pure.
pub fn parse_ssdp_headers(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        if let Some(colon) = line.find(':') {
            if colon == 0 { continue; }
            let key = line[..colon].trim().to_lowercase();
            map.insert(key, line[colon + 1..].trim().to_string());
        }
    }
    map
}

#[derive(Debug, Clone, Default)]
pub struct SonosInfo {
    pub uuid: String,
    pub name: String,
    pub model_name: String,
    pub address: String, // host:port
    pub description_url: String,
    pub services: BTreeMap<String, SonosServiceStored>,
}

/// `device_description.xml` parsen. Pure.
pub fn parse_description_xml(xml: &str, description_url: &str) -> SonosInfo {
    let raw_udn = tag_text(xml, "UDN");
    let uuid = raw_udn
        .strip_prefix("uuid:")
        .or_else(|| raw_udn.strip_prefix("UUID:"))
        .unwrap_or(&raw_udn)
        .trim()
        .to_string();
    let mut services = BTreeMap::new();
    let mut cursor = 0usize;
    while let Some(rel) = xml[cursor..].find("<service>") {
        let start = cursor + rel;
        let Some(end_rel) = xml[start..].find("</service>") else { break };
        let block = &xml[start..start + end_rel];
        cursor = start + end_rel + 10;
        let service_type = tag_text(block, "serviceType");
        let control_url = tag_text(block, "controlURL");
        if service_type.is_empty() || control_url.is_empty() {
            continue;
        }
        let Some((key, _)) = SERVICE_KEYS
            .iter()
            .find(|(_, needle)| service_type.contains(needle))
        else {
            continue;
        };
        services.insert(
            key.to_string(),
            SonosServiceStored {
                service_type: service_type.clone(),
                control_url: resolve_url(&control_url, description_url),
            },
        );
    }
    let address = host_of_url(description_url);
    SonosInfo {
        uuid,
        name: crate::lyrics::decode_entities(&tag_text(xml, "friendlyName")),
        model_name: crate::lyrics::decode_entities(&tag_text(xml, "modelName")),
        address,
        description_url: description_url.to_string(),
        services,
    }
}

fn host_of_url(url: &str) -> String {
    // http://host[:port]/… → host[:port]
    let Some(rest) = url.split("://").nth(1) else { return String::new() };
    rest.split('/').next().unwrap_or("").to_string()
}

fn resolve_url(maybe_relative: &str, base: &str) -> String {
    if maybe_relative.starts_with("http://") || maybe_relative.starts_with("https://") {
        return maybe_relative.to_string();
    }
    let origin_end = base.find("://").map(|i| i + 3).unwrap_or(0);
    match base[origin_end..].find('/') {
        Some(rel) => {
            let origin = &base[..origin_end + rel];
            if let Some(stripped) = maybe_relative.strip_prefix('/') {
                format!("{origin}/{stripped}")
            } else {
                format!("{origin}/{maybe_relative}")
            }
        }
        None => maybe_relative.to_string(),
    }
}

/// SOAP-Envelope bauen. Pure.
pub fn build_soap_body(service_type: &str, action: &str, args: &[(String, String)]) -> String {
    let mut arg_xml = String::new();
    for (k, v) in args {
        arg_xml.push_str(&format!("<{k}>{}</{k}>", escape_xml(v)));
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body><u:{action} xmlns:u=\"{service_type}\">{arg_xml}</u:{action}></s:Body></s:Envelope>"
    )
}

/// SOAP-Antwort → flache Map lokaler Tags; Fehler bei `<faultstring>`. Pure.
pub fn parse_soap_response(xml: &str) -> Result<HashMap<String, String>, String> {
    let fault = tag_text(xml, "faultstring");
    if !fault.is_empty() {
        return Err(crate::lyrics::decode_entities(&fault));
    }
    let mut out = HashMap::new();
    let mut cursor = 0usize;
    let bytes = xml.as_bytes();
    while cursor < bytes.len() {
        let Some(rel) = xml[cursor..].find('<') else { break };
        let start = cursor + rel;
        let Some(gt) = xml[start..].find('>') else { break };
        let tag_full = &xml[start + 1..start + gt];
        cursor = start + gt + 1;
        if tag_full.starts_with('/') || tag_full.starts_with('!') || tag_full.ends_with('/') {
            continue;
        }
        let local = tag_full.rsplit(':').next().unwrap_or(tag_full).to_string();
        // Text oder CDATA bis zum schließenden Tag lesen.
        let close = format!("</{tag_full}>");
        let Some(close_rel) = xml[cursor..].find(&close) else { continue };
        let inner = &xml[cursor..cursor + close_rel];
        let value = if let Some(c0) = inner.find("<![CDATA[") {
            let cd = &inner[c0 + 9..];
            cd.strip_suffix("]]>").unwrap_or(cd).trim().to_string()
        } else if inner.contains('<') {
            continue; // verschachtelte Elemente (Envelope/Body) überspringen
        } else {
            inner.trim().to_string()
        };
        out.insert(local, crate::lyrics::decode_entities(&value));
        cursor += close_rel + close.len();
    }
    Ok(out)
}

#[derive(Debug, Clone)]
pub struct ZoneGroup {
    pub id: String,
    pub name: String,
    pub coordinator_uuid: String,
    pub members: Vec<ZonePlayer>,
}

#[derive(Debug, Clone)]
pub struct ZonePlayer {
    pub uuid: String,
    pub name: String,
    pub location: String,
}

/// `/xml/zone_group_topology.xml` parsen. Pure.
pub fn parse_zone_groups(xml: &str) -> Vec<ZoneGroup> {
    let mut groups = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel) = xml[cursor..].find("<ZoneGroup") {
        let start = cursor + rel;
        // Wortgrenze wie im JS-Regex `<ZoneGroup\b`: kein Buchstabe danach
        // (sonst träfe es das umschließende <ZoneGroups>).
        let after = xml[start + 10..].chars().next();
        if after.is_some_and(|c| c.is_ascii_alphabetic()) {
            cursor = start + 10;
            continue;
        }
        let Some(gt) = xml[start..].find('>') else { break };
        let attrs = &xml[start + 10..start + gt];
        let inner_start = start + gt + 1;
        let Some(close_rel) = xml[inner_start..].find("</ZoneGroup>") else { break };
        let inner = &xml[inner_start..inner_start + close_rel];
        cursor = inner_start + close_rel + 12;
        let mut members = Vec::new();
        let mut mc = 0usize;
        while let Some(mrel) = inner[mc..].find("<ZonePlayer") {
            let ms = mc + mrel;
            let Some(mgt) = inner[ms..].find("/>") else { break };
            let mattrs = &inner[ms + 11..ms + mgt];
            mc = ms + mgt + 2;
            members.push(ZonePlayer {
                uuid: attr_value(mattrs, "UUID"),
                name: crate::lyrics::decode_entities(&attr_value(mattrs, "Name")),
                location: attr_value(mattrs, "Location"),
            });
        }
        groups.push(ZoneGroup {
            id: attr_value(attrs, "ID"),
            name: crate::lyrics::decode_entities(&attr_value(attrs, "Name")),
            coordinator_uuid: attr_value(attrs, "Coordinator"),
            members,
        });
    }
    groups
}

/// Gruppen-Koordinator für die aktivierten Geräte bestimmen. Pure.
pub fn pick_coordinator(enabled_uuids: &[String], groups: &[ZoneGroup]) -> Option<String> {
    if enabled_uuids.is_empty() {
        return None;
    }
    let enabled: HashSet<&str> = enabled_uuids.iter().map(|s| s.as_str()).collect();
    for g in groups {
        if enabled.contains(g.coordinator_uuid.as_str())
            && g.members.iter().any(|m| enabled.contains(m.uuid.as_str()))
        {
            return Some(g.coordinator_uuid.clone());
        }
    }
    Some(enabled_uuids[0].clone())
}

/// Bevorzugte lokale IPv4 (gleiches /24 wie der Speaker bevorzugt). Pure.
pub fn choose_host_ip(candidates: &[String], target_address: &str) -> String {
    let target_ip = target_address
        .split(':')
        .next()
        .unwrap_or("")
        .trim_matches(|c| c == '[' || c == ']');
    if target_ip.contains('.') {
        let prefix: Vec<&str> = target_ip.split('.').take(3).collect();
        if prefix.len() == 3 {
            let pfx = format!("{}.", prefix.join("."));
            if let Some(ip) = candidates.iter().find(|ip| ip.starts_with(&pfx)) {
                return ip.clone();
            }
        }
    }
    candidates.first().cloned().unwrap_or_else(|| "127.0.0.1".to_string())
}

/// DIDL-Lite-Metadaten eines Live-Streams. Pure.
pub fn build_stream_metadata(uri: &str, title: &str) -> String {
    format!(
        "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\"><item id=\"0\" parentID=\"-1\" restricted=\"1\"><res protocolInfo=\"http-get:*:audio/mpeg:*\">{}</res><dc:title>{}</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class></item></DIDL-Lite>",
        escape_xml(uri),
        escape_xml(title)
    )
}

// ── Minimaler HTTP-Client (TCP) ──────────────────────────────────────────

struct ParsedUrl {
    host: String,
    port: u16,
    path: String,
}

fn parse_http_url(url: &str) -> Option<ParsedUrl> {
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() => {
            (h.to_string(), p.parse().unwrap_or(80))
        }
        _ => (authority.to_string(), 80),
    };
    Some(ParsedUrl {
        host,
        port,
        path: path.to_string(),
    })
}

fn http_request(
    method: &str,
    url: &str,
    headers: &[(String, String)],
    body: Option<&str>,
    timeout: Duration,
) -> Result<(u16, String), String> {
    let parsed = parse_http_url(url).ok_or_else(|| format!("ungültige URL: {url}"))?;
    let addr = format!("{}:{}", parsed.host, parsed.port);
    let mut stream = TcpStream::connect(&addr)
        .map_err(|e| format!("Verbindung zu {addr} fehlgeschlagen: {e}"))?;
    stream.set_read_timeout(Some(timeout)).ok();
    stream.set_write_timeout(Some(timeout)).ok();
    let mut req = format!("{method} {} HTTP/1.1\r\nHost: {}\r\n", parsed.path, addr);
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if let Some(b) = body {
        req.push_str(&format!("Content-Length: {}\r\n", b.len()));
    }
    req.push_str("Connection: close\r\n\r\n");
    if let Some(b) = body {
        req.push_str(b);
    }
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("Senden fehlgeschlagen: {e}"))?;
    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|e| format!("Empfangen fehlgeschlagen: {e}"))?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let status: u16 = text
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body_text = text
        .split("\r\n\r\n")
        .nth(1)
        .unwrap_or("")
        .to_string();
    // Chunked-Übertragung grob entpacken, falls vorhanden.
    let decoded = if text.to_lowercase().contains("transfer-encoding: chunked") {
        decode_chunked(&body_text)
    } else {
        body_text
    };
    Ok((status, decoded))
}

fn decode_chunked(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    loop {
        let Some(nl) = rest.find("\r\n") else { break };
        let size = usize::from_str_radix(rest[..nl].trim(), 16).unwrap_or(0);
        if size == 0 {
            break;
        }
        let start = nl + 2;
        if start + size > rest.len() {
            out.push_str(&rest[start..]);
            break;
        }
        out.push_str(&rest[start..start + size]);
        rest = &rest[(start + size).min(rest.len())..];
        if let Some(stripped) = rest.strip_prefix("\r\n") {
            rest = stripped;
        }
    }
    out
}

fn http_get(url: &str, timeout: Duration) -> Result<(u16, String), String> {
    http_request("GET", url, &[], None, timeout)
}

// ── Drucker-Gegenstück (Geräte-Client) ───────────────────────────────────

#[derive(Debug, Clone)]
pub struct SonosDevice {
    pub info: SonosInfo,
}

impl SonosDevice {
    pub fn new(info: SonosInfo) -> Self {
        Self { info }
    }
    pub fn name(&self) -> &str {
        if self.info.name.is_empty() {
            &self.info.uuid
        } else {
            &self.info.name
        }
    }
    fn service(&self, key: &str) -> Result<&SonosServiceStored, String> {
        self.info
            .services
            .get(key)
            .ok_or_else(|| format!("Sonos {}: Service {key} fehlt", self.name()))
    }
    pub fn soap(
        &self,
        service_key: &str,
        action: &str,
        args: &[(String, String)],
    ) -> Result<HashMap<String, String>, String> {
        let svc = self.service(service_key)?.clone();
        let body = build_soap_body(&svc.service_type, action, args);
        let headers = vec![
            ("Content-Type".to_string(), "text/xml; charset=utf-8".to_string()),
            (
                "SOAPAction".to_string(),
                format!("\"{}#{}\"", svc.service_type, action),
            ),
        ];
        let (status, text) = http_request("POST", &svc.control_url, &headers, Some(&body), Duration::from_secs(4))
            .map_err(|e| format!("Sonos {} nicht erreichbar: {e}", self.name()))?;
        if status >= 400 && !text.to_lowercase().contains("faultstring") {
            return Err(format!("Sonos {}: HTTP {status} bei {action}", self.name()));
        }
        parse_soap_response(&text)
            .map_err(|e| format!("Sonos {} ({action}): {e}", self.name()))
    }
    pub fn play(&self) -> Result<(), String> {
        self.soap("avTransport", "Play", &[("InstanceID".into(), "0".into()), ("Speed".into(), "1".into())])?;
        Ok(())
    }
    pub fn pause(&self) -> Result<(), String> {
        self.soap("avTransport", "Pause", &[("InstanceID".into(), "0".into())])?;
        Ok(())
    }
    pub fn stop(&self) -> Result<(), String> {
        self.soap("avTransport", "Stop", &[("InstanceID".into(), "0".into())])?;
        Ok(())
    }
    pub fn transport_state(&self) -> Option<String> {
        self.soap("avTransport", "GetTransportInfo", &[("InstanceID".into(), "0".into())])
            .ok()
            .and_then(|r| r.get("CurrentTransportState").cloned())
    }
    pub fn volume(&self) -> Option<i32> {
        let r = self
            .soap(
                "renderingControl",
                "GetVolume",
                &[("InstanceID".into(), "0".into()), ("Channel".into(), "Master".into())],
            )
            .ok()?;
        r.get("CurrentVolume").and_then(|v| v.parse().ok())
    }
    pub fn set_volume(&self, volume: i32) -> Result<(), String> {
        let v = volume.clamp(0, 100);
        self.soap(
            "renderingControl",
            "SetVolume",
            &[
                ("InstanceID".into(), "0".into()),
                ("Channel".into(), "Master".into()),
                ("DesiredVolume".into(), v.to_string()),
            ],
        )?;
        Ok(())
    }
    pub fn set_stream_uri(&self, uri: &str, title: &str) -> Result<(), String> {
        self.soap(
            "avTransport",
            "SetAVTransportURI",
            &[
                ("InstanceID".into(), "0".into()),
                ("CurrentURI".into(), uri.to_string()),
                ("CurrentURIMetaData".into(), build_stream_metadata(uri, title)),
            ],
        )?;
        Ok(())
    }
    pub fn zone_groups(&self) -> Result<Vec<ZoneGroup>, String> {
        let url = format!("http://{}/xml/zone_group_topology.xml", self.info.address);
        let (status, text) = http_get(&url, Duration::from_secs(4))
            .map_err(|e| format!("Sonos {} nicht erreichbar: {e}", self.name()))?;
        if status >= 400 {
            return Err(format!("Sonos {}: HTTP {status} (ZoneGroupTopology)", self.name()));
        }
        Ok(parse_zone_groups(&text))
    }
    pub fn join_group(&self, coordinator_uuid: &str) -> Result<(), String> {
        self.soap(
            "zoneManagement",
            "JoinGroup",
            &[("JoinedGroupPlayerUUID".into(), format!("UUID:{coordinator_uuid}"))],
        )?;
        Ok(())
    }
}

// ── Discovery ────────────────────────────────────────────────────────────

fn fetch_device_info(description_url: &str) -> Result<SonosInfo, String> {
    let (status, text) = http_get(description_url, Duration::from_secs(4))?;
    if status >= 400 {
        return Err(format!("HTTP {status} für {description_url}"));
    }
    let info = parse_description_xml(&text, description_url);
    if info.uuid.is_empty() || !info.services.contains_key("avTransport") {
        return Err(format!("Keine ZonePlayer-Beschreibung unter {description_url}"));
    }
    Ok(info)
}

pub fn discover_by_address(address: &str) -> Result<SonosInfo, String> {
    let host = address.trim();
    if host.is_empty() {
        return Err("Adresse fehlt (z. B. 192.168.1.50)".to_string());
    }
    let authority = if host.contains(':') {
        host.to_string()
    } else {
        format!("{host}:{SONOS_PORT}")
    };
    fetch_device_info(&format!("http://{authority}/xml/device_description.xml"))
}

fn mssearch_packet(st: &str) -> String {
    format!("M-SEARCH * HTTP/1.1\r\nHOST: {SSDP_HOST}:{SSDP_PORT}\r\nMAN: \"ssdp:discover\"\r\nMX: 3\r\nST: {st}\r\n\r\n")
}

/// SSDP-Discovery (Multicast), dann Beschreibungen laden und deduplizieren.
pub fn discover(timeout: Duration) -> Vec<SonosInfo> {
    let socket = match UdpSocket::bind("0.0.0.0:0") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let _ = socket.set_read_timeout(Some(Duration::from_millis(500)));
    for st in [DEVICE_TYPE, "ssdp:discover"] {
        let _ = socket.send_to(mssearch_packet(st).as_bytes(), (SSDP_HOST, SSDP_PORT));
    }
    let mut locations: HashSet<String> = HashSet::new();
    let deadline = std::time::Instant::now() + timeout;
    let mut buf = [0u8; 4096];
    while std::time::Instant::now() < deadline {
        match socket.recv_from(&mut buf) {
            Ok((n, _)) => {
                let headers = parse_ssdp_headers(&String::from_utf8_lossy(&buf[..n]));
                if let Some(loc) = headers.get("location") {
                    locations.insert(loc.clone());
                }
            }
            Err(_) => continue,
        }
    }
    let mut by_uuid: HashMap<String, SonosInfo> = HashMap::new();
    for url in locations {
        if let Ok(info) = fetch_device_info(&url) {
            by_uuid.insert(info.uuid.clone(), info);
        }
    }
    by_uuid.into_values().collect()
}

/// Lokale IPv4, die zum Speaker routen würde (UDP-Trick), sonst Loopback.
pub fn local_ip_toward(target_address: &str) -> String {
    let host = target_address.split(':').next().unwrap_or("");
    let candidates = preferred_local_ip(host);
    choose_host_ip(&candidates, target_address)
}

fn preferred_local_ip(target_host: &str) -> Vec<String> {
    let target = if target_host.is_empty() { "8.8.8.8" } else { target_host };
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect((target, 80)).is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip().to_string();
                if ip != "0.0.0.0" {
                    return vec![ip];
                }
            }
        }
    }
    Vec::new()
}

// ── Controller über die Hub-Config ───────────────────────────────────────

#[derive(Debug, Clone)]
pub struct SonosDeviceStatus {
    pub uuid: String,
    pub name: String,
    pub address: String,
    pub enabled: bool,
    pub volume: Option<i32>,
    pub state: Option<String>,
    pub is_coordinator: bool,
    pub group_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SonosStatus {
    pub devices: Vec<SonosDeviceStatus>,
    pub streaming_supported: bool,
    pub last_error: Option<String>,
}

fn stored_entries(cfg: &HubConfig) -> Vec<(String, SonosDeviceStored)> {
    cfg.sonos.iter().map(|(u, e)| (u.clone(), e.clone())).collect()
}

fn device_for(uuid: &str, entry: &SonosDeviceStored) -> SonosDevice {
    SonosDevice::new(SonosInfo {
        uuid: uuid.to_string(),
        name: entry.name.clone(),
        model_name: String::new(),
        address: entry.address.clone(),
        description_url: entry.descriptionUrl.clone(),
        services: entry.services.clone(),
    })
}

fn fetch_groups(cfg: &HubConfig) -> Vec<ZoneGroup> {
    for (uuid, entry) in stored_entries(cfg) {
        if entry.address.is_empty() {
            continue;
        }
        if let Ok(groups) = device_for(&uuid, &entry).zone_groups() {
            return groups;
        }
    }
    Vec::new()
}

pub fn get_status() -> SonosStatus {
    let cfg = hub::load_config();
    let groups = fetch_groups(&cfg);
    let devices = stored_entries(&cfg)
        .iter()
        .map(|(uuid, entry)| {
            let dev = device_for(uuid, entry);
            let group = groups.iter().find(|g| g.members.iter().any(|m| &m.uuid == uuid));
            SonosDeviceStatus {
                uuid: uuid.clone(),
                name: if entry.name.is_empty() { uuid.clone() } else { entry.name.clone() },
                address: entry.address.clone(),
                enabled: entry.enabled,
                volume: dev.volume(),
                state: dev.transport_state(),
                is_coordinator: group.map(|g| &g.coordinator_uuid == uuid).unwrap_or(false),
                group_name: group.map(|g| g.name.clone()),
            }
        })
        .collect();
    SonosStatus {
        devices,
        streaming_supported: cfg!(target_os = "linux"),
        last_error: None,
    }
}

fn upsert(info: &SonosInfo, cfg: &mut HubConfig, enabled: Option<bool>) {
    let prev_enabled = cfg.sonos.get(&info.uuid).map(|e| e.enabled).unwrap_or(false);
    cfg.sonos.insert(
        info.uuid.clone(),
        SonosDeviceStored {
            name: if info.name.is_empty() {
                info.uuid.clone()
            } else {
                info.name.clone()
            },
            address: info.address.clone(),
            descriptionUrl: info.description_url.clone(),
            services: info.services.clone(),
            enabled: enabled.unwrap_or(prev_enabled),
        },
    );
}

pub fn discover_and_store() -> SonosStatus {
    let found = discover(Duration::from_millis(3500));
    let mut cfg = hub::load_config();
    for info in &found {
        upsert(info, &mut cfg, None);
    }
    hub::save_config(&cfg);
    get_status()
}

pub fn add_by_address(address: &str) -> Result<SonosStatus, String> {
    let info = discover_by_address(address)?;
    let mut cfg = hub::load_config();
    upsert(&info, &mut cfg, None);
    hub::save_config(&cfg);
    Ok(get_status())
}

pub fn set_enabled(uuid: &str, enabled: bool) -> Result<SonosStatus, String> {
    let mut cfg = hub::load_config();
    let entry = cfg
        .sonos
        .get_mut(uuid)
        .ok_or_else(|| format!("Sonos-Gerät nicht gefunden: {uuid}"))?;
    entry.enabled = enabled;
    hub::save_config(&cfg);
    Ok(get_status())
}

pub fn set_volume(uuid: &str, volume: i32) -> Result<SonosStatus, String> {
    if !(0..=100).contains(&volume) {
        return Err("Volume muss zwischen 0 und 100 liegen".to_string());
    }
    let cfg = hub::load_config();
    let entry = cfg
        .sonos
        .get(uuid)
        .ok_or_else(|| format!("Sonos-Gerät nicht gefunden: {uuid}"))?;
    device_for(uuid, entry).set_volume(volume)?;
    Ok(get_status())
}

fn transport_target(cfg: &HubConfig, uuid: Option<&str>) -> Result<(String, SonosDeviceStored), String> {
    let entries = stored_entries(cfg);
    if let Some(uuid) = uuid {
        let (eu, entry) = entries
            .iter()
            .find(|(u, e)| u == uuid || e.name == uuid)
            .ok_or_else(|| format!("Sonos-Gerät nicht gefunden: {uuid}"))?
            .clone();
        let groups = fetch_groups(cfg);
        if let Some(g) = groups.iter().find(|g| g.members.iter().any(|m| m.uuid == eu)) {
            if g.coordinator_uuid != eu {
                if let Some(coord) = entries.iter().find(|(u, _)| *u == g.coordinator_uuid) {
                    return Ok(coord.clone());
                }
            }
        }
        return Ok((eu, entry));
    }
    let enabled: Vec<(String, SonosDeviceStored)> =
        entries.iter().filter(|(_, e)| e.enabled).cloned().collect();
    if enabled.is_empty() {
        return Err("Keine aktivierten Sonos-Geräte".to_string());
    }
    let groups = fetch_groups(cfg);
    let enabled_ids: Vec<String> = enabled.iter().map(|(u, _)| u.clone()).collect();
    let coord = pick_coordinator(&enabled_ids, &groups).unwrap_or_else(|| enabled_ids[0].clone());
    Ok(enabled
        .iter()
        .find(|(u, _)| *u == coord)
        .cloned()
        .unwrap_or_else(|| enabled[0].clone()))
}

pub fn play(uuid: Option<&str>) -> Result<SonosStatus, String> {
    let cfg = hub::load_config();
    let (u, e) = transport_target(&cfg, uuid)?;
    device_for(&u, &e).play()?;
    Ok(get_status())
}

pub fn pause(uuid: Option<&str>) -> Result<SonosStatus, String> {
    let cfg = hub::load_config();
    let (u, e) = transport_target(&cfg, uuid)?;
    device_for(&u, &e).pause()?;
    Ok(get_status())
}

pub fn stop(uuid: Option<&str>) -> Result<SonosStatus, String> {
    let cfg = hub::load_config();
    let (u, e) = transport_target(&cfg, uuid)?;
    device_for(&u, &e).stop()?;
    Ok(get_status())
}

/// Alle aktivierten Geräte zur Gruppe des Koordinators linken.
pub fn link_enabled() -> Result<(String, SonosDeviceStored), String> {
    let cfg = hub::load_config();
    let entries = stored_entries(&cfg);
    let enabled: Vec<(String, SonosDeviceStored)> =
        entries.iter().filter(|(_, e)| e.enabled).cloned().collect();
    if enabled.is_empty() {
        return Err("Keine aktivierten Sonos-Geräte – erst Geräte aktivieren".to_string());
    }
    let groups = fetch_groups(&cfg);
    let enabled_ids: Vec<String> = enabled.iter().map(|(u, _)| u.clone()).collect();
    let coord_uuid = pick_coordinator(&enabled_ids, &groups).unwrap_or_else(|| enabled_ids[0].clone());
    let coordinator = enabled
        .iter()
        .find(|(u, _)| *u == coord_uuid)
        .cloned()
        .unwrap_or_else(|| enabled[0].clone());
    for (uuid, entry) in &enabled {
        if *uuid == coordinator.0 {
            continue;
        }
        device_for(uuid, entry).join_group(&coordinator.0)?;
    }
    Ok(coordinator)
}

pub fn group() -> Result<SonosStatus, String> {
    link_enabled()?;
    Ok(get_status())
}

pub fn play_stream(url: &str, title: &str) -> Result<SonosStatus, String> {
    if url.is_empty() {
        return Err("Stream-URL fehlt".to_string());
    }
    let (uuid, entry) = link_enabled()?;
    let dev = device_for(&uuid, &entry);
    dev.set_stream_uri(url, title)?;
    dev.play()?;
    Ok(get_status())
}

pub fn first_enabled_address() -> String {
    let cfg = hub::load_config();
    stored_entries(&cfg)
        .iter()
        .find(|(_, e)| e.enabled && !e.address.is_empty())
        .map(|(_, e)| e.address.clone())
        .unwrap_or_default()
}

// ── MP3-Live-Streamserver (ffmpeg Pulse → HTTP) ─────────────────────────

struct Broadcast {
    seq: u64,
    chunks: VecDeque<Vec<u8>>,
}

pub struct SonosStreamServer {
    port: u16,
    token: String,
    stop: Arc<AtomicBool>,
    ffmpeg_pid: Arc<Mutex<Option<u32>>>,
    accept_handle: Option<std::thread::JoinHandle<()>>,
    reader_handle: Option<std::thread::JoinHandle<()>>,
    child: Option<Child>,
}

impl SonosStreamServer {
    pub fn start(master_sink: &str) -> Result<Self, String> {
        let listener = TcpListener::bind("0.0.0.0:0")
            .map_err(|e| format!("Stream-Port binden fehlgeschlagen: {e}"))?;
        let port = listener
            .local_addr()
            .map(|a| a.port())
            .map_err(|e| e.to_string())?;
        listener
            .set_nonblocking(true)
            .map_err(|e| e.to_string())?;

        let mut child = Command::new("ffmpeg")
            .args([
                "-hide_banner",
                "-loglevel", "error",
                "-f", "pulse",
                "-i", &format!("{master_sink}.monitor"),
                "-vn",
                "-c:a", "libmp3lame",
                "-b:a", "192k",
                "-f", "mp3",
                "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("ffmpeg-Start fehlgeschlagen: {e}"))?;
        let pid = child.id();
        let mut stdout = child.stdout.take().expect("stdout gepiped");

        let shared = Arc::new((
            Mutex::new(Broadcast {
                seq: 0,
                chunks: VecDeque::new(),
            }),
            Condvar::new(),
        ));
        let stop = Arc::new(AtomicBool::new(false));
        let token = format!(
            "{:x}{:x}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
            std::process::id()
        );

        let reader_stop = stop.clone();
        let reader_shared = shared.clone();
        let reader_handle = std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                if reader_stop.load(Ordering::Relaxed) {
                    break;
                }
                match stdout.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let (lock, cvar) = &*reader_shared;
                        if let Ok(mut b) = lock.lock() {
                            b.seq += 1;
                            b.chunks.push_back(buf[..n].to_vec());
                            while b.chunks.len() > 512 {
                                b.chunks.pop_front();
                            }
                        }
                        cvar.notify_all();
                    }
                    Err(_) => break,
                }
            }
        });

        let accept_stop = stop.clone();
        let accept_shared = shared.clone();
        let accept_token = token.clone();
        let wanted_path = format!("/stream/{token}.mp3");
        let accept_handle = std::thread::spawn(move || {
            while !accept_stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let shared = accept_shared.clone();
                        let path = wanted_path.clone();
                        let stop = accept_stop.clone();
                        std::thread::spawn(move || {
                            client_loop(stream, &path, shared, stop);
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            port,
            token,
            stop,
            ffmpeg_pid: Arc::new(Mutex::new(Some(pid))),
            accept_handle: Some(accept_handle),
            reader_handle: Some(reader_handle),
            child: Some(child),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }
    pub fn path(&self) -> String {
        format!("/stream/{}.mp3", self.token)
    }
    pub fn url_for(&self, host_ip: &str) -> String {
        format!("http://{}:{}{}", host_ip, self.port, self.path())
    }

    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Ok(mut g) = self.ffmpeg_pid.lock() {
            if let Some(pid) = g.take() {
                let _ = Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .status();
            }
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(h) = self.accept_handle.take() {
            let _ = h.join();
        }
        if let Some(h) = self.reader_handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for SonosStreamServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn client_loop(
    mut stream: TcpStream,
    wanted_path: &str,
    shared: Arc<(Mutex<Broadcast>, Condvar)>,
    stop: Arc<AtomicBool>,
) {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
    // Anfrage lesen (bis zur Leerzeile).
    let mut incoming = Vec::new();
    let mut buf = [0u8; 1024];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => {
                incoming.extend_from_slice(&buf[..n]);
                if incoming.windows(4).any(|w| w == b"\r\n\r\n") || incoming.len() > 8192 {
                    break;
                }
            }
            Err(_) => return,
        }
    }
    let request = String::from_utf8_lossy(&incoming);
    let path = request
        .split_whitespace()
        .nth(1)
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    if path != wanted_path {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 9\r\n\r\nnot found");
        return;
    }
    if stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: audio/mpeg\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n",
        )
        .is_err()
    {
        return;
    }
    let _ = stream.flush();
    let (lock, cvar) = &*shared;
    let mut cursor: Option<u64> = None;
    loop {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        let (mut b, timeout) = {
            let guard = match lock.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if cursor.is_none() {
                cursor = Some(guard.seq);
            }
            (guard, Duration::from_millis(500))
        };
        let cur = cursor.unwrap_or(0);
        let oldest_seq = b.seq.saturating_sub(b.chunks.len() as u64 - 1).max(1);
        let mut sent_any = false;
        while !b.chunks.is_empty() {
            let first_seq = b.seq - b.chunks.len() as u64 + 1;
            if first_seq + (b.chunks.len() as u64 - 1) < cur || cur < first_seq {
                // Entweder nichts Neues oder Rückstand verloren: zum aktuellen Stand springen.
                if cur <= b.seq {
                    // noch zu sendende Chunks unten verarbeiten
                }
            }
            let idx = cur.saturating_sub(first_seq) as usize;
            if idx >= b.chunks.len() {
                break;
            }
            let chunk = b.chunks[idx].clone();
            if stream.write_all(&chunk).is_err() {
                return;
            }
            cursor = Some(first_seq + idx as u64 + 1);
            sent_any = true;
            if cursor.unwrap() > b.seq {
                break;
            }
        }
        drop(b);
        let _ = oldest_seq;
        if !sent_any {
            if let Ok(guard) = lock.lock() {
                let _ = cvar.wait_timeout(guard, timeout);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssdp_headers_parse() {
        let raw = "HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.50:1400/xml/device_description.xml\r\nST: urn:x\r\n\r\n";
        let h = parse_ssdp_headers(raw);
        assert_eq!(h.get("location").unwrap(), "http://192.168.1.50:1400/xml/device_description.xml");
    }

    #[test]
    fn description_parses_services() {
        let xml = r#"<?xml version="1.0"?><root><device><friendlyName>Küche &amp; Co</friendlyName><modelName>Sonos One</modelName><UDN>uuid:RINCON_123</UDN>
        <serviceList>
        <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/MediaRenderer/AVTransport/Control</controlURL></service>
        <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/MediaRenderer/RenderingControl/Control</controlURL></service>
        </serviceList></device></root>"#;
        let info = parse_description_xml(xml, "http://192.168.1.50:1400/xml/device_description.xml");
        assert_eq!(info.uuid, "RINCON_123");
        assert_eq!(info.name, "Küche & Co");
        assert_eq!(info.address, "192.168.1.50:1400");
        assert_eq!(info.services["avTransport"].control_url, "http://192.168.1.50:1400/MediaRenderer/AVTransport/Control");
    }

    #[test]
    fn soap_body_and_fault() {
        let body = build_soap_body("urn:schemas-upnp-org:service:AVTransport:1", "Play", &[("InstanceID".into(), "0".into())]);
        assert!(body.contains("<u:Play"));
        assert!(body.contains("<InstanceID>0</InstanceID>"));
        assert!(parse_soap_response("<s:Fault><faultstring>UPnP disabled</faultstring></s:Fault>").is_err());
        let ok = parse_soap_response("<s:Envelope><s:Body><u:GetVolumeResponse><CurrentVolume>42</CurrentVolume></u:GetVolumeResponse></s:Body></s:Envelope>");
        assert_eq!(ok.unwrap().get("CurrentVolume").unwrap(), "42");
    }

    #[test]
    fn zone_groups_and_coordinator() {
        let xml = r#"<ZoneGroups><ZoneGroup ID="R1" Name="Wohnzimmer" Coordinator="RINCON_A"><ZonePlayer UUID="RINCON_A" Name="TV" Location="http://192.168.1.2:1400/xml/device_description.xml"/><ZonePlayer UUID="RINCON_B" Name="Regal" Location="http://192.168.1.3:1400/x.xml"/></ZoneGroup></ZoneGroups>"#;
        let groups = parse_zone_groups(xml);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].members.len(), 2);
        assert_eq!(pick_coordinator(&["RINCON_B".into()], &groups), Some("RINCON_B".to_string()));
        assert_eq!(pick_coordinator(&["RINCON_B".into(), "RINCON_A".into()], &groups), Some("RINCON_A".to_string()));
    }

    #[test]
    fn host_ip_same_subnet_preferred() {
        let cands = vec!["10.0.0.5".to_string(), "192.168.1.20".to_string()];
        assert_eq!(choose_host_ip(&cands, "192.168.1.99:1400"), "192.168.1.20");
        assert_eq!(choose_host_ip(&[], ""), "127.0.0.1");
    }

    #[test]
    fn stream_metadata_contains_uri() {
        let md = build_stream_metadata("http://192.168.1.20:9999/stream/x.mp3", "Ultimate Spotify");
        assert!(md.contains("192.168.1.20:9999"));
        assert!(md.contains("audio/mpeg"));
    }
}
