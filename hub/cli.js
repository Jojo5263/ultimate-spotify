#!/usr/bin/env node
/**
 * Ultimate Spotify — standalone hub CLI (thin wrapper over hub/controller.js).
 * The Electron app uses the same controller with its userData paths;
 * this CLI stores machine-local files under the XDG directories.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHubController } from './controller.js'

function hubPaths() {
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    return {
      configPath: join(base, 'ultimate-spotify', 'hub.config.json'),
      statePath: join(base, 'ultimate-spotify', '.hub-state.json')
    }
  }
  if (process.platform === 'darwin') {
    const base = join(homedir(), 'Library', 'Application Support', 'ultimate-spotify')
    return {
      configPath: join(base, 'hub.config.json'),
      statePath: join(base, '.hub-state.json')
    }
  }
  const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  return {
    configPath: join(configHome, 'ultimate-spotify', 'hub.config.json'),
    statePath: join(stateHome, 'ultimate-spotify', '.hub-state.json')
  }
}

const hub = createHubController(hubPaths())

function printStatus(status) {
  if (status.supported === false) {
    console.log(`Hub: NOT SUPPORTED on this platform (${process.platform})`)
    console.log(status.unsupportedReason ?? 'Audio hub is Linux/PipeWire only.')
    return
  }
  console.log(status.running ? 'Hub: RUNNING' : 'Hub: stopped')
  console.log(`Master sink: ${status.masterSink}${status.masterPresent ? ' (present)' : ' (absent)'}`)
  console.log(`Default sink: ${status.defaultSink}`)
  console.log('\nOutputs:')
  for (const out of status.outputs) {
    console.log(
      `  ${out.enabled ? '[on] ' : '[off]'} ${out.name}  latency=${out.latencyMs}ms` +
        (out.compensationMs != null ? `  compensation=${out.compensationMs}ms` : '') +
        (out.running ? '  (loopback running)' : '')
    )
  }
}

async function cmdDoctor() {
  const info = await hub.doctor()
  if (info.supported === false) {
    console.log(`Hub: NOT SUPPORTED on this platform (${process.platform})`)
    console.log(info.unsupportedReason ?? 'Audio hub is Linux/PipeWire only.')
    console.log(`PipeWire: ${info.pipewire}`)
    return
  }
  console.log(`PipeWire: ${info.pipewire}`)
  console.log(`\nSinks (${info.sinks.length}):`)
  for (const s of info.sinks) console.log(`  ${s.index}\t${s.name}\t${s.state}`)
  console.log(`\nSources (${info.sources.length}):`)
  for (const s of info.sources) console.log(`  ${s.index}\t${s.name}\t${s.state}`)
  console.log(`\nDefault sink: ${info.defaultSink}`)
  const bt = info.bluetooth
  console.log(
    bt.available
      ? `Bluetooth: controller ${bt.controller ?? '?'}, powered=${bt.powered ? 'yes' : 'no'}`
      : 'Bluetooth: not available (no controller responding — check adapter/rfkill; on the PC BT may only exist on the laptop)'
  )
}

async function main() {
  const [command, arg1, arg2] = process.argv.slice(2)
  switch (command) {
    case 'doctor':
      return cmdDoctor()
    case 'start': {
      const preStatus = await hub.getStatus()
      if (preStatus.supported === false) {
        console.log(`Hub: NOT SUPPORTED on this platform (${process.platform})`)
        console.log(preStatus.unsupportedReason ?? 'Audio hub is Linux/PipeWire only.')
        return
      }
      const { loopbacks } = await hub.start()
      console.log('Master sink ready. Fanned out to:')
      for (const lb of loopbacks) {
        console.log(`  ${lb.sink}  (delay compensation ${lb.delayMs} ms, pid ${lb.pid})`)
      }
      if (loopbacks.length === 0) console.log('  (no outputs enabled — use: hub enable <sink>)')
      return
    }
    case 'stop':
      await hub.stop()
      console.log('Hub stopped.')
      return
    case 'status':
    case 'outputs':
      return printStatus(await hub.getStatus())
    case 'enable':
    case 'disable': {
      if (!arg1) throw new Error(`Usage: hub ${command} <sink-name>`)
      await hub.setEnabled(arg1, command === 'enable')
      console.log(`${command === 'enable' ? 'Enabled' : 'Disabled'} output ${arg1}`)
      return
    }
    case 'delay': {
      const ms = Number(arg2)
      if (!arg1 || !Number.isFinite(ms)) throw new Error('Usage: hub delay <sink-name> <ms 0..5000>')
      await hub.setDelay(arg1, ms)
      console.log(`Set ${arg1} latency to ${Math.round(ms)} ms`)
      return
    }
    case 'default': {
      if (arg1 !== 'on' && arg1 !== 'off') throw new Error('Usage: hub default <on|off>')
      const result = await hub.setDefault(arg1 === 'on')
      console.log(`Default sink is now: ${result.defaultSink}`)
      return
    }
    default:
      console.log(`Ultimate Spotify — audio hub CLI

Usage:
  hub doctor                  System inventory (PipeWire, sinks, sources, Bluetooth)
  hub start                   Start master sink + synced loopbacks to enabled outputs
  hub stop                    Stop loopbacks and remove the master sink
  hub status                  Running state and per-output delays
  hub enable <sink>           Enable an output (auto-restarts loopbacks if running)
  hub disable <sink>          Disable an output
  hub delay <sink> <ms>       Set inherent latency of an output (e.g. Bluetooth ~220)
  hub default <on|off>        Route the system default sink through the hub master

Notes:
- Config/state live in $XDG_CONFIG_HOME/ultimate-spotify/ and
  $XDG_STATE_HOME/ultimate-spotify/ on Linux, under %LOCALAPPDATA%\\ultimate-spotify/
  on Windows (machine-local, gitignored).
- The audio hub is Linux-only: on Windows/macOS every command reports
  NOT SUPPORTED instead of calling pactl/pw-loopback.
- The Electron app uses its userData dir for the same files.`)
  }
}

main().catch((err) => {
  console.error(`ultimate-hub: ${err instanceof Error ? err.message : err}`)
  process.exit(1)
})
