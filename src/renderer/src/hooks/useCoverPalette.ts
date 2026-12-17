import { useEffect, useState } from 'react'

export type Palette = {
  primary: string
  secondary: string
  accent: string
}

function hashString(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function fallbackPalette(seed: string): Palette {
  if (!seed || seed === 'partyfy-idle') {
    return {
      primary: 'hsl(314 100% 60%)',
      secondary: 'hsl(258 92% 58%)',
      accent: 'hsl(183 100% 58%)'
    }
  }
  const h = hashString(seed)
  const hue1 = h % 360
  const hue2 = (hue1 + 70 + (h % 90)) % 360
  return {
    primary: `hsl(${hue1} 92% 58%)`,
    secondary: `hsl(${hue2} 90% 48%)`,
    accent: `hsl(${(hue1 + 180) % 360} 95% 64%)`
  }
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0)
        break
      case g:
        h = (b - r) / d + 2
        break
      default:
        h = (r - g) / d + 4
    }
    h *= 60
  }
  return [h, s * 100, l * 100]
}

type Bucket = { w: number; r: number; g: number; b: number; sat: number }

function extractPalette(img: HTMLImageElement, fallback: Palette): Palette | null {
  try {
    const size = 36
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, size, size)
    const { data } = ctx.getImageData(0, 0, size, size)
    const buckets = new Map<number, Bucket>()
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      const a = data[i + 3]
      if (a < 200) continue
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const sat = max === 0 ? 0 : (max - min) / max
      const lum = (max + min) / 510
      // favour saturated, mid-bright pixels but still count everything a bit
      const weight = 0.05 + sat * sat * 1.6 + (1 - Math.abs(lum - 0.5) * 1.5) * 0.25
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
      const prev = buckets.get(key)
      if (prev) {
        prev.w += weight
        prev.r += r * weight
        prev.g += g * weight
        prev.b += b * weight
        prev.sat = Math.max(prev.sat, sat)
      } else {
        buckets.set(key, { w: weight, r: r * weight, g: g * weight, b: b * weight, sat })
      }
    }
    if (buckets.size === 0) return null
    const ranked = [...buckets.values()]
      .map((bk) => {
        const r = bk.r / bk.w
        const g = bk.g / bk.w
        const b = bk.b / bk.w
        const [h, s, l] = rgbToHsl(r, g, b)
        return { h, s, l, score: bk.w * (0.35 + bk.sat) }
      })
      .sort((a, b) => b.score - a.score)

    if (ranked.length === 0) return null

    const picked: { h: number; s: number }[] = []
    for (const cand of ranked) {
      const hueDist = (a: number, b: number): number => {
        const d = Math.abs(a - b) % 360
        return d > 180 ? 360 - d : d
      }
      if (picked.every((p) => hueDist(p.h, cand.h) > 38)) {
        picked.push({ h: cand.h, s: cand.s })
      }
      if (picked.length >= 3) break
    }
    if (picked.length === 0) return null

    const hue1 = picked[0].h
    const hue2 = picked[1]?.h ?? (hue1 + 55 + (hashString(fallback.primary) % 60)) % 360
    const accentHue = picked[2]?.h ?? (hue1 + 150) % 360

    return {
      primary: `hsl(${hue1.toFixed(0)} 92% 57%)`,
      secondary: `hsl(${hue2.toFixed(0)} 88% 48%)`,
      accent: `hsl(${accentHue.toFixed(0)} 95% 64%)`
    }
  } catch {
    // Canvas is tainted (missing CORS) – caller keeps the hashed fallback palette.
    return null
  }
}

export function useCoverPalette(coverUrl: string | undefined, seed: string): Palette {
  const [palette, setPalette] = useState<Palette>(() => fallbackPalette(seed))

  useEffect(() => {
    const fallback = fallbackPalette(seed)
    setPalette(fallback)
    if (!coverUrl) return
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (cancelled) return
      const extracted = extractPalette(img, fallback)
      if (extracted) setPalette(extracted)
    }
    img.onerror = () => {
      // keep fallback
    }
    img.src = coverUrl
    return () => {
      cancelled = true
      img.onload = null
      img.onerror = null
    }
  }, [coverUrl, seed])

  return palette
}
