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
 * seedDefaultFiguresIfEmpty).
 *
 * Die Data-URIs werden bewusst NICHT inline in den Haupt-Chunk gebündelt
 * (das wären ~8,5 MB base64 in einer JS-Datei, die bei jedem Start
 * geparst werden muss), sondern per dynamischem Import nachgeladen – und
 * zwar nur, wenn überhaupt erst gesät wird (erster Start). Danach stehen
 * die Figuren in der Bibliothek (IndexedDB) und die Chunks bleiben ungeladen.
 * Data-URI statt URL, damit das Übernehmen auch aus dem gepackten
 * file://-Renderer funktioniert (kein fetch nötig).
 */
export type BundledFigureEntry = DefaultFigureSeed & { file: string; mime: string }

const entries = (manifest as { figures: BundledFigureEntry[] }).figures

// Lazy: import.meta.glob existiert nur unter Vite (Renderer-Build).
// In Node-Tests (die über useFigureAssets hierher importieren) darf der
// Glob beim Modul-Laden nicht ausgeführt werden – Vite erkennt den
// Aufruf in der Funktion weiterhin statisch.
let cachedDataUrls: Record<string, string> | null = null

async function loadDataUrls(): Promise<Record<string, string>> {
  if (!cachedDataUrls) {
    const loaders = import.meta.glob('./defaultFigures/animals/*', {
      query: '?inline',
      import: 'default'
    }) as Record<string, () => Promise<string>>
    const urls: Record<string, string> = {}
    await Promise.all(
      Object.entries(loaders).map(async ([key, load]) => {
        urls[key] = await load()
      })
    )
    cachedDataUrls = urls
  }
  return cachedDataUrls
}

export const BUNDLED_DEFAULT_FIGURES: BundledFigureEntry[] = entries

export const DEFAULT_FIGURES_SEEDED_KEY = 'ultimate-spotify:default-figures-seeded-v1'

/** Inline-Data-URI einer gebündelten Datei (per Dateinameend-Suche). */
export async function bundledFigureDataUrl(file: string): Promise<string | null> {
  const urls = await loadDataUrls()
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
export async function loadBundledFigureBlob(entry: DefaultFigureSeed): Promise<Blob> {
  const bundled = entry as BundledFigureEntry
  const url = await bundledFigureDataUrl(bundled.file)
  if (!url) throw new Error(`Gebündelte Figur fehlt: ${bundled.file}`)
  return dataUrlToBlob(url, bundled.mime || 'image/gif')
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
