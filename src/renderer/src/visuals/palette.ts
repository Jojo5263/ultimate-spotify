/**
 * Farbpaletten der Visuals. Die Cover-Palette kommt aus useCoverPalette
 * (HSL-Strings); hier wird sie in RGB überführt, weich zwischen Songs
 * interpoliert und um kuratierte Presets ergänzt. Reine Funktionen.
 */

export type Rgb = [number, number, number]

export type PaletteRgb = {
  primary: Rgb
  secondary: Rgb
  accent: Rgb
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360
  const sat = clamp01(s)
  const lig = clamp01(l)
  const c = (1 - Math.abs(2 * lig - 1)) * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lig - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) { r = c; g = x } else if (hue < 120) { r = x; g = c } else if (hue < 180) { g = c; b = x } else if (hue < 240) { g = x; b = c } else if (hue < 300) { r = x; b = c } else { r = c; b = x }
  return [r + m, g + m, b + m]
}

const HSL_RE = /hsl\(\s*([-\d.]+)(?:deg)?(?:\s|,)\s*([-\d.]+)%(?:\s|,)\s*([-\d.]+)%\s*\)/i

export function parseHslColor(value: string): Rgb | null {
  const m = HSL_RE.exec(value)
  if (!m) return null
  return hslToRgb(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100)
}

export const PRESET_PALETTES: Record<string, { name: string; palette: PaletteRgb }> = {
  neon: {
    name: 'Neon Party',
    palette: { primary: [1, 0.25, 0.65], secondary: [0.45, 0.3, 1], accent: [0.2, 0.95, 0.9] }
  },
  sunset: {
    name: 'Sonnenuntergang',
    palette: { primary: [1, 0.55, 0.2], secondary: [0.95, 0.25, 0.45], accent: [1, 0.85, 0.35] }
  },
  ocean: {
    name: 'Ozean',
    palette: { primary: [0.15, 0.6, 1], secondary: [0.1, 0.9, 0.75], accent: [0.55, 0.4, 1] }
  },
  mono: {
    name: 'Monochrom',
    palette: { primary: [0.92, 0.92, 0.95], secondary: [0.55, 0.55, 0.6], accent: [0.3, 0.3, 0.9] }
  }
}

export function presetPalette(id: string | undefined): PaletteRgb {
  const p = (id && PRESET_PALETTES[id]) || PRESET_PALETTES.neon
  return p.palette
}

export function paletteFromHslStrings(hsl: { primary: string; secondary: string; accent: string }): PaletteRgb {
  return {
    primary: parseHslColor(hsl.primary) ?? PRESET_PALETTES.neon.palette.primary,
    secondary: parseHslColor(hsl.secondary) ?? PRESET_PALETTES.neon.palette.secondary,
    accent: parseHslColor(hsl.accent) ?? PRESET_PALETTES.neon.palette.accent
  }
}

export function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp01(t)
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

/** Weiche Farbmischung (Songwechsel-Übergang), t = Fortschritt 0..1. */
export function lerpPalette(a: PaletteRgb, b: PaletteRgb, t: number): PaletteRgb {
  return {
    primary: lerpRgb(a.primary, b.primary, t),
    secondary: lerpRgb(a.secondary, b.secondary, t),
    accent: lerpRgb(a.accent, b.accent, t)
  }
}

export function clonePalette(p: PaletteRgb): PaletteRgb {
  return { primary: [...p.primary] as Rgb, secondary: [...p.secondary] as Rgb, accent: [...p.accent] as Rgb }
}

/** CSS-Farbe aus einem RGB-Tripel (für Canvas, Glow, Schatten). */
export function cssColor(rgb: Rgb, alpha = 1): string {
  const r = Math.round(clamp01(rgb[0]) * 255)
  const g = Math.round(clamp01(rgb[1]) * 255)
  const b = Math.round(clamp01(rgb[2]) * 255)
  return alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${clamp01(alpha)})`
}

/**
 * Deterministische Palettenvariante für eine neue Phrase (kein Zufall, kein
 * Beat-Flackern): rotiert die drei Akzente und mischt dezent zurück, damit
 * der Songcharakter/Contrast erhalten bleibt. `steps` z. B. phraseIndex % 3.
 */
export function phrasePalette(base: PaletteRgb, steps: number, mix = 0.32): PaletteRgb {
  const k = ((Math.floor(steps) % 3) + 3) % 3
  if (k === 0) return base
  const rotated: PaletteRgb =
    k === 1
      ? { primary: base.secondary, secondary: base.accent, accent: base.primary }
      : { primary: base.accent, secondary: base.primary, accent: base.secondary }
  return lerpPalette(base, rotated, mix)
}
