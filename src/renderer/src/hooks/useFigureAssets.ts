import { useEffect, useRef, useState } from 'react'
import type { Settings } from '@shared/types'
import { BUILTIN_FIGURES } from '../visuals/builtinFigures'
import {
  getFigureManager,
  type StoredFigure
} from '../visuals/customAssets'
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

const BUILTIN_RESOLVED: ResolvedFigure[] = BUILTIN_FIGURES.map((def, index) => ({
  id: `builtin:${def.id}`,
  kind: 'builtin',
  builtinId: def.id,
  animated: false,
  width: 100,
  height: 100,
  name: def.name,
  scale: 1,
  motionStyle: (['bounce', 'sway', 'bounce', 'sway', 'bounce', 'pulse', 'sway', 'bounce'] as const)[index % 8],
  jumpStrength: 1,
  flipX: false,
  mask: 'original',
  paletteSlot: def.slot
}))

export function builtinFigures(): ResolvedFigure[] {
  return BUILTIN_RESOLVED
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
              kind: 'custom',
              animatedUrl: url,
              animated: true,
              width: fig.width,
              height: fig.height,
              name: fig.name,
              scale: fig.scale,
              motionStyle: fig.motionStyle,
              jumpStrength: fig.jumpStrength,
              flipX: fig.flipX,
              mask: fig.mask,
              paletteSlot: 0
            })
          } else {
            const img = await loadBitmap(url)
            if (!alive) return
            resolved.push({
              id: fig.id,
              kind: 'custom',
              img,
              animated: false,
              width: fig.width,
              height: fig.height,
              name: fig.name,
              scale: fig.scale,
              motionStyle: fig.motionStyle,
              jumpStrength: fig.jumpStrength,
              flipX: fig.flipX,
              mask: fig.mask,
              paletteSlot: 0
            })
          }
        }
        if (!alive) return
        setFigures(resolved)
      } catch {
        // Manager/IDB nicht verfügbar: eingebaute Figuren laufen weiter.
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

/** Figurenliste für die Arena: eigene zuerst, Eingebaute füllen bis zum Limit auf. */
export function mergeFigures(
  customs: ResolvedFigure[],
  settings: Pick<Settings, 'visualMaxFigures' | 'visualUseBuiltins'> | null | undefined,
  maxFigures: number
): ResolvedFigure[] {
  const limit = Math.max(1, maxFigures)
  const picked = customs.slice(0, limit)
  if (settings?.visualUseBuiltins !== false && picked.length < limit) {
    picked.push(...BUILTIN_RESOLVED.slice(0, limit - picked.length))
  }
  return picked
}
