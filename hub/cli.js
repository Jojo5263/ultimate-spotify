#!/usr/bin/env node
/**
 * Ultimate Spotify — standalone hub CLI (thin wrapper over hub/controller.js).
 * The Electron app uses the same controller with its userData paths;
 * this CLI stores machine-local files under the XDG directories.
 */

import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { createHubController } from './controller.js'
import { createSonosController } from './sonosController.js'
import { SonosStreamService } from './sonosStream.js'
import { chooseHostIp } from './sonos.js'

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

const hubPathSet = hubPaths()
const hub = createHubController(hubPathSet)
const sonos = createSonosController({ configPath: hubPathSet.configPath })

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

function printSonosDoctor(info) {
  console.log(
    `\nSonos: ${info.knownDevices} known, ${info.enabledDevices} enabled ` +
      `(control: all platforms, hub-master stream: ${info.streamingSupported ? 'available (Linux/PipeWire)' : 'Linux only'})`
  )
}

async function cmdDoctor() {
  const info = await hub.doctor()
  if (info.supported === false) {
    console.log(`Hub: NOT SUPPORTED on this platform (${process.platform})`)
    console.log(info.unsupportedReason ?? 'Audio hub is Linux/PipeWire only.')
    console.log(`PipeWire: ${info.pipewire}`)
    printSonosDoctor(await sonos.doctor())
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
  printSonosDoctor(await sonos.doctor())
}

function printSonosStatus(status) {
  console.log(`Sonos stream (hub master): ${status.streamingSupported ? 'supported (Linux)' : 'Linux only'}; devices: ${status.devices.length}`)
  for (const d of status.devices) {
    const group = d.isCoordinator ? 'coordinator' : d.groupId ? 'follower' : 'standalone'
    console.log(
      `  ${d.enabled ? '[on] ' : '[off]'} ${d.name} (${d.address}) uuid=${d.uuid} ` +
        `volume=${d.volume ?? '?'} state=${d.state ?? '?'} group=${group}`
    )
  }
  if (status.devices.length === 0) {
    console.log('  (none known — try: hub sonos discover, or hub sonos add <ip>)')
  }
}

async function resolveSonosDevice(arg) {
  const status = await sonos.getStatus()
  const device =
    status.devices.find((d) => d.uuid === arg || d.uuid.startsWith(String(arg)) || d.name === arg) ?? null
  if (!device) throw new Error(`Sonos device not found: ${arg} (known: ${status.devices.map((d) => d.name).join(', ') || 'none'})`)
  return device
}

async function cmdSonos(sub, arg2, arg3) {
  switch (sub) {
    case 'discover':
      printSonosStatus(await sonos.discover())
      return
    case 'status':
      printSonosStatus(await sonos.getStatus())
      return
    case 'add': {
      if (!arg2) throw new Error('Usage: hub sonos add <ip>')
      printSonosStatus(await sonos.addByAddress(arg2))
      return
    }
    case 'enable':
    case 'disable': {
      if (!arg2) throw new Error(`Usage: hub sonos ${sub} <device>`)
      const device = await resolveSonosDevice(arg2)
      printSonosStatus(await sonos.setEnabled(device.uuid, sub === 'enable'))
      return
    }
    case 'volume': {
      if (!arg2 || arg3 === undefined) throw new Error('Usage: hub sonos volume <device> <0..100>')
      const device = await resolveSonosDevice(arg2)
      printSonosStatus(await sonos.setVolume(device.uuid, Number(arg3)))
      return
    }
    case 'play':
    case 'pause':
    case 'stop': {
      const uuid = arg2 ? (await resolveSonosDevice(arg2)).uuid : undefined
      printSonosStatus(await sonos[sub](uuid))
      return
    }
    case 'group':
      printSonosStatus(await sonos.group())
      return
    case 'ungroup': {
      if (!arg2) throw new Error('Usage: hub sonos ungroup <device>')
      const device = await resolveSonosDevice(arg2)
      printSonosStatus(await sonos.ungroup(device.uuid))
      return
    }
    case 'stream-start': {
      const doctor = await sonos.doctor()
      if (!doctor.streamingSupported) {
        console.log('Sonos hub-master stream needs Linux/PipeWire (control commands work everywhere).')
        return
      }
      const before = await sonos.getStatus()
      const enabled = before.devices.filter((d) => d.enabled)
      if (!enabled.length) throw new Error('No enabled Sonos devices — use: hub sonos enable <device>')
      const streamer = new SonosStreamService()
      await streamer.start()
      const hostIp = chooseHostIp(networkInterfaces(), enabled[0].address)
      const url = streamer.urlFor(hostIp)
      await sonos.playStream(url, 'Ultimate Spotify (Hub-Master)')
      console.log(`Sonos stream playing on the group (${url}). Ctrl-C to stop.`)
      await new Promise((resolve) => {
        const done = () => resolve()
        process.once('SIGINT', done)
        process.once('SIGTERM', done)
      })
      try {
        await sonos.stopStream()
      } catch {
        /* device may be gone */
      }
      await streamer.stop()
      console.log('Sonos stream stopped.')
      return
    }
    case 'stream-stop':
      printSonosStatus(await sonos.stopStream())
      return
    default:
      console.log(`Usage: hub sonos <discover|status|add <ip>|enable|disable <device>|volume <device> <0..100>|play|pause|stop [device]|group|ungroup <device>|stream-start|stream-stop>`)
  }
}

async function main() {
  const [command, arg1, arg2, arg3] = process.argv.slice(2)
  switch (command) {
    case 'doctor':
      return cmdDoctor()
    case 'sonos':
      return cmdSonos(arg1, arg2, arg3)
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
  hub sonos discover          Find Sonos speakers on the LAN (SSDP/UPnP)
  hub sonos status            Known Sonos devices, volumes, groups
  hub sonos add <ip>          Add a speaker by IP (when discovery is blocked)
  hub sonos enable|disable <device>
  hub sonos volume <device> <0..100>
  hub sonos play|pause|stop [device]
  hub sonos group             Link all enabled speakers into one group
  hub sonos ungroup <device>
  hub sonos stream-start      Play the hub-master audio on the Sonos group (Linux; Ctrl-C stops)
  hub sonos stream-stop       Stop playback on the group coordinator

Notes:
- Config/state live in $XDG_CONFIG_HOME/ultimate-spotify/ and
  $XDG_STATE_HOME/ultimate-spotify/ on Linux, under %LOCALAPPDATA%\\ultimate-spotify/
  on Windows (machine-local, gitignored).
- The PipeWire audio hub is Linux-only: on Windows/macOS hub commands
  report NOT SUPPORTED instead of calling pactl/pw-loopback. Sonos
  control (hub sonos …) works on every platform; only streaming the
  hub master into Sonos needs Linux/PipeWire.
- The Electron app uses its userData dir for the same files.`)
  }
}

main().catch((err) => {
  console.error(`ultimate-hub: ${err instanceof Error ? err.message : err}`)
  process.exit(1)
})
