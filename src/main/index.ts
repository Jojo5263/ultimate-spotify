import { app, BrowserWindow, ipcMain, powerSaveBlocker, screen, Menu } from 'electron'
import { dirname, join } from 'path'
import { homedir } from 'os'
import { execFile } from 'child_process'
import { createServer, type Server as HttpServer } from 'http'
import { readFile } from 'fs/promises'
import { promisify } from 'util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'

const execFileAsync = promisify(execFile)
import { createHubController, type HubController } from '../../hub/controller.js'
import { SoloistBridge } from './soloist'
import { getLyrics } from './lyrics'
import { configureVideo, hasYouTubeApiKey, searchVideo, setYouTubeApiKey } from './video'
import {
  configureGemini,
  generateLyrics,
  hasGeminiKey,
  setGeminiKey
} from './gemini'
import { startTranscription, stopTranscription } from './transcription'
import type { BridgeState, DisplayInfo, HubStatus, LyricsQuery, Settings, VideoQuery, WindowMode } from '../shared/types'

const DEFAULT_SETTINGS: Settings = {
  soloistUrl: 'ws://127.0.0.1:9090',
  jamUrl: '',
  tickerText: '',
  demo: false,
  displayId: null,
  blur: 48,
  lyricOffsetMs: 0,
  karaokeMode: 'precise',
  videoEnabled: true,
  geminiEnabled: true
}

const argv = process.argv.slice(1)
function flagValue(name: string): string | undefined {
  const prefix = `--${name}=`
  const hit = argv.find((a) => a.startsWith(prefix))
  if (hit) return hit.slice(prefix.length)
  const idx = argv.indexOf(`--${name}`)
  if (idx >= 0 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1]
  return undefined
}
const hasFlag = (name: string): boolean => argv.includes(`--${name}`)

const screenshotPath = flagValue('screenshot')
const screenshotDelay = Number(flagValue('screenshot-delay') ?? 3500)
const windowed = hasFlag('windowed') || Boolean(screenshotPath)
const cliDemo = hasFlag('demo')
const cliDisplayIndex = flagValue('display') !== undefined ? Number(flagValue('display')) : null

let settings: Settings = { ...DEFAULT_SETTINGS }
let mainWindow: BrowserWindow | null = null
let bridge: SoloistBridge | null = null
let hub: HubController | null = null
let wakeLockId: number | null = null
let rendererServer: HttpServer | null = null
let rendererServerUrl: string | null = null
const runtimeOverrides: Partial<Settings> = {}

function settingsFile(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function loadSettings(): void {
  let stored: Partial<Settings> = {}
  try {
    if (existsSync(settingsFile())) {
      stored = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<Settings>
    }
  } catch {
    stored = {}
  }
  settings = { ...DEFAULT_SETTINGS, ...stored }

  if (cliDemo) runtimeOverrides.demo = true
  const jam = flagValue('jam')
  if (jam !== undefined) runtimeOverrides.jamUrl = jam
  const soloist = flagValue('soloist')
  if (soloist !== undefined) runtimeOverrides.soloistUrl = soloist

  Object.assign(settings, runtimeOverrides)
}

function effectiveSettings(): Settings {
  return { ...settings, ...runtimeOverrides }
}

function saveSettings(): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const persisted: Settings = { ...settings }
    // never persist runtime overrides coming from CLI flags
    for (const key of Object.keys(runtimeOverrides) as (keyof Settings)[]) {
      const stored = readStoredSettings()
      ;(persisted as any)[key] = (stored as any)[key] ?? DEFAULT_SETTINGS[key]
    }
    writeFileSync(settingsFile(), JSON.stringify(persisted, null, 2), 'utf8')
  } catch (err) {
    console.error('[partyfy] failed to save settings', err)
  }
}

function readStoredSettings(): Partial<Settings> {
  try {
    if (existsSync(settingsFile())) {
      return JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<Settings>
    }
  } catch {
    // ignore
  }
  return {}
}

function listDisplays(): DisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map((d, index) => ({
    id: d.id,
    label: `Display ${index + 1} · ${d.size.width}×${d.size.height}${d.id === primaryId ? ' (Haupt)' : ''}`,
    width: d.size.width,
    height: d.size.height,
    x: d.bounds.x,
    y: d.bounds.y,
    primary: d.id === primaryId,
    scaleFactor: d.scaleFactor
  }))
}

function resolveTargetDisplay(): Electron.Display {
  const displays = screen.getAllDisplays()
  if (cliDisplayIndex !== null && Number.isFinite(cliDisplayIndex) && displays[cliDisplayIndex]) {
    return displays[cliDisplayIndex]
  }
  const current = effectiveSettings()
  if (current.displayId !== null) {
    const found = displays.find((d) => d.id === current.displayId)
    if (found) return found
  }
  return screen.getPrimaryDisplay()
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4'
}

