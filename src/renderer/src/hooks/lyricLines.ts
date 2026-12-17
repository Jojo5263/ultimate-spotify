import type { LyricLine } from '@shared/types'

/**
 * Gemeinsame Zeilenberechnung für Karaoke-Overlay und Hauptbildschirm:
 * schätzt das gesungene Ende jeder Zeile (Wort-Zeiten, sonst Textlänge ×
 * Tempo der Nachbarzeilen, gedeckelt auf den nächsten Zeilenstart).
 * LRC kennt nur Startzeiten; Spotify/Musixmatch führen echte Endzeiten mit.
 */

export type TimedLine = LyricLine & { timeMs: number; endMs: number }

function clampNum(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function withLineEnds(
  lines: Array<LyricLine & { timeMs: number }>,
  durationMs: number
): TimedLine[] {
  // Gesangs-Tempo (ms pro Zeichen) aus Zeilen mit normalem Abstand ableiten.
  const paces: number[] = []
  lines.forEach((line, i) => {
    const next = lines[i + 1]
    if (!next || !line.text) return
    const gap = next.timeMs - line.timeMs
    if (gap > 0 && gap <= 12000) paces.push(gap / Math.max(1, line.text.length))
  })
  const paceMsPerChar = paces.length > 0 ? clampNum(median(paces), 45, 220) : 85

  return lines.map((line, i) => {
    const next = lines[i + 1]
    const ceiling = next ? next.timeMs : durationMs > line.timeMs ? durationMs : line.timeMs + 8000
    if (!line.text) return { ...line, endMs: line.timeMs }

    let estimatedEnd: number
    if (line.words && line.words.length > 0) {
      const first = line.words[0].timeMs
      const last = line.words[line.words.length - 1].timeMs
      const avgStep = line.words.length > 1 ? (last - first) / (line.words.length - 1) : 450
      estimatedEnd = last + clampNum(avgStep, 300, 1500)
    } else {
      estimatedEnd = line.timeMs + clampNum(line.text.length * paceMsPerChar, 1200, 10000)
    }
    return { ...line, endMs: Math.min(ceiling, Math.max(line.timeMs + 300, estimatedEnd)) }
  })
}

function findActiveIndex(lines: Array<LyricLine & { timeMs: number }>, position: number): number {
  let low = 0
  let high = lines.length - 1
  let answer = -1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (lines[mid].timeMs <= position) {
      answer = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return answer
}

/** Index der zuletzt gestarteten Zeile und der gerade gesungenen Zeile (-1 = Pause). */
export function findLineIndices(
  lines: TimedLine[],
  position: number
): { currentIndex: number; highlightIndex: number } {
  const currentIndex = findActiveIndex(lines, position)
  const highlightIndex =
    currentIndex >= 0 && lines[currentIndex].text && position < lines[currentIndex].endMs
      ? currentIndex
      : -1
  return { currentIndex, highlightIndex }
}
