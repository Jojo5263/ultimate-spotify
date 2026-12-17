#!/usr/bin/env node
/**
 * Ultimate Spotify — multimedia hub controller (Phase 1: routing core).
 *
 * One source (default sink "UltimateMaster") is fanned out to every enabled
 * output via pw-loopback processes. Slower outputs (Bluetooth) set the pace:
 * faster outputs are delayed by the difference, so everything plays in sync.
 *
 * Machine-local state (hub.config.json, .hub-state.json) is gitignored.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import {
  STATE_PATH,
  computeDelays,
  defaultLatencyForSink,
  loadConfig,
  saveConfig
} from './config.js'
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function loadState() {
  if (!existsSync(STATE_PATH)) return null
  try {
    return JSON.parse(readFileSync(STATE_PATH, 'utf8'))
  } catch {
    return null
  }
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf8')
}

function loopbackName(sink) {
  return `ultimate-${sink.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 44)}`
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

/** (Re)spawn loopbacks for all enabled outputs; returns loopback list. */
function startAllLoopbacks(config, masterSink) {
  const delays = computeDelays(config.outputs)
  const loopbacks = []
  for (const sink of Object.keys(delays)) {
    loopbacks.push(spawnForSink(sink, delays[sink], masterSink))
  }
  return loopbacks
}

async function cmdStart() {
  const config = loadConfig()
  let sinks = await listSinks()
  ensureOutputEntries(sinks, config)

  // Stop a previously running instance first (clean restart).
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

  const loopbacks = startAllLoopbacks(config, config.masterSink)
  const state = {
    masterSink: config.masterSink,
    masterModuleIndex,
    previousDefaultSink: previous?.previousDefaultSink ?? (await getDefaultSink()),
    loopbacks
  }
  saveState(state)

  console.log(`Master sink "${config.masterSink}" ready. Playback to it (e.g. as default sink) is fanned out to:`)
  for (const lb of loopbacks) {
    console.log(`  ${lb.sink}  (delay compensation ${lb.delayMs} ms, pid ${lb.pid})`)
  }
  if (loopbacks.length === 0) console.log('  (no outputs enabled — use: hub enable <sink>)')
}

async function cmdStop() {
  const state = loadState()
  if (!state) {
    console.log('Hub is not running (no state file).')
    return
  }
  killLoopbacks(state)
  if (state.masterModuleIndex != null) {
    try { await unloadModule(state.masterModuleIndex) } catch { /* already gone */ }
  }
  rmSync(STATE_PATH, { force: true })
  console.log('Hub stopped.')
}

async function restartLoopbacksIfRunning() {
  const state = loadState()
  if (!state || !state.loopbacks) return false
  killLoopbacks(state)
  await sleep(250)
  const config = loadConfig()
  state.loopbacks = startAllLoopbacks(config, config.masterSink)
  saveState(state)
  return true
}

async function cmdStatus() {
  const config = loadConfig()
  const sinks = await listSinks()
  ensureOutputEntries(sinks, config)
  const state = loadState()
  const running = Boolean(state?.loopbacks?.length) && state.loopbacks.some((lb) => pidAlive(lb.pid))
  console.log(running ? 'Hub: RUNNING' : 'Hub: stopped')
  console.log(`Master sink: ${config.masterSink}${sinks.some((s) => s.name === config.masterSink) ? ' (present)' : ' (absent)'}`)
  console.log(`Default sink: ${await getDefaultSink()}`)
  const delays = computeDelays(config.outputs)
  console.log('\nOutputs:')
  for (const sink of sinks) {
    if (sink.name === config.masterSink) continue
    const cfg = config.outputs[sink.name]
    const comp = delays[sink.name]
    console.log(
      `  ${cfg?.enabled ? '[on] ' : '[off]'} ${sink.name}  latency=${cfg?.latencyMs ?? 0}ms` +
        (comp != null ? `  compensation=${comp}ms` : '')
    )
  }
}

