import { contextBridge, ipcRenderer } from 'electron'
import type {
  BridgeState,
  DisplayInfo,
  HubStatus,
  AiGenerateResult,
  AiLinesEvent,
  LyricsQuery,
  LyricsResult,
  PartyfyApi,
  RuntimeFlags,
  Settings,
  VideoInfo,
  VideoQuery,
  WindowMode
} from '../shared/types'

const api: PartyfyApi = {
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
  getLyrics: (query: LyricsQuery) => ipcRenderer.invoke('lyrics:get', query) as Promise<LyricsResult>,
  getVideo: (query: VideoQuery) => ipcRenderer.invoke('video:get', query) as Promise<VideoInfo | null>,
  getVideoKeyStatus: () => ipcRenderer.invoke('video:key-status') as Promise<{ configured: boolean }>,
  setVideoKey: (key: string) => ipcRenderer.invoke('video:set-key', key) as Promise<{ configured: boolean }>,
  getSoloistKeyStatus: () => ipcRenderer.invoke('soloist:key-status') as Promise<{ configured: boolean }>,
  setSoloistKey: (key: string) => ipcRenderer.invoke('soloist:set-key', key) as Promise<{ configured: boolean }>,
  restartSoloist: () =>
    ipcRenderer.invoke('soloist:restart') as Promise<{ ok: boolean; error?: string }>,
  getGeminiKeyStatus: () => ipcRenderer.invoke('gemini:key-status') as Promise<{ configured: boolean }>,
  setGeminiKey: (key: string) => ipcRenderer.invoke('gemini:set-key', key) as Promise<{ configured: boolean }>,
  generateAiLyrics: (query: LyricsQuery) =>
    ipcRenderer.invoke('lyrics:ai-generate', query) as Promise<AiGenerateResult>,
  startAiTranscription: (payload: {
    query: LyricsQuery
    mode: 'transcribe' | 'align'
    plainLines?: string[]
  }) => ipcRenderer.invoke('lyrics:ai-transcribe-start', payload) as Promise<{ ok: boolean; error?: string }>,
  stopAiTranscription: () => ipcRenderer.invoke('lyrics:ai-transcribe-stop') as Promise<void>,
  onAiLines: (cb) => {
    const listener = (_event: unknown, payload: AiLinesEvent): void => cb(payload)
    ipcRenderer.on('ai:lines', listener)
    return () => ipcRenderer.removeListener('ai:lines', listener)
  },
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
  quit: () => ipcRenderer.send('app:quit')
}

contextBridge.exposeInMainWorld('partyfy', api)
