export interface SonosServiceInfo {
  type: string
  controlUrl: string
  eventSubUrl: string
  scpdUrl: string
}

export interface SonosDeviceInfo {
  uuid: string
  name: string
  modelName?: string
  address: string
  descriptionUrl: string
  services: Partial<Record<'avTransport' | 'renderingControl' | 'zoneGroupTopology' | 'zoneManagement', SonosServiceInfo>>
}

export interface SonosZoneMember {
  uuid: string
  name: string
  location: string
}

export interface SonosZoneGroup {
  id: string
  name: string
  coordinatorUuid: string
  members: SonosZoneMember[]
}

export declare function escapeXml(value: string): string
export declare function parseSsdpHeaders(text: string): Record<string, string>
export declare function parseDescriptionXml(xml: string, descriptionUrl: string): SonosDeviceInfo
export declare function buildSoapBody(serviceType: string, action: string, args?: Record<string, string | number>): string
export declare function parseSoapResponse(xml: string): Record<string, string>
export declare function parseZoneGroups(xml: string): SonosZoneGroup[]
export declare function pickCoordinator(enabledUuids: string[], groups?: SonosZoneGroup[]): string | null
export declare function chooseHostIp(
  networkInterfacesMap: Record<string, Array<{ address: string; family: string; internal: boolean }> | undefined>,
  targetAddress?: string
): string
export declare function buildStreamMetadata(title: string, uri: string): string

export declare class SonosDevice {
  constructor(info: SonosDeviceInfo, options?: { fetchFn?: typeof fetch; timeoutMs?: number })
  readonly uuid: string
  readonly name: string
  play(): Promise<unknown>
  pause(): Promise<unknown>
  stop(): Promise<unknown>
  getTransportState(): Promise<string | null>
  getVolume(): Promise<number | null>
  setVolume(volume: number): Promise<unknown>
  setStreamUri(uri: string, title?: string): Promise<unknown>
  getZoneGroups(): Promise<SonosZoneGroup[]>
  joinGroup(coordinatorUuid: string): Promise<unknown>
  leaveGroup(): Promise<unknown>
}

export declare function discoverByAddress(
  address: string,
  options?: { fetchFn?: typeof fetch; timeoutMs?: number }
): Promise<SonosDeviceInfo>

export declare function discoverSonosDevices(options?: {
  timeoutMs?: number
  fetchFn?: typeof fetch
  createSocket?: (type: string) => import('node:dgram').Socket
}): Promise<SonosDeviceInfo[]>

export declare const SONOS_PORT: number
