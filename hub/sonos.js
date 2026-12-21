/**
 * Ultimate Spotify — Sonos local control (UPnP, no cloud).
 *
 * Speaks the same local interface the official Sonos app uses:
 * SSDP discovery (UDP multicast 239.255.255.250:1900), the device
 * description document, and SOAP-over-HTTP actions against the
 * AVTransport / RenderingControl / ZoneManagement services
 * (TCP 1400 on the speaker). No login, no cloud API — the speakers
 * must be on the same LAN/subnet and local UPnP control must be
 * enabled in the Sonos app (Account → Privacy & Security → UPnP),
 * otherwise the devices answer with SOAP faults (403).
 *
 * This module is deliberately dependency-free (node:dgram + fetch)
 * and transport-injectable so tests can drive it with fakes.
 * Pure parsers (SSDP, description, SOAP, zone topology) are exported
 * for direct unit testing.
 */

import { createSocket as createUdpSocket } from 'node:dgram'

export const SONOS_PORT = 1400
const SSDP_HOST = '239.255.255.250'
const SSDP_PORT = 1900
const DEVICE_TYPE = 'urn:schemas-upnp-org:device:ZonePlayer:1'

const SERVICE_KEYS = [
  ['avTransport', 'AVTransport'],
  ['renderingControl', 'RenderingControl'],
  ['zoneGroupTopology', 'ZoneGroupTopology'],
  ['zoneManagement', 'ZoneManagement']
]

function tagText(block, tag) {
  const match = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))
  return match ? match[1].trim() : ''
}

export function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function decodeXmlText(value) {
  return String(value)
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
}

/** SSDP response/request packet → lowercase header map. Pure. */
export function parseSsdpHeaders(text) {
  const headers = {}
  for (const line of String(text).split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    headers[key] = line.slice(colon + 1).trim()
  }
  return headers
}

function resolveUrl(maybeRelative, base) {
  try {
    return new URL(maybeRelative, base).href
  } catch {
    return maybeRelative
  }
}

/**
 * Parses a Sonos `device_description.xml` into the normalized device
 * info used everywhere: {uuid, name, address, descriptionUrl, services}.
 * `address` is `host:port` of the speaker (for the topology endpoint).
 * Pure (pass the XML text + its URL).
 */
export function parseDescriptionXml(xml, descriptionUrl) {
  const text = String(xml)
  const rawUdn = tagText(text, 'UDN')
  const uuid = rawUdn.replace(/^uuid:/i, '').trim()
  const services = {}
  for (const block of text.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
    const serviceType = tagText(block[1], 'serviceType')
    const controlUrl = tagText(block[1], 'controlURL')
    const key = SERVICE_KEYS.find(([, needle]) => serviceType.includes(needle))?.[0]
    if (!key || !controlUrl) continue
    services[key] = {
      type: serviceType,
      controlUrl: resolveUrl(controlUrl, descriptionUrl),
      eventSubUrl: resolveUrl(tagText(block[1], 'eventSubURL'), descriptionUrl),
      scpdUrl: resolveUrl(tagText(block[1], 'SCPDURL'), descriptionUrl)
    }
  }
  let address = ''
  try {
    address = new URL(descriptionUrl).host
  } catch {
    address = ''
  }
  return {
    uuid,
    name: decodeXmlText(tagText(text, 'friendlyName')),
    modelName: decodeXmlText(tagText(text, 'modelName')),
    address,
    descriptionUrl,
    services
  }
}

/** Builds a SOAP envelope for one UPnP action. Pure. */
export function buildSoapBody(serviceType, action, args = {}) {
  const argXml = Object.entries(args)
    .map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`)
    .join('')
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${serviceType}">${argXml}</u:${action}></s:Body>` +
    '</s:Envelope>'
  )
}

/**
 * Parses a SOAP response into a flat {localTag: text} map.
 * Throws on <s:Fault> (e.g. 403 when local UPnP control is disabled
 * in the Sonos app). Pure.
 */
