import { cssColor, type Rgb } from './palette'

/**
 * Eingebaute Platzhalter-Figuren: schlichte geometrische Vektor-
 * Silhouetten (Canvas-Pfade, keine externen URLs), in den Cover-Farben
 * gezeichnet. Ihre Animation entsteht über die Physik der SpriteArena
 * (Sprung, Squash & Stretch, Wippen) plus ein paar interne Details.
 */

export type BuiltinFigureDef = {
  id: string
  name: string
  /** 0 = primary, 1 = secondary, 2 = accent der aktiven Palette. */
  slot: 0 | 1 | 2
}

export const BUILTIN_FIGURES: BuiltinFigureDef[] = [
  { id: 'ghost', name: 'Geist', slot: 0 },
  { id: 'star', name: 'Stern', slot: 2 },
  { id: 'robot', name: 'Roboter', slot: 1 },
  { id: 'cat', name: 'Katze', slot: 0 },
  { id: 'rocket', name: 'Rakete', slot: 2 },
  { id: 'heart', name: 'Herz', slot: 1 },
  { id: 'note', name: 'Note', slot: 2 },
  { id: 'smile', name: 'Smiley', slot: 2 }
]

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number): void {
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ellipse(ctx, x, y, r, r)
}

function colorToCss(rgb: Rgb, alpha = 1): string {
  return cssColor(rgb, alpha)
}

