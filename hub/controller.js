/**
 * Ultimate Spotify — audio hub core.
 *
 * One source (virtual sink "UltimateMaster") is fanned out to every enabled
 * output via pw-loopback processes. Slower outputs (Bluetooth) set the pace:
 * faster outputs are delayed by the difference, so everything plays in sync.
 *
 * The controller is storage-agnostic: callers inject config/state file paths
 * (Electron app passes its userData dir, the standalone CLI uses XDG paths).
 * Machine-local files are never part of the repo.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  bluetoothStatus,
  getDefaultSink,
  killPid,
  listSinks,
  listSourcesShort,
  loadNullSink,
  pidAlive,
  pipewireVersion,
  setDefaultSink,
  spawnLoopback,
  unloadModule
} from './pipewire.js'
import {
  computeDelays,
  defaultLatencyForSink,
  loadConfig as loadConfigFile,
  saveConfig as saveConfigFile
} from './config.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function ensureParentDir(filePath) {
  mkdirSync(dirname(filePath), { recursive: true })
}

export const HUB_UNSUPPORTED_REASON =
  'Der Audio-Hub braucht PipeWire/PulseAudio (pactl, pw-loopback) und ist nur unter Linux verfügbar. ' +
  'Unter Windows/macOS wird Soloist/Spotify direkt ans Standard-Ausgabegerät geroutet – ' +
  'für synchronen Multi-Output-Betrieb wären Drittanbieter-Treiber (z. B. VB-Cable/VoiceMeeter) nötig.'

/** Linux ohne lauffähiges PipeWire (z. B. ChromeOS/Crostini-Container). */
export const HUB_NO_PIPEWIRE_REASON =
  'Der Audio-Hub braucht PipeWire (pactl, pw-loopback) – auf diesem System nicht verfügbar ' +
  '(z. B. ChromeOS/Crostini oder fehlende PipeWire-Installation). Anzeige, Karaoke, Demo und ' +
  'die Sonos-Steuerung funktionieren trotzdem; Soloist/Spotify spielt direkt über das Standard-Gerät.'

