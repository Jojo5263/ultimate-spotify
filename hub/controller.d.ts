export interface HubOutputInfo {
  name: string
  enabled: boolean
  latencyMs: number
  compensationMs: number | null
  running: boolean
}

export interface HubStatus {
  running: boolean
  masterSink: string
  masterPresent: boolean
  defaultSink: string | null
  outputs: HubOutputInfo[]
  /** false auf Nicht-Linux-Plattformen (kein PipeWire) – dann ist `unsupportedReason` gesetzt. */
  supported?: boolean
  unsupportedReason?: string
}

export interface HubLoopbackInfo {
  sink: string
  pid: number
  delayMs: number
}

export interface HubSinkInfo {
  index: number
  name: string
  driver: string
  state: string
}

export interface HubDoctorInfo {
  supported?: boolean
  unsupportedReason?: string
  pipewire: string
  sinks: HubSinkInfo[]
  sources: HubSinkInfo[]
  defaultSink: string | null
  bluetooth: { available: boolean; powered: boolean; controller: string | null }
}

export interface HubController {
  getStatus(): Promise<HubStatus>
  start(): Promise<{ loopbacks: HubLoopbackInfo[] }>
  stop(): Promise<void>
  setEnabled(sink: string, enabled: boolean): Promise<HubStatus>
  setDelay(sink: string, ms: number): Promise<HubStatus>
  setDefault(on: boolean): Promise<{ defaultSink: string | null }>
  doctor(): Promise<HubDoctorInfo>
}

export declare function createHubController(options: {
  configPath: string
  statePath: string
  /** Default: `process.platform`. Nicht-Linux → alle Methoden sind No-ops mit `supported: false`. */
  platform?: string
}): HubController

export declare const HUB_UNSUPPORTED_REASON: string
export declare const HUB_NO_PIPEWIRE_REASON: string
