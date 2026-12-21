import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { soloistPathsFor, type SoloistPaths } from './platform.ts'

/**
 * Verwalteter Spotify-Soloist unter Windows.
 *
 * Spotify stellt einen offiziellen Windows-x64-Build bereit
 * (`soloist_release_windows_x86_64.zip`, `soloist.exe`, WASAPI-Audio):
 * https://developer.spotify.com/personal/documentation/soloist/reference/downloads-and-updates
 *
 * Das Binary wird NICHT mit ausgeliefert (Spotify verbietet die
 * Weitergabe der Archive an Dritte) und auch nicht im Repo gespeichert,
 * sondern bei Bedarf vom offiziellen CDN nach
 * `%LOCALAPPDATA%\soloist` geladen. Der API-Key wird über Solosists
 * eigenen `setup-api-key`-Befehl (Key per stdin, kein Key in der
 * Prozess-Argumentliste) in `<data-dir>/credentials/api_key`
 * hinterlegt – Soloist schreibt diese Datei in seinem eigenen Format.
 *
 * Builds laufen 90 Tage ab Build-Datum; danach beendet sich Soloist
 * mit Exit-Code 10. In dem Fall lädt `restart()` den Build neu.
 */

export const SOLOIST_WINDOWS_DOWNLOAD_URL =
  'https://soloist-builds.spotifycdn.com/soloist_release_windows_x86_64.zip'

/** Gleicher Geräte-Name wie das Linux-systemd-Setup (`scripts/setup-soloist.sh`). */
export const SOLOIST_DEVICE_NAME = 'Party Screen'

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024
const SOLOIST_BUILD_LIFETIME_SEC = 90 * 24 * 60 * 60

/** `ws://host:port` → `host:port` für Soloists `--ws`-Flag (Fallback 127.0.0.1:9090). Pure. */
export function soloistWsAddrFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    let host = (parsed.hostname || '127.0.0.1').replace(/^\[(.*)\]$/, '$1')
    if (host === '0.0.0.0') host = '127.0.0.1'
    const port = parsed.port || (parsed.protocol === 'wss:' || parsed.protocol === 'https:' ? '443' : '9090')
    return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  } catch {
    return '127.0.0.1:9090'
  }
}

/** Zeigt die URL auf eine lokale Soloist-Instanz (127.0.0.1/localhost/::1)? Pure. */
export function isLocalSoloistUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1')
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === ''
  } catch {
    return false
  }
}

/** Ablaufdatum eines Soloist-Builds (Build-Zeitstempel + 90 Tage). Pure. */
export function soloistBuildExpiry(
  buildTimestampSec: number,
  nowSec: number = Math.floor(Date.now() / 1000)
): { expiresAt: Date; expired: boolean; daysLeft: number } {
  const expiresAt = new Date((buildTimestampSec + SOLOIST_BUILD_LIFETIME_SEC) * 1000)
  const daysLeft = Math.floor((buildTimestampSec + SOLOIST_BUILD_LIFETIME_SEC - nowSec) / 86400)
  return { expiresAt, expired: daysLeft < 0, daysLeft }
}

type RunResult = { code: number; stdout: string; stderr: string }

function runCapture(
  command: string,
  args: string[],
  input?: string
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }))
    if (input !== undefined) child.stdin?.end(input)
    else child.stdin?.end()
  })
}

export type WindowsSoloistDeps = {
  paths?: SoloistPaths
  fetchFn?: typeof fetch
}

export class WindowsSoloistService {
  readonly paths: SoloistPaths
  private readonly fetchFn: typeof fetch
  private child: ChildProcess | null = null
  private lastExitCode: number | null = null

  constructor(deps: WindowsSoloistDeps = {}) {
    this.paths = deps.paths ?? soloistPathsFor('win32')
    this.fetchFn = deps.fetchFn ?? fetch
  }

  get installed(): boolean {
    return existsSync(this.paths.exePath)
  }

  get running(): boolean {
    return this.child !== null
  }

