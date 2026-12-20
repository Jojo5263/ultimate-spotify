import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent } from 'react'
import { notifyFiguresChanged } from '../hooks/useFigureAssets'
import {
  ACCEPTED_FIGURE_TYPES,
  FIGURE_MASKS,
  FIGURE_MOTION_STYLES,
  classifyFigureMime,
  detectAnimatedBlob,
  getFigureManager,
  loadImageFromBlob,
  previewDataUrl,
  processStaticImage,
  validateFigureFile,
  type FigureMask,
  type FigureMotionStyle,
  type StoredFigure
} from './customAssets'

type Props = {
  /** Aktives Set aus den Visual-Einstellungen ('' = alle). */
  activeSet: string
  onActiveSetChange: (set: string) => void
}

type PendingImport = {
  key: string
  file: File
  name: string
  collection: string
  newCollection: string
  mask: FigureMask
  removeBg: boolean
  tolerance: number
  animated: boolean | null
  width: number
  height: number
  error: string | null
  originalUrl: string
  previewUrl: string | null
  processedBlob: Blob | null
  processing: boolean
}

const MOTION_LABELS: Record<FigureMotionStyle, string> = {
  bounce: 'Hüpfen',
  sway: 'Wippen',
  float: 'Schweben',
  pulse: 'Pulsieren',
  spin: 'Drehen'
}

function maskStyle(mask: FigureMask): CSSProperties {
  if (mask === 'circle') return { borderRadius: '50%' }
  if (mask === 'rounded') return { borderRadius: '18%' }
  return {}
}

function fileLabel(name: string): string {
  const base = name.replace(/\.[^.]+$/, '')
  return base.trim() || 'Figur'
}

let pendingImportSeq = 0

