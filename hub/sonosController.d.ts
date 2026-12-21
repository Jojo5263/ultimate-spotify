import type { SonosDeviceInfo } from './sonos.js'

export interface SonosKnownDevice {
  uuid: string
  name: string
  address: string
  enabled: boolean
  volume: number | null
  state: string | null
  groupId: string | null
  isCoordinator: boolean
  coordinatorUuid: string | null
}

export interface SonosGroupInfo {
  id: string
  name: string
  coordinatorUuid: string
  members: string[]
}

export interface SonosStatus {
  supported: boolean
  streamingSupported: boolean
  platform: string
  streamRunning: boolean
  devices: SonosKnownDevice[]
  groups: SonosGroupInfo[]
  lastError: string | null
}

export interface SonosDoctorInfo {
  supported: boolean
  platform: string
  streamingSupported: boolean
  knownDevices: number
  enabledDevices: number
}

export interface SonosController {
  getStatus(): Promise<SonosStatus>
  discover(): Promise<SonosStatus>
  addByAddress(address: string): Promise<SonosStatus>
  setEnabled(uuid: string, enabled: boolean): Promise<SonosStatus>
  setVolume(uuid: string, volume: number): Promise<SonosStatus>
  play(uuid?: string): Promise<SonosStatus>
  pause(uuid?: string): Promise<SonosStatus>
  stop(uuid?: string): Promise<SonosStatus>
  group(): Promise<SonosStatus>
  ungroup(uuid: string): Promise<SonosStatus>
  playStream(url: string, title?: string): Promise<SonosStatus>
  stopStream(): Promise<SonosStatus>
  doctor(): Promise<SonosDoctorInfo>
}

export declare function createSonosController(options: {
  configPath: string
  platform?: string
  fetchFn?: typeof fetch
  timeoutMs?: number
  discoverFn?: () => Promise<SonosDeviceInfo[]>
}): SonosController
