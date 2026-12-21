import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SonosDevice,
  buildSoapBody,
  chooseHostIp,
  discoverByAddress,
  discoverSonosDevices,
  parseDescriptionXml,
  parseSoapResponse,
  parseSsdpHeaders,
  parseZoneGroups,
  pickCoordinator
} from '../sonos.js'
import { createSonosController } from '../sonosController.js'

const AV = 'urn:schemas-upnp-org:service:AVTransport:1'
const RC = 'urn:schemas-upnp-org:service:RenderingControl:1'
const ZGT = 'urn:schemas-upnp-org:service:ZoneGroupTopology:1'
const ZM = 'urn:schemas-upnp-org:service:ZoneManagement:1'

function descriptionXml(name, uuid, ip) {
  const svc = (type, path) =>
    `<service><serviceType>${type}</serviceType><serviceId>s</serviceId><SCPDURL>/${path}.xml</SCPDURL><controlURL>/${path}/Control</controlURL><eventSubURL>/${path}/Event</eventSubURL></service>`
  return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <device>
    <deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType>
    <friendlyName>${name}</friendlyName>
    <manufacturer>Sonos, Inc.</manufacturer>
    <modelName>Sonos One</modelName>
    <UDN>uuid:${uuid}</UDN>
    <serialNumber>XX-${uuid}</serialNumber>
    <serviceList>
      ${svc(AV, 'AVTransport')}
      ${svc(RC, 'RenderingControl')}
      ${svc(ZGT, 'ZoneGroupTopology')}
      ${svc(ZM, 'ZoneManagement')}
    </serviceList>
  </device>
</root>`
}

const TOPOLOGY_XML = `<?xml version="1.0" encoding="utf-8"?>
<ZoneGroups>
  <ZoneGroup Coordinator="RINCON_A" ID="RINCON_A:1400" Name="Living + Kitchen">
    <ZonePlayer UUID="RINCON_A" Name="Living" Location="http://192.168.1.10:1400/xml/device_description.xml"/>
    <ZonePlayer UUID="RINCON_B" Name="Kitchen" Location="http://192.168.1.11:1400/xml/device_description.xml"/>
  </ZoneGroup>
</ZoneGroups>`

function envelope(action, inner = '') {
  return `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action}Response xmlns:u="urn:x">${inner}</u:${action}Response></s:Body></s:Envelope>`
}

/** Fake Sonos HTTP endpoint: records calls, answers SOAP/topology/description. */
function fakeFetch(calls, { volume = 42, state = 'PLAYING' } = {}) {
  return async (url, options = {}) => {
    const target = String(url)
    const body = options.body || ''
    calls.push({ url: target, method: options.method || 'GET', body, headers: options.headers || {} })
    if (target.includes('zone_group_topology.xml')) {
      return new Response(TOPOLOGY_XML, { headers: { 'Content-Type': 'text/xml' } })
    }
    if (target.includes('device_description.xml')) {
      const ip = target.includes('192.168.1.11') ? '192.168.1.11' : '192.168.1.10'
      const [name, uuid] = ip.endsWith('.11') ? ['Kitchen', 'RINCON_B'] : ['Living', 'RINCON_A']
      return new Response(descriptionXml(name, uuid, ip), { headers: { 'Content-Type': 'text/xml' } })
    }
    const action = body.match(/<u:(\w+)/)?.[1] ?? ''
    if (action === 'GetVolume') return new Response(envelope(action, `<CurrentVolume>${volume}</CurrentVolume>`))
    if (action === 'GetTransportInfo') {
      return new Response(envelope(action, `<CurrentTransportState>${state}</CurrentTransportState>`))
    }
    return new Response(envelope(action || 'Empty'))
  }
}

describe('ssdp + description parsing', () => {
  test('parseSsdpHeaders lowercases keys and trims values', () => {
    const headers = parseSsdpHeaders(
      'HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.10:1400/xml/device_description.xml\r\nST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n'
    )
    assert.equal(headers.location, 'http://192.168.1.10:1400/xml/device_description.xml')
    assert.equal(headers.st, 'urn:schemas-upnp-org:device:ZonePlayer:1')
  })

  test('parseDescriptionXml extracts uuid, name, address and resolved service URLs', () => {
    const info = parseDescriptionXml(
      descriptionXml('Living', 'RINCON_A', '192.168.1.10'),
      'http://192.168.1.10:1400/xml/device_description.xml'
    )
    assert.equal(info.uuid, 'RINCON_A')
    assert.equal(info.name, 'Living')
    assert.equal(info.address, '192.168.1.10:1400')
    assert.equal(info.services.avTransport.type, AV)
    assert.equal(info.services.avTransport.controlUrl, 'http://192.168.1.10:1400/AVTransport/Control')
    assert.equal(info.services.zoneManagement.controlUrl, 'http://192.168.1.10:1400/ZoneManagement/Control')
  })

  test('discoverSonosDevices collects SSDP locations and dedupes by uuid', async () => {
    const packet =
      'HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.10:1400/xml/device_description.xml\r\nST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n'
    const handlers = {}
    const fakeSocket = {
      on(event, fn) {
        handlers[event] = fn
      },
      send(_buf, _port, _host, cb) {
        cb?.()
        queueMicrotask(() => handlers.message?.(Buffer.from(packet)))
      },
      close() {}
    }
    const calls = []
    const devices = await discoverSonosDevices({
      timeoutMs: 40,
      fetchFn: fakeFetch(calls),
      createSocket: () => fakeSocket
    })
    assert.equal(devices.length, 1)
    assert.equal(devices[0].uuid, 'RINCON_A')
  })

  test('discoverByAddress probes the well-known description endpoint', async () => {
    const calls = []
    const info = await discoverByAddress('192.168.1.11', { fetchFn: fakeFetch(calls) })
    assert.equal(info.uuid, 'RINCON_B')
    assert.ok(calls[0].url.startsWith('http://192.168.1.11:1400/xml/device_description.xml'))
  })
})

describe('soap envelopes', () => {
  test('buildSoapBody escapes argument values', () => {
    const body = buildSoapBody(AV, 'SetAVTransportURI', {
      CurrentURI: 'http://x.test/a?b=1&c=2',
      CurrentURIMetaData: ''
    })
    assert.match(body, /<u:SetAVTransportURI xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">/)
    assert.match(body, /<CurrentURI>http:\/\/x\.test\/a\?b=1&amp;c=2<\/CurrentURI>/)
  })

  test('parseSoapResponse maps element text and throws on faults', () => {
    assert.deepEqual(parseSoapResponse(envelope('GetVolume', '<CurrentVolume>42</CurrentVolume>')), {
      CurrentVolume: '42'
    })
    assert.throws(
      () => parseSoapResponse('<s:Envelope><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnP ist deaktiviert</faultstring></s:Fault></s:Body></s:Envelope>'),
      /UPnP ist deaktiviert/
    )
  })

  test('SonosDevice sends SOAP with quoted SOAPAction and reads volume/state', async () => {
    const calls = []
    const info = parseDescriptionXml(
      descriptionXml('Living', 'RINCON_A', '192.168.1.10'),
      'http://192.168.1.10:1400/xml/device_description.xml'
    )
    const device = new SonosDevice(info, { fetchFn: fakeFetch(calls) })
    assert.equal(await device.getVolume(), 42)
    assert.equal(await device.getTransportState(), 'PLAYING')
    await device.setVolume(250)
    const setCall = calls.find((c) => c.body.includes('SetVolume'))
    assert.match(setCall.body, /<DesiredVolume>100<\/DesiredVolume>/)
    assert.equal(setCall.headers.SOAPAction, `"${RC}#SetVolume"`)
    assert.ok(setCall.url.endsWith('/RenderingControl/Control'))
  })
})

describe('zone groups + host ip', () => {
  test('parseZoneGroups reads coordinator and members', () => {
    const groups = parseZoneGroups(TOPOLOGY_XML)
    assert.equal(groups.length, 1)
    assert.equal(groups[0].coordinatorUuid, 'RINCON_A')
    assert.deepEqual(groups[0].members.map((m) => m.name), ['Living', 'Kitchen'])
  })

  test('pickCoordinator prefers an existing group coordinator, else first enabled', () => {
    const groups = parseZoneGroups(TOPOLOGY_XML)
    assert.equal(pickCoordinator(['RINCON_B', 'RINCON_A'], groups), 'RINCON_A')
    assert.equal(pickCoordinator(['RINCON_B', 'RINCON_C'], groups), 'RINCON_B')
    assert.equal(pickCoordinator([], groups), null)
  })

  test('chooseHostIp prefers same-/24 address, then first LAN, then loopback', () => {
    const ifaces = {
      eth0: [
        { address: '10.0.0.5', family: 'IPv4', internal: false },
        { address: '192.168.1.20', family: 'IPv4', internal: false }
      ],
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }]
    }
    assert.equal(chooseHostIp(ifaces, '192.168.1.10:1400'), '192.168.1.20')
    assert.equal(chooseHostIp(ifaces, '172.16.0.9:1400'), '10.0.0.5')
    assert.equal(chooseHostIp({}, '192.168.1.10:1400'), '127.0.0.1')
  })
})

describe('sonos controller', () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'partyfy-sonos-'))
    const configPath = join(dir, 'hub.config.json')
    const calls = []
    const infoFor = (ip, uuid, name) =>
      parseDescriptionXml(descriptionXml(name, uuid, ip), `http://${ip}:1400/xml/device_description.xml`)
    const sonos = createSonosController({
      configPath,
      fetchFn: fakeFetch(calls),
      discoverFn: async () => [
        infoFor('192.168.1.10', 'RINCON_A', 'Living'),
        infoFor('192.168.1.11', 'RINCON_B', 'Kitchen')
      ]
    })
    return { dir, configPath, calls, sonos }
  }

  test('discover persists devices (disabled by default) into hub config', async () => {
    const { configPath, sonos } = setup()
    const status = await sonos.discover()
    assert.equal(status.supported, true)
    assert.equal(status.streamingSupported, process.platform === 'linux')
    assert.deepEqual(status.devices.map((d) => d.name).sort(), ['Kitchen', 'Living'])
    assert.ok(status.devices.every((d) => d.enabled === false))
    const saved = JSON.parse(readFileSync(configPath, 'utf8'))
    assert.ok(saved.sonos.RINCON_A)
    assert.equal(saved.sonos.RINCON_B.address, '192.168.1.11:1400')
  })

  test('group links followers to the coordinator; playStream sets URI + plays there', async () => {
    const { calls, sonos } = setup()
    await sonos.discover()
    await sonos.setEnabled('RINCON_A', true)
    await sonos.setEnabled('RINCON_B', true)
    calls.length = 0
    await sonos.group()
    const joins = calls.filter((c) => c.body.includes('JoinGroup'))
    assert.equal(joins.length, 1)
    assert.ok(joins[0].url.startsWith('http://192.168.1.11:1400/ZoneManagement/Control'))
    assert.match(joins[0].body, /<JoinedGroupPlayerUUID>UUID:RINCON_A<\/JoinedGroupPlayerUUID>/)

    calls.length = 0
    const status = await sonos.playStream('http://192.168.1.20:39001/stream/tok.mp3')
    const uriCall = calls.find((c) => c.body.includes('SetAVTransportURI'))
    assert.ok(uriCall.url.startsWith('http://192.168.1.10:1400/AVTransport/Control'))
    assert.match(uriCall.body, /192\.168\.1\.20:39001\/stream\/tok\.mp3/)
    assert.ok(calls.some((c) => c.body.includes('<u:Play')))
    const living = status.devices.find((d) => d.uuid === 'RINCON_A')
    assert.equal(living.isCoordinator, true)
    assert.equal(living.volume, 42)
    assert.equal(living.state, 'PLAYING')
    const kitchen = status.devices.find((d) => d.uuid === 'RINCON_B')
    assert.equal(kitchen.isCoordinator, false)
    assert.equal(kitchen.coordinatorUuid, 'RINCON_A')
  })

  test('setVolume validates range; playStream without enabled devices throws', async () => {
    const { sonos } = setup()
    await sonos.discover()
    await assert.rejects(() => sonos.setVolume('RINCON_A', 250), /between 0 and 100/)
    await assert.rejects(() => sonos.playStream('http://127.0.0.1/x.mp3'), /Keine aktivierten/)
    await assert.rejects(() => sonos.play('RINCON_UNKNOWN'), /nicht gefunden/)
  })
})
