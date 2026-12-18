import { app, BrowserWindow, ipcMain, powerSaveBlocker, screen, Menu } from 'electron'
import { dirname, join } from 'path'
import { homedir } from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'

const execFileAsync = promisify(execFile)
import { createHubController, type HubController } from '../../hub/controller.js'
import { SoloistBridge } from './soloist'
import { FadeService, findSpotifyStreamId, getStreamVolumeFraction, setStreamVolumeFraction } from './fade'
import { VoteSkipManager, type VoteSkipSettings } from './voteSkip'
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto'
import { VisualizerService } from './visualizer'
import {
  clearPinnedLyrics,
  configureLyricsPersistence,
  getLyrics,
  getLyricsCandidates,
  getLyricsOffsetMs,
  pinLyricsCandidate,
  setLyricsOffsetMs
} from './lyrics'
import type {
  BridgeState,
  DisplayInfo,
  HubStatus,
  LyricsCandidate,
  LyricsQuery,
  Settings,
  WindowMode
} from '../shared/types'

const DEFAULT_SETTINGS: Settings = {
  soloistUrl: 'ws://127.0.0.1:9090',
  jamUrl: '',
  tickerText: '',
  demo: false,
  displayId: null,
  blur: 48,
  lyricOffsetMs: 0,
  karaokeMode: 'precise',
  visualizerEnabled: true,
  mainLyricsEnabled: true,
  autoFadeEnabled: true,
  autoFadeSec: 4,
  autoFadeMode: 'soft',
  voteSkipEnabled: true,
  jamSkipGuardEnabled: true,
  voteMode: 'fixed',
  voteFixedThreshold: 3,
  voteRatio: 0.5,
  voteMinVotes: 1,
  voteAllowWithdraw: true,
  hostSkipEnabled: true,
  hostProtection: 'none',
  hostSkipShortcut: 'Ctrl+Shift+N',
  hostUnlockTtlMin: 30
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
let visualizer: VisualizerService | null = null
let fade: FadeService | null = null
let voteManager: VoteSkipManager | null = null
let votePollTimer: NodeJS.Timeout | null = null
let wakeLockId: number | null = null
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

function voteSettingsFrom(s: Settings): Partial<VoteSkipSettings> {
  return {
    enabled: s.voteSkipEnabled !== false,
    mode: s.voteMode === 'ratio' ? 'ratio' : 'fixed',
    fixedThreshold: s.voteFixedThreshold ?? 3,
    ratio: s.voteRatio ?? 0.5,
    minVotes: s.voteMinVotes ?? 1,
    allowWithdraw: s.voteAllowWithdraw !== false,
    hostSkipEnabled: s.hostSkipEnabled !== false,
    hostProtection: s.hostProtection === 'pin' ? 'pin' : 'none',
    jamSkipGuardEnabled: s.jamSkipGuardEnabled !== false
  }
}

function hostPinPath(): string {
  return join(app.getPath('userData'), 'host-pin.json')
}

type StoredHostPin = { salt: string; hash: string }

function loadHostPin(): StoredHostPin | null {
  try {
    const path = hostPinPath()
    if (!existsSync(path)) return null
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as StoredHostPin
    return parsed && typeof parsed.salt === 'string' && typeof parsed.hash === 'string' ? parsed : null
  } catch {
    return null
  }
}

function verifyHostPin(pin: string): boolean {
  const stored = loadHostPin()
  if (!stored || !pin) return false
  const calc = scryptSync(pin, stored.salt, 64)
  const expected = Buffer.from(stored.hash, 'hex')
  return calc.length === expected.length && timingSafeEqual(calc, expected)
}

function storeHostPin(pin: string): boolean {
  if (!pin) return false
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(pin, salt, 64).toString('hex')
  const path = hostPinPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ salt, hash }), { mode: 0o600 })
  return true
}