/**
 * Dient den Renderer-Dateien über http://127.0.0.1:<port> aus. YouTube-Embeds
 * (Musikvideos) verweigern file://-Dokumenten den Player (Fehler 152/153);
 * mit einer echten http-Origin funktionieren sie wie im Browser.
 */
async function startRendererServer(rendererDir: string): Promise<string> {
  const root = rendererDir
  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        let pathname = decodeURIComponent(url.pathname)
        if (pathname === '/') pathname = '/index.html'
        const filePath = join(root, pathname)
        if (!filePath.startsWith(root)) {
          res.writeHead(403).end('Forbidden')
          return
        }
        const data = await readFile(filePath)
        const ext = filePath.slice(filePath.lastIndexOf('.'))
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' })
        res.end(data)
      } catch {
        res.writeHead(404).end('Not found')
      }
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  rendererServer = server
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Renderer server has no port')
  return `http://127.0.0.1:${address.port}/`
}

function createWindow(): void {
  const target = resolveTargetDisplay()
  const bounds = target.bounds
  const isWindowed = windowed

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: isWindowed ? Math.min(1920, bounds.width) : bounds.width,
    height: isWindowed ? Math.min(1080, bounds.height) : bounds.height,
    fullscreen: !isWindowed,
    frame: isWindowed,
    autoHideMenuBar: true,
    backgroundColor: '#05010c',
    show: false,
    title: 'Partyfy Display',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  })

  Menu.setApplicationMenu(null)

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
    if (!isWindowed) {
      mainWindow?.setFullScreen(true)
    }
  })

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? ''
    if (url !== current) event.preventDefault()
  })

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (rendererUrl) {
    void mainWindow.loadURL(rendererUrl)
  } else if (rendererServerUrl) {
    void mainWindow.loadURL(rendererServerUrl)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (screenshotPath) {
    setTimeout(async () => {
      try {
        if (!mainWindow) return
        const image = await mainWindow.webContents.capturePage()
        writeFileSync(screenshotPath, image.toPNG())
        console.log(`[partyfy] screenshot written to ${screenshotPath}`)
      } catch (err) {
        console.error('[partyfy] screenshot failed', err)
      } finally {
        app.quit()
      }
    }, screenshotDelay)
  }
}

function moveToDisplay(displayId: number | null): void {
  if (!mainWindow) return
  const displays = screen.getAllDisplays()
  const target =
    (displayId !== null ? displays.find((d) => d.id === displayId) : undefined) ??
    screen.getPrimaryDisplay()
  const wasFull = mainWindow.isFullScreen()
  if (wasFull) mainWindow.setFullScreen(false)
  mainWindow.setBounds({
    x: target.bounds.x,
    y: target.bounds.y,
    width: Math.min(windowed ? 1920 : target.bounds.width, target.bounds.width),
    height: Math.min(windowed ? 1080 : target.bounds.height, target.bounds.height)
  })
  if (wasFull && !windowed) {
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setFullScreen(true)
    }, 120)
  }
}

