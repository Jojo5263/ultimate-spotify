import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { homedir } from 'os'
import type { HubStatus } from '../shared/types'

/**
 * Plattform-Erkennung und plattformabhängige Pfade.
 *
 * Audio-Hub, Visualizer-Capture und Fade bauen auf PipeWire/Pulse
 * (`pactl`, `pw-loopback`, `ffmpeg -f pulse`) und laufen nur unter
 * Linux. Unter Windows/macOS werden diese Features sauber deaktiviert
 * (mit Hinweis in der UI) statt still zu scheitern.
 */

export function isLinuxPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux'
}

export function isMacOSPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin'
}

export function isWindowsPlatform(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32'
}

/** Soloist-Restart per `systemctl --user` geht nur unter Linux. */
export function soloistRestartSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux'
}

/** Fade-Rampen setzen die Stream-Lautstärke per `pactl` – nur Linux. */
export function fadeSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'linux'
}

export const FADE_UNSUPPORTED_REASON =
  'Der Song-Fade steuert die Stream-Lautstärke über PipeWire/PulseAudio (pactl) und ist nur unter Linux verfügbar – unter Windows/macOS wird hart zum nächsten Song gesprungen.'

/**
 * Schreibt eine Secret-Datei (Soloist-API-Key, Host-PIN).
 * `0600` ist POSIX-Semantik und existiert unter Windows nicht (dort
 * greifen die NTFS-ACLs des Benutzerprofils) – auf `win32` wird der
 * Modus gar nicht erst gesetzt, damit kein EPERM/ENOTSUP entsteht.
 */
export function writeSecretFile(
  filePath: string,
  content: string,
  platform: NodeJS.Platform = process.platform
): void {
  mkdirSync(dirname(filePath), { recursive: true })
  if (platform === 'win32') {
    writeFileSync(filePath, content, 'utf8')
  } else {
    writeFileSync(filePath, content, { mode: 0o600 })
  }
}

/** Soloist-Verzeichnisse je Plattform (Windows-Defaults laut offizieller Doku). */
export type SoloistPaths = {
  /** Installations-/Basisverzeichnis (enthält `soloist[.exe]` unter Windows). */
  home: string
  dataDir: string
  cacheDir: string
  /** Vollständiger Pfad zum Binary (`soloist` bzw. `soloist.exe`). */
  exePath: string
  /** Ablage des API-Keys (`<dataDir>/credentials/api_key`, von Soloist selbst beschrieben). */
  credentialsPath: string
}

export function soloistPathsFor(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): SoloistPaths {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    const soloistHome = join(localAppData, 'soloist')
    const dataDir = join(soloistHome, 'data')
    return {
      home: soloistHome,
      dataDir,
      cacheDir: join(soloistHome, 'cache'),
      exePath: join(soloistHome, 'soloist.exe'),
      credentialsPath: join(dataDir, 'credentials', 'api_key')
    }
  }
  if (platform === 'darwin') {
    const appSupport = join(home, 'Library', 'Application Support', 'soloist')
    return {
      home: appSupport,
      dataDir: appSupport,
      cacheDir: join(home, 'Library', 'Caches', 'soloist'),
      exePath: join(appSupport, 'soloist'),
      credentialsPath: join(appSupport, 'credentials', 'api_key')
    }
  }
  const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share')
  const soloistHome = join(dataHome, 'soloist')
  const cacheHome = env.XDG_CACHE_HOME || join(home, '.cache')
  return {
    home: soloistHome,
    dataDir: soloistHome,
    cacheDir: join(cacheHome, 'soloist'),
    exePath: join(soloistHome, 'soloist'),
    credentialsPath: join(soloistHome, 'credentials', 'api_key')
  }
}

export const HUB_UNSUPPORTED_REASON =
  'Der Audio-Hub braucht PipeWire/PulseAudio (pactl, pw-loopback) und ist nur unter Linux verfügbar.'

/** Hub-Status für Plattformen ohne PipeWire (UI zeigt damit einen Hinweis statt „Lade…“). */
export function unsupportedHubStatus(masterSink = 'UltimateMaster'): HubStatus {
  return {
    running: false,
    masterSink,
    masterPresent: false,
    defaultSink: null,
    outputs: [],
    supported: false,
    unsupportedReason: HUB_UNSUPPORTED_REASON
  }
}

/**
 * Ablageort des Soloist-API-Keys je Betriebssystem. Unter Linux bleibt
 * es beim bisherigen XDG-Pfad (Soloist-Setup-Skript liest ihn dort);
 * macOS/Windows folgen den üblichen Config-Verzeichnissen.
 */
export function soloistApiKeyPathFor(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'soloist', 'credentials', 'api_key')
  }
  if (platform === 'win32') {
    // Soloist-Default laut offizieller Doku: %LOCALAPPDATA%\soloist\data
    return soloistPathsFor(platform, env, home).credentialsPath
  }
  const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share')
  return join(dataHome, 'soloist', 'credentials', 'api_key')
}

/**
 * Pfad zum Preload-Skript relativ zum Main-Verzeichnis (`out/main`).
 *
 * electron-vite emittiert das Preload mit `"type": "module"` als
 * `index.mjs` – ein hartcodiertes `index.js` existiert im gepackten
 * Build (app.asar / Windows-Installer) nicht und das Preload wurde
 * nie geladen (`window.partyfy` blieb undefiniert). Daher wird die
 * tatsächlich vorhandene Datei gesucht; Fallback ist der aktuelle
 * Build-Output `index.mjs`.
 */
export function preloadPathFor(
  mainDir: string,
  fileExists: (path: string) => boolean = existsSync
): string {
  const preloadDir = join(mainDir, '..', 'preload')
  for (const name of ['index.mjs', 'index.js', 'index.cjs']) {
    const candidate = join(preloadDir, name)
    if (fileExists(candidate)) return candidate
  }
  return join(preloadDir, 'index.mjs')
}