export function parseSoapResponse(xml) {
  const text = String(xml)
  const fault = text.match(/<faultstring>([\s\S]*?)<\/faultstring>/)
  if (fault) {
    throw new Error(decodeXmlText(fault[1].trim()) || 'Sonos SOAP-Fehler')
  }
  const result = {}
  const pattern = /<([A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/\1>/g
  for (const match of text.matchAll(pattern)) {
    const local = match[1].split(':').pop()
    result[local] = (match[2] ?? match[3] ?? '').trim()
  }
  return result
}

/**
 * Parses `/xml/zone_group_topology.xml` into groups:
 * [{id, name, coordinatorUuid, members:[{uuid, name, location}]}]. Pure.
 */
export function parseZoneGroups(xml) {
  const text = String(xml)
  const groups = []
  for (const match of text.matchAll(/<ZoneGroup\b([^>]*)>([\s\S]*?)<\/ZoneGroup>/g)) {
    const attrs = match[1]
    const attr = (name) => attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? ''
    const members = []
    for (const pm of match[2].matchAll(/<ZonePlayer\b([^>]*?)\/>/g)) {
      const pattrs = pm[1]
      const pattr = (name) => pattrs.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? ''
      members.push({
        uuid: pattr('UUID'),
        name: decodeXmlText(pattr('Name')),
        location: pattr('Location')
      })
    }
    groups.push({
      id: attr('ID'),
      name: decodeXmlText(attr('Name')),
      coordinatorUuid: attr('Coordinator'),
      members
    })
  }
  return groups
}

/**
 * Picks the group coordinator for the enabled devices: the coordinator
 * of an existing group that contains enabled devices wins; otherwise
 * the first enabled device (given order) leads the new group. Pure.
 */
export function pickCoordinator(enabledUuids, groups = []) {
  if (!enabledUuids?.length) return null
  const enabled = new Set(enabledUuids)
  for (const group of groups) {
    const members = group.members?.map((m) => m.uuid) ?? []
    if (enabled.has(group.coordinatorUuid) && members.some((uuid) => enabled.has(uuid))) {
      return group.coordinatorUuid
    }
  }
  return enabledUuids[0]
}

/**
 * Chooses the local IPv4 address Sonos should use to reach our stream
 * server: prefer an address in the same /24 as the target speaker,
 * else the first non-internal IPv4, else loopback. Pure
 * (takes the shape of `os.networkInterfaces()`).
 */
export function chooseHostIp(networkInterfacesMap, targetAddress = '') {
  const targetIp = String(targetAddress).split(':')[0].replace(/^\[|\]$/g, '')
  const candidates = []
  for (const entries of Object.values(networkInterfacesMap ?? {})) {
    for (const entry of entries ?? []) {
      if (entry && entry.family === 'IPv4' && !entry.internal && entry.address) {
        candidates.push(entry.address)
      }
    }
  }
  if (targetIp.includes('.')) {
    const prefix = targetIp.split('.').slice(0, 3).join('.') + '.'
    const sameSubnet = candidates.find((ip) => ip.startsWith(prefix))
    if (sameSubnet) return sameSubnet
  }
  return candidates[0] ?? '127.0.0.1'
}

/** Minimal DIDL-Lite metadata describing a live audio stream. Pure. */
export function buildStreamMetadata(title, uri) {
  return (
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1">' +
    `<res protocolInfo="http-get:*:audio/mpeg:*">${escapeXml(uri)}</res>` +
    `<dc:title>${escapeXml(title)}</dc:title>` +
    '<upnp:class>object.item.audioItem.musicTrack</upnp:class>' +
    '</item></DIDL-Lite>'
  )
}

function fetchWithTimeout(fetchFn, url, options, timeoutMs) {
  const opts = { ...options }
  if (typeof AbortSignal?.timeout === 'function') {
    opts.signal = AbortSignal.timeout(timeoutMs)
  }
  return fetchFn(url, opts)
}

/** One Sonos speaker: SOAP client for its UPnP services. */
export class SonosDevice {
  constructor(info, { fetchFn = fetch, timeoutMs = 4000 } = {}) {
    if (!info?.uuid) throw new Error('SonosDevice requires device info with a uuid')
    this.info = info
    this.uuid = info.uuid
    this.name = info.name || info.uuid
    this.fetchFn = fetchFn
    this.timeoutMs = timeoutMs
  }

  service(key) {
    const svc = this.info.services?.[key]
    if (!svc) throw new Error(`Sonos ${this.name}: Service ${key} fehlt in der Gerätebeschreibung`)
    return svc
  }

  async soap(serviceKey, action, args = {}) {
    const svc = this.service(serviceKey)
    const body = buildSoapBody(svc.type, action, args)
    let res
    try {
      res = await fetchWithTimeout(
        this.fetchFn,
        svc.controlUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'text/xml; charset=utf-8',
            SOAPAction: `"${svc.type}#${action}"`
          },
          body
        },
        this.timeoutMs
      )
    } catch (err) {
      throw new Error(`Sonos ${this.name} nicht erreichbar: ${err instanceof Error ? err.message : err}`)
    }
    const text = await res.text()
    if (!res.ok && !/<faultstring>/i.test(text)) {
      throw new Error(`Sonos ${this.name}: HTTP ${res.status} bei ${action}`)
    }
    try {
      return parseSoapResponse(text)
    } catch (err) {
      throw new Error(`Sonos ${this.name} (${action}): ${err instanceof Error ? err.message : err}`)
    }
  }

  play() {
    return this.soap('avTransport', 'Play', { InstanceID: 0, Speed: 1 })
  }

  pause() {
    return this.soap('avTransport', 'Pause', { InstanceID: 0 })
  }

  stop() {
    return this.soap('avTransport', 'Stop', { InstanceID: 0 })
  }

  async getTransportState() {
    const res = await this.soap('avTransport', 'GetTransportInfo', { InstanceID: 0 })
    return res.CurrentTransportState || null
  }

  async getVolume() {
    const res = await this.soap('renderingControl', 'GetVolume', { InstanceID: 0, Channel: 'Master' })
    const value = Number(res.CurrentVolume)
    return Number.isFinite(value) ? value : null
  }

  setVolume(volume) {
    const value = Math.max(0, Math.min(100, Math.round(Number(volume))))
    return this.soap('renderingControl', 'SetVolume', {
      InstanceID: 0,
      Channel: 'Master',
      DesiredVolume: value
    })
  }

  /** Plays a live HTTP audio stream (our hub-master stream) on this device. */
  setStreamUri(uri, title = 'Ultimate Spotify') {
    return this.soap('avTransport', 'SetAVTransportURI', {
      InstanceID: 0,
      CurrentURI: uri,
      CurrentURIMetaData: buildStreamMetadata(title, uri)
    })
  }

  /** Sonos group topology as served by every speaker in the group. */
  async getZoneGroups() {
    const url = `http://${this.info.address}/xml/zone_group_topology.xml`
    let res
    try {
      res = await fetchWithTimeout(this.fetchFn, url, {}, this.timeoutMs)
    } catch (err) {
      throw new Error(`Sonos ${this.name} nicht erreichbar: ${err instanceof Error ? err.message : err}`)
    }
    if (!res.ok) throw new Error(`Sonos ${this.name}: HTTP ${res.status} (ZoneGroupTopology)`)
    return parseZoneGroups(await res.text())
  }

  joinGroup(coordinatorUuid) {
    return this.soap('zoneManagement', 'JoinGroup', {
      JoinedGroupPlayerUUID: `UUID:${coordinatorUuid}`
    })
  }

  leaveGroup() {
    return this.soap('zoneManagement', 'LeaveZoneGroup', {})
  }
}

