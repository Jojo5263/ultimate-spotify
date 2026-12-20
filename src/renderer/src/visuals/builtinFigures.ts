import {
  seedDefaultFiguresIfEmpty,
  type CustomAssetManager,
  type DefaultFigureSeed
} from './customAssets.ts'
import manifest from './defaultFigures/manifest.json' with { type: 'json' }

/**
 * Mitgelieferte Standard-Figuren („Animals“): Die Bilddateien liegen als
 * echte Assets im Bundle (defaultFigures/animals/) und werden beim ersten
 * Start in eine leere Figurenbibliothek übernommen (siehe
 * seedDefaultFiguresIfEmpty). Als Data-URIs inline importiert, damit das
 * Übernehmen auch aus dem gepackten file://-Renderer zuverlässig
 * funktioniert (kein fetch nötig) – dafür wächst das Bundle um die
 * Bilddaten (~6 MB GIFs).
 */
export type BundledFigureEntry = DefaultFigureSeed & { file: string; mime: string }

const entries = (manifest as { figures: BundledFigureEntry[] }).figures

// Lazy: import.meta.glob existiert nur unter Vite (Renderer-Build).
// In Node-Tests (die über useFigureAssets hierher importieren) darf der
// Glob beim Modul-Laden nicht ausgeführt werden – Vite erkennt den
// Aufruf in der Funktion weiterhin statisch.
let cachedDataUrls: Record<string, string> | null = null

function loadDataUrls(): Record<string, string> {
  if (!cachedDataUrls) {
    cachedDataUrls = import.meta.glob('./defaultFigures/animals/*', {
      eager: true,
      query: '?inline',
      import: 'default'
    }) as Record<string, string>
  }
  return cachedDataUrls
}

export const BUNDLED_DEFAULT_FIGURES: BundledFigureEntry[] = entries

export const DEFAULT_FIGURES_SEEDED_KEY = 'ultimate-spotify:default-figures-seeded-v1'

/** Inline-Data-URI einer gebündelten Datei (per Dateinameend-Suche). */
export function bundledFigureDataUrl(file: string): string | null {
  const urls = loadDataUrls()
  const key = Object.keys(urls).find((k) => k.endsWith('/' + file))
  return key ? urls[key] : null
}

/** Data-URI → Blob (ohne fetch, funktioniert auch unter file://). */
export function dataUrlToBlob(dataUrl: string, fallbackMime = 'application/octet-stream'): Blob {
  const comma = dataUrl.indexOf(',')
  const header = comma >= 0 ? dataUrl.slice(0, comma) : ''
  const mime = header.match(/^data:([^;]+)/)?.[1] || fallbackMime
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/** Blob einer gebündelten Standard-Figur laden. */
export function loadBundledFigureBlob(entry: DefaultFigureSeed): Promise<Blob> {
  const bundled = entry as BundledFigureEntry
  const url = bundledFigureDataUrl(bundled.file)
  if (!url) return Promise.reject(new Error(`Gebündelte Figur fehlt: ${bundled.file}`))
  return Promise.resolve(dataUrlToBlob(url, bundled.mime || 'image/gif'))
}

function seededFlags(): { hasSeeded(): boolean; markSeeded(): void } {
  return {
    hasSeeded(): boolean {
      try {
        return localStorage.getItem(DEFAULT_FIGURES_SEEDED_KEY) === '1'
      } catch {
        return false
      }
    },
    markSeeded(): void {
      try {
        localStorage.setItem(DEFAULT_FIGURES_SEEDED_KEY, '1')
      } catch {
        // Storage nicht verfügbar (z. B. privater Modus): Seeding bleibt
        // dann wirkungslos, die App läuft ohne Standard-Figuren weiter.
      }
    }
  }
}

/**
 * Standard-Figuren einmalig übernehmen, falls die Bibliothek leer ist.
 * Der Aufrufer (useCustomFigures) ruft dies vor jedem Laden auf; nach dem
 * ersten Mal ist es ein billiger Flag-Check ohne Datenbankzugriff.
 */
export async function seedBundledDefaults(manager: CustomAssetManager): Promise<number> {
  return seedDefaultFiguresIfEmpty(
    manager,
    BUNDLED_DEFAULT_FIGURES,
    loadBundledFigureBlob,
    seededFlags()
  )
}
