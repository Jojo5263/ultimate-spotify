import { clampFigureScale, clampJumpStrength } from './config.ts'

/**
 * CustomAssetManager – nutzereigene Figuren für die SpriteArena.
 *
 * - Upload (PNG/JPEG/WebP/GIF/SVG), Validierung mit klaren Fehlermeldungen.
 * - Animierte GIFs/WebPs werden als Original-Blob gespeichert und im
 *   Karaoke-Layer als nativ animierte <img>-Elemente gezeigt (bewegt!).
 * - Statische Bilder werden auf max. 512×512 herunterskaliert gerastert
 *   (SVG nur als gerastertes <img>-Bitmap – niemals als Inline-HTML).
 * - Persistenz in IndexedDB (keine Base64-Riesen im localStorage);
 *   Speicher-Backend ist injizierbar (Tests nutzen den In-Memory-Store).
 */

export type FigureMotionStyle = 'bounce' | 'sway' | 'float' | 'pulse' | 'spin'
export type FigureMask = 'original' | 'circle' | 'rounded'

export const FIGURE_MOTION_STYLES: FigureMotionStyle[] = ['bounce', 'sway', 'float', 'pulse', 'spin']
export const FIGURE_MASKS: FigureMask[] = ['original', 'circle', 'rounded']

export const MAX_FIGURE_BYTES = 12 * 1024 * 1024
export const MAX_SPRITE_SIZE = 512
export const ACCEPTED_FIGURE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml'
] as const

export type StoredFigure = {
  id: string
  name: string
  /** Set/Collection ('' bzw. 'Standard' = Standardsatz). */
  collection: string
  enabled: boolean
  scale: number
  motionStyle: FigureMotionStyle
  jumpStrength: number
  flipX: boolean
  mask: FigureMask
  /** Animiertes GIF/WebP – wird als bewegtes <img> dargestellt. */
  animated: boolean
  width: number
  height: number
  blob: Blob
  createdAt: number
}

export type FigureFileInfo = { type: string; size: number; name: string }

/** Dateityp/-größe prüfen. Null = ok, sonst eine klare Meldung auf Deutsch. */
export function validateFigureFile(file: FigureFileInfo): string | null {
  const type = (file.type || '').toLowerCase()
  if (!(ACCEPTED_FIGURE_TYPES as readonly string[]).includes(type)) {
    return `„${file.name}“: Dieser Dateityp wird nicht unterstützt (erlaubt: PNG, JPEG, WebP, GIF, SVG).`
  }
  if (file.size <= 0) return `„${file.name}“: Die Datei ist leer.`
  if (file.size > MAX_FIGURE_BYTES) {
    return `„${file.name}“: Die Datei ist zu groß (max. ${Math.round(MAX_FIGURE_BYTES / 1024 / 1024)} MB).`
  }
  return null
}

function asciiAt(bytes: Uint8Array, start: number, text: string): boolean {
  if (bytes.length < start + text.length) return false
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[start + i] !== text.charCodeAt(i)) return false
  }
  return true
}

/**
 * Animations-Erkennung aus den Bytes (ohne externe Parser):
 * GIF → Anzahl Graphic-Control-Extensions (0x21 0xF9) ≥ 2;
 * WebP → ANIM-Chunk direkt nach dem RIFF/WEBP-Header.
 */
export function sniffAnimated(bytes: Uint8Array, mime: string): boolean {
  const type = (mime || '').toLowerCase()
  if (type === 'image/gif' || (bytes.length >= 6 && asciiAt(bytes, 0, 'GIF8'))) {
    let count = 0
    for (let i = 0; i + 1 < bytes.length; i += 1) {
      if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) {
        count += 1
        if (count >= 2) return true
      }
    }
    return false
  }
  if (type === 'image/webp' || (bytes.length >= 12 && asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP'))) {
    return asciiAt(bytes, 12, 'ANIM')
  }
  return false
}