async function fetchDeviceInfo(descriptionUrl, fetchFn, timeoutMs) {
  const res = await fetchWithTimeout(fetchFn, descriptionUrl, {}, timeoutMs)
  if (!res.ok) throw new Error(`HTTP ${res.status} für ${descriptionUrl}`)
  const info = parseDescriptionXml(await res.text(), descriptionUrl)
  if (!info.uuid || !info.services?.avTransport) {
    throw new Error(`Keine ZonePlayer-Beschreibung unter ${descriptionUrl}`)
  }
  return info
}

/** Probes one speaker directly by `host[:port]` (subnet/multicast fallback). */
export async function discoverByAddress(address, { fetchFn = fetch, timeoutMs = 4000 } = {}) {
  const host = String(address || '').trim()
  if (!host) throw new Error('Adresse fehlt (z. B. 192.168.1.50)')
  const authority = host.includes(':') ? host : `${host}:${SONOS_PORT}`
  return fetchDeviceInfo(`http://${authority}/xml/device_description.xml`, fetchFn, timeoutMs)
}

function mSearchPacket(st) {
  return [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_HOST}:${SSDP_PORT}`,
    `MAN: "ssdp:discover"`,
    `MX: 3`,
    `ST: ${st}`,
    '',
    ''
  ].join('\r\n')
}

/**
 * SSDP discovery: multicast M-SEARCH for ZonePlayers, then fetch and
 * parse each description document. Resolves with [] when nothing
 * answers in time (different subnet, multicast filtered, …) — callers
 * should surface `discoverByAddress` as the manual fallback.
 */
export function discoverSonosDevices({
  timeoutMs = 3500,
  fetchFn = fetch,
  createSocket = createUdpSocket
} = {}) {
  return new Promise((resolve) => {
    const locations = new Set()
    let socket
    try {
      socket = createSocket('udp4')
    } catch {
      resolve([])
      return
    }
    const finish = () => {
      try {
        socket.close()
      } catch {
        /* already closed */
      }
      resolve(
        Promise.allSettled([...locations].map((url) => fetchDeviceInfo(url, fetchFn, Math.min(timeoutMs, 4000))))
          .then((results) => {
            const byUuid = new Map()
            for (const result of results) {
              if (result.status === 'fulfilled' && result.value.uuid) {
                byUuid.set(result.value.uuid, result.value)
              }
            }
            return [...byUuid.values()]
          })
          .catch(() => [])
      )
    }
    socket.on('message', (data) => {
      const headers = parseSsdpHeaders(data.toString())
      const location = headers.location
      if (location) locations.add(location)
    })
    socket.on('error', () => finish())
    for (const st of [DEVICE_TYPE, 'ssdp:discover']) {
      try {
        socket.send(mSearchPacket(st), SSDP_PORT, SSDP_HOST, () => {})
      } catch {
        /* ignore send errors; timeout still resolves */
      }
    }
    setTimeout(finish, timeoutMs)
  })
}
