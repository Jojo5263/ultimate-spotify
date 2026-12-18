import type { LyricLine, LyricWord } from '../../shared/types.ts'

/**
 * Gehärteter Lyrics-/LRC-Parser (reine Funktionen).
 * Unterstützt: `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss:xx]`, optionale Stunden,
 * mehrere Timestamps pro Zeile, Enhanced/Word-LRC (`<mm:ss.xx>`), KRC-ähnliche
 * Wortmarker (`<mm:ss.xx,ms>`), NetEase-YRC, `[offset:+/-ms]`, Meta-Tags,
 * HTML-Entities und kaputte Zeilen (werden ignoriert statt zu crashen).
 */

export function decodeHtmlEntities(text: string): string {
  const named: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
    eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ntilde: 'ñ',
    rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', mdash: '—', ndash: '–'
  }
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&([a-zA-Z]+);/g, (match, name: string) => named[name] ?? match)
    .replace(/&amp;/g, '&')
}

const LINE_TIME_RE = /\[((?:\d+:){1,2}\d+(?:[.:]\d+)?)\]/g
const WORD_TIME_RE = /<((?:\d+:){1,2}\d+(?:[.:]\d+)?)(?:,\d+)?>/g

/**
 * Zeit-Token parsen. Formate: mm:ss, mm:ss.x/.xx/.xxx, mm:ss:xx (Hundertstel),
 * hh:mm:ss.frac. Entscheidend: 3 Felder OHNE Punkt/Komma-Fraktion = mm:ss:Hundertstel,
 * 3 Felder MIT Fraktion im letzten Feld = hh:mm:ss.frac.
 */
function tokenToMs(token: string): number {
  const parts = token.split(':')
  const last = parts[parts.length - 1]
  const fracParts = last.split(/[.:]/)
  const hasFractionSeparator = fracParts.length > 1
  if (hasFractionSeparator) {
    const seconds = Number(fracParts[0]) || 0
    const frac = Number((fracParts[1] ?? '').padEnd(3, '0').slice(0, 3)) || 0
    if (parts.length === 3) {
      const hours = Number(parts[0]) || 0
      const minutes = Number(parts[1]) || 0
      return ((hours * 60 + minutes) * 60 + seconds) * 1000 + frac
    }
    const minutes = Number(parts[0]) || 0
    return (minutes * 60 + seconds) * 1000 + frac
  }
  if (parts.length === 3) {
    const minutes = Number(parts[0]) || 0
    const seconds = Number(parts[1]) || 0
    const hundredths = Number(parts[2].padEnd(3, '0').slice(0, 3)) || 0
    return (minutes * 60 + seconds) * 1000 + hundredths
  }
  const minutes = Number(parts[0]) || 0
  const seconds = Number(parts[1]) || 0
  return (minutes * 60 + seconds) * 1000
}

function parseWordTimestamps(rawText: string, fallbackTime: number): { text: string; words?: LyricWord[] } {
  const text = rawText.replace(/\s+/g, ' ').trim()
  if (!text.includes('<')) return { text: decodeHtmlEntities(text) }

  const words: LyricWord[] = []
  const matches = [...text.matchAll(WORD_TIME_RE)]
  if (matches.length > 0) {
    const first = matches[0]
    const prefix = text.slice(0, first.index).trim()
    if (prefix) words.push({ timeMs: fallbackTime, text: decodeHtmlEntities(prefix) })
    for (let i = 0; i < matches.length; i += 1) {
      const match = matches[i]
      const start = (match.index ?? 0) + match[0].length
      const end = i + 1 < matches.length ? matches[i + 1].index ?? text.length : text.length
      const segment = decodeHtmlEntities(text.slice(start, end).replace(WORD_TIME_RE, '').replace(/\s+/g, ' ').trim())
      if (!segment) continue
      words.push({
        timeMs: tokenToMs(match[1]),
        text: segment
      })
    }
  }

  const plain = decodeHtmlEntities(text.replace(WORD_TIME_RE, '')).replace(/\s+/g, ' ').trim()
  if (words.length === 0) return { text: plain }
  return { text: words.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim(), words }
}

export function parseLrc(raw: string): { lines: LyricLine[]; hasWordSync: boolean; offsetMs: number } {
  const source = (raw ?? '').replace(/\r\n?/g, '\n')
  let offsetMs = 0
  const offsetMatch = source.match(/\[offset:\s*([+-]?\d+)\s*\]/i)
  if (offsetMatch) offsetMs = Number(offsetMatch[1]) || 0

  const entries: LyricLine[] = []
  let hasWordSync = false

  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    // Meta-Tags ([ar:...], [ti:...], [al:...], [by:...], [length:...]) ignorieren:
    // Zeitmarken beginnen immer mit einer Ziffer, Meta-Tags mit Buchstaben.
    if (/^\[[a-zA-Z]/.test(line)) continue

    const times: number[] = []
    LINE_TIME_RE.lastIndex = 0
    let match: RegExpExecArray | null
    let lastEnd = 0
    while ((match = LINE_TIME_RE.exec(line)) !== null) {
      const gap = line.slice(lastEnd, match.index)
      if (times.length === 0 ? match.index !== 0 : !/^\s*$/.test(gap)) break
      times.push(tokenToMs(match[1]))
      lastEnd = match.index + match[0].length
    }
    if (times.length === 0) continue

    const remainder = line.slice(lastEnd).trim()
    if (!remainder) {
      for (const rawTime of times) entries.push({ timeMs: Math.max(0, rawTime - offsetMs), text: '' })
      continue
    }

    const base = parseWordTimestamps(remainder, times[0])
    for (const rawTime of times) {
      const delta = rawTime - times[0]
      const timeMs = Math.max(0, rawTime - offsetMs)
      if (!base.text) continue
      if (base.words && base.words.length > 0) {
        const adjustedWords = base.words.map((w) => ({
          timeMs: Math.max(0, w.timeMs + delta - offsetMs),
          text: w.text
        }))
        hasWordSync = true
        entries.push({ timeMs, text: base.text, words: adjustedWords })
      } else {
        entries.push({ timeMs, text: base.text })
      }
    }
  }

  entries.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
  const deduped: LyricLine[] = []
  for (const entry of entries) {
    const prev = deduped[deduped.length - 1]
    if (prev && prev.timeMs === entry.timeMs && prev.text === entry.text) continue
    deduped.push(entry)
  }
  return { lines: deduped, hasWordSync, offsetMs }
}

