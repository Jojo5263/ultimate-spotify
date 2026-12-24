/**
 * Thin wrappers around pactl / pw-loopback (PipeWire).
 * All external commands go through execFile with argument arrays (no shell).
 */

import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function run(cmd, args, { timeout = 10000 } = {}) {
  const { stdout } = await execFileAsync(cmd, args, { timeout, encoding: 'utf8' })
  return stdout.trim()
}

/** Parse `pactl list sinks short` output (tab separated). Pure. */
export function parseSinksShort(text) {
  const sinks = []
  for (const line of String(text ?? '').split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 2 || !/^\d+$/.test(parts[0])) continue
    sinks.push({
      index: Number(parts[0]),
      name: parts[1],
      driver: parts[2] ?? '',
      state: parts[parts.length - 1] ?? ''
    })
  }
  return sinks
}

export async function listSinks() {
  return parseSinksShort(await run('pactl', ['list', 'sinks', 'short']))
}

export async function listSourcesShort() {
  const text = await run('pactl', ['list', 'sources', 'short'])
  return parseSinksShort(text)
}

/** Create the virtual master sink via module-null-sink. Returns module index. */
export async function loadNullSink(sinkName) {
  const out = await run('pactl', [
    'load-module',
    'module-null-sink',
    `sink_name=${sinkName}`,
    `sink_properties=device.description=${sinkName}`
  ])
  const index = Number(out)
  if (!Number.isFinite(index)) throw new Error(`Unexpected module-null-sink output: ${out}`)
  return index
}

export async function unloadModule(index) {
  await run('pactl', ['unload-module', String(index)])
}

export async function getDefaultSink() {
  try {
    return await run('pactl', ['get-default-sink'])
  } catch {
    return null
  }
}

export async function setDefaultSink(name) {
  await run('pactl', ['set-default-sink', name])
}

/**
 * Argv fuer pw-loopback: capture (Sink-Monitor) -> playback (Sink),
 * mit optionaler zusaetzlicher Verzoegerung in Sekunden (Latenz-Kompensation).
 *
 * Wichtig: Der Capture-Zielknoten ist der Sink selbst, nicht seine
 * PulseAudio-Monitor-Quelle ("<sink>.monitor" existiert als PipeWire-Knoten
 * nicht - die Monitor-Ports haengen am Sink-Knoten). Ohne
 * stream.capture.sink=true findet pw-loopback den Zielknoten nicht und
 * WirePlumber verkabelt den Capture-Stream stattdessen mit der
 * Standard-Quelle (z. B. dem Bluetooth-Mikrofon) - der Loopback spielt
 * dann Stille ab, obwohl er "laeuft".
 */
export function loopbackArgs({ capture, playback, delaySec = 0, name }) {
  const captureNode = String(capture).replace(/\.monitor$/, '')
  const args = [
    '--name', name,
    '--capture', captureNode,
    '--capture-props', '{"stream.capture.sink":true}',
    '--playback', playback
  ]
  if (delaySec > 0) args.push('--delay', delaySec.toFixed(3))
  return args
}

export function spawnLoopback({ capture, playback, delaySec = 0, name }) {
  const args = loopbackArgs({ capture, playback, delaySec, name })
  const child = spawn('pw-loopback', args, { detached: true, stdio: 'ignore' })
  child.unref()
  return child.pid
}

export function killPid(pid) {
  try {
    process.kill(pid, 'SIGTERM')
    return true
  } catch {
    return false
  }
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function pipewireVersion() {
  try {
    return (await run('pw-loopback', ['--version'], { timeout: 4000 })).split('\n')[0]
  } catch {
    return 'unknown'
  }
}

export async function bluetoothStatus(timeoutMs = 4000) {
  try {
    const out = await run('bluetoothctl', ['show'], { timeout: timeoutMs })
    const powered = /Powered:\s*yes/i.test(out)
    const controller = out.match(/Controller\s+(\S+)/)?.[1] ?? null
    return { available: true, powered, controller }
  } catch {
    return { available: false, powered: false, controller: null }
  }
}