/** Figur zentriert um (0,0) zeichnen; `size` = Kantenlänge der Zeichenbox. */
export function drawBuiltinFigure(
  ctx: CanvasRenderingContext2D,
  id: string,
  main: Rgb,
  accent: Rgb,
  size: number,
  timeSec: number
): void {
  const s = size
  const blink = Math.sin(timeSec * 0.9 + s) > 0.985
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'
  ctx.lineWidth = Math.max(1.5, s * 0.03)

  if (id === 'ghost') {
    ctx.beginPath()
    ctx.moveTo(-0.32 * s, 0.38 * s)
    ctx.lineTo(-0.32 * s, -0.05 * s)
    ctx.arc(0, -0.05 * s, 0.32 * s, Math.PI, 0)
    ctx.lineTo(0.32 * s, 0.38 * s)
    for (let i = 0; i < 4; i += 1) {
      const x1 = (0.32 - i * 0.16) * s
      const x2 = (0.16 - i * 0.16) * s
      ctx.lineTo(x1, 0.28 * s)
      ctx.lineTo(x2, 0.38 * s)
    }
    ctx.closePath()
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'rgba(0,0,0,0.85)'
    if (blink) {
      ctx.fillRect(-0.18 * s, -0.1 * s, 0.1 * s, 0.03 * s)
      ctx.fillRect(0.08 * s, -0.1 * s, 0.1 * s, 0.03 * s)
    } else {
      circle(ctx, -0.13 * s, -0.08 * s, 0.05 * s)
      ctx.fill()
      circle(ctx, 0.13 * s, -0.08 * s, 0.05 * s)
      ctx.fill()
    }
    ellipse(ctx, 0, 0.1 * s, 0.07 * s, 0.05 * s)
    ctx.fill()
  } else if (id === 'star') {
    ctx.beginPath()
    for (let i = 0; i < 10; i += 1) {
      const r = i % 2 === 0 ? 0.42 * s : 0.19 * s
      const a = -Math.PI / 2 + (i * Math.PI) / 5
      const x = Math.cos(a) * r
      const y = Math.sin(a) * r
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.closePath()
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'rgba(0,0,0,0.8)'
    circle(ctx, -0.09 * s, -0.02 * s, 0.035 * s)
    ctx.fill()
    circle(ctx, 0.09 * s, -0.02 * s, 0.035 * s)
    ctx.fill()
  } else if (id === 'robot') {
    ctx.beginPath()
    ctx.roundRect(-0.28 * s, -0.18 * s, 0.56 * s, 0.44 * s, 0.1 * s)
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(0, -0.18 * s)
    ctx.lineTo(0, -0.32 * s)
    ctx.stroke()
    circle(ctx, 0, -0.36 * s, 0.06 * s)
    ctx.fillStyle = colorToCss(accent, 1)
    ctx.fill()
    ctx.fillStyle = 'rgba(0,0,0,0.85)'
    if (blink) {
      ctx.fillRect(-0.18 * s, -0.02 * s, 0.12 * s, 0.03 * s)
      ctx.fillRect(0.06 * s, -0.02 * s, 0.12 * s, 0.03 * s)
    } else {
      circle(ctx, -0.12 * s, 0, 0.045 * s)
      ctx.fill()
      circle(ctx, 0.12 * s, 0, 0.045 * s)
      ctx.fill()
    }
    ctx.beginPath()
    ctx.roundRect(-0.16 * s, 0.3 * s, 0.32 * s, 0.14 * s, 0.06 * s)
    ctx.fillStyle = colorToCss(accent, 0.9)
    ctx.fill()
    ctx.stroke()
  } else if (id === 'cat') {
    ctx.beginPath()
    ctx.moveTo(-0.34 * s, -0.08 * s)
    ctx.lineTo(-0.3 * s, -0.4 * s)
    ctx.lineTo(-0.08 * s, -0.26 * s)
    ctx.moveTo(0.34 * s, -0.08 * s)
    ctx.lineTo(0.3 * s, -0.4 * s)
    ctx.lineTo(0.08 * s, -0.26 * s)
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    circle(ctx, 0, 0.02 * s, 0.34 * s)
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'rgba(0,0,0,0.85)'
    if (blink) {
      ctx.fillRect(-0.19 * s, -0.04 * s, 0.11 * s, 0.03 * s)
      ctx.fillRect(0.08 * s, -0.04 * s, 0.11 * s, 0.03 * s)
    } else {
      ellipse(ctx, -0.13 * s, -0.02 * s, 0.045 * s, 0.07 * s)
      ctx.fill()
      ellipse(ctx, 0.13 * s, -0.02 * s, 0.045 * s, 0.07 * s)
      ctx.fill()
    }
    ctx.beginPath()
    ctx.moveTo(-0.05 * s, 0.08 * s)
    ctx.lineTo(0.05 * s, 0.08 * s)
    ctx.lineTo(0, 0.14 * s)
    ctx.closePath()
    ctx.fillStyle = colorToCss(accent, 1)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255,255,255,0.55)'
    ctx.lineWidth = Math.max(1, s * 0.02)
    ctx.beginPath()
    ctx.moveTo(-0.32 * s, 0.1 * s)
    ctx.lineTo(-0.12 * s, 0.12 * s)
    ctx.moveTo(-0.3 * s, 0.18 * s)
    ctx.lineTo(-0.11 * s, 0.16 * s)
    ctx.moveTo(0.32 * s, 0.1 * s)
    ctx.lineTo(0.12 * s, 0.12 * s)
    ctx.moveTo(0.3 * s, 0.18 * s)
    ctx.lineTo(0.11 * s, 0.16 * s)
    ctx.stroke()
  } else if (id === 'rocket') {
    ctx.beginPath()
    ctx.moveTo(0, -0.44 * s)
    ctx.bezierCurveTo(0.24 * s, -0.18 * s, 0.26 * s, 0.08 * s, 0.2 * s, 0.28 * s)
    ctx.lineTo(-0.2 * s, 0.28 * s)
    ctx.bezierCurveTo(-0.26 * s, 0.08 * s, -0.24 * s, -0.18 * s, 0, -0.44 * s)
    ctx.closePath()
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-0.2 * s, 0.16 * s)
    ctx.lineTo(-0.38 * s, 0.36 * s)
    ctx.lineTo(-0.18 * s, 0.34 * s)
    ctx.closePath()
    ctx.moveTo(0.2 * s, 0.16 * s)
    ctx.lineTo(0.38 * s, 0.36 * s)
    ctx.lineTo(0.18 * s, 0.34 * s)
    ctx.closePath()
    ctx.fillStyle = colorToCss(accent, 0.95)
    ctx.fill()
    ctx.stroke()
    circle(ctx, 0, -0.08 * s, 0.11 * s)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fill()
    ctx.stroke()
    circle(ctx, 0, -0.08 * s, 0.06 * s)
    ctx.fillStyle = colorToCss(accent, 1)
    ctx.fill()
  } else if (id === 'heart') {
    ctx.beginPath()
    ctx.moveTo(0, 0.4 * s)
    ctx.bezierCurveTo(-0.55 * s, 0.05 * s, -0.42 * s, -0.38 * s, -0.14 * s, -0.38 * s)
    ctx.bezierCurveTo(-0.04 * s, -0.38 * s, 0, -0.3 * s, 0, -0.24 * s)
    ctx.bezierCurveTo(0, -0.3 * s, 0.04 * s, -0.38 * s, 0.14 * s, -0.38 * s)
    ctx.bezierCurveTo(0.42 * s, -0.38 * s, 0.55 * s, 0.05 * s, 0, 0.4 * s)
    ctx.closePath()
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'rgba(255,255,255,0.35)'
    ellipse(ctx, -0.16 * s, -0.18 * s, 0.1 * s, 0.07 * s)
    ctx.fill()
  } else if (id === 'note') {
    ellipse(ctx, -0.14 * s, 0.24 * s, 0.16 * s, 0.12 * s)
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(0.01 * s, 0.22 * s)
    ctx.lineTo(0.01 * s, -0.34 * s)
    ctx.bezierCurveTo(0.2 * s, -0.3 * s, 0.3 * s, -0.18 * s, 0.22 * s, -0.02 * s)
    ctx.bezierCurveTo(0.16 * s, -0.14 * s, 0.1 * s, -0.18 * s, 0.01 * s, -0.2 * s)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ellipse(ctx, 0.18 * s, 0.2 * s, 0.14 * s, 0.1 * s)
    ctx.fillStyle = colorToCss(accent, 0.95)
    ctx.fill()
    ctx.stroke()
  } else {
    circle(ctx, 0, 0, 0.38 * s)
    ctx.fillStyle = colorToCss(main, 0.95)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = 'rgba(0,0,0,0.85)'
    if (blink) {
      ctx.fillRect(-0.2 * s, -0.06 * s, 0.11 * s, 0.03 * s)
      ctx.fillRect(0.09 * s, -0.06 * s, 0.11 * s, 0.03 * s)
    } else {
      circle(ctx, -0.14 * s, -0.04 * s, 0.045 * s)
      ctx.fill()
      circle(ctx, 0.14 * s, -0.04 * s, 0.045 * s)
      ctx.fill()
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.85)'
    ctx.lineWidth = Math.max(2, s * 0.04)
    ctx.beginPath()
    ctx.arc(0, 0.04 * s, 0.18 * s, 0.25 * Math.PI, 0.75 * Math.PI)
    ctx.stroke()
  }
  ctx.restore()
}
