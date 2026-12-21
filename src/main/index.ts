import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  ipcMain,
  powerSaveBlocker,
  screen,
  session,
  Menu
} from 'electron'
import electronUpdater from 'electron-updater'
const { autoUpdater } = electronUpdater
import { dirname, join } from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'

const execFileAsync = promisify(execFile)
import { createHubController, type HubController } from '../../hub/controller.js'
import { createSonosController, type SonosController } from '../../hub/sonosController.js'
import { SonosStreamService } from '../../hub/sonosStream.js'
import { chooseHostIp } from '../../hub/sonos.js'
import { MASTER_SINK_NAME } from '../../hub/config.js'
import { networkInterfaces } from 'os'
import {
  isLinuxPlatform,
  isWindowsPlatform,
  preloadPathFor,
  soloistApiKeyPathFor,
  soloistRestartSupported,
  unsupportedHubStatus,
  writeSecretFile
} from './platform'
import {
  WindowsSoloistService,
  isLocalSoloistUrl,
  soloistWsAddrFromUrl
} from './soloistWindows'
import { SoloistBridge } from './soloist'
import { FadeService, findSpotifyStreamId, getStreamVolumeFraction, setStreamVolumeFraction } from './fade'
import { SkipService, type SkipGuardSettings, type SkipResult } from './skipGuard'
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto'
import { VisualizerService, captureNeeded } from './visualizer'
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
  SonosStatus,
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
  blur: 42,
  lyricOffsetMs: 0,
  karaokeMode: 'line',
  visualizerEnabled: true,
  karaokeVisualsEnabled: true,
  visualMode: 'auto',
  visualFormation: 'stage',
  visualIntensity: 1,
  visualQuality: 'auto',
  visualOffsetMs: 0,
  visualDim: 45,
  visualGentle: true,
  visualStyle: 'balanced',
  visualReactionsPerBeat: 1,
  visualSpeed: 1,
  visualSensitivity: 1,
  visualPunch: 1,
  visualBassGain: 1,
  visualMidGain: 1,
  visualHighGain: 1,
  visualFixedBpm: 0,
  visualBeamScale: 1,
  visualJumpScale: 1,
  visualHoldScale: 1,
  visualColorSource: 'cover',
  visualPresetPalette: 'neon',
  visualMaxFigures: 8,
  visualReducedMotion: undefined,
  visualSyncDebug: false,
  visualTypoEchoEnabled: false,
  visualTypoEchoOpacity: 0.35,
  visualHalftonePostEnabled: false,
  visualHalftoneStrength: 0.5,
  visualDrosteDirection: 'in',
  visualFigureSet: '',
  mainLyricsEnabled: true,
  autoFadeEnabled: false,
  autoFadeSec: 4,
  autoFadeMode: 'soft',
  jamSkipGuardEnabled: true,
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
let sonos: SonosController | null = null
let sonosStreamer: SonosStreamService | null = null
let windowsSoloist: WindowsSoloistService | null = null
let visualizer: VisualizerService | null = null
let fade: FadeService | null = null
let skipGuard: SkipService | null = null
let skipPollTimer: NodeJS.Timeout | null = null
let skipInFlight = false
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
    title: 'Ultimate Spotify',
    webPreferences: {
      preload: preloadPathFor(__dirname),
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

function skipGuardSettingsFrom(s: Settings): Partial<SkipGuardSettings> {
  return {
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
  writeSecretFile(path, JSON.stringify({ salt, hash }))
  return true
}

/**
 * Führt den Next-Befehl aus und wartet, bis der neue Track läuft.
 * Wurde der Befehl nicht gesendet (WebSocket gerade nicht offen –
 * z. B. kurz nach einem Reconnect), wird er erneut gesendet, sobald
 * die Verbindung steht; der `skip_next`-Fallback feuert danach alle
 * ~1,2 s erneut, bis der Track wechselt oder das Zeitfenster abläuft.
 */
async function skipToNextAndWait(): Promise<void> {
  if (!bridge) throw new Error('bridge-offline')
  const beforeUri = bridge.state.playback?.track?.uri ?? ''
  const beforeTs = bridge.state.playback?.timestampMs ?? 0
  let sent = bridge.next()
  const started = Date.now()
  let lastFallbackAt = 0
  while (Date.now() - started < 4000) {
    const pb = bridge.state.playback
    const uri = pb?.track?.uri ?? ''
    if ((uri && uri !== beforeUri) || (pb && pb.timestampMs !== beforeTs && pb.positionMs < 3000)) return
    const elapsed = Date.now() - started
    if (!sent && bridge.state.connected) {
      sent = bridge.next()
    }
    if (elapsed > 1500 && Date.now() - lastFallbackAt > 1200) {
      lastFallbackAt = Date.now()
      bridge.skipNext()
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  throw new Error(bridge.state.connected ? 'skip-timeout' : 'bridge-offline')
}

export type SkipReason = 'user' | 'host' | 'fade'

/**
 * Zentraler Sofort-Skip (kein Voting mehr): markiert den Skip als intern
 * (für den Jam-Guard), führt ihn aus und wartet auf den Trackwechsel.
 * Ein In-Flight-Guard verhindert, dass Doppelklicks zwei Songs überspringen.
 */
async function performSkip(reason: SkipReason, options?: { force?: boolean }): Promise<SkipResult> {
  void reason
  if (!bridge) return { ok: false, error: 'bridge-offline' }
  if (skipInFlight && !options?.force) return { ok: false, error: 'skip-in-progress' }
  skipInFlight = true
  skipGuard?.markInternalSkip(bridge.state.playback?.track?.uri ?? null)
  try {
    await skipToNextAndWait()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'skip-failed' }
  } finally {
    skipInFlight = false
  }
}

type RollbackInstructionLike = { trackId: string; positionMs: number; fromTrackId: string }

/**
 * Rollback eines externen Skips ohne hörbare Störung: Stream stumm schalten,
 * zum vorherigen Song/Position zurück, Pegel sanft wiederherstellen.
 */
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
    if (captureNeeded(next) !== captureNeeded(previous)) {
      if (captureNeeded(next)) void visualizer?.start()
      else visualizer?.stop()
    }
    if (
      next.autoFadeEnabled !== previous.autoFadeEnabled ||
      next.autoFadeSec !== previous.autoFadeSec ||
      next.autoFadeMode !== previous.autoFadeMode
    ) {
      fade?.configure(next.autoFadeEnabled !== false, next.autoFadeSec ?? 4, next.autoFadeMode ?? 'soft')
    }
    const guardFieldsChanged =
      next.hostSkipEnabled !== previous.hostSkipEnabled ||
      next.hostProtection !== previous.hostProtection ||
      next.jamSkipGuardEnabled !== previous.jamSkipGuardEnabled
    if (guardFieldsChanged) {
      skipGuard?.configure(skipGuardSettingsFrom(next))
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

  const soloistApiKeyPath = (): string => soloistApiKeyPathFor(process.platform)
  ipcMain.handle('soloist:key-status', () => ({
    configured: existsSync(soloistApiKeyPath()),
    path: soloistApiKeyPath()
  }))
  ipcMain.handle('soloist:set-key', async (_event, key: string) => {
    const trimmed = String(key ?? '').trim()
    if (trimmed && isWindowsPlatform() && windowsSoloist) {
      // Windows: offiziellen Build bei Bedarf laden und den Key über
      // Solosists eigenes `setup-api-key` hinterlegen (eigenes Format,
      // kein Klartext-Key in der Datei).
      await windowsSoloist.setApiKey(trimmed)
      return { configured: existsSync(soloistApiKeyPath()), path: soloistApiKeyPath() }
    }
    if (trimmed) {
      const path = soloistApiKeyPath()
      writeSecretFile(path, trimmed + '\n')
    }
    return { configured: existsSync(soloistApiKeyPath()), path: soloistApiKeyPath() }
  })
  ipcMain.handle('soloist:restart', async () => {
    if (isWindowsPlatform() && windowsSoloist) {
      if (!isLocalSoloistUrl(effectiveSettings().soloistUrl)) {
        return {
          ok: false,
          error:
            'Die App zeigt auf eine entfernte Soloist-Instanz (WSL2/Remote) – diese wird nicht lokal verwaltet. Nur der lokale Build unter %LOCALAPPDATA%\\soloist wird hier gestartet.'
        }
      }
      try {
        await windowsSoloist.restart({
          wsAddr: soloistWsAddrFromUrl(effectiveSettings().soloistUrl)
        })
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (!soloistRestartSupported()) {
      return {
        ok: false,
        error:
          'Soloist-Neustart per systemd ist nur unter Linux möglich – bitte Soloist unter Windows/macOS manuell neu starten.'
      }
    }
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
  // Audio-Hub braucht PipeWire – unter Windows/macOS nur den ehrlichen
  // „nicht unterstützt“-Status an den Renderer geben statt zu werfen.
  const hubSupported = isLinuxPlatform()
  const hubStatus = async (): Promise<HubStatus> =>
    hubSupported ? requireHub().getStatus() : unsupportedHubStatus()
  const broadcastHubStatus = async (): Promise<HubStatus> => {
    const status = await hubStatus()
    broadcast('hub:changed', status)
    return status
  }
  // Sofort-Skip (kein Voting): Button-Klick skippt direkt.
  ipcMain.handle('skip:next', (): Promise<SkipResult> => performSkip('user'))
  // Host-Sofortskip (Shift+Klick / Shortcut): nur mit aktiviertem Host-Skip
  // und – bei PIN-Schutz – gültiger Entsperrung.
  ipcMain.handle('skip:host', (): Promise<SkipResult> => {
    const gate = skipGuard?.canHostSkip() ?? { ok: false as const, error: 'host-disabled' }
    if (!gate.ok) return Promise.resolve(gate)
    return performSkip('host')
  })
  ipcMain.handle('host:unlock', (_event, pin: string) => {
    const ok = verifyHostPin(String(pin ?? ''))
    if (ok) {
      const ttlMin = effectiveSettings().hostUnlockTtlMin ?? 30
      skipGuard?.setHostUnlocked(ttlMin === 0 ? Number.MAX_SAFE_INTEGER : Date.now() + ttlMin * 60000)
    }
    return { ok }
  })
  ipcMain.handle('host:set-pin', (_event, pin: string) => ({ ok: storeHostPin(String(pin ?? '')) }))
  ipcMain.handle('host:status', () => ({
    hasPin: loadHostPin() !== null,
    unlocked: skipGuard?.isHostUnlocked() ?? false
  }))

  ipcMain.handle('hub:status', () => hubStatus())
  ipcMain.handle('hub:start', async () => {
    if (!hubSupported) return unsupportedHubStatus()
    await requireHub().start()
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:stop', async () => {
    if (!hubSupported) return unsupportedHubStatus()
    await requireHub().stop()
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:set-enabled', async (_event, sink: string, enabled: boolean) => {
    if (!hubSupported) return unsupportedHubStatus()
    await requireHub().setEnabled(sink, enabled)
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:set-delay', async (_event, sink: string, ms: number) => {
    if (!hubSupported) return unsupportedHubStatus()
    await requireHub().setDelay(sink, ms)
    return broadcastHubStatus()
  })
  ipcMain.handle('hub:set-default', async (_event, on: boolean) => {
    if (!hubSupported) return unsupportedHubStatus()
    await requireHub().setDefault(on)
    // Monitor-Quelle hat sich geändert – Visualizer-Capture neu aufsetzen.
    if (captureNeeded(effectiveSettings())) void visualizer?.restart()
    return broadcastHubStatus()
  })

  // Sonos: LAN-UPnP-Steuerung läuft auf jeder Plattform; nur der
  // Master-Stream braucht PipeWire (Linux) als Quelle.
  const requireSonos = (): SonosController => {
    if (!sonos) throw new Error('Sonos controller not initialized')
    return sonos
  }
  const sonosStatus = async (lastError: string | null = null): Promise<SonosStatus> => {
    const base = await requireSonos().getStatus()
    return {
      supported: base.supported,
      streamingSupported: base.streamingSupported && isLinuxPlatform(),
      streamRunning: sonosStreamer?.running ?? false,
      devices: base.devices,
      groups: base.groups,
      lastError
    }
  }
  const broadcastSonosStatus = async (lastError: string | null = null): Promise<SonosStatus> => {
    const status = await sonosStatus(lastError)
    broadcast('sonos:changed', status)
    return status
  }
  const sonosAction = async (fn: () => Promise<unknown>): Promise<SonosStatus> => {
    try {
      await fn()
      return broadcastSonosStatus()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[partyfy] sonos action failed', err)
      return broadcastSonosStatus(message)
    }
  }
  ipcMain.handle('sonos:status', () => sonosStatus())
  ipcMain.handle('sonos:discover', () => sonosAction(() => requireSonos().discover()))
  ipcMain.handle('sonos:add', (_event, address: string) =>
    sonosAction(() => requireSonos().addByAddress(String(address ?? '')))
  )
  ipcMain.handle('sonos:set-enabled', (_event, uuid: string, enabled: boolean) =>
    sonosAction(() => requireSonos().setEnabled(String(uuid), Boolean(enabled)))
  )
  ipcMain.handle('sonos:set-volume', (_event, uuid: string, volume: number) =>
    sonosAction(() => requireSonos().setVolume(String(uuid), Number(volume)))
  )
  ipcMain.handle('sonos:play', (_event, uuid?: string) =>
    sonosAction(() => requireSonos().play(uuid ? String(uuid) : undefined))
  )
  ipcMain.handle('sonos:pause', (_event, uuid?: string) =>
    sonosAction(() => requireSonos().pause(uuid ? String(uuid) : undefined))
  )
  ipcMain.handle('sonos:stop', (_event, uuid?: string) =>
    sonosAction(() => requireSonos().stop(uuid ? String(uuid) : undefined))
  )
  ipcMain.handle('sonos:group', () => sonosAction(() => requireSonos().group()))
  ipcMain.handle('sonos:ungroup', (_event, uuid: string) =>
    sonosAction(() => requireSonos().ungroup(String(uuid)))
  )
  ipcMain.handle('sonos:stream-start', () =>
    sonosAction(async () => {
      if (!isLinuxPlatform()) {
        throw new Error(
          'Der Sonos-Audio-Stream braucht die PipeWire-Hub-Quelle und ist nur unter Linux verfügbar – Steuerung (Play/Volume/Gruppen) geht überall.'
        )
      }
      const before = await requireSonos().getStatus()
      const enabled = before.devices.filter((d) => d.enabled)
      if (!enabled.length) {
        throw new Error('Keine aktivierten Sonos-Geräte – erst Geräte aktivieren.')
      }
      sonosStreamer ??= new SonosStreamService({ masterSink: MASTER_SINK_NAME })
      if (!sonosStreamer.running) await sonosStreamer.start()
      if (sonosStreamer.lastError) throw new Error(sonosStreamer.lastError)
      const hostIp = chooseHostIp(networkInterfaces(), enabled[0].address)
      const url = sonosStreamer.urlFor(hostIp)
      await requireSonos().playStream(url, 'Ultimate Spotify (Hub-Master)')
    })
  )
  ipcMain.handle('sonos:stream-stop', () =>
    sonosAction(async () => {
      try {
        await requireSonos().stopStream()
      } catch {
        // Kein Gerät aktiv/o. ä. – Stream trotzdem stoppen.
      }
      await sonosStreamer?.stop()
    })
  )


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

  // Windows: WASAPI-Loopback-PCM aus dem Renderer (System-Audio, s. u.).
  ipcMain.on('visualizer:pcm', (_event, data: unknown) => {
    if (!visualizer || !ArrayBuffer.isView(data)) return
    const view = data as ArrayBufferView
    visualizer.ingestPcm(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
  })

  ipcMain.on('app:quit', () => app.quit())
}

/**
 * Auto-Update über die GitHub-Releases (`latest*.yml`).
 * - Nur im gepackten Build (im Dev-Modus gibt es keinen Feed).
 * - macOS wird bis zur Code-Signierung/Notarisierung übersprungen:
 *   Squirrel.Mac installiert nur gültig signierte Updates, die
 *   unsignierten Builds würden sonst bei jeder Prüfung fehlschlagen.
 * - Die Builds sind aktuell unsigniert, daher wird die Publisher-
 *   Signaturprüfung auf Windows deaktiviert (No-op). Die Integrität
 *   der Pakete prüft electron-updater weiterhin per SHA-512 aus der
 *   jeweiligen `latest*.yml`. Sobald signiert wird, diese Zeile und
 *   `verifyUpdateCodeSignature` in der Build-Config entfernen.
 */
/**
 * Windows-System-Audio für den Visualizer: Electron >= 39 kann per
 * `getDisplayMedia` + `audio: 'loopback'` das WASAPI-Loopback des
 * Standard-Ausgabegeräts captures (kein Treiber, kein Native-Addon
 * nötig). Der Renderer startet die Aufnahme und schickt Float32-PCM
 * an `visualizer:pcm`; Video wird sofort verworfen. Gelingt die
 * Erlaubnis nicht (kein Gerät, CI ohne Audio), läuft der Renderer
 * wie bisher mit dem Ambient-Fallback weiter.
 */
function setupWindowsAudioLoopback(): void {
  if (!isWindowsPlatform()) return
  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      let answered = false
      const reply = (streams: Parameters<typeof callback>[0]): void => {
        if (answered) return
        answered = true
        try {
          callback(streams)
        } catch {
          // Anfrage wurde bereits abgebrochen (Fenster zu o. Ä.).
        }
      }
      desktopCapturer
        .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          if (sources.length === 0) reply(null)
          else reply({ video: sources[0], audio: 'loopback' })
        })
        .catch(() => reply(null))
    },
    { useSystemPicker: false }
  )
}

let updateRestartPromptOpen = false
function setupAutoUpdate(): void {
  if (!app.isPackaged) return
  if (process.platform === 'darwin') {
    console.info(
      '[partyfy] Auto-Update auf macOS erst mit signierten Builds verfügbar – bitte Updates manuell von GitHub laden.'
    )
    return
  }
  autoUpdater.autoDownload = true
  autoUpdater.allowPrerelease = false
  ;(
    autoUpdater as unknown as {
      verifyUpdateCodeSignature?: (publisherNames: string[], path: string) => Promise<string | null>
    }
  ).verifyUpdateCodeSignature = async () => null
  autoUpdater.on('error', (err) => {
    console.error('[partyfy] auto-update failed', err)
  })
  autoUpdater.on('update-downloaded', async (info) => {
    if (updateRestartPromptOpen) return
    updateRestartPromptOpen = true
    try {
      const result = await dialog.showMessageBox({
        type: 'info',
        buttons: ['Jetzt neu starten', 'Später'],
        defaultId: 0,
        cancelId: 1,
        title: 'Ultimate Spotify Update',
        message: `Version ${info.version} ist bereit.`,
        detail: 'Die App wird neu gestartet, um das Update zu installieren.'
      })
      if (result.response === 0) autoUpdater.quitAndInstall()
    } catch (err) {
      console.error('[partyfy] update prompt failed', err)
    } finally {
      updateRestartPromptOpen = false
    }
  })
  setTimeout(() => {
    void autoUpdater.checkForUpdates().catch((err) => {
      console.error('[partyfy] update check failed', err)
    })
  }, 15000)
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
    sonos = createSonosController({
      configPath: join(app.getPath('userData'), 'hub.config.json')
    })
    sonosStreamer = new SonosStreamService({ masterSink: MASTER_SINK_NAME })
    if (isWindowsPlatform()) {
      windowsSoloist = new WindowsSoloistService()
    }
    registerIpc()
    setupWindowsAudioLoopback()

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

    // Windows: lokal verwalteten Soloist mitstarten, wenn der Build
    // bereits installiert ist, ein Key hinterlegt ist und die URL lokal
    // zeigt (kein Auto-Download beim Start, kein Eingriff bei Remote).
    if (
      windowsSoloist &&
      windowsSoloist.installed &&
      existsSync(soloistApiKeyPathFor('win32')) &&
      isLocalSoloistUrl(effectiveSettings().soloistUrl)
    ) {
      void windowsSoloist
        .start({ wsAddr: soloistWsAddrFromUrl(effectiveSettings().soloistUrl) })
        .catch((err) => console.error('[partyfy] windows soloist start failed', err))
    }

    visualizer = new VisualizerService((frame) => {
      broadcast('visualizer:levels', frame.bands)
      broadcast('visualizer:frame', frame)
    })
    if (captureNeeded(effectiveSettings())) {
      void visualizer.start()
    }

    skipGuard = new SkipService()
    skipGuard.configure(skipGuardSettingsFrom(effectiveSettings()))
    {
      // Trackwechsel-Erkennung für den Jam-Skip-Guard: sofort per Bridge-Event
      // (niedrige Latenz fürs Stummschalten) + 500-ms-Poll als Rückfall.
      let lastSkipUri = ''
      let lastSkipPos = 0
      let lastSkipDur = 0
      const handlePossibleChange = (): void => {
        const pb = bridge?.state.playback
        if (!pb?.track?.uri) return
        const speed = pb.status === 'playing' ? pb.speed : 0
        const posEst = pb.positionMs + Math.max(0, Date.now() - pb.timestampMs) * speed
        const uri = pb.track.uri
        if (uri !== lastSkipUri || lastSkipPos - posEst > 5000) {
          const rollback = skipGuard?.handleTrackChange({
            newTrackId: uri,
            prevTrackId: lastSkipUri || null,
            prevPlayedMs: lastSkipPos,
            prevDurationMs: lastSkipDur,
            prevPositionMs: lastSkipPos
          })
          if (rollback) void executeRollback(rollback)
        }
        lastSkipUri = uri
        lastSkipPos = posEst
        lastSkipDur = pb.track.durationMs ?? 0
      }
      bridge.on('state', () => handlePossibleChange())
      handlePossibleChange()
      skipPollTimer = setInterval(handlePossibleChange, 500)
    }

    fade = new FadeService({
      getState: () => bridge?.state ?? null,
      sendNext: () => {
        void performSkip('fade')
      },
      sendSkipNext: () => {
        // Fallback des Fades nach 2,5 s: erster Versuch kann noch laufen.
        void performSkip('fade', { force: true })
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
    setupAutoUpdate()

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
    windowsSoloist?.stop()
    visualizer?.stop()
    void sonosStreamer?.stop()
    fade?.shutdown()
    if (skipPollTimer) clearInterval(skipPollTimer)
  })
}
