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
}): HubController
