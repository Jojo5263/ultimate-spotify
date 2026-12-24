import { BrowserWindow, screen } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { pickHostDisplayIndex, sanitizeHostBounds, type WindowBoundsLike } from './hostLogic'

/**
 * Host-Steuerfenster (DJ-Deck / Zweitbildschirm).
 *
 * Genau eine Instanz dieses Managers, maximal ein Host-Fenster.
 * Das Fenster nutzt dasselbe Renderer-Bundle wie das TV-Display
 * (?role=host) und dieselbe schmale Preload-Bridge – es öffnet
 * KEINEN zweiten WebSocket und keine zweite Analyse-Pipeline.
 * State/Telemetrie kommen ausschließlich über den zentralen
 * State-Broker im Main-Prozess (siehe index.ts).
 */

export type HostWindowManagerDeps = {
  /** Absoluter Pfad zum Preload-Skript (wie im Hauptfenster). */
  preloadPath: string
  /** Dev-Renderer-URL (ELECTRON_RENDERER_URL), sonst undefined. */
  rendererUrl?: string
  /** Prod-Pfad zur index.html des Renderers. */
  indexFilePath: string
  /** Datei für die letzte Fensterposition (userData). */
  boundsFilePath: string
  /** Display-ID des TV-Fensters (Host landet bevorzugt auf einem anderen). */
  getTvDisplayId: () => number | null
  /** Explizites CLI-Ziel (--host-display=<index>), sonst null. */
  requestedDisplayIndex: number | null
  onClosed?: () => void
}

const DEFAULT_WIDTH = 1180
const DEFAULT_HEIGHT = 760
const MIN_WIDTH = 860
const MIN_HEIGHT = 560

type SavedBounds = WindowBoundsLike

export class HostWindowManager {
  private win: BrowserWindow | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private readonly deps: HostWindowManagerDeps

  constructor(deps: HostWindowManagerDeps) {
    this.deps = deps
  }

  get window(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null
  }

  isOpen(): boolean {
    return this.window !== null
  }

  /** Öffnen oder fokussieren (Single Instance, restore + focus). */
  open(): BrowserWindow {
    const existing = this.window
    if (existing) {
      if (existing.isMinimized()) existing.restore()
      existing.focus()
      return existing
    }

    const bounds = this.resolveBounds()
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      frame: true,
      autoHideMenuBar: true,
      backgroundColor: '#0b0b0f',
      show: false,
      title: 'Ultimate Spotify — Host-Steuerfenster',
      webPreferences: {
        preload: this.deps.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
        // backgroundThrottling bleibt Standard (true): Das Host-Deck darf
        // im Hintergrund gedrosselt werden – nur das TV-Display läuft
        // bewusst mit voller Taktung.
      }
    })
    this.win = win

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.show()
        win.focus()
      }
    })

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      const current = win.webContents.getURL()
      // Nur die initial geladene Host-URL (ggf. mit Query) ist erlaubt.
      const strip = (u: string): string => u.split('?')[0].split('#')[0]
      if (strip(url) !== strip(current)) event.preventDefault()
    })

    if (this.deps.rendererUrl) {
      const separator = this.deps.rendererUrl.includes('?') ? '&' : '?'
      void win.loadURL(`${this.deps.rendererUrl}${separator}role=host`)
    } else {
      void win.loadFile(this.deps.indexFilePath, { query: { role: 'host' } })
    }

    const scheduleSave = (): void => {
      if (this.saveTimer) clearTimeout(this.saveTimer)
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null
        this.saveBounds()
      }, 250)
    }
    win.on('move', scheduleSave)
    win.on('resized', scheduleSave)

    win.on('closed', () => {
      this.saveBounds()
      if (this.win === win) this.win = null
      this.deps.onClosed?.()
    })

    return win
  }

  toggle(): void {
    if (this.isOpen()) this.close()
    else this.open()
  }

  close(): void {
    const win = this.window
    if (win) win.close()
  }

  destroy(): void {
    const win = this.window
    if (win && !win.isDestroyed()) win.destroy()
    this.win = null
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
  }

  minimize(): void {
    const win = this.window
    if (win && !win.isDestroyed()) win.minimize()
  }

  /** Sicheres Senden: niemals auf zerstörte Fenster/WebContents. */
  send(channel: string, payload: unknown): boolean {
    const win = this.window
    if (!win) return false
    try {
      const contents = win.webContents
      if (!contents || contents.isDestroyed()) return false
      contents.send(channel, payload)
      return true
    } catch {
      return false
    }
  }

  private readSavedBounds(): SavedBounds | null {
    try {
      const path = this.deps.boundsFilePath
      if (!existsSync(path)) return null
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<SavedBounds>
      const candidate: SavedBounds = {
        x: Number(parsed.x),
        y: Number(parsed.y),
        width: Number(parsed.width),
        height: Number(parsed.height)
      }
      return [candidate.x, candidate.y, candidate.width, candidate.height].every(Number.isFinite)
        ? candidate
        : null
    } catch {
      return null
    }
  }

  private saveBounds(): void {
    const win = this.win
    if (!win || win.isDestroyed()) return
    try {
      const bounds = win.getBounds()
      mkdirSync(dirname(this.deps.boundsFilePath), { recursive: true })
      writeFileSync(this.deps.boundsFilePath, JSON.stringify(bounds, null, 2), 'utf8')
    } catch {
      // Best-Effort: Position merken darf den Host nie brechen.
    }
  }

  private resolveBounds(): WindowBoundsLike {
    const displays = screen.getAllDisplays()
    const primary = screen.getPrimaryDisplay()
    const tvDisplayId = this.deps.getTvDisplayId()
    const hostIndex = pickHostDisplayIndex(displays, tvDisplayId, this.deps.requestedDisplayIndex)
    const hostDisplay = displays[hostIndex] ?? primary
    const area = hostDisplay.workArea

    const fallback: WindowBoundsLike = {
      x: area.x + Math.max(0, Math.floor((area.width - Math.min(DEFAULT_WIDTH, area.width)) / 2)),
      y: area.y + Math.max(0, Math.floor((area.height - Math.min(DEFAULT_HEIGHT, area.height)) / 2)),
      width: Math.min(DEFAULT_WIDTH, area.width),
      height: Math.min(DEFAULT_HEIGHT, area.height)
    }

    const saved = sanitizeHostBounds(this.readSavedBounds(), displays, fallback)
    return {
      ...saved,
      width: Math.max(MIN_WIDTH, Math.min(saved.width, Math.max(MIN_WIDTH, area.width))),
      height: Math.max(MIN_HEIGHT, Math.min(saved.height, Math.max(MIN_HEIGHT, area.height)))
    }
  }
}

/** Standard-Ablage der Host-Fensterposition im userData-Verzeichnis. */
export function hostBoundsPathFor(userDataDir: string): string {
  return join(userDataDir, 'host-window.json')
}
