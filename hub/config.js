/**
 * Machine-local hub configuration (gitignored).
 * Device names and delays differ per machine (PC vs. laptop), so they
 * deliberately live outside of version control. Callers inject explicit
 * file paths (Electron app: userData dir; CLI: XDG directories).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const MASTER_SINK_NAME = 'UltimateMaster'

export function defaultConfig() {
  return {
    masterSink: MASTER_SINK_NAME,
    outputs: {},
    // Sonos-Geräte je UDN (UUID ohne "uuid:"-Prefix): {name, address,
    // descriptionUrl, services, enabled}. Machine-local wie der Rest.
    sonos: {}
  }
}

/** Rough inherent latency guess for a sink that has never been calibrated. */
export function defaultLatencyForSink(sinkName) {
  if (/bluez/i.test(sinkName)) return 220
  return 0
}

export function loadConfig(configPath) {
  const fallback = defaultConfig()
  if (!configPath || !existsSync(configPath)) return fallback
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    return {
      masterSink: typeof parsed?.masterSink === 'string' ? parsed.masterSink : fallback.masterSink,
      outputs: parsed?.outputs && typeof parsed.outputs === 'object' ? parsed.outputs : {},
      sonos: parsed?.sonos && typeof parsed.sonos === 'object' ? parsed.sonos : {}
    }
  } catch {
    return fallback
  }
}

export function saveConfig(config, configPath) {
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8')
}

/**
 * Delay compensation per output: every enabled output is delayed so that all
 * of them line up with the slowest (highest inherent latency) output.
 * Returns { <sink>: compensationMs } for enabled outputs only.
 */
export function computeDelays(outputs) {
  const enabled = Object.entries(outputs ?? {}).filter(([, cfg]) => cfg?.enabled)
  if (enabled.length === 0) return {}
  const maxLatency = Math.max(...enabled.map(([, cfg]) => Math.max(0, cfg?.latencyMs ?? 0)))
  const result = {}
  for (const [sink, cfg] of enabled) {
    result[sink] = maxLatency - Math.max(0, cfg?.latencyMs ?? 0)
  }
  return result
}
