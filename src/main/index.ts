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
  fadeSupported,
  FADE_UNSUPPORTED_REASON,
  isLinuxPlatform,
  isWindowsPlatform,
  preloadPathFor,
  soloistApiKeyPathFor,
  soloistRestartSupported,
  unsupportedHubStatus,
  writeSecretFile
} from './platform'
import { HostWindowManager, hostBoundsPathFor } from './hostWindow'
import {
  isDisplayCommand,
  mergeTelemetry,
  telemetryFromFrame,
  TelemetryThrottler,
  validateHostCommand
} from './hostLogic'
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
  DisplayTelemetryReport,
  HostBanner,
  HostCommand,
  HostSnapshot,
  HostTelemetry,
  HubStatus,
  SonosStatus,
  LyricsCandidate,
  LyricsQuery,
  Settings,
  TvDisplayState,
  VisualMode,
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
  visualTargetFps: 60,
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
const cliHostDisplayIndex =
  flagValue('host-display') !== undefined ? Number(flagValue('host-display')) : null
/** Host-Steuerfenster direkt mitstarten (--host) oder als Preview (--preview=host). */
const wantHostWindow = hasFlag('host') || flagValue('preview') === 'host'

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

/* ---- Host-Steuerfenster: State-Broker (genau eine Instanz je Service) ---- */
let hostManager: HostWindowManager | null = null
let displayState: TvDisplayState | null = null
let engineTelemetry: { report: DisplayTelemetryReport; atMs: number } | null = null
let frameTelemetry: HostTelemetry | null = null
const telemetryThrottler = new TelemetryThrottler(80)
let lastHubStatus: HubStatus | null = null
let lastSonosStatus: SonosStatus | null = null
let hostBanner: HostBanner | null = null
let hostBannerTimer: NodeJS.Timeout | null = null
let hostBannerSeq = 0
let manualMuted = false
let manualMuteFraction: number | null = null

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

/** Sicheres Senden an ein Fenster: nie auf zerstörte Fenster/WebContents. */
function sendToWindow(win: BrowserWindow | null, channel: string, payload: unknown): void {
  if (!win || win.isDestroyed()) return
  try {
    const contents = win.webContents
    if (!contents || contents.isDestroyed()) return
    contents.send(channel, payload)
  } catch {
    // Fenster wurde gerade geschlossen – kein Fehler nach außen.
  }
}

/**
 * Interne Updates (State/Settings/Hub/Visualizer) gehen nur ans
 * TV-Display. Das Host-Fenster erhält stattdessen gebündelte,
 * gedrosselte Snapshots über pushHostSnapshot() – so werden ihm
 * z. B. keine ungefilterten 40-FPS-FFT-Frames gespiegelt.
 */
function broadcast(channel: string, payload: unknown): void {
  sendToWindow(mainWindow, channel, payload)
}

/** TV-Fenster gerade sichtbar? (verborgen oder minimiert = false) */
function tvWindowVisible(): boolean {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible())
}

/**
 * Lohnt sich Hintergrundarbeit (ffmpeg-Capture, 43-Hz-FFT, FFT-Frames)?
 * Nur solange jemand hinsieht: TV-Fenster sichtbar ODER Host-Deck offen.
 * Ein minimiertes/verborgenes Fenster spart damit ffmpeg, die
 * FFT-Verarbeitung auf dem Main-Thread und sämtliche Frame-Serialisierung.
 */
function backgroundWorkWanted(): boolean {
  if (hostManager?.isOpen()) return true
  return tvWindowVisible()
}

/** Capture-Service an den Sichtbarkeitszustand angleichen (idempotent). */
function syncBackgroundWork(): void {
  if (!visualizer) return
  if (captureNeeded(effectiveSettings()) && backgroundWorkWanted()) {
    void visualizer.start()
  } else {
    visualizer.stop()
  }
}

/**
 * Display-Sperre nur halten, solange wirklich angezeigt wird – ein
 * minimiertes Fenster darf ruhig zulassen, dass der Laptop einschläft.
 */
function syncWakeLock(): void {
  const want = backgroundWorkWanted()
  if (want && wakeLockId === null) {
    try {
      wakeLockId = powerSaveBlocker.start('prevent-display-sleep')
    } catch {
      wakeLockId = null
    }
  } else if (!want && wakeLockId !== null) {
    try {
      powerSaveBlocker.stop(wakeLockId)
    } catch {
      // bereits gestoppt
    }
    wakeLockId = null
  }
}