/** Führt den Next-Befehl aus und wartet, bis der neue Track läuft. */
async function skipToNextAndWait(): Promise<void> {
  if (!bridge) throw new Error('bridge not ready')
  const beforeUri = bridge.state.playback?.track?.uri ?? ''
  const beforeTs = bridge.state.playback?.timestampMs ?? 0
  bridge.next()
  const started = Date.now()
  let fallbackSent = false
  while (Date.now() - started < 4000) {
    const pb = bridge.state.playback
    const uri = pb?.track?.uri ?? ''
    if ((uri && uri !== beforeUri) || (pb && pb.timestampMs !== beforeTs && pb.positionMs < 3000)) return
    if (!fallbackSent && Date.now() - started > 1500) {
      fallbackSent = true
      bridge.skipNext()
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error('skip-timeout')
}

type RollbackInstructionLike = { trackId: string; positionMs: number; fromTrackId: string }

/**
 * Rollback eines externen Skips ohne hörbare Störung: Stream stumm schalten,
 * zum vorherigen Song/Position zurück, Pegel sanft wiederherstellen.
 */
async function sinkNameForStream(streamId: number): Promise<string | null> {
  try {
    const inputs = (await execFileAsync('pactl', ['list', 'sink-inputs'])).stdout
    const block = inputs
      .split(/\n(?=Sink Input #)/)
      .find((b) => b.startsWith(`Sink Input #${streamId}`))
    const sinkIdx = block?.match(/Sink: (\d+)/)?.[1]
    if (!sinkIdx) return null
    const sinks = (await execFileAsync('pactl', ['list', 'sinks', 'short'])).stdout
    for (const line of sinks.split('\n')) {
      const parts = line.trim().split(/\s+/)
      if (parts[0] === sinkIdx) return parts[1] ?? null
    }
  } catch {
    // ignorieren
  }
  return null
}

async function executeRollback(instr: RollbackInstructionLike): Promise<void> {
  if (!bridge) return
  const streamId = await findSpotifyStreamId()
  const prevFraction = streamId !== null ? await getStreamVolumeFraction(streamId) : null

  // 1) Falschen Song sofort stumm schalten.
  if (streamId !== null) await setStreamVolumeFraction(streamId, 0)

  const waitFor = async (pred: () => boolean, timeoutMs: number): Promise<boolean> => {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      if (pred()) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return pred()
  }
  const atTrack = (): boolean => bridge?.state.playback?.track?.uri === instr.trackId
  const landedNearTarget = (): boolean => {
    const pb = bridge?.state.playback
    if (!pb || pb.track?.uri !== instr.trackId) return false
    const speed = pb.status === 'playing' ? pb.speed : 0
    const est = pb.positionMs + Math.max(0, Date.now() - pb.timestampMs) * speed
    return est >= instr.positionMs - 400
  }

  try {
    bridge.prev()
    const viaPrev = await waitFor(atTrack, 1800)
    if (!viaPrev) {
      bridge.playUri(instr.trackId)
      await waitFor(atTrack, 2500)
    }
    // Hat sich der Track inzwischen schon wieder geändert, abbrechen statt
    // in einen dritten Zustand zu seeken.
    const cur = bridge.state.playback?.track?.uri ?? ''
    if (cur && cur !== instr.trackId && cur !== instr.fromTrackId) {
      return
    }
    bridge.seek(instr.positionMs)
    await waitFor(landedNearTarget, 2500)
    bridge.markLastHistoryReverted(instr.trackId)
  } catch {
    // Best-Effort.
  } finally {
    // 2) Pegel erst zurückfahren, wenn die Zielposition erreicht ist.
    if (streamId !== null && prevFraction !== null) {
      const steps = 8
      for (let step = 1; step <= steps; step += 1) {
        await setStreamVolumeFraction(streamId, (prevFraction * step) / steps)
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
    }
  }
}

function registerIpc(): void {
  ipcMain.handle('state:get', (): BridgeState => {    return bridge?.state ?? {
      connected: false,
      soloistUrl: effectiveSettings().soloistUrl,
      auth: { loggedIn: false, isActive: false, deviceName: '' },
      playback: null,
      queue: { previous: [], upcoming: [] },
      history: []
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
    if (next.visualizerEnabled !== previous.visualizerEnabled) {
      if (next.visualizerEnabled) void visualizer?.start()
      else visualizer?.stop()
    }
    if (
      next.autoFadeEnabled !== previous.autoFadeEnabled ||
      next.autoFadeSec !== previous.autoFadeSec ||
      next.autoFadeMode !== previous.autoFadeMode
    ) {
      fade?.configure(next.autoFadeEnabled !== false, next.autoFadeSec ?? 4, next.autoFadeMode ?? 'soft')
    }
    const voteFieldsChanged =
      next.voteSkipEnabled !== previous.voteSkipEnabled ||
      next.voteMode !== previous.voteMode ||
      next.voteFixedThreshold !== previous.voteFixedThreshold ||
      next.voteRatio !== previous.voteRatio ||
      next.voteMinVotes !== previous.voteMinVotes ||
      next.voteAllowWithdraw !== previous.voteAllowWithdraw ||
      next.hostSkipEnabled !== previous.hostSkipEnabled ||
      next.hostProtection !== previous.hostProtection ||
      next.jamSkipGuardEnabled !== previous.jamSkipGuardEnabled
    if (voteFieldsChanged) {
      voteManager?.configure(voteSettingsFrom(next))
    }
    broadcast('settings:changed', next)
    return next
  })

  ipcMain.handle('displays:list', (): DisplayInfo[] => listDisplays())

  ipcMain.handle(
    'lyrics:get',
    (_event, query: LyricsQuery, options?: { forceRefresh?: boolean }) => getLyrics(query, options)
  )
  ipcMain.handle('lyrics:candidates', (_event, query: LyricsQuery) => getLyricsCandidates(query))
  ipcMain.handle(
    'lyrics:pin',
    (_event, trackId: string, candidate: LyricsCandidate | string) =>
      pinLyricsCandidate(trackId, candidate)
  )
  ipcMain.handle('lyrics:clear-pin', (_event, trackId: string) => clearPinnedLyrics(trackId))
  ipcMain.handle('lyrics:get-offset', (_event, trackId: string) => getLyricsOffsetMs(trackId))
  ipcMain.handle('lyrics:set-offset', (_event, trackId: string, offsetMs: number) =>
    setLyricsOffsetMs(trackId, offsetMs)
  )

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
  const requireVote = (): VoteSkipManager => {
    if (!voteManager) throw new Error('Vote manager not initialized')
    return voteManager
  }
  ipcMain.handle('vote:get-snapshot', (_event, uuid?: string) => requireVote().getSnapshot(uuid))
  ipcMain.handle('vote:cast', (_event, payload: { uuid: string; playbackInstanceId: string }) =>
    requireVote().vote(payload)
  )
  ipcMain.handle('vote:withdraw', (_event, payload: { uuid: string; playbackInstanceId: string }) =>
    requireVote().withdraw(payload)
  )
  ipcMain.handle('vote:host-skip', (_event, payload: { playbackInstanceId: string }) =>
    requireVote().forceSkipByHost(payload)
  )
  ipcMain.handle('vote:host-unlock', (_event, pin: string) => {
    const ok = verifyHostPin(String(pin ?? ''))
    if (ok) {
      const ttlMin = effectiveSettings().hostUnlockTtlMin ?? 30
      requireVote().setHostUnlocked(ttlMin === 0 ? Number.MAX_SAFE_INTEGER : Date.now() + ttlMin * 60000)
    }
    return { ok }
  })
  ipcMain.handle('vote:host-set-pin', (_event, pin: string) => ({ ok: storeHostPin(String(pin ?? '')) }))
  ipcMain.handle('vote:host-status', () => ({
    hasPin: loadHostPin() !== null,
    unlocked: requireVote().isHostUnlocked()
  }))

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
    // Monitor-Quelle hat sich geändert – Visualizer-Capture neu aufsetzen.
    if (effectiveSettings().visualizerEnabled !== false) void visualizer?.restart()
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
    configureLyricsPersistence(join(app.getPath('userData'), 'lyrics-cache.json'))
    hub = createHubController({
      configPath: join(app.getPath('userData'), 'hub.config.json'),
      statePath: join(app.getPath('userData'), '.hub-state.json')
    })
    registerIpc()

    const resolved = resolveTargetDisplay()
    const initialDisplayId = effectiveSettings().displayId ?? resolved.id
    if (effectiveSettings().displayId === null) {
      settings.displayId = initialDisplayId
      saveSettings()
    }

    bridge = new SoloistBridge(effectiveSettings().soloistUrl, {
      historyPath: join(app.getPath('userData'), 'play-history.json')
    })
    bridge.on('state', (state: BridgeState) => broadcast('state:update', state))
    bridge.start()


    visualizer = new VisualizerService((levels) => broadcast('visualizer:levels', levels))
    if (effectiveSettings().visualizerEnabled !== false) {
      void visualizer.start()
    }

    voteManager = new VoteSkipManager({ skipToNext: skipToNextAndWait })
    voteManager.configure(voteSettingsFrom(effectiveSettings()))
    voteManager.subscribe((snapshot) => broadcast('vote:changed', snapshot))
    {
      // Trackwechsel-Erkennung: sofort per Bridge-Event (niedrige Latenz fürs
      // Stummschalten) + 500-ms-Poll als Rückfall auf dem frischen Bridge-State.
      let lastVoteUri = ''
      let lastVotePos = 0
      let lastVoteDur = 0
      const handlePossibleChange = (): void => {
        const pb = bridge?.state.playback
        if (!pb?.track?.uri) return
        const speed = pb.status === 'playing' ? pb.speed : 0
        const posEst = pb.positionMs + Math.max(0, Date.now() - pb.timestampMs) * speed
        const uri = pb.track.uri
        if (uri !== lastVoteUri || lastVotePos - posEst > 5000) {
          const result = voteManager?.handleTrackChange({
            newTrackId: uri,
            prevTrackId: lastVoteUri || null,
            prevPlayedMs: lastVotePos,
            prevDurationMs: lastVoteDur,
            prevPositionMs: lastVotePos
          })
          if (result?.rollback) void executeRollback(result.rollback)
        }
        lastVoteUri = uri
        lastVotePos = posEst
        lastVoteDur = pb.track.durationMs ?? 0
      }
      bridge.on('state', () => handlePossibleChange())
      handlePossibleChange()
      votePollTimer = setInterval(handlePossibleChange, 500)
    }

    fade = new FadeService({
      getState: () => bridge?.state ?? null,
      sendNext: () => {
        void voteManager?.advanceNatural()
      },
      sendSkipNext: () => {
        void voteManager?.advanceNatural()
      }
    })
    fade.configure(
      effectiveSettings().autoFadeEnabled !== false,
      effectiveSettings().autoFadeSec ?? 4,
      effectiveSettings().autoFadeMode ?? 'soft'
    )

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
    visualizer?.stop()
    fade?.shutdown()
    if (votePollTimer) clearInterval(votePollTimer)
  })
}
