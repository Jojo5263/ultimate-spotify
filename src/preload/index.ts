import { contextBridge, ipcRenderer } from 'electron'
import type {
  BridgeState,
  DisplayInfo,
  HubStatus,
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
  onVisualizerLevels: (cb) => {
    const listener = (_event: unknown, levels: number[]): void => cb(levels)
    ipcRenderer.on('visualizer:levels', listener)
    return () => ipcRenderer.removeListener('visualizer:levels', listener)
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
  quit: () => ipcRenderer.send('app:quit')
}

contextBridge.exposeInMainWorld('partyfy', api)
