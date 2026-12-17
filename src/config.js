/**
 * Machine-local hub configuration (hub.config.json, gitignored).
 * Device names and delays differ per machine (PC vs. laptop), so they
 * deliberately live outside of version control.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
export const CONFIG_PATH = join(REPO_ROOT, 'hub.config.json')
export const STATE_PATH = join(REPO_ROOT, '.hub-state.json')

export const MASTER_SINK_NAME = 'UltimateMaster'

/**
 * Per-output configuration:
 * {
 *   "<pactl sink name>": { enabled: boolean, latencyMs: number }
 * }
 * latencyMs = measured/estimated inherent output latency (Bluetooth ~150-300ms).
 */
export function defaultConfig() {
  return {
    masterSink: MASTER_SINK_NAME,
    outputs: {}
  }
}

/** Rough inherent latency guess for a sink that has never been calibrated. */
export function defaultLatencyForSink(sinkName) {
  if (/bluez/i.test(sinkName)) return 220
  return 0
}

export function loadConfig(configPath = CONFIG_PATH) {
  const fallback = defaultConfig()
  if (!existsSync(configPath)) return fallback
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    return {
      masterSink: typeof parsed?.masterSink === 'string' ? parsed.masterSink : fallback.masterSink,
      outputs: parsed?.outputs && typeof parsed.outputs === 'object' ? parsed.outputs : {}
    }
  } catch {
    return fallback
  }
}

export function saveConfig(config, configPath = CONFIG_PATH) {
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