/** Wie wird eine Datei weiterverarbeitet? (Reine MIME-Klassifikation.) */
export function classifyFigureMime(mime: string): 'animated-candidate' | 'svg-raster' | 'static' {
  const type = (mime || '').toLowerCase()
  if (type === 'image/gif' || type === 'image/webp') return 'animated-candidate'
  if (type === 'image/svg+xml') return 'svg-raster'
  return 'static'
}

/** Proportionale Zielgröße (nie größer als das Original, nie über max). */
export function scaledSize(width: number, height: number, max = MAX_SPRITE_SIZE): { width: number; height: number; scale: number } {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const scale = Math.min(1, max / Math.max(w, h))
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale
  }
}

/**
 * Einfarbigen Hintergrund ab den Bildecken per Flood-Fill transparent
 * machen. Reine Funktion über RGBA-Daten (testbar). Gibt die Anzahl
 * entfernter Pixel zurück; bei >92 % betroffener Fläche wird nichts
 * angewendet (Schutz vor versehentlichem Löschen des Motivs).
 */
export function removeCornerBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 32
): number {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return 0
  const corners = [0, width - 1, (height - 1) * width, (height - 1) * width + width - 1]
  let refR = 0
  let refG = 0
  let refB = 0
  let refCount = 0
  for (const idx of corners) {
    const o = idx * 4
    if (data[o + 3] < 10) continue
    refR += data[o]
    refG += data[o + 1]
    refB += data[o + 2]
    refCount += 1
  }
  if (refCount === 0) return 0
  refR /= refCount
  refG /= refCount
  refB /= refCount

  const tol = Math.max(0, tolerance)
  const matches = (pixel: number): boolean => {
    const o = pixel * 4
    if (data[o + 3] === 0) return true
    return (
      Math.abs(data[o] - refR) <= tol &&
      Math.abs(data[o + 1] - refG) <= tol &&
      Math.abs(data[o + 2] - refB) <= tol
    )
  }

  const total = width * height
  const visited = new Uint8Array(total)
  const stack: number[] = [...corners]
  const mask: number[] = []
  while (stack.length > 0) {
    const p = stack.pop() as number
    if (visited[p]) continue
    visited[p] = 1
    if (!matches(p)) continue
    mask.push(p)
    const x = p % width
    const y = Math.floor(p / width)
    if (x > 0) stack.push(p - 1)
    if (x < width - 1) stack.push(p + 1)
    if (y > 0) stack.push(p - width)
    if (y < height - 1) stack.push(p + width)
  }

  if (mask.length === 0 || mask.length > total * 0.92) return 0
  for (const p of mask) data[p * 4 + 3] = 0
  return mask.length
}

/* ------------------------------------------------------------------ */
/* Speicher-Backend                                                    */
/* ------------------------------------------------------------------ */

export interface AssetStore {
  list(): Promise<StoredFigure[]>
  put(figure: StoredFigure): Promise<void>
  update(id: string, patch: Partial<StoredFigure>): Promise<StoredFigure | null>
  remove(id: string): Promise<boolean>
}

function applyPatch(figure: StoredFigure, patch: Partial<StoredFigure>): StoredFigure {
  const next: StoredFigure = { ...figure, ...patch, id: figure.id, createdAt: figure.createdAt }
  next.scale = clampFigureScale(next.scale)
  next.jumpStrength = clampJumpStrength(next.jumpStrength)
  if (!FIGURE_MOTION_STYLES.includes(next.motionStyle)) next.motionStyle = 'bounce'
  if (!FIGURE_MASKS.includes(next.mask)) next.mask = 'original'
  next.name = (next.name || 'Figur').trim() || 'Figur'
  next.collection = (next.collection || 'Standard').trim() || 'Standard'
  return next
}

export class MemoryAssetStore implements AssetStore {
  private figures = new Map<string, StoredFigure>()

  async list(): Promise<StoredFigure[]> {
    return [...this.figures.values()].map((f) => ({ ...f }))
  }

  async put(figure: StoredFigure): Promise<void> {
    this.figures.set(figure.id, { ...figure })
  }