/** Aktuellen Host-Snapshot aus den Single-Source-of-Truth-Zuständen bauen. */
async function currentHostSnapshot(): Promise<HostSnapshot> {
  const effective = effectiveSettings()
  if (lastHubStatus === null && hub) {
    try {
      const status = isLinuxPlatform() ? await hub.getStatus() : unsupportedHubStatus()
      lastHubStatus = status
    } catch {
      lastHubStatus = null
    }
  }
  const demoBridge = effective.demo ? displayState?.demoState : null
  const supported = fadeSupported()
  return {
    bridge: demoBridge ?? bridge?.state ?? {
      connected: false,
      soloistUrl: effective.soloistUrl,
      auth: { loggedIn: false, isActive: false, deviceName: '' },
      playback: null,
      queue: { previous: [], upcoming: [] },
      history: []
    },
    settings: effective,
    hub: lastHubStatus,
    sonos: lastSonosStatus,
    display: displayState,
    telemetry: mergeTelemetry(frameTelemetry, engineTelemetry?.report ?? null, engineTelemetry?.atMs ?? null, Date.now()),
    banner: hostBanner,
    hostStatus: {
      hasPin: loadHostPin() !== null,
      unlocked: skipGuard?.isHostUnlocked() ?? false
    },
    fade: {
      supported,
      unsupportedReason: supported ? undefined : FADE_UNSUPPORTED_REASON,
      muted: manualMuted
    },
    generatedAtMs: Date.now()
  }
}

/** Kompakten Snapshot ans Host-Fenster senden – nur solange es offen ist. */
function pushHostSnapshot(): void {
  if (!hostManager?.isOpen()) return
  void currentHostSnapshot()
    .then((snapshot) => {
      hostManager?.send('host:snapshot', snapshot)
    })
    .catch(() => {
      // Snapshot ist Best-Effort; der nächste State-Event versucht es erneut.
    })
}

/** Durchsage-Banner setzen/ausblenden (TV-Anzeige + Host-Snapshot + Ablauf-Timer). */
function setHostBanner(banner: HostBanner | null): void {
  hostBanner = banner
  if (hostBannerTimer) {
    clearTimeout(hostBannerTimer)
    hostBannerTimer = null
  }
  if (banner) {
    const delay = Math.max(0, banner.expiresAtMs - Date.now())
    hostBannerTimer = setTimeout(() => {
      hostBannerTimer = null
      if (hostBanner?.id === banner.id) {
        hostBanner = null
        sendToWindow(mainWindow, 'host:banner', null)
        pushHostSnapshot()
      }
    }, delay)
  }
  sendToWindow(mainWindow, 'host:banner', banner)
  pushHostSnapshot()
}

/**
 * Manueller Fade/Mute vom Host (pactl-Stream-Pegel, nur Linux).
 * Der vorige Pegel wird gemerkt und beim Entmuten wiederhergestellt.
 */
