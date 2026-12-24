import { useEffect, useRef } from 'react'
import { subscribeVisualFrames } from '../visuals/visualFrameFeed'

/**
 * Leiser Audio-Visualizer als Hintergrund: 24 Pegelbänder vom Main-Prozess
 * (PipeWire-Monitor-FFT), weich interpoliert per rAF gezeichnet.
 * Reines Dekor – bei Stille praktisch unsichtbar.
 * Abo läuft über den gemeinsamen Frame-Feed (ein IPC-Listener pro Fenster).
 */
export function VisualizerBackground(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const levelsRef = useRef<number[]>([])
  const smoothRef = useRef<number[]>([])

  useEffect(() => {
    return subscribeVisualFrames((frame) => {
      levelsRef.current = frame.bands
    })
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf = 0
    const resize = (): void => {
      const parent = canvas.parentElement
      if (!parent) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.max(1, Math.round(parent.clientWidth * dpr))
      canvas.height = Math.max(1, Math.round(parent.clientHeight * dpr))
    }
    resize()
    const observer =
      typeof ResizeObserver !== 'undefined' && canvas.parentElement
        ? new ResizeObserver(resize)
        : null
    if (observer && canvas.parentElement) observer.observe(canvas.parentElement)
    window.addEventListener('resize', resize)

    const draw = (): void => {
      raf = window.requestAnimationFrame(draw)
      const w = canvas.width
      const h = canvas.height
      if (!w || !h) return
      ctx.clearRect(0, 0, w, h)

      const levels = levelsRef.current
      const count = Math.max(1, levels.length)
      const smooth = smoothRef.current
      if (smooth.length !== count) smooth.length = count

      const barW = w / count
      for (let i = 0; i < count; i += 1) {
        const target = levels[i] ?? 0
        const prev = smooth[i] ?? 0
        const next = prev + (target - prev) * 0.35
        smooth[i] = next
        const barH = next * h * 0.62
        if (barH < 2) continue
        const gradient = ctx.createLinearGradient(0, h - barH, 0, h)
        gradient.addColorStop(0, 'rgba(30, 215, 96, 0.5)')
        gradient.addColorStop(1, 'rgba(30, 215, 96, 0.04)')
        ctx.fillStyle = gradient
        ctx.fillRect(i * barW + barW * 0.18, h - barH, Math.max(1, barW * 0.64), barH)
      }
    }
    raf = window.requestAnimationFrame(draw)

    return () => {
      window.cancelAnimationFrame(raf)
      observer?.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [])

  return <canvas ref={canvasRef} className="sp-visualizer" aria-hidden />
}
