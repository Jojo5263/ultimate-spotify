export type HubStatus = {
  running: boolean
  masterSink: string
  masterPresent: boolean
  defaultSink: string | null
  outputs: HubOutputInfo[]
}

export type HubOutputInfo = {
  name: string
  enabled: boolean
  latencyMs: number
  compensationMs: number | null
  running: boolean
}