async function cmdDoctor() {
  console.log(`PipeWire: ${await pipewireVersion()}`)
  const sinks = await listSinks()
  const sources = await listSourcesShort()
  console.log(`\nSinks (${sinks.length}):`)
  for (const s of sinks) console.log(`  ${s.index}\t${s.name}\t${s.state}`)
  console.log(`\nSources (${sources.length}):`)
  for (const s of sources) console.log(`  ${s.index}\t${s.name}\t${s.state}`)
  console.log(`\nDefault sink: ${await getDefaultSink()}`)
  const bt = await bluetoothStatus()
  console.log(
    bt.available
      ? `Bluetooth: controller ${bt.controller ?? '?'}, powered=${bt.powered ? 'yes' : 'no'}`
      : 'Bluetooth: not available (no controller responding — check adapter/rfkill; on this machine BT may only exist on the laptop)'
  )
}

function mutateOutput(sink, patch) {
  const config = loadConfig()
  const current = config.outputs[sink] ?? { enabled: true, latencyMs: defaultLatencyForSink(sink) }
  config.outputs[sink] = { ...current, ...patch }
  saveConfig(config)
}

async function cmdSetEnabled(sink, enabled) {
  if (!sink) throw new Error('Usage: hub enable|disable <sink-name>')
  mutateOutput(sink, { enabled })
  console.log(`${enabled ? 'Enabled' : 'Disabled'} output ${sink}`)
  if (await restartLoopbacksIfRunning()) console.log('Loopbacks restarted.')
}

async function cmdSetDelay(sink, msRaw) {
  const ms = Number(msRaw)
  if (!sink || !Number.isFinite(ms) || ms < 0 || ms > 5000) {
    throw new Error('Usage: hub delay <sink-name> <ms 0..5000>')
  }
  mutateOutput(sink, { latencyMs: Math.round(ms) })
  console.log(`Set ${sink} latency to ${Math.round(ms)} ms`)
  if (await restartLoopbacksIfRunning()) console.log('Loopbacks restarted.')
}

async function cmdDefault(on) {
  const config = loadConfig()
  if (on === 'on') {
    const state = loadState() ?? {}
    state.previousDefaultSink = await getDefaultSink()
    saveState(state)
    await setDefaultSink(config.masterSink)
    console.log(`Default sink -> ${config.masterSink} (previous: ${state.previousDefaultSink})`)
  } else if (on === 'off') {
    const state = loadState()
    const restore = state?.previousDefaultSink
    if (restore) {
      await setDefaultSink(restore)
      console.log(`Default sink restored -> ${restore}`)
    } else {
      console.log('No previous default sink stored; nothing restored.')
    }
  } else {
    throw new Error('Usage: hub default <on|off>')
  }
}

function printHelp() {
  console.log(`Ultimate Spotify — multimedia hub (routing core)

Usage:
  hub doctor                  System inventory (PipeWire, sinks, sources, Bluetooth)
  hub start                   Start master sink + synced loopbacks to enabled outputs
  hub stop                    Stop loopbacks and remove the master sink
  hub status                  Running state and per-output delays
  hub outputs                 Same as status (alias)
  hub enable <sink>           Enable an output (auto-restarts loopbacks if running)
  hub disable <sink>          Disable an output
  hub delay <sink> <ms>       Set inherent latency of an output (e.g. Bluetooth ~220)
  hub default <on|off>        Route the system default sink through the hub master

Notes:
- Config (hub.config.json) and state (.hub-state.json) are machine-local and gitignored.
- Delay compensation: the slowest enabled output sets the pace; all others are
  delayed by the difference so every speaker plays in sync.`)
}

async function main() {
  const [command, arg1, arg2] = process.argv.slice(2)
  switch (command) {
    case 'doctor': return cmdDoctor()
    case 'start': return cmdStart()
    case 'stop': return cmdStop()
    case 'status':
    case 'outputs': return cmdStatus()
    case 'enable': return cmdSetEnabled(arg1, true)
    case 'disable': return cmdSetEnabled(arg1, false)
    case 'delay': return cmdSetDelay(arg1, arg2)
    case 'default': return cmdDefault(arg1)
    default: return printHelp()
  }
}

main().catch((err) => {
  console.error(`ultimate-hub: ${err instanceof Error ? err.message : err}`)
  process.exit(1)
})
