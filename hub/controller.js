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
  MASTER_SINK_NAME,
  computeDelays,
  defaultConfig,
  defaultLatencyForSink
} from './config.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function ensureParentDir(filePath) {
  mkdirSync(dirname(filePath), { recursive: true })
}

export const HUB_UNSUPPORTED_REASON =
  'Der Audio-Hub braucht PipeWire/PulseAudio (pactl, pw-loopback) und ist nur unter Linux verfügbar. ' +
  'Unter Windows/macOS wird Soloist/Spotify direkt ans Standard-Ausgabegerät geroutet – ' +
  'für synchronen Multi-Output-Betrieb wären Drittanbieter-Treiber (z. B. VB-Cable/VoiceMeeter) nötig.'

export function createHubController({ configPath, statePath, platform = process.platform }) {
  if (!configPath || !statePath) {
    throw new Error('createHubController requires { configPath, statePath }')
  }
  // Plattform-Abstraktion: PipeWire (`pactl`/`pw-loopback`) gibt es nur
  // unter Linux. Auf Windows/macOS liefert jeder Aufruf einen ehrlichen
  // „nicht unterstützt“-Status, statt Linux-Binaries auszuführen.
  const supported = platform === 'linux'

  function unsupportedStatus() {
    const config = loadConfig()
    return {
      running: false,
      masterSink: config.masterSink,
      masterPresent: false,
      defaultSink: null,
      outputs: [],
      supported: false,
      unsupportedReason: HUB_UNSUPPORTED_REASON
    }
  }

  function loadConfig() {
    if (!existsSync(configPath)) return defaultConfig()
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
      return {
        masterSink: typeof parsed?.masterSink === 'string' ? parsed.masterSink : MASTER_SINK_NAME,
        outputs: parsed?.outputs && typeof parsed.outputs === 'object' ? parsed.outputs : {}
      }
    } catch {
      return defaultConfig()
    }
  }

  function saveConfig(config) {
    ensureParentDir(configPath)
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8')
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
    if (!supported) return unsupportedStatus()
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
    if (!supported) return { loopbacks: [] }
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
    if (!supported) return
    const state = loadState()
    if (!state) return
    killLoopbacks(state)
    if (state.masterModuleIndex != null) {
      try { await unloadModule(state.masterModuleIndex) } catch { /* already gone */ }
    }
    rmSync(statePath, { force: true })
  }

  async function setEnabled(sink, enabled) {
    if (!supported) return unsupportedStatus()
    const config = loadConfig()
    const current = config.outputs[sink] ?? { enabled: true, latencyMs: defaultLatencyForSink(sink) }
    config.outputs[sink] = { ...current, enabled: Boolean(enabled) }
    saveConfig(config)
    await restartLoopbacksIfRunning()
    return getStatus()
  }

  async function setDelay(sink, ms) {
    if (!supported) return unsupportedStatus()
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
    if (!supported) return { defaultSink: null, supported: false, unsupportedReason: HUB_UNSUPPORTED_REASON }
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
    if (!supported) {
      return {
        supported: false,
        unsupportedReason: HUB_UNSUPPORTED_REASON,
        pipewire: 'not applicable (Linux/PipeWire only)',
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