  async update(id: string, patch: Partial<StoredFigure>): Promise<StoredFigure | null> {
    const current = this.figures.get(id)
    if (!current) return null
    const next = applyPatch(current, patch)
    this.figures.set(id, next)
    return { ...next }
  }

  async remove(id: string): Promise<boolean> {
    return this.figures.delete(id)
  }
}

const IDB_NAME = 'ultimate-spotify-visuals'
const IDB_STORE = 'figures'

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB-Fehler'))
  })
}

export class IndexedDbAssetStore implements AssetStore {
  private dbPromise: Promise<IDBDatabase> | null = null

  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB nicht verfügbar'))
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(IDB_NAME, 1)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'id' })
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('IndexedDB-Fehler'))
      })
    }
    return this.dbPromise
  }

  private async tx(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    const db = await this.open()
    return db.transaction(IDB_STORE, mode).objectStore(IDB_STORE)
  }

  async list(): Promise<StoredFigure[]> {
    const store = await this.tx('readonly')
    const all = await idbRequest(store.getAll() as IDBRequest<StoredFigure[]>)
    return all.map((f) => ({ ...f }))
  }

  async put(figure: StoredFigure): Promise<void> {
    const store = await this.tx('readwrite')
    await idbRequest(store.put(figure))
  }

  async update(id: string, patch: Partial<StoredFigure>): Promise<StoredFigure | null> {
    const all = await this.list()
    const current = all.find((f) => f.id === id)
    if (!current) return null
    const next = applyPatch(current, patch)
    await this.put(next)
    return { ...next }
  }

  async remove(id: string): Promise<boolean> {
    const store = await this.tx('readwrite')
    await idbRequest(store.delete(id))
    return true
  }
}

/* ------------------------------------------------------------------ */
/* Manager                                                             */
/* ------------------------------------------------------------------ */

let idCounter = 0

function newId(): string {
  idCounter += 1
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `fig-${Date.now().toString(36)}-${idCounter.toString(36)}`
}

export type NewFigureInput = Omit<StoredFigure, 'id' | 'createdAt'>

export class CustomAssetManager {
  private readonly store: AssetStore

  constructor(store: AssetStore) {
    this.store = store
  }

  async list(): Promise<StoredFigure[]> {
    const all = await this.store.list()
    return all.sort((a, b) => a.createdAt - b.createdAt)
  }

  async collections(): Promise<string[]> {
    const list = await this.list()
    return [...new Set(list.map((f) => f.collection || 'Standard'))]
  }

  async add(input: NewFigureInput): Promise<StoredFigure> {
    const error = validateFigureFile({ type: input.blob.type, size: input.blob.size, name: input.name })
    if (error) throw new Error(error)
    const figure: StoredFigure = applyPatch(
      { ...input, id: newId(), createdAt: Date.now() },
      {}
    )
    await this.store.put(figure)
    return figure
  }

  async update(id: string, patch: Partial<StoredFigure>): Promise<StoredFigure | null> {
    return this.store.update(id, patch)
  }

  async remove(id: string): Promise<boolean> {
    return this.store.remove(id)
  }

  /** Nur aktive Figuren (optional auf ein Set gefiltert). */
  async activeFigures(collection = ''): Promise<StoredFigure[]> {
    const list = await this.list()
    return list.filter(
      (f) => f.enabled && (collection === '' || (f.collection || 'Standard') === collection)
    )
  }
}

/** Metadaten einer mitgelieferten Standard-Figur (ohne Bilddaten). */
export type DefaultFigureSeed = {
  name: string
  collection: string
  enabled: boolean
  scale: number
  motionStyle: FigureMotionStyle
  jumpStrength: number
  flipX: boolean
  mask: FigureMask
  animated: boolean
  width: number
  height: number
}

/**
 * Mitgelieferte Standard-Figuren (z. B. „Animals“) einmalig in eine leere
 * Figurenbibliothek übernehmen. Danach sind sie normale, verwaltbare
 * Figuren (aktivieren/deaktivieren/löschen). Schon-seeded-Flag wird vom
 * Aufrufer persistiert, damit ein später geleertes Archiv nicht erneut
 * befüllt wird; eine bereits gefüllte Bibliothek wird nie verändert.
 * Gibt die Anzahl übernommener Figuren zurück. Pure Manager-Logik
 * (testbar) – Laden der Bilddaten ist injiziert.
 */
