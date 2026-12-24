import { contextBridge, ipcRenderer } from 'electron'
import type {
  BridgeState,
  DisplayInfo,
  HubStatus,
  SonosStatus,
  LyricsQuery,
  LyricsResult,
  PartyfyApi,
  RuntimeFlags,
  Settings,
  WindowMode
} from '../shared/types'

const api: PartyfyApi = {
  platform: process.platform,
  getState: () => ipcRenderer.invoke('state:get') as Promise<BridgeState>,
  getFlags: () => ipcRenderer.invoke('flags:get') as Promise<RuntimeFlags>,
  onState: (cb) => {
    const listener = (_event: unknown, state: BridgeState): void => cb(state)
    ipcRenderer.on('state:update', listener)
    return () => ipcRenderer.removeListener('state:update', listener)
  },
  getSettings: () => ipcRenderer.invoke('settings:get') as Promise<Settings>,
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch) as Promise<Settings>,
  onSettings: (cb) => {
    const listener = (_event: unknown, settings: Settings): void => cb(settings)
    ipcRenderer.on('settings:changed', listener)
    return () => ipcRenderer.removeListener('settings:changed', listener)
  },
  getDisplays: () => ipcRenderer.invoke('displays:list') as Promise<DisplayInfo[]>,
  setWindowMode: (mode: WindowMode) => ipcRenderer.invoke('window:set-mode', mode) as Promise<void>,
  toggleFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen') as Promise<boolean>,
  getLyrics: (query, options) =>
    ipcRenderer.invoke('lyrics:get', query, options) as Promise<LyricsResult>,
  getLyricsCandidates: (query) =>
    ipcRenderer.invoke('lyrics:candidates', query) as Promise<import('../shared/types').LyricsCandidatesResult>,
  pinLyricsCandidate: (trackId, candidate) =>
    ipcRenderer.invoke('lyrics:pin', trackId, candidate) as Promise<LyricsResult>,
  clearPinnedLyrics: (trackId) => ipcRenderer.invoke('lyrics:clear-pin', trackId) as Promise<boolean>,
  getLyricsOffsetMs: (trackId) => ipcRenderer.invoke('lyrics:get-offset', trackId) as Promise<number>,
  setLyricsOffsetMs: (trackId, offsetMs) =>
    ipcRenderer.invoke('lyrics:set-offset', trackId, offsetMs) as Promise<number>,
  getSoloistKeyStatus: () =>
    ipcRenderer.invoke('soloist:key-status') as Promise<{ configured: boolean; path: string }>,
  setSoloistKey: (key: string) =>
    ipcRenderer.invoke('soloist:set-key', key) as Promise<{ configured: boolean; path: string }>,
  restartSoloist: () =>
    ipcRenderer.invoke('soloist:restart') as Promise<{ ok: boolean; error?: string }>,
  getHubStatus: () => ipcRenderer.invoke('hub:status') as Promise<HubStatus>,
  hubStart: () => ipcRenderer.invoke('hub:start') as Promise<HubStatus>,
  hubStop: () => ipcRenderer.invoke('hub:stop') as Promise<HubStatus>,
  hubSetEnabled: (sink: string, enabled: boolean) =>
    ipcRenderer.invoke('hub:set-enabled', sink, enabled) as Promise<HubStatus>,
  hubSetDelay: (sink: string, ms: number) => ipcRenderer.invoke('hub:set-delay', sink, ms) as Promise<HubStatus>,
  hubSetDefault: (on: boolean) => ipcRenderer.invoke('hub:set-default', on) as Promise<HubStatus>,
  onHubChanged: (cb) => {
    const listener = (_event: unknown, status: HubStatus): void => cb(status)
    ipcRenderer.on('hub:changed', listener)
    return () => ipcRenderer.removeListener('hub:changed', listener)
  },
  getSonosStatus: () => ipcRenderer.invoke('sonos:status') as Promise<SonosStatus>,
  sonosDiscover: () => ipcRenderer.invoke('sonos:discover') as Promise<SonosStatus>,
  sonosAdd: (address: string) => ipcRenderer.invoke('sonos:add', address) as Promise<SonosStatus>,
  sonosSetEnabled: (uuid: string, enabled: boolean) =>
    ipcRenderer.invoke('sonos:set-enabled', uuid, enabled) as Promise<SonosStatus>,
  sonosSetVolume: (uuid: string, volume: number) =>
    ipcRenderer.invoke('sonos:set-volume', uuid, volume) as Promise<SonosStatus>,
  sonosPlay: (uuid?: string) => ipcRenderer.invoke('sonos:play', uuid) as Promise<SonosStatus>,
  sonosPause: (uuid?: string) => ipcRenderer.invoke('sonos:pause', uuid) as Promise<SonosStatus>,
  sonosStop: (uuid?: string) => ipcRenderer.invoke('sonos:stop', uuid) as Promise<SonosStatus>,
  sonosGroup: () => ipcRenderer.invoke('sonos:group') as Promise<SonosStatus>,
  sonosUngroup: (uuid: string) => ipcRenderer.invoke('sonos:ungroup', uuid) as Promise<SonosStatus>,
  sonosStreamStart: () => ipcRenderer.invoke('sonos:stream-start') as Promise<SonosStatus>,
  sonosStreamStop: () => ipcRenderer.invoke('sonos:stream-stop') as Promise<SonosStatus>,
  onSonosChanged: (cb) => {
    const listener = (_event: unknown, status: SonosStatus): void => cb(status)
    ipcRenderer.on('sonos:changed', listener)
    return () => ipcRenderer.removeListener('sonos:changed', listener)
  },
  sendVisualizerPcm: (data) => ipcRenderer.send('visualizer:pcm', data),
  onVisualizerFrame: (cb) => {
    const listener = (_event: unknown, frame: import('../shared/types').VisualizerFrame): void => cb(frame)
    ipcRenderer.on('visualizer:frame', listener)
    return () => ipcRenderer.removeListener('visualizer:frame', listener)
  },
  skipNext: () => ipcRenderer.invoke('skip:next') as Promise<import('../shared/types').SkipResult>,
  skipHost: () => ipcRenderer.invoke('skip:host') as Promise<import('../shared/types').SkipResult>,
  hostUnlock: (pin) => ipcRenderer.invoke('host:unlock', pin) as Promise<{ ok: boolean }>,
  hostSetPin: (pin) => ipcRenderer.invoke('host:set-pin', pin) as Promise<{ ok: boolean }>,
  getHostStatus: () =>
    ipcRenderer.invoke('host:status') as Promise<{ hasPin: boolean; unlocked: boolean }>,
  quit: () => ipcRenderer.send('app:quit'),
  openHostWindow: () => ipcRenderer.invoke('host-window:open') as Promise<{ ok: boolean }>,
  closeHostWindow: () => ipcRenderer.invoke('host-window:close') as Promise<void>,
  minimizeHostWindow: () => ipcRenderer.invoke('host-window:minimize') as Promise<void>,
  getHostSnapshot: () =>
    ipcRenderer.invoke('host:snapshot-get') as Promise<
      import('../shared/types').HostSnapshot
    >,
  onHostSnapshot: (cb) => {
    const listener = (_event: unknown, snapshot: import('../shared/types').HostSnapshot): void => cb(snapshot)
    ipcRenderer.on('host:snapshot', listener)
    return () => ipcRenderer.removeListener('host:snapshot', listener)
  },
  sendHostCommand: (cmd) =>
    ipcRenderer.invoke('host:command', cmd) as Promise<
      import('../shared/types').HostCommandResult
    >,
  reportDisplayState: (state) => ipcRenderer.send('display:state', state),
  reportDisplayTelemetry: (report) => ipcRenderer.send('display:telemetry', report),
  onHostCommand: (cb) => {
    const listener = (_event: unknown, cmd: import('../shared/types').HostCommand): void => cb(cmd)
    ipcRenderer.on('host:command-to-display', listener)
    return () => ipcRenderer.removeListener('host:command-to-display', listener)
  },
  onHostBanner: (cb) => {
    const listener = (_event: unknown, banner: import('../shared/types').HostBanner | null): void => cb(banner)
    ipcRenderer.on('host:banner', listener)
    return () => ipcRenderer.removeListener('host:banner', listener)
  }
}

contextBridge.exposeInMainWorld('partyfy', api)
