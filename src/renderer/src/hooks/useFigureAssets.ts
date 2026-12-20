import { useEffect, useRef, useState } from 'react'
import {
  getFigureManager,
  type StoredFigure
} from '../visuals/customAssets.ts'
import { seedBundledDefaults } from '../visuals/builtinFigures.ts'
import type { ResolvedFigure } from '../visuals/scenes'

/**
 * Löst gespeicherte Figuren (IndexedDB) in zeichnbare Arena-Figuren auf:
 * animierte GIFs/WebPs bekommen eine Object-URL fürs animierte <img>,
 * statische Bilder werden als geladene <img>-Bitmaps fürs Canvas bereit-
 * gehalten. Object-URLs werden beim Verlassen/Wechseln revoket.
 * Der FigureManager meldet Änderungen per Window-Event `us-figures-changed`.
 */

export const FIGURES_CHANGED_EVENT = 'us-figures-changed'

export function notifyFiguresChanged(): void {
  try {
    window.dispatchEvent(new Event(FIGURES_CHANGED_EVENT))
  } catch {
    // kein Window (Tests) – egal
  }
}

function loadBitmap(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

export function useCustomFigures(activeSet: string): { figures: ResolvedFigure[]; stored: StoredFigure[] } {
  const [figures, setFigures] = useState<ResolvedFigure[]>([])
  const [stored, setStored] = useState<StoredFigure[]>([])
  const urlsRef = useRef<string[]>([])

  useEffect(() => {
    let alive = true
    const urls: string[] = []
    urlsRef.current = urls

    const load = async (): Promise<void> => {
      try {
        const manager = await getFigureManager()
        // Mitgelieferte Standard-Figuren („Animals“) beim ersten Start in
        // eine leere Bibliothek übernehmen. Danach normale Figuren.
        try {
          await seedBundledDefaults(manager)
        } catch {
          // Standard-Figuren sind ein Zusatz – Laden geht auch ohne sie.
        }
        const all = await manager.list()
        if (!alive) return
        setStored(all)
        const active = all.filter(
          (f) => f.enabled && (activeSet === '' || (f.collection || 'Standard') === activeSet)
        )
        const resolved: ResolvedFigure[] = []
        for (const fig of active) {
          const url = URL.createObjectURL(fig.blob)
          urls.push(url)
          if (fig.animated) {
            resolved.push({
              id: fig.id,
              animatedUrl: url,
              animated: true,
              width: fig.width,
              height: fig.height,
              name: fig.name,
              scale: fig.scale,
              motionStyle: fig.motionStyle,
              jumpStrength: fig.jumpStrength,
              flipX: fig.flipX,
              mask: fig.mask
            })
          } else {
            const img = await loadBitmap(url)
            if (!alive) return
            resolved.push({
              id: fig.id,
              img,
              animated: false,
              width: fig.width,
              height: fig.height,
              name: fig.name,
              scale: fig.scale,
              motionStyle: fig.motionStyle,
              jumpStrength: fig.jumpStrength,
              flipX: fig.flipX,
              mask: fig.mask
            })
          }
        }
        if (!alive) return
        setFigures(resolved)
      } catch {
        // Manager/IDB nicht verfügbar: die Arena bleibt ohne Figuren.
      }
    }

    void load()
    const onChanged = (): void => void load()
    window.addEventListener(FIGURES_CHANGED_EVENT, onChanged)
    return () => {
      alive = false
      window.removeEventListener(FIGURES_CHANGED_EVENT, onChanged)
      for (const url of urls) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          // bereits ungültig
        }
      }
    }
  }, [activeSet])

  return { figures, stored }
}

/** Figurenliste für die Arena: ausschließlich eigene Figuren, bis zum Limit. */
export function mergeFigures(customs: ResolvedFigure[], maxFigures: number): ResolvedFigure[] {
  const limit = Math.max(1, maxFigures)
  return customs.slice(0, limit)
}