  /** Lädt den offiziellen Build bei Bedarf vom Spotify-CDN nach `%LOCALAPPDATA%\soloist`. */
  async ensureBinary(): Promise<string> {
    if (this.installed) return this.paths.exePath
    mkdirSync(this.paths.home, { recursive: true })
    const zipPath = join(this.paths.home, 'soloist-windows.zip')
    const res = await this.fetchFn(SOLOIST_WINDOWS_DOWNLOAD_URL)
    if (!res.ok) {
      throw new Error(`Soloist-Download fehlgeschlagen (HTTP ${res.status})`)
    }
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length < 1024 * 1024 || buffer.length > MAX_DOWNLOAD_BYTES) {
      throw new Error(`Soloist-Download ungültig (${buffer.length} Bytes)`)
    }
    writeFileSync(zipPath, buffer)
    try {
      await this.extractZip(zipPath)
    } finally {
      rmSync(zipPath, { force: true })
    }
    if (!this.installed) {
      throw new Error('soloist.exe fehlt nach dem Entpacken des offiziellen Builds')
    }
    return this.paths.exePath
  }

  /** Erzwingt einen frischen Download (z. B. nach Ablauf der 90 Tage). */
  async updateBinary(): Promise<string> {
    this.stop()
    if (this.installed) rmSync(this.paths.exePath, { force: true })
    return this.ensureBinary()
  }

  private async extractZip(zipPath: string): Promise<void> {
    // Windows 10+ liefert `tar.exe` (bsdtar) mit, das ZIP kann.
    const tar = await runCapture('tar.exe', ['-xf', zipPath, '-C', this.paths.home])
    if (tar.code === 0) return
    const ps = await runCapture('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${this.paths.home.replace(/'/g, "''")}' -Force`
    ])
    if (ps.code !== 0) {
      throw new Error(`Entpacken des Soloist-Builds fehlgeschlagen: ${ps.stderr.trim() || tar.stderr.trim()}`)
    }
  }

  /** Hinterlegt den API-Key über Solosists `setup-api-key` (Key nur per stdin). */
  async setApiKey(key: string): Promise<void> {
    const trimmed = key.trim()
    if (!trimmed) throw new Error('Leerer API-Key')
    const exe = await this.ensureBinary()
    mkdirSync(this.paths.dataDir, { recursive: true })
    const res = await runCapture(exe, ['setup-api-key', '--data-dir', this.paths.dataDir], trimmed + '\n')
    if (res.code !== 0) {
      throw new Error(`Soloist setup-api-key fehlgeschlagen: ${res.stderr.trim() || res.stdout.trim()}`)
    }
    if (!existsSync(this.paths.credentialsPath)) {
      throw new Error('Soloist hat keine Credentials-Datei angelegt')
    }
  }

  async start(opts: { wsAddr: string; deviceName?: string }): Promise<void> {
    if (this.child) return
    const exe = await this.ensureBinary()
    mkdirSync(this.paths.dataDir, { recursive: true })
    mkdirSync(this.paths.cacheDir, { recursive: true })
    const child = spawn(
      exe,
      [
        '--device-name',
        opts.deviceName ?? SOLOIST_DEVICE_NAME,
        '--ws',
        opts.wsAddr,
        '--data-dir',
        this.paths.dataDir,
        '--cache-dir',
        this.paths.cacheDir
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    )
    this.child = child
    this.lastExitCode = null
    child.stdout?.on('data', (chunk: Buffer) => console.info('[soloist]', chunk.toString().trim()))
    child.stderr?.on('data', (chunk: Buffer) => console.error('[soloist]', chunk.toString().trim()))
    child.on('error', (err) => {
      console.error('[soloist] failed to start', err)
      if (this.child === child) this.child = null
    })
    child.on('exit', (code) => {
      this.lastExitCode = code
      if (this.child === child) this.child = null
      if (code === 10) {
        console.error(
          '[soloist] Build abgelaufen (90 Tage) – bitte in den Einstellungen (F1) „Soloist neu starten“ drücken; der Build wird dann neu geladen.'
        )
      } else if (code !== null && code !== 0) {
        console.error(`[soloist] exited with code ${code}`)
      }
    })
  }

  /** Neustart; bei abgelaufenem Build (Exit 10) wird zuerst neu geladen. */
  async restart(opts: { wsAddr: string }): Promise<void> {
    const wasRunning = this.running
    this.stop()
    if (wasRunning) await new Promise((resolve) => setTimeout(resolve, 400))
    if (this.lastExitCode === 10) {
      await this.updateBinary()
    }
    await this.start(opts)
  }

  stop(): void {
    const child = this.child
    this.child = null
    try {
      child?.kill()
    } catch {
      // bereits beendet
    }
  }
}