function registerIpc(): void {
  ipcMain.handle('state:get', (): BridgeState => {    return bridge?.state ?? {
      connected: false,
      soloistUrl: effectiveSettings().soloistUrl,
      auth: { loggedIn: false, isActive: false, deviceName: '' },
      playback: null,
      queue: { previous: [], upcoming: [] }
    }
  })

  ipcMain.handle('flags:get', () => ({ preview: flagValue('preview') ?? null }))

  ipcMain.handle('settings:get', (): Settings => effectiveSettings())

  ipcMain.handle('settings:set', (_event, patch: Partial<Settings>): Settings => {
    const previous = effectiveSettings()
    settings = { ...settings, ...patch }
    // A deliberate change from the UI wins over the CLI override for this run.
    for (const key of Object.keys(runtimeOverrides) as (keyof Settings)[]) {
      if (key in patch) delete runtimeOverrides[key]
    }
    saveSettings()
    const next = effectiveSettings()
    if (next.soloistUrl !== previous.soloistUrl) {
      bridge?.setUrl(next.soloistUrl)
    }
    broadcast('settings:changed', next)
    return next
  })

  ipcMain.handle('displays:list', (): DisplayInfo[] => listDisplays())

  ipcMain.handle('lyrics:get', (_event, query: LyricsQuery) => getLyrics(query))

  ipcMain.handle('video:get', (_event, query: VideoQuery) => searchVideo(query))
  ipcMain.handle('video:key-status', () => ({ configured: hasYouTubeApiKey() }))
  ipcMain.handle('video:set-key', (_event, key: string) => {
    setYouTubeApiKey(key)
    return { configured: hasYouTubeApiKey() }
  })

  ipcMain.handle('gemini:key-status', () => ({ configured: hasGeminiKey() }))
  ipcMain.handle('gemini:set-key', (_event, key: string) => {
    setGeminiKey(key)
    return { configured: hasGeminiKey() }
  })
  ipcMain.handle('lyrics:ai-generate', (_event, query: LyricsQuery) => generateLyrics(query))
  ipcMain.handle(
    'lyrics:ai-transcribe-start',
    async (_event, payload: { query: LyricsQuery; mode: 'transcribe' | 'align'; plainLines?: string[] }) => {
      if (!hasGeminiKey()) return { ok: false, error: 'Kein Gemini-Key hinterlegt' }
      try {
        await startTranscription({
          query: payload.query,
          mode: payload.mode,
          plainLines: payload.plainLines,
          onLines: (push) => broadcast('ai:lines', push)
        })
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )
  ipcMain.handle('lyrics:ai-transcribe-stop', async () => {
    await stopTranscription()
  })

  const soloistApiKeyPath = (): string => {
    const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
    return join(dataHome, 'soloist', 'credentials', 'api_key')
  }
  ipcMain.handle('soloist:key-status', () => ({ configured: existsSync(soloistApiKeyPath()) }))
  ipcMain.handle('soloist:set-key', (_event, key: string) => {
    const trimmed = String(key ?? '').trim()
    if (trimmed) {
      const path = soloistApiKeyPath()
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, trimmed + '\n', { mode: 0o600 })
    }
    return { configured: existsSync(soloistApiKeyPath()) }
  })
  ipcMain.handle('soloist:restart', async () => {
    try {
      await execFileAsync('systemctl', ['--user', 'restart', 'soloist.service'], { timeout: 15000 })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  const requireHub = (): HubController => {
    if (!hub) throw new Error('Audio hub not initialized')
    return hub
  }
  const broadcastHubStatus = async (): Promise<HubStatus> => {
    const status = await requireHub().getStatus()
    broadcast('hub:changed', status)
    return status
  }
  ipcMain.handle('hub:status', () => requireHub().getStatus())
  ipcMain.handle('hub:start', async () => {
    await requireHub().start()
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:stop', async () => {
    await requireHub().stop()
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:set-enabled', async (_event, sink: string, enabled: boolean) => {
    await requireHub().setEnabled(sink, enabled)
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:set-delay', async (_event, sink: string, ms: number) => {
    await requireHub().setDelay(sink, ms)
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:set-default', async (_event, on: boolean) => {
    await requireHub().setDefault(on)
    return broadcastHubStatus()
  })

  ipcMain.handle('window:set-mode', (_event, mode: WindowMode): void => {
    if (!mainWindow) return
    if (mode.displayId !== undefined) moveToDisplay(mode.displayId)
    if (mode.fullscreen !== undefined && !windowed) {
      mainWindow.setFullScreen(mode.fullscreen)
    }
  })

  ipcMain.handle('window:toggle-fullscreen', (): boolean => {
    if (!mainWindow) return false
    const next = !mainWindow.isFullScreen()
    mainWindow.setFullScreen(next)
    return next
  })

  ipcMain.on('app:quit', () => app.quit())
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    loadSettings()
    hub = createHubController({
      configPath: join(app.getPath('userData'), 'hub.config.json'),
      statePath: join(app.getPath('userData'), '.hub-state.json')
    })
    configureVideo(app.getPath('userData'))
    configureGemini(app.getPath('userData'))
    if (!process.env['ELECTRON_RENDERER_URL']) {
      try {
        rendererServerUrl = await startRendererServer(join(__dirname, '../renderer'))
      } catch (err) {
        console.error('[partyfy] renderer server failed, falling back to file://', err)
      }
    }
    registerIpc()

    const resolved = resolveTargetDisplay()
    const initialDisplayId = effectiveSettings().displayId ?? resolved.id
    if (effectiveSettings().displayId === null) {
      settings.displayId = initialDisplayId
      saveSettings()
    }

    bridge = new SoloistBridge(effectiveSettings().soloistUrl)
    bridge.on('state', (state: BridgeState) => broadcast('state:update', state))
    bridge.start()

    try {
      wakeLockId = powerSaveBlocker.start('prevent-display-sleep')
    } catch {
      wakeLockId = null
    }

    screen.on('display-added', () => broadcast('displays:changed', listDisplays()))
    screen.on('display-removed', () => broadcast('displays:changed', listDisplays()))
    screen.on('display-metrics-changed', () => broadcast('displays:changed', listDisplays()))

    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    if (wakeLockId !== null) {
      try {
        powerSaveBlocker.stop(wakeLockId)
      } catch {
        // ignore
      }
    }
    bridge?.stop()
    rendererServer?.close()
    void stopTranscription()
  })
}
