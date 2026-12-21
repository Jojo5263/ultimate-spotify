/**
 * Ultimate Spotify — Sonos controller (storage-agnostic, like the
 * PipeWire hub controller): callers inject the config path (Electron
 * app passes userData, the CLI uses XDG / %LOCALAPPDATA% paths).
 *
 * Deliberately separate from the PipeWire hub: Sonos control is
 * LAN-UPnP and works on every platform; only *streaming the hub
 * master* into Sonos needs a PipeWire source (Linux). The Electron
 * main process owns the stream server/ffmpeg and hands this
 * controller the stream URL via `playStream()`.
 */

import { loadConfig as loadConfigFile, saveConfig as saveConfigFile } from './config.js'
import {
  SonosDevice,
  discoverByAddress,
  discoverSonosDevices,
  pickCoordinator
} from './sonos.js'

export function createSonosController({
  configPath,
  platform = process.platform,
  fetchFn = fetch,
  timeoutMs = 3000,
  discoverFn
} = {}) {
  if (!configPath) {
    throw new Error('createSonosController requires { configPath }')
  }
  const discoverDevices = discoverFn ?? (() => discoverSonosDevices({ fetchFn, timeoutMs: 3500 }))
  const streamingSupported = platform === 'linux'

  function loadConfig() {
    const config = loadConfigFile(configPath)
    if (!config.sonos || typeof config.sonos !== 'object') config.sonos = {}
    return config
  }

  function saveConfig(config) {
    saveConfigFile(config, configPath)
  }

  function entries(config = loadConfig()) {
    return Object.entries(config.sonos).map(([uuid, entry]) => ({
      uuid,
      name: entry?.name || uuid,
      address: entry?.address || '',
      descriptionUrl: entry?.descriptionUrl || '',
      services: entry?.services || {},
      enabled: Boolean(entry?.enabled)
    }))
  }

  function deviceFor(entry) {
    return new SonosDevice(
      {
        uuid: entry.uuid,
        name: entry.name,
        address: entry.address,
        descriptionUrl: entry.descriptionUrl,
        services: entry.services
      },
      { fetchFn, timeoutMs }
    )
  }

  function entryOrThrow(uuid, config = loadConfig()) {
    const entry = entries(config).find((e) => e.uuid === uuid || e.name === uuid)
    if (!entry) throw new Error(`Sonos-Gerät nicht gefunden: ${uuid}`)
    return entry
  }

  async function fetchGroups(list) {
    for (const entry of list) {
      if (!entry.address) continue
      try {
        return await deviceFor(entry).getZoneGroups()
      } catch {
        // Try the next known speaker; topology is identical per group.
      }
    }
    return []
  }

  async function enrich(entry, groups) {
    const device = deviceFor(entry)
    const [volume, state] = await Promise.all([
      device.getVolume().catch(() => null),
      device.getTransportState().catch(() => null)
    ])
    const group = groups.find((g) => g.members.some((m) => m.uuid === entry.uuid)) ?? null
    return {
      uuid: entry.uuid,
      name: entry.name,
      address: entry.address,
      enabled: entry.enabled,
      volume,
      state,
      groupId: group?.id ?? null,
      isCoordinator: Boolean(group && group.coordinatorUuid === entry.uuid),
      coordinatorUuid: group?.coordinatorUuid ?? null
    }
  }

  async function getStatus() {
    const config = loadConfig()
    const list = entries(config)
    const groups = await fetchGroups(list)
    const devices = await Promise.all(list.map((entry) => enrich(entry, groups)))
    return {
      supported: true,
      streamingSupported,
      platform,
      streamRunning: false,
      devices,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        coordinatorUuid: g.coordinatorUuid,
        members: g.members.map((m) => m.uuid)
      })),
      lastError: null
    }
  }

  function upsert(info, config, enabled) {
    const previous = config.sonos[info.uuid]
    config.sonos[info.uuid] = {
      name: info.name || previous?.name || info.uuid,
      address: info.address || previous?.address || '',
      descriptionUrl: info.descriptionUrl || previous?.descriptionUrl || '',
      services: info.services || previous?.services || {},
      enabled: enabled ?? Boolean(previous?.enabled)
    }
  }

  async function discover() {
    const found = await discoverDevices()
    const config = loadConfig()
    for (const info of found) upsert(info, config)
    saveConfig(config)
    return getStatus()
  }

  async function addByAddress(address) {
    const info = await discoverByAddress(address, { fetchFn, timeoutMs })
    const config = loadConfig()
    upsert(info, config)
    saveConfig(config)
    return getStatus()
  }

  async function setEnabled(uuid, enabled) {
    const entry = entryOrThrow(uuid)
    const config = loadConfig()
    config.sonos[entry.uuid].enabled = Boolean(enabled)
    saveConfig(config)
    return getStatus()
  }

  async function setVolume(uuid, volume) {
    const entry = entryOrThrow(uuid)
    const value = Math.round(Number(volume))
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error('Volume must be between 0 and 100')
    }
    await deviceFor(entry).setVolume(value)
    return getStatus()
  }

  /** Resolves the entry that should receive transport commands. */
  async function transportTarget(uuid) {
    const config = loadConfig()
    const list = entries(config)
    if (uuid) {
      const entry = entryOrThrow(uuid, config)
      const groups = await fetchGroups(list)
      const group = groups.find((g) => g.members.some((m) => m.uuid === entry.uuid))
      if (group && group.coordinatorUuid !== entry.uuid) {
        const coordinator = list.find((e) => e.uuid === group.coordinatorUuid)
        if (coordinator) return coordinator
      }
      return entry
    }
    const enabled = list.filter((e) => e.enabled)
    if (!enabled.length) throw new Error('Keine aktivierten Sonos-Geräte')
    const groups = await fetchGroups(list)
    const coordinatorUuid = pickCoordinator(enabled.map((e) => e.uuid), groups)
    return enabled.find((e) => e.uuid === coordinatorUuid) ?? enabled[0]
  }

  async function play(uuid) {
    const target = await transportTarget(uuid)
    await deviceFor(target).play()
    return getStatus()
  }

  async function pause(uuid) {
    const target = await transportTarget(uuid)
    await deviceFor(target).pause()
    return getStatus()
  }

  async function stop(uuid) {
    const target = await transportTarget(uuid)
    await deviceFor(target).stop()
    return getStatus()
  }

  /** Links all enabled devices into one Sonos group; returns the coordinator entry. */
  async function linkEnabled() {
    const config = loadConfig()
    const enabled = entries(config).filter((e) => e.enabled)
    if (!enabled.length) throw new Error('Keine aktivierten Sonos-Geräte – erst Geräte aktivieren')
    const groups = await fetchGroups(entries(config))
    const coordinatorUuid = pickCoordinator(enabled.map((e) => e.uuid), groups)
    const coordinator = enabled.find((e) => e.uuid === coordinatorUuid) ?? enabled[0]
    for (const entry of enabled) {
      if (entry.uuid === coordinator.uuid) continue
      await deviceFor(entry).joinGroup(coordinator.uuid)
    }
    return coordinator
  }

  async function group() {
    await linkEnabled()
    return getStatus()
  }

  async function ungroup(uuid) {
    const entry = entryOrThrow(uuid)
    await deviceFor(entry).leaveGroup()
    return getStatus()
  }

  /**
   * Links the enabled devices and starts the given stream URL on the
   * group coordinator (followers play along, Sonos-synced).
   */
  async function playStream(url, title = 'Ultimate Spotify') {
    if (!url) throw new Error('Stream-URL fehlt')
    const coordinator = await linkEnabled()
    const device = deviceFor(coordinator)
    await device.setStreamUri(url, title)
    await device.play()
    return getStatus()
  }

  async function stopStream() {
    const target = await transportTarget()
    await deviceFor(target).stop()
    return getStatus()
  }

  async function doctor() {
    const config = loadConfig()
    return {
      supported: true,
      platform,
      streamingSupported,
      knownDevices: Object.keys(config.sonos).length,
      enabledDevices: entries(config).filter((e) => e.enabled).length
    }
  }

  return {
    getStatus,
    discover,
    addByAddress,
    setEnabled,
    setVolume,
    play,
    pause,
    stop,
    group,
    ungroup,
    playStream,
    stopStream,
    doctor
  }
}
