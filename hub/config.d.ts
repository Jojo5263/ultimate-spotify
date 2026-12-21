export interface HubOutputConfig {
  enabled?: boolean
  latencyMs?: number
}

export interface SonosDeviceConfigEntry {
  name?: string
  address?: string
  descriptionUrl?: string
  services?: Record<string, unknown>
  enabled?: boolean
}

export interface HubConfig {
  masterSink: string
  outputs: Record<string, HubOutputConfig>
  sonos: Record<string, SonosDeviceConfigEntry>
}

export declare const MASTER_SINK_NAME: string
export declare function defaultConfig(): HubConfig
export declare function defaultLatencyForSink(sinkName: string): number
export declare function loadConfig(configPath: string): HubConfig
export declare function saveConfig(config: HubConfig, configPath: string): void
export declare function computeDelays(outputs: Record<string, HubOutputConfig>): Record<string, number>