/**
 * NetEase-YRC (wortgenau): `[start,dur](wStart,wDur,flag)word (wStart,...)word`
 * → Zeilen mit LyricWord[]. Fällt ohne Treffer auf parseLrc-Verhalten zurück (leere Lines).
 */
export function parseYrc(raw: string): { lines: LyricLine[]; hasWordSync: boolean } {
  const source = (raw ?? '').replace(/\r\n?/g, '\n')
  const lines: LyricLine[] = []
  const lineRe = /^\[(\d+),(\d+)\](.*)$/
  const wordRe = /\((\d+),(\d+)(?:,\d+)?\)([^(]*)/g

  for (const rawLine of source.split('\n')) {
    const match = rawLine.trim().match(lineRe)
    if (!match) continue
    const lineTime = Number(match[1]) || 0
    const rest = match[3]
    const words: LyricWord[] = []
    let wordMatch: RegExpExecArray | null
    wordRe.lastIndex = 0
    while ((wordMatch = wordRe.exec(rest)) !== null) {
      const wordText = decodeHtmlEntities(wordMatch[3].replace(/\s+/g, ' ').trim())
      if (!wordText) continue
      words.push({ timeMs: Number(wordMatch[1]) || lineTime, text: wordText })
    }
    if (words.length === 0) continue
    const text = words.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (words.length >= 2) lines.push({ timeMs: lineTime, text, words })
    else lines.push({ timeMs: lineTime, text })
  }
  lines.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
  return { lines, hasWordSync: lines.some((l) => l.words && l.words.length >= 2) }
}

export function parsePlainLyrics(raw: string): LyricLine[] {
  const cleaned = decodeHtmlEntities((raw ?? '').replace(/\r\n?/g, '\n'))
  const rawLines = cleaned.split('\n').map((line) => line.replace(/\s+$/g, '').trim())
  const lines: LyricLine[] = []
  let previousBlank = false
  for (const line of rawLines) {
    if (
      /^(paroles de la chanson|lyrics? by|songtext von|paroles|songtext)\b/i.test(line) &&
      lines.length === 0
    ) {
      continue
    }
    if (!line) {
      if (lines.length > 0 && !previousBlank) {
        lines.push({ timeMs: null, text: '' })
        previousBlank = true
      }
      continue
    }
    lines.push({ timeMs: null, text: line })
    previousBlank = false
  }
  while (lines.length > 0 && lines[lines.length - 1].text === '') lines.pop()
  return lines
}

/** Entfernt führende Credit-Zeilen (QQ/Kugou/NetEase/LRCLIB: "Lyrics by…", "作词 : …", "Titel – Artist" am Anfang). */
export function stripLeadingCreditLines(
  lines: LyricLine[],
  hint?: { title?: string; artists?: string[] }
): LyricLine[] {
  const creditRe =
    /^(lyrics?\s*(by|written by)|compo(sed|ser)|produced by|music by|arranged by|written by|written and produced by|mixed by|engineered by|mastered by|translation|translated by)\s*[:：]/i
  const creditZhRe = /^(上词|下词|作词|作曲|编曲|制作人?|出品人?|监制|歌词|演唱)\s*[:：]?/
  const titleArtistLines = new Set<string>()
  if (hint?.title) {
    const artists = hint.artists?.length ? hint.artists : ['']
    for (const artist of artists) {
      for (const sep of [' - ', ' – ', ' — ', ' / ']) {
        titleArtistLines.add(`${hint.title}${sep}${artist}`.toLowerCase().replace(/\s+/g, ' ').trim())
        if (artist) titleArtistLines.add(`${artist}${sep}${hint.title}`.toLowerCase().replace(/\s+/g, ' ').trim())
      }
    }
    titleArtistLines.add(hint.title.toLowerCase().replace(/\s+/g, ' ').trim())
  }

  let index = 0
  let inspected = 0
  while (index < lines.length && inspected < 8) {
    const line = lines[index]
    if (!line.text) {
      index += 1
      continue
    }
    inspected += 1
    const text = line.text.trim()
    const normalizedLine = text.toLowerCase().replace(/\s+/g, ' ')
    if (creditRe.test(text) || creditZhRe.test(text) || titleArtistLines.has(normalizedLine)) {
      index += 1
      continue
    }
    break
  }
  if (index === 0) return lines
  // Nur strippen, wenn danach noch Text übrig ist.
  return lines.slice(index).some((l) => l.text) ? lines.slice(index) : lines
}
