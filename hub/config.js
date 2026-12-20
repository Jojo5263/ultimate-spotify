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
    outputs: {}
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
      outputs: {
        ...fallback.outputs,
        ...parsed.outputs
      }
    }
  } catch (err) {
    console.error('Failed to load config:', err)
    return fallback
  }
}