export function FigureManager({ activeSet, onActiveSetChange }: Props): React.JSX.Element {
  const [figures, setFigures] = useState<StoredFigure[]>([])
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<PendingImport[]>([])
  const [dragging, setDragging] = useState(false)
  const [loading, setLoading] = useState(true)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const urlsRef = useRef<string[]>([])

  const reload = useCallback(async () => {
    try {
      const manager = await getFigureManager()
      const list = await manager.list()
      for (const url of urlsRef.current) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // bereits ungültig
        }
      }
      urlsRef.current = list.map((f) => URL.createObjectURL(f.blob))
      const map: Record<string, string> = {}
      list.forEach((f, i) => {
        map[f.id] = urlsRef.current[i]
      })
      setFigures(list)
      setThumbUrls(map)
    } catch {
      setFigures([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
    return () => {
      for (const url of urlsRef.current) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // bereits ungültig
        }
      }
    }
  }, [reload])

  const collections = [...new Set(figures.map((f) => f.collection || 'Standard'))]

  const patchFigure = (id: string, patch: Partial<StoredFigure>): void => {
    setFigures((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)))
    void getFigureManager()
      .then((manager) => manager.update(id, patch))
      .then(() => notifyFiguresChanged())
      .catch(() => undefined)
  }

  const removeFigure = (id: string): void => {
    setFigures((prev) => prev.filter((f) => f.id !== id))
    void getFigureManager()
      .then((manager) => manager.remove(id))
      .then(() => {
        notifyFiguresChanged()
        void reload()
      })
      .catch(() => undefined)
  }

  const refreshPreview = useCallback(async (item: PendingImport): Promise<PendingImport> => {
    if (item.error || item.animated === null) return item
    if (item.animated) {
      return { ...item, previewUrl: item.originalUrl, processedBlob: null, processing: false }
    }
    try {
      const processed = await processStaticImage(item.file, {
        removeBg: item.removeBg,
        tolerance: item.tolerance
      })
      const url = await previewDataUrl(processed.blob)
      return {
        ...item,
        previewUrl: url || item.originalUrl,
        processedBlob: processed.blob,
        width: processed.width,
        height: processed.height,
        processing: false
      }
    } catch {
      return { ...item, previewUrl: item.originalUrl, processing: false }
    }
  }, [])

  const updatePending = (key: string, patch: Partial<PendingImport>, reprocess = false): void => {
    setPending((prev) =>
      prev.map((p) => {
        if (p.key !== key) return p
        const next = { ...p, ...patch, processing: reprocess ? true : p.processing }
        if (reprocess) void refreshPreview(next).then((done) => {
          setPending((cur) => cur.map((c) => (c.key === key ? done : c)))
        })
        return next
      })
    )
  }

  const handleFiles = (files: FileList | File[]): void => {
    const items: PendingImport[] = []
    for (const file of Array.from(files)) {
      const error = validateFigureFile(file)
      const originalUrl = URL.createObjectURL(file)
      const item: PendingImport = {
        key: `${Date.now()}-${(pendingImportSeq += 1).toString(36)}`,
        file,
        name: fileLabel(file.name),
        collection: 'Standard',
        newCollection: '',
        mask: 'original',
        removeBg: false,
        tolerance: 32,
        animated: null,
        width: 0,
        height: 0,
        error,
        originalUrl,
        previewUrl: error ? null : originalUrl,
        processedBlob: null,
        processing: !error
      }
      items.push(item)
      if (!error) {
        void (async () => {
          const animated = await detectAnimatedBlob(file)
          let width = 0
          let height = 0
          try {
            const img = await loadImageFromBlob(file)
            width = img.naturalWidth || img.width
            height = img.naturalHeight || img.height
          } catch {
            // Vorschau bleibt über die Object-URL bestehen.
          }
          const base: PendingImport = { ...item, animated, width, height }
          const done = await refreshPreview(base)
          setPending((prev) => prev.map((p) => (p.key === item.key ? done : p)))
        })()
      }
    }
    if (items.length > 0) setPending((prev) => [...prev, ...items])
  }

  const confirmPending = async (item: PendingImport): Promise<void> => {
    try {
      const manager = await getFigureManager()
      const collection = item.newCollection.trim() || item.collection || 'Standard'
      if (item.animated) {
        await manager.add({
          name: item.name,
          collection,
          enabled: true,
          scale: 1,
          motionStyle: 'bounce',
          jumpStrength: 1,
          flipX: false,
          mask: item.mask,
          animated: true,
          width: item.width || 256,
          height: item.height || 256,
          blob: item.file
        })
      } else {
        let blob = item.processedBlob
        let width = item.width
        let height = item.height
        if (!blob) {
          const processed = await processStaticImage(item.file, {
            removeBg: item.removeBg,
            tolerance: item.tolerance
          })
          blob = processed.blob
          width = processed.width
          height = processed.height
        }
        await manager.add({
          name: item.name,
          collection,
          enabled: true,
          scale: 1,
          motionStyle: 'bounce',
          jumpStrength: 1,
          flipX: false,
          mask: item.mask,
          animated: false,
          width: width || 256,
          height: height || 256,
          blob
        })
      }
      notifyFiguresChanged()
      setPending((prev) => prev.filter((p) => p.key !== item.key))
      try {
        URL.revokeObjectURL(item.originalUrl)
      } catch {
        // egal
      }
      void reload()
    } catch (err) {
      updatePending(item.key, {
        error: err instanceof Error ? err.message : 'Import fehlgeschlagen.',
        processing: false
      })
    }
  }

  const cancelPending = (item: PendingImport): void => {
    setPending((prev) => prev.filter((p) => p.key !== item.key))
    try {
      URL.revokeObjectURL(item.originalUrl)
    } catch {
      // egal
    }
  }

  const onDrop = (e: DragEvent): void => {
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer.files.length > 0) handleFiles(e.dataTransfer.files)
  }

  return (
    <div className="sp-figmgr">
      <div className="sp-figmgr-head">
        <span>
          <b>Figuren-Manager</b>
          <span className="sp-field-hint">
            {' '}
            Eigene Bilder (PNG, JPEG, WebP, GIF, SVG). Animierte GIFs/WebPs werden als bewegte Bilder angezeigt.
            Wird in IndexedDB auf diesem Gerät gespeichert.
          </span>
        </span>
        <label className="sp-figmgr-set">
          Aktives Set
          <select value={activeSet} onChange={(e) => onActiveSetChange(e.target.value)}>
            <option value="">Alle Sets</option>
            {collections.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div
        className={`sp-figmgr-dropzone${dragging ? ' is-dragging' : ''}`}
        onClick={() => fileInputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click()
        }}
        aria-label="Figuren hierher ziehen oder klicken zum Hochladen"
      >
        <div className="sp-figmgr-drop-title">Bilder hierher ziehen oder klicken</div>
        <div className="sp-field-hint">PNG · JPEG · WebP · GIF (animiert möglich) · SVG — max. 12 MB pro Datei</div>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_FIGURE_TYPES.join(',')}
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) handleFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </div>

      {pending.length > 0 ? (
        <div className="sp-figmgr-pending-list">
          {pending.map((item) => {
            const isSvg = classifyFigureMime(item.file.type) === 'svg-raster'
            return (
              <div key={item.key} className="sp-figmgr-pending">
                <div className="sp-figmgr-pending-preview">
                  {item.previewUrl ? (
                    <img src={item.previewUrl} alt="" style={maskStyle(item.mask)} />
                  ) : (
                    <span className="sp-field-hint">Keine Vorschau</span>
                  )}
                  {item.animated ? <span className="sp-figmgr-badge">animiert</span> : null}
                  {item.processing ? <span className="sp-figmgr-badge">Verarbeitung …</span> : null}
                </div>
                <div className="sp-figmgr-pending-fields">
                  {item.error ? (
                    <div className="sp-figmgr-error">{item.error}</div>
                  ) : (
                    <>
                      <label>
                        Name
                        <input value={item.name} onChange={(e) => updatePending(item.key, { name: e.target.value })} />
                      </label>
                      <div className="sp-figmgr-row">
                        <label>
                          Set
                          <select
                            value={item.collection}
                            onChange={(e) => updatePending(item.key, { collection: e.target.value })}
                          >
                            {[...new Set(['Standard', ...collections])].map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Form-Maske
                          <select
                            value={item.mask}
                            onChange={(e) => updatePending(item.key, { mask: e.target.value as FigureMask })}
                          >
                            <option value="original">Original</option>
                            <option value="circle">Kreis</option>
                            <option value="rounded">Abgerundet</option>
                          </select>
                        </label>
                      </div>
                      <label>
                        Neues Set (optional)
                        <input
                          value={item.newCollection}
                          placeholder="z. B. Party"
                          onChange={(e) => updatePending(item.key, { newCollection: e.target.value })}
                        />
                      </label>
                      {!item.animated ? (
                        <div className="sp-figmgr-row">
                          <label className="sp-checkbox-row">
                            <input
                              type="checkbox"
                              checked={item.removeBg}
                              onChange={(e) => updatePending(item.key, { removeBg: e.target.checked }, true)}
                            />
                            <span>
                              <b>Hintergrund entfernen</b>
                              <span className="sp-field-hint">Ein-farbiger Hintergrund ab den Ecken (Vorschau, nicht destruktiv).</span>
                            </span>
                          </label>
                          {item.removeBg ? (
                            <label>
                              Toleranz · {item.tolerance}
                              <input
                                type="range"
                                min={4}
                                max={90}
                                step={2}
                                value={item.tolerance}
                                onChange={(e) => updatePending(item.key, { tolerance: Number(e.target.value) }, true)}
                              />
                            </label>
                          ) : null}
                        </div>
                      ) : (
                        <div className="sp-field-hint">
                          Animiertes Bild: wird als bewegtes GIF angezeigt. Hintergrund-Entfernung ist dafür nicht verfügbar.
                        </div>
                      )}
                      {isSvg ? <div className="sp-field-hint">SVG wird sicher als gerastertes Bild eingebunden.</div> : null}
                      <div className="sp-settings-row-actions">
                        <button type="button" className="sp-btn sp-btn--primary" onClick={() => void confirmPending(item)} disabled={item.processing}>
                          Figur übernehmen
                        </button>
                        <button type="button" className="sp-btn sp-btn--ghost" onClick={() => cancelPending(item)}>
                          Abbrechen
                        </button>
                      </div>
                    </>
                  )}
                  {item.error ? (
                    <div className="sp-settings-row-actions">
                      <button type="button" className="sp-btn sp-btn--ghost" onClick={() => cancelPending(item)}>
                        Schließen
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}

      {loading ? (
        <div className="sp-field-hint">Figuren werden geladen …</div>
      ) : figures.length === 0 ? (
        <div className="sp-field-hint">
          Noch keine eigenen Figuren – es gibt keine eingebauten Platzhalter mehr. Lade ein Bild hoch, z. B. ein animiertes GIF, dann erscheinen sie in der gewählten Formation.
        </div>
      ) : (
        <div className="sp-figmgr-grid">
          {figures.map((fig) => (
            <div key={fig.id} className={`sp-figmgr-card${fig.enabled ? '' : ' is-disabled'}`}>
              <div className="sp-figmgr-card-preview">
                {thumbUrls[fig.id] ? <img src={thumbUrls[fig.id]} alt="" style={maskStyle(fig.mask)} /> : null}
                {fig.animated ? <span className="sp-figmgr-badge">GIF · animiert</span> : null}
              </div>
              <input
                value={fig.name}
                aria-label="Figurenname"
                onChange={(e) => patchFigure(fig.id, { name: e.target.value })}
              />
              <div className="sp-field-hint">
                {fig.collection || 'Standard'} · {fig.width}×{fig.height}
              </div>
              <label className="sp-checkbox-row">
                <input type="checkbox" checked={fig.enabled} onChange={(e) => patchFigure(fig.id, { enabled: e.target.checked })} />
                <span>
                  <b>Aktiv</b>
                </span>
              </label>
              <label>
                Größe · {fig.scale.toFixed(1)}×
                <input
                  type="range"
                  min={0.3}
                  max={2}
                  step={0.1}
                  value={fig.scale}
                  onChange={(e) => patchFigure(fig.id, { scale: Number(e.target.value) })}
                />
              </label>
              <label>
                Bewegung
                <select
                  value={fig.motionStyle}
                  onChange={(e) => patchFigure(fig.id, { motionStyle: e.target.value as FigureMotionStyle })}
                >
                  {FIGURE_MOTION_STYLES.map((m) => (
                    <option key={m} value={m}>
                      {MOTION_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sprungstärke · {fig.jumpStrength.toFixed(1)}×
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={fig.jumpStrength}
                  onChange={(e) => patchFigure(fig.id, { jumpStrength: Number(e.target.value) })}
                />
              </label>
              <div className="sp-figmgr-row">
                <label>
                  Maske
                  <select value={fig.mask} onChange={(e) => patchFigure(fig.id, { mask: e.target.value as FigureMask })}>
                    {FIGURE_MASKS.map((m) => (
                      <option key={m} value={m}>
                        {m === 'original' ? 'Original' : m === 'circle' ? 'Kreis' : 'Abgerundet'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Set
                  <select
                    value={fig.collection || 'Standard'}
                    onChange={(e) => patchFigure(fig.id, { collection: e.target.value })}
                  >
                    {[...new Set(['Standard', ...collections])].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="sp-checkbox-row">
                <input type="checkbox" checked={fig.flipX} onChange={(e) => patchFigure(fig.id, { flipX: e.target.checked })} />
                <span>
                  <b>Spiegeln (Flip X)</b>
                </span>
              </label>
              <button type="button" className="sp-btn sp-btn--ghost" onClick={() => removeFigure(fig.id)}>
                Löschen
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