export async function seedDefaultFiguresIfEmpty(
  manager: CustomAssetManager,
  defaults: DefaultFigureSeed[],
  loadBlob: (seed: DefaultFigureSeed) => Promise<Blob>,
  flags: { hasSeeded(): boolean; markSeeded(): void }
): Promise<number> {
  if (flags.hasSeeded()) return 0
  const existing = await manager.list()
  if (existing.length > 0) {
    flags.markSeeded()
    return 0
  }
  let count = 0
  for (const seed of defaults) {
    const blob = await loadBlob(seed)
    await manager.add({ ...seed, blob })
    count += 1
  }
  flags.markSeeded()
  return count
}

let sharedManager: Promise<CustomAssetManager> | null = null

/** Singleton: IndexedDB, mit In-Memory-Fallback (z. B. privater Modus). */
export function getFigureManager(): Promise<CustomAssetManager> {
  if (!sharedManager) {
    sharedManager = (async () => {
      const idb = new IndexedDbAssetStore()
      try {
        await idb.list()
        return new CustomAssetManager(idb)
      } catch {
        return new CustomAssetManager(new MemoryAssetStore())
      }
    })()
  }
  return sharedManager
}

/* ------------------------------------------------------------------ */
/* Browser-Aufbereitung (wird nur im Renderer aufgerufen)             */
/* ------------------------------------------------------------------ */

export async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer())
}

export async function detectAnimatedBlob(blob: Blob): Promise<boolean> {
  if (classifyFigureMime(blob.type) !== 'animated-candidate') return false
  try {
    return sniffAnimated(await blobToBytes(blob), blob.type)
  } catch {
    return false
  }
}

export function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Bild konnte nicht geladen werden'))
    }
    img.src = url
  })
}

export type ProcessedStatic = { blob: Blob; width: number; height: number }

/**
 * Statisches Bild (oder SVG) proportional auf max. 512 px rastern,
 * optional mit Hintergrund-Entfernung. Ergebnis: PNG-Blob.
 */
export async function processStaticImage(
  blob: Blob,
  options: { removeBg?: boolean; tolerance?: number; maxSize?: number } = {}
): Promise<ProcessedStatic> {
  const img = await loadImageFromBlob(blob)
  const naturalW = img.naturalWidth || img.width
  const naturalH = img.naturalHeight || img.height
  if (!naturalW || !naturalH) throw new Error('Bild konnte nicht gelesen werden')
  const target = scaledSize(naturalW, naturalH, options.maxSize ?? MAX_SPRITE_SIZE)

  const canvas = document.createElement('canvas')
  canvas.width = target.width
  canvas.height = target.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas nicht verfügbar')
  ctx.drawImage(img, 0, 0, target.width, target.height)

  if (options.removeBg) {
    const imageData = ctx.getImageData(0, 0, target.width, target.height)
    removeCornerBackground(imageData.data, target.width, target.height, options.tolerance ?? 32)
    ctx.putImageData(imageData, 0, 0)
  }

  const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!out) throw new Error('Bild konnte nicht verarbeitet werden')
  return { blob: out, width: target.width, height: target.height }
}

/** Vorschaubild (Data-URL) eines verarbeiteten Bildes für den Import-Dialog. */
export async function previewDataUrl(blob: Blob, maxSize = 220): Promise<string> {
  const img = await loadImageFromBlob(blob)
  const naturalW = img.naturalWidth || img.width
  const naturalH = img.naturalHeight || img.height
  if (!naturalW || !naturalH) return ''
  const target = scaledSize(naturalW, naturalH, maxSize)
  const canvas = document.createElement('canvas')
  canvas.width = target.width
  canvas.height = target.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.drawImage(img, 0, 0, target.width, target.height)
  return canvas.toDataURL()
}

export function figureObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob)
}