export function createHubController({ configPath, statePath, platform = process.platform }) {
  if (!configPath || !statePath) {
    throw new Error('createHubController requires { configPath, statePath }')
  }
  // Plattform-Abstraktion: PipeWire (`pactl`/`pw-loopback`) gibt es nur
  // unter Linux. Auf Windows/macOS liefert jeder Aufruf einen ehrlichen
  // „nicht unterstützt“-Status, statt Linux-Binaries auszuführen.
  // Unter Linux zusätzlich per Probe prüfen, ob PipeWire wirklich da
  // ist – im ChromeOS-Crostini-Container (und Minimalsystemen ohne
  // PipeWire) würde pactl sonst bei jedem Aufruf scheitern.
  const platformLinux = platform === 'linux'
  let pipewireProbe = null

  async function pipewireAvailable() {
    if (!platformLinux) return false
    pipewireProbe ??= (async () => {
      if ((await pipewireVersion()) === 'unknown') return false
      try {
        await listSinks()
        return true
      } catch {
        return false
      }
    })()
    return pipewireProbe
  }

  function unsupportedReason() {
    return platformLinux ? HUB_NO_PIPEWIRE_REASON : HUB_UNSUPPORTED_REASON
  }

  function unsupportedStatus() {
    const config = loadConfig()
    return {
      running: false,
      masterSink: config.masterSink,
      masterPresent: false,
      defaultSink: null,
      outputs: [],
      supported: false,
      unsupportedReason: unsupportedReason()
    }
  }

  // Hub-Config liegt zentral in config.js (loadConfig/saveConfig/
  // computeDelays) – hier nur die injizierten Pfade durchreichen, damit
  // Electron-App und CLI garantiert dieselbe Lade-/Schreiblogik nutzen.
  function loadConfig() {
    return loadConfigFile(configPath)
  }

  function saveConfig(config) {
    saveConfigFile(config, configPath)
  }

  function loadState() {
    if (!existsSync(statePath)) return null
    try {
      return JSON.parse(readFileSync(statePath, 'utf8'))
    } catch {
      return null
    }
  }

  function saveState(state) {
    ensureParentDir(statePath)
    writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8')
  }

  /** Make sure every real sink has a config entry (auto-enable on first sight). */
  function ensureOutputEntries(sinks, config) {
    let changed = false
    for (const sink of sinks) {
      if (sink.name === config.masterSink) continue
      if (!config.outputs[sink.name]) {
        config.outputs[sink.name] = { enabled: true, latencyMs: defaultLatencyForSink(sink.name) }
        changed = true
      }
    }
    if (changed) saveConfig(config)
    return config
  }

  function loopbackName(sink) {
    return `ultimate-${sink.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 44)}`
  }

  function spawnForSink(sink, delayMs, masterSink) {
    const pid = spawnLoopback({
      capture: `${masterSink}.monitor`,
      playback: sink,
      delaySec: delayMs / 1000,
      name: loopbackName(sink)
    })
    return { sink, pid, delayMs }
  }

  function killLoopbacks(state) {
    for (const lb of state?.loopbacks ?? []) killPid(lb.pid)
  }

  function startAllLoopbacks(config) {
    const delays = computeDelays(config.outputs)
    return Object.keys(delays).map((sink) => spawnForSink(sink, delays[sink], config.masterSink))
  }

  async function restartLoopbacksIfRunning() {
    const state = loadState()
    if (!state || !state.loopbacks) return false
    killLoopbacks(state)
    await sleep(250)
    const config = loadConfig()
    state.loopbacks = startAllLoopbacks(config)
    saveState(state)
    return true
  }

  async function getStatus() {
    if (!(await pipewireAvailable())) return unsupportedStatus()
    const config = loadConfig()
    const sinks = await listSinks()
    ensureOutputEntries(sinks, config)
    const state = loadState()
    const runningBySink = new Map()
    for (const lb of state?.loopbacks ?? []) {
      if (pidAlive(lb.pid)) runningBySink.set(lb.sink, true)
    }
    const delays = computeDelays(config.outputs)
    return {
      running: runningBySink.size > 0,
      masterSink: config.masterSink,
      masterPresent: sinks.some((s) => s.name === config.masterSink),
      defaultSink: await getDefaultSink(),
      outputs: sinks
        .filter((s) => s.name !== config.masterSink)
        .map((s) => {
          const cfg = config.outputs[s.name] ?? { enabled: false, latencyMs: 0 }
          return {
            name: s.name,
            enabled: Boolean(cfg.enabled),
            latencyMs: Math.max(0, cfg.latencyMs ?? 0),
            compensationMs: s.name in delays ? delays[s.name] : null,
            running: Boolean(runningBySink.get(s.name))
          }
        })
    }
  }

  async function start() {
    if (!(await pipewireAvailable())) return { loopbacks: [] }
    const config = loadConfig()
    let sinks = await listSinks()
    ensureOutputEntries(sinks, config)

    const previous = loadState()
    if (previous) {
      killLoopbacks(previous)
      if (previous.masterModuleIndex != null) {
        try { await unloadModule(previous.masterModuleIndex) } catch { /* already gone */ }
      }
      await sleep(300)
      sinks = await listSinks()
    }

    let masterModuleIndex = null
    if (!sinks.some((s) => s.name === config.masterSink)) {
      masterModuleIndex = await loadNullSink(config.masterSink)
      await sleep(400)
    }

    const loopbacks = startAllLoopbacks(config)
    saveState({
      masterSink: config.masterSink,
      masterModuleIndex,
      previousDefaultSink: previous?.previousDefaultSink ?? (await getDefaultSink()),
      loopbacks
    })
    return { loopbacks }
  }

  async function stop() {
    if (!(await pipewireAvailable())) return
    const state = loadState()
    if (!state) return
    killLoopbacks(state)
    if (state.masterModuleIndex != null) {
      try { await unloadModule(state.masterModuleIndex) } catch { /* already gone */ }
    }
    rmSync(statePath, { force: true })
  }

  async function setEnabled(sink, enabled) {
    if (!(await pipewireAvailable())) return unsupportedStatus()
    const config = loadConfig()
    const current = config.outputs[sink] ?? { enabled: true, latencyMs: defaultLatencyForSink(sink) }
    config.outputs[sink] = { ...current, enabled: Boolean(enabled) }
    saveConfig(config)
    await restartLoopbacksIfRunning()
    return getStatus()
  }

  async function setDelay(sink, ms) {
    if (!(await pipewireAvailable())) return unsupportedStatus()
    const value = Math.round(Number(ms))
    if (!Number.isFinite(value) || value < 0 || value > 5000) {
      throw new Error('Latency must be between 0 and 5000 ms')
    }
    const config = loadConfig()
    const current = config.outputs[sink] ?? { enabled: true, latencyMs: defaultLatencyForSink(sink) }
    config.outputs[sink] = { ...current, latencyMs: value }
    saveConfig(config)
    await restartLoopbacksIfRunning()
    return getStatus()
  }

  async function setDefault(on) {
    if (!(await pipewireAvailable())) {
      return { defaultSink: null, supported: false, unsupportedReason: unsupportedReason() }
    }
    const config = loadConfig()
    if (on) {
      const state = loadState() ?? {}
      state.previousDefaultSink = await getDefaultSink()
      saveState(state)
      await setDefaultSink(config.masterSink)
    } else {
      const state = loadState()
      if (state?.previousDefaultSink) await setDefaultSink(state.previousDefaultSink)
    }
    return { defaultSink: await getDefaultSink() }
  }

  async function doctor() {
    if (!(await pipewireAvailable())) {
      return {
        supported: false,
        unsupportedReason: unsupportedReason(),
        pipewire: 'not available (PipeWire/pactl missing — e.g. ChromeOS/Crostini)',
        sinks: [],
        sources: [],
        defaultSink: null,
        bluetooth: { available: false, powered: false, controller: null }
      }
    }
    const [sinks, sources, defaultSink, bt] = await Promise.all([
      listSinks(),
      listSourcesShort(),
      getDefaultSink(),
      bluetoothStatus()
    ])
    return {
      pipewire: await pipewireVersion(),
      sinks,
      sources,
      defaultSink,
      bluetooth: bt
    }
  }

  return { getStatus, start, stop, setEnabled, setDelay, setDefault, doctor }
}