async function setManualMuted(muted: boolean): Promise<{ ok: boolean; error?: string }> {
  if (!isLinuxPlatform()) return { ok: false, error: FADE_UNSUPPORTED_REASON }
  const streamId = await findSpotifyStreamId()
  if (streamId === null) return { ok: false, error: 'Kein Spotify-Audio-Stream gefunden (pactl).' }
  if (muted) {
    manualMuteFraction = await getStreamVolumeFraction(streamId)
    await setStreamVolumeFraction(streamId, 0)
    manualMuted = true
  } else {
    await setStreamVolumeFraction(streamId, manualMuteFraction ?? 1)
    manualMuted = false
    manualMuteFraction = null
  }
  pushHostSnapshot()
  return { ok: true }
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

  // Sichtbarkeit steuert die Hintergrundlast: beim Minimieren/Verbergen
  // Capture, FFT und Display-Sperre aus, beim Wiederzeigen wieder an.
  const onVisibilityChanged = (): void => {
    syncWakeLock()
    syncBackgroundWork()
  }
  mainWindow.on('show', onVisibilityChanged)
  mainWindow.on('hide', onVisibilityChanged)
  mainWindow.on('minimize', onVisibilityChanged)
  mainWindow.on('restore', onVisibilityChanged)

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
    // Hauptfenster schließt → Host-Fenster sauber mit schließen/destroyen.
    hostManager?.close()
    // Kein Fenster mehr sichtbar: Hintergrundlast und Display-Sperre fallen weg.
    syncWakeLock()
    syncBackgroundWork()
  })

  if (screenshotPath) {
    setTimeout(async () => {
      try {
        // --preview=host: Screenshot zeigt das Host-Steuerfenster.
        // Ohne diese Flag bleibt das Screenshot-Verhalten unverändert
        // (Hauptfenster); das Host-Fenster startet nur mit --host/--preview=host.
        const target = flagValue('preview') === 'host' ? hostManager?.window : mainWindow
        if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
        const image = await target.webContents.capturePage()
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

/**
 * Zentraler Settings-Patch-Pfad: Settings-IPC und Host-Steuerfenster
 * schreiben ausschließlich hierüber (ein Settings-Objekt, ein Save,
 * eine Broadcast-Runde inkl. Host-Snapshot).
 */
function applySettingsPatch(patch: Partial<Settings>): Settings {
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
    syncBackgroundWork()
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
  pushHostSnapshot()
  return next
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

  ipcMain.handle('settings:set', (_event, patch: Partial<Settings>): Settings =>
    applySettingsPatch(patch)
  )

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
    lastHubStatus = status
    broadcast('hub:changed', status)
    pushHostSnapshot()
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

  ipcMain.handle('hub:status', async () => {
    const status = await hubStatus()
    lastHubStatus = status
    return status
  })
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
    lastSonosStatus = status
    broadcast('sonos:changed', status)
    pushHostSnapshot()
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
  ipcMain.handle('sonos:status', async () => {
    const status = await sonosStatus()
    lastSonosStatus = status
    return status
  })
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


  /* ---- Host-Steuerfenster (DJ-Deck) ---- */
  ipcMain.handle('host-window:open', (): { ok: boolean } => {
    hostManager?.open()
    return { ok: true }
  })
  ipcMain.handle('host-window:close', (): void => {
    hostManager?.close()
  })
  ipcMain.handle('host-window:minimize', (): void => {
    hostManager?.minimize()
  })
  ipcMain.handle('host:snapshot-get', (): Promise<HostSnapshot> => currentHostSnapshot())

  // TV-Display meldet seinen Zustand (Screen/Szene/Lyrics/Demo-State) –
  // der Main-Prozess bündelt ihn in den Host-Snapshot (State-Broker).
  ipcMain.on('display:state', (_event, state: unknown) => {
    if (!state || typeof state !== 'object' || Array.isArray(state)) return
    const candidate = state as Partial<TvDisplayState>
    const screens = ['now-playing', 'idle-qr', 'karaoke']
    if (typeof candidate.screen !== 'string' || !screens.includes(candidate.screen)) return
    displayState = candidate as TvDisplayState
    pushHostSnapshot()
  })

  // Engine-Telemetrie vom TV-Renderer (BPM/Song-State/Hold …), gedrosselt.
  ipcMain.on('display:telemetry', (_event, report: unknown) => {
    if (!report || typeof report !== 'object' || Array.isArray(report)) return
    engineTelemetry = { report: report as DisplayTelemetryReport, atMs: Date.now() }
    if (hostManager?.isOpen() && telemetryThrottler.shouldEmit(Date.now())) {
      pushHostSnapshot()
    }
  })

  // Typisierte Host-Befehle: Allowlist-Validierung, dann an Services
  // oder ans TV-Display weiterreichen. Keine Fake-Playback-Befehle.
  ipcMain.handle(
    'host:command',
    async (_event, raw: unknown): Promise<{ ok: boolean; error?: string }> => {
      const validation = validateHostCommand(raw)
      if (!validation.ok) return { ok: false, error: validation.error }
      const cmd: HostCommand = validation.command

      if (isDisplayCommand(cmd)) {
        sendToWindow(mainWindow, 'host:command-to-display', cmd)
        return { ok: true }
      }

      switch (cmd.type) {
        case 'force-scene':
          applySettingsPatch({
            visualMode: cmd.scene as VisualMode,
            karaokeVisualsEnabled: true
          })
          return { ok: true }
        case 'auto-director':
          applySettingsPatch({ visualMode: 'auto', karaokeVisualsEnabled: true })
          return { ok: true }
        case 'set-auto-scenes':
          applySettingsPatch({ visualAutoScenes: cmd.scenes })
          return { ok: true }
        case 'visual-settings':
          applySettingsPatch(cmd.patch)
          return { ok: true }
        case 'lyrics-offset': {
          if (cmd.scope === 'global') {
            applySettingsPatch({ lyricOffsetMs: cmd.offsetMs })
          } else {
            const trackId = bridge?.state.playback?.track?.uri ?? displayState?.demoState?.playback?.track?.uri
            if (!trackId) return { ok: false, error: 'no-track' }
            setLyricsOffsetMs(trackId, cmd.offsetMs)
            pushHostSnapshot()
          }
          return { ok: true }
        }
        case 'host-skip': {
          const gate = skipGuard?.canHostSkip() ?? { ok: false as const, error: 'host-disabled' }
          if (!gate.ok) return { ok: false, error: gate.error }
          return performSkip('host')
        }
        case 'fade-mute':
          return setManualMuted(cmd.muted)
        case 'banner-show': {
          const now = Date.now()
          hostBannerSeq += 1
          setHostBanner({
            id: hostBannerSeq,
            text: cmd.text,
            durationSec: cmd.durationSec,
            shownAtMs: now,
            expiresAtMs: now + cmd.durationSec * 1000
          })
          return { ok: true }
        }
        case 'banner-hide':
          setHostBanner(null)
          return { ok: true }
        case 'toggle-tv-fullscreen': {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setFullScreen(!mainWindow.isFullScreen())
          }
          return { ok: true }
        }
        default:
          return { ok: false, error: 'unknown-command' }
      }
    }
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
    bridge.on('state', (state: BridgeState) => {
      broadcast('state:update', state)
      pushHostSnapshot()
    })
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
      // Nur an ein sichtbares TV-Fenster senden: ein minimiertes Fenster
      // braucht keine 43 strukturiert geklonte Frames pro Sekunde.
      if (tvWindowVisible()) broadcast('visualizer:frame', frame)
      // Kompakte Telemetrie fürs DJ-Deck – gedrosselt und NUR, solange
      // das Host-Fenster offen ist (keine FFT-Spiegelung bei geschlossenem Deck).
      if (hostManager?.isOpen()) {
        frameTelemetry = telemetryFromFrame(frame)
        if (telemetryThrottler.shouldEmit(Date.now())) pushHostSnapshot()
      }
    })
    // Capture startet erst, wenn das Fenster tatsächlich sichtbar ist
    // (syncBackgroundWork wird beim 'show'-Event aufgerufen).
    syncBackgroundWork()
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

    // Display-Sperre und Capture folgen der Fenster-Sichtbarkeit
    // (syncWakeLock/syncBackgroundWork beim 'show'-Event bzw. unten).

    screen.on('display-added', () => broadcast('displays:changed', listDisplays()))
    screen.on('display-removed', () => broadcast('displays:changed', listDisplays()))
    screen.on('display-metrics-changed', () => broadcast('displays:changed', listDisplays()))

    createWindow()

    hostManager = new HostWindowManager({
      preloadPath: preloadPathFor(__dirname),
      rendererUrl: process.env['ELECTRON_RENDERER_URL'],
      indexFilePath: join(__dirname, '../renderer/index.html'),
      boundsFilePath: hostBoundsPathFor(app.getPath('userData')),
      getTvDisplayId: () => resolveTargetDisplay().id,
      requestedDisplayIndex: cliHostDisplayIndex,
      onClosed: () => {
        telemetryThrottler.reset()
        // Host-Deck zu → ggf. nur noch das TV-Fenster über die Last entscheiden.
        syncWakeLock()
        syncBackgroundWork()
      }
    })
    if (wantHostWindow) {
      hostManager.open()
      syncWakeLock()
      syncBackgroundWork()
    }

    setupAutoUpdate()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    hostManager?.destroy()
    hostManager = null
    if (hostBannerTimer) {
      clearTimeout(hostBannerTimer)
      hostBannerTimer = null
    }
    if (wakeLockId !== null) {
      try {
        powerSaveBlocker.stop(wakeLockId)
      } catch {
        // ignore
      }
      wakeLockId = null
    }
    bridge?.stop()
    windowsSoloist?.stop()
    visualizer?.stop()
    void sonosStreamer?.stop()
    fade?.shutdown()
    if (skipPollTimer) clearInterval(skipPollTimer)
  })
}
